package main

// Game data built by the scripts in SCUnpacked/tools from the player's own
// install (DataCore records, localisation), compact JSON shipped in the exe.
// A newer "<name>-data.json.gz" next to the exe takes precedence, so it can be
// refreshed after a patch without rebuilding.
//
// Game artwork (faction logos, rank icons) is never built in: it's read from
// the player's own extracted copy ("game-assets" next to the exe, or
// SCUnpacked/app-assets), served by /api/asset.

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

//go:embed gamedata/factions.min.json.gz
var embeddedFactions []byte

// keybinds: every action in the game's defaultProfile.xml with its English label
// and default keyboard/mouse, gamepad and joystick inputs (SCUnpacked/tools/keybinds_build.py)
//
//go:embed gamedata/keybinds.min.json.gz
var embeddedKeybinds []byte

// Mining and Wikelo as read from the game files of 5.0.205.33738 (12-19), for when the player's own files can't be
// read. Same format the game-built sets have; "build" has no space, which is how the pages tell the built-in copy.
//
//go:embed gamedata/mining.min.json.gz
var embeddedMining []byte

//go:embed gamedata/wikelo.min.json.gz
var embeddedWikelo []byte

// Faction logos and rank icons, built in (KinaImma, 2026-11-29: personal app, so the
// game's own UI art ships inside the exe). ui-assets.zip holds SCUnpacked/app-assets
// (ui_assets.py output, lower-case paths, PNG/SVG). A folder on disk still wins, so
// art refreshed after a patch shows without a rebuild.
//
//go:embed gamedata/ui-assets.zip
var embeddedUIAssets []byte

var uiAssets = func() map[string]*zip.File {
	m := map[string]*zip.File{}
	if zr, err := zip.NewReader(bytes.NewReader(embeddedUIAssets), int64(len(embeddedUIAssets))); err == nil {
		for _, f := range zr.File {
			m[strings.ToLower(f.Name)] = f
		}
	}
	return m
}()

func builtinAsset(rel string) ([]byte, bool) {
	f, ok := uiAssets[rel]
	if !ok {
		return nil, false
	}
	rc, err := f.Open()
	if err != nil {
		return nil, false
	}
	defer rc.Close()
	b, err := io.ReadAll(rc)
	return b, err == nil
}

var gameDataSets = map[string][]byte{
	"factions": embeddedFactions,
	"keybinds": embeddedKeybinds,
	"mining":   embeddedMining,
	"wikelo":   embeddedWikelo,
}

type gameData struct {
	dir  string
	game *gameFiles // Ether Link 3: data sets built from the player's game files (keybinds)
}

// handle serves /api/gamedata?name=factions as gzip-encoded JSON.
func (g *gameData) handle(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("name")
	raw, ok := gameDataSets[name]
	if !ok && !gameBuiltSets[name] {
		http.Error(w, "unknown data set", 404)
		return
	}
	src := "built-in"
	if b, err := os.ReadFile(filepath.Join(g.dir, name+"-data.json.gz")); err == nil && len(b) > 2 && b[0] == 0x1f && b[1] == 0x8b {
		raw, src = b, name+"-data.json.gz"
	} else if g.game != nil {
		b, ok, building := g.game.dataSet(name)
		if ok {
			raw, src = b, "game files"
		} else if building { // being built from the game files in the background: ask again in a little while
			w.Header().Set("Cache-Control", "no-store")
			writeJSON(w, map[string]any{"building": true})
			return
		}
	}
	if raw == nil { // a set with no built-in copy, and no game to build it from: the page keeps its baked data
		http.Error(w, "not built (no game files)", 404)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Set("X-Source", src)
	_, _ = w.Write(raw)
}

// assetDirs: where the player's own extracted game artwork may be.
func (g *gameData) assetDirs() []string {
	return []string{
		filepath.Join(g.dir, "game-assets"),
		filepath.Join(g.dir, "..", "..", "SCUnpacked", "app-assets"), // Source/dist/SCEtherLink.exe
		filepath.Join(g.dir, "..", "SCUnpacked", "app-assets"),
		filepath.Join(g.dir, "SCUnpacked", "app-assets"),
	}
}

var reAssetPath = regexp.MustCompile(`^[a-z0-9_\-./]+$`)

// assetPath turns a game path ("UI/SharedAssets/Logos/x.tif") into the
// extracted file's relative path ("ui/sharedassets/logos/x.png").
func assetPath(p string) (string, bool) {
	p = strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
	p = strings.TrimPrefix(strings.TrimPrefix(p, "/"), "data/")
	if strings.Contains(p, "..") || !reAssetPath.MatchString(p) {
		return "", false
	}
	switch ext := filepath.Ext(p); ext {
	case ".svg", ".png":
	case ".tif", ".tiff", ".dds", ".jpg":
		p = strings.TrimSuffix(p, ext) + ".png"
	default:
		return "", false
	}
	return p, true
}

func (g *gameData) handleAsset(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("status") != "" {
		for _, d := range g.assetDirs() {
			if st, err := os.Stat(d); err == nil && st.IsDir() {
				writeJSON(w, map[string]any{"found": true, "dir": filepath.Clean(d)})
				return
			}
		}
		if g.game != nil && g.game.cacheKey() != "" {
			writeJSON(w, map[string]any{"found": true, "dir": "game files"})
			return
		}
		writeJSON(w, map[string]any{"found": len(uiAssets) > 0, "dir": "built in", "builtin": len(uiAssets)})
		return
	}
	rel, ok := assetPath(r.URL.Query().Get("p"))
	if !ok {
		http.Error(w, "bad path", 400)
		return
	}
	var body []byte
	for _, d := range g.assetDirs() {
		if b, err := os.ReadFile(filepath.Join(d, filepath.FromSlash(rel))); err == nil {
			body = b
			break
		}
	}
	if body == nil && g.game != nil { // Ether Link 3: straight from the player's game files (cached per build)
		if b, ok := g.game.uiAsset(rel); ok {
			body = b
		}
	}
	if body == nil {
		if b, ok := builtinAsset(rel); ok {
			body = b
		}
	}
	if body != nil {
		if strings.HasSuffix(rel, ".svg") {
			w.Header().Set("Content-Type", "image/svg+xml")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		} else {
			w.Header().Set("Content-Type", "image/png")
		}
		w.Header().Set("Cache-Control", "max-age=86400")
		_, _ = w.Write(body)
		return
	}
	http.NotFound(w, r)
}

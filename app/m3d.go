package main

// Live 3D viewer data (web/js/m3d/viewer.js), built from the game files by m3d-proto build_*.py:
// per-item JSON (materials, palette, parts), packed meshes and WebP textures.
//
// Three places, first hit wins:
//  1. an "m3d-data" folder next to the exe (overrides everything after a patch),
//  2. the 3D pack appended to the end of the exe (ships, paints; written by tools/packoverlay
//     from Source/m3d-ships after the Go build, because Go's linker refuses more than 2 GB of
//     data in one binary; Windows ignores bytes after the last PE section when loading),
//  3. the m3d folder built into the exe (go:embed).
// So everything still ships as one file (KinaImma, 2026-11-25: one file for friends).

import (
	"archive/zip"
	"embed"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

//go:embed m3d
var m3dEmbed embed.FS

type m3dData struct {
	dir  string
	game *gameFiles // Ether Link 3: built from the player's Data.p4k (nil in tests)
}

var reM3D = regexp.MustCompile(`^(means\.json\.gz|item/[A-Za-z0-9_\-.@]+\.json\.gz|mesh/[A-Za-z0-9_\-.@]+\.m3d\.gz|tex/[A-Za-z0-9_\-.]+\.webp)$`)

// pictures the page draws from the cached models (core.js ShipPics): ships (3/4, top, under), FPS items, ship weapons,
// components, Outfits' menu icons (oart.<id>)
var rePicName = regexp.MustCompile(`^tex/(ship\.[A-Za-z0-9_\-]+\.(34|top|under)|(fps|wpn|cmp|oart)\.[A-Za-z0-9_\-]+)\.webp$`)

func m3dName(n string) bool { return reM3D.MatchString(n) && !strings.Contains(n, "..") }

// overlay: the zip appended to the running exe (nil when there is none, e.g. go run).
var (
	overlayOnce  sync.Once
	overlayFiles map[string]*zip.File
)

func m3dOverlay() map[string]*zip.File {
	overlayOnce.Do(func() {
		exe, err := os.Executable()
		if err != nil {
			return
		}
		overlayFiles = openOverlay(exe)
	})
	return overlayFiles
}

// openOverlay reads the central directory of a zip appended to path (tools/packoverlay writes
// absolute offsets with zip.Writer.SetOffset, so the whole file reads as a zip). The file stays
// open for the life of the process; entries are read with ReadAt, which is safe in parallel.
func openOverlay(path string) map[string]*zip.File {
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil
	}
	zr, err := zip.NewReader(f, st.Size())
	if err != nil {
		f.Close()
		return nil
	}
	m := make(map[string]*zip.File, len(zr.File))
	for _, zf := range zr.File {
		if strings.HasPrefix(zf.Name, "m3d/") {
			m[strings.TrimPrefix(zf.Name, "m3d/")] = zf
		}
	}
	return m
}

func m3dRead(dir, n string) ([]byte, error) {
	if b, err := os.ReadFile(filepath.Join(dir, "m3d-data", filepath.FromSlash(n))); err == nil {
		return b, nil
	}
	if zf := m3dOverlay()[n]; zf != nil {
		if rc, err := zf.Open(); err == nil {
			b, err := io.ReadAll(rc)
			rc.Close()
			if err == nil {
				return b, nil
			}
		}
	}
	return fs.ReadFile(m3dEmbed, "m3d/"+n)
}

// handle serves /api/m3d?n=<relative name>; .gz files go out gzip-encoded so the browser unpacks them.
func (m *m3dData) handle(w http.ResponseWriter, r *http.Request) {
	n := r.URL.Query().Get("n")
	if !m3dName(n) {
		http.Error(w, "bad name", 400)
		return
	}
	if r.Method == http.MethodPost { // a picture the page drew from the model (core.js ShipPics)
		if m.game == nil || !rePicName.MatchString(n) {
			http.Error(w, "not allowed", 403)
			return
		}
		b, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
		if err != nil || len(b) < 12 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
			http.Error(w, "not a webp", 400)
			return
		}
		m.game.putPic(n, b)
		writeJSON(w, map[string]any{"ok": true})
		return
	}
	var b []byte
	var err error
	live := false
	if _, e := os.Stat(filepath.Join(m.dir, "m3d-data", filepath.FromSlash(n))); e != nil && m.game != nil {
		b, live = m.game.read(n)
	}
	if !live {
		if b, err = m3dRead(m.dir, n); err != nil {
			if n != "means.json.gz" {
				http.NotFound(w, r)
				return
			}
			b = gzBytes([]byte("{}")) // (12-25) not shipped in a build-3 exe: the viewer works without it (was a 404 in the console)
		}
	}
	switch {
	case strings.HasSuffix(n, ".json.gz"):
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Encoding", "gzip")
	case strings.HasSuffix(n, ".m3d.gz"):
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Encoding", "gzip")
	default:
		w.Header().Set("Content-Type", imageType(b))
	}
	if live {
		w.Header().Set("Cache-Control", "no-cache") // can change with the next game patch
		w.Header().Set("X-Game-Data", "live")
	} else {
		w.Header().Set("Cache-Control", "max-age=86400")
	}
	_, _ = w.Write(b)
}

// imageType: the pictures keep their .webp names but most are AVIF now (m3d-proto/avif_tex.py, 2026-12-02),
// so the type comes from the bytes: an ISO-BMFF "ftyp" box with an AVIF brand, else WebP.
func imageType(b []byte) string {
	if len(b) >= 8 && string(b[1:4]) == "PNG" {
		return "image/png" // built live from the game files
	}
	if len(b) >= 12 && string(b[4:8]) == "ftyp" && (string(b[8:12]) == "avif" || string(b[8:12]) == "avis") {
		return "image/avif"
	}
	return "image/webp"
}

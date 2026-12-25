package main

// Game cache export and import (Ether Link 3.0.0). A cache is one game build's folder (gamecache\<channel>\<build>):
// exporting zips it, importing unpacks one so another PC (one without the game, or that doesn't want to wait for the
// cache build) can use it straight away.
//
//	scope "full":      everything (moving an install to another PC)
//	scope "interlink": what Interlink Portable needs: the ship list, each ship's document and meshes (no textures:
//	                   Interlink draws ships as holograms), the ship pictures and the low-poly fleet ships; no
//	                   interiors, outfits, weapons or game data sets
//
// The zip holds EtherLinkCache/cache.json (format, key, channel, version, scope), EtherLinkCache/meta.json (the cache
// record, trimmed to what's inside) and the files under EtherLinkCache/. Files are stored, not deflated: they're
// gzip, PNG and WebP already. Zip comes with Go's standard library and every OS opens it.

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

const cacheZipFormat = 1

type cacheZipInfo struct {
	Format  int    `json:"format"`
	Key     string `json:"key"`
	Channel string `json:"channel"`
	Version string `json:"version"`
	Scope   string `json:"scope"`
	App     string `json:"app"`
	Created string `json:"created"`
	Files   int    `json:"files"`
	Bytes   int64  `json:"bytes"`
}

// cacheIOState: one export or import at a time, in the background; the page polls its progress.
type cacheIOState struct {
	mu      sync.Mutex
	Step    string `json:"step"` // a step before the bytes are counted (an Interlink export builds the armour pack)
	Running bool   `json:"running"`
	Kind    string `json:"kind"` // "export" | "import"
	Done    int64  `json:"done"` // bytes
	Total   int64  `json:"total"`
	File    string `json:"file"`
	Err     string `json:"error"`
	Ended   int64  `json:"ended"` // unix ms, 0 while running
}

func (s *cacheIOState) snapshot() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return map[string]any{"running": s.Running, "kind": s.Kind, "step": s.Step, "done": s.Done, "total": s.Total, "file": s.File, "error": s.Err, "ended": s.Ended}
}

func (s *cacheIOState) start(kind string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Running {
		return false
	}
	s.Running, s.Kind, s.Done, s.Total, s.File, s.Err, s.Ended, s.Step = true, kind, 0, 0, "", "", 0, ""
	return true
}

func (s *cacheIOState) end(file string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Running, s.Ended, s.Step = false, time.Now().UnixMilli(), ""
	if file != "" {
		s.File = file
	}
	if err != nil {
		s.Err = err.Error()
	}
}

func (s *cacheIOState) add(n int64) {
	s.mu.Lock()
	s.Done += n
	s.mu.Unlock()
}

// interlinkEntry: the cache entries Interlink Portable keeps.
func interlinkEntry(e string) bool {
	n := strings.TrimPrefix(e, "item/")
	switch e {
	case "item/ships.json.gz", packPoses, // the ships; the armour pack (outfitpack.go)
		"item/outfits.json.gz", "item/fps.json.gz", // which pieces are armour; the FPS index (guns in hand, on the back)
		"data/gearnames.json.gz", "data/places.json.gz": // On foot's item names; station names
		return true
	}
	return strings.HasPrefix(n, "ship.") || strings.HasPrefix(e, "mesh/holo.") || strings.HasPrefix(n, "fps.")
}

// interlinkFile: of a kept entry's files, the ones Interlink draws with (documents and meshes, not textures).
func interlinkFile(f string) bool {
	return strings.HasPrefix(f, "item/") || strings.HasPrefix(f, "mesh/") || strings.HasPrefix(f, "pack/") || strings.HasPrefix(f, "data/")
}

// trimMeta: a cache record cut to a scope ("full": every finished entry and loose file; "interlink": interlinkEntry
// and interlinkFile, plus the ships' 3/4 pictures) and the files it keeps, sorted.
func trimMeta(src *cacheMeta, scope string) (*cacheMeta, []string) {
	m := newMeta()
	m.Key, m.Channel, m.Version, m.P4kSize, m.P4kMod = src.Key, src.Channel, src.Version, src.P4kSize, src.P4kMod
	m.Ver = copyVers()
	for k, v := range src.Ver {
		m.Ver[k] = v
	}
	m.Built = map[string]bool{}
	for k, v := range src.Means {
		m.Means[k] = v
	}
	want, owned := map[string]bool{}, map[string]bool{}
	for name, e := range src.Entries {
		for _, f := range e.Files {
			owned[f] = true
		}
		if !e.Done {
			continue // unfinished: built again on the other PC (when it has the game)
		}
		if scope == "interlink" && !interlinkEntry(name) {
			continue
		}
		ne := &cacheEntry{At: e.At, Done: true}
		for _, f := range e.Files {
			if _, ok := src.Sizes[f]; !ok {
				continue
			}
			if scope == "interlink" && !interlinkFile(f) {
				continue
			}
			ne.Files = append(ne.Files, f)
			want[f] = true
		}
		m.Entries[name] = ne
	}
	for f := range src.Sizes { // loose files: the ship pictures (Interlink lists ships with their 3/4 picture)
		if !owned[f] && (scope != "interlink" || (strings.HasPrefix(f, "tex/ship.") && strings.HasSuffix(f, ".34.webp"))) {
			want[f] = true
		}
	}
	files := make([]string, 0, len(want))
	for f := range want {
		m.Sizes[f] = src.Sizes[f]
		files = append(files, f)
	}
	sort.Strings(files)
	for set, ok := range src.Built {
		if ok && (scope != "interlink" || set == "ships" || set == "pictures") {
			m.Built[set] = true
		}
	}
	return m, files
}

// exportSnapshot: the files to write and the trimmed record, taken under the cache lock.
func (c *gameCache) exportSnapshot(scope string) (dir string, meta *cacheMeta, files []string, total int64, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.dir == "" || c.meta == nil {
		return "", nil, nil, 0, fmt.Errorf("there's no game cache to export yet")
	}
	c.flushLocked()
	m, files := trimMeta(c.meta, scope)
	for _, f := range files {
		total += m.Sizes[f]
	}
	return c.dir, m, files, total, nil
}

// exportZip writes the cache to out (a .zip path), counting progress in st.
func (c *gameCache) exportZip(out, scope string, st *cacheIOState) error {
	dir, meta, files, total, err := c.exportSnapshot(scope)
	if err != nil {
		return err
	}
	st.mu.Lock()
	st.Total = total
	st.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		return err
	}
	tmp := out + ".tmp"
	f, err := os.Create(tmp)
	if err != nil {
		return err
	}
	ok := false
	defer func() {
		if !ok {
			f.Close()
			_ = os.Remove(tmp)
		}
	}()
	zw := zip.NewWriter(f)
	put := func(name string, b []byte, method uint16) error {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: "EtherLinkCache/" + name, Method: method, Modified: time.Now()})
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	}
	info := cacheZipInfo{Format: cacheZipFormat, Key: meta.Key, Channel: meta.Channel, Version: meta.Version, Scope: scope, App: appVersion,
		Created: time.Now().UTC().Format(time.RFC3339), Files: len(files), Bytes: total}
	ib, _ := json.MarshalIndent(info, "", " ")
	if err := put("cache.json", ib, zip.Deflate); err != nil {
		return err
	}
	// holograms only: an Interlink export slims its meshes and clusters them to a hologram's detail (holo_lod.go: the
	// ship documents say which index ranges to keep apart), several at once
	var plan *lodPlan
	if scope == "interlink" {
		plan = newLODPlan()
		for _, name := range files {
			if strings.HasPrefix(name, "item/ship.") {
				if b, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(name))); err == nil {
					plan.addDoc(b)
				}
			}
		}
	}
	slim, stop := slimPipe(len(files), func(i int) bool { return scope == "interlink" && strings.HasPrefix(files[i], "mesh/") },
		func(i int) ([]byte, error) { return os.ReadFile(filepath.Join(dir, filepath.FromSlash(files[i]))) },
		func(i int, b []byte) []byte {
			g, r := plan.forFile(files[i])
			return slimMeshLOD(b, g, r)
		})
	defer stop()
	for i, name := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if r, ok := slim(i); ok {
			if r.err != nil {
				return fmt.Errorf("%s: %v (the cache changed while exporting: try again once it's idle)", name, r.err)
			}
			st.add(int64(r.n))
			meta.Sizes[name] = int64(len(r.b))
			if err := put(name, r.b, zip.Store); err != nil {
				return err
			}
			continue
		}
		src, err := os.Open(p)
		if err != nil {
			return fmt.Errorf("%s: %v (the cache changed while exporting: try again once it's idle)", name, err)
		}
		w, err := zw.CreateHeader(&zip.FileHeader{Name: "EtherLinkCache/" + name, Method: zip.Store, Modified: time.Now()})
		if err == nil {
			var n int64
			n, err = io.Copy(w, src)
			st.add(n)
		}
		src.Close()
		if err != nil {
			return err
		}
	}
	mb, _ := json.Marshal(meta) // last: its sizes are the files as written (slimmed meshes)
	if err := put("meta.json", mb, zip.Deflate); err != nil {
		return err
	}
	if err := zw.Close(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	ok = true
	_ = os.Remove(out)
	return os.Rename(tmp, out)
}

var reCacheName = regexp.MustCompile(`^(meta\.json|(item|mesh|tex|data|pack)/[A-Za-z0-9_\-./@~]+)$`)

// cacheNameOK: a file name a cache may list (no "..", no absolute or odd paths)
func cacheNameOK(n string) bool {
	return n != "meta.json" && reCacheName.MatchString(n) && !strings.Contains(n, "..") && path.Clean(n) == n
}

// readCacheZipInfo: the cache.json of a cache zip.
func readCacheZipInfo(zr *zip.Reader) (*cacheZipInfo, error) {
	for _, zf := range zr.File {
		if zf.Name != "EtherLinkCache/cache.json" {
			continue
		}
		rc, err := zf.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		var info cacheZipInfo
		if err := json.NewDecoder(io.LimitReader(rc, 1<<20)).Decode(&info); err != nil {
			return nil, err
		}
		if info.Format != cacheZipFormat || info.Key == "" || info.Channel == "" {
			return nil, fmt.Errorf("not an Ether Link game cache (format %d)", info.Format)
		}
		return &info, nil
	}
	return nil, fmt.Errorf("not an Ether Link game cache (no EtherLinkCache/cache.json)")
}

// importZip unpacks a cache zip into the cache folder (under a temporary name, then swapped in). The caller reopens
// the cache afterwards.
func (c *gameCache) importZip(zipPath string, st *cacheIOState) (*cacheZipInfo, error) {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return nil, fmt.Errorf("can't open %s: %v", filepath.Base(zipPath), err)
	}
	defer zr.Close()
	info, err := readCacheZipInfo(&zr.Reader)
	if err != nil {
		return nil, err
	}
	if info.Scope == "interlink" && !interlinkOnly() {
		return nil, fmt.Errorf("this is an Interlink Portable cache (ship holograms only, no textures or game data): " +
			"Ether Link needs a full cache (Export cache on the other PC)")
	}
	// a cache whose ship models an older or newer Ether Link made: its ships would be dropped as stale when the cache
	// opens, and Interlink Portable (which has nothing else) would quietly ask for a cache again
	var zm cacheMeta
	for _, zf := range zr.File {
		if zf.Name == "EtherLinkCache/meta.json" {
			if rc, err := zf.Open(); err == nil {
				_ = json.NewDecoder(rc).Decode(&zm)
				rc.Close()
			}
		}
	}
	if v, ok := zm.Ver["ships"]; ok && v != cacheSetVersions["ships"] {
		if interlinkOnly() {
			return nil, fmt.Errorf("this cache was made by a different Ether Link (ship models version %d; this Interlink Portable "+
				"needs version %d): ask for a fresh export from an Ether Link of the same release, or build from your game folder", v, cacheSetVersions["ships"])
		}
		log.Printf("game cache: import: its ship models are version %d, this Ether Link makes %d: ships will be built again", v, cacheSetVersions["ships"])
	}
	// Interlink Portable keeps only what it draws: a full cache is trimmed as it's unpacked
	var keep map[string]bool
	var trimmed *cacheMeta
	if interlinkOnly() && info.Scope != "interlink" {
		var full cacheMeta
		for _, zf := range zr.File {
			if zf.Name == "EtherLinkCache/meta.json" {
				rc, err := zf.Open()
				if err != nil {
					return nil, err
				}
				err = json.NewDecoder(rc).Decode(&full)
				rc.Close()
				if err != nil {
					return nil, fmt.Errorf("the cache zip's record (meta.json) can't be read: %v", err)
				}
			}
		}
		if full.Entries == nil {
			return nil, fmt.Errorf("the cache zip has no record (meta.json)")
		}
		m, files := trimMeta(&full, "interlink")
		keep = map[string]bool{}
		for _, f := range files {
			keep[f] = true
		}
		trimmed = m
	}
	var total int64
	for _, zf := range zr.File {
		if name, _ := strings.CutPrefix(zf.Name, "EtherLinkCache/"); keep == nil || keep[name] {
			total += int64(zf.UncompressedSize64)
		}
	}
	st.mu.Lock()
	st.Total = total
	st.mu.Unlock()
	if free := diskFree(c.root); free > 0 && free < uint64(total)+(512<<20) {
		return nil, fmt.Errorf("not enough disk space for the cache (%d MB needed, %d MB free)", total>>20, free>>20)
	}
	chDir := filepath.Join(c.root, safeKey(info.Channel))
	dest := filepath.Join(chDir, safeKey(info.Key))
	if !within(c.root, chDir) || !within(chDir, dest) {
		return nil, fmt.Errorf("the cache zip names a build Ether Link can't store (%q %q)", info.Channel, info.Key)
	}
	tmp := filepath.Join(chDir, ".import-"+fmt.Sprint(time.Now().UnixNano()))
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = os.RemoveAll(tmp)
		}
	}()
	// a full cache into Interlink Portable: its meshes are slimmed and clustered as they're unpacked, several at once
	var plan *lodPlan
	if trimmed != nil {
		plan = newLODPlan()
		for _, zf := range zr.File {
			if name, _ := strings.CutPrefix(zf.Name, "EtherLinkCache/"); keep[name] && strings.HasPrefix(name, "item/ship.") {
				if rc, err := zf.Open(); err == nil {
					b, _ := io.ReadAll(io.LimitReader(rc, int64(zf.UncompressedSize64)+1))
					rc.Close()
					plan.addDoc(b)
				}
			}
		}
	}
	slim, stop := slimPipe(len(zr.File), func(i int) bool {
		// exactly the files the unpack loop below asks for (a file chosen here but skipped there held a worker forever)
		name, found := strings.CutPrefix(zr.File[i].Name, "EtherLinkCache/")
		return found && trimmed != nil && keep[name] && strings.HasPrefix(name, "mesh/") && reCacheName.MatchString(name)
	}, func(i int) ([]byte, error) {
		rc, err := zr.File[i].Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		return io.ReadAll(io.LimitReader(rc, int64(zr.File[i].UncompressedSize64)+1))
	}, func(i int, b []byte) []byte {
		name, _ := strings.CutPrefix(zr.File[i].Name, "EtherLinkCache/")
		g, r := plan.forFile(name)
		return slimMeshLOD(b, g, r)
	})
	defer stop()
	for zi, zf := range zr.File {
		name, found := strings.CutPrefix(zf.Name, "EtherLinkCache/")
		if !found || name == "cache.json" || strings.HasSuffix(name, "/") {
			continue
		}
		if !reCacheName.MatchString(name) || strings.Contains(name, "..") || path.Clean(name) != name {
			return nil, fmt.Errorf("unexpected file in the cache zip: %s", zf.Name)
		}
		if keep != nil && !keep[name] {
			continue // trimmed (meta.json too: the trimmed record is written below)
		}
		p := filepath.Join(tmp, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return nil, err
		}
		if r, ok := slim(zi); ok {
			if r.err != nil {
				return nil, r.err
			}
			st.add(int64(r.n))
			trimmed.Sizes[name] = int64(len(r.b))
			if err := os.WriteFile(p, r.b, 0o644); err != nil {
				return nil, err
			}
			continue
		}
		rc, err := zf.Open()
		if err != nil {
			return nil, err
		}
		out, err := os.Create(p)
		if err == nil {
			var n int64
			n, err = io.Copy(out, io.LimitReader(rc, int64(zf.UncompressedSize64)+1))
			st.add(n)
			if cerr := out.Close(); err == nil {
				err = cerr
			}
		}
		rc.Close()
		if err != nil {
			return nil, err
		}
	}
	if trimmed != nil {
		mb, _ := json.Marshal(trimmed)
		if err := os.WriteFile(filepath.Join(tmp, "meta.json"), mb, 0o644); err != nil {
			return nil, err
		}
	}
	if _, err := os.Stat(filepath.Join(tmp, "meta.json")); err != nil {
		return nil, fmt.Errorf("the cache zip has no record (meta.json)")
	}
	// swap it in: a cache already there for that build goes to the trash
	c.mu.Lock()
	c.flushLocked()
	if c.dir == dest {
		c.dir, c.meta, c.readOnly = "", nil, false // reopened by the caller
	}
	if _, err := os.Stat(dest); err == nil {
		_ = c.discard(dest)
	}
	err = os.Rename(tmp, dest)
	c.mu.Unlock()
	c.usageStale()
	if err != nil {
		return nil, err
	}
	now := time.Now()
	_ = os.Chtimes(filepath.Join(dest, "meta.json"), now, now) // the newest build: served first when there's no game
	ok = true
	return info, nil
}

// cleanLeftovers (stress test 12-20): what an export or import cut short by a crash or a closed app left behind, deleted
// at startup before anything can start a new one: uploaded zips (imports\upload-*.zip, up to 16 GB), half-written
// exports (exports\*.zip.tmp) and half-unpacked imports (gamecache\<channel>\.import-*). Only those names, only there.
func (c *gameCache) cleanLeftovers(exportDir string) {
	rm := func(dir string, match func(string) bool) {
		es, _ := os.ReadDir(dir)
		for _, e := range es {
			if !e.IsDir() && match(e.Name()) {
				if os.Remove(filepath.Join(dir, e.Name())) == nil {
					log.Printf("game cache: removed %s (left by an export or import that didn't finish)", e.Name())
				}
			}
		}
	}
	rm(filepath.Join(c.root, "..", "imports"), func(n string) bool {
		return strings.HasPrefix(n, "upload-") && strings.HasSuffix(n, ".zip")
	})
	if exportDir != "" {
		rm(exportDir, func(n string) bool { return strings.HasSuffix(strings.ToLower(n), ".zip.tmp") })
	}
	chs, _ := os.ReadDir(c.root)
	for _, ch := range chs {
		if !ch.IsDir() || ch.Name() == trashDir {
			continue
		}
		bs, _ := os.ReadDir(filepath.Join(c.root, ch.Name()))
		for _, b := range bs {
			if b.IsDir() && strings.HasPrefix(b.Name(), ".import-") {
				log.Printf("game cache: removing %s/%s (an import that didn't finish)", ch.Name(), b.Name())
				_ = c.discard(filepath.Join(c.root, ch.Name(), b.Name())) // to the trash: deleted in the background
			}
		}
	}
}

// topOwner: an invisible, always-on-top window shown first and given as the picker's owner. A picker started from
// this background process otherwise opens behind the app window (Windows doesn't let it take the front), so the
// button seemed to do nothing (KinaImma, Interlink Portable, 2026-12-10). It defines $f for the dialog.
const topOwner = `$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; $f.ShowInTaskbar = $false; ` +
	`$f.FormBorderStyle = 'None'; $f.Opacity = 0; $f.StartPosition = 'CenterScreen'; $f.Width = 1; $f.Height = 1; ` +
	`$f.Show(); $f.Activate(); `

// pickZip shows Windows' file picker for a .zip (PowerShell's OpenFileDialog; nothing is installed).
func pickZip() (string, error) {
	if runtime.GOOS != "windows" {
		return "", fmt.Errorf("only on Windows")
	}
	ps := `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; ` +
		`$d.Title = 'Pick an Ether Link game cache (.zip)'; $d.Filter = 'Ether Link game cache (*.zip)|*.zip'; ` +
		topOwner + `$r = $d.ShowDialog($f); $f.Close(); if ($r -eq 'OK') { [Console]::Out.Write($d.FileName) }`
	cmd := exec.Command("powershell", "-NoProfile", "-STA", "-NonInteractive", "-Command", ps)
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// cacheExportName: EtherLink-cache-LIVE-4.10.201-interlink.zip
func cacheExportName(meta *cacheMeta, scope string) string {
	clean := func(s string) string { return regexp.MustCompile(`[^A-Za-z0-9._-]+`).ReplaceAllString(s, "_") }
	n := "EtherLink-cache-" + clean(meta.Channel) + "-" + clean(meta.Version)
	if scope == "interlink" {
		n += "-interlink"
	}
	return n + ".zip"
}

// cacheIO: the export/import actions of /api/game.
func (g *gameFiles) cacheIO(action string, req map[string]string, exportDir string) map[string]any {
	switch action {
	case "export":
		scope := req["scope"]
		if scope != "interlink" {
			scope = "full"
		}
		// the cache to itself: no cache build, import or clear beside it (stress test 12-20)
		if err := g.lockCache("export", "export it once that's done"); err != nil {
			return map[string]any{"error": err.Error()}
		}
		g.cache.mu.Lock()
		var out string
		if m := g.cache.meta; m != nil {
			out = filepath.Join(exportDir, cacheExportName(m, scope))
		}
		g.cache.mu.Unlock()
		if out == "" {
			g.unlockCache()
			return map[string]any{"error": "There's no game cache to export yet"}
		}
		if !g.io.start("export") {
			g.unlockCache()
			return map[string]any{"error": "An export or import is already running"}
		}
		go func() {
			defer g.unlockCache()
			var err error
			if scope == "interlink" { // what Portable's On foot needs without the game: built here first if missing
				err = g.prepareInterlinkExport()
			}
			if err == nil {
				err = g.cache.exportZip(out, scope, &g.io)
			}
			if err != nil {
				log.Printf("game cache: export: %v", err)
			}
			g.io.end(out, err)
		}()
		return map[string]any{"ok": true, "file": out}
	case "pickzip":
		p, err := pickZip()
		return map[string]any{"path": p, "error": errText(err)}
	case "import":
		p := req["path"]
		if p == "" || !strings.EqualFold(filepath.Ext(p), ".zip") {
			return map[string]any{"error": "Pick a .zip made by Export cache"}
		}
		// the cache to itself until it's swapped and reopened: no cache build (a status call starts one when a set is
		// missing), no Detect, no Data.p4k opened, no clear (stress test 12-20)
		if err := g.lockCache("import", "import once that's done"); err != nil {
			return map[string]any{"error": err.Error()}
		}
		if !g.io.start("import") {
			g.unlockCache()
			return map[string]any{"error": "An export or import is already running"}
		}
		go func() {
			defer g.unlockCache() // before the cache build below starts
			g.mu.Lock()
			g.closeLocked() // nothing builds from the game files while the cache is swapped
			g.mu.Unlock()
			info, err := g.cache.importZip(p, &g.io)
			if err != nil {
				log.Printf("game cache: import: %v", err)
			} else {
				log.Printf("game cache: imported %s %s (%s, %d files)", info.Channel, info.Version, info.Scope, info.Files)
				g.mu.Lock()
				inst := g.inst
				g.mu.Unlock()
				g.openCache(inst)
			}
			if err == nil {
				time.AfterFunc(1500*time.Millisecond, g.pb.start) // anything the import lacks (and the game can build)
			}
			if req["temp"] == "1" && within(filepath.Join(g.cache.root, "..", "imports"), p) && strings.HasPrefix(filepath.Base(p), "upload-") {
				_ = os.Remove(p) // a zip the page uploaded (importUpload): only needed for the import; never any other file
			}
			portableDiskStale()
			g.io.end(p, err)
		}()
		return map[string]any{"ok": true}
	}
	return map[string]any{"error": "unknown action"}
}

type slimRes struct {
	b   []byte
	n   int // bytes read
	err error
}

// slimPipe runs conv (slimMeshLOD) over the files want picks (read gives a file's bytes), a few at once and at most that
// many finished ahead of the caller, which takes the results in order: get(i) waits for file i (false: not picked). stop
// ends it early (deferred by the caller).
func slimPipe(n int, want func(int) bool, read func(int) ([]byte, error), conv func(int, []byte) []byte) (get func(int) (slimRes, bool), stop func()) {
	workers := buildWorkers(max(1, min(6, runtime.NumCPU()-1)))
	chs := make([]chan slimRes, n)
	for i := range chs {
		if want(i) {
			chs[i] = make(chan slimRes, 1)
		}
	}
	sem, done := make(chan struct{}, workers), make(chan struct{})
	go func() {
		for i := 0; i < n; i++ {
			if chs[i] == nil {
				continue
			}
			select {
			case sem <- struct{}{}:
			case <-done:
				return
			}
			go func(i int) {
				defer buildThread()()
				b, err := read(i)
				r := slimRes{n: len(b), err: err}
				if err == nil {
					r.b = conv(i, b)
				}
				chs[i] <- r
			}(i)
		}
	}()
	var once sync.Once
	return func(i int) (slimRes, bool) {
			if chs[i] == nil {
				return slimRes{}, false
			}
			r := <-chs[i]
			<-sem
			return r, true
		}, func() {
			once.Do(func() { close(done) })
		}
}

// importUpload: POST /api/game?upload=1 with a cache .zip as the body. The page's own file chooser sends it when the
// Windows picker can't be used (no PowerShell, or it won't show): the zip is saved next to the cache and imported like
// a picked one, then removed.
func (g *gameFiles) importUpload(w http.ResponseWriter, r *http.Request, dir string) {
	if g.pb.busy() {
		writeJSON(w, map[string]any{"error": "The game cache is being built: import once that's done"})
		return
	}
	if cur := g.cacheBusy(); cur != "" { // checked again (and taken) by the import itself; this saves uploading for nothing
		writeJSON(w, map[string]any{"error": "The game cache is busy (" + cacheBusyText[cur] + "): try again once that's done"})
		return
	}
	// (12-21 drill, the impatient user) Import pressed five times: five uploads of the same zip were written side by
	// side (up to 16 GB each) before the busy check refused four of them
	if !g.upl.CompareAndSwap(false, true) {
		writeJSON(w, map[string]any{"error": "A cache zip is already being sent: wait for it to finish"})
		return
	}
	defer g.upl.Store(false)
	tmpDir := filepath.Join(g.cache.root, "..", "imports")
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		writeJSON(w, map[string]any{"error": err.Error()})
		return
	}
	f, err := os.CreateTemp(tmpDir, "upload-*.zip")
	if err != nil {
		writeJSON(w, map[string]any{"error": err.Error()})
		return
	}
	_, err = io.Copy(f, io.LimitReader(r.Body, 16<<30))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(f.Name())
		writeJSON(w, map[string]any{"error": "The upload stopped: " + err.Error()})
		return
	}
	res := g.cacheIO("import", map[string]string{"path": f.Name(), "temp": "1"}, dir)
	if res["error"] != nil {
		_ = os.Remove(f.Name())
	}
	writeJSON(w, res)
}

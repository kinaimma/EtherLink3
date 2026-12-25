package main

// (KinaImma 12-24) The Stream Deck plugin is built into the exe: build-3.ps1 copies dist/xyz.kinaimma.etherlink.streamDeckPlugin
// (npm run pack in streamdeck/) into deckplug/ before it compiles. Install writes it to the app data folder and opens it
// with the Stream Deck app, which offers to install it (or replace an older copy). A plugin file next to the exe still
// works when the exe has none (a build without it, or go run).
//
// To tell whether the installed plugin is the one inside the exe, compare its code file (bin/plugin.js) with the one in
// the package. The plugin's version number only changes at a release, so it can't show a rebuilt plugin.

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed deckplug
var deckPlugFS embed.FS

const deckPluginUUID = "xyz.kinaimma.etherlink"

// embeddedDeckPlugin: the plugin package inside the exe, or nil when the build carries none.
func embeddedDeckPlugin() []byte {
	b, err := deckPlugFS.ReadFile("deckplug/" + deckPluginFile)
	if err != nil || len(b) < 100 {
		return nil
	}
	return b
}

type deckPkgInfo struct {
	version string // the manifest's Version, e.g. 0.1.0.0
	code    string // CodePath, e.g. bin/plugin.js
	sum     [32]byte
	ok      bool
}

// readDeckPkg reads the manifest and the code file's hash from a .streamDeckPlugin (a zip with one <uuid>.sdPlugin folder).
func readDeckPkg(b []byte) deckPkgInfo {
	var out deckPkgInfo
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return out
	}
	files := map[string]*zip.File{}
	for _, f := range zr.File {
		files[f.Name] = f
	}
	root := deckPluginUUID + ".sdPlugin/"
	read := func(name string, max int64) []byte {
		f := files[root+name]
		if f == nil || f.UncompressedSize64 > uint64(max) {
			return nil
		}
		rc, err := f.Open()
		if err != nil {
			return nil
		}
		defer rc.Close()
		data, err := io.ReadAll(io.LimitReader(rc, max))
		if err != nil {
			return nil
		}
		return data
	}
	var m struct {
		Version  string
		CodePath string
	}
	if json.Unmarshal(read("manifest.json", 1<<20), &m) != nil || m.CodePath == "" || strings.Contains(m.CodePath, "..") {
		return out
	}
	code := read(m.CodePath, 64<<20)
	if code == nil {
		return out
	}
	return deckPkgInfo{version: m.Version, code: m.CodePath, sum: sha256.Sum256(code), ok: true}
}

var deckPkg struct {
	mu      sync.Mutex
	src     string // "exe", "file" or ""
	path    string // the file beside the exe, when that's the source
	modTime time.Time
	info    deckPkgInfo
	// the installed copy, read again only when its code file changes
	instKey string
	instSum [32]byte
	instOK  bool
}

// deckPackage: the plugin Ether Link can install (from the exe, else beside it) and what's in it.
func deckPackage(exeDir string) (src string, info deckPkgInfo, data func() []byte) {
	deckPkg.mu.Lock()
	defer deckPkg.mu.Unlock()
	if b := embeddedDeckPlugin(); b != nil {
		if deckPkg.src != "exe" {
			deckPkg.src, deckPkg.info = "exe", readDeckPkg(b)
		}
		return "exe", deckPkg.info, embeddedDeckPlugin
	}
	p := filepath.Join(exeDir, deckPluginFile)
	st, err := os.Stat(p)
	if err != nil {
		deckPkg.src, deckPkg.info = "", deckPkgInfo{}
		return "", deckPkgInfo{}, nil
	}
	if deckPkg.src != "file" || deckPkg.path != p || !deckPkg.modTime.Equal(st.ModTime()) {
		b, _ := os.ReadFile(p)
		deckPkg.src, deckPkg.path, deckPkg.modTime, deckPkg.info = "file", p, st.ModTime(), readDeckPkg(b)
	}
	return "file", deckPkg.info, func() []byte { b, _ := os.ReadFile(p); return b }
}

// deckPluginsDir: where the Stream Deck app keeps its plugins (Windows: %APPDATA%\Elgato\StreamDeck\Plugins).
func deckPluginsDir() string {
	if a := os.Getenv("APPDATA"); a != "" {
		return filepath.Join(a, "Elgato", "StreamDeck", "Plugins")
	}
	return ""
}

// deckInstalled: is the plugin installed, and is its code the same as the package's? (same is false when unknown)
func deckInstalled(info deckPkgInfo) (installed, same bool) {
	dir := deckPluginsDir()
	if dir == "" {
		return false, false
	}
	root := filepath.Join(dir, deckPluginUUID+".sdPlugin")
	if _, err := os.Stat(filepath.Join(root, "manifest.json")); err != nil {
		return false, false
	}
	if !info.ok {
		return true, false
	}
	cp := filepath.Join(root, filepath.FromSlash(info.code))
	st, err := os.Stat(cp)
	if err != nil {
		return true, false
	}
	key := cp + "|" + st.ModTime().String() + "|" + strconv.FormatInt(st.Size(), 10)
	deckPkg.mu.Lock()
	defer deckPkg.mu.Unlock()
	if deckPkg.instKey != key {
		f, err := os.Open(cp)
		if err != nil {
			return true, false
		}
		h := sha256.New()
		_, err = io.Copy(h, io.LimitReader(f, 64<<20))
		f.Close()
		if err != nil {
			return true, false
		}
		deckPkg.instKey, deckPkg.instOK = key, true
		copy(deckPkg.instSum[:], h.Sum(nil))
	}
	return true, deckPkg.instOK && deckPkg.instSum == info.sum
}

// installDeckPlugin writes the package to the app data folder and opens it with the Stream Deck app.
func installDeckPlugin(appDir, exeDir string) string {
	src, _, data := deckPackage(exeDir)
	if src == "" {
		return "This build doesn't include the Stream Deck plugin."
	}
	if src == "file" {
		openFile(filepath.Join(exeDir, deckPluginFile))
		return ""
	}
	b := data()
	p := filepath.Join(appDir, deckPluginFile)
	if err := os.MkdirAll(appDir, 0o755); err != nil {
		return "Couldn't save the plugin: " + err.Error()
	}
	if err := writeAtomic(p, b); err != nil {
		return "Couldn't save the plugin: " + err.Error()
	}
	openFile(p)
	return ""
}

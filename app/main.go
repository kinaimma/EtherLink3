// SC · Ether Link: a portable Star Citizen toolbox (Wikelo tracker, mining data,
// HCN radio, blueprints, item finder, anti-AFK and live telemetry).
//
// The program serves an embedded web UI on 127.0.0.1 and opens it in a
// chromeless Microsoft Edge (or Chrome) app window. Everything it saves lives
// next to the executable, so the folder stays portable.
package main

import (
	"context"
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed web
var webFS embed.FS

// appVersion is the version shown in the app and sent to FrontierNav. A release built from a git tag sets it
// (tools/release/build.sh: -X main.appVersion=3.1.0-RC2); a build-3.ps1 build keeps this one.
var appVersion = "3.0.0"

const (
	saveFileName   = "wikelo-tracker-save.md"
	legacySettings = "sc-companion-settings.json" // read once if the new file doesn't exist yet
	maxBody        = 8 << 20
)

// appID, preferredPort and settingsFileName: edition.go (Interlink Portable has its own)

type app struct {
	dir, savePath, settingsPath, exportDir, cacheDir string
	token                                            string
	port                                             int

	closing atomic.Bool // shutting down: /api/hello stops answering, so a new launch doesn't hand over to this copy

	mu       sync.Mutex
	backedUp bool
	lastPing time.Time
	pinged   bool
	windows  map[string]*appWindow // open app windows by id (main + pop-outs)

	afk   *afkController
	tele  *telemetry
	ttool *teleTools // Raw data test tools (teletools.go)
	glog  *gameLog
	wiki  *wikiProxy
	uex   *uexProxy
	loot  *lootStore
	sig   *sigScan
	fleet *fleet
	fnav  *fnavApp  // FrontierNav: friends, fleet invites, party pop-ups (fnav.go)
	dacts *deckActs // Interlink's ship switches, shared with the Stream Deck (deckactions.go)
	deck  *deckLink // the Stream Deck plugin's link (streamdeck.go)
	fnavQ chan struct{}
	comp  *companion // the phone link (Ether Link only)
	gloc  *gameLocator
	game  *gameFiles
}

func main() {
	if os.Getenv("GOMEMLIMIT") == "" {
		// Ether Link 3: building a ship (and above all a big interior) from the game files briefly holds a lot; a soft
		// limit makes the collector keep up instead of letting the heap double (Carrack interior: 3.3 GB peak → 2.1 GB)
		debug.SetMemoryLimit(1800 << 20)
	}
	exe, err := os.Executable()
	if err != nil {
		fatal(err)
	}
	if r, err := filepath.EvalSymlinks(exe); err == nil {
		exe = r
	}
	dir := filepath.Dir(exe)

	// one copy at a time (stress test 12-20: two copies building one game cache and signing in to FrontierNav twice):
	// a second launch opens the running copy's window and exits. The lock settles launches at the same moment; the
	// port file finds a copy that couldn't get the usual port. A copy still starting gets a few seconds to answer.
	// A copy that is closing still holds the lock but no longer answers: once it's gone this launch carries on as the
	// first copy, instead of exiting with no window (regression check 12-20).
	if !firstInstance() {
		first := false
		for i := 0; i < 80 && !first; i++ { // 20 s: a closing copy takes up to ~10 s
			if url, ok := existingInstance(); ok {
				openWindow(url)
				return
			}
			time.Sleep(250 * time.Millisecond)
			first = firstInstance()
		}
		if !first {
			fatal(errors.New("another copy of Ether Link is still running but not answering. Wait a moment and open it again, or end it in Task Manager"))
		}
	}
	if url, ok := existingInstance(); ok { // an older Ether Link without the lock
		openWindow(url)
		return
	}

	a := &app{
		dir:          dir,
		savePath:     filepath.Join(dir, saveFileName),
		settingsPath: filepath.Join(dir, settingsFileName),
		exportDir:    filepath.Join(dir, "exports"),
		cacheDir:     filepath.Join(appDataDir(), "cache"),
		token:        randHex(16),
		lastPing:     time.Now(),
		windows:      map[string]*appWindow{},
	}
	a.afk = newAFK()
	a.tele = newTelemetry()
	a.tele.qt = newQTLog(filepath.Join(appDataDir(), "qtjumps.json"))
	a.ttool = newTeleTools(a.tele, appDataDir())
	a.glog = newGameLog()
	a.glog.remember(filepath.Join(appDataDir(), "handle.txt")) // (12-21) the name everywhere: the game's handle, kept for when it isn't running
	a.wiki = newWikiProxy(a.cacheDir)
	a.uex = newUEXProxy(a.cacheDir)
	a.fleet = newFleet()
	a.fleet.nameFn = a.glog.myHandle // (12-21) your fleet name is your game handle, whatever the page sends
	a.gloc = &gameLocator{settingsPath: a.settingsPath, glog: a.glog}
	rememberSettingsPath(a.settingsPath) // Portable: so Ether Link can bring its settings over (migrate.go)
	a.fnav, a.fnavQ = newFnavApp(appDataDir(), a.glog, a.fleet), make(chan struct{})
	a.tele.passFor = func() []passCandidate { // the telemetry passphrase from the game Ether Link uses (telepass.go)
		if cur := a.gloc.install(false); cur != nil {
			return passphrases(cur.Root)
		}
		return nil
	}
	a.glog.prefer = a.gloc.preferredRoot
	a.game = newGameFiles(a.gloc, filepath.Join(appDataDir(), "gamecache"))
	setPlaceNameSource(a.game)
	a.game.exportDir = filepath.Join(dir, "exports")
	a.game.cache.cleanLeftovers(a.game.exportDir) // before the server starts: no export or import can be running yet
	if !interlinkOnly() {
		a.comp = newCompanion(filepath.Join(appDataDir(), "companion"), a.fleet, a.tele, a.game)
		a.comp.glog, a.comp.gcfg = a.glog, &gameCfg{glog: a.glog, loc: a.gloc, cache: a.cacheDir}
		a.fleet.phones = a.comp.phones
	}

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", preferredPort))
	if err != nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			fatal(fmt.Errorf("could not open a local port: %w", err))
		}
	}
	a.port = ln.Addr().(*net.TCPAddr).Port
	_ = writeAtomic(filepath.Join(appDataDir(), "instance.port"), []byte(strconv.Itoa(a.port)))
	startShared() // (12-24) Ether Link and Interlink Portable: the first started runs the HUD, Stream Deck and FrontierNav
	a.dacts = &deckActs{t: a.tele}
	a.deck = newDeckLink(appDataDir(), dir, a.port, a.tele, a.glog, a.dacts)

	srv := &http.Server{Handler: a.routes(), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fatal(err)
		}
	}()

	url := a.url()
	a.fnav.start(a.fnavQ)
	hudStart(fmt.Sprintf("http://127.0.0.1:%d/hud.html?t=%s", a.port, a.token)) // the window is only made when the HUD is turned on
	if os.Getenv("SCC_HEADLESS") != "" {                                        // testing: serve only
		fmt.Println(url)
		select {}
	}
	browserExtra = gpuArgs(a.settingsPath)
	proc := openWindow(url)
	a.lifecycle(proc)
	a.closing.Store(true)
	a.deck.close()
	a.afk.stop()
	a.ttool.shutdown() // a telemetry recording is written out, not cut off (stress test 12-20)
	a.tele.setEnabled(false, "")
	close(a.fnavQ)
	a.fleet.stop()
	if a.comp != nil {
		a.comp.stop()
	}
	// requests in flight (a save, a settings write) get a moment to finish; streams that never end are then cut
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	if srv.Shutdown(ctx) != nil {
		_ = srv.Close()
	}
	cancel()
}

// browserExtra: extra flags for the app window (Settings → 3D graphics "off" turns
// off the browser's GPU acceleration; by default the graphics card is used).
var browserExtra []string

func gpuArgs(settingsPath string) []string {
	b, err := os.ReadFile(settingsPath)
	if err != nil {
		return nil
	}
	var s struct {
		App struct {
			GPU string `json:"gpu"`
		} `json:"app"`
	}
	if json.Unmarshal(b, &s) == nil && s.App.GPU == "off" {
		return []string{"--disable-gpu"}
	}
	return nil
}

var reFeatureID = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)

// mergeSettings applies a partial settings object (top-level sections; null
// deletes) onto the file, so windows only overwrite what they changed.
// Call with a.mu held.
func (a *app) mergeSettings(part []byte) ([]byte, error) {
	var upd map[string]json.RawMessage
	if err := json.Unmarshal(part, &upd); err != nil {
		return nil, err
	}
	cur := map[string]json.RawMessage{}
	if b, err := os.ReadFile(a.settingsPath); err == nil {
		m, ok := settingsObject(b)
		if !ok {
			// never merge over a file that won't parse: only the new sections would be left (stress test 12-20).
			// The last good copy, as GET /api/settings does, or refuse.
			_ = os.WriteFile(a.settingsPath+".broken", b, 0o644)
			bak, berr := os.ReadFile(a.settingsPath + ".bak")
			if m, ok = settingsObject(bak); berr != nil || !ok {
				// no good copy either: start over from this save (the broken file is kept as .broken), as before;
				// refusing here left settings unsaveable until the file was deleted by hand (regression check 12-20)
				m = map[string]json.RawMessage{}
				log.Printf("settings: %s was unreadable and had no good backup; starting over (the broken one is kept as .broken)", filepath.Base(a.settingsPath))
			} else {
				log.Printf("settings: %s was unreadable; merged into the last good copy (the broken one is kept as .broken)", filepath.Base(a.settingsPath))
			}
		}
		cur = m
	} else if !os.IsNotExist(err) {
		return nil, err // can't read it now (locked by antivirus...): don't replace it with only the new sections
	} else if b, err := os.ReadFile(filepath.Join(a.dir, legacySettings)); err == nil && !interlinkOnly() {
		_ = json.Unmarshal(b, &cur)
	}
	if cur == nil {
		cur = map[string]json.RawMessage{}
	}
	for k, v := range upd {
		if string(v) == "null" {
			delete(cur, k)
		} else {
			cur[k] = v
		}
	}
	return json.MarshalIndent(cur, "", " ")
}

// settingsObject: b parsed as a JSON object (the settings file is always one; an array, a scalar or null is not)
func settingsObject(b []byte) (map[string]json.RawMessage, bool) {
	var m map[string]json.RawMessage
	if json.Unmarshal(b, &m) != nil || m == nil {
		return nil, false
	}
	return m, true
}

func isSettingsObject(b []byte) bool { _, ok := settingsObject(b); return ok }

func (a *app) url() string { return fmt.Sprintf("http://127.0.0.1:%d/?t=%s", a.port, a.token) }

// lifecycle keeps the server alive while the window is open. It exits when the
// dedicated browser process ends, or when the page says goodbye and doesn't
// come back. The long-silence fallback is skipped while anti-AFK or telemetry
// is running, because background windows can be throttled or put to sleep.
func (a *app) lifecycle(proc waiter) {
	done := make(chan struct{}, 1)
	if proc != nil {
		go func() {
			start := time.Now()
			proc.Wait()
			if time.Since(start) > 8*time.Second {
				done <- struct{}{}
			}
		}()
	}
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	start := time.Now()
	for {
		select {
		case <-done:
			return
		case <-t.C:
			busy := a.afk.isRunning() || a.tele.isEnabled()
			a.mu.Lock()
			closed := allWindowsClosed(a.windows, time.Now(), busy)
			pinged := a.pinged
			a.mu.Unlock()
			if closed {
				return
			}
			if !busy && !pinged && time.Since(start) > 3*time.Minute {
				return
			}
		}
	}
}

// seen notes activity from a page that didn't say which window it is.
func (a *app) seen() {
	a.mu.Lock()
	a.lastPing, a.pinged = time.Now(), true
	a.mu.Unlock()
}

// appWindow is one open app window: the main one or a pop-out. Each page
// pings with its own id and says goodbye with it when it closes.
type appWindow struct{ last, bye time.Time }

func (a *app) touch(win string) {
	a.mu.Lock()
	now := time.Now()
	a.lastPing, a.pinged = now, true
	w := a.windows[win]
	if w == nil {
		w = &appWindow{}
		a.windows[win] = w
	}
	w.last = now
	a.mu.Unlock()
}

// allWindowsClosed reports whether every window the app has seen is gone:
// it said goodbye more than 6 s ago (a reload pings again within that) or,
// unless anti-AFK or telemetry is running, went silent for 4 minutes.
func allWindowsClosed(ws map[string]*appWindow, now time.Time, busy bool) bool {
	if len(ws) == 0 {
		return false
	}
	for _, w := range ws {
		if !w.bye.IsZero() && !w.last.After(w.bye) {
			if now.Sub(w.bye) < 6*time.Second {
				return false // closing or reloading
			}
			continue
		}
		if busy || now.Sub(w.last) < 4*time.Minute {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------- routes

func (a *app) routes() http.Handler {
	if a.dacts == nil { // tests build the routes alone
		a.dacts = &deckActs{t: a.tele}
	}
	mux := http.NewServeMux()
	sub, _ := fs.Sub(webFS, "web")
	static := http.FileServer(http.FS(sub))
	if d := os.Getenv("SCC_WEBDIR"); d != "" { // testing: serve the web folder from disk
		static = http.FileServer(http.Dir(d))
	}
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			a.mu.Lock()
			a.pinged = true // the page pings with its window id right after loading
			a.mu.Unlock()
		}
		// pages are never cached; their scripts, styles and pictures are, checked by content (KinaImma 12-24, snappy):
		// a reload asks "still this?" and gets "304 Not Modified", and the browser keeps their compiled code between starts
		if p := r.URL.Path; p == "/" || strings.HasSuffix(p, ".html") {
			w.Header().Set("Cache-Control", "no-store")
		} else if tag := webETag(sub, p); tag != "" {
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("ETag", tag)
		} else {
			w.Header().Set("Cache-Control", "no-store")
		}
		if interlinkOnly() && (r.URL.Path == "/" || r.URL.Path == "/index.html") {
			r = r.Clone(r.Context()) // Interlink Portable: its own page (only Interlink's scripts)
			r.URL.Path = "/portable.html"
		}
		w.Header().Set("Content-Security-Policy",
			"default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' data: https:; media-src 'self' blob: https: http:; connect-src 'self'")
		static.ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/hello", func(w http.ResponseWriter, r *http.Request) {
		if a.closing.Load() {
			http.Error(w, "closing", http.StatusServiceUnavailable)
			return
		}
		// (RC4 check) the address carries the token: only for another copy of Ether Link (no Origin), never a web page
		if o := r.Header.Get("Origin"); o != "" {
			writeJSON(w, map[string]string{"app": appID})
			return
		}
		writeJSON(w, map[string]string{"app": appID, "url": a.url()})
	})
	mux.HandleFunc("/api/info", a.auth(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"version": appVersion, "dir": a.dir, "savePath": a.savePath, "settingsPath": a.settingsPath,
			"exportDir": a.exportDir, "cacheDir": a.cacheDir, "platform": platformName(), "edition": editionName(),
			"debug": debugToolsOn(), // debugtools.go: RC-only tools show on the page
		})
	}))

	// Wikelo save file (markdown) ------------------------------------------
	mux.HandleFunc("/api/load", a.auth(func(w http.ResponseWriter, r *http.Request) {
		a.seen()
		b, err := os.ReadFile(a.savePath)
		if err != nil && !os.IsNotExist(err) {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, map[string]any{"path": a.savePath, "exportDir": a.exportDir, "text": string(b), "exists": err == nil})
	}))
	mux.HandleFunc("/api/save", a.auth(a.post(func(w http.ResponseWriter, r *http.Request, body []byte) {
		a.mu.Lock()
		defer a.mu.Unlock()
		if !a.backedUp {
			if old, err := os.ReadFile(a.savePath); err == nil && len(old) > 0 {
				_ = os.WriteFile(a.savePath+".bak", old, 0o644)
			}
			a.backedUp = true
		}
		if err := writeAtomic(a.savePath, body); err != nil {
			http.Error(w, "could not write save file: "+err.Error(), 500)
			return
		}
		writeJSON(w, map[string]string{"path": a.savePath})
	})))
	mux.HandleFunc("/api/export", a.auth(a.post(func(w http.ResponseWriter, r *http.Request, body []byte) {
		name := safeName(r.Header.Get("X-Filename"))
		if err := os.MkdirAll(a.exportDir, 0o755); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		p := filepath.Join(a.exportDir, name)
		if err := writeAtomic(p, body); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		writeJSON(w, map[string]string{"path": p})
	})))
	mux.HandleFunc("/api/open-folder", a.auth(func(w http.ResponseWriter, r *http.Request) {
		target := a.exportDir
		switch r.URL.Query().Get("which") {
		case "app":
			target = a.dir
		case "gamecache": // Systems › Game folder: the ship cache, every channel and game build (the player can delete them)
			target = a.game.cache.root
		case "sigcaps": // Regolith › Signature Scanner › Save what it sees (a debug tool, debugtools.go)
			if !debugToolsOn() {
				http.NotFound(w, r)
				return
			}
			target = filepath.Join(appDataDir(), "signature-captures")
		}
		_ = os.MkdirAll(target, 0o755)
		openFolder(target)
		writeJSON(w, map[string]bool{"ok": true})
	}))

	// App settings (JSON) ---------------------------------------------------
	mux.HandleFunc("/api/settings", a.auth(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			body, ok := readBody(w, r)
			if !ok {
				return
			}
			if _, ok := settingsObject(body); !ok { // (stress test 12-20) an array or a scalar would replace every setting
				http.Error(w, "settings must be a JSON object", 400)
				return
			}
			var err error
			a.mu.Lock()
			if r.URL.Query().Get("merge") == "1" {
				body, err = a.mergeSettings(body)
			}
			if err == nil {
				// the last good settings stay beside them (.bak): a file broken by a crash or a full disk is recovered from it
				if old, rerr := os.ReadFile(a.settingsPath); rerr == nil && len(old) > 2 && isSettingsObject(old) {
					_ = writeAtomic(a.settingsPath+".bak", old)
				}
				err = writeAtomic(a.settingsPath, body)
			}
			a.mu.Unlock()
			if err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
			writeJSON(w, map[string]bool{"ok": true})
			return
		}
		b, err := os.ReadFile(a.settingsPath)
		if os.IsNotExist(err) && !interlinkOnly() {
			b, err = os.ReadFile(filepath.Join(a.dir, legacySettings))
		}
		if err != nil && !os.IsNotExist(err) {
			// (stress test 12-20) a file we can't read right now (locked) is not "no settings": the page would start from
			// defaults and save them over the real ones
			http.Error(w, "could not read settings: "+err.Error(), 500)
			return
		}
		if err == nil && !isSettingsObject(b) { // broken (a crash mid-write, a full disk, a hand edit): the last good copy
			a.mu.Lock()
			if bak, berr := os.ReadFile(a.settingsPath + ".bak"); berr == nil && isSettingsObject(bak) {
				_ = os.WriteFile(a.settingsPath+".broken", b, 0o644)
				log.Printf("settings: %s was unreadable; restored the last good copy (the broken one is kept as .broken)", filepath.Base(a.settingsPath))
				_ = writeAtomic(a.settingsPath, bak)
				b = bak
			} else {
				b = nil
			}
			a.mu.Unlock()
		}
		if err != nil || b == nil {
			b = []byte("{}")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(b)
	}))

	// Heartbeat --------------------------------------------------------------
	mux.HandleFunc("/api/ping", a.auth(func(w http.ResponseWriter, r *http.Request) {
		a.touch(r.URL.Query().Get("w"))
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("/api/bye", a.auth(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		id := r.URL.Query().Get("w")
		if win := a.windows[id]; win != nil {
			win.bye = time.Now()
		} else {
			a.windows[id] = &appWindow{bye: time.Now()}
		}
		a.mu.Unlock()
		w.WriteHeader(204)
	}))

	// Feature backends ---------------------------------------------------------
	// Interlink (both editions): telemetry, Fleet, the game files and their cache, Game.log
	mux.HandleFunc("/api/telemetry/state", a.auth(a.tele.handleState))
	mux.HandleFunc("/api/telemetry/jumps", a.auth(func(w http.ResponseWriter, r *http.Request) { a.tele.qt.handle(w, r) })) // quantum jumps flown (qtlog.go)
	mux.HandleFunc("/api/hud", a.auth(a.handleHud))
	mux.HandleFunc("/api/fleet", a.auth(a.fleet.handle))
	mux.HandleFunc("/api/fnav", a.auth(a.fnav.handle))
	mux.HandleFunc("/api/move", a.auth(a.handleMove)) // from Interlink Portable to Ether Link (migrate.go)
	mux.HandleFunc("/api/telemetry/config", a.auth(a.tele.handleConfig))
	mux.HandleFunc("/api/telemetry/actions", a.auth(a.tele.handleActions))
	mux.HandleFunc("/api/telemetry/test", a.auth(a.ttool.handleTest))
	mux.HandleFunc("/api/telemetry/record", a.auth(a.ttool.handleRecord))
	mux.HandleFunc("/api/telemetry/action", a.auth(a.dacts.handle)) // Interlink switches (deckactions.go)
	mux.HandleFunc("/api/streamdeck", a.auth(a.deck.handle))        // the Stream Deck app's status and settings (streamdeck.go)
	mux.HandleFunc("/api/deck/state", a.deck.deckAuth(a.deck.handleState))
	mux.HandleFunc("/api/deck/action", a.deck.deckAuth(a.deck.handleAction))
	mux.HandleFunc("/api/telemetry/setup", a.auth(a.handleTeleSetup))
	mux.HandleFunc("/api/m3d", a.auth((&m3dData{dir: a.dir, game: a.game}).handle))
	mux.HandleFunc("/api/game", a.auth(a.game.handle))
	mux.HandleFunc("/api/game/cache", a.auth(a.game.pb.handle))
	mux.HandleFunc("/api/gamelog", a.auth(a.glog.handle))
	mux.HandleFunc("/api/game/build", a.auth(a.glog.handleBuild))
	if interlinkOnly() { // Portable: only the names Interlink uses (On foot's item names, station names)
		gd := &gameData{dir: a.dir, game: a.game}
		mux.HandleFunc("/api/gamedata", a.auth(func(w http.ResponseWriter, r *http.Request) {
			if n := r.URL.Query().Get("name"); n != "gearnames" && n != "places" {
				http.Error(w, "unknown data set", 404)
				return
			}
			gd.handle(w, r)
		}))
	}
	if !interlinkOnly() { // the rest of Ether Link (Interlink Portable has none of it)
		mux.HandleFunc("/api/afk", a.auth(a.afk.handle))
		mux.HandleFunc("/api/wiki", a.auth(a.wiki.handle))
		mux.HandleFunc("/api/cache/clear", a.auth(func(w http.ResponseWriter, r *http.Request) {
			n := a.wiki.clear() + a.uex.clear()
			writeJSON(w, map[string]int{"removed": n})
		}))
		mux.HandleFunc("/api/radio/discover", a.auth(handleRadioDiscover))
		mux.HandleFunc("/api/radio/meta", a.auth(handleRadioMeta))
		gd := &gameData{dir: a.dir, game: a.game}
		mux.HandleFunc("/api/gamedata", a.auth(gd.handle))
		mux.HandleFunc("/api/asset", a.auth(gd.handleAsset))
		mux.HandleFunc("/api/outfitart", a.auth((&outfitArt{dir: a.dir, game: a.game}).handle))
		mux.HandleFunc("/api/gamecfg", a.auth((&gameCfg{glog: a.glog, loc: a.gloc, cache: a.cacheDir}).handle))
		mux.HandleFunc("/api/radio/stream", a.auth(handleRadioStream))
		mux.HandleFunc("/api/hcn/news", a.auth(handleHCNNews(a.cacheDir)))
		if a.loot == nil {
			a.loot = &lootStore{dir: a.dir, game: a.game}
		}
		mux.HandleFunc("/api/loot", a.auth(a.loot.handle))
		mux.HandleFunc("/api/loot/near", a.auth(a.loot.handleNear))
		if a.sig == nil {
			a.sig = newSigScan(appDataDir())
		}
		mux.HandleFunc("/api/sigscan", a.auth(a.sig.handle))
		mux.HandleFunc("/api/sigscan/capture", a.auth(a.sig.handleCapture))
		sig := a.sig
		hudSigCap = func() { // debug tool (debugtools.go); the hotkey is pressed in game, so it's in front already
			if debugToolsOn() {
				sig.captureWhenFront(0, 2*time.Second)
			}
		}
		mux.HandleFunc("/api/uex", a.auth(a.uex.handle))
		mux.HandleFunc("/api/uex/history", a.auth(a.uex.handleHistory))
		mux.HandleFunc("/api/credits-art", a.auth(a.handleCreditsArt))
		if a.comp != nil {
			mux.HandleFunc("/api/companion", a.auth(a.comp.handle))
		}
	}
	mux.HandleFunc("/api/open-external", a.auth(func(w http.ResponseWriter, r *http.Request) {
		u := r.URL.Query().Get("u")
		if !strings.HasPrefix(u, "https://") && !strings.HasPrefix(u, "http://") {
			http.Error(w, "only web links", 400)
			return
		}
		openExternal(u)
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("/api/window", a.auth(func(w http.ResponseWriter, r *http.Request) {
		f, v := r.URL.Query().Get("f"), r.URL.Query().Get("v")
		if !reFeatureID.MatchString(f) || len(v) > 200 {
			http.Error(w, "bad feature", 400)
			return
		}
		u := a.url() + "&pop=1&f=" + url.QueryEscape(f)
		if v != "" {
			u += "&v=" + url.QueryEscape(v)
		}
		openAppWindow(u, "1180,860")
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("/api/popout", a.auth(func(w http.ResponseWriter, r *http.Request) {
		u := r.URL.Query().Get("u")
		if !strings.HasPrefix(u, "https://www.hcnradio.com/") && !strings.HasPrefix(u, "https://hcnradio.com/") {
			http.Error(w, "not allowed", 400)
			return
		}
		openPopout(u)
		writeJSON(w, map[string]bool{"ok": true})
	}))
	return a.guardHost(mux)
}

func (a *app) post(h func(http.ResponseWriter, *http.Request, []byte)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", 405)
			return
		}
		a.seen()
		body, ok := readBody(w, r)
		if !ok {
			return
		}
		h(w, r, body)
	}
}

// readBody: the request body, at most maxBody; a bigger one is refused (413) rather than cut short and saved as if whole
// (stress test 12-20)
func readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	// (12-21 drill) a body sent a byte at a time held its connection forever: a minute is plenty for a local body
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(time.Minute))
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBody))
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, err.Error(), 400)
		}
		return nil, false
	}
	return body, true
}

// guardHost rejects requests whose Host isn't our loopback address (blocks
// DNS-rebinding tricks from web pages).
func (a *app) guardHost(next http.Handler) http.Handler {
	ok := map[string]bool{
		fmt.Sprintf("127.0.0.1:%d", a.port): true,
		fmt.Sprintf("localhost:%d", a.port): true,
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ok[r.Host] {
			http.Error(w, "forbidden", 403)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *app) auth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		t := r.Header.Get("X-Token")
		if t == "" {
			t = r.URL.Query().Get("t")
		}
		if t != a.token {
			http.Error(w, "bad token", 403)
			return
		}
		h(w, r)
	}
}

// ---------------------------------------------------------------- helpers

// existingInstance: a running copy's URL: on the usual port, or the one it wrote down (instance.port)
func existingInstance() (string, bool) {
	ports := []int{preferredPort}
	if b, err := os.ReadFile(filepath.Join(appDataDir(), "instance.port")); err == nil {
		if p, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil && p > 0 && p < 65536 && p != preferredPort {
			ports = append(ports, p)
		}
	}
	c := http.Client{Timeout: 800 * time.Millisecond}
	for _, port := range ports {
		resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/hello", port))
		if err != nil {
			continue
		}
		var j struct{ App, URL string }
		ok := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&j) == nil && j.App == appID && j.URL != ""
		resp.Body.Close()
		if ok {
			return j.URL, true
		}
	}
	return "", false
}

// writeAtomic: the whole file or the old one, never half (stress test 12-20): a temp file of its own (two writes of one
// path can't trample each other's), flushed to disk before it replaces the old file
func writeAtomic(path string, data []byte) error { return writeFileAtomic(path, data, true) }

// writeFileAtomic: as writeAtomic; sync=false skips the flush to disk (the game cache writes tens of thousands of files
// and lists each in its record only after it's written, so a lost file is simply built again)
func writeFileAtomic(path string, data []byte, sync bool) error {
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, err = f.Write(data)
	if err == nil && sync {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

var unsafeChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func safeName(s string) string {
	s = unsafeChars.ReplaceAllString(filepath.Base(s), "_")
	s = strings.Trim(s, "._")
	if s == "" {
		s = "wikelo-tracker-" + time.Now().Format("2006-01-02_1504")
	}
	low := strings.ToLower(s)
	if !strings.HasSuffix(low, ".md") && !strings.HasSuffix(low, ".txt") {
		s += ".md"
	}
	return s
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func randHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

type waiter interface{ Wait() error }

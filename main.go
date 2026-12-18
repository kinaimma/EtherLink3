// SC · Ether Link: a portable Star Citizen toolbox (Wikelo tracker, mining data,
// HCN radio, blueprints, item finder, anti-AFK and live telemetry).
//
// The program serves an embedded web UI on 127.0.0.1 and opens it in a
// chromeless Microsoft Edge (or Chrome) app window. Everything it saves lives
// next to the executable, so the folder stays portable.
package main

import (
	"crypto/rand"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webFS embed.FS

const (
	appVersion     = "3.0.0"
	saveFileName   = "wikelo-tracker-save.md"
	legacySettings = "sc-companion-settings.json" // read once if the new file doesn't exist yet
	maxBody        = 8 << 20
)

// appID, preferredPort and settingsFileName: edition.go (Interlink Portable has its own)

type app struct {
	dir, savePath, settingsPath, exportDir, cacheDir string
	token                                            string
	port                                             int

	mu       sync.Mutex
	backedUp bool
	lastPing time.Time
	pinged   bool
	windows  map[string]*appWindow // open app windows by id (main + pop-outs)

	afk   *afkController
	tele  *telemetry
	glog  *gameLog
	wiki  *wikiProxy
	uex   *uexProxy
	loot  *lootStore
	sig   *sigScan
	fleet *fleet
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

	if url, ok := existingInstance(); ok {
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
	a.glog = newGameLog()
	a.wiki = newWikiProxy(a.cacheDir)
	a.uex = newUEXProxy(a.cacheDir)
	a.fleet = newFleet()
	a.gloc = &gameLocator{settingsPath: a.settingsPath, glog: a.glog}
	a.glog.prefer = a.gloc.preferredRoot
	a.game = newGameFiles(a.gloc, filepath.Join(appDataDir(), "gamecache"))
	a.game.exportDir = filepath.Join(dir, "exports")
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

	srv := &http.Server{Handler: a.routes(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fatal(err)
		}
	}()

	url := a.url()
	if os.Getenv("SCC_HEADLESS") != "" { // testing: serve only
		fmt.Println(url)
		select {}
	}
	browserExtra = gpuArgs(a.settingsPath)
	proc := openWindow(url)
	a.lifecycle(proc)
	a.afk.stop()
	a.tele.setEnabled(false, "")
	a.fleet.stop()
	if a.comp != nil {
		a.comp.stop()
	}
	_ = srv.Close()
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
		_ = json.Unmarshal(b, &cur)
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
		w.Header().Set("Cache-Control", "no-store")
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
		writeJSON(w, map[string]string{"app": appID, "url": a.url()})
	})
	mux.HandleFunc("/api/info", a.auth(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{
			"version": appVersion, "dir": a.dir, "savePath": a.savePath, "settingsPath": a.settingsPath,
			"exportDir": a.exportDir, "cacheDir": a.cacheDir, "platform": platformName(), "edition": editionName(),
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
		case "sigcaps": // Regolith › Signature Scanner › Save what it sees
			target = filepath.Join(appDataDir(), "signature-captures")
		}
		_ = os.MkdirAll(target, 0o755)
		openFolder(target)
		writeJSON(w, map[string]bool{"ok": true})
	}))

	// App settings (JSON) ---------------------------------------------------
	mux.HandleFunc("/api/settings", a.auth(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			body, err := io.ReadAll(io.LimitReader(r.Body, maxBody))
			if err != nil || !json.Valid(body) {
				http.Error(w, "invalid JSON", 400)
				return
			}
			a.mu.Lock()
			if r.URL.Query().Get("merge") == "1" {
				body, err = a.mergeSettings(body)
			}
			if err == nil {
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
		if err != nil {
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
	mux.HandleFunc("/api/fleet", a.auth(a.fleet.handle))
	mux.HandleFunc("/api/telemetry/config", a.auth(a.tele.handleConfig))
	mux.HandleFunc("/api/telemetry/actions", a.auth(a.tele.handleActions))
	mux.HandleFunc("/api/m3d", a.auth((&m3dData{dir: a.dir, game: a.game}).handle))
	mux.HandleFunc("/api/game", a.auth(a.game.handle))
	mux.HandleFunc("/api/game/cache", a.auth(a.game.pb.handle))
	mux.HandleFunc("/api/gamelog", a.auth(a.glog.handle))
	mux.HandleFunc("/api/game/build", a.auth(a.glog.handleBuild))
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
		body, err := io.ReadAll(io.LimitReader(r.Body, maxBody))
		if err != nil {
			http.Error(w, err.Error(), 400)
			return
		}
		h(w, r, body)
	}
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

func existingInstance() (string, bool) {
	c := http.Client{Timeout: 800 * time.Millisecond}
	resp, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/hello", preferredPort))
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()
	var j struct{ App, URL string }
	if json.NewDecoder(resp.Body).Decode(&j) != nil || j.App != appID || j.URL == "" {
		return "", false
	}
	return j.URL, true
}

func writeAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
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

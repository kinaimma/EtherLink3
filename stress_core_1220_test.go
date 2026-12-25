package main

// Regression tests for the stress test of 2026-12-20 (server, system code and the game cache's lifecycle).

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// testApp: an app with only what routes() needs, its files in temp folders
func testApp(t *testing.T) (*app, http.Handler) {
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	dir := t.TempDir()
	a := &app{dir: dir, savePath: filepath.Join(dir, saveFileName), settingsPath: filepath.Join(dir, settingsFileName),
		exportDir: filepath.Join(dir, "exports"), token: "tok", port: 1, windows: map[string]*appWindow{}, game: &gameFiles{}}
	return a, a.routes()
}

func call(h http.Handler, method, path string, body []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "http://127.0.0.1:1"+path, bytes.NewReader(body))
	r.Host = "127.0.0.1:1"
	r.Header.Set("X-Token", "tok")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

// C1: a body over the limit is refused, not cut short and saved
func TestSaveBodyTooLarge(t *testing.T) {
	a, h := testApp(t)
	big := bytes.Repeat([]byte("x"), maxBody+10)
	for _, p := range []string{"/api/save", "/api/export", "/api/settings"} {
		if w := call(h, "POST", p, big); w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("%s: %d, want 413", p, w.Code)
		}
	}
	if _, err := os.Stat(a.savePath); err == nil {
		t.Fatal("a cut-short save was written")
	}
	if w := call(h, "POST", "/api/save", []byte("# ok")); w.Code != 200 {
		t.Fatalf("small save: %d", w.Code)
	}
}

// C2, C3: never merge over a settings file that doesn't parse; only an object is taken; a read error isn't "{}"
func TestSettingsBrokenFileAndShapes(t *testing.T) {
	a, h := testApp(t)
	good := []byte(`{"app":{"gpu":"on"},"radio":{"vol":3}}`)
	if w := call(h, "POST", "/api/settings", good); w.Code != 200 {
		t.Fatalf("save: %d", w.Code)
	}
	if w := call(h, "POST", "/api/settings", []byte(`{"app":{"gpu":"off"},"radio":{"vol":3}}`)); w.Code != 200 { // makes the .bak
		t.Fatalf("save 2: %d", w.Code)
	}
	_ = os.WriteFile(a.settingsPath, []byte(`{"app": {"gpu": "of`), 0o644) // cut short by a crash
	if w := call(h, "POST", "/api/settings?merge=1", []byte(`{"fleet":{"x":1}}`)); w.Code != 200 {
		t.Fatalf("merge: %d %s", w.Code, w.Body)
	}
	var m map[string]any
	b, _ := os.ReadFile(a.settingsPath)
	if json.Unmarshal(b, &m) != nil || m["radio"] == nil || m["fleet"] == nil {
		t.Fatalf("merged over the broken file: %s", b)
	}
	// no good backup either: starts over from this save (refusing left settings unsaveable for good: regression
	// check 12-20), the broken file kept as .broken
	_ = os.WriteFile(a.settingsPath, []byte(`[`), 0o644)
	_ = os.WriteFile(a.settingsPath+".bak", []byte(`[1]`), 0o644)
	if w := call(h, "POST", "/api/settings?merge=1", []byte(`{"fleet":{"x":2}}`)); w.Code != 200 {
		t.Fatalf("merge over broken, no backup: %d", w.Code)
	}
	if b, _ := os.ReadFile(a.settingsPath); string(b) == "[" || !strings.Contains(string(b), `"fleet"`) {
		t.Fatalf("not saved: %s", b)
	}
	if b, _ := os.ReadFile(a.settingsPath + ".broken"); string(b) != "[" {
		t.Fatalf("broken file not kept: %s", b)
	}
	for _, bad := range []string{`[1,2]`, `"x"`, `3`, `null`} {
		if w := call(h, "POST", "/api/settings", []byte(bad)); w.Code != 400 {
			t.Fatalf("%s accepted: %d", bad, w.Code)
		}
	}
	// a settings path that can't be read (here: a folder) is an error, not empty settings
	_ = os.Remove(a.settingsPath)
	_ = os.Mkdir(a.settingsPath, 0o755)
	if w := call(h, "GET", "/api/settings", nil); w.Code != 500 {
		t.Fatalf("unreadable settings: %d %s", w.Code, w.Body)
	}
	_ = os.Remove(a.settingsPath)
	if w := call(h, "GET", "/api/settings", nil); w.Code != 200 || strings.TrimSpace(w.Body.String()) != "{}" {
		t.Fatalf("no settings: %d %s", w.Code, w.Body)
	}
}

// C9: once closing, /api/hello stops answering (a new launch doesn't hand over to a copy that's going away)
func TestHelloWhileClosing(t *testing.T) {
	a, h := testApp(t)
	if w := call(h, "GET", "/api/hello", nil); w.Code != 200 {
		t.Fatalf("hello: %d", w.Code)
	}
	a.closing.Store(true)
	if w := call(h, "GET", "/api/hello", nil); w.Code != 503 {
		t.Fatalf("hello while closing: %d", w.Code)
	}
}

// C4: the loop's poll and a request's poll at once applied the log twice
func TestGamelogConcurrentPoll(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Game.log")
	f, _ := os.Create(p)
	for i := 0; i < 5000; i++ {
		fmt.Fprintf(f, "<2026-12-20T10:00:%02d.000Z> [Notice] filler %d\n", i%60, i)
	}
	fmt.Fprintf(f, "<2026-12-20T10:01:00.000Z> [Notice] <Join PU> address[1.2.3.4] port[1] shard[A]\n")
	fmt.Fprintf(f, "<2026-12-20T10:01:01.000Z> [Notice] <Join PU> address[1.2.3.4] port[1] shard[B]\n")
	f.Close()
	for trial := 0; trial < 10; trial++ {
		g := newGameLog()
		g.override = p
		var wg sync.WaitGroup
		for k := 0; k < 3; k++ {
			wg.Add(1)
			go func() { defer wg.Done(); g.poll() }()
		}
		wg.Wait()
		if len(g.st.Events) != 2 {
			t.Fatalf("trial %d: %d events, want 2 (the log was applied twice)", trial, len(g.st.Events))
		}
	}
}

// C11: a log with no newlines isn't held whole
func TestGamelogNoNewlines(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Game.log")
	_ = os.WriteFile(p, bytes.Repeat([]byte("x"), glPartialMax+4096), 0o644)
	g := newGameLog()
	g.override = p
	g.poll()
	if len(g.partial) > glPartialMax {
		t.Fatalf("partial line kept: %d bytes", len(g.partial))
	}
}

// C6: a backup from another channel isn't put back; backups made in the same second don't overwrite each other
func TestGamecfgBackups(t *testing.T) {
	game, cache := t.TempDir(), t.TempDir()
	live := filepath.Join(game, "LIVE")
	prof := filepath.Join(live, "user", "client", "0", "Profiles", "default")
	_ = os.MkdirAll(prof, 0o755)
	_ = os.WriteFile(filepath.Join(live, "Game.log"), []byte("x"), 0o644)
	_ = os.WriteFile(filepath.Join(live, "USER.cfg"), []byte("r_a=1"), 0o644)
	g := newGameLog()
	g.override = filepath.Join(live, "Game.log")
	c := &gameCfg{glog: g, cache: cache}
	post := func(body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		c.handle(w, httptest.NewRequest("POST", "/api/gamecfg", bytes.NewReader(b)))
		return w
	}
	mtime := func() int64 {
		st, _ := os.Stat(filepath.Join(live, "USER.cfg"))
		return st.ModTime().UnixMilli()
	}
	for i := 0; i < 3; i++ {
		if w := post(map[string]any{"kind": "usercfg", "text": fmt.Sprintf("r_a=%d", i+2), "mtime": mtime()}); w.Code != 200 {
			t.Fatalf("save %d: %d %s", i, w.Code, w.Body)
		}
	}
	ents, _ := os.ReadDir(c.backupDir())
	if len(ents) != 3 {
		t.Fatalf("%d backups, want 3", len(ents))
	}
	_ = os.WriteFile(filepath.Join(c.backupDir(), "usercfg-PTU-20261220-120000.cfg"), []byte("r_ptu=1"), 0o644)
	if w := post(map[string]any{"kind": "usercfg", "restore": "usercfg-PTU-20261220-120000.cfg"}); w.Code != 400 {
		t.Fatalf("PTU backup put into LIVE: %d", w.Code)
	}
	if w := post(map[string]any{"kind": "usercfg", "restore": ents[0].Name(), "mtime": mtime() - 5000}); w.Code != 409 {
		t.Fatalf("restore over a changed file: %d", w.Code)
	}
	if w := post(map[string]any{"kind": "usercfg", "restore": ents[0].Name()}); w.Code != 200 {
		t.Fatalf("restore: %d %s", w.Code, w.Body)
	}
}

// C7: the radio relay doesn't reach this PC or the LAN; only media types are passed on
func TestRadioPublicOnly(t *testing.T) {
	for _, a := range []string{"127.0.0.1:80", "[::1]:80", "10.0.0.1:80", "192.168.1.1:80", "169.254.169.254:80", "0.0.0.0:80", "[fe80::1]:80", "100.64.0.1:80", "[::ffff:127.0.0.1]:80"} {
		if publicOnly("tcp", a, (syscall.RawConn)(nil)) == nil {
			t.Fatalf("%s allowed", a)
		}
	}
	if err := publicOnly("tcp", "8.8.8.8:443", nil); err != nil {
		t.Fatalf("public address refused: %v", err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("secret")) }))
	defer srv.Close()
	w := httptest.NewRecorder()
	handleRadioStream(w, httptest.NewRequest("GET", "/api/radio/stream?url="+srv.URL, nil))
	if w.Code != 502 || strings.Contains(w.Body.String(), "secret") {
		t.Fatalf("loopback stream relayed: %d %q", w.Code, w.Body)
	}
	if radioType("text/html; charset=utf-8") != "audio/mpeg" || radioType("audio/aacp") != "audio/aacp" || radioType("application/javascript") != "audio/mpeg" {
		t.Fatal("radioType")
	}
}

// C8: the passphrase only goes to this PC or one at home, never to the internet
func TestTelemetryAddrLoopbackOnly(t *testing.T) {
	for a, want := range map[string]bool{"127.0.0.1:2942": true, "localhost:2942": true, "[::1]:2942": true, "127.0.0.2:1": true,
		"192.168.1.5:2942": true, "10.0.0.9:2942": true, "100.101.2.3:2942": true, "nosuchhost.invalid:2942": false, "8.8.8.8:2942": false, "[2001:db8::1]:2942": false, "evil.example:2942": false, "127.0.0.1": false, "127.0.0.1:0": false, ":2942": false} {
		if validAddr(a) != want {
			t.Fatalf("validAddr(%q) = %v", a, !want)
		}
	}
}

// C8: a stream from before setEnabled(false) writes nothing more
func TestTelemetryOldStreamAfterOff(t *testing.T) {
	te := newTelemetry()
	te.mu.Lock()
	gen := te.gen
	te.mu.Unlock()
	te.setEnabled(false, "")
	// what an old stream does after reading a frame: it must see it's no longer current
	te.mu.Lock()
	stale := te.gen != gen
	te.mu.Unlock()
	if !stale {
		t.Fatal("setEnabled didn't move the generation on")
	}
}

// C11: thirty clicks on Test queue one press
func TestAfkTestOneAtATime(t *testing.T) {
	c := newAFK()
	for i := 0; i < 30; i++ {
		w := httptest.NewRecorder()
		c.handle(w, httptest.NewRequest("POST", "/api/afk", strings.NewReader(`{"action":"test","delaySec":30}`)))
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.testing || time.Since(c.testAt) > 5*time.Second {
		t.Fatal("no test pending")
	}
}

// D7: a damaged meta.json is read from its .bak, and its files aren't swept as orphans
func TestCacheMetaDamaged(t *testing.T) {
	dir := t.TempDir()
	m := newMeta()
	m.Sizes["mesh/a.m3d.gz"] = 3
	m.Entries["item/ship.a.json.gz"] = &cacheEntry{Files: []string{"mesh/a.m3d.gz"}, Done: true}
	b, _ := json.Marshal(m)
	if err := writeMeta(dir, b, true); err != nil {
		t.Fatal(err)
	}
	if err := writeMeta(dir, b, true); err != nil { // the second save keeps the first as .bak
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "meta.json.bak")); err != nil {
		t.Fatal("no meta.json.bak")
	}
	_ = os.WriteFile(filepath.Join(dir, "meta.json"), []byte(`{"entries": {"item/`), 0o644)
	got, trusted := loadMetaChecked(dir)
	if trusted || got.Sizes["mesh/a.m3d.gz"] != 3 || got.Entries["item/ship.a.json.gz"] == nil {
		t.Fatalf("not recovered from .bak: trusted=%v %+v", trusted, got)
	}
	if _, err := os.Stat(filepath.Join(dir, "meta.json.broken")); err != nil {
		t.Fatal("damaged record not kept aside")
	}
	if _, trusted := loadMetaChecked(t.TempDir()); !trusted {
		t.Fatal("a new cache isn't damaged")
	}
}

// D9: the record is encoded outside the lock: a read isn't held up by a save
func TestCacheSaveOutsideLock(t *testing.T) {
	c := newTestCache(t, t.TempDir())
	c.dir = filepath.Join(c.root, "LIVE", "k")
	_ = os.MkdirAll(c.dir, 0o755)
	c.meta = newMeta()
	for i := 0; i < 3000; i++ {
		e := &cacheEntry{At: 1, Done: true}
		for j := 0; j < 8; j++ {
			f := fmt.Sprintf("mesh/some_long_ship_part_name_%d_%d.m3d.gz", i, j)
			e.Files = append(e.Files, f)
			c.meta.Sizes[f] = 123456
		}
		c.meta.Entries[fmt.Sprintf("item/ship.Ship_%d.json.gz", i)] = e
	}
	c.mu.Lock()
	c.dirty = true
	c.mu.Unlock()
	t0 := time.Now()
	c.saveLater()
	held := time.Since(t0)
	c.mu.Lock()
	c.flushLocked() // waits for it
	c.mu.Unlock()
	if got := loadMeta(c.dir); len(got.Entries) != 3000 {
		t.Fatalf("saved %d entries", len(got.Entries))
	}
	t.Logf("lock held %v for a %d-entry record", held, len(c.meta.Entries))
}

// D8: what a cut-short export or import left is removed at startup; nothing else is
func TestCacheCleanLeftovers(t *testing.T) {
	base := t.TempDir()
	root, imports, exports := filepath.Join(base, "gamecache"), filepath.Join(base, "imports"), filepath.Join(base, "exports")
	for _, d := range []string{filepath.Join(root, "LIVE", ".import-123", "mesh"), filepath.Join(root, "LIVE", "4.5-1"), imports, exports} {
		_ = os.MkdirAll(d, 0o755)
	}
	files := map[string]bool{ // path: should stay
		filepath.Join(imports, "upload-42.zip"):                false,
		filepath.Join(imports, "mine.zip"):                     true,
		filepath.Join(exports, "EtherLink-cache-LIVE.zip.tmp"): false,
		filepath.Join(exports, "EtherLink-cache-LIVE.zip"):     true,
		filepath.Join(exports, "wikelo.md"):                    true,
		filepath.Join(root, "LIVE", "4.5-1", "meta.json"):      true,
	}
	for p := range files {
		_ = os.WriteFile(p, []byte("x"), 0o644)
	}
	newTestCache(t, root).cleanLeftovers(exports)
	for p, stay := range files {
		if _, err := os.Stat(p); (err == nil) != stay {
			t.Fatalf("%s: there=%v, want %v", p, err == nil, stay)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "LIVE", ".import-123")); err == nil {
		t.Fatal(".import- folder left")
	}
}

// D3: while an import holds the cache, the cache build doesn't start and Data.p4k isn't opened
func TestCacheBusyExclusive(t *testing.T) {
	g := &gameFiles{cache: newTestCache(t, t.TempDir()), flights: map[string]*flight{}}
	g.pb = newPrebuild(g)
	if err := g.lockCache("import", "import once that's done"); err != nil {
		t.Fatal(err)
	}
	if err := g.lockCache("clear", "clear it once that's done"); err == nil {
		t.Fatal("clear beside an import")
	}
	if _, err := g.source(); err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("source opened during an import: %v", err)
	}
	g.pb.start()
	if g.pb.busy() {
		t.Fatal("cache build started during an import")
	}
	g.unlockCache()
	g.pb.mu.Lock()
	g.pb.running = true
	g.pb.mu.Unlock()
	if err := g.lockCache("import", "import once that's done"); err == nil {
		t.Fatal("import beside the cache build")
	}
}

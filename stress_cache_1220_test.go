package main

// Regression tests from the stress test of 2026-12-20 (the cache fixes made earlier that day; from the reviewers' scratch tests).

import (
	"archive/zip"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func writeTestZip(t *testing.T, out string, files map[string][]byte) {
	f, _ := os.Create(out)
	zw := zip.NewWriter(f)
	for n, b := range files {
		w, _ := zw.Create(n)
		w.Write(b)
	}
	zw.Close()
	f.Close()
}

// channel ".." key "..": dest escapes the cache root
func TestCacheImportDotDot(t *testing.T) {
	base := t.TempDir()
	lad := filepath.Join(base, "LocalAppData")
	root := filepath.Join(lad, "SCEtherLink", "gamecache")
	os.MkdirAll(root, 0o755)
	victim := filepath.Join(lad, "OtherApp", "precious.txt")
	os.MkdirAll(filepath.Dir(victim), 0o755)
	os.WriteFile(victim, []byte("x"), 0o644)
	info, _ := json.Marshal(cacheZipInfo{Format: 1, Key: "..", Channel: ".."})
	z := filepath.Join(base, "evil.zip")
	writeTestZip(t, z, map[string][]byte{"EtherLinkCache/cache.json": info, "EtherLinkCache/meta.json": []byte(`{"entries":{}}`)})
	c := newTestCache(t, root)
	_, err := c.importZip(z, &cacheIOState{})
	_, verr := os.Stat(victim)
	_ = err
	if verr != nil {
		t.Errorf("import of channel/key '..' deleted a file outside the cache: %v", verr)
	}
}

// meta.json naming a file outside the cache: evicted (deleted) on the next finish
func TestCacheImportMetaEscape(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "SCEtherLink", "gamecache")
	os.MkdirAll(root, 0o755)
	victim := filepath.Join(base, "Documents", "precious.txt")
	os.MkdirAll(filepath.Dir(victim), 0o755)
	os.WriteFile(victim, []byte("x"), 0o644)
	rel := "../../../../Documents/precious.txt"
	m := newMeta()
	m.Key, m.Channel, m.Ver = "k", "LIVE", copyVers()
	m.Entries["item/ship.Z.json.gz"] = &cacheEntry{At: 1, Done: true, Files: []string{rel}}
	m.Sizes[rel] = 9 << 30
	mb, _ := json.Marshal(m)
	info, _ := json.Marshal(cacheZipInfo{Format: 1, Key: "k", Channel: "LIVE"})
	z := filepath.Join(base, "evil.zip")
	writeTestZip(t, z, map[string][]byte{"EtherLinkCache/cache.json": info, "EtherLinkCache/meta.json": mb})
	c := newTestCache(t, root)
	if _, err := c.importZip(z, &cacheIOState{}); err != nil {
		t.Fatal(err)
	}
	c.open(&gameInstall{Channel: "LIVE", Key: "k", Version: "1"})
	c.begin("data/x.json.gz", []string{"data/x.json.gz"}, nil) // any later build, e.g. a picture or a data set
	c.put("data/x.json.gz", []byte("y"))
	c.finish("data/x.json.gz")
	if _, err := os.Stat(victim); err != nil {
		t.Errorf("a crafted meta.json made eviction delete %s: %v", victim, err)
	}
}

// files deleted on disk while running: has() says yes, put() refuses to rewrite, read() fails
func TestCacheDeletedWhileRunning(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, root)
	c.open(&gameInstall{Channel: "LIVE", Key: "k", Version: "1"})
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("doc"))
	c.finish("item/ship.A.json.gz")
	os.RemoveAll(root) // the player deletes the cache folder
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("doc")) // rebuilt
	c.finish("item/ship.A.json.gz")
	_, ok := c.read("item/ship.A.json.gz")
	if !ok {
		t.Errorf("after the folder was deleted a rebuilt file is never written again")
	}
}

// finish with no cache open: nil dereference
func TestCacheFinishNilMeta(t *testing.T) {
	c := newTestCache(t, t.TempDir())
	c.open(nil) // no game, no cache
	defer func() {
		if r := recover(); r != nil {
			t.Errorf("finish with no cache open panics: %v", r)
		}
	}()
	c.begin("tex/ship.x.34.webp", []string{"tex/ship.x.34.webp"}, nil)
	c.finish("tex/ship.x.34.webp")
}

// two writes of one path at once: the file is one of them, whole
func TestWriteAtomicConcurrent(t *testing.T) {
	p := filepath.Join(t.TempDir(), "c.json")
	a, b := make([]byte, 1<<20), make([]byte, 3<<19)
	for i := range a {
		a[i] = 'a'
	}
	for i := range b {
		b[i] = 'b'
	}
	for trial := 0; trial < 20; trial++ {
		var wg sync.WaitGroup
		for _, d := range [][]byte{a, b} {
			wg.Add(1)
			go func(d []byte) { defer wg.Done(); _ = writeAtomic(p, d) }(d)
		}
		wg.Wait()
		if got, _ := os.ReadFile(p); string(got) != string(a) && string(got) != string(b) {
			t.Fatalf("trial %d: a mixed or short file (%d bytes)", trial, len(got))
		}
	}
}

// newTestCache: a game cache whose background sweeps finish before the test's folder is removed (12-21 repeat runs:
// TestCacheWhy failed 2 runs in 5 with "directory not empty" when a sweep was still moving files at cleanup)
func newTestCache(t *testing.T, root string) *gameCache {
	c := newGameCache(root)
	t.Cleanup(c.bg.Wait)
	return c
}

// (12-21 drill, the impatient user) a second upload while one is still coming in is refused at once, and the first
// one's temp file goes away when its sender gives up
func TestCacheUploadOneAtATime(t *testing.T) {
	root := t.TempDir()
	g := &gameFiles{cache: newTestCache(t, filepath.Join(root, "gamecache")), flights: map[string]*flight{}}
	pr, pw := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		g.importUpload(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/game?upload=1", pr), "")
	}()
	_, _ = pw.Write([]byte("PK\x03\x04 a slow zip"))
	time.Sleep(100 * time.Millisecond)
	for i := 0; i < 4; i++ {
		w := httptest.NewRecorder()
		g.importUpload(w, httptest.NewRequest("POST", "/api/game?upload=1", strings.NewReader("PK")), "")
		if !strings.Contains(w.Body.String(), "already being sent") {
			t.Fatalf("second upload: %s", w.Body.String())
		}
	}
	pw.CloseWithError(io.ErrUnexpectedEOF) // the page was refreshed mid-upload
	<-done
	if es, _ := os.ReadDir(filepath.Join(root, "imports")); len(es) != 0 {
		t.Fatalf("left in imports: %v", es)
	}
	w := httptest.NewRecorder() // and the next try isn't refused as busy
	g.importUpload(w, httptest.NewRequest("POST", "/api/game?upload=1", strings.NewReader("not a zip")), "")
	if strings.Contains(w.Body.String(), "already being sent") {
		t.Fatalf("still refused after the first ended: %s", w.Body.String())
	}
}

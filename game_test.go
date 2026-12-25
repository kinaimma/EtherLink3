package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func fakeInstall(t *testing.T, root, version, build string) {
	t.Helper()
	os.MkdirAll(root, 0o755)
	os.WriteFile(filepath.Join(root, "Data.p4k"), []byte("x"), 0o644)
	os.WriteFile(filepath.Join(root, "build_manifest.id"), []byte(`{"Data":{"Branch":"sc-alpha-4.10.0","BuildId":"`+build+`","RequestedP4ChangeNum":"1","Version":"`+version+`"}}`), 0o644)
}

func TestLauncherLog(t *testing.T) {
	log := `{ "t":"2026-12-01", "[main][info] ": "[Pipeline] Installing Star Citizen PTU 5.0.0-ptu.13350365 at G:\\StarCitizen (type: update, forceDP: false)"  },
{ "t":"2026-12-03", "[main][info] ": "[Launcher::launch] Launching Star Citizen LIVE from (G:\\StarCitizen\\LIVE)"  },`
	got := parseLauncherLog(log)
	if len(got) != 2 || got[0] != `G:\StarCitizen\LIVE` || !strings.HasSuffix(got[1], "PTU") {
		t.Fatalf("got %q", got)
	}
}

func TestManualPathForms(t *testing.T) {
	lib := t.TempDir()
	fakeInstall(t, filepath.Join(lib, "LIVE"), "4.10.201.48085", "80cee23f-e14a-4ecd-8ed8-3b32b208fcd0")
	fakeInstall(t, filepath.Join(lib, "PTU"), "5.0.203.46557", "b359baba-436e-4d74-aedb-be1b3c6a8b70")
	for _, c := range []struct{ path, ch, want string }{
		{lib, "", "LIVE"},
		{lib, "PTU", "PTU"},
		{filepath.Join(lib, "PTU"), "", "PTU"},
		{filepath.Join(lib, "LIVE", "Data.p4k"), "", "LIVE"},
	} {
		var g *gameInstall
		for _, r := range manualRoots(c.path, c.ch) {
			if g = readInstall(r, "manual"); g != nil {
				break
			}
		}
		if g == nil || g.Channel != c.want {
			t.Fatalf("%s %s: got %+v", c.path, c.ch, g)
		}
	}
	g := readInstall(filepath.Join(lib, "LIVE"), "scan")
	if g.Key != "4.10.201.48085-80cee23f" {
		t.Fatalf("key %q", g.Key)
	}
}

func TestCacheRules(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, root)
	old := &gameInstall{Channel: "LIVE", Key: "4.10.1-aaaa"}
	c.open(old)
	for _, s := range []string{"A", "B"} {
		doc := "item/ship." + s + ".json.gz"
		c.begin(doc, []string{doc, "mesh/" + s + ".m3d.gz", "tex/shared.webp"}, nil)
		c.put(doc, []byte("doc"))
		c.put("mesh/"+s+".m3d.gz", make([]byte, 1000))
		c.put("tex/shared.webp", make([]byte, 500))
		c.finish(doc)
		time.Sleep(5 * time.Millisecond)
	}
	// rule 1: over the cap the least recently opened ship goes; the shared texture stays
	c.read("item/ship.A.json.gz") // A is now the most recent
	c.mu.Lock()
	c.evictLocked(c.totalLocked() - 1)
	_, hasB := c.meta.Entries["item/ship.B.json.gz"]
	_, hasA := c.meta.Entries["item/ship.A.json.gz"]
	c.mu.Unlock()
	if hasB || !hasA || !c.has("tex/shared.webp") || c.has("mesh/B.m3d.gz") {
		t.Fatalf("LRU: A=%v B=%v shared=%v meshB=%v", hasA, hasB, c.has("tex/shared.webp"), c.has("mesh/B.m3d.gz"))
	}
	if _, err := os.Stat(filepath.Join(root, "LIVE", old.Key, "mesh", "B.m3d.gz")); err == nil {
		t.Fatal("evicted file still on disk")
	}
	c.flush()
	// rule 3/4: a .tmp and an unlisted file are swept on the next open (unlisted ones in the background)
	orphanAge = 0
	os.WriteFile(filepath.Join(root, "LIVE", old.Key, "tex", "x.webp.tmp"), []byte("half"), 0o644)
	os.WriteFile(filepath.Join(root, "LIVE", old.Key, "tex", "stray.webp"), []byte("?"), 0o644)
	os.MkdirAll(filepath.Join(root, "LIVE", "3.0-old"), 0o755) // a third build: goes
	// rule 2 (Ether Link 3): a new build sweeps every other build of the channel at once (the cache build remakes it
	// all); they're moved to the trash and deleted in the background, so open doesn't wait on the delete
	nw := &gameInstall{Channel: "LIVE", Key: "4.10.2-bbbb"}
	c.open(nw)
	for _, d := range []string{old.Key, "3.0-old"} {
		if _, err := os.Stat(filepath.Join(root, "LIVE", d)); err == nil {
			t.Fatalf("%s kept", d)
		}
	}
	if p := c.pending(); len(p) != 0 {
		t.Fatalf("pending %v", p)
	}
	for i := 0; ; i++ { // the trash empties itself
		es, _ := os.ReadDir(filepath.Join(root, trashDir))
		if len(es) == 0 {
			break
		}
		if i > 200 {
			t.Fatalf("trash not emptied: %d left", len(es))
		}
		time.Sleep(10 * time.Millisecond)
	}
	if b := c.newestBuild(""); b != "" && strings.Contains(b, trashDir) {
		t.Fatalf("newest build from the trash: %s", b)
	}
	doc := "item/ship.A.json.gz"
	c.begin(doc, []string{doc}, nil)
	c.put(doc, []byte("doc2"))
	c.finish(doc)
	// rule 5
	c.clear()
	defer waitQuiet(root)
	if c.has(doc) {
		t.Fatal("clear kept files")
	}
	if tot, _, _ := c.usage(); tot != 0 {
		t.Fatalf("usage after clear %d", tot)
	}
}

func TestCacheSetVersions(t *testing.T) {
	orphanAge = 0
	root := t.TempDir()
	c := newTestCache(t, root)
	g := &gameInstall{Channel: "LIVE", Key: "4.10.3-cccc"}
	c.open(g)
	add := func(doc string, files ...string) {
		c.begin(doc, append([]string{doc}, files...), nil)
		c.put(doc, []byte("doc"))
		for _, f := range files {
			c.put(f, []byte("data"))
		}
		c.finish(doc)
	}
	add("item/ship.A.json.gz", "mesh/A.m3d.gz", "tex/shared.webp")
	add("item/wpn.W.json.gz", "mesh/W.m3d.gz", "tex/shared.webp")
	add("item/987_jacket_01.json.gz", "mesh/m_987_jacket.m3d.gz")
	add("tex/ship.A.34.webp")
	for _, s := range []string{"ships", "weapons", "outfits", "pictures"} {
		c.setBuilt(s, true)
	}
	c.flush()
	time.Sleep(20 * time.Millisecond) // let the first open's orphan sweep finish
	// a new ships version: ships and the ship pictures go; weapons, outfits and the texture weapons share stay
	old := cacheSetVersions["ships"]
	cacheSetVersions["ships"] = old + 1
	defer func() { cacheSetVersions["ships"] = old }()
	c.open(g)
	if c.has("item/ship.A.json.gz") || c.has("tex/ship.A.34.webp") || c.built("ships") || c.built("pictures") {
		t.Fatal("stale ship entries kept")
	}
	if !c.has("item/wpn.W.json.gz") || !c.has("tex/shared.webp") || !c.has("item/987_jacket_01.json.gz") || !c.built("weapons") || !c.built("outfits") {
		t.Fatal("entries of other sets dropped")
	}
	dir := filepath.Join(root, "LIVE", g.Key)
	for i := 0; ; i++ { // the ship's own mesh goes to the trash in the background
		if _, err := os.Stat(filepath.Join(dir, "mesh", "A.m3d.gz")); err != nil {
			break
		}
		if i > 200 {
			t.Fatal("orphaned mesh not moved out")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := os.Stat(filepath.Join(dir, "tex", "shared.webp")); err != nil {
		t.Fatal("shared texture moved out")
	}
	// skipping versions: anything that differs counts, newer or older
	c.flush()
	cacheSetVersions["outfits"] += 5
	defer func() { cacheSetVersions["outfits"] -= 5 }()
	c.open(g)
	if c.has("item/987_jacket_01.json.gz") || c.built("outfits") || !c.has("item/wpn.W.json.gz") {
		t.Fatal("outfits version jump not applied")
	}
	waitQuiet(root)
}

// waitQuiet: until the background sweep and delete are done (the test's folder is removed after it)
func waitQuiet(root string) {
	for i := 0; i < 300; i++ {
		time.Sleep(10 * time.Millisecond)
		trashMu.Lock()
		busy := trashBusy
		trashMu.Unlock()
		es, _ := os.ReadDir(filepath.Join(root, trashDir))
		if !busy && len(es) == 0 {
			return
		}
	}
}

// safety net: the channel's last complete build is kept while a new one builds, served read-only when the new one
// can't be read, and removed once the new one's ships are built
func TestCacheSafetyNet(t *testing.T) {
	orphanAge = 0
	root := t.TempDir()
	defer waitQuiet(root)
	c := newTestCache(t, root)
	old := &gameInstall{Channel: "LIVE", Version: "4.10.3", Key: "4.10.3-aaaa"}
	c.open(old)
	doc := "item/ship.A.json.gz"
	c.begin(doc, []string{doc}, nil)
	c.put(doc, []byte("old"))
	c.finish(doc)
	c.setBuilt("ships", true)
	c.flush()
	time.Sleep(20 * time.Millisecond)
	os.MkdirAll(filepath.Join(root, "LIVE", "3.0-junk"), 0o755) // incomplete: goes
	nw := &gameInstall{Channel: "LIVE", Version: "5.0.0", Key: "5.0.0-bbbb"}
	c.open(nw)
	if _, err := os.Stat(filepath.Join(root, "LIVE", old.Key)); err != nil {
		t.Fatal("last complete build not kept")
	}
	if _, err := os.Stat(filepath.Join(root, "LIVE", "3.0-junk")); err == nil {
		t.Fatal("incomplete build kept")
	}
	if c.has(doc) || c.fallback() != "" {
		t.Fatal("new build serves old files before any fallback")
	}
	if v := c.useFallback(); v != "4.10.3" {
		t.Fatalf("fallback %q", v)
	}
	if b, ok := c.read(doc); !ok || string(b) != "old" || c.writable() {
		t.Fatalf("fallback read %q %v writable %v", b, ok, c.writable())
	}
	c.put("item/ship.B.json.gz", []byte("x")) // read-only: ignored
	if c.has("item/ship.B.json.gz") {
		t.Fatal("wrote into the fallback")
	}
	// the next open (Detect again, or the game fixed) reads the new build again; its ships done, the old one goes
	c.open(nw)
	if c.fallback() != "" || !c.writable() {
		t.Fatal("fallback survived a reopen")
	}
	c.begin(doc, []string{doc}, nil)
	c.put(doc, []byte("new"))
	c.finish(doc)
	c.setBuilt("ships", true)
	if _, err := os.Stat(filepath.Join(root, "LIVE", old.Key)); err == nil {
		t.Fatal("old build kept after the new one's ships were built")
	}
	if b, _ := c.read(doc); string(b) != "new" {
		t.Fatalf("read %q", b)
	}
}

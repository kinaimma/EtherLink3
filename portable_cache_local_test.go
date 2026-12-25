package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// TestMakePortableCacheLocal fills a cache folder from a TestPackDirLocal folder, as an import would, for running
// Interlink Portable on it without the game. PACK_DIR=<dir> CACHE_ROOT=<.../SCEtherLink-Interlink/gamecache>
func TestMakePortableCacheLocal(t *testing.T) {
	dir, root := os.Getenv("PACK_DIR"), os.Getenv("CACHE_ROOT")
	if dir == "" || root == "" {
		t.Skip("set PACK_DIR and CACHE_ROOT")
	}
	var entries map[string][]string
	b, err := os.ReadFile(filepath.Join(dir, "entries.json"))
	if err != nil || json.Unmarshal(b, &entries) != nil {
		t.Fatal("entries.json", err)
	}
	c := newGameCache(root)
	c.open(&gameInstall{Channel: "LIVE", Key: "5.0.205.51942-90fb2cbd", Version: "5.0.205.51942"})
	entries["item/ships.json.gz"] = []string{"item/ships.json.gz"}
	_ = os.WriteFile(filepath.Join(dir, "item/ships.json.gz"), gzBytes([]byte("[]")), 0o644)
	for e, files := range entries {
		c.begin(e, files, nil)
		for _, f := range files {
			fb, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(f)))
			if err != nil {
				t.Fatal(err)
			}
			c.put(f, fb)
		}
		c.finish(e)
	}
	c.setBuilt("ships", true)
	c.open(nil) // writes the record
	c.bg.Wait()
	if !c.complete(packPoses) {
		t.Fatal("pack not complete")
	}
	t.Logf("cache at %s", c.dir)
}

package main

import (
	"path/filepath"
	"testing"
)

// patch day: why the cache builds, for the build screen
func TestCacheWhy(t *testing.T) {
	c := newTestCache(t, filepath.Join(t.TempDir(), "gc"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-aaaaaaaa", Version: "4.10.201"})
	if w, _ := c.reasons(); w == nil || w.Kind != "first" || w.To != "LIVE 4.10.201" {
		t.Fatalf("first build: %+v", w)
	}
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("A"))
	c.finish("item/ship.A.json.gz")
	for k := range cacheSetVersions {
		c.setBuilt(k, true)
	}
	if w, _ := c.reasons(); w != nil {
		t.Fatalf("all built, reason kept: %+v", w)
	}
	c.flush()

	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.202-bbbbbbbb", Version: "4.10.202"})
	if w, _ := c.reasons(); w == nil || w.Kind != "patch" || w.From != "LIVE 4.10.201" || w.To != "LIVE 4.10.202" {
		t.Fatalf("new patch: %+v", w)
	}
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("A"))
	c.finish("item/ship.A.json.gz")
	for k := range cacheSetVersions {
		c.setBuilt(k, true)
	}
	c.flush()

	// an Ether Link update that builds ships differently
	old := cacheSetVersions["ships"]
	cacheSetVersions["ships"] = old + 1
	defer func() { cacheSetVersions["ships"] = old }()
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.202-bbbbbbbb", Version: "4.10.202"})
	w, ws := c.reasons()
	if w != nil || ws["ships"] == nil || ws["ships"].Kind != "update" || ws["ships"].N != old || ws["ships"].M != old+1 {
		t.Fatalf("update: %+v %+v", w, ws["ships"])
	}
	c.setWhy("cargo", &cacheWhy{Kind: "repair", N: 3})
	if _, ws := c.reasons(); ws["cargo"] == nil || ws["cargo"].N != 3 {
		t.Fatalf("repair: %+v", ws)
	}
	c.setBuilt("ships", true)
	if _, ws := c.reasons(); ws["ships"] != nil {
		t.Fatal("ships built, reason kept")
	}
}

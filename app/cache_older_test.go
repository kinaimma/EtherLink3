package main

import (
	"path/filepath"
	"strings"
	"testing"
)

// Interlink Portable: an older patch's (or another channel's) ships are shown until this build's are built
func TestUseOlderShips(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, filepath.Join(root, "gc"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-aaaaaaaa", Version: "4.10.201"})
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("old A"))
	c.finish("item/ship.A.json.gz")
	c.setBuilt("ships", true)
	c.flush()

	for _, ch := range []string{"LIVE", "PTU"} { // a new patch on the same channel, and another channel
		c.open(&gameInstall{Channel: ch, Key: "4.10.202-bbbbbbbb", Version: "4.10.202"})
		if c.built("ships") {
			t.Fatal("new build has ships")
		}
		v := c.useOlderShips()
		if v != "LIVE 4.10.201" || !c.servingOlder() {
			t.Fatalf("%s: older ships %q, serving %v", ch, v, c.servingOlder())
		}
		if b, ok := c.read("item/ship.A.json.gz"); !ok || string(b) != "old A" {
			t.Fatalf("%s: old ship not served", ch)
		}
		c.put("item/ship.B.json.gz", []byte("x")) // read-only: nothing is written into the old build
		if _, ok := c.read("item/ship.B.json.gz"); ok {
			t.Fatalf("%s: wrote into the older build", ch)
		}
	}
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.202-bbbbbbbb", Version: "4.10.202"}) // the player chose to build
	if c.servingOlder() || c.fallback() != "" {
		t.Fatal("still serving the older build after reopening")
	}

	// ships made with another ship-model version aren't served
	old := cacheSetVersions["ships"]
	cacheSetVersions["ships"] = old + 1
	defer func() { cacheSetVersions["ships"] = old }()
	c.open(&gameInstall{Channel: "PTU", Key: "4.10.203-cccccccc", Version: "4.10.203"})
	if v := c.useOlderShips(); v != "" {
		t.Fatalf("served ships of another model version: %q", v)
	}
}

// a cache zip with another ship-model version: Interlink Portable refuses it, with a reason
func TestImportShipVersion(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, filepath.Join(root, "a"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-abcdef12", Version: "4.10.201"})
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("A"))
	c.finish("item/ship.A.json.gz")
	c.setBuilt("ships", true)
	out := filepath.Join(root, "x.zip")
	if err := c.exportZip(out, "interlink", &cacheIOState{}); err != nil {
		t.Fatal(err)
	}
	old := cacheSetVersions["ships"]
	cacheSetVersions["ships"] = old + 1
	defer func() { cacheSetVersions["ships"] = old }()
	edition = "interlink"
	defer func() { edition = "" }()
	d := newTestCache(t, filepath.Join(root, "b"))
	if _, err := d.importZip(out, &cacheIOState{}); err == nil || !strings.Contains(err.Error(), "different Ether Link") {
		t.Fatalf("imported a cache of another ship-model version: %v", err)
	}
}

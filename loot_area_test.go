package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http/httptest"
	"testing"
)

// An item limited to part of a site (e.g. "Site B" of an Onyx facility) gets that area on its sites. The item is
// picked from the built-in data, so the test doesn't depend on which items a patch limits (12-19: the 5.0 copy).
func TestLootSiteArea(t *testing.T) {
	zr, err := gzip.NewReader(bytes.NewReader(embeddedLoot))
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(zr)
	var d lootData
	if err := json.Unmarshal(raw, &d); err != nil {
		t.Fatal(err)
	}
	id, want := "", ""
	for k, it := range d.Items {
		for _, r := range it.S {
			if len(r) > 3 && int(r[3]) > 0 && int(r[3]) < len(d.Areas) {
				id, want = k, d.Areas[int(r[3])]
			}
		}
		if id != "" {
			break
		}
	}
	if id == "" {
		t.Skip("no item in the built-in data is limited to an area")
	}
	l := &lootStore{dir: t.TempDir()}
	w := httptest.NewRecorder()
	l.handle(w, httptest.NewRequest("GET", "/api/loot?id="+id, nil))
	var out struct {
		Sites []lootSite `json:"sites"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	for _, s := range out.Sites {
		if s.Area == want {
			return
		}
	}
	t.Fatalf("%s: no site with area %q in %+v", id, want, out.Sites)
}

package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestLootSiteB(t *testing.T) {
	l := &lootStore{dir: t.TempDir()}
	w := httptest.NewRecorder()
	l.handle(w, httptest.NewRequest("GET", "/api/loot?id=b14463e1-adf4-4c1b-84c2-360216c97402", nil))
	var out struct {
		Sites []lootSite `json:"sites"`
		Total int        `json:"total"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	if out.Total != 120 || len(out.Sites) == 0 || out.Sites[0].Area != "Site B" {
		t.Fatalf("Corbel Core Mire: total %d, first %+v", out.Total, out.Sites)
	}
}

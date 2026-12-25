package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func nearQuery(t *testing.T, l *lootStore, q string) map[string]any {
	w := httptest.NewRecorder()
	l.handleNear(w, httptest.NewRequest("GET", "/api/loot/near?"+q, nil))
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("%s: %v %s", q, err, w.Body.String())
	}
	if e, ok := out["error"]; ok {
		t.Fatalf("%s: %v", q, e)
	}
	return out
}

func TestLootNear(t *testing.T) {
	l := &lootStore{dir: t.TempDir()}
	// a moon from Game.log: every site on Daymar, with named items
	d := nearQuery(t, l, "body=Daymar&system=Stanton")
	sites := d["sites"].([]any)
	if len(sites) < 10 || len(d["items"].(map[string]any)) < 20 {
		t.Fatalf("Daymar: %d sites, %d items", len(sites), len(d["items"].(map[string]any)))
	}
	// Game.log numbers Pyro's bodies: Pyro III is Bloom
	if b := nearQuery(t, l, "body=Pyro%20III&system=Pyro"); b["body"] != "Bloom" || len(b["sites"].([]any)) == 0 {
		t.Fatalf("Pyro III -> %v, %d sites", b["body"], len(b["sites"].([]any)))
	}
	// a named outpost is "here"
	h := nearQuery(t, l, "place=Rustville&system=Pyro")
	found := false
	for _, s := range h["sites"].([]any) {
		if m := s.(map[string]any); m["name"] == "Rustville" && m["here"] == true {
			found = true
		}
	}
	if !found {
		t.Fatalf("Rustville not found as here: %v", h["sites"])
	}
	// city form from Game.log
	c := nearQuery(t, l, "body=Orison%20(Crusader)&system=Stanton")
	if c["place"] != "Orison" || c["body"] != "Crusader" {
		t.Fatalf("city parse: %v / %v", c["place"], c["body"])
	}
	lst := nearQuery(t, l, "list=1")
	if len(lst["bodies"].([]any)) < 15 || len(lst["named"].([]any)) < 50 {
		t.Fatalf("list: %d bodies %d named", len(lst["bodies"].([]any)), len(lst["named"].([]any)))
	}
}

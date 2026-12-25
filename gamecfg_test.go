package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGameCfgSave(t *testing.T) {
	game, cache := t.TempDir(), t.TempDir()
	live := filepath.Join(game, "LIVE")
	prof := filepath.Join(live, "user", "client", "0", "Profiles", "default")
	_ = os.MkdirAll(prof, 0o755)
	_ = os.WriteFile(filepath.Join(live, "Game.log"), []byte("x"), 0o644)
	attr := filepath.Join(prof, "attributes.xml")
	_ = os.WriteFile(attr, []byte(`<Attributes Version="35"><Attr name="FOV" value="70"/></Attributes>`), 0o644)
	g := newGameLog()
	g.override = filepath.Join(live, "Game.log")
	c := &gameCfg{glog: g, cache: cache}

	get := func() map[string]any {
		w := httptest.NewRecorder()
		c.handle(w, httptest.NewRequest("GET", "/api/gamecfg", nil))
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	post := func(body any) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		w := httptest.NewRecorder()
		c.handle(w, httptest.NewRequest("POST", "/api/gamecfg", bytes.NewReader(b)))
		return w
	}
	m := get()
	f := m["files"].(map[string]any)["attributes"].(map[string]any)
	mt := int64(f["mtime"].(float64))

	if w := post(map[string]any{"kind": "attributes", "text": "<Attributes><Attr", "mtime": mt}); w.Code != 400 {
		t.Fatalf("bad xml saved: %d", w.Code)
	}
	if w := post(map[string]any{"kind": "attributes", "text": "<Attributes/>", "mtime": mt - 5000}); w.Code != 409 {
		t.Fatalf("stale save allowed: %d", w.Code)
	}
	newXML := `<Attributes Version="35"><Attr name="FOV" value="90"/></Attributes>`
	if w := post(map[string]any{"kind": "attributes", "text": newXML, "mtime": mt}); w.Code != 200 {
		t.Fatalf("save failed: %d %s", w.Code, w.Body.String())
	}
	if b, _ := os.ReadFile(attr); string(b) != newXML {
		t.Fatal("not written")
	}
	ents, _ := os.ReadDir(filepath.Join(cache, "gamecfg-backups"))
	if len(ents) != 1 || !strings.HasPrefix(ents[0].Name(), "attributes-LIVE-") {
		t.Fatalf("backup: %v", ents)
	}
	if w := post(map[string]any{"kind": "attributes", "restore": ents[0].Name()}); w.Code != 200 {
		t.Fatalf("restore: %d", w.Code)
	}
	if b, _ := os.ReadFile(attr); !strings.Contains(string(b), `value="70"`) {
		t.Fatal("restore didn't put the old file back")
	}
	if w := post(map[string]any{"kind": "../evil", "text": "x"}); w.Code != 400 {
		t.Fatalf("unknown kind accepted: %d", w.Code)
	}
	t.Setenv("SCC_FAKE_GAME_RUNNING", "1")
	if w := post(map[string]any{"kind": "usercfg", "text": "r_x=1"}); w.Code != 409 {
		t.Fatalf("saved while running: %d", w.Code)
	}
	_ = http.StatusOK
}

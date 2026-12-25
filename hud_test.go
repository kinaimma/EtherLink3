package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func hudPost(t *testing.T, a *app, body string) (int, hudState) {
	t.Helper()
	w := httptest.NewRecorder()
	a.handleHud(w, httptest.NewRequest(http.MethodPost, "/api/hud", bytes.NewBufferString(body)))
	var s hudState
	_ = json.Unmarshal(w.Body.Bytes(), &s)
	return w.Code, s
}

// The HUD's state and layout (12-20): versions only move forward, setup turns the HUD on, hotkeys are checked.
func TestHudAPI(t *testing.T) {
	a := &app{}
	hud.Lock()
	hud.st = hudState{AutoHide: true, Hotkeys: map[string]string{}}
	hud.Unlock()
	if c, s := hudPost(t, a, `{"action":"config","cfg":{"items":[{"type":"party"}]},"v":3}`); c != 200 || s.V != 3 {
		t.Fatalf("config: %d %+v", c, s)
	}
	if _, s := hudPost(t, a, `{"action":"config","cfg":{"items":[]},"v":2}`); s.V != 3 || !bytes.Contains(s.Cfg, []byte("party")) {
		t.Fatalf("an older layout replaced a newer one: %+v", s)
	}
	// two editors, same base version, different layouts: the later one wins under a new version both will adopt
	if _, s := hudPost(t, a, `{"action":"config","cfg":{"items":[{"type":"ping"}]},"v":3}`); s.V != 4 || !bytes.Contains(s.Cfg, []byte("ping")) {
		t.Fatalf("a same-version edit was dropped: %+v", s)
	}
	if _, s := hudPost(t, a, `{"action":"config","cfg":{"items":[{"type":"ping"}]},"v":4}`); s.V != 4 {
		t.Fatalf("the same layout again moved the version: %+v", s)
	}
	if c, _ := hudPost(t, a, `{"action":"config","cfg":"x","v":9}`); c != 200 {
		t.Fatalf("a JSON string layout: %d", c)
	}
	if c, _ := hudPost(t, a, `{"action":"config","cfg":{,},"v":10}`); c != 400 {
		t.Fatalf("broken layout accepted: %d", c)
	}
	if _, s := hudPost(t, a, `{"action":"setup","on":true}`); !s.Setup || !s.On {
		t.Fatalf("setup didn't turn the HUD on: %+v", s)
	}
	if _, s := hudPost(t, a, `{"action":"show","on":false}`); s.On || s.Setup {
		t.Fatalf("hiding didn't end setup: %+v", s)
	}
	// (12-21) always click-through: nothing but HUD setup can give the HUD the mouse
	for _, m := range []string{`{"action":"mouse"}`, `{"action":"mouse","mouse":"click"}`, `{"action":"mouse","mouse":"game"}`} {
		if c, _ := hudPost(t, a, m); c != 400 {
			t.Fatalf("%s accepted", m)
		}
	}
	if c, _ := hudPost(t, a, `{"action":"mouse","mouse":"through"}`); c != 200 {
		t.Fatalf("click-through refused")
	}
	// old saved hotkeys for the mouse and setup are dropped, not refused (the show key still saves)
	if c, s := hudPost(t, a, `{"action":"hotkeys","keys":{"show":"Ctrl+F10","mouse":"Ctrl+Shift+M","setup":"Ctrl+F11"}}`); c != 200 || s.Hotkeys["show"] != "Ctrl+F10" || len(s.Hotkeys) != 1 {
		t.Fatalf("hotkeys: %d %+v", c, s.Hotkeys)
	}
	for _, bad := range []string{`{"show":"Ctrl+Ctrl+F1"}`, `{"show":"Win+F1"}`, `{"show":"Ctrl+Tab"}`, `{"quit":"F1"}`, `{"show":"F25"}`} {
		if c, _ := hudPost(t, a, `{"action":"hotkeys","keys":`+bad+`}`); c != 400 {
			t.Fatalf("hotkeys %s accepted", bad)
		}
	}
	if c, _ := hudPost(t, a, `{"action":"monitor","monitor":99}`); c != 400 {
		t.Fatalf("monitor 99 accepted")
	}
	if c, _ := hudPost(t, a, `{"action":"nope"}`); c != 400 {
		t.Fatalf("unknown action accepted")
	}
	// GET with the version the caller has: no layout in the answer
	w := httptest.NewRecorder()
	a.handleHud(w, httptest.NewRequest(http.MethodGet, "/api/hud?since=9", nil))
	var s hudState
	_ = json.Unmarshal(w.Body.Bytes(), &s)
	if s.V != 9 || len(s.Cfg) != 0 {
		t.Fatalf("since: %+v", s)
	}
}

func TestHudVK(t *testing.T) {
	for k, want := range map[string]uint32{"F1": 0x70, "F10": 0x79, "F24": 0x87, "A": 'A', "7": '7', "Numpad3": 0x63, "PageUp": 0x21} {
		if v, ok := hudVK(k); !ok || v != want {
			t.Fatalf("%s: %x %v", k, v, ok)
		}
	}
}

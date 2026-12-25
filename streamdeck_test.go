package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// The Stream Deck link: off until turned on; the key opens only /api/deck/*; switches follow their own setting and the
// Flight page's approved list.
func TestStreamDeckLink(t *testing.T) {
	dir, exe := t.TempDir(), t.TempDir()
	tele := newTelemetry()
	d := newDeckLink(dir, exe, 4321, tele, nil, &deckActs{t: tele})
	link := filepath.Join(dir, deckLinkFile)
	offFile := func() {
		t.Helper()
		b, err := os.ReadFile(link)
		if err != nil || bytes.Contains(b, []byte(d.key)) || bytes.Contains(b, []byte(`"port"`)) || !bytes.Contains(b, []byte(`"off":true`)) {
			t.Fatalf("while off the link file must only say off: %s %v", b, err)
		}
	}
	offFile()
	state := d.deckAuth(d.handleState)
	get := func(h http.HandlerFunc, key string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "/api/deck/state?v=0.1.0&n=1", nil)
		r.Header.Set("X-Deck-Key", key)
		w := httptest.NewRecorder()
		h(w, r)
		return w
	}
	if w := get(state, d.key); w.Code != 403 {
		t.Fatalf("off: want 403, got %d", w.Code)
	}

	// turn it on from the app
	post := func(body string) map[string]any {
		r := httptest.NewRequest("POST", "/api/streamdeck", bytes.NewBufferString(body))
		w := httptest.NewRecorder()
		d.handle(w, r)
		var m map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	m := post(`{"on":true}`)
	if m["on"] != true || m["switches"] != true {
		t.Fatalf("on: %v", m)
	}
	b, err := os.ReadFile(link)
	if err != nil {
		t.Fatal("no link file")
	}
	var lf struct {
		Port int    `json:"port"`
		Key  string `json:"key"`
	}
	_ = json.Unmarshal(b, &lf)
	if lf.Port != 4321 || lf.Key != d.key || len(lf.Key) != 32 {
		t.Fatalf("link file: %s", b)
	}
	if w := get(state, "wrong"); w.Code != 403 {
		t.Fatalf("wrong key: want 403, got %d", w.Code)
	}
	w := get(state, d.key)
	if w.Code != 200 {
		t.Fatalf("state: %d %s", w.Code, w.Body)
	}
	var st map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &st)
	if st["status"] != "off" || st["switches"] != false {
		t.Fatalf("state with telemetry off: %v", st)
	}
	if m := post(`{}`); m["connected"] != true || m["version"] != "0.1.0" || m["decks"] != float64(1) {
		t.Fatalf("status after a request: %v", m)
	}

	// switches: an action not on the Flight page's list is refused, and none go through while switches are off
	act := d.deckAuth(d.handleAction)
	send := func(name string) int {
		r := httptest.NewRequest("POST", "/api/deck/action", bytes.NewBufferString(`{"name":"`+name+`"}`))
		r.Header.Set("X-Deck-Key", d.key)
		w := httptest.NewRecorder()
		act(w, r)
		return w.Code
	}
	if c := send("v_self_destruct"); c != 403 {
		t.Fatalf("self-destruct: want 403, got %d", c)
	}
	// the deck's own approved names (12-21): past the list (409: no game here), but never from Interlink
	for _, n := range []string{"v_atc_request", "v_ifcs_speed_limiter_up", "v_ifcs_speed_limiter_down"} {
		if c := send(n); c != 409 {
			t.Fatalf("%s from the deck: want 409, got %d", n, c)
		}
		r := httptest.NewRequest("POST", "/api/telemetry/action", bytes.NewBufferString(`{"name":"`+n+`"}`))
		w := httptest.NewRecorder()
		d.acts.handle(w, r)
		if w.Code != 403 {
			t.Fatalf("%s from Interlink: want 403, got %d", n, w.Code)
		}
	}
	if c := send("v_ifcs_speed_limiter_toggle"); c != 403 {
		t.Fatalf("limiter toggle (not approved): want 403, got %d", c)
	}
	if c := send("v_deploy_landing_system"); c != 409 {
		t.Fatalf("gear with no game: want 409, got %d", c)
	}
	post(`{"switches":false}`)
	if c := send("v_deploy_landing_system"); c != 403 {
		t.Fatalf("switches off: want 403, got %d", c)
	}

	// the settings last; turning it off removes the file and locks the key out
	d2 := newDeckLink(dir, exe, 5555, tele, nil, &deckActs{t: tele})
	if !d2.prefs.On || d2.prefs.Switches {
		t.Fatalf("prefs not kept: %+v", d2.prefs)
	}
	post(`{"on":false}`)
	offFile()
	if w := get(state, d.key); w.Code != 403 {
		t.Fatalf("after off: want 403, got %d", w.Code)
	}
	if m := post(`{"install":true}`); m["error"] == nil {
		t.Fatalf("install with no plugin file: %v", m)
	}
}

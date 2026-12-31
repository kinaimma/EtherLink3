package main

// The HUD (KinaImma and Heika 12-20): Ether Link's in-game overlay. One always-on-top, see-through window over the
// game's monitor (hud_windows.go, built on the five rounds of cmd/overlaytest) shows /hud.html, which draws the items
// of the current layout from telemetry and the fleet link. This file is the part every platform shares: the HUD's
// state and settings, and /api/hud.
//
// The layout (items, places, looks) lives here while the app runs, with a version number: the HUD app in the main
// window sends it on start and on every change, the HUD itself sends back where things were dragged in HUD setup, and
// whoever sees a newer version takes it. The main window saves it with the other settings.
//
// Nothing here touches the game: it's a separate window; hotkeys only listen (a low-level keyboard hook, approved
// 12-19 22:31) to the keys the player set.

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

type hudState struct {
	Available bool              `json:"available"` // this build can show a HUD (Windows)
	Running   bool              `json:"running"`   // the HUD window exists
	On        bool              `json:"on"`        // Show HUD (the switch)
	Shown     bool              `json:"shown"`     // on screen right now (auto-hide can hide it)
	Setup     bool              `json:"setup"`     // HUD setup is open (opened from Ether Link only): the one time the HUD takes the mouse
	AutoHide  bool              `json:"autoHide"`  // hidden while the game runs and isn't in front
	NoCapture bool              `json:"noCapture"` // hidden from screen recording and streaming
	Monitor   int               `json:"monitor"`
	Monitors  []hudMon          `json:"monitors"`
	GameUp    bool              `json:"gameUp"`    // StarCitizen.exe is running
	GameFront bool              `json:"gameFront"` // and in front
	Hotkeys   map[string]string `json:"hotkeys"`   // action -> "Ctrl+F10"; only these keys are listened to
	Error     string            `json:"error"`
	ByOther   string            `json:"byOther,omitempty"` // (12-24) the other edition runs the HUD (owner.go)
	V         int64             `json:"v"`                 // the layout's version
	Cfg       json.RawMessage   `json:"cfg,omitempty"`     // the layout and looks (the HUD app's settings)
}

type hudMon struct {
	X, Y, W, H int
	Primary    bool `json:"primary"`
}

var hud = struct {
	sync.Mutex
	st hudState
}{st: hudState{AutoHide: true, Hotkeys: map[string]string{}}}

// hudChanged is set by the platform part: called (outside the lock) after the switch, mouse, setup, monitor or capture
// setting changed, so the window follows.
var hudChanged = func() {}

func hudSnapshot() hudState {
	hud.Lock()
	defer hud.Unlock()
	s := hud.st
	s.Available = hudAvailable()
	if !sharedOwned() {
		s.ByOther = otherEdition()
	}
	s.Monitors = append([]hudMon(nil), hud.st.Monitors...)
	s.Hotkeys = map[string]string{}
	for k, v := range hud.st.Hotkeys {
		s.Hotkeys[k] = v
	}
	return s
}

// hudKey checks a hotkey the player typed: modifiers then one key, e.g. "Ctrl+Shift+F10". "" clears it.
func hudKey(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", true
	}
	if len(s) > 40 {
		return "", false
	}
	parts := strings.Split(s, "+")
	key := parts[len(parts)-1]
	if _, ok := hudVK(key); !ok {
		return "", false
	}
	seen := map[string]bool{}
	for _, m := range parts[:len(parts)-1] {
		switch m {
		case "Ctrl", "Shift", "Alt":
			if seen[m] {
				return "", false
			}
			seen[m] = true
		default:
			return "", false
		}
	}
	return s, true
}

// hudVK: the virtual-key code of a key name the HUD app writes (F1–F24, A–Z, 0–9, Numpad0–9, Home/End/Insert/Delete/
// PageUp/PageDown/Pause/ScrollLock).
func hudVK(k string) (uint32, bool) {
	switch {
	case len(k) == 1 && k[0] >= 'A' && k[0] <= 'Z', len(k) == 1 && k[0] >= '0' && k[0] <= '9':
		return uint32(k[0]), true
	case len(k) >= 2 && len(k) <= 3 && k[0] == 'F':
		n := 0
		for _, c := range k[1:] {
			if c < '0' || c > '9' {
				return 0, false
			}
			n = n*10 + int(c-'0')
		}
		if n >= 1 && n <= 24 {
			return uint32(0x6F + n), true
		}
	case strings.HasPrefix(k, "Numpad") && len(k) == 7 && k[6] >= '0' && k[6] <= '9':
		return uint32(0x60 + k[6] - '0'), true
	}
	v, ok := map[string]uint32{"Home": 0x24, "End": 0x23, "Insert": 0x2D, "Delete": 0x2E, "PageUp": 0x21, "PageDown": 0x22,
		"Pause": 0x13, "ScrollLock": 0x91}[k]
	return v, ok
}

// GET /api/hud: the state (the HUD page and the main window poll it). POST: one action.
func (a *app) handleHud(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		s := hudSnapshot()
		if v := r.URL.Query().Get("since"); v != "" && v == strconv.FormatInt(s.V, 10) {
			s.Cfg = nil // the caller has this version already
		}
		writeJSON(w, s)
		return
	}
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	var req struct {
		Action  string            `json:"action"`
		On      *bool             `json:"on"`
		Mouse   string            `json:"mouse"`
		Monitor *int              `json:"monitor"`
		Cfg     json.RawMessage   `json:"cfg"`
		V       int64             `json:"v"`
		Keys    map[string]string `json:"keys"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		http.Error(w, "bad request", 400)
		return
	}
	bad := ""
	hud.Lock()
	switch req.Action {
	case "show": // the switch; nil toggles
		if req.On == nil {
			hud.st.On = !hud.st.On
		} else {
			hud.st.On = *req.On
		}
		if !hud.st.On {
			hud.st.Setup = false
		}
	case "mouse": // (KinaImma 12-21) the HUD is always click-through; only HUD setup takes the mouse
		if req.Mouse != "through" {
			bad = "The HUD takes the mouse only in HUD setup."
		}
	case "setup": // HUD setup on the real screen: the HUD comes on, takes the mouse, shows the grid and toolbar
		hud.st.Setup = req.On == nil || *req.On
		if hud.st.Setup {
			hud.st.On = true
		}
	case "autohide":
		hud.st.AutoHide = req.On == nil || *req.On
	case "nocapture":
		hud.st.NoCapture = req.On != nil && *req.On
	case "monitor":
		if req.Monitor == nil || *req.Monitor < 0 || *req.Monitor > 15 {
			bad = "bad monitor"
		} else {
			hud.st.Monitor = *req.Monitor
		}
	case "hotkeys":
		keys := map[string]string{}
		for act, k := range req.Keys {
			if act == "mouse" || act == "setup" { // old hotkeys (before 12-21): HUD setup opens only from Ether Link now
				continue
			}
			if act != "show" && act != "sigcap" { // sigcap (12-27): Regolith's "Save what it sees", pressed in game
				bad = "unknown hotkey action"
				break
			}
			kk, ok := hudKey(k)
			if !ok {
				bad = "that hotkey isn't one Ether Link can listen for"
				break
			}
			if kk != "" {
				keys[act] = kk
			}
		}
		if bad == "" {
			hud.st.Hotkeys = keys
		}
	case "config": // a newer layout from the HUD app or from HUD setup; an older one is ignored
		if len(req.Cfg) == 0 || len(req.Cfg) > 256<<10 || !json.Valid(req.Cfg) {
			bad = "bad layout"
		} else if req.V > hud.st.V {
			hud.st.Cfg, hud.st.V = append(json.RawMessage(nil), req.Cfg...), req.V
		} else if req.V == hud.st.V && !bytes.Equal(req.Cfg, hud.st.Cfg) {
			// (12-21 drill) the app and HUD setup both changed the layout from the same version: the last one wins and
			// the version moves on, so both sides take it. Before, the second was dropped and the two kept different
			// layouts under the same version until the next change.
			hud.st.Cfg, hud.st.V = append(json.RawMessage(nil), req.Cfg...), req.V+1
		}
	default:
		bad = "unknown action"
	}
	hud.Unlock()
	if bad != "" {
		http.Error(w, bad, 400)
		return
	}
	if req.Action != "config" {
		hudChanged()
	}
	writeJSON(w, hudSnapshot())
}

// hudSigCap: the "sigcap" hotkey (main.go sets it to the signature reader's capture)
var hudSigCap = func() {}

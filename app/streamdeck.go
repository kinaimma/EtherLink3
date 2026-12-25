package main

/* Stream Deck (KinaImma 2026-12-20): Ether Link's own Stream Deck plugin (streamdeck/, TypeScript) talks only to this
   app, never to the game. It reads what Interlink reads (telemetry frames, Game.log) and sends the same approved switches
   as Interlink's Flight page (deckactions.go), nothing else.

   The link is off until the player turns it on (Stream Deck app in Ether Link). Turned on, the app writes a link file
   (%LOCALAPPDATA%\SCEtherLink\streamdeck.json: port and a key made fresh for each run) that the plugin reads; turned
   off, the file only says "off" (no port, no key) and the deck asks the player to turn it on. The key
   opens only /api/deck/*: the deck's state and the approved switches. It can't read settings, files or anything else.
   Ship switches from the deck are a second setting (on by default once the link is on, as on the Flight page). */

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const deckLinkFile = "streamdeck.json"
const deckPluginFile = "xyz.kinaimma.etherlink.streamDeckPlugin" // built from streamdeck/ (npm run pack): inside the exe (deckplug.go) or beside it

type deckPrefs struct {
	On       bool `json:"on"`
	Switches bool `json:"switches"`
}

type deckLink struct {
	mu      sync.Mutex
	dir     string // where the link file and the prefs live (appDataDir)
	exeDir  string // where the built plugin sits (dist, beside the exe)
	port    int
	key     string
	prefs   deckPrefs
	seen    time.Time // the plugin's last request
	version string    // the plugin's version, as it reports it
	decks   int       // Stream Decks it drives
	acts    *deckActs // shared with Interlink: one switch at a time from either
	glog    *gameLog
	tele    *telemetry
}

func newDeckLink(dir, exeDir string, port int, tele *telemetry, glog *gameLog, acts *deckActs) *deckLink {
	d := &deckLink{dir: dir, exeDir: exeDir, port: port, key: randHex(16), tele: tele, glog: glog, acts: acts, prefs: deckPrefs{Switches: true}}
	if b, err := os.ReadFile(filepath.Join(dir, "streamdeck-prefs.json")); err == nil {
		_ = json.Unmarshal(b, &d.prefs)
	}
	d.apply()
	onShared(func() { // taken over from the other edition
		d.mu.Lock()
		d.apply()
		d.mu.Unlock()
	})
	return d
}

// apply writes or removes the link file to match the prefs (lock held or not yet shared)
func (d *deckLink) apply() {
	p := filepath.Join(d.dir, deckLinkFile)
	if !sharedOwned() { // (12-24) the other edition, started first, drives the Stream Deck: no link file from this one
		_ = os.Remove(p)
		return
	}
	if !d.prefs.On { // no key, only "off": the deck can say "turn it on in Ether Link" instead of "start Ether Link"
		b, _ := json.Marshal(map[string]any{"off": true, "pid": os.Getpid(), "app": "Ether Link"})
		_ = writeAtomic(p, b)
		if d.glog != nil {
			d.glog.setEnabled("deck", false, nil)
		}
		return
	}
	b, _ := json.Marshal(map[string]any{"port": d.port, "key": d.key, "pid": os.Getpid(), "app": "Ether Link"})
	_ = writeAtomic(p, b)
	if d.glog != nil {
		d.glog.setEnabled("deck", true, nil) // location, deaths and the wreck card come from Game.log
	}
}

// setPrefs: settings brought over from Interlink Portable (migrate.go)
func (d *deckLink) setPrefs(p deckPrefs) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.prefs = p
	b, _ := json.Marshal(d.prefs)
	_ = writeAtomic(filepath.Join(d.dir, "streamdeck-prefs.json"), b)
	d.apply()
}

// close: the app is closing; the plugin shows OFFLINE instead of trying a dead port
func (d *deckLink) close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	_ = os.Remove(filepath.Join(d.dir, deckLinkFile))
}

// GET /api/streamdeck (app key): the Stream Deck app's status. POST {on?, switches?} changes the settings; POST
// {install: true} opens the plugin file with the Stream Deck app, which offers to install it.
func (d *deckLink) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			On       *bool `json:"on"`
			Switches *bool `json:"switches"`
			Install  bool  `json:"install"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		if req.Install { // (12-24) from inside the exe (deckplug.go), else the file beside it
			if msg := installDeckPlugin(d.dir, d.exeDir); msg != "" {
				writeJSONTo(w, http.StatusNotFound, map[string]string{"error": msg})
				return
			}
			writeJSON(w, map[string]bool{"ok": true})
			return
		}
		d.mu.Lock()
		if req.On != nil {
			d.prefs.On = *req.On
			if !d.prefs.On {
				d.seen = time.Time{}
			}
		}
		if req.Switches != nil {
			d.prefs.Switches = *req.Switches
		}
		b, _ := json.Marshal(d.prefs)
		_ = writeAtomic(filepath.Join(d.dir, "streamdeck-prefs.json"), b)
		d.apply()
		d.mu.Unlock()
	}
	src, info, _ := deckPackage(d.exeDir)
	installed, same := deckInstalled(info)
	d.mu.Lock()
	// plugin: Ether Link has one to install. installed / update: the Stream Deck app has it, and whether it's an older build
	st := map[string]any{"on": d.prefs.On, "switches": d.prefs.Switches, "connected": d.prefs.On && !d.seen.IsZero() && time.Since(d.seen) < 5*time.Second,
		"version": d.version, "decks": d.decks, "plugin": src != "", "installed": installed, "update": installed && info.ok && !same}
	if !d.seen.IsZero() {
		st["seenAgoMs"] = time.Since(d.seen).Milliseconds()
	}
	if !sharedOwned() {
		st["byOther"] = otherEdition() // started first, it drives the Stream Deck (owner.go)
	}
	d.mu.Unlock()
	writeJSON(w, st)
}

// deckAuth: the plugin's key (X-Deck-Key), only while the link is on
func (d *deckLink) deckAuth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		d.mu.Lock()
		on, key := d.prefs.On, d.key
		d.mu.Unlock()
		if !on {
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "off"})
			return
		}
		k := r.Header.Get("X-Deck-Key")
		if subtle.ConstantTimeCompare([]byte(k), []byte(key)) != 1 {
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "bad key"})
			return
		}
		h(w, r)
	}
}

// GET /api/deck/state?v=<plugin version>&n=<decks>: everything the deck shows, in one answer
func (d *deckLink) handleState(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	d.mu.Lock()
	d.seen = time.Now()
	if v := q.Get("v"); len(v) <= 20 {
		d.version = v
	}
	if n := q.Get("n"); len(n) <= 2 {
		d.decks = 0
		for _, c := range n {
			if c >= '0' && c <= '9' {
				d.decks = d.decks*10 + int(c-'0')
			}
		}
	}
	switches := d.prefs.Switches
	d.mu.Unlock()

	t := d.tele
	t.mu.Lock()
	status := t.status
	if !t.enabled {
		status = "off"
	}
	st := map[string]any{"status": status, "frame": t.frame, "events": append([]teleEvent(nil), t.events...)}
	if !t.lastFrame.IsZero() {
		st["ageMs"] = time.Since(t.lastFrame).Milliseconds()
		if t.status == "live" && time.Since(t.lastFrame) > 3*time.Second {
			st["status"] = "stale"
		}
	}
	t.mu.Unlock()
	st["switches"] = switches && d.tele.actionReady() == "ready"
	st["switchesOn"] = switches
	if gl := d.glog; gl != nil {
		gl.mu.Lock()
		if gl.enabled {
			s := gl.st
			lg := map[string]any{"system": s.System, "body": s.Body, "bodyType": s.BodyType, "location": s.Location, "armistice": s.Armistice,
				"jurisdiction": s.Jurisdiction, "handle": s.Handle, "qtTarget": s.QTTarget}
			if s.Monitored != nil { // copies: the log reader keeps changing its own after the lock is let go
				lg["monitored"] = *s.Monitored
			}
			if s.Wreck != nil {
				lg["wreck"] = *s.Wreck
			}
			st["log"] = lg
		}
		gl.mu.Unlock()
	}
	st["now"] = time.Now().UnixMilli()
	writeJSON(w, st)
}

// POST /api/deck/action {name}: one approved switch (the Flight page's list), if the player allows switches from the deck
func (d *deckLink) handleAction(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	ok := d.prefs.Switches
	d.mu.Unlock()
	if !ok {
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Ship controls are off in Ether Link."})
		return
	}
	d.acts.run(w, r, deckOnlyActions)
}

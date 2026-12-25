package main

// From Interlink Portable to Ether Link on the same PC (KinaImma 12-24: "some players might move from Portable to EL3
// full, so we'll need to make sure that works"):
//   - One FrontierNav account per PC. Friends and groups belong to the account's key, so Portable uses Ether Link's
//     account file when Ether Link has one (fnavFileFor), and Ether Link offers to take Portable's over when it has
//     none (or, when both have one, asks which to keep).
//   - Ether Link offers once to bring over Portable's Interlink, HUD and Stream Deck settings: only the sections it
//     doesn't have yet (it never overwrites its own).
// Portable writes where its settings file is (it sits beside Portable's exe) into its data folder, so Ether Link can
// find it.

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"

	"sccompanion/internal/dlog"
)

const portableDataName, fullDataName = "SCEtherLink-Interlink", "SCEtherLink"

// editionDir: an edition's data folder (beside this one's)
func editionDir(name string) string { return filepath.Join(filepath.Dir(appDataDir()), name) }

// settingsPathFile: in Portable's data folder, the path of its settings file
const settingsPathFile = "settings-path.txt"

// the settings sections Interlink, the HUD and the Stream Deck keep (core.js App.sec)
var movedSections = []string{"telemetry", "fleet", "hud", "help"}

// fnavFileFor: the FrontierNav account file this edition uses. Portable uses Ether Link's when Ether Link has an
// account, so both are the same FrontierNav user on this PC.
func fnavFileFor(dir string) string {
	own := filepath.Join(dir, "frontiernav.json")
	if !interlinkOnly() {
		return own
	}
	full := filepath.Join(editionDir(fullDataName), "frontiernav.json")
	if hasFnavAccount(full) {
		return full
	}
	return own
}

func readFnavFile(p string) (fnavFile, bool) {
	var f fnavFile
	b, err := os.ReadFile(p)
	if err != nil || json.Unmarshal(b, &f) != nil {
		return f, false
	}
	return f, true
}

func hasFnavAccount(p string) bool {
	f, ok := readFnavFile(p)
	return ok && f.ID != nil && f.ID.Acct != ""
}

// rememberSettingsPath: Portable notes where its settings file is
func rememberSettingsPath(settingsPath string) {
	if interlinkOnly() {
		_ = writeAtomic(filepath.Join(appDataDir(), settingsPathFile), []byte(settingsPath))
	}
}

type moveOffer struct {
	Available    bool     `json:"available"`              // Portable is set up on this PC and there's something to bring over
	FnavPortable bool     `json:"fnavPortable"`           // Portable has a FrontierNav account of its own
	FnavMine     bool     `json:"fnavMine"`               // so does Ether Link
	FnavLinked   bool     `json:"fnavLinked"`             // Portable's is linked to a handle
	Sections     []string `json:"sections,omitempty"`     // Portable's settings sections Ether Link doesn't have
	Deck         bool     `json:"deck"`                   // Portable's Stream Deck settings (Ether Link has none)
	Done         bool     `json:"done"`                   // brought over, or "Not now" chosen
	SettingsFrom string   `json:"settingsFrom,omitempty"` // Portable's settings file
}

func (a *app) moveOffer() moveOffer {
	var o moveOffer
	pd, mine := editionDir(portableDataName), appDataDir()
	if _, err := os.Stat(filepath.Join(mine, "portable-moved")); err == nil {
		o.Done = true
	}
	pf := filepath.Join(pd, "frontiernav.json")
	if f, ok := readFnavFile(pf); ok && f.ID != nil && f.ID.Acct != "" {
		o.FnavPortable, o.FnavLinked = true, f.ID.Linked
		if m, ok := readFnavFile(filepath.Join(mine, "frontiernav.json")); ok && m.ID != nil && m.ID.Acct != "" {
			o.FnavMine = true
			if m.ID.Acct == f.ID.Acct {
				o.FnavPortable = false // the same account already
			}
		}
	}
	if b, err := os.ReadFile(filepath.Join(pd, settingsPathFile)); err == nil {
		sp := string(b)
		var ps map[string]json.RawMessage
		if sb, err := os.ReadFile(sp); err == nil && json.Unmarshal(sb, &ps) == nil {
			o.SettingsFrom = sp
			var mineS map[string]json.RawMessage
			if mb, err := os.ReadFile(a.settingsPath); err == nil {
				_ = json.Unmarshal(mb, &mineS)
			}
			for _, k := range movedSections {
				if _, has := ps[k]; has {
					if _, got := mineS[k]; !got {
						o.Sections = append(o.Sections, k)
					}
				}
			}
			sort.Strings(o.Sections)
		}
	}
	if _, err := os.Stat(filepath.Join(pd, "streamdeck-prefs.json")); err == nil {
		if _, err := os.Stat(filepath.Join(mine, "streamdeck-prefs.json")); err != nil {
			o.Deck = true
		}
	}
	o.Available = !interlinkOnly() && (o.FnavPortable || len(o.Sections) > 0 || o.Deck)
	return o
}

// handleMove: GET the offer; POST {fnav: "portable"|"keep", settings: bool, dismiss: bool}
func (a *app) handleMove(w http.ResponseWriter, r *http.Request) {
	if interlinkOnly() {
		http.Error(w, "Ether Link only", 404)
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, a.moveOffer())
		return
	}
	var req struct {
		Fnav     string `json:"fnav"`
		Settings bool   `json:"settings"`
		Dismiss  bool   `json:"dismiss"`
	}
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	if json.Unmarshal(body, &req) != nil {
		http.Error(w, "bad request", 400)
		return
	}
	mine, pd := appDataDir(), editionDir(portableDataName)
	done := func() { _ = writeAtomic(filepath.Join(mine, "portable-moved"), []byte("1")) }
	if req.Dismiss {
		done()
		writeJSON(w, map[string]any{"ok": true})
		return
	}
	o := a.moveOffer()
	moved := []string{}
	if req.Fnav == "portable" && o.FnavPortable {
		f, _ := readFnavFile(filepath.Join(pd, "frontiernav.json"))
		if err := a.fnav.adopt(f); err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		moved = append(moved, "frontiernav")
	}
	if req.Settings {
		if len(o.Sections) > 0 && o.SettingsFrom != "" {
			var ps map[string]json.RawMessage
			if sb, err := os.ReadFile(o.SettingsFrom); err == nil && json.Unmarshal(sb, &ps) == nil {
				add := map[string]json.RawMessage{}
				for _, k := range o.Sections {
					add[k] = ps[k]
				}
				if err := a.addSettings(add); err != nil {
					writeJSON(w, map[string]any{"error": err.Error()})
					return
				}
				moved = append(moved, o.Sections...)
			}
		}
		if o.Deck {
			if b, err := os.ReadFile(filepath.Join(pd, "streamdeck-prefs.json")); err == nil {
				var p deckPrefs
				if json.Unmarshal(b, &p) == nil {
					a.deck.setPrefs(p)
					moved = append(moved, "streamdeck")
				}
			}
		}
	}
	done()
	writeJSON(w, map[string]any{"ok": true, "moved": moved})
}

// addSettings merges sections into the settings file, as the page's own merge does (/api/settings?merge=1)
func (a *app) addSettings(add map[string]json.RawMessage) error {
	body, err := json.Marshal(add)
	if err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if body, err = a.mergeSettings(body); err != nil {
		return err
	}
	if old, rerr := os.ReadFile(a.settingsPath); rerr == nil && len(old) > 2 && isSettingsObject(old) {
		_ = writeAtomic(a.settingsPath+".bak", old)
	}
	return writeAtomic(a.settingsPath, body)
}

// adopt takes over another FrontierNav account file's account (Interlink Portable's): the friends and groups are the
// account's, so they come with it. This edition's own on/off and pop-up choices stay.
func (a *fnavApp) adopt(f fnavFile) error {
	if f.ID == nil || f.ID.Acct == "" {
		return errString("Interlink Portable has no FrontierNav account")
	}
	a.c.Stop()
	a.mu.Lock()
	a.f.ID = copyIdentity(f.ID)
	off := a.f.Off
	a.mu.Unlock()
	if err := a.save(); err != nil {
		return err
	}
	dlog.Infof("app", "took over Interlink Portable's FrontierNav account (linked=%v)", f.ID.Linked)
	if f.ID.Linked && !off && sharedOwned() {
		a.c.Start()
		a.c.Retry()
	}
	return nil
}

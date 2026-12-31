package main

// The cache build (Ether Link 3): on the first launch for a game build (and after a new build of the app, see
// cacheBuilder), every ship and everything the 3D modules need is built from Data.p4k into the game cache, so
// moving between ships and pages never waits on the game files afterwards. It runs in sets, in this order; the
// page shows it full-screen (boot.js) or, after "Continue in background", as a progress pill, and each module
// unlocks as soon as its set is done. Closing the app mid-way resumes where it stopped on the next launch.
//
// GET  /api/game/cache?since=<seq>  status + the file log after <seq>
// POST /api/game/cache {"action": "start" | "rebuild" | "picfail", "id": …}

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type buildSet struct {
	ID     string  `json:"id"`
	Label  string  `json:"label"`
	Done   int     `json:"done"`
	Total  int     `json:"total"`
	State  string  `json:"state"` // waiting, running, done
	Weight float64 `json:"-"`
}

type prebuild struct {
	g *gameFiles

	mu          sync.Mutex
	running     bool
	sets        []*buildSet
	cur         string // what is being built now
	started     time.Time
	t0          time.Time // log clock
	lines       []string
	seq         int // number of the last line
	picFail     map[string]bool
	ids         []string // the ship list (for the pictures count)
	ov0         float64  // overall progress when this run started (-1: not seen yet)
	etaShown    float64  // the time left last reported (only ever counts down)
	etaAt       time.Time
	todo        map[string]bool // the sets this run builds (the overall bar counts only these); nil: not taken yet
	picAt       time.Time       // when the picture counters were last recounted
	picCounting bool            // a recount is running (in the background of a status call)
	vmu         sync.Mutex
	verified    bool // the cache's files were checked against its record this run of the app
}

const prebuildLines = 4000

func newPrebuild(g *gameFiles) *prebuild {
	p := &prebuild{g: g, t0: time.Now(), picFail: map[string]bool{}}
	p.sets = []*buildSet{
		// weights: each set's share of a full build's time (measured 2026-12-05, about 69 min: ships 16, cargo 1,
		// intel 0.5, weapons 1.5, FPS 1, outfits 6, paints 1, ship pictures 11, item pictures 9, outfit icons 19).
		// They were 0.03-0.06 for the pictures, so the bar read 87 % with over an hour of drawing left.
		{ID: "ships", Label: "Ship models and textures", Weight: 0.245},
		{ID: "cargo", Label: "Cargo grids", Weight: 0.015}, // second: the cargo planner has no other source
		{ID: "intel", Label: "Ship Intel data", Weight: 0.01},
		{ID: "weapons", Label: "Ship weapons and components", Weight: 0.02},
		{ID: "fps", Label: "FPS weapons and attachments", Weight: 0.015},
		{ID: "outfits", Label: "Outfits: armour and clothing", Weight: 0.09},
		{ID: "paints", Label: "Paints", Weight: 0.015},
		{ID: "gamedata", Label: "Game data: Wikelo, Mining, Factions, loot, Star Map and its stations", Weight: 0.05},
		{ID: "pictures", Label: "Ship pictures", Weight: 0.16},
		{ID: "itempics", Label: "Weapon and component pictures", Weight: 0.13},
		{ID: "outfitpics", Label: "Outfit icons", Weight: 0.30},
	}
	if interlinkOnly() { // Interlink Portable: the ship models only (drawn as holograms: no textures, no pictures)
		p.sets = []*buildSet{{ID: "ships", Label: "Ship models (holograms)", Weight: 1}}
	}
	for _, s := range p.sets {
		s.State = "waiting"
	}
	return p
}

// logf adds a line to the file log (the page scrolls it, unix style).
func (p *prebuild) logf(format string, a ...any) {
	line := fmt.Sprintf("[%9.3f] ", time.Since(p.t0).Seconds()) + fmt.Sprintf(format, a...)
	p.mu.Lock()
	p.lines = append(p.lines, line)
	p.seq++
	if len(p.lines) > prebuildLines {
		p.lines = p.lines[len(p.lines)-prebuildLines:]
	}
	p.mu.Unlock()
}

func size(n int) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	}
	return fmt.Sprintf("%d B", n)
}

func (p *prebuild) onRead(path string, n int) { p.logf("read   Data/%s  %s", path, size(n)) }

func (p *prebuild) onPut(name string, n int) {
	kind := "cache "
	switch {
	case strings.HasPrefix(name, "mesh/"):
		kind = "mesh  "
	case strings.HasPrefix(name, "tex/"):
		kind = "tex   "
	case strings.HasPrefix(name, "item/"):
		kind = "doc   "
	}
	p.logf("%s %s  %s", kind, name, size(n))
}

// need: a game is found and some set isn't built for it yet.
func (p *prebuild) need() bool {
	if !p.g.enabled() || !p.g.cache.writable() {
		return false
	}
	for _, s := range p.sets {
		if !p.g.cache.built(s.ID) {
			return true
		}
	}
	return false
}

// the picture sets: drawn by the page from the cached models, and the model sets each needs first
var picNeeds = cacheSetNeeds

func isPicSet(id string) bool { _, ok := picNeeds[id]; return ok }

// needServer: a set the server builds itself is missing (the pictures are the page's).
func (p *prebuild) needServer() bool {
	if !p.g.enabled() || !p.g.cache.writable() {
		return false
	}
	for _, s := range p.sets {
		if !isPicSet(s.ID) && !p.g.cache.built(s.ID) {
			return true
		}
	}
	return false
}

func (p *prebuild) set(id string) *buildSet {
	for _, s := range p.sets {
		if s.ID == id {
			return s
		}
	}
	return nil
}

// start runs the cache build unless it's running or not needed. The first time, the cache is checked first: every
// file its record lists must be on disk, or the set it belongs to is built again (only what's missing).
func (p *prebuild) start() {
	if p.g.cacheBusy() != "" { // an import, export, clear or rebuild has the cache (lockCache): it starts afterwards
		return
	}
	p.vmu.Lock()                             // a second caller waits for it (nothing builds while the record is being checked)
	if !p.verified && p.g.cache.writable() { // once per run of the app, once the cache folder is open
		p.verify()
		p.verified = true
	}
	p.vmu.Unlock()
	if !interlinkMayBuild(p.g.cache.root) {
		return // Interlink Portable: only once the player chose to build from the game folder
	}
	p.g.exclMu.Lock() // checked and set together with lockCache's check: never a build beside an import
	defer p.g.exclMu.Unlock()
	if p.g.cacheBusy() != "" {
		return
	}
	p.mu.Lock()
	if p.running || !p.needServer() {
		p.mu.Unlock()
		return
	}
	p.running, p.started = true, time.Now()
	p.ov0, p.etaShown = -1, 0
	for _, s := range p.sets {
		s.Done, s.Total, s.State = 0, 0, "waiting"
		if p.g.cache.built(s.ID) {
			s.State = "done"
		}
	}
	p.mu.Unlock()
	go p.run()
}

func (p *prebuild) progress(s *buildSet, done, total int) {
	p.mu.Lock()
	s.Done, s.Total = done, total
	p.mu.Unlock()
}

func (p *prebuild) state(s *buildSet, st string) {
	p.mu.Lock()
	s.State = st
	p.mu.Unlock()
}

// waitGame pauses the build while Star Citizen is the window in front, and for 30 s after (buildgentle.go).
func (p *prebuild) waitGame() {
	said := false
	for gameFrontRecently() {
		if !said {
			p.logf("pause  Star Citizen is in front: waiting")
			said = true
		}
		time.Sleep(2 * time.Second)
	}
	if said {
		p.logf("resume")
	}
}

func (p *prebuild) run() {
	buildBusy.Store(true)
	defer buildBusy.Store(false)
	defer lowThread()()
	defer func() {
		if r := recover(); r != nil {
			log.Printf("cache build: %v", r)
			p.logf("error  %v", r)
		}
		p.mu.Lock()
		p.running, p.cur = false, ""
		p.mu.Unlock()
	}()
	g := p.g
	p.logf("ETHERLINK OS · cache build for %s", g.cacheKey())
	sl, ok := g.read("item/ships.json.gz")
	if !ok {
		p.logf("error  no ship list: is the game folder set?")
		return
	}
	var list []map[string]any
	_ = json.Unmarshal(gunzipBytes(sl), &list)
	var ids []string
	for _, x := range list {
		if id, _ := x["id"].(string); id != "" {
			ids = append(ids, id)
		}
	}
	p.mu.Lock()
	p.ids = ids
	p.mu.Unlock()
	entries := func(set *buildSet, keys []string, doc func(string) string) {
		if g.cache.built(set.ID) {
			p.progress(set, len(keys), len(keys))
			return
		}
		p.state(set, "running")
		p.logf("==== [%s] %s: %d", set.ID, set.Label, len(keys))
		for i, k := range keys {
			p.progress(set, i, len(keys))
			d := doc(k)
			if g.cache.complete(d) {
				continue
			}
			p.waitGame()
			p.mu.Lock()
			p.cur = k
			p.mu.Unlock()
			t0 := time.Now()
			_, err := g.once(d, func() ([]byte, error) { return g.buildShipMode(k, true) })
			if err != nil {
				p.logf("skip   %s: %v", k, err)
				continue
			}
			p.logf("ok     %s  %.1f s", k, time.Since(t0).Seconds())
		}
		p.progress(set, len(keys), len(keys))
		g.cache.setBuilt(set.ID, true)
		p.state(set, "done")
	}
	ship := func(k string) string { return "item/ship." + k + ".json.gz" }
	item := func(k string) string { return "item/" + k + ".json.gz" }
	pre := func(pre string, ks []string) []string {
		out := make([]string, len(ks))
		for i, k := range ks {
			out[i] = pre + "." + k
		}
		return out
	}

	entries(p.set("ships"), ids, ship)
	if interlinkOnly() {
		p.logf("done   Interlink cache for %s: %s", g.cacheKey(), size(int(g.cache.size())))
		return
	}
	if s := p.set("cargo"); !g.cache.built("cargo") {
		p.state(s, "running")
		p.progress(s, 0, 1)
		p.logf("==== [cargo] %s", s.Label)
		p.mu.Lock()
		p.cur = "cargo grids"
		p.mu.Unlock()
		g.buildCargo(func(i, n int, ship string) { // one ship at a time, so the stage visibly moves
			p.waitGame()
			p.progress(s, i, n)
			p.mu.Lock()
			p.cur = "cargo grids · " + ship
			p.mu.Unlock()
		})
		if g.cache.has("item/cargo.json.gz") {
			g.cache.setBuilt("cargo", true)
		}
		p.progress(s, 1, 1)
		p.state(s, "done")
	}
	entries(p.set("intel"), pre("hull", ids), item)
	var lib []string
	for _, kind := range []string{"wpn", "cmp"} {
		var ks []string
		for c := range g.libSel(kind, true) {
			ks = append(ks, c)
		}
		sort.Strings(ks)
		lib = append(lib, pre(kind, ks)...)
	}
	entries(p.set("weapons"), lib, item)
	// FPS weapons, attachments and magazines (Armory), with their index
	if _, err := g.once("item/fps.json.gz", g.buildFpsIndex); err != nil {
		p.logf("fail   item/fps.json.gz: %v", err)
	}
	var fk []string
	for c := range g.libSel("fps", true) {
		fk = append(fk, c)
	}
	sort.Strings(fk)
	entries(p.set("fps"), pre("fps", fk), item)
	// Outfits: every armour and clothing piece, its female version, the bodies and heads (Outfits' 3D try-on)
	if s := p.set("outfits"); !g.cache.built("outfits") { // reading the outfit list takes a few seconds: show it rather than a still screen
		p.state(s, "running")
		p.logf("==== [outfits] reading every armour and clothing item from the game data")
		p.mu.Lock()
		p.cur = "reading the outfit list"
		p.mu.Unlock()
	}
	if _, err := g.once("item/outfits.json.gz", g.buildOutfitIndex); err != nil {
		p.logf("fail   outfit index: %v", err)
	} else {
		entries(p.set("outfits"), pre("outfit", outfitKeys()), func(k string) string { return "item/" + strings.TrimPrefix(k, "outfit.") + ".json.gz" })
	}
	entries(p.set("paints"), pre("paints", ids), item)
	// the small data sets (keybinds, Wikelo, Mining, Factions) and the loot index (every object container scanned):
	// built here so no page waits for them later
	if s := p.set("gamedata"); !g.cache.built("gamedata") {
		p.state(s, "running")
		p.logf("==== [gamedata] %s", s.Label)
		names := []string{"keybinds", "wikelo", "mining", "factions", "loot", "places"}
		ok := true
		for i, name := range names {
			p.progress(s, i, len(names))
			n := "data/" + name + ".json.gz"
			if g.cache.has(n) {
				continue
			}
			p.waitGame()
			p.mu.Lock()
			p.cur = name
			p.mu.Unlock()
			t0 := time.Now()
			if _, err := g.buildDataSet(name, n); err != nil {
				p.logf("fail   %s: %v", n, err)
				ok = false
				continue
			}
			p.logf("ok     %s  %.1f s", n, time.Since(t0).Seconds())
		}
		// the Star Map and its globe textures
		for _, n := range append([]string{starMapDoc}, func() (out []string) {
			for _, c := range planetCodes {
				out = append(out, "tex/planet."+c+".webp")
			}
			return
		}()...) {
			if g.cache.has(n) {
				continue
			}
			p.waitGame()
			if _, err := g.buildStarMap(n); err != nil {
				p.logf("fail   %s: %v", n, err)
				ok = false
			}
		}
		// (12-27) every station's light hologram, so the Star Map and the station card show it at once (KinaImma: they
		// took a while to come in, built on the first click)
		for i, base := range starMapStations(g) {
			d := "item/stationlo." + base + ".json.gz"
			p.progress(s, len(names), len(names)+1)
			if g.cache.complete(d) {
				continue
			}
			p.waitGame()
			p.mu.Lock()
			p.cur = "station " + base
			p.mu.Unlock()
			t0 := time.Now()
			if _, err := g.once(d, func() ([]byte, error) { return g.buildShipMode("stationlo."+base, true) }); err != nil {
				p.logf("skip   %s: %v", d, err) // a station without a model doesn't hold the set back
				continue
			}
			p.logf("ok     %s  %.1f s  (%d)", d, time.Since(t0).Seconds(), i+1)
		}
		p.progress(s, len(names), len(names))
		if ok {
			g.cache.setBuilt("gamedata", true)
		}
		p.state(s, "done")
	}

	// pictures: drawn by the page from the models just built (the server can't draw); counted here
	p.logf("==== [pictures] ship pictures, weapon and component pictures, outfit icons: drawn by the viewer")
	p.mu.Lock()
	p.cur = ""
	p.mu.Unlock()
	p.countPics()
	p.logf("done   game data cache for %s: %s", g.cacheKey(), size(int(g.cache.size())))
}

// picKeys: every picture to draw, per picture set, for the models the cache has: ships (their id: 3/4, top and
// under), ship weapons and components (wpn.<CLASS>, cmp.<CLASS>), FPS guns (fps.<CLASS>), outfit pieces (oart.<id>).
func (p *prebuild) picKeys() map[string][]string {
	out := map[string][]string{}
	c := p.g.cache
	if sl, ok := c.read("item/ships.json.gz"); ok {
		var list []map[string]any
		_ = json.Unmarshal(gunzipBytes(sl), &list)
		for _, x := range list {
			if id, _ := x["id"].(string); id != "" && c.complete("item/ship."+id+".json.gz") {
				out["pictures"] = append(out["pictures"], id)
			}
		}
	}
	for _, pre := range []string{"wpn", "cmp", "fps"} {
		var ks []string
		for k, e := range p.g.libSel(pre, false) {
			if pre == "fps" && e[0] != "gun" { // the Armory lists show guns
				continue
			}
			if c.complete("item/" + pre + "." + k + ".json.gz") {
				ks = append(ks, pre+"."+k)
			}
		}
		sort.Strings(ks)
		out["itempics"] = append(out["itempics"], ks...)
	}
	for _, id := range outfitIndexIDs() {
		if c.complete("item/" + id + ".json.gz") {
			out["outfitpics"] = append(out["outfitpics"], "oart."+id)
		}
	}
	return out
}

// picFiles: the files a picture key makes
func picFiles(k string) []string {
	if i := strings.Index(k, "."); i > 0 && strings.Contains("wpn cmp fps oart", k[:i]) {
		return []string{"tex/" + k + ".webp"}
	}
	return []string{"tex/ship." + k + ".34.webp", "tex/ship." + k + ".top.webp", "tex/ship." + k + ".under.webp"}
}

// countPics counts the pictures present (or given up on) per picture set, marks a set done once all are, and returns
// the ones still to draw (ships first, then weapons, then outfits). A set is counted only once its models are built.
func (p *prebuild) countPics() []string {
	if interlinkOnly() {
		return nil // Interlink Portable draws no pictures
	}
	// nothing to count while every picture set waits on its models or is done: the key lists read the whole cache
	// index (thousands of lookups), which the status call shouldn't pay for while the ships build
	anyReady := false
	for _, set := range []string{"pictures", "itempics", "outfitpics"} {
		ready := !p.g.cache.built(set)
		for _, need := range picNeeds[set] {
			ready = ready && p.g.cache.built(need)
		}
		anyReady = anyReady || ready
	}
	if !anyReady {
		return nil
	}
	keys := p.picKeys()
	p.mu.Lock()
	fail := make(map[string]bool, len(p.picFail))
	for k, v := range p.picFail {
		fail[k] = v
	}
	p.mu.Unlock()
	// the page draws pictures only once every other set is built, and one picture set at a time (ships, then weapons,
	// then outfits): until then a set with its models ready still waits, rather than showing as started at 0 / n
	drawing := true
	for _, s := range p.sets {
		if s.ID != "pictures" && s.ID != "itempics" && s.ID != "outfitpics" && !p.g.cache.built(s.ID) {
			drawing = false
		}
	}
	var todo []string
	for _, set := range []string{"pictures", "itempics", "outfitpics"} {
		ready := true
		for _, need := range picNeeds[set] {
			ready = ready && p.g.cache.built(need)
		}
		if !ready || p.g.cache.built(set) {
			continue
		}
		s := p.set(set)
		done := 0
		for _, k := range keys[set] {
			have := fail[k]
			if !have {
				have = true
				for _, f := range picFiles(k) {
					have = have && p.g.cache.has(f)
				}
			}
			if have {
				done++
			} else {
				todo = append(todo, k)
			}
		}
		p.progress(s, done, len(keys[set]))
		if done == len(keys[set]) {
			p.g.cache.setBuilt(set, true)
			p.state(s, "done")
		} else if drawing {
			p.state(s, "running")
			drawing = false // the next set waits for this one
		} else {
			p.state(s, "waiting")
		}
	}
	return todo
}

func (p *prebuild) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct{ Action, ID string }
		_ = json.NewDecoder(r.Body).Decode(&req)
		switch req.Action {
		case "start":
			p.start()
		case "create": // Interlink Portable's first start: build the cache from the game folder (remembered)
			if err := interlinkAllowBuild(p.g.cache.root); err != nil {
				writeJSON(w, map[string]any{"error": err.Error()})
				return
			}
			if cur := p.g.cacheBusy(); cur != "" {
				writeJSON(w, map[string]any{"error": "The game cache is busy (" + cacheBusyText[cur] + "): try again once that's done"})
				return
			}
			if p.g.cache.servingOlder() { // an older patch's ships were shown meanwhile: back to this build's folder
				p.g.mu.Lock()
				inst := p.g.inst
				p.g.openErr = ""
				p.g.mu.Unlock()
				p.g.cache.open(inst)
			}
			go p.start()
		case "rebuild": // Systems → Game folder: start the cache over (the page reloads into the boot screen)
			if err := p.g.lockCache("rebuild", "rebuild it once that's done"); err != nil {
				writeJSON(w, map[string]any{"error": err.Error()})
				return
			}
			err := func() error {
				defer p.g.unlockCache() // a panic in clear mustn't leave the cache busy until restart
				p.g.mu.Lock()
				p.g.closeLocked()
				p.g.mu.Unlock()
				return p.g.cache.clear()
			}()
			if err != nil {
				writeJSON(w, map[string]any{"error": "Some files couldn't be deleted: " + err.Error()})
				return
			}
			p.logf("rebuild: cache cleared")
		case "picfail":
			p.mu.Lock()
			p.picFail[req.ID] = true
			p.mu.Unlock()
			p.logf("skip   pictures of %s", req.ID)
		}
	}
	since, _ := strconv.Atoi(r.URL.Query().Get("since"))
	need := p.need()
	if need {
		p.start() // nothing running (or the cache was cleared under it): build what's missing; no-op otherwise
	}
	has := false
	if f := r.URL.Query().Get("has"); f != "" { // a 3D view asks whether its own file is cached already
		has = p.g.cache.complete(f) || p.g.cache.has(f)
	}
	var pics []string
	// the picture counters move while the page draws them: recounted on every status call (at most once a second),
	// also while the server is still building textures beside the drawing (they stood at 0 / 214 until it finished)
	p.mu.Lock()
	recount := time.Since(p.picAt) > time.Second
	if recount {
		p.picAt = time.Now()
	}
	p.mu.Unlock()
	if r.URL.Query().Get("pics") != "" {
		pics = p.countPics()
	} else if recount && p.need() {
		// the counters move on their own, off the status call: it answers at once (the boot screen gives up after 8 s)
		p.mu.Lock()
		busy := p.picCounting
		p.picCounting = true
		p.mu.Unlock()
		if !busy {
			go func() {
				defer func() { p.mu.Lock(); p.picCounting = false; p.mu.Unlock() }()
				p.countPics()
			}()
		}
	}
	key, enabled := p.g.cacheKey(), p.g.enabled()
	p.mu.Lock()
	first := p.seq - len(p.lines) + 1 // number of lines[0]
	var lines []string
	if since < p.seq {
		from := max(0, since+1-first)
		lines = p.lines[from:]
		if len(lines) > 400 { // the page shows the newest few hundred
			lines = lines[len(lines)-400:]
		}
		lines = append([]string(nil), lines...)
	}
	// overall: over the sets this run builds (a rebuild of ships and pictures starts at 0 %, not at the 60 % the
	// sets already cached would give it)
	if p.todo == nil && need {
		p.todo = map[string]bool{}
		for _, s := range p.sets {
			if !p.g.cache.built(s.ID) {
				p.todo[s.ID] = true
			}
		}
	}
	overall, wsum, built := 0.0, 0.0, map[string]bool{}
	for _, s := range p.sets {
		f := 0.0
		if p.g.cache.built(s.ID) { // the cache is the truth: a set done before the cache was cleared isn't done
			f, built[s.ID] = 1, true
		} else if s.State == "done" {
			s.State = "waiting"
		} else if s.Total > 0 {
			f = float64(s.Done) / float64(s.Total)
		}
		if p.todo == nil || p.todo[s.ID] {
			overall += s.Weight * f
			wsum += s.Weight
		}
	}
	if wsum > 0 {
		overall /= wsum
	}
	if !need {
		p.todo = nil // all built: the next rebuild takes its own list
	}
	eta := p.eta(overall)
	sets := make([]buildSet, len(p.sets)) // copies: encoded after the lock is let go (stress test 12-20: a slow page held it)
	for i, s := range p.sets {
		sets[i] = *s
	}
	running, cur, seq := p.running, p.cur, p.seq
	p.mu.Unlock()
	why, whySet := p.g.cache.reasons()
	writeJSON(w, map[string]any{"need": need, "running": running, "sets": sets, "built": built, "overall": overall, "eta": eta,
		"current": cur, "seq": seq, "lines": lines, "pics": pics, "enabled": enabled, "game": key, "has": has,
		"fallback": p.g.cache.fallback(), "fallbackWhy": p.g.fallbackWhy(), "older": p.g.cache.servingOlder(), "ask": !interlinkMayBuild(p.g.cache.root),
		"why": why, "whySet": whySet})
}

// setOf: the cache build set an entry belongs to.
func setOf(entry string) string {
	n := strings.TrimPrefix(entry, "item/")
	switch {
	case strings.HasPrefix(n, "ship.") || strings.HasPrefix(entry, "mesh/holo."):
		return "ships"
	case strings.HasPrefix(n, "hull."):
		return "intel"
	case strings.HasPrefix(n, "wpn.") || strings.HasPrefix(n, "cmp."):
		return "weapons"
	case strings.HasPrefix(n, "fps.") || n == "fps.json.gz":
		return "fps"
	case n == "outfits.json.gz" || n == "female.json.gz":
		return "outfits"
	case strings.HasPrefix(n, "paints."):
		return "paints"
	case n == "cargo.json.gz" || strings.HasPrefix(n, "crates."):
		return "cargo"
	case strings.HasPrefix(entry, "tex/ship."):
		return "pictures"
	case strings.HasPrefix(entry, "tex/wpn.") || strings.HasPrefix(entry, "tex/cmp.") || strings.HasPrefix(entry, "tex/fps."):
		return "itempics"
	case strings.HasPrefix(entry, "tex/oart."):
		return "outfitpics"
	case strings.HasPrefix(entry, "data/") || entry == starMapDoc || strings.HasPrefix(entry, "tex/planet.") || strings.HasPrefix(n, "station.") || strings.HasPrefix(n, "stationlo."):
		return "gamedata"
	}
	if id, ok := outfitDoc(entry); ok {
		outfitMu.Lock()
		in := outfitSet[id]
		outfitMu.Unlock()
		if in {
			return "outfits"
		}
	}
	return ""
}

// verify: every file the cache's record lists must be on disk with its size. A set with a missing file is marked
// not built, and its incomplete entries are built again (the rest of the cache stays).
func (p *prebuild) verify() {
	t0 := time.Now()
	if b, ok := p.g.cache.read("item/outfits.json.gz"); ok { // so outfit pieces map to their set
		fb, _ := p.g.cache.read("item/female.json.gz")
		setOutfits(gunzipBytes(b), gunzipBytes(fb))
	}
	bad := p.g.cache.verify()
	sets := map[string]int{}
	for _, e := range bad {
		if s := setOf(e); s != "" {
			sets[s]++
		}
	}
	for s, n := range sets {
		p.g.cache.setBuilt(s, false)
		p.g.cache.setWhy(s, &cacheWhy{Kind: "repair", N: n})
	}
	n, files := p.g.cache.counts()
	p.logf("verify %d entries, %d files checked in %.1f s: %d incomplete", n, files, time.Since(t0).Seconds(), len(bad))
	if len(bad) > 0 {
		log.Printf("game cache: %d incomplete entries (sets %v): building them again", len(bad), sets)
	}
}

// busy: the cache build is running (nothing else is built beside it).
func (p *prebuild) busy() bool {
	if p == nil {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.running
}

// eta: seconds left, from the progress made in this run only (a resumed build already part done doesn't count as
// fast). -1 while there's too little to go on ("estimating"). The first estimate is padded and after that the
// figure only counts down (the later ships are the big ones, so the raw rate starts out optimistic); it's raised
// only if the raw estimate is more than twice what's shown. Called with p.mu held.
func (p *prebuild) eta(overall float64) float64 {
	if !p.running {
		return -1
	}
	if p.ov0 < 0 {
		p.ov0 = overall
	}
	el := time.Since(p.started).Seconds()
	done := overall - p.ov0
	if el < 20 || done < 0.01 {
		return -1
	}
	raw := (1 - overall) * el / done
	now := time.Now()
	switch {
	case p.etaShown <= 0:
		p.etaShown = raw * 1.5
	case raw > 2*p.etaShown:
		p.etaShown = raw * 1.2
	default:
		p.etaShown = min(p.etaShown-now.Sub(p.etaAt).Seconds(), raw*1.2)
	}
	p.etaAt = now
	p.etaShown = max(p.etaShown, 5)
	return p.etaShown
}

// starMapStations: the station containers the Star Map names (each place's "st"), each once
func starMapStations(g *gameFiles) []string {
	b, ok := g.cache.read(starMapDoc)
	if !ok {
		return nil
	}
	var doc map[string]struct {
		Places []struct {
			St string `json:"st"`
		} `json:"places"`
	}
	if json.Unmarshal(gunzipBytes(b), &doc) != nil {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, sys := range doc {
		for _, pl := range sys.Places {
			if pl.St != "" && !seen[pl.St] {
				seen[pl.St] = true
				out = append(out, pl.St)
			}
		}
	}
	sort.Strings(out)
	return out
}

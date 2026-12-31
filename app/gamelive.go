package main

// Ether Link 3: game data built live from the player's Data.p4k (internal/live, the p4k-live readers) and kept
// in the game cache. /api/m3d asks here first for ships (item/ship.<id>.json.gz, their meshes and textures);
// what isn't built live yet still comes from the data the app ships with (port plan §6).
//
// Data.p4k is opened only while something is being built and closed after a few idle minutes, so the RSI
// Launcher is always free to patch it. If the file changes under us (size or time), the install is looked up
// again and a new build's cache folder is used.

import (
	"bytes"
	"compress/gzip"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

//go:embed gamedata/live
var liveDataFS embed.FS

const liveIdleClose = 3 * time.Minute

type gameFiles struct {
	loc   *gameLocator
	cache *gameCache
	upl   atomic.Bool // a cache zip is being uploaded (one at a time)

	mu      sync.Mutex
	inst    *gameInstall // install the cache is open for
	arc     *p4k.Archive
	src     *live.Source
	openErr string
	used    time.Time
	busy    int
	flights map[string]*flight // one build per name at a time
	stats   struct {
		Opened  int64   `json:"opened"` // unix ms
		OpenSec float64 `json:"openSec"`
		Built   []map[string]any
	}
	warm      bool
	pb        *prebuild            // the cache build (gameprebuild.go)
	dataFail  map[string]time.Time // data/<name>.json.gz builds that failed, and when
	openMu    sync.Mutex           // one opening of Data.p4k at a time; g.mu stays free meanwhile (status calls)
	io        cacheIOState         // a cache export or import running in the background (cacheio.go)
	exportDir string               // where exports go (exports\ next to the exe)
	exclMu    sync.Mutex           // taking or checking excl together with starting the cache build (lockCache, prebuild.start)
	excl      string               // (g.mu) the cache is busy: "import", "export", "clear" or "rebuild" has it to itself
}

// lockCache (stress test 12-20): an import, export, clear or rebuild has the game cache to itself. While one runs the
// cache build doesn't start, Detect doesn't switch caches, Data.p4k isn't opened and nothing new is built into the cache
// (an import ran beside a cache build that a status call started, and its swap left the set marked built but empty).
// later: the end of the refusal message when the cache build is running ("import once that's done").
func (g *gameFiles) lockCache(what, later string) error {
	g.exclMu.Lock()
	if cur := g.cacheBusy(); cur != "" {
		g.exclMu.Unlock()
		return fmt.Errorf("The game cache is busy (%s): try again once that's done", cacheBusyText[cur])
	}
	if g.pb.busy() {
		g.exclMu.Unlock()
		return fmt.Errorf("The game cache is being built: %s", later)
	}
	g.mu.Lock()
	g.excl = what
	g.mu.Unlock()
	g.exclMu.Unlock()
	// builds already under way finish first (an import closes Data.p4k under them), for a few seconds at most
	for t0 := time.Now(); time.Since(t0) < 5*time.Second; time.Sleep(100 * time.Millisecond) {
		g.mu.Lock()
		n := g.busy
		g.mu.Unlock()
		if n == 0 {
			break
		}
	}
	return nil
}

func (g *gameFiles) unlockCache() {
	g.mu.Lock()
	g.excl = ""
	g.mu.Unlock()
}

// cacheBusy: what has the cache to itself ("" when nothing)
func (g *gameFiles) cacheBusy() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.excl
}

var cacheBusyText = map[string]string{"import": "a cache is being imported", "export": "the cache is being exported",
	"clear": "it's being cleared", "rebuild": "it's being started over"}

type flight struct {
	done chan struct{}
	b    []byte
	err  error
}

func newGameFiles(loc *gameLocator, cacheRoot string) *gameFiles {
	g := &gameFiles{loc: loc, cache: newGameCache(cacheRoot), flights: map[string]*flight{}}
	g.pb = newPrebuild(g)
	g.cache.onPut = g.pb.onPut
	go g.start()
	return g
}

// cacheKey: the game build the cache is open for ("" when none).
func (g *gameFiles) cacheKey() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.inst == nil {
		return ""
	}
	return g.inst.Channel + " " + g.inst.Version
}

// start: find the game, open (and sweep) its cache, start the cache build when it isn't complete, then keep
// watching for idle time and patches.
func (g *gameFiles) start() {
	g.refresh(false)
	t := time.NewTicker(30 * time.Second)
	for range t.C {
		g.idle()
	}
}

// refresh re-locates the game and switches the cache when the install or its build changed.
func (g *gameFiles) refresh(force bool) *gameInstall {
	inst := g.loc.install(force)
	g.mu.Lock()
	if g.excl != "" { // an import or a clear has the cache: the switch waits for the next Detect or request
		cur := g.inst
		g.mu.Unlock()
		return cur
	}
	same := inst != nil && g.inst != nil && inst.Root == g.inst.Root && inst.Key == g.inst.Key && inst.P4kSize == g.inst.P4kSize && inst.P4kMod == g.inst.P4kMod
	first := !g.warm
	g.warm = true
	if !same || first {
		g.closeLocked()
		g.inst = inst
		g.openErr = ""
		g.mu.Unlock()
		resetSel()
		g.openCache(inst)
		go g.rebuildPrevious()
		time.AfterFunc(1500*time.Millisecond, g.pb.start) // a new game build (or the first launch): build its cache
		return inst
	}
	g.mu.Unlock()
	return inst
}

// openCache opens the cache for inst. Interlink Portable, before the player has chosen to build from the game folder:
// with no ships for this build, an older build's ships are shown meanwhile (gameCache.useOlderShips).
func (g *gameFiles) openCache(inst *gameInstall) {
	g.cache.open(inst)
	if interlinkOnly() && inst != nil && !interlinkMayBuild(g.cache.root) && !g.cache.built("ships") {
		if v := g.cache.useOlderShips(); v != "" {
			g.mu.Lock()
			g.openErr = "Showing the ship cache from " + v + ": build this patch's ships from the home screen, or import a cache for it"
			g.mu.Unlock()
		}
	}
}

// enabled: always now; Ether Link 3 ships no ship data of its own, so the old "use the shipped copy" setting
// (Data: "shipped") has nothing to fall back to and is ignored.
func (g *gameFiles) enabled() bool { return true }

func (g *gameFiles) idle() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.arc != nil && g.busy == 0 && time.Since(g.used) > liveIdleClose {
		g.closeLocked()
	}
}

func (g *gameFiles) closeLocked() {
	if g.arc != nil {
		_ = g.arc.Close()
		g.arc, g.src = nil, nil
		go debug.FreeOSMemory() // the archive index and DataCore are ~1 GB: give it back now
	}
	g.arc, g.src = nil, nil
}

// source opens Data.p4k and DataCore on first need (2–3 s, longer from a cold disk). The opening runs under openMu,
// not g.mu: the cache status (cacheKey) and everything else that only reads g's fields stay quick meanwhile.
func (g *gameFiles) source() (*live.Source, error) {
	g.mu.Lock()
	// an export only reads the cache: ships and outfits not cached yet still build meanwhile (it took minutes of
	// "busy" for every new model: regression check 12-20); an import, clear or rebuild has it to itself
	if g.excl != "" && g.excl != "export" {
		what := g.excl
		g.mu.Unlock()
		return nil, fmt.Errorf("The game cache is busy (%s): try again once that's done", cacheBusyText[what])
	}
	inst := g.inst
	if inst != nil && !inst.stillSame() {
		g.mu.Unlock()
		g.refresh(true) // patched under us: new build, new cache folder
		g.mu.Lock()
	}
	g.used = time.Now()
	if src := g.src; src != nil {
		g.mu.Unlock()
		return src, nil
	}
	g.mu.Unlock()

	g.openMu.Lock()
	defer g.openMu.Unlock()
	g.mu.Lock()
	inst, src := g.inst, g.src
	g.mu.Unlock()
	if src != nil { // opened by the call we waited for
		return src, nil
	}
	if inst == nil {
		return nil, fmt.Errorf("game folder not found")
	}
	// safety net: once this build turned out unreadable and the last good cache is being served, don't open it again
	// on every request (Detect again, or the next patch, tries afresh)
	if v := g.cache.fallback(); v != "" {
		g.mu.Lock()
		msg := g.openErr
		g.mu.Unlock()
		return nil, fmt.Errorf("%s", msg)
	}
	fail := func(msg string, err error) (*live.Source, error) {
		if v := g.cache.useFallback(); v != "" {
			msg += " · showing your cache from " + v + " until it can be read"
			err = fmt.Errorf("%s", msg)
		}
		g.mu.Lock()
		g.openErr = msg
		g.mu.Unlock()
		log.Printf("game data: %s", msg)
		return nil, err
	}
	t0 := time.Now()
	a, err := p4k.Open(inst.p4k())
	if err != nil {
		return fail(err.Error(), err)
	}
	e, ok := a.Find("Data/Game2.dcb")
	if !ok {
		a.Close()
		return fail("no Game2.dcb in Data.p4k", fmt.Errorf("no Game2.dcb in Data.p4k"))
	}
	raw, err := a.Read(e)
	if err != nil {
		a.Close()
		return fail(err.Error(), err)
	}
	// a format our readers don't know shows up as an error or a panic in them: either way the build is unreadable
	src, err = func() (s *live.Source, err error) {
		defer func() {
			if r := recover(); r != nil {
				err = fmt.Errorf("%v", r)
			}
		}()
		db, err := dcb.Open(raw)
		if err != nil {
			return nil, err
		}
		s = live.New(a, db)
		if err := s.Canary(); err != nil {
			return nil, err
		}
		return s, nil
	}()
	if err != nil {
		a.Close()
		msg := "this game build changed its data format (" + err.Error() + "): Ether Link needs an update for it"
		return fail(msg, fmt.Errorf("%s", msg))
	}
	src.NoKeep = true
	src.OnRead = g.pb.onRead
	loadLiveData(src)
	g.mu.Lock()
	if g.inst != inst { // the game was switched (or patched) while this one opened: it's not ours to keep
		g.mu.Unlock()
		a.Close()
		return nil, fmt.Errorf("the game install changed while opening it")
	}
	g.arc, g.src, g.openErr = a, src, ""
	g.used = time.Now()
	g.stats.Opened, g.stats.OpenSec = time.Now().UnixMilli(), time.Since(t0).Seconds()
	g.mu.Unlock()
	log.Printf("game data: %s opened in %.1fs (%d entries, %d records)", inst.p4k(), time.Since(t0).Seconds(), len(a.Entries), len(src.DB.Records))
	return src, nil
}

func loadLiveData(s *live.Source) {
	if b, err := liveDataFS.ReadFile("gamedata/live/openings.json"); err == nil {
		var o struct{ Specials []live.Special }
		if json.Unmarshal(b, &o) == nil {
			s.Specials = o.Specials
		}
	}
	if b, err := liveDataFS.ReadFile("gamedata/live/cockpit_sel.json"); err == nil {
		var c struct{ Per map[string][][2]string }
		if json.Unmarshal(b, &c) == nil {
			s.Cockpit = c.Per
		}
	}
	s.Poses = map[string]map[int][12]float64{}
	ents, _ := fs.ReadDir(liveDataFS, "gamedata/live/poses")
	for _, e := range ents {
		b, err := liveDataFS.ReadFile("gamedata/live/poses/" + e.Name())
		if err != nil {
			continue
		}
		var raw map[string][]float64
		if json.Unmarshal(b, &raw) != nil {
			continue
		}
		p := map[int][12]float64{}
		for k, v := range raw {
			var n int
			fmt.Sscan(k, &n)
			var t [12]float64
			copy(t[:], v)
			p[n] = t
		}
		s.Poses[strings.TrimSuffix(e.Name(), ".json")] = p
	}
}

func (g *gameFiles) hold() func() {
	g.mu.Lock()
	g.busy++
	g.used = time.Now()
	g.mu.Unlock()
	return func() {
		g.mu.Lock()
		g.busy--
		g.used = time.Now()
		g.mu.Unlock()
	}
}

// once runs fn for name unless a run for it is already going, in which case it waits for that one.
func (g *gameFiles) once(name string, fn func() ([]byte, error)) ([]byte, error) {
	g.mu.Lock()
	if f := g.flights[name]; f != nil {
		g.mu.Unlock()
		<-f.done
		return f.b, f.err
	}
	f := &flight{done: make(chan struct{})}
	g.flights[name] = f
	g.mu.Unlock()
	func() {
		defer func() {
			if r := recover(); r != nil { // a reader bug must not take the app (or later requests for this name) down
				log.Printf("game data: %s failed: %v\n%s", name, r, debug.Stack())
				f.b, f.err = nil, fmt.Errorf("%v", r)
			}
		}()
		f.b, f.err = fn()
	}()
	g.mu.Lock()
	delete(g.flights, name)
	g.mu.Unlock()
	close(f.done)
	return f.b, f.err
}

// liveEntry: the documents built live, each an entry of the cache with its meshes and textures:
// item/ship.<id>.json.gz (key <id>) and item/interior.<id>.json.gz (key interior.<id>).
func liveEntry(n string) (key string, ok bool) {
	if !strings.HasPrefix(n, "item/") || !strings.HasSuffix(n, ".json.gz") {
		return "", false
	}
	b := strings.TrimSuffix(strings.TrimPrefix(n, "item/"), ".json.gz")
	switch {
	case strings.HasPrefix(b, "ship.") && !strings.HasPrefix(b, "ships"):
		return strings.TrimPrefix(b, "ship."), true
	case strings.HasPrefix(b, "interior."), strings.HasPrefix(b, "station."), strings.HasPrefix(b, "stationlo."), strings.HasPrefix(b, "crates."), strings.HasPrefix(b, "paints."), strings.HasPrefix(b, "hull."), strings.HasPrefix(b, "wpn."), strings.HasPrefix(b, "cmp."), strings.HasPrefix(b, "fps."):
		return b, true
	}
	return "", false
}

// files builds one live entry in memory and returns its file list.
func files(src *live.Source, key string) (*live.ShipFiles, error) {
	if id, ok := strings.CutPrefix(key, "outfit."); ok {
		return src.Outfit(id)
	}
	if id, ok := strings.CutPrefix(key, "interior."); ok {
		return src.Interior(id)
	}
	if key == "crates.all" { // the Cargo Planner's containers
		return src.Crates()
	}
	if id, ok := strings.CutPrefix(key, "stationlo."); ok { // the light station holograms (Star Map, the station card)
		return src.StationLo(id)
	}
	if id, ok := strings.CutPrefix(key, "station."); ok { // the Star Map's station models
		return src.Station(id)
	}
	if id, ok := strings.CutPrefix(key, "paints."); ok {
		return src.Paints(id)
	}
	if id, ok := strings.CutPrefix(key, "hull."); ok {
		return src.Hull(id)
	}
	for _, pre := range []string{"wpn", "cmp", "fps"} {
		if id, ok := strings.CutPrefix(key, pre+"."); ok {
			sel := selFor(src, pre)
			e, ok := sel[id]
			if !ok {
				return nil, fmt.Errorf("%s not in the library", id)
			}
			if pre == "fps" {
				return src.Fps(id, e[0])
			}
			return src.Library(pre, id, e[0], e[2])
		}
	}
	return src.Files(key)
}

// read serves one /api/m3d name from the game: cache, then built live. ok=false hands it to the shipped data.
func (g *gameFiles) read(n string) ([]byte, bool) {
	if !g.enabled() {
		return nil, false
	}
	if n == "means.json.gz" {
		return nil, false // the shipped means plus each live ship's own (its document carries them)
	}
	if b, ok := g.cache.read(n); ok {
		return b, true
	}
	if interlinkOnly() {
		if b, ok := packMemGet(n); ok { // a piece posed from the armour pack (outfitpack.go)
			return b, true
		}
	}
	if n == "item/weapons.json.gz" || n == "item/components.json.gz" { // the library indexes: {uuid: [class, kind]}
		pre := "wpn"
		if strings.Contains(n, "components") {
			pre = "cmp"
		}
		idx := map[string][2]string{}
		for c, e := range g.libSel(pre, false) {
			idx[strings.ToLower(e[2])] = [2]string{c, e[0]}
		}
		j, _ := json.Marshal(idx)
		return gzBytes(j), true
	}
	if n == "item/cargo.json.gz" { // every ship's grids: a background job; the shipped copy until it's done
		if !g.pb.busy() { // the cache build makes it in its turn
			go func() { defer recoverLog("cargo grids"); g.buildCargo() }()
		}
		return nil, false
	}
	if n == "item/ships.json.gz" {
		b, err := g.once(n, g.buildShipList)
		return b, err == nil && b != nil
	}
	if strings.HasPrefix(n, "mesh/holo.") { // a fleet marker's low-poly ship (holo.go)
		b, err := g.buildHolo(strings.TrimSuffix(strings.TrimPrefix(n, "mesh/holo."), ".m3d.gz"))
		return b, err == nil && b != nil
	}
	if n == starMapDoc || strings.HasPrefix(n, "tex/planet.") { // the Star Map and its globes (gamedata set)
		b, err := g.buildStarMap(n)
		return b, err == nil && b != nil
	}
	if n == "item/fps.json.gz" { // the FPS index {uuid: [class, kind, sub, size, name]}: names and sizes from the records
		b, err := g.once(n, g.buildFpsIndex)
		return b, err == nil && b != nil
	}
	if n == "item/outfits.json.gz" || n == "item/female.json.gz" { // the Outfits index and the female list
		if _, err := g.once("item/outfits.json.gz", g.buildOutfitIndex); err != nil {
			return nil, false
		}
		return g.cache.read(n)
	}
	if id, ok := outfitDoc(n); ok && g.isOutfit(id) {
		if g.fromPack() { // Interlink Portable on a cache file, without the game: posed from the armour pack
			b, err := g.once(n, func() ([]byte, error) { return g.buildFromPack(id) })
			return b, err == nil && b != nil
		}
		// built even beside the cache build: one armour piece is small, and the person is looking at it. Refusing them
		// left the On foot figure without its draw frames for the whole build, so drawing a gun just flipped the pose
		// (KinaImma 12-24). Ships still wait their turn (below).
		b, err := g.once(n, func() ([]byte, error) { return g.buildShip("outfit." + id) })
		return b, err == nil && b != nil
	}
	if key, ok := liveEntry(n); ok {
		if g.pb.busy() { // nothing is built beside the cache build: this ship comes in its turn
			return nil, false
		}
		b, err := g.once(n, func() ([]byte, error) { return g.buildShip(key) })
		return b, err == nil && b != nil
	}
	if !strings.HasPrefix(n, "mesh/") && !strings.HasPrefix(n, "tex/") {
		return nil, false
	}
	owner := g.cache.ownerOf(n)
	if owner == "" {
		return nil, false // not part of any ship built live: shipped data
	}
	b, err := g.once(n, func() ([]byte, error) { return g.buildFile(owner, n) })
	return b, err == nil && b != nil
}

// buildShip builds a ship's document and meshes now (the viewer waits for them) and its textures in
// the background (the viewer asks for each as it needs it; buildFile serves those first).
func (g *gameFiles) buildShip(key string) ([]byte, error) { return g.buildShipMode(key, false) }

// buildShipMode: wait=true also builds the textures before returning (the cache build: one ship at a time, so a
// ship is released from memory before the next one starts).
func (g *gameFiles) buildShipMode(key string, wait bool) ([]byte, error) {
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return nil, err
	}
	t0 := time.Now()
	f, err := files(src, key)
	if err != nil || f == nil {
		log.Printf("game data: %s not built: %v", key, err)
		return nil, fmt.Errorf("no %s: %v", key, err)
	}
	doc := "item/ship." + key + ".json.gz"
	if i := strings.Index(key, "."); i > 0 && key[:i] != "ship" && strings.Contains("interior station stationlo crates paints hull wpn cmp fps", key[:i]) {
		doc = "item/" + key + ".json.gz"
	}
	if id, ok := strings.CutPrefix(key, "outfit."); ok { // outfit pieces keep their own names (item/<id>.json.gz)
		doc = "item/" + id + ".json.gz"
	}
	id := key
	files := []string{doc}
	for _, m := range f.Meshes {
		files = append(files, "mesh/"+m+".m3d.gz")
	}
	if interlinkOnly() {
		f.Textures = nil // Interlink Portable draws ships as holograms: no textures are made or kept
	}
	for _, t := range f.Textures {
		files = append(files, "tex/"+strings.TrimSuffix(t, ".png")+".webp")
	}
	g.cache.begin(doc, files, f.Means)
	g.cache.put(doc, f.Doc)
	var plan *lodPlan // Interlink Portable: hologram-detail meshes (holo_lod.go)
	if interlinkOnly() {
		plan = newLODPlan()
		plan.addDoc(f.Doc)
	}
	for _, m := range f.Meshes {
		if b, ok := src.Mesh(m); ok {
			if interlinkOnly() {
				gs, rs := plan.forFile("mesh/" + m + ".m3d.gz")
				b = slimMeshLOD(b, gs, rs) // holograms only (edition.go, holo_lod.go)
			}
			g.cache.put("mesh/"+m+".m3d.gz", b)
		} else {
			log.Printf("game data: %s: mesh %s not made", key, m)
			g.cache.drop(doc, "mesh/"+m+".m3d.gz")
		}
	}
	log.Printf("game data: ship %s (%d meshes, %d textures) in %.1fs", id, len(f.Meshes), len(f.Textures), time.Since(t0).Seconds())
	g.mu.Lock()
	g.stats.Built = append(g.stats.Built, map[string]any{"ship": id, "sec": time.Since(t0).Seconds(), "meshes": len(f.Meshes), "textures": len(f.Textures), "at": time.Now().UnixMilli()})
	if len(g.stats.Built) > 20 {
		g.stats.Built = g.stats.Built[len(g.stats.Built)-20:]
	}
	g.mu.Unlock()
	if wait {
		g.finishShip(doc, f.Textures)
	} else {
		go func() { defer recoverLog("ship textures"); g.finishShip(doc, f.Textures) }()
	}
	return f.Doc, nil
}

var libSel = map[string]map[string][3]string{}
var libRuled = map[string]bool{} // libSel[pre] has the game build's rule additions (live.SelRule) merged in
var libMu sync.Mutex

// selFor: the selection with the items the game build adds by rule (selection.go) merged over the shipped list. src
// nil: the shipped list (the merge is tried again once a source is open).
func selFor(src *live.Source, pre string) map[string][3]string {
	base := librarySel(pre)
	libMu.Lock()
	if libRuled[pre] {
		s := libSel[pre]
		libMu.Unlock()
		return s
	}
	libMu.Unlock()
	if src == nil {
		return base
	}
	add := src.SelRule(pre)
	libMu.Lock()
	defer libMu.Unlock()
	if libRuled[pre] {
		return libSel[pre]
	}
	out := make(map[string][3]string, len(base)+len(add))
	for k, v := range base {
		out[k] = v
	}
	n := 0
	for k, v := range add {
		if _, ok := out[k]; !ok {
			out[k] = v
			n++
		}
	}
	if n > 0 {
		log.Printf("game data: %d %s items this game build adds to the selection", n, pre)
	}
	libSel[pre], libRuled[pre] = out, true
	return out
}

// resetSel: a new game build: its own additions
func resetSel() {
	libMu.Lock()
	libSel, libRuled = map[string]map[string][3]string{}, map[string]bool{}
	libMu.Unlock()
}

// libSel: the selection for this game build. Its additions are kept in the cache (item/<pre>._sel.json.gz, made while
// the cache builds), so later sessions don't open Data.p4k for them. open: open the game files if they aren't (the
// cache build); otherwise the shipped list stands in until they're open.
func (g *gameFiles) libSel(pre string, open bool) map[string][3]string {
	libMu.Lock()
	if libRuled[pre] {
		s := libSel[pre]
		libMu.Unlock()
		return s
	}
	libMu.Unlock()
	name := "item/" + pre + "._sel.json.gz"
	if b, ok := g.cache.read(name); ok {
		var add map[string][3]string
		if json.Unmarshal(gunzipBytes(b), &add) == nil {
			return mergeSel(pre, add)
		}
	}
	g.mu.Lock()
	src := g.src
	g.mu.Unlock()
	if src == nil && open {
		src, _ = g.source()
	}
	if src == nil {
		return librarySel(pre)
	}
	base := librarySel(pre)
	out := selFor(src, pre)
	add := map[string][3]string{}
	for k, v := range out {
		if _, ok := base[k]; !ok {
			add[k] = v
		}
	}
	if g.cache.writable() {
		j, _ := json.Marshal(add)
		g.cache.begin(name, []string{name}, nil)
		g.cache.put(name, gzBytes(j))
		g.cache.finish(name)
	}
	return out
}

var libShip = map[string]map[string][3]string{}

// librarySel: the shipped ship weapon ("wpn"), component ("cmp") or FPS item ("fps") selection (hand-checked on 4.10):
// class -> [kind, geometry, uuid]. With the game build's additions: libSel / selFor.
func librarySel(pre string) map[string][3]string {
	libMu.Lock()
	defer libMu.Unlock()
	if s, ok := libShip[pre]; ok {
		return s
	}
	f := map[string]string{"wpn": "wsel.json", "cmp": "csel.json", "fps": "fpssel.json"}[pre]
	out := map[string][3]string{}
	if b, err := liveDataFS.ReadFile("gamedata/live/" + f); err == nil {
		var raw map[string][]string
		if json.Unmarshal(b, &raw) == nil {
			for k, v := range raw {
				if len(v) >= 3 {
					out[k] = [3]string{v[0], v[1], v[2]}
				}
			}
		}
	}
	libShip[pre] = out
	return out
}

// mergeSel: the shipped selection plus add, cached as this build's
func mergeSel(pre string, add map[string][3]string) map[string][3]string {
	base := librarySel(pre)
	libMu.Lock()
	defer libMu.Unlock()
	out := make(map[string][3]string, len(base)+len(add))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range add {
		if _, ok := out[k]; !ok {
			out[k] = v
		}
	}
	libSel[pre], libRuled[pre] = out, true
	return out
}

func gzBytes(b []byte) []byte {
	var buf bytes.Buffer
	z := gzip.NewWriter(&buf)
	z.Write(b)
	z.Close()
	return buf.Bytes()
}

// gameBuiltSets: the small data sets built from the player's game files (/api/gamedata), cached per build in the
// "gamedata" set. Wikelo and Mining have no built-in copy: without the game the page keeps its baked data.
var gameBuiltSets = map[string]bool{"keybinds": true, "wikelo": true, "mining": true, "factions": true, "loot": true, "gearnames": true, "places": true, "shipparts": true, "weaponstats": true, "armorstats": true}

// slowDataSets: built in the background (the page asks again while building=true)
var slowDataSets = map[string]bool{"wikelo": true, "mining": true, "factions": true, "loot": true, "gearnames": true, "places": true, "shipparts": true, "weaponstats": true, "armorstats": true}

// dataSet: a small game-data set (/api/gamedata) built from the game and cached.
// Wikelo and Mining are asked for by their pages at launch and take a while to build (Mining reads every system
// container), so they're built in the background: the call answers at once with building=true and the page asks
// again later. Waiting on them held two of the browser's six connections to the app, and the cache status polls
// queued behind them (the home screen read "no game folder found" until they finished).
func (g *gameFiles) dataSet(name string) (b []byte, ok, building bool) {
	if !g.enabled() || !gameBuiltSets[name] {
		return nil, false, false
	}
	n := "data/" + name + ".json.gz"
	if b, ok := g.cache.read(n); ok {
		return b, true, false
	}
	if slowDataSets[name] {
		if g.cacheKey() == "" { // no game found: nothing to build from, the page keeps its baked data
			return nil, false, false
		}
		g.mu.Lock()
		failed := time.Since(g.dataFail[n]) < 10*time.Minute
		g.mu.Unlock()
		if failed { // it failed a moment ago (logged): don't start it over on every ask
			return nil, false, false
		}
		go func() {
			if _, err := g.buildDataSet(name, n); err != nil {
				log.Printf("game data: %s failed: %v", name, err)
				g.mu.Lock()
				if g.dataFail == nil {
					g.dataFail = map[string]time.Time{}
				}
				g.dataFail[n] = time.Now()
				g.mu.Unlock()
			}
		}()
		return nil, false, true
	}
	b, err := g.buildDataSet(name, n)
	return b, err == nil && b != nil, false
}

func (g *gameFiles) buildDataSet(name, n string) ([]byte, error) {
	return g.once(n, func() ([]byte, error) {
		release := g.hold()
		defer release()
		src, err := g.source()
		if err != nil {
			return nil, err
		}
		g.mu.Lock()
		build := ""
		if g.inst != nil {
			build = g.inst.Branch + " " + g.inst.Version
		}
		g.mu.Unlock()
		var b []byte
		switch name {
		case "keybinds":
			b, err = src.Keybinds(build)
		case "wikelo", "mining", "factions", "loot", "gearnames", "places", "shipparts", "weaponstats", "armorstats":
			var doc map[string]any
			switch name {
			case "loot":
				ver := ""
				g.mu.Lock()
				if g.inst != nil {
					ver = g.inst.Version
				}
				g.mu.Unlock()
				doc = src.Loot(build, ver, nil)
			case "gearnames":
				doc = src.GearNames()
			case "places":
				doc = src.Places()
			case "shipparts":
				doc = src.ShipParts()
			case "weaponstats":
				doc = src.WeaponStats()
			case "armorstats":
				doc = src.ArmorStats()
			case "wikelo":
				doc = src.Wikelo()
			case "mining":
				doc = src.Mining()
			default:
				doc = src.Factions()
			}
			doc["build"] = build
			var j []byte
			if j, err = json.Marshal(doc); err == nil {
				b = gzBytes(j)
			}
		}
		if err != nil {
			return nil, err
		}
		g.cache.begin(n, []string{n}, nil)
		g.cache.put(n, b)
		g.cache.finish(n)
		return b, nil
	})
}

const starMapDoc = "item/starmap.json.gz"

// planetCodes: the bodies with a Star Map globe texture (tex/planet.<code>.webp; PNG inside, as every live texture)
var planetCodes = []string{"stanton1", "stanton1a", "stanton1b", "stanton1c", "stanton1d", "stanton2", "stanton2a", "stanton2b", "stanton2c",
	"stanton3", "stanton3a", "stanton3b", "stanton4", "stanton4a", "stanton4b", "stanton4c",
	"pyro1", "pyro2", "pyro3", "pyro4", "pyro5", "pyro5a", "pyro5b", "pyro5c", "pyro5d", "pyro5e", "pyro5f", "pyro6", "delamar", "nyx1"}

// buildStarMap: the star map document or one globe texture, built from the game files and cached per build.
func (g *gameFiles) buildStarMap(n string) ([]byte, error) {
	if b, ok := g.cache.read(n); ok {
		return b, nil
	}
	if g.cacheKey() == "" {
		return nil, fmt.Errorf("no game files")
	}
	return g.once(n, func() ([]byte, error) {
		release := g.hold()
		defer release()
		src, err := g.source()
		if err != nil {
			return nil, err
		}
		var b []byte
		if n == starMapDoc {
			j, err := json.Marshal(src.StarMap())
			if err != nil {
				return nil, err
			}
			b = gzBytes(j)
		} else {
			code := strings.TrimSuffix(strings.TrimPrefix(n, "tex/planet."), ".webp")
			if b, err = src.PlanetTexture(code); err != nil {
				return nil, err
			}
		}
		g.cache.begin(n, []string{n}, nil)
		g.cache.put(n, b)
		g.cache.finish(n)
		return b, nil
	})
}

// uiAsset: a piece of game UI art (faction logo, rank icon) from the game files, cached per build in the gamedata
// set as data/ui/<rel>. rel is the /api/asset path (lower case, .png or .svg).
func (g *gameFiles) uiAsset(rel string) ([]byte, bool) {
	if !g.enabled() || g.cacheKey() == "" {
		return nil, false
	}
	n := "data/" + rel
	if b, ok := g.cache.read(n); ok {
		return b, true
	}
	g.mu.Lock()
	failed := time.Since(g.dataFail[n]) < 10*time.Minute
	g.mu.Unlock()
	if failed {
		return nil, false
	}
	b, err := g.once(n, func() ([]byte, error) {
		release := g.hold()
		defer release()
		src, err := g.source()
		if err != nil {
			return nil, err
		}
		b, err := src.UIAsset(rel)
		if err != nil {
			return nil, err
		}
		g.cache.begin(n, []string{n}, nil)
		g.cache.put(n, b)
		g.cache.finish(n)
		return b, nil
	})
	if err != nil || b == nil {
		g.mu.Lock()
		if g.dataFail == nil {
			g.dataFail = map[string]time.Time{}
		}
		g.dataFail[n] = time.Now() // missing art: don't open the archive for it again for a while
		g.mu.Unlock()
		return nil, false
	}
	return b, true
}

// putPic keeps a ship picture the page drew (only for ships with no stored one: the shipped picture is found first).
func (g *gameFiles) putPic(n string, b []byte) {
	g.cache.begin(n, []string{n}, nil)
	g.cache.put(n, b)
	g.cache.finish(n)
}

var cargoBusy sync.Mutex

// buildCargo: item/cargo.json.gz for every ship in the list, once per game build (cached like everything else).
func (g *gameFiles) buildCargo(step ...func(i, n int, ship string)) {
	if !cargoBusy.TryLock() {
		return
	}
	defer cargoBusy.Unlock()
	n := "item/cargo.json.gz"
	if g.cache.has(n) {
		return
	}
	release := g.hold()
	defer release()
	sl, ok := g.read("item/ships.json.gz")
	if !ok {
		log.Printf("game data: cargo grids: no ship list")
		return
	}
	var list []map[string]any
	if err := json.Unmarshal(gunzipBytes(sl), &list); err != nil {
		log.Printf("game data: cargo grids: ship list: %v", err)
		return
	}
	src, err := g.source()
	if err != nil {
		log.Printf("game data: cargo grids: %v", err)
		return
	}
	var ids []string
	for _, x := range list {
		if id, _ := x["id"].(string); id != "" {
			ids = append(ids, id)
		}
	}
	ids = append(ids, src.CargoItemsRule()...) // racks, arms, lifts, modules and salvage stations with grids of their own
	log.Printf("game data: cargo grids for %d ships: started", len(ids))
	t0 := time.Now()
	b := src.Cargo(ids, step...)
	g.cache.begin(n, []string{n}, nil)
	g.cache.put(n, b)
	g.cache.finish(n)
	log.Printf("game data: cargo grids for %d ships in %.1fs", len(ids), time.Since(t0).Seconds())
}

func gunzipBytes(b []byte) []byte {
	z, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return b
	}
	o, _ := io.ReadAll(z)
	return o
}

// buildShipList: the curated 2.x list plus the ships added to the game since (live.ShipList).
func (g *gameFiles) buildShipList() ([]byte, error) {
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return nil, err
	}
	var cur []map[string]string
	if b, err := liveDataFS.ReadFile("gamedata/live/ships.json"); err == nil {
		_ = json.Unmarshal(b, &cur)
	}
	b := src.ShipList(cur)
	n := "item/ships.json.gz"
	g.cache.begin(n, []string{n}, nil)
	g.cache.put(n, b)
	g.cache.finish(n)
	return b, nil
}

// outfitDoc: item/<id>.json.gz with a plain id (an outfit piece's name; other documents carry a prefix)
func outfitDoc(n string) (string, bool) {
	if !strings.HasPrefix(n, "item/") || !strings.HasSuffix(n, ".json.gz") {
		return "", false
	}
	id := strings.TrimSuffix(strings.TrimPrefix(n, "item/"), ".json.gz")
	// a draw frame's pose has a dot ("<piece>@draw-aim.3"): allowed there only (KinaImma 12-24: every draw frame was refused
	// here, so drawing or holstering never animated, it just flipped)
	base, pose, _ := strings.Cut(id, "@")
	return id, base != "" && !strings.ContainsAny(base, "./") && !strings.Contains(pose, "/") && !strings.Contains(pose, "..")
}

var (
	outfitMu  sync.Mutex
	outfitSet map[string]bool // every outfit document id (pieces, their female versions, bodies, heads)
	outfitIdx []string        // the index's pieces (the ones the Outfits lists show, with an icon each), sorted
)

// outfitIndexIDs: the pieces Outfits lists (one icon each)
func outfitIndexIDs() []string {
	outfitMu.Lock()
	defer outfitMu.Unlock()
	return outfitIdx
}

// isOutfit: id is an outfit document (from the cached index; built once if it isn't cached yet)
func (g *gameFiles) isOutfit(id string) bool {
	if base, pose, ok := strings.Cut(id, "@"); ok { // a piece in one of the game's poses (live.outfitPoses)
		if !live.IsPose(pose) {
			return false
		}
		id = base
	}
	outfitMu.Lock()
	set := outfitSet
	outfitMu.Unlock()
	if set == nil {
		if b, ok := g.cache.read("item/outfits.json.gz"); ok {
			fb, _ := g.cache.read("item/female.json.gz")
			setOutfits(gunzipBytes(b), gunzipBytes(fb))
		} else if _, err := g.once("item/outfits.json.gz", g.buildOutfitIndex); err != nil {
			return false
		}
		outfitMu.Lock()
		set = outfitSet
		outfitMu.Unlock()
	}
	return set[id]
}

// setOutfits fills outfitSet from the index ({items, with}) and the female list
func setOutfits(index, female []byte) {
	var ix struct {
		Items map[string]struct{ ID string } `json:"items"`
		With  map[string][]string            `json:"with"`
	}
	_ = json.Unmarshal(index, &ix)
	var fem []string
	_ = json.Unmarshal(female, &fem)
	set := map[string]bool{}
	var idx []string
	for _, x := range ix.Items {
		set[x.ID] = true
		idx = append(idx, x.ID)
	}
	sort.Strings(idx)
	for _, ps := range ix.With {
		for _, p := range ps {
			set[p] = true
		}
	}
	for _, f := range fem {
		set[f+"__f"] = true
	}
	for _, b := range live.OutfitBodyIDs() {
		set[b] = true
	}
	outfitMu.Lock()
	outfitSet, outfitIdx = set, idx
	outfitMu.Unlock()
}

// outfitKeys: every outfit document to build, sorted (bodies first)
func outfitKeys() []string {
	outfitMu.Lock()
	defer outfitMu.Unlock()
	body := map[string]bool{}
	for _, b := range live.OutfitBodyIDs() {
		body[b] = true
	}
	var ks []string
	for k := range outfitSet {
		if !body[k] {
			ks = append(ks, k)
		}
	}
	sort.Strings(ks)
	return append(live.OutfitBodyIDs(), ks...)
}

// buildOutfitIndex: item/outfits.json.gz (the index) and item/female.json.gz from the game's records
func (g *gameFiles) buildOutfitIndex() ([]byte, error) {
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return nil, err
	}
	ix, fem := src.OutfitIndex()
	n, fn := "item/outfits.json.gz", "item/female.json.gz"
	zb := gzBytes(ix)
	g.cache.begin(n, []string{n, fn}, nil)
	g.cache.put(n, zb)
	g.cache.put(fn, fem)
	g.cache.finish(n)
	setOutfits(ix, gunzipBytes(fem))
	return zb, nil
}

// buildFpsIndex: item/fps.json.gz from the FPS selection and the game's records
func (g *gameFiles) buildFpsIndex() ([]byte, error) {
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return nil, err
	}
	b := src.FpsIndex(selFor(src, "fps"))
	n := "item/fps.json.gz"
	g.cache.begin(n, []string{n}, nil)
	g.cache.put(n, b)
	g.cache.finish(n)
	return b, nil
}

// finishShip writes the ship's remaining textures to the cache, a few at a time.
func (g *gameFiles) finishShip(doc string, texs []string) {
	release := g.hold()
	defer release()
	work := make(chan string)
	var wg sync.WaitGroup
	n := buildWorkers(max(1, runtime.NumCPU()/2))
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer buildThread()()
			for t := range work {
				name := "tex/" + strings.TrimSuffix(t, ".png") + ".webp"
				if g.cache.has(name) {
					continue
				}
				buildPause() // the cache build: not while you play
				if _, err := g.once(name, func() ([]byte, error) { return g.buildFile(doc, name) }); err != nil {
					log.Printf("game data: %s: %s not made: %v", doc, name, err)
					g.cache.drop(doc, name)
				}
			}
		}()
	}
	for _, t := range texs {
		work <- t
	}
	close(work)
	wg.Wait()
	g.cache.finish(doc)
	if key, ok := liveEntry(doc); ok {
		g.mu.Lock()
		src := g.src
		g.mu.Unlock()
		if src != nil {
			src.Release(key) // it's on disk now
		}
	}
}

// buildFile makes one mesh or texture of a ship built earlier (rebuilding the ship in memory first when the
// app was restarted in between) and caches it.
func (g *gameFiles) buildFile(owner, n string) ([]byte, error) {
	if b, ok := g.cache.read(n); ok {
		return b, nil
	}
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return nil, err
	}
	if key, ok := liveEntry(owner); ok {
		if _, err := files(src, key); err != nil {
			return nil, err
		}
	}
	var b []byte
	switch {
	case strings.HasPrefix(n, "mesh/"):
		k := strings.TrimSuffix(strings.TrimPrefix(n, "mesh/"), ".m3d.gz")
		var ok bool
		if b, ok = src.Mesh(k); !ok {
			if key, isLive := liveEntry(owner); isLive { // released (shared with a ship built since): build again
				src.Release(key)
				if _, err := files(src, key); err == nil {
					b, ok = src.Mesh(k)
				}
			}
			if !ok {
				return nil, fmt.Errorf("no mesh %s", n)
			}
		}
	case strings.HasPrefix(n, "tex/"):
		if b, err = src.Texture(strings.TrimPrefix(n, "tex/")); err != nil {
			return nil, err
		}
	}
	g.cache.put(n, b)
	return b, nil
}

// rebuildPrevious (cache rule 2): ships opened under the previous game build are rebuilt for this one in the
// background, one at a time; the previous build's folder goes once all are done.
func (g *gameFiles) rebuildPrevious() {
	time.Sleep(20 * time.Second)
	if g.pb != nil {
		return // the cache build makes every ship (unfinished ones included): nothing to do beside it
	}
	for _, doc := range append(g.cache.unfinished(), g.cache.pending()...) {
		if !g.enabled() {
			return
		}
		for gameRunning() && foregroundIsGame() {
			time.Sleep(time.Minute) // never while you're playing
		}
		if key, ok := liveEntry(doc); ok {
			_, _ = g.once(doc, func() ([]byte, error) { return g.buildShip(key) })
		}
	}
}

func foregroundIsGame() bool {
	return strings.EqualFold(path.Base(strings.ReplaceAll(foregroundExePath(), `\`, "/")), "StarCitizen.exe")
}

// handle: GET /api/game (status), POST {action: detect | clear | browse}.
func (g *gameFiles) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost && r.URL.Query().Get("upload") == "1" {
		dir := g.exportDir
		if dir == "" {
			dir = filepath.Join(g.cache.root, "..", "exports")
		}
		g.importUpload(w, r, dir)
		return
	}
	if r.Method == http.MethodPost {
		var req struct{ Action string }
		var raw map[string]string
		body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<16))
		_ = json.Unmarshal(body, &req)
		_ = json.Unmarshal(body, &raw)
		switch req.Action {
		case "export", "import", "pickzip":
			dir := g.exportDir
			if dir == "" {
				dir = filepath.Join(g.cache.root, "..", "exports")
			}
			writeJSON(w, g.cacheIO(req.Action, raw, dir))
			return
		case "detect":
			g.refresh(true)
		case "clear":
			// never under the cache build (it would write into a folder being deleted), an import or an export
			if err := g.lockCache("clear", "clear it once that's done"); err != nil {
				writeJSON(w, map[string]any{"error": err.Error()})
				return
			}
			err := func() error {
				defer g.unlockCache() // a panic in clear mustn't leave the cache busy until restart
				g.mu.Lock()
				g.closeLocked()
				g.mu.Unlock()
				return g.cache.clear()
			}()
			if err != nil {
				writeJSON(w, map[string]any{"error": "Some files couldn't be deleted: " + err.Error()})
				return
			}
			// rebuilt the next time a window opens (KinaImma: not straight away). Portable asks again: build or import
			// (the build marker went with the rest).
			portableDiskStale()
		case "browse":
			p, err := browseFolder()
			writeJSON(w, map[string]any{"path": p, "error": errText(err)})
			return
		}
	}
	st := g.loc.status()
	total, cur, builds := g.cache.usage()
	g.mu.Lock()
	st["live"] = map[string]any{"open": g.arc != nil, "busy": g.busy, "error": g.openErr, "opened": g.stats.Opened, "openSec": g.stats.OpenSec, "built": g.stats.Built}
	g.mu.Unlock()
	st["cache"] = map[string]any{"bytes": total, "current": cur, "cap": gameCacheCap, "builds": builds, "dir": g.cache.root, "fallback": g.cache.fallback()}
	if interlinkOnly() { // Portable's home screen shows everything it keeps on disk, beside Clear
		st["cache"].(map[string]any)["disk"] = portableDisk()
	}
	st["enabled"] = g.enabled()
	st["io"] = g.io.snapshot()
	writeJSON(w, st)
}

// fallbackWhy: why the kept cache is served (the format error), "" normally.
func (g *gameFiles) fallbackWhy() string {
	if g.cache.fallback() == "" {
		return ""
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.openErr
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// browseFolder shows Windows' folder picker (PowerShell's FolderBrowserDialog; nothing is installed).
func browseFolder() (string, error) {
	if runtime.GOOS != "windows" {
		return "", fmt.Errorf("only on Windows")
	}
	ps := `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; ` +
		`$d.Description = 'Pick your Star Citizen folder (the one with LIVE / PTU in it, or LIVE itself)'; $d.ShowNewFolderButton = $false; ` +
		topOwner + `$r = $d.ShowDialog($f); $f.Close(); if ($r -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }`
	cmd := exec.Command("powershell", "-NoProfile", "-STA", "-NonInteractive", "-Command", ps)
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// portableDisk: bytes in Interlink Portable's own data folder (ship cache, the app window's browser profile, the web
// cache, leftovers from an import). Counted at most every 15 s: the home screen polls the status.
var portableDiskMemo struct {
	sync.Mutex
	at time.Time
	n  int64
}

func portableDisk() int64 {
	m := &portableDiskMemo
	m.Lock()
	defer m.Unlock()
	if time.Since(m.at) > 15*time.Second {
		m.n, m.at = dirSize(appDataDir()), time.Now()
	}
	return m.n
}

// portableDiskStale: the next status counts again (after Clear or an import).
func portableDiskStale() {
	portableDiskMemo.Lock()
	portableDiskMemo.at = time.Time{}
	portableDiskMemo.Unlock()
}

// recoverLog: a background build that panics (a game file this build can't read) is logged, not the end of the app
func recoverLog(what string) {
	if r := recover(); r != nil {
		log.Printf("game data: %s failed: %v", what, r)
	}
}

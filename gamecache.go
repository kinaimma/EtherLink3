package main

// The game-data cache (Ether Link 3): files built from Data.p4k, kept per channel and game build under
// %LOCALAPPDATA%\SCEtherLink\gamecache\<channel>\<version>-<build>\ with the same names /api/m3d serves
// (item/…, mesh/…, tex/…). Rules (KinaImma, 2026-12-03):
//  1. 8 GB cap, least recently used first: an entry (a ship: its document, meshes and textures) remembers when
//     it was last opened; over the cap the oldest entries go, but files another kept entry uses stay.
//  2. Old builds go: a new build gets a new folder; the last complete one of the channel (its ships set built) is
//     kept until the new one's ships set is built, then deleted. Never more than 2 builds per channel. If the new
//     build can't be read at all (a patch changed a data format: 5.0), the kept one is served read-only meanwhile
//     (fallback, below), with a notice. (Safety net, 2026-12-06.)
//  3. Crash-safe: every file (and meta.json) is written as <name>.tmp and renamed when complete.
//  4. Startup sweep: leftover *.tmp files, build folders that are neither current nor the needed previous one,
//     and files meta.json doesn't list are deleted.
//  5. Clear game cache (Systems) deletes it all; the Wiki/UEX caches are separate and stay.

import (
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const gameCacheCap = 8 << 30

type cacheEntry struct {
	At    int64    `json:"at"` // last opened (unix ms)
	Files []string `json:"files"`
	Done  bool     `json:"done"` // every file written
}

type cacheMeta struct {
	Key     string                 `json:"key"`
	Channel string                 `json:"channel"`
	Version string                 `json:"version"`
	P4kSize int64                  `json:"p4kSize"`
	P4kMod  int64                  `json:"p4kMod"`
	Entries map[string]*cacheEntry `json:"entries"`
	Sizes   map[string]int64       `json:"sizes"` // file -> bytes, for files on disk
	Means   map[string]float64     `json:"means,omitempty"`
	Built   map[string]bool        `json:"built,omitempty"` // cache build sets finished (gameprebuild.go)
	Ver     map[string]int         `json:"ver,omitempty"`   // the cacheSetVersions each set was built with
	// why the cache is (re)building, for the build screen (patch day, 2026-12-07): the whole cache, and per set
	Why    *cacheWhy            `json:"why,omitempty"`
	WhySet map[string]*cacheWhy `json:"whySet,omitempty"`
}

// cacheWhy: why a cache, or one set of it, is being built.
//
//	"first"  the first cache for this channel ({To: the game build})
//	"patch"  a new game build ({From: the last one cached, To: this one})
//	"update" this Ether Link builds the set differently ({N: the set's old version, M: the new one})
//	"repair" files went missing or damaged ({N: how many entries})
type cacheWhy struct {
	Kind string `json:"kind"`
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	N    int    `json:"n,omitempty"`
	M    int    `json:"m,omitempty"`
}

func newMeta() *cacheMeta {
	return &cacheMeta{Entries: map[string]*cacheEntry{}, Sizes: map[string]int64{}, Means: map[string]float64{}}
}

type gameCache struct {
	root string // …\gamecache
	cap  int64
	bg   sync.WaitGroup // background sweeps and trash deletes (tests wait for them before their folder is removed)

	mu       sync.Mutex
	dir      string // current build folder ("" when there is none)
	meta     *cacheMeta
	owner    map[string]string // file -> an entry listing it
	prevDir  string            // previous build of the same channel, kept until the current one caught up
	prevMeta *cacheMeta
	readOnly bool   // no game found, or fallback: serving a cached build as it is
	fellBack string // the game build of the cache served because the current one can't be read ("" normally)
	older    bool   // Interlink Portable: fellBack is an older patch's ships, served until the player builds (useOlderShips)
	dirty    bool
	saveT    *time.Timer
	saveDone chan struct{}            // the record's save in the background (saveLater); closed once written
	onPut    func(name string, n int) // the cache build's file log

	useMu  sync.Mutex // usage(), counted at most every 15 s (the page polls the status every second during an export)
	useAt  time.Time
	useDir string
	useT   int64
	useCur int64
	useB   []map[string]any
}

func newGameCache(root string) *gameCache { return &gameCache{root: root, cap: gameCacheCap} }

func loadMeta(dir string) *cacheMeta { m, _ := loadMetaChecked(dir); return m }

// loadMetaChecked: a build folder's record. trusted is false when meta.json was there but couldn't be read or parsed
// (a damaged disk, a hand edit): then the record from before the last save (meta.json.bak) is used if it parses, or an
// empty one. Either way the caller must not delete files the record doesn't list (stress test 12-20: a damaged
// meta.json read as a new cache started a full build and trashed every file).
func loadMetaChecked(dir string) (m *cacheMeta, trusted bool) {
	p := filepath.Join(dir, "meta.json")
	m = newMeta()
	loaded := false
	b, err := os.ReadFile(p)
	switch {
	case err == nil && json.Unmarshal(b, m) == nil:
		loaded, trusted = true, true
	case err == nil: // there, but not a record
		log.Printf("game cache: %s/meta.json is damaged: using the copy from before its last save (the damaged one is kept as meta.json.broken)", filepath.Base(dir))
		_ = os.Rename(p, p+".broken") // so the next save doesn't keep it as the .bak
	case os.IsNotExist(err):
		trusted = true // no record: a new cache (unless a save was cut short: the .bak below)
	default:
		log.Printf("game cache: %s/meta.json can't be read (%v): using the copy from before its last save", filepath.Base(dir), err)
	}
	if !loaded {
		m = newMeta()
		if bb, berr := os.ReadFile(p + ".bak"); berr == nil {
			trusted = false // a record older than the files on disk: some of them aren't listed
			if json.Unmarshal(bb, m) != nil {
				m = newMeta()
			}
		}
	}
	if m.Entries == nil {
		m.Entries = map[string]*cacheEntry{}
	}
	if m.Sizes == nil {
		m.Sizes = map[string]int64{}
	}
	// only names a cache can hold (an imported or hand-edited meta.json can't point the cache at other files)
	for n := range m.Sizes {
		if !cacheNameOK(n) {
			delete(m.Sizes, n)
		}
	}
	for k, e := range m.Entries {
		if e == nil {
			delete(m.Entries, k)
			continue
		}
		keep := e.Files[:0]
		for _, f := range e.Files {
			if cacheNameOK(f) {
				keep = append(keep, f)
			}
		}
		e.Files = keep
	}
	if m.Means == nil {
		m.Means = map[string]float64{}
	}
	return m, trusted
}

// open switches to the cache of one install (nil: no game found, so the newest cached build is served
// read-only, if any) and sweeps.
func (c *gameCache) open(g *gameInstall) {
	defer c.usageStale()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.flushLocked()
	c.dir, c.meta, c.prevDir, c.prevMeta, c.readOnly, c.fellBack, c.older = "", nil, "", nil, false, "", false
	if g == nil {
		if d := c.newestBuild(""); d != "" {
			c.dir, c.meta, c.readOnly = d, loadMeta(d), true
			c.index()
		}
		c.sweepTmp()
		return
	}
	chDir := filepath.Join(c.root, safeKey(g.Channel))
	c.dir = filepath.Join(chDir, g.Key)
	_ = os.MkdirAll(c.dir, 0o755)
	var trusted bool
	c.meta, trusted = loadMetaChecked(c.dir)
	if len(c.meta.Entries) > 0 && c.meta.Ver == nil { // made before the cache had set versions: start over
		log.Printf("game cache: made before cache set versions: starting over")
		c.discard(c.dir) // moved aside at once, deleted in the background (a whole cache can take minutes)
		_ = os.MkdirAll(c.dir, 0o755)
		c.meta = newMeta()
	}
	if len(c.meta.Entries) == 0 && c.meta.Why == nil { // a new cache: a new game build, or the first one
		w := &cacheWhy{Kind: "first", To: strings.TrimSpace(g.Channel + " " + g.Version)}
		prev := c.lastComplete(chDir)
		if prev == "" {
			prev = c.newestBuild(chDir)
		}
		if prev != "" {
			w.Kind, w.From = "patch", strings.TrimSpace(g.Channel+" "+loadMeta(prev).Version)
			if w.From == strings.TrimSpace(g.Channel) {
				w.From = filepath.Base(prev)
			}
		}
		c.meta.Why = w
	}
	c.dropStaleLocked()
	c.meta.Key, c.meta.Channel, c.meta.Version, c.meta.P4kSize, c.meta.P4kMod = g.Key, g.Channel, g.Version, g.P4kSize, g.P4kMod
	c.index()
	// the safety net: until this build's ships are built, the channel's last complete build stays (and is served if
	// this one turns out unreadable); every other folder of the channel goes now and gives its space back
	if !c.meta.Built["ships"] {
		c.prevDir = c.lastComplete(chDir)
		if c.prevDir != "" {
			c.prevMeta = loadMeta(c.prevDir)
			log.Printf("game cache: keeping %s until this build's ships are built", filepath.Base(c.prevDir))
		}
	}
	if bs, _ := os.ReadDir(chDir); len(bs) > 1 {
		var freed int64
		for _, b := range bs {
			if p := filepath.Join(chDir, b.Name()); b.IsDir() && p != c.dir && p != c.prevDir {
				freed += dirSize(p)
			}
		}
		if freed > 0 {
			log.Printf("game cache: removing older game builds' caches (%d MB)", freed>>20)
		}
	}
	c.sweep(chDir)
	c.dirty = true
	c.flushLocked()
	c.emptyTrash() // anything an earlier session didn't finish deleting
	if trusted {
		c.bg.Add(1)
		go func(d string) { defer c.bg.Done(); c.sweepOrphans(d) }(c.dir) // files no entry lists (a cleared set's, a crash's): to the trash, a few at a time
	} else {
		log.Printf("game cache: the record was damaged: unlisted files are kept this time")
	}
}

// newestBuild: the most recently used build folder under chDir (or under any channel when chDir is "").
func (c *gameCache) newestBuild(chDir string) string {
	var dirs []string
	if chDir != "" {
		dirs = []string{chDir}
	} else {
		ds, _ := os.ReadDir(c.root)
		for _, d := range ds {
			if d.IsDir() && d.Name() != trashDir {
				dirs = append(dirs, filepath.Join(c.root, d.Name()))
			}
		}
	}
	best, bestT := "", time.Time{}
	for _, cd := range dirs {
		bs, _ := os.ReadDir(cd)
		for _, b := range bs {
			p := filepath.Join(cd, b.Name())
			if !b.IsDir() || p == c.dir {
				continue
			}
			if st, err := os.Stat(filepath.Join(p, "meta.json")); err == nil && st.ModTime().After(bestT) {
				best, bestT = p, st.ModTime()
			}
		}
	}
	return best
}

// lastComplete: the newest other build folder of the channel whose ships set was built ("" if none).
func (c *gameCache) lastComplete(chDir string) string {
	bs, _ := os.ReadDir(chDir)
	best, bestT := "", time.Time{}
	for _, b := range bs {
		p := filepath.Join(chDir, b.Name())
		if !b.IsDir() || p == c.dir {
			continue
		}
		st, err := os.Stat(filepath.Join(p, "meta.json"))
		if err != nil || !st.ModTime().After(bestT) {
			continue
		}
		if m := loadMeta(p); m.Built["ships"] {
			best, bestT = p, st.ModTime()
		}
	}
	return best
}

// useFallback: the current game build can't be read; serve the kept complete build read-only instead. Returns the
// game version served, or "" when there is none to fall back to.
func (c *gameCache) useFallback() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fellBack != "" {
		return c.fellBack
	}
	if c.prevDir == "" || c.prevMeta == nil {
		return ""
	}
	c.flushLocked()
	c.dir, c.meta, c.readOnly = c.prevDir, c.prevMeta, true
	c.fellBack = c.meta.Version
	if c.fellBack == "" {
		c.fellBack = filepath.Base(c.dir)
	}
	c.index()
	log.Printf("game cache: this game build can't be read: serving %s read-only", c.fellBack)
	return c.fellBack
}

// useOlderShips (Interlink Portable): this game build has no ships yet and the player hasn't chosen to build them (a
// cache imported for another patch, or a new patch): serve the newest build of any channel whose ships set is built,
// with today's ship-model version, read-only, as "<channel> <version>". Ships rarely change between patches; one that's
// new in this patch shows once the player builds or imports a cache for it. "" when there is none (KinaImma, 2026-12-07).
func (c *gameCache) useOlderShips() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.fellBack != "" {
		return c.fellBack
	}
	if c.meta != nil && c.meta.Built["ships"] {
		return ""
	}
	best, bestT := "", time.Time{}
	var bestM *cacheMeta
	chs, _ := os.ReadDir(c.root)
	for _, ch := range chs {
		if !ch.IsDir() || ch.Name() == trashDir {
			continue
		}
		bs, _ := os.ReadDir(filepath.Join(c.root, ch.Name()))
		for _, b := range bs {
			p := filepath.Join(c.root, ch.Name(), b.Name())
			if !b.IsDir() || p == c.dir {
				continue
			}
			st, err := os.Stat(filepath.Join(p, "meta.json"))
			if err != nil || !st.ModTime().After(bestT) {
				continue
			}
			if m := loadMeta(p); m.Built["ships"] && m.Ver["ships"] == cacheSetVersions["ships"] {
				best, bestT, bestM = p, st.ModTime(), m
			}
		}
	}
	if best == "" {
		return ""
	}
	c.flushLocked()
	c.dir, c.meta, c.readOnly, c.older = best, bestM, true, true
	c.fellBack = strings.TrimSpace(bestM.Channel + " " + bestM.Version)
	if c.fellBack == "" {
		c.fellBack = filepath.Base(best)
	}
	c.index()
	log.Printf("game cache: no ships for this game build yet: showing %s's (read-only) until they're built", c.fellBack)
	return c.fellBack
}

// servingOlder: the build served is an older patch's ships (useOlderShips), not a fallback for an unreadable build.
func (c *gameCache) servingOlder() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.older
}

// fallback: the game build being served instead of the current one ("" normally).
func (c *gameCache) fallback() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fellBack
}

func (c *gameCache) caughtUp(pm *cacheMeta) bool {
	for name := range pm.Entries {
		if e := c.meta.Entries[name]; e == nil || !e.Done {
			return false
		}
	}
	return true
}

func (c *gameCache) index() {
	c.owner = map[string]string{}
	for name, e := range c.meta.Entries {
		for _, f := range e.Files {
			c.owner[f] = name
		}
	}
}

func (c *gameCache) sweepTmp() {
	_ = filepath.WalkDir(c.root, func(p string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() && d.Name() == trashDir {
			return fs.SkipDir
		}
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".tmp") {
			_ = os.Remove(p)
		}
		return nil
	})
}

// sweep (rule 4): leftover .tmp files everywhere; in this channel every build folder but the current and the
// needed previous one; in the current folder every file meta.json doesn't list.
func (c *gameCache) sweep(chDir string) {
	c.sweepTmp()
	bs, _ := os.ReadDir(chDir)
	for _, b := range bs {
		p := filepath.Join(chDir, b.Name())
		if p != c.dir && p != c.prevDir && !strings.HasPrefix(b.Name(), ".import-") { // an import unpacking right now
			c.discard(p)
		}
	}
	if c.prevMeta != nil {
		sweepUnlisted(c.prevDir, c.prevMeta)
	}
	// files listed but gone (deleted by hand): forget them, and mark their entries unfinished
	for f := range c.meta.Sizes {
		if _, err := os.Stat(filepath.Join(c.dir, filepath.FromSlash(f))); err != nil {
			delete(c.meta.Sizes, f)
			if e := c.meta.Entries[c.owner[f]]; e != nil {
				e.Done = false
			}
		}
	}
}

func sweepUnlisted(dir string, m *cacheMeta) {
	for _, sub := range []string{"item", "mesh", "tex"} {
		_ = filepath.WalkDir(filepath.Join(dir, sub), func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			rel, _ := filepath.Rel(dir, p)
			if _, ok := m.Sizes[filepath.ToSlash(rel)]; !ok {
				_ = os.Remove(p)
			}
			return nil
		})
	}
}

// read returns a cached file; opening an entry's document counts as using it (rule 1).
func (c *gameCache) read(name string) ([]byte, bool) {
	c.mu.Lock()
	if c.meta == nil {
		c.mu.Unlock()
		return nil, false
	}
	if _, ok := c.meta.Sizes[name]; !ok {
		c.mu.Unlock()
		return nil, false
	}
	p := filepath.Join(c.dir, filepath.FromSlash(name))
	if e := c.meta.Entries[name]; e != nil && !c.readOnly {
		e.At = time.Now().UnixMilli()
		c.dirtyLocked()
	}
	dir := c.dir
	c.mu.Unlock()
	b, err := os.ReadFile(p)
	if err != nil && os.IsNotExist(err) { // deleted while the app runs: forget it, so it's built and written again
		c.mu.Lock()
		same := c.dir == dir // not if the cache moved to another folder meanwhile (Detect, import, clear)
		c.mu.Unlock()
		if same {
			c.forgetFile(name)
		}
	}
	return b, err == nil
}

// forgetFile: a listed file is gone from disk: unlist it and mark the entries that need it unfinished
func (c *gameCache) forgetFile(name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil {
		return
	}
	delete(c.meta.Sizes, name)
	for _, e := range c.meta.Entries {
		for _, f := range e.Files {
			if f == name {
				e.Done = false
				break
			}
		}
	}
	c.dirtyLocked()
}

// has reports whether a file is cached; owner the entry that lists it.
func (c *gameCache) has(name string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil {
		return false
	}
	_, ok := c.meta.Sizes[name]
	return ok
}

func (c *gameCache) ownerOf(name string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.owner[name]
}

// begin records an entry and the files it will hold (its document's name is the entry's name).
func (c *gameCache) begin(entry string, files []string, means map[string]float64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil || c.readOnly {
		return
	}
	c.meta.Entries[entry] = &cacheEntry{At: time.Now().UnixMilli(), Files: files}
	for _, f := range files {
		c.owner[f] = entry
	}
	for k, v := range means {
		c.meta.Means[k] = v
	}
	c.dirtyLocked()
}

// put writes one file (rule 3) and records it.
func (c *gameCache) put(name string, b []byte) {
	c.mu.Lock()
	if c.meta == nil || c.readOnly {
		c.mu.Unlock()
		return
	}
	p := filepath.Join(c.dir, filepath.FromSlash(name))
	if _, ok := c.meta.Sizes[name]; ok {
		if _, err := os.Stat(p); err == nil {
			c.mu.Unlock()
			return
		}
		delete(c.meta.Sizes, name) // listed but deleted while the app runs (stress test 12-20): write it again
	}
	c.mu.Unlock()
	_ = os.MkdirAll(filepath.Dir(p), 0o755)
	if writeFileAtomic(p, b, false) != nil {
		return
	}
	c.mu.Lock()
	if c.meta == nil || !strings.HasPrefix(p, c.dir) {
		c.mu.Unlock()
		return
	}
	c.meta.Sizes[name] = int64(len(b))
	c.dirtyLocked()
	on := c.onPut
	c.mu.Unlock()
	if on != nil { // outside the lock: the log has its own
		on(name, len(b))
	}
}

// size: bytes of the current build.
func (c *gameCache) size() int64 {
	_, cur, _ := c.usage()
	return cur
}

// built / setBuilt: whether a cache build set is complete for this game build.
func (c *gameCache) built(set string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.meta != nil && c.meta.Built[set]
}

func (c *gameCache) setBuilt(set string, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil || c.readOnly {
		return
	}
	if c.meta.Built == nil {
		c.meta.Built = map[string]bool{}
	}
	c.meta.Built[set] = ok
	if ok && c.meta.WhySet[set] != nil {
		delete(c.meta.WhySet, set)
	}
	if ok && c.meta.Why != nil { // everything built: the reason is spent (Interlink Portable builds only the ships)
		all := true
		for k := range cacheSetVersions {
			all = all && (c.meta.Built[k] || (interlinkOnly() && k != "ships"))
		}
		if all {
			c.meta.Why = nil
		}
	}
	if set == "ships" && ok && c.prevDir != "" { // the new build stands on its own: the kept one goes
		log.Printf("game cache: this build's ships are built: removing %s", filepath.Base(c.prevDir))
		_ = c.discard(c.prevDir)
		c.prevDir, c.prevMeta = "", nil
	}
	c.dirtyLocked()
}

func (c *gameCache) setWhyLocked(set string, w *cacheWhy) {
	if c.meta.WhySet == nil {
		c.meta.WhySet = map[string]*cacheWhy{}
	}
	c.meta.WhySet[set] = w
	c.dirtyLocked()
}

// setWhy: why one set is built again (prebuild.verify: "repair").
func (c *gameCache) setWhy(set string, w *cacheWhy) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta != nil && !c.readOnly {
		c.setWhyLocked(set, w)
	}
}

// reasons: why the cache is building (the whole of it, and per set), for the build screen.
func (c *gameCache) reasons() (*cacheWhy, map[string]*cacheWhy) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil {
		return nil, nil
	}
	ws := make(map[string]*cacheWhy, len(c.meta.WhySet))
	for k, v := range c.meta.WhySet {
		ws[k] = v
	}
	return c.meta.Why, ws
}

// verify: entries whose files aren't all on disk with the size recorded; they're marked not done (and their missing
// files forgotten) so the cache build makes them again.
func (c *gameCache) verify() []string {
	// the files are checked on disk without the lock (tens of thousands of stats took seconds, and every read waited:
	// the boot hologram's pictures timed out); only the record is changed under it
	c.mu.Lock()
	if c.meta == nil || c.readOnly {
		c.mu.Unlock()
		return nil
	}
	dir := c.dir
	sizes := make(map[string]int64, len(c.meta.Sizes))
	for f, n := range c.meta.Sizes {
		sizes[f] = n
	}
	c.mu.Unlock()
	var gone []string
	for f, n := range sizes { // every file written, entry or not (the ship pictures are loose files)
		if st, err := os.Stat(filepath.Join(dir, filepath.FromSlash(f))); err != nil || st.Size() != n {
			gone = append(gone, f)
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil || c.dir != dir {
		return nil
	}
	var bad []string
	for _, f := range gone {
		if n, ok := c.meta.Sizes[f]; !ok || n != sizes[f] {
			continue // rewritten while we looked: it's fine
		}
		delete(c.meta.Sizes, f)
		if c.owner[f] == "" {
			bad = append(bad, f) // a loose file: its set is built again
		}
	}
	for name, e := range c.meta.Entries {
		if !e.Done {
			continue
		}
		for _, f := range e.Files {
			if _, ok := c.meta.Sizes[f]; !ok {
				e.Done = false
				bad = append(bad, name)
				break
			}
		}
	}
	if len(bad) > 0 {
		c.dirtyLocked()
	}
	return bad
}

// counts: entries and distinct files of the current build.
func (c *gameCache) counts() (entries, files int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil {
		return 0, 0
	}
	return len(c.meta.Entries), len(c.meta.Sizes)
}

// complete: the entry is listed and every file of it is on disk.
func (c *gameCache) complete(entry string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil {
		return false
	}
	e := c.meta.Entries[entry]
	return e != nil && e.Done
}

// writable: a cache is open for a found game (not the read-only newest build).
func (c *gameCache) writable() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.meta != nil && !c.readOnly
}

// finish marks an entry complete when every file of it is on disk, then applies the cap and the
// previous-build rule.
func (c *gameCache) finish(entry string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil { // no cache open (none for this build yet, cleared, or mid-import)
		return
	}
	e := c.meta.Entries[entry]
	if e == nil {
		return
	}
	for _, f := range e.Files {
		if _, ok := c.meta.Sizes[f]; !ok {
			return
		}
	}
	e.Done = true
	c.evictLocked(c.cap)
	if c.prevMeta != nil && c.caughtUp(c.prevMeta) {
		_ = c.discard(c.prevDir)
		c.prevDir, c.prevMeta = "", nil
	}
	c.dirtyLocked()
}

// drop: a file of the entry that can't be made from this game build (logged); the entry can still finish without it
func (c *gameCache) drop(entry, file string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil { // no cache open (none for this build yet, cleared, or mid-import)
		return
	}
	e := c.meta.Entries[entry]
	if e == nil {
		return
	}
	for i, f := range e.Files {
		if f == file {
			e.Files = append(e.Files[:i:i], e.Files[i+1:]...)
			c.dirtyLocked()
			return
		}
	}
}

// unfinished: entries of this build whose files weren't all written (the app closed while building)
func (c *gameCache) unfinished() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.meta == nil { // no cache open (none for this build yet, cleared, or mid-import)
		return nil
	}
	var out []string
	for name, e := range c.meta.Entries {
		if !e.Done {
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out
}

// pending: entries of the previous build not yet rebuilt here (rule 2 rebuilds them in the background).
func (c *gameCache) pending() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.prevMeta == nil {
		return nil
	}
	var out []string
	for name, pe := range c.prevMeta.Entries {
		if e := c.meta.Entries[name]; e == nil || !e.Done {
			_ = pe
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out
}

func (c *gameCache) totalLocked() int64 {
	var n int64
	for _, s := range c.meta.Sizes {
		n += s
	}
	return n
}

// evictLocked (rule 1): drop least recently opened entries until the folder is under max.
func (c *gameCache) evictLocked(max int64) {
	total := c.totalLocked()
	if total <= max {
		return
	}
	names := make([]string, 0, len(c.meta.Entries))
	for n := range c.meta.Entries {
		names = append(names, n)
	}
	sort.Slice(names, func(i, j int) bool { return c.meta.Entries[names[i]].At < c.meta.Entries[names[j]].At })
	for _, n := range names {
		if total <= max {
			break
		}
		e := c.meta.Entries[n]
		delete(c.meta.Entries, n)
		used := map[string]bool{}
		for _, o := range c.meta.Entries {
			for _, f := range o.Files {
				used[f] = true
			}
		}
		for _, f := range e.Files {
			if used[f] {
				continue
			}
			if s, ok := c.meta.Sizes[f]; ok {
				_ = os.Remove(filepath.Join(c.dir, filepath.FromSlash(f)))
				delete(c.meta.Sizes, f)
				total -= s
			}
			delete(c.owner, f)
		}
	}
}

func (c *gameCache) means() map[string]float64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := map[string]float64{}
	if c.meta != nil {
		for k, v := range c.meta.Means {
			out[k] = v
		}
	}
	return out
}

func (c *gameCache) dirtyLocked() {
	c.dirty = true
	if c.saveT == nil {
		c.saveT = time.AfterFunc(3*time.Second, c.saveLater)
	}
}

// saveLater: the record saved a few seconds after a change. While a cache builds the record is ~9 MB and took ~300 ms
// to encode: under c.mu every read and put waited for it (stress test 12-20). A copy is taken under the lock (quick)
// and encoded and written outside it, one save at a time.
func (c *gameCache) saveLater() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.saveT = nil
	if c.saveDone != nil {
		select {
		case <-c.saveDone:
		default:
			c.dirtyLocked() // the last one is still writing: again after it
			return
		}
	}
	if !c.dirty || c.meta == nil || c.dir == "" || c.readOnly {
		return
	}
	snap, dir, done := c.meta.clone(), c.dir, make(chan struct{})
	c.dirty, c.saveDone = false, done
	go func() {
		defer close(done) // never takes c.mu before this: flushLocked waits for it with c.mu held
		b, err := json.Marshal(snap)
		if err == nil {
			err = writeMeta(dir, b, false)
		}
		if err != nil {
			go func() { c.mu.Lock(); c.dirtyLocked(); c.mu.Unlock() }() // try again later
		}
	}()
}

// waitSaveLocked: a save from saveLater still writing is finished (c.mu held), so no older record lands after what
// follows (a switch of folders, a clear, an import's swap)
func (c *gameCache) waitSaveLocked() {
	if c.saveDone != nil {
		<-c.saveDone
	}
}

// flushLocked: the record written now (c.mu held), after any save in progress.
func (c *gameCache) flushLocked() {
	c.waitSaveLocked()
	if !c.dirty || c.meta == nil || c.dir == "" || c.readOnly {
		return
	}
	if b, err := json.Marshal(c.meta); err == nil && writeMeta(c.dir, b, true) == nil {
		c.dirty = false
	}
}

// writeMeta: meta.json, the record before it kept as meta.json.bak (loadMetaChecked falls back on it)
// sync: flushed to disk before returning (the last save); the saves every 3 s during a build aren't (~9 MB each:
// regression check 12-20), and a cut-off one falls back on the .bak
func writeMeta(dir string, b []byte, sync bool) error {
	p := filepath.Join(dir, "meta.json")
	_ = os.Rename(p, p+".bak")
	return writeFileAtomic(p, b, sync)
}

// clone: a copy that shares nothing the cache changes in place (entries are copied; their Files are only ever replaced)
func (m *cacheMeta) clone() *cacheMeta {
	n := *m
	n.Entries = make(map[string]*cacheEntry, len(m.Entries))
	for k, e := range m.Entries {
		ce := *e
		n.Entries[k] = &ce
	}
	n.Sizes, n.Means, n.Built, n.Ver, n.WhySet = maps.Clone(m.Sizes), maps.Clone(m.Means), maps.Clone(m.Built), maps.Clone(m.Ver), maps.Clone(m.WhySet)
	return &n
}

func (c *gameCache) flush() {
	c.mu.Lock()
	c.flushLocked()
	c.mu.Unlock()
}

// usageStale: the next usage() counts again (after a clear, an import or a switch of folders)
func (c *gameCache) usageStale() {
	c.useMu.Lock()
	c.useAt = time.Time{}
	c.useMu.Unlock()
}

// usage: bytes on disk under the whole game cache (every channel and build). Walking it is tens of thousands of
// files: counted at most every 15 s, one count at a time (stress test 12-20: the page polls it every second).
func (c *gameCache) usage() (total int64, current int64, builds []map[string]any) {
	c.mu.Lock()
	cur := c.dir
	c.mu.Unlock()
	c.useMu.Lock()
	defer c.useMu.Unlock()
	if cur == c.useDir && time.Since(c.useAt) < 15*time.Second {
		return c.useT, c.useCur, c.useB
	}
	defer func() { c.useAt, c.useDir, c.useT, c.useCur, c.useB = time.Now(), cur, total, current, builds }()
	chs, _ := os.ReadDir(c.root)
	for _, ch := range chs {
		if !ch.IsDir() || ch.Name() == trashDir {
			continue
		}
		bs, _ := os.ReadDir(filepath.Join(c.root, ch.Name()))
		for _, b := range bs {
			p := filepath.Join(c.root, ch.Name(), b.Name())
			var n int64
			_ = filepath.WalkDir(p, func(_ string, d fs.DirEntry, err error) error {
				if err == nil && !d.IsDir() {
					if i, e := d.Info(); e == nil {
						n += i.Size()
					}
				}
				return nil
			})
			total += n
			if p == cur {
				current = n
			}
			builds = append(builds, map[string]any{"channel": ch.Name(), "build": b.Name(), "bytes": n, "current": p == cur})
		}
	}
	return
}

// clear (rule 5) deletes the whole game cache and starts the current build's folder afresh.
func (c *gameCache) clear() error {
	defer c.usageStale()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.waitSaveLocked() // a save still writing would put the old record into the fresh folder
	if c.saveT != nil {
		c.saveT.Stop()
		c.saveT = nil
	}
	var err error
	chs, _ := os.ReadDir(c.root)
	for _, ch := range chs {
		if ch.Name() != trashDir {
			if e := c.discard(filepath.Join(c.root, ch.Name())); e != nil && err == nil {
				err = e
			}
		}
	}
	if c.meta != nil && !c.readOnly {
		m := newMeta()
		m.Key, m.Channel, m.Version, m.P4kSize, m.P4kMod = c.meta.Key, c.meta.Channel, c.meta.Version, c.meta.P4kSize, c.meta.P4kMod
		m.Ver = copyVers()
		c.meta = m
		c.owner = map[string]string{}
		_ = os.MkdirAll(c.dir, 0o755)
	} else {
		c.dir, c.meta = "", nil
	}
	c.prevDir, c.prevMeta, c.fellBack = "", nil, ""
	c.dirty = false
	return err
}

// dirSize: bytes of the files under dir.
func dirSize(dir string) int64 {
	var n int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if fi, e := d.Info(); e == nil {
				n += fi.Size()
			}
		}
		return nil
	})
	return n
}

/* ---------------- deleting in the background ----------------
   A whole cache is tens of thousands of files: deleting it in place held the cache lock for minutes on a slow disk
   or a fresh Windows (Defender looks at every file), and every request (the boot screen's status among them) waited
   on it. A folder to delete is renamed into gamecache/.trash at once (same disk) and deleted from there by one
   background worker; whatever an earlier session left in the trash goes the same way. */

const trashDir = ".trash"

var trashMu sync.Mutex
var trashBusy bool

// discard: move p into the trash and start the worker. If it can't be moved, it's deleted in place.
func (c *gameCache) discard(p string) error {
	if !within(c.root, p) { // only ever inside the cache folder
		return fmt.Errorf("not discarding %s: outside the game cache", p)
	}
	if _, err := os.Stat(p); err != nil {
		return nil
	}
	t := filepath.Join(c.root, trashDir)
	_ = os.MkdirAll(t, 0o755)
	to := filepath.Join(t, fmt.Sprintf("%s-%d", filepath.Base(p), time.Now().UnixNano()))
	if err := os.Rename(p, to); err != nil {
		return os.RemoveAll(p)
	}
	c.emptyTrash()
	return nil
}

// emptyTrash: delete what's in the trash, in the background (one worker at a time).
func (c *gameCache) emptyTrash() {
	trashMu.Lock()
	if trashBusy {
		trashMu.Unlock()
		return
	}
	trashBusy = true
	trashMu.Unlock()
	c.bg.Add(1)
	go func() {
		defer c.bg.Done()
		t := filepath.Join(c.root, trashDir)
		for {
			es, _ := os.ReadDir(t)
			if len(es) == 0 {
				break
			}
			for _, e := range es {
				_ = os.RemoveAll(filepath.Join(t, e.Name()))
			}
			if es2, _ := os.ReadDir(t); len(es2) >= len(es) { // nothing more can go now (in use): try next session
				break
			}
		}
		trashMu.Lock()
		trashBusy = false
		trashMu.Unlock()
	}()
}

/* ---------------- cache set versions (cacheversions.go) ---------------- */

func copyVers() map[string]int {
	v := make(map[string]int, len(cacheSetVersions))
	for k, n := range cacheSetVersions {
		v[k] = n
	}
	return v
}

// staleSets: the sets built with another version than this app's, and the sets made from them.
func staleSets(have map[string]int) map[string]bool {
	st := map[string]bool{}
	for set, v := range cacheSetVersions {
		if have[set] != v {
			st[set] = true
		}
	}
	for changed := true; changed; {
		changed = false
		for set, from := range cacheSetNeeds {
			for _, f := range from {
				if st[f] && !st[set] {
					st[set], changed = true, true
				}
			}
		}
	}
	return st
}

// dropStaleLocked: forget every entry of a stale set and mark the set not built; the files only they listed become
// orphans (sweepOrphans moves them out). Only the record changes here, so opening stays quick.
func (c *gameCache) dropStaleLocked() {
	if c.meta.Ver == nil { // a new cache
		c.meta.Ver = copyVers()
		return
	}
	st := staleSets(c.meta.Ver)
	if len(st) == 0 {
		return
	}
	var names []string
	for set := range st {
		names = append(names, set)
	}
	sort.Strings(names)
	dropped := 0
	for n := range c.meta.Entries {
		if st[cacheSetOf(n)] {
			delete(c.meta.Entries, n)
			dropped++
		}
	}
	used := map[string]bool{}
	for _, e := range c.meta.Entries {
		for _, f := range e.Files {
			used[f] = true
		}
	}
	for f := range c.meta.Sizes {
		if !used[f] {
			delete(c.meta.Sizes, f)
		}
	}
	for set := range st {
		if c.meta.Built != nil {
			c.meta.Built[set] = false
		}
		c.setWhyLocked(set, &cacheWhy{Kind: "update", N: c.meta.Ver[set], M: cacheSetVersions[set]})
	}
	c.meta.Ver = copyVers()
	c.dirty = true
	log.Printf("game cache: new versions of %s: %d entries to build again", strings.Join(names, ", "), dropped)
}

// cacheSetOf: the cache build set an entry belongs to, from its name alone (setOf needs the outfit index; at open it
// isn't loaded yet, and every plain item/<id>.json.gz is an outfit piece, body or head).
func cacheSetOf(entry string) string {
	if s := setOf(entry); s != "" {
		return s
	}
	n := strings.TrimPrefix(entry, "item/")
	switch {
	case strings.HasPrefix(n, "interior.") || n == "ships.json.gz":
		return "ships"
	case strings.HasPrefix(entry, "item/") && strings.HasSuffix(n, ".json.gz") && !strings.Contains(strings.TrimSuffix(n, ".json.gz"), "."):
		return "outfits"
	}
	return ""
}

// orphanAge: how old an unlisted file must be before sweepOrphans moves it
var orphanAge = 3 * time.Minute

// sweepOrphans: files under dir that no entry lists go to the trash, a batch at a time (the lock is held only per
// batch, so requests go on). A file written in the last few minutes is left alone: the cache may be about to list it.
func (c *gameCache) sweepOrphans(dir string) {
	var files []string
	for _, sub := range []string{"item", "mesh", "tex"} {
		_ = filepath.WalkDir(filepath.Join(dir, sub), func(p string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() && !strings.HasSuffix(p, ".tmp") {
				files = append(files, p)
			}
			return nil
		})
	}
	if len(files) == 0 {
		return
	}
	batch := filepath.Join(c.root, trashDir, fmt.Sprintf("orphans-%d", time.Now().UnixNano()))
	moved := 0
	// the lock is held only to see which files no entry lists, never across the moves: a status call or a 3D view
	// asking the cache waited behind every batch of renames, and after a set was dropped (thousands of orphans) the
	// boot screen's status call took longer than its 8 s and the app opened past the cache screen (KinaImma, 2026-12-06)
	for i := 0; i < len(files); i += 200 {
		c.mu.Lock()
		if c.dir != dir || c.meta == nil {
			c.mu.Unlock()
			break
		}
		var orphans []string
		for _, p := range files[i:min(i+200, len(files))] {
			if rel, err := filepath.Rel(dir, p); err == nil {
				if _, ok := c.meta.Sizes[filepath.ToSlash(rel)]; !ok {
					orphans = append(orphans, p)
				}
			}
		}
		c.mu.Unlock()
		for _, p := range orphans {
			rel, _ := filepath.Rel(dir, p)
			// written again since the check (a build putting it back): its time is new, so it stays
			if st, err := os.Stat(p); err != nil || time.Since(st.ModTime()) < orphanAge {
				continue
			}
			to := filepath.Join(batch, filepath.FromSlash(strings.ReplaceAll(filepath.ToSlash(rel), "/", "__")))
			_ = os.MkdirAll(batch, 0o755)
			if os.Rename(p, to) == nil {
				moved++
			}
		}
	}
	if moved > 0 {
		log.Printf("game cache: %d files no longer used moved out", moved)
		c.emptyTrash()
	}
}

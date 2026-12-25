package main

// The armour pack: On foot for Interlink Portable users who have a cache file but not the game (KinaImma 12-24: add the
// armour "if it's not too much bigger", "1:1 as much as possible"). Ether Link builds it for "Export for Interlink
// Portable": every armour and clothing piece's document (unposed) and each model once, at rest, with its bones and
// skin weights, clustered to a hologram's detail like Portable's ships, plus the pose table (live/outfitpack.go).
// Portable poses a piece from it when the On foot figure or a Fleet figure asks, with the same code Ether Link uses.
//
// Files (one cache entry, named after the pose table):
//   pack/poses.json.gz         the pose table
//   pack/doc/<id>.json.gz      each piece's unposed document (as item/<id>.json.gz in Ether Link)
//   pack/rest/<mesh>.eor.gz    each model at rest (live.EncodeRest), shared by the pieces that use it
// Measured on LIVE 5.0.205: 9,446 pieces, 1,682 models.

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log"
	"sort"
	"strings"
	"sync"
	"time"

	"sccompanion/internal/live"
)

const packPoses = "pack/poses.json.gz"

func packDocName(id string) string    { return "pack/doc/" + id + ".json.gz" }
func packRestName(mesh string) string { return "pack/rest/" + mesh + ".eor.gz" }

// packReady: the cache holds a complete armour pack
func (g *gameFiles) packReady() bool { return g.cache.complete(packPoses) }

// buildOutfitPack builds the pack into the cache (Ether Link, with the game). prog counts pieces.
func (g *gameFiles) buildOutfitPack(prog func(i, n int)) error {
	if g.packReady() {
		return nil
	}
	release := g.hold()
	defer release()
	src, err := g.source()
	if err != nil {
		return err
	}
	if _, err := g.once("item/outfits.json.gz", g.buildOutfitIndex); err != nil {
		return fmt.Errorf("outfit index: %v", err)
	}
	t0 := time.Now()
	ids := outfitKeys()
	files := []string{}
	seen := map[string]bool{}
	for i, id := range ids {
		if prog != nil && i%25 == 0 {
			prog(i, len(ids))
		}
		doc, mesh, r, err := src.OutfitRestOf(id)
		src.Release("outfit." + id)
		if err != nil {
			continue // a piece Ether Link can't build either
		}
		dn := packDocName(id)
		g.cache.put(dn, doc)
		files = append(files, dn)
		if seen[mesh] {
			continue
		}
		seen[mesh] = true
		clusterRest(r)
		rn := packRestName(mesh)
		g.cache.put(rn, live.EncodeRest(r))
		files = append(files, rn)
	}
	// the guns whose stance brings the left hand onto their own grip (launchers, the Vendetta): their grip poses too
	pt := src.OutfitPoseTable(live.OutfitPoseNames(gripGuns(src)))
	j, err := json.Marshal(pt)
	if err != nil {
		return err
	}
	g.cache.put(packPoses, gzBytes(j))
	files = append(files, packPoses)
	g.cache.begin(packPoses, files, nil)
	g.cache.finish(packPoses)
	if prog != nil {
		prog(len(ids), len(ids))
	}
	log.Printf("armour pack: %d pieces, %d models, %d poses in %.0fs", len(ids), len(seen), len(pt.W), time.Since(t0).Seconds())
	if !g.packReady() {
		return fmt.Errorf("the armour pack didn't finish")
	}
	return nil
}

// prepareInterlinkExport builds, before an "Export for Interlink Portable", what Portable's On foot needs without the
// game: the names (gear, stations), the FPS models (guns in hand and on the back) and the armour pack. Without the game
// files here it exports the ships alone, as before.
func (g *gameFiles) prepareInterlinkExport() error {
	step := func(s string, i, n int) {
		g.io.mu.Lock()
		g.io.Step, g.io.Done, g.io.Total = s, int64(i), int64(n)
		g.io.mu.Unlock()
	}
	defer step("", 0, 0)
	if g.cacheKey() == "" {
		return nil
	}
	if _, err := g.source(); err != nil {
		log.Printf("interlink export: no game files (%v): ships only", err)
		return nil
	}
	step("Getting the names ready", 0, 2)
	for i, name := range []string{"gearnames", "places"} {
		if n := "data/" + name + ".json.gz"; !g.cache.complete(n) {
			if _, err := g.buildDataSet(name, n); err != nil {
				log.Printf("interlink export: %s: %v", name, err)
			}
		}
		step("Getting the names ready", i+1, 2)
	}
	if _, err := g.once("item/fps.json.gz", g.buildFpsIndex); err != nil {
		log.Printf("interlink export: FPS index: %v", err)
	}
	var fk []string
	for c := range g.libSel("fps", true) {
		fk = append(fk, c)
	}
	sort.Strings(fk)
	for i, c := range fk {
		step("Getting the guns ready", i, len(fk))
		d := "item/fps." + c + ".json.gz"
		if g.cache.complete(d) {
			continue
		}
		if _, err := g.once(d, func() ([]byte, error) { return g.buildShipMode("fps."+c, true) }); err != nil {
			log.Printf("interlink export: %s: %v", c, err)
		}
	}
	return g.buildOutfitPack(func(i, n int) { step("Getting the armor ready for On foot", i, n) })
}

// gripGuns: the guns whose stance brings the left hand onto their own grip (launchers, the Vendetta: gear names' stance
// "shouldered" or "heavyhip"), whose grip poses the pack carries too
func gripGuns(src *live.Source) []string {
	items, _ := src.GearNames()["items"].(map[string]any)
	var out []string
	for cls, v := range items {
		if e, ok := v.([]string); ok && len(e) > 2 && (e[2] == "shouldered" || e[2] == "heavyhip") {
			out = append(out, cls)
		}
	}
	sort.Strings(out)
	return out
}

// clusterRest brings a model at rest to a hologram's detail the way Portable's ships are (holo_lod.go: one vertex per
// grid cell within each draw group). The kept vertices don't move and keep their weights; the dropped ones are zeroed,
// and the index ranges stay, so the documents' counts and groups still hold.
func clusterRest(r *live.OutfitRest) {
	raw := gunzipBytes(live.RestEM3C(r))
	groups := make([][2]int, 0, len(r.Groups))
	for _, gr := range r.Groups {
		groups = append(groups, [2]int{gr[0], gr[1]})
	}
	if raw == nil || !lodMesh(raw, groups, nil, holoLODCells) {
		return
	}
	le := binary.LittleEndian
	nv, ni := int(le.Uint32(raw[4:])), int(le.Uint32(raw[8:]))
	if nv != len(r.Pos) || ni != len(r.Idx) {
		return
	}
	ix := 36 + nv*10 + nv*4 // EM3C: positions, UVs, colours, then the indices
	used := make([]bool, nv)
	for i := 0; i < ni; i++ {
		var v uint32
		if nv < 65536 {
			v = uint32(le.Uint16(raw[ix+i*2:]))
		} else {
			v = le.Uint32(raw[ix+i*4:])
		}
		if int(v) < nv {
			r.Idx[i] = v
			used[v] = true
		}
	}
	for v := range used {
		if used[v] {
			continue
		}
		r.Pos[v] = [3]float32{}
		if r.BI != nil {
			r.BI[v], r.BW[v] = [8]int{}, [8]uint8{}
		}
	}
	r.UV, r.Col = nil, nil
}

// Interlink Portable's side: pieces posed from the pack

var (
	packMu    sync.Mutex
	packPT    *live.PoseTable
	packPTKey string
)

func (g *gameFiles) packPoseTable() *live.PoseTable {
	key := g.cacheKey()
	packMu.Lock()
	defer packMu.Unlock()
	if packPT != nil && packPTKey == key {
		return packPT
	}
	b, ok := g.cache.read(packPoses)
	if !ok {
		return nil
	}
	pt := &live.PoseTable{}
	if json.Unmarshal(gunzipBytes(b), pt) != nil {
		return nil
	}
	packPT, packPTKey = pt, key
	return pt
}

// fromPack: Portable has the armour pack and no game to build pieces from (or building failed)
func (g *gameFiles) fromPack() bool {
	if !interlinkOnly() || !g.packReady() {
		return false
	}
	g.mu.Lock()
	noGame := g.inst == nil
	g.mu.Unlock()
	return noGame
}

// buildFromPack makes outfit piece id (posed or not) from the pack into the cache, as Ether Link's buildShip would,
// with the mesh slimmed like Portable's others. Returns the document.
func (g *gameFiles) buildFromPack(id string) ([]byte, error) {
	base, _, _ := strings.Cut(id, "@")
	tpl, ok := g.cache.read(packDocName(base))
	if !ok {
		return nil, fmt.Errorf("%s isn't in the armour pack", base)
	}
	var head struct {
		Mesh string `json:"mesh"`
	}
	if json.Unmarshal(gunzipBytes(tpl), &head) != nil || head.Mesh == "" {
		return nil, fmt.Errorf("%s: bad pack document", base)
	}
	rb, ok := g.cache.read(packRestName(head.Mesh))
	if !ok {
		return nil, fmt.Errorf("%s: its model isn't in the armour pack", base)
	}
	r, err := live.DecodeRest(rb)
	if err != nil {
		return nil, err
	}
	pt := g.packPoseTable()
	if pt == nil {
		return nil, fmt.Errorf("no pose table in the armour pack")
	}
	doc, mesh, mb, err := live.PosedFromPack(id, tpl, r, pt)
	if err != nil {
		return nil, err
	}
	dn, mn := "item/"+id+".json.gz", "mesh/"+mesh+".m3d.gz"
	mb = slimMesh(mb)  // already at hologram detail: only the slimming
	packMemPut(mn, mb) // an imported cache without the game is opened read-only: the pieces are kept here meanwhile
	packMemPut(dn, doc)
	if g.cache.writable() {
		g.cache.begin(dn, []string{dn, mn}, nil)
		g.cache.put(dn, doc)
		g.cache.put(mn, mb)
		g.cache.finish(dn)
	}
	return doc, nil
}

// packMem: the pieces posed from the pack this session, newest kept up to packMemCap bytes
const packMemCap = 48 << 20

var packMem = struct {
	sync.Mutex
	m     map[string][]byte
	order []string
	size  int
}{m: map[string][]byte{}}

func packMemPut(name string, b []byte) {
	packMem.Lock()
	defer packMem.Unlock()
	if old, ok := packMem.m[name]; ok {
		packMem.size -= len(old)
	} else {
		packMem.order = append(packMem.order, name)
	}
	packMem.m[name] = b
	packMem.size += len(b)
	for packMem.size > packMemCap && len(packMem.order) > 1 {
		n := packMem.order[0]
		packMem.order = packMem.order[1:]
		packMem.size -= len(packMem.m[n])
		delete(packMem.m, n)
	}
}

func packMemGet(name string) ([]byte, bool) {
	packMem.Lock()
	defer packMem.Unlock()
	b, ok := packMem.m[name]
	return b, ok
}

// Package live builds Ether Link's 3D pack (item/ship.<id>.json, mesh/<id>.m3d, tex/<name>.webp, means.json) for any
// ship straight from Data.p4k, as m3d-proto's pull_ships.py + ship_tree2.py + ship_conv.py + build_ship_pack.py do
// offline. Read-only on the game files.
package live

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"log"
	"math"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sccompanion/internal/anim"
	"strings"
	"sync"

	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
	"sccompanion/internal/p4k"
	"sccompanion/internal/tex"
)

var errNoFile = fmt.Errorf("file not in Data.p4k")

type Source struct {
	foldMu   sync.Mutex
	foldRule map[string]*foldSpec // ships folding by the Body/Deploy rule (nil: doesn't fold), see foldSpec
	A        *p4k.Archive
	DB       *dcb.DB
	L        *mtl.Loader
	Cockpit  map[string][][2]string         // ship -> [port, item] pairs drawn in the cockpit (cockpit_sel.json "per")
	Poses    map[string]map[int][12]float64 // item -> posed node matrices (poses/<item>.json)
	TexCap   int                            // largest texture side served (0: 512, as the shipped app)
	NoKeep   bool                           // don't keep encoded textures in memory (the app caches them on disk)
	intMode  bool                           // attach() collecting the inside items for Interior
	OnRead   func(path string, n int)       // each game file read (the app's cache build log)
	// Specials: the reviewed openings with a button of their own (openings.json, openings.go)
	Specials []Special
	ruleSpec map[string][]Special // specials.go: the rule's, per ship
	NoOpen   bool                 // testing: build ships without their door animations (livecheck LCNOOPEN)
	NoVTOL   bool                 // testing: landing gear without the VTOL joints (GearSummary)

	mu        sync.Mutex
	info      map[string]map[string]any
	portXML   map[string]map[string]string // a ship's vehicle XML item port flags, by port (subgeo.go)
	items     map[string]map[string]any    // conv() results
	meshes    map[string][]byte            // mesh id -> gzipped EM3C
	static    map[string]*ivo.Static
	nodes     map[string]nodeSet
	Means     map[string]float64
	roles     map[string]string // texture name -> role
	docs      map[string][]byte // ship id -> gzipped doc
	texOut    map[string][]byte
	files     map[string]*ShipFiles
	palFiles  map[string]string                 // TintPaletteTree file name -> record name
	cafIdx    map[string]string                 // clip file name -> animation database (gear.go)
	loc       map[string]string                 // global.ini, lower-case keys (ships.go)
	rigs      []rigPart                         // skinned loadout parts met while attaching (fold.go)
	shipPal   any                               // the ship being built's palette (fold.go)
	ptags     map[string][3]string              // paint tag -> name, record, uuid (paints.go)
	rnodes    map[string]map[string][16]float64 // item -> raw mesh nodes (hardpoints.go)
	lnodes    map[string][]libNode              // item -> mesh nodes in order (library.go)
	libGeo    map[string][2]int                 // library mesh key -> vertex / index count
	grids     map[string]gridInfo               // cargo grid class -> inventory (cargo.go)
	ocat      []OutfitEntry                     // the outfit catalog (outfit.go)
	mtlByBase map[string]string                 // .mtl file name -> archive path (outfit.go)
	oref      [2]map[string][3]float64          // male / female body bind joints (outfit.go)
	opose     map[string]map[string]anim.M4     // "<pose>/<m|f>" -> bone name -> posed world (outfit.go, Interlink On foot)
	holds     map[string]string                 // weapon animation database -> stance tag (gearnames.go)
	grips     map[string]*[3]float64            // gun class -> its left-hand grip target in gun space (grip.go)
	oattach   map[string]map[string]any         // mesh key -> attach helper -> world matrix in the built pose (outfit.go)
	orest     map[string]restInfo               // unposed mesh key -> its model file (outfitpack.go)
	openLog   map[string][]string               // ship -> what its openings play (testing, openings.go)
	palLower  map[string]string                 // lower-case palette name -> TintPaletteTree record
}

type nodeSet struct {
	order []string
	m     map[string][16]float64 // lower-case name -> 4x4 row-major
	idx   map[string]int
}

func New(a *p4k.Archive, db *dcb.DB) *Source {
	s := &Source{A: a, DB: db, info: map[string]map[string]any{}, items: map[string]map[string]any{}, meshes: map[string][]byte{}, static: map[string]*ivo.Static{},
		nodes: map[string]nodeSet{}, Means: map[string]float64{}, roles: map[string]string{}, docs: map[string][]byte{}, texOut: map[string][]byte{}, files: map[string]*ShipFiles{}, rnodes: map[string]map[string][16]float64{}, lnodes: map[string][]libNode{}, libGeo: map[string][2]int{}, grids: map[string]gridInfo{}}
	s.L = &mtl.Loader{Read: s.read, Exists: func(p string) bool { _, ok := a.Find("Data/" + strings.TrimPrefix(p, "/")); return ok }, Names: map[string]string{}}
	return s
}

func (s *Source) read(p string) []byte {
	p = strings.TrimPrefix(strings.ReplaceAll(p, "\\", "/"), "/")
	e, ok := s.A.Find("Data/" + p)
	if !ok {
		return nil
	}
	b, err := s.A.Read(e)
	if err != nil {
		return nil
	}
	if s.OnRead != nil {
		s.OnRead(p, len(b))
	}
	return b
}

func m(v any) map[string]any { x, _ := v.(map[string]any); return x }
func str(v any) string       { x, _ := v.(string); return x }

func cls(e map[string]any) string {
	if c := str(e["entityClassName"]); c != "" {
		return c
	}
	n := str(m(e["entityClassReference"])["_name"])
	return n[strings.LastIndex(n, ".")+1:]
}

// Info: what pull_ships.py writes as ship.json for one record (nil when the record doesn't exist).
func (s *Source) Info(rec string) map[string]any {
	if v, ok := s.info[rec]; ok {
		return v
	}
	i, ok := s.DB.ByName["EntityClassDefinition."+rec]
	if !ok {
		s.info[rec] = nil
		return nil
	}
	r := s.DB.Record(i, 9)
	C := map[string]map[string]any{}
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	out := map[string]any{"id": rec, "guid": r["_guid"], "ports": C["SItemPortContainerComponentParams"]["Ports"], "loadout": C["SEntityComponentDefaultLoadoutParams"]["loadout"], "mesh": nil}
	defer func() { s.info[rec] = out }()
	gp := C["SGeometryResourceParams"]
	g := m(m(gp["Geometry"])["Geometry"])
	geo := strings.ReplaceAll(str(m(g["Geometry"])["path"]), "\\", "/")
	if geo == "" {
		return out
	}
	cga := s.read(geo)
	if cga == nil {
		return out
	}
	mtlp := strings.ReplaceAll(ivo.MtlName(cga), "\\", "/")
	if !strings.HasSuffix(strings.ToLower(mtlp), ".mtl") {
		mtlp += ".mtl"
	}
	if !strings.Contains(mtlp, "/") {
		mtlp = path.Dir(geo) + "/" + mtlp
	}
	cands := []string{mtlp, str(m(g["Material"])["path"])}
	subs, _ := m(gp["Geometry"])["SubGeometry"].([]any)
	for _, x := range subs {
		cands = append(cands, str(m(m(m(x)["Geometry"])["Material"])["path"]))
	}
	var mats []map[string]any
	for _, c := range cands {
		if c == "" {
			continue
		}
		if mm := s.L.Load(c); len(mm) > 0 {
			mats, mtlp = mm, c
			break
		}
	}
	if mats == nil {
		mats = []map[string]any{}
	}
	var pal any
	palName := ""
	if p := m(g["Palette"]); p != nil && m(p["RootRecord"]) != nil {
		palName = str(m(p["RootRecord"])["_name"])
		pal = s.palette(palName)
	}
	// no palette of its own, but paint layers that take their colour from one (PaletteTint 1-3 on a white tint): the
	// stock look is the ship's own default palette, named after it: TintPaletteTree.<class>_default (orig_890jump_default,
	// white; tmbl_nova_default; aegs_sabre_raven_default), else the same for the class with its last words dropped
	// (XIAN_Nox_Kue -> xian_nox_default), then without the maker word (ORIG_X1 -> x1_default). Ships and vehicles only. No such palette: none, as 2.4.1 drew them. (The first paint variant used to
	// stand in, which gave the 890 Jump its Blue/Red paint; KinaImma, 2026-12-05.)
	if pal == nil && needsPalette(mats) {
		out["palNeeded"] = true // testing (PaletteSweep): what the old rule, the first paint variant, would have taken
		for _, x := range subs {
			if r := m(m(m(m(x)["Geometry"])["Palette"])["RootRecord"]); r != nil && str(r["_name"]) != "" {
				out["palOld"] = str(r["_name"])
				break
			}
		}
		w := strings.Split(strings.ToLower(rec), "_")
		if C["VehicleComponentParams"] == nil {
			w = nil // only a ship or vehicle itself: its parts take the ship's palette (a Constellation GS turret is not rsi_constellation_default)
		}
		for _, from := range []int{0, 1} { // with the maker word, then without it (ORIG_X1 -> x1_default)
			for n := len(w); n >= 2 && pal == nil; n-- { // at least the maker and model, or the model
				if c, ok := s.paletteNamed(strings.Join(w[from:n], "_") + "_default"); ok {
					palName, pal = c, s.palette(c)
				}
			}
		}
	}
	out["mesh"], out["geo"], out["mtl"], out["materials"], out["palette"], out["wear"] = path.Base(geo), geo, mtlp, mats, pal, g["Wear"]
	// the record's own material override says the part isn't drawn: an invisible stand-in model (thrusters the hull
	// already shows: the Nox, HoverQuad, Gladius and Dragonfly retros, Starfarer manoeuvring thrusters, which borrow a
	// Scythe or other model under fx_transparent_material: the Nox's drew as a big box; KinaImma, 2026-12-06)
	if ov := str(m(g["Material"])["path"]); invisibleMtl(ov, s.L.Load(ov)) {
		out["invisible"] = true
	}
	if sg := readSubGeo(m(gp["Geometry"])); len(sg) > 0 {
		out["subgeo"] = sg // models picked by the port's flags (subgeo.go)
	}
	if palName != "" {
		out["paletteName"] = palName
	}
	return out
}

// paletteNamed: the TintPaletteTree record of that name, whatever its letter case.
func (s *Source) paletteNamed(lower string) (string, bool) {
	if s.palLower == nil {
		s.palLower = map[string]string{}
		for k := range s.DB.ByName {
			if strings.HasPrefix(k, "TintPaletteTree.") {
				s.palLower[strings.ToLower(strings.TrimPrefix(k, "TintPaletteTree."))] = k
			}
		}
	}
	c, ok := s.palLower[lower]
	return c, ok
}

func (s *Source) palette(name string) any {
	i, ok := s.DB.ByName[name]
	if !ok {
		return nil
	}
	d := m(s.DB.Record(i, 4)["root"])
	rgb := func(c any) []any { x := m(c); return []any{x["r"], x["g"], x["b"]} }
	p := map[string]any{"name": d["name"]}
	for _, e := range []string{"entryA", "entryB", "entryC"} {
		x := m(d[e])
		p[e] = map[string]any{"tint": rgb(x["tintColor"]), "spec": rgb(x["specColor"]), "gloss": x["glossiness"]}
	}
	p["glass"] = rgb(d["glassColor"])
	p["decal"] = []any{rgb(d["decalColorR"]), rgb(d["decalColorG"]), rgb(d["decalColorB"])}
	dt := d["decalTexture"]
	if dt == nil {
		dt = ""
	}
	p["decalTexture"] = dt
	// the stencil itself (MeshDecal %STENCIL_MAP with $TintPaletteDecal: maker logos, livery stencils), as a texture the
	// viewer can fetch; each of its channels is painted in one of the three decal colours above
	if n, ok := mtl.TexName(str(dt), s.L.Exists).(string); ok && n != "" {
		k := strings.ToLower(strings.ReplaceAll(str(dt), "\\", "/"))
		s.L.Names[n] = strings.TrimSuffix(k, path.Ext(k))
		p["decalPng"] = n
	}
	return p
}

/* ---------------- one item's mesh (ship_conv.py mode 16) ---------------- */

func (s *Source) conv(rec string) (out map[string]any) {
	if it, ok := s.items[rec]; ok {
		return it
	}
	s.items[rec] = nil
	defer func() {
		// a part our readers can't handle is left out (and logged); the rest of the ship still builds
		if r := recover(); r != nil {
			log.Printf("live: %s skipped: %v", rec, r)
			s.items[rec] = nil
			delete(s.meshes, rec)
			out = nil
		}
	}()
	in := s.Info(rec)
	if in == nil || in["mesh"] == nil {
		return nil
	}
	geo := str(in["geo"])
	cga, cgam := s.read(geo), s.read(geo+"m")
	if cga == nil || cgam == nil {
		return nil
	}
	ms, err := ivo.ReadMesh(cgam)
	if err != nil {
		log.Printf("live: %s skipped: %v", rec, err)
		return nil
	}
	st, err := ivo.BuildStatic(cga, ms, s.Poses[rec])
	if err != nil {
		log.Printf("live: %s skipped: %v", rec, err)
		return nil
	}
	s.meshes[rec] = em3c(st, nil)
	s.static[rec] = st
	groups := make([]any, len(st.Groups))
	for i, g := range st.Groups {
		groups[i] = []any{g[0], g[1], g[2]}
	}
	nodes := make([]any, len(st.Nodes))
	for i, n := range st.Nodes {
		nodes[i] = n
	}
	it := map[string]any{"id": rec, "mesh": rec, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "nodes": nodes,
		"materials": in["materials"], "palette": in["palette"], "wear": orZero(in["wear"])}
	s.items[rec] = it
	return it
}

func orZero(v any) any {
	if v == nil {
		return 0
	}
	return v
}

func half(f float32) uint16 { // float32 -> float16, round to nearest even (numpy astype)
	b := math.Float32bits(f)
	sign := uint16(b>>16) & 0x8000
	exp := int(b>>23&0xFF) - 127 + 15
	man := b & 0x7FFFFF
	switch {
	case int(b>>23&0xFF) == 0xFF:
		if man != 0 {
			return sign | 0x7E00
		}
		return sign | 0x7C00
	case exp >= 31:
		return sign | 0x7C00
	case exp <= 0:
		if exp < -10 {
			return sign
		}
		man |= 0x800000
		shift := uint(14 - exp)
		h := man >> shift
		rem := man & (1<<shift - 1)
		halfway := uint32(1) << (shift - 1)
		if rem > halfway || (rem == halfway && h&1 == 1) {
			h++
		}
		return sign | uint16(h)
	}
	h := uint32(exp)<<10 | man>>13
	rem := man & 0x1FFF
	if rem > 0x1000 || (rem == 0x1000 && h&1 == 1) {
		h++
	}
	return sign | uint16(h)
}

// em3c: build_ship_pack.py's mesh format, gzipped.
func em3c(st *ivo.Static, keep [][2]int) []byte {
	idx := st.Idx
	if keep != nil {
		idx = nil
		for _, k := range keep {
			idx = append(idx, st.Idx[k[0]:k[0]+k[1]]...)
		}
	}
	nv, ni := len(st.Pos), len(idx)
	var buf bytes.Buffer
	buf.WriteString("EM3C")
	w := func(v any) { binary.Write(&buf, binary.LittleEndian, v) }
	w(uint32(nv))
	w(uint32(ni))
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a], hi[a] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	for _, p := range st.Pos {
		for a := 0; a < 3; a++ {
			v := p[a]
			if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
				v = 0
			}
			lo[a], hi[a] = min(lo[a], v), max(hi[a], v)
		}
	}
	w(lo)
	w(hi)
	q := make([]int16, nv*3)
	for i, p := range st.Pos {
		for a := 0; a < 3; a++ {
			v := p[a]
			if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
				v = 0
			}
			span := max(hi[a]-lo[a], 1e-6)
			x := (v-lo[a])/span*65535 - 32768
			q[i*3+a] = int16(math.RoundToEven(float64(x)))
		}
	}
	w(q)
	uv := make([]uint16, nv*2)
	for i, t := range st.UV {
		uv[i*2], uv[i*2+1] = half(t[0]), half(t[1])
	}
	w(uv)
	col := make([]uint8, nv*4)
	for i, c := range st.Col {
		copy(col[i*4:], c[:])
	}
	w(col)
	if nv < 65536 {
		ix := make([]uint16, ni)
		for i, v := range idx {
			ix[i] = uint16(v)
		}
		w(ix)
	} else {
		w(idx)
	}
	return gz(buf.Bytes())
}

func gz(b []byte) []byte {
	var o bytes.Buffer
	z, _ := gzip.NewWriterLevel(&o, gzip.BestSpeed)
	z.Write(b)
	z.Close()
	return bytes.Clone(o.Bytes()) // exact size: the buffer's spare room would stay held as long as the result (meshes add up)
}

/* ---------------- placing parts (ship_tree2.py) ---------------- */

func mat3x4(t [12]float64) [16]float64 {
	return [16]float64{t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8], t[9], t[10], t[11], 0, 0, 0, 1}
}

func mul(a, b [16]float64) [16]float64 {
	var c [16]float64
	for r := 0; r < 4; r++ {
		for k := 0; k < 4; k++ {
			var v float64
			for j := 0; j < 4; j++ {
				v += a[r*4+j] * b[j*4+k]
			}
			c[r*4+k] = v
		}
	}
	return c
}

var ident = [16]float64{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}

func (s *Source) nodeSet(rec string) nodeSet {
	if n, ok := s.nodes[rec]; ok {
		return n
	}
	ns := nodeSet{m: map[string][16]float64{}, idx: map[string]int{}}
	defer func() { s.nodes[rec] = ns }()
	in := s.Info(rec)
	if in == nil || in["geo"] == nil {
		return ns
	}
	cga := s.read(str(in["geo"]))
	if cga == nil {
		return ns
	}
	names, mats, err := ivo.Nodes(cga)
	if err != nil {
		return ns
	}
	pose := s.Poses[rec]
	for k, n := range names {
		if n == "" {
			continue
		}
		T := mats[k]
		if p, ok := pose[k]; ok {
			T = p
		}
		l := strings.ToLower(n)
		if _, ok := ns.m[l]; !ok {
			ns.order = append(ns.order, l)
			ns.m[l] = mat3x4(T)
		}
		if _, ok := ns.idx[l]; !ok {
			ns.idx[l] = k
		}
	}
	return ns
}

var trailingDigits = regexp.MustCompile(`\d+$`)

func (s *Source) find(rec, port string) ([16]float64, string, bool) {
	N := s.nodeSet(rec)
	p := strings.ToLower(port)
	if v, ok := N.m[p]; ok {
		return v, p, true
	}
	stem := trailingDigits.ReplaceAllString(p, "")
	for _, k := range N.order {
		if strings.HasPrefix(k, "hardpoint_") && strings.HasPrefix(k[10:], stem) {
			return N.m[k], k, true
		}
	}
	for _, k := range N.order {
		if stem != "" && strings.Contains(k, stem) {
			return N.m[k], k, true
		}
	}
	return s.helper(rec, port, N)
}

func ang3(a map[string]any) [9]float64 {
	f := func(k string) float64 { v, _ := a[k].(float64); return v * math.Pi / 180 }
	x, y, z := f("x"), f("y"), f("z")
	cx, sx, cy, sy, cz, sz := math.Cos(x), math.Sin(x), math.Cos(y), math.Sin(y), math.Cos(z), math.Sin(z)
	Rz := [9]float64{cz, -sz, 0, sz, cz, 0, 0, 0, 1}
	Ry := [9]float64{cy, 0, sy, 0, 1, 0, -sy, 0, cy}
	Rx := [9]float64{1, 0, 0, 0, cx, -sx, 0, sx, cx}
	m3 := func(a, b [9]float64) [9]float64 {
		var c [9]float64
		for r := 0; r < 3; r++ {
			for k := 0; k < 3; k++ {
				for j := 0; j < 3; j++ {
					c[r*3+k] += a[r*3+j] * b[j*3+k]
				}
			}
		}
		return c
	}
	return m3(m3(Rz, Ry), Rx)
}

func (s *Source) helper(rec, port string, N nodeSet) ([16]float64, string, bool) {
	in := s.Info(rec)
	if in == nil {
		return ident, "", false
	}
	ports, _ := in["ports"].([]any)
	var q map[string]any
	for _, x := range ports {
		if strings.EqualFold(str(m(x)["Name"]), port) {
			q = m(x)
			break
		}
	}
	h := m(m(m(q["AttachmentImplementation"])["Helper"])["Helper"])
	off := m(h["Offset"])
	pos := m(off["Position"])
	R := ang3(m(off["Rotation"]))
	O := ident
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			O[r*4+c] = R[r*3+c]
		}
	}
	any0 := false
	for i, k := range []string{"x", "y", "z"} {
		v, _ := pos[k].(float64)
		O[i*4+3] = v
		if math.Abs(v) > 1e-6 {
			any0 = true
		}
	}
	hn := strings.ToLower(str(h["Name"]))
	if hn != "" {
		if v, ok := N.m[hn]; ok {
			return mul(v, O), hn, true
		}
	}
	if q != nil && any0 {
		return O, "", true
	}
	return ident, "", false
}

var (
	reTop      = regexp.MustCompile(`(?i)gun|weapon|missile|turret|rack|thruster`)
	reSkip     = regexp.MustCompile(`(?i)^(Controller_|RELAY|LFSP|VHCL_SelfDestruct|Default_LandingSystem|Paint_|PersonalStorage|SoftLock|AIModule|Gadget|Door_.*Interior)|Seat|Dashboard|ATCDataManager|DockingTube|_Bed|Bed_|Locker|Screen|Display|Light|Toilet|Shower|Kitchen|Bunk|Bench|Table|Chair|Console|Terminal|MedBed|Fabricator|Hab_|Storage_|Inventory|CargoGrid|Cargo_Grid`)
	reBreach   = regexp.MustCompile(`(?i)^Door_(RN_)?RoomConnector_Breachable`)
	reNested   = regexp.MustCompile(`(?i)ControlPanel|Screen|Display|Projector_HUD|^RELAY|Lighting_OC|Fillerstation|SalvageDisintegration|Template$`)
	reComp     = regexp.MustCompile(`(?i)^(POWR|COOL|SHLD|QDRV|JDRV|QTNK|HTNK|INTK|RADR|ARMR|FUEL|LTRG|Salvage|TRCT|Container)_`)
	reCtrlRack = regexp.MustCompile(`(?i)controller|weapon_rack`)
)

// skip: Python's SKIP list, whose "Door_(RN_)?RoomConnector(?!_Breachable)" lookahead Go's regexp lacks
var reDoorRC = regexp.MustCompile(`(?i)^Door_(RN_)?RoomConnector`)

func skip(c string) bool {
	if reSkip.MatchString(c) {
		return true
	}
	return reDoorRC.MatchString(c) && !reBreach.MatchString(c)
}

// an outside door (ramps, hangar and bay doors, lifts) is part of the ship model even where the rules above would
// leave it to the interior (Door_RN_RoomConnector_Exterior_*: Galaxy, Liberator, Ironclad, Starlancer, Clipper,
// Hammerhead; the Nomad's cargo bed; a reviewed special such as the Constellation Mk5's snub bay door)
var reDoorExt = regexp.MustCompile(`(?i)^Door_(RN_)?RoomConnector_Exterior_|^Door_Ship_Exterior_`)

func (s *Source) skipTop(c string) bool {
	if !skip(c) || reDoorExt.MatchString(c) {
		return false
	}
	for _, sp := range s.Specials {
		if sp.Model == c {
			return false
		}
	}
	return true
}

func (s *Source) attach(ship string, lo map[string]any, parent string, place [16]float64, port, pth string, top bool, anchor any, out *[]map[string]any, cockpit map[[2]string]bool) {
	es, _ := lo["entries"].([]any)
	for _, x := range es {
		e := m(x)
		c, pn := cls(e), str(e["itemPortName"])
		if s.intMode && top { // Interior: only the inside items the ship model skips
			if c == "" || cockpit[[2]string{pn, c}] || reTop.MatchString(pn) || !s.skipTop(c) || !reInsideItem.MatchString(c) {
				continue
			}
		} else if top && cockpit[[2]string{pn, c}] {
		} else if c == "" || (top && !reTop.MatchString(pn) && (s.skipTop(c) || reComp.MatchString(c))) || reCtrlRack.MatchString(c) || reNested.MatchString(c) {
			continue
		}
		if s.Info(c) == nil {
			continue
		}
		cv := s.variant(c, parent, pn) // the model this port's flags pick (subgeo.go)
		A, hit, ok := s.find(parent, pn)
		if !ok {
			continue
		}
		anc := anchor
		if top {
			if k, ok := s.nodeSet(ship).idx[hit]; ok && hit != "" {
				anc = k
			} else {
				anc = nil
			}
		}
		W := mul(place, A)
		P := port
		if P == "" {
			P = pn
		}
		np := pn
		if pth != "" {
			np = pth + "/" + pn
		}
		if s.Info(cv)["invisible"] == true {
			// not drawn; what it carries still is
		} else if it := s.conv(cv); it != nil {
			x := map[string]any{}
			for k, v := range it {
				x[k] = v
			}
			pl := make([]any, 16)
			for col := 0; col < 4; col++ {
				for row := 0; row < 4; row++ {
					pl[col*4+row] = W[row*4+col]
				}
			}
			x["id"], x["item"], x["port"], x["path"], x["place"], x["rec"] = P+"/"+np, c, P, np, pl, cv
			if anc != nil {
				x["anchor"] = anc
			}
			*out = append(*out, x)
		} else if strings.HasSuffix(strings.ToLower(str(s.Info(cv)["geo"])), ".cdf") {
			s.rigs = append(s.rigs, rigPart{item: c, cdf: str(s.Info(cv)["geo"]), port: P, path: np, place: W, anchor: anc}) // skinned (anim.go)
		}
		s.attach(ship, m(e["loadout"]), cv, W, P, np, false, anc, out, cockpit)
		s.attach(ship, m(s.Info(c)["loadout"]), cv, W, P, np, false, anc, out, cockpit)
	}
}

var keep = []string{"id", "mesh", "nv", "ni", "groups", "materials", "palette", "wear", "place", "port", "path", "item", "hardpoints", "nodes", "anchor", "gear", "open", "skin", "anim", "skinned", "access", "src", "bb"}

func slim(x map[string]any) map[string]any {
	o := map[string]any{}
	for _, k := range keep {
		if v, ok := x[k]; ok {
			o[k] = v
		}
	}
	return o
}

// Ship builds (once) and returns the gzipped item/ship.<id>.json.gz document.
func (s *Source) Ship(id string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if d, ok := s.docs[id]; ok {
		return d, nil
	}
	if _, ok := s.foldSpec(id); ok {
		s.livePose(id) // the deployed (or flight) pose, from the game's own animation
	}
	ship := s.conv(id)
	if ship == nil {
		return nil, fmt.Errorf("no geometry for %s", id)
	}
	cp := map[[2]string]bool{}
	for _, p := range s.cockpit(id) {
		cp[p] = true
	}
	var parts []map[string]any
	s.rigs = nil
	s.attach(id, m(s.Info(id)["loadout"]), id, ident, "", "", true, nil, &parts, cp)
	if !s.intMode {
		s.subParts(id, ship, &parts) // wheels and suspension from the vehicle XML
	}
	ship = s.strip(id, ship)
	s.hardpoints(id, ship)
	s.foldAnim(id, ship, &parts)
	s.gear(id, ship, &parts)
	s.staticRigs(id, ship, &parts)
	if !s.intMode && !s.NoOpen {
		s.openings(id, ship, parts) // doors, ramps and lifts: Open all and the specials
	}
	doc := map[string]any{"ship": slim(ship)}
	pl := make([]any, len(parts))
	for i, x := range parts {
		if x["palette"] == nil && ship["palette"] != nil {
			x["palette"] = ship["palette"]
		}
		pl[i] = slim(x)
	}
	doc["parts"] = pl
	all := append([]map[string]any{ship}, parts...)
	texs := s.roleTextures(all)
	// the layer brightness this ship needs travels with it (Ether Link 3: the viewer may have loaded
	// means.json before this ship was built)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	doc["means"] = mn
	j, _ := json.Marshal(doc)
	d := gz(j)
	s.docs[id] = d
	meshes := map[string]bool{}
	for _, x := range all {
		if k := str(x["mesh"]); k != "" {
			if _, ok := s.meshes[k]; ok {
				meshes[k] = true
			}
		}
	}
	f := &ShipFiles{Doc: d, Means: mn}
	for k := range meshes {
		f.Meshes = append(f.Meshes, k)
	}
	f.Textures = texs
	s.files[id] = f
	for _, x := range all { // geometry is only needed for the hull's strip, done above
		delete(s.static, str(x["mesh"]))
	}
	return d, nil
}

// ShipFiles lists what one ship's viewer will ask for: its document, the meshes of the hull and
// every part, and the textures by name (tex/<name without .png>.webp).
type ShipFiles struct {
	Doc      []byte
	Meshes   []string
	Textures []string // "<name>.png", as roles holds them
	Means    map[string]float64
}

// Release forgets a ship's (id) or its interior's ("interior."+id) built data (its meshes, geometry and document) once the app has it on disk, so memory
// stays flat while many ships are built; Files rebuilds it if asked again.
func (s *Source) Release(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.files[id]
	delete(s.files, id)
	delete(s.docs, id)
	delete(s.static, id)
	if f == nil {
		return
	}
	for _, k := range f.Meshes {
		delete(s.meshes, k)
		delete(s.items, k)
		delete(s.static, k)
	}
}

// Files builds the ship (once) and returns its file list.
func (s *Source) Files(id string) (*ShipFiles, error) {
	if _, err := s.Ship(id); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.files[id], nil
}

/* ---------------- textures by role (build_ship_pack.py) ---------------- */

func (s *Source) put(name, role string) {
	if name == "" {
		return
	}
	pri := map[string]int{"decal": 4, "col": 3, "nrm": 3, "blend": 3, "stencil": 3, "g_hal": 1, "g_wear": 1, "g_gloss": 1}
	if r, ok := s.roles[name]; !ok || pri[role] > pri[r] {
		s.roles[name] = role
	}
}

func (s *Source) glossExists(name string) bool {
	src, ok := s.L.Names[name]
	if !ok {
		return false
	}
	_, ok = s.A.Find("Data/" + src + ".dds.a")
	return ok
}

func (s *Source) roleTextures(items []map[string]any) []string {
	seen := map[string]bool{}
	var names []string
	put := func(name, role string) {
		s.put(name, role)
		if name != "" && !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	for _, x := range items {
		put(str(m(x["palette"])["decalPng"]), "stencil")
		mats, _ := x["materials"].([]map[string]any)
		for _, mt := range mats {
			T := m(mt["textures"])
			png := func(k string) string { return str(m(T[k])["png"]) }
			for _, kr := range [][2]string{{"TexSlot1", "col"}, {"TexSlot5", "col"}, {"TexSlot2", "nrm"}, {"TexSlot3", "nrm"}, {"TexSlot9", "decal"}, {"TexSlot10", "col"}, {"TexSlot12", "blend"}, {"TexSlot11", "g_wear"}, {"TexSlot13", "g_hal"}} {
				put(png(kr[0]), kr[1])
			}
			if t3 := png("TexSlot3"); strings.HasSuffix(t3, "_ddna.png") && s.glossExists(t3) {
				put(strings.TrimSuffix(t3, ".png")+"_gloss.png", "g_gloss")
			}
			ls, _ := mt["layers"].([]any)
			for _, l := range ls {
				L := m(l)
				put(str(L["diff"]), "col")
				put(str(L["ddna"]), "nrm")
				if d := str(L["ddna"]); strings.Contains(d, "_ddna") && s.glossExists(d) {
					put(strings.TrimSuffix(d, ".png")+"_gloss.png", "g_gloss")
				}
				if d := str(L["diff"]); d != "" {
					if _, ok := s.Means[d]; !ok {
						if v, ok := s.mean(d); ok {
							s.Means[d] = v
						}
					}
				}
			}
		}
	}
	return names
}

// mean: layer brightness as the offline tools compute it: mean of (rgb/255)^2.2 over a 128 px version.
func (s *Source) mean(name string) (float64, bool) {
	src, ok := s.L.Names[name]
	if !ok {
		return 0, false
	}
	img, _, err := tex.Load(s.A, "Data/"+src+".dds", false, 128)
	if err != nil {
		return 0, false
	}
	var sum float64
	n := 0
	for i := 0; i < len(img.Pix); i += 4 {
		for c := 0; c < 3; c++ {
			sum += math.Pow(float64(img.Pix[i+c])/255, 2.2)
		}
		n += 3
	}
	return sum / float64(n), n > 0
}

// MeansJSON: the means.json document (gzipped).
func (s *Source) MeansJSON() []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	j, _ := json.Marshal(s.Means)
	return gz(j)
}

func (s *Source) Mesh(id string) ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.meshes[id]
	return b, ok
}

// Texture: tex/<name>.webp, decoded from the game's texture and encoded as PNG (the browser reads it by its bytes).
func (s *Source) Texture(webp string) ([]byte, error) {
	name := strings.TrimSuffix(webp, ".webp") + ".png"
	s.mu.Lock()
	if b, ok := s.texOut[name]; ok {
		s.mu.Unlock()
		return b, nil
	}
	role := s.roles[name]
	key := name
	// "<ddna>_gloss": the gloss held in a normal map's alpha; but some textures are a real "_gloss" file of their own
	// (ARGO trims_1_structural_gloss.dds), which wins
	_, real := s.L.Names[name]
	gloss := strings.HasSuffix(name, "_gloss.png") && !real
	if gloss {
		key = strings.TrimSuffix(name, "_gloss.png") + ".png"
	}
	src, ok := s.L.Names[key]
	s.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("unknown texture %s", name)
	}
	cap := s.TexCap // the app's textures are capped at 512 px (its look and its memory budget)
	if cap <= 0 {
		cap = 512
	}
	// gloss: the game's own smaller mips have their gloss lowered for normal variance (specular anti-aliasing), so the
	// shipped pack (and the look) comes from the full-size level, scaled down
	want := cap
	if gloss {
		want = 1 << 20
	}
	// (12-26) a character's %DECALS sheet is one painting laid over the whole piece in its own UV layout (the BUL-H4
	// Stronghold's dragon and tiger, 2048 px): at 512 it turned to mush, so it keeps up to 2048
	if role == "decal" && strings.Contains(strings.ToLower(src), "characters/") {
		want = max(cap, 2048)
	}
	img, hd, err := tex.Load(s.A, "Data/"+src+".dds", gloss, want)
	if err != nil {
		return nil, err
	}
	for gloss && max(img.Rect.Dx(), img.Rect.Dy()) > cap {
		img = halve(img)
	}
	var out image.Image = img
	k := strings.ToLower(src)
	switch {
	case strings.HasPrefix(role, "g_"):
		ch := 0
		if role == "g_hal" {
			ch = 1
		}
		g := image.NewGray(img.Rect)
		for i := range g.Pix {
			g.Pix[i] = img.Pix[i*4+ch]
		}
		out = g
	case strings.Contains(k, "_ddn") || strings.Contains(k, "_dnna"):
		// BC5 keeps X/Y only: rebuild Z (as pull.py)
		var sum, sum2 float64
		n := float64(len(img.Pix) / 4)
		for i := 0; i < len(img.Pix); i += 4 {
			v := float64(img.Pix[i+2])
			sum += v
			sum2 += v * v
		}
		if math.Sqrt(math.Max(0, sum2/n-(sum/n)*(sum/n))) < 1 {
			for i := 0; i < len(img.Pix); i += 4 {
				x, y := float64(img.Pix[i])/127.5-1, float64(img.Pix[i+1])/127.5-1
				img.Pix[i+2] = uint8(math.Max(0, math.Min(255, (math.Sqrt(math.Max(0, math.Min(1, 1-x*x-y*y)))*0.5+0.5)*255)))
			}
		}
		for i := 3; i < len(img.Pix); i += 4 {
			img.Pix[i] = 255
		}
	case role == "stencil":
		// a palette decal stencil: R, G and B each pick one decal colour. A one-channel file (R8, BC4) reads as red
		// only in the game; the decoder spreads it to grey, so put it back
		one := strings.Contains(hd.FmtName, "DXGI 61") || strings.Contains(hd.FmtName, "DXGI 80") || strings.Contains(hd.FmtName, "BC4") || strings.Contains(hd.FmtName, "ATI1")
		for i := 0; i < len(img.Pix); i += 4 {
			if one {
				img.Pix[i+1], img.Pix[i+2] = 0, 0
			}
			img.Pix[i+3] = 255
		}
	case role == "col" || role == "decal":
		minA := uint8(255)
		for i := 3; i < len(img.Pix); i += 4 {
			minA = min(minA, img.Pix[i])
		}
		if minA >= 250 {
			for i := 3; i < len(img.Pix); i += 4 {
				img.Pix[i] = 255
			}
		} else {
			// cut-out/decal textures keep colour under fully transparent texels (often white); the GPU's mipmaps would
			// bleed it into the visible shapes (white decals at a distance). The shipped pack lost it to a premultiplied
			// resize, so clear it the same way.
			for i := 0; i < len(img.Pix); i += 4 {
				if img.Pix[i+3] < 4 {
					img.Pix[i], img.Pix[i+1], img.Pix[i+2] = 0, 0, 0
				}
			}
		}
	default:
		for i := 3; i < len(img.Pix); i += 4 {
			img.Pix[i] = 255
		}
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(&buf, out); err != nil {
		return nil, err
	}
	if !s.NoKeep {
		s.mu.Lock()
		s.texOut[name] = buf.Bytes()
		s.mu.Unlock()
	}
	return buf.Bytes(), nil
}

// Dump writes everything the viewer asks for about one ship into dir (item/, mesh/, tex/, means.json.gz).
func (s *Source) Dump(id, dir string) (int, error) {
	doc, err := s.Ship(id)
	if err != nil {
		return 0, err
	}
	n := 0
	w := func(rel string, b []byte) {
		p := filepath.Join(dir, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(p), 0o755)
		if os.WriteFile(p, b, 0o644) == nil {
			n++
		}
	}
	w("item/ship."+id+".json.gz", doc)
	s.mu.Lock()
	ids := []string{}
	for k := range s.meshes {
		ids = append(ids, k)
	}
	names := []string{}
	for k := range s.roles {
		names = append(names, k)
	}
	s.mu.Unlock()
	for _, k := range ids {
		b, _ := s.Mesh(k)
		w("mesh/"+k+".m3d.gz", b)
	}
	for _, k := range names {
		if b, err := s.Texture(strings.TrimSuffix(k, ".png") + ".webp"); err == nil {
			w("tex/"+strings.TrimSuffix(k, ".png")+".webp", b)
		}
	}
	w("means.json.gz", s.MeansJSON())
	return n, nil
}

// strip_pack.py: the hull loses the hidden damage-state geometry (materials named *damage*/internal*, shown by the game
// only once panels are shot off). Groups and their node list stay aligned; vertices stay (the pack's codec drops unused ones).
var (
	reHidden  = regexp.MustCompile(`(?i)(^|_)(damage|damaged?_?internals?|internals?)(_|$)|^damage|_damage_|internal`)
	reVisible = regexp.MustCompile(`(?i)damaged$|light|glass|screen|emiss|decal`)
)

func (s *Source) strip(id string, ship map[string]any) map[string]any {
	st := s.static[id]
	if st == nil {
		return ship
	}
	mats, _ := ship["materials"].([]map[string]any)
	N, _ := ship["nodes"].([]any)
	var keep [][2]int
	var groups, nodes []any
	at := 0
	for gi, g := range st.Groups {
		first, n, mi := g[0], g[1], g[2]
		nm := ""
		if mi < len(mats) {
			nm = str(mats[mi]["name"])
		}
		if nm != "" && reHidden.MatchString(nm) && !reVisible.MatchString(nm) {
			continue
		}
		keep = append(keep, [2]int{first, n})
		groups = append(groups, []any{at, n, mi})
		at += n
		if gi < len(N) {
			nodes = append(nodes, N[gi])
		}
	}
	x := map[string]any{}
	for k, v := range ship {
		x[k] = v
	}
	x["groups"], x["ni"] = groups, at
	if len(N) > 0 {
		x["nodes"] = nodes
	}
	s.meshes[id] = em3c(st, keep)
	return x
}

// halve: 2x2 box filter
func halve(a *image.NRGBA) *image.NRGBA {
	w, h := max(a.Rect.Dx()/2, 1), max(a.Rect.Dy()/2, 1)
	b := image.NewNRGBA(image.Rect(0, 0, w, h))
	W := a.Rect.Dx()
	for y := 0; y < h; y++ {
		y0, y1 := min(2*y, a.Rect.Dy()-1), min(2*y+1, a.Rect.Dy()-1)
		for x := 0; x < w; x++ {
			x0, x1 := min(2*x, W-1), min(2*x+1, W-1)
			for c := 0; c < 4; c++ {
				v := int(a.Pix[(y0*W+x0)*4+c]) + int(a.Pix[(y0*W+x1)*4+c]) + int(a.Pix[(y1*W+x0)*4+c]) + int(a.Pix[(y1*W+x1)*4+c])
				b.Pix[(y*w+x)*4+c] = uint8((v + 2) / 4)
			}
		}
	}
	return b
}

// needsPalette: most painted layers take their colour from the palette over a white tint (nothing to show without one).
func needsPalette(mats []map[string]any) bool {
	n, white := 0, 0
	for _, mt := range mats {
		var ls []map[string]any
		switch v := mt["layers"].(type) {
		case []map[string]any:
			ls = v
		case []any:
			for _, x := range v {
				if l, ok := x.(map[string]any); ok {
					ls = append(ls, l)
				}
			}
		}
		for _, l := range ls {
			if pt := str(l["PaletteTint"]); pt != "" && pt != "0" {
				n++
				if t := strings.ReplaceAll(str(l["TintColor"]), " ", ""); t == "" || t == "1,1,1" {
					white++
				}
			}
		}
	}
	return n > 0 && white*2 > n
}

package live

// Ship interiors (Ether Link 3): the rooms, fittings and props a ship's object containers place inside the hull.
//
// VehicleComponentParams.objectContainers lists the ship's .socpak files (zip archives inside Data.p4k) with an
// offset each. Every .soc inside is a CrCh chunk file:
//   - IncludedObjects (chunk 0x10): the static geometry: a table of .cgf paths (256-byte strings), material and tint
//     palette paths, then placed objects (type 1: .cgf index + a 3x4 f64 row-major matrix).
//   - CryXmlB (chunk 0x4): entities (seats, screens, doors, lockers…): inline geometry or an entity class (DataCore).
// Format notes from StarBreaker (MIT): crates/starbreaker-3d/src/included_objects.rs and socpak.rs.

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"log"
	"math"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"

	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
)

type socObject struct {
	geo, mtl, pal string
	rec           string      // entity class record (EntityClassDefinition.<name> without the prefix), when no inline geometry
	T             [16]float64 // row-major 4x4 in the container's space
	kind          string      // "b" brush (IncludedObjects), "e" entity
}

// non-visual entity classes (StarBreaker's list plus lights, which the viewer doesn't draw)
var skipEntity = map[string]bool{}

func init() {
	for _, c := range strings.Fields(`ActionArea AudioAreaAmbience AudioEnvironmentFeedbackPoint AudioTriggerSpot AreaShape CameraSource
		ColorGradient CommentEntity EditorCamera EnvironmentLight FlographEntity FogVolume GravityArea GravityBox GreenZone Hazard Hint
		Ladder LandingArea LedgeObject LocationManager MusicArea NavigationArea ParticleEffect ParticleField PlanetAreaEntity
		ProceduralPointOfInterestProxy Room RoomConnector SafeTeleportPoint SCShop SequenceObjectItem ShadowRegionEntity
		SurfaceRaindropsTarget TagPoint TransitDestination TransitGateway TransitManager TransitNavSpline VibrationAudioPoint
		VehicleAudioPoint Light LightBox LightGroup LightGroupPoweredItem`) {
		skipEntity[c] = true
	}
}

func f64(b []byte, o int) float64 { return math.Float64frombits(binary.LittleEndian.Uint64(b[o:])) }

// parseSoc returns the placed objects of one .soc.
func parseSoc(b []byte) ([]socObject, error) {
	if len(b) < 16 || string(b[:4]) != "CrCh" {
		return nil, fmt.Errorf("soc: not a CrCh file")
	}
	n, tab := int(binary.LittleEndian.Uint32(b[8:])), int(binary.LittleEndian.Uint32(b[12:]))
	var out []socObject
	for k := 0; k < n; k++ {
		e := tab + k*16
		if e+16 > len(b) {
			break
		}
		typ := binary.LittleEndian.Uint16(b[e:])
		size, off := int(binary.LittleEndian.Uint32(b[e+8:])), int(binary.LittleEndian.Uint32(b[e+12:]))
		if off < 0 || off+size > len(b) {
			continue
		}
		c := b[off : off+size]
		switch typ {
		case 0x10:
			out = append(out, includedObjects(c)...)
		case 0x4:
			if x, err := mtl.Parse(c); err == nil {
				out = append(out, socEntities(x)...)
			}
		}
	}
	return out, nil
}

func cstr(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return string(b)
}

func includedObjects(c []byte) (out []socObject) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("live: IncludedObjects: %v", r)
		}
	}()
	off := 4
	u32 := func() int { v := int(binary.LittleEndian.Uint32(c[off:])); off += 4; return v }
	str := func() string { s := cstr(c[off : off+256]); off += 256; return s }
	ng := u32()
	geos := make([]string, ng)
	for i := range geos {
		geos[i] = str()
	}
	nm, np := int(binary.LittleEndian.Uint16(c[off:])), int(binary.LittleEndian.Uint16(c[off+2:]))
	off += 4
	mtls := make([]string, nm)
	for i := range mtls {
		mtls[i] = str()
	}
	pals := make([]string, np)
	for i := range pals {
		pals[i] = str()
	}
	off += 28
	nb := u32()
	end := min(off+nb, len(c))
	first := func(a []string) string {
		if len(a) > 0 {
			return a[0]
		}
		return ""
	}
	for off+4 <= end {
		switch binary.LittleEndian.Uint32(c[off:]) {
		case 1:
			if off+168 > len(c) {
				return
			}
			id := int(binary.LittleEndian.Uint16(c[off+60:]))
			var T [16]float64
			for r := 0; r < 3; r++ {
				for col := 0; col < 4; col++ {
					T[r*4+col] = f64(c, off+64+(r*4+col)*8)
				}
			}
			T[15] = 1
			size := 168
			if binary.LittleEndian.Uint64(c[off+160:]) == 0 {
				size += 16
			}
			if id < len(geos) && geos[id] != "" {
				out = append(out, socObject{geo: geos[id], mtl: first(mtls), pal: first(pals), T: T, kind: "b"})
			}
			off += size
			for off+4 <= end && binary.LittleEndian.Uint32(c[off:]) == 0 {
				off += 4
			}
		case 7:
			off += 152
		case 0x10:
			off += 136
		default:
			off += 4
		}
	}
	return out
}

func csv(s string, def ...float64) []float64 {
	out := append([]float64(nil), def...)
	for i, p := range strings.Split(s, ",") {
		if v, err := strconv.ParseFloat(strings.TrimSpace(p), 64); err == nil && i < len(out) {
			out[i] = v
		}
	}
	return out
}

// quatT: row-major 4x4 from position, quaternion (w,x,y,z) and scale
func quatT(p, q, sc []float64) [16]float64 {
	w, x, y, z := q[0], q[1], q[2], q[3]
	R := [9]float64{
		1 - 2*(y*y+z*z), 2 * (x*y - z*w), 2 * (x*z + y*w),
		2 * (x*y + z*w), 1 - 2*(x*x+z*z), 2 * (y*z - x*w),
		2 * (x*z - y*w), 2 * (y*z + x*w), 1 - 2*(x*x+y*y),
	}
	var T [16]float64
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			T[r*4+c] = R[r*3+c] * sc[c]
		}
		T[r*4+3] = p[r]
	}
	T[15] = 1
	return T
}

func socEntities(x *mtl.El) []socObject {
	var out []socObject
	for _, e := range x.Descend("Entity") {
		cls := e.S("EntityClass")
		if skipEntity[cls] || strings.HasPrefix(cls, "Door_Ship_Sensor") || strings.HasPrefix(cls, "ChipSet_Light") {
			continue
		}
		T := quatT(csv(e.S("Pos"), 0, 0, 0), csv(e.S("Rotate"), 1, 0, 0, 0), csv(e.S("Scale"), 1, 1, 1))
		o := socObject{mtl: e.S("Material"), T: T, kind: "e"}
		for _, g := range e.Path("PropertiesDataCore", "EntityGeometryResource", "Geometry", "Geometry", "Geometry") {
			if p := g.S("path"); p != "" {
				o.geo = p
				break
			}
		}
		if o.geo == "" {
			o.rec = e.S("EntityClassGUID")
			if o.rec == "" {
				continue
			}
		}
		out = append(out, o)
	}
	return out
}

// ang3 container offset: CryEngine Ang3 in degrees, Z*Y*X; row-major 4x4
func ang3T(pos, deg []float64) [16]float64 {
	px, py, pz := deg[0]*math.Pi/180, deg[1]*math.Pi/180, deg[2]*math.Pi/180
	sx, cx := math.Sincos(px)
	sy, cy := math.Sincos(py)
	sz, cz := math.Sincos(pz)
	// StarBreaker's column-major columns, transposed into rows
	cols := [3][3]float64{{cy * cz, cy * sz, -sy}, {sx*sy*cz - cx*sz, sx*sy*sz + cx*cz, sx * cy}, {cx*sy*cz + sx*sz, cx*sy*sz - sx*cz, cx * cy}}
	var T [16]float64
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			T[r*4+c] = cols[c][r]
		}
		T[r*4+3] = pos[r]
	}
	T[15] = 1
	return T
}

var reSafe = regexp.MustCompile(`[^A-Za-z0-9_\-.]+`)

// convPath builds one interior mesh from a geometry path (cached by path + material + palette).
func (s *Source) convPath(geo, mtlp, pal string) map[string]any {
	return s.convPathLOD(geo, "", mtlp, pal)
}

// convPathLOD: as convPath, with the mesh read from one of the geometry's lighter detail levels (lod: "<geo>_lod3.cgf",
// "" for the full one); the material still comes from the full geometry (station models: station.go)
func (s *Source) convPathLOD(geo, lod, mtlp, pal string) map[string]any {
	geo = strings.TrimPrefix(strings.TrimPrefix(strings.ReplaceAll(geo, "\\", "/"), "Data/"), "data/")
	key := geo + "|" + mtlp + "|" + pal
	if lod != "" {
		key += "|" + lod
	}
	base := strings.TrimSuffix(path.Base(geo), path.Ext(geo))
	id := "int." + reSafe.ReplaceAllString(base, "_") + "." + strconv.FormatUint(uint64(crc32.ChecksumIEEE([]byte(strings.ToLower(key)))), 16)
	if it, ok := s.items[id]; ok {
		return it
	}
	s.items[id] = nil
	cga := s.read(geo)
	mgeo := geo
	if lod != "" {
		mgeo = lod
	}
	mcga, cgam := s.read(mgeo), s.read(mgeo+"m")
	if cga == nil || mcga == nil || cgam == nil {
		return nil
	}
	var it map[string]any
	func() {
		defer func() {
			if r := recover(); r != nil {
				log.Printf("live: interior %s skipped: %v", geo, r)
				it = nil
			}
		}()
		ms, err := ivo.ReadMesh(cgam)
		if err != nil {
			return
		}
		st, err := ivo.BuildStatic(mcga, ms, nil)
		if err != nil && lod != "" {
			st, err = ivo.BuildStatic(cga, ms, nil) // a detail level's own .cgf can be a stub: the full one's nodes
		}
		if err != nil {
			if lod != "" && os.Getenv("SCC_STDEBUG") != "" {
				log.Printf("live: %s: %v", lod, err)
			}
			return
		}
		// the geometry's own material first (as ship parts), else the container's
		mp := strings.ReplaceAll(ivo.MtlName(cga), "\\", "/")
		if mp != "" && !strings.HasSuffix(strings.ToLower(mp), ".mtl") {
			mp += ".mtl"
		}
		if mp != "" && !strings.Contains(mp, "/") {
			mp = path.Dir(geo) + "/" + mp
		}
		var mats []map[string]any
		for _, c := range []string{mp, mtlp} {
			if c == "" {
				continue
			}
			if mm := s.L.Load(c); len(mm) > 0 {
				mats = mm
				break
			}
		}
		if mats == nil {
			mats = []map[string]any{}
		}
		s.meshes[id] = em3c(st, nil)
		groups := make([]any, len(st.Groups))
		for i, g := range st.Groups {
			groups[i] = []any{g[0], g[1], g[2]}
		}
		nodes := make([]any, len(st.Nodes))
		for i, n := range st.Nodes {
			nodes[i] = n
		}
		it = map[string]any{"id": id, "mesh": id, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "nodes": nodes,
			"materials": mats, "palette": s.paletteByFile(pal), "wear": 0,
			"bb": []float64{float64(st.BMin[0]), float64(st.BMin[1]), float64(st.BMin[2]), float64(st.BMax[0]), float64(st.BMax[1]), float64(st.BMax[2])}}
	}()
	s.items[id] = it
	return it
}

// paletteByFile: a TintPaletteTree record named by its file (libs/foundry/records/…/x.xml)
func (s *Source) paletteByFile(f string) any {
	if f == "" {
		return nil
	}
	if s.palFiles == nil {
		s.palFiles = map[string]string{}
		for i := range s.DB.Records {
			if s.DB.SName[s.DB.Records[i].Struct] == "TintPaletteTree" {
				s.palFiles[strings.ToLower(path.Base(s.DB.RecordFile(i)))] = s.DB.RecordName(i)
			}
		}
	}
	if n, ok := s.palFiles[strings.ToLower(path.Base(strings.ReplaceAll(f, "\\", "/")))]; ok {
		return s.palette(n)
	}
	return nil
}

// Interior builds (once) item/interior.<id>.json.gz: {"interior": [pieces]} and its file list (kept under
// "interior.<id>"). Separate from the ship so the hull shows first and interiors stream in after.
func (s *Source) Interior(id string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "interior." + id
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	ps := s.strays(id, s.interior(id))
	if len(ps) == 0 {
		return nil, fmt.Errorf("no interior for %s", id)
	}
	// each distinct piece once ("items"), then where it goes ("interior": item id + place): an Idris places 1,594
	// pieces 11,244 times, and copying the materials into every placement made a 118 MB document
	// and each material list once ("mats"; 41 lists made 142 of the Idris' 146 MB)
	items := map[string]any{}
	var mats []any
	matIdx := map[string]int{}
	pl := make([]any, len(ps))
	for i, x := range ps {
		id := str(x["id"])
		if _, ok := items[id]; !ok {
			it := slim(x)
			delete(it, "place")
			delete(it, "src")
			if ml, ok := it["materials"]; ok {
				k, _ := json.Marshal(ml)
				n, seen := matIdx[string(k)]
				if !seen {
					n = len(mats)
					matIdx[string(k)] = n
					mats = append(mats, ml)
				}
				delete(it, "materials")
				it["mat"] = n
			}
			items[id] = it
		}
		pl[i] = map[string]any{"item": id, "place": x["place"], "src": x["src"]}
	}
	texs := s.roleTextures(ps)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	j, _ := json.Marshal(map[string]any{"mats": mats, "items": items, "interior": pl, "means": mn})
	f := &ShipFiles{Doc: gz(j), Textures: texs, Means: mn}
	seen := map[string]bool{}
	for _, x := range ps {
		if k := str(x["mesh"]); k != "" && !seen[k] {
			if _, ok := s.meshes[k]; ok {
				seen[k] = true
				f.Meshes = append(f.Meshes, k)
			}
		}
	}
	s.files[key] = f
	return f, nil
}

// reHelper: editor helpers some object containers carry (volume boxes, AI and ATC modules); the game never draws them.
var reHelper = regexp.MustCompile(`(?i)box_noproxy|primitive_cube|AIModule`)

// strays drops interior pieces the game never shows: editor helpers, and pieces placed wholly more than 10 m outside
// the hull's box (the audit found a few per ship class: a Carrack panel 76 m ahead, a Javelin bridge floor 690 m away,
// Hammerhead screens 100 m out; render-to-texture props and leftovers parked out of sight).
func (s *Source) strays(id string, ps []map[string]any) []map[string]any {
	hull := s.conv(id)
	var hlo, hhi [3]float64
	ok := false
	if hull != nil {
		hlo, hhi, ok = meshBox(s.meshes[str(hull["mesh"])])
	}
	type bx struct {
		lo, hi [3]float64
		ok     bool
	}
	boxes := map[string]bx{}
	out := ps[:0]
	drop := 0
	for _, x := range ps {
		if reHelper.MatchString(str(x["mesh"])) || reHelper.MatchString(str(x["id"])) {
			drop++
			continue
		}
		if pl, _ := x["place"].([]any); ok && len(pl) == 16 {
			k := str(x["mesh"])
			b, seen := boxes[k]
			if !seen {
				b.lo, b.hi, b.ok = meshBox(s.meshes[k])
				boxes[k] = b
			}
			if lo, hi, ok2 := b.lo, b.hi, b.ok; ok2 {
				var P [16]float64
				for i, v := range pl {
					P[i], _ = v.(float64)
				}
				wlo, whi := placedBox(lo, hi, P)
				gap := 0.0
				for a := 0; a < 3; a++ {
					gap = math.Max(gap, math.Max(hlo[a]-whi[a], wlo[a]-hhi[a]))
				}
				if gap > 10 {
					drop++
					continue
				}
			}
		}
		out = append(out, x)
	}
	if drop > 0 {
		log.Printf("live: %s interior: %d stray pieces left out", id, drop)
	}
	return out
}

// meshBox reads the bounding box from an m3d mesh's header (gzipped or not).
func meshBox(b []byte) (lo, hi [3]float64, ok bool) {
	if len(b) == 0 {
		return
	}
	if zr, err := gzip.NewReader(bytes.NewReader(b)); err == nil {
		b, _ = io.ReadAll(io.LimitReader(zr, 36))
	}
	if len(b) < 36 {
		return
	}
	for a := 0; a < 3; a++ {
		lo[a] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[12+4*a:])))
		hi[a] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[24+4*a:])))
	}
	return lo, hi, true
}

// placedBox: the world box of a local box under a column-major place matrix.
func placedBox(lo, hi [3]float64, P [16]float64) (wlo, whi [3]float64) {
	wlo = [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}
	whi = [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, x := range []float64{lo[0], hi[0]} {
		for _, y := range []float64{lo[1], hi[1]} {
			for _, z := range []float64{lo[2], hi[2]} {
				p := [3]float64{P[0]*x + P[4]*y + P[8]*z + P[12], P[1]*x + P[5]*y + P[9]*z + P[13], P[2]*x + P[6]*y + P[10]*z + P[14]}
				for a := 0; a < 3; a++ {
					wlo[a], whi[a] = math.Min(wlo[a], p[a]), math.Max(whi[a], p[a])
				}
			}
		}
	}
	return
}

// interior returns the ship's interior pieces, each with its place matrix (column-major, as parts).
func (s *Source) interior(id string) []map[string]any {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil
	}
	r := s.DB.Record(i, 5)
	var ocs []any
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		if x := m(c); str(x["_type"]) == "VehicleComponentParams" {
			ocs, _ = x["objectContainers"].([]any)
		}
	}
	var out []map[string]any
	for _, oc := range ocs {
		o := m(oc)
		fn := strings.ReplaceAll(str(o["fileName"]), "\\", "/")
		if fn == "" || strings.Contains(strings.ToLower(fn), "lightgroup") {
			continue
		}
		off := m(o["Offset"])
		P, R := m(off["Position"]), m(off["Rotation"])
		num := func(v any) float64 { f, _ := v.(float64); return f }
		C := ang3T([]float64{num(P["x"]), num(P["y"]), num(P["z"])}, []float64{num(R["x"]), num(R["y"]), num(R["z"])})
		raw := s.read(fn)
		if raw == nil {
			continue
		}
		zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
		if err != nil {
			log.Printf("live: %s: %v", fn, err)
			continue
		}
		for _, zf := range zr.File {
			if !strings.HasSuffix(strings.ToLower(zf.Name), ".soc") {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				continue
			}
			b, _ := io.ReadAll(rc)
			rc.Close()
			objs, err := parseSoc(b)
			if err != nil {
				continue
			}
			for _, ob := range objs {
				var it map[string]any
				if ob.geo != "" {
					it = s.convPath(ob.geo, ob.mtl, ob.pal)
				} else if k, ok := s.DB.ByGUID[strings.ToLower(ob.rec)]; ok {
					it = s.conv(strings.TrimPrefix(s.DB.RecordName(k), "EntityClassDefinition."))
				}
				if it == nil {
					continue
				}
				W := mul(C, ob.T)
				pl := make([]any, 16)
				for col := 0; col < 4; col++ {
					for row := 0; row < 4; row++ {
						pl[col*4+row] = W[row*4+col]
					}
				}
				x := map[string]any{}
				for k, v := range it {
					x[k] = v
				}
				x["place"] = pl
				x["src"] = path.Base(fn) + ":" + ob.kind // which container and how it was placed (checks; the viewer ignores it)
				out = append(out, x)
			}
		}
	}
	// the ship's own loadout items that sit inside (seats, dashboards, beds, consoles…): the ship model leaves them
	// out (nothing inside the hull showed in 2.4), the interior shows them
	if lo := m(s.Info(id)["loadout"]); lo != nil {
		cp := map[[2]string]bool{}
		for _, p := range s.cockpit(id) {
			cp[p] = true // already in the ship model
		}
		rigs := s.rigs
		s.intMode = true
		var extra []map[string]any
		s.attach(id, lo, id, ident, "", "", true, nil, &extra, cp)
		s.intMode, s.rigs = false, rigs
		for _, x := range extra {
			x["src"] = "loadout:" + str(x["port"])
			out = append(out, x)
		}
	}
	return out
}

// reInsideItem: loadout items that belong to the interior (a subset of what skip() leaves out of the ship model;
// lights, screens, storage and cargo grids stay out)
var reInsideItem = regexp.MustCompile(`(?i)Seat|Dashboard|_Bed|Bed_|Bunk|Bench|Table|Chair|Console|Terminal|MedBed|Toilet|Shower|Kitchen|Locker|Fabricator`)

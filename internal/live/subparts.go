package live

// Vehicle sub-parts (Ether Link 3): the pieces a vehicle's implementation XML adds from other model files, which the
// hull model and the loadout don't have. Ground vehicles' wheels are these: in GRIN_ROC.xml each wheel is a
// <Part class="SubPartWheel" name="hardpoint_wheel_FL"> with <SubPart filename="…/GRIN_ROC_Wheel_FL.cga"
// geometryname="wheel_front_left">, and its hub, shock and control arm are SuspensionParts the same way. Each node goes
// on the hull's helper of the part's name: the node's own space at the helper (the offsets between a wheel's helpers
// are the offsets between its nodes in the wheel model, so this puts the whole assembly together).

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"path"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
)

// vehicleXML: the vehicle's implementation XML (VehicleComponentParams.vehicleDefinition), or nil.
func (s *Source) vehicleXML(id string) *mtl.El {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil
	}
	rec := s.DB.Record(i, 3)
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c == nil || str(m(c)["_type"]) != "VehicleComponentParams" {
			continue
		}
		dp := strings.ReplaceAll(str(m(c)["vehicleDefinition"]), "\\", "/")
		if dp == "" {
			return nil
		}
		b := s.read(dp)
		if b == nil {
			return nil
		}
		x, err := mtl.Parse(b)
		if err != nil {
			return nil
		}
		return x
	}
	return nil
}

var reSafeKey = regexp.MustCompile(`[^a-z0-9_]+`)

// subParts adds the vehicle XML's sub-part models to parts.
func (s *Source) subParts(id string, ship map[string]any, parts *[]map[string]any) {
	x := s.vehicleXML(id)
	if x == nil {
		if subDebug {
			log.Printf("subparts %s: no vehicle xml", id)
		}
		return
	}
	N := s.nodeSet(id)
	have := map[string]bool{}
	for _, p := range *parts {
		have[strings.ToLower(str(p["port"]))] = true
	}
	type sub struct{ part, file, node string }
	var subs []sub
	for _, p := range x.Descend("Part") {
		sp := p.Child("SubPart")
		if sp == nil || sp.S("filename") == "" || sp.S("geometryname") == "" || p.S("name") == "" {
			continue
		}
		subs = append(subs, sub{p.S("name"), sp.S("filename"), sp.S("geometryname")})
	}
	// tank treads: <Part class="Tread" name="hardpoint_tread_left"><Tread filename="…Tread_Left.cdf">, a skinned loop in
	// its own space, centred on the hull's helper of the part's name (it reaches the sprocket and road wheels from there)
	for _, p := range x.Descend("Part") {
		t := p.Child("Tread")
		if t == nil || t.S("filename") == "" || p.S("name") == "" {
			continue
		}
		A, ok := N.m[strings.ToLower(p.S("name"))]
		if !ok {
			continue
		}
		cdf := strings.TrimPrefix(strings.ReplaceAll(t.S("filename"), "\\", "/"), "Data/")
		st, mats, ok := s.skinBind(cdf)
		if !ok {
			if subDebug {
				log.Printf("subparts %s: tread %s: no geometry", id, cdf)
			}
			continue
		}
		key := "sub_" + reSafeKey.ReplaceAllString(strings.ToLower(strings.TrimSuffix(path.Base(cdf), path.Ext(cdf))), "_")
		if _, done := s.meshes[key]; !done {
			s.meshes[key] = em3c(st, nil)
			s.static[key] = st
		}
		groups := make([]any, len(st.Groups))
		for i, g := range st.Groups {
			groups[i] = []any{g[0], g[1], g[2]}
		}
		*parts = append(*parts, map[string]any{"id": p.S("name") + "/" + key, "item": key, "port": p.S("name"), "path": p.S("name"), "mesh": key,
			"nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "materials": mats, "palette": ship["palette"], "wear": orZero(ship["wear"]),
			"place": colMajor(A)})
	}
	sort.SliceStable(subs, func(a, b int) bool { return subs[a].part < subs[b].part })
	if subDebug {
		log.Printf("subparts %s: %d in the xml (%d parts)", id, len(subs), len(x.Descend("Part")))
	}
	for _, q := range subs {
		A, ok := N.m[strings.ToLower(q.part)]
		if subDebug && !ok {
			log.Printf("subparts %s: no helper %s", id, q.part)
		}
		if !ok || have[strings.ToLower(q.part)] {
			continue // no helper to put it on, or the loadout already fills that port
		}
		file := strings.TrimPrefix(strings.ReplaceAll(q.file, "\\", "/"), "Data/")
		st, W, mats, ok := s.subNode(file, q.node)
		if subDebug && !ok {
			log.Printf("subparts %s: %s %s: no geometry", id, file, q.node)
		}
		if !ok {
			continue
		}
		key := "sub_" + reSafeKey.ReplaceAllString(strings.ToLower(strings.TrimSuffix(path.Base(file), path.Ext(file))+"_"+q.node), "_")
		if _, done := s.meshes[key]; !done {
			s.meshes[key] = em3c(st, nil)
			s.static[key] = st
		}
		groups := make([]any, len(st.Groups))
		for i, g := range st.Groups {
			groups[i] = []any{g[0], g[1], g[2]}
		}
		place := mul(A, inv16(W)) // the node's own space onto the helper
		*parts = append(*parts, map[string]any{"id": q.part + "/" + key, "item": key, "port": q.part, "path": q.part, "mesh": key,
			"nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "materials": mats, "palette": ship["palette"], "wear": orZero(ship["wear"]),
			"place": colMajor(place)})
	}
}

// subNode: one node of a model file, as its own mesh (positions in the model's space), the node's matrix there, and
// the model's materials.
func (s *Source) subNode(file, node string) (*ivo.Static, [16]float64, []map[string]any, bool) {
	cga, cgam := s.read(file), s.read(file+"m")
	if cga == nil || cgam == nil {
		return nil, ident, nil, false
	}
	ms, err := ivo.ReadMesh(cgam)
	if err != nil {
		return nil, ident, nil, false
	}
	full, err := ivo.BuildStatic(cga, ms, nil)
	if err != nil {
		return nil, ident, nil, false
	}
	names, mats, err := ivo.Nodes(cga)
	if err != nil {
		return nil, ident, nil, false
	}
	k := -1
	for i, n := range names {
		if strings.EqualFold(n, node) {
			k = i
			break
		}
	}
	if k < 0 {
		return nil, ident, nil, false
	}
	st := &ivo.Static{}
	remap := map[uint32]uint32{}
	for gi, g := range full.Groups {
		if gi >= len(full.Nodes) || full.Nodes[gi] != k {
			continue
		}
		first := len(st.Idx)
		for _, v := range full.Idx[g[0] : g[0]+g[1]] {
			nv, ok := remap[v]
			if !ok {
				nv = uint32(len(st.Pos))
				remap[v] = nv
				st.Pos = append(st.Pos, full.Pos[v])
				if full.UV != nil {
					st.UV = append(st.UV, full.UV[v])
				}
				if full.Col != nil {
					st.Col = append(st.Col, full.Col[v])
				}
			}
			st.Idx = append(st.Idx, nv)
		}
		st.Groups = append(st.Groups, [3]int{first, g[1], g[2]})
		st.Nodes = append(st.Nodes, 0)
	}
	if len(st.Idx) == 0 {
		return nil, ident, nil, false
	}
	for a := 0; a < 3; a++ {
		st.BMin[a], st.BMax[a] = st.Pos[0][a], st.Pos[0][a]
	}
	for _, p := range st.Pos {
		for a := 0; a < 3; a++ {
			st.BMin[a], st.BMax[a] = min(st.BMin[a], p[a]), max(st.BMax[a], p[a])
		}
	}
	var ml []map[string]any
	if mp := s.findMtl(file, cga); mp != "" {
		ml = s.L.Load(mp)
	}
	return st, mat3x4(mats[k]), ml, true
}

// inv16: the inverse of a rigid 4x4 (row-major): transposed rotation, translation brought back through it.
func inv16(a [16]float64) [16]float64 {
	var o [16]float64
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			o[r*4+c] = a[c*4+r]
		}
	}
	for r := 0; r < 3; r++ {
		o[r*4+3] = -(o[r*4]*a[3] + o[r*4+1]*a[7] + o[r*4+2]*a[11])
	}
	o[15] = 1
	return o
}

// subDebug: log what subParts does (the check tools set it)
var subDebug = false

func SubDebug(on bool) { subDebug = on }

// SubPartsInfo (testing): the vehicle XML's sub-parts: "class part file node helper?" per line.
func (s *Source) SubPartsInfo(id string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	x := s.vehicleXML(id)
	if x == nil {
		return nil
	}
	N := s.nodeSet(id)
	var out []string
	for _, p := range x.Descend("Part") {
		sp := p.Child("SubPart")
		if sp == nil || sp.S("filename") == "" || sp.S("geometryname") == "" {
			continue
		}
		_, ok := N.m[strings.ToLower(p.S("name"))]
		out = append(out, strings.Join([]string{p.S("class"), p.S("name"), sp.S("filename"), sp.S("geometryname"), map[bool]string{true: "helper", false: "NO-HELPER"}[ok]}, " "))
	}
	return out
}

// PaletteName (testing): the palette the ship's hull uses ("" for none).
func (s *Source) PaletteName(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if in := s.Info(id); in != nil {
		return str(in["paletteName"])
	}
	return ""
}

// skinBind: a .cdf's skin as a static mesh in its bind pose, with its materials.
func (s *Source) skinBind(cdf string) (*ivo.Static, []map[string]any, bool) {
	b := s.read(cdf)
	if b == nil {
		return nil, nil, false
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil, nil, false
	}
	skin := ""
	for _, a := range x.Descend("Attachment") {
		if a.S("Type") == "CA_SKIN" {
			if p := strings.ReplaceAll(a.S("Binding"), "\\", "/"); strings.HasSuffix(strings.ToLower(p), ".skin") {
				skin = p
				break
			}
		}
	}
	sb, smb := s.read(skin), s.read(skin+"m")
	if skin == "" || sb == nil || smb == nil {
		return nil, nil, false
	}
	ms, err := ivo.ReadMesh(smb)
	if err != nil || len(ms.Pos) == 0 {
		return nil, nil, false
	}
	idx := append([]uint32(nil), ms.Idx...)
	for _, sub := range ms.Subs { // indices local to their sub-mesh (as rigGearAt fixes them)
		if sub.Count == 0 || sub.First+sub.Count > len(idx) {
			continue
		}
		ii := idx[sub.First : sub.First+sub.Count]
		lo, hi := ii[0], ii[0]
		for _, v := range ii {
			lo, hi = min(lo, v), max(hi, v)
		}
		if int(hi) < sub.FirstVertex || int(lo) < sub.FirstVertex {
			d := uint32(sub.FirstVertex) - lo
			for i := range ii {
				ii[i] += d
			}
		}
	}
	st := &ivo.Static{Pos: ms.Pos, UV: ms.UV, Col: ms.Col, Idx: idx}
	if st.Col == nil {
		st.Col = make([][4]uint8, len(st.Pos))
	}
	for _, sub := range ms.Subs {
		st.Groups = append(st.Groups, [3]int{sub.First, sub.Count, sub.Mat})
		st.Nodes = append(st.Nodes, 0)
	}
	for a := 0; a < 3; a++ {
		st.BMin[a], st.BMax[a] = st.Pos[0][a], st.Pos[0][a]
	}
	for _, p := range st.Pos {
		for a := 0; a < 3; a++ {
			st.BMin[a], st.BMax[a] = min(st.BMin[a], p[a]), max(st.BMax[a], p[a])
		}
	}
	var mats []map[string]any
	if mp := s.findMtl(skin, sb); mp != "" {
		mats = s.L.Load(mp)
	}
	return st, mats, true
}

// PortTrace (testing): for each top-level loadout entry of a ship, why it is or is not drawn
func (s *Source) PortTrace(id string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	es, _ := m(s.Info(id)["loadout"])["entries"].([]any)
	for _, x := range es {
		e := m(x)
		c, pn := cls(e), str(e["itemPortName"])
		why := "ok"
		switch {
		case c == "":
			why = "empty"
		case !reTop.MatchString(pn) && (s.skipTop(c) || reComp.MatchString(c)):
			why = "filtered"
		case reCtrlRack.MatchString(c) || reNested.MatchString(c):
			why = "nested/ctrl"
		case s.Info(c) == nil:
			why = "no info"
		}
		if why == "ok" {
			A, hit, ok := s.find(id, pn)
			if !ok {
				why = "no node"
			} else {
				why = fmt.Sprintf("node %q at %.2f,%.2f,%.2f geo %s conv %v", hit, A[3], A[7], A[11], str(s.Info(c)["geo"]), s.conv(c) != nil)
			}
		}
		out = append(out, pn+" "+c+": "+why)
	}
	return out
}

// RigScan (testing): every ship's skinned (.cdf) loadout parts, the ones drawn only for the folding ships
func (s *Source) RigScan() []string {
	ids := []string{}
	var l []map[string]string
	json.Unmarshal(gunzip(s.ShipList(nil)), &l)
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range l {
		ids = append(ids, x["id"])
	}
	var out []string
	var walk func(ship string, lo map[string]any, top bool, depth int)
	walk = func(ship string, lo map[string]any, top bool, depth int) {
		if depth > 4 {
			return
		}
		es, _ := lo["entries"].([]any)
		for _, x := range es {
			e := m(x)
			c, pn := cls(e), str(e["itemPortName"])
			if c == "" || (top && !reTop.MatchString(pn) && (s.skipTop(c) || reComp.MatchString(c))) || reCtrlRack.MatchString(c) || reNested.MatchString(c) {
				continue
			}
			in := s.Info(c)
			if in == nil {
				continue
			}
			if g := str(in["geo"]); strings.HasSuffix(strings.ToLower(g), ".cdf") {
				out = append(out, ship+" "+pn+" "+c+" "+g)
			}
			walk(ship, m(e["loadout"]), false, depth+1)
			walk(ship, m(in["loadout"]), false, depth+1)
		}
	}
	for _, id := range ids {
		if _, ok := s.foldSpec(id); ok {
			continue
		}
		walk(id, m(s.Info(id)["loadout"]), true, 0)
	}
	return out
}

func gunzip(b []byte) []byte {
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil
	}
	o, _ := io.ReadAll(r)
	return o
}

package live

// FPS weapons (Ether Link 3): personal weapons, their attachments (optics, barrels, underbarrels) and magazines, built from
// the game files for Armory's FPS viewer. A Go port of m3d-proto's pull_fps.py + fps_fixmtl.py + fpspal.py + fpsfin.py and
// the 2.x container's build_fps_pack.py:
//   item/fps.<CLASS>.json.gz  {id, kind, sub, size, name, parts: [mesh item + place], ports: {port: {m, min, max, sub}},
//                              defaults: {port: CLASS}, means}
//   item/fps.json.gz          {uuid: [CLASS, kind, sub, size, name]} (the wiki's copies of a gun point at the gun)
// A gun's geometry is a .cdf: a .chr skeleton (or a plain .cga model, then that model is the body and its nodes are the
// attach points) with attachments: CA_SKIN .skin parts in the bind pose, and CA_BONE .cgf/.cga parts on a bone at their
// relative position and rotation. A plain .cgf/.cga item (optics, magazines, most attachments) is the one part.
// Which items are listed is the 2.x selection (gamedata/live/fpssel.json: class -> [kind, geometry, uuid]).

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"path"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
)

// the weapon's attach ports and the skeleton bone (or model node) each one sits on
var fpsPortBone = map[string]string{"optics_attach": "sight_attachment", "barrel_attach": "barrel_attachment",
	"underbarrel_attach": "underbarrel_attachment", "magazine_attach": "magattach"}

// gadgets that unfold when drawn (fps_anim.py): built unfolded, with Fold / Unfold playing the game's own select clip
var fpsUnfold = map[string]string{
	"objects/fps_weapons/gadgets/grin/tractor/gdgt_fps_grin_tractor.cdf":     "gdgt_grin_tractor_select_01",
	"objects/fps_weapons/gadgets/grin/multitool/gdgt_fps_grin_multitool.cdf": "grin_multitool_select",
}

// fpsBone: where a port sits: its usual bone (optics_attach -> sight_attachment...), else a bone named like the port
// (missile_attach_01, underbarrel_attach), else the first bone (by name) holding the port's stem ("barrel")
func fpsBone(bones map[string]anim.M4, port string) (anim.M4, bool) {
	if bn, ok := fpsPortBone[port]; ok {
		if W, ok := bones[bn]; ok {
			return W, true
		}
	}
	for _, k := range []string{port, port + "ment", strings.ReplaceAll(port, "_", "")} { // canister_attach -> canister_attachment, module_attach -> moduleattach
		if W, ok := bones[k]; ok {
			return W, true
		}
	}
	if _, std := fpsPortBone[port]; !std {
		return anim.M4{}, false
	}
	stem := strings.TrimSuffix(port, "_attach")
	var cand []string
	for k := range bones {
		if strings.Contains(k, stem) {
			cand = append(cand, k)
		}
	}
	if len(cand) == 0 {
		return anim.M4{}, false
	}
	sort.Strings(cand)
	return bones[cand[0]], true
}

// fpsRec: an item record's components by type
func (s *Source) fpsRec(cls string) map[string]map[string]any {
	i, ok := s.DB.ByName["EntityClassDefinition."+cls]
	if !ok {
		return nil
	}
	r := s.DB.Record(i, 9)
	C := map[string]map[string]any{"_": {"guid": r["_guid"]}}
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	return C
}

// fpsMtl: the material a geometry file names itself (pull.py's find_mtl_for_skin): next to the file when it names no folder
func (s *Source) fpsMtl(file string, b []byte) string {
	if b == nil {
		return ""
	}
	mp := strings.ReplaceAll(ivo.MtlName(b), "\\", "/")
	if mp == "" {
		return ""
	}
	if !strings.HasSuffix(strings.ToLower(mp), ".mtl") {
		mp += ".mtl"
	}
	if !strings.Contains(mp, "/") {
		mp = path.Dir(file) + "/" + mp
	}
	return mp
}

// fpsNodes adds a model's node matrices (first of each lower-case name) to bones
func (s *Source) fpsNodes(file string, bones map[string]anim.M4) {
	mb := s.read(file)
	if mb == nil {
		return
	}
	names, mats, err := ivo.Nodes(mb)
	if err != nil {
		return
	}
	for k, n := range names {
		var A anim.M4
		copy(A[:12], mats[k][:])
		A[15] = 1
		if _, ok := bones[strings.ToLower(n)]; !ok {
			bones[strings.ToLower(n)] = A
		}
	}
}

func (s *Source) fpsMats(p string) []map[string]any {
	if p == "" {
		return nil
	}
	p = strings.ReplaceAll(p, "\\", "/")
	if !strings.HasSuffix(strings.ToLower(p), ".mtl") {
		p += ".mtl"
	}
	return s.L.Load(p)
}

func vec(s string, n int, def []float64) []float64 {
	f := strings.Split(s, ",")
	if len(f) != n {
		return def
	}
	out := make([]float64, n)
	for i, x := range f {
		v, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		if err != nil {
			return def
		}
		out[i] = v
	}
	return out
}

type fpsAtt struct {
	kind, file, bone string // kind CA_BONE / CA_SKIN; file: game path
	rel              anim.M4
	mats             []map[string]any
	body             bool
}

// fpsPart: one attachment's mesh (under its geometry key) placed in the weapon's space
func (s *Source) fpsPart(a fpsAtt, place anim.M4) map[string]any {
	key := geoKey("f_", a.file)
	b, bm := s.read(a.file), s.read(a.file+"m")
	if b == nil || bm == nil {
		log.Printf("live: fps part %s: not in the archive", a.file)
		return nil
	}
	if _, ok := s.static[key]; !ok {
		ms, err := ivo.ReadMesh(bm)
		if err != nil {
			log.Printf("live: fps part %s: %v", a.file, err)
			return nil
		}
		var st *ivo.Static
		if strings.HasSuffix(strings.ToLower(a.file), ".skin") { // skinned: the bind pose, as stored
			idx := append([]uint32(nil), ms.Idx...)
			for _, sb := range ms.Subs { // sub-mesh indices that are local to the sub-mesh's first vertex
				if sb.Count == 0 || sb.First+sb.Count > len(idx) {
					continue
				}
				ii := idx[sb.First : sb.First+sb.Count]
				lo := ii[0]
				for _, v := range ii {
					lo = min(lo, v)
				}
				if int(lo) < sb.FirstVertex {
					d := uint32(sb.FirstVertex) - lo
					for i := range ii {
						ii[i] += d
					}
				}
			}
			st = &ivo.Static{Pos: ms.Pos, UV: ms.UV, Col: ms.Col, Idx: idx}
			if st.Col == nil {
				st.Col = make([][4]uint8, len(st.Pos))
			}
			for _, sb := range ms.Subs {
				st.Groups = append(st.Groups, [3]int{sb.First, sb.Count, sb.Mat})
			}
		} else {
			st, err = ivo.BuildStatic(b, ms, nil)
			if err != nil {
				log.Printf("live: fps part %s: %v", a.file, err)
				return nil
			}
		}
		s.static[key] = st
		s.meshes[key] = em3c(st, nil)
	}
	st := s.static[key]
	groups := make([]any, len(st.Groups))
	for i, g := range st.Groups {
		groups[i] = []any{g[0], g[1], g[2]}
	}
	mats := a.mats
	if mats == nil {
		mats = []map[string]any{}
	}
	return map[string]any{"mesh": key, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "materials": mats,
		"wear": nil, "place": colMajor(place)}
}

// Fps builds (once) item/fps.<cls>.json.gz. kind: gun / attach / mag (the selection's).
func (s *Source) Fps(cls, kind string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "fps." + cls
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	C := s.fpsRec(cls)
	if C == nil {
		return nil, fmt.Errorf("no record for %s", cls)
	}
	ad := m(C["SAttachableComponentParams"]["AttachDef"])
	gp := m(C["SGeometryResourceParams"]["Geometry"])
	g := m(gp["Geometry"])
	geo := strings.ReplaceAll(str(m(g["Geometry"])["path"]), "\\", "/")
	if geo == "" {
		return nil, fmt.Errorf("no geometry for %s", cls)
	}
	rmat := str(m(g["Material"])["path"])
	var pal any
	if p := m(g["Palette"]); p != nil && m(p["RootRecord"]) != nil {
		pal = s.palette(str(m(p["RootRecord"])["_name"]))
	}
	if pal == nil { // a variant record with no palette of its own: the base item's (class without its last _suffix)
		if i := strings.LastIndex(cls, "_"); i > 0 {
			if B := s.fpsRec(cls[:i]); B != nil {
				bg := m(m(B["SGeometryResourceParams"]["Geometry"])["Geometry"])
				if p := m(bg["Palette"]); p != nil && m(p["RootRecord"]) != nil && strings.EqualFold(strings.ReplaceAll(str(m(bg["Geometry"])["path"]), "\\", "/"), geo) {
					pal = s.palette(str(m(p["RootRecord"])["_name"]))
				}
			}
		}
	}
	// a finish (class suffix _collector01 = SubGeometry tag Collector01): its own palette and, often, its own material
	var finMats []map[string]any
	low := strings.ToLower(cls)
	subs, _ := gp["SubGeometry"].([]any)
	for _, x := range subs {
		t := strings.TrimSpace(str(m(x)["Tags"]))
		if t == "" || !strings.HasSuffix(low, "_"+strings.ToLower(t)) {
			continue
		}
		sg := m(m(x)["Geometry"])
		if p := m(sg["Palette"]); p != nil && m(p["RootRecord"]) != nil {
			if fp := s.palette(str(m(p["RootRecord"])["_name"])); fp != nil {
				pal = fp
			}
		}
		if mp := str(m(sg["Material"])["path"]); mp != "" {
			finMats = s.fpsMats(mp)
		}
		break
	}

	// the parts
	var atts []fpsAtt
	bones := map[string]anim.M4{} // lower-case bone / node name -> world matrix
	var chrRig *anim.Rig
	chrPath := ""
	if strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		b := s.read(geo)
		if b == nil {
			return nil, fmt.Errorf("no %s", geo)
		}
		x, err := mtl.Parse(b)
		if err != nil {
			return nil, err
		}
		var model, modelMat string
		if mf := x.Descend("Model"); len(mf) > 0 {
			model, modelMat = strings.ReplaceAll(mf[0].S("File"), "\\", "/"), mf[0].S("Material")
		}
		lm := strings.ToLower(model)
		switch {
		case strings.HasSuffix(lm, ".chr"):
			if cb := s.read(model); cb != nil {
				if R, err := anim.NewRig(cb); err == nil {
					chrRig, chrPath = R, model
					for i, bn := range R.B {
						k := strings.ToLower(bn.Name)
						if _, ok := bones[k]; !ok {
							bones[k] = R.Wb[i]
						}
					}
				}
			}
		case strings.HasSuffix(lm, ".cga") || strings.HasSuffix(lm, ".cgf"):
			// the model itself is the body (Arlington, Skarnov...); its other attachments hang off its nodes
			atts = append(atts, fpsAtt{kind: "CA_BONE", file: model, rel: anim.Ident(), body: true})
			s.fpsNodes(model, bones)
		}
		for _, a := range x.Descend("Attachment") {
			bnd := strings.ReplaceAll(a.S("Binding"), "\\", "/")
			lb := strings.ToLower(bnd)
			if bnd == "" || !(strings.HasSuffix(lb, ".cgf") || strings.HasSuffix(lb, ".skin") || strings.HasSuffix(lb, ".cga")) {
				continue
			}
			p := vec(a.S("RelPosition"), 3, []float64{0, 0, 0})
			q := vec(a.S("RelRotation"), 4, []float64{1, 0, 0, 0})
			at := fpsAtt{kind: a.S("Type"), file: bnd, bone: a.S("BoneName"), rel: anim.QMat([4]float64{q[1], q[2], q[3], q[0]}, [3]float64{p[0], p[1], p[2]})}
			mp := rmat
			if mp == "" {
				mp = a.S("Material")
			}
			if mp == "" {
				mp = modelMat
			}
			at.mats = s.fpsMats(mp)
			atts = append(atts, at)
		}
	} else {
		mp := rmat
		if mp == "" {
			mp = s.fpsMtl(geo, s.read(geo))
		}
		atts = append(atts, fpsAtt{kind: "CA_BONE", file: geo, rel: anim.Ident(), mats: s.fpsMats(mp), body: true})
		s.fpsNodes(geo, bones) // its nodes are its attach points (binoculars' optic)
	}
	if FpsDebug != nil {
		var bn []string
		for k := range bones {
			bn = append(bn, k)
		}
		FpsDebug(cls, geo, bn, len(atts))
	}
	// unfolding gadget: its skin unfolded (sorted by main bone), the per-frame moves of each bone's run of vertices
	var unfold map[string]any
	var unfoldSkin, unfoldKey string
	if clip, ok := fpsUnfold[strings.ToLower(geo)]; ok {
		if g, err := s.rigGearAt(geo, []string{clip}, true); err != nil {
			log.Printf("live: fps %s unfold: %v", cls, err)
		} else {
			for _, a := range atts {
				if a.kind == "CA_SKIN" && strings.HasSuffix(strings.ToLower(a.file), ".skin") {
					unfoldSkin = a.file
					break
				}
			}
			unfoldKey = geoKey("f_", unfoldSkin) + "_unfolded"
			if _, ok := s.static[unfoldKey]; !ok {
				s.static[unfoldKey] = g.st
				s.meshes[unfoldKey] = em3c(g.st, nil)
			}
			fr := g.frames(g.end)
			d3x4 := func(D []anim.M4) ([]any, bool) {
				moved := false
				out := make([]any, 0, len(D)*12)
				for _, x := range D {
					for j := 0; j < 12; j++ {
						v := x[j]
						id := 0.0
						if j == 0 || j == 5 || j == 10 {
							id = 1
						}
						if math.Abs(v-id) > 1e-5 {
							moved = true
						}
						out = append(out, math.Round(v*1e5)/1e5)
					}
				}
				return out, moved
			}
			var bl []any
			for v := 0; v < len(g.main); {
				b, first := g.main[v], v
				for v < len(g.main) && g.main[v] == b {
					v++
				}
				D := make([]anim.M4, len(fr))
				for k := range fr {
					D[k] = fr[k][b]
				}
				if arr, moved := d3x4(D); moved {
					bl = append(bl, []any{first, v - first, arr})
				}
			}
			unfold = map[string]any{"name": clip, "frames": len(fr), "labels": []any{"Fold up", "Unfold"}, "mesh": unfoldKey, "bones": bl, "ports": map[string]any{}}
			// ports on bones the clip moves: placed unfolded, with their own moves (from the .chr's skeleton)
			if chrRig != nil {
				if cr := s.keepClip(s.chrparams(chrPath), []string{clip}); cr != nil {
					if A, err := anim.ReadDBA(cr.data, cr.name); err == nil {
						if c := anim.Pick(A, cr.clip); c != nil {
							tr := chrRig.Tracks(c)
							end := anim.End(tr)
							We := chrRig.World(tr, end)
							Wf := make([][]anim.M4, len(fr))
							for k := range Wf {
								Wf[k] = chrRig.World(tr, end*float64(k)/float64(len(fr)-1))
							}
							unfold["_chr"] = [3]any{chrRig, We, Wf}
						}
					}
				}
			}
		}
	}
	var parts []map[string]any
	for _, a := range atts {
		if len(a.mats) == 0 { // no material from the record or the .cdf: the one the file names (fps_fixmtl.py)
			a.mats = s.fpsMats(s.fpsMtl(a.file, s.read(a.file)))
		}
		if finMats != nil {
			a.mats = finMats
		}
		place := anim.Ident()
		if a.kind == "CA_BONE" && !a.body {
			W, ok := bones[strings.ToLower(a.bone)]
			if !ok && a.bone != "" {
				log.Printf("live: fps %s: bone %s not found", cls, a.bone)
			}
			if ok {
				place = anim.Mul(W, a.rel)
			} else {
				place = a.rel
			}
		}
		x := s.fpsPart(a, place)
		if x != nil && unfold != nil && a.file == unfoldSkin {
			st := s.static[unfoldKey]
			groups := make([]any, len(st.Groups))
			for i, g := range st.Groups {
				groups[i] = []any{g[0], g[1], g[2]}
			}
			x["mesh"], x["nv"], x["ni"], x["groups"] = unfoldKey, len(st.Pos), len(st.Idx), groups
		}
		if x != nil {
			x["palette"] = pal
			parts = append(parts, x)
		}
	}
	if len(parts) == 0 {
		return nil, fmt.Errorf("no parts for %s", cls)
	}

	// attach ports on their bones, and the default attachments in them
	ports := map[string]any{}
	pl, _ := C["SItemPortContainerComponentParams"]["Ports"].([]any)
	for _, p := range pl {
		q := m(p)
		name := str(q["Name"])
		W, ok := fpsBone(bones, strings.ToLower(name))
		if !ok {
			continue
		}
		var sub []any
		ts, _ := q["Types"].([]any)
		for _, t := range ts {
			st, _ := m(t)["SubTypes"].([]any)
			sub = append(sub, st...)
		}
		if sub == nil {
			sub = []any{}
		}
		pt := map[string]any{"m": colMajor(W), "min": q["MinSize"], "max": q["MaxSize"], "sub": sub}
		if unfold != nil {
			if cx, ok := unfold["_chr"].([3]any); ok {
				R, We, Wf := cx[0].(*anim.Rig), cx[1].([]anim.M4), cx[2].([][]anim.M4)
				for i := range R.B { // the bone the port sits on (same place in the bind pose)
					d := 0.0
					for _, j := range []int{3, 7, 11} {
						d = math.Max(d, math.Abs(R.Wb[i][j]-W[j]))
					}
					if d >= 1e-3 {
						continue
					}
					Mi := anim.Inv(We[i])
					moved := false
					arr := make([]any, 0, len(Wf)*12)
					for k := range Wf {
						D := anim.Mul(Wf[k][i], Mi)
						for j := 0; j < 12; j++ {
							id := 0.0
							if j == 0 || j == 5 || j == 10 {
								id = 1
							}
							if math.Abs(D[j]-id) > 1e-5 {
								moved = true
							}
							arr = append(arr, math.Round(D[j]*1e5)/1e5)
						}
					}
					if moved {
						pt["m"] = colMajor(anim.Mul(anim.Mul(We[i], anim.Inv(R.Wb[i])), W))
						unfold["ports"].(map[string]any)[name] = arr
					}
					break
				}
			}
		}
		ports[name] = pt
	}
	defaults := map[string]any{}
	es, _ := m(C["SEntityComponentDefaultLoadoutParams"]["loadout"])["entries"].([]any)
	for _, e := range es {
		c, pn := cls2(m(e)), str(m(e)["itemPortName"])
		if c != "" && pn != "" { // every default the item comes with (lights, canisters...), as 2.x listed them
			defaults[pn] = c
		}
	}

	pp := make([]any, len(parts))
	for i, x := range parts {
		pp[i] = x
	}
	doc := map[string]any{"id": cls, "kind": kind, "sub": ad["SubType"], "size": ad["Size"], "name": fpsName(s, cls, ad),
		"parts": pp, "ports": ports, "defaults": defaults}
	texs := s.roleTextures(parts)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	doc["means"] = mn
	if unfold != nil {
		delete(unfold, "_chr")
		doc["anim"] = unfold
	}
	j, _ := json.Marshal(doc)
	f := &ShipFiles{Doc: gz(j), Textures: texs, Means: mn}
	seen := map[string]bool{}
	for _, x := range parts {
		k := str(x["mesh"])
		if !seen[k] {
			seen[k] = true
			f.Meshes = append(f.Meshes, k)
		}
	}
	s.files[key] = f
	return f, nil
}

// fpsName: the item's English name, or its class when the game has none
func fpsName(s *Source, cls string, ad map[string]any) string {
	if n := strings.TrimSpace(s.Loc(str(m(ad["Localization"])["Name"]))); n != "" {
		return n
	}
	return cls
}

// FpsDebug, when set (check tools), is told each item's geometry, bone / node names and attachment count.
var FpsDebug func(cls, geo string, bones []string, atts int)

// cls2: a loadout entry's class (entityClassName, or the referenced record's name)
func cls2(e map[string]any) string { return cls(e) }

// FpsIndex: item/fps.json.gz {uuid: [CLASS, kind, sub, size, name]} for the selection, plus the wiki's copies of a listed
// item (class + _contestedzonereward / _test_inf_ammo / _reference) pointing at it.
func (s *Source) FpsIndex(sel map[string][3]string) []byte {
	// under s.mu as the other builds: s.Loc fills s.loc lazily (stress test 12-20: opening the FPS page during the
	// cache build wrote that map from two goroutines)
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]any{}
	entry := func(c, kind string) []any {
		C := s.fpsRec(c)
		if C == nil {
			return nil
		}
		ad := m(C["SAttachableComponentParams"]["AttachDef"])
		return []any{c, kind, ad["SubType"], ad["Size"], fpsName(s, c, ad)}
	}
	for c, v := range sel {
		if e := entry(c, v[0]); e != nil {
			g := str(s.fpsRec(c)["_"]["guid"]) // the record's own uuid (the selection's can be stale)
			if g == "" {
				g = v[2]
			}
			out[strings.ToLower(g)] = e
		}
	}
	for c, v := range sel {
		for _, suf := range []string{"_contestedzonereward", "_test_inf_ammo", "_reference"} {
			C := s.fpsRec(c + suf)
			if C == nil {
				continue
			}
			if g := str(C["_"]["guid"]); g != "" {
				if _, ok := out[strings.ToLower(g)]; !ok {
					if e := entry(c, v[0]); e != nil {
						out[strings.ToLower(g)] = e
					}
				}
			}
		}
	}
	j, _ := json.Marshal(out)
	return gz(j)
}

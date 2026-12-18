package live

// Outfits (Ether Link 3): armour, undersuits, backpacks and clothing, plus the default male and female bodies and heads,
// built from the game files for the Outfits 3D try-on. A Go port of m3d-proto's catalog.py + pull.py / pull_f.py +
// zones.py + conv.py (skel.stand) + zones_patch.py + build_female.py + suit_parts.py:
//   item/<id>.json.gz      {id, label, type, mesh, nv, ni, groups, materials, palette, wear, hides | zones, means}
//   item/<id>__f.json.gz   the female version (mesh "f__" + the female file name), same hides
//   item/female.json.gz    [id, ...]: pieces that have a female version
//   outfit index           {items: {uuid: {id, slot, fam, h}}, with: {suit: [arms, legs]}} (outfitart/index.json's shape)
// A piece is the record's "Male" (or "Female") geometry node: a skinned .skin, posed from the game's A-pose into the
// app's standing pose by aiming the arm bones (bones a piece's skeleton lacks aim with the body's bind pose), or a
// rigid .cga/.cgf as stored (backpacks). The body zones a piece covers come from SCItemClothingParams.Chunks.

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"path"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

// outfit item types -> the Outfits slot
var outfitSlot = map[string]string{
	"Char_Armor_Helmet": "helmet", "Char_Armor_Torso": "core", "Char_Armor_Arms": "arms", "Char_Armor_Legs": "legs",
	"Char_Armor_Backpack": "backpack", "Char_Armor_Undersuit": "undersuit",
	"Char_Clothing_Hat": "hat", "Char_Clothing_Torso_0": "shirt", "Char_Clothing_Torso_1": "jacket", "Char_Clothing_Hands": "hands",
	"Char_Clothing_Legs": "pants", "Char_Clothing_Feet": "feet", "Char_Accessory_Eyes": "eyes", "Char_Accessory_Head": "head",
}

// the default bodies and heads (pull.py "@mesh" pieces)
var outfitBodies = []struct{ id, skin string }{
	{"m_body", "Objects/Characters/Human/male_v7/body/m_body.skin"},
	{"protos_human_male_face_t1_pu_head", "Objects/Characters/Human/heads/male/pu/protos_human_male_face_t1_pu/protos_human_male_face_t1_pu_head.skin"},
	{"protos_human_male_face_t1_pu_eyes", "Objects/Characters/Human/heads/male/pu/protos_human_male_face_t1_pu/protos_human_male_face_t1_pu_eyes.skin"},
	{"protos_human_male_face_t1_pu_eyedetails", "Objects/Characters/Human/heads/male/pu/protos_human_male_face_t1_pu/protos_human_male_face_t1_pu_eyedetails.skin"},
	{"f_body__f", "Objects/Characters/Human/female_v2/body/f_body.skin"},
	{"protos_human_female_face_t1_pu_head__f", "Objects/Characters/Human/heads/female/pu/protos_human_female_face_t1_pu/protos_human_female_face_t1_pu_head.skin"},
	{"protos_human_female_face_t1_pu_eyes__f", "Objects/Characters/Human/heads/female/pu/protos_human_female_face_t1_pu/protos_human_female_face_t1_pu_eyes.skin"},
	{"protos_human_female_face_t1_pu_eyedetails__f", "Objects/Characters/Human/heads/female/pu/protos_human_female_face_t1_pu/protos_human_female_face_t1_pu_eyedetails.skin"},
}

// OutfitBodyIDs: the bodies' and heads' document ids
func OutfitBodyIDs() []string {
	out := make([]string, len(outfitBodies))
	for i, b := range outfitBodies {
		out[i] = b.id
	}
	return out
}

// body part index -> zone (zones_patch.py; the .skin stores no zone names, matched by position). Character's left = -x.
var maleBodyZones = func() []string {
	z := make([]string, 30)
	z[0], z[1], z[2], z[3], z[4], z[5], z[17], z[29] = "vneck_zone", "torso02_zone", "torso04_zone", "torso03_zone", "hips_zone", "torso01_zone", "torso01_zone", "underwear_zone"
	for k, n := range []string{"arm01", "arm02", "arm03", "arm04", "arm05", "hand"} {
		z[6+k], z[18+k] = "l_"+n+"_zone", "r_"+n+"_zone"
	}
	for k, n := range []string{"leg01", "leg02", "leg03", "leg04", "foot"} {
		z[12+k], z[24+k] = "l_"+n+"_zone", "r_"+n+"_zone"
	}
	return z
}()

var femaleBodyZones = []string{"underwear_top_zone", "underwear_zone", "underwear_zone", "torso01_zone", "torso01_zone", "vneck_zone",
	"torso02_zone", "torso04_zone", "torso03_zone", "hips_zone", "l_arm01_zone", "l_arm02_zone", "l_arm03_zone", "l_arm04_zone",
	"l_arm05_zone", "l_hand_zone", "r_hand_zone", "r_arm05_zone", "r_arm04_zone", "r_arm03_zone", "r_arm02_zone", "r_arm01_zone",
	"l_leg01_zone", "l_leg02_zone", "l_leg03_zone", "l_leg04_zone", "l_foot_zone", "r_foot_zone", "r_leg04_zone", "r_leg03_zone",
	"r_leg02_zone", "r_leg01_zone"}

// OutfitEntry: one wearable piece of the catalog
type OutfitEntry struct {
	ID, GUID, Type string
}

// OutfitCatalog: every wearable armour / clothing record with a male model and a real name (catalog.py + mass_pull.py's
// filter), sorted by id. Built once per source.
func (s *Source) OutfitCatalog() []OutfitEntry {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.outfitCatalog()
}

func (s *Source) outfitCatalog() []OutfitEntry {
	if s.ocat != nil {
		return s.ocat
	}
	out := []OutfitEntry{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" || !strings.Contains(strings.ToLower(s.DB.RecordFile(i)), "scitem") {
			continue
		}
		name := s.DB.RecordName(i)
		id := name[strings.Index(name, ".")+1:]
		if hasAnyPrefix(id, "med_", "nodraw", "invisible", "mannequin") {
			continue
		}
		r := s.DB.Record(i, 3)
		typ, loc := "", ""
		cs, _ := r["Components"].([]any)
		for _, c := range cs {
			if str(m(c)["_type"]) == "SAttachableComponentParams" {
				ad := m(m(c)["AttachDef"])
				typ, loc = str(ad["Type"]), str(m(ad["Localization"])["Name"])
			}
		}
		if _, ok := outfitSlot[typ]; !ok || typ == "Char_Accessory_Head" {
			continue
		}
		nm := s.Loc(loc)
		if nm == "" || strings.HasPrefix(nm, "<=") || strings.Contains(strings.ToLower(nm), "placeholder") {
			continue
		}
		if p, _, _, _ := s.outfitNode(id, false, true); p == "" {
			continue
		}
		out = append(out, OutfitEntry{id, s.DB.Records[i].GUID, typ})
	}
	sort.Slice(out, func(a, b int) bool { return out[a].ID < out[b].ID })
	s.ocat = out
	return out
}

func hasAnyPrefix(s string, ps ...string) bool {
	for _, p := range ps {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

// outfitNode: the record's Male (female: Female) geometry node -> (model path, material, palette record, wear), with
// materials and palettes inherited from parent nodes and the component's own (pull.py male_node). catalog: catalog.py's
// looser rule (which pieces are listed).
func (s *Source) outfitNode(id string, female, catalog bool) (geo, mtlp, pal string, wear float64) {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return
	}
	r := s.DB.Record(i, 9)
	cs, _ := r["Components"].([]any)
	tag, body := "Male", "male_v7"
	if female {
		tag, body = "Female", "female_v"
	}
	for _, c := range cs {
		cm := m(c)
		if str(cm["_type"]) != "SGeometryResourceParams" {
			continue
		}
		found := false
		var walk func(n map[string]any, mtl, pn string, w float64)
		walk = func(n map[string]any, mtl, pn string, w float64) {
			g := m(n["Geometry"])
			own := str(m(g["Material"])["path"])
			mp := own
			if mp == "" {
				mp = mtl
			}
			if rr := m(m(g["Palette"])["RootRecord"]); rr != nil && str(rr["_name"]) != "" {
				pn = str(rr["_name"])
			}
			gw, _ := g["Wear"].(float64) // the matched node's own wear (pull.py), not inherited
			_ = w
			p := strings.ReplaceAll(str(m(g["Geometry"])["path"]), "\\", "/")
			lp := strings.ToLower(p)
			t := str(n["Tags"])
			isSkin, isRigid := strings.HasSuffix(lp, ".skin"), strings.HasSuffix(lp, ".cga") || strings.HasSuffix(lp, ".cgf")
			if catalog {
				if t == tag && (isSkin || isRigid) {
					geo, mtlp, pal, wear, found = p, mp, pn, gw, true
				} else if !found && t == "" && (isSkin || strings.HasSuffix(lp, ".cga")) && !strings.Contains(lp, "female") {
					geo, mtlp, pal, wear, found = p, mp, pn, gw, true
				}
			} else {
				switch {
				case t == tag && isSkin:
					geo, mtlp, pal, wear, found = p, own, pn, gw, true
				case !found && t == "" && isSkin && strings.Contains(lp, body):
					geo, mtlp, pal, wear, found = p, mp, pn, gw, true
				case !found && isRigid && (t == "" || t == tag):
					geo, mtlp, pal, wear, found = p, mp, pn, gw, true // rigid unisex pieces (backpacks)
				}
			}
			subs, _ := n["SubGeometry"].([]any)
			for _, x := range subs {
				walk(m(x), mp, pn, gw)
			}
		}
		walk(m(cm["Geometry"]), "", "", 0)
		if found && !catalog {
			if mtlp == "" {
				mtlp = str(m(m(cm["Material"])["Material"])["path"]) // the component's material when the node has none
			}
			if pal == "" {
				if rr := m(m(m(cm["Material"])["Palette"])["RootRecord"]); rr != nil {
					pal = str(rr["_name"])
				}
			}
		}
		return
	}
	return
}

// outfitMtl: the material a skin names itself, found in the archive (pull.py find_mtl_for_skin): as named, next to the
// file, else any .mtl of that name
func (s *Source) outfitMtl(skin string, b []byte) string {
	name := strings.ReplaceAll(ivo.MtlName(b), "\\", "/")
	if name == "" {
		return ""
	}
	if !strings.HasSuffix(strings.ToLower(name), ".mtl") {
		name += ".mtl"
	}
	if strings.Contains(name, "/") && s.read(name) != nil {
		return name
	}
	if c := path.Dir(skin) + "/" + path.Base(name); s.read(c) != nil {
		return c
	}
	if s.mtlByBase == nil {
		s.mtlByBase = map[string]string{}
		for _, e := range s.A.Entries {
			n := strings.ToLower(strings.ReplaceAll(e.Name, "\\", "/"))
			if strings.HasSuffix(n, ".mtl") {
				if _, ok := s.mtlByBase[path.Base(n)]; !ok {
					s.mtlByBase[path.Base(n)] = strings.TrimPrefix(strings.ReplaceAll(e.Name, "\\", "/"), "Data/")
				}
			}
		}
	}
	return s.mtlByBase[strings.ToLower(path.Base(name))]
}

// bind-pose joint positions of the default bodies, for bones a piece's own skeleton lacks (skel.py _ref)
func (s *Source) outfitRef(female bool) map[string][3]float64 {
	k := 0
	p := outfitBodies[0].skin
	if female {
		k, p = 1, outfitBodies[4].skin
	}
	if s.oref[k] != nil {
		return s.oref[k]
	}
	ref := map[string][3]float64{}
	if b := s.read(p); b != nil {
		if B, err := anim.Bones(b); err == nil {
			for _, x := range B {
				ref[x.Name] = x.TW
			}
		}
	}
	s.oref[k] = ref
	return ref
}

// the standing pose (skel.py STAND): each bone aimed (towards its child joint) at a world direction. Faces +Y, Z up, left = -X.
var outfitStand = []struct {
	bone, child string
	dir         [3]float64
}{
	{"LeftShoulder", "LeftArm", [3]float64{-1, 0, -0.10}}, {"RightShoulder", "RightArm", [3]float64{1, 0, -0.10}},
	{"LeftArm", "LeftForeArm", [3]float64{-0.33, 0, -1}}, {"RightArm", "RightForeArm", [3]float64{0.33, 0, -1}},
	{"LeftForeArm", "LeftHand", [3]float64{-0.27, 0.06, -1}}, {"RightForeArm", "RightHand", [3]float64{0.27, 0.06, -1}},
}

type m3 = [9]float64

func m3mul(a, b m3) m3 {
	var o m3
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			o[r*3+c] = a[r*3]*b[c] + a[r*3+1]*b[3+c] + a[r*3+2]*b[6+c]
		}
	}
	return o
}
func m3v(a m3, v [3]float64) [3]float64 {
	return [3]float64{a[0]*v[0] + a[1]*v[1] + a[2]*v[2], a[3]*v[0] + a[4]*v[1] + a[5]*v[2], a[6]*v[0] + a[7]*v[1] + a[8]*v[2]}
}

// rotBetween: the rotation taking direction a onto b (skel.py _rot_between)
func rotBetween(a, b [3]float64) m3 {
	na, nb := math.Sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]), math.Sqrt(b[0]*b[0]+b[1]*b[1]+b[2]*b[2])
	for i := range a {
		a[i] /= na
		b[i] /= nb
	}
	v := [3]float64{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
	c := a[0]*b[0] + a[1]*b[1] + a[2]*b[2]
	id := m3{1, 0, 0, 0, 1, 0, 0, 0, 1}
	if math.Sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]) < 1e-9 {
		return id
	}
	k := m3{0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0}
	kk := m3mul(k, k)
	f := 1 / (1 + c)
	for i := range id {
		id[i] += k[i] + kk[i]*f
	}
	return id
}

// outfitStandPose: linear-blend skinning of pos into the standing pose (skel.stand, no curl / shift)
func outfitStandPose(B []anim.Bone, ref map[string][3]float64, pos [][3]float32, bi [][8]int, bw [][8]float64) [][3]float32 {
	n := len(B)
	names := map[string]int{}
	for i, b := range B {
		if _, ok := names[b.Name]; !ok {
			names[b.Name] = i
		}
	}
	type aim struct {
		child string
		dir   [3]float64
	}
	aims := map[string]aim{}
	for _, a := range outfitStand {
		_, hasB := names[a.bone]
		_, hasC := names[a.child]
		_, inRef := ref[a.child]
		if hasB && (hasC || inRef) {
			aims[a.bone] = aim{a.child, a.dir}
		}
	}
	R := make([]m3, n)
	T := make([][3]float64, n)
	id := m3{1, 0, 0, 0, 1, 0, 0, 0, 1}
	for i, b := range B {
		Rp, Tp := id, [3]float64{}
		if b.Parent >= 0 && b.Parent < i {
			Rp, Tp = R[b.Parent], T[b.Parent]
		}
		Ri, Ti := Rp, Tp
		pv := m3v(Rp, b.TW)
		pivot := [3]float64{pv[0] + Tp[0], pv[1] + Tp[1], pv[2] + Tp[2]}
		if a, ok := aims[b.Name]; ok {
			cw := ref[a.child]
			if ci, ok := names[a.child]; ok {
				cw = B[ci].TW
			}
			cp := m3v(Ri, cw)
			child := [3]float64{cp[0] + Ti[0], cp[1] + Ti[1], cp[2] + Ti[2]}
			M := rotBetween([3]float64{child[0] - pivot[0], child[1] - pivot[1], child[2] - pivot[2]}, a.dir)
			Ri = m3mul(M, Ri)
			d := m3v(M, [3]float64{Ti[0] - pivot[0], Ti[1] - pivot[1], Ti[2] - pivot[2]})
			Ti = [3]float64{d[0] + pivot[0], d[1] + pivot[1], d[2] + pivot[2]}
		}
		R[i], T[i] = Ri, Ti
	}
	out := make([][3]float32, len(pos))
	for v, p := range pos {
		var acc [3]float64
		ws := 0.0
		pp := [3]float64{float64(p[0]), float64(p[1]), float64(p[2])}
		for k := 0; k < 8; k++ {
			w := bw[v][k]
			if w == 0 {
				continue
			}
			j := min(max(bi[v][k], 0), n-1)
			q := m3v(R[j], pp)
			acc[0] += w * (q[0] + T[j][0])
			acc[1] += w * (q[1] + T[j][1])
			acc[2] += w * (q[2] + T[j][2])
			ws += w
		}
		if ws > 0 {
			out[v] = [3]float32{float32(acc[0] / max(ws, 1e-6)), float32(acc[1] / max(ws, 1e-6)), float32(acc[2] / max(ws, 1e-6))}
		} else {
			out[v] = p
		}
	}
	return out
}

// the backpack host: the Sabine undersuit's backpack bone (mass_attach.py), in the bind pose (the back doesn't move)
const outfitPackHost, outfitPackBone = "qrt_mantis_undersuit_01_02_01", "backpack_attach_1_override"

// outfitPackPlace: where a rigid backpack model goes on the body: the host's bone, turned so the model's up (Y) is the
// bone's Z and its depth (Z) the bone's Y (attach.py's FIX)
func (s *Source) outfitPackPlace(female bool) (rot m3, t [3]float64, ok bool) {
	host, _, _, _ := s.outfitNode(outfitPackHost, female, false)
	b := s.read(host)
	if b == nil {
		return
	}
	B, err := anim.Bones(b)
	if err != nil {
		return
	}
	for _, x := range B {
		if x.Name == outfitPackBone {
			q := anim.QMat(x.QW, [3]float64{})
			Q := m3{q[0], q[1], q[2], q[4], q[5], q[6], q[8], q[9], q[10]}
			return m3mul(Q, m3{-1, 0, 0, 0, 0, 1, 0, 1, 0}), x.TW, true
		}
	}
	return
}

// outfitMesh: a piece's mesh (posed when skinned; a backpack placed on the back), under key
func (s *Source) outfitMesh(key, file string, female, pack bool) *ivo.Static {
	if st, ok := s.static[key]; ok {
		return st
	}
	b, bm := s.read(file), s.read(file+"m")
	if b == nil || bm == nil {
		return nil
	}
	ms, err := ivo.ReadMesh(bm)
	if err != nil {
		log.Printf("live: outfit %s: %v", file, err)
		return nil
	}
	idx := append([]uint32(nil), ms.Idx...)
	for _, sb := range ms.Subs { // sub-mesh indices local to the sub-mesh's first vertex
		if sb.Count == 0 || sb.First+sb.Count > len(idx) {
			continue
		}
		ii := idx[sb.First : sb.First+sb.Count]
		lo, hi := ii[0], ii[0]
		for _, v := range ii {
			lo, hi = min(lo, v), max(hi, v)
		}
		if int(hi) < sb.FirstVertex || int(lo) < sb.FirstVertex {
			d := uint32(sb.FirstVertex) - lo
			for i := range ii {
				ii[i] += d
			}
		}
	}
	pos := ms.Pos
	if pack {
		if R, t, ok := s.outfitPackPlace(female); ok {
			pos = make([][3]float32, len(ms.Pos))
			for i, p := range ms.Pos {
				v := m3v(R, [3]float64{float64(p[0]), float64(p[1]), float64(p[2])})
				pos[i] = [3]float32{float32(v[0] + t[0]), float32(v[1] + t[1]), float32(v[2] + t[2])}
			}
		}
	}
	if strings.HasSuffix(strings.ToLower(file), ".skin") {
		if B, err := anim.Bones(b); err == nil && len(B) > 0 {
			if bi, bw := anim.Weights(bm, ms.NV); bi != nil {
				pos = outfitStandPose(B, s.outfitRef(female), ms.Pos, bi, bw)
			}
		}
	}
	st := &ivo.Static{Pos: pos, UV: ms.UV, Col: ms.Col, Idx: idx}
	if st.Col == nil {
		st.Col = make([][4]uint8, len(pos))
	}
	for _, sb := range ms.Subs {
		st.Groups = append(st.Groups, [3]int{sb.First, sb.Count, sb.Mat})
	}
	s.static[key] = st
	s.meshes[key] = em3c(st, nil)
	return st
}

// outfitHides: the body zones a piece covers (SCItemClothingParams.Chunks; a zone listed visible on layer 0 stays shown)
func (s *Source) outfitHides(id string) []any {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil
	}
	r := s.DB.Record(i, 6) // deep enough for each chunk's VisibleLayers list
	cs, _ := r["Components"].([]any)
	set := map[string]bool{}
	for _, c := range cs {
		if str(m(c)["_type"]) != "SCItemClothingParams" {
			continue
		}
		chs, _ := m(c)["Chunks"].([]any)
		for _, ch := range chs {
			x := m(ch)
			z := str(x["MeshChunk"])
			if z == "" {
				continue
			}
			vis := false
			vl, _ := x["VisibleLayers"].([]any)
			for _, v := range vl { // layer numbers (DataCore ints); 0 = shown with the piece on
				if fmt.Sprint(v) == "0" {
					vis = true
				}
			}
			if !vis {
				set[z] = true
			}
		}
	}
	var out []string
	for z := range set {
		out = append(out, z)
	}
	sort.Strings(out)
	o := make([]any, len(out))
	for i, z := range out {
		o[i] = z
	}
	return o
}

// Outfit builds (once) item/<id>.json.gz: a catalog piece, a body / head (outfitBodies), or a female version ("<id>__f").
func (s *Source) Outfit(id string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "outfit." + id
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	base, female := strings.CutSuffix(id, "__f")
	var file, mtlp, pal, typ, label string
	var wear float64
	var extra map[string]any
	for _, b := range outfitBodies {
		if b.id == id {
			file, typ, label = b.skin, "Body", path.Base(b.skin)
			if id == "m_body" {
				extra = map[string]any{"zones": strs(maleBodyZones)}
			} else if id == "f_body__f" {
				extra = map[string]any{"zones": strs(femaleBodyZones)}
			}
		}
	}
	if file == "" {
		file, mtlp, pal, wear = s.outfitNode(base, female, false)
		if file == "" {
			return nil, fmt.Errorf("no model for %s", id)
		}
		i := s.DB.ByName["EntityClassDefinition."+base]
		cs, _ := s.DB.Record(i, 3)["Components"].([]any)
		for _, c := range cs {
			if str(m(c)["_type"]) == "SAttachableComponentParams" {
				ad := m(m(c)["AttachDef"])
				typ = str(ad["Type"])
				label = s.Loc(str(m(ad["Localization"])["Name"]))
			}
		}
		if label == "" {
			label = base
		}
		if h := s.outfitHides(base); len(h) > 0 {
			extra = map[string]any{"hides": h}
		}
	}
	b := s.read(file)
	if b == nil {
		return nil, fmt.Errorf("no %s", file)
	}
	if mtlp == "" {
		mtlp = s.outfitMtl(file, b)
	}
	mesh := strings.TrimSuffix(path.Base(file), path.Ext(file))
	lf := strings.ToLower(file)
	pack := typ == "Char_Armor_Backpack" && (strings.HasSuffix(lf, ".cga") || strings.HasSuffix(lf, ".cgf"))
	if pack {
		mesh += "__back" // placed on the back (one copy per model)
	}
	if female {
		mesh = "f__" + mesh
	}
	st := s.outfitMesh(mesh, file, female, pack)
	if st == nil {
		return nil, fmt.Errorf("no mesh for %s", id)
	}
	groups := make([]any, len(st.Groups))
	for i, g := range st.Groups {
		groups[i] = []any{g[0], g[1], g[2]}
	}
	var mats []map[string]any
	if mtlp != "" {
		mats = s.fpsMats(mtlp)
	}
	if mats == nil {
		mats = []map[string]any{}
	}
	var palette any
	if pal != "" {
		palette = s.palette(pal)
	}
	doc := map[string]any{"id": id, "label": label, "type": typ, "mesh": mesh, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups,
		"materials": mats, "palette": palette, "wear": wear}
	for k, v := range extra {
		doc[k] = v
	}
	part := map[string]any{"materials": mats, "palette": palette}
	texs := s.roleTextures([]map[string]any{part})
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	doc["means"] = mn
	j, _ := json.Marshal(doc)
	f := &ShipFiles{Doc: gz(j), Meshes: []string{mesh}, Textures: texs, Means: mn}
	s.files[key] = f
	return f, nil
}

func strs(z []string) []any {
	o := make([]any, len(z))
	for i, x := range z {
		o[i] = x
	}
	return o
}

// OutfitIndex: the Outfits index ({items: {uuid: {id, slot, fam, h}}, with: {suit: [arms, legs]}}, as outfitart/index.json)
// and item/female.json.gz's list (catalog pieces that have a female model).
func (s *Source) OutfitIndex() (index, female []byte) {
	cat := s.OutfitCatalog()
	s.mu.Lock()
	defer s.mu.Unlock()
	items := map[string]any{}
	var fem []string
	ids := map[string]bool{}
	for _, e := range cat {
		ids[e.ID] = true
	}
	with := map[string]any{}
	for _, e := range cat {
		file, _, _, _ := s.outfitNode(e.ID, false, false)
		if file == "" {
			continue
		}
		x := map[string]any{"id": e.ID, "slot": outfitSlot[e.Type], "fam": strings.TrimSuffix(path.Base(file), path.Ext(file))}
		if h := s.outfitHides(e.ID); len(h) > 0 {
			x["h"] = h
		}
		items[strings.ToLower(e.GUID)] = x
		if f, _, _, _ := s.outfitNode(e.ID, true, false); f != "" {
			fem = append(fem, e.ID)
		}
		// suits that wear their own arms and legs (suit_parts.py: undersuits with a default loadout, siblings by name)
		if e.Type == "Char_Armor_Undersuit" && s.outfitHasLoadout(e.ID) {
			var parts []any
			for _, slot := range []string{"arms", "legs"} {
				for _, p := range []string{strings.Replace(e.ID, "_suit_", "_"+slot+"_", 1), strings.Replace(e.ID, "_unified_", "_"+slot+"_", 1), replaceFirst(reSuitWord, e.ID, "_"+slot+"_")} {
					if _, rec := s.DB.ByName["EntityClassDefinition."+p]; p != e.ID && rec { // the parts have no name of their own: any record
						parts = append(parts, p)
						break
					}
				}
			}
			if len(parts) > 0 {
				with[e.ID] = parts
			}
		}
	}
	for _, ps := range with { // the parts suits wear (BUL-H4 arms and legs): their female versions too
		for _, p := range ps.([]any) {
			if f, _, _, _ := s.outfitNode(p.(string), true, false); f != "" {
				fem = append(fem, p.(string))
			}
		}
	}
	sort.Strings(fem)
	ji, _ := json.Marshal(map[string]any{"v": 1, "note": "built from your game files", "items": items, "with": with})
	jf, _ := json.Marshal(fem)
	return ji, gz(jf)
}

var reSuitWord = regexp.MustCompile(`_(suit|core|undersuit)_`)

func replaceFirst(re *regexp.Regexp, s, repl string) string {
	if loc := re.FindStringIndex(s); loc != nil {
		return s[:loc[0]] + repl + s[loc[1]:]
	}
	return s
}

func (s *Source) outfitHasLoadout(id string) bool {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return false
	}
	cs, _ := s.DB.Record(i, 3)["Components"].([]any)
	for _, c := range cs {
		if str(m(c)["_type"]) == "SEntityComponentDefaultLoadoutParams" {
			return str(m(m(c)["loadout"])["loadoutPath"]) != ""
		}
	}
	return false
}

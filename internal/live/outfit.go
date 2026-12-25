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
	"strconv"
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
	// the game's anatomy skeleton, one piece per injury part (Interlink On foot: an injured part's bones light up)
	{"m_skeleton_head", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_head.skin"},
	{"m_skeleton_torso", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_torso.skin"},
	{"m_skeleton_armL", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_armL.skin"},
	{"m_skeleton_armR", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_armR.skin"},
	{"m_skeleton_legL", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_legL.skin"},
	{"m_skeleton_legR", "Objects/Characters/Human/male_v7/body/anatomy/m_skeleton_legR.skin"},
	{"f_skeleton_head__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_head.skin"},
	{"f_skeleton_torso__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_torso.skin"},
	{"f_skeleton_armL__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_armL.skin"},
	{"f_skeleton_armR__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_armR.skin"},
	{"f_skeleton_legL__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_legL.skin"},
	{"f_skeleton_legR__f", "Objects/Characters/Human/female_v2/body/anatomy/f_skeleton_LegR.skin"},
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
func outfitStandPose(B []anim.Bone, ref map[string][3]float64, pos [][3]float32, bi [][8]int, bw [][8]float64) ([][3]float32, []anim.M4) {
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
	S := make([]anim.M4, n) // bind -> stand, per bone (where attach helpers go)
	for i := range S {
		r := R[i]
		S[i] = anim.M4{r[0], r[1], r[2], T[i][0], r[3], r[4], r[5], T[i][1], r[6], r[7], r[8], T[i][2], 0, 0, 0, 1}
	}
	return out, S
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
func (s *Source) outfitMesh(key, file string, female, pack bool, pose string) *ivo.Static {
	if st, ok := s.static[key]; ok {
		return st
	}
	r, R, t, packed := s.outfitRest(file, female, pack)
	if r == nil {
		return nil
	}
	if packed {
		s.packAttach(key, file, R, t)
	}
	pos := r.Pos
	if r.Bones != nil {
		var at map[string]any
		pos, at = poseRest(r, s.outfitPoseWorld(female, pose), s.outfitRef(female))
		if s.oattach == nil {
			s.oattach = map[string]map[string]any{}
		}
		s.oattach[key] = at
	}
	st := &ivo.Static{Pos: pos, UV: r.UV, Col: r.Col, Idx: r.Idx}
	if st.Col == nil {
		st.Col = make([][4]uint8, len(pos))
	}
	for _, g := range r.Groups {
		st.Groups = append(st.Groups, g)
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
	whole := id
	id, pose, _ := strings.Cut(id, "@") // "<piece>@aim": the piece in one of the game's own poses (Interlink On foot)
	if pose != "" && !IsPose(pose) {
		return nil, fmt.Errorf("no pose %s", pose)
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
	if s.orest == nil {
		s.orest = map[string]restInfo{}
	}
	s.orest[mesh] = restInfo{file, female, pack} // the model at rest, for the armour pack (outfitpack.go)
	if pose != "" {
		mesh += "@" + pose
	}
	st := s.outfitMesh(mesh, file, female, pack, pose)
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
	doc := map[string]any{"id": whole, "label": label, "type": typ, "mesh": mesh, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups,
		"materials": mats, "palette": palette, "wear": wear}
	for k, v := range extra {
		doc[k] = v
	}
	if at := s.oattach[mesh]; len(at) > 0 {
		doc["attach"] = at
	}
	if pose != "" && (id == "m_body" || id == "f_body__f") { // where the hands' weapon bones are in the pose (Interlink puts the gun there)
		if PW := s.outfitPoseWorld(female, pose); PW != nil {
			at := map[string]any{}
			for n, w := range PW {
				ln := strings.ToLower(n)
				if strings.Contains(ln, "weapon") || strings.Contains(ln, "hand") && !strings.Contains(ln, "finger") {
					at[n] = w[:]
				}
			}
			doc["bones"] = at
		}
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

// outfitPoses: the game's own clips the pieces can be built in (id "<piece>@<pose>"), frame 0. Interlink On foot:
// "aim" = standing ready with a rifle (the pistol's own stand idle is only an additive layer), "idle" = the character select screen's standing idle.
var outfitPoses = map[string]struct{ dba, clip, fdba, odba, oclip, ofdba string }{
	"aim": {"Animations/Characters/Human/male_v7/weapons/stocked/locomotion/stand.dba", "stocked_alerted_stand_idle_01",
		"Animations/Characters/Human/female_v2/weapons/stocked/locomotion/stand.dba", "", "", ""},
	"idle": {"Animations/Characters/Human/male_v7/character_select_screen.dba", "char_customizer_stand_idle_01",
		"Animations/Characters/Human/female_v2/character_select_screen.dba", "", "", ""},
	// the pistol's stand idle is only an upper-body layer; its melee clip starts from the full-body pistol-ready stance
	"pistol": {"Animations/Characters/Human/male_v7/weapons/pistol/melee.dba", "pistol_alerted_stand_melee_01",
		"Animations/Characters/Human/female_v2/weapons/pistol/melee.dba", "", "", ""},
	// launchers (the weapon's animation database tags it "shouldered": Animus, Kahix, boomtube, grenade launcher…)
	"shoulder": {"Animations/Characters/Human/male_v7/weapons/shouldered/locomotion/stand.dba", "shouldered_alerted_stand_idle_01",
		"Animations/Characters/Human/female_v2/weapons/shouldered/locomotion/stand.dba", "", "", ""},
	// the Vendetta ("heavyhip"): the superheavy armour's own set, a loose clip
	"hmg": {"Animations/Characters/Human/male_v7/locomotion_sets/superheavy_hmg/idle/superheavy_hmg_stand_idle_3p_01.caf", "superheavy_hmg_stand_idle_3p_01",
		"Animations/Characters/Human/female_v2/locomotion_sets/superheavy_hmg/idle/superheavy_hmg_stand_idle_3p_01.caf", "", "", ""},
}

// IsPose: p is one of the game poses a piece can be built in (<id>@<pose>): a stance, or a frame of drawing a
// weapon into it (draw-<stance>.<0…4>)
func IsPose(p string) bool {
	p, _ = splitGrip(p) // "<stance>~<gun>": the stance with the left hand on that gun's grip (grip.go)
	if _, ok := outfitPoses[p]; ok {
		return true
	}
	_, _, ok := drawPose(p)
	return ok
}

// the game's draw clips per stance (select_deselect.dba; the Vendetta's own set has only its holster clip, played
// backwards). "add" clips hold each bone's turn relative to the stance; the pistol's is an upper-body clip.
var drawClips = map[string]struct {
	dba, clip, fdba string
	add, reverse    bool
}{
	"aim": {"Animations/Characters/Human/male_v7/weapons/select_deselect.dba", "stocked_alerted_stand_select_back_add",
		"Animations/Characters/Human/female_v2/weapons/select_deselect.dba", true, false},
	"pistol": {"Animations/Characters/Human/male_v7/weapons/select_deselect.dba", "pistol_alerted_stand_select_upperbody_01",
		"Animations/Characters/Human/female_v2/weapons/select_deselect.dba", false, false},
	"shoulder": {"Animations/Characters/Human/male_v7/weapons/select_deselect.dba", "shouldered_alerted_stand_select_back_add",
		"Animations/Characters/Human/female_v2/weapons/select_deselect.dba", true, false},
	"hmg": {"Animations/Characters/Human/male_v7/locomotion_sets/superheavy_hmg/select_deselect/superheavy_hmg_stand_deselect_01_3p_add.caf", "superheavy_hmg_stand_deselect_01_3p_add",
		"Animations/Characters/Human/female_v2/locomotion_sets/superheavy_hmg/select_deselect/superheavy_hmg_stand_deselect_01_3p_add.caf", true, true},
}

// DrawFrames: how many frames of a draw a piece is built in (draw-<stance>.0 … .DrawFrames-1)
const DrawFrames = 5

// drawPose: "draw-aim.3" -> "aim", 3
func drawPose(p string) (string, int, bool) {
	rest, ok := strings.CutPrefix(p, "draw-")
	if !ok {
		return "", -1, false
	}
	st, ks, ok := strings.Cut(rest, ".")
	if _, have := drawClips[st]; !ok || !have {
		return "", -1, false
	}
	k, err := strconv.Atoi(ks)
	if err != nil || k < 0 || k >= DrawFrames {
		return "", -1, false
	}
	return st, k, true
}

// drawPoseWorld: a frame of drawing a weapon: the stance with the game's draw clip at that point on top
func (s *Source) drawPoseWorld(female bool, pose string) map[string]anim.M4 {
	st, k, ok := drawPose(pose)
	if !ok {
		return nil
	}
	P, D := outfitPoses[st], drawClips[st]
	key := pose + "/m"
	body, dba, ddba := outfitBodies[0].skin, P.dba, D.dba
	if female {
		key, body = pose+"/f", outfitBodies[4].skin
		if P.fdba != "" && s.read(P.fdba) != nil {
			dba = P.fdba
		}
		if D.fdba != "" && s.read(D.fdba) != nil {
			ddba = D.fdba
		}
	}
	if w, ok := s.opose[key]; ok {
		return w
	}
	if s.opose == nil {
		s.opose = map[string]map[string]anim.M4{}
	}
	s.opose[key] = nil
	clipOf := func(f, c string) map[uint32]*anim.Track {
		b := s.read(f)
		if b == nil {
			return nil
		}
		A, err := anim.ReadDBA(b, f)
		if err != nil {
			return nil
		}
		return anim.Pick(A, c)
	}
	base, draw := clipOf(dba, P.clip), clipOf(ddba, D.clip)
	bs := s.read(body)
	if base == nil || draw == nil || bs == nil {
		log.Printf("live: draw pose %s: missing clip or body", pose)
		return nil
	}
	rig, err := anim.NewRig(bs)
	if err != nil {
		return nil
	}
	posed := func(R *anim.Rig) []anim.M4 {
		bt, dt := R.Tracks(base), R.Tracks(draw)
		end := anim.End(dt)
		f := end * float64(k) / float64(DrawFrames-1)
		if D.reverse {
			f = end - f
		}
		if D.add {
			return R.WorldAdd(bt, dt, 0, f, false)
		}
		tr := map[int]*anim.Track{}
		for i, t := range bt {
			if len(t.Rot) > 0 {
				tr[i] = &anim.Track{Rot: [][4]float64{anim.RotAt(t, 0)}, RT: []float64{0}}
			}
		}
		for i, t := range dt {
			if len(t.Rot) > 0 {
				tr[i] = &anim.Track{Rot: [][4]float64{anim.RotAt(t, f)}, RT: []float64{0}}
			}
		}
		return R.World(tr, 0)
	}
	W := posed(rig)
	out := map[string]anim.M4{}
	for i, b := range rig.B {
		if _, dup := out[b.Name]; !dup {
			out[b.Name] = W[i]
		}
	}
	s.weaponBonesBy(female, posed, out)
	s.opose[key] = out
	return out
}

// outfitPoseWorld: every body bone's world matrix in a pose: the default body's rig posed by the clip. Pieces are
// skinned by bone name against it, so armour that carries only some of the bones still moves with the body.
func (s *Source) outfitPoseWorld(female bool, pose string) map[string]anim.M4 {
	if base, cls := splitGrip(pose); cls != "" {
		return s.gripPoseWorld(female, pose, base, cls)
	}
	if strings.HasPrefix(pose, "draw-") {
		return s.drawPoseWorld(female, pose)
	}
	P, ok := outfitPoses[pose]
	if pose == "" || !ok {
		return nil
	}
	k := pose + "/m"
	body, dba := outfitBodies[0].skin, P.dba
	if female {
		k, body = pose+"/f", outfitBodies[4].skin
		if P.fdba != "" && s.read(P.fdba) != nil {
			dba = P.fdba
		}
	}
	if w, ok := s.opose[k]; ok {
		return w
	}
	if s.opose == nil {
		s.opose = map[string]map[string]anim.M4{}
	}
	s.opose[k] = nil
	bs, db := s.read(body), s.read(dba)
	if bs == nil || db == nil {
		return nil
	}
	rig, err := anim.NewRig(bs)
	if err != nil {
		return nil
	}
	A, err := anim.ReadDBA(db, dba)
	if err != nil {
		return nil
	}
	clip := anim.Pick(A, P.clip)
	if clip == nil {
		log.Printf("live: pose %s: no clip %s in %s", pose, P.clip, dba)
		return nil
	}
	// rotations only: a pose keeps the body's own bone lengths (and the clip's position keys can sit in another space)
	tr := rig.Tracks(clip)
	if P.oclip != "" { // an upper-body layer over the base: its bones replace the base's
		od := P.odba
		if female && P.ofdba != "" && s.read(P.ofdba) != nil {
			od = P.ofdba
		}
		if ob := s.read(od); ob != nil {
			if OA, err := anim.ReadDBA(ob, od); err == nil {
				if oc := anim.Pick(OA, P.oclip); oc != nil {
					for i, t := range rig.Tracks(oc) {
						tr[i] = t
					}
				}
			}
		}
	}
	for i, t := range tr {
		tr[i] = &anim.Track{Rot: t.Rot, RT: t.RT}
	}
	W := rig.World(tr, 0)
	out := map[string]anim.M4{}
	for i, b := range rig.B {
		if _, dup := out[b.Name]; !dup {
			out[b.Name] = W[i]
		}
	}
	s.weaponBones(female, clip, out)
	s.opose[k] = out
	return out
}

// gripPoseWorld: the stance (or draw frame) with the left hand brought to the gun's grip (grip.go). In a draw the hand
// gets there as the gun does: none of the way at the first frame, all of it at the last (the stance itself).
func (s *Source) gripPoseWorld(female bool, pose, base, cls string) map[string]anim.M4 {
	k := pose + "/m"
	if female {
		k = pose + "/f"
	}
	if w, ok := s.opose[k]; ok {
		return w
	}
	if s.opose == nil {
		s.opose = map[string]map[string]anim.M4{}
	}
	s.opose[k] = nil
	PW := s.outfitPoseWorld(female, base)
	if PW == nil {
		return nil
	}
	out := make(map[string]anim.M4, len(PW))
	for n, M := range PW {
		out[n] = M
	}
	w := 1.0
	if _, f, ok := drawPose(base); ok {
		u := float64(f) / float64(DrawFrames-1)
		w = u * u
	}
	s.gripIK(female, out, cls, w)
	s.opose[k] = out
	return out
}

// the full player skeleton (the body skin has 84 of its 220 bones): the weapon bones a gun in hand hangs from
// (RightWeaponBone: the body's weapon_attach_hand_right port) and the IK targets, posed by the same clip
var fullSkeleton = [2]string{"Objects/Characters/Human/male_v7/export/bhm_skeleton_v7.chr", "Objects/Characters/Human/female_v2/export/bhf_skeleton_v2.chr"}

// weaponBones adds the full skeleton's weapon bones to a pose, each kept where it sits relative to its nearest
// ancestor the body has (so they follow the body's own bone lengths, as the pieces do)
func (s *Source) weaponBones(female bool, clip map[uint32]*anim.Track, out map[string]anim.M4) {
	if clip == nil {
		return
	}
	s.weaponBonesBy(female, func(R *anim.Rig) []anim.M4 {
		tr := R.Tracks(clip)
		for i, t := range tr {
			if t != nil {
				tr[i] = &anim.Track{Rot: t.Rot, RT: t.RT}
			}
		}
		return R.World(tr, 0)
	}, out)
}

// weaponBonesBy: as weaponBones, the full skeleton posed by any function
func (s *Source) weaponBonesBy(female bool, posed func(*anim.Rig) []anim.M4, out map[string]anim.M4) {
	f := fullSkeleton[0]
	if female {
		f = fullSkeleton[1]
	}
	b := s.read(f)
	if b == nil {
		return
	}
	R, err := anim.NewRig(b)
	if err != nil {
		return
	}
	W := posed(R)
	for i, bn := range R.B {
		ln := strings.ToLower(bn.Name)
		if _, have := out[bn.Name]; have || !strings.Contains(ln, "weapon") {
			continue
		}
		// parents come from the file: at most len(R.B) steps, a loop finds nothing (stress test 12-20)
		a := bn.Parent
		for steps := 0; a >= 0 && a < len(R.B); steps++ {
			if _, ok := out[R.B[a].Name]; ok {
				break
			}
			if steps >= len(R.B) {
				a = -1
				break
			}
			a = R.B[a].Parent
		}
		if a < 0 || a >= len(R.B) {
			continue
		}
		out[bn.Name] = anim.Mul(out[R.B[a].Name], anim.Mul(anim.Inv(W[a]), W[i]))
	}
}

// outfitPosed: linear-blend skinning of a piece into a pose: each of its bones goes where the body's bone of that name
// is (S = W_posed · W_bind⁻¹); a bone the body lacks follows its parent.
func outfitPosed(B []anim.Bone, PW map[string]anim.M4, pos [][3]float32, bi [][8]int, bw [][8]float64) ([][3]float32, []anim.M4) {
	S := make([]anim.M4, len(B))
	for j, b := range B {
		if W, ok := PW[b.Name]; ok {
			S[j] = anim.Mul(W, anim.Inv(anim.QMat(b.QW, b.TW)))
		} else if b.Parent >= 0 && b.Parent < j {
			S[j] = S[b.Parent]
		} else {
			S[j] = anim.Ident()
		}
	}
	p := anim.Skin(S, pos, bi, bw)
	out := make([][3]float32, len(p))
	for i, v := range p {
		out[i] = [3]float32{float32(v[0]), float32(v[1]), float32(v[2])}
	}
	return out, S
}

// packAttach: a backpack's own holster helpers (its model's *_attach* nodes: wep_stocked_attach_2/3_override,
// gadget_attach_1_override; every backpack has its own), placed where the pack sits on the standing body. With a
// backpack on, a rifle on the back hangs from the pack's helpers, not the core armour's (KinaImma 12-20).
func (s *Source) packAttach(key, file string, R m3, t [3]float64) {
	nodes := map[string]anim.M4{}
	s.fpsNodes(file, nodes)
	P := anim.M4{R[0], R[1], R[2], t[0], R[3], R[4], R[5], t[1], R[6], R[7], R[8], t[2], 0, 0, 0, 1}
	at := map[string]any{}
	for n, W := range nodes {
		if !strings.Contains(n, "attach") {
			continue
		}
		w := anim.Mul(P, W)
		r := make([]float64, 16)
		for i, v := range w {
			r[i] = math.Round(v*1e5) / 1e5
		}
		at[n] = r
	}
	if len(at) == 0 {
		return
	}
	if s.oattach == nil {
		s.oattach = map[string]map[string]any{}
	}
	s.oattach[key] = at
}

package live

// Ships shown deployed and able to fold (Ether Link 3), a Go port of m3d-proto's pose.py, pose_anim.py and skin_parts.py:
//   - the hull is built at a pose taken from the game's own animation (Hull A/B/C cargo spines unfolded; the Railen at the
//     start of its landing deploy, i.e. flight mode);
//   - ship.anim = {name, frames, nodes: {node: F x 12}, labels?}: per frame D = W(t)·W_built⁻¹ for each moving node, played by
//     the viewer's Fold up / Unfold (t = 1 is always the built pose);
//   - skinned loadout parts (Hull C's folding struts and central walkway, .cdf rigs) are built at their own clip's last frame
//     (deployed) and move per bone with ship.skin[<mesh>] = {span, frames, bones}, inside span of the Fold / Unfold timeline.
// Which clip each ship plays is a hand-made rule (the game picks it from mission/landing logic, not from the record).

import (
	"fmt"
	"log"
	"path"
	"strconv"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

type foldSpec struct {
	clip    string   // clip name, or a path tail ("hull_b/cargo_deploy.caf") for a loose .caf
	name    string   // name the app shows/stores (default: clip)
	reverse bool     // built at the clip's start (the Railen's flight mode): frames run end -> start
	labels  []string // button text when [built pose shown, other end shown]; nil = Fold up / Unfold
}

var foldAnims = map[string]foldSpec{
	"MISC_Hull_A": {clip: "misc_hull_a_cargo_deploy"},
	"MISC_Hull_B": {clip: "hull_b/cargo_deploy.caf", name: "hull_b_cargo_deploy.caf"},
	"MISC_Hull_C": {clip: "misc_hull_c_cargo_deploy"},
	"GAMA_Railen": {clip: "gama_railen_landing_deploy", reverse: true, labels: []string{"Landing mode", "Flight mode"}},
}

const foldFrames = 32

// foldSpec: a ship's fold clip. The four above are hand-picked (Hull A, B and the Railen have no fragment that names
// theirs). Any other ship whose Mannequin database has a Body/Deploy fragment (Hull C's kind: the whole hull changes
// shape) folds with that clip, so a new ship like it needs no update (12-19 survey: only Hull C has one on LIVE 5.0).
func (s *Source) foldSpec(id string) (foldSpec, bool) {
	if f, ok := foldAnims[id]; ok {
		return f, true
	}
	s.foldMu.Lock()
	defer s.foldMu.Unlock()
	if s.foldRule == nil {
		s.foldRule = map[string]*foldSpec{}
	}
	if f, ok := s.foldRule[id]; ok {
		if f == nil {
			return foldSpec{}, false
		}
		return *f, true
	}
	var spec *foldSpec
	for _, f := range s.adbFragments(id, func(t string) bool { return t == "body" }) {
		tag, rest, _ := strings.Cut(f, ": ")
		fs := strings.Fields(rest)
		if strings.EqualFold(tag, "Body/Deploy") && len(fs) == 2 && fs[1] == "x1" {
			spec = &foldSpec{clip: fs[0]}
			break
		}
	}
	s.foldRule[id] = spec
	if spec == nil {
		return foldSpec{}, false
	}
	return *spec, true
}

type rigPart struct {
	item, cdf, port, path string
	place                 [16]float64
	anchor                any
}

// findClip: a clip by name in any spaceship animation database, or a loose .caf of that name.
func (s *Source) findClip(clip string) *clipRef {
	base := strings.ToLower(clip)
	if !strings.HasSuffix(base, ".caf") {
		base += ".caf"
	}
	if strings.Contains(base, "/") { // a loose .caf by its path tail
		for i := range s.A.Entries {
			n := strings.ToLower(strings.ReplaceAll(s.A.Entries[i].Name, "\\", "/"))
			if strings.HasSuffix(n, "/"+base) {
				if b, err := s.A.Read(&s.A.Entries[i]); err == nil {
					return &clipRef{data: b, name: strings.ReplaceAll(strings.TrimPrefix(n, "data/"), "/", "__"), clip: path.Base(base)}
				}
			}
		}
		return nil
	}
	if d := s.cafIndex()[base]; d != "" {
		if b := s.read(d); b != nil {
			return &clipRef{data: b, name: d, clip: base}
		}
	}
	for i := range s.A.Entries {
		n := strings.ReplaceAll(s.A.Entries[i].Name, "\\", "/")
		if strings.EqualFold(path.Base(n), base) {
			if b, err := s.A.Read(&s.A.Entries[i]); err == nil {
				return &clipRef{data: b, name: strings.ToLower(strings.ReplaceAll(strings.TrimPrefix(n, "Data/"), "/", "__")), clip: base}
			}
		}
	}
	return nil
}

func (s *Source) foldRig(id string) (*nodeRig, []anim.M4, error) {
	spec, ok := s.foldSpec(id)
	if !ok {
		return nil, nil, nil
	}
	in := s.Info(id)
	cga := s.read(str(in["geo"]))
	if cga == nil {
		return nil, nil, fmt.Errorf("no hull geometry")
	}
	cr := s.findClip(spec.clip)
	if cr == nil {
		return nil, nil, fmt.Errorf("clip %s not found", spec.clip)
	}
	nr, err := newNodeRig(cga, cr)
	if err != nil {
		return nil, nil, err
	}
	o, nn, _, _ := ivo.NodeTable(cga)
	W := make([]anim.M4, nn)
	for i := range W {
		W[i] = h3x4(cga, o+64+i*208)
	}
	return nr, W, nil
}

// livePose: the node world matrices the hull is built at (pose.py: the clip's last keys; the first for a reversed ship),
// only nodes that move. Falls back to the shipped pose file when the clip can't be read.
func (s *Source) livePose(id string) {
	spec, ok := s.foldSpec(id)
	if !ok {
		return
	}
	nr, W, err := s.foldRig(id)
	if err != nil || nr == nil || len(nr.tr) == 0 {
		log.Printf("live: %s pose: %v (using the shipped pose)", id, err)
		return
	}
	f := nr.end
	if spec.reverse {
		f = 0
	}
	P := nr.world(f)
	pose := map[int][12]float64{}
	for i := range P {
		if maxAbs(P[i], W[i]) > 1e-4 {
			var t [12]float64
			copy(t[:], P[i][:12])
			pose[i] = t
		}
	}
	if s.Poses == nil {
		s.Poses = map[string]map[int][12]float64{}
	}
	s.Poses[id] = pose
}

// foldAnim adds ship.anim and the ship's skinned parts (see the top of this file).
func (s *Source) foldAnim(id string, ship map[string]any, parts *[]map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("live: %s fold animation skipped: %v", id, r)
		}
	}()
	spec, ok := s.foldSpec(id)
	if !ok {
		return
	}
	nr, W, err := s.foldRig(id)
	if err != nil || nr == nil {
		log.Printf("live: %s fold animation: %v", id, err)
		return
	}
	B := make([]anim.M4, len(W))
	copy(B, W)
	for k, m := range s.Poses[id] {
		if k < len(B) {
			var t anim.M4
			copy(t[:12], m[:])
			t[15] = 1
			B[k] = t
		}
	}
	Binv := make([]anim.M4, len(B))
	for i := range B {
		Binv[i] = anim.Inv(B[i])
	}
	frames := make([][]anim.M4, foldFrames)
	for i := range frames {
		frames[i] = nr.world(nr.end * float64(i) / float64(foldFrames-1))
	}
	if spec.reverse {
		for i, j := 0, len(frames)-1; i < j; i, j = i+1, j-1 {
			frames[i], frames[j] = frames[j], frames[i]
		}
	}
	nodes := map[string]any{}
	for i := 0; i < nr.nn; i++ {
		D := make([]anim.M4, foldFrames)
		for k := range D {
			D[k] = anim.Mul(frames[k][i], Binv[i])
		}
		if !isIdent(D) {
			nodes[strconv.Itoa(i)] = flat(D)
		}
	}
	nm := spec.name
	if nm == "" {
		nm = spec.clip
	}
	a := map[string]any{"name": nm, "frames": foldFrames, "nodes": nodes}
	if spec.labels != nil {
		a["labels"] = []any{spec.labels[0], spec.labels[1]}
	}
	ship["anim"] = a
	// skinned parts
	skin := map[string]any{}
	if sk, ok := ship["skin"].(map[string]any); ok {
		skin = sk
	}
	built := map[string]map[string]any{}
	shipMats, _ := ship["materials"].([]map[string]any)
	s.shipPal = ship["palette"]
	for _, rp := range s.rigs {
		it := built[rp.cdf]
		if it == nil {
			var err error
			it, err = s.rigPartMesh(rp, shipMats, skin)
			if err != nil {
				log.Printf("live: %s rigged part %s: %v", id, rp.item, err)
				built[rp.cdf] = map[string]any{}
				continue
			}
			built[rp.cdf] = it
		}
		if len(it) == 0 {
			continue
		}
		x := map[string]any{}
		for k, v := range it {
			x[k] = v
		}
		pl := make([]any, 16)
		for col := 0; col < 4; col++ {
			for row := 0; row < 4; row++ {
				pl[col*4+row] = rp.place[row*4+col]
			}
		}
		x["id"], x["item"], x["port"], x["path"], x["place"], x["skinned"] = rp.port+"/"+rp.port, rp.item, rp.port, rp.path, pl, true
		if rp.anchor != nil {
			x["anchor"] = rp.anchor
		}
		*parts = append(*parts, x)
	}
	if len(skin) > 0 {
		ship["skin"] = skin
	}
}

// rigPartMesh: one skinned part built at its deploy clip's last frame, with its per-bone moves.
func (s *Source) rigPartMesh(rp rigPart, shipMats []map[string]any, skin map[string]any) (map[string]any, error) {
	G, err := s.rigGearAt(rp.cdf, nil, true)
	if err != nil {
		return nil, err
	}
	s.meshes[G.id] = em3c(G.st, nil)
	fr := G.frames(G.end)
	var bones []any
	seen := map[int]bool{}
	for v, b := range G.main {
		if b < 0 || seen[b] || b >= G.nb {
			continue
		}
		seen[b] = true
		D := make([]anim.M4, len(fr))
		for k := range D {
			D[k] = fr[k][b]
		}
		if isIdent(D) {
			continue
		}
		n := 0
		for v+n < len(G.main) && G.main[v+n] == b {
			n++
		}
		bones = append(bones, []any{v, n, flat(D)})
	}
	span := []any{0, 1}
	if strings.Contains(strings.ToLower(rp.cdf), "strut") {
		span = []any{0.5, 1} // struts stand up after the spine has unfolded
	}
	skin[G.id] = map[string]any{"span": span, "frames": len(fr), "bones": bones}
	mats := G.mats
	if sameNames(mats, shipMats) || len(mats) == 0 {
		mats = shipMats
	}
	groups := make([]any, len(G.st.Groups))
	for i, g := range G.st.Groups {
		groups[i] = []any{g[0], g[1], g[2]}
	}
	in := s.Info(rp.item)
	pal := in["palette"]
	if pal == nil {
		pal = s.shipPal
	}
	return map[string]any{"mesh": G.id, "nv": len(G.st.Pos), "ni": len(G.st.Idx), "groups": groups, "materials": mats, "palette": pal, "wear": orZero(in["wear"])}, nil
}

// PoseFor: the live pose of a folding ship (testing).
func (s *Source) PoseFor(id string) map[int][12]float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.livePose(id)
	return s.Poses[id]
}

// staticRigs: the skinned (.cdf) loadout parts of a ship that doesn't fold, drawn in their bind pose. Before 2.x these
// were only built for the folding ships, so 60 parts went missing: the Hornet Mk II's and F7C's main engines, the
// Flex's thrusters, the Reliant's nozzles, the M50, Merlin/P-72, Buccaneer, Cutter and Corsair main thrusters, the
// Gladiator's joints, the Talon's glass, the Prospector's drill arm (KinaImma, 2026-12-06).
func (s *Source) staticRigs(id string, ship map[string]any, parts *[]map[string]any) {
	if _, ok := s.foldSpec(id); ok || len(s.rigs) == 0 || s.intMode {
		return
	}
	have := map[string]bool{}
	for _, p := range *parts {
		have[strings.ToLower(str(p["path"]))] = true
	}
	shipMats, _ := ship["materials"].([]map[string]any)
	built := map[string]map[string]any{}
	for _, rp := range s.rigs {
		if have[strings.ToLower(rp.path)] {
			continue
		}
		it, done := built[rp.cdf]
		if !done {
			st, mats, ok := s.skinBind(rp.cdf)
			if !ok {
				log.Printf("live: %s skinned part %s: no geometry", id, rp.item)
				built[rp.cdf] = nil
				continue
			}
			key := "rig_" + reSafeKey.ReplaceAllString(strings.ToLower(strings.TrimSuffix(path.Base(rp.cdf), path.Ext(rp.cdf))), "_")
			s.meshes[key] = em3c(st, nil)
			s.static[key] = st
			groups := make([]any, len(st.Groups))
			for i, g := range st.Groups {
				groups[i] = []any{g[0], g[1], g[2]}
			}
			in := s.Info(rp.item)
			var useMats any = mats
			if im, ok := in["materials"].([]map[string]any); ok && len(im) > 0 {
				useMats = im
			} else if len(mats) == 0 || sameNames(mats, shipMats) {
				useMats = shipMats
			}
			pal := in["palette"]
			if pal == nil {
				pal = ship["palette"]
			}
			it = map[string]any{"mesh": key, "nv": len(st.Pos), "ni": len(st.Idx), "groups": groups, "materials": useMats, "palette": pal, "wear": orZero(in["wear"])}
			built[rp.cdf] = it
		}
		if it == nil {
			continue
		}
		x := map[string]any{}
		for k, v := range it {
			x[k] = v
		}
		x["id"], x["item"], x["port"], x["path"], x["place"] = rp.port+"/"+rp.path, rp.item, rp.port, rp.path, colMajor(rp.place)
		if rp.anchor != nil {
			x["anchor"] = rp.anchor
		}
		*parts = append(*parts, x)
	}
}

// FoldClip (tools): the clip a ship folds with, by hand or by rule.
func (s *Source) FoldClip(id string) (string, bool) {
	f, ok := s.foldSpec(id)
	return f.clip, ok
}

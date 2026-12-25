package live

// Landing gear (Ether Link 3), a Go port of m3d-proto's pull_gear.py + gear_parts.py:
// VehicleComponentParams.landingSystem -> VehicleLandingGearSystem.gears: each gear's hull bone and model (.cdf rig: .chr
// skeleton + CA_SKIN skin, or a rigid .cga). The ship's Mannequin ADB names the clips its Landing_Gear/Deploy fragment
// plays; each model's .chrparams maps a clip name to a .caf inside an animation database (.dba). The hull's own .chrparams
// gives the gear-bay doors' clip.
//   - each gear mesh is built at its clip's first frame (retracted), vertices sorted by their main bone (rig) or node (.cga);
//   - ship.skin[<mesh>] = {tl: "gear", span, frames, bones: [[first vertex, count, F x 12]]}: per frame the bone's move
//     from the retracted pose, D(t) = S(t)·S(0)⁻¹ in the gear's own space;
//   - ship.gear = {frames, labels, nodes: {hull node: F x 12}, len}: the hull's doors, D(t) = W(t)·W(0)⁻¹;
//   - one part per gear (gear: true), placed on its hull bone and anchored to it.

import (
	"bytes"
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
	"sccompanion/internal/mtl"
)

const gearFrames = 24

type chrParams struct {
	clips map[string]string // lower name -> caf path
	dbas  []string
	wild  []string
}

func (s *Source) chrparams(model string) *chrParams {
	stem := strings.TrimSuffix(model, path.Ext(model))
	b := s.read(stem + ".chrparams")
	if b == nil {
		return nil
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil
	}
	cp := &chrParams{clips: map[string]string{}}
	fp := ""
	for _, a := range x.Descend("Animation") {
		n, p := a.S("name"), strings.ReplaceAll(a.S("path"), "\\", "/")
		switch {
		case n == "#filepath":
			fp = p
		case n == "$TracksDatabase":
			cp.dbas = append(cp.dbas, p)
		case strings.HasPrefix(n, "$"):
		case n == "*":
			cp.wild = append(cp.wild, fp)
		default:
			if _, ok := cp.clips[strings.ToLower(n)]; !ok {
				if fp != "" && !strings.Contains(p, "/") {
					p = fp + "/" + p
				}
				cp.clips[strings.ToLower(n)] = p
			}
		}
	}
	return cp
}

type clipRef struct {
	data []byte // the database (or lone .caf)
	name string // file name, for a lone .caf
	clip string // .caf base name
}

// keepClip: the first of the deploy clip names this model maps, and the database that holds it.
func (s *Source) keepClip(cp *chrParams, names []string) *clipRef {
	if cp == nil {
		return nil
	}
	var cand []string
	for _, n := range names {
		if c, ok := cp.clips[strings.ToLower(n)]; ok {
			cand = append(cand, c)
		}
	}
	for _, n := range names {
		for _, w := range cp.wild {
			cand = append(cand, w+"/"+n+".caf")
		}
	}
	for _, caf := range cand {
		base := path.Base(caf)
		for _, d := range cp.dbas {
			b := s.read(d)
			if b != nil && bytes.Contains(bytes.ToLower(b), []byte(strings.ToLower(base))) {
				return &clipRef{data: b, name: d, clip: base}
			}
		}
		if b := s.read(caf); b != nil {
			return &clipRef{data: b, name: strings.ReplaceAll(caf, "/", "__"), clip: base}
		}
		if d := s.cafIndex()[strings.ToLower(base)]; d != "" {
			if b := s.read(d); b != nil {
				return &clipRef{data: b, name: d, clip: base}
			}
		}
	}
	return nil
}

var reCafName = regexp.MustCompile(`[\w/\\.]{4,}\.caf`)

// cafIndex: clip file name -> the spaceship animation database holding it (for .chrparams that don't name theirs)
func (s *Source) cafIndex() map[string]string {
	if s.cafIdx != nil {
		return s.cafIdx
	}
	s.cafIdx = map[string]string{}
	for i := range s.A.Entries {
		e := &s.A.Entries[i]
		n := strings.ToLower(strings.ReplaceAll(e.Name, "\\", "/"))
		if !strings.HasPrefix(n, "data/animations/spaceships") || !strings.HasSuffix(n, ".dba") {
			continue
		}
		b, err := s.A.Read(e)
		if err != nil {
			continue
		}
		for _, x := range reCafName.FindAll(b, -1) {
			k := strings.ToLower(path.Base(strings.ReplaceAll(string(x), "\\", "/")))
			if _, ok := s.cafIdx[k]; !ok {
				s.cafIdx[k] = strings.TrimPrefix(strings.ReplaceAll(e.Name, "\\", "/"), "Data/")
			}
		}
	}
	return s.cafIdx
}

// deployNames: the animation names the ship's Mannequin Landing_Gear / Deploy fragments play, and the wings' fold for
// landing. A name starting with "~" is a clip played backwards (see wingFold).
func (s *Source) deployNames(id string, C map[string]map[string]any) []string {
	adb := str(C["SAnimationControllerParams"]["AnimationDatabase"])
	if adb == "" {
		return nil
	}
	b := s.read("Animations/Mannequin/ADB/" + strings.ReplaceAll(adb, "\\", "/"))
	if b == nil {
		return nil
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil
	}
	ownWings := s.wingsButton(id)
	var out []string
	seen := map[string]bool{}
	var walk func(e *mtl.El)
	walk = func(e *mtl.El) {
		// the landing gear's Deploy, and the wings' Retract: ships whose wings fold for landing in a fragment of their own
		// fold them as the gear comes down (KinaImma, 2026-12-06/07)
		want := map[string]string{"landing_gear": "Deploy", "wings": "Retract"}[strings.ToLower(e.Tag)]
		if want == "Retract" && ownWings {
			want = "" // the Corsair: its wings have a button of their own (openings.json)
		}
		if want != "" {
			for _, fr := range append([]*mtl.El{e}, e.Descend("Fragment")...) {
				if fr.Tag != "Fragment" || fr.S("FragTags") != want {
					continue
				}
				for _, a := range fr.Descend("Animation") {
					sp := a.S("speed")
					if sp == "" {
						sp = "1"
					}
					n := a.S("name")
					if want == "Retract" {
						if n = wingFold(n, sp); n == "" {
							continue
						}
					} else if sp == "-1" {
						continue
					}
					if n != "" && !seen[n] {
						seen[n] = true
						out = append(out, n)
					}
				}
			}
		}
		for _, k := range e.Kids {
			walk(k)
		}
	}
	walk(x)
	return out
}

// wingFold: the clip that folds the wings for landing, read as the Wings / Retract fragment plays it: forwards as listed
// (Aurora Mk II, Scorpius, Vanguard: *_wings_retract; Reliant: misc_reliant_wings_deploy, which starts at the flight pose,
// wings upright, and ends level for landing), or "~" + the clip, run backwards, for speed -1 (Fury: Wings_Deploy, so
// gear-up is the clip's end, the wings spread as in KinaImma's picture, and gear-down its first frame, folded). The ship
// models are built in the landed pose, so this also sets the flight pose. Empty name: "".
func wingFold(n, speed string) string {
	switch {
	case n == "":
		return ""
	case speed == "-1":
		return "~" + n
	}
	return n
}

// wingsButton: the ship's wings fold with a button of their own, not the gear (a reviewed "Wings" special in
// openings.json: the Corsair, whose wing clips are named the other way round, KinaImma 2026-12-07).
func (s *Source) wingsButton(id string) bool {
	for _, sp := range s.Specials {
		if strings.EqualFold(sp.Label, "Wings") && sp.Model == "hull" {
			for _, x := range sp.Ships {
				if x == id {
					return true
				}
			}
		}
	}
	return false
}

// forwardOnly: the names without the ones played backwards (gear parts only play their own clips forwards).
func forwardOnly(names []string) []string {
	var out []string
	for _, n := range names {
		if !strings.HasPrefix(n, "~") {
			out = append(out, n)
		}
	}
	return out
}

// clipFolds: whether a hull clip brings the ship's moving parts in towards its centre line (wings folding): the widest
// sideways reach (game X) of the nodes the clip moves is smaller at its end than at its start, by over 5 %.
func (s *Source) clipFolds(C map[string]map[string]any, clip string) bool {
	g := m(m(C["SGeometryResourceParams"]["Geometry"])["Geometry"])
	geo := strings.ReplaceAll(str(m(g["Geometry"])["path"]), "\\", "/")
	if geo == "" || strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		return false
	}
	cga, cp := s.read(geo), s.chrparams(geo)
	if cga == nil || cp == nil {
		return false
	}
	cr := s.keepClip(cp, []string{clip})
	if cr == nil {
		return false
	}
	nr, err := newNodeRig(cga, cr)
	if err != nil || len(nr.tr) == 0 || nr.end <= 0 {
		return false
	}
	A, B := nr.world(0), nr.world(nr.end)
	span := func(W []anim.M4, moving []int) float64 {
		x := 0.0
		for _, i := range moving {
			x = math.Max(x, math.Abs(W[i][3]))
		}
		return x
	}
	var moving []int
	for i := range A {
		if i < len(B) && maxAbs(A[i], B[i]) > 1e-3 {
			moving = append(moving, i)
		}
	}
	if len(moving) == 0 {
		return false
	}
	a, b := span(A, moving), span(B, moving)
	return a > 0 && b < a*0.95
}

/* ---------------- rigid (.cga) node animation ---------------- */

type nodeRig struct {
	nn  int
	L   []anim.M4
	INV []anim.M4
	par []int
	tr  map[int]*anim.Track
	end float64
}

func h3x4(b []byte, o int) anim.M4 {
	var m anim.M4
	for i := 0; i < 12; i++ {
		m[i] = ivo.F32(b, o+4*i)
	}
	m[15] = 1
	return m
}

func maxAbs(a, b anim.M4) float64 {
	d := 0.0
	for i := range a {
		d = math.Max(d, math.Abs(a[i]-b[i]))
	}
	return d
}

func newNodeRig(cga []byte, cr *clipRef) (*nodeRig, error) {
	o, nn, names, err := ivo.NodeTable(cga)
	if err != nil {
		return nil, err
	}
	if o+64+nn*208 > len(cga) {
		return nil, fmt.Errorf("node table out of range")
	}
	W, L := make([]anim.M4, nn), make([]anim.M4, nn)
	for i := 0; i < nn; i++ {
		W[i], L[i] = h3x4(cga, o+64+i*208), h3x4(cga, o+64+i*208+48)
	}
	par := make([]int, nn)
	// the search below costs nn per node whose own parent doesn't fit: bounded overall (stress test 12-20: a damaged
	// table of many nodes took minutes); past the budget such a node just has no parent
	search := 1 << 24
	for i := 0; i < nn; i++ {
		sp := ivo.U16(cga, o+64+i*208+116)
		switch {
		case sp < nn && sp != i && maxAbs(anim.Mul(W[sp], L[i]), W[i]) < 5e-3:
			par[i] = sp
		case maxAbs(L[i], W[i]) < 1e-4:
			par[i] = -1
		case search < nn:
			par[i] = -1
		default:
			search -= nn
			par[i] = -1
			var ok []int
			for p := 0; p < nn; p++ {
				if p != i && maxAbs(anim.Mul(W[p], L[i]), W[i]) < 2e-3 {
					ok = append(ok, p)
				}
			}
			for _, p := range ok {
				if p < i {
					par[i] = p
					break
				}
			}
			if par[i] < 0 && len(ok) > 0 {
				par[i] = ok[0]
			}
		}
	}
	// no cycles. A node whose chain was found to end is remembered (its chain only ever gets shorter), so a long
	// chain is walked once, not once per node (stress test 12-20); past a step budget (only many nodes leading into
	// one long loop get there) a node is cut off as a loop's
	good, mark := make([]bool, nn), make([]int, nn)
	var path []int
	steps := 1 << 26
	for i := 0; i < nn; i++ {
		mark[i] = i + 1
		path = path[:0]
		for k := par[i]; k >= 0 && !good[k]; k = par[k] {
			steps--
			if mark[k] == i+1 || steps < 0 {
				par[i] = -1
				path = path[:0]
				break
			}
			mark[k] = i + 1
			path = append(path, k)
		}
		good[i] = true
		for _, k := range path {
			good[k] = true
		}
	}
	r := &nodeRig{nn: nn, L: L, par: par, INV: make([]anim.M4, nn), tr: map[int]*anim.Track{}}
	for i := range W {
		r.INV[i] = anim.Mul(W[i], anim.Inv(L[i]))
	}
	A, err := anim.ReadDBA(cr.data, cr.name)
	if err != nil {
		return nil, err
	}
	clip := anim.Pick(A, cr.clip)
	if clip == nil {
		return nil, fmt.Errorf("clip %s not in %s", cr.clip, cr.name)
	}
	byh := map[uint32]int{}
	for k, n := range names {
		for _, h := range []uint32{anim.CRC(n), anim.CRC(strings.ToLower(n))} {
			if _, ok := byh[h]; !ok {
				byh[h] = k
			}
		}
	}
	for h, t := range clip {
		if k, ok := byh[h]; ok {
			r.tr[k] = t
		}
	}
	if len(r.tr) > 0 {
		r.end = anim.End(r.tr)
	}
	return r, nil
}

func (r *nodeRig) world(f float64) []anim.M4 {
	Wp := make([]anim.M4, r.nn)
	done := make([]bool, r.nn)
	var w func(i int) anim.M4
	w = func(i int) anim.M4 {
		if done[i] {
			return Wp[i]
		}
		L := r.L[i]
		if t := r.tr[i]; t != nil {
			L = anim.Apply(L, t, f)
		}
		if r.par[i] >= 0 {
			Wp[i] = anim.Mul(w(r.par[i]), L)
		} else {
			Wp[i] = anim.Mul(r.INV[i], L)
		}
		done[i] = true
		return Wp[i]
	}
	for i := 0; i < r.nn; i++ {
		w(i)
	}
	return Wp
}

func isIdent(D []anim.M4) bool {
	I := anim.Ident()
	for _, d := range D {
		if maxAbs(d, I) >= 1e-4 {
			return false
		}
	}
	return true
}

func flat(D []anim.M4) []any {
	out := make([]any, 0, len(D)*12)
	for _, d := range D {
		for i := 0; i < 12; i++ {
			out = append(out, math.Round(d[i]*1e4)/1e4)
		}
	}
	return out
}

// movesFromRest: per node, D(t) = W(t)·W_rest⁻¹, the move from the pose the hull mesh is built in. A clip whose first
// frame isn't the rest pose (Carrack: the wing sensors rest extended and start the deploy clip retracted) then starts
// with D(0) ≠ 1, and the viewer puts it there when the ship loads; measured from frame 0 instead, those parts were
// drawn extended while closed and ran on past the end, floating above the hull (KinaImma, 2026-12-06).
func (r *nodeRig) movesFromRest(total float64) map[int][]anim.M4 {
	fr := make([][]anim.M4, gearFrames)
	for k := 0; k < gearFrames; k++ {
		fr[k] = r.world(math.Min(r.end, total*float64(k)/float64(gearFrames-1)))
	}
	// the rest pose as the rig chains it (no clip keys): equal to the file's world matrices within the parent
	// search's tolerance, and the same chain as W(t), so a joint the clip doesn't move comes out exactly still
	tr := r.tr
	r.tr = nil
	rest := r.world(0)
	r.tr = tr
	out := map[int][]anim.M4{}
	for i := 0; i < r.nn; i++ {
		inv := anim.Inv(rest[i])
		D := make([]anim.M4, gearFrames)
		for k := range D {
			D[k] = anim.Mul(fr[k][i], inv)
		}
		if !isIdent(D) {
			out[i] = D
		}
	}
	return out
}

// moves: per node, D(t) = W(t)·W(0)⁻¹ over the frames of a total-frame clock (the clip holds its last pose after its end)
func (r *nodeRig) moves(total float64) map[int][]anim.M4 {
	fr := make([][]anim.M4, gearFrames)
	for k := 0; k < gearFrames; k++ {
		fr[k] = r.world(math.Min(r.end, total*float64(k)/float64(gearFrames-1)))
	}
	out := map[int][]anim.M4{}
	for i := 0; i < r.nn; i++ {
		inv0 := anim.Inv(fr[0][i])
		D := make([]anim.M4, gearFrames)
		for k := range D {
			D[k] = anim.Mul(fr[k][i], inv0)
		}
		if !isIdent(D) {
			out[i] = D
		}
	}
	return out
}

/* ---------------- gear models ---------------- */

type gearModel struct {
	id     string
	st     *ivo.Static
	main   []int
	mats   []map[string]any
	end    float64
	frames func(total float64) [][]anim.M4 // per frame, per bone/node
	nb     int
	ports  [][3]any // bone, place [16] row-major, anchor
	clip   string   // the clip it plays (lower case)
}

func gearID(geo string) string {
	n := strings.ToLower(strings.TrimSuffix(geo, path.Ext(geo)))
	for _, p := range []string{"objects/spaceships/ships/", "objects/spaceships/", "objects/"} {
		if strings.HasPrefix(n, p) {
			n = strings.TrimPrefix(n, p)
			break
		}
	}
	return "gear_" + reSafe.ReplaceAllString(strings.ReplaceAll(n, "/", "__"), "_")
}

// reorder vertices by their main bone/node so each one owns one run
func sortRuns(st *ivo.Static, main []int) []int {
	nv := len(main)
	order := make([]int, nv)
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool { return main[order[a]] < main[order[b]] })
	inv := make([]uint32, nv)
	for newI, old := range order {
		inv[old] = uint32(newI)
	}
	pos, uv, col, m2 := make([][3]float32, nv), make([][2]float32, nv), make([][4]uint8, nv), make([]int, nv)
	for newI, old := range order {
		pos[newI], m2[newI] = st.Pos[old], main[old]
		if old < len(st.UV) {
			uv[newI] = st.UV[old]
		}
		if old < len(st.Col) {
			col[newI] = st.Col[old]
		}
	}
	for i, v := range st.Idx {
		st.Idx[i] = inv[v]
	}
	st.Pos, st.UV, st.Col = pos, uv, col
	return m2
}

func (s *Source) cgaGear(geo string, cr *clipRef) (*gearModel, error) {
	cga, cgam := s.read(geo), s.read(geo+"m")
	if cga == nil || cgam == nil {
		return nil, fmt.Errorf("no geometry %s", geo)
	}
	nr, err := newNodeRig(cga, cr)
	if err != nil {
		return nil, err
	}
	if len(nr.tr) == 0 {
		return nil, fmt.Errorf("clip keys none of its nodes")
	}
	W0 := nr.world(0)
	pose := map[int][12]float64{}
	for k, w := range W0 {
		var t [12]float64
		copy(t[:], w[:12])
		pose[k] = t
	}
	ms, err := ivo.ReadMesh(cgam)
	if err != nil {
		return nil, err
	}
	st, err := ivo.BuildStatic(cga, ms, pose)
	if err != nil {
		return nil, err
	}
	main := make([]int, len(st.Pos))
	for i := range main {
		main[i] = -1
	}
	for gi, g := range st.Groups {
		if gi >= len(st.Nodes) {
			break
		}
		for _, v := range st.Idx[g[0] : g[0]+g[1]] {
			main[v] = st.Nodes[gi]
		}
	}
	main = sortRuns(st, main)
	mp := strings.ReplaceAll(ivo.MtlName(cga), "\\", "/")
	if mp != "" && !strings.HasSuffix(strings.ToLower(mp), ".mtl") {
		mp += ".mtl"
	}
	if mp != "" && !strings.Contains(mp, "/") {
		mp = path.Dir(geo) + "/" + mp
	}
	var mats []map[string]any
	if mp != "" {
		mats = s.L.Load(mp)
	}
	g := &gearModel{id: gearID(geo), st: st, main: main, mats: mats, end: nr.end, nb: nr.nn, clip: strings.ToLower(cr.clip)}
	g.frames = func(total float64) [][]anim.M4 {
		mv := nr.moves(total)
		out := make([][]anim.M4, gearFrames)
		for k := range out {
			out[k] = make([]anim.M4, nr.nn)
			for b := 0; b < nr.nn; b++ {
				if D, ok := mv[b]; ok {
					out[k][b] = D[k]
				} else {
					out[k][b] = anim.Ident()
				}
			}
		}
		return out
	}
	return g, nil
}

func (s *Source) findMtl(skinPath string, skin []byte) string {
	name := strings.ReplaceAll(ivo.MtlName(skin), "\\", "/")
	if name == "" {
		return ""
	}
	if !strings.HasSuffix(strings.ToLower(name), ".mtl") {
		name += ".mtl"
	}
	if strings.Contains(name, "/") && s.L.Exists(name) {
		return name
	}
	if c := path.Dir(skinPath) + "/" + path.Base(name); s.L.Exists(c) {
		return c
	}
	want := "/" + strings.ToLower(path.Base(name))
	for _, e := range s.A.Entries {
		n := strings.ToLower(strings.ReplaceAll(e.Name, "\\", "/"))
		if strings.HasSuffix(n, want) {
			return strings.TrimPrefix(strings.ReplaceAll(e.Name, "\\", "/"), "Data/")
		}
	}
	return ""
}

func (s *Source) rigGear(cdf string, names []string) (*gearModel, error) {
	return s.rigGearAt(cdf, names, false)
}

// rigGearAt builds a .cdf rig: at its clip's first frame (gear: frames(total) move from there over the gear clock), or with
// atEnd at its last frame (a deployed part: frames(end) = 32 frames over the clip, moves relative to the end pose). With no
// names, the clip is the rig's own deploy clip from its .chrparams.
func (s *Source) rigGearAt(cdf string, names []string, atEnd bool) (*gearModel, error) {
	b := s.read(cdf)
	if b == nil {
		return nil, fmt.Errorf("no %s", cdf)
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil, err
	}
	chr := ""
	if mf := x.Descend("Model"); len(mf) > 0 {
		chr = strings.ReplaceAll(mf[0].S("File"), "\\", "/")
	}
	var skin string
	for _, a := range x.Descend("Attachment") {
		if a.S("Type") == "CA_SKIN" {
			if p := strings.ReplaceAll(a.S("Binding"), "\\", "/"); strings.HasSuffix(strings.ToLower(p), ".skin") {
				skin = p
				break
			}
		}
	}
	if chr == "" || skin == "" {
		return nil, fmt.Errorf("rig without skeleton or skin")
	}
	cp := s.chrparams(chr)
	if names == nil && cp != nil {
		for n := range cp.clips {
			if strings.Contains(n, "deploy") || strings.Contains(n, "unfold") || len(cp.clips) == 1 {
				names = append(names, n)
			}
		}
		sort.Strings(names)
	}
	cr := s.keepClip(cp, names)
	if cr == nil {
		return nil, fmt.Errorf("no clip")
	}
	sb, smb := s.read(skin), s.read(skin+"m")
	if sb == nil || smb == nil {
		return nil, fmt.Errorf("no skin %s", skin)
	}
	R, err := anim.NewRig(sb)
	if err != nil {
		return nil, err
	}
	m, err := ivo.ReadMesh(smb)
	if err != nil {
		return nil, err
	}
	bi, bw := anim.Weights(smb, m.NV)
	if bi == nil {
		return nil, fmt.Errorf("no bone weights")
	}
	idx := append([]uint32(nil), m.Idx...)
	for _, sb := range m.Subs {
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
	A, err := anim.ReadDBA(cr.data, cr.name)
	if err != nil {
		return nil, err
	}
	clip := anim.Pick(A, cr.clip)
	if clip == nil {
		return nil, fmt.Errorf("clip %s not found", cr.clip)
	}
	tr := R.Tracks(clip)
	// the landing sequence's clips are listed for the whole ship; a leg plays the one that moves its own bones (the
	// Reclaimer's legs all took the first, its left nacelle's, and never moved)
	if len(tr) == 0 && len(names) > 1 {
		for _, n := range names {
			c2 := s.keepClip(cp, []string{n})
			if c2 == nil {
				continue
			}
			A2, err := anim.ReadDBA(c2.data, c2.name)
			if err != nil {
				continue
			}
			if cl := anim.Pick(A2, c2.clip); cl != nil {
				if t2 := R.Tracks(cl); len(t2) > 0 {
					cr, clip, tr = c2, cl, t2
					break
				}
			}
		}
	}
	end := anim.End(tr)
	f0 := 0.0
	if atEnd {
		f0 = end
	}
	S0 := R.SkinMats(tr, f0)
	P := anim.Skin(S0, m.Pos, bi, bw)
	st := &ivo.Static{Pos: make([][3]float32, len(P)), UV: m.UV, Col: m.Col, Idx: idx}
	for i, p := range P {
		st.Pos[i] = [3]float32{float32(p[0]), float32(p[1]), float32(p[2])}
	}
	if st.Col == nil {
		st.Col = make([][4]uint8, len(P))
	}
	for _, sb := range m.Subs {
		st.Groups = append(st.Groups, [3]int{sb.First, sb.Count, sb.Mat})
	}
	main := make([]int, len(P))
	for v := range main {
		best := 0
		for k := 1; k < 8; k++ {
			if bw[v][k] > bw[v][best] {
				best = k
			}
		}
		main[v] = bi[v][best]
	}
	main = sortRuns(st, main)
	for a := 0; a < 3; a++ {
		st.BMin[a], st.BMax[a] = float32(math.Inf(1)), float32(math.Inf(-1))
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
	S0i := make([]anim.M4, len(S0))
	for i := range S0 {
		S0i[i] = anim.Inv(S0[i])
	}
	g := &gearModel{id: gearID(cdf), st: st, main: main, mats: mats, end: end, nb: len(R.B), clip: strings.ToLower(cr.clip)}
	nf := gearFrames
	if atEnd {
		g.id = strings.ReplaceAll(strings.TrimSuffix(path.Base(skin), path.Ext(skin)), "_SKIN", "")
		nf = foldFrames
	}
	g.frames = func(total float64) [][]anim.M4 {
		out := make([][]anim.M4, nf)
		for k := range out {
			S := R.SkinMats(tr, math.Min(end, total*float64(k)/float64(nf-1)))
			out[k] = make([]anim.M4, len(S))
			for b := range S {
				out[k][b] = anim.Mul(S[b], S0i[b])
			}
		}
		return out
	}
	return g, nil
}

// gear adds the ship's landing gear parts and the ship's gear / skin entries (see the top of this file).
func (s *Source) gear(id string, ship map[string]any, parts *[]map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("live: %s gear skipped: %v", id, r)
		}
	}()
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return
	}
	rec := s.DB.Record(i, 3)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	names := s.deployNames(id, C)
	if len(names) == 0 {
		names = []string{"landing_gear_extend", "landing_gear_deploy"}
	}
	gearNames := forwardOnly(names)
	ref := m(C["VehicleComponentParams"]["landingSystem"])
	built := map[string]*gearModel{}
	var order []string
	if g, ok := s.DB.ByGUID[str(ref["_ref"])]; ok {
		r := s.DB.Record(g, 5)
		gs, _ := r["gears"].([]any)
		for _, x := range gs {
			gx := m(x)
			if gx == nil {
				continue
			}
			geo := strings.ReplaceAll(str(m(gx["geometry"])["path"]), "\\", "/")
			bone := str(gx["bone"])
			if geo == "" || bone == "" {
				continue
			}
			G := built[geo]
			if G == nil {
				var err error
				if strings.HasSuffix(strings.ToLower(geo), ".cdf") {
					G, err = s.rigGear(geo, gearNames)
				} else if cr := s.keepClip(s.chrparams(geo), gearNames); cr != nil {
					G, err = s.cgaGear(geo, cr)
				} else {
					err = fmt.Errorf("no clip")
				}
				if err != nil {
					log.Printf("live: %s gear %s: %v", id, path.Base(geo), err)
					built[geo] = &gearModel{}
					continue
				}
				built[geo] = G
				order = append(order, geo)
			}
			if G.st == nil {
				continue
			}
			A, hit, ok := s.find(id, bone)
			if !ok {
				continue
			}
			var anchor any
			if k, ok := s.nodeSet(id).idx[hit]; ok && hit != "" {
				anchor = k
			}
			G.ports = append(G.ports, [3]any{bone, A, anchor})
		}
	}
	total := 1.0
	for _, G := range built {
		total = math.Max(total, G.end)
	}
	hullNodes := map[string]any{}
	if geo := str(s.Info(id)["geo"]); geo != "" {
		if nr := s.hullRig(geo, names); nr != nil && nr.end > 0 {
			total = math.Max(total, nr.end)
			var folding map[string]any // nodes the fold animation moves stay with it
			if a, ok := ship["anim"].(map[string]any); ok {
				folding, _ = a["nodes"].(map[string]any)
			}
			for k, D := range nr.movesFromRest(total) {
				if _, f := folding[strconv.Itoa(k)]; !f {
					hullNodes[strconv.Itoa(k)] = flat(D)
				}
			}
		}
	}
	skin := map[string]any{}
	if sk, ok := ship["skin"].(map[string]any); ok {
		skin = sk
	}
	nGear := 0
	for _, geo := range order {
		G := built[geo]
		if len(G.ports) == 0 {
			continue
		}
		s.meshes[G.id] = em3c(G.st, nil)
		fr := G.frames(total)
		var bones []any
		seen := map[int]bool{}
		for v, b := range G.main {
			if b < 0 || seen[b] || b >= G.nb {
				continue
			}
			seen[b] = true
			D := make([]anim.M4, gearFrames)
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
		skin[G.id] = map[string]any{"tl": "gear", "span": []any{0, 1}, "frames": gearFrames, "bones": bones}
		mats := G.mats
		shipMats, _ := ship["materials"].([]map[string]any)
		if sameNames(mats, shipMats) || len(mats) == 0 {
			mats = shipMats
		}
		groups := make([]any, len(G.st.Groups))
		for i, g := range G.st.Groups {
			groups[i] = []any{g[0], g[1], g[2]}
		}
		for _, p := range G.ports {
			A := p[1].([16]float64)
			pl := make([]any, 16)
			for col := 0; col < 4; col++ {
				for row := 0; row < 4; row++ {
					pl[col*4+row] = A[row*4+col]
				}
			}
			part := map[string]any{"id": p[0].(string) + "/" + G.id, "mesh": G.id, "nv": len(G.st.Pos), "ni": len(G.st.Idx), "groups": groups,
				"materials": mats, "palette": ship["palette"], "wear": orZero(ship["wear"]), "place": pl, "port": p[0], "path": p[0], "item": G.id, "gear": true}
			if p[2] != nil {
				part["anchor"] = p[2]
			}
			*parts = append(*parts, part)
			nGear++
		}
	}
	if len(skin) > 0 {
		ship["skin"] = skin
	}
	if nGear > 0 || len(hullNodes) > 0 {
		ship["gear"] = map[string]any{"frames": gearFrames, "labels": []any{"Deploy gear", "Retract gear"}, "nodes": hullNodes, "len": math.Round(total/30*100) / 100}
	}
}

func sameNames(a, b []map[string]any) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if str(a[i]["name"]) != str(b[i]["name"]) {
			return false
		}
	}
	return true
}

// GearInfo (testing): the deploy animation names the ship's Mannequin plays, and the clip the hull doors use.
func (s *Source) GearInfo(id string) (names []string, clip, db string) {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil, "", ""
	}
	rec := s.DB.Record(i, 3)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	names = s.deployNames(id, C)
	if len(names) == 0 {
		names = []string{"landing_gear_extend", "landing_gear_deploy"}
	}
	if geo := str(s.Info(id)["geo"]); geo != "" {
		if cr := s.keepClip(s.chrparams(geo), names); cr != nil {
			clip, db = cr.clip, cr.name
			if cga := s.read(geo); cga != nil {
				if nr := s.hullRig(geo, names); nr != nil {
					_, _, nm, _ := ivo.NodeTable(cga)
					nmOf := func(k int) string {
						if k >= 0 && k < len(nm) {
							return nm[k]
						}
						return fmt.Sprint(k)
					}
					var lines []string
					for k, t := range nr.tr {
						d0 := anim.Apply(nr.L[k], t, 0)
						d1 := anim.Apply(nr.L[k], t, nr.end)
						lines = append(lines, fmt.Sprintf("\n    %-34s parent %-28s f0-rest %.2f %.2f %.2f  end-rest %.2f %.2f %.2f", nmOf(k), nmOf(nr.par[k]),
							d0[3]-nr.L[k][3], d0[7]-nr.L[k][7], d0[11]-nr.L[k][11], d1[3]-nr.L[k][3], d1[7]-nr.L[k][7], d1[11]-nr.L[k][11]))
					}
					sort.Strings(lines)
					db += strings.Join(lines, "")
				}
			}
		}
	}
	return
}

// hullRig: the hull's part of the landing sequence. The Mannequin fragment plays all its clips at once, so every one that
// keys hull nodes is used (the Reclaimer moves each engine nacelle and its arms with its own clip: with only the first,
// lg_arm_deploy_main_left, only the left side moved); where two key the same node the first listed wins.
func (s *Source) hullRig(geo string, names []string) *nodeRig {
	cga, cp := s.read(geo), s.chrparams(geo)
	if cga == nil || cp == nil {
		return nil
	}
	var rig *nodeRig
	seen := map[string]bool{}
	for _, n := range names {
		back := strings.HasPrefix(n, "~") // played backwards (wingFold)
		cr := s.keepClip(cp, []string{strings.TrimPrefix(n, "~")})
		if cr == nil || seen[strings.ToLower(cr.clip)] {
			continue
		}
		seen[strings.ToLower(cr.clip)] = true
		nr, err := newNodeRig(cga, cr)
		if err != nil || len(nr.tr) == 0 {
			continue
		}
		if back {
			end := anim.End(nr.tr)
			for k, t := range nr.tr {
				nr.tr[k] = anim.Reverse(t, end)
			}
			nr.end = end
		}
		if rig == nil {
			rig = nr
			continue
		}
		for k, t := range nr.tr {
			if _, ok := rig.tr[k]; !ok {
				rig.tr[k] = t
			}
		}
	}
	// VTOL joints the gear rides on (Reclaimer: the landing clips hold every *_VTOL joint still at its flight angle, and
	// the game turns the engines and legs down with lg_arm_vtol_* / vtol_deploy, so its gear came out sideways;
	// KinaImma, 2026-12-05): a joint the landing clips only hold still takes the VTOL clips' motion. Ships whose landing
	// clips don't touch their VTOL joints are unchanged.
	if rig != nil && !s.NoVTOL {
		for _, c := range s.clipsOf(geo) {
			if !strings.Contains(c.base, "vtol") || reNoOpen.MatchString(c.base) {
				continue
			}
			nr, err := newNodeRig(cga, c.ref)
			if err != nil {
				continue
			}
			for k, t := range nr.tr {
				if old, ok := rig.tr[k]; ok && stillTrack(old) && !stillTrack(t) {
					rig.tr[k] = t
				}
			}
		}
	}
	if rig != nil && len(rig.tr) > 0 {
		rig.end = anim.End(rig.tr)
	}
	return rig
}

// stillTrack: a track whose keys never change (it holds a joint where it is).
func stillTrack(t *anim.Track) bool {
	for i := 1; i < len(t.Rot); i++ {
		for j := 0; j < 4; j++ {
			if math.Abs(t.Rot[i][j]-t.Rot[0][j]) > 1e-4 {
				return false
			}
		}
	}
	for i := 1; i < len(t.Pos); i++ {
		for j := 0; j < 3; j++ {
			if math.Abs(t.Pos[i][j]-t.Pos[0][j]) > 1e-4 {
				return false
			}
		}
	}
	return true
}

// GearSummary (testing): the hull's landing-gear moves with and without the VTOL joints: moving nodes, nodes turned more
// than 30 degrees, the largest turn.
func (s *Source) GearSummary(id string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return id + " ?"
	}
	rec := s.DB.Record(i, 3)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	names := s.deployNames(id, C)
	if len(names) == 0 {
		names = []string{"landing_gear_extend", "landing_gear_deploy"}
	}
	geo := str(s.Info(id)["geo"])
	one := func() string {
		nr := s.hullRig(geo, names)
		if nr == nil || nr.end == 0 {
			return "no hull gear"
		}
		n, big, mx := 0, 0, 0.0
		for _, D := range nr.moves(nr.end) {
			d := D[len(D)-1]
			a := math.Acos(math.Max(-1, math.Min(1, (d[0]+d[5]+d[10]-1)/2))) * 180 / math.Pi
			n++
			if a > 30 {
				big++
			}
			mx = math.Max(mx, a)
		}
		return fmt.Sprintf("%3d moving, %3d turned >30°, max %3.0f°", n, big, mx)
	}
	s.NoVTOL = true
	a := one()
	s.NoVTOL = false
	b := one()
	mark := ""
	if a != b {
		mark = "  CHANGED"
	}
	return fmt.Sprintf("%-34s before: %-42s now: %s%s", id, a, b, mark)
}

// FoldCheck (tools): per ship, the gear/wing clips deployNames picks, and the hull clips that deploy cargo or landing
// mechanisms (fold animation candidates).
func (s *Source) FoldCheck(id string) (deploy []string, folds []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil, nil
	}
	rec := s.DB.Record(i, 3)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	deploy = s.deployNames(id, C)
	if geo := str(s.Info(id)["geo"]); geo != "" && !strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		for _, c := range s.clipsOf(geo) {
			if strings.Contains(c.base, "cargo_deploy") || strings.Contains(c.base, "landing_deploy") || strings.Contains(c.base, "spine") {
				folds = append(folds, c.base)
			}
		}
	}
	return deploy, folds
}

// WingFragments (tools): the ship's Mannequin Wings and Landing_Gear fragments: "<scope>/<FragTags>: <clip> x<speed>"
func (s *Source) WingFragments(id string) []string {
	return s.adbFragments(id, func(t string) bool { return t == "wings" || t == "landing_gear" })
}

// adbFragments: "<Tag>/<FragTags>: <clip> x<speed>" for each animation of the ship's Mannequin database whose fragment
// tag passes keep (lower case); keep nil = all of them.
func (s *Source) adbFragments(id string, keep func(tag string) bool) []string {
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil
	}
	rec := s.DB.Record(i, 3)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	adb := str(C["SAnimationControllerParams"]["AnimationDatabase"])
	b := s.read("Animations/Mannequin/ADB/" + strings.ReplaceAll(adb, "\\", "/"))
	if b == nil {
		return nil
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil
	}
	var out []string
	var walk func(e *mtl.El)
	walk = func(e *mtl.El) {
		if t := strings.ToLower(e.Tag); e.Tag != "" && (keep == nil || keep(t)) && len(e.Descend("Fragment")) > 0 {
			for _, fr := range e.Descend("Fragment") {
				for _, a := range fr.Descend("Animation") {
					sp := a.S("speed")
					if sp == "" {
						sp = "1"
					}
					out = append(out, fmt.Sprintf("%s/%s: %s x%s", e.Tag, fr.S("FragTags"), a.S("name"), sp))
				}
			}
		}
		for _, k := range e.Kids {
			walk(k)
		}
	}
	walk(x)
	return out
}

// AllFragments (tools): every fragment of the ship's Mannequin database.
func (s *Source) AllFragments(id string) []string {
	return s.adbFragments(id, func(t string) bool { return t != "fragmentlist" && t != "animdb" && t != "fragment" && t != "subadbs" })
}

// ClipSpan (tools): the widest sideways reach (game X, m) of the nodes a hull clip moves, at its first and last frame.
func (s *Source) ClipSpan(id, clip string) (first, last float64) {
	geo := str(s.Info(id)["geo"])
	cga, cp := s.read(geo), s.chrparams(geo)
	if cga == nil || cp == nil {
		return -1, -1
	}
	cr := s.keepClip(cp, []string{clip})
	if cr == nil {
		return -1, -1
	}
	nr, err := newNodeRig(cga, cr)
	if err != nil || len(nr.tr) == 0 {
		return -1, -1
	}
	A, B := nr.world(0), nr.world(nr.end)
	for i := range A {
		if i < len(B) && maxAbs(A[i], B[i]) > 1e-3 {
			first, last = math.Max(first, math.Abs(A[i][3])), math.Max(last, math.Abs(B[i][3]))
		}
	}
	return
}

// ClipNodes (tools): the hull nodes a clip keys: index, name, parent, and the node's world position at the clip's first
// and last frame ("still" when the clip only holds it).
func (s *Source) ClipNodes(id, clip string) []string {
	geo := str(s.Info(id)["geo"])
	cga, cp := s.read(geo), s.chrparams(geo)
	if cga == nil || cp == nil {
		return nil
	}
	cr := s.keepClip(cp, []string{clip})
	if cr == nil {
		return []string{"no clip " + clip}
	}
	nr, err := newNodeRig(cga, cr)
	if err != nil {
		return []string{err.Error()}
	}
	_, _, nm, _ := ivo.NodeTable(cga)
	name := func(k int) string {
		if k >= 0 && k < len(nm) {
			return nm[k]
		}
		return "-"
	}
	A, B := nr.world(0), nr.world(nr.end)
	var out []string
	for k, t := range nr.tr {
		mv := "moves"
		if stillTrack(t) {
			mv = "still"
		}
		out = append(out, fmt.Sprintf("%4d %-40s parent %-32s %s  f0 %6.2f %6.2f %6.2f  end %6.2f %6.2f %6.2f", k, name(k), name(nr.par[k]), mv,
			A[k][3], A[k][7], A[k][11], B[k][3], B[k][7], B[k][11]))
	}
	sort.Strings(out)
	return append([]string{fmt.Sprintf("%s: %d nodes keyed, end %.0f", cr.clip, len(nr.tr), nr.end)}, out...)
}

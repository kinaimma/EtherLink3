package live

// The support hand on the gun (KinaImma 12-21: approved). The game's stance clips put the left hand where a typical
// gun of that stance has its grip; a gun whose own grip target (L_IkGripTarget on its skeleton or model) sits
// elsewhere left the hand floating: the Animus about 10 cm off in the shoulder stance, the Vendetta about 6 cm.
// A pose "<stance>~<gun class>" (and its draw frames "draw-<stance>~<gun class>.<k>") is the stance with the left arm
// bent by two-bone IK so the left hand reaches that gun's grip target, the gun hanging from RightWeaponBone as Interlink
// draws it. Only the stances that need it take a gun class; rifles and pistols land within about 2 cm already.

import (
	"math"
	"regexp"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
)

// the stances whose pose can carry a gun class
var gripStances = map[string]bool{"shoulder": true, "hmg": true}

var gripClassRe = regexp.MustCompile(`^[a-z0-9_]{1,64}$`)

// splitGrip: "shoulder~cls" -> "shoulder", "cls"; "draw-hmg~cls.3" -> "draw-hmg.3", "cls"; anything else unchanged, ""
func splitGrip(p string) (string, string) {
	i := strings.IndexByte(p, '~')
	if i < 0 {
		return p, ""
	}
	head, rest := p[:i], p[i+1:]
	cls, tail := rest, ""
	if strings.HasPrefix(head, "draw-") {
		j := strings.LastIndexByte(rest, '.')
		if j < 0 {
			return p, ""
		}
		cls, tail = rest[:j], rest[j:]
	}
	st := strings.TrimPrefix(head, "draw-")
	if !gripStances[st] || !gripClassRe.MatchString(cls) {
		return p, ""
	}
	return head + tail, cls
}

// gunGrip: the gun's left-hand grip target, in the gun's own space (its origin is what hangs on RightWeaponBone).
// Read the way Fps reads the gun: the .cdf's skeleton (.chr) bones, or its model's nodes. No lock taken: the caller holds s.mu.
func (s *Source) gunGrip(cls string) ([3]float64, bool) {
	if s.grips == nil {
		s.grips = map[string]*[3]float64{}
	}
	if g, ok := s.grips[cls]; ok {
		if g == nil {
			return [3]float64{}, false
		}
		return *g, true
	}
	s.grips[cls] = nil
	C := s.fpsRec(cls)
	if C == nil {
		return [3]float64{}, false
	}
	g := m(m(m(C["SGeometryResourceParams"]["Geometry"])["Geometry"])["Geometry"])
	geo := strings.ReplaceAll(str(g["path"]), "\\", "/")
	bones := map[string]anim.M4{}
	lg := strings.ToLower(geo)
	switch {
	case strings.HasSuffix(lg, ".cdf"):
		b := s.read(geo)
		if b == nil {
			return [3]float64{}, false
		}
		x, err := mtl.Parse(b)
		if err != nil {
			return [3]float64{}, false
		}
		if mf := x.Descend("Model"); len(mf) > 0 {
			model := strings.ReplaceAll(mf[0].S("File"), "\\", "/")
			lm := strings.ToLower(model)
			if strings.HasSuffix(lm, ".chr") {
				if cb := s.read(model); cb != nil {
					if R, err := anim.NewRig(cb); err == nil {
						for i, bn := range R.B {
							k := strings.ToLower(bn.Name)
							if _, ok := bones[k]; !ok {
								bones[k] = R.Wb[i]
							}
						}
					}
				}
			} else if strings.HasSuffix(lm, ".cga") || strings.HasSuffix(lm, ".cgf") {
				s.fpsNodes(model, bones)
			}
		}
	case strings.HasSuffix(lg, ".cga") || strings.HasSuffix(lg, ".cgf"):
		if mb := s.read(geo); mb != nil {
			if names, mats, err := ivo.Nodes(mb); err == nil {
				for k, n := range names {
					var A anim.M4
					copy(A[:12], mats[k][:])
					A[15] = 1
					bones[strings.ToLower(n)] = A
				}
			}
		}
	}
	M, ok := bones["l_ikgriptarget"]
	if !ok {
		return [3]float64{}, false
	}
	p := [3]float64{M[3], M[7], M[11]}
	s.grips[cls] = &p
	return p, true
}

/* ---- small vector helpers ---- */
type gv3 = [3]float64

func gsub(a, b gv3) gv3         { return gv3{a[0] - b[0], a[1] - b[1], a[2] - b[2]} }
func gadd(a, b gv3) gv3         { return gv3{a[0] + b[0], a[1] + b[1], a[2] + b[2]} }
func gmul(a gv3, k float64) gv3 { return gv3{a[0] * k, a[1] * k, a[2] * k} }
func gdot(a, b gv3) float64     { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }
func glen(a gv3) float64        { return math.Sqrt(gdot(a, a)) }
func gcross(a, b gv3) gv3 {
	return gv3{a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]}
}
func gnorm(a gv3) (gv3, bool) {
	l := glen(a)
	if l < 1e-9 {
		return a, false
	}
	return gmul(a, 1/l), true
}
func gpos(M anim.M4) gv3 { return gv3{M[3], M[7], M[11]} }

// grot: the rotation about point p that turns direction u onto v (identity when they're parallel)
func grot(u, v, p gv3) (anim.M4, bool) {
	un, ok1 := gnorm(u)
	vn, ok2 := gnorm(v)
	if !ok1 || !ok2 {
		return anim.Ident(), false
	}
	ax := gcross(un, vn)
	s, c := glen(ax), gdot(un, vn)
	if s < 1e-9 {
		return anim.Ident(), c > 0
	}
	ax = gmul(ax, 1/s)
	t := 1 - c
	x, y, z := ax[0], ax[1], ax[2]
	R := anim.M4{
		t*x*x + c, t*x*y - s*z, t*x*z + s*y, 0,
		t*x*y + s*z, t*y*y + c, t*y*z - s*x, 0,
		t*x*z - s*y, t*y*z + s*x, t*z*z + c, 0,
		0, 0, 0, 1,
	}
	T := anim.M4{1, 0, 0, p[0], 0, 1, 0, p[1], 0, 0, 1, p[2], 0, 0, 0, 1}
	Ti := anim.M4{1, 0, 0, -p[0], 0, 1, 0, -p[1], 0, 0, 1, -p[2], 0, 0, 0, 1}
	return anim.Mul(T, anim.Mul(R, Ti)), true
}

// leftArm: the body's shoulder joint (upper arm), elbow (forearm) and wrist (hand) bones, found from the hand up:
// the nearest ancestor named like a forearm, then the nearest above it named like an arm (twist and roll bones skipped)
func leftArm(R *anim.Rig) (up, fore, hand int) {
	up, fore, hand = -1, -1, -1
	for i, b := range R.B {
		if b.Name == "LeftHand" {
			hand = i
			break
		}
	}
	isTwist := func(n string) bool { return strings.Contains(n, "twist") || strings.Contains(n, "roll") }
	a := hand
	for steps := 0; a >= 0 && a < len(R.B) && steps < len(R.B); steps++ {
		a = R.B[a].Parent
		if a < 0 || a >= len(R.B) {
			break
		}
		n := strings.ToLower(R.B[a].Name)
		if fore < 0 && strings.Contains(n, "forearm") && !isTwist(n) {
			fore = a
			continue
		}
		if fore >= 0 && strings.Contains(n, "arm") && !strings.Contains(n, "forearm") && !isTwist(n) {
			up = a
			break
		}
	}
	return
}

// gripIK bends the left arm in out (bone name -> world) so the hand moves weight w (0…1) of the way to the gun's
// grip target. Reports how far the hand was from the target before and after (metres), for the test tools.
func (s *Source) gripIK(female bool, out map[string]anim.M4, cls string, w float64) (before, after float64, ok bool) {
	G, have := s.gunGrip(cls)
	RW, haveRW := out["RightWeaponBone"]
	if !have || !haveRW || w <= 0 {
		return 0, 0, false
	}
	body := outfitBodies[0].skin
	if female {
		body = outfitBodies[4].skin
	}
	bs := s.read(body)
	if bs == nil {
		return 0, 0, false
	}
	R, err := anim.NewRig(bs)
	if err != nil {
		return 0, 0, false
	}
	target := gpos(anim.Mul(RW, anim.M4{1, 0, 0, G[0], 0, 1, 0, G[1], 0, 0, 1, G[2], 0, 0, 0, 1}))
	return solveArm(R.B, out, target, w)
}

// solveArm: the two-bone solve on the left arm of bones (a skeleton's hierarchy), in out (bone name -> world)
func solveArm(bones []anim.Bone, out map[string]anim.M4, target gv3, w float64) (before, after float64, ok bool) {
	R := &anim.Rig{B: bones}
	iu, ifo, ih := leftArm(R)
	if iu < 0 || ifo < 0 || ih < 0 {
		return 0, 0, false
	}
	Mu, ok1 := out[R.B[iu].Name]
	Mf, ok2 := out[R.B[ifo].Name]
	Mh, ok3 := out[R.B[ih].Name]
	if !ok1 || !ok2 || !ok3 {
		return 0, 0, false
	}
	A, B, C := gpos(Mu), gpos(Mf), gpos(Mh)
	before = glen(gsub(target, C))
	T := gadd(C, gmul(gsub(target, C), math.Min(1, w)))
	a, b := glen(gsub(B, A)), glen(gsub(C, B))
	AT := gsub(T, A)
	d := glen(AT)
	if a < 1e-4 || b < 1e-4 || d < 1e-4 {
		return before, before, false
	}
	d = math.Max(math.Abs(a-b)+1e-4, math.Min(a+b-1e-4, d))
	t, _ := gnorm(AT)
	// the elbow stays on the side it was on (the clip's own bend)
	AB := gsub(B, A)
	pv := gsub(AB, gmul(t, gdot(AB, t)))
	p, okp := gnorm(pv)
	if !okp {
		return before, before, false
	}
	ca := (a*a + d*d - b*b) / (2 * a * d)
	ca = math.Max(-1, math.Min(1, ca))
	sa := math.Sqrt(1 - ca*ca)
	B2 := gadd(A, gmul(gadd(gmul(t, ca), gmul(p, sa)), a))
	T2 := gadd(A, gmul(t, d))
	// every bone under the upper arm (twists, the forearm, the hand, its fingers) turns with it, then those under the forearm
	under := func(root int) []string {
		in := make([]bool, len(R.B))
		in[root] = true
		var names []string
		for i, bn := range R.B {
			if i != root && bn.Parent >= 0 && bn.Parent < i && in[bn.Parent] {
				in[i] = true
			}
			if in[i] {
				names = append(names, bn.Name)
			}
		}
		return names
	}
	R1, _ := grot(AB, gsub(B2, A), A)
	for _, n := range under(iu) {
		if M, ok := out[n]; ok {
			out[n] = anim.Mul(R1, M)
		}
	}
	C1 := gpos(out[R.B[ih].Name])
	R2, _ := grot(gsub(C1, B2), gsub(T2, B2), B2)
	for _, n := range under(ifo) {
		if M, ok := out[n]; ok {
			out[n] = anim.Mul(R2, M)
		}
	}
	after = glen(gsub(target, gpos(out[R.B[ih].Name])))
	return before, after, true
}

// GripCheck (test tools): the left hand's distance from a gun's grip target in a stance, before and after the IK
func (s *Source) GripCheck(female bool, stance, cls string) (before, after float64, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	PW := s.outfitPoseWorld(female, stance)
	if PW == nil {
		return 0, 0, false
	}
	out := make(map[string]anim.M4, len(PW))
	for k, v := range PW {
		out[k] = v
	}
	return s.gripIK(female, out, cls, 1)
}

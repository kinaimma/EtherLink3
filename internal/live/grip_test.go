package live

import (
	"math"
	"testing"

	"sccompanion/internal/anim"
)

func TestSplitGrip(t *testing.T) {
	for _, c := range [][3]string{
		{"shoulder~apar_special_ballistic_02", "shoulder", "apar_special_ballistic_02"},
		{"draw-hmg~apar_hmg_ballistic_01.3", "draw-hmg.3", "apar_hmg_ballistic_01"},
		{"aim~ksar_rifle_ballistic_01", "aim~ksar_rifle_ballistic_01", ""}, // rifles keep the plain stance
		{"shoulder~../../x", "shoulder~../../x", ""},
		{"shoulder~", "shoulder~", ""},
		{"draw-shoulder~abc", "draw-shoulder~abc", ""},
		{"shoulder", "shoulder", ""},
	} {
		b, cls := splitGrip(c[0])
		if b != c[1] || cls != c[2] {
			t.Errorf("%s: got %q %q", c[0], b, cls)
		}
	}
	for p, want := range map[string]bool{"shoulder~apar_special_ballistic_02": true, "draw-shoulder~none_special_ballistic_01.4": true, "draw-shoulder~x.9": false,
		"aim~x": false, "shoulder~X Y": false, "hmg~apar_hmg_ballistic_01": true} {
		if IsPose(p) != want {
			t.Errorf("IsPose(%s) = %v", p, !want)
		}
	}
}

// a straight arm along +x: shoulder at 0, elbow at 0.3, hand at 0.55 (and a finger past it), bent a little downward
func TestSolveArm(t *testing.T) {
	q := [4]float64{0, 0, 0, 1}
	bones := []anim.Bone{
		{Parent: -1, QW: q, Name: "Spine"},
		{Parent: 0, QW: q, TW: [3]float64{0, 0, 0}, Name: "LeftArm"},
		{Parent: 1, QW: q, TW: [3]float64{.15, 0, 0}, Name: "LeftArmRoll"},
		{Parent: 1, QW: q, TW: [3]float64{.3, 0, -.02}, Name: "LeftForeArm"},
		{Parent: 3, QW: q, TW: [3]float64{.55, 0, 0}, Name: "LeftHand"},
		{Parent: 4, QW: q, TW: [3]float64{.62, 0, 0}, Name: "LeftHandIndex1"},
	}
	out := map[string]anim.M4{}
	for _, b := range bones {
		out[b.Name] = anim.QMat(b.QW, b.TW)
	}
	len3 := func(a, b string) float64 { return glen(gsub(gpos(out[a]), gpos(out[b]))) }
	a0, b0, f0 := len3("LeftArm", "LeftForeArm"), len3("LeftForeArm", "LeftHand"), len3("LeftHand", "LeftHandIndex1")
	target := gv3{.35, .25, -.1}
	before, after, ok := solveArm(bones, out, target, 1)
	if !ok || before < .1 || after > 1e-3 {
		t.Fatalf("hand not on target: before %.3f after %.4f ok %v", before, after, ok)
	}
	for _, c := range [][3]any{{"LeftArm", "LeftForeArm", a0}, {"LeftForeArm", "LeftHand", b0}, {"LeftHand", "LeftHandIndex1", f0}} {
		if d := len3(c[0].(string), c[1].(string)); math.Abs(d-c[2].(float64)) > 1e-6 {
			t.Errorf("%s-%s length changed: %.5f vs %.5f", c[0], c[1], d, c[2])
		}
	}
	if gpos(out["Spine"]) != (gv3{}) {
		t.Error("the spine moved")
	}
	// out of reach: straight toward it, no NaN; half weight: half way
	out2 := map[string]anim.M4{}
	for _, b := range bones {
		out2[b.Name] = anim.QMat(b.QW, b.TW)
	}
	if _, after, ok := solveArm(bones, out2, gv3{5, 0, 0}, 1); !ok || math.IsNaN(after) || after < 4 {
		t.Errorf("out of reach: %v %v", after, ok)
	}
	out3 := map[string]anim.M4{}
	for _, b := range bones {
		out3[b.Name] = anim.QMat(b.QW, b.TW)
	}
	if before, after, ok := solveArm(bones, out3, target, .5); !ok || math.Abs(after-before/2) > 2e-3 {
		t.Errorf("half weight: before %.3f after %.3f", before, after)
	}
}

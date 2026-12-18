package anim

import "testing"

func TestReverse(t *testing.T) {
	tr := &Track{RT: []float64{0, 10, 30}, Rot: [][4]float64{{0, 0, 0, 1}, {0, 0, 0.3826834, 0.9238795}, {0, 0, 0.7071068, 0.7071068}},
		PT: []float64{0, 30}, Pos: [][3]float64{{0, 0, 0}, {3, 0, 0}}}
	r := Reverse(tr, 30)
	for _, f := range []float64{0, 5, 12, 30} {
		a, b := RotAt(tr, 30-f), RotAt(r, f)
		for i := range a {
			if d := a[i] - b[i]; d > 1e-6 || d < -1e-6 {
				t.Fatalf("frame %v: rotation %v, want %v", f, b, a)
			}
		}
		if p, q := PosAt(tr, 30-f), PosAt(r, f); p != q {
			t.Fatalf("frame %v: position %v, want %v", f, q, p)
		}
	}
}

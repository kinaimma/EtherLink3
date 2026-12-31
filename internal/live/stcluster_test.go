package live

import "testing"

func TestStClusterKeepsTheStation(t *testing.T) {
	var bb [][6]float64
	var tris []int
	add := func(x0, y0, x1, y1 float64, n int) {
		bb = append(bb, [6]float64{x0, y0, -5, x1, y1, 5})
		tris = append(tris, n)
	}
	add(-100, -100, 100, 100, 5000) // the core
	add(100, -10, 700, 10, 800)     // an arm, touching the core
	add(710, -10, 1300, 10, 800)    // its end, 10 m on
	add(-60, 400, 60, 520, 3000)    // an outpost 300 m off
	add(-60, 400, 60, 520, 2000)    // and its other half
	add(-4000, 0, -3990, 10, 50)    // a beacon
	k := stCluster(bb, tris, stLinkM)
	want := []bool{true, true, true, false, false, false}
	for i := range want {
		if k[i] != want[i] {
			t.Fatalf("kept %v, want %v", k, want)
		}
	}
}

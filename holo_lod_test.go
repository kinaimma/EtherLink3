package main

import (
	"bytes"
	"encoding/binary"
	"testing"
)

// a flat grid of k×k quads in two draw groups (left half, right half), as an uncompressed EM3D
func gridMesh(k int) (raw []byte, groups [][2]int) {
	le := binary.LittleEndian
	var b bytes.Buffer
	nv := (k + 1) * (k + 1)
	var idx []uint32
	var g0, g1 []uint32
	for y := 0; y < k; y++ {
		for x := 0; x < k; x++ {
			a, c := uint32(y*(k+1)+x), uint32((y+1)*(k+1)+x)
			q := []uint32{a, a + 1, c + 1, a, c + 1, c}
			if x < k/2 {
				g0 = append(g0, q...)
			} else {
				g1 = append(g1, q...)
			}
		}
	}
	idx = append(append(idx, g0...), g1...)
	b.WriteString("EM3D")
	_ = binary.Write(&b, le, uint32(nv))
	_ = binary.Write(&b, le, uint32(len(idx)))
	_ = binary.Write(&b, le, [6]float32{0, 0, 0, 10, 10, 0})
	for y := 0; y <= k; y++ {
		for x := 0; x <= k; x++ {
			_ = binary.Write(&b, le, [3]int16{int16(x*65535/k - 32768), int16(y*65535/k - 32768), -32768})
		}
	}
	b.Write(make([]byte, nv*4)) // uv
	for _, i := range idx {
		_ = binary.Write(&b, le, uint16(i))
	}
	return b.Bytes(), [][2]int{{0, len(g0)}, {len(g0), len(g1)}}
}

func TestLODMesh(t *testing.T) {
	raw, groups := gridMesh(200)
	orig := append([]byte(nil), raw...)
	if !lodMesh(raw, groups, nil, 20) {
		t.Fatal("not clustered")
	}
	m, err := decodeEM3(raw)
	if err != nil {
		t.Fatal(err)
	}
	o, _ := decodeEM3(orig)
	if len(m.idx) != len(o.idx) || len(m.pos) != len(o.pos) {
		t.Fatal("layout changed")
	}
	owner := map[uint32]int{}
	for gi, g := range groups {
		live := 0
		for i := g[0]; i < g[0]+g[1]; i += 3 {
			a, b, c := m.idx[i], m.idx[i+1], m.idx[i+2]
			if a == b && b == c {
				continue // the filler
			}
			live++
			for _, v := range []uint32{a, b, c} {
				if p, ok := owner[v]; ok && p != gi {
					t.Fatalf("vertex %d shared by groups %d and %d", v, p, gi)
				}
				owner[v] = gi
				if m.pos[v] != o.pos[v] {
					t.Fatalf("a kept vertex moved")
				}
			}
		}
		if live == 0 || live > g[1]/3/20 {
			t.Fatalf("group %d: %d of %d triangles left", gi, live, g[1]/3)
		}
	}
	raw2, g2 := gridMesh(4) // coarse already: clusters change little, nothing breaks
	if !lodMesh(raw2, g2, nil, 160) {
		t.Fatal("small mesh")
	}
	if lodMesh([]byte("EM3Dshort"), g2, nil, 160) || lodMesh(raw2, nil, nil, 160) {
		t.Fatal("clustered something it shouldn't")
	}
}

func TestLODPlanRigged(t *testing.T) {
	p := newLODPlan()
	p.addDoc([]byte(`{"ship":{"mesh":"HULL","groups":[[0,6,0],[6,3,1]],"skin":{"GEAR":{"bones":[[0,10,[1]],[10,5,[1]]]},"ODD":{}}},
		"parts":[{"mesh":"GEAR","groups":[[0,3,0]]},{"mesh":"ODD","groups":[[0,3,0]]},{"mesh":"GUN","groups":[[0,9,0]]}]}`))
	p.addDoc([]byte(`{"ship":{"mesh":"HULL2","groups":[[0,3,0]]},"parts":[{"mesh":"GUN","groups":[[0,6,0]]}]}`))
	if g, r := p.forFile("mesh/HULL.m3d.gz"); len(g) != 2 || g[1] != [2]int{6, 3} || r != nil {
		t.Fatalf("hull groups %v runs %v", g, r)
	}
	if g, r := p.forFile("mesh/GEAR.m3d.gz"); len(g) != 1 || len(r) != 2 || r[1] != [2]int{10, 5} {
		t.Fatalf("rigged mesh: groups %v runs %v", g, r)
	}
	if g, _ := p.forFile("mesh/ODD.m3d.gz"); g != nil {
		t.Fatal("a rigged mesh without bones was planned")
	}
	if g, _ := p.forFile("mesh/GUN.m3d.gz"); g != nil {
		t.Fatal("a mesh with two different group lists was planned")
	}
	if g, _ := p.forFile("mesh/holo.HULL.m3d.gz"); g != nil {
		t.Fatal("planned a file that isn't a known mesh")
	}
}

// bone runs: a vertex never snaps to one of another bone
func TestLODMeshRuns(t *testing.T) {
	raw, groups := gridMesh(100)
	nv := 101 * 101
	runs := [][2]int{{0, nv / 2}, {nv / 2, nv - nv/2}}
	orig := append([]byte(nil), raw...)
	if !lodMesh(raw, groups, runs, 20) {
		t.Fatal("not clustered")
	}
	m, _ := decodeEM3(raw)
	o, _ := decodeEM3(orig)
	runOf := func(v uint32) int {
		if int(v) < nv/2 {
			return 0
		}
		return 1
	}
	// every kept triangle's corners: each corner's cluster stays in one run, so a triangle wholly inside run 0 in the
	// source can't gain a run-1 corner unless the source had one: count triangles mixing runs before and after
	mix := func(idx []uint32) (n int) {
		for i := 0; i+2 < len(idx); i += 3 {
			a, b, c := idx[i], idx[i+1], idx[i+2]
			if a == b && b == c {
				continue
			}
			if runOf(a) != runOf(b) || runOf(b) != runOf(c) {
				n++
			}
		}
		return
	}
	if mix(m.idx) > mix(o.idx) {
		t.Fatalf("triangles across bones: %d, was %d", mix(m.idx), mix(o.idx))
	}
}

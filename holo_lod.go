package main

// Lighter ship meshes for Interlink Portable (Ether Link 3.0.0). Interlink draws ships only as holograms, so its meshes
// can be much coarser than the ones Shipyard draws: vertex clustering inside each draw group. The file keeps its layout
// and every index range the ship document refers to (draw groups, which carry the door and gear nodes), so the document
// and the viewer stay as they are:
//   - vertices snap to one vertex per grid cell (holoLODCells cells along the mesh's longest side), per draw group, so
//     a door's triangles never borrow a vertex from the hull;
//   - each group's surviving triangles move to the front of its range, the rest of the range repeats a degenerate
//     triangle (draws nothing; long repeats cost next to nothing gzipped); unused vertices are zeroed;
//   - rigged meshes (ship.skin: doors, ramps and gear legs, bone runs over vertex ranges) cluster within each bone run
//     too, so every vertex stays with its bone; a mesh two documents describe differently is left whole.
// Measured on the 60 biggest LIVE 4.10.2 meshes: 43 M triangles → about 6 % at 128 cells (all groups together).

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"strings"
	"sync"
)

const holoLODCells = 160

// lodPlan: each mesh's draw groups (from the ship documents), and the meshes to leave whole.
type lodPlan struct {
	mu     sync.Mutex
	groups map[string][][2]int
	runs   map[string][][2]int // rigged meshes: each bone's vertex range
	keyOf  map[string]string   // mesh -> its group list (and bone runs) as JSON: two different ones, left whole
	skip   map[string]bool
}

func newLODPlan() *lodPlan {
	return &lodPlan{groups: map[string][][2]int{}, runs: map[string][][2]int{}, keyOf: map[string]string{}, skip: map[string]bool{}}
}

// pairs: [[first, count, …], …] → [][2]int
func pairs(v any) [][2]int {
	var out [][2]int
	gs, _ := v.([]any)
	for _, g := range gs {
		if a, ok := g.([]any); ok && len(a) >= 2 {
			f, _ := a[0].(float64)
			n, _ := a[1].(float64)
			out = append(out, [2]int{int(f), int(n)})
		}
	}
	return out
}

// note records one description of a mesh (under p.mu); a different one than before leaves it whole.
func (p *lodPlan) note(m, kind string, v [][2]int) {
	kb, _ := json.Marshal(v)
	k := kind + string(kb)
	if old, seen := p.keyOf[m+"|"+kind]; seen && old != k {
		p.skip[m] = true
	}
	p.keyOf[m+"|"+kind] = k
}

// addDoc reads one ship document (gzipped or not).
func (p *lodPlan) addDoc(b []byte) {
	if len(b) > 2 && b[0] == 0x1f && b[1] == 0x8b {
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return
		}
		if b, err = io.ReadAll(zr); err != nil {
			return
		}
	}
	var doc any
	if json.Unmarshal(b, &doc) != nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if sk, ok := x["skin"].(map[string]any); ok { // rigged parts: bone runs over vertex ranges
				for m, s := range sk {
					sm, _ := s.(map[string]any)
					runs := pairs(sm["bones"])
					if len(runs) == 0 {
						p.skip[m] = true
						continue
					}
					p.note(m, "runs", runs)
					p.runs[m] = runs
				}
			}
			if m, ok := x["mesh"].(string); ok && m != "" {
				if _, ok := x["groups"].([]any); ok {
					g := pairs(x["groups"])
					p.note(m, "groups", g)
					p.groups[m] = g
				}
			}
			for _, c := range x {
				walk(c)
			}
		case []any:
			for _, c := range x {
				walk(c)
			}
		}
	}
	walk(doc)
}

// forFile: the draw groups (and, rigged, the bone runs) to cluster within for a cache file ("mesh/<id>.m3d.gz"); nil
// groups: leave it whole.
func (p *lodPlan) forFile(name string) (groups, runs [][2]int) {
	if p == nil {
		return nil, nil
	}
	id, ok := strings.CutPrefix(name, "mesh/")
	if !ok {
		return nil, nil
	}
	id = strings.TrimSuffix(id, ".m3d.gz")
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.skip[id] {
		return nil, nil
	}
	return p.groups[id], p.runs[id]
}

// lodMesh clusters an uncompressed EM3D/EM3C mesh in place (see the top of the file). False: not a mesh it can read.
func lodMesh(raw []byte, groups, runs [][2]int, cells int) bool {
	if len(raw) < 36 || (string(raw[:4]) != "EM3D" && string(raw[:4]) != "EM3C") || len(groups) == 0 {
		return false
	}
	le := binary.LittleEndian
	nv, ni := int(le.Uint32(raw[4:])), int(le.Uint32(raw[8:]))
	ix := 36 + nv*10 // the indices
	if string(raw[:4]) == "EM3C" {
		ix += nv * 4
	}
	isz := 2
	if nv >= 65536 {
		isz = 4
	}
	if nv <= 0 || ix+ni*isz > len(raw) {
		return false
	}
	var span [3]float64
	ext := 0.0
	for a := 0; a < 3; a++ {
		lo := float64(math.Float32frombits(le.Uint32(raw[12+a*4:])))
		hi := float64(math.Float32frombits(le.Uint32(raw[24+a*4:])))
		span[a] = hi - lo
		ext = max(ext, span[a])
	}
	if ext <= 0 {
		return false
	}
	var cellQ [3]float64 // one cell, in quantized units, per axis
	for a := 0; a < 3; a++ {
		if span[a] > 0 {
			cellQ[a] = 65535 * (ext / float64(cells)) / span[a]
		} else {
			cellQ[a] = 65536
		}
	}
	getI := func(i int) uint32 {
		if isz == 2 {
			return uint32(le.Uint16(raw[ix+i*2:]))
		}
		return le.Uint32(raw[ix+i*4:])
	}
	setI := func(i int, v uint32) {
		if isz == 2 {
			le.PutUint16(raw[ix+i*2:], uint16(v))
		} else {
			le.PutUint32(raw[ix+i*4:], v)
		}
	}
	cell := func(v uint32, a int) uint64 {
		q := float64(int16(le.Uint16(raw[36+(int(v)*3+a)*2:]))) + 32768
		return uint64(q/cellQ[a]) & 0xffff
	}
	runOf := make([]int32, nv) // rigged: the bone run each vertex moves with (0: none)
	for ri, r := range runs {
		for v := max(0, r[0]); v < min(nv, r[0]+r[1]); v++ {
			runOf[v] = int32(ri + 1)
		}
	}
	type cellKey struct {
		run int32
		c   uint64
	}
	used := make([]bool, nv)
	covered := make([]bool, (ni+2)/3)
	for _, g := range groups {
		first, count := g[0], g[1]
		if first < 0 || count <= 0 || first+count > ni || first%3 != 0 || count%3 != 0 {
			continue
		}
		rep := map[cellKey]uint32{} // per group: a door's triangles never borrow a vertex from the hull
		repOf := func(v uint32) uint32 {
			if int(v) >= nv {
				return v
			}
			k := cellKey{runOf[v], cell(v, 0)<<32 | cell(v, 1)<<16 | cell(v, 2)}
			if r, ok := rep[k]; ok {
				return r
			}
			rep[k] = v
			return v
		}
		seen := map[[3]uint32]bool{}
		out, kept := first, 0
		var fill uint32
		for t := first; t+2 < first+count; t += 3 {
			covered[t/3] = true
			a, b, c := repOf(getI(t)), repOf(getI(t+1)), repOf(getI(t+2))
			if a == b || b == c || a == c {
				continue
			}
			k := [3]uint32{a, b, c}
			if k[0] > k[1] {
				k[0], k[1] = k[1], k[0]
			}
			if k[1] > k[2] {
				k[1], k[2] = k[2], k[1]
			}
			if k[0] > k[1] {
				k[0], k[1] = k[1], k[0]
			}
			if seen[k] {
				continue
			}
			seen[k] = true
			setI(out, a)
			setI(out+1, b)
			setI(out+2, c)
			out += 3
			if kept == 0 {
				fill = a
			}
			kept++
		}
		if kept == 0 { // nothing survived (a tiny group): it stays as it was (untouched: nothing was written)
			for t := first; t < first+count; t++ {
				if v := getI(t); int(v) < nv {
					used[v] = true
				}
			}
			continue
		}
		for t := first; t < out; t++ {
			used[getI(t)] = true
		}
		for t := out; t < first+count; t++ {
			setI(t, fill)
		}
	}
	for t := 0; t+2 < ni; t += 3 { // indices outside every group: untouched, their vertices kept
		if !covered[t/3] {
			for k := 0; k < 3; k++ {
				if v := getI(t + k); int(v) < nv {
					used[v] = true
				}
			}
		}
	}
	for v := 0; v < nv; v++ {
		if !used[v] {
			clear(raw[36+v*6 : 36+v*6+6])
		}
	}
	return true
}

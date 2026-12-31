package live

// Light station holograms (KinaImma 12-27: "I don't think we need hi-def models, just something with the basic shape
// and as a hologram, so we can use those instead of our default model on the star map itself").
//
// item/stationlo.<base>.json.gz: one mesh for the whole outside of a station, at the game's lightest detail level,
// big pieces only (stLoMinSize), the hidden parts left out (no-draw, decals, screens), welded on a coarse grid until it's
// under stLoTris triangles. No materials or textures: the Star Map and the station card draw it as a hologram. The card's
// maximized view still loads the full textured model (station.go).
//   {"lo": true, "mesh": id, "bb": [6], "tris": n}

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"regexp"
	"strings"

	"sccompanion/internal/ivo"
)

const (
	stLoLOD     = 4
	stLoMinSize = 6.0
	stLoTris    = 60000
)

var reStLoHide = regexp.MustCompile(`(?i)^internal_|proxy|nodraw`)

// em3cRead: positions and indices back out of an EM3C mesh (em3c in live.go)
func em3cRead(b []byte) (pos [][3]float32, idx []uint32, ok bool) {
	if zr, err := gzip.NewReader(bytes.NewReader(b)); err == nil {
		if r, err := io.ReadAll(zr); err == nil {
			b = r
		}
	}
	if len(b) < 36 || string(b[:4]) != "EM3C" {
		return nil, nil, false
	}
	nv, ni := int(binary.LittleEndian.Uint32(b[4:])), int(binary.LittleEndian.Uint32(b[8:]))
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a] = math.Float32frombits(binary.LittleEndian.Uint32(b[12+4*a:]))
		hi[a] = math.Float32frombits(binary.LittleEndian.Uint32(b[24+4*a:]))
	}
	o := 36
	need := o + nv*6 + nv*4 + nv*4
	isz := 2
	if nv >= 65536 {
		isz = 4
	}
	if len(b) < need+ni*isz {
		return nil, nil, false
	}
	pos = make([][3]float32, nv)
	for i := 0; i < nv; i++ {
		for a := 0; a < 3; a++ {
			q := int16(binary.LittleEndian.Uint16(b[o+(i*3+a)*2:]))
			pos[i][a] = lo[a] + (float32(q)+32768)/65535*max(hi[a]-lo[a], 1e-6)
		}
	}
	o = need
	idx = make([]uint32, ni)
	for i := 0; i < ni; i++ {
		if isz == 2 {
			idx[i] = uint32(binary.LittleEndian.Uint16(b[o+i*2:]))
		} else {
			idx[i] = binary.LittleEndian.Uint32(b[o+i*4:])
		}
	}
	return pos, idx, true
}

// weld: vertices snapped to a grid of cell metres and merged; triangles that collapse are dropped
func weld(pos [][3]float32, idx []uint32, cell float64) ([][3]float32, []uint32) {
	type key [3]int32
	at := map[key]uint32{}
	var out [][3]float32
	var sum [][4]float64
	remap := make([]uint32, len(pos))
	for i, p := range pos {
		k := key{int32(math.Floor(float64(p[0]) / cell)), int32(math.Floor(float64(p[1]) / cell)), int32(math.Floor(float64(p[2]) / cell))}
		j, ok := at[k]
		if !ok {
			j = uint32(len(out))
			at[k] = j
			out = append(out, p)
			sum = append(sum, [4]float64{})
		}
		sum[j][0] += float64(p[0])
		sum[j][1] += float64(p[1])
		sum[j][2] += float64(p[2])
		sum[j][3]++
		remap[i] = j
	}
	for j := range out {
		out[j] = [3]float32{float32(sum[j][0] / sum[j][3]), float32(sum[j][1] / sum[j][3]), float32(sum[j][2] / sum[j][3])}
	}
	type tri [3]uint32
	seen := map[tri]bool{}
	var ni []uint32
	for t := 0; t+2 < len(idx); t += 3 {
		a, b, c := remap[idx[t]], remap[idx[t+1]], remap[idx[t+2]]
		if a == b || b == c || a == c {
			continue
		}
		k := tri{a, b, c}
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
		ni = append(ni, a, b, c)
	}
	return out, ni
}

// StationLo builds (once) the light hologram of a station (kept under "stationlo.<base>")
func (s *Source) StationLo(base string) (*ShipFiles, error) {
	base = strings.ToLower(base)
	if base == "" || strings.ContainsAny(base, "/\\") {
		return nil, fmt.Errorf("bad station name")
	}
	p := s.stPath(base)
	if p == "" {
		return nil, fmt.Errorf("no station container %s", base)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "stationlo." + base
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	ps := s.stationPieces(p, stLoLOD, stLoMinSize, nil)
	type part struct {
		pos [][3]float32
		idx []uint32
		bb  [6]float64
	}
	var parts []part
	for _, x := range ps {
		if pos, idx, pb, ok := s.stPiece(x); ok {
			parts = append(parts, part{pos, idx, pb})
		}
	}
	// (12-27) only the station itself: the biggest structure of pieces that touch (see stCluster)
	boxes := make([][6]float64, len(parts))
	tris := make([]int, len(parts))
	for i, q := range parts {
		boxes[i], tris[i] = q.bb, len(q.idx)/3
	}
	keep := stCluster(boxes, tris, stLinkM)
	var pos [][3]float32
	var idx []uint32
	for i, q := range parts {
		if !keep[i] {
			continue
		}
		off := uint32(len(pos))
		pos = append(pos, q.pos...)
		for _, k := range q.idx {
			idx = append(idx, off+k)
		}
	}
	if len(idx) == 0 {
		return nil, fmt.Errorf("no pieces in %s", base)
	}
	bb := [6]float64{math.Inf(1), math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for _, k := range idx { // what's drawn: the hidden groups' vertices are still in pos
		v := pos[k]
		for a := 0; a < 3; a++ {
			bb[a], bb[a+3] = math.Min(bb[a], float64(v[a])), math.Max(bb[a+3], float64(v[a]))
		}
	}
	size := math.Max(bb[3]-bb[0], math.Max(bb[4]-bb[1], bb[5]-bb[2]))
	raw := len(idx) / 3
	for cell := size / 900; len(idx)/3 > stLoTris && cell < size/40; cell *= 1.5 {
		pos, idx = weld(pos, idx, cell)
	}
	id := "stlo_" + base
	s.meshes[id] = em3c(&ivo.Static{Pos: pos, Idx: idx}, nil)
	j, _ := json.Marshal(map[string]any{"lo": true, "mesh": id, "bb": bb[:], "tris": len(idx) / 3})
	f := &ShipFiles{Doc: gz(j), Meshes: []string{id}}
	log.Printf("live: station hologram %s: %d of %d pieces, %d → %d triangles", base, len(keepN(keep)), len(ps), raw, len(idx)/3)
	s.files[key] = f
	return f, nil
}

func toInt(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	}
	return 0
}

// stLinkM: pieces whose boxes come this close are one structure (a gap of open space between them is more)
const stLinkM = 40.0

// stCluster (12-27): which pieces are the station. Outposts, wrecks, beacons and marker lights placed around it hundreds
// of metres out (CRU-L1's yard) touch nothing of it, and fitted into the view they shrank the station to a dot, so pieces
// whose boxes (grown by link) overlap are joined and the group with the most triangles is kept.
func stCluster(bb [][6]float64, tris []int, link float64) []bool {
	n := len(bb)
	keep := make([]bool, n)
	par := make([]int, n)
	for i := range par {
		par[i] = i
	}
	find := func(i int) int {
		for par[i] != i {
			par[i] = par[par[i]]
			i = par[i]
		}
		return i
	}
	h := link / 2
	for i := 0; i < n; i++ {
		a := bb[i]
		for j := i + 1; j < n; j++ {
			b := bb[j]
			if a[0]-h <= b[3]+h && b[0]-h <= a[3]+h && a[1]-h <= b[4]+h && b[1]-h <= a[4]+h && a[2]-h <= b[5]+h && b[2]-h <= a[5]+h {
				if x, y := find(i), find(j); x != y {
					par[x] = y
				}
			}
		}
	}
	// the biggest group near the container's own origin if it's at least a quarter the size of the biggest of all, else
	// the biggest (12-31: some containers also place large structures far off)
	sum, near0 := map[int]int{}, map[int]bool{}
	for i := 0; i < n; i++ {
		r := find(i)
		sum[r] += tris[i] + 1
		b := bb[i]
		d2 := 0.0
		for a := 0; a < 3; a++ {
			if v := math.Max(b[a], math.Min(0, b[a+3])); v != 0 {
				d2 += v * v
			}
		}
		if d2 < 5000*5000 {
			near0[r] = true
		}
	}
	best, bn, top := -1, -1, 0
	for _, v := range sum {
		top = max(top, v)
	}
	for pass := 0; pass < 2 && best < 0; pass++ {
		for r, v := range sum {
			if (pass == 1 || (near0[r] && v*4 >= top)) && v > bn {
				best, bn = r, v
			}
		}
	}
	// (12-31) and anything close to it: a module joined by a long tube or a gap (Seraphim's shops and habs) is part of
	// the station; outposts and beacons hundreds of metres out are not
	m := [6]float64{math.Inf(1), math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i := 0; i < n; i++ {
		if find(i) == best {
			for a := 0; a < 3; a++ {
				m[a], m[a+3] = math.Min(m[a], bb[i][a]), math.Max(m[a+3], bb[i][a+3])
			}
		}
	}
	const near = 250.0
	for i := 0; i < n; i++ {
		b := bb[i]
		keep[i] = find(i) == best || (b[0] <= m[3]+near && m[0]-near <= b[3] && b[1] <= m[4]+near && m[1]-near <= b[4] && b[2] <= m[5]+near && m[2]-near <= b[5])
	}
	return keep
}

func keepN(k []bool) []int {
	var o []int
	for i, v := range k {
		if v {
			o = append(o, i)
		}
	}
	return o
}

func num(v any) float64 { f, _ := v.(float64); return f }

// stPiece: one placed station piece in station space: its vertices, the indices of its drawn groups (no NoDraw, decal or
// UI surfaces) and the box of what's drawn
func (s *Source) stPiece(x map[string]any) (pos [][3]float32, idx []uint32, pb [6]float64, ok bool) {
	pb = [6]float64{math.Inf(1), math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	mp, mi, ok := em3cRead(s.meshes[str(x["mesh"])])
	if !ok {
		return nil, nil, pb, false
	}
	var P [16]float64
	pl, _ := x["place"].([]any)
	for j, v := range pl {
		P[j], _ = v.(float64)
	}
	// the drawn groups only
	mats, _ := x["materials"].([]map[string]any)
	if mats == nil {
		if ma, ok := x["materials"].([]any); ok {
			for _, m := range ma {
				mm, _ := m.(map[string]any)
				mats = append(mats, mm)
			}
		}
	}
	hidden := func(m int) bool {
		if m < 0 || m >= len(mats) || mats[m] == nil {
			return false
		}
		sh := str(mats[m]["shader"])
		return sh == "NoDraw" || sh == "MeshDecal" || sh == "UIPlane" || sh == "UIMesh" || reStLoHide.MatchString(str(mats[m]["name"]))
	}
	for _, v := range mp { // column-major place (station.go)
		X, Y, Z := float64(v[0]), float64(v[1]), float64(v[2])
		w := [3]float64{P[0]*X + P[4]*Y + P[8]*Z + P[12], P[1]*X + P[5]*Y + P[9]*Z + P[13], P[2]*X + P[6]*Y + P[10]*Z + P[14]}
		pos = append(pos, [3]float32{float32(w[0]), float32(w[1]), float32(w[2])})
	}
	groups, _ := x["groups"].([]any)
	if len(groups) == 0 {
		idx = append(idx, mi...)
	}
	for _, gv := range groups {
		g, _ := gv.([]any)
		if len(g) < 3 {
			continue
		}
		first, count, m := toInt(g[0]), toInt(g[1]), toInt(g[2])
		if hidden(m) || first < 0 || first+count > len(mi) {
			continue
		}
		idx = append(idx, mi[first:first+count]...)
	}
	for _, k := range idx { // the box of what's drawn (a hidden volume can be kilometres wide)
		if int(k) >= len(pos) {
			continue
		}
		for a, w := range pos[k] {
			pb[a], pb[a+3] = math.Min(pb[a], float64(w)), math.Max(pb[a+3], float64(w))
		}
	}
	return pos, idx, pb, len(idx) > 0 && len(pos) > 0
}

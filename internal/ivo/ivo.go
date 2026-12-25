// Package ivo reads CIG's IVO geometry (.cga/.cgf + .cgam/.cgfm) and builds one static mesh with every node placed,
// as m3d-proto's ivo.py + ship_conv.py (mode 16) do. Own code; format notes from StarBreaker (MIT) via our Python tools.
package ivo

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"
)

const (
	chNodeMeshCombo = 0x70697FDA
	chMtlName       = 0x83353333
	chMesh1         = 0xB8757777
	chMesh2         = 0xB875B2D9

	sIndices   = 0xEECDC168
	sVertsUVs  = 0x91329AE9
	sTangents  = 0xB95E9A1B
	sBoneMap32 = 0x6ECA3708
	sQTangents = 0xEE057252
	sNormals   = 0x9CF3F615
	sColors    = 0xD9EED421
	sVertsUVsQ = 0xB3A70D5E
	sUnknown   = 0x677C7B23
)

var known = map[uint32]bool{sVertsUVsQ: true, sIndices: true, sVertsUVs: true, sTangents: true, sBoneMap32: true, sQTangents: true, sNormals: true, sColors: true, sUnknown: true}

type Chunk struct{ Type, Ver, Off uint32 }

// PerAxisFixes counts the axes the per-axis fallback re-fitted (testing: which meshes the fix touches).
var PerAxisFixes atomic.Int64

// NodeFixes counts meshes kept as decoded because the node matrices threw them outside their box (testing).
var NodeFixes atomic.Int64

// Debug prints BuildStatic's fit (testing: cmd/ivoprobe).
var Debug bool

func le32(b []byte, o int) uint32 { return binary.LittleEndian.Uint32(b[o:]) }
func lef(b []byte, o int) float64 { return float64(math.Float32frombits(le32(b, o))) }
func le16(b []byte, o int) uint16 { return binary.LittleEndian.Uint16(b[o:]) }

func Chunks(b []byte) ([]Chunk, error) {
	if len(b) < 16 || string(b[:4]) != "#ivo" {
		return nil, errors.New("ivo: not an IVO file")
	}
	n, off := int(le32(b, 8)), int(le32(b, 12))
	if off > len(b) || n > (len(b)-off)/16 { // (stress test 12-20: the count is sized from the file, not trusted)
		return nil, errors.New("ivo: chunk table out of range")
	}
	out := make([]Chunk, n)
	for i := range out {
		p := off + i*16
		out[i] = Chunk{le32(b, p), le32(b, p+4), le32(b, p+8)}
	}
	return out, nil
}

func find(cs []Chunk, types ...uint32) (Chunk, bool) {
	for _, c := range cs {
		for _, t := range types {
			if c.Type == t {
				return c, true
			}
		}
	}
	return Chunk{}, false
}

// MtlName: the material file a geometry file names.
func MtlName(b []byte) string {
	cs, err := Chunks(b)
	if err != nil {
		return ""
	}
	if c, ok := find(cs, chMtlName); ok && int(c.Off) < len(b) {
		s := b[c.Off:min(int(c.Off)+256, len(b))]
		for i, x := range s {
			if x == 0 {
				return string(s[:i])
			}
		}
		return string(s)
	}
	return ""
}

type Sub struct{ Mat, Node, First, Count, FirstVertex, NumVertices int }

type Mesh struct {
	NV, NI int
	Subs   []Sub
	BMin   [3]float64
	BMax   [3]float64
	Pos    [][3]float32
	Col    [][4]uint8
	UV     [][2]float32
	Idx    []uint32
}

func half(h uint16) float32 {
	s := uint32(h>>15) << 31
	e := int(h>>10) & 0x1F
	m := uint32(h & 0x3FF)
	switch {
	case e == 0:
		if m == 0 {
			return math.Float32frombits(s)
		}
		f := float32(m) / 1024 * float32(math.Pow(2, -14))
		if s != 0 {
			f = -f
		}
		return f
	case e == 31:
		return math.Float32frombits(s | 0x7F800000 | m<<13)
	}
	return math.Float32frombits(s | uint32(e-15+127)<<23 | m<<13)
}

// ReadMesh reads the mesh chunk of a .cgam/.skinm.
func ReadMesh(b []byte) (*Mesh, error) {
	cs, err := Chunks(b)
	if err != nil {
		return nil, err
	}
	c, ok := find(cs, chMesh1, chMesh2)
	if !ok {
		return nil, errors.New("ivo: no mesh chunk")
	}
	o := int(c.Off)
	if o+168 > len(b) {
		return nil, errors.New("ivo: mesh chunk out of range")
	}
	m := &Mesh{NV: int(le32(b, o+8)), NI: int(le32(b, o+12))}
	nsub := int(le32(b, o+16))
	if nsub > (len(b)-o-168)/48 {
		return nil, errors.New("ivo: mesh chunk out of range")
	}
	for i := 0; i < 3; i++ {
		m.BMin[i] = lef(b, o+24+4*i)
		m.BMax[i] = lef(b, o+36+4*i)
	}
	for k := 0; k < nsub; k++ {
		q := o + 168 + k*48
		mat := le32(b, q)
		m.Subs = append(m.Subs, Sub{Mat: int(mat & 0xFFFF), Node: int(mat >> 16), First: int(le32(b, q+4)), Count: int(le32(b, q+8)),
			FirstVertex: int(le32(b, q+12)), NumVertices: int(le32(b, q+20))})
	}
	p := o + 168 + nsub*48
	for p < len(b)-8 {
		if known[le32(b, p)] && le32(b, p+4) > 0 && le32(b, p+4) <= 64 {
			break
		}
		p += 4
	}
	for p < len(b)-8 {
		typ, bpe := le32(b, p), int(le32(b, p+4))
		if !known[typ] {
			break
		}
		cnt := m.NV
		if typ == sIndices {
			cnt = m.NI
		}
		d := b[p+8:]
		// each stream's elements must be in the file before they are allocated (stress test 12-20); this also keeps
		// the skip below from overflowing
		if bpe > len(d) || cnt > len(d) || cnt*bpe > len(d) {
			break
		}
		if typ == sIndices && bpe != 2 && cnt > len(d)/4 {
			break // read as 4 bytes each
		}
		switch {
		case typ == sIndices:
			m.Idx = make([]uint32, cnt)
			for i := range m.Idx {
				if bpe == 2 {
					m.Idx[i] = uint32(le16(d, i*2))
				} else {
					m.Idx[i] = le32(d, i*4)
				}
			}
		case typ == sVertsUVs && bpe == 20:
			m.Pos, m.Col, m.UV = make([][3]float32, cnt), make([][4]uint8, cnt), make([][2]float32, cnt)
			for i := 0; i < cnt; i++ {
				r := d[i*20:]
				m.Pos[i] = [3]float32{math.Float32frombits(le32(r, 0)), math.Float32frombits(le32(r, 4)), math.Float32frombits(le32(r, 8))}
				copy(m.Col[i][:], r[12:16])
				m.UV[i] = [2]float32{half(le16(r, 16)), half(le16(r, 18))}
			}
		case typ == sVertsUVsQ && bpe == 16:
			// as numpy: float32 throughout (q / 32767, centre of the float32 box, scale rounded to float32)
			m.Pos, m.Col, m.UV = make([][3]float32, cnt), make([][4]uint8, cnt), make([][2]float32, cnt)
			var c32 [3]float32
			var sc float32 = 1
			for a := 0; a < 3; a++ {
				lo, hi := float32(m.BMin[a]), float32(m.BMax[a])
				c32[a] = (lo + hi) / 2
				sc = max(sc, (hi-lo)/2)
			}
			for i := 0; i < cnt; i++ {
				r := d[i*16:]
				for a := 0; a < 3; a++ {
					q := float32(int16(le16(r, 2*a))) / float32(32767.0)
					m.Pos[i][a] = c32[a] + q*sc
				}
				copy(m.Col[i][:], r[8:12])
				m.UV[i] = [2]float32{half(le16(r, 12)), half(le16(r, 14))}
			}
		}
		p += 8 + cnt*bpe
		p = (p + 7) &^ 7
	}
	if m.Pos == nil || m.Idx == nil {
		return nil, errors.New("ivo: mesh has no positions or indices")
	}
	return m, nil
}

type Static struct {
	Pos       [][3]float32
	UV        [][2]float32
	Col       [][4]uint8
	Idx       []uint32
	Groups    [][3]int // first, count, material
	Nodes     []int
	NodeNames []string
	BMin      [3]float32
	BMax      [3]float32
}

func median(v []float64) float64 {
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	n := len(s)
	if n == 0 {
		return 0
	}
	if n%2 == 1 {
		return s[n/2]
	}
	return (s[n/2-1] + s[n/2]) / 2
}

var rePrint = regexp.MustCompile(`[\x20-\x7e]{2,}`)

// Static places every part of a ship on its node (ship_conv.py mode 16: per-node dequantisation fitted to the node
// boxes, then the node's world matrix). pose: optional posed 3x4 matrices per node index.
func BuildStatic(cga []byte, m *Mesh, pose map[int][12]float64) (*Static, error) {
	cs, err := Chunks(cga)
	if err != nil {
		return nil, err
	}
	c, ok := find(cs, chNodeMeshCombo)
	if !ok {
		return nil, errors.New("ivo: no NodeMeshCombo chunk")
	}
	o := int(c.Off)
	nn := int(le32(cga, o+4))
	mat := func(k int) [12]float64 {
		var t [12]float64
		for i := range t {
			t[i] = lef(cga, o+64+k*208+4*i)
		}
		return t
	}
	bbox := func(k int) [6]float64 {
		var t [6]float64
		for i := range t {
			t[i] = lef(cga, o+64+k*208+120+4*i)
		}
		return t
	}
	// names
	maxNode := 0
	for _, s := range m.Subs {
		maxNode = max(maxNode, s.Node)
	}
	// no node table (simple parts, e.g. some radars and Polaris torpedo tubes): positions are in the part's own
	// space within the mesh box, placed with no node matrix
	noNodes := nn == 0
	if !noNodes && o+64+maxNode*208+144 > len(cga) {
		return nil, fmt.Errorf("ivo: node table out of range (%d nodes, part uses node %d)", nn, maxNode)
	}
	np := o + 64 + nn*208 + int(le32(cga, o+16))*2
	var names []string
	if np < len(cga) {
		for _, x := range rePrint.FindAll(cga[np:min(np+40000, len(cga))], -1) {
			names = append(names, string(x))
		}
	}
	if noNodes {
		names = nil // the bytes after an empty node table aren't names
	}
	if len(names) > maxNode+1 {
		names = names[:maxNode+1]
	}
	// Q: positions back in -1..1 of the mesh box
	var ctr [3]float64
	scale := 1.0
	for i := 0; i < 3; i++ {
		ctr[i] = (m.BMin[i] + m.BMax[i]) / 2
		scale = math.Max(scale, (m.BMax[i]-m.BMin[i])/2)
	}
	var rawHalf [3]float64 // how far the decoded positions reach from the box centre, per axis
	for _, p := range m.Pos {
		for a := 0; a < 3; a++ {
			rawHalf[a] = math.Max(rawHalf[a], math.Abs(float64(p[a])-ctr[a]))
		}
	}
	Q := make([][3]float64, len(m.Pos))
	for i, p := range m.Pos {
		for a := 0; a < 3; a++ {
			Q[i][a] = (float64(p[a]) - ctr[a]) / scale
		}
	}
	// fit one scale/offset per axis: median over nodes of (node box / node's q span)
	type span struct {
		lo, hi [3]float64
		any    bool
	}
	order := []int{}
	groups := map[int]*span{}
	for _, s := range m.Subs {
		if s.NumVertices == 0 {
			continue
		}
		g := groups[s.Node]
		if g == nil {
			g = &span{}
			groups[s.Node] = g
			order = append(order, s.Node)
		}
		for i := s.FirstVertex; i < s.FirstVertex+s.NumVertices; i++ {
			for a := 0; a < 3; a++ {
				if !g.any || Q[i][a] < g.lo[a] {
					g.lo[a] = Q[i][a]
				}
				if !g.any || Q[i][a] > g.hi[a] {
					g.hi[a] = Q[i][a]
				}
			}
			g.any = true
		}
	}
	var ks, offs [3][]float64
	if noNodes {
		order = nil
	}
	for _, n := range order {
		g := groups[n]
		bb := bbox(n)
		okAll := true
		for a := 0; a < 3; a++ {
			if g.hi[a]-g.lo[a] <= 0.02 {
				okAll = false
			}
		}
		if !okAll {
			continue
		}
		if Debug {
			fmt.Printf("node %d q %.3f..%.3f box %.2f..%.2f\n", n, g.lo, g.hi, bb[:3], bb[3:])
		}
		for a := 0; a < 3; a++ {
			k := (bb[3+a] - bb[a]) / (g.hi[a] - g.lo[a])
			ks[a] = append(ks[a], k)
			offs[a] = append(offs[a], bb[a]-g.lo[a]*k)
		}
	}
	var K, OFF [3]float64
	fellBack := false
	for a := 0; a < 3; a++ {
		K[a], OFF[a] = median(ks[a]), median(offs[a])
		// no node box to fit to (small single-node components: S1 power plants, SECO S1 shields, whose node box is
		// empty): K came out 0 and every vertex collapsed onto the origin. Their positions are already right as
		// decoded (they match 2.4.1's meshes), so they're kept as they are.
		if !noNodes && (len(ks[a]) == 0 || K[a] == 0) {
			K[a], OFF[a] = scale, ctr[a]
			fellBack = true
			// ...unless the decoded positions overrun the mesh box on this axis: then they were stored as for a
			// cube of the longest side and fill the box axis by axis, as with no node table (Starlifter top deck
			// light strips and wall caps decoded 16 m tall and stood out through the roof; KinaImma, 2026-12-06)
			if half := (m.BMax[a] - m.BMin[a]) / 2; rawHalf[a] > half*1.05+1e-3 {
				K[a] = half
				PerAxisFixes.Add(1)
			}
			continue
		}
		if noNodes {
			// positions fill the mesh box axis by axis (interior .cgf rooms, radars, Polaris torpedo tubes); one
			// scale for all axes stretched them to a cube of the longest side (Apollo triage ceiling: 26 m tall)
			K[a], OFF[a] = (m.BMax[a]-m.BMin[a])/2, ctr[a]
		}
	}
	if Debug {
		fmt.Printf("mesh box %.2f..%.2f nodes %d noNodes %v rawHalf %.2f K %.3f OFF %.3f\n", m.BMin, m.BMax, nn, noNodes, rawHalf, K, OFF)
	}
	// indices: some parts count from 0 instead of their first vertex
	idx := append([]uint32(nil), m.Idx...)
	for _, s := range m.Subs {
		if s.Count == 0 {
			continue
		}
		ii := idx[s.First : s.First+s.Count]
		lo, hi := ii[0], ii[0]
		for _, v := range ii {
			lo, hi = min(lo, v), max(hi, v)
		}
		if int(hi) < s.FirstVertex || int(lo) < s.FirstVertex {
			d := uint32(s.FirstVertex) - lo
			for i := range ii {
				ii[i] += d
			}
		}
	}
	st := &Static{Pos: make([][3]float32, len(m.Pos)), UV: m.UV, Col: m.Col, Idx: idx, NodeNames: names}
	for _, s := range m.Subs {
		T, ok := pose[s.Node]
		if !ok {
			if noNodes {
				T = [12]float64{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0}
			} else {
				T = mat(s.Node)
			}
		}
		for i := s.FirstVertex; i < s.FirstVertex+s.NumVertices; i++ {
			var p [3]float64
			for a := 0; a < 3; a++ {
				p[a] = OFF[a] + Q[i][a]*K[a]
			}
			for r := 0; r < 3; r++ {
				st.Pos[i][r] = float32(T[r*4]*p[0] + T[r*4+1]*p[1] + T[r*4+2]*p[2] + T[r*4+3])
			}
		}
	}
	// with no node box to fit to, the positions may already sit in the part's own space, and the node matrices then
	// throw the pieces apart (Javelin bridge floor: 46 flat nodes, decoded 837 m wide for an 18 m box). Only absurd
	// overruns count: many parts (Freelancer dashboards: screens around the seat) rightly reach well past a mesh box
	// that only holds their pieces' local positions, and collapse into one spot without their node matrices.
	if fellBack && len(pose) == 0 {
		over := func(at func(i int) [3]float64) float64 {
			w := 0.0
			for i := range m.Pos {
				p := at(i)
				for a := 0; a < 3; a++ {
					w = math.Max(w, math.Max(m.BMin[a]-p[a], p[a]-m.BMax[a]))
				}
			}
			return w
		}
		diag := math.Hypot(math.Hypot(m.BMax[0]-m.BMin[0], m.BMax[1]-m.BMin[1]), m.BMax[2]-m.BMin[2])
		placed := over(func(i int) [3]float64 { p := st.Pos[i]; return [3]float64{float64(p[0]), float64(p[1]), float64(p[2])} })
		raw := func(i int) [3]float64 {
			var p [3]float64
			for a := 0; a < 3; a++ {
				p[a] = OFF[a] + Q[i][a]*K[a]
			}
			return p
		}
		// one node only: the mesh box is the object's own box, and the positions as decoded fill it exactly. A root node
		// turned about (Carrack mid corridor T and corner walls: 180° and 135° yaws) turned the piece with it, out of
		// its box, and the corridor junction behind the hangar stood 6 m inside the hangar. The box decides which fits.
		oneNode := true
		for _, s := range m.Subs {
			oneNode = oneNode && s.Node == m.Subs[0].Node
		}
		miss := func(at func(i int) [3]float64) float64 {
			lo := [3]float64{math.Inf(1), math.Inf(1), math.Inf(1)}
			hi := [3]float64{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
			for i := range m.Pos {
				p := at(i)
				for a := 0; a < 3; a++ {
					lo[a], hi[a] = math.Min(lo[a], p[a]), math.Max(hi[a], p[a])
				}
			}
			e := 0.0
			for a := 0; a < 3; a++ {
				e += math.Abs(lo[a]-m.BMin[a]) + math.Abs(hi[a]-m.BMax[a])
			}
			return e
		}
		turned := false
		if oneNode && len(m.Pos) > 0 && placed > 0.01 {
			pm := miss(func(i int) [3]float64 { p := st.Pos[i]; return [3]float64{float64(p[0]), float64(p[1]), float64(p[2])} })
			// a turn shows as the placed box missing the mesh box where the decoded one fits it; a symmetric piece
			// turned 180° misses only by its small asymmetry (Carrack hangar corner walls: 8 cm a side on a 13 m piece),
			// so the margin is a couple of cm, not a share of the size
			turned = miss(raw) < pm-math.Max(0.002*diag, 0.02)
		}
		if turned || placed > math.Max(5*diag, 20) && over(raw) < 0.02*diag+0.01 {
			for i := range m.Pos {
				p := raw(i)
				st.Pos[i] = [3]float32{float32(p[0]), float32(p[1]), float32(p[2])}
			}
			NodeFixes.Add(1)
			if Debug {
				fmt.Printf("kept as decoded: placed overran %.2f m\n", placed)
			}
		}
	}
	for _, s := range m.Subs {
		st.Groups = append(st.Groups, [3]int{s.First, s.Count, s.Mat})
		st.Nodes = append(st.Nodes, s.Node)
	}
	for a := 0; a < 3; a++ {
		st.BMin[a], st.BMax[a] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	for _, p := range st.Pos {
		for a := 0; a < 3; a++ {
			st.BMin[a], st.BMax[a] = min(st.BMin[a], p[a]), max(st.BMax[a], p[a])
		}
	}
	return st, nil
}

var reNodeName = regexp.MustCompile(`[A-Za-z_$][\x20-\x7e]{2,}\x00`)

// Nodes: every node's name and matrix 0 (3x4, the node in the item's own space), as ship_tree2.py's nodes() reads them:
// names from the CRC table chunk when there is one (hp_probe.py), else the strings after the node table.
func Nodes(cga []byte) (names []string, mats [][12]float64, err error) {
	cs, err := Chunks(cga)
	if err != nil {
		return nil, nil, err
	}
	c, ok := find(cs, chNodeMeshCombo)
	if !ok {
		return nil, nil, errors.New("ivo: no NodeMeshCombo chunk")
	}
	o := int(c.Off)
	nn := int(le32(cga, o+4))
	if nn > 0 && o+64+(nn-1)*208+48 > len(cga) { // (stress test 12-20: the count is checked before it sizes anything)
		return nil, nil, errors.New("ivo: node table out of range")
	}
	mats = make([][12]float64, nn)
	for k := range mats {
		for i := 0; i < 12; i++ {
			mats[k][i] = lef(cga, o+64+k*208+4*i)
		}
	}
	names = make([]string, nn)
	if c2, ok := find(cs, 0xC201973C); ok {
		crc := map[uint32]string{}
		for _, x := range rePrint.FindAll(cga, -1) {
			crc[crc32.ChecksumIEEE(x)] = string(x)
		}
		for _, x := range rePrint.FindAll(cga, -1) {
			lk := crc32.ChecksumIEEE([]byte(strings.ToLower(string(x))))
			if _, ok := crc[lk]; !ok {
				crc[lk] = string(x)
			}
		}
		tbl := make([]string, nn)
		for k := range tbl {
			if n, ok := crc[le32(cga, int(c2.Off)+48+k*16)]; ok {
				tbl[k] = n
			} else {
				tbl[k] = "?"
			}
		}
		for k := range names {
			j := int(le16(cga, o+64+k*208+112))
			switch {
			case j < len(tbl):
				names[k] = tbl[j]
			case k < len(tbl):
				names[k] = tbl[k]
			default:
				names[k] = "node" + itoa(k)
			}
		}
		return names, mats, nil
	}
	p := o + 64 + nn*208
	if p < len(cga) {
		if loc := reNodeName.FindIndex(cga[p:]); loc != nil {
			parts := strings.Split(string(cga[p+loc[0]:]), "\x00")
			for k := 0; k < nn && k < len(parts); k++ {
				names[k] = parts[k]
			}
		}
	}
	return names, mats, nil
}

func itoa(k int) string {
	if k == 0 {
		return "0"
	}
	s := ""
	for k > 0 {
		s = string(rune('0'+k%10)) + s
		k /= 10
	}
	return s
}

// NodeTable: the NodeMeshCombo chunk's offset and node count (208 bytes per node from offset+64: matrix 0 (world) at +0,
// matrix 1 (local) at +48, parent index (u16, 0xFFFF = root) at +116), and the node names that follow the table.
func NodeTable(cga []byte) (off, nn int, names []string, err error) {
	cs, err := Chunks(cga)
	if err != nil {
		return 0, 0, nil, err
	}
	c, ok := find(cs, chNodeMeshCombo)
	if !ok {
		return 0, 0, nil, errors.New("ivo: no NodeMeshCombo chunk")
	}
	o := int(c.Off)
	nn = int(le32(cga, o+4))
	np := o + 64 + nn*208 + int(le32(cga, o+16))*2
	if np < len(cga) {
		for _, x := range rePrint.FindAll(cga[np:min(np+400000, len(cga))], -1) {
			if len(names) >= nn {
				break
			}
			names = append(names, string(x))
		}
	}
	return o, nn, names, nil
}

// F32 reads a little-endian float32 as float64 (for callers walking chunk tables).
func F32(b []byte, o int) float64 { return lef(b, o) }

// U16 reads a little-endian uint16.
func U16(b []byte, o int) int { return int(le16(b, o)) }

// NodeBoxes (testing): each node's box from the NodeMeshCombo table, as BuildStatic reads it.
func NodeBoxes(cga []byte) ([][6]float64, error) {
	cs, err := Chunks(cga)
	if err != nil {
		return nil, err
	}
	c, ok := find(cs, chNodeMeshCombo)
	if !ok {
		return nil, errors.New("ivo: no NodeMeshCombo chunk")
	}
	o := int(c.Off)
	nn := int(le32(cga, o+4))
	var out [][6]float64
	for k := 0; k < nn && o+64+k*208+144 <= len(cga); k++ {
		var t [6]float64
		for i := range t {
			t[i] = lef(cga, o+64+k*208+120+4*i)
		}
		out = append(out, t)
	}
	return out, nil
}

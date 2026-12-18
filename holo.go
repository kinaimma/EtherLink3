package main

// Low-poly ship models for the Star Map's fleet markers ("ship models" toggle): the ship's hull and placed parts from
// its cached document and meshes, merged and cut down to about 2,000 triangles by vertex clustering. Served as
// mesh/holo.<ship>.m3d.gz in the "EM3D" layout (positions quantized to int16 within lo..hi, no UVs used), cached per
// game build with the ships set. A few KB per ship, so a fleet of them costs next to nothing beside the game.

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strings"
)

type holoMesh struct {
	pos [][3]float32
	idx []uint32
}

// decodeEM3: an "EM3D"/"EM3C" mesh (gzipped or not): positions and indices.
func decodeEM3(b []byte) (*holoMesh, error) {
	if len(b) > 2 && b[0] == 0x1f && b[1] == 0x8b {
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return nil, err
		}
		if b, err = io.ReadAll(zr); err != nil {
			return nil, err
		}
	}
	if len(b) < 36 || (string(b[:4]) != "EM3D" && string(b[:4]) != "EM3C") {
		return nil, fmt.Errorf("not an EM3D/EM3C mesh")
	}
	le := binary.LittleEndian
	nv, ni := int(le.Uint32(b[4:])), int(le.Uint32(b[8:]))
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a] = math.Float32frombits(le.Uint32(b[12+a*4:]))
		hi[a] = math.Float32frombits(le.Uint32(b[24+a*4:]))
	}
	o := 36
	need := o + nv*6 + nv*4
	if string(b[:4]) == "EM3C" {
		need += nv * 4
	}
	isz := 2
	if nv >= 65536 {
		isz = 4
	}
	if len(b) < need+ni*isz {
		return nil, fmt.Errorf("short mesh")
	}
	m := &holoMesh{pos: make([][3]float32, nv), idx: make([]uint32, ni)}
	for i := 0; i < nv; i++ {
		for a := 0; a < 3; a++ {
			q := float32(int16(le.Uint16(b[o+(i*3+a)*2:])))
			m.pos[i][a] = lo[a] + (q+32768)/65535*(hi[a]-lo[a])
		}
	}
	o = need
	for i := 0; i < ni; i++ {
		if isz == 2 {
			m.idx[i] = uint32(le.Uint16(b[o+i*2:]))
		} else {
			m.idx[i] = le.Uint32(b[o+i*4:])
		}
	}
	return m, nil
}

var hiddenShader = map[string]bool{"NoDraw": true, "MeshDecal": true, "UIPlane": true, "UIMesh": true}

// buildHolo: the low-poly model of one ship.
func (g *gameFiles) buildHolo(id string) ([]byte, error) { return g.buildHoloAt(id, "mesh/holo.", 36) }

// holoHDCells: the tablet's scope (Aoidos) draws one ship big, so it gets a finer cut of the same model
// (mesh/holohd.<ship>.m3d.gz, made on first ask like the small one).
const holoHDCells = 96

func (g *gameFiles) buildHoloAt(id, prefix string, cells int) ([]byte, error) {
	n := prefix + id + ".m3d.gz"
	if b, ok := g.cache.read(n); ok {
		return b, nil
	}
	return g.once(n, func() ([]byte, error) {
		raw, ok := g.read("item/ship." + id + ".json.gz")
		if !ok {
			return nil, fmt.Errorf("ship %s isn't built", id)
		}
		var doc struct {
			Ship  map[string]any   `json:"ship"`
			Parts []map[string]any `json:"parts"`
		}
		if err := json.Unmarshal(gunzipBytes(raw), &doc); err != nil {
			return nil, err
		}
		var pos [][3]float32
		var idx []uint32
		add := func(it map[string]any, place []float64) {
			mesh, _ := it["mesh"].(string)
			if mesh == "" {
				return
			}
			mb, ok := g.read("mesh/" + mesh + ".m3d.gz")
			if !ok {
				return
			}
			m, err := decodeEM3(mb)
			if err != nil {
				return
			}
			mats, _ := it["materials"].([]any)
			hidden := func(mi int) bool {
				if mi < 0 || mi >= len(mats) {
					return false
				}
				mt, _ := mats[mi].(map[string]any)
				sh, _ := mt["shader"].(string)
				nm, _ := mt["name"].(string)
				return hiddenShader[sh] || strings.HasPrefix(nm, "internal_") || strings.Contains(strings.ToLower(nm), "proxy")
			}
			base := uint32(len(pos))
			for _, p := range m.pos {
				if place != nil { // column-major 4x4 (three.js order)
					x, y, z := float64(p[0]), float64(p[1]), float64(p[2])
					p = [3]float32{float32(place[0]*x + place[4]*y + place[8]*z + place[12]),
						float32(place[1]*x + place[5]*y + place[9]*z + place[13]),
						float32(place[2]*x + place[6]*y + place[10]*z + place[14])}
				}
				pos = append(pos, p)
			}
			groups, _ := it["groups"].([]any)
			if len(groups) == 0 {
				for _, v := range m.idx {
					idx = append(idx, base+v)
				}
				return
			}
			for _, gr := range groups {
				a, _ := gr.([]any)
				if len(a) < 3 {
					continue
				}
				first, count, mi := int(fnum(a[0])), int(fnum(a[1])), int(fnum(a[2]))
				if hidden(mi) || first < 0 || first+count > len(m.idx) {
					continue
				}
				for _, v := range m.idx[first : first+count] {
					idx = append(idx, base+v)
				}
			}
		}
		add(doc.Ship, nil)
		for _, p := range doc.Parts {
			pl, _ := p["place"].([]any)
			if len(pl) != 16 {
				continue
			}
			place := make([]float64, 16)
			for i := range pl {
				place[i] = fnum(pl[i])
			}
			add(p, place)
		}
		if len(idx) == 0 {
			return nil, fmt.Errorf("ship %s has no drawable mesh", id)
		}
		b := encodeHolo(clusterMesh(pos, idx, cells))
		g.cache.begin(n, []string{n}, nil)
		g.cache.put(n, b)
		g.cache.finish(n)
		return b, nil
	})
}

func fnum(v any) float64 { f, _ := v.(float64); return f }

// clusterMesh: vertex clustering on a grid of `cells` along the longest side (only the used vertices count).
func clusterMesh(pos [][3]float32, idx []uint32, cells int) *holoMesh {
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a], hi[a] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	for _, v := range idx {
		p := pos[v]
		for a := 0; a < 3; a++ {
			lo[a], hi[a] = min(lo[a], p[a]), max(hi[a], p[a])
		}
	}
	L := max(hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2], 1e-3)
	cs := L / float32(cells)
	type acc struct {
		s [3]float64
		n int
		i uint32
	}
	cell := map[[3]int32]*acc{}
	var out holoMesh
	remap := func(v uint32) uint32 {
		p := pos[v]
		k := [3]int32{int32((p[0] - lo[0]) / cs), int32((p[1] - lo[1]) / cs), int32((p[2] - lo[2]) / cs)}
		c := cell[k]
		if c == nil {
			c = &acc{i: uint32(len(out.pos))}
			cell[k] = c
			out.pos = append(out.pos, [3]float32{})
		}
		c.s[0], c.s[1], c.s[2] = c.s[0]+float64(p[0]), c.s[1]+float64(p[1]), c.s[2]+float64(p[2])
		c.n++
		return c.i
	}
	seen := map[[3]uint32]bool{}
	for t := 0; t+2 < len(idx); t += 3 {
		a, b, c := remap(idx[t]), remap(idx[t+1]), remap(idx[t+2])
		if a == b || b == c || a == c {
			continue
		}
		k := [3]uint32{a, b, c} // one copy of a face, whichever corner it starts at
		if b < a && b < c {
			k = [3]uint32{b, c, a}
		} else if c < a && c < b {
			k = [3]uint32{c, a, b}
		}
		if seen[k] {
			continue
		}
		seen[k] = true
		out.idx = append(out.idx, a, b, c)
	}
	for _, c := range cell {
		out.pos[c.i] = [3]float32{float32(c.s[0] / float64(c.n)), float32(c.s[1] / float64(c.n)), float32(c.s[2] / float64(c.n))}
	}
	return &out
}

// encodeHolo: "EM3D" (as the viewer reads it), gzipped.
func encodeHolo(m *holoMesh) []byte {
	var buf bytes.Buffer
	w := func(v any) { _ = binary.Write(&buf, binary.LittleEndian, v) }
	nv, ni := len(m.pos), len(m.idx)
	buf.WriteString("EM3D")
	w(uint32(nv))
	w(uint32(ni))
	var lo, hi [3]float32
	for a := 0; a < 3; a++ {
		lo[a], hi[a] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	for _, p := range m.pos {
		for a := 0; a < 3; a++ {
			lo[a], hi[a] = min(lo[a], p[a]), max(hi[a], p[a])
		}
	}
	w(lo)
	w(hi)
	for _, p := range m.pos {
		for a := 0; a < 3; a++ {
			span := max(hi[a]-lo[a], 1e-6)
			w(int16(math.RoundToEven(float64((p[a]-lo[a])/span*65535 - 32768))))
		}
	}
	w(make([]uint16, nv*2)) // no UVs
	if nv < 65536 {
		for _, v := range m.idx {
			w(uint16(v))
		}
	} else {
		w(m.idx)
	}
	var o bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&o, gzip.BestCompression)
	_, _ = zw.Write(buf.Bytes())
	_ = zw.Close()
	return o.Bytes()
}

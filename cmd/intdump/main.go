// intdump <Data.p4k> <ship id>: every interior piece with its container, kind (brush/entity), world position, matrix
// column lengths and world bounds (a check tool).
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"strings"

	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/live"
	"sccompanion/internal/mtl"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, _ := dcb.Open(raw)
	if os.Args[2] == "groups" { // groups <geometry path> <mtl path>: each material group's bounds
		cga, _ := a.Read(must(a.Find("Data/" + os.Args[3])))
		cgam, _ := a.Read(must(a.Find("Data/" + os.Args[3] + "m")))
		ms, err := ivo.ReadMesh(cgam)
		if err != nil {
			panic(err)
		}
		st, err := ivo.BuildStatic(cga, ms, nil)
		if err != nil {
			panic(err)
		}
		rd := func(p string) []byte {
			e, ok := a.Find("Data/" + strings.TrimPrefix(strings.ReplaceAll(p, "\\", "/"), "/"))
			if !ok {
				return nil
			}
			b, _ := a.Read(e)
			return b
		}
		l := &mtl.Loader{Read: rd, Exists: func(p string) bool { return rd(p) != nil }, Names: map[string]string{}}
		mats := l.Load(append(os.Args[4:], ivo.MtlName(cga))[0])
		fmt.Println("material file", ivo.MtlName(cga), "nodes", st.NodeNames)
		rl, rh := [3]float32{1e9, 1e9, 1e9}, [3]float32{-1e9, -1e9, -1e9}
		for _, p := range ms.Pos {
			for k := 0; k < 3; k++ {
				rl[k], rh[k] = min(rl[k], float32(p[k])), max(rh[k], float32(p[k]))
			}
		}
		off, nn, names, _ := ivo.NodeTable(cga)
		fmt.Printf("mesh box %v %v | raw pos %v %v | fitted %v %v | node table off %d n %d %q\n", ms.BMin, ms.BMax, rl, rh, st.BMin, st.BMax, off, nn, names)
		if os.Getenv("NODEDUMP") != "" && nn > 0 {
			for k := 0; k < nn; k++ {
				fmt.Printf("  node %d mat %.3f bbox %.3f parent %d\n", k, f32s(cga, off+64+k*208, 12), f32s(cga, off+64+k*208+120, 6), ivo.U16(cga, off+64+k*208+116))
			}
		}
		for _, g := range st.Groups {
			lo, hi := [3]float32{1e9, 1e9, 1e9}, [3]float32{-1e9, -1e9, -1e9}
			for _, i := range st.Idx[g[0] : g[0]+g[1]] {
				for k := 0; k < 3; k++ {
					lo[k], hi[k] = min(lo[k], st.Pos[i][k]), max(hi[k], st.Pos[i][k])
				}
			}
			name, sh := "?", "?"
			if g[2] < len(mats) {
				name, _ = mats[g[2]]["name"].(string)
				sh, _ = mats[g[2]]["shader"].(string)
			}
			fmt.Printf("  mat %3d %-36s %-14s tris %6d  %7.2f %7.2f %7.2f .. %7.2f %7.2f %7.2f\n", g[2], name, sh, g[1]/3, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2])
		}
		return
	}
	src := live.New(a, db)
	src.NoKeep = true
	f, err := src.Interior(os.Args[2])
	if err != nil {
		panic(err)
	}
	zr, _ := gzip.NewReader(bytes.NewReader(f.Doc))
	b, _ := io.ReadAll(zr)
	var d struct{ Interior []map[string]any }
	_ = json.Unmarshal(b, &d)
	for _, p := range d.Interior {
		pl, _ := p["place"].([]any)
		m := make([]float64, 16)
		for i := range m {
			m[i], _ = pl[i].(float64)
		}
		n := func(c int) float64 { return math.Sqrt(m[c*4]*m[c*4] + m[c*4+1]*m[c*4+1] + m[c*4+2]*m[c*4+2]) }
		lo, hi := [3]float64{1e9, 1e9, 1e9}, [3]float64{-1e9, -1e9, -1e9}
		if bb, ok := p["bb"].([]any); ok && len(bb) == 6 {
			for k := 0; k < 8; k++ {
				v := [3]float64{}
				for a := 0; a < 3; a++ {
					v[a], _ = bb[a+3*((k>>a)&1)].(float64)
				}
				for r := 0; r < 3; r++ {
					w := m[r]*v[0] + m[4+r]*v[1] + m[8+r]*v[2] + m[12+r]
					lo[r], hi[r] = min(lo[r], w), max(hi[r], w)
				}
			}
		}
		fmt.Printf("%-40s %-46s t %7.2f %7.2f %7.2f s %.3f %.3f %.3f bb %7.2f %7.2f %7.2f .. %7.2f %7.2f %7.2f\n", p["src"], p["id"], m[12], m[13], m[14], n(0), n(1), n(2), lo[0], lo[1], lo[2], hi[0], hi[1], hi[2])
	}
}

func must(e *p4k.Entry, ok bool) *p4k.Entry {
	if !ok {
		panic("not in Data.p4k")
	}
	return e
}

func f32s(b []byte, o, n int) []float32 {
	out := make([]float32, n)
	for i := range out {
		out[i] = float32(ivo.F32(b, o+4*i))
	}
	return out
}

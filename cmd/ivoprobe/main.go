// ivoprobe: how ivo decodes one .cgf/.cgfm pair from Data.p4k (testing tool, read-only).
package main

import (
	"fmt"
	"os"

	"sccompanion/internal/ivo"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	rd := func(n string) []byte {
		e, ok := a.Find(n)
		if !ok {
			panic("missing " + n)
		}
		b, err := a.Read(e)
		if err != nil {
			panic(err)
		}
		return b
	}
	cga, cgam := rd(os.Args[2]), rd(os.Args[2]+"m")
	m, err := ivo.ReadMesh(cgam)
	if err != nil {
		panic(err)
	}
	for _, s := range m.Subs {
		fmt.Printf("sub node %d verts %d+%d\n", s.Node, s.FirstVertex, s.NumVertices)
	}
	ivo.Debug = true
	st, err := ivo.BuildStatic(cga, m, nil)
	if err != nil {
		panic(err)
	}
	fmt.Printf("decoded %.2f..%.2f\n", st.BMin, st.BMax)
	names, _, _ := ivo.Nodes(cga)
	fmt.Println("names", len(names), names[:min(10, len(names))])
}

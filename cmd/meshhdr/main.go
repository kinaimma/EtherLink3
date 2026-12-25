// meshhdr <Data.p4k> <regexp>: the mesh chunk header's floats and vertex colour ranges of matching .skinm/.cgam (test tool)
package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"regexp"

	"sccompanion/internal/ivo"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	re := regexp.MustCompile("(?i)" + os.Args[2])
	for i := range a.Entries {
		e := &a.Entries[i]
		if !re.MatchString(e.Name) {
			continue
		}
		b, err := a.Read(e)
		if err != nil {
			continue
		}
		cs, err := ivo.Chunks(b)
		if err != nil {
			continue
		}
		for _, c := range cs {
			if c.Type != 0xB8757777 && c.Type != 0xB875B2D9 {
				continue
			}
			o := int(c.Off)
			fmt.Printf("== %s chunk %08X\n", e.Name, c.Type)
			for i := 16; i < 168; i += 4 {
				u := binary.LittleEndian.Uint32(b[o+i:])
				f := math.Float32frombits(u)
				fmt.Printf("  +%3d %08X %g\n", i, u, f)
			}
		}
		if m, err := ivo.ReadMesh(b); err == nil && len(m.Col) > 0 {
			var lo, hi [4]int
			for i := range lo {
				lo[i] = 999
			}
			for _, c := range m.Col {
				for i := 0; i < 4; i++ {
					lo[i] = min(lo[i], int(c[i]))
					hi[i] = max(hi[i], int(c[i]))
				}
			}
			fmt.Printf("  colour R %d..%d G %d..%d B %d..%d A %d..%d nv %d\n", lo[0], hi[0], lo[1], hi[1], lo[2], hi[2], lo[3], hi[3], m.NV)
		}
	}
}

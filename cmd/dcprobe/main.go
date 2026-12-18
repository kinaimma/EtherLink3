// dcprobe: print DataCore records (testing tool, read-only).
//
//	dcprobe <Data.p4k> rec <EntityClassDefinition.NAME> [depth]
//	dcprobe <Data.p4k> files <regexp>        record names whose file matches
//	dcprobe <Data.p4k> cat <path in p4k>     raw file to stdout
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"sccompanion/internal/mtl"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/dcb"
	"sccompanion/internal/ivo"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	if os.Args[2] == "cat" {
		e, ok := a.Find(os.Args[3])
		if !ok {
			panic("no file")
		}
		b, _ := a.Read(e)
		os.Stdout.Write(b)
		return
	}
	if os.Args[2] == "xml" { // xml <path> [tag]: an XML (CryXmlB or text) as an indented tree, or only the elements with that tag
		e, _ := a.Find(os.Args[3])
		b, _ := a.Read(e)
		x, err := mtl.Parse(b)
		if err != nil {
			panic(err)
		}
		var walk func(el *mtl.El, d int)
		walk = func(el *mtl.El, d int) {
			if len(os.Args) < 5 || el.Tag == os.Args[4] {
				keys := make([]string, 0, len(el.Attr))
				for k := range el.Attr {
					keys = append(keys, k)
				}
				sort.Strings(keys)
				var at []string
				for _, k := range keys {
					at = append(at, k+"="+el.Attr[k])
				}
				fmt.Printf("%s<%s %s>\n", strings.Repeat("  ", d), el.Tag, strings.Join(at, " "))
			}
			for _, c := range el.Kids {
				walk(c, d+1)
			}
		}
		walk(x, 0)
		return
	}
	if os.Args[2] == "boxes" { // boxes <cgf/cga path>: mesh box, parts and node boxes (with the .cgfm/.cgam)
		e, _ := a.Find(os.Args[3])
		b, _ := a.Read(e)
		e2, _ := a.Find(os.Args[3] + "m")
		bm, _ := a.Read(e2)
		ms, err := ivo.ReadMesh(bm)
		if err != nil {
			panic(err)
		}
		fmt.Printf("mesh nv %d ni %d box %.3f .. %.3f\n", ms.NV, ms.NI, ms.BMin, ms.BMax)
		lo, hi := [3]float32{9, 9, 9}, [3]float32{-9, -9, -9}
		for _, p := range ms.Pos {
			for a := 0; a < 3; a++ {
				lo[a], hi[a] = min(lo[a], p[a]), max(hi[a], p[a])
			}
		}
		fmt.Printf("decoded positions %.3f .. %.3f\n", lo, hi)
		for _, s := range ms.Subs {
			fmt.Printf("sub node %d mat %d verts %d+%d\n", s.Node, s.Mat, s.FirstVertex, s.NumVertices)
		}
		bx, err := ivo.NodeBoxes(b)
		fmt.Println("node boxes", bx, err)
		return
	}
	if os.Args[2] == "nodes" { // nodes <cga path> [regexp]: node names and matrices
		e, ok := a.Find(os.Args[3])
		if !ok {
			panic("no file")
		}
		b, _ := a.Read(e)
		names, mats, err := ivo.Nodes(b)
		if err != nil {
			panic(err)
		}
		re := regexp.MustCompile("(?i)" + append(os.Args[4:], "")[0])
		for i, n := range names {
			if re.MatchString(n) {
				fmt.Printf("%4d %-50s %.3f\n", i, n, mats[i])
			}
		}
		return
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, err := dcb.Open(raw)
	if err != nil {
		panic(err)
	}
	switch os.Args[2] {
	case "rec":
		d := 4
		if len(os.Args) > 4 {
			d, _ = strconv.Atoi(os.Args[4])
		}
		i, ok := db.ByName[os.Args[3]]
		if !ok {
			panic("no record")
		}
		j, _ := json.MarshalIndent(db.Record(i, d), "", " ")
		fmt.Println(db.RecordFile(i))
		os.Stdout.Write(j)
	case "files":
		re := regexp.MustCompile("(?i)" + os.Args[3])
		for i := range db.Records {
			if f := db.RecordFile(i); re.MatchString(f) {
				fmt.Println(db.SName[db.Records[i].Struct], db.RecordName(i), f)
			}
		}
	}
}

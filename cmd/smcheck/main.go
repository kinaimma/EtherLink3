// smcheck <Data.p4k> [system]: the Star Map document's summary from the game files (test tool)
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, err := dcb.Open(raw)
	if err != nil {
		panic(err)
	}
	src := live.New(a, db)
	if len(os.Args) > 3 && os.Args[2] == "tex" { // smcheck <p4k> tex <code>: the globe texture as <code>.png
		b, err := src.PlanetTexture(os.Args[3])
		if err != nil {
			panic(err)
		}
		os.WriteFile(os.Args[3]+".png", b, 0o644)
		return
	}
	if len(os.Args) > 3 && os.Args[2] == "fps" { // smcheck <p4k> fps <class>...: item/fps.<class>.json.gz and its meshes under ./out
		for _, c := range os.Args[3:] {
			f, err := src.Fps(c, "gear")
			if err != nil {
				fmt.Println(c, err)
				continue
			}
			os.MkdirAll("out/item", 0o755)
			os.MkdirAll("out/mesh", 0o755)
			os.WriteFile("out/item/fps."+c+".json.gz", f.Doc, 0o644)
			for _, k := range f.Meshes {
				if b, ok := src.Mesh(k); ok {
					os.WriteFile("out/mesh/"+k+".m3d.gz", b, 0o644)
				}
			}
			fmt.Println(c, len(f.Meshes), "meshes")
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "sel" { // smcheck <p4k> sel: the FPS selection's "gear" items
		for c, v := range src.SelRule("fps") {
			if v[0] == "gear" {
				fmt.Println(c, v[1])
			}
		}
		return
	}
	sm := src.StarMap()
	for k, v := range sm {
		m := v.(map[string]any)
		ps, _ := m["places"].([]map[string]any)
		ss, _ := m["sites"].([]map[string]any)
		n := 0
		for _, p := range ps {
			if p["type"] == "Settlement" {
				n++
			}
		}
		fmt.Printf("%s: places %d (settlements %d) sites %d\n", k, len(ps), n, len(ss))
	}
	if len(os.Args) > 2 {
		b, _ := json.Marshal(sm[os.Args[2]])
		os.WriteFile("smcheck.json", b, 0o644)
	}
}

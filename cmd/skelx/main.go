// skelx <Data.p4k> -names class ...: the gear names set. skelx <Data.p4k> <out dir> id ...: builds outfit pieces (bodies, skeleton parts) live and writes item/<id>.json.gz and
// mesh/<mesh>.m3d.gz, as the app's game cache holds them (testing tool, read-only on the game files).
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"sccompanion/internal/anim"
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
	db, _ := dcb.Open(raw)
	src := live.New(a, db)
	out := os.Args[2]
	if out == "-dba" { // list a character animation database's clips: name, bones, last frame
		for _, f := range os.Args[3:] {
			e, ok := a.Find(f)
			if !ok {
				fmt.Println("no", f)
				continue
			}
			b, _ := a.Read(e)
			A, err := anim.ReadDBA(b, f)
			if err != nil {
				fmt.Println(f, err)
				continue
			}
			ks := make([]string, 0, len(A))
			for k := range A {
				ks = append(ks, k)
			}
			sort.Strings(ks)
			fmt.Println("==", f, len(ks), "clips")
			for _, k := range ks {
				end := 0.0
				for _, t := range A[k] {
					if n := len(t.RT); n > 0 && t.RT[n-1] > end {
						end = t.RT[n-1]
					}
				}
				fmt.Printf("  %s  bones %d  end %.0f\n", k, len(A[k]), end)
			}
		}
		return
	}
	if out == "-fps" { // export FPS weapon / tool models: -fps <out dir> class ...
		dir := os.Args[3]
		os.MkdirAll(filepath.Join(dir, "item"), 0o755)
		os.MkdirAll(filepath.Join(dir, "mesh"), 0o755)
		for _, c := range os.Args[4:] {
			f, err := src.Fps(c, "gun")
			if err != nil {
				fmt.Println("FAIL", c, err)
				continue
			}
			os.WriteFile(filepath.Join(dir, "item", "fps."+c+".json.gz"), f.Doc, 0o644)
			for _, m := range f.Meshes {
				if b, ok := src.Mesh(m); ok {
					os.WriteFile(filepath.Join(dir, "mesh", m+".m3d.gz"), b, 0o644)
				}
			}
			fmt.Println("ok", c, len(f.Meshes), "meshes")
		}
		return
	}
	if out == "-names" { // print the gear names set: count and the asked classes
		it := src.GearNames()["items"].(map[string]any)
		fmt.Println("gearnames:", len(it))
		for _, c := range os.Args[3:] {
			fmt.Println(c, it[c])
		}
		return
	}
	os.MkdirAll(filepath.Join(out, "item"), 0o755)
	os.MkdirAll(filepath.Join(out, "mesh"), 0o755)
	for _, id := range os.Args[3:] {
		f, err := src.Outfit(id)
		if err != nil {
			fmt.Println("FAIL", id, err)
			continue
		}
		os.WriteFile(filepath.Join(out, "item", id+".json.gz"), f.Doc, 0o644)
		for _, m := range f.Meshes {
			if b, ok := src.Mesh(m); ok {
				os.WriteFile(filepath.Join(out, "mesh", m+".m3d.gz"), b, 0o644)
			}
		}
		fmt.Println("ok", id, f.Meshes, len(f.Textures), "textures")
	}
}

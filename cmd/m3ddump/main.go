// m3ddump (testing): writes what the viewer fetches for ships (and their interiors) into a folder laid out like
// /api/m3d (item/, mesh/, tex/, means.json.gz), so a ship can be drawn by the app's own viewer away from the app.
//
//	m3ddump <Data.p4k> <out dir> [-notex] [-noint] <ship id>...
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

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
	if f := os.Getenv("LCSPEC"); f != "" { // gamedata/live/openings.json (the reviewed door specials)
		var o struct{ Specials []live.Special }
		if b, err := os.ReadFile(f); err == nil {
			_ = json.Unmarshal(b, &o)
		}
		src.Specials = o.Specials
	}
	out := os.Args[2]
	notex, noint := false, false
	var ids []string
	for _, x := range os.Args[3:] {
		switch x {
		case "-notex":
			notex = true
		case "-noint":
			noint = true
		default:
			ids = append(ids, x)
		}
	}
	w := func(rel string, b []byte) {
		p := filepath.Join(out, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, b, 0o644)
	}
	for _, id := range ids {
		f, err := src.Files(id)
		if err != nil {
			fmt.Println(id, err)
			continue
		}
		w("item/ship."+id+".json.gz", f.Doc)
		meshes := append([]string{}, f.Meshes...)
		texs := append([]string{}, f.Textures...)
		if fp, err := src.Paints(id); err == nil && fp != nil {
			w("item/paints."+id+".json.gz", fp.Doc)
			meshes = append(meshes, fp.Meshes...)
			texs = append(texs, fp.Textures...)
		}
		if !noint {
			if fi, err := src.Interior(id); err == nil {
				w("item/interior."+id+".json.gz", fi.Doc)
				meshes = append(meshes, fi.Meshes...)
				texs = append(texs, fi.Textures...)
			} else {
				fmt.Println(id, "interior:", err)
			}
		}
		for _, k := range meshes {
			if b, ok := src.Mesh(k); ok {
				w("mesh/"+k+".m3d.gz", b)
			}
		}
		nt := 0
		if !notex {
			for _, k := range texs {
				n := strings.TrimSuffix(k, ".png") + ".webp"
				if b, err := src.Texture(n); err == nil {
					w("tex/"+n, b)
					nt++
				}
			}
		}
		fmt.Println(id, "meshes", len(meshes), "textures", nt)
		src.Release(id)
		src.Release("interior." + id)
	}
	w("means.json.gz", src.MeansJSON())
}

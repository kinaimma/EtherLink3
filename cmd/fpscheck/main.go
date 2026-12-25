// fpscheck <Data.p4k> <shipped m3d dir> <fpssel.json> [class ...]: builds FPS items live and compares them with 2.4.1's
// shipped item/fps.*.json.gz (parts, meshes, placement, materials, palettes, ports, defaults, names). Read-only.
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func gunzip(b []byte) []byte {
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil
	}
	o, _ := io.ReadAll(r)
	return o
}

func names(ms any) string {
	l, _ := ms.([]any)
	var o []string
	for _, x := range l {
		if mm, ok := x.(map[string]any); ok {
			o = append(o, fmt.Sprint(mm["name"]))
		}
	}
	return strings.Join(o, ",")
}
func palName(p any) string {
	if mm, ok := p.(map[string]any); ok {
		return fmt.Sprint(mm["name"])
	}
	return "-"
}
func mdiff(a, b any) float64 {
	x, _ := a.([]any)
	y, _ := b.([]any)
	if len(x) != len(y) {
		return 99
	}
	d := 0.0
	for i := range x {
		d = math.Max(d, math.Abs(x[i].(float64)-y[i].(float64)))
	}
	return d
}

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, _ := dcb.Open(raw)
	src := live.New(a, db)
	if os.Getenv("FPSDBG") != "" {
		live.FpsDebug = func(cls, geo string, bones []string, atts int) {
			sort.Strings(bones)
			fmt.Printf("  %s: %s, %d attachments, bones %v\n", cls, geo, atts, bones)
		}
	}
	var sel map[string][3]string
	sb, _ := os.ReadFile(os.Args[3])
	json.Unmarshal(sb, &sel)
	if len(os.Args) > 4 && os.Args[4] == "index" { // compare item/fps.json.gz
		var P, L map[string][]any
		pb, _ := os.ReadFile(filepath.Join(os.Args[2], "item", "fps.json.gz"))
		json.Unmarshal(gunzip(pb), &P)
		json.Unmarshal(gunzip(src.FpsIndex(sel)), &L)
		same, diff, miss := 0, 0, 0
		for k, v := range P {
			w, ok := L[k]
			switch {
			case !ok:
				miss++
				if miss <= 8 {
					rn := "?"
					if i, ok := db.ByGUID[k]; ok {
						rn = db.RecordName(i)
					}
					fmt.Println("  missing", k, v, "record:", rn)
				}
			case strings.TrimSpace(fmt.Sprint(v)) == strings.TrimSpace(fmt.Sprint(w)):
				same++
			default:
				diff++
				if diff <= 8 {
					fmt.Println("  differs", k, v, "->", w)
				}
			}
		}
		fmt.Printf("index: pack %d live %d, same %d, differs %d, missing %d\n", len(P), len(L), same, diff, miss)
		return
	}
	ids := os.Args[4:]
	if len(ids) == 0 {
		for k := range sel {
			ids = append(ids, k)
		}
		sort.Strings(ids)
	}
	cnt := map[string]int{}
	ex := map[string][]string{}
	note := func(cat, s string) {
		cnt[cat]++
		if len(ex[cat]) < 12 {
			ex[cat] = append(ex[cat], s)
		}
	}
	verbose := len(os.Args[4:]) > 0
	for _, id := range ids {
		pb, err := os.ReadFile(filepath.Join(os.Args[2], "item", "fps."+id+".json.gz"))
		if err != nil {
			note("not shipped", id)
			if verbose { // build it anyway and show what came out
				f, err := src.Fps(id, sel[id][0])
				if err != nil {
					fmt.Println("BUILD FAILED", id, err)
					continue
				}
				var L map[string]any
				json.Unmarshal(gunzip(f.Doc), &L)
				lp, _ := L["parts"].([]any)
				fmt.Printf("BUILT %s name=%v parts=%d meshes=%d textures=%d\n", id, L["name"], len(lp), len(f.Meshes), len(f.Textures))
				for i, x := range lp {
					m := x.(map[string]any)
					fmt.Printf("  #%d %v nv=%v ni=%v mats=%s\n", i, m["mesh"], m["nv"], m["ni"], names(m["materials"]))
				}
			}
			continue
		}
		var P, L map[string]any
		json.Unmarshal(gunzip(pb), &P)
		f, err := src.Fps(id, sel[id][0])
		if err != nil {
			note("build failed", id+": "+err.Error())
			continue
		}
		json.Unmarshal(gunzip(f.Doc), &L)
		ok := true
		for _, k := range []string{"kind", "sub", "size", "name"} {
			if strings.TrimSpace(fmt.Sprint(P[k])) != strings.TrimSpace(fmt.Sprint(L[k])) {
				note("field "+k, fmt.Sprintf("%s: pack %v live %v", id, P[k], L[k]))
				ok = false
			}
		}
		pp, _ := P["parts"].([]any)
		lp, _ := L["parts"].([]any)
		if len(pp) != len(lp) {
			note("part count", fmt.Sprintf("%s: pack %d live %d", id, len(pp), len(lp)))
			ok = false
		}
		for i := 0; i < len(pp) && i < len(lp); i++ {
			x, y := pp[i].(map[string]any), lp[i].(map[string]any)
			if x["mesh"] != y["mesh"] {
				cnt["(mesh key differs)"]++ // ids only: 2.x hashed the path another way
			}
			if fmt.Sprint(x["nv"], x["ni"]) != fmt.Sprint(y["nv"], y["ni"]) {
				note("mesh size", fmt.Sprintf("%s #%d %v: pack %v/%v live %v/%v", id, i, x["mesh"], x["nv"], x["ni"], y["nv"], y["ni"]))
				ok = false
			} else if fmt.Sprint(x["groups"]) != fmt.Sprint(y["groups"]) {
				note("groups", fmt.Sprintf("%s #%d %v", id, i, x["mesh"]))
				ok = false
			}
			if d := mdiff(x["place"], y["place"]); d > 2e-4 {
				note("place", fmt.Sprintf("%s #%d %v: diff %.4f pack %v live %v", id, i, x["mesh"], d, x["place"], y["place"]))
				ok = false
			}
			if names(x["materials"]) != names(y["materials"]) {
				note("materials", fmt.Sprintf("%s #%d %v: pack [%s] live [%s]", id, i, x["mesh"], names(x["materials"]), names(y["materials"])))
				ok = false
			}
			if palName(x["palette"]) != palName(y["palette"]) {
				note("palette", fmt.Sprintf("%s #%d: pack %s live %s", id, i, palName(x["palette"]), palName(y["palette"])))
				ok = false
			}
		}
		po, _ := P["ports"].(map[string]any)
		lo, _ := L["ports"].(map[string]any)
		for k, v := range po {
			w, have := lo[k]
			if !have {
				note("port missing", id+" "+k)
				ok = false
				continue
			}
			x, y := v.(map[string]any), w.(map[string]any)
			if fmt.Sprint(x["min"], x["max"], x["sub"]) != fmt.Sprint(y["min"], y["max"], y["sub"]) {
				note("port def", fmt.Sprintf("%s %s: pack %v %v %v live %v %v %v", id, k, x["min"], x["max"], x["sub"], y["min"], y["max"], y["sub"]))
				ok = false
			}
			if d := mdiff(x["m"], y["m"]); d > 2e-4 {
				note("port m", fmt.Sprintf("%s %s: diff %.4f", id, k, d))
				ok = false
			}
		}
		for k := range lo {
			if _, have := po[k]; !have {
				note("port extra", id+" "+k)
			}
		}
		if pa, la := P["anim"], L["anim"]; pa != nil || la != nil {
			x, _ := pa.(map[string]any)
			y, _ := la.(map[string]any)
			sum := func(z map[string]any) string {
				if z == nil {
					return "none"
				}
				bl, _ := z["bones"].([]any)
				var pk []string
				for k := range z["ports"].(map[string]any) {
					pk = append(pk, k)
				}
				sort.Strings(pk)
				return fmt.Sprintf("%v frames %v bones %d ports %v", z["name"], z["frames"], len(bl), pk)
			}
			if sum(x) != sum(y) {
				note("anim", fmt.Sprintf("%s: pack %s / live %s", id, sum(x), sum(y)))
				ok = false
			}
		}
		if fmt.Sprint(P["defaults"]) != fmt.Sprint(L["defaults"]) {
			note("defaults", fmt.Sprintf("%s: pack %v live %v", id, P["defaults"], L["defaults"]))
			ok = false
		}
		if ok {
			cnt["identical"]++
		}
		if verbose {
			fmt.Println(id, "ok:", ok)
		}
	}
	var ks []string
	for k := range cnt {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	fmt.Printf("%d items\n", len(ids))
	for _, k := range ks {
		fmt.Printf("%-14s %d\n", k, cnt[k])
		for _, s := range ex[k] {
			fmt.Println("    ", s)
		}
	}
}

// livecheck: compare live-built ship documents with the shipped pack (testing tool, read-only).
//
//	livecheck <Data.p4k> <pack dir (m3d-ships)> <poses dir> SHIP...
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func gunzip(b []byte) []byte {
	z, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return b
	}
	o, _ := io.ReadAll(z)
	return o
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
	src.NoOpen = os.Getenv("LCNOOPEN") != ""
	if f := os.Getenv("LCSPEC"); f != "" { // gamedata/live/openings.json
		var o struct{ Specials []live.Special }
		b, _ := os.ReadFile(f)
		json.Unmarshal(b, &o)
		src.Specials = o.Specials
	}
	// shipped poses for comparison
	ship := map[string]map[string][]float64{}
	fs, _ := filepath.Glob(filepath.Join(os.Args[3], "*.json"))
	for _, f := range fs {
		b, _ := os.ReadFile(f)
		var x map[string][]float64
		json.Unmarshal(b, &x)
		ship[strings.TrimSuffix(filepath.Base(f), ".json")] = x
	}
	if re := os.Getenv("LCPALSWEEP"); re != "" { // palettes: every record whose file matches, old rule vs new
		for _, l := range src.PaletteSweep(regexp.MustCompile("(?i)" + re)) {
			fmt.Println(l)
		}
		return
	}
	ids := os.Args[4:]
	if len(ids) == 1 && ids[0] == "ALL" { // every ship and vehicle: the curated list plus the ones the game adds
		var cur []map[string]string
		if b, err := os.ReadFile(filepath.Join(os.Args[2], "item", "ships.json.gz")); err == nil {
			json.Unmarshal(gunzip(b), &cur)
		}
		var all []map[string]string
		json.Unmarshal(gunzip(src.ShipList(cur)), &all)
		ids = nil
		for _, x := range all {
			ids = append(ids, x["id"])
		}
		if f := os.Getenv("LCFROM"); f != "" { // resume after this id
			for i, x := range ids {
				if x == f {
					ids = ids[i+1:]
					break
				}
			}
		}
	}
	for _, id := range ids {
		if pre, cl, ok := strings.Cut(id, ":"); ok && (pre == "wpn" || pre == "cmp") {
			b, _ := os.ReadFile(filepath.Join(os.Args[2], "item", pre+"."+cl+".json.gz"))
			var P, L map[string]any
			json.Unmarshal(gunzip(b), &P)
			kind := fmt.Sprint(P["kind"])
			f, err := src.Library(pre, cl, kind, fmt.Sprint(P["guid"]))
			if err != nil {
				fmt.Println(cl, err)
				continue
			}
			json.Unmarshal(gunzip(f.Doc), &L)
			pp, lp := P["parts"].([]any), L["parts"].([]any)
			if os.Getenv("LCV") != "" { // verbose: both documents' parts
				for _, x := range pp {
					q := x.(map[string]any)
					fmt.Printf("  2.4  %v nv=%v ni=%v groups=%v mats=%d\n", q["mesh"], q["nv"], q["ni"], q["groups"], len(q["materials"].([]any)))
				}
				for _, x := range lp {
					q := x.(map[string]any)
					ms, _ := q["materials"].([]any)
					fmt.Printf("  live %v nv=%v ni=%v groups=%v mats=%d\n", q["mesh"], q["nv"], q["ni"], q["groups"], len(ms))
				}
				fmt.Println("  meshes", f.Meshes)
				for _, k := range f.Meshes { // live vs 2.4 mesh bytes (both gzip'd .m3d)
					lb, ok := src.Mesh(k)
					pb, _ := os.ReadFile(filepath.Join(os.Args[2], "mesh", k+".m3d.gz"))
					lr, pr := gunzip(lb), gunzip(pb)
					same := string(lr) == string(pr)
					fmt.Printf("  mesh %s live ok=%v %d bytes, 2.4 %d bytes, same=%v\n", k, ok, len(lr), len(pr), same)
					box := func(r []byte) string {
						if len(r) < 36 {
							return "-"
						}
						f := func(o int) float32 { return math.Float32frombits(binary.LittleEndian.Uint32(r[o:])) }
						return fmt.Sprintf("lo %.3f %.3f %.3f hi %.3f %.3f %.3f", f(12), f(16), f(20), f(24), f(28), f(32))
					}
					fmt.Printf("    live %s\n    2.4  %s\n", box(lr), box(pr))
					if !same && len(lr) > 0 {
						os.WriteFile("/tmp/live_"+k+".m3d", lr, 0o644)
						os.WriteFile("/tmp/pack_"+k+".m3d", pr, 0o644)
					}
				}
			}
			md := 0.0
			same := len(pp) == len(lp)
			for i := range pp {
				if i >= len(lp) {
					break
				}
				a, b := pp[i].(map[string]any), lp[i].(map[string]any)
				same = same && a["mesh"] == b["mesh"] && a["path"] == b["path"]
				for j, v := range a["place"].([]any) {
					md = math.Max(md, math.Abs(v.(float64)-b["place"].([]any)[j].(float64)))
				}
			}
			attOK := true
			pat, _ := P["attach"].([]any)
			lat, _ := L["attach"].([]any)
			if len(pat) != len(lat) {
				attOK = false
			}
			for i := range pat {
				if i >= len(lat) {
					break
				}
				a, b := pat[i].(map[string]any), lat[i].(map[string]any)
				if a["port"] != b["port"] {
					attOK = false
					fmt.Println("   port order", a["port"], b["port"])
				}
				for j, v := range a["m"].([]any) {
					if math.Abs(v.(float64)-b["m"].([]any)[j].(float64)) > 2e-5 {
						attOK = false
					}
				}
			}
			pa, la := []byte(fmt.Sprint(attOK)), []byte("true")
			fmt.Printf("%s %s: parts %d/%d same ids %v place diff %.5f attach same %v\n", pre, cl, len(pp), len(lp), same, md, string(pa) == string(la))
			if !same {
				for i := range pp {
					fmt.Println("   pack", pp[i].(map[string]any)["mesh"], pp[i].(map[string]any)["path"])
				}
				for i := range lp {
					fmt.Println("   live", lp[i].(map[string]any)["mesh"], lp[i].(map[string]any)["path"])
				}
			}
			continue
		}
		if strings.HasPrefix(id, "cargo:") {
			ships := strings.Split(strings.TrimPrefix(id, "cargo:"), ",")
			var L, P map[string]any
			json.Unmarshal(gunzip(src.Cargo(ships)), &L)
			pb, _ := os.ReadFile(filepath.Join(os.Args[2], "item", "cargo.json.gz"))
			json.Unmarshal(gunzip(pb), &P)
			ls, ps := L["ships"].(map[string]any), P["ships"].(map[string]any)
			for _, S := range ships {
				a, _ := ps[S].([]any)
				b, _ := ls[S].([]any)
				md, same := 0.0, len(a) == len(b)
				for i := range a {
					if i >= len(b) {
						break
					}
					x, y := a[i].(map[string]any), b[i].(map[string]any)
					same = same && x["port"] == y["port"] && fmt.Sprint(x["cells"], x["max"], x["min"]) == fmt.Sprint(y["cells"], y["max"], y["min"])
					for j, v := range x["m"].([]any) {
						md = math.Max(md, math.Abs(v.(float64)-y["m"].([]any)[j].(float64)))
					}
				}
				fmt.Printf("cargo %s: grids %d/%d same %v max m diff %.4f\n", S, len(a), len(b), same, md)
			}
			continue
		}
		if strings.HasPrefix(id, "hull:") {
			id = strings.TrimPrefix(id, "hull:")
			f, err := src.Hull(id)
			if err != nil {
				fmt.Println(id, err)
				continue
			}
			var L, P map[string]any
			json.Unmarshal(gunzip(f.Doc), &L)
			pb, _ := os.ReadFile(filepath.Join(os.Args[2], "item", "hull."+id+".json.gz"))
			json.Unmarshal(gunzip(pb), &P)
			for _, k := range []string{"parts", "g", "ga", "armor", "comps"} {
				a, _ := json.Marshal(P[k])
				b, _ := json.Marshal(L[k])
				fmt.Printf("%s hull %s same %v (%d / %d bytes)\n", id, k, string(a) == string(b), len(a), len(b))
				if string(a) != string(b) && len(a) < 600 {
					fmt.Println("   pack", string(a))
					fmt.Println("   live", string(b))
				}
			}
			continue
		}
		if strings.HasPrefix(id, "paints:") {
			id = strings.TrimPrefix(id, "paints:")
			f, err := src.Paints(id)
			if err != nil {
				fmt.Println(id, err)
				continue
			}
			var L, P []map[string]any
			json.Unmarshal(gunzip(f.Doc), &L)
			pb, _ := os.ReadFile(filepath.Join(os.Args[2], "item", "paints."+id+".json.gz"))
			json.Unmarshal(gunzip(pb), &P)
			names := func(x []map[string]any) (o []string) {
				for _, e := range x {
					o = append(o, fmt.Sprint(e["name"], e["materials"] != nil))
				}
				return
			}
			fmt.Printf("%s paints: pack %d live %d; textures %d\n  pack %v\n  live %v\n", id, len(P), len(L), len(f.Textures), names(P), names(L))
			same := 0
			for i := range P {
				if i < len(L) {
					a, _ := json.Marshal(P[i]["palette"])
					b, _ := json.Marshal(L[i]["palette"])
					if string(a) == string(b) {
						same++
					}
				}
			}
			fmt.Println("  same palette json:", same)
			continue
		}
		lp := src.PoseFor(id)
		if sp, ok := ship[id]; ok {
			md, miss := 0.0, 0
			for k, v := range sp {
				var n int
				fmt.Sscan(k, &n)
				l, ok := lp[n]
				if !ok {
					miss++
					continue
				}
				for i := range v {
					md = math.Max(md, math.Abs(v[i]-l[i]))
				}
			}
			fmt.Printf("%s pose: shipped %d nodes, live %d, missing %d, max diff %.5f\n", id, len(sp), len(lp), miss, md)
		}
		if os.Getenv("LCV") != "" {
			n, c, db := src.GearInfo(id)
			fmt.Println("  deploy names", n, "hull clip", c, "in", db)
		}
		if os.Getenv("LCA") != "" { // every animation the ship's hull and fitted items can play (doors and lifts), as JSON lines
			for _, c := range src.AnimInventory(id, src.PlacedItems(id)) {
				j, _ := json.Marshal(map[string]any{"ship": id, "model": c.Model, "port": c.Port, "clip": c.Clip, "moves": c.Moves})
				fmt.Println(string(j))
			}
			fmt.Println(`{"done":"` + id + `"}`)
			continue
		}
		if os.Getenv("LCADB") != "" { // the landing gear's clips and the animation database they come from
			n, c, db := src.GearInfo(id)
			fmt.Println(id, "db", db, "clip", c, "names", n)
			continue
		}
		if os.Getenv("LCAUDIT") != "" { // what to look at: gear/door start poses, riding parts, re-fitted meshes, far pieces
			fmt.Println(src.Audit(id, os.Getenv("LCAUDIT") == "int"))
			continue
		}
		if os.Getenv("LCGS") != "" { // landing gear with and without the VTOL joints
			fmt.Println(src.GearSummary(id))
			continue
		}
		if os.Getenv("LCO") != "" { // what Open all and the specials play
			fmt.Println("==", id)
			for _, l := range src.OpeningsInfo(id) {
				fmt.Println(l)
			}
			src.Release(id)
			continue
		}
		if os.Getenv("LCD") != "" { // the fitted items the game's door controller drives, as JSON lines
			for _, r := range src.DoorItems(id) {
				r["ship"] = id
				j, _ := json.Marshal(r)
				fmt.Println(string(j))
			}
			continue
		}
		if os.Getenv("LCP") != "" { // the hull's palette only
			fmt.Println(id, src.PaletteName(id))
			continue
		}
		if os.Getenv("LCS") != "" { // the vehicle XML's sub-parts only, for every ship given
			for _, l := range src.SubPartsInfo(id) {
				fmt.Println(id, l)
			}
			continue
		}
		if os.Getenv("LCG") != "" { // the hull clip only, for every ship given
			_, c, db := src.GearInfo(id)
			fmt.Println(id, c, db)
			continue
		}
		live.SubDebug(os.Getenv("LCDUMP") != "")
		d, err := src.Ship(id)
		if err != nil {
			fmt.Println(id, err)
			continue
		}
		if os.Getenv("LCDUMP") != "" {
			os.WriteFile("/tmp/live_ship_"+id+".json", gunzip(d), 0o644)
			var D map[string]any
			json.Unmarshal(gunzip(d), &D)
			ps, _ := D["parts"].([]any)
			for _, x := range ps { // sub-parts: where their mesh's centre lands on the ship
				q := x.(map[string]any)
				k, _ := q["mesh"].(string)
				if !strings.HasPrefix(k, "sub_") && os.Getenv("LCALL") == "" {
					continue
				}
				r := gunzip(func() []byte { b, _ := src.Mesh(k); return b }())
				if len(r) < 36 {
					continue
				}
				f := func(o int) float64 { return float64(math.Float32frombits(binary.LittleEndian.Uint32(r[o:]))) }
				c := [3]float64{(f(12) + f(24)) / 2, (f(16) + f(28)) / 2, (f(20) + f(32)) / 2}
				pl := q["place"].([]any)
				P := func(i int) float64 { return pl[i].(float64) }
				w := [3]float64{}
				for r := 0; r < 3; r++ {
					w[r] = P(r)*c[0] + P(4+r)*c[1] + P(8+r)*c[2] + P(12+r)
				}
				fmt.Printf("  sub %-26s %-44s centre %.2f %.2f %.2f size %.2f %.2f %.2f\n", q["port"], k, w[0], w[1], w[2], f(24)-f(12), f(28)-f(16), f(32)-f(20))
			}
		}
		var L, P map[string]any
		json.Unmarshal(gunzip(d), &L)
		pb, err := os.ReadFile(filepath.Join(os.Args[2], "item", "ship."+id+".json.gz"))
		if err != nil {
			fmt.Println(id, "not in pack")
			continue
		}
		json.Unmarshal(gunzip(pb), &P)
		ls, ps := L["ship"].(map[string]any), P["ship"].(map[string]any)
		cmpNodes := func(what string, a, b map[string]any) {
			md, miss := 0.0, 0
			for k, v := range b {
				w, ok := a[k]
				if !ok {
					miss++
					continue
				}
				x, y := v.([]any), w.([]any)
				for i := range x {
					if i < len(y) {
						md = math.Max(md, math.Abs(x[i].(float64)-y[i].(float64)))
					}
				}
			}
			fmt.Printf("  %s: pack %d live %d missing %d max diff %.4f\n", what, len(b), len(a), miss, md)
		}
		if pa, ok := ps["anim"].(map[string]any); ok {
			la, _ := ls["anim"].(map[string]any)
			if la == nil {
				fmt.Println("  anim: missing live")
			} else {
				cmpNodes("anim "+fmt.Sprint(la["name"], la["labels"]), la["nodes"].(map[string]any), pa["nodes"].(map[string]any))
			}
		}
		if pg, ok := ps["gear"].(map[string]any); ok {
			lg, _ := ls["gear"].(map[string]any)
			if lg == nil {
				fmt.Println("  gear: missing live")
			} else {
				cmpNodes("gear doors", lg["nodes"].(map[string]any), pg["nodes"].(map[string]any))
			}
		}
		for _, key := range []string{"hardpoints", "access"} {
			pa, _ := ps[key].([]any)
			la, _ := ls[key].([]any)
			pm := map[string][]any{}
			for _, h := range pa {
				x := h.(map[string]any)
				pm[fmt.Sprint(x["name"])] = x["pos"].([]any)
			}
			md, miss, extra := 0.0, 0, 0
			lm := map[string]bool{}
			for _, h := range la {
				x := h.(map[string]any)
				n := fmt.Sprint(x["name"])
				lm[n] = true
				pp, ok := pm[n]
				if !ok {
					extra++
					continue
				}
				for i, v := range x["pos"].([]any) {
					md = math.Max(md, math.Abs(v.(float64)-pp[i].(float64)))
				}
			}
			for n := range pm {
				if !lm[n] {
					miss++
					if miss < 4 {
						fmt.Println("    missing", key, n)
					}
				}
			}
			fmt.Printf("  %s: pack %d live %d missing %d extra %d max pos diff %.4f\n", key, len(pa), len(la), miss, extra, md)
		}
		psk, _ := ps["skin"].(map[string]any)
		lsk, _ := ls["skin"].(map[string]any)
		for k, v := range psk {
			lv, ok := lsk[k].(map[string]any)
			if !ok {
				fmt.Println("  skin", k, "missing live")
				continue
			}
			pb, _ := v.(map[string]any)["bones"].([]any)
			lb, _ := lv["bones"].([]any)
			md := 0.0
			same := len(pb) == len(lb)
			for i := range pb {
				if i >= len(lb) {
					break
				}
				x, y := pb[i].([]any), lb[i].([]any)
				same = same && x[0] == y[0] && x[1] == y[1]
				for j, q := range x[2].([]any) {
					if j < len(y[2].([]any)) {
						md = math.Max(md, math.Abs(q.(float64)-y[2].([]any)[j].(float64)))
					}
				}
			}
			fmt.Printf("  skin %s: bones %d/%d runs same %v max diff %.4f span %v/%v\n", k, len(pb), len(lb), same, md, v.(map[string]any)["span"], lv["span"])
		}
		cnt := func(d map[string]any, key string) (n int) {
			for _, p := range d["parts"].([]any) {
				if p.(map[string]any)[key] == true {
					n++
				}
			}
			return
		}
		ids := func(d map[string]any) map[string]bool {
			o := map[string]bool{}
			for _, p := range d["parts"].([]any) {
				x := p.(map[string]any)
				o[fmt.Sprint(x["id"], " ", x["item"])] = true
			}
			return o
		}
		pi, li := ids(P), ids(L)
		for k := range pi {
			if !li[k] {
				fmt.Println("    only pack:", k)
			}
		}
		for k := range li {
			if !pi[k] {
				fmt.Println("    only live:", k)
			}
		}
		fmt.Printf("  parts pack %d live %d; gear %d/%d skinned %d/%d\n", len(P["parts"].([]any)), len(L["parts"].([]any)), cnt(P, "gear"), cnt(L, "gear"), cnt(P, "skinned"), cnt(L, "skinned"))
	}
}

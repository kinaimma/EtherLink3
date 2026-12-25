// outfitcheck <Data.p4k> <2.4 repo dir (m3d, m3d-ships, outfitart)> [catalog | index | id ...]: builds outfit pieces live
// and compares them with 2.4.1's shipped documents (label, type, mesh, geometry, materials, palette, wear, zones, and the
// mesh bounding box from the shipped mesh header, which checks the standing pose). Read-only.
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

func bbox(mesh []byte) (lo, hi [3]float64, ok bool) {
	b := gunzip(mesh)
	if len(b) < 36 {
		return lo, hi, false
	}
	for i := 0; i < 3; i++ {
		lo[i] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[12+i*4:])))
		hi[i] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[24+i*4:])))
	}
	return lo, hi, true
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

func main() {
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, _ := dcb.Open(raw)
	src := live.New(a, db)
	repo := os.Args[2]
	args := os.Args[3:]
	shippedDoc := func(id string) []byte {
		for _, d := range []string{"m3d", "m3d-ships"} {
			if b, err := os.ReadFile(filepath.Join(repo, d, "item", id+".json.gz")); err == nil {
				return b
			}
		}
		return nil
	}
	shippedMesh := func(mesh string) []byte {
		for _, d := range []string{"m3d", "m3d-ships"} {
			if b, err := os.ReadFile(filepath.Join(repo, d, "mesh", mesh+".m3d.gz")); err == nil {
				return b
			}
		}
		return nil
	}
	if len(args) > 0 && args[0] == "catalog" {
		cat := src.OutfitCatalog()
		live := map[string]bool{}
		for _, x := range cat {
			live[x.ID] = true
		}
		ship := map[string]bool{}
		ents, _ := os.ReadDir(filepath.Join(repo, "m3d", "item"))
		for _, en := range ents {
			n := strings.TrimSuffix(en.Name(), ".json.gz")
			if strings.HasPrefix(n, "fps.") || strings.HasPrefix(n, "wpn.") || strings.HasPrefix(n, "cmp.") || !strings.HasSuffix(en.Name(), ".json.gz") || strings.Contains(n, ".") {
				continue
			}
			ship[n] = true
		}
		var only, miss []string
		for k := range live {
			if !ship[k] {
				only = append(only, k)
			}
		}
		for k := range ship {
			if !live[k] {
				miss = append(miss, k)
			}
		}
		sort.Strings(only)
		sort.Strings(miss)
		fmt.Printf("catalog: live %d, shipped docs %d, only live %d, only shipped %d\n", len(live), len(ship), len(only), len(miss))
		fmt.Println("  only live (first 30):", only[:min(30, len(only))])
		fmt.Println("  only shipped (first 60):", miss[:min(60, len(miss))])
		return
	}
	if len(args) > 0 && args[0] == "index" {
		ib, fb := src.OutfitIndex()
		var L, P map[string]any
		json.Unmarshal(ib, &L)
		pb, _ := os.ReadFile(filepath.Join(repo, "outfitart", "index.json"))
		json.Unmarshal(pb, &P)
		li, pi := L["items"].(map[string]any), P["items"].(map[string]any)
		same, diff, miss := 0, 0, 0
		for k, v := range pi {
			w, ok := li[k]
			if !ok {
				miss++
				if miss <= 10 {
					fmt.Println("  missing", k, v)
				}
				continue
			}
			x, y := v.(map[string]any), w.(map[string]any)
			if fmt.Sprint(x["id"], x["slot"], x["fam"], x["h"]) == fmt.Sprint(y["id"], y["slot"], y["fam"], y["h"]) {
				same++
			} else {
				diff++
				if diff <= 10 {
					fmt.Println("  differs", x, "->", y)
				}
			}
		}
		var lf, pf []string
		json.Unmarshal(gunzip(fb), &lf)
		json.Unmarshal(gunzip(func() []byte {
			b, _ := os.ReadFile(filepath.Join(repo, "m3d-ships", "item", "female.json.gz"))
			return b
		}()), &pf)
		lset := map[string]bool{}
		for _, x := range lf {
			lset[x] = true
		}
		var fo []string
		for _, x := range pf {
			if !lset[x] {
				fo = append(fo, x)
			}
		}
		fmt.Println("  female only shipped:", fo)
		fmt.Printf("index: shipped %d live %d same %d differs %d missing %d; with: shipped %v live %v; female list shipped %d live %d\n",
			len(pi), len(li), same, diff, miss, len(P["with"].(map[string]any)), len(L["with"].(map[string]any)), len(pf), len(lf))
		return
	}
	ids := args
	if len(ids) > 0 && strings.HasPrefix(ids[0], "female") { // female[:<from>:<count>]: every female version
		from, n := 0, 1<<30
		fmt.Sscanf(strings.TrimPrefix(ids[0], "female"), ":%d:%d", &from, &n)
		_, fb := src.OutfitIndex()
		var fem []string
		json.Unmarshal(gunzip(fb), &fem)
		ids = []string{"f_body__f", "protos_human_female_face_t1_pu_head__f", "protos_human_female_face_t1_pu_eyes__f", "protos_human_female_face_t1_pu_eyedetails__f"}
		for _, f := range fem {
			ids = append(ids, f+"__f")
		}
		ids = ids[min(from, len(ids)):min(from+n, len(ids))]
		args = []string{"all"}
	}
	if len(ids) == 0 || strings.HasPrefix(ids[0], "all") { // all, or all:<from>:<count>
		from, n := 0, 1<<30
		fmt.Sscanf(strings.TrimPrefix(ids[0]+"", "all"), ":%d:%d", &from, &n)
		ids = nil
		for _, x := range src.OutfitCatalog() {
			ids = append(ids, x.ID)
		}
		ids = ids[min(from, len(ids)):min(from+n, len(ids))]
	}
	cnt := map[string]int{}
	ex := map[string][]string{}
	note := func(cat, s string) {
		cnt[cat]++
		if len(ex[cat]) < 10 || (os.Getenv("OCALL") != "" && strings.HasPrefix(cat, "bbox over")) {
			ex[cat] = append(ex[cat], s)
		}
	}
	verbose := len(args) > 0 && !strings.HasPrefix(args[0], "all")
	maxD := 0.0
	for _, id := range ids {
		pb := shippedDoc(id)
		if pb == nil {
			note("not shipped", id)
			continue
		}
		var P, L map[string]any
		json.Unmarshal(gunzip(pb), &P)
		f, err := src.Outfit(id)
		if err != nil {
			note("build failed", id+": "+err.Error())
			continue
		}
		json.Unmarshal(gunzip(f.Doc), &L)
		ok := true
		if strings.HasSuffix(fmt.Sprint(L["mesh"]), "__back") && strings.Contains(fmt.Sprint(P["mesh"]), "__") {
			P["mesh"] = L["mesh"] // backpacks: one placed copy per model (2.x made one per item)
		}
		for _, k := range []string{"label", "type", "mesh", "nv", "ni", "wear"} {
			if strings.TrimSpace(fmt.Sprint(P[k])) != strings.TrimSpace(fmt.Sprint(L[k])) {
				note("field "+k, fmt.Sprintf("%s: pack %v live %v", id, P[k], L[k]))
				ok = false
			}
		}
		if fmt.Sprint(P["nv"], P["ni"]) == fmt.Sprint(L["nv"], L["ni"]) && fmt.Sprint(P["groups"]) != fmt.Sprint(L["groups"]) {
			note("groups", id)
			ok = false
		}
		if names(P["materials"]) != names(L["materials"]) {
			note("materials", fmt.Sprintf("%s: pack [%s] live [%s]", id, names(P["materials"]), names(L["materials"])))
			ok = false
		}
		if palName(P["palette"]) != palName(L["palette"]) {
			note("palette", fmt.Sprintf("%s: pack %s live %s", id, palName(P["palette"]), palName(L["palette"])))
			ok = false
		}
		for _, k := range []string{"hides", "zones"} {
			if fmt.Sprint(P[k]) != fmt.Sprint(L[k]) {
				cat := k
				if P[k] == nil && strings.HasPrefix(fmt.Sprint(L["type"]), "Char_Armor") {
					cat = k + " (armour, 2.x had none)"
				} else {
					ok = false
				}
				note(cat, fmt.Sprintf("%s: pack %v live %v", id, P[k], L[k]))
			}
		}
		if sm := shippedMesh(fmt.Sprint(P["mesh"])); sm != nil {
			if lm, have := src.Mesh(fmt.Sprint(L["mesh"])); have {
				pl, ph, ok1 := bbox(sm)
				ll, lh, ok2 := bbox(lm)
				if ok1 && ok2 {
					d := 0.0
					for i := 0; i < 3; i++ {
						d = math.Max(d, math.Max(math.Abs(pl[i]-ll[i]), math.Abs(ph[i]-lh[i])))
					}
					maxD = math.Max(maxD, d)
					if d > 0.03 {
						note("bbox over 3 cm", fmt.Sprintf("%s (%v): %.4f m pack %.3v..%.3v live %.3v..%.3v", id, L["type"], d, pl, ph, ll, lh))
						ok = false
					} else if d > 0.002 {
						note("bbox (pose)", fmt.Sprintf("%s: %.4f m pack %.3v..%.3v live %.3v..%.3v", id, d, pl, ph, ll, lh))
						ok = false
					}
				}
			}
		}
		if ok {
			cnt["identical"]++
		}
		if verbose {
			fmt.Println(id, "ok:", ok)
		}
		src.Release("outfit." + id)
	}
	var ks []string
	for k := range cnt {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	fmt.Printf("%d pieces, largest bbox difference %.4f m\n", len(ids), maxD)
	for _, k := range ks {
		fmt.Printf("%-14s %d\n", k, cnt[k])
		for _, s := range ex[k] {
			fmt.Println("    ", s)
		}
	}
}

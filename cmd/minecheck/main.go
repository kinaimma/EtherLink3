// minecheck: the mining data built from the game files, as JSON (testing tool, read-only).
//
//	minecheck <Data.p4k> [wikelo|factions]
package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"sccompanion/internal/mtl"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func dump(e *mtl.El, d int, sb *strings.Builder) {
	sb.WriteString(strings.Repeat(" ", d) + "<" + e.Tag)
	for k, v := range e.Attr {
		fmt.Fprintf(sb, " %s=%q", k, v)
	}
	sb.WriteString(">\n")
	for _, k := range e.Kids {
		dump(k, d+1, sb)
	}
}

func main() {
	if os.Args[1] == "soc" { // minecheck soc <file.soc> <grep>: a .soc's entity XML lines around grep
		b, _ := os.ReadFile(os.Args[2])
		n, tab := int(binary.LittleEndian.Uint32(b[8:])), int(binary.LittleEndian.Uint32(b[12:]))
		for k := 0; k < n; k++ {
			e := tab + k*16
			typ := binary.LittleEndian.Uint16(b[e:])
			size, off := int(binary.LittleEndian.Uint32(b[e+8:])), int(binary.LittleEndian.Uint32(b[e+12:]))
			if typ != 4 {
				continue
			}
			x, err := mtl.Parse(b[off : off+size])
			if err != nil {
				continue
			}
			var sb strings.Builder
			dump(x, 0, &sb)
			ls := strings.Split(sb.String(), "\n")
			for i, l := range ls {
				if strings.Contains(l, os.Args[3]) {
					for j := max(0, i-12); j < min(len(ls), i+8); j++ {
						fmt.Println(ls[j])
					}
					fmt.Println("----")
				}
			}
		}
		return
	}
	heap := func(what string) {
		runtime.GC()
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		fmt.Fprintf(os.Stderr, "mem %-22s heap %6.0f MB  sys %6.0f MB\n", what, float64(ms.HeapAlloc)/(1<<20), float64(ms.Sys)/(1<<20))
	}
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	if len(os.Args) > 2 && os.Args[2] == "mem" {
		heap("archive index")
		e, _ := a.Find("Data/Game2.dcb")
		raw, _ := a.Read(e)
		heap("+ DataCore bytes")
		db, _ := dcb.Open(raw)
		heap("+ DataCore opened")
		src := live.New(a, db)
		src.Loc("x")
		heap("+ global.ini")
		_ = src.Factions()
		heap("+ after Factions build")
		return
	}
	if len(os.Args) > 4 && os.Args[2] == "pak" { // minecheck <p4k> pak <socpak regexp> <inner regexp> [grep]: files inside socpaks
		rp, ri := regexp.MustCompile("(?i)"+os.Args[3]), regexp.MustCompile("(?i)"+os.Args[4])
		for i := range a.Entries {
			e := &a.Entries[i]
			if !rp.MatchString(e.Name) {
				continue
			}
			raw, err := a.Read(e)
			if err != nil {
				continue
			}
			zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
			if err != nil {
				continue
			}
			for _, zf := range zr.File {
				if !ri.MatchString(zf.Name) {
					continue
				}
				rc, _ := zf.Open()
				b, _ := io.ReadAll(rc)
				rc.Close()
				fmt.Println("==", e.Name, "::", zf.Name, len(b))
				txt := string(b)
				if x, err := mtl.Parse(b); err == nil {
					var sb strings.Builder
					dump(x, 0, &sb)
					txt = sb.String()
				}
				for _, l := range strings.Split(txt, "\n") {
					if len(os.Args) < 6 || strings.Contains(strings.ToLower(l), strings.ToLower(os.Args[5])) {
						fmt.Println(l[:min(len(l), 600)])
					}
				}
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
	src := live.New(a, db)
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", " ")
	if len(os.Args) > 2 && os.Args[2] == "loot" {
		t0 := time.Now()
		doc := src.Loot("", "", func(i, n int) {
			if i%2000 == 0 {
				fmt.Fprintf(os.Stderr, "scan %d/%d %.1fs\n", i, n, time.Since(t0).Seconds())
			}
		})
		fmt.Fprintf(os.Stderr, "loot built in %.1fs\n", time.Since(t0).Seconds())
		enc.SetIndent("", "")
		_ = enc.Encode(doc)
		return
	}
	if len(os.Args) > 3 && os.Args[2] == "openings" { // minecheck <p4k> openings <openings.json> [from to]: each ship's buttons and drops
		var o struct{ Specials []live.Special }
		if b, err := os.ReadFile(os.Args[3]); err == nil {
			_ = json.Unmarshal(b, &o)
		}
		src.Specials = o.Specials
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		from, to := 0, len(list)
		if len(os.Args) > 4 {
			if f, err := strconv.Atoi(os.Args[4]); err == nil && len(os.Args) > 5 {
				from = f
				to, _ = strconv.Atoi(os.Args[5])
				to = min(to, len(list))
			} else { // ship ids
				var pick []map[string]any
				for _, id := range os.Args[4:] {
					pick = append(pick, map[string]any{"id": id})
				}
				list, from, to = pick, 0, len(pick)
			}
		}
		for _, x := range list[from:to] {
			id, _ := x["id"].(string)
			for _, ln := range src.OpeningsInfo(id) {
				if strings.HasPrefix(ln, "s") || strings.Contains(ln, "nothing visible") || strings.HasPrefix(ln, "all ") {
					fmt.Printf("%-34s %s\n", id, ln)
				}
			}
		}
		return
	}
	if len(os.Args) > 3 && os.Args[2] == "specials" { // minecheck <p4k> specials <openings.json>: reviewed vs rule, every ship
		var o struct{ Specials []live.Special }
		if b, err := os.ReadFile(os.Args[3]); err == nil {
			_ = json.Unmarshal(b, &o)
		}
		src.Specials = o.Specials
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		same, onlyHand, onlyRule, ships := 0, 0, 0, 0
		for _, x := range list {
			id, _ := x["id"].(string)
			hand, rule := src.SpecialsCheck(id)
			key := func(v string) string { p := strings.SplitN(v, "|", 3); return p[0] + "|" + p[1] }
			hk, rk := map[string]string{}, map[string]string{}
			for _, h := range hand {
				hk[key(h)] = h
			}
			for _, r := range rule {
				rk[key(r)] = r
			}
			var lines []string
			for k, h := range hk {
				if r, ok := rk[k]; ok {
					same++
					lines = append(lines, "  =  "+h+"   (rule: "+strings.SplitN(r, "|", 3)[2]+")")
				} else {
					onlyHand++
					lines = append(lines, "  H  "+h)
				}
			}
			for k, r := range rk {
				if _, ok := hk[k]; !ok {
					onlyRule++
					lines = append(lines, "  R  "+r)
				}
			}
			if len(lines) > 0 {
				ships++
				sort.Strings(lines)
				fmt.Println(id)
				for _, l := range lines {
					fmt.Println(l)
				}
			}
		}
		fmt.Printf("ships with specials %d: same %d, reviewed only %d, rule only %d\n", ships, same, onlyHand, onlyRule)
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "cargoitems" { // minecheck <p4k> cargoitems: the rule's cargo items vs the list
		rule := src.CargoItemsRule()
		in := map[string]bool{}
		for _, c := range rule {
			in[c] = true
			mark := "R "
			for _, h := range live.CargoItems {
				if h == c {
					mark = "= "
				}
			}
			fmt.Println(mark + c)
		}
		for _, h := range live.CargoItems {
			if !in[h] {
				fmt.Println("H " + h + " (no grids found)")
			}
		}
		return
	}
	if len(os.Args) > 4 && os.Args[2] == "clipnodes" { // minecheck <p4k> clipnodes <ship> <clip>...: the hull nodes each clip keys
		for _, c := range os.Args[4:] {
			for _, l := range src.ClipNodes(os.Args[3], c) {
				fmt.Println(l)
			}
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "wingfrags" { // minecheck <p4k> wingfrags: every ship's Wings / Landing_Gear fragments
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		for _, x := range list {
			id, _ := x["id"].(string)
			fr := src.WingFragments(id)
			hasWing := false
			for _, f := range fr {
				hasWing = hasWing || strings.HasPrefix(strings.ToLower(f), "wings/")
			}
			if hasWing {
				fmt.Printf("%-34s %s\n", id, strings.Join(fr, " | "))
				for _, f := range fr {
					if strings.HasPrefix(strings.ToLower(f), "wings/") {
						clip := strings.Fields(strings.SplitN(f, ": ", 2)[1])[0]
						a, b := src.ClipSpan(id, clip)
						fmt.Printf("%-34s   %s: sideways reach %.2f m at frame 0, %.2f m at the end\n", "", clip, a, b)
					}
				}
				dep, _ := src.FoldCheck(id)
				fmt.Printf("%-34s   gear plays %v\n", "", dep)
			}
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "folds" { // minecheck <p4k> folds: gear/wing clips and fold candidates, every ship
		var list []map[string]any
		if zr, err := gzip.NewReader(bytes.NewReader(src.ShipList(nil))); err == nil {
			_ = json.NewDecoder(zr).Decode(&list)
		}
		for _, x := range list {
			id, _ := x["id"].(string)
			dep, folds := src.FoldCheck(id)
			wings := []string{}
			for _, d := range dep {
				if strings.Contains(strings.ToLower(d), "wing") || strings.Contains(strings.ToLower(d), "retract") {
					wings = append(wings, d)
				}
			}
			if len(wings) > 0 || len(folds) > 0 {
				fmt.Printf("%-34s wings %v  folds %v\n", id, wings, folds)
			}
		}
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "starmap" {
		t0 := time.Now()
		doc := src.StarMap()
		fmt.Fprintf(os.Stderr, "star map built in %.1fs\n", time.Since(t0).Seconds())
		_ = enc.Encode(doc)
		return
	}
	if len(os.Args) > 4 && os.Args[2] == "planet" { // minecheck <p4k> planet <code> <out.png>
		t0 := time.Now()
		b, err := src.PlanetTexture(os.Args[3])
		if err != nil {
			panic(err)
		}
		_ = os.WriteFile(os.Args[4], b, 0o644)
		fmt.Fprintf(os.Stderr, "%s: %d bytes in %.1fs\n", os.Args[3], len(b), time.Since(t0).Seconds())
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "factions" {
		_ = enc.Encode(src.Factions())
		return
	}
	if len(os.Args) > 2 && os.Args[2] == "wikelo" {
		_ = enc.Encode(src.Wikelo())
		return
	}
	_ = enc.Encode(src.Mining())
}

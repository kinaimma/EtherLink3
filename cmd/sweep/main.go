// sweep <Data.p4k> <gamedata/live dir> <from> <to>: builds every listed ship's document and meshes (and interior) the way
// the app does, one at a time, and reports time, counts and failures (a check tool; textures are left out for speed).
package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"runtime/pprof"
	"strconv"
	"strings"
	"time"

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
	src.NoKeep = true
	dir := os.Args[2]
	if b, err := os.ReadFile(filepath.Join(dir, "cockpit_sel.json")); err == nil {
		var c struct{ Per map[string][][2]string }
		if json.Unmarshal(b, &c) == nil {
			src.Cockpit = c.Per
		}
	}
	src.Poses = map[string]map[int][12]float64{}
	fs, _ := filepath.Glob(filepath.Join(dir, "poses", "*.json"))
	for _, f := range fs {
		b, _ := os.ReadFile(f)
		var r map[string][]float64
		if json.Unmarshal(b, &r) != nil {
			continue
		}
		p := map[int][12]float64{}
		for k, v := range r {
			n, _ := strconv.Atoi(k)
			var t [12]float64
			copy(t[:], v)
			p[n] = t
		}
		src.Poses[strings.TrimSuffix(filepath.Base(f), ".json")] = p
	}
	var cur []map[string]string
	if b, err := os.ReadFile(filepath.Join(dir, "ships.json")); err == nil {
		_ = json.Unmarshal(b, &cur)
	}
	var list []map[string]any
	_ = json.Unmarshal(gunzip(src.ShipList(cur)), &list)
	from, _ := strconv.Atoi(os.Args[3])
	to, _ := strconv.Atoi(os.Args[4])
	if to > len(list) {
		to = len(list)
	}
	fmt.Printf("ships %d\n", len(list))
	if only := os.Getenv("ONLY"); only != "" { // ONLY=id,id: just these
		list = nil
		for _, id := range strings.Split(only, ",") {
			list = append(list, map[string]any{"id": id, "name": id})
		}
		from, to = 0, len(list)
	}
	for _, x := range list[from:to] {
		id, _ := x["id"].(string)
		name, _ := x["name"].(string)
		t0 := time.Now()
		res := func() (s string) {
			defer func() {
				if r := recover(); r != nil {
					s = fmt.Sprintf("PANIC %v", r)
				}
			}()
			f, err := src.Files(id)
			if err != nil || f == nil {
				return fmt.Sprintf("FAIL %v", err)
			}
			miss := 0
			for _, m := range f.Meshes {
				if _, ok := src.Mesh(m); !ok {
					miss++
				}
			}
			var d map[string]any
			_ = json.Unmarshal(gunzip(f.Doc), &d)
			sh, _ := d["ship"].(map[string]any)
			parts, _ := sh["parts"].([]any)
			if parts == nil {
				parts, _ = d["parts"].([]any)
			}
			hp, _ := sh["hardpoints"].([]any)
			s = fmt.Sprintf("ok parts %d meshes %d miss %d tex %d hp %d gear %v anim %v", len(parts), len(f.Meshes), miss, len(f.Textures), len(hp), sh["gear"] != nil, sh["anim"] != nil)
			src.Release(id)
			if os.Getenv("INT") == "" {
				return s
			}
			fi, err := src.Interior(id)
			if hp := os.Getenv("HEAP"); hp != "" {
				if f, e := os.Create(hp); e == nil {
					_ = pprof.WriteHeapProfile(f)
					f.Close()
				}
			}
			if err == nil && fi != nil {
				s += fmt.Sprintf(" interior %d", len(fi.Meshes))
				src.Release("interior." + id)
			} else {
				s += " interior -"
			}
			return s
		}()
		debug.FreeOSMemory()
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		fmt.Printf("%-34s %-28s %5.1fs heap %4dMB %s\n", id, name, time.Since(t0).Seconds(), ms.HeapAlloc>>20, res)
	}
}
func gunzip(b []byte) []byte {
	z, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		return b
	}
	o, _ := io.ReadAll(z)
	return o
}

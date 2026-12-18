// packslim -m3d <dir> [-ships <dir>]: Ether Link 3 builds no longer carry 2.4.1's game data (ships, hulls, paints,
// ship weapons and components, FPS weapons, outfits and their female versions, cargo grids, their pictures): the app
// builds those from the player's game files. This keeps, in the build's temporary copy of the m3d folder, only what
// the modules not ported yet still use (the Star Map: its document and planets), with every mesh and
// texture those documents reference, and deletes the rest. Run by build-3.ps1 on its own copy; never on the repo.
package main

import (
	"compress/gzip"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// built live from the game files (Ether Link 3)
// (everything but the Star Map's document: ships, hulls, paints, ship weapons, components, FPS items, outfits, female versions)
var keepItem = regexp.MustCompile(`^starmap\.json\.gz$`)
var reTexPath = regexp.MustCompile(`(?i)\.(tif|dds|png|tga|jpg)$`)

func main() {
	m3d := flag.String("m3d", "", "the build's copy of the m3d folder (changed in place)")
	ships := flag.String("ships", "", "2.4's m3d-ships folder (read only): outfit items kept from it are copied in")
	dry := flag.Bool("n", false, "only report")
	flag.Parse()
	if *m3d == "" {
		fmt.Fprintln(os.Stderr, "usage: packslim -m3d <dir> [-ships <dir>] [-n]")
		os.Exit(2)
	}
	roots := []string{*m3d}
	if *ships != "" {
		roots = append(roots, *ships)
	}
	// every file of both folders, the m3d copy first (it wins)
	type file struct {
		root, rel string
		size      int64
	}
	all := map[string]file{}
	for _, r := range roots {
		_ = filepath.WalkDir(r, func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			rel, _ := filepath.Rel(r, p)
			rel = filepath.ToSlash(rel)
			if _, ok := all[rel]; !ok {
				info, _ := d.Info()
				all[rel] = file{r, rel, info.Size()}
			}
			return nil
		})
	}
	// kept documents and what they reference
	strs := map[string]bool{}
	texStems := map[string]bool{}
	keep := map[string]bool{}
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case string:
			strs[x] = true
			if reTexPath.MatchString(x) {
				// a game path (Objects/…/x_ddna.tif) or a converted name (objects__…__x_ddna.png)
				k := strings.ToLower(strings.ReplaceAll(x, "\\", "/"))
				k = strings.TrimPrefix(strings.TrimPrefix(k, "/"), "data/")
				texStems[strings.ReplaceAll(strings.TrimSuffix(k, path.Ext(k)), "/", "__")] = true
			}
		case []any:
			for _, e := range x {
				walk(e)
			}
		case map[string]any:
			for k, e := range x {
				strs[k] = true
				walk(e)
			}
		}
	}
	nDocs := 0
	for rel, f := range all {
		if !strings.HasPrefix(rel, "item/") {
			if !strings.HasPrefix(rel, "mesh/") && !strings.HasPrefix(rel, "tex/") {
				keep[rel] = true // means.json.gz and the like
			}
			continue
		}
		if !keepItem.MatchString(strings.TrimPrefix(rel, "item/")) {
			continue
		}
		keep[rel] = true
		nDocs++
		if d := readJSON(filepath.Join(f.root, filepath.FromSlash(rel))); d != nil {
			walk(d)
		}
	}
	for rel := range all {
		switch {
		case strings.HasPrefix(rel, "mesh/"):
			if strs[strings.TrimSuffix(strings.TrimPrefix(rel, "mesh/"), ".m3d.gz")] {
				keep[rel] = true
			}
		case strings.HasPrefix(rel, "tex/"):
			n := strings.TrimPrefix(rel, "tex/")
			stem := strings.TrimSuffix(n, path.Ext(n))
			switch {
			case strings.HasPrefix(n, "ship.") || strings.HasPrefix(n, "fps.") || strings.HasPrefix(n, "wpn.") || strings.HasPrefix(n, "cmp."):
				// ship, FPS item, ship weapon and component pictures: drawn by the app from the live models
			case strings.HasPrefix(n, "planet."):
				keep[rel] = true // planets (Star Map)
			case texStems[stem] || texStems[strings.TrimSuffix(stem, "_gloss")]:
				keep[rel] = true
			}
		}
	}
	// report
	type tally struct {
		n    int
		size int64
	}
	before, after := map[string]*tally{}, map[string]*tally{}
	for rel, f := range all {
		k := strings.SplitN(rel, "/", 2)[0]
		if before[k] == nil {
			before[k], after[k] = &tally{}, &tally{}
		}
		before[k].n++
		before[k].size += f.size
		if keep[rel] {
			after[k].n++
			after[k].size += f.size
		}
	}
	var ks []string
	for k := range before {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	var tb, ta int64
	for _, k := range ks {
		fmt.Printf("  %-6s %6d files %7.1f MB  ->  %6d files %7.1f MB\n", k, before[k].n, mb(before[k].size), after[k].n, mb(after[k].size))
		tb += before[k].size
		ta += after[k].size
	}
	fmt.Printf("  kept %d documents; %.1f MB -> %.1f MB\n", nDocs, mb(tb), mb(ta))
	if *dry {
		return
	}
	// apply: delete from the copy, copy in what's kept from m3d-ships
	for rel, f := range all {
		dst := filepath.Join(*m3d, filepath.FromSlash(rel))
		switch {
		case !keep[rel] && f.root == *m3d:
			if err := os.Remove(dst); err != nil {
				fail(err)
			}
		case keep[rel] && f.root != *m3d:
			if err := copyFile(filepath.Join(f.root, filepath.FromSlash(rel)), dst); err != nil {
				fail(err)
			}
		}
	}
}

func mb(n int64) float64 { return float64(n) / (1 << 20) }

func fail(err error) {
	fmt.Fprintln(os.Stderr, "packslim:", err)
	os.Exit(1)
}

func readJSON(p string) any {
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	var r io.Reader = f
	if strings.HasSuffix(p, ".gz") {
		z, err := gzip.NewReader(f)
		if err != nil {
			return nil
		}
		r = z
	}
	var v any
	if json.NewDecoder(r).Decode(&v) != nil {
		return nil
	}
	return v
}

func copyFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

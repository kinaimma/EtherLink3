package live

// Cargo containers for the Cargo Planner (3.1, KinaImma 12-27: "a visual representation of the cargo boxes, using in
// game files to create them, probably with textures").
//
// The game hands out freight in its multipurpose containers: EntityClassDefinition.SCU_Cargo_Template_<n>SCU places
// objects/buildingsets/human/lowtech/prop/storage/cargo/cargo_multipurpose_1_<x>x<y>x<z>_a.cgf (sizes in tens of metres:
// 025 = 2.5 m). There is no 4 SCU template; its model (025x025x0125) is used directly. Each model is read at the
// lightest detail level up to _lod2 (a load can hold hundreds of containers) with its own material and textures.
//
// item/crates.all.json.gz: {"mats": [...], "items": {id: piece}, "crates": {"1": id, "2": id, …}, "means": {...},
// "cargo": ["Agricium", …]} (cargo: the game's commodity names, for a custom haul's cargo list)

import (
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

const crateDir = "objects/buildingsets/human/lowtech/prop/storage/cargo/"

// crateModel: each container size's model, from the game's cargo templates where there is one
var crateModel = map[int]string{1: "0125x0125x0125", 2: "025x0125x0125", 4: "025x025x0125", 8: "025x025x025", 16: "025x025x05", 24: "025x025x075", 32: "025x025x1"}

func (s *Source) crateGeo(scu int) string {
	if i, ok := s.DB.ByName["EntityClassDefinition.SCU_Cargo_Template_"+strconv.Itoa(scu)+"SCU"]; ok {
		var found string
		var walk func(v any)
		walk = func(v any) {
			if found != "" {
				return
			}
			switch x := v.(type) {
			case map[string]any:
				if p, _ := x["path"].(string); strings.HasSuffix(strings.ToLower(p), ".cgf") && strings.Contains(strings.ToLower(p), "/cargo/") {
					found = p
					return
				}
				for _, y := range x {
					walk(y)
				}
			case []any:
				for _, y := range x {
					walk(y)
				}
			}
		}
		walk(s.DB.Record(i, 8))
		if found != "" {
			return found
		}
	}
	return crateDir + "cargo_multipurpose_1_" + crateModel[scu] + "_a.cgf"
}

// lodUpTo: the lightest detail level of geo up to max that the archive has, or ""
func (s *Source) lodUpTo(geo string, max int) string {
	g := strings.TrimPrefix(strings.TrimPrefix(strings.ReplaceAll(geo, "\\", "/"), "Data/"), "data/")
	ext := path.Ext(g)
	b := strings.TrimSuffix(g, ext)
	for n := max; n >= 1; n-- {
		c := fmt.Sprintf("%s_lod%d%s", b, n, ext)
		if _, ok := s.A.Find("Data/" + c + "m"); ok {
			if _, ok := s.A.Find("Data/" + c); ok {
				return c
			}
		}
	}
	return ""
}

// Crates builds (once) item/crates.all.json.gz and its file list (kept under "crates.all").
func (s *Source) Crates() (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	const key = "crates.all"
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	var ps []map[string]any
	crates := map[string]string{}
	for _, n := range []int{1, 2, 4, 8, 16, 24, 32} {
		geo := s.crateGeo(n)
		it := s.convPathLOD(geo, s.lodUpTo(geo, 2), "", "")
		if it == nil {
			continue
		}
		crates[strconv.Itoa(n)] = str(it["id"])
		ps = append(ps, it)
	}
	if len(ps) == 0 {
		return nil, fmt.Errorf("no cargo containers in this build")
	}
	items := map[string]any{}
	var mats []any
	matIdx := map[string]int{}
	for _, x := range ps {
		it := slim(x)
		if ml, ok := it["materials"]; ok {
			k, _ := json.Marshal(ml)
			n, seen := matIdx[string(k)]
			if !seen {
				n = len(mats)
				matIdx[string(k)] = n
				mats = append(mats, ml)
			}
			delete(it, "materials")
			it["mat"] = n
		}
		items[str(x["id"])] = it
	}
	texs := s.roleTextures(ps)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	j, _ := json.Marshal(map[string]any{"mats": mats, "items": items, "crates": crates, "means": mn, "cargo": s.commodityNames()})
	f := &ShipFiles{Doc: gz(j), Textures: texs, Means: mn}
	for _, x := range ps {
		if k := str(x["mesh"]); k != "" {
			if _, ok := s.meshes[k]; ok {
				f.Meshes = append(f.Meshes, k)
			}
		}
	}
	s.files[key] = f
	return f, nil
}

// commodityNames: every ResourceType's name as the game shows it, without placeholders, recalled items or the ship's
// own power, heat, coolant and life support (resources, not freight)
func (s *Source) commodityNames() []string {
	reTag := regexp.MustCompile(`<[^>]*>`)
	skip := map[string]bool{"Heat": true, "Cooler": true, "Life Support": true}
	seen := map[string]bool{}
	var out []string
	for i := range s.DB.Records {
		if !strings.HasPrefix(s.DB.RecordName(i), "ResourceType.") {
			continue
		}
		r := s.DB.Record(i, 1)
		n := strings.Join(strings.Fields(reTag.ReplaceAllString(s.Loc(str(r["displayName"])), "")), " ")
		if n == "" || strings.HasPrefix(n, "@") || strings.Contains(n, "PLACEHOLDER") || strings.HasSuffix(n, ":") || strings.Contains(n, "(Recalled)") || skip[n] || seen[n] {
			continue
		}
		seen[n] = true
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

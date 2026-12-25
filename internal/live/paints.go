package live

// Paints (Ether Link 3), a Go port of m3d-proto's pull_paints.py + pull_paints_mv.py + build_paint_pack.py:
// item/paints.<SHIP>.json.gz = [{tag, name, uuid, palette, materials?, means?}] sorted by name. A ship's paints are its
// SGeometryResourceParams SubGeometry entries and Material.materialVariants (300 series, PTV, Apollo…), each a Tags string
// matched to a paint item (scitem/ships/paints: AttachDef Tags "@<tag>", display name from Localization.Name); the paint's
// tint palette, and its own material when it differs from the ship's (liveries).

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

func findAttach(v any, d int) map[string]any {
	if d > 6 {
		return nil
	}
	switch x := v.(type) {
	case map[string]any:
		if a, ok := x["AttachDef"].(map[string]any); ok {
			return a
		}
		for _, y := range x {
			if a := findAttach(y, d+1); a != nil {
				return a
			}
		}
	case []any:
		for _, y := range x {
			if a := findAttach(y, d+1); a != nil {
				return a
			}
		}
	}
	return nil
}

// paintTags: tag (lower) -> [display name, paint record, uuid]
func (s *Source) paintTags() map[string][3]string {
	if s.ptags != nil {
		return s.ptags
	}
	s.ptags = map[string][3]string{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" || !strings.Contains(strings.ToLower(s.DB.RecordFile(i)), "/scitem/ships/paints/") {
			continue
		}
		a := findAttach(s.DB.Record(i, 5), 0)
		if a == nil {
			continue
		}
		label := s.Loc(str(m(a["Localization"])["Name"]))
		short := s.DB.RecordName(i)
		if j := strings.LastIndex(short, "."); j >= 0 {
			short = short[j+1:]
		}
		for _, t := range strings.Fields(str(a["Tags"])) {
			if strings.HasPrefix(t, "@") {
				k := strings.ToLower(t[1:])
				if _, ok := s.ptags[k]; !ok {
					s.ptags[k] = [3]string{label, short, s.DB.Records[i].GUID}
				}
			}
		}
	}
	return s.ptags
}

type paintRef struct{ tag, mtl, pal string }

func variants(node map[string]any, out *[]paintRef) {
	vs, _ := node["materialVariants"].([]any)
	for _, v := range vs {
		x := m(v)
		if x == nil {
			continue
		}
		*out = append(*out, paintRef{str(x["Tags"]), str(m(x["Material"])["path"]), str(m(m(x["Palette"])["RootRecord"])["_name"])})
		variants(x, out)
	}
}

// Paints builds (once) item/paints.<id>.json.gz and its textures' file list (kept under "paints.<id>").
func (s *Source) Paints(id string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "paints." + id
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil, fmt.Errorf("no ship %s", id)
	}
	in := s.Info(id)
	baseMtl := strings.ToLower(str(in["mtl"]))
	r := s.DB.Record(i, 9)
	var gp map[string]any
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		if x := m(c); str(x["_type"]) == "SGeometryResourceParams" {
			gp = x
		}
	}
	var refs []paintRef
	subs, _ := m(gp["Geometry"])["SubGeometry"].([]any)
	for _, x := range subs {
		g := m(m(x)["Geometry"])
		refs = append(refs, paintRef{str(m(x)["Tags"]), str(m(g["Material"])["path"]), str(m(m(g["Palette"])["RootRecord"])["_name"])})
	}
	have := map[string]bool{}
	for _, p := range refs {
		have[strings.ToLower(p.tag)] = true
	}
	var mv []paintRef
	variants(m(gp["Material"]), &mv)
	for _, p := range mv {
		if p.tag != "" && !have[strings.ToLower(p.tag)] {
			refs = append(refs, p)
		}
	}
	tags := s.paintTags()
	var out []map[string]any
	var all []map[string]any
	dupSeen := map[string]bool{}
	for _, p := range refs {
		info, ok := tags[strings.ToLower(p.tag)]
		if !ok || info[0] == "" || strings.Contains(strings.ToLower(info[0]), "placeholder") {
			continue
		}
		e := map[string]any{"tag": p.tag, "name": strings.TrimSpace(info[0]), "uuid": info[2]}
		if p.pal != "" {
			if pal := s.palette(p.pal); pal != nil {
				e["palette"] = pal
			}
		}
		if p.mtl != "" && strings.ToLower(p.mtl) != baseMtl {
			if mats := s.L.Load(p.mtl); len(mats) > 0 {
				e["materials"] = mats
				all = append(all, map[string]any{"materials": mats})
			}
		}
		if e["palette"] != nil || e["materials"] != nil {
			// the same paint under two tags (Cutter Dying Star, Ghoulish Green on 5.0): list it once
			pj, _ := json.Marshal(e["palette"])
			mj, _ := json.Marshal(e["materials"])
			k := str(e["name"]) + "|" + string(pj) + "|" + string(mj)
			if dupSeen[k] {
				continue
			}
			dupSeen[k] = true
			out = append(out, e)
			all = append(all, map[string]any{"palette": e["palette"]}) // its decal stencil texture
		}
	}
	sort.SliceStable(out, func(a, b int) bool {
		return strings.ToLower(str(out[a]["name"])) < strings.ToLower(str(out[b]["name"]))
	})
	texs := s.roleTextures(all)
	for _, e := range out { // each livery carries its layers' brightness (the viewer merges it when the paint is applied)
		if mats, ok := e["materials"].([]map[string]any); ok {
			mn := map[string]float64{}
			for _, mt := range mats {
				ls, _ := mt["layers"].([]any)
				for _, l := range ls {
					if d := str(m(l)["diff"]); d != "" {
						if v, ok := s.Means[d]; ok {
							mn[d] = v
						}
					}
				}
			}
			if len(mn) > 0 {
				e["means"] = mn
			}
		}
	}
	if out == nil {
		out = []map[string]any{}
	}
	j, _ := json.Marshal(out)
	f := &ShipFiles{Doc: gz(j), Textures: texs}
	s.files[key] = f
	return f, nil
}

// PaintAudit (tools): one line per paint that looks wrong from the data alone: "same" (its palette and materials are the
// stock ones: picking it changes nothing), "dup" (another paint of the ship has exactly the same look), "nopal" (it
// names a palette the game files don't have), "nomtl" (it names a material that doesn't load).
func (s *Source) PaintAudit(id string) []string {
	f, err := s.Paints(id)
	if err != nil || f == nil {
		return nil
	}
	var ps []map[string]any
	zr, err := gzip.NewReader(bytes.NewReader(f.Doc))
	if err != nil || json.NewDecoder(zr).Decode(&ps) != nil {
		return nil
	}
	in := s.Info(id)
	stock, _ := json.Marshal(in["palette"])
	var out []string
	seen := map[string]string{}
	for _, p := range ps {
		name := str(p["name"])
		pj, _ := json.Marshal(p["palette"])
		mj, _ := json.Marshal(p["materials"])
		if p["materials"] == nil && string(pj) == string(stock) {
			out = append(out, "same  "+name)
		}
		k := string(pj) + "|" + string(mj)
		if o, ok := seen[k]; ok {
			out = append(out, "dup   "+name+" = "+o)
		} else {
			seen[k] = name
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.DB.ByName["EntityClassDefinition."+id]
	r := s.DB.Record(i, 9)
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		x := m(c)
		if str(x["_type"]) != "SGeometryResourceParams" {
			continue
		}
		var refs []paintRef
		subs, _ := m(x["Geometry"])["SubGeometry"].([]any)
		for _, sg := range subs {
			g := m(m(sg)["Geometry"])
			refs = append(refs, paintRef{str(m(sg)["Tags"]), str(m(g["Material"])["path"]), str(m(m(g["Palette"])["RootRecord"])["_name"])})
		}
		variants(m(x["Material"]), &refs)
		for _, p := range refs {
			if p.pal != "" && s.palette(p.pal) == nil {
				out = append(out, "nopal "+p.tag+" "+p.pal)
			}
			if p.mtl != "" && len(s.L.Load(p.mtl)) == 0 {
				out = append(out, "nomtl "+p.tag+" "+p.mtl)
			}
		}
	}
	return out
}

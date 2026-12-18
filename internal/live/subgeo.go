package live

import (
	"encoding/json"
	"path"
	"strings"

	"sccompanion/internal/ivo"
)

/* Tagged sub-geometry (KinaImma, 2026-12-06): one item record can carry several models in SGeometryResourceParams'
   SubGeometry tree, each with Tags, and the game picks the one whose tags the item port's flags carry
   (vehicle XML <ItemPort flags="uneditable front left">). The Vulture's VTOL thrusters (front left / front right /
   rear: the rear one is a short pod, the front one hung 1.5 m under the tail), the F8 Lightning's missile racks and
   retro thrusters (Left / Right: the right side drew the left model, angled the wrong way) came out wrong with the
   root model only. */

type subGeo struct {
	tags []string
	geo  string
	kids []subGeo
}

func readSubGeo(x map[string]any) []subGeo {
	subs, _ := x["SubGeometry"].([]any)
	var out []subGeo
	for _, y := range subs {
		g := m(y)
		sg := subGeo{tags: strings.Fields(strings.ToLower(str(g["Tags"]))),
			geo: strings.ReplaceAll(str(m(m(g["Geometry"])["Geometry"])["path"]), "\\", "/"), kids: readSubGeo(g)}
		out = append(out, sg)
	}
	return out
}

// pickGeo: the model the port's flags choose, "" when the root model stands
func pickGeo(tree []subGeo, flags map[string]bool) string {
	geo := ""
	for level := tree; len(level) > 0; {
		var next []subGeo
		for _, sg := range level {
			if len(sg.tags) == 0 {
				continue
			}
			all := true
			for _, t := range sg.tags {
				all = all && flags[t]
			}
			if all {
				if sg.geo != "" {
					geo = sg.geo
				}
				next = sg.kids
				break
			}
		}
		level = next
	}
	return geo
}

// portFlags: the flags of port pn on parent (its item port definition), and on a ship its vehicle XML's
func (s *Source) portFlags(parent, pn string) map[string]bool {
	f := map[string]bool{}
	add := func(v string) {
		for _, w := range strings.Fields(strings.ToLower(v)) {
			f[strings.TrimPrefix(w, "$")] = true
		}
	}
	ports, _ := s.Info(parent)["ports"].([]any)
	for _, x := range ports {
		if strings.EqualFold(str(m(x)["Name"]), pn) {
			add(str(m(x)["Flags"]))
		}
	}
	if s.portXML == nil {
		s.portXML = map[string]map[string]string{}
	}
	px, ok := s.portXML[parent]
	if !ok {
		px = map[string]string{}
		if x := s.vehicleXML(parent); x != nil {
			for _, p := range x.Descend("Part") {
				if ip := p.Child("ItemPort"); ip != nil && p.S("name") != "" {
					px[strings.ToLower(p.S("name"))] = ip.S("flags")
				}
			}
		}
		s.portXML[parent] = px
	}
	add(px[strings.ToLower(pn)])
	return f
}

// variant: the record key to build item c with on port pn of parent: c itself, or "c__<model>" whose Info carries the
// model the port's flags choose (its own mesh and helpers; the item's loadout, ports and palette stay the item's).
func (s *Source) variant(c, parent, pn string) string {
	in := s.Info(c)
	tree, _ := in["subgeo"].([]subGeo)
	if len(tree) == 0 {
		return c
	}
	geo := pickGeo(tree, s.portFlags(parent, pn))
	if geo == "" || strings.EqualFold(geo, str(in["geo"])) {
		return c
	}
	key := c + "__" + reSafeKey.ReplaceAllString(strings.ToLower(strings.TrimSuffix(path.Base(geo), path.Ext(geo))), "_")
	if _, ok := s.info[key]; ok {
		return key
	}
	cga := s.read(geo)
	if cga == nil {
		return c
	}
	out := map[string]any{}
	for k, v := range in {
		out[k] = v
	}
	out["id"], out["geo"], out["mesh"] = key, geo, path.Base(geo)
	delete(out, "subgeo")
	mp := strings.ReplaceAll(ivo.MtlName(cga), "\\", "/")
	if mp != "" {
		if !strings.HasSuffix(strings.ToLower(mp), ".mtl") {
			mp += ".mtl"
		}
		if !strings.Contains(mp, "/") {
			mp = path.Dir(geo) + "/" + mp
		}
		if mats := s.L.Load(mp); len(mats) > 0 && !strings.EqualFold(mp, str(in["mtl"])) {
			out["mtl"], out["materials"] = mp, mats
		}
	}
	s.info[key] = out
	return key
}

// VariantScan (testing): every ship part whose model the port's flags change
func (s *Source) VariantScan() []string {
	var l []map[string]string
	json.Unmarshal(gunzip(s.ShipList(nil)), &l)
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	var walk func(ship, parent string, lo map[string]any, top bool, depth int)
	walk = func(ship, parent string, lo map[string]any, top bool, depth int) {
		if depth > 4 {
			return
		}
		es, _ := lo["entries"].([]any)
		for _, x := range es {
			e := m(x)
			c, pn := cls(e), str(e["itemPortName"])
			if c == "" || (top && !reTop.MatchString(pn) && (s.skipTop(c) || reComp.MatchString(c))) || reCtrlRack.MatchString(c) || reNested.MatchString(c) {
				continue
			}
			in := s.Info(c)
			if in == nil {
				continue
			}
			cv := s.variant(c, parent, pn)
			if cv != c {
				out = append(out, ship+" "+pn+" "+c+" -> "+str(s.Info(cv)["geo"]))
			}
			walk(ship, cv, m(e["loadout"]), false, depth+1)
			walk(ship, cv, m(in["loadout"]), false, depth+1)
		}
	}
	for _, x := range l {
		walk(x["id"], x["id"], m(s.Info(x["id"])["loadout"]), true, 0)
	}
	return out
}

// recOf: the record a part was built from (its item, or the item's port-picked model: variant)
func recOf(p map[string]any) string {
	if r := str(p["rec"]); r != "" {
		return r
	}
	return str(p["item"])
}

// invisibleMtl: a material the game draws nothing with: the VFX "transparent material" stand-in, or every
// sub-material NoDraw.
func invisibleMtl(p string, mats []map[string]any) bool {
	if p == "" {
		return false
	}
	if strings.Contains(strings.ToLower(p), "fx_transparent_material") {
		return true
	}
	if len(mats) == 0 {
		return false
	}
	for _, mt := range mats {
		if str(mt["shader"]) != "NoDraw" {
			return false
		}
	}
	return true
}

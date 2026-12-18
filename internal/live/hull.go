package live

// Ship Intel's "What to shoot" (Ether Link 3), a Go port of m3d-proto's hull_hp.py + gnodes.py + hull_pack.py:
// item/hull.<SHIP>.json.gz = {parts: [{n, hp, p, tier, det}], g, ga, armor, comps}
//   - parts from the ship's vehicle XML (VehicleComponentParams.vehicleDefinition, an encrypted p4k entry our reader opens):
//     every <Part> with damageMax; vital when a DamageBehavior destroys the vehicle; det when detachRatio > 0; a variant's
//     <Modification> can override damageMax;
//   - g / ga: the damage part of each hull draw group (lean = after the hidden damage materials are stripped / all), matched
//     by the mesh node names;
//   - armor (the ARMR_ item: health, damage multipliers, resistances, deflection, signatures) and component HP by port.

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/ivo"
	"sccompanion/internal/mtl"
)

type hullPart struct {
	n          string
	hp         float64
	p          string
	d          int
	det, vital bool
}

func fl(v any) any {
	switch x := v.(type) {
	case float64:
		return math.Round(x*1e4) / 1e4
	case int64:
		return float64(x)
	case string:
		if f, err := strconv.ParseFloat(x, 64); err == nil {
			return math.Round(f*1e4) / 1e4
		}
	}
	return nil
}

var reDestroy = regexp.MustCompile(`(?i)destroy`)

func partsOf(x *mtl.El) []hullPart {
	var out []hullPart
	var walk func(n *mtl.El, parent string, depth int)
	walk = func(n *mtl.El, parent string, depth int) {
		for _, c := range n.Kids {
			if c.Tag != "Part" {
				walk(c, parent, depth)
				continue
			}
			hp, _ := fl(c.S("damageMax")).(float64)
			vital := false
			if dbs := c.Child("DamageBehaviors"); dbs != nil {
				for _, b := range dbs.Kids {
					g := b.Child("Group")
					gname := ""
					if g != nil {
						gname = g.S("name")
					}
					kinds := false
					for _, k := range b.Kids {
						if k.Tag == "Destroy" {
							kinds = true
						}
					}
					if reDestroy.MatchString(gname) || b.S("class") == "Destroy" || kinds {
						vital = true
					}
				}
			}
			dr, _ := fl(c.S("detachRatio")).(float64)
			name := c.S("name")
			if hp != 0 {
				out = append(out, hullPart{name, hp, parent, depth, dr > 0, vital})
			}
			np, nd := parent, depth
			if hp != 0 {
				np, nd = name, depth+1
			}
			walk(c, np, nd)
		}
	}
	walk(x, "", 0)
	return out
}

var reNorm = regexp.MustCompile(`[^a-z0-9]`)
var reTrailNum = regexp.MustCompile(`\d+$`)

func norm(s string) string { return reNorm.ReplaceAllString(strings.ToLower(s), "") }

// Hull builds item/hull.<id>.json.gz (kept under "hull.<id>").
func (s *Source) Hull(id string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "hull." + id
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	i, ok := s.DB.ByName["EntityClassDefinition."+id]
	if !ok {
		return nil, fmt.Errorf("no ship %s", id)
	}
	rec := s.DB.Record(i, 4)
	C := map[string]map[string]any{}
	cs, _ := rec["Components"].([]any)
	for _, c := range cs {
		if c != nil {
			C[str(m(c)["_type"])] = m(c)
		}
	}
	v := C["VehicleComponentParams"]
	dp := strings.ReplaceAll(str(v["vehicleDefinition"]), "\\", "/")
	b := s.read(dp)
	if b == nil {
		return nil, fmt.Errorf("no vehicle xml %s", dp)
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return nil, err
	}
	parts := partsOf(x)
	if vmod := str(v["modification"]); vmod != "" {
		for _, mm := range x.Descend("Modification") {
			if mm.S("name") != vmod {
				continue
			}
			for _, e := range mm.Descend("Elem") {
				if e.S("name") != "damageMax" || e.S("idRef") == "" {
					continue
				}
				for _, p := range x.Descend("Part") {
					if p.S("id") == e.S("idRef") {
						for qi := range parts {
							if parts[qi].n == p.S("name") {
								if f, ok := fl(e.S("value")).(float64); ok {
									parts[qi].hp = f
								}
							}
						}
					}
				}
			}
		}
	}
	if len(parts) == 0 {
		return nil, fmt.Errorf("no damage parts")
	}
	idx := map[string]int{}
	for k, p := range parts {
		if _, ok := idx[p.n]; !ok {
			idx[p.n] = k
		}
	}
	var out []any
	for _, p := range parts {
		tier := "secondary"
		switch {
		case p.vital:
			tier = "vital"
		case p.det && p.d <= 1:
			tier = "breakable"
		case p.det:
			tier = "subpart"
		}
		pi := -1
		if p.p != "" {
			if k, ok := idx[p.p]; ok {
				pi = k
			}
		}
		out = append(out, map[string]any{"n": p.n, "hp": p.hp, "p": pi, "tier": tier, "det": p.det})
	}
	// group -> node -> part
	in := s.Info(id)
	geo := str(in["geo"])
	cga, cgam := s.read(geo), s.read(geo+"m")
	var gp, ga []any
	if cga != nil && cgam != nil {
		_, _, names, _ := ivo.NodeTable(cga)
		ms, err := ivo.ReadMesh(cgam)
		if err == nil {
			byn := map[string]int{}
			for k, p := range parts {
				if _, ok := byn[norm(p.n)]; !ok {
					byn[norm(p.n)] = k
				}
			}
			keys := make([]string, 0, len(byn))
			for k := range byn {
				keys = append(keys, k)
			}
			sort.SliceStable(keys, func(a, b int) bool { return len(keys[a]) > len(keys[b]) })
			nodemap := map[int]int{}
			for k, nm := range names {
				xn := norm(nm)
				hit, ok := byn[xn]
				if !ok {
					hit, ok = byn[reTrailNum.ReplaceAllString(xn, "")]
				}
				if !ok {
					for _, q := range keys {
						if len(q) >= 4 && strings.HasPrefix(xn, q) {
							hit, ok = byn[q], true
							break
						}
					}
				}
				if !ok {
					hit = -1
				}
				nodemap[k] = hit
			}
			mats, _ := in["materials"].([]map[string]any)
			look := func(n int) int {
				if v, ok := nodemap[n]; ok {
					return v
				}
				return -1
			}
			for _, sb := range ms.Subs {
				nm := ""
				if sb.Mat < len(mats) {
					nm = str(mats[sb.Mat]["name"])
				}
				ga = append(ga, look(sb.Node))
				if !(nm != "" && reHidden.MatchString(nm) && !reVisible.MatchString(nm)) {
					gp = append(gp, look(sb.Node))
				}
			}
		}
	}
	doc := map[string]any{"parts": out, "g": gp, "armor": nil, "comps": []any{}}
	if len(ga) != len(gp) {
		doc["ga"] = ga
	} else {
		doc["ga"] = nil
	}
	// armor
	arm := ""
	es, _ := m(C["SEntityComponentDefaultLoadoutParams"]["loadout"])["entries"].([]any)
	for _, e := range es {
		if c := cls(m(e)); strings.HasPrefix(c, "ARMR_") {
			arm = c
		}
	}
	if k, ok := s.DB.ByName["EntityClassDefinition."+arm]; ok && arm != "" {
		A := map[string]map[string]any{}
		ac, _ := s.DB.Record(k, 5)["Components"].([]any)
		for _, c := range ac {
			if c != nil {
				A[str(m(c)["_type"])] = m(c)
			}
		}
		va, h := A["SCItemVehicleArmorParams"], A["SHealthComponentParams"]
		pick := func(mp map[string]any, pre string) map[string]any {
			o := map[string]any{}
			for k, v := range mp {
				if strings.HasPrefix(k, pre) {
					o[strings.ToLower(k[len(pre):])] = fl(v)
				}
			}
			return o
		}
		res := map[string]any{}
		for k, v := range m(h["DamageResistances"]) {
			if strings.HasSuffix(k, "Resistance") {
				if mv, ok := v.(map[string]any); ok {
					res[strings.ToLower(strings.TrimSuffix(k, "Resistance"))] = fl(mv["Multiplier"])
				}
			}
		}
		doc["armor"] = map[string]any{"item": arm, "hp": fl(h["Health"]), "mult": pick(m(va["damageMultiplier"]), "Damage"), "res": res,
			"deflect": pick(m(m(va["armorDeflection"])["deflectionValue"]), "Damage"),
			"sig":     map[string]any{"ir": fl(va["signalInfrared"]), "em": fl(va["signalElectromagnetic"]), "cs": fl(va["signalCrossSection"])}}
	}
	// component HP
	var comps []any
	reC := regexp.MustCompile(`^(POWR|COOL|SHLD|QDRV|LFSP|RADR|JDRV)_`)
	var walk func(lo map[string]any, pth string)
	walk = func(lo map[string]any, pth string) {
		es, _ := lo["entries"].([]any)
		for _, e := range es {
			c := cls(m(e))
			if k, ok := s.DB.ByName["EntityClassDefinition."+c]; ok && reC.MatchString(c) {
				CC := map[string]map[string]any{}
				cc, _ := s.DB.Record(k, 3)["Components"].([]any)
				for _, x := range cc {
					if x != nil {
						CC[str(m(x)["_type"])] = m(x)
					}
				}
				ad := m(CC["SAttachableComponentParams"]["AttachDef"])
				comps = append(comps, map[string]any{"hp": fl(CC["SHealthComponentParams"]["Health"]), "size": ad["Size"], "grade": ad["Grade"],
					"port": pth + str(m(e)["itemPortName"]), "item": c, "kind": strings.SplitN(c, "_", 2)[0]})
			}
			walk(m(m(e)["loadout"]), pth+str(m(e)["itemPortName"])+"/")
		}
	}
	walk(m(C["SEntityComponentDefaultLoadoutParams"]["loadout"]), "")
	if comps != nil {
		doc["comps"] = comps
	}
	j, _ := json.Marshal(doc)
	f := &ShipFiles{Doc: gz(j)}
	s.files[key] = f
	return f, nil
}

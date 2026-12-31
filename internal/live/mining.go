package live

// Mining data from the game files (Ether Link 3): where each ore spawns, the ores themselves, and the mining heads, modules
// and gadgets. Replaces the hand-compiled SCMiner copy (data-mining.js), so a patch needs no app update.
//
// Where it comes from:
//   - HarvestableProviderPreset records: per location, groups of harvestables (SpaceShip_Mineables, GroundVehicle_Mineables,
//     FPS_Mineables) with a relativeProbability each. A harvestable is a HarvestablePreset → mineable rock entity →
//     MineableComposition → MineableElements. Ship rocks hold several elements; every ore in a rock is listed with that
//     rock's probability, the highest one when several rocks hold it (SCMiner's "Ore:%" lists, checked on Arial and
//     Hurston). ROC and FPS deposits are one gem each, given as a share of their group.
//   - Which location uses which preset: the HarvestableProviderComponent in the system's object containers
//     (Data/ObjectContainers/PU/system/...), named by the StarMapObject the container is placed as (its parent's
//     ChildObjectContainers starMapRecord), or by the container's own name (stanton1a.socpak → StarMapObject.Stanton1a).
//   - Heads: EntityClassDefinitions with SEntityComponentMiningLaserParams; power is the first fire action's energy
//     damage per second, resistance and charge window from miningLaserModifiers, slots = ports taking a MiningModifier.
//   - Modules and gadgets: EntityComponentAttachableModifierParams (MiningLaserModifier, weapon damage multiplier,
//     filter), active when activated on demand.
//   - Rock signatures: the rock entity's radar signature.

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"math"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/mtl"
)

var reForm = regexp.MustCompile(`(?i)\s*\((ore|raw|r|gem|gems)\)\s*$|^raw\s+`)

// recRef: the record a {"_ref": guid} points at (depth d), nil when none.
func (s *Source) recRef(v any, d int) map[string]any {
	g := strings.ToLower(str(m(v)["_ref"]))
	if g == "" {
		return nil
	}
	i, ok := s.DB.ByGUID[g]
	if !ok {
		return nil
	}
	return s.DB.Record(i, d)
}

func compOf(r map[string]any, typ string) map[string]any {
	cs, _ := r["Components"].([]any)
	for _, c := range cs {
		if x := m(c); str(x["_type"]) == typ {
			return x
		}
	}
	return nil
}

func fnum(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case uint32:
		return float64(x)
	case int32:
		return float64(x)
	}
	return 0
}

func dig(v any, keys ...string) any {
	for _, k := range keys {
		v = m(v)[k]
	}
	return v
}

// MiningLocation: one place with mineables. Ores maps ore name → percentage (see the file comment).
type MiningLocation struct {
	System, Name, Kind, Preset, Record string
	Gravity                            float64
	Ship, ROC, FPS                     [][2]any // [ore, %], highest first
}

// Mining builds every mining data set. The maps are ready for JSON.
func (s *Source) Mining() map[string]any {
	// the Source isn't safe for two builds at once (its caches, the global.ini map): one at a time, like every other
	// entry point (two at once crashed the app: concurrent map writes); the cache build waits its turn
	s.mu.Lock()
	defer s.mu.Unlock()
	recs := map[string][]int{}
	for i := range s.DB.Records {
		n := s.DB.RecordName(i)
		if k, _, ok := strings.Cut(n, "."); ok {
			switch k {
			case "HarvestableProviderPreset", "MineableElement", "EntityClassDefinition", "StarMapObject":
				recs[k] = append(recs[k], i)
			}
		}
	}
	out := map[string]any{}
	eleName := map[string]string{} // MineableElement record → ore name
	nameOf := func(el map[string]any) string {
		r := str(el["_record"])
		if n, ok := eleName[r]; ok {
			return n
		}
		n := ""
		if rt := s.recRef(el["resourceType"], 2); rt != nil {
			// the commodity's own name without its form: "Aluminum (Ore)", "Hephaestanite (R)", "Raw Ice" → the ore
			n = strings.TrimSpace(reForm.ReplaceAllString(s.Loc(str(rt["displayName"])), ""))
		}
		if n == "" { // the record name without its kind: Aluminium_Ore → Aluminium, MinableElement_FPS_Aphorite → Aphorite
			n = strings.TrimPrefix(r, "MineableElement.")
			n = regexp.MustCompile(`(?i)^MinableElement_(FPS|GroundVehicle|Ship)_|_(Ore|Raw)$`).ReplaceAllString(n, "")
		}
		eleName[r] = n
		return n
	}

	// rocks: entity → its ore names, and each ore's radar signature (from the rock it is the main element of)
	type rock struct {
		ores []string
		sig  float64
	}
	rocks := map[string]*rock{}
	oreSig := map[string]float64{}
	oreProps := map[string]map[string]any{}
	rockOf := func(ent map[string]any) *rock {
		k := str(ent["_record"])
		if r, ok := rocks[k]; ok {
			return r
		}
		r := &rock{}
		rocks[k] = r
		if mp := compOf(ent, "MineableParams"); mp != nil {
			if c := s.recRef(mp["composition"], 3); c != nil {
				seen := map[string]bool{}
				parts, _ := c["compositionArray"].([]any)
				for _, p := range parts {
					el := s.recRef(m(p)["mineableElement"], 3)
					if el == nil {
						continue
					}
					n := nameOf(el)
					if !seen[n] {
						seen[n] = true
						r.ores = append(r.ores, n)
					}
					if oreProps[n] == nil {
						oreProps[n] = map[string]any{"instability": el["elementInstability"], "resistance": el["elementResistance"],
							"explosion": el["elementExplosionMultiplier"], "cluster": el["elementClusterFactor"],
							"windowMid": el["elementOptimalWindowMidpoint"], "windowThinness": el["elementOptimalWindowThinness"]}
					}
				}
			}
		}
		if sg := compOf(ent, "SSCSignatureSystemParams"); sg != nil {
			sigs, _ := dig(sg, "radarProperties", "baseSignatureParams", "signatures").([]any)
			for _, v := range sigs {
				r.sig = math.Max(r.sig, fnum(v))
			}
		}
		return r
	}

	// presets → ore lists
	type plist = [][2]any
	presets := map[string][3]plist{}
	// of everything a field spawns (salvage and the rest included), the share that is ship-mineable rock: SCMiner's
	// Lagrange figures are a rock's share × this
	shipShare := map[string]float64{}
	// each rock type's main ore only (its composition's first element), ship group: SCMiner lists only these for
	// the Lagrange fields
	mainOf := map[string]plist{}
	// (12-25) the rock types an ore comes inside when it isn't a rock type of its own there: Titanium on Daymar is only in
	// Agricium rocks ("28.5% of rocks, inside Agricium", as SCMiner says); Regolith showed it like a rock of its own
	insideOf := map[string]map[string][]string{}
	for _, i := range recs["HarvestableProviderPreset"] {
		pr := s.DB.Record(i, 6)
		var lists [3]plist
		mainVal := map[string]float64{}
		inside := map[string]map[string]bool{}
		gs, _ := pr["harvestableGroups"].([]any)
		all, ship := 0.0, 0.0
		for _, g := range gs {
			all += fnum(m(g)["groupProbability"])
			if str(m(g)["groupName"]) == "SpaceShip_Mineables" {
				ship += fnum(m(g)["groupProbability"])
			}
		}
		if all > 0 {
			shipShare[strings.ToLower(str(pr["_guid"]))] = math.Round(ship/all*1000) / 10
		}
		for _, g := range gs {
			gn := str(m(g)["groupName"])
			slot := map[string]int{"SpaceShip_Mineables": 0, "GroundVehicle_Mineables": 1, "FPS_Mineables": 2}
			k, ok := slot[gn]
			if !ok {
				continue
			}
			hs, _ := m(g)["harvestables"].([]any)
			tot := 0.0
			for _, h := range hs {
				tot += fnum(m(h)["relativeProbability"])
			}
			val := map[string]float64{}
			for _, h := range hs {
				p := fnum(m(h)["relativeProbability"])
				hp := s.recRef(m(h)["harvestable"], 3)
				if hp == nil {
					continue
				}
				ent := s.recRef(hp["entityClass"], 6)
				if ent == nil {
					continue
				}
				r := rockOf(ent)
				if tot > 0 { // a share of the group: the odds that a rock of this kind is this one (most groups add up to 100)
					p = p / tot * 100
				}
				if k == 0 && len(r.ores) > 0 {
					mainVal[r.ores[0]] = math.Max(mainVal[r.ores[0]], p)
					for _, o := range r.ores[1:] {
						if inside[o] == nil {
							inside[o] = map[string]bool{}
						}
						inside[o][r.ores[0]] = true
					}
				}
				for j, o := range r.ores {
					val[o] = math.Max(val[o], p)
					if j == 0 && r.sig > 0 && k == 0 && (oreSig[o] == 0 || r.sig < oreSig[o]) {
						oreSig[o] = r.sig
					}
				}
			}
			var l plist
			for o, v := range val {
				l = append(l, [2]any{o, math.Round(v*10) / 10})
			}
			sort.Slice(l, func(a, b int) bool {
				va, vb := l[a][1].(float64), l[b][1].(float64)
				if va != vb {
					return va > vb
				}
				return l[a][0].(string) < l[b][0].(string)
			})
			lists[k] = l
		}
		var ml plist
		for o, v := range mainVal {
			ml = append(ml, [2]any{o, math.Round(v*10) / 10})
		}
		sort.Slice(ml, func(a, b int) bool { return ml[a][1].(float64) > ml[b][1].(float64) })
		mainOf[strings.ToLower(str(pr["_guid"]))] = ml
		in := map[string][]string{}
		for o, hosts := range inside {
			if _, own := mainVal[o]; own {
				continue // a rock type of its own here too
			}
			for h := range hosts {
				in[o] = append(in[o], h)
			}
			sort.Strings(in[o])
		}
		insideOf[strings.ToLower(str(pr["_guid"]))] = in
		presets[strings.ToLower(str(pr["_guid"]))] = lists
		presets["name:"+strings.ToLower(strings.TrimPrefix(s.DB.RecordName(i), "HarvestableProviderPreset."))] = lists
	}

	// star map objects by guid and by short name
	smo := map[string]int{}
	for _, i := range recs["StarMapObject"] {
		smo[strings.ToLower(s.DB.Records[i].GUID)] = i
		smo["name:"+strings.ToLower(strings.TrimPrefix(s.DB.RecordName(i), "StarMapObject."))] = i
	}

	// object containers under PU/system: which preset each uses, and as which star map object it is placed
	reChild := regexp.MustCompile(`<Child [^>]*>`)
	reAttr := func(tag, k string) string {
		if mm := regexp.MustCompile(` ` + k + `="([^"]*)"`).FindStringSubmatch(tag); mm != nil {
			return mm[1]
		}
		return ""
	}
	parentOf := map[string]string{}
	reGrav := regexp.MustCompile(`<PhysicsGrid [^>]*gravity="([^"]+)"`)
	reAleGrav := regexp.MustCompile(`"fGravity":\s*(-?[0-9.eE+-]+)`) // <planet>.ale physProperties (5.0: m/s², pulling down)
	aleGrav := map[string]float64{}
	placedAs := map[string]string{} // socpak path (lower, no Data/) → star map guid
	type found struct{ pak, preset, entity string }
	var hits []found
	gravity := map[string]float64{}
	env := map[string][3]string{} // planet/moon container → atmosphere state, gas mix, radiation state guids
	for _, e := range s.A.Under("Data/ObjectContainers/PU/system/") {
		if !strings.HasSuffix(strings.ToLower(e.Name), ".socpak") {
			continue
		}
		raw, err := s.A.Read(e)
		if err != nil {
			continue
		}
		zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
		if err != nil {
			continue
		}
		pak := strings.ToLower(strings.TrimPrefix(strings.ReplaceAll(e.Name, "\\", "/"), "Data/"))
		for _, zf := range zr.File {
			low := strings.ToLower(zf.Name)
			isSoc, isXML := strings.HasSuffix(low, ".soc"), strings.HasSuffix(low, ".xml") && !strings.Contains(low, "/") && !strings.Contains(low, "_editor")
			isEnt := strings.HasSuffix(low, ".entxml") // a planet's own entity (stanton1a/pivot.entxml) carries its preset
			if strings.HasSuffix(low, ".ale") && !strings.Contains(low, "/") {
				// the planet's surface settings (several MB): the gravity sits near the top, so read only the start
				if rc, err := zf.Open(); err == nil {
					head, _ := io.ReadAll(io.LimitReader(rc, 64<<10))
					rc.Close()
					if g := reAleGrav.FindSubmatch(head); g != nil {
						if v, err := strconv.ParseFloat(string(g[1]), 64); err == nil {
							aleGrav[pak] = math.Abs(v) / 9.81
						}
					}
				}
				continue
			}
			if !isSoc && !isXML && !isEnt {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				continue
			}
			b, _ := io.ReadAll(rc)
			rc.Close()
			if isXML {
				for _, tag := range reChild.FindAllString(string(b), -1) {
					c := strings.ToLower(strings.TrimPrefix(strings.ReplaceAll(reAttr(tag, "name"), "\\", "/"), "Data/"))
					c = strings.TrimPrefix(c, "data/")
					parentOf[c] = pak
					if g := reAttr(tag, "starMapRecord"); g != "" {
						placedAs[c] = strings.ToLower(g)
					}
				}
				if g := reGrav.FindStringSubmatch(string(b)); g != nil {
					v := csv(g[1], 0, 0, 0)
					gravity[pak] = math.Sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]) / 9.81
				}
				continue
			}
			if isEnt && strings.HasSuffix(low, "/pivot.entxml") {
				if x, err := mtl.Parse(b); err == nil {
					env[pak] = envRefs(x)
				}
			}
			if !bytes.Contains(b, []byte("HarvestableProvider")) {
				continue
			}
			if isEnt {
				if x, err := mtl.Parse(b); err == nil {
					for _, g := range elPresets(x) {
						hits = append(hits, found{pak, g[0], g[1]})
					}
				}
				continue
			}
			for _, g := range socPresets(b) {
				hits = append(hits, found{pak, g[0], g[1]})
			}
		}
	}
	// systems with a star map of their own (Ellis is a test stub: one planet record outside the system folders)
	systems := map[string]bool{}
	for _, i := range recs["StarMapObject"] {
		if sys := smSystem(s.DB.RecordFile(i)); sys != "" {
			systems[strings.ToLower(sys)] = true
		}
	}
	reRing := regexp.MustCompile(`(?i)asteroidring|belt|halo`)
	reSeg := regexp.MustCompile(`^([A-Z0-9]+ L\d)-[A-Z]$`) // a Lagrange point's cloud segments: ARC L1-A → ARC L1
	var locs []map[string]any
	seenLoc := map[string]bool{}
	used := map[string]bool{}
	for _, h := range hits {
		lists, ok := presets[h.preset]
		if !ok {
			continue
		}
		sys := containerSystem(h.pak)
		// templates placed in many places (asteroid mining bases, Nyx gas clouds) aren't one location; the
		// field they sit in is listed already
		if sys == "" || !systems[strings.ToLower(sys)] || regexp.MustCompile(`/(asteroidbase|gascloudsgen|preludetonyx)/`).MatchString(h.pak) {
			continue
		}
		si, ok := s.placeOf(h.pak, placedAs, parentOf, smo)
		name, kind, rec := "", "", ""
		if ok {
			r := s.DB.Record(si, 2)
			rec = s.DB.RecordName(si)
			if n := strings.TrimSpace(s.Loc(str(r["name"]))); n != "" {
				name = n
			} else {
				name = humanName(strings.TrimPrefix(rec, "StarMapObject."))
			}
			kind = str(r["navIcon"])
		}
		if kind != "Planet" && kind != "Moon" {
			kind = "Belt"
		}
		// an asteroid ring round a planet or moon (Yela's belt, the ring at Terminus) is a place of its own
		if reRing.MatchString(h.entity) {
			if ok && (kind == "Planet" || kind == "Moon") {
				name += " Asteroid Belt"
			} else {
				name = humanName(regexp.MustCompile(`(?i)^asteroidring_|_asteroidring$`).ReplaceAllString(h.entity, ""))
			}
			kind = "Belt"
		}
		if name == "" {
			continue // a container nothing names (no star map object): not a place a player can pick
		}
		if mm := reSeg.FindStringSubmatch(name); mm != nil {
			name = mm[1]
		}
		key := sys + "|" + name + "|" + h.preset
		if seenLoc[key] {
			continue
		}
		seenLoc[key] = true
		used[h.preset] = true
		pn := ""
		if pi, ok := s.DB.ByGUID[h.preset]; ok {
			pn = strings.TrimPrefix(s.DB.RecordName(pi), "HarvestableProviderPreset.")
		}
		g := gravity[h.pak]
		if v, ok := aleGrav[h.pak]; ok && kind != "Belt" { // a planet or moon: its surface gravity (the PhysicsGrid reads 0 in 5.0)
			g = v
		}
		locs = append(locs, map[string]any{"system": sys, "name": name, "kind": kind, "preset": pn, "record": rec, "container": h.pak, "entity": h.entity,
			"gravity": math.Round(g*100) / 100, "ship": lists[0], "roc": lists[1], "fps": lists[2], "shipShare": shipShare[h.preset],
			"shipMain": mainOf[h.preset], "shipIn": insideOf[h.preset]})
		if e, ok := env[h.pak]; ok && kind != "Belt" {
			for k, v := range s.environment(e) {
				locs[len(locs)-1][k] = v
			}
		}
	}
	sort.Slice(locs, func(a, b int) bool {
		if locs[a]["system"] != locs[b]["system"] {
			return str(locs[a]["system"]) < str(locs[b]["system"])
		}
		return strings.ToLower(str(locs[a]["name"])) < strings.ToLower(str(locs[b]["name"]))
	})
	// presets no container was found using (named after their star map object where the names agree)
	var unused []string
	for _, i := range recs["HarvestableProviderPreset"] {
		g := strings.ToLower(s.DB.Records[i].GUID)
		if !used[g] {
			unused = append(unused, strings.TrimPrefix(s.DB.RecordName(i), "HarvestableProviderPreset."))
		}
	}
	sort.Strings(unused)
	out["locations"] = locs
	out["unplacedPresets"] = unused

	// ores
	var ores []map[string]any
	for n, p := range oreProps {
		o := map[string]any{"name": n, "signature": oreSig[n]}
		for k, v := range p {
			o[k] = v
		}
		ores = append(ores, o)
	}
	sort.Slice(ores, func(a, b int) bool { return str(ores[a]["name"]) < str(ores[b]["name"]) })
	out["ores"] = ores

	// heads, modules, gadgets
	var heads, mods, gadgets []map[string]any
	gear := map[string]any{}
	for _, i := range recs["EntityClassDefinition"] {
		n := s.DB.RecordName(i)
		if !strings.Contains(strings.ToLower(n), "mining") {
			continue
		}
		r := s.DB.Record(i, 8)
		ad := compOf(r, "SAttachableComponentParams")
		def := m(ad["AttachDef"])
		name := s.Loc(str(dig(def, "Localization", "Name")))
		maker := ""
		if mf := s.recRef(def["Manufacturer"], 2); mf != nil {
			maker = s.Loc(str(dig(mf, "Localization", "Name")))
			if maker == "" {
				maker = strings.TrimPrefix(str(mf["_record"]), "SCItemManufacturer.")
			}
		}
		base := map[string]any{"record": strings.TrimPrefix(n, "EntityClassDefinition."), "name": name, "maker": maker, "size": def["Size"], "type": def["Type"]}
		if ln := strings.ToLower(n); name == "" || strings.HasPrefix(name, "@") || strings.Contains(name, "PLACEHOLDER") || strings.Contains(ln, "test") || strings.Contains(ln, "template") {
			continue // dev/test records never reach players
		}
		if ml := compOf(r, "SEntityComponentMiningLaserParams"); ml != nil {
			mm := m(ml["miningLaserModifiers"])
			base["resistance"] = mod(mm["resistanceModifier"])
			base["window"] = mod(mm["optimalChargeWindowSizeModifier"])
			base["instability"] = mod(mm["laserInstability"])
			base["filter"] = mod(dig(ml, "filterParams", "filterModifier"))
			if wc := compOf(r, "SCItemWeaponComponentParams"); wc != nil {
				fa, _ := wc["fireActions"].([]any)
				if len(fa) > 0 {
					base["power"] = fnum(dig(fa[0], "damagePerSecond", "DamageEnergy"))
					if len(fa) > 1 {
						base["powerMin"] = fnum(dig(fa[1], "damagePerSecond", "DamageEnergy"))
					}
					base["range"] = fnum(m(fa[0])["zeroDamageRange"])
					base["fullRange"] = fnum(m(fa[0])["fullDamageRange"])
				}
			}
			slots := 0
			if pc := compOf(r, "SItemPortContainerComponentParams"); pc != nil {
				ps, _ := pc["Ports"].([]any)
				for _, p := range ps {
					ts, _ := m(p)["Types"].([]any)
					for _, t := range ts {
						if str(m(t)["Type"]) == "MiningModifier" {
							slots++ // a port may list the type twice (Golem's Pitman): counted once
							break
						}
					}
				}
			}
			base["slots"] = slots
			if fnum(base["power"]) > 0 { // a multi-tool's mining attachment has no laser power of its own
				heads = append(heads, base)
				gear[strings.ToLower(str(base["record"]))] = copyMap(base)
			}
			continue
		}
		am := compOf(r, "EntityComponentAttachableModifierParams")
		if am == nil || str(def["Type"]) != "MiningModifier" && !strings.Contains(n, "Gadget") {
			continue
		}
		base["activation"] = am["activationMethod"]
		base["charges"] = am["charges"]
		ms, _ := am["modifiers"].([]any)
		for j, x := range ms {
			if ws := dig(x, "weaponModifier", "weaponStats"); ws != nil {
				if d := fnum(m(ws)["damageMultiplier"]); d != 0 && d != 1 {
					k := "power" // modifiers[0]: fracture power, modifiers[1]: extraction power
					if j > 0 {
						k = "extractPower"
					}
					base[k] = math.Round((d-1)*1000) / 10
				}
			}
			if lm := m(m(x)["MiningLaserModifier"]); lm != nil {
				base["resistance"] = mod(lm["resistanceModifier"])
				base["instability"] = mod(lm["laserInstability"])
				base["window"] = mod(lm["optimalChargeWindowSizeModifier"])
				base["windowRate"] = mod(lm["optimalChargeWindowRateModifier"])
				base["cluster"] = mod(lm["clusterFactorModifier"])
				base["shatter"] = mod(lm["shatterdamageModifier"])
				base["catastrophic"] = mod(lm["catastrophicChargeWindowRateModifier"])
			}
			if fp := m(m(x)["filterParams"]); fp != nil {
				base["filter"] = mod(fp["filterModifier"])
			}
			if lt := fnum(dig(x, "modifierLifetime", "lifetime")); lt > 0 {
				base["lifetime"] = lt
			}
		}
		effect := false // the base record (Mining_Modules) and empty stand-ins change nothing: not an item to list
		for _, k := range []string{"power", "extractPower", "resistance", "instability", "window", "windowRate", "cluster", "shatter", "catastrophic", "filter"} {
			if v, ok := base[k]; ok && v != nil && fnum(v) != 0 {
				effect = true
			}
		}
		if !effect || strings.Contains(n, "VehicleMod") { // VehicleMod: built into a vehicle (the ROC-DS), not sold
			continue
		}
		if strings.Contains(n, "Gadget") {
			gadgets = append(gadgets, base)
		} else {
			mods = append(mods, base)
		}
		gear[strings.ToLower(str(base["record"]))] = base
	}
	// Several heads share a display name (the MPUV arm and the Arbor MH1, say): keep one row per name, preferring the
	// sold head (class named ..._S<size>) and listing the rest as ship-fitted variants.
	byName := map[string]int{}
	var hs []map[string]any
	sold := regexp.MustCompile(`_S\d+$`)
	plain := func(h map[string]any) int {
		if sold.MatchString(str(h["record"])) {
			return 0
		}
		return 1
	}
	for _, h := range heads {
		k := str(h["name"])
		if j, ok := byName[k]; ok {
			a, b := hs[j], h
			if plain(b) < plain(a) {
				a, b = b, a
				hs[j] = a
			}
			v, _ := a["variants"].([]string)
			a["variants"] = append(v, str(b["record"]))
			continue
		}
		byName[k] = len(hs)
		hs = append(hs, h)
	}
	out["heads"], out["modules"], out["gadgets"] = hs, mods, gadgets
	out["items"] = gear // the item database's mining piece (ItemDB.mining): every head, module and gadget by class name, variants included
	return out
}

// placeOf: the star map object an object container stands for: the record its parent places it as, else one named like
// the container (stanton1a.socpak → StarMapObject.Stanton1a, akirocluster → Pyro_AkiroCluster), else its parent's.
func (s *Source) placeOf(pak string, placedAs, parentOf map[string]string, smo map[string]int) (int, bool) {
	for depth := 0; pak != "" && depth < 8; depth++ {
		if si, ok := smo[placedAs[pak]]; ok {
			return si, true
		}
		base := strings.TrimSuffix(path.Base(pak), ".socpak")
		if si, ok := smo["name:"+base]; ok {
			return si, true
		}
		for k, si := range smo {
			if strings.HasPrefix(k, "name:") && strings.HasSuffix(k, "_"+base) {
				return si, true
			}
		}
		if si, ok := smo["name:"+path.Base(path.Dir(pak))]; ok { // nyx/glaciemring/glaciem_gascloud_gen → GlaciemRing
			return si, true
		}
		pak = parentOf[pak]
	}
	return 0, false
}

// containerSystem: objectcontainers/pu/system/<system>/... → System
func containerSystem(pak string) string {
	parts := strings.Split(pak, "/")
	for i, p := range parts {
		if p == "system" && i+1 < len(parts)-1 {
			return strings.ToUpper(parts[i+1][:1]) + parts[i+1][1:]
		}
	}
	return ""
}

// humanName: KeegerBelt → Keeger Belt (star map objects whose localised name is blank)
func humanName(n string) string {
	n = regexp.MustCompile(`([a-z])([A-Z])`).ReplaceAllString(n, "$1 $2")
	return strings.ReplaceAll(n, "_", " ")
}

// mod: a FloatModifierMultiplicative's value (nil when unset)
func mod(v any) any {
	x := m(v)
	if x == nil {
		return nil
	}
	return math.Round(fnum(x["value"])*100) / 100
}

// smSystem: the system a star map record's file sits under (libs/foundry/records/starmap/pu/system/<system>/...)
func smSystem(file string) string {
	parts := strings.Split(strings.ToLower(file), "/")
	for i, p := range parts {
		if p == "system" && i+1 < len(parts) {
			s := parts[i+1]
			return strings.ToUpper(s[:1]) + s[1:]
		}
	}
	return ""
}

// socPresets: the HarvestableProviderParams preset guids in a .soc's entities.
func socPresets(b []byte) [][2]string {
	var out [][2]string
	if len(b) < 16 || string(b[:4]) != "CrCh" {
		return nil
	}
	n, tab := int(le32(b[8:])), int(le32(b[12:]))
	for k := 0; k < n; k++ {
		e := tab + k*16
		if e+16 > len(b) {
			break
		}
		typ := uint16(b[e]) | uint16(b[e+1])<<8
		size, off := int(le32(b[e+8:])), int(le32(b[e+12:]))
		if typ != 0x4 || off < 0 || off+size > len(b) {
			continue
		}
		x, err := mtl.Parse(b[off : off+size])
		if err != nil {
			continue
		}
		out = append(out, elPresets(x)...)
	}
	return out
}

// elPresets: the HarvestableProviderComponent presets in an entity tree, each with the name of the entity holding it.
func elPresets(x *mtl.El) [][2]string {
	var out [][2]string
	var walk func(e *mtl.El, ent string)
	walk = func(e *mtl.El, ent string) {
		if e.Tag == "Entity" && e.S("Name") != "" {
			ent = e.S("Name")
		}
		if strings.Contains(e.Tag, "HarvestableProvider") || e.S("__type") == "HarvestableProviderParams" {
			if g := e.S("preset"); g != "" {
				out = append(out, [2]string{strings.ToLower(g), ent})
			}
		}
		for _, k := range e.Kids {
			walk(k, ent)
		}
	}
	walk(x, "")
	return out
}

func le32(b []byte) uint32 {
	return uint32(b[0]) | uint32(b[1])<<8 | uint32(b[2])<<16 | uint32(b[3])<<24
}

// envRefs: the atmosphere state, gas mix and radiation state a planet's pivot entity points at.
func envRefs(x *mtl.El) [3]string {
	var r [3]string
	var walk func(e *mtl.El, in string)
	walk = func(e *mtl.El, in string) {
		switch {
		case e.Tag == "EntityComponentAtmosphereContainer" || e.Tag == "EntityComponentRadiationVolume":
			in = e.Tag
		case e.Tag == "state" && in == "EntityComponentAtmosphereContainer":
			r[0] = strings.ToLower(e.S("stateTemplate"))
		case e.Tag == "atmosphericComposition":
			r[1] = strings.ToLower(e.S("compositionRecord"))
		case e.Tag == "state" && in == "EntityComponentRadiationVolume":
			r[2] = strings.ToLower(e.S("stateTemplate"))
		}
		for _, k := range e.Kids {
			walk(k, in)
		}
	}
	walk(x, "")
	return r
}

// environment: what a planet's atmosphere records say: surface temperature (°C), pressure (atm), humidity, the gas mix
// (% by parts) and the radiation state record, plus hazard labels by rule (vacuum, unbreathable, harmful radiation).
func (s *Source) environment(e [3]string) map[string]any {
	out := map[string]any{}
	var hz []string
	press := -1.0
	if r := s.recRef(map[string]any{"_ref": e[0]}, 3); r != nil {
		st := m(r["state"])
		t, p := fnum(st["temperature"])-273.15, fnum(st["pressure"])
		// the template's temperature is the atmosphere's base value; the surface swings round it by day and night
		// (PlanetDayNightTemperatureTemplate), so it isn't turned into heat/cold labels here
		out["atmoTempC"], out["pressure"], out["humidity"] = math.Round(t), math.Round(p*100)/100, math.Round(fnum(st["humidity"])*100)/100
		if p < 0.01 {
			hz = append(hz, "Vacuum")
		}
		press = p
	}
	if r := s.recRef(map[string]any{"_ref": e[1]}, 4); r != nil {
		gs, _ := dig(r, "composition", "gases").([]any)
		tot, o2 := 0.0, 0.0
		var mix []string
		var parts []float64
		for _, g := range gs {
			gp := m(m(g)["gasParams"])
			n := str(gp["_record"])
			if n == "" {
				n = str(gp["_name"])
			}
			n = strings.TrimPrefix(n, "GasParams.")
			v := fnum(m(g)["parts"])
			tot += v
			if strings.EqualFold(n, "Oxygen") {
				o2 = v
			}
			mix = append(mix, n)
			parts = append(parts, v)
		}
		if tot > 0 {
			for i := range mix {
				mix[i] = fmt.Sprintf("%s %.3g%%", mix[i], parts[i]*100/tot)
			}
			out["gases"] = mix
			// breathable: enough oxygen at enough pressure (the oxygen's partial pressure, about 0.16 atm at sea level
			// on Earth is the floor here)
			if press >= 0 && o2/tot*press < 0.16 || press < 0 && o2/tot < 0.15 {
				hz = append(hz, "Unbreathable")
			}
		}
	}
	if r := s.recRef(map[string]any{"_ref": e[2]}, 3); r != nil {
		out["radiation"] = strings.TrimPrefix(str(r["_record"]), "RadiationStateTemplate.")
		if rr := fnum(dig(r, "state", "hazardousRadiationRate")); rr > 0 { // harmful radiation at the surface
			out["radRate"] = rr
			hz = append(hz, "Radiation")
		}
	}
	if len(hz) > 0 {
		out["hazards"] = hz
	}
	return out
}

// copyMap: a shallow copy (a head's database entry keeps its own stats when Regolith's list folds it into a variant)
func copyMap(a map[string]any) map[string]any {
	b := make(map[string]any, len(a))
	for k, v := range a {
		b[k] = v
	}
	return b
}

package live

import (
	"math"
	"strings"
)

// WeaponStats (2026-12-25): the weapons piece of the item database, from the game's own DataCore, for Shipyard's
// damage, Armory's rankings and viewers, and the FPS weapon pages. Ship guns (scitem/ships/weapons) and personal
// weapons (scitem/weapons/fps_weapons), keyed by class name in lower case. Built once per game build
// (/api/gamedata?name=weaponstats).
//
//	n, t, st, sz, g   display name, Type, SubType, size, grade        kind  "ship" or "fps"
//	modes    fire modes [{name, rpm, pellets, mul, heat, charge, smin, smax}] (rpm: shots a minute; charge: seconds; smin/smax: spread)
//	         or a beam {name, beam, bdps, brange, heat}
//	dmg      damage per projectile by type {physical, energy, distortion, thermal, biochemical, stun}
//	alpha    damage per shot (all types, x pellets of the first mode)    dps  alpha x rpm / 60 (first mode)
//	speed, life, range   projectile speed m/s, lifetime s, speed x lifetime m       pen  penetration distance m
//	mag      magazine size (FPS: the magazine item; ship ballistics: the gun's own ammo)
//	regen    energy weapons' capacitor (weaponRegenConsumerParams, plain numbers)
//	heat     heat and overheat (simplifiedHeatParams / connectionParams, plain numbers)
func (s *Source) WeaponStats() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]any{}
	rec := func(ref any) map[string]any { // a referenced record, by its name
		n := str(m(ref)["_name"])
		if n == "" {
			return nil
		}
		i, ok := s.DB.ByName[n]
		if !ok {
			return nil
		}
		return s.DB.Record(i, 8)
	}
	comp := func(r map[string]any, t string) map[string]any {
		for _, c := range arr(r["Components"]) {
			if str(m(c)["_type"]) == t {
				return m(c)
			}
		}
		return nil
	}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		kind := ""
		switch {
		case strings.Contains(f, "/scitem/ships/weapons/"):
			kind = "ship"
		case strings.Contains(f, "/scitem/weapons/fps_weapons/"):
			kind = "fps"
		default:
			continue
		}
		if strings.Contains(f, "/dev/") || strings.HasSuffix(strings.ToLower(f), "_template.xml") {
			continue
		}
		cls := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		r := s.DB.Record(i, 10)
		ad := m(comp(r, "SAttachableComponentParams")["AttachDef"])
		wp := comp(r, "SCItemWeaponComponentParams")
		if ad == nil || wp == nil {
			continue
		}
		e := map[string]any{"cls": cls, "kind": kind, "t": str(ad["Type"]), "st": str(ad["SubType"]), "sz": ad["Size"], "g": ad["Grade"]}
		if nm := strings.TrimSpace(s.Loc(str(m(ad["Localization"])["Name"]))); nm != "" && !strings.Contains(strings.ToUpper(nm), "PLACEHOLDER") {
			e["n"] = nm
		}
		var modes []any
		for _, a := range arr(wp["fireActions"]) {
			if md := fireMode(m(a)); md != nil {
				modes = append(modes, md)
			}
		}
		if len(modes) > 0 {
			e["modes"] = modes
		}
		// ammo: the gun's own container (ship guns), or its magazine item's (FPS)
		ac := comp(r, "SAmmoContainerComponentParams")
		if ac == nil || m(ac["ammoParamsRecord"]) == nil {
			if mg := rec(wp["ammoContainerRecord"]); mg != nil {
				ac = comp(mg, "SAmmoContainerComponentParams")
			}
		}
		if ac != nil {
			if v, _ := fl(ac["maxAmmoCount"]).(float64); v > 0 {
				e["mag"] = v
			}
			if am := rec(ac["ammoParamsRecord"]); am != nil {
				ammoStats(am, e)
			}
		}
		if rg := m(wp["weaponRegenConsumerParams"]); rg != nil {
			e["regen"] = scalars(rg, 0)
		}
		if h := m(wp["connectionParams"]); h != nil {
			if sh := m(h["simplifiedHeatParams"]); sh != nil {
				e["heat"] = scalars(sh, 0)
			}
		}
		// alpha and DPS from the first fire mode (beams: their damage per second)
		if md, ok := firstMap(modes); ok && md["beam"] == true {
			e["dps"], e["range"] = md["bdps"], md["brange"]
		} else if ok {
			if d, ok := e["dmg"].(map[string]any); ok {
				var a float64
				for _, v := range d {
					if f, ok := v.(float64); ok {
						a += f
					}
				}
				pel, _ := md["pellets"].(float64)
				if pel < 1 {
					pel = 1
				}
				mul, _ := md["mul"].(float64)
				if mul == 0 {
					mul = 1
				}
				a *= pel * mul
				e["alpha"] = math.Round(a*100) / 100
				if rpm, _ := md["rpm"].(float64); rpm > 0 {
					e["dps"] = math.Round(a*rpm/60*10) / 10
				}
			}
		}
		out[strings.ToLower(cls)] = e
	}
	return map[string]any{"items": out}
}

func firstMap(a []any) (map[string]any, bool) {
	if len(a) == 0 {
		return nil, false
	}
	x, ok := a[0].(map[string]any)
	return x, ok
}

// fireMode: one fire action's rate, pellets, damage multiplier, heat and spread. Sequences (ship repeaters) give their
// rate as an RPM delay on the first entry, with the shot's own launch parameters inside.
func fireMode(a map[string]any) map[string]any {
	if a == nil {
		return nil
	}
	switch str(a["_type"]) {
	case "SWeaponActionDynamicConditionParams": // energy weapons with a second, conditional action: the default one is the trigger's
		md := fireMode(m(a["defaultWeaponAction"]))
		if md != nil && md["name"] == "" {
			md["name"] = str(a["name"])
		}
		return md
	case "SWeaponActionParallelParams": // several barrels at once (Tripledown): one shot's figures, times the barrels
		w := arr(a["weaponActions"])
		if len(w) == 0 {
			return nil
		}
		md := fireMode(m(w[0]))
		if md != nil {
			p, _ := md["pellets"].(float64)
			if p < 1 {
				p = 1
			}
			md["pellets"] = p * float64(len(w))
			if nm := str(a["name"]); nm != "" {
				md["name"] = nm
			}
		}
		return md
	case "SWeaponActionFireBeamParams": // beams: damage per second, full damage out to a range
		d := 0.0
		for k, v := range m(a["damagePerSecond"]) {
			if f, ok := fl(v).(float64); ok && strings.HasPrefix(k, "Damage") {
				d += f
			}
		}
		if d == 0 {
			return nil
		}
		return map[string]any{"name": "Beam", "beam": true, "bdps": d, "brange": fl(a["fullDamageRange"]), "heat": fl(a["heatPerSecond"])}
	}
	md := map[string]any{"name": str(a["name"])}
	if md["name"] == "" {
		md["name"] = strings.TrimPrefix(str(a["localisedName"]), "@FireMode_")
	}
	if nm, _ := md["name"].(string); strings.HasPrefix(nm, "@") { // @LOC_PLACEHOLDER
		md["name"] = ""
	}
	inner := a
	if rate, ok := fl(a["fireRate"]).(float64); ok && rate > 0 {
		md["rpm"] = rate
	}
	if w := m(a["weaponAction"]); w != nil && len(arr(a["sequenceEntries"])) == 0 { // charged shots (mass drivers, tachyon cannons, the railgun)
		inner = w
		if rate, ok := fl(w["fireRate"]).(float64); ok && rate > 0 {
			md["rpm"] = rate
		}
		if ct, ok := fl(a["chargeTime"]).(float64); ok && ct > 0 {
			md["charge"] = ct
		}
	}
	if se := arr(a["sequenceEntries"]); len(se) > 0 {
		e0 := m(se[0])
		if str(e0["unit"]) == "RPM" {
			if d, ok := fl(e0["delay"]).(float64); ok && d > 0 {
				md["rpm"] = d
			}
		}
		if w := m(e0["weaponAction"]); w != nil {
			inner = w
			if _, ok := md["rpm"]; !ok {
				if rate, ok := fl(w["fireRate"]).(float64); ok && rate > 0 {
					md["rpm"] = rate
				}
			}
		}
	}
	if v, ok := fl(inner["heatPerShot"]).(float64); ok && v > 0 {
		md["heat"] = v
	}
	if lp := m(inner["launchParams"]); lp != nil {
		md["pellets"], md["mul"] = fl(lp["pelletCount"]), fl(lp["damageMultiplier"])
		if sp := m(lp["spreadParams"]); sp != nil {
			md["smin"], md["smax"] = fl(sp["min"]), fl(sp["max"])
		}
	}
	if _, ok := md["rpm"]; !ok {
		return nil
	}
	return md
}

// ammoStats: damage by type, speed, lifetime, range and penetration from an AmmoParams record
func ammoStats(am map[string]any, e map[string]any) {
	pp := m(am["projectileParams"])
	d := map[string]any{}
	for k, v := range m(pp["damage"]) {
		if strings.HasPrefix(k, "Damage") {
			if f, ok := fl(v).(float64); ok && f > 0 {
				d[strings.ToLower(strings.TrimPrefix(k, "Damage"))] = f
			}
		}
	}
	if len(d) > 0 {
		e["dmg"] = d
	}
	sp, _ := fl(am["speed"]).(float64)
	lf, _ := fl(am["lifetime"]).(float64)
	if sp > 0 {
		e["speed"] = sp
	}
	if lf > 0 {
		e["life"] = lf
	}
	if sp > 0 && lf > 0 {
		e["range"] = math.Round(sp * lf)
	}
	if pn, ok := fl(m(pp["penetrationParams"])["basePenetrationDistance"]).(float64); ok && pn > 0 {
		e["pen"] = pn
	}
}

package live

import (
	"math"
	"strings"
)

// ArmorStats (2026-12-25): the armor and clothing piece of the item database, from the game's own DataCore, for
// Outfits (protection, temperature, radiation, signatures, storage) and Item Finder. Every wearable under
// scitem/characters/human (armor, clothing, starwear), keyed by class name in lower case. Built once per game build
// (/api/gamedata?name=armorstats).
//
//	n, t, st, g    display name, Type (Char_Armor_Torso, Char_Clothing_Hat, ...), SubType (Light/Medium/Heavy), grade
//	mass           kg (the item's rigid body)
//	dr             damage multipliers {physical, energy, distortion, thermal, biochemical, stun, impact} (0.6 = 40% less)
//	tmin, tmax     temperature range °C          rad, radr  radiation capacity (REM) and dissipation per second
//	em, ir         signature emission            gf         G-force resistance (0.1 = +10%)
//	scu            storage (SCU)
func (s *Source) ArmorStats() map[string]any {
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
		return s.DB.Record(i, 6)
	}
	r4 := func(v any) any { // plain numbers to 4 places (the game stores 0.6 as 0.6000000238)
		f, ok := fl(v).(float64)
		if !ok {
			return nil
		}
		return math.Round(f*1e4) / 1e4
	}
	drCache := map[string]map[string]any{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "/scitem/characters/human/") || strings.Contains(f, "/dev/") {
			continue
		}
		cls := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		low := strings.ToLower(cls)
		if strings.HasSuffix(low, "_template") {
			continue
		}
		r := s.DB.Record(i, 6)
		e := map[string]any{}
		wear := false
		for _, c0 := range arr(r["Components"]) {
			c := m(c0)
			switch str(c["_type"]) {
			case "SAttachableComponentParams":
				ad := m(c["AttachDef"])
				e["t"], e["st"], e["g"] = str(ad["Type"]), str(ad["SubType"]), ad["Grade"]
				if nm := strings.TrimSpace(s.Loc(str(m(ad["Localization"])["Name"]))); nm != "" && !strings.Contains(strings.ToUpper(nm), "PLACEHOLDER") {
					e["n"] = nm
				}
			case "SEntityPhysicsControllerParams":
				if v, ok := fl(m(c["PhysType"])["Mass"]).(float64); ok && v > 0 {
					e["mass"] = math.Round(v*100) / 100
				}
			case "SCItemClothingParams":
				wear = true
				if t := m(c["TemperatureResistance"]); t != nil {
					e["tmin"], e["tmax"] = r4(t["MinResistance"]), r4(t["MaxResistance"])
				}
				if rr := m(c["RadiationResistance"]); rr != nil {
					e["rad"], e["radr"] = r4(rr["MaximumRadiationCapacity"]), r4(rr["RadiationDissipationRate"])
				}
				if g, ok := fl(m(c["Flight"])["gForceResistance"]).(float64); ok && g != 0 {
					e["gf"] = math.Round(g*1e4) / 1e4
				}
			case "SCItemSuitArmorParams":
				wear = true
				for _, sp := range arr(c["signatureParams"]) {
					v := r4(m(sp)["signatureEmission"])
					switch str(m(sp)["signatureType"]) {
					case "Electromagnetic":
						e["em"] = v
					case "Infrared":
						e["ir"] = v
					}
				}
				if n := str(m(c["damageResistance"])["_name"]); n != "" {
					dr, ok := drCache[n]
					if !ok {
						if mac := rec(c["damageResistance"]); mac != nil {
							dr = map[string]any{}
							res := m(mac["damageResistance"])
							for _, k := range []string{"Physical", "Energy", "Distortion", "Thermal", "Biochemical", "Stun"} {
								if v := r4(m(res[k+"Resistance"])["Multiplier"]); v != nil {
									dr[strings.ToLower(k)] = v
								}
							}
							if v := r4(m(mac["impactForceResistance"])["impactForceResistance"]); v != nil {
								dr["impact"] = v
							}
						}
						drCache[n] = dr
					}
					if len(dr) > 0 {
						e["dr"] = dr
					}
				}
			case "SCItemInventoryContainerComponentParams":
				if ic := rec(c["containerParams"]); ic != nil {
					if u, ok := fl(m(m(ic["inventoryType"])["capacity"])["microSCU"]).(float64); ok && u > 0 {
						e["scu"] = u / 1e6
					}
				}
			}
		}
		t := str(e["t"])
		if !wear || !(strings.HasPrefix(t, "Char_Armor") || strings.HasPrefix(t, "Char_Clothing") || strings.HasPrefix(t, "Char_Accessory")) {
			continue
		}
		e["cls"] = cls
		out[low] = e
	}
	return map[string]any{"items": out}
}

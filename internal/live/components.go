package live

import (
	"math"
	"strings"
)

// ShipParts (Shipyard power simulator, 2026-12-25): the ship-parts piece of the item database, one record per ship item, from the game's own DataCore, so
// Shipyard (and later Armory, Item Finder, Regolith, Outfits) work from game data instead of the Wiki.
// Built once per game build (/api/gamedata?name=shipparts). Keyed by class name in lower case (the Wiki's
// class_name, lower-cased). See claude/power-model-2026-12-25.md for how the fields are used.
//
//	n        display name            t, st   Type, SubType       sz, g   size, grade
//	hp       item health             dist    distortion maximum
//	pw       power pips at full      pmin    minimum fraction when on (min pips = pw*pmin)
//	gen      power pips made (power plants)            cool    coolant made (coolers)
//	dcool    true when it needs coolant (worked out by the game from its power)
//	rng      power steps [[start pips, modifier] low, medium, high]
//	em, ir   nominal signatures at full power
//	heat     heat per power (baselineTemperatureChange)  t2ir    temperatureToIR
//	aim      radar aim assist [min, max] metres
//	sres, sabs  shield resistance / absorption [min, max] for physical, energy, distortion, thermal, biochemical, stun
//	defl     armor deflection by damage type        resm    the item's own damage multipliers (not 1)
//	x        a few type blocks kept as plain numbers (shield, quantum drive, mining laser, armor, ammo)
func (s *Source) ShipParts() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	keep := map[string]string{"SCItemQuantumDriveParams": "qd", "SEntityComponentMiningLaserParams": "mining",
		"SCItemCoolerParams": "cooler", "SCItemPowerPlantParams": "plant", "SCItemLifeSupportParams": "life",
		"SAmmoContainerComponentParams": "ammo", "SCItemMissileRackParams": "rack"}
	out := map[string]any{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "/scitem/ships/") && !strings.Contains(f, "/scitem/vehicles/") {
			continue
		}
		cls := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		low := strings.ToLower(cls)
		if strings.HasSuffix(low, "_template") || strings.Contains(f, "/dev/") {
			continue
		}
		r := s.DB.Record(i, 9)
		cs, _ := r["Components"].([]any)
		e := map[string]any{}
		x := map[string]any{}
		for _, c0 := range cs {
			c := m(c0)
			switch t := str(c["_type"]); t {
			case "SAttachableComponentParams":
				ad := m(c["AttachDef"])
				e["t"], e["st"], e["sz"], e["g"] = str(ad["Type"]), str(ad["SubType"]), ad["Size"], ad["Grade"]
				if nm := strings.TrimSpace(s.Loc(str(m(ad["Localization"])["Name"]))); nm != "" && !strings.Contains(strings.ToUpper(nm), "PLACEHOLDER") {
					e["n"] = nm
				}
			case "SHealthComponentParams":
				e["hp"] = fl(c["Health"])
				if dr := m(c["DamageResistances"]); dr != nil { // the item's own damage multipliers (armor: "self resistance")
					rm := map[string]any{}
					for _, k := range []string{"Physical", "Energy", "Distortion", "Thermal", "Biochemical", "Stun"} {
						if v, ok := fl(m(dr[k+"Resistance"])["Multiplier"]).(float64); ok && v != 1 {
							rm[strings.ToLower(k)] = v
						}
					}
					if len(rm) > 0 {
						e["resm"] = rm
					}
				}
			case "SDistortionParams":
				e["dist"] = fl(c["Maximum"])
			case "ItemResourceComponentParams":
				compRes(c, e)
			case "SEntityPhysicsControllerParams":
				tp := m(m(c["PhysType"])["temperature"])
				for _, h := range arr(m(tp["itemResourceParams"])["stateHeatGenerationValues"]) {
					if str(m(h)["resource"]) == "Power" {
						e["heat"] = fl(m(h)["baselineTemperatureChange"])
					}
				}
				if sp := m(tp["signatureParams"]); sp != nil && sp["enable"] == true {
					e["t2ir"], e["irmin"] = fl(sp["temperatureToIR"]), fl(sp["minimumTemperatureForIR"])
				}
			case "SCItemRadarComponentParams":
				if a := m(c["aimAssist"]); a != nil {
					e["aim"] = []any{fl(a["distanceMinAssignment"]), fl(a["distanceMaxAssignment"])}
				}
			case "SCItemShieldGeneratorParams": // resistance and absorption [min, max] by damage type, plus the plain numbers
				x["shield"] = scalars(c, 0)
				mm := func(v any) []any {
					var o []any
					for _, r := range arr(v) {
						o = append(o, []any{fl(m(r)["Min"]), fl(m(r)["Max"])})
					}
					return o
				}
				e["sres"], e["sabs"] = mm(c["ShieldResistance"]), mm(c["ShieldAbsorption"]) // physical, energy, distortion, thermal, biochemical, stun
			case "SCItemVehicleArmorParams":
				x["armor"] = scalars(c, 0)
				if dv := m(m(c["armorDeflection"])["deflectionValue"]); dv != nil {
					e["defl"] = map[string]any{"physical": fl(dv["DamagePhysical"]), "energy": fl(dv["DamageEnergy"]), "distortion": fl(dv["DamageDistortion"])}
				}
			default:
				if k := keep[t]; k != "" {
					x[k] = scalars(c, 0)
				}
			}
		}
		if e["t"] == nil || skipPart[str(e["t"])] {
			continue
		}
		if len(x) > 0 {
			e["x"] = x
		}
		e["cls"] = cls
		out[low] = e
	}
	return map[string]any{"items": out}
}

// compRes: the item's power, coolant and signature figures from its "Online" state (the first state when there's none)
func compRes(c map[string]any, e map[string]any) {
	sts := arr(c["states"])
	var st map[string]any
	for _, s0 := range sts {
		if str(m(s0)["name"]) == "Online" {
			st = m(s0)
			break
		}
	}
	if st == nil && len(sts) > 0 {
		st = m(sts[0])
	}
	if st == nil {
		return
	}
	for _, d0 := range arr(st["deltas"]) {
		d := m(d0)
		dt := str(d["_type"])
		amt := func(x map[string]any) any {
			a := m(x["resourceAmountPerSecond"])
			if v, ok := a["units"]; ok {
				return fl(v)
			}
			return fl(a["standardResourceUnits"])
		}
		if g := m(d["generation"]); g != nil {
			switch str(g["resource"]) {
			case "Power":
				e["gen"] = amt(g)
			case "Coolant":
				e["cool"] = amt(g)
			case "LifeSupport":
				e["life"] = amt(g)
			}
		}
		if cn := m(d["consumption"]); cn != nil {
			switch str(cn["resource"]) {
			case "Power":
				e["pw"], e["pmin"] = amt(cn), fl(d["minimumConsumptionFraction"])
				if dt == "ItemResourceDeltaConversion" {
					e["conv"] = true
				}
			case "Coolant":
				if d["dynamicAmountOverride"] != nil {
					e["dcool"] = true
				} else if v, _ := amt(cn).(float64); v > 0 {
					e["ncool"] = v
				}
			}
		}
	}
	pr := m(st["powerRanges"])
	var rng []any
	for _, k := range []string{"low", "medium", "high"} {
		p := m(pr[k])
		rng = append(rng, []any{fl(p["start"]), fl(p["modifier"])})
	}
	if len(rng) == 3 {
		e["rng"] = rng
	}
	sg := m(st["signatureParams"])
	if v, _ := fl(m(sg["EMSignature"])["nominalSignature"]).(float64); v > 0 {
		e["em"] = v
	}
	if v, _ := fl(m(sg["IRSignature"])["nominalSignature"]).(float64); v > 0 {
		e["ir"] = v
	}
}

// scalars: a component's numbers and switches, one level of nesting deep (names as the game spells them)
func scalars(c map[string]any, depth int) map[string]any {
	o := map[string]any{}
	for k, v := range c {
		if strings.HasPrefix(k, "_") {
			continue
		}
		switch x := v.(type) {
		case float64:
			if !math.IsInf(x, 0) && !math.IsNaN(x) && math.Abs(x) < 1e30 {
				o[k] = fl(x)
			}
		case int64:
			o[k] = x
		case bool:
			o[k] = x
		case map[string]any:
			if depth < 1 {
				if s := scalars(x, depth+1); len(s) > 0 {
					o[k] = s
				}
			}
		}
	}
	return o
}

// skipPart: item types with nothing for a loadout (seats, screens, doors, paints)
var skipPart = map[string]bool{"Paints": true, "SeatAccess": true, "Seat": true, "Display": true, "SeatDashboard": true, "Door": true,
	"DockingCollar": true, "Usable": true, "Room": true, "Player": true, "AIModule": true, "Misc": true, "UNDEFINED": true, "CargoGrid": true,
	"Cargo": true, "AttachedPart": true, "Elevator": true, "Lightgroup": true, "Light": true}

func arr(v any) []any { x, _ := v.([]any); return x }

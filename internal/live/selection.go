package live

import (
	"regexp"
	"strings"
)

/* The Armory / Shipyard selections by rule (2026-12-06, for 5.0): ship weapons ("wpn"), ship components ("cmp") and
   FPS items ("fps") come from the shipped lists (wsel/csel/fpssel.json, hand-checked on 4.10), plus every item a patch
   adds that the rule below takes. Checked against the shipped lists on 4.10.3 LIVE: the rule takes 443/457 ship
   weapons, 348/354 components and 558/606 FPS items of them (the rest are unnamed variants the lists keep by hand) and
   adds only the bomb racks, salvage heads, the Taurus tractor beam, the Reliant missile caps and the Cutlass Steel door
   gun. On 5.0 PTU it adds the new guns (CF-227 Badger, Omnisky XVIII turret, Attrition turrets), the Starlifter bomb
   racks and the new FPS camo variants.

   Rule: AttachDef Type (and SubType) of the kind, a geometry file, a real English name (not "<= PLACEHOLDER =>"),
   not a test / AI / NPC / template / arena-commander / prison copy, not under a dev folder. */

type selKind struct{ typ, sub, kind string } // sub "" = any

var selKinds = map[string][]selKind{
	"wpn": {{"WeaponGun", "Gun", "gun"}, {"WeaponMining", "Gun", "gun"}, {"TractorBeam", "", "gun"}, {"TowingBeam", "", "gun"}, {"SalvageHead", "", "gun"},
		{"MissileLauncher", "MissileRack", "rack"}, {"WeaponGun", "Rocket", "rack"}, {"GroundVehicleMissileLauncher", "GroundVehicleMissileRack", "rack"},
		{"BombLauncher", "BombRack", "rack"}, {"Missile", "", "missile"}, {"Bomb", "", "missile"}},
	"cmp": {{"PowerPlant", "", "powr"}, {"Cooler", "", "cool"}, {"Radar", "MidRangeRadar", "radr"}, {"Shield", "", "shld"}, {"QuantumDrive", "", "qdrv"}, {"JumpDrive", "", "jdrv"}},
	"fps": {{"WeaponPersonal", "Medium", "gun"}, {"WeaponPersonal", "Small", "gun"}, {"WeaponPersonal", "Large", "gun"}, {"WeaponPersonal", "Gadget", "gun"},
		{"WeaponAttachment", "Magazine", "mag"}, {"WeaponAttachment", "Missile", "mag"}, {"AmmoBox", "Magazine", "mag"},
		{"WeaponAttachment", "IronSight", "attach"}, {"WeaponAttachment", "Barrel", "attach"}, {"WeaponAttachment", "BottomAttachment", "attach"}, {"WeaponAttachment", "Utility", "attach"},
		// carried on the armour (Interlink's On foot hologram and fleet figures, 12-19): grenades, and medpens and oxypens
		// (FPS_Consumable, taken by name below: the type also covers food and drink). Kind "gear": not guns for Armory.
		{"WeaponPersonal", "Grenade", "gear"},
		// (12-25) knives, holstered on the armour (Fleet's and On foot's figures asked for them and got nothing)
		{"WeaponPersonal", "Knife", "gear"}},
}

var reSelPen = regexp.MustCompile(`(?i)medpen|oxypen|oxygen|heal`)

var reSelBad = regexp.MustCompile(`(?i)test|_ai_|(^|_)ai(_|$)|_npc|npc_|template|dummy|_fake|placeholder|_ea_|prison|fps_balance|^carryable_|_tutorial|_unmanned`)

// SelRule: class -> [kind, geometry, uuid] for every item the rule takes for pre (wpn, cmp, fps).
func (s *Source) SelRule(pre string) map[string][3]string {
	ks := selKinds[pre]
	if ks == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string][3]string{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "/scitem/") || strings.Contains(f, "/dev/") {
			continue
		}
		c := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		if reSelBad.MatchString(c) {
			continue
		}
		r := s.DB.Record(i, 4)
		cs, _ := r["Components"].([]any)
		var ad map[string]any
		geo := ""
		for _, x := range cs {
			switch str(m(x)["_type"]) {
			case "SAttachableComponentParams":
				ad = m(m(x)["AttachDef"])
			case "SGeometryResourceParams":
				geo = strings.ReplaceAll(str(m(m(m(m(x)["Geometry"])["Geometry"])["Geometry"])["path"]), "\\", "/")
			}
		}
		if ad == nil || geo == "" {
			continue
		}
		kind := ""
		for _, k := range ks {
			if str(ad["Type"]) == k.typ && (k.sub == "" || strings.EqualFold(str(ad["SubType"]), k.sub)) {
				kind = k.kind
				break
			}
		}
		if kind == "" && pre == "fps" && str(ad["Type"]) == "FPS_Consumable" && reSelPen.MatchString(c) {
			kind = "gear"
		}
		if kind == "" {
			continue
		}
		nm := s.Loc(str(m(ad["Localization"])["Name"]))
		if nm == "" || strings.Contains(strings.ToUpper(nm), "PLACEHOLDER") {
			continue
		}
		out[c] = [3]string{kind, geo, str(r["_guid"])}
	}
	return out
}

/*
Cockpit picks (2026-12-06): the seats and dashboards drawn with the ship model so the cockpit isn't empty behind

	the canopy. cockpit_sel.json lists them for the ships of 2.4.1 (with their relays, self-destructs and seat trims);
	any other ship (the F8 Lightning, the Nox, Storm, Skylark… and whatever a patch adds) takes its top-level seats and
	dashboards by rule. On the listed ships the rule finds 224 of their 322 pairs and nothing else: the rest are relays,
	self-destruct units and seat trims.
*/
var (
	reCockpitPort  = regexp.MustCompile(`(?i)^hardpoint_((seat|dashboard|seatdashboard)_?(pilot|copilot|co_pilot|driver)?|(pilot|copilot|co_pilot|driver)_(seat|dashboard)|seat_dashboard)$`)
	reCockpitItem  = regexp.MustCompile(`(?i)seat|dashboard`)
	reCockpitNever = regexp.MustCompile(`(?i)access|bed|chair`)
)

// cockpit: the [port, item] pairs drawn in the ship model's cockpit (the list, else the rule)
func (s *Source) cockpit(id string) [][2]string {
	if v, ok := s.Cockpit[id]; ok {
		return v
	}
	var out [][2]string
	es, _ := m(s.Info(id)["loadout"])["entries"].([]any)
	for _, x := range es {
		e := m(x)
		c, pn := cls(e), str(e["itemPortName"])
		if c != "" && reCockpitPort.MatchString(pn) && reCockpitItem.MatchString(c) && !reCockpitNever.MatchString(c) && !reCockpitNever.MatchString(pn) {
			out = append(out, [2]string{pn, c})
		}
	}
	return out
}

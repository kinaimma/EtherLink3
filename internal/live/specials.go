package live

// Door/lift "specials" by rule (Ether Link 3.0.0): the openings that get a button of their own besides Open all,
// worked out from the game data so a new ship gets them without a review. gamedata/live/openings.json stays as the
// reviewed overrides: a ship it lists keeps exactly those.
//
//   - hull specials: hull clips that open or deploy something (the same verbs Open all looks for) but that Open all
//     leaves out because they aren't doors, ramps, lifts or panels: shields, outriggers, legs, grinders, turbines,
//     cockpits, fins, kickstands, stairs, armour windows… Landing gear, wings, thrusters (their own animations),
//     lockers, racks and the like, weapons' own clips and the clips that only close or idle stay out.
//   - item specials: door items fitted to the ship that its door controller skips (IsIgnoredByDoorController:
//     blast shields, cargo armour, docking ports) and that have an open clip. Lift doors are left to their lift.
//
// Labels come from the clip or item name, with the ship's and maker's own words taken out ("anvl_centurion_
// outrigger_deploy" → "Outrigger", "Door_Ship_Exterior_ANVL_Carrack_Blastshield" → "Blast shield").

import (
	"regexp"
	"sort"
	"strings"
)

var (
	reSpecSkip = regexp.MustCompile(`(landing|(^|_)gear|lg_|^lg|vtol|wing|thruster|nacelle|_flight|locker|gunrack|gun_rack|component_case|cabinet|drawer|fridge|storage|inventory|wardrobe|weapon_rack|fuel|headlight|airbrake|intake|stabilizer|missile|torpedo|bomb|(^|_)gun(_|$)|tractor|scanner|seat|bed|toilet|shower|sink|screen|monitor|light|mfd|joystick|throttle|pedal|dash|console|interior|int_|_int$|debris|cargo_grid|crate)`)
	// the kinds of moving part the reviewed list gives a button (an allow-list: a new ship's turret, rack or hatch
	// stays out rather than crowding the buttons)
	reSpecKind = regexp.MustCompile(`(^|_)(shield|shields|blast|blastshield|armou?r|armourwindow|window|windshield|outrigger|legs?|cockpit|glass|grinder|cargo|cargorack|arms|mechanism|array|fin|cannons|kickstand|turbines?|steps?|stairs|blades?|cowling|docking)(_|$)`)
	reSpecNot  = regexp.MustCompile(`(turret|weapon|rack|engineering|component|compdoor|cool|laser|hed_|fuel|eva|wallunit|emp(_|$)|prison|escape|table|steering|wheel|engine|salvage|tool|drop_station|collar|module|refill|ret_)`)
	reVerbTok  = regexp.MustCompile(`^(open|deploy|extend|opendeploy|opened|extended|lower|down|door|left|right|l|r|a|b|c|\d+)$`)
	reMakerTok = regexp.MustCompile(`^(aegs|anvl|argo|banu|cnou|crus|drak|espr|gama|grin|krig|misc|mrai|orig|rsi|tmbl|vncl|xian|xnaa)$`)
	reDoorTok  = regexp.MustCompile(`^(door|ship|exterior|interior|rn|noroomconnector|roomconnector|breachable|openclose|ip|portal)$`)
	wordFix    = map[string]string{"blastshield": "blast shield", "armourwindow": "armour window", "armorwindow": "armour window",
		"entrancehatch": "entrance hatch", "cargorack": "cargo rack", "sat": "satellite", "mk5": "", "lx": "", "mx": ""}
)

// specLabel: words for a clip or item name without the ship's, the maker's and the verbs' tokens.
func specLabel(id, name string, drop *regexp.Regexp) string {
	own := map[string]bool{}
	for _, t := range strings.Split(strings.ToLower(id), "_") {
		own[t] = true
	}
	var words []string
	for _, t := range strings.Split(strings.ToLower(name), "_") {
		if t == "" || own[t] || reMakerTok.MatchString(t) || reVerbTok.MatchString(t) || (drop != nil && drop.MatchString(t)) {
			continue
		}
		if f, ok := wordFix[t]; ok {
			t = f
		}
		if t != "" {
			words = append(words, t)
		}
	}
	l := strings.Join(words, " ")
	if l == "" {
		return ""
	}
	return strings.ToUpper(l[:1]) + l[1:]
}

// ruleSpecials: the specials the game data gives a ship (see the top of this file).
func (s *Source) ruleSpecials(id string) []Special {
	if v, ok := s.ruleSpec[id]; ok {
		return v
	}
	var out []Special
	seen := map[string]bool{}
	add := func(sp Special) {
		k := sp.Model + "|" + sp.Open
		if sp.Label == "" || seen[k] {
			return
		}
		seen[k] = true
		if sp.Model == "hull" { // a left/right pair (X1 fins, Salvation steps…) shares one button
			for i := range out {
				if out[i].Model == "hull" && out[i].Label == sp.Label {
					out[i].Also = append(out[i].Also, sp.Open)
					return
				}
			}
		}
		out = append(out, sp)
	}
	geo := str(s.Info(id)["geo"])
	if geo != "" && !strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		cl := s.clipsOf(geo)
		inAll := map[string]bool{}
		for _, c := range hullOpenAll(id, cl) {
			inAll[c.base] = true
		}
		toks := map[string]bool{}
		for _, t := range strings.Split(strings.ToLower(id), "_") {
			toks[t] = true
		}
		for _, c := range cl {
			if inAll[c.base] || !reOpenVerb.MatchString(c.base) || reNoOpen.MatchString(c.base) {
				continue
			}
			var hay []string
			for _, t := range strings.Split(c.base, "_") {
				if !toks[t] {
					hay = append(hay, t)
				}
			}
			h := strings.Join(hay, "_")
			bare := c.base == "deploy" || c.base == "open" // the hull's one deploy clip (Gladius: wings and gear doors)
			if !bare && (reSpecSkip.MatchString(h) || reSpecNot.MatchString(h) || !reSpecKind.MatchString(h)) {
				continue
			}
			lb := specLabel(id, c.base, nil)
			if lb == "" {
				lb = strings.ToUpper(c.base[:1]) + c.base[1:]
			}
			add(Special{Ships: []string{id}, Label: lb, Model: "hull", Open: c.base})
		}
	}
	if lo := m(s.Info(id)["loadout"]); lo != nil {
		flat := map[string]string{}
		flatLoadout(lo, flat, "")
		var classes []string
		for _, c := range flat {
			classes = append(classes, c)
		}
		sort.Strings(classes)
		for _, c := range classes {
			lc := strings.ToLower(c)
			if c == "" || seen["item:"+c] || s.skipTop(c) || reLiftItem.MatchString(c) || !reSpecKind.MatchString(lc) || reSpecNot.MatchString(lc) || s.doorOf(c) != skipDoor {
				continue
			}
			seen["item:"+c] = true
			ig := str(s.Info(c)["geo"])
			if ig == "" || strings.HasSuffix(strings.ToLower(ig), ".cdf") {
				continue
			}
			cl := s.clipsOf(ig)
			if oc := openClip(cl); oc != nil {
				add(Special{Ships: []string{id}, Label: specLabel(id, c, reDoorTok), Model: c, Open: oc.base})
			}
		}
	}
	if s.ruleSpec == nil {
		s.ruleSpec = map[string][]Special{}
	}
	s.ruleSpec[id] = out
	return out
}

// hasHand: openings.json lists the ship.
func (s *Source) hasHand(id string) bool {
	for _, sp := range s.Specials {
		for _, sh := range sp.Ships {
			if sh == id {
				return true
			}
		}
	}
	return false
}

// specialsFor: a ship's specials: the reviewed ones when openings.json lists the ship, else the rule's.
func (s *Source) specialsFor(id string) []Special {
	var hand []Special
	for _, sp := range s.Specials {
		for _, sh := range sp.Ships {
			if sh == id {
				hand = append(hand, sp)
				break
			}
		}
	}
	if len(hand) > 0 {
		return hand
	}
	return s.ruleSpecials(id)
}

// SpecialsCheck (tools): per ship, the reviewed specials and the rule's, as "model|clip|label".
func (s *Source) SpecialsCheck(id string) (hand, rule []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, sp := range s.Specials {
		for _, sh := range sp.Ships {
			if sh == id {
				hand = append(hand, sp.Model+"|"+strings.ToLower(sp.Open)+"|"+sp.Label)
			}
		}
	}
	for _, sp := range s.ruleSpecials(id) {
		rule = append(rule, sp.Model+"|"+sp.Open+"|"+sp.Label)
	}
	return hand, rule
}

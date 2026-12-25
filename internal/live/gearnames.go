package live

import "strings"

// GearNames (Interlink On foot, 2026-12-19): the names Game.log's AttachmentReceived lines need. Game.log names an
// item by its class; this maps each personal item's class (lower case) to [display name, kind]:
// helmet / core / arms / legs / undersuit / backpack, rifle / pistol / … (weapon sub type), tool, medpen, oxypen,
// grenade, other. Built once per game build (/api/gamedata?name=gearnames). A weapon in hand adds a third: its stance,
// as the game's own animation database for it tags its fragments: stocked (rifles), pistol, shouldered (launchers),
// heavyhip (the Vendetta, superheavy armour), so the figure takes the game's stance for it (KinaImma 12-20).
func (s *Source) GearNames() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	armor := map[string]string{"Char_Armor_Helmet": "helmet", "Char_Armor_Torso": "core", "Char_Armor_Arms": "arms", "Char_Armor_Legs": "legs",
		"Char_Armor_Undersuit": "undersuit", "Char_Armor_Backpack": "backpack"}
	out := map[string]any{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "/scitem/") || strings.Contains(f, "/dev/") {
			continue
		}
		r := s.DB.Record(i, 3)
		cs, _ := r["Components"].([]any)
		var ad map[string]any
		for _, x := range cs {
			if str(m(x)["_type"]) == "SAttachableComponentParams" {
				ad = m(m(x)["AttachDef"])
				break
			}
		}
		if ad == nil {
			continue
		}
		typ, sub := str(ad["Type"]), strings.ToLower(str(ad["SubType"]))
		kind := armor[typ]
		switch {
		case kind != "":
		case typ == "WeaponPersonal" && sub == "grenade":
			kind = "grenade"
		case typ == "WeaponPersonal" && (sub == "gadget" || sub == "utility" || sub == "tool"):
			kind = "tool"
		case typ == "WeaponPersonal":
			kind = sub
			if kind == "" || kind == "undefined" {
				kind = "weapon"
			}
		case typ == "FPS_Consumable" || typ == "Gadget" || typ == "Light" || strings.HasPrefix(typ, "Char_Clothing"):
			c := strings.ToLower(strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition."))
			switch {
			case strings.Contains(c, "oxygen") || strings.Contains(c, "oxypen"):
				kind = "oxypen"
			case typ == "FPS_Consumable" && (strings.Contains(c, "heal") || strings.Contains(c, "medpen")):
				kind = "medpen"
			case typ == "Gadget":
				kind = "tool"
			default:
				kind = "other"
			}
		default:
			continue
		}
		nm := strings.TrimSpace(s.Loc(str(m(ad["Localization"])["Name"])))
		if nm == "" || strings.Contains(strings.ToUpper(nm), "PLACEHOLDER") {
			continue
		}
		e := []string{nm, kind}
		if typ == "WeaponPersonal" && kind != "grenade" {
			if h := s.weaponHold(s.DB.Record(i, 16)); h != "" {
				e = append(e, h)
			}
		}
		out[strings.ToLower(strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition."))] = e
	}
	return map[string]any{"items": out}
}

// weaponHold: the stance a weapon's player animation database (its enslavementAnimationDatabase) tags most of its
// fragments with; heavyhip wins outright (the Vendetta's database is tagged that way throughout)
func (s *Source) weaponHold(rec map[string]any) string {
	adb := findStr(rec, "enslavementAnimationDatabase", 0)
	if adb == "" {
		return ""
	}
	if s.holds == nil {
		s.holds = map[string]string{}
	}
	if h, ok := s.holds[adb]; ok {
		return h
	}
	h := ""
	if b := s.read(adb); b != nil {
		x := strings.ToLower(string(b))
		best := 0
		for _, t := range []string{"heavyhip", "shouldered", "stocked", "pistol"} {
			n := tagCount(x, t)
			if t == "heavyhip" && n > 0 {
				h = t
				break
			}
			if n > best {
				best, h = n, t
			}
		}
	}
	s.holds[adb] = h
	return h
}

// findStr: the first string value of a key anywhere in a record
func findStr(v any, key string, depth int) string {
	if depth > 14 {
		return ""
	}
	switch x := v.(type) {
	case map[string]any:
		if sv, ok := x[key].(string); ok && sv != "" {
			return sv
		}
		for _, c := range x {
			if r := findStr(c, key, depth+1); r != "" {
				return r
			}
		}
	case []any:
		for _, c := range x {
			if r := findStr(c, key, depth+1); r != "" {
				return r
			}
		}
	}
	return ""
}

// tagCount: how often t stands as a whole tag in a fragment's tag list ("x+t", "t+x"), in text or binary XML
func tagCount(x, t string) int {
	n := 0
	for i := 0; ; {
		j := strings.Index(x[i:], t)
		if j < 0 {
			return n
		}
		a, b := i+j, i+j+len(t)
		before, after := byte(0), byte(0)
		if a > 0 {
			before = x[a-1]
		}
		if b < len(x) {
			after = x[b]
		}
		word := func(c byte) bool { return c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' }
		if (before == '+' || after == '+') && !word(before) && !word(after) {
			n++
		}
		i = b
	}
}

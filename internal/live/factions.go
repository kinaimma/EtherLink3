package live

// Factions and reputation from the game files (Ether Link 3), for the Factions page. A port of
// SCUnpacked/tools/factions_build.py, with the same output:
//
//	{"scopes":   {"<id>": {"name", "key", "ceiling", "desc", "ranks": [{"id", "name", "min", "icon", "perk", "gated", "drift", "driftHours"}]}},
//	 "factions": [{"id", "guid", "name", "logo", "info", "primary", "scopes", "allied", "hostile", "missions"}],
//	 "missions": [{"t", "ts", "g", "id", "r": [[factionIdx, scopeId, amount, outcome]]}],
//	 "contracts": [{"t", "ts", "f", "s", "min", "max", "r", "calc", "loc", "time", "type"}]}
//
// Records read:
//   - SReputationScopeParams: a career ladder (standingMap → SReputationStandingParams ranks).
//   - SReputationContextUI: a faction's primary scope and its other scopes.
//   - FactionReputation: name, logo, info from propertiesBB, allied/hostile standings.
//   - MissionBrokerEntry.missionResultReputationRewards: one list per EMissionResult.
//   - ContractGenerator → handlers → contracts: career contracts with fixed (LegacyReputation) or worked-out
//     (CalculatedReputation) rewards, standing gates, locality and time.
//
// Titles with ~mission(Token|Tag) placeholders are expanded from the contract's own property overrides
// (StringHash options, Organization string variants by tag); the rest stay as written.

import (
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

// missionResults: EMissionResult in enum order (the reward lists follow it).
var missionResults = []string{"Completed", "InProgress", "Failed", "Abandoned", "Withdrawn"}

var reMissionTok = regexp.MustCompile(`~mission\(([^)|]+)(?:\|([^)]+))?\)`)

func recID(name string) string {
	if _, after, ok := strings.Cut(name, "."); ok {
		return after
	}
	return name
}

func refG(v any) string {
	g := strings.ToLower(str(m(v)["_ref"]))
	if g == "00000000-0000-0000-0000-000000000000" {
		return ""
	}
	return g
}

// Factions builds the Factions page data from DataCore and global.ini.
func (s *Source) Factions() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.DB
	// "@key" → English, "" for placeholders (as factions_build.py's L)
	L := func(v any, fallback string) string {
		key := str(v)
		if key == "" {
			return fallback
		}
		if !strings.HasPrefix(key, "@") {
			return key
		}
		lk := strings.ToLower(key)
		if lk == "@loc_placeholder" || lk == "@blank_space" || lk == "@loc_empty" {
			return fallback
		}
		t := s.Loc(key)
		tt := strings.TrimSpace(t)
		if tt == "" || tt == "-" || strings.Contains(strings.ToLower(t), "placeholder") {
			return fallback
		}
		return strings.TrimSpace(strings.ReplaceAll(t, `\n`, "\n"))
	}
	byStruct := map[string][]int{}
	for i, r := range db.Records {
		sn := db.SName[r.Struct]
		switch sn {
		case "SReputationScopeParams", "SReputationContextUI", "FactionReputation", "SReputationRewardAmount",
			"MissionOrganization", "MissionBrokerEntry", "ContractGenerator":
			byStruct[sn] = append(byStruct[sn], i)
		}
	}
	rec := func(g string, d int) map[string]any {
		if g == "" {
			return nil
		}
		if i, ok := db.ByGUID[g]; ok {
			return db.Record(i, d)
		}
		return nil
	}
	guidOf := func(i int) string { return strings.ToLower(db.Records[i].GUID) }

	// ---- scopes and ranks
	scopes := map[string]map[string]any{}
	scopeBy := map[string]string{}
	for _, i := range byStruct["SReputationScopeParams"] {
		v := db.Record(i, 1)
		sid := recID(db.RecordName(i))
		sm := m(v["standingMap"])
		var ranks []map[string]any
		sts, _ := sm["standings"].([]any)
		for _, st := range sts {
			x := rec(refG(st), 0)
			if x == nil {
				continue
			}
			ranks = append(ranks, map[string]any{"id": recID(str(x["_record"])), "name": L(x["displayName"], str(x["name"])),
				"min": numOr0(x["minReputation"]), "icon": strings.ReplaceAll(str(x["icon"]), `\`, "/"),
				"perk": L(x["perkDescription"], ""), "gated": x["gated"] == true,
				"drift": numOr0(x["driftReputation"]), "driftHours": numOr0(x["driftTimeHours"])})
		}
		sort.SliceStable(ranks, func(a, b int) bool { return fnum(ranks[a]["min"]) < fnum(ranks[b]["min"]) })
		key := str(v["scopeName"])
		if key == "" {
			key = sid
		}
		scopes[sid] = map[string]any{"name": L(v["displayName"], key), "key": key, "ceiling": numOr0(sm["reputationCeiling"]),
			"desc": L(v["description"], ""), "ranks": orEmpty(ranks)}
		scopeBy[guidOf(i)] = sid
	}

	// ---- factions
	type ctx struct {
		primary string
		scopes  []string
	}
	contexts := map[string]ctx{}
	for _, i := range byStruct["SReputationContextUI"] {
		v := db.Record(i, 2)
		c := ctx{primary: scopeBy[refG(m(v["primaryScopeContext"])["scope"])]}
		lst, _ := v["scopeContextList"].([]any)
		for _, x := range lst {
			if sid, ok := scopeBy[refG(m(x)["scope"])]; ok {
				c.scopes = append(c.scopes, sid)
			}
		}
		contexts[guidOf(i)] = c
	}
	var factions []map[string]any
	fidx := map[string]int{}
	fscopes := [][]string{}
	fprim := []string{}
	for _, i := range byStruct["FactionReputation"] {
		v := db.Record(i, 2)
		info := map[string]any{}
		pbb, _ := v["propertiesBB"].([]any)
		for _, p := range pbb {
			pm := m(p)
			k := strings.ToLower(strings.ReplaceAll(str(pm["name"]), "entity", ""))
			val := m(pm["dynamicProperty"])["value"]
			if k == "" || val == nil {
				continue
			}
			if sv, ok := val.(string); ok {
				if t := L(sv, ""); t != "" {
					info[k] = t
				}
			} else {
				info[k] = val
			}
		}
		c := contexts[refG(v["reputationContextPropertiesUI"])]
		pair := func(key string) any {
			hp := m(v[key])
			sid := scopeBy[refG(hp["scope"])]
			st := rec(refG(hp["standing"]), 0)
			if sid == "" || st == nil {
				return nil
			}
			return []any{sid, recID(str(st["_record"]))}
		}
		fid := strings.Replace(recID(db.RecordName(i)), "FactionReputation_", "", 1)
		fidx[guidOf(i)] = len(factions)
		fscopes = append(fscopes, append([]string{}, c.scopes...))
		fprim = append(fprim, c.primary)
		f := map[string]any{"id": fid, "guid": guidOf(i), "name": L(v["displayName"], strings.ReplaceAll(fid, "_", " ")),
			"logo": strings.ReplaceAll(str(v["logo"]), `\`, "/"), "info": info, "allied": pair("alliedParams"), "hostile": pair("hostilityParams")}
		if c.primary != "" {
			f["primary"] = c.primary
		} else {
			f["primary"] = nil
		}
		factions = append(factions, f)
	}
	addScope := func(fi int, sc string) {
		if sc == fprim[fi] {
			return
		}
		for _, x := range fscopes[fi] {
			if x == sc {
				return
			}
		}
		fscopes[fi] = append(fscopes[fi], sc)
	}

	// ---- mission rewards
	amounts := map[string]float64{}
	for _, i := range byStruct["SReputationRewardAmount"] {
		amounts[guidOf(i)] = fnum(db.Record(i, 0)["reputationAmount"])
	}
	org := map[string]map[string][]string{}
	for _, i := range byStruct["MissionOrganization"] {
		v := db.Record(i, 2)
		vars := map[string][]string{}
		vs, _ := m(v["stringVariants"])["variants"].([]any)
		for _, x := range vs {
			xm := m(x)
			tag := strings.ToLower(strings.TrimLeft(str(xm["tag"]), "#"))
			if t := L(xm["string"], ""); tag != "" && t != "" {
				vars[tag] = append(vars[tag], t)
			}
		}
		org[guidOf(i)] = vars
	}
	tokenOptions := func(tok, sub string, props []any) []string {
		for _, p := range props {
			pm := m(p)
			if pm == nil || str(pm["extendedTextToken"]) != tok {
				continue
			}
			val := m(pm["value"])
			t := str(val["_type"])
			if strings.HasSuffix(t, "StringHash") {
				var out []string
				os, _ := val["options"].([]any)
				for _, o := range os {
					if x := L(m(o)["textId"], ""); x != "" {
						out = append(out, x)
					}
				}
				return out
			}
			if strings.HasSuffix(t, "Organization") && sub != "" {
				var out []string
				mcs, _ := val["matchConditions"].([]any)
				for _, mc := range mcs {
					os, _ := m(mc)["organizations"].([]any)
					for _, o := range os {
						out = append(out, org[refG(o)][strings.ToLower(sub)]...)
					}
				}
				return out
			}
			return nil
		}
		return nil
	}
	expand := func(title string, props []any) []string {
		outs := []string{title}
		for _, mt := range reMissionTok.FindAllStringSubmatch(title, -1) {
			opts := tokenOptions(mt[1], mt[2], props)
			if len(opts) == 0 {
				continue
			}
			var nxt []string
			seen := map[string]bool{}
			for _, t := range outs {
				for _, o := range opts {
					x := strings.Replace(t, mt[0], o, 1)
					if !seen[x] {
						seen[x] = true
						nxt = append(nxt, x)
					}
				}
			}
			if len(nxt) > 60 {
				nxt = nxt[:60]
			}
			outs = nxt
		}
		return outs
	}
	per := map[[2]any]int{}
	var missions []map[string]any
	seenM := map[string]bool{}
	for _, i := range byStruct["MissionBrokerEntry"] {
		v := db.Record(i, 3)
		if v["notForRelease"] == true {
			continue
		}
		var rw [][]any
		lists, _ := v["missionResultReputationRewards"].([]any)
		for k, lst := range lists {
			as, _ := m(lst)["reputationAmounts"].([]any)
			for _, a := range as {
				am := m(a)
				fi, okF := fidx[refG(am["factionReputation"])]
				sc, okS := scopeBy[refG(am["reputationScope"])]
				if !okF || !okS {
					continue
				}
				if amt := amounts[refG(am["reward"])]; amt != 0 {
					out := "?"
					if k < len(missionResults) {
						out = missionResults[k]
					}
					rw = append(rw, []any{fi, sc, amt, out})
				}
			}
		}
		if len(rw) == 0 {
			continue
		}
		title := L(v["title"], "")
		if title == "" {
			title = str(v["playerFacingDebugName"])
		}
		if title == "" {
			continue
		}
		jk, _ := json.Marshal(rw)
		key := title + "|" + string(jk)
		if seenM[key] {
			continue
		}
		seenM[key] = true
		mi := map[string]any{"t": title, "g": L(v["missionGiver"], ""), "id": guidOf(i), "r": rw}
		props, _ := v["properties"].([]any)
		if ts := expand(title, props); len(ts) != 1 || ts[0] != title {
			mi["ts"] = ts
		}
		missions = append(missions, mi)
		for _, r := range rw {
			fi, sc := r[0].(int), r[1].(string)
			per[[2]any{fi, sc}]++
			addScope(fi, sc)
		}
	}

	// ---- generated contracts (career ladders)
	paramsOf := func(objs ...map[string]any) (map[string]any, []any) {
		strs := map[string]any{}
		var props []any
		for _, o := range objs {
			if o == nil {
				continue
			}
			ss, _ := o["stringParamOverrides"].([]any)
			for _, x := range ss {
				if xm := m(x); str(xm["param"]) != "" {
					strs[str(xm["param"])] = xm["value"]
				}
			}
			ps, _ := o["propertyOverrides"].([]any)
			var np []any
			for _, p := range ps {
				if m(p) != nil {
					np = append(np, p)
				}
			}
			props = append(np, props...)
		}
		return strs, props
	}
	standingID := func(r any) any {
		x := rec(refG(r), 0)
		if x == nil {
			return nil
		}
		return recID(str(x["_record"]))
	}
	var contracts []map[string]any
	seenC := map[string]bool{}
	for _, gi := range byStruct["ContractGenerator"] {
		gv := db.Record(gi, 6)
		hs, _ := gv["generators"].([]any)
		for _, hh := range hs {
			h := m(hh)
			if h == nil || h["notForRelease"] == true || h["workInProgress"] == true {
				continue
			}
			hf, hsc := refG(h["factionReputation"]), refG(h["reputationScope"])
			var lst []any
			for _, k := range []string{"introContracts", "contracts", "serviceBeaconContracts"} {
				x, _ := h[k].([]any)
				lst = append(lst, x...)
			}
			for _, cc := range lst {
				c := m(cc)
				if c == nil || c["notForRelease"] == true {
					continue
				}
				tpl := rec(refG(c["template"]), 3)
				strs, props := paramsOf(m(tpl["contractParams"]), m(h["contractParams"]), m(c["paramOverrides"]))
				title := L(strs["Title"], "")
				if title == "" {
					continue
				}
				if ct := L(strs["Contractor"], ""); ct != "" {
					title = strings.ReplaceAll(title, "~mission(Contractor)", ct)
				}
				var rw, calc [][]any
				res, _ := m(c["contractResults"])["contractResults"].([]any)
				if len(res) == 0 {
					res, _ = m(tpl["contractResults"])["contractResults"].([]any)
				}
				fi, okF := fidx[hf]
				sc := scopeBy[hsc]
				for _, r := range res {
					rm := m(r)
					if rm == nil {
						continue
					}
					var outs []string
					mrs, _ := rm["missionResults"].([]any)
					for k, on := range mrs {
						if on == true && k < len(missionResults) {
							outs = append(outs, missionResults[k])
						}
					}
					switch str(rm["_type"]) {
					case "ContractResult_LegacyReputation":
						a := m(rm["contractResultReputationAmounts"])
						f2, ok2 := fidx[refG(a["factionReputation"])]
						if !ok2 {
							f2, ok2 = fi, okF
						}
						s2 := scopeBy[refG(a["reputationScope"])]
						if s2 == "" {
							s2 = sc
						}
						if v := amounts[refG(a["reward"])]; ok2 && s2 != "" && v != 0 {
							for _, o := range outs {
								rw = append(rw, []any{f2, s2, v, o})
							}
						}
					case "ContractResult_CalculatedReputation":
						f2, ok2 := fidx[refG(rm["factionReputation"])]
						if !ok2 {
							f2, ok2 = fi, okF
						}
						s2 := scopeBy[refG(rm["reputationScope"])]
						if s2 == "" {
							s2 = sc
						}
						if ok2 && s2 != "" {
							calc = append(calc, []any{f2, s2})
						}
					}
				}
				if !okF || sc == "" {
					switch {
					case len(rw) > 0:
						fi, sc, okF = rw[0][0].(int), rw[0][1].(string), true
					case len(calc) > 0:
						fi, sc, okF = calc[0][0].(int), calc[0][1].(string), true
					default:
						continue
					}
				}
				var loc any
				pres, _ := c["additionalPrerequisites"].([]any)
				for _, p := range pres {
					la := m(m(p)["localityAvailable"])
					if refG(la) != "" {
						loc = recID(str(la["_name"]))
					}
				}
				cr := m(c["contractResults"])
				if cr == nil {
					cr = m(tpl["contractResults"])
				}
				var tm any
				if t := fnum(cr["timeToComplete"]); t != 0 {
					tm = cr["timeToComplete"]
				}
				var typ any
				if t := recID(str(m(m(h["contractParams"])["missionTypeOverride"])["_name"])); t != "" {
					typ = t
				}
				item := map[string]any{"t": title, "f": fi, "s": sc, "min": standingID(c["minStanding"]), "max": standingID(c["maxStanding"]),
					"r": rw, "calc": calc, "loc": loc, "time": tm, "type": typ}
				if ts := expand(title, props); len(ts) != 1 || ts[0] != title {
					item["ts"] = ts
				}
				kb, _ := json.Marshal([]any{title, fi, sc, item["min"], item["max"], rw, calc, loc})
				if seenC[string(kb)] {
					continue
				}
				seenC[string(kb)] = true
				for k, x := range item { // as the Python: drop empty values
					switch y := x.(type) {
					case nil:
						delete(item, k)
					case [][]any:
						if len(y) == 0 {
							delete(item, k)
						}
					}
				}
				contracts = append(contracts, item)
				addScope(fi, sc)
				per[[2]any{fi, sc}]++
			}
		}
	}

	used := map[string]bool{}
	for fi, f := range factions {
		n := 0
		for k, c := range per {
			if k[0].(int) == fi {
				n += c
			}
		}
		f["missions"] = n
		f["scopes"] = orEmptyS(fscopes[fi])
		if fprim[fi] != "" {
			used[fprim[fi]] = true
		}
		for _, x := range fscopes[fi] {
			used[x] = true
		}
	}
	for _, mi := range missions {
		for _, r := range mi["r"].([][]any) {
			used[r[1].(string)] = true
		}
	}
	for _, c := range contracts {
		used[str(c["s"])] = true
	}
	sc := map[string]any{}
	for k, v := range scopes {
		if used[k] {
			sc[k] = v
		}
	}
	return map[string]any{"scopes": sc, "factions": factions, "missions": missions, "contracts": contracts}
}

func numOr0(v any) any {
	if v == nil {
		return 0
	}
	return v
}

func orEmpty(x []map[string]any) []map[string]any {
	if x == nil {
		return []map[string]any{}
	}
	return x
}

func orEmptyS(x []string) []string {
	if x == nil {
		return []string{}
	}
	return x
}

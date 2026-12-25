package live

// Wikelo's Emporium from the game files (Ether Link 3): every contract The Collector offers, what it costs and what it
// gives. Read from DataCore:
//
//   - ContractGenerator records whose generators use a Wikelo mission type (ContractGenerator.TheCollector today):
//     each contract has a title (string param "Title"), a template, result overrides and prerequisites.
//   - The cost is the template's hauling orders (ObjectiveHandler_Hauling): HaulingOrder_EntityClass (items, minAmount)
//     and HaulingOrder_Resource (SCU, minSCU). A HaulingOrder_Property slot is filled by the contract's own
//     MissionPropertyValue_HaulingOrders override (HaulingOrderContent_EntityClass / _Resource); shared templates
//     (ItemResourceGathering_TheCollector) carry nothing but that slot.
//   - Rewards: ContractResult_Item and ItemAwardEntityClass entries, an ItemAwardWeightingsParams pointing at an
//     ItemAwardWeightingsRecord (the food order's IAE bundle), BlueprintRewards (blueprints granted).
//   - Gates: ContractPrerequisite_Reputation (Wikelo standing: Very Good / Very Best Customer) and
//     ContractPrerequisite_CompletedContractTags (the intro contract done).
//
// Contracts flagged notForRelease or workInProgress are left out: the game never offers them.

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
)

func walkAll(v any, f func(map[string]any) bool) {
	switch x := v.(type) {
	case map[string]any:
		if !f(x) {
			return
		}
		for _, c := range x {
			walkAll(c, f)
		}
	case []any:
		for _, c := range x {
			walkAll(c, f)
		}
	}
}

// Wikelo builds the Wikelo contract list. Each row: title, category, cost (list of [amount, name, "SCU"|""]), cost text,
// rewards (list of [amount, name]), reward text, blueprints, reputation needed, needsIntro, contract debug name.
func (s *Source) Wikelo() map[string]any {
	// the Source isn't safe for two builds at once (its caches, the global.ini map): one at a time, like every other
	// entry point (two at once crashed the app: concurrent map writes); the cache build waits its turn
	s.mu.Lock()
	defer s.mu.Unlock()
	var gens []int
	for i := range s.DB.Records {
		if strings.HasPrefix(s.DB.RecordName(i), "ContractGenerator.") {
			gens = append(gens, i)
		}
	}
	names := map[string]string{}
	kinds := map[string]string{}
	itemName := func(ref any) (string, string) {
		g := strings.ToLower(str(m(ref)["_ref"]))
		if n, ok := names[g]; ok {
			return n, kinds[g]
		}
		r := s.recRef(ref, 4)
		n, k := "", ""
		if r != nil {
			switch {
			case str(r["_type"]) == "ResourceType":
				n, k = s.Loc(str(r["displayName"])), "Resource"
			default:
				if ad := compOf(r, "SAttachableComponentParams"); ad != nil {
					def := m(ad["AttachDef"])
					n, k = s.Loc(str(dig(def, "Localization", "Name"))), str(def["Type"])+"."+str(def["SubType"])
				}
				if vc := compOf(r, "VehicleComponentParams"); vc != nil {
					if n == "" {
						n = s.Loc(str(vc["vehicleName"]))
					}
					if vc["isGravlevVehicle"] == true { // hover bikes (Nox, Pulse): flyable, but ground vehicles at heart
						k = "NOITEM_Vehicle.Gravlev"
					}
				}
			}
			if n == "" {
				n = humanName(strings.TrimPrefix(str(r["_record"]), "EntityClassDefinition."))
			}
		}
		n = strings.Join(strings.Fields(n), " ")
		names[g], kinds[g] = n, k
		return n, k
	}
	type item struct {
		n   float64
		ref any
		scu bool
	}
	var rows []map[string]any
	reWk := regexp.MustCompile(`(?i)wikelo`)
	for _, gi := range gens {
		gr := s.DB.Record(gi, 7)
		gl, _ := gr["generators"].([]any)
		for _, g := range gl {
			mt := str(dig(g, "contractParams", "missionTypeOverride", "_name"))
			if !reWk.MatchString(mt) {
				continue
			}
			cs, _ := m(g)["contracts"].([]any)
			for _, cv := range cs {
				c := m(cv)
				if c["notForRelease"] == true || c["workInProgress"] == true {
					continue
				}
				sp := map[string]string{}
				ps, _ := dig(c, "paramOverrides", "stringParamOverrides").([]any)
				for _, p := range ps {
					sp[str(m(p)["param"])] = str(m(p)["value"])
				}
				title := strings.TrimSpace(s.Loc(sp["Title"]))
				if title == "" || strings.Contains(title, "UNINITIALIZED") {
					continue
				}
				// cost
				var cost []item
				add := func(h map[string]any) {
					if r, ok := h["resource"]; ok {
						cost = append(cost, item{fnum(h["minSCU"]), r, true})
					} else if e, ok := h["entityClass"]; ok {
						cost = append(cost, item{fnum(h["minAmount"]), e, false})
					}
				}
				tpl := s.recRef(c["template"], 9)
				walkAll(tpl["objectiveTokens"], func(h map[string]any) bool {
					switch t := str(h["_type"]); {
					case t == "HaulingOrder_Property":
						walkAll(c["paramOverrides"], func(o map[string]any) bool {
							if strings.HasPrefix(str(o["_type"]), "HaulingOrderContent_") {
								add(o)
							}
							return true
						})
						return false
					case strings.HasPrefix(t, "HaulingOrder_"):
						add(h)
						return false
					}
					return true
				})
				// rewards
				var rew []item
				bps, event, unlocks := 0, false, false
				var rewWalk func(v any)
				rewWalk = func(v any) {
					walkAll(v, func(h map[string]any) bool {
						switch str(h["_type"]) {
						case "ContractResult_Item", "ItemAwardEntityClass":
							e := h["entityClass"]
							if e == nil {
								e = h["item"]
							}
							n := fnum(h["amountToAward"])
							if n == 0 {
								n = fnum(h["amount"])
							}
							rew = append(rew, item{math.Max(n, 1), e, false})
							return false
						case "ItemAwardWeightingsParams":
							event = true
							rewWalk(s.recRef(h["awardsRecord"], 7))
							return false
						case "ContractResult_CompletionTags":
							unlocks = true // the intro: completing it opens the other contracts
							return false
						case "BlueprintRewards":
							bps++
							return false
						}
						return true
					})
				}
				rewWalk(c["contractResults"])
				// gates
				rep, intro := "", false
				pre, _ := c["additionalPrerequisites"].([]any)
				for _, p := range pre {
					switch str(m(p)["_type"]) {
					case "ContractPrerequisite_Reputation":
						if st := s.recRef(m(p)["minStanding"], 2); st != nil {
							rep = s.Loc(str(st["displayName"]))
						}
					case "ContractPrerequisite_CompletedContractTags":
						intro = true
					}
				}
				// text and category
				var cl, ct []any
				var cp []string
				for _, it := range cost {
					n, _ := itemName(it.ref)
					u := ""
					if it.scu {
						u = "SCU"
						cp = append(cp, fmt.Sprintf("%g SCU %s", it.n, n))
					} else {
						cp = append(cp, fmt.Sprintf("%g %s", it.n, n))
					}
					cl = append(cl, []any{it.n, n, u})
				}
				var rp []string
				cat := ""
				seen := map[string]int{} // the same item twice in a list (a bundle's hats): one line, amounts added
				for _, it := range rew {
					n, k := itemName(it.ref)
					if j, ok := seen[n]; ok {
						ct[j].([]any)[0] = ct[j].([]any)[0].(float64) + it.n
					} else {
						seen[n] = len(ct)
						ct = append(ct, []any{it.n, n})
					}
					// a vehicle in the rewards decides the section (the Wolf comes with an armor set); else the first item
					if c := wikeloCat(k, n); c != "" && (cat == "" || c == "Ships" || c == "Vehicles") {
						cat = c
					}
				}
				for _, x := range ct {
					a, n := x.([]any)[0].(float64), x.([]any)[1].(string)
					if a > 1 {
						rp = append(rp, fmt.Sprintf("%gx %s", a, n))
					} else {
						rp = append(rp, n)
					}
				}
				switch {
				case unlocks:
					cat = "Intro"
				case event:
					cat = "Event"
				case len(rew) == 0:
					cat = "Intro"
				case cat == "":
					cat = "Other"
				}
				rows = append(rows, map[string]any{"title": title, "cat": cat, "cost": cl, "costText": strings.Join(cp, "; "),
					"rewards": ct, "rewardText": strings.Join(rp, " + "), "blueprints": bps, "rep": rep, "needsIntro": intro, "unlocks": unlocks, "bundle": event,
					"contract": str(c["debugName"])})
			}
		}
	}
	order := map[string]int{"Intro": 0, "Currency": 1, "Weapons": 2, "Armor": 3, "Vehicles": 4, "Ships": 5, "Event": 6, "Other": 7}
	sort.SliceStable(rows, func(a, b int) bool { return order[str(rows[a]["cat"])] < order[str(rows[b]["cat"])] })
	return map[string]any{"contracts": rows}
}

// wikeloCat: the section a contract goes in, from a reward's item type (AttachDef Type.SubType).
func wikeloCat(kind, name string) string {
	t, sub, _ := strings.Cut(kind, ".")
	switch {
	case t == "NOITEM_Vehicle" && sub == "Vehicle_Spaceship":
		return "Ships"
	case t == "NOITEM_Vehicle":
		return "Vehicles" // ground vehicles and the ATLS power suits
	case t == "WeaponPersonal":
		return "Weapons"
	case strings.HasPrefix(t, "Char_"), t == "Armor":
		return "Armor"
	case strings.Contains(name, "Favor"), strings.Contains(name, "Polaris Bit"):
		return "Currency"
	}
	return ""
}

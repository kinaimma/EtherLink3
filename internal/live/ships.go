package live

// The ship list (item/ships.json.gz: [{id, name}]) from the game (Ether Link 3). The 2.x list is kept as the curated base
// (its ids and short names are what every module and saved setting already uses); ships added to the game since are
// found in DataCore (entities/spaceships, entities/groundvehicles: an EntityClassDefinition with a VehicleComponentParams
// name and geometry, not a variant / AI / test / event record) and named from global.ini without the maker.

import (
	"bufio"
	"bytes"
	"encoding/json"
	"regexp"
	"sort"
	"strings"
)

var (
	reShipRec  = regexp.MustCompile(`^[A-Z]{3,4}_`)
	reVariant  = regexp.MustCompile(`(?i)(_ai_|_pu_|template|_test|unmanned|_npc|tutorial|_s42|showcase|_boarding|_wreck|derelict|_dummy|_fw_|_ea_|_prison|_crash|_hijack|indestructible|_mission|_uee|_pir|_collector|_bis|_shubin|_teach|_qig|_ftl|_promo|_cinematic|_srv_|_nointerior|_drone|_halfdead|_gamemaster|_trans|_turret|_ai$|_landing|_lod|_debris|_destroyed|exec|military|stealth|showdown|boarded|display|tier_\d|temp|btala|fleetweek|citizencon|dunlevy|advocacy|heartseeker|wildfire|emerald|renegade|_pink|_yellow|_qi$|_drug|nocrimes|_tsg|_pu$|plat$|_ds$|ballistic$|bombless|s3bombs|missilemodule|civilian|fw22|snowblind|dunestalker|_medic$|_utility$|_swarm$)`)
	makerWords = []string{"Aegis Dynamics", "Aegis", "Anvil Aerospace", "Anvil", "Argo Astronautics", "Argo", "Banu", "Consolidated Outland", "C.O.", "Crusader Industries", "Crusader",
		"Drake Interplanetary", "Drake", "Esperia", "Gatac", "Greycat Industrial", "Greycat", "Kruger Intergalactic", "Kruger", "MISC", "Mirai", "Origin Jumpworks", "Origin",
		"Roberts Space Industries", "RSI", "Tumbril", "Aopoa", "Vanduul", "Grey's Market", "Grey's", "Kastak Arms", "Musashi Industrial", "Musashi"}
)

// Loc: a global.ini value ("@key" or "key"); "" when missing.
func (s *Source) Loc(key string) string {
	if s.loc == nil {
		s.loc = map[string]string{}
		if b := s.read("Localization/english/global.ini"); b != nil {
			b = bytes.TrimPrefix(b, []byte("\xef\xbb\xbf"))
			sc := bufio.NewScanner(bytes.NewReader(b))
			sc.Buffer(make([]byte, 1<<20), 1<<22)
			for sc.Scan() {
				k, v, ok := strings.Cut(sc.Text(), "=")
				if ok {
					k = strings.ToLower(strings.TrimSpace(k))
					if base, isP := strings.CutSuffix(k, ",p"); isP { // "key,P=" variant: only when there's no plain key
						if _, ok := s.loc[base]; !ok {
							s.loc[base] = strings.TrimSpace(v)
						}
						continue
					}
					s.loc[k] = strings.TrimSpace(v)
				}
			}
		}
	}
	return s.loc[strings.ToLower(strings.TrimPrefix(key, "@"))]
}

func shortName(n string) string {
	for _, w := range makerWords {
		if strings.HasPrefix(n, w+" ") {
			return strings.TrimSpace(n[len(w):])
		}
	}
	return n
}

// ShipList: every ship and vehicle DataCore has that the rule takes, plus the curated ones it leaves out (gzipped JSON).
//
// Since 2026-12-06 (for 5.0) every ship the rule takes comes from the game, with the game's own name (F7C-M Super
// Hornet Mk I, Mercury Star Runner, L-21 Wolf…). curated (gamedata/live/ships.json) only adds what the rule leaves
// out, under its own name: the Scorpius Wikelo Sneak (its "_Stealth" id reads as a variant), and the MPUV 1T, which
// 5.0 PTU leaves unnamed. The rule's entry wins where both have one; a curated id whose record is gone is dropped.
func (s *Source) ShipList(curated []map[string]string) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	have := map[string]bool{}
	var out []map[string]string
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "entities/spaceships/") && !strings.Contains(f, "entities/groundvehicles/") {
			continue
		}
		id := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		if have[strings.ToLower(id)] || !reShipRec.MatchString(id) || reVariant.MatchString(id) {
			continue
		}
		r := s.DB.Record(i, 2)
		cs, _ := r["Components"].([]any)
		name, geo := "", false
		for _, c := range cs {
			x := m(c)
			switch str(x["_type"]) {
			case "VehicleComponentParams":
				name = s.Loc(str(x["vehicleName"]))
			case "SGeometryResourceParams":
				geo = true
			}
		}
		if name == "" || !geo || strings.Contains(strings.ToUpper(name), "PLACEHOLDER") || strings.HasPrefix(name, "<") {
			continue
		}
		have[strings.ToLower(id)] = true
		out = append(out, map[string]string{"id": id, "name": strings.Join(strings.Fields(shortName(name)), " ")})
	}
	for _, x := range curated { // what the rule leaves out
		if _, ok := s.DB.ByName["EntityClassDefinition."+x["id"]]; !ok || have[strings.ToLower(x["id"])] {
			continue
		}
		have[strings.ToLower(x["id"])] = true
		out = append(out, map[string]string{"id": x["id"], "name": x["name"]})
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a]["id"] < out[b]["id"] })
	j, _ := json.Marshal(out)
	return gz(j)
}

package live

import "strings"

// Places: the game's own names for places it calls by code.
//   - rr: rest stops Game.log calls by code (KinaImma 12-24: "Pyro station P2-L4" for Checkmate). global.ini holds them
//     as RR_<code>=<name>: RR_P2_L4=Checkmate, RR_P6=Ruin Station.
//   - sm: every star map object by its record name (KinaImma 12-26: telemetry named a Nyx station
//     "AsteroidClusterBase_Nyx_Social_Keeger_003", the record whose name is @Nyx_SocialStation_003 = People's Service
//     Station Theta).
//
// Keys are lower case.
func (s *Source) Places() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.Loc("") // reads global.ini once
	names := map[string]string{}
	for k, v := range s.loc {
		if strings.HasPrefix(k, "rr_") && !strings.ContainsAny(k, ",") && v != "" && !strings.HasSuffix(k, "_desc") {
			names[k] = v
		}
	}
	sm := map[string]string{}
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "StarMapObject" {
			continue
		}
		rec := s.DB.RecordName(i)
		if j := strings.IndexByte(rec, '.'); j >= 0 {
			rec = rec[j+1:]
		}
		n := str(s.DB.Record(i, 1)["name"])
		if strings.HasPrefix(n, "@") {
			n = s.Loc(n)
		}
		if n = strings.TrimSpace(n); rec != "" && smNameOK(n) {
			sm[strings.ToLower(rec)] = n
		}
	}
	return map[string]any{"rr": names, "sm": sm}
}

// smNameOK: a real name, not an unset one ("@LOC_UNINITIALIZED", "<= UNINITIALIZED =>", "<= PLACEHOLDER =>")
func smNameOK(n string) bool {
	return n != "" && !strings.HasPrefix(n, "@") && !strings.HasPrefix(n, "<=")
}

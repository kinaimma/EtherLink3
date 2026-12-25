package live

import "strings"

// Places: the game's own names for stations it calls by code (KinaImma 12-24: "Pyro station P2-L4" for Checkmate).
// global.ini holds them as RR_<code>=<name>: RR_P2_L4=Checkmate, RR_P6=Ruin Station. Keys are lower case.
func (s *Source) Places() map[string]any {
	s.Loc("") // reads global.ini once
	names := map[string]string{}
	for k, v := range s.loc {
		if strings.HasPrefix(k, "rr_") && !strings.ContainsAny(k, ",") && v != "" && !strings.HasSuffix(k, "_desc") {
			names[k] = v
		}
	}
	return map[string]any{"rr": names}
}

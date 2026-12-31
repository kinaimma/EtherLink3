package main

import (
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// The game's own names for places it calls by code (live.Places, data set "places"):
//   - rest stops Game.log calls by code: RR_P2_L4 → Checkmate;
//   - star map records telemetry sends when it has no display name: AsteroidClusterBase_Nyx_Social_Keeger_003 →
//     People's Service Station Theta.
//
// Read once per game build from the cache (built in the background the first time); until then, the code is shown.
var placeNames struct {
	sync.Mutex
	g     *gameFiles
	key   string
	rr    map[string]string
	sm    map[string]string
	asked time.Time // the set isn't there yet: asked again at most every 30 s (Game.log lines and frames come often)
}

func setPlaceNameSource(g *gameFiles) {
	placeNames.Lock()
	placeNames.g = g
	placeNames.Unlock()
}

// loadPlaceNames: true when the set for this game build has been read
func loadPlaceNames() bool {
	placeNames.Lock()
	g := placeNames.g
	placeNames.Unlock()
	if g == nil {
		return false
	}
	key := g.cacheKey()
	if key == "" {
		return false
	}
	placeNames.Lock()
	if placeNames.key == key {
		placeNames.Unlock()
		return true
	}
	if time.Since(placeNames.asked) < 30*time.Second {
		placeNames.Unlock()
		return false
	}
	placeNames.asked = time.Now()
	placeNames.Unlock()
	b, ok, _ := g.dataSet("places") // a slow set: answers at once, building in the background the first time
	if !ok {
		return false
	}
	var d struct {
		RR map[string]string `json:"rr"`
		SM map[string]string `json:"sm"`
	}
	if json.Unmarshal(gunzipBytes(b), &d) != nil || d.RR == nil {
		return false
	}
	for k, v := range d.SM { // a few records have a space in their name ("Stanton2b _TheGarden"): found without it too
		if kk := strings.ReplaceAll(k, " ", ""); kk != k && d.SM[kk] == "" {
			d.SM[kk] = v
		}
	}
	placeNames.Lock()
	placeNames.key, placeNames.rr, placeNames.sm = key, d.RR, d.SM
	placeNames.Unlock()
	return true
}

// stationName: the game's name for a rest stop code ("RR_P2_L4"), "" when not known (yet)
func stationName(code string) string {
	if !loadPlaceNames() {
		return ""
	}
	return lookupStation(code)
}

// lookupStation: the name from the set already read
func lookupStation(code string) string {
	placeNames.Lock()
	defer placeNames.Unlock()
	k := strings.ToLower(code)
	for k != "" {
		if n := placeNames.rr[k]; n != "" {
			return n
		}
		i := strings.LastIndexByte(k, '_') // a zone inside the station (RR_P2_L4_Hangar): the station
		if i <= len("rr_p0") {
			break
		}
		k = k[:i]
	}
	return ""
}

// starMapName: the game's name for a star map record ("AsteroidClusterBase_Nyx_Social_Keeger_003"), "" when not known
func starMapName(rec string) string {
	if rec == "" {
		return ""
	}
	loadPlaceNames() // whatever was read already still answers
	placeNames.Lock()
	defer placeNames.Unlock()
	k := strings.ToLower(strings.TrimPrefix(rec, "StarMapObject."))
	if n := placeNames.sm[k]; n != "" {
		return n
	}
	return placeNames.sm[strings.ReplaceAll(k, " ", "")]
}

// rawPlaceName: a record name rather than a name people read: one word with underscores ("AsteroidClusterBase_Nyx_…")
func rawPlaceName(s string) bool {
	return s != "" && strings.Contains(s, "_") && !strings.ContainsAny(s, " '")
}

// fillPlaceNames: telemetry's location levels with no readable name get the game's own name for that record
// (actor.state.location.hierarchy[].display_name), so every reader (Interlink, Fleet, the phone, Refinery) shows it.
// A level the game has no name for at all is left out rather than shown as its record name.
func fillPlaceNames(frame map[string]any) {
	actor, _ := frame["actor"].(map[string]any)
	st, _ := actor["state"].(map[string]any)
	loc, _ := st["location"].(map[string]any)
	hier, _ := loc["hierarchy"].([]any)
	if len(hier) == 0 {
		return
	}
	kept := make([]any, 0, len(hier))
	for _, h := range hier {
		m, _ := h.(map[string]any)
		if m == nil {
			kept = append(kept, h)
			continue
		}
		dn, _ := m["display_name"].(string)
		id, _ := m["id"].(string)
		if dn == "" || rawPlaceName(dn) {
			n := starMapName(id)
			if n == "" && dn != "" {
				n = starMapName(dn)
			}
			if n != "" {
				m["display_name"], dn = n, n
			}
		}
		if (dn == "" || rawPlaceName(dn)) && (id == "" || rawPlaceName(id)) && len(hier) > 1 {
			continue // no readable name anywhere: leave the level out
		}
		kept = append(kept, m)
	}
	if len(kept) != len(hier) {
		loc["hierarchy"] = kept
	}
}

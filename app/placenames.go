package main

import (
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// The game's names for stations Game.log calls by code (live.Places, data set "places"): RR_P2_L4 → Checkmate.
// Read once per game build from the cache (built in the background the first time); until then, the code is shown.
var placeNames struct {
	sync.Mutex
	g     *gameFiles
	key   string
	rr    map[string]string
	asked time.Time // the set isn't there yet: asked again at most every 30 s (Game.log lines come often)
}

func setPlaceNameSource(g *gameFiles) {
	placeNames.Lock()
	placeNames.g = g
	placeNames.Unlock()
}

// stationName: the game's name for a rest stop code ("RR_P2_L4"), "" when not known (yet)
func stationName(code string) string {
	placeNames.Lock()
	g := placeNames.g
	placeNames.Unlock()
	if g == nil {
		return ""
	}
	key := g.cacheKey()
	if key == "" {
		return ""
	}
	placeNames.Lock()
	if placeNames.key != key {
		if time.Since(placeNames.asked) < 30*time.Second {
			placeNames.Unlock()
			return ""
		}
		placeNames.asked = time.Now()
		placeNames.Unlock()
		b, ok, _ := g.dataSet("places") // a slow set: answers at once, building in the background the first time
		if !ok {
			return ""
		}
		var d struct {
			RR map[string]string `json:"rr"`
		}
		if json.Unmarshal(gunzipBytes(b), &d) != nil || d.RR == nil {
			return ""
		}
		placeNames.Lock()
		placeNames.key, placeNames.rr = key, d.RR
	}
	placeNames.Unlock()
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

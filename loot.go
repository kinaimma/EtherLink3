package main

// Loot locations: where each item can spawn as loot, extracted from the game
// files (DataCore loot tables + object-container spawn points) by the scripts
// in SCUnpacked/tools. The compact result ships inside the exe; a newer
// "loot-data.json.gz" placed next to the exe takes precedence, so the data can
// be refreshed after a patch without rebuilding.

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

//go:embed lootdata/loot.min.json.gz
var embeddedLoot []byte

type lootLocation struct {
	Name   string `json:"name"`
	Body   string `json:"body"`
	System string `json:"system"`
	Kind   string `json:"kind"`
	Est    bool   `json:"est"`
}

type lootData struct {
	Build     string         `json:"build"`
	Version   string         `json:"version"`
	Locations []lootLocation `json:"locations"`
	Areas     []string       `json:"areas"` // part of a site an item is limited to, e.g. "Site B" of an Onyx facility
	Items     map[string]struct {
		N int         `json:"n"`
		S [][]float64 `json:"s"`
	} `json:"items"`
	NPC  map[string][][]any `json:"npc"`
	Near *lootNear          `json:"near"` // reverse index: what can drop at each location (loot_near.py)
}

type lootNear struct {
	Cats  []string      `json:"cats"`
	Items [][3]any      `json:"items"` // [uuid, display name, cat index]
	Loc   [][][]float64 `json:"loc"`   // per location: [item index, spots, pPick(, area)]
}

type lootStore struct {
	dir    string
	once   sync.Once
	data   *lootData
	source string
	err    error
	game   *gameFiles // Ether Link 3: the index is built from the player's game files and cached per build
	gmu    sync.Mutex
	gkey   string
	gdata  *lootData
}

func parseLoot(raw []byte) (*lootData, error) {
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	b, err := io.ReadAll(zr)
	if err != nil {
		return nil, err
	}
	var d lootData
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

// current: the loot index to answer from. The game's own (built in the background the first time, then cached per
// game build) when the game files can be read; building=true while that runs; the built-in 4.10.3 copy otherwise.
func (l *lootStore) current() (d *lootData, src string, building bool, err error) {
	if l.game != nil {
		if key := l.game.cacheKey(); key != "" {
			l.gmu.Lock()
			if l.gkey == key && l.gdata != nil {
				d := l.gdata
				l.gmu.Unlock()
				return d, "game files", false, nil
			}
			l.gmu.Unlock()
			b, ok, bld := l.game.dataSet("loot")
			if ok {
				if gd, err := parseLoot(b); err == nil {
					l.gmu.Lock()
					l.gkey, l.gdata = key, gd
					l.gmu.Unlock()
					return gd, "game files", false, nil
				}
			}
			if bld {
				return nil, "", true, nil
			}
		}
	}
	l.load()
	return l.data, l.source, false, l.err
}

func (l *lootStore) load() {
	l.once.Do(func() {
		raw, src := embeddedLoot, "built-in"
		if b, err := os.ReadFile(filepath.Join(l.dir, "loot-data.json.gz")); err == nil && len(b) > 0 {
			raw, src = b, "loot-data.json.gz"
		}
		zr, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			l.err = err
			return
		}
		b, err := io.ReadAll(zr)
		if err != nil {
			l.err = err
			return
		}
		var d lootData
		if err := json.Unmarshal(b, &d); err != nil {
			l.err = err
			return
		}
		l.data, l.source = &d, src
	})
}

type lootSite struct {
	lootLocation
	Spots float64 `json:"spots"`
	P     float64 `json:"p"`
	Area  string  `json:"area,omitempty"`
}

// GET /api/loot?id=<item uuid>
func (l *lootStore) handle(w http.ResponseWriter, r *http.Request) {
	d, src, building, err := l.current()
	if building {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, map[string]any{"building": true})
		return
	}
	if err != nil {
		http.Error(w, "loot data unavailable: "+err.Error(), 500)
		return
	}
	id := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("id")))
	out := map[string]any{"build": d.Build, "version": d.Version, "source": src, "sites": []lootSite{}, "total": 0, "npc": [][]any{}}
	if it, ok := d.Items[id]; ok {
		sites := make([]lootSite, 0, len(it.S))
		for _, row := range it.S {
			if len(row) < 3 {
				continue
			}
			i := int(row[0])
			if i < 0 || i >= len(d.Locations) {
				continue
			}
			site := lootSite{lootLocation: d.Locations[i], Spots: row[1], P: row[2]}
			if len(row) > 3 {
				if a := int(row[3]); a > 0 && a < len(d.Areas) {
					site.Area = d.Areas[a]
				}
			}
			sites = append(sites, site)
		}
		sort.SliceStable(sites, func(a, b int) bool { return sites[a].Spots*sites[a].P > sites[b].Spots*sites[b].P })
		out["sites"], out["total"] = sites, it.N
	}
	if n, ok := d.NPC[id]; ok {
		out["npc"] = n
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

// ---------------------------------------------------------------- nearby loot (Item Finder › Nearby loot)

func normPlace(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Game.log names Pyro's planets and moons by number; the loot data uses their names.
var pyroNames = map[string]string{"pyroii": "Monox", "pyroiii": "Bloom", "pyrovi": "Terminus",
	"pyrova": "Ignis", "pyrovb": "Vatra", "pyrovc": "Adir", "pyrovd": "Fairo", "pyrove": "Fuego", "pyrovf": "Vuur"}

var cityPlanet = map[string]string{"lorville": "Hurston", "area18": "ArcCorp", "newbabbage": "microTech", "orison": "Crusader", "levski": "Delamar"}

// junkBody: an internal file name the loot scan couldn't turn into a planet or moon
func junkBody(b string) bool { return b == "" || strings.ContainsAny(b, "_{<") }

type nearSite struct {
	I    int         `json:"i"`
	Name string      `json:"name"`
	Kind string      `json:"kind"`
	Body string      `json:"body"`
	Sys  string      `json:"system"`
	Est  bool        `json:"est,omitempty"`
	Here bool        `json:"here,omitempty"`
	Rows [][]float64 `json:"rows"`
}

// GET /api/loot/near?body=<Game.log body or a picked planet/moon>&place=<site name>&system=<system>
// GET /api/loot/near?list=1 — the planets, moons and named sites that have loot, for the picker
func (l *lootStore) handleNear(w http.ResponseWriter, r *http.Request) {
	d, _, building, err := l.current()
	w.Header().Set("Content-Type", "application/json")
	if building {
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{"building": true})
		return
	}
	if err != nil {
		http.Error(w, "loot data unavailable: "+err.Error(), 500)
		return
	}
	if d.Near == nil || len(d.Near.Loc) != len(d.Locations) {
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "This loot data has no nearby index; rebuild it with loot_near.py."})
		return
	}
	q := r.URL.Query()
	if q.Get("list") != "" {
		type bodyN struct {
			Body  string `json:"body"`
			Sys   string `json:"system"`
			Sites int    `json:"sites"`
		}
		type named struct {
			Name string `json:"name"`
			Body string `json:"body"`
			Sys  string `json:"system"`
			Kind string `json:"kind"`
		}
		bm := map[string]*bodyN{}
		var bodies []*bodyN
		var names []named
		seen := map[string]bool{}
		for i, L := range d.Locations {
			if len(d.Near.Loc[i]) == 0 {
				continue
			}
			if !junkBody(L.Body) {
				k := L.System + "|" + L.Body
				if bm[k] == nil {
					bm[k] = &bodyN{L.Body, L.System, 0}
					bodies = append(bodies, bm[k])
				}
				bm[k].Sites++
			}
			if n := strings.TrimSpace(L.Name); n != "" && !strings.Contains(n, "_") && !seen[n+"|"+L.Body] {
				seen[n+"|"+L.Body] = true
				names = append(names, named{n, strings.TrimSpace(L.Body), L.System, L.Kind})
			}
		}
		sort.Slice(bodies, func(a, b int) bool {
			if bodies[a].Sys != bodies[b].Sys {
				return bodies[a].Sys < bodies[b].Sys
			}
			return bodies[a].Body < bodies[b].Body
		})
		sort.Slice(names, func(a, b int) bool { return names[a].Name < names[b].Name })
		_ = json.NewEncoder(w).Encode(map[string]any{"bodies": bodies, "named": names, "version": d.Version})
		return
	}
	body, place, sys := strings.TrimSpace(q.Get("body")), strings.TrimSpace(q.Get("place")), strings.TrimSpace(q.Get("system"))
	// "Lorville (Hurston)" from Game.log: the city is the place, the planet is the body
	if i := strings.LastIndex(body, " ("); i > 0 && strings.HasSuffix(body, ")") {
		if place == "" {
			place = body[:i]
		}
		body = body[i+2 : len(body)-1]
	}
	nb := normPlace(body)
	if v, ok := pyroNames[nb]; ok {
		body, nb = v, normPlace(v)
	}
	if v, ok := cityPlanet[nb]; ok { // a city given as the body
		if place == "" {
			place = body
		}
		body, nb = v, normPlace(v)
	}
	np := normPlace(place)
	var sites []nearSite
	used := map[int]bool{}
	for i, L := range d.Locations {
		rows := d.Near.Loc[i]
		if len(rows) == 0 {
			continue
		}
		if sys != "" && L.System != "" && !strings.EqualFold(sys, L.System) {
			continue
		}
		ln := normPlace(L.Name)
		here := np != "" && ln != "" && (ln == np || strings.HasPrefix(ln, np))
		onBody := nb != "" && normPlace(L.Body) == nb
		if !here && !onBody {
			continue
		}
		sites = append(sites, nearSite{i, strings.TrimSpace(L.Name), L.Kind, strings.TrimSpace(L.Body), L.System, L.Est, here, rows})
		for _, rw := range rows {
			used[int(rw[0])] = true
		}
	}
	items := map[int][3]any{}
	for i := range used {
		if i >= 0 && i < len(d.Near.Items) {
			items[i] = d.Near.Items[i]
		}
	}
	if sites == nil {
		sites = []nearSite{}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"body": body, "place": place, "system": sys, "sites": sites, "items": items, "cats": d.Near.Cats, "version": d.Version})
}

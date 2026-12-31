package live

// The Star Map from the game files (Ether Link 3). A port of SCUnpacked/tools/starmap_dump.py and
// m3d-proto/starmap_build.py + starmap_merge.py, with the app's item/starmap.json.gz shape:
//
//	{"<system>": {"star": {"name", "r"},
//	              "bodies": [{"id", "name", "type": "Planet"|"Moon", "pos": [km], "r": km, "parent", "rings", "desc"}],
//	              "places": [{"name", "type", "pos": [km], "body", "desc", "alt", "lat", "lon"}]}}
//
// Every entity placed in a system's object container (stanton/stantonsystem.socpak …) with a starmap record is an
// object at its position; the containers it places (planets, moons, Lagrange points, jump points, the Keeger Belt and
// Glaciem Ring segments) are read one level down for the stations, outposts and landing zones inside, at parent
// position + local position. Names, types, sizes and descriptions come from the StarMapObject records.
//
// Planet globe textures (StarMapTexture): Stanton and Delamar use the game's own *_starmap_diff; the game's Pyro
// starmap materials all reuse Hurston's, so those are built from each body's height map, lit by its normal map and
// tinted per world (planet_tex.py).

import (
	"archive/zip"
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/mtl"
	"sccompanion/internal/tex"
)

type smEnt struct {
	name, cls, pos, oc, sm string
}

var (
	reSysPak  = regexp.MustCompile(`^data/objectcontainers/pu/system/(\w+)/(\w+)system\.socpak$`)
	reSmSkip  = regexp.MustCompile(`asteroidbase|gascloud|ab_final|clusters_mod|derelict`)
	reSmSeg   = regexp.MustCompile(`keegerbelt|glaciemring`)
	reSmGenrc = regexp.MustCompile(`(?i)^(asteroid cluster|keeger belt cluster|asteroid mining base)$`)
	// 5.0's settlements (Nyx I): MissionLocationTemplate entities placed in the planet's own container, named
	// "location_<template> (<place name>)", e.g. "location_ht_a_habitation_m_hubremote_001 (Nam's Hub)"
	reMLoc = regexp.MustCompile(`^location_(.+?)\s+\(([^()]+)\)\s*$`)
	// a station's own container (rest stops, gateways, orbital platforms, comm arrays, Pyro's stations); not Lagrange
	// clouds, outposts or derelicts
	reStationOC = regexp.MustCompile(`/loc/mod/.*station|/station/|reststop|commarray|comm_array|/orbital/`)
	reMLKind    = regexp.MustCompile(`outlaw_supplycache|supplycache|securitypost|habitation|agriculture|surveyance|extraction|logistics|construction|campsite|science|research|medical|communications|compound|cave|moisture|data_centre|power`)
)

// smEnts: the entities of one object container (path as records/entities name it, with or without Data/).
func (s *Source) smEnts(p string) []smEnt {
	k := strings.TrimPrefix(strings.ReplaceAll(p, "\\", "/"), "/")
	if strings.HasPrefix(strings.ToLower(k), "data/") {
		k = k[5:]
	}
	e, ok := s.A.Find("Data/" + k)
	if !ok {
		return nil
	}
	sec, err := s.A.Section(e)
	if err != nil {
		return nil
	}
	zr, err := zip.NewReader(sec, e.CSize)
	if err != nil {
		return nil
	}
	var out []smEnt
	for _, zf := range zr.File {
		if !strings.HasSuffix(zf.Name, ".entxml") {
			continue
		}
		rc, err := zf.Open()
		if err != nil {
			continue
		}
		b, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			continue
		}
		root, err := mtl.Parse(b)
		if err != nil {
			continue
		}
		d := smEnt{name: root.S("Name"), cls: root.S("EntityClass"), pos: root.S("Pos")}
		eachEl(root, func(el *mtl.El) {
			for k, v := range el.Attr {
				switch strings.ToLower(k) {
				case "objectcontainer":
					if v != "" {
						d.oc = v
					}
				case "starmaprecord":
					if v != "" && !strings.HasPrefix(v, "0000") {
						d.sm = v
					}
				}
			}
		})
		out = append(out, d)
	}
	return out
}

func parsePos(s string) [3]float64 {
	var p [3]float64
	for i, x := range strings.SplitN(s, ",", 3) {
		p[i], _ = strconv.ParseFloat(strings.TrimSpace(x), 64)
	}
	return p
}

func cleanName(n string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(n, " ", " ")), " ")
}

func runeCut(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// StarMap builds the app's star map document.
func (s *Source) StarMap() map[string]any {
	// the containers are read without the lock (archive only); the records under it
	type sysPak struct{ name, path string }
	var paks []sysPak
	for i := range s.A.Entries {
		n := strings.ToLower(strings.ReplaceAll(s.A.Entries[i].Name, "\\", "/"))
		if m := reSysPak.FindStringSubmatch(n); m != nil && m[1] == m[2] {
			paks = append(paks, sysPak{m[1], s.A.Entries[i].Name})
		}
	}
	sort.Slice(paks, func(a, b int) bool { return paks[a].name < paks[b].name })
	raw := map[string][]smEnt{}
	kids := map[string][]smEnt{}
	for _, p := range paks {
		raw[p.name] = s.smEnts(p.path)
		for _, e := range raw[p.name] {
			oc := strings.ToLower(e.oc)
			seg := reSmSeg.MatchString(oc)
			if (e.sm != "" || seg) && oc != "" && !reSmSkip.MatchString(oc) {
				if _, ok := kids[e.oc]; !ok {
					kids[e.oc] = s.smEnts(e.oc)
				}
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	L := func(v any) string {
		x := str(v)
		if strings.HasPrefix(x, "@") {
			return s.Loc(x)
		}
		return x
	}
	type smInfo struct {
		name, desc, typ, parent string
		size                    float64
		hide                    bool
		rings                   int
		ok                      bool
		am                      []any
	}
	// (12-31) what a place offers, as the game's own map lists it (StarMapAmenityTypeEntry): its name and icon
	amc := map[string]map[string]any{}
	amen := func(v any) []any {
		l, _ := v.([]any)
		var out []any
		for _, a := range l {
			g := refG(a)
			if g == "" {
				continue
			}
			e, ok := amc[g]
			if !ok {
				if i, ok2 := s.DB.ByGUID[g]; ok2 {
					r := s.DB.Record(i, 1)
					n := L(r["displayName"])
					if n == "" || strings.HasPrefix(n, "@") {
						n = str(r["name"])
					}
					ic := strings.ToLower(strings.ReplaceAll(str(r["icon"]), "\\", "/"))
					e = map[string]any{"n": n, "k": strings.TrimPrefix(str(r["displayName"]), "@Maps_Amenities_")}
					if strings.HasSuffix(ic, ".svg") {
						e["ic"] = ic
					}
				}
				amc[g] = e
			}
			if e != nil {
				out = append(out, e)
			}
		}
		return out
	}
	smc := map[string]smInfo{}
	sm := func(g string) smInfo {
		g = strings.ToLower(g)
		if v, ok := smc[g]; ok {
			return v
		}
		var res smInfo
		if i, ok := s.DB.ByGUID[g]; ok {
			x := s.DB.Record(i, 3)
			tname := ""
			if t := refG(x["type"]); t != "" {
				if ti, ok := s.DB.ByGUID[t]; ok {
					tr := s.DB.Record(ti, 2)
					tname = L(tr["name"])
					if tname == "" {
						tname = str(tr["_record"])
					}
				}
			}
			rings, _ := x["asteroidRings"].([]any)
			res = smInfo{name: L(x["name"]), desc: runeCut(L(x["description"]), 400), typ: tname, parent: refG(x["parent"]),
				size: fnum(x["size"]), hide: x["hideInStarmap"] == true, rings: len(rings), ok: true, am: amen(x["amenities"])}
		}
		smc[g] = res
		return res
	}
	type obj struct {
		smInfo
		id, via, oc string
		pos         [3]float64
		depth       int
	}
	out := map[string]any{}
	for _, p := range paks {
		objs := map[string]*obj{}
		var order []string
		add := func(e smEnt, pos [3]float64, depth int, via string) {
			if e.sm == "" {
				return
			}
			k := strings.ToLower(e.sm)
			if o, ok := objs[k]; ok && depth >= o.depth {
				return
			}
			if _, ok := objs[k]; !ok {
				order = append(order, k)
			}
			var pk [3]float64
			for i := range pos {
				pk[i] = round(pos[i]/1000, 3)
			}
			objs[k] = &obj{smInfo: sm(e.sm), id: k, via: via, oc: e.oc, pos: pk, depth: depth}
		}
		for _, e := range raw[p.name] {
			pp := parsePos(e.pos)
			add(e, pp, 1, "")
			oc := strings.ToLower(e.oc)
			seg := reSmSeg.MatchString(oc)
			if (e.sm != "" || seg) && oc != "" && !reSmSkip.MatchString(oc) {
				for _, c := range kids[e.oc] {
					if seg && (c.sm == "" || reSmGenrc.MatchString(strings.TrimSpace(sm(c.sm).name))) {
						continue
					}
					q := parsePos(c.pos)
					add(c, [3]float64{pp[0] + q[0], pp[1] + q[1], pp[2] + q[2]}, 2, strings.ToLower(e.sm))
				}
			}
		}
		// the app's shape
		var star map[string]any
		bodies := []map[string]any{}
		bodyAt := map[string]*obj{}
		for _, k := range order {
			o := objs[k]
			switch o.typ {
			case "Star":
				if star == nil {
					star = map[string]any{"name": o.name, "r": round(o.size/1000, 1)}
				}
			case "Planet", "Moon":
				bodyAt[o.id[:8]] = o
			}
		}
		for _, k := range order {
			o := objs[k]
			if o.typ != "Planet" && o.typ != "Moon" {
				continue
			}
			var par any
			if len(o.parent) >= 8 && bodyAt[o.parent[:8]] != nil {
				par = o.parent[:8]
			}
			bodies = append(bodies, map[string]any{"id": o.id[:8], "name": o.name, "type": o.typ, "pos": o.pos, "r": round(o.size/1000, 1),
				"parent": par, "rings": o.rings, "desc": o.desc})
		}
		have := map[string]bool{}
		for _, b := range bodies {
			have[strings.ToLower(cleanName(str(b["name"])))] = true
		}
		places := []map[string]any{}
		okType := map[string]bool{"Outpost": true, "Manmade": true, "Manmade_VisibleOnInteraction": true, "LandingZone": true, "NavPoint": true,
			"Asteroid_ValidQT": true} // asteroid clusters you can quantum to (Pyro); plain asteroids and bases stay off
		for _, k := range order {
			o := objs[k]
			nm := cleanName(o.name)
			if nm == "" || o.hide || !okType[o.typ] || have[strings.ToLower(nm)] {
				continue
			}
			var body *obj
			bid := ""
			if len(o.via) >= 8 && bodyAt[o.via[:8]] != nil {
				bid = o.via[:8]
			} else if len(o.parent) >= 8 && bodyAt[o.parent[:8]] != nil {
				bid = o.parent[:8]
			}
			e := map[string]any{"name": nm, "type": o.typ, "pos": o.pos, "body": nil, "desc": strings.ReplaceAll(cleanName(o.desc), `\n`, "\n")}
			if len(o.am) > 0 {
				e["am"] = o.am
			}
			// stations: their own object container, for the station's model (station.go)
			if strings.HasPrefix(o.typ, "Manmade") && o.oc != "" && reStationOC.MatchString(strings.ToLower(strings.ReplaceAll(o.oc, "\\", "/"))) {
				e["st"] = StationBase(o.oc)
			}
			if bid != "" {
				body = bodyAt[bid]
				e["body"] = bid
				v := [3]float64{o.pos[0] - body.pos[0], o.pos[1] - body.pos[1], o.pos[2] - body.pos[2]}
				r := math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
				if r > 0 {
					alt := round(r-round(body.size/1000, 1), 1)
					e["alt"] = alt
					// on the surface (the map pins it by lat/lon) unless it's a station in orbit: Everus Harbor 149 km,
					// comm arrays 160+ km; Orison and the Crusader platforms float 80 km up in the clouds but are places
					// on the planet
					orbit := alt > 100 || (strings.HasPrefix(o.typ, "Manmade") && alt > 30)
					if !orbit {
						e["lat"] = round(math.Asin(v[2]/r)*180/math.Pi, 2)
						e["lon"] = round(math.Atan2(v[1], v[0])*180/math.Pi, 2)
					}
				}
			}
			places = append(places, e)
			have[strings.ToLower(nm)] = true
		}
		// settlements and smaller sites on a planet's surface (Nyx I in 5.0): hubs join the places, the rest is a
		// separate, compact list the map shows on request
		sites := []map[string]any{}
		seen := map[string]bool{}
		for _, e := range raw[p.name] {
			k := strings.ToLower(e.sm)
			if len(k) < 8 || e.oc == "" || bodyAt[k[:8]] == nil {
				continue
			}
			body, bid := bodyAt[k[:8]], k[:8]
			for _, c := range kids[e.oc] {
				if c.cls != "MissionLocationTemplate" {
					continue
				}
				m := reMLoc.FindStringSubmatch(c.name)
				if m == nil {
					continue
				}
				tpl, nm := strings.ToLower(m[1]), cleanName(m[2])
				if nm == "" || strings.Contains(tpl, "game_logic") || strings.Contains(tpl, "sublocation") || seen[strings.ToLower(nm)] || have[strings.ToLower(nm)] {
					continue
				}
				seen[strings.ToLower(nm)] = true
				q := parsePos(c.pos)
				r := math.Sqrt(q[0]*q[0] + q[1]*q[1] + q[2]*q[2])
				if r <= 0 {
					continue
				}
				lat, lon := round(math.Asin(q[2]/r)*180/math.Pi, 2), round(math.Atan2(q[1], q[0])*180/math.Pi, 2)
				kind := ""
				if km := reMLKind.FindString(tpl); km != "" {
					kind = km
				}
				if strings.Contains(tpl, "hub") {
					places = append(places, map[string]any{"name": nm, "type": "Settlement", "kind": kind, "body": bid, "desc": "",
						"pos": [3]float64{round(body.pos[0]+q[0]/1000, 3), round(body.pos[1]+q[1]/1000, 3), round(body.pos[2]+q[2]/1000, 3)},
						"alt": 0.0, "lat": lat, "lon": lon})
					continue
				}
				sites = append(sites, map[string]any{"name": nm, "kind": kind, "body": bid, "lat": lat, "lon": lon})
			}
		}
		sort.SliceStable(sites, func(a, b int) bool { return str(sites[a]["name"]) < str(sites[b]["name"]) })
		if star == nil {
			star = map[string]any{"name": strings.ToUpper(p.name[:1]) + p.name[1:], "r": 0}
		}
		sys := map[string]any{"star": star, "bodies": bodies, "places": places}
		if len(sites) > 0 {
			sys["sites"] = sites
		}
		out[p.name] = sys
	}
	return out
}

// ---------------------------------------------------------------- planet globe textures

var pyroPal = map[string][][3]float64{
	"pyro1":  {{38, 30, 28}, {92, 66, 52}, {168, 112, 70}, {226, 170, 110}},     // Pyro I: scorched rock next to the star
	"pyro2":  {{52, 50, 44}, {102, 98, 82}, {150, 142, 112}, {205, 196, 160}},   // Monox: ash
	"pyro3":  {{46, 40, 30}, {98, 84, 58}, {140, 128, 86}, {196, 182, 136}},     // Bloom: dusty, toxic
	"pyro4":  {{58, 30, 22}, {120, 62, 38}, {172, 104, 66}, {214, 160, 112}},    // Pyro IV: red desert
	"pyro6":  {{60, 72, 84}, {118, 134, 148}, {180, 194, 204}, {232, 240, 246}}, // Terminus: ice
	"pyro5a": {{30, 20, 18}, {84, 40, 28}, {150, 70, 40}, {220, 120, 60}},       // Ignis
	"pyro5b": {{48, 44, 40}, {98, 90, 80}, {150, 140, 124}, {204, 194, 176}},    // Vatra
	"pyro5c": {{66, 50, 34}, {128, 100, 68}, {176, 146, 104}, {222, 198, 156}},  // Adir
	"pyro5d": {{56, 66, 74}, {110, 124, 132}, {170, 182, 186}, {224, 232, 234}}, // Fairo
	"pyro5e": {{40, 24, 20}, {100, 48, 30}, {162, 86, 46}, {226, 150, 90}},      // Fuego
	"pyro5f": {{44, 40, 46}, {92, 86, 96}, {146, 138, 146}, {204, 198, 204}},    // Vuur
}

var rePlanetCode = regexp.MustCompile(`^(stanton[1-4][a-d]?|pyro[1-6][a-f]?|delamar|nyx1)$`)

// PlanetTexture: the Star Map globe for a body code (stanton1, pyro5a, delamar …), as PNG.
func (s *Source) PlanetTexture(code string) ([]byte, error) {
	if !rePlanetCode.MatchString(code) {
		return nil, fmt.Errorf("unknown body %q", code)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	const G = "Data/Textures/planets/global/"
	load := func(p string, cap int) *image.NRGBA {
		img, _, err := tex.Load(s.A, G+p, false, cap)
		if err != nil {
			return nil
		}
		return img
	}
	capFor := func(n int) int {
		if len(code) == n {
			return 1024
		}
		return 512
	}
	var out image.Image
	switch {
	case strings.HasPrefix(code, "stanton"):
		img := load("stanton/"+code+"/"+code+"_global_starmap_diff.dds", 1024)
		if img == nil {
			img = load("stanton/"+code+"/"+code+"_starmap_diff.dds", 1024)
		}
		if img == nil {
			return nil, fmt.Errorf("no starmap texture for %s", code)
		}
		out = fitImg(img, capFor(8))
	case code == "delamar":
		img := load("nyx/delamar/delamar_global_starmap_diff.dds", 1024)
		if img == nil {
			return nil, fmt.Errorf("no starmap texture for delamar")
		}
		out = fitImg(img, 512)
	case code == "nyx1":
		// Nyx I (5.0) has no starmap texture: its own rock and soil colour maps, mixed by the soil amount, lit by its
		// normal map; seas from its elevation map. Sea level: every one of Nyx I's 604 named places stands at 124/255 of the
		// elevation range or above (that floor is the shore), so lower is water; u = 0 is longitude 0, like the other globes
		// (with this, all 604 land on land)
		rock, soil := load("nyx/nyx1/nyx1_rock_color.dds", 2048), load("nyx/nyx1/nyx1_soil_color.dds", 2048)
		if rock == nil || soil == nil {
			return nil, fmt.Errorf("no colour maps for nyx1")
		}
		amt, ddn, elev := load("nyx/nyx1/nyx1_soil_amount.dds", 2048), load("nyx/nyx1/nyx1_ddn.dds", 2048), load("nyx/nyx1/nyx1_elev.dds", 4096)
		const W, H = 1024, 512
		at := func(img *image.NRGBA, x, y int) color.NRGBA {
			if img == nil {
				return color.NRGBA{128, 128, 128, 255}
			}
			b := img.Rect
			return img.NRGBAAt(b.Min.X+x*b.Dx()/W, b.Min.Y+y*b.Dy()/H)
		}
		o := image.NewNRGBA(image.Rect(0, 0, W, H))
		for y := 0; y < H; y++ {
			for x := 0; x < W; x++ {
				r, s2 := at(rock, x, y), at(soil, x, y)
				a := float64(at(amt, x, y).R) / 255
				if amt == nil {
					a = .5
				}
				c := [3]float64{float64(r.R)*(1-a) + float64(s2.R)*a, float64(r.G)*(1-a) + float64(s2.G)*a, float64(r.B)*(1-a) + float64(s2.B)*a}
				k := 1.0
				if ddn != nil {
					n := at(ddn, x, y)
					k = math.Max(.55, math.Min(1.4, 1+(-(float64(n.R)/255*2-1)*.7+(float64(n.G)/255*2-1)*.7)*1.6))
				}
				if elev != nil {
					if h := float64(at(elev, x, y).R); h < 123 {
						d := math.Min(1, (123-h)/75) // 0 at the shore, 1 in deep water
						c, k = [3]float64{70 - 34*d, 92 - 38*d, 118 - 36*d}, 1
					}
				}
				o.SetNRGBA(x, y, color.NRGBA{clamp8(c[0] * k), clamp8(c[1] * k), clamp8(c[2] * k), 255})
			}
		}
		out = o
	case code == "pyro5":
		cl, tg := load("pyro/pyro5/pyro5_cloud_global.dds", 1024), load("pyro/pyro5/pyro5_cloud_tint_gradient.dds", 1024)
		if cl == nil || tg == nil {
			return nil, fmt.Errorf("no cloud maps for pyro5")
		}
		W, H := cl.Rect.Dx(), cl.Rect.Dy()
		gw := tg.Rect.Dx()
		row := 1
		if tg.Rect.Dy() < 2 {
			row = 0
		}
		o := image.NewNRGBA(image.Rect(0, 0, W, H))
		for y := 0; y < H; y++ {
			band := float64(y) / float64(max(1, H-1))
			k := .82 + .18*math.Sin(band*38)
			for x := 0; x < W; x++ {
				c := cl.NRGBAAt(x, y)
				v := math.Min(1, math.Max(0, float64(c.R)/255*.6+float64(c.G)/255*.4))
				i := int(v * float64(gw-1))
				t := tg.NRGBAAt(i, row)
				o.SetNRGBA(x, y, color.NRGBA{clamp8(float64(t.R) * k), clamp8(float64(t.G) * k), clamp8(float64(t.B) * k), 255})
			}
		}
		out = fitImg(o, 1024)
	default:
		pal, ok := pyroPal[code]
		if !ok {
			return nil, fmt.Errorf("no palette for %s", code)
		}
		hImg := load("pyro/"+code+"/"+code+"_displ.dds", 1024)
		if hImg == nil {
			return nil, fmt.Errorf("no height map for %s", code)
		}
		W, H := hImg.Rect.Dx(), hImg.Rect.Dy()
		h := make([]float64, W*H)
		for i := range h {
			c := hImg.Pix[i*4:]
			h[i] = .299*float64(c[0]) + .587*float64(c[1]) + .114*float64(c[2])
		}
		srt := append([]float64(nil), h...)
		sort.Float64s(srt)
		pct := func(q float64) float64 { return srt[int(math.Round(q/100*float64(len(srt)-1)))] }
		lo, hi := pct(1), pct(99.5)
		span := math.Max(1e-3, hi-lo)
		var ddn, clim *image.NRGBA
		if d := load("pyro/"+code+"/"+code+"_ddn.dds", 1024); d != nil {
			ddn = resizeImg(d, W, H)
		}
		if c := load("pyro/"+code+"/"+code+"_clim.dds", 1024); c != nil {
			clim = blurImg(resizeImg(c, W, H), 4)
		}
		Lx, Ly, Lz := -.5, .45, .74
		ln := math.Sqrt(Lx*Lx + Ly*Ly + Lz*Lz)
		Lx, Ly, Lz = Lx/ln, Ly/ln, Lz/ln
		hn := make([]float64, W*H)
		for i, v := range h {
			hn[i] = math.Min(1, math.Max(0, (v-lo)/span))
		}
		o := image.NewNRGBA(image.Rect(0, 0, W, H))
		for y := 0; y < H; y++ {
			for x := 0; x < W; x++ {
				i := y*W + x
				// palette ramp, low to high ground
				t := hn[i] * float64(len(pal)-1)
				k := min(int(t), len(pal)-2)
				f := t - float64(k)
				var col [3]float64
				for c := 0; c < 3; c++ {
					col[c] = pal[k][c]*(1-f) + pal[k+1][c]*f
				}
				var nx, ny, nz float64
				if ddn != nil {
					p := ddn.Pix[i*4:]
					nx, ny = float64(p[0])/127.5-1, float64(p[1])/127.5-1
					nz = math.Sqrt(math.Min(1, math.Max(0, 1-nx*nx-ny*ny)))
				} else {
					at := func(xx, yy int) float64 { return hn[min(max(yy, 0), H-1)*W+min(max(xx, 0), W-1)] * 40 }
					gx := (at(x+1, y) - at(x-1, y)) / 2
					gy := (at(x, y+1) - at(x, y-1)) / 2
					nx, ny, nz = -gx, -gy, 1
					n := math.Sqrt(nx*nx + ny*ny + nz*nz)
					nx, ny, nz = nx/n, ny/n, nz/n
				}
				shade := math.Min(1, math.Max(0, nx*Lx+ny*Ly+nz*Lz))*.55 + .6
				if clim != nil {
					m := .85 + .3*float64(clim.Pix[i*4])/255
					for c := 0; c < 3; c++ {
						col[c] *= m
					}
				}
				o.SetNRGBA(x, y, color.NRGBA{clamp8(col[0] * shade), clamp8(col[1] * shade), clamp8(col[2] * shade), 255})
			}
		}
		out = fitImg(o, capFor(5))
	}
	var buf bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, out); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func clamp8(v float64) uint8 { return uint8(math.Min(255, math.Max(0, math.Round(v)))) }

// fitImg: scaled down (box filter) so its longer side is at most cap, opaque.
func fitImg(img *image.NRGBA, cap int) *image.NRGBA {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	if max(W, H) <= cap {
		for i := 3; i < len(img.Pix); i += 4 {
			img.Pix[i] = 255
		}
		return img
	}
	sc := float64(cap) / float64(max(W, H))
	return resizeImg(img, max(1, int(math.Round(float64(W)*sc))), max(1, int(math.Round(float64(H)*sc))))
}

// resizeImg: area-averaged when shrinking, bilinear when growing.
func resizeImg(img *image.NRGBA, w, h int) *image.NRGBA {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	o := image.NewNRGBA(image.Rect(0, 0, w, h))
	if W == w && H == h {
		copy(o.Pix, img.Pix)
		return o
	}
	sx, sy := float64(W)/float64(w), float64(H)/float64(h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var acc [4]float64
			if sx >= 1 && sy >= 1 {
				x0, x1 := int(float64(x)*sx), max(int(float64(x)*sx)+1, int(float64(x+1)*sx))
				y0, y1 := int(float64(y)*sy), max(int(float64(y)*sy)+1, int(float64(y+1)*sy))
				n := 0.0
				for yy := y0; yy < min(y1, H); yy++ {
					for xx := x0; xx < min(x1, W); xx++ {
						p := img.Pix[(yy*W+xx)*4:]
						for c := 0; c < 4; c++ {
							acc[c] += float64(p[c])
						}
						n++
					}
				}
				for c := range acc {
					acc[c] /= math.Max(1, n)
				}
			} else {
				fx, fy := (float64(x)+.5)*sx-.5, (float64(y)+.5)*sy-.5
				x0, y0 := int(math.Floor(fx)), int(math.Floor(fy))
				tx, ty := fx-float64(x0), fy-float64(y0)
				px := func(xx, yy int) []uint8 {
					return img.Pix[(min(max(yy, 0), H-1)*W+min(max(xx, 0), W-1))*4:]
				}
				a, b, c, d := px(x0, y0), px(x0+1, y0), px(x0, y0+1), px(x0+1, y0+1)
				for k := 0; k < 4; k++ {
					acc[k] = (float64(a[k])*(1-tx)+float64(b[k])*tx)*(1-ty) + (float64(c[k])*(1-tx)+float64(d[k])*tx)*ty
				}
			}
			q := o.Pix[(y*w+x)*4:]
			for c := 0; c < 3; c++ {
				q[c] = clamp8(acc[c])
			}
			q[3] = 255
		}
	}
	return o
}

// blurImg: a box blur run three times (close to a Gaussian of that radius).
func blurImg(img *image.NRGBA, r int) *image.NRGBA {
	W, H := img.Rect.Dx(), img.Rect.Dy()
	cur := image.NewNRGBA(img.Rect)
	copy(cur.Pix, img.Pix)
	tmp := image.NewNRGBA(img.Rect)
	for pass := 0; pass < 3; pass++ {
		for y := 0; y < H; y++ {
			for x := 0; x < W; x++ {
				var acc [3]float64
				n := 0.0
				for k := -r; k <= r; k++ {
					p := cur.Pix[(y*W+min(max(x+k, 0), W-1))*4:]
					acc[0], acc[1], acc[2] = acc[0]+float64(p[0]), acc[1]+float64(p[1]), acc[2]+float64(p[2])
					n++
				}
				q := tmp.Pix[(y*W+x)*4:]
				q[0], q[1], q[2], q[3] = clamp8(acc[0]/n), clamp8(acc[1]/n), clamp8(acc[2]/n), 255
			}
		}
		for y := 0; y < H; y++ {
			for x := 0; x < W; x++ {
				var acc [3]float64
				n := 0.0
				for k := -r; k <= r; k++ {
					p := tmp.Pix[(min(max(y+k, 0), H-1)*W+x)*4:]
					acc[0], acc[1], acc[2] = acc[0]+float64(p[0]), acc[1]+float64(p[1]), acc[2]+float64(p[2])
					n++
				}
				q := cur.Pix[(y*W+x)*4:]
				q[0], q[1], q[2], q[3] = clamp8(acc[0]/n), clamp8(acc[1]/n), clamp8(acc[2]/n), 255
			}
		}
	}
	return cur
}

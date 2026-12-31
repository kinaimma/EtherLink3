package live

// Station models for the Star Map (Ether Link 3.1, KinaImma 12-27: "pull models for the actual stations and create
// hologram replicas… textures and lighting and shading correct like our armor system").
//
// Each station is placed in its system by an object container of its own (rest stops: reststop_ext/rs_ext_cru-l1.socpak,
// Everus Harbor rs_ext_hur-leo1, the gateways rs_ext_stan-terra_jp1, the orbital platforms util_a_orbital_001…). Its
// .soc files place the hull pieces (IncludedObjects brushes and entities, as ship interiors: interior.go), and its
// .entxml files place child containers (docking arms and rings, the refinery deck, weapon platforms, and the rooms
// inside). The outside is the container's own pieces plus its outside children; rooms, shops, clinics, lifts, spawn
// closets and the defence turrets kilometres out are left out, and so are pieces smaller than a ship's cockpit (lights, signs, props): from outside they
// don't show, and leaving them out keeps a station to a few thousand pieces of a few hundred kinds.
//
// item/station.<base>.json.gz (base: the container's file name without .socpak) has the interior document's shape:
// {"mats": [...], "items": {id: piece}, "interior": [{item, place}], "means": {...}, "bb": [6]} so the viewer draws it
// with the same materials and textures as ships and armor.

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"path"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/mtl"
)

// reStInside: child containers that are rooms or set-up (never seen from outside)
var reStInside = regexp.MustCompile(`(?i)/int/|contestedzone|viewroom|_int_|_int\.socpak|/shops/|/setup/|medical|clinic|reststop_entry|rs_entry|rs_habs|reststop_hab|lobby|elev|spawn|action_area|lightgroup|_overlay|hangar_int|/room/|sideroom|/uni/|weapon_platform|wpn_pltfrm`)

// reStProp: small or flat pieces that don't read from outside at map scale
var reStProp = regexp.MustCompile(`(?i)/prop/|light_|_light|lightfixture|light_fixture|/sign/|sign_|billboard|decal|/lights?/|cable|_wire|pipe_electric|ladder|railing|_rail_|vent_|/screen/|holo_`)

// stMinSize: pieces whose largest side is under this (metres) are left out (12-27: 2.5 m kept thousands of small
// pieces; the maximized model took far too long to come in)
const stMinSize = 6.0

// reStInner (12-27): the rooms, machinery and fittings built into the station's own containers (anything from a
// building set's int/ folder: refinery pipes, hangar ceilings and walkways; smelters, machine rooms, loading bays) and
// the greebles and effect volumes on it: hidden inside or too fine to see in the model (KinaImma: don't render the
// interior). 12-31: skipped before they're read, which is most of a station's build time.
var reStInner = regexp.MustCompile(`(?i)/int/|(^|[/._])room|smelter|loadingbay|loading_bay|hangar_wall|hangar_int|nebula|greeble|corridor|hallway|_interior|/interior/|elevator|_lift_|stair|_door|airlock|_floor_`)

// stTexMax: the most colour textures a station model carries (the ones covering the most of it); the rest of its
// surfaces take their material's own colour. 12-27: 869 textures (colour, normal, gloss, wear…) for CRU-L1.
const stTexMax = 80

// stLOD: the detail level station pieces are read at (the game's _lod1…_lod4 files; the lightest one there is up to
// this, the full mesh when a piece has none). A rest stop at full detail is about 28 million triangles; at level 3 it
// draws in a browser beside the game.
var stLOD = 4

// stLodGeo: the lightest detail level of geo up to stLOD that the archive has, or ""
func (s *Source) stLodGeo(geo string) string { return s.lodUpTo(geo, stLOD) }

type stChild struct {
	oc string
	T  [16]float64
}

// stChildren: the containers a container places, with where (position, rotation, scale from each .entxml)
func (s *Source) stChildren(raw []byte) []stChild {
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil
	}
	var out []stChild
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
		oc := ""
		eachEl(root, func(el *mtl.El) {
			for k, v := range el.Attr {
				if strings.EqualFold(k, "objectcontainer") && v != "" && oc == "" {
					oc = v
				}
			}
		})
		if oc == "" {
			continue
		}
		T := quatT(csv(root.S("Pos"), 0, 0, 0), csv(root.S("Rotate"), 1, 0, 0, 0), csv(root.S("Scale"), 1, 1, 1))
		out = append(out, stChild{oc: oc, T: T})
	}
	return out
}

// stPath: a station container's archive path from its file name (the Star Map's "st")
func (s *Source) stPath(base string) string {
	want := "/" + strings.ToLower(base) + ".socpak"
	for i := range s.A.Entries {
		n := strings.ToLower(strings.ReplaceAll(s.A.Entries[i].Name, "\\", "/"))
		if strings.HasSuffix(n, want) && strings.Contains(n, "objectcontainers/") {
			return s.A.Entries[i].Name
		}
	}
	return ""
}

// StationBase: the file name the Star Map keeps for a station's container (lower case, no folder, no .socpak)
func StationBase(oc string) string {
	return strings.ToLower(strings.TrimSuffix(path.Base(strings.ReplaceAll(oc, "\\", "/")), path.Ext(oc)))
}

// stationPieces walks the container and its outside children.
// stSpot: a place inside the station (a hangar, a shop, the clinic…) and where it is, for the map inside the hologram
type stSpot struct {
	Kind string     `json:"kind"`
	Name string     `json:"name"`
	Pos  [3]float64 `json:"pos"`
}

// reStSpot: what an inside container is, by its file name
var reStSpots = []struct {
	re   *regexp.Regexp
	kind string
}{
	{regexp.MustCompile(`(?i)hangar`), "hangar"},
	{regexp.MustCompile(`(?i)/shops?/|_shop|shop_|store|kiosk|vendor|cousin|platinum|casaba|dumper|centermass|liveFire|garrity|conscientious|refinery_shop|tdd|commex`), "shop"},
	{regexp.MustCompile(`(?i)medical|clinic|med_bay|medbay`), "clinic"},
	{regexp.MustCompile(`(?i)habs?\b|_hab_|reststop_hab|rs_habs|habitation`), "habs"},
	{regexp.MustCompile(`(?i)elev|lift`), "lift"},
	{regexp.MustCompile(`(?i)lobby|reststop_entry|rs_entry|landing|asop|atc`), "lobby"},
	{regexp.MustCompile(`(?i)refinery`), "refinery"},
	{regexp.MustCompile(`(?i)cargo|freight|loading`), "cargo"},
}

// stationPieces: the outside pieces of a station container at detail level up to lod, dropping pieces smaller than
// minSize metres; spots (if not nil) gets the inside containers it skips, with where they are
func (s *Source) stationPieces(p string, lod int, minSize float64, spots *[]stSpot) []map[string]any {
	var out []map[string]any
	seen := 0
	var walk func(p string, C [16]float64, depth int)
	walk = func(p string, C [16]float64, depth int) {
		if depth > 5 || seen > 400 {
			return
		}
		seen++
		k := strings.TrimPrefix(strings.ReplaceAll(p, "\\", "/"), "/")
		if strings.HasPrefix(strings.ToLower(k), "data/") {
			k = k[5:]
		}
		raw := s.read("Data/" + k)
		if raw == nil {
			if e, ok := s.A.Find("Data/" + k); ok {
				raw, _ = s.A.Read(e)
			}
		}
		if raw == nil {
			return
		}
		zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
		if err != nil {
			return
		}
		boxes := map[string][2][3]float64{}
		for _, zf := range zr.File {
			if !strings.HasSuffix(strings.ToLower(zf.Name), ".soc") {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				continue
			}
			b, _ := io.ReadAll(rc)
			rc.Close()
			objs, err := parseSoc(b)
			if err != nil {
				continue
			}
			for _, ob := range objs {
				if ob.geo != "" && (reStProp.MatchString(ob.geo) || reStInner.MatchString(ob.geo)) {
					continue
				}
				var it map[string]any
				if ob.geo != "" {
					it = s.convPathLOD(ob.geo, s.lodUpTo(ob.geo, lod), ob.mtl, ob.pal)
				} else if g, ok := s.DB.ByGUID[strings.ToLower(ob.rec)]; ok {
					it = s.conv(strings.TrimPrefix(s.DB.RecordName(g), "EntityClassDefinition."))
				}
				if it == nil || reHelper.MatchString(str(it["mesh"])) {
					continue
				}
				mk := str(it["mesh"])
				bx, ok := boxes[mk]
				if !ok {
					lo, hi, ok2 := meshBox(s.meshes[mk])
					if !ok2 {
						continue
					}
					bx = [2][3]float64{lo, hi}
					boxes[mk] = bx
				}
				if math.Max(bx[1][0]-bx[0][0], math.Max(bx[1][1]-bx[0][1], bx[1][2]-bx[0][2])) < minSize {
					continue
				}
				W := mul(C, ob.T)
				pl := make([]any, 16)
				for col := 0; col < 4; col++ {
					for row := 0; row < 4; row++ {
						pl[col*4+row] = W[row*4+col]
					}
				}
				x := map[string]any{}
				for k, v := range it {
					x[k] = v
				}
				x["place"] = pl
				x["src"] = path.Base(k)
				out = append(out, x)
			}
		}
		for _, c := range s.stChildren(raw) {
			if reStInside.MatchString(c.oc) {
				if spots != nil {
					W := mul(C, c.T)
					for _, k := range reStSpots {
						if k.re.MatchString(c.oc) {
							*spots = append(*spots, stSpot{k.kind, strings.TrimSuffix(path.Base(strings.ReplaceAll(c.oc, "\\", "/")), ".socpak"), s.stSpotAt(c.oc, W)})
							break
						}
					}
				}
				continue
			}
			walk(c.oc, mul(C, c.T), depth+1)
		}
	}
	I := [16]float64{1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}
	walk(p, I, 0)
	return out
}

// Station builds (once) item/station.<base>.json.gz and its file list (kept under "station.<base>").
func (s *Source) Station(base string) (*ShipFiles, error) {
	base = strings.ToLower(base)
	if base == "" || strings.ContainsAny(base, "/\\") {
		return nil, fmt.Errorf("bad station name")
	}
	p := s.stPath(base)
	if p == "" {
		return nil, fmt.Errorf("no station container %s", base)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	key := "station." + base
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	var spots []stSpot
	ps := s.stationPieces(p, stLOD, stMinSize, &spots)
	if len(ps) == 0 {
		return nil, fmt.Errorf("no pieces in %s", base)
	}
	ps = s.stMain(ps)
	items := map[string]any{}
	var mats []any
	matIdx := map[string]int{}
	pl := make([]any, len(ps))
	bb := [6]float64{math.Inf(1), math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1), math.Inf(-1)}
	for i, x := range ps {
		id := str(x["id"])
		if _, ok := items[id]; !ok {
			it := slim(x)
			delete(it, "place")
			delete(it, "src")
			if ml, ok := it["materials"]; ok {
				k, _ := json.Marshal(ml)
				n, seen := matIdx[string(k)]
				if !seen {
					n = len(mats)
					matIdx[string(k)] = n
					mats = append(mats, ml)
				}
				delete(it, "materials")
				it["mat"] = n
			}
			items[id] = it
		}
		pl[i] = map[string]any{"item": id, "place": x["place"], "src": x["src"]}
		if _, _, pb, ok := s.stPiece(x); ok { // the drawn box, as the hologram's (same framing in both)
			for a := 0; a < 3; a++ {
				bb[a], bb[a+3] = math.Min(bb[a], pb[a]), math.Max(bb[a+3], pb[a+3])
			}
		}
	}
	stSlimTextures(ps, items, mats)
	texs := s.roleTextures(ps)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	j, _ := json.Marshal(map[string]any{"mats": mats, "items": items, "interior": pl, "means": mn, "bb": bb[:], "spots": spots})
	f := &ShipFiles{Doc: gz(j), Textures: texs, Means: mn}
	seen := map[string]bool{}
	for _, x := range ps {
		if k := str(x["mesh"]); k != "" && !seen[k] {
			if _, ok := s.meshes[k]; ok {
				seen[k] = true
				f.Meshes = append(f.Meshes, k)
			}
		}
	}
	log.Printf("live: station %s: %d pieces, %d kinds, %d textures", base, len(ps), len(items), len(texs))
	s.files[key] = f
	return f, nil
}

// stSlimTextures (12-27): a station model keeps only the colour textures that cover the most of it (stTexMax), and no
// normal, gloss, wear, blend or decal maps: the maximized model has to come in within seconds. The materials are copied
// first (the converted items are shared with everything else the source builds).
func stSlimTextures(ps []map[string]any, items map[string]any, mats []any) {
	use := map[string]float64{}
	colOf := func(mt map[string]any) []string {
		var out []string
		if t := str(m(m(mt["textures"])["TexSlot1"])["png"]); t != "" {
			out = append(out, t)
		}
		ls, _ := mt["layers"].([]any)
		for _, l := range ls {
			if d := str(m(l)["diff"]); d != "" {
				out = append(out, d)
			}
		}
		return out
	}
	for _, x := range ps {
		ml, _ := x["materials"].([]map[string]any)
		if len(ml) == 0 {
			continue
		}
		w := float64(toInt(x["ni"])/3+1) / float64(len(ml))
		for _, mt := range ml {
			for _, t := range colOf(mt) {
				use[t] += w
			}
		}
	}
	names := make([]string, 0, len(use))
	for t := range use {
		names = append(names, t)
	}
	sort.Slice(names, func(i, j int) bool { return use[names[i]] > use[names[j]] })
	keep := map[string]bool{}
	for i, t := range names {
		if i >= stTexMax {
			break
		}
		keep[t] = true
	}
	slim := func(mt map[string]any) map[string]any {
		var c map[string]any
		b, _ := json.Marshal(mt)
		json.Unmarshal(b, &c)
		T := map[string]any{}
		if t := m(m(c["textures"])["TexSlot1"]); keep[str(t["png"])] {
			T["TexSlot1"] = t
		}
		c["textures"] = T
		if ls, ok := c["layers"].([]any); ok {
			for _, l := range ls {
				L := m(l)
				if !keep[str(L["diff"])] {
					delete(L, "diff")
				}
				delete(L, "ddna")
			}
		}
		return c
	}
	for _, x := range ps {
		ml, _ := x["materials"].([]map[string]any)
		out := make([]map[string]any, len(ml))
		for i, mt := range ml {
			out[i] = slim(mt)
		}
		x["materials"] = out
		if pal := m(x["palette"]); pal != nil && pal["decalPng"] != nil {
			c := map[string]any{}
			for k, v := range pal {
				c[k] = v
			}
			delete(c, "decalPng")
			x["palette"] = c
		}
	}
	// the document's shared material lists, the same way
	for i, ml := range mats {
		if l, ok := ml.([]map[string]any); ok {
			out := make([]map[string]any, len(l))
			for k, mt := range l {
				out[k] = slim(mt)
			}
			mats[i] = out
		}
	}
	for _, it := range items {
		if im, ok := it.(map[string]any); ok {
			if pal := m(im["palette"]); pal != nil && pal["decalPng"] != nil {
				c := map[string]any{}
				for k, v := range pal {
					c[k] = v
				}
				delete(c, "decalPng")
				im["palette"] = c
			}
		}
	}
}

// stMain (12-27): only the station's own structure, as the hologram keeps it (stCluster): pieces placed hundreds of
// metres out pulled the model off centre and shrank it in the view
func (s *Source) stMain(ps []map[string]any) []map[string]any {
	boxes := make([][6]float64, 0, len(ps))
	tris := make([]int, 0, len(ps))
	idx := make([]int, 0, len(ps))
	for i, x := range ps {
		_, di, pb, ok := s.stPiece(x) // what's drawn (hidden volumes can be kilometres wide)
		if !ok {
			continue
		}
		boxes = append(boxes, pb)
		tris = append(tris, len(di)/3)
		idx = append(idx, i)
	}
	if len(boxes) < 8 {
		return ps
	}
	keep := stCluster(boxes, tris, stLinkM)
	out := make([]map[string]any, 0, len(ps))
	for k, i := range idx {
		if keep[k] {
			out = append(out, ps[i])
		}
	}
	return out
}

// stSpotAt (12-31): where a room really is. A shop or hab container's own origin can sit far from what it holds (the
// shops showed out in space), so it's the middle (median) of the pieces and containers it places, in station space.
func (s *Source) stSpotAt(oc string, W [16]float64) [3]float64 {
	at := [3]float64{W[3], W[7], W[11]}
	k := strings.TrimPrefix(strings.ReplaceAll(oc, "\\", "/"), "/")
	if strings.HasPrefix(strings.ToLower(k), "data/") {
		k = k[5:]
	}
	raw := s.read("Data/" + k)
	if raw == nil {
		if e, ok := s.A.Find("Data/" + k); ok {
			raw, _ = s.A.Read(e)
		}
	}
	if raw == nil {
		return at
	}
	var xs, ys, zs []float64
	add := func(T [16]float64) {
		P := mul(W, T)
		xs, ys, zs = append(xs, P[3]), append(ys, P[7]), append(zs, P[11])
	}
	if zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw))); err == nil {
		for _, zf := range zr.File {
			if !strings.HasSuffix(strings.ToLower(zf.Name), ".soc") {
				continue
			}
			rc, err := zf.Open()
			if err != nil {
				continue
			}
			b, _ := io.ReadAll(rc)
			rc.Close()
			objs, err := parseSoc(b)
			if err != nil {
				continue
			}
			for _, ob := range objs {
				if ob.geo != "" {
					add(ob.T)
				}
			}
		}
	}
	for _, c := range s.stChildren(raw) {
		add(c.T)
	}
	if len(xs) == 0 {
		return at
	}
	med := func(v []float64) float64 { sort.Float64s(v); return v[len(v)/2] }
	return [3]float64{med(xs), med(ys), med(zs)}
}

package live

// Ship weapon and component libraries (Ether Link 3), a Go port of m3d-proto's build_wpn_pack.py / build_cmp_pack.py, for
// Shipyard swaps and the Armory viewers:
//   item/wpn.<CLASS>.json.gz / item/cmp.<CLASS>.json.gz  {id, kind, guid, parts: [mesh item + place], attach: [{port, m}]}
//     guns: the gun plus its default parts (barrel, mechanism, power, ventilation) on the gun's helper nodes;
//     racks / rocket pods: the rack and its missile attach nodes in tube order; missiles and components: the item.
//   mesh ids are per geometry file ("w_" / "c_" + file name + hash), so variants that share a model share the mesh.
// Which items are in the libraries is the 2.x selection (gamedata/live/wsel.json, csel.json: class -> [kind, geometry, uuid]).

import (
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

type libNode struct {
	name string // lower-case
	m    anim.M4
}

// libNodes: an item's mesh nodes in node order, first of each name (build_wpn_pack.py's nodes())
func (s *Source) libNodes(rec string) []libNode {
	if n, ok := s.lnodes[rec]; ok {
		return n
	}
	var out []libNode
	defer func() { s.lnodes[rec] = out }()
	geo := str(s.Info(rec)["geo"])
	cga := s.read(geo)
	if cga == nil {
		return out
	}
	names, mats, err := ivo.Nodes(cga)
	if err != nil {
		return out
	}
	seen := map[string]bool{}
	for k, n := range names {
		if seen[n] {
			continue
		}
		seen[n] = true
		var A anim.M4
		copy(A[:12], mats[k][:])
		A[15] = 1
		out = append(out, libNode{strings.ToLower(n), A})
	}
	return out
}

var reLibTrail = regexp.MustCompile(`\d+$`)

func (s *Source) libFind(rec, port string) (anim.M4, bool) {
	N := s.libNodes(rec)
	p := strings.ToLower(port)
	lo := map[string]anim.M4{}
	var order []string
	for _, n := range N { // {k.lower(): v}: a later node of the same lower-case name wins
		if _, ok := lo[n.name]; !ok {
			order = append(order, n.name)
		}
		lo[n.name] = n.m
	}
	if A, ok := lo[p]; ok {
		return A, true
	}
	stem := reLibTrail.ReplaceAllString(p, "")
	for _, k := range order {
		if strings.HasPrefix(k, "hardpoint_") && strings.HasPrefix(k[10:], stem) {
			return lo[k], true
		}
	}
	for _, k := range order {
		if stem != "" && strings.Contains(k, stem) {
			return lo[k], true
		}
	}
	return anim.M4{}, false
}

func geoKey(prefix, geo string) string {
	g := strings.ToLower(geo)
	base := regexp.MustCompile(`[^A-Za-z0-9_]+`).ReplaceAllString(strings.TrimSuffix(path.Base(g), path.Ext(g)), "_")
	h := md5.Sum([]byte(g))
	return prefix + base + "_" + hex.EncodeToString(h[:])[:6]
}

var (
	reMissilePort = regexp.MustCompile(`(?i)missile|rocket|torpedo|bomb|_attach`)
	reLibSkip     = regexp.MustCompile(`(?i)controller|weapon_rack|magazine|ammo`)
)

// libConv: an item as a library part (mesh under its geometry key)
func (s *Source) libConv(prefix, rec string) map[string]any {
	it := s.conv(rec)
	if it == nil {
		return nil
	}
	key := geoKey(prefix, str(s.Info(rec)["geo"]))
	if b, ok := s.meshes[key]; ok {
		if prev, ok := s.libGeo[key]; ok && prev != [2]int{it["nv"].(int), it["ni"].(int)} { // same file name, other content
			key = key + "_" + rec[max(0, len(rec)-6):]
		}
		_ = b
	}
	if _, ok := s.meshes[key]; !ok {
		s.meshes[key] = s.meshes[rec]
		s.libGeo[key] = [2]int{it["nv"].(int), it["ni"].(int)}
	}
	x := map[string]any{}
	for k, v := range it {
		x[k] = v
	}
	x["mesh"], x["item"] = key, rec
	return x
}

func colMajor(W anim.M4) []any {
	pl := make([]any, 16)
	for col := 0; col < 4; col++ {
		for row := 0; row < 4; row++ {
			pl[col*4+row] = W[row*4+col]
		}
	}
	return pl
}

var libKeep = []string{"mesh", "nv", "ni", "groups", "materials", "palette", "wear", "place", "item", "path"}

func libSlim(x map[string]any) map[string]any {
	o := map[string]any{}
	for _, k := range libKeep {
		if v, ok := x[k]; ok {
			o[k] = v
		}
	}
	return o
}

// Library builds (once) item/wpn.<cls>.json.gz or item/cmp.<cls>.json.gz (kind from the selection; prefix "wpn" / "cmp").
func (s *Source) Library(prefix, rec, kind, guid string) (*ShipFiles, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key := prefix + "." + rec
	if f, ok := s.files[key]; ok {
		return f, nil
	}
	mp := map[string]string{"wpn": "w_", "cmp": "c_"}[prefix]
	top := s.libConv(mp, rec)
	if top == nil {
		return nil, fmt.Errorf("no geometry for %s", rec)
	}
	top["place"], top["path"] = colMajor(anim.Ident()), ""
	parts := []map[string]any{top}
	attach := []any{}
	if kind == "rack" {
		var ports []string
		ps, _ := s.Info(rec)["ports"].([]any)
		for _, p := range ps {
			q := m(p)
			ts, _ := q["Types"].([]any)
			for _, t := range ts {
				if tt := str(m(t)["Type"]); tt == "Missile" || tt == "Bomb" {
					ports = append(ports, str(q["Name"]))
					break
				}
			}
		}
		if len(ports) == 0 {
			es, _ := m(s.Info(rec)["loadout"])["entries"].([]any)
			for _, e := range es {
				if pn := str(m(e)["itemPortName"]); reMissilePort.MatchString(pn) {
					ports = append(ports, pn)
				}
			}
		}
		uniq := map[string]bool{}
		var up []string
		for _, p := range ports {
			if p != "" && !uniq[p] {
				uniq[p] = true
				up = append(up, p)
			}
		}
		tok := func(n string) []string { // digits and the text between them (Python's re.split(r"(\d+)"))
			var o []string
			n = strings.ToLower(n)
			for _, loc := range regexp.MustCompile(`\d+|\D+`).FindAllString(n, -1) {
				o = append(o, loc)
			}
			return o
		}
		less := func(a, b string) bool {
			ta, tb := tok(a), tok(b)
			for i := 0; i < len(ta) && i < len(tb); i++ {
				if ta[i] == tb[i] {
					continue
				}
				na, ea := strconv.Atoi(ta[i])
				nb, eb := strconv.Atoi(tb[i])
				if ea == nil && eb == nil {
					return na < nb
				}
				return ta[i] < tb[i]
			}
			return len(ta) < len(tb)
		}
		sort.SliceStable(up, func(a, b int) bool { return less(up[a], up[b]) })
		for _, pn := range up {
			if A, ok := s.libFind(rec, pn); ok {
				pl := colMajor(A)
				for i, v := range pl {
					pl[i] = float64(int64(v.(float64)*1e5+copysign(0.5, v.(float64)))) / 1e5
				}
				attach = append(attach, map[string]any{"port": pn, "m": pl})
			}
		}
	} else {
		var walk func(lo map[string]any, parent string, place anim.M4, pth string, depth int)
		walk = func(lo map[string]any, parent string, place anim.M4, pth string, depth int) {
			if depth > 8 {
				return
			}
			es, _ := lo["entries"].([]any)
			for _, e := range es {
				c, pn := cls(m(e)), str(m(e)["itemPortName"])
				if c == "" || reLibSkip.MatchString(c) {
					continue
				}
				A, ok := s.libFind(parent, pn)
				if !ok {
					continue
				}
				W := anim.Mul(place, A)
				P := pn
				if pth != "" {
					P = pth + "/" + pn
				}
				if x := s.libConv(mp, c); x != nil {
					x["place"], x["path"] = colMajor(W), P
					parts = append(parts, x)
				}
				walk(m(m(e)["loadout"]), c, W, P, depth+1)
				walk(m(s.Info(c)["loadout"]), c, W, P, depth+1)
			}
		}
		walk(m(s.Info(rec)["loadout"]), rec, anim.Ident(), "", 0)
	}
	pl := make([]any, len(parts))
	for i, x := range parts {
		pl[i] = libSlim(x)
	}
	doc := map[string]any{"id": rec, "kind": kind, "parts": pl, "attach": attach, "guid": guid}
	texs := s.roleTextures(parts)
	mn := map[string]float64{}
	for _, t := range texs {
		if v, ok := s.Means[t]; ok {
			mn[t] = v
		}
	}
	doc["means"] = mn
	j, _ := json.Marshal(doc)
	f := &ShipFiles{Doc: gz(j), Textures: texs, Means: mn}
	seen := map[string]bool{}
	for _, x := range parts {
		k := str(x["mesh"])
		if !seen[k] {
			seen[k] = true
			f.Meshes = append(f.Meshes, k)
		}
	}
	s.files[key] = f
	return f, nil
}

func copysign(a, b float64) float64 {
	if b < 0 {
		return -a
	}
	return a
}

package live

// AnimInventory (testing, Ether Link 3's doors and lifts): every animation a ship's models can play, so each ship's
// openings can be chosen by hand. For the hull and for every animated item the ship's document places (doors are
// often items of their own), each clip its .chrparams reaches, with the nodes of that model it moves.

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

type AnimClip struct {
	Model string   // "hull" or the item class
	Port  string   // where the item sits ("" for the hull)
	Clip  string   // .caf base name
	Moves []string // the model's nodes the clip keys
}

func (s *Source) AnimInventory(id string, items map[string]string) []AnimClip {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []AnimClip
	add := func(model, port, geo string) {
		cga := s.read(geo)
		cp := s.chrparams(geo)
		if cga == nil || cp == nil {
			return
		}
		_, _, names, err := ivo.NodeTable(cga)
		if err != nil {
			return
		}
		byh := map[uint32]string{}
		for _, n := range names {
			byh[anim.CRC(n)] = n
			byh[anim.CRC(strings.ToLower(n))] = n
		}
		seen := map[string]bool{}
		clip := func(name string, tr map[uint32]*anim.Track) {
			base := strings.TrimSuffix(strings.ToLower(path.Base(strings.ReplaceAll(name, "\\", "/"))), ".caf")
			if seen[base] {
				return
			}
			seen[base] = true
			var mv []string
			for h := range tr {
				if n, ok := byh[h]; ok {
					mv = append(mv, n)
				}
			}
			if len(mv) == 0 {
				return
			}
			sort.Strings(mv)
			out = append(out, AnimClip{model, port, base, mv})
		}
		for _, db := range cp.dbas {
			if b := s.read(db); b != nil {
				if A, err := anim.ReadDBA(b, db); err == nil {
					for k, tr := range A {
						clip(k, tr)
					}
				}
			}
		}
		for _, p := range cp.clips {
			if b := s.read(p); b != nil {
				if A, err := anim.ReadDBA(b, p); err == nil {
					for k, tr := range A {
						clip(k, tr)
					}
				}
				continue
			}
			// a clip packed into a folder's database (#filepath Animations/.../Exterior -> Exterior.dba): take only
			// that clip from it
			base := strings.ToLower(path.Base(p))
			if d := s.cafIndex()[base]; d != "" {
				if b := s.read(d); b != nil {
					if A, err := anim.ReadDBA(b, d); err == nil {
						for k, tr := range A {
							if strings.ToLower(path.Base(strings.ReplaceAll(k, "\\", "/"))) == base {
								clip(k, tr)
							}
						}
					}
				}
			}
		}
	}
	if geo := str(s.Info(id)["geo"]); geo != "" {
		add("hull", "", geo)
	}
	ports := make([]string, 0, len(items))
	for p := range items {
		ports = append(ports, p)
	}
	sort.Strings(ports)
	done := map[string]bool{}
	for _, p := range ports {
		c := items[p]
		if done[c] {
			continue
		}
		done[c] = true
		if in := s.Info(c); in != nil {
			if geo := str(in["geo"]); geo != "" && !strings.HasSuffix(strings.ToLower(geo), ".cdf") {
				add(c, p, geo)
			}
		}
	}
	sort.SliceStable(out, func(a, b int) bool {
		if out[a].Model != out[b].Model {
			return out[a].Model == "hull" || (out[b].Model != "hull" && out[a].Model < out[b].Model)
		}
		return out[a].Clip < out[b].Clip
	})
	return out
}

func (c AnimClip) String() string {
	mv := c.Moves
	more := ""
	if len(mv) > 6 {
		more = fmt.Sprintf(" +%d", len(mv)-6)
		mv = mv[:6]
	}
	where := c.Model
	if c.Port != "" {
		where += " @" + c.Port
	}
	return fmt.Sprintf("%-60s %-48s moves %d: %s%s", where, c.Clip, len(c.Moves), strings.Join(mv, ", "), more)
}

// PlacedItems (testing): every item a ship's default loadout fits, by port path (no geometry built).
func (s *Source) PlacedItems(id string) map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]string{}
	var walk func(lo map[string]any, pth string, depth int)
	walk = func(lo map[string]any, pth string, depth int) {
		if depth > 6 {
			return
		}
		es, _ := lo["entries"].([]any)
		for _, x := range es {
			e := m(x)
			c, pn := cls(e), str(e["itemPortName"])
			if c == "" || pn == "" {
				continue
			}
			np := pn
			if pth != "" {
				np = pth + "/" + pn
			}
			out[np] = c
			walk(m(e["loadout"]), np, depth+1)
			if in := s.Info(c); in != nil {
				walk(m(in["loadout"]), np, depth+1)
			}
		}
	}
	if in := s.Info(id); in != nil {
		walk(m(in["loadout"]), "", 0)
	}
	return out
}

// DoorItems (testing, doors and lifts): the fitted items the game's door controller drives ("Open Exterior" is the
// controller's OpenAllDoors), i.e. items with SCItemDoorParams, with whether the controller skips them.
func (s *Source) DoorItems(id string) []map[string]any {
	items := s.PlacedItems(id)
	s.mu.Lock()
	defer s.mu.Unlock()
	ports := make([]string, 0, len(items))
	for p := range items {
		ports = append(ports, p)
	}
	sort.Strings(ports)
	var out []map[string]any
	for _, p := range ports {
		c := items[p]
		i, ok := s.DB.ByName["EntityClassDefinition."+c]
		if !ok {
			continue
		}
		r := s.DB.Record(i, 5)
		cs, _ := r["Components"].([]any)
		row := map[string]any{"port": p, "item": c}
		door := false
		for _, x := range cs {
			cm := m(x)
			switch str(cm["_type"]) {
			case "SCItemDoorParams":
				door = true
				row["ignored"] = cm["IsIgnoredByDoorController"]
				row["opened"] = cm["IsOpened"]
				row["anim"] = str(m(cm["AnimationParams"])["_type"])
			case "SAttachableComponentParams":
				a := m(cm["AttachDef"])
				row["type"], row["sub"] = a["Type"], a["SubType"]
			case "SAnimationControllerParams":
				row["adb"] = cm["AnimationDatabase"]
				var sc []string
				for _, y := range func() []any { v, _ := cm["ScopeContexts"].([]any); return v }() {
					sc = append(sc, str(m(y)["scopeContext"])+":"+str(m(y)["type"]))
				}
				row["scopes"] = sc
			case "SGeometryResourceParams":
				row["geo"] = str(m(m(m(cm["Geometry"])["Geometry"])["Geometry"])["path"])
			}
		}
		if door || row["type"] == "Door" || row["type"] == "DockingAnimator" || row["type"] == "SeatAccess" {
			row["doorparams"] = door
			out = append(out, row)
		}
	}
	return out
}

// PaletteSweep (testing): every ship, vehicle and ship item whose paint layers need a palette it doesn't name, with the
// default palette it now takes and the paint variant the old rule took ("" = none).
func (s *Source) PaletteSweep(re *regexp.Regexp) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" || !re.MatchString(s.DB.RecordFile(i)) {
			continue
		}
		id := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		in := s.Info(id)
		if in == nil || in["palNeeded"] == nil {
			continue
		}
		out = append(out, fmt.Sprintf("%-50s now %-45s was %s", id, str(in["paletteName"]), str(in["palOld"])))
		delete(s.info, id)
	}
	return out
}

// Audit (testing): one line per ship of what to look at: gear joints that start away from the rest pose, parts riding
// moving gear, meshes the per-axis dequantisation re-fitted, and parts / interior pieces that reach far outside the hull.
func (s *Source) Audit(id string, interior bool) string {
	f0, n0 := ivo.PerAxisFixes.Load(), ivo.NodeFixes.Load()
	doc, err := s.Ship(id)
	if err != nil {
		return id + " " + err.Error()
	}
	var d struct {
		Ship struct {
			Mesh string
			Gear struct{ Nodes map[string][]float64 }
			Anim struct{ Nodes map[string][]float64 }
			Open struct {
				Groups []struct {
					ID    string
					Nodes map[string][]float64
				}
			}
		}
		Parts []struct {
			Mesh, Path string
			Anchor     *int
			Place      []float64
		}
	}
	if zr, err := gzip.NewReader(bytes.NewReader(doc)); err == nil {
		json.NewDecoder(zr).Decode(&d)
	} else {
		json.Unmarshal(doc, &d)
	}
	maxAng := 0.0
	moved := func(n map[string][]float64) int {
		c := 0
		for _, a := range n {
			if len(a) >= 12 && math.Abs(a[0]-1)+math.Abs(a[5]-1)+math.Abs(a[10]-1)+math.Abs(a[3])+math.Abs(a[7])+math.Abs(a[11]) > 1e-3 {
				c++
				maxAng = math.Max(maxAng, math.Acos(math.Max(-1, math.Min(1, (a[0]+a[5]+a[10]-1)/2)))*180/math.Pi)
			}
		}
		return c
	}
	box := func(mesh string) (lo, hi [3]float64, ok bool) {
		b, found := s.Mesh(mesh)
		if !found {
			return
		}
		if zr, err := gzip.NewReader(bytes.NewReader(b)); err == nil {
			b, _ = io.ReadAll(io.LimitReader(zr, 36))
		}
		if len(b) < 36 {
			return
		}
		for a := 0; a < 3; a++ {
			lo[a] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[12+4*a:])))
			hi[a] = float64(math.Float32frombits(binary.LittleEndian.Uint32(b[24+4*a:])))
		}
		return lo, hi, true
	}
	hlo, hhi, _ := box(d.Ship.Mesh)
	out := func(lo, hi [3]float64, pl []float64) float64 {
		w := 0.0
		for _, x := range []float64{lo[0], hi[0]} {
			for _, y := range []float64{lo[1], hi[1]} {
				for _, z := range []float64{lo[2], hi[2]} {
					p := [3]float64{pl[0]*x + pl[4]*y + pl[8]*z + pl[12], pl[1]*x + pl[5]*y + pl[9]*z + pl[13], pl[2]*x + pl[6]*y + pl[10]*z + pl[14]}
					for a := 0; a < 3; a++ {
						w = math.Max(w, math.Max(hlo[a]-p[a], p[a]-hhi[a]))
					}
				}
			}
		}
		return w
	}
	riding, far := 0, []string{}
	for _, p := range d.Parts {
		if p.Anchor != nil {
			k := strconv.Itoa(*p.Anchor)
			if _, g := d.Ship.Gear.Nodes[k]; g {
				if _, a := d.Ship.Anim.Nodes[k]; !a {
					riding++
				}
			}
		}
		if lo, hi, ok := box(p.Mesh); ok && len(p.Place) == 16 {
			if w := out(lo, hi, p.Place); w > 3 {
				far = append(far, fmt.Sprintf("%s %.0fm", p.Path, w))
			}
		}
	}
	g0 := moved(d.Ship.Gear.Nodes)
	gAng := maxAng
	openMoved := 0
	for _, g := range d.Ship.Open.Groups {
		openMoved += moved(g.Nodes)
	}
	line := fmt.Sprintf("%-34s gear0 %3d (%3.0f°) open0 %3d  riding %3d  refit %3d nodefix %d  farparts %d %v", id, g0, gAng, openMoved, riding,
		ivo.PerAxisFixes.Load()-f0, ivo.NodeFixes.Load()-n0, len(far), far[:min(3, len(far))])
	if interior {
		f1, n1 := ivo.PerAxisFixes.Load(), ivo.NodeFixes.Load()
		if fi, err := s.Interior(id); err == nil {
			var it struct {
				Interior []struct {
					Item  string
					Place []float64
					Src   string
				}
				Items map[string]struct{ Mesh string }
			}
			if zr, err := gzip.NewReader(bytes.NewReader(fi.Doc)); err == nil {
				json.NewDecoder(zr).Decode(&it)
			}
			n, ex := 0, []string{}
			for _, x := range it.Interior {
				if lo, hi, ok := box(it.Items[x.Item].Mesh); ok && len(x.Place) == 16 {
					if w := out(lo, hi, x.Place); w > 1 {
						n++
						if len(ex) < 3 || w > 20 {
							ex = append(ex, fmt.Sprintf("%s %.0fm (%s) box %.1f..%.1f", it.Items[x.Item].Mesh, w, x.Src, lo, hi))
						}
					}
				}
			}
			line += fmt.Sprintf("  | interior %d pieces, refit %d, nodefix %d, outside %d %v", len(it.Interior), ivo.PerAxisFixes.Load()-f1, ivo.NodeFixes.Load()-n1, n, ex)
		}
		s.Release("interior." + id)
	}
	s.Release(id)
	return line
}

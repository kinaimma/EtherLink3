package live

// Doors, ramps and lifts (Ether Link 3). "Open all" copies the game's Open Exterior: the ship's door controller
// (Controller_Door, SCItemDoorControllerParams.OpenAllInteraction, shown as "Open Exterior") opens every fitted
// Door item it doesn't skip (SCItemDoorParams.IsIgnoredByDoorController). To that we add the hull's own doors,
// hatches, ramps, lifts, ladders and component panels (clips on the hull model, picked by name). What the controller
// skips (blast shields, the Railen's cargo armour, docking bays) and the hull moves only one ship family has are the
// "specials": each gets its own button, from the hand-reviewed list in gamedata/live/openings.json.
//
//   - ship.open = {frames, groups: [{id, label, len, nodes: {hull node: F x 12}}]}: group 0 is Open all; per frame the
//     node's move from the closed pose, D(t) = W(t)·W(0)⁻¹ (as the gear doors);
//   - each moving item gets its own mesh built at its open clip's first frame (closed), vertices sorted by node, and
//     ship.skin[<mesh>] = {tl: "open", g: group, span, frames, bones};
//   - hull nodes the landing gear or the fold animation move stay with those.

import (
	"fmt"
	"log"
	"math"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"sccompanion/internal/anim"
)

// Special: one reviewed opening with its own button.
type Special struct {
	Ships []string `json:"ships"`
	Label string   `json:"label"`
	Model string   `json:"model"`          // "hull" or the item class
	Open  string   `json:"open"`           // the clip (.caf base name, no extension)
	Also  []string `json:"also,omitempty"` // more hull clips the same button plays (a left and right pair)
}

type modelClip struct {
	name string // the .chrparams name (or the clip's base name)
	base string // .caf base name, lower case, no extension
	ref  *clipRef
}

// clipsOf: every clip a model's .chrparams reaches, in its order (names first, then the databases' own).
func (s *Source) clipsOf(geo string) []modelClip {
	cp := s.chrparams(geo)
	if cp == nil {
		return nil
	}
	var out []modelClip
	seen := map[string]bool{}
	add := func(name, base string, ref *clipRef) {
		base = strings.TrimSuffix(strings.ToLower(base), ".caf")
		if base == "" || seen[base] {
			return
		}
		seen[base] = true
		out = append(out, modelClip{name, base, ref})
	}
	names := make([]string, 0, len(cp.clips))
	for n := range cp.clips {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if cr := s.keepClip(cp, []string{n}); cr != nil {
			add(n, path.Base(strings.ReplaceAll(cr.clip, "\\", "/")), cr)
		}
	}
	for _, d := range cp.dbas {
		b := s.read(d)
		if b == nil {
			continue
		}
		A, err := anim.ReadDBA(b, d)
		if err != nil {
			continue
		}
		ks := make([]string, 0, len(A))
		for k := range A {
			ks = append(ks, k)
		}
		sort.Strings(ks)
		for _, k := range ks {
			base := path.Base(strings.ReplaceAll(k, "\\", "/"))
			add(base, base, &clipRef{data: b, name: d, clip: base})
		}
	}
	return out
}

var (
	reOpenVerb  = regexp.MustCompile(`(^|_)(open|deploy|extend|opendeploy|opened|extended|lower|down)($|_(left|right|l|r|a|b|c|\d+)$)`)
	reNoOpen    = regexp.MustCompile(`(close|retract|raise|_up$|recoil|clamp|release|spin|running|idle|fire|select|enter|exit|eject|charge|power_|seat|stubby|reload|holster|overheat|_hold|operate|reset|loop|delay|breach|damage|destroy|locked|half)`)
	reGearClip  = regexp.MustCompile(`(landing|_gear|lg_|^lg|vtol|wing|thruster|_flight|nacelle)`)
	reHullSkip  = regexp.MustCompile(`(locker|gunrack|gun_rack|component_case|cabinet|drawer|fridge|storage|inventory|wardrobe|weapon_rack|fuel|missile|weapon|turret|airbrake|engine|stabilizer|intake|torpedo|bomb|(^|_)gun_|tractor|cannon|scanner|grinder|headlight)`)
	reLiftItem  = regexp.MustCompile(`(?i)elevator|lift`)
	reHullOpens = regexp.MustCompile(`(elevator|lift|ladder|door|hatch|ramp|airlock|hangar|hanger|canopy|gate|bay|(^|_)comp(_|$)|component|avionics|cooler|radar|shield_gen|shieldgen|jumpdrive|quantum|powerplant|power_plant|(^|_)panel(_|$)|battery|life_?support|computer|relay|vent|access)`)
)

// openClip: the clip that opens a door item (its .chrparams Door_Open / Open, else a clip named ..._open / ..._deploy).
func openClip(cl []modelClip) *modelClip {
	for _, want := range []string{"door_open", "open", "deploy", "door_deploy"} {
		for i := range cl {
			if strings.ToLower(cl[i].name) == want {
				return &cl[i]
			}
		}
	}
	for i := range cl {
		if reOpenVerb.MatchString(cl[i].base) && !reNoOpen.MatchString(cl[i].base) {
			return &cl[i]
		}
	}
	return nil
}

// hullOpenAll: the hull clips Open all plays (doors, ramps, lifts, ladders, component panels; not gear, weapons or fuel).
func hullOpenAll(id string, cl []modelClip) []modelClip {
	toks := map[string]bool{}
	for _, t := range strings.Split(strings.ToLower(id), "_") {
		toks[t] = true
	}
	var out []modelClip
	for _, c := range cl {
		if !reOpenVerb.MatchString(c.base) || reNoOpen.MatchString(c.base) {
			continue
		}
		var hay []string // the ship's own name out (a Starlifter is not a lift)
		for _, t := range strings.Split(c.base, "_") {
			if !toks[t] {
				hay = append(hay, t)
			}
		}
		h := strings.Join(hay, "_")
		if reGearClip.MatchString(h) || reHullSkip.MatchString(h) || !reHullOpens.MatchString(h) {
			continue
		}
		out = append(out, c)
	}
	return out
}

type doorKind int

const (
	notDoor  doorKind = iota
	openDoor          // the controller opens it
	skipDoor          // the controller leaves it (a special, or nothing)
)

// doorOf: whether the door controller opens a fitted item. Lift doors it leaves to their lift open with Open all too.
func (s *Source) doorOf(item string) doorKind {
	i, ok := s.DB.ByName["EntityClassDefinition."+item]
	if !ok {
		return notDoor
	}
	r := s.DB.Record(i, 3)
	cs, _ := r["Components"].([]any)
	typ, door, ignored := "", false, false
	for _, x := range cs {
		c := m(x)
		switch str(c["_type"]) {
		case "SCItemDoorParams":
			door = true
			ignored, _ = c["IsIgnoredByDoorController"].(bool)
		case "SAttachableComponentParams":
			typ = str(m(c["AttachDef"])["Type"])
		}
	}
	switch {
	case !door || typ != "Door":
		return notDoor
	case !ignored:
		return openDoor
	case reLiftItem.MatchString(item) && !strings.Contains(strings.ToLower(item), "portal"):
		return openDoor
	}
	return skipDoor
}

type openGroup struct {
	rule      bool // made by the rule (specials.go), not the reviewed list: dropped when it hardly moves
	id, label string
	hull      []modelClip
	items     map[string]*modelClip // part path -> clip
}

func (s *Source) openings(id string, ship map[string]any, parts []map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("live: %s openings skipped: %v", id, r)
		}
	}()
	var lines []string
	logf := func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	defer func() {
		if s.openLog == nil {
			s.openLog = map[string][]string{}
		}
		s.openLog[id] = lines
	}()
	geo := str(s.Info(id)["geo"])
	var hullClips []modelClip
	if geo != "" && !strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		hullClips = s.clipsOf(geo)
	}
	all := &openGroup{id: "all", label: "Open all", items: map[string]*modelClip{}}
	groups := []*openGroup{all}
	special := map[string]*openGroup{} // "hull|clip" or "item|class" -> group
	used := map[string]bool{}          // hull clips a special takes
	byRule := !s.hasHand(id)
	for _, sp := range s.specialsFor(id) { // the reviewed ones (openings.json), else the rule's (specials.go)
		g := &openGroup{rule: byRule, id: "s" + strconv.Itoa(len(groups)), label: sp.Label, items: map[string]*modelClip{}}
		if sp.Model == "hull" {
			want := map[string]bool{strings.ToLower(sp.Open): true}
			for _, a := range sp.Also {
				want[strings.ToLower(a)] = true
			}
			for i := range hullClips {
				if want[hullClips[i].base] {
					g.hull = append(g.hull, hullClips[i])
					used[hullClips[i].base] = true
				}
			}
			if len(g.hull) == 0 {
				continue
			}
		} else {
			special["item|"+sp.Model] = g
		}
		special["clip|"+strings.ToLower(sp.Open)] = g
		groups = append(groups, g)
	}
	for _, c := range hullOpenAll(id, hullClips) {
		if !used[c.base] {
			all.hull = append(all.hull, c)
		}
	}
	clips := map[string][]modelClip{}
	logf("  -- %d hull clips, %d parts", len(hullClips), len(parts))
	for _, p := range parts {
		item, pth := str(p["item"]), str(p["path"])
		if item == "" || pth == "" || p["gear"] != nil {
			continue
		}
		g := special["item|"+item]
		kind := s.doorOf(item)
		if g == nil && kind != openDoor {
			if strings.HasPrefix(item, "Door") {
				logf("  -- %s: %s not opened (%d)", pth, item, kind)
			}
			continue
		}
		ig := str(s.Info(recOf(p))["geo"])
		if ig == "" || strings.HasSuffix(strings.ToLower(ig), ".cdf") {
			logf("  -- %s: no .cga (%s)", pth, ig)
			continue
		}
		cl, ok := clips[ig]
		if !ok {
			cl = s.clipsOf(ig)
			clips[ig] = cl
		}
		var c *modelClip
		if g != nil {
			for i := range cl {
				if g2 := special["clip|"+cl[i].base]; g2 == g {
					c = &cl[i]
				}
			}
		}
		if c == nil {
			c = openClip(cl)
		}
		if c == nil {
			logf("  -- %s: no open clip among %d", pth, len(cl))
			continue
		}
		if g == nil {
			g = all
		}
		g.items[pth] = c
	}
	// hull nodes the gear and the fold animation already move
	owned := map[string]bool{}
	for _, k := range []string{"gear", "anim"} {
		if a, ok := ship[k].(map[string]any); ok {
			if n, ok := a["nodes"].(map[string]any); ok {
				for k := range n {
					owned[k] = true
				}
			}
		}
	}
	skin := map[string]any{}
	if sk, ok := ship["skin"].(map[string]any); ok {
		skin = sk
	}
	shipMeshes := map[string]map[string]any{} // open mesh -> its built entry
	var out []any
	for _, g := range groups {
		if len(g.hull) == 0 && len(g.items) == 0 {
			continue
		}
		gi := len(out)
		total := 1.0
		var rig *nodeRig
		if len(g.hull) > 0 {
			cga := s.read(geo)
			for _, c := range g.hull {
				nr, err := newNodeRig(cga, c.ref)
				if err != nil || len(nr.tr) == 0 {
					logf("  -- hull %s: keys no node (%v)", c.base, err)
					continue
				}
				if rig == nil {
					rig = nr
					continue
				}
				for k, t := range nr.tr {
					if _, ok := rig.tr[k]; !ok {
						rig.tr[k] = t
					}
				}
			}
			if rig != nil {
				rig.end = anim.End(rig.tr)
				total = math.Max(total, rig.end)
			}
			for _, c := range g.hull {
				logf("  %-10s hull %s", g.id, c.base)
			}
		}
		type built struct {
			G     *gearModel
			parts []map[string]any
		}
		models := map[string]*built{}
		var mOrder []string
		for _, p := range parts {
			c := g.items[str(p["path"])]
			if c == nil {
				continue
			}
			item := str(p["item"])
			ig := str(s.Info(recOf(p))["geo"])
			b := models[ig+"|"+c.base]
			if b == nil {
				G, err := s.cgaGear(ig, c.ref)
				if err != nil {
					logf("  -- %s: %v", str(p["path"]), err)
					log.Printf("live: %s opening %s: %v", id, item, err)
					models[ig+"|"+c.base] = &built{}
					continue
				}
				G.id = strings.Replace(G.id, "gear_", "open_", 1) + "_" + reSafe.ReplaceAllString(c.base, "_")
				b = &built{G: G}
				models[ig+"|"+c.base] = b
				mOrder = append(mOrder, ig+"|"+c.base)
				total = math.Max(total, G.end)
			}
			if b.G != nil {
				b.parts = append(b.parts, p)
			}
		}
		nodes := map[string]any{}
		nOwned := 0
		// the hull nodes with geometry of their own (draw groups): only their motion counts as visible below
		geo := map[string]bool{}
		if gn, ok := ship["nodes"].([]any); ok {
			for _, v := range gn {
				geo[strconv.Itoa(int(fnum(v)))] = true
			}
		}
		reach, turn := 0.0, 0.0   // the farthest a moving node's origin goes, and the most it turns (degrees)
		vReach, vTurn := 0.0, 0.0 // the same over nodes with geometry and rigged items: what can be seen moving
		far := func(D []anim.M4, seen bool) {
			for _, d := range D {
				r := math.Sqrt(d[3]*d[3] + d[7]*d[7] + d[11]*d[11])
				c := math.Max(-1, math.Min(1, (d[0]+d[5]+d[10]-1)/2))
				t := math.Acos(c) * 180 / math.Pi
				reach, turn = math.Max(reach, r), math.Max(turn, t)
				if seen {
					vReach, vTurn = math.Max(vReach, r), math.Max(vTurn, t)
				}
			}
		}
		movedD := map[int][]anim.M4{}
		if rig != nil {
			for k, D := range rig.movesFromRest(total) {
				if ks := strconv.Itoa(k); !owned[ks] {
					nodes[ks] = flat(D)
					movedD[k] = D
					far(D, geo[ks])
				} else {
					nOwned++
				}
			}
		}
		moved := len(nodes) > 0
		for _, key := range mOrder {
			b := models[key]
			G := b.G
			fr := G.frames(total)
			var bones []any
			seen := map[int]bool{}
			for v, bn := range G.main {
				if bn < 0 || seen[bn] || bn >= G.nb {
					continue
				}
				seen[bn] = true
				D := make([]anim.M4, gearFrames)
				for k := range D {
					D[k] = fr[k][bn]
				}
				if isIdent(D) {
					continue
				}
				far(D, true)
				n := 0
				for v+n < len(G.main) && G.main[v+n] == bn {
					n++
				}
				bones = append(bones, []any{v, n, flat(D)})
			}
			if len(bones) == 0 {
				continue
			}
			if shipMeshes[G.id] == nil {
				s.meshes[G.id] = em3c(G.st, nil)
				groupsJ := make([]any, len(G.st.Groups))
				for i, gr := range G.st.Groups {
					groupsJ[i] = []any{gr[0], gr[1], gr[2]}
				}
				shipMeshes[G.id] = map[string]any{"nv": len(G.st.Pos), "ni": len(G.st.Idx), "groups": groupsJ}
			}
			skin[G.id] = map[string]any{"tl": "open", "g": gi, "span": []any{0, 1}, "frames": gearFrames, "bones": bones}
			for _, p := range b.parts {
				e := shipMeshes[G.id]
				p["mesh"], p["nv"], p["ni"], p["groups"] = G.id, e["nv"], e["ni"], e["groups"]
				logf("  %-10s item %-60s %s", g.id, str(p["path"]), G.clip)
			}
			moved = true
		}
		if !moved {
			logf("  -- %s: nothing moves (%d hull nodes left to the gear / fold)", g.id, nOwned)
			continue
		}
		gm, ga := 0.0, 0.0
		if g.rule { // a rule-made button nobody would see do anything: only nodes with geometry (or rigged items) count,
			// so helper nodes turning on their own don't
			gm, ga = s.geoMove(id, ship, movedD) // for the log (minecheck openings): how far the visible hull geometry goes
			drawn := len(g.items) > 0
			for ks := range nodes {
				drawn = drawn || geo[ks]
			}
			if !drawn || (vReach < 0.05 && vTurn < 3) {
				logf("  -- %s: nothing visible moves (%.3f m, %.1f° with geometry; %.3f m, %.1f° all nodes; geometry %.3f m, %.2f m²; drawn %v): no button", g.id, vReach, vTurn, reach, turn, gm, ga, drawn)
				continue
			}
		}
		label := g.label
		if g.id == "all" {
			label = "Open all"
		}
		logf("%s %q: %d hull nodes, %.1f s, reach %.1f m, geometry %.2f m, %.2f m², items %d", g.id, label, len(nodes), total/30, reach, gm, ga, len(g.items))
		out = append(out, map[string]any{"id": g.id, "label": label, "nodes": nodes, "len": math.Round(total/30*100) / 100})
	}
	// an item mesh no part uses any more is let go (a later ship rebuilds it if it needs it)
	inUse := map[string]bool{}
	for _, p := range parts {
		inUse[str(p["mesh"])] = true
	}
	for _, p := range parts {
		if it := recOf(p); it != "" && !inUse[it] {
			if _, ok := s.items[it]; ok {
				delete(s.meshes, it)
				delete(s.items, it)
				delete(s.static, it)
			}
		}
	}
	if len(skin) > 0 {
		ship["skin"] = skin
	}
	if len(out) > 0 {
		ship["open"] = map[string]any{"frames": gearFrames, "groups": out}
	}
}

func matsOf(v any) []map[string]any {
	switch x := v.(type) {
	case []map[string]any:
		return x
	case []any:
		out := make([]map[string]any, 0, len(x))
		for _, e := range x {
			out = append(out, m(e))
		}
		return out
	}
	return nil
}

// OpeningsInfo (testing): what Open all and the specials play on a ship, one line each.
func (s *Source) OpeningsInfo(id string) []string {
	if _, err := s.Ship(id); err != nil {
		return []string{err.Error()}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.openLog[id]
}

// geoMove: the farthest any visible vertex of the moving hull nodes goes over the clip (m), and their surface (m²), from
// the hull's own mesh (hidden materials skipped, every 3rd frame). Logged for rule-made buttons. Not a filter: the
// ROC's "Cargo" (moves 0.42 m, 1.4 m², and shows almost nothing on screen) measures the same as the UTV's "Step"
// (0.43 m, 1.6 m², plainly visible).
func (s *Source) geoMove(id string, ship map[string]any, moved map[int][]anim.M4) (best, area float64) {
	st := s.static[id]
	if st == nil || len(moved) == 0 {
		return 0, 0
	}
	mats, _ := ship["materials"].([]map[string]any)
	for gi, g := range st.Groups {
		if gi >= len(st.Nodes) {
			break
		}
		D, ok := moved[st.Nodes[gi]]
		if !ok {
			continue
		}
		if mi := g[2]; mi < len(mats) {
			if nm := str(mats[mi]["name"]); nm != "" && reHidden.MatchString(nm) && !reVisible.MatchString(nm) {
				continue
			}
		}
		for t := g[0]; t+2 < g[0]+g[1] && t+2 < len(st.Idx); t += 3 { // the moving surface (m²)
			a, b, c := st.Idx[t], st.Idx[t+1], st.Idx[t+2]
			if int(max(a, b, c)) < len(st.Pos) {
				pa, pb, pc := st.Pos[a], st.Pos[b], st.Pos[c]
				ux, uy, uz := float64(pb[0]-pa[0]), float64(pb[1]-pa[1]), float64(pb[2]-pa[2])
				vx, vy, vz := float64(pc[0]-pa[0]), float64(pc[1]-pa[1]), float64(pc[2]-pa[2])
				cx, cy, cz := uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx
				area += math.Sqrt(cx*cx+cy*cy+cz*cz) / 2
			}
		}
		for t := g[0]; t < g[0]+g[1] && t < len(st.Idx); t++ {
			v := st.Idx[t]
			if int(v) >= len(st.Pos) {
				continue
			}
			p := st.Pos[v]
			x, y, z := float64(p[0]), float64(p[1]), float64(p[2])
			for k := 0; k < len(D); k += 3 {
				d := D[k]
				dx := d[0]*x + d[1]*y + d[2]*z + d[3] - x
				dy := d[4]*x + d[5]*y + d[6]*z + d[7] - y
				dz := d[8]*x + d[9]*y + d[10]*z + d[11] - z
				if m := dx*dx + dy*dy + dz*dz; m > best*best {
					best = math.Sqrt(m)
				}
			}
		}
	}
	return best, area
}

package live

// Hardpoints and boarding points (Ether Link 3), a Go port of m3d-proto's ship_hp.py + comp_pos.py:
//   - ship.hardpoints [{name, kind, types, size, item, sub, pos, fwd, up}]: every hull port with a matching mesh node (game
//     space metres, +Y nose, +Z up), its size/types and default item; components nested deeper in the loadout (Hull C's power
//     plant inside MISC_Hull_C_Int_Rear) are added from the whole loadout, placed with parent transform × the port's node or
//     Helper;
//   - ship.access [{name, kind, item, pos, fwd, up}]: doors, airlocks, docking collars, lifts, hatches and the pilot's seat
//     access, for Ship Intel.

import (
	"math"
	"regexp"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/ivo"
)

var (
	hpKind = map[string]string{"WeaponGun": "gun", "MissileLauncher": "missile", "Missile": "missile", "Turret": "turret", "Shield": "shield", "PowerPlant": "power",
		"Cooler": "cooler", "QuantumDrive": "quantum", "Radar": "radar", "WeaponDefensive": "cm"}
	hpPat = []struct {
		k  string
		re *regexp.Regexp
	}{{"gun", regexp.MustCompile(`gun|weapon_(rack|regen|locker)?`)}, {"missile", regexp.MustCompile(`missile`)}, {"turret", regexp.MustCompile(`turret`)},
		{"shield", regexp.MustCompile(`shield_gen`)}, {"power", regexp.MustCompile(`power_plant`)}, {"cooler", regexp.MustCompile(`cooler`)},
		{"quantum", regexp.MustCompile(`quantum_drive`)}, {"radar", regexp.MustCompile(`radar`)}, {"cm", regexp.MustCompile(`countermeasure|decoy|noise`)}}
	reHpSkip = regexp.MustCompile(`controller|_door|access|seat|dashboard`)
	compKind = []struct {
		k  string
		re *regexp.Regexp
	}{{"power", regexp.MustCompile(`^POWR_`)}, {"cooler", regexp.MustCompile(`^COOL_`)}, {"shield", regexp.MustCompile(`^SHLD_`)}, {"quantum", regexp.MustCompile(`^QDRV_`)},
		{"skip", regexp.MustCompile(`^JDRV_`)}, {"radar", regexp.MustCompile(`^RADR_`)}}
)

func hpGunKind(n string) string {
	for _, p := range hpPat {
		if p.k == "gun" {
			// Python: gun|weapon_(?!rack|regen|locker) — no lookahead in Go
			if strings.Contains(n, "gun") {
				return "gun"
			}
			if i := strings.Index(n, "weapon_"); i >= 0 {
				r := n[i+7:]
				if !strings.HasPrefix(r, "rack") && !strings.HasPrefix(r, "regen") && !strings.HasPrefix(r, "locker") {
					return "gun"
				}
			}
			continue
		}
		if p.re.MatchString(n) {
			return p.k
		}
	}
	return ""
}

func akind(c string) string {
	switch {
	case c == "":
		return ""
	case strings.HasPrefix(c, "Door") && regexp.MustCompile(`(?i)Docking`).MatchString(c):
		return "dock"
	case strings.HasPrefix(c, "Door") && regexp.MustCompile(`(?i)airlock`).MatchString(c):
		return "airlock"
	case strings.HasPrefix(c, "Door") && regexp.MustCompile(`(?i)Exterior|Ext_|Breachable|_Ramp`).MatchString(c):
		if strings.Contains(c, "Breachable") {
			return "breach"
		}
		return "door"
	case regexp.MustCompile(`(?i)(^|_)(Lift|Elevator)(_|$)`).MatchString(c) && !regexp.MustCompile(`ControlPanel|Screen|Button`).MatchString(c):
		return "lift"
	case regexp.MustCompile(`(?i)SeatAccess.*(Ladder|Canopy|Sidedoor)|Canopy`).MatchString(c) && !regexp.MustCompile(`Screen|Display`).MatchString(c):
		return "hatch"
	case regexp.MustCompile(`(?i)SeatAccess`).MatchString(c) && !regexp.MustCompile(`(?i)Screen|Display|Turret|Bed|Bunk`).MatchString(c):
		return "cockpit"
	}
	return ""
}

func r4(v float64) float64 { return math.Round(v*1e4) / 1e4 }

func vecs(T anim.M4) (pos, fwd, up []any) {
	return []any{r4(T[3]), r4(T[7]), r4(T[11])}, []any{r4(T[1]), r4(T[5]), r4(T[9])}, []any{r4(T[2]), r4(T[6]), r4(T[10])}
}

// rawNodes: an item's mesh nodes (lower-case name -> matrix 0), first one of a name wins (comp_pos.py)
func (s *Source) rawNodes(item string) map[string]anim.M4 {
	if n, ok := s.rnodes[item]; ok {
		return n
	}
	out := map[string]anim.M4{}
	s.rnodes[item] = out
	geo := str(s.Info(item)["geo"])
	if geo == "" || strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		return out
	}
	cga := s.read(geo)
	if cga == nil {
		return out
	}
	names, mats, err := ivo.Nodes(cga)
	if err != nil {
		return out
	}
	for k, n := range names {
		l := strings.ToLower(n)
		if _, ok := out[l]; !ok {
			var A anim.M4
			copy(A[:12], mats[k][:])
			A[15] = 1
			out[l] = A
		}
	}
	return out
}

func (s *Source) portDef(item, port string) map[string]any {
	ps, _ := s.Info(item)["ports"].([]any)
	for _, p := range ps {
		if q := m(p); strings.EqualFold(str(q["Name"]), port) {
			return q
		}
	}
	return nil
}

func ang3Rot(a map[string]any) [9]float64 {
	f := func(k string) float64 { v, _ := a[k].(float64); return v * math.Pi / 180 }
	x, y, z := f("x"), f("y"), f("z")
	cx, sx, cy, sy, cz, sz := math.Cos(x), math.Sin(x), math.Cos(y), math.Sin(y), math.Cos(z), math.Sin(z)
	Rx := [9]float64{1, 0, 0, 0, cx, -sx, 0, sx, cx}
	Ry := [9]float64{cy, 0, sy, 0, 1, 0, -sy, 0, cy}
	Rz := [9]float64{cz, -sz, 0, sz, cz, 0, 0, 0, 1}
	m3 := func(a, b [9]float64) (o [9]float64) {
		for r := 0; r < 3; r++ {
			for c := 0; c < 3; c++ {
				for k := 0; k < 3; k++ {
					o[r*3+c] += a[r*3+k] * b[k*3+c]
				}
			}
		}
		return
	}
	return m3(m3(Rz, Ry), Rx)
}

// portLocal: item-space matrix of a port: mesh node by port name, else its Helper's node (× offset), else the offset
func (s *Source) portLocal(item, port string) (anim.M4, bool) {
	N := s.rawNodes(item)
	if A, ok := N[strings.ToLower(port)]; ok {
		return A, true
	}
	q := s.portDef(item, port)
	h := m(m(m(q["AttachmentImplementation"])["Helper"])["Helper"])
	off := m(h["Offset"])
	pos := m(off["Position"])
	R := ang3Rot(m(off["Rotation"]))
	O := anim.Ident()
	for r := 0; r < 3; r++ {
		for c := 0; c < 3; c++ {
			O[r*4+c] = R[r*3+c]
		}
	}
	px, _ := pos["x"].(float64)
	py, _ := pos["y"].(float64)
	pz, _ := pos["z"].(float64)
	O[3], O[7], O[11] = px, py, pz
	if hn := strings.ToLower(str(h["Name"])); hn != "" {
		if A, ok := N[hn]; ok {
			return anim.Mul(A, O), true
		}
	}
	if q != nil && (math.Abs(px) > 1e-6 || math.Abs(py) > 1e-6 || math.Abs(pz) > 1e-6 || len(N) == 0) {
		return O, true
	}
	return anim.M4{}, false
}

type accessPt struct {
	name, kind, item string
	T                anim.M4
}

func (s *Source) walkAccess(item string, lo map[string]any, W anim.M4, hasW bool, path string, out *[]accessPt, depth int) {
	if depth > 12 {
		return
	}
	es, _ := lo["entries"].([]any)
	for _, x := range es {
		e := m(x)
		pn, c := str(e["itemPortName"]), cls(e)
		T, ok := s.portLocal(item, pn)
		Wc, has := anim.M4{}, false
		if ok && hasW {
			Wc, has = anim.Mul(W, T), true
		}
		if has && (c != "" || regexp.MustCompile(`(?i)airlock|door_(main|ext|rear|side)|hardpoint_ramp$`).MatchString(pn)) {
			k := ""
			if c != "" {
				for _, ck := range compKind {
					if ck.re.MatchString(c) {
						k = ck.k
						break
					}
				}
				if k == "" {
					k = akind(c)
				}
			} else if strings.Contains(strings.ToLower(pn), "airlock") {
				k = "airlock"
			} else {
				k = "door"
			}
			if k != "" {
				*out = append(*out, accessPt{path + pn, k, c, Wc})
			}
		}
		if c != "" {
			s.walkAccess(c, m(e["loadout"]), Wc, has, path+pn+"/", out, depth+1)
		}
	}
}

func flatLoadout(lo map[string]any, out map[string]string, pre string) {
	es, _ := lo["entries"].([]any)
	for _, x := range es {
		e := m(x)
		out[pre+str(e["itemPortName"])] = cls(e)
		flatLoadout(m(e["loadout"]), out, pre+str(e["itemPortName"])+"/")
	}
}

// hardpoints sets ship.hardpoints and ship.access (see the top of this file).
func (s *Source) hardpoints(id string, ship map[string]any) {
	defer func() { recover() }()
	in := s.Info(id)
	geo := str(in["geo"])
	cga := s.read(geo)
	if cga == nil {
		return
	}
	names, mats, err := ivo.Nodes(cga)
	if err != nil {
		return
	}
	rec := map[string][12]float64{} // last one of a name wins (ship_hp.py)
	for k, n := range names {
		rec[n] = mats[k]
	}
	load := map[string]string{}
	flatLoadout(m(in["loadout"]), load, "")
	type pd struct {
		name     string
		types    []string
		min, max any
	}
	var order []string
	ports := map[string]pd{}
	ps, _ := in["ports"].([]any)
	for _, p := range ps {
		q := m(p)
		n := str(q["Name"])
		var ts []string
		tl, _ := q["Types"].([]any)
		for _, t := range tl {
			ts = append(ts, str(m(t)["Type"]))
		}
		if _, ok := ports[n]; !ok {
			order = append(order, n)
		}
		ports[n] = pd{n, ts, q["MinSize"], q["MaxSize"]}
	}
	es, _ := m(in["loadout"])["entries"].([]any)
	for _, x := range es {
		n := str(m(x)["itemPortName"])
		if _, ok := ports[n]; !ok {
			ports[n] = pd{name: n}
			order = append(order, n)
		}
	}
	var hps []any
	have := map[string]bool{}
	for _, n := range order {
		p := ports[n]
		ln := strings.ToLower(n)
		if reHpSkip.MatchString(ln) {
			continue
		}
		kind0 := hpGunKind(ln)
		T, ok := rec[n]
		if !ok {
			for k, v := range rec {
				if strings.ToLower(k) == ln {
					T, ok = v, true
					break
				}
			}
		}
		kind := ""
		for _, t := range p.types {
			if k, ok := hpKind[t]; ok {
				kind = k
				break
			}
		}
		if kind == "" {
			kind = kind0
		}
		if !ok || kind == "" {
			continue
		}
		subs := map[string]any{}
		for k, v := range load {
			if strings.HasPrefix(k, n+"/") {
				subs[strings.SplitN(k, "/", 2)[1]] = v
			}
		}
		types := []any{}
		for _, t := range p.types {
			types = append(types, t)
		}
		var A anim.M4
		copy(A[:12], T[:])
		pos, fwd, up := vecs(A)
		hps = append(hps, map[string]any{"name": n, "kind": kind, "types": types, "size": []any{p.min, p.max}, "item": load[n], "sub": subs, "pos": pos, "fwd": fwd, "up": up})
		have[n] = true
	}
	// the whole loadout: nested components and boarding points
	var pts []accessPt
	s.walkAccess(id, m(in["loadout"]), anim.Ident(), true, "", &pts, 0)
	comp := map[string]bool{"power": true, "cooler": true, "shield": true, "quantum": true, "jump": true, "radar": true}
	for _, h := range pts {
		last := h.name[strings.LastIndex(h.name, "/")+1:]
		if comp[h.kind] && !have[h.name] && !have[last] {
			pos, fwd, up := vecs(h.T)
			hps = append(hps, map[string]any{"name": h.name, "kind": h.kind, "types": []any{}, "size": []any{nil, nil}, "item": h.item, "sub": map[string]any{}, "pos": pos, "fwd": fwd, "up": up})
		}
	}
	var acc []accessPt
	real := false
	for _, h := range pts {
		if !comp[h.kind] && h.kind != "skip" {
			acc = append(acc, h)
			if h.kind != "cockpit" {
				real = true
			}
		}
	}
	reP, reCo := regexp.MustCompile(`(?i)pilot|seat_access$`), regexp.MustCompile(`(?i)co_?pilot`)
	var access []any
	for _, h := range acc {
		if real && h.kind == "cockpit" && !(reP.MatchString(h.name) && !reCo.MatchString(h.name)) {
			continue
		}
		pos, fwd, up := vecs(h.T)
		access = append(access, map[string]any{"name": h.name, "kind": h.kind, "item": h.item, "pos": pos, "fwd": fwd, "up": up})
	}
	if hps == nil {
		hps = []any{}
	}
	if access == nil {
		access = []any{}
	}
	ship["hardpoints"], ship["access"] = hps, access
}

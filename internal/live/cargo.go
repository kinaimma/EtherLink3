package live

// Cargo grids (Ether Link 3), a Go port of m3d-proto's pull_cargo.py + cargo_place.py + cargo_hullc.py:
// item/cargo.json.gz = {ships: {SHIP: [{port, cls, cells, max, min, off, m}]}, boxes}: every cargo grid in a ship's default
// loadout (nested loadouts and the items' own loadouts included), its interior size and the largest / smallest box it takes in
// SCU cells (1 SCU = 1.25 m), placed in ship space like a part (m: column-major). Grids on rigged parts (Hull A plates, Hull C
// struts) hang on skeleton bones; Hull C's are taken from the deployed strut skeleton.

import (
	"encoding/json"
	"math"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/anim"
	"sccompanion/internal/mtl"
)

var (
	reCargoGrid  = regexp.MustCompile(`(?i)cargogrid|cargo_grid`)
	reCargoNoLo  = regexp.MustCompile(`(?i)cargogrid|cargo_grid|controller|seat|thruster|weapon|missile|turret|door|light`)
	reCargoNoShp = regexp.MustCompile(`(?i)cargogrid|thruster|turret|door`)
	reLeadNonDig = regexp.MustCompile(`^\D*`)
)

type gridInfo struct {
	dims, max, min, off []float64
	ok                  bool
}

func v3(x any) []float64 {
	mp, ok := x.(map[string]any)
	if !ok {
		return nil
	}
	f := func(k string) float64 { v, _ := mp[k].(float64); return math.Round(v*1e4) / 1e4 }
	return []float64{f("x"), f("y"), f("z")}
}

func (s *Source) gridInv(c string) gridInfo {
	if g, ok := s.grids[c]; ok {
		return g
	}
	var g gridInfo
	defer func() { s.grids[c] = g }()
	i, ok := s.DB.ByName["EntityClassDefinition."+c]
	if !ok {
		return g
	}
	cs, _ := s.DB.Record(i, 3)["Components"].([]any)
	ref := ""
	for _, x := range cs {
		if str(m(x)["_type"]) == "SCItemInventoryContainerComponentParams" {
			ref = str(m(m(x)["containerParams"])["_ref"])
		}
	}
	k, ok := s.DB.ByGUID[ref]
	if !ok {
		return g
	}
	r := s.DB.Record(k, 6)
	t := m(r["inventoryType"])
	g.dims, g.max, g.min, g.off = v3(r["interiorDimensions"]), v3(t["maxPermittedItemSize"]), v3(t["minPermittedItemSize"]), v3(t["gridPosOffset"])
	g.ok = g.dims != nil && g.dims[0] != 0 && g.dims[1] != 0 && g.dims[2] != 0
	return g
}

func cells(v []float64) []any {
	o := make([]any, len(v))
	for i, x := range v {
		o[i] = int(math.RoundToEven(x / 1.25))
	}
	return o
}

// boneFind: a rigged part's attach point as a skeleton bone (cargo_place.py)
func (s *Source) boneFind(rec, port string) (anim.M4, bool) {
	geo := str(s.Info(rec)["geo"])
	if !strings.HasSuffix(strings.ToLower(geo), ".cdf") {
		return anim.M4{}, false
	}
	b := s.read(geo)
	if b == nil {
		return anim.M4{}, false
	}
	x, err := mtl.Parse(b)
	if err != nil {
		return anim.M4{}, false
	}
	chr := ""
	if mf := x.Descend("Model"); len(mf) > 0 {
		chr = strings.ReplaceAll(mf[0].S("File"), "\\", "/")
	}
	cb := s.read(chr)
	if cb == nil {
		return anim.M4{}, false
	}
	B, err := anim.Bones(cb)
	if err != nil {
		return anim.M4{}, false
	}
	bones := map[string]anim.Bone{}
	var names []string
	for _, bn := range B {
		l := strings.ToLower(bn.Name)
		if _, ok := bones[l]; !ok {
			names = append(names, l)
		}
		bones[l] = bn
	}
	dig := reLeadNonDig.ReplaceAllString(port, "")
	var grid []string
	for _, n := range names {
		if strings.Contains(n, "cargo_grid") {
			parts := strings.Split(n, "cargo_grid")
			if reLeadNonDig.ReplaceAllString(parts[len(parts)-1], "") == dig {
				grid = append(grid, n)
			}
		}
	}
	cand := append([]string{port, "bone_" + port}, grid...)
	cand = append(cand, "bone_"+port+"_1", port+"_1")
	for _, c := range cand {
		if bn, ok := bones[strings.ToLower(c)]; ok {
			return anim.QMat(bn.QW, bn.TW), true
		}
	}
	return anim.M4{}, false
}

// hullCStrut: Hull C's grids on the deployed strut skeleton (cargo_hullc.py): strut bone at its deploy clip's end × the
// port's helper offset (0.25 m along x)
func (s *Source) hullCStrut(rec, port string) (anim.M4, bool) {
	clip, bone := "misc_hull_folding_strut_deploy", "hardpoint_cargo_grid"
	if strings.EqualFold(port, "Hardpoint_Cargo2") {
		clip, bone = "misc_hull_folding_strut_outer_deploy", "hardpoint_cargo_grid2"
	}
	geo := str(s.Info(rec)["geo"])
	b := s.read(geo)
	x, err := mtl.Parse(b)
	if b == nil || err != nil {
		return anim.M4{}, false
	}
	chr := ""
	if mf := x.Descend("Model"); len(mf) > 0 {
		chr = strings.ReplaceAll(mf[0].S("File"), "\\", "/")
	}
	cb := s.read(chr)
	R, err := anim.NewRig(cb)
	if cb == nil || err != nil {
		return anim.M4{}, false
	}
	cr := s.findClip(clip)
	if cr == nil {
		return anim.M4{}, false
	}
	A, err := anim.ReadDBA(cr.data, cr.name)
	if err != nil {
		return anim.M4{}, false
	}
	tr := R.Tracks(anim.Pick(A, clip))
	W := R.World(tr, anim.End(tr))
	for i, bn := range R.B {
		if strings.EqualFold(bn.Name, bone) {
			O := anim.Ident()
			O[3] = 0.25
			return anim.Mul(W[i], O), true
		}
	}
	return anim.M4{}, false
}

func (s *Source) cargoShip(S string) []any {
	in := s.Info(S)
	if in == nil {
		return nil
	}
	// pull_cargo.py: the grids and where they sit in the loadout
	type want struct {
		cls string
		g   gridInfo
	}
	wants := map[string]want{}
	var walk func(lo map[string]any, pth string)
	walk = func(lo map[string]any, pth string) {
		es, _ := lo["entries"].([]any)
		for _, e := range es {
			c, pn := cls(m(e)), str(m(e)["itemPortName"])
			P := pn
			if pth != "" {
				P = pth + "/" + pn
			}
			if c != "" && reCargoGrid.MatchString(c) {
				if g := s.gridInv(c); g.ok {
					wants[P] = want{c, g}
				}
			}
			walk(m(m(e)["loadout"]), P)
			if c != "" && strings.Count(P, "/") < 3 && !reCargoNoLo.MatchString(c) {
				walk(m(s.Info(c)["loadout"]), P)
			}
		}
	}
	walk(m(in["loadout"]), "")
	if len(wants) == 0 {
		return nil
	}
	// cargo_place.py: placed through the parents' nodes
	var got []any
	var place func(lo map[string]any, parent string, pl anim.M4, pth string)
	find := func(parent, pn string) (anim.M4, bool) {
		if S == "MISC_Hull_C" && strings.HasPrefix(parent, "MISC_Hull_C_FoldingStrut") {
			if A, ok := s.hullCStrut(parent, pn); ok {
				return A, true
			}
		}
		if A, _, ok := s.find(parent, pn); ok {
			var M anim.M4
			copy(M[:], A[:])
			return M, true
		}
		if A, ok := s.boneFind(parent, pn); ok {
			return A, true
		}
		if strings.HasPrefix(parent, "MISC_Hull_C_FoldingStrut") {
			A := anim.Ident()
			if strings.HasSuffix(parent, "_Outer") {
				A[11] = 7.5
			}
			return A, true
		}
		return anim.M4{}, false
	}
	place = func(lo map[string]any, parent string, pl anim.M4, pth string) {
		es, _ := lo["entries"].([]any)
		for _, e := range es {
			c, pn := cls(m(e)), str(m(e)["itemPortName"])
			if c == "" {
				continue
			}
			P := pn
			if pth != "" {
				P = pth + "/" + pn
			}
			if w, ok := wants[P]; ok {
				if A, ok := find(parent, pn); ok {
					W := anim.Mul(pl, A)
					mx, mn, off := w.g.max, w.g.min, w.g.off
					if mx == nil {
						mx = w.g.dims
					}
					if mn == nil {
						mn = []float64{1.25, 1.25, 1.25}
					}
					if off == nil {
						off = []float64{0, 0, 0}
					}
					mm := colMajor(W)
					for i, v := range mm {
						mm[i] = math.Round(v.(float64)*1e4) / 1e4
					}
					offA := []any{off[0], off[1], off[2]}
					got = append(got, map[string]any{"port": P, "cls": w.cls, "cells": cells(w.g.dims), "max": cells(mx), "min": cells(mn), "off": offA, "m": mm})
				}
				continue
			}
			under := false
			for k := range wants {
				if strings.HasPrefix(k, P+"/") {
					under = true
					break
				}
			}
			if !under {
				continue
			}
			A, ok := find(parent, pn)
			if !ok {
				continue
			}
			W := anim.Mul(pl, A)
			place(m(m(e)["loadout"]), c, W, P)
			place(m(s.Info(c)["loadout"]), c, W, P)
		}
	}
	place(m(in["loadout"]), S, anim.Ident(), "")
	return got
}

// Cargo builds item/cargo.json.gz for the given ships (a background job: it reads every ship's node tables).
// CargoItems: racks, modules, arms and salvage stations the 2.4.1 planner listed on their own (their grids sit on the item, not
// in the ship's loadout); placed exactly like a ship (checked: all 11 match 2.4.1).
var CargoItems = []string{"ARGO_CSV_Cargo_Rack_Top", "CNOU_Mustang_Cargo_Rack", "GAMA_Syulen_CargoArm", "MISC_Fortune_Cargo_Lift",
	"RSI_Aurora_GS_Cargo_Rack", "RSI_Aurora_GS_Cargo_Rack_3SCU", "SalvageFillerStation_GAMA_Hyun", "SalvageFillerStation_MISC_Fortune_Left",
	"SalvageFillerStation_MISC_Fortune_Right", "SalvageFillerStation_RSI_Salvation", "TMBL_Cyclone_Module_Cargo"}

// Cargo's step (optional) is called before each ship, so a caller can show how far along it is.
func (s *Source) Cargo(ships []string, step ...func(i, n int, ship string)) []byte {
	out := map[string]any{}
	sort.Strings(ships)
	for i, S := range ships {
		if len(step) > 0 && step[0] != nil {
			step[0](i, len(ships), S)
		}
		if reCargoNoShp.MatchString(S) {
			continue
		}
		func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			defer func() { recover() }()
			if _, ok := s.foldSpec(S); ok {
				s.livePose(S) // grids on the deployed hull
			}
			if g := s.cargoShip(S); len(g) > 0 {
				out[S] = g
			}
		}()
	}
	boxes := []any{}
	for _, b := range [][4]int{{1, 1, 1, 1}, {2, 1, 2, 1}, {4, 2, 2, 1}, {8, 2, 2, 2}, {16, 2, 4, 2}, {24, 2, 6, 2}, {32, 2, 8, 2}} {
		boxes = append(boxes, map[string]any{"scu": b[0], "cells": []any{b[1], b[2], b[3]}})
	}
	j, _ := json.Marshal(map[string]any{"ships": out, "boxes": boxes})
	return gz(j)
}

var reCargoItem = regexp.MustCompile(`(?i)(cargo_?rack|cargo_?arm|cargo_?lift|module_cargo|cargo_module|cargo_?pod|salvagefillerstation)`)
var reCargoItemNot = regexp.MustCompile(`(?i)(^door_|template|_test|_dummy|_ai_|placeholder|cargogrid|cargo_grid|_door|controller)`)

// CargoItemsRule (Ether Link 3.0.0): the items with cargo grids of their own, found in the game data instead of a
// hand list: an item named as a cargo rack, arm, lift, pod or module, or a salvage filler station, whose loadout
// carries grids. CargoItems stays as the list it reproduces and as overrides.
func (s *Source) CargoItemsRule() []string {
	var cands []string
	func() {
		s.mu.Lock()
		defer s.mu.Unlock() // (stress test 12-20: a panic here must not leave s.mu locked)
		for i, r := range s.DB.Records {
			if s.DB.SName[r.Struct] != "EntityClassDefinition" {
				continue
			}
			c := recID(s.DB.RecordName(i))
			if reCargoItem.MatchString(c) && !reCargoItemNot.MatchString(c) && !strings.Contains(strings.ToLower(s.DB.RecordFile(i)), "/spaceships/") {
				cands = append(cands, c)
			}
		}
	}()
	sort.Strings(cands)
	seen := map[string]bool{}
	var out []string
	for _, c := range append(append([]string{}, CargoItems...), cands...) {
		if seen[c] {
			continue
		}
		seen[c] = true
		func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			defer func() { recover() }()
			if g := s.cargoShip(c); len(g) > 0 {
				out = append(out, c)
			}
		}()
	}
	return out
}

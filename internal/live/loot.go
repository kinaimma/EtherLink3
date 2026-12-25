package live

// Loot locations from the game files (Ether Link 3), for Item Finder's "Where it drops" and "Nearby loot". A port of
// SCUnpacked/tools/loot_containers.py, scan_socpaks.py, loot_build.py and loot_near.py, with the same output as the
// app's loot.min.json(.gz):
//
//	{"build", "version", "locations": [{"name", "body", "system", "kind", "est"}], "areas": ["", "Site B"],
//	 "items": {"<item guid>": {"n": sites, "s": [[locIndex, spots, pPick(, area)], ...best 150]}},
//	 "npc":   {"<item guid>": [[npc label, pPick], ...best 12]},
//	 "near":  {"cats", "items": [[guid, name, cat]], "loc": [[[itemIndex, spots, pPick(, area)], ...] per location]}}
//
// The chain: every object container (.socpak) is scanned for its children, its harvestable spawners (child container +
// slot preset), its loot spots (HarvestableTagPoint / SlotSpawnPoint tag sets in the _editor.xml) and its location
// links (LocationOwner / starmapRecord). A spot's slot preset (from the nearest spawner up the container tree) picks a
// loot config by the spot's tags; the config's loot table (V3 archetypes or V2 tag groups), pool filter and secondary
// choice layers give each item's chance per pick. Only items tagged CanGenerateAsLoot are rolled by tag; tables that
// name entity classes outright still pick them.
//
// The scan reads only the small entity and editor files inside each container, in place (no socpak is loaded whole).

import (
	"archive/zip"
	"encoding/json"
	"io"
	"math"
	"path"
	"regexp"
	"sort"
	"strings"

	"sccompanion/internal/mtl"
)

type lootSoc struct {
	path     string
	children []string
	spawners [][2]string // child, preset
	points   map[string]int
	places   [][3]string // child, owner, starmap
	locents  map[string]string
}

var (
	reLootPoint = regexp.MustCompile(`<Object [^>]*type="(?:HarvestableTagPoint|SlotSpawnPoint)"[^>]*>`)
	reLootTags  = regexp.MustCompile(`tags="([^"]*)"`)
	nullGUID    = "00000000-0000-0000-0000-000000000000"
)

func eachEl(e *mtl.El, f func(*mtl.El)) {
	f(e)
	for _, k := range e.Kids {
		eachEl(k, f)
	}
}

func firstDesc(e *mtl.El, tag string) *mtl.El {
	for _, k := range e.Kids {
		if k.Tag == tag {
			return k
		}
		if x := firstDesc(k, tag); x != nil {
			return x
		}
	}
	return nil
}

// scanLootSocpaks: every .socpak's loot-relevant contents (no lock needed: only the archive is read).
func (s *Source) scanLootSocpaks(progress func(i, n int)) []lootSoc {
	var paks []int
	for i := range s.A.Entries {
		if strings.HasSuffix(strings.ToLower(s.A.Entries[i].Name), ".socpak") {
			paks = append(paks, i)
		}
	}
	out := make([]lootSoc, 0, len(paks))
	for k, i := range paks {
		if progress != nil && k%200 == 0 {
			progress(k, len(paks))
		}
		e := &s.A.Entries[i]
		r := lootSoc{path: strings.ToLower(strings.ReplaceAll(e.Name, "\\", "/")), points: map[string]int{}, locents: map[string]string{}}
		sec, err := s.A.Section(e)
		if err != nil {
			out = append(out, r)
			continue
		}
		zr, err := zip.NewReader(sec, e.CSize)
		if err != nil {
			out = append(out, r)
			continue
		}
		for _, zf := range zr.File {
			fn := zf.Name
			isEnt, isEd := strings.HasSuffix(fn, ".entxml"), strings.HasSuffix(fn, "_editor.xml")
			if !isEnt && !isEd {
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
			if isEd {
				for _, tag := range reLootPoint.FindAll(b, -1) {
					key := ""
					if t := reLootTags.FindSubmatch(tag); t != nil {
						var parts []string
						for _, x := range strings.Split(string(t[1]), ",") {
							if x != "" {
								parts = append(parts, x)
							}
						}
						sort.Strings(parts)
						key = strings.Join(parts, ",")
					}
					r.points[key]++
				}
				continue
			}
			root, err := mtl.Parse(b)
			if err != nil {
				continue
			}
			cls := root.S("EntityClass")
			child := ""
			if oc := firstDesc(root, "EntityComponentObjectContainer"); oc != nil {
				child = oc.S("objectContainer")
			}
			owner, starmap := "", ""
			eachEl(root, func(el *mtl.El) {
				if v := el.S("LocationOwner"); v != "" && v != nullGUID {
					owner = v
				}
				if v := el.S("starmapRecord"); v != "" && v != nullGUID {
					starmap = v
				}
			})
			if starmap != "" {
				r.locents[root.S("EntityCryGUID")] = starmap
			}
			if child != "" && (owner != "" || starmap != "") {
				r.places = append(r.places, [3]string{child, owner, starmap})
			}
			hp := firstDesc(root, "HarvestableComponent")
			if hp != nil || strings.HasPrefix(cls, "Harvestable") {
				pre := ""
				if hp != nil {
					eachEl(hp, func(el *mtl.El) {
						for _, k := range []string{"multiConfigRef", "configRef", "subConfigRef", "multiConfigRecord", "configRecord"} {
							if v := el.S(k); v != "" {
								pre = v
							}
						}
					})
				}
				r.spawners = append(r.spawners, [2]string{child, pre})
			} else if child != "" {
				r.children = append(r.children, child)
			}
		}
		out = append(out, r)
	}
	if progress != nil {
		progress(len(paks), len(paks))
	}
	return out
}

func round(x float64, d int) float64 { p := math.Pow(10, float64(d)); return math.Round(x*p) / p }

// Loot builds the loot data. build/version label the game build. progress (may be nil) is called during the scan.
func (s *Source) Loot(build, version string, progress func(i, n int)) map[string]any {
	socs := s.scanLootSocpaks(progress) // the archive only: no lock held for the long part
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.DB
	recCache := map[string]map[string]any{}
	rec := func(g string, d int) map[string]any {
		g = strings.ToLower(g)
		if g == "" || g == nullGUID {
			return nil
		}
		k := g + "|" + string(rune('0'+d))
		if v, ok := recCache[k]; ok {
			return v
		}
		i, ok := db.ByGUID[g]
		if !ok {
			recCache[k] = nil
			return nil
		}
		v := db.Record(i, d)
		recCache[k] = v
		return v
	}
	ref := refG

	// ---- tags and items
	tagname, tagparent := map[string]string{}, map[string]string{}
	var ecd []int
	for i, r := range db.Records {
		switch db.SName[r.Struct] {
		case "Tag":
			v := db.Record(i, 0)
			g := strings.ToLower(r.GUID)
			tagname[g] = str(v["tagName"])
			cs, _ := v["children"].([]any)
			for _, c := range cs {
				if cg := ref(c); cg != "" {
					tagparent[cg] = g
				}
			}
		case "EntityClassDefinition":
			ecd = append(ecd, i)
		}
	}
	withAnc := func(tags map[string]bool) map[string]bool {
		out := map[string]bool{}
		for t := range tags {
			out[t] = true
			for k := 0; k < 20; k++ {
				p, ok := tagparent[t]
				if !ok {
					break
				}
				t = p
				out[t] = true
			}
		}
		return out
	}
	items := map[string]map[string]bool{}
	iname, ifile, irec := map[string]string{}, map[string]string{}, map[string]int{}
	type npcC struct{ class, table string }
	var npcs []npcC
	for _, i := range ecd {
		f := strings.ToLower(db.RecordFile(i))
		g := strings.ToLower(db.Records[i].GUID)
		cls := recID(db.RecordName(i))
		// NPCs and containers with a loot table on the entity class (loot_containers.py)
		v := db.Record(i, 1) // components at depth 0: the loot config is inline, its table a reference
		if lg := compOf(v, "LootGenerationComponentParams"); lg != nil {
			npcs = append(npcs, npcC{cls, ref(m(lg["lootConfig"])["lootTableV3"])})
		}
		if !strings.Contains(f, "/entities/scitem/") || strings.Contains(f, "template") {
			continue
		}
		tags := map[string]bool{}
		ts, _ := v["tags"].([]any)
		for _, t := range ts {
			if tg := ref(t); tg != "" {
				tags[tg] = true
			}
		}
		items[g] = withAnc(tags)
		n := s.Loc("item_name" + strings.ToLower(cls))
		if n == "" {
			n = s.Loc("item_name_" + strings.ToLower(cls))
		}
		if n == "" {
			n = cls
		}
		iname[g], ifile[g], irec[g] = n, f, i
	}
	dnf := func(term map[string]any, tags map[string]bool) bool {
		if len(term) == 0 {
			return true
		}
		ps, _ := term["positiveTags"].([]any)
		for _, t := range ps {
			if tg := ref(t); tg != "" && !tags[tg] {
				return false
			}
		}
		ns, _ := term["negativeTags"].([]any)
		for _, t := range ns {
			if tg := ref(t); tg != "" && tags[tg] {
				return false
			}
		}
		return true
	}
	entityList := func(base map[string]any) map[string]bool {
		out := map[string]bool{}
		if base == nil {
			return out
		}
		var es []any
		if str(base["_type"]) == "EntityClassList_RecordRef" {
			es, _ = rec(ref(base["entityClassListRecord"]), 3)["entityClasses"].([]any)
		} else {
			es, _ = base["entityClasses"].([]any)
		}
		for _, x := range es {
			if g := ref(x); g != "" {
				out[g] = true
			}
		}
		return out
	}
	type set = map[string]bool
	var poolFilter func(pf any, pool set) set
	poolFilter = func(pf any, pool set) set {
		p := m(pf)
		if len(p) == 0 {
			return pool
		}
		if g := ref(p); g != "" {
			return poolFilter(rec(g, 8)["filter"], pool)
		}
		switch str(p["_type"]) {
		case "PoolFilter_RecordRef":
			return poolFilter(rec(ref(p["filterRecord"]), 8)["filter"], pool)
		case "PoolFilter_Tags":
			out := set{}
			term := m(p["tagFilter"])
			for i := range pool {
				if dnf(term, items[i]) {
					out[i] = true
				}
			}
			return out
		case "PoolFilter_EntityClasses":
			wl, bl := entityList(m(p["whitelist"])), entityList(m(p["blacklist"]))
			out := set{}
			for i := range pool {
				if (len(wl) == 0 || wl[i]) && !bl[i] {
					out[i] = true
				}
			}
			return out
		case "PoolFilter_Sequence":
			start, cur := pool, pool
			fs, _ := p["filters"].([]any)
			for _, f := range fs {
				fm := m(f)
				if mode := str(fm["mode"]); mode == "Additive" {
					add := poolFilter(fm["filter"], start)
					nc := set{}
					for i := range cur {
						nc[i] = true
					}
					for i := range add {
						nc[i] = true
					}
					cur = nc
				} else {
					cur = poolFilter(fm["filter"], cur)
				}
			}
			return cur
		}
		return pool
	}
	type layerC struct {
		w    float64
		term map[string]any
	}
	layersOf := func(sec map[string]any) [][]layerC {
		if sec == nil {
			return nil
		}
		g := ""
		for _, k := range []string{"multiLayerRecord", "singleLayerRecord"} {
			if x := ref(sec[k]); x != "" {
				g = x
			}
		}
		r := rec(g, 8)
		if r == nil {
			return nil
		}
		choices := func(lr map[string]any) []layerC {
			var out []layerC
			cs, _ := lr["choices"].([]any)
			for _, c := range cs {
				cm := m(c)
				out = append(out, layerC{fnum(cm["weight"]), m(m(cm["selector"])["tags"])})
			}
			return out
		}
		if str(r["_type"]) == "LootV3SecondaryChoicesMultiLayerRecord" {
			var out [][]layerC
			ls, _ := r["layers"].([]any)
			for _, l := range ls {
				if lr := rec(ref(l), 8); lr != nil {
					out = append(out, choices(lr))
				}
			}
			return out
		}
		return [][]layerC{choices(r)}
	}
	var spread func(pool set, layers [][]layerC) map[string]float64
	spread = func(pool set, layers [][]layerC) map[string]float64 {
		if len(pool) == 0 {
			return map[string]float64{}
		}
		if len(layers) == 0 {
			out := map[string]float64{}
			for i := range pool {
				out[i] = 1 / float64(len(pool))
			}
			return out
		}
		type grp struct {
			w float64
			g set
		}
		var groups []grp
		W := 0.0
		for _, c := range layers[0] {
			if c.w <= 0 {
				continue
			}
			g := set{}
			for i := range pool {
				if dnf(c.term, items[i]) {
					g[i] = true
				}
			}
			if len(g) > 0 {
				groups = append(groups, grp{c.w, g})
				W += c.w
			}
		}
		if len(groups) == 0 {
			return spread(pool, layers[1:])
		}
		out := map[string]float64{}
		for _, gr := range groups {
			for i, p := range spread(gr.g, layers[1:]) {
				out[i] += p * gr.w / W
			}
		}
		return out
	}
	lootable := set{}
	for i, t := range items {
		for tg := range t {
			if tagname[tg] == "CanGenerateAsLoot" {
				lootable[i] = true
				break
			}
		}
	}
	tblCache := map[string]map[string]float64{}
	tableProbs := func(tg string, pf, sec any) map[string]float64 {
		kb0, _ := json.Marshal([]any{tg, pf, sec})
		kb := string(kb0)
		if v, ok := tblCache[kb]; ok {
			return v
		}
		r := rec(tg, 10)
		layers := layersOf(m(sec))
		pool := poolFilter(pf, lootable)
		out := map[string]float64{}
		switch str(r["_type"]) {
		case "LootTableV3Record":
			ents, _ := m(r["lootTable"])["lootArchetypes"].([]any)
			W := 0.0
			for _, e := range ents {
				W += fnum(m(e)["weight"])
			}
			if W == 0 {
				W = 1
			}
			for _, e := range ents {
				em := m(e)
				we := fnum(em["weight"]) / W
				ods, _ := em["optionalData"].([]any)
				for _, od := range ods {
					if odm := m(od); str(odm["_type"]) == "LootTableOptionalDataV3_ChanceToExist" {
						c := fnum(odm["chanceToExist"])
						if c == 0 {
							c = 1
						}
						we *= c
					}
				}
				arch := m(em["archetype"])
				if str(arch["_type"]) == "LootArchetypeV3_RecordRef" {
					arch = m(rec(ref(arch["lootArchetypeRecord"]), 10)["lootArchetype"])
				}
				aents, _ := arch["entries"].([]any)
				AW := 0.0
				for _, a := range aents {
					AW += fnum(m(a)["weight"])
				}
				if AW == 0 {
					AW = 1
				}
				for _, a := range aents {
					am := m(a)
					sel := m(am["selector"])
					cand := set{}
					switch str(sel["_type"]) {
					case "LootArchetypeV3Selector_Tags":
						term := m(sel["tags"])
						for i := range pool {
							if dnf(term, items[i]) {
								cand[i] = true
							}
						}
					case "LootArchetypeV3Selector_EntityClasses":
						for i := range entityList(m(sel["entityClasses"])) {
							if items[i] != nil {
								cand[i] = true
							}
						}
					}
					for i, p := range spread(cand, layers) {
						out[i] += we * fnum(am["weight"]) / AW * p
					}
				}
			}
		case "LootTable":
			ents, _ := r["lootArchetypes"].([]any)
			W := 0.0
			for _, e := range ents {
				W += fnum(m(e)["weight"])
			}
			if W == 0 {
				W = 1
			}
			for _, e := range ents {
				em := m(e)
				a := rec(ref(em["archetype"]), 8)
				excl := set{}
				xs, _ := m(a["excludedTags"])["tags"].([]any)
				for _, t := range xs {
					if tg := ref(t); tg != "" {
						excl[tg] = true
					}
				}
				prim, _ := m(a["primaryOrGroup"])["entries"].([]any)
				PW := 0.0
				for _, p := range prim {
					PW += fnum(m(p)["weight"])
				}
				if PW == 0 {
					PW = 1
				}
				var secL [][]layerC
				sgs, _ := a["secondaryOrGroups"].([]any)
				for _, g := range sgs {
					var l []layerC
					es, _ := m(g)["entries"].([]any)
					for _, x := range es {
						xm := m(x)
						if ref(xm["tag"]) != "" {
							l = append(l, layerC{fnum(xm["weight"]), map[string]any{"positiveTags": []any{xm["tag"]}}})
						}
					}
					secL = append(secL, l)
				}
				for _, p := range prim {
					pm := m(p)
					t := ref(pm["tag"])
					add := m(pm["additionalTags"])
					cand := set{}
					for i := range pool {
						tags := items[i]
						if (t == "" || tags[t]) && dnf(add, tags) {
							hit := false
							for x := range excl {
								if tags[x] {
									hit = true
									break
								}
							}
							if !hit {
								cand[i] = true
							}
						}
					}
					for i, q := range spread(cand, secL) {
						out[i] += fnum(em["weight"]) / W * fnum(pm["weight"]) / PW * q
					}
				}
			}
		}
		tblCache[kb] = out
		return out
	}

	// ---- slot presets
	type slot struct {
		w  float64
		lc map[string]any
	}
	slotsFrom := func(sub map[string]any) []slot {
		var out []slot
		hs, _ := sub["subHarvestables"].([]any)
		for _, h := range hs {
			hm := m(h)
			if hm == nil || len(m(hm["lootConfig"])) == 0 {
				continue
			}
			out = append(out, slot{fnum(hm["relativeProbability"]), m(hm["lootConfig"])})
		}
		return out
	}
	slotsOf := func(sub map[string]any) []slot { // a multi config here counts as none (as the Python)
		if sub == nil {
			return nil
		}
		t := str(sub["_type"])
		switch {
		case strings.Contains(t, "Ref"):
			g := ref(sub["subConfigRef"])
			if g == "" {
				g = ref(sub["multiConfigRef"])
			}
			r := rec(g, 12)
			if str(r["_type"]) == "SubHarvestableMultiConfigRecord" {
				return nil
			}
			sub = m(r["subConfig"])
		case t == "SubHarvestableConfigManual" || t == "SubHarvestableConfigSingleManual":
			sub = m(sub["subConfigManual"])
		case t == "SubHarvestableMultiConfigManual":
			return nil
		}
		return slotsFrom(sub)
	}
	tagByName := map[string][]string{}
	for g, n := range tagname {
		tagByName[n] = append(tagByName[n], g)
	}
	tagList := func(tl map[string]any) set {
		out := set{}
		if tl == nil {
			return out
		}
		if str(tl["_type"]) == "HarvestableTagListString" {
			for _, n := range strings.Fields(strings.ReplaceAll(str(tl["tags"]), ",", " ")) {
				for _, g := range tagByName[n] {
					out[g] = true
				}
			}
			return out
		}
		ts, _ := tl["tags"].([]any)
		for _, t := range ts {
			if g := ref(t); g != "" {
				out[g] = true
			}
		}
		return out
	}
	type tagged struct {
		tags  set
		slots []slot
	}
	type presetC struct {
		multi  bool
		single []slot
		tagged []tagged
		def    []slot
	}
	presetCache := map[string]*presetC{}
	preset := func(g string) *presetC {
		if p, ok := presetCache[g]; ok {
			return p
		}
		r := rec(g, 12)
		p := &presetC{}
		if str(r["_type"]) == "SubHarvestableMultiConfigRecord" {
			p.multi = true
			mc := m(r["multiConfig"])
			tcs, _ := mc["taggedConfigs"].([]any)
			for _, tc := range tcs {
				tm := m(tc)
				p.tagged = append(p.tagged, tagged{tagList(m(tm["tagList"])), slotsOf(m(tm["subConfig"]))})
			}
			p.def = slotsOf(m(mc["defaultConfig"]))
		} else {
			p.single = slotsFrom(m(r["subConfig"]))
		}
		presetCache[g] = p
		return p
	}
	lootForPoint := func(pre string, tags set) []slot {
		p := preset(pre)
		if !p.multi {
			return p.single
		}
		var best *tagged
		for k := range p.tagged {
			tc := &p.tagged[k]
			if len(tc.tags) == 0 {
				continue
			}
			sub := true
			for t := range tc.tags {
				if !tags[t] {
					sub = false
					break
				}
			}
			if sub && (best == nil || len(tc.tags) > len(best.tags)) {
				best = tc
			}
		}
		if best != nil {
			return best.slots
		}
		return p.def
	}

	// ---- the container tree and named sites
	norm := func(p string) string {
		p = strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
		if !strings.HasPrefix(p, "data/") {
			p = "data/" + p
		}
		return p
	}
	recs := map[string]*lootSoc{}
	var order []string
	for k := range socs {
		p := socs[k].path
		if _, dup := recs[p]; !dup {
			order = append(order, p)
		}
		recs[p] = &socs[k]
	}
	parents := map[string]map[string]bool{}
	addParent := func(c, p string) {
		if parents[c] == nil {
			parents[c] = map[string]bool{}
		}
		parents[c][p] = true
	}
	presetOf := map[string]map[string]bool{}
	edgeSite := map[[2]string]map[string]bool{}
	cry2star := map[string]string{}
	for _, p := range order {
		for k, v := range recs[p].locents {
			cry2star[strings.ToLower(k)] = strings.ToLower(v)
		}
	}
	for _, p := range order {
		r := recs[p]
		for _, c := range r.children {
			addParent(norm(c), p)
		}
		for _, sp := range r.spawners {
			if sp[0] == "" {
				continue
			}
			c := norm(sp[0])
			addParent(c, p)
			if sp[1] != "" && sp[1] != nullGUID {
				if presetOf[c] == nil {
					presetOf[c] = map[string]bool{}
				}
				presetOf[c][strings.ToLower(sp[1])] = true
			}
		}
		for _, pl := range r.places {
			c := norm(pl[0])
			addParent(c, p)
			st := strings.ToLower(pl[2])
			if st == "" {
				st = cry2star[strings.ToLower(pl[1])]
			}
			if st != "" {
				k := [2]string{p, c}
				if edgeSite[k] == nil {
					edgeSite[k] = map[string]bool{}
				}
				edgeSite[k][st] = true
			}
		}
	}
	var presetsUp func(p string, seen map[string]bool) set
	presetsUp = func(p string, seen map[string]bool) set {
		if ps, ok := presetOf[p]; ok {
			return ps
		}
		out := set{}
		seen[p] = true
		for q := range parents[p] {
			if !seen[q] {
				for g := range presetsUp(q, seen) {
					out[g] = true
				}
			}
		}
		delete(seen, p)
		return out
	}
	siteMemo := map[string]set{}
	var sitesOf func(p string, seen map[string]bool) set
	sitesOf = func(p string, seen map[string]bool) set {
		if v, ok := siteMemo[p]; ok {
			return v
		}
		out := set{}
		if strings.Contains(p, "/system/") && len(parents[p]) == 0 {
			out["body:"+p] = true
		}
		seen[p] = true
		for q := range parents[p] {
			if seen[q] {
				continue
			}
			if es, ok := edgeSite[[2]string{q, p}]; ok {
				for x := range es {
					out[x] = true
				}
			} else if strings.Contains(q, "/system/") {
				out["body:"+q] = true
			} else {
				for x := range sitesOf(q, seen) {
					out[x] = true
				}
			}
		}
		delete(seen, p)
		if len(out) == 0 {
			out["root:"+p] = true
		}
		siteMemo[p] = out
		return out
	}
	guidByName := func(n string) string {
		if i, ok := db.ByName[n]; ok {
			return strings.ToLower(db.Records[i].GUID)
		}
		return ""
	}
	fbStation := guidByName("SubHarvestableMultiConfigRecord.LootGeneration_MultiSlotpreset_Stations")
	fbGeneric := guidByName("SubHarvestableMultiConfigRecord.V3SlotPreset_Loot_Generic")
	locText := func(k string) string {
		if k == "" {
			return ""
		}
		return s.Loc(strings.TrimPrefix(k, "@"))
	}
	body := map[string]string{}
	for _, stem := range []string{"stanton1", "stanton1a", "stanton1b", "stanton1c", "stanton1d", "stanton2", "stanton2a", "stanton2b", "stanton2c", "stanton3", "stanton3a", "stanton3b", "stanton4", "stanton4a", "stanton4b", "stanton4c",
		"pyro1", "pyro2", "pyro3", "pyro4", "pyro5", "pyro5a", "pyro5b", "pyro5c", "pyro5d", "pyro5e", "pyro5f", "pyro6", "nyx1", "nyx2", "nyx3"} {
		n := locText(stem)
		if n == "" {
			n = locText(strings.ToUpper(stem[:1]) + stem[1:])
		}
		if n == "" {
			n = stem
		}
		body[stem] = n
	}
	starMemo := map[string][3]string{}
	starInfo := func(g string) [3]string {
		if v, ok := starMemo[g]; ok {
			return v
		}
		var chain []string
		cur := g
		for k := 0; k < 8 && cur != ""; k++ {
			i, ok := db.ByGUID[cur]
			if !ok || db.SName[db.Records[i].Struct] != "StarMapObject" {
				break
			}
			v := db.Record(i, 0)
			n := locText(str(v["name"]))
			if n == "" {
				n = recID(db.RecordName(i))
			}
			chain = append(chain, n)
			cur = ref(v["parent"])
		}
		var out [3]string
		if len(chain) > 0 {
			out[0] = strings.TrimSpace(chain[0])
			if len(chain) > 2 {
				out[1] = strings.TrimSpace(chain[1])
			}
			out[2] = strings.TrimSpace(strings.ReplaceAll(chain[len(chain)-1], " System", ""))
		}
		starMemo[g] = out
		return out
	}
	sysOf := func(x string, prefix bool) string {
		for _, kv := range [][2]string{{"pyro", "Pyro"}, {"nyx", "Nyx"}, {"stanton", "Stanton"}} {
			if (prefix && strings.HasPrefix(x, kv[0])) || (!prefix && strings.Contains(x, kv[0])) {
				return kv[1]
			}
		}
		return ""
	}
	siteLabel := func(site string) [3]string {
		switch {
		case strings.HasPrefix(site, "body:"):
			stem := strings.TrimSuffix(path.Base(site), ".socpak")
			b := body[stem]
			if b == "" {
				b = stem
			}
			return [3]string{"", b, sysOf(stem, true)}
		case strings.HasPrefix(site, "root:"):
			return [3]string{"", "", sysOf(site, false)}
		}
		return starInfo(site)
	}
	kinds := [][2]string{{"asddelving", "Onyx facility (ASD)"}, {"asd", "Onyx facility (ASD)"}, {"distributioncentre", "Distribution centre"}, {"dcdelving", "Distribution centre"}, {"orbageddon", "Orbageddon site"},
		{"stormbreaker", "Stormbreaker lab"}, {"welcometonyx", "Nyx outpost"}, {"rockcracker", "Rock Cracker"}, {"kareah", "Security Post Kareah"}, {"asteroidbase", "Asteroid base"}, {"soo", "Siege of Orison"},
		{"tsg", "TSG site"}, {"cave", "Cave"}, {"floatingisland", "Floating islands"}, {"fleetweek", "Floating islands"}, {"holidaybox", "Holiday gift box"}, {"colonialoutpost", "Outpost"}, {"derelictoutpost", "Derelict outpost"},
		{"derelict", "Derelict"}, {"techoutpost", "Outpost"}, {"junksite", "Junk site"}, {"ug_facility", "Underground facility"}, {"ugf", "Underground facility"}, {"reststop", "Rest stop"}, {"station", "Station"},
		{"drlct", "Derelict outpost"}, {"outpost", "Outpost"}, {"fob", "Military site"}, {"prison", "Prison"}, {"caterpillar", "Caterpillar wreck"}, {"spacederelict", "Space derelict"}, {"foodanddrink", "Shops & restaurants"}, {"flagship", "City"}}
	kindOf := func(p string, pres set) string {
		var names []string
		for g := range pres {
			if i, ok := db.ByGUID[g]; ok {
				names = append(names, db.RecordName(i))
			}
		}
		sort.Strings(names)
		for _, src := range []string{strings.ToLower(strings.Join(names, " ")), p} {
			for _, kv := range kinds {
				if strings.Contains(src, kv[0]) {
					return kv[1]
				}
			}
		}
		return "Other"
	}

	// ---- every loot spot → its site
	type agg struct{ spots, q float64 }
	siteItems := map[string]map[string]*agg{}
	siteArea := map[string]map[string]map[int]bool{}
	type kc struct {
		n     map[string]int
		order []string
	}
	siteKinds := map[string]*kc{}
	var siteOrder []string
	est := set{}
	for _, p := range order {
		r := recs[p]
		if len(r.points) == 0 {
			continue
		}
		pres := presetsUp(p, map[string]bool{})
		guessed := false
		if len(pres) == 0 {
			g := fbGeneric
			if strings.Contains(p, "station") {
				g = fbStation
			}
			pres = set{g: true}
			guessed = true
		}
		ag := map[string]*agg{}
		keys := make([]string, 0, len(r.points))
		total := 0
		for k, n := range r.points {
			keys = append(keys, k)
			total += n
		}
		sort.Strings(keys)
		var pl []string
		for g := range pres {
			pl = append(pl, g)
		}
		sort.Strings(pl)
		for _, key := range keys {
			n := float64(r.points[key])
			tags := set{}
			if key != "" {
				for _, t := range strings.Split(key, ",") {
					tags[strings.ToLower(t)] = true
				}
			}
			tags = withAnc(tags)
			for _, g := range pl {
				slots := lootForPoint(g, tags)
				SW := 0.0
				for _, sl := range slots {
					SW += sl.w
				}
				if SW == 0 {
					SW = 1
				}
				for _, sl := range slots {
					tbl := ref(sl.lc["lootTableV3"])
					if tbl == "" {
						tbl = ref(sl.lc["lootTable"])
					}
					if tbl == "" {
						continue
					}
					lcons := m(sl.lc["lootConstraints"])
					for i, q := range tableProbs(tbl, lcons["poolFilter"], lcons["secondaryChoices"]) {
						if q <= 0 {
							continue
						}
						a := ag[i]
						if a == nil {
							a = &agg{}
							ag[i] = a
						}
						a.spots += n * sl.w / SW / float64(len(pres))
						a.q = math.Max(a.q, q*sl.w/SW)
					}
				}
			}
		}
		kind := kindOf(p, pres)
		area := 0
		if strings.Contains(p, "/ugf/asd/") && strings.Contains(path.Base(p), "science") {
			area = 1
		}
		var sites []string
		for x := range sitesOf(p, map[string]bool{}) {
			sites = append(sites, x)
		}
		sort.Strings(sites)
		for _, site := range sites {
			k := siteKinds[site]
			if k == nil {
				k = &kc{n: map[string]int{}}
				siteKinds[site] = k
				siteOrder = append(siteOrder, site)
				siteItems[site] = map[string]*agg{}
				siteArea[site] = map[string]map[int]bool{}
			}
			if _, ok := k.n[kind]; !ok {
				k.order = append(k.order, kind)
			}
			k.n[kind] += total
			if guessed {
				est[site] = true
			}
			for i, a := range ag {
				b := siteItems[site][i]
				if b == nil {
					b = &agg{}
					siteItems[site][i] = b
				}
				b.spots += a.spots
				b.q = math.Max(b.q, a.q)
				if siteArea[site][i] == nil {
					siteArea[site][i] = map[int]bool{}
				}
				siteArea[site][i][area] = true
			}
		}
	}
	var locs []map[string]any
	idx := map[string]int{}
	for _, site := range siteOrder {
		lb := siteLabel(site)
		k := siteKinds[site]
		best, bn := "", -1
		for _, x := range k.order { // most common, ties to the first seen (Counter.most_common)
			if k.n[x] > bn {
				best, bn = x, k.n[x]
			}
		}
		idx[site] = len(locs)
		locs = append(locs, map[string]any{"name": lb[0], "body": lb[1], "system": lb[2], "kind": best, "est": est[site]})
	}
	full := map[string][][]float64{} // every site of every item (for the near index)
	for _, site := range siteOrder {
		for i, a := range siteItems[site] {
			row := []float64{float64(idx[site]), round(a.spots, 2), round(a.q, 6)}
			if ar := siteArea[site][i]; len(ar) == 1 && !ar[0] {
				row = append(row, 1)
			}
			full[i] = append(full[i], row)
		}
	}
	for i := range full { // a stable order (the Python's followed its dict order)
		sort.SliceStable(full[i], func(a, b int) bool { return full[i][a][0] < full[i][b][0] })
	}

	// ---- NPC and container loot (loot tables on entity classes)
	reNpc1 := regexp.MustCompile(`^PU_Human[-_]Enemy[-_]GroundCombat[-_]NPC[-_]`)
	reNpc2 := regexp.MustCompile(`^PU_Human[-_]`)
	reSp := regexp.MustCompile(`\s+`)
	reTail := regexp.MustCompile(`( \d+[a-z]?| [A-Z][a-z]{1,3}| [a-z]| v\d+)$`)
	npcLabel := func(c string) string {
		c = reNpc1.ReplaceAllString(c, "")
		c = reNpc2.ReplaceAllString(c, "")
		c = strings.ReplaceAll(c, "Corpse_", "Body: ")
		c = strings.NewReplacer("_", " ", "-", " ").Replace(c)
		c = strings.TrimSpace(reSp.ReplaceAllString(c, " "))
		for k := 0; k < 2; k++ {
			c = reTail.ReplaceAllString(c, "")
		}
		return c
	}
	npcBest := map[string]map[string]float64{}
	for _, c := range npcs {
		if c.table == "" {
			continue
		}
		for i, q := range tableProbs(c.table, nil, nil) {
			if q <= 0 {
				continue
			}
			if npcBest[i] == nil {
				npcBest[i] = map[string]float64{}
			}
			l := npcLabel(c.class)
			npcBest[i][l] = math.Max(npcBest[i][l], q)
		}
	}

	// ---- the compact copy
	miniItems := map[string]any{}
	for i, rows := range full {
		var keep [][]float64
		for _, r := range rows {
			if r[2] >= 1e-5 {
				keep = append(keep, r)
			}
		}
		if len(keep) == 0 {
			continue
		}
		sort.SliceStable(keep, func(a, b int) bool { return keep[a][1]*keep[a][2] > keep[b][1]*keep[b][2] })
		n := len(keep)
		if len(keep) > 150 {
			keep = keep[:150]
		}
		miniItems[i] = map[string]any{"n": n, "s": keep}
	}
	miniNpc := map[string]any{}
	for i, best := range npcBest {
		var rows [][2]any
		for k, v := range best {
			rows = append(rows, [2]any{k, round(v, 5)})
		}
		sort.SliceStable(rows, func(a, b int) bool {
			if rows[a][1].(float64) != rows[b][1].(float64) {
				return rows[a][1].(float64) > rows[b][1].(float64)
			}
			return rows[a][0].(string) < rows[b][0].(string)
		})
		if len(rows) > 12 {
			rows = rows[:12]
		}
		miniNpc[i] = rows
	}

	// ---- "what can drop here" (loot_near.py)
	reLowerID := regexp.MustCompile(`^[a-z0-9_]+$`)
	pretty := func(n string) string {
		n = strings.TrimSpace(n)
		if n == "" || reLowerID.MatchString(n) {
			return ""
		}
		if strings.Contains(n, "_") && !strings.Contains(n, " ") {
			n = strings.ReplaceAll(n, "_", " ")
		}
		return n
	}
	category := func(p string) string {
		if k := strings.LastIndex(p, "/entities/scitem/"); k >= 0 {
			p = p[k+len("/entities/scitem/"):]
		}
		segs := map[string]bool{}
		for _, x := range strings.Split(p, "/") {
			segs[x] = true
		}
		switch {
		case segs["helmet"]:
			return "Helmets"
		case segs["backpack"]:
			return "Backpacks"
		case segs["undersuit"] || segs["bespokesuit"]:
			return "Undersuits"
		case strings.HasPrefix(p, "characters/human/armor"):
			return "Armor"
		case strings.HasPrefix(p, "characters/human/clothing") || strings.HasPrefix(p, "characters/human/head"):
			return "Clothing"
		case strings.HasPrefix(p, "weapons/fps_weapons") || strings.HasPrefix(p, "weapons/melee") || strings.HasPrefix(p, "weapons/throwable"):
			return "Weapons"
		case strings.HasPrefix(p, "weapons/weapon_modifier"):
			return "Attachments"
		case strings.HasPrefix(p, "weapons/magazines"):
			return "Magazines"
		case strings.HasPrefix(p, "weapons/devices") || strings.Contains(p, "/mining"):
			return "Mining & tools"
		case strings.Contains(p, "harvestable"):
			return "Harvestables"
		case strings.Contains(p, "consumable") || strings.Contains(p, "/prop"):
			return "Consumables"
		}
		return "Other"
	}
	refine := func(g, cat string) string {
		if cat != "Other" {
			return cat
		}
		t, sub := "", ""
		if i, ok := irec[g]; ok {
			if ad := compOf(db.Record(i, 2), "SAttachableComponentParams"); ad != nil {
				def := m(ad["AttachDef"])
				t, sub = str(def["Type"]), str(def["SubType"])
			}
		}
		switch {
		case t == "Drink" || t == "Food":
			return "Food & drink"
		case t == "Currency" || (t == "Misc" && (sub == "Trophy" || sub == "UNDEFINED")):
			return "Valuables"
		case t == "Misc" && sub == "Harvestable":
			return "Harvestables"
		case t == "Misc" && sub == "Junk":
			return "Junk"
		case t == "Container" && sub == "Medical":
			return "Consumables"
		}
		return cat
	}
	type nr struct {
		g, nm string
		r     []float64
	}
	locRows := make([][]nr, len(locs))
	var gs []string
	for g := range full {
		gs = append(gs, g)
	}
	sort.Strings(gs)
	for _, g := range gs {
		nm := pretty(iname[g])
		if nm == "" {
			continue
		}
		for _, r := range full[g] {
			if r[1]*r[2] >= 1e-5 {
				locRows[int(r[0])] = append(locRows[int(r[0])], nr{g, nm, r})
			}
		}
	}
	var cats []string
	catIx := map[string]int{}
	var nItems [][3]any
	itemIx := map[string]int{}
	nearLoc := make([][][]float64, len(locs))
	for li, rows := range locRows {
		sort.SliceStable(rows, func(a, b int) bool { return rows[a].r[1]*rows[a].r[2] > rows[b].r[1]*rows[b].r[2] })
		if len(rows) > 120 {
			rows = rows[:120]
		}
		keep := [][]float64{}
		for _, x := range rows {
			if _, ok := itemIx[x.g]; !ok {
				c := refine(x.g, category(ifile[x.g]))
				if _, ok := catIx[c]; !ok {
					catIx[c] = len(cats)
					cats = append(cats, c)
				}
				itemIx[x.g] = len(nItems)
				nItems = append(nItems, [3]any{x.g, x.nm, catIx[c]})
			}
			row := []float64{float64(itemIx[x.g]), x.r[1], x.r[2]}
			if len(x.r) > 3 {
				row = append(row, x.r[3])
			}
			keep = append(keep, row)
		}
		nearLoc[li] = keep
	}
	return map[string]any{"build": build, "version": version, "locations": locs, "areas": []string{"", "Site B"},
		"items": miniItems, "npc": miniNpc, "near": map[string]any{"cats": cats, "items": nItems, "loc": nearLoc}}
}

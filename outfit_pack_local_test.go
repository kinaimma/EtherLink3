package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"sccompanion/internal/dcb"
	"sccompanion/internal/live"
	"sccompanion/internal/p4k"
)

func openLocalSource(t *testing.T) *live.Source {
	path := os.Getenv("OUTFIT_P4K")
	if path == "" {
		t.Skip("set OUTFIT_P4K")
	}
	a, err := p4k.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	e, _ := a.Find("Data/Game2.dcb")
	raw, _ := a.Read(e)
	db, err := dcb.Open(raw)
	if err != nil {
		t.Fatal(err)
	}
	return live.New(a, db)
}

// em3cGeo: an EM3C mesh's positions and indices (the parts the pack must reproduce; UVs and colours it leaves out)
func em3cGeo(gzb []byte) ([]byte, []byte) {
	b := gunzipBytes(gzb)
	if len(b) < 36 {
		return nil, nil
	}
	nv := int(binary.LittleEndian.Uint32(b[4:]))
	return b[:36+nv*6], b[36+nv*14:]
}

// TestOutfitPackSameLocal: pieces posed from the pack (unclustered) match Ether Link's own, document and geometry.
// OUTFIT_P4K=<Data.p4k> [OUTFIT_N=40]
func TestOutfitPackSameLocal(t *testing.T) {
	src := openLocalSource(t)
	_, femGz := src.OutfitIndex()
	var fem []string
	_ = json.Unmarshal(gunzipBytes(femGz), &fem)
	ids := []string{"m_body", "f_body__f", "protos_human_male_face_t1_pu_head", "protos_human_female_face_t1_pu_head__f"}
	cat := src.OutfitCatalog()
	n, _ := strconv.Atoi(os.Getenv("OUTFIT_N"))
	if n <= 0 {
		n = 40
	}
	for i := 0; i < len(cat); i += max(1, len(cat)/n) {
		ids = append(ids, cat[i].ID)
	}
	for i := 0; i < len(fem); i += max(1, len(fem)/(n/2+1)) {
		ids = append(ids, fem[i]+"__f")
	}
	grips := gripGuns(src)
	names := live.OutfitPoseNames(grips)
	pt := src.OutfitPoseTable(names)
	ptj, _ := json.Marshal(pt)
	fmt.Printf("%d grip guns, %d poses, %d in the table, table %.1f MB gzipped\n", len(grips), len(names), len(pt.W), float64(len(gzBytes(ptj)))/1e6)
	var back live.PoseTable // through JSON, as Portable reads it
	if err := json.Unmarshal(ptj, &back); err != nil {
		t.Fatal(err)
	}
	poses := []string{"", "idle", "aim", "pistol", "draw-aim.2", "draw-pistol.4", "hmg"}
	if len(grips) > 0 {
		poses = append(poses, "shoulder~"+grips[0], "draw-shoulder~"+grips[0]+".3", "hmg~"+grips[len(grips)-1], "draw-hmg~"+grips[len(grips)-1]+".1")
	}
	same, diff, checked := 0, 0, 0
	worst := 0.0
	for _, id := range ids {
		tpl, _, r, err := src.OutfitRestOf(id)
		if err != nil {
			continue
		}
		r2, err := live.DecodeRest(live.EncodeRest(r))
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		for _, p := range poses {
			whole := id
			if p != "" {
				whole += "@" + p
			}
			f, err := src.Outfit(whole)
			if err != nil {
				continue
			}
			mb, _ := src.Mesh(f.Meshes[0])
			doc, _, pm, err := live.PosedFromPack(whole, tpl, r2, &back)
			checked++
			if err != nil {
				t.Errorf("%s: %v", whole, err)
				diff++
				continue
			}
			var a, b map[string]any
			_ = json.Unmarshal(gunzipBytes(f.Doc), &a)
			_ = json.Unmarshal(gunzipBytes(doc), &b)
			p1, i1 := em3cGeo(mb)
			p2, i2 := em3cGeo(pm)
			d := posDiff(p1, p2)
			worst = max(worst, d)
			ok := reflect.DeepEqual(a, b) && d < 0.0002 && bytes.Equal(i1, i2)
			if ok {
				same++
			} else {
				diff++
				if diff < 6 {
					var ks []string
					for k := range a {
						if !reflect.DeepEqual(a[k], b[k]) {
							ks = append(ks, k)
						}
					}
					t.Errorf("%s differs: doc keys %v, positions off by %.5f m, indices same %v", whole, ks, d, bytes.Equal(i1, i2))
				}
			}
			src.Release("outfit." + whole)
		}
		src.Release("outfit." + id)
	}
	fmt.Printf("checked %d posed pieces: %d the same, %d different; positions at most %.3f mm apart\n", checked, same, diff, worst*1000)
}

// TestOutfitPackSizeLocal: the pack's size for a range of pieces. OUTFIT_P4K OUTFIT_RANGE=a:b OUTFIT_OUT=<tsv>
func TestOutfitPackSizeLocal(t *testing.T) {
	src := openLocalSource(t)
	t0 := time.Now()
	ix, femGz := src.OutfitIndex()
	setOutfits(ix, gunzipBytes(femGz))
	ids := outfitKeys()
	if r := os.Getenv("OUTFIT_RANGE"); r != "" {
		x, y, _ := strings.Cut(r, ":")
		lo, _ := strconv.Atoi(x)
		hi, _ := strconv.Atoi(y)
		ids = ids[min(lo, len(ids)):min(hi, len(ids))]
	}
	docs, rests, n := 0, map[string]int{}, 0
	for _, id := range ids {
		doc, mesh, r, err := src.OutfitRestOf(id)
		src.Release("outfit." + id)
		if err != nil {
			continue
		}
		n++
		docs += len(doc)
		if _, ok := rests[mesh]; ok {
			continue
		}
		clusterRest(r)
		rests[mesh] = len(live.EncodeRest(r))
	}
	tot := 0
	var sb strings.Builder
	for m, s := range rests {
		tot += s
		fmt.Fprintf(&sb, "%s\t%d\n", m, s)
	}
	fmt.Fprintf(&sb, "#docs\t%d\t%d\n", n, docs)
	if out := os.Getenv("OUTFIT_OUT"); out != "" {
		_ = os.WriteFile(out, []byte(sb.String()), 0o644)
	}
	fmt.Printf("%d pieces: docs %.1f MB, %d models at rest %.1f MB (%.0fs)\n", n, float64(docs)/1e6, len(rests), float64(tot)/1e6, time.Since(t0).Seconds())
}

// posDiff: the largest distance between two EM3C meshes' vertices (their header and 16-bit positions), in metres
func posDiff(a, b []byte) float64 {
	if len(a) != len(b) || len(a) < 36 {
		return 1e9
	}
	le := binary.LittleEndian
	f := func(x []byte, o int) float64 { return float64(math.Float32frombits(le.Uint32(x[o:]))) }
	nv := int(le.Uint32(a[4:]))
	worst := 0.0
	for i := 0; i < nv; i++ {
		for ax := 0; ax < 3; ax++ {
			va := f(a, 12+ax*4) + (float64(int16(le.Uint16(a[36+(i*3+ax)*2:])))+32768)/65535*(f(a, 24+ax*4)-f(a, 12+ax*4))
			vb := f(b, 12+ax*4) + (float64(int16(le.Uint16(b[36+(i*3+ax)*2:])))+32768)/65535*(f(b, 24+ax*4)-f(b, 12+ax*4))
			worst = max(worst, math.Abs(va-vb))
		}
	}
	return worst
}

// TestPackDirLocal writes a small armour pack (the listed pieces, the bodies and heads, the whole pose table), the names
// and the listed FPS items into a folder in the cache's layout, with entries.json (entry -> files), for a Portable test
// cache. OUTFIT_P4K OUTFIT_IDS=a,b OUTFIT_FPS=c,d OUTFIT_OUT=<dir>
func TestPackDirLocal(t *testing.T) {
	src := openLocalSource(t)
	out := os.Getenv("OUTFIT_OUT")
	if out == "" {
		t.Skip("set OUTFIT_OUT")
	}
	entries := map[string][]string{}
	write := func(name string, b []byte) {
		p := out + "/" + name
		_ = os.MkdirAll(p[:strings.LastIndex(p, "/")], 0o755)
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ix, femGz := src.OutfitIndex()
	write("item/outfits.json.gz", gzBytes(ix))
	write("item/female.json.gz", femGz)
	entries["item/outfits.json.gz"] = []string{"item/outfits.json.gz", "item/female.json.gz"}
	for _, n := range []string{"gearnames", "places"} {
		var doc map[string]any
		if n == "gearnames" {
			doc = src.GearNames()
		} else {
			doc = src.Places()
		}
		j, _ := json.Marshal(doc)
		write("data/"+n+".json.gz", gzBytes(j))
		entries["data/"+n+".json.gz"] = []string{"data/" + n + ".json.gz"}
	}
	ids := append(live.OutfitBodyIDs(), strings.Split(os.Getenv("OUTFIT_IDS"), ",")...)
	pack, seen := []string{}, map[string]bool{}
	for _, id := range ids {
		if id == "" {
			continue
		}
		doc, mesh, r, err := src.OutfitRestOf(id)
		if err != nil {
			t.Logf("%s: %v", id, err)
			continue
		}
		write(packDocName(id), doc)
		pack = append(pack, packDocName(id))
		if !seen[mesh] {
			seen[mesh] = true
			clusterRest(r)
			write(packRestName(mesh), live.EncodeRest(r))
			pack = append(pack, packRestName(mesh))
		}
	}
	pt := src.OutfitPoseTable(live.OutfitPoseNames(gripGuns(src)))
	j, _ := json.Marshal(pt)
	write(packPoses, gzBytes(j))
	entries[packPoses] = append(pack, packPoses)
	sel := selFor(src, "fps")
	write("item/fps.json.gz", src.FpsIndex(sel))
	entries["item/fps.json.gz"] = []string{"item/fps.json.gz"}
	for _, c := range strings.Split(os.Getenv("OUTFIT_FPS"), ",") {
		e, ok := sel[c]
		if c == "" || !ok {
			continue
		}
		f, err := src.Fps(c, e[0])
		if err != nil {
			t.Logf("fps %s: %v", c, err)
			continue
		}
		dn := "item/fps." + c + ".json.gz"
		write(dn, f.Doc)
		fs := []string{dn}
		for _, m := range f.Meshes {
			if b, ok := src.Mesh(m); ok {
				write("mesh/"+m+".m3d.gz", slimMesh(b))
				fs = append(fs, "mesh/"+m+".m3d.gz")
			}
		}
		entries[dn] = fs
	}
	ej, _ := json.MarshalIndent(entries, "", " ")
	write("entries.json", ej)
	fmt.Printf("pack dir: %d entries, %d pack files\n", len(entries), len(pack))
}

package main

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
)

// export a cache, import it into an empty cache folder, and read it back (both scopes)
func TestCacheExportImport(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, filepath.Join(root, "a"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-abcdef12", Version: "4.10.201"})
	put := func(entry string, files ...string) {
		c.begin(entry, files, nil)
		for _, f := range files {
			c.put(f, []byte("data:"+f))
		}
		c.finish(entry)
	}
	put("item/ships.json.gz", "item/ships.json.gz")
	put("item/ship.A.json.gz", "item/ship.A.json.gz", "mesh/A.m3d.gz", "tex/a_diff.png")
	put("item/interior.A.json.gz", "item/interior.A.json.gz", "mesh/int.m3d.gz")
	put("item/fps.X.json.gz", "item/fps.X.json.gz")
	put(packPoses, packPoses, packDocName("m_body"), packRestName("m_body")) // the armour pack (outfitpack.go)
	put("data/gearnames.json.gz", "data/gearnames.json.gz")
	put("data/loot.json.gz", "data/loot.json.gz")
	c.put("tex/ship.A.34.webp", []byte("pic"))
	c.setBuilt("ships", true)
	c.setBuilt("fps", true)
	for _, scope := range []string{"full", "interlink"} {
		st := &cacheIOState{}
		out := filepath.Join(root, scope+".zip")
		if err := c.exportZip(out, scope, st); err != nil {
			t.Fatal(scope, err)
		}
		d := newTestCache(t, filepath.Join(root, "b-"+scope))
		if scope == "interlink" { // Ether Link refuses an Interlink Portable cache; Interlink Portable takes it
			if _, err := d.importZip(out, &cacheIOState{}); err == nil {
				t.Fatal("Ether Link imported an Interlink Portable cache")
			}
			edition = "interlink"
		}
		info, err := d.importZip(out, &cacheIOState{})
		edition = ""
		if err != nil {
			t.Fatal(scope, err)
		}
		d.open(nil) // no game on this PC: the imported build, read-only
		if info.Scope != scope || d.meta == nil || !d.readOnly {
			t.Fatalf("%s: imported %+v, open %v", scope, info, d.dir)
		}
		b, ok := d.read("mesh/A.m3d.gz")
		_, hasTex := d.read("tex/a_diff.png")
		_, hasInt := d.read("item/interior.A.json.gz")
		_, hasFps := d.read("item/fps.X.json.gz")
		_, hasPic := d.read("tex/ship.A.34.webp")
		if !ok || string(b) != "data:mesh/A.m3d.gz" || !hasPic || !d.built("ships") {
			t.Fatalf("%s: mesh %v pic %v ships %v", scope, ok, hasPic, d.built("ships"))
		}
		_, hasPack := d.read(packRestName("m_body"))
		_, hasNames := d.read("data/gearnames.json.gz")
		_, hasLoot := d.read("data/loot.json.gz")
		// (12-24) Portable's On foot without the game: the FPS models, the armour pack and the gear names come along
		if scope == "interlink" && (hasTex || hasInt || !hasFps || d.built("fps") || !hasPack || !hasNames || hasLoot || !d.complete(packPoses)) {
			t.Fatalf("interlink: tex %v interior %v fps %v pack %v names %v loot %v", hasTex, hasInt, hasFps, hasPack, hasNames, hasLoot)
		}
		if scope == "full" && (!hasTex || !hasInt || !hasFps) {
			t.Fatalf("full lost tex %v interior %v fps %v", hasTex, hasInt, hasFps)
		}
		if bad := d.verify(); len(bad) > 0 {
			t.Fatalf("%s: verify after import: %v", scope, bad)
		}
		st2, _ := os.Stat(out)
		t.Logf("%s: %d bytes, %d files", scope, st2.Size(), info.Files)
	}
}

// Interlink Portable importing a full cache keeps only the ship documents, meshes and 3/4 pictures
func TestCacheImportTrimsForInterlink(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, filepath.Join(root, "a"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-abcdef12", Version: "4.10.201"})
	put := func(entry string, files ...string) {
		c.begin(entry, files, nil)
		for _, f := range files {
			c.put(f, []byte("data:"+f))
		}
		c.finish(entry)
	}
	put("item/ships.json.gz", "item/ships.json.gz")
	put("item/ship.A.json.gz", "item/ship.A.json.gz", "mesh/A.m3d.gz", "tex/a_diff.png")
	put("item/interior.A.json.gz", "item/interior.A.json.gz", "mesh/int.m3d.gz")
	put("data/loot.json.gz", "data/loot.json.gz")
	c.put("tex/ship.A.34.webp", []byte("pic"))
	c.put("tex/ship.A.top.webp", []byte("pic"))
	c.setBuilt("ships", true)
	c.setBuilt("gamedata", true)
	out := filepath.Join(root, "full.zip")
	if err := c.exportZip(out, "full", &cacheIOState{}); err != nil {
		t.Fatal(err)
	}
	edition = "interlink"
	defer func() { edition = "" }()
	d := newTestCache(t, filepath.Join(root, "p"))
	st := &cacheIOState{}
	if _, err := d.importZip(out, st); err != nil {
		t.Fatal(err)
	}
	d.open(nil)
	for f, want := range map[string]bool{"item/ships.json.gz": true, "item/ship.A.json.gz": true, "mesh/A.m3d.gz": true, "tex/ship.A.34.webp": true,
		"tex/a_diff.png": false, "item/interior.A.json.gz": false, "mesh/int.m3d.gz": false, "data/loot.json.gz": false, "tex/ship.A.top.webp": false} {
		if _, ok := d.read(f); ok != want {
			t.Errorf("%s: kept %v, want %v", f, ok, want)
		}
	}
	if !d.built("ships") || d.built("gamedata") {
		t.Errorf("built: ships %v gamedata %v", d.built("ships"), d.built("gamedata"))
	}
	if bad := d.verify(); len(bad) > 0 {
		t.Fatalf("verify after import: %v", bad)
	}
	if st.Done != st.Total {
		t.Errorf("progress %d / %d", st.Done, st.Total)
	}
}

// a test mesh: EM3C, nv vertices with random UVs and colours, gzipped fast (as the builder writes them)
func testMesh(nv int) []byte {
	var raw bytes.Buffer
	le := binary.LittleEndian
	raw.WriteString("EM3C")
	_ = binary.Write(&raw, le, uint32(nv))
	_ = binary.Write(&raw, le, uint32(nv))
	_ = binary.Write(&raw, le, [6]float32{-1, -1, -1, 1, 1, 1})
	r := rand.New(rand.NewSource(1))
	for i := 0; i < nv*3; i++ {
		_ = binary.Write(&raw, le, int16(i*37))
	}
	for i := 0; i < nv*8; i++ { // uv + colour: noise
		raw.WriteByte(byte(r.Intn(256)))
	}
	for i := 0; i < nv; i++ {
		_ = binary.Write(&raw, le, uint16(i))
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestSpeed)
	_, _ = zw.Write(raw.Bytes())
	zw.Close()
	return gz.Bytes()
}

func TestSlimMesh(t *testing.T) {
	b := testMesh(3000)
	s := slimMesh(b)
	if len(s) >= len(b)*3/4 {
		t.Fatalf("slim %d of %d bytes", len(s), len(b))
	}
	m1, err1 := decodeEM3(b)
	m2, err2 := decodeEM3(s)
	if err1 != nil || err2 != nil || len(m1.pos) != len(m2.pos) || len(m1.idx) != len(m2.idx) || m1.pos[1234] != m2.pos[1234] || m1.idx[2999] != m2.idx[2999] {
		t.Fatalf("slim mesh differs: %v %v", err1, err2)
	}
	if x := []byte("not a mesh"); !bytes.Equal(slimMesh(x), x) {
		t.Fatal("changed a non-mesh")
	}
}

// an Interlink export slims its meshes, and its record has the slim sizes (verify passes after import)
func TestInterlinkExportSlim(t *testing.T) {
	root := t.TempDir()
	c := newTestCache(t, filepath.Join(root, "a"))
	c.open(&gameInstall{Channel: "LIVE", Key: "4.10.201-abcdef12", Version: "4.10.201"})
	mesh := testMesh(5000)
	c.begin("item/ships.json.gz", []string{"item/ships.json.gz"}, nil)
	c.put("item/ships.json.gz", []byte("[]"))
	c.finish("item/ships.json.gz")
	c.begin("item/ship.A.json.gz", []string{"item/ship.A.json.gz", "mesh/A.m3d.gz"}, nil)
	c.put("item/ship.A.json.gz", []byte("{}"))
	c.put("mesh/A.m3d.gz", mesh)
	c.finish("item/ship.A.json.gz")
	c.setBuilt("ships", true)
	out := filepath.Join(root, "il.zip")
	if err := c.exportZip(out, "interlink", &cacheIOState{}); err != nil {
		t.Fatal(err)
	}
	edition = "interlink"
	defer func() { edition = "" }()
	for _, src := range []string{out, ""} {
		if src == "" { // and a full export, trimmed and slimmed on import
			src = filepath.Join(root, "full.zip")
			edition = ""
			if err := c.exportZip(src, "full", &cacheIOState{}); err != nil {
				t.Fatal(err)
			}
			edition = "interlink"
		}
		d := newTestCache(t, filepath.Join(root, "p"+filepath.Base(src)))
		if _, err := d.importZip(src, &cacheIOState{}); err != nil {
			t.Fatal(err)
		}
		d.open(nil)
		b, ok := d.read("mesh/A.m3d.gz")
		if !ok || len(b) >= len(mesh)*3/4 {
			t.Fatalf("%s: mesh %v, %d bytes of %d", src, ok, len(b), len(mesh))
		}
		if bad := d.verify(); len(bad) > 0 {
			t.Fatalf("%s: verify: %v", src, bad)
		}
	}
}

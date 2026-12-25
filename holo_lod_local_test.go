package main

import (
	"archive/zip"
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"
)

// LOD_ZIP=<interlink cache zip> LOD_OUT=<zip>: the same cache with its meshes clustered (to look at it in Interlink)
func TestLODZipLocal(t *testing.T) {
	in, out := os.Getenv("LOD_ZIP"), os.Getenv("LOD_OUT")
	if in == "" || out == "" {
		t.Skip("LOD_ZIP / LOD_OUT not set")
	}
	zr, err := zip.OpenReader(in)
	if err != nil {
		t.Fatal(err)
	}
	defer zr.Close()
	read := func(f *zip.File) []byte { rc, _ := f.Open(); b, _ := io.ReadAll(rc); rc.Close(); return b }
	plan := newLODPlan()
	for _, f := range zr.File {
		if strings.HasPrefix(f.Name, "EtherLinkCache/item/ship.") {
			plan.addDoc(read(f))
		}
	}
	var meta cacheMeta
	for _, f := range zr.File {
		if f.Name == "EtherLinkCache/meta.json" {
			_ = json.Unmarshal(read(f), &meta)
		}
	}
	o, _ := os.Create(out)
	zw := zip.NewWriter(o)
	var before, after int64
	for _, f := range zr.File {
		if f.Name == "EtherLinkCache/meta.json" {
			continue
		}
		b := read(f)
		name := strings.TrimPrefix(f.Name, "EtherLinkCache/")
		if strings.HasPrefix(name, "mesh/") {
			before += int64(len(b))
			g, r := plan.forFile(name)
			b = slimMeshLOD(b, g, r)
			after += int64(len(b))
			meta.Sizes[name] = int64(len(b))
		}
		w, _ := zw.CreateHeader(&zip.FileHeader{Name: f.Name, Method: zip.Store})
		_, _ = w.Write(b)
	}
	mb, _ := json.Marshal(meta)
	w, _ := zw.Create("EtherLinkCache/meta.json")
	_, _ = w.Write(mb)
	zw.Close()
	o.Close()
	t.Logf("meshes %d KB -> %d KB (%d %%); %d meshes planned, %d left whole", before>>10, after>>10, after*100/max(1, before), len(plan.groups), len(plan.skip))
	t.Logf("rigged meshes clustered by bone run: %d", len(plan.runs))
}

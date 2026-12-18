package main

import (
	"encoding/json"
	"os"
	"testing"
)

func TestHoloLocal(t *testing.T) {
	dir := os.Getenv("HOLO_DUMP")
	if dir == "" {
		t.Skip("HOLO_DUMP not set")
	}
	for _, id := range []string{"AEGS_Gladius", "DRAK_Dragonfly", "CNOU_HoverQuad"} {
		raw, err := os.ReadFile(dir + "/item/ship." + id + ".json.gz")
		if err != nil {
			t.Log(err)
			continue
		}
		var doc struct {
			Ship  map[string]any   `json:"ship"`
			Parts []map[string]any `json:"parts"`
		}
		_ = json.Unmarshal(gunzipBytes(raw), &doc)
		mb, _ := os.ReadFile(dir + "/mesh/" + doc.Ship["mesh"].(string) + ".m3d.gz")
		m, err := decodeEM3(mb)
		if err != nil {
			t.Fatal(err)
		}
		c := clusterMesh(m.pos, m.idx, 36)
		b := encodeHolo(c)
		t.Logf("%s: %d verts %d tris -> %d verts %d tris, %d bytes; parts with place: %d", id, len(m.pos), len(m.idx)/3, len(c.pos), len(c.idx)/3, len(b), len(doc.Parts))
		_ = os.WriteFile("/tmp/holo_"+id+".m3d.gz", b, 0o644)
	}
}

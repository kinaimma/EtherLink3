package main

// Outfits' index and menu icons (Ether Link 3): both come from the game cache. The index ({items: {uuid: {id, slot,
// fam, h}}, with}) is built from the game's records (internal/live/outfit.go, item/outfits.json.gz); each icon
// (<id>_i.webp, 256 px) is drawn by the page from the cached models the first time a list shows it (core.js
// ShipPics, saved as tex/oart.<id>.webp). Nothing is built into the exe any more. A pack in an "outfit-art" folder
// next to the exe still takes precedence (testing).

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

type outfitArt struct {
	dir  string
	game *gameFiles
}

var reOutfitArt = regexp.MustCompile(`^(index\.json|[a-z0-9_\-]+(_i)?\.webp)$`)

func outfitArtName(n string) bool { return reOutfitArt.MatchString(n) }

// handle serves /api/outfitart?n=index.json or ?n=<id>_i.webp.
func (o *outfitArt) handle(w http.ResponseWriter, r *http.Request) {
	n := r.URL.Query().Get("n")
	if !outfitArtName(n) {
		http.Error(w, "bad name", 400)
		return
	}
	b, err := os.ReadFile(filepath.Join(o.dir, "outfit-art", n))
	src := "outfit-art"
	if err != nil && o.game != nil {
		src = "game"
		if n == "index.json" {
			if z, ok := o.game.read("item/outfits.json.gz"); ok {
				b, err = withLayers(gunzipBytes(z)), nil
			}
		} else if id, ok := strings.CutSuffix(n, "_i.webp"); ok {
			if c, ok := o.game.cache.read("tex/oart." + id + ".webp"); ok {
				b, err = c, nil
			}
		}
	}
	if err != nil || b == nil {
		http.NotFound(w, r) // an icon not drawn yet: the page draws it
		return
	}
	if n == "index.json" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Content-Type", imageType(b))
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.Header().Set("X-Source", src)
	_, _ = w.Write(b)
}

// withLayers adds "layers" ({id: true}) to an index built from the game: Outfits takes a piece as having a 3D model when
// its id is there (in 2.x the key carried the old picture layers' depth range; only its presence is read now). Every
// piece the game index lists has a model, as do the parts suits wear with them. Added here so caches built before it
// work as they are.
func withLayers(b []byte) []byte {
	var j map[string]any
	if json.Unmarshal(b, &j) != nil {
		return b
	}
	if _, ok := j["layers"]; ok {
		return b
	}
	L := map[string]any{}
	items, _ := j["items"].(map[string]any)
	for _, v := range items {
		if m, ok := v.(map[string]any); ok {
			if id, _ := m["id"].(string); id != "" {
				L[id] = true
			}
		}
	}
	with, _ := j["with"].(map[string]any)
	for id, v := range with {
		L[id] = true
		if a, ok := v.([]any); ok {
			for _, x := range a {
				if s, _ := x.(string); s != "" {
					L[s] = true
				}
			}
		}
	}
	j["layers"] = L
	if o, err := json.Marshal(j); err == nil {
		return o
	}
	return b
}

package main

// Outfit pictures rendered from the game files (m3d-proto mass render): a
// menu snapshot (<id>_i.webp, 256 px) for every piece, plus index.json (item
// GUID = Wiki uuid -> render id, slot, family, which pieces have a 3D model).
//
// Only those are built in. Outfits is 3D-only since 2026-12-03 (KinaImma), so
// the 2D pictures still in the folder (<id>.webp worn renders and the
// <id>_c / <id>_d stacked layers, ~118 MB) are left out of the exe.
//
// KinaImma's decision (2026-11-25): these are built into the exe so the app
// can be shared with a couple of friends as one file. The app is personal and
// never published. A newer pack in an "outfit-art" folder next to the exe
// takes precedence (after a patch, without rebuilding).

import (
	"embed"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
)

//go:embed outfitart/index.json outfitart/*_i.webp
var outfitArtEmbed embed.FS

type outfitArt struct{ dir string }

var reOutfitArt = regexp.MustCompile(`^(index\.json|[a-z0-9_\-]+(_i)?\.webp)$`)

func outfitArtName(n string) bool { return reOutfitArt.MatchString(n) }

// handle serves /api/outfitart?n=index.json or ?n=<id>.webp / <id>_i.webp.
func (o *outfitArt) handle(w http.ResponseWriter, r *http.Request) {
	n := r.URL.Query().Get("n")
	if !outfitArtName(n) {
		http.Error(w, "bad name", 400)
		return
	}
	b, err := os.ReadFile(filepath.Join(o.dir, "outfit-art", n))
	src := "outfit-art"
	if err != nil {
		b, err = fs.ReadFile(outfitArtEmbed, "outfitart/"+n)
		src = "built-in"
	}
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if n == "index.json" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
	} else {
		w.Header().Set("Content-Type", imageType(b)) // AVIF or WebP by content (m3d.go)
		w.Header().Set("Cache-Control", "max-age=86400")
	}
	w.Header().Set("X-Source", src)
	_, _ = w.Write(b)
}

package main

// Editions (Ether Link 3.0.0). The same source builds two apps:
//
//	""          Ether Link: everything
//	"interlink" Interlink Portable: only Interlink (telemetry deck + Fleet), for org members who don't want the full
//	            app. Built with -ldflags "-X main.edition=interlink" (build-3.ps1 asks). Its own settings file, local
//	            port, browser profile and game cache (%LOCALAPPDATA%\SCEtherLink-Interlink), so both apps can run side
//	            by side. The cache holds only what Interlink draws: the ship list and each ship's document and meshes
//	            (no textures, interiors, pictures or game data sets). It's built from the game folder or imported from a
//	            cache zip (Ether Link → Systems → Export for Interlink Portable, or a full export, trimmed on import).

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
)

var edition string // set by the linker

func interlinkOnly() bool { return edition == "interlink" }

var (
	appID            = "ether-link-1"
	preferredPort    = 47321
	settingsFileName = "ether-link-settings.json"
	appDataName      = "SCEtherLink"
)

func init() {
	if interlinkOnly() {
		appID, preferredPort = "interlink-portable-1", 47331
		settingsFileName = "interlink-portable-settings.json"
		appDataName = "SCEtherLink-Interlink"
	}
}

func editionName() string {
	if interlinkOnly() {
		return "interlink"
	}
	return "full"
}

// Interlink Portable builds its cache from the game folder only once the player has said so (its first start asks:
// build from the game folder, or import a cache file). The answer is a marker file in the cache folder.
const interlinkBuildMarker = "build-from-game"

func interlinkMayBuild(cacheRoot string) bool {
	if !interlinkOnly() {
		return true
	}
	_, err := os.Stat(filepath.Join(cacheRoot, interlinkBuildMarker))
	return err == nil
}

func interlinkAllowBuild(cacheRoot string) error {
	if err := os.MkdirAll(cacheRoot, 0o755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(cacheRoot, interlinkBuildMarker), []byte("yes\n"), 0o644)
}

// slimMesh: a mesh as Interlink Portable keeps it: the same EM3D/EM3C layout with the texture coordinates and vertex
// colours zeroed (holograms draw from positions and normals only), gzipped at the default level (the builder uses the fastest). About half the size
// (measured on 160 LIVE 4.10.2 ship meshes: 576 → 282 MB). Anything else comes back unchanged.
func slimMesh(b []byte) []byte { return slimMeshLOD(b, nil, nil) }

// slimMeshLOD: slimMesh, and with the mesh's draw groups (lodPlan) also clustered to a hologram's detail (holo_lod.go).
func slimMeshLOD(b []byte, groups, runs [][2]int) []byte {
	raw := b
	if len(b) > 2 && b[0] == 0x1f && b[1] == 0x8b {
		zr, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return b
		}
		if raw, err = io.ReadAll(zr); err != nil {
			return b
		}
	} else {
		raw = append([]byte(nil), b...)
	}
	if len(raw) < 36 || (string(raw[:4]) != "EM3D" && string(raw[:4]) != "EM3C") {
		return b
	}
	nv := int(binary.LittleEndian.Uint32(raw[4:]))
	from, to := 36+nv*6, 36+nv*10 // the half-float UVs
	if string(raw[:4]) == "EM3C" {
		to += nv * 4 // and the RGBA8 colours
	}
	if nv <= 0 || to > len(raw) {
		return b
	}
	clear(raw[from:to])
	if groups != nil {
		lodMesh(raw, groups, runs, holoLODCells)
	}
	var buf bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&buf, gzip.DefaultCompression) // level 9 gains ~2 % for twice the time
	_, _ = zw.Write(raw)
	if zw.Close() != nil || buf.Len() >= len(b) {
		return b
	}
	return buf.Bytes()
}

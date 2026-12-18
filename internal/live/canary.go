package live

import (
	"fmt"
	"math"
	"strings"

	"sccompanion/internal/tex"
)

/* Format checks on opening a game build (safety net, 2026-12-06): a patch (5.0) that changes a data format must fail
   loudly, so the app keeps serving the last good cache instead of building half-wrong data. Checked up front:
   - DataCore: the version this app reads, the structures every builder depends on, a plausible record count;
   - one known ship built end to end: geometry file (IVO chunks), mesh streams, node fit, a sane size;
   - one of its textures decoded.
   Any failure is an error naming what changed; the caller falls back. */

// DataCoreVersions: the Game2.dcb versions this app reads (4.10 LIVE and 5.0 PTU: 8).
var DataCoreVersions = map[uint32]bool{8: true}

var needStructs = []string{"EntityClassDefinition", "SGeometryResourceParams", "VehicleComponentParams", "SItemPortContainerComponentParams",
	"SEntityComponentDefaultLoadoutParams", "SAttachableComponentParams", "TintPaletteTree"}

// canaryShips: well-known ships, the first one present is built (a patch may retire one; not all can go)
var canaryShips = []string{"AEGS_Gladius", "ANVL_Arrow", "RSI_Aurora_MR", "DRAK_Cutlass_Black", "MISC_Freelancer", "ORIG_300i"}

// Canary runs the format checks. Not under s.mu (the caller opened the source and nothing else uses it yet).
func (s *Source) Canary() (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("reading it failed: %v", r)
		}
	}()
	if !DataCoreVersions[s.DB.Version] {
		return fmt.Errorf("Game2.dcb is version %d (this app reads %s)", s.DB.Version, verList())
	}
	have := map[string]bool{}
	for _, n := range s.DB.SName {
		have[n] = true
	}
	var miss []string
	for _, n := range needStructs {
		if !have[n] {
			miss = append(miss, n)
		}
	}
	if len(miss) > 0 {
		return fmt.Errorf("Game2.dcb has no %s", strings.Join(miss, ", "))
	}
	ents := 0
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] == "EntityClassDefinition" {
			ents++
		}
	}
	if ents < 1000 {
		return fmt.Errorf("Game2.dcb lists only %d entities", ents)
	}
	id := ""
	for _, c := range canaryShips {
		if s.Info(c) != nil && str(s.Info(c)["geo"]) != "" {
			id = c
			break
		}
	}
	if id == "" {
		return fmt.Errorf("none of %s found with a model", strings.Join(canaryShips, ", "))
	}
	it := s.conv(id)
	if it == nil {
		return fmt.Errorf("the %s model can't be read (%s)", id, str(s.Info(id)["geo"]))
	}
	st := s.static[id]
	if st == nil || len(st.Pos) < 1000 || len(st.Idx) < 3000 {
		return fmt.Errorf("the %s model came out empty", id)
	}
	for a := 0; a < 3; a++ {
		d := float64(st.BMax[a] - st.BMin[a])
		if math.IsNaN(d) || d < 1 || d > 400 {
			return fmt.Errorf("the %s model came out %.1f m across", id, d)
		}
	}
	// one texture: the first diffuse map its materials name that the archive has
	mats, _ := it["materials"].([]map[string]any)
	tried := 0
	for _, mt := range mats {
		txs, _ := mt["textures"].(map[string]any)
		for _, slot := range []string{"TexSlot1", "TexSlot2", "TexSlot3"} {
			png := str(m(txs[slot])["png"])
			src, ok := s.L.Names[png]
			if png == "" || !ok {
				continue
			}
			tried++
			if img, _, err := tex.Load(s.A, "Data/"+src+".dds", false, 64); err != nil || img == nil || img.Rect.Dx() == 0 {
				return fmt.Errorf("the %s textures can't be decoded (%s: %v)", id, src, err)
			}
			return nil
		}
		if tried > 0 {
			break
		}
	}
	return nil
}

func verList() string {
	var v []string
	for k := range DataCoreVersions {
		v = append(v, fmt.Sprint(k))
	}
	return strings.Join(v, ", ")
}

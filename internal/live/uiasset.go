package live

// Game UI art (faction logos, reputation rank icons) read straight from Data.p4k for the Factions page (Ether Link 3;
// before, ui_assets.py extracted them and the exe carried the result as ui-assets.zip).

import (
	"bytes"
	"fmt"
	"image/png"
	"strings"

	"sccompanion/internal/tex"
)

// UIAsset: rel is the app's asset path (lower case, as /api/asset: "ui/.../x.png" or "ui/.../x.svg"). An .svg is
// served as stored; a .png is the game's .dds texture decoded (at most 256 px, alpha kept).
func (s *Source) UIAsset(rel string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rel = strings.TrimPrefix(strings.ToLower(rel), "/")
	if strings.Contains(rel, "..") {
		return nil, fmt.Errorf("bad path")
	}
	switch {
	case strings.HasSuffix(rel, ".svg"):
		if b := s.read(rel); b != nil {
			return b, nil
		}
		return nil, fmt.Errorf("not in the game files: %s", rel)
	case strings.HasSuffix(rel, ".png"):
		stem := strings.TrimSuffix(rel, ".png")
		img, _, err := tex.Load(s.A, "Data/"+stem+".dds", false, 256)
		if err != nil {
			return nil, err
		}
		var buf bytes.Buffer
		if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&buf, img); err != nil {
			return nil, err
		}
		return buf.Bytes(), nil
	}
	return nil, fmt.Errorf("unsupported asset %s", rel)
}

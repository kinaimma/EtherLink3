package main

import "testing"

// draw frames ("<piece>@draw-aim.3") are outfit documents too (12-24: the dot in the pose made every one 404)
func TestOutfitDocNames(t *testing.T) {
	for n, want := range map[string]bool{
		"item/cds_armor_heavy_core_01_iae2022_01@draw-aim.3.json.gz": true,
		"item/m_body@draw-shoulder~klwe_rifle_energy_01.2.json.gz":   true,
		"item/cds_armor_heavy_core_01_iae2022_01@aim.json.gz":        true,
		"item/qrt_mantis_undersuit_01_04_01.json.gz":                 true,
		"item/ship.AEGS_Gladius.json.gz":                             false,
		"item/a/b@aim.json.gz":                                       false,
		"item/x@draw-aim/../y.json.gz":                               false,
		"item/fps.klwe_rifle_energy_01_black01.json.gz":              false,
	} {
		if _, ok := outfitDoc(n); ok != want {
			t.Errorf("%s: %v, want %v", n, ok, want)
		}
	}
	outfitMu.Lock()
	oldSet, oldIdx := outfitSet, outfitIdx
	outfitMu.Unlock()
	defer func() { outfitMu.Lock(); outfitSet, outfitIdx = oldSet, oldIdx; outfitMu.Unlock() }()
	setOutfits([]byte(`{"items":{"a":{"id":"cds_armor_heavy_core_01_iae2022_01"}},"with":{}}`), nil)
	g := &gameFiles{}
	if !g.isOutfit("cds_armor_heavy_core_01_iae2022_01@draw-aim.3") {
		t.Fatal("a draw frame of a known piece should be an outfit document")
	}
	if g.isOutfit("cds_armor_heavy_core_01_iae2022_01@draw-bogus.3") {
		t.Fatal("an unknown pose isn't")
	}
}

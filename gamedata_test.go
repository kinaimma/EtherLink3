package main

import (
	"os"
	"testing"
)

func TestAssetPath(t *testing.T) {
	for in, want := range map[string]string{
		"UI/SharedAssets/ManufacturerLogos/rep_ui_icon_NPC_ruto.tif":                          "ui/sharedassets/manufacturerlogos/rep_ui_icon_npc_ruto.png",
		"UI/Textures/Vector/MobiGlas/App_ReputationManager/icon_reputation_generic_Rank2.svg": "ui/textures/vector/mobiglas/app_reputationmanager/icon_reputation_generic_rank2.svg",
		"Data\\UI\\x.dds":   "ui/x.png",
		"../etc/passwd.png": "",
		"ui/x.exe":          "",
	} {
		got, ok := assetPath(in)
		if (want == "") == ok || got != want && want != "" {
			t.Errorf("%q: got %q %v, want %q", in, got, ok, want)
		}
	}
}

func TestOutfitArtName(t *testing.T) {
	for _, n := range []string{"index.json", "cds_armor_heavy_core_01_01_01.webp", "kap_combat_light_helmet_02_01_01_i.webp", "m_cds_combat_superheavy_backpack_01_01_01.webp"} {
		if !outfitArtName(n) {
			t.Errorf("%q should be allowed", n)
		}
	}
	for _, n := range []string{"../main.go", "a/b.webp", "x.png", "", "INDEX.json", "x.webp/../y"} {
		if outfitArtName(n) {
			t.Errorf("%q should be refused", n)
		}
	}
}

func TestM3DName(t *testing.T) {
	for _, n := range []string{"means.json.gz", "item/clda_utility_heavy_suit_04_01_01_ASD.json.gz", "mesh/m_cds_heavy_armor_01_core.m3d.gz", "tex/objects__characters__x_ddna.webp"} {
		if !m3dName(n) {
			t.Errorf("%q should be allowed", n)
		}
	}
	for _, n := range []string{"../main.go", "item/../../x.json.gz", "tex/a/b.webp", "mesh/x.bin", "items.json"} {
		if m3dName(n) {
			t.Errorf("%q should be refused", n)
		}
	}
}

func TestGPUArgs(t *testing.T) {
	d := t.TempDir()
	p := d + "/s.json"
	for in, want := range map[string]int{`{"app":{"gpu":"off"}}`: 1, `{"app":{"gpu":"low"}}`: 0, `{}`: 0, `not json`: 0} {
		_ = os.WriteFile(p, []byte(in), 0o644)
		if got := len(gpuArgs(p)); got != want {
			t.Errorf("%s: got %d flags, want %d", in, got, want)
		}
	}
}

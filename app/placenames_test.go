package main

import "testing"

func TestStationNames(t *testing.T) {
	placeNames.Lock()
	og, ok, orr := placeNames.g, placeNames.key, placeNames.rr
	placeNames.g = nil
	placeNames.Unlock()
	defer func() {
		placeNames.Lock()
		placeNames.g, placeNames.key, placeNames.rr = og, ok, orr
		placeNames.Unlock()
	}()
	// no game: the codes stay
	if _, b, _, _ := placeFromName("RR_P2_L4"); b != "Pyro station P2-L4" {
		t.Fatalf("no names yet: %q", b)
	}
	placeNames.Lock()
	placeNames.key, placeNames.rr = "test", map[string]string{"rr_p2_l4": "Checkmate", "rr_cru_l1": "CRU-L1 Ambitious Dream Station"}
	placeNames.Unlock()
	if n := lookupStation("RR_P2_L4_Hangar_03"); n != "Checkmate" {
		t.Fatalf("zone inside the station: %q", n)
	}
	if n := lookupStation("RR_CRU_L1"); n != "CRU-L1 Ambitious Dream Station" {
		t.Fatalf("Stanton: %q", n)
	}
	if n := lookupStation("RR_P9_L9"); n != "" {
		t.Fatalf("unknown: %q", n)
	}
}

// KinaImma 12-26: Interlink showed "NYX › ASTEROIDCLUSTERBASE_NYX_SOCIAL_KEE…" at People's Service Station Theta
func TestFillPlaceNames(t *testing.T) {
	placeNames.Lock()
	og, ok, osm := placeNames.g, placeNames.key, placeNames.sm
	placeNames.g, placeNames.key = nil, "test"
	placeNames.sm = map[string]string{"asteroidclusterbase_nyx_social_keeger_003": "People's Service Station Theta", "stanton2b": "Daymar"}
	placeNames.Unlock()
	defer func() {
		placeNames.Lock()
		placeNames.g, placeNames.key, placeNames.sm = og, ok, osm
		placeNames.Unlock()
	}()
	hier := []any{
		map[string]any{"id": "Nyx", "display_name": "Nyx"},
		map[string]any{"id": "AsteroidClusterBase_Nyx_Social_Keeger_003", "display_name": "AsteroidClusterBase_Nyx_Social_Keeger_003"},
		map[string]any{"id": "Stanton2b"},
		map[string]any{"id": "Some_Unknown_Place", "display_name": "Some_Unknown_Place"},
		map[string]any{"id": "Stanton2b", "display_name": "Daymar (translated)"},
	}
	loc := map[string]any{"hierarchy": hier}
	frame := map[string]any{"actor": map[string]any{"state": map[string]any{"location": loc}}}
	fillPlaceNames(frame)
	got := loc["hierarchy"].([]any)
	want := []string{"Nyx", "People's Service Station Theta", "Daymar", "Daymar (translated)"} // the unknown record name is left out
	if len(got) != len(want) {
		t.Fatalf("%d levels, want %d: %v", len(got), len(want), got)
	}
	for i, w := range want {
		if g := got[i].(map[string]any)["display_name"]; g != w {
			t.Fatalf("level %d: %q, want %q", i, g, w)
		}
	}
	fillPlaceNames(map[string]any{}) // no actor: nothing to do, no panic
	// Game.log's name for the same station (12-26: Fleet showed Nyx open space there)
	if sy, b, bt, ok := placeFromName("AsteroidClusterBase_Nyx_Social_Keeger_003"); !ok || sy != "Nyx" || b != "People's Service Station Theta" || bt != "station" {
		t.Errorf("Game.log: %v %q %q %q", ok, sy, b, bt)
	}
	placeNames.Lock()
	placeNames.sm["asteroidcluster_miningbase_stanton1_medium_01"] = "Mining Base #IGB-FXW"
	placeNames.sm["jumppoint_stanton_pyro_securitydock"] = "INS Jericho"
	placeNames.sm["nyx_kaboos_001"] = "QV Logistics Station"
	placeNames.Unlock()
	for name, want := range map[string]string{"AsteroidCluster_MiningBase_Stanton1_Medium_01": "Mining Base #IGB-FXW", // not "Hurston"
		"JumpPoint_Stanton_Pyro_SecurityDock": "INS Jericho", "Nyx_Kaboos_001": "QV Logistics Station", // not "Kaboos_001"
		"Stanton2b": "Daymar", "Stanton1_Lorville": "Lorville (Hurston)"} {
		if _, b, _, _ := placeFromName(name); b != want {
			t.Errorf("%s: %q, want %q", name, b, want)
		}
	}
}

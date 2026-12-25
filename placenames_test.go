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

package main

import "testing"

// KinaImma 12-25: out of the Pyro Gateway in Stanton and on to Cellin, Fleet kept "Jump point (Pyro)". 5.0 logs the
// gateway's area, then leaving it for Stanton's open space (same system), then nothing until the next landing area.
func TestGameLogLeaveGatewaySameSystem(t *testing.T) {
	var s glState
	s.apply(`<2026-12-26T02:54:41.957Z> [Notice] <Update Inventory Location> Player [x] is changing location. Landing [639835600] -> [1547955914]. Location [639835600] -> [1547955914]. Pending [0] [Team_CoreGameplayFeatures][Inventory]`)
	if s.System != "Stanton" || s.Body != "Jump point (Pyro)" {
		t.Fatalf("at the gateway: %q / %q", s.System, s.Body)
	}
	s.apply(`<2026-12-26T02:55:22.548Z> [Notice] <Update Inventory Location> Player [x] is changing location. Landing [1547955914] -> [0]. Location [1547955914] -> [1902223495]. Pending [0] [Team_CoreGameplayFeatures][Inventory]`)
	if s.System != "Stanton" || s.Body != "" || s.BodyType != "space" {
		t.Errorf("after leaving the gateway: %q / %q / %q, want Stanton space", s.System, s.Body, s.BodyType)
	}
}

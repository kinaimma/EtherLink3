package main

import (
	"testing"
	"time"
)

// 5.0 writes no RR_JP_ names when you fly past a gateway, only location ids.
// Lines shaped like KinaImma's Pyro → Nyx jump of 2026-12-24 (radio stayed clear, system stayed Pyro).
func TestJumpTunnel50(t *testing.T) {
	ln := func(ts, rest string) string { return "<2026-12-24T" + ts + "Z> [Notice] " + rest + "\n" }
	move := func(ts, land, loc string) string {
		return ln(ts, "<Update Inventory Location> Player [x] is changing location. Landing "+land+". Location "+loc+". Pending [0] [Team_CoreGameplayFeatures][Inventory]")
	}
	note := func(ts, n string) string {
		return ln(ts, `<SHUDEvent_OnNotification> Added notification "`+n+`: " [1] to queue.`)
	}
	other := func(ts string) string {
		return ln(ts, "<ATC_Reset_VehiclesBeingStoredCleared> ATC 'x' clearing 0 entries")
	}
	run := func(lines ...string) *glState {
		st := &glState{}
		for _, l := range lines {
			if m := reStamp.FindStringSubmatch(l); m != nil && st.lastAt > 0 {
				if tm, _ := time.Parse(time.RFC3339Nano, m[1]); tm.UnixMilli()-st.lastAt > tunnelSilence {
					st.checkSilence(st.lastAt + tunnelSilence) // the app's once-a-second check
				}
			}
			st.apply(l)
		}
		return st
	}
	departure := []string{
		note("21:15:10.949", "Entered Ungoverned Jurisdiction"),
		move("21:15:15.774", "[810966700] -> [0]", "[810966700] -> [3336767377]"),
		move("21:15:20.069", "[810966700] -> [0]", "[3336767377] -> [3184339241]"),
		move("21:19:10.035", "[810966700] -> [0]", "[3184339241] -> [125532322]"),
		note("21:19:10.146", "Entered UEE Jurisdiction"),
		note("21:19:11.350", "Entered Monitored Space"),
		move("21:19:16.124", "[810966700] -> [3503445867]", "[125532322] -> [3503445867]"),
		other("21:19:59.501"),
	}
	st := run(departure...)
	if st.System != "Pyro" || st.JumpArmedAt == 0 || st.JumpTo != "Nyx" || st.Tunnel {
		t.Fatalf("at the Nyx gateway: system=%s armed=%d to=%s tunnel=%v", st.System, st.JumpArmedAt, st.JumpTo, st.Tunnel)
	}
	// the tunnel is silent apart from a social cache refresh
	st = run(append(departure, ln("21:21:12.802", "<Update group cache> Start [Team_GameServices][Social]"))...)
	if !st.Tunnel || st.System != "Nyx" {
		t.Fatalf("expected the tunnel to Nyx, got tunnel=%v system=%s", st.Tunnel, st.System)
	}
	// arrival at the Pyro Gateway in Nyx: out of the tunnel, still Nyx, and that gateway doesn't arm a jump back
	st = run(append(departure, ln("21:21:12.802", "<Update group cache> Start [Team_GameServices][Social]"),
		note("21:21:55.532", "Entered UEE Jurisdiction"), note("21:21:56.031", "Entered Ungoverned Jurisdiction"),
		move("21:21:59.596", "[3503445867] -> [0]", "[3503445867] -> [48919369]"),
		move("21:22:00.696", "[3503445867] -> [3978634644]", "[48919369] -> [3978634644]"),
		other("21:22:24.558"), other("21:23:06.000"))...)
	if st.Tunnel || st.System != "Nyx" || st.JumpArmedAt != 0 {
		t.Fatalf("expected arrival in Nyx, unarmed; got tunnel=%v system=%s armed=%d", st.Tunnel, st.System, st.JumpArmedAt)
	}
	// docking at the gateway instead: the armistice zone holds the guess off
	st = run(append(departure[:7], note("21:19:40.000", "Entering Armistice Zone - Combat Prohibited"), other("21:21:12.802"))...)
	if st.Tunnel {
		t.Fatal("docking at the gateway was taken for a jump")
	}
	// a quantum target picked at the gateway: going somewhere else
	st = run(append(departure[:7], ln("21:19:30.000", "<Player Selected Quantum Target - Local> | Player has selected point 989344817397 as their destination, routing locally"),
		other("21:19:59.501"), other("21:21:12.802"))...)
	if st.Tunnel {
		t.Fatal("quantum travel from the gateway was taken for a jump")
	}
	// open space ids put you in the right system even without a jump seen (Nyx's is ungoverned too)
	st = run(note("21:00:00.000", "Entered Ungoverned Jurisdiction"), move("21:00:01.000", "[3978634644] -> [0]", "[3978634644] -> [2627827560]"))
	if st.System != "Nyx" {
		t.Fatalf("Nyx open space read as %s", st.System)
	}
}

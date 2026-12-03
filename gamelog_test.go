package main

import (
	"bufio"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// SCC_REPLAY=path/to/Game.log go test -run TestReplay -v
func TestReplay(t *testing.T) {
	path := os.Getenv("SCC_REPLAY")
	if path == "" {
		t.Skip("set SCC_REPLAY")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var st glState
	last := ""
	r := bufio.NewReaderSize(f, 1<<20)
	start := time.Now()
	n := 0
	show := func() {
		key := fmt.Sprintf("%-7s %-26s %-9s %-11s arm=%-5v tun=%v", st.System, st.Body, st.BodyType, st.Area, st.Armistice, st.Tunnel)
		if key != last {
			ts := time.UnixMilli(st.LastEventAt).UTC().Format("01-02 15:04:05")
			ev := ""
			if len(st.Events) > 0 {
				ev = st.Events[len(st.Events)-1].Text
			}
			fmt.Printf("%s  %s  | %s\n", ts, key, strings.TrimSpace(ev))
			last = key
		}
	}
	for {
		line, err := r.ReadString('\n')
		if line != "" {
			n++
			// the app re-checks for a silent log every second while running
			if m := reStamp.FindStringSubmatch(line); m != nil && st.lastAt > 0 {
				if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil && t.UnixMilli()-st.lastAt > tunnelSilence {
					st.checkSilence(st.lastAt + tunnelSilence)
					show()
				}
			}
			st.apply(line)
			show()
		}
		if err != nil {
			break
		}
	}
	fmt.Printf("lines=%d parsed in %v\n", n, time.Since(start))
}

func TestPlaceNames(t *testing.T) {
	cases := map[string]string{
		"Stanton1_Lorville":               "Stanton|Lorville (Hurston)|city",
		"Stanton4_NewBabbage":             "Stanton|New Babbage (microTech)|city",
		"Outpost_PAF_Stanton1b_Ruptura_3": "Stanton|Aberdeen|moon",
		"OOC_Stanton_1b_Aberdeen":         "Stanton|Aberdeen|moon",
		"OOC_Stanton_1_Hurston":           "Stanton|Hurston|planet",
		"RR_HUR_LEO":                      "Stanton|Everus Harbor (Hurston)|station",
		"RR_HUR_L2":                       "Stanton|HUR-L2 rest stop|lagrange",
		"RR_JP_StantonPyro":               "Stanton|Jump point (Pyro)|jumppoint",
		"RR_P3_L1":                        "Pyro|Pyro station P3-L1|station",
		"Nyx_Levski":                      "Nyx|Levski|city",
		"Nyx_Kaboos":                      "Nyx|Kaboos|station",
		"pyro5e":                          "Pyro|Pyro Ve|moon",
		"pyro1":                           "Pyro|Pyro I|planet",
		"levski_all":                      "Nyx|Levski|city",
	}
	for in, want := range cases {
		s, b, bt, _ := placeFromName(in)
		if got := s + "|" + b + "|" + bt; got != want {
			t.Errorf("%s: got %s want %s", in, got, want)
		}
	}
}

// Jump tunnels aren't logged; the app infers them from the log going quiet
// after you leave a jump-point station. Lines below are trimmed from real logs.
func TestJumpTunnelInference(t *testing.T) {
	ln := func(ts, rest string) string { return "<2026-11-24T" + ts + "Z> [Notice] " + rest + "\n" }
	loc := func(ts, l string) string {
		return ln(ts, "<RequestLocationInventory> Player[x] requested inventory for Location["+l+"] [Team_CoreGameplayFeatures][Inventory]")
	}
	note := func(ts, n string) string {
		return ln(ts, `<SHUDEvent_OnNotification> Added notification "`+n+`: " [1] to queue.`)
	}
	other := func(ts string) string { return ln(ts, "<Local Route Guard - Server Rerouted> FinalStop=0") }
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
		loc("00:46:41.461", "RR_JP_StantonPyro"),
		note("00:47:51.000", "Entering Armistice Zone - Combat Prohibited"),
		note("00:48:01.000", "Leaving Armistice Zone - Caution Advised"),
		other("00:50:01.967"),
	}
	// silence, then a quiet line inside the tunnel: still tunnelling, now in Pyro
	st := run(append(departure, other("00:51:12.000"))...)
	if !st.Tunnel || st.System != "Pyro" {
		t.Fatalf("expected tunnel to Pyro, got tunnel=%v system=%s", st.Tunnel, st.System)
	}
	// arrival: the game moves you into the new area
	st = run(append(departure, other("00:51:12.000"), ln("00:52:01.850", "<Update Inventory Location> Player [x] is changing location. Landing [1547955914] -> [0]. Location [1547955914] -> [3273347588]. Pending [0]"),
		note("00:52:02.387", "Entered UEE Jurisdiction"), loc("00:52:03.585", "RR_JP_PyroStanton"))...)
	if st.Tunnel || st.System != "Pyro" || st.JumpArmedAt != 0 {
		t.Fatalf("expected arrival in Pyro, unarmed; got tunnel=%v system=%s armed=%d", st.Tunnel, st.System, st.JumpArmedAt)
	}
	// leaving toward a quantum target instead: no tunnel
	st = run(loc("00:46:41.461", "RR_JP_StantonPyro"),
		ln("00:47:00.000", "<Player Selected Quantum Target - Local> | Player has selected point OOC_Stanton_1_Hurston as their destination, routing locally"),
		note("00:48:01.000", "Leaving Armistice Zone - Caution Advised"), other("00:50:01.967"), other("00:51:12.000"))
	if st.Tunnel {
		t.Fatal("quantum travel elsewhere was taken for a jump")
	}
	// flying off into open space: the game logs the area change first
	st = run(loc("00:46:41.461", "RR_JP_PyroStanton"),
		note("00:48:01.000", "Leaving Armistice Zone - Caution Advised"),
		ln("00:48:01.100", "<Update Inventory Location> Player [x] is changing location. Landing [639835600] -> [0]. Location [639835600] -> [3184339241]. Pending [0]"),
		other("00:50:01.967"), other("00:51:12.000"))
	if st.Tunnel {
		t.Fatal("flying off into open space was taken for a jump")
	}
	// hyphenated jump-point quantum targets are recognised
	if s, b, bt, _ := placeFromName("LOC_rs_ext_stan-pyro_jp1"); s+"|"+b+"|"+bt != "Stanton|Jump point (Pyro)|jumppoint" {
		t.Fatalf("rs_ext name: %s|%s|%s", s, b, bt)
	}
	if s, b, _, _ := placeFromName("RR_JP_StantonMagnus"); s+"|"+b != "Stanton|Jump point (Nyx)" {
		t.Fatalf("alias: %s|%s", s, b)
	}
}

func TestJoinPU(t *testing.T) {
	var s glState
	s.apply(`<2026-11-26T05:15:08.292Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[kinaimma] - Time[203822569] [Team_GameServices][Login]`)
	s.apply(`<2026-11-26T05:16:00.000Z> [Notice] <Join PU> address[35.190.42.17] port[64310] shard[pub_euw1b_9372005_042] locationId[-281470681677823] [Team_GameServices][GIM][Matchmaking]`)
	if s.Handle != "kinaimma" || s.Server != "35.190.42.17:64310" || s.Shard != "pub_euw1b_9372005_042" || s.JoinedAt == 0 {
		t.Fatalf("got %+v", s)
	}
}

func TestHaulingCargo(t *testing.T) {
	var s glState
	s.apply(`<2026-02-01T18:20:30.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Alliance Aid: Medical Cargo Haul - Medium Scale: " [29] to queue. New queue size: 30, MissionId: [7a57cc3b-8e73-4dd2-a8d3-a3e939b0ee0f], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`)
	s.apply(`<2026-02-01T18:20:37.084Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Deliver 0/296 SCU of Molina Mold Treatment to Baijini Point: " [30] to queue. New queue size: 31, MissionId: [7a57cc3b-8e73-4dd2-a8d3-a3e939b0ee0f], ObjectiveId: [dropoff_360773aa-38b3-4e34-9e9e-fa6c242d3a29_0_0] [Team_CoreGameplayFeatures][Missions][Comms]`)
	s.apply(`<2026-02-01T18:40:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Objective Updated: Deliver 96/296 SCU of Molina Mold Treatment to Baijini Point: " [31] to queue. New queue size: 31, MissionId: [7a57cc3b-8e73-4dd2-a8d3-a3e939b0ee0f], ObjectiveId: [dropoff_360773aa-38b3-4e34-9e9e-fa6c242d3a29_0_0] [Team_CoreGameplayFeatures][Missions][Comms]`)
	if len(s.Contracts) != 1 || len(s.Contracts[0].Cargo) != 1 {
		t.Fatalf("got %+v", s.Contracts)
	}
	g := s.Contracts[0].Cargo[0]
	if g.Commodity != "Molina Mold Treatment" || g.Dest != "Baijini Point" || g.SCU != 296 || g.Done != 96 || s.Contracts[0].Title != "Alliance Aid: Medical Cargo Haul - Medium Scale" {
		t.Fatalf("got %+v / %q", g, s.Contracts[0].Title)
	}
}

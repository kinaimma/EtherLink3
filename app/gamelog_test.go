package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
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

// 2.4.0 bug (KinaImma, 2026-12-03): the station stuck after flying off to a moon or stopping in space.
func TestLeaveStationAndMoon(t *testing.T) {
	var st glState
	for _, l := range []string{
		`<2026-12-04T02:14:47.909Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entered Hurston Dynamics Jurisdiction: " [2] to queue.`,
		`<2026-12-04T02:14:48.213Z> [Notice] <RequestLocationInventory> Player[x] requested inventory for Location[RR_HUR_LEO] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-04T02:22:51.882Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [4] to queue.`,
		`<2026-12-04T02:23:03.955Z> [Notice] <SHUDEvent_OnNotification> Added notification "Leaving Armistice Zone - Caution Advised: " [5] to queue.`,
		`<2026-12-04T02:24:33.540Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [8] to queue.`,
	} {
		st.apply(l)
	}
	if st.Body != "Everus Harbor (Hurston)" {
		t.Fatalf("back in the hangar: want Everus, got %q", st.Body)
	}
	st.apply(`<2026-12-04T02:25:38.596Z> [Notice] <SHUDEvent_OnNotification> Added notification "Leaving Armistice Zone - Caution Advised: " [9] to queue.`)
	if st.Body != "Everus Harbor (Hurston)" {
		t.Fatalf("still in the hangar until Landing changes: got %q", st.Body)
	}
	st.apply(`<2026-12-04T02:25:39.080Z> [Notice] <Update Inventory Location> Player [x] is changing location. Landing [308639451] -> [0]. Location [308639451] -> [1902223495]. Pending [0] [Team_CoreGameplayFeatures][Inventory]`)
	if st.Body != "Hurston" || st.BodyType != "planet" {
		t.Fatalf("flew off: want Hurston planet, got %q %q", st.Body, st.BodyType)
	}
	st.apply(`<2026-12-04T02:33:42.174Z>   planet cells:    0 [16384] meshes:    0 [ 2048] name: OOC_Stanton_1b_Aberdeen`)
	st.apply(`<2026-12-04T02:33:42.174Z>   planet cells:    0 [16384] meshes:    0 [ 2048] name: OOC_Stanton_1_Hurston`)
	if st.Body != "Aberdeen" || st.BodyType != "moon" {
		t.Fatalf("at Aberdeen: got %q %q", st.Body, st.BodyType)
	}
	st.apply(`<2026-12-04T02:43:42.174Z>   planet cells:    0 [    0] meshes:    0 [    0] name: OOC_Stanton_1b_Aberdeen`)
	if st.Body != "Hurston" {
		t.Fatalf("left Aberdeen: got %q", st.Body)
	}
}

// In 4.10 the hangar is outside the armistice zone: walking into it or sitting in your ship there
// must not move you off the station (2.4.1 bug: HUR-L4 became "Stanton" after using the M80).
func TestHangarKeepsStation(t *testing.T) {
	var st glState
	for _, l := range []string{
		`<2026-12-04T02:35:59.929Z> [Notice] <Update Inventory Location> Player [x] is changing location. Landing [308639451] -> [4243852663]. Location [3141311038] -> [4243852663]. Pending [0] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-04T02:35:59.930Z> [Notice] <RequestLocationInventory> Player[x] requested inventory for Location[RR_HUR_L4] [Team_CoreGameplayFeatures][Inventory]`,
		`<2026-12-04T02:35:59.942Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [10] to queue.`,
		`<2026-12-04T02:37:06.023Z> [Notice] <SHUDEvent_OnNotification> Added notification "Leaving Armistice Zone - Caution Advised: " [12] to queue.`,
		`<2026-12-04T02:37:18.413Z> [Notice] <Vehicle Control Flow> CVehicleMovementBase::ClearDriver: Local client node [1] releasing control token for 'ORIG_m80_968413398585' [968413398585] [Team_CGP4][Vehicle]`,
		`<2026-12-04T03:23:49.173Z> [Notice] <SHUDEvent_OnNotification> Added notification "Entering Armistice Zone - Combat Prohibited: " [18] to queue.`,
	} {
		st.apply(l)
	}
	if st.BodyType != "lagrange" && st.BodyType != "station" || !strings.Contains(st.Body, "L4") {
		t.Fatalf("after the hangar: want HUR-L4, got %q %q", st.Body, st.BodyType)
	}
}

// Abandoning a contract is only in the <EndMission> line; titles lose the game's <EM4> styling.
func TestAbandonContract(t *testing.T) {
	var st glState
	st.apply(`<2026-12-04T03:27:20.341Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Red Wind Easy Cargo Recovery <EM4>[100 Rep]</EM4>: " [20] to queue. New queue size: 1, MissionId: [3c10eaad-ee23-46c2-8a04-7fd74cfa7ccb], ObjectiveId: [] [Team_CoreGameplayFeatures][Missions][Comms]`)
	if len(st.Contracts) != 1 || st.Contracts[0].Title != "Red Wind Easy Cargo Recovery [100 Rep]" {
		t.Fatalf("accepted: %+v", st.Contracts)
	}
	st.apply(`<2026-12-04T03:27:40.775Z> [Notice] <EndMission> Ending mission for player. MissionId[3c10eaad-ee23-46c2-8a04-7fd74cfa7ccb] Player[x] PlayerId[1] CompletionType[Abandon] Reason[Player left] [Team_CoreGameplayFeatures][Missions]`)
	if st.Contracts[0].State != "Abandoned" {
		t.Fatalf("abandoned: got %q", st.Contracts[0].State)
	}
}

// (12-21 drill) a new game session's log, already longer than where the old one was read to, is read from its start
// with a fresh state: not from the old offset on top of the old session's state
func TestNewSessionLogLongerThanOffset(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Game.log")
	s1 := "<2026-12-21T05:00:00.000Z> Log started on 12/21/26 05:00:00\n" +
		"<2026-12-21T05:00:01.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[oldpilot] - Time[1] [Team_GameServices][Login]\n"
	if err := os.WriteFile(p, []byte(s1), 0o644); err != nil {
		t.Fatal(err)
	}
	g := newGameLog()
	g.override, g.path = p, p
	g.poll()
	if g.st.Handle != "oldpilot" {
		t.Fatalf("session 1: %q", g.st.Handle)
	}
	s2 := "<2026-12-21T06:00:00.000Z> Log started on 12/21/26 06:00:00\n" +
		"<2026-12-21T06:00:01.000Z> [Notice] <Legacy login response> [CIG-net] User Login Success - Handle[newpilot] - Time[2] [Team_GameServices][Login]\n" +
		strings.Repeat("<2026-12-21T06:00:01.500Z> [Notice] filler\n", 20)
	if err := os.WriteFile(p, []byte(s2), 0o644); err != nil {
		t.Fatal(err)
	}
	g.poll()
	if g.st.Handle != "newpilot" {
		t.Fatalf("new session read from the old offset: handle %q", g.st.Handle)
	}
	// and an ordinary append still just carries on
	f, _ := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
	f.WriteString("<2026-12-21T06:00:02.000Z> [Notice] <Join PU> address[1.2.3.4] port[1] shard[s] locationId[1] [Team_GameServices]\n")
	f.Close()
	g.poll()
	if g.st.Handle != "newpilot" || g.st.Server != "1.2.3.4:1" {
		t.Fatalf("append: %+v", g.st)
	}
}

func TestGameLogObjectives(t *testing.T) {
	s := &glState{}
	lines := []string{
		`<2026-02-01T17:06:30.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Contract Accepted:  Rush Order: Hauling: " [356] to queue. New queue size: 93, MissionId: [4aea8f05-43e3-4c5d-9adc-70fb3cb9414b] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-02-01T17:06:34.653Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Deliver 0/296 SCU of Molina Mold Treatment to ARC-L5 Yellow Core Station: " [357] to queue. New queue size: 94, MissionId: [4aea8f05-43e3-4c5d-9adc-70fb3cb9414b], ObjectiveId: [dropoff_360773aa-38b3-4e34-9e9e-fa6c242d3a29_0_0] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2026-02-01T17:20:34.653Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Deliver 96/296 SCU of Molina Mold Treatment to ARC-L5 Yellow Core Station: " [380] to queue. New queue size: 4, MissionId: [4aea8f05-43e3-4c5d-9adc-70fb3cb9414b], ObjectiveId: [dropoff_360773aa-38b3-4e34-9e9e-fa6c242d3a29_0_0] [Team_CoreGameplayFeatures][Missions][Comms]`,
		`<2025-12-18T02:10:23.230Z> [Notice] <SHUDEvent_OnNotification> Added notification "New Objective: Go to a Hurston Weapons Testing Site above Magda: " [22] to queue. New queue size: 3, MissionId: [8d34e76a-8daa-4126-915b-760770552ef6], ObjectiveId: [93be5fc9-f5be-7146-8e30-ee9a4c47d869] [Team_CoreGameplayFeatures][Missions][Comms]`,
	}
	for _, l := range lines {
		s.apply(l)
	}
	var haul, test *glContract
	for i := range s.Contracts {
		switch s.Contracts[i].ID {
		case "4aea8f05-43e3-4c5d-9adc-70fb3cb9414b":
			haul = &s.Contracts[i]
		case "8d34e76a-8daa-4126-915b-760770552ef6":
			test = &s.Contracts[i]
		}
	}
	if haul == nil || len(haul.Objs) != 1 || haul.Objs[0].Text != "Deliver 96/296 SCU of Molina Mold Treatment to ARC-L5 Yellow Core Station" || haul.Objs[0].ID == "" {
		t.Fatalf("hauling objectives: %+v", haul)
	}
	if test == nil || len(test.Objs) != 1 || test.Objs[0].Text != "Go to a Hurston Weapons Testing Site above Magda" {
		t.Fatalf("go-to objective: %+v", test)
	}
}

// (12-27) dying clears injuries: the game's item-recovery lines mark your death; a later injury counts again
func TestGameLogDeathClearsInjuries(t *testing.T) {
	s := &glState{}
	for _, l := range []string{
		`<2026-12-27T17:01:38.006Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Head - Tier 3 Treatment Required : " [8] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000]`,
		`<2026-12-27T17:01:59.686Z> [Notice] <SHUDEvent_OnNotification> Added notification "Minor Injury Detected - Right leg - Tier 3 Treatment Required : " [9] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000]`,
		`<2026-12-27T17:02:57.241Z> [Notice] <Adding non kept item [CSCActorCorpseUtils::PopulateItemPortForItemRecoveryEntitlement]> Item 'body_01_noMagicPocket_989619223961 - Class(body_01_noMagicPocket) - Context(Streamable Runtime-spawned) - Socpak()', Recorded data is: Port Name 'Body_ItemPort'`,
		`<2026-12-27T17:02:57.242Z> [Notice] <Adding non kept item [CSCActorCorpseUtils::PopulateItemPortForItemRecoveryEntitlement]> Item 'qrt_mantis_undersuit_01_04_01_1013306161954 - Class(qrt_mantis_undersuit_01_04_01)', Recorded data is: Port Name 'Armor_Undersuit'`,
	} {
		s.apply(l)
	}
	for i, x := range s.Inj {
		if x.Sev != 0 {
			t.Fatalf("part %d still injured after death: %+v", i, x)
		}
	}
	if s.DiedAt == 0 {
		t.Fatal("no death recorded")
	}
	s.apply(`<2026-12-27T17:10:00.000Z> [Notice] <SHUDEvent_OnNotification> Added notification "Moderate Injury Detected - Torso - Tier 2 Treatment Required : " [11] to queue. New queue size: 1, MissionId: [00000000-0000-0000-0000-000000000000]`)
	if s.Inj[1].Sev != 2 {
		t.Fatalf("injury after death not counted: %+v", s.Inj[1])
	}
}

package main

// Relay usage (12-21): how much a relayed fleet sends through FrontierNav's relay. A host and N members who can't reach
// it directly, statuses changing every second like a fight, for FN_USAGE_SECS seconds. Run against a local server:
//   FN_TEST_URL=… FN_TEST_PUB=… FN_USAGE=1 FN_USAGE_N=6 FN_USAGE_SECS=120 FN_USAGE_FULL=1 go test -run TestRelayUsageLive -v .
// FN_USAGE_FULL=1 shares every Interlink readout (the biggest status); 0 only ship, vitals and location.

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"sccompanion/internal/fnav"
)

// a status like the page's myStatus while flying in a fight: ship, vitals, location, and (full) the Interlink readouts
func usageStatus(r *rand.Rand, i int, full bool, t float64) json.RawMessage {
	j := func(x float64) float64 { return float64(int((x+r.Float64()*0.02)*1e4)) / 1e4 }
	st := map[string]any{"v": 1, "tag": "ready", "src": "telemetry", "note": "",
		"ship": map[string]any{"id": "AEGS_Gladius", "name": "Aegis Gladius", "cls": "AEGS_Gladius_1234567", "role": "ACTOR_CREW_ROLE_PILOT", "seat": "Pilot seat",
			"hull": j(.9), "shield": j(.7), "faces": []float64{j(.7), j(.6), j(.8), j(.7)}, "qt": "idle", "own": fmt.Sprint("pilot", i)},
		"vitals": map[string]any{"health": j(.95), "o2": j(1), "temp": j(36.6), "move": "seated"},
		"loc":    map[string]any{"system": "Stanton", "body": "Yela", "type": "moon", "place": "", "armistice": false, "jur": "Crusader Industries", "qt": "", "hier": []string{"Stanton", "Crusader", "Yela"}},
		"kills":  []any{}}
	if full {
		n := func(base float64) float64 { return float64(int((base+40*r.Float64())*1e4)) / 1e4 }
		weap := []any{}
		nw, nt := 6, 12
		if os.Getenv("FN_USAGE_BIG") == "1" { // near the 12 KB cap: a big ship's weapons and thrusters
			nw, nt = 14, 40
		}
		for k := 0; k < nw; k++ {
			weap = append(weap, map[string]any{"name": fmt.Sprint("BEHR_LaserCannon_S", k%3+1), "display_name": "M5A Cannon", "group": k % 2, "ammo": n(100), "heat": n(10), "state": "ready", "health": n(60)})
		}
		thr := []any{}
		for k := 0; k < nt; k++ {
			thr = append(thr, map[string]any{"id": fmt.Sprint("thruster_", k), "power": n(0), "health": n(60)})
		}
		st["tele"] = map[string]any{
			"actor": map[string]any{"vitals": map[string]any{"health": map[string]any{"current": n(50), "max": 100}, "stamina": map[string]any{"current": n(50), "max": 100}, "blood_drug_level": n(0), "body_temperature": map[string]any{"current": n(20)}},
				"environment": map[string]any{"temperature": n(-20), "pressure": n(0), "gravity": n(0), "oxygen": n(0), "radiation": n(0)},
				"state": map[string]any{"crew_role": "ACTOR_CREW_ROLE_PILOT", "seat_name": "Pilot seat", "locomotion": "seated", "crime_stat": 0, "player_name": fmt.Sprint("pilot", i),
					"location": map[string]any{"hierarchy": []any{map[string]any{"id": "Stanton", "display_name": "Stanton"}, map[string]any{"id": "Crusader", "display_name": "Crusader"}, map[string]any{"id": "Yela", "display_name": "Yela"}}}}},
			"vehicle": map[string]any{"state": map[string]any{"name": "Aegis Gladius", "class_name": "AEGS_Gladius_1234567", "health": n(50),
				"flight": map[string]any{"instruments": map[string]any{"speed": n(200), "altitude": n(1000), "radar_altitude": n(800), "vertical_speed": n(-20), "heading": n(0), "pitch": n(-20), "roll": n(-20), "g_meter": map[string]any{"current": n(1), "max": 12}, "in_space": true},
					"mode": "SCM", "coupled": true, "esp": true, "proximity_assist": false, "speed_limiter": n(200)},
				"power":   map[string]any{"powerplants": n(50), "weapons": n(0), "thrusters": n(0), "shield_generators": n(0), "coolers": n(50), "quantum": n(0), "radar": n(0), "life_support": n(0)},
				"shields": map[string]any{"level": n(50), "faces": []float64{n(50), n(50), n(50), n(50)}, "regen": n(0)},
				"fuel":    map[string]any{"hydrogen": n(50), "quantum": n(50)}, "thrusters": thr,
				"countermeasures": map[string]any{"decoy": n(10), "noise": n(10)}, "quantum_travel": map[string]any{"state": "idle", "spool": n(0)}}},
			"weapons": map[string]any{"weapons": weap, "group": 0, "missiles": map[string]any{"count": 4, "locked": false}},
			"game":    map[string]any{"debug": map[string]any{"fps": n(60), "network": map[string]any{"ping": n(30), "loss": n(0)}}}}
	}
	b, _ := json.Marshal(st)
	return b
}

func TestRelayUsageLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_USAGE") == "" {
		t.Skip("set FN_TEST_URL, FN_TEST_PUB and FN_USAGE=1")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	testInviteAddr = "127.0.0.1"
	defer func() { testInviteAddr = "" }()
	n, _ := strconv.Atoi(os.Getenv("FN_USAGE_N"))
	if n <= 0 {
		n = 6
	}
	secs, _ := strconv.Atoi(os.Getenv("FN_USAGE_SECS"))
	if secs <= 0 {
		secs = 120
	}
	full := os.Getenv("FN_USAGE_FULL") == "1"
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	type pc struct {
		a  *fnavApp
		fl *fleet
	}
	mk := func(handle string) pc {
		g := newGameLog()
		g.st.Handle = handle
		fl := newFleet()
		fl.nameFn = g.myHandle
		a := newFnavApp(t.TempDir(), g, fl)
		q := make(chan struct{})
		t.Cleanup(func() { close(q); fl.stop() })
		go a.watch(q)
		return pc{a, fl}
	}
	host := mk("Uho" + tag)
	if err := host.a.c.Link(fnTestKey(t, "user"), "Uho"+tag); err != nil {
		t.Fatal(err)
	}
	if err := host.fl.host(0, "Usage", "", false); err != nil {
		t.Fatal(err)
	}
	host.fl.mu.Lock()
	host.fl.port = 1 // only the relay can reach it
	host.fl.mu.Unlock()
	var ms []pc
	for i := 0; i < n; i++ {
		h := fmt.Sprintf("U%02d%s", i, tag)
		p := mk(h)
		if err := p.a.c.Link(fnTestKey(t, "user"), h); err != nil {
			t.Fatal(err)
		}
		if _, err := host.a.c.Call(map[string]any{"t": "freq", "h": h}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(150 * time.Millisecond)
		if _, err := p.a.c.Call(map[string]any{"t": "facc", "h": "Uho" + tag}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(300 * time.Millisecond)
		n0 := len(p.a.c.Events(0))
		if err := host.a.invite(h, false); err != nil {
			t.Fatal(err)
		}
		var inv map[string]any
		waitFor(t, 5*time.Second, "invite", func() bool {
			for _, e := range p.a.c.Events(0)[n0:] {
				if e.T == "inv" {
					inv = e.Data
				}
			}
			return inv != nil
		})
		if err := p.a.accept(inv); err != nil {
			t.Fatal(err)
		}
		waitFor(t, 15*time.Second, h+" in through the relay", func() bool { s := p.fl.snapshot(); return s["state"] == "live" && s["via"] == "relay" })
		ms = append(ms, p)
	}
	host.fl.mu.Lock()
	rl, _ := host.fl.rl.(*fnav.RelayListener)
	host.fl.mu.Unlock()
	if rl == nil {
		t.Fatal("no relay listener")
	}
	time.Sleep(3 * time.Second) // the joins' own traffic settles
	i0, o0, in0, on0 := rl.Totals()
	r := rand.New(rand.NewSource(1))
	start := time.Now()
	for time.Since(start) < time.Duration(secs)*time.Second {
		tt := time.Since(start).Seconds()
		host.fl.setMe(usageStatus(r, 99, full, tt), "")
		for i, p := range ms {
			p.fl.setMe(usageStatus(r, i, full, tt), "")
		}
		time.Sleep(time.Second)
	}
	i1, o1, in1, on1 := rl.Totals()
	mins := time.Since(start).Minutes()
	sz := len(usageStatus(r, 0, full, 0))
	t.Logf("RESULT members=%d full=%v status=%dB secs=%.0f | per minute: members→host %.0f KB in %.0f msgs, host→members %.0f KB in %.0f msgs | relay WebSocket messages/min (both legs) %.0f",
		n, full, sz, mins*60, float64(i1-i0)/1024/mins, float64(in1-in0)/mins, float64(o1-o0)/1024/mins, float64(on1-on0)/mins, 2*float64(in1-in0+on1-on0)/mins)
}

package main

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"
)

func hostAndJoin(t *testing.T, names ...string) (*fleet, []*fleet) {
	t.Helper()
	h := newFleet()
	h.setMe(json.RawMessage(`{"ship":"Carrack"}`), "Host")
	if err := h.host(0, "Live", "Host", false); err != nil {
		t.Fatal(err)
	}
	snap := h.snapshot()
	addr := "127.0.0.1:" + strconv.Itoa(snap["port"].(int))
	var ms []*fleet
	for _, n := range names {
		m := newFleet()
		m.setMe(json.RawMessage(`{"ship":"Gladius","n":"`+n+`"}`), n)
		if err := m.join(addr, snap["code"].(string), n); err != nil {
			t.Fatal(err)
		}
		ms = append(ms, m)
	}
	return h, ms
}

func waitFor(t *testing.T, d time.Duration, what string, ok func() bool) time.Duration {
	t.Helper()
	start := time.Now()
	for time.Since(start) < d {
		if ok() {
			return time.Since(start)
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
	return 0
}

func memberStatus(f *fleet, name string) string {
	v, _ := f.snapshot()["fleet"].(*fleetView)
	if v == nil {
		return ""
	}
	for _, m := range v.Members {
		if m.Name == name {
			return string(m.Status)
		}
	}
	return ""
}

func TestFleetLivePush(t *testing.T) {
	h, ms := hostAndJoin(t, "A", "B")
	defer h.stop()
	a, b := ms[0], ms[1]
	defer a.stop()
	defer b.stop()
	waitFor(t, 3*time.Second, "live links", func() bool {
		return a.snapshot()["link"] == "live" && b.snapshot()["link"] == "live" && strings.Contains(memberStatus(b, "A"), "Gladius")
	})
	// version 2: an ordinary change goes out with the next once-a-second update (A → host → B: up to about 2 s)
	a.setMe(json.RawMessage(`{"ship":"Vanguard"}`), "A")
	took := waitFor(t, 3*time.Second, "A's change at B", func() bool { return strings.Contains(memberStatus(b, "A"), "Vanguard") })
	if took > 2300*time.Millisecond {
		t.Fatalf("change took %v", took)
	}
	// Down / AFK go at once
	time.Sleep(1100 * time.Millisecond)
	a.setMe(json.RawMessage(`{"ship":"Vanguard","tag":"down"}`), "A")
	took = waitFor(t, 2*time.Second, "A down at B", func() bool { return strings.Contains(memberStatus(b, "A"), `"down"`) })
	if took > 700*time.Millisecond {
		t.Fatalf("Down took %v", took)
	}
	h.setMe(json.RawMessage(`{"ship":"Polaris"}`), "Host")
	waitFor(t, 2*time.Second, "host's change at A", func() bool { return strings.Contains(memberStatus(a, "Host"), "Polaris") })
	// B leaves: A sees it gone
	b.stop()
	waitFor(t, 2*time.Second, "B gone at A", func() bool { return memberStatus(a, "B") == "" })
	// closing the fleet tells A right away
	h.stop()
	waitFor(t, 2*time.Second, "A told the fleet closed", func() bool {
		s := a.snapshot()
		return s["state"] == "removed" && strings.Contains(s["error"].(string), "closed")
	})
}

func TestFleetLiveKick(t *testing.T) {
	h, ms := hostAndJoin(t, "A")
	defer h.stop()
	a := ms[0]
	defer a.stop()
	waitFor(t, 3*time.Second, "live", func() bool { return a.snapshot()["link"] == "live" })
	hv := h.snapshot()["fleet"].(*fleetView)
	kickedCode := h.snapshot()["code"].(string)
	h.kick(hv.Members[1].ID)
	if h.snapshot()["code"].(string) == kickedCode {
		t.Fatal("the join code didn't change after a kick")
	}
	waitFor(t, time.Second, "A removed", func() bool {
		s := a.snapshot()
		return s["state"] == "removed" && strings.Contains(s["error"].(string), "removed you")
	})
	// (12-21) the removed player can't come straight back with the code they had
	addr := "127.0.0.1:" + strconv.Itoa(h.snapshot()["port"].(int))
	back := newFleet()
	defer back.stop()
	if err := back.join(addr, kickedCode, "A"); err == nil {
		t.Fatal("rejoined with the old code after a kick")
	}
}

func TestFleetOlderHostFallsBackToPolling(t *testing.T) {
	testNoLive = true
	defer func() { testNoLive = false }()
	h, ms := hostAndJoin(t, "A", "B")
	defer h.stop()
	a, b := ms[0], ms[1]
	defer a.stop()
	defer b.stop()
	waitFor(t, 4*time.Second, "polling", func() bool { return a.snapshot()["link"] == "poll" })
	a.setMe(json.RawMessage(`{"ship":"Vanguard"}`), "A")
	waitFor(t, 4*time.Second, "A's change at B by polling", func() bool { return strings.Contains(memberStatus(b, "A"), "Vanguard") })
}

func TestFleetReconnects(t *testing.T) {
	h, ms := hostAndJoin(t, "A")
	defer h.stop()
	a := ms[0]
	defer a.stop()
	waitFor(t, 3*time.Second, "live", func() bool { return a.snapshot()["link"] == "live" })
	// cut the connection from the host side, as a network blip would
	h.mu.Lock()
	for _, lc := range h.lives {
		lc.close()
	}
	h.mu.Unlock()
	time.Sleep(100 * time.Millisecond)
	waitFor(t, 4*time.Second, "back live", func() bool {
		h.mu.Lock()
		n := len(h.lives)
		h.mu.Unlock()
		return n == 1 && a.snapshot()["state"] == "live"
	})
	a.setMe(json.RawMessage(`{"ship":"Hornet"}`), "A")
	// version 2: up to one update interval each way
	waitFor(t, 2500*time.Millisecond, "change after reconnect", func() bool { return strings.Contains(memberStatus(h, "A"), "Hornet") })
}

// a member on this version against a host with only version 1 of the live link: instant pushes as before
func TestFleetLiveV1Host(t *testing.T) {
	testNoV2 = true
	defer func() { testNoV2 = false }()
	h, ms := hostAndJoin(t, "A", "B")
	defer h.stop()
	a, b := ms[0], ms[1]
	defer a.stop()
	defer b.stop()
	waitFor(t, 3*time.Second, "live links", func() bool {
		return a.snapshot()["link"] == "live" && b.snapshot()["link"] == "live" && strings.Contains(memberStatus(b, "A"), "Gladius")
	})
	a.mu.Lock()
	v := a.linkV
	a.mu.Unlock()
	if v != 1 {
		t.Fatalf("link version %d, want 1", v)
	}
	a.setMe(json.RawMessage(`{"ship":"Vanguard"}`), "A")
	took := waitFor(t, 2*time.Second, "A's change at B", func() bool { return strings.Contains(memberStatus(b, "A"), "Vanguard") })
	if took > 700*time.Millisecond {
		t.Fatalf("change took %v", took)
	}
}

// version 2: patches only, no echo of my own status, and the stream is compressed
func TestFleetLiveV2Patches(t *testing.T) {
	h, ms := hostAndJoin(t, "A")
	defer h.stop()
	a := ms[0]
	defer a.stop()
	waitFor(t, 3*time.Second, "live", func() bool { return a.snapshot()["link"] == "live" })
	a.mu.Lock()
	v, you := a.linkV, a.view.You
	a.mu.Unlock()
	if v != 2 {
		t.Fatalf("link version %d, want 2", v)
	}
	big := `{"ship":"Gladius","vitals":{"health":1,"o2":0.9},"loc":{"body":"Hurston","place":"Lorville"},"notes":"` + strings.Repeat("x", 3000) + `"}`
	a.setMe(json.RawMessage(big), "A")
	waitFor(t, 3*time.Second, "big status at host", func() bool { return strings.Contains(memberStatus(h, "A"), "Lorville") })
	a.setMe(json.RawMessage(strings.Replace(big, `"o2":0.9`, `"o2":0.8`, 1)), "A")
	waitFor(t, 3*time.Second, "patched status at host", func() bool {
		st := memberStatus(h, "A")
		return strings.Contains(st, `"o2":0.8`) && strings.Contains(st, "Lorville") && strings.Contains(st, strings.Repeat("x", 3000))
	})
	h.mu.Lock()
	lc := h.lives[you]
	var echoed bool
	if lc != nil {
		_, echoed = lc.sent[you]["status"]
	}
	h.mu.Unlock()
	if lc == nil || echoed {
		t.Fatalf("own status echoed back (lc %v)", lc != nil)
	}
	// removing a field
	a.setMe(json.RawMessage(`{"ship":"Gladius"}`), "A")
	waitFor(t, 3*time.Second, "field removed at host", func() bool { st := memberStatus(h, "A"); return st == `{"ship":"Gladius"}` })
	// the member still sees its own status in its snapshot
	if !strings.Contains(memberStatus(a, "A"), "Gladius") {
		t.Fatalf("own status missing: %q", memberStatus(a, "A"))
	}
}

func TestMergeDiffPatch(t *testing.T) {
	cases := [][2]string{
		{`{"a":1,"b":{"c":2,"d":3},"e":[1,2]}`, `{"a":1,"b":{"c":2,"d":4},"e":[1,2,3]}`},
		{`{"a":1,"b":{"c":2}}`, `{"b":{"c":2,"x":{"y":1}}}`},
		{`{}`, `{"a":"x","n":12345678901234567}`},
		{`{"a":{"b":{"c":1}}}`, `{"a":5}`},
		{`{"a":5}`, `{"a":{"b":1}}`},
	}
	for _, c := range cases {
		old, cur := jsonMap([]byte(c[0])), jsonMap([]byte(c[1]))
		d := mergeDiff(old, cur)
		mergePatch(old, d)
		got, _ := json.Marshal(old)
		want, _ := json.Marshal(cur)
		if string(got) != string(want) {
			t.Fatalf("%s → %s: got %s (patch %v)", c[0], c[1], got, d)
		}
	}
	if mergeDiff(jsonMap([]byte(`{"a":{"b":1}}`)), jsonMap([]byte(`{"a":{"b":1}}`))) != nil {
		t.Fatal("no change should give no patch")
	}
}

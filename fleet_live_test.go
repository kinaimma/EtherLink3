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
	// a change by A reaches B well under the old 1-2 s
	a.setMe(json.RawMessage(`{"ship":"Vanguard"}`), "A")
	took := waitFor(t, 2*time.Second, "A's change at B", func() bool { return strings.Contains(memberStatus(b, "A"), "Vanguard") })
	if took > 700*time.Millisecond {
		t.Fatalf("change took %v", took)
	}
	h.setMe(json.RawMessage(`{"ship":"Polaris"}`), "Host")
	waitFor(t, time.Second, "host's change at A", func() bool { return strings.Contains(memberStatus(a, "Host"), "Polaris") })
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
	h.kick(hv.Members[1].ID)
	waitFor(t, time.Second, "A removed", func() bool {
		s := a.snapshot()
		return s["state"] == "removed" && strings.Contains(s["error"].(string), "removed you")
	})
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
	waitFor(t, time.Second, "change after reconnect", func() bool { return strings.Contains(memberStatus(h, "A"), "Hornet") })
}

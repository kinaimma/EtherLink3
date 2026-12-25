package main

// (12-21) names locked to the game handle, the verified badge, and joins that wait for the host

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeTrust: proofs are {"h": handle, "sig": "<sum hex>:<name>"}; verified handles are listed
type fakeTrust struct {
	mu       sync.Mutex
	verified map[string]bool // lower-case handles FrontierNav calls verified
	self     bool
	checks   int
}

func (t *fakeTrust) Prove(sum []byte, name string) map[string]any {
	return map[string]any{"h": name, "sig": hex.EncodeToString(sum[:4]) + ":" + strings.ToLower(name)}
}
func (t *fakeTrust) Check(name string, p map[string]any, sum []byte) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.checks++
	h, _ := p["h"].(string)
	sig, _ := p["sig"].(string)
	return strings.EqualFold(h, name) && sig == hex.EncodeToString(sum[:4])+":"+strings.ToLower(name) && t.verified[strings.ToLower(name)]
}
func (t *fakeTrust) Self(string) bool { return t.self }

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 100; i++ {
		if ok() {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("timed out: " + what)
}

func memberByName(f *fleet, name string) *fleetMember {
	v, _ := f.snapshot()["fleet"].(*fleetView)
	if v == nil {
		return nil
	}
	for _, m := range v.Members {
		if m.Name == name {
			return m
		}
	}
	return nil
}

func TestFleetNameIsTheGameHandle(t *testing.T) {
	h := newFleet()
	h.nameFn = func() string { return "ReikoHeika" }
	if err := h.host(0, "", "Somebody Else", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	h.setMe(json.RawMessage(`{}`), "Typed Name")
	if memberByName(h, "ReikoHeika") == nil || memberByName(h, "Typed Name") != nil {
		t.Fatalf("host name: %+v", h.snapshot()["fleet"].(*fleetView).Members)
	}
	if h.snapshot()["name"] != "ReikoHeika's fleet" {
		t.Fatalf("fleet name %v", h.snapshot()["name"])
	}
	snap := h.snapshot()
	m := newFleet()
	m.nameFn = func() string { return "" } // never seen a Game.log
	if err := m.join("127.0.0.1:"+strconv.Itoa(snap["port"].(int)), snap["code"].(string), "Anything"); err != nil {
		t.Fatal(err)
	}
	defer m.stop()
	waitUntil(t, "member listed as Pilot", func() bool { return memberByName(h, "Pilot") != nil })
}

func TestFleetJoinWaitsForHost(t *testing.T) {
	h := newFleet()
	ft := &fakeTrust{verified: map[string]bool{"wing": true}}
	h.trust = ft
	if err := h.hostOpen(0, "Closed", "Host", false, false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	addr, code := "127.0.0.1:"+strconv.Itoa(snap["port"].(int)), snap["code"].(string)

	// an old copy can't wait: told why
	b, _ := json.Marshal(map[string]any{"code": code, "name": "Old"})
	if _, err := fleetPost(newFleet().newClient(&fleetPin{}), addr, "/fleet/join", json.RawMessage(b), &map[string]any{}); err == nil || !strings.Contains(err.Error(), "Update Ether Link") {
		t.Fatalf("old copy: %v", err)
	}

	m := newFleet()
	m.trust = ft
	if err := m.join(addr, code, "Wing"); err != nil {
		t.Fatal(err)
	}
	defer m.stop()
	if st := m.snapshot()["state"]; st != "waiting" {
		t.Fatalf("member state %v", st)
	}
	var pid string
	waitUntil(t, "request listed, checked", func() bool {
		p := h.snapshot()["pending"].([]*fleetPending)
		if len(p) == 1 && p[0].Name == "Wing" && p[0].Ver {
			pid = p[0].ID
			return true
		}
		return false
	})
	if memberByName(h, "Wing") != nil {
		t.Fatal("in before the host said yes")
	}
	if err := h.answerJoin(pid, true); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "member live", func() bool { return m.snapshot()["state"] == "live" })
	if w := memberByName(h, "Wing"); w == nil || !w.Ver {
		t.Fatalf("Wing after yes: %+v", w)
	}
	if len(h.snapshot()["pending"].([]*fleetPending)) != 0 {
		t.Fatal("request still listed")
	}

	// a no
	n := newFleet()
	if err := n.join(addr, code, "Rex"); err != nil {
		t.Fatal(err)
	}
	defer n.stop()
	waitUntil(t, "Rex waiting", func() bool { return len(h.snapshot()["pending"].([]*fleetPending)) == 1 })
	_ = h.answerJoin(h.snapshot()["pending"].([]*fleetPending)[0].ID, false)
	waitUntil(t, "Rex told no", func() bool {
		s := n.snapshot()
		return s["state"] == "failed" && strings.Contains(s["error"].(string), "didn't let you in")
	})
	if memberByName(h, "Rex") != nil {
		t.Fatal("Rex got in")
	}

	// the cap: at most 2 waiting from one address
	var ws []*fleet
	for i := 0; i < 3; i++ {
		x := newFleet()
		_ = x.join(addr, code, "Bot"+strconv.Itoa(i))
		ws = append(ws, x)
	}
	for _, x := range ws {
		defer x.stop()
	}
	if p := h.snapshot()["pending"].([]*fleetPending); len(p) != 2 {
		t.Fatalf("%d waiting from one address", len(p))
	}
	if s := ws[2].snapshot(); s["state"] != "failed" || !strings.Contains(s["error"].(string), "Too many") {
		t.Fatalf("third: %v %v", s["state"], s["error"])
	}

	// switching to open lets the next one straight in, without restarting the fleet
	code2 := h.snapshot()["code"]
	if err := h.hostOpen(0, "Closed", "Host", false, true); err != nil {
		t.Fatal(err)
	}
	if h.snapshot()["code"] != code2 || h.snapshot()["open"] != true {
		t.Fatal("changing the setting restarted the fleet")
	}
}

func TestFleetInvitedAndVerifiedGetsInByItself(t *testing.T) {
	h := newFleet()
	ft := &fakeTrust{verified: map[string]bool{"friend": true, "stranger": true}}
	h.trust = ft
	if err := h.hostOpen(0, "Closed", "Host", false, false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	addr, code := "127.0.0.1:"+strconv.Itoa(snap["port"].(int)), snap["code"].(string)
	h.noteInvited("Friend")
	a := newFleet()
	a.trust = ft
	if err := a.join(addr, code, "Friend"); err != nil {
		t.Fatal(err)
	}
	defer a.stop()
	waitUntil(t, "invited friend in by itself", func() bool { return a.snapshot()["state"] == "live" })
	// verified but not invited: waits
	b := newFleet()
	b.trust = ft
	_ = b.join(addr, code, "Stranger")
	defer b.stop()
	time.Sleep(time.Second)
	if b.snapshot()["state"] != "waiting" {
		t.Fatalf("not invited: %v", b.snapshot()["state"])
	}
	// invited but proving a different name: waits
	h.noteInvited("Spoof")
	c := newFleet()
	c.trust = &fakeTrust{} // its proofs name "Spoof", which FrontierNav doesn't call verified
	_ = c.join(addr, code, "Spoof")
	defer c.stop()
	time.Sleep(time.Second)
	if c.snapshot()["state"] != "waiting" {
		t.Fatalf("unverified invited name: %v", c.snapshot()["state"])
	}
}

func TestFleetVerifiedBadge(t *testing.T) {
	h := newFleet()
	ft := &fakeTrust{verified: map[string]bool{"kinaimma": true}, self: true}
	h.trust = ft
	if err := h.host(0, "Open", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	if memberByName(h, "Host") == nil || !memberByName(h, "Host").Ver {
		t.Fatal("host's own badge")
	}
	snap := h.snapshot()
	addr, code := "127.0.0.1:"+strconv.Itoa(snap["port"].(int)), snap["code"].(string)
	handle := "KinaImma"
	m := newFleet()
	m.trust = ft
	m.nameFn = func() string { return handle }
	if err := m.join(addr, code, ""); err != nil {
		t.Fatal(err)
	}
	defer m.stop()
	waitUntil(t, "KinaImma verified", func() bool { x := memberByName(h, "KinaImma"); return x != nil && x.Ver })
	// a member with no FrontierNav: in, no badge
	n := newFleet()
	if err := n.join(addr, code, "NoFN"); err != nil {
		t.Fatal(err)
	}
	defer n.stop()
	waitUntil(t, "NoFN in", func() bool { return memberByName(h, "NoFN") != nil })
	time.Sleep(300 * time.Millisecond)
	if memberByName(h, "NoFN").Ver {
		t.Fatal("badge without a proof")
	}
	// a copy claiming KinaImma's name with a made-up proof: no badge (and named "KinaImma 2")
	bad := newFleet()
	b, _ := json.Marshal(map[string]any{"code": code, "name": "KinaImma", "v": 2, "fn": map[string]any{"h": "KinaImma", "sig": "forged"}})
	var out map[string]any
	if _, err := fleetPost(bad.newClient(&fleetPin{}), addr, "/fleet/join", json.RawMessage(b), &out); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if x := memberByName(h, "KinaImma 2"); x == nil || x.Ver {
		t.Fatalf("impostor: %+v", x)
	}
	// signed into someone else's RSI account: the name follows the game, the badge goes
	handle = "SomeoneElse"
	m.setMe(json.RawMessage(`{"tag":"ready"}`), "")
	waitUntil(t, "renamed, unverified", func() bool { x := memberByName(h, "SomeoneElse"); return x != nil && !x.Ver })
	// and back: the badge comes back
	handle = "KinaImma"
	m.setMe(json.RawMessage(`{"tag":"help"}`), "")
	waitUntil(t, "back, verified", func() bool { x := memberByName(h, "KinaImma"); return x != nil && x.Ver })
	// what members see carries the badge
	waitUntil(t, "member's view", func() bool {
		v, _ := n.snapshot()["fleet"].(*fleetView)
		if v == nil {
			return false
		}
		bb, _ := json.Marshal(v)
		return bytes.Contains(bb, []byte(`"name":"KinaImma","host":false`)) && bytes.Contains(bb, []byte(`"ver":true`))
	})
}

type fakeRevoker struct {
	mu sync.Mutex
	a  []int64
}

func (r *fakeRevoker) Revoke(a int64) { r.mu.Lock(); r.a = append(r.a, a); r.mu.Unlock() }

type revokeOnlyListener struct{ r *fakeRevoker }

func (l revokeOnlyListener) Accept() (net.Conn, error) { return nil, net.ErrClosed }
func (l revokeOnlyListener) Close() error              { return nil }
func (l revokeOnlyListener) Addr() net.Addr            { return nil }
func (l revokeOnlyListener) Revoke(a int64)            { l.r.Revoke(a) }

func TestFleetKickRevokesRelayTicket(t *testing.T) {
	old := revokeAfter
	revokeAfter = 0
	defer func() { revokeAfter = old }()
	h := newFleet()
	if err := h.host(0, "R", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	rv := &fakeRevoker{}
	h.mu.Lock()
	h.rl = revokeOnlyListener{rv}
	m := h.newMemberLocked("Relayed", nil, "frontiernav-42")
	d := h.newMemberLocked("Direct", nil, "198.51.100.7")
	h.mu.Unlock()
	h.kick(m.ID)
	h.kick(d.ID)
	waitUntil(t, "revoked", func() bool { rv.mu.Lock(); defer rv.mu.Unlock(); return len(rv.a) == 1 && rv.a[0] == 42 })
	h.mu.Lock()
	h.rl = nil
	h.mu.Unlock()
}

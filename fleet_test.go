package main

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestFleetHostJoinSync(t *testing.T) {
	h := newFleet()
	h.setMe(json.RawMessage(`{"ship":"Cutlass Black","uec_balance":123456,"vitals":{"health":90}}`), "Host")
	if err := h.host(0, "Test fleet", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	port, code := snap["port"].(int), snap["code"].(string)
	if port == 0 || len(code) != 6 {
		t.Fatalf("port %d code %q", port, code)
	}
	addr := "127.0.0.1:" + strconv.Itoa(port)

	m := newFleet()
	if err := m.join(addr, "000000x", "Wing"); err == nil && code != "000000" {
		t.Fatal("wrong code was accepted")
	}
	m.setMe(json.RawMessage(`{"ship":"Gladius","actor":{"state":{"uec_balance":99}}}`), "Wing")
	if err := m.join(addr, code[:3]+" "+code[3:], "Wing"); err != nil {
		t.Fatal(err)
	}
	defer m.stop()
	time.Sleep(1500 * time.Millisecond)
	ms := m.snapshot()
	if ms["state"] != "live" {
		t.Fatalf("member state %v (%v)", ms["state"], ms["error"])
	}
	v := ms["fleet"].(*fleetView)
	if len(v.Members) != 2 || !v.Members[0].Host || v.Name != "Test fleet" {
		t.Fatalf("members %+v", v.Members)
	}
	b, _ := json.Marshal(v)
	if strings.Contains(string(b), "uec") || strings.Contains(string(b), "123456") {
		t.Fatalf("aUEC leaked: %s", b)
	}
	if !strings.Contains(string(b), "Gladius") || !strings.Contains(string(b), "Cutlass Black") {
		t.Fatalf("statuses missing: %s", b)
	}
	if strings.Contains(string(b), `"token"`) {
		t.Fatal("tokens must never be sent to members")
	}
	// squads: a member picks its own, can't move others; the host moves anyone; everyone sees it
	hv0 := h.snapshot()["fleet"].(*fleetView)
	if err := m.squad("", "b"); err != nil {
		t.Fatal(err)
	}
	if err := m.squad(hv0.Members[0].ID, "A"); err == nil {
		t.Fatal("a member moved the host")
	}
	if err := h.squad("", "A"); err != nil {
		t.Fatal(err)
	}
	if err := h.squad(hv0.Members[1].ID, "Z"); err == nil {
		t.Fatal("squad Z was accepted")
	}
	time.Sleep(1500 * time.Millisecond)
	sq := map[string]string{}
	for _, x := range m.snapshot()["fleet"].(*fleetView).Members {
		sq[x.Name] = x.Squad
	}
	if sq["Host"] != "A" || sq["Wing"] != "B" {
		t.Fatalf("member sees squads %v", sq)
	}
	// host sees the member; kicking ends the member's session
	hv := h.snapshot()["fleet"].(*fleetView)
	if len(hv.Members) != 2 {
		t.Fatalf("host sees %d", len(hv.Members))
	}
	h.kick(hv.Members[1].ID)
	time.Sleep(2500 * time.Millisecond)
	if st := m.snapshot()["state"]; st != "removed" {
		t.Fatalf("kicked member state %v", st)
	}
}

func TestFleetRateLimit(t *testing.T) {
	h := newFleet()
	if err := h.host(0, "", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	addr := "127.0.0.1:" + strconv.Itoa(snap["port"].(int))
	code := snap["code"].(string)
	wrong := "111111"
	if code == wrong {
		wrong = "222222"
	}
	for i := 0; i < fleetMaxFails; i++ {
		m := newFleet()
		if err := m.join(addr, wrong, "Bad"); err == nil {
			t.Fatal("wrong code accepted")
		}
	}
	m := newFleet()
	err := m.join(addr, code, "Late")
	if err == nil || !strings.Contains(err.Error(), "Too many") {
		t.Fatalf("expected the address to be blocked, got %v", err)
	}
}

func TestSanitizeStatus(t *testing.T) {
	got := string(sanitizeStatus(json.RawMessage(`{"a":1,"UEC":2,"x":[{"uec_balance":3,"b":4}]}`)))
	if strings.Contains(strings.ToLower(got), "uec") || !strings.Contains(got, `"b":4`) {
		t.Fatal(got)
	}
	if sanitizeStatus(json.RawMessage(strings.Repeat(" ", fleetStatusMax+1))) != nil {
		t.Fatal("oversize status kept")
	}
	if got := string(sanitizeStatus(json.RawMessage(`{"loc":["Lor\u202eville"],"ship":"Gl\u200badius"}`))); strings.Contains(got, "\u202e") || strings.Contains(got, "\u200b") || !strings.Contains(got, "Gladius") {
		t.Fatal("format characters kept: " + got)
	}
}

func TestNormAddr(t *testing.T) {
	for in, want := range map[string]string{"1.2.3.4": "1.2.3.4:47650", "https://fleet.example.com/": "fleet.example.com:47650", "host:9000": "host:9000", "::1": "[::1]:47650"} {
		if got, _ := normAddr(in); got != want {
			t.Errorf("%q → %q, want %q", in, got, want)
		}
	}
}

func TestFriendlyNetErrUnreachable(t *testing.T) {
	v6 := errors.New(`Post "https://[2600:1700:944c:e010::14]:47650/fleet/join": dial tcp [2600:1700:944c:e010::14]:47650: connectex: A socket operation was attempted to an unreachable network.`)
	if got := friendlyNetErr(v6); !strings.Contains(got, "no IPv6 internet connection") {
		t.Fatalf("IPv6 unreachable: %q", got)
	}
	v4 := errors.New(`dial tcp 203.0.113.7:47650: connect: network is unreachable`)
	if got := friendlyNetErr(v4); !strings.Contains(got, "no route to that address") {
		t.Fatalf("IPv4 unreachable: %q", got)
	}
}

func TestCleanSquadName(t *testing.T) {
	cases := map[string]string{
		"Marines":                   "Marines",
		"  Navy   Air  Wing ":       "Navy Air Wing",
		"<script>alert(1)</script>": "scriptalert1/scr",
		"Logi\u202eSTICS\u200b":     "LogiSTICS",
		"Civilian 🚀":                "Civilian",
		"Sixteen chars!!!X":         "Sixteen chars!!!",
		"ab cdefghijklmn op":        "ab cdefghijklmn",
		"Морская пехота":            "Морская пехота",
		"Dad's \"Army\"":            "Dad's Army",
		"\x00\x07":                  "",
	}
	for in, want := range cases {
		if got := cleanSquadName(in); got != want {
			t.Errorf("cleanSquadName(%q) = %q, want %q", in, got, want)
		}
		if n := len([]rune(cleanSquadName(in))); n > squadNameMax {
			t.Errorf("%q: %d characters", in, n)
		}
	}
	if got := cleanNames(map[string]string{"a": "<b>X</b>", "Z": "no", "": "none"}); len(got) != 1 || got["A"] != "bX/b" {
		t.Errorf("cleanNames = %v", got)
	}
}

func TestSquadNameHostOnly(t *testing.T) {
	f := &fleet{mode: "member"}
	if err := f.squadName("A", "Marines"); err == nil {
		t.Fatal("a member named a squad")
	}
	f = &fleet{mode: "host", lives: map[string]*liveConn{}}
	if err := f.squadName("A", "  Marines "); err != nil || f.sqNames["A"] != "Marines" {
		t.Fatalf("name: %v %v", err, f.sqNames)
	}
	if v := f.viewLocked("x"); v.SquadNames["A"] != "Marines" {
		t.Fatalf("view: %v", v.SquadNames)
	}
	if err := f.squadName("Q", "x"); err == nil {
		t.Fatal("unknown squad took a name")
	}
	if err := f.squadName("a", ""); err != nil || len(f.sqNames) != 0 {
		t.Fatalf("clear: %v %v", err, f.sqNames)
	}
}

// 12-21 drill: names that hide, reverse or pile up characters are cleaned
func TestCleanNameTricks(t *testing.T) {
	for in, want := range map[string]string{
		"Kina\u202eammi":            "Kinaammi",      // a right-to-left override would show it backwards
		"\u200b\u200b\u200b":        "Pilot",         // all invisible
		"Ki\u200dna":                "Kina",          // a zero-width joiner hiding in the middle
		"Z\u0301\u0302\u0303\u0304": "Z\u0301\u0302", // a tower of accents
		"  A    B  ":                "A B",
		"<script>":                  "script",
		"~~~":                       "Pilot",
		"Пилот":                     "Пилот",
		"\u2066Host\u2069":          "Host",
	} {
		if got := cleanName(in); got != want {
			t.Errorf("cleanName(%q) = %q, want %q", in, got, want)
		}
	}
}

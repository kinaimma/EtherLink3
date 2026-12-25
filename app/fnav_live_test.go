package main

// FrontierNav invites end to end against a local Worker (see internal/fnav/live_test.go for the setup):
// Alice hosts a fleet, invites her friend Bob through FrontierNav, Bob accepts and joins with the host's certificate
// pinned from the sealed invite. Then Bob's party join in Alice's Game.log auto-invites him (Auto-invite on, both ways).

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"sccompanion/internal/fnav"
)

var fnTestCookie string

func fnTestKey(t *testing.T, kind string) string {
	t.Helper()
	base := os.Getenv("FN_TEST_URL")
	call := func(body map[string]any) map[string]any {
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest("POST", base+"/admin/api", bytes.NewReader(b))
		req.Header.Set("X-FN", "1")
		req.Header.Set("Content-Type", "application/json")
		if fnTestCookie != "" {
			req.Header.Set("Cookie", fnTestCookie)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		for _, c := range resp.Cookies() {
			if c.Name == "fn_s" {
				fnTestCookie = "fn_s=" + c.Value
			}
		}
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}
	if fnTestCookie == "" { // sign in with the authenticator secret the fnav package's live test saved
		sec, err := os.ReadFile(os.TempDir() + "/fn_test_totp")
		if err != nil {
			t.Skip("run internal/fnav's live test first (it sets up the local admin)")
		}
		key, _ := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(string(sec))
		for i := 0; i < 3 && fnTestCookie == ""; i++ {
			ctr := time.Now().Unix() / 30
			m := make([]byte, 8)
			binary.BigEndian.PutUint64(m, uint64(ctr))
			h := hmac.New(sha1.New, key)
			h.Write(m)
			s := h.Sum(nil)
			o := s[19] & 15
			v := (uint32(s[o]&127)<<24 | uint32(s[o+1])<<16 | uint32(s[o+2])<<8 | uint32(s[o+3])) % 1000000
			if call(map[string]any{"op": "login", "code": fmt.Sprintf("%06d", v)})["ok"] != true {
				time.Sleep(time.Duration(30-time.Now().Unix()%30+1) * time.Second)
			}
		}
	}
	k, _ := call(map[string]any{"op": "createKey", "kind": kind, "label": "t"})["key"].(string)
	if k == "" {
		t.Fatal("no key from the local admin site")
	}
	return k
}

func TestFnavInviteLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	mk := func(handle string) (*fnavApp, *gameLog, *fleet) {
		g := newGameLog()
		g.st.Handle = handle
		fl := newFleet()
		a := newFnavApp(t.TempDir(), g, fl)
		q := make(chan struct{})
		t.Cleanup(func() { close(q); fl.stop() })
		go a.watch(q)
		return a, g, fl
	}
	alice, bob := "Ali"+tag, "Bo"+tag
	A, aLog, aFleet := mk(alice)
	B, _, bFleet := mk(bob)
	if err := A.c.Link(fnTestKey(t, "user"), alice); err != nil {
		t.Fatal(err)
	}
	if err := B.c.Link(fnTestKey(t, "user"), bob); err != nil {
		t.Fatal(err)
	}
	if _, err := A.c.Call(map[string]any{"t": "freq", "h": bob}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := B.c.Call(map[string]any{"t": "facc", "h": alice}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	// Alice hosts (the internet address is set by hand: this test runs offline)
	if err := aFleet.host(0, "Test wing", alice, false); err != nil {
		t.Fatal(err)
	}
	aFleet.mu.Lock()
	aFleet.pub = "127.0.0.1"
	aFleet.mu.Unlock()
	if err := A.invite(bob, false); err != nil {
		t.Fatal("invite:", err)
	}
	var inv map[string]any
	for i := 0; i < 50 && inv == nil; i++ {
		for _, e := range B.c.Events(0) {
			if e.T == "inv" {
				inv = e.Data
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if inv == nil {
		t.Fatal("no invite")
	}
	if err := B.accept(inv); err != nil {
		t.Fatal("accept:", err)
	}
	for i := 0; i < 50; i++ {
		if m, _ := bFleet.fleetMode(); m == "member" && bFleet.state == "live" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if m, n := bFleet.fleetMode(); m != "member" || n != "Test wing" {
		t.Fatalf("Bob's fleet: %s %q", m, n)
	}
	bFleet.stop()
	// Auto-invite: Alice turns it on for Bob, then Bob joins her party in game; Bob's Ether Link joins by itself
	if _, err := A.c.Call(map[string]any{"t": "auto", "h": bob, "on": true}); err != nil {
		t.Fatal(err)
	}
	// and Bob for Alice: Ether Link joins an automatic invite by itself only from a friend it has Auto-invite on for
	if _, err := B.c.Call(map[string]any{"t": "auto", "h": alice, "on": true}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 50; i++ {
		if f, g := A.friend(bob), B.friend(alice); f != nil && f["auto"] == true && g != nil && g["auto"] == true {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	aLog.mu.Lock()
	aLog.st.apply(fmt.Sprintf("<%s> %s has joined the party.: \" [11] to queue. New queue size: 1, MissionId: [0]", time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), bob))
	aLog.mu.Unlock()
	for i := 0; i < 80; i++ {
		if m, _ := bFleet.fleetMode(); m == "member" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if m, _ := bFleet.fleetMode(); m != "member" {
		t.Fatalf("auto-invite didn't join Bob: %v / %v", A.c.Events(0), B.c.Events(0))
	}
}

// The relay: Alice's address can't be reached (as when her router won't open the port), so Bob's Ether Link
// joins through FrontierNav's relay. The fleet's TLS runs inside it with the certificate from the invite.
func TestFnavRelayLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	testInviteAddr = "127.0.0.1"
	defer func() { testInviteAddr = "" }()
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	mk := func(handle string) (*fnavApp, *fleet) {
		g := newGameLog()
		g.st.Handle = handle
		fl := newFleet()
		a := newFnavApp(t.TempDir(), g, fl)
		q := make(chan struct{})
		t.Cleanup(func() { close(q); fl.stop() })
		go a.watch(q)
		return a, fl
	}
	alice, bob, cara := "Ral"+tag, "Rbo"+tag, "Rca"+tag
	A, aFleet := mk(alice)
	B, bFleet := mk(bob)
	C, cFleet := mk(cara)
	for _, x := range []struct {
		a *fnavApp
		h string
	}{{A, alice}, {B, bob}, {C, cara}} {
		if err := x.a.c.Link(fnTestKey(t, "user"), x.h); err != nil {
			t.Fatal(err)
		}
	}
	// Alice hosts on a port nobody can reach from outside: the invite says port 1
	if err := aFleet.host(0, "Relay wing", alice, false); err != nil {
		t.Fatal(err)
	}
	aFleet.mu.Lock()
	aFleet.port = 1 // what the invite carries; the real listener stays where it is
	aFleet.mu.Unlock()
	aFleet.setMe(json.RawMessage(`{"ship":"Carrack"}`), alice)
	join := func(app *fnavApp, fl *fleet, h string) {
		t.Helper()
		if err := A.invite(h, false); err != nil {
			t.Fatal("invite:", err)
		}
		var inv map[string]any
		for i := 0; i < 50 && inv == nil; i++ {
			for _, e := range app.c.Events(0) {
				if e.T == "inv" {
					inv = e.Data
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		if inv == nil {
			t.Fatal("no invite")
		}
		start := time.Now()
		if err := app.accept(inv); err != nil {
			t.Fatal("accept:", err)
		}
		waitFor(t, 15*time.Second, h+" live through the relay", func() bool {
			s := fl.snapshot()
			return s["state"] == "live" && s["via"] == "relay"
		})
		t.Logf("%s joined through the relay in %v", h, time.Since(start).Round(time.Millisecond))
	}
	join(B, bFleet, bob)
	join(C, cFleet, cara)
	bFleet.setMe(json.RawMessage(`{"ship":"Gladius","tag":"ready"}`), bob)
	waitFor(t, 8*time.Second, "Bob's status at Cara", func() bool { return strings.Contains(memberStatus(cFleet, bob), "Gladius") })
	waitFor(t, 8*time.Second, "Alice's status at Bob", func() bool { return strings.Contains(memberStatus(bFleet, alice), "Carrack") })
	// Down goes at once even through the relay
	time.Sleep(3500 * time.Millisecond)
	bFleet.setMe(json.RawMessage(`{"ship":"Gladius","tag":"down"}`), bob)
	took := waitFor(t, 5*time.Second, "Bob down at Cara", func() bool { return strings.Contains(memberStatus(cFleet, bob), `"down"`) })
	t.Logf("Down through the relay took %v", took.Round(time.Millisecond))
	if took > 1500*time.Millisecond {
		t.Fatalf("Down took %v", took)
	}
	hv := aFleet.snapshot()
	if hv["relay"] != "open" {
		t.Fatalf("host relay state %v", hv["relay"])
	}
	relayed := 0
	for _, m := range hv["fleet"].(*fleetView).Members {
		if m.Relay {
			relayed++
		}
	}
	if relayed != 2 {
		t.Fatalf("%d members marked relayed, want 2", relayed)
	}
	// a kicked member is told through the relay
	for _, m := range hv["fleet"].(*fleetView).Members {
		if m.Name == cara {
			aFleet.kick(m.ID)
		}
	}
	waitFor(t, 8*time.Second, "Cara removed", func() bool { return cFleet.snapshot()["state"] == "removed" })
	// closing the fleet ends it for Bob
	aFleet.stop()
	waitFor(t, 8*time.Second, "Bob told the fleet closed", func() bool { return bFleet.snapshot()["state"] == "removed" })
	// a ticket can't be had for a player who blocked you
	if _, err := B.c.Call(map[string]any{"t": "block", "h": alice}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := A.c.Call(map[string]any{"t": "rt", "to": bob}); err == nil {
		t.Fatal("relay ticket for a player who blocked me")
	}
}

// (12-21) the verified badge, joins that wait for the host, and relay tickets tied to an accepted invite, against a
// real local FrontierNav server
func TestFnavTrustLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	testInviteAddr = "127.0.0.1"
	defer func() { testInviteAddr = "" }()
	old := revokeAfter
	revokeAfter = 300 * time.Millisecond
	defer func() { revokeAfter = old }()
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	type pc struct {
		a  *fnavApp
		fl *fleet
		g  *gameLog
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
		return pc{a, fl, g}
	}
	setHandle := func(p pc, h string) { p.g.mu.Lock(); p.g.st.Handle = h; p.g.mu.Unlock() }
	host, mem, oth := "Tho"+tag, "Tme"+tag, "Tot"+tag
	A, B, C := mk(host), mk(mem), mk(oth)
	for _, x := range []struct {
		p pc
		h string
	}{{A, host}, {B, mem}, {C, oth}} {
		if err := x.p.a.c.Link(fnTestKey(t, "user"), x.h); err != nil {
			t.Fatal(err)
		}
	}
	waitFor(t, 5*time.Second, "host verified at FrontierNav", func() bool { v, _ := A.a.me()["v"].(bool); return v })
	// B and C are A's friends (so A can invite them and see their keys)
	for _, x := range []pc{B, C} {
		h := str(x.a.me()["handle"])
		if _, err := A.a.c.Call(map[string]any{"t": "freq", "h": h}); err != nil {
			t.Fatal(err)
		}
		time.Sleep(200 * time.Millisecond)
		if _, err := x.a.c.Call(map[string]any{"t": "facc", "h": host}); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(500 * time.Millisecond)
	// A hosts a fleet that asks before letting anyone in; only the relay can reach it
	if err := A.fl.hostOpen(0, "Trust wing", "", false, false); err != nil {
		t.Fatal(err)
	}
	A.fl.mu.Lock()
	A.fl.port = 1
	A.fl.mu.Unlock()
	if x := memberByName(A.fl, host); x == nil || !x.Ver {
		waitFor(t, 3*time.Second, "host's own badge", func() bool { x := memberByName(A.fl, host); return x != nil && x.Ver })
	}
	inviteTo := func(to pc, h string) map[string]any {
		t.Helper()
		n0 := len(to.a.c.Events(0))
		if err := A.a.invite(h, false); err != nil {
			t.Fatal("invite:", err)
		}
		var inv map[string]any
		waitFor(t, 5*time.Second, "invite to "+h, func() bool {
			for _, e := range to.a.c.Events(0)[n0:] {
				if e.T == "inv" {
					inv = e.Data
				}
			}
			return inv != nil
		})
		return inv
	}
	// a declined invite gives no relay ticket
	inv := inviteTo(C, oth)
	if r, err := C.a.c.Call(map[string]any{"t": "invr", "id": inv["id"], "ok": false}); err != nil || str(r["ticket"]) != "" {
		t.Fatalf("declined invite: %v %v", r, err)
	}
	// B accepts: gets in through the relay by itself (invited, verified), with the badge
	inv = inviteTo(B, mem)
	p, err := B.a.c.OpenInvite(str(inv["from"]), str(inv["fpub"]), str(inv["box"]))
	if err != nil {
		t.Fatal(err)
	}
	r, err := B.a.c.Call(map[string]any{"t": "invr", "id": inv["id"], "ok": true})
	ticket := str(r["ticket"])
	if err != nil || ticket == "" || p["relayed"] != true {
		t.Fatalf("accepted invite: ticket %q, relayed %v, %v", ticket, p["relayed"], err)
	}
	pin, _ := hex.DecodeString(str(p["fp"]))
	url := B.a.url
	if err := B.fl.joinVia("", str(p["code"]), mem, pin, func(ctx context.Context) (net.Conn, error) { return fnav.DialRelay(ctx, url, ticket) }); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 15*time.Second, "B in through the relay, approved by the invite", func() bool { return B.fl.snapshot()["state"] == "live" })
	waitFor(t, 5*time.Second, "B verified at the host", func() bool { x := memberByName(A.fl, mem); return x != nil && x.Ver })
	// B signs the game into someone else's RSI account: the name follows, the badge goes, FrontierNav agrees
	setHandle(B, "Borrowed"+tag)
	waitFor(t, 8*time.Second, "renamed and unverified at the host", func() bool { x := memberByName(A.fl, "Borrowed"+tag); return x != nil && !x.Ver })
	waitFor(t, 5*time.Second, "FrontierNav: B unverified", func() bool { v, _ := B.a.me()["v"].(bool); return !v })
	if str(B.a.me()["handle"]) != mem {
		t.Fatalf("FrontierNav renamed the account to %v", B.a.me()["handle"])
	}
	// back on their own account: the badge comes back
	setHandle(B, mem)
	waitFor(t, 8*time.Second, "back and verified", func() bool { x := memberByName(A.fl, mem); return x != nil && x.Ver })
	// a friend sees B's badge too
	waitFor(t, 5*time.Second, "A's friend list has B verified", func() bool {
		for _, f := range A.a.me()["friends"].([]any) {
			if fm := f.(map[string]any); fm["h"] == mem {
				v, _ := fm["v"].(bool)
				return v
			}
		}
		return false
	})
	// kicked: told so, and their ticket for this fleet no longer opens the relay
	for _, m := range A.fl.snapshot()["fleet"].(*fleetView).Members {
		if m.Name == mem {
			A.fl.kick(m.ID)
		}
	}
	waitFor(t, 8*time.Second, "B told removed", func() bool { return B.fl.snapshot()["state"] == "removed" })
	time.Sleep(time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	if c, err := fnav.DialRelay(ctx, url, ticket); err == nil {
		c.Close()
		t.Fatal("a kicked player's ticket still opened the relay")
	}
	cancel()
	// a code-only join (C, not invited) waits; the host says no
	snap := A.fl.snapshot()
	A.fl.mu.Lock()
	A.fl.port = snap["port"].(int)
	A.fl.mu.Unlock()
	A.fl.mu.Lock()
	realPort := A.fl.ln.Addr().(*net.TCPAddr).Port
	A.fl.mu.Unlock()
	if err := C.fl.join("127.0.0.1:"+strconv.Itoa(realPort), snap["code"].(string), ""); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 5*time.Second, "C waiting, verified", func() bool {
		ps, _ := A.fl.snapshot()["pending"].([]*fleetPending)
		return len(ps) == 1 && ps[0].Name == oth && ps[0].Ver
	})
	_ = A.fl.answerJoin(A.fl.snapshot()["pending"].([]*fleetPending)[0].ID, false)
	waitFor(t, 5*time.Second, "C told no", func() bool { return C.fl.snapshot()["state"] == "failed" })
	// a new fleet: tickets from the old one don't open it
	inv = inviteTo(B, mem)
	r, _ = B.a.c.Call(map[string]any{"t": "invr", "id": inv["id"], "ok": true})
	t2 := str(r["ticket"])
	A.fl.stop()
	if err := A.fl.hostOpen(0, "Second wing", "", false, true); err != nil {
		t.Fatal(err)
	}
	_ = inviteTo(C, oth) // opens the relay for the new fleet
	time.Sleep(2 * time.Second)
	ctx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if c, err := fnav.DialRelay(ctx, url, t2); err == nil {
		c.Close()
		t.Fatal("a ticket from the last fleet opened the new one")
	}
}

// (12-24) "Hosting fleet" and asking to join: Alice hosts, Bob sees it on her friend card; hidden, he doesn't.
// Bob asks to join, Alice lets him in, and Bob's Ether Link joins by itself (no Auto-invite needed).
func TestFnavAskJoinLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	mk := func(handle string) (*fnavApp, *fleet) {
		g := newGameLog()
		g.st.Handle = handle
		fl := newFleet()
		a := newFnavApp(t.TempDir(), g, fl)
		q := make(chan struct{})
		t.Cleanup(func() { close(q); fl.stop() })
		go a.watch(q)
		return a, fl
	}
	alice, bob := "Aj"+tag, "Bj"+tag
	A, aFleet := mk(alice)
	B, bFleet := mk(bob)
	if err := A.c.Link(fnTestKey(t, "user"), alice); err != nil {
		t.Fatal(err)
	}
	if err := B.c.Link(fnTestKey(t, "user"), bob); err != nil {
		t.Fatal(err)
	}
	if _, err := A.c.Call(map[string]any{"t": "freq", "h": bob}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := B.c.Call(map[string]any{"t": "facc", "h": alice}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(500 * time.Millisecond)
	hostOf := func() map[string]any { f := B.friend(alice); h, _ := f["host"].(map[string]any); return h }
	waitHost := func(want bool) {
		t.Helper()
		for i := 0; i < 60; i++ {
			if (hostOf() != nil) == want {
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("Bob sees Alice hosting: %v, wanted %v", hostOf(), want)
	}
	// not hosting: asking fails
	if err := B.askToJoin(alice); err == nil || !strings.Contains(err.Error(), "NOT_HOSTING") {
		t.Fatalf("ask with no fleet: %v", err)
	}
	if err := aFleet.host(0, "Night ops", alice, false); err != nil {
		t.Fatal(err)
	}
	aFleet.mu.Lock()
	aFleet.pub = "127.0.0.1"
	aFleet.mu.Unlock()
	waitHost(true)
	if h := hostOf(); h["f"] != "Night ops" || h["n"] != float64(1) {
		t.Fatalf("host info: %v", h)
	}
	aFleet.setHideHost(true)
	waitHost(false)
	if err := B.askToJoin(alice); err == nil {
		t.Fatal("asked a host who hides it")
	}
	aFleet.setHideHost(false)
	waitHost(true)
	if err := B.askToJoin(alice); err != nil {
		t.Fatal("ask:", err)
	}
	if err := B.askToJoin(alice); err == nil || !strings.Contains(err.Error(), "WAIT") {
		t.Fatalf("second ask: %v", err)
	}
	var req map[string]any
	for i := 0; i < 50 && req == nil; i++ {
		for _, e := range A.c.Events(0) {
			if e.T == "jreq" {
				req = e.Data
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if req == nil || !strings.EqualFold(str(req["h"]), bob) {
		t.Fatalf("Alice got no ask: %v", A.c.Events(0))
	}
	if err := A.invite(bob, true); err != nil { // Let them in
		t.Fatal("let in:", err)
	}
	for i := 0; i < 80; i++ {
		if m, n := bFleet.fleetMode(); m == "member" && n != "" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if m, n := bFleet.fleetMode(); m != "member" || n != "Night ops" {
		t.Fatalf("Bob didn't join by himself: %s %q / %v", m, n, B.c.Events(0))
	}
	asked := false
	for _, e := range B.c.Events(0) {
		if e.T == "joining" && e.Data["asked"] == true {
			asked = true
		}
	}
	if !asked {
		t.Fatalf("no 'let you in' event: %v", B.c.Events(0))
	}
	if B.askedFor(alice, false) {
		t.Fatal("the ask should be used up")
	}
	// the fleet grew: friends see 2
	for i := 0; i < 60; i++ {
		if h := hostOf(); h != nil && h["n"] == float64(2) {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("size not updated: %v", hostOf())
}

// (12-24) a party made by an invite logs no names, only player ids: friends share theirs through FrontierNav.
// Alice invites Bob in game: Alice's Ether Link knows it's Bob (Host and invite). Bob, joining while Alice hosts,
// gets Request to join.
func TestFnavPartyFormedLive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	t.Setenv("SCC_FN_URL", strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1)+"/v1/ws")
	t.Setenv("SCC_FN_PUB", os.Getenv("FN_TEST_PUB"))
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	mk := func(handle, geid string) (*fnavApp, *gameLog, *fleet) {
		g := newGameLog()
		g.st.Handle, g.st.Geid = handle, geid
		fl := newFleet()
		a := newFnavApp(t.TempDir(), g, fl)
		q := make(chan struct{})
		t.Cleanup(func() { close(q); fl.stop() })
		go a.watch(q)
		return a, g, fl
	}
	alice, bob := "Ap"+tag, "Bp"+tag
	A, aLog, aFleet := mk(alice, "9"+tag+"1")
	B, bLog, _ := mk(bob, "9"+tag+"2")
	if err := A.c.Link(fnTestKey(t, "user"), alice); err != nil {
		t.Fatal(err)
	}
	if err := B.c.Link(fnTestKey(t, "user"), bob); err != nil {
		t.Fatal(err)
	}
	if _, err := A.c.Call(map[string]any{"t": "freq", "h": bob}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := B.c.Call(map[string]any{"t": "facc", "h": alice}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 60; i++ {
		if A.friendByGeid("9"+tag+"2") != nil && B.friendByGeid("9"+tag+"1") != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if A.friendByGeid("9"+tag+"2") == nil {
		t.Fatalf("Alice doesn't know Bob's player id: %v", A.friend(bob))
	}
	feed := func(g *gameLog, lines ...string) {
		g.mu.Lock()
		for _, l := range lines {
			g.st.apply(l)
		}
		g.mu.Unlock()
	}
	ts := func(back time.Duration) string { return time.Now().Add(-back).UTC().Format("2006-01-02T15:04:05.000Z") }
	waitEv := func(a *fnavApp, kind string) map[string]any {
		t.Helper()
		for i := 0; i < 80; i++ {
			for _, e := range a.c.Events(0) {
				if e.T == "party" && e.Data["kind"] == kind {
					return e.Data
				}
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatalf("no party pop-up %s: %v", kind, a.c.Events(0))
		return nil
	}
	// Alice invites Bob (nobody hosting): her log says "You have created party" + markers
	feed(aLog, "<"+ts(5*time.Second)+`> [Notice] <SHUDEvent_OnNotification> Added notification "You have created`,
		"<"+ts(5*time.Second)+`> party: " [1] to queue. New queue size: 1, MissionId: [0]`,
		"<"+ts(5*time.Second)+`> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 1. TrackedEntityId: 9`+tag+`2 [x]`,
		"<"+ts(5*time.Second)+`> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 2. TrackedEntityId: 9`+tag+`1 [x]`)
	if d := waitEv(A, "B"); !strings.EqualFold(str(d["h"]), bob) {
		t.Fatalf("Alice's pop-up is for %v", d["h"])
	}
	// Alice hosts; Bob accepts another invite: his log says "You have joined party"
	if err := aFleet.host(0, "Night ops", alice, false); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 60; i++ {
		if f := B.friend(alice); f != nil && f["host"] != nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	feed(bLog, "<"+ts(5*time.Second)+`> [Notice] <SHUDEvent_OnNotification> Added notification "You have joined`,
		"<"+ts(5*time.Second)+`> party: " [1] to queue. New queue size: 1, MissionId: [0]`,
		"<"+ts(5*time.Second)+`> [Notice] <CPartyMarkerComponent RWES> Streamed in party marker id 3. TrackedEntityId: 9`+tag+`1 [x]`)
	if d := waitEv(B, "J"); !strings.EqualFold(str(d["h"]), alice) || d["fleet"] != "Night ops" {
		t.Fatalf("Bob's pop-up: %v", d)
	}
}

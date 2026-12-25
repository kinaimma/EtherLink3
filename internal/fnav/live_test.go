package fnav

// End-to-end against a local FrontierNav Worker (relay/: npx wrangler dev, with .dev.vars holding test secrets
// and DEV_EMAIL). Skipped unless FN_TEST_URL (http://127.0.0.1:8787) and FN_TEST_PUB (the dev server key) are set.

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type tAdmin struct {
	t      *testing.T
	email  string
	base   string
	cookie string
	secret string
	last   int64
}

func (a *tAdmin) call(op string, body map[string]any) map[string]any {
	a.t.Helper()
	if body == nil {
		body = map[string]any{}
	}
	body["op"] = op
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("POST", a.base+"/admin/api", bytes.NewReader(b))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-FN", "1")
	if a.cookie != "" {
		req.Header.Set("Cookie", a.cookie)
	}
	if a.email != "" {
		req.Header.Set("X-Dev-Email", a.email)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		a.t.Fatal(err)
	}
	defer resp.Body.Close()
	for _, c := range resp.Cookies() {
		if c.Name == "fn_s" {
			a.cookie = "fn_s=" + c.Value
		}
	}
	var out map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&out)
	return out
}

// code: the next unused authenticator code (waits for a new 30 s step when needed)
func (a *tAdmin) code() string {
	key, _ := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(a.secret)
	for {
		ctr := time.Now().Unix() / 30
		if ctr > a.last {
			a.last = ctr
			m := make([]byte, 8)
			binary.BigEndian.PutUint64(m, uint64(ctr))
			h := hmac.New(sha1.New, key)
			h.Write(m)
			s := h.Sum(nil)
			o := s[19] & 15
			v := (uint32(s[o]&127)<<24 | uint32(s[o+1])<<16 | uint32(s[o+2])<<8 | uint32(s[o+3])) % 1000000
			return fmt.Sprintf("%06d", v)
		}
		time.Sleep(time.Second)
	}
}

type mem struct {
	mu sync.Mutex
	id *Identity
}

func (m *mem) load() *Identity { m.mu.Lock(); defer m.mu.Unlock(); return m.id }
func (m *mem) save(id *Identity) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := *id
	m.id = &cp
	return nil
}

func newTC(t *testing.T, handle string, game *bool) (*Client, *mem) {
	pub, _ := b64.DecodeString(os.Getenv("FN_TEST_PUB"))
	st := &mem{}
	c := New(Options{URL: strings.Replace(os.Getenv("FN_TEST_URL"), "http", "ws", 1) + "/v1/ws", ServerPub: pub, App: "3.1.0",
		Handle: func() string { return handle }, InGame: func() bool { return game != nil && *game }, Load: st.load, Save: st.save})
	t.Cleanup(c.Stop)
	return c, st
}

func waitEv(t *testing.T, c *Client, typ string, after int64) Event {
	t.Helper()
	for i := 0; i < 100; i++ {
		for _, e := range c.Events(after) {
			if e.T == typ {
				return e
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("no %s event", typ)
	return Event{}
}

func friends(c *Client) []map[string]any {
	st := c.State()
	me, _ := st["me"].(map[string]any)
	var out []map[string]any
	if fs, ok := me["friends"].([]any); ok {
		for _, f := range fs {
			out = append(out, f.(map[string]any))
		}
	}
	return out
}

func TestLiveFrontierNav(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_PUB") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_PUB (local wrangler dev)")
	}
	ad := &tAdmin{t: t, base: os.Getenv("FN_TEST_URL")}
	h := ad.call("hello", nil)
	keep := os.TempDir() + "/fn_test_totp"
	if h["stage"] == "enroll" {
		ad.secret = strings.ReplaceAll(h["secret"].(string), " ", "")
		_ = os.WriteFile(keep, []byte(ad.secret), 0o600)
	} else {
		b, _ := os.ReadFile(keep)
		ad.secret = string(b)
	}
	ok := false
	for i := 0; i < 3 && !ok; i++ { // a code used by the last run is refused: wait for the next one
		ok = ad.call("login", map[string]any{"code": ad.code()})["ok"] == true
	}
	if !ok {
		t.Fatal("admin login failed")
	}
	tag := fmt.Sprint(time.Now().UnixNano() % 100000)
	k1 := ad.call("createKey", map[string]any{"kind": "user", "label": "alice"})["key"].(string)
	k2 := ad.call("createKey", map[string]any{"kind": "user", "label": "bob2"})["key"].(string)
	gk := ad.call("createKey", map[string]any{"kind": "group", "name": "BTYR" + tag, "admins": []any{map[string]any{"email": "g" + tag + "@test.local", "handle": "Gina" + tag}}})["key"].(string)
	if !KeyLooksValid(k1) || !KeyLooksValid(gk) {
		t.Fatalf("keys %q %q", k1, gk)
	}
	alice, bob, carol := "Alice"+tag, "Bob"+tag, "Carol"+tag
	inGame := false
	A, aSt := newTC(t, alice, nil)
	B, _ := newTC(t, bob, &inGame)
	C, _ := newTC(t, carol, nil)
	if err := A.Link(k1, ""); err != nil {
		t.Fatal("link A:", err)
	}
	if err := B.Link(gk, ""); err != nil {
		t.Fatal("link B:", err)
	}
	if err := C.Link(gk, ""); err != nil {
		t.Fatal("link C:", err)
	}
	// a user key works once
	X, _ := newTC(t, "Mallory"+tag, nil)
	if err := X.Link(k1, ""); err == nil || err.Error() != "KEY_USED" {
		t.Fatalf("reused user key: %v", err)
	}
	// the group shows for group members
	if g := B.State()["me"].(map[string]any)["group"]; g == nil || g.(map[string]any)["name"] != "BTYR"+tag {
		t.Fatalf("group: %v", g)
	}
	// search, request, accept
	r, err := A.Call(map[string]any{"t": "search", "q": strings.ToLower(bob[:5])})
	if err != nil || !strings.Contains(fmt.Sprint(r["list"]), bob) {
		t.Fatalf("search: %v %v", r, err)
	}
	bn := B.State()["evn"].(int64)
	if _, err := A.Call(map[string]any{"t": "freq", "h": bob}); err != nil {
		t.Fatal("freq:", err)
	}
	waitEv(t, B, "freq", bn)
	an := A.State()["evn"].(int64)
	if _, err := B.Call(map[string]any{"t": "facc", "h": alice}); err != nil {
		t.Fatal("facc:", err)
	}
	waitEv(t, A, "facc", an)
	time.Sleep(300 * time.Millisecond)
	fs := friends(A)
	if len(fs) != 1 || fs[0]["h"] != bob || fs[0]["s"] != "online" {
		t.Fatalf("A friends: %v", fs)
	}
	// presence: Bob starts the game
	B.SetInGame(true)
	for i := 0; i < 50 && friends(A)[0]["s"] != "game"; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if friends(A)[0]["s"] != "game" {
		t.Fatalf("presence: %v", friends(A))
	}
	// appear offline
	if _, err := B.Call(map[string]any{"t": "set", "appearOffline": true, "find": "all", "requests": "all"}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 50 && friends(A)[0]["s"] != "off"; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if friends(A)[0]["s"] != "off" {
		t.Fatalf("appear offline: %v", friends(A))
	}
	_, _ = B.Call(map[string]any{"t": "set", "appearOffline": false, "find": "all", "requests": "all"})
	// a sealed invite, Alice → Bob
	f := friends(A)[0]
	bn = B.State()["evn"].(int64)
	payload := map[string]any{"addr": "203.0.113.5", "port": 47220.0, "code": "QX4M", "fp": "ab12"}
	if err := A.Invite(bob, "Demo wing", payload, false, str(f["box"]), str(f["bsig"]), str(f["pub"])); err != nil {
		t.Fatal("invite:", err)
	}
	ev := waitEv(t, B, "inv", bn)
	got, err := B.OpenInvite(str(ev.Data["from"]), str(ev.Data["fpub"]), str(ev.Data["box"]))
	if err != nil || got["to"] != bob || got["auto"] != false || got["exp"] == nil {
		t.Fatalf("open invite: %v %v", got, err)
	}
	for k, v := range payload {
		if fmt.Sprint(got[k]) != fmt.Sprint(v) {
			t.Fatalf("open invite: %s = %v, sent %v", k, got[k], v)
		}
	}
	an = A.State()["evn"].(int64)
	if _, err := B.Call(map[string]any{"t": "invr", "id": ev.Data["id"], "ok": true}); err != nil {
		t.Fatal(err)
	}
	if e := waitEv(t, A, "invr", an); e.Data["ok"] != true {
		t.Fatalf("invr: %v", e)
	}
	// backup code: Alice on a new PC
	code := aSt.load().Backup
	time.Sleep(500 * time.Millisecond)
	A.Stop()
	A2, a2St := newTC(t, alice, nil)
	if err := A2.Restore(code); err != nil {
		t.Fatal("restore:", err)
	}
	if A2.State()["me"].(map[string]any)["handle"] != alice || a2St.load().Acct != aSt.load().Acct || len(friends(A2)) != 1 {
		t.Fatalf("restored: %v", A2.State())
	}
	// group ban: Bob out of BTYR. Bob comes back on a user key; Carol (BTYR via its key) and Bob can't see each other
	st := ad.call("state", nil)
	var bobID, carolID float64
	for _, a := range st["accounts"].([]any) {
		am := a.(map[string]any)
		switch am["handle"] {
		case bob:
			bobID = am["id"].(float64)
		case carol:
			carolID = am["id"].(float64)
		}
	}
	if r := ad.call("gban", map[string]any{"acct": bobID}); r["ok"] != true {
		t.Fatalf("gban: %v", r)
	}
	for i := 0; i < 50 && B.Status() != "needkey"; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if B.Status() != "needkey" {
		t.Fatalf("B after group ban: %s", B.Status())
	}
	if err := B.Link(gk, ""); err == nil || err.Error() != "BANNED" {
		t.Fatalf("banned rejoin: %v", err)
	}
	if err := B.Link(k2, ""); err != nil {
		t.Fatal("B user key:", err)
	}
	if r, _ := C.Call(map[string]any{"t": "search", "q": strings.ToLower(bob[:5])}); strings.Contains(fmt.Sprint(r["list"]), bob) {
		t.Fatalf("Carol still finds Bob: %v", r)
	}
	if _, err := B.Call(map[string]any{"t": "freq", "h": carol}); err == nil {
		t.Fatal("Bob could reach Carol")
	}
	if r, _ := A2.Call(map[string]any{"t": "search", "q": strings.ToLower(bob[:5])}); !strings.Contains(fmt.Sprint(r["list"]), bob) {
		t.Fatalf("Alice (user key) can't find Bob: %v", r)
	}
	_ = carolID
	// block
	if _, err := A2.Call(map[string]any{"t": "block", "h": bob}); err != nil {
		t.Fatal(err)
	}
	if r, _ := B.Call(map[string]any{"t": "search", "q": strings.ToLower(alice[:5])}); strings.Contains(fmt.Sprint(r["list"]), alice) {
		t.Fatalf("blocked but found: %v", r)
	}
	// delete: everything goes
	if _, err := C.Call(map[string]any{"t": "delete"}); err != nil && err.Error() != "disconnected" {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	st = ad.call("state", nil)
	if strings.Contains(fmt.Sprint(st["accounts"]), carol) {
		t.Fatal("Carol still listed after delete")
	}
	// a group admin: sees only BTYR, can't make user keys or touch other groups, regenerate removes every member
	ga := &tAdmin{t: t, base: ad.base, email: "g" + tag + "@test.local"}
	gh := ga.call("hello", nil)
	if gh["stage"] != "enroll" {
		t.Fatalf("group admin hello: %v", gh)
	}
	ga.secret = strings.ReplaceAll(gh["secret"].(string), " ", "")
	if r := ga.call("login", map[string]any{"code": ga.code()}); r["ok"] != true {
		t.Fatalf("group admin login: %v", r)
	}
	gs := ga.call("state", nil)
	if gs["role"] != "group" || len(gs["groups"].([]any)) != 1 || strings.Contains(fmt.Sprint(gs), alice) {
		t.Fatalf("group admin state: %v", gs)
	}
	if r := ga.call("createKey", map[string]any{"kind": "user", "label": "x"}); r["err"] != "NOT_ALLOWED" {
		t.Fatalf("group admin made a user key: %v", r)
	}
	other := ad.call("createKey", map[string]any{"kind": "group", "name": "Other" + tag})
	_ = other
	for _, g := range ad.call("state", nil)["groups"].([]any) {
		gm := g.(map[string]any)
		if gm["name"] == "Other"+tag {
			k := gm["keys"].([]any)[0].(map[string]any)
			if r := ga.call("regenKey", map[string]any{"id": k["id"]}); r["err"] != "NOT_ALLOWED" {
				t.Fatalf("group admin touched another group: %v", r)
			}
		}
	}
	// (12-21 drill, IDOR) the group admin names accounts, keys and groups that aren't theirs by id: all refused
	var aliceID any
	for _, a := range ad.call("state", nil)["accounts"].([]any) {
		if am := a.(map[string]any); am["handle"] == alice {
			aliceID = am["id"]
		}
	}
	for _, op := range []map[string]any{
		{"op": "gban", "acct": aliceID}, {"op": "ban", "acct": aliceID}, {"op": "resetAccountKey", "acct": aliceID},
		{"op": "gunban", "group": 999999, "acct": aliceID}, {"op": "setGroup", "group": gs["groups"].([]any)[0].(map[string]any)["id"], "limit": 50},
		{"op": "createKey", "kind": "group", "name": "Mine"}, {"op": "version", "min": "0"}, {"op": "resetTotp", "email": ad.email},
		{"op": "ownerHandle", "handle": "x"}, {"op": "keep", "acct": aliceID},
	} {
		name := op["op"].(string)
		delete(op, "op")
		if r := ga.call(name, op); r["err"] != "NOT_ALLOWED" {
			t.Fatalf("group admin %s %v: %v", name, op, r)
		}
	}
	if fmt.Sprint(ga.call("state", nil)) != fmt.Sprint(gs) && strings.Contains(fmt.Sprint(ga.call("state", nil)), alice) {
		t.Fatal("group admin sees Alice")
	}
	if r := ga.call("createKey", map[string]any{"kind": "group", "group": gs["groups"].([]any)[0].(map[string]any)["id"]}); r["err"] != "LIMIT" {
		t.Fatalf("key limit: %v", r)
	}
	E, _ := newTC(t, "Eve"+tag, nil)
	if err := E.Link(gk, ""); err != nil {
		t.Fatal("link E:", err)
	}
	gkid := gs["groups"].([]any)[0].(map[string]any)["keys"].([]any)[0].(map[string]any)["id"]
	if r := ga.call("showKey", map[string]any{"id": gkid, "code": ga.code()}); r["key"] != gk {
		t.Fatalf("show key: %v", r)
	}
	nr := ga.call("regenKey", map[string]any{"id": gkid})
	if !KeyLooksValid(str(nr["key"])) {
		t.Fatalf("regen: %v", nr)
	}
	for i := 0; i < 50 && E.Status() != "needkey"; i++ {
		time.Sleep(100 * time.Millisecond)
	}
	if E.Status() != "needkey" {
		t.Fatalf("E after regenerate: %s", E.Status())
	}
	if err := E.Link(gk, ""); err == nil || err.Error() != "KEY_RETIRED" {
		t.Fatalf("old key after regenerate: %v", err)
	}
	if err := E.Link(str(nr["key"]), ""); err != nil {
		t.Fatal("new key:", err)
	}
	// version gate: critical 9.9 refuses this app
	if r := ad.call("version", map[string]any{"min": "9.9", "critical": true}); r["ok"] != true {
		t.Fatalf("version: %v", r)
	}
	D, _ := newTC(t, "Dee"+tag, nil)
	if err := D.Link(k2, ""); err == nil || err.Error() != "UPDATE" {
		t.Fatalf("old app allowed: %v", err)
	}
	ad.call("version", map[string]any{"min": "0", "critical": true})
}

// FN_TEST_LONG=1: stay connected well past the 90 s read limit (the keepalive must keep the link up)
func TestLiveKeepalive(t *testing.T) {
	if os.Getenv("FN_TEST_URL") == "" || os.Getenv("FN_TEST_LONG") == "" {
		t.Skip("set FN_TEST_URL and FN_TEST_LONG")
	}
	ad := &tAdmin{t: t, base: os.Getenv("FN_TEST_URL")}
	ad.call("hello", nil)
	b, _ := os.ReadFile(os.TempDir() + "/fn_test_totp")
	ad.secret = string(b)
	ok := false
	for i := 0; i < 3 && !ok; i++ {
		ok = ad.call("login", map[string]any{"code": ad.code()})["ok"] == true
	}
	if !ok {
		t.Fatal("admin login failed")
	}
	k := ad.call("createKey", map[string]any{"kind": "user", "label": "keepalive"})["key"].(string)
	c, _ := newTC(t, "Kal"+fmt.Sprint(time.Now().UnixNano()%100000), nil)
	if err := c.Link(k, ""); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	for time.Since(start) < 200*time.Second {
		time.Sleep(5 * time.Second)
		if c.Status() != "linked" {
			t.Fatalf("link dropped after %v: %s", time.Since(start).Round(time.Second), c.Status())
		}
	}
}

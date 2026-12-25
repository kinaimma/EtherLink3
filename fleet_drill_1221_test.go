package main

// Fleet host drill (12-21, checklist parts 2D, 3, 5D, 6): the host's port can be open to the internet, so anyone can
// connect. Floods, junk, out-of-order calls, replayed tokens, a deep or huge status, and 32+ joins; the host must keep
// serving its real members, leak nothing between members and not keep goroutines for the junk.

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestFleetHostDrill(t *testing.T) {
	if testing.Short() {
		t.Skip("about 30 s")
	}
	base := runtime.NumGoroutine()
	h := newFleet()
	h.setMe(json.RawMessage(`{"ship":{"name":"Cutlass"}}`), "Host")
	if err := h.host(0, "Drill", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	port, code := snap["port"].(int), snap["code"].(string)
	addr := "127.0.0.1:" + strconv.Itoa(port)
	cl := &http.Client{Timeout: 15 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, MaxIdleConnsPerHost: 64}}
	post := func(path string, body []byte) (int, []byte) {
		r, err := cl.Post("https://"+addr+path, "application/json", bytes.NewReader(body))
		if err != nil {
			return -1, []byte(err.Error())
		}
		defer r.Body.Close()
		b, _ := io.ReadAll(r.Body)
		return r.StatusCode, b
	}
	join := func(name string, status string) (int, string) {
		b, _ := json.Marshal(map[string]any{"code": code, "name": name, "status": json.RawMessage(status)})
		s, d := post("/fleet/join", b)
		var v struct{ Token string }
		_ = json.Unmarshal(d, &v)
		return s, v.Token
	}

	// a real member, who must keep working through all of it
	m := newFleet()
	m.setMe(json.RawMessage(`{"ship":{"name":"Gladius"},"secret":"wing-private"}`), "Wing")
	if err := m.join(addr, code, "Wing"); err != nil {
		t.Fatal(err)
	}
	defer m.stop()

	// 1. 600 connections that never finish a handshake, and 200 that do TLS and then say nothing
	var raw []net.Conn
	for i := 0; i < 600; i++ {
		if c, err := net.Dial("tcp", addr); err == nil {
			raw = append(raw, c)
		}
	}
	for i := 0; i < 200; i++ {
		if c, err := tls.Dial("tcp", addr, &tls.Config{InsecureSkipVerify: true}); err == nil {
			raw = append(raw, c)
		}
	}
	if s, _ := post("/fleet/sync", []byte(`{"token":"x"}`)); s != 401 {
		t.Fatalf("host stopped answering under 800 idle connections: %d", s)
	}

	// 2. junk to every route: no crash, no 5xx
	junk := [][]byte{nil, []byte("null"), []byte("[]"), []byte("{"), []byte(`{"token":123}`), []byte(`{"code":null}`),
		[]byte(strings.Repeat(`{"a":`, 20000) + "1" + strings.Repeat("}", 20000)), bytes.Repeat([]byte("A"), 2<<20)}
	for _, p := range []string{"/fleet/join", "/fleet/sync", "/fleet/leave", "/fleet/squad", "/fleet/live", "/fleet/nope"} {
		for _, j := range junk {
			if s, d := post(p, j); s >= 500 || s == -1 {
				t.Errorf("%s with %d bytes of junk: %d %.80s", p, len(j), s, d)
			}
		}
		for _, meth := range []string{"GET", "PUT", "DELETE"} {
			req, _ := http.NewRequest(meth, "https://"+addr+p, nil)
			if r, err := cl.Do(req); err == nil {
				if r.StatusCode >= 500 {
					t.Errorf("%s %s: %d", meth, p, r.StatusCode)
				}
				r.Body.Close()
			}
		}
	}

	// 3. a status 1000 levels deep and one just over the cap: kept small or refused, never stored whole
	deep := strings.Repeat(`{"a":`, 1000) + `"x"` + strings.Repeat("}", 1000)
	if s, tok := join("Deep", deep); s == 200 {
		b, _ := json.Marshal(h.snapshot()["fleet"])
		if len(b) > 200<<10 {
			t.Errorf("a deep status made the fleet %d bytes", len(b))
		}
		_, _ = post("/fleet/leave", []byte(`{"token":"`+tok+`"}`))
	}

	// 4. out of order and replays: sync before join, leave twice, sync after leave, an old token after a kick
	if s, _ := post("/fleet/sync", []byte(`{"token":"","status":{}}`)); s != 401 {
		t.Errorf("sync without joining: %d", s)
	}
	s, tok := join("Rex", `{"ship":{"name":"Arrow"}}`)
	if s != 200 || tok == "" {
		t.Fatalf("join: %d", s)
	}
	_, _ = post("/fleet/leave", []byte(`{"token":"`+tok+`"}`))
	_, _ = post("/fleet/leave", []byte(`{"token":"`+tok+`"}`))
	if s, _ := post("/fleet/sync", []byte(`{"token":"`+tok+`","status":{}}`)); s != 401 {
		t.Errorf("a token still worked after leaving: %d", s)
	}
	_, tok2 := join("Kicked", `{}`)
	var kid string
	for _, x := range h.snapshot()["fleet"].(*fleetView).Members {
		if x.Name == "Kicked" {
			kid = x.ID
		}
	}
	h.kick(kid)
	if s, _ := post("/fleet/sync", []byte(`{"token":"`+tok2+`","status":{}}`)); s != 401 {
		t.Errorf("a kicked member's token still worked: %d", s)
	}
	code = h.snapshot()["code"].(string) // a kick makes a new code (12-21)

	// 5. 40 joins at once: at most 32 members, the real one stays
	var wg sync.WaitGroup
	var mu sync.Mutex
	var toks []string
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if s, tk := join(fmt.Sprintf("Bot%02d", i), `{"v":999,"future":"field"}`); s == 200 {
				mu.Lock()
				toks = append(toks, tk)
				mu.Unlock()
			}
		}(i)
	}
	wg.Wait()
	v := h.snapshot()["fleet"].(*fleetView)
	if len(v.Members) > fleetMaxMembers {
		t.Errorf("%d members (cap %d)", len(v.Members), fleetMaxMembers)
	}
	// 6. what one member gets never holds another's token
	if len(toks) > 0 {
		_, d := post("/fleet/sync", []byte(`{"token":"`+toks[0]+`","status":{}}`))
		for _, other := range toks[1:] {
			if strings.Contains(string(d), other) {
				t.Fatal("a member's sync answer holds another member's token")
			}
		}
	}
	for _, tk := range toks {
		_, _ = post("/fleet/leave", []byte(`{"token":"`+tk+`"}`))
	}

	// the real member is still in and still live
	time.Sleep(2 * time.Second)
	if st := m.snapshot()["state"]; st != "live" {
		t.Errorf("the real member's link: %v (%v)", st, m.snapshot()["error"])
	}

	// the junk connections are let go
	for _, c := range raw {
		c.Close()
	}
	cl.CloseIdleConnections()
	m.stop()
	h.stop()
	deadline := time.Now().Add(15 * time.Second)
	for runtime.NumGoroutine() > base+8 && time.Now().Before(deadline) {
		time.Sleep(200 * time.Millisecond)
	}
	if n := runtime.NumGoroutine(); n > base+8 {
		buf := make([]byte, 1<<16)
		t.Errorf("%d goroutines left (started with %d):\n%s", n, base, buf[:runtime.Stack(buf, true)])
	}
}

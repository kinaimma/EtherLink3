package main

// Regression tests for the stress test of 12-20: wrong join codes from many addresses, a double click on Host,
// and the phone link's connection cap.

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestFleetFailKey(t *testing.T) {
	if failKey("203.0.113.7") != "203.0.113.7" {
		t.Fatal("IPv4 counts by address")
	}
	a, b := failKey("2001:db8:1:2:aaaa::1"), failKey("2001:db8:1:2:ffff:1:2:3")
	if a != b || a != "2001:db8:1:2::/64" {
		t.Fatalf("one /64: %q %q", a, b)
	}
	if failKey("2001:db8:1:3::1") == a {
		t.Fatal("another /64 counts apart")
	}
}

func TestFleetJoinFailBudget(t *testing.T) {
	h := newFleet()
	if err := h.host(0, "F", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	h.mu.Lock()
	code := h.code
	h.mu.Unlock()
	wrong := "000000"
	if code == wrong {
		wrong = "000001"
	}
	try := func(ip, c string) int {
		r := httptest.NewRequest(http.MethodPost, "/fleet/join", strings.NewReader(`{"code":"`+c+`","name":"x"}`))
		r.RemoteAddr = net.JoinHostPort(ip, "5000")
		w := httptest.NewRecorder()
		h.srvJoin(w, r)
		return w.Code
	}
	// one /64, many addresses: still one address's five tries
	for i := 0; i < fleetMaxFails; i++ {
		try("2001:db8::"+strconv.Itoa(i+1), wrong)
	}
	if c := try("2001:db8::99", wrong); c != http.StatusTooManyRequests {
		t.Fatalf("the sixth wrong code from one /64: %d", c)
	}
	// many networks: the fleet's budget runs out, the code changes and joining pauses
	for i := fleetMaxFails; i < fleetFleetFails; i++ {
		try("198.51.100."+strconv.Itoa(i), wrong)
	}
	h.mu.Lock()
	changed, paused := h.code != code, time.Now().Before(h.pauseTo)
	newCode := h.code
	h.mu.Unlock()
	if !changed || !paused {
		t.Fatalf("after %d wrong codes: code changed=%v paused=%v", fleetFleetFails, changed, paused)
	}
	if c := try("192.0.2.1", newCode); c != http.StatusTooManyRequests {
		t.Fatalf("joining while paused: %d", c)
	}
}

func TestFleetDoubleHost(t *testing.T) {
	h := newFleet()
	defer h.stop()
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { errs <- h.host(0, "F", "Host", false) }()
	}
	if e1, e2 := <-errs, <-errs; e1 != nil || e2 != nil {
		t.Fatalf("two clicks on Host: %v / %v", e1, e2)
	}
}

func TestCompanionConnCap(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cl := &capListener{Listener: ln, sem: make(chan struct{}, 2)}
	defer cl.Close()
	got := make(chan net.Conn, 4)
	go func() {
		for {
			c, err := cl.Accept()
			if err != nil {
				return
			}
			got <- c
		}
	}()
	var dialed []net.Conn
	for i := 0; i < 3; i++ {
		c, err := net.Dial("tcp", ln.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		dialed = append(dialed, c)
		defer c.Close()
	}
	a, b := <-got, <-got
	select {
	case <-got:
		t.Fatal("a third connection over the cap of 2")
	case <-time.After(300 * time.Millisecond):
	}
	_ = dialed[2].SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := dialed[2].Read(make([]byte, 1)); err == nil {
		t.Fatal("the connection over the cap stayed open")
	}
	a.Close()
	c, err := net.Dial("tcp", ln.Addr().String()) // a slot is free again
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	select {
	case x := <-got:
		x.Close()
	case <-time.After(2 * time.Second):
		t.Fatal("a closed connection didn't free its slot")
	}
	b.Close()
}

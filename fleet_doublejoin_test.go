package main

import (
	"encoding/json"
	"strconv"
	"sync"
	"testing"
	"time"
)

func TestFleetDoubleJoin(t *testing.T) {
	h := newFleet()
	if err := h.host(0, "F", "Host", false); err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	snap := h.snapshot()
	addr := "127.0.0.1:" + strconv.Itoa(snap["port"].(int))
	code := snap["code"].(string)
	m := newFleet()
	m.setMe(json.RawMessage(`{"ship":"x"}`), "Wing")
	var wg sync.WaitGroup
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); t.Log(m.join(addr, code, "Wing")) }()
	}
	wg.Wait()
	time.Sleep(2 * time.Second)
	hv := h.snapshot()["fleet"].(*fleetView)
	for _, x := range hv.Members {
		t.Logf("host sees %s %q", x.ID, x.Name)
	}
	if len(hv.Members) != 2 {
		t.Errorf("host has %d members for one member app", len(hv.Members))
	}
	m.stop()
	time.Sleep(500 * time.Millisecond)
	hv = h.snapshot()["fleet"].(*fleetView)
	t.Logf("after the member left, host still lists %d members", len(hv.Members))
}

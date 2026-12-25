package main

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"sccompanion/internal/fakesc"
)

// startFakeGame: the fake 5.0 telemetry server on a free port, and Ether Link's telemetry connected to it.
func startFakeGame(t *testing.T, g *fakesc.Game) *telemetry {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = g.Serve(ln) }()
	t.Cleanup(func() { _ = ln.Close() })
	te := newTelemetry()
	te.setEnabled(true, ln.Addr().String())
	t.Cleanup(func() { te.setEnabled(false, "") })
	deadline := time.Now().Add(5 * time.Second)
	for {
		te.mu.Lock()
		st := te.status
		te.mu.Unlock()
		if st == "live" || (g.NoActions && st == "waiting") {
			return te
		}
		if time.Now().After(deadline) {
			t.Fatalf("telemetry never went live: %s", st)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// pairedPhone: a running phone link with one paired phone; do calls it with the phone's token.
func pairedPhone(t *testing.T, te *telemetry) (c *companion, id string, do func(method, path, body string) (int, map[string]any)) {
	c = newCompanion(t.TempDir(), newFleet(), te, nil)
	port := freePort(t)
	compAPI(c, fmt.Sprintf(`{"action":"enable","port":%d}`, port))
	t.Cleanup(c.stop)
	hc := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}, Timeout: 10 * time.Second}
	base := fmt.Sprintf("https://127.0.0.1:%d/companion/v1/", port)
	tok := ""
	do = func(method, path, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, base+path, strings.NewReader(body))
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		res, err := hc.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	pcode := compAPI(c, `{"action":"pair"}`)["code"].(string)
	_, pr := do("POST", "pair", `{"code":"`+pcode+`","device":"Tablet"}`)
	tok, id = pr["token"].(string), pr["id"].(string)
	return c, id, do
}

func vehicleGear(snap map[string]any) string {
	v, _ := snap["vehicle"].(map[string]any)
	f, _ := v["flight"].(map[string]any)
	s, _ := f["state"].(map[string]any)
	g, _ := s["gear"].(string)
	return g
}

func TestPhoneActions(t *testing.T) {
	g := fakesc.New()
	te := startFakeGame(t, g)
	c, id, do := pairedPhone(t, te)

	// off by default: the list is readable, running one isn't
	code, al := do("GET", "actions", "")
	if code != 200 || al["allowed"] != false || al["ready"] != "ready" || len(al["actions"].([]any)) != len(fakesc.Actions) {
		t.Fatalf("actions %d %v", code, al)
	}
	if code, _ := do("POST", "action", `{"name":"v_lights"}`); code != http.StatusForbidden {
		t.Fatalf("an action ran without permission: %d", code)
	}
	_, snap := do("GET", "snapshot", "")
	if ctl, _ := snap["control"].(map[string]any); ctl["allowed"] != false || ctl["ready"] != "ready" {
		t.Fatalf("control %v", snap["control"])
	}
	if vehicleGear(snap) != "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED" {
		t.Fatalf("vehicle not in the snapshot: %v", snap["vehicle"])
	}

	st := compAPI(c, `{"action":"allow","id":"`+id+`","on":true}`)
	if d := st["devices"].([]any)[0].(map[string]any); d["actions"] != true {
		t.Fatalf("allow: %v", d)
	}
	if code, r := do("POST", "action", `{"name":"v_lights"}`); code != 200 || r["status"] != "OK" {
		t.Fatalf("lights %d %v", code, r)
	}
	time.Sleep(150 * time.Millisecond)
	// the game's own answers come back as they are
	if code, r := do("POST", "action", `{"name":"v_toggle_landing_system"}`); code != 200 || r["status"] != "FAILED" || r["message"] == "" {
		t.Fatalf("gear while landed %d %v", code, r)
	}
	time.Sleep(150 * time.Millisecond)
	g.TakeOff()
	if code, r := do("POST", "action", `{"name":"v_toggle_landing_system"}`); code != 200 || r["status"] != "OK" {
		t.Fatalf("gear %d %v", code, r)
	}
	deadline := time.Now().Add(4 * time.Second)
	for vehicleGear(snap) != "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED" {
		if time.Now().After(deadline) {
			t.Fatalf("gear never came up: %v", vehicleGear(snap))
		}
		time.Sleep(100 * time.Millisecond)
		_, snap = do("GET", "snapshot", "")
	}
	if v := snap["vehicle"].(map[string]any); v["lights_enabled"] != true {
		t.Fatalf("lights not on in the snapshot: %v", v)
	}

	// only what the game offers; dangerous ones need the confirmation
	if code, _ := do("POST", "action", `{"name":"v_ifcs_throttle_swap_mode"}`); code != http.StatusNotFound {
		t.Fatalf("an unlisted action: %d", code)
	}
	if code, _ := do("POST", "action", `{"name":"v_self_destruct","holdMs":3000}`); code != http.StatusPreconditionRequired {
		t.Fatalf("self-destruct without confirm: %d", code)
	}
	if code, r := do("POST", "action", `{"name":"v_self_destruct","holdMs":99999,"confirm":true}`); code != 200 || r["status"] != "OK" {
		t.Fatalf("self-destruct %d %v", code, r)
	}
	time.Sleep(150 * time.Millisecond)
	// a hold on an action that can't be held is sent as a press
	if code, r := do("POST", "action", `{"name":"v_lights","holdMs":800}`); code != 200 || r["status"] != "OK" {
		t.Fatalf("held lights %d %v", code, r)
	}
	// one at a time, 100 ms apart
	if code, _ := do("POST", "action", `{"name":"v_lights"}`); code != http.StatusTooManyRequests {
		t.Fatalf("no gap between actions: %d", code)
	}
	want := []string{"v_lights", "v_toggle_landing_system", "v_toggle_landing_system", "v_self_destruct:10000", "v_lights"}
	if fmt.Sprint(g.Triggered()) != fmt.Sprint(want) {
		t.Fatalf("the game got %v, want %v", g.Triggered(), want)
	}
	st = compAPI(c, "")
	acts := st["acts"].([]any)
	if len(acts) != 5 || acts[3].(map[string]any)["name"] != "v_self_destruct" || acts[3].(map[string]any)["device"] != "Tablet" {
		t.Fatalf("recent actions: %v", acts)
	}

	// out of the seat: the game says MAP_INACTIVE
	g.SetSeated(false)
	time.Sleep(150 * time.Millisecond)
	if code, r := do("POST", "action", `{"name":"v_horn"}`); code != 200 || r["status"] != "MAP_INACTIVE" {
		t.Fatalf("on foot %d %v", code, r)
	}

	// taking the permission back stops it at once
	compAPI(c, `{"action":"allow","id":"`+id+`","on":false}`)
	time.Sleep(150 * time.Millisecond)
	if code, _ := do("POST", "action", `{"name":"v_horn"}`); code != http.StatusForbidden {
		t.Fatalf("after disallow: %d", code)
	}
}

func TestPhoneActionsOldGame(t *testing.T) {
	g := fakesc.New()
	g.NoActions = true
	te := startFakeGame(t, g)
	c, id, do := pairedPhone(t, te)
	compAPI(c, `{"action":"allow","id":"`+id+`","on":true}`)
	code, al := do("GET", "actions", "")
	if code != 200 || !strings.Contains(fmt.Sprint(al["error"]), "5.0") || len(al["actions"].([]any)) != 0 || al["ready"] != "unsupported" {
		t.Fatalf("4.x actions %d %v", code, al)
	}
	if code, _ := do("POST", "action", `{"name":"v_lights"}`); code != http.StatusConflict {
		t.Fatalf("4.x action: %d", code)
	}
}

func TestPhoneActionsNoTelemetry(t *testing.T) {
	c, id, do := pairedPhone(t, newTelemetry())
	compAPI(c, `{"action":"allow","id":"`+id+`","on":true}`)
	if code, al := do("GET", "actions", ""); code != 200 || al["ready"] != "telemetry-off" {
		t.Fatalf("actions %d %v", code, al)
	}
	if code, _ := do("POST", "action", `{"name":"v_lights"}`); code != http.StatusConflict {
		t.Fatalf("action with telemetry off: %d", code)
	}
}

func TestEncodeTrigger(t *testing.T) {
	b := encodeTrigger("v_lights", 0)
	if fmt.Sprintf("%x", b) != "0a08765f6c6967687473" {
		t.Fatalf("%x", b)
	}
	if b := encodeTrigger("v_horn", 300); fmt.Sprintf("%x", b[len(b)-3:]) != "10ac02" {
		t.Fatalf("%x", b)
	}
}

package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Only the lights test can be sent from Raw data; every other game input needs KinaImma's approval first.
func TestTeleToolsOnlyLights(t *testing.T) {
	x := newTeleTools(newTelemetry(), t.TempDir())
	for _, c := range []struct {
		body string
		code int
	}{
		{`{"name":"v_power_toggle"}`, 403},
		{`{"name":"v_weapon_staggered_fire_on"}`, 403}, // an Interlink switch, not a Raw data test
		{`{"name":"v_self_destruct"}`, 403},
		{`{"name":"v_lights","delayMs":20000}`, 400},
	} {
		w := httptest.NewRecorder()
		x.handleTest(w, httptest.NewRequest(http.MethodPost, "/api/telemetry/test", strings.NewReader(c.body)))
		if w.Code != c.code {
			t.Errorf("%s: got %d, want %d", c.body, w.Code, c.code)
		}
	}
}

func TestFlattenFrame(t *testing.T) {
	out := map[string]any{}
	flattenFrame(map[string]any{"vehicle": map[string]any{"state": map[string]any{"lights_enabled": true}}, "l": []any{1.0, "a"}}, "", out)
	if out["vehicle.state.lights_enabled"] != true || out["l.1"] != "a" || len(out) != 3 {
		t.Fatalf("flatten: %v", out)
	}
}

// Interlink can only send the approved Flight and MFD actions.
func TestDeckActionsAllowList(t *testing.T) {
	x := &deckActs{t: newTelemetry()}
	for _, c := range []struct {
		body string
		code int
	}{
		{`{"name":"v_self_destruct"}`, 403},
		{`{"name":"v_eject"}`, 403},
		{`{"name":"v_power_toggle"}`, 403},
		{`{"name":"v_emergency_exit"}`, 403},
		{`{"name":"v_ifcs_stability_toggle"}`, 403},
		{`{"name":"v_set_refuel_mode"}`, 403},
		{`{"name":"v_weapon_staggered_fire_on"}`, 409},
		{`{"name":"v_set_mining_mode"}`, 409},
		{`{"name":"v_lights_on"}`, 409}, // allowed, but telemetry isn't connected
	} {
		w := httptest.NewRecorder()
		x.handle(w, httptest.NewRequest(http.MethodPost, "/api/telemetry/action", strings.NewReader(c.body)))
		if w.Code != c.code {
			t.Errorf("%s: got %d, want %d", c.body, w.Code, c.code)
		}
	}
}

package main

// Interlink switches (approved by KinaImma 2026-12-19): Flight page (12:31) power, master mode, gear, lights, VTOL, flight
// assists, doors and flight ready; MFD (15:45) IFCS assists, light amp, advanced HUD, gimbals and pip settings, operator
// modes. Sent through the game's own telemetry API (TriggerGameAction). No key presses: the game runs
// the action by name, whichever window is in front (tested 12-19). Only the names in deckActions can be sent from
// Interlink; anything else needs KinaImma's approval first. The page shows a switch's new state only when telemetry
// confirms it, so a switch never shows something the ship isn't doing.

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// the approved Interlink actions (Flight page and MFD, 12-19)
var deckActions = map[string]bool{
	// power: the four groups the game can switch (12 actions in 5.0, set on / off so a late click can't flip it back)
	"v_power_set_on": true, "v_power_set_off": true,
	"v_power_set_weapons_on": true, "v_power_set_weapons_off": true,
	"v_power_set_thrusters_on": true, "v_power_set_thrusters_off": true,
	"v_power_set_shields_on": true, "v_power_set_shields_off": true,
	// flight
	"v_master_mode_set_nav": true, "v_master_mode_set_scm": true,
	"v_deploy_landing_system": true, "v_retract_landing_system": true,
	"v_lights_on": true, "v_lights_off": true,
	"v_vtol_on": true, "v_vtol_off": true,
	"v_ifcs_vector_decoupling_on": true, "v_ifcs_vector_decoupling_off": true,
	"v_ifcs_toggle_esp": true,
	"v_ifcs_gsafe_on":   true, "v_ifcs_gsafe_off": true,
	"v_open_all_doors": true, "v_close_all_doors": true, "v_lock_all_doors": true, "v_unlock_all_doors": true,
	"v_flightready": true,
	// MFD (approved 15:45): set on / off, never a toggle, so a late click can't flip it back
	"v_ifcs_gravity_compensation_on": true, "v_ifcs_gravity_compensation_off": true,
	"v_ifcs_proximity_assist_on": true, "v_ifcs_proximity_assist_off": true,
	"v_ifcs_speed_limiter_on": true, "v_ifcs_speed_limiter_off": true,
	"v_ifcs_stability_on": true, "v_ifcs_stability_off": true,
	"v_ifcs_wind_compensation_on": true, "v_ifcs_wind_compensation_off": true,
	"v_light_amplification_on": true, "v_light_amplification_off": true,
	"v_flight_advanced_hud_on": true, "v_flight_advanced_hud_off": true,
	"v_weapon_gimbals_state_set_locked": true, "v_weapon_gimbals_state_set_unlocked": true,
	"v_weapon_pip_fade_on": true, "v_weapon_pip_fade_off": true,
	"v_weapon_staggered_fire_on": true, "v_weapon_staggered_fire_off": true,
	"v_weapon_pip_prec_line_on": true, "v_weapon_pip_prec_line_off": true,
	"v_weapon_pip_set_lead": true, "v_weapon_pip_set_lag": true,
	"v_weapon_pip_combination_type_set_single": true, "v_weapon_pip_combination_type_set_combined_weapon_group": true,
	"v_set_flight_mode": true, "v_set_guns_mode": true, "v_set_quantum_mode": true,
	"v_set_scan_mode": true, "v_set_mining_mode": true, "v_set_salvage_mode": true,
	// never: v_self_destruct, v_eject, v_emergency_exit
}

// Stream Deck only (approved by KinaImma 2026-12-21 11:35): the hangar request and the speed limiter's up / down.
// Interlink doesn't offer them. The value is the longest hold the deck may ask for (0: a press only); the game lists
// the limiter's up / down as holdable, so holding the key keeps stepping.
var deckOnlyActions = map[string]int{
	"v_atc_request":             0,
	"v_ifcs_speed_limiter_up":   3000,
	"v_ifcs_speed_limiter_down": 3000,
}

const deckActGap = 120 * time.Millisecond

type deckActs struct {
	t    *telemetry
	mu   sync.Mutex
	busy bool
	at   time.Time
}

// POST {name}: runs one approved action; answers {status, message} with the game's own status (OK, MAP_INACTIVE, …).
func (x *deckActs) handle(w http.ResponseWriter, r *http.Request) { x.run(w, r, nil) }

// run: the approved list plus `more` (the Stream Deck's own names, with the longest hold each may ask for).
func (x *deckActs) run(w http.ResponseWriter, r *http.Request, more map[string]int) {
	var req struct {
		Name   string `json:"name"`
		HoldMs int    `json:"holdMs"`
	}
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", 405)
		return
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
		http.Error(w, "bad request", 400)
		return
	}
	maxHold, extra := more[req.Name]
	if !deckActions[req.Name] && !extra {
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Interlink can't send that action."})
		return
	}
	hold := 0
	if extra && req.HoldMs > 0 {
		hold = min(req.HoldMs, maxHold)
	}
	if x.t.actionReady() != "ready" {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": "Interlink isn't connected to the game's telemetry."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	acts, err := x.t.gameActions(ctx)
	if err != nil {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	found := false
	for _, a := range acts {
		if a.Name == req.Name {
			found = true
			break
		}
	}
	if !found {
		writeJSONTo(w, http.StatusNotFound, map[string]string{"error": "Your game doesn't offer this action. Check that Game Telemetry Actions is set to Yes in the game's options."})
		return
	}
	x.mu.Lock()
	if x.busy || time.Since(x.at) < deckActGap {
		x.mu.Unlock()
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "One switch at a time."})
		return
	}
	x.busy, x.at = true, time.Now()
	x.mu.Unlock()
	status, msg, err := x.t.triggerAction(ctx, req.Name, uint32(hold))
	x.mu.Lock()
	x.busy = false
	x.mu.Unlock()
	if err != nil {
		writeJSONTo(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, map[string]any{"status": status, "message": msg})
}

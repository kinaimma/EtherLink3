package main

// Game actions from a paired phone (see companion.go's header and telemetry_actions.go).

import (
	"context"
	"log"
	"net/http"
	"time"
)

const phoneActGap = 100 * time.Millisecond // per phone, between two actions

// allowed: whether phone id may run game actions.
func (c *companion) allowed(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, d := range c.cfg.Devices {
		if d.ID == id {
			return d.Actions
		}
	}
	return false
}

func (c *companion) srvActions(w http.ResponseWriter, r *http.Request) {
	d := c.device(r)
	if d == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "This phone isn't linked."})
		return
	}
	out := map[string]any{"allowed": c.allowed(d.ID), "actions": []gameAction{}}
	if c.tele == nil {
		out["ready"] = "telemetry-off"
		writeJSONTo(w, http.StatusOK, out)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	acts, err := c.tele.gameActions(ctx)
	if err != nil {
		out["error"] = err.Error()
	} else if acts != nil {
		out["actions"] = acts
	}
	out["ready"] = c.tele.actionReady()
	writeJSONTo(w, http.StatusOK, out)
}

func (c *companion) srvAction(w http.ResponseWriter, r *http.Request) {
	d := c.device(r)
	if d == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "This phone isn't linked."})
		return
	}
	var req struct {
		Name    string `json:"name"`
		HoldMs  int    `json:"holdMs"`
		Confirm bool   `json:"confirm"`
	}
	if r.Method != http.MethodPost || !readJSON(w, r, 1<<10, &req) {
		return
	}
	if !c.allowed(d.ID) {
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "This phone isn't allowed to run game actions. Allow it in Ether Link: Systems → Phone link."})
		return
	}
	if c.tele == nil || c.tele.actionReady() != "ready" {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": "Ether Link isn't connected to the game's telemetry."})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()
	acts, err := c.tele.gameActions(ctx)
	if err != nil {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	var act *gameAction
	for i := range acts {
		if acts[i].Name == req.Name {
			act = &acts[i]
			break
		}
	}
	if act == nil {
		writeJSONTo(w, http.StatusNotFound, map[string]string{"error": "The game doesn't offer that action."})
		return
	}
	if act.Danger && !req.Confirm {
		writeJSONTo(w, http.StatusPreconditionRequired, map[string]string{"error": "This action needs the slide-and-hold confirmation."})
		return
	}
	hold := uint32(min(maxHoldMs, max(0, req.HoldMs)))
	if hold > 0 && !act.Holdable {
		hold = 0 // a press, as the game takes it
	}
	c.mu.Lock()
	if c.actBusy[d.ID] || time.Since(c.actAt[d.ID]) < phoneActGap {
		c.mu.Unlock()
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too fast: one action at a time."})
		return
	}
	c.actBusy[d.ID], c.actAt[d.ID] = true, time.Now()
	name := d.Name
	c.mu.Unlock()

	status, msg, err := c.tele.triggerAction(ctx, act.Name, hold)

	c.mu.Lock()
	delete(c.actBusy, d.ID)
	rec := phoneAct{At: nowMs(), Device: name, Name: act.Name, Hold: hold, Status: status}
	if err != nil {
		rec.Status = "ERROR"
	}
	c.acts = append(c.acts, rec)
	if len(c.acts) > 20 {
		c.acts = append([]phoneAct(nil), c.acts[len(c.acts)-20:]...)
	}
	c.mu.Unlock()
	if act.Danger {
		log.Printf("phone link: %s ran %s (%s)", name, act.Name, rec.Status)
	}
	if err != nil {
		writeJSONTo(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSONTo(w, http.StatusOK, map[string]any{"status": status, "message": msg})
}

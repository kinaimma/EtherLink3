package main

// Game actions (Star Citizen 5.0+): the game's own telemetry API can run a named action (TriggerGameAction) from the
// list it offers (ListTriggerableActions). This is how a paired phone or tablet toggles flight systems: no key
// presses, no game input, nothing changed on disk. The game decides what it accepts and answers with a status
// (OK, RATE_LIMITED, MAP_INACTIVE, …), which is passed back as it is.
//
// Only a phone the player has allowed (Systems → Phone link) can send actions (companion.go), and only names the
// game listed. Self-destruct and eject also need the phone's slide-and-hold confirmation.

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type gameAction struct {
	Name     string `json:"name"`
	Category string `json:"category,omitempty"`
	Holdable bool   `json:"holdable,omitempty"`
	Danger   bool   `json:"danger,omitempty"`
}

// actions that need a deliberate confirmation on the phone (slide, then hold)
var dangerActions = map[string]bool{"v_self_destruct": true, "v_eject": true, "v_eject_cinematic": true}

const maxHoldMs = 10000

var errNoTelemetry = errors.New("telemetry isn't connected to the game")

// pbAppendVarint / pbAppendString / pbAppendUint: the little protobuf encoding TriggerGameActionRequest needs.
func pbAppendVarint(b []byte, v uint64) []byte {
	for v >= 0x80 {
		b = append(b, byte(v)|0x80)
		v >>= 7
	}
	return append(b, byte(v))
}

func pbAppendString(b []byte, field int, s string) []byte {
	b = pbAppendVarint(b, uint64(field)<<3|2)
	b = pbAppendVarint(b, uint64(len(s)))
	return append(b, s...)
}

func pbAppendUint(b []byte, field int, v uint64) []byte {
	b = pbAppendVarint(b, uint64(field)<<3)
	return pbAppendVarint(b, v)
}

// encodeTrigger: TriggerGameActionRequest{action_name = 1; optional uint32 hold_ms = 2}.
func encodeTrigger(name string, holdMs uint32) []byte {
	b := pbAppendString(nil, 1, name)
	if holdMs > 0 {
		b = pbAppendUint(b, 2, uint64(holdMs))
	}
	return b
}

// unary: one gRPC call and its decoded answer.
func (t *telemetry) unary(ctx context.Context, method string, msg []byte, answer string) (map[string]any, error) {
	t.mu.Lock()
	addr, live := t.addr, t.enabled && (t.status == "live" || t.status == "waiting")
	t.mu.Unlock()
	if !live {
		return nil, errNoTelemetry
	}
	resp, err := t.client.Do(t.newRequest(ctx, addr, method, msg))
	if err != nil {
		return nil, errors.New(friendlyTeleErr(err))
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the game answered HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20)) // to the end, so the trailers are in
	if err != nil {
		return nil, err
	}
	if err := grpcError(resp); err != nil {
		if strings.HasPrefix(err.Error(), "gRPC status 12 ") { // UNIMPLEMENTED
			return nil, errors.New("this game build can't run actions (Star Citizen 5.0 or newer)")
		}
		return nil, err
	}
	if len(body) < 5 {
		return map[string]any{}, nil // an empty message
	}
	if body[0] != 0 {
		return nil, errors.New("compressed gRPC messages are not supported")
	}
	n := binary.BigEndian.Uint32(body[1:5])
	if int(n) > len(body)-5 {
		return nil, io.ErrUnexpectedEOF
	}
	return decodeMessage(answer, body[5:5+n])
}

// gameActions: the actions the game offers, asked once per telemetry connection (again after a minute when the
// answer was an error, so a game that finishes loading is picked up).
func (t *telemetry) gameActions(ctx context.Context) ([]gameAction, error) {
	t.mu.Lock()
	conn := t.connected
	if !conn.IsZero() && conn.Equal(t.actsConn) && (t.actsErr == "" || time.Since(t.actsAt) < time.Minute) {
		acts, msg := t.acts, t.actsErr
		t.mu.Unlock()
		if msg != "" {
			return nil, errors.New(msg)
		}
		return acts, nil
	}
	t.mu.Unlock()
	m, err := t.unary(ctx, "ListTriggerableActions", nil, "ListTriggerableActionsResponse")
	var acts []gameAction
	if err == nil {
		list, _ := m["actions"].([]any)
		for _, x := range list {
			a, _ := x.(map[string]any)
			name, _ := a["action_name"].(string)
			if name == "" {
				continue
			}
			cat, _ := a["category"].(string)
			hold, _ := a["holdable"].(bool)
			acts = append(acts, gameAction{Name: name, Category: cat, Holdable: hold, Danger: dangerActions[name]})
		}
	}
	if errors.Is(err, errNoTelemetry) {
		return nil, err // not cached: nothing was asked
	}
	t.mu.Lock()
	t.acts, t.actsConn, t.actsAt, t.actsErr = acts, conn, time.Now(), ""
	if err != nil {
		t.actsErr = err.Error()
	}
	t.mu.Unlock()
	return acts, err
}

// triggerAction runs one action. status is the game's answer without its prefix ("OK", "RATE_LIMITED", …).
func (t *telemetry) triggerAction(ctx context.Context, name string, holdMs uint32) (status, message string, err error) {
	m, err := t.unary(ctx, "TriggerGameAction", encodeTrigger(name, holdMs), "TriggerGameActionResponse")
	if err != nil {
		return "", "", err
	}
	st, _ := m["status"].(string)
	msg, _ := m["message"].(string)
	st = strings.TrimPrefix(st, "TRIGGER_GAME_ACTION_STATUS_")
	if st == "" {
		st = "UNSPECIFIED"
	}
	return st, msg, nil
}

// actionReady: whether actions can be sent now, and if not, why (for the phone).
func (t *telemetry) actionReady() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	switch {
	case !t.enabled:
		return "telemetry-off"
	case t.status == "live" || t.status == "waiting":
		if t.actsErr != "" && t.connected.Equal(t.actsConn) {
			return "unsupported"
		}
		return "ready"
	default:
		return "no-game"
	}
}

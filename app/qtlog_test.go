package main

import (
	"path/filepath"
	"testing"
	"time"
)

func qtFrame(state string, left, eta float64, place string) map[string]any {
	f := map[string]any{"vehicle": map[string]any{"state": map[string]any{"class_name": "DRAK_Cutlass_Black",
		"quantum_travel": map[string]any{"state": state, "remaining_distance_m": left, "eta_seconds": eta,
			"destination": map[string]any{"display_name": "Baijini Point"}}}}}
	if place != "" {
		f["actor"] = map[string]any{"state": map[string]any{"location": map[string]any{"hierarchy": []any{
			map[string]any{"display_name": "Stanton"}, map[string]any{"display_name": place}}}}}
	}
	return f
}

func TestQTLogRecordsAJump(t *testing.T) {
	p := filepath.Join(t.TempDir(), "qt.json")
	q := newQTLog(p)
	t0 := time.Unix(1000, 0)
	q.frame(qtFrame("QUANTUM_TRAVEL_STATE_IDLE", 0, 0, "Seraphim Station"), t0)
	q.frame(qtFrame("QUANTUM_TRAVEL_STATE_SPOOLING", 0, 0, "Seraphim Station"), t0.Add(time.Second))
	q.frame(qtFrame("QUANTUM_TRAVEL_STATE_CALIBRATING", 0, 0, "Seraphim Station"), t0.Add(5*time.Second))
	for i := 0; i <= 60; i++ { // 60 s of travel, distance falling to 0
		q.frame(qtFrame("QUANTUM_TRAVEL_STATE_TRAVELING", 30e9*(1-float64(i)/60), 60-float64(i), ""), t0.Add(time.Duration(10+i)*time.Second))
	}
	q.frame(qtFrame("QUANTUM_TRAVEL_STATE_IDLE", 0, 0, "Baijini Point"), t0.Add(71*time.Second))
	if len(q.list) != 1 {
		t.Fatalf("want 1 jump, got %d", len(q.list))
	}
	j := q.list[0]
	if j.Dist != 30e9 || j.Eta != 60 || j.Dur != 60 || j.From != "Seraphim Station" || j.To != "Baijini Point" || j.Ship != "DRAK_Cutlass_Black" || j.Spool != 9 || j.Sys != "Stanton" {
		t.Fatalf("jump %+v", j)
	}
	if again := newQTLog(p); len(again.list) != 1 {
		t.Fatal("not saved")
	}
	// cut short (left quantum half way): not recorded
	for i := 0; i <= 20; i++ {
		q.frame(qtFrame("QUANTUM_TRAVEL_STATE_TRAVELING", 20e9*(1-float64(i)/40), 40-float64(i), ""), t0.Add(time.Duration(200+i)*time.Second))
	}
	q.frame(qtFrame("QUANTUM_TRAVEL_STATE_IDLE", 0, 0, ""), t0.Add(221*time.Second))
	if len(q.list) != 1 {
		t.Fatalf("an interrupted jump was recorded: %+v", q.list)
	}
}

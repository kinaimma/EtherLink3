package main

// Quantum jumps, recorded from telemetry (3.1, KinaImma 12-27: "use game data and telemetry to calculate and verify the
// exact timing from planet to planet").
//
// Each telemetry frame carries vehicle.state.quantum_travel: state, destination, remaining_distance_m and the game's own
// eta_seconds. When a jump starts (state becomes TRAVELING) the first frame gives the trip's distance and the game's
// time for it with the drive that's fitted; when it ends, the clock gives the real time. The Star Map checks its
// travel times (worked out from the drive's speed and acceleration in the game files) against these, and uses them
// for trips you've flown.
//
// Kept in qtjumps.json beside the settings, the newest 400. Nothing leaves the PC.

import (
	"encoding/json"
	"math"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type qtJump struct {
	At    int64   `json:"at"`             // start, unix ms
	Ship  string  `json:"ship,omitempty"` // vehicle class (telemetry class_name)
	Sys   string  `json:"sys,omitempty"`
	From  string  `json:"from,omitempty"` // where the jump started (deepest named place)
	To    string  `json:"to,omitempty"`   // destination display name
	Dist  float64 `json:"dist"`           // metres at the start
	Eta   float64 `json:"eta"`            // the game's ETA at the start, seconds
	Dur   float64 `json:"dur"`            // seconds from TRAVELING to arrival
	Spool float64 `json:"spool,omitempty"`
}

type qtLog struct {
	mu   sync.Mutex
	path string
	list []qtJump

	cur      *qtJump
	curAt    time.Time
	lastLeft float64   // remaining distance in the newest TRAVELING frame
	lastSeen time.Time // newest TRAVELING frame
	spoolAt  time.Time // when spooling began (0: not spooling)
	place    string    // where the player last was outside quantum
	sys      string
}

func newQTLog(path string) *qtLog {
	q := &qtLog{path: path}
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &q.list)
	}
	return q
}

func qtMap(v any, k string) map[string]any {
	m, _ := v.(map[string]any)
	if m == nil {
		return nil
	}
	x, _ := m[k].(map[string]any)
	return x
}

func qtNum(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int64:
		return float64(x)
	case uint64:
		return float64(x)
	case int:
		return float64(x)
	}
	return 0
}

// frame looks at one telemetry frame (the stream goroutine, before the frame is published).
func (q *qtLog) frame(f map[string]any, now time.Time) {
	if q == nil {
		return
	}
	vs := qtMap(qtMap(f, "vehicle"), "state")
	qt := qtMap(vs, "quantum_travel")
	state, _ := qt["state"].(string)
	q.mu.Lock()
	defer q.mu.Unlock()
	if hier, ok := qtMap(qtMap(qtMap(f, "actor"), "state"), "location")["hierarchy"].([]any); ok && len(hier) > 0 && !strings.Contains(state, "TRAVELING") {
		name := func(v any) string { h, _ := v.(map[string]any); n, _ := h["display_name"].(string); return n }
		for i := len(hier) - 1; i >= 0; i-- {
			if n := name(hier[i]); n != "" {
				q.place = n
				break
			}
		}
		if n := name(hier[0]); n != "" {
			q.sys = n
		}
	}
	switch {
	case strings.Contains(state, "TRAVELING"):
		left, eta := qtNum(qt["remaining_distance_m"]), qtNum(qt["eta_seconds"])
		if q.cur == nil {
			to := ""
			if d := qtMap(qt, "destination"); d != nil {
				to, _ = d["display_name"].(string)
			}
			ship, _ := vs["class_name"].(string)
			j := &qtJump{At: now.UnixMilli(), Ship: ship, Sys: q.sys, From: q.place, To: to, Dist: left, Eta: eta}
			if !q.spoolAt.IsZero() {
				j.Spool = math.Round(now.Sub(q.spoolAt).Seconds()*10) / 10
			}
			q.cur, q.curAt = j, now
		} else if q.cur.Dist <= 0 && left > 0 { // the first frames can come before the distance does
			q.cur.Dist, q.cur.Eta = left, eta
		}
		q.lastLeft, q.lastSeen = left, now
		q.spoolAt = time.Time{}
	default:
		if strings.Contains(state, "SPOOL") || strings.Contains(state, "CALIBRAT") || strings.Contains(state, "ALIGN") {
			if q.spoolAt.IsZero() {
				q.spoolAt = now
			}
		} else {
			q.spoolAt = time.Time{}
		}
		if q.cur != nil {
			j := q.cur
			q.cur = nil
			// arrived (not cut short, not a lost signal): little distance left at the last travelling frame, which was
			// moments ago
			if j.Dist > 1e6 && q.lastLeft < j.Dist*0.03+2e6 && now.Sub(q.lastSeen) < 5*time.Second {
				j.Dur = math.Round(q.lastSeen.Sub(q.curAt).Seconds()*10) / 10
				if j.Dur > 1 {
					q.list = append(q.list, *j)
					if len(q.list) > 400 {
						q.list = append([]qtJump(nil), q.list[len(q.list)-400:]...)
					}
					q.saveLocked()
				}
			}
		}
	}
}

func (q *qtLog) saveLocked() {
	if q.path == "" {
		return
	}
	b, err := json.Marshal(q.list)
	if err != nil {
		return
	}
	tmp := q.path + ".tmp"
	if os.WriteFile(tmp, b, 0o644) == nil {
		_ = os.Rename(tmp, q.path)
	}
}

// handle: GET the recorded jumps (newest last).
func (q *qtLog) handle(w http.ResponseWriter, r *http.Request) {
	var b []byte
	if q == nil {
		b = []byte(`{"jumps":[]}`)
	} else {
		q.mu.Lock()
		b, _ = json.Marshal(map[string]any{"jumps": q.list})
		q.mu.Unlock()
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

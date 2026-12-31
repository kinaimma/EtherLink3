package main

// Interlink › Raw data test tools (test build, KinaImma 12-19):
//
//   - Lights test: sends v_lights through the game's own telemetry API (TriggerGameAction), now or after a delay, and
//     records the game's answer, which window was in front at that moment, and the lights state before and after.
//     It answers "does an action from Ether Link work while Ether Link, not the game, is the active window?".
//     Only the names in testActions can be sent from here; every other game input needs KinaImma's approval first.
//   - Telemetry recording: writes every change in the telemetry stream to a file in Ether Link's data folder
//     (telemetry-recordings; one JSON line per change, with the time and the active window), so a session can be read back
//     afterwards. Off until started; stops by itself after 30 minutes or 50 MB.

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// the only actions the Raw data tests may send
var testActions = map[string]bool{"v_lights": true}

type actionTest struct {
	At        int64  `json:"at"`
	Name      string `json:"name"`
	DelayMs   int    `json:"delayMs"`
	Front     string `json:"front"`     // the active window when it was sent
	GameFront bool   `json:"gameFront"` // Star Citizen was the active window
	Status    string `json:"status"`
	Message   string `json:"message,omitempty"`
	Error     string `json:"error,omitempty"`
	Before    any    `json:"before"` // vehicle.state.lights_enabled before and 1.5 s after
	After     any    `json:"after"`
	Ms        int64  `json:"ms"` // the game's answer time
	Pending   bool   `json:"pending,omitempty"`
}

type teleTools struct {
	t   *telemetry
	dir string

	mu    sync.Mutex
	tests []*actionTest
	rec   *teleRec
}

type teleRec struct {
	path    string
	file    *os.File
	w       *bufio.Writer
	started time.Time
	lines   int
	size    int64
	stop    chan struct{}
	done    chan struct{} // closed once the file is flushed and closed
	ended   string        // why it stopped, once stopped
}

func newTeleTools(t *telemetry, dir string) *teleTools { return &teleTools{t: t, dir: dir} }

func (x *teleTools) frameValue(path ...string) any {
	x.t.mu.Lock()
	var v any = x.t.frame
	x.t.mu.Unlock()
	for _, k := range path {
		m, ok := v.(map[string]any)
		if !ok {
			return nil
		}
		v = m[k]
	}
	return v
}

func frontDesc() (string, bool) {
	exe, title := foregroundWindow()
	sc := isStarCitizen(exe, title)
	switch {
	case exe != "":
		return exe, sc
	case title != "":
		return title, sc
	}
	return "unknown", sc
}

// POST {name, delayMs}: run a test action (answers at once; the result shows in GET when it's done).
// GET: the last 20 tests, newest first, plus the recording state.
func (x *teleTools) handleTest(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			Name    string `json:"name"`
			DelayMs int    `json:"delayMs"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		if !testActions[req.Name] {
			http.Error(w, "only the lights test can be sent from here", 403)
			return
		}
		if req.DelayMs < 0 || req.DelayMs > 10000 {
			http.Error(w, "the delay must be 0 to 10 seconds", 400)
			return
		}
		x.mu.Lock()
		for _, p := range x.tests {
			if p.Pending {
				x.mu.Unlock()
				http.Error(w, "a test is still running", 409)
				return
			}
		}
		at := &actionTest{At: time.Now().UnixMilli(), Name: req.Name, DelayMs: req.DelayMs, Pending: true}
		x.tests = append([]*actionTest{at}, x.tests...)
		if len(x.tests) > 20 {
			x.tests = x.tests[:20]
		}
		x.mu.Unlock()
		go x.run(at)
	}
	x.mu.Lock()
	out := map[string]any{"tests": x.snapshotTests(), "record": x.recState()}
	x.mu.Unlock()
	writeJSON(w, out)
}

func (x *teleTools) snapshotTests() []actionTest {
	out := make([]actionTest, len(x.tests))
	for i, p := range x.tests {
		out[i] = *p
	}
	return out
}

func (x *teleTools) run(at *actionTest) {
	time.Sleep(time.Duration(at.DelayMs) * time.Millisecond)
	before := x.frameValue("vehicle", "state", "lights_enabled")
	front, sc := frontDesc()
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	t0 := time.Now()
	st, msg, err := x.t.triggerAction(ctx, at.Name, 0)
	ms := time.Since(t0).Milliseconds()
	cancel()
	time.Sleep(1500 * time.Millisecond)
	after := x.frameValue("vehicle", "state", "lights_enabled")
	x.mu.Lock()
	at.Front, at.GameFront, at.Status, at.Message, at.Ms = front, sc, st, msg, ms
	if err != nil {
		at.Error = err.Error()
	}
	if before == nil {
		before = false // not sent = default (off), or not in a vehicle
	}
	if after == nil {
		after = false
	}
	at.Before, at.After, at.Pending = before, after, false
	x.mu.Unlock()
}

// ---------------------------------------------------------------- telemetry recording

func (x *teleTools) recState() map[string]any {
	r := x.rec
	if r == nil {
		return map[string]any{"on": false}
	}
	st := map[string]any{"on": r.ended == "", "file": filepath.Base(r.path), "folder": filepath.Dir(r.path),
		"lines": r.lines, "bytes": r.size, "secs": int(time.Since(r.started).Seconds())}
	if r.ended != "" {
		st["ended"] = r.ended
	}
	return st
}

// POST {on}: start or stop recording.
func (x *teleTools) handleRecord(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost && !debugToolsOn() { // a debug tool (debugtools.go): gone from final releases
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodPost {
		var req struct {
			On bool `json:"on"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<12)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		if req.On {
			if err := x.startRec(); err != nil {
				http.Error(w, err.Error(), 500)
				return
			}
		} else {
			x.stopRec("stopped")
		}
	}
	x.mu.Lock()
	st := x.recState()
	x.mu.Unlock()
	writeJSON(w, st)
}

func (x *teleTools) startRec() error {
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.rec != nil && x.rec.ended == "" {
		return nil
	}
	folder := filepath.Join(x.dir, "telemetry-recordings")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return err
	}
	now := time.Now()
	path := filepath.Join(folder, "telemetry-"+now.Format("2006-01-02_15-04-05")+".jsonl")
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	rec := &teleRec{path: path, file: f, w: bufio.NewWriterSize(f, 64<<10), started: now, stop: make(chan struct{}), done: make(chan struct{})}
	x.rec = rec
	go x.recLoop(rec)
	return nil
}

func (x *teleTools) stopRec(why string) {
	x.mu.Lock()
	rec := x.rec
	if rec == nil || rec.ended != "" {
		x.mu.Unlock()
		return
	}
	rec.ended = why
	x.mu.Unlock()
	close(rec.stop)
}

// shutdown: the app is closing: stop a recording and wait (briefly) until its file is written out (stress test 12-20)
func (x *teleTools) shutdown() {
	x.mu.Lock()
	rec := x.rec
	x.mu.Unlock()
	if rec == nil {
		return
	}
	x.stopRec("app closed")
	select {
	case <-rec.done:
	case <-time.After(3 * time.Second):
	}
}

func flattenFrame(v any, prefix string, out map[string]any) {
	switch m := v.(type) {
	case map[string]any:
		for k, x := range m {
			p := k
			if prefix != "" {
				p = prefix + "." + k
			}
			flattenFrame(x, p, out)
		}
	case []any:
		for i, x := range m {
			flattenFrame(x, fmt.Sprintf("%s.%d", prefix, i), out)
		}
	default:
		out[prefix] = v
	}
}

// recKey: numbers compared to 3 decimals, so float jitter (speed ~1e-7 while parked) isn't recorded as a change
func recKey(v any) string {
	if f, ok := v.(float64); ok {
		return strconv.FormatFloat(math.Round(f*1000)/1000, 'f', 3, 64)
	}
	return fmt.Sprint(v)
}

// recLoop: every 50 ms, if a new frame came in, writes what changed since the last one: {"t": ms since start,
// "set": {field: value}, "gone": [fields back to default]}, plus {"front": exe} when the active window changes.
func (x *teleTools) recLoop(rec *teleRec) {
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	prev := map[string]any{}
	var lastN int64 = -1
	lastFront := ""
	write := func(v map[string]any) {
		b, _ := json.Marshal(v)
		b = append(b, '\n')
		n, _ := rec.w.Write(b)
		x.mu.Lock()
		rec.lines++
		rec.size += int64(n)
		x.mu.Unlock()
	}
	finish := func() {
		rec.w.Flush()
		rec.file.Close()
		close(rec.done)
	}
	write(map[string]any{"t": 0, "start": rec.started.Format(time.RFC3339Nano), "app": "Ether Link " + appVersion})
	// the game's list of actions (read-only, ListTriggerableActions), once per recording
	actx, acancel := context.WithTimeout(context.Background(), 5*time.Second)
	if acts, err := x.t.gameActions(actx); err == nil {
		write(map[string]any{"t": time.Since(rec.started).Milliseconds(), "actions": acts})
	} else {
		write(map[string]any{"t": time.Since(rec.started).Milliseconds(), "actionsError": err.Error()})
	}
	acancel()
	lastFlush := time.Now()
	for {
		select {
		case <-rec.stop:
			write(map[string]any{"t": time.Since(rec.started).Milliseconds(), "end": "stopped"})
			finish()
			return
		case <-tick.C:
		}
		el := time.Since(rec.started)
		if el > 30*time.Minute || rec.size > 50<<20 {
			x.mu.Lock()
			rec.ended = "limit"
			x.mu.Unlock()
			write(map[string]any{"t": el.Milliseconds(), "end": "limit (30 minutes or 50 MB)"})
			finish()
			return
		}
		ms := el.Milliseconds()
		if front, _ := frontDesc(); front != lastFront {
			write(map[string]any{"t": ms, "front": front})
			lastFront = front
		}
		x.t.mu.Lock()
		frame, n, status := x.t.frame, x.t.frames, x.t.status
		x.t.mu.Unlock()
		if n != lastN && frame != nil {
			lastN = n
			cur := map[string]any{}
			flattenFrame(frame, "", cur)
			set := map[string]any{}
			for k, v := range cur {
				if strings.HasPrefix(k, "header.") { // sequence and game time change every frame
					delete(cur, k)
					continue
				}
				if pv, ok := prev[k]; !ok || recKey(pv) != recKey(v) {
					set[k] = v
				} else {
					cur[k] = pv // keep the value last written, so slow drifts still show once they add up
				}
			}
			var gone []string
			for k := range prev {
				if _, ok := cur[k]; !ok {
					gone = append(gone, k)
				}
			}
			sort.Strings(gone)
			if len(set) > 0 || len(gone) > 0 {
				line := map[string]any{"t": ms}
				if len(set) > 0 {
					line["set"] = set
				}
				if len(gone) > 0 {
					line["gone"] = gone
				}
				write(line)
			}
			prev = cur
		} else if frame == nil && len(prev) > 0 {
			write(map[string]any{"t": ms, "status": status})
			prev = map[string]any{}
		}
		if time.Since(lastFlush) > 2*time.Second {
			rec.w.Flush()
			lastFlush = time.Now()
		}
	}
}

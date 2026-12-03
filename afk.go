package main

import (
	"encoding/json"
	"math/rand"
	"net/http"
	"sync"
	"time"
)

// afkController presses Alt+X on a timer using ordinary OS keyboard input
// (Windows SendInput). It never touches the game process or its memory.
type afkController struct {
	mu          sync.Mutex
	running     bool
	interval    time.Duration
	jitter      time.Duration
	onlyFocused bool
	stopAt      time.Time
	next        time.Time
	lastAt      time.Time
	lastResult  string
	sent        int
	skipped     int
	startedAt   time.Time
	wake        chan struct{}
	quit        chan struct{}
}

func newAFK() *afkController { return &afkController{lastResult: "Idle"} }

func (c *afkController) isRunning() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.running
}

type afkRequest struct {
	Action      string  `json:"action"`
	IntervalSec float64 `json:"intervalSec"`
	JitterSec   float64 `json:"jitterSec"`
	OnlyFocused *bool   `json:"onlyFocused"`
	AutoStopMin float64 `json:"autoStopMin"`
	DelaySec    float64 `json:"delaySec"`
}

func (c *afkController) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req afkRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		switch req.Action {
		case "start":
			c.start(req)
		case "stop":
			c.stop()
		case "test":
			delay := time.Duration(clamp(req.DelaySec, 1, 30) * float64(time.Second))
			go func() {
				time.Sleep(delay)
				c.fire(true)
			}()
		default:
			http.Error(w, "unknown action", 400)
			return
		}
	}
	writeJSON(w, c.status())
}

func (c *afkController) start(req afkRequest) {
	c.stop()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.interval = time.Duration(clamp(req.IntervalSec, 30, 3600) * float64(time.Second))
	c.jitter = time.Duration(clamp(req.JitterSec, 0, 120) * float64(time.Second))
	c.onlyFocused = req.OnlyFocused == nil || *req.OnlyFocused
	c.stopAt = time.Time{}
	if req.AutoStopMin > 0 {
		c.stopAt = time.Now().Add(time.Duration(req.AutoStopMin * float64(time.Minute)))
	}
	c.running = true
	c.startedAt = time.Now()
	c.sent, c.skipped = 0, 0
	c.lastResult = "Armed. Waiting for the first press."
	c.quit = make(chan struct{})
	c.scheduleLocked()
	go c.loop(c.quit)
}

func (c *afkController) scheduleLocked() {
	d := c.interval
	if c.jitter > 0 {
		d += time.Duration(rand.Int63n(int64(2*c.jitter))) - c.jitter
	}
	c.next = time.Now().Add(d)
}

func (c *afkController) stop() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.running {
		close(c.quit)
		c.running = false
		c.next = time.Time{}
		c.lastResult = "Stopped"
	}
}

func (c *afkController) loop(quit chan struct{}) {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-quit:
			return
		case <-t.C:
			c.mu.Lock()
			due := c.running && !c.next.IsZero() && time.Now().After(c.next)
			expired := c.running && !c.stopAt.IsZero() && time.Now().After(c.stopAt)
			c.mu.Unlock()
			if expired {
				c.stop()
				c.mu.Lock()
				c.lastResult = "Auto-stopped (time limit reached)"
				c.mu.Unlock()
				return
			}
			if due {
				c.fire(false)
				c.mu.Lock()
				if c.running {
					c.scheduleLocked()
				}
				c.mu.Unlock()
			}
		}
	}
}

// fire sends Alt+X if allowed. test=true ignores the running state.
func (c *afkController) fire(test bool) {
	c.mu.Lock()
	only := c.onlyFocused || !c.running
	c.mu.Unlock()
	exe, title := foregroundWindow()
	if only && !isStarCitizen(exe, title) {
		c.mu.Lock()
		c.skipped++
		c.lastAt = time.Now()
		c.lastResult = "Skipped: Star Citizen wasn't the active window (" + describeWindow(exe, title) + ")"
		c.mu.Unlock()
		return
	}
	err := sendAltX()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.lastAt = time.Now()
	if err != nil {
		c.lastResult = "Failed: " + err.Error()
		return
	}
	if !test {
		c.sent++
	}
	if test {
		c.lastResult = "Test press sent to " + describeWindow(exe, title)
	} else {
		c.lastResult = "Alt+X sent to " + describeWindow(exe, title)
	}
}

func (c *afkController) status() map[string]any {
	exe, title := foregroundWindow()
	c.mu.Lock()
	defer c.mu.Unlock()
	st := map[string]any{
		"running":     c.running,
		"supported":   inputSupported(),
		"sent":        c.sent,
		"skipped":     c.skipped,
		"lastResult":  c.lastResult,
		"intervalSec": c.interval.Seconds(),
		"onlyFocused": c.onlyFocused,
		"foreground":  describeWindow(exe, title),
		"scFocused":   isStarCitizen(exe, title),
	}
	if !c.next.IsZero() {
		st["nextInMs"] = time.Until(c.next).Milliseconds()
	}
	if !c.lastAt.IsZero() {
		st["lastAgoMs"] = time.Since(c.lastAt).Milliseconds()
	}
	if !c.stopAt.IsZero() {
		st["stopInMs"] = time.Until(c.stopAt).Milliseconds()
	}
	if c.running {
		st["runningForMs"] = time.Since(c.startedAt).Milliseconds()
	}
	return st
}

func describeWindow(exe, title string) string {
	switch {
	case exe != "" && title != "":
		return title + " · " + exe
	case exe != "":
		return exe
	case title != "":
		return title
	}
	return "unknown window"
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

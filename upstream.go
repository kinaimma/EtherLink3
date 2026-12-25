package main

/* upstreamGate: how Ether Link calls the outside services it caches (the Star Citizen Wiki API, UEX), so that an outage
   or a busy page doesn't turn into a pile-up (12-21 drill, "the infrastructure nightmare"):
   - spacing: calls leave at least `space` apart, as before, but a waiting call no longer holds a lock while it sleeps,
     and it gives up when the page that asked has gone;
   - one call per address at a time: requests for the same thing while it's on its way share the one answer;
   - a pause after a failure: when the service is unreachable or answers 5xx/429, calls stop for a while and the
     callers get the cached copy (or an error) at once instead of each waiting out a 25 s timeout. */

import (
	"context"
	"fmt"
	"sync"
	"time"
)

type upstreamGate struct {
	name  string
	space time.Duration

	mu        sync.Mutex
	next      time.Time // the earliest the next call may leave
	downUntil time.Time
	downWhy   string
	calls     map[string]*upCall
}

type upCall struct {
	done    chan struct{}
	waiters int // others waiting on this answer (under the gate's lock)
	body    []byte
	code    int
	err     error
}

// upHTTPError: the service answered, with this status
type upHTTPError struct {
	code int
	msg  string
}

func (e *upHTTPError) Error() string { return e.msg }

func newUpstreamGate(name string, space time.Duration) *upstreamGate {
	return &upstreamGate{name: name, space: space, calls: map[string]*upCall{}}
}

// down reports whether calls are paused, and why
func (g *upstreamGate) down() (bool, string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if time.Now().Before(g.downUntil) {
		return true, fmt.Sprintf("%s isn't answering (%s); trying again in %ds", g.name, g.downWhy, int(time.Until(g.downUntil).Seconds())+1)
	}
	return false, ""
}

// do runs fetch for key, or joins the call already running for it. fetch returns the body and the HTTP status
// (0 when the service couldn't be reached).
func (g *upstreamGate) do(ctx context.Context, key string, fetch func(context.Context) ([]byte, int, error)) ([]byte, int, error) {
	if d, why := g.down(); d {
		return nil, 0, fmt.Errorf("%s", why)
	}
	g.mu.Lock()
	if c := g.calls[key]; c != nil {
		c.waiters++
		g.mu.Unlock()
		select {
		case <-c.done:
			return c.body, c.code, c.err
		case <-ctx.Done():
			g.mu.Lock()
			c.waiters--
			g.mu.Unlock()
			return nil, 0, ctx.Err()
		}
	}
	c := &upCall{done: make(chan struct{})}
	g.calls[key] = c
	now := time.Now()
	at := g.next
	if at.Before(now) {
		at = now
	}
	g.next = at.Add(g.space)
	g.mu.Unlock()

	defer func() {
		g.mu.Lock()
		delete(g.calls, key)
		g.mu.Unlock()
		close(c.done)
	}()
	for wait := time.Until(at); wait > 0; wait = time.Until(at) {
		t := time.NewTimer(wait)
		select {
		case <-t.C:
		case <-ctx.Done(): // the page that asked has gone: give up, unless others are waiting for the same answer
			t.Stop()
			g.mu.Lock()
			others := c.waiters > 0
			g.mu.Unlock()
			if !others {
				c.err = ctx.Err()
				return nil, 0, c.err
			}
			ctx = context.WithoutCancel(ctx)
			continue
		}
	}
	// the call runs on its own context: a page that went away mustn't fail the others waiting on the same answer
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 25*time.Second)
	defer cancel()
	c.body, c.code, c.err = fetch(cctx)
	if pause, why := upPause(c.code, c.err); pause > 0 {
		g.mu.Lock()
		g.downUntil, g.downWhy = time.Now().Add(pause), why
		g.mu.Unlock()
	}
	return c.body, c.code, c.err
}

// upPause: how long to stop calling after this answer
func upPause(code int, err error) (time.Duration, string) {
	switch {
	case code == 429:
		return 60 * time.Second, "too many requests"
	case code >= 500:
		return 30 * time.Second, fmt.Sprintf("error %d", code)
	case code == 0 && err != nil && err != context.Canceled:
		return 30 * time.Second, "unreachable"
	}
	return 0, ""
}

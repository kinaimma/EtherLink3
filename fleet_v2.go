package main

// Fleet link version 2 (see fleet_live.go) and the FrontierNav relay hooks.
//
// Merge patches (RFC 7386 style): an object of the keys that changed; null removes a key; nested objects are
// patched key by key; anything else (arrays, numbers, text) is replaced whole. Statuses never carry null on
// purpose, so a null in the status is treated as "not there".
//
// Relay: when a FrontierNav invite carries a relay ticket, the member tries the host directly for about 4 s,
// then goes through the relay (internal/fnav/relay.go). The host's normal HTTPS server serves relayed members
// too, so the TLS certificate check from the invite covers both.

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"reflect"
	"time"

	"sccompanion/internal/dlog"
)

const (
	liveEveryDirect  = time.Second     // version 2: one combined update per second
	liveEveryRelayed = 3 * time.Second // through the relay
	directTry        = 4 * time.Second // a member with a relay ticket tries the host directly this long first
	relayPlaceholder = "relay.invalid:47650"
)

func liveEvery(relayed bool) time.Duration {
	if relayed {
		return liveEveryRelayed
	}
	return liveEveryDirect
}

// isRelayed: a connection that came through (or goes through) the FrontierNav relay
func isRelayed(c net.Conn) bool {
	if tc, ok := c.(*tls.Conn); ok {
		c = tc.NetConn()
	}
	r, ok := c.(interface{ Relayed() bool })
	return ok && r.Relayed()
}

// statusTag: Ready / Busy / Need help / Down / AFK; a change goes out at once
func statusTag(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s struct {
		Tag string `json:"tag"`
	}
	_ = json.Unmarshal(raw, &s)
	return s.Tag
}

func jsonMap(raw []byte) map[string]any {
	m := map[string]any{}
	if len(raw) == 0 {
		return m
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber() // numbers stay exactly as sent
	if d.Decode(&m) != nil || m == nil {
		return map[string]any{}
	}
	return m
}

func statusMap(raw json.RawMessage) map[string]any { return jsonMap(raw) }

// mergeDiff: the patch that turns old into new (nil: no change)
func mergeDiff(old, cur map[string]any) map[string]any {
	var d map[string]any
	set := func(k string, v any) {
		if d == nil {
			d = map[string]any{}
		}
		d[k] = v
	}
	for k, nv := range cur {
		ov, had := old[k]
		if nv == nil {
			if had && ov != nil {
				set(k, nil)
			}
			continue
		}
		if !had || ov == nil {
			set(k, nv)
			continue
		}
		om, ok1 := ov.(map[string]any)
		nm, ok2 := nv.(map[string]any)
		if ok1 && ok2 {
			if sub := mergeDiff(om, nm); sub != nil {
				set(k, sub)
			}
			continue
		}
		if !reflect.DeepEqual(ov, nv) {
			set(k, nv)
		}
	}
	for k, ov := range old {
		if _, ok := cur[k]; !ok && ov != nil {
			set(k, nil)
		}
	}
	return d
}

// mergePatch applies a patch to target in place
func mergePatch(target, patch map[string]any) {
	for k, v := range patch {
		if v == nil {
			delete(target, k)
			continue
		}
		if pm, ok := v.(map[string]any); ok {
			tm, _ := target[k].(map[string]any)
			if tm == nil {
				tm = map[string]any{}
			}
			mergePatch(tm, pm)
			target[k] = tm
			continue
		}
		target[k] = v
	}
}

// entryMap: a member entry as this connection gets it: no "seen" (sent on its own) and no own status (no echo)
func entryMap(m *fleetMember, own bool) map[string]any {
	b, _ := json.Marshal(m)
	e := jsonMap(b)
	delete(e, "seen")
	if own {
		delete(e, "status")
	}
	return e
}

// liveUpdate2Locked: what this version 2 connection hasn't been sent yet (nil: nothing)
func (f *fleet) liveUpdate2Locked(lc *liveConn, u *liveMsg, withSeen bool) *liveMsg {
	if lc.full {
		v := f.viewLocked(lc.id)
		u.Full, u.Name, u.You, u.Events, u.Squads = true, v.Name, lc.id, v.Events, v.SquadNames
		lc.sent = map[string]map[string]any{}
		u.P = []map[string]any{}
		for _, m := range v.Members {
			e := entryMap(m, m.ID == lc.id)
			lc.sent[m.ID] = e
			u.P = append(u.P, e)
		}
		u.Seen = make(map[string]int64, len(f.members))
		for id, m := range f.members {
			u.Seen[id] = m.Seen
		}
		lc.full, lc.dirty, lc.evSeq = false, map[string]bool{}, f.evSeq
		return u
	}
	for id := range lc.dirty {
		m := f.members[id]
		if m == nil {
			if _, had := lc.sent[id]; had {
				u.Gone = append(u.Gone, id)
				delete(lc.sent, id)
			}
			continue
		}
		e := entryMap(m, id == lc.id)
		if old := lc.sent[id]; old == nil {
			u.P = append(u.P, e)
		} else if d := mergeDiff(old, e); d != nil {
			d["id"] = id
			u.P = append(u.P, d)
		}
		lc.sent[id] = e
	}
	clear(lc.dirty)
	for _, e := range f.events {
		if e.seq > lc.evSeq {
			u.Events = append(u.Events, e)
		}
	}
	lc.evSeq = f.evSeq
	if withSeen {
		u.Seen = make(map[string]int64, len(f.members))
		for id, m := range f.members {
			u.Seen[id] = m.Seen
		}
	}
	if len(u.P) == 0 && len(u.Gone) == 0 && len(u.Events) == 0 && u.Seen == nil {
		return nil
	}
	return u
}

// apply2Locked turns a version 2 update's patches into whole member entries, so applyLiveLocked can fold it in
func (f *fleet) apply2Locked(u *liveMsg) {
	if u.Full || f.mcache == nil {
		f.mcache = map[string]map[string]any{}
	}
	you := u.You
	if you == "" && f.view != nil {
		you = f.view.You
	}
	old := map[string]*fleetMember{}
	if f.view != nil && !u.Full {
		for _, m := range f.view.Members {
			old[m.ID] = m
		}
	}
	u.Members = nil
	for _, p := range u.P {
		id, _ := p["id"].(string)
		if id == "" {
			continue
		}
		e := p
		if !u.Full {
			if e = f.mcache[id]; e == nil {
				e = map[string]any{}
			}
			mergePatch(e, p)
		}
		f.mcache[id] = e
		b, _ := json.Marshal(e)
		var m fleetMember
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		if o := old[id]; o != nil {
			m.Seen = o.Seen
		}
		if id == you {
			m.Status = f.me
		}
		u.Members = append(u.Members, &m)
	}
	for _, id := range u.Gone {
		delete(f.mcache, id)
	}
}

// liveWriter2 (version 2): my status as patches, one combined update per second (3 s relayed), at once when
// Ready/Down/AFK changes; a ping when there was nothing to send for 5 s
func (f *fleet) liveWriter2(conn net.Conn, w *frameW, relayed bool, stop chan struct{}, werr chan error) {
	t := time.NewTicker(liveEvery(relayed))
	defer t.Stop()
	var sent map[string]any
	var sentTag string
	var lastW time.Time
	first := true
	sentName := f.joinedName()
	for {
		f.mu.Lock()
		me := f.me
		f.mu.Unlock()
		if nm := f.nameMsg(&sentName); nm != nil {
			_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := w.write(nm); err != nil {
				werr <- err
				_ = conn.Close()
				return
			}
		}
		var msg *liveMsg
		if first {
			msg = &liveMsg{T: "st", Status: me}
			sent, sentTag, first = statusMap(me), statusTag(me), false
		} else {
			cur := statusMap(me)
			if d := mergeDiff(sent, cur); d != nil {
				msg = &liveMsg{T: "st", D: d}
				sent, sentTag = cur, statusTag(me)
			} else if time.Since(lastW) >= livePing {
				msg = &liveMsg{T: "ping"}
			}
		}
		if msg != nil {
			_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := w.write(msg); err != nil {
				werr <- err
				_ = conn.Close()
				return
			}
			lastW = time.Now()
		}
	wait:
		for {
			select {
			case <-stop:
				return
			case <-t.C:
				break wait
			case <-f.meWake:
				f.mu.Lock()
				tag := statusTag(f.me)
				f.mu.Unlock()
				if tag != sentTag {
					dlog.Debugf("fleet", "member: status %q → %q: sending now", sentTag, tag)
					break wait
				}
			}
		}
	}
}

// ---------------------------------------------------------------- relay hooks

// dialRaw: the member's way to the host: direct, or through the relay when the invite had a ticket and the
// host can't be reached directly (then it stays on the relay, trying direct again only if the relay fails)
func (f *fleet) dialRaw(ctx context.Context, addr string) (net.Conn, error) {
	f.mu.Lock()
	rd, via := f.relayDial, f.via
	f.mu.Unlock()
	direct := func(d time.Duration) (net.Conn, error) {
		if addr == relayPlaceholder {
			return nil, errors.New("the host's internet address isn't known")
		}
		return (&net.Dialer{Timeout: d}).DialContext(ctx, "tcp", addr)
	}
	set := func(v string) {
		f.mu.Lock()
		if f.relayDial != nil {
			f.via = v
		}
		f.mu.Unlock()
	}
	t0 := time.Now()
	ms := func() time.Duration { return time.Since(t0).Round(time.Millisecond) }
	if rd == nil {
		c, err := direct(5 * time.Second)
		if err != nil {
			dlog.Debugf("fleet", "member: connecting to %s failed after %v: %v", addr, ms(), err)
		}
		return c, err
	}
	if via == "relay" {
		c, err := rd(ctx)
		if err == nil {
			return c, nil
		}
		dlog.Infof("fleet", "member: relay failed (%v); trying %s directly", err, addr)
		if c, derr := direct(directTry); derr == nil {
			dlog.Infof("fleet", "member: the host is reachable directly now: leaving the relay")
			set("direct")
			return c, nil
		}
		return nil, err
	}
	c, err := direct(directTry)
	if err == nil {
		if via != "direct" {
			dlog.Infof("fleet", "member: reached %s directly in %v", addr, ms())
		}
		set("direct")
		return c, nil
	}
	dlog.Infof("fleet", "member: %s not reachable directly (%v after %v): trying the relay", addr, err, ms())
	rc, rerr := rd(ctx)
	if rerr != nil {
		dlog.Warnf("fleet", "member: the relay failed too: %v", rerr)
		return nil, err
	}
	set("relay")
	return rc, nil
}

// relayOn (host): open the FrontierNav relay for this fleet once (start makes the listener). false: not hosting.
func (f *fleet) relayOn(start func() net.Listener) bool {
	f.mu.Lock()
	if f.mode != "host" || f.srv == nil {
		f.mu.Unlock()
		return false
	}
	if f.rl != nil {
		f.mu.Unlock()
		return true
	}
	ln := start()
	f.rl = ln
	dlog.Infof("fleet", "host: opening the FrontierNav relay for this fleet")
	srv, cfg := f.srv, f.srvTLS
	f.mu.Unlock()
	go func() { _ = srv.Serve(tls.NewListener(acceptOnly{ln}, cfg)) }()
	return true
}

// acceptOnly: closing the fleet's server stops new relayed members, but leaves the relay itself open until
// stop() has sent the goodbyes through it
type acceptOnly struct{ net.Listener }

func (a acceptOnly) Close() error {
	if c, ok := a.Listener.(interface{ CloseAccept() }); ok {
		c.CloseAccept()
		return nil
	}
	return a.Listener.Close()
}

// relayState (host): connecting | open | failed, "" when not opened
func (f *fleet) relayStateLocked() (string, string) {
	if s, ok := f.rl.(interface{ State() (string, string) }); ok {
		return s.State()
	}
	return "", ""
}

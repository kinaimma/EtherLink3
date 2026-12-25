package main

// Fleet live link: one long-lived connection per member instead of a request every
// second.
//
// The member opens GET /fleet/live on the host's HTTPS port with
// "Upgrade: etherlink-fleet/1" and its member token. The host answers
// "101 Switching Protocols" and from then on both sides send frames over the same
// TLS connection: a 4-byte big-endian length, then one JSON message.
//
//	member → host  {"t":"st","status":{…}}  my status, only when it changed
//	               {"t":"ping"}             every 5 s when nothing changed
//	host → member  {"t":"u", …}             what changed: members (whole entries),
//	                                        ids that are gone, new log lines, and every
//	                                        ~5 s the "seen" times; "full":true replaces all
//	               {"t":"bye","reason":…}   removed | closed | left, then the host closes
//
// Each connection has its own writer, so a slow member only delays itself, and
// changes that pile up while it's busy go out together as one update. Both sides
// drop a connection that has been silent for 20 s, and the member reconnects.
//
// Version 2 ("Upgrade: etherlink-fleet/2", fleet_v2.go) is the same frames inside a
// compress/flate stream, with three changes: members aren't sent their own status
// back, status and member entries go as merge patches of only what changed, and
// changes go out as one combined update per second (every 3 s through the
// FrontierNav relay). A Ready/Down/AFK change and log lines go at once. A member asks
// for version 2 first; an older host answers 426 and the member uses version 1.

import (
	"bufio"
	"bytes"
	"compress/flate"
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sccompanion/internal/dlog"
)

const (
	fleetProto      = "etherlink-fleet/1"
	fleetProto2     = "etherlink-fleet/2"
	liveIdle        = 20 * time.Second // drop a connection silent this long
	livePing        = 5 * time.Second
	liveMaxToHost   = 4<<10 + fleetStatusMax
	liveMaxToMember = 8 << 20
	liveBye         = -1 // liveSession's code when the host said goodbye
)

type liveMsg struct {
	T       string            `json:"t"`
	Status  json.RawMessage   `json:"status,omitempty"`
	Full    bool              `json:"full,omitempty"`
	Name    string            `json:"name,omitempty"`
	You     string            `json:"you,omitempty"`
	Members []*fleetMember    `json:"m,omitempty"`
	Gone    []string          `json:"gone,omitempty"`
	Events  []fleetEvent      `json:"ev,omitempty"`
	Seen    map[string]int64  `json:"seen,omitempty"`
	Now     int64             `json:"now,omitempty"`
	Reason  string            `json:"reason,omitempty"`
	Squads  map[string]string `json:"sq,omitempty"` // squad nicknames (full updates)
	FN      map[string]any    `json:"fn,omitempty"` // (12-21) member → host with "name": the FrontierNav proof for the new name
	// version 2
	D map[string]any   `json:"d,omitempty"` // member → host: merge patch of my status
	P []map[string]any `json:"p,omitempty"` // host → member: member entries (whole on full updates, else merge patches with "id")
}

func writeFrame(w *bufio.Writer, v any) error { return (&frameW{bw: w}).write(v) }

// frameW writes frames, through flate for version 2 (flushed after each frame)
type frameW struct {
	bw *bufio.Writer
	fw *flate.Writer
	cw *countW
	// for the debug log
	frames, raw atomic.Int64
}

// countW counts what flate hands on (the bytes that actually go out)
type countW struct {
	w io.Writer
	n atomic.Int64
}

func (c *countW) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n.Add(int64(n))
	return n, err
}

func newFrameW(w *bufio.Writer, v int) *frameW {
	o := &frameW{bw: w}
	if v >= 2 {
		o.cw = &countW{w: w}
		o.fw, _ = flate.NewWriter(o.cw, flate.BestSpeed)
	}
	return o
}

// stats: frames, bytes before and after compression
func (o *frameW) stats() string {
	raw := o.raw.Load()
	wire := raw
	if o.cw != nil {
		wire = o.cw.n.Load()
	}
	pct := 100.0
	if raw > 0 {
		pct = float64(wire) * 100 / float64(raw)
	}
	return fmt.Sprintf("sent %d frames, %d B (%d B on the wire, %.0f%%)", o.frames.Load(), raw, wire, pct)
}

func (o *frameW) write(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	var w io.Writer = o.bw
	if o.fw != nil {
		w = o.fw
	}
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	if _, err := w.Write(b); err != nil {
		return err
	}
	o.frames.Add(1)
	o.raw.Add(int64(4 + len(b)))
	if o.fw != nil {
		if err := o.fw.Flush(); err != nil {
			return err
		}
	}
	return o.bw.Flush()
}

// frameR: the reading side of a connection (through flate for version 2)
func frameR(r *bufio.Reader, v int) *bufio.Reader {
	if v >= 2 {
		return bufio.NewReader(flate.NewReader(r))
	}
	return r
}

func readFrame(r *bufio.Reader, max int, v any) error {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return err
	}
	n := int(binary.BigEndian.Uint32(h[:]))
	if n > max {
		return fmt.Errorf("frame too large (%d bytes)", n)
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(r, b); err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

// ---------------------------------------------------------------- host side

// liveConn: one member's open connection. dirty, full, evSeq and bye are guarded by fleet.mu.
type liveConn struct {
	id     string
	conn   net.Conn
	wake   chan struct{}
	done   chan struct{}
	once   sync.Once
	dirty  map[string]bool
	full   bool
	evSeq  int64
	bye    string
	t0     time.Time
	statAt time.Time
	got    atomic.Int64
	// version 2
	v       int
	relayed bool
	urgent  bool                      // a Ready/Down/AFK change: send without waiting for the next second
	sent    map[string]map[string]any // member entries as this connection last got them
}

func (lc *liveConn) poke() {
	select {
	case lc.wake <- struct{}{}:
	default:
	}
}

func (lc *liveConn) close() {
	lc.once.Do(func() {
		close(lc.done)
		_ = lc.conn.Close()
	})
}

// closeAfter gives the writer a moment to send its goodbye, then closes regardless.
func (lc *liveConn) closeAfter(d time.Duration) {
	select {
	case <-lc.done:
	case <-time.After(d):
		lc.close()
	}
}

// memberUpdateLocked records a member's new status (nil: unchanged) and that it was heard from.
func (f *fleet) memberUpdateLocked(m *fleetMember, st json.RawMessage) {
	if st != nil && !bytes.Equal(st, m.Status) {
		if statusTag(st) != statusTag(m.Status) {
			for _, lc := range f.lives {
				lc.urgent = true
			}
		}
		m.Status = st
		f.touchLocked(m.ID)
	}
	m.Seen = nowMs()
	if m.Lost {
		m.Lost = false
		f.touchLocked(m.ID)
		f.event("back", m.Name+" is back")
	}
}

// testNoLive makes a host behave like an older version without the live link (tests only);
// testNoV2 like one with only version 1 of it.
var testNoLive, testNoV2 bool

func (f *fleet) srvLive(w http.ResponseWriter, r *http.Request) {
	if testNoLive {
		http.NotFound(w, r)
		return
	}
	ver, proto := 0, r.Header.Get("Upgrade")
	switch {
	case strings.EqualFold(proto, fleetProto2) && !testNoV2:
		ver, proto = 2, fleetProto2
	case strings.EqualFold(proto, fleetProto):
		ver, proto = 1, fleetProto
	default:
		writeJSONTo(w, http.StatusUpgradeRequired, map[string]string{"error": "upgrade required"})
		return
	}
	tok := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	f.mu.Lock()
	m := f.memberByToken(tok)
	ok := f.mode == "host" && m != nil
	f.mu.Unlock()
	if !ok {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "Not in this fleet."})
		return
	}
	hj, isHJ := w.(http.Hijacker)
	if !isHJ {
		writeJSONTo(w, http.StatusInternalServerError, map[string]string{"error": "can't upgrade"})
		return
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return
	}
	_ = conn.SetDeadline(time.Time{}) // the server's read/write timeouts are for plain requests
	_, _ = brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: " + proto + "\r\nConnection: Upgrade\r\n\r\n")
	if brw.Flush() != nil {
		_ = conn.Close()
		return
	}
	lc := &liveConn{id: m.ID, conn: conn, wake: make(chan struct{}, 1), done: make(chan struct{}), dirty: map[string]bool{}, full: true, v: ver, relayed: isRelayed(conn), t0: time.Now()}
	dlog.Infof("fleet", "host: %s's live link open: version %d, %s", m.Name, ver, map[bool]string{true: "through the relay", false: "direct from " + remoteIP(r)}[lc.relayed])
	f.mu.Lock()
	if f.mode != "host" || f.members[m.ID] == nil { // closed or removed meanwhile
		f.mu.Unlock()
		_ = conn.Close()
		return
	}
	if old := f.lives[m.ID]; old != nil {
		old.close() // one connection per member: the newest wins
	}
	f.lives[m.ID] = lc
	if m.Relay != lc.relayed {
		m.Relay = lc.relayed
		f.touchLocked(m.ID)
	}
	f.memberUpdateLocked(m, nil)
	f.mu.Unlock()
	lc.poke()

	fw := newFrameW(brw.Writer, ver)
	go f.liveWriter(lc, fw)
	f.liveReader(lc, frameR(brw.Reader, ver))
	lc.close()
	dlog.Infof("fleet", "host: %s's live link closed after %v: got %d frames; %s", m.Name, time.Since(lc.t0).Round(time.Second), lc.got.Load(), fw.stats())
	f.mu.Lock()
	if f.lives[lc.id] == lc {
		delete(f.lives, lc.id)
	}
	f.mu.Unlock()
}

func (f *fleet) liveReader(lc *liveConn, r *bufio.Reader) {
	for {
		_ = lc.conn.SetReadDeadline(time.Now().Add(liveIdle))
		var msg liveMsg
		if err := readFrame(r, liveMaxToHost, &msg); err != nil {
			dlog.Debugf("fleet", "host: read from member %s ended: %v", lc.id, err)
			return
		}
		lc.got.Add(1)
		f.mu.Lock()
		m := f.members[lc.id]
		if m == nil || f.mode != "host" {
			f.mu.Unlock()
			return
		}
		var st json.RawMessage
		switch {
		case msg.T == "st" && msg.D != nil: // version 2: what changed
			cur := statusMap(m.Status)
			mergePatch(cur, msg.D)
			b, _ := json.Marshal(cur)
			st = sanitizeStatus(b)
		case msg.T == "st":
			st = sanitizeStatus(msg.Status)
		case msg.T == "name": // (12-21) the member's game handle changed (signed into another RSI account, or back)
			f.renameLocked(m, msg.Name, msg.FN)
		}
		f.memberUpdateLocked(m, st)
		f.mu.Unlock()
	}
}

func (f *fleet) liveWriter(lc *liveConn, w *frameW) {
	defer lc.close()
	every := livePing // version 1: changes at once, "seen" every 5 s
	if lc.v >= 2 {
		every = liveEvery(lc.relayed)
	}
	tick := time.NewTicker(every)
	defer tick.Stop()
	var lastSeen time.Time
	for {
		periodic := false
		select {
		case <-lc.done:
			return
		case <-lc.wake:
		case <-tick.C:
			periodic = true
		}
		withSeen := time.Since(lastSeen) >= livePing-time.Second
		f.mu.Lock()
		if lc.v >= 2 && !periodic && !lc.full && lc.bye == "" && f.mode == "host" && !lc.urgent && f.evSeq <= lc.evSeq {
			f.mu.Unlock() // nothing that can't wait for the next tick
			continue
		}
		lc.urgent = false
		u := f.liveUpdateLocked(lc, withSeen)
		f.mu.Unlock()
		if u == nil {
			continue
		}
		if u.Seen != nil {
			lastSeen = time.Now()
		}
		_ = lc.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if err := w.write(u); err != nil {
			dlog.Infof("fleet", "host: write to member %s failed: %v", lc.id, err)
			return
		}
		if u.T == "bye" {
			dlog.Infof("fleet", "host: told member %s goodbye (%s)", lc.id, u.Reason)
			return
		}
		if dlog.Enabled(dlog.Debug) && (u.Full || len(u.Events) > 0) {
			dlog.Debugf("fleet", "host → %s: %s", lc.id, liveSummary(u))
		}
		if time.Since(lc.statAt) >= 5*time.Minute {
			lc.statAt = time.Now()
			dlog.Debugf("fleet", "host: link to %s up %v: %s", lc.id, time.Since(lc.t0).Round(time.Second), w.stats())
		}
	}
}

// liveUpdateLocked builds what this connection hasn't been sent yet (nil: nothing).
func (f *fleet) liveUpdateLocked(lc *liveConn, withSeen bool) *liveMsg {
	if lc.bye != "" {
		return &liveMsg{T: "bye", Reason: lc.bye, Now: nowMs()}
	}
	if f.mode != "host" {
		return &liveMsg{T: "bye", Reason: "closed", Now: nowMs()}
	}
	u := &liveMsg{T: "u", Now: nowMs()}
	if lc.v >= 2 {
		return f.liveUpdate2Locked(lc, u, withSeen)
	}
	if lc.full {
		v := f.viewLocked(lc.id)
		u.Full, u.Name, u.You, u.Members, u.Events, u.Squads = true, v.Name, lc.id, v.Members, v.Events, v.SquadNames
		lc.full, lc.dirty, lc.evSeq = false, map[string]bool{}, f.evSeq
		return u
	}
	for id := range lc.dirty {
		if m := f.members[id]; m != nil {
			c := *m
			u.Members = append(u.Members, &c)
		} else {
			u.Gone = append(u.Gone, id)
		}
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
	if len(u.Members) == 0 && len(u.Gone) == 0 && len(u.Events) == 0 && u.Seen == nil {
		return nil
	}
	return u
}

// ---------------------------------------------------------------- member side

// liveSession connects to the host's live link and stays in it until the connection
// drops (code 0 and the error), the host says goodbye (liveBye), the host refuses
// (its HTTP status: 404 means an older host without the live link), or quit closes.
func (f *fleet) liveSession(quit chan struct{}) (int, error) {
	f.mu.Lock()
	addr, tok, ver, pin := f.addr, f.token, 2, f.pin
	if f.linkV == 1 {
		ver = 1
	}
	f.mu.Unlock()
	if pin == nil {
		pin = &fleetPin{}
	}
	proto := map[int]string{1: fleetProto, 2: fleetProto2}[ver]
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	raw, err := f.dialRaw(ctx, addr)
	cancel()
	if err != nil {
		return 0, err
	}
	relayed := isRelayed(raw)
	t0 := time.Now()
	conn := tls.Client(raw, tlsConfPin(pin))
	stop := make(chan struct{})
	defer close(stop)
	go func() { // leaving closes the connection, which ends the reads below
		select {
		case <-quit:
		case <-stop:
		}
		_ = conn.Close()
	}()
	_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
	if err := conn.Handshake(); err != nil {
		dlog.Warnf("fleet", "member: TLS with the host failed: %v", err)
		return 0, err
	}
	host, _, _ := net.SplitHostPort(addr)
	req := "GET /fleet/live HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: " + proto + "\r\nConnection: Upgrade\r\nAuthorization: Bearer " + tok + "\r\n\r\n"
	if _, err := io.WriteString(conn, req); err != nil {
		return 0, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		return 0, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
		resp.Body.Close()
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = resp.Status
		}
		dlog.Infof("fleet", "member: live link refused: %d %s (asked for version %d)", resp.StatusCode, e.Error, ver)
		return resp.StatusCode, errors.New(e.Error)
	}
	dlog.Infof("fleet", "member: live link open: version %d, %s, in %v", ver, map[bool]string{true: "through the relay", false: "direct"}[relayed], time.Since(t0).Round(time.Millisecond))
	var fw *frameW
	got := 0
	defer func() {
		st := "version 1"
		if fw != nil {
			st = fw.stats()
		}
		dlog.Infof("fleet", "member: live link closed after %v: got %d updates; %s", time.Since(t0).Round(time.Second), got, st)
	}()
	_ = conn.SetDeadline(time.Time{})
	f.mu.Lock()
	f.linkVia = map[bool]string{true: "relay", false: "direct"}[relayed]
	f.mu.Unlock()

	werr := make(chan error, 1)
	if ver >= 2 {
		br = frameR(br, 2)
		fw = newFrameW(bufio.NewWriter(conn), 2)
		go f.liveWriter2(conn, fw, relayed, stop, werr)
	} else {
		go f.liveWriter1(conn, stop, werr)
	}

	for {
		_ = conn.SetReadDeadline(time.Now().Add(liveIdle))
		var u liveMsg
		if err := readFrame(br, liveMaxToMember, &u); err != nil {
			select {
			case e := <-werr:
				dlog.Infof("fleet", "member: write to the host failed: %v", e)
				return 0, e
			default:
			}
			dlog.Infof("fleet", "member: read from the host ended: %v", err)
			return 0, err
		}
		got++
		if dlog.Enabled(dlog.Debug) && (u.Full || len(u.Events) > 0 || u.T == "bye") {
			dlog.Debugf("fleet", "member ← host: %s", liveSummary(&u))
		}
		f.mu.Lock()
		if f.quit != quit {
			f.mu.Unlock()
			return 0, errors.New("left")
		}
		if u.T == "bye" {
			switch u.Reason {
			case "removed":
				f.lastErr = "The host removed you from the fleet."
			case "closed":
				f.lastErr = "The host closed the fleet."
			default:
				f.lastErr = "You left the fleet."
			}
			f.mu.Unlock()
			return liveBye, nil
		}
		if u.T == "u" {
			f.linkV = ver
			if ver >= 2 {
				f.apply2Locked(&u)
			}
			f.applyLiveLocked(&u)
			// a host never has more than fleetMaxMembers: one that sends more (a modified one) would grow the list
			// without end, so the link drops (stress test 12-20)
			if len(f.view.Members) > fleetMaxMembers || len(f.mcache) > fleetMaxMembers {
				n := max(len(f.view.Members), len(f.mcache))
				f.view, f.mcache = nil, nil
				f.mu.Unlock()
				dlog.Warnf("fleet", "member: the host sent %d members (at most %d): dropping the link", n, fleetMaxMembers)
				return 0, fmt.Errorf("the host sent too many members (%d)", n)
			}
		}
		f.mu.Unlock()
	}
}

// liveWriter1 (version 1): my status whenever it changes, else a ping every 5 s
func (f *fleet) liveWriter1(conn net.Conn, stop chan struct{}, werr chan error) {
	bw := bufio.NewWriter(conn)
	var sent json.RawMessage
	first := true
	sentName := f.joinedName()
	t := time.NewTicker(livePing)
	defer t.Stop()
	for {
		f.mu.Lock()
		me := f.me
		f.mu.Unlock()
		var msg liveMsg
		if nm := f.nameMsg(&sentName); nm != nil {
			_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := writeFrame(bw, nm); err != nil {
				werr <- err
				_ = conn.Close()
				return
			}
		}
		if first || !bytes.Equal(me, sent) {
			msg = liveMsg{T: "st", Status: me}
			sent, first = me, false
		} else {
			msg = liveMsg{T: "ping"}
		}
		_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if err := writeFrame(bw, msg); err != nil {
			werr <- err
			_ = conn.Close()
			return
		}
		select {
		case <-stop:
			return
		case <-f.meWake:
			select { // at most a few updates a second
			case <-stop:
				return
			case <-time.After(200 * time.Millisecond):
			}
		case <-t.C:
		}
	}
}

// applyLiveLocked folds a host update into the member's copy of the fleet.
func (f *fleet) applyLiveLocked(u *liveMsg) {
	if f.state != "live" && f.state != "connecting" {
		f.event("back", "Reconnected to the fleet")
	}
	f.state, f.lastErr, f.lastOK, f.link = "live", "", nowMs(), "live"
	if u.Now > 0 {
		f.skew = nowMs() - u.Now
	}
	if u.Full || f.view == nil {
		f.view = &fleetView{Name: u.Name, You: u.You, Members: u.Members, Events: u.Events, Now: u.Now, SquadNames: cleanNames(u.Squads)}
		if f.view.Members == nil {
			f.view.Members = []*fleetMember{}
		}
		if u.Name != "" {
			f.name = u.Name
		}
	} else {
		v := f.view
		idx := map[string]int{}
		for i, m := range v.Members {
			idx[m.ID] = i
		}
		for _, m := range u.Members {
			if i, ok := idx[m.ID]; ok {
				v.Members[i] = m
			} else {
				idx[m.ID] = len(v.Members)
				v.Members = append(v.Members, m)
			}
		}
		if len(u.Gone) > 0 {
			gone := map[string]bool{}
			for _, id := range u.Gone {
				gone[id] = true
			}
			keep := v.Members[:0]
			for _, m := range v.Members {
				if !gone[m.ID] {
					keep = append(keep, m)
				}
			}
			v.Members = keep
		}
		if len(u.Events) > 0 {
			v.Events = append(v.Events, u.Events...)
			if len(v.Events) > 60 {
				v.Events = append([]fleetEvent(nil), v.Events[len(v.Events)-60:]...)
			}
		}
		v.Now = u.Now
	}
	for _, m := range f.view.Members {
		if s, ok := u.Seen[m.ID]; ok {
			m.Seen = s
		}
	}
	sort.SliceStable(f.view.Members, func(i, j int) bool {
		a, b := f.view.Members[i], f.view.Members[j]
		if a.Host != b.Host {
			return a.Host
		}
		return a.Joined < b.Joined
	})
}

// cleanNames: squad nicknames from the host, cleaned again on arrival (a modified host could send anything).
func cleanNames(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := map[string]string{}
	for k, v := range in {
		if sq, err := normSquad(k); err == nil && sq != "" {
			if n := cleanSquadName(v); n != "" {
				out[sq] = n
			}
		}
	}
	return out
}

// liveSummary: an update as a debug log line (counts and log lines, not statuses)
func liveSummary(u *liveMsg) string {
	var ev []string
	for _, e := range u.Events {
		ev = append(ev, e.Kind+": "+e.Text)
	}
	return fmt.Sprintf("%s full=%v members=%d patches=%d gone=%d events=%q reason=%s", u.T, u.Full, len(u.Members), len(u.P), len(u.Gone), ev, u.Reason)
}

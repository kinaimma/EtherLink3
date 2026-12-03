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

import (
	"bufio"
	"bytes"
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
	"time"
)

const (
	fleetProto      = "etherlink-fleet/1"
	liveIdle        = 20 * time.Second // drop a connection silent this long
	livePing        = 5 * time.Second
	liveMaxToHost   = 4<<10 + fleetStatusMax
	liveMaxToMember = 8 << 20
	liveBye         = -1 // liveSession's code when the host said goodbye
)

type liveMsg struct {
	T       string           `json:"t"`
	Status  json.RawMessage  `json:"status,omitempty"`
	Full    bool             `json:"full,omitempty"`
	Name    string           `json:"name,omitempty"`
	You     string           `json:"you,omitempty"`
	Members []*fleetMember   `json:"m,omitempty"`
	Gone    []string         `json:"gone,omitempty"`
	Events  []fleetEvent     `json:"ev,omitempty"`
	Seen    map[string]int64 `json:"seen,omitempty"`
	Now     int64            `json:"now,omitempty"`
	Reason  string           `json:"reason,omitempty"`
}

func writeFrame(w *bufio.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	var h [4]byte
	binary.BigEndian.PutUint32(h[:], uint32(len(b)))
	if _, err := w.Write(h[:]); err != nil {
		return err
	}
	if _, err := w.Write(b); err != nil {
		return err
	}
	return w.Flush()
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
	id    string
	conn  net.Conn
	wake  chan struct{}
	done  chan struct{}
	once  sync.Once
	dirty map[string]bool
	full  bool
	evSeq int64
	bye   string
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

// testNoLive makes a host behave like an older version without the live link (tests only).
var testNoLive bool

func (f *fleet) srvLive(w http.ResponseWriter, r *http.Request) {
	if testNoLive {
		http.NotFound(w, r)
		return
	}
	if !strings.EqualFold(r.Header.Get("Upgrade"), fleetProto) {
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
	_, _ = brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: " + fleetProto + "\r\nConnection: Upgrade\r\n\r\n")
	if brw.Flush() != nil {
		_ = conn.Close()
		return
	}
	lc := &liveConn{id: m.ID, conn: conn, wake: make(chan struct{}, 1), done: make(chan struct{}), dirty: map[string]bool{}, full: true}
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
	f.memberUpdateLocked(m, nil)
	f.mu.Unlock()
	lc.poke()

	go f.liveWriter(lc, brw.Writer)
	f.liveReader(lc, brw.Reader)
	lc.close()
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
			return
		}
		f.mu.Lock()
		m := f.members[lc.id]
		if m == nil || f.mode != "host" {
			f.mu.Unlock()
			return
		}
		var st json.RawMessage
		if msg.T == "st" {
			st = sanitizeStatus(msg.Status)
		}
		f.memberUpdateLocked(m, st)
		f.mu.Unlock()
	}
}

func (f *fleet) liveWriter(lc *liveConn, w *bufio.Writer) {
	defer lc.close()
	tick := time.NewTicker(livePing)
	defer tick.Stop()
	var lastSeen time.Time
	for {
		select {
		case <-lc.done:
			return
		case <-lc.wake:
		case <-tick.C:
		}
		withSeen := time.Since(lastSeen) >= livePing-time.Second
		f.mu.Lock()
		u := f.liveUpdateLocked(lc, withSeen)
		f.mu.Unlock()
		if u == nil {
			continue
		}
		if u.Seen != nil {
			lastSeen = time.Now()
		}
		_ = lc.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
		if writeFrame(w, u) != nil || u.T == "bye" {
			return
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
	if lc.full {
		v := f.viewLocked(lc.id)
		u.Full, u.Name, u.You, u.Members, u.Events = true, v.Name, lc.id, v.Members, v.Events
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
	addr, tok := f.addr, f.token
	f.mu.Unlock()
	raw, err := (&net.Dialer{Timeout: 5 * time.Second}).Dial("tcp", addr)
	if err != nil {
		return 0, err
	}
	conn := tls.Client(raw, f.tlsConf())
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
		return 0, err
	}
	host, _, _ := net.SplitHostPort(addr)
	req := "GET /fleet/live HTTP/1.1\r\nHost: " + host + "\r\nUpgrade: " + fleetProto + "\r\nConnection: Upgrade\r\nAuthorization: Bearer " + tok + "\r\n\r\n"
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
		return resp.StatusCode, errors.New(e.Error)
	}
	_ = conn.SetDeadline(time.Time{})

	// writer: my status whenever it changes, else a ping every 5 s
	werr := make(chan error, 1)
	go func() {
		bw := bufio.NewWriter(conn)
		var sent json.RawMessage
		first := true
		t := time.NewTicker(livePing)
		defer t.Stop()
		for {
			f.mu.Lock()
			me := f.me
			f.mu.Unlock()
			var msg liveMsg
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
	}()

	for {
		_ = conn.SetReadDeadline(time.Now().Add(liveIdle))
		var u liveMsg
		if err := readFrame(br, liveMaxToMember, &u); err != nil {
			select {
			case e := <-werr:
				return 0, e
			default:
			}
			return 0, err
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
			f.applyLiveLocked(&u)
		}
		f.mu.Unlock()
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
		f.view = &fleetView{Name: u.Name, You: u.You, Members: u.Members, Events: u.Events, Now: u.Now}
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

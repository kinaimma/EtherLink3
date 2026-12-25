package fnav

// The relay: a fleet link through FrontierNav when members can't reach the host directly (relay/src/relay.ts).
// FrontierNav only passes bytes along; the fleet's own TLS (with the certificate from the invite) runs inside,
// so it can't read them.
//
// Host: ListenRelay gives a net.Listener; each relayed member arrives as a net.Conn on it, and the fleet's
// normal HTTPS server serves it. Member: DialRelay gives a net.Conn to the host, used like a TCP connection.

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sccompanion/internal/dlog"
)

const (
	relOpen   = 1
	relData   = 2
	relClose  = 3
	relRevoke = 4                // (12-21) host → relay: that player was removed from the fleet
	relChunk  = 16 << 10         // bytes per relayed message
	relBuf    = 4 << 20          // a stream that piles up this much unread is dropped
	relPing   = 30 * time.Second // keepalive ("p", answered "o" by Cloudflare without waking the relay)
)

// RelayURL: the relay's address next to the FrontierNav one (wss://…/v1/ws → wss://…/v1/relay)
func RelayURL(wsURL string) string { return strings.TrimSuffix(wsURL, "/v1/ws") + "/v1/relay" }

// ---------------------------------------------------------------- a buffered net.Conn over relay messages

type relayAddr string

func (a relayAddr) Network() string { return "frontiernav-relay" }
func (a relayAddr) String() string  { return string(a) }

// RelayConn: one relayed stream. Relayed reports true, so the fleet can pace updates for it.
type RelayConn struct {
	mu      sync.Mutex
	buf     []byte
	eof     bool // the other side closed
	closed  bool
	rdl     time.Time
	notify  chan struct{}
	send    func([]byte) error
	onClose func()
	local   net.Addr
	remote  net.Addr
	once    sync.Once
	t0      time.Time
	st      relayStats
	acct    int64 // the member's FrontierNav account (host side)
}

// relayTotals: bytes and messages through the relay since the host started it (all streams)
type relayTotals struct{ inB, outB, inN, outN atomic.Int64 }

// Totals: bytes and messages members sent the host, and the host sent members, through the relay
func (l *RelayListener) Totals() (inB, outB, inMsgs, outMsgs int64) {
	return l.tot.inB.Load(), l.tot.outB.Load(), l.tot.inN.Load(), l.tot.outN.Load()
}

// relayStats: bytes and messages through one stream, for the debug log
type relayStats struct {
	mu             sync.Mutex
	inB, outB      int64
	inMsg, outMsgs int64
}

func (s *relayStats) in(n int)  { s.mu.Lock(); s.inB += int64(n); s.inMsg++; s.mu.Unlock() }
func (s *relayStats) out(n int) { s.mu.Lock(); s.outB += int64(n); s.outMsgs++; s.mu.Unlock() }
func (s *relayStats) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return fmt.Sprintf("in %d msgs %d B, out %d msgs %d B", s.inMsg, s.inB, s.outMsgs, s.outB)
}

func newRelayConn(send func([]byte) error, onClose func(), remote string) *RelayConn {
	return &RelayConn{notify: make(chan struct{}, 1), send: send, onClose: onClose, local: relayAddr("relay"), remote: relayAddr(remote), t0: time.Now()}
}

func (c *RelayConn) Relayed() bool { return true }

func (c *RelayConn) wake() {
	select {
	case c.notify <- struct{}{}:
	default:
	}
}

// push: bytes from the other side (false: too much unread, the stream is dropped)
func (c *RelayConn) push(p []byte) bool {
	c.mu.Lock()
	if c.closed || len(c.buf)+len(p) > relBuf {
		c.mu.Unlock()
		return false
	}
	c.buf = append(c.buf, p...)
	c.mu.Unlock()
	c.wake()
	return true
}

func (c *RelayConn) remoteClosed() {
	c.mu.Lock()
	c.eof = true
	c.mu.Unlock()
	c.wake()
}

func (c *RelayConn) Read(p []byte) (int, error) {
	for {
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			return 0, net.ErrClosed
		}
		if len(c.buf) > 0 {
			n := copy(p, c.buf)
			c.buf = c.buf[n:]
			if len(c.buf) == 0 {
				c.buf = nil
			}
			c.mu.Unlock()
			return n, nil
		}
		if c.eof {
			c.mu.Unlock()
			return 0, io.EOF
		}
		dl := c.rdl
		c.mu.Unlock()
		if dl.IsZero() {
			<-c.notify
			continue
		}
		d := time.Until(dl)
		if d <= 0 {
			return 0, os.ErrDeadlineExceeded
		}
		t := time.NewTimer(d)
		select {
		case <-c.notify:
		case <-t.C:
		}
		t.Stop()
	}
}

func (c *RelayConn) Write(p []byte) (int, error) {
	c.mu.Lock()
	closed := c.closed || c.eof
	c.mu.Unlock()
	if closed {
		return 0, net.ErrClosed
	}
	n := 0
	for len(p) > 0 {
		k := min(len(p), relChunk)
		if err := c.send(p[:k]); err != nil {
			return n, err
		}
		n, p = n+k, p[k:]
	}
	return n, nil
}

func (c *RelayConn) Close() error {
	c.once.Do(func() {
		c.mu.Lock()
		c.closed = true
		c.mu.Unlock()
		c.wake()
		if c.onClose != nil {
			c.onClose()
		}
	})
	return nil
}

func (c *RelayConn) LocalAddr() net.Addr  { return c.local }
func (c *RelayConn) RemoteAddr() net.Addr { return c.remote }
func (c *RelayConn) SetDeadline(t time.Time) error {
	return c.SetReadDeadline(t)
}
func (c *RelayConn) SetReadDeadline(t time.Time) error {
	c.mu.Lock()
	c.rdl = t
	c.mu.Unlock()
	c.wake()
	return nil
}
func (c *RelayConn) SetWriteDeadline(time.Time) error { return nil } // writes go out at once (the WebSocket has its own 15 s limit)

// ---------------------------------------------------------------- member side

// DialRelay connects to a host's fleet through the relay with the ticket from the invite.
func DialRelay(ctx context.Context, wsURL, ticket string) (net.Conn, error) {
	t0 := time.Now()
	ws, err := dialWS(ctx, RelayURL(wsURL), nil, ticket)
	if err != nil {
		dlog.Warnf("relay", "member: couldn't connect to the relay after %v: %v", time.Since(t0).Round(time.Millisecond), err)
		return nil, err
	}
	dlog.Infof("relay", "member: connected to the host through the relay in %v", time.Since(t0).Round(time.Millisecond))
	ws.idle = 90 * time.Second // the keepalive below gets an answer every 30 s; nothing for 90 s means the line is dead
	_ = ws.c.SetReadDeadline(time.Now().Add(ws.idle))
	var st relayStats
	stop := make(chan struct{})
	var once sync.Once
	end := func() {
		once.Do(func() {
			close(stop)
			ws.close()
			dlog.Infof("relay", "member: stream closed by me after %v (%s)", time.Since(t0).Round(time.Second), st.String())
		})
	}
	c := newRelayConn(func(p []byte) error { st.out(len(p)); return ws.write(opBinary, p) }, end, "relay-host")
	go func() {
		defer c.remoteClosed()
		for {
			op, p, err := ws.read()
			if err != nil {
				var ce *CloseError
				if errors.As(err, &ce) {
					dlog.Infof("relay", "member: relay closed the stream: %d %s after %v (%s)", ce.Code, ce.Reason, time.Since(t0).Round(time.Second), st.String())
				} else {
					dlog.Infof("relay", "member: stream ended: %v after %v (%s)", err, time.Since(t0).Round(time.Second), st.String())
				}
				return
			}
			if op == opBinary {
				st.in(len(p))
				if !c.push(p) {
					dlog.Warnf("relay", "member: more than %d unread bytes: dropping the stream", relBuf)
					end()
					return
				}
			}
		}
	}()
	go keepalive(ws, stop)
	return c, nil
}

func keepalive(ws *wsConn, stop chan struct{}) {
	t := time.NewTicker(relPing)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			if ws.write(opText, []byte("p")) != nil {
				return
			}
		}
	}
}

// ---------------------------------------------------------------- host side

// RelayListener: the host's end. It keeps one connection to the relay open (reconnecting with a fresh
// ticket when it drops) and hands each relayed member to Accept.
type RelayListener struct {
	url    string
	ticket func(context.Context) (string, error)
	acc    chan net.Conn
	ctx    context.Context
	cancel context.CancelFunc
	accEnd chan struct{} // CloseAccept: no new members, the open streams go on
	accOne sync.Once

	tot relayTotals // (12-21) everything through this host's relay, for the debug log and the usage report

	mu    sync.Mutex
	ws    *wsConn
	conns map[uint32]*RelayConn
	state string // connecting | open | failed
	err   string
}

// ListenRelay starts the host's relay connection. ticket asks FrontierNav for a host ticket (each connect).
func ListenRelay(wsURL string, ticket func(context.Context) (string, error)) *RelayListener {
	ctx, cancel := context.WithCancel(context.Background())
	l := &RelayListener{url: RelayURL(wsURL), ticket: ticket, acc: make(chan net.Conn, 16), accEnd: make(chan struct{}), ctx: ctx, cancel: cancel, conns: map[uint32]*RelayConn{}, state: "connecting"}
	go l.loop()
	return l
}

// State: connecting | open | failed (with the last error)
func (l *RelayListener) State() (string, string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.state, l.err
}

func (l *RelayListener) setState(s, e string) { l.mu.Lock(); l.state, l.err = s, e; l.mu.Unlock() }

func (l *RelayListener) loop() {
	wait := time.Second
	for {
		up := time.Now()
		err := l.session()
		l.dropAll()
		if l.ctx.Err() != nil {
			return
		}
		l.setState("failed", errText(err))
		dlog.Warnf("relay", "host: relay connection ended after %v: %v", time.Since(up).Round(time.Second), err)
		var he *HTTPError
		var ce *CloseError
		if errors.As(err, &ce) && (ce.Code == 4005 || ce.Code == 4003) {
			// 4005: another copy of Ether Link on this account opened its relay (it hosts now); 4003: the account is
			// banned, deleted or out of FrontierNav. Reconnecting would only knock the other copy off in turn, or be
			// refused again: stay off until the fleet is hosted again (stress test 12-20)
			why := map[int]string{4005: "REPLACED", 4003: "BANNED"}[ce.Code]
			l.setState("failed", why)
			dlog.Warnf("relay", "host: relay closed %d (%s): not reconnecting while this fleet is open", ce.Code, why)
			return
		}
		if errors.As(err, &he) && he.Status == 403 { // ticket refused (banned, or this build's server key is wrong): don't hammer
			wait = 5 * time.Minute
		} else if time.Since(up) > time.Minute {
			wait = time.Second
		} else if wait < time.Minute {
			wait *= 2
		}
		dlog.Infof("relay", "host: reconnecting to the relay in %v", wait)
		select {
		case <-l.ctx.Done():
			return
		case <-time.After(wait):
		}
		l.setState("connecting", "")
	}
}

func (l *RelayListener) session() error {
	tctx, cancel := context.WithTimeout(l.ctx, 20*time.Second)
	t0 := time.Now()
	t, err := l.ticket(tctx)
	cancel()
	if err != nil {
		dlog.Warnf("relay", "host: no relay ticket from FrontierNav: %v", err)
		return err
	}
	dlog.Debugf("relay", "host: ticket in %v", time.Since(t0).Round(time.Millisecond))
	dctx, cancel := context.WithTimeout(l.ctx, 15*time.Second)
	ws, err := dialWS(dctx, l.url, nil, t)
	cancel()
	if err != nil {
		return err
	}
	defer ws.close() // every way out, read errors too
	dlog.Infof("relay", "host: relay open in %v; relayed members can join", time.Since(t0).Round(time.Millisecond))
	ws.idle = 90 * time.Second
	_ = ws.c.SetReadDeadline(time.Now().Add(ws.idle))
	l.mu.Lock()
	l.ws, l.state, l.err = ws, "open", ""
	l.mu.Unlock()
	stop := make(chan struct{})
	defer close(stop)
	go keepalive(ws, stop)
	go func() {
		select {
		case <-l.ctx.Done():
			ws.close()
		case <-stop:
		}
	}()
	for {
		op, p, err := ws.read()
		if err != nil {
			return err
		}
		if op != opBinary || len(p) < 5 {
			continue
		}
		sid := binary.BigEndian.Uint32(p[1:5])
		switch p[0] {
		case relOpen:
			var o struct {
				A int64 `json:"a"`
			}
			_ = json.Unmarshal(p[5:], &o)
			l.mu.Lock()
			old := l.conns[sid]
			l.mu.Unlock()
			c := l.newConn(ws, sid, o.A)
			if old != nil { // the relay reused an open stream's id: that stream is over (its writes would go to the new one)
				dlog.Warnf("relay", "host: stream %08x opened again: closing the old one", sid)
				old.remoteClosed()
				_ = old.Close() // no CLOSE frame: the id is the new stream's now
			}
			dlog.Infof("relay", "host: member stream %08x opened (FrontierNav account %d)", sid, o.A)
			select {
			case l.acc <- c:
			default: // nobody accepting: refuse
				dlog.Warnf("relay", "host: stream %08x refused: the fleet isn't accepting", sid)
				_ = c.Close()
			}
		case relData:
			l.mu.Lock()
			c := l.conns[sid]
			l.mu.Unlock()
			l.tot.inB.Add(int64(len(p) - 5))
			l.tot.inN.Add(1)
			if c != nil {
				c.st.in(len(p) - 5)
				if !c.push(p[5:]) {
					dlog.Warnf("relay", "host: stream %08x has more than %d unread bytes: dropped", sid, relBuf)
					_ = c.Close()
				}
			}
		case relClose:
			l.mu.Lock()
			c := l.conns[sid]
			delete(l.conns, sid)
			l.mu.Unlock()
			if c != nil {
				dlog.Infof("relay", "host: member stream %08x closed by the member or the relay after %v (%s)", sid, time.Since(c.t0).Round(time.Second), c.st.String())
				c.remoteClosed()
			}
		}
	}
}

func relFrame(t byte, sid uint32, p []byte) []byte {
	b := make([]byte, 5+len(p))
	b[0] = t
	binary.BigEndian.PutUint32(b[1:5], sid)
	copy(b[5:], p)
	return b
}

func (l *RelayListener) newConn(ws *wsConn, sid uint32, acct int64) *RelayConn {
	var c *RelayConn
	c = newRelayConn(func(p []byte) error {
		c.st.out(len(p))
		l.tot.outB.Add(int64(len(p)))
		l.tot.outN.Add(1)
		return ws.write(opBinary, relFrame(relData, sid, p))
	}, func() {
		l.mu.Lock()
		mine := l.conns[sid] == c
		if mine {
			delete(l.conns, sid)
		}
		l.mu.Unlock()
		if mine {
			dlog.Infof("relay", "host: member stream %08x closed by me after %v (%s)", sid, time.Since(c.t0).Round(time.Second), c.st.String())
			_ = ws.write(opBinary, relFrame(relClose, sid, nil))
		}
	}, "frontiernav-"+itoa(acct))
	c.acct = acct
	l.mu.Lock()
	l.conns[sid] = c
	l.mu.Unlock()
	return c
}

// Revoke (12-21): that player was removed from the fleet or turned away: the relay ends their streams and refuses
// their ticket for this fleet from now on. Their streams here are closed too.
func (l *RelayListener) Revoke(acct int64) {
	l.mu.Lock()
	ws := l.ws
	var mine []*RelayConn
	for _, c := range l.conns {
		if c.acct == acct {
			mine = append(mine, c)
		}
	}
	l.mu.Unlock()
	if ws != nil {
		b, _ := json.Marshal(map[string]int64{"a": acct})
		if err := ws.write(opBinary, relFrame(relRevoke, 0, b)); err != nil {
			dlog.Warnf("relay", "host: couldn't tell the relay to remove account %d: %v", acct, err)
		} else {
			dlog.Infof("relay", "host: told the relay to remove account %d from this fleet", acct)
		}
	}
	for _, c := range mine {
		_ = c.Close()
	}
}

func (l *RelayListener) dropAll() {
	l.mu.Lock()
	cs := l.conns
	l.conns, l.ws = map[uint32]*RelayConn{}, nil
	l.mu.Unlock()
	for _, c := range cs {
		c.remoteClosed()
	}
}

func (l *RelayListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.acc:
		return c, nil
	case <-l.ctx.Done():
		return nil, net.ErrClosed
	case <-l.accEnd:
		return nil, net.ErrClosed
	}
}

// CloseAccept stops taking new members but keeps the relay open, so the open streams can say goodbye
func (l *RelayListener) CloseAccept() { l.accOne.Do(func() { close(l.accEnd) }) }

func (l *RelayListener) Close() error {
	dlog.Infof("relay", "host: relay closed (fleet ended)")
	l.cancel()
	l.mu.Lock()
	ws := l.ws
	l.mu.Unlock()
	if ws != nil {
		ws.close()
	}
	l.dropAll()
	return nil
}

func (l *RelayListener) Addr() net.Addr { return relayAddr("frontiernav-relay") }

func itoa(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

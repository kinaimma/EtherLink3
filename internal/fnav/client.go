package fnav

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	mrand "math/rand/v2"
	"net"
	"sccompanion/internal/dlog"
	"sort"
	"strings"
	"sync"
	"time"
)

var b64 = base64.StdEncoding

// Identity: this install's FrontierNav account. Kept in its own file next to the settings, never shown to the page.
type Identity struct {
	Acct        string            `json:"acct"`             // Ed25519 seed (base64): the account
	Box         string            `json:"box"`              // X25519 private key (base64): sealed invites
	Backup      string            `json:"backup,omitempty"` // the backup code, so Settings › Backup code can show it again
	BackupSaved bool              `json:"backupSaved,omitempty"`
	Linked      bool              `json:"linked,omitempty"` // the server knows this account and it has a key
	Pins        map[string]string `json:"pins,omitempty"`   // friend handle (lower case) → account key seen first (warns if it changes)
}

// NewIdentity: a fresh account key pair and box key
func NewIdentity() *Identity {
	seed := make([]byte, 32)
	_, _ = rand.Read(seed)
	bx, _ := ecdh.X25519().GenerateKey(rand.Reader)
	return &Identity{Acct: b64.EncodeToString(seed), Box: b64.EncodeToString(bx.Bytes())}
}

func (id *Identity) keys() (ed25519.PrivateKey, *ecdh.PrivateKey, error) {
	s, err := b64.DecodeString(id.Acct)
	if err != nil || len(s) != 32 {
		return nil, nil, errors.New("bad account key")
	}
	bb, err := b64.DecodeString(id.Box)
	if err != nil {
		return nil, nil, err
	}
	bx, err := ecdh.X25519().NewPrivateKey(bb)
	if err != nil {
		return nil, nil, err
	}
	return ed25519.NewKeyFromSeed(s), bx, nil
}

// Options: what the app gives the client
type Options struct {
	URL       string // wss://frontiernav.kinaimma.xyz/v1/ws
	ServerPub []byte // the server identity key (32 bytes), pinned
	App       string // Ether Link's version
	Handle    func() string
	InGame    func() bool
	Load      func() *Identity
	Save      func(*Identity) error
	OnChange  func()
}

// Event: something the page shows once (pop-ups): invites, friend requests, answers
type Event struct {
	N    int64          `json:"n"`
	T    string         `json:"t"`
	At   int64          `json:"at"`
	Data map[string]any `json:"data"`
}

// Status values: off · connecting · linked · lost · busy · needkey · update · banned · error
type Client struct {
	o Options

	mu       sync.Mutex
	status   string
	errCode  string
	errMin   string
	me       map[string]any
	events   []Event
	evN      int64
	ws       *wsConn
	c2s, s2c []byte
	outSeq   uint64
	inSeq    uint64
	h        []byte
	waits    map[string]chan map[string]any
	refN     int64
	cancel   context.CancelFunc
	wantRun  bool
	wake     chan struct{}
	inGame   bool
	hostWant string // (12-24) what friends should see of the fleet I host: JSON of the "host" message ("" = nothing yet)
	hostSent string // what this connection last told the server ("off" right after signing in)
	geidWant string // (12-24) my player id from Game.log, for friends ("" = not known yet)
	geidSent string
	lastTry  time.Time
	pending  *Identity  // a restored identity waiting to be saved once it signs in
	regCur   *regReq    // the Link or Restore on its way
	pinMu    sync.Mutex // pins: one load-change-save at a time
}

func New(o Options) *Client {
	return &Client{o: o, status: "off", waits: map[string]chan map[string]any{}, wake: make(chan struct{}, 1)}
}

// Configured: the build has a server address and key
func (c *Client) Configured() bool {
	return c.o.URL != "" && len(c.o.ServerPub) == ed25519.PublicKeySize
}

// State: what the page shows
func (c *Client) State() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := map[string]any{"status": c.status, "configured": c.Configured(), "evn": c.evN}
	if c.errCode != "" {
		out["err"] = c.errCode
	}
	if c.errMin != "" {
		out["min"] = c.errMin
	}
	if c.me != nil {
		out["me"] = c.me
	}
	if id := c.o.Load(); id != nil {
		out["linked"] = id.Linked
		out["backupSaved"] = id.BackupSaved
		out["hasBackup"] = id.Backup != ""
	}
	return out
}

// Events after n (the page polls)
func (c *Client) Events(after int64) []Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []Event
	for _, e := range c.events {
		if e.N > after {
			out = append(out, e)
		}
	}
	return out
}

// Push: an event from the app itself (party pop-ups)
func (c *Client) Push(t string, data map[string]any) {
	c.mu.Lock()
	c.evN++
	c.events = append(c.events, Event{N: c.evN, T: t, At: time.Now().Unix(), Data: data})
	if len(c.events) > 100 {
		c.events = c.events[len(c.events)-100:]
	}
	c.mu.Unlock()
	c.changed()
}

func (c *Client) changed() {
	if c.o.OnChange != nil {
		c.o.OnChange()
	}
}

func (c *Client) setStatus(s, code string) {
	c.mu.Lock()
	ch := c.status != s || c.errCode != code
	old := c.status
	c.status, c.errCode = s, code
	c.mu.Unlock()
	if ch {
		info("status %s → %s %s", old, s, code)
		c.changed()
	}
}

// Start: connect and stay connected (reconnects with backoff). Does nothing until an account is linked.
func (c *Client) Start() {
	c.mu.Lock()
	if c.wantRun || !c.Configured() {
		c.mu.Unlock()
		return
	}
	c.wantRun = true
	ctx, cancel := context.WithCancel(context.Background())
	c.cancel = cancel
	c.mu.Unlock()
	go c.loop(ctx)
}

// Stop: disconnect and stay off
func (c *Client) Stop() {
	c.mu.Lock()
	c.wantRun = false
	if c.cancel != nil {
		c.cancel()
		c.cancel = nil
	}
	ws := c.ws
	c.mu.Unlock()
	if ws != nil {
		ws.close()
	}
	c.setStatus("off", "")
}

// Running: Start was called and Stop wasn't
func (c *Client) Running() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.wantRun }

func (c *Client) loop(ctx context.Context) {
	wait := 2 * time.Second
	for ctx.Err() == nil {
		c.setStatus("connecting", "")
		up := time.Now()
		err := c.session(ctx, nil)
		if time.Since(up) > time.Minute { // it was connected for a while: a fresh drop, not a run of failures
			wait = 2 * time.Second
		}
		if ctx.Err() != nil {
			return
		}
		var he *HTTPError
		var ce *CloseError
		next := wait
		switch {
		case errors.As(err, &he) && (he.Status == 429 || he.Status == 503):
			// too many connections from here, or the server is full: the server's own wait (30–60 s), never
			// faster than every 30 s, longer each time it repeats (stress test 12-20)
			if he.Limit {
				c.setStatus("lost", "LIMIT")
			} else {
				c.setStatus("busy", "BUSY")
			}
			next = he.Retry
			if next <= 0 && !he.Limit { // no Retry-After: Cloudflare's own daily limit, as before: every 10 minutes
				next = 10 * time.Minute
			}
			if next < 30*time.Second {
				next = 30 * time.Second
			}
			if wait > next {
				next = wait
			}
			wait = min(wait*2, 10*time.Minute)
		case errors.Is(err, errNeedKey):
			c.setStatus("needkey", "NEED_KEY")
			c.idle(ctx, 0)
			continue
		case errors.As(err, &ce) && ce.Reason == "TOO_MANY":
			// signed in from more copies of the app than the server keeps (two Ether Links on one PC, the same key on
			// several PCs): this one, the oldest, stays off until Connect is pressed, so the copies don't take turns
			// knocking each other off
			c.setStatus("lost", "TOO_MANY")
			c.idle(ctx, 0)
			wait = 2 * time.Second
			continue
		case errors.As(err, &ce) && (ce.Reason == "UPDATE" || ce.Reason == "BANNED" || ce.Reason == "DELETED"):
			c.setStatus(map[string]string{"UPDATE": "update", "BANNED": "banned", "DELETED": "off"}[ce.Reason], ce.Reason)
			c.idle(ctx, 0)
			continue
		case errors.As(err, &ce) && (ce.Reason == "LEFT" || ce.Reason == "GROUP_RESET" || ce.Reason == "GROUP_BANNED" || ce.Reason == "KEY_RESET"):
			c.setStatus("needkey", ce.Reason)
			if id := c.o.Load(); id != nil {
				id.Linked = false
				_ = c.o.Save(id)
			}
			c.idle(ctx, 0)
			continue
		default:
			c.setStatus("lost", errText(err))
			// an ordinary drop: at most a minute apart, also right after a run of limit refusals (regression check 12-20)
			next = min(next, 60*time.Second)
			wait = min(wait*2, 60*time.Second)
		}
		// up to a quarter more, at random: after a server restart every copy would otherwise reconnect in the same
		// second (regression check 12-20)
		next += time.Duration(mrand.Int64N(int64(next/4) + 1))
		info("session ended: %v; next try in %v", err, next)
		c.idle(ctx, next)
	}
}

// idle: wait d (0 = until woken by Link/Restore/Retry)
func (c *Client) idle(ctx context.Context, d time.Duration) {
	var t <-chan time.Time
	if d > 0 {
		t = time.After(d)
	}
	select {
	case <-ctx.Done():
	case <-c.wake:
	case <-t:
	}
}

// Retry: reconnect now
func (c *Client) Retry() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

func errText(err error) string {
	if err == nil {
		return ""
	}
	s := err.Error()
	// plain words for the usual network failures (the full error stays in the debug log)
	var dnsErr *net.DNSError
	var he *HTTPError
	switch {
	case errors.As(err, &dnsErr):
		return "NO_DNS"
	case errors.As(err, &he) && (he.Status == 403 || he.Status == 1020):
		return "BLOCKED"
	case strings.Contains(s, "connection refused"), strings.Contains(s, "i/o timeout"), strings.Contains(s, "connectex"), strings.Contains(s, "network is unreachable"):
		return "NO_NET"
	}
	if len(s) > 120 {
		s = s[:120]
	}
	return s
}

var errNeedKey = errors.New("NEED_KEY")

type regReq struct {
	key, handle string
	restore     string // backup code
	done        chan error
	signedIn    bool          // set by session before it sends nil on done
	fin         chan struct{} // closed when once has its answer (err)
	err         error
}

// session: one connection from hello to close. reg (optional) registers or restores on the way in.
func (c *Client) session(ctx context.Context, reg *regReq) error {
	id := c.o.Load()
	if reg != nil && reg.restore == "" && id == nil {
		// saved (not linked yet) before the server sees it: register binds the access key to this account, so a
		// reply lost on the way must not leave the key bound to an account nobody kept (stress test 12-20)
		id = NewIdentity()
		if err := c.o.Save(id); err != nil {
			return err
		}
	}
	if reg != nil && reg.restore != "" {
		id = nil
	}
	tr, t0 := newTrace(), time.Now()
	mode := "sign in"
	if reg != nil && reg.restore != "" {
		mode = "restore"
	} else if reg != nil {
		mode = "link"
	}
	info("connecting (%s) to %s trace=%s", mode, c.o.URL, tr)
	dctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	ws, err := dialWS(dctx, c.o.URL, nil)
	cancel()
	if err != nil {
		warn("connect failed after %v: %v", time.Since(t0).Round(time.Millisecond), err)
		return err
	}
	dbg("WebSocket open in %v", time.Since(t0).Round(time.Millisecond))
	ws.idle = 90 * time.Second
	defer ws.close()
	defer func() { info("disconnected trace=%s after %v", tr, time.Since(t0).Round(time.Second)) }()
	stop := context.AfterFunc(ctx, func() { ws.close() })
	defer stop()
	// handshake
	eph, _ := ecdh.X25519().GenerateKey(rand.Reader)
	cn := make([]byte, 16)
	_, _ = rand.Read(cn)
	ce := eph.PublicKey().Bytes()
	hello, _ := json.Marshal(map[string]any{"t": "hello", "v": 1, "tr": tr, "app": c.o.App, "ce": b64.EncodeToString(ce), "cn": b64.EncodeToString(cn)})
	if err := ws.write(opText, hello); err != nil {
		return err
	}
	_ = ws.c.SetReadDeadline(time.Now().Add(15 * time.Second))
	op, raw, err := ws.read()
	if err != nil {
		return err
	}
	if op != opText {
		return errors.New("bad hi")
	}
	var hi struct {
		T, Se, Sn, Sig, Min string
		After               *int64
		Crit                bool
	}
	if err := json.Unmarshal(raw, &hi); err != nil || hi.T != "hi" {
		return errors.New("bad hi")
	}
	se, _ := b64.DecodeString(hi.Se)
	sn, _ := b64.DecodeString(hi.Sn)
	sig, _ := b64.DecodeString(hi.Sig)
	if len(se) != 32 || len(sn) != 16 || !ed25519.Verify(c.o.ServerPub, cat([]byte("FN1-hi"), ce, cn, se, sn), sig) {
		dlog.Errorf("fnav", "server signature didn't match the key in this build: not connecting")
		return errors.New("FrontierNav's server signature didn't match: not connecting")
	}
	after := "none"
	if hi.After != nil {
		after = time.Unix(*hi.After, 0).UTC().Format(time.RFC3339)
	}
	dbg("handshake ok in %v (server key checked); minimum app version %q, required after %s, critical=%v", time.Since(t0).Round(time.Millisecond), hi.Min, after, hi.Crit)
	sp, err := ecdh.X25519().NewPublicKey(se)
	if err != nil {
		return err
	}
	shared, err := eph.ECDH(sp)
	if err != nil {
		return err
	}
	hsum := sha256.Sum256(cat([]byte("FN1"), ce, cn, se, sn))
	c.mu.Lock()
	c.ws, c.h, c.outSeq, c.inSeq = ws, hsum[:], 0, 0
	c.c2s, c.s2c = hk(shared, hsum[:], "FN1 c2s", 32), hk(shared, hsum[:], "FN1 s2c", 32)
	c.errMin = hi.Min
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.ws == ws {
			c.ws = nil
		}
		for k, ch := range c.waits {
			close(ch)
			delete(c.waits, k)
		}
		c.mu.Unlock()
	}()
	// reader
	msgs := make(chan map[string]any, 32)
	rerr := make(chan error, 1)
	done := make(chan struct{})
	defer close(done)
	go func() {
		for {
			_ = ws.c.SetReadDeadline(time.Now().Add(90 * time.Second))
			op, raw, err := ws.read()
			if err != nil {
				rerr <- err
				return
			}
			if op == opText && string(raw) == "o" { // keepalive answer (Cloudflare answers "p" without waking the server)
				continue
			}
			if op != opBinary || len(raw) < 8+16 {
				rerr <- errors.New("bad frame")
				return
			}
			seq := binary.BigEndian.Uint64(raw[:8])
			c.mu.Lock()
			want, key := c.inSeq, c.s2c
			c.mu.Unlock()
			if seq != want {
				warn("frame out of sequence: got %d, want %d", seq, want)
				rerr <- errors.New("sequence")
				return
			}
			pt, err := gcmOpen(key, seqIV(seq), raw[8:], "FN1")
			if err != nil {
				rerr <- errors.New("bad frame")
				return
			}
			c.mu.Lock()
			c.inSeq++
			c.mu.Unlock()
			var m map[string]any
			if json.Unmarshal(pt, &m) == nil {
				dbg("← #%d %dB %s", seq, len(pt), summary(m))
				select {
				case msgs <- m:
				case <-done:
					return
				}
			}
		}
	}()
	// restore: fetch the encrypted backup, open it with the code, then sign in as that account
	if reg != nil && reg.restore != "" {
		if err := c.send(map[string]any{"t": "restore", "id": backupID(reg.restore)}); err != nil {
			return err
		}
		m, err := waitFor(msgs, rerr, "backup")
		if err != nil {
			return err
		}
		blob, _ := b64.DecodeString(str(m["blob"]))
		pt, err := backupOpen(reg.restore, blob)
		if err != nil {
			return errors.New("BAD_CODE")
		}
		id = &Identity{}
		if json.Unmarshal(pt, id) != nil || id.Acct == "" {
			return errors.New("BAD_CODE")
		}
		id.Backup, id.BackupSaved, id.Linked = NormKey(reg.restore), true, true
		info("backup opened: account %s", dlog.Short(id.Acct))
	}
	if id == nil {
		return errNeedKey
	}
	acct, box, err := id.keys()
	if err != nil {
		return err
	}
	pub := acct.Public().(ed25519.PublicKey)
	bpub := box.PublicKey().Bytes()
	handle := ""
	if c.o.Handle != nil {
		handle = c.o.Handle()
	}
	st := "online"
	if c.o.InGame != nil && c.o.InGame() {
		st = "game"
	}
	auth := map[string]any{"t": "auth", "acct": b64.EncodeToString(pub), "box": b64.EncodeToString(bpub),
		"bsig": b64.EncodeToString(ed25519.Sign(acct, cat([]byte("FN1-box"), bpub))), "sig": b64.EncodeToString(ed25519.Sign(acct, cat([]byte("FN1-auth"), hsum[:]))), "s": st}
	if handle != "" {
		auth["handle"] = handle
	}
	if err := c.send(auth); err != nil {
		return err
	}
	m, err := waitFor(msgs, rerr, "me")
	if err != nil && err.Error() == "NEED_KEY" && reg != nil && reg.key != "" {
		kp := keyPair(reg.key)
		kpub := kp.Public().(ed25519.PublicKey)
		h := reg.handle
		if h == "" {
			h = handle
		}
		info("no key on this account yet: registering with the access key (key itself not sent)")
		if err := c.send(map[string]any{"t": "register", "handle": h, "s": st, "kpub": b64.EncodeToString(kpub),
			"ksig": b64.EncodeToString(ed25519.Sign(kp, cat([]byte("FN1-reg"), hsum[:], pub)))}); err != nil {
			return err
		}
		m, err = waitFor(msgs, rerr, "me")
	}
	if err != nil {
		if err.Error() == "NEED_KEY" {
			if reg != nil && reg.restore != "" { // a restored account that has no key right now: keep it, link a key to it
				id.Linked = false
				_ = c.o.Save(id)
				return errNeedKey
			}
			if id.Linked {
				id.Linked = false
				_ = c.o.Save(id)
			}
			return errNeedKey
		}
		return err
	}
	// signed in
	if !id.Linked {
		id.Linked = true
	}
	if err := c.o.Save(id); err != nil {
		return err
	}
	c.mu.Lock()
	c.me = m
	c.inGame = st == "game"
	c.hostSent = `{"off":true,"t":"host"}` // a new connection starts with nothing hosted
	c.geidSent = ""
	c.mu.Unlock()
	info("signed in as %s (%s) trace=%s in %v", str(m["handle"]), st, tr, time.Since(t0).Round(time.Millisecond))
	c.setStatus("linked", "")
	c.syncHost()
	c.syncGeid()
	if reg != nil {
		reg.signedIn = true
		reg.done <- nil
		reg = nil
	}
	// a backup copy of the account on the server, under a code only this PC knows
	if id.Backup == "" || !hasBackup(m) {
		if id.Backup == "" {
			id.Backup = NewBackupCode()
			_ = c.o.Save(id)
		}
		info("uploading the encrypted account backup")
		payload, _ := json.Marshal(Identity{Acct: id.Acct, Box: id.Box})
		_ = c.send(map[string]any{"t": "backup", "id": backupID(id.Backup), "blob": b64.EncodeToString(backupSeal(id.Backup, payload))})
	}
	ping := time.NewTicker(30 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-rerr:
			return err
		case <-ping.C:
			_ = ws.write(opText, []byte("p")) // keepalive: answered "o" by Cloudflare; any frame resets the 90 s read limit
			c.syncInGame()
			c.syncHost()
			c.syncGeid()
		case m := <-msgs:
			if err := c.onMsg(m); err != nil {
				return err
			}
		}
	}
}

func hasBackup(me map[string]any) bool { b, _ := me["hasBackup"].(bool); return b }

func waitFor(msgs chan map[string]any, rerr chan error, t string) (map[string]any, error) {
	tm := time.After(15 * time.Second)
	for {
		select {
		case m := <-msgs:
			switch str(m["t"]) {
			case t:
				return m, nil
			case "err":
				return nil, errors.New(str(m["code"]))
			}
		case err := <-rerr:
			return nil, err
		case <-tm:
			return nil, errors.New("timed out")
		}
	}
}

func (c *Client) onMsg(m map[string]any) error {
	t := str(m["t"])
	if ref := str(m["ref"]); ref != "" {
		c.mu.Lock()
		ch := c.waits[ref]
		delete(c.waits, ref)
		c.mu.Unlock()
		if ch != nil {
			ch <- m
			close(ch)
		}
		if t == "ok" || t == "err" || t == "res" || t == "who" {
			return nil
		}
	}
	switch t {
	case "me":
		c.mu.Lock()
		c.me = m
		c.mu.Unlock()
		c.changed()
	case "pres":
		// copy on write: State() hands c.me out and the page's poll encodes it after the lock (stress test 12-20)
		c.mu.Lock()
		if fs, ok := c.me["friends"].([]any); ok {
			nfs := make([]any, len(fs))
			copy(nfs, fs)
			for i, f := range fs {
				if fm, ok := f.(map[string]any); ok && strings.EqualFold(str(fm["h"]), str(m["h"])) {
					nf := make(map[string]any, len(fm))
					for k, v := range fm {
						nf[k] = v
					}
					nf["s"], nf["seen"], nf["v"], nf["host"], nf["g"] = m["s"], m["seen"], m["v"], m["host"], m["g"]
					nfs[i] = nf
				}
			}
			nme := make(map[string]any, len(c.me))
			for k, v := range c.me {
				nme[k] = v
			}
			nme["friends"] = nfs
			c.me = nme
		}
		c.mu.Unlock()
		c.changed()
	case "freq", "facc", "fgone":
		c.Push(t, m)
		_ = c.send(map[string]any{"t": "me"})
	case "inv", "invr", "jreq", "jdec": // (12-24) jreq / jdec: a friend asks to join my fleet / turns my ask down
		c.Push(t, m)
	case "bye":
		return &CloseError{Code: 4001, Reason: str(m["why"])}
	case "err":
		if str(m["code"]) == "UPDATE" {
			c.mu.Lock()
			c.errMin = str(m["min"])
			c.mu.Unlock()
			return &CloseError{Code: 4000, Reason: "UPDATE"}
		}
	}
	return nil
}

func (c *Client) send(m map[string]any) error {
	b, _ := json.Marshal(m)
	c.mu.Lock()
	ws, key, seq := c.ws, c.c2s, c.outSeq
	if ws == nil {
		c.mu.Unlock()
		return errors.New("not connected")
	}
	c.outSeq++
	frame := make([]byte, 8, 8+len(b)+16)
	binary.BigEndian.PutUint64(frame, seq)
	frame = append(frame, gcmSeal(key, seqIV(seq), b, "FN1")...)
	err := ws.write(opBinary, frame) // under c.mu so frames go out in sequence order
	c.mu.Unlock()
	if err != nil {
		warn("→ #%d %s: send failed: %v", seq, str(m["t"]), err)
	} else {
		dbg("→ #%d %dB %s", seq, len(b), summary(m))
	}
	return err
}

// Call: send a request and wait for its answer (ok / err / res / who)
func (c *Client) Call(m map[string]any) (map[string]any, error) {
	c.mu.Lock()
	c.refN++
	ref := fmt.Sprintf("r%d", c.refN)
	ch := make(chan map[string]any, 1)
	c.waits[ref] = ch
	c.mu.Unlock()
	m["ref"] = ref
	if _, ok := m["id"]; !ok {
		m["id"] = ref
	}
	t0, t := time.Now(), str(m["t"])
	if err := c.send(m); err != nil {
		c.mu.Lock()
		delete(c.waits, ref)
		c.mu.Unlock()
		return nil, err
	}
	select {
	case r, ok := <-ch:
		ms := time.Since(t0).Round(time.Millisecond)
		if !ok {
			warn("call %s %s: disconnected after %v", t, ref, ms)
			return nil, errors.New("disconnected")
		}
		if str(r["t"]) == "err" {
			info("call %s %s → error %s in %v", t, ref, str(r["code"]), ms)
			return r, errors.New(str(r["code"]))
		}
		dbg("call %s %s → %s in %v", t, ref, str(r["t"]), ms)
		return r, nil
	case <-time.After(15 * time.Second):
		c.mu.Lock()
		delete(c.waits, ref)
		c.mu.Unlock()
		warn("call %s %s: no answer in 15 s", t, ref)
		return nil, errors.New("timed out")
	}
}

// Link: register this install with an access key (first time, or after leaving a group / a reset)
func (c *Client) Link(key, handle string) error {
	if !c.Configured() {
		return errors.New("NOT_CONFIGURED")
	}
	if !KeyLooksValid(key) {
		return errors.New("BAD_KEY")
	}
	return c.once(&regReq{key: key, handle: handle, done: make(chan error, 1)})
}

// Restore: sign in on this PC with a backup code from another install
func (c *Client) Restore(code string) error {
	if !c.Configured() {
		return errors.New("NOT_CONFIGURED")
	}
	if len(NormKey(code)) < 24 {
		return errors.New("BAD_CODE")
	}
	return c.once(&regReq{restore: code, done: make(chan error, 1)})
}

// once: stop the running loop, sign in with reg on a fresh session, then keep that session running.
// One at a time: a second Link or Restore while one is on its way (a double click) waits for that one's answer
// instead of cancelling it half way (stress test 12-20).
func (c *Client) once(reg *regReq) error {
	c.mu.Lock()
	if cur := c.regCur; cur != nil {
		c.mu.Unlock()
		<-cur.fin
		return cur.err
	}
	reg.fin = make(chan struct{})
	c.regCur = reg
	c.mu.Unlock()
	reg.err = c.onceRun(reg)
	c.mu.Lock()
	c.regCur = nil
	c.mu.Unlock()
	close(reg.fin)
	return reg.err
}

func (c *Client) onceRun(reg *regReq) error {
	c.Stop()
	c.mu.Lock()
	c.wantRun = true
	ctx, cancel := context.WithCancel(context.Background())
	c.cancel = cancel
	c.mu.Unlock()
	c.setStatus("connecting", "")
	res := make(chan error, 1)
	go func() {
		err := c.session(ctx, reg)
		select {
		case reg.done <- err:
		default:
		}
		if ctx.Err() == nil {
			// needkey only when signing in failed; a drop after signing in (restore too) reconnects as usual
			if !reg.signedIn && (errors.Is(err, errNeedKey) || reg.restore != "" && err != nil && !isNet(err)) {
				c.mu.Lock()
				c.wantRun = false
				c.mu.Unlock()
				c.setStatus("needkey", errText(err))
				return
			}
			var ce *CloseError
			if errors.As(err, &ce) && ce.Reason == "TOO_MANY" {
				// knocked off by newer copies on this account: stay off until Connect, as loop() does, or this copy
				// signs straight back in and knocks the next one off (regression check 12-20)
				go func() {
					c.setStatus("lost", "TOO_MANY")
					c.idle(ctx, 0)
					if ctx.Err() == nil {
						c.loop(ctx)
					}
				}()
				return
			}
			go c.loop(ctx) // carry on as usual (reconnects)
		}
	}()
	go func() { res <- <-reg.done }()
	select {
	case err := <-res:
		if err != nil {
			var ce *CloseError
			if errors.As(err, &ce) {
				err = errors.New(ce.Reason)
			} else {
				err = errors.New(errText(err)) // NO_DNS / NO_NET / BLOCKED for the page; the full error is in the debug log
			}
			if c.Status() != "linked" {
				c.setStatus("needkey", errText(err))
			}
		}
		return err
	case <-time.After(30 * time.Second):
		return errors.New("timed out")
	}
}

func isNet(err error) bool {
	var he *HTTPError
	return errors.As(err, &he) || strings.Contains(err.Error(), "dial") || strings.Contains(err.Error(), "timed out")
}

// Status: the current connection status word
func (c *Client) Status() string { c.mu.Lock(); defer c.mu.Unlock(); return c.status }

// SetInGame: tell friends whether Star Citizen is running (sent only when it changes)
func (c *Client) SetInGame(on bool) {
	c.mu.Lock()
	ch := c.inGame != on && c.status == "linked"
	c.inGame = on
	c.mu.Unlock()
	if ch {
		_ = c.send(map[string]any{"t": "status", "s": map[bool]string{true: "game", false: "online"}[on]})
	}
}

// SetHost (12-24): the fleet I host, as friends see it beside my status. show false: not hosting, or the host chose
// to hide it. Sent when it changes, and again after each reconnect.
func (c *Client) SetHost(show bool, fleet string, n int) {
	m := map[string]any{"t": "host", "off": true}
	if show {
		m = map[string]any{"t": "host", "fleet": fleet, "n": n}
	}
	b, _ := json.Marshal(m)
	c.mu.Lock()
	c.hostWant = string(b)
	c.mu.Unlock()
	c.syncHost()
}

func (c *Client) syncHost() {
	c.mu.Lock()
	want, sent, linked := c.hostWant, c.hostSent, c.status == "linked"
	c.mu.Unlock()
	if !linked || want == "" || want == sent {
		return
	}
	var m map[string]any
	_ = json.Unmarshal([]byte(want), &m)
	if c.send(m) == nil {
		c.mu.Lock()
		c.hostSent = want
		c.mu.Unlock()
	}
}

// SetGeid (12-24): my player id in the game (Game.log). Friends get it, so their Ether Link can tell who formed an
// in-game party with them. Sent when it changes, and again after each reconnect.
func (c *Client) SetGeid(g string) {
	c.mu.Lock()
	c.geidWant = g
	c.mu.Unlock()
	c.syncGeid()
}

func (c *Client) syncGeid() {
	c.mu.Lock()
	want, sent, linked := c.geidWant, c.geidSent, c.status == "linked"
	c.mu.Unlock()
	if !linked || want == "" || want == sent {
		return
	}
	if c.send(map[string]any{"t": "geid", "g": want}) == nil {
		c.mu.Lock()
		c.geidSent = want
		c.mu.Unlock()
	}
}

func (c *Client) syncInGame() {
	if c.o.InGame != nil {
		c.SetInGame(c.o.InGame())
	}
}

// Invite: a fleet invite to a player, sealed so only they can read the address and join code
func (c *Client) Invite(to, fleetName string, payload map[string]any, auto bool, box, bsig, pub string) error {
	return c.InviteFleet(to, fleetName, payload, auto, box, bsig, pub, "")
}

// InviteFleet: Invite, and when fid is set (the hosted fleet's relay id) the player gets a relay ticket for that
// fleet by accepting in time (12-21)
func (c *Client) InviteFleet(to, fleetName string, payload map[string]any, auto bool, box, bsig, pub, fid string) error {
	pb, _ := b64.DecodeString(pub)
	bb, _ := b64.DecodeString(box)
	sb, _ := b64.DecodeString(bsig)
	if len(pb) != 32 || len(bb) != 32 || !ed25519.Verify(pb, cat([]byte("FN1-box"), bb), sb) {
		return errors.New("NO_BOX")
	}
	if err := c.checkPin(to, pub); err != nil {
		warn("invite to %s refused here: %v", to, err)
		return err
	}
	id := c.o.Load()
	if id == nil {
		return errors.New("NOT_LINKED")
	}
	acct, _, err := id.keys()
	if err != nil {
		return err
	}
	// who it's for, the fleet, when it expires and whether it's automatic go inside the signed, sealed part: the
	// server's copies of them are only for showing (stress test 12-20)
	p := make(map[string]any, len(payload)+4)
	for k, v := range payload {
		p[k] = v
	}
	p["to"], p["fleet"], p["exp"], p["auto"] = to, fleetName, time.Now().Add(InviteTTL).Unix(), auto
	inner, _ := json.Marshal(p)
	signed, _ := json.Marshal(map[string]any{"p": json.RawMessage(inner), "sig": b64.EncodeToString(ed25519.Sign(acct, cat([]byte("FN1-inv"), inner)))})
	sealed, err := sealBox(bb, signed)
	if err != nil {
		return err
	}
	info("invite to %s (fleet %q, auto=%v): sealed %d bytes, fields %s", to, fleetName, auto, len(sealed), fieldNames(payload))
	m := map[string]any{"t": "inv", "to": to, "fleet": fleetName, "box": b64.EncodeToString(sealed), "auto": auto}
	if fid != "" {
		m["fid"] = fid
	}
	_, err = c.Call(m)
	return err
}

// FleetProof (12-21): proof for a fleet host that this player holds the FrontierNav account with this handle: a
// signature with the account key over the host's certificate and the name (fleet_trust.go). nil when not linked.
func (c *Client) FleetProof(hostSum []byte, name string) map[string]any {
	c.mu.Lock()
	me := c.me
	linked := c.status == "linked"
	c.mu.Unlock()
	h := str(me["handle"])
	if !linked || h == "" || !strings.EqualFold(h, name) {
		return nil // not signed in, or the game isn't signed in with this account's handle: nothing to prove
	}
	id := c.o.Load()
	if id == nil {
		return nil
	}
	acct, _, err := id.keys()
	if err != nil {
		return nil
	}
	return map[string]any{"h": h, "sig": b64.EncodeToString(ed25519.Sign(acct, FleetProofMsg(hostSum, name)))}
}

// FleetProofMsg: what FleetProof signs
func FleetProofMsg(hostSum []byte, name string) []byte {
	return cat([]byte("EL-fleet1"), hostSum, []byte(strings.ToLower(name)))
}

// CheckFleetProof (12-21, host side): FrontierNav's key for the handle signed the proof, and FrontierNav says the
// game is signed in with that handle now
func (c *Client) CheckFleetProof(name string, proof map[string]any, hostSum []byte) bool {
	h, sig := str(proof["h"]), str(proof["sig"])
	if h == "" || !strings.EqualFold(h, name) {
		return false
	}
	r, err := c.Call(map[string]any{"t": "who", "h": []string{h}})
	if err != nil {
		warn("checking %s's fleet proof: %v", h, err)
		return false
	}
	list, _ := r["list"].([]any)
	if len(list) == 0 {
		return false
	}
	w, _ := list[0].(map[string]any)
	v, _ := w["v"].(bool)
	pub, _ := b64.DecodeString(str(w["pub"]))
	sb, _ := b64.DecodeString(sig)
	ok := v && len(pub) == ed25519.PublicKeySize && ed25519.Verify(pub, FleetProofMsg(hostSum, name), sb)
	info("fleet proof from %s: verified=%v (FrontierNav says in game with it: %v)", h, ok, v)
	return ok
}

// SetGameHandle (12-21): the game is signed in with another handle now (or back with this account's own)
func (c *Client) SetGameHandle(h string) {
	if c.Status() != "linked" {
		return
	}
	if _, err := c.Call(map[string]any{"t": "gh", "handle": h}); err != nil {
		warn("telling FrontierNav the game handle: %v", err)
	}
}

// InviteTTL: how long an invite can be accepted (the server's 120 s; FrontierNav enforces it with its own clock).
// InviteSkew: how far past the signed expiry an invite is still opened. It only stops an old invite being replayed
// days later, so it's generous: two PCs' clocks can be hours apart (a wrong time zone, a dual-boot PC), and a tight
// window refused every invite on them (regression check 12-20).
const (
	InviteTTL  = 120 * time.Second
	InviteSkew = 24 * time.Hour
)

// OpenInvite: read a received invite (checks the sender's signature against the key FrontierNav gave for them).
// An invite made by this version also carries, signed, who it's for, the fleet, its expiry and auto; an older
// one has none of them (the caller then never joins it by itself).
func (c *Client) OpenInvite(from, fpub, box string) (map[string]any, error) {
	id := c.o.Load()
	if id == nil {
		return nil, errors.New("NOT_LINKED")
	}
	_, bx, err := id.keys()
	if err != nil {
		return nil, err
	}
	raw, _ := b64.DecodeString(box)
	pt, err := openBox(bx, raw)
	if err != nil {
		warn("invite from %s: couldn't open the sealed box", from)
		return nil, errors.New("BAD_INVITE")
	}
	var env struct {
		P   json.RawMessage
		Sig string
	}
	if json.Unmarshal(pt, &env) != nil {
		return nil, errors.New("BAD_INVITE")
	}
	pb, _ := b64.DecodeString(fpub)
	sb, _ := b64.DecodeString(env.Sig)
	if len(pb) != 32 || !ed25519.Verify(pb, cat([]byte("FN1-inv"), env.P), sb) {
		warn("invite from %s: signature didn't match their key", from)
		return nil, errors.New("BAD_INVITE")
	}
	if err := c.checkPin(from, fpub); err != nil {
		warn("invite from %s: %v (their key %s)", from, err, dlog.Short(fpub))
		return nil, err
	}
	info("invite from %s opened: signature and key ok", from)
	var p map[string]any
	if json.Unmarshal(env.P, &p) != nil {
		return nil, errors.New("BAD_INVITE")
	}
	if to, ok := p["to"].(string); ok {
		c.mu.Lock()
		mine := str(c.me["handle"])
		c.mu.Unlock()
		if mine != "" && !strings.EqualFold(to, mine) {
			warn("invite from %s: made for %s, not me (%s)", from, to, mine)
			return nil, errors.New("BAD_INVITE")
		}
	}
	if exp, ok := p["exp"].(float64); ok && time.Now().After(time.Unix(int64(exp), 0).Add(InviteSkew)) {
		info("invite from %s: expired %v ago", from, time.Since(time.Unix(int64(exp), 0)).Round(time.Second))
		return nil, errors.New("EXPIRED")
	}
	return p, nil
}

// checkPin: remember the first account key seen for a handle; refuse if it later changes (KEY_CHANGED)
func (c *Client) checkPin(handle, pub string) error {
	c.pinMu.Lock() // pins change by load, change, save: one at a time, or a pin saved meanwhile is lost
	defer c.pinMu.Unlock()
	id := c.o.Load()
	if id == nil {
		return nil
	}
	k := strings.ToLower(handle)
	if id.Pins == nil {
		id.Pins = map[string]string{}
	}
	if old, ok := id.Pins[k]; ok && old != pub {
		warn("%s's account key changed: remembered %s, FrontierNav now lists %s", handle, dlog.Short(old), dlog.Short(pub))
		return errors.New("KEY_CHANGED")
	}
	if _, ok := id.Pins[k]; !ok {
		id.Pins[k] = pub
		_ = c.o.Save(id)
		info("remembering %s's account key %s (first invite with them)", handle, dlog.Short(pub))
	}
	return nil
}

// KeyChanged: friends whose account key from FrontierNav differs from the one remembered for them
func (c *Client) KeyChanged(friends []any) []string {
	id := c.o.Load()
	if id == nil || id.Pins == nil {
		return nil
	}
	var out []string
	for _, f := range friends {
		fm, _ := f.(map[string]any)
		h, pub := str(fm["h"]), str(fm["pub"])
		if old, ok := id.Pins[strings.ToLower(h)]; ok && pub != "" && old != pub {
			out = append(out, h)
		}
	}
	return out
}

// Trust: remember this account key for a friend from now on (the player confirmed they set up again)
func (c *Client) Trust(handle, pub string) {
	c.pinMu.Lock()
	defer c.pinMu.Unlock()
	id := c.o.Load()
	if id == nil || pub == "" {
		return
	}
	if id.Pins == nil {
		id.Pins = map[string]string{}
	}
	id.Pins[strings.ToLower(handle)] = pub
	_ = c.o.Save(id)
	info("trusted a new key for %s: %s", handle, dlog.Short(pub))
}

// Forget: drop a pinned key (after the player confirms a friend really moved PCs without their backup code)
func (c *Client) Forget(handle string) {
	c.pinMu.Lock()
	defer c.pinMu.Unlock()
	if id := c.o.Load(); id != nil && id.Pins != nil {
		delete(id.Pins, strings.ToLower(handle))
		_ = c.o.Save(id)
	}
}

func cat(parts ...[]byte) []byte { return bytes.Join(parts, nil) }

func str(v any) string { s, _ := v.(string); return s }

func fieldNames(m map[string]any) string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return strings.Join(ks, ",")
}

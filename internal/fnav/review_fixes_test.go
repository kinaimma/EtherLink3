package fnav

// Regression tests for the stress test of 12-20: invites' signed fields, the host relay on close 4005, and Link
// keeping the new account before it registers.

import (
	"bufio"
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestInviteSignedChecks(t *testing.T) {
	spub, spriv, _ := ed25519.GenerateKey(rand.Reader) // the sender's account key
	me := NewIdentity()
	_, bx, _ := me.keys()
	c := New(Options{Load: func() *Identity { x := *me; return &x }, Save: func(*Identity) error { return nil }})
	c.me = map[string]any{"handle": "Bob"}
	seal := func(p map[string]any) string {
		inner, _ := json.Marshal(p)
		env, _ := json.Marshal(map[string]any{"p": json.RawMessage(inner), "sig": b64.EncodeToString(ed25519.Sign(spriv, cat([]byte("FN1-inv"), inner)))})
		box, err := sealBox(bx.PublicKey().Bytes(), env)
		if err != nil {
			t.Fatal(err)
		}
		return b64.EncodeToString(box)
	}
	pub := b64.EncodeToString(spub)
	fresh := time.Now().Add(InviteTTL).Unix()
	if p, err := c.OpenInvite("Alice", pub, seal(map[string]any{"code": "1", "to": "bob", "exp": fresh, "auto": true})); err != nil || p["auto"] != true {
		t.Fatalf("a good invite: %v %v", p, err)
	}
	if _, err := c.OpenInvite("Alice", pub, seal(map[string]any{"code": "1", "to": "Carol", "exp": fresh})); err == nil || err.Error() != "BAD_INVITE" {
		t.Fatalf("an invite for someone else: %v", err)
	}
	old := time.Now().Add(-InviteSkew - time.Minute).Unix()
	if _, err := c.OpenInvite("Alice", pub, seal(map[string]any{"code": "1", "to": "Bob", "exp": old})); err == nil || err.Error() != "EXPIRED" {
		t.Fatalf("an expired invite: %v", err)
	}
	if p, err := c.OpenInvite("Alice", pub, seal(map[string]any{"code": "1"})); err != nil || p["auto"] != nil { // an older Ether Link's
		t.Fatalf("an old-format invite: %v %v", p, err)
	}
}

// wsUpgrade: the server side of a WebSocket upgrade on a hijacked connection
func wsUpgrade(w http.ResponseWriter, r *http.Request) (*bufio.ReadWriter, func(), bool) {
	conn, brw, err := w.(http.Hijacker).Hijack()
	if err != nil {
		return nil, nil, false
	}
	s := sha1.Sum([]byte(r.Header.Get("Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + b64.EncodeToString(s[:]) + "\r\n\r\n")
	brw.Flush()
	return brw, func() { conn.Close() }, true
}

func TestRelayStopsOnReplaced(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		brw, done, ok := wsUpgrade(w, r)
		if !ok {
			return
		}
		defer done()
		p := binary.BigEndian.AppendUint16(nil, 4005)
		brw.Write(append([]byte{0x80 | opClose, byte(len(p) + 8)}, append(p, "REPLACED"...)...))
		brw.Flush()
		time.Sleep(200 * time.Millisecond)
	}))
	defer srv.Close()
	l := ListenRelay("ws"+strings.TrimPrefix(srv.URL, "http")+"/v1/ws", func(context.Context) (string, error) { return "t", nil })
	defer l.Close()
	time.Sleep(3 * time.Second) // the usual backoff would have tried again after 1 s and 2 s
	if st, e := l.State(); n.Load() != 1 || st != "failed" || e != "REPLACED" {
		t.Fatalf("after close 4005: %d connections, state %s %s", n.Load(), st, e)
	}
}

// fakeFN: a FrontierNav server for one test; on gets each message after the handshake and answers with send
func fakeFN(t *testing.T, on func(m map[string]any, send func(map[string]any)) bool) (*httptest.Server, ed25519.PublicKey) {
	spub, spriv, _ := ed25519.GenerateKey(rand.Reader)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		brw, done, ok := wsUpgrade(w, r)
		if !ok {
			return
		}
		defer done()
		_, hello, err := srvRead(brw.Reader)
		if err != nil {
			return
		}
		var hm struct{ Ce, Cn string }
		json.Unmarshal(hello, &hm)
		ce, _ := b64.DecodeString(hm.Ce)
		cn, _ := b64.DecodeString(hm.Cn)
		eph, _ := ecdh.X25519().GenerateKey(rand.Reader)
		se := eph.PublicKey().Bytes()
		sn := make([]byte, 16)
		rand.Read(sn)
		hi, _ := json.Marshal(map[string]any{"t": "hi", "v": 1, "se": b64.EncodeToString(se), "sn": b64.EncodeToString(sn), "sig": b64.EncodeToString(ed25519.Sign(spriv, cat([]byte("FN1-hi"), ce, cn, se, sn))), "min": "0"})
		var wmu sync.Mutex
		write := func(op byte, p []byte) {
			wmu.Lock()
			defer wmu.Unlock()
			h := []byte{0x80 | op}
			if len(p) < 126 {
				h = append(h, byte(len(p)))
			} else {
				h = binary.BigEndian.AppendUint16(append(h, 126), uint16(len(p)))
			}
			brw.Write(append(h, p...))
			brw.Flush()
		}
		write(opText, hi)
		cp, _ := ecdh.X25519().NewPublicKey(ce)
		shared, _ := eph.ECDH(cp)
		hs := sha256.Sum256(cat([]byte("FN1"), ce, cn, se, sn))
		c2s, s2c := hk(shared, hs[:], "FN1 c2s", 32), hk(shared, hs[:], "FN1 s2c", 32)
		var out uint64
		send := func(m map[string]any) {
			b, _ := json.Marshal(m)
			f := binary.BigEndian.AppendUint64(nil, out)
			out++
			write(opBinary, append(f, gcmSeal(s2c, seqIV(out-1), b, "FN1")...))
		}
		for {
			op, p, err := srvRead(brw.Reader)
			if err != nil || op == opClose {
				return
			}
			if op != opBinary {
				continue
			}
			seq := binary.BigEndian.Uint64(p[:8])
			pt, err := gcmOpen(c2s, seqIV(seq), p[8:], "FN1")
			if err != nil {
				return
			}
			var m map[string]any
			json.Unmarshal(pt, &m)
			if !on(m, send) {
				return
			}
		}
	}))
	return srv, spub
}

func TestLinkSavesIdentityFirst(t *testing.T) {
	var mu sync.Mutex
	var accts []string
	registered := false
	srv, spub := fakeFN(t, func(m map[string]any, send func(map[string]any)) bool {
		mu.Lock()
		defer mu.Unlock()
		switch m["t"] {
		case "auth":
			accts = append(accts, str(m["acct"]))
			if registered {
				send(map[string]any{"t": "me", "handle": "Me", "hasBackup": true})
			} else {
				send(map[string]any{"t": "err", "code": "NEED_KEY"})
			}
		case "register":
			registered = true // the key is bound now; the reply never arrives
			return false
		}
		return true
	})
	defer srv.Close()
	var smu sync.Mutex
	var saved *Identity
	c := New(Options{URL: "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/ws", ServerPub: spub, App: "3.1.0", Handle: func() string { return "Me" },
		Load: func() *Identity {
			smu.Lock()
			defer smu.Unlock()
			if saved == nil {
				return nil
			}
			x := *saved
			return &x
		},
		Save: func(id *Identity) error { smu.Lock(); x := *id; saved = &x; smu.Unlock(); return nil }})
	defer c.Stop()
	key := "FNU-ABCD-EFGH-JKLM"
	if err := c.Link(key, "Me"); err == nil {
		t.Fatal("the first link should fail (reply lost)")
	}
	smu.Lock()
	kept := saved != nil && !saved.Linked
	smu.Unlock()
	if !kept {
		t.Fatalf("the new account wasn't kept before registering: %+v", saved)
	}
	if err := c.Link(key, "Me"); err != nil {
		t.Fatalf("linking again: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(accts) < 2 || accts[0] != accts[len(accts)-1] {
		t.Fatalf("linking again used another account: %v", accts)
	}
}

func TestLinkDoubleClick(t *testing.T) {
	var conns atomic.Int32
	srv, spub := fakeFN(t, func(m map[string]any, send func(map[string]any)) bool {
		if m["t"] == "auth" {
			conns.Add(1)
			time.Sleep(300 * time.Millisecond) // a slow answer: the second click comes meanwhile
			send(map[string]any{"t": "me", "handle": "Me", "hasBackup": true})
		}
		return true
	})
	defer srv.Close()
	id := NewIdentity()
	c := New(Options{URL: "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/ws", ServerPub: spub, App: "3.1.0",
		Load: func() *Identity { x := *id; return &x }, Save: func(*Identity) error { return nil }})
	defer c.Stop()
	var wg sync.WaitGroup
	errs := make([]error, 3)
	for i := range errs {
		wg.Add(1)
		go func() { defer wg.Done(); errs[i] = c.Link("FNU-ABCD-EFGH-JKLM", "Me") }()
		time.Sleep(50 * time.Millisecond)
	}
	wg.Wait()
	if errs[0] != nil || errs[1] != nil || errs[2] != nil || conns.Load() != 1 || c.Status() != "linked" {
		t.Fatalf("three clicks on Link: %v, %d sign-ins, status %s", errs, conns.Load(), c.Status())
	}
}

package fnav

import (
	"bufio"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func srvRead(br *bufio.Reader) (byte, []byte, error) {
	var h [2]byte
	if _, err := io.ReadFull(br, h[:]); err != nil {
		return 0, nil, err
	}
	n := uint64(h[1] & 0x7f)
	if n == 126 {
		var b [2]byte
		io.ReadFull(br, b[:])
		n = uint64(binary.BigEndian.Uint16(b[:]))
	} else if n == 127 {
		var b [8]byte
		io.ReadFull(br, b[:])
		n = binary.BigEndian.Uint64(b[:])
	}
	var m [4]byte
	io.ReadFull(br, m[:])
	p := make([]byte, n)
	if _, err := io.ReadFull(br, p); err != nil {
		return 0, nil, err
	}
	for i := range p {
		p[i] ^= m[i&3]
	}
	return h[0] & 0xf, p, nil
}

func srvWrite(c net.Conn, op byte, p []byte) {
	h := []byte{0x80 | op}
	switch n := len(p); {
	case n < 126:
		h = append(h, byte(n))
	default:
		h = append(h, 126)
		h = binary.BigEndian.AppendUint16(h, uint16(n))
	}
	c.Write(append(h, p...))
}

func TestRestoreThenDropReconnects(t *testing.T) {
	spub, spriv, _ := ed25519.GenerateKey(rand.Reader)
	code := NewBackupCode()
	idj, _ := json.Marshal(NewIdentity())
	blob := backupSeal(code, idj)
	var sessions int
	var smu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		smu.Lock()
		sessions++
		smu.Unlock()
		conn, brw, _ := w.(http.Hijacker).Hijack()
		defer conn.Close()
		k := r.Header.Get("Sec-WebSocket-Key")
		s := sha1.Sum([]byte(k + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + b64.EncodeToString(s[:]) + "\r\n\r\n")
		brw.Flush()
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
		srvWrite(conn, opText, hi)
		cp, _ := ecdh.X25519().NewPublicKey(ce)
		shared, _ := eph.ECDH(cp)
		hs := sha256.Sum256(cat([]byte("FN1"), ce, cn, se, sn))
		c2s, s2c := hk(shared, hs[:], "FN1 c2s", 32), hk(shared, hs[:], "FN1 s2c", 32)
		var out uint64
		send := func(m map[string]any) {
			b, _ := json.Marshal(m)
			f := binary.BigEndian.AppendUint64(nil, out)
			f = append(f, gcmSeal(s2c, seqIV(out), b, "FN1")...)
			out++
			srvWrite(conn, opBinary, f)
		}
		go func() { time.Sleep(700 * time.Millisecond); conn.Close() }() // the network drops
		for {
			op, p, err := srvRead(brw.Reader)
			if err != nil {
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
			switch m["t"] {
			case "restore":
				send(map[string]any{"t": "backup", "blob": b64.EncodeToString(blob)})
			case "auth":
				send(map[string]any{"t": "me", "handle": "Me", "hasBackup": true})
			}
		}
	}))
	defer srv.Close()
	var mu sync.Mutex
	var saved *Identity
	c := New(Options{URL: "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/ws", ServerPub: spub, App: "3.1.0",
		Load: func() *Identity {
			mu.Lock()
			defer mu.Unlock()
			if saved == nil {
				return nil
			}
			x := *saved
			return &x
		},
		Save: func(id *Identity) error { mu.Lock(); x := *id; saved = &x; mu.Unlock(); return nil }})
	if err := c.Restore(code); err != nil {
		t.Fatal(err)
	}
	t.Logf("after restore: status=%s running=%v", c.Status(), c.Running())
	time.Sleep(6 * time.Second)
	smu.Lock()
	n := sessions
	smu.Unlock()
	t.Logf("after a network drop: status=%s err=%v running=%v sessions=%d", c.Status(), c.State()["err"], c.Running(), n)
	if !c.Running() || n < 2 {
		t.Errorf("the client gave up after one drop instead of reconnecting")
	}
	c.Stop()
}

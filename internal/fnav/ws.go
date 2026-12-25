// Package fnav is Ether Link's FrontierNav client: friends, fleet invites and party pop-ups through the
// FrontierNav Worker. Standard library only. The wire protocol is relay/PROTOCOL.md.
package fnav

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// a minimal RFC 6455 WebSocket client (Go's standard library has none)
type wsConn struct {
	c    net.Conn
	br   *bufio.Reader
	wmu  sync.Mutex
	idle time.Duration // >0: any frame from the other side (pings and pongs too) pushes the read deadline out this far
}

const (
	opCont   = 0x0
	opText   = 0x1
	opBinary = 0x2
	opClose  = 0x8
	opPing   = 0x9
	opPong   = 0xA
	maxMsg   = 1 << 20
)

// HTTPError: the server answered the upgrade with a normal HTTP status (429/503 when Cloudflare's daily limit is hit)
type HTTPError struct {
	Status int
	Retry  time.Duration // the server's Retry-After, if it gave one
	Limit  bool          // FrontierNav's own connection limit (too many from this address), not the daily quota
}

func (e *HTTPError) Error() string { return fmt.Sprintf("FrontierNav answered HTTP %d", e.Status) }

// CloseError: the server closed the WebSocket with a code and reason (UPDATE, BANNED, ...)
type CloseError struct {
	Code   int
	Reason string
}

func (e *CloseError) Error() string { return fmt.Sprintf("closed %d %s", e.Code, e.Reason) }

func dialWS(ctx context.Context, raw string, tlsConf *tls.Config, bearer ...string) (*wsConn, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, err
	}
	host, port := u.Hostname(), u.Port()
	secure := u.Scheme == "wss"
	if port == "" {
		port = map[bool]string{true: "443", false: "80"}[secure]
	}
	d := net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	var c net.Conn
	if secure {
		cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
		if tlsConf != nil {
			cfg = tlsConf.Clone()
			if cfg.ServerName == "" {
				cfg.ServerName = host
			}
		}
		c, err = (&tls.Dialer{NetDialer: &d, Config: cfg}).DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	} else {
		c, err = d.DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	}
	if err != nil {
		return nil, err
	}
	kb := make([]byte, 16)
	_, _ = rand.Read(kb)
	key := base64.StdEncoding.EncodeToString(kb)
	path := u.RequestURI()
	req := "GET " + path + " HTTP/1.1\r\nHost: " + u.Host + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
		"Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\nUser-Agent: EtherLink-FrontierNav\r\n"
	if len(bearer) > 0 && bearer[0] != "" && !strings.ContainsAny(bearer[0], "\r\n") {
		req += "Authorization: Bearer " + bearer[0] + "\r\n"
	}
	req += "\r\n"
	_ = c.SetDeadline(time.Now().Add(15 * time.Second))
	if _, err := io.WriteString(c, req); err != nil {
		c.Close()
		return nil, err
	}
	br := bufio.NewReader(c)
	resp, err := http.ReadResponse(br, &http.Request{Method: "GET"})
	if err != nil {
		c.Close()
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		c.Close()
		he := &HTTPError{Status: resp.StatusCode, Limit: resp.Header.Get("X-FN-Limit") != ""}
		if n, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && n > 0 {
			he.Retry = time.Duration(n) * time.Second
		}
		return nil, he
	}
	h := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	if resp.Header.Get("Sec-WebSocket-Accept") != base64.StdEncoding.EncodeToString(h[:]) ||
		!strings.EqualFold(resp.Header.Get("Upgrade"), "websocket") {
		c.Close()
		return nil, errors.New("not a WebSocket answer")
	}
	_ = c.SetDeadline(time.Time{})
	return &wsConn{c: c, br: br}, nil
}

func (w *wsConn) write(op byte, p []byte) error {
	w.wmu.Lock()
	defer w.wmu.Unlock()
	hdr := make([]byte, 2, 14)
	hdr[0] = 0x80 | op
	n := len(p)
	switch {
	case n < 126:
		hdr[1] = 0x80 | byte(n)
	case n < 65536:
		hdr[1] = 0x80 | 126
		hdr = binary.BigEndian.AppendUint16(hdr, uint16(n))
	default:
		hdr[1] = 0x80 | 127
		hdr = binary.BigEndian.AppendUint64(hdr, uint64(n))
	}
	mask := make([]byte, 4)
	_, _ = rand.Read(mask)
	hdr = append(hdr, mask...)
	buf := make([]byte, len(hdr)+n)
	copy(buf, hdr)
	for i := 0; i < n; i++ {
		buf[len(hdr)+i] = p[i] ^ mask[i&3]
	}
	_ = w.c.SetWriteDeadline(time.Now().Add(15 * time.Second))
	_, err := w.c.Write(buf)
	return err
}

// read: the next whole text or binary message; answers pings, returns *CloseError on close
func (w *wsConn) read() (byte, []byte, error) {
	var msg []byte
	var mop byte
	for {
		var h [2]byte
		if _, err := io.ReadFull(w.br, h[:]); err != nil {
			return 0, nil, err
		}
		if w.idle > 0 {
			_ = w.c.SetReadDeadline(time.Now().Add(w.idle))
		}
		fin, op, masked, n := h[0]&0x80 != 0, h[0]&0x0f, h[1]&0x80 != 0, uint64(h[1]&0x7f)
		switch n {
		case 126:
			var b [2]byte
			if _, err := io.ReadFull(w.br, b[:]); err != nil {
				return 0, nil, err
			}
			n = uint64(binary.BigEndian.Uint16(b[:]))
		case 127:
			var b [8]byte
			if _, err := io.ReadFull(w.br, b[:]); err != nil {
				return 0, nil, err
			}
			n = binary.BigEndian.Uint64(b[:])
		}
		if n > maxMsg || uint64(len(msg))+n > maxMsg {
			return 0, nil, errors.New("message too large")
		}
		var mask [4]byte
		if masked {
			if _, err := io.ReadFull(w.br, mask[:]); err != nil {
				return 0, nil, err
			}
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(w.br, p); err != nil {
			return 0, nil, err
		}
		if masked {
			for i := range p {
				p[i] ^= mask[i&3]
			}
		}
		switch op {
		case opPing:
			_ = w.write(opPong, p)
			continue
		case opPong:
			continue
		case opClose:
			ce := &CloseError{Code: 1005}
			if len(p) >= 2 {
				ce.Code, ce.Reason = int(binary.BigEndian.Uint16(p)), string(p[2:])
			}
			_ = w.write(opClose, p[:min(2, len(p))])
			return 0, nil, ce
		case opText, opBinary:
			mop, msg = op, p
		case opCont:
			msg = append(msg, p...)
		default:
			return 0, nil, errors.New("bad frame")
		}
		if fin {
			return mop, msg, nil
		}
	}
}

func (w *wsConn) close() {
	_ = w.write(opClose, []byte{0x03, 0xe8})
	_ = w.c.Close()
}

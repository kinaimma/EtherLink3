// phonelink: a stand-in for the future phone app, to try Ether Link's phone link (Systems → Phone link) from another
// PC before the Android app exists. Read-only, like the app will be.
//
//	phonelink pair <host:port> <code> [name]   pair (writes phonelink.json: address, token, certificate fingerprint)
//	phonelink pair "etherlink://pair?..." [name]  the same, from the QR code's text
//	phonelink snapshot                         one snapshot, as JSON
//	phonelink live                             the live link: one line per frame
//	phonelink file <cache name> <out>          one allowed cache file (e.g. item/ships.json.gz), or the player's own
//	                                           cfg/actionmaps.xml (keybindings) or cfg/USER.cfg
//
// After pairing, every connection checks the certificate against the pinned fingerprint.
package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type saved struct {
	Addr, Token, Fingerprint string
}

const proto = "etherlink-companion/1"

func die(f string, a ...any) { fmt.Fprintf(os.Stderr, f+"\n", a...); os.Exit(1) }

// tlsFor: pins fp (hex, a prefix is enough); "" accepts any certificate and reports it (first contact by code)
func tlsFor(fp string, seen *string) *tls.Config {
	return &tls.Config{InsecureSkipVerify: true, VerifyConnection: func(cs tls.ConnectionState) error {
		s := sha256.Sum256(cs.PeerCertificates[0].Raw)
		h := hex.EncodeToString(s[:])
		if seen != nil {
			*seen = h
		}
		if fp != "" && !strings.HasPrefix(h, strings.ToLower(fp)) {
			return fmt.Errorf("the PC's certificate changed (%s…, pinned %s…): pair again", h[:16], fp[:min(16, len(fp))])
		}
		return nil
	}}
}

func load() saved {
	var s saved
	b, err := os.ReadFile("phonelink.json")
	if err != nil || json.Unmarshal(b, &s) != nil || s.Token == "" {
		die("not paired: run phonelink pair first")
	}
	return s
}

func main() {
	if len(os.Args) < 2 {
		die("usage: phonelink pair <host:port> <code> [name] | pair <etherlink://pair?...> [name] | snapshot | live | file <name> <out>")
	}
	switch os.Args[1] {
	case "pair":
		if len(os.Args) < 3 {
			die("phonelink pair <host:port> <code> [name]")
		}
		addr, code, fp, name := os.Args[2], "", "", "phonelink"
		rest := os.Args[3:]
		if u, err := url.Parse(addr); err == nil && u.Scheme == "etherlink" {
			q := u.Query()
			addr, code, fp = q.Get("h"), q.Get("c"), q.Get("f")
		} else if len(rest) > 0 {
			code, rest = rest[0], rest[1:]
		}
		if len(rest) > 0 {
			name = rest[0]
		}
		var seen string
		c := &http.Client{Transport: &http.Transport{TLSClientConfig: tlsFor(fp, &seen)}, Timeout: 10 * time.Second}
		body, _ := json.Marshal(map[string]string{"code": code, "device": name})
		res, err := c.Post("https://"+addr+"/companion/v1/pair", "application/json", bytes.NewReader(body))
		if err != nil {
			die("%v", err)
		}
		defer res.Body.Close()
		var out map[string]string
		_ = json.NewDecoder(res.Body).Decode(&out)
		if res.StatusCode != 200 {
			die("%d: %s", res.StatusCode, out["error"])
		}
		if out["fingerprint"] != seen {
			die("the PC says its certificate is %s but the connection used %s", out["fingerprint"], seen)
		}
		b, _ := json.MarshalIndent(saved{Addr: addr, Token: out["token"], Fingerprint: seen}, "", " ")
		_ = os.WriteFile("phonelink.json", b, 0o600)
		fmt.Printf("paired with %s (certificate %s…); saved to phonelink.json\n", addr, seen[:16])
	case "snapshot", "file":
		s := load()
		c := &http.Client{Transport: &http.Transport{TLSClientConfig: tlsFor(s.Fingerprint, nil)}, Timeout: 30 * time.Second}
		u := "https://" + s.Addr + "/companion/v1/snapshot"
		if os.Args[1] == "file" {
			if len(os.Args) < 4 {
				die("phonelink file <cache name> <out>")
			}
			u = "https://" + s.Addr + "/companion/v1/file?p=" + url.QueryEscape(os.Args[2])
		}
		req, _ := http.NewRequest("GET", u, nil)
		req.Header.Set("Authorization", "Bearer "+s.Token)
		res, err := c.Do(req)
		if err != nil {
			die("%v", err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		if res.StatusCode != 200 {
			die("%d: %s", res.StatusCode, b)
		}
		if os.Args[1] == "file" {
			_ = os.WriteFile(os.Args[3], b, 0o644)
			fmt.Printf("%s: %d bytes, ETag %s\n", os.Args[2], len(b), res.Header.Get("ETag"))
			return
		}
		var v any
		_ = json.Unmarshal(b, &v)
		pretty, _ := json.MarshalIndent(v, "", "  ")
		fmt.Println(string(pretty))
	case "live":
		s := load()
		conn, err := tls.Dial("tcp", s.Addr, tlsFor(s.Fingerprint, nil))
		if err != nil {
			die("%v", err)
		}
		defer conn.Close()
		fmt.Fprintf(conn, "GET /companion/v1/live HTTP/1.1\r\nHost: %s\r\nUpgrade: %s\r\nConnection: Upgrade\r\nAuthorization: Bearer %s\r\n\r\n", s.Addr, proto, s.Token)
		br := bufio.NewReader(conn)
		line, _ := br.ReadString('\n')
		if !strings.Contains(line, " 101 ") {
			die("no live link: %s", strings.TrimSpace(line))
		}
		for {
			if l, _ := br.ReadString('\n'); l == "\r\n" || l == "" {
				break
			}
		}
		go func() { // the phone's ping every 10 s
			for range time.Tick(10 * time.Second) {
				b, _ := json.Marshal(map[string]string{"t": "ping"})
				var h [4]byte
				binary.BigEndian.PutUint32(h[:], uint32(len(b)))
				if _, err := conn.Write(append(h[:], b...)); err != nil {
					return
				}
			}
		}()
		for {
			var h [4]byte
			if _, err := io.ReadFull(br, h[:]); err != nil {
				die("link closed: %v", err)
			}
			b := make([]byte, binary.BigEndian.Uint32(h[:]))
			if _, err := io.ReadFull(br, b); err != nil {
				die("link closed: %v", err)
			}
			fmt.Printf("%s %s\n", time.Now().Format("15:04:05"), b)
		}
	default:
		die("unknown command %q", os.Args[1])
	}
}

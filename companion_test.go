package main

import (
	"bufio"
	"bytes"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func freePort(t *testing.T) int {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func compAPI(c *companion, body string) map[string]any {
	req := httptest.NewRequest("POST", "/api/companion", strings.NewReader(body))
	if body == "" {
		req = httptest.NewRequest("GET", "/api/companion", nil)
	}
	rec := httptest.NewRecorder()
	c.handle(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out
}

func TestCompanionPairSnapshotLive(t *testing.T) {
	dir := t.TempDir()
	fl := newFleet()
	c := newCompanion(dir, fl, newTelemetry(), nil)
	gl := newGameLog()
	c.glog = gl
	port := freePort(t)
	st := compAPI(c, fmt.Sprintf(`{"action":"enable","port":%d}`, port))
	defer c.stop()
	if st["running"] != true {
		t.Fatalf("not running: %v", st)
	}
	fp := st["fingerprint"].(string)
	var seenFP string
	tc := &tls.Config{InsecureSkipVerify: true, VerifyConnection: func(cs tls.ConnectionState) error {
		s := sha256.Sum256(cs.PeerCertificates[0].Raw)
		seenFP = hex.EncodeToString(s[:])
		return nil
	}}
	hc := &http.Client{Transport: &http.Transport{TLSClientConfig: tc}, Timeout: 5 * time.Second}
	base := fmt.Sprintf("https://127.0.0.1:%d/companion/v1/", port)
	do := func(method, path, tok, body string) (int, map[string]any) {
		req, _ := http.NewRequest(method, base+path, strings.NewReader(body))
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		res, err := hc.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	if code, h := do("GET", "hello", "", ""); code != 200 || h["proto"] != companionProto {
		t.Fatalf("hello %d %v", code, h)
	}
	if seenFP != fp {
		t.Fatalf("certificate %s, state says %s", seenFP, fp)
	}
	if code, _ := do("POST", "pair", "", `{"code":"123456","device":"Pixel"}`); code != http.StatusGone {
		t.Fatalf("pair while off: %d", code)
	}
	st = compAPI(c, `{"action":"pair"}`)
	pcode, _ := st["code"].(string)
	if len(pcode) != 6 {
		t.Fatalf("no pairing code: %v", st)
	}
	if qr, _ := st["qr"].(string); len(lanAddrs()) > 0 && !strings.HasPrefix(qr, "<svg") {
		t.Fatalf("no pairing QR code: %q", qr)
	}
	wrong := "000000"
	if pcode == wrong {
		wrong = "111111"
	}
	if code, _ := do("POST", "pair", "", `{"code":"`+wrong+`","device":"Pixel"}`); code != http.StatusForbidden {
		t.Fatalf("wrong code: %d", code)
	}
	code, pr := do("POST", "pair", "", `{"code":"`+pcode+`","device":"Pixel 9"}`)
	tok, _ := pr["token"].(string)
	if code != 200 || tok == "" || pr["fingerprint"] != fp {
		t.Fatalf("pair %d %v", code, pr)
	}
	if code, _ := do("POST", "pair", "", `{"code":"`+pcode+`","device":"Other"}`); code != http.StatusGone {
		t.Fatalf("a code pairs one phone: %d", code)
	}
	if code, _ := do("GET", "snapshot", "", ""); code != http.StatusUnauthorized {
		t.Fatalf("snapshot without token: %d", code)
	}
	fl.setMe(json.RawMessage(`{"tag":"ready","ship":{"id":"AEGS_Gladius"},"wallet":{"auec":123}}`), "Kina")
	code, snap := do("GET", "snapshot", tok, "")
	if code != 200 || snap["name"] != "Kina" || snap["me"] == nil {
		t.Fatalf("snapshot %d %v", code, snap)
	}
	if b, _ := json.Marshal(snap["me"]); bytes.Contains(b, []byte("auec")) {
		t.Fatalf("aUEC reached the phone: %s", b)
	}
	if code, _ := do("GET", "file?p=item/interior.AEGS_Gladius.json.gz", tok, ""); code != 404 {
		t.Fatalf("an interior was served: %d", code)
	}

	// live link: a first snapshot, then one on change
	conn, err := tls.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", port), tc)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	fmt.Fprintf(conn, "GET /companion/v1/live HTTP/1.1\r\nHost: x\r\nUpgrade: %s\r\nConnection: Upgrade\r\nAuthorization: Bearer %s\r\n\r\n", companionProto, tok)
	br := bufio.NewReader(conn)
	line, _ := br.ReadString('\n')
	if !strings.Contains(line, "101") {
		t.Fatalf("upgrade: %q", line)
	}
	for {
		l, _ := br.ReadString('\n')
		if l == "\r\n" || l == "" {
			break
		}
	}
	type frame struct {
		T string          `json:"t"`
		D json.RawMessage `json:"d"`
	}
	var f frame
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err := readFrame(br, 1<<20, &f); err != nil || f.T != "snap" {
		t.Fatalf("first frame %v %v", f.T, err)
	}
	if st := compAPI(c, ""); st["live"] != float64(1) {
		t.Fatalf("live count %v", st["live"])
	}
	// Game.log is read while a phone is on the link; its place and events go into the snapshot
	gl.mu.Lock()
	on := gl.enabled
	gl.st.System, gl.st.Body = "Stanton", "Hurston"
	gl.st.Events = append(gl.st.Events, glEvent{At: 1, Text: "Entered Hurston Dynamics Jurisdiction"})
	gl.mu.Unlock()
	if !on {
		t.Fatal("Game.log isn't read with a phone on the link")
	}
	if g, _ := c.snapshot("")["gamelog"].(map[string]any); g == nil || g["body"] != "Hurston" || len(g["events"].([]glEvent)) != 1 {
		t.Fatalf("snapshot gamelog: %v", g)
	}
	if g, _ := c.snapshot("")["game"].(map[string]any); g == nil || g["running"] != false {
		t.Fatalf("snapshot game: %v", g)
	}
	fl.setMe(json.RawMessage(`{"tag":"help","ship":{"id":"AEGS_Gladius"}}`), "Kina")
	t0 := time.Now()
	for {
		_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		if err := readFrame(br, 1<<20, &f); err != nil {
			t.Fatalf("no update: %v", err)
		}
		if f.T == "snap" && bytes.Contains(f.D, []byte(`"help"`)) {
			break
		}
	}
	if d := time.Since(t0); d > 2500*time.Millisecond {
		t.Fatalf("update took %v", d)
	}

	// removing the phone ends its link and its token
	id := compAPI(c, "")["devices"].([]any)[0].(map[string]any)["id"].(string)
	compAPI(c, `{"action":"remove","id":"`+id+`"}`)
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for readFrame(br, 1<<20, &f) == nil {
	}
	if code, _ := do("GET", "snapshot", tok, ""); code != http.StatusUnauthorized {
		t.Fatalf("removed phone still answered: %d", code)
	}
	for i := 0; i < 50; i++ { // the link's handler finishes a moment after the connection drops
		gl.mu.Lock()
		on := gl.enabled
		gl.mu.Unlock()
		if !on {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	gl.mu.Lock()
	if gl.enabled {
		t.Fatal("Game.log still read with no phone on the link")
	}
	gl.mu.Unlock()

	// the certificate is kept across restarts (a paired phone pins it)
	c.stop()
	c2 := newCompanion(dir, fl, nil, nil)
	defer c2.stop()
	if st := compAPI(c2, ""); st["fingerprint"] != fp || st["running"] != true {
		t.Fatalf("after restart: %v (was %s)", st, fp)
	}
}

func TestCompanionLANOnly(t *testing.T) {
	for ip, want := range map[string]bool{"192.168.1.20": true, "10.0.0.5": true, "172.16.3.4": true, "127.0.0.1": true, "100.101.102.103": true,
		"fe80::1": true, "fd00::5": true, "8.8.8.8": false, "100.128.0.1": false, "2001:4860::1": false} {
		if got := lanAddr(net.ParseIP(ip)); got != want {
			t.Errorf("%s: %v, want %v", ip, got, want)
		}
	}
}

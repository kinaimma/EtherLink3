package main

// Fleet: friends share their status between Ether Link apps.
//
// One player hosts: their app opens a small HTTPS server on a TCP port (default
// 47650) with a throwaway self-signed certificate, and shows a 6-digit join code.
// The others join with the host's address (IP or domain, port optional) and the
// code. Each member then keeps one encrypted connection open to the host
// (fleet_live.go): it sends its status when it changes, and the host pushes only
// what changed (a member's status, a join, a leave, log lines) to everyone. Members
// never talk to each other, so only the host needs a reachable port. The host's app
// can open that port on the router by itself (UPnP / NAT-PMP / PCP, portmap.go);
// otherwise port-forward it, or use a LAN / VPN such as Tailscale, ZeroTier or Radmin.
// Hosts on an older version only have the 1-second /fleet/sync poll; members fall
// back to it, and this host still answers it for older members.
//
// Security, plainly:
//   - Traffic is TLS-encrypted, so nobody listening on the way can read it.
//   - The certificate is self-signed, so a member can't check it belongs to the
//     host. A member remembers it on joining and refuses a different one after,
//     but an attacker sitting in the middle at the moment you join could relay it.
//     For game status between friends that's an acceptable trade-off; the join
//     code is what keeps strangers out.
//   - Wrong codes are rate-limited per address (5 tries, then 10 minutes out).
//   - The status blob is whatever the app chose to share; the server caps its size
//     and drops any aUEC balance field, whatever sent it.
//
// Local API (the app window, behind the usual token): GET /api/fleet for the state,
// POST /api/fleet {action: host|join|leave|me|kick|newcode|publicip|portmap|portmapoff}.

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	fleetDefaultPort = 47650
	fleetMaxMembers  = 32
	fleetStatusMax   = 16 << 10
	fleetLostAfter   = 15 * time.Second
	fleetDropAfter   = 3 * time.Minute
	fleetMaxFails    = 5
	fleetBlockFor    = 10 * time.Minute
)

type fleetMember struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Host   bool            `json:"host"`
	Status json.RawMessage `json:"status,omitempty"`
	Seen   int64           `json:"seen"` // unix ms of the last update
	Joined int64           `json:"joined"`
	Lost   bool            `json:"lost"`
	token  string
	ip     string
}

type fleetEvent struct {
	At   int64  `json:"at"`
	Kind string `json:"kind"` // join | leave | lost | back | kick | info
	Text string `json:"text"`
	seq  int64
}

type fleetFail struct {
	n     int
	until time.Time
}

// fleetView is what both the fleet server's replies and the local API carry.
type fleetView struct {
	Name    string         `json:"name"`
	You     string         `json:"you"`
	Members []*fleetMember `json:"members"`
	Events  []fleetEvent   `json:"events"`
	Now     int64          `json:"now"`
}

type fleet struct {
	mu   sync.Mutex
	mode string // "" | host | member
	name string // fleet name (host's choice)

	// host side
	code    string
	port    int
	srv     *http.Server
	fp      string // certificate fingerprint (hex, first 16)
	members map[string]*fleetMember
	fails   map[string]*fleetFail
	selfID  string
	lives   map[string]*liveConn // member id → its open live connection
	evSeq   int64
	pm      *portMapper
	pub     string // this PC's internet (IPv4) address, looked up when hosting starts

	// both
	me     json.RawMessage
	meName string
	events []fleetEvent
	view   *fleetView // member side: the last reply from the host

	// member side
	addr    string
	token   string
	client  *http.Client
	pin     []byte
	state   string // connecting | live | reconnecting | removed | failed
	lastErr string
	lastOK  int64
	quit    chan struct{}
	link    string // live | poll: how this member talks to the host
	skew    int64  // member: local clock minus the host's, ms
	meWake  chan struct{}
	phones  func() int // phones on the phone link (companion.go): the page keeps sending its status while there are any
}

func newFleet() *fleet { return &fleet{meWake: make(chan struct{}, 1)} }

func nowMs() int64 { return time.Now().UnixMilli() }

func fleetCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return strconv.FormatInt(time.Now().UnixNano()%1000000, 10)
	}
	return fmt.Sprintf("%06d", n.Int64())
}

func digitsOnly(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func cleanName(s string) string {
	s = strings.TrimSpace(s)
	var b strings.Builder
	for _, r := range s {
		if r >= 32 && r != 127 && r != '<' && r != '>' {
			b.WriteRune(r)
		}
		if b.Len() >= 32 {
			break
		}
	}
	if b.Len() == 0 {
		return "Pilot"
	}
	return b.String()
}

// sanitizeStatus caps the size and removes any aUEC balance, at any depth.
func sanitizeStatus(raw json.RawMessage) json.RawMessage {
	if len(raw) == 0 || len(raw) > fleetStatusMax {
		return nil
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil
	}
	var strip func(any) any
	strip = func(x any) any {
		switch t := x.(type) {
		case map[string]any:
			for k, val := range t {
				lk := strings.ToLower(k)
				if strings.Contains(lk, "uec") || strings.Contains(lk, "balance") {
					delete(t, k)
					continue
				}
				t[k] = strip(val)
			}
		case []any:
			for i := range t {
				t[i] = strip(t[i])
			}
		}
		return x
	}
	out, err := json.Marshal(strip(v))
	if err != nil {
		return nil
	}
	return out
}

// event adds a log line (call with f.mu held) and wakes the live connections to send it.
func (f *fleet) event(kind, text string) {
	f.evSeq++
	f.events = append(f.events, fleetEvent{At: nowMs(), Kind: kind, Text: text, seq: f.evSeq})
	if len(f.events) > 60 {
		f.events = f.events[len(f.events)-60:]
	}
	for _, lc := range f.lives {
		lc.poke()
	}
}

// touchLocked marks a member as changed (or gone) for every live connection (call with f.mu held).
func (f *fleet) touchLocked(id string) {
	for _, lc := range f.lives {
		lc.dirty[id] = true
		lc.poke()
	}
}

// ---------------------------------------------------------------- host side

func selfSigned() (tls.Certificate, string, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	serial, _ := rand.Int(rand.Reader, big.NewInt(1<<62))
	tpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "SC Ether Link fleet"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(30 * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	sum := sha256.Sum256(der)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, hex.EncodeToString(sum[:])[:16], nil
}

func (f *fleet) host(port int, fleetName, myName string, autoPort bool) error {
	f.stop()
	if port <= 0 || port > 65535 {
		port = fleetDefaultPort
	}
	cert, fp, err := selfSigned()
	if err != nil {
		return err
	}
	ln, err := tls.Listen("tcp", fmt.Sprintf(":%d", port), &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	if err != nil {
		return fmt.Errorf("couldn't open port %d: %w", port, err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/fleet/join", f.srvJoin)
	mux.HandleFunc("/fleet/sync", f.srvSync)
	mux.HandleFunc("/fleet/leave", f.srvLeave)
	mux.HandleFunc("/fleet/live", f.srvLive)
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, MaxHeaderBytes: 16 << 10,
		ErrorLog: nil}
	f.mu.Lock()
	f.mode, f.name, f.port, f.srv, f.fp = "host", cleanName(fleetName), ln.Addr().(*net.TCPAddr).Port, srv, fp
	if strings.TrimSpace(fleetName) == "" {
		f.name = cleanName(myName) + "'s fleet"
	}
	f.code = fleetCode()
	f.members = map[string]*fleetMember{}
	f.fails = map[string]*fleetFail{}
	f.lives = map[string]*liveConn{}
	f.pub = ""
	f.selfID = randHex(6)
	f.meName = cleanName(myName)
	f.members[f.selfID] = &fleetMember{ID: f.selfID, Name: f.meName, Host: true, Status: f.me, Seen: nowMs(), Joined: nowMs()}
	f.events = nil
	f.event("info", "Fleet open on port "+strconv.Itoa(f.port))
	quit := make(chan struct{})
	f.quit = quit
	f.mu.Unlock()
	go func() { _ = srv.Serve(ln) }()
	go f.janitor(quit)
	// invites must carry the internet address, never the home-network one: look it up straight away
	go func() {
		ip, err := publicIP()
		if err != nil {
			return
		}
		f.mu.Lock()
		if f.quit == quit {
			f.pub = ip
		}
		f.mu.Unlock()
	}()
	if autoPort {
		f.startPortMap()
	}
	return nil
}

func (f *fleet) janitor(quit chan struct{}) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-quit:
			return
		case <-t.C:
		}
		f.mu.Lock()
		now := time.Now()
		for id, m := range f.members {
			if m.Host {
				continue
			}
			age := now.Sub(time.UnixMilli(m.Seen))
			if age > fleetDropAfter {
				delete(f.members, id)
				f.touchLocked(id)
				f.event("leave", m.Name+" dropped (no contact)")
			} else if age > fleetLostAfter && !m.Lost {
				m.Lost = true
				f.touchLocked(id)
				f.event("lost", "Lost contact with "+m.Name)
			}
		}
		for ip, x := range f.fails {
			if now.After(x.until) {
				delete(f.fails, ip)
			}
		}
		f.mu.Unlock()
	}
}

func remoteIP(r *http.Request) string {
	h, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return h
}

func readJSON(w http.ResponseWriter, r *http.Request, max int64, v any) bool {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return false
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, max+1))
	if err != nil || int64(len(b)) > max {
		http.Error(w, "too large", http.StatusRequestEntityTooLarge)
		return false
	}
	if json.Unmarshal(b, v) != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return false
	}
	return true
}

func writeJSONTo(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// viewLocked: members sorted host first, then by join time.
func (f *fleet) viewLocked(you string) *fleetView {
	v := &fleetView{Name: f.name, You: you, Now: nowMs(), Events: append([]fleetEvent(nil), f.events...)}
	for _, m := range f.members {
		c := *m
		v.Members = append(v.Members, &c)
	}
	sort.Slice(v.Members, func(i, j int) bool {
		if v.Members[i].Host != v.Members[j].Host {
			return v.Members[i].Host
		}
		return v.Members[i].Joined < v.Members[j].Joined
	})
	return v
}

func (f *fleet) srvJoin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code   string          `json:"code"`
		Name   string          `json:"name"`
		Status json.RawMessage `json:"status"`
	}
	if !readJSON(w, r, 4<<10+fleetStatusMax, &req) {
		return
	}
	ip := remoteIP(r)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" {
		writeJSONTo(w, http.StatusGone, map[string]string{"error": "This fleet is closed."})
		return
	}
	if x := f.fails[ip]; x != nil && x.n >= fleetMaxFails && time.Now().Before(x.until) {
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too many wrong codes. Try again in a few minutes."})
		return
	}
	if subtle.ConstantTimeCompare([]byte(digitsOnly(req.Code)), []byte(f.code)) != 1 {
		x := f.fails[ip]
		if x == nil {
			x = &fleetFail{}
			f.fails[ip] = x
		}
		x.n++
		x.until = time.Now().Add(fleetBlockFor)
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Wrong join code."})
		return
	}
	delete(f.fails, ip)
	if len(f.members) >= fleetMaxMembers {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": "The fleet is full."})
		return
	}
	name := cleanName(req.Name)
	taken := map[string]bool{}
	for _, m := range f.members {
		taken[strings.ToLower(m.Name)] = true
	}
	for i := 2; taken[strings.ToLower(name)]; i++ {
		name = cleanName(req.Name) + " " + strconv.Itoa(i)
	}
	m := &fleetMember{ID: randHex(6), Name: name, Status: sanitizeStatus(req.Status), Seen: nowMs(), Joined: nowMs(), token: randHex(16), ip: ip}
	f.members[m.ID] = m
	f.touchLocked(m.ID)
	f.event("join", name+" joined")
	writeJSONTo(w, http.StatusOK, map[string]any{"id": m.ID, "token": m.token, "fleet": f.viewLocked(m.ID)})
}

func (f *fleet) memberByToken(tok string) *fleetMember {
	if tok == "" {
		return nil
	}
	for _, m := range f.members {
		if !m.Host && subtle.ConstantTimeCompare([]byte(m.token), []byte(tok)) == 1 {
			return m
		}
	}
	return nil
}

func (f *fleet) srvSync(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token  string          `json:"token"`
		Status json.RawMessage `json:"status"`
	}
	if !readJSON(w, r, 1<<10+fleetStatusMax, &req) {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	m := f.memberByToken(req.Token)
	if f.mode != "host" || m == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "Not in this fleet."})
		return
	}
	f.memberUpdateLocked(m, sanitizeStatus(req.Status))
	v := f.viewLocked(m.ID)
	f.mu.Unlock()
	writeJSONTo(w, http.StatusOK, v) // sent outside the lock: a slow member can't hold up the host's app or the others
	f.mu.Lock()
}

func (f *fleet) srvLeave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
	}
	if !readJSON(w, r, 1<<10, &req) {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if m := f.memberByToken(req.Token); m != nil {
		delete(f.members, m.ID)
		f.touchLocked(m.ID)
		f.event("leave", m.Name+" left")
		if lc := f.lives[m.ID]; lc != nil {
			lc.bye = "left"
			lc.poke()
		}
	}
	writeJSONTo(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------------------------------------------------------------- member side

func normAddr(a string) (string, error) {
	a = strings.TrimSpace(a)
	a = strings.TrimPrefix(strings.TrimPrefix(a, "https://"), "http://")
	a = strings.TrimSuffix(a, "/")
	if a == "" {
		return "", errors.New("Type the host's address.")
	}
	if _, _, err := net.SplitHostPort(a); err != nil {
		a = net.JoinHostPort(strings.Trim(a, "[]"), strconv.Itoa(fleetDefaultPort))
	}
	return a, nil
}

func (f *fleet) newClient() *http.Client {
	tr := &http.Transport{
		TLSClientConfig:     f.tlsConf(),
		DialContext:         (&net.Dialer{Timeout: 5 * time.Second}).DialContext,
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConns:        2,
		IdleConnTimeout:     30 * time.Second,
	}
	return &http.Client{Transport: tr, Timeout: 8 * time.Second}
}

// tlsConf: the host's certificate is self-signed, so it's checked against the one
// remembered on joining (the pin) instead of a certificate authority.
func (f *fleet) tlsConf() *tls.Config {
	return &tls.Config{
		InsecureSkipVerify: true, // self-signed: checked by the pin below instead
		MinVersion:         tls.VersionTLS12,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate")
			}
			sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
			f.mu.Lock()
			defer f.mu.Unlock()
			if f.pin == nil {
				f.pin = sum[:]
				return nil
			}
			if !bytes.Equal(f.pin, sum[:]) {
				return errors.New("the host's certificate changed")
			}
			return nil
		},
	}
}

func (f *fleet) post(path string, body any, out any) (int, error) {
	f.mu.Lock()
	c, addr := f.client, f.addr
	f.mu.Unlock()
	return fleetPost(c, addr, path, body, out)
}

func fleetPost(c *http.Client, addr, path string, body any, out any) (int, error) {
	if c == nil {
		return 0, errors.New("not connected")
	}
	b, _ := json.Marshal(body)
	resp, err := c.Post("https://"+addr+path, "application/json", bytes.NewReader(b))
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(rb, &e)
		if e.Error == "" {
			e.Error = resp.Status
		}
		return resp.StatusCode, errors.New(e.Error)
	}
	return resp.StatusCode, json.Unmarshal(rb, out)
}

func (f *fleet) join(addr, code, myName string) error {
	f.stop()
	a, err := normAddr(addr)
	if err != nil {
		return err
	}
	f.mu.Lock()
	f.mode, f.addr, f.pin, f.state, f.lastErr, f.events, f.view, f.link, f.skew = "member", a, nil, "connecting", "", nil, nil, "", 0
	f.meName = cleanName(myName)
	f.client = f.newClient()
	me := f.me
	f.mu.Unlock()
	var res struct {
		ID    string     `json:"id"`
		Token string     `json:"token"`
		Fleet *fleetView `json:"fleet"`
	}
	if _, err := f.post("/fleet/join", map[string]any{"code": code, "name": myName, "status": me}, &res); err != nil {
		f.mu.Lock()
		f.mode, f.state, f.lastErr = "", "failed", friendlyNetErr(err)
		f.mu.Unlock()
		return errors.New(friendlyNetErr(err))
	}
	quit := make(chan struct{})
	f.mu.Lock()
	f.token, f.view, f.state, f.lastOK, f.quit = res.Token, res.Fleet, "live", nowMs(), quit
	if res.Fleet != nil {
		f.name = res.Fleet.Name
	}
	f.mu.Unlock()
	go f.memberLoop(quit)
	return nil
}

func friendlyNetErr(err error) string {
	s := err.Error()
	switch {
	case strings.Contains(s, "connection refused"), strings.Contains(s, "actively refused"):
		return "Nobody is hosting at that address (connection refused). Check the address, the port, and that the host's port is forwarded."
	case strings.Contains(s, "i/o timeout"), strings.Contains(s, "deadline exceeded"), strings.Contains(s, "Timeout"):
		return "No answer from that address. The host's port may not be forwarded, or a firewall is blocking it."
	case strings.Contains(s, "unreachable network"), strings.Contains(s, "network is unreachable"), strings.Contains(s, "no route to host"):
		if strings.Contains(s, "[") { // an IPv6 address
			return "Your PC has no IPv6 internet connection, so it can't reach an IPv6 address. Ask the host for their IPv4 address (four numbers, like 203.0.113.7)."
		}
		return "Your PC has no route to that address. Check your internet connection and the address."
	case strings.Contains(s, "no such host"):
		return "That address doesn't exist (DNS lookup failed)."
	case strings.Contains(s, "certificate changed"):
		return "The host's certificate changed since you joined. Join again if the host restarted the fleet."
	}
	return s
}

// memberLoop keeps the member connected: a live connection when the host has one
// (fleet_live.go), else the old once-a-second poll. Lost connections are retried
// every 1–5 s until the member leaves or the host says it's over.
func (f *fleet) memberLoop(quit chan struct{}) {
	wait := time.Duration(0)
	poll := false
	for {
		select {
		case <-quit:
			return
		case <-time.After(wait):
		}
		if !poll {
			code, err := f.liveSession(quit)
			f.mu.Lock()
			if f.quit != quit {
				f.mu.Unlock()
				return
			}
			switch {
			case code == http.StatusNotFound || code == http.StatusMethodNotAllowed: // an older host: poll instead
				poll, wait = true, 0
				f.link = "poll"
			case code == http.StatusUnauthorized || code == http.StatusGone || code == liveBye:
				f.state = "removed"
				if f.lastErr == "" {
					f.lastErr = "The host closed the fleet or removed you."
				}
				f.mu.Unlock()
				return
			default:
				if f.state == "live" {
					f.event("lost", "Lost contact with the host")
				}
				f.state, f.lastErr = "reconnecting", friendlyNetErr(err)
				if wait < time.Second {
					wait = time.Second
				} else if wait < 5*time.Second {
					wait += time.Second
				}
			}
			f.mu.Unlock()
			continue
		}
		f.mu.Lock()
		tok, me := f.token, f.me
		f.mu.Unlock()
		var v fleetView
		code, err := f.post("/fleet/sync", map[string]any{"token": tok, "status": me}, &v)
		f.mu.Lock()
		if f.quit != quit { // left or rejoined meanwhile
			f.mu.Unlock()
			return
		}
		switch {
		case err == nil:
			if f.state != "live" && f.state != "connecting" {
				f.event("back", "Reconnected to the fleet")
			}
			f.view, f.state, f.lastErr, f.lastOK, f.name, f.skew = &v, "live", "", nowMs(), v.Name, nowMs()-v.Now
			wait = time.Second
		case code == http.StatusUnauthorized || code == http.StatusGone:
			f.state, f.lastErr = "removed", "The host closed the fleet or removed you."
			f.mu.Unlock()
			return
		default:
			if f.state == "live" {
				f.event("lost", "Lost contact with the host")
			}
			f.state, f.lastErr = "reconnecting", friendlyNetErr(err)
			if wait < 5*time.Second {
				wait += time.Second
			}
		}
		f.mu.Unlock()
	}
}

// ---------------------------------------------------------------- both

func (f *fleet) stop() {
	f.mu.Lock()
	mode, srv, quit, tok, c, addr, lives, pm := f.mode, f.srv, f.quit, f.token, f.client, f.addr, f.lives, f.pm
	f.mode, f.srv, f.quit, f.token, f.code, f.view, f.members, f.state, f.lives, f.pm, f.link = "", nil, nil, "", "", nil, nil, "", nil, nil, ""
	for _, lc := range lives { // hijacked connections outlive srv.Close: say goodbye and close them
		lc.bye = "closed"
		lc.poke()
	}
	f.mu.Unlock()
	if quit != nil {
		close(quit)
	}
	if srv != nil {
		_ = srv.Close()
	}
	for _, lc := range lives {
		lc.closeAfter(time.Second)
	}
	if pm != nil {
		pm.stop() // removes the router's port mapping (bounded wait)
	}
	if mode == "member" && tok != "" { // tell the host, best effort, without holding up the app
		done := make(chan struct{})
		go func() {
			var out map[string]any
			_, _ = fleetPost(c, addr, "/fleet/leave", map[string]string{"token": tok}, &out)
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	}
}

var lanCache struct {
	sync.Mutex
	at    time.Time
	addrs []string
}

// lanAddrs is cached for 30 s: listing adapters on Windows can take a noticeable moment (VPN and virtual adapters),
// and it used to run every second under the fleet lock, stalling the host's members.
func lanAddrs() []string {
	lanCache.Lock()
	defer lanCache.Unlock()
	if time.Since(lanCache.at) < 30*time.Second && lanCache.addrs != nil {
		return lanCache.addrs
	}
	lanCache.addrs, lanCache.at = lanAddrsNow(), time.Now()
	return lanCache.addrs
}

func lanAddrsNow() []string {
	out := []string{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil && !n.IP.IsLinkLocalUnicast() {
				out = append(out, n.IP.String())
			}
		}
	}
	return out
}

func (f *fleet) setMe(status json.RawMessage, name string) {
	st := sanitizeStatus(status)
	f.mu.Lock()
	defer f.mu.Unlock()
	changed := !bytes.Equal(f.me, st)
	f.me = st
	if name != "" {
		f.meName = cleanName(name)
	}
	if f.mode == "host" {
		if m := f.members[f.selfID]; m != nil {
			m.Seen = nowMs()
			if changed || (name != "" && m.Name != f.meName) {
				m.Status = st
				if name != "" {
					m.Name = f.meName
				}
				f.touchLocked(f.selfID)
			}
		}
	} else if changed {
		select { // the live connection sends it
		case f.meWake <- struct{}{}:
		default:
		}
	}
}

func (f *fleet) snapshot() map[string]any {
	addrs := lanAddrs() // before taking the fleet lock
	v6 := lanAddrs6()
	f.mu.Lock()
	defer f.mu.Unlock()
	out := map[string]any{"mode": f.mode, "name": f.name, "now": nowMs()}
	if f.phones != nil {
		out["phones"] = f.phones()
	}
	switch f.mode {
	case "host":
		out["code"] = f.code
		out["port"] = f.port
		out["addrs"] = addrs
		out["fingerprint"] = f.fp
		out["ipv6"] = v6
		out["public"] = f.pub
		if f.pm != nil {
			out["portmap"] = f.pm.info()
		}
		out["fleet"] = f.viewLocked(f.selfID)
	case "member":
		out["addr"] = f.addr
		out["state"] = f.state
		out["error"] = f.lastErr
		out["lastOK"] = f.lastOK
		out["link"] = f.link
		if f.view != nil {
			v := *f.view
			v.Members = make([]*fleetMember, len(f.view.Members)) // copies: live updates change them after we unlock
			for i, m := range f.view.Members {
				c := *m
				v.Members[i] = &c
			}
			v.Events = append(append([]fleetEvent(nil), f.view.Events...), f.events...)
			v.Now = nowMs() - f.skew // the host's clock, so "seen" ages are right
			out["fleet"] = &v
		}
	default:
		if f.state == "removed" || f.state == "failed" {
			out["state"], out["error"] = f.state, f.lastErr
		}
	}
	return out
}

func (f *fleet) kick(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if m := f.members[id]; f.mode == "host" && m != nil && !m.Host {
		delete(f.members, id)
		f.touchLocked(id)
		f.event("kick", m.Name+" was removed")
		if lc := f.lives[id]; lc != nil {
			lc.bye = "removed"
			lc.poke()
		}
	}
}

func (f *fleet) newCode() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode == "host" {
		f.code = fleetCode()
		f.event("info", "New join code (members already in stay in)")
	}
}

// publicIP: this PC's internet IPv4 address (what friends type to join), asked of two services in turn.
func publicIP() (string, error) {
	c := &http.Client{Timeout: 5 * time.Second}
	var lastErr error = errors.New("no answer")
	for _, u := range []string{"https://api.ipify.org", "https://ipv4.icanhazip.com"} {
		resp, err := c.Get(u)
		if err != nil {
			lastErr = err
			continue
		}
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 64))
		resp.Body.Close()
		ip := net.ParseIP(strings.TrimSpace(string(b)))
		if ip == nil || ip.To4() == nil {
			lastErr = errors.New("unexpected answer")
			continue
		}
		return ip.To4().String(), nil
	}
	return "", lastErr
}

func (f *fleet) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSONTo(w, http.StatusOK, f.snapshot())
		return
	}
	var req struct {
		Action string          `json:"action"`
		Port   int             `json:"port"`
		Name   string          `json:"name"`  // my name
		Fleet  string          `json:"fleet"` // fleet name (host)
		Addr   string          `json:"addr"`
		Code   string          `json:"code"`
		ID     string          `json:"id"`
		Status json.RawMessage `json:"status"`
		Auto   *bool           `json:"autoport"` // host: open the port on the router (default yes)
	}
	if !readJSON(w, r, 4<<10+fleetStatusMax, &req) {
		return
	}
	var err error
	switch req.Action {
	case "host":
		err = f.host(req.Port, req.Fleet, req.Name, req.Auto == nil || *req.Auto)
	case "portmap": // (re)try opening the port on the router
		f.mu.Lock()
		hosting := f.mode == "host"
		f.mu.Unlock()
		if hosting {
			f.startPortMap()
		}
	case "portmapoff":
		f.mu.Lock()
		pm := f.pm
		f.pm = nil
		f.mu.Unlock()
		if pm != nil {
			pm.stop()
		}
	case "join":
		err = f.join(req.Addr, req.Code, req.Name)
	case "leave":
		f.stop()
	case "me":
		f.setMe(req.Status, req.Name)
		writeJSONTo(w, http.StatusOK, map[string]bool{"ok": true})
		return
	case "kick":
		f.kick(req.ID)
	case "newcode":
		f.newCode()
	case "publicip":
		ip, e := publicIP()
		if e != nil {
			writeJSONTo(w, http.StatusOK, map[string]string{"error": "Couldn't look up your public IP: " + e.Error()})
			return
		}
		writeJSONTo(w, http.StatusOK, map[string]string{"ip": ip})
		return
	default:
		err = errors.New("unknown action")
	}
	if err != nil {
		writeJSONTo(w, http.StatusOK, map[string]any{"error": err.Error(), "state": f.snapshot()})
		return
	}
	writeJSONTo(w, http.StatusOK, f.snapshot())
}

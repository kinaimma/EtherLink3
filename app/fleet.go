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
// otherwise port-forward it, or use a LAN / VPN such as Tailscale, ZeroTier or Radmin. With FrontierNav, a
// member who still can't reach the host goes through FrontierNav's relay instead (fleet_v2.go), with the
// same TLS and certificate check inside it.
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
	"context"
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
	"unicode"
	"unicode/utf8"

	"sccompanion/internal/dlog"
)

const (
	fleetDefaultPort = 47650
	fleetMaxMembers  = 32
	fleetStatusMax   = 16 << 10
	fleetLostAfter   = 15 * time.Second
	fleetDropAfter   = 3 * time.Minute
	fleetMaxFails    = 5
	fleetBlockFor    = 10 * time.Minute
	fleetFleetFails  = 30              // wrong codes from everyone together in fleetBlockFor: new code, joins paused
	fleetPauseFor    = 2 * time.Minute // how long joins stay paused then
)

type fleetMember struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Host   bool            `json:"host"`
	Status json.RawMessage `json:"status,omitempty"`
	Seen   int64           `json:"seen"` // unix ms of the last update
	Joined int64           `json:"joined"`
	Lost   bool            `json:"lost"`
	Squad  string          `json:"squad,omitempty"` // A–E, or none
	Relay  bool            `json:"relay,omitempty"` // connected through the FrontierNav relay
	Ver    bool            `json:"ver,omitempty"`   // (12-21) verified through FrontierNav (fleet_trust.go)
	token  string
	ip     string
	proof  map[string]any // their FrontierNav proof, checked again if their name changes
}

type fleetEvent struct {
	At   int64  `json:"at"`
	Kind string `json:"kind"` // join | leave | lost | back | kick | info | squad
	Text string `json:"text"`
	seq  int64
}

type fleetFail struct {
	n     int
	until time.Time
}

// failKey: who a wrong code counts against: the IPv4 address, or the whole /64 for IPv6 (one home network gets a
// /64 and can pick any address in it) (stress test 12-20)
func failKey(ip string) string {
	p := net.ParseIP(ip)
	if p == nil || p.To4() != nil {
		return ip
	}
	return p.Mask(net.CIDRMask(64, 128)).String() + "/64"
}

// failBudget: wrong codes from everyone together, so many addresses can't share out the guessing
type failBudget struct {
	n     int
	since time.Time
}

// add counts a wrong code; true when the budget is used up (and starts it again)
func (b *failBudget) add(now time.Time) bool {
	if now.Sub(b.since) > fleetBlockFor {
		b.n, b.since = 0, now
	}
	b.n++
	if b.n >= fleetFleetFails {
		b.n, b.since = 0, now
		return true
	}
	return false
}

// fleetView is what both the fleet server's replies and the local API carry.
type fleetView struct {
	Name    string         `json:"name"`
	You     string         `json:"you"`
	Members []*fleetMember `json:"members"`
	Events  []fleetEvent   `json:"events"`
	Now     int64          `json:"now"`
	// SquadNames: the leader's nicknames for squads ("A": "Marines"), cleaned by cleanSquadName
	SquadNames map[string]string `json:"squadNames,omitempty"`
}

type fleet struct {
	mu   sync.Mutex
	mode string // "" | host | member
	name string // fleet name (host's choice)

	nameFn func() string // (12-21) my name: the game handle (main.go); nil in tests: the name passed in
	trust  fleetTrust    // FrontierNav's proofs and checks (fleet_trust.go); nil without it

	// host side
	code     string
	port     int
	srv      *http.Server
	fp       string // certificate fingerprint (hex, first 16)
	members  map[string]*fleetMember
	fails    map[string]*fleetFail
	failAll  failBudget // wrong codes from everyone (fleetFleetFails)
	pauseTo  time.Time  // joins refused until then (after fleetFleetFails wrong codes)
	hostReq  string     // the host call's settings, so a second click with the same ones does nothing
	selfID   string
	open     bool                     // (12-21) anyone with the code gets in; off: joins wait for the host
	hideHost bool                     // (12-24) host: don't show "Hosting fleet" to FrontierNav friends
	pending  map[string]*fleetPending // joins waiting for the host
	invited  map[string]time.Time     // handles invited through FrontierNav lately (lower case)
	fid      string                   // this fleet's id on the FrontierNav relay (a new one each time hosting starts)
	lives    map[string]*liveConn     // member id → its open live connection
	evSeq    int64
	pm       *portMapper
	pub      string            // this PC's internet (IPv4) address, looked up when hosting starts
	sqNames  map[string]string // squad nicknames (host side)
	srvTLS   *tls.Config
	rl       net.Listener // the FrontierNav relay (fleet_v2.go), opened by the first FrontierNav invite
	ln       net.Listener // the hosting port: closed by stop() itself, since srv.Close misses it if Serve hasn't started yet

	// both
	me     json.RawMessage
	meName string
	events []fleetEvent
	view   *fleetView // member side: the last reply from the host

	// member side
	addr    string
	token   string
	client  *http.Client
	pin     *fleetPin
	certSum []byte // host: SHA-256 of our certificate (FrontierNav invites carry it so members can check it on joining)
	state   string // connecting | live | reconnecting | removed | failed
	lastErr string
	lastOK  int64
	quit    chan struct{}
	link    string // live | poll: how this member talks to the host
	skew    int64  // member: local clock minus the host's, ms
	meWake  chan struct{}
	phones  func() int // phones on the phone link (companion.go): the page keeps sending its status while there are any
	// live link version 2 and the relay (fleet_v2.go)
	linkV     int    // 1 after an older host refused version 2
	linkVia   string // direct | relay: the current live connection
	via       string // direct | relay: what worked last (only with a relay ticket)
	relayDial func(context.Context) (net.Conn, error)
	mcache    map[string]map[string]any // member: entries as patched so far

	op sync.Mutex // host and join one at a time: spam-clicked Join made ghost members (stress test 12-20)
}

// fleetPin: the host certificate a join checks against (set in advance by an invite, or remembered on the first
// connection). Each join has its own, so a join started meanwhile can't change what this one's connections check.
type fleetPin struct {
	mu  sync.Mutex
	sum []byte
}

func newFleet() *fleet { return &fleet{meWake: make(chan struct{}, 1)} }

// myName: the game handle when Ether Link knows it (12-21: not the page's choice), else what was passed, else "Pilot"
func (f *fleet) myName(passed string) string {
	if f.nameFn != nil {
		if h := f.nameFn(); h != "" {
			return h
		}
		return "Pilot"
	}
	return passed
}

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
	// (12-21 drill) visible characters only: no direction overrides or zero-width characters (a name that reads as
	// someone else's, or as nothing), at most two accents on a letter (no towers of them), spaces squeezed, and at least
	// one letter or digit
	var b strings.Builder
	marks, space, seen := 0, false, false
	for _, r := range strings.TrimSpace(s) {
		switch {
		case unicode.Is(unicode.Cf, r) || unicode.IsControl(r) || unicode.Is(unicode.Co, r) || r == '<' || r == '>' || r == 0xFFFD:
			continue
		case unicode.IsSpace(r):
			space = true
			continue
		case unicode.Is(unicode.M, r):
			if !seen || marks >= 2 {
				continue
			}
			marks++
		default:
			if !unicode.IsGraphic(r) {
				continue
			}
			marks = 0
		}
		n := utf8.RuneLen(r)
		if space && seen {
			n++
		}
		if b.Len()+n > 32 { // (12-21 fuzz) the cap is 32 bytes: a space and a wide character could take it to 36
			break
		}
		if space && seen {
			b.WriteByte(' ')
		}
		space, seen = false, true
		b.WriteRune(r)
	}
	out := b.String()
	if !strings.ContainsFunc(out, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
		return "Pilot"
	}
	return out
}

// sanitizeStatus caps the size, removes any aUEC balance and invisible format characters, at any depth.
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
		case string: // (12-21) no direction overrides or invisible characters in what another player sends
			if strings.ContainsFunc(t, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) {
				return strings.Map(func(r rune) rune {
					if unicode.Is(unicode.Cf, r) {
						return -1
					}
					return r
				}, t)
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
	dlog.Infof("fleet", "log (%s): [%s] %s", f.mode, kind, text)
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
	return f.hostOpen(port, fleetName, myName, autoPort, true)
}

// hostOpen: host, and say whether players with the code get in freely (open) or wait for the host (12-21)
func (f *fleet) hostOpen(port int, fleetName, myName string, autoPort, open bool) error {
	myName = f.myName(myName)
	f.op.Lock()
	defer f.op.Unlock()
	if port <= 0 || port > 65535 {
		port = fleetDefaultPort
	}
	req := fmt.Sprint(port, "\x00", fleetName, "\x00", myName, "\x00", autoPort)
	f.mu.Lock()
	if f.mode == "host" && f.hostReq == req && f.open != open { // only the join setting changed: no restart
		f.open = open
		f.event("info", map[bool]string{true: "Players with the code now get in freely", false: "Players with the code now wait for you to let them in"}[open])
		f.mu.Unlock()
		return nil
	}
	f.mu.Unlock()
	f.mu.Lock()
	same := f.mode == "host" && f.hostReq == req
	f.mu.Unlock()
	if same { // a second click on Host: already hosting just that
		return nil
	}
	f.stop()
	cert, fp, err := selfSigned()
	if err != nil {
		return err
	}
	srvTLS := &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
	ln, err := tls.Listen("tcp", fmt.Sprintf(":%d", port), srvTLS)
	if err != nil {
		return fmt.Errorf("couldn't open port %d: %w", port, err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/fleet/join", f.srvJoin)
	mux.HandleFunc("/fleet/sync", f.srvSync)
	mux.HandleFunc("/fleet/leave", f.srvLeave)
	mux.HandleFunc("/fleet/squad", f.srvSquad)
	mux.HandleFunc("/fleet/live", f.srvLive)
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, MaxHeaderBytes: 16 << 10,
		ErrorLog: nil}
	f.mu.Lock()
	f.mode, f.name, f.port, f.srv, f.fp, f.srvTLS, f.rl = "host", cleanName(fleetName), ln.Addr().(*net.TCPAddr).Port, srv, fp, srvTLS, nil
	f.ln = ln
	if len(cert.Certificate) > 0 {
		sum := sha256.Sum256(cert.Certificate[0])
		f.certSum = sum[:]
	}
	if strings.TrimSpace(fleetName) == "" {
		f.name = cleanName(myName) + "'s fleet"
	}
	f.code = fleetCode()
	f.hostReq = req
	f.members = map[string]*fleetMember{}
	f.fails = map[string]*fleetFail{}
	f.failAll, f.pauseTo = failBudget{}, time.Time{}
	f.lives = map[string]*liveConn{}
	f.pub = ""
	f.sqNames = nil
	f.selfID = randHex(6)
	f.open, f.pending, f.invited, f.fid = open, nil, nil, randHex(8)
	f.meName = cleanName(myName)
	f.members[f.selfID] = &fleetMember{ID: f.selfID, Name: f.meName, Host: true, Status: f.me, Seen: nowMs(), Joined: nowMs()}
	if f.trust != nil {
		f.members[f.selfID].Ver = f.trust.Self(f.meName)
	}
	f.events = nil
	f.event("info", "Fleet open on port "+strconv.Itoa(f.port))
	quit := make(chan struct{})
	f.quit = quit
	f.mu.Unlock()
	dlog.Infof("fleet", "hosting %q on port %d, certificate %x, open the port automatically=%v", f.name, f.port, f.certSum[:4], autoPort)
	go func() { _ = srv.Serve(ln) }()
	go f.janitor(quit)
	// invites must carry the internet address, never the home-network one: look it up straight away
	go func() {
		ip, err := publicIP()
		if err != nil {
			dlog.Warnf("fleet", "host: internet address lookup failed: %v", err)
			return
		}
		dlog.Infof("fleet", "host: internet address %s", ip)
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
	if len(f.sqNames) > 0 {
		v.SquadNames = make(map[string]string, len(f.sqNames))
		for k, n := range f.sqNames {
			v.SquadNames[k] = n
		}
	}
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
		V      int             `json:"v"`    // (12-21) 2: can wait for the host's yes
		Wait   string          `json:"wait"` // asking again about a waiting join
		FN     map[string]any  `json:"fn"`   // FrontierNav proof (fleet_trust.go)
	}
	if !readJSON(w, r, 4<<10+fleetStatusMax, &req) {
		return
	}
	ip := remoteIP(r)
	fk := failKey(ip)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" {
		writeJSONTo(w, http.StatusGone, map[string]string{"error": "This fleet is closed."})
		return
	}
	now := time.Now()
	if x := f.fails[fk]; x != nil && x.n >= fleetMaxFails && now.Before(x.until) {
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too many wrong codes. Try again in a few minutes."})
		return
	}
	if now.Before(f.pauseTo) {
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too many wrong codes on this fleet: joining is paused for a few minutes, and the host has a new join code."})
		return
	}
	if subtle.ConstantTimeCompare([]byte(digitsOnly(req.Code)), []byte(f.code)) != 1 {
		x := f.fails[fk]
		if x == nil {
			x = &fleetFail{}
			f.fails[fk] = x
		}
		x.n++
		x.until = now.Add(fleetBlockFor)
		dlog.Warnf("fleet", "host: wrong join code from %s (%d of %d)", ip, x.n, fleetMaxFails)
		if f.failAll.add(now) { // someone is guessing from many addresses: the old code is spent
			f.code, f.pauseTo = fleetCode(), now.Add(fleetPauseFor)
			dlog.Warnf("fleet", "host: %d wrong join codes in %v: new code, joins paused for %v", fleetFleetFails, fleetBlockFor, fleetPauseFor)
			f.event("info", "Many wrong join codes: new join code, joining paused for "+fleetPauseFor.String())
		}
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Wrong join code."})
		return
	}
	delete(f.fails, fk)
	if len(f.members) >= fleetMaxMembers {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": "The fleet is full."})
		return
	}
	name := cleanName(req.Name)
	if len(req.FN) > 8 {
		req.FN = nil
	}
	if !f.open {
		if req.V < 2 {
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "The host lets players in one at a time. Update Ether Link to ask to join."})
			return
		}
		f.waitingJoinLocked(w, req.Wait, name, ip, req.Status, req.FN)
		return
	}
	m := f.newMemberLocked(name, req.Status, ip)
	m.proof = req.FN
	f.verifyLaterLocked(m.ID, m.Name, req.FN)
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

func (f *fleet) newClient(pin *fleetPin) *http.Client {
	tr := &http.Transport{
		TLSClientConfig:     tlsConfPin(pin),
		DialContext:         func(ctx context.Context, _, addr string) (net.Conn, error) { return f.dialRaw(ctx, addr) },
		TLSHandshakeTimeout: 5 * time.Second,
		MaxIdleConns:        2,
		IdleConnTimeout:     30 * time.Second,
	}
	return &http.Client{Transport: tr, Timeout: 12 * time.Second}
}

// tlsConfPin: the host's certificate is self-signed, so it's checked against the one
// remembered on joining (the pin) instead of a certificate authority.
func tlsConfPin(pin *fleetPin) *tls.Config {
	return &tls.Config{
		InsecureSkipVerify: true, // self-signed: checked by the pin below instead
		MinVersion:         tls.VersionTLS12,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return errors.New("no certificate")
			}
			sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
			pin.mu.Lock()
			defer pin.mu.Unlock()
			if pin.sum == nil {
				pin.sum = sum[:]
				return nil
			}
			if !bytes.Equal(pin.sum, sum[:]) {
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
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusAccepted { // 202: waiting for the host (12-21)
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

func (f *fleet) join(addr, code, myName string) error { return f.joinVia(addr, code, myName, nil, nil) }

// joinPinned: join with the host's certificate known in advance (a FrontierNav invite), instead of trusting the first one seen
func (f *fleet) joinPinned(addr, code, myName string, pin []byte) error {
	return f.joinVia(addr, code, myName, pin, nil)
}

// joinVia: joinPinned, with the FrontierNav relay as the way in when the host can't be reached directly
func (f *fleet) joinVia(addr, code, myName string, pin []byte, relay func(context.Context) (net.Conn, error)) error {
	myName = f.myName(myName)
	f.op.Lock()
	defer f.op.Unlock()
	if strings.TrimSpace(addr) == "" && relay != nil {
		addr = relayPlaceholder
	}
	a, err := normAddr(addr)
	if err != nil {
		return err
	}
	f.mu.Lock()
	same := f.mode == "member" && f.addr == a && f.quit != nil && f.state == "live"
	if same && pin != nil && f.pin != nil {
		f.pin.mu.Lock()
		same = bytes.Equal(f.pin.sum, pin)
		f.pin.mu.Unlock()
	}
	f.mu.Unlock()
	if same { // a second click on Join (or the same invite twice): already in that fleet
		dlog.Infof("fleet", "join %s: already in that fleet", a)
		return nil
	}
	f.stop()
	fp := &fleetPin{sum: pin}
	f.mu.Lock()
	f.mode, f.addr, f.pin, f.state, f.lastErr, f.events, f.view, f.link, f.skew = "member", a, fp, "connecting", "", nil, nil, "", 0
	f.linkV, f.linkVia, f.via, f.relayDial, f.mcache = 0, "", "", relay, nil
	dlog.Infof("fleet", "joining %s: certificate pinned=%v, relay ticket=%v", a, pin != nil, relay != nil)
	f.meName = cleanName(myName)
	client := f.newClient(fp)
	f.client = client
	me, trust := f.me, f.trust
	f.mu.Unlock()
	var res struct {
		ID    string     `json:"id"`
		Token string     `json:"token"`
		Fleet *fleetView `json:"fleet"`
		Wait  string     `json:"wait"`
		Msg   string     `json:"msg"`
	}
	body := map[string]any{"code": code, "name": myName, "status": me, "v": 2}
	if trust != nil { // (12-21) the FrontierNav proof is for this host's certificate: learn it first if no invite gave it
		if fp.sum == nil {
			if r, err := client.Get("https://" + a + "/fleet/hello"); err == nil {
				r.Body.Close()
			}
		}
		fp.mu.Lock()
		sum := append([]byte(nil), fp.sum...)
		fp.mu.Unlock()
		if len(sum) > 0 {
			if pr := trust.Prove(sum, cleanName(myName)); pr != nil {
				body["fn"] = pr
			}
		}
	}
	fail := func(err error) error {
		f.mu.Lock()
		if f.client == client {
			f.mode, f.state, f.lastErr = "", "failed", friendlyNetErr(err)
		}
		f.mu.Unlock()
		return errors.New(friendlyNetErr(err))
	}
	if _, err := fleetPost(client, a, "/fleet/join", body, &res); err != nil {
		return fail(err)
	}
	finish := func() error {
		quit := make(chan struct{})
		f.mu.Lock()
		if f.client != client || f.mode != "member" { // Leave was pressed while joining: tell the host, don't stay
			f.mu.Unlock()
			var out map[string]any
			go fleetPost(client, a, "/fleet/leave", map[string]string{"token": res.Token}, &out)
			return errors.New("Left before the join finished.")
		}
		f.token, f.view, f.state, f.lastOK, f.quit = res.Token, res.Fleet, "live", nowMs(), quit
		if f.view != nil {
			f.view.SquadNames = cleanNames(f.view.SquadNames)
		}
		if res.Fleet != nil {
			f.name = res.Fleet.Name
		}
		f.mu.Unlock()
		go f.memberLoop(quit)
		return nil
	}
	if res.Token != "" || res.Wait == "" {
		return finish()
	}
	// (12-21) a fleet that asks its host: wait for the yes in the background, asking again every 2 s (Leave stops it)
	f.mu.Lock()
	f.state, f.lastErr = "waiting", ""
	f.mu.Unlock()
	dlog.Infof("fleet", "join %s: waiting for the host to let me in", a)
	go func() {
		for t0 := time.Now(); res.Token == "" && res.Wait != ""; {
			time.Sleep(2 * time.Second)
			f.mu.Lock()
			gone := f.client != client || f.mode != "member"
			f.mu.Unlock()
			if gone {
				dlog.Infof("fleet", "join %s: stopped waiting (left)", a)
				return
			}
			if time.Since(t0) > fleetWaitFor {
				_ = fail(errors.New("The host didn't answer in time. Ask again."))
				return
			}
			body["wait"] = res.Wait
			res.Wait = ""
			if _, err := fleetPost(client, a, "/fleet/join", body, &res); err != nil {
				_ = fail(err)
				return
			}
		}
		if err := finish(); err == nil {
			dlog.Infof("fleet", "join %s: the host let me in", a)
		}
	}()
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
			case code == http.StatusUpgradeRequired && f.linkV != 1: // a host with only version 1 of the live link
				dlog.Infof("fleet", "member: the host has only version 1 of the live link: using it")
				f.linkV, wait = 1, 0
			case code == http.StatusNotFound || code == http.StatusMethodNotAllowed: // an older host: poll instead
				dlog.Infof("fleet", "member: the host has no live link (older Ether Link): polling every second")
				poll, wait = true, 0
				f.link = "poll"
			case code == http.StatusUnauthorized || code == http.StatusGone || code == liveBye:
				dlog.Infof("fleet", "member: out of the fleet (%d): %s", code, f.lastErr)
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
				dlog.Infof("fleet", "member: live link down (%v); reconnecting", err)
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
			v.SquadNames = cleanNames(v.SquadNames)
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
	mode, srv, quit, tok, c, addr, lives, pm, rl := f.mode, f.srv, f.quit, f.token, f.client, f.addr, f.lives, f.pm, f.rl
	ln := f.ln
	f.ln = nil
	f.mode, f.srv, f.quit, f.token, f.code, f.view, f.members, f.state, f.lives, f.pm, f.link, f.rl = "", nil, nil, "", "", nil, nil, "", nil, nil, "", nil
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
	if ln != nil {
		_ = ln.Close() // the port is free when stop returns (Host right after Leave, or a fleet closed at once)
	}
	for _, lc := range lives {
		lc.closeAfter(time.Second)
	}
	if rl != nil { // after the goodbyes: relayed members get theirs through it
		_ = rl.Close()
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
	name = f.myName(name) // (12-21) the game handle, whatever the page sent
	f.mu.Lock()
	defer f.mu.Unlock()
	changed := !bytes.Equal(f.me, st)
	f.me = st
	if name != "" {
		if n := cleanName(name); n != f.meName {
			f.meName = n
			changed = true // a member's writer tells the host (nameMsg)
			if f.mode == "host" && f.trust != nil {
				if m := f.members[f.selfID]; m != nil {
					m.Ver = f.trust.Self(n)
				}
			}
		}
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
	out := map[string]any{"mode": f.mode, "name": f.name, "now": nowMs(), "me": f.myName("")}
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
		if st, e := f.relayStateLocked(); st != "" {
			out["relay"], out["relayErr"] = st, e
		}
		out["fleet"] = f.viewLocked(f.selfID)
		out["open"] = f.open
		out["hide"] = f.hideHost
		out["pending"] = f.pendingListLocked() // (12-21) joins waiting for my yes
	case "member":
		out["addr"] = f.addr
		out["state"] = f.state
		out["error"] = f.lastErr
		out["lastOK"] = f.lastOK
		out["link"] = f.link
		out["via"] = f.linkVia
		if f.view != nil {
			v := *f.view
			v.Members = make([]*fleetMember, len(f.view.Members)) // copies: live updates change them after we unlock
			for i, m := range f.view.Members {
				c := *m
				if c.ID == v.You && f.me != nil {
					c.Status = f.me // version 2 doesn't echo my own status back
				}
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
		// (12-21 drill) a removed player still knew the join code and could walk straight back in: the code changes.
		// Members already in stay in; share the new code with anyone still joining.
		f.code = fleetCode()
		f.event("kick", m.Name+" was removed. New join code, so they can't rejoin with the old one")
		f.revokeRelayLocked(m.ip) // (12-21) and their FrontierNav relay ticket for this fleet stops working
		if lc := f.lives[id]; lc != nil {
			lc.bye = "removed"
			lc.poke()
		}
	}
}

// Squads (KinaImma 12-19): A–E like a battle group. The host puts anyone in a squad or takes them out; every member
// can pick or leave a squad for themselves.
var fleetSquads = map[string]bool{"": true, "A": true, "B": true, "C": true, "D": true, "E": true}

func normSquad(s string) (string, error) {
	s = strings.ToUpper(strings.TrimSpace(s))
	if s == "NONE" {
		s = ""
	}
	if !fleetSquads[s] {
		return "", errors.New("unknown squad")
	}
	return s, nil
}

// cleanSquadName: a squad nickname as players type it, made safe to show everywhere: letters and digits of any
// language plus - _ . ' ! & # + /, single spaces, at most squadNameMax characters. Anything else (control and
// direction characters, zero-width marks, emoji, angle brackets, quotes) is dropped.
const squadNameMax = 16

func cleanSquadName(s string) string {
	var b strings.Builder
	n, space := 0, false
	for _, r := range strings.TrimSpace(s) {
		if n >= squadNameMax {
			break
		}
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("-_.'!&#+/", r):
			if space && n > 0 {
				if n+1 >= squadNameMax {
					return b.String()
				}
				b.WriteByte(' ')
				n++
			}
			space = false
			b.WriteRune(r)
			n++
		case unicode.IsSpace(r):
			space = true
		}
	}
	return b.String()
}

// squadName: the leader names a squad ("" clears it). Only the host can: names are the fleet's, like who's in which squad.
func (f *fleet) squadName(squad, name string) error {
	sq, err := normSquad(squad)
	if err != nil || sq == "" {
		return errors.New("unknown squad")
	}
	name = cleanSquadName(name)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" {
		return errors.New("only the fleet leader can name squads")
	}
	if f.sqNames == nil {
		f.sqNames = map[string]string{}
	}
	if f.sqNames[sq] == name {
		return nil
	}
	if name == "" {
		delete(f.sqNames, sq)
		f.event("squad", "Squad "+sq+" has no name now")
	} else {
		f.sqNames[sq] = name
		f.event("squad", "Squad "+sq+" is now "+name)
	}
	for _, lc := range f.lives { // members get the whole view once, names included
		lc.full = true
		lc.poke()
	}
	return nil
}

func (f *fleet) setSquadLocked(m *fleetMember, sq string) {
	if m.Squad == sq {
		return
	}
	m.Squad = sq
	f.touchLocked(m.ID)
	if sq == "" {
		f.event("squad", m.Name+" left their squad")
	} else {
		f.event("squad", m.Name+" joined Squad "+sq)
	}
}

// srvSquad: a member picks (or leaves) a squad for themselves.
func (f *fleet) srvSquad(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"token"`
		Squad string `json:"squad"`
	}
	if !readJSON(w, r, 1<<10, &req) {
		return
	}
	sq, err := normSquad(req.Squad)
	if err != nil {
		writeJSONTo(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	m := f.memberByToken(req.Token)
	if f.mode != "host" || m == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "Not in this fleet."})
		return
	}
	f.setSquadLocked(m, sq)
	writeJSONTo(w, http.StatusOK, map[string]bool{"ok": true})
}

// squad: the host moves anyone (id, or "" for itself); a member moves only itself, through the host.
func (f *fleet) squad(id, squad string) error {
	sq, err := normSquad(squad)
	if err != nil {
		return err
	}
	f.mu.Lock()
	switch f.mode {
	case "host":
		if id == "" {
			id = f.selfID
		}
		m := f.members[id]
		if m == nil {
			f.mu.Unlock()
			return errors.New("not in this fleet")
		}
		f.setSquadLocked(m, sq)
		f.mu.Unlock()
		return nil
	case "member":
		you, tok := "", f.token
		if f.view != nil {
			you = f.view.You
		}
		f.mu.Unlock()
		if id != "" && id != you {
			return errors.New("only the host can move other members")
		}
		var res map[string]any
		code, err := f.post("/fleet/squad", map[string]string{"token": tok, "squad": sq}, &res)
		if err != nil {
			return errors.New(friendlyNetErr(err))
		}
		if code != http.StatusOK {
			return errors.New("the host didn't take the change")
		}
		return nil
	}
	f.mu.Unlock()
	return errors.New("not in a fleet")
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
		Squad  string          `json:"squad"`
		Label  string          `json:"label"` // squad nickname
		Open   *bool           `json:"open"`  // (12-21) host: "Allow players to join the fleet freely?" (default yes)
		Hide   *bool           `json:"hide"`  // (12-24) host: hide "Hosting fleet" from FrontierNav friends (default no)
	}
	if !readJSON(w, r, 4<<10+fleetStatusMax, &req) {
		return
	}
	var err error
	switch req.Action {
	case "host":
		err = f.hostOpen(req.Port, req.Fleet, req.Name, req.Auto == nil || *req.Auto, req.Open == nil || *req.Open)
		if req.Hide != nil {
			f.setHideHost(*req.Hide)
		}
	case "hide": // (12-24) while hosting
		f.setHideHost(req.Hide != nil && *req.Hide)
	case "approve", "deny": // (12-21) a join waiting for the host
		err = f.answerJoin(req.ID, req.Action == "approve")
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
	case "squad":
		err = f.squad(req.ID, req.Squad)
	case "squadname":
		err = f.squadName(req.Squad, req.Label)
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

// inviteInfo: what a FrontierNav invite carries while hosting: where to connect, the join code and the full
// certificate fingerprint. ok is false when not hosting. addr is "" while the internet address isn't known yet
// (the relay ticket fnav.go adds is then the only way in).
func (f *fleet) setHideHost(on bool) { f.mu.Lock(); f.hideHost = on; f.mu.Unlock() }

// hostShown (12-24): what FrontierNav friends see of the fleet I host: its name and size, unless I hide it
func (f *fleet) hostShown() (name string, n int, show bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" || f.code == "" || f.hideHost {
		return "", 0, false
	}
	return f.name, len(f.members), true
}

func (f *fleet) inviteInfo() (payload map[string]any, name string, ok bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" || f.code == "" || len(f.certSum) == 0 {
		return nil, "", false
	}
	addr, port := f.pub, f.port
	if f.pm != nil {
		if i := f.pm.info(); i.State == "open" && i.ExtPort > 0 {
			port = i.ExtPort
			if i.ExtIP != "" {
				addr = i.ExtIP
			}
		}
	}
	if testInviteAddr != "" {
		addr = testInviteAddr
	}
	return map[string]any{"addr": addr, "port": port, "code": f.code, "fp": hex.EncodeToString(f.certSum)}, f.name, true
}

// testInviteAddr: tests only (an address that can't be reached, to force the relay)
var testInviteAddr string

// fleetMode: "", "host" or "member"
func (f *fleet) fleetMode() (string, string) { f.mu.Lock(); defer f.mu.Unlock(); return f.mode, f.name }

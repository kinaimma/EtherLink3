package main

// Phone link (Ether Link 3.0.0, preliminary): the PC side of the future Android companion app. The plan, the protocol
// and what's still to do are in the project doc claude/android-companion-plan.md. Off until the player turns it on
// (Systems → Phone link).
//
// The phone can't read the game, so Ether Link streams to it over the local network:
//   - its own HTTPS server on TCP 47660, with a certificate made once and kept (companion\cert.pem), so a paired phone
//     can pin its fingerprint; only local-network addresses are answered (private, link-local, loopback and
//     100.64.0.0/10, which covers Tailscale);
//   - pairing: the player starts pairing in Ether Link, which shows a 6-digit code for 3 minutes and a QR code of
//     etherlink://pair?h=<address>:<port>&c=<code>&f=<first 32 hex of the certificate's SHA-256> (qr.go), so a phone
//     that scans it pins the certificate from the first contact; the phone sends the code with its name and gets a
//     long-lived token (only its SHA-256 is kept). Wrong codes: 5 tries per address, then
//     10 minutes out (the Fleet rules). Devices can be removed from Systems;
//   - read-only: the phone gets a snapshot (your status as Interlink reads it, the fleet, the game build) and a live
//     link (length-prefixed JSON frames, as Fleet's), and can fetch a short allow-list of cache files (the ship list,
//     the low-poly hologram ships (and a finer cut for the tablet scope), ship pictures, the Star Map and planets, the game data sets, and the player's own
//     keybindings and USER.cfg as text). No ship interiors, no textures, nothing that changes the game files, no key
//     presses. aUEC is stripped as in Fleet.
//   - game actions (Star Citizen 5.0+, 2026-12-07): a phone the player has allowed (Systems → Phone link, per phone, off
//     by default) can run the actions the game itself offers through its telemetry API (telemetry_actions.go), so a
//     tablet can be a touch panel for flight systems. Only names the game listed; self-destruct and eject need
//     {confirm:true} (the phone's slide-and-hold); one action at a time per phone, at least 100 ms apart. The last
//     actions are listed in Systems. The snapshot carries the ship's state from telemetry, so buttons show it.
//   - the snapshot also says whether Star Citizen is running and in front, and carries what Ether Link reads from
//     Game.log: place, jurisdiction, quantum target, the recent events and this session's contracts. While a phone is on
//     the live link, Ether Link reads Game.log for it (as Radio and Factions do for theirs). (2026-12-07, the ideas
//     from the Android port of Spooner's Systems that fit a read-only link.)
//
// Endpoints (TLS):
//   GET  /companion/v1/hello                    {app, proto, version, name}: no token (discovery)
//   POST /companion/v1/pair      {code, device} {id, token, fingerprint}
//   GET  /companion/v1/snapshot                 the snapshot (Authorization: Bearer <token>)
//   GET  /companion/v1/live                     Upgrade: etherlink-companion/1, then frames: {t:"snap", at, d} on
//                                               change (at most every rate ms, 1000 by default), {t:"ping"} every
//                                               10 s; the phone sends {t:"ping"} or {t:"rate", ms} (1000–60000)
//   GET  /companion/v1/file?p=<cache name>      one allowed cache file, with ETag; also cfg/actionmaps.xml and cfg/USER.cfg
//                                               (the player's keybindings and console variables, as text)
//   GET  /companion/v1/actions                  {allowed, ready, error, actions: [{name, category, holdable, danger}]}
//   POST /companion/v1/action {name, holdMs, confirm}  {status: OK | RATE_LIMITED | MAP_INACTIVE | …, message}
//                                               403 not allowed, 409 not ready, 404 not offered, 428 needs confirm,
//                                               429 too fast
// The snapshot's "control" is {allowed, ready} for the asking phone, "vehicle" the ship's state from telemetry and
// "weapons" its countermeasures and weapons (while telemetry is live).

import (
	"bufio"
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
	"encoding/pem"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	companionPort     = 47660
	companionProto    = "etherlink-companion/1"
	companionPairFor  = 3 * time.Minute
	companionMaxDevs  = 8
	companionIdle     = 35 * time.Second // the phone pings every 10 s
	companionMaxConns = 64               // open connections at once (8 phones, each with its live link and a few requests)
)

type phoneDevice struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Hash   string `json:"hash"` // SHA-256 of the token (hex); the token itself is only on the phone
	Paired int64  `json:"paired"`
	Seen   int64  `json:"seen"`
	// Actions: the player allowed this phone to run game actions (off by default)
	Actions bool `json:"actions,omitempty"`
}

type companionCfg struct {
	Enabled bool           `json:"enabled"`
	Port    int            `json:"port"`
	Devices []*phoneDevice `json:"devices"`
}

type companion struct {
	dir   string // …\companion: config.json, cert.pem, key.pem
	fleet *fleet
	tele  *telemetry
	game  *gameFiles
	glog  *gameLog  // Game.log (read while a phone is on the live link)
	gcfg  *gameCfg  // the player's keybindings and USER.cfg (read only)
	procT time.Time // gameRunning / foregroundIsGame, asked at most every 5 s (a process snapshot)
	procR [2]bool

	mu      sync.Mutex
	cfg     companionCfg
	srv     *http.Server
	fp      string // SHA-256 of the certificate (hex)
	code    string
	codeTil time.Time
	codeQR  string // the pairing QR code (SVG) for code
	fails   map[string]*fleetFail
	failAll failBudget // wrong codes from everyone: too many end the pairing code
	live    map[*phoneLive]bool
	err     string
	acts    []phoneAct           // the last game actions phones ran (newest last), for Systems
	actAt   map[string]time.Time // per phone: when its last action was sent
	actBusy map[string]bool      // per phone: an action is on its way
}

type phoneAct struct {
	At     int64  `json:"at"`
	Device string `json:"device"`
	Name   string `json:"name"`
	Hold   uint32 `json:"hold,omitempty"`
	Status string `json:"status"`
}

type phoneLive struct {
	dev  string
	conn net.Conn
	done chan struct{}
	once sync.Once
}

func (pl *phoneLive) close() { pl.once.Do(func() { close(pl.done); _ = pl.conn.Close() }) }

func newCompanion(dir string, fl *fleet, te *telemetry, g *gameFiles) *companion {
	c := &companion{dir: dir, fleet: fl, tele: te, game: g, fails: map[string]*fleetFail{}, live: map[*phoneLive]bool{},
		actAt: map[string]time.Time{}, actBusy: map[string]bool{}}
	if b, err := os.ReadFile(filepath.Join(dir, "config.json")); err == nil {
		_ = json.Unmarshal(b, &c.cfg)
	}
	if c.cfg.Port == 0 {
		c.cfg.Port = companionPort
	}
	if c.cfg.Enabled {
		if err := c.start(); err != nil {
			log.Printf("phone link: %v", err)
		}
	}
	return c
}

func (c *companion) saveLocked() {
	_ = os.MkdirAll(c.dir, 0o700)
	b, _ := json.MarshalIndent(&c.cfg, "", " ")
	_ = writeAtomic(filepath.Join(c.dir, "config.json"), b)
}

// cert: the link's certificate, made once and kept (a paired phone pins it).
func (c *companion) cert() (tls.Certificate, string, error) {
	cp, kp := filepath.Join(c.dir, "cert.pem"), filepath.Join(c.dir, "key.pem")
	if cert, err := tls.LoadX509KeyPair(cp, kp); err == nil {
		sum := sha256.Sum256(cert.Certificate[0])
		return cert, hex.EncodeToString(sum[:]), nil
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 62))
	tpl := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "Ether Link phone link"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(20, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, DNSNames: []string{"etherlink.local"}}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	if err := os.MkdirAll(c.dir, 0o700); err != nil {
		return tls.Certificate{}, "", err
	}
	if err := os.WriteFile(kp, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}), 0o600); err != nil {
		return tls.Certificate{}, "", err
	}
	if err := os.WriteFile(cp, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o644); err != nil {
		return tls.Certificate{}, "", err
	}
	cert, err := tls.LoadX509KeyPair(cp, kp)
	if err != nil {
		return tls.Certificate{}, "", err
	}
	sum := sha256.Sum256(der)
	return cert, hex.EncodeToString(sum[:]), nil
}

func (c *companion) start() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.srv != nil {
		return nil
	}
	cert, fp, err := c.cert()
	if err != nil {
		c.err = "Couldn't make the link's certificate: " + err.Error()
		return err
	}
	ln, err := net.Listen("tcp", fmt.Sprintf(":%d", c.cfg.Port))
	if err != nil {
		c.err = fmt.Sprintf("Port %d is in use: pick another", c.cfg.Port)
		return err
	}
	c.fp, c.err = fp, ""
	mux := http.NewServeMux()
	mux.HandleFunc("/companion/v1/hello", c.lan(c.srvHello))
	mux.HandleFunc("/companion/v1/pair", c.lan(c.srvPair))
	mux.HandleFunc("/companion/v1/snapshot", c.lan(c.srvSnapshot))
	mux.HandleFunc("/companion/v1/live", c.lan(c.srvLive))
	mux.HandleFunc("/companion/v1/file", c.lan(c.srvFile))
	mux.HandleFunc("/companion/v1/actions", c.lan(c.srvActions))
	mux.HandleFunc("/companion/v1/action", c.lan(c.srvAction))
	// timeouts and a cap on connections, so idle or trickling ones can't pile up (stress test 12-20); no write
	// timeout: files can be large, and the live link clears its deadlines once upgraded
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second,
		ErrorLog: log.New(discardWriter{}, "", 0)}
	c.srv = srv
	ln = &capListener{Listener: ln, sem: make(chan struct{}, companionMaxConns)}
	go func() {
		if err := srv.Serve(tls.NewListener(ln, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("phone link: %v", err)
		}
	}()
	return nil
}

// capListener: at most cap(sem) connections at a time; more are closed straight away
type capListener struct {
	net.Listener
	sem chan struct{}
}

func (l *capListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		select {
		case l.sem <- struct{}{}:
			return &capConn{Conn: conn, sem: l.sem}, nil
		default:
			_ = conn.Close()
		}
	}
}

type capConn struct {
	net.Conn
	sem  chan struct{}
	once sync.Once
}

func (c *capConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(func() { <-c.sem })
	return err
}

type discardWriter struct{}

func (discardWriter) Write(p []byte) (int, error) { return len(p), nil }

func (c *companion) stop() {
	c.mu.Lock()
	srv := c.srv
	c.srv, c.code = nil, ""
	lives := make([]*phoneLive, 0, len(c.live))
	for pl := range c.live {
		lives = append(lives, pl)
	}
	c.mu.Unlock()
	for _, pl := range lives {
		pl.close()
	}
	if srv != nil {
		_ = srv.Close()
	}
}

// lanAddr: the addresses the link answers (the local network, and Tailscale's 100.64.0.0/10).
var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

func lanAddr(ip net.IP) bool {
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || cgnat.Contains(ip))
}

func (c *companion) lan(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !lanAddr(net.ParseIP(remoteIP(r))) {
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Only phones on your local network can link."})
			return
		}
		h(w, r)
	}
}

func tokenHash(tok string) string { s := sha256.Sum256([]byte(tok)); return hex.EncodeToString(s[:]) }

// device: the paired phone a request's token belongs to (nil: none), seen now.
func (c *companion) device(r *http.Request) *phoneDevice {
	tok := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	if tok == "" {
		return nil
	}
	h := tokenHash(tok)
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, d := range c.cfg.Devices {
		if subtle.ConstantTimeCompare([]byte(d.Hash), []byte(h)) == 1 {
			d.Seen = nowMs()
			return d
		}
	}
	return nil
}

func (c *companion) srvHello(w http.ResponseWriter, r *http.Request) {
	name, _ := os.Hostname()
	writeJSONTo(w, http.StatusOK, map[string]any{"app": "etherlink", "proto": companionProto, "version": appVersion, "name": name})
}

func (c *companion) srvPair(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Code   string `json:"code"`
		Device string `json:"device"`
	}
	if r.Method != http.MethodPost || !readJSON(w, r, 4<<10, &req) {
		return
	}
	ip := remoteIP(r)
	fk := failKey(ip) // an IPv6 /64 counts as one address (stress test 12-20)
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for k, x := range c.fails { // old ones go, so the map can't grow without end
		if now.After(x.until) {
			delete(c.fails, k)
		}
	}
	if c.code == "" || time.Now().After(c.codeTil) {
		writeJSONTo(w, http.StatusGone, map[string]string{"error": "Pairing isn't on: start it in Ether Link (Systems → Phone link)."})
		return
	}
	if x := c.fails[fk]; x != nil && x.n >= fleetMaxFails && time.Now().Before(x.until) {
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too many wrong codes. Try again in a few minutes."})
		return
	}
	if subtle.ConstantTimeCompare([]byte(digitsOnly(req.Code)), []byte(c.code)) != 1 {
		x := c.fails[fk]
		if x == nil {
			x = &fleetFail{}
			c.fails[fk] = x
		}
		x.n++
		x.until = time.Now().Add(fleetBlockFor)
		if c.failAll.add(now) { // guessing from many addresses: this code is spent, pairing has to be started again
			c.code = ""
			writeJSONTo(w, http.StatusGone, map[string]string{"error": "Too many wrong codes: pairing stopped. Start it again in Ether Link."})
			return
		}
		writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "Wrong pairing code."})
		return
	}
	delete(c.fails, fk)
	if len(c.cfg.Devices) >= companionMaxDevs {
		writeJSONTo(w, http.StatusConflict, map[string]string{"error": "Too many phones linked: remove one in Ether Link first."})
		return
	}
	tok := randHex(24)
	d := &phoneDevice{ID: randHex(6), Name: cleanName(req.Device), Hash: tokenHash(tok), Paired: nowMs(), Seen: nowMs()}
	if d.Name == "" || d.Name == "Pilot" {
		d.Name = "Phone"
	}
	c.cfg.Devices = append(c.cfg.Devices, d)
	c.code = "" // one phone per code
	c.saveLocked()
	writeJSONTo(w, http.StatusOK, map[string]any{"id": d.ID, "token": tok, "fingerprint": c.fp})
}

// snapshot: what the phone shows (dev: the asking phone's id). Built fresh each time (cheap: the fleet is at most 32
// members).
func (c *companion) snapshot(dev string) map[string]any {
	out := map[string]any{"v": 1, "app": appVersion}
	if c.fleet != nil {
		c.fleet.mu.Lock()
		me, name := c.fleet.me, c.fleet.meName
		c.fleet.mu.Unlock()
		if len(me) > 0 {
			out["me"] = json.RawMessage(me) // as the page sent it to Fleet (sanitized: no aUEC)
		}
		out["name"] = name
		fs := c.fleet.snapshot()
		fl := map[string]any{"mode": fs["mode"], "name": fs["name"]}
		for _, k := range []string{"code", "state", "error", "fleet"} { // not the host's addresses, port or fingerprint
			if v, ok := fs[k]; ok {
				fl[k] = v
			}
		}
		if v, ok := fl["fleet"].(*fleetView); ok && v != nil {
			c := *v
			c.Now = 0 // the phone has its own clock; Seen times are the host's
			if len(c.Events) > 20 {
				c.Events = c.Events[len(c.Events)-20:]
			}
			fl["fleet"] = &c
		}
		out["fleet"] = fl
	}
	if c.tele != nil {
		c.tele.mu.Lock()
		out["telemetry"] = map[string]any{"enabled": c.tele.enabled, "status": c.tele.status}
		if c.tele.status == "live" && time.Since(c.tele.lastFrame) < 3*time.Second {
			if v, ok := c.tele.frame["vehicle"].(map[string]any); ok { // frames are replaced, never changed: safe to share
				if st, ok := v["state"].(map[string]any); ok {
					out["vehicle"] = st
				}
			}
			if w, ok := c.tele.frame["weapons"].(map[string]any); ok { // countermeasures and the weapon list (no settings)
				wp := map[string]any{}
				for _, k := range []string{"countermeasures", "weapons", "preset_name"} {
					if x, ok := w[k]; ok {
						wp[k] = x
					}
				}
				out["weapons"] = wp
			}
		}
		c.tele.mu.Unlock()
		out["control"] = map[string]any{"allowed": c.allowed(dev), "ready": c.tele.actionReady()}
	}
	run, front := c.gameState()
	gm := map[string]any{"running": run, "front": front}
	if c.game != nil {
		gm["build"], gm["building"] = c.game.cacheKey(), c.game.pb.busy()
	}
	out["game"] = gm
	if c.glog != nil {
		c.glog.mu.Lock()
		if c.glog.enabled {
			s := c.glog.st
			ev := s.Events
			if len(ev) > 20 {
				ev = ev[len(ev)-20:]
			}
			ct := s.Contracts
			if len(ct) > 20 {
				ct = ct[len(ct)-20:]
			}
			out["gamelog"] = map[string]any{"system": s.System, "jurisdiction": s.Jurisdiction, "body": s.Body, "bodyType": s.BodyType,
				"armistice": s.Armistice, "qtTarget": s.QTTarget, "shard": s.Shard, "joinedAt": s.JoinedAt,
				"events": append(make([]glEvent, 0, len(ev)), ev...), "contracts": append(make([]glContract, 0, len(ct)), ct...)}
		}
		c.glog.mu.Unlock()
	}
	return out
}

// gameState: whether Star Citizen is running, and whether it's the window in front (cached 5 s).
func (c *companion) gameState() (running, front bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.procT) > 5*time.Second {
		run := gameRunning()
		c.procR = [2]bool{run, run && foregroundIsGame()}
		c.procT = time.Now()
	}
	return c.procR[0], c.procR[1]
}

// readGameLog: Game.log is read while any phone is on the live link.
func (c *companion) readGameLog() {
	if c.glog == nil {
		return
	}
	c.mu.Lock()
	on := len(c.live) > 0
	c.mu.Unlock()
	c.glog.setEnabled("phone", on, nil)
}

func (c *companion) srvSnapshot(w http.ResponseWriter, r *http.Request) {
	d := c.device(r)
	if d == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "This phone isn't linked."})
		return
	}
	s := c.snapshot(d.ID)
	s["at"] = nowMs()
	writeJSONTo(w, http.StatusOK, s)
}

func (c *companion) srvLive(w http.ResponseWriter, r *http.Request) {
	if !strings.EqualFold(r.Header.Get("Upgrade"), companionProto) {
		writeJSONTo(w, http.StatusUpgradeRequired, map[string]string{"error": "upgrade required"})
		return
	}
	d := c.device(r)
	if d == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "This phone isn't linked."})
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		writeJSONTo(w, http.StatusInternalServerError, map[string]string{"error": "can't upgrade"})
		return
	}
	conn, brw, err := hj.Hijack()
	if err != nil {
		return
	}
	_ = conn.SetDeadline(time.Time{})
	_, _ = brw.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: " + companionProto + "\r\nConnection: Upgrade\r\n\r\n")
	if brw.Flush() != nil {
		_ = conn.Close()
		return
	}
	pl := &phoneLive{dev: d.ID, conn: conn, done: make(chan struct{})}
	c.mu.Lock()
	if c.srv == nil {
		c.mu.Unlock()
		_ = conn.Close()
		return
	}
	c.live[pl] = true
	c.mu.Unlock()
	c.readGameLog()
	rate := make(chan time.Duration, 1)
	go c.liveWriter(pl, brw.Writer, rate)
	c.liveReader(pl, brw.Reader, rate)
	pl.close()
	c.mu.Lock()
	delete(c.live, pl)
	c.mu.Unlock()
	c.readGameLog()
}

func (c *companion) liveReader(pl *phoneLive, r *bufio.Reader, rate chan time.Duration) {
	for {
		_ = pl.conn.SetReadDeadline(time.Now().Add(companionIdle))
		var msg struct {
			T  string `json:"t"`
			Ms int    `json:"ms"`
		}
		if readFrame(r, 4<<10, &msg) != nil || msg.T == "bye" {
			return
		}
		if msg.T == "rate" {
			select {
			case <-rate:
			default:
			}
			rate <- time.Duration(min(60000, max(250, msg.Ms))) * time.Millisecond // 250 ms for a control panel
		}
	}
}

func (c *companion) liveWriter(pl *phoneLive, w *bufio.Writer, rate chan time.Duration) {
	defer pl.close()
	every := time.Second
	tick := time.NewTicker(every)
	defer tick.Stop()
	var last [32]byte
	lastSent := time.Time{}
	for {
		b, _ := json.Marshal(c.snapshot(pl.dev))
		sum := sha256.Sum256(b)
		var frame any
		if sum != last {
			frame = map[string]any{"t": "snap", "at": nowMs(), "d": json.RawMessage(b)}
			last = sum
		} else if time.Since(lastSent) >= 10*time.Second {
			frame = map[string]any{"t": "ping", "at": nowMs()}
		}
		if frame != nil {
			_ = pl.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if writeFrame(w, frame) != nil {
				return
			}
			lastSent = time.Now()
		}
		select {
		case <-pl.done:
			return
		case d := <-rate:
			if d != every {
				every = d
				tick.Reset(every)
			}
		case <-tick.C:
		}
	}
}

// the cache files a phone may fetch: lists and low-poly models, never interiors or textures
var reCompanionFile = regexp.MustCompile(`^(item/ships\.json\.gz|` + regexp.QuoteMeta(starMapDoc) + `|mesh/holo(hd)?\.[A-Za-z0-9_\-]+\.m3d\.gz|tex/ship\.[A-Za-z0-9_\-]+\.34\.webp|tex/planet\.[a-z0-9]+\.webp|data/(wikelo|mining|factions|keybinds)\.json\.gz)$`)

func (c *companion) srvFile(w http.ResponseWriter, r *http.Request) {
	if c.device(r) == nil {
		writeJSONTo(w, http.StatusUnauthorized, map[string]string{"error": "This phone isn't linked."})
		return
	}
	name := r.URL.Query().Get("p")
	if kind := map[string]string{"cfg/actionmaps.xml": "actionmaps", "cfg/USER.cfg": "usercfg"}[name]; kind != "" {
		c.srvCfg(w, r, kind) // the player's own keybindings / console variables, as the game keeps them
		return
	}
	if !reCompanionFile.MatchString(name) || c.game == nil {
		http.NotFound(w, r)
		return
	}
	etag := `"` + c.game.cacheKey() + "/" + name + `"`
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	b, ok := c.game.cache.read(name)
	if !ok && strings.HasPrefix(name, "mesh/holo") { // the low-poly ships are made on first ask (holo.go)
		b, ok = c.game.read(name)
	}
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	_, _ = w.Write(b)
}

// handle: the page's /api/companion. GET: state. POST {action: enable | disable | pair | unpair | remove | allow, id, port,
// on}; allow sets whether phone id may run game actions.
func (c *companion) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			Action string `json:"action"`
			ID     string `json:"id"`
			Port   int    `json:"port"`
			On     bool   `json:"on"`
		}
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req)
		switch req.Action {
		case "enable":
			c.mu.Lock()
			if req.Port >= 1024 && req.Port <= 65535 && req.Port != c.cfg.Port {
				c.cfg.Port = req.Port
			}
			c.cfg.Enabled = true
			c.saveLocked()
			c.mu.Unlock()
			c.stop()
			_ = c.start()
		case "disable":
			c.mu.Lock()
			c.cfg.Enabled = false
			c.saveLocked()
			c.mu.Unlock()
			c.stop()
		case "pair":
			addrs := lanAddrs()
			c.mu.Lock()
			if c.srv != nil {
				c.code, c.codeTil = fleetCode(), time.Now().Add(companionPairFor)
				c.codeQR = ""
				if len(addrs) > 0 { // the phone scans address, code and the certificate's fingerprint (it pins it from the start)
					a := addrs[0]
					for _, x := range addrs {
						if strings.HasPrefix(x, "192.168.") {
							a = x
							break
						}
					}
					fp := c.fp
					if len(fp) > 32 {
						fp = fp[:32]
					}
					c.codeQR, _ = qrSVG(fmt.Sprintf("etherlink://pair?h=%s:%d&c=%s&f=%s", a, c.cfg.Port, c.code, fp))
				}
			}
			c.mu.Unlock()
		case "unpair":
			c.mu.Lock()
			c.code = ""
			c.mu.Unlock()
		case "allow":
			c.mu.Lock()
			for _, d := range c.cfg.Devices {
				if d.ID == req.ID {
					d.Actions = req.On
				}
			}
			c.saveLocked()
			c.mu.Unlock()
		case "remove":
			c.mu.Lock()
			var keep []*phoneDevice
			for _, d := range c.cfg.Devices {
				if d.ID != req.ID {
					keep = append(keep, d)
				}
			}
			c.cfg.Devices = keep
			c.saveLocked()
			var drop []*phoneLive
			for pl := range c.live {
				if pl.dev == req.ID {
					drop = append(drop, pl)
				}
			}
			c.mu.Unlock()
			for _, pl := range drop {
				pl.close()
			}
		}
	}
	writeJSON(w, c.state())
}

func (c *companion) state() map[string]any {
	addrs := lanAddrs()
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.code != "" && time.Now().After(c.codeTil) {
		c.code = ""
	}
	connected := map[string]int{}
	for pl := range c.live {
		connected[pl.dev]++
	}
	devs := []map[string]any{}
	for _, d := range c.cfg.Devices {
		devs = append(devs, map[string]any{"id": d.ID, "name": d.Name, "paired": d.Paired, "seen": d.Seen, "live": connected[d.ID] > 0,
			"actions": d.Actions})
	}
	st := map[string]any{"enabled": c.cfg.Enabled, "running": c.srv != nil, "port": c.cfg.Port, "addrs": addrs, "fingerprint": c.fp,
		"devices": devs, "live": len(c.live), "error": c.err, "acts": append(make([]phoneAct, 0, len(c.acts)), c.acts...)}
	if c.code != "" {
		st["code"], st["codeLeft"], st["qr"] = c.code, time.Until(c.codeTil).Milliseconds(), c.codeQR
	}
	return st
}

// phones: how many phones are on the live link now (the page keeps sending its status while there are any).
func (c *companion) phones() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.live)
}

// srvCfg: one of the player's game files (gameCfgFiles), read only, with an ETag of its size and time.
func (c *companion) srvCfg(w http.ResponseWriter, r *http.Request, kind string) {
	if c.gcfg == nil {
		http.NotFound(w, r)
		return
	}
	p, err := c.gcfg.path(kind)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	st, err := os.Stat(p)
	if err != nil || st.Size() > 4<<20 {
		http.NotFound(w, r)
		return
	}
	etag := fmt.Sprintf(`"%d-%d"`, st.Size(), st.ModTime().UnixMilli())
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	b, err := os.ReadFile(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-cache")
	_, _ = w.Write(b)
}

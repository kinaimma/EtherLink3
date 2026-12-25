package main

// Opening the fleet port on the host's router, so friends can join without anyone
// setting up port forwarding by hand.
//
// Three ways routers let a program ask for this, tried in turn:
//   - UPnP IGD (most home routers): find the router with an SSDP multicast, read its
//     description, and call AddPortMapping on its WANIPConnection / WANPPPConnection
//     service.
//   - PCP (RFC 6887) and NAT-PMP (RFC 6886): one small UDP message to the router on
//     port 5351 (Apple routers, many newer and ISP routers).
//
// The mapping lasts an hour and is renewed while hosting, and is removed when the
// fleet closes (if the app crashes it lapses on its own; routers that only allow
// permanent mappings keep it until the next fleet replaces or removes it).
//
// None of this can help when the ISP shares one internet address between many
// customers (CGNAT, common on Starlink and mobile internet): the router's own
// "internet" address is then not the one the world sees. That's detected and said.
//
// Finally the app tries to reach its own fleet through the public address. A router
// that supports "NAT loopback" answers, which proves the way in works; one that
// doesn't gives no answer either way, and the app says it couldn't check.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"sccompanion/internal/dlog"
)

const (
	pmLease       = 3600 // seconds
	pmDescription = "SC Ether Link fleet"
)

type portMapInfo struct {
	State   string `json:"state"`            // working | open | failed
	Method  string `json:"method,omitempty"` // UPnP | PCP | NAT-PMP
	ExtIP   string `json:"extIP,omitempty"`  // the router's internet address
	ExtPort int    `json:"extPort,omitempty"`
	Public  string `json:"public,omitempty"` // the address the internet sees (ipify)
	CGNAT   bool   `json:"cgnat,omitempty"`
	Reach   string `json:"reach,omitempty"` // "" | checking | yes | unknown
	Error   string `json:"error,omitempty"`
	Tried   string `json:"tried,omitempty"`
}

type portMapper struct {
	mu      sync.Mutex
	inf     portMapInfo
	port    int    // the fleet server's local port
	fp      string // its certificate fingerprint, for the reach test
	quit    chan struct{}
	stopped chan struct{}
	undo    func() // removes the mapping
}

func (f *fleet) startPortMap() {
	f.mu.Lock()
	old := f.pm
	pm := &portMapper{port: f.port, fp: f.fp, quit: make(chan struct{}), stopped: make(chan struct{}), inf: portMapInfo{State: "working"}}
	f.pm = pm
	f.mu.Unlock()
	if old != nil {
		old.stop()
	}
	go pm.run()
}

func (p *portMapper) info() portMapInfo {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.inf
}

func (p *portMapper) set(fn func(*portMapInfo)) {
	p.mu.Lock()
	before := p.inf
	fn(&p.inf)
	after := p.inf
	p.mu.Unlock()
	if before != after {
		dlog.Infof("portmap", "state=%s method=%s router=%s:%d public=%s cgnat=%v reach=%s tried=%q error=%q", after.State, after.Method, after.ExtIP, after.ExtPort, after.Public, after.CGNAT, after.Reach, after.Tried, after.Error)
	}
}

// stop ends renewals and removes the mapping, waiting at most ~3 s.
func (p *portMapper) stop() {
	select {
	case <-p.quit:
		return
	default:
		close(p.quit)
	}
	select {
	case <-p.stopped:
	case <-time.After(3 * time.Second):
	}
}

func (p *portMapper) run() {
	defer close(p.stopped)
	pub := make(chan string, 1)
	go func() { ip, _ := publicIP(); pub <- ip }()

	var tried []string
	var lease time.Duration
	var renew func() (time.Duration, error)
	ok := false
	type way struct {
		name string
		try  func(int) (mapped, error)
	}
	for _, w := range []way{{"UPnP", upnpMap}, {"PCP", pcpMap}, {"NAT-PMP", natpmpMap}} {
		select {
		case <-p.quit:
			return
		default:
		}
		m, err := w.try(p.port)
		if err != nil {
			tried = append(tried, w.name+": "+err.Error())
			continue
		}
		ok, lease, renew, p.undo = true, m.lease, m.renew, m.undo
		p.set(func(i *portMapInfo) {
			i.State, i.Method, i.ExtIP, i.ExtPort, i.Error = "open", w.name, m.extIP, m.extPort, ""
		})
		break
	}
	select {
	case <-p.quit: // closed while we were asking the router
		if ok && p.undo != nil {
			p.undo()
		}
		return
	case public := <-pub:
		p.finish(ok, tried, public)
	}
	if !ok {
		<-p.quit
		return
	}
	for {
		wait := lease / 2
		if lease <= 0 { // permanent mapping: nothing to renew
			wait = 365 * 24 * time.Hour
		}
		select {
		case <-p.quit:
			if p.undo != nil {
				p.undo()
			}
			return
		case <-time.After(wait):
		}
		if l, err := renew(); err == nil {
			lease = l
		} else {
			lease = 2 * time.Minute // try again soon
		}
	}
}

// finish records the outcome, spots CGNAT, and checks the way in from outside.
func (p *portMapper) finish(ok bool, tried []string, public string) {
	p.set(func(i *portMapInfo) {
		i.Public = public
		i.Tried = strings.Join(tried, " · ")
		if !ok {
			i.State = "failed"
			i.Error = "Your router didn't let the app open the port. UPnP (or NAT-PMP) may be turned off in its settings, or it doesn't have it."
		}
		if ok && i.ExtIP != "" && i.ExtPort == 0 {
			i.ExtPort = p.port
		}
		ext := net.ParseIP(i.ExtIP)
		if ok && ext != nil && (ext.IsPrivate() || isCGNAT(ext) || (public != "" && public != i.ExtIP)) {
			i.CGNAT = true
		}
	})

	// can the fleet be reached through the public address? (needs the router's NAT loopback)
	inf := p.info()
	if public == "" || inf.CGNAT {
		return
	}
	port := p.port
	if inf.ExtPort != 0 {
		port = inf.ExtPort
	}
	p.set(func(i *portMapInfo) { i.Reach = "checking" })
	r := "unknown"
	if reachSelf(net.JoinHostPort(public, strconv.Itoa(port)), p.fp) {
		r = "yes"
	}
	p.set(func(i *portMapInfo) { i.Reach = r })
}

func isCGNAT(ip net.IP) bool {
	v4 := ip.To4()
	return v4 != nil && v4[0] == 100 && v4[1]&0xC0 == 64 // 100.64.0.0/10
}

// reachSelf connects to our own fleet through the public address and checks it's really ours.
func reachSelf(addr, fp string) bool {
	d := &net.Dialer{Timeout: 4 * time.Second}
	conn, err := tls.DialWithDialer(d, "tcp", addr, &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12})
	if err != nil {
		return false
	}
	defer conn.Close()
	cs := conn.ConnectionState()
	if len(cs.PeerCertificates) == 0 {
		return false
	}
	sum := sha256.Sum256(cs.PeerCertificates[0].Raw)
	return hex.EncodeToString(sum[:])[:16] == fp
}

type mapped struct {
	extIP   string
	extPort int
	lease   time.Duration // 0: permanent
	renew   func() (time.Duration, error)
	undo    func()
}

// localIPFor: our address on the network that reaches ip (no packet is sent).
func localIPFor(ip net.IP) net.IP {
	c, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: ip, Port: 9})
	if err != nil {
		return nil
	}
	defer c.Close()
	return c.LocalAddr().(*net.UDPAddr).IP.To4()
}

// gatewayCandidates: the default gateway, then x.x.x.1 on each private LAN as a guess.
func gatewayCandidates() []net.IP {
	var out []net.IP
	seen := map[string]bool{}
	add := func(ip net.IP) {
		if ip = ip.To4(); ip != nil && !ip.IsUnspecified() && !seen[ip.String()] {
			seen[ip.String()] = true
			out = append(out, ip)
		}
	}
	if gw, err := defaultGateway(); err == nil {
		add(gw)
	}
	for _, a := range lanAddrs() {
		ip := net.ParseIP(a).To4()
		if ip != nil && ip.IsPrivate() {
			add(net.IPv4(ip[0], ip[1], ip[2], 1))
		}
	}
	if len(out) > 3 {
		out = out[:3]
	}
	return out
}

// ---------------------------------------------------------------- NAT-PMP / PCP

// udpAsk sends req to the router's port 5351 and returns the first answer that passes ok,
// resending after 250, 500 and 1000 ms.
func udpAsk(gw net.IP, req []byte, ok func([]byte) bool) ([]byte, error) {
	c, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: gw, Port: 5351})
	if err != nil {
		return nil, err
	}
	defer c.Close()
	buf := make([]byte, 1100)
	for _, wait := range []time.Duration{250, 500, 1000} {
		if _, err := c.Write(req); err != nil {
			return nil, err
		}
		_ = c.SetReadDeadline(time.Now().Add(wait * time.Millisecond))
		for {
			n, err := c.Read(buf)
			if err != nil {
				if ne, isNE := err.(net.Error); isNE && ne.Timeout() {
					break
				}
				return nil, errors.New("no answer") // e.g. "port unreachable": nothing listens
			}
			if ok(buf[:n]) {
				return append([]byte(nil), buf[:n]...), nil
			}
		}
	}
	return nil, errors.New("no answer")
}

var natpmpErrs = map[uint16]string{1: "unsupported version", 2: "refused (turned off?)", 3: "router has no internet connection", 4: "out of resources", 5: "unsupported"}

func natpmpMap(port int) (mapped, error) {
	var lastErr error = errors.New("no router found")
	for _, gw := range gatewayCandidates() {
		m, err := natpmpMapOn(gw, port)
		if err == nil {
			return m, nil
		}
		lastErr = err
	}
	return mapped{}, lastErr
}

func natpmpMapOn(gw net.IP, port int) (mapped, error) {
	mapReq := func(life uint32) ([]byte, error) {
		req := make([]byte, 12)
		req[1] = 2 // map TCP
		binary.BigEndian.PutUint16(req[4:], uint16(port))
		binary.BigEndian.PutUint16(req[6:], uint16(port))
		binary.BigEndian.PutUint32(req[8:], life)
		resp, err := udpAsk(gw, req, func(b []byte) bool { return len(b) >= 16 && b[0] == 0 && b[1] == 130 })
		if err != nil {
			return nil, err
		}
		if rc := binary.BigEndian.Uint16(resp[2:]); rc != 0 {
			return nil, errors.New(natpmpErrs[rc])
		}
		return resp, nil
	}
	resp, err := mapReq(pmLease)
	if err != nil {
		return mapped{}, err
	}
	m := mapped{extPort: int(binary.BigEndian.Uint16(resp[10:])), lease: time.Duration(binary.BigEndian.Uint32(resp[12:])) * time.Second}
	if r, err := udpAsk(gw, []byte{0, 0}, func(b []byte) bool { return len(b) >= 12 && b[0] == 0 && b[1] == 128 }); err == nil && binary.BigEndian.Uint16(r[2:]) == 0 {
		m.extIP = net.IP(r[8:12]).String()
	}
	m.renew = func() (time.Duration, error) {
		r, err := mapReq(pmLease)
		if err != nil {
			return 0, err
		}
		return time.Duration(binary.BigEndian.Uint32(r[12:])) * time.Second, nil
	}
	m.undo = func() { _, _ = mapReq(0) }
	return m, nil
}

var pcpErrs = map[byte]string{1: "unsupported version", 2: "not authorized (turned off?)", 3: "malformed request", 4: "unsupported", 7: "network failure", 8: "no resources", 9: "unsupported protocol", 11: "port already in use"}

func pcpMap(port int) (mapped, error) {
	var lastErr error = errors.New("no router found")
	for _, gw := range gatewayCandidates() {
		m, err := pcpMapOn(gw, port)
		if err == nil {
			return m, nil
		}
		lastErr = err
	}
	return mapped{}, lastErr
}

func pcpMapOn(gw net.IP, port int) (mapped, error) {
	me := localIPFor(gw)
	if me == nil {
		return mapped{}, errors.New("no route to the router")
	}
	nonce := make([]byte, 12)
	_, _ = rand.Read(nonce)
	ask := func(life uint32) ([]byte, error) {
		req := make([]byte, 60)
		req[0], req[1] = 2, 1 // version 2, MAP
		binary.BigEndian.PutUint32(req[4:], life)
		copy(req[8:24], me.To16())
		copy(req[24:36], nonce)
		req[36] = 6 // TCP
		binary.BigEndian.PutUint16(req[40:], uint16(port))
		binary.BigEndian.PutUint16(req[42:], uint16(port))
		req[54], req[55] = 0xff, 0xff // suggested external address ::ffff:0.0.0.0 (any)
		resp, err := udpAsk(gw, req, func(b []byte) bool {
			return (len(b) >= 60 && b[0] == 2 && b[1] == 0x81 && bytes.Equal(b[24:36], nonce)) || (len(b) >= 2 && b[0] == 0) // a NAT-PMP-only router says "wrong version" in its own format
		})
		if err != nil {
			return nil, err
		}
		if resp[0] != 2 {
			return nil, errors.New("not supported (router speaks NAT-PMP)")
		}
		if rc := resp[3]; rc != 0 {
			if s := pcpErrs[rc]; s != "" {
				return nil, errors.New(s)
			}
			return nil, fmt.Errorf("refused (code %d)", rc)
		}
		return resp, nil
	}
	resp, err := ask(pmLease)
	if err != nil {
		return mapped{}, err
	}
	m := mapped{extPort: int(binary.BigEndian.Uint16(resp[42:])), extIP: net.IP(resp[44:60]).String(), lease: time.Duration(binary.BigEndian.Uint32(resp[4:])) * time.Second}
	m.renew = func() (time.Duration, error) {
		r, err := ask(pmLease)
		if err != nil {
			return 0, err
		}
		return time.Duration(binary.BigEndian.Uint32(r[4:])) * time.Second, nil
	}
	m.undo = func() { _, _ = ask(0) }
	return m, nil
}

// ---------------------------------------------------------------- UPnP IGD

var upnpTargets = []string{
	"urn:schemas-upnp-org:device:InternetGatewayDevice:1",
	"urn:schemas-upnp-org:device:InternetGatewayDevice:2",
	"urn:schemas-upnp-org:service:WANIPConnection:1",
	"urn:schemas-upnp-org:service:WANPPPConnection:1",
}

// ssdpSearch asks every LAN adapter's network for routers and returns their description URLs.
func ssdpSearch(wait time.Duration) []string {
	group := &net.UDPAddr{IP: net.IPv4(239, 255, 255, 250), Port: 1900}
	var (
		mu    sync.Mutex
		found []string
		seen  = map[string]bool{}
		wg    sync.WaitGroup
	)
	locals := append([]string{""}, lanAddrs()...) // "" = the default adapter
	for _, l := range locals {
		laddr := &net.UDPAddr{}
		if l != "" {
			laddr.IP = net.ParseIP(l)
		}
		c, err := net.ListenUDP("udp4", laddr)
		if err != nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer c.Close()
			for round := 0; round < 2; round++ {
				for _, st := range upnpTargets {
					msg := "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: " + st + "\r\n\r\n"
					_, _ = c.WriteToUDP([]byte(msg), group)
				}
			}
			_ = c.SetReadDeadline(time.Now().Add(wait))
			buf := make([]byte, 2048)
			for {
				n, _, err := c.ReadFromUDP(buf)
				if err != nil {
					return
				}
				for _, line := range strings.Split(string(buf[:n]), "\r\n") {
					if k, v, ok := strings.Cut(line, ":"); ok && strings.EqualFold(strings.TrimSpace(k), "location") {
						loc := strings.TrimSpace(v)
						mu.Lock()
						if !seen[loc] && strings.HasPrefix(loc, "http://") {
							seen[loc] = true
							found = append(found, loc)
						}
						mu.Unlock()
					}
				}
			}
		}()
	}
	wg.Wait()
	return found
}

type upnpDev struct {
	Services []struct {
		ServiceType string `xml:"serviceType"`
		ControlURL  string `xml:"controlURL"`
	} `xml:"serviceList>service"`
	Devices []upnpDev `xml:"deviceList>device"`
}

type upnpSvc struct{ ctrl, typ string }

var lanHTTP = &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}

// upnpServices reads a router description and returns its WAN connection services.
func upnpServices(loc string) ([]upnpSvc, error) {
	resp, err := lanHTTP.Get(loc)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var root struct {
		URLBase string  `xml:"URLBase"`
		Device  upnpDev `xml:"device"`
	}
	if err := xml.Unmarshal(b, &root); err != nil {
		return nil, err
	}
	base, err := url.Parse(loc)
	if err != nil {
		return nil, err
	}
	if root.URLBase != "" {
		if u, err := url.Parse(strings.TrimSpace(root.URLBase)); err == nil {
			base = u
		}
	}
	var out []upnpSvc
	var walk func(d upnpDev)
	walk = func(d upnpDev) {
		for _, s := range d.Services {
			t := strings.TrimSpace(s.ServiceType)
			if strings.HasPrefix(t, "urn:schemas-upnp-org:service:WANIPConnection:") || strings.HasPrefix(t, "urn:schemas-upnp-org:service:WANPPPConnection:") {
				if u, err := base.Parse(strings.TrimSpace(s.ControlURL)); err == nil {
					out = append(out, upnpSvc{ctrl: u.String(), typ: t})
				}
			}
		}
		for _, c := range d.Devices {
			walk(c)
		}
	}
	walk(root.Device)
	return out, nil
}

type upnpErr struct {
	code int
	desc string
}

func (e *upnpErr) Error() string { return fmt.Sprintf("%s (%d)", e.desc, e.code) }

// soapCall calls one action on a router service and returns the reply's values by name.
func soapCall(s upnpSvc, action string, args [][2]string) (map[string]string, error) {
	var body strings.Builder
	body.WriteString(`<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>`)
	body.WriteString(`<u:` + action + ` xmlns:u="` + s.typ + `">`)
	for _, a := range args {
		body.WriteString("<" + a[0] + ">" + html.EscapeString(a[1]) + "</" + a[0] + ">")
	}
	body.WriteString(`</u:` + action + `></s:Body></s:Envelope>`)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.ctrl, strings.NewReader(body.String()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", `text/xml; charset="utf-8"`)
	req.Header.Set("SOAPAction", `"`+s.typ+"#"+action+`"`)
	resp, err := lanHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	vals := map[string]string{}
	dec := xml.NewDecoder(bytes.NewReader(b))
	var cur string
	for {
		t, err := dec.Token()
		if err != nil {
			break
		}
		switch x := t.(type) {
		case xml.StartElement:
			cur = x.Name.Local
		case xml.CharData:
			if cur != "" {
				vals[cur] += string(x)
			}
		case xml.EndElement:
			cur = ""
		}
	}
	if resp.StatusCode != http.StatusOK {
		code, _ := strconv.Atoi(strings.TrimSpace(vals["errorCode"]))
		desc := strings.TrimSpace(vals["errorDescription"])
		if desc == "" {
			desc = resp.Status
		}
		return nil, &upnpErr{code, desc}
	}
	return vals, nil
}

func upnpMap(port int) (mapped, error) {
	locs := ssdpSearch(2 * time.Second)
	if len(locs) == 0 {
		return mapped{}, errors.New("no UPnP router answered")
	}
	var lastErr error
	for _, loc := range locs {
		svcs, err := upnpServices(loc)
		if err != nil {
			lastErr = err
			continue
		}
		u, _ := url.Parse(loc)
		host := u.Hostname()
		me := localIPFor(net.ParseIP(host))
		if me == nil {
			continue
		}
		for _, s := range svcs {
			m, err := upnpMapOn(s, me.String(), port)
			if err == nil {
				return m, nil
			}
			lastErr = err
		}
	}
	if lastErr == nil {
		lastErr = errors.New("the router has no internet connection service")
	}
	return mapped{}, lastErr
}

func upnpMapOn(s upnpSvc, me string, port int) (mapped, error) {
	add := func(ext int, lease int) error {
		_, err := soapCall(s, "AddPortMapping", [][2]string{
			{"NewRemoteHost", ""}, {"NewExternalPort", strconv.Itoa(ext)}, {"NewProtocol", "TCP"},
			{"NewInternalPort", strconv.Itoa(port)}, {"NewInternalClient", me}, {"NewEnabled", "1"},
			{"NewPortMappingDescription", pmDescription}, {"NewLeaseDuration", strconv.Itoa(lease)},
		})
		return err
	}
	lease := pmLease
	ext := port
	var err error
	for try := 0; try < 6; try++ {
		err = add(ext, lease)
		var ue *upnpErr
		if err == nil || !errors.As(err, &ue) {
			break
		}
		if ue.code == 725 && lease != 0 { // OnlyPermanentLeasesSupported
			lease = 0
			continue
		}
		if ue.code == 718 || ue.code == 724 { // the port is mapped to another PC: use the next one
			ext++
			continue
		}
		break
	}
	if err != nil {
		return mapped{}, err
	}
	m := mapped{extPort: ext, lease: time.Duration(lease) * time.Second}
	if v, err := soapCall(s, "GetExternalIPAddress", nil); err == nil {
		m.extIP = strings.TrimSpace(v["NewExternalIPAddress"])
	}
	m.renew = func() (time.Duration, error) { return time.Duration(lease) * time.Second, add(ext, lease) }
	m.undo = func() {
		_, _ = soapCall(s, "DeletePortMapping", [][2]string{{"NewRemoteHost", ""}, {"NewExternalPort", strconv.Itoa(ext)}, {"NewProtocol", "TCP"}})
	}
	return m, nil
}

// ---------------------------------------------------------------- IPv6

// lanAddrs6: this PC's global IPv6 addresses (friends with IPv6 may reach them directly,
// if the router lets the port in). Cached like lanAddrs.
func lanAddrs6() []string {
	lanCache6.Lock()
	defer lanCache6.Unlock()
	if time.Since(lanCache6.at) < 30*time.Second && lanCache6.addrs != nil {
		return lanCache6.addrs
	}
	out := []string{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() != nil || !n.IP.IsGlobalUnicast() || n.IP.IsPrivate() {
				continue // IsPrivate: fc00::/7
			}
			if n.IP[0] == 0x20 && n.IP[1] == 0x01 && n.IP[2] == 0 && n.IP[3] == 0 {
				continue // Teredo 2001::/32: unreliable
			}
			out = append(out, n.IP.String())
			if len(out) == 2 {
				break
			}
		}
	}
	lanCache6.addrs, lanCache6.at = out, time.Now()
	return out
}

var lanCache6 struct {
	sync.Mutex
	at    time.Time
	addrs []string
}

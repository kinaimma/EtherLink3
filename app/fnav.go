package main

// FrontierNav in Ether Link: the account file, the page's API (/api/fnav), party pop-ups from Game.log,
// sealed fleet invites (sent from the hosted fleet, joined with the host's certificate pinned) and auto-invites.
// The client itself is internal/fnav; the server is relay/ (PROTOCOL.md).

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"sccompanion/internal/dlog"
	"sccompanion/internal/fnav"
)

// the FrontierNav server's public key, written by relay/setup.ps1 when KinaImma sets up the Worker
//
//go:embed frontiernav-server.txt
var fnavServerPub string

// fnavDomain: the FrontierNav server's domain, set at build time (-X main.fnavDomain=…) so it isn't in the public source
// (12-25): build-3.ps1 reads it from relay/private.toml (not in git), GitHub's release build from the FN_DOMAIN repository
// secret. Empty: this build has no FrontierNav (SCC_FN_URL can still point a test build somewhere).
var fnavDomain = ""

func fnavDefaultURL() string {
	if fnavDomain == "" {
		return ""
	}
	return "wss://" + fnavDomain + "/v1/ws"
}

type fnavFile struct {
	ID     *fnav.Identity `json:"id,omitempty"`
	Off    bool           `json:"off,omitempty"`    // "Connect to FrontierNav when Ether Link starts" turned off
	NoPops bool           `json:"noPops,omitempty"` // "Party pop-ups" turned off
	Log    string         `json:"log,omitempty"`    // debug log level: debug (default) | info | warn | off
}

type fnavApp struct {
	c      *fnav.Client
	path   string
	mu     sync.Mutex
	f      fnavFile
	glog   *gameLog
	fleet  *fleet
	partyN int64
	evN    int64
	seen   map[string]int64 // party pop-ups: handle → last shown (one per 10 minutes)
	url    string           // the FrontierNav WebSocket address (the relay is next to it)
	ghSent string           // (12-21) the game handle FrontierNav last heard (watch)
	asked  map[string]int64 // (12-24) hosts I asked to let me in → when the ask runs out (unix s): their invite joins by itself
}

func newFnavApp(dir string, glog *gameLog, fl *fleet) *fnavApp {
	a := &fnavApp{path: fnavFileFor(dir), glog: glog, fleet: fl, seen: map[string]int64{}, asked: map[string]int64{}} // Portable: Ether Link's account when it has one (migrate.go)
	if b, err := os.ReadFile(a.path); err == nil {
		_ = json.Unmarshal(b, &a.f)
	}
	dlog.Open(filepath.Join(dir, "logs"))
	dlog.SetLevel(dlog.ParseLevel(a.f.Log))
	dlog.Infof("app", "Ether Link %s starting; FrontierNav %s, linked=%v off=%v popups=%v", appVersion, map[bool]string{true: "set up", false: "not set up"}[a.f.ID != nil], a.f.ID != nil && a.f.ID.Linked, a.f.Off, !a.f.NoPops)
	url := fnavDefaultURL()
	if v := os.Getenv("SCC_FN_URL"); v != "" {
		url = v
	}
	if url == "" {
		dlog.Warnf("app", "this build has no FrontierNav server address (relay/private.toml or the FN_DOMAIN secret): FrontierNav is unavailable")
	}
	pubTxt := strings.TrimSpace(fnavServerPub)
	if v := os.Getenv("SCC_FN_PUB"); v != "" {
		pubTxt = v
	}
	pub, _ := base64.StdEncoding.DecodeString(pubTxt)
	a.url = url
	if len(pub) != 32 {
		dlog.Warnf("app", "this build has no FrontierNav server key (frontiernav-server.txt is empty): FrontierNav is unavailable")
	} else {
		dlog.Infof("app", "FrontierNav server %s, key %s", url, dlog.Short(pubTxt))
	}
	a.c = fnav.New(fnav.Options{URL: url, ServerPub: pub, App: appVersion,
		Handle: func() string {
			if h := glog.myHandle(); h != "" {
				return h
			}
			return os.Getenv("SCC_FN_HANDLE") // testing without a Game.log
		}, InGame: gameRunning,
		Load: func() *fnav.Identity {
			a.mu.Lock()
			defer a.mu.Unlock()
			if a.f.ID == nil {
				return nil
			}
			return copyIdentity(a.f.ID)
		},
		Save: func(id *fnav.Identity) error {
			a.mu.Lock()
			a.f.ID = copyIdentity(id)
			a.mu.Unlock()
			return a.save()
		}})
	if fl != nil {
		fl.mu.Lock()
		fl.trust = a // (12-21) verified badges and proofs for the fleet (fleet_trust.go)
		fl.mu.Unlock()
	}
	return a
}

// fleetTrust (fleet_trust.go), through the FrontierNav client
func (a *fnavApp) Prove(hostSum []byte, name string) map[string]any {
	return a.c.FleetProof(hostSum, name)
}
func (a *fnavApp) Check(name string, proof map[string]any, hostSum []byte) bool {
	return a.c.Status() == "linked" && a.c.CheckFleetProof(name, proof, hostSum)
}

// Self: FrontierNav is linked, the account's handle is this name, and FrontierNav says the game is signed in with it
func (a *fnavApp) Self(name string) bool {
	if a.c.Status() != "linked" {
		return false
	}
	m := a.me()
	v, _ := m["v"].(bool)
	return v && strings.EqualFold(str(m["handle"]), name)
}

// copyIdentity: a copy that shares nothing (Pins too), so the client changing its copy can't race save()
// (stress test 12-20)
func copyIdentity(id *fnav.Identity) *fnav.Identity {
	cp := *id
	if id.Pins != nil {
		cp.Pins = make(map[string]string, len(id.Pins))
		for k, v := range id.Pins {
			cp.Pins[k] = v
		}
	}
	return &cp
}

func (a *fnavApp) save() error {
	a.mu.Lock()
	b, err := json.MarshalIndent(a.f, "", "  ")
	a.mu.Unlock()
	if err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, a.path)
}

// start: connect on launch when set up (like telemetry), unless turned off; then watch for party joins and invites
func (a *fnavApp) start(quit chan struct{}) {
	onShared(func() { // (12-24) one FrontierNav connection per PC: the edition started first (owner.go)
		a.mu.Lock()
		linked := a.f.ID != nil && a.f.ID.Linked
		off := a.f.Off
		a.mu.Unlock()
		if linked && !off {
			a.c.Start()
			a.glog.setEnabled("frontiernav", true, nil)
		}
	})
	go a.watch(quit)
}

func (a *fnavApp) watch(quit chan struct{}) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	_, a.partyN = a.glog.partySince(1 << 62) // only joins from now on
	for {
		select {
		case <-quit:
			a.c.Stop()
			return
		case <-t.C:
		}
		a.fleet.setSelfVerified()
		if a.c.Status() != "linked" {
			a.ghSent = ""
			continue
		}
		hn, hc, hs := a.fleet.hostShown() // (12-24) "Hosting fleet" for friends (sent only when it changes)
		a.c.SetHost(hs, hn, hc)
		a.c.SetGeid(a.glog.myGeid()) // (12-24) my player id, so friends can tell who formed a party with them
		// (12-21) the game was signed in with another handle (or back with mine): FrontierNav updates the badge
		if h := a.glog.myHandle(); h != "" && a.ghSent != "" && !strings.EqualFold(h, a.ghSent) {
			dlog.Infof("app", "the game is signed in as %s now (was %s): telling FrontierNav", h, a.ghSent)
			go a.c.SetGameHandle(h)
			a.ghSent = h
		} else if a.ghSent == "" {
			a.ghSent = h // sent with the sign-in
		}
		joins, n := a.glog.partySince(a.partyN)
		if n < a.partyN { // the log restarted
			joins, n = a.glog.partySince(0)
		}
		for _, p := range joins {
			age := time.Duration(time.Now().UnixMilli()-p.At) * time.Millisecond
			if p.Kind != "" && age < 3*time.Second {
				break // (12-24) a party made by an invite: wait for its members' player ids (they follow within a second)
			}
			a.partyN = p.N
			switch {
			case age >= 3*time.Minute:
				dlog.Debugf("party", "Game.log: party %s%s %v ago: too old to act on", p.Kind, p.Handle, age.Round(time.Second))
			case p.Kind != "":
				a.onPartyFormed(p)
			default:
				dlog.Infof("party", "Game.log: %s joined your party (%v ago)", p.Handle, age.Round(time.Second))
				a.onPartyJoin(p.Handle)
			}
		}
		if len(joins) == 0 || a.partyN == joins[len(joins)-1].N {
			a.partyN = n
		}
		for _, e := range a.c.Events(a.evN) {
			a.evN = e.N
			dlog.Debugf("app", "event #%d %s %s", e.N, e.T, str(e.Data["h"])+str(e.Data["from"]))
			if e.T == "inv" {
				a.onInvite(e)
			}
			if e.T == "jdec" { // (12-24) the host turned my ask down
				a.mu.Lock()
				delete(a.asked, strings.ToLower(str(e.Data["h"])))
				a.mu.Unlock()
			}
			if ok, _ := e.Data["ok"].(bool); e.T == "invr" && !ok { // (12-21) declined: their join isn't approved by the invite
				a.fleet.forgetInvited(str(e.Data["from"]))
			}
		}
	}
}

func (a *fnavApp) me() map[string]any { m, _ := a.c.State()["me"].(map[string]any); return m }

func (a *fnavApp) friend(h string) map[string]any {
	if fs, ok := a.me()["friends"].([]any); ok {
		for _, f := range fs {
			if fm, ok := f.(map[string]any); ok && strings.EqualFold(str(fm["h"]), h) {
				return fm
			}
		}
	}
	return nil
}

// onPartyJoin: someone joined your in-game party. Friends with Auto-invite are invited (C); otherwise a pop-up:
// A friend, B friend but no fleet hosted, D on FrontierNav but not a friend. Strangers not on FrontierNav: nothing.
func (a *fnavApp) onPartyJoin(h string) {
	if strings.EqualFold(h, a.glog.myHandle()) {
		dlog.Debugf("party", "%s is me: nothing to do", h)
		return
	}
	now := time.Now().Unix()
	a.mu.Lock()
	if now-a.seen[strings.ToLower(h)] < 600 {
		a.mu.Unlock()
		dlog.Debugf("party", "%s: already handled in the last 10 minutes", h)
		return
	}
	a.seen[strings.ToLower(h)] = now
	pops := !a.f.NoPops
	a.mu.Unlock()
	r, err := a.c.Call(map[string]any{"t": "who", "h": []string{h}})
	if err != nil {
		dlog.Warnf("party", "%s: FrontierNav lookup failed: %v", h, err)
		return
	}
	list, _ := r["list"].([]any)
	if len(list) == 0 {
		dlog.Infof("party", "%s: not found on FrontierNav (or hidden from you): nothing to do", h)
		return
	}
	w, _ := list[0].(map[string]any)
	if on, _ := w["on"].(bool); !on {
		dlog.Infof("party", "%s: not on FrontierNav: nothing to do", h)
		return
	}
	f := a.friend(h)
	_, _, hosting := a.fleet.inviteInfo()
	if f != nil {
		if auto, _ := f["auto"].(bool); auto && hosting {
			if err := a.invite(h, true); err == nil {
				dlog.Infof("party", "%s: friend with Auto-invite, you're hosting: invited automatically (C)", h)
				a.c.Push("party", map[string]any{"kind": "C", "h": h})
			} else {
				dlog.Warnf("party", "%s: automatic invite failed: %v", h, err)
			}
			return
		}
	}
	if !pops {
		dlog.Infof("party", "%s: party pop-ups are off: nothing shown (friend=%v hosting=%v)", h, f != nil, hosting)
		return
	}
	kind := "D"
	if f != nil {
		kind = map[bool]string{true: "A", false: "B"}[hosting]
	}
	dlog.Infof("party", "%s: pop-up %s (friend=%v hosting=%v)", h, kind, f != nil, hosting)
	a.c.Push("party", map[string]any{"kind": kind, "h": h})
}

// friendByGeid (12-24): the friend whose Ether Link reported this player id
func (a *fnavApp) friendByGeid(g string) map[string]any {
	if fs, ok := a.me()["friends"].([]any); ok {
		for _, f := range fs {
			if fm, ok := f.(map[string]any); ok && g != "" && str(fm["g"]) == g {
				return fm
			}
		}
	}
	return nil
}

// onPartyFormed (12-24): a party made by an invite logs no names ("You have created party" / "You have joined
// party"), only the members' player ids. Friends share theirs through FrontierNav: the inviter gets the usual
// party pop-up for each friend in it; the player who accepted, a Request to join when that friend is hosting.
func (a *fnavApp) onPartyFormed(p partyJoin) {
	me := a.glog.myGeid()
	found := 0
	for _, g := range p.Geids {
		if g == me {
			continue
		}
		f := a.friendByGeid(g)
		if f == nil {
			continue
		}
		found++
		h := str(f["h"])
		if p.Kind == "created" {
			dlog.Infof("party", "Game.log: you made a party with %s (player id %s)", h, g)
			a.onPartyJoin(h)
			continue
		}
		host, _ := f["host"].(map[string]any)
		a.mu.Lock()
		pops := !a.f.NoPops
		a.mu.Unlock()
		dlog.Infof("party", "Game.log: you joined %s's party (hosting=%v pop-ups=%v)", h, host != nil, pops)
		if host != nil && pops {
			if mode, _ := a.fleet.fleetMode(); mode == "" {
				a.c.Push("party", map[string]any{"kind": "J", "h": h, "fleet": host["f"]})
			}
		}
	}
	if found == 0 {
		dlog.Infof("party", "Game.log: party %s with %d player id(s), none a FrontierNav friend online", p.Kind, len(p.Geids))
	}
}

// invite: seal the fleet's address, port, join code and certificate to the player's box key and send it
func (a *fnavApp) invite(h string, auto bool) error {
	payload, name, ok := a.fleet.inviteInfo()
	if !ok {
		dlog.Infof("invite", "to %s: not hosting a fleet", h)
		return errString("NOT_HOSTING")
	}
	box, bsig, pub := "", "", ""
	if f := a.friend(h); f != nil {
		box, bsig, pub = str(f["box"]), str(f["bsig"]), str(f["pub"])
	}
	if box == "" { // not a friend (pop-up D): ask FrontierNav for their box key
		r, err := a.c.Call(map[string]any{"t": "who", "h": []string{h}})
		if err != nil {
			return err
		}
		if list, _ := r["list"].([]any); len(list) > 0 {
			w, _ := list[0].(map[string]any)
			box, bsig, pub = str(w["box"]), str(w["bsig"]), str(w["pub"])
		}
	}
	// the relay: opened for this fleet by its first invite, used only by members who can't reach it directly
	// (12-21) the player gets the relay ticket from FrontierNav when they accept this invite in time, for this fleet
	// only: the invite says the relay is there, and carries the fleet's relay id for FrontierNav
	fid := ""
	if a.fleet.relayOn(func() net.Listener { return fnav.ListenRelay(a.url, a.hostTicket) }) {
		fid = a.fleet.relayFid()
		payload["relayed"] = true
	}
	dlog.Infof("invite", "to %s: address %q port %v, relay=%v, certificate %s, auto=%v", h, payload["addr"], payload["port"], fid != "", dlog.Short(str(payload["fp"])), auto)
	if str(payload["addr"]) == "" && fid == "" {
		dlog.Warnf("invite", "to %s: no internet address and no relay: not sent", h)
		return errString("NO_ADDRESS")
	}
	a.fleet.noteInvited(h) // their join counts as approved, once their FrontierNav proof checks out (fleet_trust.go)
	err := a.c.InviteFleet(h, name, payload, auto, box, bsig, pub, fid)
	if err != nil {
		dlog.Warnf("invite", "to %s failed: %v", h, err)
	}
	return err
}

// hostTicket: the host's ticket for the relay, fresh for each connection to it
func (a *fnavApp) hostTicket(ctx context.Context) (string, error) {
	r, err := a.c.Call(map[string]any{"t": "relay", "fid": a.fleet.relayFid()})
	if err != nil {
		return "", err
	}
	if t := str(r["ticket"]); t != "" {
		return t, nil
	}
	return "", errString("NO_TICKET")
}

// onInvite: an automatic invite from a friend (or a non-friend, if allowed) joins at once when not already in a fleet
func (a *fnavApp) onInvite(e fnav.Event) {
	from := str(e.Data["from"])
	if auto, _ := e.Data["auto"].(bool); !auto {
		dlog.Infof("invite", "from %s (fleet %q): shown as a pop-up", from, str(e.Data["fleet"]))
		return
	}
	if mode, _ := a.fleet.fleetMode(); mode != "" {
		dlog.Infof("invite", "automatic invite from %s: already in a fleet (%s), not joining", from, mode)
		if a.askedFor(from, false) { // (12-24) I asked them: show it, so I can leave and join
			d := make(map[string]any, len(e.Data))
			for k, v := range e.Data {
				d[k] = v
			}
			d["auto"] = false
			a.c.Push("inv", d)
		}
		return
	}
	asked := a.askedFor(from, false) // (12-24) the answer to my own ask: the page says "let you in"
	fleetName, err := a.acceptAuto(e.Data)
	switch {
	case err == nil:
		dlog.Infof("invite", "automatic invite from %s: joining", from)
		a.c.Push("joining", map[string]any{"from": e.Data["from"], "fleet": fleetName, "asked": asked})
	case err == errNotAuto:
		// not mine to join by itself: shown as an ordinary invite (the page doesn't show automatic ones)
		d := make(map[string]any, len(e.Data))
		for k, v := range e.Data {
			d[k] = v
		}
		d["auto"] = false
		a.c.Push("inv", d)
	default:
		dlog.Warnf("invite", "automatic invite from %s: couldn't join: %v", from, err)
	}
}

var errNotAuto = errString("NOT_AUTO")

// askedFor (12-24): did I ask `h` to let me in, and is that ask still good? done: forget it (answered)
func (a *fnavApp) askedFor(h string, done bool) bool {
	k := strings.ToLower(h)
	a.mu.Lock()
	defer a.mu.Unlock()
	ok := a.asked[k] > time.Now().Unix()
	if done || !ok {
		delete(a.asked, k)
	}
	return ok
}

// askToJoin (12-24): ask a friend who is hosting to let me in. Their invite, if it comes within 2 minutes, joins
// by itself (acceptAuto).
func (a *fnavApp) askToJoin(h string) error {
	if f := a.friend(h); f == nil {
		return errString("NOT_FOUND")
	}
	if _, err := a.c.Call(map[string]any{"t": "jreq", "h": h}); err != nil {
		return err
	}
	a.mu.Lock()
	a.asked[strings.ToLower(h)] = time.Now().Unix() + 125
	a.mu.Unlock()
	dlog.Infof("invite", "asked %s to let me into their fleet", h)
	return nil
}

// acceptAuto: join by itself only when the invite itself (signed by the sender) says automatic, and this player
// asked for it: Auto-invite on for that friend, or "Allow automatic invites from non-friends" for anyone else.
// The server's auto flag alone isn't enough (stress test 12-20).
func (a *fnavApp) acceptAuto(d map[string]any) (string, error) {
	from := str(d["from"])
	optIn := a.askedFor(from, false) // (12-24) the answer to my own ask to join
	if optIn {
		dlog.Infof("invite", "invite from %s answers my ask to join: joining by itself", from)
	} else if f := a.friend(from); f != nil {
		optIn, _ = f["auto"].(bool)
	} else if set, ok := a.me()["settings"].(map[string]any); ok {
		optIn, _ = set["autoNonFriends"].(bool)
	}
	if !optIn {
		dlog.Infof("invite", "automatic invite from %s: Auto-invite isn't on for them here: shown as a pop-up", from)
		return "", errNotAuto
	}
	fleetName := str(d["fleet"])
	defer func() { a.askedFor(from, true) }()
	err := a.acceptAs(d, func(p map[string]any) error {
		if auto, _ := p["auto"].(bool); !auto {
			dlog.Infof("invite", "automatic invite from %s: not marked automatic inside the signed invite (older Ether Link?): shown as a pop-up", from)
			return errNotAuto
		}
		if n, ok := p["fleet"].(string); ok {
			fleetName = n
		}
		return nil
	})
	return fleetName, err
}

// accept: open the sealed invite, join with the host's certificate pinned, and tell the host
func (a *fnavApp) accept(d map[string]any) error { return a.acceptAs(d, nil) }

func (a *fnavApp) acceptAs(d map[string]any, check func(p map[string]any) error) error {
	// expiry: FrontierNav checks it with its own clock when the invite is answered; this PC's clock isn't used here,
	// since a PC whose clock is hours off would refuse every invite (regression check 12-20)
	p, err := a.c.OpenInvite(str(d["from"]), str(d["fpub"]), str(d["box"]))
	if err != nil {
		return err
	}
	if check != nil {
		if err := check(p); err != nil {
			return err
		}
	}
	pin, err := hex.DecodeString(str(p["fp"]))
	if err != nil || len(pin) != 32 {
		return errString("BAD_INVITE")
	}
	port, _ := p["port"].(float64)
	addr := str(p["addr"])
	if addr != "" && port > 0 && !strings.Contains(addr, ":") {
		addr = addr + ":" + strconv.Itoa(int(port))
	}
	dlog.Infof("invite", "accepting %s's invite: address %q, relay=%v, certificate %s", str(d["from"]), addr, str(p["relay"]) != "", dlog.Short(str(p["fp"])))
	// (12-21) accepting tells the host, and when the invite offers the relay it returns this player's ticket for
	// that fleet (late or declined: none, and the join goes direct only)
	t := ""
	if r, err := a.c.Call(map[string]any{"t": "invr", "id": d["id"], "ok": true}); err != nil {
		dlog.Warnf("invite", "accepting %s's invite: %v (joining directly)", str(d["from"]), err)
	} else {
		t = str(r["ticket"])
	}
	var relay func(context.Context) (net.Conn, error)
	if relayed, _ := p["relayed"].(bool); relayed && t != "" { // the relay is always this build's own FrontierNav server, never an address from the invite
		url := a.url
		relay = func(ctx context.Context) (net.Conn, error) { return fnav.DialRelay(ctx, url, t) }
	}
	name := a.glog.myHandle()
	if m := a.me(); m != nil && name == "" {
		name = str(m["handle"])
	}
	return a.fleet.joinVia(addr, str(p["code"]), name, pin, relay)
}

type errString string

func (e errString) Error() string { return string(e) }

func str(v any) string { s, _ := v.(string); return s }

// the page's API
var fnavCalls = map[string]bool{"search": true, "freq": true, "facc": true, "fdec": true, "fcancel": true, "fremove": true,
	"block": true, "unblock": true, "auto": true, "set": true, "leave": true, "delete": true}

func (a *fnavApp) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		var after int64
		if v := r.URL.Query().Get("after"); v != "" {
			_ = json.Unmarshal([]byte(v), &after)
		}
		st := a.c.State()
		a.mu.Lock()
		st["off"], st["popups"] = a.f.Off, !a.f.NoPops
		a.mu.Unlock()
		st["log"] = strings.ToLower(dlog.GetLevel().String())
		st["handle"] = a.glog.myHandle()
		if st["handle"] == "" {
			st["handle"] = os.Getenv("SCC_FN_HANDLE")
		}
		_, fname, hosting := a.fleet.inviteInfo()
		st["hosting"], st["fleetName"] = hosting, fname
		st["events"] = a.c.Events(after)
		if fs, ok := a.me()["friends"].([]any); ok {
			st["keyChanged"] = a.c.KeyChanged(fs)
		}
		st["url"] = strings.TrimSuffix(strings.TrimPrefix(a.url, "wss://"), "/v1/ws")
		if !sharedOwned() {
			st["byOther"] = otherEdition() // the other edition is connected to FrontierNav (owner.go)
		}
		writeJSONTo(w, http.StatusOK, st)
		return
	}
	var req struct {
		Op     string         `json:"op"`
		Key    string         `json:"key"`
		Code   string         `json:"code"`
		H      string         `json:"h"`
		Auto   bool           `json:"auto"`
		On     bool           `json:"on"`
		Msg    map[string]any `json:"msg"`
		Invite map[string]any `json:"invite"`
		Level  string         `json:"level"`
		After  int64          `json:"after"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeJSONTo(w, http.StatusBadRequest, map[string]any{"error": "BAD_REQUEST"})
		return
	}
	what := req.Op
	if req.Op == "call" {
		what += " " + str(req.Msg["t"])
	}
	if req.H != "" {
		what += " " + req.H
	}
	quiet := req.Op == "logTail"
	fail := func(err error) {
		dlog.Infof("page", "%s → %v", what, err)
		writeJSONTo(w, http.StatusOK, map[string]any{"error": err.Error()})
	}
	ok := func(extra map[string]any) {
		if !quiet {
			dlog.Debugf("page", "%s → ok", what)
		}
		out := map[string]any{"ok": true}
		for k, v := range extra {
			out[k] = v
		}
		writeJSONTo(w, http.StatusOK, out)
	}
	if !sharedOwned() && !strings.HasPrefix(req.Op, "log") { // the other edition holds the connection (its debug log stays readable)
		fail(errString("FrontierNav is running in " + otherEdition() + ". Use it there, or close it first."))
		return
	}
	switch req.Op {
	case "link", "restore":
		var err error
		if req.Op == "link" {
			h := a.glog.myHandle()
			if h == "" {
				h = os.Getenv("SCC_FN_HANDLE")
			}
			err = a.c.Link(req.Key, h)
		} else {
			err = a.c.Restore(req.Code)
		}
		if err != nil {
			fail(err)
			return
		}
		a.mu.Lock()
		a.f.Off = false
		a.mu.Unlock()
		_ = a.save()
		a.glog.setEnabled("frontiernav", true, nil)
		ok(nil)
	case "connect":
		a.mu.Lock()
		a.f.Off = false
		a.mu.Unlock()
		_ = a.save()
		a.c.Start()
		a.c.Retry()
		a.glog.setEnabled("frontiernav", true, nil)
		ok(nil)
	case "disconnect":
		a.c.Stop()
		a.glog.setEnabled("frontiernav", false, nil)
		ok(nil)
	case "autoconnect", "popups":
		a.mu.Lock()
		if req.Op == "autoconnect" {
			a.f.Off = !req.On
		} else {
			a.f.NoPops = !req.On
		}
		a.mu.Unlock()
		_ = a.save()
		ok(nil)
	case "call":
		t := str(req.Msg["t"])
		if !fnavCalls[t] {
			fail(errString("NOT_ALLOWED"))
			return
		}
		res, err := a.c.Call(req.Msg)
		if err != nil {
			fail(err)
			return
		}
		ok(map[string]any{"res": res})
	case "invite":
		if err := a.invite(req.H, false); err != nil {
			fail(err)
			return
		}
		ok(nil)
	case "askjoin": // (12-24) Request to join a friend's fleet
		if err := a.askToJoin(req.H); err != nil {
			fail(err)
			return
		}
		ok(nil)
	case "letin": // (12-24) Let them in: a friend asked to join my fleet. The invite is marked automatic, and their
		// app joins by itself only because it matches the ask it sent
		if err := a.invite(req.H, true); err != nil {
			fail(err)
			return
		}
		ok(nil)
	case "jdec":
		if _, err := a.c.Call(map[string]any{"t": "jdec", "h": req.H}); err != nil {
			fail(err)
			return
		}
		ok(nil)
	case "accept":
		if err := a.accept(req.Invite); err != nil {
			fail(err)
			return
		}
		ok(nil)
	case "logLevel": // the debug log: debug | info | warn | off
		l := dlog.ParseLevel(req.Level)
		a.mu.Lock()
		a.f.Log = strings.ToLower(l.String())
		a.mu.Unlock()
		_ = a.save()
		dlog.SetLevel(l)
		ok(nil)
	case "logTail":
		lines, since := dlog.Tail(req.After, 1000)
		ok(map[string]any{"lines": lines, "since": since, "dir": dlog.Dir()})
	case "logFolder":
		if d := dlog.Dir(); d != "" {
			openFolder(d)
		}
		ok(nil)
	case "decline":
		_, _ = a.c.Call(map[string]any{"t": "invr", "id": req.Invite["id"], "ok": false})
		ok(nil)
	case "backup":
		a.mu.Lock()
		code := ""
		if a.f.ID != nil {
			code = a.f.ID.Backup
		}
		a.mu.Unlock()
		ok(map[string]any{"code": code})
	case "backupSaved":
		a.mu.Lock()
		if a.f.ID != nil {
			a.f.ID.BackupSaved = true
		}
		a.mu.Unlock()
		_ = a.save()
		ok(nil)
	case "forget":
		a.c.Forget(req.H)
		ok(nil)
	case "trust": // a friend's account key changed and the player confirmed it: the key comes from FrontierNav's friend list, never the page
		f := a.friend(req.H)
		if f == nil || str(f["pub"]) == "" {
			fail(errString("NOT_FRIEND"))
			return
		}
		a.c.Trust(req.H, str(f["pub"]))
		ok(nil)
	default:
		fail(errString("UNKNOWN"))
	}
}

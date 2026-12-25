package main

// Fleet trust (KinaImma 12-21): who a member really is, and who gets in.
//
// Names: every player's name is their game handle (gameLog.myHandle); the page can't choose one. A modified copy of
// Ether Link could still send any name, so the name alone proves nothing. That's what the verified badge is for.
//
// Verified (✓): the player proves to the host that they hold the FrontierNav account registered with that handle,
// and FrontierNav says the game is signed in with that handle right now. The proof is a signature with the
// FrontierNav account key over the host's certificate and the name, so it only works for this host and this name.
// The host checks it against the account key FrontierNav gives for that handle (who). Signed into someone else's
// RSI account, the name is theirs and the badge goes; signed back in, it comes back. Members see the host's word for
// each other's badges (the host already decides who is in its fleet).
//
// Approval: with "Allow players to join the fleet freely?" off, a join by code waits until the host lets it in
// (Approve / Deny). A player the host invited through FrontierNav in the last 10 minutes, whose proof checks out,
// gets in by themselves: the invite was the host's yes.

import (
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"sccompanion/internal/dlog"
)

// fleetTrust: FrontierNav's part (fnav.go), nil without it
type fleetTrust interface {
	// Prove: the proof to send a host with that certificate for this name (nil when FrontierNav isn't linked)
	Prove(hostSum []byte, name string) map[string]any
	// Check: does the proof show the player holds the FrontierNav account with this handle, signed into the game with it
	Check(name string, proof map[string]any, hostSum []byte) bool
	// Self: am I verified under this name
	Self(name string) bool
}

const (
	fleetWaitMax     = 8                // join requests waiting at once
	fleetWaitPerAddr = 2                // from one address
	fleetWaitFor     = 3 * time.Minute  // a request the host doesn't answer is dropped
	fleetInvitedFor  = 10 * time.Minute // a FrontierNav invite counts as the host's yes this long
)

var revokeAfter = 3 * time.Second // tests: shorter

// fleetPending: a join waiting for the host
type fleetPending struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Ver     bool   `json:"ver,omitempty"`
	At      int64  `json:"at"`
	Via     string `json:"via"` // "code" | "relay"
	ip      string
	status  json.RawMessage
	proof   map[string]any
	answer  string // "" | yes | no
	checked bool   // the proof was checked (Ver is the answer)
	member  string // the member id once let in
	token   string
	until   time.Time
}

// pendingListLocked: what the host's page shows
func (f *fleet) pendingListLocked() []*fleetPending {
	var out []*fleetPending
	for _, p := range f.pending {
		if p.answer == "" {
			c := *p
			out = append(out, &c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At < out[j].At })
	return out
}

// answerJoin: the host's Approve / Deny
func (f *fleet) answerJoin(id string, yes bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	p := f.pending[id]
	if f.mode != "host" || p == nil || p.answer != "" {
		return errString("That request is gone (they gave up, or it timed out).")
	}
	if !yes {
		p.answer = "no"
		f.event("info", "You didn't let "+p.Name+" in")
		f.revokeRelayLocked(p.ip)
		return nil
	}
	if len(f.members) >= fleetMaxMembers {
		return errString("The fleet is full.")
	}
	f.admitLocked(p)
	return nil
}

// admitLocked: a waiting player becomes a member (they pick up their token on their next try)
func (f *fleet) admitLocked(p *fleetPending) {
	m := f.newMemberLocked(p.Name, p.status, p.ip)
	m.proof = p.proof
	p.answer, p.member, p.token = "yes", m.ID, m.token
	if p.checked {
		m.Ver = p.Ver
	} else {
		f.verifyLaterLocked(m.ID, m.Name, p.proof)
	}
}

// newMemberLocked: a member in the fleet, its name made unique
func (f *fleet) newMemberLocked(name string, status json.RawMessage, ip string) *fleetMember {
	taken := map[string]bool{}
	for _, m := range f.members {
		taken[strings.ToLower(m.Name)] = true
	}
	base := name
	for i := 2; taken[strings.ToLower(name)]; i++ {
		name = base + " " + strconv.Itoa(i)
	}
	m := &fleetMember{ID: randHex(6), Name: name, Status: sanitizeStatus(status), Seen: nowMs(), Joined: nowMs(), token: randHex(16), ip: ip}
	f.members[m.ID] = m
	f.touchLocked(m.ID)
	dlog.Infof("fleet", "host: %s joined as member %s from %s", name, m.ID, ip)
	f.event("join", name+" joined")
	return m
}

// verifyLaterLocked: check a member's proof with FrontierNav (a network call, so in the background), then mark them
func (f *fleet) verifyLaterLocked(id, name string, proof map[string]any) {
	t, sum := f.trust, append([]byte(nil), f.certSum...)
	if t == nil || proof == nil {
		return
	}
	go func() {
		ok := t.Check(name, proof, sum)
		f.mu.Lock()
		defer f.mu.Unlock()
		if m := f.members[id]; m != nil && m.Name == name && m.Ver != ok {
			m.Ver = ok
			f.touchLocked(id)
			dlog.Infof("fleet", "host: %s verified=%v", name, ok)
		}
	}()
}

// checkWaiting: a waiting join with a proof, from a player the host invited: let in once the proof checks out
func (f *fleet) checkWaiting(pid string) {
	f.mu.Lock()
	p, t, sum := f.pending[pid], f.trust, append([]byte(nil), f.certSum...)
	invited := p != nil && time.Since(f.invited[strings.ToLower(p.Name)]) < fleetInvitedFor
	f.mu.Unlock()
	if p == nil || t == nil || p.proof == nil {
		return
	}
	ok := t.Check(p.Name, p.proof, sum)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.pending[pid] != p || p.answer != "" {
		return
	}
	p.Ver, p.checked = ok, true
	if ok && invited && len(f.members) < fleetMaxMembers {
		dlog.Infof("fleet", "host: %s was invited through FrontierNav and is verified: let in", p.Name)
		f.admitLocked(p)
	}
}

// noteInvited: the host invited this handle through FrontierNav (fnav.go)
func (f *fleet) noteInvited(handle string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.invited == nil {
		f.invited = map[string]time.Time{}
	}
	for h, at := range f.invited {
		if time.Since(at) > fleetInvitedFor {
			delete(f.invited, h)
		}
	}
	f.invited[strings.ToLower(handle)] = time.Now()
}

// waitingJoinLocked: the second half of srvJoin, for a fleet that asks the host (open == false). The member asks
// again every 2 s with the id it got ("wait"), and gets its token once let in.
func (f *fleet) waitingJoinLocked(w http.ResponseWriter, wait, name, ip string, status json.RawMessage, proof map[string]any) {
	now := time.Now()
	for id, p := range f.pending {
		if now.After(p.until) {
			delete(f.pending, id)
		}
	}
	if wait != "" {
		p := f.pending[wait]
		if p == nil || p.ip != ip {
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "The host didn't answer in time. Ask again."})
			return
		}
		switch p.answer {
		case "yes":
			delete(f.pending, wait)
			if m := f.members[p.member]; m != nil {
				writeJSONTo(w, http.StatusOK, map[string]any{"id": m.ID, "token": p.token, "fleet": f.viewLocked(m.ID)})
				return
			}
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "You were let in, then removed."})
		case "no":
			delete(f.pending, wait)
			writeJSONTo(w, http.StatusForbidden, map[string]string{"error": "The host didn't let you in."})
		default:
			p.until = now.Add(fleetWaitFor)
			writeJSONTo(w, http.StatusAccepted, map[string]any{"wait": p.ID, "msg": "Waiting for the host to let you in"})
		}
		return
	}
	n, mine := 0, 0
	for _, p := range f.pending {
		if p.answer == "" {
			n++
			if p.ip == ip {
				mine++
			}
		}
	}
	if n >= fleetWaitMax || mine >= fleetWaitPerAddr {
		writeJSONTo(w, http.StatusTooManyRequests, map[string]string{"error": "Too many players are waiting to join. Try again in a minute."})
		return
	}
	p := &fleetPending{ID: randHex(8), Name: name, At: nowMs(), Via: map[bool]string{true: "relay", false: "code"}[strings.HasPrefix(ip, "frontiernav-")],
		ip: ip, status: sanitizeStatus(status), proof: proof, until: now.Add(fleetWaitFor)}
	if f.pending == nil {
		f.pending = map[string]*fleetPending{}
	}
	f.pending[p.ID] = p
	dlog.Infof("fleet", "host: %s asks to join from %s (proof=%v)", name, ip, proof != nil)
	f.event("info", name+" asks to join")
	go f.checkWaiting(p.ID)
	writeJSONTo(w, http.StatusAccepted, map[string]any{"wait": p.ID, "msg": "Waiting for the host to let you in"})
}

// joinedName: the name I joined with (what the host has for me)
func (f *fleet) joinedName() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.view != nil {
		for _, m := range f.view.Members {
			if m.ID == f.view.You {
				return m.Name
			}
		}
	}
	return f.meName
}

// nameMsg (member): when my game handle changed since *sent, the message telling the host, with a new proof
func (f *fleet) nameMsg(sent *string) *liveMsg {
	h := f.myName("") // the game handle now (the page may not have said anything)
	f.mu.Lock()
	if h != "" && f.nameFn != nil {
		f.meName = cleanName(h)
	}
	name, t := f.meName, f.trust
	var sum []byte
	if f.pin != nil {
		f.pin.mu.Lock()
		sum = append(sum, f.pin.sum...)
		f.pin.mu.Unlock()
	}
	f.mu.Unlock()
	// the host may have added " 2" to my name: compare without it
	if name == "" || strings.EqualFold(name, *sent) || strings.HasPrefix(strings.ToLower(*sent), strings.ToLower(name)+" ") {
		return nil
	}
	*sent = name
	m := &liveMsg{T: "name", Name: name}
	if t != nil && len(sum) > 0 {
		m.FN = t.Prove(sum, name)
	}
	dlog.Infof("fleet", "member: my game handle is now %s: telling the host", name)
	return m
}

// renameLocked (host): a member's game handle changed: new name (made unique), badge checked again
func (f *fleet) renameLocked(m *fleetMember, name string, proof map[string]any) {
	name = cleanName(name)
	if name == "" || strings.EqualFold(name, m.Name) {
		return
	}
	if len(proof) > 8 {
		proof = nil
	}
	old := m.Name
	taken := map[string]bool{}
	for _, x := range f.members {
		if x != m {
			taken[strings.ToLower(x.Name)] = true
		}
	}
	base := name
	for i := 2; taken[strings.ToLower(name)]; i++ {
		name = base + " " + strconv.Itoa(i)
	}
	m.Name, m.Ver, m.proof = name, false, proof
	f.touchLocked(m.ID)
	f.event("info", old+" is now "+name)
	f.verifyLaterLocked(m.ID, name, proof)
}

// revokeRelayLocked: a player who came through the FrontierNav relay ("frontiernav-<account>") was removed or turned
// away: the relay ends their streams and refuses their ticket for this fleet (relay.ts REVOKE)
func (f *fleet) revokeRelayLocked(ip string) {
	a, err := strconv.ParseInt(strings.TrimPrefix(ip, "frontiernav-"), 10, 64)
	if !strings.HasPrefix(ip, "frontiernav-") || err != nil || a <= 0 {
		return
	}
	if r, ok := f.rl.(interface{ Revoke(int64) }); ok {
		d := revokeAfter
		go func() { // after the goodbye has gone through the relay, so they hear they were removed
			time.Sleep(d)
			r.Revoke(a)
		}()
	}
}

// setSelfVerified: FrontierNav's word on my own badge changed (fnav.go checks every second)
func (f *fleet) setSelfVerified() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" || f.trust == nil {
		return
	}
	if m := f.members[f.selfID]; m != nil {
		if v := f.trust.Self(m.Name); v != m.Ver {
			m.Ver = v
			f.touchLocked(m.ID)
		}
	}
}

// relayFid: this fleet's id on the relay ("" when not hosting)
func (f *fleet) relayFid() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.mode != "host" {
		return ""
	}
	return f.fid
}

// forgetInvited: they declined the invite, so it no longer counts as the host's yes
func (f *fleet) forgetInvited(handle string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.invited, strings.ToLower(handle))
}

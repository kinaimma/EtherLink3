package main

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// gameLog follows Star Citizen's Game.log (read-only, the file the game
// already writes) and works out where the player is: star system, planet or
// moon, station or city, armistice zone, quantum travel and jump tunnels.
// It drives the radio's "Immersive" signal mode.

type glEvent struct {
	At   int64  `json:"at"`
	Text string `json:"text"`
}

type glState struct {
	System       string `json:"system"`       // Stanton | Pyro | Nyx | ""
	Jurisdiction string `json:"jurisdiction"` // e.g. "Hurston Dynamics"
	Body         string `json:"body"`         // Hurston, Aberdeen, Levski, Pyro V …
	BodyType     string `json:"bodyType"`     // planet | moon | city | station | outpost | jumppoint | space | ""
	Area         string `json:"area"`         // planetspace | deepspace | ""
	Location     string `json:"location"`     // raw last Location[...] name
	Armistice    bool   `json:"armistice"`
	Monitored    *bool  `json:"monitored"`
	QTTarget     string `json:"qtTarget"`
	QTSelectedAt int64  `json:"qtSelectedAt"`
	QTArrivedAt  int64  `json:"qtArrivedAt"`
	Tunnel       bool   `json:"tunnel"`
	TunnelAt     int64  `json:"tunnelAt"`
	// Jump detection. Current builds write nothing while you're in a jump
	// tunnel, so it's inferred: after leaving a jump-point station's armistice
	// zone, a long silence in the log is the tunnel, and the "changing
	// location" / jurisdiction lines on the far side end it.
	JumpArmedAt     int64  `json:"jumpArmedAt"` // at a departure jump-point station
	JumpFrom        string `json:"jumpFrom"`
	JumpTo          string `json:"jumpTo"` // destination system of the armed jump point
	LeftArmisticeAt int64  `json:"-"`
	leftBody        string // the station/city leftPlace just left, and its type: back in its armistice zone soon after
	leftType        string // (hangars and elevators sit outside it) means you never really left
	leftDemoted     string
	TunnelEndAt     int64     `json:"-"`
	lastAt          int64     // timestamp of the previous log line
	jumpSeenAt      int64     // last time at the departure station (survives a cancelled guess)
	LastEventAt     int64     `json:"lastEventAt"`
	Events          []glEvent `json:"events"`
	// Contracts seen this game session, newest last (title and outcome from
	// the HUD notifications, keyed by the game's per-instance mission id).
	Contracts []glContract `json:"contracts"`
	// Session (Telemetry → Session): the server you joined and your handle,
	// from "<Join PU> address[…] port[…] shard[…]" and the login line.
	Shard    string `json:"shard"`
	Server   string `json:"server"` // address:port of the game server
	JoinedAt int64  `json:"joinedAt"`
	Handle   string `json:"handle"`
}

type glContract struct {
	ID    string    `json:"id"`
	Title string    `json:"title"`
	State string    `json:"state"` // Accepted, Complete, Failed, Abandoned, Withdrawn…
	At    int64     `json:"at"`
	Cargo []glCargo `json:"cargo,omitempty"` // hauling: one entry per delivery objective (Cargo planner)
}

// glCargo is one hauling delivery, from "New Objective: Deliver 0/296 SCU of Molina Mold Treatment to Baijini Point"
// and the later updates of the same objective ("Deliver 96/296 …").
type glCargo struct {
	Obj       string `json:"obj"`
	Commodity string `json:"commodity"`
	Dest      string `json:"dest"`
	SCU       int    `json:"scu"`
	Done      int    `json:"done"`
	At        int64  `json:"at"`
}

type gameLog struct {
	prefer    func() string // Ether Link 3: the channel folder picked in Systems → Game folder ("" = automatic)
	mu        sync.Mutex
	enabled   bool
	users     map[string]bool // features that want the log read (radio, factions…)
	override  string
	path      string
	offset    int64
	partial   string
	err       string
	st        glState
	quit      chan struct{}
	lastFound time.Time
	lastLine  int64     // log timestamp of the newest line read
	lastWall  time.Time // when that line was read
}

func newGameLog() *gameLog { return &gameLog{users: map[string]bool{}} }

// ---------------------------------------------------------------- parsing

var (
	reJoinPU       = regexp.MustCompile(`<Join PU> address\[([^\]]*)\] port\[(\d+)\] shard\[([^\]]*)\]`)
	reHandle       = regexp.MustCompile(`User Login Success - Handle\[([^\]]+)\]`)
	reContract     = regexp.MustCompile(`Added notification "Contract ([A-Za-z]+(?: [A-Za-z]+)?): +(.+?):? *" \[\d+\].*MissionId: \[([0-9a-fA-F-]+)\]`)
	reEndMission   = regexp.MustCompile(`<EndMission> Ending mission for player\. MissionId\[([0-9a-fA-F-]+)\].*?CompletionType\[(\w+)\]`)
	reMarkup       = regexp.MustCompile(`</?[A-Za-z]+[0-9]*>`) // the game's text styling, e.g. <EM4>[100 Rep]</EM4>
	reStamp        = regexp.MustCompile(`^<(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)>`)
	reNotification = regexp.MustCompile(`Added notification "([^"]*)"`)
	reDeliver      = regexp.MustCompile(`Added notification "[^"]*?Deliver (\d+)/(\d+) SCU of (.+?) to (.+?):? *" \[\d+\].*?MissionId: \[([0-9a-fA-F-]+)\](?:, ObjectiveId: \[([^\]]*)\])?`)
	reJurisdiction = regexp.MustCompile(`^Entered (.+?) Jurisdiction`)
	reLocation     = regexp.MustCompile(`requested inventory for Location\[([A-Za-z0-9_]+)\]`)
	reQTSelected   = regexp.MustCompile(`has selected point ([A-Za-z0-9_\-]+) as their destination`)
	reTerrain      = regexp.MustCompile(`<InvalidateAllTerrainCells> Planet ([A-Za-z0-9_]+) invalidated`)
	reCells        = regexp.MustCompile(`planet cells:\s+\d+ \[\s*(\d+)\] meshes:.*name: ([A-Za-z0-9_]+)`)
	reJPPair       = regexp.MustCompile(`^(?:LOC_)?RR_JP_([A-Z][a-z]+)([A-Z][a-z]+)`)
	reJPStation    = regexp.MustCompile(`(?i)rs_(?:ext|entry|comm)_([a-z]+)[-_]([a-z]+)_jp`)
	reTransition   = regexp.MustCompile(`Transitioning from zone \S+ in (\w+) to zone \S+ in (\w+)`)
	reStantonCode  = regexp.MustCompile(`(?i)stanton[_ ]?([1-4])([a-d])?`)
	rePyroCode     = regexp.MustCompile(`(?i)\bpyro[_ ]?([1-6])([a-f])?\b`)
)

var stantonPlanets = map[string]string{"1": "Hurston", "2": "Crusader", "3": "ArcCorp", "4": "microTech"}
var stantonMoons = map[string]string{
	"1a": "Arial", "1b": "Aberdeen", "1c": "Magda", "1d": "Ita",
	"2a": "Cellin", "2b": "Daymar", "2c": "Yela",
	"3a": "Lyria", "3b": "Wala",
	"4a": "Calliope", "4b": "Clio", "4c": "Euterpe",
}
var romans = map[string]string{"1": "I", "2": "II", "3": "III", "4": "IV", "5": "V", "6": "VI"}
var jurisdictionPlanet = map[string]string{
	"hurston dynamics": "Hurston", "arccorp": "ArcCorp", "microtech": "microTech",
	"crusader industries": "Crusader", "crusader": "Crusader",
}
var cityNames = map[string]string{"lorville": "Lorville", "orison": "Orison", "area18": "Area18", "newbabbage": "New Babbage", "levski": "Levski"}
var leoCodes = map[string]string{"HUR": "Hurston", "CRU": "Crusader", "ARC": "ArcCorp", "MIC": "microTech"}
var leoStations = map[string]string{"HUR": "Everus Harbor", "CRU": "Seraphim Station", "ARC": "Baijini Point", "MIC": "Port Tressler"}

// jpAlias maps jump-point station names that don't spell out both systems.
// The Stanton–Nyx gateway stations still carry older internal names.
var jpAlias = map[string][2]string{
	"StantonMagnus": {"Stanton", "Nyx"},
	"NyxCastra":     {"Nyx", "Stanton"},
}

// jpPair reads RR_JP_StantonPyro as (Stanton, Pyro): the station's own system
// and the system its jump point leads to.
func jpPair(name string) (from, to string, ok bool) {
	m := reJPPair.FindStringSubmatch(name)
	if m == nil {
		return "", "", false
	}
	if a, ok := jpAlias[m[1]+m[2]]; ok {
		return a[0], a[1], true
	}
	return m[1], m[2], true
}

// placeFromName turns a Star Citizen object/location name into system, body
// and body type. Returns ok=false when the name says nothing useful.
func placeFromName(name string) (system, body, btype string, ok bool) {
	n := name
	low := strings.ToLower(n)
	switch {
	case strings.Contains(low, "levski"):
		return "Nyx", "Levski", "city", true
	case strings.HasPrefix(low, "nyx_") || low == "nyx" || strings.HasPrefix(low, "rs_ext_nyx"):
		b := strings.TrimPrefix(n, "Nyx_")
		if low == "nyx" || strings.HasPrefix(low, "rs_ext_nyx") {
			b = "Nyx"
		}
		return "Nyx", b, "station", true
	case reJPStation.MatchString(n):
		m := reJPStation.FindStringSubmatch(n) // LOC_rs_ext_stan-pyro_jp1
		return titleSystem(m[1]), "Jump point (" + titleSystem(m[2]) + ")", "jumppoint", true
	case strings.HasPrefix(low, "rr_jp_") || strings.HasPrefix(low, "loc_rr_jp_"):
		if from, to, ok := jpPair(n); ok { // StantonPyro → Stanton side, toward Pyro
			return from, "Jump point (" + to + ")", "jumppoint", true
		}
		return "", "Jump point", "jumppoint", true
	case strings.HasPrefix(low, "ooc_jumppoint_"):
		parts := strings.Split(low, "_") // ooc_jumppoint_stanton_pyro
		if len(parts) >= 4 {
			return titleSystem(parts[2]), "Jump point (" + strings.Title(parts[3]) + ")", "jumppoint", true
		}
	case strings.HasPrefix(low, "jumppoint_"):
		parts := strings.Split(low, "_") // jumppoint_pyro_stanton
		if len(parts) >= 3 {
			return titleSystem(parts[1]), "Jump point (" + strings.Title(parts[2]) + ")", "jumppoint", true
		}
	case strings.HasPrefix(low, "rr_p"), strings.HasPrefix(low, "rs_ext_pyro"): // Pyro stations, e.g. RR_P3_L1
		code := strings.ReplaceAll(strings.ToUpper(strings.TrimPrefix(strings.TrimPrefix(low, "rr_"), "rs_ext_")), "PYRO", "P")
		return "Pyro", "Pyro station " + strings.ReplaceAll(code, "_", "-"), "station", true
	case strings.HasPrefix(low, "rr_") || strings.HasPrefix(low, "loc_rr_"):
		parts := strings.Split(strings.TrimPrefix(n, "LOC_"), "_") // RR_HUR_LEO | RR_HUR_L2 | RR_S1_L2
		if len(parts) >= 3 {
			if p, ok := leoCodes[strings.ToUpper(parts[1])]; ok {
				if strings.EqualFold(parts[2], "LEO") {
					return "Stanton", leoStations[strings.ToUpper(parts[1])] + " (" + p + ")", "station", true // orbital station above the planet
				}
				return "Stanton", strings.ToUpper(parts[1]) + "-" + strings.ToUpper(parts[2]) + " rest stop", "lagrange", true
			}
			return "Stanton", strings.Join(parts[1:], "-") + " rest stop", "lagrange", true
		}
	}
	if m := reStantonCode.FindStringSubmatch(n); m != nil {
		planet := stantonPlanets[m[1]]
		if m[2] != "" {
			if moon, ok := stantonMoons[m[1]+strings.ToLower(m[2])]; ok {
				bt := "moon"
				if strings.Contains(low, "outpost") || strings.Contains(low, "facility") {
					bt = "moon" // surface sites on a moon still count as the moon
				}
				return "Stanton", moon, bt, true
			}
		}
		for k, v := range cityNames {
			if strings.Contains(strings.ToLower(strings.ReplaceAll(n, "_", "")), k) && k != "levski" {
				return "Stanton", v + " (" + planet + ")", "city", true
			}
		}
		return "Stanton", planet, "planet", true
	}
	if m := rePyroCode.FindStringSubmatch(n); m != nil {
		b := "Pyro " + romans[m[1]]
		if m[2] != "" {
			return "Pyro", b + strings.ToLower(m[2]), "moon", true
		}
		return "Pyro", b, "planet", true
	}
	if strings.Contains(low, "pyro") {
		return "Pyro", "", "", true
	}
	return "", "", "", false
}

func titleSystem(s string) string {
	switch strings.ToLower(s) {
	case "stanton", "stan":
		return "Stanton"
	case "pyro":
		return "Pyro"
	case "nyx":
		return "Nyx"
	}
	return strings.Title(s)
}

// interesting is a cheap pre-filter so only a tiny share of lines reach the regexes.
func interesting(line string) bool {
	return strings.Contains(line, "Added notification") ||
		strings.Contains(line, "<EndMission>") ||
		strings.Contains(line, "requested inventory for Location[") ||
		strings.Contains(line, "Quantum Target - Local") ||
		strings.Contains(line, "Quantum Drive Arrived") ||
		strings.Contains(line, "<InvalidateAllTerrainCells>") ||
		strings.Contains(line, "planet cells:") ||
		strings.Contains(line, "<Requesting Transition>") ||
		strings.Contains(line, "<Tunnel ") ||
		strings.Contains(line, "is changing location") ||
		strings.Contains(line, "name = JumpTunnelHost") ||
		strings.Contains(line, `Added notification "You have left the channel`) ||
		(strings.Contains(line, "Push Out") && strings.Contains(line, "[JumpSystem]")) ||
		strings.Contains(line, "Detached From Jump Point")
}

func lineTime(line string) int64 {
	if m := reStamp.FindStringSubmatch(line); m != nil {
		if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			return t.UnixMilli()
		}
	}
	return time.Now().UnixMilli()
}

// contract records a contract notification; one entry per mission id,
// updated as it moves from Accepted to Complete / Failed.
// endMission: the game's own record of a contract ending (Complete, Fail, Abandon, Deactivate).
// Only contracts already seen are updated, and a finished state from the HUD is kept.
func (s *glState) endMission(at int64, id, how string) {
	state := map[string]string{"Complete": "Complete", "Fail": "Failed", "Abandon": "Abandoned", "Deactivate": "Withdrawn"}[how]
	if state == "" {
		state = "Ended"
	}
	for i := range s.Contracts {
		c := &s.Contracts[i]
		if c.ID != id {
			continue
		}
		switch c.State {
		case "Complete", "Completed", "Failed", "Abandoned", "Withdrawn", "Ended":
			return
		}
		c.State, c.At = state, at
		return
	}
}

func cleanTitle(t string) string {
	return strings.Join(strings.Fields(reMarkup.ReplaceAllString(t, "")), " ")
}

func (s *glState) contract(at int64, id, title, state string) {
	title = cleanTitle(title)
	for i := range s.Contracts {
		if s.Contracts[i].ID == id {
			c := &s.Contracts[i]
			if state == "Shared" || state == "Available" {
				return
			}
			c.State, c.At = state, at
			if title != "" {
				c.Title = title
			}
			return
		}
	}
	s.Contracts = append(s.Contracts, glContract{ID: id, Title: title, State: state, At: at})
	if len(s.Contracts) > 80 {
		s.Contracts = s.Contracts[len(s.Contracts)-80:]
	}
}

// cargo records a hauling delivery objective under its contract (created if the
// accept line was missed), one entry per objective id, updated as SCU is delivered.
func (s *glState) cargo(at int64, id, obj, commodity, dest string, done, total int) {
	var c *glContract
	for i := range s.Contracts {
		if s.Contracts[i].ID == id {
			c = &s.Contracts[i]
			break
		}
	}
	if c == nil {
		s.contract(at, id, "", "Accepted")
		c = &s.Contracts[len(s.Contracts)-1]
	}
	key := obj
	if key == "" {
		key = strings.ToLower(commodity + "|" + dest)
	}
	for i := range c.Cargo {
		if c.Cargo[i].Obj == key {
			g := &c.Cargo[i]
			g.Done, g.SCU, g.At = done, total, at
			return
		}
	}
	c.Cargo = append(c.Cargo, glCargo{key, cleanTitle(commodity), cleanTitle(dest), total, done, at})
}

func (s *glState) event(at int64, text string) {
	s.LastEventAt = at
	if n := len(s.Events); n > 0 && s.Events[n-1].Text == text {
		s.Events[n-1].At = at
		return
	}
	s.Events = append(s.Events, glEvent{at, text})
	if len(s.Events) > 30 {
		s.Events = s.Events[len(s.Events)-30:]
	}
}

func (s *glState) setPlace(system, body, btype string) {
	if system != "" {
		if s.System != "" && system != s.System && body == "" {
			s.Body, s.BodyType = "", "space"
		}
		s.System = system
	}
	if body != "" {
		s.Body = body
		s.BodyType = btype
	}
}

// apply updates the state from one log line.
func (s *glState) apply(line string) {
	if m := reStamp.FindStringSubmatch(line); m != nil {
		if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
			ms := t.UnixMilli()
			s.checkSilence(ms)
			s.lastAt = ms
		}
	}
	if strings.Contains(line, "<Join PU>") {
		if m := reJoinPU.FindStringSubmatch(line); m != nil {
			s.Server, s.Shard, s.JoinedAt = m[1]+":"+m[2], m[3], lineTime(line)
			s.event(s.JoinedAt, "Joined server "+m[3])
		}
		return
	}
	if strings.Contains(line, "User Login Success") {
		if m := reHandle.FindStringSubmatch(line); m != nil {
			s.Handle = m[1]
		}
		return
	}
	if !interesting(line) {
		return
	}
	at := lineTime(line)
	if s.Tunnel && at-s.TunnelAt > 5000 && (strings.Contains(line, "is changing location") || strings.Contains(line, "name = JumpTunnelHost")) {
		s.endTunnel(at) // out the far side: the game moves you into the arrival area
		return
	}
	if strings.Contains(line, "is changing location") {
		if strings.Contains(line, "] -> [0]. Location") { // flew out of the landing area
			s.disarm(at)
			if !s.Armistice {
				s.leftPlace(at) // only now are you away from the station or city
			}
		}
		return
	}
	if strings.Contains(line, `Added notification "You have left the channel`) && strings.Contains(line, " : ") {
		// left a ship's channel ("<ship> : <owner>"): got out, so no jump now
		s.cancelTunnel(at)
		s.JumpArmedAt = 0
		return
	}
	if strings.Contains(line, "Push Out") && strings.Contains(line, "[JumpSystem]") {
		if s.JumpArmedAt > 0 && !s.Tunnel {
			s.startTunnel(at) // the jump system itself, when it does log something
		}
		return
	}
	if strings.Contains(line, "<EndMission>") {
		// abandoning (and some endings) is only logged here, never as a HUD notification
		if m := reEndMission.FindStringSubmatch(line); m != nil {
			s.endMission(at, strings.ToLower(m[1]), m[2])
		}
		return
	}
	if strings.Contains(line, `Added notification "Contract `) {
		if m := reContract.FindStringSubmatch(line); m != nil {
			s.contract(at, strings.ToLower(m[3]), strings.TrimSpace(m[2]), m[1])
		}
		return
	}
	if strings.Contains(line, " SCU of ") {
		if m := reDeliver.FindStringSubmatch(line); m != nil {
			done, _ := strconv.Atoi(m[1])
			total, _ := strconv.Atoi(m[2])
			s.cargo(at, strings.ToLower(m[5]), m[6], strings.TrimSpace(m[3]), strings.TrimSpace(m[4]), done, total)
		}
	}
	if m := reNotification.FindStringSubmatch(line); m != nil {
		text := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(m[1]), ":"))
		switch {
		case strings.HasPrefix(text, "Entering Armistice Zone"):
			s.cancelTunnel(at) // the arrival side ends the tunnel before this, so this is back at the station
			s.qtArrived(at)
			if s.leftBody != "" && at-s.LeftArmisticeAt < 3*60*1000 && s.Body == s.leftDemoted {
				s.Body, s.BodyType = s.leftBody, s.leftType // back inside the same station or city
				s.event(at, "Back at "+s.leftBody)
			}
			s.leftBody = ""
			s.Armistice = true
			s.event(at, "Entered armistice zone")
		case strings.HasPrefix(text, "Leaving Armistice Zone"):
			s.Armistice = false
			s.LeftArmisticeAt = at
			s.event(at, "Left armistice zone")
			// not leftPlace here: in 4.10 your hangar is outside the armistice zone, so walking into it
			// (or sitting in your ship there) says "Leaving" too. Flying out also changes Landing to [0].
		case strings.HasPrefix(text, "Entered Monitored Space"):
			t := true
			s.Monitored = &t
			s.event(at, "Entered monitored space (comm array)")
		case strings.HasPrefix(text, "Exited Monitored Space"):
			f := false
			s.Monitored = &f
			s.event(at, "Left monitored space")
		default:
			if j := reJurisdiction.FindStringSubmatch(text); j != nil {
				s.disarm(at)
				name := j[1]
				s.Jurisdiction = name
				low := strings.ToLower(name)
				switch {
				case low == "uee":
					// UEE space also surrounds jump points outside Stanton
					// (the Pyro gateway, Castra…), so it only fills a blank.
					if s.System == "" {
						s.System = "Stanton"
					}
					s.Area = "deepspace"
					s.Body, s.BodyType = "", "space"
				case strings.Contains(low, "people's alliance") || strings.Contains(low, "peoples alliance"):
					if s.System != "Nyx" {
						s.Body, s.BodyType = "", "space"
					}
					s.System = "Nyx"
					s.Area = "deepspace"
					if s.BodyType != "city" && s.BodyType != "station" {
						s.Body, s.BodyType = "", "space"
					}
				case strings.Contains(low, "ungoverned"):
					if s.System == "" || s.System == "Stanton" {
						s.System = "Pyro"
						s.Body, s.BodyType = "", "space"
					}
					s.Area = "deepspace"
					if s.BodyType != "station" && s.BodyType != "city" {
						s.Body, s.BodyType = "", "space"
					}
				default:
					if p, ok := jurisdictionPlanet[low]; ok {
						s.System = "Stanton"
						s.Area = "planetspace"
						// keep a more specific moon/city of the same planet
						keep := (s.BodyType == "city" || s.BodyType == "station") && strings.Contains(s.Body, p) || isMoonOf(s.Body, p)
						if !keep {
							s.Body, s.BodyType = p, "planet"
						}
					}
				}
				s.endTunnel(at)
				s.event(at, "Entered "+name+" jurisdiction")
			}
		}
		return
	}
	if m := reLocation.FindStringSubmatch(line); m != nil {
		if m[1] == "INVALID_LOCATION_ID" {
			return
		}
		s.Location = m[1]
		if from, to, ok := jpPair(m[1]); ok && s.Tunnel && from == s.JumpFrom && to == s.JumpTo {
			s.cancelTunnel(at)
		}
		s.endTunnel(at)
		s.qtArrived(at)
		s.armJump(at, m[1])
		if sys, body, bt, ok := placeFromName(m[1]); ok {
			s.setPlace(sys, body, bt)
			if bt == "lagrange" || bt == "jumppoint" {
				s.Area = "deepspace"
			} else if sys == "Stanton" {
				s.Area = "planetspace"
			}
			s.event(at, "At "+nonEmpty(body, m[1]))
		}
		return
	}
	if m := reQTSelected.FindStringSubmatch(line); m != nil {
		s.QTTarget = m[1]
		s.QTSelectedAt = at
		s.cancelTunnel(at) // nobody picks a quantum target in a jump tunnel
		if j := reJPStation.FindStringSubmatch(m[1]); j != nil && titleSystem(j[1]) == s.JumpFrom && titleSystem(j[2]) == s.JumpTo && at-s.jumpSeenAt < jumpArmLife {
			s.JumpArmedAt = at // a short hop over to the jump point you're already at
		} else {
			s.JumpArmedAt = 0 // quantum travel somewhere else: not jumping
		}
		s.event(at, "Quantum target set: "+prettyTarget(m[1]))
		return
	}
	if strings.Contains(line, "Quantum Drive Arrived") {
		s.QTArrivedAt = at
		if sys, body, bt, ok := placeFromName(s.QTTarget); ok && body != "" {
			s.setPlace(sys, body, bt)
		}
		s.event(at, "Quantum travel complete")
		return
	}
	if m := reTerrain.FindStringSubmatch(line); m != nil && !strings.Contains(line, "[SPAM") {
		if sys, body, bt, ok := placeFromName(m[1]); ok && body != "" && s.terrainFits(sys, body) {
			if s.Body != body {
				s.event(at, "Near "+body)
			}
			s.setPlace(sys, body, bt)
			if sys == "Stanton" {
				s.Area = "planetspace"
			}
		}
		return
	}
	if m := reCells.FindStringSubmatch(line); m != nil {
		s.cells(at, m[2], m[1] != "0")
		return
	}
	if m := reTransition.FindStringSubmatch(line); m != nil && s.BodyType == "jumppoint" && !s.Tunnel {
		s.Tunnel = true
		s.TunnelAt = at
		s.JumpArmedAt = 0
		s.System = titleSystem(m[2])
		s.Body, s.BodyType, s.Area = "", "space", "deepspace"
		s.event(at, "Entered the jump tunnel: "+titleSystem(m[1])+" → "+titleSystem(m[2]))
		return
	}
	if strings.Contains(line, "Detached From Jump Point") && s.Tunnel && at-s.TunnelAt > 20000 {
		s.Tunnel = false
		s.event(at, "Left the jump tunnel")
		return
	}
}

// leftPlace: flown out of a station's or city's landing area you're no longer "at" it (2.4.0 bug: the
// station stuck while you flew to a moon or stopped in space). A city leaves you on or over its planet,
// an orbital station in that planet's space, a rest stop or other station in open space.
func (s *glState) leftPlace(at int64) {
	if s.BodyType != "station" && s.BodyType != "city" && s.BodyType != "lagrange" {
		return
	}
	old := s.Body
	s.leftBody, s.leftType = old, s.BodyType
	planet := ""
	if i, j := strings.LastIndex(old, "("), strings.LastIndex(old, ")"); i >= 0 && j > i {
		planet = old[i+1 : j]
	}
	s.Location = ""
	if planet != "" && s.System == "Stanton" {
		s.Body, s.BodyType, s.Area = planet, "planet", "planetspace"
	} else {
		s.Body, s.BodyType, s.Area = "", "space", "deepspace"
	}
	s.leftDemoted = s.Body
	if old != "" {
		s.event(at, "Left "+old)
	}
}

// cells reads the game's terrain-streaming report (written every 10 minutes in 4.10): the planet or moon whose
// terrain is loaded around you. A moon wins over its planet (both are loaded near a moon); a body you were at that
// is no longer loaded means you left it. Ignored at stations, cities and in armistice zones, like other terrain hints.
func (s *glState) cells(at int64, name string, loaded bool) {
	sys, body, bt, ok := placeFromName(name)
	if !ok || body == "" || (bt != "moon" && bt != "planet") {
		return
	}
	if !loaded {
		if s.Body == body && !s.Armistice && s.BodyType != "station" && s.BodyType != "city" {
			if bt == "moon" {
				for k, v := range stantonMoons {
					if v == body {
						s.Body, s.BodyType = stantonPlanets[k[:1]], "planet"
					}
				}
			} else {
				s.Body, s.BodyType, s.Area = "", "space", "deepspace"
			}
			s.event(at, "Left "+body)
		}
		return
	}
	if !s.terrainFits(sys, body) {
		return
	}
	if bt == "planet" && (s.Body == body || isMoonOf(s.Body, body)) {
		return // keep the moon (or the planet you already have)
	}
	if s.Body != body {
		s.event(at, "Near "+body)
	}
	s.setPlace(sys, body, bt)
	if sys == "Stanton" {
		s.Area = "planetspace"
	}
}

// terrainFits rejects terrain-streaming hints that disagree with what we know:
// the game streams far-away planets too.
func (s *glState) terrainFits(sys, body string) bool {
	if s.System != "" && sys != s.System {
		return false
	}
	if s.BodyType == "city" || s.BodyType == "station" || s.Armistice {
		return false
	}
	if s.Area == "planetspace" && s.Jurisdiction != "" {
		if p, ok := jurisdictionPlanet[strings.ToLower(s.Jurisdiction)]; ok {
			return body == p || isMoonOf(body, p)
		}
	}
	return s.Area != "deepspace"
}

func (s *glState) endTunnel(at int64) {
	if s.Tunnel {
		s.Tunnel = false
		s.TunnelEndAt = at
		s.event(at, "Left the jump tunnel")
	}
}

// Timings for spotting a jump tunnel from the log going quiet.
const (
	tunnelSilence = 30 * 1000      // this long with no log lines after leaving the station
	flyPastDelay  = 60 * 1000      // when you don't stop at the station, the silence starts at least this long after reaching it
	jumpArmLife   = 45 * 60 * 1000 // a jump-point station visit stays "armed" this long
)

// armJump notes a stop at a jump-point station on the departure side. The
// station on the far side of a jump you just made doesn't arm, so lingering
// there after arriving isn't mistaken for another jump.
func (s *glState) armJump(at int64, loc string) {
	from, to, ok := jpPair(loc)
	if !ok {
		s.JumpArmedAt = 0
		return
	}
	justJumped := s.TunnelEndAt > 0 && at-s.TunnelEndAt < 5*60*1000
	reverse := s.JumpFrom == to && s.JumpTo == from && s.JumpArmedAt == 0 && at-s.TunnelEndAt < 30*60*1000
	missed := s.JumpArmedAt > 0 && s.JumpFrom == to && s.JumpTo == from // came through without the silence showing
	if justJumped || reverse || missed {
		if missed {
			s.event(at, "Came through the jump point: "+from+" → "+to)
		}
		s.JumpArmedAt = 0
		s.JumpFrom, s.JumpTo = from, to
		return
	}
	s.JumpArmedAt, s.JumpFrom, s.JumpTo, s.jumpSeenAt = at, from, to, at
}

// checkSilence starts the jump tunnel when, after leaving a jump-point
// station, the log stays quiet for a while: current builds write nothing
// in the tunnel. now is the newest line's time, or the live clock.
// Flying off anywhere else shows up first (a quantum target, a new
// location or jurisdiction), and disarm() has already cancelled it.
func (s *glState) checkSilence(now int64) {
	if s.Tunnel || s.JumpArmedAt == 0 || s.Armistice || s.lastAt == 0 {
		return
	}
	start := s.lastAt
	// Counted from leaving the station's armistice zone, or from reaching the
	// station when you fly straight past it to the jump point.
	if now-start < tunnelSilence || start < s.LeftArmisticeAt || start < s.JumpArmedAt {
		return
	}
	if s.LeftArmisticeAt <= s.JumpArmedAt && start-s.JumpArmedAt < flyPastDelay {
		return // still approaching or landing, not yet heading for the jump
	}
	if start-s.JumpArmedAt > jumpArmLife {
		s.JumpArmedAt = 0
		return
	}
	s.startTunnel(start)
}

func (s *glState) startTunnel(start int64) {
	s.Tunnel, s.TunnelAt, s.JumpArmedAt = true, start, 0
	from := nonEmpty(s.System, s.JumpFrom)
	if s.JumpTo != "" {
		s.System = s.JumpTo
	}
	s.Body, s.BodyType, s.Area = "", "space", "deepspace"
	s.Armistice = false
	if s.JumpTo != "" {
		s.event(start, "Entered the jump tunnel: "+from+" → "+s.JumpTo)
	} else {
		s.event(start, "Entered the jump tunnel")
	}
}

// cancelTunnel undoes a tunnel guess that turned out wrong (you set a
// quantum target, left your ship or came back into the station).
func (s *glState) cancelTunnel(at int64) {
	if !s.Tunnel {
		return
	}
	s.Tunnel = false
	if s.JumpFrom != "" {
		s.System = s.JumpFrom
		s.Body, s.BodyType = "Jump point ("+s.JumpTo+")", "jumppoint"
	}
	if at-s.jumpSeenAt < jumpArmLife {
		s.JumpArmedAt = at // still at the jump point: the real jump may follow
	}
	s.event(at, "Not a jump after all")
}

// disarm cancels a pending jump once the player is clearly headed elsewhere.
// On real jumps nothing like this is logged between leaving the station and
// arriving on the far side.
func (s *glState) disarm(at int64) {
	if s.JumpArmedAt > 0 && !s.Tunnel && at-s.JumpArmedAt > 10000 && !s.Armistice {
		s.JumpArmedAt = 0
	}
}

// qtArrived treats a new location or armistice zone as the end of any
// quantum trip in progress (current builds don't log the arrival).
func (s *glState) qtArrived(at int64) {
	if s.QTSelectedAt > s.QTArrivedAt && at-s.QTSelectedAt > 5000 {
		s.QTArrivedAt = at
	}
}

func isMoonOf(body, planet string) bool {
	idx := map[string]string{"Hurston": "1", "Crusader": "2", "ArcCorp": "3", "microTech": "4"}[planet]
	for k, v := range stantonMoons {
		if strings.HasPrefix(k, idx) && v == body {
			return true
		}
	}
	return false
}

func nonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func prettyTarget(t string) string {
	if _, body, _, ok := placeFromName(t); ok && body != "" {
		return body
	}
	t = regexp.MustCompile(`_\d{6,}$`).ReplaceAllString(t, "")
	return strings.ReplaceAll(strings.TrimPrefix(t, "ObjectContainer_"), "_", " ")
}

// ---------------------------------------------------------------- following the file

func (g *gameLog) candidates() []string {
	var out []string
	if g.override != "" {
		out = append(out, g.override)
	}
	if g.prefer != nil {
		if root := g.prefer(); root != "" {
			out = append(out, filepath.Join(root, "Game.log"))
		}
	}
	if exe := foregroundExePath(); exe != "" && strings.EqualFold(filepath.Base(exe), "StarCitizen.exe") {
		// …\StarCitizen\LIVE\Bin64\StarCitizen.exe → …\StarCitizen\LIVE\Game.log
		out = append(out, filepath.Join(filepath.Dir(filepath.Dir(exe)), "Game.log"))
	}
	for _, d := range "CDEFGHIJ" {
		root := string(d) + `:\`
		for _, base := range []string{
			`Program Files\Roberts Space Industries\StarCitizen`,
			`Roberts Space Industries\StarCitizen`,
			`Games\Roberts Space Industries\StarCitizen`,
			`Games\StarCitizen`,
			`StarCitizen`,
		} {
			for _, ch := range []string{"LIVE", "PTU", "EPTU", "TECH-PREVIEW", "HOTFIX"} {
				out = append(out, root+base+`\`+ch+`\Game.log`)
			}
		}
	}
	return out
}

// locate picks the override if set, otherwise the most recently written Game.log.
func (g *gameLog) locate() string {
	if g.override != "" {
		return g.override
	}
	if g.prefer != nil {
		if root := g.prefer(); root != "" {
			return filepath.Join(root, "Game.log")
		}
	}
	best, bestT := "", time.Time{}
	for _, p := range g.candidates() {
		if st, err := os.Stat(p); err == nil && !st.IsDir() && st.ModTime().After(bestT) {
			best, bestT = p, st.ModTime()
		}
	}
	return best
}

// setEnabled turns reading on for one feature (user); the log is read while
// any feature wants it. A nil override leaves the Game.log path as it is.
func (g *gameLog) setEnabled(user string, want bool, override *string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if override != nil && *override != g.override {
		g.override = *override
		g.path, g.offset, g.partial = "", 0, ""
		g.st = glState{}
	}
	if want {
		g.users[user] = true
	} else {
		delete(g.users, user)
	}
	on := len(g.users) > 0
	if on == g.enabled {
		return
	}
	g.enabled = on
	if on {
		g.quit = make(chan struct{})
		go g.loop(g.quit)
	} else if g.quit != nil {
		close(g.quit)
		g.quit = nil
	}
}

func (g *gameLog) loop(quit chan struct{}) {
	t := time.NewTicker(500 * time.Millisecond)
	defer t.Stop()
	for {
		g.poll()
		select {
		case <-quit:
			return
		case <-t.C:
		}
	}
}

func (g *gameLog) poll() {
	g.mu.Lock()
	path := g.path
	if path == "" || time.Since(g.lastFound) > 30*time.Second {
		if p := g.locate(); p != "" && p != path {
			path, g.path, g.offset, g.partial, g.st = p, p, 0, "", glState{}
		}
		g.lastFound = time.Now()
	}
	offset := g.offset
	g.mu.Unlock()
	if path == "" {
		g.mu.Lock()
		g.err = "Couldn't find Game.log. Start Star Citizen and click into it once, or set the path manually."
		g.mu.Unlock()
		return
	}
	f, err := os.Open(path)
	if err != nil {
		g.mu.Lock()
		g.err = err.Error()
		g.mu.Unlock()
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.err = ""
	if st.Size() < offset { // new game session: the log was rewritten
		offset, g.partial, g.st = 0, "", glState{}
	}
	if st.Size() == offset {
		return
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return
	}
	// size the buffer to the new data (most polls add a few lines), capped at 1 MB
	bs := st.Size() - offset + 1
	if bs > 1<<20 {
		bs = 1 << 20
	}
	if bs < 4096 {
		bs = 4096
	}
	r := bufio.NewReaderSize(f, int(bs))
	for {
		chunk, err := r.ReadString('\n')
		offset += int64(len(chunk))
		if err != nil {
			g.partial += chunk // incomplete last line; finish it next time
			break
		}
		line := g.partial + chunk
		g.partial = ""
		if m := reStamp.FindStringSubmatch(line); m != nil {
			if t, err := time.Parse(time.RFC3339Nano, m[1]); err == nil {
				g.lastLine, g.lastWall = t.UnixMilli(), time.Now()
			}
		}
		g.st.apply(line)
	}
	g.offset = offset
}

func (g *gameLog) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var req struct {
			Enabled bool    `json:"enabled"`
			Path    *string `json:"path"` // omitted: keep the current path
			User    string  `json:"user"` // which feature (default "radio")
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14)).Decode(&req); err != nil {
			http.Error(w, "bad request", 400)
			return
		}
		if req.User == "" {
			req.User = "radio"
		}
		if req.Path != nil {
			p := strings.TrimSpace(*req.Path)
			req.Path = &p
		}
		g.setEnabled(req.User, req.Enabled, req.Path)
		if req.Enabled {
			g.poll()
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.enabled && g.lastLine > 0 {
		g.st.checkSilence(g.logNow())
	}
	users := make([]string, 0, len(g.users))
	for u := range g.users {
		users = append(users, u)
	}
	sort.Strings(users)
	writeJSON(w, map[string]any{"enabled": g.enabled, "users": users, "path": g.path, "error": g.err, "state": g.st, "now": g.logNow()})
}

func (g *gameLog) isEnabled() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.enabled
}

// logNow is "now" on the log's own clock: the newest log timestamp plus the
// wall time since it was read. Comparing event times against it is immune to
// a PC clock that disagrees with the game's timestamps.
func (g *gameLog) logNow() int64 {
	if g.lastLine == 0 {
		return time.Now().UnixMilli()
	}
	return g.lastLine + time.Since(g.lastWall).Milliseconds()
}

// handleBuild reports the installed game build from build_manifest.id, which
// sits next to Game.log in each channel folder (LIVE, PTU…). Read-only.
func (g *gameLog) handleBuild(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	paths := []string{}
	if g.path != "" {
		paths = append(paths, g.path)
	}
	g.mu.Unlock()
	if p := g.locate(); p != "" {
		paths = append(paths, p)
	}
	paths = append(paths, g.candidates()...)
	seen := map[string]bool{}
	for _, p := range paths {
		dir := filepath.Dir(p)
		if seen[dir] {
			continue
		}
		seen[dir] = true
		b, err := os.ReadFile(filepath.Join(dir, "build_manifest.id"))
		if err != nil {
			continue
		}
		var m struct {
			Data map[string]string `json:"Data"`
		}
		if json.Unmarshal(b, &m) != nil || m.Data == nil {
			continue
		}
		writeJSON(w, map[string]any{"found": true, "dir": dir, "channel": filepath.Base(dir), "branch": m.Data["Branch"],
			"version": m.Data["Version"], "change": m.Data["RequestedP4ChangeNum"], "date": m.Data["BuildDateStamp"]})
		return
	}
	writeJSON(w, map[string]any{"found": false})
}

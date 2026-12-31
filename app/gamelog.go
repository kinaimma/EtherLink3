package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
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
	jumpByID        bool      // armed from 5.0's location ids (no armistice zone on a fly-past)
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
	// FrontierNav: players who joined your in-game party ("<handle> has joined the party."), newest last.
	// (12-24) A party made by an invite logs no names: "You have created party" (the inviter) / "You have joined
	// party" (the player who accepted), then a party marker per member with their player id (TrackedEntityId).
	// Those come as Kind "created" / "joined" with the ids; FrontierNav friends share theirs, so Ether Link can tell who.
	PartyJoins []partyJoin `json:"-"`
	partyN     int64
	partyPend  string // "created" / "joined": the notice's first line was seen, its second line ("party: …") is next
	Geid       string `json:"-"` // (12-24) my player id (from the login lines)
	// Ships destroyed (KinaImma 2026-12-19): from "<Vehicle Destroyed> … reason [Combat] … killer '<you>'" and
	// "<FatalCollision> … [Part: Nose …]". Kills: vehicles you destroyed this game session (Interlink's Fleet tab
	// kill feed). Wreck: the last vehicle of yours destroyed, with the part that took the fatal hit (Interlink
	// shows it over the hologram until you respawn).
	Kills []glKill `json:"kills"`
	// On foot (Interlink): what you carry and wear (AttachmentReceived, your handle only) and your injuries
	Gear   map[string]glGear `json:"gear"`             // port -> item, only the ports Interlink shows (footPorts)
	Inj    [6]glInj          `json:"inj"`              // head, torso, left arm, right arm, left leg, right leg
	DiedAt int64             `json:"diedAt,omitempty"` // your last death (the game files your gear for recovery)
	Wreck  *glWreck          `json:"wreck"`
	// Ship channels you're in (KinaImma 12-20, Fleet crew): "You have joined channel '<ship> : <owner>'" when you board a
	// ship, "You have left the channel …" when you leave. Oldest first. Fleet uses the owner to tell two players in one
	// ship from two players in two ships of the same kind (telemetry has no vehicle id), and to see a snub launched from it.
	Channels []glChannel `json:"channels"`
	// (12-25) refinery work orders for Regolith's Refinery Tracker: submits (where you were) and the game's "completed" notices
	Refinery []glRefinery `json:"refinery"`
	myID     string       // your player id: "Local client node [id]", or the killer id on a line that names you
	drove    string       // the vehicle id you last drove ("releasing control token for '…' [id]")
	droveAt  int64
	fatal    glWreck // the last FatalCollision: its Vehicle Destroyed line comes right after
}

// glGear: one item on one of your ports. ID is the game's item id: the same item moves port to port (drawn, holstered).
type glGear struct {
	Class string `json:"class"`
	ID    string `json:"id"`
	At    int64  `json:"at"`
}

// glInj: one body part. Sev 0 none, 1 minor, 2 moderate, 3 severe; Tier: the med bed tier it needs (3 = any, 1 = hospital).
type glInj struct {
	Sev  int   `json:"sev"`
	Tier int   `json:"tier"`
	At   int64 `json:"at"`
}

// glRefinery: a refinery work order line. The game names no order, ore, amount or time: a submit is only "a work order
// was sent" (Place is where Ether Link had you then); a completed notice names the station and how many orders.
// The completed notice repeats at every login while the orders wait to be collected (refinery-gamelog-2026-12-24).
type glRefinery struct {
	At    int64  `json:"at"`
	Kind  string `json:"kind"`  // "submit" | "done"
	Place string `json:"place"` // done: the station the game names; submit: your location then ("" when unknown)
	Count int    `json:"count"` // done: how many orders
}

type glChannel struct {
	Ship  string `json:"ship"`  // the ship's display name, as telemetry's vehicle.state.name has it
	Owner string `json:"owner"` // the owner's handle
	At    int64  `json:"at"`
}

type glKill struct {
	At     int64  `json:"at"`
	Class  string `json:"class"`  // the game's vehicle class, e.g. ANVL_Hornet_F7C_PU_AI_CRIM
	Reason string `json:"reason"` // Combat | Collision
	Level  int    `json:"level"`  // 1 disabled, 2 destroyed
	NPC    bool   `json:"npc"`    // nobody owned it
	id     string
}

type glWreck struct {
	At     int64  `json:"at"`
	ID     string `json:"id"`
	Class  string `json:"class"`
	Reason string `json:"reason"` // Collision | Combat | SelfDestruct | BoundaryViolation | GameRules | Ejection …
	Level  int    `json:"level"`  // 1 disabled, 2 destroyed
	Killer string `json:"killer"` // the player who did it; "" for nobody or yourself
	Self   bool   `json:"self"`   // you did it (your crash, your self-destruct)
	Part   string `json:"part"`   // the damage part that took the fatal hit (FatalCollision), e.g. Nose, body
	Hit    string `json:"hit"`    // what it hit, when the game names it
}

type glContract struct {
	ID    string    `json:"id"`
	Title string    `json:"title"`
	State string    `json:"state"` // Accepted, Complete, Failed, Abandoned, Withdrawn…
	At    int64     `json:"at"`
	Where string    `json:"where,omitempty"` // the station, city or outpost you were at when it was accepted (Cargo Planner's pick-up when the title doesn't say)
	Cargo []glCargo `json:"cargo,omitempty"` // hauling: one entry per delivery objective (Cargo planner)
	Objs  []glObj   `json:"objs,omitempty"`  // every objective the game gave ("Go to …", "Deliver … to …"): the Star Map places them
}

// glObj: one contract objective, from "New Objective: <text>" (the Star Map finds the places it names)
type glObj struct {
	ID   string `json:"id,omitempty"` // the game's objective id ("dropoff_…", "pickup_…" or a uuid)
	Text string `json:"text"`
	At   int64  `json:"at"`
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
	pollMu    sync.Mutex    // one poll at a time: the loop's and a request's would both read from one offset and apply the lines twice
	mu        sync.Mutex
	enabled   bool
	users     map[string]bool // features that want the log read (radio, factions…)
	override  string
	path      string
	offset    int64
	partial   string
	head      []byte // the file's first bytes: a new game session's log is a new file even when it's already longer
	keep      string // (12-21) where the last handle seen is kept, for when the game isn't running ("" in tests)
	last      string // that handle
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
	reParty        = regexp.MustCompile(`^<[^>]+> ([A-Za-z0-9_-]{2,60}) has joined the party\.: " \[\d+\] to queue`)
	rePartyNew     = regexp.MustCompile(`Added notification "You have (created|joined)(?:( party: " \[\d+\] to queue)|\s*$)`)
	rePartyNew2    = regexp.MustCompile(`^<[^>]+> party: " \[\d+\] to queue`)
	rePartyMarker  = regexp.MustCompile(`Streamed in party marker id \d+\. TrackedEntityId: (\d{1,20})`)
	reGeid         = regexp.MustCompile(`(?:<AccountLoginCharacterStatus_Character> .* geid (\d{1,20}) |playerGEID=(\d{1,20}))`)
	reHandle       = regexp.MustCompile(`(?:User Login Success - Handle|Fully authenticated : handle)\[([^\]]+)\]`) // 4.x | 5.0
	reContract     = regexp.MustCompile(`Added notification "Contract ([A-Za-z]+(?: [A-Za-z]+)?): +(.+?):? *" \[\d+\].*MissionId: \[([0-9a-fA-F-]+)\]`)
	reEndMission   = regexp.MustCompile(`<EndMission> Ending mission for player\. MissionId\[([0-9a-fA-F-]+)\].*?CompletionType\[(\w+)\]`)
	reChannel      = regexp.MustCompile(`You have (?:joined|left the) channel '(.+) : ([^' ]+)'`) // ship names can hold an apostrophe (Grey's Shiv)
	reMarkup       = regexp.MustCompile(`</?[A-Za-z]+[0-9]*>`)                                    // the game's text styling, e.g. <EM4>[100 Rep]</EM4>
	reStamp        = regexp.MustCompile(`^<(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)>`)
	reNotification = regexp.MustCompile(`Added notification "([^"]*)"`)
	reObjective    = regexp.MustCompile(`Added notification "New Objective: +(.+?):? *" \[\d+\].*?MissionId: \[([0-9a-fA-F-]+)\](?:, ObjectiveId: \[([^\]]*)\])?`)
	reDeliver      = regexp.MustCompile(`Added notification "[^"]*?Deliver (\d+)/(\d+) SCU of (.+?) to (.+?):? *" \[\d+\].*?MissionId: \[([0-9a-fA-F-]+)\](?:, ObjectiveId: \[([^\]]*)\])?`)
	reJurisdiction = regexp.MustCompile(`^Entered (.+?) Jurisdiction`)
	reLocation     = regexp.MustCompile(`requested inventory for Location\[([A-Za-z0-9_]+)\]`)
	reInvLocation  = regexp.MustCompile(`Landing \[(\d+)\] -> \[(\d+)\]\. Location \[(\d+)\] -> \[(\d+)\]`)
	reQTSelected   = regexp.MustCompile(`has selected point ([A-Za-z0-9_\-]+) as their destination`)
	reTerrain      = regexp.MustCompile(`<InvalidateAllTerrainCells> Planet ([A-Za-z0-9_]+) invalidated`)
	reCells        = regexp.MustCompile(`planet cells:\s+\d+ \[\s*(\d+)\] meshes:.*name: ([A-Za-z0-9_]+)`)
	reJPPair       = regexp.MustCompile(`^(?:LOC_)?RR_JP_([A-Z][a-z]+)([A-Z][a-z]+)`)
	reJPStation    = regexp.MustCompile(`(?i)rs_(?:ext|entry|comm)_([a-z]+)[-_]([a-z]+)_jp`)
	reTransition   = regexp.MustCompile(`Transitioning from zone \S+ in (\w+) to zone \S+ in (\w+)`)
	reStantonCode  = regexp.MustCompile(`(?i)stanton[_ ]?([1-4])([a-d])?`)
	rePyroCode     = regexp.MustCompile(`(?i)\bpyro[_ ]?([1-6])([a-f])?\b`)
	reFatal        = regexp.MustCompile(`<FatalCollision> Fatal Collision occured for vehicle (\S+?)_(\d{6,}) \[Part: ([^,\]]*)(?:.*?after hitting entity: (\S+))?`)
	reVehDestroyed = regexp.MustCompile(`<Vehicle Destroyed> Vehicle '([^']*)' \[(\d+)\] class '([^']*)' \(owner player \[(\d+)\], driver \[(\d+)\]\) destroyed: reason \[(\w+)\] level \[(\d)\] -> \[(\d)\].*?killer '([^']*)' \[(\d+)\]`)
	reAttach       = regexp.MustCompile(`<AttachmentReceived> Player\[([^\]]*)\] Attachment\[[^,\]]*, ([^,\]]+), (\d+)\][^\n]*?Port\[([^\]]+)\]`)
	reInjury       = regexp.MustCompile(`Added notification "(Minor|Moderate|Severe|No) Injury Detected - (Head|Torso|Left arm|Right arm|Left leg|Right leg) - Tier (\d)`)
	reMedBed       = regexp.MustCompile(`<MED BED HEAL> Actor: (\S+).*?Perform surgery event Success.*?head: (\w+) torso: (\w+) leftArm: (\w+) rightArm: (\w+) leftLeg: (\w+) rightLeg: (\w+)`)
	reRefDone      = regexp.MustCompile(`Added notification "(A|\d+) Refinery Work Orders? (?:has|have) been Completed at (.+?):? *" \[`)
	reDrove        = regexp.MustCompile(`Local client node \[(\d+)\] releasing control token for '([^']+)' \[(\d+)\]`)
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

// placeID is what one of the game's location ids means. 5.0 no longer
// writes location names when you fly around, only ids in "is changing
// location. Landing [a] -> [b]. Location [c] -> [d]" (4.x followed each one
// with "requested inventory for Location[<name>]"; 5.0 only does that when you
// open your inventory). The ids haven't changed since at least November 2026
// (KinaImma's logs of 11-26, 12-19, 12-23 and 12-24).
// Gateways: To is where its jump point leads. Space: the system's open space.
type placeID struct{ System, To string }

var placeIDs = map[string]placeID{
	// jump gate stations (the landing area, and the zone around it you fly through first)
	"639835600": {"Pyro", "Stanton"}, "3273347588": {"Pyro", "Stanton"}, // Stanton Gateway in Pyro
	"1547955914": {"Stanton", "Pyro"}, "694522860": {"Stanton", "Pyro"}, // Pyro Gateway in Stanton
	"3503445867": {"Pyro", "Nyx"}, "125532322": {"Pyro", "Nyx"}, // Nyx Gateway in Pyro
	"3978634644": {"Nyx", "Pyro"}, "48919369": {"Nyx", "Pyro"}, // Pyro Gateway in Nyx
	"3335971174": {"Stanton", "Nyx"}, "1022018936": {"Stanton", "Nyx"}, // Nyx Gateway in Stanton (RR_JP_StantonMagnus)
	"141810852": {"Nyx", "Stanton"}, "1037384677": {"Nyx", "Stanton"}, // Stanton Gateway in Nyx (RR_JP_NyxCastra)
	// each system's open space
	"1902223495": {"Stanton", ""}, "3184339241": {"Pyro", ""}, "2627827560": {"Nyx", ""},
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
// (12-26) A place on or around a planet or moon (an outpost, a mining base) that the rules below only get as far as
// the planet for takes the game's own name for that star map record: AsteroidCluster_MiningBase_Stanton1_Medium_01 is
// "Mining Base #IGB-FXW", not "Hurston". Cities, stations, rest stops and jump points keep the rules' names.
func placeFromName(name string) (system, body, btype string, ok bool) {
	system, body, btype, ok = placeFromRules(name)
	if ok && body != "" && btype != "planet" && btype != "moon" && !rawRuleName(name, body) {
		return
	}
	if nm := starMapName(name); nm != "" && nm != body {
		bt := btype
		if bt == "" || bt == "planet" || bt == "moon" {
			bt = "outpost"
			if reSmStation.MatchString(strings.ToLower(name)) {
				bt = "station"
			}
		}
		return system, nm, bt, true
	}
	return
}

// rawRuleName: a name the rules only made up from the record's own name (Nyx_Kaboos_001 → "Kaboos_001",
// RR_Stan-Pyro_JP1_Clinic → "stan-pyro-jp1-clinic rest stop", a gateway with no system: "Jump point")
func rawRuleName(name, body string) bool {
	return strings.Contains(body, "_") || strings.HasSuffix(body, " rest stop") || strings.HasPrefix(body, "Pyro station ") ||
		body == "Jump point" || strings.HasPrefix(strings.ToLower(name), "nyx_") ||
		strings.HasPrefix(strings.ToLower(name), "jumppoint_") && strings.Count(name, "_") >= 3 // a place at the jump point: INS Jericho
}

func placeFromRules(name string) (system, body, btype string, ok bool) {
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
		if nm := stationName("RR_" + code); nm != "" { // the game's own name: Checkmate, Ruin Station (placenames.go)
			return "Pyro", nm, "station", true
		}
		return "Pyro", "Pyro station " + strings.ReplaceAll(code, "_", "-"), "station", true
	case strings.HasPrefix(low, "rr_") || strings.HasPrefix(low, "loc_rr_"):
		parts := strings.Split(strings.TrimPrefix(n, "LOC_"), "_") // RR_HUR_LEO | RR_HUR_L2 | RR_S1_L2
		if len(parts) >= 3 {
			if p, ok := leoCodes[strings.ToUpper(parts[1])]; ok {
				if strings.EqualFold(parts[2], "LEO") {
					return "Stanton", leoStations[strings.ToUpper(parts[1])] + " (" + p + ")", "station", true // orbital station above the planet
				}
				if nm := stationName("RR_" + parts[1] + "_" + parts[2]); nm != "" { // CRU-L1 Ambitious Dream Station
					return "Stanton", nm, "lagrange", true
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
	// (12-26) a star map record no rule knows (Game.log called People's Service Station Theta
	// "AsteroidClusterBase_Nyx_Social_Keeger_003"): its system from the name; placeFromName names it
	if starMapName(n) != "" {
		for _, k := range []string{"stanton", "pyro", "nyx"} {
			if strings.Contains(low, k) {
				return titleSystem(k), "", "", true
			}
		}
		return "", "", "", true
	}
	if strings.Contains(low, "pyro") {
		return "Pyro", "", "", true
	}
	return "", "", "", false
}

var reSmStation = regexp.MustCompile(`station|social|base|hospital|clinic|^rr_|_rr_`)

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
		strings.Contains(line, `Added notification "You have joined channel`) ||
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
	where := ""
	if s.BodyType == "station" || s.BodyType == "city" || s.BodyType == "outpost" {
		where = s.Body
	}
	s.Contracts = append(s.Contracts, glContract{ID: id, Title: title, State: state, At: at, Where: where})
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

// objective records a contract objective under its contract (created if the accept line was missed), one entry per
// objective id (a hauling objective's text changes as SCU is delivered: the newest text is kept)
func (s *glState) objective(at int64, id, obj, text string) {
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
	text = cleanTitle(text)
	for i := range c.Objs {
		if (obj != "" && c.Objs[i].ID == obj) || (obj == "" && c.Objs[i].Text == text) {
			c.Objs[i].Text, c.Objs[i].At = text, at
			return
		}
	}
	c.Objs = append(c.Objs, glObj{obj, text, at})
	if len(c.Objs) > 20 {
		c.Objs = c.Objs[len(c.Objs)-20:]
	}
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

// vehicleLine reads the ship-destroyed lines: kills (you destroyed someone else's ship, or an NPC's) and your own wreck.
func (s *glState) vehicleLine(line string) {
	at := lineTime(line)
	if m := reDrove.FindStringSubmatch(line); m != nil {
		s.myID, s.drove, s.droveAt = m[1], m[3], at
		return
	}
	if m := reFatal.FindStringSubmatch(line); m != nil {
		hit := m[4]
		if strings.EqualFold(hit, "UNKNOWN") {
			hit = ""
		}
		s.fatal = glWreck{At: at, ID: m[2], Class: m[1], Part: strings.TrimSpace(m[3]), Hit: hit}
		return
	}
	m := reVehDestroyed.FindStringSubmatch(line)
	if m == nil {
		return
	}
	id, class, owner, reason, killer, killerID := m[2], m[3], m[4], m[6], m[9], m[10]
	from, _ := strconv.Atoi(m[7])
	level, _ := strconv.Atoi(m[8])
	you := s.Handle != "" && strings.EqualFold(killer, s.Handle)
	if you && killerID != "0" {
		s.myID = killerID
	}
	mine := (s.myID != "" && owner == s.myID) || (id == s.drove && at-s.droveAt < 15000)
	if mine {
		w := &glWreck{At: at, ID: id, Class: class, Reason: reason, Level: level}
		w.Self = you || killerID == id || killer == "none" || killerID == "0"
		if !w.Self && killer != "" && !strings.HasPrefix(killer, class) {
			w.Killer = killer
		}
		if s.fatal.ID == id && at-s.fatal.At < 10000 {
			w.Part, w.Hit = s.fatal.Part, s.fatal.Hit
		}
		if w.Hit != "" && killer == w.Hit { // a collision "killer" is the thing you hit (KinaImma's hangar door, 12-19), not a player
			w.Killer, w.Self = "", true
		}
		if s.Wreck != nil && s.Wreck.ID == id && w.Part == "" { // 0 → 1 → 2: keep what the first line knew
			w.Part, w.Hit = s.Wreck.Part, s.Wreck.Hit
		}
		s.Wreck = w
		s.event(at, map[bool]string{true: "Ship destroyed", false: "Ship disabled"}[level >= 2]+" · "+strings.ToLower(reason))
		return
	}
	if !you || (reason != "Combat" && reason != "Collision") || (s.myID != "" && owner == s.myID) {
		return
	}
	for i := range s.Kills { // the same ship again (disabled, then destroyed): one kill
		if k := &s.Kills[i]; k.id == id && k.Level < level && from > 0 {
			k.Level, k.At = level, at
			return
		}
	}
	s.Kills = append(s.Kills, glKill{At: at, Class: class, Reason: reason, Level: level, NPC: owner == "0", id: id})
	if len(s.Kills) > 100 {
		s.Kills = s.Kills[len(s.Kills)-100:]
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
	if s.partyPend != "" { // (12-24) the notice's second line: "party: " [n] to queue"
		kind := s.partyPend
		s.partyPend = ""
		if rePartyNew2.MatchString(line) {
			s.addParty(partyJoin{Kind: kind, At: lineTime(line)})
			return
		}
	}
	if strings.Contains(line, `Added notification "You have `) {
		if m := rePartyNew.FindStringSubmatch(strings.TrimRight(line, " \r")); m != nil {
			if m[2] != "" {
				s.addParty(partyJoin{Kind: m[1], At: lineTime(line)})
			} else {
				s.partyPend = m[1]
			}
			return
		}
	}
	if strings.Contains(line, "Streamed in party marker") { // a member's player id, right after the party forms
		if m := rePartyMarker.FindStringSubmatch(line); m != nil && len(s.PartyJoins) > 0 {
			p := &s.PartyJoins[len(s.PartyJoins)-1]
			if p.Kind != "" && lineTime(line)-p.At < 15000 && len(p.Geids) < 30 && !slices.Contains(p.Geids, m[1]) {
				p.Geids = append(p.Geids, m[1])
			}
		}
		return
	}
	if strings.Contains(line, "geid ") || strings.Contains(line, "playerGEID=") {
		if m := reGeid.FindStringSubmatch(line); m != nil {
			s.Geid = m[1] + m[2]
		}
	}
	if strings.Contains(line, "has joined the party.") {
		// each notification is logged five times; only the "to queue" line counts (verified on KinaImma's logs)
		if m := reParty.FindStringSubmatch(line); m != nil {
			s.addParty(partyJoin{Handle: m[1], At: lineTime(line)})
		}
		return
	}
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
	if strings.Contains(line, "<FatalCollision>") || strings.Contains(line, "<Vehicle Destroyed>") || strings.Contains(line, "releasing control token") {
		s.vehicleLine(line)
		return
	}
	if strings.Contains(line, "User Login Success") || strings.Contains(line, "Fully authenticated") {
		if m := reHandle.FindStringSubmatch(line); m != nil {
			s.Handle = m[1]
		}
		return
	}
	if strings.Contains(line, "<AttachmentReceived>") {
		s.attach(line)
		return
	}
	if strings.Contains(line, "<MED BED HEAL>") {
		s.medBed(line)
		return
	}
	if strings.Contains(line, "OnRefineryRequest> Sending SShopRefineryRequest") {
		place := s.Body
		if s.BodyType == "space" || s.BodyType == "jumppoint" || s.BodyType == "planet" || s.BodyType == "moon" {
			place = "" // not a station: let the tracker ask
		}
		s.refinery(glRefinery{At: lineTime(line), Kind: "submit", Place: place})
		return
	}
	if strings.Contains(line, "Refinery Work Order") && strings.Contains(line, "Added notification") {
		if m := reRefDone.FindStringSubmatch(line); m != nil {
			n := 1
			if m[1] != "A" {
				n, _ = strconv.Atoi(m[1])
			}
			s.refinery(glRefinery{At: lineTime(line), Kind: "done", Place: strings.TrimSpace(m[2]), Count: max(n, 1)})
		}
		return
	}
	if strings.Contains(line, "Injury Detected - ") && strings.Contains(line, "Added notification") {
		s.injury(line)
		return
	}
	// (12-27, KinaImma: a suicide left the injuries on) dying clears every injury. The game writes your gear down for
	// item recovery when you die, a line per item
	if strings.Contains(line, "PopulateItemPortForItemRecoveryEntitlement") {
		s.died(lineTime(line))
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
		if m := reInvLocation.FindStringSubmatch(line); m != nil {
			s.placeByID(at, m[1], m[2], m[4])
		}
		return
	}
	if strings.Contains(line, `Added notification "You have joined channel`) {
		if m := reChannel.FindStringSubmatch(line); m != nil {
			s.channel(at, m[1], m[2], true)
		}
		return
	}
	if strings.Contains(line, `Added notification "You have left the channel`) && strings.Contains(line, " : ") {
		// left a ship's channel ("<ship> : <owner>"): got out, so no jump now
		if m := reChannel.FindStringSubmatch(line); m != nil {
			s.channel(at, m[1], m[2], false)
		}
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
	if strings.Contains(line, `Added notification "New Objective: `) {
		if m := reObjective.FindStringSubmatch(line); m != nil {
			s.objective(at, strings.ToLower(m[2]), m[3], strings.TrimSpace(m[1]))
		}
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
					// Pyro is ungoverned, and so are Nyx and the space around Stanton's gateways:
					// it only stands for Pyro when nothing better is known
					if s.System == "" || s.System == "Stanton" && s.BodyType != "jumppoint" && !s.Tunnel && at-s.TunnelEndAt > 5*60*1000 {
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
	idPastDelay   = 10 * 1000      // the same in 5.0, counted from reaching the gateway's area (seen: 16, 43 and 73 s before the tunnel)
	jumpArmLife   = 45 * 60 * 1000 // a jump-point station visit stays "armed" this long
)

// placeByID reads 5.0's location ids: the system you're in, a jump gate
// station's area (which arms the jump guess, like RR_JP_ names did in 4.x)
// and its open space. Unknown ids say nothing.
func (s *glState) placeByID(at int64, landFrom, landTo, loc string) {
	if p, ok := placeIDs[landTo]; ok && p.To != "" && landTo != landFrom {
		s.setPlace(p.System, "Jump point ("+p.To+")", "jumppoint")
		s.Area = "deepspace"
		wasArmed := s.JumpArmedAt
		s.jumpByID = true
		s.armPair(at, p.System, p.To)
		if s.JumpArmedAt > 0 && wasArmed == 0 {
			s.event(at, "At the "+p.To+" gateway")
		}
		return
	}
	p, ok := placeIDs[loc]
	if !ok {
		return
	}
	if p.System == s.System {
		// (12-25) leaving a gateway's area for the same system's open space: you're not at the jump point any more
		// (it stayed "Jump point (Pyro)" all the way to Cellin, as 5.0 logs nothing more until the next landing area)
		if p.To == "" && s.BodyType == "jumppoint" {
			s.Body, s.BodyType, s.Area = "", "space", "deepspace"
		}
		return
	}
	if p.To != "" {
		s.setPlace(p.System, "Jump point ("+p.To+")", "jumppoint")
		s.Area = "deepspace"
	} else {
		s.setPlace(p.System, "", "")
		s.Body, s.BodyType, s.Area = "", "space", "deepspace"
	}
	s.event(at, "In "+p.System)
}

// armJump notes a stop at a jump-point station on the departure side. The
// station on the far side of a jump you just made doesn't arm, so lingering
// there after arriving isn't mistaken for another jump.
func (s *glState) armJump(at int64, loc string) {
	from, to, ok := jpPair(loc)
	if !ok {
		s.JumpArmedAt = 0
		return
	}
	s.jumpByID = false
	s.armPair(at, from, to)
}

func (s *glState) armPair(at int64, from, to string) {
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
	delay := int64(flyPastDelay)
	if s.jumpByID {
		delay = idPastDelay
	}
	if s.LeftArmisticeAt <= s.JumpArmedAt && start-s.JumpArmedAt < delay {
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
// channel keeps the list of ship channels you're in: joined adds it (newest last), left drops it. At most 8.
func (s *glState) channel(at int64, ship, owner string, joined bool) {
	ship, owner = strings.TrimSpace(ship), strings.TrimSpace(owner)
	if ship == "" || owner == "" || len(ship) > 80 || len(owner) > 40 {
		return
	}
	out := s.Channels[:0:0]
	for _, c := range s.Channels {
		if !(strings.EqualFold(c.Ship, ship) && strings.EqualFold(c.Owner, owner)) {
			out = append(out, c)
		}
	}
	if joined {
		out = append(out, glChannel{Ship: ship, Owner: owner, At: at})
	}
	if len(out) > 8 {
		out = out[len(out)-8:]
	}
	s.Channels = out
}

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
		g.path, g.offset, g.partial, g.head = "", 0, "", nil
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
	t := time.NewTicker(200 * time.Millisecond) // (12-27) 500: a draw or holster showed up to a second late on top of the page's own wait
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

// Limits on one read (stress test 12-20): a log with no newlines would otherwise be read and held whole.
const (
	glPollMax    = 32 << 20 // read per poll; the rest comes on the next ones
	glPartialMax = 1 << 20  // an unfinished line longer than this is dropped
)

func (g *gameLog) poll() {
	g.pollMu.Lock() // (stress test 12-20: the loop and POST /api/gamelog polled at once → events and party pop-ups twice)
	defer g.pollMu.Unlock()
	g.mu.Lock()
	path := g.path
	if path == "" || time.Since(g.lastFound) > 30*time.Second {
		if p := g.locate(); p != "" && p != path {
			path, g.path, g.offset, g.partial, g.st, g.head = p, p, 0, "", glState{}, nil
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
	if g.path != path || g.offset != offset {
		return // the path was changed (setEnabled) while the file was opened: the next poll reads the new one
	}
	g.err = ""
	// (12-21 drill) a new game session rewrites the log. Checking only for a shorter file missed it when the new log
	// had already grown past the old offset (reading turned off and on again across a game restart): the new session
	// was read from its middle, on top of the old session's state, and the location and ship were silently wrong.
	head := make([]byte, 512)
	n, _ := f.ReadAt(head, 0)
	head = head[:n]
	k := min(len(head), len(g.head))
	if st.Size() < offset || (offset > 0 && !bytes.Equal(head[:k], g.head[:k])) {
		offset, g.partial, g.st = 0, "", glState{}
	}
	g.head = head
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
	r := bufio.NewReaderSize(io.LimitReader(f, glPollMax), int(bs))
	for {
		chunk, err := r.ReadString('\n')
		offset += int64(len(chunk))
		if err != nil {
			g.partial += chunk // incomplete last line; finish it next time
			if len(g.partial) > glPartialMax {
				g.partial = ""
			}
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
	if h := g.st.Handle; h != g.last && validHandle(h) {
		g.last = h
		if g.keep != "" {
			_ = writeFileAtomic(g.keep, []byte(h), false)
		}
	}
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
	if r.URL.Query().Get("part") == "foot" { // (12-27) On foot's quick poll: only what the figure shows (a draw or holster, injuries)
		writeJSON(w, map[string]any{"enabled": g.enabled, "gear": g.st.Gear, "inj": g.st.Inj, "diedAt": g.st.DiedAt})
		return
	}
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

// ---------------------------------------------------------------- on foot (Interlink)

// footPorts: the player's own ports Interlink shows. Weapon parts (magazines, optics…) and the body's own pieces (hair,
// eyes, mobiGlas) land on other ports and are ignored.
var footPorts = map[string]bool{
	"Armor_Helmet": true, "Armor_Torso": true, "Armor_Arms": true, "Armor_Legs": true, "Armor_Undersuit": true, "backpack": true,
	"helmethook_attach": true, "weapon_attach_hand_right": true, "weapon_attach_hand_left": true,
	"wep_stocked_2": true, "wep_stocked_3": true, "wep_sidearm": true, "utility_attach_1": true, "utility_attach_2": true,
	"medPen_attach_1": true, "medPen_attach_2": true, "oxyPen_attach_1": true, "oxyPen_attach_2": true,
	"grenade_attach_1": true, "grenade_attach_2": true, "grenade_attach_3": true, "grenade_attach_4": true,
	"Head_ItemPort": true, // the face: tells a female character (the hologram's body)
}

// attach: an item arrived on one of your ports. The game logs only arrivals, so an item that moves (drawn, holstered,
// stowed) is taken off its old port here; a port holds one item.
func (s *glState) attach(line string) {
	m := reAttach.FindStringSubmatch(line)
	if m == nil || (s.Handle != "" && !strings.EqualFold(m[1], s.Handle)) {
		return
	}
	class, id, port := strings.ToLower(m[2]), m[3], m[4]
	for p, g := range s.Gear {
		if g.ID == id {
			delete(s.Gear, p)
		}
	}
	if !footPorts[port] {
		return
	}
	if s.Gear == nil {
		s.Gear = map[string]glGear{}
	}
	s.Gear[port] = glGear{Class: class, ID: id, At: lineTime(line)}
}

var injPart = map[string]int{"Head": 0, "Torso": 1, "Left arm": 2, "Right arm": 3, "Left leg": 4, "Right leg": 5}

// injury: the HUD's injury notice; a new notice for a part replaces its severity. (English game text for now.)
func (s *glState) injury(line string) {
	m := reInjury.FindStringSubmatch(line)
	if m == nil {
		return
	}
	sev := map[string]int{"Minor": 1, "Moderate": 2, "Severe": 3}[m[1]]
	tier, _ := strconv.Atoi(m[3])
	if sev == 0 {
		tier = 0
	}
	at := lineTime(line)
	i := injPart[m[2]]
	if s.Inj[i].Sev == sev && at-s.Inj[i].At < 3000 {
		return // the same notice repeated
	}
	s.Inj[i] = glInj{Sev: sev, Tier: tier, At: at}
	if sev > 0 {
		s.event(at, fmt.Sprintf("%s injury · %s", m[1], strings.ToLower(m[2])))
	}
}

// died: you died; injuries go (the many recovery lines of one death count once)
func (s *glState) died(at int64) {
	if at-s.DiedAt < 30000 && at >= s.DiedAt {
		return
	}
	s.DiedAt = at
	for i := range s.Inj {
		s.Inj[i] = glInj{At: at}
	}
	s.event(at, "You died")
}

// medBed: a med bed fixed the parts it names (true)
func (s *glState) medBed(line string) {
	m := reMedBed.FindStringSubmatch(line)
	if m == nil || (s.Handle != "" && !strings.EqualFold(m[1], s.Handle)) {
		return
	}
	at, healed := lineTime(line), []string{}
	for i, name := range []string{"head", "torso", "left arm", "right arm", "left leg", "right leg"} {
		if m[2+i] == "true" && s.Inj[i].Sev > 0 {
			s.Inj[i] = glInj{At: at}
			healed = append(healed, name)
		}
	}
	if len(healed) > 0 {
		s.event(at, "Healed: "+strings.Join(healed, ", "))
	}
}

type partyJoin struct {
	N      int64
	Handle string
	At     int64    // log time, ms
	Kind   string   // (12-24) "" a named join; "created" / "joined": a party made by an invite (no names)
	Geids  []string // with Kind: the members' player ids from the party markers
}

func (s *glState) addParty(p partyJoin) {
	s.partyN++
	p.N = s.partyN
	s.PartyJoins = append(s.PartyJoins, p)
	if len(s.PartyJoins) > 20 {
		s.PartyJoins = s.PartyJoins[len(s.PartyJoins)-20:]
	}
}

// myGeid (12-24): my player id, from the login lines ("" until seen)
func (g *gameLog) myGeid() string { g.mu.Lock(); defer g.mu.Unlock(); return g.st.Geid }

// partySince: party joins after n (FrontierNav's party pop-ups), and the newest n
func (g *gameLog) partySince(n int64) ([]partyJoin, int64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	var out []partyJoin
	for _, p := range g.st.PartyJoins {
		if p.N > n {
			p.Geids = slices.Clone(p.Geids)
			out = append(out, p)
		}
	}
	return out, g.st.partyN
}

// myHandle: the RSI handle from the newest login in Game.log, or the last one seen before ("" if never). (12-21,
// KinaImma) it's the player's name everywhere in Ether Link and can't be changed: signed into someone else's RSI
// account, it's theirs, and FrontierNav's verified badge goes until signed back in.
func (g *gameLog) myHandle() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.st.Handle != "" {
		return g.st.Handle
	}
	return g.last
}

// remember: keep handles in this file (loads the last one)
func (g *gameLog) remember(path string) {
	b, _ := os.ReadFile(path)
	g.mu.Lock()
	defer g.mu.Unlock()
	g.keep = path
	if h := strings.TrimSpace(string(b)); validHandle(h) {
		g.last = h
	}
}

// validHandle: what an RSI handle can be (FrontierNav takes the same)
func validHandle(h string) bool {
	if len(h) < 2 || len(h) > 60 {
		return false
	}
	for _, r := range h {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

// refinery keeps the session's last 40 work-order lines (the tracker keeps its own list across sessions)
func (s *glState) refinery(r glRefinery) {
	s.Refinery = append(s.Refinery, r)
	if len(s.Refinery) > 40 {
		s.Refinery = s.Refinery[len(s.Refinery)-40:]
	}
}

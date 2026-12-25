// Package fakesc is a stand-in for Star Citizen 5.0's local telemetry API (sc.game.telemetry.v1 over plaintext
// HTTP/2), for tests and for trying the phone's controls without the game: it streams one ship's state and answers
// ListTriggerableActions and TriggerGameAction, changing the ship's state the way the real actions would.
//
// The action names are the game's (Star Citizen's action table); which ones the real game offers, and their
// categories, come from the game at run time, so the list here is only a plausible sample.
package fakesc

import (
	"encoding/binary"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const service = "/sc.game.telemetry.v1.GameTelemetryService/"

type Action struct {
	Name, Category string
	Holdable       bool
}

// Actions: the sample list ListTriggerableActions answers.
var Actions = []Action{
	{"v_flightready", "Flight", false},
	{"v_toggle_landing_system", "Flight", false},
	{"v_vtol_toggle", "Flight", false},
	{"v_ifcs_vector_decoupling_toggle", "Flight", false},
	{"v_ifcs_toggle_gforce_safety", "Flight", false},
	{"v_ifcs_toggle_esp", "Flight", false},
	{"v_ifcs_speed_limiter_toggle", "Flight", false},
	{"v_ifcs_proximity_assist_toggle", "Flight", false},
	{"v_ifcs_gravity_compensation_toggle", "Flight", false},
	{"v_master_mode_set_nav", "Flight", false},
	{"v_master_mode_set_scm", "Flight", false},
	{"v_master_mode_cycle", "Flight", false},
	{"v_toggle_quantum_mode", "Quantum", false},
	{"v_toggle_qdrive_engagement", "Quantum", true},
	{"v_atc_request_landing", "Flight", false},
	{"v_power_toggle", "Power", false},
	{"v_power_toggle_thrusters", "Power", false},
	{"v_power_toggle_shields", "Power", false},
	{"v_power_toggle_weapons", "Power", false},
	{"v_lights", "Systems", false},
	{"v_toggle_all_doors", "Systems", false},
	{"v_toggle_all_doorlocks", "Systems", false},
	{"v_horn", "Systems", true},
	{"v_weapon_countermeasure_decoy_launch", "Combat", false},
	{"v_weapon_countermeasure_noise_launch", "Combat", false},
	{"v_invoke_ping", "Combat", false},
	{"v_self_destruct", "Emergency", true},
	{"v_eject", "Emergency", false},
	// 5.0.205's own names for the Interlink switches (set on / off)
	{"v_power_set_on", "spaceship_power", false},
	{"v_power_set_off", "spaceship_power", false},
	{"v_power_set_weapons_on", "spaceship_power", false},
	{"v_power_set_weapons_off", "spaceship_power", false},
	{"v_power_set_thrusters_on", "spaceship_power", false},
	{"v_power_set_thrusters_off", "spaceship_power", false},
	{"v_power_set_shields_on", "spaceship_power", false},
	{"v_power_set_shields_off", "spaceship_power", false},
	{"v_lights_on", "lights_controller", false},
	{"v_lights_off", "lights_controller", false},
	{"v_vtol_on", "spaceship_movement", false},
	{"v_vtol_off", "spaceship_movement", false},
	{"v_ifcs_vector_decoupling_on", "spaceship_movement", false},
	{"v_ifcs_vector_decoupling_off", "spaceship_movement", false},
	{"v_ifcs_gsafe_on", "spaceship_movement", false},
	{"v_ifcs_gsafe_off", "spaceship_movement", false},
	{"v_deploy_landing_system", "spaceship_movement", false},
	{"v_retract_landing_system", "spaceship_movement", false},
	{"v_open_all_doors", "seat_general", false},
	{"v_close_all_doors", "seat_general", false},
	{"v_lock_all_doors", "seat_general", false},
	{"v_unlock_all_doors", "seat_general", false},
	// the MFD switches (5.0.205 names)
	{"v_ifcs_gravity_compensation_on", "spaceship_movement", false},
	{"v_ifcs_gravity_compensation_off", "spaceship_movement", false},
	{"v_ifcs_proximity_assist_on", "spaceship_movement", false},
	{"v_ifcs_proximity_assist_off", "spaceship_movement", false},
	{"v_ifcs_speed_limiter_on", "spaceship_movement", false},
	{"v_ifcs_speed_limiter_off", "spaceship_movement", false},
	{"v_ifcs_stability_on", "spaceship_movement", false},
	{"v_ifcs_stability_off", "spaceship_movement", false},
	{"v_ifcs_wind_compensation_on", "spaceship_movement", false},
	{"v_ifcs_wind_compensation_off", "spaceship_movement", false},
	{"v_light_amplification_on", "spaceship_hud", false},
	{"v_light_amplification_off", "spaceship_hud", false},
	{"v_flight_advanced_hud_on", "spaceship_hud", false},
	{"v_flight_advanced_hud_off", "spaceship_hud", false},
	{"v_weapon_gimbals_state_set_locked", "spaceship_weapons", false},
	{"v_weapon_gimbals_state_set_unlocked", "spaceship_weapons", false},
	{"v_weapon_pip_fade_on", "spaceship_weapons", false},
	{"v_weapon_pip_fade_off", "spaceship_weapons", false},
	{"v_weapon_staggered_fire_on", "spaceship_weapons", false},
	{"v_weapon_staggered_fire_off", "spaceship_weapons", false},
	{"v_weapon_pip_prec_line_on", "spaceship_weapons", false},
	{"v_weapon_pip_prec_line_off", "spaceship_weapons", false},
	{"v_weapon_pip_set_lead", "spaceship_weapons", false},
	{"v_weapon_pip_set_lag", "spaceship_weapons", false},
	{"v_weapon_pip_combination_type_set_single", "spaceship_weapons", false},
	{"v_weapon_pip_combination_type_set_combined_weapon_group", "spaceship_weapons", false},
	{"v_set_flight_mode", "seat_general", false},
	{"v_set_guns_mode", "seat_general", false},
	{"v_set_quantum_mode", "seat_general", false},
	{"v_set_scan_mode", "seat_general", false},
	{"v_set_mining_mode", "seat_general", false},
	{"v_set_salvage_mode", "seat_general", false},
}

// Game: the fake game's state.
type Game struct {
	mu            sync.Mutex
	Seated        bool // false: MAP_INACTIVE for every action (set before Serve, then SetSeated)
	NoActions     bool // a 4.x game: the action calls are UNIMPLEMENTED (set before Serve)
	lights        bool
	doorsOpen     bool
	doorsLocked   bool
	landed        bool
	gearDown      bool
	gearAt        time.Time // when the gear last started moving
	power         [9]bool   // VehiclePowerState, in field order
	coupled       bool
	gsafe, esp    bool
	limiter       bool
	prox, gcomp   bool
	stab, wind    bool
	lamp, ahud    bool
	wset          [8]bool // WeaponsSettings fields 1..8 (precision lines 3, staggered 4, lag 5, single 6, fading 7, gimbals locked 8)
	opMode        int     // ActorOperatorMode: 2 flight, 3 guns, 6 scan, 7 mining, 8 quantum, 11 salvage
	mode          int     // 1 nav, 2 scm
	spooled       bool
	quantum       bool
	recent        []time.Time
	triggered     []string // every action run, as "name" or "name:holdms"
	selfDestruct  time.Time
	decoys, noise int
	// the ship (set before Serve): class name as the game sends it (EL3's ship id), name, maker
	ShipID, ShipName, Maker string
	// dying (for Interlink's death card): Die() sends ACTOR_DOWNED and ACTOR_DEAD, drops the vehicle and your health,
	// and writes the ship-destroyed lines to GameLog if set; respawnAfter later you're back on foot (ACTOR_RESPAWN)
	GameLog      string
	Handle       string
	dead         bool
	deadAt       time.Time
	respawnAfter time.Duration
	events       []int
	Part, Reason string // what Die() writes: the damage part and the reason (default Nose, Collision)
}

// Die: killed in the seat; back on foot after respawn.
func (g *Game) Die(respawn time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.dead {
		return
	}
	g.dead, g.deadAt, g.respawnAfter = true, time.Now(), respawn
	g.events = append(g.events, 6, 4, 2) // downed, leave seat, dead
	if g.GameLog == "" {
		return
	}
	part, reason := g.Part, g.Reason
	if part == "" {
		part = "Nose"
	}
	if reason == "" {
		reason = "Collision"
	}
	ts := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	id, me := "1004192648433", "204698785790"
	cls := g.ShipID
	lines := ""
	if reason == "Collision" {
		lines += "<" + ts + "> [Notice] <FatalCollision> Fatal Collision occured for vehicle " + cls + "_" + id + " [Part: " + part + ", Pos: x: 0, y: 0, z: 0, Zone: test, PlayerPilot: 1] after hitting entity: HangarDoor_XLTop_Rund [Zone: test State: ]. Hit Pos: x: 0\n"
	}
	lines += "<" + ts + "> [Notice] <Vehicle Control Flow> CVehicleMovementBase::ClearDriver: Local client node [" + me + "] releasing control token for '" + cls + "_" + id + "' [" + id + "] [Team_CGP4][Vehicle]\n"
	killer, kid := "HangarDoor_XLTop_Rund", "990913817929"
	if reason == "Combat" {
		killer, kid = "ReikoHeika", "738722981529"
	}
	lines += "<" + ts + "> [Notice] <Vehicle Destroyed> Vehicle '" + cls + "_" + id + "' [" + id + "] class '" + cls + "' (owner player [" + me + "], driver [0]) destroyed: reason [" + reason + "] level [0] -> [2] flags [4066] killer '" + killer + "' [" + kid + "] authority [0] [Team_CGP4][Vehicle]\n"
	if f, err := os.OpenFile(g.GameLog, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o644); err == nil {
		f.WriteString(lines)
		f.Close()
	}
}

// SetSeated: false gets out of the seat (no vehicle in the stream, MAP_INACTIVE for actions).
func (g *Game) SetSeated(on bool) { g.mu.Lock(); g.Seated = on; g.mu.Unlock() }

// Triggered: every action run so far, as "name" or "name:holdms".
func (g *Game) Triggered() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.triggered...)
}

func New() *Game {
	g := &Game{Seated: true, landed: true, gearDown: true, coupled: true, gsafe: true, esp: true, prox: true, gcomp: true, mode: 2,
		stab: true, wind: true, ahud: true, opMode: 2,
		decoys: 8, noise: 6, ShipID: "DRAK_Cutlass_Black", ShipName: "Cutlass Black", Maker: "Drake Interplanetary"}
	for i := range g.power {
		g.power[i] = true
	}
	g.power[2] = false                // weapons off while landed
	g.wset[3], g.wset[7] = true, true // staggered fire on, gimbals locked
	return g
}

// Handler: the gRPC service over HTTP/2 (serve it with unencrypted HTTP/2 on, as Serve does).
func (g *Game) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, ok := strings.CutPrefix(r.URL.Path, service)
		if !ok || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		req, _ := io.ReadAll(io.LimitReader(r.Body, 1<<16))
		var msg []byte
		if len(req) >= 5 {
			msg = req[5:]
		}
		w.Header().Set("Content-Type", "application/grpc")
		w.Header().Set("Trailer", "Grpc-Status, Grpc-Message")
		switch method {
		case "TelemetryStream":
			g.stream(w, r)
		case "ListTriggerableActions", "TriggerGameAction":
			if g.NoActions {
				w.WriteHeader(200)
				w.Header().Set("Grpc-Status", "12")
				w.Header().Set("Grpc-Message", "unknown method")
				return
			}
			var out []byte
			if method == "ListTriggerableActions" {
				out = g.list()
			} else {
				out = g.trigger(msg)
			}
			w.WriteHeader(200)
			_, _ = w.Write(frame(out))
			w.Header().Set("Grpc-Status", "0")
		default:
			w.WriteHeader(200)
			w.Header().Set("Grpc-Status", "12")
		}
	})
}

// Serve listens on addr (127.0.0.1:2942 is the game's) until the listener fails.
func (g *Game) Serve(ln net.Listener) error {
	p := new(http.Protocols)
	p.SetUnencryptedHTTP2(true)
	return (&http.Server{Handler: g.Handler(), Protocols: p}).Serve(ln)
}

func frame(msg []byte) []byte {
	b := make([]byte, 5+len(msg))
	binary.BigEndian.PutUint32(b[1:], uint32(len(msg)))
	copy(b[5:], msg)
	return b
}

func (g *Game) stream(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(200)
	fl, _ := w.(http.Flusher)
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for {
		if _, err := w.Write(frame(g.vehicleFrame())); err != nil {
			return
		}
		if fl != nil {
			fl.Flush()
		}
		select {
		case <-r.Context().Done():
			return
		case <-t.C:
		}
	}
}

// ---------------------------------------------------------------- protobuf encoding

type pb []byte

func (b pb) varint(v uint64) pb {
	for v >= 0x80 {
		b = append(b, byte(v)|0x80)
		v >>= 7
	}
	return append(b, byte(v))
}
func (b pb) tag(f, wt int) pb { return b.varint(uint64(f)<<3 | uint64(wt)) }
func (b pb) str(f int, s string) pb {
	if s == "" {
		return b
	}
	return b.tag(f, 2).varint(uint64(len(s))).raw([]byte(s))
}
func (b pb) raw(x []byte) pb    { return append(b, x...) }
func (b pb) msg(f int, m pb) pb { return b.tag(f, 2).varint(uint64(len(m))).raw(m) }
func (b pb) boolean(f int, v bool) pb {
	if !v {
		return b
	}
	return b.tag(f, 0).varint(1)
}
func (b pb) enum(f, v int) pb { return b.tag(f, 0).varint(uint64(v)) }
func (b pb) float(f int, v float32) pb {
	var x [4]byte
	binary.LittleEndian.PutUint32(x[:], math.Float32bits(v))
	return b.tag(f, 5).raw(x[:])
}

// packed: repeated floats as one packed field's payload
func packed(vals ...float32) pb {
	var b pb
	for _, v := range vals {
		var x [4]byte
		binary.LittleEndian.PutUint32(x[:], math.Float32bits(v))
		b = append(b, x[:]...)
	}
	return b
}
func (b pb) varintField(f int, v uint64) pb { return b.tag(f, 0).varint(v) }
func avail(on bool) pb                      { return pb(nil).boolean(1, on).boolean(2, on) } // enabled: the pilot's setting

// readTrigger: TriggerGameActionRequest's name and hold_ms.
func readTrigger(b []byte) (name string, hold uint64) {
	for len(b) > 0 {
		k, n := binary.Uvarint(b)
		if n <= 0 {
			return
		}
		b = b[n:]
		switch k {
		case 1<<3 | 2:
			l, n := binary.Uvarint(b)
			if n <= 0 || int(l) > len(b)-n {
				return
			}
			name, b = string(b[n:n+int(l)]), b[n+int(l):]
		case 2 << 3:
			v, n := binary.Uvarint(b)
			if n <= 0 {
				return
			}
			hold, b = v, b[n:]
		default:
			return
		}
	}
	return
}

func (g *Game) list() []byte {
	var out pb
	for _, a := range Actions {
		out = out.msg(1, pb(nil).str(1, a.Name).str(2, a.Category).boolean(3, a.Holdable))
	}
	return out
}

const (
	stOK, stUnknown, stMapInactive, stRateLimited, stFailed, stHoldNotAllowed = 1, 2, 3, 4, 5, 6
)

func (g *Game) trigger(msg []byte) []byte {
	name, hold := readTrigger(msg)
	g.mu.Lock()
	defer g.mu.Unlock()
	reply := func(st int, m string) []byte { return pb(nil).enum(1, st).str(2, m) }
	var act *Action
	for i := range Actions {
		if Actions[i].Name == name {
			act = &Actions[i]
		}
	}
	if act == nil {
		return reply(stUnknown, "unknown action "+name)
	}
	if hold > 0 && !act.Holdable {
		return reply(stHoldNotAllowed, "")
	}
	if !g.Seated {
		return reply(stMapInactive, "not in a vehicle seat")
	}
	now := time.Now()
	keep := g.recent[:0]
	for _, t := range g.recent {
		if now.Sub(t) < time.Second {
			keep = append(keep, t)
		}
	}
	g.recent = keep
	if len(g.recent) >= 5 {
		return reply(stRateLimited, "")
	}
	g.recent = append(g.recent, now)
	rec := name
	if hold > 0 {
		rec += ":" + itoa(hold)
	}
	g.triggered = append(g.triggered, rec)
	on := strings.HasSuffix(name, "_on")
	switch name {
	case "v_ifcs_gravity_compensation_on", "v_ifcs_gravity_compensation_off":
		g.gcomp = on
	case "v_ifcs_proximity_assist_on", "v_ifcs_proximity_assist_off":
		g.prox = on
	case "v_ifcs_speed_limiter_on", "v_ifcs_speed_limiter_off":
		g.limiter = on
	case "v_ifcs_stability_on", "v_ifcs_stability_off":
		g.stab = on
	case "v_ifcs_wind_compensation_on", "v_ifcs_wind_compensation_off":
		g.wind = on
	case "v_light_amplification_on", "v_light_amplification_off":
		g.lamp = on
	case "v_flight_advanced_hud_on", "v_flight_advanced_hud_off":
		g.ahud = on
	case "v_weapon_gimbals_state_set_locked", "v_weapon_gimbals_state_set_unlocked":
		g.wset[7] = name == "v_weapon_gimbals_state_set_locked"
	case "v_weapon_pip_fade_on", "v_weapon_pip_fade_off":
		g.wset[6] = on
	case "v_weapon_staggered_fire_on", "v_weapon_staggered_fire_off":
		g.wset[3] = on
	case "v_weapon_pip_prec_line_on", "v_weapon_pip_prec_line_off":
		g.wset[2] = on
	case "v_weapon_pip_set_lead", "v_weapon_pip_set_lag":
		g.wset[4] = name == "v_weapon_pip_set_lag"
	case "v_weapon_pip_combination_type_set_single", "v_weapon_pip_combination_type_set_combined_weapon_group":
		g.wset[5] = name == "v_weapon_pip_combination_type_set_single"
	case "v_set_flight_mode":
		g.opMode = 2
	case "v_set_guns_mode":
		g.opMode = 3
	case "v_set_scan_mode":
		g.opMode = 6
	case "v_set_quantum_mode":
		g.opMode = 8
	case "v_set_mining_mode", "v_set_salvage_mode": // a fighter has neither: the game takes it and nothing changes
	case "v_flightready":
		on := !(g.power[0] && g.spooled)
		for i := range g.power {
			g.power[i] = on
		}
		g.spooled = on
	case "v_toggle_landing_system":
		if g.landed && g.gearDown {
			return reply(stFailed, "can't retract the gear while landed")
		}
		g.gearDown, g.gearAt = !g.gearDown, now
	case "v_vtol_toggle", "v_vtol_on", "v_vtol_off":
		return reply(stFailed, "this ship has no VTOL")
	case "v_power_set_on", "v_power_set_off":
		g.power[0] = name == "v_power_set_on"
	case "v_power_set_thrusters_on", "v_power_set_thrusters_off":
		g.power[1] = name == "v_power_set_thrusters_on"
	case "v_power_set_weapons_on", "v_power_set_weapons_off":
		g.power[2] = name == "v_power_set_weapons_on"
	case "v_power_set_shields_on", "v_power_set_shields_off":
		g.power[7] = name == "v_power_set_shields_on"
		g.power[8] = g.power[7]
	case "v_lights_on", "v_lights_off":
		g.lights = name == "v_lights_on"
	case "v_ifcs_vector_decoupling_on", "v_ifcs_vector_decoupling_off":
		g.coupled = name == "v_ifcs_vector_decoupling_off"
	case "v_ifcs_gsafe_on", "v_ifcs_gsafe_off":
		g.gsafe = name == "v_ifcs_gsafe_on"
	case "v_deploy_landing_system", "v_retract_landing_system":
		down := name == "v_deploy_landing_system"
		if g.landed && !down {
			return reply(stFailed, "can't retract the gear while landed")
		}
		if g.gearDown != down {
			g.gearDown, g.gearAt = down, now
		}
	case "v_open_all_doors", "v_close_all_doors":
		if g.doorsLocked {
			return reply(stFailed, "the doors are locked")
		}
		g.doorsOpen = name == "v_open_all_doors"
	case "v_lock_all_doors", "v_unlock_all_doors":
		g.doorsLocked = name == "v_lock_all_doors"
	case "v_ifcs_vector_decoupling_toggle":
		g.coupled = !g.coupled
	case "v_ifcs_toggle_gforce_safety":
		g.gsafe = !g.gsafe
	case "v_ifcs_toggle_esp":
		g.esp = !g.esp
	case "v_ifcs_speed_limiter_toggle":
		g.limiter = !g.limiter
	case "v_ifcs_proximity_assist_toggle":
		g.prox = !g.prox
	case "v_ifcs_gravity_compensation_toggle":
		g.gcomp = !g.gcomp
	case "v_master_mode_set_nav":
		g.mode = 1
	case "v_master_mode_set_scm":
		g.mode = 2
	case "v_master_mode_cycle":
		g.mode = 3 - g.mode
	case "v_toggle_quantum_mode":
		g.quantum = !g.quantum
	case "v_power_toggle":
		g.power[0] = !g.power[0]
	case "v_power_toggle_thrusters":
		g.power[1] = !g.power[1]
	case "v_power_toggle_shields":
		g.power[7], g.power[8] = !g.power[7], !g.power[7]
	case "v_power_toggle_weapons":
		g.power[2] = !g.power[2]
	case "v_lights":
		g.lights = !g.lights
	case "v_toggle_all_doors":
		if g.doorsLocked {
			return reply(stFailed, "the doors are locked")
		}
		g.doorsOpen = !g.doorsOpen
	case "v_toggle_all_doorlocks":
		g.doorsLocked = !g.doorsLocked
	case "v_atc_request_landing":
		g.landed = !g.landed // stands in for take-off / landing
	case "v_self_destruct":
		g.selfDestruct = now
	case "v_weapon_countermeasure_decoy_launch":
		if g.decoys == 0 {
			return reply(stFailed, "no decoys left")
		}
		g.decoys--
	case "v_weapon_countermeasure_noise_launch":
		if g.noise == 0 {
			return reply(stFailed, "no noise left")
		}
		g.noise--
	}
	return reply(stOK, "")
}

func itoa(v uint64) string {
	if v == 0 {
		return "0"
	}
	var b []byte
	for v > 0 {
		b = append([]byte{byte('0' + v%10)}, b...)
		v /= 10
	}
	return string(b)
}

// TakeOff lifts the ship off the pad (so the gear can be raised).
func (g *Game) TakeOff() { g.mu.Lock(); g.landed = false; g.mu.Unlock() }

func (g *Game) vehicleFrame() []byte {
	g.mu.Lock()
	defer g.mu.Unlock()
	gear := 1 // retracted
	moving := time.Since(g.gearAt) < 1200*time.Millisecond
	switch {
	case g.gearDown && moving:
		gear = 2
	case g.gearDown:
		gear = 3
	case moving:
		gear = 4
	}
	doors := pb(nil).enum(1, map[bool]int{true: 1, false: 2}[g.doorsOpen]).enum(2, map[bool]int{true: 2, false: 1}[g.doorsLocked])
	speed := float32(0)
	if !g.landed {
		speed = 182
	}
	alt, radar, vsi := float32(0), float32(0), float32(0)
	if !g.landed {
		t := float64(time.Now().UnixMilli()%20000) / 20000 * 2 * math.Pi
		alt, radar, vsi = 2450+float32(40*math.Sin(t)), 1180+float32(40*math.Sin(t)), float32(4.2*math.Cos(t))
	}
	heading := float32(291)
	flight := pb(nil).
		msg(1, pb(nil).boolean(1, g.landed).enum(2, gear)).
		msg(2, pb(nil).msg(1, avail(g.coupled)).msg(2, avail(g.esp)).msg(3, avail(g.gcomp)).msg(4, avail(g.gsafe)).
			msg(7, avail(g.limiter)).msg(8, avail(g.prox)).msg(10, avail(g.stab)).msg(11, avail(true)).
			boolean(12, g.ahud).boolean(13, g.ahud).msg(16, avail(g.wind)).boolean(19, g.lamp)).
		msg(3, pb(nil).float(1, speed).float(2, .84).float(3, .62).msg(4, pb(nil).float(1, 1.1).float(2, 9)).
			msg(5, pb(nil).float(2, 0).float(3, 1)).float(6, alt).float(7, radar).float(8, vsi).float(10, heading))
	var power pb
	for i, on := range g.power {
		power = power.boolean(i+1, on)
	}
	health := float32(1)
	if !g.selfDestruct.IsZero() {
		health = float32(math.Max(0, 1-time.Since(g.selfDestruct).Seconds()/20))
	}
	// annunciators: 1 nominal, 2 off, 4 minor, 6 major
	ann := func(ok bool, bad int) int {
		if ok {
			return 1
		}
		return bad
	}
	annun := pb(nil).enum(1, ann(g.power[0], 6)).enum(2, ann(g.power[2], 2)).enum(3, ann(g.power[1], 6)).enum(4, ann(g.power[7], 4)).
		enum(5, 1).enum(6, 1).enum(7, 1).enum(8, ann(!g.landed || g.gearDown, 4)).enum(9, 1).enum(10, 1)
	shields := pb(nil).float(1, 0)
	if g.power[7] {
		faces := packed(1, 1, .78, .92) // front, back, left (port), right (starboard): the order Interlink assumes
		shields = pb(nil).float(1, .92).tag(2, 2).varint(uint64(len(faces))).raw(faces)
	}
	st := pb(nil).str(1, g.ShipName).str(2, g.ShipID).str(3, g.Maker).enum(4, 1).
		boolean(5, g.lights).msg(6, doors).msg(7, annun).msg(8, flight).msg(9, power).
		msg(10, shields).float(11, health).
		msg(12, pb(nil).enum(1, g.mode).boolean(2, g.spooled))
	if g.dead && time.Since(g.deadAt) > g.respawnAfter {
		g.dead, g.Seated = false, false
		g.events = append(g.events, 5) // respawn
	}
	// your health (ActorVitals.health) while alive; the game events, sent once each
	var top pb
	if !g.dead {
		act := pb(nil).msg(1, pb(nil).msg(1, pb(nil).float(1, 100).float(2, 100)))
		if g.Seated {
			act = act.msg(2, pb(nil).enum(1, 3).enum(5, g.opMode)) // seated, and the seat's operator mode
		}
		top = top.msg(6, act)
	}
	if len(g.events) > 0 {
		var ev pb
		for _, e := range g.events {
			ev = ev.msg(1, pb(nil).enum(1, e))
		}
		top = top.msg(5, ev)
		g.events = nil
	}
	if !g.Seated || g.dead {
		return top // on foot (or dead): no vehicle
	}
	var ws pb
	for i, on := range g.wset {
		ws = ws.boolean(i+1, on)
	}
	wf := pb(nil).msg(1, ws).str(3, "ALL GUNS").
		msg(4, pb(nil).str(1, "Size 3 Repeater").boolean(2, g.power[2]).boolean(3, g.power[2])).
		msg(4, pb(nil).str(1, "Size 3 Repeater").boolean(2, g.power[2]).boolean(3, g.power[2])).
		msg(5, pb(nil).enum(1, 1).varintField(2, uint64(g.decoys))).msg(5, pb(nil).enum(1, 2).varintField(2, uint64(g.noise)))
	return top.msg(3, pb(nil).msg(2, st)).msg(4, wf)
}

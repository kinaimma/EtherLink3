// @ts-nocheck
/* The demo: Interlink's own scripted demo (deck.js demoFrame, one 156 s loop in the telemetry API's shape), so the deck
   shows the same flight as Interlink's DEMO. Labelled DEMO on the deck; never sent anywhere. The deck adds a CrimeStat
   that rises on foot, to show the CrimeStat key. */
const DEMO_LEN = 156;
const T0 = Date.now();
const ANN = ["pwr", "wpn", "thr", "shld", "cool", "qdrv", "radr", "prox", "hit", "misl"];
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const wave = (t, p, a = 1) => Math.sin(t / p * Math.PI * 2) * a;
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const smooth = k => k * k * (3 - 2 * k);
export const DEMO_LOC = ["Stanton", "Hurston", "Lorville"];
/* a demo state for /api/deck/state's shape, at second T */
export function demoState(T: number): any {
  const { f } = demoFrame(T);
  f.actor.state.location = { hierarchy: (f.vehicle && (T % DEMO_LEN) > 34 && (T % DEMO_LEN) < 124 ? ["Stanton", "Hurston"] : DEMO_LOC).map((n) => ({ display_name: n })),
    armistice_zone: (T % DEMO_LEN) < 30, jurisdiction: { display_name: "Hurston Dynamics" } };
  return { status: "demo", frame: f, events: [], switches: false, switchesOn: true, log: { handle: "DEMO" } };
}
export function demoFrame(T: number): {f: any, phase: string, ev: string} {
  const t = T % DEMO_LEN, A = "ANNUNCIATOR_STATE_";
  const vit = {health: {current: 100, max: 100}, oxygen: {current: 98, max: 100}, hunger: {current: 71 - T / 60 % 20, max: 100}, thirst: {current: 84 - T / 45 % 25, max: 100},
    body_temperature: {current: 36.6 + wave(T, 40, .15), max: 45}, heart_rate: 72 + wave(T, 47, 4) + wave(T, 13, 1.5), gravity: 1, pressure: 1.0, intoxication_level: 0};
  const env = {external_temperature: 21.3 + wave(T, 70, .6), ambient_radiation_rate: 0, breathable_atmosphere: true};
  const st = {locomotion: "ACTOR_LOCOMOTION_STATE_ON_FOOT", crew_role: "ACTOR_CREW_ROLE_UNSPECIFIED", seat_name: "", uec_balance: 1284650,
    operator_mode: "ACTOR_OPERATOR_MODE_INACTIVE", crime_stat: t < 12 ? 0 : t < 18 ? 1 : 2,
    tracked_contract: {revision: 1, details: {contract_id: "demo", title: "Recover abandoned cargo", giver_name: "Covalex Shipping", current_objective: {text: "Collect cargo containers"},
      objectives_completed: 0, objectives_total: 2, ends_at_unix_ms: T0 + 2 * 3600e3}}};
  const f = {actor: {vitals: vit, environment: env, state: st}, weapons: {}, events: {events: []},
    game: {state: "GAME_STATE_IN_GAME", debug: {fps: 72 + wave(T, 9, 6), frame_time_ms: 1000 / (72 + wave(T, 9, 6)), network: {ping_ms: 38 + wave(T, 17, 4), packet_loss_percent: 0},
      server: {fps: 30 + wave(T, 23, 2), hitch_count: 2}}}};
  const evAt = [];
  if (t < 24){                                   // on foot in Lorville, walking to the hangar
    vit.heart_rate = 74 + wave(T, 31, 4) + (t > 14 ? 14 * smooth(seg(t, 14, 18)) : 0); vit.gravity = 1.0;
    return {f, phase: "foot", ev: t < 1 ? "Demo: on foot in Lorville" : t >= 5 && t < 6 ? "Contract accepted: Recover abandoned cargo" : t >= 10 && t < 11 ? "Arrived at Teasa Spaceport" : t >= 15 && t < 16 ? "Heart rate up: running to the hangar" : t >= 20 && t < 21 ? "Hangar assigned: Hornet F7C" : ""};
  }
  // seated
  st.locomotion = "ACTOR_LOCOMOTION_STATE_SEATED"; st.crew_role = "ACTOR_CREW_ROLE_PILOT"; st.operator_mode = "ACTOR_OPERATOR_MODE_FLIGHT";
  const ground = t >= 138;
  if (ground){                                   // a Cyclone on the surface
    st.seat_name = "Driver";
    const k = t - 138, sp = smooth(seg(k, 0, 5)) * 24 + wave(k, 4, 2);
    f.vehicle = {state: {name: "Cyclone", class_name: "TMBL_Cyclone", manufacturer: "Tumbril", type: "VEHICLE_TYPE_GROUND", lights_enabled: k > 8, health: .71,
      doors: {open_state: "DOOR_OPEN_STATE_CLOSED", lock_state: "DOOR_LOCK_STATE_LOCKED"},
      annunciators: Object.fromEntries(ANN.map(a => [a, A + "NOMINAL"])),
      power: {powerplants: true, engines: true, weapons: true, coolers: true, life_support: true, gravity_generators: false, sensors: true, shield_generators: false, shield_emitters: false},
      flight: {state: {is_landed: true}, instruments: {speed: sp, heading: (268 + k * 2) % 360, altitude: 312, radar_altitude: 1.2, vertical_speed_indicator: wave(k, 3, .4), g_meter: {current: 1 + Math.abs(wave(k, 2.5, .25)), max: 6}, hydrogen_fuel: .83,  atmospheric_density: 1}}}};
    return {f, phase: "ground", ev: k < 1 ? "Now in CYCLONE" : ""};
  }
  st.seat_name = "Pilot";
  const vs = {name: "Hornet F7C", class_name: "ANVL_Hornet_F7C", manufacturer: "Anvil Aerospace", type: "VEHICLE_TYPE_SPACESHIP", lights_enabled: false, health: 1,
    doors: {open_state: "DOOR_OPEN_STATE_CLOSED", lock_state: "DOOR_LOCK_STATE_LOCKED"},
    annunciators: Object.fromEntries(ANN.map(a => [a, A + "NOMINAL"])),
    power: {powerplants: true, engines: true, weapons: true, coolers: true, life_support: true, gravity_generators: true, sensors: true, shield_generators: true, shield_emitters: true},
    shields: {level: 1, faces: [1, 1, 1, 1]}, master_mode: {mode: "VEHICLE_MASTER_MODE_SCM", spooled: true}, flight: {},
    quantum_travel: {state: "QUANTUM_TRAVEL_STATE_IDLE"}};
  f.vehicle = {state: vs};
  const fi = {speed: 0, heading: 214, altitude: 312, radar_altitude: 0, vertical_speed_indicator: 0, g_meter: {current: 1, max: 9}, hydrogen_fuel: .96, quantum_fuel: .82,
    boost: {engaged: false, output: 0, reserves: .92, critical: false}, atmospheric_density: 1};
  const fs = {is_landed: true, gear: "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED", vtol: "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED"};
  const on = a => a ? {enabled: true, active: true} : undefined, set = {ifcs_core: on(true), ifcs_coupled: on(true), ifcs_esp: on(true), ifcs_stability: on(true), ifcs_g_safe: on(true), ifcs_gravity_compensation: on(true),
    ifcs_cruise_mode: on(false), ifcs_speed_limiter: on(false), ifcs_proximity_assist: on(true), ifcs_proximity_assist_landing: on(true), ifcs_command_behaviour: on(false), ifcs_wind_compensation: on(true),
    advanced_hud_enabled_scm: true, advanced_hud_labels: true, course_prediction: true, ifcs_g_safe_disabled_by_boost: true};
  vs.flight = {instruments: fi, state: fs, settings: set};
  f.weapons = {preset_name: "All guns", preset_index: 0, settings: {staggered_fire: true, precision_lines: true, gimbals_locked: true},
    weapons: [1, 2, 3, 4].map(i => ({name: "CF-337 Panther", is_powered: true, ready_to_fire: true, contained_in_preset: true})),
    countermeasures: [{type: "COUNTERMEASURE_TYPE_DECOY", amount: 24}, {type: "COUNTERMEASURE_TYPE_NOISE", amount: 6}]};
  let ev = t < 25 ? "Now in HORNET F7C" : "";
  if (t < 26.5){                                 // sat down in a cold ship: power comes up at 26.5 s, the shields charge after it
    for (const k of Object.keys(vs.power)) vs.power[k] = false;
    for (const k of ANN) vs.annunciators[k] = A + "OFF"; vs.shields = {level: 0, faces: [0, 0, 0, 0]}; }
  else if (t < 31){ const c = smooth(seg(t, 26.8, 31)); vs.shields = {level: c, faces: [c, c, c, c]}; }
  if (t >= 26.5 && t < 27.5) ev = "Power on";
  if (t >= 28 && t < 34){ fs.is_landed = t < 29; fi.altitude = 312 + smooth(seg(t, 29, 34)) * 140; fi.radar_altitude = fi.altitude - 312; fi.vertical_speed_indicator = 26 * Math.sin(seg(t, 29, 34) * Math.PI);
    fs.gear = t < 31 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED" : t < 33 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTING" : "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED"; if (t >= 31 && t < 32) ev = "Gear retracting"; }
  if (t >= 34){ fs.is_landed = false; fs.gear = "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED"; }
  if (t >= 34 && t < 100){                       // climb out, then SCM flight
    const k = t - 34;
    fi.altitude = 452 + smooth(seg(k, 0, 30)) * 47500 + wave(k, 13, 120); fi.radar_altitude = fi.altitude * .96; fi.atmospheric_density = Math.max(0, 1 - fi.altitude / 30000);
    fi.speed = 160 + smooth(seg(k, 0, 6)) * 60 + wave(k, 11, 35); fi.heading = (214 + wave(k, 23, 60) + 360) % 360; fi.vertical_speed_indicator = k < 30 ? 22 + wave(k, 5, 6) : wave(k, 7, 25);
    fi.g_meter.current = 1.2 + Math.abs(wave(k, 4.3, 1.4)); fi.hydrogen_fuel = .96 - k * .0009;
    if (k > 8 && k < 12){ fi.boost.engaged = true; fi.boost.output = .9; fi.boost.reserves = .92 - (k - 8) * .08; fi.speed += 70; fi.g_meter.current += 1.2; }
    else fi.boost.reserves = Math.min(.92, .6 + Math.max(0, k - 12) * .02);
  }
  if (t >= 52 && t < 82){                        // a fight: shield faces take hits, then the hull
    const k = t - 52; vs.annunciators.wpn = A + "NOMINAL";
    const hits = [[1, 0], [2.2, 0], [3.1, 2], [4.5, 0], [6, 3], [7.4, 0], [8.1, 0], [9.5, 2], [11, 1], [12.4, 0], [13, 0], [14.6, 3], [16, 0]];
    const faces = [1, 1, 1, 1];
    for (const [ht, face] of hits) if (k >= ht) faces[face] -= .19;
    const regen = Math.max(0, k - 18) * .05; for (let i = 0; i < 4; i++) faces[i] = clamp(faces[i] + regen, 0, 1);
    vs.shields.faces = faces.map(x => Math.max(0, x)); vs.shields.level = vs.shields.faces.reduce((a, b) => a + b, 0) / 4;
    vs.health = k < 13 ? 1 : k < 15 ? .84 : .71; if (k >= 13 && k < 13.6) ev = "Hull hit";
    vs.annunciators.hit = A + (k < 17 ? "MAJOR_FLASHING" : "NOMINAL"); vs.annunciators.shld = A + (vs.shields.level < .5 ? "MINOR_ON" : "NOMINAL");
    vs.annunciators.cool = A + (k > 6 && k < 22 ? "MINOR_ON" : "NOMINAL");
    if (k >= 9 && k < 13){ vs.annunciators.misl = A + "MAJOR_FLASHING"; if (k < 9.6) ev = "Missile lock"; }
    if (k >= 11) f.weapons.countermeasures[0].amount = 24 - Math.min(4, Math.floor(k - 10));
    if (k < 1) ev = "Under fire";
    st.operator_mode = "ACTOR_OPERATOR_MODE_COMBAT";
    fi.g_meter.current = 2 + Math.abs(wave(k, 2.1, 2.5)); vit.heart_rate = 84 + 38 * Math.sin(seg(k, 0, 30) * Math.PI) + wave(k, 7, 3);
  }
  if (t >= 82){ vs.health = .71; vs.shields.faces = [.85, .9, .92, .88].map(x => Math.min(1, x + (t - 82) * .01)); vs.shields.level = vs.shields.faces.reduce((a, b) => a + b, 0) / 4; }
  if (t >= 100 && t < 124){                      // quantum, as 5.0 does it (recorded 12-19): NAV drops the shields and spools the
    const k = t - 100;                           // drive, calibration, aligning, travel (no speed is sent), arrival, cooldown, back to SCM
    const nav = k < 21, dest = {id: "demo", display_name: "ArcCorp Mining Area 141"}, dist = 26.2e6;
    vs.master_mode = {mode: nav ? "VEHICLE_MASTER_MODE_NAVIGATION" : "VEHICLE_MASTER_MODE_SCM", spooled: nav ? k >= 5 : k >= 21.4};
    st.operator_mode = nav ? "ACTOR_OPERATOR_MODE_QUANTUM_NAVIGATION" : "ACTOR_OPERATOR_MODE_FLIGHT";
    fi.altitude = 48000; fi.vertical_speed_indicator = 0; fi.heading = 256 + wave(k, 9, 3); fi.g_meter.current = 1.05;
    fi.speed = k < 9 ? 220 - smooth(seg(k, 0, 6)) * 180 : k < 11.5 ? 40 : k < 19 ? undefined : 90 + (k - 19) * 6;
    const sh = nav ? Math.max(0, 1 - k / 3) : smooth(seg(k, 21.5, 28));
    vs.shields = {level: sh, faces: [sh, sh, sh, sh]};
    vs.power.shield_generators = vs.power.shield_emitters = !nav;
    vs.annunciators.shld = A + (nav ? "OFF" : sh < .4 ? "MINOR_ON" : "NOMINAL");
    vs.annunciators.qdrv = A + (nav ? "NOMINAL" : "OFF");
    if (k >= 11.5 && k < 19) vs.annunciators.thr = A + "MAJOR_ON";
    fi.quantum_fuel = .82 - smooth(seg(k, 11.5, 19)) * .2;
    vs.quantum_travel = !nav ? {state: "QUANTUM_TRAVEL_STATE_IDLE"}
      : k < 5 ? {state: "QUANTUM_TRAVEL_STATE_IDLE", spool_ratio: smooth(seg(k, 0, 5))}
      : k < 9 ? {state: "QUANTUM_TRAVEL_STATE_IDLE", spool_ratio: 1, calibration_ratio: seg(k, 5, 9)}
      : k < 11.5 ? {state: "QUANTUM_TRAVEL_STATE_ALIGNING", spool_ratio: 1, calibration_ratio: 1, destination: dest}
      : k < 19 ? {state: "QUANTUM_TRAVEL_STATE_TRAVELING", spool_ratio: 1, calibration_ratio: 1, destination: dest, eta_seconds: Math.max(0, 19 - k), remaining_distance_m: dist * (1 - smooth(seg(k, 11.5, 19)))}
      : k < 19.6 ? {state: "QUANTUM_TRAVEL_STATE_IDLE"} : k < 20.2 ? {state: "QUANTUM_TRAVEL_STATE_COOLDOWN"} : {state: "QUANTUM_TRAVEL_STATE_IDLE", spool_ratio: 1};
    if (k < 1) ev = "NAV mode: shields off, quantum drive spooling"; else if (k >= 5 && k < 6) ev = "Quantum drive calibrating";
    else if (k >= 9 && k < 10) ev = "Aligning to ArcCorp Mining Area 141"; else if (k >= 11.5 && k < 12.5) ev = "Quantum travel to ArcCorp Mining Area 141"; else if (k >= 19 && k < 20) ev = "Arrived: ArcCorp Mining Area 141"; else if (k >= 21 && k < 22) ev = "SCM mode: shields recharging";
  }
  if (t >= 124){ fi.quantum_fuel = .62; vs.master_mode = {mode: "VEHICLE_MASTER_MODE_SCM", spooled: true}; }
  if (t >= 124 && t < 138){                      // descend and land
    const k = t - 124; fi.speed = Math.max(0, 120 - k * 9); fi.heading = 300;
    fi.altitude = 9000 * (1 - smooth(seg(k, 0, 12))) + 180; fi.radar_altitude = Math.max(0, fi.altitude - 180); fi.atmospheric_density = .8;
    fi.vertical_speed_indicator = -20 * Math.sin(seg(k, 0, 12) * Math.PI) - .5; vs.lights_enabled = true;
    fs.gear = k < 6 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED" : k < 8 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYING" : "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED";
    fs.is_landed = k > 12.5; if (k >= 6 && k < 7) ev = "Gear deploying"; if (k >= 12.5 && k < 13.5) ev = "Landed";
    vit.gravity = 1.69;
  }
  return {f, phase: "flight", ev};
}

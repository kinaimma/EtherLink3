"use strict";
/* Interlink (was the Deck; renamed by KinaImma 2026-12-03, after Xenoblade 3): telemetry and Fleet as one full-screen terminal.
   - Header: tabs On foot · Flight · Ground · MFD · Fleet, Auto switch (follows the seat you're in), the data source
     (LIVE from the game's telemetry, or DEMO), a button that opens the
     current tab in its own window, settings and close.
   - Status strip: the worst alert in words (ALL SYSTEMS NOMINAL / CAUTION · … / WARNING · …), the ten warning lights,
     seat · role · mode, update rate, session time, clock.
   - Pages are built once per tab (and when the vehicle kind changes) and then updated in place, a few times a second:
     numbers and bars change without the page being redrawn, so transitions run and a value that changes lights up.
   - Active vehicle: the ship's own hologram (Shipyard model) inside a shield wall: one panel per shield face, brighter the
     fuller it is; a face that takes a hit flares red, a hull hit flashes the whole ship red.
   - DEMO: with no game running the deck plays a scripted session (on foot, take-off, a fight, quantum travel, landing,
     a ground vehicle) so the layout can be seen and tried. It's labelled DEMO everywhere and never sent to a fleet.
   Data: the telemetry frame (f-telemetry.js polls /api/telemetry/state) and Game.log (location, zones, contracts).
   Original layout and art; the look takes ideas from other second-screen apps KinaImma showed, nothing copied. */
(() => {
const TABS = [["custom", "Custom"], ["foot", "On foot"], ["flight", "Flight"], ["ground", "Ground"], ["mfd", "MFD"], ["party", "Party"], ["fleet", "Fleet"]];
const NOSEAT = new Set(["fleet", "party", "mfd", "custom"]);   // tabs Auto switch leaves alone
const NOEDIT = new Set(["fleet", "party"]);                     // tabs whose layout can't be edited (their own pages)
const ANN = ["pwr", "wpn", "thr", "shld", "cool", "qdrv", "radr", "prox", "hit", "misl"];
const D = {root: null, tab: "foot", page: "", kind: "", els: null, frame: null, prev: null, ev: [], viewer: null, vhost: null, vship: "", vloading: false,
  ships: null, t0: Date.now(), ctx: null, lastRate: [], hbPhase: 0};

/* ---------- small helpers ---------- */
const g = (o, p) => p.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
const num = v => (typeof v === "number" && isFinite(v)) ? v : 0;
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const p01 = v => { v = num(v); return v <= 1.0001 ? v * 100 : v; };
const gp = gv => gv && num(gv.max) > 0 ? num(gv.current) / num(gv.max) * 100 : num(gv?.current);
const fmt = n => Math.round(num(n)).toLocaleString("en-US");
const enumL = (v, pre) => v ? String(v).replace(pre, "").replace(/_/g, " ") : "—";
const annOn = v => /MINOR|MAJOR/.test(v || "") ? (/MAJOR/.test(v) ? "crit" : "warn") : /NOMINAL/.test(v || "") ? "ok" : "";
const esc2 = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);
const hhmmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(x => String(x).padStart(2, "0")).join(":"); };

const IC = {
  drop: `<svg viewBox="0 0 24 24"><path d="M12 3c3 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 3-6.8 6-11z"/></svg>`,
  fork: `<svg viewBox="0 0 24 24"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 3c-2 0-3 3-3 6s1 4 3 4v8"/></svg>`,
  o2: `<svg viewBox="0 0 24 24"><circle cx="9" cy="13" r="5"/><circle cx="17.5" cy="7.5" r="3"/></svg>`,
  thermo: `<svg viewBox="0 0 24 24"><path d="M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0z"/></svg>`,
  lungs: `<svg viewBox="0 0 24 24"><path d="M12 3v8m0 0c-1 1-2 2-3 2M12 11c1 1 2 2 3 2M8 7C5 8 3 13 3 17c0 2 2 3 4 2l2-1V8zM16 7c3 1 5 6 5 10 0 2-2 3-4 2l-2-1V8z"/></svg>`,
  press: `<svg viewBox="0 0 24 24"><circle cx="12" cy="13" r="8"/><path d="M12 13l4-4M12 3v2"/></svg>`,
  grav: `<svg viewBox="0 0 24 24"><path d="M12 3v11m-4-4 4 4 4-4M5 20h14"/></svg>`,
  rad: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M12 10 9 4.8A8 8 0 0 1 15 4.8zM13.7 13l5.3 3a8 8 0 0 1-3 5.2zM10.3 13 8 21.2A8 8 0 0 1 5 16z"/></svg>`,
  zone: `<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>`,
  pin: `<svg viewBox="0 0 24 24"><path d="M12 21s-6-6.2-6-11a6 6 0 0 1 12 0c0 4.8-6 11-6 11z"/><circle cx="12" cy="10" r="2"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>`,
  spd: `<svg viewBox="0 0 24 24"><path d="M4 16a8 8 0 0 1 16 0M12 16l4-5"/></svg>`,
  alt: `<svg viewBox="0 0 24 24"><path d="M3 20l6-9 4 5 3-4 5 8z"/></svg>`,
  hdg: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 6l3 8-3-2-3 2z"/></svg>`,
  vs: `<svg viewBox="0 0 24 24"><path d="M12 3v18M7 8l5-5 5 5M7 16l5 5 5-5"/></svg>`,
  h2: `<svg viewBox="0 0 24 24"><path d="M7 3h10v18H7zM7 9h10"/></svg>`,
  qt: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="4" ry="10"/></svg>`,
  ctl: `<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>`,
  ship: `<svg viewBox="0 0 24 24"><path d="M12 2l2 7 7 4v2l-7-1-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-7 1v-2l7-4z"/></svg>`,
  gear: `<svg viewBox="0 0 24 24"><path d="M12 3v9M8 12h8l-2 5h-4zM9 21a2 2 0 1 0 0-.1M15 21a2 2 0 1 0 0-.1"/></svg>`,
  log: `<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5"/></svg>`,
  ctr: `<svg viewBox="0 0 24 24"><path d="M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h4"/></svg>`,
  pwr: `<svg viewBox="0 0 24 24"><path d="M12 3v8M6.5 6.5a8 8 0 1 0 11 0"/></svg>`,
  wpn: `<svg viewBox="0 0 24 24"><path d="M5 19V9l2-4 2 4v10M11 19V9l2-4 2 4v10M17 19V9l2-4 2 4v10"/></svg>`,
  thr: `<svg viewBox="0 0 24 24"><path d="M4 6l6 6-6 6M11 6l6 6-6 6"/></svg>`,
  shd: `<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v8M8 12h8"/></svg>`,
  emit: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M5 12a7 7 0 0 1 14 0M2 12a10 10 0 0 1 20 0"/></svg>`,
  cool: `<svg viewBox="0 0 24 24"><path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7"/></svg>`,
  life: `<svg viewBox="0 0 24 24"><path d="M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z"/><path d="M6 12h3l2-3 2 6 2-3h3"/></svg>`,
  radar: `<svg viewBox="0 0 24 24"><path d="M12 12 20 5M4 20a10 10 0 0 1 15-14"/><circle cx="12" cy="12" r="2"/></svg>`,
  gen: `<svg viewBox="0 0 24 24"><path d="M12 3v12m-4-4 4 4 4-4M5 20h14"/></svg>`,
  plant: `<svg viewBox="0 0 24 24"><path d="M4 20V10l5 3V10l5 3V6h6v14z"/></svg>`,
  self: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 3"/></svg>`,
  cfg: `<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="8" cy="18" r="2"/></svg>`,
  cog: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>`,
  help: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 1c0 1.8-2.5 2.2-2.5 4"/><circle cx="12" cy="17.6" r=".6"/></svg>`,
  wrench: `<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8 6.2 21l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>`,
  pop: `<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-8 8M18 14v6H4V6h6"/></svg>`,
  x: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  edit: `<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>`,
  law: `<svg viewBox="0 0 24 24"><path d="M12 3v18M5 21h14M6 7h12M6 7l-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z"/></svg>`,
  mode: `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="1"/><path d="M7 15l3-4 3 3 4-5"/></svg>`,
  perf: `<svg viewBox="0 0 24 24"><path d="M3 12h4l2-6 4 12 2-6h6"/></svg>`,
  crew: `<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.4"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M15 14.5c3 0 6 2 6 5.5"/></svg>`,
  fleet: `<svg viewBox="0 0 24 24"><path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M5 18l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM19 15l.7 1.4 1.3.6-1.3.6L19 19l-.7-1.4-1.3-.6 1.3-.6z"/></svg>`,
  deck: `<svg viewBox="0 0 24 24"><path d="M3 6h18v12H3zM3 10h18M8 14h3M14 14h5"/></svg>`,
  // ship parts Interlink doesn't show yet, drawn the same way for Shipyard (12-25)
  mine: `<svg viewBox="0 0 24 24"><path d="M3 9h6l2 3-2 3H3zM11 12h4"/><path d="M16 8l4 1 1 4-3 4-3-2-1-4z"/></svg>`,
  misl: `<svg viewBox="0 0 24 24"><path d="M20 4l-2 6-8 8-4-4 8-8zM6 14l-3 1 2 2M10 18l-1 3-2-2"/></svg>`,
  rack: `<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="1"/><path d="M8 6v12M13 6v12M18 6v12"/></svg>`,
  mmod: `<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="1"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>`,
  pod: `<svg viewBox="0 0 24 24"><path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/></svg>`,
  jump: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M2 12h4M18 12h4"/></svg>`,
};
// (12-25) the game's own icons for the ship systems (gameicons.js), same as Shipyard: KinaImma approved using them
if (window.GI) Object.assign(IC, {wpn: GI.weapons, thr: GI.thrusters, shd: GI.shields, emit: GI.shieldgen, qt: GI.quantum, cool: GI.cooler, life: GI.life, radar: GI.radar,
  pwr: GI.plant, gen: GI.gravity, mine: GI.mining, misl: GI.missile, rack: GI.rack, jump: GI.jump});
App.icons = IC;   // the same icons in Shipyard

/* ---------- demo stream ----------
   One frame in the telemetry API's own shape, for second t of a 156 s loop. Numbers move smoothly; hits and events are
   placed in time so the light-up effects show. */
const DEMO_LEN = 156;
const wave = (t, p, a = 1) => Math.sin(t / p * Math.PI * 2) * a;
const lerp = (a, b, k) => a + (b - a) * clamp(k, 0, 1);
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const smooth = k => k * k * (3 - 2 * k);
function demoFrame(T){
  const t = T % DEMO_LEN, A = "ANNUNCIATOR_STATE_";
  const vit = {health: {current: 100, max: 100}, oxygen: {current: 98, max: 100}, hunger: {current: 71 - T / 60 % 20, max: 100}, thirst: {current: 84 - T / 45 % 25, max: 100},
    body_temperature: {current: 36.6 + wave(T, 40, .15), max: 45}, heart_rate: 72 + wave(T, 47, 4) + wave(T, 13, 1.5), gravity: 1, pressure: 1.0, intoxication_level: 0};
  const env = {external_temperature: 21.3 + wave(T, 70, .6), ambient_radiation_rate: 0, breathable_atmosphere: true};
  const st = {locomotion: "ACTOR_LOCOMOTION_STATE_ON_FOOT", crew_role: "ACTOR_CREW_ROLE_UNSPECIFIED", seat_name: "", uec_balance: 1284650,
    operator_mode: "ACTOR_OPERATOR_MODE_INACTIVE", crime_stat: 0,
    tracked_contract: {revision: 1, details: {contract_id: "demo", title: "Recover abandoned cargo", giver_name: "Covalex Shipping", current_objective: {text: "Collect cargo containers"},
      objectives_completed: 0, objectives_total: 2, ends_at_unix_ms: D.t0 + 2 * 3600e3}}};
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
const DEMO_LOC = ["Stanton", "Hurston", "Lorville"];
// medpens, oxypens and grenades on their armour helpers (KinaImma 12-19)
const PEN_PORTS = ["medPen_attach_1", "medPen_attach_2", "oxyPen_attach_1", "oxyPen_attach_2", "grenade_attach_1", "grenade_attach_2", "grenade_attach_3", "grenade_attach_4"];
const DEMO_CONTRACTS = [{title: "Recover abandoned cargo", kind: "Pinned · Delivery", where: "Arial · Shubin SMCa-6", steps: [["Collect cargo containers", "0 / 3"], ["Deliver to Lorville", ""]], reward: "12,400 aUEC"},
  {title: "Secure the facility", kind: "Tracked · Mercenary", where: "Hurston · underground facility", steps: [["Eliminate hostile forces", "7 / 18"]], reward: ""}];

/* ---------- the shell ---------- */
function ensureRoot(){
  if (D.root) return D.root;
  const r = document.createElement("div"); r.className = "dk"; r.id = "deck";
  r.innerHTML = `<div class="dk-frame">
    <header class="dk-head">
      <div class="dk-brand"><b>ETHER LINK</b><i>//</i><span>INTERLINK</span></div>
      <nav class="dk-tabs" data-h="tabs"></nav>
      <button class="dk-auto" data-dk="auto" title="Follow the seat you're in: on foot, ship or ground vehicle"><i></i>Auto<span> switch</span></button>
      <div class="dk-who" data-h="whobox"><button class="dk-whob" data-dk="who" title="Whose readouts: yours, or a crew member's (read-only)"><i></i><span data-h="who">YOU</span><em>▾</em></button><div class="dk-whom" data-h="whom"></div></div>
      <div class="dk-sp"></div>
      <button class="dk-src" data-dk="src" title="Where the readings come from. Click to connect the game."><i></i><b data-h="src">DEMO</b><small data-h="srcsub">connect the game ›</small></button>
      <button class="dk-ib" data-dk="popself" title="Open this tab in its own window">${IC.pop}</button>
      <button class="dk-ib" data-dk="edit" title="Edit layout">${IC.edit}</button>
      <button class="dk-ib" data-dk="help" title="Help">${IC.help}</button>
      <button class="dk-ib" data-dk="setup" title="Interlink settings">${IC.wrench}</button>
      <button class="dk-ib" data-dk="close" title="Close the deck">${IC.x}</button>
    </header>
    <div class="dk-tele" data-h="tele" hidden></div>
    <div class="dk-edit" data-h="edit" hidden></div>
    <main class="dk-body" data-dkbody></main>
    <footer class="dk-foot">
      <span class="dk-state" data-h="state"><i></i><b data-h="statetxt">ALL SYSTEMS NOMINAL</b></span>
      <div class="dk-ann">${ANN.map(a => `<span data-ann="${a}">${a === "radr" ? "RADR" : a.toUpperCase()}</span>`).join("")}</div>
      <div class="dk-sp"></div>
      <span class="dk-f" data-h="seat">ON FOOT</span><i class="dk-sep"></i>
      <span class="dk-f" data-h="rate">—</span><i class="dk-sep"></i>
      <span class="dk-f">SESSION <b data-h="sess">00:00</b></span><i class="dk-sep"></i>
      <span class="dk-f dk-clock" data-h="clock">--:--:--</span>
    </footer></div>`;
  document.body.appendChild(r);
  r.addEventListener("click", onClick);
  r.addEventListener("input", e => { if (D.edit && e.target.matches("[data-dkq]")) return drawerFilter(e.target.value); fleetEvent("onInput", e); });
  r.addEventListener("change", e => { if (D.edit && e.target.matches("[data-dklay]")) return pickLayout(e.target.value); fleetEvent("onChange", e); });
  r.addEventListener("pointerdown", editDown); r.addEventListener("pointerdown", partyDown);
  r.addEventListener("keydown", e => { if (e.target.matches("[data-dkname]") && e.key === "Enter"){ e.preventDefault(); saveAs(e.target.value); } });
  D.root = r; return r;
}
const H = k => D.root.querySelector(`[data-h="${k}"]`);
function fleetEvent(fn, e){ if (D.tab === "fleet" && D.root.querySelector("[data-dkbody]").contains(e.target)) App.byId.fleet?.[fn]?.(e); }

/* why Interlink isn't showing your data: a strip under the header until telemetry is live (12-18) */
function teleNotice(remote){
  const el = H("tele"), st = !remote && App.byId.telemetry?.teleStatus?.();
  const show = st && st.kind !== "live";
  if (!show){ if (!el.hidden){ el.hidden = true; el.dataset.k = ""; } return; }
  const key = st.kind + "|" + st.text;
  if (el.dataset.k === key && !el.hidden) return;
  el.dataset.k = key; el.hidden = false; el.className = "dk-tele k-" + st.kind;
  el.innerHTML = `<i></i><b>${esc2(st.title)}</b><span>${esc2(st.text)}</span><em></em>`
    + (st.kind === "off" ? `<button class="dk-btn" data-dk="teleconnect">Connect</button>` : "")
    + `<button class="dk-btn ${st.kind === "setup" ? "hot" : ""}" data-dk="telesetup">Telemetry setup</button>`;
}
/* ---------- building blocks (built once, updated through data-b / data-p / data-st) ---------- */
/* (12-21) Interlink panels with a matching HUD item get "Add to HUD" (◫) in their header */
const HUD_OF = {veh: "hullshield", mp_self: "shields", cm5: "cms", h2: "fuel", qt: "quantum", velo: "speed", gl: "speed", loc5: "location", cs5: "crimestat", tc5: "contract",
  perf5: "perf", party: "party", mp_mode: "mode", mp_weapons: "weapons"};
const hudBtn = a => HUD_OF[a] ? `<button class="dk-hudadd" data-dkhud="${HUD_OF[a]}" title="Add to HUD" aria-label="Add to HUD">◫</button>` : "";
const tile = (ic, title, body, o = {}) => `<section class="dk-t ${o.cls || ""}" ${o.a ? `data-a="${o.a}"` : ""} ${o.st ? `data-st="${o.st}"` : ""} ${o.style ? `style="${o.style}"` : ""}>
  <header><span class="ic">${ic || ""}</span><span class="tt">${esc2(title)}</span>${o.right ? `<span class="rt">${o.right}</span>` : ""}${hudBtn(o.a)}</header>${body}</section>`;
const B = (k, v = "—") => `<b data-b="${k}">${v}</b>`;
const bigv = (k, unit, sub) => `<div class="dk-v"><b data-b="${k}">—</b>${unit ? `<small data-b="${k}_u">${unit}</small>` : ""}</div>${sub ? `<div class="dk-sub" data-b="${sub}">&nbsp;</div>` : ""}`;
const bar = (k, cls = "") => `<div class="dk-bar ${cls}" data-p="${k}"><i></i></div>`;
const segbar = (k, cls = "") => `<div class="dk-seg ${cls}" data-p="${k}"><i></i></div>`;
function arc(k){                                  // the velocity dial: 270° with ticks
  const ticks = []; for (let i = 0; i <= 30; i++){ const a = (135 + i * 9) * Math.PI / 180, r1 = i % 5 ? 44 : 41; ticks.push(`<line x1="${50 + 47 * Math.cos(a)}" y1="${50 + 47 * Math.sin(a)}" x2="${50 + r1 * Math.cos(a)}" y2="${50 + r1 * Math.sin(a)}"/>`); }
  return `<svg class="dk-arc" viewBox="0 0 100 100"><g class="tk">${ticks.join("")}</g><circle class="trk" r="36" cx="50" cy="50" pathLength="100" stroke-dasharray="75 100" transform="rotate(135 50 50)"/>
    <circle class="val" data-arc="${k}" r="36" cx="50" cy="50" pathLength="100" stroke-dasharray="0 100" transform="rotate(135 50 50)"/></svg>`;
}
function tape(k){                                 // heading tape: ticks every 10°, labels every 30°
  const t = []; for (let a = -180; a <= 540; a += 10){ const x = a * 3; t.push(`<i style="left:${x}px" class="${a % 30 ? "" : "m"}">${a % 30 ? "" : `${((d) => { const c = {0: "N", 90: "E", 180: "S", 270: "W"}[d]; return c ? `<em class="c">${c}</em>` : `<em>${d}</em>`; })(((a % 360) + 360) % 360)}`}</i>`); }
  return `<div class="dk-tape"><div class="dk-tape-in" data-tape="${k}">${t.join("")}</div><u></u></div>`;
}
const lamp = (k, l) => `<div class="dk-lamp" data-st="" data-lamp="${k}"><i></i><span>${l}</span><b data-b="${k}">—</b></div>`;

/* ---------- pages ---------- */
/* ---------- On foot (rebuilt 12-19, mockup approved 16:46) ----------
   The hero is you as a hologram in your own armour (Game.log: AttachmentReceived), on its ring. An injury lights its
   part's bones from the game's own skeleton inside the armour (Game.log: the HUD's injury notices, med bed heals).
   Helmet off with no air: the whole figure turns violet. Every tile is its own panel (Custom, edited layouts). */
function pageFoot(){
  return `<div class="dk-g dk-foot-g">
    ${tile(IC.self, "Personal systems", `<div class="dk-loc">${IC.pin}<span data-b="loc">—</span></div>
      <div class="dk-fwho"><b data-b="fwho">—</b><span data-b="farmor">&nbsp;</span></div>
      <div class="dk-ftags" data-ftags></div>
      <div class="dk-fholo" data-fholo><span class="dk-holo-busy"></span></div>
      <div class="dk-hp"><div class="dk-ring" data-p="hp" data-st=""><svg viewBox="0 0 100 100"><circle class="trk" r="44" cx="50" cy="50"/><circle class="val" data-ring="hp" r="44" cx="50" cy="50" pathLength="100" stroke-dasharray="100 100" transform="rotate(-90 50 50)"/></svg><div><b data-b="hp">—</b><small>Health</small></div></div>
        <div class="dk-hr"><div class="dk-hrv"><small>Heart rate</small><div><b data-b="hr">—</b><span>BPM</span></div><em data-b="hrst">—</em></div><div class="dk-ecg"><svg viewBox="0 0 200 50" preserveAspectRatio="none"><path data-ecg d="M0 25h200"/></svg></div></div></div>
      <div class="dk-inj" data-inj></div>`, {cls: "dk-span dk-pers", a: "pers", right: `<span data-b="stance">—</span>`})}
    ${tile(IC.o2, "Oxygen", `${bigv("o2", "%")}${segbar("o2")}`, {cls: "dk-small", a: "o2"})}
    ${tile(IC.drop, "Hydration", `${bigv("thirst", "%")}${segbar("thirst")}`, {cls: "dk-small", a: "th"})}
    ${tile(IC.fork, "Nutrition", `${bigv("hunger", "%")}${segbar("hunger")}`, {cls: "dk-small", a: "hu"})}
    ${tile(IC.thermo, "Body temp", `${bigv("bt", "°C", "btst")}<div class="dk-band" data-band><i></i></div><div class="dk-scale"><span>35.5</span><span>38.5</span></div>`, {cls: "dk-small", a: "bt"})}
    ${tile(IC.lungs, "Atmosphere", `<div class="dk-v txt"><b data-b="atm">—</b></div><div class="dk-sub" data-b="atmsub">&nbsp;</div>`, {cls: "dk-small", a: "atm"})}
    ${tile(IC.thermo, "Outside", `${bigv("ext", "°C")}`, {cls: "dk-small", a: "ext"})}
    ${tile(IC.press, "Pressure", `${bigv("press", "ATM")}`, {cls: "dk-small", a: "prs"})}
    ${tile(IC.grav, "Gravity", `${bigv("grav", "G")}`, {cls: "dk-small", a: "grv"})}
    ${tile(IC.rad, "Radiation", `${bigv("rad", "rad/s")}`, {cls: "dk-small", a: "rad"})}
    ${tile(IC.zone, "Zone", `<div class="dk-v txt"><b data-b="zone">—</b></div><div class="dk-sub" data-b="zonesub">&nbsp;</div>`, {cls: "dk-small", a: "zone"})}
    ${tile(IC.wpn, "Loadout", `<div class="dk-gear" data-gear></div><div class="dk-gcnt" data-gcnt></div>`, {cls: "dk-geart", a: "gear"})}
    ${tile(IC.law, "Status", `<div class="dk-kvs"><div class="dk-kv"><span>Drug level (BDL)</span><b data-b="bdl">CLEAR</b></div>${bar("bdl", "warn")}
        <div class="dk-kv"><span>aUEC</span><b data-b="uec">—</b></div><div class="dk-kv"><span>CrimeStat</span><b data-b="cs">—</b></div></div>`, {cls: "dk-fst", a: "fst"})}
    ${tile(IC.log, "Event log", `<div class="dk-log" data-log></div>`, {cls: "dk-logt", a: "log", right: `<span data-b="logn">0 entries</span>`})}
    ${tile(IC.life, "Vitals", `<div class="dk-trend" data-trend><svg viewBox="0 0 300 100" preserveAspectRatio="none"><g class="gr"></g><path data-tr="hr"/><path data-tr="thirst"/><path data-tr="hunger"/><path data-tr="o2"/></svg></div>
      <div class="dk-trleg"><span class="hr">Heart rate <b data-b="tr_hr">—</b></span><span class="thirst">Hydration <b data-b="tr_thirst">—</b></span><span class="hunger">Nutrition <b data-b="tr_hunger">—</b></span><span class="o2">Oxygen <b data-b="tr_o2">—</b></span></div>`, {cls: "dk-trendt", a: "trend", right: "<span>Last 5 min</span>"})}
    ${contractsTile()}
  </div>`;
}
function contractsTile(){
  return tile(IC.ctr, "Contracts", `<div class="dk-ctr" data-ctr></div>`, {cls: "dk-ctrt amber", a: "ctr", right: `<span data-b="ctrn">—</span>`});
}
function vehicleTile(ground){
  return tile(ground ? IC.gear : IC.ship, "Active vehicle", `<div class="dk-chips" data-chips></div>
    <div class="dk-holo" data-holo><span class="dk-holo-busy"></span></div>
    ${ground ? "" : `<div class="dk-faces4" data-faces4></div>`}
    <div class="dk-vname"><b data-b="vname">—</b><small><i>///</i> <span data-b="vmake">—</span></small></div>
    <div class="dk-gearrow"><span class="dk-gearchip" data-st="" data-gearchip>${IC.gear}<b data-b="gear">—</b></span>
      <span class="dk-cm"><small>Decoy</small>${B("decoy")}<small>Noise</small>${B("noise")}</span></div>
    <div class="dk-vbars"><div><div class="dk-kv"><span>Hull</span><b data-b="hull">—</b></div>${segbar("hull")}
      <div class="dk-kv"><span>Shields</span><b data-b="shld">—</b></div>${segbar("shld")}</div>
      <div class="dk-me">${[["hp", "Health"], ["hunger", "Nutrition"], ["thirst", "Hydration"]].map(([k, l]) => `<div class="dk-kv"><span>${l}</span><b data-b="me_${k}">—</b></div>${bar("me_" + k, "thin")}`).join("")}</div></div>`,
    {cls: "dk-vehicle", a: "veh", right: `<span data-b="vtype">—</span>`});
}
const PWRS = [["weapons", "Weapons", IC.wpn], ["engines", "Thrusters", IC.thr], ["shield_generators", "Shields", IC.shd], ["shield_emitters", "Emitters", IC.emit], ["life_support", "Life support", IC.life],
  ["sensors", "Radar", IC.radar], ["coolers", "Coolers", IC.cool], ["gravity_generators", "Gravity gen", IC.gen]];
const PSHORT = {weapons: "WPN", engines: "THR", shield_generators: "SHLD", shield_emitters: "EMIT", life_support: "LIFE", sensors: "RADR", coolers: "COOL", gravity_generators: "GRAV"};
/* ---------- Flight (rebuilt 12-19 from live 5.0 recordings; switches approved by KinaImma) ----------
   Power: the four groups the game can switch (power plant, weapons, thrusters, shields) as switches; coolers, quantum drive,
   radar, life support and gravity as lights only (the game has no action for them). Quantum follows the real sequence
   (NAV: shields off and the drive spools, calibration, aligning, travel with destination / ETA / distance, cooldown).
   Flight: NAV / SCM, gear, lights, coupled, ESP, G-safe, VTOL, doors, locks, flight ready. Every switch sends the game's
   own action (/api/telemetry/action) and shows the new state only once telemetry confirms it. */
function swCard(k, ic, name, note){
  return `<button class="dk-sw${k === "pp" ? " big" : ""}" data-sw="${k}" data-st=""><span class="dk-swic">${ic}</span><span class="dk-swn">${name}</span>
    <span class="dk-sws" data-b="sw_${k}">—</span>${note ? `<span class="dk-swnote">${note}</span>` : ""}<i class="dk-swl"></i><i class="dk-swt"></i></button>`;
}
const STATS = [["cool", "Coolers"], ["qd", "QT"], ["radr", "Radar"], ["life", "Life support"], ["grav", "Gravity"]];
function powerBoard(){
  return tile(IC.bolt, "Power", `<div class="dk-pb">
    ${swCard("pp", IC.pwr, "Power plant")}
    ${swCard("wpn", IC.wpn, "Weapons")}${swCard("thr", IC.thr, "Thrusters")}${swCard("shd", IC.shd, "Shields")}
    <div class="dk-pstat">${STATS.map(([k, l]) => `<div class="dk-sc" data-stat="${k}" data-st=""><i></i><span>${l}</span><b data-b="st_${k}">—</b></div>`).join("")}</div></div>`,
    {cls: "dk-power dk-pboard", a: "pwr", right: `<span data-b="pwrhint"> </span>`});
}
const CBS = [["coupled", "Coupled"], ["gear", "Gear"], ["lights", "Lights"], ["gsafe", "G-safe"], ["vtol", "VTOL"], ["esp", "ESP"], ["doors", "Doors"], ["locks", "Locks"]];
function controlsTile(){
  return tile(IC.ctl, "Flight", `<div class="dk-mm" data-st=""><button data-sw="nav" data-st="">NAV</button><button data-sw="scm" data-st="">SCM</button></div>
    <div class="dk-cbs">${CBS.map(([k, l]) => `<button class="dk-cb" data-sw="${k}" data-st=""><span>${l}</span><b data-b="cb_${k}">—</b></button>`).join("")}
    <button class="dk-cb wide" data-sw="ready" data-st=""><span>Flight ready</span><b data-b="cb_ready">—</b></button></div>`,
    {cls: "dk-ctlt", a: "ctl", right: `<span data-b="ctlhint"> </span>`});
}
function quantumTile(){
  return tile(IC.qt, "Quantum", `<div class="dk-qtw" data-qt></div>`, {cls: "dk-qtt", a: "qt", right: `<span data-b="qthead">—</span>`});
}
function fuelTile(){
  return tile(IC.h2, "Fuel", `${bigv("h2v", "%", "h2sub")}<div class="dk-h2bar">${segbar("h2", "fine")}</div>
    <div data-qfrow><div class="dk-kv"><span>Quantum</span><b data-b="qf">—</b></div>${segbar("qf", "fine")}</div>`, {cls: "dk-fuel", a: "h2"});
}
function pageFlight(){
  return `<div class="dk-g dk-flight-g">
    ${vehicleTile(false)}
    ${tile(IC.spd, "Velocity", `<div class="dk-velo">${bigv("spd", "m/s", "spdsub")}${arc("spd")}</div><div class="dk-kv"><span>Boost</span><b data-b="boost">—</b></div>${segbar("boost", "fine")}`, {cls: "dk-velt", a: "velo", right: `<span data-b="mode">—</span>`})}
    ${tile(IC.alt, "Altitude", `${bigv("alt", "m", "altsub")}`, {a: "alt"})}
    ${tile(IC.hdg, "Heading", `${bigv("hdg", "°")}${tape("hdg")}`, {a: "hdg"})}
    ${tile(IC.vs, "Vertical speed", `${bigv("vsi", "m/s", "vsist")}`, {a: "vsi"})}
    ${tile(IC.grav, "G-load", `${bigv("gl", "G")}${segbar("gl", "short")}`, {a: "gl"})}
    ${quantumTile()}
    ${controlsTile()}
    ${powerBoard()}
    ${tile(IC.crew, "Party", `<div class="dk-pgrid dk-pgrid-p" data-pgrid></div>`, {a: "party"})}
  </div>`;
}

/* what the switches show and send */
const SWACT = {
  pp: on => on ? "v_power_set_off" : "v_power_set_on", wpn: on => on ? "v_power_set_weapons_off" : "v_power_set_weapons_on",
  thr: on => on ? "v_power_set_thrusters_off" : "v_power_set_thrusters_on", shd: on => on ? "v_power_set_shields_off" : "v_power_set_shields_on",
  nav: () => "v_master_mode_set_nav", scm: () => "v_master_mode_set_scm",
  gear: on => on ? "v_retract_landing_system" : "v_deploy_landing_system", lights: on => on ? "v_lights_off" : "v_lights_on",
  coupled: on => on ? "v_ifcs_vector_decoupling_on" : "v_ifcs_vector_decoupling_off", esp: () => "v_ifcs_toggle_esp",
  gsafe: on => on ? "v_ifcs_gsafe_off" : "v_ifcs_gsafe_on", vtol: on => on ? "v_vtol_off" : "v_vtol_on",
  doors: on => on ? "v_close_all_doors" : "v_open_all_doors", locks: on => on ? "v_unlock_all_doors" : "v_lock_all_doors", ready: () => "v_flightready",
  // MFD (approved 12-19 15:45)
  gravc: on => on ? "v_ifcs_gravity_compensation_off" : "v_ifcs_gravity_compensation_on", prox: on => on ? "v_ifcs_proximity_assist_off" : "v_ifcs_proximity_assist_on",
  limiter: on => on ? "v_ifcs_speed_limiter_off" : "v_ifcs_speed_limiter_on", stab: on => on ? "v_ifcs_stability_off" : "v_ifcs_stability_on",
  wind: on => on ? "v_ifcs_wind_compensation_off" : "v_ifcs_wind_compensation_on", lamp: on => on ? "v_light_amplification_off" : "v_light_amplification_on",
  ahud: on => on ? "v_flight_advanced_hud_off" : "v_flight_advanced_hud_on",
  gimbal: on => on ? "v_weapon_gimbals_state_set_unlocked" : "v_weapon_gimbals_state_set_locked", fade: on => on ? "v_weapon_pip_fade_off" : "v_weapon_pip_fade_on",
  stag: on => on ? "v_weapon_staggered_fire_off" : "v_weapon_staggered_fire_on", prec: on => on ? "v_weapon_pip_prec_line_off" : "v_weapon_pip_prec_line_on",
  lag: on => on ? "v_weapon_pip_set_lead" : "v_weapon_pip_set_lag",
  single: on => on ? "v_weapon_pip_combination_type_set_combined_weapon_group" : "v_weapon_pip_combination_type_set_single",
  m_flight: () => "v_set_flight_mode", m_guns: () => "v_set_guns_mode", m_quantum: () => "v_set_quantum_mode", m_scan: () => "v_set_scan_mode",
  m_mining: () => "v_set_mining_mode", m_salvage: () => "v_set_salvage_mode",
};
// the state each switch reads from telemetry (true = on / down / open / locked)
function swState(vs, f = D.frame){
  if (!vs) return {};
  const pw = vs.power || {}, fs = g(vs, "flight.state") || {}, se = g(vs, "flight.settings") || {}, gear = String(fs.gear || ""), d = vs.doors || {};
  const mm = String(vs.master_mode?.mode || "");
  return {pp: !!pw.powerplants, wpn: !!pw.weapons, thr: !!pw.engines, shd: !!(pw.shield_generators || pw.shield_emitters),
    nav: /NAV/.test(mm), scm: /SCM/.test(mm), gear: /DEPLOY/.test(gear) && !/RETRACT/.test(gear), gearMoving: /ING$/.test(gear), hasGear: !!gear,
    lights: !!vs.lights_enabled, coupled: !!se.ifcs_coupled?.active, esp: !!(se.ifcs_esp?.enabled), gsafe: !!(se.ifcs_g_safe?.enabled),
    vtol: /DEPLOYED|DEPLOYING/.test(fs.vtol || ""), hasVtol: !!fs.vtol, doors: /OPENED/.test(d.open_state || ""), locks: /LOCKED/.test(d.lock_state || "") && !/UNLOCKED/.test(d.lock_state || ""),
    hasDoors: !!d.open_state || !!d.lock_state, ready: !!(pw.powerplants && pw.engines),
    // MFD: settings the game sends only while on (a missing one is off); Availability.enabled is the pilot's setting
    ...(() => { const en = x => !!x?.enabled, ws = g(f, "weapons.settings") || {}, opm = String(g(f, "actor.state.operator_mode") || "");
      return {gravc: en(se.ifcs_gravity_compensation), prox: en(se.ifcs_proximity_assist), limiter: en(se.ifcs_speed_limiter), stab: en(se.ifcs_stability),
        wind: en(se.ifcs_wind_compensation), lamp: !!se.flight_light_amplification, ahud: !!(/NAV/.test(mm) ? se.advanced_hud_enabled_nav : se.advanced_hud_enabled_scm), cruise: !!se.ifcs_cruise_mode?.active,
        gimbal: !!ws.gimbals_locked, fade: !!ws.use_fading_pips, stag: !!ws.staggered_fire, prec: !!ws.precision_lines, lag: !!ws.use_lag_pips, single: !!ws.use_single_pips,
        m_flight: /_FLIGHT$/.test(opm), m_guns: /_COMBAT$/.test(opm), m_quantum: /_QUANTUM/.test(opm), m_scan: /_SCANNING$/.test(opm), m_mining: /_MINING$/.test(opm), m_salvage: /_SALVAGE$/.test(opm)}; })()};
}
const GAME_SAYS = {MAP_INACTIVE: "Sit in the pilot seat to switch this.", FILTERED: "The game is blocking actions right now (a menu, a cutscene, or you're incapacitated).",
  RATE_LIMITED: "Too fast. Try again in a moment.", UNKNOWN_ACTION: "Your game build doesn't know this action.", HOLD_NOT_ALLOWED: "The game refused this action."};
function swMsg(err){ let m = err?.message || String(err); try { m = JSON.parse(m).error || m; } catch(e){} return m; }
function sendSwitch(k, e){
  if (D.remote) return App.toast("You can only switch your own ship.", true);
  if (D.demo) return App.toast("Demo: start Star Citizen and these switches work your ship.");
  if (D.cfg.actions === false) return App.toast("Ship switches are turned off in Interlink › Settings.", true);
  const vs = g(D.frame, "vehicle.state"); if (!vs) return;
  const S = swState(vs); D.pend ||= {};
  if (D.pend[k]) return;
  if (k === "shd" && S.nav) return App.toast("Shields stay off in NAV.");
  if (k.startsWith("m_") && S[k]) return;                                       // that mode is already on
  const has = {vtol: S.hasVtol, gear: S.hasGear, doors: S.hasDoors, locks: S.hasDoors}[k];
  if (has === false) return App.toast({vtol: "This ship has no VTOL.", gear: "This ship reports no landing gear.", doors: "This ship reports no doors.", locks: "This ship reports no door locks."}[k]);
  if (k === "pp" && S.pp && !(D.arm && D.arm.k === "pp" && armLive())){ D.arm = {k, at: Date.now()}; return updateFlight(); }   // asks twice before turning the ship off
  if (k === "pp" && S.pp && App.confirmTooSoon(D.arm.at, e)) return;   // a double-click asks, it doesn't answer
  D.arm = null;
  const before = S[k], name = SWACT[k](before);
  D.pend[k] = {at: performance.now(), before};   // timed on the steady clock: a clock set back can't leave it stuck
  updateFlight();
  App.api("/api/telemetry/action", {json: {name}}).then(r => {
    if (r.status !== "OK"){ delete D.pend[k]; updateFlight(); App.toast(GAME_SAYS[r.status] || (r.message ? "The game said: " + r.message : "The game didn't switch it (" + r.status + ")."), true); }
    else if (k === "ready" || k === "esp") D.pend[k].ok = true;
  }).catch(err => { delete D.pend[k]; updateFlight(); App.toast(swMsg(err), true); });
}
// the power switch's "click again": 3 s (a clock set back meanwhile ends it rather than holding it open)
function armLive(){ const d = Date.now() - D.arm.at; return d >= 0 && d < 3000; }
// pending switches end when telemetry shows the change (or after 4 s: the game took it but nothing changed)
function settlePending(S){
  for (const [k, p] of Object.entries(D.pend || {})){
    const now = S[k], done = k === "nav" ? now : k === "scm" ? now : k === "gear" ? (now !== p.before || S.gearMoving) : k === "ready" ? p.ok && performance.now() - p.at > 900 : now !== p.before;
    if (done){ delete D.pend[k]; const el = D.root.querySelector(`[data-sw="${k}"]`); if (el) lightUp(el); }
    else if (performance.now() - p.at > 4000){ delete D.pend[k]; App.toast(k.startsWith("m_") ? `No ${(MODES.find(m => m[0] === k) || [, "such"])[1].toLowerCase()} mode on this ship.` : "The game took the command but nothing changed.", true); }
  }
}
function swSet(el, st){ if (el.dataset.st !== st){ el.dataset.st = st; } }
function updateFlight(){
  if (!D.root) return;
  const vs = g(D.frame, "vehicle.state"), S = swState(vs), pend = D.pend || {};
  if (vs) settlePending(S);
  const armed = D.arm && armLive() ? D.arm.k : "";
  const off = D.cfg?.actions === false || D.remote;
  // power board
  const pw = vs?.power || {}, ann = vs?.annunciators || {};
  for (const el of D.root.querySelectorAll(".dk-sw[data-sw], .dk-msw[data-sw]")){
    const k = el.dataset.sw, on = S[k];
    let st = !vs ? "" : pend[k] ? "pend" : armed === k ? "arm" : k === "shd" && S.nav ? "nav" : on ? "on" : "off";
    if (st === "on" && ((k === "wpn" && annOn(ann.wpn) === "crit") || (k === "thr" && annOn(ann.thr) === "crit" && !/TRAVELING/.test(vs?.quantum_travel?.state || "")) || (k === "shd" && annOn(ann.shld) === "crit"))) st = "warn";
    swSet(el, st); el.disabled = !vs || off;
    const txt = !vs ? "—" : pend[k] ? "SWITCHING…" : armed === k ? "TAP AGAIN TO TURN OFF" : k === "shd" && S.nav ? "OFF"
      : (on ? "ON" : "OFF") + (k === "wpn" && on ? " · " + (D.wpnReady || "") : "") + (k === "shd" && on && vs.shields ? " · " + Math.round(p01(vs.shields.level)) + "%" : "");
    const b = el.querySelector(".dk-sws"); if (b) setText(b, txt.replace(/ · $/, ""));
  }
  const qs = String(vs?.quantum_travel?.state || ""), lamp = a => annOn(ann[a]);
  { const q = /TRAVELING/.test(qs) ? "travel" : ""; if (D.root.dataset.qt !== q) D.root.dataset.qt = q; }
  const stats = {cool: !vs ? ["", "—"] : !pw.coolers ? ["off", "OFF"] : lamp("cool") === "crit" ? ["crit", "WARNING"] : lamp("cool") === "warn" ? ["warn", "CAUTION"] : ["on", "ON"],
    qd: !vs ? ["", "—"] : /TRAVELING/.test(qs) ? ["cyan", "TRAVELING"] : /ALIGNING/.test(qs) ? ["cyan", "ALIGNING"] : /COOLDOWN/.test(qs) ? ["cyan", "COOLDOWN"] : S.nav ? ["cyan", vs.master_mode?.spooled ? "SPOOLED" : "SPOOLING"] : ["off", "OFF"],
    radr: !vs ? ["", "—"] : lamp("radr") === "ok" || pw.sensors ? ["on", "ON"] : ["off", "OFF"],
    life: !vs ? ["", "—"] : pw.life_support ? ["on", "ON"] : ["off", "OFF"], grav: !vs ? ["", "—"] : pw.gravity_generators ? ["on", "ON"] : ["off", "—"],
    emit: !vs ? ["", "—"] : pw.shield_emitters ? ["on", "ON"] : ["off", "OFF"]};
  for (const el of D.root.querySelectorAll("[data-stat]")){ const [st, t] = stats[el.dataset.stat] || ["", "—"]; swSet(el, st); const b = el.querySelector("b"); if (b) setText(b, t); }
  // flight controls
  for (const el of D.root.querySelectorAll(".dk-mm [data-sw], .dk-cb[data-sw]")){
    const k = el.dataset.sw, has = k === "vtol" ? S.hasVtol : k === "gear" ? S.hasGear : k === "doors" || k === "locks" ? S.hasDoors : true;
    const on = S[k];
    swSet(el, !vs ? "" : pend[k] ? "pend" : !has ? "na" : k === "ready" ? (on ? "on" : "") : on ? "on" : "");
    el.disabled = !vs || off;
    const b = el.querySelector("b"); if (!b) continue;
    const t = !vs ? "—" : pend[k] ? "…" : !has ? "—" : k === "gear" ? (S.gearMoving ? "MOVING" : on ? "DOWN" : "UP") : k === "coupled" ? (on ? "ON" : "OFF") : k === "doors" ? (on ? "OPEN" : "CLOSED")
      : k === "locks" ? (on ? "LOCKED" : "UNLOCKED") : k === "ready" ? (on ? "READY" : "PRESS") : on ? "ON" : "OFF";
    setText(b, t);
  }
  const mm = D.root.querySelector(".dk-mm"); if (mm) swSet(mm, !vs ? "" : S.nav ? "nav" : "scm");
  const ph = D.root.querySelector('[data-b="pwrhint"]'), ch = D.root.querySelector('[data-b="ctlhint"]');
  const hint = D.demo ? "DEMO" : D.remote ? "READ-ONLY" : off ? "SWITCHES OFF" : " ";
  if (ph) setText(ph, hint); if (ch) setText(ch, hint);
  updateQuantum(vs, S);
  updateFaces(vs, S);
  updateMfd(vs, S);
}
/* the quantum panel follows the drive: SCM (fuel), NAV spool, calibration, aligning, travel, cooldown */
function updateQuantum(vs, S){
  const el = D.root.querySelector("[data-qt]"); if (!el) return;
  const fi = g(vs, "flight.instruments") || {}, qt = vs?.quantum_travel || {}, qs = String(qt.state || "");
  const pct = v => Math.round(clamp(p01(v)));
  const bar = (v, cls = "") => `<div class="dk-qbar ${cls}"><i style="width:${clamp(v).toFixed(1)}%"></i></div>`;
  const fuel = `<div class="dk-kv"><span>Hydrogen</span><b>${fi.hydrogen_fuel != null ? pct(fi.hydrogen_fuel) + "%" : "—"}</b></div>${bar(fi.hydrogen_fuel != null ? p01(fi.hydrogen_fuel) : 0)}
    <div class="dk-kv"><span>Quantum fuel</span><b>${fi.quantum_fuel != null ? pct(fi.quantum_fuel) + "%" : "—"}</b></div>${bar(fi.quantum_fuel != null ? p01(fi.quantum_fuel) : 0)}`;
  const steps = (n) => `<div class="dk-qsteps">${["Spooled", "Calibrated", "Aligned", "Traveling"].map((s, i) => `<span class="${i < n ? "done" : i === n ? "now" : ""}">${i < n ? "✓ " : ""}${s}</span>`).join("")}</div>`;
  // the drive itself while no jump runs: a core that's dark (off), glows (ready), turns amber / red with the drive caution light
  const qa = annOn(vs?.annunciators?.qdrv), hl = qa === "crit" ? "crit" : qa === "warn" ? "warn" : "";
  const qf = fi.quantum_fuel != null ? `<div class="dk-kv"><span>Quantum fuel</span><b>${pct(fi.quantum_fuel)}%</b></div>${bar(p01(fi.quantum_fuel))}` : "";
  const core = (st, t) => `<div class="dk-qcore" data-q="${st}" data-hl="${hl}"><svg viewBox="0 0 100 100"><circle class="o" cx="50" cy="50" r="45"/><circle class="m" cx="50" cy="50" r="33"/>
    <circle class="i" cx="50" cy="50" r="15"/></svg><div><b>${t}</b>${hl ? `<small>${hl === "crit" ? "FAULT" : "CAUTION"}</small>` : ""}</div></div>`;
  let head = "—", html;
  if (!vs){ html = `<div class="dk-none">Not in a vehicle.</div>`; }
  else if (/TRAVELING/.test(qs)){
    const dist = num(qt.remaining_distance_m); if (!D.qtFrom || dist > D.qtFrom) D.qtFrom = dist;
    const prog = D.qtFrom ? (1 - dist / D.qtFrom) * 100 : 0;
    head = "TRAVELING";
    html = `<div class="dk-qdest">${esc2(qt.destination?.display_name || "Quantum travel")}</div>
      <div class="dk-qeta"><b>${qt.eta_seconds != null ? num(qt.eta_seconds).toFixed(qt.eta_seconds < 10 ? 1 : 0) : "—"}</b><small>s</small><span>${dist ? distTxt(dist) : ""}</span></div>${bar(prog, "travel")}${steps(3)}`;
  } else if (/ALIGNING/.test(qs)){ head = "ALIGNING"; D.qtFrom = 0;
    html = `<div class="dk-qdest">${esc2(qt.destination?.display_name || "Aligning")}</div><div class="dk-qbig">Aligning…</div>${bar(100, "pulse")}${steps(2)}`;
  } else if (/COOLDOWN/.test(qs)){ head = "COOLDOWN";
    html = `<div class="dk-qbig">Cooling down</div>${bar(100, "cool")}${fuel}`;
  } else if (S.nav && qt.calibration_ratio != null && num(qt.calibration_ratio) < .999){ head = "CALIBRATING";
    html = `<div class="dk-qbig">Calibrating <b>${pct(qt.calibration_ratio)}%</b></div>${bar(p01(qt.calibration_ratio), "cal")}${steps(1)}`;
  } else if (S.nav && !vs.master_mode?.spooled){ head = "SPOOLING";
    html = `<div class="dk-qbig">Spooling <b>${pct(qt.spool_ratio)}%</b></div>${bar(p01(qt.spool_ratio))}${steps(0)}`;
  } else if (S.nav){ head = "READY";
    html = `${core("ready", "Drive ready")}${qf}`;
  } else { head = "SCM";
    html = `${core("off", "Drive off")}${qf}`; D.qtFrom = 0; }
  { const qh = D.root.querySelector('[data-b="qthead"]'); if (qh) setText(qh, head); }
  if (el._h !== html){ el._h = html; el.innerHTML = html; }
  el.dataset.st = head.toLowerCase().split(" ")[0];
}
const distTxt = m => m >= 1e9 ? (m / 1e9).toFixed(2) + " Gm" : m >= 1e6 ? fmt(m / 1e3) + " km" : m >= 1e3 ? (m / 1e3).toFixed(1) + " km" : fmt(m) + " m";
/* shield faces under the hologram: Front / Back / Left / Right, or one value for single-face ships */
function updateFaces(vs, S){
  const el = D.root.querySelector("[data-faces4]"); if (!el) return;
  const F = vs?.shields?.faces || [], names = F.length === 1 ? ["Shield"] : ["Front", "Back", "Left", "Right"].slice(0, Math.max(F.length, 4));
  const offNav = S.nav || (vs && !S.shd);
  const html = !vs ? "" : names.map((n, i) => { const v = F[i] == null ? null : clamp(p01(F[i])); const st = offNav ? "off" : v == null ? "" : v < 25 ? "crit" : v < 50 ? "warn" : "";
    return `<div class="dk-fc" data-st="${st}"><span>${n}</span><b>${offNav ? "OFF" : v == null ? "—" : Math.round(v) + "%"}</b><i style="--p:${offNav ? 0 : v ?? 0}%"></i></div>`; }).join("");
  if (el._h !== html){ el._h = html; el.innerHTML = html; el.style.setProperty("--n", names.length); }
}
/* ---------- Ground (rebuilt 12-19): rovers, tanks and bikes. A compass that turns with you inside the speed dial,
   the vehicle, fuel, what it's like outside (for when you get out), the switches the game allows, power, your party. */
function driveTile(){
  const rose = [];
  for (let a = 0; a < 360; a += 10){ const r = a * Math.PI / 180, big = a % 30 === 0, r1 = big ? 31.5 : 33.5, sx = Math.sin(r), cy = Math.cos(r);
    rose.push(`<line x1="${(50 + 36 * sx).toFixed(2)}" y1="${(50 - 36 * cy).toFixed(2)}" x2="${(50 + r1 * sx).toFixed(2)}" y2="${(50 - r1 * cy).toFixed(2)}"${big ? ` class="m"` : ""}/>`);
    const c = {0: "N", 90: "E", 180: "S", 270: "W"}[a], x = (50 + 26.5 * sx).toFixed(2), y = (50 - 26.5 * cy).toFixed(2);
    if (c || big) rose.push(`<text x="${x}" y="${y}" class="${c ? "c" : ""}" transform="rotate(${a} ${x} ${y})">${c || a}</text>`); }
  return tile(IC.hdg, "Drive", `<div class="dk-drive"><svg viewBox="0 0 100 100">
      <circle class="trk" r="45" cx="50" cy="50" pathLength="100" stroke-dasharray="75 100" transform="rotate(135 50 50)"/>
      <circle class="val" data-arc="spd" r="45" cx="50" cy="50" pathLength="100" stroke-dasharray="0 100" transform="rotate(135 50 50)"/>
      <g class="rose" data-rose="hdg">${rose.join("")}</g><path class="caret" d="M50 15.5 l-2.6 -4.4 h5.2z"/></svg>
    <div class="dk-drv"><b data-b="spd">—</b><small>m/s</small></div>
    <div class="dk-drh"><b data-b="hdg">—</b><small>°</small> <span data-b="hdgc">—</span></div></div>
    <div class="dk-drs"><span><b data-b="kmh">—</b> km/h</span><span><b data-b="gl">—</b> G</span></div>`, {cls: "dk-drivet", a: "drive"});
}
const envTile = () => tile(IC.thermo, "Outside", `<div class="dk-envw">${kvB("Air", "atm")}${kvB("Temperature", "extc")}${kvB("Radiation", "radu")}${kvB("Pressure", "pressu")}${kvB("Gravity", "gravu")}</div>`, {a: "env"});
function pageGround(){
  return `<div class="dk-g dk-ground-g">
    ${vehicleTile(true)}
    ${driveTile()}
    ${fuelTile()}
    ${envTile()}
    ${tile(IC.ctl, "Controls", `<div class="dk-cbs c3">${[["lights", "Lights"], ["doors", "Doors"], ["locks", "Locks"]].map(([k, l]) => `<button class="dk-cb" data-sw="${k}" data-st=""><span>${l}</span><b data-b="cb_${k}">—</b></button>`).join("")}
      <button class="dk-cb wide" data-sw="ready" data-st=""><span>Systems ready</span><b data-b="cb_ready">—</b></button></div>`, {cls: "dk-ctlt", a: "ctl", right: `<span data-b="ctlhint"> </span>`})}
    ${powerBoard()}
    ${tile(IC.crew, "Party", `<div class="dk-pgrid dk-pgrid-p" data-pgrid></div>`, {a: "party"})}
  </div>`;
}
/* ---------- MFD (rebuilt 12-19, KinaImma approved every switch 15:45) ----------
   Four cockpit-style screens; each flips with ‹ › through five pages: Self status, Power, Flight, Weapons, Mode. Every
   switch is the game's own action (deckactions.go) and shows its new state only once telemetry confirms it. Power is
   on / off per group: the game sends no pip levels, so we don't pretend to. Dashed = the game shows it but can't switch it. */
const MFDP = [["self", "Self status", "self"], ["power", "Power", "bolt"], ["flight", "Flight systems", "ctl"], ["weapons", "Weapons", "wpn"], ["mode", "Mode", "mode"]];
const MFD_DEF = ["self", "power", "flight", "weapons"];
const MFD_KEYS = ["mself", "mpwr", "mifcs", "mconf"];      // the four screens (the old MFD tiles' keys, so saved layouts keep them)
const FLT = [["coupled", "Coupled"], ["esp", "ESP"], ["gsafe", "G-safe"], ["gravc", "Grav comp"], ["prox", "Prox assist"], ["limiter", "Speed limiter"], ["stab", "Stability"],
  ["wind", "Wind comp"], ["lamp", "Light amp"], ["ahud", "Advanced HUD"], ["lights", "Lights"], ["gear", "Gear"], ["cruise", "Cruise", true], ["vtol", "VTOL"]];
const GUN = [["gimbal", "Gimbals"], ["fade", "Fading pips"], ["stag", "Staggered fire"], ["prec", "Precision lines"], ["lag", "Pip lead / lag"], ["single", "Pips"]];
const MODES = [["m_flight", "Flight"], ["m_guns", "Guns"], ["m_quantum", "Quantum"], ["m_scan", "Scan"], ["m_mining", "Mining"], ["m_salvage", "Salvage"]];
const mfdPages = () => { const c = D.cfg?.mfd; return Array.isArray(c) && c.length === 4 ? c : MFD_DEF.slice(); };
const mit = ([k, l, ro]) => ro ? `<div class="dk-mit ro" data-ro="${k}" data-st=""><b>${l}</b><small>—</small></div>`
  : `<button class="dk-mit" data-sw="${k}" data-st=""><b>${l}</b><small>—</small></button>`;
const msw = (k, ic, name) => `<button class="dk-msw${k === "pp" ? " big" : ""}" data-sw="${k}" data-st=""><span class="dk-swic">${ic}</span><span class="dk-mswt"><b>${name}</b><span class="dk-sws">—</span></span><i class="dk-swt"></i></button>`;
const mlamp = (k, l) => `<div class="dk-mlamp" data-stat="${k}" data-st=""><i></i><span>${l}</span><b>—</b></div>`;
const mh = t => `<div class="dk-mh">${t}</div>`;
function mfdPage(p){
  if (p === "self") return `<div class="dk-mself"><div class="dk-vbar" data-p="hull"><i></i><small>Hull</small><b data-b="hull">—</b></div>
      <div class="dk-holo dk-mholo" data-holo><span class="dk-holo-busy"></span></div>
      <div class="dk-vbar" data-p="shld"><i></i><small>Shields</small><b data-b="shld">—</b></div></div>
    <div class="dk-mcards">${[["decoy", "Decoy"], ["noise", "Noise"], ["wready", "Guns ready"]].map(([k, l]) => `<div><small>${l}</small>${B(k)}</div>`).join("")}</div>
    <div class="dk-mcards c4">${["Front", "Back", "Left", "Right"].map((l, i) => `<div data-mface="${i}" data-st=""><small>${l}</small><b>—</b></div>`).join("")}</div>`;
  if (p === "power") return `<div class="dk-mlist">${msw("pp", IC.pwr, "Power plant")}${msw("wpn", IC.wpn, "Weapons")}${msw("thr", IC.thr, "Thrusters")}${msw("shd", IC.shd, "Shields")}</div>
    ${mh("Systems")}<div class="dk-mlist">${mlamp("cool", "Coolers")}${mlamp("life", "Life support")}${mlamp("radr", "Radar")}${mlamp("qd", "Quantum drive")}${mlamp("emit", "Shield emitters")}</div>`;
  if (p === "flight") return `<div class="dk-mgrid">${FLT.map(mit).join("")}</div>`;
  if (p === "weapons") return `${mh(`<span data-b="wpreset">—</span>`)}<div class="dk-wpns dk-mwpns" data-wpns></div>
    ${mh("Gunnery")}<div class="dk-mgrid">${GUN.map(mit).join("")}</div>`;
  return `<div class="dk-mgrid">${MODES.map(mit).join("")}</div>
    ${mh("Ship mode")}<div class="dk-mm" data-st=""><button data-sw="nav" data-st="">NAV</button><button data-sw="scm" data-st="">SCM</button></div>
    ${mh("Quantum")}<div class="dk-mlist">${mlamp("qd", "Quantum drive")}<div class="dk-mlamp" data-st="on"><i></i><span>QT fuel</span><b data-b="mqf">—</b></div></div>
    ${mh("Ship")}<div class="dk-cbs"><button class="dk-cb" data-sw="locks" data-st=""><span>Doors</span><b data-b="cb_locks">—</b></button>
      <button class="dk-cb" data-sw="ready" data-st=""><span>Flight ready</span><b data-b="cb_ready">—</b></button></div>`;
}
function mfdScreen(i, p){
  const [, title, ic] = MFDP.find(x => x[0] === p) || MFDP[0];
  return tile(IC[ic] || IC.self, title, `<div class="dk-mscr" data-mscr="${i}" data-mp="${p}">${mfdPage(p)}</div>
    <div class="dk-mnav"><button data-mflip="${i}:-1" title="Previous page">‹</button><span>${MFDP.map(([k]) => `<u class="${k === p ? "on" : ""}"></u>`).join("")}</span><button data-mflip="${i}:1" title="Next page">›</button></div>`,
    {cls: "dk-mfdp", a: MFD_KEYS[i], right: `<span>${MFDP.findIndex(x => x[0] === p) + 1} / ${MFDP.length}</span>`});
}
// flip one screen to the next / previous page (kept in settings); the tile is rebuilt in place
function mfdFlip(i, d){
  const P = mfdPages(), cur = MFDP.findIndex(x => x[0] === P[i]);
  P[i] = MFDP[(cur + d + MFDP.length) % MFDP.length][0]; D.cfg.mfd = P; D.cat = null; App.saveSettings();
  const old = D.root.querySelector(`.dk-t[data-a="${MFD_KEYS[i]}"]`); if (!old) return;
  const tpl = document.createElement("template"); tpl.innerHTML = mfdScreen(i, P[i]).trim();
  const el = tpl.content.firstElementChild; el.className = old.className; if (old.getAttribute("style")) el.setAttribute("style", old.getAttribute("style"));
  for (const k of ["pk"]) if (old.dataset[k]) el.dataset[k] = old.dataset[k];
  old.replaceWith(el); D.vhost?.remove();
  collect(); D.lastWpnKey = null; App.byId.telemetry?.deckRefresh?.();
}
function mfdStrip(){
  const strip = [["spd", "Velocity", "m/s"], ["alt", "Altitude", "m"], ["hdg", "Heading", "°"], ["vsi", "Vertical", "m/s"], ["gl", "G-load", "G"], ["h2", "Hydrogen", ""], ["boost", "Boost", ""], ["mode", "Flight", ""], ["mgear", "Gear", ""]];
  return tile(IC.ship, "Readouts", `<div class="dk-mfdhead"><div class="dk-vname sm"><b data-b="vname">—</b><small><i>///</i> <span data-b="vmake">—</span></small></div>
      ${strip.map(([k, l, u]) => `<div class="dk-ms"><small>${l}</small><div><b data-b="${k}">—</b>${u ? `<span>${u}</span>` : ""}</div></div>`).join("")}</div>`, {cls: "dk-mstrip", a: "mstrip"});
}
// the MFD tab: a grid like the others, so its panels can be moved, resized, hidden and put on any tab (Custom)
function pageMfd(){
  const P = mfdPages();
  return `<div class="dk-g dk-mfd-g">${mfdStrip()}${[0, 1, 2, 3].map(i => mfdScreen(i, P[i])).join("")}</div>`;
}
// one MFD page as a fixed panel (no flipping), for the Custom tab and edited layouts
function pageMfdPanels(){
  return `<div class="dk-g">${MFDP.map(([p, title, ic]) => tile(IC[ic] || IC.self, title, `<div class="dk-mscr" data-mp="${p}">${mfdPage(p)}</div>`, {cls: "dk-mfdp", a: "mp_" + p})).join("")}</div>`;
}
/* the MFD's own readouts and switches (called with the Flight switches) */
function updateMfd(vs, S){
  if (!D.root.querySelector(".dk-mscr")) return;
  const pend = D.pend || {}, off = D.cfg?.actions === false || D.remote;
  for (const el of D.root.querySelectorAll(".dk-mit[data-sw]")){
    const k = el.dataset.sw, on = !!S[k], na = k === "vtol" && !S.hasVtol || k === "gear" && !S.hasGear;
    swSet(el, !vs ? "" : pend[k] ? "pend" : na ? "na" : on ? "on" : "off"); el.disabled = !vs || off || na;
    const t = !vs ? "—" : pend[k] ? "SWITCHING…" : na ? "—" : k === "gear" ? (S.gearMoving ? "MOVING" : on ? "DOWN" : "UP")
      : k === "gimbal" ? (on ? "LOCKED" : "GIMBALED") : k === "lag" ? (on ? "LAG" : "LEAD") : k === "single" ? (on ? "EACH GUN" : "GROUPED")
      : k.startsWith("m_") ? (on ? "ACTIVE" : "") : on ? "ON" : "OFF";
    const sm = el.querySelector("small"); if (sm) setText(sm, t || " ");
  }
  for (const el of D.root.querySelectorAll(".dk-mit[data-ro]")){
    const k = el.dataset.ro, on = !!S[k]; swSet(el, !vs ? "" : on ? "on" : "off");
    setText(el.querySelector("small"), !vs ? "—" : on ? "ON" : "OFF");
  }
  const faces = (vs?.shields?.faces || []).map(p01), shOff = vs && !(vs.power?.shield_generators || vs.power?.shield_emitters);
  for (const el of D.root.querySelectorAll("[data-mface]")){
    const v = faces[+el.dataset.mface]; swSet(el, v == null || shOff ? "" : v < 25 ? "crit" : v < 50 ? "warn" : "");
    setText(el.querySelector("b"), !vs || v == null ? "—" : shOff ? "OFF" : Math.round(v) + "%");
  }
  const qf = g(vs, "flight.instruments.quantum_fuel"); const q = D.root.querySelector('[data-b="mqf"]'); if (q) setText(q, qf != null ? Math.round(p01(qf)) + "%" : "—");
}
/* ---------- panels you can place anywhere (12-18): the 5.0 extras, Party, and the catalog of every panel ----------
   Every tile has a key (data-a; Ground's own versions get "g." in front). A tab whose layout you changed is drawn from a
   list of [key, column, row, width, height] on a 12 × 12 grid instead of its built-in page; the Custom tab always is. */
const kvB = (label, k) => `<div class="dk-kv"><span>${label}</span>${B(k)}</div>`;
function pageExtras(){
  return `<div class="dk-g">
    ${tile(IC.pin, "Location", `<div class="dk-path" data-path></div>${kvB("Jurisdiction", "jur")}${kvB("Armistice zone", "arm")}`, {a: "loc5"})}
    ${tile(IC.law, "CrimeStat", `<div class="dk-csw">${bigv("cs", "of 5")}<div class="dk-pips5" data-cspips>${"<i></i>".repeat(5)}</div>${kvB("Jurisdiction", "jur")}</div>`, {a: "cs5"})}
    ${tile(IC.ctr, "Tracked contract", `<div class="dk-tc"><b data-b="tc_t">—</b><div class="dk-kv"><span data-b="tc_g">&nbsp;</span><b data-b="tc_left"></b></div>
      <div class="dk-tco" data-b="tc_o">&nbsp;</div>${kvB("Objectives", "tc_n")}</div>`, {a: "tc5", cls: "amber"})}
    ${tile(IC.wpn, "Countermeasures", `<div class="dk-cm2"><div><small>Decoy</small>${B("decoy")}</div><div><small>Noise</small>${B("noise")}</div></div>`, {a: "cm5", cls: "dk-vp"})}
    ${tile(IC.perf, "Performance", `<div class="dk-kv2">${kvB("Game FPS", "pf_fps")}${kvB("Frame time", "pf_ft")}${kvB("Ping", "pf_ping")}${kvB("Packet loss", "pf_loss")}${kvB("Server FPS", "pf_sfps")}${kvB("Hitches", "pf_hitch")}</div>
      <div class="dk-sub dk-pfnote" data-b="pf_note">&nbsp;</div>`, {a: "perf5"})}
    ${tile(IC.crew, "Party", `<div class="dk-pgrid dk-pgrid-p" data-pgrid></div>`, {a: "party"})}
    ${fuelTile()}
  </div>`;
}
// [group, page, key prefix, keys that are vehicle readouts]
const CAT_SRC = [["On foot", pageFoot, ""], ["Flight", pageFlight, ""], ["Ground", pageGround, "g."], ["MFD", pageMfd, ""], ["MFD", pageMfdPanels, ""], ["", pageExtras, ""]];
const EXTRA_GROUP = {loc5: "On foot", cs5: "On foot", tc5: "On foot", cm5: "Flight", perf5: "Game", party: "Crew", h2: "Flight"};
// panels a newer one replaced (KinaImma 12-19: duplicates go); saved layouts get the newer one
const GONE = {qt5: "qt", mode5: "mp_mode", wpn: "mp_weapons", "g.h2": "h2", "g.velo": "g.drive", "g.hdg": "g.drive", "g.gl": "g.drive"};
// the Ground page's copies of Flight panels: on the Ground page, not in the Add list (the Flight ones work in any vehicle)
const CAT_HIDE = new Set(["g.veh", "g.h2", "g.pwr", "g.party"]);
const CAT_NOTE = {pers: "You as a hologram: armour, injuries, health, heart rate", gear: "In hand, weapons, tools, medpens", fst: "Drug level, aUEC, CrimeStat", loc5: "Full path, jurisdiction, armistice zone", cs5: "Level and jurisdiction", tc5: "Objective, progress, time left",
  cm5: "Decoy and noise", h2: "Hydrogen and quantum fuel", qt: "Spool, calibration, destination, ETA", ctl: "NAV / SCM, gear, lights, doors…",
  "g.ctl": "Lights, doors, locks", "g.drive": "Speed inside a compass that turns with you", "g.env": "Air, temperature, radiation outside", pwr: "Power plant, weapons, thrusters, shields", perf5: "FPS, ping, server FPS (needs Debug Info)",
  party: "Your crew at a glance", mstrip: "Ship and flight readouts in one row", mself: "Flips through all five pages", mpwr: "Flips through all five pages",
  mifcs: "Flips through all five pages", mconf: "Flips through all five pages", mp_self: "3D ship, hull, shield faces, countermeasures",
  mp_power: "Power switches and systems", mp_flight: "Assists, HUD, lights, gear", mp_weapons: "Guns, gimbals and pip settings",
  mp_mode: "Operator mode, NAV / SCM", veh: "Ship, hull, shields, 3D view", "g.veh": "Vehicle, hull, 3D view", trend: "Heart rate, hydration, nutrition and oxygen"};
const BIG = new Set(["pers", "gear", "veh", "g.veh", "pwr", "g.pwr", "log", "ctr", "trend", "party", "mself", "mpwr", "mifcs", "mconf", "mp_self", "mp_power", "mp_flight", "mp_weapons", "mp_mode"]);
const MID = new Set(["velo", "g.drive", "qt", "tc5", "loc5", "perf5", "ctl", "g.ctl", "hdg", "g.env"]);
function catalog(){
  if (D.cat) return D.cat;
  const list = [], seen = new Set(), tpl = document.createElement("template");
  for (const [group, page, pre] of CAT_SRC){
    tpl.innerHTML = page();
    for (const el of tpl.content.querySelectorAll(".dk-t[data-a]")){
      const k = pre + el.dataset.a; if (seen.has(k)) continue; seen.add(k);
      el.dataset.pk = k;
      if (group === "Flight" || group === "Ground" || group === "MFD") el.classList.add("dk-vp");
      const mi = MFD_KEYS.indexOf(k), name = mi >= 0 ? `MFD screen ${mi + 1}` : el.querySelector(".tt")?.textContent || k;
      list.push({k, group: EXTRA_GROUP[k] || group || "Other", name, note: CAT_NOTE[k] || "", html: el.outerHTML, hide: CAT_HIDE.has(k)});
    }
  }
  D.cat = list; D.catBy = Object.fromEntries(list.map(p => [p.k, p]));
  return list;
}
const GROUPS = ["On foot", "Flight", "Ground", "MFD", "Crew", "Game"];
const GW = 12, GH = 12;                                         // the layout grid
const layCfg = tab => ((D.cfg.lay ||= {})[tab] ||= {name: "Default", cur: null, saved: {}});
// the layout a tab is drawn from, or null for its built-in page (the Custom tab starts empty)
function layoutOf(tab){
  if (tab === D.edit?.tab) return D.edit.work || (tab === "custom" ? [] : null);
  const c = D.cfg.lay?.[tab];
  return c?.cur || (tab === "custom" ? [] : null);
}
// saved layouts: a removed panel becomes its replacement (dropped if that's already there)
function migrateLay(){
  const fix = L => { if (!Array.isArray(L) || !L.some(p => GONE[p[0]])) return L; const out = [];
    for (const p of L){ const k = GONE[p[0]] || p[0]; if (!out.some(q => q[0] === k)) out.push([k, ...p.slice(1)]); } return out; };
  for (const c of Object.values(D.cfg?.lay || {})){ c.cur = fix(c.cur); for (const n in c.saved || {}) c.saved[n] = fix(c.saved[n]); }
}
function layoutHtml(L){
  catalog();
  const nar = D.root.dataset.shape === "narrow";
  const items = (nar ? L.slice().sort((a, b) => a[2] - b[2] || a[1] - b[1]) : L).filter(p => D.catBy[p[0]]);
  return `<div class="dk-g dk-lay">${items.map(([k, x, y, w, h]) => D.catBy[k].html.replace('<section class="dk-t', `<section style="--gc:${x}/span ${w};--gr:${y}/span ${h}" class="dk-t`)).join("")}</div>`;
}
/* ---------- values from a frame ---------- */
function values(f, gl){
  const V = {}, ST = {}, P = {};
  const av = g(f, "actor.vitals") || {}, ae = g(f, "actor.environment") || {}, as = g(f, "actor.state") || {}, vs = g(f, "vehicle.state");
  const hp = gp(av.health), th = gp(av.thirst), hu = gp(av.hunger), o2 = gp(av.oxygen), bt = num(av.body_temperature?.current), hr = Math.round(num(av.heart_rate));
  V.hp = av.health ? Math.round(hp) : "—"; P.hp = hp; ST.hp = hp < 25 ? "crit" : hp < 60 ? "warn" : "";
  V.hr = hr || "—"; V.hrst = hr > 150 ? "STRESSED" : hr > 100 ? "ELEVATED" : hr ? "RESTING" : "—";
  V.tr_hr = hr ? hr + " bpm" : "—"; V.tr_thirst = av.thirst ? Math.round(th) + "%" : "—"; V.tr_hunger = av.hunger ? Math.round(hu) + "%" : "—"; V.tr_o2 = av.oxygen ? Math.round(o2) + "%" : "—";
  V.thirst = av.thirst ? Math.round(th) : "—"; P.thirst = th; V.hunger = av.hunger ? Math.round(hu) : "—"; P.hunger = hu; V.o2 = av.oxygen ? Math.round(o2) : "—"; P.o2 = o2;
  for (const [k, l] of [["me_hp", hp], ["me_hunger", hu], ["me_thirst", th]]){ V[k] = Math.round(l) + "%"; P[k] = l; }
  V.bt = av.body_temperature ? bt.toFixed(1) : "—"; V.btst = bt > 38.5 ? "OVERHEATING" : bt && bt < 35.5 ? "HYPOTHERMIA" : bt ? "NORMAL" : "";
  V.atm = ae.breathable_atmosphere ? "BREATHABLE" : g(f, "actor.environment") ? "NO AIR" : "—"; V.atmsub = ae.breathable_atmosphere ? "Helmet optional" : "Helmet needed";
  const ext = num(ae.external_temperature); V.ext = ext < -270 ? "—" : ext.toFixed(1);
  V.press = num(av.pressure).toFixed(2); V.grav = num(av.gravity).toFixed(2); V.rad = num(ae.ambient_radiation_rate).toFixed(2);
  V.extc = V.ext === "—" ? "—" : V.ext + " °C"; V.radu = V.rad + " rad/s"; V.pressu = V.press + " atm"; V.gravu = V.grav + " G";
  const ix = num(av.intoxication_level); V.bdl = ix ? Math.round(ix * 10) + "%" : "CLEAR"; P.bdl = ix * 10; V.bdlnote = ix ? (ix * 10 > 50 ? "Overdose: get medical help" : "Substances in your system") : "Nothing in your system";
  V.stance = /SEATED/.test(as.locomotion) ? "SEATED" : /EVA/.test(as.locomotion) ? "EVA" : /ON_FOOT/.test(as.locomotion) ? "STANDING" : "—";
  V.uec = D.remote ? "PRIVATE" : as.uec_balance != null ? fmt(as.uec_balance) : "—";
  const s = gl?.state || {}, al = as.location;                       // 5.0: the game's own location; else Game.log
  const tl = (al?.hierarchy || []).map(h => h.display_name || h.id).filter(Boolean);
  const loc = D.demo ? DEMO_LOC : tl.length ? tl : [s.system, s.body, readable(s.location) !== s.body ? readable(s.location) : ""].filter(Boolean);   // (12-26) never Game.log's raw record name
  V.loc = loc.length ? (loc.length > 3 ? loc.slice(1) : loc).join("  ›  ").toUpperCase() : "LOCATION UNKNOWN";     // 4+ levels: the system goes (it's in Status), so the place itself still fits
  const arm = al ? !!al.armistice_zone : !!s.armistice, jur = al?.jurisdiction?.display_name || s.jurisdiction || "";
  V.zone = D.demo ? "OPEN" : arm ? "ARMISTICE" : s.monitored === false ? "UNMONITORED" : (al || s.system) ? "OPEN" : "—";
  V.zonesub = D.demo ? "Hurston Dynamics" : jur; V.zone2 = V.zone; ST.zone = arm ? "info" : s.monitored === false ? "warn" : "";
  const cs = num(as.crime_stat); V.cs = as.crime_stat == null && !D.demo ? "—" : String(cs); ST.cs = cs >= 3 ? "crit" : cs > 0 ? "warn" : "";
  // 5.0 panels (Location, CrimeStat, Tracked contract, Mode, Performance)
  D.path = loc; D.csn = as.crime_stat == null && !D.demo ? -1 : cs;
  V.jur = D.demo ? "Hurston Dynamics" : jur || "—"; V.arm = (al || s.system || D.demo) ? (arm ? "Yes" : "No") : "—";
  const tc = as.tracked_contract?.details;
  if (tc?.title){
    const left = tc.ends_at_unix_ms ? Math.max(0, num(tc.ends_at_unix_ms) - Date.now()) : null;
    V.tc_t = tc.title; V.tc_g = tc.giver_name || ""; V.tc_left = left != null ? hhmmss(left) + " left" : ""; V.tc_o = tc.current_objective?.text || "—";
    V.tc_n = tc.objectives_total ? `${num(tc.objectives_completed)} / ${num(tc.objectives_total)}` : "—";
  } else { V.tc_t = "No tracked contract"; V.tc_g = ""; V.tc_left = ""; V.tc_o = "Track a contract in your mobiGlas to see it here."; V.tc_n = "—"; }
  V.opm = as.operator_mode ? enumL(as.operator_mode, "ACTOR_OPERATOR_MODE_").toUpperCase() : "—";
  if (V.opm === "UNSPECIFIED") V.opm = "—";
  const dbg = f?.game?.debug;
  if (dbg){
    V.pf_fps = dbg.fps ? String(Math.round(dbg.fps)) : "—"; V.pf_ft = dbg.frame_time_ms ? num(dbg.frame_time_ms).toFixed(1) + " ms" : "—";
    V.pf_ping = dbg.network?.ping_ms != null ? Math.round(num(dbg.network.ping_ms)) + " ms" : "—"; V.pf_loss = dbg.network ? num(dbg.network.packet_loss_percent).toFixed(1) + "%" : "—";
    V.pf_sfps = dbg.server?.fps ? String(Math.round(dbg.server.fps)) : "—"; V.pf_hitch = dbg.server ? fmt(dbg.server.hitch_count) : "—"; V.pf_note = "";
  } else { for (const k of ["pf_fps", "pf_ft", "pf_ping", "pf_loss", "pf_sfps", "pf_hitch"]) V[k] = "—";
    V.pf_note = f ? "Turn on Game Telemetry Debug Info in Options › Comms, FOIP, VR & Head Tracking." : ""; }
  // vehicle readouts start empty, so a panel shown outside its own tab never keeps the last ship's numbers
  // vehicle
  if (vs){
    const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {}, se = g(vs, "flight.settings") || {};
    V.vname = (Names.ship(vs.name || vs.class_name) || "—").toUpperCase(); V.vmake = String(vs.manufacturer || Names.maker(vs.class_name || vs.name)).toUpperCase() || "—";
    V.vtype = enumL(vs.type, "VEHICLE_TYPE_");
    const sp = num(fi.speed); V.spd = sp > 99999 ? (sp / 1e6).toFixed(1) + "M" : fmt(sp); V.spd_u = "m/s"; P.spd = clamp(sp / (vs.type === "VEHICLE_TYPE_GROUND" || vs.type === "VEHICLE_TYPE_GRAVLEV" ? 60 : sp > 1300 ? sp : 1300) * 100);
    const mm = String(vs.master_mode?.mode || "");
    V.mode = /NAV/.test(mm) ? "NAV" : /STEALTH/.test(mm) ? "STEALTH" : /SCM/.test(mm) ? "SCM" : vs.type === "VEHICLE_TYPE_GROUND" ? "GROUND" : "—";
    V.spdsub = sp > 100000 ? "QUANTUM TRAVEL" : (V.mode === "NAV" ? "NAV MODE" : V.mode) + (se.ifcs_cruise_mode?.active ? " · CRUISE" : "") + (fi.boost?.engaged ? " · BOOSTING" : "");
    const gc = num(fi.g_meter?.current), gm = num(fi.g_meter?.max) || 9; V.gl = gc.toFixed(1); P.gl = gc / gm * 100; ST.gl = gc / gm > .8 ? "crit" : gc / gm > .6 ? "warn" : "";
    V.hdg = Math.round(num(fi.heading)) % 360; P.hdg = num(fi.heading); V.hdgc = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(num(fi.heading) / 45) % 8];
    V.kmh = sp > 99999 ? "—" : fmt(sp * 3.6);
    const vsi = num(fi.vertical_speed_indicator); V.vsi = (vsi > 0 ? "+" : "") + vsi.toFixed(1); V.vsist = vsi > .5 ? "CLIMBING" : vsi < -.5 ? "DESCENDING" : "LEVEL";
    const alt = num(fi.altitude); V.alt = alt > 1e7 || !isFinite(alt) ? "—" : fmt(alt); V.altsub = `RADAR ${fi.radar_altitude && fi.radar_altitude < 1e7 ? fmt(fi.radar_altitude) + " m" : "—"} · ATMO ${num(fi.atmospheric_density).toFixed(2)}`;
    const h2 = p01(fi.hydrogen_fuel), qf = p01(fi.quantum_fuel); V.h2 = Math.round(h2) + "%"; V.h2v = Math.round(h2); V.h2sub = "HYDROGEN"; P.h2 = h2; V.qf = Math.round(qf) + "%"; P.qf = qf; ST.h2 = h2 < 10 ? "crit" : h2 < 25 ? "warn" : "";
    const bo = fi.boost || {}; V.boost = Math.round(p01(bo.reserves)) + "%"; P.boost = p01(bo.reserves); ST.boost = bo.critical ? "crit" : bo.engaged ? "warn" : "";
    const qa = annOn(vs.annunciators?.qdrv), qt = vs.quantum_travel, qs = String(qt?.state || "");
    const dest = qt?.destination?.display_name || "";
    V.qtst = qt ? (/TRAVELING/.test(qs) ? "TRAVELING" + (dest ? " · " + dest : "") + (qt.eta_seconds ? ` · ${Math.round(qt.eta_seconds)} s` : "")
        : /ALIGNING/.test(qs) ? `ALIGNING · SPOOL ${Math.round(p01(qt.spool_ratio))}% · CAL ${Math.round(p01(qt.calibration_ratio))}%` : /COOLDOWN/.test(qs) ? "COOLING DOWN" : /IDLE/.test(qs) ? (dest ? "READY · " + dest : "DRIVE IDLE") : "DRIVE OFF")
      : sp > 100000 ? "IN QUANTUM" : qa === "warn" ? "SPOOLING · CALIBRATING" : /NAV/.test(mm) ? "DRIVE READY" : "DRIVE IDLE";
    V.qtst = V.qtst.toUpperCase();
    V.qteta = qt && dest ? (`→ ${dest}` + (qt.eta_seconds ? ` · ETA ${hhmmss(qt.eta_seconds * 1000)}` : "") + (qt.remaining_distance_m ? ` · ${(qt.remaining_distance_m / 1e9).toFixed(2)} Gm` : "")).toUpperCase() : "";
    D.wpn = f.weapons?.weapons || []; V.wpreset = f.weapons?.preset_name ? String(f.weapons.preset_name).toUpperCase() : "—";
    const gear = String(fs.gear || ""); V.gear = /DEPLOYED/.test(gear) ? "GEAR DOWN" : /DEPLOYING/.test(gear) ? "DEPLOYING" : /RETRACTING/.test(gear) ? "RETRACTING" : /RETRACTED/.test(gear) ? "GEAR UP" : vs.type === "VEHICLE_TYPE_GROUND" ? "WHEELS" : "—";
    V.mgear = String(V.gear).replace(/^GEAR /, "");
    ST.gearchip = /DEPLOYED/.test(gear) ? "warn" : /ING/.test(gear) ? "flash" : "";
    const hull = vs.health != null ? p01(vs.health) : null; V.hull = hull == null ? "—" : Math.round(hull) + "%"; P.hull = hull ?? 0; ST.hull = hull != null && hull < 25 ? "crit" : hull != null && hull < 50 ? "warn" : "";
    const sh = vs.shields ? p01(vs.shields.level) : null; V.shld = sh == null ? "NONE" : Math.round(sh) + "%"; P.shld = sh ?? 0; ST.shld = sh != null && sh < 25 ? "crit" : sh != null && sh < 50 ? "warn" : "";
    V.shldc = sh == null ? "—" : Math.round(sh) + "%";
    const cms = f.weapons?.countermeasures || [], cm = t => cms.find(c => String(c.type).includes(t));
    V.decoy = cm("DECOY") ? fmt(cm("DECOY").amount) : "—"; V.noise = cm("NOISE") ? fmt(cm("NOISE").amount) : "—";
    const wl = f.weapons?.weapons || []; V.wready = wl.length ? `${wl.filter(w => w.ready_to_fire).length} / ${wl.length}` : "—";
    D.wpnReady = wl.length ? `${wl.filter(w => w.ready_to_fire).length} READY` : "";
    if (/TRAVELING/.test(String(vs.quantum_travel?.state || ""))){   // 5.0 sends no speed or vertical speed in quantum travel
      const qd = num(vs.quantum_travel.remaining_distance_m), qe = num(vs.quantum_travel.eta_seconds);   // average speed to arrival, from the game's own distance and ETA
      const kms = qd && qe > .05 ? qd / qe / 1000 : 0; V.spd = !kms ? "—" : kms >= 1e5 ? (kms / 1e6).toFixed(2) + "M" : fmt(kms); V.spd_u = "km/s"; P.spd = qd ? 100 : 0; V.spdsub = "QUANTUM TRAVEL";
      if (fi.vertical_speed_indicator == null){ V.vsi = "—"; V.vsist = "IN QUANTUM"; } }
    const doors = vs.doors; const locked = /LOCKED/.test(doors?.lock_state || "") && !/UNLOCKED/.test(doors?.lock_state || "");
    D.chips = [V.mode !== "—" && V.mode !== "GROUND" ? [V.mode, V.mode === "NAV" ? "amber" : ""] : null, doors ? [locked ? "DOORS LOCKED" : /OPENED/.test(doors.open_state) ? "DOORS OPEN" : "DOORS UNLOCKED", /OPENED/.test(doors.open_state) ? "amber" : ""] : null,
      qa === "warn" || /ALIGNING/.test(qs) ? ["QT ALIGNING", "amber"] : /TRAVELING/.test(qs) ? ["QUANTUM", "amber"] : null, fs.is_landed && vs.type !== "VEHICLE_TYPE_GROUND" ? ["LANDED", ""] : null].filter(Boolean);
    V.lights = vs.lights_enabled ? "ON" : "OFF"; ST.lights = vs.lights_enabled ? "on" : "";
    V.coupled = se.ifcs_coupled ? (se.ifcs_coupled.active ? "COUPLED" : "DECOUPLED") : "—"; ST.coupled = se.ifcs_coupled?.active ? "on" : se.ifcs_coupled ? "warn" : "";
    V.vtol = /DEPLOYED/.test(fs.vtol || "") ? "ON" : "—"; ST.vtol = /DEPLOYED/.test(fs.vtol || "") ? "on" : "";
    const pw = vs.power || {}; V.ready = pw.powerplants && pw.engines ? "READY" : "OFF"; ST.ready = pw.powerplants && pw.engines ? "on" : "warn";
    V.doors = doors ? (locked ? "LOCKED" : "UNLOCKED") : "—"; ST.doors = locked ? "on" : "";
    const sysOn = PWRS.filter(([k]) => pw[k]).length; V.ppn = `${sysOn} / ${PWRS.length}`; V.pp = pw.powerplants ? "ONLINE" : "OFFLINE"; ST.pp = pw.powerplants ? "on" : "crit";
    V.pwrsum = pw.powerplants ? `${sysOn} OF ${PWRS.length} SYSTEMS POWERED` : "POWERED DOWN";
    for (const [k] of PWRS){ V["sys_" + k] = pw[k] ? "ONLINE" : "OFFLINE"; ST["sys_" + k] = pw[k] ? "on" : ""; }
    D.faces = vs.shields?.faces || null;
  } else D.faces = null;
  // footer
  const seat = vs ? `SEATED / ${enumL(as.crew_role, "ACTOR_CREW_ROLE_")} / ${vs.type === "VEHICLE_TYPE_GROUND" ? "DRIVING" : g(vs, "flight.state.is_landed") ? "LANDED" : "FLIGHT"}` : V.stance === "EVA" ? "EVA" : "ON FOOT";
  return {V, ST, P, seat, ann: vs?.annunciators || {}};
}

/* alerts in words for the strip: the worst first */
function alertText(f, ann){
  const crit = [], warn = [];
  const map = {hit: "UNDER FIRE", misl: "MISSILE", shld: "SHIELDS", cool: "COOLERS", qdrv: "QUANTUM DRIVE", pwr: "POWER", thr: "THRUSTERS", wpn: "WEAPONS", radr: "RADAR", prox: "PROXIMITY"};
  const qtv = g(f, "vehicle.state.quantum_travel"), trav = /TRAVELING/.test(String(qtv?.state || ""));
  for (const a of ["hit", "misl", "shld", "cool", "qdrv", "pwr", "thr", "wpn", "radr", "prox"]){ if (trav && a === "thr") continue;   // THR lights during every jump (recorded 12-19)
    const s = annOn(ann[a]); if (s === "crit") crit.push(map[a]); else if (s === "warn") warn.push(map[a]); }
  for (const a of D.ctx?.alerts || []) if (a.text && !/^(SHLD|HIT|MISL|WPN|COOL|QDRV|PWR|THR|RADR|PROX) /.test(a.text)) (a.lvl === "crit" ? crit : warn).push(a.text.toUpperCase());
  const FT = D.foot; if (FT && !g(f, "vehicle.state")){
    if (FT.noAir && FT.helm && FT.helm !== "on") crit.unshift("HELMET OFF · NO AIR");
    const hurt = FT.inj.map((x, i) => [x.sev, INJ_PART[i].toUpperCase()]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]);
    if (hurt.length) (hurt[0][0] >= 3 ? crit : warn).push("INJURED · " + hurt.slice(0, 2).map(x => x[1]).join(" · ")); }
  if (crit.length) return ["crit", "WARNING · " + crit.slice(0, 3).join(" · ")];
  if (warn.length) return ["warn", "CAUTION · " + warn.slice(0, 3).join(" · ")];
  if (trav) return ["info", "QUANTUM TRAVEL" + (qtv.destination?.display_name ? " · " + String(qtv.destination.display_name).toUpperCase() : "") + (qtv.eta_seconds != null ? " · " + Math.ceil(num(qtv.eta_seconds)) + " S" : "")];
  return ["ok", "ALL SYSTEMS NOMINAL"];
}

/* ---------- derived events (the event log): what changed between frames ---------- */
function events(f, prev, demoEv){
  const now = Date.now(), add = (lvl, text) => { D.ev.unshift({at: now, lvl, text}); if (D.ev.length > 60) D.ev.pop(); };
  if (demoEv && demoEv !== D.lastDemoEv){ add(/fire|lock|hit/i.test(demoEv) ? "crit" : /quantum|gear|spool/i.test(demoEv) ? "warn" : "", demoEv); D.ev[0].demo = 1; }
  D.lastDemoEv = demoEv;
  if (D.demo || !prev) return;
  const vs = g(f, "vehicle.state"), pv = g(prev, "vehicle.state");
  if (vs && !pv) add("", "Now in " + Names.ship(vs.name || vs.class_name).toUpperCase());
  if (!vs && pv) add("", "Left the " + (Names.ship(pv.name || pv.class_name) || "vehicle").toUpperCase());
  if (vs && pv){
    const gq = x => String(g(x, "flight.state.gear") || ""), a = gq(vs), b = gq(pv);
    if (a !== b && /DEPLOYING|RETRACTING/.test(a)) add("warn", /DEPLOYING/.test(a) ? "Gear deploying" : "Gear retracting");
    if (g(vs, "flight.state.is_landed") !== g(pv, "flight.state.is_landed")) add("", g(vs, "flight.state.is_landed") ? "Landed" : "Took off");
    const fa = vs.shields?.faces || [], fb = pv.shields?.faces || [];
    const dropped = fa.map((v, i) => p01(fb[i]) - p01(v) > 3 ? ["front", "rear", "left", "right", "top", "bottom"][i] : null).filter(Boolean);
    if (dropped.length && now - (D.lastHitEv || 0) > 4000){ D.lastHitEv = now; add("crit", "Shields hit · " + dropped.join(", ")); }
    if (vs.health != null && pv.health != null && p01(pv.health) - p01(vs.health) > 1) add("crit", `Hull hit · ${Math.round(p01(vs.health))}%`);
    for (const k of ["misl", "qdrv"]){ const x = annOn(vs.annunciators?.[k]), y = annOn(pv.annunciators?.[k]); if (x !== y && (x === "crit" || x === "warn")) add(x, k === "misl" ? "Missile warning" : "Caution: quantum drive"); }
    if (String(vs.master_mode?.mode) !== String(pv.master_mode?.mode) && vs.master_mode) add("", /NAV/.test(vs.master_mode.mode) ? "NAV mode" : "SCM mode");
  }
}

/* ---------- updating the page in place ---------- */
function collect(){
  const r = D.root; D.els = {b: [...r.querySelectorAll("[data-b]")], p: [...r.querySelectorAll("[data-p]")], st: [...r.querySelectorAll("[data-st]")], arc: [...r.querySelectorAll("[data-arc]")],
    ring: [...r.querySelectorAll("[data-ring]")], tape: [...r.querySelectorAll("[data-tape]")], sys: [...r.querySelectorAll("[data-sys]")], ifs: [...r.querySelectorAll("[data-if]")],
    cfs: [...r.querySelectorAll("[data-cf]")], lamps: [...r.querySelectorAll("[data-lamp]")], ann: [...r.querySelectorAll("[data-ann]")]};
}
function lightUp(el){ if (D.lowfx) return; el.classList.remove("dk-lit"); void el.offsetWidth; el.classList.add("dk-lit"); }
function setText(el, v){ v = String(v); if (el._v === v) return; const had = el._v !== undefined; el._v = v; el.textContent = v; if (had && !el.closest(".dk-foot")) lightUp(el); }
function setSt(el, v){ v = v || ""; if (el.dataset.st === v) return; const had = el._st !== undefined; el._st = v; el.dataset.st = v; if (had && v && v !== "on") lightUp(el); }
function update(R){
  const {V, ST, P} = R, E = D.els;
  for (const el of E.b){ const k = el.dataset.b; if (k in V) setText(el, V[k]); }
  for (const el of E.p){ const k = el.dataset.p; if (k in P){ el.style.setProperty("--p", clamp(P[k]).toFixed(1) + "%"); if (k in ST) setSt(el, ST[k]); else if (el.classList.contains("dk-seg") || el.classList.contains("dk-vbar")) setSt(el, P[k] < 25 ? "crit" : P[k] < 50 ? "warn" : ""); } }
  for (const el of E.arc){ const k = el.dataset.arc; if (k in P) el.style.strokeDasharray = `${(clamp(P[k]) * .75).toFixed(2)} 100`; }
  for (const el of E.ring){ const k = el.dataset.ring; if (k in P) el.style.strokeDasharray = `${clamp(P[k]).toFixed(1)} 100`; const p = el.closest("[data-st]"); if (p && k in ST) setSt(p, ST[k]); }
  for (const el of D.root.querySelectorAll("[data-rose]")){ const v = P[el.dataset.rose]; if (v == null) continue;
    const a = el._a ?? -v; el._a = a + ((((-v - a) % 360) + 540) % 360 - 180); el.style.transform = `rotate(${el._a.toFixed(1)}deg)`; }
  for (const el of E.tape){   // through north (359 → 1) it jumps without the slide, so it doesn't sweep round the whole dial
    const v = P[el.dataset.tape] ?? 0, jump = el._v != null && Math.abs(v - el._v) > 180; el._v = v;
    if (jump){ el.style.transition = "none"; requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = ""; })); }
    el.style.transform = `translateX(${(-(v * 3) + el.parentNode.clientWidth / 2).toFixed(1)}px)`; }
  for (const el of E.sys){ setSt(el, ST["sys_" + el.dataset.sys]); }
  for (const el of E.ifs) setSt(el, ST["if_" + el.dataset.if]);
  for (const el of E.cfs) setSt(el, ST["cf_" + el.dataset.cf]);
  for (const el of E.lamps) setSt(el, ST[el.dataset.lamp]);
  const gc = D.root.querySelector("[data-gearchip]"); if (gc) setSt(gc, ST.gearchip);
  const pp = D.root.querySelector("[data-pp]"); if (pp) setSt(pp, ST.pp);
  for (const k of ["zone"]){ const el = D.root.querySelector(`[data-b="${k}"]`)?.closest(".dk-t"); if (el) setSt(el, ST[k]); }
  { const vs = g(D.frame, "vehicle.state");
    for (const el of D.root.querySelectorAll(".dk-vehicle")){ el.toggleAttribute("data-noshd", !!vs && !vs.shields); el.toggleAttribute("data-nocm", !!vs && V.decoy === "—" && V.noise === "—");
      el.toggleAttribute("data-nogear", !!vs && !g(vs, "flight.state.gear")); }
    // ground vehicles: no shield switch, quantum or gravity lights when the vehicle has none
    const gr = /GROUND|GRAVLEV/.test(vs?.type || ""), pw = vs?.power || {};
    for (const el of D.root.querySelectorAll(".dk-pb")) el.toggleAttribute("data-noshd", gr && !vs.shields);
    for (const el of D.root.querySelectorAll('.dk-pstat [data-stat="qd"]')) el.style.display = gr && !vs.quantum_travel ? "none" : "";
    for (const el of D.root.querySelectorAll('.dk-pstat [data-stat="grav"]')) el.style.display = gr && !pw.gravity_generators ? "none" : ""; }
  { const q = g(D.frame, "vehicle.state.flight.instruments")?.quantum_fuel != null;   // ground vehicles: hydrogen only
    for (const el of D.root.querySelectorAll("[data-qfrow]")) el.hidden = !q; }
  for (const k of ["gl", "h2", "boost"]){ const el = D.root.querySelector(`[data-b="${k}"]`)?.closest(".dk-t"); if (el && !el.closest(".dk-mfdhead")) setSt(el, ST[k]); }
  // chips
  const ch = D.root.querySelector("[data-chips]"); if (ch){ const h = (D.chips || []).map(([t, c]) => `<span class="dk-chip ${c}">${esc2(t)}</span>`).join(""); if (ch._h !== h){ ch._h = h; ch.innerHTML = h; } }
  // shield faces (MFD)
  const fz = D.root.querySelectorAll("[data-face]"); if (fz.length){ const F = D.faces || [];
    fz.forEach((el, i) => { const v = F[i] == null ? null : clamp(p01(F[i])); const a0 = [-135, 45, 135, -45][i] * Math.PI / 180, span = Math.PI / 2 * .86, r1 = 30, r2 = 30 + (v == null ? 0 : 6 + v * .2);
      const pt = (r, a) => `${(60 + r * Math.cos(a)).toFixed(1)} ${(60 + r * Math.sin(a)).toFixed(1)}`;
      el.setAttribute("d", v == null ? "" : `M${pt(r1, a0 - span / 2)} A${r1} ${r1} 0 0 1 ${pt(r1, a0 + span / 2)} L${pt(r2, a0 + span / 2)} A${r2} ${r2} 0 0 0 ${pt(r2, a0 - span / 2)}Z`);
      const st = v == null ? "" : v < 25 ? "crit" : v < 50 ? "warn" : ""; if (el._st !== st){ el._st = st; el.setAttribute("class", st); } }); }
  // annunciators in the strip
  for (const el of E.ann){ const s = annOn(R.ann[el.dataset.ann]); const c = s === "crit" ? "crit" : s === "warn" ? "warn" : s === "ok" ? "ok" : ""; if (el.dataset.st !== c){ el.dataset.st = c; } }
}

/* event log and contracts (rebuilt when they change) */
function logRows(){
  if (D.remote) return [];
  const gl = D.ctx?.gl?.state;
  const rows = D.ev.slice();
  if (!D.demo) for (const e of (gl?.events || []).slice(-30)) rows.push({at: e.at, lvl: /armistice/i.test(e.text) ? "info" : "", text: e.text});
  if (!D.demo) for (const k of (gl?.kills || []).slice(-20)) rows.push({at: k.at, lvl: "ok", text: `${k.level >= 2 ? "Destroyed" : "Disabled"} ${Names.ship(k.class)}${k.npc ? " (NPC)" : ""}`});
  rows.sort((a, b) => b.at - a.at);
  return rows.slice(0, 40);
}
function updateLog(){
  const el = D.root.querySelector("[data-log]"); if (!el) return;
  const rows = logRows(), key = rows.map(r => r.at + r.text).join("|"); if (el._k === key) return;
  const fresh = el._k !== undefined; el._k = key;
  if (D.remote){ el.innerHTML = `<div class="dk-none">Event log isn't shared</div>`; el._k = "remote" + D.remote.id;
    const n = D.root.querySelector('[data-b="logn"]'); if (n) setText(n, "NOT SHARED"); return; }
  el.innerHTML = rows.map((r, i) => `<div class="dk-lr ${r.lvl || ""} ${fresh && i === 0 ? "new" : ""}"><i></i><span>${App.clock(new Date(r.at), true)}</span><b>${esc2(r.text)}</b></div>`).join("") || `<div class="dk-none">Nothing yet this session.</div>`;
  const n = D.root.querySelector('[data-b="logn"]'); if (n) setText(n, rows.length + " entries");
}
function updateExtras(){
  const pe = D.root.querySelector("[data-path]");
  if (pe){ const k = (D.path || []).join("|"); if (pe._k !== k){ pe._k = k;
    pe.innerHTML = (D.path || []).map(x => `<span>${esc2(x)}</span>`).join("") || `<span class="dk-none">Location unknown</span>`; } }
  for (const el of D.root.querySelectorAll("[data-cspips]")){ const n = D.csn ?? -1;
    [...el.children].forEach((i, j) => i.classList.toggle("on", j < n)); el.dataset.st = n >= 3 ? "crit" : n > 0 ? "warn" : ""; }
}
function updateContracts(){
  const el = D.root.querySelector("[data-ctr]"); if (!el) return;
  let list;
  if (D.demo) list = DEMO_CONTRACTS;
  else {
    list = (D.gl?.state?.contracts || []).filter(c => /accept/i.test(c.state)).slice(-3).reverse().map(c => ({title: c.title, kind: "Accepted", where: "", steps: [], reward: ""}));
    const tc = g(D.frame, "actor.state.tracked_contract.details");        // 5.0: the contract you track, with its objective
    if (tc?.title){
      list = list.filter(c => c.title !== tc.title);
      const left = tc.ends_at_unix_ms ? Math.max(0, tc.ends_at_unix_ms - Date.now()) : null;
      list.unshift({title: tc.title, kind: "Tracked" + (tc.giver_name ? " · " + tc.giver_name : ""), where: "",
        steps: [[tc.current_objective?.text || "Objective", tc.objectives_total ? `${num(tc.objectives_completed)} / ${tc.objectives_total}` : ""]],
        reward: left != null ? "" : "", left: left != null ? hhmmss(left) : ""});
    }
  }
  const key = JSON.stringify(list); if (el._k === key) return; el._k = key;
  el.innerHTML = list.map(c => `<div class="dk-c"><small>${esc2(c.kind)}</small><b>${esc2(c.title)}</b>${c.where ? `<div class="dk-cw">${IC.pin}${esc2(c.where)}</div>` : ""}
    ${c.steps.map(([s, n]) => `<div class="dk-cs"><i></i><span>${esc2(s)}</span><em>${esc2(n)}</em></div>`).join("")}${c.reward ? `<div class="dk-cr"><span>Reward</span><b>${esc2(c.reward)}</b></div>` : ""}${c.left ? `<div class="dk-cr"><span>Time left</span><b>${esc2(c.left)}</b></div>` : ""}</div>`).join("")
    || `<div class="dk-none">${D.remote ? "No tracked contract" : "No contracts"}</div>`;
  const n = D.root.querySelector('[data-b="ctrn"]'); if (n) setText(n, list.length ? String(list.length).padStart(2, "0") + " ACTIVE" : "NONE");
}
/* weapons list (Flight, 16:9) */
function updateWeapons(){
  const el = D.root.querySelector("[data-wpns]"); if (!el) return;
  const L = D.wpn || [], key = JSON.stringify(L); if (el._k === key) return; el._k = key;
  el.innerHTML = L.map((w, i) => `<div class="dk-wr" data-st="${w.ready_to_fire ? "on" : w.is_powered ? "avail" : ""}"><span>${String(i + 1).padStart(2, "0")}</span><b>${esc2(Names.weapon(w.name) || "Weapon")}</b><em>${w.ready_to_fire ? "READY" : w.is_powered ? "POWERED" : "OFF"}</em></div>`).join("")
    || `<div class="dk-none">No weapons</div>`;
}
/* vitals trend (On foot, 16:9): a sample every 2 s, 5 minutes kept; the demo fills its history at once */
const TR = {hr: [40, 180], thirst: [0, 100], hunger: [0, 100], o2: [0, 100]};
function sampleOf(f){ const av = g(f, "actor.vitals") || {}; return {hr: num(av.heart_rate), thirst: gp(av.thirst), hunger: gp(av.hunger), o2: gp(av.oxygen)}; }
function trackTrends(f, remote){
  const now = Date.now(); D.hist ||= [];
  if (!remote && D.demo && !D.histDemo){ D.histDemo = true; D.hist = []; const T = (now - D.t0) / 1000; for (let k = 149; k > 0; k--) D.hist.push({t: now - k * 2000, ...sampleOf(demoFrame(T - k * 2).f)}); }
  if (!remote && !D.demo && D.histDemo){ D.histDemo = false; D.hist = []; }
  if (D.hist.length && now - D.hist[D.hist.length - 1].t < 2000) return false;
  if (!g(f, "actor.vitals")) return false;
  D.hist.push({t: now, ...sampleOf(f)}); while (D.hist.length && now - D.hist[0].t > 300000) D.hist.shift();
  return true;
}
function updateTrends(force){
  const el = D.root.querySelector("[data-trend]"); if (!el) return;
  if (!force && el._n === D.hist?.length && el._t === D.hist?.[D.hist.length - 1]?.t) return;
  const H = D.hist || []; el._n = H.length; el._t = H[H.length - 1]?.t;
  const now = Date.now();
  for (const [k, [lo, hi]] of Object.entries(TR)){
    const p = el.querySelector(`[data-tr="${k}"]`); if (!p) continue;
    p.setAttribute("d", H.map((s, i) => `${i ? "L" : "M"}${(300 - (now - s.t) / 300000 * 300).toFixed(1)} ${(96 - clamp((s[k] - lo) / (hi - lo) * 100) * .92).toFixed(1)}`).join(""));
  }
  const gr = el.querySelector(".gr"); if (gr && !gr.childNodes.length) gr.innerHTML = [25, 50, 75].map(y => `<line x1="0" x2="300" y1="${y}" y2="${y}"/>`).join("") + [60, 120, 180, 240].map(x => `<line y1="0" y2="100" x1="${x}" x2="${x}"/>`).join("");
}
/* the heartbeat trace: a beat every 60/bpm seconds, drawn as it scrolls */
function ecgStep(){
  const p = D.root?.querySelector("[data-ecg]"); if (!p) return;
  const bpm = Math.max(40, num(D.frame?.actor?.vitals?.heart_rate) || 70), now = performance.now() / 1000;
  const per = 60 / bpm, W = 200, span = 4;            // 4 s across
  let d = ""; const t0 = now - span;
  for (let x = 0; x <= W; x += 2){ const t = t0 + x / W * span, ph = ((t % per) + per) % per / per; let y = 25;
    if (ph > .1 && ph < .16) y = 25 - Math.sin((ph - .1) / .06 * Math.PI) * 3;
    else if (ph > .22 && ph < .25) y = 25 + (ph - .22) / .03 * 4; else if (ph >= .25 && ph < .29) y = 29 - (ph - .25) / .04 * 26; else if (ph >= .29 && ph < .33) y = 3 + (ph - .29) / .04 * 28;
    else if (ph >= .33 && ph < .36) y = 31 - (ph - .33) / .03 * 6; else if (ph > .45 && ph < .58) y = 25 - Math.sin((ph - .45) / .13 * Math.PI) * 5;
    d += (x ? "L" : "M") + x + " " + y.toFixed(1); }
  p.setAttribute("d", d);
}

/* ---------- hologram of the vehicle you're in ---------- */
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
function shipsIndex(){
  if (!D.ships && !D.shipsAsked){ D.shipsAsked = true; fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : []).then(L => { D.ships = L || []; }).catch(() => { D.ships = []; }); }
  return D.ships || [];
}
function packId(cls){
  if (!cls) return ""; const L = shipsIndex(), c = String(cls).toLowerCase(); let best = "";
  for (const s of L){ const k = s.id.toLowerCase(); if ((c === k || c.startsWith(k + "_")) && k.length > best.length) best = s.id; }
  return best;
}
/* NAV / SCM swap (KinaImma 12-19): a banner over the hologram for a couple of seconds, so the switch is hard to miss.
   Animated per frame (not CSS) so it keeps time with the hologram. */
function modeAlert(slot, m){
  if (!m) return;
  if (D.lastMode === undefined || D.lastModeShip !== D.vship){ D.lastMode = m; D.lastModeShip = D.vship; return; }   // not on load or a new ship
  if (m === D.lastMode) return; D.lastMode = m;
  slot.querySelector(".dk-modeal")?.remove();
  const el = document.createElement("div"); el.className = "dk-modeal " + m;
  el.innerHTML = m === "nav" ? `<i></i><div><b>NAV MODE</b><small>Shields off · drive spooling</small><span></span></div><i></i>`
    : `<i></i><div><b>SCM MODE</b><small>Shields charging</small><span></span></div><i></i>`;
  slot.appendChild(el);
  const t0 = performance.now(), wipe = el.querySelector("span"), ch = el.querySelectorAll("i"), box = el.querySelector("div");
  const step = () => { if (!el.isConnected) return; const t = (performance.now() - t0) / 1000;
    if (t > 2.6){ el.remove(); return; }
    const sx = t < .18 ? .1 + .94 * (t / .18) : t < .28 ? 1.04 - .04 * ((t - .18) / .1) : 1;
    const op = t < .12 ? t / .12 : t < .34 ? (Math.floor(t * 30) % 2 ? .45 : 1) : t > 2.15 ? Math.max(0, 1 - (t - 2.15) / .45) : 1;
    el.style.opacity = op; box.style.transform = `scaleX(${sx.toFixed(3)})`; el.style.transform = t > 2.15 ? `translateY(${(-(t - 2.15) * 18).toFixed(1)}px)` : "";
    wipe.style.transform = `translateX(${(-120 + Math.min(1, Math.max(0, (t - .15) / .9)) * 240).toFixed(0)}%)`;
    const c = Math.sin(t * 12) * 4; ch[0].style.transform = `translateX(${c.toFixed(1)}px)`; ch[1].style.transform = `translateX(${(-c).toFixed(1)}px)`;
    requestAnimationFrame(step); };
  step();
}
async function holo(vs){
  const slot = D.root.querySelector("[data-holo]"); if (!slot) return;
  const id = vs ? packId(vs.class_name) : "";
  if (!id && !D.vloading){ parkViewer(); return; }   // out of the seat: the last ship waits for you to sit back down
  if (!D.vhost){ D.vhost = document.createElement("div"); D.vhost.className = "m3d-host dk-vhost"; }
  if (D.vhost.parentNode !== slot) slot.prepend(D.vhost);
  { const want = slot.closest(".dk-mfdp") ? "top" : "34"; if (D.viewer && D.vview !== want){ D.viewer.setView?.(want); D.vview = want; } }   // the MFD's self status looks down on the ship
  D.viewer?.setPaused?.(false);   // kept from before (same ship): straight back, nothing reloads
  if (id !== D.vship && !D.vloading){
    D.vloading = true; D.vship = id; slot.classList.add("busy");
    if (D.viewer){ D.viewer.dispose(); D.viewer = null; }
    // holoOnly: only ever the hologram, so no textured materials are built (the slow part); holo: from the first frame
    if (id) try { const mod = await import("/js/m3d/viewer.js"); D.viewer = await mod.createShipViewer(D.vhost, id, {pins: false, view: "34", zoom: .95, holoOnly: true, holo: "holo", holoColor: 0x5fe3ff, fx: true}); D.lastHull = null; }
      catch(e){ D.viewer = null; }
    D.vloading = false; D.vview = "34"; slot.classList.remove("busy");
    if (D.viewer && !D.vhost.isConnected) D.viewer.setPaused?.(true);   // you left while it loaded
  }
  if (D.viewer && vs && !D.dead){
    const pw = vs.power || {}, shOn = (pw.shield_generators || pw.shield_emitters) && pw.powerplants;
    D.viewer.shields?.(shOn ? D.faces || [] : [], 0x5fe3ff);       // NAV or no power: the wall drains and stays down
    const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {}, qt = vs.quantum_travel || {};
    D.viewer.fx?.({power: pw.powerplants ? 1 : 0, landed: !!fs.is_landed, speed: num(fi.speed), vs: num(fi.vertical_speed_indicator), g: num(fi.g_meter?.current) || 1,
      hdg: fi.heading != null ? num(fi.heading) : null, qt: String(qt.state || ""), spool: num(qt.spool_ratio), cal: num(qt.calibration_ratio),
      boost: fi.boost?.engaged ? Math.max(.35, num(fi.boost.output)) : 0, misl: /MAJOR|MINOR/.test(vs.annunciators?.misl || ""),
      mode: /NAV/.test(String(vs.master_mode?.mode || "")) ? "nav" : "scm"});
    modeAlert(slot, /NAV/.test(String(vs.master_mode?.mode || "")) ? "nav" : vs.master_mode ? "scm" : "");
    // which side the hits come from: the shield face that dropped most in the last 3 s (faces: front, back, left, right)
    const F = (vs.shields?.faces || []).map(p01), LF = D.lastFaces || [], now = Date.now();
    if (F.length === 4 && LF.length === 4){ let best = -1, drop = 1; F.forEach((v, i) => { if (LF[i] - v > drop){ drop = LF[i] - v; best = i; } });
      if (best >= 0) D.hitSide = {side: ["front", "back", "left", "right"][best], at: now}; }
    D.lastFaces = F;
    const hull = vs.health != null ? p01(vs.health) : null;
    if (hull != null && D.lastHull != null && hull < D.lastHull - .5) D.viewer.hullHit?.();
    if (hull != null && D.lastHull != null && hull < D.lastHull - 25) D.hullDrop = Date.now();
    if (hull != null) D.viewer.hullDamage?.(hull / 100, D.hitSide && now - D.hitSide.at < 3000 ? D.hitSide.side : null);
    D.lastHull = hull;
  }
}

/* ---------- death (KinaImma 2026-12-19) ----------
   The game's ACTOR_DEAD event (telemetry) starts it; Game.log says what happened to the ship ("<Vehicle Destroyed> …
   reason [Collision] … killer '…'") and which damage part took the fatal hit ("<FatalCollision> … [Part: Nose"). Died
   in a ship: the hologram breaks apart from that part, with a card over it, until you respawn (your health comes back). */
const REASON = {Collision: "Collision", Combat: "Combat", SelfDestruct: "Self-destruct", BoundaryViolation: "Left the play area", GameRules: "Game rules", Ejection: "Ejected", Crash: "Crash"};
const prettyPart = n => String(n || "").replace(/^(geo|m|dbr|mesh|anim)_/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().toLowerCase().replace(/^./, c => c.toUpperCase());
const prettyThing = n => { const c = String(n || "").replace(/_\d{6,}$/, ""); if (!c) return "";
  if (Names.isClass?.(c) && packId(c)) return Names.ship(c);
  return prettyPart(c.split("_")[0]); };   // HangarDoor_XLTop_Rund → Hangar door
function deathWatch(ctx, f){
  if (D.remote) return;
  const now = Date.now(), vs = f ? g(f, "vehicle.state") : null;
  if (vs && !D.dead) D.lastVs = {vs, at: now, ship: D.vship};
  if (D.dead?.test) return;
  if (!D.demo){
    const ev = (ctx.state?.events || []).filter(e => /ACTOR_DEAD/.test(e.type || "")).pop();
    if (ev && ev.at > (D.deadSeen || 0)){ D.deadSeen = ev.at; if (!D.dead && now - ev.at < 15000) startDeath(ev.at); }
  }
  const rs = D.demo ? null : (ctx.state?.events || []).filter(e => /ACTOR_RESPAWN/.test(e.type || "")).pop();
  if (D.dead && rs && rs.at > D.dead.at){ endDeath(); return; }
  if (D.dead && now - D.dead.at > 2500){
    const h = f ? g(f, "actor.vitals.health.current") : null;
    if ((h != null && num(h) > 0) || vs || D.demo) endDeath();                // respawned (or back in a seat)
  }
}
function startDeath(at, test){
  const lv = D.lastVs && at - D.lastVs.at < 6000 ? D.lastVs : null, vs = lv?.vs || null;
  D.dead = {at, test: !!test, vs, ship: vs ? packId(vs.class_name) || lv.ship : "", name: vs ? Names.ship(vs.name || vs.class_name) : "",
    wreck: test?.wreck || null, hull: null, broke: false, drop: D.hullDrop && at - D.hullDrop < 6000};
  if (!test) D.ev.unshift({at: Date.now(), lvl: "crit", text: vs ? `Killed aboard the ${(D.dead.name || "ship").toUpperCase()}` : "You died"});
  if (D.dead.ship) fetch(m3url(`item/hull.${D.dead.ship}.json.gz`)).then(r => r.ok ? r.json() : null).catch(() => null).then(h => { if (D.dead) D.dead.hull = h || false; });
  else D.dead.hull = false;
  D.viewer?.hullHit?.();
  if (!test) (async () => {                 // Game.log's lines come within a second or two of the event
    for (let i = 0; i < 10 && D.dead && !D.dead.wreck; i++){
      try { const w = (await App.api("/api/gamelog"))?.state?.wreck;
        if (w && D.dead && Math.abs(w.at - D.dead.at) < 20000 && (!D.dead.ship || String(w.class).toLowerCase().startsWith(D.dead.ship.toLowerCase().split("_").slice(0, 2).join("_")))) D.dead.wreck = w; } catch(e){}
      if (D.dead && !D.dead.wreck) await new Promise(r => setTimeout(r, 600)); }
  })();
}
function endDeath(){
  D.viewer?.unwreck?.(); D.dead = null; D.lastHull = null;
  D.root?.querySelectorAll(".dk-dead").forEach(el => el.remove());
  D.root?.querySelector("[data-dkbody]")?.classList.remove("dead");
}
/* in the holo slot: break the ship apart once Game.log has said what happened (or a few seconds have passed) */
function deathHolo(){
  const d = D.dead; if (!d || d.broke || !D.viewer || D.vship !== d.ship) return;
  const wait = Date.now() - d.at;
  if (d.hull === null && wait < 4000) return;
  if (!d.wreck && wait < 6000) return;
  const destroyed = d.wreck ? d.wreck.level >= 2 || d.wreck.reason !== "Ejection" : d.drop;    // no Game.log: a hull that just fell hard
  d.broke = true;
  if (destroyed) D.viewer.wreck?.({part: d.wreck?.part || "", hull: d.hull || null});
}
function deathCard(){
  const d = D.dead, w = d.wreck, waitG = !w && Date.now() - d.at < 6000 && d.ship;
  const title = w ? (w.level >= 2 ? "Ship destroyed" : "Ship disabled") : d.ship ? (waitG ? "Signal lost" : "You died") : "You died";
  const rows = [];
  if (w){ rows.push(["Cause", REASON[w.reason] || prettyPart(w.reason)]);
    if (w.hit) rows.push(["Hit", prettyThing(w.hit)]);
    if (w.part) rows.push(["Fatal hit", prettyPart(w.part)]);
    if (w.killer) rows.push(["By", w.killer]); }
  else if (d.ship && !waitG) rows.push(["Cause", "Unknown"]);
  const t = Math.max(0, Math.round((Date.now() - d.at) / 1000));
  return `<div class="dk-dd-t"><i></i><b>${esc2(title)}</b><i></i></div>
    ${d.name ? `<div class="dk-dd-s">${esc2(d.name)}</div>` : ""}
    ${rows.length ? `<div class="dk-dd-r">${rows.map(([k, v]) => `<div><span>${esc2(k)}</span><b>${esc2(v)}</b></div>`).join("")}</div>` : waitG ? `<div class="dk-dd-r"><div><span>Reading Game.log</span><b class="dk-dd-dots">···</b></div></div>` : ""}
    <div class="dk-dd-w"><span class="dot"></span>${d.test && D.demo ? "Demo · " : ""}Waiting for respawn · <b>${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}</b></div>`;
}
function deathUi(body){
  const d = D.dead; if (!d) return;
  body.classList.add("dead");
  const slot = d.ship ? body.querySelector("[data-holo]") : null, host = slot || body;
  let el = host.querySelector(":scope > .dk-dead");
  if (!el){ D.root.querySelectorAll(".dk-dead").forEach(x => x.remove()); el = document.createElement("div"); el.className = "dk-dead" + (slot ? "" : " full"); host.appendChild(el); }
  const h = deathCard(); if (el._h !== h){ el._h = h; el.innerHTML = h; }
  el.dataset.kind = d.wreck ? (d.wreck.level >= 2 ? "destroyed" : "disabled") : "died";
}
/* ---------- show / hide / refresh ---------- */
function wantTab(f){
  const vs = g(f, "vehicle.state");
  if (!vs) return "foot";
  return vs.type === "VEHICLE_TYPE_GROUND" || vs.type === "VEHICLE_TYPE_GRAVLEV" ? "ground" : "flight";
}
function build(){
  if (!D.gpuSaid && App.gpu?.().software){ D.gpuSaid = true; setTimeout(() => App.toast("3D views are drawn on the CPU here, so holograms will be slow. Interlink settings has more.", true), 1500); }
  const body = D.root.querySelector("[data-dkbody]");
  if (D.tab === "fleet"){ body.className = "dk-body dk-fleet"; body.innerHTML = fleetHtml(); D.page = "fleet"; collect(); return; }
  if (D.tab === "party"){ body.className = "dk-body dk-party"; body.innerHTML = `<div class="dk-pgrid" data-pgrid></div>`; D.page = "party"; D.pkey = ""; collect(); return; }
  body.className = "dk-body";
  const L = layoutOf(D.tab);
  if (L){
    body.innerHTML = layoutHtml(L) + (D.tab === "custom" && !L.length && !D.edit ? `<div class="dk-empty"><div><b>Custom tab</b>
      <p>Build your own tab from any panel in Interlink, such as flight readouts next to your vitals and party.</p><button class="dk-btn" data-dk="edit">+ Add panels</button></div></div>` : "");
    if (D.edit) decorate(body);
  } else
  body.innerHTML = {foot: pageFoot, flight: pageFlight, ground: pageGround, mfd: pageMfd}[D.tab]()
    + (D.tab === "foot" ? "" : `<div class="dk-novh"><b>Not in a vehicle</b></div>`);
  D.page = D.tab; parkViewer();   // the ship stays loaded (switching tabs used to throw it away and load it again)
  collect();
  for (const el of body.querySelectorAll(".dk-t")) el.classList.add("dk-in");     // power-up animation
}
function fleetHtml(){
  const fl = App.byId.fleet; if (!fl) return `<div class="dk-none">Fleet isn't available.</div>`;
  return `<div class="dk-fleetwrap">${fl.renderBody()}</div>`;
}
/* the tabs: your order, without the ones you hid (Interlink › Settings, or ✕ on a tab in edit mode) */
function tabOrder(){
  const o = D.cfg.tabs?.order || [], all = TABS.map(t => t[0]);
  return [...o.filter(k => all.includes(k)), ...all.filter(k => !o.includes(k))];
}
const tabHidden = k => !!D.cfg.tabs?.hidden?.includes(k);
const visTabs = () => tabOrder().filter(k => !tabHidden(k));
function renderTabs(){
  const key = JSON.stringify([tabOrder(), D.cfg.tabs?.hidden || [], !!D.edit]); if (D.tabKey === key) return; D.tabKey = key;
  const vis = visTabs();
  H("tabs").innerHTML = vis.map(k => `<button class="dk-tab" data-dktab="${k}"><span>${TABNAME[k]}</span>${D.edit && vis.length > 1 ? `<i class="dk-tabx" data-dktabx="${k}" title="Hide this tab">✕</i>` : ""}</button>`).join("");
}
/* (12-25) when the tab row is too narrow and scrolls, the tab you're on stays in view */
function showTab(){ const on = D.root?.querySelector(".dk-tab.on"), row = H("tabs"); if (!on || !row || row.scrollWidth <= row.clientWidth) return;
  const l = on.offsetLeft - row.offsetLeft, r = l + on.offsetWidth;
  if (l < row.scrollLeft) row.scrollLeft = l - 8; else if (r > row.scrollLeft + row.clientWidth) row.scrollLeft = r - row.clientWidth + 24; }
function tabs(){
  renderTabs();
  for (const b of D.root.querySelectorAll("[data-dktab]")) b.classList.toggle("on", b.dataset.dktab === D.tab);
  if (D.tabSeen !== D.tab){ D.tabSeen = D.tab; showTab(); }
  const eb = D.root.querySelector('[data-dk="edit"]'); eb.classList.toggle("on", !!D.edit); eb.disabled = !!D.remote;
  eb.title = "Edit layout";
  D.root.querySelector('[data-dk="auto"]').classList.toggle("on", !!D.cfg.autoTab);
}
// demo: fill the event log with what the loop "already did", so a fresh demo doesn't open on a near-empty log
function demoBackfill(){
  if (D.evDemo) return; D.evDemo = true;
  const now = Date.now(), T = (now - D.t0) / 1000; let last = "";
  D.ev = D.ev.filter(e => !e.demo);
  for (let s = Math.max(0, T - DEMO_LEN + 1); s < T; s += .5){ const e = demoFrame(s).ev;
    if (e && e !== last) D.ev.unshift({at: now - (T - s) * 1000, demo: 1, lvl: /fire|lock|hit/i.test(e) ? "crit" : /quantum|gear|spool/i.test(e) ? "warn" : "", text: e});
    last = e; }
  D.ev = D.ev.slice(0, 60); D.lastDemoEv = demoFrame(T).ev;
}
/* ctx: {frame, demo, state, gl, alerts, cfg, rate} */
function show(ctx){
  ensureRoot(); D.ctx = ctx; D.cfg = ctx.cfg; migrateLay();
  if (!D.started){ D.started = true; if (!D.tabSet && TABS.some(t => t[0] === ctx.cfg.tab)) D.tab = ctx.cfg.tab; if (ctx.cfg.autoTab == null) ctx.cfg.autoTab = true; } D.lowfx = !!ctx.cfg.lowFx;
  document.body.classList.add("dk-on"); D.root.classList.toggle("lowfx", D.lowfx); shape();
  let f = ctx.frame, demoEv = "";
  D.demo = !f && ctx.cfg.demo !== false;
  if (D.demo){ const r = demoFrame((Date.now() - D.t0) / 1000); f = r.f; demoEv = r.ev; demoBackfill(); }
  D.root.classList.toggle("demo", D.demo);
  /* a crew member's readouts (read-only): their shared frame, their location, no event log, their own vitals trend */
  const P = party(), R0 = D.who && P ? P.list.find(x => x.id === D.who && !x.you) : null;
  if (D.who && !R0) D.who = "";
  let gl = ctx.gl, remote = null;
  if (R0){
    remote = R0; D.demo = P.demo;
    f = P.demo ? demoFrame((Date.now() - D.t0) / 1000 + 23 * (1 + P.list.indexOf(R0))).f : R0.st.tele || null;
    const l = R0.st.loc || {};
    gl = {state: {system: l.system || "", body: l.body || "", location: l.place || "", armistice: !!l.armistice, jurisdiction: l.jur || "", events: [], contracts: []}};
  }
  D.remote = remote; D.gl = gl; whoBar(P);
  D.root.classList.toggle("remote", !!remote);
  if (tabHidden(D.tab)){ const v = visTabs(); D.tab = v.includes(D.cfg.tab) ? D.cfg.tab : v[0] || "foot"; }
  deathWatch(ctx, f);
  if (D.cfg.autoTab && f && !NOSEAT.has(D.tab) && !(D.dead && D.dead.ship)){ const w = wantTab(f); if (w !== D.tab && !tabHidden(w)){ D.tab = w; if (!remote) D.cfg.tab = w; } }
  if (D.page !== D.tab) build();
  tabs();
  D.frame = f;
  if (!remote){ events(f, D.myPrev, demoEv); D.myPrev = f; }
  // header
  const live = ctx.state?.status === "live";
  if (remote){
    const ago = Math.max(0, Math.round((Date.now() - (remote.seen || Date.now())) / 1000));
    H("src").textContent = "CREW"; H("srcsub").textContent = `read-only${!P.demo && ago > 3 ? " · " + ago + " s ago" : ""}`;
    D.root.querySelector('[data-dk="src"]').dataset.st = P.demo ? "demo" : f ? "live" : "off";
  } else {
  H("src").textContent = D.demo ? "DEMO" : live ? "LIVE" : f ? "STALE" : "OFFLINE";
  H("srcsub").textContent = D.demo ? (ctx.state?.enabled ? "waiting for the game" : "not connected") : live ? (ctx.state.rate ? ctx.state.rate + " updates/s" : "game connected") : (ctx.state?.status || "");
  D.root.querySelector('[data-dk="src"]').dataset.st = D.demo ? "demo" : live ? "live" : "off";
  }
  teleNotice(remote);
  if (D.tab === "fleet") { D.root.querySelector('[data-dk="popself"]').title = "Open Fleet in its own window"; }
  // footer
  const R = values(f, gl);
  let [lvl, txt] = alertText(f, R.ann);
  if (D.dead && !remote){ const w = D.dead.wreck; lvl = "crit"; txt = w ? `${w.level >= 2 ? "SHIP DESTROYED" : "SHIP DISABLED"} · ${(REASON[w.reason] || w.reason).toUpperCase()} · WAITING FOR RESPAWN` : "YOU DIED · WAITING FOR RESPAWN"; }
  const stE = H("state"); if (stE.dataset.st !== lvl){ stE.dataset.st = lvl; lightUp(stE); } setText(H("statetxt"), D.demo && lvl === "ok" ? "ALL SYSTEMS NOMINAL" : txt);
  D.root.dataset.alert = lvl;
  setText(H("seat"), R.seat);
  const dbg = g(f, "game.debug"), ping = num(dbg?.network?.ping_ms);
  setText(H("rate"), D.demo ? "DEMO · NO LIVE DATA" : live ? (dbg?.fps ? `FPS ${Math.round(dbg.fps)} · PING ${ping ? Math.round(ping) + " MS" : "—"}${dbg.server?.fps ? " · SERVER " + Math.round(dbg.server.fps) : ""}` : `${ctx.state.rate || "—"} UPDATES/S`) : String(ctx.state?.status || "off").toUpperCase());
  if (D.page === "party") partyUpdate(P);
  else if (D.page !== "fleet"){
    const body = D.root.querySelector("[data-dkbody]"), novh = (D.page === "flight" || D.page === "ground" || D.page === "mfd" || !!layoutOf(D.page)) && !g(f, "vehicle.state") && !(D.dead && D.dead.ship && !remote);
    if (body.classList.contains("novh") !== novh) body.classList.toggle("novh", novh);
    if (novh){ const seated = /SEATED/.test(g(f, "actor.state.locomotion") || ""), nv = body.querySelector(".dk-novh");   // seated, but the game sends nothing for this vehicle (URSA, 12-19)
      if (nv && nv._seated !== seated){ nv._seated = seated; nv.innerHTML = seated ? `<b>No vehicle data</b>`
        : `<b>Not in a vehicle</b>`; } }
    D.hist = (D.hists ||= {})[remote ? remote.id : "me"] ||= [];
    if (remote && remote.st.tele == null && !P.demo){ D.hist.length = 0; }
    trackTrends(f, !!remote); D.hists[remote ? remote.id : "me"] = D.hist;
    update(R); updateLog(); updateContracts(); updateWeapons(); updateTrends(); updateExtras(); updateFlight(); updateFoot(f);
    if (body.querySelector("[data-pgrid]")) partyUpdate(P);
    moreBelow(body);
    if (body.querySelector("[data-holo]")) holo(D.dead && D.dead.ship && !remote ? D.dead.vs : g(f, "vehicle.state"));
    if (D.dead && !remote){ deathHolo(); deathUi(body); } else if (body.classList.contains("dead")) endDeath();
  }
  else update(R);
  tick();
}
/* layout by shape: wide terminal (about 2.3:1 and wider), standard (16:9 / 16:10, the default), narrow (pop-outs, portrait) */
function shape(){
  if (!D.root) return;
  const w = window.innerWidth, h = window.innerHeight, r = w / Math.max(1, h);
  const s = r >= 2.3 ? "wide" : (r < 1.2 || w < 1000) ? "narrow" : "std";
  if (D.root.dataset.shape !== s){ D.root.dataset.shape = s; if (D.els) for (const el of D.els.tape) el.style.transform = ""; }
}
window.addEventListener("resize", shape);
{ let t = 0; window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(showTab, 150); }); }
function tick(){
  if (!D.root) return;
  const hudOk = !D.remote && !!App.byId.hud?.state?.()?.available;
  if (D.root.classList.contains("dk-hudok") !== hudOk) D.root.classList.toggle("dk-hudok", hudOk);
  setText(H("clock"), App.clock(new Date(), true));
  setText(H("sess"), hhmmss(Date.now() - D.t0));
}
/* ---------- On foot: you, from Game.log (gear, injuries) and telemetry (air, health) ---------- */
const AIM_YAW = 1.2;   // radians: the rifle stance stands side-on; turned so the gun points across, toward you (the pistol stance less)
const INJ_PART = ["Head", "Torso", "Left arm", "Right arm", "Left leg", "Right leg"], INJ_SEV = ["", "MINOR", "MODERATE", "SEVERE"];
const GEAR_ROWS = [["weapon_attach_hand_right", "In hand"], ["wep_stocked_2", "Primary"], ["wep_stocked_3", "Secondary"], ["wep_sidearm", "Sidearm"], ["utility_attach_1", "Utility 1"], ["utility_attach_2", "Utility 2"]];
// the demo: an ADP-mk4 in Red Alert, rifle on the back, a few injuries partway through
function demoFoot(){
  const t = (Date.now() - D.t0) / 1000 % 120, A = "_iae2022_01";
  const gear = {Armor_Undersuit: {class: "cds_undersuit_01_01_01"}, Armor_Torso: {class: "cds_armor_heavy_core_01" + A}, Armor_Arms: {class: "cds_armor_heavy_arms_01" + A},
    Armor_Legs: {class: "cds_armor_heavy_legs_01" + A}, Armor_Helmet: {class: "cds_armor_heavy_helmet_01" + A}, backpack: {class: "cds_combat_heavy_backpack_01" + A},
    wep_stocked_2: {class: "behr_rifle_ballistic_01"}, wep_sidearm: {class: "klwe_pistol_energy_01"}, utility_attach_1: {class: "grin_multitool_01_default_tractorbeam"},
    medPen_attach_1: {class: "crlf_consumable_healing_01"}, medPen_attach_2: {class: "crlf_consumable_healing_01"}, grenade_attach_1: {class: "ksar_gren_frag_01"}};
  const inj = Array.from({length: 6}, () => ({sev: 0, tier: 0, at: 0}));
  if (t > 30){ gear.weapon_attach_hand_right = gear.wep_stocked_2; delete gear.wep_stocked_2; }
  if (t > 40) inj[3] = {sev: t > 60 ? 3 : t > 50 ? 2 : 1, tier: t > 60 ? 1 : t > 50 ? 2 : 3, at: Date.now()};
  if (t > 55) inj[1] = {sev: 1, tier: 3, at: Date.now()};
  if (t > 70) inj[4] = {sev: 2, tier: 2, at: Date.now()};
  return {gear, inj};
}
async function gearNames(){
  const t = Names.gearTable(); if (t && D.gn !== t){ D.gn = t; D.footKey = ""; }
}
const gName = c => Names.gear(c);
const readable = s => s && !/_/.test(s) ? s : "";   // a place name people read, not a record name (AsteroidClusterBase_Nyx_…)
// the foot state: Game.log's gear and injuries (injuries from before your last death don't count)
function footState(f){
  if (D.demo) return demoFoot();
  const st = D.gl?.state || {}, deaths = (D.ctx?.state?.events || []).filter(e => /ACTOR_(DEAD|RESPAWN)/.test(e.type || "")).map(e => e.at || 0);
  D.deathAt = Math.max(D.deathAt || 0, ...deaths, st.diedAt || 0, 0);   // (12-27) Game.log's deaths too (a suicide sent no telemetry death)
  const inj = (st.inj || []).map(x => x && x.at > D.deathAt ? x : {sev: 0, tier: 0, at: 0});
  while (inj.length < 6) inj.push({sev: 0, tier: 0, at: 0});
  return {gear: st.gear || {}, inj};
}
/* a crew member's armour and gear for On foot (12-25: crew always showed the bare body here). Fleet shares it as "kit":
   p = the worn pieces' classes, h = the item in hand, s = holstered items by port, hm = the helmet (on/hook/off),
   hk = the helmet on the belt, f = female. Back into the gear map the figure and the Loadout tile read: each piece
   goes to its slot by the item database's type, or by its class name. */
const KIT_SLOT = {Char_Armor_Undersuit: "Armor_Undersuit", Char_Armor_Torso: "Armor_Torso", Char_Armor_Arms: "Armor_Arms", Char_Armor_Legs: "Armor_Legs", Char_Armor_Backpack: "backpack", Char_Armor_Helmet: "Armor_Helmet"};
function kitSlot(c){
  const t = typeof ItemDB !== "undefined" ? ItemDB.armor(c)?.t : ""; if (KIT_SLOT[t]) return KIT_SLOT[t];
  const n = String(c).toLowerCase();
  return /backpack/.test(n) ? "backpack" : /helmet/.test(n) ? "Armor_Helmet" : /_core_|torso/.test(n) ? "Armor_Torso" : /_arms?_/.test(n) ? "Armor_Arms" : /_legs?_/.test(n) ? "Armor_Legs" : "Armor_Undersuit";
}
function kitGear(k){
  const g = {}; if (!k) return g;
  for (const c of k.p || []) g[kitSlot(c)] = {class: c};
  if (k.hm !== "on") delete g.Armor_Helmet;
  if (k.h) g.weapon_attach_hand_right = {class: k.h};
  for (const [port, c] of Object.entries(k.s || {})) g[port] = {class: c};
  if (k.hm === "hook" && k.hk) g.helmethook_attach = {class: k.hk};
  g.Head_ItemPort = {class: k.f ? "female" : "male"};
  return g;
}
function footHelmet(gear){
  if (gear.Armor_Helmet) return "on";
  const isH = x => x && /helmet/.test(x.class) && !/backpack/.test(x.class);
  if (isH(gear.weapon_attach_hand_left) || isH(gear.weapon_attach_hand_right)) return "hand";
  if (isH(gear.helmethook_attach)) return "hook";
  return gear.Armor_Undersuit || gear.Armor_Torso ? "none" : "";
}
function updateFoot(f){
  const body = D.root.querySelector("[data-dkbody]"); if (!body) return;
  const slot = body.querySelector("[data-fholo]"), gearEl = body.querySelector("[data-gear]"), injEl = body.querySelector("[data-inj]");
  if (!slot && !gearEl && !injEl && !body.querySelector("[data-ftags]")) return;
  gearNames();   // (12-25) a crew member's shared gear needs the names too
  const FS = D.remote ? {gear: kitGear(D.remote.st?.kit), inj: []} : footState(f), gear = FS.gear, inj = FS.inj, helm = footHelmet(gear);
  const ae = g(f, "actor.environment") || {}, noAir = !!g(f, "actor.environment") && !ae.breathable_atmosphere;
  D.foot = {inj, helm, noAir};
  const sT = (el, v) => el && setText(el, v);
  { // a long handle shrinks up to about a third to fit the card, then goes on two lines (KinaImma 12-24: it ran out of the card)
    const el = body.querySelector('[data-b="fwho"]'), who = String(D.demo ? "Demo pilot" : D.gl?.state?.handle || g(f, "actor.state.player_name") || "You").toUpperCase();
    if (el && (el.textContent !== who || el._w !== el.parentElement.clientWidth)){ el.textContent = who; el.title = who; el._w = el.parentElement.clientWidth;
      el.style.fontSize = ""; el.classList.remove("wrap"); const w = el.clientWidth, sw = el.scrollWidth, fs = parseFloat(getComputedStyle(el).fontSize);
      if (w && sw > w){ if (w / sw >= .64) el.style.fontSize = (w / sw) * fs + "px";
        else { el.classList.add("wrap"); el.style.fontSize = .8 * fs + "px"; } } } }   // still too long: two lines
  sT(body.querySelector('[data-b="farmor"]'), gear.Armor_Torso ? gName(gear.Armor_Torso.class).toUpperCase() : gear.Armor_Undersuit ? gName(gear.Armor_Undersuit.class).toUpperCase() : " ");
  const tagEl = body.querySelector("[data-ftags]");
  if (tagEl){ const t = [];
    if (helm === "on") t.push(["Helmet on", ""]); else if (helm === "hand") t.push(["Helmet in hand", noAir ? "crit" : "warn"]); else if (helm === "hook") t.push(["Helmet on belt", noAir ? "crit" : ""]);
    if (gear.weapon_attach_hand_right && D.gn?.[gear.weapon_attach_hand_right.class]?.[1] !== "medpen") t.push([/helmet/.test(gear.weapon_attach_hand_right.class) ? "Helmet in hand" : "Weapon out", "warn"]);
    const k = t.map(x => x.join(":")).join("|"); if (tagEl._k !== k){ tagEl._k = k; tagEl.innerHTML = t.map(([x, c]) => `<span class="dk-tag ${c}">${esc2(x)}</span>`).join(""); } }
  if (injEl){ const rows = inj.map((x, i) => [x, i]).filter(([x]) => x.sev > 0).sort((a, b) => b[0].sev - a[0].sev);
    const k = rows.map(([x, i]) => i + ":" + x.sev + ":" + x.tier).join("|");
    if (injEl._k !== k){ injEl._k = k; injEl.innerHTML = rows.map(([x, i]) => `<div data-sev="${x.sev}"><i></i><span>${INJ_PART[i]}</span><em>${INJ_SEV[x.sev]}</em><small>TIER ${x.tier}</small></div>`).join(""); } }
  if (gearEl && D.remote && !D.remote.st?.kit){   // (12-25) say why a crew member's loadout is empty
    const why = D.remote.st?.gl === 0 ? "Their Ether Link can't read Game.log, so their armour and gear can't be shown" : D.remote.st?.gl === 1 ? "Loadout not shared, or nothing worn" : "Their Ether Link doesn't share a loadout (older version)";
    if (gearEl._k !== why){ gearEl._k = why; gearEl.innerHTML = `<div class="none"><span>${esc2(why)}</span></div>`; const c = body.querySelector("[data-gcnt]"); if (c) c.innerHTML = ""; }
  } else if (gearEl){ const rows = GEAR_ROWS.map(([p, l]) => [l, gear[p] ? gName(gear[p].class) : "—", p === "weapon_attach_hand_right" && !!gear[p]]);
    const cnt = [["Medpen", /^medPen_/], ["Oxypen", /^oxyPen_/], ["Grenade", /^grenade_/]].map(([l, re]) => [l, Object.keys(gear).filter(p => re.test(p)).length]);
    const k = JSON.stringify([rows, cnt]); if (gearEl._k !== k){ gearEl._k = k;
      gearEl.innerHTML = rows.map(([l, n, h]) => `<div class="${h ? "hand" : n === "—" ? "none" : ""}"><small>${l}</small><span>${esc2(n)}</span></div>`).join("");
      const c = body.querySelector("[data-gcnt]"); if (c) c.innerHTML = cnt.map(([l, n]) => `<div><small>${l}</small><b>${n}</b></div>`).join(""); } }
  const band = body.querySelector("[data-band] i"), bt = num(g(f, "actor.vitals.body_temperature.current"));
  if (band) band.style.left = bt ? Math.max(0, Math.min(100, (bt - 34.5) / 5 * 100)).toFixed(1) + "%" : "50%";
  if (slot) footHolo(slot, gear, inj, helm, noAir);
}
/* the On foot viewer's builds (setItems, setGear, transition) fail when one item can't be built: caught here, logged once
   for each kind, so the next update still runs and nothing goes unhandled (stress test 12-20) */
function fvCall(kind, fn){
  const warn = e => { if (!(D.fvErr ||= {})[kind]){ D.fvErr[kind] = 1; console.warn("On foot hologram: " + kind + " failed", e); } };
  try { const p = fn(); if (p && typeof p.catch === "function") p.catch(warn); } catch(e){ warn(e); }
}
// the hologram: your armour (or the plain body), the head when the helmet is off; injuries and the no-air tint
async function footHolo(slot, gear, inj, helm, noAir){
  if (!D.fhost){ D.fhost = document.createElement("div"); D.fhost.className = "m3d-host dk-fhost"; }
  if (D.fhost.parentNode !== slot) slot.prepend(D.fhost);
  D.fv?.setPaused?.(false);
  if (!D.fv && !D.floading){
    D.floading = true; slot.classList.add("busy");
    try { const mod = await import("/js/m3d/viewer.js"); D.holdPose = mod.holdPose; D.stanceOf = mod.stanceOf; D.fv = await mod.createViewer(D.fhost, {look: "interlink", fill: 1.14}); D.fv.setStyle("holo"); D.footKey = ""; }
    catch(e){ D.fv = null; D.ferr = e; }
    D.floading = false; slot.classList.remove("busy");
    if (!D.fv) return;
    if (!D.fhost.isConnected){ D.fv.setPaused?.(true); return; }   // you left while it loaded: it kept drawing ~30 fps off screen (stress test 12-20)
  }
  if (!D.fv) return;
  const fem = /female/.test(gear.Head_ItemPort?.class || ""), sfx = fem ? "__f" : "";
  // a gun in your right hand: the whole figure takes the game's own rifle-ready stance, gun in hand
  const inHand = gear.weapon_attach_hand_right?.class, kind = inHand ? D.gn?.[inHand]?.[1] || "" : "", hold = inHand ? D.gn?.[inHand]?.[2] || "" : "";
  // holstered (or a tool / medpen in hand): the character select screen's relaxed standing idle, not the bind pose.
  // A gun: the game's stance for it (its animation database: rifle, pistol, launcher on the shoulder, the Vendetta)
  const pose = inHand && (hold || /^(small|medium|large|weapon|heavy)$/.test(kind)) ? D.holdPose(hold, kind, inHand) : "idle", ps = "@" + pose;
  const worn = ["Armor_Undersuit", "Armor_Torso", "Armor_Arms", "Armor_Legs", "backpack"].concat(helm === "on" ? ["Armor_Helmet"] : []).map(p => gear[p]?.class).filter(Boolean);
  const idsIn = pz => (gear.Armor_Undersuit ? [] : [fem ? "f_body__f" : "m_body"]).concat(worn.map(c => c + sfx))
    .concat(helm === "on" ? [] : fem ? ["protos_human_female_face_t1_pu_head__f", "protos_human_female_face_t1_pu_eyes__f"] : ["protos_human_male_face_t1_pu_head", "protos_human_male_face_t1_pu_eyes"])
    .map(id => id + (pz && !/backpack/.test(id) ? "@" + pz : ""));
  const ids = idsIn(pose);
  const key = ids.join(","), handNow = pose !== "idle" ? inHand : "";
  if (key !== D.footKey || handNow !== (D.fhand || "")){
    // a gun drawn or put away (same body, the stance changes to or from the relaxed one): the game's draw clip plays
    // between them (KinaImma 12-20); one gun swapped for another plays the holster, then the draw (12-24, as in the game);
    // everything else changes at once
    const STANCES = ["aim", "pistol", "shoulder", "hmg"], was = D.fpose, so = p => D.stanceOf ? D.stanceOf(p) : p;
    const ok = D.fv.transition && D.fids && D.ffem === fem && D.fatt;
    const tr = ok && (was === "idle" && STANCES.includes(so(pose)) ? {stance: pose, dir: 1, cls: inHand}
      : STANCES.includes(so(was)) && pose === "idle" ? {stance: was, dir: -1, cls: D.fhand}
      : STANCES.includes(so(was)) && STANCES.includes(so(pose)) && D.fhand && inHand && D.fhand !== inHand
        ? {stance: was, dir: -1, cls: D.fhand, then: {stance: pose, dir: 1, cls: inHand, pose}, mid: idsIn("idle")} : null);
    if (tr){ tr.pose = tr.then ? "idle" : pose; tr.prev = D.fids; D.ftrans = tr; }
    else if (key !== D.footKey){ D.fv.setBody?.(fem); D.fv.setPose?.(pose); fvCall("setItems", () => D.fv.setItems(ids)); }
    D.footKey = key; D.fpose = pose; D.fids = ids; D.ffem = fem; D.fhand = handNow; }
  if (!D.fatt && !D.fattAsk){ D.fattAsk = true; fetch("/data/footattach.json").then(r => r.ok ? r.json() : null).then(j => { D.fatt = j || {}; }).catch(() => { D.fatt = {}; }); }
  if (D.fatt){ const slot = p => gear[p]?.class;
    const G = {attach: D.fatt, pieces: ["Armor_Legs", "Armor_Torso", "Armor_Undersuit"].map(p => gear[p] ? gear[p].class + sfx + ps : "").filter(Boolean),
      pack: gear.backpack ? gear.backpack.class + sfx : "",
      slots: Object.fromEntries([["wep_stocked_2", "wep_stocked_2"], ["wep_stocked_3", "wep_stocked_3"], ["wep_sidearm", "wep_sidearm"], ["utility_1", "utility_attach_1"], ["utility_2", "utility_attach_2"]]
        .concat(PEN_PORTS.map(p => [p, p]))
        .map(([k, p]) => [k, slot(p)]).filter(x => x[1])),
      hand: pose ? inHand : "", hook: helm === "hook" && gear.helmethook_attach ? gear.helmethook_attach.class + sfx : ""};
    if (D.ftrans){ const t = D.ftrans; D.ftrans = null;
      if (t.then){   // a swap: the old gun goes to its holster (the new one still in its own), then the new one is drawn
        const mid = {...G, pieces: G.pieces.map(x => x.replace(/@[^@]*$/, "@idle")), hand: "", slots: {...(D.fG?.slots || {}), ...G.slots}};
        const my = D.fchain = (D.fchain || 0) + 1;
        D.fchaining = true;   // the gear sent every second would put the new gun in the hand while the old one is holstered
        fvCall("transition", async () => { try { await D.fv.transition(t.prev, t.mid, mid, t); if (D.fchain === my) await D.fv.transition(t.mid, ids, G, t.then); } finally { if (D.fchain === my) D.fchaining = false; } });
      } else fvCall("transition", () => D.fv.transition(t.prev, ids, G, t));
    } else if (!D.fchaining) fvCall("setGear", () => D.fv.setGear?.(G));
    D.fG = G; }
  D.fv.setInjuries(inj.map(x => x.sev || 0));
  D.fv.setTint(noAir && helm !== "on" ? 0xb9a6e8 : null);
  // a slow sway, paused while you turn the view yourself (and for 6 s after); the rifle stance is turned to face you
  if (!D.fspin){ D.fspin = true; let t = 0, last = performance.now(); const sp = () => { if (!D.fv || !D.fhost?.isConnected){ D.fspin = false; return; }
    const now = performance.now(), dt = Math.max(0, now - last); last = now; const held = D.fv.held && now - D.fv.held < 6000;
    if (!held) t += dt;
    // the stance's turn toward you follows the pose actually on screen and eases in (KinaImma 12-24: it snapped round the
    // moment the gun came out, before the figure changed, and back again on holstering)
    const st = String((D.fv.pose ?? D.fpose) || "").split("~")[0], aim = st === "aim" || st === "shoulder" ? AIM_YAW : st === "pistol" ? AIM_YAW * .6 : st === "hmg" ? AIM_YAW * .4 : 0;
    D.fyaw = D.fyaw == null ? aim : D.fyaw + (aim - D.fyaw) * (1 - Math.exp(-Math.min(dt, 100) / 180));
    D.fv.spin(Math.sin(t / 5000) * .45 + D.fyaw); requestAnimationFrame(sp); }; sp(); }
}
/* the hologram ship is kept in memory while Interlink is hidden or on another tab: paused (draws nothing) and its
   element set aside, then put back as it was. Only a different ship replaces it. */
function parkViewer(){ D.viewer?.setPaused?.(true); D.vhost?.remove(); D.fv?.setPaused?.(true); D.fhost?.remove(); }
function hide(){
  document.body.classList.remove("dk-on");
  parkViewer();
  D.page = "";
}
/* Fleet's own re-render (it calls App.render): refresh the Fleet tab's body */
function refreshFleet(){
  if (!D.root || D.page !== "fleet") return;
  const body = D.root.querySelector("[data-dkbody]"), ae = document.activeElement;
  if (ae && body.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName)) return;
  const keep = [...body.querySelectorAll("[data-keepscroll]")].map(el => [el.dataset.keepscroll, el.scrollTop]);   // (12-25) the ship panel and lists keep their scroll
  body.innerHTML = fleetHtml();
  for (const [k, t] of keep){ const el = body.querySelector(`[data-keepscroll="${CSS.escape(k)}"]`); if (el) el.scrollTop = t; }
}
let ecgTimer = null;
// the ECG trace and the clocks, while Interlink is on screen (nothing at all while it's hidden or the window is)
function loopFx(){ clearInterval(ecgTimer); ecgTimer = setInterval(() => { if (!document.body.classList.contains("dk-on") || document.hidden) return; if (!D.lowfx) ecgStep(); tick(); }, 60); }

function onClick(e){
  const t = e.target, q = s => t.closest(s);
  let el;
  if (!q(".dk-who")) H("whobox")?.classList.remove("open");
  if ((el = q("[data-dktabx]"))){ hideTab(el.dataset.dktabx); return; }
  if ((el = q("[data-dktab]"))){ const tab = el.dataset.dktab;
    if (D.tabDragged){ D.tabDragged = false; return; }
    if (D.edit) editDone();
    if (tab !== "fleet" && tab !== "party"){ D.cfg.lastTele = tab; if (tab !== "mfd" && tab !== "custom") D.cfg.autoTab = false; }
    D.cfg.tab = tab; App.saveSettings();
    if (App.cur?.id === "fleet" && tab !== "fleet"){ D.tab = tab; D.page = ""; App.switchTo("telemetry"); return; }   // Fleet module → the telemetry tabs
    D.tab = tab; D.page = ""; App.byId.telemetry?.deckRefresh?.(); if (tab === "fleet") App.render(true); return; }
  if ((el = q("[data-mflip]"))){ const [i, d] = el.dataset.mflip.split(":").map(Number); mfdFlip(i, d); return; }
  if ((el = q("[data-sw]")) && !D.edit){ sendSwitch(el.dataset.sw, e); return; }
  if ((el = q("[data-dkwho]"))){ if (el.matches(".dk-pm") && Date.now() - (D.pdragEnd || 0) < 400) return; pickWho(el.dataset.dkwho); return; }
  if ((el = q("[data-dkadd]"))){ addPanel(el.dataset.dkadd); return; }
  if ((el = q("[data-dkhud]")) && !D.edit){ App.byId.hud?.addItem?.(el.dataset.dkhud); return; }
  if ((el = q("[data-dkhide]"))){ hidePanel(el.closest(".dk-t")?.dataset.pk); return; }
  if ((el = q("[data-dk]"))){ const a = el.dataset.dk;
    if (a === "who"){ H("whobox").classList.toggle("open"); return; }
    if (a === "auto"){ D.cfg.autoTab = !D.cfg.autoTab; App.saveSettings(); tabs(); return App.byId.telemetry?.deckRefresh?.(); }
    if (a === "popself") return D.tab === "fleet" ? App.popOut("fleet", "fleet") : App.popOut("telemetry", "deck:" + D.tab);
    if (a === "setup"){ return App.byId.telemetry?.openSetup?.(); }
    if (a === "src" || a === "telesetup"){ return App.byId.telemetry?.openTeleSetup?.(); }
    if (a === "teleconnect"){ return App.byId.telemetry?.connect?.(); }
    if (a === "help"){ return App.byId.telemetry?.openHelp?.(); }
    if (a === "edit"){ return D.edit ? editDone() : editStart(); }
    if (a === "ed-done") return editDone();
    if (a === "ed-add") return drawer(!H("drawer"));
    if (a === "ed-close") return drawer(false);
    if (a === "ed-reset") return editReset();
    if (a === "ed-save") return editStrip(true);
    if (a === "ed-saveok") return saveAs(D.root.querySelector("[data-dkname]")?.value);
    if (a === "ed-savecancel") return editStrip();
    if (a === "ed-del") return deleteLayout();
    if (a === "ed-showtabs"){ (D.cfg.tabs ||= {}).hidden = []; App.saveSettings(); editStrip(); return tabs(); }
    if (a === "close"){ return App.byId.telemetry?.closeDeck?.(); }
  }
  fleetEvent("onClick", e);
}

/* ---------- edit mode (12-18): drag a panel by its header, pull its corner to resize, ✕ to hide, + Add panel ----------
   Panels sit on a 12 × 12 grid. A move onto one other panel swaps the two when that one fits where the first came from;
   anything else that would overlap isn't allowed. Every change is saved at once: to the tab's current layout, and to the
   saved layout of that name if it is one. Reset tab brings back the built-in page (the Custom tab: empty). */
const ov = (a, b) => a[1] < b[1] + b[3] && b[1] < a[1] + a[3] && a[2] < b[2] + b[4] && b[2] < a[2] + a[4];
const inGrid = p => p[1] >= 1 && p[2] >= 1 && p[1] + p[3] - 1 <= GW && p[2] + p[4] - 1 <= GH;
const TABNAME = Object.fromEntries(TABS);
// the built-in page as a layout: each tile's place on the 12 × 12 grid. (12-24) Snap whole tracks, not each tile on its own:
// the page's rows aren't equal (1fr 1fr 1fr 1.2fr 1.1fr), so rounding every tile's edges by itself left empty bands in edit
// mode, and the first change saved them to the page. Each track gets whole units in proportion (largest remainder, at least 1).
function units(px, n){
  const tot = px.reduce((a, b) => a + b, 0) || 1, raw = px.map(v => v / tot * n), u = raw.map(v => Math.max(1, Math.floor(v)));
  let left = n - u.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length * 4; k++){ u[order[k % order.length][1]]++; left--; }
  for (let k = u.length - 1; left < 0 && k >= 0; k--) while (left < 0 && u[k] > 1){ u[k]--; left++; }
  const at = [0]; u.forEach(v => at.push(at[at.length - 1] + v)); return at;            // unit line where each track starts
}
function tracks(list, gap){                                       // px start of each track, and its edges
  const px = String(list).split(/\s+/).map(parseFloat).filter(v => v >= 0), starts = []; let x = 0;
  for (const v of px){ starts.push([x, x + v]); x += v + gap; }
  return {px, starts};
}
const nearest = (arr, v) => arr.reduce((bi, e, i) => Math.abs(e - v) < Math.abs(arr[bi] - v) ? i : bi, 0);
function snapshot(){
  const gEl = D.root.querySelector("[data-dkbody] > .dk-g"); if (!gEl) return [];
  // layout boxes, not getBoundingClientRect: the tiles may still be in their power-up animation (scaled)
  const cs = getComputedStyle(gEl), C = tracks(cs.gridTemplateColumns, parseFloat(cs.columnGap) || 0), R = tracks(cs.gridTemplateRows, parseFloat(cs.rowGap) || 0);
  const grid = C.px.length > 1 && R.px.length > 1 && C.px.length <= GW && R.px.length <= GH;
  const cu = grid && units(C.px, GW), ru = grid && units(R.px, GH);
  const cw = gEl.offsetWidth / GW, rh = gEl.offsetHeight / GH, out = [];
  const padL = parseFloat(cs.paddingLeft) || 0, padT = parseFloat(cs.paddingTop) || 0;
  for (const el of gEl.querySelectorAll(":scope > .dk-t[data-a]")){
    if (!el.offsetWidth || !el.offsetHeight) continue;
    const l = el.offsetLeft - gEl.offsetLeft, t = el.offsetTop - gEl.offsetTop;
    let x, x2, y, y2;
    if (grid){
      const L = l - padL, T = t - padT;
      const c0 = nearest(C.starts.map(e => e[0]), L), c1 = nearest(C.starts.map(e => e[1]), L + el.offsetWidth);
      const r0 = nearest(R.starts.map(e => e[0]), T), r1 = nearest(R.starts.map(e => e[1]), T + el.offsetHeight);
      x = cu[c0]; x2 = cu[Math.max(c0, c1) + 1]; y = ru[r0]; y2 = ru[Math.max(r0, r1) + 1];
    } else { x = Math.round(l / cw); x2 = Math.round((l + el.offsetWidth) / cw); y = Math.round(t / rh); y2 = Math.round((t + el.offsetHeight) / rh); }
    out.push([(D.tab === "ground" ? "g." : "") + el.dataset.a, x + 1, y + 1, Math.max(1, x2 - x), Math.max(1, y2 - y)]);
  }
  const ok = [];
  for (const p of out){                                         // rounding can make two touch: shrink the later one
    while (p[3] > 0 && p[4] > 0 && ok.some(q => ov(p, q))){ if (p[3] >= p[4]) p[3]--; else p[4]--; }
    if (p[3] > 0 && p[4] > 0 && inGrid(p)) ok.push(p);
  }
  return ok;
}
function rebuild(){ D.page = ""; build(); tabs(); App.byId.telemetry?.deckRefresh?.(); }
function editStart(){
  if (D.remote) return;
  if (D.root.dataset.shape === "narrow") return App.toast("Make the window wider to edit the layout.", true);
  const c = layCfg(D.tab), tabsOnly = NOEDIT.has(D.tab);          // Party and Fleet: only the tabs can be arranged there
  D.edit = {tab: D.tab, tabsOnly, work: tabsOnly ? null : (c.cur || (D.tab === "custom" ? [] : snapshot())).map(p => p.slice())};
  D.root.classList.add("dk-editing"); editStrip(); rebuild();
  if (D.tab === "custom" && !D.edit.work?.length) drawer(true);
}
function editDone(){
  if (!D.edit) return;
  D.edit = null; D.drag = null; D.root.classList.remove("dk-editing");
  const s = H("edit"); s.hidden = true; s.innerHTML = ""; drawer(false); rebuild();
}
function commit(){
  const c = layCfg(D.edit.tab), copy = D.edit.work.map(p => p.slice());
  c.cur = copy; if (c.name !== "Default" && c.saved[c.name]) c.saved[c.name] = copy.map(p => p.slice());
  App.saveSettings(); editStrip(); if (H("drawer")) drawer(true);
}
function editStrip(naming){
  const s = H("edit"), c = layCfg(D.edit.tab), names = Object.keys(c.saved).sort((a, b) => a.localeCompare(b));
  s.hidden = false;
  const nh = TABS.filter(([k]) => tabHidden(k)).length;
  const showTabs = nh ? `<button class="dk-btn" data-dk="ed-showtabs">Show hidden tabs (${nh})</button>` : "";
  if (D.edit.tabsOnly){
    s.innerHTML = `<b>Editing tabs</b><span class="dk-hint">Drag a tab to move it. ✕ hides it. This tab's panels can't be moved.</span><em></em>${showTabs}<button class="dk-btn hot" data-dk="ed-done">Done</button>`;
    return;
  }
  if (naming){
    s.innerHTML = `<b>Save layout</b><input class="dk-inp" data-dkname maxlength="24" placeholder="Layout name, e.g. Bounty hunting" value="${esc2(c.name !== "Default" ? c.name : "")}"><em></em>
      <button class="dk-btn hot" data-dk="ed-saveok">Save</button><button class="dk-btn" data-dk="ed-savecancel">Cancel</button>`;
    return s.querySelector("input").focus();
  }
  const dflt = c.name === "Default" && c.cur ? "Default (changed)" : "Default";
  s.innerHTML = `<b>Editing ${esc2(TABNAME[D.edit.tab])}</b>
    <label class="dk-lay-l">Layout <select class="dk-sel" data-dklay><option value="">${dflt}</option>${names.map(n => `<option ${n === c.name ? "selected" : ""}>${esc2(n)}</option>`).join("")}</select></label>
    <span class="dk-hint">Drag a panel by its header. Pull the corner to resize. Drag tabs to reorder them.</span><em></em>${showTabs}
    <button class="dk-btn" data-dk="ed-add">+ Add panel</button><button class="dk-btn" data-dk="ed-save">Save as…</button>
    ${c.saved[c.name] ? `<button class="dk-btn" data-dk="ed-del">Delete layout</button>` : ""}<button class="dk-btn" data-dk="ed-reset">Reset tab</button><button class="dk-btn hot" data-dk="ed-done">Done</button>`;
}
function saveAs(name){
  name = String(name || "").trim().slice(0, 24); if (!name) return;
  if (/^default$/i.test(name)) return App.toast("Choose another name: Default is the built-in layout.", true);
  const c = layCfg(D.edit.tab); c.saved[name] = D.edit.work.map(p => p.slice()); c.name = name; c.cur = D.edit.work.map(p => p.slice());
  App.saveSettings(); editStrip();
}
function pickLayout(name){
  const c = layCfg(D.edit.tab);
  if (!name){ c.name = "Default"; c.cur = null; D.edit.work = null; rebuild(); D.edit.work = D.edit.tab === "custom" ? [] : snapshot(); }
  else { c.name = name; c.cur = c.saved[name].map(p => p.slice()); D.edit.work = c.cur.map(p => p.slice()); }
  App.saveSettings(); editStrip(); rebuild(); if (H("drawer")) drawer(true);
}
function deleteLayout(){
  const c = layCfg(D.edit.tab); if (!c.saved[c.name]) return;
  delete c.saved[c.name]; c.name = "Default"; App.saveSettings(); editStrip();   // what's on screen stays, as Default (changed)
}
function editReset(){
  const c = layCfg(D.edit.tab); c.cur = null; c.name = "Default"; App.saveSettings();
  D.edit.work = null; rebuild(); D.edit.work = D.edit.tab === "custom" ? [] : snapshot(); rebuild(); editStrip(); if (H("drawer")) drawer(true);
}
// grip, ✕ and resize corner on every panel while editing
function decorate(body){
  for (const t of body.querySelectorAll(".dk-lay > .dk-t")){
    t.querySelector(":scope > header")?.insertAdjacentHTML("afterbegin", `<span class="dk-grip" aria-hidden="true">⋮⋮</span>`);
    t.insertAdjacentHTML("beforeend", `<button class="dk-ex" data-dkhide title="Hide this panel">✕</button><i class="dk-rs" title="Resize"></i>`);
  }
}
function place(el, p){ el.style.setProperty("--gc", `${p[1]}/span ${p[3]}`); el.style.setProperty("--gr", `${p[2]}/span ${p[4]}`); }
function hidePanel(k){
  if (!D.edit || !k) return;
  D.edit.work = D.edit.work.filter(p => p[0] !== k);
  D.root.querySelector(`.dk-lay > [data-pk="${CSS.escape(k)}"]`)?.remove(); commit();
}
function addPanel(k){
  if (!D.edit || D.edit.work.some(p => p[0] === k)) return;
  const [w0, h0] = BIG.has(k) ? [4, 6] : MID.has(k) ? [3, 4] : [2, 3];
  for (const [w, h] of [[w0, h0], [w0, h0 - 1], [w0 - 1, h0], [w0 - 1, h0 - 1], [2, 3], [2, 2], [1, 2]]){
    if (w < 1 || h < 1) continue;
    for (let y = 1; y + h - 1 <= GH; y++) for (let x = 1; x + w - 1 <= GW; x++){
      const p = [k, x, y, w, h];
      if (!D.edit.work.some(q => ov(p, q))){ D.edit.work.push(p); commit(); rebuild(); return; }
    }
  }
  App.toast("No room left on this tab. Hide or shrink a panel first.", true);
}
function drawer(open){
  H("drawer")?.remove(); if (!open || !D.edit) return;
  const on = new Set(D.edit.work.flatMap(p => CAT_HIDE.has(p[0]) ? [p[0], p[0].slice(2)] : [p[0]])), cat = catalog(), q = D.drawerQ || "";
  const rows = GROUPS.map(gr => { const L = cat.filter(p => p.group === gr && !p.hide); return L.length ? `<div class="dk-dgrp">${gr}</div>` + L.map(p =>
    `<div class="dk-drow" data-name="${esc2((p.name + " " + p.note + " " + gr).toLowerCase())}"><span>${esc2(p.name)}${p.note ? `<small>${esc2(p.note)}</small>` : ""}</span>${on.has(p.k)
      ? `<em>On this tab</em>` : `<button class="dk-btn" data-dkadd="${esc2(p.k)}">Add</button>`}</div>`).join("") : ""; }).join("");
  D.root.querySelector(".dk-frame").insertAdjacentHTML("beforeend", `<aside class="dk-drawer" data-h="drawer"><h3>Add panel<button class="dk-btn" data-dk="ed-close">✕ Close</button></h3>
    <input class="dk-inp" data-dkq placeholder="Search panels" value="${esc2(q)}"><div class="dk-dlist">${rows}</div></aside>`);
  const st = H("edit"), dr = H("drawer"); dr.style.top = (st.offsetTop + st.offsetHeight + 8) + "px";   // below the strip, so Done stays in reach
  drawerFilter(q);
}
function drawerFilter(q){
  D.drawerQ = q; q = String(q || "").toLowerCase().trim();
  for (const r of D.root.querySelectorAll(".dk-drow")) r.hidden = !!q && !r.dataset.name.includes(q);
  for (const gEl of D.root.querySelectorAll(".dk-dgrp")){ let n = gEl.nextElementSibling, any = false; while (n && n.classList.contains("dk-drow")){ if (!n.hidden) any = true; n = n.nextElementSibling; } gEl.hidden = !any; }
}
// a move: free cells, or a swap with the one panel it lands on (when that panel fits where this one came from)
function planMove(i, x, y){
  const W = D.edit.work, a = W[i], A = [a[0], x, y, a[3], a[4]];
  if (!inGrid(A)) return null;
  const hit = W.filter((q, j) => j !== i && ov(A, q));
  if (!hit.length) return W.map((q, j) => j === i ? A : q);
  if (hit.length > 1) return null;
  const b = hit[0], B = [b[0], a[1], a[2], b[3], b[4]];
  if (!inGrid(B) || ov(A, B) || W.some(q => q !== a && q !== b && ov(B, q))) return null;
  return W.map(q => q === a ? A : q === b ? B : q);
}
function hideTab(k){
  if (!D.edit || visTabs().length <= 1) return;
  const T = (D.cfg.tabs ||= {}); T.hidden = [...new Set([...(T.hidden || []), k])]; App.saveSettings();
  if (k === D.tab){ editDone(); D.tab = visTabs()[0]; D.cfg.tab = D.tab; App.saveSettings(); rebuild(); }
  else { editStrip(); tabs(); }
}
// a tab dragged along the bar: the others make room as it passes their middle.
// (12-24) It follows the point where it was grabbed and stays inside the bar: the offset used to be measured from where the
// tab started, so after the first swap it ran a whole tab ahead of the pointer and could slide out over the title.
function tabDown(e, el){
  const nav = H("tabs"), sx = e.clientX, grab = e.clientX - el.getBoundingClientRect().left; let moved = false;
  const natural = () => el.getBoundingClientRect().left - new DOMMatrix(getComputedStyle(el).transform).m41;
  const place = x => { const n = nav.getBoundingClientRect(), w = el.offsetWidth;
    const want = Math.min(Math.max(x - grab, n.left), Math.max(n.left, n.right - w)); el.style.transform = `translateX(${(want - natural()).toFixed(1)}px)`; return want + w / 2; };
  const move = ev => {
    if (!moved && Math.abs(ev.clientX - sx) < 6) return;
    moved = true; el.classList.add("dk-tabdrag");
    const mid = place(ev.clientX), others = [...nav.children].filter(b => b !== el);
    const before = others.find(b => { const r = b.getBoundingClientRect(); return mid < r.left + r.width / 2; });
    if (before !== el.nextElementSibling && before !== el){ nav.insertBefore(el, before || null); place(ev.clientX); }   // keep it under the pointer after the move
  };
  const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    if (!moved) return;
    el.classList.remove("dk-tabdrag"); el.style.transform = ""; D.tabDragged = true; setTimeout(() => { D.tabDragged = false; }, 300);
    const vis = [...nav.children].map(b => b.dataset.dktab), hid = tabOrder().filter(k => !vis.includes(k));
    (D.cfg.tabs ||= {}).order = [...vis, ...hid]; App.saveSettings(); D.tabKey = ""; tabs(); };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}
function editDown(e){
  if (!D.edit || e.button !== 0) return;
  const tb = e.target.closest(".dk-tab"); if (tb && !e.target.closest("[data-dktabx]")) return tabDown(e, tb);
  const t = e.target, el = t.closest(".dk-lay > .dk-t"); if (!el || t.closest(".dk-ex")) return;
  const rs = t.closest(".dk-rs"); if (!rs && !t.closest(".dk-t > header")) return;
  const i = D.edit.work.findIndex(p => p[0] === el.dataset.pk); if (i < 0) return;
  e.preventDefault();
  const gEl = el.parentElement, b = gEl.getBoundingClientRect();
  const ph = document.createElement("div"); ph.className = "dk-ph"; gEl.appendChild(ph);
  D.drag = {i, el, ph, size: !!rs, sx: e.clientX, sy: e.clientY, cw: b.width / GW, rh: b.height / GH, p0: D.edit.work[i].slice(), plan: null};
  el.classList.add(rs ? "dk-sizing" : "dk-lift"); place(ph, D.drag.p0);
  const move = ev => editMove(ev), up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); editUp(); };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}
function editMove(e){
  const d = D.drag; if (!d) return;
  const dx = e.clientX - d.sx, dy = e.clientY - d.sy, cx = Math.round(dx / d.cw), cy = Math.round(dy / d.rh), p0 = d.p0;
  if (d.size){
    const w = Math.max(1, Math.min(GW - p0[1] + 1, p0[3] + cx)), h = Math.max(2, Math.min(GH - p0[2] + 1, p0[4] + cy)), P = [p0[0], p0[1], p0[2], w, h];
    if (!D.edit.work.some((q, j) => j !== d.i && ov(P, q))){ d.plan = D.edit.work.map((q, j) => j === d.i ? P : q); place(d.el, P); place(d.ph, P); }
    return;
  }
  d.el.style.transform = `translate(${dx}px,${dy}px)`;
  const x = Math.max(1, Math.min(GW - p0[3] + 1, p0[1] + cx)), y = Math.max(1, Math.min(GH - p0[4] + 1, p0[2] + cy));
  d.plan = planMove(d.i, x, y); place(d.ph, [p0[0], x, y, p0[3], p0[4]]); d.ph.classList.toggle("bad", !d.plan);
}
function editUp(){
  const d = D.drag; if (!d) return; D.drag = null;
  d.ph.remove(); d.el.classList.remove("dk-lift", "dk-sizing"); d.el.style.transform = "";
  if (d.plan){ D.edit.work = d.plan.map(p => p.slice()); commit(); }
  for (const p of D.edit.work){ const el = D.root.querySelector(`.dk-lay > [data-pk="${CSS.escape(p[0])}"]`); if (el) place(el, p); }
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && D.edit && !D.drag && document.body.classList.contains("dk-on") && !e.target.matches?.("input,select")) editDone(); });

/* ---------- the crew: whose readouts, and the Party tab ---------- */
function party(){ try { return App.byId.fleet?.party?.() || null; } catch(e){ return null; } }
const TAGC = {ready: ["READY", "#7dff9a"], busy: ["BUSY", "#5fe3ff"], help: ["NEED HELP", "#ffc04a"], down: ["DOWN", "#ff5a4a"], afk: ["AFK", "#8a96a3"]};
function whoBar(P){
  const box = H("whobox"), others = P ? P.list.filter(x => !x.you) : [];
  box.classList.toggle("on", others.length > 0); if (!others.length){ box.classList.remove("open"); return; }
  setText(H("who"), D.remote ? D.remote.name.toUpperCase() : "YOU");
  box.dataset.st = D.remote ? "crew" : "";
  const key = (D.who || "") + "|" + others.map(x => x.id + x.name + x.tag + (x.ver ? "✓" : "")).join(",");
  const m = H("whom"); if (m._k === key) return; m._k = key;
  m.innerHTML = `<button data-dkwho="" class="${D.who ? "" : "on"}"><b>You</b></button>`
    + others.map(x => `<button data-dkwho="${esc2(x.id)}" class="${D.who === x.id ? "on" : ""}"><b>${esc2(x.name)}${x.ver ? UIx.ver() : ""}</b><small>${esc2(shipLine(x))}</small><i style="--c:${(TAGC[x.tag] || TAGC.ready)[1]}"></i></button>`).join("");
}
function shipLine(x){ const sh = x.st.ship; return sh && !x.st.onFoot ? Names.ship(sh.name || sh.cls) || "" : x.st.onFoot ? "On foot" : x.st.tele ? "" : "no readouts shared"; }
function pickWho(id){
  D.who = id || ""; H("whobox").classList.remove("open"); D.page = "";
  const P = party(), x = P?.list.find(y => y.id === D.who);
  if (x && NOSEAT.has(D.tab) && D.tab !== "mfd"){ const f = P.demo ? demoFrame(0).f : x.st.tele; D.tab = f ? wantTab(f) : "foot"; }
  if (!x && D.tab === "party") D.tab = D.cfg.tab && !NOSEAT.has(D.cfg.tab) ? D.cfg.tab : "foot";
  App.byId.telemetry?.deckRefresh?.();
}
/* Party (KinaImma 12-19 18:10): everyone in join order, one card each; drag a card to move it (your order stays, newcomers
   go last). The card shows the one thing that matters in words and reacts to what's happening to them: a jolt with red
   lights when the hull is hit, amber when only the shields are, amber beacons for a missile, a glitching DESTROYED when the
   ship goes, a flatline when they're down, streaks in quantum. Click a card for their readouts. */
const pctOr = v => v == null ? null : Math.max(0, Math.min(100, v));
/* the card's model: armour, the gun in hand and how it's held, the helmet, holstered guns and tools. Medpens, oxypens and
   grenades come and go in a fight, and each change built a new model and picture (stress test 12-20): left out */
const KIT_USED_UP = /^(medPen|oxyPen|grenade)_/;
function cardKit(kit){
  if (!kit || typeof kit !== "object") return null;
  const s = Object.entries(kit.s && typeof kit.s === "object" ? kit.s : {}).filter(([p]) => !KIT_USED_UP.test(p)).sort((a, b) => a[0] < b[0] ? -1 : 1);
  return {p: kit.p, h: kit.h, k: kit.k, hd: kit.hd, f: kit.f, hm: kit.hm, hk: kit.hk, ...(s.length ? {s: Object.fromEntries(s)} : {})};
}
function partyFacts(x, f, P, now){
  const av = g(f, "actor.vitals") || {}, vs = g(f, "vehicle.state"), fi = g(vs, "flight.instruments") || {}, as = g(f, "actor.state") || {};
  const st = x.st || {}, sh = st.ship || {}, vit = st.vitals || {};
  const ship = vs || (st.ship && !st.onFoot ? st.ship : null);
  const hp = pctOr(av.health ? gp(av.health) : vit.health != null ? vit.health * 100 : null), o2 = pctOr(av.oxygen ? gp(av.oxygen) : vit.o2 != null ? vit.o2 * 100 : null);
  const hyd = pctOr(av.thirst ? gp(av.thirst) : null);
  const fv = (P.demo && vs) || sh.hull == null;
  const hull = pctOr(!fv ? sh.hull * 100 : vs?.health != null ? p01(vs.health) : null);
  const shd = pctOr(!fv && sh.shield != null ? sh.shield * 100 : vs?.shields?.level != null ? p01(vs.shields.level) : null);
  const faces = (!fv && Array.isArray(sh.faces) ? sh.faces.map(v => v * 100) : Array.isArray(vs?.shields?.faces) ? vs.shields.faces.map(p01) : []).map(v => Math.max(0, Math.min(100, num(v))));
  const k = x.name, M = (D.pmem ||= {})[k] ||= {jolt: 0};
  if (M.hull != null && hull != null && hull < M.hull - .8){ M.hullAt = now; M.jolt++; }
  else if (M.shd != null && shd != null && shd < M.shd - 1.5 && !/NAV/.test(vs?.master_mode?.mode || "") && vs?.power?.shield_generators !== false){ M.shdAt = now; M.jolt++; }
  M.hull = hull; M.shd = shd;
  if (ship && hull != null && hull <= .5) M.deadAt = now;
  const on = a => /^(warn|crit)$/.test(annOn(vs?.annunciators?.[a]));
  const fx = new Set();
  const dead = ship ? hull != null && hull <= .5 : now - (M.deadAt || 0) < 15000;
  if (dead) fx.add("dead");
  else {
    if (x.tag === "down" || (hp != null && hp <= .5)) fx.add("down");
    if (on("hit") || now - (M.hullAt || 0) < 3000) fx.add("fire"); else if (now - (M.shdAt || 0) < 3000) fx.add("shot");
    if (on("misl")) fx.add("misl");
    if (x.tag === "help") fx.add("help");
    if (/TRAVELING/.test(vs?.quantum_travel?.state || sh.qt || "")) fx.add("qt");
  }
  if (x.tag === "afk") fx.add("afk");
  const lost = !P.demo && !x.you && now - (x.seen || now) > 15000; if (lost) fx.add("lost");
  // the line that matters, worst first; calm when nothing's wrong
  const shipName = ship ? (st.ship && !st.onFoot && st.ship.name) || Names.ship(ship.name || ship.class_name || ship.cls) || "Ship" : "";
  const role = /SEATED/.test(as.locomotion || "") ? enumL(as.crew_role, /^ACTOR_CREW_ROLE_/).toLowerCase() : sh.role ? enumL(sh.role, /^ACTOR_CREW_ROLE_/).toLowerCase() : ship ? "aboard" : "";
  const pc = v => Math.round(v) + "%", qt = vs?.quantum_travel || {};
  const where = [shipName, role].filter(Boolean).join(" · ") || "On foot";
  let s1 = "", s2 = where, lvl = "";
  if (dead){ s1 = "Ship destroyed"; lvl = "crit"; }
  else if (fx.has("down")){ s1 = "Down"; lvl = "crit"; }
  else if (fx.has("fire")){ s1 = "Under fire"; lvl = "crit"; s2 = [hull != null ? "Hull " + pc(hull) : "", shd != null ? "Shields " + pc(shd) : ""].filter(Boolean).join(" · ") || where; }
  else if (fx.has("shot")){ s1 = "Shields hit"; lvl = "warn"; s2 = shd != null ? "Shields " + pc(shd) : where; }
  else if (fx.has("misl")){ s1 = "Missile incoming"; lvl = "warn"; }
  else if (fx.has("help")){ s1 = "Need help"; lvl = "warn"; s2 = st.note ? `“${st.note}”` : where; }
  else if (o2 != null && o2 < 25){ s1 = "Oxygen " + pc(o2); lvl = "crit"; }
  else if (hull != null && hull < 25){ s1 = "Hull " + pc(hull); lvl = "crit"; }
  else if (hp != null && hp < 25){ s1 = "Health " + pc(hp); lvl = "crit"; }
  else if (fx.has("qt")){ s1 = "Quantum" + (qt.destination?.display_name ? " · " + qt.destination.display_name : ""); s2 = qt.eta_seconds ? hhmmss(qt.eta_seconds * 1000).replace(/^00:/, "") + " left" : where; }
  else if (lost){ s1 = "No signal"; lvl = "lost"; }
  if (!s1 && st.note) s2 = `“${st.note}”`;
  const col = dead || fx.has("fire") || fx.has("down") || lvl === "crit" ? 0xff4d5e : lvl === "warn" ? 0xffb547 : fx.has("afk") || lost ? 0x6c7a86 : 0x5fe3ff;
  // on foot: their armour as the Fleet table shows it (a standard set when it isn't shared), not the bare body (KinaImma 12-20)
  const mid = ship ? (st.ship?.id || packId(vs?.class_name || "")) : JSON.stringify(cardKit(st.kit));
  const model = mid ? {kind: ship ? "ship" : "kit", id: mid, col} : null;
  return {ship: !!ship, shipName, role, hp, o2, hyd, hull, shd, faces, fx: [...fx].join(" "), s1, s2, lvl, jolt: M.jolt, quiet: !s1, model};
}
const P_SHIP = `<path class="glyph" d="M37 16 L43 32 L56 42 L56 47 L42 44 L40 54 L45 57 L45 59 L29 59 L29 57 L34 54 L32 44 L18 47 L18 42 L31 32 Z"/>`;
const P_FOOT = `<g class="glyph"><circle cx="37" cy="24" r="6"/><path d="M28 34 Q37 30 46 34 L48 50 L43 50 L42 62 L32 62 L31 50 L26 50 Z"/></g>`;
const pCol = v => v < 25 ? "var(--red)" : v < 50 ? "var(--amb)" : "var(--c)";
function pEmblem(F){
  const R = 33, C = 2 * Math.PI * R;
  if (!F.ship){ const v = F.hp ?? 0, col = v < 25 ? "var(--red)" : v < 50 ? "var(--amb)" : "var(--grn)";
    return `<circle class="ring0" cx="37" cy="37" r="${R}"/>${F.hp != null ? `<circle class="hr" cx="37" cy="37" r="${R}" stroke="${col}" stroke-dasharray="${(C * v / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 37 37)"/>` : ""}${F.pic ? "" : P_FOOT}`; }
  // shield faces as quarters: front up, right, back down, left (the game sends front, back, left, right; 1 or 2 faces on small ships)
  const f = F.faces, q = !f.length ? null : f.length === 1 ? [f[0], f[0], f[0], f[0]] : f.length < 4 ? [f[0], (f[0] + f[1]) / 2, f[1], (f[0] + f[1]) / 2] : [f[0], f[3], f[1], f[2]];
  const arc = (i, v) => { const a0 = -135 + i * 90 + 5, a1 = a0 + 80, P = a => [37 + R * Math.cos(a * Math.PI / 180), 37 + R * Math.sin(a * Math.PI / 180)];
    const [x0, y0] = P(a0), [x1, y1] = P(a1);
    return `<path class="face" d="M${x0.toFixed(1)} ${y0.toFixed(1)} A${R} ${R} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" stroke="${v <= 0 ? "rgba(255,77,94,.25)" : pCol(v)}" opacity="${(.35 + .65 * v / 100).toFixed(2)}"/>`; };
  return `<circle class="ring0" cx="37" cy="37" r="${R}"/>${q ? q.map((v, i) => arc(i, v)).join("") : ""}${F.pic ? "" : P_SHIP}`;
}
/* lists that scroll inside a panel: fade the bottom while there's more below */
function moreBelow(body){
  if (!body._mb){ body._mb = 1; body.addEventListener("scroll", () => moreBelow(body), true); }
  for (const el of body.querySelectorAll(".dk-ctr, .dk-pgrid-p, .dk-log, .dk-gear, .dk-mscr")) el.classList.toggle("dk-more", el.scrollTop + el.clientHeight < el.scrollHeight - 2);
}
function partyCard(x, F, P, now){
  const t = TAGC[x.tag] || TAGC.ready;
  const bar = (l, v, lo, o2) => v == null ? "" : `<div data-st="${v < lo ? "crit" : v < lo * 2 ? "warn" : ""}"${o2 && v < 25 ? " data-o2" : ""}><span>${l}</span><u><i style="width:${v.toFixed(0)}%"></i></u><b>${Math.round(v)}%</b></div>`;
  const bars = F.ship ? bar("HULL", F.hull, 25) + bar("SHLD", F.shd, 25) + bar("HLTH", F.hp, 25) : bar("HLTH", F.hp, 25) + bar("O2", F.o2, 25, true) + bar("HYDR", F.hyd, 15);
  const st = x.st || {}, loc = (st.loc?.hier?.length ? st.loc.hier.slice(-2).join(" · ") : [st.loc?.body || readable(st.loc?.place), st.loc?.system].filter(Boolean).join(" · ")) || "";
  const ago = Math.max(0, Math.round((now - (x.seen || now)) / 1000));
  const calm = F.quiet ? (F.ship ? F.shipName : "On foot") : F.s1, sub = F.quiet ? (F.ship ? (st.note ? F.s2 : F.role) : st.note ? F.s2 : "") : F.s2;
  return `<div class="dk-pmh"><b>${esc2(x.name)}${x.ver ? UIx.ver() : ""}</b>${x.you ? `<em class="y">YOU</em>` : ""}${x.host ? "<em>HOST</em>" : ""}<span class="dk-pmtag"><i></i>${t[0]}</span></div>
    <div class="dk-pme"><svg viewBox="0 0 74 74">${pEmblem(F)}</svg></div>
    <div class="dk-pmt"><div class="dk-pms1${F.quiet ? " calm" : ""}">${esc2(calm)}</div><div class="dk-pms2">${esc2(sub || "")}</div></div>
    <div class="dk-pmb">${bars}</div>
    <div class="dk-pmf"><span>${esc2(loc + (st.loc?.armistice ? " · armistice" : ""))}</span><span>${P.demo ? "DEMO" : x.you ? "" : ago > 3 ? (ago >= 120 ? Math.round(ago / 60) + " min" : ago + " s") : "now"}</span></div>
    <div class="dk-pmfx">${/\bdown\b/.test(F.fx) ? `<svg viewBox="0 0 300 60" preserveAspectRatio="none"><path class="base" d="M0 30 H300"/><path d="M0 30 H140 L146 22 L152 36 L158 30 H300"/></svg>` : ""}</div>`;
}
// join order, then your own order on top of it (names: ids change every session)
function partyOrder(list){
  const ord = D.cfg?.partyOrder || [], at = n => { const i = ord.indexOf(n); return i < 0 ? 1e9 : i; };
  return list.map((x, i) => [x, i]).sort((a, b) => at(a[0].name) - at(b[0].name) || num(a[0].joined) - num(b[0].joined) || a[1] - b[1]).map(a => a[0]);
}
const holoKey = m => m ? `${m.kind}|${m.id}|${m.col}` : "";
const spinOn = () => !!D.cfg?.partySpin && !D.lowfx;
function holoPic(m){                    // the picture if it's ready; else ask for it and redraw when it is
  const k = holoKey(m); if (!k) return null; const P = D.pics ||= {};
  if (k in P) return P[k];
  P[k] = null; import("/js/m3d/viewer.js").then(v => v.holoThumb(m.kind, m.id, m.col)).then(u => { P[k] = u || false; if (u) D.pT = 0; }).catch(() => { P[k] = false; });
  return null;
}
// keep one holo element per card across re-renders (no flicker); a canvas when spinning
function placeHolo(el, m, spin){
  const k = holoKey(m) + (spin ? "|spin" : ""), pic = holoPic(m), want = !!m && !!pic;
  if (!want){ el._holo = null; return; }
  if (!el._holo || el._holo._k !== k){
    const h = spin ? Object.assign(document.createElement("canvas"), {width: 160, height: 160}) : Object.assign(new Image(), {src: pic, alt: ""});
    h.className = "dk-pmimg"; h._k = k; h._m = m; el._holo = h;
  }
  const box = el.querySelector(".dk-pme"); if (box && el._holo.parentNode !== box) box.appendChild(el._holo);
}
function spinLoop(){
  if (D.spinRaf) return;
  let i = 0;
  const step = async t => {
    const cv = spinOn() ? [...D.root.querySelectorAll("canvas.dk-pmimg")] : [];
    if (!cv.length || document.hidden){ D.spinRaf = 0; return; }
    const v = await import("/js/m3d/viewer.js");
    for (let n = 0; n < Math.min(3, cv.length); n++, i++){ const c = cv[i % cv.length], m = c._m; if (m) await v.holoDraw(m.kind, m.id, m.col, t / 1000 * .5 + (i % cv.length) * 1.3, c); }
    D.spinRaf = requestAnimationFrame(step);
  };
  D.spinRaf = requestAnimationFrame(step);
}
function partyUpdate(P){
  const grids = D.root.querySelectorAll("[data-pgrid]"); if (!grids.length) return;
  const now = Date.now(); if (D.pT && now - D.pT < 900) return; D.pT = now;   // once a second is plenty
  const T = (now - D.t0) / 1000;
  const list = P ? partyOrder(P.list) : [];
  const cards = list.map((x, i) => {
    const f = P.demo ? demoFrame(T + 23 * (1 + i)).f : x.you ? D.ctx?.frame : x.st.tele;
    const F = partyFacts(x, f, P, now);
    F.pic = !!F.model && !!holoPic(F.model);        // the still picture also says the model exists (spinning or not)
    return {k: x.name, x, F, html: partyCard(x, F, P, now)};
  });
  for (const grid of grids){
    if (D.pdrag?.grid === grid) continue;
    if (!P){ if (grid._none !== 1){ grid._none = 1; grid.innerHTML = `<div class="dk-none">No fleet</div>`; } continue; }
    if (grid._none){ grid._none = 0; grid.innerHTML = ""; }
    const old = new Map([...grid.children].filter(c => c.dataset.pk2).map(c => [c.dataset.pk2, c]));
    const first = new Map([...old].map(([k, c]) => [k, c.getBoundingClientRect()]));
    let prev = null;
    for (const c of cards){
      let el = old.get(c.k);
      if (!el){ el = document.createElement("div"); el.className = "dk-pm"; el.dataset.pk2 = c.k; el._jolt = c.F.jolt; }
      old.delete(c.k);
      if (el._h !== c.html){ el._h = c.html; el.innerHTML = c.html; }
      placeHolo(el, c.F.pic ? c.F.model : null, spinOn());
      el.dataset.fx = c.F.fx; el.dataset.lvl = c.F.lvl; el.dataset.dkwho = c.x.you ? "" : c.x.id;
      el.style.setProperty("--t", (TAGC[c.x.tag] || TAGC.ready)[1]);
      el.classList.toggle("you", !!c.x.you); el.classList.toggle("on", !!D.who && D.who === c.x.id);
      if (el._jolt !== c.F.jolt){ el._jolt = c.F.jolt; el.classList.remove("jolt"); void el.offsetWidth; el.classList.add("jolt"); }
      const at = prev ? prev.nextSibling : grid.firstChild; if (el !== at) grid.insertBefore(el, at); prev = el;
    }
    for (const el of old.values()) el.remove();
    if (spinOn()) spinLoop();
    for (const [k, r0] of first){ const el = grid.querySelector(`:scope > [data-pk2="${CSS.escape(k)}"]`); if (!el) continue;     // slide, don't jump
      const r1 = el.getBoundingClientRect(), dx = r0.left - r1.left, dy = r0.top - r1.top;
      if (Math.abs(dx) + Math.abs(dy) > 2) el.animate([{transform: `translate(${dx}px,${dy}px)`}, {transform: "none"}], {duration: 320, easing: "cubic-bezier(.2,.8,.2,1)"}); }
  }
}
// drag a card to move it; a plain click still opens their readouts
function partyDown(e){
  if (D.edit || e.button !== 0) return;
  const el = e.target.closest(".dk-pm"), grid = el?.parentElement; if (!el || !grid?.matches("[data-pgrid]")) return;
  const r = el.getBoundingClientRect(), d = {grid, el, sx: e.clientX, sy: e.clientY, ox: e.clientX - r.left, oy: e.clientY - r.top, tx: 0, ty: 0, on: false};
  const move = ev => {
    if (!d.on){ if (Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 6) return; d.on = true; D.pdrag = d; el.classList.add("lift"); }
    // layout boxes (offsets), not on-screen ones: the others may be mid-slide
    const G = grid.getBoundingClientRect(), px = ev.clientX - G.left + grid.scrollLeft, py = ev.clientY - G.top + grid.scrollTop;
    const hit = [...grid.children].find(c => c !== el && c.dataset.pk2 && px >= c.offsetLeft && px <= c.offsetLeft + c.offsetWidth && py >= c.offsetTop && py <= c.offsetTop + c.offsetHeight);
    if (hit){
      const kids = [...grid.children], before = kids.indexOf(hit) < kids.indexOf(el);
      const r0 = new Map(kids.map(c => [c, c.getBoundingClientRect()]));
      grid.insertBefore(el, before ? hit : hit.nextSibling);
      for (const c of kids){ if (c === el) continue; const a = r0.get(c), b = c.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
        if (Math.abs(dx) + Math.abs(dy) > 2) c.animate([{transform: `translate(${dx}px,${dy}px)`}, {transform: "none"}], {duration: 240, easing: "cubic-bezier(.2,.8,.2,1)"}); }
    }
    const nx = G.left + el.offsetLeft - grid.scrollLeft, ny = G.top + el.offsetTop - grid.scrollTop;   // where it sits without the lift
    d.tx = ev.clientX - d.ox - nx; d.ty = ev.clientY - d.oy - ny; el.style.transform = `translate(${d.tx}px,${d.ty}px)`;
  };
  const up = () => {
    removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up);
    if (!d.on) return;
    D.pdrag = null; D.pdragEnd = Date.now(); el.classList.remove("lift");
    el.animate([{transform: el.style.transform}, {transform: "none"}], {duration: 220, easing: "cubic-bezier(.2,.8,.2,1)"}); el.style.transform = "";
    const names = [...grid.children].map(c => c.dataset.pk2).filter(Boolean);
    D.cfg.partyOrder = [...names, ...(D.cfg.partyOrder || []).filter(n => !names.includes(n))].slice(0, 64); App.saveSettings();
    for (const g2 of D.root.querySelectorAll("[data-pgrid]")) if (g2 !== grid) D.pT = 0;   // other party panels follow on the next tick
  };
  addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up);
}

window.Deck = {show, hide, refreshFleet, loopFx, demoFrame, pickWho: id => pickWho(id), seek: s => { D.t0 = Date.now() - s * 1000; D.histDemo = D.evDemo = false; }, get tab(){ return D.tab; }, set tab(v){ D.tabSet = true; if (v && v !== D.tab){ D.tab = v; D.page = ""; } }, get demo(){ return D.demo; }, get root(){ return D.root; }, get viewer(){ return D.viewer; }, get footViewer(){ return D.fv; }, get footOn(){ return !!D.fv && !!D.fhost?.isConnected && !D.remote; },
  /* for testing the death card without dying: deathTest({wreck: {reason, part, killer, hit, level}}) in a ship; deathTest(null) respawns */
  deathTest(o){ if (!o){ endDeath(); return; } if (D.dead) endDeath(); startDeath(Date.now(), o); }};
loopFx();
})();

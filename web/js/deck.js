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
const TABS = [["foot", "On foot"], ["flight", "Flight"], ["ground", "Ground"], ["mfd", "MFD"], ["party", "Party"], ["fleet", "Fleet"]];
const NOSEAT = new Set(["fleet", "party", "mfd"]);   // tabs Auto switch leaves alone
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
  wrench: `<svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8 6.2 21l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/></svg>`,
  pop: `<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-8 8M18 14v6H4V6h6"/></svg>`,
  x: `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  fleet: `<svg viewBox="0 0 24 24"><path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M5 18l1 2 2 1-2 1-1 2-1-2-2-1 2-1zM19 15l.7 1.4 1.3.6-1.3.6L19 19l-.7-1.4-1.3-.6 1.3-.6z"/></svg>`,
  deck: `<svg viewBox="0 0 24 24"><path d="M3 6h18v12H3zM3 10h18M8 14h3M14 14h5"/></svg>`,
};

/* ---------- demo stream ----------
   One frame in the telemetry API's own shape, for second t of a 150 s loop. Numbers move smoothly; hits and events are
   placed in time so the light-up effects show. */
const DEMO_LEN = 150;
const wave = (t, p, a = 1) => Math.sin(t / p * Math.PI * 2) * a;
const lerp = (a, b, k) => a + (b - a) * clamp(k, 0, 1);
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const smooth = k => k * k * (3 - 2 * k);
function demoFrame(T){
  const t = T % DEMO_LEN, A = "ANNUNCIATOR_STATE_";
  const vit = {health: {current: 100, max: 100}, oxygen: {current: 98, max: 100}, hunger: {current: 71 - T / 60 % 20, max: 100}, thirst: {current: 84 - T / 45 % 25, max: 100},
    body_temperature: {current: 36.6 + wave(T, 40, .15), max: 45}, heart_rate: 72 + wave(T, 47, 4) + wave(T, 13, 1.5), gravity: 1, pressure: 1.0, intoxication_level: 0};
  const env = {external_temperature: 21.3 + wave(T, 70, .6), ambient_radiation_rate: 0, breathable_atmosphere: true};
  const st = {locomotion: "ACTOR_LOCOMOTION_STATE_ON_FOOT", crew_role: "ACTOR_CREW_ROLE_UNSPECIFIED", seat_name: "", uec_balance: 1284650};
  const f = {actor: {vitals: vit, environment: env, state: st}, weapons: {}, events: {events: []}};
  const evAt = [];
  if (t < 24){                                   // on foot in Lorville, walking to the hangar
    vit.heart_rate = 74 + wave(T, 31, 4) + (t > 14 ? 14 * smooth(seg(t, 14, 18)) : 0); vit.gravity = 1.0;
    return {f, phase: "foot", ev: t < 1 ? "Demo: on foot in Lorville" : t >= 5 && t < 6 ? "Contract accepted: Recover abandoned cargo" : t >= 10 && t < 11 ? "Arrived at Teasa Spaceport" : t >= 15 && t < 16 ? "Heart rate up: running to the hangar" : t >= 20 && t < 21 ? "Hangar assigned: Hornet F7C" : ""};
  }
  // seated
  st.locomotion = "ACTOR_LOCOMOTION_STATE_SEATED"; st.crew_role = "ACTOR_CREW_ROLE_PILOT";
  const ground = t >= 132;
  if (ground){                                   // a Cyclone on the surface
    st.seat_name = "Driver";
    const k = t - 132, sp = smooth(seg(k, 0, 5)) * 24 + wave(k, 4, 2);
    f.vehicle = {state: {name: "Cyclone", class_name: "TMBL_Cyclone", manufacturer: "Tumbril", type: "VEHICLE_TYPE_GROUND", lights_enabled: k > 8, health: .71,
      doors: {open_state: "DOOR_OPEN_STATE_CLOSED", lock_state: "DOOR_LOCK_STATE_LOCKED"},
      annunciators: Object.fromEntries(ANN.map(a => [a, A + "NOMINAL"])),
      power: {powerplants: true, engines: true, weapons: true, coolers: true, life_support: true, gravity_generators: false, sensors: true, shield_generators: false, shield_emitters: false},
      flight: {state: {is_landed: true}, instruments: {speed: sp, heading: (268 + k * 2) % 360, altitude: 312, radar_altitude: 1.2, vertical_speed_indicator: wave(k, 3, .4), g_meter: {current: 1 + Math.abs(wave(k, 2.5, .25)), max: 6}, hydrogen_fuel: .83, quantum_fuel: 0, atmospheric_density: 1}}}};
    return {f, phase: "ground", ev: k < 1 ? "Now in CYCLONE" : ""};
  }
  st.seat_name = "Pilot";
  const vs = {name: "Hornet F7C", class_name: "ANVL_Hornet_F7C", manufacturer: "Anvil Aerospace", type: "VEHICLE_TYPE_SPACESHIP", lights_enabled: false, health: 1,
    doors: {open_state: "DOOR_OPEN_STATE_CLOSED", lock_state: "DOOR_LOCK_STATE_LOCKED"},
    annunciators: Object.fromEntries(ANN.map(a => [a, A + "NOMINAL"])),
    power: {powerplants: true, engines: true, weapons: true, coolers: true, life_support: true, gravity_generators: true, sensors: true, shield_generators: true, shield_emitters: true},
    shields: {level: 1, faces: [1, 1, 1, 1]}, master_mode: {mode: "VEHICLE_MASTER_MODE_SCM", spooled: true}, flight: {}};
  f.vehicle = {state: vs};
  const fi = {speed: 0, heading: 214, altitude: 312, radar_altitude: 0, vertical_speed_indicator: 0, g_meter: {current: 1, max: 9}, hydrogen_fuel: .96, quantum_fuel: .82,
    boost: {engaged: false, output: 0, reserves: .92, critical: false}, atmospheric_density: 1};
  const fs = {is_landed: true, gear: "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED", vtol: "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED"};
  const on = a => ({enabled: true, active: a}), set = {ifcs_core: on(true), ifcs_coupled: on(true), ifcs_esp: on(true), ifcs_stability: on(true), ifcs_g_safe: on(true), ifcs_gravity_compensation: on(true),
    ifcs_cruise_mode: on(false), ifcs_speed_limiter: on(false), ifcs_proximity_assist: on(true), ifcs_proximity_assist_landing: on(true), ifcs_command_behaviour: on(false), ifcs_wind_compensation: on(true),
    advanced_hud_enabled_scm: true, advanced_hud_labels: true, course_prediction: true, ifcs_g_safe_disabled_by_boost: true};
  vs.flight = {instruments: fi, state: fs, settings: set};
  f.weapons = {preset_name: "All guns", preset_index: 0, settings: {staggered_fire: true, precision_lines: true},
    weapons: [1, 2, 3, 4].map(i => ({name: "CF-337 Panther", is_powered: true, ready_to_fire: true, contained_in_preset: true})),
    countermeasures: [{type: "COUNTERMEASURE_TYPE_DECOY", amount: 24}, {type: "COUNTERMEASURE_TYPE_NOISE", amount: 6}]};
  let ev = t < 25 ? "Now in HORNET F7C" : "";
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
    fi.g_meter.current = 2 + Math.abs(wave(k, 2.1, 2.5)); vit.heart_rate = 84 + 38 * Math.sin(seg(k, 0, 30) * Math.PI) + wave(k, 7, 3);
  }
  if (t >= 82){ vs.health = .71; vs.shields.faces = [.85, .9, .92, .88].map(x => Math.min(1, x + (t - 82) * .01)); vs.shields.level = vs.shields.faces.reduce((a, b) => a + b, 0) / 4; }
  if (t >= 100 && t < 118){                      // quantum travel
    const k = t - 100; vs.master_mode = {mode: "VEHICLE_MASTER_MODE_NAVIGATION", spooled: k > 3};
    fi.altitude = 48000; fi.vertical_speed_indicator = 0; fi.heading = 256; fi.g_meter.current = 1.1;
    vs.annunciators.qdrv = A + (k < 4 ? "MINOR_FLASHING" : "NOMINAL");
    fi.speed = k < 4 ? 220 : k < 14 ? 220 + smooth(seg(k, 4, 6)) * 59000000 * (1 - smooth(seg(k, 12, 14))) : 819 - (k - 14) * 140;
    fi.quantum_fuel = .82 - smooth(seg(k, 4, 14)) * .2;
    if (k < 1) ev = "Quantum drive spooling"; else if (k >= 4 && k < 5) ev = "Quantum travel to ArcCorp Mining Area 141"; else if (k >= 14 && k < 15) ev = "Quantum travel complete";
  }
  if (t >= 118){ fi.quantum_fuel = .62; vs.master_mode = {mode: "VEHICLE_MASTER_MODE_SCM", spooled: true}; }
  if (t >= 118 && t < 132){                      // descend and land
    const k = t - 118; fi.speed = Math.max(0, 120 - k * 9); fi.heading = 300;
    fi.altitude = 9000 * (1 - smooth(seg(k, 0, 12))) + 180; fi.radar_altitude = Math.max(0, fi.altitude - 180); fi.atmospheric_density = .8;
    fi.vertical_speed_indicator = -20 * Math.sin(seg(k, 0, 12) * Math.PI) - .5; vs.lights_enabled = true;
    fs.gear = k < 6 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_RETRACTED" : k < 8 ? "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYING" : "VEHICLE_COMPONENT_DEPLOYMENT_STATE_DEPLOYED";
    fs.is_landed = k > 12.5; if (k >= 6 && k < 7) ev = "Gear deploying"; if (k >= 12.5 && k < 13.5) ev = "Landed";
    vit.gravity = 1.69;
  }
  return {f, phase: "flight", ev};
}
const DEMO_LOC = ["Stanton", "Hurston", "Hurston orbit", "Lorville"];
const DEMO_CONTRACTS = [{title: "Recover abandoned cargo", kind: "Pinned · Delivery", where: "Arial · Shubin SMCa-6", steps: [["Collect cargo containers", "0 / 3"], ["Deliver to Lorville", ""]], reward: "12,400 aUEC"},
  {title: "Secure the facility", kind: "Tracked · Mercenary", where: "Hurston · underground facility", steps: [["Eliminate hostile forces", "7 / 18"]], reward: ""}];

/* ---------- the shell ---------- */
function ensureRoot(){
  if (D.root) return D.root;
  const r = document.createElement("div"); r.className = "dk"; r.id = "deck";
  r.innerHTML = `<div class="dk-frame">
    <header class="dk-head">
      <div class="dk-brand"><b>ETHER LINK</b><i>//</i><span>INTERLINK</span><small>Ship, crew and fleet link</small></div>
      <nav class="dk-tabs">${TABS.map(([k, l]) => `<button class="dk-tab" data-dktab="${k}"><span>${l}</span></button>`).join("")}</nav>
      <button class="dk-auto" data-dk="auto" title="Follow the seat you're in: on foot, ship or ground vehicle"><i></i>Auto<span> switch</span></button>
      <div class="dk-who" data-h="whobox"><button class="dk-whob" data-dk="who" title="Whose readouts: yours, or a crew member's (read-only)"><i></i><span data-h="who">YOU</span><em>▾</em></button><div class="dk-whom" data-h="whom"></div></div>
      <div class="dk-sp"></div>
      <button class="dk-src" data-dk="src"><i></i><b data-h="src">DEMO</b><small data-h="srcsub">no telemetry</small></button>
      <button class="dk-ib" data-dk="popself" title="Open this tab in its own window">${IC.pop}</button>
      <button class="dk-ib" data-dk="setup" title="Interlink setup: connect the game's telemetry">${IC.wrench}</button>
      <button class="dk-ib" data-dk="close" title="Close the deck">${IC.x}</button>
    </header>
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
  r.addEventListener("input", e => fleetEvent("onInput", e));
  r.addEventListener("change", e => fleetEvent("onChange", e));
  D.root = r; return r;
}
const H = k => D.root.querySelector(`[data-h="${k}"]`);
function fleetEvent(fn, e){ if (D.tab === "fleet" && D.root.querySelector("[data-dkbody]").contains(e.target)) App.byId.fleet?.[fn]?.(e); }

/* ---------- building blocks (built once, updated through data-b / data-p / data-st) ---------- */
const tile = (ic, title, body, o = {}) => `<section class="dk-t ${o.cls || ""}" ${o.a ? `data-a="${o.a}"` : ""} ${o.st ? `data-st="${o.st}"` : ""} ${o.style ? `style="${o.style}"` : ""}>
  <header><span class="ic">${ic || ""}</span><span class="tt">${esc2(title)}</span>${o.right ? `<span class="rt">${o.right}</span>` : ""}</header>${body}</section>`;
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
  const t = []; for (let a = -180; a <= 540; a += 10){ const x = a * 3; t.push(`<i style="left:${x}px" class="${a % 30 ? "" : "m"}">${a % 30 ? "" : `<em>${((a % 360) + 360) % 360}</em>`}</i>`); }
  return `<div class="dk-tape"><div class="dk-tape-in" data-tape="${k}">${t.join("")}</div><u></u></div>`;
}
const lamp = (k, l) => `<div class="dk-lamp" data-st="" data-lamp="${k}"><i></i><span>${l}</span><b data-b="${k}">—</b></div>`;

/* ---------- pages ---------- */
function pageFoot(){
  return `<div class="dk-g dk-foot-g">
    ${tile(IC.self, "Personal systems", `<div class="dk-loc">${IC.pin}<span data-b="loc">—</span></div>
      <div class="dk-hp"><div class="dk-ring" data-p="hp" data-st=""><svg viewBox="0 0 100 100"><circle class="trk" r="44" cx="50" cy="50"/><circle class="val" data-ring="hp" r="44" cx="50" cy="50" pathLength="100" stroke-dasharray="100 100" transform="rotate(-90 50 50)"/></svg><div><b data-b="hp">—</b><small>Health</small></div></div>
        <div class="dk-hr"><div class="dk-hrv"><small>Heart rate</small><div><b data-b="hr">—</b><span>BPM</span></div><em data-b="hrst">—</em></div><div class="dk-ecg"><svg viewBox="0 0 200 50" preserveAspectRatio="none"><path data-ecg d="M0 25h200"/></svg></div></div></div>
      <div class="dk-kvs"><div class="dk-kv"><span>Drug level (BDL)</span><b data-b="bdl">CLEAR</b></div>${bar("bdl", "warn")}
        <div class="dk-kv dk-note"><span data-b="bdlnote">Nothing in your system</span></div>
        <div class="dk-kv"><span>Stance</span><b data-b="stance">—</b></div><div class="dk-kv"><span>aUEC</span><b data-b="uec">—</b></div><div class="dk-kv"><span>Zone</span><b data-b="zone2">—</b></div><div class="dk-kv"><span>CrimeStat</span><b data-b="cs">—</b></div></div>`, {cls: "dk-span2r dk-personal", a: "pers"})}
    ${tile(IC.drop, "Hydration", `${bigv("thirst", "%")}${segbar("thirst")}`, {cls: "dk-small", a: "th"})}
    ${tile(IC.fork, "Nutrition", `${bigv("hunger", "%")}${segbar("hunger")}`, {cls: "dk-small", a: "hu"})}
    ${tile(IC.o2, "Oxygen", `${bigv("o2", "%")}${segbar("o2")}`, {cls: "dk-small", a: "o2"})}
    ${tile(IC.thermo, "Body temp", `${bigv("bt", "°C", "btst")}`, {cls: "dk-small", a: "bt"})}
    ${tile(IC.lungs, "Atmosphere", `<div class="dk-v txt"><b data-b="atm">—</b></div><div class="dk-sub" data-b="atmsub">&nbsp;</div>`, {cls: "dk-small", a: "atm"})}
    ${tile(IC.thermo, "Outside", `${bigv("ext", "°C")}`, {cls: "dk-small", a: "ext"})}
    ${tile(IC.press, "Pressure", `${bigv("press", "ATM")}`, {cls: "dk-small", a: "prs"})}
    ${tile(IC.grav, "Gravity", `${bigv("grav", "G")}`, {cls: "dk-small", a: "grv"})}
    ${tile(IC.rad, "Radiation", `${bigv("rad", "rad/s")}`, {cls: "dk-small", a: "rad"})}
    ${tile(IC.zone, "Zone", `<div class="dk-v txt"><b data-b="zone">—</b></div><div class="dk-sub" data-b="zonesub">&nbsp;</div>`, {cls: "dk-small", a: "zone"})}
    ${tile(IC.log, "Event log", `<div class="dk-log" data-log></div>`, {cls: "dk-logt", a: "log", right: `<span data-b="logn">0 entries</span>`})}
    ${tile(IC.life, "Vitals · last 5 min", `<div class="dk-trend" data-trend><svg viewBox="0 0 300 100" preserveAspectRatio="none"><g class="gr"></g><path data-tr="hr"/><path data-tr="thirst"/><path data-tr="hunger"/><path data-tr="o2"/></svg></div>
      <div class="dk-trleg"><span class="hr">Heart rate <b data-b="tr_hr">—</b></span><span class="thirst">Hydration <b data-b="tr_thirst">—</b></span><span class="hunger">Nutrition <b data-b="tr_hunger">—</b></span><span class="o2">Oxygen <b data-b="tr_o2">—</b></span></div>`, {cls: "dk-trendt", a: "trend"})}
    ${contractsTile()}
  </div>`;
}
function contractsTile(){
  return tile(IC.ctr, "Contracts", `<div class="dk-ctr" data-ctr></div>`, {cls: "dk-ctrt amber", a: "ctr", right: `<span data-b="ctrn">—</span>`});
}
function vehicleTile(ground){
  return tile(ground ? IC.gear : IC.ship, "Active vehicle", `<div class="dk-chips" data-chips></div>
    <div class="dk-holo" data-holo><span class="dk-holo-busy"></span></div>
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
function powerTile(list){
  return tile(IC.bolt, "Power management", `<div class="dk-pwr">
    <div class="dk-pp" data-st="" data-pp><small>Power plant</small><div class="dk-ppbars">${"<i></i>".repeat(10)}</div><span><b data-b="ppn">—</b> powered</span><div class="dk-ppst" data-b="pp">—</div></div>
    ${list.map(([k, l, ic]) => `<div class="dk-sys" data-st="" data-sys="${k}"><small>${l}</small><div class="dk-sysic">${ic}</div><div class="dk-pips">${"<i></i>".repeat(4)}</div><b data-b="sys_${k}">—</b></div>`).join("")}</div>`,
    {cls: "dk-power", a: "pwr", right: `<span data-b="pwrsum">—</span>`});
}
function pageFlight(){
  return `<div class="dk-g dk-flight-g">
    ${vehicleTile(false)}
    ${tile(IC.spd, "Velocity", `<div class="dk-velo">${bigv("spd", "m/s", "spdsub")}${arc("spd")}</div><div class="dk-kv"><span>Boost</span><b data-b="boost">—</b></div>${segbar("boost", "fine")}`, {cls: "dk-velt", a: "velo"})}
    ${tile(IC.grav, "G-load", `${bigv("gl", "G")}${segbar("gl", "short")}`, {a: "gl"})}
    ${tile(IC.hdg, "Heading", `${bigv("hdg", "°")}${tape("hdg")}`, {a: "hdg"})}
    ${tile(IC.h2, "Hydrogen", `<div class="dk-kv"><span>Hydrogen tanks</span><b data-b="h2">—</b></div>${segbar("h2", "fine")}`, {cls: "dk-fuel", a: "h2"})}
    ${tile(IC.qt, "Quantum", `<div class="dk-kv"><span data-b="qtst">Drive idle</span><b data-b="qf">—</b></div>${segbar("qf", "fine")}<div class="dk-sub" data-b="qteta">&nbsp;</div>`, {cls: "dk-fuel", a: "qt"})}
    ${tile(IC.vs, "Vertical speed", `${bigv("vsi", "m/s", "vsist")}`, {a: "vsi"})}
    ${tile(IC.alt, "Altitude", `${bigv("alt", "m", "altsub")}`, {a: "alt"})}
    ${tile(IC.ctl, "Controls", `<div class="dk-ctl">${lamp("lights", "Lights")}${lamp("coupled", "Flight")}${lamp("vtol", "VTOL")}${lamp("ready", "Flight ready")}</div>`, {cls: "dk-ctlt", a: "ctl"})}
    ${tile(IC.wpn, "Weapons", `<div class="dk-wpns" data-wpns></div>`, {cls: "dk-wpnt", a: "wpn", right: `<span data-b="wpreset">—</span>`})}
    ${powerTile(PWRS)}
  </div>`;
}
function pageGround(){
  return `<div class="dk-g dk-ground-g">
    ${vehicleTile(true)}
    ${tile(IC.spd, "Velocity", `<div class="dk-velo">${bigv("spd", "m/s", "spdsub")}${arc("spd")}</div>`, {cls: "dk-velt", a: "velo"})}
    ${tile(IC.hdg, "Heading", `${bigv("hdg", "°")}${tape("hdg")}`, {a: "hdg"})}
    ${tile(IC.grav, "G-load", `${bigv("gl", "G")}${segbar("gl", "short")}`, {a: "gl"})}
    ${tile(IC.ctl, "Controls", `<div class="dk-ctl">${lamp("lights", "Lights")}${lamp("doors", "Doors")}</div>`, {cls: "dk-ctlt", a: "ctl"})}
    ${tile(IC.h2, "Fuel", `<div class="dk-kv"><span>Hydrogen</span><b data-b="h2">—</b></div>${segbar("h2", "fine")}`, {cls: "dk-fuel", a: "h2"})}
    ${powerTile(PWRS.filter(p => ["weapons", "engines", "life_support", "sensors", "coolers"].includes(p[0])))}
  </div>`;
}
const IFCS = [["ifcs_coupled", "Coupled"], ["ifcs_cruise_mode", "Cruise"], ["ifcs_esp", "ESP"], ["ifcs_g_safe", "G-safe"], ["ifcs_speed_limiter", "Speed limiter"], ["ifcs_proximity_assist", "Prox assist"],
  ["ifcs_gravity_compensation", "Grav comp"], ["ifcs_stability", "Stability"], ["ifcs_command_behaviour", "Auto slowdown"], ["ifcs_wind_compensation", "Wind comp"], ["ifcs_proximity_assist_landing", "Landing assist"], ["ifcs_core", "IFCS"]];
const CONF = [["s.advanced_hud_enabled_scm", "Advanced HUD (SCM)"], ["s.advanced_hud_enabled_nav", "Advanced HUD (NAV)"], ["s.advanced_hud_labels", "HUD labels"], ["s.course_prediction", "Course prediction"],
  ["s.ifcs_spacebreak_enables_boost", "Spacebrake enables boost"], ["s.ifcs_g_safe_disabled_by_boost", "Boost disables G-safe"], ["s.flight_light_amplification", "Light amplification"],
  ["w.gimbals_locked", "Gimbals locked"], ["w.staggered_fire", "Staggered fire"], ["w.precision_lines", "Precision lines"], ["w.use_lag_pips", "Lag pips"], ["w.use_single_pips", "Single pip"]];
function pageMfd(){
  const strip = [["spd", "Velocity", "m/s"], ["alt", "Altitude", "m"], ["hdg", "Heading", "°"], ["vsi", "Vertical", "m/s"], ["gl", "G-load", "G"], ["h2", "Hydrogen", ""], ["boost", "Boost", ""], ["mode", "Flight", ""], ["gear", "Gear", ""]];
  return `<div class="dk-mfd">
    <div class="dk-mfdhead"><div class="dk-vname sm"><b data-b="vname">—</b><small><i>///</i> <span data-b="vmake">—</span></small></div>
      ${strip.map(([k, l, u]) => `<div class="dk-ms"><small>${l}</small><div><b data-b="${k}">—</b>${u ? `<span>${u}</span>` : ""}</div></div>`).join("")}</div>
    <div class="dk-mfdg">
      ${tile(IC.self, "Self status", `<div class="dk-self"><div class="dk-vbar" data-p="hull"><i></i><small>Hull</small><b data-b="hull">—</b></div>
          <div class="dk-faces" data-faces><svg viewBox="0 0 120 120"><circle class="core" cx="60" cy="60" r="22"/>${[0, 1, 2, 3].map(i => `<path data-face="${i}" d=""/>`).join("")}<text x="60" y="64" data-b="shldc">—</text></svg></div>
          <div class="dk-vbar" data-p="shld"><i></i><small>Shields</small><b data-b="shld">—</b></div></div>
        <div class="dk-selfrow"><div><small>Decoy</small>${B("decoy")}</div><div><small>Noise</small>${B("noise")}</div><div><small>Weapons ready</small>${B("wready")}</div></div>`, {cls: "dk-mfdp"})}
      ${tile(IC.bolt, "Power", `<div class="dk-pcols">${PWRS.map(([k, l, ic]) => `<div class="dk-pcol" data-st="" data-sys="${k}" title="${l}"><div class="dk-pstack">${"<i></i>".repeat(8)}</div><span>${ic}</span><small>${PSHORT[k]}</small></div>`).join("")}</div>
        <div class="dk-kv"><span>Power plant</span><b data-b="pp">—</b></div>`, {cls: "dk-mfdp"})}
      ${tile(IC.ctl, "IFCS", `<div class="dk-ifcs">${IFCS.map(([k, l]) => `<div class="dk-if" data-st="" data-if="${k}"><b>${l}</b><small data-b="if_${k}">—</small></div>`).join("")}</div>`, {cls: "dk-mfdp"})}
      ${tile(IC.cfg, "Configuration", `<div class="dk-conf">${CONF.map(([k, l]) => `<div class="dk-cf" data-st="" data-cf="${k}"><span>${l}</span><i></i></div>`).join("")}</div>`, {cls: "dk-mfdp"})}
    </div></div>`;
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
  const ix = num(av.intoxication_level); V.bdl = ix ? Math.round(ix * 10) + "%" : "CLEAR"; P.bdl = ix * 10; V.bdlnote = ix ? (ix * 10 > 50 ? "Overdose: get medical help" : "Substances in your system") : "Nothing in your system";
  V.stance = /SEATED/.test(as.locomotion) ? "SEATED" : /EVA/.test(as.locomotion) ? "EVA" : /ON_FOOT/.test(as.locomotion) ? "STANDING" : "—";
  V.uec = D.remote ? "PRIVATE" : as.uec_balance != null ? fmt(as.uec_balance) : "—";
  const s = gl?.state || {}, al = as.location;                       // 5.0: the game's own location; else Game.log
  const tl = (al?.hierarchy || []).map(h => h.display_name || h.id).filter(Boolean);
  const loc = D.demo ? DEMO_LOC : tl.length ? tl : [s.system, s.body, s.location].filter(Boolean);
  V.loc = loc.length ? loc.join("  ›  ").toUpperCase() : "LOCATION UNKNOWN";
  const arm = al ? !!al.armistice_zone : !!s.armistice, jur = al?.jurisdiction?.display_name || s.jurisdiction || "";
  V.zone = D.demo ? "OPEN" : arm ? "ARMISTICE" : s.monitored === false ? "UNMONITORED" : (al || s.system) ? "OPEN" : "—";
  V.zonesub = D.demo ? "Hurston Dynamics" : jur; V.zone2 = V.zone; ST.zone = arm ? "info" : s.monitored === false ? "warn" : "";
  const cs = num(as.crime_stat); V.cs = as.crime_stat == null && !D.demo ? "—" : String(cs); ST.cs = cs >= 3 ? "crit" : cs > 0 ? "warn" : "";
  // vehicle
  if (vs){
    const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {}, se = g(vs, "flight.settings") || {};
    V.vname = (Names.ship(vs.name || vs.class_name) || "—").toUpperCase(); V.vmake = String(vs.manufacturer || Names.maker(vs.class_name || vs.name)).toUpperCase() || "—";
    V.vtype = enumL(vs.type, "VEHICLE_TYPE_");
    const sp = num(fi.speed); V.spd = sp > 99999 ? (sp / 1e6).toFixed(1) + "M" : fmt(sp); P.spd = clamp(sp / (vs.type === "VEHICLE_TYPE_GROUND" ? 40 : sp > 1300 ? sp : 1300) * 100);
    const mm = String(vs.master_mode?.mode || "");
    V.mode = /NAV/.test(mm) ? "NAV" : /STEALTH/.test(mm) ? "STEALTH" : /SCM/.test(mm) ? "SCM" : vs.type === "VEHICLE_TYPE_GROUND" ? "GROUND" : "—";
    V.spdsub = sp > 100000 ? "QUANTUM TRAVEL" : (V.mode === "NAV" ? "NAV MODE" : V.mode) + (se.ifcs_cruise_mode?.active ? " · CRUISE" : "") + (fi.boost?.engaged ? " · BOOSTING" : "");
    const gc = num(fi.g_meter?.current), gm = num(fi.g_meter?.max) || 9; V.gl = gc.toFixed(1); P.gl = gc / gm * 100; ST.gl = gc / gm > .8 ? "crit" : gc / gm > .6 ? "warn" : "";
    V.hdg = Math.round(num(fi.heading)) % 360; P.hdg = num(fi.heading);
    const vsi = num(fi.vertical_speed_indicator); V.vsi = (vsi > 0 ? "+" : "") + vsi.toFixed(1); V.vsist = vsi > .5 ? "CLIMBING" : vsi < -.5 ? "DESCENDING" : "LEVEL";
    const alt = num(fi.altitude); V.alt = alt > 1e7 || !isFinite(alt) ? "—" : fmt(alt); V.altsub = `RADAR ${fi.radar_altitude && fi.radar_altitude < 1e7 ? fmt(fi.radar_altitude) + " m" : "—"} · ATMO ${num(fi.atmospheric_density).toFixed(2)}`;
    const h2 = p01(fi.hydrogen_fuel), qf = p01(fi.quantum_fuel); V.h2 = Math.round(h2) + "%"; P.h2 = h2; V.qf = Math.round(qf) + "%"; P.qf = qf; ST.h2 = h2 < 10 ? "crit" : h2 < 25 ? "warn" : "";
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
    ST.gearchip = /DEPLOYED/.test(gear) ? "warn" : /ING/.test(gear) ? "flash" : "";
    const hull = vs.health != null ? p01(vs.health) : null; V.hull = hull == null ? "—" : Math.round(hull) + "%"; P.hull = hull ?? 0; ST.hull = hull != null && hull < 25 ? "crit" : hull != null && hull < 50 ? "warn" : "";
    const sh = vs.shields ? p01(vs.shields.level) : null; V.shld = sh == null ? "NONE" : Math.round(sh) + "%"; P.shld = sh ?? 0; ST.shld = sh != null && sh < 25 ? "crit" : sh != null && sh < 50 ? "warn" : "";
    V.shldc = sh == null ? "—" : Math.round(sh) + "%";
    const cms = f.weapons?.countermeasures || [], cm = t => cms.find(c => String(c.type).includes(t));
    V.decoy = cm("DECOY") ? fmt(cm("DECOY").amount) : "—"; V.noise = cm("NOISE") ? fmt(cm("NOISE").amount) : "—";
    const wl = f.weapons?.weapons || []; V.wready = wl.length ? `${wl.filter(w => w.ready_to_fire).length} / ${wl.length}` : "—";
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
    for (const [k] of IFCS){ const a = se[k]; V["if_" + k] = !a ? "—" : a.active ? "ON" : a.enabled ? "AVAILABLE" : "OFF"; ST["if_" + k] = a?.active ? "on" : a?.enabled ? "avail" : ""; }
    for (const [k] of CONF){ const [o, f2] = k.split("."), on = !!(o === "s" ? se[f2] : f.weapons?.settings?.[f2]); ST["cf_" + k] = on ? "on" : ""; }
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
  for (const a of ["hit", "misl", "shld", "cool", "qdrv", "pwr", "thr", "wpn", "radr", "prox"]){ const s = annOn(ann[a]); if (s === "crit") crit.push(map[a]); else if (s === "warn") warn.push(map[a]); }
  for (const a of D.ctx?.alerts || []) if (a.text && !/^(SHLD|HIT|MISL|WPN|COOL|QDRV|PWR|THR|RADR|PROX) /.test(a.text)) (a.lvl === "crit" ? crit : warn).push(a.text.toUpperCase());
  if (crit.length) return ["crit", "WARNING · " + crit.slice(0, 3).join(" · ")];
  if (warn.length) return ["warn", "CAUTION · " + warn.slice(0, 3).join(" · ")];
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
  for (const el of E.tape){ const v = P[el.dataset.tape] ?? 0; el.style.transform = `translateX(${(-(v * 3) - 180 * 3 + el.parentNode.clientWidth / 2).toFixed(1)}px)`; }
  for (const el of E.sys){ setSt(el, ST["sys_" + el.dataset.sys]); }
  for (const el of E.ifs) setSt(el, ST["if_" + el.dataset.if]);
  for (const el of E.cfs) setSt(el, ST["cf_" + el.dataset.cf]);
  for (const el of E.lamps) setSt(el, ST[el.dataset.lamp]);
  const gc = D.root.querySelector("[data-gearchip]"); if (gc) setSt(gc, ST.gearchip);
  const pp = D.root.querySelector("[data-pp]"); if (pp) setSt(pp, ST.pp);
  for (const k of ["zone"]){ const el = D.root.querySelector(`[data-b="${k}"]`)?.closest(".dk-t"); if (el) setSt(el, ST[k]); }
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
  rows.sort((a, b) => b.at - a.at);
  return rows.slice(0, 40);
}
function updateLog(){
  const el = D.root.querySelector("[data-log]"); if (!el) return;
  const rows = logRows(), key = rows.map(r => r.at + r.text).join("|"); if (el._k === key) return;
  const fresh = el._k !== undefined; el._k = key;
  if (D.remote){ el.innerHTML = `<div class="dk-none">${esc2(D.remote.name)}'s event log stays on their PC: event logs are never shared.</div>`; el._k = "remote" + D.remote.id;
    const n = D.root.querySelector('[data-b="logn"]'); if (n) setText(n, "NOT SHARED"); return; }
  el.innerHTML = rows.map((r, i) => `<div class="dk-lr ${r.lvl || ""} ${fresh && i === 0 ? "new" : ""}"><i></i><span>${App.clock(new Date(r.at), true)}</span><b>${esc2(r.text)}</b></div>`).join("") || `<div class="dk-none">Nothing yet this session.</div>`;
  const n = D.root.querySelector('[data-b="logn"]'); if (n) setText(n, rows.length + " entries");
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
    || `<div class="dk-none">${D.remote ? "No tracked contract shared." : "No accepted contracts in Game.log this session."}</div>`;
  const n = D.root.querySelector('[data-b="ctrn"]'); if (n) setText(n, list.length ? String(list.length).padStart(2, "0") + " ACTIVE" : "NONE");
}
/* weapons list (Flight, 16:9) */
function updateWeapons(){
  const el = D.root.querySelector("[data-wpns]"); if (!el) return;
  const L = D.wpn || [], key = JSON.stringify(L); if (el._k === key) return; el._k = key;
  el.innerHTML = L.map((w, i) => `<div class="dk-wr" data-st="${w.ready_to_fire ? "on" : w.is_powered ? "avail" : ""}"><span>${String(i + 1).padStart(2, "0")}</span><b>${esc2(Names.weapon(w.name) || "Weapon")}</b><em>${w.ready_to_fire ? "READY" : w.is_powered ? "POWERED" : "OFF"}</em></div>`).join("")
    || `<div class="dk-none">No weapons reported.</div>`;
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
async function holo(vs){
  const slot = D.root.querySelector("[data-holo]"); if (!slot) return;
  const id = vs ? packId(vs.class_name) : "";
  if (!id && !D.vloading){ parkViewer(); return; }   // out of the seat: the last ship waits for you to sit back down
  if (!D.vhost){ D.vhost = document.createElement("div"); D.vhost.className = "m3d-host dk-vhost"; }
  if (D.vhost.parentNode !== slot) slot.prepend(D.vhost);
  D.viewer?.setPaused?.(false);   // kept from before (same ship): straight back, nothing reloads
  if (id !== D.vship && !D.vloading){
    D.vloading = true; D.vship = id; slot.classList.add("busy");
    if (D.viewer){ D.viewer.dispose(); D.viewer = null; }
    // holoOnly: only ever the hologram, so no textured materials are built (the slow part); holo: from the first frame
    if (id) try { const mod = await import("/js/m3d/viewer.js"); D.viewer = await mod.createShipViewer(D.vhost, id, {pins: false, view: "34", zoom: .72, holoOnly: true, holo: "holo", holoColor: 0x5fe3ff}); D.lastHull = null; }
      catch(e){ D.viewer = null; }
    D.vloading = false; slot.classList.remove("busy");
    if (D.viewer && !D.vhost.isConnected) D.viewer.setPaused?.(true);   // you left while it loaded
  }
  if (D.viewer && vs){
    D.viewer.shields?.(D.faces || [], 0x5fe3ff);                  // (needs the matching viewer.js)
    const hull = vs.health != null ? p01(vs.health) : null;
    if (hull != null && D.lastHull != null && hull < D.lastHull - .5) D.viewer.hullHit?.();
    D.lastHull = hull;
  }
}

/* ---------- show / hide / refresh ---------- */
function wantTab(f){
  const vs = g(f, "vehicle.state");
  if (!vs) return "foot";
  return vs.type === "VEHICLE_TYPE_GROUND" || vs.type === "VEHICLE_TYPE_GRAVLEV" ? "ground" : "flight";
}
function build(){
  const body = D.root.querySelector("[data-dkbody]");
  if (D.tab === "fleet"){ body.className = "dk-body dk-fleet"; body.innerHTML = fleetHtml(); D.page = "fleet"; collect(); return; }
  if (D.tab === "party"){ body.className = "dk-body dk-party"; body.innerHTML = `<div class="dk-pgrid" data-pgrid></div>`; D.page = "party"; D.pkey = ""; collect(); return; }
  body.className = "dk-body";
  body.innerHTML = {foot: pageFoot, flight: pageFlight, ground: pageGround, mfd: pageMfd}[D.tab]()
    + (D.tab === "foot" ? "" : `<div class="dk-novh"><b>Not in a vehicle</b><small>Take a seat and this page fills in.${D.cfg.autoTab ? "" : " Auto switch follows the seat you're in."}</small></div>`);
  D.page = D.tab; parkViewer();   // the ship stays loaded (switching tabs used to throw it away and load it again)
  collect();
  for (const el of body.querySelectorAll(".dk-t")) el.classList.add("dk-in");     // power-up animation
}
function fleetHtml(){
  const fl = App.byId.fleet; if (!fl) return `<div class="dk-none">Fleet isn't available.</div>`;
  return `<div class="dk-fleetwrap">${fl.renderBody()}</div>`;
}
function tabs(){
  for (const b of D.root.querySelectorAll("[data-dktab]")) b.classList.toggle("on", b.dataset.dktab === D.tab);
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
  ensureRoot(); D.ctx = ctx; D.cfg = ctx.cfg;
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
  if (D.cfg.autoTab && f && !NOSEAT.has(D.tab)){ const w = wantTab(f); if (w !== D.tab){ D.tab = w; if (!remote) D.cfg.tab = w; } }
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
  H("srcsub").textContent = D.demo ? (ctx.state?.enabled ? "waiting for the game" : "no telemetry") : live ? (ctx.state.rate ? ctx.state.rate + " updates/s" : "game connected") : (ctx.state?.status || "");
  D.root.querySelector('[data-dk="src"]').dataset.st = D.demo ? "demo" : live ? "live" : "off";
  }
  if (D.tab === "fleet") { D.root.querySelector('[data-dk="popself"]').title = "Open Fleet in its own window"; }
  // footer
  const R = values(f, gl);
  const [lvl, txt] = alertText(f, R.ann);
  const stE = H("state"); if (stE.dataset.st !== lvl){ stE.dataset.st = lvl; lightUp(stE); } setText(H("statetxt"), D.demo && lvl === "ok" ? "ALL SYSTEMS NOMINAL" : txt);
  D.root.dataset.alert = lvl;
  setText(H("seat"), R.seat);
  const dbg = g(f, "game.debug"), ping = num(dbg?.network?.ping_ms);
  setText(H("rate"), D.demo ? "DEMO · NO LIVE DATA" : live ? (dbg?.fps ? `FPS ${Math.round(dbg.fps)} · PING ${ping ? Math.round(ping) + " MS" : "—"}${dbg.server?.fps ? " · SERVER " + Math.round(dbg.server.fps) : ""}` : `${ctx.state.rate || "—"} UPDATES/S`) : String(ctx.state?.status || "off").toUpperCase());
  if (D.page === "party") partyUpdate(P);
  else if (D.page !== "fleet"){
    const body = D.root.querySelector("[data-dkbody]"), novh = (D.page === "flight" || D.page === "ground" || D.page === "mfd") && !g(f, "vehicle.state");
    if (body.classList.contains("novh") !== novh) body.classList.toggle("novh", novh);
    D.hist = (D.hists ||= {})[remote ? remote.id : "me"] ||= [];
    if (remote && remote.st.tele == null && !P.demo){ D.hist.length = 0; }
    trackTrends(f, !!remote); D.hists[remote ? remote.id : "me"] = D.hist;
    update(R); updateLog(); updateContracts(); updateWeapons(); updateTrends();
    if (D.page === "flight" || D.page === "ground") holo(g(f, "vehicle.state"));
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
function tick(){
  if (!D.root) return;
  setText(H("clock"), App.clock(new Date(), true));
  setText(H("sess"), hhmmss(Date.now() - D.t0));
}
/* the hologram ship is kept in memory while Interlink is hidden or on another tab: paused (draws nothing) and its
   element set aside, then put back as it was. Only a different ship replaces it. */
function parkViewer(){ D.viewer?.setPaused?.(true); D.vhost?.remove(); }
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
  body.innerHTML = fleetHtml();
}
let ecgTimer = null;
// the ECG trace and the clocks, while Interlink is on screen (nothing at all while it's hidden or the window is)
function loopFx(){ clearInterval(ecgTimer); ecgTimer = setInterval(() => { if (!document.body.classList.contains("dk-on") || document.hidden) return; if (!D.lowfx) ecgStep(); tick(); }, 60); }

function onClick(e){
  const t = e.target, q = s => t.closest(s);
  let el;
  if (!q(".dk-who")) H("whobox")?.classList.remove("open");
  if ((el = q("[data-dktab]"))){ const tab = el.dataset.dktab;
    if (tab !== "fleet" && tab !== "party"){ D.cfg.lastTele = tab; if (tab !== "mfd") D.cfg.autoTab = false; }
    D.cfg.tab = tab; App.saveSettings();
    if (App.cur?.id === "fleet" && tab !== "fleet"){ D.tab = tab; D.page = ""; App.switchTo("telemetry"); return; }   // Fleet module → the telemetry tabs
    D.tab = tab; D.page = ""; App.byId.telemetry?.deckRefresh?.(); if (tab === "fleet") App.render(true); return; }
  if ((el = q("[data-dkwho]"))){ pickWho(el.dataset.dkwho); return; }
  if ((el = q("[data-dk]"))){ const a = el.dataset.dk;
    if (a === "who"){ H("whobox").classList.toggle("open"); return; }
    if (a === "auto"){ D.cfg.autoTab = !D.cfg.autoTab; App.saveSettings(); tabs(); return App.byId.telemetry?.deckRefresh?.(); }
    if (a === "popself") return D.tab === "fleet" ? App.popOut("fleet", "fleet") : App.popOut("telemetry", "deck:" + D.tab);
    if (a === "setup"){ return App.byId.telemetry?.openSetup?.(); }
    if (a === "src"){ return App.byId.telemetry?.openSetup?.(); }
    if (a === "close"){ return App.byId.telemetry?.closeDeck?.(); }
  }
  fleetEvent("onClick", e);
}

/* ---------- the crew: whose readouts, and the Party tab ---------- */
function party(){ try { return App.byId.fleet?.party?.() || null; } catch(e){ return null; } }
const TAGC = {ready: ["READY", "#7dff9a"], busy: ["BUSY", "#5fe3ff"], help: ["NEED HELP", "#ffc04a"], down: ["DOWN", "#ff5a4a"], afk: ["AFK", "#8a96a3"]};
function whoBar(P){
  const box = H("whobox"), others = P ? P.list.filter(x => !x.you) : [];
  box.classList.toggle("on", others.length > 0); if (!others.length){ box.classList.remove("open"); return; }
  setText(H("who"), D.remote ? D.remote.name.toUpperCase() : "YOU");
  box.dataset.st = D.remote ? "crew" : "";
  const key = (D.who || "") + "|" + others.map(x => x.id + x.name + x.tag).join(",");
  const m = H("whom"); if (m._k === key) return; m._k = key;
  m.innerHTML = `<button data-dkwho="" class="${D.who ? "" : "on"}"><b>You</b><small>your own readouts</small></button>`
    + others.map(x => `<button data-dkwho="${esc2(x.id)}" class="${D.who === x.id ? "on" : ""}"><b>${esc2(x.name)}</b><small>${esc2(shipLine(x))}</small><i style="--c:${(TAGC[x.tag] || TAGC.ready)[1]}"></i></button>`).join("");
}
function shipLine(x){ const sh = x.st.ship; return sh && !x.st.onFoot ? Names.ship(sh.name || sh.cls) || "" : x.st.onFoot ? "On foot" : x.st.tele ? "" : "no readouts shared"; }
function pickWho(id){
  D.who = id || ""; H("whobox").classList.remove("open"); D.page = "";
  const P = party(), x = P?.list.find(y => y.id === D.who);
  if (x && NOSEAT.has(D.tab) && D.tab !== "mfd"){ const f = P.demo ? demoFrame(0).f : x.st.tele; D.tab = f ? wantTab(f) : "foot"; }
  if (!x && D.tab === "party") D.tab = D.cfg.tab && !NOSEAT.has(D.cfg.tab) ? D.cfg.tab : "foot";
  App.byId.telemetry?.deckRefresh?.();
}
/* Party: everyone in the fleet at a glance, the most important readouts; click a card for their pages */
function partyUpdate(P){
  const el = D.root.querySelector("[data-pgrid]"); if (!el) return;
  const now0 = Date.now(); if (el._k && now0 - (el._t || 0) < 900) return; el._t = now0;   // once a second is plenty
  if (!P){ el.innerHTML = `<div class="dk-none">Host or join a fleet (Fleet tab) to see your crew here.</div>`; return; }
  const now = Date.now(), T = (now - D.t0) / 1000;
  const cards = P.list.map((x, i) => {
    const f = P.demo ? demoFrame(T + 23 * (1 + i)).f : x.you ? D.ctx?.frame : x.st.tele;
    const av = g(f, "actor.vitals") || {}, vs = g(f, "vehicle.state"), fi = g(vs, "flight.instruments") || {}, as = g(f, "actor.state") || {};
    const st = x.st, sh = st.ship || {}, vit = st.vitals || {};
    const hp = av.health ? gp(av.health) : vit.health != null ? vit.health * 100 : null, o2 = av.oxygen ? gp(av.oxygen) : vit.o2 != null ? vit.o2 * 100 : null;
    const hull = sh.hull != null ? sh.hull * 100 : vs?.health != null ? p01(vs.health) : null, shd = sh.shield != null ? sh.shield * 100 : vs?.shields?.level != null ? p01(vs.shields.level) : null;
    const row = (l, v, p, lo) => `<div class="dk-pr"><span>${l}</span><b>${v}</b>${p != null ? `<i class="dk-pb" data-st="${p < lo ? "crit" : p < lo * 2 ? "warn" : ""}"><u style="width:${clamp(p).toFixed(0)}%"></u></i>` : "<i></i>"}</div>`;
    const pc = v => v == null ? "—" : Math.round(v) + "%";
    const loc = (st.loc?.hier?.length ? st.loc.hier.slice(-2).join(" · ") : [st.loc?.place || st.loc?.body, st.loc?.system].filter(Boolean).join(" · ")) || "Location not shared";
    const qt = vs?.quantum_travel?.state ? enumL(vs.quantum_travel.state, /^QUANTUM_TRAVEL_STATE_/) : "";
    const t = TAGC[x.tag] || TAGC.ready, ago = Math.max(0, Math.round((now - (x.seen || now)) / 1000));
    const seat = /SEATED/.test(as.locomotion || "") ? enumL(as.crew_role, /^ACTOR_CREW_ROLE_/).toLowerCase() : /EVA/.test(as.locomotion || "") ? "EVA" : vs ? "aboard" : "on foot";
    return `<button class="dk-pc ${D.who === x.id ? "on" : ""}" data-dkwho="${x.you ? "" : esc2(x.id)}" style="--c:${t[1]}">
      <div class="dk-ph"><b>${esc2(x.name)}</b>${x.host ? "<em>HOST</em>" : ""}${x.you ? "<em class=y>YOU</em>" : ""}<span>${t[0]}</span></div>
      <div class="dk-pl">${esc2(shipLine(x) || (vs ? Names.ship(vs.name || vs.class_name) : "On foot"))}${seat && vs ? " · " + esc2(seat) : ""}</div>
      <div class="dk-pl dim">${esc2(loc)}${st.loc?.armistice ? " · armistice" : ""}</div>
      ${st.note ? `<div class="dk-pn">“${esc2(st.note)}”</div>` : ""}
      <div class="dk-prs">${row("Health", pc(hp), hp, 25)}${row("Oxygen", pc(o2), o2, 25)}
        ${av.thirst ? row("Hydration", pc(gp(av.thirst)), gp(av.thirst), 15) : ""}${av.hunger ? row("Nutrition", pc(gp(av.hunger)), gp(av.hunger), 15) : ""}
        ${hull != null ? row("Hull", pc(hull), hull, 25) : ""}${shd != null ? row("Shields", pc(shd), shd, 25) : ""}
        ${vs ? row("Speed", num(fi.speed) >= 10000 ? fmt(num(fi.speed) / 1000) + " km/s" : fmt(fi.speed) + " m/s", null) : ""}${fi.hydrogen_fuel != null ? row("Hydrogen", pc(p01(fi.hydrogen_fuel)), p01(fi.hydrogen_fuel), 10) : ""}
        ${fi.quantum_fuel != null ? row("Quantum fuel", pc(p01(fi.quantum_fuel)), p01(fi.quantum_fuel), 10) : ""}${qt && !/IDLE/i.test(qt) ? row("Quantum", qt.toLowerCase(), null) : ""}
        ${as.crime_stat ? row("CrimeStat", String(as.crime_stat), null) : ""}</div>
      <div class="dk-pf">${x.you ? "Your readouts" : f ? "Open their readouts ›" : "No readouts shared"}<span>${P.demo ? "DEMO" : x.you ? "" : ago > 3 ? ago + " s ago" : "now"}</span></div></button>`; });
  const key = cards.join(""); if (el._k === key) return; el._k = key; el.innerHTML = cards.join("");
}

window.Deck = {show, hide, refreshFleet, loopFx, demoFrame, seek: s => { D.t0 = Date.now() - s * 1000; D.histDemo = D.evDemo = false; }, get tab(){ return D.tab; }, set tab(v){ D.tabSet = true; if (v && v !== D.tab){ D.tab = v; D.page = ""; } }, get demo(){ return D.demo; }, get root(){ return D.root; }};
loopFx();
})();

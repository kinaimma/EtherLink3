/* What the deck shows, read from Ether Link's /api/deck/state: the game's telemetry frame (same shape as Interlink
   reads) and a few Game.log facts. Every rule here follows Interlink's deck.js so the two never disagree. */

export type Lvl = "" | "ok" | "warn" | "crit";
export type Link = "offline" | "off" | "nogame" | "stale" | "live" | "demo";
export type Scene = "flight" | "combat" | "quantum" | "landing" | "foot";
export const SCENES: Scene[] = ["flight", "combat", "quantum", "landing", "foot"];
export const SCENE_NAME: Record<Scene, string> = { flight: "FLIGHT", combat: "COMBAT", quantum: "QUANTUM", landing: "LANDING", foot: "ON FOOT" };

export interface QT { state: "off" | "ready" | "spool" | "cal" | "align" | "travel" | "cool"; spool: number; cal: number; dest: string; eta: number | null; dist: number | null; }
export interface Model {
  link: Link; now: number; switches: boolean; switchesOn: boolean;
  inVeh: boolean; ground: boolean; ship: string; maker: string; pilot: boolean; role: string; eva: boolean;
  mode: "NAV" | "SCM" | "STEALTH" | "";
  hull: number | null; shield: number | null; faces: number[] | null;
  gear: "up" | "down" | "deploying" | "retracting" | "none"; landed: boolean;
  lights: boolean; doors: boolean; locked: boolean; hasDoors: boolean; vtol: boolean; hasVtol: boolean;
  pw: { pp: boolean; wpn: boolean; thr: boolean; shd: boolean; ready: boolean };
  coupled: boolean; esp: boolean; gsafe: boolean; limiter: boolean;
  spd: number; spdU: "m/s" | "km/s"; alt: number | null; radar: number | null; hdg: number; vsi: number | null; g: number; gmax: number;
  boost: { res: number; on: boolean; crit: boolean }; h2: number | null; qf: number | null;
  qt: QT; ann: Record<string, Lvl>; alert: [Lvl | "info", string];
  cs: number; armistice: boolean; monitored: boolean | null; jur: string; loc: string[];
  contract: { title: string; giver: string; obj: string; done: number; total: number; endsAt: number | null } | null;
  vit: { hp: number | null; o2: number | null; hr: number | null; temp: number | null; thirst: number | null; hunger: number | null };
  dead: boolean; uec: number | null; handle: string;
  decoy: number | null; noise: number | null; wready: [number, number] | null;
  fps: number | null; ping: number | null; sfps: number | null;
  opm: string; seatName: string;
}

const g = (o: any, p: string): any => p.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
const num = (v: any): number => (typeof v === "number" && isFinite(v)) ? v : 0;
const p01 = (v: any): number => { const x = num(v); return x <= 1.0001 ? x : x / 100; };   // 0..1 (the game sends ratios, some builds percent)
const gp = (gv: any): number | null => gv ? (num(gv.max) > 0 ? num(gv.current) / num(gv.max) : num(gv.current) / 100) : null;
export const annLvl = (v: any): Lvl => /MAJOR/.test(v || "") ? "crit" : /MINOR/.test(v || "") ? "warn" : /NOMINAL/.test(v || "") ? "ok" : "";
const ANN = ["pwr", "wpn", "thr", "shld", "cool", "qdrv", "radr", "prox", "hit", "misl"];
const ANN_WORD: Record<string, string> = { hit: "UNDER FIRE", misl: "MISSILE", shld: "SHIELDS", cool: "COOLERS", qdrv: "QUANTUM DRIVE", pwr: "POWER", thr: "THRUSTERS", wpn: "WEAPONS", radr: "RADAR", prox: "PROXIMITY" };

/* ship names: "RSI Constellation Mk V Centaurus" → "CONSTELLATION MK V CENTAURUS" (the maker goes on its own line) */
const MAKERS = ["Aegis Dynamics", "Anvil Aerospace", "Aopoa", "Argo Astronautics", "Banu", "Consolidated Outland", "Crusader Industries", "Drake Interplanetary", "Esperia", "Gatac",
  "Greycat Industrial", "Kruger Intergalactic", "MISC", "Mirai", "Origin Jumpworks", "Roberts Space Industries", "RSI", "Tumbril", "Vanduul", "Anvil", "Aegis", "Drake", "Origin", "Crusader", "Argo", "Kruger", "Greycat", "Esperia", "C.O."];
export function splitShip(name: string, maker: string): [string, string] {
  let n = String(name || "").replace(/_/g, " ").trim(); let m = String(maker || "").trim();
  for (const k of MAKERS) if (n.toLowerCase().startsWith(k.toLowerCase() + " ")){ if (!m) m = k; n = n.slice(k.length + 1); break; }
  return [n.toUpperCase(), m.toUpperCase()];
}

export const EMPTY: Omit<Model, "link" | "now"> = {
  switches: false, switchesOn: false, inVeh: false, ground: false, ship: "", maker: "", pilot: false, role: "", eva: false, mode: "",
  hull: null, shield: null, faces: null, gear: "none", landed: false, lights: false, doors: false, locked: false, hasDoors: false, vtol: false, hasVtol: false,
  pw: { pp: false, wpn: false, thr: false, shd: false, ready: false }, coupled: false, esp: false, gsafe: false, limiter: false,
  spd: 0, spdU: "m/s", alt: null, radar: null, hdg: 0, vsi: null, g: 1, gmax: 9, boost: { res: 0, on: false, crit: false }, h2: null, qf: null,
  qt: { state: "off", spool: 0, cal: 0, dest: "", eta: null, dist: null }, ann: {}, alert: ["", ""],
  cs: -1, armistice: false, monitored: null, jur: "", loc: [], contract: null,
  vit: { hp: null, o2: null, hr: null, temp: null, thirst: null, hunger: null }, dead: false, uec: null, handle: "",
  decoy: null, noise: null, wready: null, fps: null, ping: null, sfps: null, opm: "", seatName: "",
};

export function readModel(st: any, link: Link, now = Date.now(), wall = now): Model {
  const m: Model = { ...structuredClone(EMPTY), link, now };
  if (!st) return m;
  m.switches = !!st.switches; m.switchesOn = !!st.switchesOn;
  const f = st.frame || null, lg = st.log || {};
  m.handle = lg.handle || "";
  if (!f) return m;
  const av = g(f, "actor.vitals") || {}, ae = g(f, "actor.environment") || {}, as = g(f, "actor.state") || {}, vs = g(f, "vehicle.state");
  // on foot
  m.vit = { hp: gp(av.health), o2: gp(av.oxygen), hr: av.heart_rate ? Math.round(num(av.heart_rate)) : null, temp: av.body_temperature ? num(av.body_temperature.current) : null,
    thirst: gp(av.thirst), hunger: gp(av.hunger) };
  m.eva = /EVA/.test(as.locomotion || ""); m.role = String(as.crew_role || "").replace("ACTOR_CREW_ROLE_", ""); m.seatName = as.seat_name || "";
  m.uec = as.uec_balance != null ? num(as.uec_balance) : null;
  m.cs = as.crime_stat == null ? -1 : num(as.crime_stat);
  m.opm = String(as.operator_mode || "").replace("ACTOR_OPERATOR_MODE_", "");
  // where: the game's own location first, else Game.log
  const al = as.location;
  const tl = (al?.hierarchy || []).map((h: any) => h.display_name || h.id).filter(Boolean);
  m.loc = tl.length ? tl : [lg.system, lg.body, lg.location].filter(Boolean);
  m.armistice = al ? !!al.armistice_zone : !!lg.armistice;
  m.jur = al?.jurisdiction?.display_name || lg.jurisdiction || "";
  m.monitored = lg.monitored ?? null;
  const tc = as.tracked_contract?.details;
  if (tc?.title) m.contract = { title: tc.title, giver: tc.giver_name || "", obj: tc.current_objective?.text || "", done: num(tc.objectives_completed), total: num(tc.objectives_total),
    endsAt: tc.ends_at_unix_ms ? num(tc.ends_at_unix_ms) : null };
  const dbg = f?.game?.debug;
  if (dbg){ m.fps = dbg.fps ? Math.round(dbg.fps) : null; m.ping = dbg.network?.ping_ms != null ? Math.round(num(dbg.network.ping_ms)) : null; m.sfps = dbg.server?.fps ? Math.round(dbg.server.fps) : null; }
  // death: the game's own event, until a respawn or the player is back on their feet (deck.js deathWatch)
  const evs: any[] = st.events || [];
  const dead = evs.filter((e) => /ACTOR_DEAD/.test(e.type || "")).pop(), rs = evs.filter((e) => /ACTOR_RESPAWN/.test(e.type || "")).pop();
  const hp = m.vit.hp;
  m.dead = !!dead && (!rs || rs.at < dead.at) && wall - dead.at < 10 * 60e3 && !(hp != null && hp > 0 && wall - dead.at > 2500) && !vs;
  if (vs){
    m.inVeh = true; m.ground = vs.type === "VEHICLE_TYPE_GROUND" || vs.type === "VEHICLE_TYPE_GRAVLEV";
    [m.ship, m.maker] = splitShip(vs.name || vs.class_name, vs.manufacturer);
    m.pilot = /PILOT|DRIVER/.test(m.role) || /pilot|driver/i.test(m.seatName);
    const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {}, se = g(vs, "flight.settings") || {};
    const mm = String(vs.master_mode?.mode || "");
    m.mode = /NAV/.test(mm) ? "NAV" : /STEALTH/.test(mm) ? "STEALTH" : /SCM/.test(mm) ? "SCM" : "";
    m.hull = vs.health != null ? p01(vs.health) : null;
    m.shield = vs.shields ? p01(vs.shields.level) : null; m.faces = vs.shields?.faces ? vs.shields.faces.map(p01) : null;
    const gear = String(fs.gear || "");
    m.gear = /DEPLOYING/.test(gear) ? "deploying" : /RETRACTING/.test(gear) ? "retracting" : /DEPLOYED/.test(gear) ? "down" : /RETRACTED/.test(gear) ? "up" : "none";
    m.landed = !!fs.is_landed;
    m.lights = !!vs.lights_enabled;
    const d = vs.doors || {}; m.hasDoors = !!(d.open_state || d.lock_state); m.doors = /OPENED/.test(d.open_state || ""); m.locked = /LOCKED/.test(d.lock_state || "") && !/UNLOCKED/.test(d.lock_state || "");
    m.hasVtol = !!fs.vtol; m.vtol = /DEPLOYED|DEPLOYING/.test(fs.vtol || "");
    const pw = vs.power || {};
    m.pw = { pp: !!pw.powerplants, wpn: !!pw.weapons, thr: !!pw.engines, shd: !!(pw.shield_generators || pw.shield_emitters), ready: !!(pw.powerplants && pw.engines) };
    m.coupled = !!se.ifcs_coupled?.active; m.esp = !!se.ifcs_esp?.enabled; m.gsafe = !!se.ifcs_g_safe?.enabled;
    m.limiter = !!se.ifcs_speed_limiter?.enabled;
    m.spd = num(fi.speed); m.hdg = ((num(fi.heading) % 360) + 360) % 360;
    m.alt = fi.altitude != null && num(fi.altitude) < 1e7 ? num(fi.altitude) : null;
    m.radar = fi.radar_altitude != null && num(fi.radar_altitude) < 1e7 ? num(fi.radar_altitude) : null;
    m.vsi = fi.vertical_speed_indicator != null ? num(fi.vertical_speed_indicator) : null;
    m.g = num(fi.g_meter?.current) || 1; m.gmax = num(fi.g_meter?.max) || 9;
    const bo = fi.boost || {}; m.boost = { res: p01(bo.reserves), on: !!bo.engaged, crit: !!bo.critical };
    m.h2 = fi.hydrogen_fuel != null ? p01(fi.hydrogen_fuel) : null; m.qf = fi.quantum_fuel != null ? p01(fi.quantum_fuel) : null;
    for (const a of ANN) m.ann[a] = annLvl(vs.annunciators?.[a]);
    // quantum (5.0, recorded 12-19): NAV spools the drive (spool_ratio), calibration, aligning, travel, cooldown
    const qt = vs.quantum_travel, qs = String(qt?.state || "");
    const dest = qt?.destination?.display_name || lg.qtTarget || "";
    const Q: QT = { state: "off", spool: p01(qt?.spool_ratio), cal: p01(qt?.calibration_ratio), dest, eta: qt?.eta_seconds != null ? num(qt.eta_seconds) : null, dist: qt?.remaining_distance_m != null ? num(qt.remaining_distance_m) : null };
    if (/TRAVELING/.test(qs)) Q.state = "travel";
    else if (/ALIGNING/.test(qs)) Q.state = "align";
    else if (/COOLDOWN/.test(qs)) Q.state = "cool";
    else if (m.mode === "NAV") Q.state = Q.cal > 0 && Q.cal < 0.999 ? "cal" : Q.spool < 0.999 ? "spool" : "ready";
    m.qt = Q;
    if (Q.state === "travel"){    // 5.0 sends no speed in quantum: the average to arrival, from the game's distance and ETA
      const kms = Q.dist && Q.eta && Q.eta > 0.05 ? Q.dist / Q.eta / 1000 : 0; m.spd = kms; m.spdU = "km/s";
    }
    const cms: any[] = f.weapons?.countermeasures || [], cm = (t: string) => cms.find((c) => String(c.type).includes(t));
    m.decoy = cm("DECOY") ? num(cm("DECOY").amount) : null; m.noise = cm("NOISE") ? num(cm("NOISE").amount) : null;
    const wl: any[] = f.weapons?.weapons || []; m.wready = wl.length ? [wl.filter((w) => w.ready_to_fire).length, wl.length] : null;
  }
  m.alert = alertOf(m);
  return m;
}

/* the worst alert, in words (deck.js alertText) */
export function alertOf(m: Model): [Lvl | "info", string] {
  const crit: string[] = [], warn: string[] = [];
  const trav = m.qt.state === "travel";
  for (const a of ["hit", "misl", "shld", "cool", "qdrv", "pwr", "thr", "wpn", "radr", "prox"]){
    if (trav && a === "thr") continue;              // THR lights during every jump (recorded 12-19)
    const s = m.ann[a]; if (s === "crit") crit.push(ANN_WORD[a]); else if (s === "warn") warn.push(ANN_WORD[a]);
  }
  if (!m.inVeh && m.vit.o2 != null && m.vit.o2 < 0.25) crit.push("OXYGEN LOW");
  if (!m.inVeh && m.vit.hp != null && m.vit.hp < 0.3) crit.push("HEALTH LOW");
  if (crit.length) return ["crit", crit.slice(0, 2).join(" · ")];
  if (warn.length) return ["warn", warn.slice(0, 2).join(" · ")];
  if (trav) return ["info", "QUANTUM TRAVEL"];
  return ["ok", "ALL NOMINAL"];
}

/* the scene for this moment (Interlink's tabs, made finer). combatUntil keeps Combat up for a while after the last hit. */
export function autoScene(m: Model, memo: { combatUntil: number }): Scene {
  if (!m.inVeh) return "foot";
  const hot = m.ann.hit === "crit" || m.ann.hit === "warn" || m.ann.misl === "crit" || m.ann.misl === "warn" || m.opm === "COMBAT";
  if (hot) memo.combatUntil = m.now + 20000;
  if (m.qt.state !== "off" && m.qt.state !== "cool" || m.mode === "NAV") return "quantum";
  if (m.now < memo.combatUntil) return "combat";
  if (!m.pilot) return "combat";                  // a gunner's or crew seat: the ship's health and threats
  if (m.ground) return "flight";
  if (m.landed || m.gear === "deploying" || m.gear === "retracting" || (m.gear === "down" && m.spd < 150) || (m.radar != null && m.radar < 120 && m.spd < 80)) return "landing";
  return "flight";
}

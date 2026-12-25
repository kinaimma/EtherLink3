/* Key faces (144 × 144). Interlink's look: dark glass, cyan lines, corner brackets, amber for caution, red for danger.
   Each face is a function of the model and the time (for its animation). All art is ours. */

import { C, svg, keyDefs, keyBase, text, fitText, glowPath, arcPath, segBar, icon, lvlColor, n, clamp } from "./svg.js";
import type { Model, Lvl, Scene } from "../model.js";
import { SCENE_NAME } from "../model.js";
import type { SwKey, SwView } from "../control.js";

export interface KeyCtx {
  t: number;                                  // seconds, for animation
  now: number;                                // ms, the deck's clock
  sw: (k: SwKey) => SwView;
  hitAt: number; faceHitAt: number[];         // when the hull / each shield face last dropped (ms)
  csFrom: number; csAt: number;               // the CrimeStat before its last change, and when (ms)
  scene: Scene; manual: boolean;
  bootAt: number;                             // when the link came up (the scan sweep)
  pressAt: number;                            // this key's last press (ms)
}
export interface KeyFace { body: string; anim: boolean; }
type Face = (m: Model, x: KeyCtx) => KeyFace;

const still = (body: string): KeyFace => ({ body, anim: false });
const moving = (body: string): KeyFace => ({ body, anim: true });
const pct = (v: number | null): string => v == null ? "—" : String(Math.round(v * 100));
const fmt = (v: number): string => Math.round(v).toLocaleString("en-US");
const blink = (t: number, hz = 2): boolean => Math.floor(t * hz * 2) % 2 === 0;
/* slow glows step four times a second: smooth enough, and a key that only glows redraws a quarter as often */
const pulse = (t: number, p = 1.2): number => 0.5 + 0.5 * Math.sin(Math.floor(t * 4) / 4 / p * Math.PI * 2);
const lvlCol = (l: Lvl | "info" | ""): string => l === "crit" ? C.red : l === "warn" ? C.amb : l === "info" ? C.vio : l === "ok" ? C.grn : C.dim;

/* title strip along the top of a key */
const head = (s: string, col: string = C.c, op = 0.9) => fitText(72, 28, s, 112, { size: 17, weight: 600, fill: col, ls: 1.6, op });
/* a big value with its unit */
function big(v: string, unit: string, y = 88, col: string = C.wht, size = 46): string {
  const w = v.length * size * 0.5;
  return text(unit ? 72 - 7 : 72, y, v, { size: v.length > 5 ? size * 0.78 : size, weight: 700, fill: col }) + (unit ? text(72 + w / 2 - 2, y, unit, { size: 15, weight: 600, fill: C.dim, anchor: "start" }) : "");
}
/* the switch look: a lamp strip at the bottom, lit when on; pending pulses; armed blinks red */
function switchFace(name: string, ic: string, onWord: string, offWord: string, v: SwView, t: number, o: { onCol?: string; offCol?: string; litAt?: number } = {}): KeyFace {
  const onCol = o.onCol ?? C.c, offCol = o.offCol ?? C.dim;
  let col = v.on ? onCol : offCol, word = v.on ? onWord : offWord, anim = false, frame = v.on ? 0.5 : 0.18;
  if (!v.usable){ col = C.faint; word = "—"; }
  if (v.pending){ anim = true; col = C.c2; word = "SWITCHING"; frame = 0.3 + 0.6 * pulse(t, 0.6); }
  if (v.armed){ anim = true; col = blink(t, 2.5) ? C.red : "#7a1f2a"; word = "AGAIN: OFF"; frame = 0.9; }
  if (v.msg){ word = v.msg; col = C.amb; }
  let s = keyBase(v.armed ? C.red : col, { frame });
  s += head(name, v.armed ? C.red : C.c);
  s += icon(ic, 48, 40, 48, col, 3, v.usable ? 1 : 0.4);
  if (v.on && !v.pending && !v.armed && v.usable) s += glowPath("M30 120H114", onCol, 4);
  else s += `<path d="M30 120H114" stroke="${col}" stroke-opacity=".35" stroke-width="4" stroke-linecap="round"/>`;
  s += fitText(72, 108, word, 118, { size: word.length > 9 ? 16 : 20, weight: 700, fill: v.msg ? C.amb : v.armed ? C.red : v.on ? C.wht : C.dim, ls: 1 });
  return { body: s, anim };
}

/* -------------------------------------------------------------------- switches */
const swGear: Face = (m, x) => {
  const v = x.sw("gear"), moving_ = m.gear === "deploying" || m.gear === "retracting";
  if (moving_ && !v.msg){
    // the gear moving: an amber light chases round the key
    const p = (x.t * 1.6) % 1, L = 520, seg = 90;
    let s = keyBase(C.amb, { frame: 0.25 }) + head("GEAR", C.amb);
    s += `<rect x="6" y="6" width="132" height="132" rx="10" fill="none" stroke="${C.amb}" stroke-width="4" stroke-dasharray="${seg} ${L - seg}" stroke-dashoffset="${n(-p * L)}" stroke-linecap="round"/>`;
    s += icon("gear", 48, 40, 48, C.amb, 3);
    s += text(72, 112, m.gear === "deploying" ? "DEPLOYING" : "RETRACTING", { size: 18, weight: 700, fill: C.amb, ls: 1 });
    return moving(s);
  }
  return switchFace("GEAR", "gear", "DOWN", "UP", v, x.t, { onCol: C.amb, offCol: C.c });
};
const swLights: Face = (m, x) => {
  const v = x.sw("lights"), f = switchFace("LIGHTS", "light", "ON", "OFF", v, x.t, { onCol: "#ffe7a3" });
  if (v.on && !v.pending && !v.msg){
    // soft rays round the bulb
    let r = ""; for (let i = 0; i < 8; i++){ const a = i * 45 + Math.floor(x.t * 4) * 3, k = Math.PI / 180;
      r += `<path d="M${n(72 + 28 * Math.sin(a * k))} ${n(60 - 28 * Math.cos(a * k))}L${n(72 + 36 * Math.sin(a * k))} ${n(60 - 36 * Math.cos(a * k))}" stroke="#ffe7a3" stroke-opacity="${n(0.25 + 0.3 * pulse(x.t + i * 0.2, 1.6))}" stroke-width="2.5" stroke-linecap="round"/>`; }
    return moving(f.body + r);
  }
  return f;
};
function swPower(k: SwKey, name: string, ic: string): Face {
  return (m, x) => {
    const v = x.sw(k);
    if (k === "shd" && m.mode === "NAV" && !v.msg && !v.pending) return still(keyBase(C.dim) + head(name) + icon(ic, 48, 40, 48, C.dim, 3, 0.6) + text(72, 108, "OFF IN NAV", { size: 18, weight: 700, fill: C.dim, ls: 1 }));
    return switchFace(name, ic, "ONLINE", "OFFLINE", v, x.t, { onCol: k === "pp" ? C.grn : C.c, offCol: k === "pp" && m.inVeh ? C.red : C.dim });
  };
}
const swMode: Face = (m, x) => {
  const v = x.sw("mode");
  const nav = m.mode === "NAV", col = !m.mode ? C.dim : nav ? C.amb : C.c;
  let s = keyBase(col, { frame: v.pending ? 0.3 + 0.6 * pulse(x.t, 0.6) : 0.4 }) + head("MASTER MODE", C.c);
  s += text(72, 84, m.mode || "—", { size: 44, weight: 700, fill: v.pending ? C.c2 : col === C.dim ? C.dim : C.wht, ls: 3 });
  // the two halves: NAV | SCM
  const segs: [string, boolean][] = [["NAV", nav], ["SCM", m.mode === "SCM"]];
  segs.forEach(([l, on], i) => {
    const x0 = 22 + i * 52, c = on ? (l === "NAV" ? C.amb : C.c) : C.faint;
    s += `<rect x="${x0}" y="100" width="48" height="22" rx="3" fill="${c}" fill-opacity="${on ? 0.22 : 0.5}" stroke="${c}" stroke-width="${on ? 2 : 1}"/>`;
    s += text(x0 + 24, 117, l, { size: 15, weight: 700, fill: on ? C.wht : C.dim, ls: 1 });
  });
  if (v.msg) s += msgBand(v.msg);
  return { body: s, anim: v.pending };
};
function msgBand(msg: string): string {
  return `<rect x="8" y="94" width="128" height="34" rx="4" fill="${C.bg0}" fill-opacity=".92" stroke="${C.amb}" stroke-width="1.5"/>` + fitText(72, 117, msg, 118, { size: 17, weight: 700, fill: C.amb, ls: 0.6 });
}
const swSimple = (k: SwKey, name: string, ic: string, onW: string, offW: string, onCol?: string): Face => (m, x) => switchFace(name, ic, onW, offW, x.sw(k), x.t, { onCol });

/* -------------------------------------------------------------------- ship */
function hullRing(cx: number, cy: number, r: number, frac: number | null, col: string, w = 7): string {
  let s = `<path d="${arcPath(cx, cy, r, -135, 135)}" fill="none" stroke="${C.faint}" stroke-width="${w}" stroke-linecap="round"/>`;
  if (frac != null && frac > 0.005) s += glowPath(arcPath(cx, cy, r, -135, -135 + 270 * clamp(frac)), col, w);
  return s;
}
const shipKey: Face = (m, x) => {
  if (!m.inVeh) return still(keyBase(C.dim) + head("SHIP") + icon("ship", 48, 44, 48, C.dim, 2.5, 0.5) + text(72, 116, "ON FOOT", { size: 17, weight: 700, fill: C.dim, ls: 1 }));
  const hit = x.now - x.hitAt < 900;
  const hc = lvlColor(m.hull);
  let s = keyBase(hit ? C.red : C.c, { frame: hit ? 0.9 : 0.3 });
  s += fitText(72, 26, m.ship || "SHIP", 120, { size: 17, weight: 700, fill: C.c2, ls: 0.8 });
  s += fitText(72, 41, m.maker, 120, { size: 11, weight: 600, fill: C.dim, ls: 1.5 });
  s += hullRing(72, 86, 30, m.hull, hc);
  s += text(72, 94, pct(m.hull), { size: 26, weight: 700, fill: hit ? C.red : C.wht });
  s += text(72, 108, "HULL", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
  s += text(30, 132, "SHD", { size: 11, weight: 600, fill: C.dim, anchor: "start" });
  s += segBar(52, 124, 62, 8, m.shield ?? 0, lvlColor(m.shield), 8, 1.5);
  return { body: s, anim: hit };
};
const hullKey: Face = (m, x) => {
  const hit = x.now - x.hitAt < 900, hc = lvlColor(m.hull);
  let s = keyBase(hit ? C.red : C.c, { frame: hit ? 0.9 : 0.3 }) + head("HULL");
  s += hullRing(72, 84, 36, m.hull, hit ? C.red : hc, 8);
  s += text(72, 96, pct(m.hull), { size: 34, weight: 700, fill: C.wht });
  s += text(72, 132, "%", { size: 13, weight: 600, fill: C.dim });
  return { body: s, anim: hit };
};
/* shields: the ship from above, each face an arc that dims as it drops and flashes when it's hit */
const shieldKey: Face = (m, x) => {
  const nav = m.mode === "NAV";
  let s = keyBase(C.c, { frame: 0.3 }) + head("SHIELDS");
  const now = x.now;
  let anim = false;
  const faces = m.faces && m.faces.length >= 4 ? m.faces : m.shield != null ? [m.shield, m.shield, m.shield, m.shield] : null;
  // front, back, left, right (Interlink's order)
  const arcs: [number, number][] = [[-40, 40], [140, 220], [230, 310], [50, 130]];
  arcs.forEach(([a0, a1], i) => {
    const v = faces ? faces[i] : 0, hit = now - (x.faceHitAt[i] || 0) < 700; if (hit) anim = true;
    const col = hit ? C.wht : nav || !faces ? C.faint : lvlColor(v, 0.5, 0.25);
    s += `<path d="${arcPath(72, 80, 40, a0, a1)}" fill="none" stroke="${C.faint}" stroke-width="7" stroke-linecap="round"/>`;
    if (faces && v > 0.01) s += glowPath(arcPath(72, 80, 40, a0, a0 + (a1 - a0) * clamp(v)), col, 7, hit ? 1 : 0.9);
  });
  s += `<path d="M72 60l6 18 12 6v4l-12-2-2 10 5 3v2l-9-2-9 2v-2l5-3-2-10-12 2v-4l12-6z" fill="${C.c}" fill-opacity=".18" stroke="${C.c}" stroke-width="1.2"/>`;
  s += text(72, 138, nav ? "OFF IN NAV" : m.shield == null ? "NONE" : pct(m.shield) + "%", { size: 15, weight: 700, fill: nav ? C.dim : C.wht, ls: 1 });
  return { body: s, anim };
};

/* -------------------------------------------------------------------- quantum */
function streaks(t: number, n_: number, col: string, speed = 1, op = 0.6): string {
  let s = "";
  for (let i = 0; i < n_; i++){
    const seed = Math.sin(i * 91.7) * 43758.5453, r = seed - Math.floor(seed);
    const y = 10 + r * 124, len = 20 + (i % 5) * 9, v = (0.6 + r) * 220 * speed;
    const xx = 160 - ((t * v + r * 400) % 220);
    s += `<path d="M${n(xx)} ${n(y)}h${n(len)}" stroke="${col}" stroke-opacity="${n(op * (0.3 + r * 0.7))}" stroke-width="${n(1 + r * 1.5)}" stroke-linecap="round"/>`;
  }
  return s;
}
const qtKey: Face = (m, x) => {
  const q = m.qt, t = x.t;
  if (!m.inVeh) return still(keyBase(C.dim) + head("QUANTUM") + icon("qt", 48, 46, 48, C.dim, 2.5, 0.5) + text(72, 120, "—", { size: 18, fill: C.dim }));
  let s = "", anim = true;
  switch (q.state){
    case "spool": {
      s = keyBase(C.amb, { frame: 0.4 }) + head("QUANTUM", C.amb);
      s += `<path d="${arcPath(72, 80, 36, 0, 359.99)}" fill="none" stroke="${C.faint}" stroke-width="7" stroke-dasharray="3 4"/>`;
      s += glowPath(arcPath(72, 80, 36, 0, 360 * clamp(q.spool)), C.amb, 7);
      s += text(72, 88, Math.round(q.spool * 100) + "%", { size: 26, weight: 700, fill: C.wht });
      s += text(72, 136, "SPOOLING", { size: 14, weight: 700, fill: C.amb, ls: 1.5 });
      break; }
    case "cal": {
      // calibration: four brackets close in on the point, spinning faster as it locks
      s = keyBase(C.amb, { frame: 0.4 }) + head("QUANTUM", C.amb);
      const r = 44 - 20 * q.cal, a = t * (60 + 300 * q.cal);
      for (let i = 0; i < 4; i++) s += glowPath(arcPath(72, 80, r, a + i * 90 - 22, a + i * 90 + 22), q.cal > 0.95 ? C.wht : C.amb, 4);
      s += `<circle cx="72" cy="80" r="3" fill="${C.wht}"/>`;
      s += text(72, 136, "CALIBRATING " + Math.round(q.cal * 100) + "%", { size: 13, weight: 700, fill: C.amb, ls: 1 });
      break; }
    case "align": {
      s = keyBase(C.c, { frame: 0.6 }) + head("QUANTUM", C.c);
      const p = pulse(t, 0.5);
      s += glowPath("M72 120V44", C.c2, 3 + 3 * p) + `<circle cx="72" cy="44" r="${n(5 + 4 * p)}" fill="${C.wht}" fill-opacity=".9"/>`;
      s += text(72, 136, "ALIGN", { size: 15, weight: 700, fill: C.c2, ls: 2 });
      break; }
    case "travel": {
      s = keyBase(C.vio, { frame: 0.5, tint: "#160f33" });
      s += `<rect x="2" y="2" width="140" height="140" rx="10" fill="#2a1a66" opacity=".35"/>`;
      s += streaks(t, 18, C.c2, 1.4, 0.7);
      s += head("QUANTUM", C.c2);
      s += text(72, 90, q.eta != null ? eta(q.eta) : "—", { size: 34, weight: 700, fill: C.wht });
      s += `<rect x="8" y="116" width="128" height="20" rx="3" fill="#0b0720" fill-opacity=".85"/>`;
      s += fitText(72, 130, (q.dest || "IN TRANSIT").toUpperCase(), 120, { size: 14, weight: 700, fill: C.c2, ls: 0.8 });
      break; }
    case "cool": {
      s = keyBase(C.dim) + head("QUANTUM") + icon("qt", 48, 44, 48, C.c, 2.5, 0.5 + 0.5 * pulse(t, 1)) + text(72, 124, "COOLDOWN", { size: 16, weight: 700, fill: C.c, ls: 1 });
      break; }
    case "ready": {
      s = keyBase(C.grn, { frame: 0.5 }) + head("QUANTUM", C.grn);
      s += icon("qt", 46, 40, 52, C.grn, 2.6, 0.7 + 0.3 * pulse(t, 1.4));
      s += text(72, 112, "READY", { size: 20, weight: 700, fill: C.wht, ls: 2 });
      s += fitText(72, 131, (q.dest || "PICK A TARGET").toUpperCase(), 120, { size: 12, weight: 600, fill: C.grn, ls: 0.6 });
      break; }
    default:
      anim = false;
      s = keyBase(C.c, { frame: 0.2 }) + head("QUANTUM") + icon("qt", 48, 42, 48, C.dim, 2.5) + text(72, 114, m.mode === "SCM" ? "SCM" : "DRIVE OFF", { size: 18, weight: 700, fill: C.dim, ls: 1 });
      s += text(72, 132, "NAV TO SPOOL", { size: 11, weight: 600, fill: C.faint, ls: 1.2 });
  }
  return { body: s, anim };
};
const eta = (sec: number): string => { const v = Math.max(0, Math.round(sec)); const h = Math.floor(v / 3600), mm = Math.floor(v % 3600 / 60), ss = v % 60; return h ? `${h}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`; };
const qtDest: Face = (m) => {
  const q = m.qt;
  let s = keyBase(C.c, { frame: 0.3 }) + head("TARGET") + icon("pin", 56, 36, 32, q.dest ? C.c : C.dim, 2.5);
  const words = (q.dest || "NO TARGET").toUpperCase().split(/\s+/), lines: string[] = [];
  for (const w of words){ const last = lines[lines.length - 1]; if (last && (last + " " + w).length <= 13) lines[lines.length - 1] = last + " " + w; else lines.push(w); }
  lines.slice(0, 2).forEach((l, i) => { s += fitText(72, 92 + i * 19, l, 122, { size: 17, weight: 700, fill: q.dest ? C.wht : C.dim }); });
  if (q.dist != null) s += text(72, 134, dist(q.dist), { size: 14, weight: 600, fill: C.c, ls: 1 });
  return still(s);
};
const dist = (mtr: number): string => mtr >= 1e9 ? (mtr / 1e9).toFixed(2) + " Gm" : mtr >= 1e6 ? (mtr / 1e6).toFixed(1) + " Mm" : mtr >= 1e3 ? (mtr / 1e3).toFixed(0) + " km" : Math.round(mtr) + " m";
const etaKey: Face = (m, x) => {
  const q = m.qt, on = q.state === "travel";
  let s = keyBase(on ? C.vio : C.c, { frame: 0.3 }) + (on ? streaks(x.t, 8, C.c2, 0.8, 0.35) : "") + head("ARRIVAL");
  s += text(72, 92, on && q.eta != null ? eta(q.eta) : "—", { size: 38, weight: 700, fill: on ? C.wht : C.dim });
  s += text(72, 126, on ? "ETA" : "NOT IN TRAVEL", { size: 13, weight: 600, fill: C.dim, ls: 1.5 });
  return { body: s, anim: on };
};

/* -------------------------------------------------------------------- readouts */
interface RO { name: string; val: (m: Model) => string; unit: string; frac?: (m: Model) => number | null; col?: (m: Model) => string; sub?: (m: Model) => string; }
const RO_DEF: Record<string, RO> = {
  speed: { name: "SPEED", val: (m) => m.inVeh ? (m.spdU === "km/s" ? fmt(m.spd) : fmt(m.spd)) : "—", unit: "", sub: (m) => m.spdU.toUpperCase(), frac: (m) => m.spdU === "km/s" ? 1 : clamp(m.spd / 1300) },
  alt: { name: "ALTITUDE", val: (m) => m.radar != null && m.radar < 2000 ? fmt(m.radar) : m.alt != null ? short(m.alt) : "—", unit: "", sub: (m) => m.radar != null && m.radar < 2000 ? "RADAR · M" : "M" },
  vsi: { name: "VERT SPEED", val: (m) => m.vsi == null ? "—" : (m.vsi > 0 ? "+" : "") + m.vsi.toFixed(1), unit: "", sub: (m) => m.vsi == null ? "" : m.vsi > 0.5 ? "CLIMBING" : m.vsi < -0.5 ? "DESCENDING" : "LEVEL", col: (m) => m.vsi != null && m.vsi < -8 && m.radar != null && m.radar < 50 ? C.red : C.wht },
  hdg: { name: "HEADING", val: (m) => m.inVeh ? String(Math.round(m.hdg) % 360).padStart(3, "0") : "—", unit: "°", sub: (m) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(m.hdg / 45) % 8] },
  gload: { name: "G-LOAD", val: (m) => m.inVeh ? m.g.toFixed(1) : "—", unit: "G", frac: (m) => m.g / m.gmax, col: (m) => m.g / m.gmax > 0.8 ? C.red : m.g / m.gmax > 0.6 ? C.amb : C.wht },
  boost: { name: "BOOST", val: (m) => m.inVeh ? pct(m.boost.res) : "—", unit: "%", frac: (m) => m.boost.res, col: (m) => m.boost.crit ? C.red : m.boost.on ? C.amb : C.wht, sub: (m) => m.boost.on ? "BOOSTING" : "" },
  h2: { name: "H2 FUEL", val: (m) => pct(m.h2), unit: "%", frac: (m) => m.h2, col: (m) => lvlColor(m.h2, 0.25, 0.1) === C.c ? C.wht : lvlColor(m.h2, 0.25, 0.1) },
  qf: { name: "QT FUEL", val: (m) => pct(m.qf), unit: "%", frac: (m) => m.qf, col: (m) => lvlColor(m.qf, 0.25, 0.1) === C.c ? C.wht : lvlColor(m.qf, 0.25, 0.1) },
  hp: { name: "HEALTH", val: (m) => pct(m.vit.hp), unit: "%", frac: (m) => m.vit.hp, col: (m) => lvlColor(m.vit.hp, 0.6, 0.3) === C.c ? C.wht : lvlColor(m.vit.hp, 0.6, 0.3) },
  o2: { name: "OXYGEN", val: (m) => pct(m.vit.o2), unit: "%", frac: (m) => m.vit.o2, col: (m) => lvlColor(m.vit.o2, 0.5, 0.25) === C.c ? C.wht : lvlColor(m.vit.o2, 0.5, 0.25) },
  temp: { name: "BODY TEMP", val: (m) => m.vit.temp == null ? "—" : m.vit.temp.toFixed(1), unit: "°C", col: (m) => m.vit.temp != null && (m.vit.temp > 38.5 || m.vit.temp < 35.5) ? C.amb : C.wht },
  uec: { name: "aUEC", val: (m) => m.uec == null ? "—" : short(m.uec), unit: "" },
  cms: { name: "DECOY · NOISE", val: (m) => m.decoy == null && m.noise == null ? "—" : `${m.decoy ?? "—"}·${m.noise ?? "—"}`, unit: "" },
  fps: { name: "GAME FPS", val: (m) => m.fps == null ? "—" : String(m.fps), unit: "", sub: (m) => m.ping != null ? `PING ${m.ping} MS` : m.fps == null ? "DEBUG INFO OFF" : "" },
};
const short = (v: number): string => v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e4 ? (v / 1e3).toFixed(1) + "K" : fmt(v);
function readout(k: string): Face {
  const d = RO_DEF[k];
  return (m) => {
    const v = d.val(m), f = d.frac?.(m) ?? null, col = d.col?.(m) ?? C.wht;
    let s = keyBase(col === C.red ? C.red : col === C.amb ? C.amb : C.c, { frame: col === C.red ? 0.8 : 0.25 }) + head(d.name);
    s += text(72, d.frac ? 88 : 92, v, { size: v.length > 6 ? 30 : v.length > 4 ? 36 : 44, weight: 700, fill: v === "—" ? C.dim : col });
    if (d.unit) s += text(72, d.frac ? 108 : 116, d.unit, { size: 14, weight: 600, fill: C.dim, ls: 1 });
    const sub = d.sub?.(m); if (sub && !d.unit) s += text(72, d.frac ? 108 : 118, sub, { size: 13, weight: 600, fill: C.dim, ls: 1.2 });
    if (d.frac) s += segBar(24, 118, 96, 9, f ?? 0, col === C.wht ? C.c : col, 10, 2);
    return still(s);
  };
}
/* heading: a compass tape */
const hdgKey: Face = (m) => {
  let s = keyBase(C.c, { frame: 0.25 }) + head("HEADING");
  const h = m.hdg;
  s += `<rect x="14" y="98" width="116" height="30" rx="3" fill="${C.bg0}" stroke="${C.line}"/>`;
  for (let d = Math.floor((h - 60) / 10) * 10; d <= h + 60; d += 10){
    const xx = 72 + (d - h) * 0.95; if (xx < 16 || xx > 128) continue;
    const dd = ((d % 360) + 360) % 360, major = dd % 30 === 0;
    s += `<path d="M${n(xx)} 128v${major ? -10 : -5}" stroke="${C.c}" stroke-opacity="${major ? 0.9 : 0.5}" stroke-width="1.5"/>`;
    if (major) s += text(xx, 114, dd === 0 ? "N" : dd === 90 ? "E" : dd === 180 ? "S" : dd === 270 ? "W" : String(dd / 10), { size: 11, weight: 600, fill: C.c2 });
  }
  s += `<path d="M72 96l-5-7h10z" fill="${C.amb}"/>`;
  s += text(72, 80, m.inVeh ? String(Math.round(h) % 360).padStart(3, "0") : "—", { size: 40, weight: 700, fill: m.inVeh ? C.wht : C.dim });
  return still(s);
};
/* heart rate: an ECG line that runs at the real rate */
const hrKey: Face = (m, x) => {
  const hr = m.vit.hr, dead = m.dead;
  let s = keyBase(dead ? C.red : C.c, { frame: 0.3 }) + head("HEART RATE", dead ? C.red : C.c);
  const bps = (hr || 70) / 60, ph = (x.t * bps) % 1;
  let d = "M10 92";
  for (let xx = 10; xx <= 134; xx += 2){
    const k = ((xx - 10) / 62 + ph) % 1;           // two beats across the key
    const y = dead || !hr ? 92 : 92 - (k > .42 && k < .46 ? (k - .42) * 900 : k >= .46 && k < .5 ? 36 - (k - .46) * 1400 : k >= .5 && k < .53 ? -20 + (k - .5) * 660 : k > .62 && k < .72 ? Math.sin((k - .62) / .1 * Math.PI) * 6 : 0);
    d += `L${xx} ${n(y)}`;
  }
  s += glowPath(d, dead ? C.red : C.grn, 2.2);
  s += text(72, 132, dead ? "— FLATLINE —" : hr ? hr + " BPM" : "—", { size: 17, weight: 700, fill: dead ? C.red : C.wht, ls: 1 });
  return moving(s);
};

/* -------------------------------------------------------------------- lamps and alerts */
const LAMP: Record<string, string> = { hit: "HIT", misl: "MISSILE", prox: "PROXIMITY", shld: "SHIELDS", qdrv: "QT DRIVE", cool: "COOLERS", pwr: "POWER", thr: "THRUSTERS", wpn: "WEAPONS", radr: "RADAR" };
function lamp(a: string): Face {
  return (m, x) => {
    const l = m.ann[a] || "", on = l === "crit" || l === "warn", col = l === "crit" ? C.red : l === "warn" ? C.amb : C.dim;
    const lit = l === "crit" ? blink(x.t, 2.5) : on;
    let s = keyBase(on ? col : C.c, { frame: lit ? 0.95 : 0.18 });
    if (lit) s += `<rect x="10" y="10" width="124" height="124" rx="8" fill="${col}" fill-opacity="${l === "crit" ? 0.32 : 0.2}"/>`;
    s += `<rect x="18" y="42" width="108" height="56" rx="6" fill="${C.bg0}" fill-opacity=".6" stroke="${lit ? col : C.faint}" stroke-width="${lit ? 3 : 1.5}"/>`;
    s += fitText(72, 79, LAMP[a] || a.toUpperCase(), 100, { size: 24, weight: 700, fill: lit ? C.wht : l === "ok" ? C.dim : C.faint, ls: 1.5 });
    s += text(72, 124, !m.inVeh ? "—" : l === "crit" ? "WARNING" : l === "warn" ? "CAUTION" : l === "ok" ? "NOMINAL" : "OFF", { size: 13, weight: 600, fill: on ? col : C.dim, ls: 1.5 });
    return { body: s, anim: l === "crit" };
  };
}
const alertKey: Face = (m, x) => {
  const [l, txt] = m.alert, col = lvlCol(l);
  let s = keyBase(col, { frame: l === "crit" ? 0.95 : 0.4 });
  let anim = false;
  if (l === "crit"){
    // hazard stripes run across the key
    anim = true; const off = (x.t * 40) % 28;
    s += `<g opacity=".28"><clipPath id="cl"><rect x="6" y="6" width="132" height="132" rx="8"/></clipPath><g clip-path="url(#cl)">`;
    for (let i = -6; i < 12; i++) s += `<path d="M${n(i * 28 + off)} 150L${n(i * 28 + off + 60)} -6" stroke="${C.red}" stroke-width="10"/>`;
    s += `</g></g>`;
  } else if (l === "warn"){ anim = true; s += `<rect x="6" y="6" width="132" height="132" rx="8" fill="${C.amb}" fill-opacity="${n(0.08 + 0.12 * pulse(x.t, 1.1))}"/>`; }
  else if (l === "info"){ anim = true; s += streaks(x.t, 10, C.c2, 1, 0.4); }
  s += icon(l === "ok" ? "ready" : "warn", 56, 18, 32, col, 3);
  const words = txt.split(" · ");
  words.slice(0, 2).forEach((w, i) => { s += fitText(72, words.length > 1 ? 82 + i * 26 : 92, w, 124, { size: 21, weight: 700, fill: l === "ok" ? C.grn : C.wht, ls: 1 }); });
  s += text(72, 134, l === "crit" ? "WARNING" : l === "warn" ? "CAUTION" : l === "info" ? "STATUS" : "SYSTEMS", { size: 12, weight: 600, fill: col, ls: 2 });
  return { body: s, anim };
};

/* -------------------------------------------------------------------- CrimeStat: our own badge, a hexagon of five
   chevron bars that fill one per level; green when clean, yellow, orange, then red. A raise sweeps a siren light round. */
export const CS_COL = (l: number): string => l <= 0 ? C.grn : l === 1 ? "#f2d33a" : l === 2 ? "#ff8f2e" : C.red;
export function csBadge(cx: number, cy: number, r: number, level: number, t: number, changedAgo: number): string {
  const col = level < 0 ? C.dim : CS_COL(level);
  const hex = (rr: number) => Array.from({ length: 6 }, (_, i) => { const a = (i * 60 + 30) * Math.PI / 180; return `${n(cx + rr * Math.cos(a))} ${n(cy + rr * Math.sin(a))}`; }).join("L");
  let s = "";
  if (level > 0 && changedAgo < 4){   // siren sweep after a change
    const a = t * 540, k = Math.PI / 180;
    for (const [off, c] of [[0, C.red], [180, "#3a7bff"]] as [number, string][]){
      const p = (a + off) * k;
      s += `<path d="M${cx} ${cy}L${n(cx + r * 1.9 * Math.cos(p - 0.35))} ${n(cy + r * 1.9 * Math.sin(p - 0.35))}L${n(cx + r * 1.9 * Math.cos(p + 0.35))} ${n(cy + r * 1.9 * Math.sin(p + 0.35))}z" fill="${c}" fill-opacity="${n(0.35 * (1 - changedAgo / 4))}"/>`;
    }
  }
  s += `<path d="M${hex(r)}z" fill="${col}" fill-opacity=".12" stroke="${col}" stroke-width="3"/>`;
  s += `<path d="M${hex(r * 0.78)}z" fill="none" stroke="${col}" stroke-opacity=".4" stroke-width="1.2"/>`;
  // five chevrons under the number, lit up to the level
  for (let i = 0; i < 5; i++){
    const xx = cx - r * 0.56 + i * r * 0.28, y = cy + r * 0.42, on = level > i;
    s += `<path d="M${n(xx - r * 0.1)} ${n(y)}l${n(r * 0.1)} ${n(-r * 0.12)}l${n(r * 0.1)} ${n(r * 0.12)}" fill="none" stroke="${on ? col : C.faint}" stroke-width="${n(r * 0.07)}" stroke-linecap="round"/>`;
  }
  s += text(cx, cy + r * 0.2, level < 0 ? "?" : String(level), { size: r * 0.82, weight: 700, fill: level < 0 ? C.dim : C.wht });
  return s;
}
const csKey: Face = (m, x) => {
  const lvl = m.cs, ago = (x.now - x.csAt) / 1000, col = lvl < 0 ? C.dim : CS_COL(lvl);
  let s = keyBase(col, { frame: 0.35 }) + head("CRIMESTAT", col === C.dim ? C.c : col);
  s += csBadge(72, 76, 34, lvl, x.t, ago);
  s += text(72, 134, lvl < 0 ? "UNKNOWN" : lvl === 0 ? "CLEAN" : lvl >= 4 ? "HIGH THREAT" : "WANTED", { size: 15, weight: 700, fill: col, ls: 1.5 });
  return { body: s, anim: lvl > 0 && ago < 4 };
};

/* -------------------------------------------------------------------- where, contract, self */
const locKey: Face = (m) => {
  const L = m.loc, place = L[L.length - 1] || "UNKNOWN", above = L.length > 1 ? L[L.length - 2] : "";
  const zone = m.armistice ? ["ARMISTICE", C.grn] : m.monitored === false ? ["UNMONITORED", C.amb] : L.length ? ["OPEN", C.dim] : ["", C.dim];
  let s = keyBase(C.c, { frame: 0.25 }) + icon("pin", 58, 12, 28, C.c, 2.5);
  const words = place.toUpperCase().split(/\s+/), lines: string[] = [];
  for (const w of words){ const last = lines[lines.length - 1]; if (last && (last + " " + w).length <= 12) lines[lines.length - 1] = last + " " + w; else lines.push(w); }
  const ls = lines.slice(0, 2);
  ls.forEach((l, i) => { s += fitText(72, (ls.length > 1 ? 66 : 76) + i * 21, l, 124, { size: 20, weight: 700, fill: C.wht }); });
  if (above) s += fitText(72, 112, above.toUpperCase(), 120, { size: 12, weight: 600, fill: C.dim, ls: 1 });
  if (zone[0]) s += text(72, 133, zone[0], { size: 12, weight: 700, fill: zone[1], ls: 2 });
  return still(s);
};
const contractKey: Face = (m) => {
  const c = m.contract;
  let s = keyBase(C.c, { frame: 0.25 }) + head("CONTRACT") + icon("ctr", 60, 36, 24, c ? C.c : C.dim, 2.2);
  if (!c) return still(s + text(72, 96, "NONE", { size: 20, weight: 700, fill: C.dim, ls: 1 }) + text(72, 118, "TRACK ONE", { size: 12, weight: 600, fill: C.faint, ls: 1 }));
  const words = c.title.toUpperCase().split(/\s+/), lines: string[] = [];
  for (const w of words){ const last = lines[lines.length - 1]; if (last && (last + " " + w).length <= 15) lines[lines.length - 1] = last + " " + w; else lines.push(w); }
  lines.slice(0, 2).forEach((l, i) => { s += fitText(72, 82 + i * 17, l, 124, { size: 15, weight: 700, fill: C.wht }); });
  const left = c.endsAt ? Math.max(0, c.endsAt - Date.now()) / 1000 : null;
  s += text(72, 134, (c.total ? `${c.done}/${c.total}` : "") + (left != null ? `  ${eta(left)}` : ""), { size: 13, weight: 600, fill: C.c, ls: 1 });
  return still(s);
};
const statusKey: Face = (m, x) => {
  const live = m.link === "live", col = live ? C.grn : m.link === "demo" ? C.amb : m.link === "stale" ? C.amb : C.dim;
  let s = keyBase(col, { frame: 0.3 }) + head("ETHER LINK", C.c);
  s += mark(72, 72, 26, col, x.t);
  s += text(72, 126, live ? (m.fps != null ? m.fps + " FPS" : "LIVE") : m.link === "demo" ? "DEMO" : m.link === "stale" ? "STALE" : "NO GAME", { size: 16, weight: 700, fill: col, ls: 1.5 });
  return { body: s, anim: !live };
};
/* Ether Link's mark on the deck: two arcs linked by a dot, ours */
export function mark(cx: number, cy: number, r: number, col: string, t: number): string {
  const p = pulse(t, 2);
  return glowPath(arcPath(cx, cy, r, 200, 340), col, 4) + glowPath(arcPath(cx, cy, r, 20, 160), col, 4) +
    `<circle cx="${cx}" cy="${cy}" r="${n(4 + 2 * p)}" fill="${col}"/>` + `<path d="M${cx - r * 0.55} ${cy}H${cx + r * 0.55}" stroke="${col}" stroke-opacity=".5" stroke-width="2"/>`;
}
const sceneKey: Face = (m, x) => {
  let s = keyBase(C.c, { frame: 0.3 }) + head("SCENE");
  s += text(72, 84, SCENE_NAME[x.scene], { size: 24, weight: 700, fill: C.wht, ls: 1.5 });
  s += text(72, 112, x.manual ? "MANUAL" : "AUTO", { size: 14, weight: 700, fill: x.manual ? C.amb : C.grn, ls: 2 });
  s += text(72, 132, x.manual ? "HOLD: BACK TO AUTO" : "PRESS: NEXT", { size: 10, weight: 600, fill: C.dim, ls: 1 });
  return still(s);
};
const blankKey: Face = () => still(keyBase(C.c, { frame: 0.12, brackets: true }));

/* -------------------------------------------------------------------- hangar request and speed limiter (approved 12-21) */
const atcKey: Face = (m, x) => {
  const v = x.sw("atc"), done = v.litAgo < 4000 && !v.msg;
  if (!v.usable && !v.msg) return still(keyBase(C.dim) + head("HANGAR") + icon("hangar", 48, 40, 48, C.faint, 3, 0.6) + text(72, 112, "—", { size: 20, weight: 700, fill: C.dim }));
  const col = v.msg ? C.amb : done ? C.grn : v.pending ? C.c2 : C.c;
  let s = keyBase(col, { frame: v.pending ? 0.3 + 0.6 * pulse(x.t, 0.6) : done ? 0.6 : 0.3 }) + head("HANGAR", done ? C.grn : C.c);
  s += icon("hangar", 48, 40, 48, col, 3);
  if (done){ const p = clamp(v.litAgo / 900); s += `<rect x="${n(24 + 48 * (1 - p))}" y="72" width="${n(96 * p)}" height="3" fill="${C.grn}" fill-opacity=".7"/>`; }
  const word = v.msg || (v.pending ? "CALLING" : done ? "REQUESTED" : "REQUEST");
  s += fitText(72, 112, word, 118, { size: word.length > 9 ? 16 : 20, weight: 700, fill: v.msg ? C.amb : done ? C.grn : v.pending ? C.c2 : C.wht, ls: 1 });
  return { body: s, anim: v.pending || v.litAgo < 1000 };
};
function limKey(k: "slup" | "sldn"): Face {
  return (m, x) => {
    const v = x.sw(k), up = k === "slup", flash = v.litAgo < 350;
    const col = v.msg ? C.amb : !v.usable ? C.faint : flash ? C.c2 : C.c;
    let s = keyBase(col, { frame: flash ? 0.8 : 0.3 }) + head("SPD LIMIT");
    s += `<path d="${up ? "M72 40l28 30H44z" : "M72 76L44 46h56z"}" fill="${col}" fill-opacity="${flash ? 0.6 : 0.18}" stroke="${col}" stroke-width="3" stroke-linejoin="round"/>`;
    s += text(72, 102, up ? "UP" : "DOWN", { size: 18, weight: 700, fill: v.usable ? C.wht : C.dim, ls: 2 });
    const word = v.msg || (!v.usable ? "—" : m.limiter ? "LIMITER ON" : "LIMITER OFF");
    s += fitText(72, 128, word, 120, { size: 13, weight: 700, fill: v.msg ? C.amb : m.limiter ? C.grn : C.dim, ls: 1 });
    return { body: s, anim: flash };
  };
}

export const KEY_FACES: Record<string, Face> = {
  ship: shipKey, hull: hullKey, shields: shieldKey, mode: swMode, gear: swGear, lights: swLights,
  pp: swPower("pp", "POWER", "pwr"), wpn: swPower("wpn", "WEAPONS", "wpn"), thr: swPower("thr", "THRUSTERS", "thr"), shd: swPower("shd", "SHIELDS PWR", "shd"),
  doors: swSimple("doors", "DOORS", "door", "OPEN", "CLOSED", C.amb), locks: swSimple("locks", "LOCKS", "lock", "LOCKED", "UNLOCKED"),
  ready: swSimple("ready", "FLIGHT READY", "ready", "READY", "PRESS", C.grn), vtol: swSimple("vtol", "VTOL", "vtol", "ON", "OFF", C.amb),
  coupled: swSimple("coupled", "COUPLED", "thr", "ON", "DECOUPLED"), gsafe: swSimple("gsafe", "G-SAFE", "shd", "ON", "OFF"), esp: swSimple("esp", "ESP", "hdg", "ON", "OFF"),
  atc: atcKey, slup: limKey("slup"), sldn: limKey("sldn"),
  quantum: qtKey, qtdest: qtDest, eta: etaKey, hdg: hdgKey, hr: hrKey, alert: alertKey, cs: csKey, loc: locKey, contract: contractKey, status: statusKey, scene: sceneKey, blank: blankKey,
  ...Object.fromEntries(Object.keys(RO_DEF).filter((k) => k !== "hdg").map((k) => [k, readout(k)])),
  ...Object.fromEntries(Object.keys(LAMP).map((a) => ["lamp_" + a, lamp(a)])),
};
export const KEY_SWITCH: Partial<Record<string, SwKey>> = { mode: "mode", gear: "gear", lights: "lights", pp: "pp", wpn: "wpn", thr: "thr", shd: "shd", doors: "doors", locks: "locks", ready: "ready", vtol: "vtol", coupled: "coupled", gsafe: "gsafe", esp: "esp", atc: "atc" };

/* -------------------------------------------------------------------- whole-deck states and overlays */
export function offlineKey(m: Model, t: number, slot: number, center: boolean): string {
  const col = m.link === "off" ? C.amb : C.dim;
  let s = keyBase(col, { frame: 0.12 });
  if (!center) return s;
  s += mark(72, 58, 24, col, t);
  const [a, b] = m.link === "off" ? ["TURN ON", "IN ETHER LINK"] : m.link === "nogame" ? ["WAITING FOR", "STAR CITIZEN"] : ["START", "ETHER LINK"];
  s += text(72, 108, a, { size: 17, weight: 700, fill: C.c2, ls: 1 }) + text(72, 127, b, { size: 13, weight: 600, fill: col, ls: 1 });
  return s;
}
/* dead: a red wash, a crack across the glass and, on the center keys, VITALS LOST */
export function deadOverlay(t: number, slot: number, words: boolean): string {
  let s = `<rect x="2" y="2" width="140" height="140" rx="10" fill="#5a0010" opacity="${n(0.45 + 0.1 * pulse(t, 2.4))}"/>`;
  const r = (k: number) => { const v = Math.sin((slot + 1) * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
  let d = `M${n(10 + r(1) * 40)} 4`; let xx = 10 + r(1) * 40;
  for (let y = 20; y <= 144; y += 18){ xx += (r(y) - 0.5) * 30; d += `L${n(xx)} ${y}`; }
  s += `<path d="${d}" fill="none" stroke="#ffb3bb" stroke-opacity=".45" stroke-width="1.4"/>`;
  if (words) s += `<rect x="6" y="50" width="132" height="44" rx="4" fill="#1a0006"/>` + text(72, 80, "VITALS LOST", { size: 20, weight: 700, fill: C.red, ls: 1.5 });
  return s;
}
export function staleOverlay(): string {
  return `<rect x="2" y="2" width="140" height="140" rx="10" fill="${C.bg0}" opacity=".55"/><rect x="8" y="122" width="128" height="16" fill="${C.amb}" fill-opacity=".18"/>` + text(72, 135, "STALE", { size: 12, weight: 700, fill: C.amb, ls: 3 });
}
export function demoTag(): string { return `<rect x="96" y="2" width="44" height="13" rx="3" fill="${C.amb}" fill-opacity=".85"/>` + text(118, 12.5, "DEMO", { size: 10, weight: 700, fill: C.bg0, ls: 1.5 }); }
/* the scene change: a scan line sweeps down every key */
export function sweep(ago: number): string {
  if (ago < 0 || ago > 0.45) return "";
  const y = ago / 0.45 * 160 - 8;
  return `<rect x="2" y="${n(y - 26)}" width="140" height="26" fill="${C.c}" fill-opacity=".10"/><path d="M4 ${n(y)}H140" stroke="${C.c2}" stroke-width="2" stroke-opacity=".8"/>`;
}
export function pressFlash(ago: number): string {
  if (ago < 0 || ago > 0.25) return "";
  return `<rect x="4" y="4" width="136" height="136" rx="9" fill="${C.wht}" fill-opacity="${n(0.25 * (1 - ago / 0.25))}"/>`;
}

export function keySvg(kind: string, m: Model, x: KeyCtx, slot: number): { svg: string; anim: boolean } {
  const now = x.now;
  if (m.link === "offline" || m.link === "off" || m.link === "nogame"){
    return { svg: svg(144, 144, offlineKey(m, x.t, slot, slot === 0), keyDefs), anim: slot === 0 };
  }
  const face = (KEY_FACES[kind] || blankKey)(m, x);
  let body = face.body, anim = face.anim;
  if (m.dead){ body += deadOverlay(x.t, slot, kind === "alert" || kind === "hr" || kind === "hp"); anim = true; }
  if (m.link === "stale") body += staleOverlay();
  if (m.link === "demo" && slot === 0) body += demoTag();
  const sw = (now - x.bootAt) / 1000; if (sw < 0.5){ body += sweep(sw - slot * 0.03); anim = true; }
  const pa = (now - x.pressAt) / 1000; if (pa < 0.3){ body += pressFlash(pa); anim = true; }
  return { svg: svg(144, 144, body, keyDefs), anim };
}

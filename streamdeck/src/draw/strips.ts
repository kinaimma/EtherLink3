/* Touch-strip panels for the Stream Deck + dials (200 × 100 each). Turn a dial to change its tab, push for its action.
   Same look as the keys. */

import { C, svg, text, fitText, glowPath, arcPath, segBar, icon, lvlColor, n, clamp } from "./svg.js";
import type { Model, Scene } from "../model.js";
import { SCENES, SCENE_NAME } from "../model.js";
import type { SwKey, SwView } from "../control.js";
import { csBadge, CS_COL, mark } from "./keys.js";

export interface DialCtx { t: number; now: number; tab: number; sw: (k: SwKey) => SwView; hitAt: number; faceHitAt: number[]; csAt: number; pick: number; pressAt: number; }
export interface DialDef { name: string; tabs: string[]; push?: string; draw: (m: Model, x: DialCtx) => { body: string; anim: boolean }; }

const W = 200, H = 100;
/* slow glows step four times a second: smooth enough, and a key that only glows redraws a quarter as often */
const pulse = (t: number, p = 1.2): number => 0.5 + 0.5 * Math.sin(Math.floor(t * 4) / 4 / p * Math.PI * 2);
const fmt = (v: number): string => Math.round(v).toLocaleString("en-US");
const pct = (v: number | null): string => v == null ? "—" : String(Math.round(v * 100));
const eta = (sec: number): string => { const v = Math.max(0, Math.round(sec)); const h = Math.floor(v / 3600), mm = Math.floor(v % 3600 / 60), ss = v % 60; return h ? `${h}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${mm}:${String(ss).padStart(2, "0")}`; };
const dist = (mtr: number): string => mtr >= 1e9 ? (mtr / 1e9).toFixed(2) + " Gm" : mtr >= 1e6 ? (mtr / 1e6).toFixed(1) + " Mm" : mtr >= 1e3 ? (mtr / 1e3).toFixed(0) + " km" : Math.round(mtr) + " m";

function base(accent: string = C.c): string {
  return `<rect width="${W}" height="${H}" fill="${C.bg0}"/><rect x="1" y="1" width="198" height="98" rx="6" fill="url(#sg)"/>` +
    `<path d="M3 14V3H14M186 3H197V14M197 86V97H186M14 97H3V86" fill="none" stroke="${accent}" stroke-width="2" stroke-opacity=".7"/>`;
}
const defs = `<linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.bg2}"/><stop offset="1" stop-color="${C.bg0}"/></linearGradient>`;
/* where the tabs sit (right-aligned along the top): the tab under x, or -1 */
export function tabAt(names: string[], x: number): number {
  let r = 194;
  for (let i = names.length - 1; i >= 0; i--){ const w = names[i].length * 6.2 + 8, l = r - w; if (x >= l - 1 && x <= r + 1) return i; r = l - 2; }
  return -1;
}
/* the tab row: the current tab lit, the others dim */
function tabs(names: string[], cur: number, title: string): string {
  let s = "", x = 194;
  for (let i = names.length - 1; i >= 0; i--){
    const w = names[i].length * 6.2 + 8; x -= w;
    const on = i === cur;
    if (on) s += `<rect x="${n(x)}" y="6" width="${n(w)}" height="15" rx="2" fill="${C.c}" fill-opacity=".22" stroke="${C.c}" stroke-width="1"/>`;
    s += text(x + w / 2, 17.5, names[i], { size: 11, weight: 700, fill: on ? C.wht : C.dim, ls: 0.6 });
    x -= 2;
  }
  // the dial's name, where the tabs leave room for it
  if (x > 12 + title.length * 7.6) s += text(10, 17, title, { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
  return s;
}
const wrap = (body: string, anim = false) => ({ body, anim });

/* -------------------------------------------------------------------- flight instruments */
const INSTR: DialDef = {
  name: "FLIGHT", tabs: ["SPD", "ALT", "HDG", "V/S", "G", "BST"],
  draw(m, x) {
    let s = base() + tabs(this.tabs, x.tab, "FLIGHT");
    const tab = this.tabs[x.tab];
    if (!m.inVeh) return wrap(s + text(100, 66, "NOT IN A SHIP", { size: 18, weight: 700, fill: C.dim, ls: 1 }));
    if (tab === "SPD"){
      const f = m.spdU === "km/s" ? 1 : clamp(m.spd / 1300);
      s += `<path d="${arcPath(44, 70, 26, -120, 120)}" fill="none" stroke="${C.faint}" stroke-width="5" stroke-linecap="round"/>` + glowPath(arcPath(44, 70, 26, -120, -120 + 240 * f), m.boost.on ? C.amb : C.c, 5);
      s += text(132, 70, fmt(m.spd), { size: 36, weight: 700, fill: C.wht }) + text(132, 88, m.spdU.toUpperCase() + (m.boost.on ? " · BOOST" : m.qt.state === "travel" ? " · QUANTUM" : ""), { size: 11, weight: 600, fill: C.dim, ls: 1 });
    } else if (tab === "ALT"){
      const radar = m.radar != null && m.radar < 2000;
      s += text(100, 66, radar ? fmt(m.radar!) : m.alt != null ? fmt(m.alt) : "—", { size: 38, weight: 700, fill: C.wht });
      s += text(100, 88, radar ? "RADAR ALT · M" : "ALTITUDE · M", { size: 11, weight: 600, fill: C.dim, ls: 1.2 });
      if (radar){ const f = clamp(1 - m.radar! / 2000); s += `<rect x="186" y="28" width="6" height="62" fill="${C.faint}"/><rect x="186" y="${n(28 + 62 * (1 - f))}" width="6" height="${n(62 * f)}" fill="${m.radar! < 30 ? C.amb : C.c}"/>`; }
    } else if (tab === "HDG"){
      const h = m.hdg;
      s += `<rect x="8" y="58" width="184" height="34" rx="3" fill="${C.bg0}" stroke="${C.line}"/>`;
      for (let d = Math.floor((h - 100) / 10) * 10; d <= h + 100; d += 5){
        const xx = 100 + (d - h) * 0.9; if (xx < 10 || xx > 190) continue;
        const dd = ((d % 360) + 360) % 360, major = dd % 30 === 0, mid = dd % 10 === 0;
        s += `<path d="M${n(xx)} 92v${major ? -12 : mid ? -7 : -4}" stroke="${C.c}" stroke-opacity="${major ? 0.9 : 0.45}" stroke-width="1.4"/>`;
        if (major) s += text(xx, 76, dd === 0 ? "N" : dd === 90 ? "E" : dd === 180 ? "S" : dd === 270 ? "W" : String(dd), { size: 11, weight: 700, fill: dd % 90 === 0 ? C.c2 : C.dim });
      }
      s += `<path d="M100 58l-6-6h12z" fill="${C.amb}"/>` + text(100, 47, String(Math.round(h) % 360).padStart(3, "0") + "°", { size: 22, weight: 700, fill: C.wht });
    } else if (tab === "V/S"){
      const v = m.vsi ?? 0, f = clamp(v / 50, -1, 1);
      s += `<rect x="20" y="58" width="160" height="10" rx="2" fill="${C.faint}"/><path d="M100 54v18" stroke="${C.dim}"/>`;
      s += `<rect x="${n(f >= 0 ? 100 : 100 + 80 * f)}" y="58" width="${n(Math.abs(80 * f))}" height="10" fill="${v < -10 && (m.radar ?? 999) < 50 ? C.red : C.c}"/>`;
      s += text(100, 50, m.vsi == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(1) + " m/s", { size: 26, weight: 700, fill: C.wht });
      s += text(100, 88, v > 0.5 ? "CLIMBING" : v < -0.5 ? "DESCENDING" : "LEVEL", { size: 11, weight: 600, fill: C.dim, ls: 1.5 });
    } else if (tab === "G"){
      const f = m.g / m.gmax, col = f > 0.8 ? C.red : f > 0.6 ? C.amb : C.c;
      s += text(60, 72, m.g.toFixed(1), { size: 40, weight: 700, fill: C.wht }) + text(60, 90, "G-LOAD", { size: 11, weight: 600, fill: C.dim, ls: 1.5 });
      s += segBar(112, 54, 80, 14, f, col, 9, 2) + text(152, 86, "MAX " + m.gmax.toFixed(0) + " G", { size: 11, weight: 600, fill: C.dim, ls: 1 });
    } else {
      const col = m.boost.crit ? C.red : m.boost.on ? C.amb : C.c;
      s += text(60, 72, pct(m.boost.res) + "%", { size: 36, weight: 700, fill: C.wht }) + text(60, 90, m.boost.on ? "BOOSTING" : "BOOST", { size: 11, weight: 600, fill: m.boost.on ? C.amb : C.dim, ls: 1.5 });
      s += segBar(112, 54, 80, 14, m.boost.res, col, 9, 2);
    }
    return wrap(s);
  },
};

/* -------------------------------------------------------------------- ship */
const SHIP: DialDef = {
  name: "SHIP", tabs: ["ALL", "DEF", "FUEL", "ARMS"],
  draw(m, x) {
    const hit = x.now - x.hitAt < 900;
    let s = base(hit ? C.red : C.c) + tabs(this.tabs, x.tab, "SHIP");
    if (!m.inVeh) return wrap(s + text(100, 66, "ON FOOT", { size: 18, weight: 700, fill: C.dim, ls: 1 }));
    const tab = this.tabs[x.tab];
    const row = (y: number, l: string, v: number | null, col: string) => text(12, y + 8, l, { size: 11, weight: 700, fill: C.dim, anchor: "start", ls: 1 }) + segBar(44, y, 112, 9, v ?? 0, col, 12, 1.5) + text(190, y + 9, pct(v), { size: 13, weight: 700, fill: C.wht, anchor: "end" });
    if (tab === "ALL"){
      s += fitText(100, 38, m.ship, 184, { size: 15, weight: 700, fill: C.c2, ls: 0.8 });
      s += row(46, "HULL", m.hull, hit ? C.red : lvlColor(m.hull)) + row(59, "SHD", m.mode === "NAV" ? 0 : m.shield, lvlColor(m.shield)) + row(72, "H2", m.h2, lvlColor(m.h2, 0.25, 0.1)) + row(85, "QT", m.qf, lvlColor(m.qf, 0.25, 0.1));
    } else if (tab === "DEF"){
      const faces = m.faces && m.faces.length >= 4 ? m.faces : [m.shield ?? 0, m.shield ?? 0, m.shield ?? 0, m.shield ?? 0];
      const arcs: [number, number][] = [[-40, 40], [140, 220], [230, 310], [50, 130]];
      arcs.forEach(([a0, a1], i) => {
        const hitf = x.now - (x.faceHitAt[i] || 0) < 700;
        s += `<path d="${arcPath(46, 62, 26, a0, a1)}" fill="none" stroke="${C.faint}" stroke-width="5" stroke-linecap="round"/>`;
        if (faces[i] > 0.01 && m.mode !== "NAV") s += glowPath(arcPath(46, 62, 26, a0, a0 + (a1 - a0) * clamp(faces[i])), hitf ? C.wht : lvlColor(faces[i]), 5);
      });
      s += `<path d="M46 50l4 11 7 4v2l-7-1-1 6 3 2v1l-6-1-6 1v-1l3-2-1-6-7 1v-2l7-4z" fill="${C.c}" fill-opacity=".25"/>`;
      s += text(128, 56, m.mode === "NAV" ? "OFF" : pct(m.shield) + "%", { size: 24, weight: 700, fill: C.wht }) + text(128, 70, "SHIELDS", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
      s += text(176, 56, pct(m.hull), { size: 24, weight: 700, fill: hit ? C.red : C.wht }) + text(176, 70, "HULL", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
      s += segBar(98, 80, 92, 7, m.hull ?? 0, hit ? C.red : lvlColor(m.hull), 10, 1.5);
    } else if (tab === "FUEL"){
      s += text(55, 66, pct(m.h2), { size: 34, weight: 700, fill: C.wht }) + text(55, 84, "HYDROGEN %", { size: 10, weight: 600, fill: C.dim, ls: 1.2 });
      s += text(145, 66, pct(m.qf), { size: 34, weight: 700, fill: C.wht }) + text(145, 84, "QUANTUM %", { size: 10, weight: 600, fill: C.dim, ls: 1.2 });
      s += segBar(14, 90, 82, 5, m.h2 ?? 0, lvlColor(m.h2, 0.25, 0.1), 10, 1.5) + segBar(104, 90, 82, 5, m.qf ?? 0, lvlColor(m.qf, 0.25, 0.1), 10, 1.5);
    } else {
      const wr = m.wready;
      s += text(42, 64, wr ? `${wr[0]}/${wr[1]}` : "—", { size: 26, weight: 700, fill: C.wht }) + text(42, 82, "GUNS READY", { size: 10, weight: 600, fill: C.dim, ls: 1 });
      s += text(112, 64, m.decoy == null ? "—" : String(m.decoy), { size: 26, weight: 700, fill: C.wht }) + text(112, 82, "DECOY", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
      s += text(166, 64, m.noise == null ? "—" : String(m.noise), { size: 26, weight: 700, fill: C.wht }) + text(166, 82, "NOISE", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
    }
    return wrap(s, hit);
  },
};

/* -------------------------------------------------------------------- navigation and quantum; push: NAV ⇄ SCM (push twice) */
const NAV: DialDef = {
  name: "NAV", tabs: ["WHERE", "QT", "JOB"], push: "mode",
  draw(m, x) {
    let s = base() + tabs(this.tabs, x.tab, "NAV");
    const tab = this.tabs[x.tab]; let anim = false;
    if (tab === "WHERE"){
      const L = m.loc, place = L[L.length - 1] || "LOCATION UNKNOWN";
      s += fitText(100, 52, place.toUpperCase(), 184, { size: 20, weight: 700, fill: C.wht });
      s += fitText(100, 70, L.slice(0, -1).join(" › ").toUpperCase(), 184, { size: 11, weight: 600, fill: C.dim, ls: 1 });
      const zone = m.armistice ? ["ARMISTICE", C.grn] : m.monitored === false ? ["UNMONITORED", C.amb] : L.length ? ["OPEN SPACE", C.dim] : ["", C.dim];
      if (zone[0]) s += text(100, 90, zone[0] + (m.jur ? " · " + m.jur.toUpperCase() : ""), { size: 11, weight: 700, fill: zone[1], ls: 1 });
    } else if (tab === "QT"){
      const q = m.qt;
      if (q.state === "travel"){
        anim = true;
        for (let i = 0; i < 14; i++){ const r = (Math.sin(i * 91.7) * 43758.5) % 1, rr = r < 0 ? -r : r, xx = 210 - ((x.t * (180 + rr * 220) + rr * 400) % 240);
          s += `<path d="M${n(xx)} ${n(26 + rr * 70)}h${n(16 + (i % 4) * 8)}" stroke="${C.c2}" stroke-opacity="${n(0.15 + rr * 0.35)}" stroke-width="1.4"/>`; }
        s += text(100, 58, q.eta != null ? eta(q.eta) : "—", { size: 30, weight: 700, fill: C.wht });
        s += fitText(100, 76, (q.dest || "IN TRANSIT").toUpperCase(), 184, { size: 12, weight: 700, fill: C.c2, ls: 0.8 });
        if (q.dist != null) s += text(100, 92, dist(q.dist) + " · " + fmt(m.spd) + " KM/S", { size: 11, weight: 600, fill: C.dim, ls: 1 });
        return wrap(s, true);
      } else {
        const word = q.state === "spool" ? "SPOOLING" : q.state === "cal" ? "CALIBRATING" : q.state === "align" ? "ALIGNING" : q.state === "cool" ? "COOLDOWN" : q.state === "ready" ? "READY" : m.mode === "SCM" ? "SCM · DRIVE OFF" : "DRIVE OFF";
        const p = q.state === "spool" ? q.spool : q.state === "cal" ? q.cal : q.state === "ready" || q.state === "align" ? 1 : 0;
        const col = q.state === "ready" ? C.grn : q.state === "spool" || q.state === "cal" ? C.amb : q.state === "align" ? C.c2 : C.dim;
        anim = q.state !== "off";
        s += `<path d="${arcPath(36, 62, 22, 0, 359.99)}" fill="none" stroke="${C.faint}" stroke-width="5" stroke-dasharray="3 3"/>`;
        if (p > 0) s += glowPath(arcPath(36, 62, 22, 0, 360 * p), col, 5, 0.7 + 0.3 * pulse(x.t, 0.8));
        s += text(36, 67, q.state === "off" ? "—" : Math.round(p * 100) + "", { size: 14, weight: 700, fill: C.wht });
        s += fitText(124, 58, word, 130, { size: 20, weight: 700, fill: col === C.dim ? C.dim : C.wht, ls: 1 });
        s += fitText(124, 76, (q.dest || (m.mode === "NAV" ? "PICK A TARGET" : "")).toUpperCase(), 130, { size: 11, weight: 600, fill: C.c, ls: 0.6 });
      }
      const v = x.sw("mode");
      s += text(124, 93, v.msg || (v.armed ? "PUSH AGAIN: " + (m.mode === "NAV" ? "SCM" : "NAV") : v.pending ? "SWITCHING…" : "PUSH: " + (m.mode === "NAV" ? "SCM" : "NAV")), { size: 10, weight: 700, fill: v.armed ? C.red : v.msg ? C.amb : C.dim, ls: 1 });
      if (v.armed || v.pending) anim = true;
    } else {
      const c = m.contract;
      if (!c) s += text(100, 60, "NO TRACKED CONTRACT", { size: 15, weight: 700, fill: C.dim, ls: 1 });
      else {
        s += fitText(100, 46, c.title.toUpperCase(), 184, { size: 15, weight: 700, fill: C.wht });
        s += fitText(100, 64, c.obj, 184, { size: 12, weight: 600, fill: C.c2 });
        const left = c.endsAt ? Math.max(0, c.endsAt - Date.now()) / 1000 : null;
        s += text(100, 86, (c.total ? `${c.done} / ${c.total} DONE` : "") + (left != null ? `  ·  ${eta(left)} LEFT` : ""), { size: 11, weight: 700, fill: C.dim, ls: 1 });
      }
    }
    return wrap(s, anim);
  },
};

/* -------------------------------------------------------------------- power: turn to pick a group, push to switch (twice to turn off) */
export const POWER_ITEMS: [SwKey, string, string][] = [["pp", "PLANT", "pwr"], ["wpn", "WEAPONS", "wpn"], ["thr", "THRUST", "thr"], ["shd", "SHIELDS", "shd"]];
const POWER: DialDef = {
  name: "POWER", tabs: POWER_ITEMS.map((p) => p[1]), push: "power",
  draw(m, x) {
    let s = base() + text(10, 17, "POWER", { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
    let anim = false;
    POWER_ITEMS.forEach(([k, l, ic], i) => {
      const v = x.sw(k), sel = i === x.tab, x0 = 6 + i * 47.5;
      const on = v.on && m.inVeh, lockedNav = k === "shd" && m.mode === "NAV";
      const col = v.armed ? C.red : v.pending ? C.c2 : !m.inVeh ? C.faint : lockedNav ? C.dim : on ? (k === "pp" ? C.grn : C.c) : C.red;
      if (v.armed || v.pending) anim = true;
      s += `<rect x="${n(x0)}" y="26" width="44" height="66" rx="4" fill="${sel ? C.c : C.bg0}" fill-opacity="${sel ? 0.14 : 0.6}" stroke="${sel ? C.c : C.line}" stroke-width="${sel ? 2 : 1}"/>`;
      s += icon(ic, x0 + 10, 32, 24, col, 2.4, v.armed && Math.floor(x.t * 5) % 2 ? 0.3 : 1);
      s += text(x0 + 22, 70, l, { size: 9.5, weight: 700, fill: sel ? C.wht : C.dim, ls: 0.4 });
      s += text(x0 + 22, 85, v.armed ? "AGAIN" : v.pending ? "…" : v.msg && sel ? "!" : !m.inVeh ? "—" : lockedNav ? "NAV" : on ? "ON" : "OFF", { size: 11, weight: 700, fill: col, ls: 1 });
    });
    const v = x.sw(POWER_ITEMS[x.tab][0]);
    if (v.msg) s += `<rect x="40" y="2" width="156" height="20" rx="3" fill="${C.bg0}" stroke="${C.amb}"/>` + fitText(118, 16, v.msg, 150, { size: 12, weight: 700, fill: C.amb, ls: 0.8 });
    return wrap(s, anim);
  },
};

/* -------------------------------------------------------------------- pilot: CrimeStat, handle, money, zone */
const PILOT: DialDef = {
  name: "PILOT", tabs: ["PILOT"],
  draw(m, x) {
    let s = base() + text(10, 17, "PILOT", { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
    const ago = (x.now - x.csAt) / 1000;
    s += csBadge(40, 60, 28, m.cs, x.t, ago);
    s += fitText(128, 44, (m.handle || "CITIZEN").toUpperCase(), 130, { size: 17, weight: 700, fill: C.wht, ls: 0.8 });
    s += text(128, 62, m.cs < 0 ? "CRIMESTAT —" : m.cs === 0 ? "CLEAN" : "CRIMESTAT " + m.cs, { size: 12, weight: 700, fill: m.cs < 0 ? C.dim : CS_COL(m.cs), ls: 1.5 });
    s += text(128, 80, m.uec == null ? "" : fmt(m.uec) + " aUEC", { size: 12, weight: 600, fill: C.c2, ls: 0.6 });
    s += text(128, 94, m.armistice ? "ARMISTICE" : m.monitored === false ? "UNMONITORED" : "", { size: 10, weight: 700, fill: m.armistice ? C.grn : C.amb, ls: 1.5 });
    return wrap(s, m.cs > 0 && ago < 4);
  },
};

/* -------------------------------------------------------------------- vitals with a live heartbeat */
const VITALS: DialDef = {
  name: "VITALS", tabs: ["VITALS"],
  draw(m, x) {
    let s = base(m.dead ? C.red : C.c) + text(10, 17, "VITALS", { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
    const hr = m.vit.hr, bps = (hr || 70) / 60, ph = (x.t * bps) % 1;
    let d = "M8 50";
    for (let xx = 8; xx <= 192; xx += 2){
      const k = ((xx - 8) / 92 + ph) % 1;
      const y = m.dead || !hr ? 50 : 50 - (k > .42 && k < .46 ? (k - .42) * 600 : k >= .46 && k < .5 ? 24 - (k - .46) * 950 : k >= .5 && k < .53 ? -14 + (k - .5) * 460 : k > .62 && k < .72 ? Math.sin((k - .62) / .1 * Math.PI) * 4 : 0);
      d += `L${xx} ${n(y)}`;
    }
    s += glowPath(d, m.dead ? C.red : C.grn, 1.8, 0.9);
    const cell = (cx: number, l: string, v: string, col: string = C.wht) => text(cx, 86, v, { size: 16, weight: 700, fill: col }) + text(cx, 96, l, { size: 8.5, weight: 600, fill: C.dim, ls: 1 });
    s += cell(26, "BPM", m.dead ? "0" : hr ? String(hr) : "—", m.dead ? C.red : C.wht) + cell(72, "HEALTH", pct(m.vit.hp), lvlColor(m.vit.hp, 0.6, 0.3) === C.c ? C.wht : lvlColor(m.vit.hp, 0.6, 0.3));
    s += cell(120, "OXYGEN", pct(m.vit.o2), lvlColor(m.vit.o2, 0.5, 0.25) === C.c ? C.wht : lvlColor(m.vit.o2, 0.5, 0.25)) + cell(166, "TEMP °C", m.vit.temp == null ? "—" : m.vit.temp.toFixed(1));
    return wrap(s, true);
  },
};

/* -------------------------------------------------------------------- game and link */
const GAME: DialDef = {
  name: "GAME", tabs: ["GAME"],
  draw(m, x) {
    let s = base() + text(10, 17, "ETHER LINK", { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
    const col = m.link === "live" ? C.grn : m.link === "demo" || m.link === "stale" ? C.amb : C.dim;
    s += mark(34, 60, 18, col, x.t);
    s += text(70, 52, m.link === "live" ? "LIVE" : m.link === "demo" ? "DEMO" : m.link.toUpperCase(), { size: 18, weight: 700, fill: col, anchor: "start", ls: 1.5 });
    s += text(70, 70, m.fps != null ? `${m.fps} FPS · SERVER ${m.sfps ?? "—"}` : "FPS: TURN ON DEBUG INFO", { size: 11, weight: 600, fill: C.c2, anchor: "start", ls: 0.6 });
    s += text(70, 86, m.ping != null ? `PING ${m.ping} MS` : "", { size: 11, weight: 600, fill: C.dim, anchor: "start", ls: 0.6 });
    return wrap(s, m.link !== "live");
  },
};

/* -------------------------------------------------------------------- speed limiter: turn to step it up or down (approved 12-21) */
const LIMITER: DialDef = {
  name: "LIMITER", tabs: ["LIMIT"],
  draw(m, x) {
    let s = base() + text(10, 17, "SPEED LIMITER", { size: 12, weight: 700, fill: C.c, anchor: "start", ls: 1.2 });
    if (!m.inVeh) return wrap(s + text(100, 66, "NOT IN A SHIP", { size: 18, weight: 700, fill: C.dim, ls: 1 }));
    const on = m.limiter, chip = on ? C.grn : C.dim;
    s += `<rect x="150" y="6" width="44" height="15" rx="2" fill="${chip}" fill-opacity=".18" stroke="${chip}"/>` + text(172, 17.5, on ? "ON" : "OFF", { size: 11, weight: 700, fill: on ? C.grn : C.dim, ls: 1 });
    const up = x.sw("slup"), dn = x.sw("sldn"), fu = up.litAgo < 350, fd = dn.litAgo < 350;
    s += `<path d="M28 64l-14-16h28z" fill="${fd ? C.c2 : C.c}" fill-opacity="${fd ? 0.7 : 0.15}" stroke="${C.c}" stroke-width="2" stroke-linejoin="round"/>`;
    s += `<path d="M172 46l14 16h-28z" fill="${fu ? C.c2 : C.c}" fill-opacity="${fu ? 0.7 : 0.15}" stroke="${C.c}" stroke-width="2" stroke-linejoin="round"/>`;
    s += text(100, 64, fmt(m.spd), { size: 32, weight: 700, fill: C.wht }) + text(100, 78, m.spdU.toUpperCase(), { size: 10, weight: 600, fill: C.dim, ls: 1 });
    const msg = up.msg || dn.msg;
    s += msg ? fitText(100, 94, msg, 180, { size: 11, weight: 700, fill: C.amb, ls: 0.8 }) : text(100, 94, "TURN TO STEP", { size: 10, weight: 600, fill: C.dim, ls: 1.5 });
    return wrap(s, fu || fd);
  },
};

export const DIALS: Record<string, DialDef> = { instr: INSTR, ship: SHIP, nav: NAV, power: POWER, pilot: PILOT, vitals: VITALS, game: GAME, limiter: LIMITER };

/* the scene picker, drawn across every dial while one is pressed and turned */
export function pickerStrip(i: number, pick: number, cur: string, t: number): string {
  const opts = ["auto", ...SCENES];
  let s = base(C.amb) + text(10, 17, i === 0 ? "SCENE" : "", { size: 12, weight: 700, fill: C.amb, anchor: "start", ls: 1.2 });
  // each dial shows the option at its own place in the list round the picked one: the picked one is on the first dial
  const k = (pick + i) % opts.length, o = opts[k], sel = i === 0;
  const name = o === "auto" ? "AUTO" : SCENE_NAME[o as Scene];
  s += `<rect x="12" y="32" width="176" height="44" rx="5" fill="${sel ? C.amb : C.bg0}" fill-opacity="${sel ? 0.2 : 0.5}" stroke="${sel ? C.amb : C.line}" stroke-width="${sel ? 2 : 1}"/>`;
  s += text(100, 62, name, { size: sel ? 24 : 18, weight: 700, fill: sel ? C.wht : C.dim, ls: 2 });
  s += text(100, 92, sel ? "RELEASE TO PICK" : o === cur ? "NOW" : "", { size: 10, weight: 700, fill: sel ? C.amb : C.dim, ls: 1.5, op: sel ? 0.6 + 0.4 * pulse(t, 0.8) : 1 });
  return s;
}

export function stripSvg(kind: string, m: Model, x: DialCtx, slot = 0): { svg: string; anim: boolean } {
  if (m.link === "offline" || m.link === "off" || m.link === "nogame"){
    const col = m.link === "off" ? C.amb : C.dim;
    if (slot > 0) return { svg: svg(W, H, base(col), defs), anim: false };
    let s = base(col) + mark(34, 52, 18, col, x.t);
    s += text(118, 50, m.link === "off" ? "TURN ON" : m.link === "nogame" ? "WAITING FOR" : "START", { size: 16, weight: 700, fill: C.c2, ls: 1 });
    s += text(118, 68, m.link === "off" ? "IN ETHER LINK" : m.link === "nogame" ? "STAR CITIZEN" : "ETHER LINK", { size: 12, weight: 600, fill: col, ls: 1 });
    return { svg: svg(W, H, s, defs), anim: true };
  }
  const d = DIALS[kind] || GAME;
  const r = d.draw(m, x);
  let body = r.body, anim = r.anim;
  if (m.dead){ body += `<rect x="1" y="1" width="198" height="98" rx="6" fill="#5a0010" opacity="${n(0.45 + 0.1 * pulse(x.t, 2.4))}"/>`; anim = true; }
  if (m.link === "stale") body += `<rect width="200" height="100" fill="${C.bg0}" opacity=".5"/>` + text(100, 96, "STALE", { size: 10, weight: 700, fill: C.amb, ls: 3 });
  const pa = (x.now - x.pressAt) / 1000; if (pa < 0.25){ body += `<rect x="1" y="1" width="198" height="98" rx="6" fill="${C.wht}" fill-opacity="${n(0.2 * (1 - pa / 0.25))}"/>`; anim = true; }
  return { svg: svg(W, H, body, defs), anim };
}
export const stripPicker = (i: number, pick: number, cur: string, t: number): string => svg(W, H, pickerStrip(i, pick, cur, t), defs);

/* -------------------------------------------------------------------- the Stream Deck Neo's infobar (232 × 50, display only).
   One line for the scene: the ship and its health in flight, shields and the worst warning in combat, the jump in quantum,
   height and gear when landing, vitals on foot. */
const NW = 232, NH = 50;
export interface NeoCtx extends DialCtx { scene: Scene; }
function nbase(accent: string = C.c): string {
  return `<rect width="${NW}" height="${NH}" fill="${C.bg0}"/><rect x="1" y="1" width="230" height="48" rx="5" fill="url(#sg)"/>` +
    `<path d="M3 11V3H11M221 3H229V11M229 39V47H221M11 47H3V39" fill="none" stroke="${accent}" stroke-width="1.6" stroke-opacity=".7"/>`;
}
const bar = (x: number, y: number, w: number, label: string, v: number | null, col: string) =>
  text(x, y + 6, label, { size: 8.5, weight: 700, fill: C.dim, anchor: "start", ls: 1 }) + segBar(x + 24, y, w - 24, 7, v ?? 0, col, 10, 1.2);
export function neoBody(m: Model, x: NeoCtx): { body: string; anim: boolean } {
  if (m.link === "offline" || m.link === "off" || m.link === "nogame"){
    const col = m.link === "off" ? C.amb : C.dim;
    return { body: nbase(col) + mark(24, 25, 11, col, x.t) + text(44, 22, m.link === "off" ? "TURN ON IN ETHER LINK" : m.link === "nogame" ? "WAITING FOR STAR CITIZEN" : "START ETHER LINK", { size: 12, weight: 700, fill: C.c2, anchor: "start", ls: 0.8 }) +
      text(44, 37, "ETHER LINK", { size: 9, weight: 600, fill: col, anchor: "start", ls: 2 }), anim: true };
  }
  const [al, aw] = m.alert;
  const acol = al === "crit" ? C.red : al === "warn" ? C.amb : "";
  let s = nbase(acol || C.c), anim = false;
  const sc = x.scene;
  if (sc === "foot" || !m.inVeh){
    s += fitText(10, 18, (m.handle || "CITIZEN").toUpperCase(), 120, { size: 12, weight: 700, fill: C.wht, anchor: "start", ls: 0.6 });
    const place = m.loc[m.loc.length - 1] || "";
    s += fitText(10, 31, place.toUpperCase(), 120, { size: 9, weight: 600, fill: C.dim, anchor: "start", ls: 0.6 });
    s += bar(10, 36, 110, "HP", m.vit.hp, lvlColor(m.vit.hp, 0.6, 0.3));
    s += bar(130, 10, 92, "O2", m.vit.o2, lvlColor(m.vit.o2, 0.5, 0.25));
    s += text(130, 32, m.vit.hr ? `${m.vit.hr} BPM` : "", { size: 10, weight: 700, fill: C.grn, anchor: "start", ls: 0.6 });
    const cs = m.cs;
    s += text(222, 32, cs < 0 ? "" : cs === 0 ? "CLEAN" : "CS " + cs, { size: 10, weight: 700, fill: cs < 0 ? C.dim : CS_COL(cs), anchor: "end", ls: 1 });
    s += text(222, 45, m.armistice ? "ARMISTICE" : m.monitored === false ? "UNMONITORED" : "", { size: 8.5, weight: 700, fill: m.armistice ? C.grn : C.amb, anchor: "end", ls: 1.2 });
  } else if (sc === "quantum" && (m.qt.state === "travel" || m.qt.state === "align" || m.qt.state === "cal" || m.qt.state === "spool")){
    const q = m.qt, st = q.state;
    s += fitText(10, 18, (q.dest || "QUANTUM").toUpperCase(), 150, { size: 12, weight: 700, fill: C.wht, anchor: "start", ls: 0.6 });
    s += text(222, 18, st === "travel" && q.eta != null ? eta(q.eta) : st === "align" ? "ALIGN" : st === "cal" ? "CALIBRATING" : "SPOOLING", { size: 12, weight: 700, fill: C.c2, anchor: "end", ls: 0.8 });
    const f = st === "spool" ? q.spool : st === "cal" ? q.cal : st === "align" ? 1 : 0;
    s += `<rect x="10" y="28" width="212" height="5" rx="2" fill="${C.faint}"/>`;
    if (st === "travel"){
      // streaks along the bar
      const p = (x.t * 1.4) % 1; anim = true;
      for (let i = 0; i < 4; i++){ const xx = 10 + ((p + i / 4) % 1) * 200; s += `<rect x="${n(xx)}" y="28" width="12" height="5" rx="2" fill="${C.c2}" fill-opacity=".8"/>`; }
    } else s += `<rect x="10" y="28" width="${n(212 * clamp(f))}" height="5" rx="2" fill="${C.c}"/>`;
    s += text(10, 45, q.dist != null ? dist(q.dist) : "", { size: 9, weight: 600, fill: C.dim, anchor: "start", ls: 0.6 });
    s += text(222, 45, m.spd ? fmt(m.spd) + " " + m.spdU.toUpperCase() : "", { size: 9, weight: 600, fill: C.dim, anchor: "end", ls: 0.6 });
  } else if (sc === "landing"){
    const radar = m.radar != null && m.radar < 2000;
    s += text(10, 30, radar ? fmt(m.radar!) : m.alt != null ? fmt(m.alt) : "—", { size: 22, weight: 700, fill: C.wht, anchor: "start" });
    s += text(10, 44, radar ? "RADAR ALT · M" : "ALTITUDE · M", { size: 8.5, weight: 600, fill: C.dim, anchor: "start", ls: 1 });
    const v = m.vsi ?? 0, fast = v < -10 && (m.radar ?? 999) < 50;
    s += text(120, 30, m.vsi == null ? "—" : (v > 0 ? "+" : "") + v.toFixed(1), { size: 16, weight: 700, fill: fast ? C.red : C.wht });
    s += text(120, 44, "V/S · M/S", { size: 8.5, weight: 600, fill: C.dim, ls: 1 });
    const gw = m.gear === "down" ? "GEAR DOWN" : m.gear === "up" ? "GEAR UP" : m.gear === "deploying" ? "DEPLOYING" : m.gear === "retracting" ? "RETRACTING" : "NO GEAR";
    const gc = m.gear === "down" ? C.grn : m.gear === "up" ? C.amb : m.gear === "none" ? C.dim : C.amb;
    if (m.gear === "deploying" || m.gear === "retracting") anim = true;
    s += text(222, 30, gw, { size: 11, weight: 700, fill: gc, anchor: "end", ls: 1, op: anim ? 0.5 + 0.5 * pulse(x.t, 0.5) : 1 });
    s += text(222, 44, m.landed ? "LANDED" : "", { size: 8.5, weight: 700, fill: C.dim, anchor: "end", ls: 1.2 });
  } else {
    const hit = x.now - x.hitAt < 900; if (hit) anim = true;
    s += fitText(10, 18, m.ship || "SHIP", 140, { size: 12, weight: 700, fill: C.c2, anchor: "start", ls: 0.6 });
    const mc = m.mode === "NAV" ? C.amb : C.c;
    if (m.mode){ s += `<rect x="186" y="6" width="36" height="15" rx="2" fill="${mc}" fill-opacity=".18" stroke="${mc}"/>` + text(204, 17.5, m.mode === "STEALTH" ? "STL" : m.mode, { size: 10, weight: 700, fill: C.wht, ls: 1 }); }
    if (sc === "combat" || acol){
      s += bar(10, 26, 104, "HULL", m.hull, hit ? C.red : lvlColor(m.hull));
      s += bar(10, 38, 104, "SHD", m.mode === "NAV" ? 0 : m.shield, lvlColor(m.shield));
      s += fitText(222, 41, aw || "ALL CLEAR", 100, { size: 11, weight: 700, fill: acol || C.grn, anchor: "end", ls: 0.8, op: al === "crit" ? 0.55 + 0.45 * pulse(x.t, 0.5) : 1 });
      if (al === "crit") anim = true;
    } else {
      s += bar(10, 26, 104, "HULL", m.hull, lvlColor(m.hull));
      s += bar(10, 38, 104, "SHD", m.mode === "NAV" ? 0 : m.shield, lvlColor(m.shield));
      s += text(222, 37, fmt(m.spd), { size: 18, weight: 700, fill: C.wht, anchor: "end" });
      s += text(222, 46, m.spdU.toUpperCase(), { size: 7.5, weight: 600, fill: C.dim, anchor: "end", ls: 1 });
      s += text(150, 37, m.limiter ? "LIMIT" : "", { size: 8.5, weight: 700, fill: C.grn, ls: 1 });
    }
  }
  return { body: s, anim };
}
export function neoSvg(m: Model, x: NeoCtx): { svg: string; anim: boolean } {
  const r = neoBody(m, x);
  let body = r.body, anim = r.anim;
  if (m.dead){ body += `<rect x="1" y="1" width="230" height="48" rx="5" fill="#5a0010" opacity="${n(0.5 + 0.1 * pulse(x.t, 2.4))}"/>` + text(116, 31, "VITALS LOST", { size: 15, weight: 700, fill: C.red, ls: 2 }); anim = true; }
  if (m.link === "stale") body += `<rect width="${NW}" height="${NH}" fill="${C.bg0}" opacity=".5"/>` + text(116, 45, "STALE", { size: 8.5, weight: 700, fill: C.amb, ls: 3 });
  return { svg: svg(NW, NH, body, defs), anim };
}

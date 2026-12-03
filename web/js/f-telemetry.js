"use strict";
/* Telemetry feature: live ship and character status from Star Citizen's local
   telemetry API (gRPC, read in the Go backend), laid out as a second-screen deck:
   Character · Flight · Systems · Assists · Combat · Session · Party.
   Every section can be popped out into its own window ("deck:<section>"), so
   several can be stacked across monitors; a popped window drops the app chrome.
   Session and the journal also use Game.log (location, zones, quantum target,
   contracts, server) through /api/gamelog.
   Hydration and nutrition drain rates are measured from the stream itself
   (the API sends the gauges, not the effects): a drain well above this
   session's normal rate is flagged as hyper-hydrating / hyper-metabolic.
   Party: neither the 4.10.3 nor the 5.0 PTU schema (sc-telemetry-api) carries
   party or group data yet. The section, its member cards and partyMembers()
   are ready for it. */
(() => {
const SECS = [["character", "◉", "Character"], ["flight", "✈", "Flight"], ["systems", "⚡", "Systems"], ["assists", "◎", "Assists"], ["combat", "⌖", "Combat"], ["session", "≡", "Session"], ["party", "⧉", "Party"]];
const UI = {view: "deck", sec: "character", rawQ: ""};
const T = {state: null, timer: null, actions: null, actionsErr: "", gl: null, glAt: 0, build: null, buildAsked: false, preview: false};
const H = {thirst: [], hunger: [], hr: [], rates: {thirst: [], hunger: []}, rateAt: {thirst: 0, hunger: 0}, maxSpeed: 0, lastFrame: null};
let cfg;

function init(){
  cfg = App.sec("telemetry");
  cfg.addr = cfg.addr || "127.0.0.1:2942";
  cfg.cleared = cfg.cleared || 0;
  if (cfg.autoConnect && App.desktop) App.api("/api/telemetry/config", {json: {enabled: true, addr: cfg.addr}}).then(s => T.state = s).catch(() => {});
  setInterval(() => { if (App.cur?.id !== "telemetry") poll(true); }, 5000);
}
async function poll(bg){
  if (!App.desktop) return;
  if (T.busy) return;                      // never stack requests if one is slow
  T.busy = true;
  try { T.state = await App.api("/api/telemetry/state"); } catch(e){ return; } finally { T.busy = false; }
  track(T.state?.frame);
  if (!bg && Date.now() - T.glAt > 2000){ T.glAt = Date.now(); App.api("/api/gamelog").then(r => { T.gl = r; T.glKey = r?.updated ?? JSON.stringify(r).length; }).catch(() => {}); }
  if (bg || document.hidden) return;       // minimised or covered: nothing to draw
  if (App.cur?.id === "telemetry" && (UI.view === "deck" || UI.view === "raw")){
    // redraw only when something new arrived (a new frame, a status change, new Game.log data, or a 1 s tick for the clocks)
    const s = T.state || {}, key = [s.frames, s.status, s.enabled, T.glKey, Math.floor(Date.now() / 1000)].join("|");
    if (key === T.lastKey) return;
    T.lastKey = key;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && App.main.contains(sel.anchorNode)) return;
    const ae = document.activeElement;
    if (ae && App.main.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName) && ae.dataset.fkey !== "rawq") return;
    const t0 = performance.now();
    App.render(true);
    const ms = performance.now() - t0;
    T.renderMs = T.renderMs == null ? ms : T.renderMs * 0.9 + ms * 0.1;
    T.renders = (T.renders || 0) + 1;
  }
}
const pollEvery = () => cfg.lowFx ? 1000 : 500;
function startPolling(){
  stopPolling(); poll(); T.timer = setInterval(poll, pollEvery());
  if (App.desktop) App.api("/api/gamelog", {json: {enabled: true, user: "telemetry"}}).catch(() => {});
  if (App.desktop && !T.buildAsked){ T.buildAsked = true; App.api("/api/game/build").then(r => { T.build = r; }).catch(() => {}); }
}
function stopPolling(){ clearInterval(T.timer); T.timer = null; document.body.classList.remove("tl-focus"); }
async function setEnabled(on){
  cfg.autoConnect = on; App.saveSettings();
  try { T.state = await App.api("/api/telemetry/config", {json: {enabled: on, addr: cfg.addr}}); } catch(e){ App.toast(e.message, true); }
  App.render();
}

/* ---------- value helpers ---------- */
const g = (o, path) => path.split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);
const num = v => (typeof v === "number" && isFinite(v)) ? v : 0;
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const pct01 = v => { v = num(v); return v <= 1.0001 ? v * 100 : v; };
const gaugePct = gv => gv && num(gv.max) > 0 ? num(gv.current) / num(gv.max) * 100 : num(gv?.current);
const enumLabel = (v, prefix) => v ? String(v).replace(prefix, "").replace(/_/g, " ").toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : "—";
const big = n => { n = num(n); const a = Math.abs(n); return a >= 1e9 ? (n/1e9).toFixed(2) + "B" : a >= 1e6 ? (n/1e6).toFixed(1) + "M" : fmtNum(n); };
const noReading = v => !isFinite(v) || Math.abs(v) > 1e30;
const tclock = ms => new Date(ms).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"});
const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
const zoom = () => +(App.popped ? cfg.zoomPop : cfg.zoom) || 1;
const tone = (p, warn = 40, bad = 20) => p <= bad ? "bad" : p <= warn ? "warn" : "";
function annTone(v){
  if (!v || /UNSPECIFIED|OFF/.test(v)) return {cls: "", txt: "Off"};
  if (/NOMINAL/.test(v)) return {cls: "ok", txt: "OK"};
  if (/MINOR/.test(v)) return {cls: "minor" + (/FLASH/.test(v) ? " flash" : ""), txt: "Minor"};
  if (/MAJOR/.test(v)) return {cls: "major" + (/FLASH/.test(v) ? " flash" : ""), txt: "Major"};
  return {cls: "", txt: "—"};
}

/* ---------- stream history: hydration / nutrition drain, pulse trace, speed scale ---------- */
function track(f){
  if (!f || f === H.lastFrame) return;
  H.lastFrame = f; const now = Date.now(), av = g(f, "actor.vitals") || {};
  for (const k of ["thirst", "hunger"]) if (av[k]){
    const arr = H[k]; arr.push([now, gaugePct(av[k])]);
    while (arr.length && now - arr[0][0] > 15 * 60e3) arr.shift();
    if (arr.length > 4000) arr.splice(0, arr.length - 4000);
    const r = drain(k);
    if (r != null && r > 0.001 && now - H.rateAt[k] > 60e3){ H.rateAt[k] = now; H.rates[k].push(r); if (H.rates[k].length > 120) H.rates[k].shift(); }
  }
  if (av.heart_rate){ H.hr.push(num(av.heart_rate)); if (H.hr.length > 90) H.hr.shift(); }
  const sp = num(g(f, "vehicle.state.flight.instruments.speed")); if (sp > H.maxSpeed) H.maxSpeed = sp;
}
/* % per minute lost over the last 2 minutes (least squares); null until 30 s of data */
function drain(k){
  const arr = H[k], now = Date.now(), pts = arr.filter(p => now - p[0] <= 120e3);
  if (pts.length < 6 || pts[pts.length - 1][0] - pts[0][0] < 30e3) return null;
  const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0, sxx = 0; for (const [x, y] of pts){ sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
  return sxx ? -(sxy / sxx) * 60e3 : null;
}
/* state of the drain against this session's normal rate (the lower quartile of the minute-by-minute rates) */
function metab(k){
  const r = drain(k), rs = H.rates[k].slice().sort((a, b) => a - b), base = rs.length >= 3 ? rs[Math.floor(rs.length / 4)] : null;
  const cur = H[k].length ? H[k][H[k].length - 1][1] : null;
  if (r == null) return {r, base, label: "Measuring…", cls: "", hyper: false};
  if (r < -0.02) return {r, base, label: "Refilling", cls: "good", hyper: false};
  if (r <= 0.002) return {r, base, label: "Stable", cls: "", hyper: false};
  const hyper = base != null && r > base * 1.8 && r - base > 0.05;
  return {r, base, hyper, cls: hyper ? "warn" : "", label: hyper ? (k === "thirst" ? "Hyper-hydrating" : "Hyper-metabolic") : "Normal",
    eta: cur != null && r > 0 ? cur / r : null};
}
const rateTxt = m => m.r == null ? "—" : `${m.r < 0 ? "+" : "−"}${Math.abs(m.r).toFixed(2)} %/min`;
const etaTxt = min => min == null ? "" : min > 600 ? "> 10 h to empty" : `${min >= 60 ? Math.floor(min / 60) + " h " : ""}${Math.round(min % 60)} min to empty`;

/* ---------- drawing ---------- */
/* 270° arc gauge */
function ring(p, cls, inner, opts = {}){
  const r = 42, c = 2 * Math.PI * r, arc = c * 0.75, v = clamp(num(p));
  const ticks = opts.marker != null ? `<circle class="tl-mark" r="5" cx="${50 + r * Math.cos((135 + 270 * clamp(opts.marker) / 100) * Math.PI / 180)}" cy="${50 + r * Math.sin((135 + 270 * clamp(opts.marker) / 100) * Math.PI / 180)}"/>` : "";
  return `<div class="tl-ring ${cls || ""}"><svg viewBox="0 0 100 100"><circle class="trk" r="${r}" cx="50" cy="50" stroke-dasharray="${arc} ${c}" transform="rotate(135 50 50)"/>
    ${opts.marker == null ? `<circle class="val" r="${r}" cx="50" cy="50" stroke-dasharray="${arc * v / 100} ${c}" transform="rotate(135 50 50)"/>` : `<circle class="grad" r="${r}" cx="50" cy="50" stroke-dasharray="${arc} ${c}" transform="rotate(135 50 50)"/>`}${ticks}</svg><div class="in">${inner}</div></div>`;
}
const card = (title, body, opts = {}) => `<section class="tl-card ${opts.cls || ""} ${T.alertBy?.[title] ? "al-" + T.alertBy[title] : ""}" ${opts.style ? `style="${opts.style}"` : ""}><header><span>${esc(title)}</span>${opts.right || ""}</header><div class="tl-body">${body}</div></section>`;
const val = (v, unit = "", cls = "") => `<div class="tl-val ${cls}"><b>${v}</b>${unit ? `<small>${esc(unit)}</small>` : ""}</div>`;
const pill = (on, txt, cls = "") => `<span class="tl-pill ${on ? "on" : ""} ${cls}">${esc(txt)}</span>`;
function lamp(label, state, cls){ return `<div class="tl-lamp ${cls || ""}"><i></i><b>${esc(label)}</b><small>${esc(state)}</small></div>`; }
const MODE = v => ({NAVIGATION: "NAV", SCM: "SCM", STEALTH: "Stealth"})[String(v || "").replace("VEHICLE_MASTER_MODE_", "")] || "—";
const qtName = q => String(q || "").replace(/^(Stanton|Pyro|Nyx)\d*[a-z]?_/i, "").replace(/_/g, " ");
const avail = a => !a ? {cls: "", txt: "Off"} : a.active ? {cls: "ok", txt: "Active"} : a.enabled ? {cls: "info", txt: "Available"} : {cls: "", txt: "Off"};
const ICON = {
  drop: `<svg viewBox="0 0 24 24"><path d="M12 3c3 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 3-6.8 6-11z"/></svg>`,
  fork: `<svg viewBox="0 0 24 24"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 3c-2 0-3 3-3 6s1 4 3 4v8"/></svg>`,
  o2: `<svg viewBox="0 0 24 24"><text x="12" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="currentColor" stroke="none">O₂</text></svg>`,
  cross: `<svg viewBox="0 0 24 24"><path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" fill="currentColor" stroke="none"/></svg>`,
  lungs: `<svg viewBox="0 0 24 24"><path d="M12 3v8m0 0c-1 1-2 2-3 2M12 11c1 1 2 2 3 2M8 7C5 8 3 13 3 17c0 2 2 3 4 2l2-1V8zM16 7c3 1 5 6 5 10 0 2-2 3-4 2l-2-1V8z"/></svg>`,
  rad: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M12 10 9 4.8A8 8 0 0 1 15 4.8zM13.7 13l5.3 3a8 8 0 0 1-3 5.2zM10.3 13 8 21.2A8 8 0 0 1 5 16z" fill="currentColor"/></svg>`,
  pill: `<svg viewBox="0 0 24 24"><rect x="3" y="9" width="18" height="7" rx="3.5" transform="rotate(-35 12 12)"/><path d="M10 8.5l4 7"/></svg>`,
  thermo: `<svg viewBox="0 0 24 24"><path d="M10 14V5a2 2 0 0 1 4 0v9a4 4 0 1 1-4 0z"/><circle cx="12" cy="17" r="1.6" fill="currentColor"/></svg>`,
  press: `<svg viewBox="0 0 24 24"><path d="M12 3v6m-3-3 3 3 3-3M12 21v-6m-3 3 3-3 3 3M3 12h6m-3-3 3 3-3 3M21 12h-6m3-3-3 3 3 3"/></svg>`,
  grav: `<svg viewBox="0 0 24 24"><path d="M12 3v11m-4-4 4 4 4-4M5 20h14"/></svg>`,
  seat: `<svg viewBox="0 0 24 24"><path d="M8 3v10h8l2 8M8 13l-2 8M8 9h6"/></svg>`,
  walk: `<svg viewBox="0 0 24 24"><circle cx="13" cy="4" r="2"/><path d="M11 8l-3 5 3 1 1 7M12 9l4 4M10 14l-3 7"/></svg>`,
  eva: `<svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="4"/><path d="M6 21v-4a6 6 0 0 1 12 0v4M3 12l3 2M21 12l-3 2"/></svg>`,
  shield: `<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><circle cx="12" cy="12" r="3"/></svg>`,
  ship: `<svg viewBox="0 0 24 24"><path d="M12 2l2 7 7 4v2l-7-1-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-7 1v-2l7-4z" fill="currentColor" stroke="none"/></svg>`,
  aim: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/></svg>`,
  coin: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M15 8.5c-.5-1-1.6-1.5-3-1.5-1.8 0-3 .9-3 2.3 0 3.2 6 1.7 6 5 0 1.4-1.3 2.4-3 2.4-1.5 0-2.7-.6-3.2-1.7M12 5v14"/></svg>`,
  role: `<svg viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>`,
};


/* ---------- critical values: what flashes ----------
   Every check gives a level (crit = flashing red, warn = steady amber), the card it lights up and the
   tab it lives on. Critical ones also run in the alert strip on every tab, so they're readable at a glance
   on a small second screen (suggested by a dev who prototyped dashboards on 4.10.3 LIVE). */
function alertsOf(f){
  const A = [], add = (lvl, card, sec, text) => A.push({lvl, card, sec, text});
  if (!f) return A;
  const av = g(f, "actor.vitals") || {}, ae = g(f, "actor.environment") || {}, vs = g(f, "vehicle.state");
  const lvl = (v, warn, crit, below = true) => below ? (v <= crit ? "crit" : v <= warn ? "warn" : "") : (v >= crit ? "crit" : v >= warn ? "warn" : "");
  const chk = (present, v, warn, crit, card, sec, label, unit = "%", below = true) => { if (!present) return; const l = lvl(v, warn, crit, below); if (l) add(l, card, sec, `${label} ${unit === "%" ? Math.round(v) : v.toFixed(unit === "rad/s" ? 2 : 1)}${unit === "%" ? " %" : " " + unit}`); };
  chk(av.health, gaugePct(av.health), 50, 25, "Health", "character", "Health");
  chk(av.oxygen, gaugePct(av.oxygen), 40, 20, "Oxygen", "character", "Oxygen");
  chk(av.thirst, gaugePct(av.thirst), 30, 15, "Hydration", "character", "Hydration");
  chk(av.hunger, gaugePct(av.hunger), 30, 15, "Nutrition", "character", "Nutrition");
  const mt = metab("thirst"), mh = metab("hunger");
  if (mt.hyper) add("warn", "Hydration", "character", "Hyper-hydrating " + rateTxt(mt));
  if (mh.hyper) add("warn", "Nutrition", "character", "Hyper-metabolic " + rateTxt(mh));
  chk(true, num(ae.ambient_radiation_rate), 0.005, 0.5, "Radiation", "character", "Radiation", "rad/s", false);
  const bt = num(av.body_temperature?.current);
  if (av.body_temperature){ const l = bt >= 39 || bt <= 35 ? "crit" : bt >= 38.5 || bt <= 35.5 ? "warn" : ""; if (l) add(l, "Body temp.", "character", `Body temp ${bt.toFixed(1)} °C`); }
  chk(av.heart_rate, num(av.heart_rate), 150, 175, "Pulse", "character", "Pulse", "bpm", false);
  if (num(av.intoxication_level) > 0) add("warn", "Intoxication", "character", "Intoxicated");
  if (vs && (vs.name || vs.class_name)){
    const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {}, ann = vs.annunciators || {};
    chk(fi.hydrogen_fuel != null, pct01(fi.hydrogen_fuel), 25, 10, "Fuel", "flight", "Hydrogen");
    chk(fi.quantum_fuel != null, pct01(fi.quantum_fuel), 25, 10, "Fuel", "flight", "Quantum fuel");
    if (fi.boost?.critical) add("crit", "Boost", "flight", "Boost critical");
    if (fi.g_meter){ const r = num(fi.g_meter.current) / (num(fi.g_meter.max) || 9); if (r > .6) add(r > .8 ? "crit" : "warn", "G-force", "flight", `G-force ${num(fi.g_meter.current).toFixed(1)} G`); }
    const ra = num(fi.radar_altitude), gearUp = !/DEPLOYED|DEPLOYING/.test(fs.gear || "");
    if (!fs.is_landed && ra > 0 && !noReading(ra) && ra < 25 && gearUp && num(fi.speed) > 2) add("crit", "Altitude", "flight", `Low altitude ${ra.toFixed(0)} m · gear up`);
    if (vs.shields){ const p = pct01(vs.shields.level), l = lvl(p, 50, 25); if (l) add(l, "Shields", "systems", `Shields ${Math.round(p)} %`); }
    if (g(f, "vehicle.state.health") !== undefined){ const p = pct01(vs.health), l = lvl(p, 50, 25); if (l) add(l, "Hull", "systems", `Hull ${Math.round(p)} %`); }
    for (const [k, v] of Object.entries(ann)){
      const major = /MAJOR/.test(v), minor = /MINOR/.test(v); if (!major && !minor) continue;
      add(major ? "crit" : "warn", ["wpn", "shld", "hit", "misl"].includes(k) ? "Combat alerts" : "Warning lights", "systems", `${k.toUpperCase()} ${major ? "major" : "minor"}`);
      if (["wpn", "shld", "hit", "misl"].includes(k)) add(major ? "crit" : "warn", "Warning lights", "systems", "");
      if (k === "prox" && major) add("crit", "Altitude", "flight", "");
    }
  }
  for (const c of g(f, "weapons.countermeasures") || []) if (!num(c.amount)) add("warn", "Countermeasures", "combat", `No ${String(c.type).includes("NOISE") ? "noise" : "decoys"} left`);
  return A;
}
function computeAlerts(f){
  const A = alertsOf(f); T.alerts = A; T.alertBy = {}; T.alertSec = {};
  for (const a of A){
    if (T.alertBy[a.card] !== "crit") T.alertBy[a.card] = a.lvl;
    if (T.alertSec[a.sec] !== "crit") T.alertSec[a.sec] = a.lvl;
  }
  if (T.alertBy["Combat alerts"]) T.alertSec.combat = T.alertSec.combat === "crit" ? "crit" : T.alertBy["Combat alerts"];
}
function alertStrip(){
  const A = (T.alerts || []).filter(a => a.text).sort((a, b) => (a.lvl === "crit" ? 0 : 1) - (b.lvl === "crit" ? 0 : 1));
  if (!A.length) return "";
  return `<div class="tl-alerts">${A.slice(0, 8).map(a => `<button class="tl-al ${a.lvl}" data-tlsec="${a.sec}">${a.lvl === "crit" ? "▲" : "●"} ${esc(a.text)}</button>`).join("")}${A.length > 8 ? `<span class="tl-al more">+${A.length - 8}</span>` : ""}</div>`;
}

/* ---------- top bar ---------- */
function bar(){
  const s = T.state || {status: "off"};
  const label = {off: "Disconnected", connecting: "Connecting…", waiting: "Waiting for frames", live: "Game connected", stale: "No new frames", error: "Error"}[s.status] || s.status;
  const ch = T.build?.found ? (T.build.channel || "").toUpperCase() : "";
  return `<div class="tl-top">
    <nav class="tl-tabs">${SECS.map(([k, ic, l]) => `<button class="tl-tab ${UI.sec === k ? "on" : ""} ${T.alertSec?.[k] ? "al-" + T.alertSec[k] : ""}" data-tlsec="${k}"><span>${ic}</span>${l}</button>`).join("")}</nav>
    <div class="tl-sp"></div>
    ${ch ? `<span class="tl-chip" title="Installed game build ${esc(T.build.version || "")}">${esc(ch)}</span>` : ""}
    <button class="tl-chip tl-conn ${esc(s.status)}" data-act="${s.enabled ? "disconnect" : "connect"}" title="${s.enabled ? "Click to disconnect" : "Click to connect"} · ${esc(s.addr || cfg.addr)}${s.frames ? " · " + fmtNum(s.frames) + " frames" : ""}"><i></i>${esc(label)}</button>
    <span class="tl-clock">${new Date().toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</span>
    ${App.desktop ? `<button class="tl-ib" data-act="popout" title="Open this section in its own window (stack as many as you like)">⧉</button>` : ""}
    <span class="tl-zoom" title="Text and gauge size (saved per window type)"><button class="tl-ib" data-tlzoom="-1">A−</button><b>${Math.round(zoom() * 100)}%</b><button class="tl-ib" data-tlzoom="1">A+</button></span>
    <button class="tl-ib" data-act="fullscreen" title="Full screen">⛶</button>
  </div>${alertStrip()}${s.error ? `<div class="note-box bad" style="margin:0 0 10px">${esc(s.error)}</div>` : ""}`;
}
function noFrame(){
  const s = T.state || {};
  return UIx.empty("⌁", s.enabled ? "Waiting for the game" : "Not connected", s.enabled ? "Frames start once you've spawned. Nothing is sent from menus or loading screens." : "Connect to read your ship and character status live. On 4.10.3 telemetry has to be switched on first.",
    `<p class="mt">${s.enabled ? "" : `<button class="btn primary" data-act="connect" ${App.desktop ? "" : "disabled"}>Connect</button> `}<button class="btn ghost" data-nav-go="setup">Setup guide</button></p>`);
}

/* ---------- journal: telemetry events + Game.log events + contracts ---------- */
const EVT = {ACTOR_SPAWN: ["◉", "Spawned"], ACTOR_DEAD: ["✕", "Died"], ACTOR_ENTER_SEAT: ["✈", "Took a seat"], ACTOR_LEAVE_SEAT: ["↧", "Left the seat"], ACTOR_RESPAWN: ["↻", "Respawned"], ACTOR_DOWNED: ["!", "Downed"]};
function journal(){
  const out = [];
  for (const e of T.state?.events || []){ const k = String(e.type || "").replace("GAME_EVENT_TYPE_", ""); const [ic, t] = EVT[k] || ["•", enumLabel(e.type, "GAME_EVENT_TYPE_")]; out.push({at: e.at, ic, text: t, key: "t" + e.at + k}); }
  const st = T.gl?.state;
  for (const e of st?.events || []) out.push({at: e.at, ic: /armistice/i.test(e.text) ? "◇" : /monitored/i.test(e.text) ? "◎" : /quantum|travel/i.test(e.text) ? "⇢" : "•", text: e.text, key: "g" + e.at + e.text});
  for (const c of st?.contracts || []) out.push({at: c.at, ic: /complete/i.test(c.state) ? "✓" : /fail|abandon|withdraw/i.test(c.state) ? "✕" : "≡", text: `Contract ${c.state.toLowerCase()}: ${c.title}`, key: "c" + c.id + c.state});
  T.hidden = T.hidden || new Set();
  return out.filter(x => x.at > cfg.cleared && !T.hidden.has(x.key)).sort((a, b) => b.at - a.at).slice(0, 60);
}
function journalCard(cls = ""){
  const j = journal();
  return card("Journal", `<div class="tl-journal">${j.map(x => `<div class="tl-jrow"><span class="ic">${esc(x.ic)}</span><div><b>${esc(x.text)}</b><small>${tclock(x.at)}</small></div><button class="tl-x" data-tlhide="${esc(x.key)}" title="Dismiss">✕</button></div>`).join("") || `<div class="tl-none">Nothing yet this session.</div>`}</div>`,
    {cls: "tl-jcard " + cls, right: j.length ? `<button class="btn ghost sm" data-act="clearJournal">Clear</button>` : ""});
}

/* ---------- Character ---------- */
function conditions(av, ae){
  const c = [], th = gaugePct(av.thirst), hu = gaugePct(av.hunger), hp = gaugePct(av.health), o2 = gaugePct(av.oxygen);
  const mt = metab("thirst"), mh = metab("hunger");
  if (av.health && hp < 50) c.push(["✚", hp < 25 ? "Critically injured" : "Injured", Math.round(hp) + " %", hp < 25 ? "bad" : "warn"]);
  if (av.thirst && th < 40) c.push(["💧", th < 15 ? "Dehydrated" : "Thirsty", Math.round(th) + " %", th < 15 ? "bad" : "warn"]);
  if (av.hunger && hu < 40) c.push(["🍴", hu < 15 ? "Starving" : "Hungry", Math.round(hu) + " %", hu < 15 ? "bad" : "warn"]);
  if (mt.hyper) c.push(["💧", "Hyper-hydrating", rateTxt(mt), "warn"]);
  if (mh.hyper) c.push(["🍴", "Hyper-metabolic", rateTxt(mh), "warn"]);
  if (av.oxygen && o2 < 30) c.push(["O₂", "Low oxygen", Math.round(o2) + " %", "bad"]);
  if (num(ae.ambient_radiation_rate) > 0.005) c.push(["☢", "Radiation exposure", num(ae.ambient_radiation_rate).toFixed(2) + " rad/s", num(ae.ambient_radiation_rate) > 0.5 ? "bad" : "warn"]);
  if (num(av.intoxication_level) > 0) c.push(["⚗", "Intoxicated", "level " + av.intoxication_level, "warn"]);
  const bt = num(av.body_temperature?.current);
  if (av.body_temperature && (bt > 38.5 || bt < 35.5)) c.push(["🌡", bt > 38.5 ? "Overheating" : "Hypothermia", bt.toFixed(1) + " °C", "warn"]);
  if (!ae.breathable_atmosphere && g(T.state?.frame, "actor.environment")) c.push(["⌁", "No breathable air", "helmet needed", "info"]);
  if (num(av.heart_rate) > 150) c.push(["♥", "Elevated heart rate", Math.round(num(av.heart_rate)) + " bpm", "warn"]);
  return card("Conditions & effects", c.map(([ic, n, v, cls]) => `<div class="tl-cond ${cls}"><span class="ic">${ic}</span><b>${esc(n)}</b><span class="v">${esc(v)}</span></div>`).join("") || `<div class="tl-none">No active conditions.</div>`, {cls: "tl-conds"});
}
function body(hp){
  const t = hp < 25 ? "bad" : hp < 60 ? "warn" : "";
  /* an original, simple figure (not traced from any game asset) */
  return `<svg class="tl-figure ${t}" viewBox="0 0 120 256"><path class="fig" d="M60,6 66,7 71,11 73,18 73,26 71,33 67,38 66,43 70,46 80,48 88,52 91,58 92,70 94,92 97,112 98,124 95,128 91,124 88,112 84,92 82,76 80,90 80,108 82,128 80,150 77,175 76,198 75,222 75,238 80,246 78,250 66,250 65,240 64,214 63,188 62,160 60,140 L60,140 58,160 57,188 56,214 55,240 54,250 42,250 40,246 45,238 45,222 44,198 43,175 40,150 38,128 40,108 40,90 38,76 36,92 32,112 29,124 25,128 22,124 23,112 26,92 28,70 29,58 32,52 40,48 50,46 54,43 53,38 49,33 47,26 47,18 49,11 54,7 60,6Z"/>
    <path class="ribs" d="M50 62q10 4 20 0M49 70q11 4 22 0M50 78q10 4 20 0M53 98h14"/>
    ${[[60,44],[44,52],[76,52],[37,88],[83,88],[33,120],[87,120],[52,112],[68,112],[55,175],[65,175],[50,236],[70,236]].map(([x, y]) => `<circle class="node" cx="${x}" cy="${y}" r="2.6"/>`).join("")}
    <circle class="heart" cx="65" cy="68" r="4"/></svg>`;
}
function ecg(){
  const pts = H.hr.slice(-60); if (pts.length < 2) return `<svg class="tl-ecg" viewBox="0 0 120 40" preserveAspectRatio="none"><path d="M0 22h120"/></svg>`;
  let d = "M0 22", x = 0; const step = 120 / 8;
  for (let i = 0; i < 8; i++){ d += ` L${x + step * .45} 22 L${x + step * .52} 8 L${x + step * .6} 34 L${x + step * .68} 22 L${x + step} 22`; x += step; }
  return `<svg class="tl-ecg" viewBox="0 0 120 40" preserveAspectRatio="none"><path d="${d}"/></svg>`;
}
function metabCard(k, gauge){
  const p = gaugePct(gauge), m = metab(k), isT = k === "thirst";
  return card(isT ? "Hydration" : "Nutrition", `${ring(p, tone(p, 30, 15), isT ? ICON.drop : ICON.fork)}${val(Math.round(p), "%", tone(p, 30, 15))}
    <div class="tl-metab ${m.cls}"><span>${esc(m.label)}</span><b>${rateTxt(m)}</b>${m.eta != null ? `<small>${esc(etaTxt(m.eta))}</small>` : ""}${m.base != null ? `<small>normal ${m.base.toFixed(2)} %/min</small>` : ""}</div>`,
    {cls: "tl-g", right: m.hyper ? `<span class="tl-tag warn">${isT ? "HYPER-HYDRATING" : "HYPER-METABOLIC"}</span>` : ""});
}
function secCharacter(f){
  const av = g(f, "actor.vitals") || {}, ae = g(f, "actor.environment") || {}, as = g(f, "actor.state") || {};
  const hp = gaugePct(av.health), o2 = gaugePct(av.oxygen), bt = num(av.body_temperature?.current), hr = Math.round(num(av.heart_rate));
  const loco = String(as.locomotion || ""), locIc = /EVA/.test(loco) ? ICON.eva : /SEATED/.test(loco) ? ICON.seat : ICON.walk;
  const rad = num(ae.ambient_radiation_rate), ext = num(ae.external_temperature), noAir = ext < -270;
  const vs = g(f, "vehicle.state") || {};
  return `<div class="tl-grid tl-char">
    <div class="tl-col">${conditions(av, ae)}${journalCard()}</div>
    <div class="tl-col">
      ${card("Health", `${ring(hp, tone(hp, 60, 30) || "hp", ICON.cross)}${val(Math.round(hp), "%", tone(hp, 60, 30))}`, {cls: "tl-g"})}
      ${card("Pulse", `${ecg()}${val(hr || "—", "bpm", hr > 150 ? "warn" : "")}`, {cls: "tl-g"})}
      ${card("Body temp.", `<div class="tl-therm"><i style="height:${clamp((bt - 30) / 12 * 100)}%"></i></div>${val(av.body_temperature ? bt.toFixed(1) : "—", "°C", bt > 38.5 || (bt && bt < 35.5) ? "warn" : "")}`, {cls: "tl-g"})}
    </div>
    ${card("Biometrics", `${body(hp)}<div class="tl-bfoot"><div><small>Health</small><b>${Math.round(hp)} %</b></div><div><small>Pulse</small><b>${hr || "—"} bpm</b></div><div><small>Temp.</small><b>${av.body_temperature ? bt.toFixed(1) : "—"} °C</b></div></div>`, {cls: "tl-bio"})}
    <div class="tl-mini">
      ${metabCard("thirst", av.thirst)}
      ${card("Oxygen", `${ring(o2, tone(o2, 40, 20), ICON.o2)}${val(av.oxygen ? Math.round(o2) : "—", "%", tone(o2, 40, 20))}`, {cls: "tl-g"})}
      ${card("Movement", `<div class="tl-icon">${locIc}</div>${val(enumLabel(loco, "ACTOR_LOCOMOTION_STATE_"), "", "txt")}`, {cls: "tl-g"})}
      ${card("Gravity", `<div class="tl-icon">${ICON.grav}</div>${val(num(av.gravity).toFixed(2), "G")}`, {cls: "tl-g"})}
      ${metabCard("hunger", av.hunger)}
      ${card("Atmosphere", `<div class="tl-icon ${ae.breathable_atmosphere ? "good" : "warn"}">${ICON.lungs}</div>${val(ae.breathable_atmosphere ? "Breathable" : "Not breathable", "", "txt " + (ae.breathable_atmosphere ? "good" : "warn"))}`, {cls: "tl-g"})}
      ${card("Pressure", `${ring(0, "", ICON.press, {marker: clamp(num(av.pressure) / 2)})}${val(fmt(num(av.pressure)), "")}`, {cls: "tl-g"})}
      ${card("Outside temp.", `${ring(0, "", ICON.thermo, {marker: noAir ? 0 : clamp((ext + 60) / 1.6)})}${val(noAir ? "—" : Math.round(ext), "°C")}`, {cls: "tl-g"})}
      ${card("Intoxication", `${ring(clamp(num(av.intoxication_level) * 10), num(av.intoxication_level) ? "warn" : "", ICON.pill)}${val(num(av.intoxication_level), "", num(av.intoxication_level) ? "warn" : "")}`, {cls: "tl-g"})}
      ${card("Radiation", `${ring(0, "", ICON.rad, {marker: clamp(rad * 100)})}${val(rad.toFixed(2), "rad/s", rad > 0.5 ? "bad" : rad > 0.005 ? "warn" : "")}`, {cls: "tl-g"})}
      <div class="tl-stack">${card("Seat", `<div class="tl-id">${ICON.role}<div><b>${esc(enumLabel(as.crew_role, "ACTOR_CREW_ROLE_") === "—" ? (as.seat_name ? "Crew" : "None") : enumLabel(as.crew_role, "ACTOR_CREW_ROLE_"))}</b><small>${esc([as.seat_name, vs.name].filter(Boolean).join(" · ") || "Not seated")}</small></div></div>`, {cls: "tl-flat"})}
        ${card("Balance", `<div class="tl-id">${ICON.coin}<div><b>${fmtNum(num(as.uec_balance))} <small>aUEC</small></b></div></div>`, {cls: "tl-flat"})}</div>
    </div></div>`;
}

/* ---------- Flight ---------- */
function shipHead(vs){
  return card(vs.manufacturer || "Vehicle", `<div class="tl-id">${ICON.ship}<div><b class="xl">${esc(vs.name || vs.class_name || "—")}</b><small>${esc(enumLabel(vs.type, "VEHICLE_TYPE_"))} · ${g(vs, "flight.state.is_landed") ? "Landed" : "In flight"}</small></div></div>`, {cls: "tl-flat"});
}
const dep = v => { const s = enumLabel(v, "VEHICLE_COMPONENT_DEPLOYMENT_STATE_"); return {txt: s === "—" ? "n/a" : s, cls: /Deployed/.test(s) ? "ok" : /Deploying|Retracting/.test(s) ? "minor flash" : s === "—" ? "" : "info"}; };
function compass(hd){
  const marks = []; for (let a = 0; a < 360; a += 10){ const r1 = a % 30 ? 44 : 40, rad = (a - 90) * Math.PI / 180;
    marks.push(`<line x1="${50 + 47 * Math.cos(rad)}" y1="${50 + 47 * Math.sin(rad)}" x2="${50 + r1 * Math.cos(rad)}" y2="${50 + r1 * Math.sin(rad)}"/>`);
    if (!(a % 30)){ const lab = {0: "N", 90: "E", 180: "S", 270: "W"}[a] || String(a / 10); marks.push(`<text x="${50 + 33 * Math.cos(rad)}" y="${50 + 33 * Math.sin(rad) + 3}" class="${a % 90 ? "" : "c"}">${lab}</text>`); } }
  return `<div class="tl-compass"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="48"/><g transform="rotate(${-hd} 50 50)">${marks.join("")}</g><path class="needle" d="M50 38l6 16-6-4-6 4z"/><path class="lub" d="M47 0h6l-3 5z"/></svg></div>`;
}
function secFlight(f){
  const vs = g(f, "vehicle.state");
  if (!vs || !(vs.name || vs.class_name)) return UIx.empty("✈", "Not in a vehicle", "Sit in a pilot or crew seat to see flight data.");
  const fi = g(vs, "flight.instruments") || {}, fs = g(vs, "flight.state") || {};
  const sp = num(fi.speed), scale = Math.max(250, Math.ceil(Math.max(H.maxSpeed, sp) / 250) * 250);
  const alt = num(fi.altitude), ralt = num(fi.radar_altitude), vsi = num(fi.vertical_speed_indicator);
  const h2 = pct01(fi.hydrogen_fuel), qt = pct01(fi.quantum_fuel), boost = fi.boost || {}, gm = fi.g_meter;
  const gc = num(gm?.current), gmax = num(gm?.max) || 9, mm = vs.master_mode;
  const ann = vs.annunciators || {};
  return `<div class="tl-grid tl-flight">
    <div class="tl-row3">${shipHead(vs)}
      ${card("Landing", `<div class="tl-lamps four">${lamp("Landed", fs.is_landed ? "Yes" : "In flight", fs.is_landed ? "ok" : "info")}${[["Gear", fs.gear], ["VTOL", fs.vtol], ["Transform", fs.transformation]].map(([l, v]) => { const d = dep(v); return lamp(l, d.txt, d.cls); }).join("")}</div>`)}
      ${card("Master mode", `<div class="tl-id">${ICON.aim}<div><b class="xl">${mm ? esc(MODE(mm.mode)) : "—"}</b><small>${mm ? (mm.spooled ? "Spooled" : "Spooling") : "5.0 only"}</small></div></div>`, {cls: "tl-flat"})}</div>
    ${card("Heading", `${compass(num(fi.heading))}${val(Math.round(num(fi.heading)) + "°")}`, {cls: "tl-g r4"})}
    ${card("Speed", `${ring(sp / scale * 100, boost.engaged ? "warn" : "", "")}${val(Math.round(sp), "m/s")}<div class="tl-sub">scale 0–${scale}${boost.engaged ? " · boosting" : ""}</div>`, {cls: "tl-g r4"})}
    ${card("Altitude", `<div class="tl-big">${noReading(alt) ? "—" : big(alt)}<small>m</small></div><div class="tl-kv"><span>Ground (radar)</span><b>${noReading(ralt) || !ralt ? "—" : big(ralt) + " m"}</b></div><div class="tl-kv"><span>Vertical speed</span><b>${vsi >= 0 ? "▲" : "▼"} ${Math.abs(vsi).toFixed(1)} m/s</b></div>`, {cls: "r4"})}
    ${card("Fuel", `<div class="tl-tanks"><div class="tl-tank ${tone(h2, 25, 10)}"><div><i style="height:${clamp(h2)}%"></i></div><b>${Math.round(h2)} %</b><small>Hydrogen</small></div><div class="tl-tank ${tone(qt, 25, 10)}"><div><i style="height:${clamp(qt)}%"></i></div><b>${Math.round(qt)} %</b><small>Quantum</small></div></div>`, {cls: "r4"})}
    ${card("Boost", `<div class="tl-big">${Math.round(pct01(boost.reserves))}<small>%</small></div><div class="tl-hbar"><span>Reserve</span><i><em style="width:${clamp(pct01(boost.reserves))}%"></em></i></div><div class="tl-hbar"><span>Output</span><i><em style="width:${clamp(pct01(boost.output))}%"></em></i></div>`,
      {cls: "r5", right: boost.critical ? `<span class="tl-tag bad">CRITICAL</span>` : boost.engaged ? `<span class="tl-tag warn">ENGAGED</span>` : `<span class="tl-tag">READY</span>`})}
    ${card("G-force", `${ring(gc / gmax * 100, gc / gmax > .8 ? "bad" : gc / gmax > .6 ? "warn" : "", ICON.grav)}${val(gc.toFixed(2), "G")}<div class="tl-sub">limit ${gmax.toFixed(0)} G</div>`, {cls: "tl-g r5"})}
    ${card("Atm. density", `<div class="tl-big">${num(fi.atmospheric_density).toFixed(2)}</div><div class="tl-sub">${num(fi.atmospheric_density) > 0.01 ? "In atmosphere" : "Vacuum"}</div>`, {cls: "tl-g r5"})}
    ${card("Lights", `<div class="tl-orb ${vs.lights_enabled ? "on" : ""}"></div>${val(vs.lights_enabled ? "On" : "Off", "", "txt")}`, {cls: "tl-g r5"})}
    ${card("Combat alerts", `<div class="tl-lamps two">${["wpn", "shld", "hit", "misl"].map(k => { const a = annTone(ann[k]); return lamp(k.toUpperCase(), a.txt, a.cls); }).join("")}</div>`, {cls: "r5"})}
  </div>`;
}

/* ---------- Systems ---------- */
const PWR = [["weapons", "Weapons", "⦀"], ["engines", "Engines", "»"], ["shield_generators", "Shield gens", "⛉"], ["shield_emitters", "Emitters", "◌"], ["coolers", "Coolers", "❄"], ["sensors", "Sensors", "◎"], ["life_support", "Life support", "♥"], ["gravity_generators", "Gravity", "⤓"], ["powerplants", "Power plants", "⚡"]];
function shieldCard(vs){
  const sh = vs.shields, lvl = sh ? pct01(sh.level) : null;
  return card("Shields", sh ? `${ring(lvl, tone(lvl, 50, 25), ICON.shield)}${val(Math.round(lvl), "%", tone(lvl, 50, 25))}
    <div class="tl-faces">${(sh.faces || []).map((x, i) => `<div><span>${i + 1}</span><i><em style="width:${clamp(pct01(x))}%"></em></i></div>`).join("")}</div>` : `<div class="tl-none">5.0 only</div>`, {cls: "tl-g"});
}
const hullCard = vs => { const h = vs.health != null && g(T.state?.frame, "vehicle.state.health") !== undefined ? pct01(vs.health) : null;
  return card("Hull", h != null ? `${ring(h, tone(h, 50, 25), ICON.ship)}${val(Math.round(h), "%", tone(h, 50, 25))}` : `<div class="tl-none">5.0 only</div>`, {cls: "tl-g"}); };
function secSystems(f){
  const vs = g(f, "vehicle.state");
  if (!vs || !(vs.name || vs.class_name)) return UIx.empty("⚡", "Not in a vehicle", "Sit in a seat to see the ship's systems.");
  const pw = vs.power || {}, as = g(f, "actor.state") || {}, ann = vs.annunciators || {}, doors = vs.doors;
  const on = PWR.filter(([k]) => pw[k]).length, alerts = Object.values(ann).filter(v => /MINOR|MAJOR/.test(v)).length;
  return `<div class="tl-grid tl-sys">
    <div class="tl-row2">${shipHead(vs)}${card("Seat", `<div class="tl-id">${ICON.role}<div><b class="xl">${esc(enumLabel(as.crew_role, "ACTOR_CREW_ROLE_"))}</b><small>${esc(as.seat_name || "—")}</small></div></div>`, {cls: "tl-flat"})}</div>
    ${card("Doors", doors ? `<div class="tl-lamps two">${lamp("Open", enumLabel(doors.open_state, "DOOR_OPEN_STATE_"), /OPENED/.test(doors.open_state) ? "minor" : "info")}${lamp("Lock", enumLabel(doors.lock_state, "DOOR_LOCK_STATE_"), /LOCKED/.test(doors.lock_state) && !/UNLOCKED/.test(doors.lock_state) ? "ok" : "minor")}</div>` : `<div class="tl-none">No door data</div>`, {cls: "tl-doors"})}
    ${card("Power", `<div class="tl-pwrhead"><div><b class="${pw.powerplants ? "ok" : "bad"}">${pw.powerplants ? "ON" : "OFF"}</b><small>Power plants</small></div><div><b>${on}/${PWR.length}</b><small>Systems powered</small></div><div><b class="${alerts ? "warn" : ""}">${alerts}</b><small>Alerts</small></div></div>
      <div class="tl-pwr">${PWR.map(([k, l, ic]) => `<div class="${pw[k] ? "on" : ""}"><div class="col">${"<i></i>".repeat(8)}</div><span>${ic}</span><small>${l}</small></div>`).join("")}</div>
      <div class="tl-foot ${alerts ? "warn" : "ok"}">${alerts ? `${alerts} warning light${alerts > 1 ? "s" : ""} on` : on ? "Systems nominal" : "Powered down"}</div>`, {cls: "tl-power"})}
    ${hullCard(vs)}${shieldCard(vs)}
    ${card("Warning lights", `<div class="tl-lamps four">${["pwr", "wpn", "thr", "shld", "cool", "qdrv", "radr", "prox", "hit", "misl"].map(k => { const a = annTone(ann[k]); return lamp(k.toUpperCase(), a.txt, a.cls); }).join("")}</div>`, {cls: "tl-ann"})}
  </div>`;
}

/* ---------- Assists ---------- */
const IFCS = [["ifcs_core", "IFCS"], ["ifcs_coupled", "Coupled"], ["ifcs_esp", "ESP"], ["ifcs_stability", "Stability"], ["ifcs_g_safe", "G-safe"], ["ifcs_gravity_compensation", "Gravity comp."], ["ifcs_wind_compensation", "Wind comp."], ["ifcs_command_behaviour", "Command behaviour"], ["ifcs_cruise_mode", "Cruise"], ["ifcs_speed_limiter", "Speed limiter"], ["ifcs_proximity_assist", "Proximity assist"], ["ifcs_proximity_assist_landing", "Landing assist"]];
const HUDOPT = [["advanced_hud_enabled_scm", "Advanced HUD (SCM)"], ["advanced_hud_enabled_nav", "Advanced HUD (NAV)"], ["advanced_hud_labels", "HUD labels"], ["course_prediction", "Course prediction"], ["ifcs_spacebreak_enables_boost", "Spacebrake → boost"], ["ifcs_g_safe_disabled_by_boost", "Boost disables G-safe"], ["flight_light_amplification", "Light amplification"]];
function secAssists(f){
  const st = g(f, "vehicle.state.flight.settings"), ff = f.force_feedback;
  if (!st && !ff) return UIx.empty("◎", "No flight settings", "Sit in a pilot seat to see IFCS assists, HUD options and force feedback.");
  const s = st || {}, axis = (a, k) => { const x = g(ff, a + "." + k) || {}; return `<div class="tl-ffax"><span>${k.toUpperCase()}</span><i><em style="width:${clamp(pct01(x.resistance))}%"></em><u style="left:${clamp(pct01(x.damping))}%"></u></i><b>${Math.round(pct01(x.resistance))} · ${Math.round(pct01(x.damping))}</b></div>`; };
  return `<div class="tl-grid tl-assist">
    ${card("IFCS flight assists", `<div class="tl-tiles">${IFCS.map(([k, l]) => { const a = avail(s[k]); return `<div class="tl-tile ${a.cls}"><i></i><b>${esc(l)}</b><small>${a.txt}</small></div>`; }).join("")}</div>`, {cls: "tl-ifcs"})}
    ${card("HUD & options", `<div class="tl-tiles two">${HUDOPT.map(([k, l]) => `<div class="tl-tile ${s[k] ? "ok" : ""}"><i></i><b>${esc(l)}</b><small>${s[k] ? "On" : "Off"}</small></div>`).join("")}
      <div class="tl-tile ${g(f, "turret.light_amplification") ? "ok" : ""}"><i></i><b>Turret light amp.</b><small>${g(f, "turret.light_amplification") ? "On" : "Off"}</small></div></div>`, {cls: "tl-hud"})}
    ${card("Force feedback", ff ? `<div class="tl-ff"><div><div class="lbl">Angular <small>resistance · damping</small></div>${["x", "y", "z"].map(k => axis("angular", k)).join("")}</div>
      <div><div class="lbl">Linear <small>resistance · damping</small></div>${["x", "y", "z"].map(k => axis("linear", k)).join("")}</div>
      <div class="tl-lamps one">${lamp("Gunfire", ff.gunfire ? Math.round(pct01(ff.gunfire)) + " %" : "Idle", ff.gunfire ? "minor" : "")}${lamp("Stick shaker", ff.stick_shaker ? "Active" : "Idle", ff.stick_shaker ? "minor" : "")}</div></div>` : `<div class="tl-none">No force-feedback frames (they only come with a supported device and seat).</div>`, {cls: "tl-ffc"})}
  </div>`;
}

/* ---------- Combat ---------- */
const FIRE = [["gimbals_locked", "Gimbals locked"], ["staggered_fire", "Staggered fire"], ["fallback_convergence_distance", "Default convergence"], ["precision_lines", "Precision lines"], ["use_lag_pips", "Lag pips"], ["use_single_pips", "Single pip"], ["use_fading_pips", "Fading pips"], ["magnified_ui", "Magnified UI"]];
function secCombat(f){
  const w = f.weapons || {}, vs = g(f, "vehicle.state") || {}, ann = vs.annunciators || {}, list = w.weapons || [];
  const ready = list.filter(x => x.ready_to_fire).length, cm = w.countermeasures || [], s = w.settings || {};
  const cmOf = t => cm.find(c => String(c.type).includes(t));
  return `<div class="tl-grid tl-combat">
    ${card("Weapons", list.map((x, i) => `<div class="tl-wpn ${x.ready_to_fire ? "rdy" : x.is_powered ? "pw" : ""}"><span class="n">${i + 1}</span><div><b>${esc(String(x.name || "Weapon").replace(/_\d{6,}$/, ""))}</b></div>
      ${pill(x.is_powered, "Powered")}${pill(x.ready_to_fire, "Ready")}${pill(x.contained_in_preset, "In group")}</div>`).join("") || `<div class="tl-none">No weapons reported.</div>`,
      {cls: "tl-wpns", right: list.length ? `<span class="tl-tag ${ready === list.length ? "ok" : "warn"}">READY ${ready}/${list.length}</span>` : ""})}
    ${card("Countermeasures", `<div class="tl-cms"><div><span>✦</span><b>${cmOf("DECOY") ? fmtNum(cmOf("DECOY").amount) : "—"}</b><small>Decoys</small></div><div><span>∿</span><b>${cmOf("NOISE") ? fmtNum(cmOf("NOISE").amount) : "—"}</b><small>Noise</small></div></div>`)}
    ${card("Combat alerts", `<div class="tl-lamps two">${["wpn", "shld", "hit", "misl"].map(k => { const a = annTone(ann[k]); return lamp(k.toUpperCase(), a.txt, a.cls); }).join("")}</div>`)}
    ${card("Firing settings", `<div class="tl-tiles three"><div class="tl-tile info"><i></i><b>Preset</b><small>${esc(w.preset_name || "—")}</small></div><div class="tl-tile info"><i></i><b>Preset no.</b><small>#${num(w.preset_index) + 1}</small></div>
      ${FIRE.map(([k, l]) => `<div class="tl-tile ${s[k] ? "ok" : ""}"><i></i><b>${esc(l)}</b><small>${s[k] ? "Yes" : "No"}</small></div>`).join("")}</div>`, {cls: "tl-fire"})}
    ${shieldCard(vs)}${hullCard(vs)}
    <div class="tl-stack">${card("Master mode", `<div class="tl-id">${ICON.aim}<div><b class="xl">${vs.master_mode ? esc(MODE(vs.master_mode.mode)) : "—"}</b><small>${vs.master_mode ? (vs.master_mode.spooled ? "Ready" : "Spooling") : "5.0 only"}</small></div></div>`, {cls: "tl-flat"})}
      ${card("Seat", `<div class="tl-id">${ICON.role}<div><b class="xl">${esc(enumLabel(g(f, "actor.state.crew_role"), "ACTOR_CREW_ROLE_"))}</b><small>${esc([g(f, "actor.state.seat_name"), vs.name].filter(Boolean).join(" · ") || "—")}</small></div></div>`, {cls: "tl-flat"})}</div>
  </div>`;
}

/* ---------- Session ---------- */
const REGION = {use1: "US East", use2: "US East", usw1: "US West", usw2: "US West", euw1: "Europe West", euw2: "Europe West", euc1: "Europe Central", eun1: "Europe North", apse1: "Asia Pacific", apse2: "Australia", apne1: "Asia Pacific", sae1: "South America"};
function secSession(){
  const s = T.state || {}, gl = T.gl, st = gl?.state || {}, now = gl?.now || Date.now();
  const shard = st.shard || "", reg = (shard.match(/_(use\d|usw\d|euw\d|euc\d|eun\d|apse\d|apne\d|sae\d)/) || [])[1] || "";
  const where = [st.body, st.system].filter(Boolean).join(" · ") || (st.location || "—");
  const status = s.status === "live" ? (st.joinedAt ? "In game (persistent universe)" : "In game") : s.enabled ? "Waiting for the game" : "Telemetry off";
  const row = (k, v, cls = "") => `<div class="tl-kv big"><span>${esc(k)}</span><b class="${cls}">${v}</b></div>`;
  const contracts = (st.contracts || []).slice().reverse(), cur = contracts.find(c => /accept/i.test(c.state)) || contracts[0];
  return `<div class="tl-grid tl-sess">
    ${card("Session", [
      row("State", esc(status), s.status === "live" ? "ok" : "warn"), row("Location", esc(where)), row("Shard", esc(shard ? shard.replace(/^pub_/, "") : "—")),
      row("Region", esc(REGION[reg.replace(/[a-z]$/, "")] || REGION[reg] || (reg || "—"))), row("Server", esc(st.server || "—")),
      row("Connected for", st.joinedAt ? dur(now - st.joinedAt) : "—"), row("Handle", esc(st.handle || "—")),
      row("Build", T.build?.found ? esc(`${T.build.version || ""} (CL ${T.build.change || "?"}) · ${(T.build.channel || "").toUpperCase()}`) : "—"),
      row("Telemetry", esc((s.status === "live" ? "Streaming" : s.enabled ? "Connected, no frames" : "Off") + " · " + (s.addr || cfg.addr)), s.status === "live" ? "ok" : ""),
      row("Game.log", gl ? (gl.enabled ? (gl.error ? esc(gl.error) : "Following") : "Off") : "—", gl?.error ? "bad" : ""),
    ].join(""), {cls: "tl-sinfo", right: T.build?.found ? `<span class="tl-tag">${esc((T.build.channel || "").toUpperCase())}</span>` : ""})}
    <div class="tl-col">
      ${card("Zone", `<div class="tl-lamps three">${lamp("Armistice", st.armistice ? "Inside" : "Outside", st.armistice ? "minor" : "")}${lamp("Monitored space", st.monitored == null ? "Unknown" : st.monitored ? "Monitored" : "Not monitored", st.monitored ? "ok" : st.monitored === false ? "major" : "")}${lamp("Jurisdiction", st.jurisdiction || "—", st.jurisdiction ? "info" : "")}</div>`)}
      ${card("Quantum navigation", st.qtTarget ? `<div class="tl-big txt">${esc(qtName(st.qtTarget))}</div><div class="tl-sub">Selected ${tclock(st.qtSelectedAt)}${st.qtArrivedAt > st.qtSelectedAt ? ` · arrived ${tclock(st.qtArrivedAt)}` : ""}${st.tunnel ? " · in a jump tunnel" : ""}</div>` : `<div class="tl-none">No quantum target set.</div>`)}
      ${card("Contract", cur ? `<div class="tl-big txt">${esc(cur.title)}</div><div class="tl-sub">${esc(cur.state)} · ${tclock(cur.at)}${/accept/i.test(cur.state) ? " · for " + dur(now - cur.at) : ""}</div>
        ${contracts.length > 1 ? `<div class="tl-clist">${contracts.slice(0, 6).map(c => `<div><span>${esc(c.title)}</span><b class="${/complete/i.test(c.state) ? "ok" : /fail|abandon|withdraw/i.test(c.state) ? "bad" : "info"}">${esc(c.state)}</b></div>`).join("")}</div>` : ""}` : `<div class="tl-none">No contracts this session.</div>`,
        {right: cur ? `<span class="tl-tag ${/accept/i.test(cur.state) ? "ok" : ""}">${esc(cur.state.toUpperCase())}</span>` : ""})}
    </div>
    ${journalCard("tall")}
  </div>`;
}

/* ---------- Party (ready for 5.0) ----------
   partyMembers() is where live party data plugs in. Checked 2026-11-26: the telemetry
   schema for 4.10.3 and 5.0 PTU (github.com/SpartanWolf723/sc-telemetry-api) has no
   party or group messages, so for now it is empty unless the layout preview is on. */
function partyMembers(){
  if (!T.preview) return [];
  return [
    {handle: "You", role: "Pilot", ship: "Gladius", health: 96, oxygen: 100, hydration: 71, nutrition: 64, hull: 88, shields: 100, where: "Port Tressler", status: "live"},
    {handle: "Sample-Wingman", role: "Pilot", ship: "Arrow", health: 54, oxygen: 92, hydration: 22, nutrition: 47, hull: 41, shields: 18, where: "Clio orbit", status: "live", alert: "Hull damage"},
    {handle: "Sample-Medic", role: "Crew", ship: "Cutlass Red", health: 100, oxygen: 100, hydration: 80, nutrition: 85, hull: 100, shields: 100, where: "Clio orbit", status: "stale"},
  ];
}
function secParty(){
  const m = partyMembers();
  const mini = (l, p, ic) => `<div class="tl-pm"><span>${ic}</span><i><em class="${tone(p, 40, 20)}" style="width:${clamp(p)}%"></em></i><b>${Math.round(p)}</b><small>${l}</small></div>`;
  return `<div class="tl-party">
    <div class="note-box ${m.length ? "" : "info"}" style="margin:0 0 12px">${T.preview ? "Showing <b>sample members</b> to preview the layout. " : ""}Party telemetry isn't in the game's API yet: neither the 4.10.3 stream nor the 5.0 PTU schema has party or group data. This page is ready for it: each member gets a card like these. <button class="btn ghost sm" data-act="preview" style="margin-left:8px">${T.preview ? "Hide preview" : "Preview layout"}</button></div>
    ${m.length ? `<div class="tl-pgrid">${m.map(x => `<section class="tl-card tl-pcard ${x.status}"><header><span>${esc(x.handle)}</span><span class="tl-tag ${x.status === "live" ? "ok" : "warn"}">${x.status === "live" ? "LIVE" : "NO SIGNAL"}</span></header>
      <div class="tl-body"><div class="tl-id">${ICON.role}<div><b>${esc(x.role)} · ${esc(x.ship)}</b><small>${esc(x.where)}</small></div></div>
      ${mini("Health", x.health, "✚")}${mini("Oxygen", x.oxygen, "O₂")}${mini("Hydration", x.hydration, "💧")}${mini("Nutrition", x.nutrition, "🍴")}${mini("Hull", x.hull, "✈")}${mini("Shields", x.shields, "⛉")}
      ${x.alert ? `<div class="tl-cond warn"><span class="ic">!</span><b>${esc(x.alert)}</b></div>` : ""}</div></section>`).join("")}</div>`
      : UIx.empty("⧉", "No party members", "When the game starts sending party data (expected with 5.0), your party shows up here with health, life support and ship status for each member.")}
  </div>`;
}

/* ---------- views ---------- */
function viewDeck(){
  document.body.classList.toggle("tl-focus", !!App.popped);
  const f = T.state?.frame;
  computeAlerts(f);
  let h = `<div class="tl-deck ${cfg.noFlash || cfg.lowFx ? "noflash" : ""} ${cfg.lowFx ? "lowfx" : ""}" style="zoom:${zoom()}">` + bar();
  if (UI.sec === "session") h += secSession();
  else if (UI.sec === "party") h += secParty();
  else if (!f) h += noFrame();
  else h += ({character: secCharacter, flight: secFlight, systems: secSystems, assists: secAssists, combat: secCombat}[UI.sec] || secCharacter)(f);
  return h + `</div>`;
}
function flatten(v, prefix, out){
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) flatten(x, prefix ? prefix + "." + k : k, out);
  else if (Array.isArray(v)) v.forEach((x, i) => flatten(x, prefix + "." + i, out));
  else out.push([prefix, v]);
  return out;
}
function viewRaw(){
  document.body.classList.remove("tl-focus");
  const f = T.state?.frame;
  let h = UIx.head("Driver's Log · second-screen HUD", "Raw Data");
  if (!f) return h + noFrame();
  const q = UI.rawQ.toLowerCase();
  const rows = flatten(f, "", []).filter(([k]) => !q || k.toLowerCase().includes(q)).sort((a,b) => a[0].localeCompare(b[0]));
  h += `<div class="panel"><div class="toolbar"><div class="search"><input class="inp" placeholder="Filter fields, e.g. fuel" value="${esc(UI.rawQ)}" data-fkey="rawq" data-input="rawQ"></div><span class="muted mono" style="font-size:12px">${rows.length} fields · fields at their default value (0 / false / empty) aren't sent</span></div>
    <div class="tbl-wrap" style="max-height:62vh;overflow:auto"><table class="tbl"><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody>${rows.map(([k,v]) => `<tr><td class="mono" style="font-size:12px">${esc(k)}</td><td class="mono" style="font-size:12px;color:var(--acc2)">${esc(typeof v === "number" ? (Number.isInteger(v) ? v : v.toFixed(3)) : String(v))}</td></tr>`).join("")}</tbody></table></div></div>`;
  return h;
}
/* what Ether Link itself costs while the deck is open, to rule it in or out when the game stutters */
function diag(){
  const s = T.state || {};
  const row = (k, v) => `<tr><td class="muted">${k}</td><td class="mono">${v}</td></tr>`;
  return `<div class="panel-title mt">Ether Link load</div><table class="tbl"><tbody>
    ${row("Stream from the game", s.status === "live" ? `${s.rate || "…"} updates/s · ${big((s.bytes || 0) / 1024)} KB so far` : esc(s.status || "off"))}
    ${row("Deck redraws", `${1000 / pollEvery()}/s at most, only when new data arrives · paused while minimised`)}
    ${row("Average redraw time", T.renderMs == null ? "— (open the deck)" : T.renderMs.toFixed(1) + " ms")}
    ${row("Game.log reader", T.gl?.enabled ? "on · checks for new lines every 0.5 s" : "off")}
  </tbody></table>
  <p class="hint">The app never touches the game process: telemetry is the game's own local API and Game.log is read-only. A redraw time under ~5 ms is negligible. If the game still stutters with the app closed, it isn't Ether Link.</p>`;
}
function viewSetup(){
  document.body.classList.remove("tl-focus");
  let h = UIx.head("Driver's Log · second-screen HUD", "Setup");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Star Citizen 4.10.3 (LIVE): read-only</div>
    <ol class="hint" style="margin-top:0;padding-left:18px;line-height:1.9">
      <li>Open a Command Prompt and run:<br>${UIx.copy("setx GRPC_CLIENT_SERVER_ENABLED true")}</li>
      <li><b>Fully quit the RSI Launcher</b>, including its tray icon, then start it again. The game picks up the setting from the launcher.</li>
      <li>Launch the game and spawn in, then press <b>Connect</b>.</li></ol>
    <div class="panel-title mt">Star Citizen 5.0 (PTU)</div>
    <p class="hint" style="margin-top:0">On in recent PTU builds. If it isn't, add this line to <code>USER.cfg</code> in your PTU folder and restart the game:<br>${UIx.copy("server.game.telemetry.enabled = 1")}<br> 5.0 also adds a list of allowlisted actions. This app only reads that list and never triggers actions.</p>
    <button class="btn sm" data-act="actions">List 5.0 actions</button>
    ${T.actionsErr ? `<div class="note-box bad">${esc(T.actionsErr)}</div>` : ""}
    ${T.actions ? `<div class="tbl-wrap mt" style="max-height:260px;overflow:auto"><table class="tbl"><tbody>${(T.actions.actions || []).map(a => `<tr>${Object.values(a).map(v => `<td class="mono" style="font-size:12px">${esc(String(v))}</td>`).join("")}</tr>`).join("") || `<tr><td class="muted">No actions returned.</td></tr>`}</tbody></table></div>` : ""}
  </div>
  <div class="panel"><div class="panel-title">Connection</div>
    <div class="field"><label>Telemetry address</label><input class="inp" value="${esc(cfg.addr)}" data-addr data-fkey="addr" placeholder="127.0.0.1:2942"></div>
    <label class="opt"><span class="chk"><input type="checkbox" data-auto ${cfg.autoConnect ? "checked" : ""}><span></span></span>Connect automatically when the app starts</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-noflash ${cfg.noFlash ? "checked" : ""}><span></span></span>Don't flash critical values (keep them red, without blinking)</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-lowfx ${cfg.lowFx ? "checked" : ""}><span></span></span>Low-impact mode: update once a second, no glow, animation or blinking</label>
    ${diag()}
    <p class="hint">The game serves telemetry only to programs on the same PC (<code>127.0.0.1:2942</code>), about 14–20 updates per second. It contains no mods or memory reading, just the game's own local API. Session details (location, zones, contracts, server) come from the game's own <code>Game.log</code>, read-only.</p>
    <p class="hint"><b>Stacking screens:</b> the ⧉ button on the deck opens the section you're on in its own window, without the app's menus. Open as many as you like and arrange them across monitors.</p>
    <p class="hint"><b>Small screens and alerts:</b> A− / A+ on the deck scales everything (the main window and pop-outs keep separate sizes). Critical values flash red and warnings turn amber; the strip under the tabs lists them on every tab, and a tab with something critical is marked. Thresholds: health, shields, hull 25 % · oxygen 20 % · hydration, nutrition 15 % · fuel 10 % · radiation 0.5 rad/s · pulse 175 · G-force 80 % of the limit · low altitude with the gear up · any MAJOR warning light.</p>
    <p class="hint"><b>Hyper-hydrating / hyper-metabolic:</b> the API sends the hydration and nutrition gauges but not the effects, so the deck measures how fast they drop. A drain well above your normal rate this session (1.8× or more) is flagged.</p>
    <p class="hint">Field reference: <a href="https://github.com/SpartanWolf723/sc-telemetry-api">sc-telemetry-api</a> · idea credit: <a href="https://github.com/Sokren/sc-telemetry-deck">sc-telemetry-deck</a></p>
  </div></div>`;
  return h;
}

function onClick(e){
  const t = e.target;
  const sb = t.closest("[data-tlsec]"); if (sb) return App.nav("deck:" + sb.dataset.tlsec);
  const zb = t.closest("[data-tlzoom]"); if (zb){ const k = App.popped ? "zoomPop" : "zoom"; cfg[k] = Math.round(Math.max(0.7, Math.min(2, zoom() + 0.1 * +zb.dataset.tlzoom)) * 10) / 10; App.saveSettings(); return App.render(); }
  const hd = t.closest("[data-tlhide]"); if (hd){ T.hidden = T.hidden || new Set(); T.hidden.add(hd.dataset.tlhide); return App.render(); }
  const a = t.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "connect") setEnabled(true);
  if (act === "disconnect") setEnabled(false);
  if (act === "popout") App.popOut("telemetry", "deck:" + UI.sec);
  if (act === "fullscreen"){ if (document.fullscreenElement) document.exitFullscreen?.(); else document.documentElement.requestFullscreen?.().catch(() => {}); }
  if (act === "clearJournal"){ cfg.cleared = Date.now(); App.saveSettings(); App.render(); }
  if (act === "preview"){ T.preview = !T.preview; App.render(); }
  if (act === "actions"){ T.actionsErr = ""; T.actions = null; App.api("/api/telemetry/actions").then(r => { T.actions = r; App.render(); }).catch(err => { T.actionsErr = err.message; App.render(); }); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.addr !== undefined){ cfg.addr = t.value.trim() || "127.0.0.1:2942"; App.saveSettings(); if (T.state?.enabled) setEnabled(true); }
  if (t.dataset.auto !== undefined){ cfg.autoConnect = t.checked; App.saveSettings(); }
  if (t.dataset.noflash !== undefined){ cfg.noFlash = t.checked; App.saveSettings(); }
  if (t.dataset.lowfx !== undefined){ cfg.lowFx = t.checked; App.saveSettings(); if (T.timer) startPolling(); App.render(); }
}
function onInput(e){ if (e.target.dataset.input === "rawQ"){ UI.rawQ = e.target.value; App.queueRender(); } }
/* views are "deck:<section>", "raw" or "setup"; a pop-out window opens on "deck:<section>" */
function onNav(key){
  const m = String(key).match(/^deck(?::(\w+))?$/);
  if (m){ UI.view = "deck"; if (m[1] && SECS.some(s => s[0] === m[1])) UI.sec = m[1]; }
  else if (key === "live"){ UI.view = "deck"; }
  else UI.view = key;
}

App.register({
  id: "telemetry", name: "Telemetry", tagline: "Driver's Log", icon: "⌁", theme: "telemetry", rgb: "255,106,61",
  desc: "Live ship and character status from the game's local telemetry API, as a second-screen deck you can pop out and stack. Party view ready for 5.0.",
  ui: UI, init,
  nav: () => [["Deck"], ...SECS.map(([k, ic, l]) => ["deck:" + k, ic, l]), ["Data"], ["raw", "≡", "Raw Data"], ["setup", "⚙", "Setup Guide"]],
  current: () => UI.view === "deck" ? "deck:" + UI.sec : UI.view,
  onNav,
  render: () => ({deck: viewDeck, raw: viewRaw, setup: viewSetup}[UI.view] || viewDeck)(),
  enter: startPolling, leave: stopPolling,
  onClick, onChange, onInput,
  badge: () => T.state?.status === "live" ? "live" : "",
  sideFoot: () => `GRPC · ${esc(cfg.addr)}<br>GAME.LOG · ${T.gl?.enabled ? "ON" : "OFF"}`,
});
})();

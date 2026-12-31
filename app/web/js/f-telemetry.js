"use strict";
/* Telemetry: live ship and character status from Star Citizen's local telemetry API (gRPC, read in the Go backend),
   shown on the Deck (deck.js): a full-screen terminal with On foot · Flight · Ground · MFD · Fleet tabs. With no game
   running the deck plays a labelled demo (Setup can turn that off). Raw Data and Setup stay normal pages.
   Every tab can be popped out into its own window ("deck:<tab>"); Fleet pops out as its own module.
   Session details (location, zones, contracts) come from Game.log through /api/gamelog.
   Hydration and nutrition drain rates are measured from the stream itself (the API sends the gauges, not the effects):
   a drain well above this session's normal rate is flagged as hyper-hydrating / hyper-metabolic. */
(() => {
const TABS = ["custom", "foot", "flight", "ground", "mfd", "party", "fleet"];
const UI = {view: "deck", rawQ: ""};
const T = {state: null, timer: null, actions: null, actionsErr: "", gl: null, glAt: 0, build: null, buildAsked: false, preview: false};
const H = {thirst: [], hunger: [], hr: [], rates: {thirst: [], hunger: []}, rateAt: {thirst: 0, hunger: 0}, maxSpeed: 0, lastFrame: null};
let cfg;

function init(){
  cfg = App.sec("telemetry");
  cfg.addr = cfg.addr || "127.0.0.1:2942";
  cfg.cleared = cfg.cleared || 0;
  if (cfg.autoConnect === undefined) cfg.autoConnect = true;   // on out of the box (KinaImma 12-18): connects as soon as the game serves telemetry
  if (cfg.autoConnect && App.desktop) App.api("/api/telemetry/config", {json: {enabled: true, addr: cfg.addr, passphrase: cfg.passphrase || ""}}).then(s => T.state = s).catch(() => {});
  setInterval(() => { if (App.cur?.id !== "telemetry") poll(true); }, 5000);
}
async function poll(bg){
  if (!App.desktop) return;
  if (T.busy) return;                      // never stack requests if one is slow
  T.busy = true;
  try { T.state = await App.api("/api/telemetry/state", {timeout: 5000}); T.okAt = Date.now(); T.fails = 0; } catch(e){ pollFailed(); return; } finally { T.busy = false; }
  track(T.state?.frame);
  if (!bg && Date.now() - T.glAt > 2000){ T.glAt = Date.now(); const sent = Date.now(); App.api("/api/gamelog").then(r => {
    // a quick read that came back after this one was asked for is newer: its gear stays (else a draw could flicker back)
    if (r?.state && T.fq && T.fq.got > sent){ r.state.gear = T.fq.gear; r.state.inj = T.fq.inj || r.state.inj; }
    T.gl = r; }).catch(() => {}); }
  if (!bg && Date.now() - (T.setupAt || 0) > 10000){ T.setupAt = Date.now(); fetchSetup(); }
  if (!bg && UI.view === "raw" && App.cur?.id === "telemetry" && Date.now() - (T.ttAt || 0) > 900){ T.ttAt = Date.now(); fetchTests(); }
  if (bg || document.hidden) return;
  if (App.cur?.id === "telemetry" && (UI.view === "raw" || UI.view === "setup" || UI.view === "tsetup")){   // setup too: Connect showed "connecting" until reopened
    const s = T.state || {}, key = [s.frames, s.status, s.enabled, teleStatus().kind, UI.view === "raw" ? Math.floor(Date.now() / 1000) : ""].join("|");
    if (key === T.lastKey) return; T.lastKey = key;
    if (UI.view === "raw" && rawLive()) return;
    const ae = document.activeElement;
    if (ae && App.main.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName) && ae.dataset.fkey !== "rawq") return;
    App.render(true);
  }
}
/* Ether Link itself didn't answer (stress test 12-20: the last answer, "live", stayed on screen): after 3 misses or 3 s the
   frame shows as stale, after 15 s it's dropped */
function pollFailed(){
  T.fails = (T.fails || 0) + 1;
  const s = T.state, quiet = Date.now() - (T.okAt || 0); if (!s) return;
  if (quiet > 15000 && s.frame) T.state = {...s, status: "error", error: "Ether Link isn't answering", frame: null};
  else if ((T.fails >= 3 || quiet > 3000) && s.status === "live") T.state = {...s, status: "stale"};
}
/* the API poll: fast while the game streams (the deck shows hits as they land), slow otherwise, and once a second while the
   window is hidden or minimized (nothing is drawn then; the fleet still gets your status) */
const pollEvery = () => cfg.lowFx || document.hidden ? 1000 : T.state?.status === "live" ? 150 : 1000;
function startPolling(){
  stopPolling(); poll(); if (!T.setup) fetchSetup();
  const again = () => { T.timer = setTimeout(() => { poll(); again(); }, pollEvery()); }; again();
  if (App.desktop) App.api("/api/gamelog", {json: {enabled: true, user: "telemetry"}}).catch(() => {});
  if (App.desktop && !T.buildAsked){ T.buildAsked = true; App.api("/api/game/build").then(r => { T.build = r; }).catch(() => {}); }
}
function stopPolling(){ clearTimeout(T.timer); T.timer = null; }
/* ---------- the deck ---------- */
let deckTimer = null, deckOwner = null;
function deckCtx(){
  const s = T.state || {}, f = s.status === "live" || s.status === "stale" ? s.frame : null;
  computeAlerts(f);
  return {frame: f, state: s, gl: T.gl, alerts: T.alerts || [], cfg};
}
function deckTick(){ if (!document.body.classList.contains("dk-on") || document.hidden) return; footQuick(); try { Deck.show(deckCtx()); } catch(e){ console.error(e); } }
/* (12-27) the figure on screen: its gear and injuries read four times a second (the full Game.log state every 2 s left a
   draw or holster up to 2.5 s behind the game) */
function footQuick(){
  if (!App.desktop || !Deck.footOn || T.fqBusy || Date.now() - (T.fqAt || 0) < 250 || !T.gl?.state) return;
  T.fqAt = Date.now(); T.fqBusy = true;
  App.api("/api/gamelog?part=foot", {timeout: 3000}).then(r => { if (r && "gear" in r && T.gl?.state){ T.fq = {got: Date.now(), gear: r.gear || {}, inj: r.inj};
      T.gl.state.gear = T.fq.gear; T.gl.state.inj = r.inj || T.gl.state.inj; if (r.diedAt) T.gl.state.diedAt = r.diedAt; } })
    .catch(() => {}).finally(() => { T.fqBusy = false; });
}
/* show the deck for a feature (telemetry, or fleet with its tab): returns the placeholder for App.main */
function showDeck(owner, tab){
  if (tab) Deck.tab = tab;
  deckOwner = owner;
  if (!T.timer) startPolling();
  clearInterval(deckTimer); deckTimer = setInterval(deckTick, cfg.lowFx ? 1000 : 120);
  Deck.show(deckCtx()); Deck.refreshFleet();
  return `<div class="dk-placeholder"></div>`;
}
function hideDeck(owner){
  if (owner && deckOwner !== owner) return;
  clearInterval(deckTimer); deckTimer = null; Deck.hide(); deckOwner = null;
  if (App.cur?.id !== "telemetry") stopPolling();
}
function closeDeck(){
  if (App.popped) return window.close();
  if (history.state?.prev) return history.back();
  App.switchTo(App.byId.shipyard ? "shipyard" : "home");   // Interlink Portable: its home screen
}
/* Connect / Disconnect (keepAuto: a new passphrase or address, which leaves "connect at start" as it is). One call at a
   time: clicks while one is out are sent once it's back, the last one winning (stress test 12-20) */
async function setEnabled(on, keepAuto){
  if (!keepAuto){ cfg.autoConnect = on; App.saveSettings(); }
  T.want = on; T.cfgSeq = (T.cfgSeq || 0) + 1;
  if (T.cfgBusy) return;
  T.cfgBusy = true;
  try {
    for (let sent = 0; sent !== T.cfgSeq; ){ sent = T.cfgSeq;
      try { T.state = await App.api("/api/telemetry/config", {json: {enabled: T.want, addr: cfg.addr, passphrase: cfg.passphrase || ""}}); } catch(e){ App.toast(e.message, true); } }
  } finally { T.cfgBusy = false; }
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


function viewDeck(){
  const tab = UI.tabNext; UI.tabNext = null;
  return showDeck("telemetry", tab);
}
function flatten(v, prefix, out){
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, x] of Object.entries(v)) flatten(x, prefix ? prefix + "." + k : k, out);
  else if (Array.isArray(v)) v.forEach((x, i) => flatten(x, prefix + "." + i, out));
  else out.push([prefix, v]);
  return out;
}
/* Raw data: drawn once, then only its live parts are swapped (rawLive), so buttons don't flash under the mouse and the
   tables keep their scroll (12-19 fix: the whole page used to be redrawn every second). */
function rawRows(){
  const f = T.state?.frame;
  if (!f) return {n: 0, html: ""};
  const q = UI.rawQ.toLowerCase();
  const rows = flatten(f, "", []).filter(([k]) => !q || k.toLowerCase().includes(q)).sort((a,b) => a[0].localeCompare(b[0]));
  return {n: rows.length, html: rows.map(([k,v]) => `<tr><td class="mono" style="font-size:12px">${esc(k)}</td><td class="mono" style="font-size:12px;color:var(--acc2)">${esc(typeof v === "number" ? (Number.isInteger(v) ? v : v.toFixed(3)) : String(v))}</td></tr>`).join("")};
}
function rawFields(){
  if (!T.state?.frame) return UIx.empty("⌁", T.state?.enabled ? "Waiting for the game" : "Not connected", "");
  const r = rawRows();
  return `<div class="panel"><div class="toolbar"><div class="search"><input class="inp" placeholder="Filter fields, e.g. fuel" value="${esc(UI.rawQ)}" data-fkey="rawq" data-input="rawQ"></div><span class="muted mono" style="font-size:12px"><span id="rawN">${r.n}</span> fields · fields at their default value (0 / false / empty) aren't sent</span></div>
    <div class="tbl-wrap" style="max-height:62vh;overflow:auto" data-keepscroll="rawtbl"><table class="tbl"><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody id="rawBody">${r.html}</tbody></table></div></div>`;
}
function viewRaw(){
  hideDeck();
  return UIx.head("Interlink", "Raw data") + testsPanel() + `<div id="rawFields" data-live="${T.state?.frame ? 1 : 0}">${rawFields()}</div>`;
}
/* Test tools (test build, 12-19): the lights test through the game's telemetry API, a telemetry recording to a file,
   and the game's list of actions. Only v_lights can be sent from here (teletools.go). */
function fetchTests(){ return App.api("/api/telemetry/test").then(r => { T.tt = r; if (App.cur?.id === "telemetry" && UI.view === "raw") rawLive(); }).catch(() => {}); }
const clock = ms => new Date(ms).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"});
const mmss = s => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const onOff = v => v === true ? "On" : v === false ? "Off" : "—";
function ttBtns(busy){
  return `<button class="btn sm" data-act="ttnow" ${busy ? "disabled" : ""}>Toggle lights now</button><button class="btn ghost sm" data-act="ttlater" ${busy ? "disabled" : ""}>Toggle lights in 5 seconds</button>`;
}
function ttTests(tests){
  if (!tests.length) return "";
  const answer = x => x.pending ? `<span class="muted">${x.delayMs ? "Waiting…" : "Sending…"}</span>`
    : x.error ? `<span class="tt-bad">${esc(x.error)}</span>`
    : `<span class="${x.status === "OK" ? "tt-ok" : "tt-bad"}">${esc(x.status)}</span>${x.message ? ` <span class="muted">${esc(x.message)}</span>` : ""} <span class="muted">· ${x.ms} ms</span>`;
  const rows = tests.map(x => `<tr><td class="mono">${clock(x.at)}</td><td>${x.delayMs ? "After " + x.delayMs / 1000 + " s" : "Now"}</td>
    <td>${x.pending ? "" : `${esc(x.front)}${x.gameFront ? ` <span class="tt-ok">(the game)</span>` : ""}`}</td><td>${answer(x)}</td>
    <td>${x.pending ? "" : `${onOff(x.before)} → <b class="${x.before !== x.after ? "tt-ok" : ""}">${onOff(x.after)}</b>`}</td></tr>`).join("");
  return `<div class="tbl-wrap mt"><table class="tbl tt-tbl"><thead><tr><th>Time</th><th>Sent</th><th>Active window</th><th>Game's answer</th><th>Lights</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function ttRecBtn(rec){ return rec.on ? `<button class="btn warn sm" data-act="recstop">Stop recording</button>` : `<button class="btn sm" data-act="recstart">Start recording</button>`; }
function ttRecLine(rec){
  return (rec.file ? `<div class="mono muted" style="font-size:12px;margin-top:8px">${rec.on ? `<span class="tt-rec">● REC</span> ${mmss(rec.secs || 0)} · ` : rec.ended === "limit" ? "Stopped at the limit · " : "Saved · "}${(rec.lines || 0).toLocaleString()} changes · ${esc(rec.file)}</div>` : "")
    + (rec.folder ? `<div class="mono muted" style="font-size:11px;margin-top:6px;word-break:break-all">${esc(rec.folder)}</div>` : "")
    + (T.recErr ? `<div class="note-box bad">${esc(T.recErr)}</div>` : "");
}
function ttActs(){
  const acts = T.actions?.actions || [], cats = {};
  acts.forEach(a => { const c = a.category || "Other"; (cats[c] ||= []).push(a); });
  return `<div class="toolbar"><button class="btn ghost sm" data-act="actions">${T.actions ? "Refresh the list" : "List the actions"}</button>${T.actions ? `<span class="muted mono" style="font-size:12px">${acts.length} actions</span>` : ""}</div>
    ${T.actionsErr ? `<div class="note-box bad">${esc(T.actionsErr)}</div>` : ""}
    ${T.actions ? `<div class="tbl-wrap mt" style="max-height:190px;overflow:auto" data-keepscroll="ttacts"><table class="tbl tt-tbl"><thead><tr><th>Action</th><th>Category</th><th>Hold</th></tr></thead><tbody>${Object.keys(cats).sort().flatMap(c => cats[c].sort((a, b) => a.action_name.localeCompare(b.action_name)).map(a => `<tr><td class="mono">${esc(a.action_name)}</td><td>${esc(c)}</td><td>${a.holdable ? "Yes" : ""}</td></tr>`)).join("") || `<tr><td class="muted" colspan="3">The game returned no actions.</td></tr>`}</tbody></table></div>` : ""}`;
}
/* the live parts: [element id, html]; each is replaced only when its html changed */
function rawParts(){
  const tt = T.tt || {}, tests = tt.tests || [], busy = tests.some(x => x.pending);
  return [["ttBtns", ttBtns(busy)], ["ttTests", ttTests(tests)], ["ttRecBtn", ttRecBtn(tt.record || {})], ["ttRecLine", ttRecLine(tt.record || {})], ["ttActs", ttActs()]];
}
function rawLive(){
  const box = document.getElementById("rawFields");
  if (!box) return false;
  if (box.dataset.live !== (T.state?.frame ? "1" : "0")) return false;   // connected or disconnected: draw the page again
  for (const [id, html] of rawParts()){ const el = document.getElementById(id); if (el && el.dataset.h !== html){ el.innerHTML = html; el.dataset.h = html; } }
  if (T.state?.frame){
    const r = rawRows(), body = document.getElementById("rawBody");
    if (body && body.dataset.h !== r.html){ body.innerHTML = r.html; body.dataset.h = r.html; }
    const n = document.getElementById("rawN"); if (n && n.textContent !== String(r.n)) n.textContent = r.n;
  }
  return true;
}
function testsPanel(){
  const p = Object.fromEntries(rawParts()), part = (id, cls = "") => `<div id="${id}"${cls} data-h="${esc(p[id])}">${p[id]}</div>`;
  return `<div class="tt-grid">
  <div class="panel"><div class="panel-title">Lights test <span class="chip static">Test</span></div>
    <p class="hint">Switches your ship's lights through telemetry, to check game actions work. Sit in a ship first. ${UIx.help("In the game, Options › Comms, FOIP, VR & Head Tracking › Game Telemetry Actions must be set to Yes. Only the lights can be switched from here.")}</p>
    <div class="toolbar">${part("ttBtns", ' class="tt-inl"')}${UIx.help("Click the second button, then click into the game: it checks it works with the game in front.")}</div>
    ${part("ttTests")}</div>
  ${App.debugTools() ? `<div class="panel"><div class="panel-title">Telemetry recording <span class="dbg-tag" title="Test builds only">Debug</span></div>
    <p class="hint">Saves the telemetry stream to a file on this PC, for debugging. ${UIx.help("Stops by itself after 30 minutes or 50 MB. Each recording is a new file in the telemetry-recordings folder of Ether Link's data folder. Nothing is sent anywhere.")}</p>
    ${part("ttRecBtn")}${part("ttRecLine")}</div>` : ""}
  <div class="panel"><div class="panel-title">Game actions</div>
    <p class="hint">The actions your game build takes through telemetry. Reading the list sends nothing.</p>
    ${part("ttActs")}</div>
  </div>`;
}
/* what Ether Link itself costs while the deck is open, to rule it in or out when the game stutters */
function diag(){
  const s = T.state || {};
  const row = (k, v) => `<tr><td class="muted">${k}</td><td class="mono">${v}</td></tr>`;
  return `<table class="tbl"><tbody>
    ${row("Stream from the game", s.status === "live" ? `${s.rate || "…"} updates/s · ${big((s.bytes || 0) / 1024)} KB so far` : esc(s.status || "off"))}
    ${row("Interlink", `${cfg.lowFx ? "once a second" : "about 8 times a second"} · paused while minimized`)}
    ${row("Game.log reader", T.gl?.enabled ? "on · every 0.5 s" : "off")}
  </tbody></table>`;
}
function fetchSetup(){ return App.api("/api/telemetry/setup").then(r => { T.setup = r; }).catch(() => {}); }
/* One answer to "why isn't Interlink showing my data?", used by Settings, Telemetry setup and the deck's notice (12-18). */
function teleStatus(){
  const s = T.state || {}, su = T.setup, cur = su?.current;
  if (s.status === "live") return {kind: "live", title: "Telemetry connected", text: ""};
  if (s.enabled && s.errorCode === "auth") return {kind: "setup", title: "Telemetry passphrase doesn't match",
    text: "Copy it from Options › Comms, FOIP, VR & Head Tracking › Game Telemetry Passphrase in the game, and paste it in Interlink › Settings."};
  if (s.enabled && s.errorCode === "nopass") return {kind: "setup", title: "Game Telemetry is off in the game",
    text: "Turn on Game Telemetry in Options › Comms, FOIP, VR & Head Tracking."};
  if (su?.found && cur && !cur.done) return {kind: "setup", title: "Telemetry setup is not completed",
    text: "Interlink is showing demo data. Turn on Game Telemetry in the game's options to connect it."};
  if (s.enabled) return {kind: "waiting", title: "Telemetry is set up but not connected",
    text: "Start Star Citizen and load in."};
  if (su?.found) return {kind: "off", title: "Telemetry is set up but not connected", text: "Press Connect to start reading telemetry."};
  return {kind: "off", title: "Telemetry is not connected", text: "Interlink is showing demo data until Star Citizen is connected."};
}
/* for other apps (Fleet, Item Finder, Radio, Star Map): the live frame, and where you are from the game itself (5.0) */
function liveFrame(){ const s = T.state || {}; return (s.status === "live" || s.status === "stale") && s.frame ? s.frame : null; }
/* where you are, from a frame's actor.state.location. display_name is in the player's game language; id is the game's
   own record name. The system is matched on either, so a translated game still reads "Stanton", "Pyro" or "Nyx". */
const SYSTEMS = ["Stanton", "Pyro", "Nyx"];
/* (12-31) the jump tunnel from the game itself (KinaImma's Nyx → Pyro recording): at a jump gate, in navigation mode and
   not in quantum travel, the quantum fuel drains; the system changes the moment the tunnel ends. Game.log only goes
   quiet, ~40 s before the tunnel starts. */
const TUN = {fuel: null, drainAt: 0, on: false, sys: "", offAt: -1e12};
function tunnelOf(fr, sysId, ids){
  const vs = fr?.vehicle?.state, qf = +vs?.flight?.instruments?.quantum_fuel, qts = String(vs?.quantum_travel?.state || ""), now = Date.now();
  if (Number.isFinite(qf)){ if (TUN.fuel != null && qf < TUN.fuel - 1e-6) TUN.drainAt = now; TUN.fuel = qf; }
  const nav = vs?.master_mode?.mode === "VEHICLE_MASTER_MODE_NAVIGATION", qt = qts === "QUANTUM_TRAVEL_STATE_TRAVELING";
  // (not again for a minute after one: the fuel's last drop arrives just after the far side)
  if (!TUN.on && nav && !qt && now - TUN.drainAt < 4000 && now - TUN.offAt > 60000 && ids.some(id => /^RR_JP_/i.test(id))){ TUN.on = true; TUN.sys = sysId; }
  else if (TUN.on && (sysId !== TUN.sys || qt || !vs || now - TUN.drainAt > 10000)){ TUN.on = false; TUN.offAt = now; }
  return TUN.on;
}
function whereOf(fr){
  const gs = fr?.game?.state;
  if (gs && gs !== "GAME_STATE_IN_GAME") return null;   // main menu or loading: the last location isn't where you are
  const loc = fr?.actor?.state?.location, hier = (loc?.hierarchy || []).filter(x => x && (x.display_name || x.id));
  if (!hier.length) return null;
  const path = hier.map(x => x.display_name || x.id), ids = hier.map(x => x.id || "");
  const known = SYSTEMS.find(n => [hier[0].display_name, hier[0].id].some(v => new RegExp(n, "i").test(v || "")));
  return {system: known || path[0].replace(/\s+system$/i, ""), knownSystem: !!known, path: [known || path[0], ...path.slice(1)], ids,
    armistice: !!loc.armistice_zone, jurisdiction: loc.jurisdiction?.display_name || "", tunnel: tunnelOf(fr, ids[0], ids), vehicle: !!fr?.vehicle?.state};
}
function liveWhere(){ return whereOf(liveFrame()); }
/* the status box: Settings and Telemetry setup (full), the deck (a strip) */
function statusBox(page){
  const st = teleStatus(), s = T.state || {};
  // players who are set up can close it; it still shows whenever something needs attention (and during the tutorial)
  if (st.kind === "live" && cfg.hideLiveBox && !window.Tour?.active) return "";
  const btns = st.kind === "live" ? `<button class="btn ghost sm" data-act="disconnect">Disconnect</button><button class="fa tl-x" data-act="hidebox" title="Close. Turn it back on in Settings.">✕</button>`
    : (page !== "tsetup" ? `<button class="btn ${st.kind === "setup" ? "primary" : "ghost"} sm" data-nav-go="tsetup">Telemetry setup</button>` : "")
      + (st.kind === "off" ? `<button class="btn primary sm" data-act="connect" ${App.desktop ? "" : "disabled"}>Connect</button>` : "")
      + (st.kind === "waiting" ? `<button class="btn ghost sm" data-act="disconnect">Stop</button>` : "");
  return `<div class="tl-box k-${st.kind}"><i></i><div><b>${esc(st.title)}</b>${st.text ? `<span>${esc(st.text)}</span>` : st.kind === "live" && s.rate ? `<span>${s.rate} updates per second</span>` : ""}</div><div class="tl-box-b">${btns}</div></div>`;
}
/* the telemetry passphrase (Star Citizen 5.0): found in the game's files, or typed here. Kept on this PC only. */
function passRow(){
  const s = T.state || {}, src = cfg.passphrase ? "manual" : s.passSource;
  const where = {manual: "Using the passphrase you entered", profile: "Found in your game profile", usercfg: "Found in USER.cfg"}[src] || "Not found yet";
  return `<div class="field mt"><label>Telemetry passphrase ${UIx.help("Ether Link reads it from your game profile, so you usually don't need it. If it doesn't match, copy it in game (Options › Comms, FOIP, VR &amp; Head Tracking › Game Telemetry Passphrase) and paste it here. It stays on this PC.")}</label>
    <div class="muted" style="font-size:13px;margin:0 0 6px">${esc(where)}</div>
    <div style="display:flex;gap:8px"><input class="inp" type="password" autocomplete="off" style="flex:1" placeholder="Paste the passphrase from the game" value="${esc(cfg.passphrase || "")}" data-pass data-fkey="pass">
      ${cfg.passphrase ? `<button class="btn ghost sm" data-act="passclear">Clear</button>` : ""}</div></div>`;
}
/* which of Interlink's tabs show, in your order (also changed by dragging tabs and ✕ in Interlink's edit mode) */
const TAB_NAMES = [["custom", "Custom"], ["foot", "On foot"], ["flight", "Flight"], ["ground", "Ground"], ["mfd", "MFD"], ["party", "Party"], ["fleet", "Fleet"]];
function tabsPanel(){
  const o = cfg.tabs?.order || [], all = TAB_NAMES.map(t => t[0]), hid = cfg.tabs?.hidden || [];
  const order = [...o.filter(k => all.includes(k)), ...all.filter(k => !o.includes(k))], name = Object.fromEntries(TAB_NAMES);
  const shown = order.filter(k => !hid.includes(k)).length;
  return `<div class="panel mt"><div class="panel-title">Tabs ${UIx.help("To change the order, press ✎ in Interlink and drag the tabs. ✕ on a tab hides it too.")}</div>
    <div style="display:flex;flex-wrap:wrap;gap:4px 22px">${order.map(k => `<label class="opt"><span class="chk"><input type="checkbox" data-tabvis="${k}" ${hid.includes(k) ? "" : "checked"} ${!hid.includes(k) && shown <= 1 ? "disabled" : ""}><span></span></span>${name[k]}</label>`).join("")}</div>
    ${o.length || hid.length ? `<div class="toolbar" style="margin:8px 0 0"><button class="btn ghost sm" data-act="tabsreset">Reset tabs</button></div>` : ""}</div>`;
}
/* which chip draws the holograms: the graphics card's name, or a warning when the 3D views fell back to the CPU */
function gpuRow(){
  const g = App.gpu();
  return g.software ? `<div class="note-box bad" style="margin:8px 0"><b>3D views are drawn on the CPU</b> (${esc(g.name)}), so holograms are slow. ${App.settings.app?.gpu === "off" ? "Turn on hardware acceleration in Systems › Settings & Files and restart." : "Update your graphics driver, then restart Ether Link."}</div>`
    : `<div class="kv" style="margin:8px 0"><b>3D views</b><span class="mono" style="color:var(--ok,#5fe39a)">● ${esc(g.name)}</span></div>`;
}
/* ⚙ Settings */
function viewSetup(){
  hideDeck();
  let h = UIx.head("Interlink", "Settings");
  h += statusBox("setup");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">General</div>
    <label class="opt"><span class="chk"><input type="checkbox" data-auto ${cfg.autoConnect ? "checked" : ""}><span></span></span>Connect to telemetry when Ether Link starts</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-demo ${cfg.demo !== false ? "checked" : ""}><span></span></span>Show demo data when telemetry isn't connected ${UIx.help("Demo data is labeled DEMO and is never shared with a fleet.")}</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-shipsw ${cfg.actions !== false ? "checked" : ""}><span></span></span>Let Interlink switch ship systems ${UIx.help("Power, NAV/SCM, gear, lights, flight assists, doors and flight ready, on the Flight tab. Sent as the game's own actions, not key presses. Needs Game Telemetry Actions set to Yes in game.")}</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-noflash ${cfg.noFlash ? "checked" : ""}><span></span></span>Don't flash warnings</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-lowfx ${cfg.lowFx ? "checked" : ""}><span></span></span>Low-impact mode ${UIx.help("Updates once per second and turns off glow and animation. Recommended for slower PCs.")}</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-pspin ${cfg.partySpin ? "checked" : ""}><span></span></span>Spin the holograms on Party cards ${UIx.help("Each card's ship or player turns slowly. Uses more of your graphics card than the still pictures.")}</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-livebox ${cfg.hideLiveBox ? "" : "checked"}><span></span></span>Show the telemetry status box when connected ${UIx.help("When telemetry isn't connected, the box always shows so you can see what's wrong.")}</label>
    ${passRow()}</div>
  <div class="panel"><div class="panel-title">Advanced</div>
    <div class="field"><label>Telemetry address</label><input class="inp" value="${esc(cfg.addr)}" data-addr data-fkey="addr" placeholder="127.0.0.1:2942"></div>
    ${diag()}
    ${gpuRow()}
    <div class="toolbar" style="margin:10px 0 0"><button class="btn ghost sm" data-nav-go="raw">Raw data</button><button class="btn ghost sm" data-act="actions">List 5.0 actions</button></div>
    ${T.actionsErr ? `<div class="note-box bad">${esc(T.actionsErr)}</div>` : ""}
    ${T.actions ? `<div class="tbl-wrap mt" style="max-height:260px;overflow:auto"><table class="tbl"><tbody>${(T.actions.actions || []).map(a => `<tr>${Object.values(a).map(v => `<td class="mono" style="font-size:12px">${esc(String(v))}</td>`).join("")}</tr>`).join("") || `<tr><td class="muted">No actions returned.</td></tr>`}</tbody></table></div>` : ""}
  </div></div>`;
  h += tabsPanel();
  return h;
}
/* Telemetry setup: the steps for the player's game version, with ✓ where Ether Link can see they're done */
function viewTeleSetup(){
  hideDeck();
  const su = T.setup || {}, ucfg = su.current;          // the install Ether Link uses
  const tick = c => c ? (c.done ? `<span class="tl-done">✓ Done</span>` : `<span class="tl-todo">Not done</span>`) : "";
  let h = UIx.head("Interlink", "Telemetry setup");
  h += statusBox("tsetup");
  h += `<div class="panel tl-steps"><div class="panel-title">Turn on telemetry</div>
      <ol class="tl-ol">
        <li>In the game, open <b>Options › Comms, FOIP, VR &amp; Head Tracking</b> and set <b>Game Telemetry</b> to <b>Yes</b>. ${tick(ucfg)} ${UIx.help(`Or add this line to USER.cfg in your game folder${ucfg ? ` (${esc(ucfg.path)})` : ""}: server.game.telemetry.enabled = 1`)}</li>
        <li>Ether Link reads the telemetry passphrase from your game profile. ${ucfg ? (ucfg.hasPass ? `<span class="tl-done">✓ Found</span>` : `<span class="tl-todo">Not found yet</span>`) : ""} ${UIx.help("If Interlink says the passphrase doesn't match, copy Game Telemetry Passphrase from the same list into Interlink › Settings.")}</li>
        <li>For the switches on Interlink's Flight tab and for Phone link: set <b>Game Telemetry Actions</b> to <b>Yes</b>.</li></ol></div>
  <p class="hint">Ether Link only reads telemetry and doesn't change any game files.</p>`;
  return h;
}
/* Help (? in Interlink's header): what used to be paragraphs on the setup page, as short reference. */
function viewHelp(){
  hideDeck();
  const row = (k, v) => `<div class="tl-hrow"><b>${k}</b><span>${v}</span></div>`;
  return UIx.head("Interlink", "Help") + `<div class="grid2">
    <div class="panel"><div class="panel-title">The tabs</div>
      ${row("Custom", "Your own tab, built from panels on any tab")}
      ${row("On foot", "Health, vitals, suit and surroundings")}
      ${row("Flight", "Your ship: speed, fuel, quantum, weapons")}
      ${row("Ground", "Ground vehicles")}
      ${row("MFD", "Ship screens: shields, power, systems")}
      ${row("Party", "Status of everyone in your fleet")}
      ${row("Fleet", "Host or join a fleet with friends")}
      ${row("Auto", "Switches tabs to match your seat")}
      ${row("You ▾", "View a crewmate's readouts")}
      ${row("⧉", "Open the tab in its own window")}
      ${row("✎", "Edit layout: move, resize, hide or add panels, and arrange tabs")}</div>
    <div class="panel"><div class="panel-title">Warnings</div>
      <p class="hint" style="margin-top:0">Danger flashes red, caution shows amber. The bottom bar shows the worst one.</p>
      ${row("Health, shields, hull", "25 %")}${row("Oxygen", "20 %")}${row("Hydration, nutrition", "15 %")}${row("Fuel", "10 %")}
      ${row("Radiation", "0.5 rad/s")}${row("Pulse", "175")}${row("G-force", "80 % of your limit")}${row("Altitude", "low with gear up")}
      ${row("Fast drain", "Hydration or nutrition dropping 1.8× faster than normal")}
      <div class="panel-title mt">Read-only</div>
      <p class="hint" style="margin-top:0">Interlink only reads Star Citizen's telemetry and Game.log. It doesn't use mods or read game memory.</p>
      <p class="hint">Thanks: <a href="https://github.com/SpartanWolf723/sc-telemetry-api">sc-telemetry-api</a> · <a href="https://github.com/Sokren/sc-telemetry-deck">sc-telemetry-deck</a></p></div>
  </div>`;
}

function onClick(e){
  const t = e.target;
  const ng = t.closest("[data-nav-go]"); if (ng){ App.nav(ng.dataset.navGo); return; }
  const a = t.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "connect") setEnabled(true);
  if (act === "disconnect") setEnabled(false);
  if (act === "hidebox"){ cfg.hideLiveBox = true; App.saveSettings(); App.render(); }
  if (act === "tabsreset"){ delete cfg.tabs; App.saveSettings(); App.render(); }
  if (act === "passclear"){ cfg.passphrase = ""; App.saveSettings(); setEnabled(!!T.state?.enabled, true); }
  if (act === "ttnow" || act === "ttlater") App.api("/api/telemetry/test", {json: {name: "v_lights", delayMs: act === "ttlater" ? 5000 : 0}}).then(r => { T.tt = r; App.render(); }).catch(err => { App.toast(err.message, true); });
  if (act === "recstart" || act === "recstop"){ T.recErr = ""; App.api("/api/telemetry/record", {json: {on: act === "recstart"}}).then(r => { T.tt = {...(T.tt || {}), record: r}; App.render(); }).catch(err => { T.recErr = err.message; App.render(); }); }
  if (act === "actions"){ T.actionsErr = ""; T.actions = null; App.api("/api/telemetry/actions").then(r => { T.actions = r; App.render(); }).catch(err => { T.actionsErr = err.message; App.render(); }); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.addr !== undefined){ cfg.addr = t.value.trim() || "127.0.0.1:2942"; App.saveSettings(); if (T.state?.enabled) setEnabled(true, true); }
  if (t.dataset.auto !== undefined){ cfg.autoConnect = t.checked; App.saveSettings(); }
  if (t.dataset.tabvis !== undefined){ const T = (cfg.tabs ||= {}), k = t.dataset.tabvis;
    T.hidden = t.checked ? (T.hidden || []).filter(x => x !== k) : [...new Set([...(T.hidden || []), k])]; App.saveSettings(); App.render(); }
  if (t.dataset.livebox !== undefined){ cfg.hideLiveBox = !t.checked; App.saveSettings(); App.render(); }
  if (t.dataset.pass !== undefined){ cfg.passphrase = t.value.trim(); App.saveSettings(); setEnabled(true, true); }
  if (t.dataset.noflash !== undefined){ cfg.noFlash = t.checked; App.saveSettings(); }
  if (t.dataset.shipsw !== undefined){ cfg.actions = t.checked; App.saveSettings(); }
  if (t.dataset.demo !== undefined){ cfg.demo = t.checked; App.saveSettings(); }
  if (t.dataset.pspin !== undefined){ cfg.partySpin = t.checked; App.saveSettings(); }
  if (t.dataset.lowfx !== undefined){ cfg.lowFx = t.checked; App.saveSettings(); App.render(); }
}
function onInput(e){ if (e.target.dataset.input === "rawQ"){ UI.rawQ = e.target.value; App.queueRender(); } }
/* views are "deck", "deck:<tab>", "raw" or "setup"; a pop-out window opens on "deck:<tab>" */
function onNav(key){
  const m = String(key).match(/^deck(?::(\w+))?$/);
  if (m){ UI.view = "deck"; if (m[1] && TABS.includes(m[1])){ UI.tabNext = m[1]; cfg.tab = m[1]; if (!["fleet", "mfd", "party", "custom"].includes(m[1])) cfg.autoTab = false; } }
  else if (key === "live" || /^deck:/.test(key)){ UI.view = "deck"; }
  else UI.view = key;
}

App.register({
  id: "telemetry", name: "Interlink", tagline: "Ship, crew & fleet", icon: "⌁", theme: "fleet", rgb: "95,227,255",
  desc: "Your link to your ship, your character and your wing: live status from the game's local telemetry API on one full-screen terminal (on foot, flight, ground, MFD) plus Fleet, shared with friends. Demo when the game isn't running.",
  ui: UI, init,
  nav: () => [["Interlink"], ...(App.desktop && window.FN ? [["fnav", "◎", "FrontierNav"]] : []), ["deck", "◫", "Interlink"], ["setup", "⚙", "Settings"], ["tsetup", "⌁", "Telemetry setup"], ["help", "?", "Help"], ["raw", "≡", "Raw data"]],
  current: () => UI.view,
  // (12-24) on any page but the deck: a plain way back, at the top of the menu. homeView: the taskbar's Interlink button goes here too
  navTop: k => k !== "deck" ? `<button class="nav-back" data-nav="deck"><span class="ic">◂</span>Back to Interlink</button>` : "",
  homeView: "deck",
  onNav,
  render: () => ({deck: viewDeck, raw: viewRaw, setup: viewSetup, tsetup: viewTeleSetup, help: viewHelp, fnav: () => { hideDeck(); return window.FN.page(); }}[UI.view] || viewDeck)(),
  enter: startPolling, leave: () => { hideDeck(); stopPolling(); },
  onClick, onChange, onInput,
  badge: () => T.state?.status === "live" ? "live" : "",
  sideFoot: () => `GRPC · ${esc(cfg.addr)}<br>GAME.LOG · ${T.gl?.enabled ? "ON" : "OFF"}`,
  showDeck, hideDeck, closeDeck,
  deckRefresh: () => { if (document.body.classList.contains("dk-on")) Deck.show(deckCtx()); },
  openSetup: () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); App.nav("setup"); },
  openTeleSetup: () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); App.nav("tsetup"); },
  teleStatus, liveFrame, liveWhere, whereOf, connect: () => setEnabled(true),
  openHelp: () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); App.nav("help"); },
  state: () => T.state,
});
})();

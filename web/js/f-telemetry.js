"use strict";
/* Telemetry: live ship and character status from Star Citizen's local telemetry API (gRPC, read in the Go backend),
   shown on the Deck (deck.js): a full-screen terminal with On foot · Flight · Ground · MFD · Fleet tabs. With no game
   running the deck plays a labelled demo (Setup can turn that off). Raw Data and Setup stay normal pages.
   Every tab can be popped out into its own window ("deck:<tab>"); Fleet pops out as its own module.
   Session details (location, zones, contracts) come from Game.log through /api/gamelog.
   Hydration and nutrition drain rates are measured from the stream itself (the API sends the gauges, not the effects):
   a drain well above this session's normal rate is flagged as hyper-hydrating / hyper-metabolic. */
(() => {
const TABS = ["foot", "flight", "ground", "mfd", "fleet"];
const UI = {view: "deck", rawQ: ""};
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
  if (!bg && Date.now() - T.glAt > 2000){ T.glAt = Date.now(); App.api("/api/gamelog").then(r => { T.gl = r; }).catch(() => {}); }
  if (bg || document.hidden) return;
  if (App.cur?.id === "telemetry" && (UI.view === "raw" || UI.view === "setup")){   // setup too: Connect showed "connecting" until reopened
    const s = T.state || {}, key = [s.frames, s.status, s.enabled, Math.floor(Date.now() / 1000)].join("|");
    if (key === T.lastKey) return; T.lastKey = key;
    const ae = document.activeElement;
    if (ae && App.main.contains(ae) && /INPUT|SELECT|TEXTAREA/.test(ae.tagName) && ae.dataset.fkey !== "rawq") return;
    App.render(true);
  }
}
/* the API poll: fast while the game streams (the deck shows hits as they land), slow otherwise */
const pollEvery = () => cfg.lowFx ? 1000 : T.state?.status === "live" ? 150 : 1000;
function startPolling(){
  stopPolling(); poll();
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
function deckTick(){ if (!document.body.classList.contains("dk-on") || document.hidden) return; try { Deck.show(deckCtx()); } catch(e){ console.error(e); } }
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
function viewRaw(){
  hideDeck();
  const f = T.state?.frame;
  let h = UIx.head("Interlink · telemetry", "Raw Data");
  if (!f) return h + UIx.empty("⌁", T.state?.enabled ? "Waiting for the game" : "Not connected", "Raw fields appear once the game streams telemetry.");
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
    ${row("Interlink", `values updated in place ${cfg.lowFx ? "once a second" : "about 8 times a second"} (nothing is redrawn) · paused while minimised`)}
    ${row("Game.log reader", T.gl?.enabled ? "on · checks for new lines every 0.5 s" : "off")}
  </tbody></table>
  <p class="hint">The app never touches the game process: telemetry is the game's own local API and Game.log is read-only. A redraw time under ~5 ms is negligible. If the game still stutters with the app closed, it isn't Ether Link.</p>`;
}
function viewSetup(){
  hideDeck();
  let h = UIx.head("Interlink · telemetry", "Setup");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Star Citizen 4.10.3 (LIVE): read-only</div>
    <ol class="hint" style="margin-top:0;padding-left:18px;line-height:1.9">
      <li>Open a Command Prompt and run:<br>${UIx.copy("setx GRPC_CLIENT_SERVER_ENABLED true")}</li>
      <li><b>Fully quit the RSI Launcher</b>, including its tray icon, then start it again. The game picks up the setting from the launcher.</li>
      <li>Launch the game and spawn in, then press <b>Connect</b>.</li></ol>
    <div class="panel-title mt">Star Citizen 5.0 (PTU)</div>
    <p class="hint" style="margin-top:0">Telemetry is <b>off by default</b> in the 5.0 PTU (checked on build 5.0.203, Dec 3). Add this line to <code>USER.cfg</code> in your PTU folder (next to <code>Bin64</code>) and restart the game:<br>${UIx.copy("server.game.telemetry.enabled = 1")}<br>
      5.0 sends more than 4.10: where you are (planet, station, jurisdiction, armistice), quantum travel (destination, spool, ETA), the contract you track and its objective, CrimeStat, and the game's FPS and ping. The deck uses all of it.<br>
      The game can also take a list of allowlisted actions. Those need a second line, <code>server.game.telemetry.trigger.actions.enabled = 1</code>; this app only reads the list for now.</p>
    <button class="btn sm" data-act="actions">List 5.0 actions</button>
    ${T.actionsErr ? `<div class="note-box bad">${esc(T.actionsErr)}</div>` : ""}
    ${T.actions ? `<div class="tbl-wrap mt" style="max-height:260px;overflow:auto"><table class="tbl"><tbody>${(T.actions.actions || []).map(a => `<tr>${Object.values(a).map(v => `<td class="mono" style="font-size:12px">${esc(String(v))}</td>`).join("")}</tr>`).join("") || `<tr><td class="muted">No actions returned.</td></tr>`}</tbody></table></div>` : ""}
  </div>
  <div class="panel"><div class="panel-title">Connection</div>
    <div class="field"><label>Telemetry address</label><input class="inp" value="${esc(cfg.addr)}" data-addr data-fkey="addr" placeholder="127.0.0.1:2942"></div>
    <div class="toolbar" style="margin:0 0 10px"><button class="btn primary sm" data-act="${T.state?.enabled ? "disconnect" : "connect"}" ${App.desktop ? "" : "disabled"}>${T.state?.enabled ? "Disconnect" : "Connect"}</button><span class="muted mono" style="font-size:12px">${esc(T.state?.status || "off")}${T.state?.frames ? " · " + fmtNum(T.state.frames) + " frames" : ""}</span><button class="btn ghost sm" data-nav-go="deck">Back to the deck</button></div>
    <label class="opt"><span class="chk"><input type="checkbox" data-auto ${cfg.autoConnect ? "checked" : ""}><span></span></span>Connect automatically when the app starts</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-demo ${cfg.demo !== false ? "checked" : ""}><span></span></span>Demo on the deck while the game isn't sending (labelled DEMO, never shared with a fleet)</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-noflash ${cfg.noFlash ? "checked" : ""}><span></span></span>Don't flash critical values (keep them red, without blinking)</label>
    <label class="opt"><span class="chk"><input type="checkbox" data-lowfx ${cfg.lowFx ? "checked" : ""}><span></span></span>Low-impact mode: update once a second, no glow, animation or blinking</label>
    ${diag()}
    <p class="hint">The game serves telemetry only to programs on the same PC (<code>127.0.0.1:2942</code>), about 14–20 updates per second. It contains no mods or memory reading, just the game's own local API. Session details (location, zones, contracts, server) come from the game's own <code>Game.log</code>, read-only.</p>
    <p class="hint"><b>Stacking screens:</b> the pop-out button on Interlink opens the tab you're on (Fleet included) in its own window. Open as many as you like and arrange them across monitors.</p>
    <p class="hint"><b>Alerts:</b> critical values flash red and warnings turn amber; the strip along the bottom of the deck names the worst ones and lights the ten warning lamps. Thresholds: health, shields, hull 25 % · oxygen 20 % · hydration, nutrition 15 % · fuel 10 % · radiation 0.5 rad/s · pulse 175 · G-force 80 % of the limit · low altitude with the gear up · any MAJOR warning light.</p>
    <p class="hint"><b>Hyper-hydrating / hyper-metabolic:</b> the API sends the hydration and nutrition gauges but not the effects, so the deck measures how fast they drop. A drain well above your normal rate this session (1.8× or more) is flagged.</p>
    <p class="hint">Field reference: <a href="https://github.com/SpartanWolf723/sc-telemetry-api">sc-telemetry-api</a> · idea credit: <a href="https://github.com/Sokren/sc-telemetry-deck">sc-telemetry-deck</a></p>
  </div></div>`;
  return h;
}

function onClick(e){
  const t = e.target;
  const ng = t.closest("[data-nav-go]"); if (ng){ App.nav(ng.dataset.navGo); return; }
  const a = t.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "connect") setEnabled(true);
  if (act === "disconnect") setEnabled(false);
  if (act === "actions"){ T.actionsErr = ""; T.actions = null; App.api("/api/telemetry/actions").then(r => { T.actions = r; App.render(); }).catch(err => { T.actionsErr = err.message; App.render(); }); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.addr !== undefined){ cfg.addr = t.value.trim() || "127.0.0.1:2942"; App.saveSettings(); if (T.state?.enabled) setEnabled(true); }
  if (t.dataset.auto !== undefined){ cfg.autoConnect = t.checked; App.saveSettings(); }
  if (t.dataset.noflash !== undefined){ cfg.noFlash = t.checked; App.saveSettings(); }
  if (t.dataset.demo !== undefined){ cfg.demo = t.checked; App.saveSettings(); }
  if (t.dataset.lowfx !== undefined){ cfg.lowFx = t.checked; App.saveSettings(); App.render(); }
}
function onInput(e){ if (e.target.dataset.input === "rawQ"){ UI.rawQ = e.target.value; App.queueRender(); } }
/* views are "deck", "deck:<tab>", "raw" or "setup"; a pop-out window opens on "deck:<tab>" */
function onNav(key){
  const m = String(key).match(/^deck(?::(\w+))?$/);
  if (m){ UI.view = "deck"; if (m[1] && TABS.includes(m[1])){ UI.tabNext = m[1]; cfg.tab = m[1]; if (m[1] !== "fleet" && m[1] !== "mfd") cfg.autoTab = false; } }
  else if (key === "live" || /^deck:/.test(key)){ UI.view = "deck"; }
  else UI.view = key;
}

App.register({
  id: "telemetry", name: "Interlink", tagline: "Ship, crew & fleet", icon: "⌁", theme: "fleet", rgb: "95,227,255",
  desc: "Your link to your ship, your character and your wing: live status from the game's local telemetry API on one full-screen terminal (on foot, flight, ground, MFD) plus Fleet, shared with friends. Demo when the game isn't running.",
  ui: UI, init,
  nav: () => [["Interlink"], ["deck", "◫", "Interlink"], ["raw", "≡", "Raw Data"], ["setup", "⚙", "Setup Guide"]],
  current: () => UI.view,
  onNav,
  render: () => ({deck: viewDeck, raw: viewRaw, setup: viewSetup}[UI.view] || viewDeck)(),
  enter: startPolling, leave: () => { hideDeck(); stopPolling(); },
  onClick, onChange, onInput,
  badge: () => T.state?.status === "live" ? "live" : "",
  sideFoot: () => `GRPC · ${esc(cfg.addr)}<br>GAME.LOG · ${T.gl?.enabled ? "ON" : "OFF"}`,
  showDeck, hideDeck, closeDeck,
  deckRefresh: () => { if (document.body.classList.contains("dk-on")) Deck.show(deckCtx()); },
  openSetup: () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); App.nav("setup"); },
  state: () => T.state,
});
})();

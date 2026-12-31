"use strict";
/* Regolith (mining) feature: where to mine, ore by location, signature
   scanner, mining heads, modules & gadgets, loadouts and "can I crack it". */
(() => {
const parseOres = s => String(s || "").split(/\s+/).filter(Boolean).map(t => { const [ore, p] = t.split(":"); return {ore, p: +p}; });
/* The data sets, in SCMiner's shapes (data-mining.js). They start as the baked SCMiner compile and are swapped for
   the player's own game files when /api/gamedata?name=mining answers (fromGame below). */
let LOC, ORES, SHIP_ORES, HEADS, HEAD, GADGETS, GADGET, MODS, MOD;
const K_W_PER_KG = 0.36; // crack threshold, W per kg of rock: SCMiner's 5.0 calculator (3,900 W cracks 10,833 kg at 0% resistance)
const DATA = {version: MN_VERSION, date: MN_DATE, game: false};
function derive(src){
  LOC = src.locs.map(([sys,name,type,g,hazard,laser,roc,fps,env,gear,ground,inside]) => ({sys, name, type, g, hazard, laser:parseOres(laser), roc:parseOres(roc), fps:parseOres(fps), env: env || "", gear: gear ?? MN_HAZARD_GEAR[hazard] ?? "", inside: inside || {},
    ground: (ground || []).map(([m, where, kind, dens, ores]) => ({m, where, kind, dens, ores: parseOres(ores)}))}));
  ORES = {};
  for (const [name,value,rs,head,gadget] of src.ores) ORES[name] = {name, value, rs, head, gadget, method:"Ship"};
  SHIP_ORES = src.ores.map(r => r[0]);
  for (const l of LOC){
    for (const o of l.roc) if (!ORES[o.ore]) ORES[o.ore] = {name:o.ore, value:0, rs:0, method:"ROC"};
    for (const o of l.fps) if (!ORES[o.ore]) ORES[o.ore] = {name:o.ore, value:0, rs:0, method:"FPS"};
  }
  HEADS = src.heads.map(([name,maker,size,power,res,gz,slots,solo,price]) => ({name,maker,size,power,res,gz,slots,solo: power > 10 ? Math.round(power / K_W_PER_KG) : 0,price}));
  HEAD = Object.fromEntries(HEADS.map(h => [h.name, h]));
  GADGETS = src.gadgets.map(([name,maker,res,inst,gz,clu,price]) => ({name,maker,res,inst,gz,clu,price}));
  GADGET = Object.fromEntries(GADGETS.map(g => [g.name, g]));
  MODS = src.mods.map(([name,maker,kind,power,res,inst,gz,inert,price,x]) => ({name,maker,kind,power,res,inst,gz,inert,price, extract: x?.extract || 0, rate: x?.rate || 0, uses: x?.uses || 0, more: x?.more || ""}));
  MOD = Object.fromEntries(MODS.map(m => [m.name, m]));
  gearNames();
  applyPrices();
}
/* ---------------- ore prices from UEX (KinaImma 12-25) ----------------
   The best reported sell price per SCU at any terminal, from the UEX community (the same /api/uex data and cache as the
   UEX app), refreshed on the UEX app's own interval (its "Refresh Market watch every" setting, 5 minutes by default).
   Refined ores use the refined commodity (a raw one points to it); gems and ROC ores are sold raw. Where UEX has no
   report, SCMiner's 4.10.3 figure stays, labelled as such. */
const PX = {by: {}, at: 0, err: "", timer: 0, on: false};
const ORE_UEX = {aluminium: "aluminum", carinite: "caranite"};
const pxKey = n => { const k = String(n).toLowerCase().replace(/\s*\((ore|raw)\)\s*$/, "").replace(/[^a-z0-9]/g, ""); return ORE_UEX[k] || k; };
async function loadPrices(){
  if (!App.desktop) return;
  clearTimeout(PX.timer);
  try {
    const get = async p => { const r = await App.api("/api/uex?p=" + encodeURIComponent(p)); return Array.isArray(r?.data) ? r.data : []; };
    const [com, prices] = await Promise.all([get("/commodities"), get("/commodities_prices_all")]);
    const byId = Object.fromEntries(com.map(c => [c.id, c])), best = {};
    for (const p of prices) if (+p.price_sell > 0){ const b = best[p.id_commodity];
      if (!b || +p.price_sell > b.price || (+p.price_sell === b.price && +p.date_modified > b.at)) best[p.id_commodity] = {price: +p.price_sell, term: p.terminal_name || "", at: (+p.date_modified || 0) * 1000, n: (b?.n || 0) + 1}; else b.n++; }
    const by = {};
    for (const c of com){
      const k = pxKey(c.name), raw = /\((ore|raw)\)\s*$/i.test(c.name), ref = !raw ? c : byId[c.id_parent];   // a raw ore's id_parent is its refined commodity
      const pick = (ref && best[ref.id]) ? {...best[ref.id], refined: true, name: ref.name} : best[c.id] ? {...best[c.id], refined: false, name: c.name} : null;
      if (pick && (!by[k] || (pick.refined && !by[k].refined))) by[k] = pick;
    }
    PX.by = by; PX.at = Date.now(); PX.err = "";
    applyPrices();
    if (App.cur?.id === "mining") App.queueRender();
  } catch(e){ PX.err = e.message; }
  const min = +App.sec("uex").refreshMin || 5;
  PX.timer = setTimeout(loadPrices, min * 60000);
}
function applyPrices(){
  if (!ORES) return;
  for (const o of Object.values(ORES)){
    if (o.baked === undefined) o.baked = o.value || 0;
    const p = PX.by[pxKey(o.name)];
    o.px = p || null; o.value = p ? p.price : o.baked;
  }
}
const pxAge = t => { const d = (Date.now() - t) / 864e5; return d < 7 ? "age-new" : d < 31 ? "age-mid" : "age-old"; };
const SYSTEMS = ["Stanton","Pyro","Nyx"];
/* Item Finder search term for a piece of mining gear. The wiki writes Helix and
   Impact sizes as Roman numerals ("Helix I Mining Laser"). */
const buyTerm = name => String(name).replace(/^(Helix|Impact) 1$/, "$1 I").replace(/^(Helix|Impact) 2$/, "$1 II");
const buyLink = name => `<button class="linkish buy-link" data-buy="${esc(buyTerm(name))}" title="Find where to buy ${esc(name)}">${esc(name)}</button>`;
/* "Lancet MH1 / MH2", "Sabir or BoreMax", "Helix (power)": every gear name becomes a buy link */
let GEAR_RE;
function gearNames(){
  const names = [...HEADS.map(h => h.name), ...GADGETS.map(g => g.name), ...MODS.map(m => m.name), "Helix", "Lancet", "Klein", "Hofstede", "Arbor", "Impact"].sort((a, b) => b.length - a.length);
  GEAR_RE = new RegExp("(^|[^\\w-])(" + names.map(n => n.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")).join("|") + ")(?![\\w-])", "g");
}
function gearText(s){
  // "Lancet MH1 / MH2" → "Lancet MH1 / Lancet MH2" so both halves are real names
  s = String(s || "").replace(/\b(Lancet|Arbor) MH(\d) \/ MH(\d)\b/g, "$1 MH$2 / $1 MH$3");
  return esc(s).replace(GEAR_RE, (m, pre, n) => pre + buyLink(n));
}
const BAKED = {locs: MN_LOCATIONS_RAW, ores: MN_ORES_RAW, heads: MN_HEADS_RAW, gadgets: MN_GADGETS_RAW, mods: MN_MODULES_RAW};
derive(BAKED);
/* Shipyard ↔ Regolith: the Wiki writes "Helix I Mining Laser" and "Focus III Module", SCMiner "Helix 1" and "Focus III" */
const gearKey = s => String(s || "").toLowerCase().replace(/mining laser|module/g, " ").replace(/\b(iii|ii|i)\b/g, r => ({i: "1", ii: "2", iii: "3"})[r]).replace(/[^a-z0-9]/g, "");
const headFor = name => HEADS.find(h => gearKey(h.name) === gearKey(name));
const modFor = name => MODS.find(m => gearKey(m.name) === gearKey(name));
function shipFromFit(f){
  const def = MN_SHIPS.find(x => x[0] === f.ship); if (!def) return null;
  const miss = [];
  const lasers = f.lasers.slice(0, def[1]).map(l => { const h = headFor(l.head); if (!h && l.head) miss.push(l.head); return {head: h?.name || "", mods: (l.mods || []).map(m => { const x = modFor(m); if (!x && m) miss.push(m); return x?.name || ""; })}; });
  return {ship: {type: def[0], lasers}, miss};
}
function addFit(f){
  const r = shipFromFit(f); if (!r) return App.toast("Regolith's calculator covers the Prospector, Golem and MOLE", true);
  C.ships.push(r.ship); normalizeCrack(); persist();
  App.switchTo("mining"); UI.view = "crack"; App.render(); App.syncHistory();
  App.toast(`Added ${f.label ? f.label + " (" + f.shipName + ")" : f.shipName || f.ship} to the fleet${r.miss.length ? `. Not in Regolith's data: ${r.miss.join(", ")}` : ""}`);
}
async function pickFromShipyard(){
  const sy = App.byId.shipyard;
  if (!sy?.miningLoadouts) return;
  App.modal("Add a ship from Shipyard", `<div id="mnPick"><div class="muted"><span class="spin"></span> Reading your Shipyard loadouts…</div></div>`, [{label: "Close", cls: "ghost"}]);
  let list = [];
  try { list = await sy.miningLoadouts(); } catch(e){}
  const el = document.getElementById("mnPick"); if (!el) return;
  if (!list.length){ el.innerHTML = `<p class="hint" style="margin-top:0">No mining loadouts in Shipyard</p>`; return; }
  el.innerHTML = `<div class="plist">${list.map((f, i) => `<div class="prow"><div class="prow-main" data-mnpick="${i}" style="grid-template-columns:1fr auto;cursor:pointer"><div><div class="prow-name">${esc(f.label)}</div><div class="prow-rw">${esc(f.shipName)} · ${f.lasers.map(l => esc(l.head || "empty") + (l.mods.length ? " + " + l.mods.map(esc).join(", ") : "")).join(" | ")}</div></div><span class="chev">＋</span></div></div>`).join("")}</div>`;
  el.onclick = e => { const b = e.target.closest("[data-mnpick]"); if (!b) return; App.closeModal(); addFit(list[+b.dataset.mnpick]); };
}
async function toShipyard(si, save){
  const sh = C.ships[si], sy = App.byId.shipyard; if (!sh || !sy?.fromRegolith) return;
  App.toast(save ? "Saving to the Shipyard hangar…" : "Opening in Shipyard…");
  try {
    const r = await sy.fromRegolith({ship: sh.type, lasers: sh.lasers.map(L => ({head: L.head, mods: L.mods.filter(Boolean)}))}, save);
    const miss = r.missing?.length ? ` (couldn't match ${r.missing.join(", ")})` : "";
    if (save) App.toast(`Saved to the Shipyard hangar as “${r.name} · from Regolith”${miss}`); else if (miss) App.toast("Opened in Shipyard" + miss);
  } catch(e){ App.toast(e.message, true); }
}
/* ---------------- game files → SCMiner shapes ----------------
   The game's own data (/api/gamedata?name=mining, internal/live/mining.go) in data-mining.js's shapes, so every view
   and the crack calculator work unchanged. Kept from SCMiner, by choice (2026-12-06):
   - names: SCMiner's ("Aluminium", "Focus I", "Helix 1"), the ones other mining tools use; a game name SCMiner
     doesn't have keeps the game's;
   - Lagrange fields: SCMiner's figure, a rock type's share × the field's ship-mineable share of every spawn (salvage
     included), main ores only;
   - prices and the ore advice (not in the game files).
   Gravity and the hazard label come from the game files (2026-12-19): the planet's surface gravity (<planet>.ale) and
   its atmosphere (vacuum, breathable or not, harmful radiation, base temperature).
   SCMiner rows the game files don't place (the Hathor caves, the Nyx Breaker Stations) stay as SCMiner has them. */
const ORE_ALIAS = {Aluminum: "Aluminium"};
const oreN = n => ORE_ALIAS[n] || n;
const nk = s => String(s).toLowerCase().replace(/\s*\([^)]*\)\s*/g, " ").replace(/[^a-z0-9]/g, "");
const lagName = n => n.replace(/^([A-Z0-9]+) (L\d)$/, "$1-$2");   // ARC L1 → ARC-L1
function bakedLoc(g){
  return MN_LOCATIONS_RAW.find(r => r[0] === g.system && (nk(r[1]) === nk(lagName(g.name)) || (r[1].match(/\(([^)]+)\)/) || [])[1] === g.name));
}
const listStr = l => (l || []).map(([o, v]) => [oreN(o), Math.round(v)]).sort((a, b) => b[1] - a[1]).map(([o, v]) => `${o}:${v}`).join(" ");
const GAS = {Nitrogen: "N₂", Oxygen: "O₂", CarbonDioxide: "CO₂", Hydrogen: "H₂", Methane: "CH₄", Ammonia: "NH₃", SulphurDioxide: "SO₂", SulphurMonoxide: "SO", CarbonMonoxide: "CO", HydrogenDioxide: "H₂O₂", SodiumChloride: "NaCl"};
function envText(g){
  if (g.pressure == null) return "";
  const gases = (g.gases || []).slice(0, 3).map(x => { const [n, p] = x.split(" "); return (GAS[n] || n) + " " + Math.round(parseFloat(p)) + "%"; }).filter(x => !/ 0%$/.test(x));
  const breathe = (g.hazards || []).includes("Unbreathable") ? "unbreathable" : (g.hazards || []).includes("Vacuum") ? "vacuum" : "breathable";
  return `${g.atmoTempC}°C base · ${g.pressure} atm · ${breathe}${gases.length ? " · " + gases.join(", ") : ""}`;
}
/* the hazard label and suit advice from the game's atmosphere: no air at all, air you can't breathe, harmful radiation,
   then the base temperature (the surface swings round it by day and night) */
function gameHazard(g){
  const hz = g.hazards || [], t = g.atmoTempC;
  const air = g.kind === "Belt" || hz.includes("Vacuum") ? "Vacuum" : hz.includes("Unbreathable") ? "Unbreathable" : g.pressure != null ? "Breathable" : "";
  const label = [air, hz.includes("Radiation") ? "Radiation" : "", t != null && g.kind !== "Belt" ? `${Math.round(t)} °C` : ""].filter(Boolean).join(" · ");
  const gear = [air === "Vacuum" ? "Sealed suit and helmet" : air === "Unbreathable" ? "Helmet with oxygen" : "",
    hz.includes("Radiation") ? "radiation protection" : "", t >= 80 ? "a suit rated for heat" : t <= -30 ? "a suit rated for cold" : ""].filter(Boolean);
  return {label, gear: gear.length ? gear[0].charAt(0).toUpperCase() + gear.join(", ").slice(1) : ""};
}
const modName = n => String(n).replace(/\s+Module$/i, "");
function bakedByKey(rows, name, tries){
  for (const t of tries(name)){ const r = rows.find(x => gearKey(x[0]) === gearKey(t)); if (r) return r; }
  return null;
}
function fromGame(doc){
  const src = {locs: [], ores: [], heads: [], gadgets: [], mods: []};
  const seen = new Set();
  for (const g of doc.locations || []){
    const b = bakedLoc(g), lag = g.kind === "Belt" && /\bL\d$/.test(g.name);
    const ship = lag && g.shipShare ? (g.shipMain || g.ship || []).map(([o, v]) => [o, v * g.shipShare / 100]) : g.ship;
    const name = b ? b[1] : lagName(g.name);
    const key = g.system + "|" + name;
    if (seen.has(key)) continue;   // one place, two presets (a moon and its ring keep their own names)
    seen.add(key);
    const gh = gameHazard(g);
    const grav = g.kind === "Belt" ? 0 : g.gravity > 0 ? g.gravity : b ? b[3] : 0;   // the game's surface gravity
    // (12-25) shipIn: the rock types an ore only comes inside there (Titanium on Daymar: inside Agricium rocks)
    src.locs.push([g.system, name, g.kind, grav, gh.label, listStr(ship), listStr(g.roc), listStr(g.fps), envText(g), gh.gear, undefined, lag ? null : g.shipIn || null]);
  }
  for (const r of MN_LOCATIONS_RAW) if (!seen.has(r[0] + "|" + r[1]) && !(doc.locations || []).some(g => bakedLoc(g) === r)) src.locs.push(r);
  src.locs.sort((a, b) => a[1].localeCompare(b[1]));
  /* ship ores: every ore a ship can mine somewhere, its scan signature from the game */
  const sig = Object.fromEntries((doc.ores || []).map(o => [oreN(o.name), o.signature]));
  const shipOres = new Set(src.locs.flatMap(l => parseOres(l[5]).map(o => o.ore)));
  for (const r of MN_ORES_RAW) src.ores.push([r[0], r[1], sig[r[0]] || r[2], r[3], r[4]]);
  for (const o of shipOres) if (!src.ores.some(r => r[0] === o)) src.ores.push([o, 0, sig[o] || 0, "", ""]);
  /* heads (sold sizes 1 and 2) */
  for (const h of doc.heads || []){
    if (!(h.size >= 1) || !(h.power > 0)) continue;   // sold ship heads only (no size-0 hand tools, no multi-tool)
    const b = bakedByKey(MN_HEADS_RAW, h.name, n => [n]);
    src.heads.push([b ? b[0] : String(h.name).replace(/\s+Mining Laser$/i, ""), h.maker || b?.[1] || "", h.size, Math.round(h.power || 0), h.resistance || 0, h.window || 0, h.slots || 0, b ? b[7] : null, b ? b[8] : 0]);
  }
  for (const g of doc.gadgets || []){
    const b = bakedByKey(MN_GADGETS_RAW, g.name, n => [n]);
    src.gadgets.push([b ? b[0] : g.name, g.maker || b?.[1] || "", g.resistance || 0, g.instability || 0, g.window || 0, g.cluster || 0, b ? b[6] : 0]);
  }
  for (const m of doc.modules || []){
    if (/PLACEHOLDER/.test(m.name) || /VehicleMod/.test(m.record || "") || !["power", "extractPower", "resistance", "instability", "window", "windowRate", "filter", "cluster", "shatter", "catastrophic"].some(k => m[k])) continue;   // base records and stand-ins
    const n = modName(m.name), b = bakedByKey(MN_MODULES_RAW, n, x => [x, x + " I", x + "-C1"]);
    const active = m.activation && m.activation !== "ActivateOnAttach";
    const more = [m.shatter ? `shatter damage ${pctFmt(m.shatter)}` : "", m.catastrophic ? `overcharge rate ${pctFmt(m.catastrophic)}` : "", m.cluster ? `clustering ${pctFmt(m.cluster)}` : "", active && m.lifetime ? `lasts ${m.lifetime}s` : ""].filter(Boolean).join(", ");
    src.mods.push([b ? b[0] : n, (b?.[1] || String(m.maker || "").split(" ")[0]), active ? "active" : "passive", m.power || 0, m.resistance || 0, m.instability || 0, m.window || 0, m.filter ? -m.filter : 0, b ? b[8] : 0,
      {extract: m.extractPower || 0, rate: m.windowRate || 0, uses: active && m.charges > 0 ? m.charges : 0, more}]);
  }
  for (const [k, raw] of [["heads", MN_HEADS_RAW], ["gadgets", MN_GADGETS_RAW], ["mods", MN_MODULES_RAW]]) if (!src[k].length) src[k] = raw;
  return src;
}
/* "pending" while the game's data is being read (the page waits rather than showing SCMiner's compile and then
   swapping), "game" once it arrived, "baked" when the game files can't be read (the compile, labelled) */
let gameState = "baked";
async function loadGame(){
  if (!App.desktop) return;
  gameState = "pending";
  try {
    let doc = await App.api("/api/gamedata?name=mining");
    /* still being built from the game files (the first launch after a patch): ask again every 15 s, for up to 10 min */
    for (let i = 0; doc?.building && i < 40; i++){ await new Promise(r => setTimeout(r, 15000)); doc = await App.api("/api/gamedata?name=mining"); }
    if (!doc?.locations?.length) return;
    derive(fromGame(doc));
    const builtin = !/\s/.test(String(doc.build || "").trim());   // Ether Link's built-in copy, when the game files can't be read
    Object.assign(DATA, {version: (doc.build || "").trim() || "your game", date: builtin ? "from the game files of that build" : "read from your game files", game: true, builtin});
    gameState = "game";
    if (C) normalizeCrack();
    if (App.cur?.id === "mining") App.queueRender();
  } catch(e){ console.warn("mining: game data", e); }   // no game files (or not built yet): SCMiner's compile stays
  finally {
    if (gameState !== "game"){ gameState = "baked"; if (App.cur?.id === "mining") App.queueRender(); }
  }
}
const shortPatch = v => (String(v).match(/^(\d+\.\d+)/) || [])[1] || String(v);   // "5.0.205.33738" → "5.0"
const oreKey = n => String(n || "").toLowerCase().replace(/\s*\((ore|raw|gem)\)\s*$/, "").replace(/aluminum/, "aluminium").trim();
const oreByName = n => Object.values(ORES).find(o => oreKey(o.name) === oreKey(n));

function whereFor(ore){
  const rows = [];
  for (const l of LOC){
    for (const [method, list] of [["Ship", l.laser], ["ROC", l.roc], ["FPS", l.fps]]){
      const hit = list.find(o => o.ore === ore);
      if (!hit || !(hit.p > 0)) continue;
      // (12-24) SCMiner lists some planets (Nyx I) by ground type: the share is of rocks on that ground
      const on = l.ground.filter(g => g.m === method && g.ores.some(o => o.ore === ore)).sort((a, b) => b.ores.find(o => o.ore === ore).p - a.ores.find(o => o.ore === ore).p);
      rows.push({l, p: on.length ? on[0].ores.find(o => o.ore === ore).p : hit.p, method, on, inside: method === "Ship" ? l.inside[ore] || null : null});
    }
  }
  return rows.sort((a,b) => b.p - a.p || a.l.name.localeCompare(b.l.name));
}
const gTxt = l => l.g == null ? "—" : l.g.toFixed(2) + "G";
const onTxt = on => on.map(g => `${esc(g.where)} <span class="muted">· ${esc(g.kind)}${g.dens ? ", " + g.dens : ""}</span>`).join("<br>");
const pctFmt = n => (n > 0 ? "+" : "") + n + "%";
const money = n => n ? fmtNum(n) + " aUEC" : "—";

const UI = {view:"where", ore:"Quantainium", oreSys:"All", oreMethod:"All", oreQ:"", locQ:"", locSys:"All", locType:"All", sig:"", tol:1, sigRocks:6, headSize:"All", headSort:"power", headDir:-1, modKind:"All"};
let C = null; // crack calculator config

function init(){
  const s = App.sec("mining");
  Object.assign(UI, s.ui || {});
  C = s.crack || {mass:12000, res:25, inst:15, gadget:"", ships:[{type:"MISC Prospector", lasers:[{head:"Helix 1", mods:["Rieger-C3","Focus III"]}]}]};
  normalizeCrack();
  if (UI.sigAuto) setTimeout(autoSync, 0);
  window.Refinery?.init();
  loadPrices();   // UEX ore prices, then on the UEX app's refresh interval
  document.addEventListener("visibilitychange", () => { if (!document.hidden && PX.at && Date.now() - PX.at > (+App.sec("uex").refreshMin || 5) * 60000) loadPrices(); });   // (12-25) watches Game.log for work orders in the background, on every page
  loadGame();   // in the background: boot doesn't wait for a first build
}
function persist(){ const s = App.sec("mining"); s.ui = {...UI}; s.crack = C; App.saveSettings(); }
function normalizeCrack(){
  for (const sh of C.ships){
    const def = MN_SHIPS.find(x => x[0] === sh.type) || MN_SHIPS[0];
    sh.type = def[0];
    while (sh.lasers.length < def[1]) sh.lasers.push({head: def[3] || (def[2] === 2 ? "Helix 2" : "Helix 1"), mods: []});
    sh.lasers.length = def[1];
    for (const L of sh.lasers){
      if (def[3]) L.head = def[3];
      let h = HEAD[L.head];
      if (!h || h.size !== def[2] || (h.name === "Pitman" && !def[3])) { L.head = def[2] === 2 ? "Helix 2" : "Helix 1"; h = HEAD[L.head]; }
      L.mods = (L.mods || []).slice(0, h.slots);
      while (L.mods.length < h.slots) L.mods.push("");
    }
  }
}

/* ---------------- views ---------------- */
function viewWhere(){
  const o = ORES[UI.ore] || ORES.Quantainium;
  const byVal = l => [...l].sort((a, b) => (ORES[b]?.value || 0) - (ORES[a]?.value || 0));   // highest price first, as prices move
  const groups = [["Ship mining", byVal(SHIP_ORES)], ["ROC mining", byVal(Object.values(ORES).filter(x => x.method === "ROC").map(x => x.name))], ["Hand mining (FPS)", byVal(Object.values(ORES).filter(x => x.method === "FPS").map(x => x.name))]];
  let rows = whereFor(o.name);
  if (UI.oreSys !== "All") rows = rows.filter(r => r.l.sys === UI.oreSys);
  // (12-24) a ground SCMiner calls sparse (Nyx I's Limestone, loose rock) can show 100% of very few rocks: listed, never Best spot
  const sparse = r => r.on?.length && r.on[0].dens === "sparse", best = rows.filter(r => !sparse(r)).slice(0, 3);
  let h = UIx.head("Regolith", "Where to mine");
  // (12-24) find an ore by name instead of looking through the cards
  const oq = (UI.oreQ || "").trim().toLowerCase(), shown = groups.map(([label, names]) => [label, oq ? names.filter(n => n.toLowerCase().includes(oq)) : names]).filter(([, names]) => names.length);
  h += `<div class="toolbar"><div class="search"><input class="inp" id="searchBox" placeholder="Find an ore…  ( / )" value="${esc(UI.oreQ || "")}" data-fkey="oreq" data-input="oreQ" autocomplete="off"></div>${oq ? `<span class="muted mono" style="font-size:12px">${shown.reduce((n, [, a]) => n + a.length, 0)} found</span>` : ""}</div>`;
  h += `<div class="panel">` + (shown.length ? "" : `<div class="empty" style="padding:18px">No ore called “${esc(UI.oreQ)}”.</div>`) + shown.map(([label, names]) => `<div class="panel-title" style="margin-top:4px">${esc(label)}</div><div class="ore-grid" style="margin-bottom:14px">${names.map(n => {
    const x = ORES[n]; return `<button class="ore ${n === o.name ? "on" : ""} ${x.value >= 100000 ? "t1" : x.value >= 15000 ? "t2" : x.value ? "t3" : ""}" data-ore="${esc(n)}"><div class="on-name">${esc(n)}</div><div class="ov">${x.value ? `<b>${fmtNum(x.value)}</b> aUEC/SCU` : x.method === "Ship" ? "value n/a" : x.method}</div>${x.rs ? `<div class="ok">Signature <b>${fmtNum(x.rs)}</b></div>` : ""}</button>`;
  }).join("")}</div>`).join("") + `<p class="hint" style="margin:0">${PX.at ? `Best reported sell price at any terminal, from UEX · updated ${esc(timeAgo(PX.at))}, refreshes every ${+App.sec("uex").refreshMin || 5} min with the UEX app` : App.desktop ? (PX.err ? `UEX prices couldn't be loaded (${esc(PX.err)}): showing SCMiner's 4.10.3 prices` : "Loading prices from UEX…") : "SCMiner's 4.10.3 prices (the desktop app shows live UEX prices)"}</p></div>`;
  h += `<div class="panel mt"><div class="panel-title">${esc(o.name)} · ${esc(o.method)} mining ${Inv.badge(o.name, {unit: "SCU"})}</div>
    <div class="stats">
      <div class="stat"><div class="k">Best sell price</div><div class="v">${o.value ? fmtNum(o.value) : "—"}<small> aUEC/SCU</small></div>
        <div class="muted" style="font-size:11.5px;margin-top:3px">${o.px ? `${esc(o.px.term)} · <span class="${pxAge(o.px.at)}">${esc(timeAgo(o.px.at))}</span>${o.px.refined ? "" : " · sold raw"}` : o.value ? "SCMiner 4.10.3 (no UEX report)" : "No price reported"}</div></div>
      <div class="stat amber"><div class="k">Scan signature</div><div class="v">${o.rs ? fmtNum(o.rs) : "—"}<small>${o.rs ? " per rock" : ""}</small></div></div>
      <div class="stat green"><div class="k">Best spot</div><div class="v" style="font-size:18px">${best[0] ? esc(best[0].l.name) + ` <small>${best[0].p}%</small>` : "—"}</div></div>
      <div class="stat violet"><div class="k">Locations</div><div class="v">${rows.length}</div></div>
    </div>
    ${o.head ? `<div class="note-box info">⛏ <b>Recommended head:</b> ${gearText(o.head)} &nbsp;·&nbsp; <b>Gadget:</b> ${gearText(o.gadget)}${o.rs ? ` &nbsp;·&nbsp; A cluster of N rocks scans as N × ${fmtNum(o.rs)}.` : ""}</div>` : `<div class="note-box info">${o.method === "ROC" ? "ROC gems: mine them with a Greycat ROC or ROC-DS." : "Hand-mined gems: use a multi-tool with a mining attachment (Pyro RYT or similar)."}</div>`}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><button class="btn sm ghost" data-uex="sell|${esc(o.name)}">Where to sell ${esc(o.name)} ▲</button><button class="btn sm ghost" data-uex="buy|${esc(o.name)}">Where to buy it ▼</button></div>
    <div class="toolbar mt"><div class="chips">${["All", ...SYSTEMS].map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${UI.oreSys === s ? "on" : ""}" data-oresys="${s}">${s}<span class="n">${s === "All" ? whereFor(o.name).length : whereFor(o.name).filter(r => r.l.sys === s).length}</span></button>`).join("")}</div></div>
    ${rows.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Location</th><th>System</th><th>Type</th><th>Method</th><th>Abundance</th><th>Gravity</th><th>Hazard</th><th>Suggested gear</th></tr></thead><tbody>
      ${rows.map(r => `<tr class="${best.includes(r) ? "hl" : ""}"><td><button class="linkish" data-loc="${esc(r.l.name)}">${esc(r.l.name)}</button>${r.on?.length ? `<div class="mn-on">on ${onTxt(r.on)}</div>` : ""}</td><td>${UIx.sys(r.l.sys)}</td><td>${esc(r.l.type)}</td><td>${r.method}</td><td><div class="pctbar">${UIx.pctBar(r.p)}<span>${r.p}%</span></div>${r.inside ? `<div class="mn-on">inside ${esc(r.inside.join(" / "))} rocks</div>` : ""}</td><td class="num">${gTxt(r.l)}</td><td title="${esc(r.l.env)}">${esc(r.l.hazard || "—")}${r.l.env ? ` <span class="muted" style="font-size:11px">ⓘ</span>` : ""}</td><td class="muted">${esc(r.l.gear || "—")}</td></tr>`).join("")}
    </tbody></table></div>` : `<div class="empty" style="padding:24px">No ${esc(o.name)} listed in ${esc(UI.oreSys)}.</div>`}
    <p class="hint mt">Abundance is the share of deposits at that location that roll this ore${DATA.game ? ", from your game files, in SCMiner's way of counting (Lagrange fields: share of all spawns there, salvage included)" : ", as listed by SCMiner"}. Rows don't always add up to 100%. "Inside" means there are no rocks of this ore there: it comes in another ore's rocks, and the share is of those rocks. Hover a hazard for the full atmosphere.</p>
  </div>`;
  return h;
}
function viewLocations(){
  const q = UI.locQ.trim().toLowerCase();
  let list = LOC.filter(l => (UI.locSys === "All" || l.sys === UI.locSys) && (UI.locType === "All" || l.type === UI.locType));
  if (q) list = list.filter(l => (l.name + " " + l.sys + " " + [...l.laser, ...l.roc, ...l.fps].map(o => o.ore).join(" ")).toLowerCase().includes(q));
  const oreRows = arr => arr.slice().sort((a,b) => b.p - a.p).map(o => `<div style="display:grid;grid-template-columns:120px 1fr 40px;gap:8px;align-items:center;margin:4px 0"><button class="linkish" data-ore="${esc(o.ore)}" style="text-align:left">${esc(o.ore)}</button>${UIx.pctBar(o.p)}<span class="mono" style="font-size:12px;color:var(--acc2);text-align:right">${o.p}%</span></div>`).join("");
  const oreList = (label, arr, ins = {}) => arr.length ? `<div class="lbl" style="margin-top:10px">${label}</div>${arr.slice().sort((a,b) => b.p - a.p).map(o => `<div style="display:grid;grid-template-columns:120px 1fr 40px;gap:8px;align-items:center;margin:4px 0"><button class="linkish" data-ore="${esc(o.ore)}" style="text-align:left" ${ins[o.ore] ? `title="No ${esc(o.ore)} rocks here: it comes inside ${esc(ins[o.ore].join(" / "))} rocks"` : ""}>${esc(o.ore)}${ins[o.ore] ? `<small class="muted"> in ${esc(ins[o.ore].join("/"))}</small>` : ""}</button>${UIx.pctBar(o.p)}<span class="mono" style="font-size:12px;color:var(--acc2);text-align:right">${o.p}%</span></div>`).join("")}` : "";
  // (12-24) by ground type, with the biomes SCMiner puts each ground in
  const groundList = l => [["Ship", "Ship mining"], ["ROC", "ROC"], ["FPS", "Hand mining"]].map(([m, label]) => {
    const gs = l.ground.filter(g => g.m === m); if (!gs.length) return "";
    return `<div class="lbl" style="margin-top:10px">${label}</div>` + gs.map(g => `<div class="mn-gr"><div class="mn-grh"><b>${esc(g.where)}</b><span>${esc(g.kind)}${g.dens ? " · " + g.dens : ""}</span></div>${oreRows(g.ores)}</div>`).join("");
  }).join("") + `<div class="hint mt">Shares are of the rocks on that ground. Which biome has which ground is SCMiner's best guess, not confirmed in game.</div>`;
  let h = UIx.head("Regolith", "Ore by location", `<span class="muted mono" style="font-size:12px">${list.length} of ${LOC.length}</span>`);
  h += `<div class="toolbar"><div class="search"><input class="inp" id="searchBox" placeholder="Search locations or ores…  ( / )" value="${esc(UI.locQ)}" data-fkey="locq" data-input="locQ"></div>
    <div class="chips">${["All", ...SYSTEMS].map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${UI.locSys === s ? "on" : ""}" data-locsys="${s}">${s}</button>`).join("")}</div>
    <div class="chips">${["All","Planet","Moon","Belt"].map(s => `<button class="chip ${UI.locType === s ? "on" : ""}" data-loctype="${s}">${s}</button>`).join("")}</div></div>`;
  if (!list.length) return h + UIx.empty("∅", "No matches", "");
  h += `<div class="lgrid">` + list.map(l => `<div class="panel lcard" id="loc-${slug(l.name)}"><h4>${esc(l.name)}</h4>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${UIx.sys(l.sys)}<span class="tag">${esc(l.type)}</span><span class="tag">${gTxt(l)}</span>${l.hazard ? `<span class="tag fav">${esc(l.hazard)}</span>` : ""}</div>
    ${l.ground.length ? groundList(l) : oreList("Ship mining", l.laser, l.inside) + oreList("ROC", l.roc) + oreList("Hand mining", l.fps)}
    ${l.env ? `<div class="hint mt">Atmosphere (game files): ${esc(l.env)}</div>` : ""}
    ${l.gear ? `<div class="hint mt">Gear: ${esc(l.gear)}</div>` : ""}</div>`).join("") + `</div>`;
  return h;
}
/* Signature decoding: a cluster scans as (one object's signature) × (how many), so a reading N is decoded
   by every exact integer fit N = base × k. Neighbouring ores sit only 15 apart, so exact fits come first and
   near ones (within the tolerance) only when nothing fits exactly. Non-ore objects (ROC and hand deposits,
   salvage) are from the same open references sc-signature (MIT) lists: SCMiner, Citizen Starter Guide,
   Diftic's SignatureValue.md and GrimHEX. */
const SIG_OTHER = [["ROC deposit", "ground", 4000, "Size only: the gem can't be identified from this value"], ["Hand deposit", "ground", 3000, "Size only: the gem can't be identified from this value"],
  ["Salvage panel", "debris", 2000, ""], ["Wreck debris S", "debris", 1700, ""], ["Wreck debris M", "debris", 1850, ""], ["Wreck debris L", "debris", 2400, ""], ["Wreck debris (capital)", "debris", 3000, ""]];
const SIG_KIND = {ship: "Ship rock", ground: "ROC / hand", debris: "Salvage"};
/* (KinaImma 12-27) hand and ROC deposits share signatures with salvage, but salvage is only ever in space and hand
   mining only on a planet or moon: where you are (Game.log) settles it */
const envOf = bt => /^(planet|moon|outpost|city)$/.test(bt || "") ? "ground" : /^(space|station|lagrange|jumppoint)$/.test(bt || "") ? "space" : "";
const ENV_SKIP = {ground: "debris", space: "ground"};
/* (12-27) a hand or ROC deposit scans the same whatever the gem, but each planet or moon has its own: on one, list the
   gems it can be (from the game's mining locations) */
function locHere(){
  const b = String(AS.body || "").toLowerCase(), inner = (b.match(/\(([^)]+)\)/) || [])[1];
  if (!b || AS.env !== "ground") return null;
  return LOC.find(l => l.name.toLowerCase() === b) || (inner && LOC.find(l => l.name.toLowerCase() === inner)) || LOC.find(l => b.includes(l.name.toLowerCase()) && /moon|planet/i.test(l.type)) || null;
}
function gemsHere(r){
  const l = r.name === "Hand deposit" ? "fps" : r.name === "ROC deposit" ? "roc" : ""; if (!l) return "";
  const at = locHere(); if (!at) return "";
  return at[l].length ? at[l].map(x => `${x.ore}${x.p ? ` ${x.p}%` : ""}`).join(", ") : "none known here";
}
function sigTable(useEnv = true){
  const skip = useEnv ? ENV_SKIP[AS.env] : "", kinds = (UI.sigKinds || "ship,ground,debris").split(",").filter(k => k !== skip).join(",");
  const rows = Object.values(ORES).filter(o => o.rs).map(o => ({name: o.name, kind: "ship", base: o.rs, o}));
  for (const [name, kind, base, note] of SIG_OTHER) rows.push({name, kind, base, note});
  return rows.filter(r => kinds.includes(r.kind));
}
function sigMatches(sig, tol){
  if (!(sig > 0)) return [];
  const exact = [], near = [], max = 15;
  for (const r of sigTable()) for (let n = 1; n <= max; n++){
    const v = r.base * n, d = Math.abs(sig - v) / v * 100;
    if (sig === v) exact.push({r, o: r.o, n, v, d: 0, exact: true});
    else if (d <= tol) near.push({r, o: r.o, n, v, d, exact: false});
  }
  const byVal = (a, b) => (b.o?.value || 0) - (a.o?.value || 0);
  return exact.length ? exact.sort((a, b) => a.n - b.n || byVal(a, b)) : near.sort((a, b) => a.d - b.d || byVal(a, b)).slice(0, 4);
}
const sigLog = () => { const s = App.sec("mining"); return s.sigLog || (s.sigLog = []); };
function logScan(sig){
  if (!(sig > 0)) return;
  const m = sigMatches(sig, +UI.tol || 1), L = sigLog();
  if (L[0]?.sig === sig && Date.now() - L[0].at < 60e3) return;
  L.unshift({sig, at: Date.now(), top: m.slice(0, 3).map(x => `${x.r.name} ×${x.n}${x.exact ? "" : " ≈"}`)}); L.splice(20);
  App.saveSettings();
}
/* Auto mode: the app reads the scan number off the HUD (sigscan.go, a port of sc-signature's reader) while
   Star Citizen is the active window, and fills it in here. Screen pixels only; the game is never touched. */
const AS = {st: null, seq: -1, timer: 0, msg: "", key: "", env: "", body: "", envAt: 0};
const sigBases = () => [...new Set(sigTable(false).map(r => r.base))];
async function autoSync(){
  if (!App.desktop) return;
  try {
    AS.st = await App.api("/api/sigscan", {method: "POST", body: JSON.stringify({on: !!UI.sigAuto, bases: sigBases(), maxN: 15}), headers: {"Content-Type": "application/json"}});
  } catch(e){ AS.st = {status: "error: " + e.message}; }
  if (!UI.sigAuto) AS.seq = -1;
  autoRefresh(); autoTimer();
}
function autoTimer(){ clearTimeout(AS.timer); if (UI.sigAuto && App.desktop) AS.timer = setTimeout(autoPoll, 700); }
function envPoll(){
  if (!App.desktop || Date.now() - AS.envAt < 3000) return; AS.envAt = Date.now();
  if (!AS.glOn){ AS.glOn = true; App.api("/api/gamelog", {json: {enabled: true, user: "mining"}}).catch(() => {}); }
  App.api("/api/gamelog").then(r => { const st = r?.state || r || {}, env = envOf(st.bodyType), body = st.body || "";
    if (env !== AS.env || body !== AS.body){ AS.env = env; AS.body = body; if (App.cur?.id === "mining" && UI.view === "scanner") App.render(true); } }).catch(() => {});
}
async function autoPoll(){
  envPoll();
  try {
    const st = await App.api("/api/sigscan");
    AS.st = st;
    if (st.on === false && UI.sigAuto) return autoSync();          // the app was restarted: turn it back on
    if (st.value && st.seq !== AS.seq){
      // a new reading (on the first look after turning Auto on, only one from the last few seconds)
      if (AS.seq !== -1 || Date.now() - st.valueAt < 5000){ UI.sig = String(st.value); persist(); logScan(st.value); }
      AS.seq = st.seq;
    } else if (AS.seq === -1) AS.seq = st.seq;
  } catch(e){ AS.st = {status: "error: " + e.message}; }
  autoRefresh(); autoTimer();
}
function autoRefresh(){
  const st = AS.st || {}, key = [st.status, st.area, st.value, st.seq, st.how, (st.unsure || []).join(), AS.msg].join("|");
  if (key !== AS.key && App.cur?.id === "mining" && UI.view === "scanner") App.render(true);
  AS.key = key;
}
function autoStatus(){
  const st = AS.st || {};
  if (!App.desktop) return `<span class="muted">Auto needs the desktop app.</span>`;
  if (st.supported === false) return `<span class="muted">Auto reading works on Windows only.</span>`;
  const s = st.status || "starting";
  const dot = c => `<span style="color:${c};margin-right:6px">●</span>`;
  let line = s === "reading" ? dot("var(--green)") + `Watching your HUD${st.area ? ` · ${esc(st.area)}` : ""}`
    : s === "waiting for the game" ? dot("var(--dim)") + "Waiting for Star Citizen to start"
    : s === "game not in front" ? dot("var(--amber)") + "Paused while the game isn't the active window"
    : dot("var(--dim)") + esc(s.charAt(0).toUpperCase() + s.slice(1));
  if (s === "reading" && st.how === "unsure") line += ` · <span class="muted">readout seen, number not clear${st.unsure?.length ? ` (${st.unsure.map(fmtNum).join(" / ")}?)` : ""}</span>`;
  if (s === "reading" && st.how === "ambiguous") line += ` · <span class="muted">two readouts, can't tell which</span>`;
  if (st.value) line += ` · last read <b>${fmtNum(st.value)}</b> <span class="muted">${esc(new Date(st.valueAt).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit", second: "2-digit"}))}</span>`;
  return line;
}
/* (12-27) the button puts Ether Link in front, so it counts down 5 s for you to alt-tab back, then saves once the game
   is in front. A hotkey (HUD › Settings) saves straight away from inside the game. */
async function autoCapture(){
  if (AS.capping) return; AS.capping = true;
  for (let n = 5; n > 0; n--){ AS.msg = `Switch to Star Citizen · saving in ${n}`; App.render(true); await new Promise(r => setTimeout(r, 1000)); }
  AS.msg = "Waiting for Star Citizen"; App.render(true);
  try {
    const r = await App.api("/api/sigscan/capture?delay=0", {method: "POST", timeout: 45000});
    AS.msg = r.error ? r.error : "Saved. Send the newest files from the captures folder.";
  } catch(e){ AS.msg = e.message; }
  AS.capping = false; App.render(true);
}
const capKey = () => App.sec("hud")?.keys?.sigcap || "";
function viewScanner(){
  envPoll();
  const sig = Math.round(parseFloat(String(UI.sig).replace(/[^\d.]/g, "")));
  const matches = sigMatches(sig, +UI.tol || 1);
  const ores = Object.values(ORES).filter(o => o.rs).sort((a,b) => a.rs - b.rs);
  const N = Math.min(10, Math.max(3, +UI.sigRocks || 6));
  const kinds = UI.sigKinds || "ship,ground,debris";
  const exact = matches[0]?.exact;
  let h = UIx.head("Regolith", "Signature scanner");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Decode a scan</div>
    <div class="toolbar" style="margin-bottom:10px"><div class="chips"><button class="chip ${UI.sigAuto ? "" : "on"}" data-sigauto="0">Manual</button><button class="chip ${UI.sigAuto ? "on" : ""}" data-sigauto="1" ${App.desktop ? "" : "disabled"}>Auto</button></div>
      ${UI.sigAuto ? `<span style="font-size:13px">${autoStatus()}</span>` : `<span class="hint" style="margin:0">Auto reads the number off your HUD while you play.</span>`}</div>
    ${UI.sigAuto ? `<div class="toolbar" style="margin:-2px 0 10px"><span class="hint" style="margin:0">Reads the pin readout above the compass while Star Citizen is the active window. Screen pixels only; nothing in the game is touched. A number shows only when the reader is sure.</span>
      ${App.debugTools() ? `<span class="dbg-tag" title="Test builds only">Debug</span><button class="btn sm ghost" data-sigcap ${AS.capping ? "disabled" : ""} title="Saves a screenshot of the game window and the two strips the reader looks at, so it can be tuned">Save what it sees${capKey() ? ` · ${esc(capKey())}` : ""}</button><button class="btn sm ghost" data-sigcapdir>Captures folder</button>` : ""}</div>
      ${AS.msg && App.debugTools() ? `<div class="note-box" style="margin:0 0 10px">${esc(AS.msg)}</div>` : ""}` : ""}
    <div class="search big"><input class="inp" id="searchBox" inputmode="numeric" placeholder="${UI.sigAuto ? "Filled in from your HUD; you can still type a number" : "Type the signature you see, e.g. 9510, then Enter to log it"}" value="${esc(UI.sig)}" data-fkey="sig" data-input="sig" data-siglog></div>
    <div class="toolbar mt"><div class="chips">${Object.entries(SIG_KIND).map(([k, l]) => { const out = ENV_SKIP[AS.env] === k;
        return `<button class="chip ${kinds.includes(k) && !out ? "on" : ""} ${out ? "off" : ""}" data-sigkind="${k}" ${out ? `title="${AS.env === "ground" ? `Not on ${esc(AS.body || "a planet or moon")}` : "Not in space"}"` : ""}>${l}</button>`; }).join("")}</div>
      <span class="lbl" style="margin:0 0 0 auto">If nothing fits exactly</span><div class="chips">${[0.5,1,2].map(t => `<button class="chip ${+UI.tol === t ? "on" : ""}" data-tol="${t}">±${t}%</button>`).join("")}</div></div>
    ${!UI.sig ? `<p class="hint">A cluster scans as one rock's signature times the number of rocks, so 9,510 is 3 × Quantainium (3,170). Every exact fit is listed. When two fit, check where you are.</p>` :
      matches.length ? `${exact ? (matches.length > 1 ? `<div class="note-box warn" style="margin:8px 0">${matches.length} things fit this number exactly. Check where you are.</div>` : "") : `<div class="note-box" style="margin:8px 0">No exact fit. Closest within ±${UI.tol}%:</div>`}
        <div class="plist">${matches.slice(0, 8).map((m,i) => `<div class="prow ${i === 0 && exact ? "on" : ""}"><div class="prow-main" style="grid-template-columns:auto 1fr auto;cursor:default"><span class="tag ${m.exact ? "good" : ""}" style="font-size:13px;padding:5px 10px">${m.n}×</span>
          <div><div class="prow-name">${esc(m.r.name)} <span class="muted" style="font-size:12px">${SIG_KIND[m.r.kind]}</span> ${m.o ? Inv.badge(m.o.name, {unit: "SCU"}) : ""}</div><div class="prow-rw">${fmtNum(m.r.base)} × ${m.n} = ${fmtNum(m.v)}${m.exact ? " · exact" : ` · off by ${m.d.toFixed(2)}%`}${gemsHere(m.r) ? ` · ${esc(AS.body)}: ${esc(gemsHere(m.r))}` : m.r.note ? ` · ${esc(m.r.note)}` : ""}</div></div>
          <div class="prow-tags">${m.o?.value ? `<span class="tag fav">${fmtNum(m.o.value)} /SCU</span>` : ""}${m.o ? `<button class="btn sm ghost" data-ore="${esc(m.o.name)}" data-goto="where">Where</button>` : ""}</div></div></div>`).join("")}</div>` :
      `<div class="note-box">Nothing fits within ±${UI.tol}%. It may be a cluster of more than 15, a ship, or something not in the table.</div>`}
    ${sigLog().length ? `<div class="panel-title mt">Recent scans <button class="linkish" data-sigclear style="margin-left:8px;font-weight:400;letter-spacing:0;text-transform:none">clear</button></div>
      <div class="tbl-wrap"><table class="tbl"><tbody>${sigLog().map(x => `<tr><td class="mono"><button class="linkish" data-sigset="${x.sig}">${fmtNum(x.sig)}</button></td><td>${esc(x.top.join(" · ") || "no match")}</td><td class="muted">${esc(new Date(x.at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"}))}</td></tr>`).join("")}</tbody></table></div>` : ""}
  </div>
  <div class="panel"><div class="panel-title">Per-rock signatures (ship mining)</div>
    <div class="toolbar"><span class="lbl" style="margin:0">Show up to</span><div class="chips">${[3,6,10].map(n => `<button class="chip ${N === n ? "on" : ""}" data-sigrocks="${n}">${n} rocks</button>`).join("")}</div></div>
    <div class="tbl-wrap" style="max-height:520px;overflow:auto"><table class="tbl"><thead><tr><th>Ore</th>${Array.from({length:N}, (_,i) => `<th class="num">${i+1}×</th>`).join("")}</tr></thead><tbody>
      ${ores.map(o => `<tr class="${matches.some(m => m.o === o) ? "hl" : ""}"><td><button class="linkish" data-ore="${esc(o.name)}" data-goto="where">${esc(o.name)}</button></td>${Array.from({length:N}, (_,i) => `<td class="num ${matches.some(m => m.o === o && m.n === i + 1) ? "sig-hit" : ""}">${fmtNum(o.rs * (i+1))}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div>
    <p class="hint">${DATA.game ? "Ship signatures from the game files" : "Ship signatures from SCMiner"}; ROC, hand and salvage values from the community references sc-signature lists. Several ores sit 15 apart (Quantainium 3,170 and Stileron 3,185), so check the location too.</p>
  </div></div>`;
  return h;
}
function sortRows(rows, key, dir){ return rows.slice().sort((a,b) => (typeof a[key] === "string" ? a[key].localeCompare(b[key]) : a[key] - b[key]) * dir); }
const th = (key, label, ui, sk, dk, cls = "") => `<th class="sortable ${ui[sk] === key ? "sorted" : ""} ${cls}" data-sort="${key}" data-sortkey="${sk}" data-dirkey="${dk}">${label}${ui[sk] === key ? (ui[dk] > 0 ? " ▲" : " ▼") : ""}</th>`;
function viewHeads(){
  let rows = HEADS.filter(hd => UI.headSize === "All" || String(hd.size) === UI.headSize);
  rows = sortRows(rows, UI.headSort, UI.headDir);
  let h = UIx.head("Regolith", "Mining heads");
  h += `<div class="toolbar"><div class="chips">${["All","1","2"].map(s => `<button class="chip ${UI.headSize === s ? "on" : ""}" data-headsize="${s}">${s === "All" ? "All sizes" : "Size " + s}</button>`).join("")}</div><span class="muted" style="font-size:12.5px">Prospector and Golem: Size 1 · MOLE: Size 2</span></div>
  <div class="tbl-wrap"><table class="tbl"><thead><tr>${th("name","Head",UI,"headSort","headDir")}${th("maker","Maker",UI,"headSort","headDir")}${th("size","Size",UI,"headSort","headDir")}${th("power","Max power",UI,"headSort","headDir")}${th("res","Resistance",UI,"headSort","headDir")}${th("gz","Green zone",UI,"headSort","headDir")}${th("slots","Slots",UI,"headSort","headDir")}${th("solo","Solo max mass",UI,"headSort","headDir")}${th("price","Price",UI,"headSort","headDir")}</tr></thead><tbody>
    ${rows.map(hd => `<tr class="buy-row" data-buy="${esc(buyTerm(hd.name))}" title="Find where to buy ${esc(hd.name)}"><td><b>${esc(hd.name)}</b> <span class="buy-ic">⌖</span> ${Inv.badge(hd.name)}</td><td class="muted">${esc(hd.maker)}</td><td class="num">S${hd.size}</td><td class="num">${fmtNum(hd.power)} W</td><td class="num ${hd.res < 0 ? "pos" : hd.res > 0 ? "neg" : ""}">${pctFmt(hd.res)}</td><td class="num ${hd.gz > 0 ? "pos" : hd.gz < 0 ? "neg" : ""}">${pctFmt(hd.gz)}</td><td class="num">${hd.slots}</td><td class="num">${hd.solo ? fmtNum(hd.solo) + " kg" : "—"}</td><td class="num">${hd.price ? fmtNum(hd.price) : "Craft / stock"}</td></tr>`).join("")}
  </tbody></table></div>
  <p class="hint mt"><b>Resistance</b>: lower is better. <b>Green zone</b>: higher is better. Solo max mass: the heaviest rock the head cracks alone at 0% resistance. Click a header to sort, or <b>a head</b> to see where to buy it.</p>`;
  return h;
}
function viewModules(){
  const kinds = {All:MODS, Passive:MODS.filter(m => m.kind === "passive"), Active:MODS.filter(m => m.kind === "active")};
  const list = kinds[UI.modKind] || MODS;
  const cellPct = (v, goodWhenNeg) => `<td class="num ${v === 0 ? "muted" : (goodWhenNeg ? v < 0 : v > 0) ? "pos" : "neg"}">${v ? pctFmt(v) : "—"}</td>`;
  let h = UIx.head("Regolith", "Modules & gadgets");
  h += `<div class="panel"><div class="panel-title">Laser modules (slot into a head)</div>
    <div class="toolbar"><div class="chips">${Object.keys(kinds).map(k => `<button class="chip ${UI.modKind === k ? "on" : ""}" data-modkind="${k}">${k}<span class="n">${kinds[k].length}</span></button>`).join("")}</div><span class="muted" style="font-size:12.5px">Active modules are consumables you trigger (Uses = charges). Passive modules stay on permanently. Green means better for that stat. Click any row to see where to buy it.</span></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Module</th><th>Maker</th><th>Type</th><th class="num" title="Laser power for breaking the rock">Power</th><th class="num" title="Laser power for pulling the ore in after the rock breaks">Extraction</th><th class="num">Resistance</th><th class="num">Instability</th><th class="num" title="Width of the optimal charge window">Green zone</th><th class="num" title="How fast the charge moves through the window">Charge rate</th><th class="num" title="Share of inert material (worthless rock) collected">Inert material</th><th class="num">Uses</th><th class="num">Price</th></tr></thead><tbody>
    ${list.map(m => `<tr class="buy-row" data-buy="${esc(buyTerm(m.name))}" title="Find where to buy ${esc(m.name)}${m.more ? " · also: " + esc(m.more) : ""}"><td><b>${esc(m.name)}</b> <span class="buy-ic">⌖</span></td><td class="muted">${esc(m.maker)}</td><td><span class="tag ${m.kind === "active" ? "fav" : "acc"}">${m.kind}</span></td>${cellPct(m.power)}${cellPct(m.extract)}${cellPct(m.res, true)}${cellPct(m.inst, true)}${cellPct(m.gz)}${cellPct(m.rate)}${cellPct(m.inert, true)}<td class="num">${m.kind === "active" ? (m.uses || "—") : "∞"}</td><td class="num">${m.price ? fmtNum(m.price) : "Blueprint"}</td></tr>`).join("")}
    </tbody></table></div></div>
  <div class="panel mt"><div class="panel-title">EVA gadgets (attach one to the rock)</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Gadget</th><th>Maker</th><th class="num">Resistance</th><th class="num">Instability</th><th class="num">Green zone</th><th class="num">Clustering</th><th class="num">Price</th><th>Use it for</th></tr></thead><tbody>
    ${GADGETS.map(g => `<tr class="buy-row" data-buy="${esc(buyTerm(g.name))}" title="Find where to buy ${esc(g.name)}"><td><b>${esc(g.name)}</b> <span class="buy-ic">⌖</span></td><td class="muted">${esc(g.maker)}</td>${cellPct(g.res, true)}${cellPct(g.inst, true)}${cellPct(g.gz)}${cellPct(g.clu)}<td class="num">${fmtNum(g.price)}</td><td class="muted">${esc(gadgetUse(g))}</td></tr>`).join("")}
    </tbody></table></div></div>`;
  return h;
}
function gadgetUse(g){
  if (g.res <= -40) return "Dense, hard-to-crack rocks";
  if (g.inst <= -50) return "Volatile ores (Quantainium, Stileron)";
  if (g.gz >= 80) return "Very narrow charge windows";
  if (g.clu >= 50) return "Bigger fragments when the rock cracks";
  if (g.inst < 0) return "Unstable rocks, with some clustering";
  return "Wider charge window";
}
function viewLoadouts(){
  let h = UIx.head("Regolith", "Loadouts");
  h += `<div class="note-box info" style="margin-top:0;margin-bottom:16px">About the <b>MOTH</b>: the Argo MOTH is a <b>salvage</b> ship (Size 2 salvage turrets), so it doesn't take mining heads. For multi-crew mining use the <b>ARGO MOLE</b>, covered below.</div>`;
  h += MN_LOADOUTS.map(L => `<div class="panel mt"><div class="panel-title">${esc(L.ship)}</div><p class="hint" style="margin-top:0">${esc(L.note)}</p>
    <div class="grid2">${L.builds.map(b => {
      const heads = b.head.split(/\s*\+\s*/).map(x => x.replace(/^\d×\s*/, ""));
      const hd = HEAD[heads[0]];
      return `<div class="laser-card"><div class="lh"><b>${esc(b.name)}</b></div>
        <div class="kv"><b>Head</b><span>${[...new Set(b.fit.map(f => f[0]))].map(buyLink).join(" + ")}${b.fit.length > 1 ? ` <span class="muted">(${b.fit.length} turrets)</span>` : ""}${hd && b.fit.length === 1 ? ` <span class="muted">· ${fmtNum(hd.power)} W, ${pctFmt(hd.res)} res, ${pctFmt(hd.gz)} green</span>` : ""}</span>
        <b>Modules</b><span>${(() => { const ms = [...new Set(b.fit.flatMap(f => f.slice(1)))]; return ms.length ? ms.map(buyLink).join(", ") + (b.fit.length > 1 ? `<div class="muted" style="font-size:12px">${b.mods.map(esc).join(" · ")}</div>` : "") : "None (no slots)"; })()}</span><b>Gadget</b><span>${GADGET[b.gadget] ? buyLink(b.gadget) : esc(b.gadget)}</span></div>
        <p class="hint" style="margin-bottom:0">${esc(b.why)}</p>
        <button class="btn sm ghost mt" data-tryload="${esc(L.ship)}|${esc(b.name)}">Try in crack calculator →</button></div>`;
    }).join("")}</div></div>`).join("");
  return h;
}

/* ---------------- crack calculator ---------------- */
function crackCalc(cfg, gadgetOverride){
  const g = GADGET[gadgetOverride !== undefined ? gadgetOverride : cfg.gadget];
  const rockRes = Math.max(0, Math.min(100, +cfg.res || 0)) / 100;
  const mass = Math.max(1, +cfg.mass || 0);
  let total = 0, raw = 0, lasers = [], instMult = g ? (1 + g.inst/100) : 1, gzMult = g ? (1 + g.gz/100) : 1;
  for (const sh of cfg.ships) for (const L of sh.lasers){
    const hd = HEAD[L.head]; if (!hd) continue;
    const mods = L.mods.map(n => MOD[n]).filter(Boolean);
    const p = hd.power * (1 + mods.reduce((a,m) => a + m.power, 0) / 100);
    let resMult = (1 + hd.res/100); for (const m of mods) resMult *= (1 + m.res/100);
    if (g) resMult *= (1 + g.res/100);
    const R = Math.max(0, Math.min(0.99, rockRes * resMult));
    const eff = p * (1 - R);
    raw += p; total += eff;
    for (const m of mods){ instMult *= (1 + m.inst/100); }
    lasers.push({ship: sh.type, head: hd.name, p, R, eff, mods});
  }
  const required = mass * K_W_PER_KG;
  const ratio = total / required;
  return {ratio, total, raw, required, maxMass: total / K_W_PER_KG, lasers, inst: (+cfg.inst || 0) * instMult, gzMult, gadget: g};
}
function verdictFor(r){
  if (r >= 1.15) return {cls:"good", label:"Crackable", text:"Above 115% of the rock's threshold. Your setup should crack it."};
  if (r >= 0.70) return {cls:"warn", label:"Needs help", text:"Between 70% and 114%. Add a gadget (Sabir for resistance), power modules or another laser."};
  return {cls:"bad", label:"Multi-crew", text:"Under 70%. This rock needs a bigger fleet: more lasers or MOLE turrets."};
}
function viewCrack(){
  const R = crackCalc(C), v = verdictFor(R.ratio);
  const headOpts = (size, cur, fixed) => HEADS.filter(h => fixed ? h.name === fixed : h.size === size && h.name !== "Pitman").map(h => `<option ${h.name === cur ? "selected" : ""}>${esc(h.name)}</option>`).join("");
  const modOpts = cur => `<option value="">— empty slot —</option><optgroup label="Passive">${MODS.filter(m => m.kind === "passive").map(m => `<option ${m.name === cur ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</optgroup><optgroup label="Active (consumable)">${MODS.filter(m => m.kind === "active").map(m => `<option ${m.name === cur ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</optgroup>`;
  let h = UIx.head("Regolith", "Can I crack it?");
  h += `<div class="grid2"><div>
    <div class="panel"><div class="panel-title">Rock (from your scan)</div>
      <div class="form-grid">
        <div class="field"><label>Mass (kg)</label><input class="inp" type="text" inputmode="numeric" value="${C.mass}" data-cfg="mass" data-fkey="c-mass"></div>
        <div class="field"><label>Resistance (%)</label><input class="inp" type="text" inputmode="numeric" value="${C.res}" data-cfg="res" data-fkey="c-res"></div>
        <div class="field"><label>Instability</label><input class="inp" type="text" inputmode="decimal" value="${C.inst}" data-cfg="inst" data-fkey="c-inst"></div>
      </div>
      <div class="chips mt">${[5000,10000,20000,40000,80000].map(m => `<button class="chip" data-mass="${m}">${fmtNum(m)} kg</button>`).join("")}</div>
      <div class="field mt"><label>EVA gadget on the rock${C.gadget ? ` · ${buyLink(C.gadget)}` : ""}</label><select class="inp" data-cfg="gadget"><option value="">None</option>${GADGETS.map(g => `<option ${g.name === C.gadget ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select></div>
    </div>
    <div class="panel mt"><div class="panel-title">Fleet · ${R.lasers.length} laser${R.lasers.length === 1 ? "" : "s"}</div>
      ${C.ships.map((sh, si) => {
        const def = MN_SHIPS.find(x => x[0] === sh.type);
        return `<div class="laser-card"><div class="lh"><select class="inp" data-ship="${si}" style="flex:1">${MN_SHIPS.map(s => `<option ${s[0] === sh.type ? "selected" : ""}>${esc(s[0])}</option>`).join("")}</select>${C.ships.length > 1 ? `<button class="x-btn" title="Remove ship" data-rmship="${si}">✕</button>` : ""}</div>
          ${App.desktop ? `<div class="mn-sy"><button class="linkish" data-tosy="${si}" title="Open this ship and its heads and modules in Shipyard">Open in Shipyard ↗</button><button class="linkish" data-savesy="${si}" title="Save it to the Shipyard hangar without leaving">Save to Shipyard hangar</button></div>` : ""}
          ${sh.lasers.map((L, li) => `<div style="margin-bottom:8px"><div class="lbl">${def[1] > 1 ? "Turret " + (li + 1) : "Laser head"} · S${def[2]}</div>
            <select class="inp" style="width:100%" data-head="${si}.${li}" ${def[3] ? "disabled" : ""}>${headOpts(def[2], L.head, def[3])}</select>
            ${L.mods.length ? `<div class="mods mt" style="margin-top:6px">${L.mods.map((m, mi) => `<select class="inp" data-mod="${si}.${li}.${mi}">${modOpts(m)}</select>`).join("")}</div>` : `<div class="hint">This head has no module slots.</div>`}</div>`).join("")}
        </div>`;
      }).join("")}
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" data-addship="1">＋ Add a ship</button>${App.desktop ? `<button class="btn sm ghost" data-fromsy="1" title="Use a Prospector, Golem or MOLE loadout you built in Shipyard">⬡ Add from Shipyard</button>` : ""}</div>
    </div>
  </div>
  <div>
    <div class="verdict ${v.cls}"><div class="lbl">Verdict</div><div class="vbig">${v.label}</div><div class="mt" style="margin-top:6px">${v.text}</div>
      <div class="mt">${UIx.pctBar(Math.min(100, R.ratio / 1.5 * 100), v.cls === "good" ? "full" : v.cls === "warn" ? "warn" : "bad")}</div>
      <div class="mono muted" style="margin-top:6px;font-size:12px">Power ratio ${(R.ratio * 100).toFixed(0)}% · 70% gadgets · 115% solo</div></div>
    <div class="stats mt">
      <div class="stat"><div class="k">Delivered power</div><div class="v">${fmtNum(R.total)}<small> W</small></div></div>
      <div class="stat amber"><div class="k">Rock threshold</div><div class="v">${fmtNum(R.required)}<small> W</small></div></div>
      <div class="stat green"><div class="k">Max mass at this resistance</div><div class="v">${fmtNum(R.maxMass)}<small> kg</small></div></div>
      <div class="stat violet"><div class="k">Effective instability</div><div class="v">${fmt(R.inst)}</div></div>
    </div>
    <div class="panel"><div class="panel-title">Per laser</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Laser</th><th class="num">Raw power</th><th class="num">Eff. resistance</th><th class="num">Delivered</th></tr></thead><tbody>
      ${R.lasers.map(l => `<tr><td>${buyLink(l.head)} <span class="muted">· ${esc(l.ship)}</span>${l.mods.length ? `<div class="muted" style="font-size:11.5px">${l.mods.map(m => buyLink(m.name)).join(", ")}</div>` : ""}</td><td class="num">${fmtNum(l.p)} W</td><td class="num">${(l.R * 100).toFixed(0)}%</td><td class="num">${fmtNum(l.eff)} W</td></tr>`).join("")}
      </tbody></table></div>
      ${suggestions(R)}
    </div>
    <p class="hint mt">An estimate: head and module power against the rock's resistance (after head, module and gadget modifiers). Threshold: mass × ${K_W_PER_KG} W/kg, from SCMiner's 5.0 calculator. Throttle and charge control matter too.</p>
  </div></div>`;
  return h;
}
function suggestions(R){
  const tips = [];
  if (R.ratio < 1.15){
    if (C.gadget !== "Sabir"){ const s = crackCalc(C, "Sabir"); tips.push(`Attaching a <b>Sabir</b> brings it to <b>${(s.ratio * 100).toFixed(0)}%</b>${s.ratio >= 1.15 ? " (crackable)" : ""}.`); }
    const one = R.lasers[0];
    if (one){ const need = Math.ceil((1.15 * R.required - R.total) / Math.max(1, one.eff)); if (need > 0 && need < 20) tips.push(`About <b>${need}</b> more laser${need === 1 ? "" : "s"} like your first ${esc(one.head)} would reach 115%.`); }
  }
  if (R.inst > 50) tips.push(`Instability is high (${fmt(R.inst)}). A <b>BoreMax</b> (−70%) or <b>Lifeline</b> module helps keep the charge steady.`);
  return tips.length ? `<div class="note-box info">${tips.map(t => t.replace(/<b>(Sabir|BoreMax|Lifeline)<\/b>/g, (m, n) => `<b>${buyLink(n)}</b>`)).join("<br>")}</div>` : "";
}

function viewAbout(){
  return UIx.head("Regolith", "Data Source") + `<div class="two-col"><div class="panel"><div class="panel-title">Dataset</div>
    <div class="kv"><b>Game data</b><span>${DATA.game ? "Your game files · " + esc(DATA.version) : "Star Citizen Alpha " + DATA.version + " (SCMiner compile)"}</span><b>Compiled</b><span>${DATA.date}</span><b>Locations</b><span>${LOC.length} (Stanton, Pyro, Nyx)</span><b>Ores</b><span>${Object.keys(ORES).length}</span><b>Heads / modules / gadgets</b><span>${HEADS.length} / ${MODS.length} / ${GADGETS.length}</span></div>
    <p class="hint mt">${DATA.game ? `${DATA.builtin ? `Read from the game files of ${esc(DATA.version)} and built into Ether Link, because your own game files couldn't be read: ` : "Read from your own game files, so it follows each patch: "}where each ore spawns, scan signatures, heads, modules and gadgets, gravity and hazards. Names and Lagrange percentages follow SCMiner, like most mining tools. Crack threshold: SCMiner's 5.0 calculator. Prices: the best sell price UEX players have reported, refreshed with the UEX app. Loadout advice: SCMiner 4.10.3.` : `Built on SCMiner's 4.10.3 data. If the game disagrees, trust the game. The desktop app reads your game files instead.`}</p></div>
    <div class="panel"><div class="panel-title">Sources</div><ul style="margin:0;padding-left:18px;line-height:1.9">
      <li><a href="https://scminer.rocks/data/ore-by-location">SCMiner: Ore by location</a></li>
      <li><a href="https://scminer.rocks/data/where-to-mine/stileron">SCMiner: Where to mine</a></li>
      <li><a href="https://scminer.rocks/data/signature-scanner">SCMiner: Signature scanner</a></li>
      <li><a href="https://scminer.rocks/data/mining-heads">SCMiner: Mining heads</a></li>
      <li><a href="https://scminer.rocks/data/gadgets">SCMiner: Gadgets & modules</a></li>
      <li><a href="https://scminer.rocks/calculators/rock-crackability">SCMiner: Rock crackability</a></li>
    </ul><p class="hint">Fan-made, not affiliated with SCMiner, Regolith or CIG.</p></div></div>`;
}

/* ---------------- events ---------------- */
function onClick(e){
  const t = e.target;
  if (UI.view === "refinery" && window.Refinery?.onClick(e)) return;
  const buy = t.closest("[data-buy]"); if (buy && !t.closest("th")) return App.byId.items?.searchFor(buy.dataset.buy);
  const ux = t.closest("[data-uex]"); if (ux){ const [side, name] = ux.dataset.uex.split("|"); return App.byId.uex?.searchFor(name, side); }
  const ore = t.closest("[data-ore]"); if (ore){ UI.ore = ore.dataset.ore; UI.oreSys = "All"; if (UI.view !== "where" || ore.dataset.goto){ UI.view = "where"; App.main.scrollTop = 0; } persist(); return App.render(); }
  const loc = t.closest("[data-loc]"); if (loc){ UI.view = "locations"; UI.locQ = loc.dataset.loc; UI.locSys = "All"; UI.locType = "All"; persist(); App.render(); App.main.scrollTop = 0; return; }
  const set = (k, v) => { UI[k] = v; persist(); App.render(); };
  for (const [attr, key] of [["oresys","oreSys"],["locsys","locSys"],["loctype","locType"],["tol","tol"],["sigrocks","sigRocks"],["headsize","headSize"],["modkind","modKind"]]){
    const el = t.closest(`[data-${attr}]`); if (el) return set(key, el.dataset[attr]);
  }
  const s = t.closest("[data-sort]");
  if (s){ const sk = s.dataset.sortkey, dk = s.dataset.dirkey; if (UI[sk] === s.dataset.sort) UI[dk] *= -1; else { UI[sk] = s.dataset.sort; UI[dk] = s.dataset.sort === "name" || s.dataset.sort === "maker" ? 1 : -1; } persist(); return App.render(); }
  const sk = t.closest("[data-sigkind]"); if (sk){ const k = sk.dataset.sigkind, cur = (UI.sigKinds || "ship,ground,debris").split(",").filter(Boolean); UI.sigKinds = (cur.includes(k) ? cur.filter(x => x !== k) : [...cur, k]).join(",") || k; persist(); if (UI.sigAuto) autoSync(); return App.render(); }
  const sa = t.closest("[data-sigauto]"); if (sa){ UI.sigAuto = sa.dataset.sigauto === "1" && App.desktop; AS.msg = ""; persist(); autoSync(); return App.render(); }
  if (t.closest("[data-sigcap]")) return autoCapture();
  if (t.closest("[data-sigcapdir]")){ App.api("/api/open-folder?which=sigcaps").catch(() => {}); return; }
  const ss = t.closest("[data-sigset]"); if (ss){ UI.sig = ss.dataset.sigset; persist(); return App.render(); }
  if (t.closest("[data-sigclear]")){ App.sec("mining").sigLog = []; App.saveSettings(); return App.render(); }
  const m = t.closest("[data-mass]"); if (m){ C.mass = +m.dataset.mass; persist(); return App.render(); }
  if (t.closest("[data-fromsy]")) return pickFromShipyard();
  const tsy = t.closest("[data-tosy]"); if (tsy) return toShipyard(+tsy.dataset.tosy, false);
  const ssy = t.closest("[data-savesy]"); if (ssy) return toShipyard(+ssy.dataset.savesy, true);
  if (t.closest("[data-addship]")){ C.ships.push({type:"MISC Prospector", lasers:[]}); normalizeCrack(); persist(); return App.render(); }
  const rm = t.closest("[data-rmship]"); if (rm){ C.ships.splice(+rm.dataset.rmship, 1); persist(); return App.render(); }
  const tl = t.closest("[data-tryload]");
  if (tl){
    const [shipName, buildName] = tl.dataset.tryload.split("|");
    const L = MN_LOADOUTS.find(x => x.ship === shipName), b = L?.builds.find(x => x.name === buildName);
    if (b){
      C.ships = [{type: shipName, lasers: b.fit.map(([head, ...mods]) => ({head, mods}))}];
      C.gadget = GADGET[b.gadget] ? b.gadget : "";
      normalizeCrack(); UI.view = "crack"; persist(); App.render(); App.main.scrollTop = 0;
    }
  }
}
function onChange(e){
  const t = e.target;
  if (UI.view === "refinery" && window.Refinery?.onChange(e)) return;
  if (t.dataset.cfg === "gadget"){ C.gadget = t.value; persist(); return App.queueRender(); }
  if (t.dataset.cfg){ t.value = String(C[t.dataset.cfg]); return; }   // tidy the field when it loses focus
  if (t.dataset.ship !== undefined){ C.ships[+t.dataset.ship].type = t.value; normalizeCrack(); persist(); return App.render(); }
  if (t.dataset.head){ const [si, li] = t.dataset.head.split(".").map(Number); C.ships[si].lasers[li].head = t.value; normalizeCrack(); persist(); return App.render(); }
  if (t.dataset.mod){ const [si, li, mi] = t.dataset.mod.split(".").map(Number); C.ships[si].lasers[li].mods[mi] = t.value; persist(); return App.render(); }
}
function onInput(e){
  const t = e.target;
  if (UI.view === "refinery" && window.Refinery?.onInput(e)) return;
  if (t.dataset.input){ UI[t.dataset.input] = t.value; persist(); App.queueRender(); return; }
  /* rock numbers are text fields (inputmode numeric): number inputs can't keep their caret through a re-render */
  if (t.dataset.cfg && t.dataset.cfg !== "gadget"){ const v = parseFloat(t.value.replace(/[^\d.]/g, "")); if (isFinite(v)){ C[t.dataset.cfg] = t.dataset.cfg === "res" ? Math.min(100, v) : v; persist(); App.queueRender(); } }
}

Inv.addCatalog("Regolith", () => [...Object.keys(ORES).map(n => ({name: n, kind: "Ore"})), ...HEADS.map(h => ({name: h.name, kind: "Mining head"})), ...MODS.map(m => ({name: m.name, kind: "Mining module"})), ...GADGETS.map(g => ({name: g.name, kind: "Mining gadget"}))]);
App.register({
  id: "mining", name: "Regolith", tagline: "Mining ops", icon: "⛏", theme: "mining", rgb: "255,196,0",
  desc: "Where to mine every ore, scan signatures, heads, gadgets, loadouts and a crack calculator.",
  ui: UI, init,
  nav: () => [["Intel"], ["where","◎","Where to mine"], ["locations","⌖","Ore by location", LOC.length], ["scanner","≋","Signature scanner"],
    ["Equipment"], ["heads","⛏","Mining heads"], ["modules","⚙","Modules & gadgets"], ["loadouts","★","Loadouts"],
    ["Tools"], ["crack","✸","Can I crack it?"], ["refinery","⚗","Refinery Tracker", window.Refinery?.count() || ""], ["About"], ["about","ⓘ","Data Source"]],
  onNav: key => { UI.view = key; persist(); },
  render: () => {
    if (gameState === "pending") return UIx.loading("Reading mining data from your game files…");
    const note = App.desktop && (!DATA.game || DATA.builtin) ? `<div class="note-box warn" style="margin-bottom:12px">Showing the built-in ${DATA.builtin ? esc(shortPatch(DATA.version)) + " " : ""}data because your game files couldn't be read. Check the <a href="#" data-feature-go="systems" data-view="folder">game folder</a> in Systems.</div>` : "";
    return note + ({where:viewWhere, locations:viewLocations, scanner:viewScanner, heads:viewHeads, modules:viewModules, loadouts:viewLoadouts, crack:viewCrack, refinery: () => window.Refinery ? Refinery.view() : "", about:viewAbout}[UI.view] || viewWhere)(); },
  onClick, onChange, onInput,
  onKey: e => { if (UI.view === "refinery" && window.Refinery?.onKey(e)) return; if (e.key === "Enter" && e.target.dataset.siglog !== undefined){ logScan(Math.round(parseFloat(String(UI.sig).replace(/[^\d.]/g, "")))); App.render(); } },
  focusSearch: () => { if (!["locations","scanner"].includes(UI.view)) { UI.view = "locations"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  sideFoot: () => gameState === "pending" ? "READING<br>GAME FILES…" : DATA.game ? `${DATA.builtin ? "BUILT-IN DATA" : "GAME DATA"}<br>${esc(DATA.version)}` : `BUILT-IN SCMINER ${MN_VERSION}<br>${MN_DATE}`,
  hasOre: name => !!oreByName(name),
  addFit,
  showOre: name => { const o = oreByName(name); if (!o) return; App.switchTo("mining"); UI.ore = o.name; UI.oreSys = "All"; UI.view = "where"; persist(); App.render(); App.syncHistory(); App.main.scrollTop = 0; },
});
})();

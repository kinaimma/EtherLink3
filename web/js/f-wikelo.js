"use strict";
/* Wikelo Tracker feature (ported from the standalone tracker). */
(() => {
let main;
const render = () => App.render();
const queueRender = () => App.queueRender();
const modal = (...a) => App.modal(...a);
const closeModal = () => App.closeModal();
const toast = (...a) => App.toast(...a);
const setStatus = (k, m) => App.setStatus(k, m);
/* =====================================================================
   Helpers
   ===================================================================== */
function parseMats(str){
  return String(str).split(/[;\n]/).map(s => s.trim().replace(/^[-*•]\s*/,"")).filter(Boolean).map(s => {
    const m = s.match(/^(\d+(?:\.\d+)?)\s*(?:(x)\s+|(SCU)\s+|\s)\s*(.+)$/i);
    if (!m) return {q:1, unit:"", item:s};
    return {q:parseFloat(m[1]), unit:m[3] ? "SCU" : "", item:m[4].trim()};
  });
}
const qtyLabel = (q, unit) => unit ? `${fmt(q)} SCU` : `${fmt(q)}×`;
const favorCost = p => p.mats.filter(m => m.item === "Wikelo Favor").reduce((a,m) => a + m.q, 0);

let BUILTIN = RAW.map(([name,cat,mats,reward,extra]) => ({id:slug(name), name, cat, reward, mats:parseMats(mats), builtin:true, ...(extra||{})}));
/* where the catalogue came from: the baked list (data-wikelo.js) until the player's game files answer */
const DATA = {version: WK_DATA_VERSION, date: WK_DATA_DATE, game: false};
/* The contracts as the game files have them (/api/gamedata?name=wikelo: The Collector's contract generator, its
   templates' hand-in lists and rewards). A baked row with the same title keeps its id and name, so saves and the
   active list carry over, and lends its hand-written note and turn-in hint; the cost, reward, section and
   reputation come from the game. Notes asking to confirm a contract exists are dropped: the game says it does. */
const normTitle = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, "");
function fromGame(doc){
  const baked = new Map(BUILTIN.map(p => [normTitle(p.name), p]));
  const out = [];
  for (const c of doc.contracts || []){
    const b = baked.get(normTitle(c.title));
    const mats = (c.cost || []).map(([q, item, unit]) => ({q: +q, unit: unit || "", item}));
    /* a weighted award bundle (the IAE food order) reads better as the hand summary */
    let reward = c.bundle && b ? b.reward : c.rewardText || "";
    if (c.unlocks && !/^unlocks/i.test(reward)) reward = "Unlocks Wikelo's Emporium collection contracts" + (reward ? " + " + reward : "");
    if (c.blueprints) reward += ` + ${c.blueprints} blueprint${c.blueprints > 1 ? "s" : ""}`;
    const p = {id: b ? b.id : slug(c.title), name: b ? b.name : c.title, cat: c.cat === "Other" ? "Custom" : c.cat, reward, mats, builtin: true, game: true};
    if (c.rep) p.rep = c.rep;
    if (c.cat === "Currency" && c.rewards?.length === 1) p.gives = [c.rewards[0][0], c.rewards[0][1]];
    const note = b?.note && !/confirm in game|missing from the wiki/i.test(b.note) ? b.note : "";
    if (note) p.note = note;
    else if (c.rep) p.note = `Needs ${c.rep} reputation.`;
    out.push(p);
  }
  return out;
}
/* asked for in the background (the first ask after a patch builds it, which can take a while): boot doesn't wait.
   Until it answers, saved projects the baked list doesn't know are kept, not dropped. */
let gamePending = false;
/* "pending" while the game's list is being read (the page waits rather than showing the built-in list and then swapping),
   "game" once it arrived, "baked" when the game files can't be read (the built-in list, labelled) */
let gameState = "baked";
async function loadGame(){
  if (!App.desktop) return false;
  gamePending = true; gameState = "pending";
  try {
    let doc = await App.api("/api/gamedata?name=wikelo");
    /* still being built from the game files (the first launch after a patch): ask again every 15 s, for up to 10 min */
    for (let i = 0; doc?.building && i < 40; i++){ await new Promise(r => setTimeout(r, 15000)); doc = await App.api("/api/gamedata?name=wikelo"); }
    if (!doc?.contracts?.length) return false;
    BUILTIN = fromGame(doc);
    const builtin = !/\s/.test(String(doc.build || "").trim());   // Ether Link's built-in copy, when the game files can't be read
    Object.assign(DATA, {version: (doc.build || "").trim() || "your game", date: builtin ? "from the game files of that build" : "read from your game files", game: true, builtin});
    gameState = "game";
    return true;
  } catch(e){ return false; }   // no game files (or not built yet): the baked list stays
  finally { gamePending = false; if (gameState !== "game") gameState = "baked"; }
}
/* the game's list arrived: read the save again against it (a project only the game knows can be in it) */
async function afterGame(){
  if (!saveTimer){
    const parsed = parseSave(await loadInitial() || "");
    S = bindInv({active:parsed.active, completed:parsed.completed, custom:parsed.custom});
  }
  reindex();
  if (App.cur?.id === "wikelo") App.queueRender();
}
for (const k in RECIPES) RECIPES[k].list = parseMats(RECIPES[k].mats);

/* =====================================================================
   State
   ===================================================================== */
let S = freshState();
function freshState(){ return bindInv({active:[], completed:{}, custom:[]}); }
let byId = Object.create(null), byName = Object.create(null);   // keyed by user-typed names: no prototype (stress test 12-20)
function reindex(){
  byId = Object.create(null); byName = Object.create(null);
  for (const p of allProjects()){ byId[p.id] = p; byName[p.name.toLowerCase()] = p; }
  if (!gamePending) S.active = S.active.filter(id => byId[id]);
}
function allProjects(){ return BUILTIN.concat(S.custom); }
/* Custom projects: the save file refers to them by name, so names are unique (case-insensitive, as saved);
   the id is only for this session and is kept when a project is renamed. Latin names keep their old
   "custom-<slug>" id; a name with no latin letters ("日本語", "🔥") gets a hash, and a clash a suffix
   (stress test 12-20: these all used to become "custom-" and delete removed every one). */
const nameKey = n => cell(n).toLowerCase();
function customId(name, taken){
  let h = 0; for (const ch of nameKey(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const base = "custom-" + (slug(name) || "u" + h.toString(36));
  let id = base; for (let i = 2; taken(id); i++) id = base + "-" + i;
  return id;
}
/* Inventory lives in the shared store (inventory.js, tag "wikelo"), so Item Tracker, Shipyard and the rest
   see it too. S.inv is a read-only view of it: {item: {have, loc}} with loc listing every place. */
const TAG = "wikelo";
let VIEW = null;
Inv.onChange(() => { VIEW = null; if (App.cur?.id === "wikelo") queueRender(); });
function invView(){
  if (VIEW) return VIEW;
  VIEW = Object.create(null);
  for (const k of Inv.items()){ const st = Inv.stacks(k, TAG); if (!st.length) continue;
    VIEW[k] = {have: Inv.total(k, TAG), loc: [...new Set(st.map(x => x.loc).filter(Boolean))].join(", ")}; }
  return VIEW;
}
function bindInv(o){ Object.defineProperty(o, "inv", {get: invView, set(){}, enumerable: true, configurable: true}); return o; }
function inv(item){ return S.inv[item] || {have:0, loc:""}; }
function have(item){ return Inv.total(item, TAG); }
function setHave(item, v){ KEEP.add(item); Inv.setTotal(item, Math.min(1e9, Math.max(0, +v || 0)), TAG); changed(); }   // "1e400" is Infinity: clamp
/* the "Stored at" column: every place it's kept, with amounts, plus anything in Item Tracker you could use */
const placesUI = item => Inv.stacksUI(item, {for: TAG, unit: unitOf(item)});
/* save-file inventory: "HUR-L2 ×10; Nyx Gateway ×20" (one place: just its name) */
function locCell(item){ const st = Inv.stacks(item, TAG); return st.length > 1 || (st[0] && st[0].qty !== Inv.total(item, TAG)) ? st.map(x => `${x.loc || "?"} ×${fmt(+x.qty || 0)}`).join("; ") : (st[0]?.loc || ""); }
function rowsOf(invObj){
  return Object.entries(invObj).map(([item, r]) => {
    const parts = String(r.loc || "").split(";").map(x => x.trim()).filter(Boolean), mm = parts.map(x => x.match(/^(.*?)\s*×\s*([\d,]+(?:\.\d+)?)$/));     // fmt() writes 1,000 with a comma
    const stacks = parts.length && mm.every(Boolean) ? mm.map(m => ({loc: m[1] === "?" ? "" : m[1], qty: +m[2].replace(/,/g, "")})) : [{loc: r.loc || "", qty: +r.have || 0}];
    return {item, stacks};
  });
}
const isActive = id => S.active.includes(id);
function toggleActive(id){
  if (isActive(id)) S.active = S.active.filter(x => x !== id);
  else S.active.push(id);
  changed();
}

/* Roll up every material needed by active projects (+ crafting ingredients) */
function rollup(){
  const map = new Map();
  const add = (item, q, unit, src, craftFor) => {
    let r = map.get(item);
    if (!r){ r = {item, need:0, unit, srcs:[], craft:[]}; map.set(item, r); }
    r.need += q; if (!r.unit && unit) r.unit = unit;
    if (src && !r.srcs.includes(src)) r.srcs.push(src);
    if (craftFor && !r.craft.includes(craftFor)) r.craft.push(craftFor);
  };
  for (const id of S.active){
    const p = byId[id]; if (!p) continue;
    for (const m of p.mats) add(m.item, m.q, m.unit, p.name);
  }
  for (const [item, r] of [...map]){
    const rec = RECIPES[item]; if (!rec) continue;
    r.recipe = true;
    const remaining = Math.max(0, r.need - have(item));
    if (remaining <= EPS) continue;
    for (const ing of rec.list) add(ing.item, ing.q * remaining, ing.unit, null, item);
  }
  return [...map.values()].map(r => {
    r.need = +r.need.toFixed(3);
    r.have = have(r.item); r.done = r.have >= r.need - EPS;
    r.pct = r.need ? Math.min(1, r.have / r.need) : 1;
    r.quality = Object.values(RECIPES).map(x => x.quality?.[r.item]).find(Boolean) || "";
    return r;
  });
}
function projectProgress(p){
  if (!p.mats.length) return {pct:1, ready:0, total:0};
  let sum = 0, ready = 0;
  for (const m of p.mats){ const f = Math.min(1, have(m.item) / m.q); sum += f; if (f >= 1 - EPS) ready++; }
  return {pct: sum / p.mats.length, ready, total: p.mats.length};
}
function allMaterialNames(){
  const set = new Set();
  for (const p of allProjects()) for (const m of p.mats) set.add(m.item);
  for (const k in RECIPES) for (const m of RECIPES[k].list) set.add(m.item);
  for (const k in S.inv) set.add(k);
  return [...set].sort((a,b) => a.localeCompare(b));
}
function unitOf(item){
  for (const p of allProjects()) for (const m of p.mats) if (m.item === item && m.unit) return m.unit;
  for (const k in RECIPES) for (const m of RECIPES[k].list) if (m.item === item && m.unit) return m.unit;
  return "";
}
function knownLocations(){
  const s = new Set(["Ladle's inventory","Everus Harbor","Liberator","Home hangar","Ship cargo"]);
  for (const k in S.inv) if (S.inv[k].loc) s.add(S.inv[k].loc.trim());
  return [...s].filter(Boolean).sort((a,b) => a.localeCompare(b));
}

/* =====================================================================
   Save format (markdown-flavoured text)
   ===================================================================== */
function nowStamp(){ const d = new Date(), p = n => String(n).padStart(2,"0"); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; }
const cell = s => String(s ?? "").replace(/\|/g,"/").replace(/[\r\n]+/g," ").trim();
function serialize(){
  const L = [];
  L.push("# Wikelo Tracker", `> Saved ${nowStamp()} · data ${DATA.version}`, "> Edit by hand if you like: keep the headings and table layout.", "");
  L.push("## Active Projects");
  if (!S.active.length) L.push("_none_");
  for (const id of S.active) if (byId[id]) L.push(`- ${byId[id].name}`);
  L.push("", "## Completed");
  const done = Object.entries(S.completed).filter(([id,n]) => n > 0 && byId[id]);
  if (!done.length) L.push("_none_");
  for (const [id,n] of done) L.push(`- ${byId[id].name} (x${n})`);
  L.push("", "## Inventory", "| Material | Have | Stored At |", "|---|---|---|");
  for (const k of Object.keys(S.inv).sort((a,b) => a.localeCompare(b))){
    const r = S.inv[k]; if (!r.have && !r.loc) continue;
    L.push(`| ${cell(k)} | ${fmt(r.have)} | ${cell(locCell(k))} |`);
  }
  if (S.custom.length){
    L.push("", "## Custom Projects");
    for (const p of S.custom){
      L.push(`### ${cell(p.name)}`, `- category: ${p.cat}`);
      if (p.reward) L.push(`- reward: ${cell(p.reward)}`);
      if (p.rep) L.push(`- rep: ${cell(p.rep)}`);
      if (p.note) L.push(`- note: ${cell(p.note)}`);
      for (const m of p.mats) L.push(m.unit ? `- ${fmt(m.q)} SCU ${m.item}` : `- ${fmt(m.q)}x ${m.item}`);
    }
  }
  L.push("");
  return L.join("\n");
}
const MAX_ROWS = 5000, MAX_IMPORT = 1 << 20;   // stress test 12-20: don't parse a random big file
function parseSave(text){
  const out = {active:[], completed:{}, inv:Object.create(null), custom:[], unknown:[]};
  const activeNames = [], doneNames = [];
  let sec = "", cur = null, m, rows = 0;
  for (const raw of String(text).split(/\r?\n/)){
    const line = raw.trim();
    if (!line || line.startsWith(">") || /^#\s/.test(line) || /^_none_$/i.test(line)) continue;
    if (++rows > MAX_ROWS){ out.truncated = true; break; }   // a real save is a few hundred lines
    if ((m = line.match(/^##\s+(.+)$/))){ sec = m[1].toLowerCase(); cur = null; continue; }
    if (sec.startsWith("active")){
      if ((m = line.match(/^[-*]\s*(?:\[[ xX]\]\s*)?(.+)$/))) activeNames.push(m[1].trim());
    } else if (sec.startsWith("completed")){
      if ((m = line.match(/^[-*]\s*(.+?)(?:\s*\(x(\d+)\))?$/i))) doneNames.push([m[1].trim(), parseInt(m[2] || "1", 10)]);
    } else if (sec.startsWith("inventory")){
      if (line.startsWith("|")){
        const cells = line.replace(/^\||\|$/g,"").split("|").map(c => c.trim());
        if (cells.length < 2 || /^:?-{2,}/.test(cells[0]) || cells[0].toLowerCase() === "material") continue;
        const h = parseFloat(cells[1].replace(/,/g, "")) || 0, loc = cells[2] || "";
        if (cells[0] && (h || loc)) out.inv[cells[0]] = {have:h, loc};
      } else if ((m = line.match(/^[-*]\s*(.+?):\s*(\d+(?:\.\d+)?)(?:\s*@\s*(.*))?$/))){
        out.inv[m[1].trim()] = {have:parseFloat(m[2]) || 0, loc:(m[3] || "").trim()};
      }
    } else if (sec.startsWith("custom")){
      if ((m = line.match(/^###\s+(.+)$/))){ cur = {name:m[1].trim(), cat:"Custom", reward:"", rep:"", note:"", mats:[]}; out.custom.push(cur); }
      else if (cur && (m = line.match(/^[-*]\s*(category|reward|rep|reputation|note):\s*(.*)$/i))){
        const k = m[1].toLowerCase(), v = m[2].trim();
        if (k === "category") cur.cat = CATS.includes(v) ? v : "Custom";
        else if (k.startsWith("rep")) cur.rep = v; else cur[k] = v;
      }
      else if (cur && (m = line.match(/^[-*]\s*(\d+(?:\.\d+)?\s*(?:x|SCU)?\s+.+)$/i))) cur.mats.push(...parseMats(m[1]));
    }
  }
  const ids = new Set();
  out.custom = out.custom.filter(p => p.name).map(p => { const id = customId(p.name, x => ids.has(x)); ids.add(id); return {...p, id, builtin:false}; });
  const lookup = name => {
    const n = name.toLowerCase();
    return BUILTIN.find(p => p.name.toLowerCase() === n) || out.custom.find(p => p.name.toLowerCase() === n);
  };
  for (const n of activeNames){ const p = lookup(n); if (p){ if (!out.active.includes(p.id)) out.active.push(p.id); } else out.unknown.push(n); }
  for (const [n,c] of doneNames){ const p = lookup(n); if (p) out.completed[p.id] = (out.completed[p.id] || 0) + c; else out.unknown.push(n); }
  return out;
}
function applyParsed(parsed, mode){
  if (mode === "replace"){
    S = bindInv({active:parsed.active, completed:parsed.completed, custom:parsed.custom});
    Inv.replaceTagged(TAG, rowsOf(parsed.inv));
  } else {
    /* same name: replace that project (keeping its id); otherwise add it under an id nobody has */
    const idMap = new Map(), used = new Set(S.custom.map(x => x.id));
    for (const c of parsed.custom){
      const i = S.custom.findIndex(x => nameKey(x.name) === nameKey(c.name));
      const id = i >= 0 ? S.custom[i].id : used.has(c.id) ? customId(c.name, x => used.has(x)) : c.id;
      idMap.set(c.id, id); used.add(id); c.id = id;
      if (i >= 0) S.custom[i] = c; else S.custom.push(c);
    }
    const mapId = id => idMap.get(id) || id;
    for (const id of parsed.active.map(mapId)) if (!S.active.includes(id)) S.active.push(id);
    for (const [id,n] of Object.entries(parsed.completed)) S.completed[mapId(id)] = Math.max(S.completed[mapId(id)] || 0, n);
    for (const r of rowsOf(parsed.inv)){ for (const x of Inv.stacks(r.item, TAG)) Inv.remove(r.item, x.id); for (const st of r.stacks) Inv.add(r.item, st.loc, st.qty, {for: TAG}); }
  }
  reindex(); changed();
}

/* =====================================================================
   Persistence: save file next to the .exe (via local server) or browser storage
   ===================================================================== */
const STORE = {mode:"local", token:null, path:"", exportDir:""};
const LS_KEY = "wikeloTracker.save.v1";
async function loadInitial(){
  const t = new URLSearchParams(location.search).get("t");
  if (t && location.protocol.startsWith("http")){
    try {
      const r = await fetch("/api/load", {headers:{"X-Token":t}});
      if (r.ok){
        const j = await r.json();
        Object.assign(STORE, {mode:"file", token:t, path:j.path, exportDir:j.exportDir});
        return j.text || "";
      }
    } catch(e){}
  }
  try { return localStorage.getItem(LS_KEY) || ""; } catch(e){ return ""; }
}
let saveTimer = null;
function changed(rerender = true){
  scheduleSave();
  if (rerender) queueRender();
}
function scheduleSave(){ setStatus("pending"); clearTimeout(saveTimer); saveTimer = setTimeout(doSave, 450); }
async function doSave(){
  clearTimeout(saveTimer); saveTimer = null;
  const text = serialize();
  try {
    if (STORE.mode === "file"){
      const r = await fetch("/api/save", {method:"POST", headers:{"X-Token":STORE.token,"Content-Type":"text/plain; charset=utf-8"}, body:text, keepalive:true});
      if (!r.ok) throw new Error(await r.text());
      App.broadcast("wikelo"); // other windows reload the save
    } else {
      localStorage.setItem(LS_KEY, text);
    }
    setStatus("saved");
  } catch(e){ setStatus("error", String(e.message || e)); }
}
/* =====================================================================
   UI state & navigation
   ===================================================================== */
const KEEP = new Set();
const UI = {view:"active", cat:"All", q:"", sort:"favors", rep:"all", onlyActive:false, matFilter:"needed", matQ:"", invMode:"list", invAll:false, open:new Set(), editCustom:null};
try { Object.assign(UI, JSON.parse(localStorage.getItem("wikeloTracker.ui") || "{}"), {open:new Set(), editCustom:null}); } catch(e){}
function saveUI(){ try { const {open, editCustom, ...rest} = UI; localStorage.setItem("wikeloTracker.ui", JSON.stringify(rest)); } catch(e){} }
const NAV = () => [
  ["Projects"],
  ["active","◉","Active board", S.active.length],
  ["browse","☰","Browse projects", allProjects().length],
  ["completed","✓","Completed", Object.values(S.completed).reduce((a,b) => a + b, 0)],
  ["Categories"],
  ...CATS.map(c => ["cat:" + c, CAT_ICON[c], c, allProjects().filter(p => p.cat === c).length]),
  ["Materials"],
  ["inventory","▦","Inventory", Object.keys(S.inv).length],
  ["storage","◈","Storage", new Set(Object.values(S.inv).map(r => r.loc).filter(Boolean)).size],
  ["App"],
  ["custom","✎","Custom projects", S.custom.length],
  ["transfer","⇅","Save & import"],
  ["About"],
  ["about","ⓘ","Data Source"],
];
function onNav(key){
  KEEP.clear();
  if (key.startsWith("cat:")){ UI.view = "browse"; UI.cat = key.slice(4); }
  else { UI.view = key; if (key === "browse") UI.cat = "All"; }
  saveUI();
}
function go(key){ App.nav(key); }

/* =====================================================================
   Rendering
   ===================================================================== */
const head = (kicker, title, right = "") => `<div class="page-head"><h1><small>${esc(kicker)}</small>${esc(title)}</h1><div class="sp"></div>${right}</div>`;
const catTag = c => `<span class="tag c-${esc(c)}">${CAT_ICON[c] || ""} ${esc(c)}</span>`;

/* Storage locations: the shared list in inventory.js (Inv.locSelect / Inv.LOCS). */
/* materials that aren't items you can look up */
const NOT_ITEMS = new Set(["Wikelo Favor", "Polaris Bit"]);
const mat = n => NOT_ITEMS.has(n) ? esc(n) : App.matLink(n);
/* ---------- Reputation ----------
   Contracts with a reputation note need more standing with Wikelo than a new customer has. */
const REP_TIERS = ["Very Good Customer", "Very Best Customer"];
const repRank = r => { if (!r) return 0; const i = REP_TIERS.findIndex(x => x.toLowerCase() === String(r).trim().toLowerCase()); return i >= 0 ? i + 1 : 1; };
/* your Wikelo rank from the Factions page ("Barter & Trade"), if you've set it there */
const fxStanding = () => App.byId.factions?.standing?.("Wikelo Emporium", "ReputationScope_Wikelo") || null;
const fxTier = () => { const s = fxStanding(); if (!s) return null; const i = REP_TIERS.findIndex(x => x.toLowerCase() === String(s.rank).toLowerCase()); return i + 1; };
const repOk = p => { if (UI.rep === "all") return true; const lim = UI.rep === "fx" ? fxTier() : +UI.rep; return lim == null || repRank(p.rep) <= lim; };

/* ---------- Active board ---------- */
function viewActive(){
  const act = S.active.map(id => byId[id]).filter(Boolean);
  if (!act.length) return head("Wikelo Tracker", "Active board") + `<div class="panel empty"><div class="big">◇</div><h3>No active projects</h3><p>Pick one or more Wikelo projects and every material you need shows up here in one list.</p><p class="mt"><button class="btn primary" data-nav-go="browse">Browse projects</button></p></div>`;
  const rows = rollup();
  const doneCount = rows.filter(r => r.done).length;
  const fav = rows.find(r => r.item === "Wikelo Favor");
  const favLeft = fav ? Math.max(0, fav.need - fav.have) : 0;
  const bit = rows.find(r => r.item === "Polaris Bit");
  const bitLeft = bit ? Math.max(0, bit.need - bit.have) : 0;
  const readyProjects = act.filter(p => projectProgress(p).ready === p.mats.length).length;

  let html = head("Wikelo Tracker", "Active board", `<button class="btn" data-nav-go="browse">＋ Add projects</button>`);
  html += `<div class="stats">
    <div class="stat"><div class="k">Active projects</div><div class="v">${act.length}</div></div>
    <div class="stat green"><div class="k">Materials ready</div><div class="v">${doneCount}<small> / ${rows.length}</small></div></div>
    <div class="stat amber"><div class="k">Favors still needed</div><div class="v">${fmt(favLeft)}<small>${fav ? ` / ${fmt(fav.need)}` : ""}</small></div></div>
    ${bit ? `<div class="stat violet"><div class="k">Polaris Bits needed</div><div class="v">${fmt(bitLeft)}<small> / ${fmt(bit.need)}</small></div></div>` : `<div class="stat violet"><div class="k">Ready to hand in</div><div class="v">${readyProjects}<small> / ${act.length}</small></div></div>`}
  </div>`;

  html += `<div class="panel"><div class="panel-title">Active projects</div><div class="pgrid">` + act.map(p => {
    const pr = projectProgress(p), ready = pr.ready === pr.total;
    return `<div class="pcard ${ready ? "ready" : ""}">
      <div class="ph"><div class="pn" data-act="details" data-id="${esc(p.id)}" title="Show requirements">${esc(p.name)}</div><button class="x-btn" title="Remove from active" data-act="deactivate" data-id="${esc(p.id)}">✕</button></div>
      <div class="rw">→ <b>${esc(p.reward)}</b></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${catTag(p.cat)}${favorCost(p) ? `<span class="tag fav">${fmt(favorCost(p))} favors</span>` : ""}${p.rep ? `<span class="tag rep">${esc(p.rep)}</span>` : ""}</div>
      <div class="pf"><div class="bar ${ready ? "full" : ""}"><i style="width:${(pr.pct * 100).toFixed(1)}%"></i></div><span>${pr.ready}/${pr.total}</span></div>
      <div class="acts"><button class="btn sm ${ready ? "good" : "ghost"}" data-act="complete" data-id="${esc(p.id)}">✓ Mark complete</button><button class="btn sm ghost" data-act="details" data-id="${esc(p.id)}">Details</button></div>
    </div>`;
  }).join("") + `</div></div>`;

  if (favLeft > 0 || bitLeft > 0){
    const n = Math.ceil(favLeft);
    html += `<div class="note-box info mt">`;
    if (favLeft > 0) html += `<b>${fmt(favLeft)} Wikelo Favor${favLeft === 1 ? "" : "s"} to go.</b> That's ${n * 50} MG Scrip, <i>or</i> ${n * 50} Council Scrip, <i>or</i> ${n * 50} Carinite, <i>or</i> ${n * 12} Irradiated Valakkar Pearl (Grade AA), through the Currency contracts. `;
    if (bitLeft > 0) html += `<b>${fmt(bitLeft)} Polaris Bit${bitLeft === 1 ? "" : "s"} to go:</b> ${fmt(Math.ceil(bitLeft) * 24)} SCU Quantainium.`;
    html += `</div>`;
  }

  let list = rows.slice();
  if (UI.matFilter === "needed") list = list.filter(r => !r.done || KEEP.has(r.item));
  if (UI.matFilter === "acquired") list = list.filter(r => r.done || KEEP.has(r.item));
  if (UI.matQ) { const q = UI.matQ.toLowerCase(); list = list.filter(r => r.item.toLowerCase().includes(q) || (S.inv[r.item]?.loc || "").toLowerCase().includes(q) || r.srcs.some(s => s.toLowerCase().includes(q))); }
  list.sort((a,b) => (a.done - b.done) || a.item.localeCompare(b.item));

  html += `<div class="panel mt"><div class="panel-title">Materials manifest · all active projects</div>
    <div class="toolbar">
      <div class="search"><input class="inp" placeholder="Filter materials, locations or projects" value="${esc(UI.matQ)}" data-fkey="matq" data-input="matQ"></div>
      <div class="chips">
        ${[["needed","Still needed", rows.length - doneCount],["acquired","Acquired", doneCount],["all","All", rows.length]].map(([k,l,n]) => `<button class="chip ${UI.matFilter === k ? "on" : ""}" data-matfilter="${k}">${l}<span class="n">${n}</span></button>`).join("")}
      </div>
    </div>
    <div class="mat-head"><span></span><span>Material</span><span>Have / Need</span><span>Progress</span><span>Stored at</span></div>
    <div class="mats">${list.length ? list.map(matRow).join("") : `<div class="empty" style="padding:26px">${UI.matFilter === "needed" ? "Everything on the manifest is acquired. Hand it in to Wikelo!" : "Nothing matches."}</div>`}</div>
    <p class="hint mt">One count per material, shared by every project. Tick for the full amount, or use − / +. Pick where it's stored. Click a name to see where to get it.</p>
  </div>`;
  return html;
}
function matRow(r){
  const i = inv(r.item), part = !r.done && r.have > 0;
  const subs = [];
  for (const s of r.srcs) subs.push(`<span class="u" title="${esc(s)}">${esc(s)}</span>`);
  for (const c of r.craft) subs.push(`<span class="u cr" title="Crafting ingredient">⚙ craft → ${esc(c)}</span>`);
  if (r.quality) subs.push(`<span class="u q">min ${esc(r.quality)}</span>`);
  if (r.recipe) subs.push(`<span class="u cr">⚙ fabricated: ingredients listed below</span>`);
  const step = r.unit ? 0.1 : 1;
  return `<div class="mat-row ${r.done ? "done" : part ? "part" : ""} ${r.recipe ? "crafted" : ""}">
    <label class="chk" title="${r.done ? "Mark as not acquired" : "Mark full amount acquired"}"><input type="checkbox" data-act="tick" data-item="${esc(r.item)}" data-need="${r.need}" data-fkey="tick::${esc(r.item)}" ${r.done ? "checked" : ""}><span></span></label>
    <div><div class="mn">${mat(r.item)}</div><div class="msub">${subs.join("")}</div></div>
    <div class="qty"><button tabindex="-1" data-act="dec" data-item="${esc(r.item)}" data-step="${step}" title="−${step}">−</button><input class="inp have" type="number" min="0" step="${step}" value="${fmt(r.have)}" data-item="${esc(r.item)}" data-fkey="have::${esc(r.item)}" data-change="have"><button tabindex="-1" class="plus" data-act="inc" data-item="${esc(r.item)}" data-step="${step}" title="+${step}">+</button><span class="need">/ <b>${r.unit ? fmt(r.need) + " SCU" : fmt(r.need)}</b></span></div>
    <div class="prog"><div class="bar ${r.done ? "full" : ""}"><i style="width:${(r.pct * 100).toFixed(1)}%"></i></div><div class="pct">${Math.round(r.pct * 100)}%</div></div>
    ${placesUI(r.item)}
  </div>`;
}

/* ---------- Browse ---------- */
function viewBrowse(){
  const q = UI.q.trim().toLowerCase();
  let list = allProjects();
  if (UI.cat !== "All") list = list.filter(p => p.cat === UI.cat);
  if (UI.onlyActive) list = list.filter(p => isActive(p.id));
  const repHidden = list.filter(p => !repOk(p)).length;
  list = list.filter(repOk);
  if (q) list = list.filter(p => (p.name + " " + p.reward + " " + p.cat + " " + p.mats.map(m => m.item).join(" ")).toLowerCase().includes(q));
  const sorters = {
    favors: (a,b) => favorCost(a) - favorCost(b) || a.name.localeCompare(b.name),
    name: (a,b) => a.name.localeCompare(b.name),
    category: (a,b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat) || favorCost(a) - favorCost(b),
    items: (a,b) => a.mats.length - b.mats.length || a.name.localeCompare(b.name),
  };
  list.sort(sorters[UI.sort] || sorters.favors);
  const counts = {All: allProjects().length}; for (const c of CATS) counts[c] = allProjects().filter(p => p.cat === c).length;
  const title = UI.cat === "All" ? "Browse projects" : UI.cat;
  let html = head("Wikelo Tracker", title, `<span class="muted mono" style="font-size:12px">${S.active.length} active</span>${S.active.length ? `<button class="btn primary" data-nav-go="active">View manifest →</button>` : ""}`);
  html += `<div class="toolbar">
    <div class="search"><input class="inp" placeholder="Search projects, rewards and materials  ( / )" value="${esc(UI.q)}" data-fkey="search" data-input="q" id="searchBox"></div>
    <select class="inp" data-change="sort" title="Sort">
      ${[["favors","Sort: favor cost"],["name","Sort: name"],["category","Sort: category"],["items","Sort: fewest items"]].map(([k,l]) => `<option value="${k}" ${UI.sort === k ? "selected" : ""}>${l}</option>`).join("")}
    </select>
    <select class="inp" data-change="rep" title="Hide contracts that need more Wikelo reputation than you have">
      ${[["all","Any reputation"], ...(fxStanding() ? [["fx", `My rep from Factions: ${fxStanding().rank}`]] : []), ["0","My rep: new customer"],["1","My rep: Very Good Customer"],["2","My rep: Very Best Customer"]].map(([k,l]) => `<option value="${k}" ${String(UI.rep) === k ? "selected" : ""}>${esc(l)}</option>`).join("")}
    </select>
    <button class="chip ${UI.onlyActive ? "on" : ""}" data-act="onlyActive">Active only</button>
  </div>${repHidden ? `<div class="hint" style="margin:-6px 0 12px">${repHidden} contract${repHidden === 1 ? "" : "s"} hidden because ${repHidden === 1 ? "it needs" : "they need"} more reputation than you've set.</div>` : ""}
  <div class="chips" style="margin-bottom:14px">${["All", ...CATS].filter(c => c === "All" || counts[c]).map(c => `<button class="chip ${UI.cat === c ? "on" : ""}" data-cat="${esc(c)}">${c === "All" ? "All" : CAT_ICON[c] + " " + esc(c)}<span class="n">${counts[c]}</span></button>`).join("")}</div>`;
  if (!list.length) return html + `<div class="panel empty"><div class="big">∅</div><h3>No matches</h3><p>Try a different search or category.</p></div>`;
  html += `<div class="plist">` + list.map(p => {
    const on = isActive(p.id), open = UI.open.has(p.id), fc = favorCost(p), done = S.completed[p.id] || 0, pr = projectProgress(p);
    return `<div class="prow ${on ? "on" : ""} ${open ? "open" : ""}">
      <div class="prow-main" data-act="expand" data-id="${esc(p.id)}">
        <button class="act-tgl" data-act="toggle" data-id="${esc(p.id)}">${on ? "◆ Active" : "◇ Activate"}</button>
        <div><div class="prow-name">${esc(p.name)}</div><div class="prow-rw">→ ${esc(p.reward)}</div></div>
        <div class="prow-tags">${catTag(p.cat)}${fc ? `<span class="tag fav">${fmt(fc)} fav</span>` : ""}${p.rep ? `<span class="tag rep">${esc(p.rep)}</span>` : ""}${p.note ? `<span class="tag note" title="${esc(p.note)}">note</span>` : ""}${done ? `<span class="tag done">done ×${done}</span>` : ""}<span class="tag">${pr.ready}/${p.mats.length} ready</span><span class="chev">▶</span></div>
      </div>
      <div class="prow-body">${reqList(p)}</div>
    </div>`;
  }).join("") + `</div>`;
  return html;
}
function reqList(p){
  let h = `<div class="req">` + p.mats.map(m => {
    const hv = have(m.item), ok = hv >= m.q - EPS;
    return `<div><span class="q">${qtyLabel(m.q, m.unit)}</span><span>${mat(m.item)}</span><span class="ok ${ok ? "y" : ""}">${ok ? "✓ " : ""}${fmt(hv)}/${fmt(m.q)}</span></div>`;
  }).join("") + `</div>`;
  for (const m of p.mats){
    const rec = RECIPES[m.item];
    if (rec) h += `<div class="note-box info">⚙ <b>${esc(m.item)}</b> fabricator recipe (${esc(rec.time)}): ${rec.list.map(x => `${qtyLabel(x.q, x.unit)} ${mat(x.item)}${rec.quality?.[x.item] ? ` (${esc(rec.quality[x.item])})` : ""}`).join(", ")}</div>`;
  }
  if (p.note) h += `<div class="note-box">${esc(p.note)}</div>`;
  if (p.builtin && p.cat !== "Custom") h += `<div style="margin-top:10px"><button class="btn sm ghost" data-mission="${esc(p.name)}" data-mtitle="${esc(p.name)}">Contract details in Missions →</button></div>`;
  if (!p.builtin) h += `<div style="margin-top:10px"><button class="btn sm ghost" data-act="editCustom" data-id="${esc(p.id)}">✎ Edit custom project</button></div>`;
  return h;
}

/* ---------- Inventory ---------- */
function viewInventory(){
  const names = UI.invAll ? allMaterialNames() : Object.keys(S.inv).sort((a,b) => a.localeCompare(b));
  const q = UI.matQ.toLowerCase();
  const list = names.filter(n => !q || n.toLowerCase().includes(q) || (S.inv[n]?.loc || "").toLowerCase().includes(q));
  const need = {}; for (const r of rollup()) need[r.item] = r.need;
  let html = head("Wikelo Tracker", "Inventory", `<button class="chip ${UI.invAll ? "on" : ""}" data-act="invAll">Show every known material</button>`);
  html += `<div class="panel inv-mode"><div class="toolbar"><div class="search"><input class="inp" placeholder="Filter materials or locations" value="${esc(UI.matQ)}" data-fkey="invq" data-input="matQ"></div></div>`;
  if (!list.length){
    html += `<div class="empty" style="padding:30px">${UI.invAll ? "Nothing matches." : "Nothing tracked yet. Turn on <b>Show every known material</b> to log materials you already own."}</div>`;
  } else {
    html += `<div class="mat-head"><span>Material</span><span>Have</span><span>Stored at</span></div><div class="mats">` + list.map(n => {
      const i = inv(n), u = unitOf(n), step = u ? 0.1 : 1, nd = need[n];
      return `<div class="mat-row ${nd != null && i.have >= nd - EPS ? "done" : i.have ? "part" : ""}">
        <div><div class="mn">${mat(n)}</div><div class="msub">${nd != null ? `<span class="u">active need ${fmt(nd)}${u ? " SCU" : ""}</span>` : ""}${u ? `<span class="u">SCU</span>` : ""}</div></div>
        <div class="qty"><button tabindex="-1" data-act="dec" data-item="${esc(n)}" data-step="${step}">−</button><input class="inp have" type="number" min="0" step="${step}" value="${fmt(i.have)}" data-item="${esc(n)}" data-fkey="have::${esc(n)}" data-change="have"><button tabindex="-1" class="plus" data-act="inc" data-item="${esc(n)}" data-step="${step}">+</button></div>
        ${placesUI(n)}
      </div>`;
    }).join("") + `</div>`;
  }
  html += `<p class="hint mt">Track what you already own, even for projects that aren't active yet. Everything here also shows in Item Tracker. ${UIx.help(`Locations list every city, station, planet and moon${Inv.LOCS.src === "uex" ? " (stations and cities from UEX, so new ones appear after a patch)" : ""}. Temporary sites like Onyx facilities and ASD labs aren't included. Add a place more than once for stock split across several stations. Anything you log in Item Tracker can be set aside for a project.`)}</p></div>`;
  return html;
}
function viewStorage(){
  const groups = {};
  for (const [loc, rows] of Object.entries(Inv.byLocation(TAG))) groups[loc] = rows.map(([k, x]) => [k, {have: +x.qty || 0}]);
  const keys = Object.keys(groups).sort((a,b) => (a.startsWith("—") - b.startsWith("—")) || a.localeCompare(b));
  let html = head("Wikelo Tracker", "Storage", `<button class="btn" data-nav-go="inventory">Edit inventory</button>`);
  if (!keys.length) return html + `<div class="panel empty"><div class="big">◈</div><h3>No stored materials yet</h3><p>Pick a location in any material's "Stored at" list and it gets grouped here.</p></div>`;
  html += `<div class="lgrid">` + keys.map(loc => `<div class="panel lcard"><h4>${esc(loc)}</h4><ul>${groups[loc].sort((a,b) => a[0].localeCompare(b[0])).map(([k,r]) => `<li><span>${mat(k)}</span><span>${fmt(r.have)}${unitOf(k) ? " SCU" : ""}</span></li>`).join("")}</ul></div>`).join("") + `</div>`;
  return html;
}

/* ---------- Completed ---------- */
function viewCompleted(){
  const done = Object.entries(S.completed).filter(([id,n]) => n > 0 && byId[id]).map(([id,n]) => [byId[id], n]).sort((a,b) => a[0].name.localeCompare(b[0].name));
  let html = head("Wikelo Tracker", "Completed");
  if (!done.length) return html + `<div class="panel empty"><div class="big">✓</div><h3>Nothing handed in yet</h3><p>Use <b>Mark complete</b> on the Active board when Wikelo accepts a delivery.</p></div>`;
  html += `<div class="plist">` + done.map(([p,n]) => `<div class="prow"><div class="prow-main" style="cursor:default"><span class="tag done" style="justify-self:start">× ${n}</span><div><div class="prow-name">${esc(p.name)}</div><div class="prow-rw">→ ${esc(p.reward)}</div></div><div class="prow-tags">${catTag(p.cat)}<button class="btn sm ghost" data-act="uncomplete" data-id="${esc(p.id)}">Undo one</button>${isActive(p.id) ? "" : `<button class="btn sm" data-act="toggle" data-id="${esc(p.id)}">Activate again</button>`}</div></div></div>`).join("") + `</div>`;
  return html;
}

/* ---------- Custom projects ---------- */
function viewCustom(){
  const e = UI.editCustom ? S.custom.find(p => p.id === UI.editCustom) : null;
  const matsText = e ? e.mats.map(m => m.unit ? `${fmt(m.q)} SCU ${m.item}` : `${fmt(m.q)}x ${m.item}`).join("\n") : "";
  let html = head("Wikelo Tracker", "Custom projects");
  html += `<div class="two-col"><div class="panel"><div class="panel-title">${e ? "Edit project" : "Add a project"}</div>
    <p class="hint" style="margin-top:0">For when a patch adds or changes a Wikelo contract before this data is updated. Custom projects work like built-in ones and are kept in your save file.</p>
    <div class="form-grid">
      <div class="field"><label>Contract name</label><input class="inp" id="cName" value="${esc(e?.name || "")}" placeholder="e.g. Shiny New Ship"></div>
      <div class="field"><label>Category</label><select class="inp" id="cCat">${CATS.map(c => `<option ${((e?.cat) || "Custom") === c ? "selected" : ""}>${c}</option>`).join("")}</select></div>
    </div>
    <div class="form-grid mt">
      <div class="field"><label>Reward</label><input class="inp" id="cReward" value="${esc(e?.reward || "")}" placeholder="e.g. Anvil Something Wikelo Special"></div>
      <div class="field"><label>Reputation needed (optional)</label><input class="inp" id="cRep" value="${esc(e?.rep || "")}" placeholder="e.g. Very Good Customer"></div>
    </div>
    <div class="field mt"><label>Materials, one per line</label><textarea class="inp" id="cMats" rows="8" placeholder="10x Wikelo Favor&#10;5x ASD Secure Drive&#10;24 SCU Quantainium">${esc(matsText)}</textarea></div>
    <div class="field mt"><label>Note (optional)</label><input class="inp" id="cNote" value="${esc(e?.note || "")}"></div>
    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn primary" data-act="saveCustom">${e ? "Save changes" : "＋ Add project"}</button>${e ? `<button class="btn ghost" data-act="cancelCustom">Cancel</button><button class="btn warn" data-act="deleteCustom" data-id="${esc(e.id)}">Delete</button>` : ""}</div>
  </div>
  <div class="panel"><div class="panel-title">Your custom projects</div>${S.custom.length ? `<div class="plist">${S.custom.map(p => `<div class="prow ${isActive(p.id) ? "on" : ""}"><div class="prow-main" style="cursor:default"><button class="act-tgl" data-act="toggle" data-id="${esc(p.id)}">${isActive(p.id) ? "◆ Active" : "◇ Activate"}</button><div><div class="prow-name">${esc(p.name)}</div><div class="prow-rw">${p.mats.length} materials${p.reward ? " → " + esc(p.reward) : ""}</div></div><div class="prow-tags"><button class="btn sm ghost" data-act="editCustom" data-id="${esc(p.id)}">Edit</button></div></div></div>`).join("")}</div>` : `<div class="empty" style="padding:30px">None yet.</div>`}</div></div>`;
  return html;
}

/* ---------- Save / export / import ---------- */
function viewTransfer(){
  const text = serialize();
  let html = head("Wikelo Tracker", "Save & import");
  html += `<div class="two-col"><div class="panel"><div class="panel-title">Save file</div>
    <div class="kv">
      <b>Mode</b><span>${STORE.mode === "file" ? "Desktop app: saves automatically to a text file next to the program" : "Browser: saves automatically to this browser's local storage"}</span>
      ${STORE.mode === "file" ? `<b>File</b><code>${esc(STORE.path)}</code><b>Exports</b><code>${esc(STORE.exportDir)}</code>` : ""}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px">
      <button class="btn primary" data-act="export">⇩ Export to file</button>
      <button class="btn" data-act="copy">⧉ Copy text</button>
      ${STORE.mode === "file" ? `<button class="btn ghost" data-act="openFolder">Open exports folder</button>` : ""}
    </div>
    <div class="field mt"><label>Current save (markdown-style text)</label><textarea class="inp" rows="16" readonly>${esc(text)}</textarea></div>
  </div>
  <div class="panel"><div class="panel-title">Import</div>
    <p class="hint" style="margin-top:0">Load a <b>.md</b> or <b>.txt</b> export, or paste the text below. <b>Merge</b> adds to what you have (imported counts win). <b>Replace</b> overwrites everything.</p>
    <div class="field"><label>From file</label><input class="inp" type="file" id="impFile" accept=".md,.txt,text/plain,text/markdown" style="width:100%"></div>
    <div class="field mt"><label>Or paste text</label><textarea class="inp" id="impText" rows="11" placeholder="# Wikelo Tracker&#10;## Active Projects&#10;- Guardian Wik-X&#10;..."></textarea></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn primary" data-act="import" data-mode="merge">Merge import</button><button class="btn" data-act="import" data-mode="replace">Replace with import</button></div>
    <div class="panel-title mt" style="margin-top:28px">Danger zone</div>
    <button class="btn warn" data-act="reset">Reset all progress</button>
  </div></div>`;
  return html;
}

/* ---------- About ---------- */
function viewAbout(){
  const unverified = BUILTIN.filter(p => p.note && /Confirm in game/.test(p.note)).map(p => p.name);
  let html = head("Wikelo Tracker", "Data Source");
  html += `<div class="two-col"><div class="panel"><div class="panel-title">Dataset</div>
    <div class="kv"><b>Game data</b><span>${DATA.game ? (DATA.builtin ? "Built into Ether Link · " : "Your game files · ") + esc(DATA.version) : "Star Citizen Alpha " + DATA.version}</span><b>Compiled</b><span>${DATA.date}</span><b>Projects</b><span>${BUILTIN.length} built-in · ${S.custom.length} custom</span></div>
    ${DATA.game ? `<p class="hint mt">Read from Wikelo's contract records in the game files. If a contract card in game disagrees with this list, the card wins. Add or override projects under <b>Custom projects</b>.</p>`
      : `<p class="hint mt">The list follows the Star Citizen Wiki's Wikelo contract tables.</p>
    <p class="hint"><b>Double-check in game:</b> ${unverified.map(esc).join(", ")} are in older guides but not the wiki's current table. If a contract card disagrees, the card wins. Add or change projects under <b>Custom projects</b>.</p>`}
    <p class="hint">Emporium stations: Dasi (near Hurston), Selo (near Yela), Kinga (near microTech). Deliveries go in the freight elevator of the station where you accepted the contract.</p>
  </div>
  <div class="panel"><div class="panel-title">Sources</div><ul style="margin:0;padding-left:18px;line-height:1.9">${(DATA.game ? WK_SOURCES.filter(([t]) => /^Star Citizen Wiki/.test(t)) : WK_SOURCES).map(([t,u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a></li>`).join("")}</ul>
  <p class="hint mt">This is a fan-made tracker. It isn't affiliated with Cloud Imperium Games or Roberts Space Industries.</p></div></div>`;
  return html;
}

/* =====================================================================
   Modal & toast
   ===================================================================== */
function showDetails(id){
  const p = byId[id]; if (!p) return;
  modal(p.name, `<div class="rw muted" style="margin-bottom:10px">→ ${esc(p.reward)}</div><div style="display:flex;gap:6px;margin-bottom:12px;flex-wrap:wrap">${catTag(p.cat)}${p.rep ? `<span class="tag rep">${esc(p.rep)}</span>` : ""}</div>${reqList(p)}`,
    [{label: isActive(id) ? "Deactivate" : "Activate", cls:"ghost", onClick: () => toggleActive(id)}, {label:"Close", cls:"primary"}]);
}
function completeFlow(id){
  const p = byId[id]; if (!p) return;
  const gives = p.gives;
  modal("Hand in: " + p.name, `
    <p class="hint" style="margin-top:0">This logs <b>${esc(p.name)}</b> as completed.</p>
    <label class="opt"><span class="chk"><input type="checkbox" id="optDeduct" checked><span></span></span>Remove the handed-in materials from my inventory counts</label>
    ${gives ? `<label class="opt"><span class="chk"><input type="checkbox" id="optGive" checked><span></span></span>Add the reward to my inventory (+${gives[0]} ${esc(gives[1])})</label>
    <label class="opt"><span class="chk"><input type="checkbox" id="optKeep" checked><span></span></span>Keep this contract active (it can be repeated)</label>` : ""}`,
    [{label:"Cancel", cls:"ghost"}, {label:"✓ Complete", cls:"good", onClick: m => {
      if (m.querySelector("#optDeduct")?.checked) for (const x of p.mats) if (have(x.item)) Inv.setTotal(x.item, Math.max(0, have(x.item) - x.q), TAG);
      if (gives && m.querySelector("#optGive")?.checked) Inv.add(gives[1], "", gives[0], {for: TAG});
      const keep = gives && m.querySelector("#optKeep")?.checked;
      if (!keep) S.active = S.active.filter(x => x !== id);
      S.completed[id] = (S.completed[id] || 0) + 1;
      changed(); toast(`Completed ${p.name}. Wikelo is pleased.`);
    }}]);
}

/* =====================================================================
   Events (delegated)
   ===================================================================== */
async function onClick(e){
  const navGo = e.target.closest("[data-nav-go]"); if (navGo) return go(navGo.dataset.navGo);
  const cat = e.target.closest("[data-cat]"); if (cat){ UI.cat = cat.dataset.cat; saveUI(); return render(); }
  const mf = e.target.closest("[data-matfilter]"); if (mf){ KEEP.clear(); UI.matFilter = mf.dataset.matfilter; saveUI(); return render(); }
  const a = e.target.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act, id = a.dataset.id, item = a.dataset.item;
  switch (act){
    case "toggle": e.stopPropagation(); toggleActive(id); if (isActive(id)) toast(`${byId[id].name} is now active`); break;
    case "expand": if (e.target.closest("button")) return; UI.open.has(id) ? UI.open.delete(id) : UI.open.add(id); render(); break;
    case "deactivate": toggleActive(id); break;
    case "details": showDetails(id); break;
    case "complete": completeFlow(id); break;
    case "uncomplete": S.completed[id] = Math.max(0, (S.completed[id] || 0) - 1); if (!S.completed[id]) delete S.completed[id]; changed(); break;
    case "inc": setHave(item, have(item) + +a.dataset.step); break;
    case "dec": setHave(item, have(item) - +a.dataset.step); break;
    case "tick": break; // handled in change
    case "onlyActive": UI.onlyActive = !UI.onlyActive; saveUI(); render(); break;
    case "invAll": UI.invAll = !UI.invAll; saveUI(); render(); break;
    case "editCustom": UI.editCustom = id; UI.view = "custom"; closeModal(); render(); main.scrollTop = 0; break;
    case "cancelCustom": UI.editCustom = null; render(); break;
    case "saveCustom": saveCustom(); break;
    case "deleteCustom": modal("Delete custom project?", `<p class="hint">${esc(byId[id]?.name)} will be removed from your projects and save file.</p>`, [{label:"Cancel", cls:"ghost"}, {label:"Delete", cls:"warn", onClick: () => { S.custom = S.custom.filter(p => p.id !== id); delete S.completed[id]; UI.editCustom = null; reindex(); changed(); }}]); break;
    case "export": exportFile(); break;
    case "copy": try { await navigator.clipboard.writeText(serialize()); toast("Save text copied to clipboard"); } catch(err){ toast("Clipboard unavailable. Select the text box and copy it by hand.", true); } break;
    case "openFolder": fetch("/api/open-folder", {method:"POST", headers:{"X-Token":STORE.token}}).catch(() => {}); break;
    case "import": doImport(a.dataset.mode); break;
    case "reset": modal("Reset all progress?", `<p class="hint">This clears active projects, completions, inventory and custom projects. Export first if you might want them back.</p>`, [{label:"Cancel", cls:"ghost"}, {label:"Reset everything", cls:"warn", onClick: () => { S = freshState(); reindex(); changed(); toast("Tracker reset"); }}]); break;
  }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.act === "tick"){ const need = +t.dataset.need; setHave(t.dataset.item, t.checked ? Math.max(have(t.dataset.item), need) : 0); return; }
  if (t.dataset.change === "have"){ setHave(t.dataset.item, t.value); return; }
  if (t.dataset.change === "sort"){ UI.sort = t.value; saveUI(); render(); return; }
  if (t.dataset.change === "rep"){ UI.rep = t.value; saveUI(); render(); return; }
}
function onInput(e){
  const t = e.target, k = t.dataset.input; if (!k) return;
  UI[k] = t.value; saveUI(); queueRender();
}
function onKey(e){
  if (e.target.dataset?.change === "have" && e.key === "Enter") e.target.blur();
}

function saveCustom(){
  const name = $("#cName").value.trim();
  const mats = parseMats($("#cMats").value);
  if (!name) return toast("Give the project a name", true);
  if (!mats.length) return toast("Add at least one material", true);
  const i = UI.editCustom ? S.custom.findIndex(p => p.id === UI.editCustom) : -1;
  const editing = i >= 0 ? UI.editCustom : null;     // the project may have been deleted in another window
  /* custom names can match a built-in one (ids are namespaced), but not another custom project */
  if (S.custom.some(p => p.id !== editing && nameKey(p.name) === nameKey(name))) return toast("A custom project with that name already exists", true);
  const id = editing || customId(name, x => !!byId[x] || S.custom.some(p => p.id === x));
  const proj = {id, name, cat:$("#cCat").value, reward:$("#cReward").value.trim(), rep:$("#cRep").value.trim(), note:$("#cNote").value.trim(), mats, builtin:false};
  if (editing) S.custom[i] = proj;
  else S.custom.push(proj);
  UI.editCustom = null; reindex(); changed(); toast(editing ? "Project updated" : `Added ${name}`);
}
async function exportFile(){
  const text = serialize();
  const d = new Date(), p = n => String(n).padStart(2,"0");
  const fname = `wikelo-tracker-${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.md`;
  if (STORE.mode === "file"){
    try {
      const r = await fetch("/api/export", {method:"POST", headers:{"X-Token":STORE.token,"Content-Type":"text/plain; charset=utf-8","X-Filename":fname}, body:text});
      if (!r.ok) throw new Error(await r.text());
      const j = await r.json(); toast("Exported to " + j.path); return;
    } catch(e){ toast("Export failed: " + (e.message || e), true); return; }
  }
  const url = URL.createObjectURL(new Blob([text], {type:"text/markdown"}));
  const a = document.createElement("a"); a.href = url; a.download = fname; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast("Downloaded " + fname);
}
async function doImport(mode){
  let text = $("#impText").value.trim();
  const f = $("#impFile").files?.[0];
  if (!text && f){ if (f.size > MAX_IMPORT) return toast("That file is too big to be a tracker save (over 1 MB)", true); text = await f.text(); }
  if (!text) return toast("Choose a file or paste some text first", true);
  if (text.length > MAX_IMPORT) return toast("That's too much text to be a tracker save (over 1 MB)", true);
  if (text.includes("\0")) return toast("That isn't a tracker save (it looks like a binary file)", true);
  const parsed = parseSave(text);
  const n = parsed.active.length + Object.keys(parsed.inv).length + parsed.custom.length + Object.keys(parsed.completed).length;
  if (!n) return toast("Couldn't find any tracker data in that text", true);
  modal(mode === "replace" ? "Replace with import?" : "Merge import?", `
    <div class="kv"><b>Active</b><span>${parsed.active.length} projects</span><b>Completed</b><span>${Object.keys(parsed.completed).length} projects</span><b>Inventory</b><span>${Object.keys(parsed.inv).length} materials</span><b>Custom</b><span>${parsed.custom.length} projects</span></div>
    ${parsed.truncated ? `<div class="note-box">Only the first ${fmt(MAX_ROWS)} lines were read.</div>` : ""}
    ${parsed.unknown.length ? `<div class="note-box">Names not recognized, so they'll be skipped: ${parsed.unknown.map(esc).join(", ")}</div>` : ""}`,
    [{label:"Cancel", cls:"ghost"}, {label: mode === "replace" ? "Replace" : "Merge", cls: mode === "replace" ? "warn" : "primary", onClick: () => { applyParsed(parsed, mode); toast("Import complete"); }}]);
}

async function init(){
  main = App.main;
  const text = await loadInitial();
  loadGame().then(ok => ok ? afterGame() : (reindex(), App.cur?.id === "wikelo" && App.queueRender()));
  if (text){ const parsed = parseSave(text); S = bindInv({active:parsed.active, completed:parsed.completed, custom:parsed.custom});
    /* first run with the shared inventory: bring the save file's materials over once */
    if (!Inv.flags.wikeloImported){ Inv.replaceTagged(TAG, rowsOf(parsed.inv)); Inv.flags.wikeloImported = true; App.saveSettings(); } }
  else if (!Inv.flags.wikeloImported){ Inv.flags.wikeloImported = true; }
  reindex();
  Inv.addCatalog("Wikelo", () => allMaterialNames().map(n => ({name: n, kind: "Wikelo material"})));
}
function flush(){ if (saveTimer) doSave(); }
/* another window saved the tracker: reload it, unless this one has unsaved edits */
async function onSync(type){
  if (type !== "wikelo" || saveTimer) return;
  const text = await loadInitial();
  const parsed = parseSave(text || "");
  S = bindInv({active:parsed.active, completed:parsed.completed, custom:parsed.custom});   // inventory syncs through the shared settings
  reindex();
  if (App.cur?.id === "wikelo") App.queueRender();
}
function focusSearch(){ if (UI.view !== "browse") App.nav("browse"); setTimeout(() => $("#searchBox")?.focus(), 0); }

App.register({
  id: "wikelo", name: "Wikelo Tracker", tagline: "Emporium projects", icon: "◆", theme: "wikelo", rgb: "41,211,255",
  desc: "Track Wikelo projects, the materials they need and where you stored them.",
  ui: UI, init, flush, onSync, nav: NAV, onNav, current: () => UI.view === "browse" && UI.cat !== "All" ? "cat:" + UI.cat : UI.view,
  render: () => {
    if (gameState === "pending" && UI.view !== "transfer") return UIx.loading("Reading Wikelo's contracts from your game files…");
    const V = {active:viewActive, browse:viewBrowse, inventory:viewInventory, storage:viewStorage, completed:viewCompleted, custom:viewCustom, transfer:viewTransfer, about:viewAbout}[UI.view] || viewActive;
    const note = App.desktop && (!DATA.game || DATA.builtin) ? `<div class="note-box warn" style="margin-bottom:12px">Showing the built-in ${DATA.builtin ? esc((String(DATA.version).match(/^(\d+\.\d+)/) || [])[1] || "") + " " : ""}list because your game files couldn't be read. Check the <a href="#" data-feature-go="systems" data-view="folder">game folder</a> in Systems.</div>` : "";
    return note + V(); },
  after: () => { Inv.loadLocations(); },
  onClick, onChange, onInput, onKey, focusSearch,
  badge: () => S.active.length ? S.active.length + " active" : "",
  sideFoot: () => (gameState === "pending" ? "READING GAME FILES…" : DATA.game && !DATA.builtin ? `DATA ${esc(DATA.version)} · GAME FILES` : `BUILT-IN ${esc(DATA.version)}`) + `<br>Press <kbd>/</kbd> to search`,
});

})();

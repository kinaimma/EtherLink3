"use strict";
/* Missions: search and browse every contract in the game (title, giver, type,
   where it's offered, reward, reputation, blueprint drops, hauling orders),
   from the Star Citizen Wiki API, which generates it from the game files each
   patch. Blueprints and the Wikelo Tracker open contracts here. */
(() => {
const UI = {view:"search", q:"", id:null, sys:"All", type:"All", legal:"All", bp:false, sort:"reward", bq:""};
const MS = {res:null, loading:false, err:"", req:0, meta:null};       // title search
const ALL = {list:null, loading:false, err:"", page:0, pages:0};       // every mission (browse)
const DET = {};                                                         // uuid → detail
const SYSTEMS = ["Stanton", "Pyro", "Nyx"];
let cfg;

function init(){
  cfg = App.sec("missions");
  cfg.recent = cfg.recent || [];
  if (cfg.q) UI.q = cfg.q;
  for (const key of ["sys", "type", "legal", "bp", "sort"]) if (cfg[key] != null) UI[key] = cfg[key];
}
const persist = () => App.saveSettings();
const FX = () => App.byId.factions;                                    // merged in: Missions › Factions
const here = () => App.cur?.id === "missions";
const rr = () => { if (here()) App.render(); };
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ""));
const sysName = s => { const n = String(s || "").replace(/\s*system$/i, "").trim(); return SYSTEMS.find(x => x.toLowerCase() === n.toLowerCase()) || n; };
const systemsOf = m => [...new Set((Array.isArray(m.star_systems) ? m.star_systems : []).map(x => sysName(typeof x === "string" ? x : x?.name)).filter(Boolean))];
const money = n => n ? fmtNum(n) + " aUEC" : "";
function reward(m){
  const a = +m.reward_min || 0, b = +m.reward_max || 0;
  if (!a && !b) return "";
  if (a && b && b > a) return `${fmtNum(a)}–${fmtNum(b)} aUEC`;
  return money(Math.max(a, b));
}
const typeOf = m => m.reward_scope || m.mission_type || "";
const giverOf = m => m.faction?.name || m.mission_giver || "";

/* ---------------- loading ---------------- */
const search = debounce(() => runSearch(), 350);
async function runSearch(){
  const q = UI.q.trim(); cfg.q = q; persist();
  if (q.length < 2){ MS.res = null; MS.err = ""; MS.loading = false; return rr(); }
  const id = ++MS.req; MS.loading = true; MS.err = ""; rr();
  try {
    const r = await App.wiki("/api/missions", {"filter[title]": q, "page[size]": 100});
    if (id !== MS.req) return;
    MS.res = r.data || []; MS.meta = r.meta || null;
  } catch(e){ if (id === MS.req) MS.err = e.message; }
  if (id === MS.req){ MS.loading = false; rr(); }
}
async function loadAll(force){
  if (ALL.loading || (ALL.list && !force) || !App.desktop) return;
  ALL.loading = true; ALL.err = ""; rr();
  try {
    // page 1 says how many there are; the rest come 4 at a time (the server caches each page for 12 h)
    const get = p => App.wiki("/api/missions", {"page[size]": 100, "page[number]": p});
    const first = await get(1), last = Math.min(first.meta?.last_page || 1, 80), pages = [first.data || []];
    ALL.page = 1; ALL.pages = last; rr();
    let next = 2, t = 0;
    const worker = async () => { while (next <= last){ const p = next++; pages[p - 1] = (await get(p)).data || []; ALL.page++;
      if (Date.now() - t > 400){ t = Date.now(); rr(); } } };
    await Promise.all([worker(), worker(), worker(), worker()]);
    ALL.list = pages.flat().filter(m => m.released !== false && !m.not_for_release && !m.work_in_progress);
  } catch(e){ ALL.err = e.message; }
  ALL.loading = false; rr();
}
async function loadDetail(id){
  if (DET[id] && !DET[id].error) return;
  DET[id] = {loading:true}; rr();
  try { const r = await App.wiki("/api/missions/" + encodeURIComponent(id)); DET[id] = r.data || r; remember(DET[id]); }
  catch(e){ DET[id] = {error: e.message}; }
  rr();
}
function remember(m){
  if (!m?.uuid) return;
  cfg.recent = [{id: m.uuid, title: m.title || "Mission"}, ...cfg.recent.filter(x => x.id !== m.uuid)].slice(0, 10); persist();
}

/* ---------------- grouping ---------------- */
/* The game has many copies of one contract (one per system, rank or location set): one row per title */
function groupByTitle(list){
  const by = new Map();
  for (const m of list){
    const key = (m.title || m.debug_name || "?").trim();
    let g = by.get(key);
    if (!g){ g = {title: key, items: [], sys: new Set(), types: new Set(), givers: new Set(), bp: false, illegal: false, rmin: 0, rmax: 0}; by.set(key, g); }
    g.items.push(m); for (const s of systemsOf(m)) g.sys.add(s);
    if (typeOf(m)) g.types.add(typeOf(m)); if (giverOf(m)) g.givers.add(giverOf(m));
    g.bp = g.bp || !!m.has_blueprints; g.illegal = g.illegal || m.illegal === true;
    const r = Math.max(+m.reward_min || 0, +m.reward_max || 0); if (r){ g.rmax = Math.max(g.rmax, r); g.rmin = g.rmin ? Math.min(g.rmin, r) : r; }
  }
  return [...by.values()];
}
function groupRow(g){
  const first = g.items[0];
  const rw = g.rmax ? (g.rmin && g.rmin < g.rmax ? `${fmtNum(g.rmin)}–${fmtNum(g.rmax)}` : fmtNum(g.rmax)) + " aUEC" : "";
  return `<div class="prow"><div class="prow-main" data-mopen="${esc(first.uuid)}" style="grid-template-columns:1fr auto">
    <div><div class="prow-name">${esc(g.title)}</div>
      <div class="prow-rw">${[...g.givers].slice(0, 2).map(esc).join(", ")}${g.items.length > 1 ? ` · ${g.items.length} versions` : ""}</div></div>
    <div class="prow-tags">${[...g.types].slice(0, 2).map(t => `<span class="tag acc">${esc(t)}</span>`).join("")}${[...g.sys].sort((a, b) => SYSTEMS.indexOf(a) - SYSTEMS.indexOf(b)).map(s => UIx.sys(s)).join("")}${g.bp ? `<span class="tag good" title="Can award blueprints">Blueprints</span>` : ""}${g.items.some(m => m.has_rewards && !(+m.reward_min || +m.reward_max)) ? `<span class="tag" title="Rewards items">Items</span>` : ""}${g.illegal ? `<span class="tag bad">Illegal</span>` : ""}${rw ? `<span class="tag fav">${rw}</span>` : ""}<span class="chev">▶</span></div>
  </div></div>`;
}

/* ---------------- views ---------------- */
/* Start page: quick search and what you looked at, plus an overview of every contract. The full list loads in the
   background as soon as Missions opens (and is cached for the session, the server caches the Wiki for 12 h), so
   Browse and the panels here fill in while you look around. */
function startPage(){
  if (!ALL.list && !ALL.loading && !ALL.err) setTimeout(() => loadAll(), 0);
  const L = ALL.list, G = L ? groupByTitle(L) : null;
  const caching = !L ? `<p class="hint">${ALL.err ? `Couldn't load the contract list: ${esc(ALL.err)} <button class="btn sm ghost" data-mreloadall>Retry</button>`
    : `<span class="spin sm"></span> Caching every contract${ALL.pages ? ` · page ${ALL.page} of ${ALL.pages}` : ""}…`}</p>` : "";
  const row = g => `<div class="prow"><div class="prow-main" data-mopen="${esc(g.items[0].uuid)}" style="grid-template-columns:minmax(0,1fr) auto"><div style="min-width:0"><div class="prow-name ms-nm">${esc(g.title)}</div>
    <div class="prow-rw">${[...g.givers].slice(0, 1).map(esc).join("")}${g.types.size ? " · " + esc([...g.types][0]) : ""}${g.items.length > 1 ? ` · ${g.items.length} versions` : ""}</div></div><b class="ms-rw">${g.rmax ? fmtNum(g.rmax) + " <small>aUEC</small>" : ""}</b></div></div>`;
  const chip = (attr, label, n) => `<button class="chip" ${attr}>${esc(label)}${n != null ? `<span class="n">${fmtNum(n)}</span>` : ""}</button>`;
  let h = `<div class="ms-start mt">`;
  h += `<div class="ms-col">`;
  h += `<div class="panel ms-a"><div class="panel-title">Quick search</div><div class="chips">${["Purchase Order","Bounty","Wikelo","Hauling","Salvage","Delivery","Defend","Rescue"].map(r => `<button class="chip" data-mquick="${esc(r)}">${esc(r)}</button>`).join("")}</div>
    <p class="hint mt">Every contract in the game files: who offers it, where, what it pays, the reputation you need and earn, the cargo for hauling jobs, and the odds of each blueprint drop.</p></div>`;
  h += `<div class="panel ms-b"><div class="panel-title">Recently viewed</div>${cfg.recent.length ? `<div class="plist">${cfg.recent.slice(0, 6).map(r => `<div class="prow"><div class="prow-main" data-mopen="${esc(r.id)}" style="grid-template-columns:1fr auto"><div class="prow-name">${esc(r.title)}</div><span class="chev">▶</span></div></div>`).join("")}</div>` : `<p class="muted">Contracts you open show up here.</p>`}</div></div>`;
  if (G){
    const types = [...new Set(L.map(typeOf).filter(Boolean))].map(t => [t, groupByTitle(L.filter(m => typeOf(m) === t)).length]).sort((a, b) => b[1] - a[1]);
    const sys = SYSTEMS.map(s => [s, groupByTitle(L.filter(m => systemsOf(m).includes(s))).length]);
    const bp = G.filter(g => g.bp), top = G.filter(g => !g.illegal && g.rmax).sort((a, b) => b.rmax - a.rmax).slice(0, 7);
    h += `<div class="panel ms-c"><div class="panel-title">Every contract <span class="muted mono" style="margin-left:auto;letter-spacing:.1em">${fmtNum(G.length)} · ${fmtNum(L.length)} versions</span></div>
      <label class="ms-lbl">By system</label><div class="chips">${sys.map(([s, n]) => `<button class="chip sys-chip c-${s.toLowerCase()}" data-mgo-sys="${s}">${s}<span class="n">${fmtNum(n)}</span></button>`).join("")}</div>
      <label class="ms-lbl">By type</label><div class="chips">${types.map(([t, n]) => chip(`data-mgo-type="${esc(t)}"`, t, n)).join("")}</div>
      <label class="ms-lbl">Blueprints</label><div class="chips">${chip("data-mgo-bp", "Awards blueprints", bp.length)}${chip(`data-mgo-legal="Illegal"`, "Illegal", G.filter(g => g.illegal).length)}</div></div>`;
    h += `<div class="panel ms-d"><div class="panel-title">Highest paying · legal</div><div class="plist">${top.map(row).join("")}</div></div>`;
    h += `<div class="panel ms-e"><div class="panel-title">Blueprint drops</div><div class="plist">${bp.sort((a, b) => b.rmax - a.rmax).slice(0, 7).map(row).join("")}</div></div>`;
  } else h += `<div class="panel ms-c ms-wait"><div class="panel-title">Every contract</div>${caching}</div>`;
  return h + `</div>`;
}
const needDesktop = t => App.desktop ? "" : UIx.head("Missions", t) + UIx.empty("◇", "Needs the desktop app", "Mission data loads through SCEtherLink.exe.");
function viewSearch(){
  const nd = needDesktop("Search"); if (nd) return nd;
  let h = UIx.head("Missions", "Search", MS.res ? `<span class="muted mono" style="font-size:12px">${fmtNum(MS.res.length)} result${MS.res.length === 1 ? "" : "s"}</span>` : "");
  h += `<div class="search big"><input class="inp" id="searchBox" placeholder="Search contracts  ( / )" value="${esc(UI.q)}" data-mq data-fkey="mq" autocomplete="off"></div>`;
  if (UI.q.trim().length < 2) return h + startPage();
  if (MS.loading) return h + `<div class="mt">${UIx.loading("Searching contracts…")}</div>`;
  if (MS.err) return h + `<div class="note-box bad mt">${esc(MS.err)} <button class="btn sm ghost" data-mretry>Retry</button></div>`;
  const groups = groupByTitle(MS.res || []);
  if (!groups.length) return h + `<div class="mt">${UIx.empty("∅", "No contracts found", `Nothing has “${esc(UI.q)}” in its title. Try one word, or Browse.`)}</div>`;
  h += `<div class="plist mt">${groups.map(groupRow).join("")}</div>`;
  if (MS.meta && MS.meta.total > (MS.res || []).length) h += `<p class="hint">Showing the first ${fmtNum(MS.res.length)} of ${fmtNum(MS.meta.total)} matches. Add another word to narrow it down.</p>`;
  return h;
}
function viewBrowse(){
  const nd = needDesktop("Browse"); if (nd) return nd;
  loadAll();
  let h = UIx.head("Missions", "Browse");
  if (ALL.err) return h + UIx.empty("⚠", "Couldn't load missions", esc(ALL.err), `<button class="btn" data-mreloadall>Try again</button>`);
  if (!ALL.list) return h + UIx.loading(`Loading every contract from the Star Citizen Wiki${ALL.pages ? ` (page ${ALL.page} of ${ALL.pages})` : ""}…`);
  const types = [...new Set(ALL.list.map(typeOf).filter(Boolean))].sort();
  let list = ALL.list;
  if (UI.sys !== "All") list = list.filter(m => systemsOf(m).includes(UI.sys));
  if (UI.type !== "All") list = list.filter(m => typeOf(m) === UI.type);
  if (UI.legal !== "All") list = list.filter(m => (UI.legal === "Illegal") === (m.illegal === true));
  if (UI.bp) list = list.filter(m => m.has_blueprints);
  const q = UI.bq.trim().toLowerCase();
  if (q) list = list.filter(m => [m.title, giverOf(m), typeOf(m)].some(x => String(x || "").toLowerCase().includes(q)));
  let groups = groupByTitle(list);
  const sorters = {reward: (a, b) => b.rmax - a.rmax || a.title.localeCompare(b.title), name: (a, b) => a.title.localeCompare(b.title), versions: (a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title)};
  groups.sort(sorters[UI.sort] || sorters.reward);
  const sysCount = s => groupByTitle(ALL.list.filter(m => s === "All" || systemsOf(m).includes(s))).length;
  h += `<div class="panel ar-ctl">
    <div class="ar-c"><label>System</label><div class="chips">${["All", ...SYSTEMS].map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${UI.sys === s ? "on" : ""}" data-msys="${s}">${s}<span class="n">${sysCount(s)}</span></button>`).join("")}</div></div>
    <div class="ar-c"><label>Type</label><select class="inp" data-mtype><option value="All">All types</option>${types.map(t => `<option ${UI.type === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
    <div class="ar-c"><label>Legality</label><div class="seg">${["All","Legal","Illegal"].map(v => `<button class="${UI.legal === v ? "on" : ""}" data-mlegal="${v}">${v}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Sort</label><select class="inp" data-msort>${[["reward","Highest reward"],["name","Name"],["versions","Most versions"]].map(([k, l]) => `<option value="${k}" ${UI.sort === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="ar-c grow"><label>Filter</label><input class="inp" placeholder="Filter by title, giver or type  ( / )" value="${esc(UI.bq)}" data-mbq data-fkey="mbq"></div>
    <label class="opt-chk ar-c"><input type="checkbox" data-mbp ${UI.bp ? "checked" : ""}> Awards blueprints</label></div>`;
  h += `<h3 class="ar-h">${fmtNum(groups.length)} contract${groups.length === 1 ? "" : "s"} <span class="muted">(${fmtNum(list.length)} versions)</span></h3>`;
  h += groups.length ? `<div class="plist">${groups.slice(0, 300).map(groupRow).join("")}</div>${groups.length > 300 ? `<p class="hint">Showing the first 300. Narrow it with the filters.</p>` : ""}` : UIx.empty("∅", "Nothing matches", "Loosen the filters.");
  return h;
}
/* Descriptions carry placeholders the game fills in when it offers the contract: "~mission(Destination|Address)" or
   "[DropOff1|address]". Use the Wiki's mission_tokens when it has them, otherwise a plain stand-in. */
const TOKEN_WORDS = [[/drop ?off|destination|deliver/i, "the drop-off point"], [/pick ?up|origin|source|start/i, "the pick-up point"], [/location|address|site|place|poi|facility/i, "the location"],
  [/target|bounty|victim|enemy/i, "the target"], [/ship/i, "the ship"], [/item|cargo|commodity|resource|box/i, "the cargo"], [/contractor|client|giver|faction|employer/i, "the client"], [/system/i, "the system"]];
function tokenText(key, tok){
  const k = Object.keys(tok).find(t => t.toLowerCase() === key.toLowerCase()); const v = k && tok[k];
  if (Array.isArray(v) && v.length) return v.length > 1 ? v.slice(0, 3).join(" / ") + (v.length > 3 ? "…" : "") : v[0];
  return (TOKEN_WORDS.find(([re]) => re.test(key)) || [0, "the location"])[1];
}
function descText(m){
  const tok = m.mission_tokens || {};
  let d = String(m.description || "").trim();
  if (/^(~mission\([^)]*\)|\[[^\]]*\])$/i.test(d)) return "";          // only a placeholder, nothing to show
  d = d.replace(/~mission\(([^)]+)\)/gi, (x, key) => tokenText(key, tok)).replace(/\[([A-Za-z0-9_ ]+\|[A-Za-z0-9_ ]+)\]/g, (x, key) => tokenText(key, tok));
  return esc(d).replace(/&lt;EM\d&gt;([\s\S]*?)&lt;\/EM\d&gt;/g, '<b class="m-em">$1</b>')     // the game's <EM4>…</EM4> highlights
    .replace(/\n{2,}/g, "</p><p>").replace(/\n/g, "<br>");
}
function cooldownText(m){
  const raw = m.cooldown?.personal_seconds ?? m.cooldown_seconds, s = +raw;
  if (raw != null && raw !== "" && !isNaN(s)){
    if (s <= 1) return "None";
    if (s < 60) return s + " s"; if (s < 3600) return Math.round(s / 60) + " min"; return (s / 3600).toFixed(s % 3600 ? 1 : 0) + " h";
  }
  return String(m.cooldown?.label || m.cooldown_label || "—").replace(/^1 seconds$/, "None");
}
/* reward items, as one list or as alternative sets ("one of") with their odds */
function rewardsHtml(m){
  let groups = (m.reward_groups || []).filter(g => g?.items?.length);
  if (!groups.length && (m.reward_items || []).length) groups = [{weight: 1, items: m.reward_items}];
  if (!groups.length) return "";
  const tot = groups.reduce((a, g) => a + (+g.weight || 0), 0) || groups.length;
  const item = it => `<button class="chip" data-mfind="${esc(it.name)}" title="Find ${esc(it.name)} in Item Finder">${it.amount > 1 ? `<b>${fmtNum(it.amount)}×</b> ` : ""}${esc(it.name)}</button>`;
  return `<div class="panel mt"><div class="panel-title">Item rewards</div>${groups.map((g, i) => `<div style="margin-bottom:10px">${groups.length > 1 ? `<span class="tag fav">${Math.round((+g.weight || 1) / tot * 100)}% · set ${i + 1}</span>` : `<span class="tag good">${g.award_only_to_mission_owner ? "Given to the contract owner" : "Given on completion"}</span>`}
    <div class="chips" style="margin-top:6px">${g.items.map(item).join("")}</div></div>`).join("")}<p class="hint" style="margin-bottom:0">${groups.length > 1 ? "You get one of these sets. " : ""}Click an item to open it in Item Finder.</p></div>`;
}
function locGroups(m){
  const out = [];
  const ml = m.merged_locations;
  if (ml && typeof ml === "object") for (const [purpose, arr] of Object.entries(ml)) if (Array.isArray(arr) && arr.length) out.push({purpose, locs: arr});
  if (!out.length && Array.isArray(m.starmap_locations)) for (const g of m.starmap_locations) if (g.locations?.length) out.push({purpose: g.purpose || "Locations", locs: g.locations});
  return out;
}
function viewDetail(){
  const nd = needDesktop("Contract"); if (nd) return nd;
  const id = UI.id; if (!id) { UI.view = "search"; return viewSearch(); }
  loadDetail(id);
  const m = DET[id];
  let h = UIx.head("Missions", m?.title || "Mission", `<button class="btn ghost sm" data-nav-go="search">Search</button>${m?.web_url ? `<a class="btn ghost sm" href="${esc(m.web_url)}">Open on the wiki ↗</a>` : ""}`);
  if (!m || m.loading) return h + UIx.loading("Loading the contract…");
  if (m.error) return h + `<div class="note-box bad">${esc(m.error)} <button class="btn sm ghost" data-mretrydet>Retry</button></div>`;
  const sys = systemsOf(m), rep = (m.reputation_gained || []).filter(r => +r.amount);
  const tags = [typeOf(m) && `<span class="tag acc">${esc(typeOf(m))}</span>`, m.mission_type && m.mission_type !== typeOf(m) && `<span class="tag">${esc(m.mission_type)}</span>`, ...sys.map(s => UIx.sys(s)),
    m.illegal ? `<span class="tag bad">Illegal</span>` : `<span class="tag good">Legal</span>`, m.shareable ? `<span class="tag">Shareable</span>` : "", m.once_only ? `<span class="tag fav">Once only</span>` : "", m.has_combat ? `<span class="tag bad">Combat</span>` : ""].filter(Boolean).join("");
  h += `<div class="panel"><div class="muted" style="margin-bottom:8px">${esc(giverOf(m) || "Unknown giver")}</div><div style="display:flex;gap:6px;flex-wrap:wrap">${tags}</div>
    <div class="stats mt">
      <div class="stat"><div class="k">Reward</div><div class="v" style="font-size:22px">${reward(m) || "—"}</div></div>
      <div class="stat green"><div class="k">Reputation</div><div class="v" style="font-size:22px">${rep.length ? rep.map(r => (r.amount > 0 ? "+" : "") + fmtNum(r.amount)).join(" / ") : m.reputation_amount ? "+" + fmtNum(m.reputation_amount) : "—"}</div>${rep[0]?.faction ? `<div class="muted" style="font-size:12px">${esc(rep.map(r => r.faction).join(", "))}</div>` : ""}</div>
      <div class="stat amber"><div class="k">Time limit</div><div class="v" style="font-size:22px">${m.time_to_complete_minutes ? fmtNum(m.time_to_complete_minutes, 0) + " min" : "—"}</div></div>
      <div class="stat violet"><div class="k">Cooldown</div><div class="v" style="font-size:22px">${esc(cooldownText(m))}</div></div>
    </div>
    ${descText(m) ? `<div class="m-desc"><p>${descText(m)}</p></div>` : ""}</div>`;
  h += rewardsHtml(m);
  // blueprints
  const pools = (m.blueprints || []).filter(p => p?.items?.length);
  if (pools.length) h += `<div class="panel mt"><div class="panel-title">Blueprint rewards</div>${pools.map(p => `<div style="margin-bottom:10px"><span class="tag ${+p.drop_chance >= 1 ? "good" : "fav"}">${+p.drop_chance >= 1 ? "Guaranteed" : (p.drop_chance_percent ?? Math.round(+p.drop_chance * 100)) + "% chance"}${p.items.length > 1 ? " · one of" : ""}</span>
    <div class="chips" style="margin-top:6px">${p.items.map(it => `<button class="chip" data-mbp-open="${esc(it.name)}" title="Open this blueprint">⌬ ${esc(it.name)}</button>`).join("")}</div></div>`).join("")}<p class="hint" style="margin-bottom:0">Click a blueprint to see its recipe in Blueprints.</p></div>`;
  // hauling
  const haul = (m.hauling_orders || []).filter(o => o?.name);
  const boxM = String(m.description || "").match(/(\d+)\s*SCU cargo container/i);     // "a ship that can haul <EM4>1 SCU cargo containers</EM4>"
  M_haul = haul.some(o => o.min_scu != null) ? {title: m.title || m.name || "", orders: haul, maxBox: boxM ? +boxM[1] : null} : null;
  if (haul.length) h += `<div class="panel mt"><div class="panel-title">${haul.every(o => o.kind === "Entity") ? "Items to hand in" : "Cargo to deliver"}${M_haul && App.byId.cargo ? `<button class="btn sm" style="order:3;margin-left:auto" data-mcargo title="Open this contract in the Cargo Planner">▦ Plan the cargo</button>` : ""}</div><div class="req" style="grid-template-columns:repeat(auto-fill,minmax(220px,1fr))">${haul.map(o => `<div><span class="q">${o.min_scu != null ? (o.max_scu && o.max_scu !== o.min_scu ? `${fmtNum(o.min_scu)}–${fmtNum(o.max_scu)}` : fmtNum(o.min_scu)) + " SCU" : o.min_amount != null ? fmtNum(o.min_amount) + "×" : ""}</span><span>${App.matLink(o.name)}</span></div>`).join("")}</div></div>`;
  // locations
  const lg = locGroups(m);
  if (lg.length) h += `<div class="panel mt"><div class="panel-title">Where</div>${lg.map(g => `<div style="margin-bottom:8px"><div class="lbl">${esc(g.purpose === "Availability" || g.purpose === "availability" ? "Offered at" : g.purpose)}</div>
    <div class="chips">${g.locs.slice(0, 80).map(l => `<span class="chip" style="cursor:default">${esc(l.name)}${l.type ? ` <span class="muted" style="font-size:11px">${esc(l.type)}</span>` : ""}</span>`).join("")}${g.locs.length > 80 ? `<span class="muted">…and ${g.locs.length - 80} more</span>` : ""}</div></div>`).join("")}</div>`;
  // requirements
  const req = [];
  if (m.min_standing?.name) req.push(["Minimum standing", `${esc(m.min_standing.name)}${m.min_standing.min_reputation != null ? ` <span class="muted">(${fmtNum(m.min_standing.min_reputation)} rep)</span>` : ""}`]);
  if (m.max_standing?.name) req.push(["Maximum standing", esc(m.max_standing.name)]);
  if (m.min_crime_stat != null || m.max_crime_stat != null) req.push(["CrimeStat", `${esc(m.min_crime_stat ?? 0)} to ${esc(m.max_crime_stat ?? "any")}`]);
  if (m.max_players_per_instance) req.push(["Players", m.max_players_per_instance > 1 ? "Up to " + fmtNum(+m.max_players_per_instance) : "Solo"]);
  if (m.available_in_prison) req.push(["Prison", "Can be taken in prison"]);
  if (m.fail_if_became_criminal) req.push(["Fails if", "You become a criminal"]);
  if ((m.prerequisite_groups || []).length || m.has_prerequisites) req.push(["Prerequisites", "Needs earlier contracts (see the wiki)"]);
  if (req.length) h += `<div class="panel mt"><div class="panel-title">Requirements</div><div class="kv">${req.map(([a, b]) => `<b>${a}</b><span>${b}</span>`).join("")}</div></div>`;
  // other versions of the same title
  const sib = (MS.res || []).concat(ALL.list || []).filter(x => x.title === m.title && x.uuid !== m.uuid);
  const seen = new Set(); const sibs = sib.filter(x => !seen.has(x.uuid) && seen.add(x.uuid));
  if (sibs.length) h += `<div class="panel mt"><div class="panel-title">Other versions of this contract</div><div class="chips">${sibs.slice(0, 40).map(x => `<button class="chip" data-mopen="${esc(x.uuid)}">${systemsOf(x).join(" / ") || "Version"}${x.has_blueprints ? " · ⌬" : ""}${reward(x) ? " · " + reward(x) : ""}</button>`).join("")}</div></div>`;
  h += `<p class="hint mt">From the game files via the Star Citizen Wiki (${esc(m.game_version || m.version || "")}). Rewards and odds can change between patches.</p>`;
  return h;
}
function viewAbout(){
  return UIx.head("Missions", "Data Source") + `<div class="grid2"><div class="panel"><div class="panel-title">Missions</div>
    <p class="hint" style="margin-top:0">Contracts come from the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>, which reads them from the game files every patch: titles, givers, where they're offered, rewards, reputation, cargo and blueprint drop tables.</p>
    <p class="hint">Downloads are kept for 12 hours. To get fresh data now, use <a href="#" data-feature-go="systems" data-view="settings">Systems › Settings &amp; Files</a> › Clear web cache.</p></div>
    ${App.byId.factions?.aboutPanel?.() || ""}</div>`;
}

/* ---------------- open from other features ---------------- */
async function open(idOrTitle, title){
  App.switchTo("missions");
  if (isUuid(idOrTitle)){ UI.view = "detail"; UI.id = idOrTitle; App.render(); App.syncHistory(); return; }
  // by title (Wikelo contracts): search, then open the first match
  UI.q = title || idOrTitle; UI.view = "search"; App.render();
  await runSearch();
  const exact = (MS.res || []).find(m => (m.title || "").toLowerCase() === UI.q.toLowerCase()) || (MS.res || [])[0];
  if (exact){ UI.view = "detail"; UI.id = exact.uuid; App.render(); }
  App.syncHistory();
}

/* ---------------- events ---------------- */
const reRender = debounce(() => App.render(), 150);
let M_haul = null;
function onClick(e){
  const t = e.target;
  const o = t.closest("[data-mopen]"); if (o){ UI.id = o.dataset.mopen; App.nav("detail:" + UI.id); return; }
  const mf = t.closest("[data-mfind]"); if (mf) return App.byId.items?.searchFor(mf.dataset.mfind);
  const bo = t.closest("[data-mbp-open]"); if (bo) return App.byId.blueprints?.searchFor(bo.dataset.mbpOpen);
  if (t.closest("[data-mcargo]") && M_haul) return App.byId.cargo?.fromMission(M_haul);
  const qk = t.closest("[data-mquick]"); if (qk){ UI.q = qk.dataset.mquick; return runSearch(); }
  if (t.closest("[data-mretry]")) return runSearch();
  if (t.closest("[data-mretrydet]")){ delete DET[UI.id]; return loadDetail(UI.id); }
  if (t.closest("[data-mreloadall]")){ ALL.list = null; ALL.err = ""; if (UI.view !== "browse") App.nav("browse"); else loadAll(true); return; }
  const go = t.closest("[data-mgo-sys],[data-mgo-type],[data-mgo-bp],[data-mgo-legal]");
  if (go){ UI.sys = go.dataset.mgoSys || "All"; UI.type = go.dataset.mgoType || "All"; UI.bp = go.dataset.mgoBp !== undefined; UI.legal = go.dataset.mgoLegal || "All"; UI.bq = "";
    Object.assign(cfg, {sys: UI.sys, type: UI.type, bp: UI.bp, legal: UI.legal}); persist(); return App.nav("browse"); }
  const sy = t.closest("[data-msys]"); if (sy){ UI.sys = cfg.sys = sy.dataset.msys; persist(); return App.render(); }
  const lg = t.closest("[data-mlegal]"); if (lg){ UI.legal = cfg.legal = lg.dataset.mlegal; persist(); return App.render(); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.mq !== undefined){ UI.q = t.value; App.queueRender(); search(); }
  if (t.dataset.mbq !== undefined){ UI.bq = t.value; reRender(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.mtype !== undefined){ UI.type = cfg.type = t.value; persist(); App.render(); }
  if (t.dataset.msort !== undefined){ UI.sort = cfg.sort = t.value; persist(); App.render(); }
  if (t.dataset.mbp !== undefined){ UI.bp = cfg.bp = t.checked; persist(); App.render(); }
}

App.register({
  id: "missions", name: "Missions", tagline: "Contract database", icon: "◇", theme: "missions", rgb: "236,92,255",
  desc: "Every contract in the game: who offers it, where, the pay, reputation, cargo and blueprint drops.",
  ui: UI, init,
  /* Factions merged in: the game doesn't report your standing, so they live here as contracts per faction
     (career ladders, what each rank unlocks), with the optional estimated standing from Game.log. */
  nav: () => [["Contracts"], ["search","⌕","Search"], ["browse","☰","Browse", ALL.list ? groupByTitle(ALL.list).length : ""],
    ["Factions"], ...FX().nav().filter(n => n.length > 1 && n[0] !== "about").map(([k, ic, l, c]) => ["fx:" + k, ic, l, c]),
    ["About"], ["about","ⓘ","Data Source"]],
  current: () => UI.view === "fx" ? "fx:" + FX().current() : UI.view === "detail" && UI.id ? "detail:" + UI.id : UI.view,
  onNav: key => {
    if (key.startsWith("fx:")){ UI.view = "fx"; FX().onNav(key.slice(3)); FX().enter?.(); }
    else if (key.startsWith("detail:")){ UI.view = "detail"; UI.id = key.slice(7); } else UI.view = key; },
  render: () => UI.view === "fx" ? FX().render() : ({search: viewSearch, browse: viewBrowse, detail: viewDetail, about: viewAbout}[UI.view] || viewSearch)(),
  prefetch: () => loadAll(),
  enter: () => { loadAll(); if (UI.view === "fx") return FX().enter?.(); if (UI.view === "search" && UI.q.trim().length >= 2 && !MS.res && !MS.loading) runSearch(); },
  onClick: e => UI.view === "fx" ? FX().onClick(e) : onClick(e),
  onInput: e => UI.view === "fx" ? FX().onInput?.(e) : onInput(e),
  onChange: e => UI.view === "fx" ? FX().onChange?.(e) : onChange(e),
  focusSearch: () => { if (UI.view === "browse") return document.querySelector("[data-mbq]")?.focus(); if (UI.view !== "search"){ UI.view = "search"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  open,
  searchFor: q => { App.switchTo("missions"); UI.view = "search"; UI.q = q; App.syncHistory(); runSearch(); },
  sideFoot: () => UI.view === "fx" ? FX().sideFoot() : "STAR CITIZEN WIKI API<br>CACHED 12H",
});
})();

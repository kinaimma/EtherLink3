"use strict";
/* Blueprints feature: live search of crafting blueprints (ingredients, craft
   time, which missions drop them) via the Star Citizen Wiki API. */
(() => {
const UI = {view:"search", q:"", type:"All", avail:"All", msys:"All"};
const B = {results:[], meta:null, loading:false, error:"", reqId:0, open:new Set(), detail:{}, loadingMore:false, missions:{}, mq:[], mActive:0};
let cfg;

function init(){
  cfg = App.sec("blueprints");
  cfg.tracked = cfg.tracked || [];
  cfg.recent = cfg.recent || [];
  if (cfg.lastQ) UI.q = cfg.lastQ;
}
const persist = () => App.saveSettings();

function ingQty(i){
  if (i.quantity != null && (i.kind === "item" || i.quantity_scu == null)) return `${fmt(i.quantity)}×`;
  if (i.quantity_scu != null) return `${fmt(i.quantity_scu)} SCU`;
  return "";
}
function ingList(bp){ return (bp.ingredients || []).filter(i => i && i.name); }

const search = debounce(() => runSearch(1), 380);
async function runSearch(page){
  const q = UI.q.trim();
  cfg.lastQ = q; persist();
  if (q.length < 2){ B.results = []; B.meta = null; B.error = ""; B.loading = false; return App.cur?.id === "blueprints" && App.render(); }
  const id = ++B.reqId;
  if (page === 1){ B.loading = true; B.error = ""; } else B.loadingMore = true;
  if (App.cur?.id === "blueprints") App.render();
  try {
    const res = await App.wiki("/api/blueprints", {"filter[query]": q, "page[size]": 30, "page[number]": page});
    if (id !== B.reqId) return;
    B.results = page === 1 ? (res.data || []) : B.results.concat(res.data || []);
    B.meta = res.meta || null;
    if (page === 1 && (res.data || []).length){ cfg.recent = [q, ...cfg.recent.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8); persist(); }
  } catch(e){ if (id === B.reqId) B.error = e.message; }
  if (id === B.reqId){ B.loading = false; B.loadingMore = false; if (App.cur?.id === "blueprints") App.render(); }
}
async function loadDetail(uuid){
  if (B.detail[uuid] && !B.detail[uuid].error) return;
  B.detail[uuid] = {loading:true};
  App.render();
  try { const res = await App.wiki("/api/blueprints/" + encodeURIComponent(uuid)); B.detail[uuid] = res.data || res; queueMissions(B.detail[uuid]); }
  catch(e){ B.detail[uuid] = {error:e.message}; }
  if (App.cur?.id === "blueprints") App.render();
}
/* ---------- mission details (system, planet, faction) ---------- */
const missionId = m => (String(m.web_url || m.link || "").match(/missions\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i) || [])[1] || m.uuid || null;
function queueMissions(d){
  for (const g of missionGroups(d)) for (const m of g.missions){
    const id = missionId(m);
    if (id && !B.missions[id] && !B.mq.includes(id)) B.mq.push(id);
  }
  pumpMissions();
}
function pumpMissions(){
  while (B.mActive < 3 && B.mq.length){
    const id = B.mq.shift();
    B.missions[id] = {loading:true}; B.mActive++;
    App.wiki("/api/missions/" + encodeURIComponent(id))
      .then(r => { B.missions[id] = summarizeMission(r.data || r); })
      .catch(() => { B.missions[id] = {error:true}; })
      .finally(() => { B.mActive--; rerenderSoon(); pumpMissions(); });
  }
}
const rerenderSoon = debounce(() => { if (App.cur?.id === "blueprints") App.render(); }, 250);
const SYSTEM_NAMES = ["Stanton","Pyro","Nyx"];
function asNames(v){
  if (!v) return [];
  if (typeof v === "string") return v.split(/[,;/]/).map(x => x.trim()).filter(Boolean);
  if (Array.isArray(v)) return v.flatMap(x => typeof x === "string" ? [x] : asNames(x?.name ?? x?.system ?? x?.star_system_name));
  if (typeof v === "object") return Object.keys(v).length && Object.values(v).every(x => typeof x !== "object") ? Object.keys(v) : Object.values(v).flatMap(asNames);
  return [];
}
function summarizeMission(m){
  const locs = [];
  const ml = m.merged_locations;
  if (ml && typeof ml === "object") for (const arr of Object.values(ml)) if (Array.isArray(arr)) locs.push(...arr);
  if (!locs.length && Array.isArray(m.starmap_locations)) for (const g of m.starmap_locations) locs.push(...(g.locations || (g.name ? [g] : [])));
  let systems = asNames(m.star_systems).map(s => s.replace(/\s*system$/i, "").trim()).filter(Boolean);
  if (!systems.length) systems = locs.map(l => l.system || l.star_system_name).filter(Boolean);
  systems = [...new Set(systems.map(s => SYSTEM_NAMES.find(n => n.toLowerCase() === s.toLowerCase()) || s))];
  const planets = [...new Set(locs.filter(l => /planet|moon/i.test(l.type || l.type_name || "")).map(l => l.name).filter(Boolean))];
  return {type: m.reward_scope || m.mission_type || "", systems, planets, faction: m.faction?.name || m.mission_giver || "", legal: m.illegal === true ? "Illegal" : ""};
}
function missionVisible(m){
  if (UI.msys === "All") return true;
  const info = B.missions[missionId(m)];
  return !!info?.systems?.some(s => s === UI.msys);
}
const missionsPending = groups => groups.some(g => g.missions.some(m => B.missions[missionId(m)]?.loading));
function missionFilter(groups){
  const counts = {};
  for (const g of groups) for (const m of g.missions) for (const s of B.missions[missionId(m)]?.systems || []) counts[s] = (counts[s] || 0) + 1;
  const pending = missionsPending(groups);
  return `<div class="chips" style="margin:6px 0 2px">${["All", ...SYSTEM_NAMES].map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${UI.msys === s ? "on" : ""}" data-msys="${s}">${s}${s !== "All" ? `<span class="n">${counts[s] || 0}</span>` : ""}</button>`).join("")}${pending ? `<span class="muted" style="font-size:12px;align-self:center"><span class="spin"></span> loading mission details…</span>` : ""}</div>`;
}
function missionLi(m){
  const info = B.missions[missionId(m)] || {};
  const title = esc(m.title || m.debug_name || "Mission");
  const parts = [];
  const type = info.type || m.reward_scope;
  if (type) parts.push(`<span class="m-type">${esc(type)}</span>`);
  for (const s of info.systems || []) parts.push(UIx.sys(s));
  if (info.planets?.length) parts.push(`<span class="m-planet">${info.planets.length > 3 ? info.planets.length + " planets/moons" : info.planets.map(esc).join(", ")}</span>`);
  if (info.faction) parts.push(`<span class="m-fac">${esc(info.faction)}</span>`);
  if (info.legal) parts.push(`<span class="m-ill">${info.legal}</span>`);
  const mid = missionId(m);
  return `<li>${mid ? `<button class="linkish" data-mission="${esc(mid)}" data-mtitle="${esc(m.title || "")}" title="Open this contract in Missions">${title}</button>` : title}${m.count > 1 ? ` <span class="muted">×${m.count}</span>` : ""}${parts.length ? ` <span class="m-meta">${parts.join('<i>·</i>')}</span>` : ""}${info.loading ? ` <span class="spin" style="width:10px;height:10px"></span>` : ""}</li>`;
}

function missionGroups(d){
  let g = d.unlocking_missions_grouped;
  if (g && !Array.isArray(g)) g = g.groups || Object.values(g).filter(x => x && typeof x === "object");
  if (Array.isArray(g) && g.length) return g.map(x => ({label: x.label || (x.chance === 1 ? "Guaranteed" : x.chance != null ? Math.round(x.chance * 100) + "% chance" : "Reward"), missions: x.missions || []}));
  const flat = d.unlocking_missions || [];
  if (!flat.length) return [];
  const by = {};
  for (const m of flat){ const label = m.chance === 1 ? "Guaranteed" : m.chance != null ? Math.round(m.chance * 100) + "% chance" : "Reward"; (by[label] = by[label] || []).push(m); }
  return Object.entries(by).map(([label, missions]) => ({label, missions}));
}
const isTracked = uuid => cfg.tracked.some(t => t.uuid === uuid);
function toggleTrack(bp){
  if (isTracked(bp.uuid)) cfg.tracked = cfg.tracked.filter(t => t.uuid !== bp.uuid);
  else cfg.tracked.push({uuid: bp.uuid, name: bp.output?.name || bp.output_name, type: bp.output?.type_label || "", craft: bp.craft_time_label || "", web_url: bp.web_url || "", ingredients: ingList(bp).map(i => ({name:i.name, q: i.quantity_scu ?? i.quantity ?? 0, unit: (i.quantity_scu != null && i.kind !== "item") ? "SCU" : ""}))});
  persist(); App.render();
}

/* ---------------- views ---------------- */
function bpRow(bp){
  const uuid = bp.uuid, open = B.open.has(uuid), d = B.detail[uuid];
  const name = bp.output?.name || bp.output_name || bp.key;
  const ings = ingList(bp);
  return `<div class="prow ${open ? "open" : ""} ${isTracked(uuid) ? "on" : ""}">
    <div class="prow-main" data-open="${esc(uuid)}" style="grid-template-columns:1fr auto">
      <div><div class="prow-name">${esc(name)}</div>
        <div class="msub" style="margin-top:6px">${ings.map(i => `<span class="u" style="max-width:none">${esc(ingQty(i))} ${esc(i.name)}</span>`).join("") || `<span class="u">No ingredient data</span>`}</div></div>
      <div class="prow-tags">${bp.output?.type_label ? `<span class="tag acc">${esc(bp.output.type_label)}</span>` : ""}${bp.output?.grade ? `<span class="tag">Grade ${esc(bp.output.grade)}</span>` : ""}<span class="tag">⏱ ${esc(bp.craft_time_label || "—")}</span>${bp.is_available_by_default ? `<span class="tag good">Default</span>` : `<span class="tag fav">${bp.unlocking_missions_count ?? "?"} source${bp.unlocking_missions_count === 1 ? "" : "s"}</span>`}
        <button class="star-btn ${isTracked(uuid) ? "on" : ""}" data-track="${esc(uuid)}" title="Track this blueprint">${isTracked(uuid) ? "★" : "☆"}</button><span class="chev">▶</span></div>
    </div>
    <div class="prow-body flush">${open ? detailHtml(bp, d) : ""}</div>
  </div>`;
}
/* the 5.0 contracts that can reward it, straight from your game files (Missions › Factions reads them): the wiki's list
   above can lag a patch behind */
function gameContracts(bp){
  const fx = App.byId.factions; if (!fx?.bpContracts || !App.desktop) return "";
  const name = bp.output?.name || bp.output_name || ""; const list = fx.bpContracts(name);
  if (list === null){ clearTimeout(B.gcT); B.gcT = setTimeout(rerenderSoon, 2000); return `<div class="lbl" style="margin-top:12px">Contracts in your game files</div><div class="muted"><span class="spin"></span> Reading the contracts…</div>`; }
  if (!list.length) return "";
  return `<div class="lbl" style="margin-top:12px">Contracts in your game files <span class="muted">· ${list.length}</span></div>
    <ul class="mlist">${list.slice(0, 14).map(c => `<li>${esc(c.t)} <span class="m-meta">${c.fn ? `<button class="linkish" data-bpfx="${esc(c.f)}">${esc(c.fn)}</button><i>·</i>` : ""}${esc(c.board)}${c.chance < .995 ? `<i>·</i>${fmtNum(c.chance * 100, c.chance < .1 ? 1 : 0)}%` : ""}</span></li>`).join("")}${list.length > 14 ? `<li class="muted">…and ${list.length - 14} more</li>` : ""}</ul>`;
}
function detailHtml(bp, d){
  if (!d || d.loading) return `<div class="muted"><span class="spin"></span> Loading drop sources…</div>`;
  if (d.error) return `<div class="note-box bad">Couldn't load details: ${esc(d.error)} <button class="btn sm ghost" data-retry="${esc(bp.uuid)}">Retry</button></div>`;
  const groups = missionGroups(d);
  const reqs = d.requirement_groups || [];
  const dis = d.dismantle_returns || [];
  return `<div class="grid2" style="gap:14px">
    <div><div class="lbl">Where the blueprint comes from</div>
      ${d.is_available_by_default ? `<div class="note-box good" style="margin-top:4px">Every player has this blueprint by default.</div>` : ""}
      ${groups.length ? missionFilter(groups) + groups.map(g => { const ms = g.missions.filter(missionVisible); return ms.length ? `<div style="margin:8px 0 10px"><span class="tag ${/guarant/i.test(g.label) ? "good" : "fav"}">${esc(g.label)}</span>
        <ul class="mlist">${ms.slice(0, 60).map(missionLi).join("")}${ms.length > 60 ? `<li class="muted">…and ${ms.length - 60} more</li>` : ""}</ul></div>` : ""; }).join("") + (UI.msys !== "All" && !groups.some(g => g.missions.some(missionVisible)) ? `<div class="hint">No known missions for this blueprint in ${esc(UI.msys)}${missionsPending(groups) ? " yet (details still loading)" : ""}.</div>` : "")
        : (!d.is_available_by_default ? `<div class="hint">No unlocking missions listed for this patch.</div>` : "")}
      ${gameContracts(bp)}
    </div>
    <div><div class="lbl">Recipe</div>
      ${reqs.length ? reqs.map(g => `<div style="margin-bottom:10px"><div style="font-size:13px;color:var(--acc2)">${esc(g.name || "Ingredients")}${g.required_count > 1 ? ` <span class="muted">(pick ${fmtNum(+g.required_count)})</span>` : ""}</div>
        <div class="req" style="grid-template-columns:1fr">${(g.children || []).map(c => `<div><span class="q">${esc(ingQty(c))}</span><span>${c.name ? App.matLink(c.name) : "—"}</span>${c.min_quality ? `<span class="ok" style="color:var(--amber)">min Q${esc(c.min_quality)}</span>` : ""}</div>`).join("")}</div></div>`).join("")
        : `<div class="req" style="grid-template-columns:1fr">${ingList(d).map(i => `<div><span class="q">${esc(ingQty(i))}</span><span>${App.matLink(i.name)}</span></div>`).join("")}</div>`}
      <div class="kv mt"><b>Craft time</b><span>${esc(d.craft_time_label || bp.craft_time_label || "—")}</span>
        ${dis.length ? `<b>Dismantle</b><span>${dis.map(x => `${fmt(x.quantity_scu)} SCU ${esc(x.name)}`).join(", ")}${d.dismantle?.efficiency != null ? ` <span class="muted">(${Math.round(d.dismantle.efficiency * 100)}% efficiency)</span>` : ""}</span>` : ""}
        <b>Game version</b><span class="mono">${esc(d.game_version || "")}</span></div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">${d.web_url ? `<a class="btn sm ghost" href="${esc(d.web_url)}">Open on the wiki ↗</a>` : ""}<button class="btn sm ghost" data-findItem="${esc(bp.output?.name || bp.output_name || "")}">Where to buy it →</button></div>
    </div></div>`;
}
function viewSearch(){
  const types = [...new Set(B.results.map(b => b.output?.type_label).filter(Boolean))].sort();
  let list = B.results;
  if (UI.type !== "All") list = list.filter(b => b.output?.type_label === UI.type);
  if (UI.avail === "Default") list = list.filter(b => b.is_available_by_default);
  if (UI.avail === "Unlock") list = list.filter(b => !b.is_available_by_default);
  let h = UIx.head("Blueprints", "Search", B.meta ? `<span class="muted mono" style="font-size:12px">${fmtNum(B.meta.total)} match${B.meta.total === 1 ? "" : "es"}</span>` : "");
  h += `<div class="search big"><input class="inp" id="searchBox" placeholder="Search blueprints  ( / )" value="${esc(UI.q)}" data-fkey="bpq" data-input="q" autocomplete="off"></div>`;
  if (UI.q.trim().length < 2) return h + startPage();
  if (B.results.length && (types.length > 1)) h += `<div class="toolbar mt"><div class="chips">${["All", ...types].map(t => `<button class="chip ${UI.type === t ? "on" : ""}" data-type="${esc(t)}">${esc(t)}</button>`).join("")}</div><div class="chips">${[["All","Any"],["Default","Default"],["Unlock","Needs unlock"]].map(([k,l]) => `<button class="chip ${UI.avail === k ? "on" : ""}" data-avail="${k}">${l}</button>`).join("")}</div></div>`;
  if (B.loading) return h + `<div class="mt">${UIx.loading("Searching the Star Citizen Wiki…")}</div>`;
  if (B.error) return h + `<div class="note-box bad mt">${esc(B.error)} <button class="btn sm ghost" data-research="1">Retry</button></div>`;
  if (!list.length) return h + `<div class="mt">${UIx.empty("∅", "No blueprints found", `Nothing matched “${esc(UI.q)}”. Try part of the item name.`)}</div>`;
  h += `<div class="plist mt">${list.map(bpRow).join("")}</div>`;
  if (B.meta && B.meta.current_page < B.meta.last_page) h += `<div style="text-align:center;margin-top:14px"><button class="btn" data-more="1" ${B.loadingMore ? "disabled" : ""}>${B.loadingMore ? '<span class="spin"></span>' : "Load more"}</button></div>`;
  return h;
}
/* Start page: what you track, the materials it all needs and your recent searches. Opening Blueprints fetches the
   tracked blueprints' details (which contracts drop them) in the background, so they're cached when you open one. */
function prefetchTracked(){ for (const t of cfg.tracked) if (!B.detail[t.uuid]) loadDetail(t.uuid); }
function materials(){
  const tot = {};
  for (const t of cfg.tracked) for (const i of t.ingredients){ const k = i.name + "|" + i.unit; tot[k] = tot[k] || {name:i.name, unit:i.unit, q:0, by:[]}; tot[k].q += +i.q || 0; tot[k].by.push(t.name); }
  return Object.values(tot).sort((a, b) => a.name.localeCompare(b.name));
}
function startPage(){
  const quick = cfg.recent.length ? cfg.recent : ["Arrowhead","P4-AR","Pembroke","Helix","Medical","Magazine","Power Plant","Quantum Drive"];
  let h = `<div class="bp-start mt">`;
  h += `<div class="panel bp-a"><div class="panel-title">${cfg.recent.length ? "Recent searches" : "Quick search"}</div><div class="chips">${quick.map(r => `<button class="chip" data-q="${esc(r)}">${esc(r)}</button>`).join("")}</div>
    <p class="hint mt">Search any craftable item for its ingredients, minimum material quality, craft time and <b>which missions drop the blueprint</b>. Click ☆ on a blueprint to track it.</p></div>`;
  if (!cfg.tracked.length){
    h += `<div class="panel bp-b">${UIx.empty("☆", "Nothing tracked yet", "Click ☆ on a blueprint to track it. Tracked blueprints collect here with a combined shopping list.")}</div>`;
    return h + `</div>`;
  }
  const drops = t => { const d = B.detail[t.uuid]; if (!d || d.loading) return `<span class="spin sm"></span>`; if (d.error) return "—";
    const n = d.unlocking_missions_count ?? missionGroups(d).reduce((a, g) => a + g.missions.length, 0); return n ? `${fmtNum(n)} contract${n === 1 ? "" : "s"}` : "Default"; };
  h += `<div class="panel bp-b"><div class="panel-title">Tracked <span class="muted mono" style="margin-left:auto">${cfg.tracked.length}</span></div><div class="plist">${cfg.tracked.map(t => `<div class="prow"><div class="prow-main" data-q="${esc(t.name)}" style="grid-template-columns:1fr auto auto">
      <div><div class="prow-name">${esc(t.name)}</div><div class="prow-rw">${esc(t.type)}${t.craft ? " · ⏱ " + esc(t.craft) : ""} · ${t.ingredients.length} materials</div></div>
      <span class="tag" title="Contracts that can award this blueprint">${drops(t)}</span><span class="chev">▶</span></div></div>`).join("")}</div></div>`;
  const rows = materials();
  h += `<div class="panel bp-c"><div class="panel-title">Shopping list · one craft each</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Material</th><th class="num">Total</th><th>For</th></tr></thead><tbody>${rows.map(r => `<tr><td>${App.matLink(r.name)}</td><td class="num">${r.unit ? fmt(r.q) + " SCU" : fmt(r.q) + "×"}</td><td class="muted" style="font-size:12px">${r.by.map(esc).join(", ")}</td></tr>`).join("")}</tbody></table></div></div>`;
  return h + `</div>`;
}
function viewTracked(){
  let h = UIx.head("Blueprints", "Tracked");
  if (!cfg.tracked.length) return h + UIx.empty("☆", "Nothing tracked yet", "Click ☆ on a blueprint to track it. Tracked blueprints collect here with a combined shopping list.", `<p class="mt"><button class="btn primary" data-nav-go="search">Search blueprints</button></p>`);
  const tot = {};
  for (const t of cfg.tracked) for (const i of t.ingredients){ const k = i.name + "|" + i.unit; tot[k] = tot[k] || {name:i.name, unit:i.unit, q:0, by:[]}; tot[k].q += +i.q || 0; tot[k].by.push(t.name); }
  const rows = Object.values(tot).sort((a,b) => a.name.localeCompare(b.name));
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Combined materials · one craft each</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Material</th><th class="num">Total</th><th>For</th></tr></thead><tbody>${rows.map(r => `<tr><td>${App.matLink(r.name)}</td><td class="num">${r.unit ? fmt(r.q) + " SCU" : fmt(r.q) + "×"}</td><td class="muted" style="font-size:12px">${r.by.map(n => `<button class="linkish" data-q="${esc(n)}" title="Open this blueprint">${esc(n)}</button>`).join(", ")}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">Click a material to see where to mine or buy it, or a blueprint to open it.</p></div>
    <div class="panel"><div class="panel-title">Blueprints</div><div class="plist">${cfg.tracked.map(t => `<div class="prow"><div class="prow-main" style="grid-template-columns:1fr auto;cursor:default"><div><div class="prow-name"><button class="linkish" data-finditem="${esc(t.name)}" title="Where to buy ${esc(t.name)}">${esc(t.name)}</button></div><div class="prow-rw">${esc(t.type)}${t.craft ? " · ⏱ " + esc(t.craft) : ""}</div></div><div class="prow-tags"><button class="btn sm ghost" data-q="${esc(t.name)}">Open</button><button class="x-btn" data-untrack="${esc(t.uuid)}" title="Remove">✕</button></div></div></div>`).join("")}</div></div></div>`;
  return h;
}
function viewAbout(){
  return UIx.head("Blueprints", "Data Source") + `<div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Blueprints, ingredients, quality, dismantle returns and the missions that give them come from the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a> (built from the game files each patch). Data © Star Citizen Wiki contributors.</p>
    <p class="hint">Downloads are kept for 12 hours, so repeat searches are instant and work offline. To get fresh data now, use <a href="#" data-feature-go="systems" data-view="settings">Systems › Settings &amp; Files</a> › Clear web cache.</p></div>`;
}

/* ---------------- events ---------------- */
function onClick(e){
  const t = e.target;
  const tr = t.closest("[data-track]"); if (tr){ e.stopPropagation(); const bp = B.results.find(b => b.uuid === tr.dataset.track); if (bp) toggleTrack(bp); return; }
  const ut = t.closest("[data-untrack]"); if (ut){ cfg.tracked = cfg.tracked.filter(x => x.uuid !== ut.dataset.untrack); persist(); return App.render(); }
  const op = t.closest("[data-open]");
  if (op && !t.closest("a,button")){ const u = op.dataset.open; if (B.open.has(u)) B.open.delete(u); else { B.open.add(u); loadDetail(u); } return App.render(); }
  const q = t.closest("[data-q]"); if (q){ UI.q = q.dataset.q; UI.view = "search"; UI.type = "All"; runSearch(1); return; }
  const ty = t.closest("[data-type]"); if (ty){ UI.type = ty.dataset.type; return App.render(); }
  const av = t.closest("[data-avail]"); if (av){ UI.avail = av.dataset.avail; return App.render(); }
  const ms = t.closest("[data-msys]"); if (ms){ UI.msys = ms.dataset.msys; return App.render(); }
  if (t.closest("[data-more]")) return runSearch((B.meta?.current_page || 1) + 1);
  if (t.closest("[data-research]")) return runSearch(1);
  const rt = t.closest("[data-retry]"); if (rt){ delete B.detail[rt.dataset.retry]; return loadDetail(rt.dataset.retry); }
  const fi = t.closest("[data-finditem]"); if (fi){ App.byId.items?.searchFor(fi.dataset.finditem); }
  const fx = t.closest("[data-bpfx]"); if (fx){ App.byId.factions?.openFaction?.(fx.dataset.bpfx); return; }
}
function onInput(e){ if (e.target.dataset.input === "q"){ UI.q = e.target.value; UI.type = "All"; App.queueRender(); search(); } }

App.register({
  id: "blueprints", name: "Blueprints", tagline: "Crafting database", icon: "⌬", theme: "blueprints", rgb: "167,123,255",
  desc: "Look up any blueprint: ingredients, minimum quality, craft time and which missions drop it.",
  ui: UI, init,
  nav: () => [["Crafting"], ["search","⌕","Search"], ["tracked","★","Tracked", cfg.tracked.length], ["About"], ["about","ⓘ","Data Source"]],
  render: () => ({search:viewSearch, tracked:viewTracked, about:viewAbout}[UI.view] || viewSearch)(),
  prefetch: () => prefetchTracked(),
  enter: () => { prefetchTracked(); if (UI.q.trim().length >= 2 && !B.results.length && !B.loading && !B.error) runSearch(1); },
  onClick, onInput,
  focusSearch: () => { if (UI.view !== "search"){ UI.view = "search"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  searchFor: q => { App.switchTo("blueprints"); UI.view = "search"; UI.q = q; UI.type = "All"; App.syncHistory(); runSearch(1); },
  sideFoot: () => "STAR CITIZEN WIKI API<br>CACHED 12H",
});
})();

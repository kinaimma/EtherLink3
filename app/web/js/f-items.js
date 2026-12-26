"use strict";
/* Item Finder: search any item and see which shops sell it, where, and for
   how much (UEX community prices served by the Star Citizen Wiki API).
   Ships and vehicles come straight from UEX (vehicles + purchase and rental
   prices per terminal), shown in search and under Ships. */
(() => {
const UI = {view:"search", q:"", sold:true, sys:"All"};
const I = {results:[], meta:null, loading:false, loadingMore:false, error:"", reqId:0, open:new Set(), saved:{}, savedLoading:false};
let cfg;
const SYS = ["All","Stanton","Pyro","Nyx"];

function init(){
  cfg = App.sec("items");
  cfg.saved = cfg.saved || [];
  cfg.recent = cfg.recent || [];
  if (cfg.lastQ) UI.q = cfg.lastQ;
  if (cfg.sold !== undefined) UI.sold = cfg.sold;
}
const persist = () => App.saveSettings();
const shopsOf = it => (it?.uex_prices?.purchase || []).filter(s => s && (s.price_buy || s.terminal_name));
function filteredShops(it){
  let s = shopsOf(it);
  if (UI.sys !== "All") s = s.filter(x => (x.starmap_location?.star_system_name || "").toLowerCase() === UI.sys.toLowerCase());
  return s.slice().sort((a,b) => (a.price_buy || Infinity) - (b.price_buy || Infinity));
}
const SYS_NAMES = ["Stanton","Pyro","Nyx"];
const sysOf = s => { const n = s.starmap_location?.star_system_name || ""; return SYS_NAMES.find(x => x.toLowerCase() === n.toLowerCase()) || n; };
/* Location without repeating the system: "Pyro Gateway", "Lorville · Hurston", "Ruin Station · Terminus" */
const placeOf = s => { const l = s.starmap_location || {}; const sys = (l.star_system_name || "").toLowerCase(); return [l.name, l.parent_name && l.parent_name !== l.name && l.parent_name.toLowerCase() !== sys ? l.parent_name : ""].filter(Boolean).join(" · ") || "—"; };
const TYPE_LABELS = {manmade:"Station", landingzone:"City", outpost:"Outpost", planet:"Planet", moon:"Moon", star:"Star"};
const typeOf = s => { const t = String(s.starmap_location?.type_name || "").split("_")[0]; return TYPE_LABELS[t.toLowerCase()] || t.replace(/([a-z])([A-Z])/g, "$1 $2"); };
function sysCounts(shops){ const c = {}; for (const s of shops){ const n = sysOf(s); if (n) c[n] = (c[n] || 0) + 1; } return c; }
const locLabel = s => { const l = s.starmap_location || {}; return [l.name, l.parent_name !== l.name ? l.parent_name : "", l.star_system_name].filter(Boolean).join(" · "); };
/* ---------------- ships & vehicles (UEX) ---------------- */
const SH = {list: null, loading: false, err: "", open: new Set(), q: "", sort: "name", rent: false};
async function uex(path){
  const r = await App.api("/api/uex?p=" + encodeURIComponent(path));
  return Array.isArray(r?.data) ? r.data : (r?.data ?? []);
}
async function loadShips(){
  if (SH.list || SH.loading || !App.desktop) return;
  SH.loading = true; SH.err = ""; rrI();
  try {
    const [veh, buy, rent, terms] = await Promise.all([uex("/vehicles"), uex("/vehicles_purchases_prices_all"), uex("/vehicles_rentals_prices_all"), uex("/terminals")]);
    const T = {}; for (const t of terms) T[t.id] = t;
    const row = (p, price) => { const t = T[p.id_terminal] || {}; return {price: +p[price] || 0, terminal: t.displayname || t.nickname || p.terminal_name || t.name || "Terminal",
      sys: t.star_system_name || "", place: [...new Set([t.city_name || t.space_station_name || t.outpost_name || "", t.moon_name || t.planet_name || t.orbit_name || ""].filter(x => x && x.toLowerCase() !== String(t.star_system_name || "").toLowerCase()))].join(" · "),
      date: +p.date_modified || +p.date_added || 0}; };
    const by = {}; const add = (k, p, price) => { (by[p.id_vehicle] ||= {buy: [], rent: []})[k].push(row(p, price)); };
    for (const p of buy) if (+p.price_buy > 0) add("buy", p, "price_buy");
    for (const p of rent) if (+p.price_rent > 0) add("rent", p, "price_rent");
    SH.list = veh.filter(v => by[v.id] && !+v.is_concept).map(v => ({id: v.id, uuid: v.uuid || "", name: v.name || v.name_full, full: v.name_full || v.name, maker: v.company_name || "",
      pad: v.pad_type || "", scu: +v.scu || 0, crew: v.crew || "", ground: !!+v.is_ground_vehicle,
      buy: by[v.id].buy.sort((a, b) => a.price - b.price), rent: by[v.id].rent.sort((a, b) => a.price - b.price)}))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch(e){ SH.err = e.message; }
  SH.loading = false; rrI();
}
function rrI(){ if (App.cur?.id === "items") App.render(); }
const shipSys = rows => UI.sys === "All" ? rows : rows.filter(r => r.sys.toLowerCase() === UI.sys.toLowerCase());
const shipMatch = (v, q) => { q = q.trim().toLowerCase(); return !q || [v.full, v.name, v.maker].join(" ").toLowerCase().includes(q); };
function shipRow(v){
  const buy = shipSys(v.buy), rent = shipSys(v.rent), open = SH.open.has(v.id);
  const sysC = {}; for (const r of [...buy, ...rent]){ const n = SYS_NAMES.find(x => x.toLowerCase() === r.sys.toLowerCase()) || r.sys; if (n) sysC[n] = (sysC[n] || 0) + 1; }
  const meta = [v.maker, v.ground ? "Ground vehicle" : "Ship", v.pad ? "Pad " + v.pad : "", v.scu ? fmtNum(v.scu) + " SCU" : ""].filter(Boolean);
  const tbl = (rows, unit) => `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">${unit}</th><th>Terminal</th><th>System</th><th>Location</th><th>Reported</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr class="${i === 0 ? "hl" : ""}"><td class="num price">${fmtNum(r.price)}</td><td>${esc(r.terminal)}</td><td>${r.sys ? UIx.sys(SYS_NAMES.find(x => x.toLowerCase() === r.sys.toLowerCase()) || r.sys) : "—"}</td><td>${esc(r.place || "—")}</td><td class="mono" style="font-size:11.5px">${r.date ? `<span class="${ageCls(r.date * 1000)}">${esc(timeAgo(r.date * 1000))}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
  return `<div class="prow ${open ? "open" : ""}"><div class="prow-main" data-shipopen="${v.id}" style="grid-template-columns:1fr auto">
      <div><div class="prow-name">${esc(v.full)}</div><div class="prow-rw">${meta.map(esc).join(" · ")}</div></div>
      <div class="prow-tags">${buy.length ? `<span class="tag good">buy from ${fmtNum(buy[0].price)} aUEC</span>` : ""}${rent.length ? `<span class="tag">rent from ${fmtNum(rent[0].price)} aUEC</span>` : ""}${!buy.length && !rent.length ? `<span class="tag">not in ${esc(UI.sys)}</span>` : ""}
        ${Object.entries(sysC).sort((a, b) => SYS_NAMES.indexOf(a[0]) - SYS_NAMES.indexOf(b[0])).map(([n, c]) => UIx.sys(n, c)).join("")}<span class="chev">▶</span></div></div>
    <div class="prow-body flush">${open ? `${buy.length ? `<div class="lbl" style="margin:4px 0 6px">Buy</div>${tbl(buy, "Price")}` : `<div class="note-box">${v.buy.length ? `Not sold in ${esc(UI.sys)}.` : "No terminal sells it in game (pledge store or rewards only, as far as UEX knows)."}</div>`}
      ${rent.length ? `<div class="lbl" style="margin:12px 0 6px">Rent</div>${tbl(rent, "Price (1 day)")}` : ""}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn sm" data-shipyard="${esc(v.full)}">⬡ Open in Shipyard</button></div>` : ""}</div></div>`;
}
function shipsFor(q){ if (!SH.list) return []; return SH.list.filter(v => shipMatch(v, q) && (!UI.sold || shipSys(v.buy).length || shipSys(v.rent).length)); }
function viewShips(){
  loadShips();
  let h = UIx.head("Item Finder", "Ships & vehicles", SH.list ? `<span class="muted mono" style="font-size:12px">${SH.list.length} sold or rented in game</span>` : "");
  h += `<div class="search big"><input class="inp" id="searchBox" placeholder="Search ships and vehicles  ( / )" value="${esc(SH.q)}" data-fkey="shq" data-input="shq" autocomplete="off"></div>
    <div class="toolbar mt"><div class="chips">${SYS.map(x => `<button class="chip sys-chip ${x !== "All" ? "c-" + x.toLowerCase() : ""} ${UI.sys === x ? "on" : ""}" data-sys="${x}">${x}</button>`).join("")}</div>
    <select class="inp" data-shsort>${[["name","Name"],["buy","Cheapest to buy"],["rent","Cheapest to rent"]].map(([v, l]) => `<option value="${v}" ${SH.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <button class="chip ${SH.rent ? "on" : ""}" data-act="shrent">Rentable only</button></div>`;
  if (SH.err) return h + `<div class="note-box bad">${esc(SH.err)} <button class="btn sm ghost" data-act="shretry">Retry</button></div>`;
  if (!SH.list) return h + UIx.loading("Fetching ships, terminals and prices from UEX…");
  let list = SH.list.filter(v => shipMatch(v, SH.q) && (shipSys(v.buy).length || shipSys(v.rent).length) && (!SH.rent || shipSys(v.rent).length));
  const lo = (rows) => rows.length ? rows[0].price : Infinity;
  if (SH.sort === "buy") list = list.slice().sort((a, b) => lo(shipSys(a.buy)) - lo(shipSys(b.buy)));
  if (SH.sort === "rent") list = list.slice().sort((a, b) => lo(shipSys(a.rent)) - lo(shipSys(b.rent)));
  if (!list.length) return h + UIx.empty("∅", "No ships", `Nothing matches${UI.sys !== "All" ? " in " + esc(UI.sys) : ""}.`);
  return h + `<div class="plist">${list.map(shipRow).join("")}</div><p class="hint mt">Prices and terminals are community reports from UEX. Rental prices are for one day. Ships only sold on the pledge store aren't listed.</p>`;
}
const maker = it => typeof it.manufacturer === "object" ? (it.manufacturer?.name || it.manufacturer?.code || "") : (it.manufacturer || "");

const search = debounce(() => runSearch(1), 380);
async function runSearch(page){
  const q = UI.q.trim();
  cfg.lastQ = q; persist();
  if (q.length < 2){ I.results = []; I.meta = null; I.error = ""; I.loading = false; return App.cur?.id === "items" && App.render(); }
  const id = ++I.reqId;
  if (page === 1){ I.loading = true; I.error = ""; } else I.loadingMore = true;
  if (App.cur?.id === "items") App.render();
  try {
    const res = await App.wiki("/api/items", {"filter[query]": q, "page[size]": 30, "page[number]": page});
    if (id !== I.reqId) return;
    I.results = page === 1 ? (res.data || []) : I.results.concat(res.data || []);
    I.meta = res.meta || null;
    if (page === 1 && (res.data || []).length){ cfg.recent = [q, ...cfg.recent.filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8); persist(); }
    if (page === 1 && I.results.length && !I.open.size){ const first = I.results.find(x => shopsOf(x).length); if (first) I.open.add(first.uuid); }
  } catch(e){ if (id === I.reqId) I.error = e.message; }
  if (id === I.reqId){ I.loading = false; I.loadingMore = false; if (App.cur?.id === "items") App.render(); }
}
async function loadSaved(){
  I.savedLoading = true; App.render();
  for (const s of cfg.saved){
    if (I.saved[s.uuid]) continue;
    try { const r = await App.wiki("/api/items/" + encodeURIComponent(s.uuid)); I.saved[s.uuid] = r.data || r; } catch(e){ I.saved[s.uuid] = {error: e.message, name: s.name}; }
    if (App.cur?.id === "items") App.render();
  }
  I.savedLoading = false; if (App.cur?.id === "items") App.render();
}
const isSaved = uuid => cfg.saved.some(s => s.uuid === uuid);
function toggleSave(it){
  if (isSaved(it.uuid)) cfg.saved = cfg.saved.filter(s => s.uuid !== it.uuid);
  else { cfg.saved.push({uuid: it.uuid, name: it.name}); I.saved[it.uuid] = it; }
  persist(); App.render();
}

/* System filter chips with how many shops each system has across the current results */
function sysChips(){
  const list = UI.view === "saved" ? cfg.saved.map(x => I.saved[x.uuid]).filter(Boolean) : I.results;
  const c = {}; for (const it of list) for (const [n, k] of Object.entries(sysCounts(shopsOf(it)))) c[n] = (c[n] || 0) + k;
  return SYS.map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${UI.sys === s ? "on" : ""}" data-sys="${s}">${s}${s !== "All" && list.length ? `<span class="n">${c[s] || 0}</span>` : ""}</button>`).join("");
}
function itemRow(it){
  const shops = filteredShops(it), all = shopsOf(it), open = I.open.has(it.uuid);
  const cheapest = shops[0];
  const meta = [it.type_label, it.classification_label, maker(it), it.size != null && it.size !== 0 ? "S" + it.size : ""].filter(Boolean);
  return `<div class="prow ${open ? "open" : ""} ${isSaved(it.uuid) ? "on" : ""}">
    <div class="prow-main" data-open="${esc(it.uuid)}" style="grid-template-columns:1fr auto">
      <div><div class="prow-name">${esc(it.name)}</div><div class="prow-rw">${meta.map(esc).join(" · ")}</div></div>
      <div class="prow-tags">${cheapest ? `<span class="tag good">from ${fmtNum(cheapest.price_buy)} aUEC</span>${Object.entries(sysCounts(shops)).sort((a,b) => SYS_NAMES.indexOf(a[0]) - SYS_NAMES.indexOf(b[0])).map(([n,c]) => UIx.sys(n, c)).join("")}` : all.length ? `<span class="tag">not sold in ${esc(UI.sys)}</span>` : `<span class="tag">not sold in shops</span>`}
        ${it.is_craftable ? `<span class="tag rep">craftable</span>` : ""}${it.is_lootable ? `<span class="tag">lootable</span>` : ""}
        <button class="star-btn ${isSaved(it.uuid) ? "on" : ""}" data-save="${esc(it.uuid)}" title="Save item">${isSaved(it.uuid) ? "★" : "☆"}</button><span class="chev">▶</span></div>
    </div>
    <div class="prow-body flush">${open ? shopTable(it) : ""}</div>
  </div>`;
}
/* the Wiki gives the description per language: {en_EN: "...", de_DE: "..."} */
function descOf(it){
  const d = it.description;
  if (!d) return "";
  if (typeof d === "string") return d.trim();
  if (typeof d === "object") return String(d.en_EN || d.en || Object.values(d).find(v => typeof v === "string") || "").replace(/\\n/g, "\n").trim();
  return "";
}
/* ---------- where it drops: loot data extracted from the game files (served by /api/loot) ---------- */
const LT = {};
function loadLoot(id){
  if (LT[id] || !App.desktop) return;
  LT[id] = {loading: true};
  App.api("/api/loot?id=" + encodeURIComponent(id)).then(d => {
    if (d?.building){ LT[id] = {loading: true, building: true}; setTimeout(() => { delete LT[id]; if (App.cur?.id === "items") App.render(); }, 10000); return; }
    LT[id] = {data: d};
  }).catch(e => { LT[id] = {err: e.message}; })
    .finally(() => { if (App.cur?.id === "items") App.render(); });
}
const pctTxt = p => p >= 0.1 ? Math.round(p * 100) + "%" : p >= 0.01 ? (p * 100).toFixed(1) + "%" : p >= 0.0001 ? (p * 100).toFixed(2) + "%" : "<0.01%";
const crossCheck = it => `<div class="loot-xc"><span class="muted">Cross-check:</span><button class="linkish" data-lootsite="lootverse" data-lootname="${esc(it.name)}">Loot Verse ↗</button><button class="linkish" data-lootsite="csg" data-lootname="${esc(it.name)}">Citizen Starter Guide ↗</button></div>`;
function lootHtml(it){
  if (!App.desktop) return "";
  loadLoot(it.uuid);
  const L = LT[it.uuid];
  if (!L || L.loading) return it.is_lootable ? `<div class="loot-box"><div class="lbl">Where it drops</div><div class="muted"><span class="spin"></span> ${L?.building ? "Reading the loot data from your game files (once per game build, about a minute)…" : "Reading the loot data…"}</div></div>` : "";
  if (L.err) return `<div class="loot-box"><div class="lbl">Where it drops</div><div class="note-box bad">${esc(L.err)}</div>${crossCheck(it)}</div>`;
  const d = L.data, all = d.sites || [], npc = d.npc || [];
  if (!all.length && !npc.length) return it.is_lootable ? `<div class="loot-box"><div class="lbl">Where it drops</div><p class="hint" style="margin:4px 0 8px">No loot spots for this item in the game files. It may only come from missions, events, rewards or crafting.</p>${crossCheck(it)}</div>` : "";
  let sites = UI.sys === "All" ? all : all.filter(s => s.system === UI.sys);
  const shown = L.all ? sites : sites.slice(0, 10);
  const label = s => s.name?.trim() ? esc(s.name.trim()) : `<span class="muted">Unmarked ${esc(s.kind.toLowerCase())}</span>`;
  let h = `<div class="loot-box"><div class="lbl">Where it drops ${UIx.help("Spawn spots are the places at a location where a container of the right kind appears. Chance per pick is the odds that one item rolled there is this one. Locations are sorted by expected finds.")} <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· ${d.source === "game files" ? `from your game files${d.version ? ` (${esc(d.version)})` : ""}` : `built-in ${esc((String(d.version || "").match(/^(\d+\.\d+)\./) || [])[1] || "")} copy: your game files couldn't be read`}</span></div>`;
  if (all.length){
    h += sites.length ? `<div class="tbl-wrap"><table class="tbl loot-tbl"><thead><tr><th>Location</th><th>Type</th><th>Planet / moon</th><th>System</th><th class="num" title="Places at this location where a crate or rack of the right kind can spawn">Spawn spots</th><th class="num" title="Chance that one item rolled at such a spot is this one">Chance per pick</th></tr></thead><tbody>
      ${shown.map(s => `<tr><td>${label(s)}${s.area ? ` <span class="tag warn" title="Only in this part of the site: at Onyx facilities, Site B is the science wing reached by the long elevator below the facility">${esc(s.area)}</span>` : ""}${s.est ? ` <span class="tag" title="This location's loot preset isn't in the files scanned, so the station / generic preset was assumed">estimate</span>` : ""}</td><td class="muted">${esc(s.kind)}</td><td>${esc((s.body || "").trim() || "—")}</td><td>${s.system ? UIx.sys(s.system) : "—"}</td><td class="num">${fmtNum(s.spots, s.spots < 10 && s.spots % 1 ? 1 : 0)}</td><td class="num">${pctTxt(s.p)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="loot-foot"><span class="muted">${sites.length < all.length ? `${sites.length} of ${all.length} shown sites are in ${esc(UI.sys)}` : `${fmtNum(d.total || all.length)} location${(d.total || all.length) === 1 ? "" : "s"}${d.total > all.length ? `, best ${all.length} listed` : ""}`}</span>${sites.length > 10 ? `<button class="linkish" data-lootall="${esc(it.uuid)}">${L.all ? "Show fewer" : `Show all ${sites.length}`}</button>` : ""}</div>`
      : `<p class="hint" style="margin:4px 0">No loot spots in ${esc(UI.sys)}. Pick All to see the other systems.</p>`;
  }
  if (npc.length) h += `<div class="lbl" style="margin-top:12px">Carried by NPCs</div><div class="chips">${npc.slice(0, 10).map(([n, p]) => `<span class="chip" style="cursor:default">${esc(n)} <span class="muted" style="font-size:11px">${pctTxt(p)}</span></span>`).join("")}</div>`;
  h += `${crossCheck(it)}</div>`;
  return h;
}
const LOOT_SITES = {lootverse: "https://loot-verse.com/", csg: "https://citizen-starter-guide.com/star-citizen-item-finder/"};
/* how fresh a reported price is: green this week, amber this month, dim when older */
const ageCls = t => { const d = (Date.now() - new Date(t).getTime()) / 864e5; return d < 7 ? "age-new" : d < 31 ? "age-mid" : "age-old"; };
/* the item's key numbers from the player's own game files (ItemDB, 12-25), in Armory's stats-strip look */
function gameStats(it){
  const r = typeof ItemDB !== "undefined" ? ItemDB.stats(it.class_name) : null; if (!r) return "";
  return `<div class="panel av-ctl it-stats">${r.map(([l, v]) => `<div class="av-st"><span class="lbl">${esc(l)}</span><b>${esc(v)}</b></div>`).join("")}<span class="muted it-src">From your game files</span></div>`;
}
function shopTable(it){
  const shops = filteredShops(it);
  let h = gameStats(it);
  if (shops.length){
    h += `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Price</th><th>Shop / terminal</th><th>System</th><th>Location</th><th>Type</th><th>Reported</th></tr></thead><tbody>
      ${shops.map((s,i) => `<tr class="${i === 0 ? "hl" : ""}"><td class="num price">${fmtNum(s.price_buy)}${i === 0 ? `<i class="best-tag">cheapest</i>` : ""}</td><td>${esc(s.terminal_name || "—")}</td><td>${UIx.sys(sysOf(s))}</td><td>${esc(placeOf(s))}</td><td class="muted">${esc(typeOf(s))}</td><td class="mono" style="font-size:11.5px">${s.date_updated ? `<span class="${ageCls(s.date_updated)}">${esc(timeAgo(s.date_updated))}</span>` : ""}${s.uex_link ? ` <a class="ext-sm" href="${esc(s.uex_link)}">UEX ↗</a>` : ""}</td></tr>`).join("")}
    </tbody></table></div>`;
  } else {
    h += `<div class="note-box">${shopsOf(it).length ? `Not reported for sale in ${esc(UI.sys)}. Try another system.` : `No shop sells this item as far as the community knows.${it.is_lootable ? " It can be looted (see below)." : " It may be a reward, craft-only, or simply not reported yet."}`}</div>`;
  }
  h += lootHtml(it);
  h += `<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">${it.is_craftable ? `<button class="btn sm" data-bp="${esc(it.name)}">⌬ View blueprint</button>` : ""}${it.web_url ? `<a class="btn sm ghost" href="${esc(it.web_url)}">Wiki page ↗</a>` : ""}</div>`;
  const desc = descOf(it);
  if (desc) h += `<p class="hint">${esc(desc.slice(0, 500)).replace(/\n/g, "<br>")}${desc.length > 500 ? "…" : ""}</p>`;
  return h;
}
function viewSearch(){
  let list = I.results;
  if (UI.sold) list = list.filter(it => filteredShops(it).length);
  let h = UIx.head("Item Finder", "Search", I.meta ? `<span class="muted mono" style="font-size:12px">${fmtNum(I.meta.total)} item${I.meta.total === 1 ? "" : "s"}</span>` : "");
  h += `<div class="search big"><input class="inp" id="searchBox" placeholder="Search items  ( / )" value="${esc(UI.q)}" data-fkey="itq" data-input="q" autocomplete="off"></div>
    <div class="toolbar mt"><div class="chips">${sysChips()}</div>
    <button class="chip ${UI.sold ? "on" : ""}" data-act="sold">Sold in shops</button></div>`;
  if (UI.q.trim().length < 2){
    h += `<div class="panel"><div class="panel-title">Quick search</div><div class="chips">${(cfg.recent.length ? cfg.recent : ["Pembroke","Medpen","P4-AR","Arrowhead","Multi-Tool","Tractor","Helix","Novikov"]).map(r => `<button class="chip" data-q="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <p class="hint mt">Type an item name to see every shop that sells it, cheapest first. Star items to keep them under Saved items.</p></div>`;
    return h;
  }
  loadShips();
  const ships = shipsFor(UI.q);
  if (ships.length) h += `<div class="lbl" style="margin:10px 0 6px">Ships & vehicles <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· ${ships.length} match${ships.length === 1 ? "" : "es"}</span></div><div class="plist">${ships.slice(0, 8).map(shipRow).join("")}</div>${ships.length > 8 ? `<p class="muted sm"><button class="linkish" data-shipsall="${esc(UI.q)}">See all ${ships.length} under Ships</button></p>` : ""}<div class="lbl" style="margin:14px 0 6px">Items</div>`;
  if (I.loading) return h + UIx.loading("Searching shops…");
  if (I.error) return h + `<div class="note-box bad">${esc(I.error)} <button class="btn sm ghost" data-research="1">Retry</button></div>`;
  if (!list.length && ships.length) return h + `<p class="muted">No items match “${esc(UI.q)}”${UI.sold && I.results.length ? " that are sold in shops" : ""}.</p>`;
  if (!list.length) return h + UIx.empty("∅", "Nothing found", UI.sold && I.results.length ? `${I.results.length} item${I.results.length === 1 ? "" : "s"} matched, but none are sold in shops${UI.sys !== "All" ? " in " + esc(UI.sys) : ""}. Turn off <b>Sold in shops</b> to see them.` : `No items matched “${esc(UI.q)}”.`);
  h += `<div class="plist">${list.map(itemRow).join("")}</div>`;
  if (I.meta && I.meta.current_page < I.meta.last_page) h += `<div style="text-align:center;margin-top:14px"><button class="btn" data-more="1" ${I.loadingMore ? "disabled" : ""}>${I.loadingMore ? '<span class="spin"></span>' : "Load more"}</button></div>`;
  return h;
}
function viewSaved(){
  let h = UIx.head("Item Finder", "Saved items", cfg.saved.length ? `<button class="btn ghost" data-act="refreshSaved">⟳ Refresh</button>` : "");
  if (!cfg.saved.length) return h + UIx.empty("☆", "No saved items", "Click ☆ on an item in search to keep its shop list one click away.", `<p class="mt"><button class="btn primary" data-nav-go="search">Find items</button></p>`);
  const items = cfg.saved.map(s => I.saved[s.uuid] || {uuid: s.uuid, name: s.name, _pending: true});
  h += `<div class="toolbar"><div class="chips">${sysChips()}</div></div>`;
  h += `<div class="plist">${items.map(it => it._pending ? `<div class="prow"><div class="prow-main" style="cursor:default"><span class="spin"></span><div class="prow-name">${esc(it.name)}</div></div></div>` : it.error ? `<div class="prow"><div class="prow-main" style="cursor:default;grid-template-columns:1fr auto"><div><div class="prow-name">${esc(it.name)}</div><div class="prow-rw" style="color:var(--red)">${esc(it.error)}</div></div><button class="x-btn" data-unsave="${esc(it.uuid)}">✕</button></div></div>` : itemRow(it)).join("")}</div>`;
  return h;
}
function viewAbout(){
  return UIx.head("Item Finder", "Data Source") + `<div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">The stats strip on each item comes from your own game files (desktop app).</p>
    <p class="hint">Shop prices and places are player reports from <b>UEX</b>, through the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>. Each shows when it was last reported; treat old ones as a guide.</p>
    <p class="hint">Ships and vehicles come straight from <b>UEX</b>: the vehicle list plus purchase and rental prices per terminal (cached for 2 hours). Rental prices are for one day.</p>
    <p class="hint">Loot locations come from your game files. Downloads are kept for 12 hours. To get fresh data now, use <a href="#" data-feature-go="systems" data-view="settings">Systems › Settings &amp; Files</a> › Clear web cache.</p></div>`;
}

/* ---------------- by crafting material: every blueprint that uses it ----------------
   The Wiki has no ingredient filter, so all blueprints are read once (about 17 pages of 100,
   cached by the backend for 12 hours) and indexed by ingredient name here. */
const BX = {list: null, idx: null, names: [], loading: false, err: "", page: 0, pages: 0};
async function loadBlueprints(){
  if (BX.list || BX.loading || !App.desktop) return;
  BX.loading = true; BX.err = ""; rrI();
  try {
    const all = []; let page = 1, last = 1;
    do {
      const r = await App.wiki("/api/blueprints", {"page[size]": 100, "page[number]": page});
      all.push(...(r.data || [])); last = r.meta?.last_page || 1; BX.page = page; BX.pages = last; page++; rrI();
    } while (page <= last && page < 60);
    const idx = new Map();
    for (const bp of all) for (const i of bp.ingredients || []){
      const k = String(i?.name || "").trim(); if (!k) continue;
      if (!idx.has(k)) idx.set(k, []); idx.get(k).push({bp, i});
    }
    BX.list = all; BX.idx = idx; BX.names = [...idx.keys()].sort((a, b) => a.localeCompare(b));
  } catch(e){ BX.err = e.message; }
  BX.loading = false; rrI();
}
const bpQty = i => i.quantity_scu != null ? fmtNum(i.quantity_scu, 3) + " SCU" : i.quantity != null ? fmtNum(i.quantity) + "×" : "—";
function viewMaterial(){
  loadBlueprints();
  const q = (UI.mq || "").trim(), ql = q.toLowerCase();
  let h = UIx.head("Item Finder", "By crafting material", BX.list ? `<span class="muted mono" style="font-size:12px">${fmtNum(BX.list.length)} blueprints · ${fmtNum(BX.names.length)} materials</span>` : "");
  h += `<div class="search big"><input class="inp" id="searchBox" list="itMatList" placeholder="Search materials and parts  ( / )" value="${esc(q)}" data-fkey="itmq" data-input="mq" autocomplete="off"></div>
    <datalist id="itMatList">${BX.names.map(n => `<option value="${esc(n)}">`).join("")}</datalist>`;
  if (!App.desktop) return h + `<div class="note-box">Open this through SCEtherLink.exe to read the blueprints.</div>`;
  if (BX.err) return h + `<div class="note-box bad">${esc(BX.err)} <button class="btn sm ghost" data-act="bxretry">Retry</button></div>`;
  if (!BX.list) return h + UIx.loading(`Reading every blueprint${BX.pages ? ` (page ${BX.page} of ${BX.pages})` : ""}…`);
  if (q.length < 2){
    const top = [...BX.idx.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 24);
    return h + `<div class="panel"><div class="panel-title">Most used materials</div><div class="chips">${top.map(([n, l]) => `<button class="chip" data-mq="${esc(n)}">${esc(n)} <span class="muted" style="font-size:11px">${l.length}</span></button>`).join("")}</div>
      <p class="hint mt">Type a material, ore or part to see every blueprint that needs it, how much, and how long it takes to craft.</p></div>`;
  }
  const exact = BX.names.filter(n => n.toLowerCase() === ql);
  const names = exact.length ? exact : BX.names.filter(n => n.toLowerCase().includes(ql));
  if (!names.length) return h + UIx.empty("⌬", "No blueprint uses that", `Nothing in ${fmtNum(BX.list.length)} blueprints lists “${esc(q)}” as an ingredient.`);
  for (const n of names.slice(0, 12)){
    const uses = BX.idx.get(n).slice().sort((a, b) => String(a.bp.output_name).localeCompare(String(b.bp.output_name)));
    h += `<div class="panel mt"><div class="panel-title">${esc(n)} <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· used in ${uses.length} blueprint${uses.length === 1 ? "" : "s"}</span> ${Inv.badge(n, {unit: "SCU"})}</div>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Makes</th><th class="num">Needs</th><th>Other ingredients</th><th>Craft time</th><th></th></tr></thead><tbody>
      ${uses.slice(0, 300).map(({bp, i}) => `<tr><td><b>${esc(bp.output_name || bp.key || "?")}</b>${bp.is_available_by_default ? ` <span class="tag good" title="Known from the start">default</span>` : ""}</td><td class="num mono">${bpQty(i)}</td>
        <td class="muted" style="font-size:12px">${(bp.ingredients || []).filter(x => x && x.name && x.name !== i.name).map(x => esc(x.name)).join(" · ") || "—"}</td><td class="muted">${esc(bp.craft_time_label || "—")}</td>
        <td><button class="btn sm ghost" data-bp="${esc(bp.output_name || "")}">⌬ Blueprint</button></td></tr>`).join("")}</tbody></table></div></div>`;
  }
  if (names.length > 12) h += `<p class="muted">${names.length - 12} more materials match. Type more of the name to narrow it down.</p>`;
  return h;
}

/* ---------------- nearby loot: what can drop where you are (reverse loot index, /api/loot/near) ----------------
   Follows your location from Game.log (read-only; same reader as Missions and the radio), or a place you pick. */
const NL = {data: null, key: "", loading: false, err: "", list: null, gl: null, glTimer: 0, cat: "All", kind: "All", site: -1, q: "", all: false};
const nearFollow = () => cfg.nearFollow !== false;
async function nearList(){
  if (NL.list || !App.desktop) return;
  NL.list = {loading: true};
  try { NL.list = await App.api("/api/loot/near?list=1"); } catch(e){ NL.list = {err: e.message}; }
  if (NL.list?.building){ NL.list = {loading: true, building: true}; setTimeout(() => { NL.list = null; nearList(); }, 10000); }
  rrI();
}
function nearWhere(){
  if (nearFollow()){
    // 5.0: the game's own location (system, planet, moon, then the local place), else Game.log
    const tw = App.byId.telemetry?.liveWhere?.();
    if (tw && tw.path.length >= 2){
      // Ether Link works out which entry is the planet or moon; the names shown come back with the results
      const key = tw.path.join("|");
      const d = NL.data?.path === key ? NL.data : null;
      return {body: d?.body || tw.path[tw.path.length - 1], place: d?.place || "", system: tw.system, path: tw.path.slice(1).join("|"), ids: tw.ids.slice(1).join("|"), from: "telemetry"};
    }
    const st = NL.gl?.state || {};
    return {body: st.Body || st.body || "", system: st.System || st.system || "", place: "", from: "log"};
  }
  const p = cfg.nearPick || {};
  return {body: p.body || "", system: p.system || "", place: p.place || "", from: "pick"};
}
async function nearLoad(){
  const w = nearWhere(), key = w.path != null ? "path|" + w.system + "|" + w.path : [w.body, w.place, w.system].join("|");
  if (!App.desktop || (!w.body && !w.place) || key === NL.key) return;
  NL.key = key; NL.loading = true; NL.err = ""; NL.site = -1; rrI();
  try {
    const d = await App.api("/api/loot/near?" + new URLSearchParams(w.path != null ? {path: w.path, ids: w.ids, system: w.system} : {body: w.body, place: w.place, system: w.system}));
    if (w.path != null && d && !d.error) d.path = [w.system, w.path].join("|");
    if (NL.key !== key) return;
    if (d.building){ NL.key = ""; NL.building = true; setTimeout(nearLoad, 10000); return; }   // the index is being built: try again
    NL.building = false;
    if (d.error) throw new Error(d.error);
    NL.data = d;
  } catch(e){ if (NL.key === key){ NL.err = e.message; NL.data = null; } }
  NL.loading = false; rrI();
}
/* Game.log location, polled while this view is open */
async function nearPoll(){
  clearTimeout(NL.glTimer);
  if (!App.desktop || UI.view !== "nearby" || App.cur?.id !== "items" || !nearFollow()){ NL.glTimer = 0; return; }
  try {
    if (!NL.gl) await App.api("/api/gamelog", {json: {enabled: true, user: "items"}});
    NL.gl = await App.api("/api/gamelog");
  } catch(e){ NL.gl = {error: e.message}; }
  nearLoad();
  if (App.cur?.id === "items" && UI.view === "nearby") App.render(true);   // only redraws when something changed
  NL.glTimer = setTimeout(nearPoll, 4000);
}
function nearRows(){
  const d = NL.data; if (!d) return {items: [], sites: []};
  const sites = d.sites.filter(s => (NL.kind === "All" || s.kind === NL.kind) && (NL.site < 0 || s.i === NL.site));
  const agg = new Map();
  for (const s of sites) for (const r of s.rows){
    const [ix, spots, p, area] = r, it = d.items[ix]; if (!it) continue;
    let a = agg.get(ix);
    if (!a) agg.set(ix, a = {ix, uuid: it[0], name: it[1], cat: d.cats[it[2]] || "Other", score: 0, sites: 0, best: null});
    a.score += spots * p; a.sites++;
    if (!a.best || spots * p > a.best.spots * a.best.p) a.best = {s, spots, p, area: area ? "Site B" : ""};
  }
  const q = NL.q.trim().toLowerCase();
  let items = [...agg.values()].sort((a, b) => b.score - a.score);
  const catCount = {};
  for (const a of items) catCount[a.cat] = (catCount[a.cat] || 0) + 1;
  items = items.filter(a => (NL.cat === "All" || a.cat === NL.cat) && (!q || a.name.toLowerCase().includes(q)));
  return {items, sites, catCount};
}
function nearPicker(){
  const L = NL.list;
  if (!L || L.loading) return `<span class="muted"><span class="spin"></span> Loading places…</span>`;
  if (L.err) return `<span class="muted">${esc(L.err)}</span>`;
  const p = cfg.nearPick || {}, cur = p.place ? "p|" + p.place + "|" + p.system : p.body ? "b|" + p.body + "|" + p.system : "";
  const sysOrder = ["Stanton", "Pyro", "Nyx", ""];
  let h = `<select class="inp pl-select" data-nearpick><option value="">Pick a planet, moon or site…</option>`;
  for (const sy of sysOrder){
    const bodies = (L.bodies || []).filter(b => (b.system || "") === sy);
    if (bodies.length) h += `<optgroup label="${esc(sy || "Other")} · planets & moons">${bodies.map(b => { const v = "b|" + b.body + "|" + b.system; return `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(b.body)} (${b.sites} site${b.sites === 1 ? "" : "s"})</option>`; }).join("")}</optgroup>`;
  }
  for (const sy of sysOrder){
    const named = (L.named || []).filter(n => (n.system || "") === sy);
    if (named.length) h += `<optgroup label="${esc(sy || "Other")} · named sites">${named.map(n => { const v = "p|" + n.name + "|" + n.system; return `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(n.name)}${n.body && !n.body.includes("_") && !n.body.includes("<") ? ` · ${esc(n.body)}` : ""} (${esc(n.kind)})</option>`; }).join("")}</optgroup>`;
  }
  return h + `</select>`;
}
function viewNearby(){
  let h = UIx.head("Item Finder", "Nearby loot");
  if (!App.desktop) return h + UIx.empty("◎", "Needs the desktop app", "Nearby loot reads the loot data built into SCEtherLink.exe and your Game.log.");
  nearList();
  if (nearFollow() && !NL.glTimer) NL.glTimer = setTimeout(nearPoll, 0);
  if (!nearFollow()) setTimeout(nearLoad, 0);
  const w = nearWhere(), d = NL.data;
  const st = NL.gl?.state || {};
  let where;
  if (nearFollow()){
    if (w.from === "telemetry") where = `<b style="font-size:16px">${esc(w.place || w.body)}</b>${w.place && w.body ? ` <span class="muted">· ${esc(w.body)}</span>` : ""}${w.system ? ` ${UIx.sys(w.system)}` : ""} ${UIx.help("Your location, from the game's telemetry.")}`;
    else if (NL.gl?.error) where = `<span class="muted">Can't read your Game.log: ${esc(NL.gl.error)}</span>`;
    else if (!NL.gl) where = `<span class="muted"><span class="spin"></span> Reading your Game.log…</span>`;
    else if (!w.body) where = `<span class="muted">No location in your Game.log yet. Start the game (or move somewhere), or pick a place.</span>`;
    else where = `<b style="font-size:16px">${esc(w.body)}</b>${w.system ? ` ${UIx.sys(w.system)}` : ""}${st.BodyType || st.bodyType ? ` <span class="tag">${esc(st.BodyType || st.bodyType)}</span>` : ""} ${UIx.help("Your location, read from the game's Game.log.")}`;
  } else where = w.body || w.place ? `<b style="font-size:16px">${esc(w.place || w.body)}</b>${w.place && w.body ? ` <span class="muted">· ${esc(w.body)}</span>` : ""}${w.system ? ` ${UIx.sys(w.system)}` : ""}` : `<span class="muted">Pick a place below.</span>`;
  h += `<div class="panel"><div class="panel-title">Where you are ${UIx.help("Shows what can spawn as loot at the sites on this planet or moon, or at the site you're at, from your game files. The chance is per item picked at a spawn spot. More spots at a site means more rolls.")}</div>
    <div class="toolbar" style="gap:12px;flex-wrap:wrap"><div class="chips"><button class="chip ${nearFollow() ? "on" : ""}" data-nearfollow="1">Follow my location</button><button class="chip ${nearFollow() ? "" : "on"}" data-nearfollow="0">Pick a place</button></div>
      <div style="flex:1;min-width:240px">${where}</div></div>
    ${nearFollow() ? "" : `<div class="mt">${nearPicker()}</div>`}</div>`;
  if (NL.err) return h + `<div class="note-box bad mt">${esc(NL.err)}</div>`;
  if (NL.loading && !d) return h + `<div class="panel mt"><span class="spin"></span> ${NL.building ? "Reading the loot data from your game files (once per game build, about a minute)…" : "Reading the loot data…"}</div>`;
  if (!d) return h;
  if (!d.sites.length) return h + UIx.empty("◎", "No loot sites here", `The loot data has no sites for ${esc(d.place || d.body || "this place")}. Stations, cities and space often have none; try the planet or moon below you.`);
  const {items, sites, catCount} = nearRows();
  const here = d.sites.filter(s => s.here);
  const kinds = {}; for (const s of d.sites) kinds[s.kind] = (kinds[s.kind] || 0) + 1;
  const siteName = s => s.name ? esc(s.name) : `<span class="muted">Unmarked ${esc(s.kind.toLowerCase())}</span>`;
  h += `<div class="panel mt"><div class="panel-title">${here.length ? `At ${esc(here[0].name)}` : `Loot sites on ${esc(d.body)}`} <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· ${d.sites.length} site${d.sites.length === 1 ? "" : "s"}${d.version ? ` · game data ${esc(d.version)}` : ""}</span></div>
    <div class="chips" style="margin-bottom:8px"><button class="chip ${NL.kind === "All" ? "on" : ""}" data-nearkind="All">All sites</button>${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<button class="chip ${NL.kind === k ? "on" : ""}" data-nearkind="${esc(k)}">${esc(k)} <small>${n}</small></button>`).join("")}</div>
    ${NL.site >= 0 ? `<div class="note-box" style="margin:0 0 8px">Showing one site: <b>${siteName(d.sites.find(s => s.i === NL.site) || {kind: ""})}</b> <button class="linkish" data-nearsite="-1">show all sites</button></div>` : ""}
    <div class="toolbar"><div class="chips"><button class="chip ${NL.cat === "All" ? "on" : ""}" data-nearcat="All">Everything</button>${Object.entries(catCount).sort((a, b) => b[1] - a[1]).map(([c, n]) => `<button class="chip ${NL.cat === c ? "on" : ""}" data-nearcat="${esc(c)}">${esc(c)} <small>${n}</small></button>`).join("")}</div>
      <input class="inp" style="max-width:240px;margin-left:auto" placeholder="Filter items…" value="${esc(NL.q)}" data-input="nq" data-fkey="nq"></div>
    ${items.length ? `<div class="tbl-wrap mt"><table class="tbl loot-tbl"><thead><tr><th>Item</th><th>Type</th><th>Best place for it</th><th class="num" title="Chance that one item rolled at such a spot is this one">Chance per pick</th><th class="num" title="Spawn spots at that site">Spots</th><th class="num" title="How many of these sites can drop it">Sites</th></tr></thead><tbody>
      ${items.slice(0, NL.all ? 400 : 60).map(a => `<tr><td><button class="linkish" data-nearitem="${esc(a.name)}" title="Find it in Item Finder (shops and every drop location)">${esc(a.name)}</button>${Inv.badge ? " " + Inv.badge(a.name) : ""}</td><td class="muted">${esc(a.cat)}</td>
        <td><button class="linkish" data-nearsite="${a.best.s.i}" title="Only this site">${siteName(a.best.s)}</button>${a.best.area ? ` <span class="tag warn" title="Only in this part of the site: at Onyx facilities, Site B is the science wing reached by the long elevator below the facility">${esc(a.best.area)}</span>` : ""}${a.best.s.est ? ` <span class="tag" title="This location's loot preset isn't in the files scanned, so the station / generic preset was assumed">estimate</span>` : ""}<span class="muted" style="font-size:12px"> · ${esc(a.best.s.kind)}</span></td>
        <td class="num">${pctTxt(a.best.p)}</td><td class="num">${fmtNum(a.best.spots, a.best.spots < 10 && a.best.spots % 1 ? 1 : 0)}</td><td class="num">${a.sites}</td></tr>`).join("")}
    </tbody></table></div>
    ${items.length > 60 ? `<div class="loot-foot"><span class="muted">${fmtNum(items.length)} items</span><button class="linkish" data-nearall>${NL.all ? "Show fewer" : `Show ${Math.min(items.length, 400)}`}</button></div>` : ""}` : `<p class="hint">Nothing matches the filters.</p>`}
  </div>`;
  return h;
}

/* ---------------- by location: everything sold at a place (UEX terminals) ---------------- */
const PL = {terms: null, items: null, coms: null, cats: null, loading: false, err: "", places: []};
const PLACE_KEYS = ["city_name", "space_station_name", "outpost_name", "moon_name", "planet_name", "orbit_name", "star_system_name"];
async function loadPlaces(){
  if (PL.terms || PL.loading || !App.desktop) return;
  PL.loading = true; PL.err = ""; rrI();
  try {
    const [terms, items, coms, cats, cnames] = await Promise.all([uex("/terminals"), uex("/items_prices_all"), uex("/commodities_prices_all"), uex("/categories").catch(() => []), uex("/commodities").catch(() => [])]);
    PL.cname = new Map((cnames || []).map(c => [c.id, c.name]));
    PL.terms = new Map(terms.map(t => [t.id, t])); PL.items = items; PL.coms = coms; _byTerm = null; _pc.clear();
    PL.cats = new Map((cats || []).map(c => [c.id, c.name]));
    const set = new Set(); for (const t of terms) for (const k of PLACE_KEYS) if (t[k]) set.add(String(t[k]).trim());
    PL.places = [...set].filter(n => !GONE.has(n)).sort((a, b) => a.localeCompare(b));
    PL.index = placeIndex(terms);
  } catch(e){ PL.err = e.message; }
  PL.loading = false; rrI();
}
/* Every place that has shops, grouped the way players think of them: the big cities first, then
   stations, then outposts and other surface sites, then whole planets and moons. */
const MAJOR = ["Lorville", "New Babbage", "Orison", "Area 18", "Area18", "Levski"];
/* places UEX still lists that are gone from the game */
const GONE = new Set(["Port Olisar"]);
const KIND_ORDER = ["City", "Station", "Outpost", "Planet / moon"];
function placeIndex(terms){
  const m = new Map();
  const add = (name, kind, t) => {
    name = String(name || "").trim(); if (!name || GONE.has(name)) return;
    let p = m.get(name);
    if (!p) m.set(name, p = {name, kind, system: t.star_system_name || "", body: t.moon_name || t.planet_name || "", terms: new Set()});
    if (KIND_ORDER.indexOf(kind) < KIND_ORDER.indexOf(p.kind)) p.kind = kind;
    p.terms.add(t.id);
  };
  for (const t of terms){
    if (t.city_name) add(t.city_name, "City", t);
    else if (t.space_station_name) add(t.space_station_name, "Station", t);
    else if (t.outpost_name) add(t.outpost_name, "Outpost", t);
    if (t.moon_name) add(t.moon_name, "Planet / moon", t);
    if (t.planet_name) add(t.planet_name, "Planet / moon", t);
  }
  const rank = p => { const i = MAJOR.indexOf(p.name); return i < 0 ? 99 : i; };
  return [...m.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || rank(a) - rank(b) || a.name.localeCompare(b.name));
}
const _pc = new Map();
/* every shop's items and commodities, indexed once by terminal: a place then adds up its own few terminals instead of
   scanning every price row again (the place list did that for each of its cards: a second or two to open) */
let _byTerm = null;
function termIndex(){
  if (_byTerm) return _byTerm;
  _byTerm = new Map();
  const get = id => { let t = _byTerm.get(id); if (!t) _byTerm.set(id, t = {items: new Map(), coms: new Set()}); return t; };
  for (const r of PL.items) if (+r.price_buy > 0){ const t = get(r.id_terminal); if (!t.items.has(r.id_item)) t.items.set(r.id_item, r.id_category); }
  for (const r of PL.coms) if (+r.price_buy > 0) get(r.id_terminal).coms.add(r.id_commodity);
  return _byTerm;
}
function placeCounts(p){
  if (_pc.has(p.name)) return _pc.get(p.name);
  const idx = termIndex(), items = new Map(), coms = new Set(), cats = new Map();
  for (const id of p.terms){ const t = idx.get(id); if (!t) continue;
    for (const [it, cat] of t.items) if (!items.has(it)) items.set(it, cat);
    for (const c of t.coms) coms.add(c); }
  for (const cat of items.values()){ const c = PL.cats.get(cat) || "Other"; cats.set(c, (cats.get(c) || 0) + 1); }
  const out = {items: items.size, coms: coms.size, top: [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)};
  _pc.set(p.name, out); return out;
}
/* Star Citizen Wiki details for the big places (picture, description, services), looked up by slug.
   The backend caches each answer for 12 hours; a place the wiki doesn't know just keeps the plain card. */
const WK = new Map();
/* UEX names whose wiki slug differs */
const WK_ALIAS = {"Area 18": "area18"};
const wikiSlug = n => WK_ALIAS[n] || String(n).toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const WKP = new Map();
function wikiPlace(name){
  if (!App.desktop) return null;
  const k = wikiSlug(name);
  if (!WK.has(k)){
    /* (12-25) places the Wiki doesn't have (outposts, gateway stations…) are remembered for a week, so they aren't asked
       for again on every start (each miss was a red 404 line in the console) */
    const miss = App.sec("items").wikiMiss || {};
    if (miss[k] && Date.now() - miss[k] < 7 * 864e5){ WK.set(k, false); WKP.set(k, Promise.resolve()); return null; }
    WK.set(k, null);
    const missed = () => { WK.set(k, false); const c = App.sec("items"); c.wikiMiss = {...(c.wikiMiss || {}), [k]: Date.now()}; App.saveSettings(); };
    WKP.set(k, App.wiki("/api/locations/" + k).then(r => { const d = r?.data || r; if (d && d.name) WK.set(k, d); else missed(); if (UI.view === "place") App.queueRender(); })
      .catch(e => { if (e?.status === 404 || e?.status === 422) missed(); else WK.set(k, false); }));
  }
  return WK.get(k) || null;
}
/* By Location in the background (2.4.0 fix): every place card's Wiki entry and picture are fetched after the shop data,
   a few at a time, so the page opens with its pictures already there */
let warmedPlaces = false;
async function warmPlaces(){
  if (warmedPlaces || !PL.index || !App.desktop) return; warmedPlaces = true;
  for (const p of PL.index) placeCounts(p);   // the place cards' counts, ready before the page opens
  const names = PL.index.map(p => p.name), keep = [];
  let i = 0;
  const one = async () => { while (i < names.length){ const n = names[i++]; wikiPlace(n); await WKP.get(wikiSlug(n));
    const im = wikiImg(WK.get(wikiSlug(n)) || null, n), u = im && (im.thumbnail_url || im.original_url);
    if (u){ const img = new Image(); img.decoding = "async"; img.src = u; keep.push(img); await new Promise(r => { img.onload = img.onerror = r; setTimeout(r, 8000); }); } } };
  await Promise.all([one(), one(), one()]);
}
/* Pictures from the places' starcitizen.tools pages, for places whose wiki API entry has none. */
const ST = "https://media.starcitizen.tools/thumb/";
const IMG_FALLBACK = {
  "Checkmate Station": "b/b8/Cutter_Approaching_Checkmate_Station.png/1280px-Cutter_Approaching_Checkmate_Station.png.webp",
  "Green Imperial Housing Exchange": "0/09/Star_Citizen_-_GrimHEX_close-up.png/1280px-Star_Citizen_-_GrimHEX_close-up.png.webp",
  "Pyro Gateway (Stanton)": "c/cc/Pyro_Gateway%2C_Stanton_System.jpg/1280px-Pyro_Gateway%2C_Stanton_System.jpg.webp",
  "Pyro Gateway (Nyx)": "7/7c/Pyro_Gateway_Station_%28Nyx%29.png/1280px-Pyro_Gateway_Station_%28Nyx%29.png.webp",
  "Nyx Gateway (Pyro)": "a/a9/Nyx_Gateway_Station_%28Pyro%29.png/1280px-Nyx_Gateway_Station_%28Pyro%29.png.webp",
  "Stanton Gateway (Pyro)": "0/06/Stanton_Gateway_and_jump_point%2C_Pyro_system.webp/1280px-Stanton_Gateway_and_jump_point%2C_Pyro_system.webp",
  "Terra Gateway (Stanton)": "2/2f/Terra_Gateway%2C_Stanton_System.jpg/1280px-Terra_Gateway%2C_Stanton_System.jpg.webp",
};
const wikiImg = (w, name) => (w?.images || []).find(i => i.thumbnail_url || i.original_url) || (IMG_FALLBACK[name] ? {thumbnail_url: ST + IMG_FALLBACK[name]} : null);
const SERVICES = ["Hospital", "Clinic", "Hangar (XL)", "Hangar (L)", "Garage", "Buy Weapons", "Buy Armor", "Buy Ship Items/Weapons", "Buy/Rent Vehicles", "Commodity Trading", "Refinery", "Docking", "Food Court"];
const services = w => (w?.amenities || []).map(a => typeof a === "string" ? a : a?.name).filter(Boolean).sort((a, b) => (SERVICES.indexOf(a) + 99) % 99 - (SERVICES.indexOf(b) + 99) % 99);
function placeCard(p){
  const c = placeCounts(p), w = wikiPlace(p.name), img = wikiImg(w, p.name), sv = services(w);
  return `<button class="panel lcard pl-card ${img ? "has-img" : ""}" data-pq="${esc(p.name)}">
    ${img ? `<div class="pl-img" style="background-image:url('${esc(img.thumbnail_url || img.original_url)}')"></div>` : ""}
    <h4>${esc(p.name)}</h4>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${p.system ? UIx.sys(p.system) : ""}<span class="tag">${esc(p.kind)}</span>${p.body && p.body !== p.name ? `<span class="tag">${esc(p.body)}</span>` : ""}</div>
    <div class="pl-nums"><span><b>${fmtNum(c.items)}</b> items</span><span><b>${fmtNum(c.coms)}</b> commodities</span><span><b>${p.terms.size}</b> shop${p.terms.size === 1 ? "" : "s"}</span></div>
    ${w?.description ? `<div class="pl-desc">${esc(w.description)}</div>` : ""}
    ${sv.length ? `<div class="pl-sv">${sv.slice(0, 6).map(a => `<span>${esc(a)}</span>`).join("")}${sv.length > 6 ? `<span class="muted">+${sv.length - 6}</span>` : ""}</div>` : ""}
    ${c.top.length ? `<div class="pl-top">${c.top.map(([k, n]) => `<span>${esc(k)} <small>${n}</small></span>`).join("")}</div>` : `<div class="muted" style="font-size:12px">No item prices reported</div>`}</button>`;
}
/* header for an opened place: wiki picture, description and every service */
function placeHead(name){
  const w = wikiPlace(name); if (!w) return "";
  const img = wikiImg(w, name), sv = services(w);
  return `<div class="panel pl-head">${img ? `<div class="pl-himg" style="background-image:url('${esc(img.original_url || img.thumbnail_url)}')"></div>` : ""}<div>
    <div class="muted" style="font-size:12px">${esc([w.type?.name === "LandingZone" ? "Landing zone" : w.type?.classification, w.parent?.name, String(w.system || "").replace(/ System$/, "")].filter(Boolean).join(" · "))}</div>
    ${w.description ? `<p style="margin:6px 0 8px">${esc(w.description)}</p>` : ""}
    ${sv.length ? `<div class="pl-sv">${sv.map(a => `<span>${esc(a)}</span>`).join("")}</div>` : ""}
    <div class="hint" style="margin-top:6px">From the Star Citizen Wiki${w.web_url ? ` · <button class="linkish" data-ext="${esc(w.web_url)}">open page ↗</button>` : ""}</div></div></div>`;
}
function placeSelect(cur){
  const groups = KIND_ORDER.map(k => [k, (PL.index || []).filter(p => p.kind === k)]).filter(g => g[1].length);
  const label = {City: "Cities", Station: "Stations", Outpost: "Outposts & other sites", "Planet / moon": "Whole planets & moons"};
  return `<select class="inp pl-select" data-plsel><option value="">All ${fmtNum((PL.index || []).length)} places with shops…</option>${groups.map(([k, list]) =>
    `<optgroup label="${esc(label[k])}">${list.map(p => `<option value="${esc(p.name)}" ${cur === p.name ? "selected" : ""}>${esc(p.name)}${p.system ? " · " + esc(p.system) : ""}</option>`).join("")}</optgroup>`).join("")}</select>`;
}
const termPlace = t => [t.city_name || t.space_station_name || t.outpost_name, t.moon_name || t.planet_name, t.star_system_name].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ");
function viewPlace(){
  loadPlaces();
  const q = (UI.pq || "").trim(), ql = q.toLowerCase(), f = (UI.pf || "").trim().toLowerCase();
  let h = UIx.head("Item Finder", "By location");
  h += `<div class="search big"><input class="inp" id="searchBox" list="itPlaceList" placeholder="Search places  ( / )" value="${esc(q)}" data-fkey="itpq" data-input="pq" autocomplete="off"></div>
    <datalist id="itPlaceList">${PL.places.map(n => `<option value="${esc(n)}">`).join("")}</datalist>
    ${q.length < 2 ? "" : `<div class="toolbar mt"><div class="chips">${[["all", "Everything"], ["items", "Items"], ["coms", "Commodities"]].map(([k, l]) => `<button class="chip ${(UI.pk || "all") === k ? "on" : ""}" data-pk="${k}">${l}</button>`).join("")}</div>
    <input class="inp" style="max-width:260px" placeholder="Filter the list…" value="${esc(UI.pf || "")}" data-fkey="itpf" data-input="pf"></div>`}`;
  if (!App.desktop) return h + `<div class="note-box">Open this through SCEtherLink.exe to read the shop data.</div>`;
  if (PL.err) return h + `<div class="note-box bad">${esc(PL.err)} <button class="btn sm ghost" data-act="plretry">Retry</button></div>`;
  if (!PL.terms) return h + UIx.loading("Reading every shop terminal…");
  if (q.length < 2){
    const sysF = UI.plSys || "All";
    const vis = PL.index.filter(p => sysF === "All" || p.system === sysF);
    const cities = vis.filter(p => p.kind === "City"), stations = vis.filter(p => p.kind === "Station");
    const systems = [...new Set(PL.index.map(p => p.system).filter(Boolean))].sort();
    h += `<div class="toolbar mt">${placeSelect("")}<div class="chips">${["All", ...systems].map(s => `<button class="chip sys-chip ${s !== "All" ? "c-" + s.toLowerCase() : ""} ${sysF === s ? "on" : ""}" data-plsys="${esc(s)}">${esc(s)}</button>`).join("")}</div></div>`;
    h += `<div class="panel-title mt">Cities</div><div class="lgrid">${cities.map(placeCard).join("") || `<p class="muted">None in ${esc(sysF)}.</p>`}</div>`;
    h += `<div class="panel-title mt">Stations</div><div class="lgrid">${stations.map(placeCard).join("") || `<p class="muted">None in ${esc(sysF)}.</p>`}</div>`;
    h += `<p class="hint mt">Outposts, other surface sites and whole planets or moons are in the list above. Pick a place to see everything its shops sell, with prices.</p>`;
    return h;
  }
  const all = [...PL.terms.values()];
  let terms = all.filter(t => PLACE_KEYS.some(k => String(t[k] || "").toLowerCase() === ql));
  if (!terms.length) terms = all.filter(t => PLACE_KEYS.slice(0, 6).some(k => String(t[k] || "").toLowerCase().includes(ql)) || String(t.name || "").toLowerCase().includes(ql));
  if (!terms.length) return h + UIx.empty("⌂", "No shops there", `No terminal is listed at “${esc(q)}”.`);
  const exactName = PL.places.find(n => n.toLowerCase() === ql) || "";
  h += `<div class="toolbar"><button class="btn sm ghost" data-pq="">← All places</button>${placeSelect(exactName)}</div>`;
  if (exactName && PL.index.find(p => p.name === exactName && (p.kind === "City" || p.kind === "Station"))) h += placeHead(exactName);
  const ids = new Set(terms.map(t => t.id)), kind = UI.pk || "all", rows = [];
  if (kind !== "coms") for (const p of PL.items) if (ids.has(p.id_terminal) && +p.price_buy > 0) rows.push({name: p.item_name, cat: PL.cats.get(p.id_category) || "Item", price: +p.price_buy, t: PL.terms.get(p.id_terminal), item: true});
  if (kind !== "items") for (const p of PL.coms) if (ids.has(p.id_terminal) && +p.price_buy > 0) rows.push({name: p.commodity_name || PL.cname.get(p.id_commodity) || "?", cat: "Commodity", price: +p.price_buy, t: PL.terms.get(p.id_terminal), unit: "/ SCU"});
  const shown = rows.filter(r => !f || [r.name, r.cat, r.t?.name].join(" ").toLowerCase().includes(f)).sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.price - b.price);
  const places = [...new Set(terms.map(termPlace))];
  h += `<p class="muted sm">${fmtNum(shown.length)} for sale at ${terms.length} terminal${terms.length === 1 ? "" : "s"} · ${esc(places.slice(0, 4).join(" / "))}${places.length > 4 ? ` and ${places.length - 4} more` : ""} · UEX community prices</p>`;
  if (!shown.length) return h + UIx.empty("∅", "Nothing listed", "No buy prices are reported for these terminals" + (f ? " that match the filter." : "."));
  h += `<div class="panel"><div class="tbl-wrap" style="max-height:66vh;overflow:auto"><table class="tbl"><thead><tr><th>Item</th><th>Type</th><th class="num">Price (aUEC)</th><th>Terminal</th><th>Place</th></tr></thead><tbody>
    ${shown.slice(0, 600).map(r => `<tr><td>${r.item ? `<button class="linkish" data-q="${esc(r.name)}" data-qgo="1">${esc(r.name)}</button>` : esc(r.name)} ${Inv.badge(r.name)}</td><td class="muted">${esc(r.cat)}</td><td class="num mono" style="color:var(--acc2)">${fmtNum(r.price)}${r.unit ? ` <small class="muted">${r.unit}</small>` : ""}</td><td>${esc(r.t?.name || "—")}</td><td class="muted">${esc(r.t ? termPlace(r.t) : "")}</td></tr>`).join("")}
    </tbody></table></div>${shown.length > 600 ? `<p class="muted">Showing 600 of ${fmtNum(shown.length)}. Use the filter to narrow it down.</p>` : ""}</div>`;
  return h;
}

function onClick(e){
  const t = e.target;
  const mq = t.closest("[data-mq]"); if (mq){ UI.mq = mq.dataset.mq; return App.render(); }
  const nf = t.closest("[data-nearfollow]"); if (nf){ cfg.nearFollow = nf.dataset.nearfollow === "1"; persist(); NL.key = ""; NL.data = null; NL.cat = "All"; NL.kind = "All"; NL.site = -1; return App.render(); }
  const nk = t.closest("[data-nearkind]"); if (nk){ NL.kind = nk.dataset.nearkind; NL.site = -1; return App.render(); }
  const nc = t.closest("[data-nearcat]"); if (nc){ NL.cat = nc.dataset.nearcat; return App.render(); }
  const ns = t.closest("[data-nearsite]"); if (ns){ NL.site = +ns.dataset.nearsite; App.render(); document.querySelector(".main")?.scrollTo?.(0, 0); return; }
  const ni = t.closest("[data-nearitem]"); if (ni) return App.byId.items.searchFor(ni.dataset.nearitem);
  if (t.closest("[data-nearall]")){ NL.all = !NL.all; return App.render(); }
  const pq = t.closest("[data-pq]"); if (pq){ UI.pq = pq.dataset.pq; UI.pf = ""; App.render(); document.querySelector(".main")?.scrollTo?.(0, 0); return; }
  const ex = t.closest("[data-ext]"); if (ex){ App.openExternal(ex.dataset.ext); return; }
  const ps = t.closest("[data-plsys]"); if (ps){ UI.plSys = ps.dataset.plsys; return App.render(); }
  const pk = t.closest("[data-pk]"); if (pk){ UI.pk = pk.dataset.pk; return App.render(); }
  const qg = t.closest("[data-qgo]"); if (qg){ UI.view = "search"; UI.q = qg.dataset.q; I.open.clear(); App.pushHistory?.(); runSearch(1); return; }
  const la = t.closest("[data-lootall]"); if (la){ e.stopPropagation(); const L = LT[la.dataset.lootall]; if (L) L.all = !L.all; return App.render(); }
  const ls = t.closest("[data-lootsite]"); if (ls){ e.stopPropagation(); const name = ls.dataset.lootname; copyText(name).then(ok => App.toast(ok ? `Copied “${name}”. Paste it into their search.` : `Search for “${name}” on their site.`)); App.openExternal(LOOT_SITES[ls.dataset.lootsite]); return; }
  const sv = t.closest("[data-save]"); if (sv){ e.stopPropagation(); const it = I.results.find(x => x.uuid === sv.dataset.save) || I.saved[sv.dataset.save]; if (it) toggleSave(it); return; }
  const us = t.closest("[data-unsave]"); if (us){ cfg.saved = cfg.saved.filter(s => s.uuid !== us.dataset.unsave); persist(); return App.render(); }
  const op = t.closest("[data-open]"); if (op && !t.closest("a,button")){ const u = op.dataset.open; I.open.has(u) ? I.open.delete(u) : I.open.add(u); return App.render(); }
  const q = t.closest("[data-q]"); if (q){ UI.q = q.dataset.q; I.open.clear(); runSearch(1); return; }
  const sy = t.closest("[data-sys]"); if (sy){ UI.sys = sy.dataset.sys; return App.render(); }
  const so = t.closest("[data-shipopen]"); if (so && !t.closest("a,button")){ const id = +so.dataset.shipopen; SH.open.has(id) ? SH.open.delete(id) : SH.open.add(id); return App.render(); }
  const sy2 = t.closest("[data-shipyard]"); if (sy2) return App.byId.shipyard?.openShip(sy2.dataset.shipyard);
  const sa = t.closest("[data-shipsall]"); if (sa){ SH.q = sa.dataset.shipsall; UI.view = "ships"; App.render(); App.pushHistory?.(); return; }
  const bp = t.closest("[data-bp]"); if (bp) return App.byId.blueprints?.searchFor(bp.dataset.bp);
  const a = t.closest("[data-act]");
  if (a?.dataset.act === "sold"){ UI.sold = !UI.sold; cfg.sold = UI.sold; persist(); return App.render(); }
  if (a?.dataset.act === "refreshSaved"){ I.saved = {}; return loadSaved(); }
  if (a?.dataset.act === "shrent"){ SH.rent = !SH.rent; return App.render(); }
  if (a?.dataset.act === "shretry"){ SH.err = ""; return loadShips(); }
  if (a?.dataset.act === "bxretry"){ BX.err = ""; return loadBlueprints(); }
  if (a?.dataset.act === "plretry"){ PL.err = ""; return loadPlaces(); }
  if (t.closest("[data-more]")) return runSearch((I.meta?.current_page || 1) + 1);
  if (t.closest("[data-research]")) return runSearch(1);
}
function onInput(e){
  if (e.target.dataset.input === "q"){ UI.q = e.target.value; I.open.clear(); App.queueRender(); search(); }
  if (e.target.dataset.input === "shq"){ SH.q = e.target.value; App.queueRender(); }
  if (e.target.dataset.input === "nq"){ NL.q = e.target.value; App.queueRender(); return; }
  if (["mq", "pq", "pf"].includes(e.target.dataset.input)){ UI[e.target.dataset.input] = e.target.value; App.queueRender(); }
}
function onChange(e){
  if (e.target.dataset.shsort !== undefined){ SH.sort = e.target.value; App.render(); }
  if (e.target.dataset.nearpick !== undefined){
    const [k, name, system] = e.target.value.split("|");
    cfg.nearPick = !k ? {} : k === "b" ? {body: name, system} : {place: name, system};
    persist(); NL.key = ""; NL.data = null; NL.cat = "All"; NL.kind = "All"; nearLoad(); return App.render();
  }
  if (e.target.dataset.plsel !== undefined){ UI.pq = e.target.value; UI.pf = ""; App.render(); }
}

App.register({
  id: "items", name: "Item Finder", tagline: "Where to buy it", icon: "⌖", theme: "items", rgb: "47,230,160",
  desc: "Search any item and see every shop that sells it, cheapest first. Or find what a material is used for, and everything sold at a place.",
  ui: UI, init,
  nav: () => [["Find"], ["search","⌕","Search"], ["material","⌬","By crafting material"], ["place","⌂","By location"], ["nearby","◎","Nearby loot"], ["ships","⬡","Ships & vehicles"], ["saved","★","Saved items", cfg.saved.length], ["About"], ["about","ⓘ","Data Source"]],
  onNav: key => { UI.view = key; if (key === "saved") setTimeout(loadSaved, 0); if (key === "nearby"){ clearTimeout(NL.glTimer); NL.glTimer = 0; } },
  render: () => ({search:viewSearch, material:viewMaterial, place:viewPlace, nearby:viewNearby, ships:viewShips, saved:viewSaved, about:viewAbout}[UI.view] || viewSearch)(),
  prefetch: () => Promise.all([loadBlueprints(), loadPlaces().then(warmPlaces), loadShips()]),
  enter: () => { if (UI.view === "search" && UI.q.trim().length >= 2 && !I.results.length && !I.loading && !I.error) runSearch(1); if (UI.view === "saved") setTimeout(loadSaved, 0); },
  onClick, onInput, onChange,
  searchShips: q => { App.switchTo("items"); UI.view = "ships"; SH.q = q || ""; App.syncHistory(); App.render(); },
  focusSearch: () => { if (!["search", "material", "place"].includes(UI.view)){ UI.view = "search"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  /* Star Map: open Nearby loot for a place ({body, system, place}); win opens it in its own window */
  nearAt: (pick, win) => {
    cfg.nearFollow = false; cfg.nearPick = Object.fromEntries(Object.entries(pick || {}).filter(([, v]) => v));
    NL.key = ""; NL.data = null; NL.cat = "All"; NL.kind = "All"; NL.site = -1; App.saveSettings();
    if (win) return setTimeout(() => App.popOut("items", "nearby"), 400);   // let the settings save land first
    UI.view = "nearby"; App.switchTo("items"); App.syncHistory?.(); App.render(); nearLoad();
  },
  searchFor: q => { App.switchTo("items"); UI.view = "search"; UI.q = q; I.open.clear(); App.syncHistory(); runSearch(1); },
  sideFoot: () => "STATS FROM THE GAME FILES<br>UEX PRICES VIA STAR CITIZEN WIKI API · UEX",
});
})();

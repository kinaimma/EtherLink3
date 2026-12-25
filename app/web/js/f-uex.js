"use strict";
/* UEX Lite: live commodity prices and the player marketplace, from the UEX
   Corp community API (uexcorp.space). Read-only: deals are started on UEX. */
(() => {
const UEX_SITE = "https://uexcorp.space";
const UI = {view:"watch", tab:"hot", layout:"list", q:"", cid:null, pick:"", sys:"All", scu:"", onlyLive:true,
            mOp:"all", mType:"all", mSys:"All", mCat:"all", mSort:"new", mq:"", lid:null};
const D = {base:false, baseErr:"", loading:false, err:"", stale:"", loadedAt:0, nextAt:0,
           com:[], byId:{}, byCode:{}, prices:[], term:{}, status:{}, systems:{}, rank:{}, agg:{}, hist:{}, shown:{}, rects:null, anim:true,
           mk:{list:[], at:0, loading:false, err:"", cats:{}, more:null, moreFor:null, moreLoading:false}};
let cfg, timer = null, tickT = null;
const MAN = {busy: false, at: 0}, MAN_GAP = 45000;   // manual Refresh: in flight, last click

function init(){
  cfg = App.sec("uex");
  cfg.watch = cfg.watch || [];
  cfg.refreshMin = cfg.refreshMin || 5;
  if (cfg.layout) UI.layout = cfg.layout;
  if (cfg.cid) UI.cid = cfg.cid;
  if (cfg.scu) UI.scu = cfg.scu;
  document.addEventListener("visibilitychange", () => { if (!document.hidden && D.base && Date.now() >= D.nextAt) refresh(); });
}
const persist = () => App.saveSettings();
const here = () => App.cur?.id === "uex";
async function uex(path, params = {}, fresh){
  const q = new URLSearchParams({p: path});
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, v);
  if (fresh) q.set("fresh", "1");
  const r = await App.api("/api/uex?" + q.toString());
  if (r && r.__cache === "stale") D.stale = "UEX couldn't be reached, so these are the last prices the app saved.";
  return Array.isArray(r?.data) ? r.data : (r?.data ?? []);
}

/* ---------------- number formatting ---------------- */
const k = n => { n = +n || 0; const a = Math.abs(n); return a >= 1e9 ? (n/1e9).toFixed(2) + "B" : a >= 1e6 ? (n/1e6).toFixed(2) + "M" : a >= 1e4 ? (n/1e3).toFixed(1) + "K" : a >= 1e3 ? (n/1e3).toFixed(2) + "K" : fmtNum(n, a < 10 ? 2 : 0); };
const pct = p => (p > 0 ? "+" : "") + (p * 100).toFixed(2) + "%";
const ago = s => s ? timeAgo((+s) * 1000) : "";
const dir = p => p > 0.0005 ? "up" : p < -0.0005 ? "dn" : "flat";
const arrow = p => p > 0.0005 ? "↑" : p < -0.0005 ? "↓" : "→";

/* open Where to Buy / Sell for a commodity by name (used by Blueprints and Wikelo) */
function pickByName(name){
  const n = String(name).toLowerCase().replace(/\s*\((ore|raw)\)\s*$/, "").trim();
  const loose = x => x.toLowerCase().replace(/\s*\(.*\)$/, "").replace(/aluminium/, "aluminum").replace(/quantainium/, "quantanium").replace(/[^a-z0-9]/g, "");
  const c = D.com.find(x => x.name.toLowerCase() === n) || D.com.find(x => loose(x.name) === loose(n)) || D.com.find(x => x.name.toLowerCase().startsWith(n));
  if (c){ UI.cid = c.id; UI.pick = ""; cfg.cid = c.id; } else { UI.cid = null; UI.pick = name; }
  UI.sys = "All";
}
/* ---------------- loading ---------------- */
async function loadBase(){
  if (D.base || D.loading) return;
  D.loading = true; D.baseErr = ""; if (here()) App.render();
  try {
    const [com, terms, systems, status] = await Promise.all([uex("/commodities"), uex("/terminals"), uex("/star_systems"), uex("/commodities_status").catch(() => [])]);
    D.com = com.filter(c => c.is_visible !== 0);
    for (const c of D.com){ D.byId[c.id] = c; D.byCode[c.code] = c; }
    for (const t of terms) D.term[t.id] = t;
    for (const s of systems) D.systems[s.id] = s;
    const addStatus = (side, arr) => { for (const s of arr || []) if (s && s.code != null) (D.status[side] = D.status[side] || {})[s.code] = s; };
    if (Array.isArray(status)){ addStatus("buy", status); addStatus("sell", status); }
    else if (status && typeof status === "object"){ addStatus("buy", status.buy); addStatus("sell", status.sell); }
    D.base = true;
    if (D.want){ pickByName(D.want); D.want = ""; }
    uex("/commodities_ranking").then(r => { for (const x of r) D.rank[x.id] = x; computeAgg(); if (here()) App.render(); }).catch(() => {});
    await refresh(true);
  } catch(e){ D.baseErr = e.message; }
  D.loading = false; if (here()) App.render();
}
async function refresh(first){
  if (!App.desktop) return;
  clearTimeout(timer);
  try {
    D.stale = "";
    const [prices, hist] = await Promise.all([uex("/commodities_prices_all"), App.api("/api/uex/history").catch(() => ({points:{}}))]);
    D.prices = prices; D.hist = hist.points || {}; D.err = "";
    D.loadedAt = Date.now();
    computeAgg();
  } catch(e){ D.err = e.message; }
  D.nextAt = Date.now() + cfg.refreshMin * 60000;
  timer = setTimeout(() => refresh(), cfg.refreshMin * 60000);
  if (here() && (UI.view === "watch" || UI.view === "sell" || UI.view === "buy")){ captureRects(); App.render(); }
}

/* per-commodity aggregates across every terminal */
function computeAgg(){
  const A = {};
  for (const p of D.prices){
    const c = D.byId[p.id_commodity]; if (!c) continue;
    const a = A[c.id] || (A[c.id] = {id:c.id, code:c.code, name:c.name, kind:c.kind || "", s:0, sn:0, s15:0, s15n:0, b:0, bn:0, b15:0, b15n:0, bestSell:null, bestBuy:null, demand:0, stock:0, terms:0, upd:0});
    a.terms++;
    if (p.price_sell > 0){ a.s += +p.price_sell; a.sn++; if (!a.bestSell || p.price_sell > a.bestSell.price_sell) a.bestSell = p; a.demand += +p.scu_sell || 0; }
    if (p.price_sell_avg > 0){ a.s15 += +p.price_sell_avg; a.s15n++; }
    if (p.price_buy > 0){ a.b += +p.price_buy; a.bn++; if (!a.bestBuy || p.price_buy < a.bestBuy.price_buy) a.bestBuy = p; a.stock += +p.scu_buy || 0; }
    if (p.price_buy_avg > 0){ a.b15 += +p.price_buy_avg; a.b15n++; }
    a.upd = Math.max(a.upd, +p.date_modified || 0);
  }
  const now = Date.now() / 60000;
  for (const a of Object.values(A)){
    a.side = a.sn ? "sell" : "buy";
    a.price = a.sn ? a.s / a.sn : a.bn ? a.b / a.bn : 0;
    const base15 = a.sn ? (a.s15n ? a.s15 / a.s15n : 0) : (a.b15n ? a.b15 / a.b15n : 0);
    const pts = (D.hist[a.code] || []).map(p => [p[0], a.sn ? p[1] : p[2]]).filter(p => p[1] > 0);
    a.spark = pts.slice(-72).map(p => p[1]);
    let ref = null, label = "";
    const old = pts.filter(p => now - p[0] >= 20 * 60);
    if (old.length){ ref = old.reduce((x, y) => Math.abs(now - y[0] - 1440) < Math.abs(now - x[0] - 1440) ? y : x); label = Math.round((now - ref[0]) / 60) >= 20 ? "24h" : ""; }
    else if (pts.length && now - pts[0][0] >= 180){ ref = pts[0]; label = Math.round((now - ref[0]) / 60) + "h"; }
    if (ref){ a.chg = (a.price - ref[1]) / ref[1]; a.chgLabel = label; }
    else if (base15){ a.chg = (a.price - base15) / base15; a.chgLabel = "vs 15d avg"; }
    else { a.chg = 0; a.chgLabel = ""; }
    a.rank = D.rank[a.id]?.cax_score || 0;
    a.heat = Math.abs(a.chg) * 100 * Math.log10(10 + a.terms) + a.rank / 25;
  }
  D.agg = A;
}
const group = c => { const kd = (c.kind || "").toLowerCase(); if (/gas/.test(kd) || c.is_inert) return "gases"; if (c.is_mineral || c.is_raw || c.is_refined || /metal|mineral|halogen|gem/.test(kd)) return "minerals"; return "trade"; };
function watchList(tab){
  let rows = Object.values(D.agg).filter(a => a.price > 0);
  if (tab === "fav") rows = rows.filter(a => cfg.watch.includes(a.code));
  else if (tab !== "all" && tab !== "hot") rows = rows.filter(a => group(D.byId[a.id]) === tab);
  const q = UI.q.trim().toLowerCase();
  if (q) rows = rows.filter(a => a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q));
  if (tab === "hot" && !q) return rows.sort((x, y) => y.heat - x.heat).slice(0, 28);
  if (tab === "all") return rows.sort((x, y) => x.name.localeCompare(y.name));
  return rows.sort((x, y) => Math.abs(y.chg) - Math.abs(x.chg));
}
function tabCounts(){
  const c = {hot:0, minerals:0, gases:0, trade:0, all:0, fav:0};
  for (const a of Object.values(D.agg)){ if (!(a.price > 0)) continue; c.all++; c[group(D.byId[a.id])]++; if (cfg.watch.includes(a.code)) c.fav++; }
  c.hot = Math.min(28, c.all);
  return c;
}

/* ---------------- shared bits ---------------- */
function spark(vals, d, w = 96, h = 28){
  if (!vals || vals.length < 2) return `<svg class="spark none" viewBox="0 0 ${w} ${h}"><title>Collecting price history: the trend line fills in as the app runs</title><line x1="2" y1="${h/2}" x2="${w-2}" y2="${h/2}"/></svg>`;
  const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
  const pts = vals.map((v, i) => [2 + i * (w - 4) / (vals.length - 1), h - 3 - (v - mn) / r * (h - 6)]);
  const line = pts.map(p => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ");
  return `<svg class="spark ${d}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polygon points="2,${h} ${line} ${w-2},${h}" class="fill"/><polyline points="${line}" pathLength="100"/></svg>`;
}
const chgPill = a => a.chgLabel ? `<span class="chg ${dir(a.chg)}" title="${esc(a.chgLabel === "vs 15d avg" ? "Compared with UEX's 15-day average. Once the app has collected a day of its own history this becomes a 24-hour change." : "Change over the last " + a.chgLabel)}">${arrow(a.chg)} ${pct(Math.abs(a.chg)).replace("+", "")}</span>` : `<span class="chg flat">—</span>`;
const star = code => `<button class="star ${cfg.watch.includes(code) ? "on" : ""}" data-star="${esc(code)}" title="${cfg.watch.includes(code) ? "Remove from" : "Add to"} watchlist">★</button>`;
function sysName(t){ return t?.star_system_name || D.systems[t?.id_star_system]?.name || ""; }
function placeName(t){
  if (!t) return "";
  const sys = (sysName(t) || "").toLowerCase();
  const parts = [t.city_name || t.space_station_name || t.outpost_name || "", t.moon_name || t.planet_name || t.orbit_name || ""];
  return [...new Set(parts.filter(x => x && x.toLowerCase() !== sys))].join(" · ");
}
const termName = p => { const t = D.term[p.id_terminal]; return t?.displayname || t?.nickname || p.terminal_name || t?.name || "Terminal"; };
function statusTag(side, code){
  if (code == null || code === "") return "";
  const s = D.status[side]?.[code];
  const lvl = Math.max(1, Math.min(7, +code || 1));
  const name = s?.name_short || s?.name || ("Level " + code);
  return `<span class="inv-lvl" title="${esc(s?.name || name)}">${[1,2,3,4,5,6,7].map(i => `<i class="${i <= lvl ? "on" : ""}"></i>`).join("")}<span>${esc(name)}</span></span>`;
}
function head(title, right = ""){
  return UIx.head("UEX Lite", title, `${right}<span class="via">via <a href="${UEX_SITE}/">UEX Corp</a></span>`);
}
function notReady(){
  if (!App.desktop) return UIx.empty("¤", "Needs the desktop app", "UEX Lite fetches live data through SCEtherLink.exe.");
  if (D.baseErr) return UIx.empty("⚠", "Couldn't load UEX data", esc(D.baseErr), `<button class="btn" data-act="retry">Try again</button>`);
  if (!D.base){ loadBase(); return UIx.loading("Fetching commodities, terminals and prices from UEX…"); }
  return "";
}

/* ---------------- Market Watch ---------------- */
function viewWatch(){
  const nr = notReady(); if (nr) return head("Market watch") + nr;
  const all = Object.values(D.agg).filter(a => a.price > 0);
  const rows = watchList(UI.tab), cnt = tabCounts();
  const withChg = all.filter(a => a.chgLabel);
  const gain = withChg.slice().sort((x, y) => y.chg - x.chg)[0], loss = withChg.slice().sort((x, y) => x.chg - y.chg)[0];
  const demand = all.filter(a => a.sn).sort((x, y) => y.demand - x.demand)[0];
  const terms = new Set(D.prices.map(p => p.id_terminal)).size;
  const tape = all.slice().sort((x, y) => y.heat - x.heat).slice(0, 30);
  const tapeHtml = tape.map(a => `<span class="tk" data-go="${esc(a.id)}"><b>${esc(a.code)}</b> ${k(a.price)} <i class="${dir(a.chg)}">${arrow(a.chg)} ${(Math.abs(a.chg) * 100).toFixed(2)}%</i></span>`).join("");
  let h = head("Market watch", `<span class="live"><i></i>LIVE</span><span class="cd" title="Next update"><svg viewBox="0 0 36 36"><circle class="bg" cx="18" cy="18" r="15"/><circle class="fg" cx="18" cy="18" r="15" pathLength="100"/></svg><span id="uexCd">${mmss(D.nextAt - Date.now())}</span></span><button class="btn ghost sm" data-act="refresh" ${MAN.busy ? "disabled" : ""}>↻ Refresh</button>`);
  if (D.err) h += `<div class="note-box bad">Couldn't refresh prices: ${esc(D.err)}</div>`;
  if (D.stale) h += `<div class="note-box">${esc(D.stale)}</div>`;
  h += `<div class="tape"><div class="tape-track">${tapeHtml}${tapeHtml}</div></div>`;
  const card = (lbl, a, val, sub) => `<button class="mw-card" ${a ? `data-go="${esc(a.id)}"` : ""}><div class="lbl">${lbl}</div><div class="v">${a ? esc(a.name) : "—"}</div><div class="s">${val}</div><div class="muted" style="font-size:11.5px">${sub}</div></button>`;
  h += `<div class="mw-cards">
    ${card("Top gainer", gain, gain ? `<span class="chg up">↑ ${(gain.chg * 100).toFixed(2)}%</span> ${k(gain.price)} aUEC` : "", gain ? esc(gain.chgLabel) : "")}
    ${card("Top loser", loss, loss ? `<span class="chg dn">↓ ${(Math.abs(loss.chg) * 100).toFixed(2)}%</span> ${k(loss.price)} aUEC` : "", loss ? esc(loss.chgLabel) : "")}
    ${card("Most wanted", demand, demand ? `${k(demand.demand)} SCU demand` : "", demand ? "across " + demand.sn + " terminals" : "")}
    <div class="mw-card static"><div class="lbl">Tracking</div><div class="v">${all.length} commodities</div><div class="s">${terms} terminals</div><div class="muted" style="font-size:11.5px">updated ${D.loadedAt ? timeAgo(D.loadedAt) : "—"}</div></div></div>`;
  const tabs = [["hot","🔥 Hot"],["minerals","Minerals"],["gases","Gases"],["trade","Trade goods"],["all","All"],["fav","★ Watchlist"]];
  h += `<div class="panel mw"><div class="mw-bar"><div class="mw-tabs">${tabs.map(([id, l]) => `<button class="mw-tab ${UI.tab === id ? "on" : ""}" data-tab="${id}">${l}<span class="n">${cnt[id]}</span></button>`).join("")}</div>
    <div class="sp"></div><input class="inp" style="width:190px" placeholder="Filter  ( / )" value="${esc(UI.q)}" data-q data-fkey="uexq">
    <div class="seg"><button class="${UI.layout === "list" ? "on" : ""}" data-layout="list" title="List">≡</button><button class="${UI.layout === "grid" ? "on" : ""}" data-layout="grid" title="Heat map">▦</button></div></div>`;
  if (!rows.length) h += `<div class="empty" style="padding:30px"><p class="muted">${UI.tab === "fav" ? "Click ☆ on commodities to keep them here." : "Nothing matches."}</p></div>`;
  else if (UI.layout === "grid"){
    h += `<div class="heat ${D.anim ? "anim" : ""}">${rows.map((a, i) => { const t = Math.min(1, Math.abs(a.chg) / 0.08); const rgb = a.chg >= 0 ? "40,214,140" : "255,84,96";
      return `<button class="hm" data-go="${esc(a.id)}" data-code="${esc(a.code)}" style="--i:${i};background:rgba(${rgb},${(0.06 + t * 0.42).toFixed(3)});border-color:rgba(${rgb},${(0.2 + t * 0.6).toFixed(2)})"><b>${esc(a.code)}</b><span class="nm">${esc(a.name)}</span><span class="pr" data-num="${a.price}">${k(a.price)}</span><span class="chg ${dir(a.chg)}">${arrow(a.chg)} ${(Math.abs(a.chg) * 100).toFixed(1)}%</span></button>`; }).join("")}</div>`;
  } else {
    h += `<div class="mw-list ${D.anim ? "anim" : ""}">${rows.map((a, i) => {
      const best = a.side === "sell" ? a.bestSell : a.bestBuy, d = dir(a.chg);
      return `<div class="mw-row" data-go="${esc(a.id)}" data-code="${esc(a.code)}" style="--i:${i}">
        ${star(a.code)}
        <div class="mw-nm"><div class="n">${esc(a.name)} <span class="code">${esc(a.code)}</span>${D.byId[a.id]?.is_illegal ? ` <span class="tag bad">illegal</span>` : ""}</div>
          <div class="s">${a.side === "sell" ? "Best sell" : "Buy only · best"} <b>${k(a.side === "sell" ? best?.price_sell : best?.price_buy)}</b> at ${esc(best ? termName(best) : "—")}</div></div>
        ${spark(a.spark, d)}
        <div class="mw-pr"><div class="p" data-num="${a.price}">${k(a.price)}</div><div class="u">aUEC avg / SCU</div></div>
        <div class="mw-ch">${chgPill(a)}<div class="u">${esc(a.chgLabel)}</div></div>
        <div class="mw-scu"><b>${k(a.side === "sell" ? a.demand : a.stock)}</b><div class="u">SCU ${a.side === "sell" ? "demand" : "stock"}</div></div>
      </div>`; }).join("")}</div>`;
  }
  h += `</div><p class="hint">Click a commodity to see where to sell or buy it. ${UIx.help(`Prices are reported by the UEX community and refresh every ${cfg.refreshMin} minutes. UEX itself updates hourly. Changes are compared with UEX's 15-day average until the app has a day of its own price history, then they are 24-hour changes.`)}</p>`;
  return h;
}

/* ---------------- Where to Sell / Where to Buy ---------------- */
function picker(side){
  const q = UI.pick.trim().toLowerCase();
  const list = Object.values(D.agg).filter(a => side === "sell" ? a.sn : a.bn)
    .filter(a => !q || a.name.toLowerCase().includes(q) || a.code.toLowerCase().includes(q))
    .sort((x, y) => q ? x.name.localeCompare(y.name) : y.heat - x.heat).slice(0, q ? 40 : 24);
  return `<div class="pick-grid">${list.map(a => `<button class="pick ${UI.cid === a.id ? "on" : ""}" data-cid="${esc(a.id)}"><b>${esc(a.code)}</b><span>${esc(a.name)}</span><i>${k(side === "sell" ? a.bestSell?.price_sell : a.bestBuy?.price_buy)}</i></button>`).join("") || `<p class="muted">No commodity matches “${esc(UI.pick)}”.</p>`}</div>`;
}
function viewTrade(side){
  const title = side === "sell" ? "Where to sell" : "Where to buy";
  const nr = notReady(); if (nr) return head(title) + nr;
  const seg = `<div class="seg big"><button class="${side === "sell" ? "on" : ""}" data-nav-go="sell">▲ Sell</button><button class="${side === "buy" ? "on" : ""}" data-nav-go="buy">▼ Buy</button></div>`;
  let h = head(title, seg);
  const c = D.byId[UI.cid], a = c && D.agg[c.id];
  h += `<div class="panel"><div class="trade-top"><input class="inp" style="flex:1;min-width:220px" placeholder="Search commodities  ( / )" value="${esc(UI.pick)}" data-pick data-fkey="uexpick">
    ${c ? `<span class="cur-com">${esc(c.name)} <span class="code">${esc(c.code)}</span><button class="x-btn" data-act="clearCom" title="Pick another">✕</button></span>` : ""}</div>
    ${!c || UI.pick ? picker(side) : ""}</div>`;
  if (!c) return h + `<p class="hint">Pick a commodity to compare every terminal that ${side === "sell" ? "buys it from you" : "sells it"}.</p>`;

  let rows = D.prices.filter(p => p.id_commodity === c.id && (side === "sell" ? p.price_sell > 0 : p.price_buy > 0));
  const counts = {}; for (const p of rows){ const s = sysName(D.term[p.id_terminal]) || "Unknown"; counts[s] = (counts[s] || 0) + 1; }
  if (UI.sys !== "All") rows = rows.filter(p => (sysName(D.term[p.id_terminal]) || "Unknown") === UI.sys);
  if (UI.onlyLive) rows = rows.filter(p => side === "sell" ? (+p.scu_sell || 0) > 0 || p.status_sell == null || +p.status_sell > 1 : (+p.scu_buy || 0) > 0 || p.status_buy == null || +p.status_buy > 1);
  rows.sort((x, y) => side === "sell" ? y.price_sell - x.price_sell : x.price_buy - y.price_buy);
  const scu = Math.max(0, +UI.scu || 0);
  const bestSellAll = a?.bestSell?.price_sell || 0;

  const flags = [c.is_illegal && ["bad","Illegal in some jurisdictions"], c.is_volatile_qt && ["fav","Volatile in quantum"], c.is_volatile_time && ["fav","Decays over time"], c.is_explosive && ["bad","Explosive"], c.is_buggy && ["fav","Recently reported buggy"]].filter(Boolean);
  h += `<div class="com-sum">
    <div><div class="lbl">Commodity</div><div class="v">${esc(c.name)}</div><div class="muted">${esc(c.kind || "")}${flags.length ? " " + flags.map(([cl, t]) => `<span class="tag ${cl}">${esc(t)}</span>`).join(" ") : ""}</div></div>
    <div><div class="lbl">Best sell</div><div class="v up">${a?.bestSell ? fmtNum(a.bestSell.price_sell) : "—"}</div><div class="muted">${a?.bestSell ? esc(termName(a.bestSell)) : "nowhere buys it"}</div></div>
    <div><div class="lbl">Best buy</div><div class="v">${a?.bestBuy ? fmtNum(a.bestBuy.price_buy) : "—"}</div><div class="muted">${a?.bestBuy ? esc(termName(a.bestBuy)) : "not sold anywhere"}</div></div>
    <div><div class="lbl">Best margin</div><div class="v ${a?.bestSell && a?.bestBuy ? "up" : ""}">${a?.bestSell && a?.bestBuy ? fmtNum(a.bestSell.price_sell - a.bestBuy.price_buy) : "—"}</div><div class="muted">aUEC per SCU</div></div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">${star(c.code)}<a href="${UEX_SITE}/commodities/info/name/${encodeURIComponent(c.slug || slug(c.name))}/">Open on UEX ↗</a></div></div>`;

  const sysOrder = ["Stanton","Pyro","Nyx", ...Object.keys(counts).filter(s => !["Stanton","Pyro","Nyx"].includes(s))].filter(s => counts[s]);
  h += `<div class="filters"><div class="chips"><button class="chip ${UI.sys === "All" ? "on" : ""}" data-sys="All">All systems<span class="n">${Object.values(counts).reduce((x, y) => x + y, 0)}</span></button>${sysOrder.map(s => `<button class="chip ${UI.sys === s ? "on" : ""}" data-sys="${esc(s)}">${UIx.sys(s)}<span class="n">${counts[s]}</span></button>`).join("")}</div>
    <div class="sp"></div>
    <label class="muted" style="display:flex;align-items:center;gap:6px;font-size:12.5px">${side === "sell" ? "Cargo to sell" : "SCU to buy"} <input class="inp" type="number" min="0" step="1" style="width:96px" value="${esc(UI.scu)}" data-scu data-fkey="uexscu" placeholder="SCU"></label>
    <label class="opt-chk"><input type="checkbox" data-live ${UI.onlyLive ? "checked" : ""}> ${side === "sell" ? "Only terminals with demand" : "Only terminals with stock"}</label></div>`;

  if (!rows.length) return h + UIx.empty("∅", "No terminals", side === "sell" ? "No terminal in this filter is buying it right now." : "No terminal in this filter sells it right now.");
  const top = side === "sell" ? rows[0].price_sell : rows[0].price_buy;
  h += `<div class="tbl-wrap"><table class="tbl trade"><thead><tr><th class="num">aUEC / SCU</th><th></th><th>Terminal</th><th>System</th><th>Location</th><th class="num">${side === "sell" ? "Demand" : "Stock"}</th><th>Inventory</th><th class="num">Max box</th>${scu ? `<th class="num">${side === "sell" ? "You'd get" : "You'd pay"}</th>` : ""}${side === "buy" && bestSellAll ? `<th class="num">Margin / SCU</th>` : ""}<th>Updated</th></tr></thead><tbody>
    ${rows.map((p, i) => {
      const t = D.term[p.id_terminal], price = side === "sell" ? +p.price_sell : +p.price_buy;
      const vol = side === "sell" ? +p.scu_sell || 0 : +p.scu_buy || 0;
      const diff = top ? (price - top) / top : 0;
      const n = scu ? Math.min(scu, vol || scu) : 0;
      return `<tr class="${i === 0 ? "hl" : ""}"><td class="num big">${fmtNum(price)}</td><td class="muted mono" style="font-size:11px">${i ? (diff * 100).toFixed(1) + "%" : "best"}</td>
        <td><b>${esc(termName(p))}</b>${t?.is_player_owned ? ` <span class="tag">player</span>` : ""}</td><td>${UIx.sys(sysName(t))}</td><td class="muted">${esc(placeName(t))}</td>
        <td class="num mono">${vol ? fmtNum(vol) + " SCU" : "—"}</td><td>${statusTag(side, side === "sell" ? p.status_sell : p.status_buy)}</td>
        <td class="num mono">${t?.max_container_size ? esc(t.max_container_size) : p.container_sizes ? esc(String(p.container_sizes).split(",").pop()) : "—"}</td>
        ${scu ? `<td class="num">${fmtNum(n * price)}${vol && vol < scu ? `<div class="muted" style="font-size:11px">only ${fmtNum(vol)} SCU</div>` : ""}</td>` : ""}
        ${side === "buy" && bestSellAll ? `<td class="num ${bestSellAll - price > 0 ? "up" : "dn"}">${fmtNum(bestSellAll - price)}</td>` : ""}
        <td class="muted mono" style="font-size:11.5px">${esc(ago(p.date_modified))}</td></tr>`; }).join("")}</tbody></table></div>
    <p class="hint">Stock and demand are community reports. Check the terminal before a big haul.${side === "buy" ? " " + UIx.help("Margin compares each price with the best sell price anywhere.") : ""}</p>`;
  return h;
}

/* ---------------- Marketplace ---------------- */
async function loadMarket(force){
  if (D.mk.loading) return;
  D.mk.loading = true; D.mk.err = ""; if (here()) App.render();
  try {
    const [list, cats] = await Promise.all([uex("/marketplace_listings", {}, force), Object.keys(D.mk.cats).length ? null : uex("/categories").catch(() => [])]);
    D.mk.list = list.filter(l => !+l.is_sold_out);
    if (cats) for (const c of cats) D.mk.cats[c.id] = c;
    D.mk.at = Date.now();
    if (!D.base && !D.loading) loadBase();
  } catch(e){ D.mk.err = e.message; }
  D.mk.loading = false; if (here()) App.render();
}
async function loadMore(l){
  const id = l.id;
  D.mk.moreFor = id; D.mk.more = null; D.mk.moreLoading = true; App.render();
  let more = [];
  try { more = (await uex("/marketplace_listings", {id_item: l.id_item, operation: l.operation})).filter(x => !+x.is_sold_out); }
  catch(e){ if (D.mk.moreFor === id) App.toast(e.message, true); }
  if (D.mk.moreFor !== id) return;      // the user opened another listing meanwhile: this reply isn't for it
  D.mk.more = more; D.mk.moreLoading = false; if (here()) App.render();
}
const photosOf = l => { let p = l.photos; if (typeof p === "string"){ try { p = JSON.parse(p); } catch(e){ p = p.split(/[\s,]+/); } } return (Array.isArray(p) ? p : []).map(x => typeof x === "string" ? x : x?.url || "").filter(u => /^https:\/\//.test(u)); };
const opTag = l => l.operation === "buy" ? `<span class="op wtb">WTB</span>` : `<span class="op wts">WTS</span>`;
const lSys = l => D.systems[l.id_star_system]?.name || "";
function listingUrl(l){
  const s = String(l.slug || "");
  if (/-[A-Za-z0-9]{10}$/.test(s)) return `${UEX_SITE}/marketplace/item/info/${s}/`;
  if (/^[A-Za-z0-9]{10}$/.test(s)) return `${UEX_SITE}/marketplace/item/info/${slug(l.title || "listing")}-${s}/`;
  if (s) return `${UEX_SITE}/marketplace/item/info/${s}/`;
  return `${UEX_SITE}/marketplace/`;
}
const priceOf = l => `${k(l.price)} <small>${esc(l.currency || "UEC")}${l.unit ? " / " + esc(l.unit) : ""}</small>`;
function card(l){
  const ph = photosOf(l)[0];
  return `<button class="mk-card" data-lid="${esc(l.id)}">
    <div class="ph">${ph ? `<img src="${esc(ph)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="noph">¤</span>`}<div class="badges">${opTag(l)}${l.quality ? `<span class="q">Q${esc(l.quality)}</span>` : ""}${+l.price_old > +l.price ? `<span class="off">${Math.round((1 - l.price / l.price_old) * 100)}% off</span>` : ""}</div></div>
    <div class="pr">${priceOf(l)}</div>
    <div class="cat">${esc(D.mk.cats[l.id_category]?.name || l.type || "")}</div>
    <div class="ti">${esc(l.title)}</div>
    <div class="by">${esc(l.user_username || l.user_name || "")}${lSys(l) ? " · " + UIx.sys(lSys(l)) : ""}</div></button>`;
}
function marketRows(){
  let list = D.mk.list.slice();
  if (UI.mOp !== "all") list = list.filter(l => l.operation === UI.mOp);
  if (UI.mType !== "all") list = list.filter(l => l.type === UI.mType);
  if (UI.mSys !== "All") list = list.filter(l => lSys(l) === UI.mSys);
  if (UI.mCat !== "all") list = list.filter(l => String(l.id_category) === UI.mCat);
  const q = UI.mq.trim().toLowerCase();
  if (q) list = list.filter(l => [l.title, l.description, l.user_username, l.user_name, l.location, D.mk.cats[l.id_category]?.name].some(x => String(x || "").toLowerCase().includes(q)));
  const sorts = {new:(a, b) => (b.date_added || 0) - (a.date_added || 0), cheap:(a, b) => a.price - b.price, dear:(a, b) => b.price - a.price};
  return list.sort(sorts[UI.mSort] || sorts.new);
}
function viewMarket(){
  if (!App.desktop) return head("Marketplace") + UIx.empty("¤", "Needs the desktop app", "The marketplace is fetched through SCEtherLink.exe.");
  if (!D.mk.at && !D.mk.loading && !D.mk.err) loadMarket();
  let h = head("Marketplace", `<button class="btn ghost sm" data-act="mkRefresh">↻ Refresh</button>`);
  if (D.mk.err) return h + UIx.empty("⚠", "Couldn't load the marketplace", esc(D.mk.err), `<button class="btn" data-act="mkRefresh">Try again</button>`);
  if (!D.mk.at) return h + UIx.loading("Loading listings from UEX…");
  const rows = marketRows();
  const cats = [...new Set(D.mk.list.map(l => l.id_category))].map(id => D.mk.cats[id]).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const syss = [...new Set(D.mk.list.map(lSys).filter(Boolean))];
  h += `<div class="panel"><div class="mk-bar"><input class="inp" style="flex:1;min-width:220px" placeholder="Search listings  ( / )" value="${esc(UI.mq)}" data-mq data-fkey="uexmq">
    <div class="seg">${[["all","All"],["sell","WTS"],["buy","WTB"]].map(([v, l]) => `<button class="${UI.mOp === v ? "on" : ""}" data-mop="${v}">${l}</button>`).join("")}</div>
    <select class="inp" data-mtype>${[["all","Any type"],["item","Items"],["service","Services"],["contract","Contracts"]].map(([v, l]) => `<option value="${v}" ${UI.mType === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <select class="inp" data-mcat><option value="all">Any category</option>${cats.map(c => `<option value="${esc(c.id)}" ${UI.mCat === String(c.id) ? "selected" : ""}>${esc(c.section ? c.section + " · " : "")}${esc(c.name)}</option>`).join("")}</select>
    <select class="inp" data-msys><option value="All">Any system</option>${syss.map(s => `<option ${UI.mSys === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
    <select class="inp" data-msort>${[["new","Newest"],["cheap","Price: low to high"],["dear","Price: high to low"]].map(([v, l]) => `<option value="${v}" ${UI.mSort === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <div class="muted" style="font-size:12px;margin-top:8px">${rows.length} of ${D.mk.list.length} active listings · updated ${timeAgo(D.mk.at)}. UEX's API returns its newest listings; open one to see every listing for the same item.</div></div>`;
  if (!rows.length) return h + UIx.empty("∅", "No listings match", "Try a different search or filter.");
  return h + `<div class="mk-grid">${rows.map(card).join("")}</div>`;
}
function viewListing(){
  const l = [...D.mk.list, ...(D.mk.more || [])].find(x => String(x.id) === String(UI.lid));
  if (!l) return head("Listing") + UIx.empty("∅", "Listing not found", "It may have expired or sold out.", `<button class="btn" data-nav-go="market">Back to the marketplace</button>`);
  const ph = photosOf(l), url = listingUrl(l), sys = lSys(l);
  const kv = [["Quality", l.quality], ["Durability", l.durability ? l.durability + "%" : ""], ["Source", l.source], ["Availability", l.availability ? String(l.availability).replace(/_/g, " ") : ""], ["Location", l.location], ["Star system", sys ? UIx.sys(sys) : ""], ["In stock", +l.in_stock ? fmtNum(l.in_stock) : ""], ["Language", l.language], ["Listed", l.date_added ? ago(l.date_added) : ""], ["Expires", l.date_expiration ? new Date(l.date_expiration * 1000).toLocaleDateString() : ""]].filter(x => x[1]);
  let h = head("Listing", `<button class="btn ghost sm" data-nav-go="market">← All listings</button>`);
  h += `<div class="lst"><div class="lst-ph">${ph.length ? `<img id="lstMain" src="${esc(ph[0])}" alt="" referrerpolicy="no-referrer">${ph.length > 1 ? `<div class="thumbs">${ph.map((u, i) => `<button data-ph="${esc(u)}" class="${i ? "" : "on"}"><img src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer"></button>`).join("")}</div>` : ""}` : `<div class="noph big">¤</div>`}</div>
    <div class="lst-info"><div class="tags">${opTag(l)}<span class="tag">${esc(l.type || "item")}</span>${D.mk.cats[l.id_category] ? `<span class="tag">${esc(D.mk.cats[l.id_category].name)}</span>` : ""}</div>
      <h2>${esc(l.title)}</h2>
      <div class="lst-price"><div class="lbl">Price</div><div class="p">${fmtNum(l.price)} <small>${esc(l.currency || "UEC")}${l.unit ? " per " + esc(l.unit) : ""}</small></div>
        ${+l.price_old > +l.price ? `<div class="muted">was ${fmtNum(l.price_old)} · ${Math.round((1 - l.price / l.price_old) * 100)}% off</div>` : ""}
        <button class="btn deal" data-open="${esc(url)}">Open on UEX to start a deal ↗</button>
        <div class="muted" style="font-size:11.5px;margin-top:6px">Deals, messages and payment happen on UEX. Ether Link only shows the listing.</div></div>
      <div class="seller">${l.user_avatar && /^https:/.test(l.user_avatar) ? `<img src="${esc(l.user_avatar)}" alt="" referrerpolicy="no-referrer">` : `<span class="av">${esc((l.user_username || "?")[0])}</span>`}<div><b>${esc(l.user_username || l.user_name || "Unknown")}</b><div class="muted" style="font-size:12px">${l.votes ? `${fmtNum(l.votes)} votes` : "seller"}</div></div></div>
      <div class="kv">${kv.map(([a, b]) => `<b>${esc(a)}</b><span>${a === "Star system" ? b : esc(b)}</span>`).join("")}</div>
      ${l.video_url && /^https:\/\//.test(l.video_url) ? `<p><a href="${esc(l.video_url)}">Watch the video ↗</a></p>` : ""}
    </div></div>`;
  if (l.description) h += `<div class="panel mt"><div class="panel-title">Description</div><div class="lst-desc">${esc(String(l.description).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))}</div></div>`;
  if (l.id_item){
    h += `<div class="panel mt"><div class="panel-title">${l.operation === "buy" ? "Other buyers" : "Other sellers"} for this item</div>`;
    if (D.mk.moreFor !== l.id) h += `<button class="btn ghost" data-act="more">Show every ${l.operation === "buy" ? "WTB" : "WTS"} listing for this item</button>`;
    else if (D.mk.moreLoading) h += UIx.loading("Loading…");
    else { const others = (D.mk.more || []).filter(x => x.id !== l.id).sort((a, b) => l.operation === "buy" ? b.price - a.price : a.price - b.price);
      h += others.length ? `<div class="mk-grid">${others.map(card).join("")}</div>` : `<p class="muted">No other active listings for this item.</p>`; }
    h += `</div>`;
  }
  return h;
}

/* ---------------- Setup ---------------- */
function viewSetup(){
  return head("Settings") + `<div class="grid2"><div class="panel"><div class="panel-title">Updates</div>
    <div class="field"><label>Refresh Market watch every ${UIx.help("UEX recalculates prices hourly. Refreshing more often catches new community reports sooner.")}</label><select class="inp" data-refresh>${[2,5,10,15,30].map(m => `<option value="${m}" ${cfg.refreshMin === m ? "selected" : ""}>${m} minutes</option>`).join("")}</select></div>
    <div style="display:flex;gap:8px;align-items:center;margin-top:12px"><button class="btn ghost" data-act="clearHist">Clear saved price history</button>${UIx.help("Deletes the hourly price snapshots Ether Link uses for the change figures.")}</div></div></div>`;
}
function viewAbout(){
  return head("Data Source") + `<div class="grid2">    <div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Commodity prices, terminals and marketplace listings come from the <a href="${UEX_SITE}/api/documentation/">UEX Corp API</a>, (player reports). They can be wrong or old: check in game before a big trade.</p>
    <p class="hint">The marketplace is read-only here. To make a deal, open the listing on UEX and start it there.</p>
    <p class="hint">Changes: UEX doesn't publish them, so Ether Link keeps an hourly price snapshot on your PC (7 days) and compares with that. Until it has a day, it compares with UEX's 15-day average.</p></div></div>`;
}

/* ---------------- animations after render ---------------- */
function captureRects(){
  const m = new Map();
  document.querySelectorAll("[data-code]").forEach(el => m.set(el.dataset.code, el.getBoundingClientRect()));
  D.rects = m;
}
function after(){
  clearInterval(tickT);
  if (UI.view === "watch"){
    const ring = document.querySelector(".cd .fg"), lbl = document.getElementById("uexCd");
    const upd = () => { const left = Math.max(0, D.nextAt - Date.now()); if (lbl) lbl.textContent = mmss(left); if (ring) ring.style.strokeDashoffset = String(100 - left / (cfg.refreshMin * 600)); };
    upd(); tickT = setInterval(upd, 1000);
    // reorder slide (FLIP) and price flashes after a refresh
    if (D.rects){ document.querySelectorAll("[data-code]").forEach(el => { const o = D.rects.get(el.dataset.code); if (!o) return; const n = el.getBoundingClientRect(); const dy = o.top - n.top, dx = o.left - n.left; if (Math.abs(dy) > 1 || Math.abs(dx) > 1) el.animate([{transform:`translate(${dx}px,${dy}px)`}, {transform:"none"}], {duration:700, easing:"cubic-bezier(.2,.8,.2,1)"}); }); D.rects = null; }
    document.querySelectorAll("[data-code]").forEach(el => {
      const code = el.dataset.code, numEl = el.querySelector("[data-num]"); if (!numEl) return;
      const now = +numEl.dataset.num, was = D.shown[code];
      if (was != null && Math.abs(now - was) > 1e-6){
        el.classList.add(now > was ? "flash-up" : "flash-dn");
        const t0 = performance.now();
        const step = t => { const f = Math.min(1, (t - t0) / 900), e = 1 - Math.pow(1 - f, 3); numEl.textContent = k(was + (now - was) * e); if (f < 1) requestAnimationFrame(step); };
        requestAnimationFrame(step);
      }
      D.shown[code] = now;
    });
    D.anim = false;
  }
}

/* ---------------- events ---------------- */
function openCom(id, side){ UI.cid = +id; UI.pick = ""; UI.sys = "All"; cfg.cid = UI.cid; persist(); App.nav(side || "sell"); }
function onClick(e){
  const t = e.target;
  const st = t.closest("[data-star]"); if (st){ e.stopPropagation(); const c = st.dataset.star; cfg.watch = cfg.watch.includes(c) ? cfg.watch.filter(x => x !== c) : [...cfg.watch, c]; persist(); return App.render(); }
  const tb = t.closest("[data-tab]"); if (tb){ UI.tab = tb.dataset.tab; D.anim = true; return App.render(); }
  const ly = t.closest("[data-layout]"); if (ly){ UI.layout = cfg.layout = ly.dataset.layout; persist(); D.anim = true; return App.render(); }
  const go = t.closest("[data-go]"); if (go) return openCom(go.dataset.go, D.agg[go.dataset.go]?.side === "buy" ? "buy" : "sell");
  const cid = t.closest("[data-cid]"); if (cid){ UI.cid = +cid.dataset.cid; UI.pick = ""; UI.sys = "All"; cfg.cid = UI.cid; persist(); return App.render(); }
  const sy = t.closest("[data-sys]"); if (sy){ UI.sys = sy.dataset.sys; return App.render(); }
  const mo = t.closest("[data-mop]"); if (mo){ UI.mOp = mo.dataset.mop; return App.render(); }
  const li = t.closest("[data-lid]"); if (li){ UI.lid = li.dataset.lid; D.mk.more = null; D.mk.moreFor = null; return App.nav("listing"); }
  const ph = t.closest("[data-ph]"); if (ph){ const m = document.getElementById("lstMain"); if (m) m.src = ph.dataset.ph; document.querySelectorAll(".thumbs button").forEach(b => b.classList.toggle("on", b === ph)); return; }
  const op = t.closest("[data-open]"); if (op) return App.openExternal(op.dataset.open);
  const a = t.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "refresh"){
    /* each click is an uncached request to UEX: one at a time, then a short cooldown (stress test 12-20) */
    if (MAN.busy) return;
    const wait = MAN.at + MAN_GAP - Date.now();
    if (wait > 0) return App.toast(`Prices were refreshed a moment ago. Try again in ${Math.ceil(wait / 1000)} s.`);
    MAN.busy = true; MAN.at = Date.now(); a.disabled = true; App.toast("Refreshing prices…");
    uex("/commodities_prices_all", {}, true).then(() => refresh()).catch(err => App.toast(err.message, true)).finally(() => { MAN.busy = false; document.querySelectorAll("[data-act=refresh]").forEach(b => b.disabled = false); });
  }
  if (act === "retry"){ D.baseErr = ""; loadBase(); }
  if (act === "clearCom"){ UI.cid = null; cfg.cid = null; persist(); App.render(); }
  if (act === "mkRefresh"){
    const wait = D.mk.err ? 0 : D.mk.at + MAN_GAP - Date.now();      // "Try again" after an error is never held back
    if (wait > 0 && !D.mk.loading) return App.toast(`Listings were loaded a moment ago. Try again in ${Math.ceil(wait / 1000)} s.`);
    loadMarket(true);
  }
  if (act === "more"){ const l = [...D.mk.list, ...(D.mk.more || [])].find(x => String(x.id) === String(UI.lid)); if (l) loadMore(l); }
  if (act === "clearHist") App.toast("History is cleared by deleting uex-history.json in the app's cache folder (Systems → Settings & Files).");
}
const reRender = debounce(() => App.render(), 140);
function onInput(e){
  const t = e.target;
  if (t.dataset.q !== undefined){ UI.q = t.value; D.anim = false; reRender(); }
  if (t.dataset.pick !== undefined){ UI.pick = t.value; reRender(); }
  if (t.dataset.scu !== undefined){ UI.scu = t.value; cfg.scu = t.value; persist(); reRender(); }
  if (t.dataset.mq !== undefined){ UI.mq = t.value; reRender(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.live !== undefined){ UI.onlyLive = t.checked; App.render(); }
  if (t.dataset.mtype !== undefined){ UI.mType = t.value; App.render(); }
  if (t.dataset.mcat !== undefined){ UI.mCat = t.value; App.render(); }
  if (t.dataset.msys !== undefined){ UI.mSys = t.value; App.render(); }
  if (t.dataset.msort !== undefined){ UI.mSort = t.value; App.render(); }
  if (t.dataset.refresh !== undefined){ cfg.refreshMin = +t.value; persist(); if (D.base) refresh(); }
}
function onKey(e){
  if (e.key === "Enter" && e.target.dataset.pick !== undefined){ const first = document.querySelector("[data-cid]"); if (first) first.click(); }
}

App.register({
  id: "uex", name: "UEX Lite", tagline: "Market data", icon: "¤", theme: "uex", rgb: "34,211,197",
  desc: "Live commodity prices (Market Watch), where to sell or buy, and the player marketplace, from UEX Corp.",
  ui: UI, init, after,
  nav: () => [["Markets"], ["watch","∿","Market watch"], ["sell","▲","Where to sell"], ["buy","▼","Where to buy"], ["Players"], ["market","⇄","Marketplace", D.mk.list.length || ""], ["App"], ["setup","⚙","Settings"], ["About"], ["about","ⓘ","Data Source"]],
  render: () => ({watch:viewWatch, sell:() => viewTrade("sell"), buy:() => viewTrade("buy"), market:viewMarket, listing:viewListing, setup:viewSetup, about:viewAbout}[UI.view] || viewWatch)(),
  onClick, onInput, onChange, onKey,
  prefetch: () => App.desktop ? loadBase() : null,
  enter: () => { D.anim = true; if (App.desktop && !D.base) loadBase(); },
  leave: () => clearInterval(tickT),
  focusSearch: () => document.querySelector("[data-q],[data-pick],[data-mq]")?.focus(),
  badge: () => "",
  searchFor: (name, side = "buy") => { App.switchTo("uex"); UI.view = side; if (D.base) pickByName(name); else { D.want = name; UI.pick = name; } App.render(); App.syncHistory(); },
  sideFoot: () => "DATA · UEX CORP",
});
})();

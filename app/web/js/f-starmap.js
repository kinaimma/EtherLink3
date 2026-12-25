"use strict";
/* Star Map: Stanton, Pyro and Nyx in 3D from the game's own object containers and StarMapObject records
   (SCUnpacked/m3d-proto/starmap_build.py -> m3d item/starmap.json.gz). Orbit, tilt and zoom; click a planet,
   moon, station or outpost for its card, plan a route, and jump to Item Finder's Nearby loot for that place
   (here or in its own window). Live position comes later with telemetry. */
(() => {
const UI = {view: "stanton", q: "", sel: null, from: null, to: null, list: "all", lq: ""};
const M = {data: null, err: "", loading: false, eng: null, host: null, sysShown: "", loot: null, mod: null, qd: null, qdLoading: false};
const SYS = [["stanton", "Stanton"], ["pyro", "Pyro"], ["nyx", "Nyx"]];
const SYS_NAME = Object.fromEntries(SYS);
let cfg;
const persist = () => App.saveSettings();
const here = () => App.cur?.id === "starmap";
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const isSys = v => !!SYS_NAME[v];

function init(){
  cfg = App.sec("starmap"); cfg.fav ||= []; cfg.visited ||= [];
  if (isSys(cfg.sys)) UI.view = cfg.sys;
}
function load(){
  if (M.data || M.loading || M.err) return;
  M.loading = true;
  fetch(m3url("item/starmap.json.gz")).then(r => { if (!r.ok) throw new Error("nogame"); return r.json(); })
    .then(d => { M.data = d; applySites(); }).catch(e => { M.err = e.message; }).finally(() => { M.loading = false; if (here()) App.render(); });
  if (App.desktop) (function lootList(){ App.api("/api/loot/near?list=1").then(d => {
    if (d?.building){ setTimeout(lootList, 15000); return; }   // the loot index is being built from the game files
    const bodies = new Set((d.bodies || []).map(b => String(b.body || "").toLowerCase())), names = new Set((d.names || []).map(n => String(n.name || "").toLowerCase()));
    M.loot = {bodies, names, raw: d}; M.eng?.setLoot(M.loot); if (here()) App.render();
  }).catch(() => {}); })();
}
/* Nyx I (5.0): settlements are places; the smaller named sites (camps, security posts, outlaw caches…) come as a
   compact list and join the places, after them, when "Small sites" is on (indexes of the others never change) */
function applySites(){
  for (const [sys] of SYS){ const d = M.data?.[sys]; if (!d) continue;
    d.base ||= d.places;
    const add = cfg.sites && d.sites ? d.sites.map(x => { const b = d.bodies.find(y => y.id === x.body), la = x.lat * Math.PI / 180, lo = x.lon * Math.PI / 180, r = b?.r || 0;
      return {...x, type: "Site", pos: b ? [b.pos[0] + r * Math.cos(la) * Math.cos(lo), b.pos[1] + r * Math.cos(la) * Math.sin(lo), b.pos[2] + r * Math.sin(la)] : [0, 0, 0], desc: ""}; }) : [];
    d.places = add.length ? d.base.concat(add) : d.base; }
}
const hasSites = () => !!S()?.sites?.length;
const sysKey = () => isSys(UI.view) ? UI.view : (cfg.sys && isSys(cfg.sys) ? cfg.sys : "stanton");
const S = () => M.data?.[sysKey()];
function objOf(sel, sys = sysKey()){
  const d = M.data?.[sys]; if (!d || !sel) return null;
  if (sel.kind === "star") return {name: d.star.name, type: "Star", kind: "star"};
  if (sel.kind === "body"){ const b = d.bodies.find(x => x.id === sel.id); return b && {...b, kind: "body"}; }
  const p = d.places[sel.idx]; return p && {...p, kind: "place"};
}
const bodyName = (id, sys = sysKey()) => M.data?.[sys]?.bodies.find(b => b.id === id)?.name || "";
const TYPE_LABEL = {Planet: "Planet", Moon: "Moon", Star: "Star", LandingZone: "City", Manmade: "Station", Manmade_VisibleOnInteraction: "Rest stop", Outpost: "Outpost",
  Outpost_InvalidQT: "Outpost", Asteroid_ValidQT: "Asteroid base", NavPoint: "Nav point", Anomaly: "Anomaly", PointOfInterest: "Point of interest", JumpPoint: "Jump point",
  Settlement: "Settlement", Site: "Site"};
const SITE_KIND = {habitation: "Habitation", outlaw_supplycache: "Outlaw cache", supplycache: "Supply cache", securitypost: "Security post", surveyance: "Survey site",
  science: "Research site", research: "Research site", construction: "Construction site", extraction: "Extraction site", compound: "Compound", agriculture: "Farm",
  logistics: "Logistics site", moisture: "Moisture farm", campsite: "Camp", cave: "Cave", communications: "Comms site", medical: "Medical site", data_centre: "Data center", power: "Power site"};
const typeLabel = o => /gateway$/i.test(o.name || "") ? "Jump gate station" : o.type === "Site" ? SITE_KIND[o.kind] || "Site" : TYPE_LABEL[o.type] || o.type || "Place";
const favKey = (sys, o) => sys + "|" + o.name;
const fmtKm = km => km == null ? "—" : km >= 1e6 ? fmtNum(km / 1e6, km >= 1e7 ? 1 : 2) + " Gm" : km >= 1e3 ? fmtNum(km / 1e3, km >= 1e4 ? 0 : 1) + " Mm" : fmtNum(km, 0) + " km";
function hasLoot(o){
  if (!M.loot || !o) return false;
  if (o.kind === "body") return M.loot.bodies.has(o.name.toLowerCase());
  return M.loot.names.has((o.name || "").toLowerCase());
}
function lootPick(o, sys){
  const sname = SYS_NAME[sys] || sys;
  if (o.kind === "body") return {body: o.name, system: sname, place: ""};
  return {body: o.body ? bodyName(o.body, sys) : "", system: sname, place: o.name};
}
function openLoot(o, sys, win){
  const it = App.byId.items; if (!it?.nearAt) return App.toast("Update Item Finder to use this.", true);
  it.nearAt(lootPick(o, sys), !!win);
}

/* ---------- views ---------- */
function searchHits(){
  const q = UI.q.trim().toLowerCase(), d = S(); if (!q || !d) return [];
  const out = [];
  for (const b of d.bodies) if (b.name.toLowerCase().includes(q)) out.push({sel: {kind: "body", id: b.id}, name: b.name, t: b.type, sub: b.parent ? bodyName(b.parent) : ""});
  d.places.forEach((p, i) => { if (p.name.toLowerCase().includes(q)) out.push({sel: {kind: "place", idx: i}, name: p.name, t: typeLabel(p), sub: p.body ? bodyName(p.body) : ""}); });
  return out.slice(0, 14);
}
function card(){
  const sys = sysKey(), o = objOf(UI.sel); if (!o) return `<div class="sm-card sm-empty"><div class="muted">Click a planet, moon, station or outpost.<br>Double-click to fly to it again.</div></div>`;
  const parent = o.kind === "body" && o.parent ? bodyName(o.parent) : o.kind === "place" && o.body ? bodyName(o.body) : "";
  const fav = cfg.fav.includes(favKey(sys, o)), visited = cfg.visited.includes(favKey(sys, o));
  const loot = hasLoot(o);
  const dest = o.kind === "place" && /gateway$/i.test(o.name) ? (o.name.match(/^(\w+)/) || [])[1]?.toLowerCase() : null;
  const kids = o.kind === "body" ? (S().places.filter(p => p.body === o.id && p.type !== "Site").length) : 0;
  const nSites = o.kind === "body" ? (S().sites || []).filter(p => p.body === o.id).length : 0;
  const moons = o.kind === "body" ? S().bodies.filter(b => b.parent === o.id) : [];
  let h = `<div class="sm-card"><div class="sm-ctype">${esc(typeLabel(o))}${parent ? ` · ${esc(parent)}` : ""}</div>
    <button class="sm-x" data-smclose title="Close">✕</button>
    <h3>${esc(o.name)}<button class="sm-star ${fav ? "on" : ""}" data-smfav title="${fav ? "Remove from favorites" : "Add to favorites"}">${fav ? "★" : "☆"}</button></h3>
    <div class="tags">${o.r ? `<span class="tag">${fmtKm(o.r)} radius</span>` : ""}${o.lat != null ? `<span class="tag">${o.lat.toFixed(1)}°, ${o.lon.toFixed(1)}°</span>` : ""}${o.alt != null && o.lat == null ? `<span class="tag">${fmtKm(o.alt)} up</span>` : ""}${loot ? `<span class="tag fav">Loot</span>` : ""}${visited ? `<span class="tag">Visited</span>` : ""}</div>
    ${o.desc ? `<p class="sm-desc">${esc(o.desc.replace(/\\n/g, "\n"))}</p>` : ""}
    ${moons.length ? `<div class="sm-sub">Moons: ${moons.map(m => `<a data-smgo="b:${esc(m.id)}">${esc(m.name)}</a>`).join(", ")}</div>` : ""}
    ${kids ? `<div class="sm-sub">${kids} named place${kids > 1 ? "s" : ""}${nSites ? ` and ${nSites} small sites` : ""} — zoom in to see them on the surface.</div>` : ""}
    <div class="sm-acts">
      ${loot ? `<button class="btn sm" data-smloot>Loot here</button><button class="btn ghost sm" data-smloot="win" title="Open Item Finder's Nearby loot for this place in its own window">⧉ In a window</button>` : o.kind !== "star" && M.loot ? `<span class="muted sm-noloot">No loot spots recorded${o.kind === "place" && parent ? `; try ${esc(parent)}` : ""}.</span>` : ""}
      ${dest && isSys(dest) ? `<button class="btn sm" data-smsys="${dest}">Go to ${SYS_NAME[dest]} ›</button>` : ""}
    </div>
    <div class="sm-acts"><button class="btn ghost sm" data-smroute="from">Route from here</button><button class="btn ghost sm" data-smroute="to">Route to here</button>
      <button class="btn ghost sm" data-smvisit>${visited ? "Unmark visited" : "Mark visited"}</button></div></div>`;
  return h;
}
/* quantum drives from the Star Citizen Wiki API (same list as Shipyard; speeds from the game files, see drive()): speed + the wiki's 10 Gm trip time, whose excess
   over 10 Gm / speed is the spool-up/acceleration/braking overhead; a trip of d km ~ overhead + d / speed */
function loadDrives(){
  if (M.qd || M.qdLoading || !App.wiki) return;
  M.qdLoading = true;
  (async () => {
    const out = []; let page = 1, last = 1;
    do { const r = await App.wiki("/api/items", {"filter[type]": "QuantumDrive", "page[size]": 100, "page[number]": page});
      for (const it of r.data || []){ const q = it.quantum_drive || {}, sj = q.standard_jump || {};
        const v = +sj.drive_speed, t10 = +(q.travel_time_10gm?.seconds);
        if (it.uuid && v > 0 && !/PLACEHOLDER|test/i.test(it.name || "")) out.push({id: it.uuid, cls: it.class_name, name: it.name, size: +it.size || 0, wv: v, t10: t10 > 0 ? t10 : null, wspool: +sj.spool_up_time || 0}); }
      last = r.meta?.last_page || 1; page++; } while (page <= last && page <= 10);
    out.sort((a, b) => a.size - b.size || b.wv - a.wv || a.name.localeCompare(b.name));
    M.qd = out;
  })().catch(() => { M.qd = []; }).finally(() => { M.qdLoading = false; if (here()) App.render(); });
}
/* the drive's speed and spool-up from the player's own game files (ItemDB, 12-25), the Wiki's otherwise; the Wiki's
   10 Gm trip time still gives the acceleration overhead (worked out against the Wiki's own speed) */
function drive(d){
  const g = typeof ItemDB !== "undefined" ? ItemDB.part(d.cls)?.x?.qd?.params : null;
  return {v: +g?.driveSpeed || d.wv, spool: +g?.spoolUpTime || d.wspool, game: !!g?.driveSpeed};
}
function qtSeconds(km, d){
  const q = drive(d), over = d.t10 ? Math.max(0, d.t10 - 1e10 / d.wv) : q.spool;
  return over + km * 1000 / q.v;
}
const mmss = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(x).padStart(2, "0")}`; };
function routeBox(){
  if (!UI.from && !UI.to) return "";
  const sys = sysKey(), a = UI.from && objOf(UI.from), b = UI.to && objOf(UI.to);
  const km = a && b && M.eng ? M.eng.distance(UI.from, UI.to) : null;
  return `<div class="sm-card sm-route"><div class="sm-ctype">Route</div>
    <div class="sm-rrow"><span>From</span><b>${a ? esc(a.name) : `<i class="muted">pick a place</i>`}</b></div>
    <div class="sm-rrow"><span>To</span><b>${b ? esc(b.name) : `<i class="muted">pick a place</i>`}</b></div>
    ${km != null ? `<div class="sm-rdist">${fmtKm(km)}<span class="muted"> straight line</span></div>${qtBlock(km)}` : ""}
    <button class="btn ghost sm" data-smroute="clear">Clear route</button></div>`;
}
function qtBlock(km){
  loadDrives();
  if (!M.qd) return `<div class="muted sm-qt">Loading quantum drives…</div>`;
  if (!M.qd.length) return "";
  const d = M.qd.find(x => x.id === cfg.qd) || M.qd.find(x => /^Atlas$/i.test(x.name)) || M.qd[0];
  const sizes = [...new Set(M.qd.map(x => x.size))];
  return `<label class="sm-qt"><span class="muted">Quantum drive</span><select class="inp" data-smqd>${sizes.map(sz => `<optgroup label="Size ${sz}">${M.qd.filter(x => x.size === sz).map(x => `<option value="${esc(x.id)}" ${x === d ? "selected" : ""}>${esc(x.name)} · ${fmtNum(drive(x).v / 1e6, 0)} Mm/s</option>`).join("")}</optgroup>`).join("")}</select></label>
    <div class="sm-qtt">≈ ${mmss(qtSeconds(km, d))}<span class="muted"> in quantum, one jump</span></div>
    <div class="muted sm-qtn">Estimated from the drive's speed${drive(d).game ? " (your game files)" : ""} and its 10 Gm trip time (Star Citizen Wiki). Straight line in one jump, ignoring bodies in the way and fuel; spool-up (${fmtNum(drive(d).spool, 0)} s) comes first.</div>`;
}
function viewSystem(){
  load(); if (App.desktop) pollPlayer();
  const sys = sysKey();
  let h = `<div class="sm-page sys-${sys}">`;
  if (M.err) return h + UIx.empty("✶", "No star map data", (M.err === "nogame" ? (GameCache.st?.game ? "The star map is built with the game cache." : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.') : esc(M.err))) + "</div>";
  if (!M.data) return h + UIx.loading("Loading the star map…") + "</div>";
  const hits = searchHits(), P = M.player, card_ = UI.sel || UI.from || UI.to;
  h += `<div class="sm-stage" id="smStage">
      <div class="sm-holo"></div>
      <div class="sm-top">
        <div class="sm-tabs">${SYS.map(([k, n]) => `<button class="${k === sys ? "on" : ""}" data-smsys="${k}">${n}${P && P.sys === k ? ` <i class="sm-youdot" title="You are here"></i>` : ""}</button>`).join("")}</div>
        <div class="sm-search"><svg class="sm-sicon" viewBox="0 0 16 16" width="15" height="15"><circle cx="6.8" cy="6.8" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.4 10.4 14.5 14.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input class="inp" placeholder="Search ${SYS_NAME[sys]}  ( / )" value="${esc(UI.q)}" data-smq data-fkey="smq" autocomplete="off">
          ${hits.length ? `<div class="sm-hits">${hits.map(x => `<button data-smgo="${x.sel.kind === "body" ? "b:" + esc(x.sel.id) : "p:" + x.sel.idx}"><b>${esc(x.name)}</b><span>${esc(x.t)}${x.sub ? " · " + esc(x.sub) : ""}</span></button>`).join("")}</div>`
            : UI.q.trim() ? `<div class="sm-hits"><div class="sm-nohit">Nothing in ${SYS_NAME[sys]} matches “${esc(UI.q)}”.</div></div>` : ""}</div>
        <div class="sm-ctl">${youChip()}<button class="btn sm ghost" data-smcam="home" title="Whole system">⌂</button><button class="btn sm ghost" data-smcam="top" title="Top-down">Top</button><button class="btn sm ghost" data-smcam="tilt" title="Tilted">Tilt</button></div>
      </div>
      ${card_ ? `<aside class="sm-side">${UI.mate ? mateBox() : UI.sel ? card() : ""}${routeBox()}</aside>` : ""}
      <div class="sm-help">Drag to turn · scroll to zoom · right-drag to move · click to select</div>
      <div class="sm-legend"><span><i class="lg-orb"></i>Station</span><span><i class="lg-surf"></i>Surface</span><span><i class="lg-gate"></i>Jump gate</span>${M.loot ? `<span><i class="lg-loot"></i>Has loot</span>` : ""}${App.desktop ? `<span><i class="lg-you"></i>You</span>` : ""}${hasSites() ? `<button class="btn sm ${cfg.sites ? "" : "ghost"}" data-smsites title="Camps, security posts, outlaw caches and other small named sites">${cfg.sites ? "Small sites shown" : "Small sites"}</button>` : ""}${(M.fleet || []).length ? `<span><i class="lg-mate"></i>Fleet</span><button class="btn sm ${cfg.shipModels !== false ? "" : "ghost"}" data-smships title="Each fleet member's ship as a hologram beside their marker">${cfg.shipModels !== false ? "Ships shown" : "Show ships"}</button>` : ""}</div>
      <div class="sm-foot">Positions, sizes and names from the game files. Distances on the map are compressed to fit; route distances are real.</div>
    </div></div>`;
  return h;
}
/* ---------- where the player is (Game.log, telemetry when the game serves it) ---------- */
const CODE = {stanton1: "Hurston", stanton1a: "Arial", stanton1b: "Aberdeen", stanton1c: "Magda", stanton1d: "Ita", stanton2: "Crusader", stanton2a: "Cellin", stanton2b: "Daymar",
  stanton2c: "Yela", stanton3: "ArcCorp", stanton3a: "Lyria", stanton3b: "Wala", stanton4: "microTech", stanton4a: "Calliope", stanton4b: "Clio", stanton4c: "Euterpe",
  pyro1: "Pyro I", pyro2: "Monox", pyro3: "Bloom", pyro4: "Pyro IV", pyro5: "Pyro V", pyro6: "Terminus", pyro5a: "Ignis", pyro5b: "Vatra", pyro5c: "Adir", pyro5d: "Fairo", pyro5e: "Fuego", pyro5f: "Vuur"};
const norm = x => String(x || "").toLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
/* best match for a free-form game name in a system: exact body/place name, else the longest name it contains, else a game code */
function findSel(sys, raw){
  const d = M.data?.[sys]; if (!d || !raw) return null;
  const n = norm(raw); if (!n) return null;
  for (const b of d.bodies) if (norm(b.name) === n) return {kind: "body", id: b.id};
  const pi = d.places.findIndex(p => norm(p.name) === n); if (pi >= 0) return {kind: "place", idx: pi};
  let best = null, bl = 3;
  d.places.forEach((p, i) => { const k = norm(p.name); if (k.length > bl && n.includes(k)){ best = {kind: "place", idx: i}; bl = k.length; } });
  for (const b of d.bodies){ const k = norm(b.name); if (k.length > bl && new RegExp("\\b" + k.replace(/ /g, "\\s") + "\\b").test(n)){ best = {kind: "body", id: b.id}; bl = k.length; } }
  if (best) return best;
  /* Lagrange stations ("CRU-L1 rest stop", "HUR-L2 …"): that station if the map has it, else the planet it belongs to */
  const lg = n.match(/\b(arc|cru|hur|mic)\s?l\s?(\d)\b/);
  if (lg){ const pre = `${lg[1]} l${lg[2]}`, pi2 = d.places.findIndex(p => norm(p.name).startsWith(pre)); if (pi2 >= 0) return {kind: "place", idx: pi2};
    const pl = {arc: "arccorp", cru: "crusader", hur: "hurston", mic: "microtech"}[lg[1]], b = d.bodies.find(x => norm(x.name) === pl); if (b) return {kind: "body", id: b.id}; }
  const c = String(raw).toLowerCase().match(/(stanton\d[a-d]?|pyro\d[a-f]?)/); if (c && CODE[c[1]]){ const b = d.bodies.find(x => x.name.toLowerCase() === CODE[c[1]].toLowerCase()); if (b) return {kind: "body", id: b.id}; }
  return null;
}
let plTimer = null, plGen = 0;
function pollPlayer(){
  if (plTimer) return;
  App.api("/api/gamelog", {json: {enabled: true, user: "starmap"}}).catch(() => {});
  /* the next tick is scheduled when this one is done, so slow replies can't stack up (stress test 12-20) */
  const gen = ++plGen;
  const loop = async () => { try { await tick(); } catch(e){ console.error(e); } if (gen === plGen) plTimer = setTimeout(loop, 1000); };
  const tick = async () => {
    if (!here() || !M.data) return;
    let gl = null, te = null;
    try { gl = await App.api("/api/gamelog"); } catch(e){}
    try { te = await App.api("/api/telemetry/state"); } catch(e){}
    const p = locate(gl, te);
    M.fleet = fleetMarks(); M.eng?.setFleet(M.fleet); mateRefresh();
    const k = JSON.stringify([p, M.fleet.length]);
    if (k === M.pk) return; M.pk = k; M.player = p; M.eng?.setPlayer(p);
    if (p && cfg.follow && p.sys !== sysKey()){ goSys(p.sys); return; }
    if (p && cfg.follow && M.eng){ M.eng.flyToPlayer(); }
    if (!document.activeElement?.matches?.("input,select")) App.render();
  };
  plTimer = -1; loop();
}
function stopPlayer(){ clearTimeout(plTimer); plTimer = null; plGen++; }
function locate(gl, te){
  const s = gl?.state || gl || {}, now = gl?.now || Date.now();
  const fr = te && (te.status === "live" || te.status === "stale") ? te.frame : null;
  const hier = fr?.actor?.state?.location?.hierarchy || [];
  let sys = norm(s.system).split(" ")[0], sel = null, src = "Game.log", label = "";
  if (hier.length){                                   // telemetry 5.0: deepest named place we know wins
    const top = norm(hier[0]?.display_name || hier[0]?.id).split(" ")[0]; if (isSys(top)) sys = top;
    for (let i = hier.length - 1; i >= 0 && !sel; i--){ const nm = hier[i]?.display_name || hier[i]?.id; sel = isSys(sys) ? findSel(sys, nm) : null; if (sel) label = nm; }
    if (sel) src = "Telemetry";
  }
  if (!isSys(sys)) return null;
  if (!sel && s.body){ sel = findSel(sys, s.body); label = s.body; }
  if (!sel && s.location){ sel = findSel(sys, s.location); label = label || s.body || ""; }
  const inQT = s.qtTarget && (s.qtSelectedAt || 0) > (s.qtArrivedAt || 0) && now - s.qtSelectedAt < 600000;
  const qt = inQT ? findSel(sys, s.qtTarget) : null;
  if (!sel) return {sys, sel: null, label: "", where: s.area === "deepspace" ? "Deep space" : "In " + SYS_NAME[sys], src, qt};
  const o = objOf(sel, sys);
  return {sys, sel, label: o?.name || label, where: [o?.name, o?.kind === "place" && o.body ? bodyName(o.body, sys) : ""].filter(Boolean).join(" · "), src, qt,
    qtName: qt ? objOf(qt, sys)?.name : ""};
}
/* Fleet module members, resolved to map places the same way as you */
function fleetMarks(){
  const L = App.byId.fleet?.positions?.() || [], T = M.trips ||= {};
  return L.map(m => { const l = m.loc || {}, sys = norm(l.system).split(" ")[0]; if (!isSys(sys)) return null;
    let sel = null; for (const n of [...(l.hier || [])].reverse()){ sel = findSel(sys, n); if (sel) break; }
    sel = sel || findSel(sys, l.body) || findSel(sys, l.place);
    /* in quantum: from the place they left (kept from before the jump) to the target, as far along as the distance left */
    let travel = null; const to = m.qt?.to ? findSel(sys, m.qt.to) : null;
    if (to && /TRAVEL/.test(m.qt.state)){ const t = T[m.id] ||= {from: T[m.id + "@"] || sel, start: 0};
      if (m.qt.left != null) t.start = Math.max(t.start, m.qt.left);
      const from = t.from || sel; if (from) travel = {from, to, k: m.qt.left != null && t.start > 0 ? Math.max(0, Math.min(1, 1 - m.qt.left / t.start)) : null};
      if (from) sel = from; }
    else { delete T[m.id]; if (sel) T[m.id + "@"] = sel; }
    return sel ? {sys, sel, id: m.id, name: m.name, state: m.state, travel, shipName: m.onFoot ? "On foot" : m.shipName || "", ship: /^[A-Za-z0-9_\-]+$/.test(m.ship || "") ? m.ship : ""} : null; }).filter(Boolean);
}
/* a fleet member's live status (the Fleet page's panel), opened by clicking them on the map */
function mateBox(){
  if (!UI.mate) return "";
  const h = App.byId.fleet?.memberCard?.(UI.mate) || "";
  return h ? `<div class="sm-card sm-mate bgd" data-smmate>${h}</div>` : "";
}
function mateRefresh(){
  const box = document.querySelector("[data-smmate]"); if (!box || !UI.mate) return;
  const h = App.byId.fleet?.memberCard?.(UI.mate) || ""; if (!h){ UI.mate = null; return App.render(); }
  if (box._h !== h){ const sc = box.scrollTop; box._h = h; box.innerHTML = h; box.scrollTop = sc; }
}
function youChip(){
  if (!App.desktop) return "";
  const P = M.player;
  const txt = !P ? "Waiting for the game" : P.sel ? (P.qtName ? `${esc(P.label)} → ${esc(P.qtName)}` : esc(P.where)) : esc(P.where);
  return `<button class="sm-you ${P?.sel ? "on" : ""}" data-smyou title="${P ? "From " + esc(P.src) + ". Click to show where you are." : "Start the game: your position comes from Game.log (and telemetry when the game serves it)."}"><i></i>${txt}</button>
    <button class="btn sm ${cfg.follow ? "" : "ghost"}" data-smfollow title="Keep the map on you as you move">${cfg.follow ? "Following" : "Follow me"}</button>`;
}
function placeRows(){
  const rows = [];
  for (const [sys, sn] of SYS){ const d = M.data?.[sys]; if (!d) continue;
    for (const b of d.bodies) rows.push({sys, sn, sel: {kind: "body", id: b.id}, o: {...b, kind: "body"}});
    d.places.forEach((p, i) => rows.push({sys, sn, sel: {kind: "place", idx: i}, o: {...p, kind: "place"}})); }
  return rows;
}
function viewList(){
  load();
  const favs = UI.view === "favs";
  let h = UIx.head("Star Map", favs ? "Favorites & visited" : "All places");
  if (M.err) return h + UIx.empty("✶", "No star map data", (M.err === "nogame" ? (GameCache.st?.game ? "The star map is built with the game cache." : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.') : esc(M.err)));
  if (!M.data) return h + UIx.loading("Loading the star map…");
  const q = UI.lq.trim().toLowerCase();
  let rows = placeRows();
  if (favs) rows = rows.filter(r => cfg.fav.includes(favKey(r.sys, r.o)) || cfg.visited.includes(favKey(r.sys, r.o)));
  if (q) rows = rows.filter(r => r.o.name.toLowerCase().includes(q) || (r.o.body && bodyName(r.o.body, r.sys).toLowerCase().includes(q)));
  if (UI.list === "loot") rows = rows.filter(r => hasLoot(r.o));
  h += `<div class="panel sm-lctl"><input class="inp" placeholder="Filter places  ( / )" value="${esc(UI.lq)}" data-smlq data-fkey="smlq">
    <div class="seg"><button class="${UI.list === "all" ? "on" : ""}" data-smlist="all">All</button><button class="${UI.list === "loot" ? "on" : ""}" data-smlist="loot" ${M.loot ? "" : "disabled"}>Has loot</button></div>
    <span class="muted">${rows.length} places</span></div>`;
  if (!rows.length) return h + UIx.empty(favs ? "★" : "✶", favs ? "Nothing saved yet" : "No match", favs ? "Star a place on the map, or mark it visited, and it shows up here." : "Try another name.");
  h += `<div class="tbl-wrap"><table class="tbl sm-tbl"><thead><tr><th>Place</th><th>Type</th><th>Around</th><th>System</th><th></th></tr></thead><tbody>${rows.slice(0, 600).map(r => {
    const k = favKey(r.sys, r.o), go = `${r.sys}|${r.sel.kind === "body" ? "b:" + r.sel.id : "p:" + r.sel.idx}`;
    return `<tr class="sm-tr" data-smopen="${esc(go)}"><td><b>${esc(r.o.name)}</b>${cfg.fav.includes(k) ? ` <span class="sm-fv">★</span>` : ""}${cfg.visited.includes(k) ? ` <span class="tag">Visited</span>` : ""}${hasLoot(r.o) ? ` <span class="tag fav">Loot</span>` : ""}</td>
      <td class="muted">${esc(typeLabel(r.o))}</td><td>${esc(r.o.kind === "body" ? bodyName(r.o.parent, r.sys) : bodyName(r.o.body, r.sys))}</td><td>${esc(r.sn)}</td>
      <td class="num">${hasLoot(r.o) ? `<button class="btn ghost xs" data-smlootrow="${esc(go)}">Loot</button>` : ""}</td></tr>`; }).join("")}</tbody></table></div>`;
  return h;
}

/* ---------- 3D ---------- */
async function mount(){
  const slot = document.getElementById("smStage"); if (!slot || !M.data) return;
  if (!M.host){ M.host = document.createElement("div"); M.host.className = "sm-host"; }
  if (M.host.parentNode !== slot) slot.prepend(M.host);
  if (!M.eng){
    try { M.mod ||= await import("/js/m3d/starmap3d.js"); }
    catch(e){ M.err = "3D view failed to load: " + e.message; return here() && App.render(); }
    if (M.eng || !here() || !M.host.isConnected) return;     // left the page while it loaded: no engine on a detached host
    M.eng = M.mod.createStarmap(M.host, {onPick: s => pick(s), onMate: id => openMate(id), texUrl: code => m3url(`tex/planet.${code}.webp`), m3url, shipModels: cfg.shipModels !== false});
    if (M.loot) M.eng.setLoot(M.loot);
  }
  const sys = sysKey();
  if (M.sysShown !== sys){ M.sysShown = sys; M.eng.setSystem(sys, M.data[sys]); M.eng._pk = null; if (UI.sel) M.eng.select(UI.sel, true); }
  M.eng.setPlayer(M.player || null); M.eng._fk = null; M.eng.setFleet(M.fleet || []);
  M.eng.setRoute(UI.from, UI.to);
}
function openMate(id){
  UI.mate = id; const m = (M.fleet || []).find(x => x.id === id);
  if (m){ if (m.sys !== sysKey()) goSys(m.sys); UI.sel = m.sel; M.eng?.select(m.sel, true); }
  App.render();
}
function pick(s, fly = true){
  UI.sel = s; UI.q = ""; UI.mate = null;
  M.eng?.select(s, fly);
  App.render();
}
function drop(){ if (M.eng){ M.eng.dispose(); M.eng = null; M.sysShown = ""; } }
function goSys(k){ if (!isSys(k)) return; UI.view = k; cfg.sys = k; persist(); if (k !== M.sysShown){ UI.sel = null; UI.from = UI.to = null; } App.render(); }
function parseGo(v){ const [k, id] = [v.slice(0, 1), v.slice(2)]; return k === "b" ? {kind: "body", id} : {kind: "place", idx: +id}; }

/* ---------- events ---------- */
function onClick(e){
  const t = e.target;
  const sy = t.closest("[data-smsys]"); if (sy) return goSys(sy.dataset.smsys);
  const cm = t.closest("[data-smcam]"); if (cm){ const k = cm.dataset.smcam; if (k === "home") M.eng?.home(); else if (k === "top") M.eng?.top(); else M.eng?.tilt(); return; }
  const go = t.closest("[data-smgo]"); if (go) return pick(parseGo(go.dataset.smgo));
  const lr = t.closest("[data-smlootrow]"); if (lr){ e.stopPropagation(); const [sys, g] = lr.dataset.smlootrow.split("|"); return openLoot(objOf(parseGo(g), sys), sys, false); }
  const op = t.closest("[data-smopen]"); if (op){ const [sys, g] = op.dataset.smopen.split("|"); UI.view = sys; cfg.sys = sys; UI.sel = parseGo(g); UI.from = UI.to = null; persist(); App.render(); return; }
  if (t.closest("[data-smyou]")){ const P = M.player; if (!P) return; if (P.sys !== sysKey()){ goSys(P.sys); setTimeout(() => M.eng?.flyToPlayer(), 300); return; }
    if (P.sel){ UI.sel = P.sel; M.eng?.flyToPlayer(); return App.render(); } return; }
  if (t.closest("[data-smsites]")){ cfg.sites = !cfg.sites; persist(); applySites(); M.sysShown = ""; if (UI.sel?.kind === "place" && !S()?.places[UI.sel.idx]) UI.sel = null; return App.render(); }
  if (t.closest("[data-smships]")){ cfg.shipModels = cfg.shipModels === false; persist(); M.eng?.setShipModels(cfg.shipModels); return App.render(); }
  if (t.closest("[data-smmclose]")){ UI.mate = null; return App.render(); }
  const rd = t.closest("[data-smread]"); if (rd){ const id = rd.dataset.smread; App.switchTo("telemetry"); setTimeout(() => window.Deck?.pickWho?.(id), 50); return; }
  if (t.closest("[data-smfollow]")){ cfg.follow = !cfg.follow; persist(); if (cfg.follow && M.player){ if (M.player.sys !== sysKey()) goSys(M.player.sys); else M.eng?.flyToPlayer(); } return App.render(); }
  if (t.closest("[data-smclose]")){ UI.sel = null; M.eng?.select(null, false); return App.render(); }
  const sl = t.closest("[data-smlist]"); if (sl){ UI.list = sl.dataset.smlist; return App.render(); }
  const sys = sysKey(), o = objOf(UI.sel);
  if (t.closest("[data-smloot]")) return o && openLoot(o, sys, t.closest("[data-smloot]").dataset.smloot === "win");
  if (t.closest("[data-smfav]") && o){ const k = favKey(sys, o), i = cfg.fav.indexOf(k); if (i >= 0) cfg.fav.splice(i, 1); else cfg.fav.push(k); persist(); return App.render(); }
  if (t.closest("[data-smvisit]") && o){ const k = favKey(sys, o), i = cfg.visited.indexOf(k); if (i >= 0) cfg.visited.splice(i, 1); else cfg.visited.push(k); persist(); return App.render(); }
  const rt = t.closest("[data-smroute]"); if (rt){ const k = rt.dataset.smroute;
    if (k === "clear") UI.from = UI.to = null; else if (UI.sel) UI[k] = UI.sel;
    M.eng?.setRoute(UI.from, UI.to); return App.render(); }
}
const reRender = debounce(() => App.render(), 100);
function onChange(e){
  const t = e.target;
  if (t.dataset.smqd !== undefined){ cfg.qd = t.value; persist(); App.render(); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.smq !== undefined){ UI.q = t.value; reRender(); }
  if (t.dataset.smlq !== undefined){ UI.lq = t.value; reRender(); }
}
function onKey(e){
  if (e.key === "Enter" && e.target.dataset?.smq !== undefined){ const h = searchHits()[0]; if (h) pick(h.sel); }
}
document.addEventListener("keydown", e => { if (here()) onKey(e); });

function viewAbout(){
  return UIx.head("Star Map", "Data Source") + `<div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Systems, planets, moons, stations, gateways and outposts, with their positions, come from your game files and are built with the game cache. Loot at each place comes from the same files, the same as Item Finder.</p></div>`;
}
App.register({
  prefetch: () => { if (App.desktop) load(); },
  id: "starmap", name: "Star Map", tagline: "Stanton · Pyro · Nyx", icon: "✶", theme: "starmap", rgb: "79,195,217",
  desc: "The three systems in 3D from the game files: planets, moons, stations, gateways and outposts. Plan a route, save favorites, and open the loot at any place.",
  ui: UI, init,
  nav: () => [["Systems"], ...SYS.map(([k, n]) => [k, "✶", n]), ["Lists"], ["all", "☰", "All places"], ["favs", "★", "Favorites & visited", (cfg?.fav.length || 0) + (cfg?.visited.length || 0) || ""], ["About"], ["about", "ⓘ", "Data Source"]],
  onNav: key => { UI.view = key; if (isSys(key)){ if (key !== M.sysShown){ UI.sel = null; UI.from = UI.to = null; } cfg.sys = key; persist(); } },
  render: () => { if (!isSys(UI.view)) drop(); return isSys(UI.view) ? viewSystem() : UI.view === "about" ? viewAbout() : viewList(); },
  after: () => { if (isSys(UI.view)) setTimeout(mount, 0); },
  leave: () => { drop(); stopPlayer(); },
  wide: () => isSys(UI.view),
  onClick, onInput, onChange,
  focusSearch: () => document.querySelector("[data-smq],[data-smlq]")?.focus(),
  sideFoot: () => "DATA · GAME FILES",
});
})();

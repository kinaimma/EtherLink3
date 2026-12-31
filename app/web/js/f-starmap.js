"use strict";
/* Star Map: Stanton, Pyro and Nyx in 3D from the game's own object containers and StarMapObject records
   (SCUnpacked/m3d-proto/starmap_build.py -> m3d item/starmap.json.gz). Orbit, tilt and zoom; click a planet,
   moon, station or outpost for its card, plan a route, and jump to Item Finder's Nearby loot for that place
   (here or in its own window). Live position comes later with telemetry. */
(() => {
const UI = {view: "stanton", q: "", sel: null, from: null, to: null, list: "all", lq: ""};
const M = {data: null, err: "", loading: false, eng: null, host: null, sysShown: "", loot: null, mod: null, qd: null, qdLoading: false};
/* the selected station's model (station.go → viewer.js createStationViewer): one viewer, kept on its own element and moved
   into each new card, so a redraw doesn't rebuild it */
const ST = {host: null, v: null, base: "", big: false, busy: false, err: ""};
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
/* (12-31) what the place offers, as the game's own map lists it (its amenities, with the game's icons) */
function amenities(o){
  if (!o.am?.length) return "";
  const enc = v => encodeURIComponent(v).replace(/['()]/g, c => "%" + c.charCodeAt(0).toString(16));   // inside url('…') in a style attribute
  const ic = p => p && App.desktop ? ` style="--ic:url('/api/asset?t=${enc(App.token)}&p=${enc(p)}')"` : "";
  return `<div class="sm-am">${o.am.map(a => `<div class="sm-ami" title="${esc(a.n)}"><i class="${a.ic && App.desktop ? "" : "none"}"${ic(a.ic)}></i><span>${esc(a.n)}</span></div>`).join("")}</div>`;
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
    ${o.st && App.desktop ? `<div class="sm-model ${ST.big ? "big" : ""}" data-smmodel>${ST.err && ST.base === o.st ? `<div class="sm-merr">No model for this station</div>` : ""}<button class="sm-mbig" data-smmbig title="${ST.big ? "Smaller" : "Bigger"}">${ST.big ? "⤡" : "⤢"}</button></div>` : ""}
    <div class="tags">${o.r ? `<span class="tag">${fmtKm(o.r)} radius</span>` : ""}${o.lat != null ? `<span class="tag">${o.lat.toFixed(1)}°, ${o.lon.toFixed(1)}°</span>` : ""}${o.alt != null && o.lat == null ? `<span class="tag">${fmtKm(o.alt)} up</span>` : ""}${loot ? `<span class="tag fav">Loot</span>` : ""}${visited ? `<span class="tag">Visited</span>` : ""}</div>
    ${amenities(o)}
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
/* ---------- quantum travel times ----------
   Drives from the player's own game files (ItemDB "shipparts": QuantumDriveParams driveSpeed, stageOneAccelRate,
   stageTwoAccelRate, spoolUpTime); the Star Citizen Wiki's list only for the web build, where there are no game files.
   The trip (Star Citizen Wiki, Guide:Quantum travel mechanics, measured in game): the acceleration ramps from stage one's
   rate to stage two's while the drive comes up to speed, T = 2·Vmax / (a1 + a2); then cruise at Vmax; braking mirrors
   it. A trip too short to reach Vmax speeds up to half way and brakes along the same curve.
   Checked against the jumps the player flies (qtlog.go records the game's own ETA and the real time of every jump). */
function loadDrives(){
  if (M.qd || M.qdLoading || !App.wiki) return;
  M.qdLoading = true;
  (async () => {
    const out = []; let page = 1, last = 1;
    do { const r = await App.wiki("/api/items", {"filter[type]": "QuantumDrive", "page[size]": 100, "page[number]": page});
      for (const it of r.data || []){ const q = it.quantum_drive || {}, sj = q.standard_jump || {};
        const v = +sj.drive_speed, t10 = +(q.travel_time_10gm?.seconds);
        if (it.uuid && v > 0 && !/PLACEHOLDER|test/i.test(it.name || "")) out.push({id: it.uuid, cls: it.class_name, name: it.name, size: +it.size || 0, v,
          a1: +sj.stage_one_accel_rate || 0, a2: +sj.stage_two_accel_rate || 0, spool: +sj.spool_up_time || 0, t10: t10 > 0 ? t10 : null}); }
      last = r.meta?.last_page || 1; page++; } while (page <= last && page <= 10);
    out.sort((a, b) => a.size - b.size || b.v - a.v || a.name.localeCompare(b.name));
    M.qd = out;
  })().catch(() => { M.qd = []; }).finally(() => { M.qdLoading = false; if (here()) App.render(); });
}
function drives(){
  const P = typeof ItemDB !== "undefined" ? ItemDB.parts() : null;
  if (P){
    if (M.qdg?.src === P) return M.qdg.list;
    const list = [];
    for (const [k, p] of Object.entries(P)){ const q = p.x?.qd?.params;
      if (p.t !== "QuantumDrive" || !(q?.driveSpeed > 0) || !p.n || p.n.includes("_") || /test|placeholder|template|_ai_|^ai_/i.test(k + " " + p.n)) continue;   // no raw class names
      list.push({id: k, cls: p.cls || k, name: p.n || k, size: +p.sz || 0, v: +q.driveSpeed, a1: +q.stageOneAccelRate || 0, a2: +q.stageTwoAccelRate || 0, spool: +q.spoolUpTime || 0}); }
    list.sort((a, b) => a.size - b.size || b.v - a.v || a.name.localeCompare(b.name));
    if (list.length){ M.qdg = {src: P, list}; return list; }
  }
  loadDrives(); return M.qd;
}
/* Stage one (constant a1) runs up to an engagement speed that's the same for every drive of a size: none for size 1,
   about 84,000 km/s for size 2 and 190,000 km/s for size 3 (worked out from the Wiki's measured stage times, 12-27:
   a1 × stage-one time comes out the same within 0.5% across all 18 size 2 and 15 size 3 drives). Size 4 isn't measured:
   size 3's is used, and the jumps the player flies show how close it is. */
const VE = {1: 0, 2: 84.1e6, 3: 190.1e6, 4: 190.1e6};
/* seconds at quantum speed for m metres (spool-up not included) */
function qtTravel(m, d){
  const v = d.v; if (!(v > 0) || !(m > 0)) return 0;
  if (!(d.a1 > 0 && d.a2 > 0)) return (d.t10 ? Math.max(0, d.t10 - 1e10 / v) : 0) + m / v;   // a list without accelerations
  const ve = Math.min(VE[d.size] ?? 0, v * .999), T1 = ve / d.a1, D1 = .5 * d.a1 * T1 * T1;
  const T2 = 2 * (v - ve) / (d.a1 + d.a2), jerk = (d.a2 - d.a1) / T2, T = T1 + T2;
  const s = t => t <= T1 ? .5 * d.a1 * t * t : (u => D1 + ve * u + .5 * d.a1 * u * u + jerk * u * u * u / 6)(t - T1), D = s(T);
  if (m >= 2 * D) return 2 * T + (m - 2 * D) / v;
  let lo = 0, hi = T; for (let i = 0; i < 60; i++){ const mid = (lo + hi) / 2; if (s(mid) < m / 2) lo = mid; else hi = mid; }
  return 2 * lo;
}
const mmss = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(x).padStart(2, "0")}`; };
/* jumps flown (qtlog.go), asked for at most every 15 s while a route is open */
function jumps(){
  if (!App.desktop) return [];
  if (!M.jl || Date.now() - M.jl.at > 15000){ M.jl = {at: Date.now(), list: M.jl?.list || []};
    App.api("/api/telemetry/jumps").then(d => { const L = d?.jumps || []; if (L.length !== M.jl.list.length){ M.jl.list = L; M.jfit = null; if (here()) App.render(); } }).catch(() => {}); }
  return M.jl.list;
}
/* which drive each ship flew, from its jumps: the drive whose time is closest to the game's ETA (within 6%) */
function jumpFit(){
  const L = jumps(), D = drives(); if (!L.length || !D?.length) return {byShip: {}, byDrive: {}};
  if (M.jfit?.n === L.length && M.jfit.dn === D.length) return M.jfit;
  const byShip = {}, byDrive = {};
  for (const j of L){ if (!(j.dist > 1e6 && j.eta > 1)) continue;
    let best = null, be = 1;
    for (const d of D){ const e = Math.abs(qtTravel(j.dist, d) - j.eta) / j.eta; if (e < be){ be = e; best = d; } }
    if (!best || be > .06) continue;
    if (j.ship) byShip[j.ship] = best.id;
    (byDrive[best.id] ||= []).push(Math.abs(qtTravel(j.dist, best) - j.eta)); }
  return M.jfit = {n: L.length, dn: D.length, byShip, byDrive};
}
/* the ship flying now (telemetry), for "your drive" */
const curShip = () => M.teShip || M.jl?.list?.at(-1)?.ship || "";
function routeBox(){
  if (!UI.from && !UI.to) return "";
  const a = UI.from && objOf(UI.from), b = UI.to && objOf(UI.to);
  const km = a && b && M.eng ? M.eng.distance(UI.from, UI.to) : null;
  return `<div class="sm-card sm-route"><div class="sm-ctype">Route</div>
    <div class="sm-rrow"><span>From</span><b>${a ? esc(a.name) : `<i class="muted">—</i>`}</b></div>
    <div class="sm-rrow"><span>To</span><b>${b ? esc(b.name) : `<i class="muted">—</i>`}</b></div>
    ${km != null ? `<div class="sm-rdist">${fmtKm(km)}</div>${qtBlock(km, a, b)}` : ""}
    <button class="btn ghost sm" data-smroute="clear">Clear route</button></div>`;
}
const sameName = (x, y) => { const p = norm(x), q = norm(y); return !!p && !!q && (p === q || p.includes(q) || q.includes(p)); };
function qtBlock(km, a, b){
  const D = drives();
  if (!D) return `<div class="muted sm-qt">Loading quantum drives…</div>`;
  if (!D.length) return "";
  const fit = jumpFit(), mine = fit.byShip[curShip()];
  const d = D.find(x => x.id === cfg.qd) || D.find(x => x.id === mine) || D.find(x => /^Atlas$/i.test(x.name)) || D[0];
  const sizes = [...new Set(D.map(x => x.size))], t = qtTravel(km * 1000, d);
  const flown = jumps().filter(j => j.dist > 0 && sameName(j.from, a?.name) && sameName(j.to, b?.name)).at(-1);
  const chk = fit.byDrive[d.id];
  const off = chk?.length ? chk.reduce((x, y) => x + y, 0) / chk.length : null;
  return `<label class="sm-qt"><span class="muted">Quantum drive</span><select class="inp" data-smqd>${sizes.map(sz => `<optgroup label="Size ${sz}">${D.filter(x => x.size === sz).map(x => `<option value="${esc(x.id)}" ${x === d ? "selected" : ""}>${esc(x.name)}${x.id === mine ? " (yours)" : ""} · ${fmtNum(x.v / 1e6, 0)} Mm/s</option>`).join("")}</optgroup>`).join("")}</select></label>
    <div class="sm-qtt">${mmss(t)}<span class="muted"> in quantum${d.spool ? ` · +${fmtNum(d.spool, 1)} s spool` : ""}</span></div>
    ${flown ? `<div class="sm-qtf"><span class="muted">You flew it in</span> <b>${mmss(flown.dur)}</b> <span class="muted">· ${esc(new Date(flown.at).toLocaleDateString())}</span></div>` : ""}
    ${off != null ? `<div class="muted sm-qtn">Within ${off < 1 ? "1" : fmtNum(off, 0)} s of the game on ${chk.length} jump${chk.length > 1 ? "s" : ""} you flew</div>` : ""}`;
}
/* ---------- trips: stops in order (Shipyard's buy route, Cargo Planner, contracts) ----------
   showTrip({title, stops: [{names: ["Port Tressler", …], sys, tag, note, group}]}): each stop is found on the map by the
   first of its names that matches (most exact first); "group" ties a pick-up to its deliveries so Fastest order never
   delivers before picking up. */
const TAGS = {buy: "Buy", pick: "Pick up", drop: "Deliver", go: "Go to"};
function findAny(names, sys){
  const order = [sys, ...SYS.map(x => x[0]).filter(k => k !== sys)].filter(isSys);
  for (const n of names) for (const k of order){ const sel = n && findSel(k, n); if (sel) return {sys: k, sel}; }
  return null;
}
function showTrip(t){
  const stops = (t.stops || []).map(x => { const f = findAny([].concat(x.names || x.name || []), isSys(norm(x.sys).split(" ")[0]) ? norm(x.sys).split(" ")[0] : sysKey());
    return {...x, name: [].concat(x.names || x.name || [])[0] || "?", at: f}; });
  UI.trip = {title: t.title || "Route", stops, src: t.src || ""};
  UI.from = UI.to = null; UI.conOpen = false;
  const first = stops.find(x => x.at)?.at;
  if (first){ UI.view = first.sys; cfg.sys = first.sys; persist(); }
  if (App.cur?.id !== "starmap") App.switchTo("starmap"); else App.render();
}
/* stops' places; the trip starts where the player is when "From where I am" is on */
function tripStops(){
  const T = UI.trip; if (!T) return [];
  const L = T.stops.slice(), P = M.player;
  if (T.fromMe && P?.sel) L.unshift({name: P.label || "You", tag: "you", at: {sys: P.sys, sel: P.sel}});
  return L;
}
function legSec(a, b){
  if (!a?.at || !b?.at || a.at.sys !== b.at.sys || a.at.sys !== sysKey() || !M.eng) return null;
  const km = M.eng.distance(a.at.sel, b.at.sel); if (km == null) return null;
  const d = curDrive(); return km < 1 ? 0 : qtTravel(km * 1000, d) + (d?.spool || 0);
}
function curDrive(){ const D = drives() || []; const mine = jumpFit().byShip[curShip()];
  return D.find(x => x.id === cfg.qd) || D.find(x => x.id === mine) || D.find(x => /^Atlas$/i.test(x.name)) || D[0] || null; }
/* Fastest order: every order of up to 8 stops (pick-ups before their group's deliveries), else nearest next stop */
function fastOrder(){
  const T = UI.trip; if (!T || !M.eng) return;
  const fixed = T.fromMe && M.player?.sel ? {at: {sys: M.player.sys, sel: M.player.sel}} : null;
  const S = T.stops, n = S.length, ok = (seq, i) => S[i].tag !== "drop" || !S[i].group || !S.some((x, j) => j !== i && x.group === S[i].group && x.tag === "pick" && !seq.includes(j));
  const cost = (a, b) => { const t = legSec(a, b); return t == null ? (a?.at && b?.at && a.at.sys !== b.at.sys ? 1e5 : 0) : t; };
  let best = null, bc = Infinity;
  if (n <= 8){
    const go = (seq, c) => { if (c >= bc) return; if (seq.length === n){ bc = c; best = seq.slice(); return; }
      for (let i = 0; i < n; i++) if (!seq.includes(i) && ok(seq, i)){ const prev = seq.length ? S[seq.at(-1)] : fixed; seq.push(i); go(seq, c + (prev ? cost(prev, S[i]) : 0)); seq.pop(); } };
    go([], 0);
  } else {
    const seq = []; let prev = fixed;
    while (seq.length < n){ let bi = -1, bt = Infinity; for (let i = 0; i < n; i++) if (!seq.includes(i) && ok(seq, i)){ const c = prev ? cost(prev, S[i]) : 0; if (c < bt){ bt = c; bi = i; } }
      if (bi < 0) bi = [...Array(n).keys()].find(i => !seq.includes(i)); seq.push(bi); prev = S[bi]; }
    best = seq;
  }
  if (best) T.stops = best.map(i => S[i]);
}
function tripBox(){
  const T = UI.trip; if (!T) return "";
  const L = tripStops(), sys = sysKey();
  let total = 0, jumpsN = 0, unknown = false;
  const rows = L.map((x, i) => {
    const t = i ? legSec(L[i - 1], x) : null;
    if (i){ if (t == null) unknown = true; else if (t > 0){ total += t; jumpsN++; } }
    const other = x.at && x.at.sys !== sys, go = x.at && !other ? (x.at.sel.kind === "body" ? "b:" + x.at.sel.id : "p:" + x.at.sel.idx) : "";
    return `<li class="${x.tag === "you" ? "you" : ""}" ${go ? `data-smgo="${esc(go)}"` : ""}><span class="sm-sn">${x.tag === "you" ? "◉" : i + (L[0]?.tag === "you" ? 0 : 1)}</span>
      <div><b>${esc(x.at ? objOf(x.at.sel, x.at.sys)?.name || x.name : x.name)}</b>${x.tag && x.tag !== "you" ? ` <span class="sm-stag ${x.tag}">${TAGS[x.tag] || esc(x.tag)}</span>` : ""}
        ${x.note ? `<div class="muted sm-snote">${esc(x.note)}</div>` : ""}${!x.at ? `<div class="muted sm-snote">Not on the map</div>` : other ? `<div class="muted sm-snote">${SYS_NAME[x.at.sys]}</div>` : ""}</div>
      <span class="sm-leg">${i ? (t == null ? "—" : t ? mmss(t) : "") : ""}</span></li>`; }).join("");
  const D = drives() || [], d = curDrive(), mine = jumpFit().byShip[curShip()];
  return `<div class="sm-card sm-trip"><div class="sm-ctype">${esc(T.title)}</div><button class="sm-x" data-smtrip="clear" title="Close">✕</button>
    <ol class="sm-stops">${rows}</ol>
    <div class="sm-ttot"><span class="muted">Total</span> <b>${mmss(total)}</b>${unknown ? `<span class="muted"> + legs in other systems</span>` : ""}<span class="muted"> · ${jumpsN} jump${jumpsN === 1 ? "" : "s"}</span></div>
    <div class="sm-acts">${T.stops.length > 2 ? `<button class="btn ghost sm" data-smtrip="fast">Fastest order</button>` : ""}${M.player?.sel ? `<button class="btn ${T.fromMe ? "" : "ghost"} sm" data-smtrip="me">From where I am</button>` : ""}</div>
    ${D.length ? `<label class="sm-qt"><span class="muted">Quantum drive</span><select class="inp" data-smqd>${[...new Set(D.map(x => x.size))].map(sz => `<optgroup label="Size ${sz}">${D.filter(x => x.size === sz).map(x => `<option value="${esc(x.id)}" ${x === d ? "selected" : ""}>${esc(x.name)}${x.id === mine ? " (yours)" : ""}</option>`).join("")}</optgroup>`).join("")}</select></label>` : ""}</div>`;
}
function tripSels(){ const sys = sysKey(); return tripStops().map(x => x.at && x.at.sys === sys ? x.at.sel : null); }

/* ---------- contracts (Game.log objectives; telemetry's tracked contract) ---------- */
const DONE = /complete|fail|abandon|withdraw|deactivat|expire/i;
function objPlace(o){
  const t = String(o.text || "");
  const m = t.match(/\babove (.+?)$/i) || t.match(/\bto (.+?)$/i) || t.match(/\b(?:at|from) (.+?)$/i);
  const tag = /^pickup_/i.test(o.id || "") || /^(pick ?up|collect|load)/i.test(t) ? "pick" : /^dropoff_/i.test(o.id || "") || /^(deliver|drop)/i.test(t) ? "drop" : "go";
  return {tag, names: [m?.[1], t].filter(Boolean)};
}
function contracts(){
  const L = (M.gl?.contracts || []).filter(c => !DONE.test(c.state || "") && (c.objs?.length || c.cargo?.length)).slice().reverse();
  const out = L.map(c => ({id: c.id, title: c.title || "Contract", objs: (c.objs?.length ? c.objs : (c.cargo || []).map(g => ({text: `Deliver ${g.commodity} to ${g.dest}`, id: "dropoff_"}))).map(o => ({...o, ...objPlace(o)}))}));
  const tc = M.tracked;
  if (tc?.title){ const hit = out.find(c => c.title === tc.title);
    if (hit) hit.tracked = true;
    else if (tc.current_objective?.text) out.unshift({id: "tracked", title: tc.title, tracked: true, objs: [{text: tc.current_objective.text, ...objPlace({text: tc.current_objective.text})}]}); }
  return out;
}
function contractStops(list){
  const stops = [];
  for (const c of list) for (const o of c.objs){ const f = findAny(o.names, sysKey());
    const key = (f ? f.sys + JSON.stringify(f.sel) : o.names[0]) + o.tag;
    const same = stops.find(x => x._k === key);
    if (same){ same.note = [same.note, c.title].filter((v, i, a) => v && a.indexOf(v) === i).join(" · "); continue; }
    stops.push({names: o.names, tag: o.tag, note: c.title, group: c.id, _k: key}); }
  return stops;
}
function conDrawer(){
  if (!App.desktop || !UI.conOpen) return "";
  const L = contracts();
  return `<aside class="sm-drawer"><div class="sm-dh"><b>Contracts</b><button class="sm-x" data-smcon title="Close">✕</button></div>
    ${!L.length ? `<div class="muted sm-dnone">No active contracts</div>` : `${L.length > 1 ? `<button class="btn sm" data-smconall>Route all</button>` : ""}
    ${L.map(c => `<div class="sm-con ${c.tracked ? "trk" : ""}"><div class="sm-cht"><b>${esc(c.title)}</b>${c.tracked ? ` <span class="sm-stag go">Tracked</span>` : ""}</div>
      ${c.objs.map(o => { const f = findAny(o.names, sysKey()), go = f ? `${f.sys}|${f.sel.kind === "body" ? "b:" + f.sel.id : "p:" + f.sel.idx}` : "";
        return `<div class="sm-cobj"><span class="sm-stag ${o.tag}">${TAGS[o.tag]}</span> ${go ? `<a data-smopen="${esc(go)}">${esc(objOf(f.sel, f.sys)?.name || o.names[0])}</a>` : `<span class="muted">${esc(o.text)}</span>`}</div>`; }).join("")}
      <button class="btn ghost xs" data-smconroute="${esc(c.id)}">Show route</button></div>`).join("")}`}</aside>`;
}

function viewSystem(){
  load(); if (App.desktop) pollPlayer();
  const sys = sysKey();
  let h = `<div class="sm-page sys-${sys}">`;
  if (M.err) return h + UIx.empty("✶", "No star map data", (M.err === "nogame" ? (GameCache.st?.game ? "" : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.') : esc(M.err))) + "</div>";
  if (!M.data) return h + UIx.loading("Loading the star map…") + "</div>";
  const hits = searchHits(), P = M.player, card_ = UI.sel || UI.from || UI.to || UI.trip;
  h += `<div class="sm-stage" id="smStage">
      <div class="sm-holo"></div>
      <div class="sm-top">
        <div class="sm-tabs">${SYS.map(([k, n]) => `<button class="${k === sys ? "on" : ""}" data-smsys="${k}">${n}${P && P.sys === k ? ` <i class="sm-youdot" title="You are here"></i>` : ""}</button>`).join("")}</div>
        <div class="sm-search"><svg class="sm-sicon" viewBox="0 0 16 16" width="15" height="15"><circle cx="6.8" cy="6.8" r="4.8" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.4 10.4 14.5 14.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg><input class="inp" placeholder="Search ${SYS_NAME[sys]}  ( / )" value="${esc(UI.q)}" data-smq data-fkey="smq" autocomplete="off">
          ${hits.length ? `<div class="sm-hits">${hits.map(x => `<button data-smgo="${x.sel.kind === "body" ? "b:" + esc(x.sel.id) : "p:" + x.sel.idx}"><b>${esc(x.name)}</b><span>${esc(x.t)}${x.sub ? " · " + esc(x.sub) : ""}</span></button>`).join("")}</div>`
            : UI.q.trim() ? `<div class="sm-hits"><div class="sm-nohit">Nothing in ${SYS_NAME[sys]} matches “${esc(UI.q)}”.</div></div>` : ""}</div>
        <div class="sm-ctl">${App.desktop ? (n => `<button class="btn sm ${UI.conOpen ? "" : "ghost"}" data-smcon>Contracts${n ? ` <i class="sm-cn">${n}</i>` : ""}</button>`)(contracts().length) : ""}${youChip()}<button class="btn sm ghost" data-smcam="home" title="Whole system">⌂</button><button class="btn sm ghost" data-smcam="top" title="Top-down">Top</button><button class="btn sm ghost" data-smcam="tilt" title="Tilted">Tilt</button></div>
      </div>
      ${card_ ? `<aside class="sm-side">${UI.sel ? card() : ""}${UI.trip ? tripBox() : routeBox()}</aside>` : ""}
      ${conDrawer()}
      <div class="sm-help">Drag to turn · scroll to zoom · right-drag to move · click to select</div>
      <div class="sm-legend"><span><i class="lg-orb"></i>Station</span><span><i class="lg-surf"></i>Surface</span><span><i class="lg-gate"></i>Jump gate</span>${M.loot ? `<span><i class="lg-loot"></i>Has loot</span>` : ""}${App.desktop ? `<span><i class="lg-you"></i>You</span>` : ""}${hasSites() ? `<button class="btn sm ${cfg.sites ? "" : "ghost"}" data-smsites title="Camps, security posts, outlaw caches and other small named sites">${cfg.sites ? "Small sites shown" : "Small sites"}</button>` : ""}</div>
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
    if (te?.frame?.vehicle?.state?.class_name) M.teShip = te.frame.vehicle.state.class_name;
    M.gl = gl?.state || gl || null; M.tracked = te?.frame?.actor?.state?.tracked_contract?.details || null;
    const p = locate(gl, te);
    const k = JSON.stringify([p, contracts().map(c => [c.id, c.objs.length])]);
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
  if (M.err) return h + UIx.empty("✶", "No star map data", (M.err === "nogame" ? (GameCache.st?.game ? "" : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.') : esc(M.err)));
  if (!M.data) return h + UIx.loading("Loading the star map…");
  const q = UI.lq.trim().toLowerCase();
  let rows = placeRows();
  if (favs) rows = rows.filter(r => cfg.fav.includes(favKey(r.sys, r.o)) || cfg.visited.includes(favKey(r.sys, r.o)));
  if (q) rows = rows.filter(r => r.o.name.toLowerCase().includes(q) || (r.o.body && bodyName(r.o.body, r.sys).toLowerCase().includes(q)));
  if (UI.list === "loot") rows = rows.filter(r => hasLoot(r.o));
  h += `<div class="panel sm-lctl"><input class="inp" placeholder="Filter places  ( / )" value="${esc(UI.lq)}" data-smlq data-fkey="smlq">
    <div class="seg"><button class="${UI.list === "all" ? "on" : ""}" data-smlist="all">All</button><button class="${UI.list === "loot" ? "on" : ""}" data-smlist="loot" ${M.loot ? "" : "disabled"}>Has loot</button></div>
    <span class="muted">${rows.length} places</span></div>`;
  if (!rows.length) return h + UIx.empty(favs ? "★" : "✶", favs ? "Nothing saved" : "No match", "");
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
    M.eng = M.mod.createStarmap(M.host, {onPick: s => pick(s), texUrl: code => m3url(`tex/planet.${code}.webp`), m3url,
      stationGeo: App.desktop ? base => import("/js/m3d/viewer.js").then(V => V.stationHoloGeo(base)) : null});
    if (M.loot) M.eng.setLoot(M.loot);
  }
  const sys = sysKey();
  if (M.sysShown !== sys){ M.sysShown = sys; M.eng.setSystem(sys, M.data[sys]); M.eng._pk = null; if (UI.sel) M.eng.select(UI.sel, true); preStations(M.data[sys]); }
  M.eng.setPlayer(M.player || null);
  M.eng.setRoute(UI.from, UI.to);
  M.eng.setTrip(tripSels());
}
/* (12-27) the system's station holograms read ahead, one after another, so a click shows the station at once (KinaImma:
   they took a while to come in). The cache build makes them; here they're only fetched and decoded. */
function preStations(d){
  if (!App.desktop || !d?.places) return;
  const bases = [...new Set(d.places.map(p => p.st).filter(Boolean))];
  if (bases.length) import("/js/m3d/viewer.js").then(V => V.preloadStationHolos?.(bases)).catch(() => {});
}
async function mountStation(){
  const slot = document.querySelector("[data-smmodel]"), o = slot ? objOf(UI.sel) : null, base = o?.st || "";
  /* (12-27) the light hologram by default; maximized, the full textured model with the map inside */
  const lo = !ST.big;
  if (base !== ST.base || (ST.v && ST.lo !== lo)){ ST.v?.dispose?.(); ST.v = null; ST.err = ""; ST.base = base; if (ST.host) ST.host.textContent = ""; }
  if (!slot) return;
  if (!ST.host){ ST.host = document.createElement("div"); ST.host.className = "sm-mhost"; }
  if (ST.host.parentNode !== slot) slot.prepend(ST.host);
  if (base && !ST.v && !ST.busy && !ST.err){
    ST.busy = true;
    try { const V = await import("/js/m3d/viewer.js"), v = await V.createStationViewer(ST.host, base, {title: o.name, lo});
      if (ST.base === base && lo === !ST.big){ ST.v = v; ST.lo = lo;
        // (12-27) the detailed model asked for in the background while the hologram shows, so ⤢ has less to wait for
        if (lo && !ST.warm?.has(base)) setTimeout(() => { if (ST.base !== base) return; (ST.warm ||= new Set()).add(base); fetch(m3url(`item/station.${base}.json.gz`)).catch(() => {}); }, 2000); }
      else v.dispose(); }
    catch(e){ if (ST.base === base){ ST.err = String(e?.message || e); if (here()) App.render(); } }
    ST.busy = false;
    if (ST.base !== base || lo !== !ST.big) mountStation();
  }
  ST.v?.resize?.();
}
function dropStation(){ ST.v?.dispose?.(); ST.v = null; ST.base = ""; ST.err = ""; if (ST.host) ST.host.textContent = ""; }
function pick(s, fly = true){
  UI.sel = s; UI.q = "";
  M.eng?.select(s, fly);
  App.render();
}
function drop(){ dropStation(); if (M.eng){ M.eng.dispose(); M.eng = null; M.sysShown = ""; } }
function goSys(k){ if (!isSys(k)) return; UI.view = k; cfg.sys = k; persist(); if (k !== M.sysShown){ UI.sel = null; UI.from = UI.to = null; } App.render(); }
function parseGo(v){ const [k, id] = [v.slice(0, 1), v.slice(2)]; return k === "b" ? {kind: "body", id} : {kind: "place", idx: +id}; }

/* ---------- events ---------- */
function onClick(e){
  const t = e.target;
  const sy = t.closest("[data-smsys]"); if (sy) return goSys(sy.dataset.smsys);
  const cm = t.closest("[data-smcam]"); if (cm){ const k = cm.dataset.smcam; if (k === "home") M.eng?.home(); else if (k === "top") M.eng?.top(); else M.eng?.tilt(); return; }
  const go = t.closest("[data-smgo]"); if (go) return pick(parseGo(go.dataset.smgo));
  const lr = t.closest("[data-smlootrow]"); if (lr){ e.stopPropagation(); const [sys, g] = lr.dataset.smlootrow.split("|"); return openLoot(objOf(parseGo(g), sys), sys, false); }
  const op = t.closest("[data-smopen]"); if (op){ const [sys, g] = op.dataset.smopen.split("|"), same = sys === M.sysShown; UI.view = sys; cfg.sys = sys; UI.sel = parseGo(g); UI.from = UI.to = null; persist(); App.render(); if (same) M.eng?.select(UI.sel, true); return; }
  if (t.closest("[data-smyou]")){ const P = M.player; if (!P) return; if (P.sys !== sysKey()){ goSys(P.sys); setTimeout(() => M.eng?.flyToPlayer(), 300); return; }
    if (P.sel){ UI.sel = P.sel; M.eng?.flyToPlayer(); return App.render(); } return; }
  if (t.closest("[data-smsites]")){ cfg.sites = !cfg.sites; persist(); applySites(); M.sysShown = ""; if (UI.sel?.kind === "place" && !S()?.places[UI.sel.idx]) UI.sel = null; return App.render(); }
  if (t.closest("[data-smfollow]")){ cfg.follow = !cfg.follow; persist(); if (cfg.follow && M.player){ if (M.player.sys !== sysKey()) goSys(M.player.sys); else M.eng?.flyToPlayer(); } return App.render(); }
  const tr = t.closest("[data-smtrip]"); if (tr){ const k = tr.dataset.smtrip;
    if (k === "clear"){ UI.trip = null; M.eng?.setTrip([]); }
    else if (k === "fast") fastOrder();
    else if (k === "me") UI.trip.fromMe = !UI.trip.fromMe;
    M.eng?.setTrip(tripSels()); return App.render(); }
  if (t.closest("[data-smcon]")){ UI.conOpen = !UI.conOpen; return App.render(); }
  if (t.closest("[data-smconall]")) return showTrip({title: "Contracts", src: "contracts", stops: contractStops(contracts())});
  const cr = t.closest("[data-smconroute]"); if (cr){ const c = contracts().find(x => x.id === cr.dataset.smconroute); if (c) showTrip({title: c.title, src: "contracts", stops: contractStops([c])}); return; }
  if (t.closest("[data-smmbig]")){ ST.big = !ST.big; return App.render(); }
  if (t.closest("[data-smclose]")){ UI.sel = null; M.eng?.select(null, false); return App.render(); }
  const sl = t.closest("[data-smlist]"); if (sl){ UI.list = sl.dataset.smlist; return App.render(); }
  const sys = sysKey(), o = objOf(UI.sel);
  if (t.closest("[data-smloot]")) return o && openLoot(o, sys, t.closest("[data-smloot]").dataset.smloot === "win");
  if (t.closest("[data-smfav]") && o){ const k = favKey(sys, o), i = cfg.fav.indexOf(k); if (i >= 0) cfg.fav.splice(i, 1); else cfg.fav.push(k); persist(); return App.render(); }
  if (t.closest("[data-smvisit]") && o){ const k = favKey(sys, o), i = cfg.visited.indexOf(k); if (i >= 0) cfg.visited.splice(i, 1); else cfg.visited.push(k); persist(); return App.render(); }
  const rt = t.closest("[data-smroute]"); if (rt){ const k = rt.dataset.smroute;
    if (k === "clear") UI.from = UI.to = null; else if (UI.sel){ UI[k] = UI.sel; UI.trip = null; M.eng?.setTrip([]); }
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
  after: () => { if (isSys(UI.view)) setTimeout(() => { mount(); mountStation(); }, 0); },
  leave: () => { drop(); stopPlayer(); },
  wide: () => isSys(UI.view),
  onClick, onInput, onChange,
  focusSearch: () => document.querySelector("[data-smq],[data-smlq]")?.focus(),
  showTrip,
  sideFoot: () => "DATA · GAME FILES",
});
})();

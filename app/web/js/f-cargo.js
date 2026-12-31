/* Cargo planner (Trade & industry): your hauling contracts, their containers, and your ship's real cargo grids. Drag each
   container into the grid (3.1 rework, KinaImma 12-27; mockup: "Ether Link · Cargo Planner mockup").
   - Grids come from the game files (item/cargo.json.gz): every cargo grid on the ship's default loadout, its inside size in
     SCU cells, the largest container it takes, and where it sits on the hull. The ship is a dark hologram, the grids bright.
   - Containers are the game's own (internal/live/crates.go: SCU_Cargo_Template_<n>SCU, with textures), at their own size
     in their slot, outlined in their contract's colour.
   - Contracts: the hauling contracts you accept in game come in by themselves from Game.log, with their cargo, SCU and
     drop-off ("Deliver 0/296 SCU of … to …"); the pick-up is the title's ("Port Tressler > Ruin Station", "from Rat's
     Nest"), else where you were when you accepted it. Delivered SCU leaves the plan; a finished contract leaves the list.
     Contracts you add yourself (or from Missions) can be edited.
   - Each delivery is split into the largest container the contract allows (the ship's largest by default), then the next
     size down, as the game hands them out.
   - Drag a container from its contract onto the grid: the floor under it lights green where it goes (on the floor or
     wholly on other containers, on a flat spot) or red with the reason. It goes in the way round that fits, the long side
     along the grid first; scroll or R turns it by hand. Drag a loaded one to move it; click one to pick it (its contract
     lights up; Turn, Remove). Load all fills the rest in by itself, last drop-off first.
   Idea credit: Star Citizen Cargo Visualizer by jhurrell (sc-cargovisualizer.space). This is our own code and data. */
(() => {
const UI = {view: "plan", sel: null, pk: null};
const M = {data: null, names: null, err: "", viewer: null, viewerFor: "", host: null, loading: false, gl: null, drag: null, press: null, ptr: null, hov: null, arm: null};
let cfg;
const here = () => App.cur?.id === "cargo";
const persist = () => App.saveSettings();
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const uid = () => Math.random().toString(36).slice(2, 9);
const PAL = ["#ff8a3d", "#3ec7ff", "#b6f35a", "#ff5fa2", "#ffd84a", "#9b7bff", "#3fe0b0", "#ff6b5a"];
const SIZES = [32, 24, 16, 8, 4, 2, 1];
const DONE = /complete|fail|abandon|withdraw|ended|expire/i;

function init(){
  cfg = App.sec("cargo");
  cfg.contracts = (Array.isArray(cfg.contracts) ? cfg.contracts : []).filter(c => c.mission || (c.rows || []).some(r => r.scu || r.cargo || r.to || r.from));
  for (const c of cfg.contracts){ c.from ??= (c.rows || []).find(r => r.from)?.from || ""; if (c.max === 32 && !c.maxSet) c.max = 0; }
  cfg.loads = cfg.loads && typeof cfg.loads === "object" ? cfg.loads : {};
  delete cfg.door; delete cfg.color;
}
function newContract(name = ""){ return {id: uid(), name, max: 0, off: [], open: true, from: "", to: "", rows: [newRow()]}; }
function newRow(o = {}){ return Object.assign({id: uid(), cargo: "", to: "", scu: 0}, o); }
/* a button that needs a second click within 3 s */
function armed(key, e){
  if (M.arm?.key === key && !App.confirmTooSoon(M.arm.at, e)){ M.arm = null; return true; }
  if (M.arm?.key === key) return false;
  M.arm = {key, at: Date.now()}; setTimeout(() => { if (M.arm?.key === key){ M.arm = null; if (here()) App.render(); } }, 3000);
  App.render(); return false;
}
const isArmed = key => M.arm?.key === key;

/* ---------- data ---------- */
function load(){
  if (M.data || M.loading || !App.desktop) return;
  M.loading = true;
  Promise.all([fetch(m3url("item/cargo.json.gz")).then(r => r.ok ? r.json() : null), fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : [])])
    .then(([d, names]) => { if (!d) throw new Error("This build has no cargo grid data (item/cargo.json.gz)."); M.data = d; M.names = new Map((names || []).map(x => [x.id, x.name])); })
    .catch(e => { M.err = e.message; }).finally(() => { M.loading = false; if (here()) App.render(); });
}
const shipName = id => M.names?.get(id) || id.split("_").slice(1).join(" ");
const shipList = () => Object.entries(M.data?.ships || {}).map(([id, grids]) => ({id, name: shipName(id), grids, scu: grids.reduce((a, g) => a + g.cells[0] * g.cells[1] * g.cells[2], 0)}))
  .sort((a, b) => a.name.localeCompare(b.name));
const curShip = () => { const L = shipList(); return L.find(s => s.id === cfg.ship) || L.find(s => /Cutlass_Black/.test(s.id)) || L[0]; };
const gridName = p => p.split("/").pop().replace(/^hardpoint_/i, "").replace(/cargogrid_?/i, "").replace(/_/g, " ").trim() || "Main grid";

/* ---------- containers ---------- */
const BOX = () => Object.fromEntries((M.data?.boxes || []).map(b => [b.scu, b.cells]));
/* freight keeps its long side level, so only the footprint turns */
const fitsMax = (p, g) => { const mx = g.max || g.cells; return (p[0] <= mx[0] && p[1] <= mx[1] || p[0] <= mx[1] && p[1] <= mx[0]) && p[2] <= mx[2]; };
function fitsGrid(p, g){ const c = g.cells; return (p[0] <= c[0] && p[1] <= c[1] || p[0] <= c[1] && p[1] <= c[0]) && p[2] <= c[2]; }
function maxBox(g){ const B = BOX(); return Math.max(0, ...SIZES.filter(s => B[s] && fitsMax(B[s], g) && fitsGrid(B[s], g))); }
const shipMax = S => Math.max(0, ...S.grids.map(maxBox));
const conMax = (c, S) => c.max || shipMax(S) || 32;
function split(scu, max, off = []){
  const out = {}; let rest = scu;
  for (const s of SIZES){ if (s > max || off.includes(s)) continue; const n = Math.floor(rest / s); if (n){ out[s] = n; rest -= n * s; } }
  return {boxes: out, left: rest};
}
const dims = (size, rot) => { const c = BOX()[size] || [1, 1, 1]; return rot ? [c[1], c[0], c[2]] : c.slice(); };
const colOf = cid => PAL[Math.max(0, cfg.contracts.findIndex(c => c.id === cid)) % PAL.length];
const conOf = cid => cfg.contracts.find(c => c.id === cid);
const conName = c => c.name || (c.mission ? "Hauling contract" : `Custom haul ${cfg.contracts.indexOf(c) + 1}`);
const rowOf = (cid, rid) => conOf(cid)?.rows.find(r => r.id === rid);
/* the containers in this ship; rows that are gone take theirs out, and a row never holds more than its SCU */
function placed(S){
  const L = cfg.loads[S.id] ||= [], keep = [], seen = {};
  for (const b of L){ const c = conOf(b.cid), r = rowOf(b.cid, b.row); if (!r || !S.grids[b.gi]) continue;
    const want = split(+r.scu || 0, conMax(c, S), c.off || []).boxes[b.size] || 0, k = b.row + ":" + b.size;
    if ((seen[k] = (seen[k] || 0) + 1) > want) continue; keep.push(b); }
  if (keep.length !== L.length){ cfg.loads[S.id] = keep; persist(); }
  return cfg.loads[S.id];
}
const nextK = L => Math.max(0, ...L.map(b => b.k)) + 1;
/* where a container can go: on the floor or wholly on others, on a flat spot, inside the grid */
function fit(S, gi, x, y, size, rot, L, skip){
  const g = S.grids[gi]; if (!g) return {ok: false, why: "Off the grid"};
  const p = dims(size, rot), [w, d, h] = p, big = shipMax(S);
  if (size > big) return {ok: false, why: `Too big for this ship: largest is ${big} SCU`};
  if (!fitsMax(p, g) || !fitsGrid(p, g)) return {ok: false, why: `This grid takes up to ${maxBox(g)} SCU`};
  if (x < 0 || y < 0 || x + w > g.cells[0] || y + d > g.cells[1]) return {ok: false, why: "Off the grid"};
  let z = -1, level = true;
  for (let i = x; i < x + w; i++) for (let j = y; j < y + d; j++){
    let t = 0;
    for (const b of L){ if (b.k === skip || b.gi !== gi) continue; const [bw, bd, bh] = dims(b.size, b.rot);
      if (i >= b.x && i < b.x + bw && j >= b.y && j < b.y + bd) t = Math.max(t, b.z + bh); }
    if (z < 0) z = t; else if (t !== z) level = false;
  }
  if (!level) return {ok: false, z, why: "Needs a flat spot"};
  if (z + h > g.cells[2]) return {ok: false, z, why: "No room on top"};
  return {ok: true, z};
}
/* the way round to try first: the long side along the grid's longer floor side */
function rots(S, gi, size){ const g = S.grids[gi], c = BOX()[size] || [1, 1, 1], alongY = c[1] >= c[0], gy = !g || g.cells[1] >= g.cells[0];
  return alongY === gy ? [0, 1] : [1, 0]; }
function under(b, L){ const [w, d, h] = dims(b.size, b.rot);
  return L.some(o => { if (o.k === b.k || o.gi !== b.gi || o.z !== b.z + h) return false; const [ow, od] = dims(o.size, o.rot); return o.x < b.x + w && o.x + ow > b.x && o.y < b.y + d && o.y + od > b.y; }); }
/* Load all: the containers not loaded yet, last drop-off first, biggest first, into the lowest spot each fits */
/* containers still to load: contracts in the order given, each row split the game's way */
function wantsFor(S, L, cons){
  const want = [];
  for (const c of cons) for (const r of c.rows){
    const sp = split(+r.scu || 0, conMax(c, S), c.off || []);
    for (const s of SIZES){ const n = (sp.boxes[s] || 0) - L.filter(b => b.row === r.id && b.size === s).length; for (let i = 0; i < n; i++) want.push({c, r, s}); }
  }
  return want;
}
/* one container into the first spot, kept tidy: from the back row forward, left to right, each spot stacked to the top
   before the next, so a contract's containers end up together in a block */
function placeOne(S, L, w){
  for (let gi = 0; gi < S.grids.length; gi++){ const g = S.grids[gi];
    for (let y = g.cells[1] - 1; y >= 0; y--) for (let x = 0; x < g.cells[0]; x++)
      for (const rt of rots(S, gi, w.s)){ const f = fit(S, gi, x, y, w.s, rt, L);
        if (f.ok){ L.push({k: nextK(L), cid: w.c.id, row: w.r.id, size: w.s, gi, x, y, z: f.z, rot: rt}); return true; } } }
  return false;
}
/* Load all: every contract, last drop-off first (it goes deepest), biggest containers first */
function loadAll(S){
  const L = placed(S), drops = [];
  for (const c of cfg.contracts) for (const r of c.rows){ const k = (r.to || "").trim().toLowerCase(); if (!drops.includes(k)) drops.push(k); }
  const last = c => Math.max(-1, ...c.rows.map(r => drops.indexOf((r.to || "").trim().toLowerCase())));
  const cons = cfg.contracts.slice().sort((a, b) => last(b) - last(a));
  let n = 0, miss = 0;
  for (const c of cons){ const want = wantsFor(S, L, [c]).sort((a, b) => b.s - a.s); for (const w of want) placeOne(S, L, w) ? n++ : miss++; }
  persist();
  if (miss) App.toast(`${miss} container${miss === 1 ? "" : "s"} didn't fit`, true);
}
/* AutoLoad (KinaImma 12-27): one contract's containers, all or none, so a half-loaded contract never happens; when they
   don't all fit it says why */
function autoLoad(S, c){
  const L = placed(S), want = wantsFor(S, L, [c]).sort((a, b) => b.s - a.s), big = shipMax(S);
  if (!want.length) return;
  const tooBig = want.filter(w => w.s > big);
  if (tooBig.length) return cardMsg(c, `AutoLoad failed: ${tooBig[0].s} SCU containers are too big for this ship (largest ${big} SCU)`);
  const T = L.map(b => ({...b}));
  let n = 0; for (const w of want) if (placeOne(S, T, w)) n++;
  if (n < want.length){ const scu = want.reduce((a, w) => a + w.s, 0), free = S.scu - L.reduce((a, b) => a + b.size, 0);
    return cardMsg(c, `AutoLoad failed: room for ${n} of ${want.length} containers${scu > free ? ` (needs ${fmtNum(scu)} SCU, ${fmtNum(free)} free)` : " (no spot left that takes them)"}`); }
  cfg.loads[S.id] = T; UI.sel = null; cardMsg(c, ""); persist(); App.render();
}
/* Unload one contract: its containers come out, and anything that sat on them settles down */
function unloadCon(S, c){
  let L = placed(S).filter(b => b.cid !== c.id);
  L.sort((a, b) => a.z - b.z);
  const out = [];
  for (const b of L){ const f = fit(S, b.gi, b.x, b.y, b.size, b.rot, out); let z = 0;
    const [w, d] = dims(b.size, b.rot);
    for (const o of out){ if (o.gi !== b.gi) continue; const [ow, od, oh] = dims(o.size, o.rot); if (o.x < b.x + w && o.x + ow > b.x && o.y < b.y + d && o.y + od > b.y) z = Math.max(z, o.z + oh); }
    out.push({...b, z: f.ok ? f.z : z}); }
  cfg.loads[S.id] = out; if (UI.sel != null && !out.some(b => b.k === UI.sel)) UI.sel = null; cardMsg(c, ""); persist(); App.render();
}
function cardMsg(c, text){ M.cmsg = text ? {cid: c.id, text} : (M.cmsg?.cid === c.id ? null : M.cmsg); App.render(); }

/* ---------- contracts from Game.log ---------- */
function routeOf(c){
  const t = String(c.title || "").replace(/<[^>]*>/g, " ").replace(/\[[^\]]*\]/g, " ");
  let from = "", to = "";
  const ab = t.match(/(?:^|[|:–-])\s*([^|>:]+?)\s*>\s*([^|>]+?)\s*(?:\||$)/); if (ab){ from = ab[1]; to = ab[2]; }
  const f = t.match(/\bfrom\s+([^|]+?)\s*(?:\||\bto\b|$)/i); if (f && !from) from = f[1];
  const tt = t.match(/\bto\s+([^|]+?)\s*(?:\||$)/i); if (tt && !to) to = tt[1];
  return {from: (from || c.where || "").trim(), to: to.trim()};
}
/* live hauling contracts join the list by themselves; delivered SCU leaves it; finished contracts go */
function syncLive(){
  const st = M.gl?.state || M.gl || {}; let ch = false;
  for (const c of (st.contracts || []).filter(x => (x.cargo || []).length)){
    let mine = cfg.contracts.find(x => x.mission === c.id);
    if (DONE.test(c.state || "")){ if (mine){ cfg.contracts = cfg.contracts.filter(x => x !== mine); ch = true; } continue; }
    if (!mine && (!/accept/i.test(c.state || "") || (cfg.gone || []).includes(c.id))) continue;
    const rt = routeOf(c);
    if (!mine){ mine = newContract(c.title || "Hauling contract"); mine.mission = c.id; mine.rows = []; mine.from = rt.from; mine.open = true; cfg.contracts.push(mine); ch = true; }
    if (!mine.from && rt.from){ mine.from = rt.from; ch = true; }
    for (const g of c.cargo){
      const to = /\bsystem$/i.test(g.dest || "") && rt.to && !/\bsystem$/i.test(rt.to) ? rt.to : g.dest, scu = Math.max(0, (g.scu || 0) - (g.done || 0));
      const r = mine.rows.find(x => x.obj === g.obj) || mine.rows.find(x => !x.obj && x.cargo === g.commodity);
      if (!r){ mine.rows.push(newRow({obj: g.obj, cargo: g.commodity, to, scu})); ch = true; }
      else if (r.scu !== scu || r.obj !== g.obj || (!r.toSet && r.to !== to)){ Object.assign(r, {scu, obj: g.obj}, r.toSet ? {} : {to}); ch = true; }
    }
  }
  if (ch) persist();
  return ch;
}

/* ---------- views ---------- */
function iso(col, size){   // a small container picture for the contract cards
  const [w, l, h] = dims(size, 0), k = Math.min(9, 30 / Math.max(w * .6 + l * .92, 1)),
    p = (x, y, z) => [22 + (y * .92 - x * .6) * k - (l * .92 - w * .6) * k / 2, 22 + (x * .45 + y * .28) * k - z * .85 * k - (w * .45 + l * .28) * k / 2 + h * .42 * k].map(v => v.toFixed(1)).join(",");
  const sh = m => { const n = parseInt(col.slice(1), 16); return "#" + [n >> 16 & 255, n >> 8 & 255, n & 255].map(c => Math.min(255, Math.round(c * m)).toString(16).padStart(2, "0")).join(""); };
  return `<svg width="44" height="40" viewBox="0 0 44 40" aria-hidden="true"><polygon points="${[p(0, 0, h), p(w, 0, h), p(w, l, h), p(0, l, h)].join(" ")}" fill="${sh(1.05)}" stroke="#0a0f14"/>
    <polygon points="${[p(w, 0, h), p(w, l, h), p(w, l, 0), p(w, 0, 0)].join(" ")}" fill="${sh(.6)}" stroke="#0a0f14"/><polygon points="${[p(0, l, h), p(w, l, h), p(w, l, 0), p(0, l, 0)].join(" ")}" fill="${sh(.8)}" stroke="#0a0f14"/>
    <polyline points="${[p(w, .15, h / 2), p(w, l - .15, h / 2)].join(" ")}" fill="none" stroke="#0a0f14" stroke-width="2" stroke-opacity=".5"/></svg>`;
}
function view(){
  if (!App.desktop) return UIx.head("Cargo Planner", "Cargo planner") + UIx.empty("▦", "Needs the desktop app", "");
  let h = UIx.head("Cargo Planner", "Cargo planner");
  if (!GameCache.ready("cargo")){ M.err = null; M.data = null; GameCache.follow("cargo", here); return h + GameCache.lockHTML("cargo"); }
  load();
  if (M.err) return h + UIx.empty("⚠", "No cargo data", esc(M.err));
  if (!M.data) return h + UIx.loading("Loading cargo grids…");
  const S = curShip(); if (!S) return h + UIx.empty("▦", "No ships with cargo grids", "");
  if (cfg.ship !== S.id) cfg.ship = S.id;
  const L = placed(S), ships = shipList();
  if (window.ShipCards){
    const scu = new Map(ships.map(x => [x.id, x.scu]));
    h += ShipCards.picker("cargo", {cur: S.id, curName: S.name, allow: new Map(ships.map(x => [x.id, x.name])), note: id => `<b>${fmtNum(scu.get(id))}</b> SCU of grids`,
      onPick: id => { cfg.ship = id; UI.sel = null; persist(); }, placeholder: "Search ships with cargo grids  ( / )"});
    if (ShipCards.isOpen("cargo")) return h;
  }
  const loadScu = L.reduce((a, b) => a + b.size, 0), big = shipMax(S);
  const sel = L.find(b => b.k === UI.sel) || null, hotC = M.drag ? M.drag.cid : sel?.cid || null;
  const toLoad = cfg.contracts.some(c => c.rows.some(r => { const sp = split(+r.scu || 0, conMax(c, S), c.off || []); return Object.entries(sp.boxes).some(([s, n]) => +s <= big && L.filter(b => b.row === r.id && b.size === +s).length < n); }));
  h += `<div class="cg-bar panel">
      <div class="cg-f"><span class="lbl">Ship</span><div class="cg-val cg-shipname">${esc(S.name)} <span class="muted">· ${fmtNum(S.scu)} SCU</span></div></div>
      <div class="cg-tot"><span class="lbl">Largest SCU container</span><div class="cg-val"><b>${big}</b> SCU</div></div>
      <div class="cg-tot cg-load"><span class="lbl">Loaded</span><div class="cg-val"><b>${fmtNum(loadScu)}</b> / ${fmtNum(S.scu)} SCU</div>${UIx.pctBar(S.scu ? loadScu / S.scu * 100 : 0)}</div>
      <div class="sp"></div>
      ${App.byId.starmap?.showTrip && cfg.contracts.some(c => c.from || c.rows.some(r => (r.to || "").trim())) ? `<button class="btn ghost sm" data-cg="map">Show on Star Map</button>` : ""}
      ${toLoad ? `<button class="btn ghost sm" data-cg="load">Load all</button>` : ""}${L.length ? `<button class="btn ghost sm" data-cg="unload">${isArmed("unload") ? "Confirm unload" : "Unload all"}</button>` : ""}
      <button class="btn sm" data-cg="addc">Add custom haul</button>
    </div>`;
  const legend = cfg.contracts.filter(c => L.some(b => b.cid === c.id));
  const sc = sel && conOf(sel.cid), sr = sel && rowOf(sel.cid, sel.row);
  h += `<div class="cg-wrap"><div class="cg-left">
      ${cfg.contracts.length ? cfg.contracts.map((c, ci) => contractH(c, ci, S, L, hotC)).join("") : `<div class="panel cg2-none">No contracts</div>`}</div>
    <div class="cg-right">
      <div class="panel cg-3d"><div class="cg-3dhead"><div class="lbl">${esc(S.name)}</div><div class="sp"></div>${["grid", "34", "top", "side", "rear"].map(v => `<button class="btn ghost xs" data-cgcam="${v}">${{grid: "Grids", "34": "Ship", top: "Top", side: "Side", rear: "Aft"}[v]}</button>`).join("")}</div>
        <div class="cg-stage" id="cgStage"><span class="of-3dbusy ${M.viewer && M.viewerFor === S.id ? "" : "on"}"><span class="spin"></span></span><div class="cg-tip" id="cgTip"></div></div>
        <div class="cg2-sel">${sel && sc && sr ? `<i class="cg2-sw" style="background:${colOf(sc.id)}"></i><div class="cg2-st"><b>${sel.size} SCU · ${esc(sr.cargo || "Cargo")}</b><span class="muted">${[sc.from && sr.to && (sc.name || "").includes(sc.from) ? "" : esc(sc.name || (sc.mission ? "" : conName(sc))), sc.from || sr.to ? `${esc(sc.from || "?")} → ${esc(sr.to || "?")}` : ""].filter(Boolean).join(" · ")}</span></div>
            <button class="btn ghost sm" data-cg="turn">Turn</button><button class="btn ghost sm" data-cg="remove">Remove</button>`
          : `<div class="cg2-leg">${legend.map(c => `<span><i class="cg2-sw" style="background:${colOf(c.id)}"></i>${esc(conName(c))}</span>`).join("")}</div>`}</div>
      </div>
      <div class="panel cg-grids"><div class="lbl">Cargo grids · ${S.grids.length}</div>${/^MISC_Hull_[AC]/.test(S.id) ? `<p class="hint" style="margin:6px 0">The Hull ${S.id.slice(10, 11)}'s grids sit on folding struts that are stored folded in the game files, so their places on the model are approximate. Sizes and what fits are exact.</p>` : ""}${S.grids.map((g, gi) => { const cap = g.cells[0] * g.cells[1] * g.cells[2], used = L.filter(b => b.gi === gi).reduce((a, b) => a + b.size, 0);
        return `<div class="cg-grid"><span>${esc(gridName(g.port))}</span><span class="muted">${g.cells.join("×")} · up to ${maxBox(g)} SCU</span><b>${fmtNum(used)}/${fmtNum(cap)}</b>${UIx.pctBar(used / cap * 100)}</div>`; }).join("")}</div>
    </div></div>`;
  setTimeout(() => { mount(S); if (UI.pk){ const q = document.querySelector("[data-cgpkq]"); if (q && document.activeElement !== q){ q.focus(); q.setSelectionRange(q.value.length, q.value.length); filterPick(q.value); } } }, 0);
  return h;
}
function contractH(c, ci, S, L, hotC){
  const col = colOf(c.id), hot = c.id === hotC, open = c.open || hot, max = conMax(c, S), live = !!c.mission, big = shipMax(S);
  const scu = c.rows.reduce((a, r) => a + (+r.scu || 0), 0), loaded = L.filter(b => b.cid === c.id).reduce((a, b) => a + b.size, 0);
  const drops = [...new Set(c.rows.map(r => (r.to || "").trim()).filter(Boolean))], multi = live && drops.length > 1;
  return `<div class="panel cg2-con ${hot ? "hot" : ""}" style="--cc:${col}">
    <div class="cg2-ch" data-cgfold="${ci}"><i class="cg2-sw" style="background:${col}"></i>
      <div class="cg2-ct"><div class="cg2-tt">${live ? `<b>${esc(c.name || "Hauling contract")}</b>`
          : `<input class="inp cg-name" placeholder="Custom haul ${ci + 1}" value="${esc(c.name)}" data-cgcname="${ci}" data-fkey="cgn${c.id}">`}<span class="muted">${fmtNum(loaded)}/${fmtNum(scu)} SCU</span>${loaded < scu ? `<button class="btn ghost xs" data-cgauto="${ci}">AutoLoad</button>` : ""}${loaded ? `<button class="btn ghost xs" data-cgunl="${ci}">Unload</button>` : ""}</div>
        <div class="cg2-rt"><b class="pk">PICK UP</b><span>${esc(c.from || "—")}</span><b class="dl">DELIVER</b><span>${drops.length ? drops.map(esc).join(", ") : "—"}</span></div>
        ${M.cmsg?.cid === c.id ? `<div class="cg-warn cg2-msg">${esc(M.cmsg.text)}</div>` : ""}</div>
      <i class="fold-i cg2-fi ${open ? "" : "shut"}">▾</i></div>
    ${open ? `<div class="cg2-body">
      <div class="cg2-route"><label class="cg2-f"><span class="lbl">Pick up</span>${pickH(`from:${ci}`, c.from, "Pick-up")}</label>
        ${multi ? "" : `<label class="cg2-f"><span class="lbl">Drop-off</span>${pickH(`to:${ci}`, drops[0] || "", "Drop-off")}</label>`}</div>
      ${c.rows.map((r, ri) => { const sp = split(+r.scu || 0, max, c.off || []), sizes = Object.keys(sp.boxes).map(Number).sort((a, b) => b - a);
        return `<div class="cg2-row">
          ${live ? `<div class="cg2-rh"><b>${esc(r.cargo || "Cargo")}</b><span class="muted">${fmtNum(+r.scu || 0)} SCU</span>${multi ? pickH(`to:${ci}:${ri}`, r.to, "Drop-off") : ""}</div>`
            : `<div class="cg2-ed">${pickH(`cargo:${ci}:${ri}`, r.cargo, "Cargo")}<input class="inp num" value="${r.scu || ""}" placeholder="SCU" inputmode="numeric" data-cgr="${ci}:${ri}:scu" data-fkey="cg${r.id}s"><button class="btn ghost xs cg2-x" data-cgrdel="${ci}:${ri}" title="Remove cargo">✕</button></div>`}
          <div class="cg2-tiles">${sizes.map(s => { const n = sp.boxes[s], left = n - L.filter(b => b.row === r.id && b.size === s).length, toobig = s > big, can = left > 0 && !toobig;
            return `<div class="cg2-tile ${can ? "" : "done"} ${toobig ? "bad" : ""}" ${can ? `data-cgtile="${esc(c.id)}|${esc(r.id)}|${s}"` : ""}>${iso(col, s)}<span><b>${s} SCU</b><small>${toobig ? "Too big" : left > 0 ? `${left} of ${n}` : `${n} loaded`}</small></span></div>`; }).join("")}
            ${sp.left ? `<span class="cg-warn">+${sp.left} SCU left over</span>` : ""}</div>
        </div>`; }).join("")}
      <div class="cg2-foot"><label class="cg2-f"><span class="lbl">Largest SCU container</span><select class="inp" data-cgmax="${ci}"><option value="0" ${c.max ? "" : "selected"}>${big} SCU</option>${SIZES.filter(s => s !== big).slice().reverse().map(s => `<option value="${s}" ${c.max === s ? "selected" : ""}>${s} SCU</option>`).join("")}</select></label>
        <div class="sp"></div>${live ? "" : `<button class="btn ghost xs" data-cgradd="${ci}">+ Cargo</button>`}<button class="btn ghost xs" data-cgdel="${ci}">${isArmed("del" + c.id) ? "Confirm remove" : "Remove haul"}</button></div>
    </div>` : ""}
  </div>`;
}

/* ---------- pickers: places by system, and the game's cargo; type to narrow the list, or keep what you typed ---------- */
const SYSN = [["stanton", "Stanton"], ["pyro", "Pyro"], ["nyx", "Nyx"]];
const PLACE_TYPES = /^(Outpost|Manmade|Manmade_VisibleOnInteraction|LandingZone)$/;
function lists(){
  if (M.lists || M.listsLoading || !App.desktop) return M.lists;
  M.listsLoading = true;
  Promise.all([fetch(m3url("item/starmap.json.gz")).then(r => r.ok ? r.json() : null).catch(() => null), fetch(m3url("item/crates.all.json.gz")).then(r => r.ok ? r.json() : null).catch(() => null)])
    .then(([sm, cr]) => {
      const places = [];
      for (const [k, sys] of SYSN){ const d = sm?.[k]; if (!d) continue; const body = new Map((d.bodies || []).map(b => [b.id, b.name]));
        const L = (d.places || []).filter(p => PLACE_TYPES.test(p.type || "") && !/^Comm Array/.test(p.name)).map(p => ({v: p.name, sub: body.get(p.body) || ""})).sort((a, b) => a.v.replace(/^\W+/, "").localeCompare(b.v.replace(/^\W+/, "")));
        if (L.length) places.push({g: sys, items: L}); }
      M.lists = {places, cargo: [{g: "", items: (cr?.cargo || []).map(v => ({v}))}]};
    }).finally(() => { M.listsLoading = false; if (here() && UI.pk) App.render(); });
  return null;
}
function pickH(key, val, ph){
  const open = UI.pk === key;
  let pop = "";
  if (open){
    const L = lists(), groups = key.startsWith("cargo") ? L?.cargo : L?.places;
    pop = `<div class="cg2-pop"><input class="inp" placeholder="Search" data-cgpkq value="${esc(UI.pkq || "")}" autocomplete="off">
      <div class="cg2-pl">${!groups ? `<div class="cg2-pe muted">Loading…</div>` : groups.map(gr => `${gr.g ? `<div class="cg2-pg">${UIx.sys(gr.g)}</div>` : ""}${gr.items.map(it => `<div class="cg2-po" data-cgpkv="${esc(it.v)}" data-q="${esc((it.v + " " + (it.sub || "") + " " + gr.g).toLowerCase())}">${esc(it.v)}${it.sub ? `<span class="muted">${esc(it.sub)}</span>` : ""}</div>`).join("")}`).join("")}
        <div class="cg2-po cg2-own" data-cgpkown hidden></div></div></div>`;
  }
  return `<div class="cg2-pk ${open ? "open" : ""}" data-cgpk="${esc(key)}"><button type="button" class="inp cg2-pkb ${val ? "" : "ph"}" data-cgpkopen="${esc(key)}"><span>${esc(val || ph)}</span><i>▾</i></button>${pop}</div>`;
}
function filterPick(q){
  const pop = document.querySelector(".cg2-pop"); if (!pop) return;
  q = q.trim().toLowerCase(); let first = null, exact = false;
  for (const o of pop.querySelectorAll("[data-cgpkv]")){ const on = !q || o.dataset.q.includes(q); o.hidden = !on; if (on && !first) first = o; if (o.dataset.cgpkv.toLowerCase() === q) exact = true; }
  for (const g of pop.querySelectorAll(".cg2-pg")){ let n = g.nextElementSibling, any = false; while (n && !n.classList.contains("cg2-pg")){ if (n.dataset.cgpkv && !n.hidden) any = true; n = n.nextElementSibling; } g.hidden = !any; }
  const own = pop.querySelector("[data-cgpkown]"); if (own){ own.hidden = !q || exact; own.textContent = `Use "${q ? pop.querySelector("[data-cgpkq]").value.trim() : ""}"`; }
  pop.querySelectorAll(".cg2-po.hi").forEach(o => o.classList.remove("hi")); (first || (own && !own.hidden ? own : null))?.classList.add("hi");
}
function setPick(key, v){
  const [k, a, b] = key.split(":"), c = cfg.contracts[+a]; if (!c) return;
  v = String(v || "").trim();
  if (k === "from") c.from = v;
  else if (k === "to" && b === undefined){ c.to = v; for (const r of c.rows){ r.to = v; r.toSet = true; } }
  else if (k === "to"){ const r = c.rows[+b]; if (r){ r.to = v; r.toSet = true; } }
  else if (k === "cargo"){ const r = c.rows[+b]; if (r) r.cargo = v; }
  UI.pk = null; persist(); App.render();
}
function viewAbout(){
  return UIx.head("Cargo Planner", "Data Source") + `<div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Each ship's cargo grids, their size, the largest container each one takes and the containers themselves come from your game files. Hauling contracts are read from the game's Game.log while Ether Link runs.</p>
    <p class="hint">Inspired by the Star Citizen Cargo Visualizer (<a href="https://sc-cargovisualizer.space">sc-cargovisualizer.space</a>).</p></div>`;
}

/* ---------- 3D ---------- */
function boxesFor(S, skip){
  const L = placed(S);
  return S.grids.map((g, gi) => ({m: g.m, cells: g.cells, boxes: L.filter(b => b.gi === gi && b.k !== skip).map(b => { const [w, d, h] = dims(b.size, b.rot), c = conOf(b.cid), r = rowOf(b.cid, b.row);
    return {x: b.x, y: b.y, z: b.z, w, d, h, scu: b.size, color: colOf(b.cid), key: b.cid, id: b.k, label: `${b.size} SCU · ${r?.cargo || "Cargo"}${r?.to ? " → " + r.to : ""}`}; })}));
}
function send(S, skip){
  const v = M.viewer; if (!v) return;
  v.setCargo(boxesFor(S, skip));
  const sel = placed(S).find(b => b.k === UI.sel);
  v.setCargoSel(sel ? sel.k : null, M.drag ? M.drag.cid : sel ? sel.cid : null);
}
async function mount(S){
  const slot = document.getElementById("cgStage"); if (!slot) return;
  if (!M.host){ M.host = document.createElement("div"); M.host.className = "m3d-host"; M.host.addEventListener("pointerdown", hostDown, true); M.host.addEventListener("wheel", wheel, {capture: true, passive: false}); }
  if (M.host.parentNode !== slot) slot.prepend(M.host);
  if (M.viewer && M.viewerFor !== S.id){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; }
  if (!M.viewer){
    if (M.vloading) return; M.vloading = true;
    try { const mod = await import("/js/m3d/viewer.js");
      const v = await mod.createShipViewer(M.host, S.id, {pins: false, view: "34", onCargo: tip, holoOnly: true});
      if (!here() || curShip()?.id !== S.id){ v.dispose(); M.vloading = false; if (here()) App.render(); return; }
      M.viewer = v; M.viewerFor = S.id; v.setHolo("xray", 0x24507a, .22); M.framed = false; }
    catch(e){ slot.insertAdjacentHTML("afterbegin", `<div class="note-box bad">${esc(e.message || e)}</div>`); }
    M.vloading = false;
  }
  if (!M.viewer) return;
  send(S, M.drag?.k);
  if (!M.framed) M.framed = M.viewer.frameCargo();
  document.querySelector("#cgStage .of-3dbusy")?.classList.remove("on");
}
function tip(b, x, y){
  const t = document.getElementById("cgTip"); if (!t) return;
  if (!b || M.drag){ t.style.display = "none"; return; }
  t.textContent = b.label; t.style.display = "block"; t.style.transform = `translate(${x + 14}px,${y + 10}px)`;
}
function drop(){ endDrag(true); if (M.viewer){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; } }

/* ---------- drag and drop ---------- */
function chip(text, ok){
  let c = document.getElementById("cgChip");
  if (!text){ if (c) c.style.display = "none"; return; }
  if (!c){ c = document.createElement("div"); c.id = "cgChip"; document.body.appendChild(c); }
  c.textContent = text; c.className = "cg2-chip" + (ok === true ? " ok" : ok === false ? " bad" : "");
  c.style.display = "block"; if (M.ptr) c.style.transform = `translate(${M.ptr[0] + 16}px,${M.ptr[1] - 34}px)`;
}
function hover(){
  const S = curShip(), d = M.drag, v = M.viewer; if (!S || !d || !v || !M.ptr) return null;
  const f = v.cargoFloor(M.ptr[0], M.ptr[1]); if (!f) return null;
  const L = placed(S), order = d.manual ? [d.rot] : rots(S, f.gi, d.size);
  let first = null;
  for (const rt of order){ const [w, dd, hh] = dims(d.size, rt), x = Math.round(f.fx - w / 2), y = Math.round(f.fy - dd / 2), r = fit(S, f.gi, x, y, d.size, rt, L, d.k);
    const hv = {gi: f.gi, x, y, z: r.z || 0, w, d: dd, h: hh, ok: r.ok, why: r.why || "", rot: rt}; if (r.ok) return hv; first ||= hv; }
  return first;
}
function track(){
  const d = M.drag; if (!d) return;
  const hv = M.hov = hover();
  if (hv && !d.manual) d.rot = hv.rot;
  M.viewer?.setCargoGhost(hv ? {gi: hv.gi, x: hv.x, y: hv.y, z: hv.z, w: hv.w, d: hv.d, h: hv.h, ok: hv.ok} : null);
  chip(hv ? (hv.ok ? (hv.z ? "Stacks here" : "Fits here") : hv.why) : `${d.size} SCU`, hv ? hv.ok : undefined);
}
function startDrag(d, e){
  M.drag = Object.assign({rot: 0, manual: false}, d); M.ptr = [e.clientX, e.clientY]; UI.sel = null;
  M.viewer?.orbit(false); document.body.classList.add("cg2-dragging");
  const S = curShip(); if (S) send(S, d.k);
  track();
}
function endDrag(cancel){
  if (!M.drag && !M.press) return;
  M.drag = null; M.press = null; M.hov = null; chip(""); document.body.classList.remove("cg2-dragging");
  M.viewer?.setCargoGhost(null); M.viewer?.orbit(true);
  if (cancel){ const S = curShip(); if (S && M.viewer) send(S); }
}
function hostDown(e){
  if (e.button !== 0 || !M.viewer || M.drag) return;
  const k = M.viewer.cargoAt(e.clientX, e.clientY); if (k == null) return;
  e.stopPropagation(); e.preventDefault(); M.viewer.orbit(false);
  M.press = {k, x: e.clientX, y: e.clientY};
}
function wheel(e){ if (!M.drag) return; e.preventDefault(); e.stopPropagation(); turnDrag(); }
function turnDrag(){ const d = M.drag; if (!d) return; d.rot = d.rot ? 0 : 1; d.manual = true; track(); }
document.addEventListener("pointerdown", e => {
  if (!here() || e.button !== 0) return;
  const t = e.target.closest?.("[data-cgtile]"); if (!t) return;
  e.preventDefault(); const [cid, row, size] = t.dataset.cgtile.split("|");
  startDrag({cid, row, size: +size, k: null}, e);
});
document.addEventListener("pointermove", e => {
  if (!here()) return;
  M.ptr = [e.clientX, e.clientY];
  if (M.press && !M.drag){
    if (Math.hypot(e.clientX - M.press.x, e.clientY - M.press.y) < 5) return;
    const S = curShip(), L = S ? placed(S) : [], b = L.find(x => x.k === M.press.k); M.press = null;
    if (!b){ M.viewer?.orbit(true); return; }
    if (under(b, L)){ M.viewer?.orbit(true); App.toast("Move the containers on top first", true); return; }
    startDrag({cid: b.cid, row: b.row, size: b.size, k: b.k, rot: b.rot}, e); return;
  }
  if (M.drag) track();
});
document.addEventListener("pointerup", () => {
  if (!here()) return;
  const S = curShip();
  if (M.press && !M.drag){ const k = M.press.k; M.press = null; M.viewer?.orbit(true);
    const b = S && placed(S).find(x => x.k === k); UI.sel = UI.sel === k ? null : k; const c = b && conOf(b.cid); if (c && UI.sel != null) c.open = true;
    return App.render(); }
  if (!M.drag || !S) return;
  const d = M.drag, hv = M.hov, L = placed(S);
  if (hv && hv.ok){
    const b = d.k ? L.find(x => x.k === d.k) : null;
    if (b) Object.assign(b, {gi: hv.gi, x: hv.x, y: hv.y, z: hv.z, rot: hv.rot});
    else L.push({k: nextK(L), cid: d.cid, row: d.row, size: d.size, gi: hv.gi, x: hv.x, y: hv.y, z: hv.z, rot: hv.rot});
    UI.sel = b ? b.k : L[L.length - 1].k; persist();
  }
  endDrag(false); App.render();
});
document.addEventListener("input", e => { if (here() && e.target.matches?.("[data-cgpkq]")){ UI.pkq = e.target.value; filterPick(e.target.value); } });
document.addEventListener("keydown", e => {
  if (!here()) return;
  if (e.target.matches?.("[data-cgpkq]")){   // the picker's search box: arrows move, Enter takes, Esc shuts
    const pop = document.querySelector(".cg2-pop"), opts = [...(pop?.querySelectorAll(".cg2-po") || [])].filter(o => !o.hidden), cur = opts.findIndex(o => o.classList.contains("hi"));
    if (e.key === "Escape"){ e.preventDefault(); UI.pk = null; App.render(); }
    else if (e.key === "Enter"){ e.preventDefault(); const o = opts[cur]; if (o?.dataset.cgpkv !== undefined) setPick(UI.pk, o.dataset.cgpkv); else setPick(UI.pk, e.target.value); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); if (!opts.length) return; const n = opts[(cur + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length];
      opts.forEach(o => o.classList.remove("hi")); n.classList.add("hi"); n.scrollIntoView({block: "nearest"}); }
    return;
  }
  if (e.target.matches?.("input,select,textarea")) return;
  if (e.key === "Escape" && (M.drag || M.press)){ endDrag(true); App.render(); }
  else if ((e.key === "r" || e.key === "R") && M.drag){ e.preventDefault(); turnDrag(); }
  else if ((e.key === "r" || e.key === "R") && UI.sel != null){ e.preventDefault(); turnSel(); }
  else if (e.key === "Delete" && UI.sel != null){ e.preventDefault(); removeSel(); }
});
function turnSel(){
  const S = curShip(), L = S ? placed(S) : [], b = L.find(x => x.k === UI.sel); if (!b) return;
  if (under(b, L)) return App.toast("Move the containers on top first", true);
  const nr = b.rot ? 0 : 1, [w0, d0] = dims(b.size, b.rot), [w1, d1] = dims(b.size, nr);
  /* turn about its middle, nudged back onto the grid if it can be */
  const g = S.grids[b.gi], cx = b.x + w0 / 2, cy = b.y + d0 / 2;
  for (const [x, y] of [[Math.round(cx - w1 / 2), Math.round(cy - d1 / 2)], [b.x, b.y]]){
    const nx = Math.max(0, Math.min(g.cells[0] - w1, x)), ny = Math.max(0, Math.min(g.cells[1] - d1, y)), f = fit(S, b.gi, nx, ny, b.size, nr, L, b.k);
    if (f.ok){ Object.assign(b, {x: nx, y: ny, z: f.z, rot: nr}); persist(); return App.render(); }
  }
  App.toast("No room to turn it here", true);
}
function removeSel(){
  const S = curShip(), L = S ? placed(S) : [], b = L.find(x => x.k === UI.sel); if (!b) return;
  if (under(b, L)) return App.toast("Move the containers on top first", true);
  cfg.loads[S.id] = L.filter(x => x.k !== b.k); UI.sel = null; persist(); App.render();
}

/* ---------- game log ---------- */
let glTimer = null;
function pollLog(){
  if (!App.desktop) return;
  App.api("/api/gamelog", {json: {enabled: true, user: "cargo"}}).catch(() => {});
  clearInterval(glTimer);
  const tick = () => { if (!here()) return; App.api("/api/gamelog").then(r => { const k = JSON.stringify(r?.state?.contracts || r?.contracts || []);
    if (k !== M.glKey){ M.glKey = k; M.gl = r; if (syncLive() && !M.drag && !document.activeElement?.matches?.("input,select")) App.render(); } }).catch(() => {}); };
  tick(); glTimer = setInterval(tick, 4000);
}
/* Missions → "Plan the cargo": a contract with its hauling orders (the game picks the exact SCU between min and max) */
function fromMission(m){
  const con = newContract(m.title || "Hauling contract");
  if (SIZES.includes(+m.maxBox)){ con.max = +m.maxBox; con.maxSet = true; }   // the contract's largest container, from its text
  con.rows = (m.orders || []).filter(o => o.min_scu != null).map(o => newRow({cargo: o.name || "", scu: +(o.max_scu || o.min_scu) || 0}));
  if (!con.rows.length) con.rows = [newRow()];
  cfg.contracts.push(con); persist();
  App.switchTo("cargo"); App.render(); App.toast("Added to the cargo planner");
}

/* ---------- events ---------- */
const reRender = debounce(() => App.render(), 350);
function onClick(e){
  const t = e.target, q = s => t.closest(s);
  let el;
  if (q("[data-cgtile]")) return;
  if ((el = q("[data-cgpkopen]"))){ UI.pk = UI.pk === el.dataset.cgpkopen ? null : el.dataset.cgpkopen; UI.pkq = ""; if (UI.pk) lists(); return App.render(); }
  if ((el = q("[data-cgpkv]"))) return setPick(UI.pk, el.dataset.cgpkv);
  if (q("[data-cgpkown]")) return setPick(UI.pk, document.querySelector("[data-cgpkq]")?.value);
  if (UI.pk && !q(".cg2-pop")){ UI.pk = null; App.render(); }
  if ((el = q("[data-cg]"))){ const a = el.dataset.cg, S = curShip();
    if (a === "addc"){ cfg.contracts.push(newContract()); persist(); return App.render(); }
    if (a === "load" && S){ loadAll(S); return App.render(); }
    if (a === "unload" && S){ if (!armed("unload", e)) return; cfg.loads[S.id] = []; UI.sel = null; persist(); return App.render(); }
    if (a === "turn") return turnSel();
    if (a === "remove") return removeSel();
    if (a === "map"){   // each contract's pick-up, then the drop-offs
      const stops = [], add = (name, tag, note, group) => { name = (name || "").trim(); if (!name) return;
        const same = stops.find(x => x.names[0].toLowerCase() === name.toLowerCase() && x.tag === tag);
        if (same){ if (note && !same.note.includes(note)) same.note += " · " + note; return; }
        stops.push({names: [name], tag, note: note || "", group}); };
      for (const c of cfg.contracts) add(c.from, "pick", c.rows.map(r => [r.cargo, r.scu ? r.scu + " SCU" : ""].filter(Boolean).join(" ")).filter(Boolean).join(", "), c.id);
      for (const c of cfg.contracts) for (const r of c.rows) add(r.to, "drop", [r.cargo, r.scu ? r.scu + " SCU" : ""].filter(Boolean).join(" "), c.id);
      return App.byId.starmap.showTrip({title: "Cargo route", src: "cargo", stops}); } }
  if ((el = q("[data-cgauto]"))){ const S = curShip(); return S && autoLoad(S, cfg.contracts[+el.dataset.cgauto]); }
  if ((el = q("[data-cgunl]"))){ const S = curShip(); return S && unloadCon(S, cfg.contracts[+el.dataset.cgunl]); }
  if ((el = q("[data-cgfold]"))){ if (q("input,select,button")) return; const c = cfg.contracts[+el.dataset.cgfold]; c.open = !c.open;
    if (!c.open && conOf(placed(curShip()).find(b => b.k === UI.sel)?.cid) === c) UI.sel = null; persist(); return App.render(); }
  if ((el = q("[data-cgdel]"))){ const c = cfg.contracts[+el.dataset.cgdel]; if (!armed("del" + c.id, e)) return;
    if (c.mission) cfg.gone = [...(cfg.gone || []), c.mission].slice(-50);   // a live contract you remove stays out
    cfg.contracts.splice(+el.dataset.cgdel, 1); UI.sel = null; persist(); return App.render(); }
  if ((el = q("[data-cgradd]"))){ const c = cfg.contracts[+el.dataset.cgradd]; c.rows.push(newRow({to: c.to || ""})); c.open = true; persist(); return App.render(); }
  if ((el = q("[data-cgrdel]"))){ const [ci, ri] = el.dataset.cgrdel.split(":").map(Number); const c = cfg.contracts[ci]; c.rows.splice(ri, 1); if (!c.rows.length) c.rows.push(newRow()); persist(); return App.render(); }
  if ((el = q("[data-cgcam]"))){ const v = el.dataset.cgcam; if (!M.viewer) return; if (v === "grid"){ M.viewer.setView("34"); return M.viewer.frameCargo(); } return M.viewer.setView(v); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.cgr !== undefined){ const [ci, ri, k] = t.dataset.cgr.split(":"); const r = cfg.contracts[+ci].rows[+ri];
    if (k === "to") r.toSet = true;
    r[k] = k === "scu" ? Math.min(9999, Math.max(0, Math.floor(+String(t.value).replace(/[^\d]/g, "") || 0))) : t.value; persist(); reRender(); }
  if (t.dataset.cgcname !== undefined){ cfg.contracts[+t.dataset.cgcname].name = t.value; persist(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.cgmax !== undefined){ const c = cfg.contracts[+t.dataset.cgmax]; c.max = +t.value; c.maxSet = !!c.max; persist(); App.render(); }
}

App.register({
  id: "cargo", name: "Cargo Planner", tagline: "Hauling loads", icon: "▦", theme: "cargo", rgb: "255,138,61",
  desc: "Your hauling contracts and their containers, dragged into your ship's real cargo grids in 3D.",
  ui: UI, init,
  nav: () => [["Hauling"], ["plan", "▦", "Cargo planner"], ["About"], ["about", "ⓘ", "Data Source"]],
  render: () => { if (UI.view === "about"){ drop(); return viewAbout(); } if (App.desktop && !glTimer) pollLog(); return view(); },
  leave: () => { drop(); clearInterval(glTimer); glTimer = null; },
  onClick, onInput, onChange,
  focusSearch: () => window.ShipCards ? ShipCards.open("cargo") : null,
  sideFoot: () => "DATA · GAME FILES · GAME.LOG",
  fromMission,
});
})();

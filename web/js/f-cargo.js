/* Cargo planner (Trade & industry): turn hauling contracts into freight boxes, pack them into your ship's real cargo grids,
   and see the load in 3D on the ship.
   - Grids come from the game files (m3d-proto pull_cargo.py + cargo_place.py → item/cargo.json.gz): every cargo grid on the
     ship's default loadout, its inside size in SCU cells, the biggest box it takes, and where it sits on the hull.
   - Each delivery is split into the biggest box its contract allows, then the next size down, as the game hands them out.
   - Boxes are packed stop by stop: the last drop-off goes in first, deepest from the loading door, so the first stop's cargo
     is nearest the door. Boxes sit on the grid floor or wholly on other boxes.
   - Accepted hauling contracts are read from Game.log ("Deliver 0/296 SCU of … to …") and can be added with one click;
     Missions can send a hauling contract here too.
   Idea credit: Star Citizen Cargo Visualizer by jhurrell (sc-cargovisualizer.space). This is our own code and data. */
(() => {
const UI = {view: "plan", hover: null, focus: [], pick: false, q: ""};
const M = {data: null, names: null, err: "", viewer: null, viewerFor: "", host: null, loading: false, gl: null, glAt: 0};
let cfg;
const here = () => App.cur?.id === "cargo";
const persist = () => App.saveSettings();
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const uid = () => Math.random().toString(36).slice(2, 9);
const PAL = ["#ff8a3d", "#3ec7ff", "#b6f35a", "#ff5fa2", "#ffd84a", "#9b7bff", "#3fe0b0", "#ff6b5a"], OTHER = "#7d8590";
const SIZES = [32, 24, 16, 8, 4, 2, 1];

function init(){
  cfg = App.sec("cargo");
  cfg.contracts = Array.isArray(cfg.contracts) && cfg.contracts.length ? cfg.contracts : [newContract()];
  cfg.color = cfg.color || "to"; cfg.door = cfg.door || "aft";
}
function newContract(name = ""){ return {id: uid(), name, max: 32, off: [], open: true, rows: [newRow()]}; }
function newRow(o = {}){ return Object.assign({id: uid(), cargo: "", from: "", to: "", scu: 0}, o); }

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

/* ---------- boxes and packing ---------- */
const BOX = () => Object.fromEntries((M.data?.boxes || []).map(b => [b.scu, b.cells]));
function split(scu, c){
  const out = {}; let rest = scu;
  for (const s of SIZES){ if (s > c.max || (c.off || []).includes(s)) continue; const n = Math.floor(rest / s); if (n){ out[s] = n; rest -= n * s; } }
  return {boxes: out, left: rest};
}
/* ways a box may sit: freight keeps its long side level, so only the footprint turns */
function poses([w, d, h]){ const p = [[w, d, h], [d, w, h]]; return p[0].join() === p[1].join() ? [p[0]] : p; }
const fitsMax = (p, g) => { const mx = g.max || g.cells; return (p[0] <= mx[0] && p[1] <= mx[1] || p[0] <= mx[1] && p[1] <= mx[0]) && p[2] <= mx[2]; };

function pack(ship){
  const B = BOX(), grids = ship.grids.map((g, i) => ({i, g, occ: new Uint8Array(g.cells[0] * g.cells[1] * g.cells[2]), boxes: [],
    /* which way along the grid's own y is "away from the door": its y axis in ship space vs the ship's nose */
    far: (g.m[5] >= 0) === (cfg.door === "aft") ? 1 : -1, depth: g.m[13] * (cfg.door === "aft" ? 1 : -1)}));
  grids.sort((a, b) => b.depth - a.depth);                      // deepest grids first
  const stops = [], rows = [];
  cfg.contracts.forEach((c, ci) => c.rows.forEach((r, ri) => { if (!(r.scu > 0)) return;
    const k = (r.to || "").trim().toLowerCase() || "—"; if (!stops.includes(k)) stops.push(k);
    rows.push({c, r, ci, ri, stop: stops.indexOf(k), ...split(r.scu, c), placed: 0, unfit: {}}); }));
  const order = rows.slice().sort((a, b) => b.stop - a.stop || a.ci - b.ci || a.ri - b.ri);   // last stop loads first
  for (const row of order){
    for (const s of SIZES){
      const n = row.boxes[s] || 0; if (!n || !B[s]) continue;
      for (let k = 0; k < n; k++){
        let ok = false;
        for (const G of grids){ if (place(G, B[s], s, row)){ ok = true; break; } }
        if (ok) row.placed += s; else row.unfit[s] = (row.unfit[s] || 0) + 1;
      }
    }
  }
  return {grids: grids.sort((a, b) => a.i - b.i), rows, stops};
}
function place(G, cells, scu, row){
  const [X, Y, Z] = G.g.cells, at = (x, y, z) => (z * Y + y) * X + x;
  for (const p of poses(cells)){
    if (!fitsMax(p, G.g)) continue;
    const [w, d, h] = p; if (w > X || d > Y || h > Z) continue;
    /* sweep from the far end toward the door: y first, then up the stack, then across */
    for (let yi = 0; yi <= Y - d; yi++){
      const y = G.far > 0 ? Y - d - yi : yi;
      for (let z = 0; z <= Z - h; z++) for (let x = 0; x <= X - w; x++){
        let free = true;
        for (let a = 0; a < w && free; a++) for (let b = 0; b < d && free; b++) for (let c = 0; c < h && free; c++) if (G.occ[at(x + a, y + b, z + c)]) free = false;
        if (!free) continue;
        if (z > 0){ let held = true; for (let a = 0; a < w && held; a++) for (let b = 0; b < d && held; b++) if (!G.occ[at(x + a, y + b, z - 1)]) held = false; if (!held) continue; }
        for (let a = 0; a < w; a++) for (let b = 0; b < d; b++) for (let c = 0; c < h; c++) G.occ[at(x + a, y + b, z + c)] = 1;
        G.boxes.push({x, y, z, w, d, h, scu, row}); return true;
      }
    }
  }
  return false;
}

/* ---------- colours ---------- */
function colorKey(row){
  const r = row.r;
  if (cfg.color === "from") return "f:" + ((r.from || "").trim().toLowerCase() || "—");
  if (cfg.color === "row") return "r:" + r.id;
  return "t:" + ((r.to || "").trim().toLowerCase() || "—");
}
function colorLabel(row){
  const r = row.r;
  if (cfg.color === "from") return r.from || "No pick-up";
  if (cfg.color === "row") return `${r.cargo || "Cargo"}${r.to ? " → " + r.to : ""}`;
  return r.to || "No drop-off";
}
function legendOf(P){
  const keys = [];
  for (const row of P.rows) if (row.placed || Object.keys(row.unfit).length){ const k = colorKey(row); if (!keys.some(x => x.k === k)) keys.push({k, label: colorLabel(row), scu: 0}); }
  for (const row of P.rows){ const e = keys.find(x => x.k === colorKey(row)); if (e) e.scu += row.placed; }
  keys.forEach((e, i) => e.color = i < PAL.length ? PAL[i] : OTHER);
  return keys;
}

/* ---------- views ---------- */
function view(){
  if (!App.desktop) return UIx.head("Cargo Planner", "Cargo planner") + UIx.empty("▦", "Needs the desktop app", "Cargo grids and ship models come from SCEtherLink.exe.");
  let h = UIx.head("Cargo Planner", "Cargo planner", `<button class="btn ghost sm" data-cg="help">How it works</button>`);
  // Ether Link 3: the grids come from the game files; while the cache build hasn't made them yet, wait for it
  if (!GameCache.ready("cargo")){ M.err = null; M.data = null; GameCache.follow("cargo", here); return h + GameCache.lockHTML("cargo"); }
  load();
  if (M.err) return h + UIx.empty("⚠", "No cargo data", esc(M.err));
  if (!M.data) return h + UIx.loading("Loading cargo grids…");
  const S = curShip(); if (!S) return h + UIx.empty("▦", "No ships with cargo grids", "");
  if (cfg.ship !== S.id) cfg.ship = S.id;
  const P = pack(S), legend = legendOf(P), colOf = row => (legend.find(e => e.k === colorKey(row)) || {}).color || OTHER;
  M.last = {P, legend, colOf};
  const tot = P.rows.reduce((a, r) => a + (+r.r.scu || 0), 0), placed = P.rows.reduce((a, r) => a + r.placed, 0);
  const ships = shipList();
  if (window.ShipCards){
    const scu = new Map(ships.map(x => [x.id, x.scu]));
    h += ShipCards.picker("cargo", {cur: S.id, curName: S.name, allow: new Map(ships.map(x => [x.id, x.name])), note: id => `<b>${fmtNum(scu.get(id))}</b> SCU of grids`,
      onPick: id => { cfg.ship = id; UI.focus = []; persist(); }, placeholder: "Search ships with cargo grids  ( / )"});
    if (ShipCards.isOpen("cargo")) return h;
  }
  h += `<div class="cg-bar panel">
      <div class="cg-f"><span class="lbl">Ship</span><div class="cg-shipname">${esc(S.name)} <span class="muted">· ${fmtNum(S.scu)} SCU</span></div></div>
      <label class="cg-f"><span class="lbl">Loading door</span><select class="inp" data-cgdoor><option value="aft" ${cfg.door === "aft" ? "selected" : ""}>Aft (ramp at the back)</option><option value="fore" ${cfg.door === "fore" ? "selected" : ""}>Fore (nose door)</option></select></label>
      <div class="cg-tot"><span class="lbl">Biggest box it takes</span><b>${Math.max(0, ...S.grids.map(maxBox))}</b> SCU</div>
      <div class="cg-tot"><span class="lbl">Load</span><b>${fmtNum(placed)}</b> / ${fmtNum(S.scu)} SCU${tot > placed ? ` <span class="cg-warn">${fmtNum(tot - placed)} SCU won't fit</span>` : ""}</div>
      <div class="sp"></div>
      <button class="btn sm" data-cg="addc">+ Contract</button><button class="btn ghost sm" data-cg="reset">${M.confirm ? "Confirm reset" : "Reset all"}</button>
    </div>`;
  h += gameLogPanel();
  h += `<div class="cg-wrap"><div class="cg-left">${cfg.contracts.map((c, ci) => contractH(c, ci, P, colOf)).join("")}</div>
    <div class="cg-right">
      <div class="panel cg-3d"><div class="cg-3dhead"><div class="lbl">Ship view ${UIx.help("Colors the boxes by drop-off, pick-up or cargo.")}</div><div class="chips">${[["to", "Drop-off"], ["from", "Pick-up"], ["row", "Cargo"]].map(([k, l]) => `<button class="chip ${cfg.color === k ? "on" : ""}" data-cgcol="${k}">${l}</button>`).join("")}</div>
        <div class="sp"></div>${["34", "top", "side", "rear"].map(v => `<button class="btn ghost xs" data-cgcam="${v}">${{"34": "3D", top: "Top", side: "Side", rear: "Aft"}[v]}</button>`).join("")}</div>
        <div class="cg-stage" id="cgStage"><span class="of-3dbusy ${M.viewer && M.viewerFor === S.id ? "" : "on"}"><span class="spin"></span></span><div class="cg-tip" id="cgTip"></div></div>
        <div class="cg-legend">${legend.length ? legend.map(e => `<button class="cg-leg ${UI.focus.includes(e.k) ? "on" : ""}" data-cgleg="${esc(e.k)}"><i style="background:${e.color}"></i>${esc(e.label)} <b>${fmtNum(e.scu)}</b></button>`).join("") : `<span class="muted">Add a delivery to see it packed.</span>`}</div>
      </div>
      <div class="panel cg-grids"><div class="lbl">Cargo grids · ${S.grids.length}</div>${/^MISC_Hull_[AC]/.test(S.id) ? `<p class="hint" style="margin:6px 0">The Hull ${S.id.slice(10, 11)}'s grids sit on folding struts that are stored folded in the game files, so their places on the model are approximate. Sizes and what fits are exact.</p>` : ""}${P.grids.map(G => { const cap = G.g.cells[0] * G.g.cells[1] * G.g.cells[2], used = G.boxes.reduce((a, b) => a + b.scu, 0);
        return `<div class="cg-grid"><span>${esc(gridName(G.g.port))}</span><span class="muted">${G.g.cells.join("×")} · max box ${maxBox(G.g)} SCU</span><b>${fmtNum(used)}/${fmtNum(cap)}</b>${UIx.pctBar(used / cap * 100)}</div>`; }).join("")}</div>
    </div></div>`;
  if (UI.view === "help") h += helpH();
  setTimeout(() => mount(S, P, colOf), 0);
  return h;
}
function maxBox(g){ const B = BOX(); return Math.max(0, ...SIZES.filter(s => B[s] && fitsMax(B[s], g) && B[s][2] <= g.cells[2] && Math.min(B[s][0], B[s][1]) <= Math.max(g.cells[0], g.cells[1]) && Math.max(B[s][0], B[s][1]) <= Math.max(g.cells[0], g.cells[1]))); }
function contractH(c, ci, P, colOf, S = curShip()){
  const rows = P.rows.filter(r => r.c === c), scu = c.rows.reduce((a, r) => a + (+r.scu || 0), 0), left = rows.reduce((a, r) => a + (+r.r.scu || 0) - r.placed, 0);
  const sizes = SIZES.map(s => `<button class="cg-sz ${s > c.max || c.off.includes(s) ? "off" : ""}" data-cgsz="${ci}:${s}" title="${s > c.max ? "Above this contract's biggest box" : c.off.includes(s) ? "Turned off" : "Handed out"}">${s}</button>`).join("");
  return `<div class="panel cg-con">
    <div class="cg-conh"><button class="cg-fold" data-cgfold="${ci}">${c.open ? "▾" : "▸"}</button>
      <input class="inp cg-name" placeholder="Contract ${ci + 1}" value="${esc(c.name)}" data-cgcname="${ci}" data-fkey="cgn${ci}">
      ${c.mission ? `<span class="tag" title="Added from Game.log">LIVE</span>` : ""}
      <span class="muted">${c.rows.length} row${c.rows.length === 1 ? "" : "s"} · ${fmtNum(scu)} SCU${left > 0 ? ` · <span class="cg-warn">${fmtNum(left)} left</span>` : ""}</span>
      <div class="sp"></div>
      <label class="cg-maxl"><span class="lbl">Biggest box</span><select class="inp" data-cgmax="${ci}">${SIZES.map(s => `<option value="${s}" ${+c.max === s ? "selected" : ""}>${s} SCU</option>`).join("")}</select></label>
      <button class="btn ghost xs" data-cgdel="${ci}">${M.del === c.id ? "Confirm" : "Delete"}</button></div>
    ${c.open ? `<table class="cg-t"><thead><tr><th></th><th>Cargo</th><th>Pick-up</th><th>Drop-off</th><th class="r">SCU</th><th>Boxes <span class="cg-szs">${sizes}</span></th><th class="r">Left</th><th></th></tr></thead><tbody>
      ${c.rows.map((r, ri) => { const row = rows.find(x => x.r === r), b = row ? row.boxes : {}, lf = row ? (+r.scu || 0) - row.placed : 0;
        return `<tr class="${lf > 0 ? "warn" : ""}" data-cghover="${row ? esc(colorKey(row)) : ""}"><td><i class="cg-dot" style="background:${row ? colOf(row) : "transparent"}"></i></td>
          <td><input class="inp" value="${esc(r.cargo)}" placeholder="Gold" data-cgr="${ci}:${ri}:cargo" data-fkey="cg${r.id}c"></td>
          <td><input class="inp" value="${esc(r.from)}" placeholder="Pick-up" data-cgr="${ci}:${ri}:from" list="cgPlaces" data-fkey="cg${r.id}f"></td>
          <td><input class="inp" value="${esc(r.to)}" placeholder="Drop-off" data-cgr="${ci}:${ri}:to" list="cgPlaces" data-fkey="cg${r.id}t"></td>
          <td class="r"><input class="inp num" value="${r.scu || ""}" placeholder="0" inputmode="numeric" data-cgr="${ci}:${ri}:scu" data-fkey="cg${r.id}s"></td>
          <td class="cg-boxes">${Object.entries(b).sort((x, y) => y[0] - x[0]).map(([s, n]) => `<span>${n}×<b>${s}</b></span>`).join("") || `<span class="muted">—</span>`}${row && row.left ? `<span class="cg-warn" title="No allowed box size makes up this SCU">+${row.left} left over</span>` : ""}</td>
          <td class="r ${lf > 0 ? "cg-warn" : "muted"}" title="${lf > 0 ? esc(unfitText(row, S)) : ""}">${lf > 0 ? fmtNum(lf) : "0"}</td>
          <td><button class="btn ghost xs" data-cgrdel="${ci}:${ri}" title="Remove row">✕</button></td></tr>`; }).join("")}
      </tbody></table><div class="cg-conf"><button class="btn ghost xs" data-cgradd="${ci}">+ Cargo row</button></div>` : ""}
  </div>` + (ci === 0 ? `<datalist id="cgPlaces">${places().map(p => `<option value="${esc(p)}">`).join("")}</datalist>` : "");
}
function unfitText(row, S){
  const big = Math.max(0, ...S.grids.map(maxBox));
  return "Not loaded: " + Object.entries(row.unfit).sort((a, b) => b[0] - a[0]).map(([s, n]) => `${n}×${s} SCU${+s > big ? " (bigger than any grid on this ship takes)" : " (no room left)"}`).join(", ");
}
function places(){
  const s = new Set();
  for (const c of cfg.contracts) for (const r of c.rows){ if (r.from) s.add(r.from); if (r.to) s.add(r.to); }
  for (const c of M.gl?.state?.contracts || M.gl?.contracts || []) for (const g of c.cargo || []) s.add(g.dest);
  return [...s].sort();
}
function gameLogPanel(){
  const st = M.gl?.state || M.gl || {}, list = (st.contracts || []).filter(c => (c.cargo || []).length && /accepted/i.test(c.state));
  if (!list.length) return `<div class="panel cg-gl muted">Hauling contracts you accept in game show up here. ${UIx.help("Read from the game's Game.log while Ether Link runs. Add to plan fills in a contract. Add the pick-up yourself, because the log doesn't include it.")}</div>`;
  return `<div class="panel cg-gl"><div class="lbl">Accepted hauling contracts · from Game.log</div>${list.map(c => { const added = cfg.contracts.some(x => x.mission === c.id);
    return `<div class="cg-glrow"><b>${esc(c.title || "Hauling contract")}</b><span class="muted">${c.cargo.map(g => `${fmtNum(g.scu - g.done)} SCU ${esc(g.commodity)} → ${esc(g.dest)}`).join(" · ")}</span><div class="sp"></div>
      <button class="btn xs ${added ? "ghost" : ""}" data-cggl="${esc(c.id)}" ${added ? "disabled" : ""}>${added ? "In the plan" : "+ Add to plan"}</button></div>`; }).join("")}</div>`;
}
function viewAbout(){
  return UIx.head("Cargo Planner", "Data Source") + `<div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Each ship's cargo grids, their size and the biggest box each one takes come from your game files. Hauling contracts are read from the game's Game.log while Ether Link runs.</p>
    <p class="hint">Inspired by the Star Citizen Cargo Visualizer (<a href="https://sc-cargovisualizer.space">sc-cargovisualizer.space</a>).</p></div>`;
}
function helpH(){
  return `<div class="modal-back" data-cg="helpclose"><div class="panel cg-help" onclick="event.stopPropagation()"><div class="panel-title">How the cargo planner works</div>
    <p><b>Contracts and rows.</b> Add a contract for each hauling job and a row for each delivery: the cargo, where you pick it up, where it goes and how many SCU. Set the biggest box the contract hands out (the game says it on the contract), and click a box size in the table heading to turn it off.</p>
    <p><b>Boxes.</b> Each delivery is split into the biggest allowed box first, then the next size down, the way the game splits it. SCU no allowed size can make up shows as left over.</p>
    <p><b>Packing.</b> The grids, their size and the biggest box each one takes come from the game files for your ship. The last drop-off is loaded first, at the far end from the loading door, so the first stop's cargo is nearest the door. Boxes sit on the grid floor or wholly on other boxes, with their long side level. Cargo that has no room left shows in amber.</p>
    <p><b>From the game.</b> While the app runs it reads Game.log; accepted hauling contracts list their deliveries above the table, and <b>Add to plan</b> fills a contract in (add the pick-up yourself: the log doesn't say it).</p>
    <p class="muted">Inspired by the Star Citizen Cargo Visualizer (sc-cargovisualizer.space).</p>
    <div style="text-align:right"><button class="btn" data-cg="helpclose">Got it</button></div></div></div>`;
}

/* ---------- 3D ---------- */
async function mount(S, P, colOf){
  const slot = document.getElementById("cgStage"); if (!slot) return;
  if (!M.host){ M.host = document.createElement("div"); M.host.className = "m3d-host"; }
  if (M.host.parentNode !== slot) slot.prepend(M.host);
  if (M.viewer && M.viewerFor !== S.id){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; }
  if (!M.viewer){
    if (M.vloading) return; M.vloading = true;
    try { const mod = await import("/js/m3d/viewer.js");
      const v = await mod.createShipViewer(M.host, S.id, {pins: false, view: "34", onCargo: tip});
      if (!here() || curShip()?.id !== S.id){ v.dispose(); M.vloading = false; return here() && App.render(); }
      M.viewer = v; M.viewerFor = S.id; v.setGhost(true); }
    catch(e){ slot.insertAdjacentHTML("afterbegin", `<div class="note-box bad">${esc(e.message || e)}</div>`); }
    M.vloading = false;
  }
  const v = M.viewer; if (!v) return;
  v.setCargo(P.grids.map(G => ({m: G.g.m, cells: G.g.cells, boxes: G.boxes.map(b => ({x: b.x, y: b.y, z: b.z, w: b.w, d: b.d, h: b.h, color: colOf(b.row), key: colorKey(b.row),
    label: `${b.scu} SCU · ${b.row.r.cargo || "Cargo"}${b.row.r.from ? " · from " + b.row.r.from : ""}${b.row.r.to ? " · to " + b.row.r.to : ""} · ${gridName(G.g.port)}`}))})));
  v.focusCargo(UI.focus);
  document.querySelector("#cgStage .of-3dbusy")?.classList.remove("on");
}
function tip(b, x, y){
  const t = document.getElementById("cgTip"); if (!t) return;
  if (!b){ t.style.display = "none"; return; }
  t.textContent = b.label; t.style.display = "block"; t.style.transform = `translate(${x + 14}px,${y + 10}px)`;
}
function drop(){ if (M.viewer){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; } }

/* ---------- game log ---------- */
let glTimer = null;
function pollLog(){
  if (!App.desktop) return;
  App.api("/api/gamelog", {json: {enabled: true, user: "cargo"}}).catch(() => {});
  clearInterval(glTimer);
  glTimer = setInterval(() => { if (!here()) return; App.api("/api/gamelog").then(r => { const k = JSON.stringify(r?.state?.contracts || r?.contracts || []);
    if (k !== M.glKey){ M.glKey = k; M.gl = r; if (!document.activeElement?.matches?.("input,select")) App.render(); } }).catch(() => {}); }, 4000);
}
function addFromLog(id){
  const st = M.gl?.state || M.gl || {}, c = (st.contracts || []).find(x => x.id === id); if (!c) return;
  const con = newContract(c.title || "Hauling contract"); con.mission = c.id;
  con.rows = c.cargo.map(g => newRow({cargo: g.commodity, to: g.dest, scu: Math.max(0, g.scu - g.done)}));
  addContract(con);
}
function addContract(con){
  if (cfg.contracts.length === 1 && !cfg.contracts[0].rows.some(r => r.scu || r.cargo || r.to)) cfg.contracts = [];
  cfg.contracts.push(con); persist(); App.render();
}
/* Missions → "Plan the cargo": a contract with its hauling orders (the game picks the exact SCU between min and max) */
function fromMission(m){
  const con = newContract(m.title || "Hauling contract");
  if (SIZES.includes(+m.maxBox)) con.max = +m.maxBox;                // the contract's biggest box, from its text
  con.rows = (m.orders || []).filter(o => o.min_scu != null).map(o => newRow({cargo: o.name || "", scu: +(o.max_scu || o.min_scu) || 0}));
  if (!con.rows.length) con.rows = [newRow()];
  App.switchTo("cargo"); addContract(con); App.toast("Added to the cargo planner: set the drop-offs and SCU from the contract");
}

/* ---------- events ---------- */
const reRender = debounce(() => App.render(), 350);
function onClick(e){
  const t = e.target, q = s => t.closest(s);
  let el;
  if ((el = q("[data-cg]"))){ const a = el.dataset.cg;
    if (a === "help"){ UI.view = "help"; return App.render(); }
    if (a === "helpclose"){ UI.view = "plan"; return App.render(); }
    if (a === "addc"){ cfg.contracts.push(newContract()); persist(); return App.render(); }
    if (a === "reset"){ if (!M.confirm){ M.confirm = true; setTimeout(() => { M.confirm = false; if (here()) App.render(); }, 3000); return App.render(); }
      M.confirm = false; cfg.contracts = [newContract()]; UI.focus = []; persist(); return App.render(); } }
  if ((el = q("[data-cgfold]"))){ const c = cfg.contracts[+el.dataset.cgfold]; c.open = !c.open; persist(); return App.render(); }
  if ((el = q("[data-cgdel]"))){ const c = cfg.contracts[+el.dataset.cgdel];
    if (M.del !== c.id){ M.del = c.id; setTimeout(() => { M.del = null; if (here()) App.render(); }, 3000); return App.render(); }
    cfg.contracts.splice(+el.dataset.cgdel, 1); if (!cfg.contracts.length) cfg.contracts.push(newContract()); M.del = null; persist(); return App.render(); }
  if ((el = q("[data-cgradd]"))){ const c = cfg.contracts[+el.dataset.cgradd]; c.rows.push(newRow()); c.open = true; persist(); return App.render(); }
  if ((el = q("[data-cgrdel]"))){ const [ci, ri] = el.dataset.cgrdel.split(":").map(Number); const c = cfg.contracts[ci]; c.rows.splice(ri, 1); if (!c.rows.length) c.rows.push(newRow()); persist(); return App.render(); }
  if ((el = q("[data-cgsz]"))){ const [ci, s] = el.dataset.cgsz.split(":").map(Number); const c = cfg.contracts[ci]; if (s > c.max) return;
    c.off = c.off.includes(s) ? c.off.filter(x => x !== s) : [...c.off, s]; persist(); return App.render(); }
  if ((el = q("[data-cgcol]"))){ cfg.color = el.dataset.cgcol; UI.focus = []; persist(); return App.render(); }
  if ((el = q("[data-cgleg]"))){ const k = el.dataset.cgleg; UI.focus = UI.focus.includes(k) ? UI.focus.filter(x => x !== k) : [...UI.focus, k]; return App.render(); }
  if ((el = q("[data-cgcam]"))) return M.viewer?.setView(el.dataset.cgcam);
  if ((el = q("[data-cggl]"))) return addFromLog(el.dataset.cggl);
}
const qRender = debounce(() => { App.render(); const i = document.getElementById("cgQ"); if (i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 150);
function onInput(e){
  const t = e.target;
  if (t.dataset.cgr !== undefined){ const [ci, ri, k] = t.dataset.cgr.split(":"); const r = cfg.contracts[+ci].rows[+ri];
    r[k] = k === "scu" ? Math.min(9999, Math.max(0, Math.floor(+String(t.value).replace(/[^\d]/g, "") || 0))) : t.value; persist(); reRender(); }
  if (t.dataset.cgcname !== undefined){ cfg.contracts[+t.dataset.cgcname].name = t.value; persist(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.cgship !== undefined){ cfg.ship = t.value; UI.focus = []; persist(); App.render(); }
  if (t.dataset.cgdoor !== undefined){ cfg.door = t.value; persist(); App.render(); }
  if (t.dataset.cgmax !== undefined){ const c = cfg.contracts[+t.dataset.cgmax]; c.max = +t.value; c.off = c.off.filter(s => s <= c.max); persist(); App.render(); }
}
document.addEventListener("pointerover", e => { if (!here() || !M.viewer) return; const r = e.target.closest?.("[data-cghover]");
  const k = r?.dataset.cghover; if (k === M.hk) return; M.hk = k; M.viewer.focusCargo(k ? [k] : UI.focus); });

App.register({
  id: "cargo", name: "Cargo Planner", tagline: "Hauling loads", icon: "▦", theme: "cargo", rgb: "255,138,61",
  desc: "Pack your hauling contracts into your ship's real cargo grids and see the load in 3D, stop by stop.",
  ui: UI, init,
  nav: () => [["Hauling"], ["plan", "▦", "Cargo planner"], ["About"], ["about", "ⓘ", "Data Source"]],
  render: () => { if (UI.view === "about"){ drop(); return viewAbout(); } if (App.desktop && !glTimer) pollLog(); return view(); },
  leave: () => { drop(); clearInterval(glTimer); glTimer = null; },
  onClick, onInput, onChange,
  focusSearch: () => window.ShipCards ? ShipCards.open("cargo") : document.querySelector("[data-cgship]")?.focus(),
  sideFoot: () => "DATA · GAME FILES · GAME.LOG",
  fromMission,
});
})();

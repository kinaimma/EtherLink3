"use strict";
/* The HUD over the game (hud.html in Ether Link's HUD window, hud_windows.go). It polls the HUD's state and layout
   (/api/hud), telemetry and the fleet link, and draws the layout's items (hud-core.js). It never takes the mouse except
   in HUD setup (opened from Ether Link; blue frame, EDITING tag, a bar that can be dragged): drag items anywhere (snapping to edges, the center and each other), change one's look and size, add and
   remove items. Every change goes back to Ether Link as a new layout version; the HUD app saves it. */
(() => {
const T = new URLSearchParams(location.search).get("t") || "";
const api = (path, body) => fetch(path + (path.includes("?") ? "&" : "?") + "t=" + encodeURIComponent(T),
  body ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)} : {cache: "no-store"}).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
const $ = s => document.querySelector(s), root = $("#root");
const S = {st: null, cfg: null, v: 0, fr: null, fleet: null, setup: false, sel: null, drag: null, undo: [], snap: true, grid: false, back: "", lastDraw: "", afk: null};
const pic = id => `/api/m3d?t=${encodeURIComponent(T)}&n=${encodeURIComponent(`tex/ship.${id}.top.webp`)}`;

async function pollHud(){
  try {
    const s = await api("/api/hud?since=" + S.v);
    if (s.cfg && s.v > S.v && !S.drag){ try { S.cfg = typeof s.cfg === "string" ? JSON.parse(s.cfg) : s.cfg; S.v = s.v; } catch(e){} }
    S.st = s;
    const setup = !!s.setup;
    if (setup !== S.setup){ S.setup = setup; S.sel = null; document.body.classList.toggle("setup", setup); $("#add").classList.remove("on"); tbPlace(); if (setup && barPos) requestAnimationFrame(() => barPut(barPos.x, barPos.y)); }
    const e = $("#err"); e.style.display = s.error ? "block" : "none"; e.textContent = s.error || "";
  } catch(e){}
  setTimeout(pollHud, 400);
}
async function pollTele(){
  if (S.st?.shown) try { const t = await api("/api/telemetry/state"); S.fr = (t.status === "live" || t.status === "stale") && t.frame && t.frame.game?.state !== "GAME_STATE_FRONT_END" ? t.frame : null; } catch(e){ S.fr = null; }
  setTimeout(pollTele, S.st?.shown ? 250 : 1000);
}
/* Signature scan item: while it's on the HUD and the HUD is showing, keep the signature reader on (a 20 s lease,
   renewed every 5 s, so a closed HUD lets it go) and read its last number */
const sigWanted = () => !!(S.st?.shown && (S.cfg?.items || []).some(x => x.type === "sigscan"));
let sigAsked = 0, sigOn = false, sigWhereAt = 0, sigGl = false;
async function pollSig(){
  const want = sigWanted();
  try {
    if (want && !S.sigTable) loadSigTable();
    if (want && Date.now() - sigAsked > 5000){ sigAsked = Date.now(); sigOn = true;
      S.sig = await api("/api/sigscan", {who: "hud", on: true, lease: 20, maxN: 15, bases: [...new Set((S.sigTable || []).map(r => r.base))]}); }
    else if (want) S.sig = await api("/api/sigscan");
    else if (sigOn){ sigOn = false; sigAsked = 0; await api("/api/sigscan", {who: "hud", on: false}); S.sig = null; }
    if (want && Date.now() - sigWhereAt > 3000){ sigWhereAt = Date.now();   // where you are: planet or moon, or space (Game.log)
      if (!sigGl){ sigGl = true; api("/api/gamelog", {enabled: true, user: "hud"}).catch(() => {}); }
      const g = await api("/api/gamelog"), st = g?.state || g || {}; S.sigBody = st.bodyType || ""; S.sigPlace = st.body || ""; }
  } catch(e){}
  setTimeout(pollSig, want ? 700 : 1500);
}
let sigTableAt = 0;
async function loadSigTable(){
  if (Date.now() - sigTableAt < 15000) return; sigTableAt = Date.now();
  try { const doc = await api("/api/gamedata?name=mining"); if (doc?.ores){ S.sigTable = HUD.sigTableOf(doc.ores); S.sigLocs = doc.locations || []; sigAsked = 0; } } catch(e){}
}
async function pollFleet(){
  if (S.st?.shown) try { const f = await api("/api/fleet"); S.fleet = f?.mode ? f : null; } catch(e){ S.fleet = null; }
  setTimeout(pollFleet, 1000);
}

/* ---------- drawing: about 6 times a second, and only what changed ---------- */
function data(){
  const live = !!(S.fr || S.fleet);
  if (!live && S.setup){ const d = HUD.sample(); d.pic = pic; $("#sample").hidden = false; return d; }   // setup without a game: sample data, so sizes can be judged
  $("#sample").hidden = true;
  return {fr: S.fr, fleet: S.fleet, now: Date.now(), afk: S.afk, pic, sig: S.sig, sigTable: S.sigTable, sigBody: S.sigBody, sigPlace: S.sigPlace, sigLocs: S.sigLocs};
}
function draw(){
  if (!S.cfg) S.cfg = HUD.defaultCfg();
  if (S.st && !S.st.shown && !S.setup){ setTimeout(draw, 300); return; }
  HUD.render(root, S.cfg, data(), {setup: S.setup, sel: S.sel});
  if (S.setup) tbPlace();
  setTimeout(draw, 160);
}

/* ---------- HUD setup ---------- */
const item = id => (S.cfg?.items || []).find(x => (x.id || x.type) === id);
function save(){
  S.v = Math.max(S.v, S.st?.v || 0) + 1;
  api("/api/hud", {action: "config", cfg: S.cfg, v: S.v}).catch(() => {});
}
function remember(){ S.undo.push(JSON.stringify(S.cfg)); if (S.undo.length > 40) S.undo.shift(); }
function clearGuides(){ for (const g of document.querySelectorAll(".guide,.coord")) g.remove(); }
function guide(kind, px){ const g = document.createElement("div"); g.className = "guide " + kind; g.style[kind === "v" ? "left" : "top"] = px + "px"; document.body.appendChild(g); }

root.addEventListener("pointerdown", e => {
  if (!S.setup) return;
  const el = e.target.closest(".hi"); if (!el){ S.sel = null; tbPlace(); return; }
  const it = item(el.dataset.hid); if (!it) return;
  e.preventDefault(); el.setPointerCapture(e.pointerId);
  S.sel = el.dataset.hid; remember();
  const r = el.getBoundingClientRect();
  S.drag = {el, it, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height, moved: false};
  el.classList.add("drag"); document.body.classList.add("dragging");   // the setup bar fades and lets the drag through
});
root.addEventListener("pointermove", e => {
  const g = S.drag; if (!g) return;
  const W = root.clientWidth || innerWidth, H = root.clientHeight || innerHeight;
  let x = e.clientX - g.dx, y = e.clientY - g.dy; g.moved = true;
  clearGuides();
  if (S.snap && !e.altKey){       // edges (16 px in), the center, and the other items' edges and centers; Alt drags freely
    const xs = [16, W / 2 - g.w / 2, W - 16 - g.w], ys = [16, H / 2 - g.h / 2, H - 16 - g.h];
    for (const o of root.querySelectorAll(".hi:not(.hide)")){ if (o === g.el) continue; const r = o.getBoundingClientRect();
      xs.push(r.left, r.right - g.w, r.left - g.w - 8, r.right + 8); ys.push(r.top, r.bottom - g.h, r.top - g.h - 8, r.bottom + 8); }
    const near = (v, list) => list.reduce((b, c) => Math.abs(c - v) < Math.abs(b - v) ? c : b, Infinity);
    const sx = near(x, xs), sy = near(y, ys);
    if (Math.abs(sx - x) < 10){ x = sx; guide("v", x); guide("v", x + g.w); }
    if (Math.abs(sy - y) < 10){ y = sy; guide("h", y); guide("h", y + g.h); }
  }
  x = Math.max(0, Math.min(W - g.w, x)); y = Math.max(0, Math.min(H - g.h, y));
  placeAt(g.it, x, y, g.w, g.h);
  HUD.render(root, S.cfg, data(), {setup: true, sel: S.sel});
  /* where it really landed: nudge it onto the pointer (KinaImma 12-20 21:31: some pieces sat well below the pointer) */
  const p = g.el.isConnected ? g.el.getBoundingClientRect() : null;
  if (p && (Math.abs(p.left - x) > .5 || Math.abs(p.top - y) > .5)){ g.it.x = +(g.it.x + (x - p.left) / W).toFixed(4); g.it.y = +(g.it.y + (y - p.top) / H).toFixed(4); }
  const c = document.createElement("div"); c.className = "coord"; c.textContent = `${Math.round(x)} × ${Math.round(y)}`; c.style.left = x + "px"; c.style.top = Math.max(0, y - 20) + "px"; document.body.appendChild(c);
  HUD.render(root, S.cfg, data(), {setup: true, sel: S.sel});
});
/* keep the item's anchor corner: whichever third of the screen it's in decides it, so it grows away from the edge */
function placeAt(it, x, y, w, h){
  const W = root.clientWidth || innerWidth, H = root.clientHeight || innerHeight, cx = x + w / 2, cy = y + h / 2;
  const hx = cx < W / 3 ? "l" : cx > W * 2 / 3 ? "r" : "c", vy = cy < H / 3 ? "t" : cy > H * 2 / 3 ? "b" : "m";
  it.a = vy + hx;
  it.x = +((hx === "l" ? x : hx === "r" ? x + w : cx) / W).toFixed(4);
  it.y = +((vy === "t" ? y : vy === "b" ? y + h : cy) / H).toFixed(4);
}
const endDrag = () => { const g = S.drag; if (!g) return; S.drag = null; g.el.classList.remove("drag"); document.body.classList.remove("dragging"); clearGuides(); if (g.moved){ save(); barClear(g.el); } else S.undo.pop(); tbPlace(); };
/* (KinaImma 12-27) an item dropped at the top went under the setup bar and couldn't be picked up again: the bar steps
   aside, below the item (or above it when there's no room) */
function barClear(el){
  const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect();
  if (r.right < b.left || r.left > b.right || r.bottom < b.top || r.top > b.bottom) return;
  const y = r.bottom + 10 + b.height < innerHeight - 6 ? r.bottom + 10 : Math.max(6, r.top - 10 - b.height);
  barPos = {x: b.left / innerWidth, y: y / innerHeight}; barPut(barPos.x, barPos.y); barSave();
}
root.addEventListener("pointerup", endDrag); root.addEventListener("pointercancel", endDrag); root.addEventListener("lostpointercapture", endDrag);

/* the selected item's toolbar */
function tbPlace(){
  const tb = $("#tb"), it = S.setup && S.sel && item(S.sel), el = it && root.querySelector(`[data-hid="${CSS.escape(S.sel)}"]`);
  if (!it || !el || S.drag){ tb.classList.remove("on"); return; }
  const r = el.getBoundingClientRect();
  tb.classList.add("on");
  const tw = tb.offsetWidth, th = tb.offsetHeight;
  tb.style.left = Math.max(8, Math.min(innerWidth - tw - 8, r.left + r.width / 2 - tw / 2)) + "px";
  tb.style.top = (r.bottom + th + 12 < innerHeight ? r.bottom + 10 : Math.max(8, r.top - th - 10)) + "px";
  const bg = it.bg || S.cfg.look?.bg || "glass";
  for (const b of tb.querySelectorAll("[data-l]")) b.classList.toggle("on", b.dataset.l === bg);
  tb.querySelector('[data-o="bad"]').classList.toggle("on", !!it.onlyBad);
  const al = tb.querySelector('[data-o="always"]'); al.classList.toggle("on", !!it.showNA); al.style.display = it.type === "sigscan" ? "" : "none";   // (12-27, Ladle) the signature scan can stay up between scans
  tb.querySelector('[data-o="bad"]').style.display = HUD.hasWarn(it.type) ? "" : "none";
  $("#tbs").textContent = Math.round((it.scale || 1) * 100) + "%";
}
$("#tb").addEventListener("click", e => {
  const b = e.target.closest("button"), it = S.sel && item(S.sel); if (!b || !it) return;
  remember();
  if (b.dataset.l) it.bg = b.dataset.l;
  if (b.dataset.s) it.scale = Math.max(.6, Math.min(2, +((it.scale || 1) + .1 * +b.dataset.s).toFixed(2)));
  if (b.dataset.o === "bad") it.onlyBad = !it.onlyBad;
  if (b.dataset.o === "always") it.showNA = !it.showNA;
  if (b.dataset.x){ S.cfg.items = S.cfg.items.filter(x => x !== it); S.sel = null; }
  save(); tbPlace();
});
/* + Add: every item, grouped; the ones on the HUD already say so */
function addMenu(){
  const box = $("#add"), on = new Set((S.cfg.items || []).map(x => x.type)), groups = {};
  for (const k of HUD.ORDER){ const d = HUD.ITEMS[k]; (groups[d.group] ||= []).push(k); }
  box.innerHTML = Object.entries(groups).map(([g, ks]) => `<h3>${HUD.esc(g)}</h3>${ks.map(k => `<button data-add="${k}" ${on.has(k) ? "disabled" : ""}><b>${HUD.esc(HUD.ITEMS[k].name)}</b><span>${on.has(k) ? "On the HUD" : HUD.esc(HUD.ITEMS[k].desc)}</span></button>`).join("")}`).join("");
  box.classList.toggle("on");
  addPlace();
}
$("#add").addEventListener("click", e => {
  const b = e.target.closest("[data-add]"); if (!b || b.disabled) return;
  remember(); const k = b.dataset.add, id = k + "-" + Date.now().toString(36);
  S.cfg.items = [...(S.cfg.items || []), {id, type: k, x: .5, y: .5, a: "mc"}];
  S.sel = id; $("#add").classList.remove("on"); save();
});
$("#bar").addEventListener("click", e => {
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.back !== undefined){ S.back = b.dataset.back; $("#back").className = S.back; }
  if (b.dataset.t === "snap") S.snap = !S.snap;
  if (b.dataset.t === "grid"){ S.grid = !S.grid; document.body.classList.toggle("grid", S.grid); }
  if (b.dataset.a === "add") addMenu();
  if (b.dataset.a === "undo" && S.undo.length){ S.cfg = JSON.parse(S.undo.pop()); S.sel = null; save(); }
  if (b.dataset.a === "done") api("/api/hud", {action: "setup", on: false}).catch(() => {});
  barState();
});
function barState(){
  for (const b of document.querySelectorAll("#bar [data-back]")) b.classList.toggle("on", b.dataset.back === S.back);
  document.querySelector('#bar [data-t="snap"]').classList.toggle("on", S.snap);
  document.querySelector('#bar [data-t="grid"]').classList.toggle("on", S.grid);
}
/* the setup bar can be dragged out of the way (by its grip or title); it remembers where, as a share of the screen,
   and stays on screen when the screen size changes. Double-click the grip: back to the top center. */
const bar = $("#bar");
function barPut(fx, fy){
  if (fx == null){ bar.style.left = ""; bar.style.top = ""; bar.style.transform = ""; return; }
  bar.style.transform = "none";
  for (let i = 0; i < 2; i++){   // twice: the bar can change width where it lands (a narrow screen wraps it)
    const w = bar.offsetWidth, h = bar.offsetHeight;
    bar.style.left = Math.max(6, Math.min(innerWidth - w - 6, fx * innerWidth)) + "px";
    bar.style.top = Math.max(6, Math.min(innerHeight - h - 6, fy * innerHeight)) + "px";
  }
}
let barPos = null;
try { const p = JSON.parse(localStorage.getItem("el.hud.bar") || "null"); if (p && isFinite(p.x) && isFinite(p.y)) barPos = {x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y))}; } catch(e){}
const barSave = () => { try { localStorage.setItem("el.hud.bar", JSON.stringify(barPos)); } catch(e){} };
bar.addEventListener("pointerdown", e => {
  if (!e.target.closest(".grip,.ttl") || e.button !== 0) return;
  e.preventDefault();
  const r = bar.getBoundingClientRect(), g = {dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId};
  bar.setPointerCapture(e.pointerId); bar.classList.add("moving");
  const move = ev => { if (ev.pointerId !== g.id) return; barPos = {x: (ev.clientX - g.dx) / innerWidth, y: (ev.clientY - g.dy) / innerHeight}; barPut(barPos.x, barPos.y); addPlace(); };
  const up = () => { bar.classList.remove("moving"); bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.removeEventListener("lostpointercapture", up); barSave(); };
  bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up); bar.addEventListener("lostpointercapture", up);
});
bar.querySelector(".grip").addEventListener("dblclick", () => { barPos = null; barSave(); barPut(null); addPlace(); });
addEventListener("resize", () => { if (barPos) barPut(barPos.x, barPos.y); addPlace(); });
/* + Add opens under the bar, wherever the bar is (above it near the bottom of the screen) */
function addPlace(){
  const box = $("#add"); if (!box.classList.contains("on")) return;
  const r = bar.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  box.style.transform = "none";
  box.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2)) + "px";
  box.style.top = (r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(6, r.top - h - 8)) + "px";
}
document.addEventListener("keydown", e => {
  if (!S.setup) return;
  if (e.key === "Escape"){ if ($("#add").classList.contains("on")) $("#add").classList.remove("on"); else api("/api/hud", {action: "setup", on: false}).catch(() => {}); return; }
  const it = S.sel && item(S.sel), el = it && root.querySelector(`[data-hid="${CSS.escape(S.sel)}"]`);
  if ((e.key === "Delete" || e.key === "Backspace") && it){ remember(); S.cfg.items = S.cfg.items.filter(x => x !== it); S.sel = null; save(); return; }
  if (!it || !el || !/^Arrow/.test(e.key)) return;
  e.preventDefault(); remember();
  const r = el.getBoundingClientRect(), n = e.shiftKey ? 10 : 1;
  placeAt(it, r.left + (e.key === "ArrowLeft" ? -n : e.key === "ArrowRight" ? n : 0), r.top + (e.key === "ArrowUp" ? -n : e.key === "ArrowDown" ? n : 0), r.width, r.height);
  clearTimeout(S.nudge); S.nudge = setTimeout(save, 400);
});
document.addEventListener("contextmenu", e => e.preventDefault());

barState();
pollHud(); pollTele(); pollFleet(); pollSig(); draw();
})();

"use strict";
/* HUD (KinaImma and Heika 12-20): Ether Link's in-game overlay, its app and its switch.
   - The switch sits on the taskbar next to Anti-AFK: click to show or hide the HUD; ▾ for the menu (Customize HUD, layouts,
     settings). States: off (grey), on (cyan), on and waiting for the game (dim), setting up (amber).
   - (KinaImma 12-21) The HUD is always click-through. Only HUD setup, opened from here, takes the mouse: it shows a blue
     frame and an EDITING tag, and its toolbar can be dragged out of the way.
   - The app has three levels: Simple (premade layouts and a few looks), Advanced (more, with limits), Full (every item,
     every setting). Every piece can go anywhere at every level: drag it in HUD setup, which opens on the real screen.
   - The layout lives in the HUD while the app runs (/api/hud, with a version); this app sends it on start and on every
     change, takes back what HUD setup changed, and saves it with the other settings.
   Mockups: the "Ether Link overlay mockup" canvas. Items and drawing: hud-core.js. The window: hud_windows.go. */
(() => {
const UI = {view: "", level: null, sel: null, mapDrag: null, keyFor: null, pick: "party"};
const H = {st: null, menu: false, pollOn: false, pushed: false};
let cfg;
const L = () => cfg.layout;                                       // the layout (hud-core's cfg)
const here = () => App.cur?.id === "hud";
const api = body => App.api("/api/hud", body ? {json: body} : undefined);

function init(){
  cfg = App.sec("hud");
  if (!cfg.layout || !Array.isArray(cfg.layout.items)) cfg.layout = HUD.defaultCfg();
  cfg.v = +cfg.v || 1; cfg.saved ||= []; cfg.keys ||= {};
  delete cfg.mouse; delete cfg.keys.mouse; delete cfg.keys.setup;   // gone 12-21: always click-through, setup only from here
  if (cfg.autoHide === undefined) cfg.autoHide = true;
  if (App.desktop) setTimeout(start, 600);
}
/* first contact: send what's saved (the HUD keeps it while the app runs), then keep both in step */
async function start(){
  try {
    const s = await api(); H.st = s;
    if (!s.available){ chip(); return; }
    if (!s.v || s.v < cfg.v) await api({action: "config", cfg: L(), v: cfg.v});
    else if (s.v > cfg.v && s.cfg){ cfg.layout = s.cfg; cfg.v = s.v; App.saveSettings(); }
    await api({action: "autohide", on: !!cfg.autoHide}); await api({action: "nocapture", on: !!cfg.noCapture});
    await api({action: "monitor", monitor: +cfg.monitor || 0});
    await api({action: "hotkeys", keys: cfg.keys}).catch(() => {});
    if (cfg.on) H.st = await api({action: "show", on: true});
    H.pushed = true;
  } catch(e){}
  poll();
}
async function poll(){
  if (H.pollOn) return; H.pollOn = true;
  for (;;){
    try {
      const s = await api(); const was = H.st; H.st = s;
      if (s.cfg && s.v > cfg.v && !UI.mapDrag){ cfg.layout = s.cfg; cfg.v = s.v; App.saveSettings(); if (here()) App.render(); }   // HUD setup moved something
      if (was && was.on !== s.on){ cfg.on = s.on; App.saveSettings(); }          // the hotkey changed it
      chip();
      if (here() && was && (was.setup !== s.setup || was.on !== s.on || was.shown !== s.shown || was.error !== s.error || was.gameUp !== s.gameUp)) App.render();
      if (here() && view() === "custom") drawMap();
    } catch(e){}
    await new Promise(r => setTimeout(r, document.hidden ? 3000 : 1000));
  }
}
/* a change made here: a new version for the HUD */
function changed(render = true){
  cfg.v = Math.max(cfg.v, H.st?.v || 0) + 1; App.saveSettings();
  api({action: "config", cfg: L(), v: cfg.v}).catch(() => {});
  if (render) App.render();
}
async function act(body){
  try { H.st = await api(body); } catch(e){ App.toast(String(e.message || e).replace(/^Error:\s*/, ""), true); }
  if (body.action === "show"){ cfg.on = !!H.st?.on; App.saveSettings(); }
  chip(); if (here()) App.render();
}
const setupOn = () => act({action: "setup", on: true});

/* ---------- the taskbar switch ---------- */
function stateOf(){
  const s = H.st; if (!s) return {k: "off", t: "HUD OFF"};
  if (s.byOther) return {k: "off", t: "HUD IN " + s.byOther.toUpperCase()};
  if (s.setup) return {k: "setup", t: "HUD SETUP"};
  if (!s.on) return {k: "off", t: "HUD OFF"};
  if (!s.shown) return {k: "wait", t: "HUD · WAITING FOR GAME"};
  return {k: "on", t: "HUD ON"};
}
function chip(){
  let el = document.getElementById("hudChip");
  if (!H.st?.available){ el?.remove(); return; }
  if (!el){
    const afk = document.getElementById("afkChip"), slot = afk?.parentElement || document.querySelector(".tk-slot"); if (!slot) return;
    el = document.createElement("span"); el.id = "hudChip"; el.className = "hud-chip";
    el.innerHTML = `<button class="afk-sw" role="switch" aria-checked="false" title="Show or hide the HUD"><i></i></button><span class="hud-txt" title="HUD menu"></span><button class="hud-more" aria-label="HUD menu" title="HUD menu">▾</button>`;
    slot.insertBefore(el, afk || slot.firstChild);
    el.querySelector(".afk-sw").addEventListener("click", e => { e.stopPropagation(); act({action: "show", on: !H.st?.on}); });
    el.querySelector(".hud-txt").addEventListener("click", e => { e.stopPropagation(); menu(); });
    el.querySelector(".hud-more").addEventListener("click", e => { e.stopPropagation(); menu(); });
  }
  const s = stateOf();
  if (el.dataset.k !== s.k) el.className = "hud-chip " + s.k, el.dataset.k = s.k;
  el.querySelector(".afk-sw").setAttribute("aria-checked", String(!!H.st.on));
  const t = el.querySelector(".hud-txt"); if (t.textContent !== s.t) t.textContent = s.t;
  if (H.menu) menuDraw();
}
const keyName = a => cfg.keys?.[a] || "";
function menu(){ H.menu = !H.menu; menuDraw(); }
function menuDraw(){
  let m = document.getElementById("hudMenu");
  if (!H.menu){ m?.remove(); return; }
  if (!m){ m = document.createElement("div"); m.id = "hudMenu"; m.className = "hud-menu"; document.body.appendChild(m);
    m.addEventListener("click", menuClick); }
  const s = H.st || {}, cur = cfg.layoutName || "";
  const h = `<div class="hh"><b>HUD</b><span>${keyName("show") ? esc(keyName("show")) + " shows / hides" : `<button class="linkish" data-hm="keys">Set a hotkey</button>`}</span></div>
    <button class="mi" data-hm="show">Show HUD</button>
    <button class="mi" data-hm="setup">Customize HUD</button>
    ${cfg.saved.length ? `<div class="sep"></div><div class="mh">Layout</div>${cfg.saved.map((x, i) => `<button class="mi" data-hm="layout" data-i="${i}">${esc(x.name)} <span>${x.name === cur ? "✓" : ""}</span></button>`).join("")}` : ""}
    <div class="sep"></div><button class="mi" data-hm="app">HUD Settings</button>`;
  if (m._h !== h){ m.innerHTML = h; m._h = h; }
  const c = document.getElementById("hudChip")?.getBoundingClientRect();
  if (c){ m.style.right = Math.max(8, innerWidth - c.right - 30) + "px"; m.style.bottom = (innerHeight - c.top + 8) + "px"; }
}
function menuClick(e){
  const b = e.target.closest("[data-hm]"); if (!b) return; const a = b.dataset.hm;
  if (a === "show") act({action: "show", on: !H.st?.on});
  if (a === "setup") setupOn();
  if (a === "layout") useSaved(+b.dataset.i);
  if (a === "app" || a === "keys"){ UI.view = "settings"; App.switchTo("hud"); }   // HUD Settings and Set a hotkey: the app's Settings page
  H.menu = false; menuDraw();
}
document.addEventListener("click", e => { if (H.menu && !e.target.closest("#hudMenu,#hudChip")){ H.menu = false; menuDraw(); } });
function useSaved(i){ const x = cfg.saved[i]; if (!x) return; cfg.layout = JSON.parse(JSON.stringify(x.layout)); cfg.layoutName = x.name; changed(); App.toast("HUD layout: " + x.name); }

/* ---------- previews: the HUD's own drawing, small ---------- */
/* drawn at the screen's real size, then scaled down as a picture: tiny text would hit the browser's smallest font */
function rootIn(el){
  let r = el.querySelector(".hud-root"); if (!r){ r = document.createElement("div"); r.className = "hud-root"; el.appendChild(r); }
  const m = (H.st?.monitors || [])[+cfg.monitor || 0], W = m?.W || 1920, Hh = m?.H || 1080, k = el.clientWidth / W;
  const css = `width:${W}px;height:${Hh}px;inset:auto;left:0;top:0;transform:scale(${k});transform-origin:0 0`;
  if (r._css !== css){ r.style.cssText = css; r._css = css; }
  return r;
}
function preview(el, lay, scale){
  if (!el) return;
  const r = rootIn(el);
  const d = HUD.sample(); d.pic = id => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(`tex/ship.${id}.top.webp`)}`;
  HUD.render(r, lay, d, {scale});
}
function previews(){
  for (const el of document.querySelectorAll("[data-hpv]")){ const p = el.dataset.hpv;
    if (p === "cur"){ const draw = () => { const r = rootIn(el), d = HUD.sample(); d.pic = picUrl; HUD.render(r, L(), d, {setup: true, sel: UI.sel}); };
      draw(); dragIn(el, draw); continue; }
    preview(el, {...L(), ...HUD.fromPreset(p, L()), look: L().look}, 1); }
}
const picUrl = id => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(`tex/ship.${id}.top.webp`)}`;

/* ---------- the pages ---------- */
function head(){
  const s = H.st || {};
  const on = s.on, st = stateOf();
  const v = view();
  return UIx.head("HUD", ({simple: "Simple HUD", custom: "Custom HUD", settings: "Settings"})[v],
    `<span class="hud-state ${st.k}">${esc(st.t)}</span><button class="btn ${on ? "ghost" : ""}" data-hud="toggle" ${s.byOther ? "disabled" : ""}>${on ? "Hide HUD" : "Show HUD"}</button>`
    + (v === "custom" ? `<button class="btn primary" data-hud="${s.setup ? "setupoff" : "setup"}" ${s.byOther ? "disabled" : ""}>${s.setup ? "Finish HUD setup" : "Open HUD setup on screen"}</button>` : ""))
    + (!s.available && App.desktop && H.st ? `<div class="note-box info">The HUD is a Windows window. This copy of ${UIx.app} can't show it.</div>` : "")
    /* (12-24) Ether Link and Interlink Portable on one PC: the one started first shows the HUD */
    + (s.byOther ? `<div class="note-box info">${esc(s.byOther)} is showing the HUD. Close ${esc(s.byOther)} to show it from here.</div>` : "")
    + (s.error ? `<div class="note-box bad">${esc(s.error)}</div>` : "");
}
/* (KinaImma 12-24) two pages: Simple HUD (a premade layout and a few looks) and Custom HUD (every item, every setting,
   drag pieces on Your screen, HUD setup on the real screen) */
const view = () => UI.view === "settings" ? "settings" : UI.view === "simple" || UI.view === "custom" ? UI.view : (L().level || "simple") === "simple" ? "simple" : "custom";
function viewSimple(){
  const lay = L(), look = lay.look || {};
  setTimeout(previews, 0);
  return head() + `<div class="hud-presets">${HUD.PRESETS.map(p => `<button class="hud-pre ${lay.preset === p.id ? "on" : ""}" data-hpre="${p.id}"><div class="hud-pv sky" data-hpv="${p.id}"></div>
      <b>${esc(p.name)}${lay.preset === p.id ? " ✓" : ""}</b><span>${esc(p.desc)}</span></button>`).join("")}</div>
    <div class="grid3 mt">
      <div class="panel"><div class="panel-title">Size</div><div class="seg">${HUD.SIZES.map(([k, n]) => `<button class="${look.size === k ? "on" : ""}" data-hsize="${k}">${n}</button>`).join("")}</div><p class="hint">Boxes and text grow together.</p></div>
      <div class="panel"><div class="panel-title">Background</div><div class="seg">${[["box", "Solid"], ["glass", "Glass"], ["text", "Text only"]].map(([k, n]) => `<button class="${(look.bg || "glass") === k ? "on" : ""}" data-hbg="${k}">${n}</button>`).join("")}</div><p class="hint">Text only keeps an outline for bright skies.</p></div>
      <div class="panel"><div class="panel-title">Text color</div><div class="hud-sw">${HUD.COLORS.map(([k, c]) => `<button class="${(look.color || "ice") === k ? "on" : ""}" style="--c:${c}" data-hcol="${k}" title="${k}"></button>`).join("")}</div><p class="hint">Warning colors never change.</p></div>
    </div><p class="hint mt">To move pieces or add more, use <button class="linkish" data-hview="custom">Custom HUD</button>.</p>`;
}
const chk = (attr, on, label, help = "") => `<label class="opt-chk hud-ck"><input type="checkbox" class="chk" ${attr} ${on ? "checked" : ""}> ${label}${help ? " " + UIx.help(help) : ""}</label>`;
const rng = (attr, v, min, max, step, txt) => `<label class="hud-rg"><input type="range" ${attr} min="${min}" max="${max}" step="${step}" value="${v}"><b>${txt}</b></label>`;
function viewCustom(){
  const lay = L(), look = lay.look || {}, items = lay.items, s = H.st || {}, mons = s.monitors || [], m = mons[+cfg.monitor || 0] || {W: 1920, H: 1080};
  const sel = items.find(x => (x.id || x.type) === UI.sel), on = new Set(items.filter(x => !x.off).map(x => x.type));
  const pk = HUD.ITEMS[UI.pick] ? UI.pick : "party", pdef = HUD.ITEMS[pk];
  const p = lay.party || {}, f = {...Object.fromEntries(HUD.FIELDS.map(x => [x[0], true])), ...(p.fields || {})};
  const sz = typeof look.size === "number" ? look.size : (HUD.SIZES.find(z => z[0] === look.size) || HUD.SIZES[1])[2];
  setTimeout(() => { drawMap(); drawPick(); }, 0);
  const groups = [...new Set(HUD.ORDER.map(k => HUD.ITEMS[k].group))];
  return head() + `<div class="hud-cust">
    <div class="panel"><div class="panel-title">Items</div>
      <div class="hud-gal">
        <div class="hud-gl">${groups.map(g => `<div class="hud-gh">${esc(g)}</div>` + HUD.ORDER.filter(k => HUD.ITEMS[k].group === g).map(k =>
          `<button class="hud-row ${k === pk ? "on" : ""}" data-hpick="${k}"><b>${esc(HUD.ITEMS[k].name)}</b><span>${on.has(k) ? "✓" : ""}</span></button>`).join("")).join("")}</div>
        <div class="hud-gp">
          <div class="hud-gpv sky" data-hpick-pv></div>
          <b>${esc(pdef.name)}</b><p class="hint">${esc(pdef.desc)}</p>
          ${on.has(pk) ? `<p><span class="hud-on">On your HUD</span> <button class="linkish" data-hpickoff>Take it off</button></p>` : `<p><button class="btn primary sm" data-hpickadd>Add to HUD</button></p>`}
        </div>
      </div></div>
    <div class="panel"><div class="panel-title">Your screen ${s.setup ? "· HUD setup is open" : ""}</div>
      <div class="hud-map sky" style="aspect-ratio:${m.W}/${m.H}" data-hmap></div>
      <p class="hint">Drag pieces here. Click one to change it below.${s.setup ? " Changes show on your screen at once." : ""}</p>
      ${mons.length > 1 ? `<div class="seg">${mons.map((x, i) => `<button class="${(+cfg.monitor || 0) === i ? "on" : ""}" data-hmon="${i}">${i + 1}${x.primary ? " (main)" : ""} · ${x.W}×${x.H}</button>`).join("")}</div>` : ""}</div>
  </div>
  <div class="grid3 mt">
    ${sel ? `<div class="panel"><div class="panel-title">${esc(HUD.ITEMS[sel.type]?.name || sel.type)}</div>
      <div class="hud-f">Size ${rng("data-hisz", sel.scale || 1, .6, 2, .05, Math.round((sel.scale || 1) * 100) + "%")}</div>
      <div class="hud-f">Background <div class="seg">${[["", "Like the rest"], ["box", "Solid"], ["glass", "Glass"], ["text", "None"]].map(([k, n]) => `<button class="${(sel.bg || "") === k ? "on" : ""}" data-hibg="${k}">${n}</button>`).join("")}</div></div>
      <div class="hud-f">Box opacity ${rng("data-hibox", sel.box ?? look.box ?? .55, 0, 1, .05, Math.round((sel.box ?? look.box ?? .55) * 100) + "%")}</div>
      ${sel.type === "clock" ? `<div class="hud-f">Time <div class="seg">${[["", "24-hour"], ["1", "12-hour"]].map(([k, n]) => `<button class="${(sel.h12 ? "1" : "") === k ? "on" : ""}" data-hih12="${k}">${n}</button>`).join("")}</div></div>` : ""}
      ${HUD.hasWarn(sel.type) ? chk("data-hibad", sel.onlyBad, "Warning only") : ""}${sel.type === "sigscan" ? chk("data-hialways", sel.showNA, "Always show") : ""}
      ${chk("data-hioff", sel.off, "Hide it for now")}
      <button class="btn ghost sm" data-hidel>Take it off the HUD</button></div>`
      : `<div class="panel"><div class="panel-title">Piece</div><p class="hint" style="margin-top:0">Click a piece on Your screen to change its size, background and more.</p></div>`}
    <div class="panel"><div class="panel-title">Party</div>
      <div class="seg">${[["column", "Column"], ["row", "Row"]].map(([k, n]) => `<button class="${(p.shape || "column") === k ? "on" : ""}" data-hshape="${k}">${n}</button>`).join("")}</div>
      <div class="hud-f">New ${p.shape === "row" ? "row" : "column"} after ${rng("data-hwrap", p.wrap || 7, 2, 12, 1, (p.wrap || 7) + " boxes")}</div>
      <div class="hud-f">Order <div class="seg">${[["join", "Join order"], ["near", "On site first"], ["low", "Lowest health"]].map(([k, n]) => `<button class="${(p.order || "join") === k ? "on" : ""}" data-horder="${k}">${n}</button>`).join("")}</div></div>
      ${chk("data-hhideme", p.hideMe, "Leave my own box out")}
      <div class="hud-f">Each box shows</div>${HUD.FIELDS.map(([k, n]) => chk(`data-hfield="${k}"`, f[k], n)).join("")}</div>
    <div class="panel"><div class="panel-title">Look</div>
      <div class="hud-f">Size ${rng("data-hszr", sz, .6, 1.8, .05, Math.round(sz * 100) + "%")}</div>
      <div class="hud-f">Box opacity ${rng("data-hbox", look.box ?? .55, 0, 1, .05, Math.round((look.box ?? .55) * 100) + "%")}</div>
      <div class="hud-f">Text opacity ${rng("data-hto", look.text ?? 1, .3, 1, .05, Math.round((look.text ?? 1) * 100) + "%")}</div>
      <div class="hud-f">Background <div class="seg">${[["box", "Solid"], ["glass", "Glass"], ["text", "Text only"]].map(([k, n]) => `<button class="${(look.bg || "glass") === k ? "on" : ""}" data-hbg="${k}">${n}</button>`).join("")}</div></div>
      <div class="hud-f">Text outline <div class="seg">${[["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]].map(([k, n]) => `<button class="${(look.outline || "soft") === k ? "on" : ""}" data-hout="${k}">${n}</button>`).join("")}</div></div>
      <div class="hud-f">Text color <div class="hud-sw">${HUD.COLORS.map(([k, c]) => `<button class="${(look.color || "ice") === k ? "on" : ""}" style="--c:${c}" data-hcol="${k}" title="${k}"></button>`).join("")}</div></div></div>
  </div>
  <div class="grid2 mt">
    <div class="panel hud-share"><div class="panel-title">Share ${UIx.help("Copies this layout as text. A friend pastes it under Use a code. Fits any screen.")}</div>
      <div class="hud-btns"><button class="btn sm" data-hud="code">Copy share code</button><button class="btn sm ghost" data-hud="usecode">Use a code…</button></div></div>
    <div class="panel"><div class="panel-title">Saved layouts</div>
      <div class="hud-btns"><button class="btn sm" data-hud="saveas">Save layout as…</button>${cfg.saved.length ? `<select class="inp sm" data-hload><option value="">Load a layout…</option>${cfg.saved.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join("")}</select>` : ""}</div>
      <p class="hint">Saved layouts are also in the HUD menu on the taskbar (▾).</p></div>
  </div>`;
}
/* the picked item, drawn big on its own with sample data (a small virtual screen, so it fills the box) */
function drawPick(){
  const el = document.querySelector("[data-hpick-pv]"); if (!el) return;
  let r = el.querySelector(".hud-root"); if (!r){ r = document.createElement("div"); r.className = "hud-root"; el.appendChild(r); }
  // drawn on a big virtual screen, then zoomed so the piece fills the box whatever its size (a party column is tall)
  const W = 1600, Hh = 900;
  r.style.cssText = `width:${W}px;height:${Hh}px;inset:auto;left:0;top:0;transform-origin:0 0`;
  const lay = {...L(), party: {...(L().party || {}), shape: "column", wrap: 3}, items: [{id: "pick", type: UI.pick, x: .5, y: .5, a: "mc", ...(UI.pick === "clock" ? {h12: !!L().items.find(x => x.type === "clock")?.h12} : {})}]};
  const d = HUD.sample(); d.pic = picUrl;
  HUD.render(r, lay, d, {setup: true});
  const hi = r.querySelector(".hi"), w = hi?.offsetWidth || 200, h = hi?.offsetHeight || 60;
  const k = Math.min(el.clientWidth * .86 / w, el.clientHeight * .86 / h, 2.4);
  r.style.transform = `translate(${(el.clientWidth / 2 - W / 2 * k).toFixed(1)}px,${(el.clientHeight / 2 - Hh / 2 * k).toFixed(1)}px) scale(${k.toFixed(3)})`;
  clearTimeout(UI.pickT); if (document.contains(el)) UI.pickT = setTimeout(drawPick, 1000);   // live items (clock, pulse) keep moving
}
function drawMap(){
  const el = document.querySelector("[data-hmap]"); if (!el) return;
  const r = rootIn(el);
  const d = HUD.sample(); d.pic = id => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(`tex/ship.${id}.top.webp`)}`;
  HUD.render(r, L(), d, {setup: true, sel: UI.sel});
  dragIn(el, drawMap);
}
/* drag pieces in a small picture of the screen (HUD setup's map, Full's preview: KinaImma 12-20 21:35). The picture is
   the HUD drawn at screen size and scaled down, so positions are fractions of the box. After each move the piece is
   measured and nudged to where the pointer put it, whatever its anchor corner. */
function dragIn(el, redraw){
  if (el._drag) return; el._drag = true; el.classList.add("hud-drag");
  el.addEventListener("pointerdown", e => { const it0 = e.target.closest(".hi"); if (!it0) return; const it = L().items.find(x => (x.id || x.type) === it0.dataset.hid); if (!it) return;
    e.preventDefault(); el.setPointerCapture(e.pointerId); UI.sel = it0.dataset.hid; const b = it0.getBoundingClientRect();
    UI.mapDrag = {it, id: it0.dataset.hid, dx: e.clientX - b.left, dy: e.clientY - b.top, w: b.width, h: b.height, moved: false}; });
  el.addEventListener("pointermove", e => { const g = UI.mapDrag; if (!g) return; const R = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(R.width - g.w, e.clientX - R.left - g.dx)), y = Math.max(0, Math.min(R.height - g.h, e.clientY - R.top - g.dy));
    const cx = x + g.w / 2, cy = y + g.h / 2, hx = cx < R.width / 3 ? "l" : cx > R.width * 2 / 3 ? "r" : "c", vy = cy < R.height / 3 ? "t" : cy > R.height * 2 / 3 ? "b" : "m";
    g.it.a = vy + hx; g.it.x = +((hx === "l" ? x : hx === "r" ? x + g.w : cx) / R.width).toFixed(4); g.it.y = +((vy === "t" ? y : vy === "b" ? y + g.h : cy) / R.height).toFixed(4);
    g.moved = true; redraw();
    const p = el.querySelector(`.hi[data-hid="${CSS.escape(g.id)}"]`)?.getBoundingClientRect();
    if (p){ const ex = x - (p.left - R.left), ey = y - (p.top - R.top);
      if (Math.abs(ex) > .5 || Math.abs(ey) > .5){ g.it.x = +(g.it.x + ex / R.width).toFixed(4); g.it.y = +(g.it.y + ey / R.height).toFixed(4); redraw(); } } });
  const end = () => { const g = UI.mapDrag; if (!g) return; UI.mapDrag = null; if (g.moved) changed(); else App.render(); };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end); el.addEventListener("lostpointercapture", end);
}
function viewSettings(){
  const k = a => `<button class="btn sm ${UI.keyFor === a ? "primary" : "ghost"}" data-hkey="${a}">${UI.keyFor === a ? "Press the keys…" : keyName(a) ? esc(keyName(a)) : "Set"}</button>${keyName(a) ? ` <button class="linkish" data-hkeyclr="${a}">Clear</button>` : ""}`;
  return head() + `<div class="grid2">
    <div class="panel"><div class="panel-title">When it shows</div>
      ${chk("data-hset=\"autoHide\"", cfg.autoHide, "Only while Star Citizen is in front", "With the game running, the HUD hides whenever another window is in front. Without the game, it stays up.")}
      ${chk("data-hset=\"noCapture\"", cfg.noCapture, "Hide it from screen recording and streams", "OBS, Discord and other recorders won't see it. You still do.")}
      <p class="hint">Your clicks always go to the game. To move pieces, use <button class="linkish" data-hview="custom">Custom HUD</button>.</p></div>
    <div class="panel"><div class="panel-title">Hotkeys ${UIx.help(`They work while the game is in front. ${UIx.app} only listens for these keys and passes every key on.`)}</div>
      <div class="kv"><b>Show / hide</b><span>${k("show")}</span></div>
      ${App.debugTools() ? `<div class="kv"><b>Save what the signature scanner sees <span class="dbg-tag" title="Test builds only">Debug</span></b><span>${k("sigcap")}</span></div>` : ""}
      <p class="hint">None are set at first. Pick keys the game doesn't use, such as Ctrl + F10.</p></div></div>`;
}

/* ---------- share codes (KinaImma 12-21) ---------- */
const a0 = (q, a) => q(`[data-hud="${a}"]`);
async function copyCode(){
  try { const c = await HUD.toCode(L(), cfg.layoutName); await navigator.clipboard.writeText(c); App.toast("Share code copied"); }
  catch(e){ App.toast(String(e.message || e), true); }
}
function useCode(){
  App.modal("Use a HUD code", `<div class="field"><label>Code</label><textarea class="inp" id="mHudCode" rows="4" spellcheck="false" placeholder="ELHUD1.…"></textarea></div>
    <p class="hint">It replaces your current layout. Save yours first if you want to keep it.</p><p class="hint bad" id="mHudErr"></p>`,
    [{label: "Cancel", cls: "ghost"}, {label: "Use it", cls: "primary", onClick: m => {
      HUD.fromCode(m.querySelector("#mHudCode").value).then(r => {
        cfg.layout = r.layout; cfg.layoutName = r.name; changed();
        App.closeModal?.(); App.toast("HUD layout loaded" + (r.name ? ": " + r.name : ""));
      }).catch(e => { const x = m.querySelector("#mHudErr"); if (x) x.textContent = e.message; });
      return false; }}]);
}

/* ---------- events ---------- */
function setLook(k, v){ L().look = {...(L().look || {}), [k]: v}; changed(); }
function setParty(k, v, render = true){ L().party = {...(L().party || {}), [k]: v}; changed(render); }
function onClick(e){
  const t = e.target, q = s => t.closest(s); let el;
  if ((el = q("[data-hud]"))){ const a = el.dataset.hud;
    if (a === "toggle") return act({action: "show", on: !H.st?.on});
    if (a === "setup") return setupOn();
    if (a === "setupoff") return act({action: "setup", on: false});
    if (a === "saveas") return App.modal("Save this HUD layout", `<div class="field"><label>Name</label><input class="inp" id="mHudName" maxlength="24" value="${esc(cfg.layoutName || "")}" placeholder="e.g. Wing, Mining"></div>
      <p class="hint">Saved layouts are in the HUD menu on the taskbar (▾), to switch in one click.</p>`,
      [{label: "Cancel", cls: "ghost"}, {label: "Save", cls: "primary", onClick: m => { const name = m.querySelector("#mHudName").value.trim().slice(0, 24); if (!name) return false;
        cfg.saved = cfg.saved.filter(x => x.name !== name).concat({name, layout: JSON.parse(JSON.stringify(L()))}); cfg.layoutName = name; App.saveSettings(); App.toast("Saved " + name); App.render(); }}]); }
  if (a0(q, "code")) return copyCode();
  if (a0(q, "usecode")) return useCode();
  if ((el = q("[data-hview]"))){ App.nav(el.dataset.hview); return; }
  if ((el = q("[data-hpick]"))){ UI.pick = el.dataset.hpick; return App.render(); }
  if (q("[data-hpickadd]")){ addItem(UI.pick, true); return App.render(); }
  if (q("[data-hpickoff]")){ L().items = L().items.filter(x => x.type !== UI.pick); UI.sel = null; return changed(); }
  if ((el = q("[data-hih12]"))){ const s = L().items.find(x => (x.id || x.type) === UI.sel); if (s){ if (el.dataset.hih12) s.h12 = true; else delete s.h12; changed(); } return; }
  if ((el = q("[data-hpre]"))){ const keep = L(); cfg.layout = {...keep, ...HUD.fromPreset(el.dataset.hpre, keep), look: keep.look, level: keep.level}; cfg.layoutName = ""; return changed(); }
  if ((el = q("[data-hsize]"))) return setLook("size", el.dataset.hsize);
  if ((el = q("[data-hbg]"))) return setLook("bg", el.dataset.hbg);
  if ((el = q("[data-hcol]"))) return setLook("color", el.dataset.hcol);
  if ((el = q("[data-hout]"))) return setLook("outline", el.dataset.hout);
  if ((el = q("[data-hshape]"))) return setParty("shape", el.dataset.hshape);
  if ((el = q("[data-horder]"))) return setParty("order", el.dataset.horder);
  if ((el = q("[data-hsel]"))){ UI.sel = el.dataset.hsel; return App.render(); }
  const sel = () => L().items.find(x => (x.id || x.type) === UI.sel) || L().items[0];
  if ((el = q("[data-hibg]"))){ const s = sel(); if (s){ if (el.dataset.hibg) s.bg = el.dataset.hibg; else delete s.bg; changed(); } return; }
  if (q("[data-hidel]")){ const s = sel(); if (s){ L().items = L().items.filter(x => x !== s); UI.sel = null; changed(); } return; }
  if ((el = q("[data-hmon]"))){ cfg.monitor = +el.dataset.hmon; App.saveSettings(); return act({action: "monitor", monitor: cfg.monitor}); }
  if ((el = q("[data-hkey]"))){ UI.keyFor = UI.keyFor === el.dataset.hkey ? null : el.dataset.hkey; return App.render(); }
  if ((el = q("[data-hkeyclr]"))){ delete cfg.keys[el.dataset.hkeyclr]; App.saveSettings(); act({action: "hotkeys", keys: cfg.keys}); return; }
}
function onChange(e){
  const t = e.target, d = t.dataset;
  if (d.hfield !== undefined){ L().party = {...(L().party || {}), fields: {...(L().party?.fields || {}), [d.hfield]: t.checked}}; return changed(false); }
  if (d.hhideme !== undefined) return setParty("hideMe", t.checked, false);
  if (d.hitem !== undefined){ const k = d.hitem, it = L().items.find(x => x.type === k);
    if (t.checked && !it) L().items.push({id: k + "-" + Date.now().toString(36), type: k, x: .5, y: .5, a: "mc"});
    if (!t.checked) L().items = L().items.filter(x => x.type !== k);
    return changed(false); }
  if (d.hset){ cfg[d.hset] = t.checked; App.saveSettings(); return act({action: d.hset === "autoHide" ? "autohide" : "nocapture", on: t.checked}); }
  const s = L().items.find(x => (x.id || x.type) === UI.sel) || L().items[0];
  if (d.hibad !== undefined && s){ s.onlyBad = t.checked; return changed(false); }
  if (d.hialways !== undefined && s){ s.showNA = t.checked; return changed(false); }
  if (d.hioff !== undefined && s){ s.off = t.checked; return changed(); }
  if (d.hload !== undefined && t.value !== "") return useSaved(+t.value);
}
/* sliders: live while dragging, one new version when let go */
function onInput(e){
  const t = e.target, d = t.dataset, v = +t.value, lab = t.parentElement.querySelector("b");
  const show = s => { if (lab) lab.textContent = s; };
  if (d.hwrap !== undefined){ L().party = {...(L().party || {}), wrap: v}; show(v + " boxes"); }
  else if (d.hszr !== undefined){ L().look = {...L().look, size: v}; show(Math.round(v * 100) + "%"); }
  else if (d.hbox !== undefined){ L().look = {...L().look, box: v}; show(Math.round(v * 100) + "%"); }
  else if (d.hto !== undefined){ L().look = {...L().look, text: v}; show(Math.round(v * 100) + "%"); }
  else { const s = L().items.find(x => (x.id || x.type) === UI.sel) || L().items[0]; if (!s) return;
    if (d.hisz !== undefined){ s.scale = v; show(Math.round(v * 100) + "%"); }
    else if (d.hibox !== undefined){ s.box = v; show(Math.round(v * 100) + "%"); }
    else return; }
  previews(); clearTimeout(UI.slide); UI.slide = setTimeout(() => changed(false), 250);
}
/* recording a hotkey: modifiers plus one key */
document.addEventListener("keydown", e => {
  if (!UI.keyFor || !here()) return;
  e.preventDefault(); e.stopPropagation();
  if (e.key === "Escape"){ UI.keyFor = null; return App.render(); }
  if (/^(Control|Shift|Alt|Meta)$/.test(e.key)) return;
  const c = e.code, key = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F\d{1,2}$/.test(c) ? c : /^Numpad\d$/.test(c) ? c : ({Home: "Home", End: "End", Insert: "Insert", Delete: "Delete", PageUp: "PageUp", PageDown: "PageDown", Pause: "Pause", ScrollLock: "ScrollLock"})[c];
  if (!key) return App.toast("That key can't be a hotkey. Try an F key or a letter with Ctrl.", true);
  const name = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", key].filter(Boolean).join("+");
  if (!/^F\d/.test(key) && !e.ctrlKey && !e.altKey) return App.toast("Add Ctrl or Alt, so typing in the game doesn't set it off.", true);
  cfg.keys = {...cfg.keys, [UI.keyFor]: name}; UI.keyFor = null; App.saveSettings();
  act({action: "hotkeys", keys: cfg.keys});
}, true);

/* other apps: Home's status line, Fleet's "Show on HUD", Interlink's "Add to HUD" */
function homeRow(){ const s = H.st; if (!s?.available) return null;
  const st = stateOf(); return ["HUD", s.on ? (s.setup ? "Setting up" : s.shown ? "On" : "On · waiting for the game") + (cfg.layoutName ? " · " + cfg.layoutName + " layout" : "") : "Off", s.on ? "hud" : ""]; }
function showParty(){
  if (!L().items.some(x => x.type === "party")) L().items.push({id: "party", type: "party", x: .012, y: .2, a: "tl"});
  else for (const x of L().items) if (x.type === "party") x.off = false;
  changed(false); act({action: "show", on: true}); App.toast("Your party is on the HUD");
}

/* Interlink panels (12-21): put the matching HUD item on, in the middle, and show the HUD */
function addItem(type, quiet){
  if (!HUD.ITEMS[type]) return;
  if (type === "party") return showParty();
  const name = HUD.ITEMS[type].name, it = L().items.find(x => x.type === type);
  if (it && !it.off){ App.toast(name + " is already on your HUD"); return; }
  if (it) it.off = false; else L().items.push({id: type + "-" + Date.now().toString(36), type, x: .5, y: .5, a: "mc"});
  UI.sel = it?.id || L().items.at(-1).id;
  changed(!!quiet); act({action: "show", on: true}); App.toast(name + (quiet ? " added. Drag it into place on Your screen." : " added to your HUD. Drag it into place in HUD › Custom HUD."));
}

App.register({
  id: "hud", name: "HUD", tagline: "Your in-game overlay", icon: "◫", theme: "fleet", rgb: "95,227,255",
  desc: "Party, ship and performance over the game: pick a layout, drag pieces anywhere, set it up even with the game closed.",
  ui: UI, init,
  nav: () => [["HUD"], ["simple", "◫", "Simple HUD"], ["custom", "⌖", "Custom HUD"], ["settings", "⚙", "Settings"]],
  current: () => view(),
  onNav: k => { UI.view = k; if (k === "simple" || k === "custom") L().level = k === "simple" ? "simple" : "full"; },
  render: () => ({simple: viewSimple, custom: viewCustom, settings: viewSettings}[view()])(),
  onClick, onChange, onInput,
  badge: () => H.st?.on ? "on" : "",
  sideFoot: () => `HUD · ${stateOf().t.replace(/^HUD ?·? ?/, "")}`,
  homeRow, showParty, addItem, state: () => H.st,
});
})();

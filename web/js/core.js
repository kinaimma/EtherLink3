"use strict";
/* =====================================================================
   SC · Ether Link core: feature registry, shell, theming, settings, modal,
   toast, focus-preserving render and shared helpers.
   ===================================================================== */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"");
const fmt = n => { n = +n || 0; return Number.isInteger(n) ? String(n) : String(+n.toFixed(2)); };
const fmtNum = (n, d = 0) => (n == null || isNaN(n)) ? "—" : Number(n).toLocaleString(undefined, {maximumFractionDigits:d, minimumFractionDigits:0});
const EPS = 1e-9;
function timeAgo(t){
  const d = (Date.now() - new Date(t).getTime()) / 1000;
  if (!isFinite(d)) return "";
  if (d < 90) return "just now";
  if (d < 3600) return Math.round(d / 60) + "m ago";
  if (d < 86400 * 2) return Math.round(d / 3600) + "h ago";
  return Math.round(d / 86400) + "d ago";
}
function mmss(ms){ ms = Math.max(0, ms|0); const s = Math.round(ms / 1000); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60; return (h ? h + ":" + String(m).padStart(2,"0") : m) + ":" + String(r).padStart(2,"0"); }
/* nap(ms): a pause that still ends on time while the page is hidden (the game in front or the window minimised).
   A hidden page's own timers are held back to once a minute after five minutes, so the cache build's picture drawing,
   which pauses a little between pictures, crawled while the player was in the game. A worker's timers aren't held
   back; plain setTimeout is the fallback. loadImg loads a picture without img.decode(), which a hidden page may defer. */
const nap = (() => {
  let w = null, seq = 0; const wait = new Map();
  try { w = new Worker("/js/tick-worker.js"); w.onmessage = (e) => { const r = wait.get(e.data); wait.delete(e.data); r?.(); }; w.onerror = () => { w = null; for (const r of wait.values()) r(); wait.clear(); }; } catch { w = null; }
  return (ms) => new Promise(r => { if (!w) return setTimeout(r, ms); const id = ++seq; wait.set(id, r); w.postMessage({id, ms}); });
})();
const loadImg = (src) => new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("picture didn't load")); i.src = src; });
window.nap = nap;

function debounce(fn, ms){ let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

const QS = new URLSearchParams(location.search);
/* Feature groups for the menu. Features not listed land in "More". */
const GROUPS = [
  ["Ships & combat", ["shipyard", "intel", "armory", "outfits"]],
  ["Items & crafting", ["items", "tracker", "blueprints", "wikelo"]],
  ["Missions & factions", ["missions"]],
  ["Trade & industry", ["uex", "cargo", "mining"]],
  ["Navigation & cockpit", ["starmap", "telemetry", "radio", "mfd"]],
  ["App", ["systems", "about"]],
];
const App = {
  token: QS.get("t"),
  /* a pop-out window shows one feature next to the main window */
  popped: QS.get("pop") === "1",
  winId: (() => { try { let w = sessionStorage.getItem("el.win"); if (!w){ w = Math.random().toString(36).slice(2, 10); sessionStorage.setItem("el.win", w); } return w; } catch(e){ return Math.random().toString(36).slice(2, 10); } })(),
  get desktop(){ return !!this.token && location.protocol.startsWith("http"); },
  features: [], byId: {}, cur: null, settings: {}, info: {},
  main: null,

  register(f){ f.ui = f.ui || {}; this.features.push(f); this.byId[f.id] = f; },

  /* ---------- backend calls ---------- */
  async api(path, opts = {}){
    if (!this.desktop) throw new Error("Desktop backend not available (open this through SCEtherLink.exe)");
    const headers = Object.assign({"X-Token": this.token}, opts.headers || {});
    let body = opts.body;
    if (opts.json !== undefined){ body = JSON.stringify(opts.json); headers["Content-Type"] = "application/json"; }
    const r = await fetch(path, {method: opts.method || (body ? "POST" : "GET"), headers, body, keepalive: !!opts.keepalive, signal: opts.signal});
    if (!r.ok){ let t = ""; try { t = await r.text(); } catch(e){} const err = new Error(t.trim() || ("HTTP " + r.status)); err.status = r.status; throw err; }
    const ct = r.headers.get("Content-Type") || "";
    const out = ct.includes("json") ? await r.json() : await r.text();
    if (out && typeof out === "object" && !Array.isArray(out)) Object.defineProperty(out, "__cache", {value: r.headers.get("X-Cache"), enumerable: false});
    return out;
  },
  wiki(path, params = {}){
    const q = new URLSearchParams({p: path});
    for (const [k,v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, v);
    return this.api("/api/wiki?" + q.toString());
  },
  openExternal(url){
    if (this.desktop) this.api("/api/open-external?u=" + encodeURIComponent(url)).catch(() => window.open(url, "_blank"));
    else window.open(url, "_blank", "noopener");
  },

  /* ---------- settings (JSON next to the exe, or localStorage) ---------- */
  async loadSettings(){
    try {
      if (this.desktop) this.settings = await this.api("/api/settings");
      else this.settings = JSON.parse(localStorage.getItem("scc.settings") || "{}");
    } catch(e){ this.settings = {}; }
    if (!this.settings || typeof this.settings !== "object") this.settings = {};
    this._snap = {};
    for (const [k, v] of Object.entries(this.settings)) this._snap[k] = JSON.stringify(v);
  },
  _snap: {},
  sec(name){ return this.settings[name] = this.settings[name] || {}; },
  /* the time of day everywhere in the app: 12-hour with AM/PM unless Systems › 24-hour clock is on.
     parts=true returns [time, "AM"|"PM"|""] so a big clock can style the suffix on its own */
  clock(d = new Date(), sec = false, parts = false){
    const p = n => String(n).padStart(2, "0"), h = d.getHours(), s = sec ? ":" + p(d.getSeconds()) : "";
    if (this.settings.app?.clock24) return parts ? [`${p(h)}:${p(d.getMinutes())}${s}`, ""] : `${p(h)}:${p(d.getMinutes())}${s}`;
    const t = `${h % 12 || 12}:${p(d.getMinutes())}${s}`, ap = h < 12 ? "AM" : "PM";
    return parts ? [t, ap] : `${t} ${ap}`;
  },
  saveSettings: null,
  /* Only the sections this window changed are sent; the server merges them
     into the file, so two windows never overwrite each other's sections. */
  async _saveSettingsNow(){
    const changed = {};
    for (const [k, v] of Object.entries(this.settings)){ const j = JSON.stringify(v); if (j !== this._snap[k]) changed[k] = v; }
    for (const k of Object.keys(this._snap)) if (!(k in this.settings)) changed[k] = null;
    const keys = Object.keys(changed);
    if (!keys.length) return this.setStatus("saved");
    try {
      if (this.desktop) await this.api("/api/settings?merge=1", {method:"POST", body:JSON.stringify(changed), headers:{"Content-Type":"application/json"}, keepalive:true});
      else localStorage.setItem("scc.settings", JSON.stringify(this.settings, null, 1));
      for (const k of keys){ if (changed[k] === null) delete this._snap[k]; else this._snap[k] = JSON.stringify(changed[k]); }
      this.broadcast("settings", changed);
      this.setStatus("saved");
    } catch(e){ this.setStatus("error", e.message); }
  },

  /* ---------- talk to the app's other windows ---------- */
  bus: null,
  broadcast(type, data){ try { this.bus?.postMessage({type, data, from: this.winId}); } catch(e){} },
  onBus(msg){
    if (!msg || msg.from === this.winId) return;
    if (msg.type === "settings"){
      for (const [k, v] of Object.entries(msg.data || {})){
        if (v === null){ delete this.settings[k]; delete this._snap[k]; }
        else { this.settings[k] = v; this._snap[k] = JSON.stringify(v); }
      }
    }
    for (const f of this.features) { try { f.onSync?.(msg.type, msg.data); } catch(e){ console.error(f.id, e); } }
    if (msg.type === "settings" && !document.activeElement?.matches?.("input, textarea, select")) this.queueRender();
  },
  /* open a feature (and view) in its own window */
  popOut(id, view){
    if (!this.desktop) return this.toast("Pop-out windows need the desktop app (SCEtherLink.exe).", true);
    this.closeDrawer();
    this.api("/api/window?f=" + encodeURIComponent(id) + (view ? "&v=" + encodeURIComponent(view) : ""))
      .then(() => this.toast("Opened " + (this.byId[id]?.name || id) + " in a new window"))
      .catch(e => this.toast("Couldn't open a window: " + e.message, true));
  },

  /* ---------- status pill ---------- */
  setStatus(kind, msg){
    const el = $("#saveStatus");
    el.className = "save-status " + kind;
    el.textContent = kind === "saved" ? "SAVED" : kind === "pending" ? "SAVING…" : kind === "error" ? "SAVE FAILED" : kind.toUpperCase();
    el.title = msg || (this.desktop ? "Saved next to SCEtherLink.exe" : "Saved in this browser");
  },

  /* ---------- locks (Ether Link 3) ----------
     An app that shows models built from the game files opens once the cache build has made the sets it needs; until
     then it shows the build's progress instead (and stays off the taskbar). Nothing is built on demand for it. */
  LOCKS: {outfits: ["outfits", "outfitpics"], armory: ["fps", "weapons", "itempics"], shipyard: ["ships", "weapons", "paints", "pictures", "itempics"], intel: ["ships", "intel"], cargo: ["ships", "cargo"]},
  locked(id){ const sets = this.LOCKS[id]; return !!sets && this.desktop && sets.some(s => !GameCache.ready(s)); },
  // single views of an otherwise open app (Armory's ship weapon and component 3D views: models the cache build makes)
  VIEW_LOCKS: {armory: {viewer: ["fps"], sviewer: ["weapons"], cviewer: ["weapons"]}},
  viewLocked(f){ const sets = this.VIEW_LOCKS[f.id]?.[f.ui?.view]; return !!sets && this.desktop && sets.some(s => !GameCache.ready(s)) ? sets : null; },
  lockView(f, only){
    const st = GameCache.st || {}, sets = only || this.LOCKS[f.id] || [];
    const rows = sets.map(id => { const s = st.sets?.find(x => x.id === id) || {label: id, done: 0, total: 0};
      const ok = GameCache.ready(id), pc = ok ? 100 : s.total ? s.done / s.total * 100 : 0;
      return `<div class="lk-row ${ok ? "ok" : s.state || ""}"><span>${esc(s.label)}</span><b>${ok ? "READY" : s.total ? `${s.done} / ${s.total}` : s.state === "running" ? "…" : "WAITING"}</b><i><em style="width:${pc}%"></em></i></div>`; }).join("");
    return `<div class="lk-page" style="--f-rgb:${f.rgb}"><div class="lk-card">
      <div class="lk-ic">${f.icon}</div><div class="lk-h">${esc(((only && f.nav?.().find(n => n[0] === f.ui.view)?.[2]) || f.name).toUpperCase())} · LOCKED</div>
      ${!st.game && !st.fallback ? `<p class="lk-p">${only ? "This view" : esc(f.name)} is built from your Star Citizen files, and no game folder was found. Set it in <button class="linkish" data-feature-go="systems">Systems → Game folder</button>, or import a game cache made on another PC (Systems → Game folder → Import cache).</p>`
        : `<p class="lk-p">${only ? "This view" : esc(f.name)} opens as soon as the game cache has what it needs from your game files.</p>`}
      ${rows}
      ${GameCache.whyText() ? `<p class="lk-p lk-why">${esc(GameCache.whyText())}</p>` : ""}
      <p class="lk-foot">${Math.max(st.eta || 0, GameCache.picEta()) > 0 ? `About ${Math.ceil(Math.max(st.eta || 0, GameCache.picEta()) / 60)} min left · ` : ""}<button class="linkish" data-cachewatch="1">Watch the build</button></p></div></div>`;
  },

  /* ---------- shell ---------- */
  switchTo(id, opts = {}){
    const f = this.byId[id] || this.features[0];
    if (this.cur && this.cur !== f) Term.access(f);
    if (this.cur && this.cur !== f) this.cur.leave?.();
    this.cur = f;
    document.body.dataset.theme = f.theme; document.body.dataset.curapp = f.id;
    $("#brandSub").textContent = f.name.toUpperCase() + (f.tagline ? " · " + f.tagline.toUpperCase() : "");
    if (this.popped) document.title = f.name + " · SC Ether Link";
    else {
      try { localStorage.setItem("scc.lastFeature", f.id); } catch(e){}
      if (this.sec("app").lastFeature !== f.id){ this.sec("app").lastFeature = f.id; this.saveSettings(); }
    }
    this.closeDrawer();
    f.enter?.();
    Warm.now(f);   // everything this app's pages need starts loading now, not page by page
    this.render();
    if (!opts.keepScroll) this.main.scrollTop = 0;
    this.pushHistory();
  },
  nav(key){
    const f = this.cur;
    if (f.onNav) { if (f.onNav(key) === false) return; }
    else f.ui.view = key;
    this.closeDrawer();
    Term.enter();
    this.render(); this.main.scrollTop = 0;
    this.pushHistory();
  },

  /* ---------- back / forward (Back button, mouse back button, Alt+Left) ---------- */
  _restoring: false,
  viewKey(){ const f = this.cur; return f.current ? f.current() : f.ui.view; },
  viewLabel(fid, key){
    const f = this.byId[fid]; if (!f) return "";
    const item = f.nav().find(n => n.length > 1 && n[0] === key);
    return f.name + (item ? " · " + item[2] : "");
  },
  navState(prev){ return {f: this.cur.id, v: this.viewKey(), sc: 0, prev: prev || null, d: (history.state?.d || 0) + (prev ? 1 : 0)}; },
  pushHistory(){
    if (this._restoring || !this.cur) return;
    const cur = history.state;
    const st = this.navState();
    if (cur && cur.f === st.f && cur.v === st.v) return;
    if (!cur){ history.replaceState(st, ""); return this.updateBack(); }
    history.replaceState({...cur, sc: this._lastScroll ?? 0}, "");
    history.pushState({...st, prev: {f: cur.f, v: cur.v}, d: (cur.d || 0) + 1}, "");
    this.updateBack();
  },
  syncHistory(){ if (history.state && this.cur){ history.replaceState({...history.state, f: this.cur.id, v: this.viewKey()}, ""); this.updateBack(); } },
  restore(st){
    if (!st || !this.byId[st.f]) return;
    this._restoring = true;
    try {
      if (this.cur?.id !== st.f) this.switchTo(st.f);
      const f = this.cur;
      if (st.v && this.viewKey() !== st.v){ if (f.onNav) f.onNav(st.v); else f.ui.view = st.v; this.render(); }
      this.main.scrollTop = st.sc || 0;
    } finally { this._restoring = false; }
    this.updateBack();
  },
  updateBack(){
    const b = $("#backBtn"), p = history.state?.prev;
    if (!b) return;
    b.classList.toggle("on", !!p);
    if (p) { const label = this.viewLabel(p.f, p.v); b.innerHTML = `<span>◂</span> ${esc(label)}`; b.title = "Back to " + label + " (mouse back button or Alt+←)"; }
  },
  /* ---------- feature menu: search, pinned, groups, pop-out ---------- */
  menuQ: "",
  pins(){ const p = this.settings.app?.pins; return Array.isArray(p) ? p.filter(id => this.byId[id] && !this.byId[id].hidden) : []; },
  togglePin(id){
    const p = this.pins(), i = p.indexOf(id);
    if (i >= 0) p.splice(i, 1); else p.push(id);
    this.sec("app").pins = p; this.saveSettings(); this.renderDrawerBody();
  },
  menuGroups(){
    const seen = new Set(), out = [];
    for (const [name, ids] of GROUPS){
      const fs = ids.map(id => this.byId[id]).filter(Boolean);
      fs.forEach(f => seen.add(f.id));
      if (fs.length) out.push([name, fs]);
    }
    const rest = this.features.filter(f => !seen.has(f.id) && !f.hidden);
    if (rest.length) out.push(["More", rest]);
    return out;
  },
  featTile(f, pinned){
    const lk = this.locked(f.id);
    const badge = lk ? "🔒 CACHING" : f.badge && f.badge();
    return `<div class="feat ${f === this.cur ? "on" : ""} ${lk ? "locked" : ""}" style="--f-rgb:${f.rgb}">
      <button class="feat-main" data-feature="${f.id}" title="${esc(f.desc || "")}"><span class="fi">${f.icon}</span><span class="ft"><b class="fn">${esc(f.name)}</b><span class="fd">${esc(f.tagline || "")}</span></span>${badge ? `<span class="fb">${esc(badge)}</span>` : ""}</button>
      <span class="feat-acts"><button class="fa ${pinned ? "on" : ""}" data-pin="${f.id}" title="${pinned ? "Unpin" : "Pin to the top"}">${pinned ? "★" : "☆"}</button>${this.desktop ? `<button class="fa" data-popout="${f.id}" title="Open in its own window">⧉</button>` : ""}</span>
    </div>`;
  },
  renderDrawerBody(){
    const body = $("#drawerBody"); if (!body) return;
    const q = this.menuQ.trim().toLowerCase(), pins = this.pins();
    let h = "";
    if (q){
      const hits = this.features.filter(f => !f.hidden && [f.name, f.tagline, f.desc, f.id].join(" ").toLowerCase().includes(q));
      h = hits.length ? `<div class="feat-grid">${hits.map(f => this.featTile(f, pins.includes(f.id))).join("")}</div>`
        : `<p class="menu-none">No feature matches “${esc(this.menuQ)}”.</p>`;
    } else {
      if (pins.length) h += `<h2>Pinned</h2><div class="feat-grid">${pins.map(id => this.featTile(this.byId[id], true)).join("")}</div>`;
      for (const [name, fs] of this.menuGroups()) h += `<h2>${esc(name)}</h2><div class="feat-grid">${fs.map(f => this.featTile(f, pins.includes(f.id))).join("")}</div>`;
    }
    body.innerHTML = h;
  },
  renderDrawer(){
    $("#drawer").innerHTML = `<div class="menu-top"><input class="inp menu-q" id="menuQ" placeholder="Find a feature…  (Ctrl+K)" value="${esc(this.menuQ)}" autocomplete="off" spellcheck="false">
      ${this.desktop && this.cur ? `<button class="btn ghost sm" data-popout="${this.cur.id}" data-popview="1" title="Open the page you're on in its own window">⧉ Pop out this page</button>` : ""}</div>
      <div id="drawerBody"></div><div class="side-nav-mobile"><h2>${esc(this.cur?.name || "")}</h2>${this.sideNavHtml()}</div>`;
    this.renderDrawerBody();
  },
  sideNavHtml(){
    const f = this.cur; if (!f) return "";
    const curKey = f.current ? f.current() : f.ui.view;
    return f.nav().map(n => {
      if (n.length === 1) return `<div class="nav-sec">${esc(n[0])}</div>`;
      const [key, ic, label, count, lvl] = n; const c = typeof count === "function" ? count() : count;
      const grpOn = lvl === "sub" && String(curKey).startsWith("slot:") && f.navGroupOf?.(curKey) === key;   // parent of the open slot
      return `<button class="nav-btn ${lvl || ""} ${curKey === key ? "on" : ""} ${grpOn ? "open" : ""}" data-nav="${esc(key)}"><span class="ic">${ic}</span>${esc(label)}${c !== undefined && c !== null && c !== "" ? `<span class="badge">${esc(c)}</span>` : ""}</button>`;
    }).join("");
  },
  renderSidebar(){
    const f = this.cur;
    $("#sidebar").innerHTML = `<div class="side-feature"><span class="sfi">${f.icon}</span><div><div class="sfn">${esc(f.name)}</div><div class="sfd">${esc(f.tagline || "")}</div></div></div>`
      + this.sideNavHtml() + (f.sideFoot ? `<div class="side-foot">${f.sideFoot()}</div>` : "") + Term.readout();
    if (document.body.classList.contains("drawer-open")) this.renderDrawer();
  },
  render(soft){
    const main = this.main, f = this.cur;
    const vl = this.viewLocked(f), lk = this.locked(f.id) || !!vl;
    const body = lk ? this.lockView(f, vl) : f.render(), wide = !lk && (typeof f.wide === "function" ? f.wide() : !!f.wide);
    const html = `<div class="wrap${wide ? " wide" : ""}">${body}</div>`;
    if (soft && html === this._lastHtml && f === this._lastF) return;   // live refresh with nothing new to show: leave the DOM alone
    this._lastHtml = html; this._lastF = f;
    const ae = document.activeElement;
    let focus = null;
    if (ae && main.contains(ae) && ae.dataset.fkey){ focus = {k: ae.dataset.fkey}; try { focus.s = ae.selectionStart; focus.e = ae.selectionEnd; } catch(e){} }
    const top = main.scrollTop;
    const inner = [...main.querySelectorAll("[data-keepscroll]")].map(el => [el.dataset.keepscroll, el.scrollTop, el.scrollLeft]);   // lists that scroll on their own
    main.innerHTML = html;
    main.scrollTop = top;
    for (const [k, t, l] of inner){ const el = main.querySelector(`[data-keepscroll="${CSS.escape(k)}"]`); if (el){ el.scrollTop = t; el.scrollLeft = l; } }
    if (focus){
      const el = main.querySelector(`[data-fkey="${CSS.escape(focus.k)}"]`);
      if (el){ el.focus();
        try { if (focus.s != null) el.setSelectionRange(focus.s, focus.e);
          else if (el.type === "number"){ el.type = "text"; el.setSelectionRange(el.value.length, el.value.length); el.type = "number"; } } catch(e){} }   // number fields can't report their caret: keep it at the end
    }
    this.renderSidebar();
    if (!lk) f.after?.();
  },
  _rq: false,
  queueRender(){ if (this._rq) return; this._rq = true; setTimeout(() => { this._rq = false; this.render(); }, 0); },
  openDrawer(focus){
    if (document.body.classList.contains("cv-open")) return;   // the cache build screen is up
    this.menuQ = ""; this.renderDrawer(); document.body.classList.add("drawer-open");
    if (focus) setTimeout(() => $("#menuQ")?.focus(), 30);
  },
  closeDrawer(){ document.body.classList.remove("drawer-open"); },
  toggleDrawer(){ if (document.body.classList.contains("cv-open")) return; document.body.classList.contains("drawer-open") ? this.closeDrawer() : this.openDrawer(); },

  /* ---------- modal & toast ---------- */
  modal(title, body, buttons){
    const m = $("#modal");
    m.innerHTML = `<div class="panel"><h3>${esc(title)}</h3><div>${body}</div><div class="mfoot">${buttons.map((b,i) => `<button class="btn ${b.cls || ""}" data-mb="${i}">${esc(b.label)}</button>`).join("")}</div></div>`;
    m.classList.remove("hidden");
    m.onclick = e => {
      if (e.target === m) return this.closeModal();
      const b = e.target.closest("[data-mb]"); if (!b) { if (!this.linkClick(e, true)) this.cur?.onModalClick?.(e); return; }
      const fn = buttons[+b.dataset.mb].onClick;
      if (!fn || fn(m) !== false) this.closeModal();
    };
    setTimeout(() => m.querySelector(".btn.primary, .btn.good, .btn")?.focus(), 0);
  },
  closeModal(){ $("#modal").classList.add("hidden"); $("#modal").innerHTML = ""; },
  /* shared link handling for the page and for popups: external links, copy buttons and
     cross-feature links (items, materials, missions, other pages). Returns true when handled.
     Links that open another page close the popup first. */
  linkClick(e, inModal){
    const t = e.target;
    const ext = t.closest("a[href^='http']");
    if (ext){ e.preventDefault(); this.openExternal(ext.href); return true; }
    const cp = t.closest("[data-copy]");
    if (cp){ copyText(cp.dataset.copy).then(ok => { if (ok){ cp.textContent = "✓ Copied"; cp.classList.add("done"); setTimeout(() => { cp.textContent = "⧉ Copy"; cp.classList.remove("done"); }, 1600); } else App.toast("Couldn't copy. Select the text and press Ctrl+C.", true); }); return true; }
    const go = t.closest("[data-nav-go], [data-mat], [data-mission], [data-feature-go]");
    if (!go) return false;
    e.stopPropagation();
    if (inModal) this.closeModal();
    const d = go.dataset;
    if (d.navGo) this.nav(d.navGo);
    else if (d.mat) this.openMaterial(d.mat);
    else if (d.mission) this.byId.missions?.open(d.mission, d.mtitle || "");
    else { this.switchTo(d.featureGo); if (d.view){ this.cur.ui.view = d.view; this.render(); this.syncHistory(); } }
    return true;
  },
  _tt: null,
  /* a material, ore or item name that opens the most useful page: Regolith for anything minable, Item Finder otherwise */
  matLink(name, label){ return `<button class="linkish mat-link" data-mat="${esc(name)}" title="Where to get ${esc(name)}">${esc(label ?? name)}</button>`; },
  openMaterial(name){
    const mining = this.byId.mining;
    if (mining?.hasOre?.(name)) return mining.showOre(name);
    return this.byId.items?.searchFor(String(name).replace(/\s*\((ore|raw)\)\s*$/i, ""));
  },
  toast(msg, err){ const t = $("#toast"); t.textContent = msg; t.className = "toast show" + (err ? " err" : ""); clearTimeout(this._tt); this._tt = setTimeout(() => t.className = "toast", 3400); },

  /* ---------- anti-AFK chip (visible from every feature) ---------- */
  afk: null,
  async pollAfk(){
    if (!this.desktop) return;
    try { this.afk = await this.api("/api/afk"); } catch(e){ return; }
    const chip = $("#afkChip"), on = !!this.afk.running;
    chip.classList.add("ready"); chip.classList.toggle("on", on);
    $("#afkSw").setAttribute("aria-checked", String(on));
    const txt = on ? "AFK " + (this.afk.nextInMs != null ? mmss(this.afk.nextInMs) : "ON") : "AFK OFF";
    if ($("#afkTxt").textContent !== txt) $("#afkTxt").textContent = txt;
    this.byId.systems?.afkTick?.();
  },

  /* ---------- boot ---------- */
  async boot(){
    this.main = $("#main");
    setTimeout(() => Term.init(), 0);
    // the ship cache build (Ether Link 3): the boot screen shows it; without the boot animation it opens on its own
    if (new URLSearchParams(location.search).get("t")) setTimeout(() => {
      if (typeof Boot !== "undefined" && Boot.playing) return;
      GameCache.fetch().then(() => { if (GameCache.active() && typeof Boot !== "undefined") Boot.cacheView(null); });
    }, 600);
    // the safety-net chip: the server finds out a build is unreadable a few seconds after start (when it opens it)
    if (new URLSearchParams(location.search).get("t")) for (const ms of [12000, 45000]) setTimeout(() => { if (!GameCache.active()) GameCache.fetch(); }, ms);
    this.saveSettings = debounce(() => this._saveSettingsNow(), 500);
    const realSave = this.saveSettings;
    this.saveSettings = () => { this.setStatus("pending"); realSave(); };
    if (this.popped) document.body.classList.add("popped");
    try { this.bus = new BroadcastChannel("ether-link"); this.bus.onmessage = e => this.onBus(e.data); } catch(e){}
    await this.loadSettings();
    if (this.desktop) { try { this.info = await this.api("/api/info"); } catch(e){} }
    for (const f of this.features) { try { await f.init?.(); } catch(e){ console.error(f.id, e); } }
    let last = this.settings.app?.startup || this.settings.app?.lastFeature;
    try { last = last || localStorage.getItem("scc.lastFeature"); } catch(e){}
    if (this.popped && this.byId[QS.get("f")]) last = QS.get("f");
    this.setStatus("saved");
    this.bindEvents();
    // Ether Link 3: a window always opens on the home screen (f-home.js); pop-outs open their own app
    this.switchTo(this.popped && this.byId[last] ? last : "home");
    const v = this.popped && QS.get("v");
    if (v && v !== this.viewKey()){ if (this.cur.onNav) this.cur.onNav(v); else this.cur.ui.view = v; this.render(); this.syncHistory(); }
    // the AFK chip: every second while Anti-AFK runs (its countdown), every 5 s otherwise
    const afkLoop = () => this.pollAfk().finally(() => setTimeout(afkLoop, this.afk?.running ? 1000 : 5000));
    if (window.EL_EDITION !== "interlink") afkLoop();   // Interlink Portable has no Anti-AFK
    /* background mode (Ether Link 3.0.0, a companion beside a heavy game): when this window hasn't had focus for 3 s,
       the decorative CSS animations pause (scan sweeps, glows, tapes) so the GPU and CPU stay with the game. Live
       readouts keep updating; they're driven by script, not these animations. */
    let bgT = 0;
    const bg = on => { clearTimeout(bgT); if (on) bgT = setTimeout(() => document.body.classList.add("el-bg"), 3000); else document.body.classList.remove("el-bg"); };
    window.addEventListener("blur", () => bg(true)); window.addEventListener("focus", () => bg(false));
    document.addEventListener("visibilitychange", () => bg(document.hidden || !document.hasFocus()));
    if (!document.hasFocus()) bg(true);
    if (this.desktop){
      const ping = () => this.api("/api/ping?w=" + this.winId).catch(() => {});
      ping(); setInterval(ping, 20000);
    }
  },
  bindEvents(){
    $("#menuBtn").addEventListener("click", () => this.toggleDrawer());
    $("#drawerScrim").addEventListener("click", () => this.closeDrawer());
    $("#afkTxt").addEventListener("click", () => { this.switchTo("systems"); this.byId.systems.ui.view = "afk"; this.render(); this.syncHistory(); });
    $("#afkSw").addEventListener("click", e => { e.stopPropagation(); this.byId.systems?.afkToggle?.(); });
    $("#backBtn").addEventListener("click", () => history.back());
    window.addEventListener("popstate", e => this.restore(e.state));
    this.main.addEventListener("scroll", () => { this._lastScroll = this.main.scrollTop; }, {passive: true});
    const navClick = e => {
      const pin = e.target.closest("[data-pin]"); if (pin) return this.togglePin(pin.dataset.pin);
      const po = e.target.closest("[data-popout]"); if (po) return this.popOut(po.dataset.popout, po.dataset.popview ? this.viewKey() : "");
      const fb = e.target.closest("[data-feature]"); if (fb) return this.switchTo(fb.dataset.feature);
      const nb = e.target.closest("[data-nav]"); if (nb) return this.nav(nb.dataset.nav);
    };
    $("#drawer").addEventListener("input", e => { if (e.target.id === "menuQ"){ this.menuQ = e.target.value; this.renderDrawerBody(); } });
    $("#drawer").addEventListener("keydown", e => {
      const tiles = [...$("#drawer").querySelectorAll(".feat-main")];
      const i = tiles.indexOf(document.activeElement);
      if (e.key === "Enter" && e.target.id === "menuQ"){ e.preventDefault(); tiles[0]?.click(); }
      else if (e.key === "ArrowDown"){ e.preventDefault(); (tiles[i + 1] || tiles[0])?.focus(); }
      else if (e.key === "ArrowUp"){ e.preventDefault(); if (i <= 0) $("#menuQ")?.focus(); else tiles[i - 1]?.focus(); }
    });
    $("#drawer").addEventListener("click", navClick);
    $("#sidebar").addEventListener("click", navClick);
    const m = this.main;
    m.addEventListener("click", e => { if (!this.linkClick(e)) this.cur.onClick?.(e); });
    m.addEventListener("change", e => this.cur.onChange?.(e));
    m.addEventListener("input", e => this.cur.onInput?.(e));
    m.addEventListener("keydown", e => this.cur.onKey?.(e));
    document.addEventListener("keydown", e => {
      if (e.key === "Escape"){
        if (!$("#modal").classList.contains("hidden")) return this.closeModal();
        if (document.body.classList.contains("drawer-open")) return this.closeDrawer();
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")){
        e.preventDefault();
        if (document.body.classList.contains("drawer-open")) $("#menuQ")?.focus(); else this.openDrawer(true);
        return;
      }
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)){
        e.preventDefault(); this.cur.focusSearch?.();
      }
    });
    window.addEventListener("pagehide", () => {
      this.cur?.flush?.(); this.features.forEach(f => f !== this.cur && f.flush?.());
      if (this.desktop) try { navigator.sendBeacon("/api/bye?t=" + encodeURIComponent(this.token) + "&w=" + this.winId); } catch(e){}
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.features.forEach(f => f.flush?.()); });
  },
};

/* small shared UI helpers */
const UIx = {
  head: (kicker, title, right = "") => `<div class="page-head"><h1><small>${esc(kicker)}</small>${esc(title)}</h1><div class="sp"></div>${right}</div>`,
  empty: (icon, title, text, extra = "") => `<div class="panel empty"><div class="big">${icon}</div><h3>${esc(title)}</h3><p>${text}</p>${extra}</div>`,
  loading: (text = "Loading…") => `<div class="panel empty term-load" style="padding:36px"><span class="tl">&gt; ${esc(String(text).replace(/…$/, "").toUpperCase())}</span><i class="tl-dots"></i><i class="tl-cur"></i></div>`,
  pctBar: (p, cls = "") => `<div class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, p)).toFixed(1)}%"></i></div>`,
  ext: (url, label) => `<a href="${esc(url)}">${esc(label)}</a>`,
  /* colored star-system tag (Stanton / Pyro / Nyx) used across features */
  sys: (name, n) => name ? `<span class="m-sys s-${esc(String(name).toLowerCase().replace(/[^a-z]/g, ""))}">${esc(name)}${n != null ? `<b>${n}</b>` : ""}</span>` : "",
  copy: text => `<span class="cmd"><code>${esc(text)}</code><button class="copy-btn" data-copy="${esc(text)}" title="Copy to clipboard">⧉ Copy</button></span>`,
};
async function copyText(text){
  try { await navigator.clipboard.writeText(text); return true; }
  catch(e){ const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand("copy"); } catch(_){} t.remove(); return ok; }
}

/* ---------- terminal shell: the app as a console you've logged into ----------
   A thin frame with corner brackets, a status line in the top bar, a system readout under each module's menu,
   and a short "> ACCESSING …" moment when you open a module (panels draw in). Settings › Start-up turns the
   animation off; prefers-reduced-motion skips it too. Nothing here sits on top of text. */
const Term = {
  t0: Date.now(),
  on(){ return App.settings.app?.termFx !== false && !matchMedia("(prefers-reduced-motion: reduce)").matches; },
  init(){
    if (!document.getElementById("termFrame")){
      const f = document.createElement("div"); f.id = "termFrame"; f.setAttribute("aria-hidden", "true");
      f.innerHTML = '<i class="tf tl"></i><i class="tf tr"></i><i class="tf bl"></i><i class="tf br"></i>'; document.body.appendChild(f);
      const st = document.createElement("span"); st.id = "termStat"; st.className = "term-stat";
      document.querySelector(".top-right")?.prepend(st);
    }
    const tick = () => { const el = document.getElementById("termStat"); if (!el) return;
      el.innerHTML = `<i class="ts-dot ${App.desktop ? "ok" : ""}"></i>TERMINAL&nbsp;EL-04 · ${App.desktop ? "LINK STABLE" : "LINK OFFLINE"} · ${App.clock()}`;
      const up = document.getElementById("termUp"); if (up) up.textContent = Term.uptime(); };
    tick(); clearInterval(this._iv); this._iv = setInterval(tick, 15000);
  },
  uptime(){ const m = Math.floor((Date.now() - this.t0) / 60000); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; },
  readout(){ return `<div class="sys-readout"><span>SESSION <b id="termUp">${this.uptime()}</b></span><span>BUILD <b>${esc(App.info?.version || "DEV")}</b></span></div>`; },
  enter(){
    if (!this.on()) return; const m = App.main; if (!m) return;
    m.classList.remove("term-enter"); void m.offsetWidth; m.classList.add("term-enter");
    clearTimeout(this._en); this._en = setTimeout(() => m.classList.remove("term-enter"), 900);
  },
  access(f){
    if (!this.on()) return; const m = App.main; if (!m) return;
    let o = document.getElementById("termAccess");
    if (!o){ o = document.createElement("div"); o.id = "termAccess"; o.setAttribute("aria-hidden", "true"); m.parentElement.appendChild(o); }
    o.innerHTML = `<span>&gt; ACCESSING ${esc(f.name.toUpperCase())}<i class="tl-cur"></i></span>`;
    o.classList.remove("go"); void o.offsetWidth; o.classList.add("go");
    this.enter();
  },
};

/* Warm-up (KinaImma 2026-12-03): every app can say what all of its pages need (feature.prefetch(), returning a promise).
   Opening an app warms that app at once; after boot, every app is warmed one after the other in the background, gently
   (the backend caches the Wiki/UEX answers on disk, so later launches are quick). Loaders are idempotent: a page opened
   while its data is still coming just shows its progress. */
const Warm = {
  done: new Set(), busy: null,
  now(f){ if (!f?.prefetch || this.done.has(f.id)) return null; this.done.add(f.id);
    let p; try { p = Promise.resolve(f.prefetch()); } catch(e){ p = Promise.resolve(); }
    return p.catch(e => { console.warn("warm", f.id, e); this.done.delete(f.id); }); },
  async all(){
    if (this.busy || !App.desktop || App.popped || window.EL_EDITION === "interlink") return;
    this.busy = true;
    const order = ["items", "blueprints", "missions", "armory", "shipyard", "outfits", "uex", "factions", "starmap", "wikelo"];
    const list = [...order.map(id => App.byId[id]).filter(Boolean), ...App.features.filter(f => !order.includes(f.id))];
    const todo = list.filter(f => f.prefetch); let n = 0;
    this.pill(0, todo.length);
    for (const f of todo){
      if (document.hidden) await new Promise(r => { const h = () => { if (!document.hidden){ document.removeEventListener("visibilitychange", h); r(); } }; document.addEventListener("visibilitychange", h); });
      this.pill(n, todo.length, f.name || f.id);
      await Promise.race([this.now(f), new Promise(r => setTimeout(r, 60000))]);
      this.pill(++n, todo.length);
      await new Promise(r => setTimeout(r, 400));
    }
    this.pill(n, todo.length, null, true);
  },
  /* Ether Link 3: a thin bar in the Ether Link OS top bar while the website/API data loads, "WEB DATA READY" at the end */
  pill(done, total, cur, finished){
    const host = document.querySelector(".top-right"); if (!host) return;
    let p = document.getElementById("warmPill");
    if (!p){ p = document.createElement("div"); p.id = "warmPill"; p.className = "warm-pill"; host.prepend(p); }
    p.title = finished ? "Website and API data loaded (Wiki, UEX and the rest)" : `Loading website and API data in the background${cur ? ": " + cur : ""}`;
    p.innerHTML = `<i style="width:${total ? done / total * 100 : 100}%"></i><span>${finished ? "WEB DATA READY" : `WEB DATA ${done}/${total}`}</span>`;
    if (finished) setTimeout(() => { p.classList.add("out"); setTimeout(() => p.remove(), 700); }, 3000);
  },
};
addEventListener("el-booted", () => setTimeout(() => Warm.all(), 2500));
setTimeout(() => Warm.all(), 20000);   // no boot screen (pop-outs, boot off): start anyway

/* Readable names for what the game's telemetry calls by class (2.4.0 fix, KinaImma 2026-12-03): "ORIG_m80_968413398585"
   → "M80" by Origin Jumpworks, "ESPR_BallisticCannon_S5" → the weapon's real name. Order: our ship pack's names, the Wiki
   lists the app already loads (Shipyard ships, Armory ship weapons), then the class name tidied up. */
const Names = {
  MAKERS: {AEGS: "Aegis Dynamics", ANVL: "Anvil Aerospace", ARGO: "Argo Astronautics", BANU: "Banu", CNOU: "Consolidated Outland",
    CRUS: "Crusader Industries", DRAK: "Drake Interplanetary", ESPR: "Esperia", GAMA: "Gatac Manufacture", GRIN: "Greycat Industrial",
    KRIG: "Kruger Intergalactic", MISC: "MISC", MRAI: "Mirai", ORIG: "Origin Jumpworks", RSI: "Roberts Space Industries",
    TMBL: "Tumbril", VNCL: "Vanduul", XIAN: "Aopoa", XNAA: "Aopoa", BEHR: "Behring", KLWE: "Klaus & Werner", GATS: "Gallenson Tactical",
    AMRS: "Amon & Reese", HRST: "Hurston Dynamics", JOKR: "Joker Engineering", KBAR: "KnightBridge Arms", MXOX: "MaxOx", NOVP: "NovaPew",
    PRAR: "Preacher Armaments", TOAG: "Talon", APAR: "Apocalypse Arms", WEIS: "Wei-Tek", FSKI: "FireStorm Kinetics", TALN: "Talon"},
  pack: null, asked: false,
  cls: s => String(s || "").replace(/_\d{6,}$/, ""),
  isClass: s => /_/.test(String(s || "")) && !/\s/.test(String(s || "")),
  maker(cls){ return this.MAKERS[this.cls(cls).split("_")[0].toUpperCase()] || ""; },
  packList(){
    if (!this.pack && !this.asked && App.desktop){ this.asked = true;
      fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent("item/ships.json.gz")}`).then(r => r.ok ? r.json() : []).then(L => { this.pack = L || []; }).catch(() => { this.pack = []; }); }
    return this.pack || [];
  },
  tidy(c){   // ORIG_m80 → M80, AEGS_Avenger_Titan → Avenger Titan, ESPR_BallisticCannon_S5 → Ballistic Cannon S5
    const p = this.cls(c).split("_"); if (p.length > 1 && this.MAKERS[p[0].toUpperCase()]) p.shift();
    return p.map(w => w.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^([a-z])/, m => m.toUpperCase())).join(" ").replace(/\bMk(\d)\b/g, "Mk $1").trim();
  },
  ship(raw){
    if (!raw) return "";
    if (!this.isClass(raw)) return String(raw);
    const c = this.cls(raw).toLowerCase(); let best = null;
    for (const s of this.packList()){ const k = s.id.toLowerCase(); if ((c === k || c.startsWith(k + "_")) && (!best || k.length > best.id.length)) best = s; }
    if (best) return best.name;
    const w = App.byId.shipyard?.nameOf?.(c); if (w) return w;
    return this.tidy(raw);
  },
  weapon(raw){
    if (!raw) return "";
    if (!this.isClass(raw)) return String(raw);
    return App.byId.armory?.weaponName?.(this.cls(raw)) || this.tidy(raw);
  },
};

/* Ether Link 3: ship pictures (tex/ship.<id>.<34|top|under>.webp) for ships the app has no stored picture of (new in the game
   since the app was built) are drawn from the 3D model the first time one is missing, cropped to the ship at 16:10 like the
   stored ones, and kept in the game cache (POST /api/m3d). Any <img> showing such a picture is retried once it exists. */
const ShipPics = {
  q: [], busy: false, done: new Set(),
  re: /[?&]n=tex%2Fship\.([A-Za-z0-9_\-]+)\.(34|top|under)\.webp/,
  /* FPS items, ship weapons and components (Armory, Shipyard lists): one picture each, tex/<fps|wpn|cmp>.<CLASS>.webp,
     drawn from the cached model when a list first shows it (Ether Link 3 ships none) */
  reItem: /[?&]n=tex%2F(fps|wpn|cmp)\.([A-Za-z0-9_\-]+)\.webp/,
  /* Outfits' menu icons (/api/outfitart?n=<id>_i.webp): the piece worn as 2.x showed it, 256 px, drawn the same way */
  reOart: /\/api\/outfitart\?.*[?&]n=([a-z0-9_\-]+)_i\.webp/i,
  miss(img){
    let m = this.re.exec(img.src || ""), id, view;
    if (m) [, id, view] = m;
    else if ((m = this.reItem.exec(img.src || ""))){ id = m[1] + "." + m[2]; view = "pic"; }
    else if ((m = this.reOart.exec(img.src || ""))){ id = "oart." + m[1]; view = "pic"; }
    if (!m || img.dataset.picTried) return;
    img.dataset.picTried = "1";
    if (this.urls[id]?.[view]){ img.src = this.urls[id][view]; return; }
    // nothing is drawn while a list is shown (it would hitch while scrolling): the cache build draws every picture
    // before the lists unlock, so a missing one is one that couldn't be drawn. Blank, not the broken-picture icon.
    img.onerror = null;   // the page's own fallback would put the missing picture's address straight back
    img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  },
  wait: {}, urls: {}, chain: Promise.resolve(),
  async run(){
    if (this.busy || !this.q.length || !App.desktop) return;
    // nothing is built outside the cache build: a picture whose model isn't cached yet waits (shimmer) until its set
    // (ship models, FPS items, ship weapons) is done, then it's drawn from the cache
    const setOf = id => id.startsWith("fps.") ? "fps" : id.startsWith("oart.") ? "outfits" : /^(wpn|cmp)\./.test(id) ? "weapons" : "ships";
    const i = this.q.findIndex(id => !window.GameCache || GameCache.ready(setOf(id)));
    if (i < 0){ clearTimeout(this.later); this.later = setTimeout(() => this.run(), 3000); return; }
    this.busy = true;
    const id = this.q.splice(i, 1)[0];
    const ok = await this.draw(id);
    this.done.add(id);
    for (const [im, view] of this.wait[id] || []){ im.classList.remove("pic-wait"); if (ok && im.isConnected && this.urls[id]?.[view]) im.src = this.urls[id][view]; }
    delete this.wait[id];
    this.busy = false; setTimeout(() => this.run(), 50);
  },
  /* draw(id, log): the ship's 3/4, top and under pictures from its model, cropped to the ship at 16:10 like the
     stored ones, kept for this session and saved in the game cache. One at a time (the cache build and a missing
     picture share it). Resolves to the number of pictures drawn. */
  draw(id, log){
    const job = this.chain.then(() => this._draw(id, log));
    this.chain = job.catch(() => {});
    return job;
  },
  async _draw(id, log){
    if (id.startsWith("oart.")) return this._drawOutfit(id, log);
    if (/^(fps|wpn|cmp)\./.test(id)) return this._drawItem(id, log);
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-20000px;top:0;width:1600px;height:1000px;pointer-events:none;opacity:0";
    document.body.appendChild(host);
    let v = null, n = 0;
    try {
      const mod = await import("/js/m3d/viewer.js");
      v = await mod.createShipViewer(host, id, {snap: true, pins: false, readout: false, gate: false});
      for (const view of ["34", "top", "under"]){
        v.setView?.(view); await nap(200);
        const img = await loadImg(v.snapshot());
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0);
        const a = g.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
        for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) if (a[(y * c.width + x) * 4 + 3] > 8){ if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) continue;
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = Math.max(x1 - x0, (y1 - y0) * 1.6) * 1.08, h = w / 1.6;
        const o = document.createElement("canvas"); o.width = 1600; o.height = 1000;
        o.getContext("2d").drawImage(c, cx - w / 2, cy - h / 2, w, h, 0, 0, 1600, 1000);
        const blob = await new Promise(r => o.toBlob(r, "image/webp", 0.9));
        if (!blob) continue;
        (this.urls[id] ||= {})[view] = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); }); // this session (the page allows data: pictures, not blob:)
        const name = `tex/ship.${id}.${view}.webp`;
        await fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(name)}`, {method: "POST", body: blob}).catch(() => {}); // next time (the game cache)
        log?.(`draw   ${name}  1600×1000  ${Math.round(blob.size / 1024)} KB`); n++;
      }
    } catch(e){ console.warn("ship picture", id, e); log?.(`skip   pictures of ${id}: ${e.message || e}`); }
    try { v?.dispose(); } catch {}
    host.remove();
    return n;
  },
  /* an Outfits menu icon (2.x's rules): clothing worn on the default body, armour on the Sabine undersuit, undersuits
     on their own, hats and eyewear framed on the head and shoulders, shoes and gloves alone. 256 x 256, transparent. */
  async _drawOutfit(key, log){
    const id = key.slice(5), HEAD = ["protos_human_male_face_t1_pu_head", "protos_human_male_face_t1_pu_eyes", "protos_human_male_face_t1_pu_eyedetails"];
    const BODY = "m_body";   // the stand-in, drawn as the blue hologram like Outfits' Try On: only the piece is drawn as itself
    let n = 0;
    try {
      const it = await fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(`item/${id}.json.gz`)}`).then(r => r.ok ? r.json() : null);
      if (!it) throw new Error("no model");
      const t = it.type || "";
      let ids = [id], head = false;
      if (/Clothing_(Hands|Feet)/.test(t)) ids = [id];
      else if (/Clothing_Hat|Accessory_Eyes/.test(t)){ ids = [BODY, ...HEAD, id]; head = true; }
      else if (t.startsWith("Char_Clothing")) ids = [BODY, ...HEAD, id];
      else if (t === "Char_Armor_Undersuit") ids = [id, ...HEAD];
      else if (t === "Char_Armor_Helmet") ids = [BODY, id];
      else if (t.startsWith("Char_Armor")) ids = [BODY, ...HEAD, id];
      // one studio for the whole run: the body, head and undersuit stay loaded, only the piece changes
      if (!this.studio){
        const host = document.createElement("div");
        host.style.cssText = "position:fixed;left:-20000px;top:0;width:512px;height:512px;pointer-events:none;opacity:0";
        document.body.appendChild(host);
        const mod = await import("/js/m3d/viewer.js");
        this.studio = {host, v: await mod.createViewer(host, {snap: true})};
      }
      const v = this.studio.v;
      v.setHoloIds(ids.filter(x => x !== id)); v.setStyle("body");   // before the pieces load, so they're built with it
      await v.setItems(ids);
      await nap(120);
      const url = v.snapshot([id], {head});
      if (url){
        const img = await loadImg(url);
        const o = document.createElement("canvas"); o.width = o.height = 256;
        o.getContext("2d").drawImage(img, 0, 0, 256, 256);
        const blob = await new Promise(r => o.toBlob(r, "image/webp", 0.88));
        if (blob){
          (this.urls[key] ||= {}).pic = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
          const name = `tex/${key}.webp`;
          await fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(name)}`, {method: "POST", body: blob}).catch(() => {});
          log?.(`draw   ${name}  256×256  ${Math.round(blob.size / 1024)} KB`); n++;
        }
      }
    } catch(e){ console.warn("outfit icon", id, e); log?.(`skip   icon of ${id}: ${e.message || e}`); }
    return n;
  },
  closeStudio(){ if (!this.studio) return; try { this.studio.v.dispose(); } catch(e){} this.studio.host.remove(); this.studio = null; },
  /* one item picture: the model in the weapon viewer, transparent, cropped to the item (as 2.x's fps_shots / wpn_shots) */
  async _drawItem(id, log){
    const [kind, ...rest] = id.split("."), cls = rest.join(".");
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-20000px;top:0;width:800px;height:500px;pointer-events:none;opacity:0";
    document.body.appendChild(host);
    let v = null, n = 0;
    try {
      const mod = await import("/js/m3d/viewer.js");
      v = kind === "fps" ? await mod.createFpsViewer(host, cls, {snap: true, az: 90, el: 6})
        : await mod.createWeaponViewer(host, cls, {snap: true, component: kind === "cmp", az: kind === "cmp" ? 135 : 125, el: kind === "cmp" ? 22 : 14});
      await nap(150);
      const img = await loadImg(v.snapshot());
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const g = c.getContext("2d"); g.drawImage(img, 0, 0);
      const a = g.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (a[(y * c.width + x) * 4 + 3] > 8){ if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 >= 0){
        const pad = 6, w = x1 - x0 + 1 + pad * 2, h = y1 - y0 + 1 + pad * 2;
        const o = document.createElement("canvas"); o.width = w; o.height = h;
        o.getContext("2d").drawImage(c, x0 - pad, y0 - pad, w, h, 0, 0, w, h);
        const blob = await new Promise(r => o.toBlob(r, "image/webp", 0.9));
        if (blob){
          (this.urls[id] ||= {}).pic = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });
          const name = `tex/${id}.webp`;
          await fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(name)}`, {method: "POST", body: blob}).catch(() => {});
          log?.(`draw   ${name}  ${w}×${h}  ${Math.round(blob.size / 1024)} KB`); n++;
        }
      }
    } catch(e){ console.warn("item picture", id, e); log?.(`skip   picture of ${id}: ${e.message || e}`); }
    try { v?.dispose(); } catch {}
    host.remove();
    return n;
  },
};

/* ---------- the game cache build (Ether Link 3) ----------
   The server builds every ship and the other 3D data into the game cache on the first launch for a game build
   (gameprebuild.go). This follows it: status for the boot screen's cache view (boot.js) and the taskbar pill,
   a lock for 3D views until their set is built (gate), and the ship pictures, which only the page can draw. */
const GameCache = {
  st: null, seq: 0, subs: new Set(), timer: null, bg: false, picsBusy: false, picTried: new Set(),
  api(q = ""){ return `/api/game/cache?t=${encodeURIComponent(App.token || new URLSearchParams(location.search).get("t") || "")}${q}`; },
  async fetch(q = ""){
    const d = await fetch(this.api(`&since=${this.seq}${q}`)).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!d) return this.st;
    this.seq = d.seq; this.st = d;
    // the tray's version tag: the patch as CIG names it (index.html, set by hand per patch: "4.10.3"), not the internal
    // build. Only when the game's major patch differs from it (5.0 installed, tag still 4.10.3) does the tag follow the
    // game, as "5.0", until the name is set (KinaImma, 2026-12-07). The internal build is in the tooltip.
    const vt = document.getElementById("verTag");
    if (vt){
      if (this.patchName == null) this.patchName = vt.textContent.trim();
      const gm = String(d.fallback || d.game || "").match(/(\d+)\.(\d+)\.\d+/), pm = this.patchName.match(/^(\d+)\.(\d+)/);
      const tag = gm && pm && (gm[1] !== pm[1] || gm[2] !== pm[2]) ? gm[1] + "." + gm[2] : this.patchName;
      if (vt.textContent !== tag) vt.textContent = tag;
      vt.title = d.game ? "Patch " + tag + " · game build " + d.game + (d.fallback ? " (data kept from " + d.fallback + ")" : "") : "Patch " + tag;
    }
    for (const f of this.subs) try { f(d); } catch(e){ console.warn(e); }
    this.fallbackChip(d);
    return d;
  },
  /* safety net (2026-12-06): the new game build can't be read (a patch changed a data format), so the server serves
     the last good cache read-only. A chip in the top bar says so, and the first time a toast explains it. */
  fallbackChip(d){
    const host = document.querySelector(".top-right"); if (!host) return;
    let c = document.getElementById("fallbackChip");
    if (!d?.fallback){ c?.remove(); return; }
    const why = `Your game was patched and Ether Link can't read the new build's files yet${d.fallbackWhy ? " (" + d.fallbackWhy + ")" : ""}. Ships, outfits and items show the data from ${d.fallback} meanwhile. Check for an Ether Link update.`;
    if (!c){ c = document.createElement("button"); c.id = "fallbackChip"; c.className = "cache-pill warn";
      c.addEventListener("click", () => App.toast(c.title, true)); host.prepend(c);
      if (!this.fbToast){ this.fbToast = true; App.toast(why, true); } }
    c.title = why; c.innerHTML = `<span>GAME DATA ${esc(d.fallback)}</span>`;
  },
  on(f){ this.subs.add(f); return () => this.subs.delete(f); },
  active(){ const d = this.st; return !!d && d.enabled && !!d.game && (d.running || d.need); },
  ready(set){ const d = this.st; return !d || !this.active() || !!d.built?.[set]; },
  setLabel(set){ return this.st?.sets?.find(s => s.id === set)?.label || set; },
  // why the cache is building (patch day, 2026-12-07): one line for the whole of it, one per set (gamecache.go cacheWhy)
  whyText(st = this.st){
    const w = st?.why, ws = st?.whySet || {};
    const short = v => String(v || "").replace(/^(\S+ \d+\.\d+\.\d+)\.\d+$/, "$1");   // "LIVE 4.10.201.48085" → "LIVE 4.10.201"
    if (w?.kind === "patch") return `New game build: ${short(w.from)} → ${short(w.to)}. Ether Link builds its cache once per game build.`;
    if (w?.kind === "first") return `First game cache${w.to ? " for " + w.to : ""}.`;
    const pend = (st?.sets || []).filter(s => !st.built?.[s.id]);
    if (!pend.length) return "";
    return Object.keys(ws).length ? "Rebuilding part of the cache (below)." : "Picking up where the last build stopped.";
  },
  whySetText(set, st = this.st){
    const w = st?.whySet?.[set]; if (!w) return "";
    if (w.kind === "update") return "an Ether Link update changed how these are built";
    if (w.kind === "repair") return `${w.n} damaged or missing ${w.n === 1 ? "entry" : "entries"}: building again`;
    return "";
  },
  // poll while a build is on (fast while someone watches the log, slow otherwise)
  watch(fast){
    // the poll runs on nap() too: it starts the picture drawing, so it mustn't stall behind the game either.
    // A newer watch() takes over from an older one (gen); this.timer only says a poll has been started.
    const gen = this.watchGen = (this.watchGen || 0) + 1; this.timer = 1;
    const tick = async () => { if (gen !== this.watchGen) return; const d = await this.fetch(); this.pill(); this.pictures(d);
      if (this.active() && gen === this.watchGen) { await nap(fast?.() ? 220 : 1500); tick(); } };
    tick();
  },
  start(){ return fetch(this.api(), {method: "POST", body: JSON.stringify({action: "start"})}).catch(() => {}); },
  // the pictures set: once the server sets are built, the page draws the missing ones (here, or in the boot view)
  /* the picture sets (ship pictures, weapon and component pictures, outfit icons): drawn here, from the cached models,
     once the models are built; the server counts them. Ships first, then weapons, then outfits. */
  PICSETS: ["pictures", "itempics", "outfitpics"],
  async pictures(d){
    if (!d || this.picsBusy || !d.enabled || !d.game || window.EL_EDITION === "interlink") return;   // Interlink Portable draws no pictures
    const pend = d.sets?.filter(s => !this.PICSETS.includes(s.id) && s.state !== "done" && !d.built?.[s.id]);
    if (pend?.length || this.PICSETS.every(k => d.built?.[k])) return;
    this.picsBusy = true;
    try {
      const r = await fetch(this.api("&pics=1&since=" + this.seq)).then(r => r.json());
      const list = (r.pics || []).filter(k => !this.picTried.has(k));
      // pace per kind (a ship is three big shots, a weapon one small one): each kind's own measured time once it has a few,
      // a first guess before that. Only drawing time counts, not the pauses while the player uses the app.
      const kindOf = k => /^oart\./.test(k) ? "oart" : /^(fps|wpn|cmp)\./.test(k) ? "item" : "ship";
      this.picRun = {kinds: {ship: {t: 0, n: 0, left: 0, guess: 3.2}, item: {t: 0, n: 0, left: 0, guess: 0.4}, oart: {t: 0, n: 0, left: 0, guess: 0.8}}};
      for (const k of list) this.picRun.kinds[kindOf(k)].left++;
      for (const key of list){
        if (this.bg) while (performance.now() - (window.__lastInput || 0) < 5000) await nap(1000);
        this.picTried.add(key);                       // once per session: one that won't draw isn't retried every poll
        const want = /^(fps|wpn|cmp|oart)\./.test(key) ? 1 : 3;
        const t0 = performance.now(), kd = this.picRun.kinds[kindOf(key)];
        const n = ShipPics.urls[key] && Object.keys(ShipPics.urls[key]).length >= want ? want : await ShipPics.draw(key, ln => this.local(ln));
        kd.t += (performance.now() - t0) / 1000; kd.n++; kd.left--;
        // let go of the models just drawn: after every ship (big), every 40 weapons or outfit pieces (the outfit studio keeps its body)
        if (kindOf(key) === "ship" || kd.n % 40 === 0) (await import("/js/m3d/viewer.js")).forgetModels?.();
        if (n < want) await fetch(this.api(), {method: "POST", body: JSON.stringify({action: "picfail", id: key})}).catch(() => {});
        // in the background, draw only while nobody is using the app (a picture briefly loads the GPU: a hitch mid-turn)
        if (this.bg) while (performance.now() - (window.__lastInput || 0) < 5000) await nap(1000);
      }
      await this.fetch("&pics=1");
    } catch(e){ console.warn("cache pictures", e); }
    ShipPics.closeStudio();
    this.picsBusy = false; this.picRun = null; this.pill();
  },
  // seconds left for the pictures being drawn (from the pace so far), or 0 while there's too little to go on
  picEta(){ const r = this.picRun; if (!r) return 0; let s = 0, seen = 0;
    for (const k of Object.values(r.kinds)){ seen += k.n; if (k.left > 0) s += k.left * (k.n >= 8 ? k.t / k.n : k.guess); }
    return seen < 8 ? 0 : s * 1.1; },
  // lines the page itself adds to the log (pictures)
  localLines: [],
  local(ln){ const t = ((performance.now()) / 1000).toFixed(3).padStart(9); const s = `[${t}] ${ln}`; this.localLines.push(s); if (this.localLines.length > 200) this.localLines.shift();
    for (const f of this.subs) try { f(this.st, [s]); } catch(e){} },
  // taskbar pill while it builds in the background: click to watch again
  pill(){
    const host = document.querySelector(".top-right"); if (!host) return;
    let p = document.getElementById("cachePill");
    const on = this.bg && this.active();
    if (!on){ p?.remove(); return; }
    if (!p){ p = document.createElement("button"); p.id = "cachePill"; p.className = "cache-pill"; p.title = "Building the game cache from your game files: click to watch";
      p.addEventListener("click", () => { if (typeof Boot !== "undefined") Boot.cacheView(null); }); host.prepend(p); }
    const pc = Math.floor((this.st?.overall || 0) * 100);
    p.innerHTML = `<i style="width:${pc}%"></i><span>GAME CACHE ${pc}%</span>`;
  },
  // a module page waiting for a set: re-render it while the set builds, and once more when it's done
  following: new Map(),
  follow(set, here){
    if (this.following.has(set)) return;
    const off = this.on(() => { if (!here()) return; App.render(); if (this.ready(set)){ off(); this.following.delete(set); } });
    this.following.set(set, off);
    if (!this.timer) this.watch();
  },
  lockHTML(set){
    const s = this.st?.sets?.find(x => x.id === set) || {label: this.setLabel(set), done: 0, total: 0};
    const pc = s.total ? s.done / s.total * 100 : 0, all = Math.floor((this.st?.overall || 0) * 100);
    return `<div class="cache-lock static"><div class="cl-in"><div class="cl-h">ETHERLINK OS · BUILDING GAME CACHE · ${all}%</div>
      <div class="cl-t">${esc(s.label)}: ${s.state === "running" ? "building" : "waiting for the ship models"}${s.total ? ` (${s.done} / ${s.total})` : ""}</div>
      <div class="cl-bar"><i style="width:${pc}%"></i></div>
      <div class="cl-s">This page unlocks when ${esc(s.label.toLowerCase())} are built from your game files.${this.st?.eta > 0 ? " About " + Math.ceil(this.st.eta / 60) + " min left overall." : ""}</div></div></div>`;
  },
  /* gate(host, set, file): a 3D view waits here while its set is still building and its own file isn't cached
     yet: a panel with the set's progress (no skipping: nothing is built outside the cache build). */
  async gate(host, set, file){
    if (!App.desktop || this.ready(set)) return;
    const has = await fetch(this.api(`&since=${this.seq}&has=${encodeURIComponent(file)}`)).then(r => r.json()).then(d => d.has).catch(() => true);
    if (has || this.ready(set)) return;
    const el = document.createElement("div"); el.className = "cache-lock";
    el.innerHTML = `<div class="cl-in"><div class="cl-h">ETHERLINK OS · BUILDING GAME CACHE</div><div class="cl-t"></div>
      <div class="cl-bar"><i></i></div><div class="cl-s"></div><div class="cl-s"><a href="#" data-cachewatch>Watch the build</a></div></div>`;
    host.appendChild(el);
    return new Promise(res => {
      const draw = d => { const s = d?.sets?.find(x => x.id === set); if (!s) return;
        el.querySelector(".cl-t").textContent = `${s.label}: ${s.done} / ${s.total || "…"}`;
        el.querySelector(".cl-bar i").style.width = (s.total ? s.done / s.total * 100 : 0) + "%";
        el.querySelector(".cl-s").textContent = `This view unlocks when ${s.label.toLowerCase()} are built.${d.eta > 0 ? " About " + Math.ceil(d.eta / 60) + " min left overall." : ""}`;
        if (this.ready(set)) done(); };
      const off = this.on(draw); draw(this.st);
      const done = () => { off(); el.remove(); res(); };
      if (!this.timer) this.watch();
    });
  },
};
document.addEventListener("error", e => { if (e.target?.tagName === "IMG") ShipPics.miss(e.target); }, true);
window.GameCache = GameCache; window.ShipPics = ShipPics;   // for boot.js and the viewer module
// a locked app (App.LOCKS) follows the build: its page shows the progress and opens itself once its sets are ready;
// the OS menu's lock badges update when a lock clears
GameCache.on(() => {
  if (!App.cur) return;
  const now = Object.keys(App.LOCKS).filter(id => App.locked(id)).join();
  const changed = now !== GameCache._locks; GameCache._locks = now;
  const vNow = !!App.viewLocked(App.cur), vChanged = vNow !== GameCache._vlock; GameCache._vlock = vNow;
  if (vChanged && !changed && !document.body.classList.contains("cv-open")) App.render(true);
  if (changed || ((App.locked(App.cur.id) || App.viewLocked(App.cur)) && !document.body.classList.contains("cv-open"))) App.render(true);
  if (changed) App.renderDrawerBody();
});
addEventListener("click", e => { if (e.target.closest?.("[data-cachewatch]")) Boot.cacheView(null); });
for (const ev of ["pointerdown", "pointermove", "wheel", "keydown"]) addEventListener(ev, () => { window.__lastInput = performance.now(); }, {passive: true, capture: true});



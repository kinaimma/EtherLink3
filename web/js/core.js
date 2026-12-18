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

  /* ---------- shell ---------- */
  switchTo(id, opts = {}){
    const f = this.byId[id] || this.features[0];
    if (this.cur && this.cur !== f) Term.access(f);
    if (this.cur && this.cur !== f) this.cur.leave?.();
    this.cur = f;
    document.body.dataset.theme = f.theme;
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
    const badge = f.badge && f.badge();
    return `<div class="feat ${f === this.cur ? "on" : ""}" style="--f-rgb:${f.rgb}">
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
    const body = f.render(), wide = typeof f.wide === "function" ? f.wide() : !!f.wide;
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
    f.after?.();
  },
  _rq: false,
  queueRender(){ if (this._rq) return; this._rq = true; setTimeout(() => { this._rq = false; this.render(); }, 0); },
  openDrawer(focus){
    this.menuQ = ""; this.renderDrawer(); document.body.classList.add("drawer-open");
    if (focus) setTimeout(() => $("#menuQ")?.focus(), 30);
  },
  closeDrawer(){ document.body.classList.remove("drawer-open"); },
  toggleDrawer(){ document.body.classList.contains("drawer-open") ? this.closeDrawer() : this.openDrawer(); },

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
    this.switchTo(this.byId[last] ? last : "wikelo");
    const v = this.popped && QS.get("v");
    if (v && v !== this.viewKey()){ if (this.cur.onNav) this.cur.onNav(v); else this.cur.ui.view = v; this.render(); this.syncHistory(); }
    this.pollAfk(); setInterval(() => this.pollAfk(), 1000);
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
      const d = new Date(), hh = String(d.getHours()).padStart(2, "0"), mm = String(d.getMinutes()).padStart(2, "0");
      el.innerHTML = `<i class="ts-dot ${App.desktop ? "ok" : ""}"></i>TERMINAL&nbsp;EL-04 · ${App.desktop ? "LINK STABLE" : "LINK OFFLINE"} · ${hh}:${mm}`;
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
    if (this.busy || !App.desktop || App.popped) return;
    this.busy = true;
    const order = ["items", "blueprints", "missions", "armory", "shipyard", "outfits", "uex", "factions", "starmap", "wikelo"];
    const list = [...order.map(id => App.byId[id]).filter(Boolean), ...App.features.filter(f => !order.includes(f.id))];
    for (const f of list){
      if (document.hidden) await new Promise(r => { const h = () => { if (!document.hidden){ document.removeEventListener("visibilitychange", h); r(); } }; document.addEventListener("visibilitychange", h); });
      await this.now(f);
      await new Promise(r => setTimeout(r, 400));
    }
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

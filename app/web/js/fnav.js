"use strict";
/* FrontierNav in the page: Interlink › FrontierNav (setup and settings), Friends in Fleet's right column,
   the pop-ups (party joins, invites, friend requests) and the Ether Link OS status chip and taskbar line.
   Talks to /api/fnav (fnav.go); the encrypted connection itself lives in Ether Link, never in the page. */
window.FN = (() => {
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const S = {st: null, evN: -1, timer: 0, ui: {tab: "party", q: "", res: null, menu: null, restore: false, confirm: null, blocked: false}, toasts: [], shownEv: new Set()};
const ERR = {NO_DNS: "Can't find FrontierNav's server. Check your internet, or try again in a few minutes.", NO_NET: "Can't reach FrontierNav. Check your internet connection.", BLOCKED: "FrontierNav's server refused the connection (blocked by its firewall). Tell the FrontierNav admin.",
  BAD_KEY: "That key isn't right. Check it and try again.", KEY_USED: "That key was already used. Ask the FrontierNav admin for a new one.",
  KEY_RETIRED: "That key no longer works. Ask the FrontierNav admin for a new one.", BANNED: "This account can't use FrontierNav.",
  NO_HANDLE: "Start Star Citizen once so Game.log has your handle.", HANDLE_BANNED: "This account can't use FrontierNav.",
  BAD_CODE: "That backup code didn't work.", NOT_FOUND: "No account with that backup code.", RATE: "Too fast: try again in a minute.",
  NOT_HOSTING: "Host a fleet first.", NO_ADDRESS: "Your internet address isn't known yet. Try again in a moment.", OFFLINE: "They're offline.", NOT_ALLOWED: "They can't be reached.", NO_BOX: "Their app needs an update.",
  WAIT: "You already asked. Wait for their answer.",
  KEY_CHANGED: "Their FrontierNav account changed. Check them in Friends.", NOT_FRIEND: "Not on your friends list.", UPDATE: `Update ${UIx.app} to keep using FrontierNav.`,
  BUSY: "FrontierNav is busy until 7 PM (00:00 UTC).", LIMIT: "Too many connections from this network. Trying again shortly.",
  TOO_MANY: `Signed in on too many copies of ${UIx.app}. This one stepped aside: press Connect to use it here.`, NOT_CONFIGURED: "FrontierNav isn't set up in this build.", ALREADY: "Already friends.",
  EXPIRED: "That invite expired.", BAD_INVITE: "That invite isn't for you.", "timed out": "FrontierNav didn't answer."};
const errText = e => ERR[e] || (e ? String(e) : "Something went wrong.");
const short = (h, n = 20) => String(h || "").length > n ? String(h).slice(0, n) + "…" : String(h || "");
const hname = h => `<span class="fn-h" title="${esc(h)}">${esc(short(h))}</span>`;
const live = () => S.st?.status === "linked";
const isSetUp = () => !!(S.st?.linked || S.st?.me);

async function api(json){ try { return await App.api("/api/fnav", {json}); } catch(e){ return {error: e.message}; } }
async function call(msg){ const r = await api({op: "call", msg}); if (r.error) toastErr(r.error); return r; }
async function poll(){
  clearTimeout(S.timer);
  if (!App.desktop) return;
  const run = S.run = (S.run || 0) + 1;     // only the newest poll sets the next one: overlapping calls made extra loops (stress test 12-20)
  try {
    const st = await App.api(`/api/fnav?after=${Math.max(0, S.evN)}`);
    const first = S.evN < 0;
    for (const e of st.events || []){ if (!first && !S.shownEv.has(e.n)) onEvent(e); S.shownEv.add(e.n); S.evN = Math.max(S.evN, e.n); }
    if (first) S.evN = st.evn || 0;
    const was = JSON.stringify([S.st?.status, S.st?.me, S.st?.hosting, S.st?.off, S.st?.popups, S.st?.log]);
    S.st = st; chrome();
    if (was !== JSON.stringify([st.status, st.me, st.hosting, st.off, st.popups, st.log])) refresh();
    if (live() && st.backupSaved === false && st.hasBackup && !document.querySelector(".fn-modal")) backupModal(true);
  } catch(e){}
  if (run === S.run) S.timer = setTimeout(poll, S.st && (S.st.linked || S.st.status !== "off") ? 1500 : 5000);
}
/** redraw just Fleet's right column (search results, menus): the Deck doesn't redraw its Fleet tab on every render */
// (12-24) friends live in the Friends panel only (Fleet's Friends tab is gone): redraw it, or the FrontierNav page
function redrawCol(){
  drawPanel();
  if (!N.open) return App.render(true);
}
function refresh(){
  const c = App.cur?.id;
  if (c === "telemetry" && App.byId.telemetry.ui.view === "fnav"){
    const ae = document.activeElement; if (ae && /INPUT|SELECT|TEXTAREA/.test(ae.tagName) && ae.closest("[data-fnzone]")) return;
    App.render(true);
  }
}

/* ---------- the OS chip and the taskbar line ---------- */
const STAT = {linked: ["#5ee08a", "LINK STABLE", false], connecting: ["#ffb547", "CONNECTING", true], lost: ["#ff5a4a", "LINK LOST · RETRYING", true],
  busy: ["#ffb547", "BUSY UNTIL " + new Date(Date.UTC(2000, 0, 1, 0, 0)).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}).toUpperCase(), false],
  update: ["#ff5a4a", "UPDATE ETHER LINK", false], needkey: ["#ffb547", "NEEDS A KEY", false], banned: ["#ff5a4a", "NOT AVAILABLE", false]};
function onlineCount(){ return (S.st?.me?.friends || []).filter(f => f.s !== "off").length; }
/** the taskbar's status line while FrontierNav is set up and turned on (else core.js shows TERMINAL EL-04) */
function termText(clock){
  const st = S.st; if (!st || !isSetUp() || st.off || !STAT[st.status]) return null;
  const [c, t, blink] = STAT[st.status];
  return `<i class="fn-sd ${blink ? "fn-blink" : ""}" style="background:${c};box-shadow:0 0 7px ${c}"></i>&nbsp;FRONTIERNAV · ${t} · ${clock}`;
}
function chrome(){
  const ts = document.getElementById("termStat"), txt = termText(App.clock?.() || "");
  if (ts && txt) ts.innerHTML = txt;
  drawBell(); if (N.open) drawPanel();
  const tr = document.querySelector(".topbar .top-right"); if (!tr) return;
  let p = document.getElementById("fnPill");
  const st = S.st, show = st && isSetUp() && !st.off && STAT[st.status];
  if (!show){ p?.remove(); return; }
  if (!p){ p = document.createElement("button"); p.id = "fnPill"; p.className = "fn-pill"; p.title = "FrontierNav"; p.onclick = () => open(); tr.prepend(p); }
  const [c, t, blink] = STAT[st.status], label = st.status === "linked" ? `${onlineCount()} ONLINE` : st.status === "lost" ? "RETRYING" : t.split(" ")[0];
  p.innerHTML = `<i class="${blink ? "fn-blink" : ""}" style="background:${c};box-shadow:0 0 7px ${c}"></i>FRONTIERNAV · ${esc(label)}`;
}
function open(){ App.switchTo("telemetry"); App.nav?.("fnav"); }

/* ---------- pop-ups ---------- */
const KIND = {join: "", inv: "inv", auto: "auto", fr: "fr"};
function stack(){ let s = document.getElementById("fnStack"); if (!s){ s = document.createElement("div"); s.id = "fnStack"; s.className = "fn-stack"; document.body.appendChild(s); } return s; }
function toast(t){
  t.id = t.id || Math.random().toString(36).slice(2); t.born = Date.now(); t.life = t.life || (t.acts ? 60000 : 9000);
  remember(t);
  if (dnd()) return;   // Do not disturb: only in the ! list
  S.toasts = S.toasts.filter(x => !(x.key && x.key === t.key)).concat(t).slice(-5); drawToasts();
}
/* ---------- notifications list (KinaImma 12-21): at most 2 pop-ups on screen; every one also goes in the list behind
   the small ! at the lower right, with Do not disturb. Ether Link's own short messages go in the list too. ---------- */
const N = {hist: [], unseen: 0, missed: 0, open: false, tab: "friends"}, SHOWN = 2, KEEP = 60;
const dnd = () => !!App.sec("app").dnd;
function remember(t, onScreen = false){
  N.hist = N.hist.filter(x => !(t.key && x.key === t.key));
  N.hist.unshift({id: t.id, key: t.key, at: Date.now(), k: t.k, tag: t.tag, html: t.html || esc(t.h || ""), sm: t.sm, acts: t.acts, until: t.acts ? t.born + t.life : 0});
  N.hist.length = Math.min(N.hist.length, KEEP);
  if (!(N.open && N.tab === "notes")){ N.unseen++; if (!onScreen && (dnd() || S.toasts.length >= SHOWN)) N.missed++; }   // missed: never popped up
  drawBell(); if (N.open) drawPanel();
}
/* (12-24) once a choice is made on a notification (in its pop-up or in the list), it leaves the list */
function dropNote(id){
  const n = N.hist.length; N.hist = N.hist.filter(x => x.id !== id);
  if (N.hist.length === n) return;
  if (!N.hist.length) N.unseen = 0;
  drawBell(); if (N.open) drawPanel();
}
const ago = at => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? "now" : s < 3600 ? Math.round(s / 60) + " min" : Math.round(s / 3600) + " h"; };
// (12-24) the taskbar's yellow Friends button (it was a small !): opens the Friends panel. A red ! while there are
// notifications not seen yet
const ICON = `<svg class="tk-fi" viewBox="0 0 24 20" fill="currentColor"><path fill-rule="evenodd" d="M12.299999999999999 6.2a4.1 4.1 0 1 0 8.2 0a4.1 4.1 0 1 0 -8.2 0ZM14.55 5.3h3.6999999999999997a1.05 1.05 0 0 1 0 2.1h-3.6999999999999997a1.05 1.05 0 0 1 0 -2.1Z"/><path d="M10.6 19.5v-2.6a5.8 4.6 0 0 1 11.6 0v2.6Z"/><g stroke="#071722" stroke-width="1.6" paint-order="stroke"><path fill-rule="evenodd" d="M3.8999999999999995 7.6a4.7 4.7 0 1 0 9.4 0a4.7 4.7 0 1 0 -9.4 0ZM6.5 6.6h4.199999999999999a1.2 1.2 0 0 1 0 2.4h-4.199999999999999a1.2 1.2 0 0 1 0 -2.4Z"/><path d="M1.2 20v-2.2a7.4 5.6 0 0 1 14.8 0V20Z"/></g></svg>`;
function bell(){ let b = document.getElementById("fnBell");
  if (!b){ b = document.createElement("button"); b.id = "fnBell"; b.className = "tk-friends"; b.dataset.fnbell = "1"; document.body.appendChild(b); }
  placeBell(b);
  return b; }
function placeBell(b = document.getElementById("fnBell")){
  const tray = document.querySelector(".ch-task .tk-tray");
  if (b && tray && b.parentNode !== tray){ const sep = document.createElement("i"); sep.className = "tk-sep"; tray.append(sep, b); b.classList.add("in-tray"); }
}
function drawBell(){
  const b = bell(), set = isSetUp() && S.st?.configured && live();
  b.classList.toggle("on", N.open); b.classList.toggle("dnd", dnd());
  const html = `${ICON}<span class="tk-fl">Friends</span>${set ? `<em>${onlineCount()}</em>` : ""}${N.unseen ? `<b>!</b>` : ""}`;
  if (b.innerHTML !== html) b.innerHTML = html;
  b.title = N.unseen ? "Friends · new notifications" : "Friends and notifications";
}
function drawList(){ drawPanel(); }
function openList(on){ openPanel(on, on ? "notes" : undefined); }
/* Ether Link's own short messages (App.toast) go in the list as well */
{ const t0 = App.toast.bind(App); App.toast = (msg, err) => { remember({id: Math.random().toString(36).slice(2), k: err ? "a" : "", tag: err ? UIx.app + " ▸ Problem" : UIx.app, h: String(msg), born: Date.now()}, true); return t0(msg, err); }; }
setTimeout(drawBell, 0);
window.FnPop = t => toast(t);   // (12-21) other apps' pop-ups in the same stack (the Fleet's join requests)
function toastErr(e){ toast({k: "", tag: "FrontierNav", h: errText(e), life: 7000}); }
/* each pop-up is built once; the 500 ms tick only moves its bar and countdown. Rebuilding the stack every tick threw
   away the button under the pointer, so clicks on Accept or Join were lost (stress test 12-20) */
function drawToasts(){
  const now = Date.now();
  S.toasts = S.toasts.filter(t => now - t.born < t.life);
  const s = stack(), shown = S.toasts.slice(-SHOWN), ids = new Set(shown.map(t => t.id));   // (12-21) 2 at most; the rest are in the ! list
  for (const n of [...s.children]) if (!ids.has(n.dataset.fntoast)) n.remove();
  for (const t of shown){
    if (!t.el || t.el.parentNode !== s){
      const n = t.el = document.createElement("div"); n.className = `fn-t ${KIND[t.k] ?? ""}`; n.dataset.fntoast = t.id;
      n.innerHTML = `<div class="k">${esc(t.tag)}<em></em><span class="x" data-fnclose="${t.id}">✕</span></div>
      <h4>${t.html || esc(t.h)}${t.sm ? `<small>${esc(t.sm)}</small>` : ""}${t.warn ? `<span class="fn-warn">${esc(t.warn)}</span>` : ""}</h4>
      ${t.acts ? `<div class="acts">${t.acts.map((a, i) => `<button class="btn sm ${i ? "ghost" : ""}" data-fnact="${t.id}:${i}">${esc(a[0])}</button>`).join("")}</div>` : ""}
      <div class="bar"></div>`;
      s.appendChild(n);
    }
    const left = Math.max(0, 1 - (now - t.born) / t.life), em = t.el.querySelector(".k em"), txt = t.exp ? fmtLeft(t.exp) : "now";
    t.el.querySelector(".bar").style.width = (left * 100).toFixed(1) + "%";
    if (em.textContent !== txt) em.textContent = txt;
  }
  if (S.toasts.length && !S.tt) S.tt = setInterval(drawToasts, 500);
  if (!S.toasts.length && S.tt){ clearInterval(S.tt); S.tt = 0; }
}
const fmtLeft = exp => { const s = Math.max(0, Math.round(exp - Date.now() / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function closeToast(id){ S.toasts = S.toasts.filter(t => t.id !== id); drawToasts(); }
function fleetName(){ const s = App.byId.fleet?.ui && window.FleetSnap?.(); return s?.name || ""; }
function onEvent(e){
  const d = e.data || {};
  if (e.t === "party"){
    if (d.kind === "C") return toast({k: "auto", tag: "Auto-invite", h: `Invited ${short(d.h)}`, life: 9000});
    if (d.kind === "J") return toast({k: "join", tag: "Party ▸ Joined", html: `You joined ${hname(d.h)}'s party`, sm: d.fleet ? `Hosting ${d.fleet}` : "Hosting a fleet",
      acts: [["Request to join", () => askJoin(d.h)], ["Not now", () => {}]], key: "party:" + d.h});   // (12-24)
    const fr = d.kind !== "D";
    const acts = d.kind === "B" ? [["Host and invite", () => hostAndInvite(d.h)], ["Not now", () => {}]]
      : d.kind === "A" ? [["Invite to fleet", () => invite(d.h)], ["Always invite", () => { invite(d.h); call({t: "auto", h: d.h, on: true}); }]]
      : [["Invite to fleet", () => invite(d.h)], ["+ Add friend", () => call({t: "freq", h: d.h})]];
    return toast({k: "join", tag: "Party ▸ Joined", html: `${hname(d.h)} joined your party`, sm: fr ? (d.kind === "B" ? "" : "Friend") : "Not a friend", warn: d.kind === "B" ? "NO FLEET HOSTED" : "", acts, key: "party:" + d.h});
  }
  if (e.t === "inv"){
    if (d.auto) return;   // Ether Link joins by itself (fnav.go); the "joining" event says so
    const inFleet = !!App.byId.fleet && window.FleetMode?.();
    return toast({k: "inv", tag: "Fleet invite", html: `${hname(d.from)} · ${esc(d.fleet || "Fleet")}<span class="fn-ver" title="Address and certificate came through FrontierNav">✓ VERIFIED</span>`,
      warn: inFleet ? "IN A FLEET" : "", exp: d.exp, life: Math.max(5000, (d.exp - Date.now() / 1000) * 1000), key: "inv:" + d.id,
      acts: [[inFleet ? "Leave and join" : "Join", () => accept(d)], ["Decline", () => api({op: "decline", invite: d})]]});
  }
  if (e.t === "joining") return d.asked ? toast({k: "inv", tag: "Fleet ▸ Join request", html: `${hname(d.from)} let you in · joining ${esc(d.fleet || "their fleet")}`, key: "ask:" + d.from})
    : toast({k: "auto", tag: "Auto-invite", html: `${hname(d.from)} invited you · joining ${esc(d.fleet || "their fleet")}`});
  // (12-24) a friend asks to join the fleet I host / my ask was turned down
  if (e.t === "jreq") return toast({k: "join", tag: "Fleet ▸ Join request", html: `${hname(d.h)} wants to join your fleet`, exp: d.exp, life: Math.max(5000, ((d.exp || 0) - Date.now() / 1000) * 1000) || 120000, key: "jreq:" + d.h,
    acts: [["Let them in", () => letIn(d.h)], ["Decline", () => api({op: "jdec", h: d.h})]]});
  if (e.t === "jdec") return toast({k: "inv", tag: "Fleet ▸ Join request", html: `${hname(d.h)} can't let you in right now`, key: "ask:" + d.h});
  if (e.t === "invr") return toast({k: "inv", tag: "Fleet invite", html: `${hname(d.from)} ${d.ok ? "is joining" : "declined"}`, key: "sent:" + d.from});
  if (e.t === "freq") return toast({k: "fr", tag: "Friends", html: `${hname(d.h)} wants to add you`, acts: [["Accept", () => call({t: "facc", h: d.h})], ["Decline", () => call({t: "fdec", h: d.h})]], life: 45000});
  if (e.t === "facc") return toast({k: "fr", tag: "Friends", html: `${hname(d.h)} accepted your request`});
}
async function letIn(h){ const r = await api({op: "letin", h}); if (r.error) toastErr(r.error); else toast({k: "inv", tag: "Fleet ▸ Join request", html: `Letting ${hname(h)} in`, key: "jreq:" + h}); }
async function askJoin(h){
  const r = await api({op: "askjoin", h});
  if (r.error) return toastErr(r.error === "NOT_HOSTING" ? "They're not hosting a fleet right now." : r.error);
  toast({k: "inv", tag: "Fleet ▸ Join request", html: `Asked ${hname(h)} to let you in`, sm: "Waiting", exp: Date.now() / 1000 + 120, life: 120000, key: "ask:" + h});
}
async function invite(h){
  const r = await api({op: "invite", h}); if (r.error) return toastErr(r.error);
  toast({k: "inv", tag: "Fleet invite ▸ Sent", html: `Invite sent to ${hname(h)}`, sm: "Waiting", exp: Date.now() / 1000 + 120, life: 120000, key: "sent:" + h});
}
async function hostAndInvite(h){
  const fcfg = App.sec("fleet");
  try { await App.api("/api/fleet", {json: {action: "host", port: Math.max(1024, Math.min(65535, +fcfg.port || 47650)), fleet: fcfg.fleetName || "", name: S.st?.me?.handle || "", autoport: fcfg.autoPort !== false, open: fcfg.open !== false, hide: !!fcfg.hideHost}}); }
  catch(e){ return toastErr(e.message); }
  for (let i = 0; i < 20 && !S.st?.hosting; i++){ await new Promise(r => setTimeout(r, 500)); await poll(); }
  invite(h);
}
async function accept(d){ const r = await api({op: "accept", invite: d}); if (r.error) toastErr(r.error); else { App.switchTo("telemetry"); window.Deck && (Deck.tab = "fleet"); App.render(); } }

/* (12-24) a friend hosting a fleet (and showing it): FrontierNav sends {f, n} */
const hosts = f => !!(f && f.host && f.s !== "off");
const hostLine = f => `${f.host.f || "Fleet"} · ${f.host.n || 1} in fleet`;
const isIn = h => (window.FleetMembers?.() || []).some(n => String(n).toLowerCase() === String(h).toLowerCase());
const changedKey = h => (S.st?.keyChanged || []).some(x => String(x).toLowerCase() === String(h).toLowerCase());
/** a friend's actions (Fleet's column and the Friends panel) */
function friendMenu(f, kc, inFl){
  const U = S.ui, st = S.st || {};
  return `<div class="fn-menu" data-fnzone>${kc ? `<div class="fn-kc"><span>Their account changed. Trust it only if they told you they set it up again.</span><button class="btn xs" data-fnconfirm="trust:${esc(f.h)}">${U.confirm === "trust:" + f.h ? "Trust?" : "Trust new key"}</button></div>` : ""}
    ${hosts(f) && !inFl ? `<div class="bg-mb"><button class="btn xs primary" data-fnask="${esc(f.h)}" ${kc ? "disabled title='Trust their new key first'" : ""}>Request to join</button></div>` : ""}
    <label class="fn-tg" title="Invite them to your fleet when they join your party, and accept their automatic invites to theirs"><span class="fn-sw ${f.auto ? "on" : ""}" data-fnc="auto" data-h="${esc(f.h)}" data-on="${f.auto ? 0 : 1}"></span>Auto-invite</label>
    <div class="bg-mb"><button class="btn xs" data-fninv="${esc(f.h)}" ${kc ? "disabled title='Trust their new key first'" : st.hosting ? "" : "disabled title='Host a fleet first'"}>Invite</button><button class="btn ghost xs" data-fnconfirm="fremove:${esc(f.h)}">${U.confirm === "fremove:" + f.h ? "Remove?" : "Remove"}</button><button class="btn ghost xs fn-bad" data-fnconfirm="block:${esc(f.h)}">${U.confirm === "block:" + f.h ? "Block?" : "Block"}</button></div></div>`;
}

/* ---------- the Friends panel (KinaImma 12-24): slides out from the right like the EL-OS app menu, from the yellow
   Friends button on the taskbar. Friends (with Find a player) and Notifications. ---------- */
const ONE = `<svg viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M4.6 7.4a5.4 5.4 0 1 0 10.8 0a5.4 5.4 0 1 0 -10.8 0ZM7.449999999999999 6.2h5.1a1.35 1.35 0 0 1 0 2.7h-5.1a1.35 1.35 0 0 1 0 -2.7Z"/><path d="M2.6 20v-1.9a7.4 5.4 0 0 1 14.8 0V20Z"/></svg>`;
function friendCards(){
  const st = S.st, U = S.ui;
  if (!st?.configured) return `<div class="fn-empty">FrontierNav isn't available in this build.</div>`;
  if (st.byOther) return `<div class="fn-empty">FrontierNav is running in ${esc(st.byOther)}.</div>`;
  if (!isSetUp()) return `<div class="fn-empty">See who's online, add friends and join their fleets.</div><div class="cp-go"><button class="btn sm" data-fngo>Set up FrontierNav ›</button></div>`;
  const me = st.me || {};
  const card = o => `<div class="fc st-${o.st}${o.open ? " open" : ""}"><div class="fc-m" ${o.menuKey ? `data-fnmenu="${esc(o.menuKey)}"` : ""}><span class="fi">${ONE}</span><span class="ft"><span class="fn" title="${esc(o.h)}"><span class="fnn">${esc(o.h)}</span>${o.v ? UIx.ver() : ""}${o.auto ? `<span class="fn-auto" title="Auto-invite">⟳</span>` : ""}</span><span class="fd">${o.sub}</span></span>${o.right || ""}</div>${o.menu || ""}</div>`;
  const sec = (t, list) => list.length ? `<h2>${t}<span>${list.length}</span></h2><div class="cp-list">${list.join("")}</div>` : "";
  const link = `<div class="cp-me"><i style="${live() ? "" : "background:#ffb547;box-shadow:0 0 6px #ffb547"}"></i><span class="cp-mh" title="${esc(me.handle || "")}">FrontierNav${me.handle ? " · " + esc(me.handle) : ""}</span>${me.v ? UIx.ver() : ""}${live() ? "" : ` · ${esc((STAT[st.status] || ["", st.status])[1])}`}</div>`;
  if (U.q.length >= 2){
    const res = U.res;
    if (!res) return link + `<div class="fn-empty">Searching…</div>`;
    if (!res.length) return link + `<div class="fn-empty">No player called “${esc(U.q)}”</div>`;
    return link + sec("Results", res.map(r => card({h: r.h, st: r.s === "game" ? "game" : r.s === "online" ? "on" : "off", sub: r.s === "game" ? "In game" : r.s === "online" ? "Online" : "Offline",
      right: r.rel === "friend" ? `<span class="fb">FRIEND</span>` : r.rel === "sent" ? `<span class="fb">REQUEST SENT</span>` : r.rel === "incoming" ? `<span class="fr"><button class="btn xs" data-fnc="facc" data-h="${esc(r.h)}">Accept</button></span>` : `<span class="fr"><button class="btn xs" data-fnc="freq" data-h="${esc(r.h)}">+ Add</button></span>`})));
  }
  const fr = me.friends || [];
  const ago = t => { if (!t) return "Offline"; const d = Date.now() / 1000 - t; return d < 3600 ? Math.max(1, Math.round(d / 60)) + " min ago" : d < 86400 ? Math.round(d / 3600) + " h ago" : Math.round(d / 86400) + " d ago"; };
  const fCard = (f, stc, sub) => { const kc = changedKey(f.h), inFl = isIn(f.h), open = U.menu === "f:" + f.h;
    const chips = (kc ? `<span class="fb kc">KEY CHANGED</span>` : "") + (hosts(f) ? `<span class="fb">HOSTING</span>` : inFl ? `<span class="fb g">IN FLEET</span>` : "");
    return card({h: f.h, v: f.v, auto: f.auto, st: stc, sub, right: chips ? `<span class="fr">${chips}</span>` : "", menuKey: "f:" + f.h, open, menu: open ? friendMenu(f, kc, inFl) : ""}); };
  const reqs = (me.reqIn || []).map(r => card({h: r.h, st: "req", sub: "Wants to add you", right: `<span class="fr"><button class="btn xs" data-fnc="facc" data-h="${esc(r.h)}">Accept</button><button class="btn ghost xs" data-fnc="fdec" data-h="${esc(r.h)}">✕</button></span>`}))
    .concat((me.reqOut || []).map(r => card({h: r.h, st: "off", sub: "Request sent", right: `<span class="fr"><button class="btn ghost xs" data-fnc="fcancel" data-h="${esc(r.h)}">Cancel</button></span>`})));
  const out = link + sec("Requests", reqs)
    + sec("Hosting fleet", fr.filter(hosts).map(f => fCard(f, "host", hostLine(f))))
    + sec("In game", fr.filter(f => f.s === "game" && !hosts(f)).map(f => fCard(f, "game", "In game")))
    + sec("Online", fr.filter(f => f.s === "online" && !hosts(f)).map(f => fCard(f, "on", "Online")))
    + sec("Offline", fr.filter(f => f.s === "off").map(f => fCard(f, "off", ago(f.seen))));
  return out + (!fr.length && !reqs.length ? `<div class="fn-empty">No friends yet. Find a player above.</div>` : "");
}
const NCOL = {inv: "#5ee08a", auto: "#6fa8ff", fr: "#a98bff", a: "#ffb547", join: "#b98aff"};
function noteCards(){
  const now = Date.now();
  return `<div class="cp-dnd"><label class="fn-tg"><span class="fn-sw ${dnd() ? "on" : ""}" data-fndnd></span>Do not disturb</label><span class="sp"></span><button class="btn ghost xs" data-fnclear ${N.hist.length ? "" : "disabled"}>Clear</button></div>`
    + (N.hist.length ? `<div class="cp-list cp-notes">${N.hist.map(n => `<div class="nc" style="--c:${NCOL[n.k] || "#5fc8ff"}"><div class="k">${esc(n.tag)}<em>${ago(n.at)}</em></div><div class="t">${n.html}${n.sm ? ` <small>${esc(n.sm)}</small>` : ""}</div>
      ${n.acts && n.until > now ? `<div class="acts">${n.acts.map((a, i) => `<button class="btn xs ${i ? "ghost" : ""}" data-fnhact="${n.id}:${i}">${esc(a[0])}</button>`).join("")}</div>` : ""}</div>`).join("")}</div>`
      : `<div class="fn-empty">No notifications yet</div>`);
}
function panelEls(){
  let p = document.getElementById("fnPanel");
  if (!p){
    const sc = document.createElement("div"); sc.id = "fnScrim"; sc.className = "cp-scrim"; sc.dataset.fnpclose = "1"; document.body.appendChild(sc);
    p = document.createElement("aside"); p.id = "fnPanel"; p.className = "cp"; p.setAttribute("aria-label", "Friends and notifications"); document.body.appendChild(p);
  }
  return p;
}
function drawPanel(){
  if (!N.open) return;
  const p = panelEls(), U = S.ui, notes = N.tab === "notes";
  const ae = document.activeElement, typing = ae?.dataset?.fnq !== undefined && !!ae.closest("#fnPanel"), pos = typing ? ae.selectionStart : 0;
  const sc = p.querySelector(".cp-b")?.scrollTop || 0;
  const on = onlineCount(), set = isSetUp() && S.st?.configured;
  p.innerHTML = `<div class="cp-top" data-fnzone>${notes ? `<b class="cp-title">Notifications</b>` : `<label class="fn-src cp-src"><input class="inp" data-fnq placeholder="Find a player" value="${esc(U.q)}" autocomplete="off" ${set ? "" : "disabled"}>${U.q ? `<button type="button" class="fn-srcx" data-fnqx title="Clear" aria-label="Clear the search">✕</button>` : ""}</label>`}<button class="cp-x" data-fnpclose title="Close">✕</button></div>
    <div class="cp-tabs"><button class="${notes ? "" : "on"}" data-fnptab="friends">Friends${set && live() ? ` <em>${on}</em>` : ""}</button><button class="${notes ? "on" : ""}" data-fnptab="notes">Notifications${N.unseen ? ` <u>!</u>` : ""}</button></div>
    <div class="cp-b">${notes ? noteCards() : friendCards()}</div>`;
  p.querySelector(".cp-b").scrollTop = sc;
  if (typing){ const i = p.querySelector("[data-fnq]"); if (i){ i.focus(); i.setSelectionRange(pos, pos); } }
}
function openPanel(on, tab){
  N.open = on; if (tab) N.tab = tab;
  if (on && N.tab === "notes"){ N.unseen = 0; N.missed = 0; }
  if (on){ panelEls(); drawPanel(); App.closeDrawer?.(); } else S.ui.menu = null;   // (12-25) one side panel at a time: opening Friends slides the menu away
  requestAnimationFrame(() => document.body.classList.toggle("cp-open", on));
  drawBell();
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && N.open && !document.querySelector(".fn-modal")) openPanel(false); });

/* ---------- Interlink › FrontierNav ---------- */
function page(){
  const st = S.st || {}, me = st.me || {}, U = S.ui, setup = isSetUp() && st.status !== "needkey";
  const done = `<span class="tl-done">✓ Done</span>`, todo = `<span class="tl-todo">Not done</span>`;
  let box;
  if (!st.configured) box = ["k-setup", "FrontierNav isn't available", `This build of ${UIx.app} has no FrontierNav server set.`, ""];
  /* (12-24) Ether Link and Interlink Portable on one PC: one FrontierNav connection, in the one started first */
  else if (st.byOther) box = ["", `FrontierNav is running in ${st.byOther}`, `Close ${esc(st.byOther)} to connect from here.`, ""];
  else if (!isSetUp() || st.status === "needkey") box = ["k-setup", "FrontierNav is not set up", st.err && st.err !== "NEED_KEY" ? esc(errText(st.err)) : "Friends and fleet invites over the internet. Optional.", ""];
  else if (st.status === "linked") box = ["k-live", "FrontierNav connected", `${esc(short(me.handle, 24))}${me.v ? UIx.ver() : ""} · ${onlineCount()} friend${onlineCount() === 1 ? "" : "s"} online${me.gh && String(me.gh).toLowerCase() !== String(me.handle).toLowerCase() ? `<br><span class="fl-warn">In game as ${esc(short(me.gh, 24))}: not verified</span>` : ""}`, `<button class="btn ghost sm" data-fnop="disconnect">Disconnect</button>`];
  else if (st.status === "connecting") box = ["", "Connecting to FrontierNav", "", `<button class="btn ghost sm" data-fnop="disconnect">Stop</button>`];
  else if (st.status === "update") box = ["k-setup", `Update ${UIx.app}`, `FrontierNav needs ${UIx.app} ${esc(st.min || "")} or newer.`, ""];
  else if (st.status === "banned") box = ["k-setup", "FrontierNav isn't available", "This account can't use FrontierNav.", ""];
  else if (st.status === "busy") box = ["", "FrontierNav is busy", "Back at 7 PM (00:00 UTC). Fleets by address and code still work.", ""];
  else box = ["", "FrontierNav not connected", st.status === "lost" ? "Retrying…" : "Set up, but not connected right now.", `<button class="btn primary sm" data-fnop="connect">Connect</button>`];
  let h = UIx.head("Interlink", "FrontierNav");   // (12-24) Back to Interlink is at the top of the menu
  // box[2] is markup (the verified badge, the not-verified line): every value in it is escaped where it's built
  h += `<div class="tl-box ${box[0]}"><i></i><div><b>${esc(box[1])}</b>${box[2] ? `<span>${box[2]}</span>` : ""}</div><div class="tl-box-b">${box[3]}</div></div>`;
  if (!st.configured) return h;
  const handle = st.handle || me.handle;
  if (!setup){
    h += `<div class="panel tl-steps" data-fnzone><div class="panel-title">Set up FrontierNav</div><ol class="tl-ol">
      <li>${U.restore ? "Enter your backup code." : "Enter your access key."} ${todo} ${UIx.help(U.restore ? "The code you saved when you set up FrontierNav on your other PC." : "Keys come from the FrontierNav admin. One key per account.")}
        <div class="fn-key">${U.restore ? `<input class="inp" data-fnin="code" placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" autocomplete="off"><button class="btn primary sm" data-fnop="restore">Restore</button>`
          : `<input class="inp" data-fnin="key" placeholder="FNU-XXXX-XXXX-XXXX" autocomplete="off"><button class="btn primary sm" data-fnop="link" ${handle ? "" : "disabled"}>Link</button>`}</div>
        <div style="font-size:12.5px;margin-top:4px"><a data-fnrestore>${U.restore ? "‹ Use an access key instead" : "Moving from another PC? Use your backup code ›"}</a></div>
        ${U.err ? `<div class="fn-err">${esc(errText(U.err))}</div>` : ""}</li>
      <li>${UIx.app} reads your handle from Game.log. ${handle ? `<span class="tl-done" title="${esc(handle)}">✓ ${esc(short(handle))}</span>` : `<span class="tl-todo">Start Star Citizen once</span>`}</li>
      <li>Add your first friend in Fleet › Friends. ${todo}</li></ol></div>`;
    return h + `<div class="fn-onecol mt">${logPanel(st)}</div>`;
  }
  const s = me.settings || {}, sel = (k, v) => `<select class="inp" data-fnset="${k}">${[["all", "Everyone"], ["group", "My group only"], ["none", "Nobody"]].map(([x, n]) => `<option value="${x}" ${v === x ? "selected" : ""}>${n}</option>`).join("")}</select>`;
  const opt = (on, attr, t, help) => `<label class="opt"><span class="chk"><input type="checkbox" ${attr} ${on ? "checked" : ""}><span></span></span>${t}${help ? " " + UIx.help(help) : ""}</label>`;
  const settings = `<div class="panel" data-fnzone><div class="panel-title">Settings ${UIx.help("FrontierNav sees your handle, whether you're online or in game, and invites you send. Never aUEC, location, vitals, ship or telemetry. Off until you enter a key.")}</div>
    ${opt(!st.off, `data-fnlocal="autoconnect"`, `Connect to FrontierNav when ${UIx.app} starts`)}
    ${opt(st.popups, `data-fnlocal="popups"`, "Party pop-ups", "When someone joins your in-game party: invite them to your fleet")}
    ${opt(s.autoNonFriends, `data-fnflag="autoNonFriends"`, "Allow automatic invites from non-friends")}
    <div class="fn-cap" style="margin-top:14px">PRIVACY</div>
    ${opt(s.appearOffline, `data-fnflag="appearOffline"`, "Appear offline", "Friends see you as Offline. Invites still work when you send them.")}
    <div class="fn-selrow"><span>Who can find me in search</span>${sel("find", s.find)}</div>
    <div class="fn-selrow"><span>Who can send me friend requests</span>${sel("requests", s.requests)}</div>
    <div class="fn-links"><a data-fnblocked>Blocked players · ${(me.blocked || []).length} ${U.blocked ? "▾" : "›"}</a><a data-fnbackup>Backup code ›</a><a class="bad" data-fnconfirm="delete:">${U.confirm === "delete:" ? "Click again to delete everything" : "Delete my FrontierNav account"}</a></div>
    ${U.blocked ? `<div class="fn-blk">${(me.blocked || []).map(b => `<div class="fn-selrow"><span title="${esc(b)}">${esc(short(b, 28))}</span><button class="btn ghost xs" data-fnc="unblock" data-h="${esc(b)}">Unblock</button></div>`).join("") || `<div class="muted">Nobody</div>`}</div>` : ""}</div>`;
  const g = me.group;
  const group = g ? `<div class="panel"><div class="panel-title">Group</div><div class="fn-gname">${esc(g.name)}</div>
    <div class="fn-kv"><b>${(g.admins || []).length > 1 ? "Admins" : "Admin"}</b><span>${esc([].concat(g.admins || []).join(" · ") || "—")}</span><b>Members</b><span>${+g.members || 0} · <span style="color:#5ee08a">${+g.online || 0} online</span></span>
      <b>Joined</b><span>${new Date(g.joined * 1000).toDateString().slice(4, 10)}</span><b>Key</b><span class="mono">FNG-····-····-${esc(g.hint)}</span></div>
    <div class="fn-gacts"><a class="btn ghost sm" href="https://${esc(st.url || "")}/admin" target="_blank" rel="noopener" title="Group admins manage the group on the FrontierNav website">Manage group ›</a>
      <button class="btn ghost sm fn-bad" data-fnconfirm="leave:">${U.confirm === "leave:" ? "Leave? Click again" : "Leave group"}</button>
      <span class="muted" style="font-size:12.5px">You'll need a user key or another group key to rejoin FrontierNav.</span></div></div>` : "";
  h += `<div class="${g ? "grid2" : "fn-onecol"} mt">${settings}${group}</div><div class="fn-onecol mt">${logPanel(st)}</div>`;
  return h;
}

/* ---------- debug log ---------- */
const LOG_LEVELS = [["debug", "Everything"], ["info", "Main events"], ["warn", "Problems only"], ["off", "Off"]];
function logPanel(st){
  const lv = st.log || "debug";
  return `<div class="panel" data-fnzone><div class="panel-title">Debug log ${UIx.help("Records what FrontierNav, the relay and the fleet link do, to track down problems. Never your key, backup code, invites or friends' statuses. Saved in %LOCALAPPDATA%\\SCEtherLink\\logs (2 MB, last 3 files).")}</div>
    <div class="fn-selrow"><span>What to record</span><select class="inp" data-fnlog>${LOG_LEVELS.map(([v, n]) => `<option value="${v}" ${lv === v ? "selected" : ""}>${n}</option>`).join("")}</select></div>
    <div class="fn-links"><a data-fnlogview>View log ›</a><a data-fnlogdir>Open log folder ›</a></div></div>`;
}
async function logModal(){
  const m = document.createElement("div"); m.className = "fn-modal";
  m.innerHTML = `<div class="fn-mbox fn-logbox"><div class="fn-loghead"><h3>Debug log</h3><input class="inp" data-lf placeholder="Filter: relay, invite, a handle…" autocomplete="off">
    <label class="opt"><span class="chk"><input type="checkbox" data-lfollow checked><span></span></span>Follow</label></div>
    <pre class="fn-log" data-lp></pre>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px"><button class="btn ghost sm" data-ldir>Open folder</button><button class="btn sm" data-lc>⧉ Copy shown</button><button class="btn primary sm" data-lx>Close</button></div></div>`;
  document.body.appendChild(m);
  const pre = m.querySelector("[data-lp]"), lf = m.querySelector("[data-lf]"), fol = m.querySelector("[data-lfollow]");
  let lines = [], since = 0, alive = true;
  const lvl = l => (l.match(/^\S+ (\w+)/) || [])[1] || "";
  const draw = () => {
    const f = lf.value.trim().toLowerCase(), shown = f ? lines.filter(l => l.toLowerCase().includes(f)) : lines;
    pre.innerHTML = shown.slice(-1500).map(l => `<span class="lv-${lvl(l).toLowerCase()}">${esc(l)}</span>`).join("\n") || `<span class="muted">Nothing yet</span>`;
    if (fol.checked) pre.scrollTop = pre.scrollHeight;
  };
  const pull = async () => {
    if (!alive) return;
    const r = await api({op: "logTail", after: since});
    if (r.lines?.length){ lines = lines.concat(r.lines).slice(-3000); draw(); }
    if (r.since != null) since = r.since;
    if (alive) setTimeout(pull, 1500);
  };
  const close = () => { alive = false; m.remove(); };
  lf.oninput = draw;
  m.querySelector("[data-lx]").onclick = close;
  m.onclick = e => { if (e.target === m) close(); };
  m.querySelector("[data-ldir]").onclick = () => api({op: "logFolder"});
  m.querySelector("[data-lc]").onclick = () => { const f = lf.value.trim().toLowerCase(); navigator.clipboard?.writeText((f ? lines.filter(l => l.toLowerCase().includes(f)) : lines).join("\n")).then(() => { m.querySelector("[data-lc]").textContent = "✓ Copied"; }); };
  draw(); pull();
}

/* ---------- backup code ---------- */
async function backupModal(first){
  const r = await api({op: "backup"}); if (!r.code) return;
  const m = document.createElement("div"); m.className = "fn-modal";
  m.innerHTML = `<div class="fn-mbox"><h3>${first ? "Save your backup code" : "Backup code"}</h3><div class="muted" style="font-size:14px">Moving PCs or reinstalling? This code brings your account and friends back.</div>
    <div class="fn-code">${esc(r.code)}</div>
    <div style="display:flex;gap:8px"><button class="btn sm" data-c>⧉ Copy</button><a class="btn ghost sm" download="FrontierNav backup code.txt" href="data:text/plain;charset=utf-8,${encodeURIComponent("FrontierNav backup code\r\n" + r.code + "\r\n")}">Save as file</a></div>
    <label class="opt" style="margin-top:14px"><span class="chk"><input type="checkbox" data-ok ${first ? "" : "checked"}><span></span></span>I saved it somewhere safe</label>
    <div class="muted" style="font-size:12.5px;margin:4px 0 14px">Anyone with this code can sign in as you. Show it again in FrontierNav › Settings.</div>
    <div style="display:flex;justify-content:flex-end"><button class="btn primary sm" data-d ${first ? "disabled" : ""}>Done</button></div></div>`;
  document.body.appendChild(m);
  m.querySelector("[data-c]").onclick = () => navigator.clipboard?.writeText(r.code).then(() => { m.querySelector("[data-c]").textContent = "✓ Copied"; });
  m.querySelector("[data-ok]").onchange = e => { m.querySelector("[data-d]").disabled = !e.target.checked; };
  m.querySelector("[data-d]").onclick = async () => { await api({op: "backupSaved"}); m.remove(); poll(); };
}

/* ---------- clicks and inputs (any page) ---------- */
let qT = 0;
document.addEventListener("input", e => {
  const t = e.target;
  if (t.dataset.fnq !== undefined){ S.ui.q = t.value.trim(); S.ui.res = null; clearTimeout(qT);
    if (S.ui.q.length >= 2) qT = setTimeout(async () => { const q = S.ui.q; const r = await call({t: "search", q}); if (q === S.ui.q){ S.ui.res = r.res?.list || []; redrawCol(); } }, 350);
    redrawCol(); }
  if (t.dataset.fnin !== undefined) S.ui[t.dataset.fnin] = t.value;
});
document.addEventListener("change", async e => {
  if (e.target.dataset?.fnlog !== undefined){ await api({op: "logLevel", level: e.target.value}); return poll(); }
  const t = e.target;
  if (t.dataset.fnlocal) { await api({op: t.dataset.fnlocal, on: t.checked}); poll(); }
  if (t.dataset.fnflag || t.dataset.fnset){
    const s = {...(S.st?.me?.settings || {})};
    if (t.dataset.fnflag) s[t.dataset.fnflag] = t.checked; else s[t.dataset.fnset] = t.value;
    await call({t: "set", ...s}); if (S.st?.me) S.st.me.settings = s;
  }
});
document.addEventListener("click", async e => {
  const t = e.target, q = s => t.closest(s); let el;
  if ((el = q("[data-fnqx]"))){ e.preventDefault(); const inP = !!el.closest("#fnPanel"); clearTimeout(qT); S.ui.q = ""; S.ui.res = null; redrawCol();   // (12-24) the ✕ in Find a player
    return document.querySelector(inP ? "#fnPanel [data-fnq]" : ".bg-party [data-fnq]")?.focus(); }
  if ((el = q("[data-fnclose]"))) return closeToast(el.dataset.fnclose);
  if ((el = q("[data-fnbell]"))) return openPanel(!N.open, N.unseen ? "notes" : N.open ? undefined : N.tab);
  if ((el = q("[data-fnpclose]"))) return openPanel(false);
  if ((el = q("[data-fnptab]"))){ N.tab = el.dataset.fnptab; if (N.tab === "notes"){ N.unseen = 0; N.missed = 0; } drawBell(); return drawPanel(); }
  if ((el = q("[data-fnask]"))){ e.stopPropagation(); S.ui.menu = null; redrawCol(); return askJoin(el.dataset.fnask); }
  if (q("[data-fndnd]")){ const a = App.sec("app"); a.dnd = !a.dnd; App.saveSettings(); if (a.dnd){ S.toasts = []; drawToasts(); } return drawBell(); }
  if (q("[data-fnclear]")){ N.hist = []; N.unseen = 0; drawBell(); return drawList(); }
  if ((el = q("[data-fnhact]"))){ const [id, i] = el.dataset.fnhact.split(":"); const n = N.hist.find(x => x.id === id); closeToast(id); dropNote(id); n?.acts?.[+i]?.[1]?.(); return drawList(); }

  if ((el = q("[data-fnact]"))){ const [id, i] = el.dataset.fnact.split(":"); const to = S.toasts.find(x => x.id === id); closeToast(id); dropNote(id); to?.acts?.[+i]?.[1]?.(); return; }
  if ((el = q("[data-fngo]"))){ if (N.open) openPanel(false); return open(); }
  if ((el = q("[data-fnmenu]"))){ S.ui.menu = S.ui.menu === el.dataset.fnmenu ? null : el.dataset.fnmenu; S.ui.confirm = null; return redrawCol(); }
  if ((el = q("[data-fnc]"))){ e.stopPropagation(); const m = {t: el.dataset.fnc, h: el.dataset.h}; if (m.t === "auto") m.on = el.dataset.on === "1";
    await call(m); if (S.ui.q.length >= 2 && (m.t === "freq" || m.t === "facc")){ const r = await call({t: "search", q: S.ui.q}); S.ui.res = r.res?.list || []; } await poll(); return redrawCol(); }
  if ((el = q("[data-fninv]"))){ e.stopPropagation(); S.ui.menu = null; redrawCol(); return invite(el.dataset.fninv); }
  if ((el = q("[data-fnconfirm]"))){ e.stopPropagation(); const k = el.dataset.fnconfirm;
    const re = () => redrawCol();
    if (S.ui.confirm !== k){ S.ui.confirm = k; S.ui.confirmAt = Date.now(); setTimeout(() => { if (S.ui.confirm === k){ S.ui.confirm = null; re(); } }, 3500); return re(); }
    if (App.confirmTooSoon(S.ui.confirmAt, e)) return;          // a double-click asks, it doesn't answer
    S.ui.confirm = null; S.ui.menu = null; const [op, h] = k.split(":");
    if (op === "trust"){ const r = await api({op, h}); if (r.error) toastErr(r.error); }
    else if (op === "delete" || op === "leave") await call({t: op}); else await call({t: op, h});
    await poll(); return re(); }
  if ((el = q("[data-fnrestore]"))){ S.ui.restore = !S.ui.restore; S.ui.err = null; return App.render(true); }
  if ((el = q("[data-fnblocked]"))){ S.ui.blocked = !S.ui.blocked; return App.render(true); }
  if ((el = q("[data-fnbackup]"))) return backupModal(false);
  if ((el = q("[data-fnlogview]"))) return logModal();
  if ((el = q("[data-fnlogdir]"))) return api({op: "logFolder"});
  if ((el = q("[data-fnop]"))){
    const op = el.dataset.fnop; S.ui.err = null;
    if (op === "link" || op === "restore"){ el.disabled = true; el.textContent = "…";
      const r = await api(op === "link" ? {op, key: S.ui.key || ""} : {op, code: S.ui.code || ""});
      if (r.error) S.ui.err = r.error; else { S.ui.key = S.ui.code = ""; S.ui.restore = false; }
      await poll(); return App.render(true); }
    await api({op}); await poll(); return App.render(true);
  }
}, true);

setTimeout(poll, 1200);
return {page, termText, poll, get state(){ return S.st; }, toast, placeBell, closePanel: () => { if (N.open) openPanel(false); }};
})();

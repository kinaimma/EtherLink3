/* Fleet (Ships & combat): friends share their status between Ether Link apps and see each other on a holo table.
   - One player hosts (their app opens an encrypted fleet server on a TCP port and shows a 6-digit join code); the
     others join with the host's address and the code. See fleet.go for the protocol and what it does and doesn't
     protect against.
   - What you send is built here, once a second, from what this app already reads: telemetry (when the game serves it:
     ship, hull, shield faces, vitals, location) and Game.log (system, planet or station, quantum target), plus what you
     set by hand (ship, status, a short note). Each part can be switched off. aUEC is never sent.
   - The Star Map shows fleet members too (App.byId.fleet.positions()).
   - Hosting can open the port on the router by itself (UPnP / NAT-PMP / PCP, portmap.go); the address box says whether it
     worked, whether the internet provider's shared address (CGNAT) blocks it, and whether the fleet answers from outside. */
(() => {
const UI = {view: "fleet", focus: null, confirmLeave: false};
const F = {snap: null, err: "", busy: false, pubip: "", ships: null, viewer: null, host: null, vloading: false, lastSent: "", gl: null, te: null};
let cfg;
/* on screen: the Fleet module itself, or the Fleet tab of the Deck */
const here = () => App.cur?.id === "fleet" || (App.cur?.id === "telemetry" && window.Deck?.tab === "fleet" && document.body.classList.contains("dk-on"));
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const TAGS = [["ready", "Ready", "#7dff9a"], ["busy", "Busy", "#5fe3ff"], ["help", "Need help", "#ffc04a"], ["down", "Down", "#ff5a4a"], ["afk", "AFK", "#8a96a3"]];
const TAG = Object.fromEntries(TAGS.map(t => [t[0], t]));

function init(){
  cfg = App.sec("fleet");
  cfg.share = Object.assign({loc: true, vitals: true, ship: true, read: true}, cfg.share || {});
  cfg.port = +cfg.port || 47650; cfg.tag ||= "ready";
  if (App.desktop) setTimeout(loop, 1500);
}
const api = (body) => App.api("/api/fleet", body ? {json: body} : undefined);
function ships(){
  if (!F.ships && !F.shipsAsked){ F.shipsAsked = true;
    fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : []).then(L => { F.ships = (L || []).sort((a, b) => a.name.localeCompare(b.name)); if (here()) App.render(); }).catch(() => { F.ships = []; }); }
  return F.ships || [];
}
const shipName = id => ships().find(s => s.id === id)?.name || (id || "").split("_").slice(1).join(" ");
/* a game class name (telemetry class_name, Game.log entity) → our ship pack id: the longest pack id it starts with */
function packId(cls){
  if (!cls) return ""; const L = ships(); let best = "";
  const c = String(cls).toLowerCase();
  for (const s of L){ const k = s.id.toLowerCase(); if ((c === k || c.startsWith(k + "_")) && k.length > best.length) best = s.id; }
  return best;
}

/* ---------- my status ---------- */
function myStatus(){
  const s = F.gl?.state || F.gl || {}, te = F.te, fr = te && (te.status === "live" || te.status === "stale") ? te.frame : null;
  const vs = fr?.vehicle?.state, act = fr?.actor || {}, vit = act.vitals || {}, ast = act.state || {};
  const g = x => x && x.max ? Math.max(0, Math.min(1, x.current / x.max)) : null;
  /* no timestamp in here: the live link only sends my status when it changes, and the host stamps "seen" itself */
  const out = {v: 1, tag: cfg.tag, note: (cfg.note || "").slice(0, 80), src: fr ? "telemetry" : F.gl ? "gamelog" : "manual"};
  if (cfg.share.ship){
    const tid = vs ? packId(vs.class_name) : "";
    const id = tid || cfg.ship || "";
    if (vs || id){
      out.ship = {id, name: vs ? Names.ship(vs.name || vs.class_name) : (id ? shipName(id) : ""), cls: vs?.class_name || "", role: ast.crew_role || "", seat: ast.seat_name || ""};
      if (vs){ if (vs.health != null) out.ship.hull = Math.max(0, Math.min(1, +vs.health > 1 ? +vs.health / 100 : +vs.health));
        if (vs.shields){ out.ship.shield = vs.shields.level != null ? Math.max(0, Math.min(1, +vs.shields.level > 1 ? +vs.shields.level / 100 : +vs.shields.level)) : null;
          if (Array.isArray(vs.shields.faces)) out.ship.faces = vs.shields.faces.slice(0, 8).map(x => Math.max(0, Math.min(1, +x > 1 ? +x / 100 : +x))); }
        if (vs.quantum_travel) out.ship.qt = vs.quantum_travel.state || ""; }
      out.onFoot = !!(fr && !vs) || cfg.onFoot === true;
    }
  }
  if (cfg.share.vitals && fr){ out.vitals = {health: g(vit.health), o2: g(vit.oxygen), temp: vit.body_temperature?.current ?? null};
    if (ast.locomotion) out.vitals.move = ast.locomotion; }
  if (cfg.share.loc){
    const hier = ast.location?.hierarchy || [];
    out.loc = {system: s.system || "", body: s.body || "", type: s.bodyType || "", place: s.location || "", armistice: !!s.armistice, jur: s.jurisdiction || "",
      qt: s.qtTarget && (s.qtSelectedAt || 0) > (s.qtArrivedAt || 0) && Date.now() - s.qtSelectedAt < 600000 ? s.qtTarget : "",
      hier: hier.map(h => h.display_name || h.id).filter(Boolean).slice(-4)};
  }
  const tele = teleSnap(fr); if (tele) out.tele = tele;
  return out;
}
/* Your Interlink readouts for your crew (KinaImma 2026-12-03: fleets are invite-only, so friends see each other's pages,
   read-only). Only what the share boxes allow: vitals and environment with Vitals, the vehicle and weapons with Ship,
   the game's location with Location. Never your aUEC (removed here and again by the host) and never your event log
   (it isn't in the telemetry). Numbers are rounded to 4 digits so it stays small (the fleet caps a status at 16 KB). */
function teleSnap(fr){
  if (!fr || !cfg.share.read) return null;
  const a = fr.actor || {}, o = {}, act = {};
  if (cfg.share.vitals){ if (a.vitals) act.vitals = a.vitals; if (a.environment) act.environment = a.environment; }
  if (a.state){ const s = Object.assign({}, a.state); delete s.uec_balance; if (!cfg.share.loc) delete s.location; act.state = s; }
  if (Object.keys(act).length) o.actor = act;
  if (cfg.share.ship){ if (fr.vehicle) o.vehicle = fr.vehicle; if (fr.weapons) o.weapons = fr.weapons; }
  if (fr.game?.debug) o.game = {debug: {fps: fr.game.debug.fps, network: fr.game.debug.network}};
  const json = x => JSON.stringify(x, (k, v) => /uec|balance/i.test(k) ? undefined : typeof v === "number" && !Number.isInteger(v) ? +v.toPrecision(4) : v);
  let j = json(o);
  if (j.length > 12000 && o.weapons?.weapons){ o.weapons = Object.assign({}, o.weapons, {weapons: o.weapons.weapons.slice(0, 8)}); j = json(o); }
  if (j.length > 12000 && o.actor?.environment){ delete o.actor.environment; j = json(o); }
  return j.length > 12000 ? null : JSON.parse(j);
}
/* the party, for Interlink: every member with their status (the demo wing when you're not in a fleet) */
function party(){
  const s = F.snap?.mode ? F.snap : demoOn() ? demoSnap() : null; if (!s) return null;
  const fl = s.fleet || {};
  return {demo: s.mode === "demo", you: fl.you || "", now: fl.now || Date.now(),
    list: listOf(s).map(({m, st, state}) => ({id: m.id, name: m.name, host: !!m.host, you: m.id === fl.you, seen: m.seen, state, st, tag: st.tag || "ready"}))};
}
const myName = () => (cfg.name || F.gl?.state?.handle || "").trim() || "Pilot";

/* ---------- background loop: keep my status flowing while I'm in a fleet ---------- */
let timer = null;
async function loop(){
  clearTimeout(timer);
  try {
    F.snap = await api();
    if (F.snap.mode || F.snap.phones > 0){   // in a fleet, or a phone on the phone link (it shows your status too)
      if (!F.glOn){ F.glOn = true; App.api("/api/gamelog", {json: {enabled: true, user: "fleet"}}).catch(() => {}); }
      try { F.gl = await App.api("/api/gamelog"); } catch(e){}
      try { F.te = await App.api("/api/telemetry/state"); } catch(e){}
      ships();
      await api({action: "me", status: myStatus(), name: myName()});
    } else if (F.glOn){ F.glOn = false; App.api("/api/gamelog", {json: {enabled: false, user: "fleet"}}).catch(() => {}); }
  } catch(e){ F.snap = F.snap || null; }
  /* redraw only when something on screen changed: a full page rebuild every second made the app (and the game, on a busy
     PC) hitch. "ago" times count in 5 s steps so they still tick. */
  const key = here() ? renderKey() + "|" + (UI.setup ? 1 : 0) + (demoOn() ? 1 : 0) : "";
  const demoLive = here() && !F.snap?.mode && demoOn() && !UI.setup;
  if (here() && key !== F.rk && !document.activeElement?.matches?.("input,select,textarea")){ F.rk = key; App.render(true); }
  else if (here() && key !== F.mk){ F.mk = key; mount(); }
  else if (demoLive) mount(listOf(demoSnap()));                 // the demo wing's hull and shields keep moving
  timer = setTimeout(loop, F.snap?.mode || demoLive ? 1000 : F.snap?.phones > 0 ? 2000 : 4000);
}

function renderKey(){
  const s = F.snap; if (!s) return "none";
  const fl = s.fleet || {}, now = fl.now || Date.now();
  return JSON.stringify([s.mode, s.state, s.error, s.code, s.port, (s.addrs || []).join(), (s.ipv6 || []).join(), s.portmap, s.link, F.pubip, F.err, F.busy, F.te?.status, !!F.gl?.state?.system,
    (fl.members || []).map(m => [m.id, m.name, m.lost, {...(m.status || {}), t: 0}, Math.floor((now - m.seen) / 5000)]), (fl.events || []).length, fl.events?.[fl.events.length - 1]?.at]);
}
/* ---------- views ---------- */
const members = () => F.snap?.fleet?.members || [];
const pct = v => v == null ? "—" : Math.round(v * 100) + "%";
const ago = ms => ms < 5000 ? "now" : ms < 60000 ? Math.round(ms / 1000) + " s ago" : Math.round(ms / 60000) + " min ago";
function locText(st){
  const l = st?.loc; if (!l) return st ? "Location not shared" : "";
  const deep = (l.hier || []).slice(-2).join(" · ");
  const base = deep || [l.body, l.system].filter(Boolean).join(" · ") || (l.system ? l.system + " space" : "Unknown");
  return base + (l.qt ? " → quantum to " + prettyQT(l.qt) : "") + (l.armistice ? " · armistice" : "");
}
const prettyQT = s => String(s).replace(/^(MISSION_QT_|OOC_|QT_)/i, "").replace(/_\d{6,}$/, "").replace(/_/g, " ").slice(0, 40);
function stateOf(m, now){
  const st = m.status || {};
  if (m.lost || now - m.seen > 15000) return "lost";
  if (st.tag === "down" || (st.vitals?.health != null && st.vitals.health <= 0.05)) return "crit";
  const hull = st.ship?.hull, hp = st.vitals?.health;
  if ((hull != null && hull < .35) || (hp != null && hp < .35)) return "crit";
  if (st.tag === "help" || (hull != null && hull < .7) || (hp != null && hp < .7) || (st.ship?.shield != null && st.ship.shield < .25)) return "warn";
  return "ok";
}
const RANK = {crit: 0, warn: 1, lost: 2, ok: 3, you: 4};
function view(){
  ships();
  if (!App.desktop) return demoOn() ? viewFleet(demoSnap()) : UIx.head("Fleet", "Fleet") + UIx.empty("⬡", "Needs the desktop app", "Fleets connect Ether Link apps to each other.");
  const s = F.snap;
  if (!s) return demoOn() ? viewFleet(demoSnap()) : UIx.head("Fleet", "Fleet") + UIx.loading("Starting the fleet link…");
  if (!s.mode) return demoOn() && !UI.setup ? viewFleet(demoSnap()) : viewSetup();
  return viewFleet();
}
/* ---------- demo fleet (the deck's DEMO): sample wingmates on the holo table until you host or join. Never sent. ---------- */
const demoOn = () => App.sec("telemetry").demo !== false;
const DEMO_CREW = [["Vega-7", "AEGS_Gladius", "Gladius", "ready"], ["Halden", "ANVL_Hornet_F7C", "Hornet F7C", "ready"], ["Corvo", "DRAK_Cutlass_Black", "Cutlass Black", "busy"],
  ["Ivory", "MISC_Freelancer", "Freelancer", "ready"], ["Juniper", "AEGS_Avenger_Titan", "Avenger Titan", "help"], ["Moth_Rider", "RSI_Constellation_Andromeda_GS", "Constellation Andromeda", "ready"]];
function demoSnap(){
  const now = Date.now(), t = now / 1000;
  const members = DEMO_CREW.map(([name, id, sname, tag], i) => {
    const hit = (Math.sin(t / 7 + i * 1.7) + 1) / 2, hull = i === 4 ? .38 : 1 - hit * .25 * (i % 3 === 0 ? 1 : .3);
    const faces = [0, 1, 2, 3].map(k => Math.max(0, Math.min(1, .55 + .45 * Math.sin(t / 3 + i + k * 1.3))));
    return {id: "demo" + i, name, seen: now, host: i === 0, status: {v: 1, tag, src: "demo", ship: {id, name: sname, hull, shield: faces.reduce((a, b) => a + b, 0) / 4, faces, role: "ACTOR_CREW_ROLE_PILOT"},
      loc: {system: "Stanton", body: i < 3 ? "Hurston" : "Crusader", hier: [i < 3 ? "Hurston orbit" : "Crusader orbit"]}, note: i === 4 ? "Hull damage, heading to repair" : ""}};
  });
  return {mode: "demo", name: "Demo wing", fleet: {name: "Demo wing", you: "", now, members, events: [{at: now - 90000, kind: "join", text: "Moth_Rider joined"}, {at: now - 40000, kind: "alert", text: "Juniper needs help"}]}};
}
function shareH(){
  return `<div class="panel fl-share"><div class="lbl">What you share</div>
    ${[["loc", "Location", "System, planet or station, quantum target"], ["vitals", "Vitals", "Health, oxygen (telemetry)"], ["ship", "Ship", "Ship, hull, shields, crew role"],
      ["read", "Readouts", "Your Interlink pages for your crew, read-only (within what's ticked above)"]].map(([k, l, d]) =>
      `<label class="fl-chk"><input type="checkbox" data-flshare="${k}" ${cfg.share[k] ? "checked" : ""}><span><b>${l}</b><i>${d}</i></span></label>`).join("")}
    <p class="hint">Your aUEC balance and event log are never sent. Others see only what's ticked.</p></div>`;
}
function meH(){
  const L = ships();
  return `<div class="panel fl-me"><div class="lbl">Your status</div>
    <div class="fl-tags">${TAGS.map(([k, l, c]) => `<button class="fl-tagbtn ${cfg.tag === k ? "on" : ""}" style="--c:${c}" data-fltag="${k}">${l}</button>`).join("")}</div>
    <label class="fl-f"><span class="lbl">Your name</span><input class="inp" value="${esc(cfg.name || "")}" placeholder="${esc(F.gl?.state?.handle || "Your handle")}" data-flname data-fkey="flname"></label>
    <label class="fl-f"><span class="lbl">Ship <i class="muted">(when telemetry doesn't say)</i></span><select class="inp" data-flship><option value="">On foot / none</option>${L.map(x => `<option value="${esc(x.id)}" ${cfg.ship === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
    <label class="fl-f"><span class="lbl">Note</span><input class="inp" maxlength="80" value="${esc(cfg.note || "")}" placeholder="e.g. Heading to Daymar, have medpens" data-flnote data-fkey="flnote"></label>
    <div class="fl-src muted">Live data: ${F.te?.status === "live" ? "telemetry + Game.log" : F.gl?.path || F.gl?.state?.system ? "Game.log (telemetry not running)" : "none yet: start the game"}</div></div>`;
}
function viewSetup(){
  let h = UIx.head("Fleet", "Fleet link", "") + (demoOn() && !F.snap?.mode ? `<p><button class="btn ghost sm" data-fl="demo">◂ Back to the demo fleet</button></p>` : "");
  const err = F.err || (s => s?.state === "removed" || s?.state === "failed" ? s.error : "")(F.snap);
  h += err ? `<div class="note-box bad">${esc(err)}</div>` : "";
  h += `<div class="fl-setup">
    <div class="panel fl-card"><div class="fl-ch">Host a fleet</div>
      <p class="muted">Your app opens a fleet server and gives you a 6-digit code. Friends join with your address and the code.</p>
      <label class="fl-f"><span class="lbl">Fleet name</span><input class="inp" value="${esc(cfg.fleetName || "")}" placeholder="${esc(myName())}'s fleet" data-flfleet data-fkey="flfleet"></label>
      <label class="fl-f"><span class="lbl">Port (TCP)</span><input class="inp num" value="${cfg.port}" inputmode="numeric" data-flport data-fkey="flport"></label>
      <label class="fl-chk"><input type="checkbox" data-flauto ${cfg.autoPort !== false ? "checked" : ""}><span><b>Open the port on my router automatically</b><i>Asks your router (UPnP / NAT-PMP / PCP) while you host, and closes it again when you stop.</i></span></label>
      <button class="btn" data-fl="host" ${F.busy ? "disabled" : ""}>Host a fleet</button>
      <p class="hint">If your router won't open it, forward this port to your PC by hand, or all of you join the same VPN (Tailscale, ZeroTier, Radmin). Windows may ask to let Ether Link through the firewall: allow it.</p></div>
    <div class="panel fl-card"><div class="fl-ch">Join a fleet</div>
      <p class="muted">Ask the host for their address and code.</p>
      <label class="fl-f"><span class="lbl">Host address</span><input class="inp" value="${esc(cfg.addr || "")}" placeholder="203.0.113.7 or fleet.example.com:47650" data-fladdr data-fkey="fladdr"></label>
      <label class="fl-f"><span class="lbl">Join code</span><input class="inp fl-codein" value="" placeholder="000 000" maxlength="7" inputmode="numeric" data-flcode data-fkey="flcode" autocomplete="off"></label>
      <button class="btn" data-fl="join" ${F.busy ? "disabled" : ""}>${F.busy ? "Connecting…" : "Join"}</button></div>
    <div class="fl-col">${meH()}${shareH()}</div></div>`;
  return h;
}
function viewFleet(snap){
  const s = snap || F.snap, fl = s.fleet || {members: [], events: []}, now = fl.now || Date.now(), demo = s.mode === "demo";
  const list = listOf(s);
  const live = list.filter(x => x.state !== "lost"), hulls = live.map(x => x.st.ship?.hull).filter(v => v != null), shields = live.map(x => x.st.ship?.shield).filter(v => v != null);
  const avg = a => a.length ? a.reduce((p, c) => p + c, 0) / a.length : null;
  let h = `<div class="fl-top panel">
      <div><div class="fl-fname">${esc(fl.name || s.name || "Fleet")}</div><div class="fl-fsub">${demo ? "Demo fleet" : s.mode === "host" ? "You're hosting" : "Connected to " + esc(s.addr || "")} · ${list.length} member${list.length === 1 ? "" : "s"}${s.mode === "member" && s.state !== "live" ? ` · <span class="fl-warn">${esc(s.state)}${s.error ? ": " + esc(s.error) : ""}</span>` : ""}${s.mode === "member" && s.link === "poll" && s.state === "live" ? ` · <span class="muted" title="The host's Ether Link is older: updates come once a second instead of instantly">host on an older version</span>` : ""}</div></div>
      ${demo ? `<div class="fl-demo"><b>DEMO</b><span>Sample wingmates, not real players. Nothing is shared until you host or join a fleet.</span><button class="btn sm" data-fl="setup">Host or join a fleet</button></div>` : ""}
      ${s.mode === "host" ? `<div class="fl-code"><span class="lbl">Join code</span><b>${esc((s.code || "").replace(/(\d{3})(\d{3})/, "$1 $2"))}</b><button class="btn ghost xs" data-fl="copy">Copy invite</button><button class="btn ghost xs" data-fl="newcode" title="Members already in stay in">New code</button></div>
        ${addrH(s)}` : ""}
      <div class="sp"></div>${demo ? "" : `<button class="btn ghost sm" data-fl="leave">${UI.confirmLeave ? (s.mode === "host" ? "Close the fleet?" : "Leave?") : s.mode === "host" ? "Close fleet" : "Leave"}</button>`}</div>`;
  const open = cfg.drawers || (cfg.drawers = {roster: true, me: false});
  h += `<div class="fl-stagewrap">
    <div class="panel fl-3d"><div class="fl-stage" id="flStage"><div class="fl-holo"></div><span class="of-3dbusy ${F.viewer ? "" : "on"}"><span class="spin"></span></span></div></div>
    <div class="fl-strip">
      <button class="fl-pull ${open.roster ? "on" : ""}" data-fldrawer="roster"><i>▾</i>Ships & crew <b>${list.length}</b>${list.some(x => x.state === "crit") ? `<span class="fl-pdot"></span>` : ""}</button>
      <div class="fl-ready"><div><span class="lbl">Fleet hull</span><b>${pct(avg(hulls))}</b></div><div><span class="lbl">Shields</span><b>${pct(avg(shields))}</b></div><div><span class="lbl">Live</span><b>${live.length}/${list.length}</b></div>${list.some(x => x.state === "crit") ? `<div class="fl-alert">${list.filter(x => x.state === "crit").length} in trouble</div>` : ""}</div>
      <button class="fl-pull right ${open.me ? "on" : ""}" data-fldrawer="me">Your status · log<i>▾</i></button>
    </div>
    <div class="fl-drawer left ${open.roster ? "open" : ""}" data-fldr="roster"><div class="fl-roster">${list.map(({m, st, state}) => rosterRow(m, st, state, now, fl.you, s.mode === "host")).join("") || `<p class="muted">Nobody yet.</p>`}</div><span class="fl-more"><i>▾</i>More below</span></div>
    <div class="fl-drawer right ${open.me ? "open" : ""}" data-fldr="me"><div class="fl-side">${meH()}
      <div class="panel fl-events"><div class="lbl">Fleet log</div>${(fl.events || []).slice(-14).reverse().map(e => `<div class="fl-ev k-${esc(e.kind)}"><span>${new Date(e.at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</span>${esc(e.text)}</div>`).join("") || `<p class="muted">Nothing yet.</p>`}</div>
      ${shareH()}</div><span class="fl-more"><i>▾</i>More below</span></div>
    <div class="fl-tools"><span class="fl-hint">Drag ships to arrange them</span>${Object.keys(cfg.pins || {}).length ? `<button class="btn ghost xs" data-fl="resetpins">Reset layout</button>` : ""}<button class="btn ghost xs" data-fl="home" title="Frame the whole table">⌂</button></div>
  </div>`;
  setTimeout(() => { mount(list); scrollHints(); }, 0);
  return h;
}
/* drawers that go on below the fold say so: a fade at the bottom and a "More below" chip, gone at the end of the list */
function scrollHints(){
  for (const dr of document.querySelectorAll(".fl-drawer")){
    const sc = dr.querySelector(".fl-roster,.fl-side"), chip = dr.querySelector(".fl-more"); if (!sc || !chip) continue;
    const upd = () => { const more = sc.scrollHeight - sc.scrollTop - sc.clientHeight > 6; sc.classList.toggle("more", more); chip.classList.toggle("on", more); };
    if (!sc._hint){ sc._hint = true; sc.addEventListener("scroll", upd, {passive: true}); new ResizeObserver(upd).observe(sc); }
    upd();
  }
}
function listOf(s){
  const fl = s.fleet || {}, now = fl.now || Date.now();
  return (fl.members || []).map(m => ({m, st: m.status || {}, state: m.id === fl.you ? (stateOf(m, now) === "ok" ? "you" : stateOf(m, now)) : stateOf(m, now)}))
    .sort((a, b) => RANK[a.state] - RANK[b.state] || a.m.name.localeCompare(b.m.name));
}
/* where friends can reach the host: home network, internet (with the router port status), IPv6 */
const pubOf = s => s.portmap?.public || s.public || F.pubip;
/* the address friends join with: always the internet one, never the home-network address (friends are on other networks) */
function inviteAddr(s){
  const pm = s.portmap, pub = pubOf(s);
  if (pm?.state === "open" && !pm.cgnat && (pub || pm.extIP)) return `${pub || pm.extIP}:${pm.extPort || s.port}`;
  return pub ? `${pub}:${s.port}` : "";
}
function copyInvite(s){
  const addr = inviteAddr(s);
  if (!addr) return App.toast("Couldn't find your internet address, so nothing was copied. Check your connection and try again.", true);
  const txt = `Join my Ether Link fleet "${s.fleet?.name || s.name}": Fleet › Join › address ${addr} · code ${String(s.code).replace(/(\d{3})(\d{3})/, "$1 $2")}`;
  navigator.clipboard?.writeText(txt).then(() => App.toast(s.portmap?.cgnat ? "Invite copied, but your provider's shared address (CGNAT) may stop friends getting in" : "Invite copied"), () => App.toast(txt));
}
function addrH(s){
  const pm = s.portmap, pub = pubOf(s);
  const reach = r => r === "yes" ? `<span class="fl-ok">✓ answers from the internet</span>` : r === "checking" ? `<span class="muted">checking…</span>`
    : r === "unknown" ? `<span class="muted" title="Your router doesn't let a PC reach itself through its internet address, so only someone outside your network can test it">Ask a friend to join to confirm it works from outside.</span>` : "";
  let net;
  if (!pm) net = `${pub ? `<code>${esc(pub)}:${s.port}</code> <span class="muted">(needs the port forwarded)</span> ` : `<button class="linkish" data-fl="pubip">Show my internet address</button> · `}<button class="linkish" data-fl="portmap">Open the port on my router</button>`;
  else if (pm.state === "working") net = `<span class="muted"><span class="spin sm"></span> Opening the port on your router…</span>`;
  else if (pm.state === "open" && pm.cgnat) net = `<span class="fl-warn">Your router opened the port, but your internet provider shares one address between many customers (CGNAT), so friends can't get in this way. Use a VPN (Tailscale, ZeroTier, Radmin) or let a friend host.</span>`;
  else if (pm.state === "open") net = `<code>${esc(pub || pm.extIP)}:${pm.extPort || s.port}</code> <span class="fl-ok">✓ Open on your router (${esc(pm.method)})</span>${pm.reach === "yes" ? "" : "."} ${reach(pm.reach)}`;
  else net = `<span class="fl-warn">${esc(pm.error || "Couldn't open the port.")}</span> <button class="linkish" data-fl="portmap">Try again</button>
    ${pm.tried ? `<br><span class="muted fl-tried">What the router said: ${esc(pm.tried)}</span>` : ""}
    ${pub ? `<br><code>${esc(pub)}:${s.port}</code> <span class="muted">(if you forwarded the port yourself)</span> ${reach(pm.reach)}` : ""}`;
  const v6 = (s.ipv6 || []).slice(0, 1).map(a => `<code>[${esc(a)}]:${s.port}</code>`).join(" ");
  return `<div class="fl-addr"><span class="lbl">Your address</span>
    <span>${(s.addrs || []).map(a => `<code>${esc(a)}:${s.port}</code>`).join(" ")} <span class="muted">(home network)</span></span>
    <span>${net}</span>
    ${v6 ? `<span>${v6} <span class="muted" title="Works when your friend has IPv6 too and your router lets the port in">(IPv6: only if your friend has IPv6 too and your router lets it in)</span></span>` : ""}</div>`;
}
function rosterRow(m, st, state, now, you, host){
  const t = TAG[st.tag] || TAG.ready, sh = st.ship, vit = st.vitals;
  const bar = (v, cls) => v == null ? "" : `<div class="fl-bar ${cls}"><i style="width:${Math.round(v * 100)}%"></i></div>`;
  return `<div class="panel fl-m st-${state} ${UI.focus === m.id ? "on" : ""}" data-flfocus="${esc(m.id)}">
    <div class="fl-mh"><b>${esc(m.name)}</b>${m.host ? `<span class="fl-badge">HOST</span>` : ""}${m.id === you ? `<span class="fl-badge you">YOU</span>` : ""}<span class="fl-st" style="--c:${t[2]}">${t[1]}</span></div>
    <div class="fl-ml">${sh?.name || sh?.id ? `<span class="fl-ship">${esc(Names.ship(sh.name || sh.cls) || shipName(sh.id))}</span>${sh.role ? ` · ${esc(String(sh.role).replace(/^ACTOR_CREW_ROLE_/, "").toLowerCase())}` : ""}` : st.onFoot ? "On foot" : `<span class="muted">No ship shared</span>`}</div>
    <div class="fl-ml muted">${esc(locText(state === "lost" && !st.loc ? null : st))}</div>
    ${st.note ? `<div class="fl-note">“${esc(st.note)}”</div>` : ""}
    <div class="fl-bars">${sh?.hull != null ? `<span>Hull</span>${bar(sh.hull, "hull")}<em>${pct(sh.hull)}</em>` : ""}${sh?.shield != null ? `<span>Shield</span>${bar(sh.shield, "shd")}<em>${pct(sh.shield)}</em>` : ""}${vit?.health != null ? `<span>Health</span>${bar(vit.health, "hp")}<em>${pct(vit.health)}</em>` : ""}</div>
    <div class="fl-mf"><span class="muted">${state === "lost" ? "No contact · " : ""}${ago(now - m.seen)}</span><div class="sp"></div>
      ${st.loc?.system && App.byId.starmap ? `<button class="btn ghost xs" data-flmap="${esc(m.id)}">Star Map</button>` : ""}${host && !m.host ? `<button class="btn ghost xs" data-flkick="${esc(m.id)}">Remove</button>` : ""}</div></div>`;
}

/* ---------- 3D ---------- */
async function mount(list){
  const slot = document.getElementById("flStage"); if (!slot) return;
  if (!F.host){ F.host = document.createElement("div"); F.host.className = "m3d-host"; }
  if (F.host.parentNode !== slot) slot.prepend(F.host);
  if (!F.viewer){
    if (F.vloading) return; F.vloading = true;
    try { const mod = await import("/js/m3d/viewer.js"); F.viewer = await mod.createFleetViewer(F.host, {
      onPick: key => { const m = Object.entries(F.slotOf || {}).find(([, k]) => k === key); UI.focus = m ? m[0] : key; F.viewer?.focus(key); App.render(); },
      onMove: (key, pin) => { const pk = F.pinOf?.[key]; if (!pk) return; cfg.pins ||= {}; cfg.pins[pk] = pin; App.saveSettings(); }}); }
    catch(e){ slot.insertAdjacentHTML("afterbegin", `<div class="note-box bad">${esc(e.message || e)}</div>`); }
    F.vloading = false; document.querySelector("#flStage .of-3dbusy")?.classList.remove("on");
  }
  if (!F.viewer) return;
  if (list) F.lastList = list; list = F.lastList || [];
  /* crew in the same ship share one hologram */
  const groups = new Map();
  for (const x of list){ const sh = x.st.ship, key = sh && (sh.id || sh.name) && !x.st.onFoot ? "s:" + (sh.cls || sh.id) + "|" + (sh.name || "") + (sh.cls ? "" : "|" + x.m.id) : "p:" + x.m.id;
    if (!groups.has(key)) groups.set(key, []); groups.get(key).push(x); }
  F.slotOf = {}; F.pinOf = {}; cfg.pins ||= {};
  const slots = [...groups.entries()].map(([key, xs]) => { xs.forEach(x => F.slotOf[x.m.id] = key);
    const lead = xs[0], sh = lead.st.ship, worst = xs.map(x => x.state).sort((a, b) => RANK[a] - RANK[b])[0];
    /* a spot you dragged a ship to is kept by crew names + ship, so it survives sessions (member ids don't) */
    const pk = (key.startsWith("s:") ? "s:" + (sh.cls || sh.id || sh.name) + "|" : "p:") + xs.map(x => x.m.name).sort().join(",");
    F.pinOf[key] = pk;
    return {key, pin: cfg.pins[pk] || null, ship: key.startsWith("s:") ? (sh.id || "") : "", state: worst, hull: sh?.hull ?? null, shield: sh?.shield ?? null, faces: sh?.faces || [],
      label: esc(xs.map(x => x.m.name).join(", ")), sub: esc(key.startsWith("s:") ? (Names.ship(sh.name || sh.cls) || shipName(sh.id)) : locText(lead.st).split(" · ")[0] || "On foot")}; });
  F.viewer.setSlots(slots);
}
const slotKeyOf = id => F.slotOf?.[id] || id;
function drop(){ if (F.viewer){ F.viewer.dispose(); F.viewer = null; } }

/* ---------- star map hook ---------- */
function positions(){
  const s = F.snap; if (!s?.mode) return [];
  const fl = s.fleet || {}, now = fl.now || Date.now();
  return (fl.members || []).filter(m => m.id !== fl.you && m.status?.loc?.system).map(m => ({id: m.id, name: m.name, state: stateOf(m, now), loc: m.status.loc, ship: m.status.ship?.id || ""}));
}

/* ---------- actions ---------- */
async function act(body){
  F.busy = true; F.err = ""; App.render();
  try { const r = await api(body); if (r.error) F.err = r.error; F.snap = r.state || (r.mode !== undefined ? r : F.snap); }
  catch(e){ F.err = e.message || String(e); }
  F.busy = false; UI.confirmLeave = false; App.render(); loop();
}
function onClick(e){
  const t = e.target, q = s => t.closest(s); let el;
  if ((el = q("[data-fl]"))){ const a = el.dataset.fl;
    if (a === "host"){ cfg.port = Math.max(1024, Math.min(65535, +cfg.port || 47650)); App.saveSettings(); return act({action: "host", port: cfg.port, fleet: cfg.fleetName || "", name: myName(), autoport: cfg.autoPort !== false}); }
    if (a === "portmap") return act({action: "portmap"});
    if (a === "join"){ const code = document.querySelector("[data-flcode]")?.value || ""; App.saveSettings(); return act({action: "join", addr: cfg.addr || "", code, name: myName()}); }
    if (a === "leave"){ if (!UI.confirmLeave){ UI.confirmLeave = true; setTimeout(() => { UI.confirmLeave = false; if (here()) App.render(); }, 3000); return App.render(); } drop(); return act({action: "leave"}); }
    if (a === "newcode") return act({action: "newcode"});
    if (a === "pubip"){ api({action: "publicip"}).then(r => { if (r.ip) F.pubip = r.ip; else App.toast(r.error || "Couldn't look it up", true); App.render(); }); return; }
    if (a === "copy"){ const s = F.snap;
      if (inviteAddr(s)) return copyInvite(s);
      api({action: "publicip"}).then(r => { if (r.ip) F.pubip = r.ip; copyInvite(F.snap); App.render(); }); return; }
    if (a === "home") return F.viewer?.home();
    if (a === "setup"){ UI.setup = true; return App.render(); }
    if (a === "demo"){ UI.setup = false; return App.render(); }
    if (a === "resetpins"){ cfg.pins = {}; App.saveSettings(); App.render(); setTimeout(() => { F.viewer?.relayout?.(); F.viewer?.home(); }, 50); return; } }
  if ((el = q("[data-fldrawer]"))){ const k = el.dataset.fldrawer; cfg.drawers ||= {}; cfg.drawers[k] = !cfg.drawers[k]; App.saveSettings();
    /* animate in place: a full re-render would just snap the drawer open or shut */
    el.classList.toggle("on", cfg.drawers[k]); document.querySelector(`[data-fldr="${k}"]`)?.classList.toggle("open", cfg.drawers[k]); return; }
  if ((el = q("[data-fltag]"))){ cfg.tag = el.dataset.fltag; App.saveSettings(); return App.render(); }
  if ((el = q("[data-flkick]"))){ e.stopPropagation(); return act({action: "kick", id: el.dataset.flkick}); }
  if ((el = q("[data-flmap]"))){ e.stopPropagation(); const m = members().find(x => x.id === el.dataset.flmap); const sys = String(m?.status?.loc?.system || "").toLowerCase();
    App.switchTo("starmap"); const sm = App.byId.starmap; if (sm && ["stanton", "pyro", "nyx"].includes(sys)){ sm.ui.view = sys; App.render(); } return; }
  if ((el = q("[data-flfocus]"))){ if (q("button,input,select")) return; UI.focus = el.dataset.flfocus; F.viewer?.focus(slotKeyOf(UI.focus)); return App.render(); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.flname !== undefined){ cfg.name = t.value; App.saveSettings(); }
  if (t.dataset.flnote !== undefined){ cfg.note = t.value; App.saveSettings(); }
  if (t.dataset.flfleet !== undefined){ cfg.fleetName = t.value; App.saveSettings(); }
  if (t.dataset.flport !== undefined){ cfg.port = t.value.replace(/\D/g, ""); App.saveSettings(); }
  if (t.dataset.fladdr !== undefined){ cfg.addr = t.value.trim(); App.saveSettings(); }
  if (t.dataset.flcode !== undefined){ t.value = t.value.replace(/[^\d ]/g, ""); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.flship !== undefined){ cfg.ship = t.value; App.saveSettings(); App.render(); }
  if (t.dataset.flshare !== undefined){ cfg.share[t.dataset.flshare] = t.checked; App.saveSettings(); App.render(); }
  if (t.dataset.flauto !== undefined){ cfg.autoPort = t.checked; App.saveSettings(); }
}

App.register({
  id: "fleet", name: "Fleet", tagline: "Your wing, live", icon: "⬡", theme: "fleet", rgb: "95,227,255",
  desc: "Link Ether Link apps with friends: everyone's ship, health and location on one holo table, and on the Star Map.",
  hidden: true,   // lives inside Interlink as its Fleet tab (KinaImma, 2026-12-03): not in the menu or taskbar
  ui: UI, init, wide: () => !!F.snap?.mode,
  nav: () => [["Fleet"], ["fleet", "⬡", F.snap?.mode ? (F.snap.fleet?.name || "Fleet") : "Host or join"]],
  /* on the desktop Fleet is the deck's Fleet tab (deck.js); renderBody is its page inside the deck */
  render: () => App.desktop && window.Deck && App.byId.telemetry ? App.byId.telemetry.showDeck("fleet", "fleet") : view(),
  renderBody: () => view(),
  leave: () => { drop(); App.byId.telemetry?.hideDeck("fleet"); },
  onClick, onInput, onChange,
  sideFoot: () => F.snap?.mode ? `LINK · ${F.snap.mode === "host" ? "HOSTING" : String(F.snap.state || "").toUpperCase()}` : "LINK · OFFLINE",
  positions, party, TAG: () => TAG,
});
})();

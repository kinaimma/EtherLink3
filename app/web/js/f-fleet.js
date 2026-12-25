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
  cfg.share = Object.assign({loc: true, vitals: true, ship: true, read: true, kills: true, kit: true}, cfg.share || {});
  cfg.port = +cfg.port || 47650;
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
/* what you wear and hold on foot, from Game.log (KinaImma 12-19 19:34: on-foot members as their own armour hologram, gun
   in hand when it's out): armour classes, the gun in your right hand and its kind (pistol or rifle stance), the helmet */
function gearNames(){
  if (F.gn || (F.gnAsk || 0) > Date.now()) return F.gn; F.gnAsk = Date.now() + 30000;
  App.api("/api/gamedata?name=gearnames").then(r => { if (r?.items) F.gn = r.items; }).catch(() => {});
  return null;
}
const KIT_PORTS = ["wep_stocked_2", "wep_stocked_3", "wep_sidearm", "utility_attach_1", "utility_attach_2", "medPen_attach_1", "medPen_attach_2",
  "oxyPen_attach_1", "oxyPen_attach_2", "grenade_attach_1", "grenade_attach_2", "grenade_attach_3", "grenade_attach_4"];
function myKit(vs){
  const gear = F.gl?.state?.gear; if (!gear || vs) return null;
  const isH = x => x && /helmet/.test(x.class) && !/backpack/.test(x.class);
  const helm = gear.Armor_Helmet ? "on" : isH(gear.weapon_attach_hand_right) || isH(gear.weapon_attach_hand_left) ? "hand" : isH(gear.helmethook_attach) ? "hook" : "off";
  const p = ["Armor_Undersuit", "Armor_Torso", "Armor_Arms", "Armor_Legs", "backpack", "Armor_Helmet"].map(k => gear[k]?.class).filter(Boolean);
  const h = gear.weapon_attach_hand_right?.class || "", kind = h ? (gearNames()?.[h]?.[1] || "") : "", hold = h ? (gearNames()?.[h]?.[2] || "") : "";
  if (!p.length && !h) return null;
  // what's carried on the armour: holstered guns and tools, medpens, oxypens, grenades; the helmet when it's on the belt
  const sl = {}; for (const k of KIT_PORTS) if (gear[k]?.class && !isH(gear[k])) sl[k] = gear[k].class;
  return {p, h: isH(gear.weapon_attach_hand_right) ? "" : h, k: kind, ...(hold ? {hd: hold} : {}), f: /female/.test(gear.Head_ItemPort?.class || "") ? 1 : 0, hm: helm,
    ...(Object.keys(sl).length ? {s: sl} : {}), ...(helm === "hook" ? {hk: gear.helmethook_attach.class} : {})};
}
/* whose ship you're in (KinaImma 12-20, crew in Fleet): telemetry names the ship ("RSI Constellation Mk V Centaurus") but
   has no id, so two players in two Connies would look like one crew. Game.log's ship channel ("You have joined channel
   '<ship> : <owner>'") gives the owner: same ship name and owner = same ship. A second channel of the same owner that you
   are still in is the ship you launched from (the Skylark out of the Connie MkV). */
function shipChannel(vs){
  const L = F.gl?.state?.channels || [], nm = String(vs?.name || "").trim().toLowerCase(); if (!nm || !L.length) return {};
  const mine = L.filter(c => String(c.ship || "").trim().toLowerCase() === nm).pop(); if (!mine?.owner) return {};
  const from = L.filter(c => c !== mine && c.owner === mine.owner && String(c.ship || "").trim().toLowerCase() !== nm).pop();
  return {own: String(mine.owner).slice(0, 40), ...(from ? {from: String(from.ship).slice(0, 80)} : {})};
}
/* Ready / Down / AFK from what Ether Link can see: telemetry health, and the Anti-AFK switch. */
function autoTag(fr){
  const h = fr?.actor?.vitals?.health;
  if (h && h.max && h.current <= 0) return "down";
  if (App.afk?.running) return "afk";
  return "ready";
}
function myStatus(){
  const s = F.gl?.state || F.gl || {}, te = F.te, fr = te && (te.status === "live" || te.status === "stale") ? te.frame : null;
  const vs = fr?.vehicle?.state, act = fr?.actor || {}, vit = act.vitals || {}, ast = act.state || {};
  const g = x => x && x.max ? Math.max(0, Math.min(1, x.current / x.max)) : null;
  /* no timestamp in here: the live link only sends my status when it changes, and the host stamps "seen" itself */
  const out = {v: 1, tag: autoTag(fr), note: "", src: fr ? "telemetry" : F.gl ? "gamelog" : "none"};
  if (cfg.share.ship){
    const tid = vs ? packId(vs.class_name) : "";
    const id = tid;
    if (vs || id){
      out.ship = {id, name: vs ? Names.ship(vs.name || vs.class_name) : (id ? shipName(id) : ""), cls: vs?.class_name || "", role: ast.crew_role || "", seat: ast.seat_name || ""};
      Object.assign(out.ship, shipChannel(vs));
      if (vs){ if (vs.health != null) out.ship.hull = Math.max(0, Math.min(1, +vs.health > 1 ? +vs.health / 100 : +vs.health));
        if (vs.shields){ out.ship.shield = vs.shields.level != null ? Math.max(0, Math.min(1, +vs.shields.level > 1 ? +vs.shields.level / 100 : +vs.shields.level)) : null;
          if (Array.isArray(vs.shields.faces)) out.ship.faces = vs.shields.faces.slice(0, 8).map(x => Math.max(0, Math.min(1, +x > 1 ? +x / 100 : +x))); }
        if (vs.quantum_travel) out.ship.qt = vs.quantum_travel.state || ""; }
      out.onFoot = !!(fr && !vs);
    }
  }
  { const k = myKit(vs); if (k && cfg.share.kit) out.kit = k; }
  if (cfg.share.vitals && fr){ out.vitals = {health: g(vit.health), o2: g(vit.oxygen), temp: vit.body_temperature?.current ?? null};
    if (ast.locomotion) out.vitals.move = ast.locomotion; }
  if (cfg.share.loc){
    const hier = ast.location?.hierarchy || [];
    out.loc = {system: s.system || "", body: s.body || "", type: s.bodyType || "", place: s.location || "", armistice: !!s.armistice, jur: s.jurisdiction || "",
      qt: s.qtTarget && (s.qtSelectedAt || 0) > (s.qtArrivedAt || 0) && Date.now() - s.qtSelectedAt < 600000 ? s.qtTarget : "",
      hier: hier.map(h => h.display_name || h.id).filter(Boolean).slice(-4)};
  }
  if (cfg.share.kills) out.kills = myKills().slice(0, 12);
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
    list: listOf(s).map(({m, st, state}) => ({id: m.id, name: m.name, ver: !!m.ver, host: !!m.host, you: m.id === fl.you, seen: m.seen, joined: m.joined, squad: m.squad || "", state, st, tag: st.tag || "ready"}))};
}
/* your name (KinaImma 12-21): your RSI handle from Game.log, the one Ether Link uses everywhere and you can't change. Ether
   Link remembers the last one for when the game isn't running; it decides, this only shows it. */
const myName = () => {
  const h = String(F.snap?.me || F.gl?.state?.handle || "").trim();
  if (h && h !== cfg.handle){ cfg.handle = h; App.saveSettings(); }
  return h || cfg.handle || "Pilot";
};
/* verified (✓): signed into the game with the handle their FrontierNav account was registered with (fleet_trust.go) */
const vb = m => m?.ver ? UIx.ver() : "";
/* joins waiting for my yes, as FrontierNav-style pop-ups too (fnav.js) when they first show up */
function popPending(s){
  const ps = s?.mode === "host" ? s.pending || [] : [];
  F.popped ||= new Set();
  for (const p of ps) if (!F.popped.has(p.id)){ F.popped.add(p.id);
    window.FnPop?.({k: "inv", tag: "Fleet ▸ Join request", html: `${esc(p.name)}${p.ver ? " " + UIx.ver() : ""} asks to join your fleet`, sm: p.ver ? "Verified" : "Not verified",
      life: 60000, key: "join:" + p.id, acts: [["Approve", () => answer(p.id, true)], ["Deny", () => answer(p.id, false)]]}); }
}
async function answer(id, yes){ try { const r = await api({action: yes ? "approve" : "deny", id}); if (r.error) App.toast(r.error, true); } catch(e){ App.toast(e.message, true); } loop(); }

/* ---------- background loop: keep my status flowing while I'm in a fleet ---------- */
let timer = null;
async function loop(){
  clearTimeout(timer);
  try {
    F.snap = await api();
    if (F.snap.mode !== "host") F.sqSent = false;
    else if (!F.sqSent){ F.sqSent = true;            // hosting again: your squad names come back
      const have = F.snap.fleet?.squadNames || {};
      for (const [q, n] of Object.entries(cfg.squadNames || {})) if (cleanSqName(n) && !have[q]) api({action: "squadname", squad: q, label: cleanSqName(n)}).catch(() => {}); }
    if (F.snap.mode || F.snap.phones > 0){   // in a fleet, or a phone on the phone link (it shows your status too)
      if (!F.glOn){ F.glOn = true; App.api("/api/gamelog", {json: {enabled: true, user: "fleet"}}).catch(() => {}); }
      try { F.gl = await App.api("/api/gamelog"); } catch(e){}
      try { F.te = await App.api("/api/telemetry/state"); } catch(e){}
      ships();
      popPending(F.snap);
      await api({action: "me", status: myStatus(), name: myName()});
    } else if (F.glOn){ F.glOn = false; App.api("/api/gamelog", {json: {enabled: false, user: "fleet"}}).catch(() => {}); }
  } catch(e){ F.snap = F.snap || null; }
  /* redraw only when something on screen changed: a full page rebuild every second made the app (and the game, on a busy
     PC) hitch. "ago" times count in 5 s steps so they still tick. */
  const demoLive = here() && !F.snap?.mode && demoOn() && !UI.setup, ds = demoLive ? demoSnap() : null;
  /* the demo redraws when someone jumps or changes squad (its hull and shield numbers just move the 3D view) */
  const dkey = ds ? JSON.stringify(ds.fleet.members.map(m => [m.id, m.squad, m.status.loc?.body, m.status.loc?.place, m.status.tag])) : "";
  const key = here() ? renderKey() + "|" + (UI.setup ? 1 : 0) + (demoOn() ? 1 : 0) + dkey : "";
  if (here() && key !== F.rk && !document.activeElement?.matches?.("input,select,textarea")){ F.rk = key; App.render(true); }
  else if (demoLive) liveMount(ds);
  else if (here() && key !== F.mk){ F.mk = key; liveMount(F.snap); }
  if (here()) killsUpdate(F.snap?.mode ? F.snap : demoLive ? demoSnap() : null);
  timer = setTimeout(loop, F.snap?.mode || demoLive ? 1000 : F.snap?.phones > 0 ? 2000 : 4000);
}

function renderKey(){
  const s = F.snap; if (!s) return "none";
  const fl = s.fleet || {}, now = fl.now || Date.now();
  return JSON.stringify([s.mode, s.state, s.error, s.code, s.port, s.open, (s.pending || []).map(p => [p.id, p.ver]).join(), (fl.members || []).map(m => m.ver ? 1 : 0).join(""), (s.addrs || []).join(), (s.ipv6 || []).join(), s.portmap, s.link, s.via, (s.fleet?.members || []).filter(m => m.relay).length, F.pubip, F.err, F.busy, F.te?.status, !!F.gl?.state?.system, (F.gl?.state?.kills || []).length,
    (fl.members || []).map(m => [m.id, m.name, m.lost, m.squad, {...(m.status || {}), t: 0}, Math.floor((now - m.seen) / 5000)]), (fl.events || []).length, fl.events?.[fl.events.length - 1]?.at]);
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
const DEMO_CREW = [["Vega-7", "AEGS_Gladius", "Gladius", "ready", "A"], ["Halden", "ANVL_Hornet_F7C", "Hornet F7C", "ready", "A"], ["Corvo", "DRAK_Cutlass_Black", "Cutlass Black", "afk", ""],
  ["Ivory", "MISC_Freelancer", "Freelancer", "ready", "B"], ["Juniper", "AEGS_Avenger_Titan", "Avenger Titan", "ready", "B"], ["Moth_Rider", "RSI_Constellation_Andromeda_GS", "Constellation Andromeda", "ready", "C"],
  ["Tess", "", "", "ready", "C"], ["Sable", "RSI_Constellation_Andromeda_GS", "Constellation Andromeda", "ready", "C"], ["Wren", "KRIG_P52_Merlin", "P-52 Merlin", "ready", "C"]];
/* the demo's crew (KinaImma 12-19): Sable mans a turret in Moth_Rider's Andromeda, Wren flies its Merlin */
const DEMO_SEAT = {Moth_Rider: ["ACTOR_CREW_ROLE_PILOT", "Pilot seat", "moth_rider"], Sable: ["ACTOR_CREW_ROLE_GUNNER", "Remote turret 1", "moth_rider"],
  Wren: ["ACTOR_CREW_ROLE_PILOT", "Pilot seat", "moth_rider", "RSI Constellation Andromeda"]};
function demoSnap(){
  const now = Date.now(), t = now / 1000, cyc = t % 70;
  const members = DEMO_CREW.map(([name, id, sname, tag, squad], i) => {
    /* the demo takes hits now and then (every 11–20 s each): the hull steps down, the shields drop and recharge */
    const per = 11 + i * 1.4, tt = t + i * 7, n = Math.floor(tt / per) % 7, since = tt % per;
    const hull = i === 4 ? .38 : 1 - .035 * n, sh = .5 + .5 * Math.min(1, since / 5);
    const faces = [0, 1, 2, 3].map(k => Math.max(0, Math.min(1, sh - (k === (i % 4) ? .25 * Math.max(0, 1 - since / 5) : 0))));
    const away = (name === "Ivory" || name === "Moth_Rider" || name === "Sable") && cyc > 34 && cyc < 52;          // jump to Daymar and back
    const body = name === "Corvo" ? "" : away ? "Daymar" : "Yela", place = name === "Corvo" ? "Orison" : "";
    const kills = demoKills(i, now);
    const st = {v: 1, tag, kills, src: "demo", loc: {system: "Stanton", body, place, hier: [body || place, "Crusader"]}, note: ""};
    if (id){ const [role, seat, own, from] = DEMO_SEAT[name] || ["ACTOR_CREW_ROLE_PILOT"];
      st.ship = {id, name: sname, hull, shield: faces.reduce((a, b) => a + b, 0) / 4, faces, role, ...(seat ? {seat} : {}), ...(own ? {own} : {}), ...(from ? {from} : {})};
      if (name === "Sable"){ const mr = DEMO_CREW.findIndex(c => c[0] === "Moth_Rider"), pm = 11 + mr * 1.4, tm = t + mr * 7;     // one ship: one hull
        st.ship.hull = 1 - .035 * (Math.floor(tm / pm) % 7); }
      if (DEMO_SEAT[name]) st.vitals = {health: name === "Sable" ? .64 : .96, o2: 1}; }
    else { st.onFoot = true; st.vitals = {health: .82, o2: .97};
      const A = "_iae2022_01", out = cyc % 30 > 12;
      st.kit = {p: ["cds_undersuit_01_01_01", "cds_armor_heavy_core_01" + A, "cds_armor_heavy_arms_01" + A, "cds_armor_heavy_legs_01" + A, "cds_combat_heavy_backpack_01" + A, "cds_armor_heavy_helmet_01" + A],
        h: out ? "behr_rifle_ballistic_01" : "", k: out ? "medium" : "", f: 0, hm: "on",
        s: {...(out ? {} : {wep_stocked_2: "behr_rifle_ballistic_01"}), wep_sidearm: "klwe_pistol_energy_01", medPen_attach_1: "crlf_consumable_healing_01", grenade_attach_1: "ksar_gren_frag_01"}}; }
    return {id: "demo" + i, name, seen: now, host: i === 0, joined: i, squad: F.demoSq?.["demo" + i] ?? squad, status: st};
  });
  members.splice(1, 0, {id: "demo-me", name: myName() || "You", seen: now, host: false, joined: .5, squad: F.demoSq?.["demo-me"] ?? "A",
    status: {v: 1, tag: "ready", kills: [], src: "demo", loc: {system: "Stanton", body: "Yela", place: "", hier: ["Yela", "Crusader"]}, note: "",
      ship: {id: "DRAK_Cutlass_Black", name: "Cutlass Black", hull: .93 - .05 * ((Math.sin(t / 9) + 1) / 2), shield: .9, faces: [.95, .9, .85, .9], role: "ACTOR_CREW_ROLE_PILOT"}}});
  return {mode: "demo", name: "Demo wing", fleet: {name: "Demo wing", you: "demo-me", now, members, events: [{at: now - 90000, kind: "join", text: "Moth_Rider joined"}, {at: now - 40000, kind: "squad", text: "Juniper joined Squad B"}]}};
}
/* ---------- kill feed (KinaImma 2026-12-19): ships each pilot destroyed this game session, from their own Game.log
   ("<Vehicle Destroyed> … reason [Combat] … killer '<them>'"). Yours always shows; the fleet sees them with the Kills box.
   The newest slide in over the holo table for 10 seconds; the kill log under the squads keeps the session's list. ---------- */
const myKills = () => (F.gl?.state?.kills || []).slice().reverse().map(k => ({at: k.at, cls: k.class, how: k.reason, npc: !!k.npc, lv: k.level}));
const NPC_SHIPS = ["ANVL_Hornet_F7C_PU_AI_CRIM", "ANVL_Arrow_PU_AI_CRIM", "AEGS_Gladius_PU_AI_CRIM", "DRAK_Cutlass_Black_PU_AI_CRIM", "MISC_Freelancer_MIS_PU_AI_CRIM", "AEGS_Sabre_Firebird_PU_AI_CRIM", "DRAK_Buccaneer_PU_AI_CRIM", "ORIG_300i_PU_AI_CRIM"];
function demoKills(i, now){     // sample only: each demo pilot scores now and then, so the feed moves
  const per = [41, 67, 0, 53, 89, 0][i]; if (!per) return [];
  const out = [], ph = i * 13;
  for (let n = Math.floor((now / 1000 - ph) / per); out.length < 4 && n > 0; n--) out.push({at: (n * per + ph) * 1000, cls: NPC_SHIPS[(n * 3 + i) % NPC_SHIPS.length], how: "Combat", npc: true, lv: 2});
  return out;
}
const KILL_SHOW = 10000;
function killFeed(s){
  const fl = s.fleet || {}, out = [];
  for (const m of fl.members || []){
    const you = m.id === fl.you && s.mode !== "demo";
    for (const k of (you ? myKills() : m.status?.kills || []).slice(0, 30)) if (k && k.at && k.cls) out.push({...k, who: m.name, you});
  }
  return out.sort((a, b) => b.at - a.at);
}
const RETICLE = `<svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 0v4M8 12v4M0 8h4M12 8h4" stroke="currentColor" stroke-width="1.4"/></svg>`;
const killShip = k => (Names.ship(k.cls) || "a ship").replace(/ PU AI.*$/i, "");
function killRow(k, now, fresh){
  return `<div class="fl-k ${k.you ? "me" : ""} ${fresh && now - k.at < 4000 ? "new" : ""}"><b>${esc(k.who)}</b><span class="x">${RETICLE}</span><span class="w">${esc(killShip(k))}</span>${k.npc ? `<i>NPC</i>` : ""}${k.lv < 2 ? `<i class="dis">Disabled</i>` : ""}<em>${ago(now - k.at)}</em></div>`;
}
/* the ticker over the table and the drawer list, updated in place (the page isn't rebuilt for them) */
function killsUpdate(s){
  if (!s) return; const now = Date.now();
  /* the log follows the fleet view (KinaImma 12-19): Party all, Squad your squad, Local who's here, Custom your picks */
  const list = listOf(s), who = new Set(shownOf(s, list, battleGroup(s, list)).map(x => x.m.name)), vk = viewOf() + "|" + [...who].sort().join(",");
  const K = killFeed(s).filter(k => who.has(k.who));
  /* the live feed over the table: each kill shows for 10 s and fades out (KinaImma 2026-12-19); the kill log keeps them */
  const tk = document.querySelector("[data-flkt]");
  if (tk){ const recent = K.filter(k => now - k.at < KILL_SHOW).slice(0, 5), key = recent.map(k => k.who + k.at).join("|");
    if (tk._k !== key){ const old = new Set((tk._k || "").split("|")); tk._k = key;
      tk.innerHTML = recent.map(k => killRow(k, now, !old.has(k.who + k.at)).replace('class="fl-k', `style="--out:${Math.max(0, KILL_SHOW - 700 - (now - k.at))}ms" class="fl-k`)).join(""); } }
  const kn = document.querySelector("[data-flkn]"); if (kn) kn.textContent = ({party: "Party", squad: "Squad", here: "Local", custom: "Custom"})[viewOf()] + " · " + K.length + (K.length === 1 ? " kill" : " kills");
  for (const ls of document.querySelectorAll("[data-flkl]")){ const key = vk + "#" + K.slice(0, 30).map(k => k.who + k.at).join("|") + Math.floor(now / 30000);
    if (ls._k !== key){ ls._k = key;
      ls.innerHTML = K.length ? K.slice(0, 30).map(k => killRow(k, now, false)).join("")
        : `<p class="bg-empty">${viewOf() === "party" ? "No kills yet this session" : "No kills in this fleet view yet"}</p>`; } }
}
function shareH(){
  return `<div class="panel fl-share"><div class="lbl">Data share settings</div>
    ${[["loc", "Location", "System, planet or station, quantum target"], ["vitals", "Vitals", "Health, oxygen"], ["ship", "Ship", "Ship, hull, shields, crew role"],
      ["read", "Readouts", "Your Interlink tabs, view-only for your crew"], ["kills", "Kills", "Ships you destroy, for the fleet's kill feed"], ["kit", "Loadout", "Your armour and the gun in your hands, for your hologram"]].map(([k, l, d]) =>
      `<label class="fl-chk"><input type="checkbox" data-flshare="${k}" ${cfg.share[k] ? "checked" : ""}><span><b>${l}</b><i>${d}</i></span></label>`).join("")}</div>`;
}
const OPEN_HELP = "Off: players with the code wait for your approval. FrontierNav invites skip the wait.";
// (12-24) FrontierNav friends see "Hosting fleet" (name and size) unless this is ticked
const hideChk = () => window.FN?.state?.configured ? `<label class="fl-chk"><input type="checkbox" data-flhide ${(F.snap?.mode === "host" ? !!F.snap.hide : !!cfg.hideHost) ? "checked" : ""}><span><b>Hide “Hosting fleet” from friends ${UIx.help("Friends on FrontierNav won't see that you're hosting, or be able to ask to join. You can still invite them.")}</b></span></label>` : "";
const openChk = () => `<label class="fl-chk"><input type="checkbox" data-flopen ${(F.snap?.mode === "host" ? F.snap.open !== false : cfg.open !== false) ? "checked" : ""}><span><b>Allow players to join the fleet freely? ${UIx.help(OPEN_HELP)}</b></span></label>`;
function pendingH(s){
  /* (12-21) Fleet requests: only while someone is waiting; shut, it pulses like the pop-ups' green */
  const ps = s.mode === "host" ? s.pending || [] : [];
  if (!ps.length) return "";
  return UIx.fold("fleetReq", `<b>FLEET REQUESTS</b><span class="cnt">${ps.length}</span>`, ps.map(p => `<div class="fl-wrow"><b>${esc(p.name)}</b>${p.ver ? UIx.ver() : `<span class="muted">not verified</span>`}<span class="muted">${p.via === "relay" ? "through FrontierNav" : "with the join code"}</span><div class="sp"></div>
    <button class="btn xs" data-flans="approve:${esc(p.id)}">Approve</button><button class="btn ghost xs" data-flans="deny:${esc(p.id)}">Deny</button></div>`).join(""), {cls: "fl-req", pulse: true});
}
function viewSetup(){
  let h = UIx.head("Fleet", "Fleet link", "") + (demoOn() && !F.snap?.mode ? `<p><button class="btn ghost sm" data-fl="demo">◂ Back to the demo fleet</button></p>` : "");
  const err = F.err || (s => s?.state === "removed" || s?.state === "failed" ? s.error : "")(F.snap);
  h += err ? `<div class="note-box bad">${esc(err)}</div>` : "";
  h += `<div class="fl-setup">
    <div class="panel fl-card"><div class="fl-ch">Host a fleet</div>
      <label class="fl-f"><span class="lbl">Fleet name</span><input class="inp" value="${esc(cfg.fleetName || "")}" placeholder="${esc(myName())}'s fleet" data-flfleet data-fkey="flfleet"></label>
      <label class="fl-f"><span class="lbl">Port ${UIx.help("The port others connect to. Keep 47650 unless you forwarded a different one.")}</span><input class="inp num" value="${cfg.port}" inputmode="numeric" data-flport data-fkey="flport"></label>
      ${openChk()}${hideChk()}
      <label class="fl-chk"><input type="checkbox" data-flauto ${cfg.autoPort !== false ? "checked" : ""}><span><b>Open the port on my router automatically ${UIx.help("Opens the port on your router (UPnP, NAT-PMP or PCP) while you host, and closes it after. If your router can't, forward the port yourself or use a VPN like Tailscale. Allow Ether Link through Windows Firewall if asked.")}</b></span></label>
      <button class="btn" data-fl="host" ${F.busy ? "disabled" : ""}>Host a fleet</button></div>
    <div class="panel fl-card"><div class="fl-ch">Join a fleet</div>
      <label class="fl-f"><span class="lbl">Host address</span><input class="inp" value="${esc(cfg.addr || "")}" placeholder="e.g. 203.0.113.7:47650" data-fladdr data-fkey="fladdr"></label>
      <label class="fl-f"><span class="lbl">Join code</span><input class="inp fl-codein" value="" placeholder="000 000" maxlength="7" inputmode="numeric" data-flcode data-fkey="flcode" autocomplete="off"></label>
      <div class="fl-f"><span class="lbl">Your name ${UIx.help("Your Star Citizen handle.")}</span><div class="fl-meval">${esc(myName())}</div></div>
      <button class="btn" data-fl="join" ${F.busy ? "disabled" : ""}>${F.busy ? "Connecting…" : "Join"}</button></div>
    <div class="fl-col">${shareH()}</div></div>`;
  return h;
}
/* ---------- the Fleet page (KinaImma 12-19 18:42, after Spooner's battle group): squads on the left, the battle group in
   3D in the middle (everyone where you are, over the planet; arrivals warp in, departures warp out), the party on the right.
   Squads A–E: the host puts anyone in one; everyone can pick or leave one for themselves (fleet.go). ---------- */
const SQUADS = ["A", "B", "C", "D", "E"];
const SQC = {A: "#a98bff", B: "#5ee08a", C: "#ff7ab8", D: "#6fa8ff", E: "#ffd257", "": "#7fa3b6"};
const placeOf = st => { const l = st?.loc || {}; return {key: ((l.body || l.place || "") + "|" + (l.system || "")).toLowerCase(), name: l.body || l.place || "", sys: l.system || "", near: (l.hier || [])[1] || ""}; };
/* who's here: members at the same planet / moon / station as you (everyone when your own location isn't known) */
function battleGroup(s, list){
  const fl = s.fleet || {}, me = list.find(x => x.m.id === fl.you);
  const at = s.mode === "demo" ? {key: "yela|stanton", name: "Yela", sys: "Stanton", near: "Crusader"} : placeOf(me?.st);
  const known = at.key !== "|";
  return {at, known, here: list.filter(x => !known || placeOf(x.st).key === at.key || x.m.id === fl.you)};
}
/* crew (KinaImma 12-19/20, the overlay's crew box backported): members in one ship share one box and one hologram.
   Same ship = same ship name and owner (from each member's ship channel). Members whose Ether Link doesn't send the owner
   (older version, no Game.log) join a ship of their kind at the same place when they aren't its pilot; two pilots in
   ships of one kind are always two ships. */
const PILOT = r => /PILOT/.test(String(r || ""));
const shortShip = n => String(n || "").replace(/^(RSI|Roberts Space Industries|Drake|Anvil|Origin|MISC|Aegis|Crusader|Esperia|Kruger|Consolidated Outland|Argo|Greycat|Tumbril|Mirai|Gatac|Banu|Aopoa)\s+/i, "");
function crewGroups(list){
  const G = new Map(), add = (k, x) => { if (!G.has(k)) G.set(k, []); G.get(k).push(x); }, loose = new Map();
  for (const x of list){ const sh = x.st.ship;
    if (!sh || !(sh.id || sh.name || sh.cls) || x.st.onFoot){ add("p:" + x.m.id, x); continue; }
    const kind = String(sh.cls || sh.id || sh.name).toLowerCase();
    if (sh.own) add("s:" + kind + "|" + String(sh.own).toLowerCase(), x);     // s: owned · c: same kind and place · x: one pilot
    else { const k = kind + "|" + placeOf(x.st).key; if (!loose.has(k)) loose.set(k, []); loose.get(k).push(x); } }
  for (const [k, xs] of loose){ const kind = k.split("|")[0], at = k.slice(kind.length + 1);
    const owned = [...G.entries()].filter(([gk, g]) => gk.startsWith("s:" + kind + "|") && placeOf(g[0].st).key === at);
    const pilots = xs.filter(x => PILOT(x.st.ship.role)).length;
    if (owned.length === 1 && !pilots){ owned[0][1].push(...xs); continue; }       // crew with an older app, in the one owned ship here
    if (pilots <= 1) G.set("c:" + k, xs);
    else for (const x of xs) add("x:" + kind + "|" + x.m.id, x); }
  for (const xs of G.values()) xs.sort((a, b) => PILOT(b.st.ship?.role) - PILOT(a.st.ship?.role) || RANK[a.state] - RANK[b.state] || a.m.name.localeCompare(b.m.name));
  return G;
}
/* a seat for people: the game's seat name, or the crew role (Pilot, Gunner, Crew) */
const seatOf = x => { const sh = x.st.ship || {}, seat = String(sh.seat || "").replace(/_/g, " ").trim(), role = String(sh.role || "").replace(/^ACTOR_CREW_ROLE_/, "").replace(/^UNSPECIFIED$/, "");
  return seat ? seat.replace(/^./, c => c.toUpperCase()) : role ? role[0] + role.slice(1).toLowerCase() : ""; };
const canMove = (s, m) => s.mode === "host" || m.id === s.fleet?.you;
/* squad nicknames (Heika 12-19): "Squad A (Marines)". The leader names them; the host cleans them (fleet.go
   cleanSquadName) and this does the same before showing or sending, so a name is never more than 16 plain characters. */
const SQ_MAX = 16;
const cleanSqName = t => { const out = []; let n = 0, sp = false;
  for (const ch of String(t || "").trim()){ if (n >= SQ_MAX) break;
    if (/[\p{L}\p{N}\-_.'!&#+/]/u.test(ch)){ if (sp && n){ if (n + 1 >= SQ_MAX) break; out.push(" "); n++; } sp = false; out.push(ch); n++; }
    else if (/\s/.test(ch)) sp = true; }
  return out.join(""); };
const sqNames = s => s?.mode === "demo" ? (cfg.demoSquadNames || {}) : (s?.fleet?.squadNames || {});
const sqName = (s, q) => q ? cleanSqName(sqNames(s)[q]) : "";
const sqLabel = (s, q) => q ? "Squad " + q + (sqName(s, q) ? " (" + sqName(s, q) + ")" : "") : "No squad";
const canName = s => s?.mode === "host" || s?.mode === "demo";
/* the rename box: Enter or leaving it saves, Esc cancels */
function sqHead(s, q){
  if (UI.sqEdit === q && q && canName(s)) return `<input class="bg-sqin" data-flsqname="${q}" maxlength="${SQ_MAX}" value="${esc(UI.sqDraft ?? sqName(s, q))}" placeholder="Name Squad ${q}" aria-label="Name for Squad ${q}">`;
  return `<b>${esc(sqLabel(s, q))}</b>${q && canName(s) ? `<button class="bg-sqed" data-flsqed="${q}" title="Name this squad" aria-label="Name Squad ${q}">✎</button>` : ""}`;
}
function saveSqName(q, raw){
  const name = cleanSqName(raw), s = F.snap?.mode ? F.snap : null; UI.sqEdit = null; UI.sqDraft = null;
  if (!s || s.mode === "demo"){ cfg.demoSquadNames = {...(cfg.demoSquadNames || {})}; if (name) cfg.demoSquadNames[q] = name; else delete cfg.demoSquadNames[q]; App.saveSettings(); return App.render(true); }
  cfg.squadNames = {...(cfg.squadNames || {})}; if (name) cfg.squadNames[q] = name; else delete cfg.squadNames[q]; App.saveSettings();   // kept for the next time you host
  act({action: "squadname", squad: q, label: name});
}
document.addEventListener("keydown", e => { const t = e.target; if (t?.dataset?.flsqname === undefined) return;
  if (e.key === "Escape"){ e.stopPropagation(); UI.sqEdit = null; UI.sqDraft = null; t.blur(); App.render(true); } else if (e.key === "Enter"){ e.preventDefault(); t.blur(); } }, true);
/* the four fleet views (Heika 12-19): Party (everyone), Squad (your squad), Local (where you are), Custom (members you
   pick). In all but Local, anyone not where you are shows dimmed and pulsing, and their card says so in red. */
const VIEWS = [["party", "Party Fleet"], ["squad", "Squad Fleet"], ["here", "Local Fleet"], ["custom", "Custom Fleet"]];
const viewOf = () => cfg.fleetView === "all" ? "party" : VIEWS.some(v => v[0] === cfg.fleetView) ? cfg.fleetView : "here";
const customSet = () => new Set(cfg.fleetCustom || []);
function shownOf(s, list, bg){
  const v = viewOf(), you = s.fleet?.you, me = list.find(x => x.m.id === you);
  if (v === "party") return list;
  if (v === "here") return bg.here;
  if (v === "squad"){ const sq = me?.m.squad || ""; return sq ? list.filter(x => (x.m.squad || "") === sq) : me ? [me] : []; }
  const pick = customSet(); return list.filter(x => x.m.id === you || pick.has(x.m.name));
}
function viewFleet(snap){
  const s = snap || F.snap, fl = s.fleet || {members: [], events: []}, now = fl.now || Date.now(), demo = s.mode === "demo";
  const list = listOf(s), bg = battleGroup(s, list), hereIds = new Set(bg.here.map(x => x.m.id)), vw = viewOf();
  const shown = shownOf(s, list, bg), ships = shown.filter(x => x.st.ship && !x.st.onFoot).length, places = new Set(shown.map(x => placeOf(x.st).name).filter(Boolean)).size;
  const away = shown.filter(x => !hereIds.has(x.m.id)).length, mySq = list.find(x => x.m.id === fl.you)?.m.squad || "";
  const count = `${ships} ship${ships === 1 ? "" : "s"} · ${places} place${places === 1 ? "" : "s"}${away ? ` · <em class="bg-away">${away} away</em>` : ""}`;
  /* (12-21) a fold: shut, it keeps one line (name, members, join code) to save scrolling */
  const topHead = `<div><div class="fl-fname">${esc(fl.name || s.name || "Fleet")}</div><div class="fl-fsub">${demo ? "Demo fleet" : s.mode === "host" ? "You're hosting" : s.via === "relay" ? `<span title="Couldn't reach the host directly, so the link goes through FrontierNav: still encrypted end to end, updates every 3 s.">Connected through FrontierNav</span>` : "Connected to " + esc(s.addr || "")} · ${list.length} member${list.length === 1 ? "" : "s"}${!demo && s.mode === "host" && (fl.members || []).some(m => m.relay) ? ` · <span class="muted" title="They couldn't reach you directly, so their link goes through FrontierNav: encrypted end to end, updates every 3 s.">${(fl.members || []).filter(m => m.relay).length} through FrontierNav</span>` : ""}${s.mode === "member" && s.state !== "live" ? ` · <span class="fl-warn">${s.state === "waiting" ? "Waiting for the host to let you in" : esc(s.state) + (s.error ? ": " + esc(s.error) : "")}</span>` : ""}${s.mode === "member" && s.link === "poll" && s.state === "live" ? ` · <span class="muted" title="The host's Ether Link is older: updates come once a second instead of instantly">host on an older version</span>` : ""}</div></div>${s.mode === "host" ? `<span class="fold-peek"><span class="lbl">Join code</span><b>${esc((s.code || "").replace(/(\d{3})(\d{3})/, "$1 $2"))}</b></span>` : ""}`;
  const topBody = `${demo ? `<div class="fl-demo"><b>DEMO</b><span>Sample crew, not real players.</span><button class="btn sm" data-fl="setup">Host or join a fleet</button></div>` : ""}
      ${s.mode === "host" ? `<div class="fl-code"><span class="lbl">Join code</span><b>${esc((s.code || "").replace(/(\d{3})(\d{3})/, "$1 $2"))}</b><button class="btn ghost xs" data-fl="copy">Copy invite</button><button class="btn ghost xs" data-fl="newcode" title="Members already in stay in">New code</button></div>
        ${openChk()}${hideChk()}${addrH(s)}` : ""}
      <div class="sp"></div>${App.byId.hud?.state?.()?.available ? `<button class="btn ghost sm" data-flhud title="Put your party's boxes on the in-game HUD and turn it on">Show on HUD</button>` : ""}${demo ? "" : `<button class="btn ghost sm" data-fl="leave">${UI.confirmLeave ? (s.mode === "host" ? "Close the fleet?" : "Leave?") : s.mode === "host" ? "Close fleet" : "Leave"}</button>`}`;
  let h = demo ? `<div class="fl-top panel">${topHead}${topBody}</div>` : UIx.fold("fleetTop", topHead, topBody, {cls: "fl-top2"});
  if (!demo) h += pendingH(s);
  const open = cfg.drawers || (cfg.drawers = {me: false}); open.me = !!open.me;
  h += `<div class="bg-wrap">
    <div class="bg-left">
      <div class="panel bg-col bg-squads"><div class="bg-ct">Squads</div><div class="bg-scroll">${squadsH(s, list, hereIds, bg)}</div></div>
      <div class="panel bg-col bg-klog"><div class="bg-ct">Kill log<span data-flkn></span></div><div class="bg-scroll" data-flkl></div></div></div>
    <div class="panel bg-3d"><div class="fl-stage" id="flStage"><div class="fl-holo"></div><span class="of-3dbusy ${F.viewer ? "" : "on"}"><span class="spin"></span></span></div>
      <div class="bg-head">${vw === "party" ? `<small>Party fleet</small><b>${esc(fl.name || s.name || "Fleet")}</b><span>${count}</span>`
        : vw === "squad" ? `<small>Squad fleet</small><b style="${mySq ? `color:${SQC[mySq]}` : ""}">${esc(sqLabel(s, mySq))}</b><span>${mySq ? count : "Pick a squad in the party list"}</span>`
        : vw === "custom" ? `<small>Custom fleet</small><b>${shown.length > 1 ? shown.length - 1 + " picked" : "Just you"}</b><span>${shown.length > 1 ? count : "Add members from the party list (⋮)"}</span>`
        : `<small>Local fleet</small><b>${esc(bg.known ? bg.at.name : "Fleet")}</b><span>${esc([bg.known ? bg.at.near : "", bg.at.sys].filter(Boolean).join(" · "))}${bg.known && bg.at.sys ? " · " : ""}${ships} ship${ships === 1 ? "" : "s"}</span>`}</div>
      <label class="bg-view"><span class="sr">Fleet view</span><select data-flvsel>${VIEWS.map(([k, n]) => `<option value="${k}" ${vw === k ? "selected" : ""}>${n}</option>`).join("")}</select></label>
      <div class="fl-kt" data-flkt></div>
      <div class="bg-detail${F.dOn ? " on" : ""}" data-fldetail data-keepscroll="fldetail">${F.dOn ? F.dHtml || "" : ""}</div>
      <button class="fl-pull right ${open.me ? "on" : ""}" data-fldrawer="me">Log & sharing<i>▾</i></button>
      <div class="fl-drawer right ${open.me ? "open" : ""}" data-fldr="me"><div class="fl-side">
        <div class="panel fl-kills"><div class="lbl">Kill log</div><div data-flkl></div></div>
        <div class="panel fl-events"><div class="lbl">Fleet log</div>${(fl.events || []).slice(-14).reverse().map(e => `<div class="fl-ev k-${esc(e.kind)}"><span>${new Date(e.at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</span>${esc(e.text)}</div>`).join("") || `<p class="muted">Nothing yet.</p>`}</div>
        ${shareH()}</div><span class="fl-more"><i>▾</i>More below</span></div>
    </div>
    <div class="panel bg-col bg-party"><div class="bg-ct">Party<span>${list.filter(x => x.state !== "lost").length} online · ${list.length}</span></div><div class="bg-scroll">${partyH(s, list, now)}</div></div>
  </div>`;
  setTimeout(() => { mount(shown, s); scrollHints(); killsUpdate(s);
    const i = UI.sqEdit && document.querySelector(`[data-flsqname="${UI.sqEdit}"]`);       // the rename box keeps the keyboard across redraws
    if (i && document.activeElement !== i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 0);
  return h;
}
const bar2 = (v, cls) => `<u class="${cls}"><i style="width:${v == null ? 0 : Math.round(v * 100)}%"></i></u>`;
function squadsH(s, list, hereIds, bg){
  const by = sq => list.filter(x => (x.m.squad || "") === sq);
  const where = xs => { const c = {}; for (const x of xs){ const p = placeOf(x.st); if (p.name) c[p.name] = (c[p.name] || 0) + 1; } return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || ""; };
  let slot = false;     // only the first empty squad shows, as a drop slot; the rest stay out of the way
  return [...SQUADS, ""].map(sq => { const xs = by(sq); if (!xs.length && (!sq || slot)) return ""; if (!xs.length) slot = true;
    return `<div class="bg-sq" style="--sq:${SQC[sq]}" data-flsq="${sq}"><div class="bg-sqh">${sqHead(s, sq)}<span>${esc(where(xs))}</span></div>
      ${[...crewGroups(xs).values()].map(g => g.length > 1 ? crewBoxH(s, g, hereIds) : memberH(s, g[0], hereIds)).join("")
      || `<p class="bg-empty">Drag a member here</p>`}</div>`; }).join("");
}
function memberH(s, x, hereIds){
  const sh = x.st.ship, here = hereIds.has(x.m.id), p = placeOf(x.st);
  return `<div class="bg-sqm ${x.m.id === s.fleet?.you ? "me" : ""} st-${x.state}" data-flfocus="${esc(x.m.id)}" ${canMove(s, x.m) ? `draggable="true" data-fldrag="${esc(x.m.id)}"` : ""}>
    <div><b>${x.m.host ? "★ " : ""}${esc(x.m.name)}${vb(x.m)}</b>${!here && p.name ? `<em>${esc(p.name)}</em>` : ""}${sh?.from && !x.st.onFoot ? `<small class="bg-from">from the ${esc(shortShip(sh.from))}</small>` : ""}</div>
    <div class="bg-b2"><span>Health</span><span>Shield</span>${bar2(sh?.hull ?? x.st.vitals?.health, "h")}${bar2(sh?.shield, "s")}</div></div>`;
}
/* several players in one ship (KinaImma 12-19): the ship once, with its hull and shield, then a row per player with their
   seat and health. Each row still drags to another squad on its own. */
function crewBoxH(s, xs, hereIds){
  const lead = xs[0], sh = lead.st.ship || {}, p = placeOf(lead.st), here = xs.some(x => hereIds.has(x.m.id));
  const worst = xs.map(x => x.state).sort((a, b) => RANK[a] - RANK[b])[0], you = s.fleet?.you;
  const nm = Names.ship(sh.name || sh.cls) || shipName(sh.id) || "Ship";
  return `<div class="bg-crew st-${worst === "you" ? "ok" : worst} ${xs.some(x => x.m.id === you) ? "me" : ""}">
    <div class="bg-crh" data-flfocus="${esc(lead.m.id)}"><div><b title="${esc(nm)}">${esc(nm)}</b><i>${xs.length} aboard</i>${!here && p.name ? `<em>${esc(p.name)}</em>` : ""}</div>
      <div class="bg-b2"><span>Hull</span><span>Shield</span>${bar2(sh.hull, "h")}${bar2(sh.shield, "s")}</div></div>
    ${xs.map(x => `<div class="bg-crm ${x.m.id === you ? "me" : ""} st-${x.state}" data-flfocus="${esc(x.m.id)}" ${canMove(s, x.m) ? `draggable="true" data-fldrag="${esc(x.m.id)}"` : ""}>
      <b>${x.m.host ? "★ " : ""}${esc(x.m.name)}${vb(x.m)}</b><span>${esc(seatOf(x))}</span>${bar2(x.st.vitals?.health, "hp")}</div>`).join("")}</div>`;
}
function partyH(s, list, now){
  const you = s.fleet?.you, mine = list.find(x => x.m.id === you), host = s.mode === "host";
  const size = new Map(); for (const g of crewGroups(list).values()) for (const x of g) size.set(x.m.id, g.length);
  const crew = x => size.get(x.m.id) || 1;
  const row = x => { const sh = x.st.ship, p = placeOf(x.st), open = UI.menu === x.m.id, me = x.m.id === you;
    return `<div class="bg-pm ${me ? "me" : ""} st-${x.state} ${open ? "open" : ""}" style="--sq:${SQC[x.m.squad || ""]}" ${canMove(s, x.m) ? `draggable="true" data-fldrag="${esc(x.m.id)}"` : ""}>
      <div class="bg-pmr" data-flmenu="${esc(x.m.id)}"><i class="dot"></i><div class="bg-pmn"><b>${esc(x.m.name)}${vb(x.m)}</b>${x.m.host ? `<span class="fl-badge">LEADER</span>` : ""}${me ? `<span class="fl-badge you">YOU</span>` : ""}
        <small>${sh?.name || sh?.id ? esc(Names.ship(sh.name || sh.cls) || shipName(sh.id)) + (crew(x) > 1 ? ` · ${crew(x)} aboard` : "") + (sh.from ? ` · from the ${esc(shortShip(sh.from))}` : "") : x.st.onFoot ? "On foot" : "—"}</small></div>
        <div class="bg-pml"><b>${esc(p.name || "—")}</b><small>${esc([p.near, p.sys].filter(Boolean).join(" · "))}</small></div><span class="bg-dots">⋮</span></div>
      ${open ? `<div class="bg-menu">${canMove(s, x.m) ? `<div class="bg-sqbtns">${[...SQUADS, ""].map(q => `<button class="${(x.m.squad || "") === q ? "on" : ""}" style="--sq:${SQC[q]}" data-flsquad="${esc(x.m.id)}:${q}">${q || "None"}</button>`).join("")}</div>` : ""}
        <div class="bg-mb"><button class="btn ghost xs" data-flview="${esc(x.m.id)}">View ship</button>${me ? "" : `<button class="btn ghost xs ${customSet().has(x.m.name) ? "on" : ""}" data-flcustom="${esc(x.m.name)}">${customSet().has(x.m.name) ? "In Custom Fleet ✓" : "Add to Custom Fleet"}</button>`}${x.st.loc?.system && App.byId.starmap ? `<button class="btn ghost xs" data-flmap="${esc(x.m.id)}">Star Map</button>` : ""}
        ${host && !x.m.host ? `<button class="btn ghost xs ${UI.kick === x.m.id ? "bad" : ""}" data-flkick="${esc(x.m.id)}">${UI.kick === x.m.id ? "Tap again to remove" : "Remove from fleet"}</button>` : ""}</div>
        ${x.st.note ? `<div class="fl-note">“${esc(x.st.note)}”</div>` : ""}<div class="muted bg-seen">${x.state === "lost" ? "No contact · " : ""}${ago(now - x.m.seen)}</div></div>` : ""}</div>`; };
  const rest = list.filter(x => x !== mine);
  return (mine ? row(mine) : "") + [...SQUADS, ""].map(q => { const xs = rest.filter(x => (x.m.squad || "") === q); if (!xs.length) return "";
    return `<div class="bg-pg" style="--sq:${SQC[q]}" data-flsq="${q}"><div class="bg-pgh"><b>${esc(sqLabel(s, q))}</b><span>${xs.length}</span></div>${xs.map(row).join("")}</div>`; }).join("");
}
/* drawers that go on below the fold say so: a fade at the bottom and a "More below" chip, gone at the end of the list */
function scrollHints(){
  for (const sc of document.querySelectorAll(".bg-wrap .bg-scroll")){     // squads, kill log, party: fade the bottom while there's more
    const upd = () => sc.classList.toggle("more", sc.scrollHeight - sc.scrollTop - sc.clientHeight > 4);
    if (!sc._hint){ sc._hint = true; sc.addEventListener("scroll", upd, {passive: true}); new ResizeObserver(upd).observe(sc); new MutationObserver(upd).observe(sc, {childList: true}); }
    upd();
  }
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

/* ---------- the detail panel: click a ship (or View ship) and the camera flies in; this shows everything we know about
   that ship and its crew, from what they share (their readouts when they share them, else their status). ---------- */
function detail(fresh){
  const box = document.querySelector("[data-fldetail]"); if (!box) return;
  const key = UI.sel && F.viewer?.selected === UI.sel ? UI.sel : null;
  if (!key){ F.dOn = false; F.dHtml = ""; if (box.classList.contains("on")){ box.classList.remove("on"); box._h = ""; } return; }
  const now = Date.now(); if (!fresh && box._t && now - box._t < 900) return; box._t = now;
  const s = F.lastS || F.snap || {}, crew = (F.lastHere || []).filter(x => F.slotOf?.[x.m.id] === key); if (!crew.length) return;
  crew.sort((a, b) => PILOT(b.st.ship?.role) - PILOT(a.st.ship?.role) || RANK[a.state] - RANK[b.state] || a.m.name.localeCompare(b.m.name));   // the pilot first, as in the squad list
  const local = new Set(battleGroup(s, listOf(s)).here.map(x => x.m.id));
  const html = detailHtml(s, crew, now, {away: viewOf() !== "here" && !crew.some(x => local.has(x.m.id))});
  if (box._h !== html){ const sc = box.scrollTop; box._h = html; box.innerHTML = html; box.scrollTop = sc; }
  box.classList.add("on");
  /* (12-25) the page redraws whenever someone's status changes: it draws this panel already open and filled, so it
     doesn't blink and keeps its scroll (data-keepscroll) */
  F.dOn = true; F.dHtml = html;
}
/* one member's card for other apps (the Star Map, KinaImma 12-19): the same panel, with "View in Interlink" */
function memberCard(id){
  const s = F.snap?.mode ? F.snap : demoOn() ? demoSnap() : null; if (!s) return "";
  const x = listOf(s).find(y => y.m.id === id); if (!x) return "";
  return detailHtml(s, [x], Date.now(), {close: "data-smmclose", read: "data-smread"});
}
function detailHtml(s, crew, now, o = {}){
  const fl = s.fleet || {};
  const demoT = (now - (F.t0 ||= now)) / 1000;
  const frameOf = (x, i) => s.mode === "demo" ? window.Deck?.demoFrame?.(demoT + 40 + 17 * i)?.f : x.m.id === fl.you ? App.byId.telemetry?.liveFrame?.() : x.st.tele;
  const lead = crew[0], f = frameOf(lead, (fl.members || []).findIndex(m => m.id === lead.m.id)), vs = f?.vehicle?.state, fi = vs?.flight?.instruments || {}, sh = lead.st.ship;
  const pc = v => v == null ? "—" : Math.round(v * 100) + "%", p01 = v => v == null ? null : +v > 1 ? +v / 100 : +v;
  const gv = g => g && g.max ? Math.max(0, Math.min(1, g.current / g.max)) : null;
  const en = (v, re) => String(v || "").replace(re, "").replace(/_/g, " ").toLowerCase().replace(/^./, c => c.toUpperCase());
  const barR = (l, v, cls, txt) => `<div class="bgd-bar ${cls || ""}" data-st="${v == null ? "" : v < .25 ? "crit" : v < .5 ? "warn" : ""}"><span>${l}</span><u><i style="width:${v == null ? 0 : Math.round(v * 100)}%"></i></u><b>${txt ?? pc(v)}</b></div>`;
  // values are escaped here: most come from another member's shared status and readouts (stress test 12-20: script in them ran here)
  const kv = (l, v) => v == null || v === "" ? "" : `<div class="bgd-kv"><span>${l}</span><b>${esc(v)}</b></div>`;
  const n0 = v => v != null && v !== "" && isFinite(+v) ? Math.round(+v) : null;
  // the ship
  const hull = sh?.hull ?? (vs?.health != null ? p01(vs.health) : null), shd = sh?.shield ?? (vs?.shields?.level != null ? p01(vs.shields.level) : null);
  const faces = sh?.faces?.length ? sh.faces : (vs?.shields?.faces || []).map(p01);
  const col = v => v == null ? "#4a6a7d" : v < .25 ? "#ff4d5e" : v < .5 ? "#ffb547" : "#5fe3ff";
  /* the shield faces the way the game has them, round the ship seen from above (nose up): four faces are arcs in front,
     right, behind and left; two are front and rear halves; one is the whole ring (faces come as front, back, left, right) */
  const arcP = (a0, a1, r = 40) => { const P = a => [50 + r * Math.sin(a * Math.PI / 180), 50 - r * Math.cos(a * Math.PI / 180)], [x0, y0] = P(a0), [x1, y1] = P(a1);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  const F4 = faces.length >= 4 ? [[faces[0], 0, "Front", 50, 3], [faces[3], 90, "Right", 97, 50], [faces[1], 180, "Rear", 50, 97], [faces[2], 270, "Left", 3, 50]]
    : faces.length >= 2 ? [[faces[0], 0, "Front", 50, 3], [faces[1], 180, "Rear", 50, 97]] : faces.length === 1 ? [[faces[0], 0, "All round", 50, 3]] : [];
  const span = faces.length >= 4 ? 80 : faces.length >= 2 ? 170 : 359.9;
  const dia = F4.length ? `<svg viewBox="-42 -12 184 124" class="bgd-dia">
      <path class="hull" d="M50 26 L55 40 L68 49 L68 54 L55 52 L53 64 L58 68 L58 71 L42 71 L42 68 L47 64 L45 52 L32 54 L32 49 L45 40 Z"/>
      ${F4.map(([v, c]) => `<path class="arc" d="${arcP(c - span / 2, c + span / 2)}" stroke="${col(v)}" opacity="${(.35 + .65 * (v ?? 0)).toFixed(2)}"/>`).join("")}
      ${F4.map(([v, c, l]) => c === 90 || c === 270
        ? `<text x="${c === 90 ? 140 : -40}" y="46" class="${c === 90 ? "r" : "l"}"><tspan class="n">${pc(v)}</tspan><tspan class="k" x="${c === 90 ? 140 : -40}" dy="10">${l}</tspan></text>`
        : `<text x="50" y="${c ? 101 : -1}"><tspan class="k">${l}  </tspan><tspan class="n">${pc(v)}</tspan></text>`).join("")}</svg>` : "";
  const shipNm = sh ? Names.ship(sh.name || sh.cls) || shipName(sh.id) : vs ? Names.ship(vs.name || vs.class_name) : "";
  const pw = vs?.power || {}, PW = [["powerplants", "Power"], ["engines", "Thrusters"], ["weapons", "Weapons"], ["shield_generators", "Shields"], ["coolers", "Coolers"], ["sensors", "Radar"], ["life_support", "Life"], ["gravity_generators", "Gravity"]];
  const wl = f?.weapons?.weapons || [], cms = f?.weapons?.countermeasures || [], cm = t => cms.find(c => String(c.type).includes(t))?.amount;
  const qt = vs?.quantum_travel || {}, mm = String(vs?.master_mode?.mode || "");
  const sp = +fi.speed || 0;
  const shipH = !(sh || vs) || lead.st.onFoot ? "" : `<div class="bgd-sec"><div class="bgd-st">Ship</div>
    ${barR("Hull", hull, "h")}${barR("Shield", shd, "s")}
    <div class="bgd-grid">${kv("Mode", /NAV/.test(mm) ? "NAV" : /SCM/.test(mm) ? "SCM" : vs?.type === "VEHICLE_TYPE_GROUND" ? "Ground" : null)}${kv("Speed", vs ? (sp > 99999 ? (sp / 1e6).toFixed(1) + " Mm/s" : Math.round(sp) + " m/s") : null)}
      ${kv("Quantum", qt.state && !/IDLE|UNSPEC/.test(qt.state) ? en(qt.state, /^QUANTUM_TRAVEL_STATE_/) + (qt.destination?.display_name ? " → " + qt.destination.display_name : "") : vs?.quantum_travel ? (vs.master_mode?.spooled ? "Spooled" : "Idle") : null)}
      ${kv("Hydrogen", fi.hydrogen_fuel != null ? pc(p01(fi.hydrogen_fuel)) : null)}${kv("Quantum fuel", fi.quantum_fuel != null ? pc(p01(fi.quantum_fuel)) : null)}
      ${kv("Guns ready", wl.length ? `${wl.filter(w => w.ready_to_fire).length} / ${wl.length}` : null)}${kv("Decoy · Noise", cms.length ? `${n0(cm("DECOY")) ?? "—"} · ${n0(cm("NOISE")) ?? "—"}` : null)}
      ${kv("Gear", vs?.flight?.state?.gear ? en(vs.flight.state.gear, /^VEHICLE_COMPONENT_DEPLOYMENT_STATE_/) : null)}${kv("Lights", vs ? (vs.lights_enabled ? "On" : "Off") : null)}
      ${kv("Doors", vs?.doors ? en(vs.doors.lock_state, /^DOOR_LOCK_STATE_/) : null)}</div>
    ${vs?.power ? `<div class="bgd-pw">${PW.filter(([k]) => k in pw).map(([k, l]) => `<span class="${pw[k] ? "on" : ""}"><i></i>${l}</span>`).join("")}</div>` : ""}</div>`;
  // the crew
  const gn = c => gearNames()?.[c]?.[0] || String(c || "").replace(/_/g, " ");
  const kit = lead.st.onFoot && lead.st.kit && typeof lead.st.kit === "object" ? lead.st.kit : null, kitP = Array.isArray(kit?.p) ? kit.p : [], kitH = !kit ? "" : `<div class="bgd-sec"><div class="bgd-st">Loadout</div><div class="bgd-grid">
      ${kv("In hands", kit.h ? gn(kit.h) : "Nothing")}${kv("Helmet", ({on: "On", off: "Off", hook: "On the belt", hand: "In hand"})[String(kit.hm)] || "—")}
      ${kitP.filter(c => !/undersuit|helmet|backpack/i.test(c)).slice(0, 1).map(c => kv("Armour", gn(c))).join("")}${kitP.filter(c => /backpack/i.test(c)).map(c => kv("Backpack", gn(c))).join("")}
      ${kv("Holstered", (() => { const w = ["wep_stocked_2", "wep_stocked_3", "wep_sidearm"].map(k => kit.s?.[k]).filter(Boolean); return w.length ? w.map(c => gn(c)).join(", ") : null; })())}
      ${kv("Medpens", kit.s ? ["medPen_attach_1", "medPen_attach_2"].filter(k => kit.s[k]).length : null)}${kv("Oxypens", kit.s ? ["oxyPen_attach_1", "oxyPen_attach_2"].filter(k => kit.s[k]).length : null)}
      ${kv("Grenades", kit.s ? [1, 2, 3, 4].filter(n => kit.s["grenade_attach_" + n]).length : null)}</div></div>`;
  const crewH = crew.map((x, i) => { const fx = i ? frameOf(x, (fl.members || []).findIndex(m => m.id === x.m.id)) : f, av = fx?.actor?.vitals || {}, as = fx?.actor?.state || {}, vit = x.st.vitals || {};
    const t = Object.hasOwn(TAG, x.st.tag || "") ? TAG[x.st.tag] : TAG.ready, me = x.m.id === fl.you;
    const hp = gv(av.health) ?? vit.health ?? null, o2 = gv(av.oxygen) ?? vit.o2 ?? null;
    const role = en(as.crew_role || x.st.ship?.role, /^ACTOR_CREW_ROLE_/).replace(/^Unspecified$/, ""), seat = as.seat_name || x.st.ship?.seat || "";
    return `<div class="bgd-crew ${me ? "me" : ""}"><div class="bgd-ch"><b>${esc(x.m.name)}${vb(x.m)}</b>${x.m.host ? `<span class="fl-badge">LEADER</span>` : ""}${me ? `<span class="fl-badge you">YOU</span>` : ""}<em style="--c:${t[2]}">${t[1]}</em></div>
      <div class="bgd-role">${esc([...new Set([role, seat].filter(Boolean).map(v => v.toLowerCase()))].join(" · ") || (x.st.onFoot ? "On foot" : ""))}</div>
      ${barR("Health", hp, "hp")}${barR("Oxygen", o2, "o2")}${av.thirst ? barR("Hydration", gv(av.thirst), "hy") : ""}${av.hunger ? barR("Nutrition", gv(av.hunger), "nu") : ""}
      <div class="bgd-grid">${kv("Heart rate", av.heart_rate ? Math.round(av.heart_rate) + " bpm" : null)}${kv("Body temp", av.body_temperature?.current != null ? (+av.body_temperature.current).toFixed(1) + " °C" : vit.temp != null ? (+vit.temp).toFixed(1) + " °C" : null)}
        ${kv("CrimeStat", n0(as.crime_stat))}${kv("Kills", killFeed(s).filter(k => k.who === x.m.name).length)}</div>
      ${x.st.note ? `<div class="fl-note">“${esc(x.st.note)}”</div>` : ""}
      ${!me && (x.st.tele || s.mode === "demo") && window.Deck ? `<button class="btn ${o.read ? "sm" : "ghost xs"}" ${o.read || "data-flread"}="${esc(x.m.id)}">${o.read ? "View in Interlink ›" : "Open their readouts"}</button>` : ""}</div>`; }).join("");
  // where
  const l = lead.st.loc || {}, path = (l.hier || []).slice().reverse().join(" › ") || [l.place || l.body, l.system].filter(Boolean).join(" · ");
  const ks = killFeed(s).filter(k => crew.some(x => x.m.name === k.who)).slice(0, 4);
  const html = `<div class="bgd-h"><div><small>${esc(sqLabel(s, lead.m.squad || ""))}${crew.length > 1 ? " · " + crew.length + " crew" : ""}</small>
      <b>${esc(shipNm || (lead.st.onFoot ? "On foot" : "—"))}</b><span>${esc(vs?.manufacturer || "")}</span></div><button class="bgd-x" ${o.close || "data-fldclose"} title="${o.close ? "Close" : "Back to the whole group"}">✕</button></div>
    ${o.away ? `<div class="bgd-away">Not in your local area</div>` : ""}
    ${sh?.from && !lead.st.onFoot ? `<div class="bgd-from">Launched from the ${esc(shortShip(sh.from))}</div>` : ""}
    ${dia}
    ${shipH}${kitH}
    <div class="bgd-sec"><div class="bgd-st">${crew.length > 1 ? "Crew" : lead.st.onFoot ? "Player" : "Pilot"}</div>${crewH}</div>
    <div class="bgd-sec"><div class="bgd-st">Where</div><div class="bgd-path">${esc(path || "Not shared")}</div>${l.armistice ? `<div class="bgd-arm">Armistice zone</div>` : ""}${l.qt ? `<div class="bgd-arm">Quantum target: ${esc(prettyQT(l.qt))}</div>` : ""}</div>
    ${ks.length ? `<div class="bgd-sec"><div class="bgd-st">Recent kills</div>${ks.map(k => killRow(k, now, false)).join("")}</div>` : ""}
    ${!f && s.mode !== "demo" && lead.m.id !== fl.you ? `<p class="muted bgd-foot">Turn on Readouts in their share settings for systems, fuel, weapons and vitals.</p>` : ""}
    <div class="muted bgd-foot">${lead.state === "lost" ? "No contact · " : ""}Updated ${ago(now - lead.m.seen)}</div>`;
  return html;
}
/* ---------- 3D: the battle group ---------- */
function liveMount(s){ if (!s?.fleet) return; const list = listOf(s); mount(shownOf(s, list, battleGroup(s, list)), s); }
async function mount(here, s){
  const slot = document.getElementById("flStage"); if (!slot) return;
  if (!F.host){ F.host = document.createElement("div"); F.host.className = "m3d-host"; }
  if (F.host.parentNode !== slot) slot.prepend(F.host);
  if (!F.viewer){
    if (F.vloading) return; F.vloading = true;
    try { const mod = await import("/js/m3d/viewer.js"); F.viewer = await mod.createBattleViewer(F.host, {introWarp: true, card: false, reduce: matchMedia("(prefers-reduced-motion: reduce)").matches || !!App.sec("telemetry").lowFx,
      onPick: key => { UI.sel = key || null; detail(true); },
      // squads dragged on the holo table, kept for each view (Party, Squad, Local, Custom)
      onLayout: pins => { cfg.fleetPlates = {...(cfg.fleetPlates || {}), [viewOf()]: pins}; if (!Object.keys(pins).length) delete cfg.fleetPlates[viewOf()]; App.saveSettings(); }}); }
    catch(e){ slot.insertAdjacentHTML("afterbegin", `<div class="note-box bad">${esc(e.message || e)}</div>`); }
    F.vloading = false; document.querySelector("#flStage .of-3dbusy")?.classList.remove("on");
  }
  if (!F.viewer) return;
  if (here){ F.lastHere = here; F.lastS = s; } here = F.lastHere || []; s = F.lastS || F.snap || {};
  const fl = s.fleet || {};
  /* crew in the same ship share one hologram (crewGroups) */
  const groups = crewGroups(here);
  F.slotOf = {};
  const local = new Set(battleGroup(s, listOf(s)).here.map(x => x.m.id)), vw = viewOf();
  const K = killFeed(s), kills = n => K.filter(k => k.who === n).length;
  const slots = [...groups.entries()].map(([key, xs]) => { xs.forEach(x => F.slotOf[x.m.id] = key);
    const lead = xs[0], sh = lead.st.ship, worst = xs.map(x => x.state).sort((a, b) => RANK[a] - RANK[b])[0], ship = !key.startsWith("p:");
    const sq = xs.map(x => x.m.squad || "").find(Boolean) || "";
    return {key, squad: sq, away: vw !== "here" && !xs.some(x => local.has(x.m.id)), place: esc(placeOf(lead.st).name), kit: ship ? null : lead.st.kit || null, ship: ship ? (sh.id || packId(sh.cls) || "") : "", state: worst === "you" ? "ok" : worst, you: xs.some(x => x.m.id === fl.you), leader: xs.some(x => x.m.host),
      hull: ship ? sh?.hull ?? null : null, health: lead.st.vitals?.health ?? null, shield: ship ? sh?.shield ?? null : null, faces: ship ? sh?.faces || [] : [],
      label: esc(xs.map(x => x.m.name).join(", ")),
      info: {ship: esc(ship ? (Names.ship(sh.name || sh.cls) || shipName(sh.id)).toUpperCase() : "ON FOOT"),
        rows: [xs.length > 1 ? ["Aboard", xs.length] : ["Role", esc(String(sh?.role || "").replace(/^ACTOR_CREW_ROLE_/, "").toLowerCase() || "—")],
          ...(ship && sh?.from ? [["From", esc(shortShip(sh.from))]] : []), ["Kills", xs.reduce((a, x) => a + kills(x.m.name), 0)]]}}; });
  F.viewer.setGroup({slots, pins: cfg.fleetPlates?.[vw] || {}, mode: vw === "here" ? "here" : "all", squadNames: Object.fromEntries(SQUADS.map(q => [q, sqName(s, q)]).filter(x => x[1]))});
  detail();
}
const slotKeyOf = id => F.slotOf?.[id] || id;
function drop(){ if (F.viewer){ F.viewer.dispose(); F.viewer = null; } }

/* ---------- star map hook ---------- */
function positions(){
  const s = F.snap; if (!s?.mode) return [];
  const fl = s.fleet || {}, now = fl.now || Date.now();
  return (fl.members || []).filter(m => m.id !== fl.you && m.status?.loc?.system).map(m => { const st = m.status, qt = st.tele?.vehicle?.state?.quantum_travel || {};
    return {id: m.id, name: m.name, state: stateOf(m, now), loc: st.loc, ship: st.ship?.id || "", shipName: st.ship?.name || "", onFoot: !!st.onFoot,
      // in quantum: where to, the game's state, and (with Readouts shared) the distance left, for the marker's place on the line
      qt: /TRAVEL|SPOOL|ALIGN|CALIBRAT/.test(String(st.ship?.qt || qt.state || "")) ? {to: st.loc?.qt || qt.destination?.display_name || "", state: String(st.ship?.qt || qt.state || ""),
        left: qt.remaining_distance_m != null ? +qt.remaining_distance_m : null, eta: qt.eta_seconds != null ? +qt.eta_seconds : null} : null}; });
}

/* ---------- actions ---------- */
function setSquad(id, sq){
  if (F.snap?.mode) return act({action: "squad", id: id === F.snap.fleet?.you ? "" : id, squad: sq});
  (F.demoSq ||= {})[id] = sq; App.render();              // the demo wing: kept for this session only
}
/* drag a name onto a squad (yours, or anyone's when you host) */
function onDragStart(e){ const el = e.target.closest?.("[data-fldrag]"); if (!el) return; e.dataTransfer.setData("text/x-fleet", el.dataset.fldrag); e.dataTransfer.effectAllowed = "move"; document.body.classList.add("bg-dragging"); }
function onDragOver(e){ const sq = e.target.closest?.("[data-flsq]"); if (!sq || !e.dataTransfer.types.includes("text/x-fleet")) return; e.preventDefault();
  for (const x of document.querySelectorAll(".bg-drop")) if (x !== sq) x.classList.remove("bg-drop"); sq.classList.add("bg-drop"); }
function onDrop(e){ const sq = e.target.closest?.("[data-flsq]"), id = e.dataTransfer.getData("text/x-fleet"); document.body.classList.remove("bg-dragging");
  for (const x of document.querySelectorAll(".bg-drop")) x.classList.remove("bg-drop"); if (!sq || !id) return; e.preventDefault(); setSquad(id, sq.dataset.flsq); }
document.addEventListener("dragstart", onDragStart); document.addEventListener("dragover", onDragOver); document.addEventListener("drop", onDrop);
document.addEventListener("dragend", () => { document.body.classList.remove("bg-dragging"); for (const x of document.querySelectorAll(".bg-drop")) x.classList.remove("bg-drop"); });
async function act(body){
  F.busy = true; F.err = ""; App.render();
  try { const r = await api(body); if (r.error) F.err = r.error; F.snap = r.state || (r.mode !== undefined ? r : F.snap); }
  catch(e){ F.err = e.message || String(e); }
  F.busy = false; UI.confirmLeave = false; App.render(); loop();
}
function onClick(e){
  const t = e.target, q = s => t.closest(s); let el;
  if ((el = q("[data-fl]"))){ const a = el.dataset.fl;
    if (a === "host"){ cfg.port = Math.max(1024, Math.min(65535, +cfg.port || 47650)); App.saveSettings(); return act({action: "host", port: cfg.port, fleet: cfg.fleetName || "", name: myName(), autoport: cfg.autoPort !== false, open: cfg.open !== false, hide: !!cfg.hideHost}); }
    if (a === "portmap") return act({action: "portmap"});
    if (a === "join"){ const code = document.querySelector("[data-flcode]")?.value || ""; App.saveSettings(); return act({action: "join", addr: cfg.addr || "", code, name: myName()}); }
    if (a === "leave"){ if (!UI.confirmLeave){ UI.confirmLeave = true; UI.leaveAt = Date.now(); setTimeout(() => { UI.confirmLeave = false; if (here()) App.render(); }, 3000); return App.render(); }
      if (App.confirmTooSoon(UI.leaveAt, e)) return;             // a double-click asks, it doesn't answer
      drop(); return act({action: "leave"}); }
    if (a === "newcode") return act({action: "newcode"});
    if (a === "pubip"){ api({action: "publicip"}).then(r => { if (r.ip) F.pubip = r.ip; else App.toast(r.error || "Couldn't look it up", true); App.render(); }); return; }
    if (a === "copy"){ const s = F.snap;
      if (inviteAddr(s)) return copyInvite(s);
      api({action: "publicip"}).then(r => { if (r.ip) F.pubip = r.ip; copyInvite(F.snap); App.render(); }); return; }
    if (a === "home") return F.viewer?.home();
    if (a === "setup"){ UI.setup = true; return App.render(); }
    if (a === "demo"){ UI.setup = false; return App.render(); }
  }
  if (q("[data-flhud]")) return App.byId.hud?.showParty?.();
  if ((el = q("[data-flans]"))){ const [a, id] = el.dataset.flans.split(":"); return answer(id, a === "approve"); }
  if ((el = q("[data-fldrawer]"))){ const k = el.dataset.fldrawer; cfg.drawers ||= {}; cfg.drawers[k] = !cfg.drawers[k]; App.saveSettings();
    /* animate in place: a full re-render would just snap the drawer open or shut */
    el.classList.toggle("on", cfg.drawers[k]); document.querySelector(`[data-fldr="${k}"]`)?.classList.toggle("open", cfg.drawers[k]); return; }
  if ((el = q("[data-flkick]"))){ e.stopPropagation(); const id = el.dataset.flkick;      // two taps, like a confirm
    if (UI.kick !== id){ UI.kick = id; UI.kickAt = Date.now(); setTimeout(() => { if (UI.kick === id){ UI.kick = null; if (here()) App.render(); } }, 3000); return App.render(); }
    if (App.confirmTooSoon(UI.kickAt, e)) return;
    UI.kick = null; UI.menu = null; return act({action: "kick", id}); }
  if ((el = q("[data-flsquad]"))){ e.stopPropagation(); const [id, sq] = el.dataset.flsquad.split(":"); return setSquad(id, sq); }
  if ((el = q("[data-flview]"))){ e.stopPropagation(); const k = slotKeyOf(el.dataset.flview); if (F.viewer && F.slotOf?.[el.dataset.flview]) F.viewer.pick(k); else App.toast("They're not here, so they're not in the battle group."); return; }
  if ((el = q("[data-fldclose]"))){ UI.sel = null; F.viewer?.wholeGroup(); return; }
  if ((el = q("[data-flread]"))){ const id = el.dataset.flread; window.Deck?.pickWho?.(id); return; }
  if ((el = q("[data-flsqed]"))){ e.stopPropagation(); UI.sqEdit = el.dataset.flsqed; UI.sqDraft = null; return App.render(true); }
  if ((el = q("[data-flcustom]"))){ e.stopPropagation(); const n = el.dataset.flcustom, c = customSet(); c.has(n) ? c.delete(n) : c.add(n); cfg.fleetCustom = [...c]; App.saveSettings(); return App.render(); }
  if ((el = q("[data-flmenu]"))){ UI.menu = UI.menu === el.dataset.flmenu ? null : el.dataset.flmenu; UI.kick = null; return App.render(); }
  if ((el = q("[data-flmap]"))){ e.stopPropagation(); const m = members().find(x => x.id === el.dataset.flmap); const sys = String(m?.status?.loc?.system || "").toLowerCase();
    App.switchTo("starmap"); const sm = App.byId.starmap; if (sm && ["stanton", "pyro", "nyx"].includes(sys)){ sm.ui.view = sys; App.render(); } return; }
  if ((el = q("[data-flfocus]"))){ if (q("button,input,select")) return; const id = el.dataset.flfocus; if (F.slotOf?.[id]) F.viewer?.pick(slotKeyOf(id)); return; }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.flfleet !== undefined){ cfg.fleetName = t.value; App.saveSettings(); }
  if (t.dataset.flsqname !== undefined) UI.sqDraft = t.value;           // survives a redraw while typing
  if (t.dataset.flport !== undefined){ cfg.port = t.value.replace(/\D/g, ""); App.saveSettings(); }
  if (t.dataset.fladdr !== undefined){ cfg.addr = t.value.trim(); App.saveSettings(); }
  if (t.dataset.flcode !== undefined){ t.value = t.value.replace(/[^\d ]/g, ""); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.flshare !== undefined){ cfg.share[t.dataset.flshare] = t.checked; App.saveSettings(); App.render(); }
  if (t.dataset.flauto !== undefined){ cfg.autoPort = t.checked; App.saveSettings(); }
  if (t.dataset.flopen !== undefined){ cfg.open = t.checked; App.saveSettings();   // while hosting it takes effect at once (no restart)
    if (F.snap?.mode === "host") act({action: "host", port: Math.max(1024, Math.min(65535, +cfg.port || 47650)), fleet: cfg.fleetName || "", name: myName(), autoport: cfg.autoPort !== false, open: cfg.open, hide: !!cfg.hideHost}); }
  if (t.dataset.flhide !== undefined){ cfg.hideHost = t.checked; App.saveSettings();   // (12-24) while hosting: at once
    if (F.snap?.mode === "host") act({action: "hide", hide: cfg.hideHost}); }
  if (t.dataset.flsqname !== undefined){ if (UI.sqEdit === t.dataset.flsqname) saveSqName(t.dataset.flsqname, t.value); return; }
  if (t.dataset.flvsel !== undefined){ cfg.fleetView = t.value; App.saveSettings(); t.blur(); UI.sel = null; F.viewer?.wholeGroup(); App.render(); }
}

// FrontierNav (fnav.js) reads who's in the fleet and whether we're in one
window.FleetMembers = () => { try { return members().map(m => m.name); } catch(e){ return []; } };
window.FleetMode = () => F.snap?.mode || "";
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
  positions, party, memberCard, TAG: () => TAG,
});
})();

"use strict";
/* The HUD's items (KinaImma and Heika 12-20): what each one shows, from telemetry and the fleet link, and how it's drawn.
   Shared by the HUD itself (hud.html, over the game) and the HUD app in Ether Link (previews and the setup map), so a
   piece looks the same everywhere. Mockups: the "Ether Link overlay mockup" canvas (party boxes, items, looks).

   Positions are fractions of the screen (x, y of the item's anchor corner), so a layout fits any resolution.
   Sizes scale with the screen's height (1080 p = 1). Nothing here sends anything anywhere. */
const HUD = (() => {
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const p01 = v => v == null || v === "" || !isFinite(+v) ? null : +v > 1 ? clamp(+v / 100) : clamp(+v);
const gv = g => g && g.max ? clamp(g.current / g.max) : null;
const pc = v => v == null ? "—" : Math.round(v * 100);

/* ---------- reading the data ---------- */
/* d: {fr: telemetry frame or null, fleet: /api/fleet snapshot or null, now, demo} */
const vehOf = d => d.fr?.vehicle?.state || null;
const dbgOf = d => d.fr?.game?.debug || {};
const ACT = {ACTOR_OPERATOR_MODE_FLIGHT: "Flying", ACTOR_OPERATOR_MODE_COMBAT: "In combat", ACTOR_OPERATOR_MODE_TURRET: "On a turret", ACTOR_OPERATOR_MODE_MISSILE: "Missiles",
  ACTOR_OPERATOR_MODE_SCANNING: "Scanning", ACTOR_OPERATOR_MODE_MINING: "Mining", ACTOR_OPERATOR_MODE_QUANTUM_NAVIGATION: "Plotting a jump", ACTOR_OPERATOR_MODE_REFUEL: "Refueling",
  ACTOR_OPERATOR_MODE_SALVAGE: "Salvaging"};
const placeOf = st => { const l = st?.loc || {}; return {key: ((l.body || l.place || "") + "|" + (l.system || "")).toLowerCase(), body: l.body || "", place: l.place || "", sys: l.system || "",
  near: (l.hier || [])[1] || ""}; };
const PILOT = r => /PILOT/.test(String(r || ""));
/* what they're doing, in a few words, from what they share */
function doingOf(st){
  const sh = st.ship, q = String(sh?.qt || "");
  if (st.tag === "down" || (st.vitals?.health != null && st.vitals.health <= 0.01)) return "Down";
  if (/TRAVEL/.test(q)) return "Quantum" + (st.loc?.qt ? " to " + st.loc.qt : "");
  if (/ALIGN|SPOOL|CALIB/.test(q)) return "Spooling quantum";
  if (st.tag === "afk") return "Away";
  if (st.tag === "help") return "Needs help";
  if (sh && !st.onFoot){ const seat = String(sh.seat || "").replace(/_/g, " "), role = String(sh.role || "").replace(/^ACTOR_CREW_ROLE_/, "");
    return seat ? seat.replace(/^./, c => c.toUpperCase()) : role && role !== "UNSPECIFIED" ? role[0] + role.slice(1).toLowerCase() : "Flying"; }
  const mv = String(st.vitals?.move || "");
  return /EVA/.test(mv) ? "EVA" : st.onFoot ? "On foot" : "";
}
/* the party, grouped into ships (the same rule as Fleet: same kind and owner = one ship) */
function partyOf(d){
  const fl = d.fleet?.fleet, now = fl?.now || d.now || Date.now();
  if (!fl?.members?.length) return null;
  const me = fl.members.find(m => m.id === fl.you), here = placeOf(me?.status).key;
  const list = fl.members.map((m, i) => { const st = m.status || {}, lost = m.lost || now - m.seen > 15000;
    const hp = st.vitals?.health, hull = st.ship?.hull;
    const dead = st.tag === "down" || (hp != null && hp <= 0.01) || (!st.onFoot && hull != null && hull <= 0.001);
    return {m, st, i, you: m.id === fl.you, lost, dead, shipDead: !st.onFoot && hull != null && hull <= 0.001,
      off: here !== "|" && placeOf(st).key !== here && m.id !== fl.you, low: Math.min(hp ?? 1, st.onFoot ? 1 : hull ?? 1)}; });
  const G = new Map(), loose = new Map(), add = (k, x) => { if (!G.has(k)) G.set(k, []); G.get(k).push(x); };
  for (const x of list){ const sh = x.st.ship;
    if (!sh || !(sh.id || sh.name || sh.cls) || x.st.onFoot){ add("p:" + x.m.id, x); continue; }
    const kind = String(sh.cls || sh.id || sh.name).toLowerCase();
    if (sh.own) add("s:" + kind + "|" + String(sh.own).toLowerCase(), x);
    else { const k = kind + "|" + placeOf(x.st).key; if (!loose.has(k)) loose.set(k, []); loose.get(k).push(x); } }
  for (const [k, xs] of loose){ const kind = k.split("|")[0], at = k.slice(kind.length + 1), pilots = xs.filter(x => PILOT(x.st.ship.role)).length;
    const owned = [...G.entries()].filter(([gk, g]) => gk.startsWith("s:" + kind + "|") && placeOf(g[0].st).key === at);
    if (owned.length === 1 && !pilots){ owned[0][1].push(...xs); continue; }
    if (pilots <= 1) G.set("c:" + k, xs); else for (const x of xs) add("x:" + kind + "|" + x.m.id, x); }
  const groups = [...G.values()].map(xs => { xs.sort((a, b) => PILOT(b.st.ship?.role) - PILOT(a.st.ship?.role) || a.i - b.i); return xs; });
  return {groups, here};
}

/* ---------- the catalog ---------- */
const bar = (v, st) => `<s class="hb ${st || ""}"><i style="width:${v == null ? 0 : Math.round(v * 100)}%"></i></s>`;
const tile = (label, val, unit, extra = "") => `<i class="hl">${esc(label)}</i><b class="hv">${val}${unit ? `<u>${esc(unit)}</u>` : ""}</b>${extra}`;
const lvl = (v, warn, crit, low = true) => v == null ? "" : low ? (v <= crit ? "crit" : v <= warn ? "warn" : "") : (v >= crit ? "crit" : v >= warn ? "warn" : "");
const na = (label, why) => ({html: tile(label, "—", ""), st: "na", why});

/* the signature scan (KinaImma 12-27): the number the app reads off the game's HUD (sigscan.go, the same reader as
   Regolith › Signature scanner), decoded the same way: a cluster scans as one rock's signature × how many, exact fits
   first, else the nearest within 1 %. d.sigTable: the game's ship-ore signatures (mining game data) + the rest below. */
const SIG_OTHER = [["ROC deposit", 4000, "ground"], ["Hand deposit", 3000, "ground"], ["Salvage panel", 2000, "debris"], ["Wreck debris S", 1700, "debris"], ["Wreck debris M", 1850, "debris"], ["Wreck debris L", 2400, "debris"], ["Wreck debris (capital)", 3000, "debris"]];
/* hand and ROC deposits share signatures with salvage; salvage is only in space, hand mining only on a planet or moon */
const sigEnvOf = bt => /^(planet|moon|outpost|city)$/.test(bt || "") ? "ground" : /^(space|station|lagrange|jumppoint)$/.test(bt || "") ? "space" : "";
function sigDecode(sig, table, env){
  if (!(sig > 0) || !table?.length) return [];
  const exact = [], near = [], skip = {ground: "debris", space: "ground"}[env];
  for (const r of table) if (r.kind !== skip) for (let n = 1; n <= 15; n++){ const v = r.base * n, off = Math.abs(sig - v) / v * 100;
    if (sig === v) exact.push({name: r.name, n, exact: true}); else if (off <= 1) near.push({name: r.name, n, off}); }
  return exact.length ? exact.sort((a, b) => a.n - b.n) : near.sort((a, b) => a.off - b.off).slice(0, 3);
}
/* a hand or ROC deposit scans the same whatever the gem; on a planet or moon, the gems it can be there (mining locations) */
function gemsAt(locs, place, kind){
  const b = String(place || "").toLowerCase(), inner = (b.match(/\(([^)]+)\)/) || [])[1]; if (!b || !locs?.length) return null;
  const nm = l => String(l.name || "").toLowerCase();
  const at = locs.find(l => nm(l) === b) || (inner && locs.find(l => nm(l) === inner)) || locs.find(l => nm(l) && b.includes(nm(l)) && /moon|planet/i.test(l.kind || ""));
  if (!at) return null;
  return (at[kind] || []).slice().sort((x, y) => y[1] - x[1]).map(([o]) => String(o).replace(/\s*\((raw|ore|r)\)$/i, ""));
}
const sigTableOf = ores => [...(ores || []).filter(o => o.signature > 0).map(o => ({name: o.name, base: o.signature, kind: "ship"})), ...SIG_OTHER.map(([name, base, kind]) => ({name, base, kind}))];
const ITEMS = {
  party: {name: "Party", group: "Party and friends", desc: "One box per ship or player: name, location, what they're doing, hull, shields, health, crew.", party: true},
  partysum: {name: "Party summary", group: "Party and friends", desc: "The whole party in one line.",
    draw(d){ const p = partyOf(d); if (!p) return na("Party", "Not in a fleet");
      const xs = p.groups.flat(), off = xs.filter(x => x.off).length, down = xs.filter(x => x.dead).length;
      return {html: tile("Party · " + xs.length, `${xs.length - off - down}<u> on site</u>${off ? ` · ${off}<u> off</u>` : ""}${down ? ` · <em>${down}</em><u> down</u>` : ""}`, ""), st: down ? "crit" : ""}; }},
  perf: {name: "Performance", group: "Performance", desc: "Server FPS, game FPS and ping in one line. Needs Game Telemetry Debug Info.", wide: true,
    draw(d){ const g = dbgOf(d); if (!d.fr) return na("Performance", "Telemetry off");
      const s = g.server?.fps, f = g.fps, p = g.network?.ping_ms;
      if (s == null && f == null && p == null) return na("Performance", "Needs Game Telemetry Debug Info");
      const c = (v, w, cr, lo) => `<b class="${lvl(v, w, cr, lo)}">${v == null ? "—" : Math.round(v)}</b>`;
      return {html: `<i class="hl">Server</i>${c(s, 20, 10, true)}<u>fps</u><i class="hl">Game</i>${c(f, 30, 15, true)}<u>fps</u><i class="hl">Ping</i>${c(p, 150, 300, false)}<u>ms</u>`,
        st: [lvl(s, 20, 10), lvl(f, 30, 15), lvl(p, 150, 300, false)].sort().pop(), row: true}; }},
  serverfps: {name: "Server FPS", group: "Performance", desc: "How well the server keeps up. Amber under 20, red under 10.",
    draw(d){ const v = dbgOf(d).server?.fps; return v == null ? na("Server", "Needs Game Telemetry Debug Info") : {html: tile("Server", Math.round(v), "fps"), st: lvl(v, 20, 10)}; }},
  gamefps: {name: "Game FPS", group: "Performance", desc: "Your own frame rate. Amber under 30, red under 15.",
    draw(d){ const v = dbgOf(d).fps; return v == null ? na("Game", "Needs Game Telemetry Debug Info") : {html: tile("Game", Math.round(v), "fps"), st: lvl(v, 30, 15)}; }},
  ping: {name: "Ping", group: "Performance", desc: "Your delay to the server. Amber over 150 ms, red over 300.",
    draw(d){ const v = dbgOf(d).network?.ping_ms; return v == null ? na("Ping", "Needs Game Telemetry Debug Info") : {html: tile("Ping", Math.round(v), "ms"), st: lvl(v, 150, 300, false)}; }},
  hull: {name: "Hull", group: "Your ship", desc: "Your ship's hull. Flashes on a hit and shows what was lost.", ship: true,
    draw(d){ const vs = vehOf(d), v = p01(vs?.health); if (v == null) return na("Hull", "In a ship only");
      return {html: tile("Hull · " + shortName(vs), pc(v), "%", bar(v, lvl(v, .5, .25))), st: lvl(v, .5, .25), val: v}; }},
  shields: {name: "Shields", group: "Your ship", desc: "Total shield and each face. A face turns amber when low, red when gone.", ship: true,
    draw(d){ const sh = vehOf(d)?.shields; if (!sh) return na("Shields", "In a ship only");
      const v = p01(sh.level), f = (sh.faces || []).map(p01), weak = f.length ? Math.min(...f.map(x => x ?? 1)) : v;
      const ring = f.length >= 4 ? `<svg class="hring" viewBox="0 0 40 40">${[[f[0], 0], [f[3], 90], [f[1], 180], [f[2], 270]].map(([x, a]) => `<path d="M${20 + 16 * Math.sin((a - 38) * Math.PI / 180)} ${20 - 16 * Math.cos((a - 38) * Math.PI / 180)} A16 16 0 0 1 ${20 + 16 * Math.sin((a + 38) * Math.PI / 180)} ${20 - 16 * Math.cos((a + 38) * Math.PI / 180)}" class="${lvl(x, .5, .15) || "ok"}"/>`).join("")}</svg>` : "";
      return {html: `${ring}<span>${tile("Shields", pc(v), "%")}</span>`, st: lvl(weak, .5, .15), row: true}; }},
  hullshield: {name: "Hull + shields", group: "Your ship", desc: "Both, compact.", ship: true,
    draw(d){ const vs = vehOf(d); if (!vs) return na("Hull", "In a ship only"); const h = p01(vs.health), s = p01(vs.shields?.level);
      return {html: `<div class="hpair"><i class="hl">Hull</i>${bar(h, lvl(h, .5, .25))}<b>${pc(h)}%</b><i class="hl">Shld</i>${bar(s, lvl(s, .5, .15) || "s")}<b>${pc(s)}%</b></div>`, st: lvl(h, .5, .25)}; }},
  cms: {name: "Countermeasures", group: "Your ship", desc: "Decoys and noise left. Amber at 2, red when empty.", ship: true,
    draw(d){ const c = d.fr?.weapons?.countermeasures || []; if (!vehOf(d) || !c.length) return na("Countermeasures", "In a ship only");
      const n = t => +(c.find(x => String(x.type).includes(t))?.amount ?? 0), a = n("DECOY"), b = n("NOISE");
      return {html: `<i class="hl">Countermeasures</i><b class="hv">${a}<u>decoy</u> ${b}<u>noise</u></b>`, st: lvl(Math.min(a, b), 2, 0)}; }},
  weapons: {name: "Weapons", group: "Your ship", desc: "Guns ready to fire.", ship: true,
    draw(d){ const w = d.fr?.weapons?.weapons || []; if (!w.length) return na("Guns", "In a ship only"); const r = w.filter(x => x.ready_to_fire).length;
      return {html: tile("Guns ready", `${r}/${w.length}`, ""), st: r === 0 ? "crit" : r < w.length ? "warn" : ""}; }},
  boost: {name: "Boost", group: "Your ship", desc: "Afterburner left. Amber under 30 %, red when empty.", ship: true,
    draw(d){ const b = vehOf(d)?.flight?.instruments?.boost; if (!b) return na("Boost", "In a ship only"); const v = p01(b.reserves);
      return {html: tile("Boost", pc(v), "%", bar(v, lvl(v, .3, .02))), st: lvl(v, .3, .02)}; }},
  fuel: {name: "Fuel", group: "Your ship", desc: "Hydrogen and quantum fuel. Amber under 25 %, red under 5 %.", ship: true,
    draw(d){ const fi = vehOf(d)?.flight?.instruments; if (!fi) return na("Fuel", "In a ship only"); const h = p01(fi.hydrogen_fuel), q = p01(fi.quantum_fuel);
      return {html: `<div class="hpair"><i class="hl">H₂</i>${bar(h, lvl(h, .25, .05))}<b>${pc(h)}%</b><i class="hl">QT</i>${bar(q, lvl(q, .25, .05))}<b>${pc(q)}%</b></div>`, st: [lvl(h, .25, .05), lvl(q, .25, .05)].sort().pop()}; }},
  speed: {name: "Speed and G", group: "Your ship", desc: "Speed and G-force. G turns amber over 7, red over 10.", ship: true,
    draw(d){ const fi = vehOf(d)?.flight?.instruments; if (!fi) return na("Speed", "In a ship only"); const s = +fi.speed || 0, g = +fi.g_meter?.current || 0;
      return {html: `<i class="hl">Speed</i><b class="hv">${s > 99999 ? (s / 1e6).toFixed(1) + "<u>Mm/s</u>" : Math.round(s) + "<u>m/s</u>"}</b><i class="hl">G</i><b class="hv ${lvl(g, 7, 10, false)}">${g.toFixed(1)}</b>`, st: lvl(g, 7, 10, false), row: true}; }},
  lamps: {name: "Warning lamps", group: "Warnings and alerts", desc: "The ship's warnings, lit when on. Red ones blink.", ship: true,
    draw(d){ const a = vehOf(d)?.annunciators; if (!a) return na("Lamps", "In a ship only");
      const L = [["misl", "MISL"], ["hit", "HIT"], ["shld", "SHLD"], ["prox", "PROX"], ["thr", "THR"], ["pwr", "PWR"]], s = k => String(a[k] || "");
      const st = k => /MAJOR/.test(s(k)) ? "crit" : /MINOR/.test(s(k)) ? "warn" : "";
      return {html: L.map(([k, n]) => `<span class="hlamp ${st(k)} ${/FLASHING/.test(s(k)) ? "blink" : ""}">${n}</span>`).join(""), st: L.map(([k]) => st(k)).sort().pop(), row: true}; }},
  missile: {name: "Missile warning", group: "Warnings and alerts", desc: "Shows only while a missile is locked on or coming.", ship: true, alert: true,
    draw(d){ const m = String(vehOf(d)?.annunciators?.misl || ""); if (!/MAJOR|MINOR/.test(m)) return {html: "", st: "", hide: true};
      return {html: `<b class="hbig">${/FLASHING/.test(m) ? "MISSILE" : "LOCKED ON"}</b>`, st: /FLASHING/.test(m) ? "crit" : "warn"}; }},
  quantum: {name: "Quantum", group: "Travel and world", desc: "Spool, destination and time left.",
    draw(d){ const q = vehOf(d)?.quantum_travel; if (!q) return na("Quantum", "In a ship only");
      const s = String(q.state || "").replace(/^QUANTUM_TRAVEL_STATE_/, ""), to = q.destination?.display_name || "";
      const r = s === "TRAVELING" ? null : p01(q.spool_ratio), eta = +q.eta_seconds || 0;
      return {html: `<i class="hl">Quantum · ${esc(s === "TRAVELING" ? "traveling" : s === "ALIGNING" ? "aligning" : s === "COOLDOWN" ? "cooling down" : "idle")}</i><b class="hv sm">${esc(to || "No target")}</b>${s === "TRAVELING" && eta ? `<i class="hl">${Math.floor(eta / 60)}:${String(Math.round(eta % 60)).padStart(2, "0")} left</i>` : r != null ? bar(r) : ""}`}; }},
  location: {name: "Location", group: "Travel and world", desc: "Where you are. Amber when leaving an armistice zone.",
    draw(d){ const l = d.fr?.actor?.state?.location, h = (l?.hierarchy || []).map(x => x.display_name || x.id).filter(Boolean); if (!h.length) return na("Location", "Telemetry off");
      return {html: `<i class="hl">Location</i><b class="hv sm">${esc(h.slice(-2).join(" · "))}</b><i class="hl">${esc(l.armistice_zone ? "Armistice zone" : l.jurisdiction?.display_name || "")}</i>`}; }},
  mode: {name: "Mode", group: "Travel and world", desc: "Flight mode and what your buttons do.", ship: true,
    draw(d){ const m = String(vehOf(d)?.master_mode?.mode || ""), o = String(d.fr?.actor?.state?.operator_mode || ""); if (!m) return na("Mode", "In a ship only");
      return {html: `<i class="hl">Flight</i><b class="hv">${/NAV/.test(m) ? "NAV" : /STEALTH/.test(m) ? "STEALTH" : "SCM"}</b><i class="hl">Mode</i><b class="hv">${esc((ACT[o] || "—").split(" ")[0])}</b>`, row: true}; }},
  crimestat: {name: "CrimeStat", group: "Travel and world", desc: "Your CrimeStat. Amber from 1, red from 3.",
    draw(d){ const c = d.fr?.actor?.state?.crime_stat; if (!d.fr) return na("CrimeStat", "Telemetry off"); const n = +c || 0;
      return {html: `<i class="hl">CrimeStat</i><span class="hpips">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`, st: lvl(n, 1, 3, false)}; }},
  contract: {name: "Contract", group: "Travel and world", desc: "The contract you're tracking. Amber under 10 min, red under 2.",
    draw(d){ const c = d.fr?.actor?.state?.tracked_contract?.details; if (!c?.title) return na("Contract", "No contract tracked");
      const left = c.ends_at_unix_ms ? (+c.ends_at_unix_ms - Date.now()) / 1000 : null;
      return {html: `<i class="hl">Contract${left != null ? ` · ${Math.max(0, Math.floor(left / 60))} min left` : ""}</i><b class="hv sm">${esc(c.title)}</b><i class="hl">${esc(c.current_objective?.text || "")}</i>`,
        st: left == null ? "" : lvl(left, 600, 120)}; }},
  clock: {name: "Clock", group: "Travel and world", desc: "Your time and server time (UTC). 12-hour or 24-hour.",
    draw(d, it){ const t = new Date(), mm = m => String(m).padStart(2, "0");
      // 12-hour (KinaImma 12-24): 3:15 PM; 24-hour: 15:15
      const f = (h, m) => it?.h12 ? `${h % 12 || 12}:${mm(m)}<u>${h < 12 ? "AM" : "PM"}</u>` : mm(h) + ":" + mm(m);
      return {html: `<i class="hl">Local</i><b class="hv">${f(t.getHours(), t.getMinutes())}</b><i class="hl">UTC</i><b class="hv">${f(t.getUTCHours(), t.getUTCMinutes())}</b>`, row: true}; }},
  sigscan: {name: "Signature scan", group: "Mining", desc: "The last signature you scanned and what it is: the ore and how many rocks. Read off your game HUD.",
    draw(d){ const s = d.sig; if (!s) return na("Signature", "");
      if (s.supported === false) return na("Signature", "Windows only");
      const cap = s.capAt && Date.now() - s.capAt < 4000 ? (s.capErr ? "Not saved" : "Saved") : "";
      if (!s.value) return {html: tile(cap || "Signature", "—", ""), st: cap === "Not saved" ? "warn" : ""};
      const m = sigDecode(s.value, d.sigTable, sigEnvOf(d.sigBody)), num = Number(s.value).toLocaleString("en-US"), old = Date.now() - (s.valueAt || 0) > 120000;
      const one = x => `${x.n}× ${esc(x.name)}${x.exact ? "" : " ≈"}`;
      const gk = m[0]?.name === "Hand deposit" ? "fps" : m[0]?.name === "ROC deposit" ? "roc" : "", gems = gk && sigEnvOf(d.sigBody) === "ground" ? gemsAt(d.sigLocs, d.sigPlace, gk) : null;
      const more = gems?.length ? gems.slice(0, 4).map(esc).join(" · ") : m.length > 1 ? `or ${m.slice(1, 3).map(one).join(", ")}` : "";
      return {html: `<i class="hl">${cap || "Signature"} · ${num}</i><b class="hv sm">${m[0] ? one(m[0]) : d.sigTable?.length ? "No match" : num}</b>${more ? `<i class="hl">${more}</i>` : ""}`, st: old ? "na" : ""}; }},
  afk: {name: "Anti-AFK", group: "Party and friends", desc: "Whether Anti-AFK is on.",
    draw(d){ return d.afk == null ? na("Anti-AFK", "") : {html: tile("Anti-AFK", d.afk ? "ON" : "OFF", ""), st: ""}; }},
};
const ORDER = Object.keys(ITEMS);
/* pieces that turn amber or red: only these offer "Warning only" (hidden until they do) */
const WARNS = new Set(["partysum", "perf", "serverfps", "gamefps", "ping", "hull", "shields", "hullshield", "cms", "weapons", "boost", "fuel", "speed", "lamps", "crimestat", "contract"]);
const hasWarn = type => WARNS.has(type);
const shortName = vs => String(vs?.name || "").replace(/^(RSI|Drake|Anvil|Origin|MISC|Aegis|Crusader|Esperia|Kruger|Argo|Greycat|Tumbril|Mirai|Gatac|Banu|Aopoa|Consolidated Outland)\s+/i, "");

/* ---------- the party boxes ---------- */
const FIELDS = [["loc", "Location"], ["doing", "What they're doing"], ["hull", "Hull"], ["shield", "Shields"], ["health", "Health"], ["crew", "Crew rows"], ["ship", "Ship picture"], ["site", "On site / off site"]];
/* (12-21) the verified badge, the same as UIx.ver() in the app (the HUD page doesn't load core.js) */
const VB = m => m?.ver ? `<span class="vbadge" title="Verified">✓</span>` : "";
function unitH(xs, d, cfg, scr){
  const f = {...Object.fromEntries(FIELDS.map(x => [x[0], true])), ...(cfg.party?.fields || {})};
  const lead = xs[0], sh = lead.st.ship, crew = xs.length > 1, foot = !sh || lead.st.onFoot;
  const dead = crew ? lead.shipDead || xs.every(x => x.dead) : lead.dead, off = xs.every(x => x.off), lost = xs.every(x => x.lost);
  const name = crew ? sh?.name || "Ship" : lead.m.name;
  const p = placeOf(lead.st), loc = [p.sys, p.near && p.near !== p.body ? p.body + " · near " + p.near : p.body || p.place].filter(Boolean).join(" · ");
  const hull = foot ? null : p01(sh?.hull), shd = foot ? null : p01(sh?.shield), hp = p01(lead.st.vitals?.health);
  const worst = Math.min(hull ?? 1, hp ?? 1), st = dead ? "dead" : lost ? "lost" : worst < .35 ? "crit" : worst < .7 ? "warn" : "ok";
  const tag = f.site ? `<span class="hu-tag ${off ? "off" : ""}">${lost ? "No contact" : off ? "Off site" : "On site"}</span>` : "";
  const pic = f.ship && !foot && sh?.id ? `<i class="hu-pic" style="--pic:url('${esc(d.pic?.(sh.id) || "")}')"></i>` : "";
  const rows = [];
  if (!foot && f.hull) rows.push(["HULL", hull, lvl(hull, .7, .35)]);
  if (!foot && f.shield) rows.push(["SHLD", shd, lvl(shd, .5, .15) || "s"]);
  if ((foot || !crew) && f.health && hp != null) rows.push(["HLTH", hp, lvl(hp, .7, .35) || "hp"]);
  const bars = rows.map(([l, v, c]) => `<div class="hu-b"><i>${l}</i>${bar(v, c)}<b>${pc(v)}%</b></div>`).join("");
  const crewH = crew && f.crew ? `<div class="hu-crew">${xs.map(x => { const h = p01(x.st.vitals?.health);
    return `<div class="hu-cr ${x.dead ? "dead" : ""} ${x.you ? "you" : ""}"><b>${esc(x.m.name)}${VB(x.m)}</b><span>${esc(doingOf(x.st))}</span><em class="${lvl(h, .7, .35)}">${h == null ? "" : pc(h) + "%"}</em></div>`; }).join("")}</div>` : "";
  const doing = !crew && f.doing ? `<div class="hu-act">${esc([foot ? "" : shortName({name: sh?.name}), doingOf(lead.st)].filter(Boolean).join(" · "))}${sh?.from && !foot ? " · from the " + esc(shortName({name: sh.from})) : ""}</div>` : crew ? `<div class="hu-act">${xs.length} aboard${sh?.from ? " · from the " + esc(shortName({name: sh.from})) : ""}</div>` : "";
  const stamp = dead ? `<div class="hu-stamp">${crew || !foot && lead.shipDead ? "SHIP DESTROYED" : "DOWN"}</div>` : "";
  return `<div class="hu st-${st} ${off ? "off" : ""} ${xs.some(x => x.you) ? "you" : ""}" data-n="${xs.length}">${pic}
    <div class="hu-h"><b class="hu-n" data-fit>${esc(crew ? shortName({name}) : name)}${crew ? "" : VB(lead.m)}</b>${tag}</div>
    ${f.loc && loc ? `<div class="hu-loc" data-fit>${esc(loc)}</div>` : ""}${doing}${bars}${crewH}${stamp}</div>`;
}
function partyH(d, cfg){
  const p = partyOf(d);
  if (!p) return {html: `<div class="hu st-lost"><div class="hu-h"><b class="hu-n">Party</b></div><div class="hu-act">Not in a fleet. Host or join one in Interlink › Fleet.</div></div>`, st: "na"};
  let gs = p.groups.slice();
  const o = cfg.party?.order || "join", low = g => Math.min(...g.map(x => x.low)), offv = g => g.every(x => x.off) ? 1 : 0;
  if (o === "near") gs.sort((a, b) => offv(a) - offv(b));
  else if (o === "low") gs.sort((a, b) => low(a) - low(b));
  if (cfg.party?.hideMe) gs = gs.filter(g => !(g.length === 1 && g[0].you));
  const wrap = Math.max(1, +cfg.party?.wrap || 7), cols = [];
  for (let i = 0; i < gs.length; i += wrap) cols.push(gs.slice(i, i + wrap));
  return {html: `<div class="hparty ${cfg.party?.shape === "row" ? "row" : "col"}">${cols.map(c => `<div class="hpc">${c.map(g => unitH(g, d, cfg)).join("")}</div>`).join("")}</div>`,
    st: gs.some(g => g.some(x => x.dead)) ? "crit" : ""};
}

/* ---------- presets (Simple) ---------- */
const PRESETS = [
  {id: "wing", name: "Wing column", desc: "Party down the left side. Heika's layout.", items: [{type: "party", x: .012, y: .2, a: "tl"}, {type: "perf", x: .988, y: .02, a: "tr"}], party: {shape: "column", wrap: 7}},
  {id: "bottom", name: "Bottom row", desc: "Along the bottom. A second line when there are many.", items: [{type: "party", x: .012, y: .975, a: "bl"}, {type: "perf", x: .988, y: .02, a: "tr"}], party: {shape: "row", wrap: 8}},
  {id: "top", name: "Top bar", desc: "Under the top edge, clear of the cockpit.", items: [{type: "party", x: .5, y: .015, a: "tc"}], party: {shape: "row", wrap: 9}},
  {id: "right", name: "Right column", desc: "The column on the right, clear of the chat.", items: [{type: "party", x: .988, y: .16, a: "tr"}, {type: "perf", x: .5, y: .015, a: "tc"}], party: {shape: "column", wrap: 7}},
  {id: "names", name: "Names + health", desc: "Smallest: name and health only.", items: [{type: "party", x: .012, y: .25, a: "tl"}],
    party: {shape: "column", wrap: 10, fields: {loc: false, doing: false, shield: false, crew: false, ship: false, site: false}}},
  {id: "wingperf", name: "Wing + performance", desc: "Wing column plus server FPS, game FPS and ping.",
    items: [{type: "party", x: .012, y: .2, a: "tl"}, {type: "serverfps", x: .86, y: .02, a: "tr"}, {type: "gamefps", x: .925, y: .02, a: "tr"}, {type: "ping", x: .988, y: .02, a: "tr"}], party: {shape: "column", wrap: 7}},
];
const SIZES = [["s", "S", .8], ["m", "M", 1], ["l", "L", 1.3], ["xl", "XL", 1.6]];
const COLORS = [["ice", "#dff6ff"], ["white", "#ffffff"], ["amber", "#ffd08a"], ["green", "#a9f5c6"], ["cyan", "#7fe9ff"]];
function fromPreset(id, base){
  const p = PRESETS.find(x => x.id === id) || PRESETS[0];
  return {...(base || {}), preset: p.id, items: p.items.map((it, i) => ({id: it.type + (i ? "-" + i : ""), ...it})),
    party: {order: "join", ...(base?.party || {}), ...p.party, fields: {...(p.party.fields || {})}}};
}
function defaultCfg(){ return {level: "simple", look: {size: "m", bg: "glass", box: .55, text: 1, outline: "soft", color: "ice"}, alerts: {dead: true, hit: true, msl: true}, ...fromPreset("wing")}; }

/* ---------- drawing ---------- */
const sizeOf = cfg => typeof cfg.look?.size === "number" ? clamp(cfg.look.size, .5, 2) : (SIZES.find(s => s[0] === cfg.look?.size) || SIZES[1])[2];
/* one item → {html, st, hide}. Items set to "only when something's wrong" hide while they're fine (not in setup). */
function itemOut(it, d, cfg, setup){
  const def = ITEMS[it.type]; if (!def) return {html: "", hide: true};
  let r = def.party ? partyH(d, cfg) : def.draw(d, it, cfg);
  if (r.st === "na" && !setup) r = {...r, hide: !d.demo && it.type !== "party" && !it.showNA};
  if (setup && r.hide) r = {html: tile(def.name, "—", ""), st: "na"};
  if (it.onlyBad && hasWarn(it.type) && !setup && !r.st) r = {...r, hide: true};
  return r;
}
const ANCH = {tl: [0, 0], tc: [-50, 0], tr: [-100, 0], ml: [0, -50], mc: [-50, -50], mr: [-100, -50], bl: [0, -100], bc: [-50, -100], br: [-100, -100]};
/* render into a root sized to the screen. Only what changed is touched (the HUD redraws a few times a second). */
function render(root, cfg, d, opt = {}){
  const W = root.clientWidth || 1920, H = root.clientHeight || 1080, k = H / 1080 * sizeOf(cfg) * (opt.scale || 1);
  const look = cfg.look || {}, col = (COLORS.find(c => c[0] === look.color) || COLORS[0])[1];
  root.style.setProperty("--hk", k.toFixed(3)); root.style.setProperty("--htext", col);
  root.style.setProperty("--hbox", String(look.box ?? .55)); root.style.setProperty("--hto", String(look.text ?? 1));
  root.dataset.bg = look.bg || "glass"; root.dataset.outline = look.outline || "soft";
  const seen = new Set();
  for (const it of cfg.items || []){
    if (it.off) continue;
    const id = it.id || it.type; seen.add(id);
    let el = root.querySelector(`:scope > [data-hid="${CSS.escape(id)}"]`);
    if (!el){ el = document.createElement("div"); el.className = "hi"; el.dataset.hid = id; root.appendChild(el); }
    const r = itemOut(it, d, cfg, opt.setup);
    const cls = `hi hi-${it.type} ${r.row ? "row" : ""} ${r.st ? "st-" + r.st : ""} ${r.hide ? "hide" : ""} ${it.bg ? "bg-" + it.bg : ""} ${opt.sel === id ? "sel" : ""} ${ITEMS[it.type]?.party ? "isparty" : "tile"}`;
    if (el.className !== cls) el.className = cls;
    const [ax, ay] = ANCH[it.a] || ANCH.tl, pos = `left:${(clamp(it.x) * W).toFixed(1)}px;top:${(clamp(it.y) * H).toFixed(1)}px;transform:translate(${ax}%,${ay}%);--is:${it.scale || 1};${it.box != null ? `--ibox:${it.box};` : ""}`;
    if (el._pos !== pos){ el.style.cssText = pos; el._pos = pos; }
    if (el._h !== r.html){ el.innerHTML = r.html; el._h = r.html; fit(el); }
  }
  for (const el of root.querySelectorAll(":scope > [data-hid]")) if (!seen.has(el.dataset.hid)) el.remove();
}
/* long names: shrink up to 30 %, then "…" (Heika); numbers are never cut (they're never in a data-fit) */
function fit(el){
  for (const t of el.querySelectorAll("[data-fit]")){ t.style.fontSize = ""; const w = t.clientWidth; if (!w || t.scrollWidth <= w) continue;
    t.style.fontSize = Math.max(.7, w / t.scrollWidth) * 100 + "%"; }
}

/* ---------- share codes (KinaImma 12-21): a layout as text to paste in Discord ----------
   "ELHUD1." + base64url of the deflated JSON {n: name, l: layout}. Positions are screen fractions, so a code fits any
   screen. Reading one keeps only what the HUD knows: known items, numbers in range, known words; anything else is dropped. */
const CODE_PRE = "ELHUD1.";
const ANY = (v, list, d) => list.includes(v) ? v : d;
const num = (v, a, b, d) => typeof v === "number" && isFinite(v) ? clamp(v, a, b) : d;
function cleanLayout(L){
  if (!L || typeof L !== "object" || !Array.isArray(L.items)) return null;
  const items = [], ids = new Set();
  for (const it of L.items.slice(0, 40)){
    if (!it || !ITEMS[it.type]) continue;
    let id = String(it.id || it.type).replace(/[^\w-]/g, "").slice(0, 40) || it.type; while (ids.has(id)) id += "x"; ids.add(id);
    const o = {id, type: it.type, x: num(it.x, 0, 1, .5), y: num(it.y, 0, 1, .5), a: ANY(it.a, Object.keys(ANCH), "tl")};
    if (it.scale != null) o.scale = num(it.scale, .5, 2, 1);
    if (it.box != null) o.box = num(it.box, 0, 1, .55);
    if (it.bg) o.bg = ANY(it.bg, ["box", "glass", "text"], undefined);
    if (it.onlyBad) o.onlyBad = true; if (it.showNA) o.showNA = true; if (it.off) o.off = true; if (it.h12 && it.type === "clock") o.h12 = true;
    if (o.bg === undefined) delete o.bg;
    items.push(o);
  }
  if (!items.length) return null;
  const lk = L.look || {}, look = {
    size: typeof lk.size === "number" ? num(lk.size, .5, 2, 1) : ANY(lk.size, SIZES.map(x => x[0]), "m"),
    bg: ANY(lk.bg, ["box", "glass", "text"], "glass"), box: num(lk.box, 0, 1, .55), text: num(lk.text, .3, 1, 1),
    outline: ANY(lk.outline, ["off", "soft", "strong"], "soft"), color: ANY(lk.color, COLORS.map(x => x[0]), "ice")};
  const pp = L.party || {}, fields = {};
  for (const [k] of FIELDS) if (pp.fields && typeof pp.fields[k] === "boolean") fields[k] = pp.fields[k];
  const party = {shape: ANY(pp.shape, ["column", "row"], "column"), wrap: Math.round(num(pp.wrap, 2, 12, 7)), order: ANY(pp.order, ["join", "near", "low"], "join"), fields};
  if (pp.hideMe) party.hideMe = true;
  const al = L.alerts || {};
  return {level: ANY(L.level, ["simple", "advanced", "full"], "full"), preset: ANY(L.preset, PRESETS.map(x => x.id), ""), look, party, items,
    alerts: {dead: al.dead !== false, hit: al.hit !== false, msl: al.msl !== false}};
}
const b64u = u8 => { let s = ""; for (const b of u8) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const unb64u = t => { const s = atob(t.replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, c => c.charCodeAt(0)); };
async function pipe(u8, T){ return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(T)).arrayBuffer()); }
async function toCode(layout, name){
  const L = cleanLayout(layout); if (!L) throw new Error("This layout is empty.");
  const json = new TextEncoder().encode(JSON.stringify({n: String(name || "").slice(0, 24), l: L}));
  return CODE_PRE + b64u(await pipe(json, new CompressionStream("deflate-raw")));
}
/* → {name, layout}, or throws with a short reason */
async function fromCode(text){
  const t = String(text || "").trim().replace(/\s+/g, "");
  if (!t.startsWith(CODE_PRE)) throw new Error("That isn't a HUD code.");
  if (t.length > 6000) throw new Error("That code is too long.");
  let o;
  try {
    const raw = await pipe(unb64u(t.slice(CODE_PRE.length)), new DecompressionStream("deflate-raw"));
    if (raw.length > 64000) throw 0;
    o = JSON.parse(new TextDecoder().decode(raw));
  } catch(e){ throw new Error("That code is damaged. Copy it again."); }
  const L = cleanLayout(o?.l); if (!L) throw new Error("That code has nothing to show.");
  return {name: String(o.n || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 24), layout: L};
}

/* ---------- sample data for previews in Ether Link and HUD setup without a game ---------- */
function sample(now = Date.now()){
  const t = now / 1000, wob = x => (Math.sin(t / 3 + x) + 1) / 2;
  const L = (body, near) => ({system: "Stanton", body, hier: [body, near]});
  const m = (id, name, st) => ({id, name, seen: now, status: {v: 1, tag: "ready", loc: L("Daymar", "Crusader"), ...st}});
  const sh = (id, name, hull, shield, role, seat, own, extra) => ({id, name, cls: id, hull, shield, role: "ACTOR_CREW_ROLE_" + role, seat, own, ...extra});
  const members = [
    m("me", "You", {ship: sh("AEGS_Gladius", "Gladius", .92, .9 - .1 * wob(1), "PILOT", "", "you"), vitals: {health: 1}}),
    m("a", "Voss", {ship: sh("RSI_Constellation_Mk5", "Constellation MkV", .84, .62, "PILOT", "Pilot seat", "voss"), vitals: {health: 1}}),
    m("b", "Kestrel_07", {ship: sh("RSI_Constellation_Mk5", "Constellation MkV", .84, .62, "GUNNER", "Remote turret 1", "voss"), vitals: {health: 1}}),
    m("c", "Sable", {ship: sh("RSI_Constellation_Mk5", "Constellation MkV", .84, .62, "GUNNER", "Remote turret 2", "voss"), vitals: {health: .41}}),
    m("d", "Tess", {ship: sh("RSI_Skylark", "Skylark", 1, 1, "PILOT", "", "voss", {from: "RSI Constellation MkV"}), vitals: {health: 1}}),
    m("e", "Hurricane_Juniper", {ship: sh("ANVL_Hurricane", "Hurricane", .52, .0, "PILOT", "", "juniper", {qt: ""}), vitals: {health: 1}}),
    m("f", "Ivory", {ship: sh("ANVL_Hurricane", "Hurricane", .52, 0, "GUNNER", "Turret", "juniper"), vitals: {health: 1}}),
    m("g", "Nova-Rae", {ship: sh("ORIG_m80", "M80", 0, 0, "PILOT", "", "nova"), vitals: {health: 0}, tag: "down"}),
    m("h", "Tallgrass", {onFoot: true, vitals: {health: .74}, loc: L("Daymar", "Crusader")}),
    m("i", "Brightwater", {ship: sh("CRUS_C2_Hercules", "C2 Hercules", .81, 1, "PILOT", "", "bw", {qt: "QUANTUM_TRAVEL_STATE_TRAVELING"}), vitals: {health: 1}, loc: {system: "Stanton", body: "", place: "", qt: "Crusader", hier: []}}),
  ];
  members[0].status.loc = L("Daymar", "Crusader");
  const fr = {game: {state: "GAME_STATE_IN_GAME", debug: {fps: 72 + 6 * wob(2), server: {fps: 28 - 8 * wob(.5)}, network: {ping_ms: 41 + 30 * wob(4)}}},
    vehicle: {state: {name: "Aegis Gladius", health: .92, shields: {level: .9 - .1 * wob(1), faces: [.95, .85, .9, .7 - .3 * wob(1)]}, master_mode: {mode: "VEHICLE_MASTER_MODE_SCM"},
      flight: {instruments: {speed: 214 + 40 * wob(3), hydrogen_fuel: .82, quantum_fuel: 1, g_meter: {current: 3.4 + 2 * wob(5)}, boost: {reserves: .86}}},
      annunciators: {misl: "ANNUNCIATOR_STATE_NOMINAL", hit: "ANNUNCIATOR_STATE_NOMINAL", shld: wob(1) > .8 ? "ANNUNCIATOR_STATE_MINOR_ON" : "ANNUNCIATOR_STATE_NOMINAL", prox: "", thr: "", pwr: ""},
      quantum_travel: {state: "QUANTUM_TRAVEL_STATE_IDLE", destination: {display_name: "ArcCorp Mining 141"}, spool_ratio: 0}}},
    weapons: {weapons: [1, 2, 3, 4].map(i => ({ready_to_fire: true})), countermeasures: [{type: "COUNTERMEASURE_TYPE_DECOY", amount: 6}, {type: "COUNTERMEASURE_TYPE_NOISE", amount: 2}]},
    actor: {state: {crime_stat: 0, operator_mode: "ACTOR_OPERATOR_MODE_FLIGHT", location: {hierarchy: [{display_name: "Stanton"}, {display_name: "Crusader"}, {display_name: "Daymar"}], armistice_zone: false, jurisdiction: {display_name: "Crusader Industries"}}}}};
  return {fr, fleet: {mode: "demo", fleet: {you: "me", now, members}}, now, demo: true, afk: false,
    sig: {on: true, supported: true, value: 9510, valueAt: now - 8000}, sigTable: sigTableOf([{name: "Quantainium", signature: 3170}, {name: "Stileron", signature: 3185}, {name: "Gold", signature: 3585}])};
}

return {hasWarn, sigDecode, sigTableOf, sigEnvOf, gemsAt, ITEMS, ORDER, FIELDS, PRESETS, SIZES, COLORS, ANCH, fromPreset, defaultCfg, render, sample, partyOf, esc, clamp, cleanLayout, toCode, fromCode};
})();
if (typeof window !== "undefined") window.HUD = HUD;

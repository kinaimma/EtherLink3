"use strict";
/* Shipyard: build a ship loadout, compare every component that fits a slot,
   check the power and cooling budget, and plan where to buy the parts with as
   few stops as possible. Data: Star Citizen Wiki API (generated from the game
   files each patch, with UEX shop prices). */
(() => {
const COMP = ["Shield", "PowerPlant", "Cooler", "QuantumDrive", "JumpDrive", "Radar"];
const T = {
  WeaponGun:{label:"Weapons", one:"weapon", g:"✛"}, Missile:{label:"Missiles", one:"missile", g:"➹"}, MissileLauncher:{label:"Missile racks", one:"missile rack", g:"▥"},
  Shield:{label:"Shields", one:"shield", g:"◈"}, PowerPlant:{label:"Power plants", one:"power plant", g:"ϟ"},
  Cooler:{label:"Coolers", one:"cooler", g:"≋"}, QuantumDrive:{label:"Quantum drive", one:"quantum drive", g:"»"}, JumpDrive:{label:"Jump drive", one:"jump drive", g:"⇶"}, Radar:{label:"Radar", one:"radar", g:"◎"},
  Container:{label:"Ore pods", one:"ore pod", g:"▣"},
  WeaponMining:{label:"Mining lasers", one:"mining laser", g:"⛏"}, MiningModifier:{label:"Mining modules", one:"mining module", g:"◇"},
};
const CATS = ["WeaponGun", "Missile", "MissileLauncher", ...COMP, "WeaponMining", "MiningModifier", "Container"];
const SYS_ORDER = ["Stanton", "Pyro", "Nyx"];
const UI = {view:"build", shipQ:"", shipOpen:false, shipKind:"all", shipSize:0, shipMfr:"", shipMore:60};
/* icons: the game's own (gameicons.js, also Interlink's), Interlink's drawings where the game has none; text glyphs as a last fallback */
const SYIC = {WeaponGun:"weapons", Missile:"missile", MissileLauncher:"rack", Shield:"shields", PowerPlant:"plant", Cooler:"cooler", QuantumDrive:"quantum", JumpDrive:"jump",
  Radar:"radar", Container:"pod", WeaponMining:"mining", MiningModifier:"mmod", FlightController:"thrusters", LifeSupportGenerator:"life", cog:"cog"};
const syIcon = (k, fb = "") => { const key = SYIC[k] || k, svg = window.GI?.[key] || App.icons?.[key]; return svg ? `<i class="syi">${svg}</i>` : fb; };
for (const [k, v] of Object.entries(T)) v.g = syIcon(k, v.g);
const Y = {ships:null, shipsLoading:false, shipsErr:"", veh:{}, vehLoading:"", vehErr:"", cat:{}, byUuid:{}, loadingCats:0, parts:null, partsAsk:false};
/* (12-25) game stats come from the shared item database (itemdb.js): ship parts and weapons */
async function loadParts(){ Y.parts = ItemDB.parts(); ItemDB.weapons(); }
ItemDB.onLoad(key => { if (key === "parts") Y.parts = ItemDB.parts(); if (key === "weapons" || key === "mining") gameGuns(); });
/* guns: the game's own damage, fire rate and range over the Wiki's (5.0 changed them; the Wiki is a patch behind).
   Sustained DPS keeps the Wiki's sustained-to-burst ratio (heat and capacitor), applied to the game's burst. */
/* mining heads and modules: the game's numbers (ItemDB.mining) over the Wiki's (12-25) */
function gameMine(){
  if (!ItemDB.minings()) return;
  for (const n of Object.values(Y.byUuid)){
    if (n.gameMine || (n.type !== "WeaponMining" && n.type !== "MiningModifier")) continue;
    const g = ItemDB.mining(n.cn); if (!g) continue;
    n.gameMine = true;
    if (n.type === "WeaponMining") Object.assign(n, {mlPow: g.power ?? n.mlPow, mlRes: g.resistance ?? n.mlRes, mlInst: g.instability ?? n.mlInst, mlGz: g.window ?? n.mlGz,
      mlInert: g.filter != null ? -g.filter : n.mlInert, modSlots: g.slots ?? n.modSlots, mlRange: g.fullRange ?? n.mlRange});
    else Object.assign(n, {modKind: n.modKind || (g.activation === "ActivateOnAttach" ? "Passive" : "Active"), modPow: g.power ?? n.modPow, modRes: g.resistance ?? n.modRes,
      modInst: g.instability ?? n.modInst, modGz: g.window ?? n.modGz, charges: g.charges ?? n.charges});
  }
}
function gameGuns(){
  gameMine();
  if (!ItemDB.weapons()) return;
  for (const n of Object.values(Y.byUuid)){
    if (n.type !== "WeaponGun" || n.gameDmg) continue;
    const g = ItemDB.weapon(n.cn); if (!g?.dps) continue;
    const ratio = n.sust && n.burst ? n.sust / n.burst : null;
    Object.assign(n, {gameDmg: true, alpha: g.alpha ?? n.alpha, burst: g.dps, dps: g.dps, sust: ratio ? g.dps * ratio : n.sust, rpm: g.modes?.[0]?.rpm ?? n.rpm, range: g.range ?? n.range, speed: g.speed ?? n.speed});
  }
}
const M = {open:false};
const GB = {info:null, asked:false};   // installed game build (build_manifest.id)
function gameBuild(){ if (!GB.asked && App.desktop){ GB.asked = true; App.api("/api/game/build").then(r => { GB.info = r; rr(); }).catch(() => {}); } return GB.info; }
const changeOf = v => (String(v || "").match(/(\d{6,})\s*$/) || [])[1] || "";
function buildNote(S){
  const b = gameBuild(); if (!b?.found || !S?.ver) return "";
  const mine = b.change, data = changeOf(S.ver);
  if (!mine || !data) return "";
  if (mine === data) return ` · <span class="tag good">Data matches your game</span>`;
  return ` · <span class="tag fav">Data is from a different game build</span>${UIx.help(`Ship data comes from the Star Citizen Wiki, which is from build ${esc(data)}. Your game is build ${esc(mine)}. Some numbers may differ until the Wiki updates.`)}`;
}   // swap dialog state
let cfg;

function init(){
  cfg = App.sec("shipyard");
  cfg.cur = cfg.cur || {ship:null, sel:{}};
  cfg.saved = cfg.saved || [];
  cfg.cart = cfg.cart || [];
  cfg.cartMode = cfg.cartMode || "stops";
  cfg.cartSys = cfg.cartSys || "All";
  cfg.cartPick = cfg.cartPick || {};
  cfg.routeOrder = cfg.routeOrder || [];
}
const persist = () => App.saveSettings();
const here = () => App.cur?.id === "shipyard";
const rr = () => { if (here() || ["intel", "cargo"].includes(App.cur?.id)) App.render(); };   // Ship Intel and Cargo use the same ship cards (window.ShipCards)
const L = () => cfg.cur;

/* ---------------- helpers ---------------- */
const num = v => (v == null || v === "" || isNaN(+v)) ? null : +v;
const g = (o, path) => path.split(".").reduce((a, key) => a == null ? undefined : a[key], o);
const k = n => { if (n == null) return "—"; n = +n; const a = Math.abs(n); return a >= 1e9 ? (n/1e9).toFixed(2) + "B" : a >= 1e6 ? (n/1e6).toFixed(2) + "M" : a >= 1e4 ? (n/1e3).toFixed(1) + "K" : fmtNum(n, a < 10 ? 2 : 0); };
const f1 = n => n == null ? "—" : fmtNum(n, 1);
const f2 = n => n == null ? "—" : fmtNum(n, 2);
const pctv = n => n == null ? "—" : Math.round(n * 100) + "%";
const sp = n => n == null || n === 0 ? "—" : (n > 0 ? "+" : "") + fmtNum(n, Math.abs(n) < 10 && n % 1 ? 1 : 0) + "%";
/* the wiki's own 640 px thumbnail (starcitizen.tools) when there is one: cards don't need the full-size original */
function wikiThumb(imgs){
  for (const x of Array.isArray(imgs) ? imgs : []) if (x && /^https:\/\//.test(x.thumbnail_url || "")) return x.thumbnail_url;
  return "";
}
/* special editions (Wikelo, PYAM Exec, Alliance, paint editions) often have no picture of their own: use the base
   ship's, found by dropping words from the end of the name ("Guardian MX Wikelo War Special" -> "Guardian MX") */
function baseImg(s){
  if (s.img) return s.img;
  if (!baseImg.map || baseImg.src !== Y.ships){ baseImg.src = Y.ships; baseImg.map = new Map((Y.ships || []).filter(x => x.img).map(x => [x.name.toLowerCase(), x.img])); }
  const w = s.name.toLowerCase().split(/\s+/);
  for (let n = w.length - 1; n > 0; n--){ const u = baseImg.map.get(w.slice(0, n).join(" ")); if (u) return u; }
  const noMaker = w.slice(1); for (let n = noMaker.length; n > 0; n--){ const u = baseImg.map.get(noMaker.slice(0, n).join(" ")); if (u) return u; }
  if (!baseImg.cls || baseImg.csrc !== Y.ships){ baseImg.csrc = Y.ships; baseImg.cls = new Map((Y.ships || []).filter(x => x.img && x.cls).map(x => [x.cls.toLowerCase(), x.img])); }
  const c = (s.cls || "").toLowerCase().split("_");          // then by the game class name: ANVL_Hornet_F7A_Mk2_PYAM -> ANVL_Hornet_F7A_Mk2
  for (let n = c.length - 1; n > 1; n--){ const u = baseImg.cls.get(c.slice(0, n).join("_")); if (u) return u; }
  for (let n = c.length - 1; n > 2; n--){ const pre = c.slice(0, n).join("_"); for (const [key, u] of baseImg.cls) if (key.startsWith(pre)) return u; }   // last resort: same family
  return "";
}
function firstHttps(o, depth = 0){
  if (!o || depth > 3) return "";
  if (typeof o === "string") return /^https:\/\/\S+\.(png|jpe?g|webp|gif)(\?|$)/i.test(o) ? o : "";
  if (Array.isArray(o)){ for (const x of o){ const u = firstHttps(x, depth + 1); if (u) return u; } return ""; }
  if (typeof o === "object"){ for (const key of ["url", "source_url", "original", "src", "thumbnail", "image"]){ const u = firstHttps(o[key], depth + 1); if (u) return u; } for (const v of Object.values(o)){ const u = firstHttps(v, depth + 1); if (u) return u; } }
  return "";
}
async function wikiAll(path, params = {}, progress){
  let page = 1, last = 1; const out = [];
  do {
    const r = await App.wiki(path, Object.assign({}, params, {"page[size]": 100, "page[number]": page}));
    out.push(...(r.data || []));
    last = r.meta?.last_page || 1;
    progress?.(page, last);
    page++;
  } while (page <= last && page <= 60);
  return out;
}
const badJunk = /<=|placeholder|_template|_display|_ai_|pu_ai|derelict|wreck|tutorial|nointerior|boarding|hijacked|unmanned|_s42_|test_/i;

/* ---------------- normalizing items ---------------- */
function norm(it){
  const rn = it.resource_network || {}, u = rn.usage || {};
  const n = {uuid: it.uuid, cn: String(it.class_name || "").toLowerCase(), name: it.name || "Unknown", type: it.type, sub: it.sub_type && it.sub_type !== "UNDEFINED" ? it.sub_type : "", size: num(it.size) ?? 0, grade: it.grade || "", cls: typeof it.class === "string" && !/_/.test(it.class) ? it.class : "",
    mfr: it.manufacturer?.name || "", loot: !!it.is_lootable, craft: !!it.is_craftable, ver: it.version || "",
    pMin: num(g(u, "power.min") ?? g(u, "power.minimum")), pMax: num(g(u, "power.max") ?? g(u, "power.maximum")),
    cMin: num(g(u, "coolant.min") ?? g(u, "coolant.minimum")), cMax: num(g(u, "coolant.max") ?? g(u, "coolant.maximum")),
    pGen: num(it.power_plant?.power_segment_generation ?? g(rn, "generation.power")), cGen: num(it.cooler?.coolant_segment_generation ?? g(rn, "generation.coolant")),
    em: num(it.emission?.em_max), ir: num(it.emission?.ir), hp: num(it.durability?.health), dist: num(it.distortion?.max ?? it.distortion?.maximum),
    shops: (it.uex_prices?.purchase || []).filter(p => p && +p.price_buy > 0).map(p => ({id: String(p.terminal_id ?? p.terminal_name), term: p.terminal_name || "Shop", price: +p.price_buy, loc: p.starmap_location || {}, upd: p.date_updated || "", link: p.uex_link || ""})),
  };
  const s = it.shield;
  if (s) Object.assign(n, {shHp: num(s.max_health ?? s.max_shield_health), shRegen: num(s.regen_rate ?? s.max_shield_regen), shDelayDmg: num(g(s, "regen_delay.damage")), shDelayDown: num(g(s, "regen_delay.downed")),
    resPhys: num(g(s, "resistance.physical.max")), resEn: num(g(s, "resistance.energy.max")), resDist: num(g(s, "resistance.distortion.max")), absPhys: num(g(s, "absorption.physical.max")), absEn: num(g(s, "absorption.energy.max"))});
  const jd = it.jump_drive;     // (12-25) 5.0 jump drives
  if (jd) Object.assign(n, {jdAlign: num(jd.alignment_rate), jdTune: num(jd.tuning_rate), jdFuel: num(jd.fuel_usage_efficiency_multiplier)});
  const rc = it.resource_container;   // (12-25) ore pods
  if (rc) n.podScu = num(rc.capacity?.scu ?? rc.capacity?.value);
  if (it.type === "Container" && /^[a-z0-9_]+$/.test(n.name)) n.name = /hyun/.test(n.name) ? "Gatac Hyun Ore Pod" : "Ore Pod";   // the Wiki has no name for some pods
  const q = it.quantum_drive;
  if (q) Object.assign(n, {qSpeed: num(g(q, "standard_jump.drive_speed")), qSpool: num(g(q, "standard_jump.spool_up_time")), qCool: num(g(q, "standard_jump.cooldown_time")), qFuel: num(q.fuel_consumption_scu_per_gm), q10: num(g(q, "travel_time_10gm.seconds"))});
  const w = it.vehicle_weapon;
  if (w){ const d = w.damage || {};
    // damage.dps and damage.alpha are split by damage type ({physical, energy, distortion…}); burst and alpha_total are the totals
    const sum = o => o && typeof o === "object" ? Object.values(o).reduce((a, v) => a + (+v || 0), 0) : num(o);
    const top = o => { if (!o || typeof o !== "object") return ""; let best = "", bv = 0; for (const [key, v] of Object.entries(o)) if (+v > bv){ bv = +v; best = key; } return best ? best[0].toUpperCase() + best.slice(1) : ""; };
    const burst = num(d.burst) ?? sum(d.dps) ?? num(w.modes?.[0]?.damage_per_second);
    Object.assign(n, {dps: burst, burst, sust: num(d.sustained_60s), alpha: num(d.alpha_total) ?? sum(d.alpha), rpm: num(w.rpm ?? w.modes?.[0]?.rpm),
      range: num(w.range ?? g(w, "ammunition.range")), speed: num(g(w, "ammunition.speed")), pen: num(g(w, "ammunition.max_penetration_thickness")), ammo: num(w.capacity ?? g(w, "ammunition.capacity")) || null,
      dmgType: top(d.dps) || top(d.alpha) || w.damages?.[0]?.name || g(w, "ammunition.impact_damage.0.name") || "", wType: typeof w.type === "string" ? w.type : ""}); }
  const m = it.missile;
  if (m) Object.assign(n, {mDmg: num(m.damage_total), mSpeed: num(m.speed ?? g(m, "flight.speed")), mRange: num(g(m, "flight.range") ?? m.lock_range_max), mLock: num(m.lock_time), mSignal: m.signal_type || "", dmgType: m.damages?.[0]?.name || ""});
  const mr = it.missile_rack;
  if (mr || it.type === "MissileLauncher") Object.assign(n, {mCount: num(mr?.missile_count) ?? ((it.ports || []).length || null), mSize: num(mr?.missile_size) ?? num(it.ports?.[0]?.sizes?.max)});
  const ml = it.mining_laser;
  if (ml){ const mm = ml.modifier_map || {};
    Object.assign(n, {mlPow: num(g(ml, "laser_power.max") ?? g(ml, "laser_power.maximum") ?? ml.power_transfer), mlRes: num(mm.resistance), mlInst: num(mm.laser_instability), mlGz: num(mm.optimal_charge_window_size),
      mlInert: num(mm.inert_materials), modSlots: num(ml.module_slots) ?? 0, mlRange: num(ml.optimal_range)}); }
  const mo = it.mining_modifier;
  if (mo){ const mm = mo.modifier_map || {};
    Object.assign(n, {modKind: mo.type || "", modPow: mo.power_modifier != null ? Math.round(+mo.power_modifier * 100) : (num(mm.laser_power) ?? null), modRes: num(mm.resistance), modInst: num(mm.laser_instability), modGz: num(mm.optimal_charge_window_size), charges: num(mo.charges)}); }
  const r = it.radar;
  if (r) Object.assign(n, {rAim: num(g(r, "aim_assist.distance_max_assignment")), rEm: num(g(r, "sensitivity.electromagnetic")), rIr: num(g(r, "sensitivity.infrared")), rCs: num(g(r, "sensitivity.cross_section"))});
  return n;
}
const best = (n, sys) => (n?.shops || []).filter(s => !sys || sys === "All" || sysOf(s) === sys).sort((a, b) => a.price - b.price)[0];
function buyTag(n){
  if (!n) return "";
  if (n.partial) return `<span class="muted" title="Loading prices…">…</span>`;
  if (n.shops.length) return `<span class="sy-buy">from <b>${k(best(n).price)}</b></span>`;
  return n.loot ? `<span class="tag fav">Loot only</span>` : n.craft ? `<span class="tag">Craft only</span>` : `<span class="tag bad">Not sold</span>`;
}
const gradeTag = n => n?.grade ? `<span class="sy-grade g-${esc(String(n.grade).toLowerCase())}">${esc(n.grade)}</span>` : "";
const sizeTag = s => `<span class="sy-size">S${esc(s)}</span>`;

/* ---------------- loading ---------------- */
async function loadShips(){
  loadParts();
  if (Y.ships || Y.shipsLoading || !App.desktop) return;
  Y.shipsLoading = true; Y.shipsErr = ""; rr();
  try {
    const all = await wikiAll("/api/v2/vehicles");
    const seen = new Set();
    Y.ships = all.filter(v => (v.is_spaceship || v.is_vehicle) && v.slug && !badJunk.test(v.class_name || "") && !badJunk.test(v.slug))
      .sort((a, b) => (a.class_name || a.slug).length - (b.class_name || b.slug).length)   // same name twice: the base ship wins (shorter class)
      .map(v => ({slug: v.slug, name: shipName(v), mfr: v.manufacturer?.name || "", code: v.manufacturer?.code || "", size: num(v.size_class), career: v.career || "", role: v.role || "", ground: !!v.is_vehicle && !v.is_spaceship,
        cls: v.class_name || "", img: wikiThumb(v.images) || firstHttps(v.images), cargo: num(v.cargo_capacity), crew: num(v.crew?.max ?? v.crew?.min)}))
      .filter(v => !seen.has(v.name) && seen.add(v.name)).sort((a, b) => a.name.localeCompare(b.name));
  } catch(e){ Y.shipsErr = e.message; }
  Y.shipsLoading = false; rr();
}
/* (12-26) Wikelo's specials share a class with the base ship plus "_Collector_…", and the Wiki names some exactly like the
   base ship ("Zeus Mk II CL" twice: the work special has grade A parts and no model of its own). The list kept the first
   of the two names, so the stock Zeus CL was missing. Name them apart, like the Wiki's own "Zeus Mk II ES Wikelo Work Special". */
const WIKELO_KIND = [[/^indust/i, "Work"], [/^mil/i, "War"], [/^stealth/i, "Sneak"], [/^(comp|rac)/i, "Speedy"], [/^medic/i, "Savior"]];
function shipName(v){
  let n = v.name || v.game_name || v.slug;
  const c = v.class_name || "", m = /_Collector(?:_([A-Za-z]+))?$/i.exec(c);
  if (m && !/wikelo|pyam/i.test(n)){ const k = WIKELO_KIND.find(([re]) => re.test(m[1] || "")); n += ` Wikelo ${k ? k[1] + " " : ""}Special`; }
  const x = /_Exec_(Military|Stealth)\w*$/i.exec(c);   // the PYAM Exec ships come as a Military and a Stealth version, named alike
  if (x && /pyam exec/i.test(n) && !/military|stealth/i.test(n)) n += /^m/i.test(x[1]) ? " (Military)" : " (Stealth)";
  return n;
}
async function loadCat(type){
  const c = Y.cat[type];
  if (c) return c.p;
  const cc = Y.cat[type] = {loading:true, page:0, pages:0};
  Y.loadingCats++;
  cc.p = (async () => {
    try {
      const all = await wikiAll("/api/items", {"filter[type]": type}, (p, l) => { cc.page = p; cc.pages = l; });
      cc.items = all.filter(it => it?.uuid && !badJunk.test(it.name || "")).map(norm);
      for (const n of cc.items) Y.byUuid[n.uuid] = n;
      gameGuns();
    } catch(e){ cc.err = e.message; }
    cc.loading = false; Y.loadingCats--; rr();
  })();
  return cc.p;
}
async function loadShip(slug){
  if (!slug || Y.veh[slug] || Y.vehLoading === slug) return;
  Y.vehLoading = slug; Y.vehErr = ""; rr();
  try {
    const r = await App.wiki("/api/v2/vehicles/" + encodeURIComponent(slug));
    Y.veh[slug] = parseShip(r.data || r); gameGuns();
    Y.veh[slug].name = shipName({name: Y.veh[slug].name, class_name: Y.veh[slug].cls});   // same name as the ship list (Wikelo and PYAM Exec variants)
    const types = [...new Set(Y.veh[slug].slots.map(s => s.type))];
    for (const t of types) loadCat(t);
  } catch(e){ Y.vehErr = e.message; }
  Y.vehLoading = ""; rr();
}

/* ---------------- ship ports → slots ---------------- */
const prettyPort = p => {
  let s = String(p.port_display_name || p.name || "").replace(/^port_?Name/i, "").replace(/^hardpoint_/i, "").replace(/_/g, " ").replace(/([a-z])([A-Z0-9])/g, "$1 $2").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "Slot";
};
function turretKind(p){
  const s = [p.sub_type, p.category_label, p.port_display_name, p.name].join(" ").toLowerCase();
  if (/pdc|point.?defen/.test(s)) return "PDC";
  if (/remote/.test(s)) return "Remote turret";
  if (/manned|seat|top_turret|ball/.test(s)) return "Manned turret";
  return "Pilot";
}
function parseShip(v){
  const S = {slug: v.slug, name: v.name || v.game_name, mfr: v.manufacturer?.name || "", size: num(v.size_class), career: v.career || "", role: v.role || "",
    img: firstHttps(v.images), ver: "", face: v.shield_face_type || "", cargo: num(v.cargo_capacity), mass: num(v.mass_hull ?? v.mass ?? v.mass_total),
    hull: num(typeof v.health === "object" ? (v.health?.hp ?? v.health?.total) : v.health), slots: [], groups: [], cls: v.class_name || v.className || "",
    power: v.power || null, pools: v.power_pools || null, sig: v.signature || null, cs: v.cross_section || null, coolGen: num(v.cooling?.generation_segments),
    fixed: [], dims: v.dimension || v.sizes || null, vital: v.damage_limits?.before_destruction || [], detach: v.damage_limits?.before_detach || [],
    speed: v.speed || null, agility: v.agility || null, afterburner: v.afterburner || null, fuel: v.fuel || null, quantum: v.quantum || null};
  const groups = new Map();
  const group = (key, label, type, kind, port) => { let gr = groups.get(key); if (!gr){ gr = {key, label, type, kind, slots: [], rack: null, port: port || ""}; groups.set(key, gr); } return gr; };
  const add = (key, label, type, kind, slot, port) => { const gr = group(key, label, type, kind, port); slot.group = key; gr.slots.push(slot); S.slots.push(slot); };
  const mk = (p, type) => {
    const ct = (p.compatible_types || []).find(c => c.type === type);
    return {key: String(p.port_id || p.name), type, min: num(p.sizes?.min) ?? num(p.equipped_item?.size) ?? 0, max: num(p.sizes?.max) ?? num(p.equipped_item?.size) ?? 0,
      subs: (ct?.sub_types || []).filter(x => x && x !== "UNDEFINED" && x[0] !== "$"), editable: p.editable !== false, stock: p.equipped_item_uuid || p.equipped_item?.uuid || null, label: prettyPort(p), pname: p.name || ""};
  };
  const walk = (ports, top, rack) => {
    for (const p of ports || []){
      if (!p || typeof p !== "object") continue;
      const t = p.type || (p.compatible_types || [])[0]?.type || "", eq = p.equipped_item;
      if (eq?.uuid && (!Y.byUuid[eq.uuid] || Y.byUuid[eq.uuid].partial) && !badJunk.test(eq.name || "")) Y.byUuid[eq.uuid] = Object.assign(norm(eq), {partial: true});
      if (eq?.version && !S.ver) S.ver = eq.version;
      const topP = top || p;
      // (12-25) a locked stand-in part isn't a slot of its own (the MOLE's three mining cabins each carry a fixed "Radar")
      const standIn = p.editable === false && (!eq?.name || /PLACEHOLDER/.test(eq.name) || eq.name.toLowerCase() === t.toLowerCase());
      // (12-25) parts the power screen and the stat cards need that aren't swap slots: thrusters' flight blade, life support, armor, countermeasures
      if (eq?.class_name && ["FlightController", "LifeSupportGenerator", "Armor", "WeaponDefensive"].includes(t)) S.fixed.push({type: t, cn: eq.class_name.toLowerCase(), name: eq.name || ""});
      if (COMP.includes(t)){ if (!standIn) add(t, T[t].label, t, "", Object.assign(mk(p, t), {port: p.name})); }
      // (12-25) ore pods: shown as fitted (type, count, capacity); the spare folded pods some ships stow are left out
      else if (t === "Container" && eq?.name && /pod/i.test(eq.name + " " + (eq.class_name || "")) && !/collapsed/i.test(eq.class_name || ""))
        add("Container", T.Container.label, "Container", "", Object.assign(mk(p, t), {editable: false, port: p.name}));
      else if (t === "WeaponGun") add("W:" + topP.port_id, topP === p ? prettyPort(p) : (topP.equipped_item?.name || prettyPort(topP)), "WeaponGun", turretKind(topP), mk(p, t), topP.name);
      else if (t === "MissileLauncher"){ const rs = mk(p, t); rs.group = "M:" + p.port_id; S.slots.push(rs); group("M:" + p.port_id, "Missiles", "Missile", "", p.name).rack = rs; }
      else if (t === "Missile"){ const rk = rack || topP; add("M:" + rk.port_id, "Missiles", "Missile", "", mk(p, t), rk.name); }
      // mining: the laser head works like a missile rack, its module slots like the missiles in it
      else if (t === "WeaponMining"){ const hs = mk(p, t); hs.group = "X:" + p.port_id; S.slots.push(hs); group("X:" + p.port_id, "Mining laser", "MiningModifier", turretKind(topP)).head = hs; }
      else if (t === "MiningModifier" && rack){ add("X:" + rack.port_id, "Mining laser", "MiningModifier", "", Object.assign(mk(p, t), {label: "Module"})); }
      if (t !== "WeaponGun" && t !== "Missile" && Array.isArray(p.ports) && p.ports.length) walk(p.ports, topP, t === "MissileLauncher" || t === "WeaponMining" ? p : rack);
    }
  };
  walk(v.ports || v.loadout || [], null, null);
  S.groups = [...groups.values()];
  const mg = S.groups.filter(gr => gr.head); if (mg.length > 1) mg.forEach((gr, i) => gr.label = "Mining laser " + (i + 1));
  return S;
}

/* ---------------- current loadout ---------------- */
const ship = () => Y.veh[L().ship];
const curOf = slot => Object.prototype.hasOwnProperty.call(L().sel, slot.key) ? L().sel[slot.key] : slot.stock;
const item = uuid => uuid ? Y.byUuid[uuid] : null;
const changed = slot => Object.prototype.hasOwnProperty.call(L().sel, slot.key) && L().sel[slot.key] !== slot.stock;
/* All slots as currently fitted. A rack that was swapped (or removed) replaces
   its stock missile slots with tubes from the new rack: keys "<rack>#<n>". */
function tubesOf(rack){
  const n = item(curOf(rack)); const count = n?.mCount || 0, size = n?.mSize || 0;
  return Array.from({length: count}, (_, i) => ({key: rack.key + "#" + i, type: "Missile", min: size, max: size, subs: [], editable: true, stock: null, label: "Tube " + (i + 1), group: rack.group, virtual: true}));
}
/* a swapped mining head gets module slots of its own: keys "<head>%<n>" */
function modSlotsOf(head){
  const n = item(curOf(head)); const count = n?.modSlots || 0;
  return Array.from({length: count}, (_, i) => ({key: head.key + "%" + i, type: "MiningModifier", min: 0, max: 9, subs: [], editable: true, stock: null, label: "Module " + (i + 1), group: head.group, virtual: true}));
}
const PARENT = {MissileLauncher: "Missile", WeaponMining: "MiningModifier"};
function slotsNow(){
  const S = ship(); if (!S) return [];
  const swapped = new Set(S.slots.filter(s => PARENT[s.type] && changed(s)).map(s => s.group));
  const out = S.slots.filter(s => !((s.type === "Missile" || s.type === "MiningModifier") && swapped.has(s.group)));
  for (const rk of S.slots) if (PARENT[rk.type] && swapped.has(rk.group)) out.push(...(rk.type === "MissileLauncher" ? tubesOf(rk) : modSlotsOf(rk)));
  return out;
}
const clearTubes = rackKey => { for (const kk of Object.keys(L().sel)) if (kk.startsWith(rackKey + "#") || kk.startsWith(rackKey + "%")) delete L().sel[kk]; };
function resetKeys(keys){ for (const kk of keys){ delete L().sel[kk]; clearTubes(kk); } persist(); }
/* missiles for a freshly fitted rack: keep the old type if it fits, otherwise the most widely sold missile of that size */
function fillTubes(rack, prevMissile){
  const n = item(curOf(rack)); if (!n?.mSize) return 0;
  const prev = item(prevMissile);
  let pick = prev && prev.size === n.mSize ? prev : null;
  if (!pick) pick = (Y.cat.Missile?.items || []).filter(m => m.size === n.mSize).sort((a, b) => b.shops.length - a.shops.length || a.name.localeCompare(b.name))[0] || null;
  if (pick) for (const t of tubesOf(rack)) L().sel[t.key] = pick.uuid;
  return pick ? n.mCount : 0;
}
function setSlots(keys, uuid){
  const S = ship(); if (!S) return;
  const now = slotsNow();
  for (const key of keys){
    const sl = now.find(s => s.key === key); if (!sl) continue;
    if (sl.type === "MissileLauncher"){
      const prevMissile = now.find(x => x.group === sl.group && x.type === "Missile" && curOf(x)) ; const pm = prevMissile ? curOf(prevMissile) : null;
      clearTubes(key);
      if (uuid === sl.stock){ delete L().sel[key]; continue; }
      L().sel[key] = uuid; fillTubes(sl, pm); continue;
    }
    if (sl.type === "WeaponMining"){ clearTubes(key); if (uuid === sl.stock) delete L().sel[key]; else L().sel[key] = uuid; continue; }
    if (uuid === sl.stock) delete L().sel[key]; else L().sel[key] = uuid;
  }
  persist();
}
function totals(){
  const S = ship(), t = {pGen:0, cGen:0, pMin:0, pMax:0, cMin:0, cMax:0, em:0, ir:0, dps:0, burst:0, sust:0, alpha:0, guns:0, mDmg:0, missiles:0, shHp:0, shRegen:0, shields:0, qd:null, shield:null, by:{}};
  if (!S) return t;
  for (const sl of slotsNow()){
    const n = item(curOf(sl)); if (!n || sl.type === "MissileLauncher") continue;
    const cat = sl.type;
    if (cat === "Container"){ t.podScu = (t.podScu || 0) + (n.podScu || 0); t.pods = (t.pods || 0) + 1; continue; }
    const b = t.by[cat] || (t.by[cat] = {pMin:0, pMax:0, cMin:0, cMax:0, n:0, gen:0});
    b.n++;
    if (cat === "PowerPlant"){ t.pGen += n.pGen || 0; b.gen += n.pGen || 0; t.cMin += n.cMin || 0; t.cMax += n.cMax || 0; b.cMin += n.cMin || 0; b.cMax += n.cMax || 0; }
    else if (cat === "Cooler"){ t.cGen += n.cGen || 0; b.gen += n.cGen || 0; t.pMin += n.pMin || 0; t.pMax += n.pMax || 0; b.pMin += n.pMin || 0; b.pMax += n.pMax || 0; }
    else if (cat !== "Missile"){ t.pMin += n.pMin || 0; t.pMax += n.pMax || 0; t.cMin += n.cMin || 0; t.cMax += n.cMax || 0; b.pMin += n.pMin || 0; b.pMax += n.pMax || 0; b.cMin += n.cMin || 0; b.cMax += n.cMax || 0; }
    t.em += n.em || 0; t.ir += n.ir || 0;
    if (cat === "WeaponGun"){ t.guns++; t.dps += n.dps || 0; t.burst += n.burst || 0; t.sust += n.sust || 0; t.alpha += n.alpha || 0; }
    if (cat === "Missile"){ t.missiles++; t.mDmg += n.mDmg || 0; }
    if (cat === "Shield"){ t.shields++; t.shHp += n.shHp || 0; t.shRegen += n.shRegen || 0; t.shield = t.shield || n; }
    if (cat === "QuantumDrive") t.qd = t.qd || n;
  }
  t.mining = miningNow();
  return t;
}

/* ---------------- mining ---------------- */
/* the fitted mining lasers and their modules, with power after module bonuses */
function miningNow(){
  const S = ship(); if (!S) return null;
  const now = slotsNow(), heads = now.filter(s => s.type === "WeaponMining");
  if (!heads.length) return null;
  const lasers = heads.map(h => { const hd = item(curOf(h)); const mods = now.filter(s => s.group === h.group && s.type === "MiningModifier").map(s => item(curOf(s))).filter(Boolean);
    const bonus = mods.reduce((a, m) => a + (m.modPow || 0), 0);
    return {head: hd, mods, pow: hd?.mlPow ? hd.mlPow * (1 + bonus / 100) : null}; });
  return {lasers, pow: lasers.reduce((a, l) => a + (l.pow || 0), 0)};
}
/* mining gear names as Regolith (SCMiner) writes them: "Helix I Mining Laser" → "helix1", "Focus III Module" → "focus3" */
const gearKey = s => String(s || "").toLowerCase().replace(/mining laser|module/g, " ").replace(/\b(iii|ii|i)\b/g, r => ({i: "1", ii: "2", iii: "3"})[r]).replace(/[^a-z0-9]/g, "");
const MINING_SHIPS = [["prospector", "MISC Prospector"], ["golem", "Drake Golem"], ["mole", "ARGO MOLE"]];
const regolithShip = name => (MINING_SHIPS.find(([k]) => new RegExp("\\b" + k + "\\b", "i").test(name || "")) || [])[1] || "";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function ensureShip(slug){
  for (let i = 0; i < 150 && Y.vehLoading; i++) await sleep(100);
  if (!Y.veh[slug]) await loadShip(slug);
  if (!Y.veh[slug]) throw new Error(Y.vehErr || "Couldn't load that ship");
  await Promise.all(["WeaponMining", "MiningModifier"].map(loadCat));
}
/* a loadout's mining fit, for Regolith's crack calculator */
function fitOf(lo){
  const prev = cfg.cur; cfg.cur = lo;
  try { const m = miningNow(), S = ship(); if (!m || !S) return null;
    return {ship: regolithShip(S.name), shipName: S.name, lasers: m.lasers.map(l => ({head: l.head?.name || "", mods: l.mods.map(x => x.name)}))}; }
  finally { cfg.cur = prev; }
}
async function miningLoadouts(){
  if (!App.desktop) return [];
  const out = [], cands = [];
  if (L().ship && regolithShip(ship()?.name || L().ship)) cands.push({label: "Current loadout", lo: L()});
  for (const sv of cfg.saved.slice().sort((a, b) => b.at - a.at)) if (regolithShip(sv.shipName)) cands.push({label: sv.name, lo: {ship: sv.ship, sel: sv.sel}});
  for (const c of cands){ try { await ensureShip(c.lo.ship); const f = fitOf(c.lo); if (f && f.ship) out.push(Object.assign(f, {label: c.label})); } catch(e){} }
  return out;
}
/* build a Shipyard loadout from a Regolith fleet ship: {ship:"MISC Prospector", lasers:[{head:"Helix 1", mods:["Rieger-C3"]}]} */
async function fromRegolith(fit, save){
  loadShips(); for (let i = 0; i < 200 && !Y.ships; i++){ if (Y.shipsErr) throw new Error(Y.shipsErr); await sleep(100); }
  const key = (MINING_SHIPS.find(([, n]) => n === fit.ship) || [])[0];
  const sh = (Y.ships || []).find(x => !x.ground && new RegExp("\\b" + key + "\\b", "i").test(x.name) && !/\b(ds|wikelo|edition)\b/i.test(x.name)) || (Y.ships || []).find(x => new RegExp("\\b" + key + "\\b", "i").test(x.name));
  if (!sh) throw new Error(`Couldn't find the ${fit.ship} in the ship list`);
  await ensureShip(sh.slug);
  const lo = {ship: sh.slug, sel: {}}, prev = cfg.cur, missing = [];
  cfg.cur = lo;
  try {
    const find = (type, name) => (Y.cat[type]?.items || []).find(n => gearKey(n.name) === gearKey(name));
    const heads = slotsNow().filter(s => s.type === "WeaponMining");
    heads.forEach((h, i) => { const want = fit.lasers[i]?.head; if (!want) return; const n = find("WeaponMining", want); if (n && h.editable) setSlots([h.key], n.uuid); else if (!n) missing.push(want); });
    const now = slotsNow();
    heads.forEach((h, i) => { const mods = (fit.lasers[i]?.mods || []).filter(Boolean); const slots = now.filter(s => s.group === h.group && s.type === "MiningModifier");
      mods.forEach((mn, j) => { const n = find("MiningModifier", mn); if (!n) return missing.push(mn); if (slots[j]){ if (n.uuid === slots[j].stock) delete lo.sel[slots[j].key]; else lo.sel[slots[j].key] = n.uuid; } }); });
  } finally { cfg.cur = prev; }
  if (save){ cfg.saved.push({id: Date.now().toString(36), name: `${sh.name} · from Regolith`, ship: sh.slug, shipName: sh.name, sel: lo.sel, at: Date.now()}); persist(); return {saved: true, missing, name: sh.name}; }
  cfg.cur = lo; persist(); App.switchTo("shipyard"); App.nav("build");
  return {missing, name: sh.name};
}

/* ---------------- views ---------------- */
function head(title, right = ""){
  return UIx.head("Shipyard", title, right);
}
/* Ship picker: search on top, then cards with the ship's own 3/4 render (or the wiki picture), like Item Finder's places. */
function packIds(){
  if (SHIPIDX === null && App.desktop){ SHIPIDX = false; fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : []).then(x => { SHIPIDX = x; rr(); }).catch(() => { SHIPIDX = []; }); }
  if (!packIds.set || packIds.src !== SHIPIDX){ packIds.src = SHIPIDX; packIds.set = new Set((SHIPIDX || []).map(x => x.id)); }
  return packIds.set;
}
const pickerOpen = () => UI.shipOpen || !!UI.shipQ.trim() || !L().ship;
function shipCard(s, ids, attr, isCur, note){
  const mc = s.cls && !ids.has(s.cls) ? s.cls.replace(/_Collector(_[A-Za-z]+)?$/i, "") : s.cls;   // a Wikelo special shows its base ship's model
  const own = mc && ids.has(mc), wiki = s.slug ? baseImg(s) : "", pic = wiki || (own ? m3url(`tex/ship.${mc}.34.webp`) : "");     // wiki art first, our render as the fallback
  const cur = attr ? isCur : L().ship === s.slug;
  const mk = typeof FX !== "undefined" ? FX.makerColor(s.cls || s.mfr) : "";   // the maker's HUD colour from the game's palette
  return `<button class="panel lcard sy-pcard ${cur ? "on" : ""} ${mk ? "mk" : ""}" ${mk ? `style="--mk:${mk}"` : ""} ${attr || `data-ship="${esc(s.slug)}"`}>
    <div class="sy-cimg ${wiki ? "wiki" : own ? "own" : ""}">${pic ? `<img src="${esc(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : `<span>⬡</span>`}${own ? `<i class="sy-c3d" title="3D model in this build">3D</i>` : ""}</div>
    <h4>${esc(s.name)}</h4>
    <div class="sy-cmeta"><span class="muted">${esc(s.mfr)}</span></div>
    <div class="tags">${s.ground ? `<span class="tag">Ground</span>` : s.size ? `<span class="tag acc">S${s.size}</span>` : ""}${s.career ? `<span class="tag">${esc(s.career)}</span>` : ""}${s.role && s.role !== s.career ? `<span class="tag">${esc(s.role)}</span>` : ""}</div>
    ${note ? `<div class="pl-nums"><span>${note}</span></div>` : s.cargo || s.crew ? `<div class="pl-nums">${s.crew ? `<span><b>${fmtNum(s.crew)}</b> crew</span>` : ""}${s.cargo ? `<span><b>${fmtNum(s.cargo)}</b> SCU</span>` : ""}</div>` : ""}</button>`;
}
/* Shipyard's ship cards for other modules (Ship Intel, Cargo planner): only ships in `allow` (pack id -> name), matched to
   the wiki list by game class name; a pack ship the wiki doesn't list still gets a plain card.
   grid({q, cur, allow: Map, attr: "data-xxpick", max, note: id -> text}) -> HTML; the click handler reads el.dataset */
window.ShipCards = (() => {
  const ST = {}, REG = {};
  const st = k => ST[k] || (ST[k] = {q: "", open: false, kind: "all", size: 0, mfr: "", more: 48});
  function list(allow){
    const lc = new Map([...allow.keys()].map(id => [id.toLowerCase(), id])), seen = new Set(), L = [];
    for (const s of Y.ships || []){ const id = lc.get((s.cls || "").toLowerCase()); if (!id || seen.has(id)) continue; seen.add(id); L.push(Object.assign({}, s, {pid: id})); }
    for (const [id, name] of allow) if (!seen.has(id)) L.push({pid: id, cls: id, name: (typeof name === "string" && name) || id.split("_").slice(1).join(" "), mfr: "", career: "", role: "", size: 0, ground: false});
    return L;
  }
  function grid({q = "", cur = "", allow, attr, max = 48, note, kind = "all", size = 0, mfr = ""}){
    const ids = packIds(), w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const res = list(allow).filter(s => w.every(x => (s.name + " " + s.mfr + " " + s.pid + " " + (s.career || "") + " " + (s.role || "")).toLowerCase().includes(x))
      && (kind === "all" || (kind === "ground") === !!s.ground) && (!size || (!s.ground && s.size === size)) && (!mfr || s.mfr === mfr)).sort((a, b) => a.name.localeCompare(b.name));
    if (!res.length) return {n: 0, html: `<div class="muted" style="padding:14px 2px">No ship matches${q ? ` “${esc(q)}”` : ""}.</div>`};
    return {n: res.length, html: `<div class="lgrid sy-grid">${res.slice(0, max).map(s => shipCard(s, ids, `${attr}="${esc(s.pid)}"`, s.pid === cur, note && note(s.pid))).join("")}</div>`
      + (res.length > max ? `<div style="text-align:center;margin-top:12px"><button class="btn ghost" data-scmore>Show ${Math.min(48, res.length - max)} more</button></div>` : "")};
  }
  /* Shipyard's search bar + filters + cards for another module: picker(key, {cur, curName, allow: Map id->name, note, onPick, placeholder}) */
  function picker(key, o){
    const S = st(key); REG[key] = o; if (App.desktop){ loadShips(); packIds(); }
    let body = "";
    if (S.open){
      if (!Y.ships && !Y.shipsErr) body = UIx.loading("Loading ships…");
      else {
        const L = list(o.allow), mfrs = [...new Set(L.map(s => s.mfr).filter(Boolean))].sort();
        const g = grid({q: S.q, cur: o.cur, allow: o.allow, attr: "data-scpick", max: S.more, note: o.note, kind: S.kind, size: S.size, mfr: S.mfr});
        const chip = (k, v, label, on) => `<button class="${on ? "on" : ""}" data-scf="${k}:${v}">${label}</button>`;
        body = `<div class="sy-filt">
          <div class="seg">${chip("kind", "all", "All", S.kind === "all")}${chip("kind", "space", "Ships", S.kind === "space")}${chip("kind", "ground", "Ground", S.kind === "ground")}</div>
          <div class="seg">${chip("size", 0, "Any size", !S.size)}${[1, 2, 3, 4, 5, 6].map(n => chip("size", n, "S" + n, S.size === n)).join("")}</div>
          <select class="inp" data-scmfr><option value="">Every maker</option>${mfrs.map(m => `<option ${m === S.mfr ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
          <span class="muted">${g.n} of ${L.length}</span>
          ${o.curName ? `<button class="btn ghost sm" data-scclose style="margin-left:auto">Back to ${esc(o.curName)}</button>` : ""}</div>` + g.html;
      }
    }
    return `<div class="sy-pick sc-pick ${S.open ? "open" : ""}" data-scp="${esc(key)}"><input class="inp" placeholder="${esc(o.placeholder || "Search ships and vehicles  ( / )")}" value="${esc(S.q)}" data-scq data-fkey="scq-${esc(key)}" autocomplete="off">${body}</div>`;
  }
  const keyOf = el => el?.closest?.("[data-scp]")?.dataset.scp;
  const close = k => { const S = st(k); S.open = false; S.q = ""; S.more = 48; };
  const rerender = debounce(k => { App.render(); const i = document.querySelector(`[data-scp="${CSS.escape(k)}"] [data-scq]`); if (i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 120);
  let quiet = 0;                                       // after a pick the re-render restores focus to the bar: don't reopen it
  function choose(k, id){ close(k); quiet = Date.now(); document.activeElement?.blur?.(); REG[k]?.onPick?.(id); App.render(); }
  document.addEventListener("click", e => {
    const k = keyOf(e.target); if (!k) return; const S = st(k), t = e.target; let el;
    if ((el = t.closest("[data-scpick]"))){ e.stopPropagation(); return choose(k, el.dataset.scpick); }
    if ((el = t.closest("[data-scf]"))){ e.stopPropagation(); const [a, v] = el.dataset.scf.split(":"); if (a === "kind"){ S.kind = v; if (v === "ground") S.size = 0; } else S.size = +v; S.more = 48; return App.render(); }
    if (t.closest("[data-scmore]")){ e.stopPropagation(); S.more += 48; return App.render(); }
    if (t.closest("[data-scclose]")){ e.stopPropagation(); close(k); quiet = Date.now(); return App.render(); }
  }, true);
  document.addEventListener("input", e => { const k = e.target.dataset?.scq !== undefined && keyOf(e.target); if (!k) return; const S = st(k); S.q = e.target.value; S.open = true; S.more = 48; rerender(k); });
  document.addEventListener("change", e => { const k = e.target.dataset?.scmfr !== undefined && keyOf(e.target); if (!k) return; st(k).mfr = e.target.value; App.render(); });
  document.addEventListener("focusin", e => { const k = e.target.dataset?.scq !== undefined && keyOf(e.target); if (!k || st(k).open || Date.now() - quiet < 600) return; st(k).open = true; rerender(k); });
  document.addEventListener("keydown", e => { const k = e.target.dataset?.scq !== undefined && keyOf(e.target); if (!k) return;
    if (e.key === "Enter"){ const c = document.querySelector(`[data-scp="${CSS.escape(k)}"] [data-scpick]`); if (c) choose(k, c.dataset.scpick); }
    if (e.key === "Escape"){ close(k); quiet = Date.now(); e.target.blur(); App.render(); } });
  document.addEventListener("mousedown", e => { for (const k in ST){ const S = ST[k]; if (S.open && !S.q.trim() && !e.target.closest(`[data-scp="${CSS.escape(k)}"], .side, .nav, header`)){ close(k); App.render(); } } });
  return {picker, isOpen: k => st(k).open, open(k){ st(k).open = true; App.render(); setTimeout(() => document.querySelector(`[data-scp="${CSS.escape(k)}"] [data-scq]`)?.focus(), 0); },
    need(){ if (App.desktop){ loadShips(); packIds(); } }, ready: () => !!Y.ships || !!Y.shipsErr,
    grid: o => grid(o).html};
})();
function shipPicker(){
  const q = UI.shipQ.trim().toLowerCase(), open = pickerOpen();
  const cur = L().ship && ship();
  let body = "";
  if (open){
    if (!Y.ships) body = Y.shipsErr ? `<div class="note-box bad">${esc(Y.shipsErr)}</div>` : UIx.loading("Loading ships…");
    else {
      const ids = packIds();
      const mfrs = [...new Set(Y.ships.map(s => s.mfr).filter(Boolean))].sort();
      let res = Y.ships.filter(s => (!q || s.name.toLowerCase().includes(q) || s.mfr.toLowerCase().includes(q) || s.code.toLowerCase() === q || (s.career || "").toLowerCase().includes(q) || (s.role || "").toLowerCase().includes(q))
        && (UI.shipKind === "all" || (UI.shipKind === "ground") === s.ground)
        && (!UI.shipSize || (!s.ground && s.size === UI.shipSize))
        && (!UI.shipMfr || s.mfr === UI.shipMfr));
      const chip = (k, v, label, on) => `<button class="${on ? "on" : ""}" data-syf="${k}:${v}">${label}</button>`;
      body = `<div class="sy-filt">
          <div class="seg">${chip("kind", "all", "All", UI.shipKind === "all")}${chip("kind", "space", "Ships", UI.shipKind === "space")}${chip("kind", "ground", "Ground", UI.shipKind === "ground")}</div>
          <div class="seg">${chip("size", 0, "Any size", !UI.shipSize)}${[1, 2, 3, 4, 5, 6].map(n => chip("size", n, "S" + n, UI.shipSize === n)).join("")}</div>
          <select class="inp" data-symfr><option value="">Every maker</option>${mfrs.map(m => `<option ${m === UI.shipMfr ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
          <span class="muted">${res.length} of ${Y.ships.length}</span>
          ${cur ? `<button class="btn ghost sm" data-syclose style="margin-left:auto">Back to ${esc(cur.name)}</button>` : `<button class="btn ghost sm" data-act="import" style="margin-left:auto">Load a share code</button>`}</div>`
        + (res.length ? `<div class="lgrid sy-grid">${res.slice(0, UI.shipMore).map(s => shipCard(s, ids)).join("")}</div>`
          + (res.length > UI.shipMore ? `<div style="text-align:center;margin-top:12px"><button class="btn ghost" data-symore>Show ${Math.min(60, res.length - UI.shipMore)} more</button></div>` : "")
          : `<div class="muted" style="padding:14px 2px">No ship matches${q ? ` “${esc(UI.shipQ)}”` : ""}.</div>`);
    }
  }
  return `<div class="sy-pick ${open ? "open" : ""}"><input class="inp" placeholder="Search ships and vehicles  ( / )" value="${esc(UI.shipQ)}" data-shipq data-fkey="shipq" autocomplete="off">${body}</div>`;
}
function needDesktop(title){ return App.desktop ? "" : head(title) + UIx.empty("⬡", "Needs the desktop app", ""); }


/* ---------------- ship model: hero pictures + live 3D (web/js/m3d/viewer.js createShipViewer) ----------------
   Built from the game files (m3d-proto ship_tree.py / build_ship_pack.py): 3/4, top and underside renders, and the
   hull with its fitted mounts, guns and missiles placed on the game's hardpoints. Numbered pins mark the weapon
   hardpoints and link to the loadout cards below; a swapped gun or missile without a model yet is left off the model. */
/* Interior button: Interior (load, after a warning) → Loading interior… → on / off; hidden when the ship has none */
function intButton(){
  const v = SM.viewer; if (!v || !v.loadInterior) return "";
  const st = v.interiorState;
  if (st === "empty") return "";
  if (st === "loading") return `<button class="btn sm ghost" disabled title="Reading the rooms and fittings from your game files">Loading interior…</button>`;
  return `<button class="btn sm ${v.interior?.on ? "" : "ghost"}" data-syint title="The ship's rooms and fittings, from your game files">Interior</button>`;
}
const SM = {doc: {}, asked: {}, view: "34", host: null, viewer: null, viewerFor: "", loading: false, err: "", sys: false, pin: "", paints: {}, paintAsked: {}};
/* paints (build_paint_pack.py): item/paints.<id>.json.gz, a 3/4 picture each (tex/paint.<id>.<tag>.webp); the pick is kept per ship */
function paintsOf(id){
  if (!SM.paintAsked[id]){ SM.paintAsked[id] = true;
    fetch(m3url(`item/paints.${id}.json.gz`)).then(r => r.ok ? r.json() : []).then(x => { SM.paints[id] = x || []; rr(); }).catch(() => { SM.paints[id] = []; }); }
  return SM.paints[id] || [];
}
const paintPick = id => (cfg.paint || {})[id] || "";
const paintObj = id => paintsOf(id).find(p => p.tag === paintPick(id)) || null;
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
let SHIPIDX = null;
function modelId(S){
  if (!App.desktop) return "";
  if (S.cls && SM.doc[S.cls] !== undefined) return SM.doc[S.cls] ? S.cls : "";
  if (SHIPIDX === null){ SHIPIDX = false; fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : []).then(x => { SHIPIDX = x; rr(); }).catch(() => { SHIPIDX = []; }); return ""; }
  let ids = (SHIPIDX || []).filter(x => x.id === S.cls || (!S.cls && x.name && (S.name || "").toLowerCase() === x.name.toLowerCase()));
  // (12-26) a Wikelo special without a model of its own: the base ship's (same hull; RSI_Zeus_CL_Collector_Indust → RSI_Zeus_CL)
  if (!ids.length && /_Collector(_[A-Za-z]+)?$/i.test(S.cls || "")){ const base = S.cls.replace(/_Collector(_[A-Za-z]+)?$/i, ""); ids = (SHIPIDX || []).filter(x => x.id === base); }
  const id = ids[0]?.id || ""; if (!id) return "";
  if (SM.doc[id] === undefined && !SM.asked[id]){ SM.asked[id] = true;
    import("/js/m3d/viewer.js").then(m => m.getShip(id)).then(d => { SM.doc[id] = d || null; rr(); }).catch(() => { SM.doc[id] = null; }); }
  return SM.doc[id] ? id : "";
}
const pinList = id => { const d = SM.doc[id]; if (!d) return [];
  const order = {gun: 0, turret: 0, missile: 1, shield: 2, power: 3, cooler: 4, quantum: 5, radar: 6, cm: 7};
  return (d.ship.hardpoints || []).slice().sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.pos[0] - b.pos[0]); };
function pinMin(gr){
  const S = ship(); const id = S && modelId(S); if (!id) return 1e9;
  const ports = gr.port ? [gr.port] : gr.slots.map(s => s.port).filter(Boolean);
  const i = pinList(id).findIndex(h => ports.some(p => p && p.toLowerCase() === h.name.toLowerCase()));
  return i < 0 ? 1e9 : i;
}
function pinNo(gr){
  const S = ship(); const id = S && modelId(S); if (!id) return "";
  const ports = gr.port ? [gr.port] : gr.slots.map(s => s.port).filter(Boolean);
  const nums = pinList(id).map((h, i) => ports.some(p => p && p.toLowerCase() === h.name.toLowerCase()) ? i + 1 : 0).filter(Boolean);
  return nums.map(n => `<span class="sy-pinno">${n}</span>`).join("");
}
/* weapon models and pictures (build_wpn_pack.py): wiki item uuid -> [CLASS, kind] */
let WIX = null;
function wIdx(){ if (WIX === null && App.desktop){ WIX = {}; fetch(m3url("item/weapons.json.gz")).then(r => r.ok ? r.json() : {}).then(x => { WIX = x; rr(); }).catch(() => {}); } return WIX || {}; }
const wThumb = (uuid, cls = "sy-wthumb") => { const e = uuid && wIdx()[String(uuid).toLowerCase()]; return e ? `<img class="${cls}" src="${m3url(`tex/wpn.${e[0]}.webp`)}" alt="" loading="lazy" onerror="this.remove()">` : ""; };
/* (12-25) component pictures, the same ones Armory's component viewer shows: wiki item uuid -> [CLASS, kind] */
let CIX = null;
function cIdx(){ if (CIX === null && App.desktop){ CIX = {}; fetch(m3url("item/components.json.gz")).then(r => r.ok ? r.json() : {}).then(x => { CIX = x; rr(); }).catch(() => {}); } return CIX || {}; }
const cThumb = (uuid, cls = "sy-wthumb") => { const e = uuid && cIdx()[String(uuid).toLowerCase()]; return e ? `<img class="${cls}" src="${m3url(`tex/cmp.${e[0]}.webp`)}" alt="" loading="lazy" onerror="this.remove()">` : ""; };
const PIC_W = /^(WeaponGun|Missile|MissileLauncher)$/, PIC_C = /^(Shield|PowerPlant|Cooler|QuantumDrive|JumpDrive|Radar)$/;
const partPic = (type, uuid, cls) => PIC_W.test(type) ? wThumb(uuid, cls) : PIC_C.test(type) ? cThumb(uuid, cls) : "";
/* swapped weapons to draw on the model, each where its stock part sat (viewer.setSwaps) */
function swapList(){
  const S = ship(), out = []; if (!S) return out;
  const now = slotsNow();
  for (const gr of S.groups){
    if (!gr.port) continue;
    if (gr.type === "WeaponGun") for (const sl of gr.slots){
      if (!changed(sl) || !curOf(sl)) continue;
      out.push({uuid: curOf(sl), path: sl.pname && sl.pname.toLowerCase() !== gr.port.toLowerCase() ? gr.port + "/" + sl.pname : gr.port});
    }
    if (gr.type === "Missile"){
      const ms = now.filter(s => s.group === gr.key && s.type === "Missile");
      if (gr.rack && changed(gr.rack)){
        const ru = curOf(gr.rack); if (!ru) continue;
        out.push({uuid: ru, path: gr.port});
        ms.forEach((sl, i) => { const u = curOf(sl); if (u) out.push({uuid: u, rack: {path: gr.port, uuid: ru}, tube: sl.virtual ? +sl.key.split("#").pop() : i}); });
      } else if (ms.some(changed)) ms.forEach((sl, i) => { const u = curOf(sl); if (!u) return;
        out.push(sl.pname ? {uuid: u, path: gr.port + "/" + sl.pname} : {uuid: u, rack: {path: gr.port}, tube: i}); });
    }
  }
  return out;
}
/* parts to leave off the model: anything swapped away from stock (the new part is drawn by setSwaps when it has a model) */
function hiddenPaths(){
  const S = ship(), out = []; if (!S) return out;
  const parts = SM.doc[modelId(S)]?.parts || [];
  for (const gr of S.groups){
    if (!gr.port) continue;
    const P = gr.port, kids = parts.some(x => x.path.startsWith(P + "/"));
    if (gr.type === "WeaponGun" && gr.slots.some(changed)) out.push(kids ? P + "/" : P);
    if (gr.type === "Missile"){
      if (gr.rack && changed(gr.rack)) out.push(P);
      else if (slotsNow().some(s => s.group === gr.key && s.type === "Missile" && changed(s))) out.push(P + "/");
    }
  }
  return out;
}
function shipHero(S){
  const id = modelId(S); if (!id) return "";
  const v = SM.view, is3 = v === "3d";
  if (is3) setTimeout(() => mountShip(id), 0);
  else if (SM.viewer){ SM.viewer.dispose(); SM.viewer = null; SM.viewerFor = ""; }
  const pp = paintObj(id), pics = k => (pp && paintPic(id, pp, k)) || m3url(`tex/ship.${id}.${k}.webp`);
  const thumbs = [["34", "3/4"], ["top", "Top"], ["under", "Underside"]].map(([k, l]) => `<button class="sy-thumb ${v === k ? "on" : ""}" data-syview="${k}"><img src="${pics(k)}" alt="" onerror="this.src='${m3url(`tex/ship.${id}.${k}.webp`)}'"><span>${l}</span></button>`).join("")
    + `<button class="sy-thumb sy-thumb3d ${is3 ? "on" : ""}" data-syview="3d"><b>3D</b><span>Live model</span></button>`;
  const pins = pinList(id), cur = slotsNow();
  const nameAt = h => { const gr = S.groups.find(g => (g.port || "").toLowerCase() === h.name.toLowerCase()) || S.groups.find(g => g.slots.some(s => (s.port || "").toLowerCase() === h.name.toLowerCase()));
    if (!gr) return h.item || "—";
    const sl = gr.type === "Missile" ? cur.filter(s => s.group === gr.key && s.type === "Missile") : gr.slots.filter(s => !s.port || s.port.toLowerCase() === h.name.toLowerCase());
    const names = [...new Set(sl.map(s => item(curOf(s))?.name).filter(Boolean))]; return names.join(", ") || "Empty"; };
  const legend = pins.map((h, i) => (h.kind === "gun" || h.kind === "missile" || h.kind === "turret" || SM.sys) ? `<div class="sy-leg ${SM.pin === h.name ? "on" : ""}" data-sypin="${esc(h.name)}"><span class="sy-pinno k-${h.kind}">${i + 1}</span><span>${esc(prettyPort({name: h.name}))}</span><b>${esc(nameAt(h))}</b></div>` : "").join("");
  return `<div class="sy-hero">
    <div class="sy-stage ${is3 ? "is3d" : ""}" id="syStage">${is3 ? `${SM.err ? `<div class="note-box bad">${esc(SM.err)}</div>` : ""}<span class="of-3dbusy ${SM.viewer ? "" : "on"}"><span class="spin"></span></span>
        <div class="of-3dhelp">Drag to turn · scroll to zoom · right-drag to move · numbers are hardpoints</div>
        <div class="sy-3dbar"><button class="btn sm ghost" data-sycam="34">3/4</button><button class="btn sm ghost" data-sycam="top">Top</button><button class="btn sm ghost" data-sycam="under">Under</button><button class="btn sm ghost" data-sycam="side">Side</button><button class="btn sm ghost" data-sycam="front">Front</button>${SM.viewer?.anim ? `<button class="btn sm ${SM.viewer.anim.deployed ? "ghost" : ""}" data-syfold title="Play the game's own animation">${SM.viewer.anim.labels[SM.viewer.anim.deployed ? 0 : 1]}</button>` : ""}${SM.viewer?.gear ? `<button class="btn sm ${SM.viewer.gear.down ? "" : "ghost"}" data-sygear title="Play the game's landing gear animation">${SM.viewer.gear.labels[SM.viewer.gear.down ? 1 : 0]}</button>` : ""}${(SM.viewer?.openings || []).map(o => `<button class="btn sm ${o.open ? "" : "ghost"}" data-syopen="${o.id}" title="${o.id === "all" ? "Every door, ramp, lift and hatch, as the game's Open Exterior" : "Play the game's animation"}">${o.id === "all" && o.open ? "Close all" : esc(o.label)}</button>`).join("")}${intButton()}</div>${SM.intAsk && SM.viewer ? `<div class="sy-intask note-box"><b>Load the interior?</b><p>Every room and fitting is read in piece by piece. On large ships (Carrack, Polaris, Idris…) this can take several seconds, and turning the model may stutter while it streams in.</p><label class="muted"><input type="checkbox" data-syintnoask> Don't ask again</label><div class="sy-intask-b"><button class="btn sm" data-syintgo>Load interior</button><button class="btn sm ghost" data-syintno>Cancel</button></div></div>` : ""}`
      : `<img src="${pics(v)}" alt="" onerror="this.src='${m3url(`tex/ship.${id}.${v}.webp`)}'">`}</div>
    <div class="sy-heroside">${paintsOf(id).length ? `<label class="sy-paint"><span class="lbl">Paint</span><select class="inp" data-sypaint="${esc(id)}"><option value="">Stock</option>${paintsOf(id).map(p => `<option value="${esc(p.tag)}" ${p.tag === paintPick(id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>` : ""}<div class="sy-thumbs">${thumbs}</div>
      <div class="sy-legend"><div class="lbl">Hardpoints <label class="sy-syschk"><input type="checkbox" data-sysys ${SM.sys ? "checked" : ""}> systems</label></div>${legend}</div>
      <div class="muted sy-heronote">Rendered from the game files. The pictures show the stock loadout; the 3D model shows your swapped guns, racks and missiles.</div></div></div>`;
}
/* the 3/4 picture of a paint is drawn from the 3D model the first time it's picked (no stored pictures: they cost ~100 MB),
   cropped to the ship at 16:10 like the stock pictures; kept for the session */
const PAINTPIC = {};
/* (12-25) all three pictures (3/4, top, underside) in the chosen paint, drawn like the stock ones (core.js ShipPics):
   the top and underside used to keep the stock paint */
function paintPic(id, p, view = "34"){
  const k = id + "|" + p.tag, x = PAINTPIC[k];
  if (x && x !== "busy") return x[view] || "";
  if (!x){ PAINTPIC[k] = "busy"; drawPaintPic(id, p, k); }
  return "";
}
async function drawPaintPic(id, p, k){
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-20000px;top:0;width:1600px;height:1000px;pointer-events:none;opacity:0";
  document.body.appendChild(host);
  let v = null;
  try {
    const mod = await import("/js/m3d/viewer.js");
    v = await mod.createShipViewer(host, id, {snap: true, pins: false});
    await v.setPaint?.(p);
    const out = {};
    for (const view of ["34", "top", "under"]){
      v.setView?.(view); await new Promise(r => setTimeout(r, 200));
      const img = new Image(); img.src = v.snapshot(); await img.decode();
      const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
      const g = c.getContext("2d"); g.drawImage(img, 0, 0);
      const a = g.getImageData(0, 0, c.width, c.height).data; let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) if (a[(y * c.width + x) * 4 + 3] > 8){ if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) continue;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, w = Math.max(x1 - x0, (y1 - y0) * 1.6) * 1.08, h = w / 1.6;
      const o = document.createElement("canvas"); o.width = 1200; o.height = 750;
      o.getContext("2d").drawImage(c, cx - w / 2, cy - h / 2, w, h, 0, 0, 1200, 750);
      out[view] = o.toDataURL("image/webp", 0.9);
    }
    if (!out["34"]) throw new Error("empty render");
    PAINTPIC[k] = out;
  } catch(e){ PAINTPIC[k] = {}; }   // the stock pictures show
  try { v?.dispose(); } catch {}
  host.remove(); rr();
}
async function mountShip(id){
  const slot = document.getElementById("syStage"); if (!slot) return;
  if (!SM.host){ SM.host = document.createElement("div"); SM.host.className = "m3d-host"; }
  if (SM.host.parentNode !== slot) slot.prepend(SM.host);
  if (SM.viewer && SM.viewerFor !== id){ SM.viewer.dispose(); SM.viewer = null; }
  if (!SM.viewer && !SM.loading){
    SM.loading = true; SM.err = "";
    try {
      const mod = await import("/js/m3d/viewer.js");
      const v = await mod.createShipViewer(SM.host, id, {systems: SM.sys, onPin: name => focusPin(name), onInterior: () => rr()});
      /* left the page, closed the 3D view or picked another ship while it loaded: drop it (stress test 12-20) */
      const cur = ship();
      if (!here() || SM.view !== "3d" || !cur || modelId(cur) !== id){ v.dispose(); SM.loading = false; return here() && rr(); }
      SM.viewer = v; SM.viewerFor = id; SM.viewerPaint = ""; SM.intAsk = false;
    } catch(e){ SM.err = e.message || String(e); }
    SM.loading = false; slot.querySelector(".of-3dbusy")?.classList.remove("on");
    if (SM.err) return rr();
    if (SM.viewer?.anim || SM.viewer?.gear || SM.viewer?.openings) setTimeout(rr, 0);   // show the Fold up / Unfold, landing gear and door buttons
  }
  SM.viewer?.setHidden(hiddenPaths()); SM.viewer?.setSwaps?.(swapList());
  if (SM.viewer && SM.viewerPaint !== paintPick(id)){ SM.viewerPaint = paintPick(id); SM.viewer.setPaint?.(paintObj(id)); } SM.viewer?.setPins(true, SM.sys); SM.viewer?.highlight(SM.pin);
}
function focusPin(name){
  SM.pin = name; SM.viewer?.highlight(name);
  document.querySelectorAll(".sy-leg").forEach(el => el.classList.toggle("on", el.dataset.sypin === name));
  const S = ship(); const gr = S?.groups.find(g => (g.port || "").toLowerCase() === name.toLowerCase()) || S?.groups.find(g => g.slots.some(s => (s.port || "").toLowerCase() === name.toLowerCase()));
  const card = gr && [...document.querySelectorAll(".sy-group")].find(el => el.dataset.gport === gr.port && (gr.port || el.querySelector(`[data-swap]`)));
  const el = card || (gr && document.querySelector(`.sy-group [data-swap*="${CSS.escape(gr.slots[0]?.key || "")}"]`)?.closest(".sy-group"));
  if (el){ el.scrollIntoView({behavior: "smooth", block: "center"}); el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
}

function viewBuild(){
  const nd = needDesktop("Loadout"); if (nd) return nd;
  loadShips();
  const S = ship();
  if (L().ship && !S && !Y.vehErr) loadShip(L().ship);
  let h = head("Loadout", S ? `<button class="btn ghost sm" data-act="save">Save to hangar</button><button class="btn ghost sm" data-act="share">Share code</button><button class="btn ghost sm" data-act="reset" ${Object.keys(L().sel).length ? "" : "disabled"}>Reset loadout</button>` : "");
  h += shipPicker();
  if (pickerOpen()) return h;
  if (Y.vehErr) return h + UIx.empty("⚠", "Couldn't load that ship", esc(Y.vehErr), `<button class="btn" data-act="retryShip">Try again</button>`);
  if (!S) return h + UIx.loading("Loading the ship's loadout…");
  const t = totals();
  const nChanged = slotsNow().filter(changed).length;
  const pending = CATS.filter(c => Y.cat[c]?.loading);
  h += `<div class="sy-ship"><div class="sy-img">${S.img ? `<img src="${esc(S.img)}" alt="" referrerpolicy="no-referrer">` : `<span>⬡</span>`}</div>
    <div class="sy-ship-info"><div class="muted">${esc(S.mfr)}</div><h2>${esc(S.name)}</h2>
      <div class="tags">${S.size ? `<span class="tag acc">S${S.size}</span>` : ""}${S.career ? `<span class="tag">${esc(S.career)}</span>` : ""}${S.role ? `<span class="tag">${esc(S.role)}</span>` : ""}${S.cargo ? `<span class="tag">${fmtNum(S.cargo)} SCU</span>` : ""}${S.face ? `<span class="tag">${esc(S.face)} shields</span>` : ""}</div>
      <div class="muted" style="font-size:12px;margin-top:8px">${nChanged ? `${nChanged} part${nChanged > 1 ? "s" : ""} changed from stock` : "Stock loadout"}${buildNote(S)}${pending.length ? ` · <span class="spin"></span> loading ${pending.map(c => T[c].label.toLowerCase()).join(", ")}…` : ""}</div></div>
    <div class="sy-ship-act"><div class="sy-tocart"><button class="btn" data-act="toCart" ${nChanged ? "" : "disabled"}>Add swapped parts to cart</button>${UIx.help("Adds every part you swapped in. The cart then finds the fewest shops to buy them from.")}</div></div></div>`;
  h += shipHero(S);      // model box (renders, live 3D, hardpoints) between the ship bar and the stats
  const R = pCalc(S);
  // (12-25) Power systems, Ship stats, Mining, Armament & systems: cards flow into more columns as the window widens (no stretching)
  h += `<div class="sy-sec"><h3>Power systems</h3><div class="sy-cards sy-flow sy-pwrflow">${pSimCard(S, R)}${pBudgetCards(S, R)}</div></div>`;
  h += `<div class="sy-sec"><h3>Ship stats</h3><div class="sy-cards sy-flow">${statDamage(S, t)}${statHull(S)}${statDefense(S, R)}${statQuantum(S, t)}${statFlight(S, R)}</div></div>`;
  const mg = S.groups.filter(gr => gr.type === "MiningModifier"), pods = S.groups.filter(gr => gr.type === "Container");
  if (mg.length) h += `<div class="sy-sec"><h3>Mining <button class="btn ghost sm" data-act="toRegolith" style="margin-left:10px">Test in Regolith's crack calculator →</button></h3>
    <section class="sy-col cat-mine"><div class="sy-masonry">${mg.map(groupCard).join("")}${pods.map(groupCard).join("")}</div></section></div>`;
  const arm = S.groups.filter(gr => gr.type === "WeaponGun" || gr.type === "Missile")
    .map((gr, i) => [pinMin(gr), i, gr]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);      // hardpoint 1, 2, 3… (unpinned last, wiki order)
  const sys = COMP.map(c => S.groups.find(gr => gr.type === c)).filter(Boolean);
  const showArm = arm.length || !mg.length;
  h += `<div class="sy-sec"><h3>Armament & systems</h3></div><div class="sy-lo ${showArm ? "" : "one"}">
    ${showArm ? `<section class="sy-col cat-gun"><div class="sy-colh"><span class="ic">${T.WeaponGun.g}</span><h3>Armament${UIx.help("Mounts, turrets and missile racks show as fitted. You can swap the guns and missiles in them.")}</h3>
      <span class="sy-colsum">${t.guns ? `<span><b>${k(t.dps)}</b> DPS</span><span><b>${k(t.alpha)}</b> alpha</span>` : ""}${t.missiles ? `<span><b>${k(t.mDmg)}</b> missile dmg</span>` : ""}</span></div>
      <div class="sy-masonry">${arm.map(groupCard).join("") || `<p class="muted">No weapon hardpoints.</p>`}</div></section>` : ""}
    <section class="sy-col cat-sys"><div class="sy-colh"><span class="ic">${syIcon("cog", "◈")}</span><h3>Systems</h3>
      <span class="sy-colsum"><span><b>${k(R.shHp || t.shHp)}</b> shield HP</span><span><b>${R.used}</b> / ${R.M.gen} pips</span></span></div>
      <div class="sy-masonry">${sys.map(groupCard).join("")}${mg.length ? "" : pods.map(groupCard).join("")}</div></section></div>`;
  return h;
}
/* ---------------- power systems (12-25 rebuild) ----------------
   The game's own numbers for every fitted part (the ship-parts piece of the item database: /api/gamedata?name=shipparts,
   internal/live/components.go), worked the way claude/power-model-2026-12-25.md sets out:
   - each part has its pips at full power (pw) and a minimum when on (pmin): the darker block
   - output and signature step down with fewer pips: the part's own power steps (rng: low / medium / high)
   - EM = part EM x pips/full x step, plus the power plant's EM x pips in use / pips made
   - coolant made = cooler coolant x pips/full x step; coolant needed = parts that need it (pips x step) + pips in use
   - IR = cooler IR x its pips/full x step x how much of the coolant is needed
   - aim assist = radar min + (max - min) x pips/full
   Locked by the mode: SCM turns quantum off, NAV turns shields and weapons off. A system turned off by its icon comes
   back on when one of its blocks is clicked. Pip changes redraw only the power and stat cards (not the 3D model). */
const PCOLS = [["WeaponGun", "Weapons", "weapons"], ["FlightController", "Thrusters", "thrusters"], ["Shield", "Shields", "shields"], ["QuantumDrive", "Quantum", "quantum"],
  ["WeaponMining", "Mining", "mining"], ["Radar", "Radar", "radar"], ["LifeSupportGenerator", "Life support", "life"], ["Cooler", "Coolers", "cooler"]];
const PFILL = {scm: ["WeaponGun", "Shield", "WeaponMining", "Radar", "Cooler", "FlightController", "LifeSupportGenerator"],
  nav: ["QuantumDrive", "FlightController", "Radar", "Cooler", "LifeSupportGenerator", "WeaponMining"]};
const gi = (key, cls = "") => `<i class="gix ${cls}">${window.GI?.[key] || ""}</i>`;
const gp = n => n ? ItemDB.part(n.cn) : null;
/* a part's game numbers, or the Wiki's when the database isn't there (no game found) */
function pPart(n, key){
  const g = gp(n);
  if (g) return {n, g, key, pw: +g.pw || 0, min: g.pw ? Math.max(g.pmin > 0 ? 1 : 0, Math.round(g.pw * (g.pmin || 0))) : 0, rng: g.rng || [[0, 1], [0, 1], [0, 1]],
    em: g.em || 0, ir: g.ir || 0, cool: g.cool || 0, dcool: !!g.dcool, aim: g.aim || null};
  const pw = Math.round(n.pMax || 0);
  return {n, g: null, key, pw, min: Math.min(pw, Math.max(1, Math.round(n.pMin || 0))), rng: [[0, 1], [0, 1], [0, 1]], em: n.em || 0, ir: n.ir || 0, cool: n.cGen || 0, dcool: true, aim: n.rAim ? [n.rAim, n.rAim] : null};
}
const pStep = (pt, p) => { if (p <= 0) return 0; let mod = 0; for (const [st, md] of pt.rng) if (p >= st) mod = md; return mod || pt.rng[0][1] || 1; };
function pModel(S){
  const now = slotsNow(), fitted = type => now.filter(sl => sl.type === type).map(sl => item(curOf(sl))).filter(Boolean);
  const fixed = type => (S.fixed || []).filter(f => f.type === type).map(f => ({cn: f.cn, name: f.name, pMax: 0}));
  const cols = [];
  for (const [key, label, ico] of PCOLS){
    let parts;
    if (key === "FlightController" || key === "LifeSupportGenerator") parts = fixed(key).map(n => pPart(n, key)).filter(pt => pt.pw > 0);
    else parts = fitted(key).map(n => pPart(n, key)).filter(pt => pt.pw > 0);
    if (!parts.length) continue;
    let cells = [];
    if (key === "WeaponGun"){   // guns share the weapons pool: as many pips as they draw (rounded up), the rest of the pool shown greyed
      const draw = parts.reduce((a, pt) => a + pt.pw, 0), use = Math.max(1, Math.ceil(draw - 1e-6)), pool = Math.max(use, +S.pools?.WeaponGun?.size > 0 ? +S.pools.WeaponGun.size : use);
      cells = Array.from({length: pool}, (_, i) => ({size: 1, dis: i >= use}));
      cols.push({key, label, ico, parts, cells, max: use, min: 1, draw});
      continue;
    }
    parts.forEach((pt, i) => { if (pt.min > 0) cells.push({size: pt.min, part: i, min: true}); });
    const left = parts.map(pt => pt.pw - pt.min);
    for (let more = true; more;){ more = false; parts.forEach((pt, i) => { if (left[i] > 0){ cells.push({size: 1, part: i}); left[i]--; more = true; } }); }   // the rest one pip at a time, spread across the parts
    const allMin = parts.reduce((a, pt) => a + pt.min, 0);
    cols.push({key, label, ico, parts, cells, max: parts.reduce((a, pt) => a + pt.pw, 0), min: key === "Cooler" || key === "Shield" ? allMin : cells[0]?.size || 0});
  }
  const plants = fitted("PowerPlant").map(n => ({n, g: gp(n)}));
  const gen = Math.round(plants.reduce((a, x) => a + (x.g?.gen ?? x.n.pGen ?? 0), 0) || S.power?.generation_segments || 0);
  return {cols, plants, gen};
}
/* the column's pips rounded down to a block edge */
const pEdge = (c, n) => { let acc = 0; for (const cell of c.cells){ if (cell.dis) break; if (acc + cell.size > n) break; acc += cell.size; } return acc; };
function pState(M){
  const st = L().pips || (L().pips = {mode: "scm", set: null, off: {}});
  st.off = st.off || {};
  const locked = key => (st.mode === "scm" && key === "QuantumDrive") || (st.mode === "nav" && (key === "Shield" || key === "WeaponGun"));
  const off = key => locked(key) || !!st.off[key];
  const set = {};
  if (st.set) for (const c of M.cols) set[c.key] = off(c.key) ? 0 : Math.max(c.min, pEdge(c, st.set[c.key] ?? c.min));
  else {   // Auto: every system on at its minimum, then one block at a time: coolers while cooling is over 100%, else the mode's priority
    let left = M.gen;
    for (const c of M.cols){ set[c.key] = off(c.key) ? 0 : c.min; left -= set[c.key]; }
    const nextEdge = c => { let acc = 0; for (const cell of c.cells){ if (cell.dis) return null; acc += cell.size; if (acc > set[c.key]) return acc; } return null; };
    const grow = key => { const c = M.cols.find(x => x.key === key); if (!c || off(key)) return false; const to = nextEdge(c); if (to == null || to - set[key] > left) return false; left -= to - set[key]; set[key] = to; return true; };
    for (let guard = 0; left > 0 && guard < 200; guard++){
      const e = pEval(M, set);
      if (e.coolNeed > e.coolMade && grow("Cooler")) continue;
      if (!(PFILL[st.mode] || PFILL.scm).some(key => { const c = M.cols.find(x => x.key === key); return c && set[key] < c.max && grow(key); })) break;
    }
  }
  let over = M.cols.reduce((a, c) => a + set[c.key], 0) - M.gen;   // never more than the plants make: trim the lowest priority first, then turn systems off
  const order = [...(PFILL[st.mode] || PFILL.scm)].reverse().concat(M.cols.map(c => c.key));
  for (const key of order){ if (over <= 0) break; const c = M.cols.find(x => x.key === key); if (!c || !set[key]) continue;
    const to = pEdge(c, Math.max(c.min, set[key] - over)); over -= set[key] - to; set[key] = to; }
  for (const key of order){ if (over <= 0) break; if (set[key]){ over -= set[key]; set[key] = 0; } }
  return {st, set, locked, off};
}
/* pips per part in a column: the lit blocks in order */
function pSplit(c, n){
  const per = c.parts.map(() => 0);
  if (c.key === "WeaponGun"){ const share = c.draw ? Math.min(1, n / c.draw) : 0; return c.parts.map(pt => pt.pw * share); }
  let acc = 0; for (const cell of c.cells){ if (acc + cell.size > n) break; acc += cell.size; per[cell.part] += cell.size; }
  return per;
}
/* coolant needed and made for a set of pips (Auto uses it to keep the coolers ahead) */
function pEval(M, set){
  let used = 0, need = 0, made = 0;
  for (const c of M.cols){ const n = set[c.key] || 0; used += n; const per = pSplit(c, n);
    c.parts.forEach((pt, i) => { const p = per[i], stp = c.key === "WeaponGun" ? (p > 0 ? 1 : 0) : pStep(pt, p); if (pt.dcool) need += p * stp; if (c.key === "Cooler") made += pt.cool * (pt.pw ? p / pt.pw : 0) * stp; }); }
  return {used, coolNeed: need + used, coolMade: made};
}
/* everything the power screen shows, from the model and the pips */
function pCalc(S){
  const M = pModel(S), PS = pState(M), r = {M, PS, used: 0, em: 0, coolMade: 0, coolNeed: 0, ir: 0, aim: null, aimMax: null, shRegen: 0, shHp: 0, shFrac: 0, by: {}, coolers: []};
  if (!M.cols.length || !M.gen) return r;
  let shPw = 0, shP = 0;
  const coolers = [];
  for (const c of M.cols){
    const n = PS.set[c.key] || 0; r.used += n;
    const per = pSplit(c, n);
    c.parts.forEach((pt, i) => {
      const p = per[i], frac = pt.pw ? p / pt.pw : 0, stp = c.key === "WeaponGun" ? (p > 0 ? 1 : 0) : pStep(pt, p);
      r.em += pt.em * frac * stp;
      if (pt.dcool) r.coolNeed += p * stp;
      if (c.key === "Cooler") coolers.push({pt, made: pt.cool * frac * stp, frac, stp});
      if (c.key === "Radar" && pt.aim){ r.aim = p > 0 ? pt.aim[0] + (pt.aim[1] - pt.aim[0]) * frac : 0; r.aimMax = pt.aim[1]; }
      if (c.key === "Shield"){ const x = pt.g?.x?.shield; r.shHp += x?.MaxShieldHealth ?? pt.n.shHp ?? 0; r.shRegen += (x?.MaxShieldRegen ?? pt.n.shRegen ?? 0) * stp; shPw += pt.pw; shP += p; }
    });
    r.by[c.key] = {n, max: c.max, label: c.label, ico: c.ico};
  }
  r.shFrac = shPw ? shP / shPw : 0;
  const use = Math.min(1, r.used / M.gen);
  for (const x of M.plants) r.em += (x.g?.em ?? x.n.em ?? 0) * use;
  r.coolNeed += r.used;   // the power plants need coolant for the pips in use
  r.coolMade = coolers.reduce((a, x) => a + x.made, 0);
  const load = r.coolMade ? Math.min(1, r.coolNeed / r.coolMade) : 1;
  r.ir = coolers.reduce((a, x) => a + x.pt.ir * x.frac * x.stp * load, 0);
  r.coolers = coolers;
  r.cs = S.cs ? Math.max(S.cs.length || 0, S.cs.width || 0, S.cs.height || 0) : null;
  return r;
}
const nk = v => k(v);
function pSimCard(S, R){
  const M = R.M, PS = R.PS;
  if (!M.cols.length || !M.gen) return `<div class="sy-card sy-pipsim cat-pwr"><div class="lbl">${gi("plant")} Power</div><p class="muted">No power data for this ship.</p></div>`;
  const unit = 13, tall = Math.max(...M.cols.map(c => c.cells.reduce((a, x) => a + x.size, 0)));
  const col = c => {
    const n = PS.set[c.key] || 0, lock = PS.locked(c.key), off = PS.off(c.key);
    let acc = 0;
    const cells = c.cells.map(cell => { const top = acc + cell.size; acc = top;
      const lit = !off && top <= n, cls = cell.dis ? "dis" : lit ? (cell.min ? "on min" : "on") : (cell.min ? "min" : "");
      return `<i class="sy-pb ${cls}" style="height:${cell.size * unit + (cell.size - 1) * 3}px" ${cell.dis ? "" : `data-pip="${c.key}:${top}"`}>${cell.size > 1 ? `<s>${cell.size}</s>` : ""}</i>`; }).join("");
    const why = lock ? (PS.st.mode === "scm" ? "Off in SCM mode" : "Off in NAV mode") : off ? "Off: click a block to power it" : `${n} of ${c.max} pips`;
    return `<div class="sy-pc ${off ? "off" : ""} ${lock ? "lock" : ""}" data-col="${c.key}" title="${esc(c.label)}: ${why}"><b class="sy-pn">${off ? "" : n}</b>
      <div class="sy-pbs" style="height:${tall * unit + (tall - 1) * 3}px">${cells}</div>
      <button class="sy-pi" data-pipoff="${c.key}" ${lock ? "disabled" : ""} aria-label="${esc(c.label)} on or off">${gi(c.ico)}</button><span class="sy-pl">${esc(c.label)}</span></div>`;
  };
  const coolPct = R.coolMade ? R.coolNeed / R.coolMade * 100 : null;
  return `<div class="sy-card sy-pipsim cat-pwr" id="sy-pipsim"><div class="lbl">${gi("plant")} Power${UIx.help("Set each system's pips like the game's power screen. Darker blocks are a part's minimum. Click a block to set it, click it again to step down, or click the icon to turn a system off. Figures come from the game files; IR and cooling are worked out the way the game's power screen shows them.")}<span class="sy-pused"><b>${R.used}</b> / ${M.gen} pips</span></div>
    <div class="sy-psig"><span title="Infrared">${gi("ir")}<b>${nk(R.ir)}</b><i>IR</i></span><span title="Electromagnetic">${gi("em")}<b>${nk(R.em)}</b><i>EM</i></span><span title="Cross-section">${gi("cs")}<b>${R.cs ? nk(R.cs) : "—"}</b><i>CS</i></span></div>
    <div class="sy-pbar"><span>${gi("cooler")} Cooling</span><div class="sy-bar cool ${coolPct > 100 ? "over" : ""}"><i style="width:${Math.min(100, coolPct ?? 0).toFixed(1)}%"></i></div><b class="${coolPct > 100 ? "dn" : ""}">${coolPct == null ? "—" : Math.round(coolPct) + "%"}</b></div>
    <div class="sy-pbar"><span>${gi("radar")} Aim assist</span><div class="sy-bar"><i style="width:${R.aimMax ? (R.aim / R.aimMax * 100).toFixed(1) : 0}%"></i></div><b>${R.aim ? fmtNum(R.aim) + " m" : "—"}</b></div>
    <div class="sy-pcols">${M.cols.map(col).join("")}</div>
    <div class="sy-pfoot"><div class="seg">${[["scm", "SCM mode"], ["nav", "NAV mode"]].map(([md, l]) => `<button class="${PS.st.mode === md ? "on" : ""}" data-pipmode="${md}">${l}</button>`).join("")}</div><div class="sp"></div>
      <button class="btn ghost sm ${PS.st.set ? "" : "on"}" data-pipauto>Auto</button></div></div>`;
}
function pBudgetCards(S, R){
  const bar = (used, gen, cls) => { const p = gen ? Math.min(100, used / gen * 100) : 0; return `<div class="sy-bar ${used > gen ? "over" : ""} ${cls || ""}"><i style="width:${p.toFixed(1)}%"></i></div>`; };
  const rows = R.M.cols.map(c => { const b = R.by[c.key]; return `<div class="sy-brk"><span>${gi(c.ico)} ${esc(c.label)}</span><b>${b?.n ?? 0} / ${c.max}</b></div>`; }).join("");
  const pw = `<div class="sy-card cat-pwr" id="sy-pwrcard"><div class="lbl">${gi("plant")} Power budget${UIx.help("Pips in use from the power screen, out of what every fitted power plant makes. Below: each system's pips now, out of its most.")}</div>
    <div class="sy-big"><b>${R.used}</b><span>/ ${R.M.gen} pips</span></div>${bar(R.used, R.M.gen)}
    <div class="sy-brks">${rows}${R.M.plants.map(x => `<div class="sy-brk"><span>${gi("plant")} ${esc(x.n.name)}</span><b>${fmtNum(x.g?.gen ?? x.n.pGen ?? 0)} made</b></div>`).join("")}</div></div>`;
  const crow = R.coolers.map(x => `<div class="sy-brk"><span>${gi("cooler")} ${esc(x.pt.n.name)}</span><b>${f1(x.made)} / ${f1(x.pt.cool)}</b></div>`).join("");
  const cl = `<div class="sy-card cat-cool" id="sy-coolcard"><div class="lbl">${gi("coolant")} Cooling budget${UIx.help("Coolant the powered parts need, out of what the coolers make at their pips. Each cooler makes less with fewer pips.")}</div>
    <div class="sy-big"><b class="${R.coolNeed > R.coolMade ? "dn" : ""}">${f1(R.coolNeed)}</b><span>/ ${f1(R.coolMade)} coolant</span></div>${bar(R.coolNeed, R.coolMade, "cool")}
    <div class="sy-brks">${crow}</div></div>`;
  return pw + cl;
}

/* ---------------- ship stats (12-25): Damage, Hull, Defense, Quantum, Flight ----------------
   Parts from the game files (shields, armor, countermeasures); hull and flight figures from the Wiki's ship page. */
const pc = v => v == null ? "—" : Math.round(v * 100) + "%";
const chip = (lbl, v, cls = "") => `<span class="sy-chip ${cls}"><i>${esc(lbl)}</i>${v}</span>`;
function statDamage(S, t){
  const now = slotsNow(), rows = {Pilot: [0, 0, 0], "Manned turret": [0, 0, 0], "Remote turret": [0, 0, 0], PDC: [0, 0, 0]};
  for (const gr of S.groups.filter(g => g.type === "WeaponGun")){
    const kind = rows[gr.kind] ? gr.kind : "Pilot";
    for (const sl of now.filter(s => s.group === gr.key && s.type === "WeaponGun")){ const n = item(curOf(sl)); if (!n) continue; rows[kind][0] += n.alpha || 0; rows[kind][1] += n.sust || 0; rows[kind][2] += n.burst || n.dps || 0; }
  }
  const tot = Object.values(rows).reduce((a, r) => [a[0] + r[0], a[1] + r[1], a[2] + r[2]], [0, 0, 0]);
  const line = ([lbl, r]) => `<tr><td>${esc(lbl)}</td>${r.map(v => `<td class="num">${v ? nk(v) : "—"}</td>`).join("")}</tr>`;
  return `<div class="sy-card cat-gun sy-stat" id="sy-dmg"><div class="lbl">${gi("weapons")} Damage</div>
    <div class="sy-trio"><div><b>${nk(tot[0])}</b><span>Alpha</span></div><div class="hi"><b>${nk(tot[1])}</b><span>Sustained DPS</span></div><div><b>${nk(tot[2])}</b><span>Burst DPS</span></div></div>
    <table class="sy-tbl"><thead><tr><th>Source</th><th class="num">Alpha</th><th class="num">Sust.</th><th class="num">Burst</th></tr></thead><tbody>${Object.entries(rows).map(line).join("")}</tbody></table>
    <div class="sy-chips">${chip("Missiles", t.missiles ? `${t.missiles} · ${nk(t.mDmg)} dmg` : "—")}</div></div>`;
}
function statHull(S){
  const vit = S.vital || [], det = S.detach || [], sum = a => a.reduce((x, p) => x + (+p.HP || 0), 0);
  const d = S.dims;
  return `<div class="sy-card cat-hull sy-stat" id="sy-hull"><div class="lbl">${gi("shields")} Hull</div>
    <div class="sy-hullh"><div class="sy-big"><b>${S.hull ? fmtNum(S.hull) : "—"}</b><span>hp</span></div>
      <div class="sy-dims"><span><i>Size</i>${d ? `${fmtNum(d.length)} × ${fmtNum(d.width ?? d.beam)} × ${fmtNum(d.height)} m` : "—"}</span><span><i>Mass</i>${S.mass ? fmtNum(S.mass) + " kg" : "—"}</span></div></div>
    <div class="sy-parts"><div><i>Vital</i><b>${vit.length}</b><span>${sum(vit) ? fmtNum(sum(vit)) + " hp" : "—"}</span></div><div><i>Secondary</i><b>${det.length}</b><span>${sum(det) ? fmtNum(sum(det)) + " hp" : "—"}</span></div></div></div>`;
}
function statDefense(S, R){
  const shp = slotsNow().filter(sl => sl.type === "Shield").map(sl => gp(item(curOf(sl)))).filter(Boolean)[0];
  const lerp = (mm, f) => mm ? mm[0] + (mm[1] - mm[0]) * f : null;
  const res = [0, 1, 2].map(i => lerp(shp?.sres?.[i], R.shFrac)), abs = [0, 1, 2].map(i => lerp(shp?.sabs?.[i], R.shFrac));
  const ar = (S.fixed || []).map(f => ItemDB.part(f.cn)).find(g => g?.t === "Armor"), am = ar?.x?.armor?.damageMultiplier, sig = ar?.x?.armor;
  const cms = (S.fixed || []).filter(f => f.type === "WeaponDefensive").map(f => ({f, g: ItemDB.part(f.cn)}));
  const cmN = re => cms.filter(x => re.test(x.f.cn + " " + x.f.name)).reduce((a, x) => a + (x.g?.x?.ammo?.maxAmmoCount || 0), 0);
  const trip = (a, fmt = pc) => [["Phys", a[0]], ["Energy", a[1]], ["Distort", a[2]]].map(([l, v]) => chip(l, fmt(v))).join("");
  const regenPct = R.shRegen && R.shHp ? R.shRegen / (slotsNow().filter(sl => sl.type === "Shield").map(sl => gp(item(curOf(sl)))?.x?.shield?.MaxShieldRegen || 0).reduce((a, b) => a + b, 0) || 1) : 0;
  const row = (lbl, val) => `<div class="sy-brk"><span>${esc(lbl)}</span><b class="sy-chips">${val}</b></div>`;
  return `<div class="sy-card cat-shd sy-stat" id="sy-def"><div class="lbl">${gi("shields")} Defense</div>
    <div class="sy-trio two"><div><b>${nk(R.shHp)}</b><span>Shield HP</span></div><div class="hi"><b>${nk(R.shRegen)}</b><span>Regen / s · ${pc(regenPct)} power</span></div></div>
    ${row("Face type", esc(S.face || "—"))}
    ${shp ? row("Resistance", trip(res)) + row("Absorption", trip(abs)) : ""}
    ${ar ? row("Armor HP", fmtNum(ar.hp || 0)) + row("Deflection", trip([ar.defl?.physical, ar.defl?.energy, ar.defl?.distortion], v => v == null ? "—" : fmtNum(v))) : ""}
    ${am ? row("Damage reduction", trip([1 - am.DamagePhysical, 1 - am.DamageEnergy, 1 - am.DamageDistortion])) : ""}
    ${ar?.resm ? row("Self resistance", trip([1 - (ar.resm.physical ?? 1), 1 - (ar.resm.energy ?? 1), 1 - (ar.resm.distortion ?? 1)])) : ""}
    ${sig ? row("Signature", chip("EM", pc((sig.signalElectromagnetic ?? 1) - 1)) + chip("IR", pc((sig.signalInfrared ?? 1) - 1)) + chip("CS", pc((sig.signalCrossSection ?? 1) - 1))) : ""}
    ${cms.length ? row("Countermeasures", chip("Decoy", fmtNum(cmN(/flare|decoy/i))) + chip("Noise", fmtNum(cmN(/chaff|noise/i)))) : ""}</div>`;
}
function statQuantum(S, t){
  const q = t.qd, g = q ? gp(q) : null;
  return `<div class="sy-card cat-qd sy-stat" id="sy-qt"><div class="lbl">${gi("quantum")} Quantum drive</div>${q ? `<div class="sy-trio"><div><b>${q.qSpeed ? fmtNum(q.qSpeed / 1e3, 0) : "—"}</b><span>km/s</span></div><div><b>${f1(q.qSpool)}</b><span>Spool s</span></div><div><b>${f1(q.qCool)}</b><span>Cooldown s</span></div></div>
    <div class="sy-brk"><span>${esc(q.name)}</span><b>S${q.size} ${esc(q.grade || "")}</b></div>
    <div class="sy-brk"><span>10 Gm trip</span><b>${q.q10 ? mmss(q.q10 * 1000) : "—"}</b></div><div class="sy-brk"><span>Fuel use</span><b>${q.qFuel != null ? fmtNum(q.qFuel * 1000, 1) + " mSCU/Gm" : "—"}</b></div>
    <div class="sy-brk"><span>Fuel tank · range</span><b>${S.quantum?.quantum_fuel_capacity != null ? f1(S.quantum.quantum_fuel_capacity) + " SCU" : "—"}${S.quantum?.quantum_range ? " · " + fmtNum(S.quantum.quantum_range / 1e9, 0) + " Gm" : ""}</b></div>
    ${g?.em ? `<div class="sy-brk"><span>EM while powered</span><b>${nk(g.em)}</b></div>` : ""}` : `<p class="muted">No quantum drive.</p>`}</div>`;
}
function statFlight(S, R){
  const sp = S.speed || {}, ag = S.agility || {}, ab = S.afterburner || {}, b = R.by.FlightController, mode = R.PS?.st.mode === "nav" ? "NAV" : "SCM";
  const ang = (a, bst) => `<div><b>${a != null ? fmtNum(a) : "—"}${bst != null ? `<em>›${fmtNum(bst)}</em>` : ""}</b><span>°/s</span></div>`;
  return `<div class="sy-card cat-fl sy-stat" id="sy-fl"><div class="lbl">${gi("thrusters")} Flight</div>
    <div class="sy-trio">${ang(ag.pitch, ag.pitch_boosted).replace("°/s", "Pitch °/s")}${ang(ag.yaw, ag.yaw_boosted).replace("°/s", "Yaw °/s")}${ang(ag.roll, ag.roll_boosted).replace("°/s", "Roll °/s")}</div>
    <div class="sy-brk"><span>SCM speed · boosted</span><b>${sp.scm != null ? fmtNum(sp.scm) : "—"} › ${sp.boost_forward != null ? fmtNum(sp.boost_forward) : "—"} m/s <span class="muted">(${sp.boost_backward != null ? fmtNum(sp.boost_backward) : "—"} back)</span></b></div>
    <div class="sy-brk"><span>Top speed (NAV)</span><b>${sp.max != null ? fmtNum(sp.max) + " m/s" : "—"}</b></div>
    <div class="sy-brk"><span>Engine pips · mode</span><b>${b ? `${b.n}/${b.max}` : "—"} · ${mode}</b></div>
    <div class="sy-brk"><span>Boost capacitor · regen</span><b>${ab.capacitor != null ? fmtNum(ab.capacitor) : "—"} · ${ab.regen_per_second != null ? f2(ab.regen_per_second) + "/s" : "—"}</b></div>
    <div class="sy-brk"><span>Hydrogen fuel</span><b>${S.fuel?.capacity != null ? fmtNum(S.fuel.capacity) + " SCU" : "—"}</b></div></div>`;
}
/* a click the power screen can't take (locked by the mode, or not enough power): a short flash, no notification */
function pNope(sel){ const el = document.querySelector("#sy-pipsim " + sel); if (!el) return; el.classList.remove("sy-nope"); void el.offsetWidth; el.classList.add("sy-nope"); }
/* the cards that change with the pips, redrawn in place so the 3D model isn't rebuilt */
function pRefresh(){
  const S = ship(); if (!S) return App.render();
  const R = pCalc(S), t = totals();
  const html = {"sy-pipsim": pSimCard(S, R), "sy-pwrcard": null, "sy-coolcard": null, "sy-def": statDefense(S, R), "sy-fl": statFlight(S, R)};
  const tmp = document.createElement("div"); tmp.innerHTML = pBudgetCards(S, R);
  html["sy-pwrcard"] = tmp.querySelector("#sy-pwrcard")?.outerHTML; html["sy-coolcard"] = tmp.querySelector("#sy-coolcard")?.outerHTML;
  let missing = false;
  for (const [id, h] of Object.entries(html)){ const el = document.getElementById(id); if (!el || !h){ missing = true; continue; } el.outerHTML = h; }
  if (missing) App.render();
  void t;
}

function keyStats(n, skipHead){
  if (!n) return "";
  const st = {
    WeaponGun: [["DPS", k(n.dps)], ["Alpha", k(n.alpha)], [n.dmgType || "Type", n.wType || ""], ["Range", n.range ? k(n.range) + " m" : "—"]],
    Missile: [["Damage", k(n.mDmg)], ["Lock", n.mSignal || "—"], ["Speed", n.mSpeed ? k(n.mSpeed) + " m/s" : "—"]],
    Shield: [["HP", k(n.shHp)], ["Regen", k(n.shRegen) + "/s"], ["Pips", f1(n.pMax)]],
    PowerPlant: [["Pips", f1(n.pGen)], ["EM", k(n.em)], ["HP", k(n.hp)]],
    Cooler: [["Coolant", f1(n.cGen)], ["Pips", f1(n.pMax)], ["IR", k(n.ir)]],
    QuantumDrive: [["Speed", n.qSpeed ? fmtNum(n.qSpeed / 1e6, 0) + " Mm/s" : "—"], ["Spool", f1(n.qSpool) + " s"], ["Pips", f1(n.pMax)]],
    JumpDrive: [["Alignment", f2(n.jdAlign)], ["Tuning", f2(n.jdTune)], ["Fuel use", n.jdFuel != null ? "×" + f2(n.jdFuel) : "—"], ["Pips", f1(n.pMax)]],
    Container: [["Capacity", n.podScu != null ? fmtNum(n.podScu) + " SCU" : "—"]],
    Radar: [["Aim assist", n.rAim ? k(n.rAim) + " m" : "—"], ["Pips", f1(n.pMax)], ["EM", k(n.em)]],
    MissileLauncher: [["Tubes", n.mCount ? `${n.mCount} × S${n.mSize}` : "—"], ["Rack", "S" + n.size]],
    WeaponMining: [["Power", n.mlPow ? k(n.mlPow) + " W" : "—"], ["Resist.", sp(n.mlRes)], ["Window", sp(n.mlGz)], ["Slots", n.modSlots ?? "—"]],
    MiningModifier: [[n.modKind || "Module", n.charges > 1 ? n.charges + " uses" : ""], ["Power", sp(n.modPow)], ["Resist.", sp(n.modRes)], ["Window", sp(n.modGz)]],
  }[n.type] || [];
  const rest = skipHead ? st.slice(1) : st;
  return `<div class="sy-ks">${rest.filter(x => x[1] !== "").map(([a, b]) => `<span><i>${esc(a)}</i>${esc(b)}</span>`).join("")}</div>`;
}
const CAT = {WeaponGun: "gun", Missile: "msl", MissileLauncher: "msl", Shield: "shd", PowerPlant: "pwr", Cooler: "cool", QuantumDrive: "qd", JumpDrive: "qd", Radar: "rad", WeaponMining: "mine", MiningModifier: "mine", Container: "mine"};
/* the one number that matters most for each part, shown big on the right of its card (the rest stay under the name) */
function headline(n){
  if (!n) return null;
  return ({
    WeaponGun: [k(n.dps), "DPS"], Missile: [k(n.mDmg), "damage"], MissileLauncher: [n.mCount ? `${n.mCount}×S${n.mSize}` : "—", "tubes"],
    Shield: [k(n.shHp), "shield HP"], PowerPlant: [f1(n.pGen), "pips"], Cooler: [f1(n.cGen), "coolant"],
    QuantumDrive: [n.qSpeed ? fmtNum(n.qSpeed / 1e6, 0) : "—", "Mm/s"], Radar: [n.rAim ? k(n.rAim) : "—", "aim assist m"],
    JumpDrive: [f2(n.jdAlign), "alignment rate"], Container: [n.podScu != null ? fmtNum(n.podScu) : "—", "SCU"],
  })[n.type] || null;
}
function slotRow(sl, keys){
  const now = slotsNow(); const n = item(curOf(sl)), ch = keys.some(kk => { const s = now.find(x => x.key === kk); return s && changed(s); });
  const hl = headline(n), th = PIC_W.test(sl.type) || PIC_C.test(sl.type);
  return `<div class="sy-slot cat-${CAT[sl.type] || "sys"} ${ch ? "changed" : ""} ${sl.editable ? "" : "locked"}" ${sl.editable ? `data-swap="${esc(keys.join(","))}"` : ""}>
    <div class="sy-sl-id">${sl.type === "MiningModifier" ? `<span class="sy-size" title="Module slot">MOD</span>` : sizeTag(sl.max)}${gradeTag(n)}</div>
    <div class="sy-sl-main ${th ? "has-th" : ""}">${th ? (partPic(sl.type, curOf(sl)) || `<span class="sy-wthumb"></span>`) : ""}<div class="nm">${n ? esc(n.name) + " " + Inv.badge(n.name) : `<span class="muted">Empty</span>`}${keys.length > 1 ? ` <span class="sy-x">× ${keys.length}</span>` : ""}${ch ? ` <span class="tag acc">changed</span>` : ""}</div>
      <div class="sub">${esc([n?.mfr, n?.cls].filter(Boolean).join(" · "))}${!n && curOf(sl) ? `<span class="spin"></span>` : ""}</div>${keyStats(n, !!hl)}</div>
    <div class="sy-sl-head">${hl ? `<b>${esc(hl[0])}</b><i>${esc(hl[1])}</i>` : ""}</div>
    <div class="sy-sl-side"><div class="sy-sl-buy">${buyTag(n)}</div>
      <div class="sy-sl-act">${ch ? `<button class="x-btn" data-unset="${esc(keys.join(","))}" title="Back to stock">↺</button>` : ""}${sl.editable ? `<button class="btn ghost sm" data-swap="${esc(keys.join(","))}">Swap</button>` : `<span class="muted" title="Fixed in this slot">🔒︎</span>`}</div></div></div>`;
}
function groupCard(gr){
  const title = gr.type === "Missile" ? "Missiles" : gr.type === "WeaponGun" || gr.type === "MiningModifier" ? `${esc(gr.label)}${gr.kind ? ` <span class="muted">· ${esc(gr.kind)}</span>` : ""}` : esc(T[gr.type].label);
  let rows;
  if (gr.type === "MiningModifier"){
    const mods = slotsNow().filter(s => s.group === gr.key && s.type === "MiningModifier");
    rows = (gr.head ? slotRow(gr.head, [gr.head.key]) : "") + (mods.map(sl => slotRow(sl, [sl.key])).join("") || `<div class="sy-slot locked"><span></span><span></span><div class="sy-sl-main"><div class="nm muted">No module slots on this head</div></div></div>`);
    return `<div class="sy-group cat-mine"><div class="sy-gh">${T.WeaponMining.g} ${title}</div>${rows}</div>`;
  }
  if (gr.type === "Missile"){
    // the rack itself (swappable), then one row per missile type in it; swapping a missile row changes all of them
    const missiles = slotsNow().filter(s => s.group === gr.key && s.type === "Missile");
    const by = new Map(); for (const sl of missiles){ const key = (curOf(sl) || "none") + "|" + sl.max; if (!by.has(key)) by.set(key, []); by.get(key).push(sl); }
    rows = (gr.rack ? slotRow(gr.rack, [gr.rack.key]) : "") + ([...by.values()].map(list => slotRow(list[0], list.map(s => s.key))).join("") || `<div class="sy-slot locked"><span></span><span></span><div class="sy-sl-main"><div class="nm muted">No missiles</div></div></div>`);
  } else if (gr.type === "Container"){
    const by = new Map(); for (const sl of gr.slots){ const key = curOf(sl) || "none"; if (!by.has(key)) by.set(key, []); by.get(key).push(sl); }
    rows = [...by.values()].map(list => slotRow(list[0], list.map(s => s.key))).join("");
    const scu = gr.slots.reduce((a, sl) => a + (item(curOf(sl))?.podScu || 0), 0);
    return `<div class="sy-group cat-mine" data-gport=""><div class="sy-gh"><span class="sy-gi">${T.Container.g}</span> ${esc(T.Container.label)}${scu ? ` <span class="muted">· ${fmtNum(scu)} SCU in all</span>` : ""}</div>${rows}</div>`;
  } else rows = gr.slots.map(sl => slotRow(sl, [sl.key])).join("");
  return `<div class="sy-group cat-${CAT[gr.type] || "sys"}" data-gport="${esc(gr.port || "")}"><div class="sy-gh">${pinNo(gr)}<span class="sy-gi">${T[gr.type].g}</span> ${title}</div>${rows}</div>`;
}

/* ---------------- swap dialog ---------------- */
const COLS = {
  WeaponGun: [["dps","DPS",k,1],["sust","Sust.",k,1],["alpha","Alpha",k,1],["rpm","RPM",k,1],["range","Range",k,1],["speed","Speed",k,1],["pen","Pen",f1,1],["ammo","Ammo",k,1],["pMax","Pips",f1,0],["em","EM",k,0],["hp","HP",k,1]],
  Missile: [["mDmg","Damage",k,1],["mSignal","Lock",x => x || "—",0],["mLock","Lock s",f1,0],["mSpeed","Speed",k,1],["mRange","Range",k,1]],
  Shield: [["shHp","Shield HP",k,1],["shRegen","Regen/s",k,1],["shDelayDmg","Delay",f1,0],["resPhys","Phys res",pctv,1],["resEn","Energy res",pctv,1],["resDist","Dist res",pctv,1],["pMax","Pips",f1,0],["cMax","Coolant",f1,0],["em","EM",k,0],["hp","HP",k,1]],
  PowerPlant: [["pGen","Pips",f1,1],["cMax","Coolant",f1,0],["em","EM",k,0],["hp","HP",k,1],["dist","Distortion",k,1]],
  Cooler: [["cGen","Coolant",f1,1],["pMax","Pips",f1,0],["ir","IR",k,0],["em","EM",k,0],["hp","HP",k,1],["dist","Distortion",k,1]],
  QuantumDrive: [["qSpeed","Mm/s",x => x == null ? "—" : fmtNum(x / 1e6, 0),1],["qSpool","Spool",f1,0],["qCool","Cooldown",f1,0],["qFuel","Fuel/Gm",x => x == null ? "—" : fmtNum(x * 1e3, 3) + "m",0],["q10","10 Gm",x => x ? mmss(x * 1000) : "—",0],["pMax","Pips",f1,0],["em","EM",k,0]],
  MissileLauncher: [["mCount","Tubes",x => x == null ? "—" : x + " ×",1],["mSize","Missile size",x => x ? "S" + x : "—",1],["hp","HP",k,1]],
  WeaponMining: [["mlPow","Power W",k,1],["mlRes","Resistance",sp,0],["mlInst","Instability",sp,0],["mlGz","Window",sp,1],["mlInert","Inert",sp,0],["modSlots","Slots",x => x ?? "—",1],["mlRange","Range",k,1]],
  MiningModifier: [["modKind","Type",x => x || "—",0],["modPow","Power",sp,1],["modRes","Resistance",sp,0],["modInst","Instability",sp,0],["modGz","Window",sp,1],["charges","Uses",x => x ?? "—",1]],
  Radar: [["rAim","Aim assist",k,1],["rEm","EM sens",f1,1],["rIr","IR sens",f1,1],["rCs","CS sens",f1,1],["pMax","Pips",f1,0],["em","EM",k,0]],
  JumpDrive: [["jdAlign","Alignment",f2,1],["jdTune","Tuning",f2,1],["jdFuel","Fuel use ×",f2,null],["pMax","Pips",f1,0],["em","EM",k,0],["hp","HP",k,1]],
};
const CLASSES = ["Civilian", "Competition", "Industrial", "Military", "Stealth"];
function candidates(){
  const sl = M.slot, c = Y.cat[sl.type];
  let list = (c?.items || []).filter(n => n.size >= sl.min && n.size <= sl.max && (!sl.subs.length || !n.sub || sl.subs.includes(n.sub)));
  if (list.some(n => !n.shops.length && !n.loot)) uexFill();
  const q = M.q.trim().toLowerCase();
  if (q) list = list.filter(n => n.name.toLowerCase().includes(q) || n.mfr.toLowerCase().includes(q));
  if (M.cls !== "All") list = list.filter(n => n.cls === M.cls);
  if (M.grade !== "All") list = list.filter(n => n.grade === M.grade);
  if (M.dmg !== "All") list = list.filter(n => (n.dmgType || "").toLowerCase() === M.dmg.toLowerCase());
  if (M.wt !== "All") list = list.filter(n => (n.wType || "").toLowerCase().includes(M.wt.toLowerCase()));
  if (M.buy) list = list.filter(n => n.shops.length);
  if (sl.type === "MissileLauncher"){ // several ship-specific racks share a name: keep one of each, preferring a buyable one
    const by = new Map(); for (const n of list.filter(n => n.mCount)){ const key = n.name + "|" + n.mCount + "|" + n.mSize; const o = by.get(key); if (!o || (!o.shops.length && n.shops.length) || n.uuid === curOf(sl)) by.set(key, n); }
    list = [...by.values()];
    const sold = new Set(list.filter(n => n.shops.length).map(n => n.name));   // hide unbuyable ship-specific copies of a rack that's sold
    list = list.filter(n => n.shops.length || !sold.has(n.name) || n.uuid === curOf(sl));
  }
  const col = M.sort, dir = M.dir;
  const val = n => col === "price" ? (best(n)?.price ?? Infinity) : col === "name" ? n.name : n[col];
  return list.sort((a, b) => { const x = val(a), y = val(b); if (typeof x === "string" || typeof y === "string") return String(x ?? "").localeCompare(String(y ?? "")) * dir; return ((x ?? -Infinity) - (y ?? -Infinity)) * dir || a.name.localeCompare(b.name); });
}
function matchingKeys(){
  const S = ship(), sl = M.slot;
  return slotsNow().filter(s => s.editable && s.type === sl.type && s.min === sl.min && s.max === sl.max).map(s => s.key);
}
function openSwap(keys){
  const S = ship(); const now = slotsNow(); const sl = now.find(s => s.key === keys[0]); if (!sl) return;
  Object.assign(M, {open:true, keys, slot:sl, q:"", cls:"All", grade:"All", dmg:"All", wt:"All", buy:false, all:false, sort:(COLS[sl.type] || [["name"]])[0][0], dir:-1});
  loadCat(sl.type).then(() => { if (M.open) drawSwapTable(); });
  const m = $("#modal");
  const cur = item(curOf(sl));
  const wTypes = sl.type === "WeaponGun" ? ["All", "Cannon", "Repeater", "Gatling", "Scattergun"] : null;
  const nMatch = matchingKeys().length;
  m.innerHTML = `<div class="panel sy-modal">
    <div class="sy-mh"><h3>Swap ${esc(T[sl.type].one)} <span class="sy-size">S${sl.min === sl.max ? sl.max : sl.min + "–" + sl.max}</span></h3><button class="x-btn" data-mclose>✕</button></div>
    <div class="muted" style="margin:-6px 0 12px">Now fitted: <b>${cur ? esc(cur.name) : "nothing"}</b>${keys.length > 1 ? ` (${keys.length} slots)` : ""}</div>
    <div class="sy-mf"><input class="inp" style="flex:1;min-width:200px" placeholder="Search ${esc(T[sl.type].label.toLowerCase())}" data-mq autofocus>
      ${sl.type === "WeaponGun" || sl.type === "Missile" ? `<div class="seg" data-grp="dmg">${["All","Physical","Energy","Distortion"].map(x => `<button class="${x === "All" ? "on" : ""}" data-v="${x}">${x}</button>`).join("")}</div>` : ""}
      ${wTypes ? `<div class="seg" data-grp="wt">${wTypes.map(x => `<button class="${x === "All" ? "on" : ""}" data-v="${x}">${x}</button>`).join("")}</div>` : ""}
      ${COMP.includes(sl.type) ? `<div class="seg" data-grp="cls">${["All", ...CLASSES].map(x => `<button class="${x === "All" ? "on" : ""}" data-v="${x}">${x}</button>`).join("")}</div>
      <div class="seg" data-grp="grade">${["All","A","B","C","D"].map(x => `<button class="${x === "All" ? "on" : ""}" data-v="${x}">${x}</button>`).join("")}</div>` : ""}
      <label class="opt-chk"><input type="checkbox" data-mbuy> Sold in shops</label></div>
    <div id="swTable" class="sy-mt"></div>
    <div class="sy-mfoot"><span class="muted" id="swCount"></span><div class="sp"></div>
      ${nMatch > keys.length ? `<label class="opt-chk"><input type="checkbox" data-mall> Install in all ${nMatch} matching slots</label>` : ""}
      ${keys.some(kk => now.find(s => s.key === kk && changed(s))) && !sl.virtual ? `<button class="btn ghost" data-mstock>Back to stock</button>` : ""}
      <button class="btn ghost bad" data-mremove>Remove</button><button class="btn ghost" data-mclose>Cancel</button></div></div>`;
  m.classList.remove("hidden");
  m.onclick = swapClick; m.oninput = swapInput; m.onchange = swapInput;
  drawSwapTable();
  setTimeout(() => m.querySelector("[data-mq]")?.focus(), 0);
}
function drawSwapTable(){
  const el = document.getElementById("swTable"); if (!el) return;
  const sl = M.slot, c = Y.cat[sl.type];
  if (!c || c.loading){ el.innerHTML = UIx.loading(`Loading ${T[sl.type].label.toLowerCase()}${c?.pages ? ` (page ${c.page} of ${c.pages})` : ""}…`); return; }
  if (c.err){ el.innerHTML = `<div class="note-box bad">${esc(c.err)}</div>`; return; }
  const cols = COLS[sl.type] || [], list = candidates(), cur = curOf(sl);
  const th = (key, label) => `<th class="${key === "name" ? "" : "num"} ${M.sort === key ? "on" : ""}" data-sort="${key}">${esc(label)}${M.sort === key ? (M.dir < 0 ? " ▾" : " ▴") : ""}</th>`;
  const fit = list.find(n => n.uuid === cur) || (cur ? item(cur) : null);
  const bestBy = {}; for (const [key, , , hi] of cols){ const vals = list.map(n => n[key]).filter(v => typeof v === "number"); if (vals.length > 1) bestBy[key] = hi ? Math.max(...vals) : Math.min(...vals); }
  el.innerHTML = list.length ? `<table class="tbl sy-swt"><thead><tr><th></th>${th("name", "Name")}${cols.map(([key, label]) => th(key, label)).join("")}${th("price", "Price")}</tr></thead><tbody>
    ${list.map(n => `<tr class="${n.uuid === cur ? "sy-fit" : ""}" data-pick="${esc(n.uuid)}"><td>${sizeTag(n.size)}${gradeTag(n)}${partPic(sl.type, n.uuid, "sy-wthumb lg")}</td>
      <td><b>${esc(n.name)}</b> ${Inv.badge(n.name)}${n.uuid === cur ? ` <span class="tag good">fitted</span>` : ""}${n.dmgType && (sl.type === "WeaponGun" || sl.type === "Missile") ? ` <span class="tag dt-${esc(n.dmgType.toLowerCase())}">${esc(n.dmgType)}</span>` : ""}<div class="muted" style="font-size:11.5px">${esc([n.mfr, n.cls, sl.type === "WeaponGun" ? n.wType : ""].filter(Boolean).join(" · "))}</div></td>
      ${cols.map(([key, , fmt, hi]) => `<td class="num ${M.sort === key ? "sorted" : ""} ${bestBy[key] != null && n[key] === bestBy[key] ? "best" : ""}">${esc(fmt(n[key]))}${delta(n, fit, key, hi, fmt)}</td>`).join("")}
      <td class="num">${n.shops.length ? `${k(best(n).price)}<div class="muted" style="font-size:10.5px">${n.shops.length} shop${n.shops.length > 1 ? "s" : ""}</div>` : n.loot ? `<span class="tag fav">Loot</span>` : n.craft ? `<span class="tag">Craft</span>` : `<span class="tag bad">—</span>`}</td></tr>`).join("")}
    </tbody></table>` : `<p class="muted" style="padding:20px">Nothing matches these filters.</p>`;
  const cnt = document.getElementById("swCount"); if (cnt) cnt.textContent = `${list.length} ${T[sl.type].label.toLowerCase()} fit this slot`;
}
/* change against what's fitted now, under each number: green when better, red when worse (easier than comparing columns by eye) */
function delta(n, fit, key, hi, fmt){
  if (!fit || n.uuid === fit.uuid || typeof n[key] !== "number" || typeof fit[key] !== "number") return "";
  const d = n[key] - fit[key]; if (Math.abs(d) < 1e-9 || hi == null) return "";
  const good = hi ? d > 0 : d < 0, txt = fmt(Math.abs(d));
  return txt && txt !== "—" && txt !== "0" ? `<i class="sy-dl ${good ? "up" : "dn"}">${d > 0 ? "+" : "−"}${esc(txt)}</i>` : "";
}
function closeSwap(){ M.open = false; App.closeModal(); }
function swapClick(e){
  const t = e.target, m = $("#modal");
  if (t === m || t.closest("[data-mclose]")) return closeSwap();
  const sb = t.closest("[data-sort]"); if (sb){ const key = sb.dataset.sort; if (M.sort === key) M.dir = -M.dir; else { M.sort = key; M.dir = key === "name" || key === "price" ? 1 : ((COLS[M.slot.type] || []).find(c => c[0] === key)?.[3] ? -1 : 1); } return drawSwapTable(); }
  const seg = t.closest("[data-grp] [data-v]"); if (seg){ const grp = seg.parentElement.dataset.grp; M[grp] = seg.dataset.v; seg.parentElement.querySelectorAll("button").forEach(b => b.classList.toggle("on", b === seg)); return drawSwapTable(); }
  const keys = M.all ? matchingKeys() : M.keys;
  const pk = t.closest("[data-pick]"); if (pk){ setSlots(keys, pk.dataset.pick); closeSwap(); return App.render(); }   // (12-25) no notification for a swap: only save, share and cart actions get one
  if (t.closest("[data-mremove]")){ setSlots(keys, null); closeSwap(); return App.render(); }
  if (t.closest("[data-mstock]")){ resetKeys(keys); closeSwap(); return App.render(); }
}
function swapInput(e){
  const t = e.target;
  // the list follows typing ("input") only: the "change" that fires when the box loses focus would rebuild the rows
  // under the mouse as a row is pressed, and the browser then drops the click (needed a second click to swap)
  if (t.dataset.mq !== undefined){ if (e.type === "change" || M.q === t.value) return; M.q = t.value; drawSwapTable(); }
  if (t.dataset.mbuy !== undefined){ M.buy = t.checked; drawSwapTable(); }
  if (t.dataset.mall !== undefined) M.all = t.checked;
}

/* ---------------- hangar ---------------- */
function viewHangar(){
  let h = head("Hangar", `<button class="btn ghost sm" data-act="import">Load a share code</button>`);
  if (!cfg.saved.length) return h + UIx.empty("▤", "No saved loadouts", "");
  return h + `<div class="plist">${cfg.saved.slice().sort((a, b) => b.at - a.at).map(s => `<div class="prow"><div class="prow-main" data-load="${esc(s.id)}" style="grid-template-columns:1fr auto">
    <div><div class="prow-name">${esc(s.name)}</div><div class="prow-rw">${esc(s.shipName)} · ${Object.keys(s.sel).length} part${Object.keys(s.sel).length === 1 ? "" : "s"} changed · saved ${esc(timeAgo(s.at))}</div></div>
    <div style="display:flex;gap:6px"><button class="btn ghost sm" data-load="${esc(s.id)}">Open</button><button class="btn ghost sm" data-rename="${esc(s.id)}">Rename</button><button class="x-btn" data-del="${esc(s.id)}" title="Delete">✕</button></div></div></div>`).join("")}</div>`;
}
const shareCode = () => "ETHER1:" + btoa(unescape(encodeURIComponent(JSON.stringify({s: L().ship, c: L().sel}))));
function readCode(code){
  const m = String(code).trim().match(/^ETHER1:([A-Za-z0-9+/=]+)$/); if (!m) throw new Error("That isn't an Ether Link loadout code.");
  const j = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
  if (!j || typeof j.s !== "string" || !j.s) throw new Error("The code has no ship in it.");
  /* the parts: port -> part name, or null for a part taken out (Remove in the swap dialog); nothing else, so a
     hand-made code can't put odd values into the loadout */
  const c = j.c ?? {};
  if (typeof c !== "object" || Array.isArray(c) || Object.values(c).some(v => v !== null && typeof v !== "string")) throw new Error("That loadout code is damaged.");
  return {ship: j.s, sel: Object.fromEntries(Object.entries(c))};
}

/* ---------------- cart ---------------- */
const sysOf = s => s.loc?.star_system_name || "Unknown";
/* UEX terminal names read "<shop> - <place inside the city> - <city>", e.g. "Ship Weapons - Crusader Showroom - Orison" */
function shopParts(s){
  const parts = String(s.term || "Shop").split(/\s+-\s+/).map(x => x.trim()).filter(Boolean);
  const city = String(s.loc?.name || "").toLowerCase();
  const same = x => city && (x.toLowerCase() === city || x.toLowerCase().includes(city) || city.includes(x.toLowerCase()));
  return {shop: parts[0] || "Shop", sub: parts.slice(1).filter(x => !same(x))};
}
const stopKey = s => sysOf(s) + "|" + (s.loc?.name || s.term) + "|" + shopParts(s).sub.join("/");
const stopPath = s => { const l = s.loc || {}, sys = sysOf(s); return [sys, l.parent_name && l.parent_name !== sys && l.parent_name !== l.name ? l.parent_name : "", l.name || "", ...shopParts(s).sub].filter(Boolean).join(" › "); };
const shopName = s => shopParts(s).shop;
function addToCart(uuid, qty){ const c = cfg.cart.find(x => x.uuid === uuid); if (c) c.qty += qty; else cfg.cart.push({uuid, qty}); persist(); }
function nonStock(){
  const S = ship(), out = {};
  for (const sl of slotsNow()){ if (!changed(sl)) continue; const u = curOf(sl); if (u) out[u] = (out[u] || 0) + 1; }
  return out;
}
/* Fewest stops first, then the lowest total: an exact set cover over shop
   locations (stops), searched depth-first from the rarest part. */
function planCart(){
  const lines = cfg.cart.map(c => { const n = item(c.uuid); const opts = (n?.shops || []).filter(s => cfg.cartSys === "All" || sysOf(s) === cfg.cartSys).map(s => Object.assign({}, s, {stop: stopKey(s)})); return {c, n, opts}; });
  const ok = lines.filter(l => l.n && l.opts.length), missing = lines.filter(l => !l.n || !l.opts.length);
  const assign = new Map();
  const free = [];
  for (const l of ok){ const pick = cfg.cartPick[l.c.uuid]; const o = pick && l.opts.find(x => x.id === pick); if (o) assign.set(l, o); else free.push(l); }
  if (cfg.cartMode === "cheapest") for (const l of free) assign.set(l, l.opts.slice().sort((a, b) => a.price - b.price)[0]);
  else if (free.length){
    const sets = free.map(l => { const m = new Map(); for (const o of l.opts) if (!m.has(o.stop) || m.get(o.stop) > o.price) m.set(o.stop, o.price); return m; });
    const forced = new Set([...assign.values()].map(o => o.stop));
    let bestN = Infinity, bestCost = Infinity, bestSet = null, nodes = 0;
    const costOf = chosen => sets.reduce((s, m, i) => { let p = Infinity; for (const [key, v] of m) if (chosen.has(key) && v < p) p = v; return s + p * free[i].c.qty; }, 0);
    const dfs = chosen => {
      if (++nodes > 250000 || chosen.size > bestN) return;
      let pick = -1, few = Infinity;
      for (let i = 0; i < sets.length; i++){ let cov = false; for (const key of sets[i].keys()) if (chosen.has(key)){ cov = true; break; } if (!cov && sets[i].size < few){ few = sets[i].size; pick = i; } }
      if (pick < 0){ const cost = costOf(chosen); if (chosen.size < bestN || cost < bestCost){ bestN = chosen.size; bestCost = cost; bestSet = new Set(chosen); } return; }
      if (chosen.size + 1 > bestN) return;
      for (const key of [...sets[pick].keys()].sort((a, b) => sets[pick].get(a) - sets[pick].get(b))){ chosen.add(key); dfs(chosen); chosen.delete(key); }
    };
    dfs(new Set(forced));
    for (const l of free){ const cand = l.opts.filter(o => !bestSet || bestSet.has(o.stop)).sort((a, b) => a.price - b.price); assign.set(l, cand[0] || l.opts.slice().sort((a, b) => a.price - b.price)[0]); }
  }
  const stops = new Map();
  for (const [l, o] of assign){
    let st = stops.get(o.stop);
    if (!st){ st = {key: o.stop, path: stopPath(o), sys: sysOf(o), loc: o.loc || {}, shops: new Map(), total: 0, oldest: o.upd}; stops.set(o.stop, st); }
    const sn = shopName(o);
    if (!st.shops.has(sn)) st.shops.set(sn, []);
    st.shops.get(sn).push({l, o}); st.total += o.price * l.c.qty;
    if (o.upd && (!st.oldest || o.upd < st.oldest)) st.oldest = o.upd;
  }
  const def = [...stops.values()].sort((a, b) => (SYS_ORDER.indexOf(a.sys) + 1 || 9) - (SYS_ORDER.indexOf(b.sys) + 1 || 9) || a.path.localeCompare(b.path));
  const ord = cfg.routeOrder;
  const route = def.slice().sort((a, b) => { const ia = ord.indexOf(a.key), ib = ord.indexOf(b.key); return (ia < 0 ? 1e3 + def.indexOf(a) : ia) - (ib < 0 ? 1e3 + def.indexOf(b) : ib); });
  return {route, missing, total: route.reduce((s, st) => s + st.total, 0), items: lines.reduce((s, l) => s + l.c.qty, 0)};
}
/* (12-27) the Wiki's item data has no shop listings for some parts that shops do sell (the Hemera: Platinum Bay,
   Cousin Crow's), so a part with none is looked up in UEX's own price list by name, once per session */
async function uexFill(){
  if (Y.uexFill || !App.desktop) return; Y.uexFill = true;
  try {
    const get = async p => { const r = await App.api("/api/uex?p=" + encodeURIComponent(p)); return Array.isArray(r?.data) ? r.data : []; };
    const [terms, prices] = await Promise.all([get("/terminals"), get("/items_prices_all")]);
    const T = new Map(terms.map(t => [t.id, t])), by = new Map();
    for (const p of prices){ if (!(+p.price_buy > 0) || !p.item_name) continue; const k = String(p.item_name).toLowerCase().trim(); if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
    let any = false;
    for (const n of Object.values(Y.byUuid)){ if (n.shops.length) continue; const L = by.get(String(n.name).toLowerCase().trim()); if (!L) continue;
      n.shops = L.map(p => { const t = T.get(p.id_terminal) || {}, place = t.space_station_name || t.city_name || t.outpost_name || t.moon_name || t.planet_name || "";
        return {id: "uex" + p.id_terminal, term: p.terminal_name || t.name || "Shop", price: +p.price_buy, upd: p.date_modified ? new Date(p.date_modified * 1000).toISOString() : "", link: "",
          loc: {star_system_name: t.star_system_name || "Unknown", name: place, parent_name: t.planet_name || t.moon_name || ""}}; });
      any = true; }
    if (any) rr();
  } catch(e){ Y.uexFill = false; }
}
function viewCart(){
  const nd = needDesktop("Cart"); if (nd) return nd;
  if (cfg.cart.some(c => item(c.uuid) && !item(c.uuid).shops.length)) uexFill();
  const need = [...new Set(cfg.cart.map(c => item(c.uuid)?.type || null))];
  const unknown = cfg.cart.filter(c => !item(c.uuid));
  if (unknown.length) for (const t of CATS) loadCat(t);
  let h = head("Cart", cfg.cart.length ? `<button class="btn ghost sm" data-act="copyList">Copy list</button><button class="btn ghost sm bad" data-act="emptyCart">Empty cart</button>` : "");
  if (!cfg.cart.length) return h + UIx.empty("◫", "Your cart is empty", "");
  if (unknown.length && Y.loadingCats) return h + UIx.loading("Loading prices for the parts in your cart…");
  const P = planCart();
  const other = (() => { const m = cfg.cartMode; cfg.cartMode = m === "stops" ? "cheapest" : "stops"; const o = planCart(); cfg.cartMode = m; return o; })();
  const alt = other.route.length !== P.route.length || Math.abs(other.total - P.total) > 0.5
    ? `<div class="sy-alt">${cfg.cartMode === "stops" ? `Buying each part at its cheapest shop would take <b>${other.route.length}</b> stops and save <b>${fmtNum(P.total - other.total)}</b> aUEC.` : `Fewest stops would take <b>${other.route.length}</b> stop${other.route.length === 1 ? "" : "s"} for <b>${fmtNum(other.total - P.total)}</b> aUEC more.`}</div>` : "";
  h += `<div class="filters"><div class="seg">${[["stops","Fewest stops"],["cheapest","Cheapest each"]].map(([v, l]) => `<button class="${cfg.cartMode === v ? "on" : ""}" data-cmode="${v}">${l}</button>`).join("")}</div>
    <div class="chips">${["All", ...SYS_ORDER].map(s => `<button class="chip ${cfg.cartSys === s ? "on" : ""}" data-csys="${s}">${s === "All" ? "Any system" : UIx.sys(s)}</button>`).join("")}</div><div class="sp"></div>
    <div class="sy-tot"><span class="muted">${P.items} items · ${P.route.length} stop${P.route.length === 1 ? "" : "s"}</span><b>${fmtNum(P.total)}</b><span class="muted">aUEC</span></div></div>`;
  h += `<div class="sy-cartwrap"><div>${P.route.map((st, i) => `<div class="sy-stop"><div class="sy-sh"><span class="sy-num">${i + 1}</span><div><b>${esc(st.path)}</b><div class="muted" style="font-size:11.5px">${[...st.shops.keys()].map(esc).join(" · ")}</div></div><div class="sp"></div><b class="mono">${fmtNum(st.total)}</b> <span class="muted">aUEC</span></div>
      ${[...st.shops.entries()].map(([sn, rows]) => rows.map(({l, o}) => `<div class="sy-line"><span class="sy-ico">${T[l.n.type]?.g || "•"}</span>
        <div class="sy-ln"><b>${esc(l.n.name)}</b><div class="muted" style="font-size:11.5px">${esc(sn)} · ${fmtNum(o.price)} aUEC each${cfg.cartPick[l.c.uuid] ? ` · <span class="tag acc">your pick</span>` : ""}</div>
          <select class="inp sm" data-cpick="${esc(l.c.uuid)}"><option value="">${cfg.cartMode === "stops" ? "Auto (fewest stops)" : "Auto (cheapest)"}</option>${l.n.shops.slice().sort((a, b) => a.price - b.price).map(s => `<option value="${esc(s.id)}" ${cfg.cartPick[l.c.uuid] === s.id ? "selected" : ""}>${esc(shopName(s))} · ${esc(stopPath(s))} · ${fmtNum(s.price)}</option>`).join("")}</select></div>
        <div class="sy-qty"><button data-cq="${esc(l.c.uuid)}" data-d="-1">−</button><span>${l.c.qty}</span><button data-cq="${esc(l.c.uuid)}" data-d="1">+</button></div>
        <b class="mono sy-lt">${fmtNum(o.price * l.c.qty)}</b><button class="x-btn" data-crm="${esc(l.c.uuid)}" title="Remove">✕</button></div>`).join("")).join("")}</div>`).join("")}
    ${P.missing.length ? `<div class="sy-stop miss"><div class="sy-sh"><span class="sy-num">!</span><div><b>Not for sale${cfg.cartSys !== "All" ? " in " + esc(cfg.cartSys) : ""}</b><div class="muted" style="font-size:11.5px">Loot, craft or buy elsewhere</div></div></div>
      ${P.missing.map(l => `<div class="sy-line"><span class="sy-ico">${T[l.n?.type]?.g || "•"}</span><div class="sy-ln"><b>${esc(l.n?.name || "Unknown part")}</b><div class="muted" style="font-size:11.5px">${l.n ? (l.n.shops.length ? "Only sold in other systems" : l.n.loot ? "Loot only" : l.n.craft ? "Craft only" : "No shop listed") : "Not in the current data"}</div></div>
        <div class="sy-qty"><button data-cq="${esc(l.c.uuid)}" data-d="-1">−</button><span>${l.c.qty}</span><button data-cq="${esc(l.c.uuid)}" data-d="1">+</button></div><span></span><button class="x-btn" data-crm="${esc(l.c.uuid)}">✕</button></div>`).join("")}</div>` : ""}</div>
    <div class="sy-route"><div class="lbl">Buy route · ${P.route.length} stop${P.route.length === 1 ? "" : "s"}</div>
      ${P.route.map((st, i) => `<div class="sy-rs"><span class="sy-num">${i + 1}</span><span class="pth">${esc(st.path)}</span><button class="x-btn" data-rmove="${esc(st.key)}" data-d="-1" ${i ? "" : "disabled"} title="Earlier">↑</button><button class="x-btn" data-rmove="${esc(st.key)}" data-d="1" ${i < P.route.length - 1 ? "" : "disabled"} title="Later">↓</button></div>`).join("")}
      ${cfg.routeOrder.length ? `<button class="linkish" data-act="routeReset" style="margin-top:6px">Reset order</button>` : ""}
      ${P.route.length && App.byId.starmap?.showTrip ? `<button class="btn sm" data-act="cartMap" style="margin-top:8px">Show on Star Map</button>` : ""}
      <div class="sy-grand"><span class="muted">${P.items} items · total</span><b>${fmtNum(P.total)}</b><span class="muted">aUEC</span></div>
      ${alt}
      <div class="muted" style="font-size:11.5px;margin-top:8px">${cfg.cartMode === "stops" ? "Uses the fewest shop stops, then the lowest total. Pick a shop on any line to override it." : "Each part at its cheapest shop."} Prices are UEX community reports served by the Star Citizen Wiki.</div></div></div>`;
  return h;
}
function cartText(){
  const P = planCart(); const out = [];
  P.route.forEach((st, i) => { out.push(`${i + 1}. ${st.path}  (${fmtNum(st.total)} aUEC)`); for (const [sn, rows] of st.shops) for (const {l, o} of rows) out.push(`   ${l.c.qty} × ${l.n.name} @ ${sn}: ${fmtNum(o.price)} each = ${fmtNum(o.price * l.c.qty)}`); });
  if (P.missing.length) out.push("Not for sale: " + P.missing.map(l => `${l.c.qty} × ${l.n?.name || "?"}`).join(", "));
  out.push(`Total: ${fmtNum(P.total)} aUEC (${P.items} items, ${P.route.length} stops)`);
  return out.join("\n");
}

/* ---------------- data & settings ---------------- */
function viewData(){
  const S = ship();
  const rows = CATS.map(c => { const x = Y.cat[c]; return `<tr><td>${T[c].g} ${esc(T[c].label)}</td><td class="num">${x?.items ? x.items.length : "—"}</td><td>${x?.loading ? `<span class="spin"></span> page ${x.page || 1} of ${x.pages || "?"}` : x?.err ? `<span class="tag bad">${esc(x.err)}</span>` : x?.items ? `<span class="tag good">ready</span>` : `<span class="tag">not loaded</span>`}</td></tr>`; }).join("");
  return head("Data Source") + `<div class="grid2"><div class="panel"><div class="panel-title">Component data</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Type</th><th class="num">Items</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div style="display:flex;gap:8px;margin-top:12px;align-items:center"><button class="btn ghost" data-act="loadAll">Download all now</button>${UIx.help("Component data downloads when you first need it. This downloads all of it at once.")}</div>
    <p class="hint">${Y.ships ? `${Y.ships.length} ships and vehicles.` : ""}${S?.ver ? ` Wiki data: ${esc(S.ver)}.` : ""}</p>
    ${(() => { const b = gameBuild(); return b?.found ? `<p class="hint">Star Citizen (${esc(b.channel)}): <b>${esc(b.version)}</b>, build ${esc(b.change)}.${S?.ver && changeOf(S.ver) && changeOf(S.ver) !== b.change ? " The Wiki data is from a different build, so some numbers may differ until it updates." : ""}</p>` : `<p class="hint">Star Citizen could not be automatically located. Set the game folder in Systems.</p>`; })()}</div>
    <div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Ships, loadouts and component stats come from the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>, which is built from the game files for each patch. Shop prices are UEX community reports.</p>
    <p class="hint">New patch data downloads automatically. Downloads are kept for 12 hours. To get fresh data now, use <a href="#" data-feature-go="systems" data-view="settings">Systems › Settings &amp; Files</a> › Clear web cache.</p></div></div>`;
}

/* ---------------- events ---------------- */
function selectShip(slug){
  if (L().ship !== slug){ cfg.cur = {ship: slug, sel: {}}; persist(); }
  UI.shipQ = ""; UI.shipOpen = false; Y.vehErr = "";
  loadShip(slug); App.nav("build");
}
/* open a ship from another feature (Item Finder) by its name, e.g. "Gladius" or "Aegis Gladius" */
async function openShip(name){
  App.switchTo("shipyard");
  loadShips(); for (let i = 0; i < 200 && !Y.ships && !Y.shipsErr; i++) await sleep(100);
  const k = x => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const n = k(name), list = Y.ships || [];
  const hit = list.find(s => k(s.name) === n) || list.find(s => k(s.mfr + s.name) === n) || list.find(s => n.endsWith(k(s.name)) && k(s.name).length > 3)
    || list.find(s => k(s.name).startsWith(n) || n.startsWith(k(s.name)));
  if (hit) selectShip(hit.slug);
  else { UI.shipQ = name; UI.shipOpen = true; App.nav("build"); App.toast("Pick the ship in Shipyard's list.", true); }
}
function onClick(e){
  const t = e.target;
  const sf = t.closest("[data-syf]"); if (sf){ const [k, v] = sf.dataset.syf.split(":"); if (k === "kind"){ UI.shipKind = v; if (v === "ground") UI.shipSize = 0; } else UI.shipSize = +v; UI.shipMore = 60; return App.render(); }
  if (t.closest("[data-symore]")){ UI.shipMore += 60; return App.render(); }
  if (t.closest("[data-syclose]")){ UI.shipOpen = false; UI.shipQ = ""; return App.render(); }
  const sp = t.closest("[data-ship]"); if (sp){ UI.shipMore = 60; return selectShip(sp.dataset.ship); }
  const pb = t.closest("[data-pip]"); if (pb){ const S = ship(); if (!S) return;
    const R = pCalc(S), [key, lv] = pb.dataset.pip.split(":"), c = R.M.cols.find(x => x.key === key); if (!c) return;
    if (R.PS.locked(key)) return pNope(`.sy-pc[data-col="${key}"]`);
    const set = Object.assign({}, R.PS.set), cur = R.PS.off(key) ? 0 : set[key] || 0, top = +lv;
    let want = top;
    if (cur === top){ let acc = 0, prev = 0; for (const cell of c.cells){ if (acc + cell.size >= top) break; acc += cell.size; prev = acc; } want = prev; }   // the lit top block again: one block down
    const free = R.M.gen - (R.used - cur);
    if (want > free){ want = pEdge(c, free); if (want < c.min) return pNope(".sy-pused"); }
    set[key] = want;
    const st = R.PS.st; st.off[key] = want === 0; st.set = set; persist(); return pRefresh(); }
  const po = t.closest("[data-pipoff]"); if (po){ const S = ship(); if (!S) return; const R = pCalc(S), key = po.dataset.pipoff, st = R.PS.st;
    if (R.PS.locked(key)) return;
    const set = Object.assign({}, R.PS.set);
    if (R.PS.off(key)){ const c = R.M.cols.find(x => x.key === key); const free = R.M.gen - R.used; if (!c || free < c.min) return pNope(".sy-pused"); st.off[key] = false; set[key] = c.min; }
    else { st.off[key] = true; set[key] = 0; }
    st.set = set; persist(); return pRefresh(); }
  const pm = t.closest("[data-pipmode]"); if (pm){ const st = L().pips || (L().pips = {off: {}}); st.mode = pm.dataset.pipmode; st.set = null; persist(); return pRefresh(); }
  if (t.closest("[data-pipauto]")){ const st = L().pips || (L().pips = {mode: "scm"}); st.set = null; st.off = {}; persist(); return pRefresh(); }
  const un = t.closest("[data-unset]"); if (un){ e.stopPropagation(); resetKeys(un.dataset.unset.split(",")); return App.render(); }
  const sw = t.closest("[data-swap]"); if (sw) return openSwap(sw.dataset.swap.split(","));
  const ld = t.closest("[data-load]"); if (ld && !t.closest("[data-rename],[data-del]")){ const s = cfg.saved.find(x => x.id === ld.dataset.load); if (s){ cfg.cur = {ship: s.ship, sel: Object.assign({}, s.sel)}; persist(); loadShip(s.ship); App.nav("build"); } return; }
  const rn = t.closest("[data-rename]"); if (rn){ const s = cfg.saved.find(x => x.id === rn.dataset.rename); if (s) App.modal("Rename loadout", `<input class="inp" style="width:100%" id="syName" value="${esc(s.name)}">`, [{label:"Cancel", cls:"ghost"}, {label:"Save", cls:"primary", onClick: () => { s.name = document.getElementById("syName").value.trim() || s.name; persist(); App.render(); }}]); return; }
  const dl = t.closest("[data-del]"); if (dl){ cfg.saved = cfg.saved.filter(x => x.id !== dl.dataset.del); persist(); return App.render(); }
  const cm = t.closest("[data-cmode]"); if (cm){ cfg.cartMode = cm.dataset.cmode; persist(); return App.render(); }
  const cs = t.closest("[data-csys]"); if (cs){ cfg.cartSys = cs.dataset.csys; persist(); return App.render(); }
  const cq = t.closest("[data-cq]"); if (cq){ const c = cfg.cart.find(x => x.uuid === cq.dataset.cq); if (c){ c.qty = Math.max(0, c.qty + +cq.dataset.d); if (!c.qty) cfg.cart = cfg.cart.filter(x => x !== c); persist(); } return App.render(); }
  const crm = t.closest("[data-crm]"); if (crm){ cfg.cart = cfg.cart.filter(x => x.uuid !== crm.dataset.crm); delete cfg.cartPick[crm.dataset.crm]; persist(); return App.render(); }
  const rm = t.closest("[data-rmove]"); if (rm){ const P = planCart(); const keys = P.route.map(s => s.key); const i = keys.indexOf(rm.dataset.rmove), j = i + +rm.dataset.d; if (i >= 0 && j >= 0 && j < keys.length){ [keys[i], keys[j]] = [keys[j], keys[i]]; cfg.routeOrder = keys; persist(); } return App.render(); }
  const sv = t.closest("[data-syview]"); if (sv){ SM.view = sv.dataset.syview; return App.render(); }
  const sc = t.closest("[data-sycam]"); if (sc){ SM.viewer?.setView(sc.dataset.sycam); return; }
  if (t.closest("[data-syfold]")){ const v = SM.viewer; if (v?.anim){ v.deployed(!v.anim.deployed); App.render(); } return; }
  /* the interior is loaded only when asked for, after a warning (it can stutter on big ships; KinaImma 2026-12-05) */
  if (t.closest("[data-syint]")){ const v = SM.viewer; if (!v) return;
    if (v.interior){ v.setInterior(!v.interior.on); return App.render(); }
    if (v.interiorState === "none"){ if (cfg.intNoAsk){ v.loadInterior(); } else SM.intAsk = !SM.intAsk; return App.render(); }
    return; }
  if (t.closest("[data-syintgo]")){ const v = SM.viewer; SM.intAsk = false;
    if (document.querySelector("[data-syintnoask]")?.checked){ cfg.intNoAsk = true; persist(); }
    v?.loadInterior(); return App.render(); }
  if (t.closest("[data-syintno]")){ SM.intAsk = false; return App.render(); }
  const so = t.closest("[data-syopen]"); if (so){ const v = SM.viewer, o = v?.openings?.find(x => x.id === so.dataset.syopen); if (o){ v.setOpen(o.id, !o.open); App.render(); } return; }
  if (t.closest("[data-sygear]")){ const v = SM.viewer; if (v?.gear){ v.gearDown(!v.gear.down); App.render(); } return; }
  const spn = t.closest("[data-sypin]"); if (spn){ if (SM.view !== "3d"){ SM.view = "3d"; App.render(); } return focusPin(spn.dataset.sypin); }
  if (t.dataset.sysys !== undefined){ SM.sys = t.checked; SM.viewer?.setPins(true, SM.sys); return App.render(); }
  const a = t.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "retryShip"){ Y.vehErr = ""; loadShip(L().ship); }
  if (act === "reset"){ L().sel = {}; persist(); App.render(); }
  if (act === "toCart"){ const ns = nonStock(); const n = Object.values(ns).reduce((s, x) => s + x, 0); for (const [u, q] of Object.entries(ns)) addToCart(u, q); App.toast(`Added ${n} part${n === 1 ? "" : "s"} to the cart`); App.render(); }
  if (act === "save"){ const S = ship(); const name = `${S.name} build`; App.modal("Save to hangar", `<input class="inp" style="width:100%" id="syName" value="${esc(name)}">`, [{label:"Cancel", cls:"ghost"}, {label:"Save", cls:"primary", onClick: () => { cfg.saved.push({id: Date.now().toString(36), name: document.getElementById("syName").value.trim() || name, ship: S.slug, shipName: S.name, sel: Object.assign({}, L().sel), at: Date.now()}); persist(); App.toast("Saved to hangar"); App.render(); }}]); }
  if (act === "share"){ const code = shareCode(); copyText(code).then(ok => App.toast(ok ? "Share code copied" : "Couldn't copy the code", !ok)); }
  if (act === "import") App.modal("Load a share code", `<textarea class="inp" style="width:100%;min-height:90px" id="syCode" placeholder="ETHER1:…"></textarea>`, [{label:"Cancel", cls:"ghost"}, {label:"Load", cls:"primary", onClick: () => { try { cfg.cur = readCode(document.getElementById("syCode").value); persist(); loadShip(cfg.cur.ship); App.nav("build"); } catch(err){ App.toast(err.message, true); return false; } }}]);
  if (act === "copyList") copyText(cartText()).then(ok => App.toast(ok ? "Shopping list copied" : "Couldn't copy", !ok));
  if (act === "emptyCart"){ cfg.cart = []; cfg.cartPick = {}; cfg.routeOrder = []; persist(); App.render(); }
  if (act === "routeReset"){ cfg.routeOrder = []; persist(); App.render(); }
  if (act === "cartMap"){ const P = planCart();
    App.byId.starmap?.showTrip?.({title: "Buy route", src: "cart", stops: P.route.map(st => ({names: [st.loc.name, ...shopParts({term: "", loc: st.loc}).sub, st.loc.parent_name].filter(Boolean), sys: st.sys, tag: "buy",
      note: [...st.shops.keys()].join(" · ")}))}); }
  if (act === "loadAll") for (const c of CATS) loadCat(c);
  if (act === "toRegolith"){ const f = fitOf(L()); if (f?.ship && App.byId.mining?.addFit){ App.byId.mining.addFit(f); } else App.toast("Regolith's calculator covers the Prospector, Golem and MOLE", true); }
}
const reRender = debounce(() => App.render(), 120);
function onInput(e){ const t = e.target; if (t.dataset.shipq !== undefined){ UI.shipQ = t.value; UI.shipOpen = true; reRender(); } }
function onChange(e){
  const t = e.target;
  if (t.dataset.symfr !== undefined){ UI.shipMfr = t.value; UI.shipMore = 60; App.render(); return; }
  if (t.dataset.cpick !== undefined){ if (t.value) cfg.cartPick[t.dataset.cpick] = t.value; else delete cfg.cartPick[t.dataset.cpick]; persist(); App.render(); }
  if (t.dataset.sypaint !== undefined){ cfg.paint = cfg.paint || {}; if (t.value) cfg.paint[t.dataset.sypaint] = t.value; else delete cfg.paint[t.dataset.sypaint]; persist(); App.render(); if (SM.view === "3d") setTimeout(() => mountShip(t.dataset.sypaint), 0); }
}
function onKey(e){
  if (e.target.dataset.shipq !== undefined){
    if (e.key === "Enter"){ const first = document.querySelector(".sy-pcard"); if (first) first.click(); }
    if (e.key === "Escape"){ UI.shipOpen = false; UI.shipQ = ""; App.render(); }
  }
}
document.addEventListener("focusin", e => { if (here() && e.target.dataset?.shipq !== undefined && !UI.shipOpen){ const was = pickerOpen(); UI.shipOpen = true; if (!was) App.render(); } });
document.addEventListener("mousedown", e => { if (here() && UI.shipOpen && !UI.shipQ.trim() && L().ship && !e.target.closest(".sy-pick, .side, .nav, header")){ UI.shipOpen = false; App.render(); } });

App.register({
  id: "shipyard", name: "Shipyard", tagline: "Loadout builder", icon: "⬡", theme: "shipyard", rgb: "255,95,135",
  desc: "Build ship loadouts, compare every component that fits, check power and cooling, and plan where to buy parts with the fewest stops.",
  ui: UI, init,
  nav: () => [["Build"], ["build","⬡","Loadout", L().ship ? (ship()?.name || "") : ""], ["hangar","▤","Hangar", cfg.saved.length || ""], ["cart","◫","Cart", cfg.cart.reduce((s, c) => s + c.qty, 0) || ""], ["About"], ["data","ⓘ","Data Source"]],
  render: () => ({build:viewBuild, hangar:viewHangar, cart:viewCart, data:viewData}[UI.view] || viewBuild)(),
  onClick, onInput, onChange, onKey,
  nameOf: cls => { const c = String(cls).toLowerCase(); let b = null; for (const s of Y.ships || []){ const k = String(s.cls || "").toLowerCase(); if (k && (c === k || c.startsWith(k + "_")) && (!b || k.length > b.cls.length)) b = s; } return b ? b.name : ""; },
  prefetch: async () => { await loadShips(); for (const c of CATS) await loadCat(c); },
  enter: () => { if (App.desktop){ loadShips(); if (L().ship) loadShip(L().ship); } },
  leave: () => { if (M.open) closeSwap(); if (SM.viewer){ SM.viewer.dispose(); SM.viewer = null; SM.viewerFor = ""; } },
  focusSearch: () => document.querySelector("[data-shipq]")?.focus(),
  badge: () => "",
  miningLoadouts, fromRegolith, openShip,
  sideFoot: () => "DATA · SC WIKI · UEX",
});
})();

"use strict";
/* Outfits: armour and clothing. The piece lists come from the Star Citizen Wiki API; the stats from the player's
   own game files where read (ItemDB.armor, 12-25), the Wiki's otherwise. Put an outfit together slot by slot, see its combined
   protection, compare pieces side by side, save loadouts, and jump to where each
   piece drops, is sold or crafted.

   Pictures: our own menu snapshot of every piece, made from the game files (built
   into the exe, see outfitart.go); pieces without one fall back to the Star Citizen
   Wiki's pictures (starcitizen.tools, CC BY-SA 4.0). The outfit itself is shown only
   in 3D (m3d/viewer.js): the 2D stacked pictures were dropped on 2026-12-03 (KinaImma). */
(() => {
const SLOTS = [
  // key, label, wiki type, group
  ["helmet",    "Helmet",    "Char_Armor_Helmet",    "armor"],
  ["core",      "Core",      "Char_Armor_Torso",     "armor"],
  ["arms",      "Arms",      "Char_Armor_Arms",      "armor"],
  ["legs",      "Legs",      "Char_Armor_Legs",      "armor"],
  ["undersuit", "Undersuit", "Char_Armor_Undersuit", "armor"],
  ["backpack",  "Backpack",  "Char_Armor_Backpack",  "armor"],
  ["hat",       "Hat",       "Char_Clothing_Hat",     "cloth"],
  ["eyes",      "Eyewear",   "Char_Accessory_Eyes",   "cloth"],
  ["shirt",     "Shirt",     "Char_Clothing_Torso_0", "cloth"],
  ["jacket",    "Jacket",    "Char_Clothing_Torso_1", "cloth"],
  ["hands",     "Gloves",    "Char_Clothing_Hands",   "cloth"],
  ["pants",     "Pants",     "Char_Clothing_Legs",    "cloth"],
  ["feet",      "Shoes",     "Char_Clothing_Feet",    "cloth"],
];
const SLOT = Object.fromEntries(SLOTS.map(s => [s[0], s]));
const DMG = [["physical","Phys"],["energy","Ener"],["distortion","Dist"],["thermal","Ther"],["biochemical","Bioc"],["stun","Stun"]];
const UI = {view:"tryon", slot:"core", q:"", maker:"All", cls:"All", src:"All", variants:false, sort:"name"};
const CAT = {};          // slot -> {list, loading, err, page, pages}
const LT = {};           // uuid -> loot summary
const OA = {idx: null, z: null, loading: false};   // our renders: index.json items {uuid: {id, slot, fam}}
let cfg;

/* ---------------- data ---------------- */
async function loadSlot(key){
  const c = CAT[key] || (CAT[key] = {list:null, loading:false, err:"", page:0, pages:0});
  if (c.list || c.loading || !App.desktop) return;
  c.loading = true; rr();
  try {
    const all = []; let page = 1, last = 1;
    do {
      const r = await App.wiki("/api/items", {"filter[type]": SLOT[key][2], "page[size]": 100, "page[number]": page});
      all.push(...(r.data || [])); last = r.meta?.last_page || 1; c.page = page; c.pages = last; page++; rr();
    } while (page <= last && page < 60);
    c.list = all.filter(it => it && it.name && !/\b(template|placeholder|\[ph\])\b/i.test(it.name));
  } catch(e){ c.err = e.message; }
  c.loading = false; rr();
}
async function loadArt(){
  if (OA.idx || OA.loading || !App.desktop) return;
  OA.loading = true;
  try { const j = await App.api("/api/outfitart?n=index.json"); OA.idx = j.items || {}; OA.z = j.layers || null; OA.with = j.with || {}; } catch(e){ OA.idx = {}; }
  OA.loading = false; rr();
}
const artUrl = n => `/api/outfitart?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const art = it => { const a = it && OA.idx?.[it.uuid]; return a ? {icon: artUrl(a.id + "_i.webp")} : null; };
/* Game numbers first (12-25): ItemDB.armor reads protection, temperature, radiation, signatures, G tolerance,
   storage and mass from the player's own game files; the Wiki's copy (a patch behind at times) fills the rest. */
const gArm = it => it?.class_name && typeof ItemDB !== "undefined" ? ItemDB.armor(it.class_name) : null;
function cloth(it){
  const w = it?.clothing || it?.suit_armor || {}, g = gArm(it);
  if (!g) return w;
  return Object.assign({}, w, {
    damage_resistance_map: g.dr ? Object.assign({}, w.damage_resistance_map, g.dr) : w.damage_resistance_map,
    temp_resistance_min: g.tmin ?? w.temp_resistance_min, temp_resistance_max: g.tmax ?? w.temp_resistance_max,
    radiation_resistance: g.rad != null ? {maximum_radiation_capacity: g.rad, radiation_dissipation_rate: g.radr || 0} : w.radiation_resistance,
    signature: g.em != null || g.ir != null ? {electromagnetic: g.em || 0, infrared: g.ir || 0} : w.signature,
    gforce_resistance: g.gf || 0});
}
const massOf = it => gArm(it)?.mass ?? (it?.mass != null ? +it.mass : null);
const scuOf = it => +(gArm(it)?.scu ?? it?.inventory?.scu ?? 0) || 0;
const img = it => { const i = (it?.images || [])[0]; return i?.thumbnail_url || i?.original_url || ""; };
const maker = it => it?.manufacturer?.name || "";
const cls = it => /light|medium|heavy/i.test(it?.sub_type || "") ? it.sub_type : "";
/* colour variants share a class name apart from the last _NN */
const baseKey = it => String(it.class_name || it.name).toLowerCase().replace(/_\d{2}$/, "");
const colourName = (it, base) => { const b = (base?.name || "").trim(); const n = it.name.trim(); return b && n.startsWith(b) ? n.slice(b.length).trim() || "Standard" : n; };
function groups(list){
  const m = new Map();
  for (const it of list){ const k = baseKey(it); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
  return [...m.values()].map(v => { const base = v.find(x => x.is_base_variant) || v.slice().sort((a, b) => a.name.length - b.name.length)[0]; return {base, all: v}; });
}
const find = uuid => { for (const c of Object.values(CAT)) { const it = c.list?.find(x => x.uuid === uuid); if (it) return it; } return cfg.cache?.[uuid] || null; };
const remember = it => { cfg.cache = cfg.cache || {}; cfg.cache[it.uuid] = slim(it); };
/* keep a small copy of worn pieces so the outfit shows before the catalogue loads */
function slim(it){
  const c = cloth(it);
  return {uuid: it.uuid, name: it.name, class_name: it.class_name, type: it.type, sub_type: it.sub_type, mass: it.mass, manufacturer: {name: maker(it)},
    images: (it.images || []).slice(0, 1), is_lootable: it.is_lootable, is_craftable: it.is_craftable, rarity: it.rarity,
    clothing: {damage_resistance_map: c.damage_resistance_map, temp_resistance_min: c.temp_resistance_min, temp_resistance_max: c.temp_resistance_max,
      radiation_resistance: c.radiation_resistance, signature: c.signature, gforce_resistance: c.gforce_resistance},
    inventory: it.inventory ? {scu: it.inventory.scu} : null, uex_prices: {purchase: (it.uex_prices?.purchase || []).slice(0, 12)}, blueprint: it.blueprint || []};
}

/* ---------------- outfit maths ---------------- */
const worn = () => cfg.outfit || (cfg.outfit = {});
const piece = key => worn()[key] ? find(worn()[key]) : null;
const pct = m => m == null ? null : Math.round((1 - m) * 100);
function dmgOf(it, type){ const v = cloth(it).damage_resistance_map?.[type]; return v == null ? null : +v; }
function stats(items){
  const s = {mass: 0, store: 0, radCap: 0, radDis: 0, em: 0, g: 0, tmin: null, tmax: null, count: 0};
  for (const it of items){
    if (!it) continue; const c = cloth(it); s.count++;
    s.mass += massOf(it) || 0;
    s.store += scuOf(it);
    s.radCap += +(c.radiation_resistance?.maximum_radiation_capacity || 0);
    s.radDis += +(c.radiation_resistance?.radiation_dissipation_rate || 0);
    s.em += +(c.signature?.electromagnetic || 0);
    s.g += +(c.gforce_resistance || 0);
    if (c.temp_resistance_min != null) s.tmin = s.tmin == null ? +c.temp_resistance_min : Math.min(s.tmin, +c.temp_resistance_min);
    if (c.temp_resistance_max != null) s.tmax = s.tmax == null ? +c.temp_resistance_max : Math.max(s.tmax, +c.temp_resistance_max);
  }
  return s;
}
const scuTxt = v => v >= 1 ? fmtNum(v, 2) + " SCU" : v > 0 ? fmtNum(v * 1e6) + " µSCU" : "—";
function outfitClass(){
  const c = piece("core"); if (c && cls(c)) return cls(c);
  const any = ["helmet","arms","legs"].map(piece).find(x => x && cls(x));
  return any ? cls(any) : (Object.keys(worn()).length ? "Clothing" : "—");
}

/* ---------------- shared bits ---------------- */
function head(title, right = ""){ return UIx.head("Outfits", title, right); }
const thumb = (it, cls2 = "") => { const a = art(it), u = a ? a.icon : img(it); return `<span class="of-img ${cls2} ${a ? "ours" : ""}">${u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : ""}<i>${esc((SLOTS.find(s => s[2] === it?.type)?.[1] || "?")[0])}</i></span>`; };
/* ---------------- outfit view: every worn piece stacked by depth ----------------
   Each piece has a layer rendered from one fixed camera: <id>_c.webp (colour, transparent) and
   <id>_d.webp (8-bit view depth between the item's own z[0]..z[1] metres; 255 = empty). Per pixel the
   layers are sorted front to back and blended, so armour covers the undersuit where it sits on top. */
const LAYER_SLOTS = ["undersuit", "legs", "core", "arms", "helmet", "backpack"];
const CLOTH_SLOTS = ["feet", "pants", "shirt", "jacket", "hands", "eyes", "hat"];
const WORN_SLOTS = [...LAYER_SLOTS.slice(1), ...CLOTH_SLOTS];
const BODY = "m_body", HEAD = "protos_human_male_face_t1_pu_head";
/* Armour section: the hologram stand-in wears the legacy ADP set with the Balor HCH helmet in every armour slot you
   leave empty, so the figure reads as armour (KinaImma 2026-12-03). Clothing section: the plain body. */
const ADP = {helmet: "cds_legacy_armor_heavy_helmet_01_01_01", core: "cds_legacy_armor_heavy_core_01_01_01",
  arms: "cds_legacy_armor_heavy_arms_01_01_01", legs: "cds_legacy_armor_heavy_legs_01_01_01"};
const ADP_SKIP = {helmet: ["hat"], core: ["shirt", "jacket"], arms: ["jacket"], legs: ["pants"]};   // clothing worn there instead
const HEAD3D = [HEAD, "protos_human_male_face_t1_pu_eyes", "protos_human_male_face_t1_pu_eyedetails"];
const layId = it => { const a = it && OA.idx?.[it.uuid]; return a && OA.z?.[a.id] ? a.id : null; };   // the piece has a 3D model
/* Who stands in the picture (pf: slot key -> worn item): a chosen undersuit replaces the body; without one the default
   body stays, even where it pokes through armour (no stand-in undersuit, KinaImma 2026-12-03). In the Armour section
   the empty armour slots get the ADP set. Like the game, clothing hides the body zones it covers (index "h", from
   SCItemClothingParams.Chunks; the viewer hides them). The head shows unless a helmet (worn or ADP) covers it.
   Everything here except worn pieces is drawn as the hologram (bodyIds). */
function baseIds(pf = piece, grp = curGrp()){
  const suit = layId(pf("undersuit")), ids = [suit || BODY];   // no stand-in undersuit: the body until one is chosen (KinaImma 2026-12-03)
  // (12-26) a suit that wears its own core, arms and legs (BUL-H4) only gets the hologram helmet: ADP pieces over it
  // let its own coloured parts poke through the hologram
  const own = suit && OA.with?.[suit]?.length ? ["core", "arms", "legs"] : [];
  const adp = grp === "armor" ? Object.keys(ADP).filter(k => !own.includes(k) && !layId(pf(k)) && !ADP_SKIP[k].some(c => layId(pf(c)))).map(k => ADP[k]) : [];
  ids.push(...adp);
  if (!layId(pf("helmet")) && !adp.includes(ADP.helmet)) ids.push(HEAD);
  return ids;
}
const curGrp = () => SLOT[UI.slot]?.[3] || "armor";
/* ---------------- live 3D view (web/js/m3d/viewer.js) ----------------
   The viewer's canvas lives in a host element kept across re-renders, so the camera and loaded models survive. */
const V3 = {host: null, viewer: null, loading: false, busy: false, err: ""};
const is3D = () => App.desktop;
function ids3d(pf = piece, grp = curGrp()){
  const ids = baseIds(pf, grp).flatMap(id => id === HEAD ? HEAD3D : [id]);
  for (const k of WORN_SLOTS){ const id = layId(pf(k)); if (id) ids.push(id); }
  for (const id of [...ids]) for (const w of OA.with?.[id] || []) ids.push(w);    // suits that wear their own parts (BUL-H4)
  return isFemale() ? ids.map(femId) : ids;
}
/* female body (3D): every piece has its own female mesh in the game (item/<id>__f.json.gz, build_female.py); the body is
   f_body and the head protos_human_female_face_t1_pu. A piece without a female mesh is drawn as the male one. */
const FEM = {set: null, asked: false};
const isFemale = () => cfg.body === "f";
function femSet(){
  if (!FEM.asked && App.desktop){ FEM.asked = true;
    fetch(`/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent("item/female.json.gz")}`).then(r => r.ok ? r.json() : []).then(x => { FEM.set = new Set(x || []); rr(); }).catch(() => { FEM.set = new Set(); }); }
  return FEM.set;
}
function femId(id){
  if (id === BODY) return "f_body__f";
  if (id.startsWith("protos_human_male_face_t1_pu_")) return id.replace("_male_", "_female_") + "__f";
  return femSet()?.has(id) ? id + "__f" : id;
}
async function mountView(V, sel, ids, extra = {}, style = "normal", holoIds = null){
  const slot = $(sel); if (!slot) return;
  if (!V.host){ V.host = document.createElement("div"); V.host.className = "m3d-host"; }
  if (V.host.parentNode !== slot) slot.appendChild(V.host);
  if (!V.viewer && !V.loading && !V.err){   // a viewer that failed isn't retried on every redraw (that loops)
    V.loading = true;
    try {
      const mod = await import("/js/m3d/viewer.js");
      const v = await mod.createViewer(V.host, {onBusy: b => { V.busy = b; slot.querySelector(".of-3dbusy")?.classList.toggle("on", b); }, ...extra});
      /* left Outfits (or closed the compare popup) while it loaded: don't keep a viewer nobody sees (stress test 12-20) */
      if (App.cur?.id !== "outfits" || !V.host.isConnected){ v.dispose(); V.loading = false; return; }
      V.viewer = v;
    } catch(e){ V.err = e.message || String(e); rr(); }
    V.loading = false;
  }
  V.viewer?.setHoloIds?.(style === "body" ? holoIds : null);
  V.viewer?.setStyle(style);
  const g = slot.querySelector(".of-gpu");
  if (g && V.viewer) g.innerHTML = V.viewer.gpu.software ? `<b>Software rendering</b> (slow) · see Systems › Settings & Files` : `GPU · ${esc(V.viewer.gpu.name)}`;
  // posed in the game's own relaxed standing idle (character select screen), not the arms-out bind pose; the backpack is
  // built standing and follows the armour's backpack helper (viewer.js)
  V.viewer?.setItems(ids.map(id => /backpack/i.test(id) || id.includes("@") ? id : id + "@idle"));
}
/* The stand-in (body, head, or the ADP set in the Armour section) is always the blue hologram; worn pieces are drawn
   as themselves (KinaImma 2026-12-02) */
const anyDrawn = (pf = piece) => SLOTS.some(s => layId(pf(s[0])));
const bodyIds = (pf = piece, grp = curGrp()) => { const suit = layId(pf("undersuit")); const b = baseIds(pf, grp).filter(id => id !== suit).flatMap(id => id === HEAD ? HEAD3D : [id]); return isFemale() ? b.map(femId) : b; };
/* the model follows the tab: Armour shows only armour pieces, Clothing only clothing (as in the game, KinaImma
   2026-12-03; change here if the game ever mixes them). The stats still add up everything worn. */
const shownPiece = k => SLOT[k]?.[3] === curGrp() ? piece(k) : null;
const mount3d = () => mountView(V3, "#of3dSlot", ids3d(shownPiece), {}, anyDrawn(shownPiece) ? "body" : "holo", bodyIds(shownPiece));
/* Compare popup: the outfit now (A) vs with a candidate piece (B), cameras moving together */
const VA = {host: null, viewer: null, loading: false, busy: false, err: ""}, VB = {host: null, viewer: null, loading: false, busy: false, err: ""};
const syncTo = other => (cam, ctl) => other.viewer?.copyCamera(cam, ctl);
function view3d(){
  setTimeout(mount3d, 0);
  return `<div class="of-worn"><div class="of-stage of-stage3d" id="of3dSlot">${V3.err ? `<div class="note-box bad">${esc(V3.err)}</div>` : ""}<span class="of-3dbusy ${V3.busy || !V3.viewer ? "on" : ""}" id="of3dBusy"><span class="spin"></span></span>
      <div class="of-3dhelp">Drag to turn · scroll to zoom · right-drag to move</div><button class="btn sm ghost of-3dhome" data-of3dhome title="Reset the camera">⟲</button><span class="of-gpu"></span></div>
    ${caption()}</div>`;
}
function caption(){
  const pc = shownPiece, other = SLOTS.filter(s => s[3] !== curGrp() && piece(s[0])).length;
  const shown = LAYER_SLOTS.map(k => [k, pc(k)]).filter(([, it]) => it && layId(it));
  const missing = SLOTS.map(s => [s, pc(s[0])]).filter(([s, it]) => it && !layId(it)).map(([s, it]) => it.name);
  const base = baseIds(pc), b = base[0], adp = base.some(id => Object.values(ADP).includes(id));
  const suit = (b === BODY ? "hologram body" + (curGrp() === "armor" ? " (no undersuit chosen)" : "") : pc("undersuit").name) + (adp ? ", hologram ADP armour in the empty armour slots" : "");
  const names = ["helmet", "hat", "eyes", "core", "jacket", "shirt", "arms", "hands", "legs", "pants", "feet", "backpack"].map(pc).filter(it => it && layId(it)).map(it => it.name);
  return `<div class="of-wcap"><small>Your outfit</small>${shown.length || names.length ? esc(names.join(" · ") || "Undersuit only") : "Nothing worn"}
    <span class="muted">on the ${esc(suit)}${missing.length ? ` · not drawn yet: ${esc(missing.join(", "))}` : ""}${other ? ` · ${other} ${curGrp() === "armor" ? "clothing" : "armour"} piece${other === 1 ? "" : "s"} hidden on this tab` : ""}</span></div>`;
}
const modeSwitch = () => { if (!OA.z) return ""; femSet(); const f = cfg.body === "f";
  return FEM.set?.size ? `<div class="of-modes"><button class="chip ${f ? "" : "on"}" data-ofbody="m" title="Male body">♂ Male</button><button class="chip ${f ? "on" : ""}" data-ofbody="f" title="Female body">♀ Female</button></div>` : ""; };
function outfitView(){
  if (!OA.z || !is3D()) return "";
  return modeSwitch() + view3d();
}

function srcTags(it){
  const t = [];
  if (it.is_lootable) t.push(`<span class="tag" title="Can be found as loot">Loot</span>`);
  if ((it.uex_prices?.purchase || []).length) t.push(`<span class="tag good" title="Sold in shops">Shop</span>`);
  if (it.is_craftable || (it.blueprint || []).length) t.push(`<span class="tag rep" title="Has a blueprint">Craft</span>`);
  return t.join("");
}
function lootFor(it){
  if (!App.desktop || !it?.is_lootable) return "";
  if (!LT[it.uuid]){
    LT[it.uuid] = {loading: true};
    App.api("/api/loot?id=" + encodeURIComponent(it.uuid)).then(d => {
      if (d?.building){ setTimeout(() => { delete LT[it.uuid]; rr(); }, 10000); return; }   // the loot index is being built: ask again
      LT[it.uuid] = {d};
    }).catch(() => { LT[it.uuid] = {d: null}; }).finally(rr);
  }
  const L = LT[it.uuid];
  if (L.loading) return `<span class="muted"><span class="spin"></span></span>`;
  const s = L.d?.sites?.[0];
  return s ? `<span class="of-best">Best drop: <b>${esc(s.name || ("Unmarked " + s.kind))}</b>${s.body ? ` · ${esc(String(s.body).trim())}` : ""} · ${esc(s.system || "")}</span>` : "";
}

/* ---------------- try-on ---------------- */
function viewTryOn(){
  loadArt();
  const o = worn();
  const items = SLOTS.map(s => piece(s[0]));
  const st = stats(items);
  const slotCard = s => {
    const it = piece(s[0]);
    return `<button class="of-slot ${UI.slot === s[0] ? "on" : ""} ${it ? "full" : ""}" data-ofslot="${s[0]}">${it ? thumb(it) : `<span class="of-img of-none"><i>+</i></span>`}
      <span class="of-st"><small>${esc(s[1])}</small>${it ? `<span class="linkish of-name" role="link" data-ofinfo="${esc(it.name)}" title="Open in Item Finder">${esc(it.name)}</span>${Inv.badge(it.name)}` : "<b>Empty</b>"}${it && cls(it) ? `<span class="muted">${esc(cls(it))}</span>` : ""}${it ? lootFor(it) : ""}</span>${it ? `<span class="of-x" data-ofoff="${s[0]}" title="Take off">✕</span>` : ""}</button>`;
  };
  const grp = SLOT[UI.slot]?.[3] || "armor", list = SLOTS.filter(s => s[3] === grp);
  const nOn = g => SLOTS.filter(s => s[3] === g && piece(s[0])).length;
  const saved = cfg.saved || [];
  let h = head("Try on", `<div class="toolbar" style="margin:0">
      <select class="inp" data-ofload><option value="">Saved outfits…</option>${saved.map((x, i) => `<option value="${i}">${esc(x.name)}</option>`).join("")}</select>
      <button class="btn ghost" data-ofsave>☆ Save outfit</button><button class="btn ghost" data-ofclear ${Object.keys(o).length ? "" : "disabled"}>Take off all</button></div>`);
  h += `<div class="of-board ${OA.z ? "wide3d" : ""}">
    <div class="of-col"><div class="of-grp">${[["armor", "Armor"], ["cloth", "Clothing"]].map(([g, l]) => `<button class="chip ${grp === g ? "on" : ""}" data-ofgrp="${g}">${l}${nOn(g) ? ` <small>${nOn(g)}</small>` : ""}</button>`).join("")}</div>${list.map(slotCard).join("")}</div>
    <div class="of-doll">${outfitView() || dollSvg()}</div>
    <div class="of-col of-statcol">${statsPanel(items, st)}</div>
  </div>`;
  h += catalogPanel(UI.slot);
  return h;
}
/* every outfit stat as a readable list (right column) */
function statsPanel(items, st){
  const core = piece("core");
  const row = (l, v, sub = "", cls2 = "") => `<div class="of-srow ${cls2}"><span>${l}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
  const bar = v => v == null ? "" : `<i class="of-sbar"><em style="width:${Math.max(0, Math.min(100, v))}%"></em></i>`;
  const NAMES = {physical: "Physical", energy: "Energy", distortion: "Distortion", thermal: "Thermal", biochemical: "Biochemical", stun: "Stun"};
  const dr = DMG.map(([k]) => { const v = pct(dmgOf(core, k)); return `<div class="of-srow"><span>${NAMES[k]}</span>${bar(v)}<b>${v == null ? "—" : v + " %"}</b></div>`; }).join("");
  const parts = [["helmet", "Head"], ["core", "Torso"], ["arms", "Arms"], ["legs", "Legs"]].map(([k, l]) => {
    const v = pct(dmgOf(piece(k), "physical")); return row(l, v == null ? "—" : v + " %", piece(k) ? esc(piece(k).name) : "nothing worn"); }).join("");
  const g = st.g ? (st.g > 0 ? "+" : "") + Math.round(st.g * 100) + " %" : "—";
  return `<div class="of-stats">
    <div class="of-shead"><small>Outfit</small><b>${esc(outfitClass())}</b><span class="muted">${st.count} piece${st.count === 1 ? "" : "s"} worn</span></div>
    <div class="of-ssec">Damage reduction ${UIx.help("From the core armor, which covers the torso. Each piece protects its own body part, listed under Physical, by body part.")}</div>${dr}
    <div class="of-ssec">Physical, by body part</div>${parts}
    <div class="of-ssec">Environment</div>
    ${row("Temperature", st.tmin != null ? `${fmtNum(st.tmin)} … ${fmtNum(st.tmax)} °C` : "—", st.tmin != null ? "widest range any worn piece reaches" : "")}
    ${row("Radiation capacity", st.radCap ? fmtNum(st.radCap) + " REM" : "—")}
    ${row("Radiation dissipation", st.radDis ? fmtNum(st.radDis, 1) + " REM/s" : "—")}
    ${row("G tolerance", g)}
    <div class="of-ssec">Load</div>
    ${row("Mass", st.count ? fmtNum(st.mass, 1) + " kg" : "—")}
    ${row("Storage", scuTxt(st.store))}
    ${row("EM signature", st.em ? fmtNum(st.em) : "—")}
  </div>`;
}
/* our own simple silhouette; worn slots light up */
function dollSvg(){
  const on = k => piece(k) ? "on" : "";
  return `<svg class="of-svg" viewBox="0 0 200 360" aria-hidden="true">
    <defs><linearGradient id="ofg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(var(--acc-rgb),.35)"/><stop offset="1" stop-color="rgba(var(--acc-rgb),.05)"/></linearGradient></defs>
    <ellipse cx="100" cy="350" rx="62" ry="7" class="of-shadow"/>
    <g class="of-body ${piece("undersuit") ? "suit" : ""}">
      <path class="p ${on("legs") || on("pants")}" d="M74 188 L70 300 L78 344 L96 344 L98 200 L102 200 L104 344 L122 344 L130 300 L126 188 Z"/>
      <path class="p ${on("core") || on("shirt") || on("jacket")}" d="M70 86 Q100 74 130 86 L138 130 L128 192 L72 192 L62 130 Z"/>
      <path class="p ${on("arms") || on("jacket")}" d="M62 92 L44 150 L38 206 L50 210 L60 158 L70 118 Z M138 92 L156 150 L162 206 L150 210 L140 158 L130 118 Z"/>
      <path class="p ${on("hands")}" d="M36 206 L52 210 L50 226 L38 224 Z M164 206 L148 210 L150 226 L162 224 Z"/>
      <path class="p ${on("feet")}" d="M76 340 L98 340 L98 354 L70 354 Z M102 340 L124 340 L130 354 L102 354 Z"/>
      <path class="p ${on("helmet") || on("hat")}" d="M100 22 C82 22 78 38 80 52 C82 66 90 76 100 76 C110 76 118 66 120 52 C122 38 118 22 100 22 Z"/>
      <rect class="p ${on("backpack")}" x="76" y="96" width="48" height="56" rx="6" opacity=".0"/>
    </g>
    ${piece("backpack") ? `<rect x="132" y="98" width="16" height="50" rx="4" class="of-pack"/>` : ""}
  </svg>`;
}

/* ---------------- catalogue ---------------- */
function filtered(key){
  const c = CAT[key]; if (!c?.list) return [];
  const q = UI.q.trim().toLowerCase();
  let list = c.list.filter(it => (!q || [it.name, maker(it), (it.tags || []).join(" ")].join(" ").toLowerCase().includes(q))
    && (UI.maker === "All" || maker(it) === UI.maker) && (UI.cls === "All" || cls(it) === UI.cls)
    && (UI.src === "All" || (UI.src === "loot" ? it.is_lootable : UI.src === "shop" ? (it.uex_prices?.purchase || []).length : (it.is_craftable || (it.blueprint || []).length))));
  let gs = UI.variants ? list.map(it => ({base: it, all: [it]})) : groups(list);
  const sorters = {name: (a, b) => a.base.name.localeCompare(b.base.name),
    dr: (a, b) => (dmgOf(a.base, "physical") ?? 9) - (dmgOf(b.base, "physical") ?? 9),
    mass: (a, b) => (massOf(a.base) || 0) - (massOf(b.base) || 0),
    store: (a, b) => scuOf(b.base) - scuOf(a.base)};
  return gs.sort(sorters[UI.sort] || sorters.name);
}
function catalogPanel(key){
  loadSlot(key);
  const c = CAT[key] || {}, s = SLOT[key];
  const makers = [...new Set((c.list || []).map(maker).filter(Boolean))].sort();
  const armour = s[3] === "armor" && key !== "undersuit" && key !== "backpack";
  let h = `<div class="panel mt of-cat"><div class="of-tabs">${SLOTS.filter(x => x[3] === s[3]).map(x => `<button class="chip ${x[0] === key ? "on" : ""}" data-ofslot="${x[0]}">${esc(x[1])}${worn()[x[0]] ? " ●" : ""}</button>`).join("")}</div>
    <div class="toolbar mt"><input class="inp grow" id="searchBox" placeholder="Search ${esc(s[1].toLowerCase())}  ( / )" value="${esc(UI.q)}" data-ofq data-fkey="ofq">
      <select class="inp" data-of="maker"><option value="All">All makers</option>${makers.map(m => `<option ${UI.maker === m ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>
      ${armour ? `<select class="inp" data-of="cls">${["All","Light","Medium","Heavy"].map(v => `<option value="${v}" ${UI.cls === v ? "selected" : ""}>${v === "All" ? "Any class" : v}</option>`).join("")}</select>` : ""}
      <select class="inp" data-of="src">${[["All","Any source"],["loot","Lootable"],["shop","Sold in shops"],["craft","Craftable"]].map(([v, l]) => `<option value="${v}" ${UI.src === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select class="inp" data-of="sort">${[["name","Name"],["dr","Most protection"],["mass","Lightest"],["store","Most storage"]].map(([v, l]) => `<option value="${v}" ${UI.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <label class="opt-chk"><input type="checkbox" class="chk" data-ofvar ${UI.variants ? "checked" : ""}> Every color ${UIx.help("Lists each color of a piece separately.")}</label></div>`;
  if (c.err) return h + `<div class="note-box bad">${esc(c.err)}</div></div>`;
  if (!c.list) return h + `<p class="muted"><span class="spin"></span> Loading ${esc(s[1].toLowerCase())}${c.pages ? ` (page ${c.page} of ${c.pages})` : ""}…</p></div>`;
  const gs = filtered(key);
  h += `<p class="muted sm">${gs.length} ${UI.variants ? "items" : "designs"} · ${c.list.length} with colors</p><div class="of-grid">${gs.slice(0, 240).map(g => itemCard(g, key)).join("")}</div>`;
  if (gs.length > 240) h += `<p class="muted">Showing 240 of ${gs.length}. Narrow the search to see the rest.</p>`;
  return h + `</div>`;
}
function itemCard(g, key){
  const it = g.base, wornId = worn()[key];
  const isOn = g.all.some(x => x.uuid === wornId);
  const drs = cls(it) ? `<span class="of-mini">${DMG.slice(0, 3).map(([k, l]) => `${l} ${pct(dmgOf(it, k)) ?? "—"}%`).join(" · ")}</span>` : "";
  const cols = g.all.length > 1 ? `<select class="inp of-col-sel" data-ofcolour="${esc(key)}">${g.all.map(x => `<option value="${esc(x.uuid)}" ${x.uuid === wornId ? "selected" : ""}>${esc(colourName(x, it))}</option>`).join("")}</select>` : "";
  return `<div class="of-card ${isOn ? "on" : ""}">${thumb(it, "lg")}<div class="of-cb"><button class="linkish of-name" data-ofinfo="${esc(it.name)}" title="Open in Item Finder">${esc(it.name)}</button>${Inv.badge(it.name)}<span class="muted">${esc(maker(it))}${cls(it) ? " · " + esc(cls(it)) : ""}${g.all.length > 1 ? ` · ${g.all.length} colors` : ""}</span>${drs}<div class="of-tags">${srcTags(it)}</div>
    <div class="of-acts">${cols}<button class="btn sm ${isOn ? "" : "ghost"}" data-ofwear="${esc(key)}|${esc(it.uuid)}">${isOn ? "✓ Wearing" : "Try on"}</button>${wornId && !isOn ? `<button class="btn sm ghost" data-ofvs="${esc(key)}|${esc(it.uuid)}" title="Compare with what you're wearing now">⇄</button>` : ""}<button class="btn sm ghost" data-ofinfo="${esc(it.name)}" title="Where to get it (Item Finder)">⌖</button></div></div></div>`;
}

/* ---------------- compare popup: the worn piece vs a candidate for the same slot ----------------
   Only offered when the slot already holds something. Left: the outfit as worn; right: the same outfit with the
   candidate swapped in (3D with the cameras moving together, or the 2D stacked pictures). Below, the two pieces'
   stats and what the swap does to the outfit totals. Close keeps the outfit; Apply wears the candidate. */
const pieceRows = () => [
  ["Maker", it => esc(maker(it) || "—")], ["Class", it => esc(cls(it) || "—")],
  ["Mass", it => massOf(it) != null ? fmtNum(massOf(it), 2) + " kg" : "—", it => -(massOf(it) || 0)],
  ...DMG.map(([k]) => [{physical: "Physical", energy: "Energy", distortion: "Distortion", thermal: "Thermal", biochemical: "Biochemical", stun: "Stun"}[k],
    it => { const v = pct(dmgOf(it, k)); return v == null ? "—" : v + " %"; }, it => pct(dmgOf(it, k)) ?? -1]),
  ["Temperature", it => { const c = cloth(it); return c.temp_resistance_min != null ? `${fmtNum(c.temp_resistance_min)} … ${fmtNum(c.temp_resistance_max)} °C` : "—"; }, it => (+cloth(it).temp_resistance_max || 0) - (+cloth(it).temp_resistance_min || 0)],
  ["Radiation", it => { const r = cloth(it).radiation_resistance; return r ? `${fmtNum(r.maximum_radiation_capacity)} REM · ${fmtNum(r.radiation_dissipation_rate, 1)}/s` : "—"; }, it => +(cloth(it).radiation_resistance?.maximum_radiation_capacity || 0)],
  ["Storage", it => scuTxt(scuOf(it)), it => scuOf(it)],
  ["EM signature", it => cloth(it).signature?.electromagnetic ?? "—", it => -(+(cloth(it).signature?.electromagnetic || 0))],
  ["G tolerance", it => { const g = cloth(it).gforce_resistance; return g ? (g > 0 ? "+" : "") + Math.round(g * 100) + " %" : "—"; }, it => +(cloth(it).gforce_resistance || 0)],
  ["Get it", it => srcTags(it) || "—"],
];
const VS = {key: "", uuid: ""};
function openVs(key, uuid){
  const cur = piece(key), cand = find(uuid); if (!cur || !cand) return;
  VS.key = key; VS.uuid = uuid;
  const pfB = k => k === key ? cand : piece(k);
  const a = stats(SLOTS.map(s => piece(s[0]))), b = stats(SLOTS.map(s => pfB(s[0])));
  const cell = (v, better) => `<td class="${better ? "best" : ""}">${v}</td>`;
  const rows = pieceRows().map(([l, f, score]) => { const x = score?.(cur), y = score?.(cand);
    return `<tr><td class="muted">${l}</td>${cell(f(cur), score && x > y)}${cell(f(cand), score && y > x)}</tr>`; }).join("");
  const dl = (v, unit, dig, goodUp) => { if (!v) return ""; const up = v > 0; return ` <small class="${up === goodUp ? "of-up" : "of-dn"}">${up ? "+" : "−"}${fmtNum(Math.abs(v), dig)}${unit}</small>`; };
  const coreA = pct(dmgOf(piece("core"), "physical")), coreB = pct(dmgOf(pfB("core"), "physical"));
  const tot = [
    ["Mass", fmtNum(a.mass, 1) + " kg", fmtNum(b.mass, 1) + " kg" + dl(b.mass - a.mass, " kg", 1, false)],
    ["Storage", scuTxt(a.store), scuTxt(b.store) + (b.store !== a.store ? ` <small class="${b.store > a.store ? "of-up" : "of-dn"}">${b.store > a.store ? "more" : "less"}</small>` : "")],
    ["Radiation capacity", a.radCap ? fmtNum(a.radCap) + " REM" : "—", (b.radCap ? fmtNum(b.radCap) + " REM" : "—") + dl(b.radCap - a.radCap, " REM", 0, true)],
    ["EM signature", a.em ? fmtNum(a.em) : "—", (b.em ? fmtNum(b.em) : "—") + dl(b.em - a.em, "", 0, false)],
    ["Temperature", a.tmin != null ? `${fmtNum(a.tmin)} … ${fmtNum(a.tmax)} °C` : "—", b.tmin != null ? `${fmtNum(b.tmin)} … ${fmtNum(b.tmax)} °C` : "—"],
    ["Torso physical DR", coreA == null ? "—" : coreA + " %", (coreB == null ? "—" : coreB + " %") + dl((coreB ?? 0) - (coreA ?? 0), " %", 0, true)],
  ].map(([l, x, y]) => `<tr><td class="muted">${l}</td><td>${x}</td><td>${y}</td></tr>`).join("");
  const stage = (id, V, label, it) => OA.z
    ? `<div class="of-cmpcol"><div class="of-cmplbl">${label}</div><div class="of-stage of-stage3d" id="${id}"><span class="of-3dbusy ${V.busy || !V.viewer ? "on" : ""}"><span class="spin"></span></span></div><div class="of-vsn">${esc(it.name)}</div></div>`
    : `<div class="of-cmpcol"><div class="of-cmplbl">${label}</div><div class="of-vsthumb">${thumb(it, "lg")}</div><div class="of-vsn">${esc(it.name)}</div></div>`;
  const body = `<div class="of-vs"><div class="of-vsl">
    <div class="of-cmppair">${stage("ofCmpA", VA, "Wearing now", cur)}${stage("ofCmpB", VB, "With this " + esc(SLOT[key][1].toLowerCase()), cand)}</div>
    ${OA.z ? `<div class="of-cmphead"><span class="muted">Drag either view: the cameras move together</span><button class="btn sm ghost" data-ofvshome>⟲ Reset view</button></div>` : ""}</div>
    <div class="of-vstbls"><div class="tbl-wrap"><table class="tbl of-cmp"><thead><tr><th>${esc(SLOT[key][1])}</th><th>Now</th><th>New</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="tbl-wrap"><table class="tbl of-cmp"><thead><tr><th>Whole outfit</th><th>Now</th><th>After the swap</th></tr></thead><tbody>${tot}</tbody></table></div></div></div>`;
  App.modal("Compare " + SLOT[key][1].toLowerCase(), body, [
    {label: "Close", cls: "ghost"},
    {label: "Apply", cls: "primary", onClick: () => { wear(key, uuid); App.toast("Wearing " + cand.name); rr(); }}]);
  $("#modal .panel")?.classList.add("of-vsm");
  const grp = SLOT[key][3], sty = pf => anyDrawn(pf) ? "body" : "holo";
  setTimeout(() => {
    if (!$("#ofCmpA") || !OA.z) return;
    mountView(VA, "#ofCmpA", ids3d(piece, grp), {onCamera: syncTo(VB)}, sty(piece), bodyIds(piece, grp));
    mountView(VB, "#ofCmpB", ids3d(pfB, grp), {onCamera: syncTo(VA)}, sty(pfB), bodyIds(pfB, grp));
  }, 0);
}

/* ---------------- saved ---------------- */
function viewSaved(){
  loadArt();
  const saved = cfg.saved || [];
  let h = head("Saved outfits");
  if (!saved.length) return h + UIx.empty("☆", "No saved outfits", "");
  return h + `<div class="of-saved">${saved.map((x, i) => {
    const its = SLOTS.map(s => x.slots[s[0]] ? find(x.slots[s[0]]) : null).filter(Boolean);
    const st = stats(its);
    return `<div class="panel of-sv"><div class="of-svh"><b>${esc(x.name)}</b><span class="muted">${its.length} pieces · ${fmtNum(st.mass, 1)} kg · ${scuTxt(st.store)}</span><div class="sp"></div>
      <button class="btn sm" data-ofuse="${i}">Wear</button><button class="btn sm ghost" data-ofdel="${i}">Delete</button></div>
      <div class="of-strip">${its.map(it => `<span title="${esc(it.name)}">${thumb(it)}</span>`).join("")}</div></div>`;
  }).join("")}</div>`;
}
function viewAbout(){
  loadArt();
  return head("Data Source") + `<div class="grid2"><div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Protection, temperature, radiation, signatures, storage and mass come from your own game files${typeof ItemDB !== "undefined" && ItemDB.has("armor") ? "" : " once they're read (desktop app)"}. The list of pieces, makers, shops and loot come from the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>.</p>
    <p class="hint">The 3D outfit is drawn from the game's own models, materials and palettes${OA.idx ? ` (${Object.keys(OA.idx).length.toLocaleString()} pieces)` : ""}, using three.js (MIT license). Pictures are snapshots of the same models; newer pieces use the Star Citizen Wiki's (<a href="https://starcitizen.tools">starcitizen.tools</a>, CC BY-SA 4.0).</p>
    <p class="hint">"Best drop" uses the loot locations from your game files, the same as Item Finder.</p></div>
    <div class="panel"><div class="panel-title">How totals work</div>
    <p class="hint" style="margin-top:0">Outfit totals add up mass, storage, radiation protection, EM signature and G tolerance across what you wear. The temperature range is the widest any worn piece reaches.</p>
    <p class="hint">Damage reduction is the core armor's, which covers the torso. Each piece protects its own body part.</p></div></div>`;
}

/* ---------------- events ---------------- */
function rr(){ if (App.cur?.id === "outfits") App.queueRender(); }
function wear(key, uuid){
  const it = find(uuid); if (!it) return;
  worn()[key] = uuid; remember(it); App.saveSettings();
}
function onClick(e){
  const t = e.target;
  const inf = t.closest("[data-ofinfo]"); if (inf){ e.stopPropagation(); return App.byId.items?.searchFor(inf.dataset.ofinfo); }
  const off = t.closest("[data-ofoff]"); if (off){ e.stopPropagation(); delete worn()[off.dataset.ofoff]; App.saveSettings(); return rr(); }
  const gp = t.closest("[data-ofgrp]"); if (gp){ const g = gp.dataset.ofgrp; if (SLOT[UI.slot][3] !== g){ UI.slot = (SLOTS.find(x => x[3] === g && piece(x[0])) || SLOTS.find(x => x[3] === g))[0]; UI.maker = "All"; UI.cls = "All"; App.render(); App.pushHistory(); } return; }
  const sl = t.closest("[data-ofslot]"); if (sl){ if (UI.slot !== sl.dataset.ofslot){ UI.slot = sl.dataset.ofslot; UI.maker = "All"; UI.cls = "All"; App.render(); App.pushHistory(); } return; }
  const vs = t.closest("[data-ofvs]"); if (vs){ const [k, id] = vs.dataset.ofvs.split("|"); const sel = vs.closest(".of-card")?.querySelector("[data-ofcolour]"); return openVs(k, sel ? sel.value : id); }
  const w = t.closest("[data-ofwear]"); if (w){ const [k, id] = w.dataset.ofwear.split("|"); const sel = w.closest(".of-card")?.querySelector("[data-ofcolour]"); wear(k, sel ? sel.value : id); return rr(); }

  const mb = t.closest("[data-ofbody]"); if (mb){ cfg.body = mb.dataset.ofbody; App.saveSettings(); return rr(); }
  if (t.closest("[data-of3dhome]")){ V3.viewer?.home(); return; }
  if (t.closest("[data-ofclear]")){ cfg.outfit = {}; App.saveSettings(); return rr(); }
  if (t.closest("[data-ofsave]")){
    if (!Object.keys(worn()).length) return App.toast("Put something on first.", true);
    App.modal("Save outfit", `<input class="inp" id="ofName" style="width:100%" placeholder="Name, e.g. Pyro bunker run" value="${esc(outfitClass() + " " + new Date().toLocaleDateString())}">`, [
      {label: "Cancel", cls: "ghost"},
      {label: "Save", onClick: () => { const n = ($("#ofName")?.value || "").trim() || "Outfit"; cfg.saved = cfg.saved || []; cfg.saved.unshift({name: n, slots: {...worn()}, at: Date.now()}); App.saveSettings(); App.toast("Saved " + n); rr(); }}]);
    setTimeout(() => $("#ofName")?.select(), 30); return;
  }
  const us = t.closest("[data-ofuse]"); if (us){ cfg.outfit = {...cfg.saved[+us.dataset.ofuse].slots}; App.saveSettings(); UI.view = "tryon"; App.render(); App.pushHistory(); return; }
  const dl = t.closest("[data-ofdel]"); if (dl){ cfg.saved.splice(+dl.dataset.ofdel, 1); App.saveSettings(); return rr(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.of){ UI[t.dataset.of] = t.value; return rr(); }
  if (t.dataset.ofvar !== undefined){ UI.variants = t.checked; return rr(); }
  if (t.dataset.ofcolour !== undefined){ const k = t.dataset.ofcolour; if (t.closest(".of-card")?.classList.contains("on")) { wear(k, t.value); rr(); } return; }
  if (t.dataset.ofload !== undefined && t.value !== ""){ cfg.outfit = {...cfg.saved[+t.value].slots}; App.saveSettings(); return rr(); }
}
function onInput(e){ if (e.target.dataset.ofq !== undefined){ UI.q = e.target.value; rr(); } }

App.register({
  prefetch: async () => { await loadArt(); for (const s of SLOTS) await loadSlot(s[0]); },
  id: "outfits", name: "Outfits", tagline: "Armor & clothing", icon: "⛉", theme: "outfits", rgb: "200,184,120",
  desc: "Put an outfit together, see its combined protection and stats, and save loadouts.",
  ui: UI,
  init(){ cfg = App.sec("outfits"); },
  /* Try on › Armour / Clothing › one entry per slot. Comparing a piece is the ⇄ popup on catalogue cards. */
  nav: () => [["Outfits"], ["tryon","⛨","Try on", Object.keys(worn()).length || ""], ["saved","☆","Saved outfits", (cfg.saved || []).length || ""], ["About"], ["about","ⓘ","Data Source"]],
  current: () => UI.view === "about" || UI.view === "saved" ? UI.view : "tryon",
  navGroupOf: key => "grp:" + (SLOT[String(key).slice(5)]?.[3] || ""),
  onNav: key => {
    const m = String(key).match(/^(slot|grp):(\w+)$/);
    if (m && m[1] === "slot" && SLOT[m[2]]){ UI.view = "tryon"; if (UI.slot !== m[2]){ UI.slot = m[2]; UI.maker = "All"; UI.cls = "All"; } }
    else if (m && m[1] === "grp"){ UI.view = "tryon"; if (SLOT[UI.slot][3] !== m[2]){ UI.slot = (SLOTS.find(x => x[3] === m[2] && piece(x[0])) || SLOTS.find(x => x[3] === m[2]))[0]; UI.maker = "All"; UI.cls = "All"; } }
    else UI.view = key === "compare" || key === "tryon" ? "tryon" : key;
  },
  render: () => ({tryon: viewTryOn, saved: viewSaved, about: viewAbout}[UI.view] || viewTryOn)(),
  onClick, onChange, onInput,
  onModalClick: e => { if (e.target.closest("[data-ofvshome]")){ VA.viewer?.home(); VB.viewer?.home(); } },
  onSync: type => { if (type === "settings") cfg = App.sec("outfits"); },
  focusSearch: () => { if (UI.view !== "tryon"){ UI.view = "tryon"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  sideFoot: () => "STATS AND RENDERS FROM THE GAME FILES<br>PIECE LIST VIA STAR CITIZEN WIKI API",
});
})();

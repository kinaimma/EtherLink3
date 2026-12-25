"use strict";
/* Shared inventory (window.Inv): one store of what you own and where, used by every module.
   Item Tracker edits it directly; Wikelo keeps its materials here (tagged "wikelo"); Shipyard,
   Armory, Outfits and Regolith read it to show "N in stock at …".
   Saved in ether-link-settings.json (section "inventory"), so every window sees the same data.

   items: { "<item name>": [ {id, loc, qty, for, note, at} ] }   one entry per place it's stored
     for: "" (general) or a module tag ("wikelo"); note: free text
   Also here, shared by every module: the storage-location list (UEX terminals + Regolith bodies)
   and an item search across all the app's catalogues (Wikelo materials, ores, UEX commodities, wiki items). */
(() => {
const T = s => String(s ?? "").trim();
const norm = s => T(s).toLowerCase();
let cfg = null;
/* items is keyed by whatever the user typed, so it's kept prototype-less: "constructor" or "__proto__"
   are just item names (stress test 12-20). Re-checked when another window's sync swaps the section in. */
function cleanItems(o){
  const out = Object.create(null);
  if (o && typeof o === "object" && !Array.isArray(o)) for (const k of Object.keys(o)) if (Array.isArray(o[k])) out[k] = o[k].filter(x => x && typeof x === "object");
  return out;
}
// also when another window's sync filled the same section object in place (App._adopt) with a plain items object
const sec = () => { const s = App.sec("inventory"); if (s !== cfg || !s.items || Object.getPrototypeOf(s.items) !== null){ cfg = s; cfg.items = cleanItems(cfg.items); cfg.v ||= 1; } return cfg; };
const listeners = new Set();
let saveT = 0;
function changed(){
  clearTimeout(saveT); saveT = setTimeout(() => App.saveSettings(), 250);
  for (const f of listeners){ try { f(); } catch(e){ console.error(e); } }
}
/* quantities: a number from 0 to a billion ("1e400" or "-5" typed in a box can't break totals or the save) */
const qn = v => Math.min(1e9, Math.max(0, +v || 0));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
/* item names are matched case-insensitively; the first spelling saved is kept */
function keyOf(name){ const n = norm(name), it = sec().items; if (it[name]) return name; return Object.keys(it).find(k => norm(k) === n) || T(name); }

const Inv = {
  onChange(f){ listeners.add(f); return () => listeners.delete(f); },
  /* ---- reading ---- */
  items(){ return Object.keys(sec().items).filter(k => sec().items[k]?.length).sort((a, b) => a.localeCompare(b)); },
  stacks(name, tag){ const s = sec().items[keyOf(name)] || []; return tag === undefined ? s : s.filter(x => (x.for || "") === tag); },
  total(name, tag){ return +Inv.stacks(name, tag).reduce((a, x) => a + (+x.qty || 0), 0).toFixed(3); },
  /* stacks you hold for something else (or nothing): what another module could borrow */
  others(name, tag){ return (sec().items[keyOf(name)] || []).filter(x => (x.for || "") !== tag && (+x.qty || 0) > 0); },
  /* "12 at HUR-L2 · 30 at Nyx Gateway" */
  summary(name, tag, unit = ""){ return Inv.stacks(name, tag).filter(x => x.qty || x.loc).map(x => `${fmt(+x.qty || 0)}${unit ? " " + unit : ""}${x.loc ? " at " + x.loc : ""}`).join(" · "); },
  locationsUsed(){ const s = new Set(); for (const k in sec().items) for (const x of sec().items[k]) if (T(x.loc)) s.add(T(x.loc)); return [...s].sort((a, b) => a.localeCompare(b)); },
  byLocation(tag){
    const g = {};
    for (const k in sec().items) for (const x of sec().items[k]){ if (tag !== undefined && (x.for || "") !== tag) continue; (g[T(x.loc) || "— Unassigned —"] ||= []).push([k, x]); }
    return g;
  },
  /* ---- writing ---- */
  /* add qty at a place; merges with an existing entry for the same place and purpose */
  add(name, loc, qty, opts = {}){
    const k = keyOf(name); if (!k) return;
    const list = sec().items[k] ||= [], tag = opts.for || "";
    const hit = list.find(x => norm(x.loc) === norm(loc) && (x.for || "") === tag);
    if (hit){ hit.qty = +qn((+hit.qty || 0) + qn(qty)).toFixed(3); if (opts.note) hit.note = opts.note; hit.at = Date.now(); }
    else list.push({id: uid(), loc: T(loc), qty: +qn(qty).toFixed(3), for: tag, note: opts.note || "", at: Date.now()});
    Inv._clean(k); changed();
  },
  update(name, id, patch){
    const k = keyOf(name), x = (sec().items[k] || []).find(s => s.id === id); if (!x) return;
    Object.assign(x, patch, {at: Date.now()}); if ("qty" in patch) x.qty = +qn(x.qty).toFixed(3);
    if ("loc" in patch) x.loc = T(x.loc);
    /* two entries now at the same place for the same purpose: fold them together */
    const list = sec().items[k], twin = list.find(s => s !== x && norm(s.loc) === norm(x.loc) && (s.for || "") === (x.for || ""));
    if (twin){ twin.qty = +((+twin.qty || 0) + (+x.qty || 0)).toFixed(3); list.splice(list.indexOf(x), 1); }
    Inv._clean(k); changed();
  },
  remove(name, id){ const k = keyOf(name), list = sec().items[k]; if (!list) return; const i = list.findIndex(s => s.id === id); if (i >= 0) list.splice(i, 1); Inv._clean(k); changed(); },
  /* set the total held for a purpose: grows or shrinks its entries (newest first when shrinking) */
  setTotal(name, v, tag = ""){
    const k = keyOf(name); v = qn(v);
    const list = sec().items[k] ||= [], mine = list.filter(x => (x.for || "") === tag);
    let d = +(v - mine.reduce((a, x) => a + (+x.qty || 0), 0)).toFixed(3);
    if (d > 0){ const t = mine.find(x => !x.loc) || mine[0]; if (t) t.qty = +((+t.qty || 0) + d).toFixed(3); else list.push({id: uid(), loc: "", qty: d, for: tag, note: "", at: Date.now()}); }
    else for (const x of mine.slice().reverse()){ if (d >= 0) break; const take = Math.min(+x.qty || 0, -d); x.qty = +((+x.qty || 0) - take).toFixed(3); d += take; }
    Inv._clean(k); changed();
  },
  /* move held stacks to another purpose (e.g. "use these for Wikelo") */
  retag(name, ids, tag){
    const k = keyOf(name), list = sec().items[k] || [];
    for (const x of list) if (ids.includes(x.id)){
      const twin = list.find(s => s !== x && norm(s.loc) === norm(x.loc) && (s.for || "") === tag);
      if (twin){ twin.qty = +((+twin.qty || 0) + (+x.qty || 0)).toFixed(3); x.qty = 0; } else x.for = tag;
    }
    Inv._clean(k, true); changed();
  },
  /* replace everything held for one purpose (used when a module imports its own save file) */
  replaceTagged(tag, rows){
    const it = sec().items;
    for (const k of Object.keys(it)){ it[k] = it[k].filter(x => (x.for || "") !== tag); if (!it[k].length) delete it[k]; }
    for (const r of rows) for (const s of r.stacks) if ((+s.qty || 0) || T(s.loc)){ const k = keyOf(r.item); (it[k] ||= []).push({id: uid(), loc: T(s.loc), qty: +(+s.qty || 0).toFixed(3), for: tag, note: s.note || "", at: Date.now()}); }
    changed();
  },
  _clean(k, zeroOnly){
    const it = sec().items; if (!it[k]) return;
    /* an entry with nothing in it and no place is dropped; one with a place but 0 is kept until removed (unless retagging) */
    it[k] = it[k].filter(x => (+x.qty || 0) > 0 || (!zeroOnly && T(x.loc)));
    if (!it[k].length) delete it[k];
  },
  get flags(){ return sec(); },
};

/* ---------- storage locations (shared; moved here from Wikelo) ----------
   Cities and stations from UEX's terminal list (refreshed every 12 h), planets and moons from Regolith's
   table. Temporary sites (Onyx facilities, ASD labs, wrecks, events) are left out. */
const SYS3 = ["Stanton", "Pyro", "Nyx"];
const TEMP_RE = /onyx|\basd\b|facility|research|\blab\b|labs\b|wreck|derelict|contested|bunker|event|distribution|hathor|graveyard|crash|abandoned|outpost|drop ?point/i;
const FALLBACK = {
  Stanton: {cities: ["Area18", "Lorville", "New Babbage", "Orison"], stations: ["Baijini Point", "Everus Harbor", "Port Tressler", "Seraphim Station", "Grim HEX", "ARC-L1", "ARC-L2", "ARC-L3", "ARC-L4", "ARC-L5", "CRU-L1", "CRU-L4", "CRU-L5", "HUR-L1", "HUR-L2", "HUR-L3", "HUR-L4", "HUR-L5", "MIC-L1", "MIC-L2", "MIC-L3", "MIC-L4", "MIC-L5", "Pyro Gateway", "Nyx Gateway"]},
  Pyro: {cities: [], stations: ["Checkmate", "Endgame", "Gaslight", "Orbituary", "Patch City", "Rat's Nest", "Ruin Station", "Starlight Service Station", "Stanton Gateway"]},
  Nyx: {cities: ["Levski"], stations: ["Stanton Gateway"]},
};
const LOCS = {src: "built-in", data: FALLBACK, loading: false};
const OTHER = ["On my ship", "Carried with me", "Home hangar"];
async function loadLocations(){
  if (LOCS.loading || LOCS.src === "uex" || !App.desktop) return;
  LOCS.loading = true;
  try {
    const r = await App.api("/api/uex?p=" + encodeURIComponent("/terminals"));
    const terms = Array.isArray(r) ? r : (r?.data || []);
    const out = {}; for (const sy of SYS3) out[sy] = {cities: new Set(), stations: new Set()};
    for (const t of terms){
      const sy = SYS3.find(x => x === (t.star_system_name || "")); if (!sy || t.is_player_owned == 1) continue;
      if (t.city_name && !TEMP_RE.test(t.city_name)) out[sy].cities.add(t.city_name.trim());
      if (t.space_station_name && !TEMP_RE.test(t.space_station_name)) out[sy].stations.add(t.space_station_name.trim());
    }
    if (SYS3.some(sy => out[sy].cities.size + out[sy].stations.size)){
      LOCS.data = Object.fromEntries(SYS3.map(sy => [sy, {cities: [...out[sy].cities].sort(), stations: [...out[sy].stations].sort()}]));
      LOCS.src = "uex"; App.queueRender();
    }
  } catch(e){ /* keep the built-in list */ }
  LOCS.loading = false;
}
function bodiesOf(sys){ try { return MN_LOCATIONS_RAW.filter(r => r[0] === sys && /planet|moon/i.test(r[2]) && !TEMP_RE.test(r[1])).map(r => r[1]).sort(); } catch(e){ return []; } }
function locNames(){ loadLocations(); const out = []; for (const sy of SYS3){ const d = LOCS.data[sy] || {cities: [], stations: []}; out.push(...d.cities, ...d.stations, ...bodiesOf(sy)); } return [...new Set(out.concat(OTHER, Inv.locationsUsed()))]; }
/* <select> of every storage location; attrs is the rest of the tag (data-… hooks) */
function locSelect(cur, attrs = "", placeholder = "Stored at…"){
  loadLocations(); cur = T(cur);
  const known = new Set(locNames());
  const opt = v => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(v)}</option>`;
  let h = `<select class="inp loc ${cur ? "has" : ""}" ${attrs}><option value="">${esc(placeholder)}</option>`;
  if (cur && !known.has(cur)) h += `<option value="${esc(cur)}" selected>${esc(cur)}</option>`;
  for (const sy of SYS3){
    const d = LOCS.data[sy] || {cities: [], stations: []}, b = bodiesOf(sy);
    if (d.cities.length) h += `<optgroup label="${sy} · cities">${d.cities.map(opt).join("")}</optgroup>`;
    if (d.stations.length) h += `<optgroup label="${sy} · stations">${d.stations.map(opt).join("")}</optgroup>`;
    if (b.length) h += `<optgroup label="${sy} · planets & moons">${b.map(opt).join("")}</optgroup>`;
  }
  const mine = Inv.locationsUsed().filter(x => !SYS3.some(sy => [...(LOCS.data[sy]?.cities || []), ...(LOCS.data[sy]?.stations || []), ...bodiesOf(sy)].includes(x)) && !OTHER.includes(x));
  return h + `<optgroup label="Other">${OTHER.concat(mine).map(opt).join("")}</optgroup><option value="__new">＋ Type a new place…</option></select>`;
}
Inv.locSelect = locSelect; Inv.locNames = locNames; Inv.loadLocations = loadLocations; Inv.LOCS = LOCS;

/* ---------- type-to-search for every place dropdown (select.loc) ----------
   Clicking a place dropdown opens a search box with the same list, grouped as before: type part of a name ("hur l2",
   "levski", "babbage") and pick with Enter/arrows or a click. The real <select> stays underneath, so saving reads it as before. */
let LP = null;
const lpn = x => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();   // "HUR-L2" matches "hur l2" and "hurl2"
function lpClose(){ if (LP){ LP.el.remove(); LP = null; } }
function lpOpen(sel){
  lpClose();
  const items = []; let grp = "";
  for (const o of sel.querySelectorAll("option")){ const g = o.parentElement.tagName === "OPTGROUP" ? o.parentElement.label : ""; items.push({v: o.value, t: o.textContent, g}); }
  const el = document.createElement("div"); el.className = "loc-pop";
  el.innerHTML = `<input class="inp" placeholder="Type to search places…" autocomplete="off"><div class="loc-list"></div>`;
  document.body.appendChild(el);
  const r = sel.getBoundingClientRect(), below = window.innerHeight - r.bottom;
  el.style.left = r.left + "px"; el.style.width = Math.max(r.width, 260) + "px";
  if (below > 300 || below > r.top){ el.style.top = r.bottom + 2 + "px"; el.style.maxHeight = Math.max(180, below - 12) + "px"; }
  else { el.style.bottom = (window.innerHeight - r.top + 2) + "px"; el.style.maxHeight = Math.max(180, r.top - 12) + "px"; }
  const inp = el.querySelector("input"), list = el.querySelector(".loc-list");
  LP = {el, sel, act: 0, shown: []};
  const draw = () => {
    const w = lpn(inp.value).split(" ").filter(Boolean);
    LP.shown = items.filter(x => { if (x.v === "") return false; const h = lpn(x.t + " " + x.g); return w.every(k => h.includes(k) || h.replace(/ /g, "").includes(k)); });
    if (!w.length) LP.shown = items.filter(x => x.v !== "");
    LP.act = Math.min(LP.act, Math.max(0, LP.shown.length - 1)); grp = null;
    list.innerHTML = LP.shown.length ? LP.shown.map((x, i) => { const head = x.g !== grp ? `<div class="loc-g">${esc((grp = x.g) || "")}</div>` : "";
      return head + `<div class="loc-o ${i === LP.act ? "act" : ""} ${x.v === sel.value ? "cur" : ""}" data-i="${i}">${esc(x.t)}</div>`; }).join("")
      : `<div class="loc-none">No place matches. Pick “＋ Type a new place…” to add your own.</div>`;
    const a = list.querySelector(".act"); if (a){ if (a.offsetTop < list.scrollTop) list.scrollTop = a.offsetTop - 24; else if (a.offsetTop + a.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = a.offsetTop + a.offsetHeight - list.clientHeight; }
  };
  const pick = i => { const x = LP?.shown[i]; if (!x) return; sel.value = x.v; sel.classList.toggle("has", !!x.v); lpClose(); sel.dispatchEvent(new Event("change", {bubbles: true})); sel.dispatchEvent(new Event("input", {bubbles: true})); };
  inp.addEventListener("input", () => { LP.act = 0; draw(); });
  inp.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp"){ e.preventDefault(); LP.act = Math.max(0, Math.min(LP.shown.length - 1, LP.act + (e.key === "ArrowDown" ? 1 : -1))); draw(); }
    else if (e.key === "Enter"){ e.preventDefault(); e.stopPropagation(); pick(LP.act); }
    else if (e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); lpClose(); sel.focus(); }
    else if (e.key === "Tab") lpClose();
  });
  list.addEventListener("mousedown", e => { const o = e.target.closest(".loc-o"); if (o){ e.preventDefault(); pick(+o.dataset.i); } });
  draw(); inp.focus({preventScroll: true}); LP.t0 = Date.now();
}
document.addEventListener("mousedown", e => {
  const s = e.target.closest?.("select.loc");
  if (s && !s.disabled){ e.preventDefault(); if (LP?.sel === s) lpClose(); else lpOpen(s); return; }
  if (LP && !e.target.closest(".loc-pop")) lpClose();
}, true);
document.addEventListener("keydown", e => {                                  // keyboard users: typing a letter or Enter/Space on the dropdown opens the search
  const s = e.target.matches?.("select.loc") && e.target; if (!s || LP) return;
  if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)){
    e.preventDefault(); lpOpen(s); if (e.key.length === 1 && e.key !== " "){ const i = LP.el.querySelector("input"); i.value = e.key; i.dispatchEvent(new Event("input")); } }
}, true);
window.addEventListener("resize", lpClose); document.addEventListener("scroll", e => { if (LP && Date.now() - LP.t0 > 250 && !LP.el.contains(e.target)) lpClose(); }, true);

/* ---------- item search across the app's catalogues ----------
   Modules register what they know (Inv.addCatalog("wikelo", () => [{name, kind}])); UEX commodities and the
   wiki's item search fill in the rest. */
const CAT = new Map();
const COM = {list: null, loading: false};
Inv.addCatalog = (src, fn) => CAT.set(src, fn);
async function loadCommodities(){
  if (COM.list || COM.loading || !App.desktop) return;
  COM.loading = true;
  try { const r = await App.api("/api/uex?p=" + encodeURIComponent("/commodities")); COM.list = (Array.isArray(r) ? r : r?.data || []).map(c => ({name: c.name, kind: c.kind || "Commodity"})).filter(c => c.name); } catch(e){ COM.list = []; }
  COM.loading = false;
}
const WIKI = {q: "", res: [], busy: false, t: 0};
/* local matches now; wiki items arrive a moment later (cb is called again) */
Inv.search = (q, cb) => {
  loadCommodities(); q = norm(q);
  const seen = new Set(), out = [];
  const push = (name, kind) => { const n = norm(name); if (!n || seen.has(n)) return; seen.add(n); out.push({name, kind}); };
  for (const k of Inv.items()) if (!q || norm(k).includes(q)) push(k, "In your inventory");
  for (const [src, fn] of CAT){ let l = []; try { l = fn() || []; } catch(e){} for (const x of l) if (!q || norm(x.name).includes(q)) push(x.name, x.kind || src); }
  for (const c of COM.list || []) if (!q || norm(c.name).includes(q)) push(c.name, c.kind);
  if (q.length >= 3 && App.desktop && cb){
    clearTimeout(WIKI.t);
    if (WIKI.q === q) for (const x of WIKI.res) push(x.name, x.kind);
    else WIKI.t = setTimeout(async () => {
      try { const r = await App.wiki("/api/items", {"filter[query]": q, "page[size]": 30}); WIKI.q = q; WIKI.res = (r.data || []).map(x => ({name: x.name, kind: [x.type, x.sub_type].filter(Boolean).join(" · ").replace(/_/g, " ")})).filter(x => x.name && !/<=|placeholder/i.test(x.name)); cb(); } catch(e){}
    }, 300);
  }
  return out.slice(0, 80);
};

/* ---------- shared widget: where an item is kept (location chips + add) ----------
   Inv.stacksUI(name, {for, unit}) renders the entries; clicks and edits are handled here, so any module can show it. */
Inv.stacksUI = (name, o = {}) => {
  const tag = o.for || "", list = o.all ? Inv.stacks(name) : Inv.stacks(name, tag), unit = o.unit ? " " + o.unit : "";
  const forLbl = f => f ? `<i class="inv-for">for ${esc({wikelo: "Wikelo"}[f] || f)}</i>` : "";
  const k = esc(name), t = esc(tag);
  const chips = list.map(x => `<span class="inv-chip ${x.loc ? "" : "unset"}" title="${esc(x.note || "")}"><b>${fmt(+x.qty || 0)}${esc(unit)}</b>${esc(x.loc || "no place set")}${o.all ? forLbl(x.for) : ""}${x.note ? ` <i class="inv-note">${esc(x.note)}</i>` : ""}
    <button class="inv-x" data-inv-edit="${esc(x.id)}" data-inv-item="${k}" data-inv-for="${t}" title="Change">✎</button><button class="inv-x" data-inv-rm="${esc(x.id)}" data-inv-item="${k}" title="Remove">✕</button></span>`).join("");
  const others = o.borrow === false || o.all ? [] : Inv.others(name, tag);
  const offer = others.length && tag ? `<button class="inv-offer" data-inv-borrow="${k}" data-inv-for="${t}" title="You have this in Item Tracker for something else">＋ ${fmt(others.reduce((a, x) => a + (+x.qty || 0), 0))}${esc(unit)} in Item Tracker (${esc([...new Set(others.map(x => x.loc || "no place"))].join(", "))}) · use?</button>` : "";
  return `<div class="inv-stacks">${chips}<button class="inv-add" data-inv-add="${k}" data-inv-for="${t}" data-inv-unit="${esc(o.unit || "")}" title="Add a place where you keep it">＋ Place</button>${offer}</div>`;
};
function stackDialog(name, tag, unit, x){
  const sel = locSelect(x?.loc || "", `id="invLoc" style="width:100%"`, "Where is it?");
  App.modal(x ? `Edit · ${name}` : `Where do you keep ${name}?`, `<div class="field"><label>Place</label>${sel}<input class="inp mt" id="invLocNew" placeholder="New place name" style="width:100%;display:none"></div>
    <div class="field"><label>Quantity${unit ? " (" + esc(unit) + ")" : ""}</label><input class="inp" id="invQty" type="text" inputmode="decimal" value="${x ? fmt(+x.qty || 0) : ""}" style="width:100%"></div>
    <div class="field"><label>Note (optional)</label><input class="inp" id="invNote" value="${esc(x?.note || "")}" style="width:100%"></div>`,
    [{label: "Cancel", cls: "ghost"}, {label: "Save", cls: "primary", onClick: () => {
      const s = document.getElementById("invLoc").value, nw = T(document.getElementById("invLocNew").value);
      const loc = s === "__new" ? nw : s, q = parseFloat(String(document.getElementById("invQty").value).replace(/[^\d.]/g, "")) || 0, note = T(document.getElementById("invNote").value);
      if (x) Inv.update(name, x.id, {loc, qty: q, note}); else Inv.add(name, loc, q, {for: tag, note});
      App.render();
    }}]);
  setTimeout(() => { const s = document.getElementById("invLoc"); s?.addEventListener("change", () => { const n = document.getElementById("invLocNew"); n.style.display = s.value === "__new" ? "" : "none"; if (s.value === "__new") n.focus(); }); document.getElementById(x ? "invQty" : "invLoc")?.focus(); }, 30);
}
function borrowDialog(name, tag){
  const others = Inv.others(name, tag);
  const label = {wikelo: "Wikelo"}[tag] || tag;
  App.modal(`Use for ${label}?`, `<p>You have ${esc(name)} in Item Tracker. Tick what to set aside for ${esc(label)}:</p>
    ${others.map(x => `<label class="opt"><span class="chk"><input type="checkbox" data-borrow-id="${esc(x.id)}" checked><span></span></span>${fmt(+x.qty || 0)} at ${esc(x.loc || "no place set")}${x.for ? ` <span class="muted">(currently for ${esc(x.for)})</span>` : ""}</label>`).join("")}`,
    [{label: "Cancel", cls: "ghost"}, {label: "Use for " + label, cls: "primary", onClick: () => {
      const ids = [...document.querySelectorAll("[data-borrow-id]")].filter(c => c.checked).map(c => c.dataset.borrowId);
      if (ids.length){ Inv.retag(name, ids, tag); App.toast(`Set aside for ${label}`); App.render(); }
    }}]);
}
document.addEventListener("click", e => {
  const t = e.target, g = a => t.closest("[" + a + "]");
  let el;
  if ((el = g("data-inv-add"))){ e.preventDefault(); e.stopPropagation(); return stackDialog(el.dataset.invAdd, el.dataset.invFor || "", el.dataset.invUnit || ""); }
  if ((el = g("data-inv-edit"))){ e.preventDefault(); e.stopPropagation(); const n = el.dataset.invItem, x = Inv.stacks(n).find(s => s.id === el.dataset.invEdit); return stackDialog(n, x?.for || "", "", x); }
  if ((el = g("data-inv-rm"))){ e.preventDefault(); e.stopPropagation(); Inv.remove(el.dataset.invItem, el.dataset.invRm); return App.render(); }
  if ((el = g("data-inv-borrow"))){ e.preventDefault(); e.stopPropagation(); return borrowDialog(el.dataset.invBorrow, el.dataset.invFor || ""); }
}, true);
/* "In stock: 2 at HUR-L2 · 1 at Lorville" for item cards in Shipyard, Armory, Outfits, Regolith */
Inv.badge = (name, o = {}) => {
  const t = Inv.total(name); if (!t) return "";
  const st = Inv.stacks(name).filter(x => +x.qty > 0);
  return `<span class="inv-badge" title="${esc(st.map(x => `${fmt(+x.qty)} at ${x.loc || "no place set"}${x.for ? " (for " + x.for + ")" : ""}`).join("\n"))}">▦ ${fmt(t)}${o.unit ? " " + esc(o.unit) : ""} in stock${st.length === 1 && st[0].loc ? " at " + esc(st[0].loc) : st.length > 1 ? ` · ${st.length} places` : ""}</span>`;
};
window.Inv = Inv;
})();

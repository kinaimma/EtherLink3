"use strict";
/* Armory: FPS weapon DPS and alpha rankings at any range and fight length,
   calculated from the Star Citizen Wiki API (game data). The method follows
   Citizen Starter Guide's FPS DPS calculator: DPS = alpha × rate of fire, and
   the 10 s / sustained fights include a reload (4.95 s, their in-game
   measurement; adjustable). Click a weapon to find where to buy it. */
(() => {
const CSG = "https://citizen-starter-guide.com/star-citizen-fps-weapon-dps-calculator/";
const UI = {view:"rank", range:1000, fight:"10s", metric:"dps", q:"", type:"All", sort:null, dir:-1, buy:false, top:25,
            special:false, vGun:"", vQ:"", wGun:"", wQ:"", vMag:true, sSize:0, sRange:1500, sFight:"burst", sMetric:"dps", sQ:"", sType:"All", sDmg:"All", sSort:null, sDir:-1, sBuy:false, sLocked:false};
const A = {list:null, loading:false, err:"", page:0, pages:0};
const SH = {list:null, loading:false, err:"", page:0, pages:0};   // ship weapons
let cfg;
const DT_COLORS = {physical:["#a8560c","#ff9a2e"], energy:["#127a8a","#4fe3f5"], distortion:["#6a3aa8","#c58bff"], thermal:["#a8342a","#ff6b5a"], biochemical:["#4f8a1a","#9be35a"], stun:["#8a8a2a","#ece36a"]};

function init(){
  cfg = App.sec("armory");
  cfg.reload = cfg.reload ?? 4.95;
  for (const key of ["range", "fight", "metric", "type", "top", "sSize", "sRange", "sFight", "sMetric", "sType", "sDmg", "special", "sLocked", "vGun", "vMag", "wGun", "cGun", "cKind"]) if (cfg[key] != null) UI[key] = cfg[key];
}
const persist = () => App.saveSettings();
const here = () => App.cur?.id === "armory";
const num = v => (v == null || v === "" || isNaN(+v)) ? null : +v;
const k = n => n == null ? "—" : fmtNum(n, n < 100 ? 1 : 0);

async function load(force){
  if (A.loading || (A.list && !force) || !App.desktop) return;
  A.loading = true; A.err = ""; if (here()) App.render();
  try {
    let page = 1, last = 1; const all = [];
    do {
      const r = await App.wiki("/api/items", {"filter[type]": "WeaponPersonal", "page[size]": 100, "page[number]": page});
      all.push(...(r.data || [])); last = r.meta?.last_page || 1; A.page = page; A.pages = last; page++;
      if (here()) App.render();
    } while (page <= last && page <= 30);
    A.raw = all; A.list = group(all.map(norm).filter(Boolean));
  } catch(e){ A.err = e.message; }
  A.loading = false; if (here()) App.render();
}

/* (12-25) game stats from the shared item database (itemdb.js) replace the Wiki's damage, magazine and reach; when they
   arrive after the lists were made, the lists are made again from the Wiki pages already loaded */
ItemDB.onLoad(key => {
  if (key !== "weapons") return;
  if (A.raw) A.list = group(A.raw.map(norm).filter(Boolean));
  if (SH.raw) shipList(SH.raw);
});
/* ---------- one weapon from the Wiki item ---------- */
/* developer copies in the game data (a reference BR-2 with 9,500-damage pellets and 99,999 rounds, infinite-ammo test
   rifles) share their names with the real guns: never ranked */
const DEV_RE = /_reference\b|_test\b|_test_|test_inf_ammo|maelstromtest|_debug|_template/i;
function norm(it){
  const pw = it.personal_weapon; if (!pw || DEV_RE.test(it.class_name || "")) return null;
  const d = pw.damage || {}, am = pw.ammunition || {};
  const modes = (pw.modes || []).filter(m => +m.damage_per_second > 0 || +m.rpm > 0);
  const best = modes.slice().sort((a, b) => (+b.damage_per_second || 0) - (+a.damage_per_second || 0))[0];
  const byType = {};
  if (d.alpha && typeof d.alpha === "object") for (const [t, v] of Object.entries(d.alpha)) if (+v > 0) byType[t.toLowerCase()] = +v;
  if (!Object.keys(byType).length) for (const x of pw.damages || []) if (+x.damage > 0) byType[String(x.name || x.type || "physical").toLowerCase()] = (byType[String(x.name || "physical").toLowerCase()] || 0) + +x.damage;
  const alpha0 = num(d.alpha_total) ?? Object.values(byType).reduce((a, v) => a + v, 0);
  /* each fire mode on its own: one trigger pull's damage is the mode's DPS ÷ its shots per second, so a shotgun's pull
     already counts every pellet (the API's alpha is per pull too: BR-2 88 = 8 pellets × 11). A gun with two ammo
     modes (Arlington: slug, or eight-pellet buckshot) is ranked by whichever does more at the chosen range. */
  /* how fast the trigger really cycles: a burst mode fires shot_count rounds at its rpm, then waits cooldown_time
     (Gallant: 3 at 900 rpm, then 0.25 s, so 400 a minute, not 900). A "sequence" mode's rpm is one step of the
     sequence, not the gun's pace (Ravager-212: 800 rpm for a pump-and-twin-barrel shotgun), so the in-game
     description's Rate Of Fire is used when it's slower; those rows are marked approximate. */
  const dl = (pw.damages || []).filter(x => +x.damage > 0), ammoDmg = dl.length ? [dl.reduce((t, x) => t + +x.damage, 0), dl.filter(x => x.type === "impact").reduce((t, x) => t + +x.damage, 0)].filter(x => x > 0) : [];
  const descRof = num(String((it.description_data || []).find(x => /rate of fire/i.test(x?.name || ""))?.value || "").match(/[\d.]+/)?.[0]);
  const fire = (modes.length ? modes : [null]).map(m => {
    const rpm = num(m?.rpm ?? m?.rounds_per_minute ?? pw.rpm ?? pw.rof), dps = num(m?.damage_per_second);
    const a = rpm && dps ? dps * 60 / rpm : alpha0;
    let eff = rpm, approx = false;
    const n = num(m?.shot_count), cd = num(m?.cooldown_time);
    if (rpm && n > 1 && cd > 0) eff = n * 60 / (n * 60 / rpm + cd);
    else if (rpm && m?.type === "sequence" && descRof && descRof < rpm){ eff = descRof; approx = true; }
    const pellets = num(m?.pellets_per_shot ?? pw.pellets_per_shot) || 1;
    // the ammunition (damage, falloff, reach) is listed for one projectile; a mode whose pellets don't match it fires
    // other ammo (Arlington's buckshot beside its 80-damage slug), whose falloff isn't in the data
    const per = a / pellets, match = !ammoDmg.length || ammoDmg.some(x => Math.abs(x - per) <= Math.max(0.05, x * 0.02));
    return {mode: String(m?.mode || pw.fire_mode || "").replace(/^\w/, c => c.toUpperCase()), rpm: eff, approx, alpha: a, pellets, per, match};
  }).filter(f => f.rpm && f.alpha > 0);
  const gw = ItemDB.weapon(it.class_name);   // (12-25) the game's damage per projectile, for the modes on the listed ammo
  if (gw?.dmg){ const per = Object.values(gw.dmg).reduce((a, v) => a + v, 0);
    for (const f of fire) if (f.match){ f.per = per; f.alpha = per * f.pellets; }
    for (const t of Object.keys(byType)) delete byType[t]; Object.assign(byType, gw.dmg); ammoDmg.length = 0; ammoDmg.push(per); }
  /* a mode on the listed ammo with more damage per projectile is a charged or boosted shot: its falloff scales with its
     damage (k). A mode with a different pellet count fires other ammo whose falloff isn't in the data (known: false). */
  const ref = fire.find(f => f.match) || fire[0], refPer = ammoDmg[0] || ref?.per || 1;
  for (const f of fire){ f.known = f.match || f.pellets === ref?.pellets; f.k = f.match ? 1 : f.per / (ref?.match ? refPer : f.per); }
  if (!fire.length) return null;
  const top = fire.slice().sort((a, b) => b.alpha * b.rpm - a.alpha * a.rpm)[0], alpha = top.alpha, rpm = top.rpm, pelletScale = top.pellets;
  const falloff = {};
  const fo = am.damage_falloffs || {};
  for (const t of Object.keys(byType)){
    const pick = o => { if (!o || typeof o !== "object") return null; for (const [kk, v] of Object.entries(o)) if (kk.toLowerCase() === t) return num(v); return null; };
    const d0 = pick(fo.min_distance) ?? pick(am.damage_drop_min_distance), per = pick(fo.per_meter) ?? pick(am.damage_drop_per_meter), min = pick(fo.min_damage) ?? pick(am.damage_drop_min_damage);
    if (d0 != null && per) falloff[t] = {d0, per, min: min ?? 0};
  }
  const types = Object.entries(byType).sort((a, b) => b[1] - a[1]);
  return {
    uuid: it.uuid, name: it.name || "", mfr: it.manufacturer?.name || "", size: num(it.size), wType: pw.type || it.sub_type || "",
    mode: top.mode, alpha, byType, pelletScale, rpm, fire, alpha0,
    mag: gw?.mag || num(pw.magazine_size ?? pw.capacity ?? am.capacity) || null, reach: gw?.range || (num(am.range ?? pw.range) ?? ((num(am.speed) || 0) * (num(am.lifetime) || 0) || null)), cls: it.class_name || "",
    falloff, dmgType: types[0]?.[0] || "physical",
    shops: (it.uex_prices?.purchase || []).filter(p => +p.price_buy > 0).map(p => +p.price_buy), loot: !!it.is_lootable, craft: !!it.is_craftable,
  };
}
/* finishes ("Gallant \"Boneyard\" Rifle") are separate items: one row per weapon, finishes listed under it */
const FIN_RE = /\s*(?:"[^"]{2,}"|“[^”]{2,}”|(?:^|\s)['‘][^'‘’]{2,}['’](?=\s|$))\s*/;
const baseName = n => n.replace(new RegExp(FIN_RE.source, "g"), " ").replace(/\s+/g, " ").trim();
const finishOf = n => { const m = n.match(FIN_RE); return m ? m[0].trim().replace(/^["“'‘]|["”'’]$/g, "") : null; };
/* launchers and tools (fire extinguisher, multitool, tractor beam, medgun…) aren't primary weapons and dwarf or clutter the chart */
const SPECIAL_RE = /launcher|railgun|extinguisher|multi-?tool|tractor|medic|medgun|cutter|salvag|mining|tool|grenade|throw/i;
const isSpecial = w => SPECIAL_RE.test(w.wType || "") || /\b(launcher|extinguisher|multi-?tool)\b/i.test(w.name);
function group(items){
  const m = new Map();
  for (const w of items){
    const b = baseName(w.name), key = b.toLowerCase() + "|" + w.mfr.toLowerCase();
    const fin = w.name !== b ? finishOf(w.name) : null;
    let g = m.get(key);
    if (!g){ g = Object.assign({}, w, {name: b, finishes: [], prices: [], loots: false, crafts: false, base: null}); m.set(key, g); }
    if (!fin && !g.base){ Object.assign(g, w, {name: b, finishes: g.finishes, prices: g.prices, loots: g.loots, crafts: g.crafts}); g.base = w.uuid; }
    if (fin) g.finishes.push(fin);
    g.prices.push(...w.shops); g.loots = g.loots || w.loot; g.crafts = g.crafts || w.craft;
  }
  return mergeVariants([...m.values()]).map(g => (g.finishes.sort(), g.special = isSpecial(g), g));
}
/* Special editions with their own name ("P8AR Akuma Rifle", "Pulse Laser Pistol") are often the same gun in a
   different paint. Merge rows that share the first part of the name and have identical damage, rate of fire,
   magazine and reach; keep them apart when the numbers differ. */
const stem = n => (String(n).toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)?/) || [""])[0].replace(/-/g, "");
const statSig = w => [w.wType, w.size, (+w.alpha).toFixed(2), w.rpm, w.mag, w.reach, w.pelletScale, Object.keys(w.byType).sort().join("+")].join("|");
function mergeVariants(list){
  const by = new Map();
  for (const g of list){ const key = stem(g.name) + "#" + statSig(g); if (!by.has(key)) by.set(key, []); by.get(key).push(g); }
  const out = [];
  for (const same of by.values()){
    // the base gun: the shortest name (usually the plain one), preferring one that's sold
    same.sort((a, b) => a.name.length - b.name.length || b.prices.length - a.prices.length || a.name.localeCompare(b.name));
    const base = same[0]; base.variants = base.variants || [];
    for (const v of same.slice(1)){
      base.variants.push(v.name, ...(v.variants || []));
      base.finishes.push(...v.finishes.filter(f => !base.finishes.includes(f)));
      base.prices.push(...v.prices); base.loots = base.loots || v.loots; base.crafts = base.crafts || v.crafts;
      if (!base.mfr && v.mfr) base.mfr = v.mfr;
    }
    out.push(base);
  }
  return out;
}

/* ---------- damage at range and over a fight ---------- */
/* one trigger pull of fire mode f at range R: the pull's damage split by type as the API splits it, each pellet losing
   damage past the falloff start (the falloff figures are per pellet) down to its floor */
function alphaAt(w, R, f = w.fire[0]){
  if (w.reach && R > w.reach) return 0;
  // a mode on ammo the data doesn't describe only counts where nothing has fallen off yet
  if (!f.known && Object.values(w.falloff).some(fo => R > fo.d0)) return 0;
  const tot0 = Object.values(w.byType).reduce((a, v) => a + v, 0) || 1;
  let tot = 0;
  for (const [t, v0] of Object.entries(w.byType)){
    const n = f.pellets, per = f.alpha * (v0 / tot0) / n, fo = w.falloff[t], k = f.k || 1;
    tot += n * (fo && R > fo.d0 ? Math.max(Math.min(fo.min * k, per), per - fo.per * k * (R - fo.d0)) : per);
  }
  return tot;
}
function score(w){
  let best = 0, bm = w.fire[0];
  for (const f of w.fire){ const v = scoreMode(w, f); if (v > best){ best = v; bm = f; } }
  w._mode = bm.mode; w._alpha = alphaAt(w, UI.range, bm); w._rpm = bm.rpm; w._approx = bm.approx;
  return best;
}
function scoreMode(w, f){
  const a = alphaAt(w, UI.range, f);
  if (UI.metric === "alpha") return a;
  const sps = f.rpm / 60, burst = a * sps;
  if (UI.fight === "burst" || !w.mag) return burst;
  const T = +cfg.reload || 0, empty = w.mag / sps;
  if (UI.fight === "sustained") return a * w.mag / (empty + T);
  // 10 second fight: full magazines with reloads in between
  let t = 0, shots = 0;
  while (t < 10){ const can = Math.min(w.mag, (10 - t) * sps); shots += can; t += empty; if (can < w.mag) break; t += T; }
  return a * shots / 10;
}
const fpsBase = () => (A.list || []).filter(w => UI.special || !w.special);
function shown(){
  let list = fpsBase();
  if (UI.type !== "All") list = list.filter(w => w.wType === UI.type);
  const q = UI.q.trim().toLowerCase();
  if (q) list = list.filter(w => [w.name, w.mfr, w.wType, ...w.finishes, ...(w.variants || [])].some(x => String(x).toLowerCase().includes(q)));
  if (UI.buy) list = list.filter(w => w.prices.length);
  for (const w of list) w._s = score(w);
  const col = UI.sort;
  if (!col) return list.sort((a, b) => b._s - a._s || a.name.localeCompare(b.name));
  const val = w => col === "name" || col === "mfr" || col === "wType" || col === "mode" ? String(w[col] || "") : col === "price" ? (w.prices.length ? Math.min(...w.prices) : Infinity) : col === "_s" ? w._s : (w[col] ?? -Infinity);
  return list.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === "string" ? x.localeCompare(y) : x - y) * UI.dir || b._s - a._s; });
}

/* ---------- view ---------- */
function bar(w, max){
  const parts = Object.entries(w.byType).filter(([, v]) => v > 0);
  const tot = parts.reduce((s, [, v]) => s + v, 0) || 1;
  const width = max ? Math.max(0.5, w._s / max * 100) : 0;
  const grad = parts.length > 1
    ? `linear-gradient(90deg,${parts.map(([t, v], i) => { const c = (DT_COLORS[t] || DT_COLORS.physical)[1]; const a = parts.slice(0, i).reduce((s, [, x]) => s + x, 0) / tot * 100, b = a + v / tot * 100; return `${c} ${a.toFixed(1)}%,${c} ${b.toFixed(1)}%`; }).join(",")})`
    : `linear-gradient(90deg,${(DT_COLORS[w.dmgType] || DT_COLORS.physical).join(",")})`;
  return `<div class="ar-track"><i style="width:${width.toFixed(2)}%;background:${grad}"></i></div>`;
}
const fightLabel = () => ({burst: "with no reloads", "10s": "over a 10 second fight", sustained: "sustained, reloads included"})[UI.fight];
function viewRank(){
  if (!App.desktop) return UIx.head("Armory", "FPS weapon rankings") + UIx.empty("⦿", "Needs the desktop app", "The rankings load game data through SCEtherLink.exe.");
  load();
  let h = UIx.head("Armory", "FPS weapon rankings");
  if (A.err) return h + UIx.empty("⚠", "Couldn't load weapon data", esc(A.err), `<button class="btn" data-act="retry">Try again</button>`);
  if (!A.list) return h + UIx.loading(`Loading FPS weapons from the Star Citizen Wiki${A.pages ? ` (page ${A.page} of ${A.pages})` : ""}…`);
  const types = [...new Set(fpsBase().map(w => w.wType).filter(Boolean))].sort();
  if (UI.type !== "All" && !types.includes(UI.type)) UI.type = "All";
  const nSpecial = A.list.filter(w => w.special).length;
  h += `<div class="panel ar-ctl">
    <div class="ar-c"><label>Range to target ${UIx.help("Damage drops with range using the game's falloff values. A weapon does no damage beyond its reach.")}</label><div class="ar-range"><input type="range" min="0" max="2500" step="25" value="${UI.range}" data-range><b><span id="arRangeV">${fmtNum(UI.range)}</span> m</b></div></div>
    <div class="ar-c"><label>Fight length ${UIx.help("Burst: firing without reloading. 10 s fight: 10 seconds of firing, including reloads. Sustained: continuous firing, including reloads. The reload time is set in Settings.")}</label><div class="seg">${[["burst","Burst"],["10s","10 s fight"],["sustained","Sustained"]].map(([v, l]) => `<button class="${UI.fight === v ? "on" : ""}" data-fight="${v}" ${UI.metric === "alpha" ? "disabled" : ""}>${l}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Rank by ${UIx.help("DPS: damage per second. Alpha: damage from one trigger pull, with every pellet counted.")}</label><div class="seg">${[["dps","DPS"],["alpha","Alpha"]].map(([v, l]) => `<button class="${UI.metric === v ? "on" : ""}" data-metric="${v}">${l}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Weapon type</label><select class="inp" data-type><option value="All">All weapons</option>${types.map(t => `<option ${UI.type === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
    <div class="ar-c grow"><label>Search</label><input class="inp" placeholder="Search weapons  ( / )" value="${esc(UI.q)}" data-q data-fkey="arq"></div>
    <div class="ar-c"><label>Chart shows</label>${topSel()}</div>
    <label class="opt-chk ar-c"><input type="checkbox" data-buy ${UI.buy ? "checked" : ""}> Sold in shops</label>
    <label class="opt-chk ar-c"><input type="checkbox" data-special ${UI.special ? "checked" : ""}> Launchers &amp; tools${nSpecial ? ` <span class="muted">(${nSpecial})</span>` : ""} ${UIx.help("Rocket and missile launchers, grenade launchers and tools like the fire extinguisher.")}</label></div>`;
  const rows = shown(), top = rows.filter(w => w._s > 0).slice(0, UI.top || Infinity), max = top[0]?._s || 0;
  const legend = Object.keys(DT_COLORS).filter(t => fpsBase().some(w => w.byType[t])).map(t => `<span><i style="background:${DT_COLORS[t][1]}"></i>${t}</span>`).join("");
  h += `<div class="panel"><div class="ar-title">${UI.metric === "alpha" ? "Highest alpha (one trigger pull)" : "Highest DPS"} at ${fmtNum(UI.range)} m${UI.metric === "dps" ? ", " + fightLabel() : ""}</div>
    <div class="ar-legend">${legend}</div>
    <div class="ar-chart">${top.map((w, i) => { const fc = (fpsIdx() || {})[String(w.uuid || "").toLowerCase()] || fpsByName(w.name);
      return `<button class="ar-row" data-find="${esc(w.name)}" title="Find where to buy ${esc(w.name)}"><span class="nm"><i class="ar-rk">${i + 1}</i>${fc ? `<img class="ar-th" src="${m3url(`tex/fps.${fc[0]}.webp`)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="ar-th"></span>`}${esc(w.name)}</span>${bar(w, max)}<b>${k(w._s)}</b></button>`; }).join("") || `<p class="muted">Nothing reaches ${fmtNum(UI.range)} m with these filters.</p>`}</div></div>`;
  const th = (key, label, cls = "") => `<th class="sortable ${cls} ${UI.sort === key ? "sorted" : ""}" data-sort="${key}">${label}${UI.sort === key ? (UI.dir < 0 ? " ▾" : " ▴") : ""}</th>`;
  h += `<h3 class="ar-h">${UI.metric === "alpha" ? "Best FPS weapons by alpha" : "Best FPS weapons by DPS"} <span class="muted">(${rows.length} weapons)</span></h3>
    <div class="tbl-wrap"><table class="tbl ar-tbl"><thead><tr><th class="num">#</th>${th("name","Weapon")}${th("mfr","Manufacturer")}${th("wType","Type")}${th("size","Size","num")}${th("mode","Mode")}${th("alpha","Alpha","num")}${th("_s", UI.metric === "alpha" ? "Alpha at range" : "DPS at range", "num")}${th("rpm","RPM","num")}${th("mag","Ammo","num")}${th("reach","Reach","num")}${th("price","Buy","num")}</tr></thead><tbody>
    ${rows.map((w, i) => `<tr class="ar-tr" data-find="${esc(w.name)}" title="Find where to buy ${esc(w.name)}"><td class="num muted">${i + 1}</td>
      <td><b>${esc(w.name)}</b> ${Inv.badge(w.name)}${(fpsIdx() || {})[String(w.uuid || "").toLowerCase()] ? ` <button class="btn ghost xs av-3d" data-v3d="${esc(w.uuid)}" title="Open in the weapon viewer">3D</button>` : ""} <span class="ar-dt" style="color:${(DT_COLORS[w.dmgType] || DT_COLORS.physical)[1]}">${esc(w.dmgType)}</span>${w.variants?.length ? `<div class="muted ar-fin">Same gun as: ${esc(w.variants.join(", "))}</div>` : ""}${w.finishes.length ? `<div class="muted ar-fin">${w.finishes.length} finish${w.finishes.length > 1 ? "es" : ""}: ${esc(w.finishes.join(", "))}</div>` : ""}</td>
      <td>${esc(w.mfr)}</td><td class="muted">${esc(w.wType)}</td><td class="num">${w.size != null ? "S" + w.size : "—"}</td><td>${esc(w._mode || w.mode || "—")}</td>
      <td class="num">${k(w._alpha ?? w.alpha)}</td><td class="num ar-s">${w._s > 0 ? k(w._s) : `<span class="muted" title="Out of reach">—</span>`}</td><td class="num"${w._approx ? ' title="From the in-game description: the game data only gives one step of this gun\'s firing sequence"' : ""}>${w._approx ? "≈" : ""}${fmtNum(Math.round(w._rpm || w.rpm))}</td><td class="num">${w.mag ? fmtNum(w.mag) : "—"}</td><td class="num">${w.reach ? fmtNum(w.reach) : "—"}</td>
      <td class="num">${w.prices.length ? fmtNum(Math.min(...w.prices)) : w.loots ? `<span class="tag fav">Loot</span>` : w.crafts ? `<span class="tag">Craft</span>` : `<span class="tag bad">—</span>`}</td></tr>`).join("")}</tbody></table></div>`;
  h += `<p class="hint">Click a weapon to see where to buy it in Item Finder.</p>`;
  return h;
}
function viewSettings(){
  return UIx.head("Armory", "Settings") + `<div class="grid2"><div class="panel"><div class="panel-title">Fight model</div>
    <div class="field"><label>Reload time (seconds) ${UIx.help("Reload times aren't in the game data. The default, 4.95 s, is Citizen Starter Guide's in-game measurement of the reload animation. Used for the 10 s fight and Sustained rankings.")}</label><input class="inp" type="number" min="0" max="15" step="0.05" value="${esc(cfg.reload)}" data-reload style="width:120px"></div></div></div>`;
}
function viewAbout(){
  return UIx.head("Armory", "Data Source") + `<div class="grid2"><div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Weapon stats come from the <a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>, (built from the game files each patch). 3D models come from your game files. Fresh Wiki data now: <a href="#" data-feature-go="systems" data-view="settings">Systems › Settings &amp; Files</a> › Clear web cache.</p>
    <p class="hint">FPS damage follows <a href="${CSG}">Citizen Starter Guide's FPS DPS calculator</a>: DPS is alpha × rate of fire. The numbers come from the Wiki's game data, so they may differ slightly from theirs.</p></div>
    <div class="panel"><div class="panel-title">How weapons are listed</div>
    <p class="hint" style="margin-top:0">Paints of the same gun share one row. Special editions share a row when their damage, fire rate, magazine and reach are identical (the P8AR Akuma is listed under the P8-AR).</p>
    <p class="hint">A gun with more than one fire or ammo mode is ranked by whichever does more at the chosen range. The Mode column says which.</p>
    <p class="hint">Test and reference copies in the game data aren't ranked. Ammo ∞ means an energy weapon that draws on the ship's power.</p>
    <p class="hint">Climate effects on energy weapons and crafted-quality bonuses aren't in the game data, so they aren't included.</p></div></div>`;
}

const topSel = () => `<select class="inp" data-top>${[[15,"Top 15"],[25,"Top 25"],[50,"Top 50"],[0,"Everything"]].map(([v, l]) => `<option value="${v}" ${+UI.top === v ? "selected" : ""}>${l}</option>`).join("")}</select>`;

/* ---------- ship weapons ---------- */
async function loadShip(force){
  if (SH.loading || (SH.list && !force) || !App.desktop) return;
  SH.loading = true; SH.err = ""; if (here()) App.render();
  try {
    let page = 1, last = 1; const all = [];
    do {
      const r = await App.wiki("/api/items", {"filter[type]": "WeaponGun", "page[size]": 100, "page[number]": page});
      all.push(...(r.data || [])); last = r.meta?.last_page || 1; SH.page = page; SH.pages = last; page++;
      if (here()) App.render();
    } while (page <= last && page <= 30);
    SH.raw = all; shipList(all);
  } catch(e){ SH.err = e.message; }
  SH.loading = false; if (here()) App.render();
}
function shipList(all){
    // several ship-specific copies share a name: keep one per name and size, preferring one that's sold
    // A weapon with required_tags only fits one vehicle (the Slayer needs the Nova tank's "TMBL_Nova" tag).
    // If any copy is locked and none is sold, the weapon counts as locked.
    const by = new Map(), lockOf = new Map();
    SH.byCls = new Map(); for (const it of all) if (it.class_name && it.name && !/<=|placeholder/i.test(it.name)) SH.byCls.set(String(it.class_name).toLowerCase(), it.name);
    SH.all = new Map(); for (const it of all){ const w = normShip(it); if (w && it.uuid) SH.all.set(String(it.uuid).toLowerCase(), w); }   // every copy, for the 3D viewer
    for (const w of all.map(normShip).filter(Boolean)){
      const key = w.name.toLowerCase() + "|" + w.size, o = by.get(key);
      if (w.lockTo) lockOf.set(key, lockOf.get(key) || w.lockTo);
      if (!o || (!o.prices.length && w.prices.length) || (!o.prices.length && o.lockTo && !w.lockTo)) by.set(key, w);
    }
    SH.list = [...by.entries()].map(([key, w]) => Object.assign(w, {locked: !w.prices.length && lockOf.has(key) ? lockOf.get(key) : ""}));
    if (!UI.sSize){ const sizes = [...new Set(SH.list.map(w => w.size))].sort((a, b) => a - b); UI.sSize = sizes[0] || 1; }
}
function normShip(it){
  const w = it.vehicle_weapon; if (!w || /<=|placeholder/i.test(it.name || "")) return null;
  const d = w.damage || {};
  const obj = o => o && typeof o === "object" ? o : null;
  const sum = o => obj(o) ? Object.values(o).reduce((a, v) => a + (+v || 0), 0) : num(o);
  const byType = {};
  for (const [t, v] of Object.entries(obj(d.dps) || obj(d.alpha) || {})) if (+v > 0) byType[t.toLowerCase()] = +v;
  if (!Object.keys(byType).length) for (const x of w.damages || []) if (+x.damage > 0) byType[String(x.name || "physical").toLowerCase()] = +x.damage;
  let burst = num(d.burst) ?? sum(d.dps) ?? num(w.modes?.[0]?.damage_per_second);
  let alpha = num(d.alpha_total) ?? sum(d.alpha);
  const gw = ItemDB.weapon(it.class_name);   // (12-25) the game's numbers; sustained keeps the Wiki's sustained-to-burst ratio
  let sust = num(d.sustained_60s), rpm = num(w.rpm ?? w.modes?.[0]?.rpm), range = num(w.range ?? w.ammunition?.range), speed = num(w.ammunition?.speed);
  if (gw?.dps){ if (sust && burst) sust = gw.dps * sust / burst; burst = gw.dps; alpha = gw.alpha ?? alpha; rpm = gw.modes?.[0]?.rpm ?? rpm; range = gw.range ?? range; speed = gw.speed ?? speed;
    if (gw.dmg){ for (const t of Object.keys(byType)) delete byType[t]; Object.assign(byType, gw.dmg); } }
  if (!burst && !alpha) return null;
  const types = Object.entries(byType).sort((a, b) => b[1] - a[1]);
  const req = (Array.isArray(it.required_tags) ? it.required_tags : []).map(String).filter(Boolean);
  return {lockTo: req.length ? req.map(t => t.replace(/^\$/, "").replace(/^[A-Z]{3,5}_/, "").replace(/_/g, " ")).join(", ") : "", uuid: it.uuid, name: it.name || "", mfr: it.manufacturer?.name || "", size: num(it.size) || 0, wType: typeof w.type === "string" ? w.type : "",
    burst, sust, alpha, rpm, range, speed,
    ammo: gw?.mag || num(w.capacity ?? w.ammunition?.capacity) || null, byType, dmgType: types[0]?.[0] || "physical",
    prices: (it.uex_prices?.purchase || []).filter(p => +p.price_buy > 0).map(p => +p.price_buy), loots: !!it.is_lootable, crafts: !!it.is_craftable};
}
function shipScore(w){
  if (w.range && UI.sRange > w.range) return 0;
  if (UI.sMetric === "alpha") return w.alpha || 0;
  return (UI.sFight === "sust" ? (w.sust ?? w.burst) : w.burst) || 0;
}
const shipBase = () => (SH.list || []).filter(w => UI.sLocked || !w.locked);
function shipShown(){
  let list = shipBase().filter(w => !UI.sSize || w.size === UI.sSize);
  if (UI.sType !== "All") list = list.filter(w => w.wType === UI.sType);
  if (UI.sDmg !== "All") list = list.filter(w => w.dmgType === UI.sDmg.toLowerCase());
  const q = UI.sQ.trim().toLowerCase();
  if (q) list = list.filter(w => [w.name, w.mfr, w.wType].some(x => String(x).toLowerCase().includes(q)));
  if (UI.sBuy) list = list.filter(w => w.prices.length);
  for (const w of list) w._s = shipScore(w);
  const col = UI.sSort;
  if (!col) return list.sort((a, b) => b._s - a._s || a.name.localeCompare(b.name));
  const val = w => ["name", "mfr", "wType"].includes(col) ? String(w[col] || "") : col === "price" ? (w.prices.length ? Math.min(...w.prices) : Infinity) : (w[col] ?? -Infinity);
  return list.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === "string" ? x.localeCompare(y) : x - y) * UI.sDir || b._s - a._s; });
}
function viewShip(){
  if (!App.desktop) return UIx.head("Armory", "Ship weapon rankings") + UIx.empty("⦿", "Needs the desktop app", "The rankings load game data through SCEtherLink.exe.");
  loadShip();
  let h = UIx.head("Armory", "Ship weapon rankings");
  if (SH.err) return h + UIx.empty("⚠", "Couldn't load ship weapons", esc(SH.err), `<button class="btn" data-act="retryShip">Try again</button>`);
  if (!SH.list) return h + UIx.loading(`Loading ship weapons from the Star Citizen Wiki${SH.pages ? ` (page ${SH.page} of ${SH.pages})` : ""}…`);
  const base = shipBase(), nLocked = SH.list.filter(w => w.locked).length;
  const sizes = [...new Set(base.map(w => w.size))].filter(Boolean).sort((a, b) => a - b);
  if (UI.sSize && !sizes.includes(UI.sSize)) UI.sSize = 0;
  const counts = {}; for (const w of base) counts[w.size] = (counts[w.size] || 0) + 1;
  const types = [...new Set(base.filter(w => !UI.sSize || w.size === UI.sSize).map(w => w.wType).filter(Boolean))].sort();
  h += `<div class="ar-sizes">${sizes.map(z => `<button class="ar-size ${UI.sSize === z ? "on" : ""}" data-ssize="${z}">S${z}<span>${counts[z]}</span></button>`).join("")}<button class="ar-size ${!UI.sSize ? "on" : ""}" data-ssize="0">All sizes<span>${base.length}</span></button></div>`;
  h += `<div class="panel ar-ctl">
    <div class="ar-c"><label>Range to target ${UIx.help("Weapons with less range than this distance are greyed out.")}</label><div class="ar-range"><input type="range" min="0" max="8000" step="100" value="${UI.sRange}" data-srange><b><span id="arSRangeV">${fmtNum(UI.sRange)}</span> m</b></div></div>
    <div class="ar-c"><label>Fight length ${UIx.help("Burst: holding the trigger from cold. Sustained 60 s: the game's 60-second figure, including overheating and ammo.")}</label><div class="seg">${[["burst","Burst"],["sust","Sustained 60 s"]].map(([v, l]) => `<button class="${UI.sFight === v ? "on" : ""}" data-sfight="${v}" ${UI.sMetric === "alpha" ? "disabled" : ""}>${l}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Rank by ${UIx.help("DPS: damage per second. Alpha: damage from one trigger pull.")}</label><div class="seg">${[["dps","DPS"],["alpha","Alpha"]].map(([v, l]) => `<button class="${UI.sMetric === v ? "on" : ""}" data-smetric="${v}">${l}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Damage</label><div class="seg">${["All","Physical","Energy","Distortion"].map(v => `<button class="${UI.sDmg === v ? "on" : ""}" data-sdmg="${v}">${v}</button>`).join("")}</div></div>
    <div class="ar-c"><label>Weapon type</label><select class="inp" data-stype><option value="All">All types</option>${types.map(t => `<option ${UI.sType === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>
    <div class="ar-c grow"><label>Search</label><input class="inp" placeholder="Search ship weapons  ( / )" value="${esc(UI.sQ)}" data-sq data-fkey="arsq"></div>
    <div class="ar-c"><label>Chart shows</label>${topSel()}</div>
    <label class="opt-chk ar-c"><input type="checkbox" data-sbuy ${UI.sBuy ? "checked" : ""}> Sold in shops</label>
    <label class="opt-chk ar-c"><input type="checkbox" data-slocked ${UI.sLocked ? "checked" : ""}> Vehicle-locked${nLocked ? ` <span class="muted">(${nLocked})</span>` : ""} ${UIx.help("Weapons that only fit one vehicle, like the Nova tank's Slayer cannon.")}</label></div>`;
  const rows = shipShown(), top = rows.filter(w => w._s > 0).slice(0, UI.top || Infinity), max = top[0]?._s || 0;
  const legend = Object.keys(DT_COLORS).filter(t => base.some(w => w.byType[t])).map(t => `<span><i style="background:${DT_COLORS[t][1]}"></i>${t}</span>`).join("");
  const what = UI.sMetric === "alpha" ? "Highest alpha" : UI.sFight === "sust" ? "Highest sustained DPS (60 s, heat and ammo included)" : "Highest burst DPS";
  h += `<div class="panel"><div class="ar-title">${what} · ${UI.sSize ? "S" + UI.sSize : "all sizes"} · in range at ${fmtNum(UI.sRange)} m</div><div class="ar-legend">${legend}</div>
    <div class="ar-chart">${top.map((w, i) => `<button class="ar-row" data-find="${esc(w.name)}" title="Find where to buy ${esc(w.name)}"><span class="nm"><i class="ar-rk">${i + 1}</i>${UI.sSize ? "" : `<i class="ar-sz">S${w.size}</i>`}${esc(w.name)}</span>${bar(w, max)}<b>${k(w._s)}</b></button>`).join("") || `<p class="muted">Nothing in this size reaches ${fmtNum(UI.sRange)} m with these filters.</p>`}</div></div>`;
  const th = (key, label, cls = "") => `<th class="sortable ${cls} ${UI.sSort === key ? "sorted" : ""}" data-ssort="${key}">${label}${UI.sSort === key ? (UI.sDir < 0 ? " ▾" : " ▴") : ""}</th>`;
  h += `<h3 class="ar-h">${UI.sSize ? "S" + UI.sSize + " ship weapons" : "All ship weapons"} <span class="muted">(${rows.length})</span></h3>
    <div class="tbl-wrap"><table class="tbl ar-tbl"><thead><tr><th class="num">#</th>${th("name","Weapon")}${th("mfr","Manufacturer")}${th("wType","Type")}${th("size","Size","num")}${th("alpha","Alpha","num")}${th("burst","Burst DPS","num")}${th("sust","Sustained","num")}${th("rpm","RPM","num")}${th("range","Range","num")}${th("speed","Speed","num")}${th("ammo","Ammo","num")}${th("price","Buy","num")}</tr></thead><tbody>
    ${rows.map((w, i) => `<tr class="ar-tr ${w._s ? "" : "ar-out"}" data-find="${esc(w.name)}" title="Find where to buy ${esc(w.name)}"><td class="num muted">${i + 1}</td>
      <td><b>${esc(w.name)}</b> ${Inv.badge(w.name)} <span class="ar-dt" style="color:${(DT_COLORS[w.dmgType] || DT_COLORS.physical)[1]}">${esc(w.dmgType)}</span>${w.locked ? `<div class="muted ar-fin">Only fits: ${esc(w.locked)}</div>` : ""}</td>
      <td>${esc(w.mfr)}</td><td class="muted">${esc(w.wType)}</td><td class="num">S${w.size}</td>
      <td class="num ${UI.sMetric === "alpha" ? "ar-s" : ""}">${k(w.alpha)}</td><td class="num ${UI.sMetric === "dps" && UI.sFight === "burst" ? "ar-s" : ""}">${k(w.burst)}</td><td class="num ${UI.sMetric === "dps" && UI.sFight === "sust" ? "ar-s" : ""}">${k(w.sust)}</td>
      <td class="num">${w.rpm ? fmtNum(w.rpm) : "—"}</td><td class="num">${w.range ? fmtNum(w.range) : "—"}</td><td class="num">${w.speed ? fmtNum(w.speed) : "—"}</td><td class="num">${w.ammo ? fmtNum(w.ammo) : "∞"}</td>
      <td class="num">${w.prices.length ? fmtNum(Math.min(...w.prices)) : w.loots ? `<span class="tag fav">Loot</span>` : w.crafts ? `<span class="tag">Craft</span>` : `<span class="tag bad">—</span>`}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint">Click a weapon to see where to buy it in Item Finder.</p>`;
  return h;
}

/* ---------- weapon viewer: the gun's game model with attachments on its own attach points (web/js/m3d/viewer.js createFpsViewer) ---------- */
const AV = {idx:null, doc:null, host:null, viewer:null, viewerFor:"", loading:false, err:"", fitKey:""};
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const PORT_LABEL = {optics_attach:"Optic", barrel_attach:"Barrel", underbarrel_attach:"Underbarrel", magazine_attach:"Magazine"};
const PORT_ORDER = ["optics_attach", "barrel_attach", "underbarrel_attach"];
const SUB_LABEL = {Small:"Pistols & small arms", Medium:"Rifles, SMGs & shotguns", Large:"Heavy weapons", Gadget:"Tools & gadgets"};
const cleanName = n => String(n || "").replace(/\s+/g, " ").trim();
function fpsIdx(){
  if (AV.idx === null){ AV.idx = false;
    import("/js/m3d/viewer.js").then(m => m.fpsIndex()).then(x => { AV.idx = x || {}; AV.byCls = null; if (here()) App.render(); }).catch(() => { AV.idx = {}; }); }
  return AV.idx || null;
}
function fpsByCls(){
  if (AV.byCls) return AV.byCls;
  const ix = fpsIdx(); if (!ix) return {};
  const out = {}; for (const v of Object.values(ix)) out[v[0]] ||= v; return (AV.byCls = out);
}
function fpsByName(n){                                         // a ranking row's gun when its wiki uuid isn't the one in the 3D pack
  if (!AV.byName){ const ix = fpsIdx(); if (!ix) return null; AV.byName = new Map(); for (const v of Object.values(ix)) if (v[1] === "gun") AV.byName.set(cleanName(v[4]).toLowerCase(), AV.byName.get(cleanName(v[4]).toLowerCase()) || v); }
  return AV.byName.get(String(n).toLowerCase()) || null;
}
function gunGroups(){                                           // one entry per weapon; finishes are separate game items listed under it
  /* a finish's class is its gun's class plus a suffix (volt_smg_energy_01_uee01), so group by the shortest class prefix that
     is itself a gun: names alone split groups when a finish is named differently ("Quartz "GCD-Army" SMG") */
  const guns = Object.values(fpsByCls()).filter(([cls, kind, sub, size, name]) => kind === "gun" && name && !/PLACEHOLDER/.test(name));
  const isGun = new Set(guns.map(g => g[0].toLowerCase()));
  const rootOf = cls => { const w = cls.toLowerCase().split("_"); for (let n = 2; n < w.length; n++){ const k = w.slice(0, n).join("_"); if (isGun.has(k)) return k; } return cls.toLowerCase(); };
  const by = new Map();
  for (const [cls, kind, sub, size, name] of guns){
    const nm = cleanName(name), key = rootOf(cls);
    if (!by.has(key)) by.set(key, {base: baseName(nm), sub, size, items: []});
    by.get(key).items.push({cls, name: nm, finish: key === cls.toLowerCase() ? "" : (finishOf(nm) || cls.slice(key.length + 1))});
  }
  for (const [key, g] of by){ const root = g.items.find(i => i.cls.toLowerCase() === key); if (root) g.base = baseName(root.name); }
  for (const g of by.values()){
    g.items.sort((a, b) => (!!a.finish - !!b.finish) || a.cls.length - b.cls.length || a.cls.localeCompare(b.cls));
    const seen = new Set(); g.items = g.items.filter(i => { const k = (i.finish || "").toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });   // "_optic_001" kit copies
  }
  return [...by.values()].sort((a, b) => a.base.localeCompare(b.base));
}
function fitsFor(port){                                        // attachments the port takes: same type, size in the port's range
  const out = [];
  for (const [cls, kind, sub, size, name] of Object.values(fpsByCls()))
    if (kind === "attach" && (port.sub || []).includes(sub) && size >= (port.min ?? 0) && size <= (port.max ?? 9) && name && !/PLACEHOLDER/.test(name)) out.push({cls, name: cleanName(name), size});
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
const fitOf = cls => (cfg.vfit ||= {})[cls] ||= {};
function fitNow(){
  const f = Object.assign({}, fitOf(UI.vGun));
  if (!UI.vMag) f.magazine_attach = null;
  return f;
}
function viewViewer(){
  if (!App.desktop) return UIx.head("Armory", "FPS weapon viewer") + UIx.empty("⦿", "Needs the desktop app", "The 3D models come from SCEtherLink.exe.");
  let h = UIx.head("Armory", "FPS weapon viewer");
  const ix = fpsIdx(); if (!ix) return h + UIx.loading("Loading the weapon models…");
  const groups = gunGroups();
  if (!groups.length) return h + UIx.empty("⦿", "No weapon models yet", (GameCache.st?.game ? "Models are built with the game cache." : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.'));
  if (!UI.vGun || !fpsByCls()[UI.vGun]) UI.vGun = (groups.find(g => /^Gallant/.test(g.base)) || groups[0]).items[0].cls;
  const q = UI.vQ.trim().toLowerCase();
  const list = groups.filter(g => !q || g.base.toLowerCase().includes(q) || g.items.some(i => i.name.toLowerCase().includes(q)));
  const cur = groups.find(g => g.items.some(i => i.cls === UI.vGun));
  const subs = ["Medium", "Small", "Large", "Gadget"].filter(s => list.some(g => g.sub === s));
  const listH = subs.map(sb => `<div class="av-sub">${SUB_LABEL[sb] || sb}</div>` + list.filter(g => g.sub === sb).map(g => {
      const on = g === cur, c0 = g.items[0].cls;
      return `<button class="av-gun ${on ? "on" : ""}" data-vgun="${esc(c0)}"><img src="${m3url(`tex/fps.${c0}.webp`)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span>${esc(g.base)}${g.items.length > 1 ? ` <i class="muted">+${g.items.length - 1} finish${g.items.length > 2 ? "es" : ""}</i>` : ""}</span></button>`; }).join("")).join("")
    || `<p class="muted" style="padding:10px">No weapon matches “${esc(UI.vQ)}”.</p>`;
  const doc = AV.doc && AV.doc.id === UI.vGun ? AV.doc : null;
  if (!doc && AV.docFor !== UI.vGun){ const want = AV.docFor = UI.vGun;
    import("/js/m3d/viewer.js").then(m => m.getFps(want)).then(d => { if (want !== UI.vGun) return; AV.doc = d; if (here() && UI.view === "viewer") App.render(); }); }
  const ports = doc ? PORT_ORDER.filter(p => doc.ports?.[p]) : [];
  const fit = fitOf(UI.vGun);
  const ctl = (cur && cur.items.length > 1 ? `<label class="av-c"><span class="lbl">Finish</span><select class="inp" data-vfin>${cur.items.map(i => `<option value="${esc(i.cls)}" ${i.cls === UI.vGun ? "selected" : ""}>${esc(i.finish || "Standard")}</option>`).join("")}</select></label>` : "")
    + ports.map(pn => { const pt = doc.ports[pn], opts = fitsFor(pt);
        return `<label class="av-c"><span class="lbl">${PORT_LABEL[pn]} <i class="muted">S${pt.min}${pt.max !== pt.min ? "–" + pt.max : ""}</i></span><select class="inp" data-vport="${pn}" ${opts.length ? "" : "disabled"}><option value="">${opts.length ? "None" : "Nothing fits"}</option>${opts.map(o => `<option value="${esc(o.cls)}" ${fit[pn] === o.cls ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>`; }).join("")
    + (doc?.ports?.magazine_attach ? `<label class="opt-chk av-c av-mag"><input type="checkbox" data-vmag ${UI.vMag ? "checked" : ""}> Magazine</label>` : "")
    + (doc?.anim ? `<button class="btn sm av-c ${AV.viewer?.anim?.deployed === false ? "" : "ghost"}" data-act="vfold" title="Play the game's own animation">${AV.viewer?.anim ? AV.viewer.anim.labels[AV.viewer.anim.deployed ? 0 : 1] : doc.anim.labels?.[0] || "Fold up"}</button>` : "")
    + (doc ? `<button class="btn ghost sm av-c" data-act="vhome">Reset view</button>${Object.keys(fit).length ? `<button class="btn ghost sm av-c" data-act="vclear">Strip attachments</button>` : ""}` : "");
  const nm = doc ? cleanName(doc.name) : cur?.items.find(i => i.cls === UI.vGun)?.name || "";
  h += `<div class="av-wrap">
    <div class="panel av-list"><input class="inp" placeholder="Search weapons  ( / )" value="${esc(UI.vQ)}" data-vq data-fkey="avq"><div class="av-scroll" data-keepscroll="avlist">${listH}</div></div>
    <div class="av-main">
      <div class="av-title"><h2>${esc(nm)}</h2>${doc ? `<span class="tag">S${doc.size}</span>` : ""}<button class="btn ghost sm" data-find="${esc(nm)}">Where to buy ↗</button></div>
      <div class="av-stage" id="avStage">${AV.err && AV.errFor === UI.vGun ? `<div class="note-box bad">${esc(AV.err)}</div>` : ""}<span class="of-3dbusy ${(AV.viewer && AV.viewerFor === UI.vGun) || (AV.err && AV.errFor === UI.vGun) ? "" : "on"}"><span class="spin"></span></span><div class="of-3dhelp">Drag to turn · scroll to zoom · right-drag to move</div></div>
      <div class="panel av-ctl">${ctl || `<span class="muted">Loading…</span>`}</div>
      ${fpsStats(UI.vGun)}
      <p class="hint">Models, finishes and attach points come straight from the game files, so an attachment sits where it snaps on in game. Each list shows the attachments whose type and size that slot accepts.</p>
    </div></div>`;
  setTimeout(mountFps, 0);
  return h;
}
/* (12-25) an FPS weapon's stats from the game files (itemdb.js): the same row the ship weapon and component viewers show */
function fpsStats(cls){
  const g = ItemDB.weapon(cls); if (!g) return "";
  const st = (l, v) => v ? `<div class="av-st"><span class="lbl">${l}</span><b>${v}</b></div>` : "";
  const md = g.modes?.[0] || {}, types = Object.entries(g.dmg || {}).sort((a, b) => b[1] - a[1]);
  const pel = md.pellets > 1 ? ` <i class="muted">${md.pellets} × ${fmtNum(Math.round((g.alpha || 0) / md.pellets * 10) / 10)}</i>` : "";
  return `<div class="panel av-ctl av-stats">${st("Damage", esc((types[0]?.[0] || "").replace(/^./, c => c.toUpperCase())))}${st("Alpha", g.alpha ? fmtNum(Math.round(g.alpha * 10) / 10) + pel : "")}${st("DPS", g.dps ? fmtNum(Math.round(g.dps)) : "")}${st("Fire rate", md.rpm ? fmtNum(md.rpm) + " rpm" : "")}${st("Modes", esc((g.modes || []).map(m => m.name).filter(Boolean).join(" · ")))}${st("Magazine", g.mag ? fmtNum(g.mag) : "")}${st("Range", g.range ? fmtNum(g.range) + " m" : "")}${st("Speed", g.speed ? fmtNum(g.speed) + " m/s" : "")}</div>`;
}
async function mountFps(){
  const slot = document.getElementById("avStage"); if (!slot) return;
  if (!AV.host){ AV.host = document.createElement("div"); AV.host.className = "m3d-host"; }
  if (AV.host.parentNode !== slot) slot.prepend(AV.host);
  const cls = UI.vGun;
  if (AV.viewer && AV.viewerFor !== cls){ AV.viewer.dispose(); AV.viewer = null; AV.viewerFor = ""; AV.fitKey = ""; }
  if (!AV.viewer){
    if (AV.loading || (AV.err && AV.errFor === cls)) return;   // a failed one isn't retried on every redraw (that looped)
    AV.loading = true; AV.err = ""; AV.errFor = "";
    try { const m = await import("/js/m3d/viewer.js"); const v = await m.createFpsViewer(AV.host, cls, {az: 90, el: 6});
      if (UI.vGun !== cls || UI.view !== "viewer"){ v.dispose(); AV.loading = false; return UI.view === "viewer" && mountFps(); }
      AV.viewer = v; AV.viewerFor = cls; }
    catch(e){ AV.err = e.message || String(e); AV.errFor = cls; }
    AV.loading = false;
    if (AV.err) return here() && App.render();
  }
  const f = fitNow(), key = JSON.stringify(f);
  if (key !== AV.fitKey){ AV.fitKey = key; await AV.viewer.setFit(f); }
  document.querySelector("#avStage .of-3dbusy")?.classList.remove("on");
}
/* ---------- ship weapon viewer: the ship weapon pack (build_wpn_pack.py, also used by Shipyard swaps) ---------- */
const SV = {idx: null, host: null, viewer: null, viewerFor: "", loading: false, err: ""};
function shipGuns(){
  if (!SV.idx){ if (!SV.asked){ SV.asked = true;
    import("/js/m3d/viewer.js").then(m => m.weaponIndex()).then(x => { SV.idx = x || {}; if (here()) App.render(); }).catch(() => { SV.idx = {}; }); }
    return null; }
  if (!SH.all) return null;
  const by = new Map();
  for (const [uuid, [cls, kind]] of Object.entries(SV.idx)){
    if (kind !== "gun") continue;
    const w = SH.all.get(uuid); if (!w || /placeholder/i.test(w.name)) continue;
    const key = w.name.toLowerCase() + "|" + w.size;
    if (!by.has(key)) by.set(key, Object.assign({}, w, {cls}));
  }
  return [...by.values()].sort((a, b) => a.size - b.size || a.name.localeCompare(b.name));
}
function viewShipViewer(){
  if (!App.desktop) return UIx.head("Armory", "Ship weapon viewer") + UIx.empty("⦿", "Needs the desktop app", "The 3D models come from SCEtherLink.exe.");
  loadShip();
  let h = UIx.head("Armory", "Ship weapon viewer");
  if (SH.err) return h + UIx.empty("⚠", "Couldn't load ship weapons", esc(SH.err), `<button class="btn" data-act="retryShip">Try again</button>`);
  const guns = shipGuns();
  if (!guns) return h + UIx.loading("Loading the ship weapon models…");
  if (!guns.length) return h + UIx.empty("⦿", "No ship weapon models yet", (GameCache.st?.game ? "Models are built with the game cache." : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.'));
  if (!UI.wGun || !guns.some(g => g.cls === UI.wGun)) UI.wGun = (guns.find(g => g.size === 3) || guns[0]).cls;
  const q = (UI.wQ || "").trim().toLowerCase();
  const list = guns.filter(g => !q || [g.name, g.mfr, g.wType].some(x => String(x).toLowerCase().includes(q)));
  const sizes = [...new Set(list.map(g => g.size))].sort((a, b) => a - b);
  const listH = sizes.map(sz => `<div class="av-sub">Size ${sz}</div>` + list.filter(g => g.size === sz).map(g =>
      `<button class="av-gun ${g.cls === UI.wGun ? "on" : ""}" data-wgun="${esc(g.cls)}"><img src="${m3url(`tex/wpn.${g.cls}.webp`)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span>${esc(g.name)} <i class="muted">${esc(g.wType || "")}</i></span></button>`).join("")).join("")
    || `<p class="muted" style="padding:10px">No weapon matches “${esc(UI.wQ)}”.</p>`;
  const cur = guns.find(g => g.cls === UI.wGun);
  const st = (l, v) => v ? `<div class="av-st"><span class="lbl">${l}</span><b>${v}</b></div>` : "";
  h += `<div class="av-wrap">
    <div class="panel av-list"><input class="inp" placeholder="Search ship weapons  ( / )" value="${esc(UI.wQ || "")}" data-wq data-fkey="awq"><div class="av-scroll" data-keepscroll="awlist">${listH}</div></div>
    <div class="av-main">
      <div class="av-title"><h2>${esc(cur.name)}</h2><span class="tag">S${cur.size}</span>${cur.mfr ? `<span class="muted">${esc(cur.mfr)}</span>` : ""}<button class="btn ghost sm" data-find="${esc(cur.name)}">Where to buy ↗</button></div>
      <div class="av-stage" id="svStage">${SV.err && SV.errFor === UI.wGun ? `<div class="note-box bad">${esc(SV.err)}</div>` : ""}<span class="of-3dbusy ${(SV.viewer && SV.viewerFor === UI.wGun) || (SV.err && SV.errFor === UI.wGun) ? "" : "on"}"><span class="spin"></span></span><div class="of-3dhelp">Drag to turn · scroll to zoom · right-drag to move</div></div>
      <div class="panel av-ctl">${st("Type", esc(cur.wType || "—"))}${st("Damage", esc((cur.dmgType || "").replace(/^./, c => c.toUpperCase())))}${st("DPS", fmtNum(Math.round(cur.burst || 0)))}${st("Alpha", fmtNum(Math.round(cur.alpha || 0)))}${st("Fire rate", cur.rpm ? fmtNum(cur.rpm) + " rpm" : "")}${st("Range", cur.range ? fmtNum(cur.range) + " m" : "")}<button class="btn ghost sm av-c" data-act="whome">Reset view</button></div>
      <p class="hint">The same models Shipyard puts on your ship: the gun with its barrel, mechanism and the other parts from its default loadout, straight from the game files.</p>
    </div></div>`;
  setTimeout(mountShipGun, 0);
  return h;
}
async function mountShipGun(){
  const slot = document.getElementById("svStage"); if (!slot) return;
  if (!SV.host){ SV.host = document.createElement("div"); SV.host.className = "m3d-host"; }
  if (SV.host.parentNode !== slot) slot.prepend(SV.host);
  const cls = UI.wGun;
  if (SV.viewer && SV.viewerFor !== cls){ SV.viewer.dispose(); SV.viewer = null; SV.viewerFor = ""; }
  if (!SV.viewer){
    if (SV.loading || (SV.err && SV.errFor === cls)) return;   // a failed one isn't retried on every redraw (that looped)
    SV.loading = true; SV.err = ""; SV.errFor = "";
    try { const m = await import("/js/m3d/viewer.js"); const v = await m.createWeaponViewer(SV.host, cls, {az: 125, el: 14});
      if (UI.wGun !== cls || UI.view !== "sviewer"){ v.dispose(); SV.loading = false; return UI.view === "sviewer" && mountShipGun(); }
      SV.viewer = v; SV.viewerFor = cls; }
    catch(e){ SV.err = e.message || String(e); SV.errFor = cls; }
    SV.loading = false;
    if (SV.err) return here() && App.render();
  }
  document.querySelector("#svStage .of-3dbusy")?.classList.remove("on");
}
function dropShipViewer(){ if (SV.viewer){ SV.viewer.dispose(); SV.viewer = null; SV.viewerFor = ""; } }
/* ---------- component viewer: power plants, coolers, shields, quantum/jump drives, radars (build_cmp_pack.py) ---------- */
const CV = {idx: null, wiki: null, wloading: false, host: null, viewer: null, viewerFor: "", loading: false, err: ""};
const CKIND = {powr: ["PowerPlant", "Power plants"], cool: ["Cooler", "Coolers"], shld: ["Shield", "Shields"], qdrv: ["QuantumDrive", "Quantum drives"], jdrv: ["JumpDrive", "Jump drives"], radr: ["Radar", "Radars"]};
function compData(){
  if (!CV.idx && !CV.asked){ CV.asked = true;
    import("/js/m3d/viewer.js").then(m => m.componentIndex()).then(x => { CV.idx = x || {}; if (here()) App.render(); }).catch(() => { CV.idx = {}; }); }
  if (!CV.wiki && !CV.wloading && App.desktop){ CV.wloading = true;
    (async () => { const out = {};
      for (const [t] of Object.values(CKIND)){ let page = 1, last = 1;
        do { try { const r = await App.wiki("/api/items", {"filter[type]": t, "page[size]": 100, "page[number]": page}); for (const it of r.data || []) if (it?.uuid) out[String(it.uuid).toLowerCase()] = it; last = r.meta?.last_page || 1; } catch(e){ break; } page++; } while (page <= last && page <= 10); }
      CV.wiki = out; CV.wloading = false; if (here()) App.render(); })(); }
  return CV.idx;
}
const cpretty = cls => cls.replace(/_SCItem$/i, "").split("_").slice(3).join(" ").replace(/([a-z])([A-Z])/g, "$1 $2") || cls;
const csize = cls => +((cls.match(/_S(\d\d)_/) || [])[1] || 0);
function compList(){
  const ix = compData(); if (!ix) return null;
  const by = new Map();
  for (const [uuid, [cls, kind]] of Object.entries(ix)){
    const w = CV.wiki?.[uuid], name = w?.name || cpretty(cls);
    if (/placeholder|<=/i.test(name)) continue;
    const key = kind + "|" + name.toLowerCase() + "|" + (w?.size ?? csize(cls));
    if (!by.has(key)) by.set(key, {uuid, cls, kind, name, size: +(w?.size ?? csize(cls)), w});
  }
  return [...by.values()];
}
function compStats(c){
  const w = c.w || {}, g = (o, p) => p.split(".").reduce((a, k) => a?.[k], o), n = v => v == null || v === "" ? null : +v;
  const gp = ItemDB.part(c.cls);   // (12-25) the game's own numbers (itemdb.js); the Wiki fills what they don't hold
  if (gp){
    const st = [["Grade", w.grade || ""], ["Class", w.class || ""], ["Maker", w.manufacturer?.name || ""]], x = gp.x || {};
    if (c.kind === "powr") st.push(["Power pips", gp.gen]);
    else st.push(["Power pips", gp.pw != null ? (gp.pmin ? `${Math.max(1, Math.round(gp.pw * gp.pmin))}–${gp.pw}` : gp.pw) : null]);
    if (c.kind === "cool") st.push(["Coolant", gp.cool]);
    if (c.kind === "shld") st.push(["Shield HP", x.shield?.MaxShieldHealth], ["Regen / s", x.shield?.MaxShieldRegen]);
    if (c.kind === "qdrv"){ const sp = n(g(w.quantum_drive, "standard_jump.drive_speed")); st.push(["Speed", sp ? fmtNum(sp / 1e6, 0) + " Mm/s" : null]); }
    if (c.kind === "radr") st.push(["Aim assist", gp.aim ? `${fmtNum(gp.aim[0])}–${fmtNum(gp.aim[1])} m` : null]);
    st.push(["HP", gp.hp], ["EM", gp.em ?? 0], ["IR", gp.ir ?? 0]);
    return st.filter(([, v]) => v != null && v !== "").map(([l, v]) => [l, typeof v === "number" ? fmtNum(Math.round(v * 10) / 10) : v]);
  }
  const st = [["Grade", w.grade || ""], ["Class", w.class || ""], ["Maker", w.manufacturer?.name || ""]];
  if (c.kind === "powr") st.push(["Power pips", n(w.power_plant?.power_segment_generation)]);
  if (c.kind === "cool") st.push(["Coolant", n(w.cooler?.coolant_segment_generation)]);
  if (c.kind === "shld") st.push(["Shield HP", n(w.shield?.max_health ?? w.shield?.max_shield_health)], ["Regen / s", n(w.shield?.regen_rate ?? w.shield?.max_shield_regen)]);
  if (c.kind === "qdrv"){ const sp = n(g(w.quantum_drive, "standard_jump.drive_speed")); st.push(["Speed", sp ? fmtNum(sp / 1e6, 0) + " Mm/s" : null], ["Spool", n(g(w.quantum_drive, "standard_jump.spool_up_time")) != null ? n(g(w.quantum_drive, "standard_jump.spool_up_time")) + " s" : null]); }
  if (c.kind === "radr") st.push(["Aim assist", n(g(w.radar, "aim_assist.distance_max_assignment")) != null ? fmtNum(n(g(w.radar, "aim_assist.distance_max_assignment"))) + " m" : null]);
  st.push(["HP", n(w.durability?.health)], ["EM", n(w.emission?.em_max)], ["IR", n(w.emission?.ir)]);
  return st.filter(([, v]) => v != null && v !== "").map(([l, v]) => [l, typeof v === "number" ? fmtNum(Math.round(v * 10) / 10) : v]);
}
function viewCompViewer(){
  if (!App.desktop) return UIx.head("Armory", "Component viewer") + UIx.empty("⦿", "Needs the desktop app", "The 3D models come from SCEtherLink.exe.");
  let h = UIx.head("Armory", "Component viewer");
  const all = compList();
  if (!all) return h + UIx.loading("Loading the component models…");
  if (!all.length) return h + UIx.empty("⦿", "No component models yet", (GameCache.st?.game ? "Models are built with the game cache." : 'Star Citizen could not be automatically located. Set the game folder in <a href="#" data-feature-go="systems" data-view="folder">Systems</a>.'));
  UI.cKind = UI.cKind || "powr";
  if (!UI.cGun || !all.some(c => c.cls === UI.cGun)) UI.cGun = (all.find(c => c.kind === UI.cKind) || all[0]).cls;
  const q = (UI.cQ || "").trim().toLowerCase();
  const list = all.filter(c => c.kind === UI.cKind && (!q || [c.name, c.w?.manufacturer?.name, c.w?.class, c.w?.grade].some(x => String(x || "").toLowerCase().includes(q))))
    .sort((a, b) => a.size - b.size || a.name.localeCompare(b.name));
  const sizes = [...new Set(list.map(c => c.size))].sort((a, b) => a - b);
  const tabs = Object.entries(CKIND).filter(([k]) => all.some(c => c.kind === k)).map(([k, [, l]]) => `<button class="${UI.cKind === k ? "on" : ""}" data-ckind="${k}">${l} <span class="n">${all.filter(c => c.kind === k).length}</span></button>`).join("");
  const listH = sizes.map(sz => `<div class="av-sub">Size ${sz}</div>` + list.filter(c => c.size === sz).map(c =>
      `<button class="av-gun ${c.cls === UI.cGun ? "on" : ""}" data-cgun="${esc(c.cls)}"><img src="${m3url(`tex/cmp.${c.cls}.webp`)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span>${esc(c.name)} <i class="muted">${esc([c.w?.class, c.w?.grade ? "grade " + c.w.grade : ""].filter(Boolean).join(" · "))}</i></span></button>`).join("")).join("")
    || `<p class="muted" style="padding:10px">Nothing matches “${esc(UI.cQ || "")}”.</p>`;
  const cur = all.find(c => c.cls === UI.cGun);
  h += `<div class="seg mb" style="margin-bottom:12px">${tabs}</div><div class="av-wrap">
    <div class="panel av-list"><input class="inp" placeholder="Search components  ( / )" value="${esc(UI.cQ || "")}" data-cq data-fkey="acq"><div class="av-scroll" data-keepscroll="aclist">${listH}</div></div>
    <div class="av-main">
      <div class="av-title"><h2>${esc(cur.name)}</h2><span class="tag">S${cur.size}</span><span class="muted">${esc(CKIND[cur.kind][1].replace(/s$/, ""))}</span><button class="btn ghost sm" data-find="${esc(cur.name)}">Where to buy ↗</button></div>
      <div class="av-stage" id="cvStage">${CV.err && CV.errFor === UI.cGun ? `<div class="note-box bad">${esc(CV.err)}</div>` : ""}<span class="of-3dbusy ${(CV.viewer && CV.viewerFor === UI.cGun) || (CV.err && CV.errFor === UI.cGun) ? "" : "on"}"><span class="spin"></span></span><div class="of-3dhelp">Drag to turn · scroll to zoom · right-drag to move</div></div>
      <div class="panel av-ctl">${compStats(cur).map(([l, v]) => `<div class="av-st"><span class="lbl">${esc(l)}</span><b>${esc(v)}</b></div>`).join("") || `<span class="muted">${CV.wloading ? "Loading stats…" : "No stats in the wiki for this one."}</span>`}<button class="btn ghost sm av-c" data-act="chome">Reset view</button></div>
      <p class="hint">Ship components from the game files: what sits behind the hull panels. ${ItemDB.parts() ? "Stats from the game files too." : "Stats from the Star Citizen Wiki."}</p>
    </div></div>`;
  setTimeout(mountComp, 0);
  return h;
}
async function mountComp(){
  const slot = document.getElementById("cvStage"); if (!slot) return;
  if (!CV.host){ CV.host = document.createElement("div"); CV.host.className = "m3d-host"; }
  if (CV.host.parentNode !== slot) slot.prepend(CV.host);
  const cls = UI.cGun;
  if (CV.viewer && CV.viewerFor !== cls){ CV.viewer.dispose(); CV.viewer = null; CV.viewerFor = ""; }
  if (!CV.viewer){
    if (CV.loading || (CV.err && CV.errFor === cls)) return;   // a failed one isn't retried on every redraw (that looped)
    CV.loading = true; CV.err = ""; CV.errFor = "";
    try { const m = await import("/js/m3d/viewer.js"); const v = await m.createWeaponViewer(CV.host, cls, {component: true, az: 135, el: 22});
      if (UI.cGun !== cls || UI.view !== "cviewer"){ v.dispose(); CV.loading = false; return UI.view === "cviewer" && mountComp(); }
      CV.viewer = v; CV.viewerFor = cls; }
    catch(e){ CV.err = e.message || String(e); CV.errFor = cls; }
    CV.loading = false;
    if (CV.err) return here() && App.render();
  }
  document.querySelector("#cvStage .of-3dbusy")?.classList.remove("on");
}
function dropCompViewer(){ if (CV.viewer){ CV.viewer.dispose(); CV.viewer = null; CV.viewerFor = ""; } }
function dropViewer(){ if (AV.viewer){ AV.viewer.dispose(); AV.viewer = null; AV.viewerFor = ""; AV.fitKey = ""; } }
function openViewer(uuid){
  const v = (fpsIdx() || {})[String(uuid || "").toLowerCase()]; if (!v) return false;
  UI.vGun = cfg.vGun = v[0]; UI.view = "viewer"; persist(); App.render(); return true;
}

/* ---------- events ---------- */
const reRender = debounce(() => App.render(), 120);
function onClick(e){
  const t = e.target;
  const v3 = t.closest("[data-v3d]"); if (v3){ e.stopPropagation(); return openViewer(v3.dataset.v3d); }
  const f = t.closest("[data-find]"); if (f) return App.byId.items?.searchFor(f.dataset.find);
  const cg = t.closest("[data-cgun]"); if (cg){ UI.cGun = cfg.cGun = cg.dataset.cgun; persist(); return App.render(); }
  const ck = t.closest("[data-ckind]"); if (ck){ UI.cKind = cfg.cKind = ck.dataset.ckind; UI.cGun = ""; persist(); return App.render(); }
  const wg = t.closest("[data-wgun]"); if (wg){ UI.wGun = cfg.wGun = wg.dataset.wgun; persist(); return App.render(); }
  const vg = t.closest("[data-vgun]"); if (vg){ UI.vGun = cfg.vGun = vg.dataset.vgun; persist(); return App.render(); }
  const fi = t.closest("[data-fight]"); if (fi){ UI.fight = cfg.fight = fi.dataset.fight; persist(); return App.render(); }
  const me = t.closest("[data-metric]"); if (me){ UI.metric = cfg.metric = me.dataset.metric; persist(); return App.render(); }
  const sz = t.closest("[data-ssize]"); if (sz){ UI.sSize = cfg.sSize = +sz.dataset.ssize; UI.sType = "All"; persist(); return App.render(); }
  const sf = t.closest("[data-sfight]"); if (sf){ UI.sFight = cfg.sFight = sf.dataset.sfight; persist(); return App.render(); }
  const sm = t.closest("[data-smetric]"); if (sm){ UI.sMetric = cfg.sMetric = sm.dataset.smetric; persist(); return App.render(); }
  const sd = t.closest("[data-sdmg]"); if (sd){ UI.sDmg = cfg.sDmg = sd.dataset.sdmg; persist(); return App.render(); }
  const ss = t.closest("[data-ssort]"); if (ss){ const key = ss.dataset.ssort; if (UI.sSort === key) UI.sDir = -UI.sDir; else { UI.sSort = key; UI.sDir = ["name","mfr","wType","price"].includes(key) ? 1 : -1; } return App.render(); }
  const so = t.closest("[data-sort]"); if (so){ const key = so.dataset.sort; if (UI.sort === key) UI.dir = -UI.dir; else { UI.sort = key; UI.dir = ["name","mfr","wType","mode","price"].includes(key) ? 1 : -1; } if (key === "_s" && UI.dir < 0) UI.sort = null; return App.render(); }
  const a = t.closest("[data-act]"); if (!a) return;
  if (a.dataset.act === "vhome") return AV.viewer?.home();
  if (a.dataset.act === "vfold"){ const v = AV.viewer; if (v?.anim){ v.deployed(!v.anim.deployed); App.render(); } return; }
  if (a.dataset.act === "whome") return SV.viewer?.home();
  if (a.dataset.act === "chome") return CV.viewer?.home();
  if (a.dataset.act === "vclear"){ cfg.vfit[UI.vGun] = {}; persist(); return App.render(); }
  if (a.dataset.act === "retry" || a.dataset.act === "refresh"){ A.list = null; A.err = ""; load(true); App.toast("Refreshing weapon data…"); }
  if (a.dataset.act === "retryShip" || a.dataset.act === "refresh"){ SH.list = null; SH.err = ""; if (UI.view === "ship") loadShip(true); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.range !== undefined){ UI.range = cfg.range = +t.value; const v = document.getElementById("arRangeV"); if (v) v.textContent = fmtNum(UI.range); reRender(); persist(); }
  if (t.dataset.q !== undefined){ UI.q = t.value; reRender(); }
  if (t.dataset.srange !== undefined){ UI.sRange = cfg.sRange = +t.value; const v = document.getElementById("arSRangeV"); if (v) v.textContent = fmtNum(UI.sRange); reRender(); persist(); }
  if (t.dataset.sq !== undefined){ UI.sQ = t.value; reRender(); }
  if (t.dataset.vq !== undefined){ UI.vQ = t.value; reRender(); }
  if (t.dataset.wq !== undefined){ UI.wQ = t.value; reRender(); }
  if (t.dataset.cq !== undefined){ UI.cQ = t.value; reRender(); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.type !== undefined){ UI.type = cfg.type = t.value; persist(); App.render(); }
  if (t.dataset.buy !== undefined){ UI.buy = t.checked; App.render(); }
  if (t.dataset.sbuy !== undefined){ UI.sBuy = t.checked; App.render(); }
  if (t.dataset.special !== undefined){ UI.special = cfg.special = t.checked; persist(); App.render(); }
  if (t.dataset.slocked !== undefined){ UI.sLocked = cfg.sLocked = t.checked; persist(); App.render(); }
  if (t.dataset.stype !== undefined){ UI.sType = cfg.sType = t.value; persist(); App.render(); }
  if (t.dataset.top !== undefined){ UI.top = cfg.top = +t.value; persist(); App.render(); }
  if (t.dataset.vfin !== undefined){ const old = fitOf(UI.vGun); UI.vGun = cfg.vGun = t.value; if (!Object.keys(fitOf(UI.vGun)).length) cfg.vfit[UI.vGun] = Object.assign({}, old); persist(); App.render(); }
  if (t.dataset.vport !== undefined){ const f = fitOf(UI.vGun); if (t.value) f[t.dataset.vport] = t.value; else delete f[t.dataset.vport]; persist(); App.render(); }
  if (t.dataset.vmag !== undefined){ UI.vMag = cfg.vMag = t.checked; persist(); App.render(); }
  if (t.dataset.reload !== undefined){ cfg.reload = Math.max(0, Math.min(15, +t.value || 0)); persist(); }
}

App.register({
  prefetch: () => Promise.all([load(), loadShip()]),
  weaponName: cls => SH.byCls?.get(String(cls).toLowerCase()) || "",
  id: "armory", name: "Armory", tagline: "Weapon rankings", icon: "⦿", theme: "armory", rgb: "181,232,83",
  desc: "Top FPS and ship weapons by DPS and alpha, by size, range and fight length; click one to see where to buy it.",
  ui: UI, init,
  nav: () => [["Rankings"], ["rank","⦿","FPS weapon rankings"], ["ship","✛","Ship weapon rankings"], ["3D"], ["viewer","◈","FPS weapon viewer"], ["sviewer","✛","Ship weapon viewer"], ["cviewer","⚙","Component viewer"], ["App"], ["settings","⚙","Settings"], ["About"], ["about","ⓘ","Data Source"]],
  render: () => { if (UI.view !== "viewer") dropViewer(); if (UI.view !== "sviewer") dropShipViewer(); if (UI.view !== "cviewer") dropCompViewer(); return ({rank: viewRank, ship: viewShip, viewer: viewViewer, sviewer: viewShipViewer, cviewer: viewCompViewer, settings: viewSettings, about: viewAbout}[UI.view] || viewRank)(); },
  onClick, onInput, onChange,
  focusSearch: () => document.querySelector("[data-q],[data-sq],[data-vq],[data-wq],[data-cq]")?.focus(),
  sideFoot: () => "DATA · SC WIKI",
});
})();

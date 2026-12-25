/* Ship Intel (Ships & combat): look up any ship and see where to hit it and how to get in.
   - External: hologram (or the plain model) with the power plant(s) and quantum drive marked as primary targets, other
     systems dimmer, and the boarding points (doors, breach doors, airlocks, docking collars, lifts, hatches, cockpit).
   - Internal: see-through hull, wire edges only, so the components inside stand out with where they sit (fore/aft, side, deck).
   Data: the stock layout from the game files (comp_pos.py → ship.<id>.hardpoints + ship.<id>.access). It is not the target's
   real loadout: the game doesn't tell other programs what you've locked or scanned. */
(() => {
const UI = {ext: "ext", look: "holo", show: {comp: true, board: true}, q: "", focus: null, open: false, tab: "board", part: null, tiers: {vital: true, breakable: true, subpart: true, secondary: true}};
const M = {names: null, err: "", viewer: null, viewerFor: "", host: null, vloading: false, doc: null, hull: null, hullFor: "", hullBusy: false, partsKey: ""};
let cfg;
const here = () => App.cur?.id === "intel";
const m3url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
const KIND = {
  power: ["Power plant", "PWR", 0], quantum: ["Quantum drive", "QD", 1], shield: ["Shield generator", "SHLD", 2], cooler: ["Cooler", "COOL", 3], radar: ["Radar", "RDR", 4],
  breach: ["Breach door", "Breach", 10], door: ["Exterior door", "Door", 11], airlock: ["Airlock", "Airlock", 12], dock: ["Docking collar", "Dock", 13],
  lift: ["Lift", "Lift", 14], hatch: ["Hatch / ladder", "Hatch", 15], cockpit: ["Cockpit entry", "Cockpit", 16]};
const PRIMARY = new Set(["power", "quantum"]);
const isComp = k => KIND[k] && KIND[k][2] < 10;

function init(){ cfg = App.sec("intel"); UI.slook = cfg.slook || "holo"; UI.tab = cfg.tab === "shoot" ? "shoot" : "board"; cfg.recent = Array.isArray(cfg.recent) ? cfg.recent : []; cfg.ship = cfg.ship || "AEGS_Reclaimer"; UI.look = cfg.look || "holo"; }
function load(){
  // an empty list (no game files read yet) is asked for again after 30 s, not on every render
  if ((M.names && (M.names.size || Date.now() - M.at < 30000)) || M.loading || !App.desktop) return; M.loading = true;
  fetch(m3url("item/ships.json.gz")).then(r => r.ok ? r.json() : []).then(L => { M.names = new Map((Array.isArray(L) ? L : []).map(x => [x.id, x.name])); M.at = Date.now(); })
    .catch(e => { M.err = e.message; }).finally(() => { M.loading = false; if (here()) App.render(); });
}
const maker = id => ({AEGS: "Aegis", ANVL: "Anvil", ARGO: "Argo", BANU: "Banu", CNOU: "C.O.", CRUS: "Crusader", DRAK: "Drake", ESPR: "Esperia", GAMA: "Gatac", GLSN: "Gallant", GRIN: "Greycat",
  KRIG: "Kruger", MISC: "MISC", MRAI: "Mirai", ORIG: "Origin", RSI: "RSI", TMBL: "Tumbril", VNCL: "Vanduul", XIAN: "Aopoa", XNAA: "Aopoa"})[id.split("_")[0]] || "";
const nameOf = id => M.names?.get(id) || id.split("_").slice(1).join(" ");
const full = id => `${maker(id)} ${nameOf(id)}`.trim();
function matches(q){
  q = q.trim().toLowerCase(); if (!q || !M.names) return [];
  const words = q.split(/\s+/);
  return [...M.names.keys()].map(id => ({id, t: full(id).toLowerCase() + " " + id.toLowerCase()})).filter(x => words.every(w => x.t.includes(w)))
    .sort((a, b) => full(a.id).localeCompare(full(b.id))).slice(0, 12).map(x => x.id);
}

/* ---------- where things are, in words ---------- */
function place(pos, B){
  if (!B) return "";
  const [x, y, z] = pos, len = B.max[1] - B.min[1] || 1, wid = B.max[0] - B.min[0] || 1, hgt = B.max[2] - B.min[2] || 1;
  const fy = (y - B.min[1]) / len, fx = (x - (B.min[0] + B.max[0]) / 2) / wid, fz = (z - B.min[2]) / hgt;
  const along = fy > .66 ? "fore" : fy < .33 ? "aft" : "midship";
  const side = Math.abs(fx) < .08 ? "centerline" : fx > 0 ? "starboard" : "port";
  const deck = hgt < 4 ? "" : fz > .62 ? "upper" : fz < .38 ? "lower" : "middle";
  return [along, side, deck && deck + " level"].filter(Boolean).join(" · ");
}
function itemName(cls){
  if (!cls) return "";
  const m = cls.match(/^(POWR|COOL|SHLD|QDRV|RADR)_([A-Z]{3,4})_S(\d\d)_(.+?)(_SCItem)?$/i);
  if (m) return `${m[4].replace(/_/g, " ")} · S${+m[3]}`;
  let n = cls.replace(/^(Door|SeatAccess)_/, "").replace(/_/g, " ")
    .replace(/\b(RN|IP|NoRoomConnector|RoomConnector|Breachable|OpenClose|OpenReverse|Ship|Exterior|Ext|Dmg|SCItem|Template|Default|AEGS|ANVL|ARGO|CRUS|DRAK|MISC|ORIG|RSI|GAMA|KRIG|CNOU|ESPR|TMBL|GRIN|MRAI|XIAN|BANU|VNCL)\b/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim();
  return n.toLowerCase() === nameOf(cfg.ship).toLowerCase() ? "" : n;
}
function markersOf(doc, B){
  const out = [], count = {};
  const comps = (doc.ship.hardpoints || []).filter(h => isComp(h.kind));
  const acc = doc.ship.access || [];
  const total = {}; for (const h of [...comps, ...acc]) total[h.kind] = (total[h.kind] || 0) + 1;
  for (const h of [...comps, ...acc].sort((a, b) => KIND[a.kind][2] - KIND[b.kind][2] || b.pos[1] - a.pos[1])){
    const n = count[h.kind] = (count[h.kind] || 0) + 1;
    out.push({key: h.name, kind: h.kind, pos: h.pos, primary: PRIMARY.has(h.kind), comp: isComp(h.kind), minor: isComp(h.kind) && !PRIMARY.has(h.kind),
      label: KIND[h.kind][1] + (total[h.kind] > 1 ? " " + n : ""), title: KIND[h.kind][0] + (total[h.kind] > 1 ? " " + n : ""), item: itemName(h.item), where: place(h.pos, B)});
  }
  return out;
}

/* ---------- what to shoot (vehicle damage parts from the game's vehicle file + armor and component health) ---------- */
const TIER = {vital: ["Vital", "Destroy it and the ship is destroyed", 4], breakable: ["Breakable", "Comes off when its HP runs out", 26], subpart: ["Subpart", "Part of a breakable: breaks off first", 48], secondary: ["Secondary", "Takes damage but stays on", 206]};
const TIERS = ["vital", "breakable", "subpart", "secondary"];
const COMPK = {POWR: ["Power plant", 0], QDRV: ["Quantum drive", 1], SHLD: ["Shield generator", 2], COOL: ["Cooler", 3], LFSP: ["Life support", 4], RADR: ["Radar", 5], JDRV: ["Jump module", 6]};
const pretty = n => String(n || "").replace(/^\$/, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim().replace(/^./, c => c.toUpperCase());
const fmt = n => n == null ? "—" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : Math.round(n).toLocaleString();
function loadHull(S){
  if (M.hullFor === S || M.hullBusy) return; M.hullBusy = true;
  fetch(m3url(`item/hull.${S}.json.gz`)).then(r => r.ok ? r.json() : null).catch(() => null)
    .then(d => { if (cfg.ship !== S){ M.hullBusy = false; return; } M.hull = d; M.hullFor = S; M.hullBusy = false; M.partsKey = ""; if (here()) App.render(); });
}
function rootVital(H){ const i = H.parts.findIndex(p => p.tier === "vital" && p.p < 0); return i >= 0 ? i : H.parts.findIndex(p => p.tier === "vital"); }
function hsl(h, s, l){ const c = new Array(3); const f = n => { const k = (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  c[0] = f(0); c[1] = f(8); c[2] = f(4); return (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255); }
function partColor(H, i){ const p = H.parts[i]; if (!p) return null; const base = TIER[p.tier][2];
  const shade = [.56, .62, .5, .58, .66][i % 5], hue = base + ((i * 7) % 11) - 5; return hsl((hue + 360) % 360, .78, shade); }   // neighbours differ a little
const gmap = (H, v) => H.g.length === (v || M.viewer)?.groupCount ? H.g : H.ga && H.ga.length === (v || M.viewer)?.groupCount ? H.ga : null;   // lean or unstripped hull
function groupCols(H, G){
  const rv = rootVital(H);
  return G.map(pi => { const i = pi < 0 ? rv : pi, p = H.parts[i]; if (!p || !UI.tiers[p.tier]) return "d";
    const hex = "#" + partColor(H, i).toString(16).padStart(6, "0");
    if (UI.part != null) return UI.part === i ? "s:" + hex : "d";
    return "n:" + hex; });
}
function shootPanel(S){
  const H = M.hullFor === S ? M.hull : null;
  if (!H) return `<div class="panel it-list"><p class="muted">${M.hullBusy || M.hullFor !== S ? "Loading damage data…" : "No damage data for this ship."}</p></div>`;
  const vit = H.parts.map((p, i) => [p, i]).filter(([p]) => p.tier === "vital"), A = H.armor;
  const pct = v => v == null ? "—" : Math.round(v * 100) + "%";
  let h = `<div class="panel it-list it-shoot"><div class="lbl">Hull HP to destroy${vit.length > 1 ? " "+`${UIx.help("Each vital part is its own kill. Shoot whichever is closest to breaking.")}` : ""}</div>
    <div class="it-hp">${vit.map(([p, i]) => `<button class="it-hpbig ${UI.part === i ? "on" : ""}" data-itpart="${i}"><b>${fmt(p.hp)}</b><span>${esc(pretty(p.n))}</span></button>`).join("")}</div>
    ${A ? `<div class="lbl" style="margin-top:10px">Armor · ${fmt(A.hp)} HP</div>
    <div class="it-arm"><span>Damage taken</span>${["physical", "energy", "distortion"].map(k => `<span class="it-chip ${A.mult[k] < 1 ? "lo" : A.mult[k] > 1 ? "hi" : ""}">${k[0].toUpperCase() + k.slice(1)} <b>${pct(A.mult[k])}</b></span>`).join("")}</div>
    ${(A.deflect?.physical || A.deflect?.energy) ? `<div class="it-arm"><span>Deflects hits under</span>${["physical", "energy"].filter(k => A.deflect[k]).map(k => `<span class="it-chip">${k[0].toUpperCase() + k.slice(1)} <b>${A.deflect[k]}</b></span>`).join("")}</div>` : ""}
    <div class="it-arm"><span>Signature</span>${[["ir", "IR"], ["em", "EM"], ["cs", "Cross-section"]].map(([k, l]) => `<span class="it-chip">${l} <b>×${(A.sig[k] ?? 1).toFixed(2)}</b></span>`).join("")}</div>` : ""}
  </div>`;
  const comps = (H.comps || []).filter(c => COMPK[c.kind] && c.hp).sort((a, b) => COMPK[a.kind][1] - COMPK[b.kind][1]);
  if (comps.length) h += `<div class="panel it-list"><div class="lbl">Critical components · ${comps.length} ${UIx.help("These are inside the hull. Get through the armor and the parts around them first. Power plant off means the ship is dead in space.")}</div>${comps.map(c => `<div class="it-prow k-${{POWR: "power", QDRV: "quantum", SHLD: "shield", COOL: "cooler", RADR: "radar"}[c.kind] || "door"}"><i></i><span class="it-rt"><b>${esc(COMPK[c.kind][0])}</b> <span class="muted">${esc(itemName(c.item) || "")}</span></span><span class="it-v">${fmt(c.hp)} HP</span></div>`).join("")}</div>`;
  const max = Math.max(...H.parts.map(p => p.hp || 0)) || 1;
  for (const t of TIERS){
    const L = H.parts.map((p, i) => [p, i]).filter(([p]) => p.tier === t).sort((a, b) => b[0].hp - a[0].hp); if (!L.length) continue;
    h += `<div class="panel it-list"><div class="lbl it-tl"><span class="it-sw t-${t}"></span>${TIER[t][0]} · ${L.length} ${UIx.help(TIER[t][1] + ".")}<span class="sp"></span><button class="chip xs ${UI.tiers[t] ? "on" : ""}" data-ittier="${t}">${UI.tiers[t] ? "Shown" : "Hidden"}</button></div>
      ${L.map(([p, i]) => `<button class="it-prow t-${t} ${UI.part === i ? "on" : ""}" data-itpart="${i}" style="--sw:#${partColor(H, i).toString(16).padStart(6, "0")}"><i></i><span class="it-rt"><b>${esc(pretty(p.n))}</b>${p.p >= 0 ? ` <span class="muted">on ${esc(pretty(H.parts[p.p].n))}</span>` : ""}</span><span class="it-bar2"><span style="width:${Math.max(2, Math.sqrt(p.hp / max) * 100).toFixed(0)}%"></span></span><span class="it-v">${fmt(p.hp)}</span></button>`).join("")}</div>`;
  }
  return h;
}

/* ---------- view ---------- */
function view(){
  if (UI.view === "board" || UI.view === "shoot"){ if (UI.tab !== UI.view){ UI.tab = cfg.tab = UI.view; UI.part = null; App.saveSettings(); } }
  else UI.view = UI.tab;
  const title = UI.tab === "shoot" ? "Critical targets" : "Targets & boarding";
  if (!App.desktop) return UIx.head("Ship Intel", title) + UIx.empty("◎", "Needs the desktop app", "Ship models come from SCEtherLink.exe.");
  load();
  let h = UIx.head("Ship Intel", title);
  if (M.err) return h + UIx.empty("⚠", "No ship list", esc(M.err));
  if (!M.names) return h + UIx.loading("Loading ships…");
  // (12-21 drill) no ship list yet (the game files haven't been read, or the read failed): the page threw here
  if (!M.names.size) return h + UIx.empty("◎", "No ships yet", "Ether Link reads the ships from your game files. Open Systems › Game folder to check it found the game.");
  if (!M.names.has(cfg.ship)) cfg.ship = M.names.has("AEGS_Reclaimer") ? "AEGS_Reclaimer" : [...M.names.keys()][0];
  const S = cfg.ship, res = UI.open ? matches(UI.q) : [], shoot = UI.tab === "shoot";
  if (shoot) loadHull(S);
  if (window.ShipCards){
    h += ShipCards.picker("intel", {cur: S, curName: nameOf(S), allow: M.names, onPick: pick});
    if (ShipCards.isOpen("intel")) return h;
  }
  h += `<div class="it-bar panel">
    ${shoot ? `<div class="seg it-seg">${[["holo", "Hull"], ["xray", "X-ray"]].map(([k, l]) => `<button class="${(UI.slook || "holo") === k ? "on" : ""}" data-itslook="${k}">${l}</button>`).join("")}</div>` : `<div class="seg it-seg">${[["ext", "External"], ["int", "Internal"]].map(([k, l]) => `<button class="${UI.ext === k ? "on" : ""}" data-itext="${k}">${l}</button>`).join("")}</div>`}
    ${shoot ? "" : UI.ext === "ext" ? `<div class="seg it-seg">${[["holo", "Hologram"], ["solid", "Model"]].map(([k, l]) => `<button class="${UI.look === k ? "on" : ""}" data-itlook="${k}">${l}</button>`).join("")}</div>` : ""}
    ${shoot ? "" : `<div class="chips">${[["comp", "Components"], ["board", "Boarding"]].map(([k, l]) => `<button class="chip ${UI.show[k] ? "on" : ""}" data-itshow="${k}">${l}</button>`).join("")}</div>`}
    ${cfg.recent.filter(id => id !== S && M.names.has(id)).length ? `<div class="it-recent"><span class="lbl">Recent</span>${cfg.recent.filter(id => id !== S && M.names.has(id)).slice(0, 6).map(id => `<button class="chip" data-itpick="${esc(id)}">${esc(nameOf(id))}</button>`).join("")}</div>` : ""}
  </div>`;
  const B = M.viewer && M.viewerFor === S ? M.viewer.bounds : null;
  const list = M.doc && M.viewerFor === S ? markersOf(M.doc, B) : [];
  const comps = list.filter(m => m.comp), board = list.filter(m => !m.comp);
  const row = m => `<button class="it-row k-${m.kind} ${UI.focus === m.key ? "on" : ""}" data-itfocus="${esc(m.key)}"><i></i><span class="it-rt"><b>${esc(m.title)}</b>${m.item ? ` <span class="muted">${esc(m.item)}</span>` : ""}<em>${esc(m.where)}</em></span>${m.primary ? `<span class="it-pri">PRIMARY</span>` : ""}</button>`;
  h += `<div class="it-wrap">
    <div class="panel it-3d it-${UI.ext}"><div class="it-title"><div><div class="it-name">${esc(nameOf(S))}</div><div class="it-sub">${esc(maker(S))} · ${shoot ? "damage parts" : UI.ext === "ext" ? "exterior" : "internal layout"} ${UIx.help("Stock loadout. The target's actual loadout may differ.")}</div></div><div class="sp"></div>
      ${["34", "top", "side", "front", "rear"].map(v => `<button class="btn ghost xs" data-itcam="${v}">${{"34": "3D", top: "Top", side: "Side", front: "Fore", rear: "Aft"}[v]}</button>`).join("")}${M.viewer && M.viewerFor === S && M.viewer.anim ? `<button class="btn xs ${M.viewer.anim.deployed ? "ghost" : ""}" data-itfold>${M.viewer.anim.labels[M.viewer.anim.deployed ? 0 : 1]}</button>` : ""}${M.viewer && M.viewerFor === S && M.viewer.gear ? `<button class="btn xs ${M.viewer.gear.down ? "" : "ghost"}" data-itgear>${M.viewer.gear.labels[M.viewer.gear.down ? 1 : 0]}</button>` : ""}${M.viewer && M.viewerFor === S ? (M.viewer.openings || []).map(o => `<button class="btn xs ${o.open ? "" : "ghost"}" data-itopen="${o.id}">${o.id === "all" && o.open ? "Close all" : esc(o.label)}</button>`).join("") : ""}</div>
      <div class="it-stage" id="itStage"><span class="of-3dbusy ${M.viewer && M.viewerFor === S ? "" : "on"}"><span class="spin"></span></span><div class="it-scan"></div><div class="it-tip" id="itTip"></div></div>
      ${shoot ? `<div class="it-legend">${TIERS.map(t => `<span><i class="t-${t}"></i>${TIER[t][0]}</span>`).join("")}<span class="muted">Click a part to isolate it</span></div>` : `<div class="it-legend"><span><i class="k-power"></i>Power plant</span><span><i class="k-quantum"></i>Quantum drive</span><span><i class="k-shield"></i>Shields</span><span><i class="k-cooler"></i>Coolers</span><span><i class="k-radar"></i>Radar</span><span><i class="k-door"></i>Ways in</span></div>`}
    </div>
    <div class="it-side">${shoot ? shootPanel(S) : `
      <div class="panel it-list"><div class="lbl">Targets · ${comps.length}</div>${comps.length ? comps.map(row).join("") : `<p class="muted">${M.doc ? "No components listed for this ship." : "Loading…"}</p>`}</div>
      <div class="panel it-list"><div class="lbl">Ways in · ${board.length}</div>${board.length ? board.map(row).join("") : `<p class="muted">${M.doc ? "No boarding points found in the game files." : "Loading…"}</p>`}</div>`}
    </div></div>`;
  setTimeout(() => mount(S), 0);
  return h;
}

function viewAbout(){
  return UIx.head("Ship Intel", "Data Source") + `<div class="grid2"><div class="panel"><div class="panel-title">Where the data comes from</div>
    <p class="hint" style="margin-top:0">Ship models, component positions and boarding points are built from your game files. Part HP comes from each ship's vehicle definition, and armor and components from the game database.</p>
    <p class="hint">Everything shown is the ship's stock layout. It doesn't show a target's real loadout: the game doesn't tell other programs what you've locked or scanned.</p></div></div>`;
}

/* ---------- 3D ---------- */
const TINT = {ext: 0x5fe3ff, int: 0x7ab8ff};
async function mount(S){
  const slot = document.getElementById("itStage"); if (!slot) return;
  if (!M.host){ M.host = document.createElement("div"); M.host.className = "m3d-host"; }
  if (M.host.parentNode !== slot) slot.prepend(M.host);
  if (M.viewer && M.viewerFor !== S){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; M.doc = null; }
  if (!M.viewer){
    if (M.vloading) return; M.vloading = true; M.partsKey = "";
    try { const mod = await import("/js/m3d/viewer.js");
      const v = await mod.createShipViewer(M.host, S, {pins: false, view: "34", zoom: .78});
      if (!here() || cfg.ship !== S){ v.dispose(); M.vloading = false; return here() && App.render(); }
      M.viewer = v; M.viewerFor = S; M.doc = v.doc; M.vloading = false; apply(true); return App.render(); }
    catch(e){ slot.insertAdjacentHTML("afterbegin", `<div class="note-box bad">${esc(e.message || e)}</div>`); }
    M.vloading = false;
  }
  apply(false);
  document.querySelector("#itStage .of-3dbusy")?.classList.remove("on");
}
function apply(fresh){
  const v = M.viewer; if (!v) return;
  const shoot = UI.tab === "shoot";
  const mode = shoot ? (UI.slook === "xray" ? "xray" : "holo") : UI.ext === "int" ? "xray" : UI.look;
  if (fresh || M.mode !== mode){ v.setHolo(mode, TINT[UI.ext]); M.mode = mode; }
  if (fresh){ v.setMarkers(markersOf(M.doc, v.bounds), key => { UI.focus = UI.focus === key ? null : key; App.render(); }); M.mode = mode; }
  v.filterMarkers(m => shoot ? m.comp && !m.minor : (m.comp ? UI.show.comp : UI.show.board));
  v.highlight(shoot ? null : UI.focus);
  const H = shoot && M.hullFor === cfg.ship ? M.hull : null;
  const key = H ? cfg.ship + "|" + UI.part + "|" + TIERS.map(t => +UI.tiers[t]).join("") + "|" + mode : "";
  if (key !== M.partsKey){ M.partsKey = key; v.setParts(H && gmap(H, v) ? groupCols(H, gmap(H, v)) : null, H ? onPart : null); }
}
function onPart(g, how, x, y){
  const H = M.hull; if (!H) return;
  const G = gmap(H) || H.g, i = g < 0 ? -1 : (G[g] < 0 ? rootVital(H) : G[g]);
  if (how === "click"){ UI.part = i < 0 || UI.part === i ? null : i; return App.render(); }
  const tip = document.getElementById("itTip"); if (!tip) return;
  const p = H.parts[i];
  if (!p || i < 0){ tip.classList.remove("on"); return; }
  tip.innerHTML = `<b>${esc(pretty(p.n))}</b><span>${fmt(p.hp)} HP · ${TIER[p.tier][0]}</span>`;
  tip.style.transform = `translate(${x + 14}px,${y + 10}px)`; tip.classList.add("on");
}
function drop(){ if (M.viewer){ M.viewer.dispose(); M.viewer = null; M.viewerFor = ""; M.doc = null; M.mode = null; M.partsKey = ""; } }
function pick(id){
  cfg.ship = id; cfg.recent = [id, ...cfg.recent.filter(x => x !== id)].slice(0, 8);
  UI.q = ""; UI.open = false; UI.focus = null; UI.part = null; App.saveSettings(); App.render();
}

/* ---------- events ---------- */
function onClick(e){
  const t = e.target, q = s => t.closest(s); let el;
  if ((el = q("[data-itpick]"))) return pick(el.dataset.itpick);
  if ((el = q("[data-itslook]"))){ UI.slook = cfg.slook = el.dataset.itslook; App.saveSettings(); return App.render(); }
  if ((el = q("[data-ittab]"))){ UI.tab = cfg.tab = el.dataset.ittab; UI.part = null; App.saveSettings(); return App.render(); }
  if ((el = q("[data-itpart]"))){ const i = +el.dataset.itpart; UI.part = UI.part === i ? null : i; return App.render(); }
  if ((el = q("[data-ittier]"))){ const t = el.dataset.ittier; UI.tiers[t] = !UI.tiers[t]; if (UI.part != null && M.hull?.parts[UI.part]?.tier === t) UI.part = null; return App.render(); }
  if ((el = q("[data-itext]"))){ UI.ext = el.dataset.itext; return App.render(); }
  if ((el = q("[data-itlook]"))){ UI.look = cfg.look = el.dataset.itlook; App.saveSettings(); return App.render(); }
  if ((el = q("[data-itshow]"))){ const k = el.dataset.itshow; UI.show[k] = !UI.show[k]; return App.render(); }
  if ((el = q("[data-itfocus]"))){ const k = el.dataset.itfocus; UI.focus = UI.focus === k ? null : k; return App.render(); }
  if ((el = q("[data-itcam]"))) return M.viewer?.setView(el.dataset.itcam);
  if (q("[data-itfold]")){ const v = M.viewer; if (v?.anim){ v.deployed(!v.anim.deployed); App.render(); } return; }
  if ((el = q("[data-itopen]"))){ const v = M.viewer, o = v?.openings?.find(x => x.id === el.dataset.itopen); if (o){ v.setOpen(o.id, !o.open); App.render(); } return; }
  if (q("[data-itgear]")){ const v = M.viewer; if (v?.gear){ v.gearDown(!v.gear.down); App.render(); } return; }
  if (UI.open && !q(".it-search") && !q(".it-cards") && !window.ShipCards){ UI.open = false; App.render(); }
}
const reRender = debounce(() => { App.render(); const i = document.getElementById("itQ"); if (i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 120);
function onInput(e){ if (e.target.dataset.itq !== undefined){ UI.q = e.target.value; UI.open = true; reRender(); } }
function onKey(e){
  if (e.target.dataset?.itq === undefined) return;
  if (e.key === "Enter"){ const r = matches(UI.q); if (r[0]) pick(r[0]); }
  if (e.key === "Escape"){ UI.q = ""; UI.open = false; App.render(); }
}
document.addEventListener("keydown", e => { if (here()) onKey(e); });

App.register({
  id: "intel", name: "Ship Intel", tagline: "Targets & boarding", icon: "◎", theme: "intel", rgb: "95,227,255",
  desc: "Look up any ship: where its power plant, quantum drive and other components sit, every way in for boarding, and what to shoot (part HP, armor, critical parts).",
  ui: UI, init, wide: true,
  nav: () => [["Ship Intel"], ["board", "◎", "Targets & boarding"], ["shoot", "✛", "Critical targets"], ["About"], ["about", "ⓘ", "Data Source"]],
  current: () => UI.view === "about" ? "about" : UI.tab,
  render: () => { if (UI.view === "about"){ drop(); return viewAbout(); } return view(); },
  leave: () => drop(),
  onClick, onInput,
  focusSearch: () => window.ShipCards ? ShipCards.open("intel") : document.getElementById("itQ")?.focus(),
  sideFoot: () => "DATA · GAME FILES · STOCK LAYOUT",
});
})();

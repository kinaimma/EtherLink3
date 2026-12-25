/* Tutorials (clarity pass, 12-18): plain step-by-step tours on the real screens. The screen darkens, one thing is
   highlighted, and a card says what it is in a sentence or two. No narrator. Every tour can be skipped, and replayed
   from Systems › Settings & Files › Help & tutorials. Which tours you've seen is kept in the settings file
   (App.sec("help")), separately for Ether Link and Interlink Portable since each has its own settings file.

   A step: {sel, title, text, place, before, pad}
     sel     CSS selector of what to highlight (all matches are joined into one box); none = a card in the middle
     place   "below" | "above" | "right" | "left" (default: whichever fits, below first)
     before  runs before the step is shown (switch app, open a page); the step waits a moment for it to draw
   Keys: → or Enter next, ← back, Esc skip. */
(() => {
const DEFS = {};
const T = {id: "", i: 0, layer: null, busy: false, queue: [], key: ""};
const cfg = () => { const c = App.sec("help"); c.seen = c.seen || {}; return c; };
const save = () => App.saveSettings();
const portable = () => window.EL_EDITION === "interlink";

function def(id, name, steps, opts = {}){ DEFS[id] = {id, name, steps, group: opts.group || "app", edition: opts.edition || "full", hidden: !!opts.hidden, pick: opts.pick}; }
const forEdition = d => d.edition === "both" || (d.edition === "portable") === portable();
function list(){ return Object.values(DEFS).filter(d => !d.hidden && forEdition(d)); }
function seen(id){ return !!cfg().seen[id]; }
function enabled(){ return cfg().auto !== false; }

/* shows a tour the first time, if tutorials are on and nothing else is in the way */
function maybe(id){
  if (!DEFS[id] || !forEdition(DEFS[id]) || T.id || !enabled() || seen(id)) return;
  setTimeout(() => { if (!T.id && !document.body.classList.contains("cv-open") && !document.getElementById("boot")) start(id); }, 700);
}
function start(id, queue = []){
  if (!DEFS[id]) return;
  const alt = DEFS[id].pick?.();   // a chooser that doesn't need asking (e.g. telemetry already live)
  if (alt !== undefined && alt !== null){ cfg().seen[id] = "done"; save(); const L = [].concat(alt); if (!L.length) return; return start(L[0], L.slice(1)); }
  T.queue = queue;
  App.closeDrawer?.();
  T.id = id; T.i = 0;
  if (!T.layer){
    T.layer = document.createElement("div"); T.layer.id = "tourLayer";
    T.layer.innerHTML = `<div class="tr-spot"></div><div class="tr-card" role="dialog" aria-live="polite"></div>`;
    T.layer.addEventListener("click", onClick);
    document.body.appendChild(T.layer);
  }
  T.layer.classList.add("on");
  show();
}
function end(done){
  if (!T.id) return;
  cfg().seen[T.id] = done ? "done" : "skipped"; save();
  T.id = "";
  const next = done ? T.queue.shift() : null;   // a chosen follow-on tour; Skip tour skips the rest too
  if (next && DEFS[next]){ T.i = 0; T.id = next; return show(); }
  T.queue = []; T.layer?.classList.remove("on");
}
function choose(k){
  const s = DEFS[T.id].steps[T.i], c = s.choices?.[+k]; if (!c) return;
  const L = [].concat(c[1] || []);
  cfg().seen[T.id] = "done"; save();
  if (!L.length){ T.id = ""; T.queue = []; T.layer?.classList.remove("on"); return; }
  T.id = L[0]; T.i = 0; T.queue = L.slice(1); show();
}
async function show(){
  const d = DEFS[T.id]; if (!d) return;
  const s = d.steps[T.i];
  T.busy = true;
  if (s.before){ try { s.before(); } catch(e){ console.error(e); } await new Promise(r => setTimeout(r, s.wait || 450)); }
  T.busy = false;
  if (!T.id) return;
  place(s, d);
}
function rectOf(sel){
  if (!sel) return null;
  if (Array.isArray(sel)){ for (const x of sel){ const r = rectOf(x); if (r) return r; } return null; }   // first one that's on screen
  const els = [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null || getComputedStyle(e).position === "fixed");
  if (!els.length) return null;
  const r = els.map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
  if (!r.length) return null;
  return {left: Math.min(...r.map(x => x.left)), top: Math.min(...r.map(x => x.top)), right: Math.max(...r.map(x => x.right)), bottom: Math.max(...r.map(x => x.bottom))};
}
function place(s, d){
  const card = T.layer.querySelector(".tr-card");
  const n = d.steps.length, last = T.i === n - 1;
  card.innerHTML = `<div class="tr-top"><span class="tr-n">${T.i + 1} / ${n}</span><span class="tr-dots">${d.steps.map((_, k) => `<i class="${k === T.i ? "on" : k < T.i ? "past" : ""}"></i>`).join("")}</span></div>
    <h3>${esc(s.title)}</h3><p>${typeof s.text === "function" ? s.text() : s.text}</p>
    ${s.choices ? `<div class="tr-choices">${s.choices.map(([l], k) => `<button class="btn ${k === 0 ? "primary" : k === s.choices.length - 1 ? "ghost" : ""} sm" data-trc="${k}">${esc(l)}</button>`).join("")}</div>`
    : `<div class="tr-btns">${last ? "" : `<button class="linkish tr-skip" data-tr="skip">Skip tour</button>`}<span class="sp"></span>
      ${T.i ? `<button class="btn ghost sm" data-tr="back">Back</button>` : ""}<button class="btn primary sm" data-tr="next">${last && !T.queue.length ? "Done" : !T.i && !s.sel ? "Start" : "Next"}</button></div>`}`;
  T.key = "";
  pos(s);
  setTimeout(() => card.querySelector("[data-tr=next], [data-trc]")?.focus(), 0);
}
/* puts the highlight and the card where the target is; called again while the step is up, so it follows screens that
   slide in or change size (only writes when something moved) */
function pos(s){
  const spot = T.layer.querySelector(".tr-spot"), card = T.layer.querySelector(".tr-card");
  const r = rectOf(s.sel), pad = s.pad ?? 8;
  const key = r ? [r.left, r.top, r.right, r.bottom, innerWidth, innerHeight].map(Math.round).join() : "none" + innerWidth + "x" + innerHeight;
  if (key === T.key) return; T.key = key;
  if (!r){
    Object.assign(spot.style, {left: innerWidth / 2 + "px", top: innerHeight / 2 + "px", width: "0px", height: "0px"});
    spot.classList.add("none");
    card.className = "tr-card mid"; card.style.left = card.style.top = "";
    return;
  }
  spot.classList.remove("none");
  Object.assign(spot.style, {left: r.left - pad + "px", top: r.top - pad + "px", width: r.right - r.left + pad * 2 + "px", height: r.bottom - r.top + pad * 2 + "px"});
  card.className = "tr-card";
  const cw = card.offsetWidth, ch = card.offsetHeight, gap = 16, M = 12;
  const fits = {below: r.bottom + pad + gap + ch < innerHeight - M, above: r.top - pad - gap - ch > M, right: r.right + pad + gap + cw < innerWidth - M, left: r.left - pad - gap - cw > M};
  const where = s.place && fits[s.place] ? s.place : ["below", "above", "right", "left"].find(k => fits[k]) || "below";
  let x, y;
  if (where === "below" || where === "above"){ x = (r.left + r.right) / 2 - cw / 2; y = where === "below" ? r.bottom + pad + gap : r.top - pad - gap - ch; }
  else { y = (r.top + r.bottom) / 2 - ch / 2; x = where === "right" ? r.right + pad + gap : r.left - pad - gap - cw; }
  card.style.left = Math.max(M, Math.min(x, innerWidth - cw - M)) + "px";
  card.style.top = Math.max(M, Math.min(y, innerHeight - ch - M)) + "px";
}
setInterval(() => { if (T.id && !T.busy && DEFS[T.id]) pos(DEFS[T.id].steps[T.i]); }, 400);
function go(k){
  if (T.busy || !DEFS[T.id]) return;
  const n = DEFS[T.id].steps.length;
  if (k === "next"){ if (T.i >= n - 1) return end(true); T.i++; show(); }
  if (k === "back" && T.i > 0){ T.i--; show(); }
  if (k === "skip") end(false);
}
function onClick(e){ const c = e.target.closest("[data-trc]"); if (c){ e.preventDefault(); return choose(c.dataset.trc); } const b = e.target.closest("[data-tr]"); if (b){ e.preventDefault(); go(b.dataset.tr); } }
addEventListener("keydown", e => {
  if (!T.id) return;
  if (e.key === "Escape"){ e.preventDefault(); e.stopPropagation(); go("skip"); }
  else if (DEFS[T.id]?.steps[T.i]?.choices) return;   // a choice: Tab and Enter work on the focused button
  else if (e.key === "ArrowRight" || e.key === "Enter"){ e.preventDefault(); e.stopPropagation(); go("next"); }
  else if (e.key === "ArrowLeft"){ e.preventDefault(); e.stopPropagation(); go("back"); }
}, true);
addEventListener("resize", () => { if (T.id && !T.busy) pos(DEFS[T.id].steps[T.i]); });

/* Help & tutorials panel (Systems › Settings & Files; Interlink Settings in Portable) */
function panel(){
  const c = cfg(), L = list();
  return `<div class="panel"><div class="panel-title">Help &amp; tutorials</div>
    <label class="opt-chk"><input type="checkbox" data-tour-auto ${enabled() ? "checked" : ""}> Show a short tour the first time I open an app</label>
    <div class="tr-list">${L.map(d => `<div class="tr-row"><span>${esc(d.name)}</span><span class="muted">${c.seen[d.id] === "done" ? "Seen" : c.seen[d.id] === "skipped" ? "Skipped" : "Not seen"}</span><button class="btn ghost sm" data-tour-play="${d.id}">Play</button></div>`).join("")}</div>
    <div style="margin-top:12px"><button class="btn ghost" data-tour-reset>Show all tours again</button></div></div>`;
}
document.addEventListener("click", e => {
  const p = e.target.closest?.("[data-tour-play]"); if (p){ e.preventDefault(); start(p.dataset.tourPlay); return; }
  if (e.target.closest?.("[data-tour-reset]")){ cfg().seen = {}; save(); App.toast("All tours will show again."); App.render(); }
});
document.addEventListener("change", e => { if (e.target.matches?.("[data-tour-auto]")){ cfg().auto = e.target.checked; save(); } });

/* first launch: after the boot screen (and the cache screen, if it opened) */
function firstLaunch(){ maybe(portable() ? "portable-first" : "el3-first"); }
addEventListener("el-booted", () => setTimeout(firstLaunch, 1600));
addEventListener("load", () => setTimeout(() => { if (!document.getElementById("boot")) firstLaunch(); }, 2500));

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c]);
window.Tour = {def, start, maybe, panel, list, seen, stop: () => end(false), get active(){ return T.id; }};

/* ---------------- the tours ---------------- */
const home = () => { if (App.cur?.id !== "home") App.switchTo("home"); };
def("el3-first", "Welcome to Ether Link", [
  {title: "Welcome to Ether Link", text: "This short tour shows you where everything is.", before: home},
  {sel: "#hmStat, #hmStat .hm-sum", title: "Status", text: "The home screen shows whether Ether Link found your game and the status of each module it tracks. It'll alert you to anything that needs your attention.", before: home},
  {sel: "#osBtn, #menuBtn", title: "App menu", text: "Open the app menu here, or press <b>Ctrl+K</b> from anywhere.", place: "right"},
  {sel: ".ch-task .tk-os, .ch-task .tk-pin, .ch-task .tk-apps", title: "Home & the taskbar", text: "Home brings you back to this screen. Apps you open appear down here on the taskbar.", place: "above"},
  {sel: "#afkChip", title: "Anti-AFK", text: "Ether Link has an Anti-AFK feature, which you can turn on and off here or in the Systems app. More options are available there.", place: "above"},
  {sel: '.ch-task .tk[data-tk="telemetry"]', title: "Interlink", text: "Interlink shows your ship, crew and fleet live while you play. Set up telemetry in Interlink › Telemetry setup.<span class=\"tr-foot\">Hover any <b>?</b> for a short explanation. Replay this tour in Systems › Settings &amp; Files.</span>", place: "above"},
], {group: "start"});

/* Interlink: first visit asks which help you want; if telemetry is already live it goes straight to the Interlink tour */
const teleKind = () => App.byId.telemetry?.teleStatus?.().kind;
const toTele = () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); if (App.byId.telemetry.ui.view !== "tsetup") App.nav("tsetup"); };
const toDeck = () => { if (App.cur?.id !== "telemetry") App.switchTo("telemetry"); if (App.byId.telemetry.ui.view !== "deck") App.nav("deck"); };
def("app:telemetry", "Interlink (first visit)", [
  {title: "Welcome to Interlink", text: "Interlink needs telemetry enabled to work properly. Would you like help enabling it?",
   choices: [["Telemetry + Interlink tutorial", ["tele", "interlink"]], ["Telemetry tutorial", ["tele"]], ["Interlink tutorial", ["interlink"]], ["Skip", []]]},
], {edition: "both", hidden: true, pick: () => teleKind() === "live" ? "interlink" : null});
def("tele", "Telemetry", [
  {sel: ".tl-box", title: "Telemetry status", text: "Shows whether telemetry is set up and connected. Until it is, Interlink shows demo data.", before: toTele, place: "below"},
  {sel: ".panel.tl-steps", title: "Turn on telemetry", text: "It's one setting in the game's options. Ether Link ticks each step off once it can see it's done.", before: toTele, place: "below"},
  {sel: ".tl-box", title: "Connect", text: "When it's enabled, start Star Citizen and load in. Ether Link connects on its own, or press <b>Connect</b> here.", before: toTele, place: "below"},
  {sel: ".dk-head .dk-src", title: "Demo or live", text: "This shows <b>DEMO</b> until telemetry is connected, then <b>LIVE</b>. Click it any time to come back to Telemetry setup.", before: toDeck, wait: 700, place: "below"},
], {edition: "both"});
def("interlink", "Interlink", [
  {sel: ".dk-tabs", title: "Tabs", text: "Switch between Custom, On foot, Flight, Ground, MFD, Party and Fleet.", before: toDeck, wait: 700, place: "below"},
  {sel: ".dk-auto", title: "Auto switch", text: "Follows the seat you're in: on foot, ship or ground vehicle.", before: toDeck, place: "below"},
  {sel: ".dk-who", title: "Whose readouts", text: "Show your own readouts, or a crew member's when you're in a fleet.", before: toDeck, place: "below"},
  {sel: '.dk-tab[data-dktab="fleet"]', title: "Fleet", text: "Host or join a fleet to share status with your crew.", before: toDeck, place: "below"},
  {sel: '.dk-ib[data-dk="edit"]', title: "Layouts", text: "Press <b>✎</b> to move, resize, hide or add panels on a tab. The <b>Custom</b> tab is yours to fill with panels from any tab.", before: toDeck, place: "below"},
  {sel: '.dk-ib[data-dk="help"], .dk-ib[data-dk="setup"]', title: "Help and settings", text: "<b>?</b> explains each tab and the warning lights. <b>⚙</b> opens Interlink's settings, including Telemetry setup.", before: toDeck, place: "below"},
], {edition: "both"});

/* first visit to each app: what it's for (with its pages on the left), then the one or two things to try first */
const side = (name, line) => ({sel: "#sidebar .nav-btn", title: name, text: line + " Its pages are listed on the left.", place: "right"});
const nav = (f, v) => () => { if (App.cur?.id !== f) App.switchTo(f); if (v && App.cur.ui.view !== v) App.nav(v); };
def("app:shipyard", "Shipyard", [
  side("Shipyard", "Build a ship's loadout, save it to your hangar and buy the parts."),
  {sel: ".sc-pick input, .sy-pick input", title: "Pick a ship", text: "Search for a ship to load its stock loadout, then press <b>Swap</b> on any part to change it.", before: nav("shipyard", "build")},
]);
def("app:intel", "Ship Intel", [
  side("Ship Intel", "Look up any ship's components and ways in."),
  {sel: ".sc-pick input", title: "Pick a ship", text: "Search for the ship you're up against.", before: nav("intel", "board")},
  {sel: ".it-side", title: "Targets and ways in", text: "Click a component or a way in to find it on the model. <b>Critical targets</b> shows hull HP, armor and the parts that break off.", place: "left"},
]);
def("app:armory", "Armory", [
  side("Armory", "Rank FPS and ship weapons by damage at any range."),
  {sel: ".ar-ctl", title: "Set up the fight", text: "Pick the range, fight length and weapon type. The chart updates as you change them.", before: nav("armory", "rank")},
  {sel: ".ar-chart", title: "Rankings", text: "Click a weapon to see where to buy it in Item Finder.", place: "above"},
]);
def("app:outfits", "Outfits", [
  side("Outfits", "Try on armor and clothing and see the combined stats."),
  {sel: ".of-col:not(.of-statcol)", title: "Slots", text: "Pick a slot, then choose a piece from the list below it. The outfit's totals are on the right.", before: nav("outfits", "tryon"), place: "right"},
  {sel: ".of-cat", title: "Pieces", text: "Filter by maker, class or where to get it. <b>⇄</b> compares a piece with what you're wearing.", place: "above"},
]);
def("app:items", "Item Finder", [
  side("Item Finder", "Find where to buy or loot any item."),
  {sel: "#searchBox", title: "Search", text: "Type an item name to see every shop that sells it, cheapest first.", before: nav("items", "search")},
  {sel: '#sidebar .nav-btn[data-nav="nearby"]', title: "Nearby loot", text: "Shows what can spawn as loot where you are, read from the game while you play.", place: "right"},
]);
def("app:tracker", "Item Tracker", [
  side("Item Tracker", "Keep track of what you own and where it's stored."),
  {sel: "#trkAdd", title: "Add an item", text: "This is to help you keep track of your storage. Search for an item, then pick where it is and how many.", before: nav("tracker", "items")},
]);
def("app:blueprints", "Blueprints", [
  side("Blueprints", "Look up any craftable item's ingredients and craft time."),
  {sel: "#searchBox", title: "Search", text: "Search for an item to see its blueprint and which missions give it.", before: nav("blueprints", "search")},
  {sel: ".bp-b", title: "Tracked", text: "Click <b>☆</b> on a blueprint to track it. Tracked blueprints collect here with a combined shopping list.", place: "left"},
]);
def("app:wikelo", "Wikelo Tracker", [
  side("Wikelo Tracker", "Track Wikelo Emporium projects and the materials they need."),
  {sel: ".act-tgl", title: "Activate a project", text: "Press <b>Activate</b> on the projects you're working on. Their materials add up on the Active board.", before: nav("wikelo", "browse")},
  {sel: '#sidebar .nav-btn[data-nav="inventory"]', title: "Inventory", text: "Log the materials you already have and where they're stored. This also syncs with Item Tracker.", place: "right"},
]);
def("app:missions", "Missions", [
  side("Missions", "Search every contract in the game: who offers it, what it pays and what it drops."),
  {sel: "#searchBox", title: "Search", text: "Search contracts by title, or open <b>Browse</b> to filter by system and type.", before: nav("missions", "search")},
  {sel: '#sidebar .nav-btn[data-nav^="fx:"]', title: "Factions", text: "Track your reputation with each faction. Contracts you finish are added from the game automatically.", place: "right"},
]);
def("app:uex", "UEX Lite", [
  side("UEX Lite", "Commodity prices and trade data from UEX."),
  {sel: ".mw-cards", title: "Market watch", text: () => `The biggest price moves right now. Click any commodity to see where to sell or buy it. Data is pulled from UEX every ${App.sec("uex").refreshMin || 5} minutes.`, before: nav("uex", "watch")},
]);
def("app:cargo", "Cargo Planner", [
  side("Cargo Planner", "Plan how your hauling contracts fit in your ship."),
  {sel: ".sc-pick input", title: "Pick your ship", text: "Search for the ship you're hauling with. Its cargo grids are built directly from the game files."},
  {sel: ".cg-left", title: "Contracts", text: "Add a row for each delivery. Contracts you accept in game show up here on their own.", place: "right"},
]);
def("app:mining", "Regolith", [
  side("Regolith", "Where to mine each ore, signature scanning, mining gear and a crack calculator."),
  {sel: '#sidebar .nav-btn[data-nav="scanner"]', title: "Signature scanner", text: "Type the signature you see in game to find out which ore it is and how many rocks.", place: "right"},
  {sel: '#sidebar .nav-btn[data-nav="crack"]', title: "Can I crack it?", text: "Enter a rock's mass and resistance to check whether your laser and gadgets can break it.", place: "right"},
]);
def("app:starmap", "Star Map", [
  side("Star Map", "Stanton, Pyro and Nyx in 3D, from the game files."),
  {sel: ".sm-search", title: "Find a place", text: "Search for a planet, moon, station or outpost. <b>☆</b> saves it to your favorites."},
]);
def("app:radio", "HCN Radio", [
  side("HCN Radio", "Listen to HCN's in-game radio stations."),
  {sel: ".sig-strip", title: "Signal", text: "Choose how clear the signal sounds. <b>Immersive</b> uses telemetry and Game.log to follow where you are in the game and adjust the signal quality automatically.", before: nav("radio", "stations")},
]);
def("app:systems", "Systems", [
  side("Systems", "Anti-AFK, your game folder, keybindings and Ether Link's settings."),
  {sel: '#sidebar .nav-btn[data-nav="settings"]', title: "Settings & Files", text: "Ether Link's settings, telemetry status and more are here.", place: "right"},
]);

/* Interlink Portable: the start screen builds or imports the ship cache, then Interlink opens */
def("portable-first", "Welcome to Interlink Portable", [
  {title: "Welcome to Interlink Portable", text: "This short tour shows you how to get started."},
  {sel: ".ilp-root .panel", title: "Build or import the cache", text: "Interlink needs a cache of your ships' 3D models. Build it from your game files, or import a cache file from Ether Link."},
  {sel: ['.ch-task .tk[data-tk="telemetry"]', '.ch-jump[data-go="telemetry"]'], title: "Interlink", text: "Open Interlink once the cache is ready. It'll help you set up telemetry the first time.<span class=\"tr-foot\">Hover any <b>?</b> for a short explanation.</span>", place: "above"},
], {group: "start", edition: "portable"});
})();

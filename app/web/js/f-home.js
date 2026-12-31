/* Home (Ether Link 3): where every window opens, and where closing the app you're in takes you. A holoscreen in
   standby: the panel powered down to a glowing line, the time, what Ether Link is doing (game data, game cache,
   telemetry, web data) and your pinned apps. Clicking the screen opens the app menu. Not on the taskbar.
   Clarity pass 12-18: the status rows say plainly what's going on, with a link to fix anything that needs it. */
(() => {
const UI = {view: "home"};
let clock = 0;

/* [label, value, ok|busy|warn, action text, action attributes] */
function rows(){
  const g = GameCache.st, out = [];
  out.push(g?.game ? ["Game data", g.game, "ok"] : ["Game data", "Star Citizen not found", "warn", "Set game folder", `data-feature-go="systems" data-view="folder"`]);
  if (g?.game) out.push(GameCache.active() ? ["Game cache", `Building ${Math.floor((g.overall || 0) * 100)}%`, "busy", "Watch", `data-cachewatch="1"`] : ["Game cache", "Ready", "ok"]);
  const t = App.byId.telemetry?.teleStatus?.();
  if (t) out.push(t.kind === "live" ? ["Telemetry", "Connected", "ok"]
    : t.kind === "setup" ? ["Telemetry", "Setup not completed", "warn", "Set up", `data-feature-go="telemetry" data-view="tsetup"`]
    : t.kind === "waiting" ? ["Telemetry", "Waiting for Star Citizen", "busy"]
    : ["Telemetry", "Not connected", "busy", "Open", `data-feature-go="telemetry" data-view="tsetup"`]);
  const wp = document.getElementById("warmPill"), wt = wp ? (wp.textContent || "").replace(/^WEB DATA\s*/i, "").trim() : "";
  out.push(wt && !/READY/i.test(wt) ? ["Web data", `Loading ${wt}`, "busy"] : ["Web data", "Ready", "ok"]);
  const hud = App.byId.hud?.homeRow?.();      // the HUD's line (KinaImma 12-20): on, which layout; off with a way in
  if (hud) out.push(hud[2] ? [hud[0], hud[1], "hud"] : [hud[0], hud[1], "off", "Open", `data-feature-go="hud"`]);
  return out;
}
function summary(){
  const g = GameCache.st;
  if (!g?.game) return ["warn", "Star Citizen could not be automatically located. Set the game folder in Systems."];
  if (GameCache.active()) return ["busy", "Building the game cache. Apps marked Building are locked until it finishes."];
  return ["ok", "Ether Link is ready."];
}
function status(){
  const [sc, st] = summary();
  return `<div class="hm-sum ${sc}">${esc(st)}</div>` + rows().map(([k, v, c, act, a]) =>
    `<div class="hm-row ${c}"><span>${esc(k)}</span><i></i><b>${esc(v)}</b>${act ? `<button class="hm-act" ${a}>${esc(act)}</button>` : ""}</div>`).join("");
}

function view(){
  const d = new Date(), pins = App.pins().map(id => App.byId[id]).filter(Boolean);
  return `<div class="hm-root" data-home="1">
    <div class="hm-screen" data-homewake="1" title="Open the app menu">
      <div class="hm-glass"></div><div class="hm-line"></div>
      <div class="hm-in">
        <div class="hm-mark">◈</div>
        <div class="hm-os">ETHER LINK <small>V${esc((App.info?.version || "3.0").replace(/-dev$/, ""))}</small></div>
        <div class="hm-time" id="hmTime">${hmClock(d)}</div>
        <div class="hm-date" id="hmDate">${d.toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"}).toUpperCase()}</div>
        <div class="hm-stat" id="hmStat">${status()}</div>
        <div class="hm-hint">CLICK TO OPEN <b>APPS</b> · CTRL+K</div>
      </div>
    </div>
    ${pins.length ? `<div class="hm-pins">${pins.map(f => `<button class="hm-pin ${App.locked(f.id) ? "locked" : ""}" data-feature="${f.id}" style="--f-rgb:${f.rgb}" title="${esc(App.line(f))}"><span>${f.iconH}</span>${esc(f.name)}</button>`).join("")}</div>` : ""}
  </div>`;
}

function hmClock(d){ const [t, ap] = App.clock(d, false, true); return ap ? `${t}<small>${ap}</small>` : t; }

function tick(){
  if (App.cur?.id !== "home"){ clearInterval(clock); clock = 0; return; }
  const d = new Date(), t = document.getElementById("hmTime"); if (!t) return;
  /* write only what changed: replacing the status rows every second ate clicks on their buttons,
     or sent them to the app menu behind (stress test 12-20) */
  const c = hmClock(d); if (t._h !== c){ t.innerHTML = c; t._h = c; }
  const s = document.getElementById("hmStat"); if (!s) return;
  const h = status(); if (s._h !== h){ if (s._h !== undefined || s.innerHTML !== h) s.innerHTML = h; s._h = h; }   // first tick: render() already wrote it
}

/* (12-24) from Interlink Portable on this PC: once, offer its FrontierNav account and its Interlink, HUD and Stream Deck
   settings (migrate.go). Only what Ether Link doesn't have; with two FrontierNav accounts, the player picks one. */
async function moveOffer(){
  let o; try { o = await App.api("/api/move"); } catch(e){ return; }
  if (!o?.available || o.done) return;
  const both = o.fnavPortable && o.fnavMine, items = [];
  if (o.fnavPortable && !both) items.push("Your FrontierNav account, with its friends and groups");
  if (o.sections?.length || o.deck) items.push("Your Interlink, HUD and Stream Deck settings");
  let body = `<p>Interlink Portable is set up on this PC. Bring these over to Ether Link?</p>${items.length ? `<ul>${items.map(i => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}`;
  if (both) body += `<p class="mt">Both apps have a FrontierNav account. Friends and groups stay with the account you keep.</p>
    <label class="opt-chk"><input type="radio" name="mvfn" value="portable" checked> Use Interlink Portable's account</label>
    <label class="opt-chk"><input type="radio" name="mvfn" value="keep"> Keep Ether Link's account</label>`;
  App.modal("Interlink Portable", body, [
    {label: "Bring over", cls: "primary", onClick: m => {
      const fn = both ? (m.querySelector("input[name=mvfn]:checked")?.value || "keep") : o.fnavPortable ? "portable" : "keep";
      App.api("/api/move", {json: {fnav: fn, settings: true}}).then(r => {
        if (r?.error) return App.toast(r.error, true);
        App.toast("Brought over from Interlink Portable");
        if ((r?.moved || []).some(k => k !== "frontiernav" && k !== "streamdeck")) setTimeout(() => location.reload(), 800);   // the settings file changed under the page
      }).catch(e => App.toast(e.message, true));
    }},
    {label: "No thanks", onClick: () => { App.api("/api/move", {json: {dismiss: true}}).catch(() => {}); }},
  ]);
}

App.register({
  init(){ if (App.desktop && window.EL_EDITION !== "interlink") setTimeout(moveOffer, 2500); },
  id: "home", name: "Ether Link", tagline: "Home", icon: "◈", theme: "intel", rgb: "95,200,255", hidden: true, wide: true,
  desc: "The home screen.",
  ui: UI,
  nav: () => [],
  render: view,
  after(){ if (!clock) clock = setInterval(tick, 1000); },
  onClick(e){
    if (e.target.closest("[data-cachewatch],.hm-act")) return;   // the row links do their own thing
    if (e.target.closest("[data-homewake]")){ document.querySelector(".hm-screen")?.classList.add("wake"); setTimeout(() => App.openDrawer(), 180); }
  },
});
})();

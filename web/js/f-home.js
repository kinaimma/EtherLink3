/* Home (Ether Link 3): where every window opens, and where closing the app you're in takes you. A holoscreen in
   standby: the panel powered down to a glowing line, the time, what the app is doing (game build, ship cache, web
   data) and your pinned apps. Clicking the screen powers on the Ether Link OS menu. Not on the taskbar. */
(() => {
const UI = {view: "home"};
let clock = 0;
const pad = n => String(n).padStart(2, "0");

function status(){
  const g = GameCache.st, rows = [];
  rows.push(["GAME DATA", g?.game ? g.game.toUpperCase() : "NO GAME FOLDER FOUND", g?.game ? "ok" : "warn"]);
  if (g?.game) rows.push(["GAME CACHE", GameCache.active() ? `BUILDING ${Math.floor((g.overall || 0) * 100)}%` : "READY", GameCache.active() ? "busy" : "ok"]);
  const wp = document.getElementById("warmPill");
  rows.push(["WEB DATA", wp ? (wp.textContent || "").replace(/^WEB DATA\s*/, "") || "LOADING" : "READY", wp && !/READY/.test(wp.textContent) ? "busy" : "ok"]);
  return rows.map(([k, v, c]) => `<div class="hm-row ${c}"><span>${k}</span><i></i><b>${esc(v)}</b></div>`).join("");
}

function view(){
  const d = new Date(), pins = App.pins().map(id => App.byId[id]).filter(Boolean);
  return `<div class="hm-root" data-home="1">
    <div class="hm-screen" data-homewake="1" title="Open the Ether Link OS menu">
      <div class="hm-glass"></div><div class="hm-line"></div>
      <div class="hm-in">
        <div class="hm-mark">◈</div>
        <div class="hm-os">ETHER LINK OS <small>V${esc((App.info?.version || "3.0").replace(/-dev$/, ""))}</small></div>
        <div class="hm-time" id="hmTime">${hmClock(d)}</div>
        <div class="hm-date" id="hmDate">${d.toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"}).toUpperCase()}</div>
        <div class="hm-stat" id="hmStat">${status()}</div>
        <div class="hm-hint">STANDBY · <b>CLICK TO OPEN EL·OS</b></div>
      </div>
    </div>
    ${pins.length ? `<div class="hm-pins">${pins.map(f => `<button class="hm-pin ${App.locked(f.id) ? "locked" : ""}" data-feature="${f.id}" style="--f-rgb:${f.rgb}"><span>${f.icon}</span>${esc(f.name)}</button>`).join("")}</div>` : ""}
  </div>`;
}

function hmClock(d){ const [t, ap] = App.clock(d, false, true); return ap ? `${t}<small>${ap}</small>` : t; }

function tick(){
  if (App.cur?.id !== "home"){ clearInterval(clock); clock = 0; return; }
  const d = new Date(), t = document.getElementById("hmTime"); if (!t) return;
  t.innerHTML = hmClock(d);
  const s = document.getElementById("hmStat"); if (s) s.innerHTML = status();
}

App.register({
  id: "home", name: "Ether Link", tagline: "Standby", icon: "◈", theme: "intel", rgb: "95,200,255", hidden: true, wide: true,
  desc: "The home screen.",
  ui: UI,
  nav: () => [],
  render: view,
  after(){ if (!clock) clock = setInterval(tick, 1000); },
  onClick(e){ if (e.target.closest("[data-homewake]")){ document.querySelector(".hm-screen")?.classList.add("wake"); setTimeout(() => App.openDrawer(), 180); } },
});
})();

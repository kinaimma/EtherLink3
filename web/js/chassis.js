"use strict";
/* Ether Link OS (2026-12-03): the app as an OS with apps running inside it.
   - Every app is full screen in its own window (its colour, its title bar, its own menu on the left).
   - The OS (top bar, news wire, feature menu) is hidden. A floating holographic button top-left slides it out over
     the app, which darkens behind a sci-fi divider. Esc, a click on the app, or the button again closes it.
   - The taskbar along the bottom is the OS too: the apps you opened recently, "minimized" in a washed-out version of
     their colour, the running one lit; the tray on the right holds link, AFK, saved, version, session and clock.
   - The Deck (Fleet + telemetry) gets the same button and taskbar.
   Recent apps are kept in localStorage (el.tasks); Fleet and Deck are always pinned.
   localStorage el.chassis = "0" falls back to the old top bar + sidebar layout. */
(() => {
  let on = true; try { on = localStorage.getItem("el.chassis") !== "0"; } catch(e){}
  if (!on || typeof App === "undefined") return;
  const B = document.body; B.classList.add("chassis");
  const $ = s => document.querySelector(s), h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; };
  const escH = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));

  /* the floating OS button */
  const btn = h("button", "", `<span class="ob-hex"></span><span class="ob-ic"><i></i><i></i><i></i></span><span class="ob-scan"></span>`);
  btn.id = "osBtn"; btn.title = "Ether Link OS: apps, search and settings (Ctrl+K)"; btn.setAttribute("aria-label", "Open the Ether Link menu");
  btn.addEventListener("click", e => { e.stopPropagation(); App.toggleDrawer(); });
  B.appendChild(btn);

  /* the divider under the OS top bar */
  B.appendChild(h("div", "ch-osbar", `<i class="l"></i><span>ETHER LINK OS</span><i class="r"></i>`));

  /* the OS top bar: running app + sister apps */
  const top = $(".topbar");
  const run = h("span", "ch-run"); top.querySelector(".brand").after(run);
  const jumps = h("span", "ch-jumps", `<button class="ch-jump" data-go="fleet"><b>⬡</b> Fleet</button><button class="ch-jump" data-go="telemetry"><b>⌁</b> Deck</button>`);
  top.querySelector(".top-right").appendChild(jumps);
  jumps.addEventListener("click", e => { const b = e.target.closest("[data-go]"); if (b) App.switchTo(b.dataset.go); });

  /* the app window: a title bar above the app's own menu and page */
  const lay = $(".layout"), win = h("section", "ch-app"), bar = h("header", "ch-appbar");
  lay.before(win); win.append(bar, lay);
  bar.innerHTML = `<span class="ab-ic"></span><span class="ab-nm"><b></b><small></small></span><span class="ab-sep"></span><span class="ab-view"></span><span class="ab-back"></span><span class="ab-sp"></span>
    <button class="ab-btn" data-abpop title="Open this page in its own window">⧉ <span>Pop out</span></button>`;
  bar.querySelector(".ab-back").appendChild($("#backBtn"));
  bar.querySelector("[data-abpop]").addEventListener("click", () => App.popOut(App.cur.id, App.viewKey()));

  /* the taskbar */
  const task = h("footer", "ch-task", `<span class="tk-os"><i></i>EL·OS</span><span class="tk-pin"></span><i class="tk-div"></i><span class="tk-apps"></span><span class="tk-sp"></span><span class="tk-tray"></span>`);
  B.appendChild(task);
  const tray = task.querySelector(".tk-tray");
  tray.innerHTML = `<span class="tk-link"></span><span class="tk-slot"></span><i class="tk-sep"></i><span>SESSION <b class="tk-sess">00:00:00</b></span>`;
  for (const id of ["afkChip", "saveStatus", "verTag"]){ const el = document.getElementById(id); if (el) tray.querySelector(".tk-slot").appendChild(el); }
  task.querySelector(".tk-os").addEventListener("click", () => App.toggleDrawer());

  let tasks = []; try { tasks = JSON.parse(localStorage.getItem("el.tasks") || "[]"); } catch(e){}
  const MAXT = 7;
  const saveT = () => { try { localStorage.setItem("el.tasks", JSON.stringify(tasks)); } catch(e){} };
  const PIN = ["fleet", "telemetry"];   // always on the taskbar: the two halves of the Deck
  function drawTasks(){
    const cur = App.cur?.id, box = task.querySelector(".tk-apps");
    task.querySelector(".tk-pin").innerHTML = PIN.filter(id => App.byId[id]).map(id => { const f = App.byId[id];
      return `<button class="tk pin ${id === cur ? "on" : ""}" data-tk="${id}" style="--t-rgb:${f.rgb}" title="${escH(f.name)} · ${escH(f.tagline || "")}"><span class="tk-ic">${f.icon}</span><span class="tk-nm">${escH(f.name)}</span></button>`; }).join("");
    box.innerHTML = tasks.filter(id => App.byId[id] && !PIN.includes(id)).map(id => { const f = App.byId[id];
      return `<button class="tk ${id === cur ? "on" : ""}" data-tk="${id}" style="--t-rgb:${f.rgb}" title="${escH(f.name)} · ${escH(f.tagline || "")}"><span class="tk-ic">${f.icon}</span><span class="tk-nm">${escH(f.name)}</span>${id === cur ? "" : `<i class="tk-x" data-tkx="${id}" title="Close">✕</i>`}</button>`; }).join("");
  }
  task.querySelector(".tk-pin").addEventListener("click", e => { const t = e.target.closest("[data-tk]"); if (t) App.switchTo(t.dataset.tk); });
  task.querySelector(".tk-apps").addEventListener("click", e => {
    const x = e.target.closest("[data-tkx]"); if (x){ e.stopPropagation(); tasks = tasks.filter(t => t !== x.dataset.tkx); saveT(); return drawTasks(); }
    const t = e.target.closest("[data-tk]"); if (t) App.switchTo(t.dataset.tk);
  });

  /* keep the title bar, running-app chip and taskbar in step with the app */
  function sync(){
    const f = App.cur; if (!f) return;
    if (!tasks.includes(f.id) && !PIN.includes(f.id)){ tasks.push(f.id); while (tasks.filter(t => !PIN.includes(t)).length > MAXT){ const i = tasks.findIndex(t => t !== f.id); tasks.splice(i, 1); } saveT(); }
    B.style.setProperty("--app-rgb", f.rgb);
    bar.querySelector(".ab-ic").textContent = f.icon;
    bar.querySelector(".ab-nm b").textContent = f.name;
    bar.querySelector(".ab-nm small").textContent = f.tagline || "";
    const nav = f.nav?.().find(n => n.length > 1 && n[0] === App.viewKey());
    bar.querySelector(".ab-view").textContent = nav ? nav[2] : "";
    bar.querySelector("[data-abpop]").style.display = App.desktop ? "" : "none";
    run.innerHTML = `<i></i>${escH(f.name)}<small>${escH(f.tagline || "")}</small>`;
    drawTasks();
  }
  const render = App.render;
  App.render = function(){ const r = render.apply(this, arguments); try { sync(); } catch(e){ console.error(e); } return r; };
  const upd = App.updateBack;
  App.updateBack = function(){ const r = upd.apply(this, arguments); bar.classList.toggle("has-back", !!$("#backBtn")?.classList.contains("on")); return r; };

  /* closing the OS: click on the darkened app */
  $("#drawerScrim")?.addEventListener("click", () => App.closeDrawer());

  const t0 = Date.now();
  const tick = () => {
    const st = document.getElementById("termStat"); if (st && st.parentElement !== tray.querySelector(".tk-link")) tray.querySelector(".tk-link").appendChild(st);
    const s = Math.floor((Date.now() - t0) / 1000), p = n => String(n).padStart(2, "0");
    tray.querySelector(".tk-sess").textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
  };
  tick(); setInterval(tick, 1000);
})();

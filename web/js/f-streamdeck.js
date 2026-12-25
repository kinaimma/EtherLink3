"use strict";
/* Stream Deck (KinaImma 12-20): Ether Link's own Stream Deck plugin, in Interlink's look. This app links it (off until
   turned on), installs it, and lets the player turn its ship controls off. The plugin talks only to Ether Link
   (streamdeck.go); its switches are the Flight page's approved list. Plugin source: streamdeck/. */
(() => {
const S = {st: null, timer: 0};
const UI = {view: "main"};
const here = () => App.cur?.id === "streamdeck";
const api = body => App.api("/api/streamdeck", body ? {json: body} : undefined);

async function poll(){
  clearTimeout(S.timer);
  try { S.st = await api(); } catch(e){ S.st = S.st || null; }
  if (here()) App.render();
  S.timer = setTimeout(poll, here() ? 2000 : 15000);
}
function init(){ if (App.desktop) setTimeout(poll, 1500); }

function state(){
  const s = S.st;
  if (!s) return {k: "off", t: "—"};
  if (s.byOther) return {k: "off", t: "In " + s.byOther};
  if (!s.on) return {k: "off", t: "Link off"};
  if (s.connected) return {k: "on", t: `Connected · ${s.decks || 1} deck${s.decks > 1 ? "s" : ""}`};
  return {k: "wait", t: "Waiting for the plugin"};
}
const sw = (attr, on, label, help) => `<label class="opt-chk hud-ck"><input type="checkbox" class="chk" ${attr} ${on ? "checked" : ""}> ${label}${help ? " " + UIx.help(help) : ""}</label>`;

function render(){
  const s = S.st || {}, st = state();
  // (12-24) the plugin is built into the exe: Install, or Update when the installed copy is an older build
  const inst = s.update ? "Update the plugin" : s.installed ? "Reinstall the plugin" : "Install the plugin";
  const head = UIx.head("Stream Deck", "Setup", `<span class="hud-state ${st.k}">${esc(st.t)}</span><button class="btn ${s.installed && !s.update ? "ghost" : "primary"}" data-sd="install" ${s.plugin === false ? "disabled" : ""}>${inst}</button>`);
  if (!App.desktop) return head + `<div class="note-box info">The Stream Deck works with the ${UIx.app} app on your PC.</div>`;
  const steps = [
    ["Download the Stream Deck app", `Free from <a href="https://www.elgato.com/downloads">Elgato</a>. Version 7.6 or later.`],
    ["Install the plugin", "Use the button above, then tick Link the Stream Deck."],
    ["Pick the Ether Link profile", "There's one for each deck, with or without dials. Or drag the keys below onto your own page."],
  ];
  setTimeout(gal, 0);
  /* (12-24) Ether Link and Interlink Portable on one PC: the one started first drives the Stream Deck */
  return head + (s.byOther ? `<div class="note-box info">${esc(s.byOther)} is linked to the Stream Deck. Close ${esc(s.byOther)} to link it from here.</div>` : "") + `<div class="grid2">
    <div class="panel"><div class="panel-title">Link</div>
      ${sw("data-sdset=\"on\"", s.on, "Link the Stream Deck", "The plugin reads what Interlink reads: your ship, quantum, CrimeStat, location. Nothing leaves this PC.")}
      ${sw("data-sdset=\"switches\"", s.switches !== false, "Allow ship controls", "Off: the switch keys only show status.")}
      <div class="kv"><b>Plugin</b><span>${s.update ? "Update ready" : s.installed ? "Installed" : "Not installed"}${s.connected ? esc(" · version " + (s.version || "?")) : ""}</span></div>
      ${s.update ? `<p class="hint">This ${UIx.app} has a newer plugin. Use Update the plugin above.</p>` : ""}
      ${s.plugin === false ? `<p class="hint">This build doesn't include the plugin.</p>` : ""}</div>
    <div class="panel"><div class="panel-title">Get started</div>
      <ol class="sd-steps">${steps.map(([a, b]) => `<li><b>${a}</b><span>${b}</span></li>`).join("")}</ol></div>
  </div>
  <div class="panel mt"><div class="panel-title">Keys, dials and infobar</div><div class="sd-gal" data-sdgal><p class="hint">Loading…</p></div></div>`;
}
/* (KinaImma 12-24) like the HUD's item list: pick a key, a dial or the infobar and see its real face, drawn by the plugin's
   own code (sd-faces.js, built from streamdeck/src/faces.ts) running the demo, with what it does under it */
const G = {type: "key", kind: "auto", t0: 0, timer: 0, lib: null};
function lib(){ return G.lib ||= new Promise((ok, bad) => { if (window.SDFaces) return ok(window.SDFaces);
  const sc = document.createElement("script"); sc.src = "/js/sd-faces.js"; sc.onload = () => ok(window.SDFaces); sc.onerror = bad; document.head.appendChild(sc); }); }
async function gal(){
  const box = document.querySelector("[data-sdgal]"); if (!box) return;
  let F; try { F = await lib(); } catch(e){ box.innerHTML = `<p class="hint">Couldn't load the key pictures.</p>`; return; }
  if (!document.contains(box)) return;
  const list = G.type === "dial" ? F.dials : G.type === "neo" ? [{kind: "auto", name: "Neo infobar", tip: "Your ship, the jump, landing or vitals, whichever fits."}] : F.keys;
  if (!list.some(x => x.kind === G.kind)) G.kind = list[0].kind;
  const it = list.find(x => x.kind === G.kind);
  // (12-24) keep the list where it was: picking a key used to rebuild it scrolled back to the top
  const was = box.querySelector(".sd-gl"); if (was && G.scType === G.type) G.sc = was.scrollTop; else if (G.scType !== G.type) G.sc = 0;
  G.scType = G.type;
  box.innerHTML = `<div class="seg">${[["key", "Keys"], ["dial", "Dials · Stream Deck + only"], ["neo", "Infobar · Stream Deck Neo only"]].map(([k, n]) => `<button class="${G.type === k ? "on" : ""}" data-sdtype="${k}">${n}</button>`).join("")}</div>
    <div class="sd-galw">
      <div class="sd-gl">${list.map(x => `<button class="hud-row ${x.kind === G.kind ? "on" : ""}" data-sdkind="${x.kind}"><b>${esc(x.name)}</b></button>`).join("")}</div>
      <div class="sd-gp"><div class="sd-face ${G.type}" data-sdface></div>
        <b>${esc(it.name)}</b><p class="hint">${esc(it.tip)}</p>
        ${it.trig && Object.keys(it.trig).length ? `<div class="sd-trig">${Object.entries(it.trig).map(([a, b]) => `<span><i>${esc(({Rotate: "Turn", Push: "Push", Touch: "Tap the screen", LongTouch: "Hold the screen"})[a] || a)}</i>${esc(b)}</span>`).join("")}</div>` : ""}
        <p class="hint">Shown with the demo. On your deck it follows the game.</p></div>
    </div>`;
  const gl = box.querySelector(".sd-gl");
  if (gl){ gl.scrollTop = G.sc || 0; gl.addEventListener("scroll", () => { G.sc = gl.scrollTop; }, {passive: true});
    const on = gl.querySelector(".on"), a = on?.getBoundingClientRect(), r = gl.getBoundingClientRect();
    if (on && (a.top < r.top || a.bottom > r.bottom)) gl.scrollTop += a.top < r.top ? a.top - r.top : a.bottom - r.bottom; }   // the picked one stays in view (the list only, not the page)
  G.t0 ||= performance.now() - 4000;
  tick();
}
/* the face moves at the deck's own 10 frames a second, only while it's on screen */
function tick(){
  clearTimeout(G.timer);
  const el = document.querySelector("[data-sdface]"); if (!el || !G.lib || document.hidden){ if (el) G.timer = setTimeout(tick, 1000); return; }
  window.SDFaces && (el.innerHTML = window.SDFaces.face(G.kind, G.type, (performance.now() - G.t0) / 1000));
  G.timer = setTimeout(tick, 100);
}

async function onClick(e){
  const ty = e.target.closest("[data-sdtype]"); if (ty){ G.type = ty.dataset.sdtype; G.kind = "auto"; return gal(); }
  const kd = e.target.closest("[data-sdkind]"); if (kd){ G.kind = kd.dataset.sdkind; return gal(); }
  const el = e.target.closest("[data-sd]"); if (!el) return;
  if (el.dataset.sd === "install"){
    try { await api({install: true}); App.toast("The Stream Deck app will ask to install it"); }
    catch(err){ let m = err?.message || String(err); try { m = JSON.parse(m).error || m; } catch(_){} App.toast(m, true); }
  }
}
async function onChange(e){
  const k = e.target.dataset.sdset; if (!k) return;
  try { S.st = await api({[k]: e.target.checked}); } catch(err){ App.toast("Couldn't change it", true); }
  App.render();
}

App.register({
  id: "streamdeck", name: "Stream Deck", tagline: UIx.app + " on your Stream Deck", icon: "▦", theme: "fleet", rgb: "95,227,255",
  desc: "Keys and dials in Interlink's look: ship, quantum, CrimeStat, and the Flight page's switches.",
  ui: UI, init, render, onClick, onChange,
  nav: () => [["Stream Deck"], ["main", "▦", "Setup"]],
  enter: () => poll(),
  badge: () => S.st?.connected ? "on" : "",
  state: () => S.st,
});
})();

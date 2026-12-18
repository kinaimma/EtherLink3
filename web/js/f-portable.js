"use strict";
/* Interlink Portable (Ether Link 3.0.0, edition "interlink"): the home screen of the Interlink-only app.
   It looks for a ship cache. With one it opens Interlink. Without one it asks how to get it:
     - build it from the game folder: only the ship models (no textures, interiors or pictures), read from Data.p4k;
       the answer is remembered, so a new game patch builds again on its own;
     - import a cache file: a .zip from Ether Link (Systems → Game folder → Export for Interlink Portable), or a full
       export, which is trimmed to the ships as it's unpacked.
   Replaces f-home.js in portable.html. */
(() => {
const UI = {view: "home"};
const P = {g: null, timer: 0, autoOpened: false, asked: false, importEnded: 0, err: ""};
// everything Portable keeps on disk (ship cache, the window's browser profile, settings): the "total" beside Clear
const disk = c => c.disk ? `<b>Total on disk</b><span class="mono">${mb(c.disk)}</span>` : "";
const mb = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + " GB" : Math.max(0.1, n / (1 << 20)).toFixed(n < 10 << 20 ? 1 : 0) + " MB";
const here = () => App.cur?.id === "home";
const ready = () => !!GameCache.st?.built?.ships;

async function refresh(){
  try { P.g = await App.api("/api/game"); } catch(e){}
  await GameCache.fetch();
  const io = P.g?.io;
  if (io && !io.running && io.kind === "import" && io.ended && io.ended !== P.importEnded){
    P.importEnded = io.ended;
    if (io.error) App.toast(io.error, true); else App.toast("Cache imported");
  }
  // the first time the cache is there in this session: straight into Interlink
  if (ready() && !P.autoOpened && !GameCache.st?.running){ P.autoOpened = true; if (here()) return openInterlink(); }
  P.autoOpened = P.autoOpened || ready();
  if (here()) App.render(true);
}
function loop(){
  clearTimeout(P.timer);
  if (!here()) return;
  refresh().finally(() => {
    const busy = GameCache.st?.running || P.g?.io?.running;
    P.timer = setTimeout(loop, busy ? 1000 : 4000);
  });
}
function openInterlink(){ App.switchTo("telemetry"); }

function progress(label, done, total, sub){
  const pc = total ? Math.min(100, done / total * 100) : 0;
  return `<div class="ilp-prog"><div class="ilp-pl">${esc(label)}<b>${Math.floor(pc)}%</b></div><div class="cl-bar"><i style="width:${pc}%"></i></div>${sub ? `<div class="hint">${sub}</div>` : ""}</div>`;
}

function view(){
  const st = GameCache.st, g = P.g || {}, inst = g.install, io = g.io || {};
  let h = `<div class="ilp-root"><div class="ilp-head"><div class="ilp-mark">⌁</div><div><div class="ilp-t">INTERLINK PORTABLE</div>
    <div class="ilp-s">Ship, crew &amp; fleet · V${esc((App.info?.version || "3.0").replace(/-dev$/, ""))}</div></div></div>`;
  if (!st && !P.g){ return h + `<p class="hint">Checking for a ship cache…</p></div>`; }

  if (P.uploading){   // the browser is still sending the zip (a 400 MB cache takes a few seconds)
    h += `<div class="panel"><div class="panel-title">Importing the cache</div><p class="hint">Reading <b>${esc(P.uploading.name)}</b> (${mb(P.uploading.size)})…</p></div>`;
  } else if (io.running){
    h += `<div class="panel"><div class="panel-title">Importing the cache</div>${progress(io.kind === "import" ? "Unpacking" : "Exporting", io.done, io.total, `${mb(io.done || 0)} of ${mb(io.total || 0)}`)}</div>`;
  } else if (st?.running){
    const s = st.sets?.[0] || {}, lines = (st.lines || []).slice(-8);
    const wt = GameCache.whyText(st);
    h += `<div class="panel"><div class="panel-title">Building the ship cache from your game files</div>${wt ? `<p class="hint">${esc(wt)}</p>` : ""}
      ${progress(s.label || "Ship models", s.done || 0, s.total || 0, `${s.done || 0} / ${s.total || "…"} ships${st.eta > 0 ? ` · about ${Math.ceil(st.eta / 60)} min left` : ""} · pauses while Star Citizen is the window in front`)}
      <pre class="ilp-log">${esc(lines.join("\n"))}</pre>
      <p class="hint">You can open Interlink meanwhile: ships not built yet show once they are.</p>
      <div class="ilp-acts"><button class="btn ghost" data-ilp="open">Open Interlink</button></div></div>`;
  } else if (ready()){
    const c = g.cache || {}, cur = (c.builds || []).find(x => x.current);
    if (st.older){ // an older patch's ships, until this patch's are built or imported (gameCache.useOlderShips)
      h += `<div class="panel"><div class="panel-title">Ships from an older patch</div>
        <div class="kv"><b>Your game</b><span class="mono">${esc(st.game || "")}</span><b>Ships from</b><span class="mono">${esc(st.fallback || "")}</span>
        <b>Ship cache</b><span class="mono">${mb(c.bytes || 0)}</span>${disk(c)}</div>
        <p class="hint">Interlink works with these meanwhile: ships rarely change between patches. A ship that's new in this patch shows once you build or import a cache for it.</p>
        <div class="ilp-acts"><button class="btn" data-ilp="open">Open Interlink</button>
        <button class="btn ghost" data-ilp="create" ${inst ? "" : "disabled"}>Build this patch's ships</button>
        <button class="btn ghost" data-ilp="import">Import a newer cache…</button><button class="btn ghost" data-ilp="upload">Choose the file here…</button>
        <button class="btn ghost bad" data-ilp="clear">Clear the ship cache…</button></div></div>`;
    } else {
    h += `<div class="panel"><div class="panel-title">Ship cache ready</div>
      <div class="kv"><b>Game build</b><span class="mono">${esc(st.game || (cur ? cur.channel + " " + String(cur.build).replace(/-[^-]*$/, "") : "—"))}${st.fallback ? ` (kept: ${esc(st.fallback)})` : ""}</span>
      <b>Ship cache</b><span class="mono">${mb(c.bytes || 0)}</span>${disk(c)}
      <b>Source</b><span>${inst ? "your game folder" : "an imported cache (no game folder on this PC)"}</span></div>
      <div class="ilp-acts"><button class="btn" data-ilp="open">Open Interlink</button>
      <button class="btn ghost" data-ilp="import">Import another cache…</button><button class="btn ghost" data-ilp="upload">Choose the file here…</button>
      <button class="btn ghost" data-ilp="folder">Open cache folder</button>
      <button class="btn ghost bad" data-ilp="clear">Clear the ship cache…</button></div>
      <p class="hint">Done with Interlink for now? Clear the ship cache to free the space. You can build or import it again any time.</p></div>`;
    }
  } else {
    const can = !!inst;
    h += `<p class="ilp-lead">Interlink draws your fleet's ships as holograms, so it needs their models. Get them one of two ways:</p>
    <div class="grid2">
      <div class="panel"><div class="panel-title">Build from your game folder</div>
        ${inst ? `<div class="kv"><b>Game</b><code>${esc(inst.root)}</code><b>Build</b><span class="mono">${esc(inst.channel)} ${esc(inst.version)}</span></div>`
          : g.install === null ? `<div class="note-box bad">No Star Citizen install found. Pick its folder: the one with <b>LIVE</b> / <b>PTU</b> in it, or LIVE itself.</div>` : `<p class="hint">Looking for the game…</p>`}
        <p class="hint">Reads the ship models from the game's Data.p4k (it's never changed) and keeps only what Interlink draws: no textures, interiors or pictures. Takes about 10 minutes and pauses while Star Citizen is the window in front. New game patches are then built on their own.</p>
        <div class="ilp-acts"><button class="btn" data-ilp="create" ${can ? "" : "disabled"}>Build the ship cache</button>
        <button class="btn ghost" data-ilp="browse">${inst ? "Use another folder…" : "Pick the game folder…"}</button></div></div>
      <div class="panel"><div class="panel-title">Import a cache file</div>
        <p class="hint">A <b>.zip</b> from someone's Ether Link: <b>Systems → Game folder → Export for Interlink Portable</b>. A full export works too: only the ships are kept. Ready in a minute, no game files needed.</p>
        <div class="ilp-acts"><button class="btn" data-ilp="import">Import cache file…</button><button class="btn ghost" data-ilp="upload">Choose the file here…</button></div></div>
    </div>`;
  }
  return h + `</div>`;
}

async function act(a){
  if (a === "open") return openInterlink();
  if (a === "clear"){
    const c = (P.g || {}).cache || {};
    return App.modal("Clear the ship cache?", `<p>This deletes the ship models Interlink draws with (${mb(c.bytes || 0)}). Your settings and fleets stay.</p>
      <p class="hint">Interlink then shows the start screen again: build the cache from your game folder, or import a cache file.</p>`, [
      {label: "Cancel"},
      {label: "Clear the ship cache", cls: "bad", onClick: () => { clearCache(); }},
    ]);
  }
  if (a === "folder") return App.api("/api/open-folder?which=gamecache").catch(() => {});
  if (a === "create"){
    const r = await fetch(GameCache.api(), {method: "POST", body: JSON.stringify({action: "create"})}).then(r => r.json()).catch(e => ({error: e.message}));
    if (r?.error) return App.toast(r.error, true);
    App.toast("Building the ship cache"); P.autoOpened = false; return loop();
  }
  if (a === "browse"){
    const r = await App.api("/api/game", {json: {action: "browse"}}).catch(e => ({error: e.message}));
    if (r?.path){ App.sec("game").path = r.path; await App._saveSettingsNow(); P.g = await App.api("/api/game", {json: {action: "detect"}}).catch(() => P.g); App.render(true); }
    else if (r?.error) App.toast(r.error, true);
    return;
  }
  if (a === "import"){
    // Windows' file picker opens from the background app: say so, in case it lands behind the window
    App.toast("Opening the file picker… If you don't see it, check the taskbar, or use “Choose the file here” instead.");
    const r = await App.api("/api/game", {json: {action: "pickzip"}}).catch(e => ({error: e.message}));
    if (!r?.path){ if (r?.error) App.toast("The Windows file picker didn't open (" + r.error + "). Use “Choose the file here” instead.", true); return; }
    const x = await App.api("/api/game", {json: {action: "import", path: r.path}}).catch(e => ({error: e.message}));
    if (x?.error) return App.toast(x.error, true);
    P.autoOpened = false; return loop();
  }
  if (a === "upload"){   // the browser's own file chooser: the zip is sent to Portable and imported from there
    const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".zip,application/zip";
    inp.onchange = () => upload(inp.files?.[0]);
    inp.click();
  }
}
async function clearCache(){
  const x = await App.api("/api/game", {json: {action: "clear"}}).catch(e => ({error: e.message}));
  if (x?.error) return App.toast(x.error, true);
  App.toast("Ship cache cleared");
  P.g = await App.api("/api/game").catch(() => P.g); P.autoOpened = true;   // don't jump into Interlink: there are no ships now
  await GameCache.fetch?.(); App.render(true); return loop();
}
async function upload(file){
  if (!file) return;
  if (!/\.zip$/i.test(file.name)) return App.toast("Pick a .zip made by Export for Interlink Portable", true);
  P.uploading = {name: file.name, size: file.size}; App.render(true);
  const t = encodeURIComponent(App.token || new URLSearchParams(location.search).get("t") || "");
  const x = await fetch(`/api/game?t=${t}&upload=1`, {method: "POST", body: file}).then(r => r.json()).catch(e => ({error: e.message}));
  P.uploading = null;
  if (x?.error){ App.render(true); return App.toast(x.error, true); }
  P.autoOpened = false; App.render(true); return loop();
}

App.register({
  id: "home", name: "Interlink Portable", tagline: "Ship cache", icon: "⌁", theme: "fleet", rgb: "95,227,255", hidden: true, wide: true,
  desc: "The home screen: the ship cache Interlink draws with.",
  ui: UI,
  nav: () => [],
  render: view,
  after(){ if (!P.timer) loop(); },
  leave(){ clearTimeout(P.timer); P.timer = 0; },
  onClick(e){ const b = e.target.closest("[data-ilp]"); if (b && !b.disabled) act(b.dataset.ilp); },
});
})();

"use strict";
/* Systems feature: Anti-AFK (Alt+X via OS keyboard input), app settings
   and about. */
(() => {
const UI = {view:"afk"};
let cfg;
function init(){
  if (App.settings.app?.boot) Boot.setPref(App.settings.app.boot);
  if (App.settings.app?.boot?.mode === "off") document.getElementById("boot")?.remove();
  NewsBar.set(App.settings.app?.news !== false);
  document.body.classList.toggle("no-termfx", App.settings.app?.termFx === false);
  cfg = App.sec("afk");
  cfg.intervalMin = cfg.intervalMin ?? 5;
  cfg.onlyFocused = cfg.onlyFocused ?? true;
  cfg.jitterSec = cfg.jitterSec ?? 0;
  cfg.autoStopHours = cfg.autoStopHours ?? 0;
}
const st = () => App.afk || {running:false, supported:false};

async function afk(action, extra = {}){
  try {
    App.afk = await App.api("/api/afk", {json:{action, intervalSec: cfg.intervalMin * 60, jitterSec: +cfg.jitterSec, onlyFocused: !!cfg.onlyFocused, autoStopMin: (+cfg.autoStopHours || 0) * 60, ...extra}});
  } catch(e){ App.toast(e.message, true); }
  App.pollAfk(); if (App.cur?.id === "systems") App.render();
}
let lastRunning = null;
function afkTick(){
  if (App.cur?.id !== "systems" || UI.view !== "afk") return;
  const s = st();
  if (lastRunning !== s.running){ lastRunning = s.running; return App.render(); }
  const total = (s.intervalSec || cfg.intervalMin * 60) * 1000;
  const left = s.nextInMs ?? 0;
  const ring = document.getElementById("afkArc");
  if (ring){ const C = 2 * Math.PI * 92; ring.style.strokeDashoffset = s.running ? String(C * (1 - Math.max(0, Math.min(1, 1 - left / total)))) : String(C); }
  const set = (id, v) => { const el = document.getElementById(id); if (el && el.textContent !== v) el.textContent = v; };
  set("afkTime", s.running ? mmss(left) : "--:--");
  set("afkLast", s.lastResult || "—");
  set("afkFg", s.foreground || "unknown window");
  set("afkCount", String(s.sent || 0));
  set("afkSkip", String(s.skipped || 0));
  set("afkUp", s.running ? mmss(s.runningForMs || 0) : "—");
  const fg = document.getElementById("afkFgTag"); if (fg){ fg.className = "tag " + (s.scFocused ? "good" : "fav"); fg.textContent = s.scFocused ? "Star Citizen focused" : "Not Star Citizen"; }
}
function viewAfk(){
  const s = st(), C = 2 * Math.PI * 92;
  lastRunning = s.running;
  let h = UIx.head("Utilities", "Anti-AFK");
  if (App.desktop && s.supported === false) h += `<div class="note-box bad" style="margin:0 0 14px">Keyboard input is only available in the Windows build.</div>`;
  h += `<div class="panel"><div class="afk-hero">
    <div class="ring"><svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="92" fill="none" stroke="rgba(var(--acc-rgb),.12)" stroke-width="8"/>
      <circle id="afkArc" cx="100" cy="100" r="92" fill="none" stroke="${s.running ? "var(--green)" : "var(--line2)"}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C}" style="transition:stroke-dashoffset .9s linear;filter:drop-shadow(0 0 6px ${s.running ? "rgba(62,240,160,.6)" : "transparent"})"/></svg>
      <div class="rc"><div><div class="rl">${s.running ? "Next Alt+X in" : "Idle"}</div><div class="rt" id="afkTime">${s.running ? mmss(s.nextInMs) : "--:--"}</div><div class="rl">every ${fmt(cfg.intervalMin)} min</div></div></div></div>
    <div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span class="tag ${s.running ? "good" : ""}" style="font-size:13px;padding:5px 12px">${s.running ? "● ARMED" : "○ OFF"}</span><span id="afkFgTag" class="tag ${s.scFocused ? "good" : "fav"}">${s.scFocused ? "Star Citizen focused" : "Not Star Citizen"}</span></div>
      <div class="kv mt"><b>Last action</b><span id="afkLast">${esc(s.lastResult || "—")}</span><b>Active window</b><span id="afkFg">${esc(s.foreground || "unknown window")}</span>
        <b>Presses sent</b><span id="afkCount" class="mono">${s.sent || 0}</span><b>Skipped</b><span id="afkSkip" class="mono">${s.skipped || 0}</span><b>Running for</b><span id="afkUp" class="mono">${s.running ? mmss(s.runningForMs) : "—"}</span></div>
      <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">
        ${s.running ? `<button class="btn warn" data-act="stop">■ Stop</button>` : `<button class="btn good" data-act="start" ${App.desktop ? "" : "disabled"}>▶ Start Anti-AFK</button>`}
        <button class="btn ghost" data-act="test" ${App.desktop ? "" : "disabled"}>Test press in 5 s</button>
      </div>
      <p class="hint">Start it here, then <b>Alt+Tab into Star Citizen</b>. Every ${fmt(cfg.intervalMin)} minute${+cfg.intervalMin === 1 ? "" : "s"} the app presses <kbd>Alt</kbd>+<kbd>X</kbd>${cfg.onlyFocused ? ", but only while Star Citizen is the active window" : ""}.</p>
    </div></div></div>
  <div class="grid2 mt"><div class="panel"><div class="panel-title">Settings</div>
    <div class="form-grid">
      <div class="field"><label>Interval (minutes)</label><input class="inp" type="number" min="0.5" max="60" step="0.5" value="${cfg.intervalMin}" data-set="intervalMin" data-fkey="afk-int"></div>
      <div class="field"><label>Random jitter (± seconds)</label><input class="inp" type="number" min="0" max="120" step="5" value="${cfg.jitterSec}" data-set="jitterSec" data-fkey="afk-jit"></div>
      <div class="field"><label>Auto-stop after (hours, 0 = never)</label><input class="inp" type="number" min="0" max="24" step="0.5" value="${cfg.autoStopHours}" data-set="autoStopHours" data-fkey="afk-stop"></div>
    </div>
    <label class="opt mt"><span class="chk"><input type="checkbox" data-set="onlyFocused" ${cfg.onlyFocused ? "checked" : ""}><span></span></span>Only press when Star Citizen is the active window (recommended)</label>
    <p class="hint">Changes apply the next time you press Start.</p></div>
  <div class="panel"><div class="panel-title">How it works</div>
    <p class="hint" style="margin-top:0">The app sends an ordinary <b>Windows keyboard input</b> (SendInput with hardware scan codes), the same way a macro keyboard or Stream Deck does. It doesn't hook, inject into, read or modify the game. It just "presses keys".</p>
    <p class="hint">• If Star Citizen runs <b>as administrator</b>, Windows blocks input from normal programs. Run both the same way.<br>• With "only when focused" on, presses are skipped (and counted) whenever another window is in front.<br>• Leave Ether Link open (minimized is fine). Closing it stops Anti-AFK.<br>• Whether AFK-avoidance is acceptable is up to CIG's rules. Use at your own discretion.</p></div></div>`;
  return h;
}
/* Game folder (Ether Link 3): the one game install that game data, Game.log and game settings are read from,
   and the game-data cache built from it. */
const GF = {st:null, busy:false, asked:0};
const gameSec = () => { const g = App.sec("game"); g.path ??= ""; g.channel ??= ""; g.data ??= ""; return g; };
const mb = n => n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + " GB" : (n / (1 << 20)).toFixed(n < 10 << 20 ? 1 : 0) + " MB";
async function gameStatus(action, quiet){
  GF.busy = !!action; if (action && App.cur?.id === "systems") App.render();
  try { GF.st = await App.api("/api/game", action ? {json:{action}} : {}); if (GF.st?.error) App.toast(GF.st.error, true); }
  catch(e){ if (!quiet) App.toast(e.message, true); }
  GF.busy = false; GF.asked = Date.now();
  if (App.cur?.id === "systems" && UI.view === "folder") App.render();
}
function viewFolder(){
  if (!GF.st && Date.now() - GF.asked > 2000){ GF.asked = Date.now(); gameStatus("", true); }
  const s = GF.st || {}, g = s.install, c = s.cache || {}, L = s.live || {}, set = gameSec();
  const src = {manual:"the folder you set", running:"the running game", gamelog:"your latest Game.log", launcher:"the RSI Launcher's records", scan:"a search of your drives"}[g?.source] || "";
  let h = UIx.head("Game", "Game folder");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Your game</div>`;
  h += g ? `<div class="kv"><b>Folder</b><code>${esc(g.root)}</code><b>Channel</b><span class="mono">${esc(g.channel)}</span><b>Game build</b><span class="mono">${esc(g.version)} · ${esc(g.branch || "")} · ${esc(g.date || "")}</span><b>Found from</b><span>${esc(src)}</span></div>`
    : s.install === null ? `<div class="note-box bad">No Star Citizen install found. Set its folder below: the one with <b>LIVE</b> / <b>PTU</b> in it, or LIVE itself.</div>` : `<p class="hint">Looking for the game…</p>`;
  if (s.note) h += `<p class="hint">${esc(s.note)}</p>`;
  h += `<div class="field mt"><label>Game folder (leave empty to find it automatically)</label><div style="display:flex;gap:8px"><input class="inp" style="flex:1" value="${esc(set.path)}" data-gpath data-fkey="gpath" placeholder="G:\\StarCitizen  or  C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE">
      <button class="btn ghost" data-act="gBrowse" ${App.desktop ? "" : "disabled"}>Browse…</button></div></div>
    <div class="field"><label>Channel</label><select class="inp" data-gchan><option value="">Automatic (the game you're running, else the last one played)</option>
      ${["LIVE","PTU","EPTU","TECH-PREVIEW","HOTFIX"].map(ch => { const f = (s.installs || []).find(x => x.channel === ch);
        return `<option value="${ch}" ${set.channel === ch ? "selected" : ""} ${f || set.channel === ch ? "" : "disabled"}>${ch}${f ? " · " + esc(f.version) : " · not installed"}</option>`; }).join("")}</select></div>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn" data-act="gDetect" ${GF.busy ? "disabled" : ""}>${GF.busy ? "Looking…" : "Detect again"}</button></div>
    <p class="hint">One folder drives everything: 3D models and game data, Game.log (location, contracts) and the game's settings and keybindings. Ether Link only ever reads it.</p></div>`;
  h += `<div class="panel"><div class="panel-title">Game data</div>
    <p class="hint" style="margin-top:0">Everything game-related is built from your game files: ships, paints, Ship Intel, weapons, outfits, cargo grids, the Star Map, loot, factions, Wikelo and mining. Ether Link ships none of its own.</p>
    <div class="kv mt"><b>Game cache</b><span class="mono">${mb(c.bytes || 0)} of ${mb(c.cap || 8 << 30)}</span><b>This build</b><span class="mono">${mb(c.current || 0)}</span>
      <b>Data.p4k</b><span>${L.error ? `<span class="tag bad">${esc(L.error)}</span>` : L.open ? `open · read in ${(+L.openSec || 0).toFixed(1)} s` : "closed (opened only while building)"}</span></div>
    ${(c.builds || []).length ? `<div class="kv mt">${c.builds.map(b => `<b>${esc(b.channel)}</b><span class="mono">${esc(b.build)} · ${mb(b.bytes)}${b.current ? " · in use" : ""}</span>`).join("")}</div>` : ""}
    ${(L.built || []).length ? `<div class="panel-title mt" style="font-size:12px">Built this session</div><div class="kv">${L.built.slice(-6).reverse().map(b => `<b>${esc(builtName(b.ship))}</b><span class="mono">${(+b.sec).toFixed(1)} s · ${b.meshes} meshes · ${b.textures} textures</span>`).join("")}</div>` : ""}
    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn ghost" data-act="gRebuild" ${App.desktop && !GF.busy && !cacheBusy() ? "" : "disabled"} title="Delete this game build's cache and build it all again now">Rebuild game cache</button><button class="btn ghost" data-act="gClear" ${App.desktop && !GF.busy && !cacheBusy() ? "" : "disabled"}>Clear game cache</button><button class="btn ghost" data-act="gRefresh">Refresh</button><button class="btn ghost" data-act="gOpenCache" ${App.desktop ? "" : "disabled"} title="AppData\\Local\\SCEtherLink\\gamecache: one folder per channel (LIVE, PTU…), one inside it per game build">Open cache folder</button></div>
    ${cacheBusy() ? `<p class="hint" style="color:var(--warn,#ffcc66)">The game cache is being built: clearing and rebuilding are available again once it's done. <a href="#" data-cachewatch>Watch the build</a></p>` : ""}
    <div class="panel-title mt" style="font-size:12px">Move or share the cache</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">${(() => { const io = s.io || {}, off = !App.desktop || GF.busy || cacheBusy() || io.running ? "disabled" : "";
      return `<button class="btn ghost" data-act="gExport" ${off} title="Everything in this build's cache, as one .zip in the exports folder: import it on another PC to skip the cache build">Export cache</button>
      <button class="btn ghost" data-act="gExportIL" ${off} title="Only what Interlink Portable needs: the ships (models, no textures or interiors) and their pictures. Much smaller, for sharing with your org">Export for Interlink Portable</button>
      <button class="btn ghost" data-act="gImport" ${off} title="Use a cache exported on another PC (a .zip from Export cache)">Import cache…</button>`; })()}</div>
    ${(() => { const io = s.io || {}; if (!io.kind) return "";
      const pc = io.total ? Math.min(100, io.done / io.total * 100) : 0, what = io.kind === "export" ? "Exporting" : "Importing";
      if (io.running) return `<div class="cache-io mt"><div class="hint" style="margin:0">${what}… ${mb(io.done || 0)} of ${mb(io.total || 0)}</div><div class="lk-row"><i><em style="width:${pc.toFixed(1)}%"></em></i></div></div>`;
      if (io.error) return `<div class="note-box bad mt">${what === "Exporting" ? "Export" : "Import"} failed: ${esc(io.error)}</div>`;
      return io.kind === "export" ? `<div class="note-box ok mt">Exported to <code>${esc(io.file)}</code> <button class="linkish" data-act="gOpenExports">Open folder</button></div>`
        : `<div class="note-box ok mt">Imported. The cache from that file is in use${s.install ? "" : " (read-only: no game on this PC)"}.</div>`; })()}
    <p class="hint">On the first launch for a game build (or a new build of Ether Link) every ship is built from your Data.p4k into this cache; after that nothing waits on the game files. Up to 8 GB; the ones you haven't opened in longest go first. After a game patch they're rebuilt for the new version and the old copy is removed. Other channels (PTU and so on) keep their last cache: "Open cache folder" shows them, and you can delete any you no longer need. The web cache (Blueprints, Item Finder) is separate.</p></div></div>`;
  return h;
}

/* the start-up animation preference lives in settings and is mirrored to the window's storage so it applies before settings load */
function bootPref(){ const a = App.sec("app"); a.boot = Object.assign({mode:"random", sound:true}, a.boot || {}); return a.boot; }
function viewSettings(){
  const i = App.info || {};
  return UIx.head("Utilities", "Settings & Files") + `<div class="grid2"><div class="panel"><div class="panel-title">Files</div>
    <div class="kv"><b>App folder</b><code>${esc(i.dir || "browser")}</code><b>Wikelo save</b><code>${esc(i.savePath || "browser storage")}</code><b>Settings</b><code>${esc(i.settingsPath || "browser storage")}</code><b>Web cache</b><code>${esc(i.cacheDir || "—")}</code></div>
    <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn" data-act="openApp" ${App.desktop ? "" : "disabled"}>Open app folder</button><button class="btn ghost" data-act="clearCache" ${App.desktop ? "" : "disabled"}>Clear web cache</button></div>
    <p class="hint">Everything you track is saved next to the program, so copy the whole folder to back it up or move PCs. The web cache only holds Blueprint and Item Finder lookups (refreshed every 12 hours).</p></div>
  <div class="panel"><div class="panel-title">Start-up</div>
    <div class="field"><label>Open on launch</label><select class="inp" data-startup><option value="">Last used feature</option>${App.features.filter(f => !f.hidden).map(f => `<option value="${f.id}" ${App.settings.app?.startup === f.id ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select></div>
    <div class="field mt"><label>Start-up animation</label><div style="display:flex;gap:8px"><select class="inp" data-bootmode style="flex:1"><option value="random">A random manufacturer each launch</option>${Boot.MAKERS.map(m => `<option value="${m.id}" ${bootPref().mode === m.id ? "selected" : ""}>${esc(m.name)} only</option>`).join("")}<option value="off" ${bootPref().mode === "off" ? "selected" : ""}>Off</option></select><button class="btn ghost" data-act="bootPreview">Preview</button></div></div>
    <label class="opt-chk"><input type="checkbox" data-bootsound ${bootPref().sound ? "checked" : ""}> Power-up sound</label>
    <div class="field mt"><label>3D graphics (Outfits 3D view)</label><select class="inp" data-gpu>
      <option value="" ${!App.settings.app?.gpu ? "selected" : ""}>Graphics card, fastest (default)</option>
      <option value="low" ${App.settings.app?.gpu === "low" ? "selected" : ""}>Power saving (integrated graphics on laptops)</option>
      <option value="off" ${App.settings.app?.gpu === "off" ? "selected" : ""}>Off: software rendering, slow (after a restart)</option></select></div>
    <label class="opt-chk" style="margin-top:6px"><input type="checkbox" data-termfx ${App.sec("app").termFx !== false ? "checked" : ""}> Terminal effects (access animation, hologram glow on 3D views)</label>
    <label class="opt-chk" style="margin-top:6px"><input type="checkbox" data-news ${App.sec("app").news !== false ? "checked" : ""}> HCN news ticker under the top bar</label>
    <label class="opt-chk" style="margin-top:6px"><input type="checkbox" data-clock24 ${App.sec("app").clock24 ? "checked" : ""}> 24-hour clock (off: 11:30 PM)</label>
    <p class="hint">Telemetry auto-connect is under Interlink → Setup. Radio volume and favorites are remembered automatically.</p>
    <div class="kv mt"><b>Version</b><span class="mono">SC · Ether Link ${esc(i.version || "dev")}</span><b>Game data</b><span class="mono">${esc(GF.st?.install ? GF.st.install.channel + " " + GF.st.install.version + " (your game files)" : "No game folder found")}</span></div></div></div>`;
}


/* Phone link (Ether Link 3.0.0, preview): the PC side of the future Android companion (companion.go). Off by default. */
const PH = {st: null, timer: 0, port: ""};
async function phoneState(json){
  try { PH.st = await App.api("/api/companion", json ? {json} : {}); } catch(e){ if (json) App.toast(e.message, true); }
  if (App.cur?.id === "systems" && UI.view === "phone" && !document.activeElement?.matches?.("input")) App.render(true);
}
function phoneLoop(){ clearTimeout(PH.timer); if (App.cur?.id !== "systems" || UI.view !== "phone") return; phoneState().finally(() => { PH.timer = setTimeout(phoneLoop, PH.st?.code ? 1000 : 3000); }); }
function viewPhone(){
  if (!PH.st && !PH.timer) setTimeout(phoneLoop, 0);
  const s = PH.st || {}, fp = String(s.fingerprint || "").toUpperCase().match(/.{1,4}/g)?.slice(0, 8).join(" ") || "—";
  let h = UIx.head("App", "Phone link") + `<p class="hint" style="max-width:820px">The PC side of the Ether Link phone app (Android, after 1.0): your status, your fleet and the Star Map on your phone, streamed from this PC over your local network. <b>Preview:</b> the phone app is a test build for now.</p>`;
  if (!PH.st) return h + `<p class="hint">Loading…</p>`;
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Link</div>`;
  if (!s.enabled){
    h += `<p class="hint">Off. Turning it on opens TCP port <b>${esc(s.port)}</b> to your local network only (phones on your Wi-Fi, or on your Tailscale network). Windows may ask to allow Ether Link through its firewall: allow it for private networks.</p>
      <div class="field"><label>Port</label><input class="inp" style="max-width:120px" data-phport value="${esc(PH.port || s.port)}" inputmode="numeric"></div>
      <div class="ilp-acts" style="display:flex;gap:8px;margin-top:10px"><button class="btn" data-act="phOn">Turn on the phone link</button></div>`;
  } else {
    h += `<div class="kv"><b>State</b><span>${s.running ? `<span class="tag ok">ON</span> ${s.live ? `${s.live} phone${s.live > 1 ? "s" : ""} connected` : "waiting for a phone"}` : `<span class="tag bad">NOT RUNNING</span> ${esc(s.error || "")}`}</span>
      <b>Address</b><span class="mono">${(s.addrs || []).map(a => esc(a + ":" + s.port)).join("<br>") || "—"}</span>
      <b>Certificate</b><span class="mono" title="The phone checks this when it pairs">${esc(fp)}</span></div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn ghost" data-act="phOff">Turn off</button></div>`;
  }
  h += `</div><div class="panel"><div class="panel-title">Phones</div>`;
  if (s.enabled && s.running){
    h += s.code ? `<div class="note-box" style="text-align:center">${s.qr ? `<div style="width:168px;margin:0 auto 8px;background:#fff;padding:4px">${s.qr}</div><div class="hint">Scan with the phone app, or enter the code</div>` : `<div class="hint">Enter this code in the phone app</div>`}<div class="mono" style="font-size:34px;letter-spacing:.3em;margin:6px 0">${esc(s.code)}</div><div class="hint">${Math.ceil((s.codeLeft || 0) / 1000)} s left · one phone per code</div><button class="btn ghost xs" data-act="phUnpair">Cancel</button></div>`
      : `<button class="btn" data-act="phPair">Pair a phone</button>`;
  }
  const devs = s.devices || [];
  h += devs.length ? `<div class="mt">${devs.map(d => `<div style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--line)"><i class="ts-dot ${d.live ? "ok" : ""}"></i><b style="flex:1">${esc(d.name)}</b><span class="hint">${d.live ? "connected" : d.seen ? "seen " + timeAgo(d.seen) : "never connected"}</span><button class="btn ${d.actions ? "" : "ghost"} xs" data-act="phAllow" data-id="${esc(d.id)}" data-on="${d.actions ? "" : "1"}" title="Let this phone run the game's own actions (flight systems, power, gear, doors…) through telemetry. Star Citizen 5.0 or newer.">Game actions: ${d.actions ? "ON" : "OFF"}</button><button class="btn ghost xs" data-act="phRemove" data-id="${esc(d.id)}">Remove</button></div>`).join("")}</div>`
    : `<p class="hint mt">No phones linked.</p>`;
  h += `<p class="hint mt">A linked phone gets your Interlink status, the fleet, whether the game is running, your place and recent events from Game.log, the Star Map, ship holograms, the game data lists, and your own keybindings and USER.cfg. Never ship interiors or your aUEC.</p>
    <p class="hint">With <b>Game actions</b> on, that phone can also run the actions the game itself offers through its telemetry (Star Citizen 5.0 or newer, telemetry on): gear, power, flight modes, doors, lights and so on. No key presses, nothing written to the game. Self-destruct and eject need a slide-and-hold on the phone. Off for every phone until you turn it on.</p>`;
  const acts = (s.acts || []).slice(-8).reverse();
  if (acts.length) h += `<div class="panel-title mt">Recent phone actions</div>${acts.map(a => `<div style="display:flex;gap:10px;padding:3px 0"><span class="hint" style="width:70px">${esc(timeAgo(a.at))}</span><span style="flex:1">${esc(a.device)}: <span class="mono">${esc(a.name)}</span>${a.hold ? ` (hold ${(a.hold / 1000).toFixed(1)} s)` : ""}</span><span class="tag ${a.status === "OK" ? "ok" : "bad"}">${esc(a.status)}</span></div>`).join("")}`;
  h += `</div></div>`;
  return h;
}

function onClick(e){
  const a = e.target.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "phOn") return phoneState({action: "enable", port: +(PH.port || PH.st?.port || 0)});
  if (act === "phOff") return phoneState({action: "disable"});
  if (act === "phPair") return phoneState({action: "pair"}).then(phoneLoop);
  if (act === "phUnpair") return phoneState({action: "unpair"});
  if (act === "phRemove") return phoneState({action: "remove", id: a.dataset.id});
  if (act === "phAllow"){
    if (a.dataset.on && !a.dataset.sure){ a.dataset.sure = "1"; a.textContent = "Click again to allow"; setTimeout(() => { if (a.isConnected){ delete a.dataset.sure; a.textContent = "Game actions: OFF"; } }, 4000); return; }
    return phoneState({action: "allow", id: a.dataset.id, on: !!a.dataset.on});
  }
  if (act === "start") afk("start");
  if (act === "stop") afk("stop");
  if (act === "test"){ afk("test", {delaySec:5}); App.toast("Switch to Star Citizen. Alt+X will be pressed in 5 seconds."); }
  if (act === "openApp") App.api("/api/open-folder?which=app").catch(() => {});
  if (act === "bootPreview"){ const mode = bootPref().mode; Boot.play({maker: mode !== "random" && mode !== "off" ? mode : "", sound: bootPref().sound}); }
  if (act === "gDetect") gameStatus("detect");
  if (act === "gRefresh") gameStatus("", false);
  if (act === "gOpenCache") App.api("/api/open-folder?which=gamecache").catch(err => App.toast(err.message, true));
  if ((act === "gRebuild" || act === "gClear") && cacheBusy()) return App.toast("The game cache is being built: try again once it's done", true);
  if (act === "gRebuild"){ const btn = document.querySelector('[data-act="gRebuild"]');
    if (!btn?.dataset.sure){ if (btn){ btn.dataset.sure = "1"; btn.textContent = "Click again to rebuild"; setTimeout(() => { if (btn.isConnected){ delete btn.dataset.sure; btn.textContent = "Rebuild game cache"; } }, 4000); } return; }
    fetch(GameCache.api(), {method: "POST", body: JSON.stringify({action: "rebuild"})}).then(r => r.json()).then(d => {
      if (d.error) return App.toast(d.error);
      GameCache.start().then(() => setTimeout(() => Boot.cacheView(null), 800)); }); return; }
  if (act === "gClear"){ if (confirmClear()) gameStatus("clear").then(() => App.toast("Game cache cleared")); }
  if (act === "gExport" || act === "gExportIL") App.api("/api/game", {json:{action: "export", scope: act === "gExportIL" ? "interlink" : "full"}}).then(r => { if (r.error) App.toast(r.error, true); else watchIO(); }).catch(err => App.toast(err.message, true));
  if (act === "gImport") App.api("/api/game", {json:{action: "pickzip"}}).then(r => {
    if (!r.path){ if (r.error) App.toast(r.error, true); return; }
    return App.api("/api/game", {json:{action: "import", path: r.path}}).then(x => { if (x.error) App.toast(x.error, true); else watchIO(); });
  }).catch(err => App.toast(err.message, true));
  if (act === "gOpenExports") App.api("/api/open-folder?which=exports").catch(err => App.toast(err.message, true));
  if (act === "gBrowse") App.api("/api/game", {json:{action:"browse"}}).then(r => { if (r.path){ gameSec().path = r.path; saveThenDetect(); } else if (r.error) App.toast(r.error, true); }).catch(err => App.toast(err.message, true));
  if (act === "clearCache") App.api("/api/cache/clear").then(r => App.toast(`Cleared ${r.removed} cached lookups`)).catch(err => App.toast(err.message, true));
}
// "paints.RSI_Zeus_CL" → "Zeus CL · paints" (the cache build's other kinds carry a prefix)
function builtName(k){
  const m = /^(paints|hull)\.(.+)$/.exec(k || ""), id = m ? m[2] : k, nm = Names.ship ? Names.ship(id) : id;
  return m ? `${nm} · ${m[1] === "hull" ? "intel" : "paints"}` : nm;
}
// an export or import runs in the background: follow it while the page is open (every second, then stop)
let ioTimer = 0;
function watchIO(){
  clearTimeout(ioTimer);
  gameStatus("", true).then(() => { if (GF.st?.io?.running) ioTimer = setTimeout(watchIO, 1000); else if (GF.st?.io?.kind === "import") GameCache.start?.(); });
}
// the cache build is running: the cache can't be cleared or rebuilt under it
function cacheBusy(){ return !!(window.GameCache && GameCache.st?.running); }
let cacheOff = null, cacheWas = null;
function watchCache(){
  cacheOff?.(); cacheWas = cacheBusy();
  cacheOff = GameCache.on(() => { const b = cacheBusy();
    if (b !== cacheWas){ cacheWas = b; if (App.cur?.id === "systems" && UI.view === "folder") App.render(); } });
}
// the app reads the game section from the settings file, so it must be written before Detect runs
async function saveThenDetect(){ await App._saveSettingsNow(); gameStatus("detect"); }
function confirmClear(){ const b = document.querySelector('[data-act="gClear"]'); if (b && b.dataset.sure) return true; if (b){ b.dataset.sure = "1"; b.textContent = "Click again to clear"; setTimeout(() => { if (b.isConnected){ delete b.dataset.sure; b.textContent = "Clear game cache"; } }, 4000); } return false; }
function onChange(e){
  const t = e.target;
  if (t.dataset.phport !== undefined){ PH.port = t.value.replace(/\D/g, ""); return; }
  if (t.dataset.gpath !== undefined){ gameSec().path = t.value.trim(); saveThenDetect(); return; }
  if (t.dataset.gchan !== undefined){ gameSec().channel = t.value; saveThenDetect(); return; }
  if (t.dataset.gdata !== undefined){ gameSec().data = t.checked ? "" : "shipped"; App._saveSettingsNow(); App.toast("Saved. Applies to 3D views opened from now on."); return; }
  if (t.dataset.bootmode !== undefined){ bootPref().mode = t.value; Boot.setPref(bootPref()); App.saveSettings(); return; }
  if (t.dataset.clock24 !== undefined){ App.sec("app").clock24 = t.checked; App.saveSettings(); Term.init(); return; }
  if (t.dataset.termfx !== undefined){ App.sec("app").termFx = t.checked; document.body.classList.toggle("no-termfx", !t.checked); App.saveSettings(); return; }
  if (t.dataset.news !== undefined){ App.sec("app").news = t.checked; NewsBar.set(t.checked); App.saveSettings(); return; }
  if (t.dataset.bootsound !== undefined){ bootPref().sound = t.checked; Boot.setPref(bootPref()); App.saveSettings(); return; }
  if (t.dataset.set){ cfg[t.dataset.set] = t.type === "checkbox" ? t.checked : Math.max(0, +t.value || 0); if (t.dataset.set === "intervalMin") cfg.intervalMin = Math.min(60, Math.max(0.5, cfg.intervalMin || 5)); App.saveSettings(); App.render(); }
  if (t.dataset.startup !== undefined){ App.sec("app").startup = t.value; App.saveSettings(); }
  if (t.dataset.gpu !== undefined){ const was = App.sec("app").gpu || ""; App.sec("app").gpu = t.value || undefined; App.saveSettings();
    App.toast((was === "off") !== (t.value === "off") ? "Saved. Restart the app to apply it." : "Saved. Applies the next time a 3D view opens."); }
}

App.register({
  id: "systems", name: "Systems", tagline: "Anti-AFK & settings", icon: "⚙", theme: "systems", rgb: "188,214,236",
  desc: "Anti-AFK (Alt+X every few minutes), the game's keybindings and settings, start-up animation, news ticker, app settings and files.",
  ui: UI, init, afkTick,
  afkToggle: () => afk(st().running ? "stop" : "start"),
  nav: () => [["Utilities"], ["afk","⏱","Anti-AFK", st().running ? "ON" : ""], ["Game"], ["keys","⌨","Keybindings", GameCfg.pending() || ""], ["game","◧","Game settings"], ["folder","◈","Game folder"], ["App"], ["settings","⚙","Settings & Files"], ["phone","▯","Phone link", "PREVIEW"]],
  render: () => ({afk:viewAfk, keys:GameCfg.viewKeys, game:GameCfg.viewGame, settings:viewSettings, folder:viewFolder, phone:viewPhone}[UI.view] || viewAfk)(),
  after: () => { afkTick(); if (window.GameCache) watchCache(); },
  onClick: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onClick(e); onClick(e); },
  onChange: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onChange(e); onChange(e); },
  onInput: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onInput(e); },
  badge: () => st().running ? "AFK on" : "",
  sideFoot: () => "SC · ETHER LINK",
});
})();

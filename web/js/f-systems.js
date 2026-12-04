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
    <p class="hint">Telemetry auto-connect is under Interlink → Setup. Radio volume and favorites are remembered automatically.</p>
    <div class="kv mt"><b>Version</b><span class="mono">SC · Ether Link ${esc(i.version || "dev")}</span><b>Game data</b><span class="mono">Alpha 4.10.3</span></div></div></div>`;
}

function onClick(e){
  const a = e.target.closest("[data-act]"); if (!a) return;
  const act = a.dataset.act;
  if (act === "start") afk("start");
  if (act === "stop") afk("stop");
  if (act === "test"){ afk("test", {delaySec:5}); App.toast("Switch to Star Citizen. Alt+X will be pressed in 5 seconds."); }
  if (act === "openApp") App.api("/api/open-folder?which=app").catch(() => {});
  if (act === "bootPreview"){ const mode = bootPref().mode; Boot.play({maker: mode !== "random" && mode !== "off" ? mode : "", sound: bootPref().sound}); }
  if (act === "clearCache") App.api("/api/cache/clear").then(r => App.toast(`Cleared ${r.removed} cached lookups`)).catch(err => App.toast(err.message, true));
}
function onChange(e){
  const t = e.target;
  if (t.dataset.bootmode !== undefined){ bootPref().mode = t.value; Boot.setPref(bootPref()); App.saveSettings(); return; }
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
  nav: () => [["Utilities"], ["afk","⏱","Anti-AFK", st().running ? "ON" : ""], ["Game"], ["keys","⌨","Keybindings", GameCfg.pending() || ""], ["game","◧","Game settings"], ["App"], ["settings","⚙","Settings & Files"]],
  render: () => ({afk:viewAfk, keys:GameCfg.viewKeys, game:GameCfg.viewGame, settings:viewSettings}[UI.view] || viewAfk)(),
  after: () => afkTick(),
  onClick: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onClick(e); onClick(e); },
  onChange: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onChange(e); onChange(e); },
  onInput: e => { if (UI.view === "keys" || UI.view === "game") GameCfg.onInput(e); },
  badge: () => st().running ? "AFK on" : "",
  sideFoot: () => "SC · ETHER LINK",
});
})();

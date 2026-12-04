"use strict";
/* HCN Radio feature + persistent bottom player. HCN (a free fan-made Star
   Citizen network by HLN Corp) doesn't publish direct stream links, so
   streams come from auto-detection, a pasted URL, or HCN's own pop-out player. */
(() => {
const HCN = "https://www.hcnradio.com";
const STATIONS = [
  {id:"radio1", stream:1, name:"Radio One", freq:"305.5", color:"#ff8a3d", logo:HCN + "/hcn-radio1-logo.jpg", tag:"Where the frontier wakes up.", keys:["radio1","radio-1","radioone","radio-one","radio_one","hcn1","/one"]},
  {id:"radio2", stream:2, name:"Radio Two", freq:"315.0", color:"#2bb8ff", logo:HCN + "/hcn-radio2-logo.jpg", tag:"The other side of the dial.", keys:["radio2","radio-2","radiotwo","radio-two","radio_two","hcn2","/two"]},
  {id:"investigative", stream:3, name:"Investigative", freq:"319.7", color:"#a07bff", logo:HCN + "/hcn-investigative-logo.jpg", tag:"Uncovering the hidden truths.", keys:["investig"]},
  {id:"beats", stream:4, name:"Beats", freq:"320.0", color:"#ff5fa2", logo:HCN + "/images/hcn-beats-logo.jpg", tag:"Beats from across the verse.", keys:["beat"]},
  {id:"classical", stream:5, name:"Classical", freq:"317.9", color:"#5fd38a", logo:HCN + "/hcn-classical-logo.jpg", tag:"Orchestral and art music.", keys:["classic"]},
  {id:"roadhouse", stream:6, name:"Roadhouse", freq:"370.0", color:"#d0643c", logo:HCN + "/hcn-roadhouse-logo.png", tag:"Steel-string music for the long burns.", keys:["roadhouse","road"], comingSoon:true},
];
const BY = Object.fromEntries(STATIONS.map(s => [s.id, s]));
/* Default stream for each station (HCN's public stream server). Used unless a
   custom or auto-detected link is set. */
const DEFAULT_STREAM = n => `https://hcnradio.ddns.me/stream/${n}/`;
const defaultUrl = id => DEFAULT_STREAM(BY[id].stream);
const streamUrl = id => cfg.urls[id] || defaultUrl(id);
const sourceOf = id => cfg.urls[id] ? (cfg.urlSource[id] === "auto" ? "Auto-detected" : "Custom") : "Default";
const UI = {view:"stations"};
const R = {cur:null, state:"idle", np:{}, discovering:false, discovered:null, triedDiscover:false, metaTimer:null, recv:null, gl:null, tele:null, immTimer:null, fx:false};

/* ---------------- signal quality ---------------- */
const LEVELS = {high:{q:0.86, label:"High"}, medhigh:{q:0.71, label:"Medium-high"}, med:{q:0.56, label:"Medium"}, medlow:{q:0.43, label:"Medium-low"}, lowmed:{q:0.31, label:"Low-medium"}, low:{q:0.18, label:"Low"}, wormhole:{q:0.12, label:"Wormhole"}};
const MODES = [
  ["direct", "Direct", "The untouched broadcast."],
  ["high", "High", "Strong signal near a relay: clear, with a hint of radio character."],
  ["medium", "Medium", "Narrower band, light static, the occasional fade."],
  ["low", "Low", "Weak signal: thin, crackly, drifting in and out."],
  ["immersive", "Immersive", "Follows where you are in the game, using Game.log and telemetry."],
];
const modeLabel = m => (MODES.find(x => x[0] === m) || MODES[0])[1];
let audio, cfg;

function init(){
  cfg = App.sec("radio");
  cfg.urls = cfg.urls || {};
  cfg.urlSource = cfg.urlSource || {};
  cfg.favorites = cfg.favorites || [];
  cfg.volume = cfg.volume ?? 0.8;
  cfg.signal = Object.assign({mode:"direct", smooth:8, glPath:""}, cfg.signal || {});
  audio = $("#audio");
  audio.volume = cfg.volume;
  audio.addEventListener("playing", () => { R.state = "playing"; SignalFX.setActive(true); refresh(); });
  for (const ev of ["pause", "waiting", "stalled", "ended", "emptied", "error"]) audio.addEventListener(ev, () => SignalFX.setActive(false));
  audio.addEventListener("pause", () => { if (R.state !== "idle") { R.state = "paused"; refresh(); } });
  audio.addEventListener("waiting", () => { if (R.state === "playing") { R.state = "loading"; refresh(); } });
  audio.addEventListener("error", () => { if (R.cur && audio.getAttribute("src")) { R.state = "error"; refresh(); streamFailModal(BY[R.cur]); } });
  $("#player").addEventListener("click", onPlayerClick);
  $("#player").addEventListener("input", e => { if (e.target.dataset.vol !== undefined){ audio.volume = +e.target.value; audio.muted = false; cfg.volume = audio.volume; App.saveSettings(); } });
}
const persist = () => App.saveSettings();
function refresh(){ renderPlayer(); if (App.cur?.id === "radio") App.render(); }

/* ---------------- playback ---------------- */
async function play(id){
  const st = BY[id];
  if (R.cur === id && (R.state === "playing" || R.state === "loading")) { audio.pause(); return; }
  if (R.cur === id && R.state === "paused" && audio.getAttribute("src")) { SignalFX.resume(); audio.play().catch(playErr); return; }
  let url = cfg.urls[id];
  const failedRecently = cfg.discoverFailedAt && Date.now() - cfg.discoverFailedAt < 7 * 864e5;
  if (!url && !R.triedDiscover && !failedRecently && App.desktop){ App.toast("Checking hcnradio.com for stream links…"); await discover(true); url = cfg.urls[id]; }
  if (!url) url = defaultUrl(id);
  R.cur = id; R.state = "loading"; cfg.last = id; persist();
  if (App.desktop){
    audio.src = "/api/radio/stream?t=" + encodeURIComponent(App.token) + "&url=" + encodeURIComponent(url);
    if (!R.fx) R.fx = SignalFX.attach(audio);
    SignalFX.resume();
    applySignalMode(true);
  } else audio.src = url;
  audio.play().catch(playErr);
  refresh();
  pollMeta(true);
}
function playErr(err){ if (err?.name === "AbortError") return; R.state = "error"; refresh(); App.toast("Playback failed: " + (err?.message || err), true); }
function stop(){ audio.pause(); audio.removeAttribute("src"); audio.load(); R.state = "idle"; R.cur = null; clearInterval(R.metaTimer); refresh(); }
async function pollMeta(start){
  clearInterval(R.metaTimer);
  const tick = async () => {
    const id = R.cur, url = id && streamUrl(id);
    if (!url || !App.desktop || /\.m3u8(\?|$)/i.test(url)) return;
    try { const m = await App.api("/api/radio/meta?url=" + encodeURIComponent(url)); if (m.title || m.name) { R.np[id] = m; renderPlayer(); if (App.cur?.id === "radio") App.render(); } } catch(e){}
  };
  if (start) tick();
  R.metaTimer = setInterval(tick, 20000);
}
async function discover(silent){
  R.discovering = true; R.triedDiscover = true; if (!silent) refresh();
  try {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), silent ? 8000 : 30000);
    const res = await App.api("/api/radio/discover", {signal: ctl.signal}).finally(() => clearTimeout(tm));
    R.discovered = res;
    let assigned = 0;
    for (const c of res.candidates || []){
      const u = c.url.toLowerCase();
      if (u.includes("/api/")) continue;
      const st = STATIONS.find(s => s.keys.some(k => u.includes(k)));
      if (st && !cfg.urls[st.id]) { cfg.urls[st.id] = c.url; cfg.urlSource[st.id] = "auto"; assigned++; }
    }
    if (assigned) { delete cfg.discoverFailedAt; persist(); App.toast(`Found streams for ${assigned} station${assigned === 1 ? "" : "s"}.`); }
    else { cfg.discoverFailedAt = Date.now(); persist(); }
    if (!assigned && !silent) App.toast((res.candidates || []).length ? "Found possible streams. Assign them below." : "Nothing new found. Stations keep using the default HCN streams.");
  } catch(e){ cfg.discoverFailedAt = Date.now(); persist(); if (!silent) App.toast("Auto-detect failed, so the default HCN streams stay in use. " + (e.name === "AbortError" ? "(timed out)" : e.message), true); }
  R.discovering = false; refresh();
}
function popout(){
  if (App.desktop) App.api("/api/popout?u=" + encodeURIComponent(HCN + "/player")).catch(() => App.openExternal(HCN + "/player"));
  else window.open(HCN + "/player", "hcn", "width=480,height=780");
}
function streamFailModal(st){
  App.modal(`${st.name} · ${st.freq}`, `<p class="hint" style="margin-top:0">Couldn't play <b>${esc(st.name)}</b> from <code>${esc(streamUrl(st.id))}</code>. The station may be off the air right now, or the link may have changed.</p>
    <p class="hint">You can open HCN's own player in a small window, or paste a different stream URL for this station.</p>
    <div class="field"><label>Stream URL for ${esc(st.name)}</label><input class="inp" id="mUrl" value="${esc(cfg.urls[st.id] || "")}" placeholder="${esc(defaultUrl(st.id))}"></div>`,
    [{label:"Cancel", cls:"ghost"}, {label:"Open HCN player", onClick: () => popout()},
     {label:"Save & play", cls:"primary", onClick: m => { const v = m.querySelector("#mUrl").value.trim(); if (!/^https?:\/\//i.test(v)) { App.toast("Paste a full http(s) URL", true); return false; } cfg.urls[st.id] = v; cfg.urlSource[st.id] = "manual"; persist(); R.cur = null; setTimeout(() => play(st.id), 0); }}]);
}


/* ---------------- signal modes & the immersive engine ---------------- */
function applySignalMode(instant){
  const m = cfg.signal.mode;
  if (R.fx){
    SignalFX.setBypass(m === "direct");
    if (m === "high") SignalFX.setTarget(LEVELS.high.q, 1.2);
    if (m === "medium") SignalFX.setTarget(LEVELS.med.q, 1.2);
    if (m === "low") SignalFX.setTarget(LEVELS.low.q, 1.2);
    if (m !== "immersive") SignalFX.setWormhole(false);
    if (instant && m !== "immersive" && m !== "direct") SignalFX.jumpTo({high:LEVELS.high.q, medium:LEVELS.med.q, low:LEVELS.low.q}[m]);
  }
  if (m === "immersive") startImmersive(); else stopImmersive();
}
function setMode(m){
  cfg.signal.mode = m; persist();
  applySignalMode(false);
  renderPlayer(); if (App.cur?.id === "radio") App.render();
}
async function startImmersive(){
  if (R.immTimer || !App.desktop) return;
  try { await App.api("/api/gamelog", {json:{enabled:true, path:cfg.signal.glPath || ""}}); } catch(e){}
  immTick();
  R.immTimer = setInterval(immTick, 1000);
}
function stopImmersive(){
  if (!R.immTimer) return;
  clearInterval(R.immTimer); R.immTimer = null;
  App.api("/api/gamelog", {json:{enabled:false, path:cfg.signal.glPath || ""}}).catch(() => {});
}
async function immTick(){
  try { R.gl = await App.api("/api/gamelog"); } catch(e){ R.gl = null; }
  try { R.tele = await App.api("/api/telemetry/state"); } catch(e){ R.tele = null; }
  R.recv = computeReception(R.gl, R.tele);
  if (R.fx){ SignalFX.setTarget(R.recv.q, +cfg.signal.smooth || 8); SignalFX.setWormhole(R.recv.key === "wormhole"); }
  renderPlayer();
  if (App.cur?.id === "radio" && UI.view === "signal") updateSignalPanel();
}
/* Your rules, turned into a target quality. */
function computeReception(gl, tele){
  const s = gl?.state || {}, now = gl?.now || Date.now();
  const fr = tele && (tele.status === "live" || tele.status === "stale") ? tele.frame : null;
  const vs = fr?.vehicle?.state, fi = vs?.flight?.instruments || {};
  const speed = +fi.speed || 0, alt = fi.altitude != null ? +fi.altitude : null;
  const where = [s.system, s.body].filter(Boolean).join(" · ");
  const out = (key, reason, extra = 0) => ({key, label: LEVELS[key].label, q: Math.max(0.05, Math.min(0.95, LEVELS[key].q + extra)), reason, where});
  if (s.tunnel && now - (s.tunnelAt || 0) < 300000) return out("wormhole", "Inside a jump tunnel");
  let inQT = false;
  if (vs) inQT = speed > 20000;
  else if ((s.qtSelectedAt || 0) > (s.qtArrivedAt || 0) && now - s.qtSelectedAt > 8000 && now - s.qtSelectedAt < 300000) inQT = true;
  if (inQT) return out("low", "Quantum travel");
  const bonus = s.system === "Stanton" && s.monitored === true ? 0.04 : s.monitored === false ? -0.04 : 0;
  const nearByAlt = (hiKey, loKey, near, far) => {
    if (alt == null) return null;
    const t = Math.max(0, Math.min(1, (alt - near) / (far - near)));
    return {key: t < 0.5 ? hiKey : loKey, q: LEVELS[hiKey].q + (LEVELS[loKey].q - LEVELS[hiKey].q) * t};
  };
  switch (s.system){
    case "Stanton": {
      if (s.bodyType === "city") return out("high", "In a Stanton city", bonus);
      if (s.bodyType === "station" && s.area === "planetspace") return out("high", "Orbital station above a main planet", bonus);
      if (s.bodyType === "planet"){
        const a = nearByAlt("high", "med", 400e3, 4000e3);
        if (a) return {...out(a.key, alt < 400e3 ? "Near " + s.body : "Planetary space around " + s.body, bonus), q: Math.min(0.95, a.q + bonus)};
        const near = s.armistice || (s.events || []).slice(-1)[0]?.text?.startsWith("Near");
        return out(near ? "high" : "med", near ? "Near " + s.body : "Planetary space around " + s.body, bonus);
      }
      if (s.bodyType === "moon"){
        const a = nearByAlt("medhigh", "med", 150e3, 1500e3);
        if (a) return {...out(a.key, "Near the moon " + s.body, bonus), q: Math.min(0.95, a.q + bonus)};
        return out("medhigh", "Near the moon " + s.body, bonus);
      }
      if (s.bodyType === "lagrange") return out("med", "Rest stop between planets", bonus);
      if (s.bodyType === "jumppoint") return out("medlow", "Out at the jump point", bonus);
      return out("medlow", "Dead space between planets", bonus);
    }
    case "Pyro":
      if (s.bodyType === "station" || s.armistice) return out("lowmed", "Near a Pyro station");
      return out("low", "Pyro: no man's land");
    case "Nyx":
      if (s.bodyType === "city" || /levski/i.test(s.body || "")) return out("high", "Levski");
      if (s.bodyType === "station" || s.armistice) return out("medhigh", "Nyx station");
      return out("lowmed", "Open Nyx space");
  }
  if (s.system) return out(s.bodyType === "station" || s.armistice ? "med" : "lowmed", s.system + (s.bodyType === "jumppoint" ? ": jump point" : " space"));
  return out("med", gl?.path ? "Waiting for a location from Game.log" : "Game.log not found yet");
}
const bars = q => { const n = Math.max(0, Math.min(5, Math.round(q * 5.4))); return `<span class="sig-bars">${[1,2,3,4,5].map(i => `<i class="${i <= n ? "on" : ""}" style="height:${3 + i * 3}px"></i>`).join("")}</span>`; };

/* ---------------- player bar ---------------- */
function renderPlayer(){
  const st = R.cur && BY[R.cur];
  document.body.classList.toggle("has-player", !!st);
  if (!st) { $("#player").innerHTML = ""; return; }
  const np = R.np[st.id];
  const stateLabel = {playing:"On air", loading:"Tuning…", paused:"Paused", error:"Signal lost", idle:""}[R.state];
  $("#player").className = "player " + (R.state === "playing" ? "" : "paused");
  $("#player").innerHTML = `<div class="pl-logo"><img src="${esc(st.logo)}" alt="" onerror="this.style.display='none'"></div>
    <button class="pl-btn main" data-pl="toggle" title="Play / pause">${R.state === "playing" || R.state === "loading" ? "❚❚" : "▶"}</button>
    <div class="pl-info"><div class="pl-st"><span class="eq"><i></i><i></i><i></i><i></i></span>HCN ${esc(st.name)} <span class="freq" style="color:${st.color}">${st.freq}</span></div>
      <div class="pl-np">${esc(np?.title || np?.name || st.tag)}</div></div>
    <span class="pl-state">${stateLabel}</span>
    <div class="pl-vol">🔊<input type="range" min="0" max="1" step="0.01" value="${audio.muted ? 0 : audio.volume}" data-vol></div>
    <button class="pl-sig" data-pl="signal" title="Signal mode: ${esc(modeLabel(cfg.signal.mode))}. Click to change.">${bars(cfg.signal.mode === "direct" ? 1 : (R.fx ? SignalFX.state().q : 0.5))}<span>${esc(modeLabel(cfg.signal.mode))}${cfg.signal.mode === "immersive" && R.recv ? " · " + esc(R.recv.label) : ""}</span></button>
    <button class="pl-btn" data-pl="stations" title="Stations">☰</button>
    <button class="pl-btn" data-pl="stop" title="Stop">■</button>`;
}
function onPlayerClick(e){
  const b = e.target.closest("[data-pl]"); if (!b) return;
  const a = b.dataset.pl;
  if (a === "toggle") play(R.cur);
  if (a === "stop") stop();
  if (a === "stations") App.switchTo("radio");
  if (a === "signal"){ const i = MODES.findIndex(m => m[0] === cfg.signal.mode); setMode(MODES[(i + 1) % MODES.length][0]); App.toast("Signal: " + modeLabel(cfg.signal.mode)); }
}

/* ---------------- views ---------------- */
function stationRow(st){
  const playing = R.cur === st.id && (R.state === "playing" || R.state === "loading");
  const np = R.np[st.id];
  const off = st.comingSoon && !cfg.urls[st.id] && !playing;
  return `<div class="station ${playing ? "playing" : ""} ${off ? "off" : ""}" data-play="${st.id}">
    <div class="logo"><img src="${esc(st.logo)}" alt="${esc(st.name)}" loading="lazy" onerror="this.replaceWith(document.createTextNode('HCN'))"></div>
    <div><div class="sn"><span style="${playing ? `color:${st.color}` : ""}">${esc(st.name)}</span><span class="freq" style="color:${st.color}">${st.freq}</span></div>
      <div class="np">${playing && R.state === "loading" ? "Tuning in…" : esc(np?.title || (off ? "off the air · may not be broadcasting yet" : st.tag))}</div></div>
    <span class="listeners">${np?.br ? esc(np.br) + " kbps" : ""}</span>
    <button class="play-btn" data-play="${st.id}" title="${playing ? "Pause" : "Play"}">${playing ? "❚❚" : "▶"}</button>
    <button class="star-btn ${cfg.favorites.includes(st.id) ? "on" : ""}" data-star="${st.id}" title="Star to keep at the top">${cfg.favorites.includes(st.id) ? "★" : "☆"}</button>
  </div>`;
}
function viewStations(){
  const favs = STATIONS.filter(s => cfg.favorites.includes(s.id));
  const rest = STATIONS.filter(s => !cfg.favorites.includes(s.id));
  let h = `<div class="page-head"><h1 style="text-transform:none;letter-spacing:.02em;font-size:44px;font-weight:500">Stations</h1><div class="sp"></div><button class="btn ghost" data-act="popout">↗ Open HCN player</button></div>
    <div class="sig-strip">${modeChips()}${cfg.signal.mode === "immersive" ? `<span class="sig-now">${bars(R.recv?.q ?? 0.5)} ${esc(R.recv ? R.recv.label + " · " + R.recv.reason : "Reading your location…")}</span>` : ""}<button class="linkish" data-nav-go="signal" style="margin-left:auto">Signal & reception →</button></div>
    <p class="muted" style="font-size:16px;margin:-6px 0 22px">Click ☆ on a station to pin it to the top. Your pinned stations are saved on this device.</p>`;
  if (favs.length) h += `<div class="muted" style="font-size:16px;margin:0 0 10px 24px">Favorites</div><div class="stations" style="margin-bottom:22px">${favs.map(stationRow).join("")}</div>`;
  h += `<div class="muted" style="font-size:16px;margin:0 0 10px 24px">All stations</div><div class="stations">${rest.map(stationRow).join("")}</div>`;
  return h;
}

function modeChips(){
  return `<div class="chips">${MODES.map(([k, l]) => `<button class="chip ${cfg.signal.mode === k ? "on" : ""}" data-mode="${k}">${k === "immersive" ? "✦ " : ""}${l}</button>`).join("")}</div>`;
}
function viewSignal(){
  const m = cfg.signal.mode;
  let h = UIx.head("HCN Radio", "Signal & Reception");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Signal mode</div>
    <div class="mode-cards">${MODES.map(([k, l, d]) => `<button class="mode-card ${m === k ? "on" : ""}" data-mode="${k}"><b>${k === "immersive" ? "✦ " : ""}${l}</b><span>${esc(d)}</span></button>`).join("")}</div>
    ${!App.desktop ? `<div class="note-box bad">Signal effects need the desktop app (SCEtherLink.exe).</div>` : ""}
    <div class="field mt"><label>Transition smoothness (Immersive)</label><select class="inp" data-smooth>${[[3,"Quick (about 3 s)"],[8,"Smooth (about 8 s)"],[15,"Very smooth (about 15 s)"]].map(([v,l]) => `<option value="${v}" ${+cfg.signal.smooth === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    <p class="hint">Every mode except Direct runs the station through a simulated receiver: band limiting, cabin-speaker tone, soft static and slow fading. The weaker the signal, the crunchier it gets (bit-crushed, gritty, overdriven), with short dropouts. In a jump tunnel, Immersive switches to an alien, warbling distortion that cuts in and out.</p></div>
  <div class="panel"><div class="panel-title">Reception</div><div id="sigPanel">${signalPanelHtml()}</div></div></div>
  <div class="panel mt"><div class="panel-title">How Immersive decides</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Where you are</th><th>Signal</th></tr></thead><tbody>
    ${[["Quantum travel (any system)","Low"],["Jump tunnel","Wormhole distortion"],["Stanton: Hurston, Crusader, ArcCorp, microTech (cities, orbital stations, close to the planet)","High"],["Stanton: moons","Medium-high"],["Stanton: planetary space farther out","Medium"],["Stanton: rest stops between planets","Medium"],["Stanton: dead space between planets","Medium-low"],["Pyro: near a station","Low-medium"],["Pyro: everywhere else","Low"],["Nyx: Levski","High"],["Nyx: stations","Medium-high"],["Nyx: everywhere else","Low-medium"]].map(([a,b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="hint">Location comes from <b>Game.log</b>, which the app only reads. Turn on telemetry as well (<b>Interlink → Setup</b>) for exact quantum detection and smooth fading with your distance from planets and moons. In Stanton, comm-array coverage ("monitored space") nudges the signal slightly up, and leaving it nudges it down.</p>
    <p class="hint">The game doesn't log jump tunnels, so they're worked out: after you leave a jump-point station toward its jump point, the log going quiet for 30 seconds means you're in the tunnel, and the distortion runs until you arrive on the far side. Setting a quantum target, getting out of your ship or docking back at the station cancels it. Telemetry isn't needed for this.</p></div>
  <div class="panel mt"><div class="panel-title">Game.log location</div>
    <div class="field"><label>Path (leave empty to auto-detect)</label><input class="inp" value="${esc(cfg.signal.glPath)}" data-glpath data-fkey="glpath" placeholder="C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE\\Game.log"></div>
    <p class="hint">Auto-detect checks the usual install folders on every drive. It also finds the right folder once Star Citizen has been the active window, because the log sits next to the game's Bin64 folder.</p></div>`;
  return h;
}
function signalPanelHtml(){
  const m = cfg.signal.mode, st = R.fx ? SignalFX.state() : {q: 0.5};
  const gl = R.gl, s = gl?.state || {}, tele = R.tele;
  const q = m === "direct" ? 1 : st.q;
  let h = `<div class="sig-big">${bars(q)}<div><div class="sig-lvl">${m === "direct" ? "Direct" : m === "immersive" ? esc(R.recv?.label || "…") : esc(modeLabel(m))}</div>
    <div class="muted">${m === "immersive" ? esc(R.recv?.reason || "Starting…") : m === "direct" ? "No effects" : "Fixed signal quality"}</div></div>
    <div class="sig-pct mono">${Math.round(q * 100)}%</div></div>`;
  if (m !== "immersive") return h + `<p class="hint">Pick <b>Immersive</b> to let the signal follow your position in the game.</p>`;
  h += `<div class="kv mt"><b>System</b><span>${s.system ? UIx.sys(s.system) : "—"}</span><b>Location</b><span>${esc(s.body || (s.area === "deepspace" ? "Open space" : "—"))}${s.bodyType && s.bodyType !== "space" ? ` <span class="muted">(${esc(s.bodyType)})</span>` : ""}${s.armistice ? ` <span class="tag good">armistice</span>` : ""}</span>
    <b>Game.log</b><span>${gl?.path ? `<span class="tag good">reading</span> <code>${esc(gl.path)}</code>` : `<span class="tag bad">not found</span> ${esc(gl?.error || "")}`}</span>
    <b>Telemetry</b><span>${tele?.status === "live" ? `<span class="tag good">live</span>` : tele?.enabled ? `<span class="tag fav">${esc(tele.status)}</span>` : `<span class="tag">off</span> <button class="linkish" data-feature-go="telemetry" data-view="setup">turn on</button>`}</span></div>`;
  const ev = (s.events || []).slice(-6).reverse();
  if (ev.length) h += `<div class="lbl mt">Recent</div>${ev.map(e => `<div style="display:flex;gap:10px;font-size:12.5px;padding:3px 0"><span class="mono muted" style="width:64px">${new Date(e.at).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"})}</span>${esc(e.text)}</div>`).join("")}`;
  return h;
}
function updateSignalPanel(){ const el = document.getElementById("sigPanel"); if (el) el.innerHTML = signalPanelHtml(); }

function viewSetup(){
  const cands = (R.discovered?.candidates || []).filter(c => !c.url.toLowerCase().includes("/api/"));
  let h = UIx.head("HCN Radio", "Stream Setup", `<button class="btn primary" data-act="discover" ${R.discovering ? "disabled" : ""}>${R.discovering ? '<span class="spin"></span> Scanning…' : "⟳ Auto-detect streams"}</button>`);
  h += `<div class="panel"><div class="panel-title">Station stream links</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Station</th><th>Stream URL</th><th>Using</th><th></th></tr></thead><tbody>
    ${STATIONS.map(s => `<tr><td style="white-space:nowrap"><b style="color:${s.color}">${s.freq}</b> ${esc(s.name)}</td><td style="width:70%"><input class="inp" style="width:100%" placeholder="${esc(defaultUrl(s.id))}" value="${esc(cfg.urls[s.id] || "")}" data-url="${s.id}" data-fkey="url-${s.id}"></td><td><span class="tag ${cfg.urls[s.id] ? "acc" : "good"}">${sourceOf(s.id)}</span></td>
      <td style="white-space:nowrap"><button class="btn sm" data-play="${s.id}">▶ Test</button> <button class="btn sm ghost" data-clear="${s.id}" ${cfg.urls[s.id] ? "" : "disabled"}>Reset</button></td></tr>`).join("")}
    </tbody></table></div>
    <p class="hint mt">Empty fields use HCN's default streams (<code>https://hcnradio.ddns.me/stream/1/</code> through <code>/6/</code>, in station order). Type a URL to override one, and <b>Reset</b> goes back to the default.</p>
    <p class="hint"><b>To find a link yourself:</b> open hcnradio.com in Edge or Chrome, press <kbd>F12</kbd>, open the <b>Network</b> tab, filter by <b>Media</b>, and start a station. Copy the request URL that appears and paste it here.</p></div>`;
  if (R.discovered) h += `<div class="panel mt"><div class="panel-title">Auto-detect results · scanned ${R.discovered.scanned} file${R.discovered.scanned === 1 ? "" : "s"}</div>
    ${cands.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Possible stream</th><th>Use for</th></tr></thead><tbody>${cands.map((c,i) => `<tr><td class="mono" style="font-size:12px;word-break:break-all">${esc(c.url)}</td><td><select class="inp" data-assign="${i}"><option value="">—</option>${STATIONS.map(s => `<option value="${s.id}" ${cfg.urls[s.id] === c.url ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>`
      : `<div class="note-box info">No extra stream links found in HCN's public pages${R.discovered.errors?.length ? " (" + esc(R.discovered.errors[0]) + ")" : ""}. Stations keep using the default HCN streams.</div>`}</div>`;
  return h;
}
function viewAbout(){
  return UIx.head("HCN Radio", "About") + `<div class="two-col"><div class="panel"><div class="panel-title">HCN Radio</div>
    <p class="hint" style="margin-top:0">HCN Radio is a free, fan-made broadcast network for the Star Citizen universe, run by HLN Corp. Stations play from HCN's stream server (hcnradio.ddns.me) unless you set your own links under Stream Setup. Station artwork comes from hcnradio.com.</p>
    <p class="hint">Music keeps playing while you switch to other features. The player bar at the bottom controls it.</p>
    <p><button class="btn" data-act="site">Visit hcnradio.com</button> <button class="btn ghost" data-act="popout">Open HCN player</button></p></div>
    <div class="panel"><div class="panel-title">Tips</div><p class="hint" style="margin-top:0">• Volume is remembered between sessions.<br>• Stations you pin with ☆ stay at the top.<br>• If a station stops, press play again. Live streams sometimes drop when the broadcaster restarts.</p></div></div>`;
}

/* ---------------- events ---------------- */
function onClick(e){
  const t = e.target;
  const star = t.closest("[data-star]");
  if (star){ e.stopPropagation(); const id = star.dataset.star; cfg.favorites = cfg.favorites.includes(id) ? cfg.favorites.filter(x => x !== id) : [...cfg.favorites, id]; persist(); return App.render(); }
  const p = t.closest("[data-play]"); if (p) return play(p.dataset.play);
  const c = t.closest("[data-clear]"); if (c){ delete cfg.urls[c.dataset.clear]; delete cfg.urlSource[c.dataset.clear]; persist(); if (R.cur === c.dataset.clear) stop(); return App.render(); }
  const md = t.closest("[data-mode]"); if (md) return setMode(md.dataset.mode);
  const a = t.closest("[data-act]");
  if (a){ if (a.dataset.act === "discover") discover(false); if (a.dataset.act === "popout") popout(); if (a.dataset.act === "site") App.openExternal(HCN); }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.smooth !== undefined){ cfg.signal.smooth = +t.value; persist(); return; }
  if (t.dataset.glpath !== undefined){ cfg.signal.glPath = t.value.trim(); persist(); if (cfg.signal.mode === "immersive"){ stopImmersive(); startImmersive(); } return; }
  if (t.dataset.url){ const id = t.dataset.url, v = t.value.trim(); if (v){ cfg.urls[id] = v; cfg.urlSource[id] = "manual"; } else { delete cfg.urls[id]; delete cfg.urlSource[id]; } persist(); if (R.cur === id) stop(); App.queueRender(); }
  if (t.dataset.assign !== undefined){
    const c = R.discovered.candidates.filter(c => !c.url.toLowerCase().includes("/api/"))[+t.dataset.assign];
    if (t.value) { cfg.urls[t.value] = c.url; cfg.urlSource[t.value] = "manual"; persist(); App.render(); }
  }
}

App.register({
  id: "radio", name: "HCN Radio", tagline: "Voices of the universe", icon: "◉", theme: "radio", rgb: "214,170,92",
  desc: "Listen to HCN's stations while you play. The player stays at the bottom on every tab.",
  ui: UI, init,
  nav: () => [["Listen"], ["stations","◉","Stations", STATIONS.length], ["signal","≋","Signal", modeLabel(cfg.signal.mode)], ["Setup"], ["setup","⚙","Stream Setup", Object.keys(cfg.urls).length ? Object.keys(cfg.urls).length + " custom" : ""], ["about","ⓘ","About"]],
  render: () => ({stations:viewStations, signal:viewSignal, setup:viewSetup, about:viewAbout}[UI.view] || viewStations)(),
  after: () => { if (UI.view === "signal") updateSignalPanel(); },
  onClick, onChange,
  badge: () => R.cur && R.state === "playing" ? "on air" : "",
  sideFoot: () => R.cur ? `NOW TUNED<br>${esc(BY[R.cur].name)} · ${BY[R.cur].freq}` : "HCN · STANTON · PYRO · NYX",
});
})();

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
const R = {cur:null, state:"idle", np:{}, discovering:false, discovered:null, triedDiscover:false, metaTimer:null, metaGen:0, metaOn:false, recv:null, gl:null, tele:null, immTimer:null, immOn:false, immGen:0, glReq:null, fx:false};

/* ---------------- signal quality ---------------- */
/* one scale for every signal shown (KinaImma 12-20: clean the rules up): the quality q, 0 to 1, and its name */
const band = q => q >= .85 ? "Strong" : q >= .68 ? "Good" : q >= .52 ? "Medium" : q >= .38 ? "Weak" : q >= .22 ? "Low" : q > .1 ? "Very low" : "None";
const FIXED = {high: .88, medium: .58, low: .26};
const MODES = [
  ["direct", "Direct", "The untouched broadcast."],
  ["high", "Strong", "Close to a relay: clear, with a hint of radio character."],
  ["medium", "Medium", "Narrower band, light static, the occasional fade."],
  ["low", "Low", "Far from anyone: thin, crackly, drifting in and out."],
  ["immersive", "Immersive", "Follows where you are in the game, using telemetry and Game.log."],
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
  audio.addEventListener("playing", () => { R.state = "playing"; SignalFX.setActive(true); refresh();
    /* polling runs only while something plays (stopped on pause/error/stop below) */
    if (!R.metaOn) pollMeta(); if (cfg.signal.mode === "immersive") startImmersive(); });
  for (const ev of ["pause", "waiting", "stalled", "ended", "emptied", "error"]) audio.addEventListener(ev, () => SignalFX.setActive(false));
  audio.addEventListener("pause", () => { stopTimers(); if (R.state !== "idle") { R.state = "paused"; refresh(); } });
  audio.addEventListener("waiting", () => { if (R.state === "playing") { R.state = "loading"; refresh(); } });
  audio.addEventListener("error", () => { if (R.cur && audio.getAttribute("src")) { R.state = "error"; stopTimers(); refresh(); streamFailed(BY[R.cur]); } });
  $("#player").addEventListener("click", onPlayerClick);
  $("#player").addEventListener("input", e => { if (e.target.dataset.vol !== undefined){ audio.volume = +e.target.value; audio.muted = false; cfg.volume = audio.volume; App.saveSettings(); } });
  audio.addEventListener("volumechange", () => SignalFX.setVolume(audio.muted ? 0 : audio.volume));     // static and the jump tunnel follow it too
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
    if (!R.fx){ R.fx = SignalFX.attach(audio); SignalFX.setVolume(audio.muted ? 0 : audio.volume); }
    SignalFX.resume();
    applySignalMode(true);
  } else audio.src = url;
  audio.play().catch(playErr);
  refresh();
  pollMeta();
}
function playErr(err){ if (err?.name === "AbortError") return; R.state = "error"; stopTimers(); refresh(); App.toast("Playback failed: " + (err?.message || err), true); }
function stop(){ audio.pause(); audio.removeAttribute("src"); audio.load(); R.state = "idle"; R.cur = null; stopTimers(); refresh(); }
function stopTimers(){ stopMeta(); stopImmersive(); }
/* now-playing poll: the next request is scheduled after the last one answers, so slow replies
   never pile up; a newer pollMeta()/stopMeta() ends the old chain (stress test 12-20) */
function pollMeta(){
  stopMeta();
  const gen = R.metaGen; R.metaOn = true;
  const tick = async () => {
    const id = R.cur, url = id && streamUrl(id);
    if (gen !== R.metaGen || !url || !App.desktop || /\.m3u8(\?|$)/i.test(url)) return;
    try { const m = await App.api("/api/radio/meta?url=" + encodeURIComponent(url)); if (gen === R.metaGen && (m.title || m.name)) { R.np[id] = m; renderPlayer(); if (App.cur?.id === "radio") App.render(); } } catch(e){}
    if (gen === R.metaGen) R.metaTimer = setTimeout(tick, 20000);
  };
  tick();
}
function stopMeta(){ clearTimeout(R.metaTimer); R.metaTimer = null; R.metaOn = false; R.metaGen++; }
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
/* a stream died: the dialog only opens on the Radio page with no other dialog up (it would replace
   that one and what was typed in it); elsewhere a toast, and the player bar's "Signal lost" opens it */
function streamFailed(st){
  if (App.cur?.id === "radio" && $("#modal").classList.contains("hidden")) return streamFailModal(st);
  App.toast(`${st.name} couldn't play. Click “Signal lost” on the player bar for options.`, true);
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
    if (FIXED[m] != null) SignalFX.setTarget(FIXED[m], 1.2);
    if (m !== "immersive"){ SignalFX.setWormhole(0); SignalFX.setInterference(0); }
    if (instant && FIXED[m] != null) SignalFX.jumpTo(FIXED[m]);
  }
  if (m === "immersive") startImmersive(); else stopImmersive();
}
function setMode(m){
  cfg.signal.mode = m; persist();
  applySignalMode(false);
  renderPlayer(); if (App.cur?.id === "radio") App.render();
}
/* Game.log on/off requests go out one after another, so a quick stop/start can't land out of order */
function glSet(enabled){ R.glReq = (R.glReq || Promise.resolve()).then(() => App.api("/api/gamelog", {json:{enabled, path:cfg.signal.glPath || ""}})).catch(() => {}); return R.glReq; }
/* once a second, each tick scheduled after the last one finishes (a slow reply used to stack ticks) */
async function startImmersive(){
  if (R.immOn || !App.desktop) return;
  R.immOn = true; const gen = ++R.immGen;
  await glSet(true);
  const loop = async () => { if (gen !== R.immGen) return; await immTick(); if (gen === R.immGen) R.immTimer = setTimeout(loop, 1000); };
  loop();
}
function stopImmersive(){
  if (!R.immOn) return;
  R.immOn = false; R.immGen++; clearTimeout(R.immTimer); R.immTimer = null;
  glSet(false);
}
async function immTick(){
  try { R.gl = await App.api("/api/gamelog"); } catch(e){ R.gl = null; }
  try { R.tele = await App.api("/api/telemetry/state"); } catch(e){ R.tele = null; }
  if (!R.immOn) return;
  R.recv = computeReception(R.gl, R.tele);
  if (R.fx){ SignalFX.setTarget(R.recv.q, R.recv.key === "tunnel" ? 1.5 : +cfg.signal.smooth || 8); SignalFX.setWormhole(R.recv.worm || 0); SignalFX.setInterference(R.recv.noise || 0); }
  renderPlayer();
  if (App.cur?.id === "radio" && UI.view === "signal") updateSignalPanel();
}
/* ---------- Immersive: where you are → signal (KinaImma 12-20) ----------
   Civilization carries the signal. Planet cities are best, stations orbiting a planet a few percent less, rest stops
   (Lagrange stations) good, open space in a planet's or moon's gravity well moderate to good (better the closer you
   are), deep space between them moderate to low, quantum travel low, a jump point next to nothing, a jump tunnel nothing
   at all (and something else comes through instead).
   Stanton: corporate-run, UEE-backed, close to Sol: the full signal. Nyx has no planet with cities: one step down. The
   People's Alliance runs Levski and its stations and keeps the UEE out; Nyx I's new corporate and gang settlements
   aren't theirs; security is thin outside their space, and the Vanduul fringe is close (dropouts out there). Pyro: two
   steps down. No corporations, no law, stations in disrepair, planet sites cobbled together. Its stations still get
   Medium, and its unstable star crackles. */
const RULES = [     // key, where, Stanton, Nyx, Pyro (null: none there)
  ["city", "Planet city (Lorville, Orison, Area18, New Babbage), or Levski", .92, .80, null],
  ["pstation", "Station orbiting a planet (Everus Harbor, Ruin Station…)", .88, .70, .58],
  ["station", "Other station (People's Alliance stations, Nyx outposts…)", .82, .66, .55],
  ["settlement", "Settlement or outpost on a planet or moon", .78, .58, .44],
  ["lstation", "Rest stop (Lagrange station: CRU-L1, Checkmate…)", .76, .64, .55],
  ["gateway", "Jump gate station (a step below other stations; spooky once you head into the jump)", .70, .54, .43],
  ["wellNear", "Open space close to a planet or moon", .70, .52, .40],
  ["wellFar", "Far out in a planet's gravity well", .56, .42, .32],
  ["deep", "Deep space between planets", .46, .32, .24],
  ["derelict", "Abandoned station or asteroid base", .42, .32, .24],
  ["qt", "Quantum travel", .26, .22, .18],
  ["jumppoint", "At a jump point", .08, .06, .06],
  ["tunnel", "Inside a jump tunnel (the station breaks through now and then)", .12, .12, .12],
];
const RULE = Object.fromEntries(RULES.map(r => [r[0], r]));
const SYS_COL = {Stanton: 2, Nyx: 3, Pyro: 4};
/* places named in the game data (Star Map: starmap.json; Game.log ids). Names and ids both, so a translated game works. */
const CITY = /levski|lorville|orison|area ?18|new ?babbage/i;
const PSTATION = /^rr_\w+_leo$|everus harbor|seraphim|baijini|port tressler|ruin station|orbituary/i;
const LSTATION = /^rr_\w+_l\d$|rest stop|checkmate|patch city|starlight|endgame|gaslight|dudley|rod'?s fuel|rat'?s nest|megumi/i;
const GATEWAY = /^(loc_)?rr_jp_|gateway/i;
const STATION = /people'?s service station|transit point|^nyx_|_social_|station/i;
const DERELICT = /qv breaker|^rab-|^pyam-|asteroidcluster.*(dungeon|miningbase)|derelict|abandoned/i;
const JUMP = /jump ?point|wormhole|^jp_/i;
const BODY_ID = /^(ooc_)?(stanton|pyro|nyx)_?\d[a-z]?(_[a-z]+)?$/i;
const MOONS = /^(arial|aberdeen|magda|ita|cellin|daymar|yela|lyria|wala|calliope|clio|euterpe|ignis|vatra|adir|fairo|fuego|vuur)$/i;
const BODIES = /^(hurston|crusader|arccorp|microtech|pyro (i|ii|iii|iv|v|vi)|monox|bloom|terminus|nyx (i|ii|iii)|delamar)$/i;
const isBody = (n, id) => BODIES.test(n) || MOONS.test(n) || BODY_ID.test(id || "");
const isMoon = (n, id) => MOONS.test(n) || /^(ooc_)?(stanton|pyro|nyx)_?\d[a-z]/i.test(id || "");
/* one place in the hierarchy → its kind */
function kindOfPlace(n, id, armistice){
  const any = re => re.test(n || "") || re.test(id || "");
  if (any(JUMP) && !any(GATEWAY)) return "jumppoint";
  for (const [k, re] of [["city", CITY], ["gateway", GATEWAY], ["derelict", DERELICT], ["pstation", PSTATION], ["lstation", LSTATION], ["station", STATION]]) if (any(re)) return k;
  return armistice ? "station" : "";
}
/* where you are: telemetry's location path when it has one (system, star, planet, moon, then the place), else Game.log */
function placeNow(s, tw, fl){
  /* how close to the planet or moon. 5.0 LIVE doesn't send flight.instruments.altitude (none in KinaImma's recordings),
     so: on foot, landed, in its air (atmospheric_density) or in radar range = close; in its space above that = in orbit,
     halfway; Game.log's "planetary space" without the planet = far out. altitude is still used if the game sends it. */
  const near = (body, moon) => {
    const alt = fl?.altitude != null ? +fl.altitude : null;
    if (alt != null){ const lim = moon ? [150e3, 1500e3] : [400e3, 4000e3];
      return {kind: alt < lim[0] ? "wellNear" : alt > lim[1] ? "wellFar" : "well", body, moon, t: Math.max(0, Math.min(1, (alt - lim[0]) / (lim[1] - lim[0])))}; }
    if (!fl || fl.radar_altitude != null || +fl.atmospheric_density > 0.0001) return {kind: "wellNear", body, moon};
    return {kind: "well", body, moon, t: 0.5, orbit: true};
  };
  if (tw?.path?.length){
    const P = tw.path.slice(2), I = (tw.ids || []).slice(2);           // after the system and its star
    let bi = -1; P.forEach((n, i) => { if (isBody(n, I[i])) bi = i; });
    const last = P.length - 1;
    if (last < 0) return {kind: "deep"};
    if (bi === last) return near(P[bi], isMoon(P[bi], I[bi]));
    const k = kindOfPlace(P[last], I[last], tw.armistice);
    if (bi >= 0) return {kind: k === "station" && /^rr_/i.test(I[last] || "") ? "pstation" : k && k !== "lstation" ? k : "settlement", name: P[last], body: P[bi], moon: isMoon(P[bi], I[bi])};
    return {kind: k || "deep", name: P[last]};
  }
  // Game.log: what kind of place its location lines say
  const b = s.body || "", bt = s.bodyType || "";
  if (bt === "city") return {kind: "city", name: b};
  // at a jump gate station; once you've left it for the jump (Game.log's jump guess is armed), out at the jump point itself
  if (bt === "jumppoint") return s.armistice ? {kind: "gateway", name: b} : s.jumpArmedAt > 0 ? {kind: "jumppoint", name: b} : {kind: "deep"};
  if (bt === "lagrange") return {kind: "lstation", name: b};
  if (bt === "station"){ const k = kindOfPlace(b, s.location, true);
    return {kind: /LEO\b/i.test(b) || s.area === "planetspace" && k === "station" && s.system === "Stanton" ? "pstation" : /-L\d\b/.test(b) ? "lstation" : k || "station", name: b}; }
  if (bt === "outpost") return {kind: "settlement", name: b};
  if (bt === "planet" || bt === "moon") return near(b, bt === "moon");
  if (s.area === "planetspace") return {kind: "wellFar"};
  if (s.system) return {kind: "deep"};
  return null;
}
function computeReception(gl, tele){
  const fr = tele && (tele.status === "live" || tele.status === "stale") ? tele.frame : null;
  const tw = fr ? App.byId.telemetry?.whereOf?.(fr) : null;
  // 5.0: the system, armistice zone and place from the game itself; Game.log fills in without telemetry
  const s = Object.assign({}, gl?.state || {}, tw?.knownSystem ? {system: tw.system} : {}, tw ? {armistice: tw.armistice} : {}), now = gl?.now || Date.now();
  const vs = fr?.vehicle?.state, fi = vs?.flight?.instruments || {};
  const speed = +fi.speed || 0;
  const sys = SYS_COL[s.system] ? s.system : s.system ? "Nyx" : "Stanton", col = SYS_COL[sys];
  const where = [s.system, s.body].filter(Boolean).join(" · ");
  const res = (key, reason, q, extra = {}) => { q = Math.max(0, Math.min(.95, q)); return {key, label: band(q), q, reason, where, ...extra}; };
  const val = k => RULE[k][col] ?? RULE.station[col];
  // with the game's telemetry from a ship, its own word on the tunnel; else Game.log's guess (the log going quiet)
  const inTunnel = tw?.vehicle ? tw.tunnel : s.tunnel && now - (s.tunnelAt || 0) < 300000;
  if (inTunnel) return res("tunnel", "Inside a jump tunnel", RULE.tunnel[2], {worm: 1});
  let inQT = false;
  const qts = String(vs?.quantum_travel?.state || "");   // 5.0: the quantum drive's own state
  if (qts) inQT = qts === "QUANTUM_TRAVEL_STATE_TRAVELING";
  else if (vs) inQT = speed > 20000;
  else if ((s.qtSelectedAt || 0) > (s.qtArrivedAt || 0) && now - s.qtSelectedAt > 8000 && now - s.qtSelectedAt < 300000) inQT = true;
  const pyroNoise = sys === "Pyro" ? .45 : 0;
  if (inQT) return res("qt", "Quantum travel", val("qt"), {noise: pyroNoise});
  const p = placeNow(s, tw, vs ? fi : null);
  if (!p) return res("unknown", gl?.path ? "Waiting for your location" : "Game.log not found yet", .56);
  // comm arrays: Stanton's relays lift the signal a little; one that's down drops it
  const relay = sys === "Stanton" ? (s.monitored === true ? .03 : s.monitored === false ? -.05 : 0) : 0;
  const moon = p.moon && /^well/.test(p.kind) ? -.04 : 0;
  const q = p.kind === "well" ? val("wellNear") + (val("wellFar") - val("wellNear")) * p.t : val(p.kind);
  const key = p.kind === "well" ? (p.t <= .5 ? "wellNear" : "wellFar") : p.kind;
  const name = p.name || p.body || "";
  const reason = ({city: name || "City", pstation: name || "Station over a planet", station: name || "Station", settlement: name ? name + (p.body ? " on " + p.body : "") : "Settlement",
    lstation: name || "Rest stop", gateway: name.replace(/^Jump point \((\w+)\)$/, "$1 Gateway") || "Jump gate station", wellNear: (p.orbit ? "In orbit around " : "Close to ") + (p.body || "a planet"), wellFar: "Far out from " + (p.body || "a planet"),
    deep: "Deep space", derelict: name ? name + " (abandoned)" : "Abandoned station", jumppoint: "At the jump point"})[key] || name;
  const quiet = /city|station|gateway/.test(key);
  return res(key, reason, q + relay + moon, {worm: key === "jumppoint" ? .35 : 0,
    noise: sys === "Pyro" ? (quiet ? .2 : pyroNoise) : sys === "Nyx" && /deep|derelict|wellFar/.test(key) ? .35 : 0});
}
const bars = q => { const n = Math.max(0, Math.min(5, Math.round(q * 5.4))); return `<span class="sig-bars">${[1,2,3,4,5].map(i => `<i class="${i <= n ? "on" : ""}" style="height:${3 + i * 3}px"></i>`).join("")}</span>`; };

/* ---------------- player bar ---------------- */
/* The bar is built once per station and then updated in place: Immersive refreshes it every second,
   and rebuilding it dropped a volume drag or a click mid-press (stress test 12-20). */
let plFor = null;
const setIf = (el, k, v) => { if (el && el[k] !== v) el[k] = v; };
function renderPlayer(){
  const st = R.cur && BY[R.cur], pl = $("#player");
  document.body.classList.toggle("has-player", !!st);
  if (!st) { pl.innerHTML = ""; plFor = null; return; }
  if (plFor !== st.id || !pl.querySelector("[data-vol]")){
    plFor = st.id;
    pl.innerHTML = `<div class="pl-logo"><img src="${esc(st.logo)}" alt="" onerror="this.style.display='none'"></div>
    <button class="pl-btn main" data-pl="toggle" title="Play / pause"></button>
    <div class="pl-info"><div class="pl-st"><span class="eq"><i></i><i></i><i></i><i></i></span>HCN ${esc(st.name)} <span class="freq" style="color:${st.color}">${st.freq}</span></div>
      <div class="pl-np"></div></div>
    <span class="pl-state"></span>
    <div class="pl-vol">🔊<input type="range" min="0" max="1" step="0.01" data-vol></div>
    <button class="pl-sig" data-pl="signal"></button>
    <button class="pl-btn" data-pl="stations" title="Stations">☰</button>
    <button class="pl-btn" data-pl="stop" title="Stop">■</button>`;
  }
  const np = R.np[st.id], q = (sel) => pl.querySelector(sel);
  const stateLabel = {playing:"On air", loading:"Tuning…", paused:"Paused", error:"Signal lost", idle:""}[R.state];
  setIf(pl, "className", "player " + (R.state === "playing" ? "" : "paused"));
  setIf(q(".pl-btn.main"), "textContent", R.state === "playing" || R.state === "loading" ? "❚❚" : "▶");
  setIf(q(".pl-np"), "textContent", np?.title || np?.name || st.tag);
  const se = q(".pl-state"); setIf(se, "textContent", stateLabel);
  if (R.state === "error"){ se.dataset.pl = "fail"; se.title = "Click for options"; se.style.cursor = "pointer"; } else if (se.dataset.pl){ delete se.dataset.pl; se.title = ""; se.style.cursor = ""; }
  const vol = q("[data-vol]"), v = String(audio.muted ? 0 : audio.volume);
  if (document.activeElement !== vol && vol.value !== v) vol.value = v;     // never fight a drag
  const sig = q(".pl-sig"), sh = `${bars(cfg.signal.mode === "direct" ? 1 : (R.fx ? SignalFX.state().q : 0.5))}<span>${esc(modeLabel(cfg.signal.mode))}${cfg.signal.mode === "immersive" && R.recv ? " · " + esc(R.recv.label) : ""}</span>`;
  if (sig._h !== sh){ sig.innerHTML = sh; sig._h = sh; }
  setIf(sig, "title", `Signal mode: ${modeLabel(cfg.signal.mode)}. Click to change.`);
}
function onPlayerClick(e){
  const b = e.target.closest("[data-pl]"); if (!b) return;
  const a = b.dataset.pl;
  if (a === "toggle") play(R.cur);
  if (a === "stop") stop();
  if (a === "stations") App.switchTo("radio");
  if (a === "fail") streamFailModal(BY[R.cur]);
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
  let h = UIx.head("HCN Radio", "Stations", `<button class="btn ghost" data-act="popout">↗ Open HCN player</button>`) + `
    <div class="sig-strip">${modeChips()}${cfg.signal.mode === "immersive" ? `<span class="sig-now">${bars(R.recv?.q ?? 0.5)} ${esc(R.recv ? R.recv.label + " · " + R.recv.reason : "Reading your location…")}</span>` : ""}<button class="linkish" data-nav-go="signal" style="margin-left:auto">Signal →</button></div>
    <p class="hint" style="margin:-6px 0 18px">Click ☆ on a station to pin it to the top.</p>`;
  if (favs.length) h += `<div class="muted" style="font-size:16px;margin:0 0 10px 24px">Favorites</div><div class="stations" style="margin-bottom:22px">${favs.map(stationRow).join("")}</div>`;
  h += `<div class="muted" style="font-size:16px;margin:0 0 10px 24px">All stations</div><div class="stations">${rest.map(stationRow).join("")}</div>`;
  return h;
}

function modeChips(){
  return `<div class="chips">${MODES.map(([k, l]) => `<button class="chip ${cfg.signal.mode === k ? "on" : ""}" data-mode="${k}">${k === "immersive" ? "✦ " : ""}${l}</button>`).join("")}</div>`;
}
function viewSignal(){
  const m = cfg.signal.mode;
  let h = UIx.head("HCN Radio", "Signal");
  h += `<div class="grid2"><div class="panel"><div class="panel-title">Signal mode ${UIx.help("Every mode but Direct plays through a pretend receiver: cabin-speaker tone, static and fading. Weaker signal, more crunch and dropouts. In a jump tunnel, Immersive warbles and cuts in and out.")}</div>
    <div class="mode-cards">${MODES.map(([k, l, d]) => `<button class="mode-card ${m === k ? "on" : ""}" data-mode="${k}"><b>${k === "immersive" ? "✦ " : ""}${l}</b><span>${esc(d)}</span></button>`).join("")}</div>
    ${!App.desktop ? `<div class="note-box bad">Signal effects need the desktop app (SCEtherLink.exe).</div>` : ""}
    <div class="field mt"><label>Transition smoothness (Immersive)</label><select class="inp" data-smooth>${[[3,"Quick (about 3 s)"],[8,"Smooth (about 8 s)"],[15,"Very smooth (about 15 s)"]].map(([v,l]) => `<option value="${v}" ${+cfg.signal.smooth === v ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
  <div class="panel"><div class="panel-title">Reception</div><div id="sigPanel">${signalPanelHtml()}</div></div></div>
  <div class="panel mt"><div class="panel-title">How Immersive decides ${UIx.help("Where you are: from telemetry if it's set up, else from Game.log. With telemetry, the signal fades with distance from planets; moons are a little weaker. In Stanton, a comm array that's up helps and one that's down hurts. Jump tunnels aren't logged, so Ether Link spots them when the log goes quiet after a jump gate.")}</div>
    <div class="tbl-wrap"><table class="tbl sig-rules"><thead><tr><th>Where you are</th><th>Stanton</th><th>Nyx</th><th>Pyro</th></tr></thead><tbody>
    ${RULES.map(r => `<tr class="${R.recv?.key === r[0] ? "on" : ""}"><td>${esc(r[1])}</td>${[2, 3, 4].map(c => `<td>${r[c] == null ? `<span class="muted">none</span>` : `${bars(r[c])} ${band(r[c])}`}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div>
    <p class="hint">Stanton: UEE-backed, close to Sol. Nyx: one step down, no planet cities, near the Vanduul fringe. Pyro: two steps down, no law, run-down stations.</p></div>
  <div class="panel mt"><div class="panel-title">Game.log location</div>
    <div class="field"><label>Path (leave empty to find it automatically) ${UIx.help("Ether Link checks the usual install folders on every drive, and finds the game once it's been in front.")}</label><input class="inp" value="${esc(cfg.signal.glPath)}" data-glpath data-fkey="glpath" placeholder="C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE\\Game.log"></div></div>`;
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
/* rewritten only when something in it changed, so its "turn on" link survives the 1 s refresh */
function updateSignalPanel(){ const el = document.getElementById("sigPanel"); if (!el) return; const h = signalPanelHtml(); if (el._h !== h){ el.innerHTML = h; el._h = h; } }

function viewSetup(){
  const cands = (R.discovered?.candidates || []).filter(c => !c.url.toLowerCase().includes("/api/"));
  let h = UIx.head("HCN Radio", "Stream setup", `<button class="btn primary" data-act="discover" ${R.discovering ? "disabled" : ""}>${R.discovering ? '<span class="spin"></span> Scanning…' : "⟳ Auto-detect streams"}</button>`);
  h += `<div class="panel"><div class="panel-title">Station stream links</div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Station</th><th>Stream URL</th><th>Using</th><th></th></tr></thead><tbody>
    ${STATIONS.map(s => `<tr><td style="white-space:nowrap"><b style="color:${s.color}">${s.freq}</b> ${esc(s.name)}</td><td style="width:70%"><input class="inp" style="width:100%" placeholder="${esc(defaultUrl(s.id))}" value="${esc(cfg.urls[s.id] || "")}" data-url="${s.id}" data-fkey="url-${s.id}"></td><td><span class="tag ${cfg.urls[s.id] ? "acc" : "good"}">${sourceOf(s.id)}</span></td>
      <td style="white-space:nowrap"><button class="btn sm" data-play="${s.id}">▶ Test</button> <button class="btn sm ghost" data-clear="${s.id}" ${cfg.urls[s.id] ? "" : "disabled"}>Reset</button></td></tr>`).join("")}
    </tbody></table></div>
    <p class="hint mt">Leave a field empty to use HCN's default stream. Reset goes back to the default. ${UIx.help("To find a link yourself: open hcnradio.com in Edge or Chrome, press F12, open the Network tab, filter by Media, and start a station. Copy the request URL that appears and paste it here.")}</p></div>`;
  if (R.discovered) h += `<div class="panel mt"><div class="panel-title">Auto-detect results · scanned ${R.discovered.scanned} file${R.discovered.scanned === 1 ? "" : "s"}</div>
    ${cands.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Possible stream</th><th>Use for</th></tr></thead><tbody>${cands.map((c,i) => `<tr><td class="mono" style="font-size:12px;word-break:break-all">${esc(c.url)}</td><td><select class="inp" data-assign="${i}"><option value="">—</option>${STATIONS.map(s => `<option value="${s.id}" ${cfg.urls[s.id] === c.url ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>`
      : `<div class="note-box info">No extra stream links found in HCN's public pages${R.discovered.errors?.length ? " (" + esc(R.discovered.errors[0]) + ")" : ""}. Stations keep using the default HCN streams.</div>`}</div>`;
  return h;
}
function viewAbout(){
  return UIx.head("HCN Radio", "Data Source") + `<div class="two-col"><div class="panel"><div class="panel-title">HCN Radio</div>
    <p class="hint" style="margin-top:0">HCN Radio is a free, fan-made network for the Star Citizen universe, run by HLN Corp. Streams come from HCN's server unless you set your own under Stream setup. Station art: hcnradio.com.</p>
    <p class="hint">Music keeps playing in other apps. The bar at the bottom controls it.</p>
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
  nav: () => [["Listen"], ["stations","◉","Stations", STATIONS.length], ["signal","≋","Signal", modeLabel(cfg.signal.mode)], ["App"], ["setup","⚙","Stream setup", Object.keys(cfg.urls).length ? Object.keys(cfg.urls).length + " custom" : ""], ["About"], ["about","ⓘ","Data Source"]],
  render: () => ({stations:viewStations, signal:viewSignal, setup:viewSetup, about:viewAbout}[UI.view] || viewStations)(),
  after: () => { if (UI.view === "signal") updateSignalPanel(); },
  onClick, onChange,
  badge: () => R.cur && R.state === "playing" ? "on air" : "",
  sideFoot: () => R.cur ? `NOW TUNED<br>${esc(BY[R.cur].name)} · ${BY[R.cur].freq}` : "HCN · STANTON · PYRO · NYX",
});
})();

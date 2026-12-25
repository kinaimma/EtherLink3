"use strict";
/* Start-up animation: a cold start of the ship's computer.
   Left: Ether Link's own terminal running its power-on self test (real values: build, screen, game data, modules).
   Right: a cockpit display booting with the manufacturer's HUD profile. The colours are the game's own:
   each maker's BuildingBlocks_Style HUD record (S_ANVL_HUD, S_DRAK_HUD, ...) read from Game2.dcb
   (probe/mfr_ui_colors.json). A hologram of one of that maker's ships (our own renders) scans in.
   The emblems are original geometric marks, not the makers' logos.
   Click or any key skips it. */
const Boot = (() => {
  const MAKERS = [
    {id:"aegis",    name:"Aegis Dynamics",        c:"#7fa8d6", c2:"#e2f0ff", bg:"#050c16", shape:"shield",  inner:"cross",    ticks:8,  fx:"radar",   sub:"Military flight systems",          sys:["Threat assessment", "Targeting array", "Countermeasures"], ok:"ARMED", hud:"S_AEGS_HUD", pal:"6cb8c7 00ff00 fffd6c db193b 63f6ff 00646d ddf0f4 63f6ff 253d42 1a1a1a", ships:"AEGS"},
    {id:"anvil",    name:"Anvil Aerospace",       c:"#9fc26a", c2:"#eaf7d4", bg:"#080d04", shape:"hex",     inner:"chevrons", ticks:6,  fx:"hud",     sub:"Combat-rated avionics",            sys:["Weapon hardpoints", "Armour plating", "Gimbal servos"], ok:"GREEN", hud:"S_ANVL_HUD", pal:"36ffd0 76d96e ffea53 fa1b1f 5ca9de aaabd6 86e3fc bae1e7 132d44 08111c", ships:"ANVL"},
    {id:"argo",     name:"ARGO Astronautics",     c:"#ffc21a", c2:"#fff1c2", bg:"#110d02", shape:"sqr",     inner:"crate",    ticks:4,  fx:"hazard",  sub:"Logistics & industrial control",   sys:["Cargo grid", "Tractor assembly", "Load balancing"], hud:"S_ARGO_HUD", pal:"f16604 59ff65 ffd726 db3432 887d1c adffae c0dec2 b9ffad 21292b 181b1b", ships:"ARGO"},
    {id:"cnou",     name:"Consolidated Outland",  c:"#7fe6ff", c2:"#f2fdff", bg:"#061216", shape:"circ",    inner:"hover",    ticks:0,  fx:"hover",   sub:"Clean-drive flight computer",      sys:["Anti-grav landing gear", "Battery matrix", "Autopilot assist"], hud:"S_CNOU_HUD", pal:"ebfafb 4fb12e fed352 ed3132 dbf73d 109992 efefef b8fcff 252d31 080919", ships:"CNOU"},
    {id:"crusader", name:"Crusader Industries",   c:"#78bcff", c2:"#e6f4ff", bg:"#04101c", shape:"circ",    inner:"horizon",  ticks:12, fx:"pfd",     sub:"Avionics suite · civil & military", sys:["Attitude indicator", "Passenger systems", "Approach guidance"], hud:"S_CRUS_HUD", pal:"0084dd 51b267 fee752 ce2127 0be3f9 266ab2 d3deea 80bbff 373a3d 000657", ships:"CRUS"},
    {id:"drake",    name:"Drake Interplanetary",  c:"#ff9a2e", c2:"#ffe0b8", bg:"#120902", shape:"hex",     inner:"claw",     ticks:6,  fx:"grunge",  sub:"Systems mostly nominal",           sys:["Bypass relays", "Salvaged firmware", "Hull plating, probably"], hud:"S_DRAK_HUD", pal:"ff9e39 cfd300 ff9e39 fd3326 f3504d de5803 ffffe0 ff7700 140d05 261b0a", ships:"DRAK"},
    {id:"esperia",  name:"Esperia",               c:"#ff3b52", c2:"#ffd3d9", bg:"#150307", shape:"tri",     inner:"eye",      ticks:3,  fx:"cloak",   sub:"Restored alien flight core",       sys:["Stealth envelope", "Hull resonance", "Dropship bay"], hud:"S_ESPR_HUD", pal:"f70c2d 52b187 fee752 ce2127 788ca7 788ca7 fffefd 788ca7 2b3135 0f1014", ships:"ESPR"},
    {id:"kruger",   name:"Kruger Intergalactic",  c:"#ff6a3d", c2:"#ffffff", bg:"#0d0d10", shape:"dia",     inner:"speed",    ticks:4,  fx:"chrome",  sub:"Performance avionics",             sys:["Thruster sync", "Afterburner tuning", "Pilot telemetry"], hud:"S_KRIG_HUD", pal:"dddbb7 51b267 fee752 ce2127 48e4ac dddbb7 48e4ac 9dbe98 1e261e 161f19", ships:"KRIG"},
    {id:"misc",     name:"MISC",                  c:"#a9bfcc", c2:"#eef6fb", bg:"#0a0f13", shape:"capsule", inner:"rings",    ticks:8,  fx:"steel",   sub:"Industrial starflight systems",    sys:["Freight modules", "Mining rig interlock", "Reactor balance"], hud:"S_MISC_HUD", pal:"c2a957 40e031 ffe100 ff0049 00d7c8 008b81 fffefd 00ffee 281b16 1b1a17", ships:"MISC"},
    {id:"origin",   name:"Origin Jumpworks",      c:"#e9dcc0", c2:"#ffffff", bg:"#0d0c0a", shape:"circ",    inner:"orbit",    ticks:0,  fx:"luxury",  sub:"Elegance, engaged",                sys:["Cabin climate", "Ambient lighting", "Concierge services"], hud:"S_ORIG_HUD", pal:"77a9f4 78c263 e0e675 ea7b61 78b0de 4f72ee fffefd 77a9f4 202020 172232", ships:"ORIG"},
    {id:"aopoa",    name:"Aopoa",                 c:"#c8f04a", c2:"#f6ffd6", bg:"#0a1203", shape:"leaf",    inner:"petals",   ticks:5,  fx:"bio",     sub:"Translated Xi'an interface",       sys:["Field harmonics", "Bio-lattice", "Drive resonance"], hud:"S_XNAA_HUD", pal:"2b92cc 27a84a e7ab22 be2626 a0d223 a0d223 f9faf7 819b34 0e3649 111f19", ships:"XNAA XIAN"},
    {id:"gatac",    name:"Gatac Manufacture",     c:"#b36bff", c2:"#f0e2ff", bg:"#0c0418", shape:"hex",     inner:"facet",    ticks:6,  fx:"crystal", sub:"Translated Banu interface",        sys:["Trade ledger", "Crystal lattice", "Drive harmonics"], hud:"S_GAMA_HUD", pal:"a56dfd 52b167 fee752 ce2127 71def7 751ffb fffefd a56dfd 331e53 110d24", ships:"GAMA"},
    {id:"rsi",      name:"Roberts Space Industries", c:"#8fc4ff", c2:"#f2f8ff", bg:"#050b18", shape:"delta", inner:"chev2",   ticks:0,  fx:"wedge",   sub:"Standard flight operating system", sys:["Avionics core", "Flight controller", "Ship registry"], hud:"S_RSI_HUD_2025", pal:"aba7d5 00b462 ffe856 ff3535 ff9300 b8d3ef fffefd 374047 233261 040a0b", ships:"RSI"},
    {id:"mirai",    name:"Mirai",                 c:"#4488ea", c2:"#fffefd", bg:"#0e0e2e", shape:"dia",     inner:"speed",    ticks:4,  fx:"chrome",  sub:"Racing-bred flight systems",        sys:["Pulse drive", "Grav-lev trim", "Pilot assist"], voice:"kruger", hud:"S_MIRAI_HUD", pal:"4488ea 52b167 fee752 ce2127 20edf8 c9005b fffefd f83c6d 262c56 0e0e2e", ships:"MRAI"},
    {id:"tumbril",  name:"Tumbril Land Systems",  c:"#ee4925", c2:"#fffefd", bg:"#0e0909", shape:"hex",     inner:"chevrons", ticks:6,  fx:"hud",     sub:"Ground combat vehicle systems",    sys:["Drive train", "Turret traverse", "Suspension"], voice:"anvil", hud:"S_TMBL_HUD", pal:"ee4925 34a85e eabc31 db0035 13b4e3 13b4e3 fffefd 13b4e3 2d424b 0e0909", ships:"TMBL"},
    {id:"greycat",  name:"Greycat Industrial",    c:"#93caa0", c2:"#fffefd", bg:"#120d1b", shape:"sqr",     inner:"bars",     ticks:4,  fx:"steel",   sub:"Industrial utility control",       sys:["Tool arm", "Traction control", "Battery pack"], voice:"argo", hud:"S_GRIN_HUD", pal:"93caa0 52b167 fee752 f93838 fcf19e fcb632 fffefd 593f24 302f21 120d1b", ships:"GRIN"},
    {id:"banu",     name:"Banu",                  c:"#ff4300", c2:"#ffffc9", bg:"#11090f", shape:"hex",     inner:"facet",    ticks:6,  fx:"crystal", sub:"Souli-pattern flight core",        sys:["Hull lattice", "Trade beacon", "Drive harmonics"], voice:"gatac", hud:"S_BANU_HUD", pal:"ff4300 21ab64 fecf21 d31f5c eef73d eef73d ffffc9 f3fc68 48170c 11090f", ships:"BANU"},
  ];
  const COMMON = ["Power plant", "Coolant loop", "Shield emitters", "Quantum drive", "Comms array", "Radar"];
  const GROUPS = ["PWR", "WPN", "THR", "SHLD", "COOL"];

  function pref(){ try { return Object.assign({mode:"random", sound:true}, JSON.parse(localStorage.getItem("el.boot") || "{}")); } catch(e){ return {mode:"random", sound:true}; } }
  function setPref(p){ try { localStorage.setItem("el.boot", JSON.stringify(Object.assign(pref(), p))); } catch(e){} }

  /* ---------- original emblem: outer shape + inner pattern + ticks ---------- */
  function poly(n, r, rot, cx = 100, cy = 100){
    const pts = []; for (let i = 0; i < n; i++){ const a = (rot + i * 360 / n) * Math.PI / 180; pts.push((cx + r * Math.cos(a)).toFixed(1) + "," + (cy + r * Math.sin(a)).toFixed(1)); }
    return pts.join(" ");
  }
  function outer(shape, r, cls){
    const L = `class="${cls}" pathLength="1"`, k = r / 80;
    switch (shape){
      case "oct": return `<polygon ${L} points="${poly(8, r, 22.5)}"/>`;
      case "hex": return `<polygon ${L} points="${poly(6, r, 30)}"/>`;
      case "dia": return `<polygon ${L} points="${poly(4, r * 1.08, 0)}"/>`;
      case "tri": return `<polygon ${L} points="${poly(3, r * 1.1, 90)}"/>`;
      case "sqr": { const s = r * 1.55, o = 100 - s / 2; return `<rect ${L} x="${o}" y="${o}" width="${s}" height="${s}" rx="${r * 0.18}"/>`; }
      case "shield": return `<path ${L} d="M${100 - 70 * k} ${100 - 70 * k}H${100 + 70 * k}V${100 + 5 * k}Q${100 + 66 * k} ${100 + 58 * k} 100 ${100 + 84 * k}Q${100 - 66 * k} ${100 + 58 * k} ${100 - 70 * k} ${100 + 5 * k}Z"/>`;
      case "capsule": { const w = 150 * k, h = 70 * k; return `<rect ${L} x="${100 - w / 2}" y="${100 - h / 2}" width="${w}" height="${h}" rx="${h / 2}"/>`; }
      case "delta": return `<path ${L} d="M${100 - 92 * k} ${100 - 46 * k}L${100 + 92 * k} ${100 - 46 * k}L100 ${100 + 74 * k}Z"/>`;
      case "leaf": return `<path ${L} d="M100 ${100 - 82 * k}C${100 + 70 * k} ${100 - 40 * k} ${100 + 70 * k} ${100 + 40 * k} 100 ${100 + 82 * k}C${100 - 70 * k} ${100 + 40 * k} ${100 - 70 * k} ${100 - 40 * k} 100 ${100 - 82 * k}Z"/>`;
      default: return `<circle ${L} cx="100" cy="100" r="${r}"/>`;
    }
  }
  function inner(kind){
    const L = `class="bl" pathLength="1"`;
    switch (kind){
      case "cross": return `<path ${L} d="M100 48V84M100 116V150M50 100H84M116 100H150"/><circle ${L} cx="100" cy="100" r="13"/>`;
      case "chevrons": return [0, 1, 2].map(i => `<path ${L} d="M62 ${118 - i * 20}L100 ${96 - i * 20}L138 ${118 - i * 20}"/>`).join("");
      case "crate": return `<rect ${L} x="64" y="64" width="72" height="72"/><path ${L} d="M64 88H136M64 112H136M88 64V136M112 64V136"/>`;
      case "hover": return `<path ${L} d="M100 52L84 100H100L92 140L118 92H102L110 52Z"/><ellipse class="bl bh" pathLength="1" cx="100" cy="160" rx="40" ry="6"/><ellipse class="bl bh" pathLength="1" cx="100" cy="172" rx="26" ry="4"/>`;
      case "horizon": return `<path ${L} d="M30 104H170"/><path ${L} d="M70 100H90L100 110L110 100H130"/><path ${L} d="M86 80H114M90 60H110M86 128H114"/>`;
      case "claw": return [0, 1, 2].map(i => `<path ${L} d="M${70 + i * 20} 58L${84 + i * 20} 142"/>`).join("");
      case "eye": return `<path ${L} d="M48 100Q100 58 152 100Q100 142 48 100Z"/><circle ${L} cx="100" cy="100" r="14"/><circle class="bf" cx="100" cy="100" r="5"/>`;
      case "speed": return `<path ${L} d="M54 84H140M66 100H150M54 116H140"/>`;
      case "rings": return `<path ${L} d="M70 66V134M100 66V134M130 66V134"/><circle class="bf" cx="40" cy="100" r="6"/>`;
      case "orbit": return `<ellipse ${L} cx="100" cy="100" rx="58" ry="22" transform="rotate(-18 100 100)"/><circle ${L} cx="100" cy="100" r="16"/><circle class="bf" cx="152" cy="84" r="4"/>`;
      case "petals": return [0, 1, 2, 3, 4].map(i => `<path ${L} d="M100 100Q${100 + 34 * Math.cos((i * 72 - 60) * Math.PI / 180)} ${100 + 34 * Math.sin((i * 72 - 60) * Math.PI / 180)} ${100 + 44 * Math.cos((i * 72 - 90) * Math.PI / 180)} ${100 + 44 * Math.sin((i * 72 - 90) * Math.PI / 180)}"/>`).join("") + `<circle class="bf" cx="100" cy="100" r="7"/>`;
      case "facet": return `<polygon ${L} points="${poly(3, 48, -90)}"/><polygon ${L} points="${poly(3, 48, 90)}"/><circle class="bf" cx="100" cy="100" r="6"/>`;
      case "chev2": return `<path ${L} d="M58 66L100 104L142 66"/><path ${L} d="M74 84L100 108L126 84"/>`;
      case "bars": return [0, 1, 2, 3].map(i => { const h = 26 + i * 12; return `<rect ${L} x="${66 + i * 19}" y="${132 - h}" width="11" height="${h}"/>`; }).join("") + `<path ${L} d="M60 142H140"/>`;
      case "conc": return `<circle ${L} cx="100" cy="100" r="48"/><circle ${L} cx="100" cy="100" r="28"/><circle class="bf" cx="100" cy="100" r="9"/>`;
      default: return `<circle ${L} cx="100" cy="100" r="20"/>`;
    }
  }
  function emblem(m){
    const ticks = Array.from({length: m.ticks}, (_, i) => { const a = (i * 360 / m.ticks - 90) * Math.PI / 180; const p = r => (100 + r * Math.cos(a)).toFixed(1) + " " + (100 + r * Math.sin(a)).toFixed(1); return `<path class="bl" pathLength="1" d="M${p(90)}L${p(98)}"/>`; }).join("");
    return `<svg viewBox="0 0 200 200" aria-hidden="true">${outer(m.shape, 80, "bo")}${outer(m.shape, 68, "bl")}${inner(m.inner)}${ticks}</svg>`;
  }
  /* extra layers for each maker's screen effect */
  function fxLayer(m){
    const rnd = (a, b) => (a + Math.random() * (b - a)).toFixed(1);
    switch (m.fx){
      case "radar": return `<div class="fx-rings"></div><div class="fx-arm"></div>${Array.from({length: 6}, (_, i) => `<i class="fx-blip" style="left:${rnd(22, 78)}%;top:${rnd(18, 82)}%;animation-delay:${(0.8 + i * 0.37).toFixed(2)}s"></i>`).join("")}`;
      case "hud": return `<div class="fx-corner c-tl"></div><div class="fx-corner c-tr"></div><div class="fx-corner c-bl"></div><div class="fx-corner c-br"></div><div class="fx-ladder l"></div><div class="fx-ladder r"></div>`;
      case "hazard": return `<div class="fx-crates">${"<i></i>".repeat(24)}</div>`;
      case "hover": return `<div class="fx-arc"></div><div class="fx-arc b"></div>`;
      case "pfd": return `<div class="fx-horizon"><div class="sky"></div><div class="gnd"></div></div><div class="fx-tape">${Array.from({length: 13}, (_, i) => `<span>${String((i * 30) % 360).padStart(3, "0")}</span>`).join("")}</div>`;
      case "grunge": return `<div class="fx-noise"></div><div class="fx-scratch"></div>`;
      case "cloak": return `<div class="fx-pulse"></div><div class="fx-pulse d2"></div><div class="fx-pulse d3"></div>`;
      case "chrome": return `<div class="fx-speed"></div><div class="fx-speed s2"></div>`;
      case "steel": return `<div class="fx-brush"></div><div class="fx-rivets"></div>`;
      case "luxury": return `<div class="fx-gold l"></div><div class="fx-gold r"></div>${Array.from({length: 14}, () => `<i class="fx-spark" style="left:${rnd(10, 90)}%;top:${rnd(10, 90)}%;animation-delay:${rnd(0.6, 3)}s"></i>`).join("")}`;
      case "bio": return Array.from({length: 22}, () => `<i class="fx-spore" style="left:${rnd(5, 95)}%;animation-delay:${rnd(0, 2.6)}s;animation-duration:${rnd(2.6, 4.6)}s"></i>`).join("");
      case "crystal": return `<div class="fx-facets"></div><div class="fx-facets f2"></div>`;
      case "wedge": return `<div class="fx-wing l"></div><div class="fx-wing r"></div>`;
      default: return "";
    }
  }

  /* ---------- sound: a small synth with a voice for each maker ---------- */
  function sfx(id){
    let ctx = null, master = null, echo = null;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = 0.55; master.connect(ctx.destination);
      // a feedback delay for pings and alien tones
      echo = ctx.createDelay(1); echo.delayTime.value = 0.23; const fb = ctx.createGain(); fb.gain.value = 0.38; const wet = ctx.createGain(); wet.gain.value = 0.5;
      echo.connect(fb); fb.connect(echo); echo.connect(wet); wet.connect(master);
      ctx.resume?.()?.catch?.(() => {});   // closed before it could start (a quick skip): not an error
    } catch(e){ return null; }
    const ok = () => ctx && ctx.state === "running";
    const env = (g, t, vol, atk, dur) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + atk); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); };
    // tone(type, from Hz, to Hz, seconds, volume, delay, {lp:[from,to], hp, bp, q, atk, echo, vib:[rate,depth]})
    const tone = (type, f0, f1, dur, vol, delay = 0, o = {}) => {
      if (!ok()) return;
      const t = ctx.currentTime + delay, osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = type; osc.frequency.setValueAtTime(f0, t); if (f1) osc.frequency.exponentialRampToValueAtTime(f1, t + dur * (o.glide || 1));
      if (o.vib){ const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = o.vib[0]; lg.gain.value = o.vib[1]; l.connect(lg); lg.connect(osc.frequency); l.start(t); l.stop(t + dur + 0.1); }
      let node = osc;
      for (const [kind, v] of [["lowpass", o.lp], ["highpass", o.hp], ["bandpass", o.bp]]) if (v){ const f = ctx.createBiquadFilter(); f.type = kind; f.Q.value = o.q || 0.8; const a = Array.isArray(v) ? v : [v, v]; f.frequency.setValueAtTime(a[0], t); f.frequency.exponentialRampToValueAtTime(a[1], t + dur); node.connect(f); node = f; }
      env(g, t, vol, o.atk ?? Math.min(0.06, dur / 4), dur);
      node.connect(g); g.connect(master); if (o.echo) g.connect(echo);
      osc.start(t); osc.stop(t + dur + 0.05);
    };
    let nbuf = null;
    const noise = (dur, vol, delay = 0, o = {}) => {
      if (!ok()) return;
      if (!nbuf){ nbuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate); const d = nbuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
      const t = ctx.currentTime + delay, src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = nbuf;
      let node = src;
      for (const [kind, v] of [["lowpass", o.lp], ["highpass", o.hp], ["bandpass", o.bp]]) if (v){ const f = ctx.createBiquadFilter(); f.type = kind; f.Q.value = o.q || 0.8; const a = Array.isArray(v) ? v : [v, v]; f.frequency.setValueAtTime(a[0], t); f.frequency.exponentialRampToValueAtTime(a[1], t + dur); node.connect(f); node = f; }
      env(g, t, vol, o.atk ?? 0.01, dur);
      node.connect(g); g.connect(master); if (o.echo) g.connect(echo);
      src.start(t); src.stop(t + dur + 0.05);
    };
    // FM bell / warble
    const fm = (fc, fmod, index, dur, vol, delay = 0, o = {}) => {
      if (!ok()) return;
      const t = ctx.currentTime + delay, c = ctx.createOscillator(), m = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
      c.frequency.value = fc; m.frequency.value = fmod; mg.gain.setValueAtTime(index, t); mg.gain.exponentialRampToValueAtTime(Math.max(1, index * (o.decay ?? 0.1)), t + dur);
      m.connect(mg); mg.connect(c.frequency); env(g, t, vol, o.atk ?? 0.01, dur); c.connect(g); g.connect(master); if (o.echo) g.connect(echo);
      c.start(t); m.start(t); c.stop(t + dur + 0.05); m.stop(t + dur + 0.05);
    };
    const pick = a => a[Math.floor(Math.random() * a.length)];
    const V = {
      aegis: {start(){ tone("sawtooth", 40, 70, 1.5, 0.05, 0, {lp: [120, 600]}); tone("sine", 55, 82, 1.5, 0.05); tone("sine", 1480, null, 0.12, 0.05, 0.75, {echo: 1}); },
        tick(i){ tone("square", 1250, null, 0.035, 0.018, 0, {lp: 3000}); },
        ready(){ tone("sine", 880, null, 0.16, 0.05); tone("sine", 1320, null, 0.32, 0.05, 0.16); tone("sine", 1480, null, 0.1, 0.03, 0.55, {echo: 1}); }},
      anvil: {start(){ noise(0.18, 0.12, 0, {lp: 280}); tone("sawtooth", 70, 230, 0.9, 0.04, 0.1, {bp: [300, 900], q: 2}); noise(0.14, 0.09, 1.05, {lp: 240}); },
        tick(i){ tone("square", 620, null, 0.03, 0.02, 0, {lp: 2000}); tone("square", 620, null, 0.03, 0.02, 0.07, {lp: 2000}); },
        ready(){ noise(0.2, 0.12, 0, {lp: 220}); tone("sawtooth", 110, null, 0.9, 0.045, 0.02, {lp: [1600, 300]}); tone("sawtooth", 165, null, 0.9, 0.035, 0.02, {lp: [1600, 300]}); }},
      argo: {start(){ noise(1.0, 0.06, 0, {hp: [3000, 1200], atk: 0.02}); tone("sine", 58, 60, 1.6, 0.06); tone("sawtooth", 60, 62, 1.6, 0.015, 0, {lp: 200}); },
        tick(i){ tone("square", 1000, null, 0.1, 0.022, 0, {lp: 2400, atk: 0.005}); },
        ready(){ for (let i = 0; i < 3; i++) tone("square", 1000, null, 0.16, 0.03, i * 0.3, {lp: 2400, atk: 0.005}); noise(0.45, 0.07, 1.0, {hp: 2500}); }},
      cnou: {start(){ tone("sine", 180, 1300, 1.2, 0.04, 0, {atk: 0.3}); noise(1.1, 0.025, 0, {bp: [400, 6000], q: 3, atk: 0.4}); tone("sine", 2400, 2600, 1.4, 0.008, 0.4, {vib: [9, 30]}); },
        tick(i){ tone("sine", 1500 + (i % 2) * 300, null, 0.08, 0.02, 0, {vib: [30, 20]}); },
        ready(){ [523.3, 659.3, 784, 1046.5].forEach((f, i) => tone("sine", f, null, 1.6, 0.03, i * 0.04, {atk: 0.25})); }},
      crusader: {start(){ tone("sine", 380, 820, 1.2, 0.035, 0, {atk: 0.2}); noise(1.5, 0.03, 0, {lp: [300, 1200], atk: 0.5}); },
        tick(i){ noise(0.02, 0.05, 0, {hp: 4000}); },
        ready(){ tone("sine", 1046.5, null, 1.1, 0.06, 0, {atk: 0.005}); tone("sine", 784, null, 1.4, 0.06, 0.42, {atk: 0.005}); }},
      drake: {start(){ for (let i = 0; i < 7; i++) tone("square", 48 + Math.random() * 14, null, 0.08 + Math.random() * 0.08, 0.04, i * 0.13 + Math.random() * 0.05, {lp: 400}); noise(0.6, 0.05, 0.05, {bp: [800, 300], q: 1}); tone("sawtooth", 50, 95, 0.7, 0.05, 1.0, {lp: [200, 700]}); },
        tick(i){ tone("square", pick([300, 360, 420, 510]), null, 0.05, 0.022, 0, {lp: 1800}); if (Math.random() < 0.3) noise(0.04, 0.05, 0.02, {hp: 2000}); },
        glitch(){ noise(0.16, 0.1, 0, {bp: 1200, q: 2}); tone("square", 140, 50, 0.14, 0.03); },
        ready(){ noise(0.1, 0.1, 0, {lp: 300}); tone("triangle", 600, null, 0.9, 0.04, 0.05); tone("triangle", 637, null, 0.9, 0.03, 0.05); }},
      esperia: {start(){ tone("sine", 160, 880, 1.6, 0.04, 0, {echo: 1, vib: [37, 120], atk: 0.4}); tone("sine", 55, 50, 1.8, 0.05, 0, {atk: 0.6}); },
        tick(i){ tone("sine", 2000 + Math.random() * 500, null, 0.09, 0.015, 0, {echo: 1}); },
        ready(){ [440, 466.2, 698.5].forEach((f, i) => tone("sine", f, null, 1.8, 0.03, i * 0.06, {atk: 0.3, vib: [5, 6], echo: 1})); }},
      kruger: {start(){ tone("sawtooth", 55, 230, 0.7, 0.05, 0, {lp: [400, 2200], vib: [22, 6]}); tone("sawtooth", 230, 140, 0.5, 0.04, 0.7, {lp: [2200, 800], vib: [22, 5]}); tone("sine", 700, 2600, 1.1, 0.015, 0.1); },
        tick(i){ tone("triangle", 1600 + i * 40, null, 0.05, 0.02); },
        ready(){ [1318.5, 1568, 2093].forEach((f, i) => tone("triangle", f, null, 0.5, 0.03, i * 0.07)); tone("sawtooth", 120, 260, 0.3, 0.04, 0, {lp: [800, 2600]}); }},
      misc: {start(){ tone("sine", 50, null, 1.8, 0.05, 0, {atk: 0.4}); tone("sine", 100, null, 1.8, 0.025, 0, {atk: 0.4}); [520, 1428, 2560].forEach((f, i) => tone("sine", f, null, 1.2, 0.03 / (i + 1), 0.6)); },
        tick(i){ tone("sine", 700, 520, 0.08, 0.03); },
        ready(){ [520, 1428, 2560].forEach((f, i) => { tone("sine", f, null, 1.4, 0.035 / (i + 1)); tone("sine", f * 1.26, null, 1.4, 0.02 / (i + 1), 0.22); }); }},
      origin: {start(){ tone("triangle", 261.6, null, 2.0, 0.025, 0, {lp: [400, 1800], atk: 0.8}); tone("sine", 392, null, 2.0, 0.02, 0.2, {atk: 0.8}); },
        tick(i){ tone("sine", 1760 + (i % 3) * 220, null, 0.25, 0.008, 0, {echo: 1}); },
        ready(){ [523.3, 659.3, 784, 987.8, 1318.5].forEach((f, i) => tone(i % 2 ? "triangle" : "sine", f, null, 2.2, 0.03, i * 0.11, {echo: 1, atk: 0.02})); }},
      aopoa: {start(){ fm(300, 7, 60, 1.6, 0.04, 0, {atk: 0.3, decay: 0.6}); tone("sine", 90, 120, 1.6, 0.04, 0, {atk: 0.5}); },
        tick(i){ tone("sine", 1800, 900, 0.09, 0.02); },
        ready(){ fm(880, 1230, 900, 1.8, 0.045, 0, {echo: 1}); fm(1320, 1845, 700, 1.6, 0.025, 0.12, {echo: 1}); }},
      gatac: {start(){ tone("sine", 70, null, 2.0, 0.05, 0, {atk: 0.6, vib: [0.8, 3]}); tone("sine", 105, null, 2.0, 0.03, 0, {atk: 0.6, vib: [1.1, 3]}); tone("sine", 2900, null, 0.2, 0.015, 0.8, {echo: 1}); },
        tick(i){ tone("sine", 2600 + Math.random() * 700, null, 0.12, 0.014, 0, {echo: 1}); },
        ready(){ [2637, 3136, 3520, 4186].forEach((f, i) => tone("sine", f, null, 0.8, 0.012, i * 0.05, {echo: 1})); tone("sine", 70, null, 1.6, 0.05, 0, {atk: 0.1}); }},
      rsi: {start(){ [130.8, 196, 261.6].forEach(f => tone("sawtooth", f, null, 1.7, 0.022, 0, {lp: [250, 3200], atk: 0.5})); },
        tick(i){ tone("sine", 1000, null, 0.05, 0.02); },
        ready(){ tone("triangle", 523.3, null, 0.18, 0.04); tone("triangle", 784, null, 0.18, 0.04, 0.12); [523.3, 659.3, 784, 1046.5].forEach(f => tone("sawtooth", f, null, 1.3, 0.014, 0.24, {lp: [3000, 800]})); }},
    };
    const v = V[id] || V.rsi;
    return {start: v.start, tick: v.tick, ready: v.ready, glitch: v.glitch || (() => noise(0.1, 0.06, 0, {bp: 1000})),
      // shared by every maker: the tube warming up, terminal key clicks and the hologram projector
      crt(){ noise(0.22, 0.09, 0, {lp: [900, 160]}); tone("sine", 62, 38, 0.4, 0.07); tone("sine", 15600, null, 1.4, 0.004, 0.05, {atk: 0.3}); },
      key(){ noise(0.012, 0.035, 0, {hp: 2600}); if (Math.random() < 0.5) noise(0.01, 0.02, 0.03, {hp: 3400}); },
      holo(){ tone("sine", 420, 1700, 0.9, 0.018, 0, {atk: 0.15, vib: [14, 18]}); noise(0.9, 0.018, 0, {bp: [500, 4200], q: 4, atk: 0.2}); },
      close(){ setTimeout(() => ctx?.close().catch(() => {}), 2400); }};
  }

  /* ---------- the sequence ---------- */
  const hx = h => "#" + h;
  // boot.js runs before core.js (and its esc): its own escape for text from the cache build
  const hesc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
  // a ship of this maker: its 3/4 picture from the game cache (drawn by the cache build from the current game files,
  // like Shipyard's), any of the maker's ships that has one. Before the first cache build there are none: no hologram
  // then, rather than the pictures that shipped with the app (2.4.1's renders, some broken). Resolves to null.
  const PFX = {AEGS: "aegis", ANVL: "anvil", ARGO: "argo", CNOU: "cnou", CRUS: "crusader", DRAK: "drake", ESPR: "esperia", KRIG: "kruger",
    MISC: "misc", ORIG: "origin", XNAA: "aopoa", XIAN: "aopoa", GAMA: "gatac", RSI: "rsi", MRAI: "mirai", TMBL: "tumbril", GRIN: "greycat", BANU: "banu"};
  let shipList = null;
  function pickShip(m){
    const tok = new URLSearchParams(location.search).get("t");
    if (!tok) return Promise.resolve(null);
    const api = n => `/api/m3d?t=${encodeURIComponent(tok)}&n=${encodeURIComponent(n)}`;
    shipList = shipList || fetch(api("item/ships.json.gz")).then(r => r.ok ? r.json() : []).catch(() => []);
    const load = src => new Promise(res => { const img = new Image(); img.onload = () => res(true); img.onerror = () => res(false); img.src = src; });
    // ships whose picture loaded on an earlier boot come first (no list or misses to wait for); then a few at a time
    let good = {};
    try { good = JSON.parse(localStorage.getItem("el.bootPics") || "{}") || {}; } catch(e){}
    const remember = s => { try { const k = good[m.id] = (good[m.id] || []).filter(x => x.id !== s.id); k.unshift({id: s.id, name: s.name});
      good[m.id] = k.slice(0, 12); localStorage.setItem("el.bootPics", JSON.stringify(good)); } catch(e){} };
    const tryOne = async s => { const src = api(`tex/ship.${s.id}.34.webp`); return await load(src) ? {id: s.id, name: s.name || s.id, src} : null; };
    const tryBatch = async cands => { for (let i = 0; i < cands.length; i += 3){
      const got = (await Promise.all(cands.slice(i, i + 3).map(tryOne))).find(Boolean); if (got) return got; } return null; };
    const known = (good[m.id] || []).slice().sort(() => Math.random() - 0.5);
    const pick = (async () => {
      let got = known.length ? await tryOne(known[0]) : null;
      if (!got){
        const list = await shipList;
        const mine = (Array.isArray(list) ? list : []).filter(x => PFX[String(x.id || "").split("_")[0].toUpperCase()] === m.id)
          .sort(() => Math.random() - 0.5).slice(0, 9);
        got = await tryBatch(mine);
      }
      if (got){ remember(got); return got; }
      // no pictures yet (the first cache build, or a new Ether Link redrawing them all): the hologram straight from one
      // of the maker's cached models (KinaImma 12-20: "it never showed ships")
      const list = await shipList;
      const mine = (Array.isArray(list) ? list : []).filter(x => PFX[String(x.id || "").split("_")[0].toUpperCase()] === m.id).sort(() => Math.random() - 0.5);
      if (!mine.length) return null;
      const v = await import("/js/m3d/viewer.js").catch(() => null); if (!v?.holoBig) return null;
      for (const s of mine.slice(0, 4)){ const src = await v.holoBig("ship", s.id).catch(() => null); if (src) return {id: s.id, name: s.name || s.id, src, mdl: true}; }
      return null;
    })();
    return Promise.race([pick, new Promise(res => setTimeout(() => res(null), 4200))]);
  }
  function post(m){
    const scr = `${screen.width}×${screen.height}${devicePixelRatio !== 1 ? " @" + (+devicePixelRatio.toFixed(2)) + "x" : ""}`;
    const gv = (document.getElementById("verTag")?.textContent || "").trim();
    const n = ((typeof App !== "undefined" && App)?.features || []).filter(f => !f.hidden).length;
    const desk = !!new URLSearchParams(location.search).get("t");
    return [
      ["POST · CORE " + (navigator.hardwareConcurrency || "?") + " THREADS", "OK"],
      ["DISPLAY " + scr, "OK"],
      ["LOCAL LINK " + (desk ? location.host : "BROWSER"), desk ? "UP" : "LOCAL"],
      ["GAME DATA" + (gv ? " " + gv : "") + (n ? " · " + n + " MODULES" : ""), "MOUNTED"],
      ["TELEMETRY 127.0.0.1:2942", "STANDBY"],
      ["HUD PROFILE " + m.hud, "LOADED"],
      ["HANDSHAKE " + m.name.toUpperCase(), "OK"],
    ];
  }
  const hexDump = () => Array.from({length: 46}, (_, i) => (0x7f3a00 + i * 16).toString(16).toUpperCase().padStart(8, "0") + "  " +
    Array.from({length: 8}, () => Math.floor(Math.random() * 65536).toString(16).toUpperCase().padStart(4, "0")).join(" ")).join("\n");

  function play(opts = {}){
    return new Promise(resolve => {
      const p = pref();
      const m = MAKERS.find(x => x.id === (opts.maker || (p.mode !== "random" && p.mode !== "off" ? p.mode : ""))) || MAKERS[Math.floor(Math.random() * MAKERS.length)];
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const snd = (opts.sound ?? p.sound) && !reduce ? sfx(m.voice || m.id) : null;
      const P = (m.pal || "").split(" "), col = (i, d) => P[i] ? hx(P[i]) : d;
      const el = document.createElement("div");
      el.id = "boot"; el.className = `boot fx-${m.fx} mk-${m.id}`;
      // b1 primary, b2 bright text, bacc accent, bok positive, bwarn warning, bbg background, bpan panel (the game's HUD slots)
      el.style.cssText = `--b1:${col(0, m.c)};--b2:${col(6, m.c2)};--bacc:${col(4, m.c)};--bok:${col(1, "#3ef0a0")};--bwarn:${col(2, "#ffb547")};--bcrit:${col(3, "#ff4d5e")};--bbg:${col(9, m.bg)};--bpan:${col(8, m.bg)}`;
      el.innerHTML = `<div class="b-fx">${fxLayer(m)}</div><div class="b-power"></div>
        <section class="b-term"><pre class="b-hex" aria-hidden="true">${hexDump()}</pre>
          <header><svg viewBox="0 0 64 64"><path d="M32 6 56 32 32 58 8 32Z"/><path class="f" d="M32 20 44 32 32 44 20 32Z"/></svg><b>ETHER LINK</b><span class="b-osv">OS</span><em>TERMINAL EL-04</em></header>
          <div class="b-tlog"></div><div class="b-tbar"><i></i></div></section>
        <section class="b-mfd">
          <header class="b-mhead"><span><i></i>HUD PROFILE · ${m.hud || m.id.toUpperCase()}</span><span class="b-mid">MFD 01 · COLD START</span></header>
          <div class="b-mbody">
            <div class="b-stage"><div class="b-emb">${emblem(m)}</div><div class="b-nm"><div class="b-name${m.name.length > 12 ? " long" : ""}">${m.name.toUpperCase()}</div><div class="b-sub">${m.sub}</div></div></div>
            <div class="b-holo"><div class="b-hgrid"></div><div class="b-hship"><div class="b-hfill"></div><img alt=""><div class="b-hlines"></div></div><i class="b-hscan"></i><div class="b-hcap"></div></div>
            <div class="b-log"></div>
            <div class="b-side"><div class="b-pips">${GROUPS.map(gp => `<div class="b-grp"><div class="b-segs">${"<i></i>".repeat(4)}</div><span>${gp}</span></div>`).join("")}</div>
              <div class="b-ready">${m.fx === "grunge" ? "Systems online (mostly)" : "Systems online"}</div></div>
          </div>
        </section>
        <div class="b-skip">Click or press any key to skip</div>`;
      document.body.appendChild(el);
      let done = false, cacheChecked = false;
      const timers = [];
      // (KinaImma 12-24: shorter) the whole sequence runs at 0.3× its first timings: about 1.3 s, then the 0.45 s exit
      const Q = 0.3, at = (ms, fn) => timers.push(setTimeout(() => { if (!done) fn(); }, reduce ? Math.min(ms * Q, 400) : ms * Q));
      const finish = fast => {
        if (done) return;
        // Ether Link 3: before the app opens, the ship cache build takes over this screen when it's needed
        if (!cacheChecked){ cacheChecked = true; done = true; timers.forEach(clearTimeout);
          removeEventListener("keydown", skip, true); el.removeEventListener("pointerdown", skip);
          el.querySelector(".b-skip")?.remove();
          cacheView(el, m, snd).then(hurried => { done = false; finish(fast || !!hurried); }); return; }
        done = true; timers.forEach(clearTimeout);
        el.classList.add("out"); if (fast) el.classList.add("fast");
        removeEventListener("keydown", skip, true); el.removeEventListener("pointerdown", skip);
        document.body.classList.add("el-intro"); setTimeout(() => document.body.classList.remove("el-intro"), 1600);
        dispatchEvent(new CustomEvent("el-booted", {detail: m}));
        setTimeout(() => { el.remove(); snd?.close(); resolve(m); }, fast ? 240 : 460);
      };
      const skip = e => { e?.preventDefault?.(); finish(true); };
      addEventListener("keydown", skip, true); el.addEventListener("pointerdown", skip);

      const tok = new URLSearchParams(location.search).get("t");
      if (tok) fetch("/api/info", {headers: {"X-Token": tok}}).then(r => r.json()).then(i => { if (i?.version) el.querySelector(".b-osv").textContent = "OS " + i.version; }).catch(() => {});
      // hologram: load in parallel, show it if it's ready in time
      const holo = el.querySelector(".b-holo");
      let shipReady = null;
      pickShip(m).then(s => { if (!s || done) { if (!s) el.classList.add("no-holo"); return; }
        holo.querySelector("img").src = s.src;
        holo.querySelector(".b-hship").style.setProperty("--ship", `url("${s.src}")`); holo.querySelector(".b-hship").classList.toggle("mdl", !!s.mdl);
        // as text: the name and id come from ships.json and localStorage (stress test 12-20)
        const cap = holo.querySelector(".b-hcap"), b = document.createElement("b"), sp = document.createElement("span");
        b.textContent = String(s.name || "").toUpperCase(); sp.textContent = String(s.id || ""); cap.replaceChildren(b, sp);
        shipReady = s; if (el.classList.contains("s-holo")) { el.classList.add("holo-on"); snd?.holo(); } });

      const slow = m.fx === "luxury" || m.fx === "cloak" ? 1.12 : m.fx === "chrome" ? 0.9 : 1;
      at(0, () => { el.classList.add("s-power"); snd?.crt(); });
      at(240, () => el.classList.add("s-term"));
      const tlog = el.querySelector(".b-tlog"), bar = el.querySelector(".b-tbar i"), lines = post(m);
      lines.forEach(([t, ok], i) => at(320 + i * 165, () => {
        const row = document.createElement("div"); row.className = "b-tl";
        row.innerHTML = `<span>${t}</span><i></i><b>${ok}</b>`; tlog.appendChild(row); snd?.key();
        const v = (typeof App !== "undefined" && App)?.info?.version; if (v) el.querySelector(".b-osv").textContent = "OS " + v;
        bar.style.width = Math.round((i + 1) / (lines.length + 1) * 100) + "%";
      }));
      at(560 * slow, () => { el.classList.add("s-open"); snd?.start(); });
      at(900 * slow, () => el.classList.add("s-mfd"));
      at(1150 * slow, () => el.classList.add("s-emb"));
      at(1550 * slow, () => { el.classList.add("s-name", "s-holo"); if (shipReady){ el.classList.add("holo-on"); snd?.holo(); } });
      const sys = [...m.sys, ...COMMON.slice().sort(() => Math.random() - 0.5).slice(0, 3)];
      const log = el.querySelector(".b-log");
      sys.forEach((ln, i) => at((1800 + i * 150) * slow, () => {
        const row = document.createElement("div"); row.className = "b-ln";
        const glitch = m.fx === "grunge" && i === 4;
        row.innerHTML = `<span>› ${ln.toUpperCase()}</span><i></i><b class="${glitch ? "w" : ""}">${glitch ? "RETRY… OK" : m.ok && i < m.sys.length ? m.ok : "OK"}</b>`;
        log.appendChild(row); snd?.tick(i);
        if (glitch){ el.classList.add("jolt"); snd?.glitch(); setTimeout(() => el.classList.remove("jolt"), 260); }
      }));
      const segs = el.querySelectorAll(".b-segs i");
      segs.forEach((s, i) => at((2750 + Math.floor(i / 4) * 80 + (i % 4) * 28) * slow, () => s.classList.add("on")));
      at(3350 * slow, () => {
        el.classList.add("s-ready"); snd?.ready(); bar.style.width = "100%";
        const row = document.createElement("div"); row.className = "b-tl fin"; row.innerHTML = `<span>&gt; LINK ESTABLISHED</span><u></u>`; tlog.appendChild(row);
      });
      at(4350 * slow, () => finish(false));
    });
  }

  /* ---------- the ship cache build (Ether Link 3) ----------
     On the first launch for a game build (or a new build of the app) the server builds every ship from the game
     files (gameprebuild.go). The boot screen dims and this takes over: the build log scrolling unix style, a bar
     per set, and "Continue in background" (the app opens; a taskbar pill shows progress and the 3D views that need
     a set still building wait for it). With bootEl null it opens on its own (boot animation off, or the pill). */
  let cvOpen = false;
  async function cacheView(bootEl, m, snd){
    const GC = window.GameCache; if (!GC || !new URLSearchParams(location.search).get("t") || cvOpen) return;
    // the status should come at once; if the server is held up (it was, deleting an old cache), the app opens anyway
    // and the taskbar pill picks the build up as soon as the status arrives, rather than the boot screen waiting forever
    const d = await Promise.race([GC.fetch(), new Promise(r => setTimeout(() => r("slow"), 8000))]);
    if (d === "slow"){ GC.bg = true; GC.watch(); return; }
    if (!d || !GC.active()) return;
    if (new URLSearchParams(location.search).get("pop") === "1"){ GC.bg = true; GC.watch(); return; }   // extra windows: the pill only
    cvOpen = true; GC.bg = false; GC.pill(); document.body.classList.add("cv-open"); App.closeDrawer?.();
    const host = bootEl || Object.assign(document.createElement("div"), {className: "boot cv-solo s-open"});
    if (!bootEl){ host.style.cssText = "--b1:var(--acc);--b2:var(--acc2);--bok:#3ef0a0;--bbg:#02060b"; document.body.appendChild(host); }
    host.classList.add("caching");
    const v = document.createElement("div"); v.className = "cv";
    const sets = d.sets || [];
    v.innerHTML = `<button class="cv-bg" type="button">Continue in background <b>›</b></button>
      <div class="cv-title"><span>ETHERLINK OS V3.0</span><b>BUILDING GAME CACHE</b></div>
      <div class="cv-sub">Reading your game files (${hesc(String(d.game || "").toUpperCase())}) and building every ship, weapon, outfit and picture once.</div>
      <div class="cv-why"></div>
      <div class="cv-grid">
        <div class="cv-bars">
          <div class="cv-th"><i></i><span>/gamecache · sets</span><em class="cv-count"></em></div>
          <div class="cv-all"><div class="cv-lab"><span>OVERALL</span><b>0%</b></div><div class="cv-bar big"><i></i></div><div class="cv-eta">Estimating time…</div></div>
          <div class="cv-list">${sets.map(s => `<div class="cv-set" data-set="${hesc(s.id)}"><div class="cv-lab"><span>${hesc(s.label)}</span><b></b></div><div class="cv-bar"><i></i></div><div class="cv-ws"></div></div>`).join("")}</div>
          <div class="cv-more">▼ more below</div>
          <div class="cv-cur"></div>
        </div>
        <div class="cv-term"><div class="cv-th"><i></i><span>/etherlink/gamecache · build log</span></div><pre></pre></div>
      </div>
      <div class="cv-done"><span>ETHERLINK OS V3.0</span><b>SYSTEM INITIALIZATION COMPLETE</b></div>`;
    host.appendChild(v);
    requestAnimationFrame(() => v.classList.add("in"));
    // reopened mid-build: show the recent log at once (the page's own picture lines while it draws them, the
    // server's otherwise; it keeps a few thousand)
    const backlog = d.built?.ships && GC.localLines.length;
    if (!backlog) GC.seq = Math.max(0, (d.seq || GC.seq || 0) - 260);
    const pre = v.querySelector("pre"), rows = [];
    let lastKey = 0, pend = false;
    const push = lines => { if (!lines?.length) return;
      for (const l of lines) rows.push(l); if (rows.length > 260) rows.splice(0, rows.length - 260);
      if (!pend){ pend = true; requestAnimationFrame(() => { pend = false; pre.textContent = rows.join("\n"); pre.scrollTop = pre.scrollHeight; }); }
    };
    // the sets scroll in their own panel: a fade and "more below" while there's more under the fold (as the fleet
    // drawers do), and the list follows the set being built unless you've scrolled it yourself in the last few seconds
    const list = v.querySelector(".cv-list"); let touched = 0;
    const more = () => { const m = list.scrollHeight - list.scrollTop - list.clientHeight > 4; list.classList.toggle("more", m); v.querySelector(".cv-more").classList.toggle("on", m); };
    list.addEventListener("scroll", more, {passive: true});
    ["wheel", "pointerdown", "touchstart", "keydown"].forEach(e => list.addEventListener(e, () => { touched = performance.now(); }, {passive: true}));
    v.querySelector(".cv-more").addEventListener("click", () => { touched = performance.now(); list.scrollBy({top: list.clientHeight * .8, behavior: "smooth"}); });
    addEventListener("resize", more);
    const follow = () => { const run = list.querySelector(".cv-set.running"); if (!run || performance.now() - touched < 6000) return;
      const r = run.getBoundingClientRect(), l = list.getBoundingClientRect();
      if (r.top < l.top || r.bottom > l.bottom) list.scrollTo({top: run.offsetTop - list.offsetTop - 8, behavior: "smooth"}); };
    const fmt = s => s < 60 ? Math.ceil(s) + " s" : s < 3600 ? Math.ceil(s / 60) + " min" : (s / 3600).toFixed(1) + " h";
    const draw = (st, extra) => {
      if (extra) return push(extra);
      if (!st) return;
      push(st.lines);
      const pc = Math.floor((st.overall || 0) * 100);
      v.querySelector(".cv-all b").textContent = pc + "%";
      v.querySelector(".cv-all .cv-bar i").style.width = (st.overall || 0) * 100 + "%";
      const pe = GC.picEta();
      // the server's time left covers what it builds; the pictures drawn here beside it can take longer (they run on
      // after it), so the longer of the two is shown
      v.querySelector(".cv-eta").textContent = st.eta > 0 && st.eta >= pe ? `About ${fmt(st.eta)} left` : pe > 0 ? (st.running ? `About ${fmt(pe)} left` : `Drawing pictures · about ${fmt(pe)} left`) : st.running ? "Estimating time…" : "Drawing pictures…";
      for (const s of st.sets || []){ const row = v.querySelector(`.cv-set[data-set="${s.id}"]`); if (!row) continue;
        const dn = s.state === "done" || st.built?.[s.id];
        row.className = "cv-set " + (dn ? "done" : s.state);
        row.querySelector("b").textContent = dn ? "OK" : s.state === "waiting" ? "WAITING" : s.total ? `${s.done} / ${s.total}` : s.state === "running" ? "…" : "WAITING";
        row.querySelector("i").style.width = (dn ? 100 : s.total ? s.done / s.total * 100 : 0) + "%"; }
      v.querySelector(".cv-cur").textContent = st.current ? "› " + st.current.replace(/_/g, " ") : "";
      const ns = (st.sets || []).length, nd = (st.sets || []).filter(s => s.state === "done" || st.built?.[s.id]).length;
      v.querySelector(".cv-count").textContent = ns ? `${nd} / ${ns} built` : "";
      const wt = GC.whyText(st); v.querySelector(".cv-why").textContent = wt ? wt + " Apps open as soon as the parts they need are built; the others work now." : "";
      for (const s of st.sets || []){ const em = v.querySelector(`.cv-set[data-set="${s.id}"] .cv-ws`); if (em) em.textContent = st.built?.[s.id] ? "" : GC.whySetText(s.id, st); }
      follow(); more();
      if (!GC.active()) complete();
    };
    if (backlog) push(GC.localLines.slice());
    let closing = false, resolveView, ended = false;
    const tm = [];
    // the message flashes, fades, then the boot screen gets its colour back, then the app opens. A click or a key
    // goes straight to the app (KinaImma 12-20: the 4 s of this used to ignore both)
    const end = hurried => { if (ended) return; ended = true; tm.forEach(clearTimeout);
      removeEventListener("keydown", hurry, true); host.removeEventListener("pointerdown", hurry, true);
      host.classList.remove("caching"); v.remove(); if (!bootEl) host.remove(); resolveView(!!hurried); };
    const hurry = e => { if (e.target?.closest?.(".cv-bg")) return; e.preventDefault?.(); end(true); };
    const close = (ok) => { if (closing) return; closing = true; off(); removeEventListener("resize", more); cvOpen = false; document.body.classList.remove("cv-open");
      if (ok) v.classList.add("complete");
      addEventListener("keydown", hurry, true); host.addEventListener("pointerdown", hurry, true);
      tm.push(setTimeout(() => { v.classList.add("out");
        tm.push(setTimeout(() => { host.classList.remove("caching");
          tm.push(setTimeout(() => end(false), ok ? 1100 : 300)); }, ok ? 700 : 150)); }, ok ? 2200 : 50));
      // whatever happens to the timers (a throttled window), the app still opens
      tm.push(setTimeout(() => end(false), 9000)); };
    const complete = () => close(true);
    const off = GC.on(draw);
    v.querySelector(".cv-bg").addEventListener("click", () => { GC.bg = true; GC.watch(); GC.pill(); close(false); });
    return new Promise(res => { let r = false; resolveView = f => { if (!r){ r = true; res(f); } }; draw(d); GC.watch(() => cvOpen); if (!GC.active()) complete(); });
  }

  // Play once per window when the app opens.
  let first = true;
  try { first = !sessionStorage.getItem("el.booted"); sessionStorage.setItem("el.booted", "1"); } catch(e){}
  const popOut = new URLSearchParams(location.search).get("pop") === "1"; // extra windows open straight away
  let playing = false;
  if (first && !popOut && pref().mode !== "off"){ playing = true; play().then(() => { playing = false; }); }

  return {MAKERS, play, pref, setPref, cacheView: bootEl => cacheView(bootEl, null, null), get playing(){ return playing; }};
})();

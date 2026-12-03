"use strict";
/* Start-up animation: the ship's computer powering on, themed for a random
   manufacturer. Each maker has its own colours, emblem, screen effect, boot log
   and synthesized start-up sound, styled on what the company is known for.
   The emblems are original geometric marks, not the makers' logos.
   Click or any key skips it. */
const Boot = (() => {
  const MAKERS = [
    {id:"aegis",    name:"Aegis Dynamics",        c:"#7fa8d6", c2:"#e2f0ff", bg:"#050c16", shape:"shield",  inner:"cross",    ticks:8,  fx:"radar",   sub:"Military flight systems",          sys:["Threat assessment", "Targeting array", "Countermeasures"], ok:"ARMED"},
    {id:"anvil",    name:"Anvil Aerospace",       c:"#9fc26a", c2:"#eaf7d4", bg:"#080d04", shape:"hex",     inner:"chevrons", ticks:6,  fx:"hud",     sub:"Combat-rated avionics",            sys:["Weapon hardpoints", "Armour plating", "Gimbal servos"], ok:"GREEN"},
    {id:"argo",     name:"ARGO Astronautics",     c:"#ffc21a", c2:"#fff1c2", bg:"#110d02", shape:"sqr",     inner:"crate",    ticks:4,  fx:"hazard",  sub:"Logistics & industrial control",   sys:["Cargo grid", "Tractor assembly", "Load balancing"]},
    {id:"cnou",     name:"Consolidated Outland",  c:"#7fe6ff", c2:"#f2fdff", bg:"#061216", shape:"circ",    inner:"hover",    ticks:0,  fx:"hover",   sub:"Clean-drive flight computer",      sys:["Anti-grav landing gear", "Battery matrix", "Autopilot assist"]},
    {id:"crusader", name:"Crusader Industries",   c:"#78bcff", c2:"#e6f4ff", bg:"#04101c", shape:"circ",    inner:"horizon",  ticks:12, fx:"pfd",     sub:"Avionics suite · civil & military", sys:["Attitude indicator", "Passenger systems", "Approach guidance"]},
    {id:"drake",    name:"Drake Interplanetary",  c:"#ff9a2e", c2:"#ffe0b8", bg:"#120902", shape:"hex",     inner:"claw",     ticks:6,  fx:"grunge",  sub:"Systems mostly nominal",           sys:["Bypass relays", "Salvaged firmware", "Hull plating, probably"]},
    {id:"esperia",  name:"Esperia",               c:"#ff3b52", c2:"#ffd3d9", bg:"#150307", shape:"tri",     inner:"eye",      ticks:3,  fx:"cloak",   sub:"Restored alien flight core",       sys:["Stealth envelope", "Hull resonance", "Dropship bay"]},
    {id:"kruger",   name:"Kruger Intergalactic",  c:"#ff6a3d", c2:"#ffffff", bg:"#0d0d10", shape:"dia",     inner:"speed",    ticks:4,  fx:"chrome",  sub:"Performance avionics",             sys:["Thruster sync", "Afterburner tuning", "Pilot telemetry"]},
    {id:"misc",     name:"MISC",                  c:"#a9bfcc", c2:"#eef6fb", bg:"#0a0f13", shape:"capsule", inner:"rings",    ticks:8,  fx:"steel",   sub:"Industrial starflight systems",    sys:["Freight modules", "Mining rig interlock", "Reactor balance"]},
    {id:"origin",   name:"Origin Jumpworks",      c:"#e9dcc0", c2:"#ffffff", bg:"#0d0c0a", shape:"circ",    inner:"orbit",    ticks:0,  fx:"luxury",  sub:"Elegance, engaged",                sys:["Cabin climate", "Ambient lighting", "Concierge services"]},
    {id:"aopoa",    name:"Aopoa",                 c:"#c8f04a", c2:"#f6ffd6", bg:"#0a1203", shape:"leaf",    inner:"petals",   ticks:5,  fx:"bio",     sub:"Translated Xi'an interface",       sys:["Field harmonics", "Bio-lattice", "Drive resonance"]},
    {id:"gatac",    name:"Gatac Manufacture",     c:"#b36bff", c2:"#f0e2ff", bg:"#0c0418", shape:"hex",     inner:"facet",    ticks:6,  fx:"crystal", sub:"Translated Banu interface",        sys:["Trade ledger", "Crystal lattice", "Drive harmonics"]},
    {id:"rsi",      name:"Roberts Space Industries", c:"#8fc4ff", c2:"#f2f8ff", bg:"#050b18", shape:"delta", inner:"chev2",   ticks:0,  fx:"wedge",   sub:"Standard flight operating system", sys:["Avionics core", "Flight controller", "Ship registry"]},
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
      ctx.resume?.();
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
    return {start: v.start, tick: v.tick, ready: v.ready, glitch: v.glitch || (() => noise(0.1, 0.06, 0, {bp: 1000})), close(){ setTimeout(() => ctx?.close().catch(() => {}), 2400); }};
  }

  /* ---------- the sequence ---------- */
  function play(opts = {}){
    return new Promise(resolve => {
      const p = pref();
      const m = MAKERS.find(x => x.id === (opts.maker || (p.mode !== "random" && p.mode !== "off" ? p.mode : ""))) || MAKERS[Math.floor(Math.random() * MAKERS.length)];
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const snd = (opts.sound ?? p.sound) && !reduce ? sfx(m.id) : null;
      const el = document.createElement("div");
      el.id = "boot"; el.className = `boot fx-${m.fx} mk-${m.id}`;
      el.style.cssText = `--b1:${m.c};--b2:${m.c2};--bbg:${m.bg}`;
      el.innerHTML = `<div class="b-fx">${fxLayer(m)}</div><div class="b-power"></div>
        <div class="b-stage"><div class="b-emb">${emblem(m)}</div>
          <div class="b-name${m.name.length > 16 ? " long" : ""}">${m.name.toUpperCase()}</div><div class="b-sub">${m.sub} · Ether Link interface</div>
          <div class="b-log"></div>
          <div class="b-pips">${GROUPS.map(gp => `<div class="b-grp"><div class="b-segs">${"<i></i>".repeat(4)}</div><span>${gp}</span></div>`).join("")}</div>
          <div class="b-ready">${m.fx === "grunge" ? "Systems online (mostly)" : "Systems online"}</div></div>
        <div class="b-skip">Click or press any key to skip</div>`;
      document.body.appendChild(el);
      let done = false;
      const timers = [];
      const at = (ms, fn) => timers.push(setTimeout(() => { if (!done) fn(); }, reduce ? Math.min(ms, 400) : ms));
      const finish = fast => {
        if (done) return; done = true; timers.forEach(clearTimeout);
        el.classList.add("out"); if (fast) el.classList.add("fast");
        removeEventListener("keydown", skip, true); el.removeEventListener("pointerdown", skip);
        setTimeout(() => { el.remove(); snd?.close(); resolve(m); }, fast ? 220 : 600);
      };
      const skip = e => { e?.preventDefault?.(); finish(true); };
      addEventListener("keydown", skip, true); el.addEventListener("pointerdown", skip);

      const slow = m.fx === "luxury" || m.fx === "cloak" ? 1.15 : m.fx === "chrome" ? 0.85 : 1;
      at(0, () => { el.classList.add("s-power"); snd?.start(); });
      at(380 * slow, () => el.classList.add("s-open"));
      at(700 * slow, () => el.classList.add("s-emb"));
      at(1300 * slow, () => el.classList.add("s-name"));
      const lines = [...m.sys, ...COMMON.slice().sort(() => Math.random() - 0.5).slice(0, 3)];
      const log = el.querySelector(".b-log");
      lines.forEach((ln, i) => at((1650 + i * 150) * slow, () => {
        const row = document.createElement("div"); row.className = "b-ln";
        row.innerHTML = `<span>› ${ln.toUpperCase()}</span><i></i><b>${m.fx === "grunge" && i === 4 ? "RETRY… OK" : m.ok && i < m.sys.length ? m.ok : "OK"}</b>`;
        log.appendChild(row); snd?.tick(i);
        if (m.fx === "grunge" && i === 4){ el.classList.add("jolt"); snd?.glitch(); setTimeout(() => el.classList.remove("jolt"), 260); }
      }));
      const segs = el.querySelectorAll(".b-segs i");
      segs.forEach((s, i) => at((2600 + Math.floor(i / 4) * 90 + (i % 4) * 30) * slow, () => s.classList.add("on")));
      at(3250 * slow, () => { el.classList.add("s-ready"); snd?.ready(); });
      at(4050 * slow, () => finish(false));
    });
  }

  // Play once per window when the app opens.
  let first = true;
  try { first = !sessionStorage.getItem("el.booted"); sessionStorage.setItem("el.booted", "1"); } catch(e){}
  const popOut = new URLSearchParams(location.search).get("pop") === "1"; // extra windows open straight away
  if (first && !popOut && pref().mode !== "off") play();

  return {MAKERS, play, pref, setPref};
})();

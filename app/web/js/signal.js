"use strict";
/* =====================================================================
   SignalFX: radio reception simulator (Web Audio).
   One number drives everything: q = signal quality, 0 (barely there) to
   1 (right next to the antenna). Every parameter follows q smoothly.
   A separate "wormhole" chain (ring modulation, pitch wobble, flanging,
   gating) is crossfaded in while travelling through a jump tunnel.
   ===================================================================== */
const SignalFX = (() => {
  let ctx = null, src = null, N = {}, attached = false, timer = null, lastTick = 0;
  let bypass = true, active = false;  // active: the stream is actually playing
  let crusher = null, trim = 1;          // "Direct" mode: untouched audio
  let qTarget = 0.85, qCur = 0.85, tau = 6;  // smoothing time constant (s)
  let wormTarget = 0, worm = 0;
  let walk = 0, walkVel = 0, dropUntil = 0, gateUntil = 0, gateOn = true;
  let noiseAmt = 0, burstUntil = 0, vol = 1;
  let pokeUntil = 0, nextPoke = 0;             // in a jump tunnel the station breaks through now and then, weak (KinaImma 12-20)   // interference (Pyro's star, the Vanduul fringe); the player's volume
  const E = {built: false, next: {}};          // the jump tunnel's soundscape (built the first time it's needed)

  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const set = (param, v, tc = 0.25) => { try { param.setTargetAtTime(v, ctx.currentTime, tc); } catch(e){ param.value = v; } };

  function noiseBuffer(){
    const len = ctx.sampleRate * 3, buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++){
      const d = buf.getChannelData(ch); let b = 0;
      for (let i = 0; i < len; i++){
        const w = Math.random() * 2 - 1;
        b = 0.97 * b + 0.03 * w;                       // a little rumble under the hiss
        let v = w * 0.55 + b * 2.2;
        if (Math.random() < 0.00035) v += (Math.random() * 2 - 1) * 4; // crackle pops
        d[i] = v * 0.5;
      }
    }
    return buf;
  }
  function shaperCurve(){
    const n = 2048, c = new Float32Array(n);
    for (let i = 0; i < n; i++){ const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(x * 3.2) / Math.tanh(3.2); }
    return c;
  }

  function attach(audioEl){
    if (attached) return true;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      src = ctx.createMediaElementSource(audioEl);
    } catch(e){ console.warn("SignalFX unavailable", e); return false; }
    const g = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const bq = (type, f, Q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = Q; return n; };

    // ---- receiver chain
    N.hp = bq("highpass", 20); N.lp = bq("lowpass", 20000); N.peak = bq("peaking", 1400, 0.9); N.peak.gain.value = 0;
    N.dry = g(1); N.drive = g(1.8); N.shaper = ctx.createWaveShaper(); N.shaper.curve = shaperCurve(); N.shaper.oversample = "2x"; N.wet = g(0);
    N.stereo = g(1); N.monoDown = g(1); N.monoDown.channelCount = 1; N.monoDown.channelCountMode = "explicit"; N.monoDown.channelInterpretation = "speakers"; N.mono = g(0);
    N.fade = g(1); N.normalOut = g(1);
    N.crushOut = g(1);
    src.connect(N.hp); N.hp.connect(N.lp); N.lp.connect(N.peak); N.peak.connect(N.crushOut);
    N.crushOut.connect(N.dry); N.crushOut.connect(N.drive); N.drive.connect(N.shaper); N.shaper.connect(N.wet);
    for (const n of [N.dry, N.wet]){ n.connect(N.stereo); n.connect(N.monoDown); }
    N.monoDown.connect(N.mono);
    N.stereo.connect(N.fade); N.mono.connect(N.fade); N.fade.connect(N.normalOut);

    // ---- static / hiss
    N.noise = ctx.createBufferSource(); N.noise.buffer = noiseBuffer(); N.noise.loop = true;
    N.noiseBP = bq("bandpass", 2600, 0.6); N.noiseGain = g(0);
    N.noise.connect(N.noiseBP); N.noiseBP.connect(N.noiseGain);

    // ---- wormhole chain
    N.wIn = g(1); N.wDelay = ctx.createDelay(0.2); N.wDelay.delayTime.value = 0.025; N.wFb = g(0.62);
    N.wLfo = ctx.createOscillator(); N.wLfo.frequency.value = 0.47; N.wLfoAmt = g(0.014);
    N.wRing = g(0); N.wCarrier = ctx.createOscillator(); N.wCarrier.type = "sine"; N.wCarrier.frequency.value = 52;
    N.wCarLfo = ctx.createOscillator(); N.wCarLfo.frequency.value = 0.11; N.wCarLfoAmt = g(34);
    N.wDryMix = g(0.45); N.wRingMix = g(0.75);
    N.wSweep = bq("peaking", 1200, 2.2); N.wSweep.gain.value = 11; N.wSweepLfo = ctx.createOscillator(); N.wSweepLfo.frequency.value = 0.17; N.wSweepAmt = g(900);
    N.wGate = g(1); N.wOut = g(0);
    src.connect(N.wIn); N.wIn.connect(N.wDelay); N.wDelay.connect(N.wFb); N.wFb.connect(N.wDelay);
    N.wLfo.connect(N.wLfoAmt); N.wLfoAmt.connect(N.wDelay.delayTime);
    N.wCarrier.connect(N.wRing.gain); N.wCarLfo.connect(N.wCarLfoAmt); N.wCarLfoAmt.connect(N.wCarrier.frequency);
    N.wDelay.connect(N.wRing); N.wDelay.connect(N.wDryMix);
    N.wRing.connect(N.wRingMix); N.wRingMix.connect(N.wSweep); N.wDryMix.connect(N.wSweep);
    N.wSweepLfo.connect(N.wSweepAmt); N.wSweepAmt.connect(N.wSweep.frequency);
    N.wSweep.connect(N.wGate); N.wGate.connect(N.wOut);

    // ---- out
    N.master = g(1);
    N.normalOut.connect(N.master); N.noiseGain.connect(N.master); N.wOut.connect(N.master);
    N.master.connect(ctx.destination);
    for (const o of [N.noise, N.wLfo, N.wCarrier, N.wCarLfo, N.wSweepLfo]) o.start();
    attached = true;
    if (ctx.audioWorklet) ctx.audioWorklet.addModule("js/crusher-worklet.js").then(() => {
      crusher = new AudioWorkletNode(ctx, "signal-crusher", {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2]});
      N.peak.disconnect(N.crushOut); N.peak.connect(crusher); crusher.connect(N.crushOut);
      apply(true);
    }).catch(e => console.warn("crusher unavailable", e));
    apply(true);
    timer = setInterval(tick, 100);
    return true;
  }

  /* ---- the jump tunnel (KinaImma 12-20: "no quality, freak me out with scary eldritch horror sounds") ----
     The broadcast is gone. In its place: a low beating drone that breathes, voices moaning down out of nowhere,
     whispers left and right, the hull groaning, something like a heartbeat, a thin dissonant shimmer, all in a huge
     dark space. Everything is made here (oscillators, noise, filters, a generated reverb): no sound files. */
  function impulse(sec, decay){
    const len = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++){ const d = b.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
    return b;
  }
  function buildEldritch(){
    if (E.built || !attached) return; E.built = true;
    const g = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const bq = (type, f, Q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = Q; return n; };
    E.g = g; E.bq = bq;
    E.out = g(0); E.bus = g(1); E.verb = ctx.createConvolver(); E.verb.buffer = impulse(6, 2.4); E.wet = g(0.85); E.dryB = g(0.4);
    // a limiter at the end, so a moan landing on a thump never clips
    E.lim = ctx.createDynamicsCompressor(); E.lim.threshold.value = -16; E.lim.knee.value = 6; E.lim.ratio.value = 12; E.lim.attack.value = 0.003; E.lim.release.value = 0.25;
    E.bus.connect(E.dryB); E.bus.connect(E.verb); E.verb.connect(E.wet); E.dryB.connect(E.lim); E.wet.connect(E.lim); E.lim.connect(E.out); E.out.connect(N.master);
    // the drone: two low saws a hair apart (they beat), a tritone above, through a dark filter that slowly opens and closes
    E.dLp = bq("lowpass", 150, 5); E.dGain = g(0.3); E.dLfo = ctx.createOscillator(); E.dLfo.frequency.value = 0.06; E.dLfoAmt = g(90);
    E.dLfo.connect(E.dLfoAmt); E.dLfoAmt.connect(E.dLp.frequency);
    E.osc = [[36.7, "sawtooth", .5], [37.25, "sawtooth", .5], [51.9, "triangle", .35], [27.5, "sine", .8]].map(([f, t, v]) => {
      const o = ctx.createOscillator(); o.type = t; o.frequency.value = f; const gg = g(v); o.connect(gg); gg.connect(E.dLp); o.start(); return o; });
    E.dLp.connect(E.dGain); E.dGain.connect(E.bus); E.dLfo.start();
    // the shimmer: a cluster of close high tones, swelling in and out, only heard through the reverb
    E.sh = g(0); E.shLfo = ctx.createOscillator(); E.shLfo.frequency.value = 0.045; E.shLfoAmt = g(0.012);
    E.shLfo.connect(E.shLfoAmt); E.shLfoAmt.connect(E.sh.gain); E.shLfo.start();
    for (const f of [1661, 1760, 2349, 2489]){ const o = ctx.createOscillator(); o.frequency.value = f; o.detune.value = Math.random() * 30 - 15; o.connect(E.sh); o.start(); E.osc.push(o); }
    E.sh.connect(E.verb);
  }
  const pan = (node, p) => { if (!ctx.createStereoPanner) return node; const s = ctx.createStereoPanner(); s.pan.value = p; node.connect(s); return s; };
  // a voice moaning down from nowhere: a buzzing tone through two vowel filters that drift, gliding down, with a slow wobble
  function moan(t, lvl){
    const dur = 3 + Math.random() * 4, f0 = 65 + Math.random() * 85, o = ctx.createOscillator(); o.type = "sawtooth";
    o.frequency.setValueAtTime(f0 * 1.6, t); o.frequency.exponentialRampToValueAtTime(f0, t + dur * 0.35); o.frequency.exponentialRampToValueAtTime(f0 * 0.5, t + dur);
    const vib = ctx.createOscillator(); vib.frequency.value = 4 + Math.random() * 2; const va = E.g(f0 * 0.025); vib.connect(va); va.connect(o.frequency);
    const f1 = E.bq("bandpass", 320, 9), f2 = E.bq("bandpass", 880, 11), env = E.g(0);
    f1.frequency.setValueAtTime(300, t); f1.frequency.linearRampToValueAtTime(680, t + dur * 0.5); f1.frequency.linearRampToValueAtTime(380, t + dur);
    f2.frequency.setValueAtTime(820, t); f2.frequency.linearRampToValueAtTime(1150, t + dur * 0.4); f2.frequency.linearRampToValueAtTime(700, t + dur);
    o.connect(f1); o.connect(f2); f1.connect(env); f2.connect(env);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.55 * lvl, t + dur * 0.4); env.gain.linearRampToValueAtTime(0, t + dur);
    pan(env, Math.random() * 1.6 - 0.8).connect(E.bus);
    o.start(t); vib.start(t); o.stop(t + dur + 0.1); vib.stop(t + dur + 0.1);
  }
  // whispers: breath-like noise chopped into syllables, right at one ear
  function whisper(t, lvl){
    const dur = 1.2 + Math.random() * 1.8, n = ctx.createBufferSource(); n.buffer = N.noise.buffer; n.loop = true;
    const bp = E.bq("bandpass", 2600 + Math.random() * 2600, 2.5), hp = E.bq("highpass", 1400), env = E.g(0);
    n.connect(hp); hp.connect(bp); bp.connect(env);
    env.gain.setValueAtTime(0, t);
    for (let x = t; x < t + dur; x += 0.09 + Math.random() * 0.12) env.gain.linearRampToValueAtTime(Math.random() < 0.3 ? 0 : (0.12 + Math.random() * 0.3) * lvl, x);
    env.gain.linearRampToValueAtTime(0, t + dur + 0.05);
    pan(env, Math.random() < 0.5 ? -0.9 : 0.9).connect(E.bus);
    n.start(t, Math.random() * 2); n.stop(t + dur + 0.1);
  }
  // the hull groaning: a short knock rung through a tight feedback loop whose length slides, so it creaks
  function groan(t, lvl){
    const dur = 2 + Math.random() * 3, n = ctx.createBufferSource(); n.buffer = N.noise.buffer; n.loop = true;
    const d = ctx.createDelay(0.05), fb = E.g(0.94), lp = E.bq("lowpass", 900 + Math.random() * 900, 1), env = E.g(0), out = E.g(0.5 * lvl);
    d.delayTime.setValueAtTime(0.006 + Math.random() * 0.006, t); d.delayTime.linearRampToValueAtTime(0.012 + Math.random() * 0.01, t + dur);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.5, t + 0.04); env.gain.linearRampToValueAtTime(0.25, t + dur * 0.6); env.gain.linearRampToValueAtTime(0, t + dur);
    n.connect(env); env.connect(d); d.connect(fb); fb.connect(d); d.connect(lp); lp.connect(out);
    pan(out, Math.random() * 1.4 - 0.7).connect(E.bus);
    n.start(t, Math.random() * 2); n.stop(t + dur + 0.1);
    setTimeout(() => { try { fb.disconnect(); d.disconnect(); } catch(e){} }, (dur + 3) * 1000);    // let the loop die
  }
  // something like a heartbeat, felt more than heard
  function thump(t, lvl){
    for (const [dt, a] of [[0, 1], [0.32, 0.7]]){
      const o = ctx.createOscillator(), env = E.g(0); o.frequency.setValueAtTime(58, t + dt); o.frequency.exponentialRampToValueAtTime(34, t + dt + 0.25);
      env.gain.setValueAtTime(0, t + dt); env.gain.linearRampToValueAtTime(0.9 * a * lvl, t + dt + 0.015); env.gain.exponentialRampToValueAtTime(0.001, t + dt + 0.45);
      o.connect(env); env.connect(E.dryB); o.start(t + dt); o.stop(t + dt + 0.5); }
  }
  const EVENTS = [["moan", moan, 5, 11], ["whisper", whisper, 3, 8], ["groan", groan, 7, 15], ["thump", thump, 9, 18]];
  function eldritchTick(now){
    const lvl = worm * (active ? 1 : 0);
    if (!E.built){ if (lvl < 0.02) return; buildEldritch(); }
    set(E.out.gain, lvl * vol * 0.55, 0.4);
    set(E.sh.gain, lvl * 0.015, 0.8);
    if (lvl < 0.05){ E.next = {}; return; }
    const t = ctx.currentTime + 0.05;
    for (const [k, fn, a, b] of EVENTS){
      if (!E.next[k]){ E.next[k] = now + (a + Math.random() * (b - a)) * 500; continue; }    // the first of each comes sooner
      if (now >= E.next[k]){ try { fn(t, Math.min(1, lvl * 1.2)); } catch(e){} E.next[k] = now + (a + Math.random() * (b - a)) * 1000 / Math.max(0.4, lvl); }
    }
  }

  /* parameters for a given quality (q) */
  function apply(instant){
    if (!attached) return;
    const tc = instant ? 0.01 : 0.3;
    if (bypass){
      set(N.hp.frequency, 10, tc); set(N.lp.frequency, 22000, tc); set(N.peak.gain, 0, tc);
      set(N.wet.gain, 0, tc); set(N.dry.gain, 1, tc); set(N.mono.gain, 0, tc); set(N.stereo.gain, 1, tc);
      set(N.fade.gain, 1, tc); set(N.noiseGain.gain, 0, tc);
      set(N.normalOut.gain, 1, tc); set(N.wOut.gain, 0, tc); set(N.drive.gain, 1.8, tc);
      if (crusher){ set(crusher.parameters.get("bits"), 16, tc); set(crusher.parameters.get("hold"), 1, tc); }
      return;
    }
    const q = clamp(qCur), b = 1 - q;
    set(N.hp.frequency, 20 + Math.pow(b, 1.4) * 420, tc);
    set(N.lp.frequency, 1900 * Math.pow(10, q * 1.02), tc);            // ~1.9 kHz … 20 kHz
    set(N.peak.gain, b * 7.5, tc);
    // crunch: grows as the signal weakens (nothing at High, gritty at Low)
    const crunch = Math.pow(clamp((0.8 - q) / 0.65), 1.2);
    if (crusher){ set(crusher.parameters.get("bits"), 16 - crunch * 10, tc); set(crusher.parameters.get("hold"), 1 + crunch * 5, tc); }
    set(N.drive.gain, 1.8 + crunch * 3.5, tc);
    trim = 1 - crunch * 0.1;
    const drive = 1.8 + crunch * 3.5, wet = Math.pow(b, 1.1) * 0.85;
    // the saturated path is scaled down by its drive so it adds grit, not loudness
    set(N.wet.gain, wet / drive, tc); set(N.dry.gain, 1 - wet, tc);
    const m = clamp((0.6 - q) / 0.35);
    set(N.mono.gain, m, tc); set(N.stereo.gain, 1 - m, tc);
    // fading, dropouts and static
    const depth = Math.pow(b, 1.6) * 0.8;
    const now = performance.now();
    let fade = 1 - depth * walk;
    if (now < dropUntil) fade = 0.04;
    set(N.fade.gain, fade, 0.06);
    const burst = now < burstUntil ? 0.05 + noiseAmt * 0.12 : 0;
    const hiss = !active || q > 0.97 ? 0 : (0.0015 + Math.pow(b, 2.1) * 0.06) * (1 + 1.1 * depth * walk + (now < dropUntil ? 1.0 : 0)) + burst;
    set(N.noiseGain.gain, hiss * (1 - worm * 0.7) * vol, active ? (burst ? 0.02 : 0.08) : 0.03);
    // jump tunnel: the broadcast is gone under the tunnel's sounds, except when it pokes through for a second or two
    // as a weak signal (the receiver at its lowest), with a little of the wormhole warble on it
    const poke = worm > 0.6 && now < pokeUntil;
    set(N.normalOut.gain, Math.max(1 - Math.min(1, worm * 1.05), poke ? 0.75 : 0) * trim, poke || worm > 0.6 ? 0.05 : 0.2);
    set(N.wOut.gain, poke ? worm * 0.12 : 0, 0.05);
  }

  function tick(){
    if (!attached) return;
    const now = performance.now(), dt = lastTick ? Math.min(1, (now - lastTick) / 1000) : 0.1;
    lastTick = now;
    qCur += (qTarget - qCur) * (1 - Math.exp(-dt / tau));
    worm += (wormTarget - worm) * (1 - Math.exp(-dt / 2.2));
    // a slow random walk drives signal fading
    walkVel += (Math.random() - 0.5) * 0.08 - walkVel * 0.12 - (walk - 0.35) * 0.02;
    walk = clamp(walk + walkVel * dt * 4);
    const b = 1 - qCur;
    if (!bypass && qCur < 0.42 && now > dropUntil && Math.random() < (0.42 - qCur) * 0.035) dropUntil = now + 120 + Math.random() * 380;
    // interference: crackling bursts (Pyro's star) and extra dropouts (the Vanduul fringe), more the stronger it is
    if (!bypass && noiseAmt > 0 && now > burstUntil && Math.random() < noiseAmt * 0.02) burstUntil = now + 60 + Math.random() * 260;
    if (!bypass && noiseAmt > 0 && now > dropUntil && Math.random() < noiseAmt * 0.006) dropUntil = now + 150 + Math.random() * 500;
    if (worm > 0.6 && !bypass){
      if (!nextPoke) nextPoke = now + 2500 + Math.random() * 2500;
      if (now > nextPoke){ pokeUntil = now + 700 + Math.random() * 1300; nextPoke = pokeUntil + 2500 + Math.random() * 4000; }
    } else nextPoke = 0;
    eldritchTick(now);
    if (worm > 0.05 && now > gateUntil){ gateOn = !gateOn || Math.random() < 0.3; gateUntil = now + (gateOn ? 250 + Math.random() * 1100 : 90 + Math.random() * 420); }
    if (worm < 0.05) gateOn = true;
    apply(false);
  }

  return {
    attach,
    get attached(){ return attached; },
    resume(){ if (ctx && ctx.state !== "running") ctx.resume().catch(() => {}); },
    /** mode: "direct" bypasses everything; otherwise q in 0..1 */
    setBypass(on){ bypass = !!on; apply(false); },
    /** true only while the stream is actually playing: static is silent otherwise */
    setActive(on){ active = !!on; apply(false); },
    setTarget(q, smoothSeconds){ qTarget = clamp(q); if (smoothSeconds) tau = smoothSeconds; },
    jumpTo(q){ qTarget = qCur = clamp(q); apply(false); },
    /** the jump tunnel, 0..1 (true/false still work): 1 inside, a little at a jump point */
    setWormhole(v){ wormTarget = clamp(v === true ? 1 : +v || 0); },
    /** interference 0..1: crackle bursts and extra dropouts */
    setInterference(v){ noiseAmt = clamp(+v || 0); },
    /** the player's volume (0..1), for the sounds made here: the broadcast itself follows the audio element */
    setVolume(v){ vol = clamp(+v); apply(false); },
    state(){ return {q: qCur, target: qTarget, worm, bypass, active, crusher: !!crusher}; },
    _nodes: () => N,
    /** output level 0..1 (used by tests and the meter) */
    level(){ if (!attached) return 0; if (!N.an){ N.an = ctx.createAnalyser(); N.an.fftSize = 2048; N.master.connect(N.an); }
      const d = new Float32Array(N.an.fftSize); N.an.getFloatTimeDomainData(d); let s = 0; for (const v of d) s += v * v; return Math.sqrt(s / d.length); },
  };
})();

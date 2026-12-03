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
    const hiss = !active || q > 0.97 ? 0 : (0.0015 + Math.pow(b, 2.1) * 0.06) * (1 + 1.1 * depth * walk + (now < dropUntil ? 1.0 : 0));
    set(N.noiseGain.gain, hiss * (1 - worm * 0.4), active ? 0.08 : 0.03);
    // wormhole crossfade
    set(N.normalOut.gain, (1 - worm * 0.92) * trim, 0.2);
    set(N.wOut.gain, worm * (gateOn ? 1.0 : 0.05), 0.04);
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
    setWormhole(on){ wormTarget = on ? 1 : 0; },
    state(){ return {q: qCur, target: qTarget, worm, bypass, active, crusher: !!crusher}; },
    _nodes: () => N,
    /** output level 0..1 (used by tests and the meter) */
    level(){ if (!attached) return 0; if (!N.an){ N.an = ctx.createAnalyser(); N.an.fftSize = 2048; N.master.connect(N.an); }
      const d = new Float32Array(N.an.fftSize); N.an.getFloatTimeDomainData(d); let s = 0; for (const v of d) s += v * v; return Math.sqrt(s / d.length); },
  };
})();

"use strict";
/* Bit-crusher for the radio signal simulator.
   bits: amplitude resolution (16 = clean, 6 = very gritty)
   hold: sample-and-hold length in samples (1 = clean, 6 = aliased, lo-fi) */
class SignalCrusher extends AudioWorkletProcessor {
  static get parameterDescriptors(){
    return [
      {name: "bits", defaultValue: 16, minValue: 2, maxValue: 16, automationRate: "k-rate"},
      {name: "hold", defaultValue: 1, minValue: 1, maxValue: 32, automationRate: "k-rate"},
    ];
  }
  constructor(){ super(); this.ph = [0, 0]; this.v = [0, 0]; }
  process(inputs, outputs, p){
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length){ for (const ch of out) ch.fill(0); return true; }
    const bits = p.bits[0], hold = p.hold[0];
    const clean = bits >= 15.9 && hold <= 1.01;
    const step = Math.pow(0.5, bits - 1);
    for (let c = 0; c < out.length; c++){
      const x = inp[Math.min(c, inp.length - 1)], y = out[c];
      if (clean){ y.set(x); continue; }
      let ph = this.ph[c] || 0, v = this.v[c] || 0;
      for (let i = 0; i < y.length; i++){
        ph += 1;
        if (ph >= hold){ ph -= hold; v = Math.round(x[i] / step) * step; }
        y[i] = v;
      }
      this.ph[c] = ph; this.v[c] = v;
    }
    return true;
  }
}
registerProcessor("signal-crusher", SignalCrusher);

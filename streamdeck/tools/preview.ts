/* The deck as it will look: draws a whole Stream Deck (keys and touch strip) from the demo at chosen moments, with the
   plugin's own drawing code and renderer. node tools/preview.mjs <out dir> [device] [moments…]
   A moment is seconds into the demo; "dead", "offline", "off", "nogame" and "stale" show those states. */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Hub, type Surface } from "../src/hub.js";
import { startRenderer, toPng } from "../src/render.js";

const [out = "/tmp/preview", device = "plus", ...moments] = process.argv.slice(2);
const DEV: Record<string, { cols: number; rows: number; dials: number; type: number }> = {
  plus: { cols: 4, rows: 2, dials: 4, type: 7 }, mk2: { cols: 5, rows: 3, dials: 0, type: 0 }, xl: { cols: 8, rows: 4, dials: 0, type: 2 },
  mini: { cols: 3, rows: 2, dials: 0, type: 1 }, neo: { cols: 4, rows: 2, dials: 0, type: 9 }, galleon: { cols: 3, rows: 4, dials: 4, type: 12 },
  plusxl: { cols: 9, rows: 4, dials: 6, type: 13 }, mobile: { cols: 5, rows: 3, dials: 0, type: 3 },
};
const D = DEV[device];
await startRenderer(process.env.SCEL_PLUGIN_ROOT);
mkdirSync(out, { recursive: true });

let clock = 0;
const link: any = { state: "up", last: { status: "waiting" }, poll: async () => {}, action: async () => ({ status: "OK" }) };
const hub = new Hub(link, (s) => s, () => clock);
hub.t0 = 0; hub.demoT0 = 0;
const surf: Surface[] = [];
for (let i = 0; i < D.cols * D.rows; i++) surf.push({ id: "k" + i, dial: false, kind: "auto", slot: i, cols: D.cols, rows: D.rows, device: "d", dials: D.dials > 0, tab: 0, pressAt: -1e9, draw: async () => {} });
for (let i = 0; i < D.dials; i++) surf.push({ id: "d" + i, dial: true, kind: "auto", slot: i, cols: D.dials, rows: 1, device: "d", tab: 0, pressAt: -1e9, draw: async () => {} });
if (device === "neo") surf.push({ id: "neo", dial: false, neo: true, kind: "auto", slot: 0, cols: 1, rows: 1, device: "d", tab: 0, pressAt: -1e9, draw: async () => {} });
for (const s of surf) hub.surfaces.set(s.id, s);

const KS = 144, GAP = 26, PAD = 34;
function deckSvg(): string {
  const keysW = D.cols * KS + (D.cols - 1) * GAP, stripW = D.dials ? D.dials * 200 * 1.0 : 0;
  const W = Math.max(keysW, stripW) + PAD * 2, keysH = D.rows * KS + (D.rows - 1) * GAP;
  const neo = surf.find((x) => x.neo);
  const H = PAD * 2 + keysH + (D.dials ? 40 + 100 + 30 + 70 : 0) + (neo ? 40 + 100 : 0);
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" rx="28" fill="#111418"/>`;
  const kx = (W - keysW) / 2;
  if (neo){   // the infobar at 2x under the keys, a touch point either side
    const nx = (W - 464) / 2, ny = PAD + keysH + 40;
    s += `<rect x="${nx - 6}" y="${ny - 6}" width="476" height="112" rx="10" fill="#05070a"/>` + hub.svgOf(neo).svg.replace(/^<svg ([^>]*?)width="232" height="50"/, `<svg $1x="${nx}" y="${ny}" width="464" height="100"`);
    for (const cx of [nx - 50, nx + 514]) s += `<circle cx="${cx}" cy="${ny + 50}" r="22" fill="#1d2228" stroke="#2c333b" stroke-width="3"/>`;
  }
  for (const k of surf.filter((x) => !x.dial && !x.neo)){
    const c = k.slot % D.cols, r = Math.floor(k.slot / D.cols);
    const inner = hub.svgOf(k).svg.replace(/^<svg /, `<svg x="${kx + c * (KS + GAP)}" y="${PAD + r * (KS + GAP)}" `);
    s += `<rect x="${kx + c * (KS + GAP) - 4}" y="${PAD + r * (KS + GAP) - 4}" width="${KS + 8}" height="${KS + 8}" rx="16" fill="#05070a"/>` + inner;
  }
  if (D.dials){
    const sx = (W - D.dials * 200) / 2, sy = PAD + keysH + 40;
    s += `<rect x="${sx - 6}" y="${sy - 6}" width="${D.dials * 200 + 12}" height="112" rx="10" fill="#05070a"/>`;
    for (const d of surf.filter((x) => x.dial)) s += hub.svgOf(d).svg.replace(/^<svg /, `<svg x="${sx + d.slot * 200}" y="${sy}" `);
    for (let i = 0; i < D.dials; i++){ const cx = sx + i * 200 + 100, cy = sy + 100 + 30 + 34;
      s += `<circle cx="${cx}" cy="${cy}" r="34" fill="#1d2228" stroke="#2c333b" stroke-width="3"/><circle cx="${cx}" cy="${cy}" r="26" fill="#14181d"/>`; }
  }
  return s + "</svg>";
}

function at(m: string): void {
  if (m === "offline"){ link.state = "offline"; link.last = null; }
  else if (m === "off"){ link.state = "off"; link.last = null; }
  else if (m === "nogame"){ hub.settings.demo = false; link.state = "up"; link.last = { status: "waiting" }; }
  else {
    hub.settings.demo = true; link.state = "up"; link.last = { status: "waiting" };
    const t = m === "dead" || m === "stale" ? 60 : Number(m);
    clock = t * 1000;
    // play the second before, so hits and changes register as they would live
    for (let k = Math.max(0, t - 1.2); k < t; k += 0.1){ clock = k * 1000; hub.update(); }
    clock = t * 1000;
  }
  hub.update();
  if (m === "dead"){ hub.m.dead = true; }
  if (m === "stale"){ hub.m.link = "stale"; }
}
const list = moments.length ? moments : ["10", "20", "28", "32", "60", "62", "104", "110", "114", "128", "132", "145", "dead", "offline", "off"];
for (const m of list){
  at(m);
  if (m.includes("+")){ /* reserved */ }
  writeFileSync(join(out, `${device}_${m}.png`), toPng(deckSvg()));
}
/* a short film of one moment: the animations, 10 frames a second */
if (process.env.FILM){
  const [from, secs] = process.env.FILM.split(":").map(Number);
  mkdirSync(join(out, "film"), { recursive: true });
  hub.settings.demo = true; link.state = "up"; link.last = { status: "waiting" };
  for (let i = 0; i < secs * 10; i++){ clock = (from + i / 10) * 1000; hub.update(); writeFileSync(join(out, "film", `f${String(i).padStart(4, "0")}.png`), toPng(deckSvg())); }
}
console.log("preview:", out, device, list.join(" "));

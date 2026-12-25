/* Small SVG building blocks for keys (144 × 144) and touch-strip panels (200 × 100).
   Everything is drawn by us in Interlink's look: dark glass, cyan lines, corner brackets. No game art. */

export const C = {
  bg0: "#03080d", bg1: "#071420", bg2: "#0b1d2c",
  c: "#5fe3ff", c2: "#bff4ff", dim: "#5d7f92", faint: "#1d3a4c", line: "#163447",
  amb: "#ffb547", red: "#ff4d5e", grn: "#3ef0a0", wht: "#ffffff", vio: "#a98bff",
};
export const FONT = "Barlow Semi Condensed";

export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
export const n = (v: number): string => (Math.round(v * 100) / 100).toString();
export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));

export function svg(w: number, h: number, body: string, defs = ""): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${defs ? `<defs>${defs}</defs>` : ""}${body}</svg>`;
}

export interface TextOpts { size?: number; weight?: number; fill?: string; anchor?: "start" | "middle" | "end"; ls?: number; op?: number; }
export function text(x: number, y: number, s: unknown, o: TextOpts = {}): string {
  const { size = 16, weight = 600, fill = C.c2, anchor = "middle", ls = 0, op = 1 } = o;
  return `<text x="${n(x)}" y="${n(y)}" font-family="${FONT}" font-size="${n(size)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${ls ? ` letter-spacing="${n(ls)}"` : ""}${op < 1 ? ` opacity="${n(op)}"` : ""}>${esc(s)}</text>`;
}

/* text that must fit a width: the size drops until it fits (Barlow Semi Condensed: about 0.5 em per character, caps) */
export function fitText(x: number, y: number, s: unknown, maxW: number, o: TextOpts = {}): string {
  const str = String(s ?? ""), size = o.size ?? 16, ls = o.ls ?? 0;
  const est = (k: number) => str.length * (k * 0.53 + ls);
  let k = size; while (k > 9 && est(k) > maxW) k -= 1;
  let out = str;
  if (est(k) > maxW){ const fit = Math.max(3, Math.floor(maxW / (k * 0.53 + ls)) - 1); out = str.slice(0, fit) + "…"; }
  return text(x, y, out, { ...o, size: k });
}

/* a soft glow without a blur filter (blur costs ten times as much to draw): the same shape in wider, fainter strokes */
export function glowPath(d: string, color: string, w: number, op = 1, extra = ""): string {
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(w * 3.2)}" stroke-opacity="${n(0.07 * op)}" stroke-linecap="round" ${extra}/>` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(w * 2)}" stroke-opacity="${n(0.16 * op)}" stroke-linecap="round" ${extra}/>` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="${n(w)}" stroke-opacity="${n(op)}" stroke-linecap="round" ${extra}/>`;
}

export function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  // angles in degrees, 0 = up, clockwise
  const p = (a: number) => [cx + r * Math.sin(a * Math.PI / 180), cy - r * Math.cos(a * Math.PI / 180)];
  const sweep = a1 - a0; if (Math.abs(sweep) < 0.01) return "";
  if (Math.abs(sweep) >= 359.99){ const [x0, y0] = p(a0), [x1, y1] = p(a0 + 180); return `M${n(x0)} ${n(y0)}A${n(r)} ${n(r)} 0 1 1 ${n(x1)} ${n(y1)}A${n(r)} ${n(r)} 0 1 1 ${n(x0)} ${n(y0)}`; }
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${n(x0)} ${n(y0)}A${n(r)} ${n(r)} 0 ${Math.abs(sweep) > 180 ? 1 : 0} ${sweep > 0 ? 1 : 0} ${n(x1)} ${n(y1)}`;
}

/* the key's glass: dark gradient, a faint scan texture, Interlink's corner brackets */
export function keyBase(accent: string = C.c, o: { tint?: string; frame?: number; brackets?: boolean } = {}): string {
  const tint = o.tint ?? C.bg1;
  let s = `<rect width="144" height="144" fill="${C.bg0}"/><rect x="2" y="2" width="140" height="140" rx="10" fill="url(#kg)"/>`;
  s += `<rect x="2" y="2" width="140" height="140" rx="10" fill="${tint}" opacity=".35"/>`;
  s += `<rect x="2.5" y="2.5" width="139" height="139" rx="9.5" fill="none" stroke="${accent}" stroke-opacity="${n(o.frame ?? 0.22)}" stroke-width="1.5"/>`;
  if (o.brackets !== false){
    const b = 15, i = 7, sw = 3;
    const d = `M${i} ${i + b}V${i}H${i + b}M${144 - i - b} ${i}H${144 - i}V${i + b}M${144 - i} ${144 - i - b}V${144 - i}H${144 - i - b}M${i + b} ${144 - i}H${i}V${144 - i - b}`;
    s += `<path d="${d}" fill="none" stroke="${accent}" stroke-width="${sw}" stroke-opacity=".85" stroke-linecap="square"/>`;
  }
  return s;
}
export const keyDefs = `<linearGradient id="kg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.bg2}"/><stop offset="1" stop-color="${C.bg0}"/></linearGradient>`;

/* a horizontal bar with ticks, Interlink's segmented style */
export function segBar(x: number, y: number, w: number, h: number, frac: number, color: string, segs = 12, gap = 2): string {
  frac = clamp(frac); const sw = (w - gap * (segs - 1)) / segs; let s = "";
  const lit = frac * segs;
  for (let i = 0; i < segs; i++){
    const on = clamp(lit - i);
    s += `<rect x="${n(x + i * (sw + gap))}" y="${n(y)}" width="${n(sw)}" height="${n(h)}" rx="1" fill="${on > 0 ? color : C.faint}" opacity="${on > 0 ? n(0.35 + 0.65 * on) : "1"}"/>`;
  }
  return s;
}

/* level colour: good / caution / danger */
export const lvlColor = (frac: number | null, warnAt = 0.5, critAt = 0.25): string => frac == null ? C.dim : frac < critAt ? C.red : frac < warnAt ? C.amb : C.c;

/* small line icons, our own (24-unit grid, drawn as strokes) */
export const ICON: Record<string, string> = {
  ship: "M12 2l2 7 7 4v2l-7-1-1 5 3 2v1l-4-1-4 1v-1l3-2-1-5-7 1v-2l7-4z",
  gear: "M12 3v8M8 11h8l-2 5h-4zM7 21h10M9 16v5M15 16v5",
  light: "M9 18h6M10 21h4M12 3a6 6 0 0 1 4 10.5c-.8.7-1 1.5-1 2.5H9c0-1-.2-1.8-1-2.5A6 6 0 0 1 12 3z",
  pwr: "M12 3v8M6.5 6.5a8 8 0 1 0 11 0",
  wpn: "M5 19V9l2-4 2 4v10M11 19V9l2-4 2 4v10M17 19V9l2-4 2 4v10",
  thr: "M4 6l6 6-6 6M11 6l6 6-6 6",
  shd: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  door: "M6 21V4h12v17M3 21h18M14 12h1",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z",
  ready: "M4 12l5 5L20 6",
  qt: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM2 12c0-2.2 4.5-4 10-4s10 1.8 10 4-4.5 4-10 4-10-1.8-10-4z",
  vtol: "M12 4v16M6 10l6-6 6 6M6 20h12",
  pin: "M12 21s-6-6.2-6-11a6 6 0 0 1 12 0c0 4.8-6 11-6 11zM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  ctr: "M6 3h9l3 3v15H6zM9 9h6M9 13h6M9 17h4",
  heart: "M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.5A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z",
  o2: "M9 8a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM17.5 4.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  warn: "M12 3l10 18H2zM12 10v5M12 18v.5",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  h2: "M7 3h10v18H7zM7 9h10",
  hdg: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 6l3 8-3-2-3 2z",
  hangar: "M2 20V10l10-6 10 6v10M6 20v-7h12v7M2 20h20",
  lim: "M4 16a8 8 0 1 1 16 0M12 16l4-5M8 20h8",
};
export function icon(name: string, x: number, y: number, size: number, color: string, sw = 2, op = 1): string {
  const d = ICON[name]; if (!d) return "";
  const k = size / 24;
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${n(k)})" opacity="${n(op)}"><path d="${d}" fill="none" stroke="${color}" stroke-width="${n(sw / k)}" stroke-linecap="round" stroke-linejoin="round"/></g>`;
}

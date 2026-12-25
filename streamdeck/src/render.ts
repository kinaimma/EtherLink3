/* SVG → PNG with resvg (WebAssembly: no native parts, the same picture on every PC). The faces use the plugin's own
   fonts (Barlow Semi Condensed, SIL Open Font License). If the renderer can't start, keys get the SVG itself, which the
   Stream Deck app draws on its own (plainer, but working). */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import v8 from "node:v8";

/* perf pass 12-24: V8's optimizing tier recompiles resvg as it warms up, which kept ~140 MB more in the plugin for no
   gain (its baseline code draws a key slightly faster here). Set before the module is compiled. */
try { v8.setFlagsFromString("--liftoff-only"); } catch { /* an older Node: the default is fine */ }

let ready: Promise<boolean> | null = null;
let fonts: Uint8Array[] = [];

export function pluginRoot(): string {
  return process.env.SCEL_PLUGIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), "..");
}

export function startRenderer(root = pluginRoot()): Promise<boolean> {
  ready ||= (async () => {
    try {
      await initWasm(readFileSync(join(root, "bin", "resvg.wasm")));
      fonts = ["SemiBold", "Bold"].map((w) => new Uint8Array(readFileSync(join(root, "fonts", `BarlowSemiCondensed-${w}.ttf`))));
      return true;
    } catch { return false; }
  })();
  return ready;
}

let ok = false;
export async function rendererOk(): Promise<boolean> { ok = await startRenderer(); return ok; }

/* a data URL the Stream Deck app takes: PNG when the renderer is up, else the SVG */
export function toImage(svg: string): string {
  if (ok){
    try { return "data:image/png;base64," + Buffer.from(toPng(svg)).toString("base64"); }
    catch { /* fall through to the SVG */ }
  }
  return "data:image/svg+xml;charset=utf8," + encodeURIComponent(svg);
}
/* both the renderer and its picture live in WebAssembly memory, which JavaScript's garbage collector doesn't see
   (12-21 drill: not freeing the picture grew the plugin by about 80 KB a frame, without end) */
export function toPng(svg: string): Uint8Array {
  const r = new Resvg(svg, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Barlow Semi Condensed" } });
  try {
    const img = r.render();
    try { return img.asPng(); } finally { img.free(); }
  } finally { r.free(); }
}

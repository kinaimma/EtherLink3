/* For Ether Link's Stream Deck page (KinaImma 12-24): every key, dial and the Neo infobar drawn by the plugin's own code
   with the demo, so the page shows exactly what the deck shows. Bundled for the browser by tools/build.mjs into
   web/js/sd-faces.js (global SDFaces). Nothing here talks to the deck or to Ether Link. */
import { Hub, type Surface } from "./hub.js";
import { KEY_ACTIONS, DIAL_ACTIONS } from "./scenes.js";

let clock = 0;
const link: any = { state: "up", last: { status: "waiting" }, poll: async () => {}, action: async () => ({ status: "OK" }) };
const hub = new Hub(link, (s) => s, () => clock);
hub.t0 = 0; hub.demoT0 = 0; hub.settings = { demo: true };
const surf = (kind: string, type: string): Surface => ({ id: type + ":" + kind, dial: type === "dial", neo: type === "neo", kind, slot: 0, cols: type === "dial" ? 4 : 5, rows: 3,
  device: "page", dials: false, tab: 0, pressAt: -1e9, draw: async () => {} });
const cache = new Map<string, Surface>();

/* the face at t seconds into the demo (it loops through flying, a fight, quantum, landing and on foot) */
export function face(kind: string, type: "key" | "dial" | "neo", t: number, tab = 0): string {
  clock = t * 1000; hub.update();
  const k = type + ":" + kind; let s = cache.get(k); if (!s){ s = surf(kind, type); cache.set(k, s); }
  s.tab = tab;
  return hub.svgOf(s).svg;
}
export const keys = KEY_ACTIONS.map(([kind, name, tip]) => ({ kind, name, tip }));
export const dials = DIAL_ACTIONS.map(([kind, name, tip, trig]) => ({ kind, name, tip, trig }));

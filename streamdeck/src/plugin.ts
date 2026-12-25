/* Ether Link for Stream Deck: the plugin's entry. Unofficial; it talks only to Ether Link on this PC (see link.ts). */

import streamDeck, { SingletonAction, type KeyDownEvent, type KeyUpEvent, type WillAppearEvent, type WillDisappearEvent, type DialDownEvent,
  type DialUpEvent, type DialRotateEvent, type TouchTapEvent } from "@elgato/streamdeck";
type JsonObject = { [k: string]: any };
import { Hub, type Surface } from "./hub.js";
import { EtherLink } from "./link.js";
import { rendererOk, toImage } from "./render.js";
import { KEY_ACTIONS, DIAL_ACTIONS } from "./scenes.js";
import { DIALS } from "./draw/strips.js";

export const PLUGIN_UUID = "xyz.kinaimma.etherlink";
const VERSION = "0.1.0";

const link = new EtherLink(VERSION, () => (streamDeck.devices as any).length ?? 1);
const hub = new Hub(link, toImage);

type Settings = JsonObject & { demo?: boolean; calm?: boolean };

/* the decks with dials: Stream Deck + (7), Galleon 100 SD (12), Stream Deck + XL (13) */
const DIAL_DECKS = new Set([7, 12, 13]);
/* each deck's key size on its own screen: drawing at that size is less work (unknown decks get 144) */
const KEY_PX: Record<number, number> = { 0: 72, 1: 80, 2: 96, 7: 120, 9: 96, 13: 120 };

class KeyAction extends SingletonAction<Settings> {
  override readonly manifestId: string;
  constructor(private kind: string) { super(); this.manifestId = `${PLUGIN_UUID}.key.${kind.replace(/_/g, "-")}`; }
  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    const a = ev.action; if (!a.isKey()) return;
    const c = a.coordinates, size = a.device.size;
    hub.surfaces.set(a.id, { id: a.id, dial: false, kind: this.kind, slot: c ? c.row * size.columns + c.column : 0, cols: size.columns, rows: size.rows, device: a.device.id, dials: DIAL_DECKS.has(Number(a.device.type)), px: KEY_PX[Number(a.device.type)] ?? 144,
      tab: 0, pressAt: 0, draw: (img) => a.setImage(img), alert: () => a.showAlert() });
  }
  override onWillDisappear(ev: WillDisappearEvent<Settings>): void { hub.surfaces.delete(ev.action.id); }
  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> { const s = hub.surfaces.get(ev.action.id); if (s) await hub.keyDown(s); }
  override async onKeyUp(ev: KeyUpEvent<Settings>): Promise<void> { const s = hub.surfaces.get(ev.action.id); if (s) await hub.keyUp(s); }
}

class DialAction extends SingletonAction<Settings> {
  override readonly manifestId: string;
  constructor(private kind: string) { super(); this.manifestId = `${PLUGIN_UUID}.dial.${kind.replace(/_/g, "-")}`; }
  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    const a = ev.action; if (!a.isDial()) return;
    const c = a.coordinates;
    const galleon = Number(a.device.type) === 12;   // its four dials sit two by two
    hub.surfaces.set(a.id, { id: a.id, dial: true, kind: this.kind, slot: galleon ? (c?.row ?? 0) * 2 + (c?.column ?? 0) : c?.column ?? 0, cols: a.device.size.columns, rows: 1, device: a.device.id,
      tab: 0, pressAt: 0, draw: (img) => a.setFeedback({ canvas: img }), alert: () => a.showAlert() });
    a.setFeedbackLayout("layouts/strip.json").catch(() => {});
    const d = DIALS[this.kind];
    if (d) a.setTriggerDescription({ rotate: this.kind === "limiter" ? "Step" : d.tabs.length > 1 ? "Tab" : undefined, push: d.push ? "Switch" : undefined, touch: d.tabs.length > 1 ? "Next tab" : undefined }).catch(() => {});
  }
  override onWillDisappear(ev: WillDisappearEvent<Settings>): void { hub.surfaces.delete(ev.action.id); }
  override onDialDown(ev: DialDownEvent<Settings>): void { const s = hub.surfaces.get(ev.action.id); if (s) hub.dialDown(s); }
  override async onDialUp(ev: DialUpEvent<Settings>): Promise<void> { const s = hub.surfaces.get(ev.action.id); if (s) await hub.dialUp(s); }
  override onDialRotate(ev: DialRotateEvent<Settings>): void { const s = hub.surfaces.get(ev.action.id); if (s) hub.dialRotate(s, ev.payload.ticks, ev.payload.pressed); }
  override onTouchTap(ev: TouchTapEvent<Settings>): void { const s = hub.surfaces.get(ev.action.id); if (s) hub.touch(s, ev.payload.hold, ev.payload.tapPos?.[0] ?? -1, ev.payload.tapPos?.[1] ?? -1); }
}

/* the Stream Deck Neo's infobar (Stream Deck 7.6): display only, follows the scene */
class NeoAction extends SingletonAction<Settings> {
  override readonly manifestId = `${PLUGIN_UUID}.neo.auto`;
  override onWillAppear(ev: WillAppearEvent<Settings>): void {
    const a = ev.action; if (!a.isNeoInfobar()) return;
    a.setFeedbackLayout("layouts/neo.json").catch(() => {});
    hub.surfaces.set(a.id, { id: a.id, dial: false, neo: true, kind: "auto", slot: 0, cols: 1, rows: 1, device: a.device.id, tab: 0, pressAt: 0,
      draw: (img) => a.setFeedback({ canvas: img }) });
  }
  override onWillDisappear(ev: WillDisappearEvent<Settings>): void { hub.surfaces.delete(ev.action.id); }
}
streamDeck.actions.registerAction(new NeoAction());
for (const [kind] of KEY_ACTIONS) streamDeck.actions.registerAction(new KeyAction(kind));
for (const [kind] of DIAL_ACTIONS) streamDeck.actions.registerAction(new DialAction(kind));

/* global settings: the demo while the game isn't running (on by default, like Interlink's DEMO); calm animations */
streamDeck.settings.onDidReceiveGlobalSettings((ev: { settings: Settings }) => { hub.settings.demo = ev.settings.demo !== false; hub.settings.calm = !!ev.settings.calm; });

(async () => {
  await rendererOk();
  await streamDeck.connect();
  try { const g = await streamDeck.settings.getGlobalSettings<Settings>(); hub.settings.demo = g.demo !== false; hub.settings.calm = !!g.calm; } catch { /* defaults */ }
  hub.start();
})();

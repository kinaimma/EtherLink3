/* The deck's brain: one poll of Ether Link, one model, one scene, and every visible key and dial redrawn from them.
   Keys redraw only when their picture changes; animated faces run at about 10 frames a second. */

import { readModel, autoScene, type Model, type Scene, type Link, SCENES } from "./model.js";
import { demoState } from "./demo.js";
import { Switches, type SwKey } from "./control.js";
import { keySvg, KEY_SWITCH, type KeyCtx } from "./draw/keys.js";
import { stripSvg, stripPicker, neoSvg, DIALS, POWER_ITEMS, tabAt } from "./draw/strips.js";
import { keyFor, dialFor } from "./scenes.js";
import type { EtherLink } from "./link.js";

export interface Surface {               // one visible key or dial (the plugin side wraps the Stream Deck action)
  id: string; dial: boolean; kind: string;   // kind: a fixed face, or "auto"
  neo?: boolean;                          // the Stream Deck Neo's infobar (display only)
  slot: number; cols: number; rows: number; device: string; dials?: boolean;
  px?: number;                            // the key's size on the deck's screen (drawn at that size: less work than 144)
  tab: number; tabFor?: string;           // the tab, and the dial it belongs to (a scene change resets it)
  last?: string; pressAt: number; busy?: boolean;
  holdAt?: number; holdKind?: string; downAt?: number; turned?: boolean; anim?: boolean; drawnAt?: number;
  draw: (image: string) => Promise<void>;
  alert?: () => Promise<void>;
}

/* the deck's own timing runs on a steady clock (12-21 drill: with the wall clock, setting the PC's clock back left a
   switch "SWITCHING" until the clock caught up); only the game's death events are compared with the wall clock */
export const steady = (): number => performance.timeOrigin + performance.now();

export interface Settings { demo: boolean; calm?: boolean; }

export class Hub {
  surfaces = new Map<string, Surface>();
  m: Model;
  st: any = null;
  scene: Scene = "flight"; manual: Scene | null = null; manualFrom: Scene | null = null;
  memo = { combatUntil: 0 };
  sw: Switches;
  hitAt = 0; faceHitAt = [0, 0, 0, 0]; csFrom = -1; csAt = 0; bootAt = 0; sceneAt = 0;
  prev: Model | null = null;
  pick: { dial: string; i: number; turned: boolean } | null = null;
  settings: Settings = { demo: true };
  t0: number; demoT0: number;
  timer: NodeJS.Timeout | null = null; pollTimer: NodeJS.Timeout | null = null;
  constructor(private link: EtherLink, private image: (svg: string) => string, public now: () => number = steady) {
    this.t0 = this.demoT0 = now();
    this.m = readModel(null, "offline", now());
    this.sw = new Switches((name, hold) => this.link.action(name, hold), now);
  }

  start(): void {
    const poll = async () => { await this.link.poll().catch(() => {}); this.update(); this.pollTimer = setTimeout(poll, this.m.link === "live" ? 100 : 400); };
    poll();
    this.timer = setInterval(() => this.frame(), 100);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); if (this.pollTimer) clearTimeout(this.pollTimer); }

  /* the model from the last poll (or the demo), and the events worth a flash */
  update(): void {
    const now = this.now();
    const L = this.link;
    let link: Link; let st: any = null;
    if (L.state === "offline") link = "offline";
    else if (L.state === "off") link = "off";
    else {
      st = L.last; const s = st?.status;
      link = s === "live" ? "live" : s === "stale" ? "stale" : "nogame";
      if (link === "nogame" && this.settings.demo){ link = "demo"; st = demoState((now - this.demoT0) / 1000); }
    }
    const m = readModel(st, link, now, this.now === steady ? Date.now() : now);
    const p = this.prev;
    if (p && p.link !== m.link && (m.link === "live" || m.link === "demo")) this.bootAt = now;
    if (p && p.inVeh && m.inVeh && p.ship === m.ship){
      if (p.hull != null && m.hull != null && p.hull - m.hull > 0.005) this.hitAt = now;
      if (p.faces && m.faces) m.faces.forEach((v, i) => { if ((p.faces![i] ?? 0) - v > 0.03) this.faceHitAt[i] = now; });
    }
    if (p && p.cs !== m.cs && m.cs >= 0 && p.cs >= 0){ this.csFrom = p.cs; this.csAt = now; }
    this.sw.settle(m);
    this.m = m; this.prev = m;
    const auto = autoScene(m, this.memo);
    if (this.manual && this.manualFrom !== auto){ this.manual = null; }   // the situation changed: back to auto
    const next = this.manual ?? auto;
    if (next !== this.scene){ this.scene = next; this.sceneAt = now; for (const s of this.surfaces.values()) if (s.dial && s.kind === "auto") s.tabFor = undefined; }
  }

  kindOf(s: Surface): string {
    if (s.kind !== "auto") return s.kind;
    if (s.dial){ const [d, tab] = dialFor(this.scene, s.slot); if (s.tabFor !== d){ s.tabFor = d; s.tab = tab; } return d; }
    return keyFor(this.scene, s.slot, s.cols, s.rows, s.dials ?? (s.cols === 4 && s.rows === 2));
  }

  private ctx(s: Surface): KeyCtx {
    return { t: (this.now() - this.t0) / 1000, now: this.now(), sw: (k: SwKey) => this.sw.view(k, this.m), hitAt: this.hitAt, faceHitAt: this.faceHitAt, csFrom: this.csFrom, csAt: this.csAt,
      scene: this.scene, manual: !!this.manual, bootAt: Math.max(this.bootAt, this.sceneAt), pressAt: s.pressAt };
  }

  /* draw one surface; returns the SVG (tests and the preview use it) */
  svgOf(s: Surface): { svg: string; anim: boolean } {
    const now = this.now(), t = (now - this.t0) / 1000;
    if (s.neo) return neoSvg(this.m, { t, now, tab: 0, sw: (k) => this.sw.view(k, this.m), hitAt: this.hitAt, faceHitAt: this.faceHitAt, csAt: this.csAt, pick: 0, pressAt: 0, scene: this.scene });
    if (s.dial){
      if (this.pick){
        const dials = [...this.surfaces.values()].filter((x) => x.dial && x.device === s.device).sort((a, b) => a.slot - b.slot);
        const i = dials.indexOf(s);
        return { svg: stripPicker(Math.max(0, i), this.pick.i, this.manual ?? "auto", t), anim: true };
      }
      const kind = this.kindOf(s), d = DIALS[kind];
      if (d && s.tab >= d.tabs.length) s.tab = 0;
      return stripSvg(kind, this.m, { t, now, tab: s.tab, sw: (k) => this.sw.view(k, this.m), hitAt: this.hitAt, faceHitAt: this.faceHitAt, csAt: this.csAt, pick: 0, pressAt: s.pressAt }, s.slot);
    }
    return keySvg(this.kindOf(s), this.m, this.ctx(s), s.slot);
  }

  /* every 100 ms: redraw what changed */
  frame(): void {
    if (this.m.link === "demo") this.update();      // the demo moves at the frame rate, not the (slower) poll's
    const now = this.now();
    for (const s of this.surfaces.values()){
      if (s.busy) continue;
      // a face that only shows changing numbers redraws up to 5 times a second; an animation, 10 (4 when calm)
      const gap = s.anim ? (this.settings.calm ? 250 : 0) : 190;   // calm: animations at 4 frames a second
      if (now - (s.drawnAt ?? 0) < gap && now - s.pressAt > 400) continue;
      const { svg, anim } = this.svgOf(s);
      s.anim = anim;
      if (svg === s.last) continue;
      s.last = svg; s.busy = true; s.drawnAt = now;
      const img = this.image(s.px && !s.dial && !s.neo ? svg.replace('width="144" height="144"', `width="${s.px}" height="${s.px}"`) : svg);
      s.draw(img).catch(() => {}).finally(() => { s.busy = false; });
    }
  }

  /* ------------------------------------------------------------ input */
  async keyDown(s: Surface): Promise<void> {
    s.pressAt = this.now();
    const kind = this.kindOf(s);
    if (kind === "scene" || kind === "slup" || kind === "sldn"){ s.holdAt = this.now(); s.holdKind = kind; return; }
    const k = KEY_SWITCH[kind];
    if (k) await this.sw.press(k, this.m);
  }
  /* the speed limiter keys send on release: a tap is one step, a hold keeps stepping for as long as it was held (up to 3 s) */
  async keyUp(s: Surface): Promise<void> {
    const kind = s.holdKind ?? this.kindOf(s); s.holdKind = undefined;
    if (kind === "slup" || kind === "sldn"){
      const held = this.now() - (s.holdAt ?? this.now());
      await this.sw.press(kind, this.m, false, held > 300 ? held : 0);
      return;
    }
    if (kind !== "scene") return;
    const held = this.now() - (s.holdAt ?? this.now());
    if (held > 600) this.setManual(null);
    else this.setManual(SCENES[(SCENES.indexOf(this.scene) + 1) % SCENES.length]);
  }
  setManual(sc: Scene | null): void {
    this.manual = sc; this.manualFrom = sc ? autoScene(this.m, this.memo) : null;
    const next = sc ?? autoScene(this.m, this.memo);
    if (next !== this.scene){ this.scene = next; this.sceneAt = this.now(); for (const x of this.surfaces.values()) if (x.dial && x.kind === "auto") x.tabFor = undefined; }
  }

  dialDown(s: Surface): void { s.pressAt = this.now(); s.downAt = this.now(); s.turned = false; }
  dialRotate(s: Surface, ticks: number, pressed: boolean): void {
    if (pressed && s.kind === "auto"){
      // push and turn: pick a scene on every dial
      const n = SCENES.length + 1;
      if (!this.pick) this.pick = { dial: s.id, i: this.manual ? SCENES.indexOf(this.manual) + 1 : 0, turned: false };
      this.pick.i = ((this.pick.i + ticks) % n + n) % n; this.pick.turned = true; s.turned = true;
      return;
    }
    if (pressed){ s.turned = true; return; }
    if (this.kindOf(s) === "limiter"){ this.step(ticks); return; }
    const d = DIALS[this.kindOf(s)];
    if (d) s.tab = ((s.tab + ticks) % d.tabs.length + d.tabs.length) % d.tabs.length;
  }
  async dialUp(s: Surface): Promise<void> {
    if (this.pick && this.pick.dial === s.id){
      const i = this.pick.i; this.pick = null;
      this.setManual(i === 0 ? null : SCENES[i - 1]);
      return;
    }
    if (s.turned) return;
    const kind = this.kindOf(s);
    if (kind === "nav" && DIALS.nav.tabs[s.tab] === "QT") await this.sw.press("mode", this.m, true);
    else if (kind === "nav") s.tab = DIALS.nav.tabs.indexOf("QT");
    else if (kind === "power") await this.sw.press(POWER_ITEMS[s.tab][0], this.m);
  }
  /* the limiter dial: each click is one step, sent one after another (at most 10 waiting either way) */
  steps = 0; stepping = false;
  step(ticks: number): void {
    if (this.steps !== 0 && Math.sign(ticks) !== Math.sign(this.steps)) this.steps = 0;   // a turn back cancels what's waiting
    this.steps = Math.max(-10, Math.min(10, this.steps + ticks));
    if (this.stepping) return;
    this.stepping = true;
    const next = async (): Promise<void> => {
      while (this.steps !== 0){
        const k: SwKey = this.steps > 0 ? "slup" : "sldn";
        this.steps -= Math.sign(this.steps);
        const r = await this.sw.press(k, this.m);
        if (r === "said"){ this.steps = 0; break; }
        await new Promise((res) => setTimeout(res, 140));
      }
      this.stepping = false;
    };
    next().catch(() => { this.stepping = false; this.steps = 0; });
  }
  /* a tap on the strip: on a tab or a power group, picks it; anywhere else, the next tab. A long touch: scene back to auto. */
  touch(s: Surface, long: boolean, x = -1, y = -1): void {
    s.pressAt = this.now();
    if (long){ if (s.kind === "auto") this.setManual(null); return; }
    const kind = this.kindOf(s), d = DIALS[kind];
    if (!d) return;
    if (kind === "power" && x >= 0){ s.tab = Math.max(0, Math.min(d.tabs.length - 1, Math.floor((x - 6) / 47.5))); return; }
    if (y >= 0 && y < 24 && x >= 0){ const i = tabAt(d.tabs, x); if (i >= 0){ s.tab = i; return; } }
    s.tab = (s.tab + 1) % d.tabs.length;
  }
}

/* Builds the plugin folder's generated files: manifest.json, the touch-strip layout, and the pictures the Stream Deck app
   shows before the plugin runs (action list icons, default key and strip images). Run by tools/build.mjs. */

import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KEY_ACTIONS, DIAL_ACTIONS } from "../src/scenes.js";
import { readModel } from "../src/model.js";
import { demoState } from "../src/demo.js";
import { keySvg } from "../src/draw/keys.js";
import { stripSvg, neoSvg } from "../src/draw/strips.js";
import { ICON, C, svg as svgDoc, arcPath } from "../src/draw/svg.js";
import { startRenderer, toPng } from "../src/render.js";
import { Switches } from "../src/control.js";

const ROOT = process.argv[2];
const PLUGIN = join(ROOT, "xyz.kinaimma.etherlink.sdPlugin");
const UUID = "xyz.kinaimma.etherlink";
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

await startRenderer(PLUGIN);
mkdirSync(join(PLUGIN, "imgs", "actions"), { recursive: true });
mkdirSync(join(PLUGIN, "imgs", "keys"), { recursive: true });

/* action list icons: white line art on clear (the app tints them) */
const ICON_OF: Record<string, string> = { auto: "link", atc: "hangar", slup: "lim", sldn: "lim", limiter: "lim", mode: "hdg", gear: "gear", lights: "light", pp: "pwr", wpn: "wpn", thr: "thr", shd: "shd", doors: "door", locks: "lock",
  ready: "ready", vtol: "vtol", ship: "ship", shields: "shd", hull: "ship", quantum: "qt", qtdest: "pin", eta: "qt", speed: "hdg", alt: "hdg", vsi: "vtol", hdg: "hdg",
  gload: "hdg", boost: "thr", h2: "h2", qf: "h2", cms: "wpn", lamp_hit: "warn", lamp_misl: "warn", lamp_prox: "warn", lamp_shld: "warn", lamp_qdrv: "warn", alert: "warn",
  cs: "shd", loc: "pin", contract: "ctr", hp: "heart", o2: "o2", hr: "heart", temp: "heart", uec: "ctr", fps: "link", status: "link", scene: "link",
  instr: "hdg", nav: "pin", power: "pwr", pilot: "shd", vitals: "heart", game: "link" };
const uuidOf = (k: string) => k.replace(/_/g, "-");
const listIcon = (name: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24"><path d="${ICON[name] || ICON.link}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/* default key pictures: each face drawn from the demo at a moment that shows it well */
const DEMO_AT: Record<string, number> = { quantum: 113, qtdest: 113, eta: 114, alert: 62, lamp_hit: 55, lamp_misl: 62, shields: 60, hull: 70, cs: 20, hp: 10, o2: 10, hr: 10, temp: 10, loc: 10, contract: 10, uec: 10, status: 10, gear: 32, vtol: 60 };
const sw = new Switches(async () => ({ status: "OK" }));
/* the picture at 1x and 2x, as the app wants */
function both(path: string, svgText: string, w: number, h: number): void {
  const big = svgText.replace(/^<svg ([^>]*?)width="(\d+)" height="(\d+)"/, `<svg $1width="${w * 2}" height="${h * 2}"`);
  const small = svgText.replace(/^<svg ([^>]*?)width="(\d+)" height="(\d+)"/, `<svg $1width="${w}" height="${h}"`);
  writeFileSync(path + ".png", Buffer.from(toPng(small))); writeFileSync(path + "@2x.png", Buffer.from(toPng(big)));
}
function keySvgOf(kind: string): string {
  const T = DEMO_AT[kind] ?? 60;
  const m = readModel(demoState(T), "live", Date.now());
  const ctx = { t: 1.3, now: Date.now(), sw: (k: any) => sw.view(k, m), hitAt: 0, faceHitAt: [0, 0, 0, 0], csFrom: 0, csAt: 0, scene: "flight" as const, manual: false, bootAt: 0, pressAt: 0 };
  return keySvg(kind === "auto" ? "ship" : kind, m, ctx, 3).svg;
}
function stripSvgOf(kind: string): string {
  const m = readModel(demoState(kind === "vitals" || kind === "pilot" ? 14 : 60), "live", Date.now());
  return stripSvg(kind === "auto" ? "instr" : kind, m, { t: 1.3, now: Date.now(), tab: 0, sw: (k: any) => sw.view(k, m), hitAt: 0, faceHitAt: [0, 0, 0, 0], csAt: 0, pick: 0, pressAt: 0 }).svg;
}

const actions: any[] = [];
for (const [kind, name, tip] of KEY_ACTIONS){
  writeFileSync(join(PLUGIN, "imgs", "actions", `key-${kind}.svg`), listIcon(ICON_OF[kind] || "link"));
  both(join(PLUGIN, "imgs", "keys", `key-${kind}`), keySvgOf(kind), 72, 72);
  actions.push({ Name: name, UUID: `${UUID}.key.${uuidOf(kind)}`, Icon: `imgs/actions/key-${kind}`, Tooltip: tip, Controllers: ["Keypad"],
    States: [{ Image: `imgs/keys/key-${kind}`, ShowTitle: false }], UserTitleEnabled: false, SupportedInMultiActions: false, DisableAutomaticStates: true });
}
for (const [kind, name, tip, trig] of DIAL_ACTIONS){
  writeFileSync(join(PLUGIN, "imgs", "actions", `dial-${kind}.svg`), listIcon(ICON_OF[kind] || "link"));
  both(join(PLUGIN, "imgs", "keys", `dial-${kind}`), stripSvgOf(kind), 200, 100);
  actions.push({ Name: name, UUID: `${UUID}.dial.${uuidOf(kind)}`, Icon: `imgs/actions/dial-${kind}`, Tooltip: tip, Controllers: ["Encoder"],
    Encoder: { layout: "layouts/strip.json", TriggerDescription: trig, background: `imgs/keys/dial-${kind}` },
    States: [{ Image: `imgs/keys/dial-${kind}`, ShowTitle: false }], UserTitleEnabled: false, SupportedInMultiActions: false });
}

/* the Neo's infobar (Stream Deck 7.6): one action, display only */
{
  const m = readModel(demoState(60), "live", Date.now());
  const pic = neoSvg(m, { t: 1.3, now: Date.now(), tab: 0, sw: (k: any) => sw.view(k, m), hitAt: 0, faceHitAt: [0, 0, 0, 0], csAt: 0, pick: 0, pressAt: 0, scene: "flight" }).svg;
  writeFileSync(join(PLUGIN, "imgs", "actions", "neo-auto.svg"), listIcon("link"));
  both(join(PLUGIN, "imgs", "keys", "neo-auto"), pic, 232, 50);
  actions.push({ Name: "Neo infobar", UUID: `${UUID}.neo.auto`, Icon: "imgs/actions/neo-auto", Tooltip: "Follows the scene: your ship, quantum, landing or vitals.", Controllers: ["Neo"],
    States: [{ Image: "imgs/keys/neo-auto", ShowTitle: false }], UserTitleEnabled: false, SupportedInMultiActions: false });
}

/* the plugin and category pictures: Ether Link's mark on the deck */
const markSvg = (size: number, bg: boolean) => svgDoc(size, size,
  (bg ? `<rect width="${size}" height="${size}" rx="${size * 0.12}" fill="${C.bg1}"/>` : "") +
  `<g transform="scale(${size / 100})"><path d="${arcPath(50, 50, 30, 200, 340)}" fill="none" stroke="${bg ? C.c : "#fff"}" stroke-width="7" stroke-linecap="round"/>` +
  `<path d="${arcPath(50, 50, 30, 20, 160)}" fill="none" stroke="${bg ? C.c : "#fff"}" stroke-width="7" stroke-linecap="round"/><circle cx="50" cy="50" r="7" fill="${bg ? C.c2 : "#fff"}"/></g>`);
writeFileSync(join(PLUGIN, "imgs", "category.svg"), markSvg(28, false));
both(join(PLUGIN, "imgs", "plugin"), markSvg(256, true), 256, 256);

writeFileSync(join(PLUGIN, "layouts", "strip.json"), JSON.stringify({
  $schema: "https://schemas.elgato.com/streamdeck/plugins/layout.json", id: `${UUID}.strip`,
  items: [{ key: "canvas", type: "pixmap", rect: [0, 0, 200, 100], value: "" }],
}, null, 2) + "\n");
writeFileSync(join(PLUGIN, "layouts", "neo.json"), JSON.stringify({
  $schema: "https://schemas.elgato.com/streamdeck/plugins/layout.json", id: `${UUID}.neo`, controller: "Neo",
  items: [{ key: "canvas", type: "pixmap", rect: [0, 0, 232, 50], value: "" }],
}, null, 2) + "\n");

const manifest = {
  $schema: "https://schemas.elgato.com/streamdeck/plugins/manifest.json",
  UUID, Name: "Ether Link", Version: pkg.version + ".0", Author: "KinaImma",
  Description: "Unofficial Star Citizen deck for Ether Link, in Interlink's look: your ship, quantum, CrimeStat and more, the Flight page's ship switches, the hangar request and the speed limiter. " +
    "Talks only to Ether Link on this PC. Not made or endorsed by Cloud Imperium Games or Roberts Space Industries. Free.",
  Category: "Ether Link", CategoryIcon: "imgs/category", Icon: "imgs/plugin",
  CodePath: "bin/plugin.js", PropertyInspectorPath: "ui/settings.html",
  SDKVersion: 3, Software: { MinimumVersion: "7.6" }, Nodejs: { Version: "24", Debug: "disabled" },
  OS: [{ Platform: "windows", MinimumVersion: "10" }],
  Actions: actions,
};
writeFileSync(join(PLUGIN, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`manifest: ${actions.length} actions`);

/* ------------------------------------------------------------------ ready-made profiles, one per deck
   Each is one page: Auto keys everywhere and Auto dials, so the deck changes with the scene by itself. The bundle format
   and the decks' model ids follow Elgato's published schema and their own bundled profiles (format notes only).
   Only the Stream Deck + has been seen on hardware so far (KinaImma's). */
import { createHash } from "node:crypto";
import { zipStore } from "./zip.mjs";
import { pageDir } from "../src/pagedir.js";

const DECKS: { name: string; model: string; type: number; cols: number; rows: number; dials: string[] }[] = [
  { name: "Ether Link Plus", model: "20GBD9901", type: 7, cols: 4, rows: 2, dials: ["0,0", "1,0", "2,0", "3,0"] },
  { name: "Ether Link MK2", model: "20GBA9901", type: 0, cols: 5, rows: 3, dials: [] },
  { name: "Ether Link XL", model: "20GAT9901", type: 2, cols: 8, rows: 4, dials: [] },
  { name: "Ether Link Mini", model: "20GAI9901", type: 1, cols: 3, rows: 2, dials: [] },
  { name: "Ether Link Neo", model: "20GBJ9901", type: 9, cols: 4, rows: 2, dials: [] },
  { name: "Ether Link Plus XL", model: "20GBX9901", type: 13, cols: 9, rows: 4, dials: ["0,0", "1,0", "2,0", "3,0", "4,0", "5,0"] },
  { name: "Ether Link Galleon", model: "GRETSCH", type: 12, cols: 3, rows: 4, dials: ["0,0", "1,0", "0,1", "1,1"] },
  { name: "Ether Link Mobile", model: "VSD/WiFi", type: 3, cols: 5, rows: 3, dials: [] },
];
const uuid = (...parts: string[]) => { const h = createHash("sha256").update(parts.join("\u0000")).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };
const pluginRef = { Name: "Ether Link", UUID, Version: pkg.version + ".0" };
const entry = (profile: string, page: string, at: string, act: string, name: string) =>
  ({ ActionID: uuid(profile, page, at, act), UUID: act, Plugin: pluginRef, Name: name, Settings: {}, State: 0, States: [{}] });
const profiles: any[] = [];
mkdirSync(join(PLUGIN, "profiles"), { recursive: true });
for (const d of DECKS){
  const inner = uuid(d.name, "archive"), page = uuid(d.name, "page", "Ether Link"), blank = uuid(d.name, "default actions");
  const files: [string, Buffer][] = [];
  const keys: Record<string, any> = {};
  for (let r = 0; r < d.rows; r++) for (let c = 0; c < d.cols; c++) keys[`${c},${r}`] = entry(d.name, page, `${c},${r}`, `${UUID}.key.auto`, "Auto key");
  const ctrls: any[] = [{ Actions: keys, Type: "Keypad" }];
  if (d.dials.length){ const enc: Record<string, any> = {}; for (const at of d.dials) enc[at] = entry(d.name, page, "dial " + at, `${UUID}.dial.auto`, "Auto dial"); ctrls.push({ Actions: enc, Type: "Encoder" }); }
  const pfx = `${inner}.sdProfile`;
  files.push([`${pfx}/Profiles/${pageDir(page)}/manifest.json`, Buffer.from(JSON.stringify({ Controllers: ctrls, Icon: "", Name: "Ether Link" }, null, 2) + "\n")]);
  files.push([`${pfx}/Profiles/${pageDir(blank)}/manifest.json`, Buffer.from(JSON.stringify({ Controllers: [{ Actions: null, Type: "Keypad" }, ...(d.dials.length ? [{ Actions: null, Type: "Encoder" }] : [])], Icon: "", Name: "" }, null, 2) + "\n")]);
  files.push([`${pfx}/manifest.json`, Buffer.from(JSON.stringify({ Device: { Model: d.model, UUID: "" }, InstalledByPluginUUID: UUID, Name: d.name,
    Pages: { Current: page, Default: blank, Pages: [page] }, PreconfiguredName: d.name, Version: "2.0" }, null, 2) + "\n")]);
  writeFileSync(join(PLUGIN, "profiles", `${d.name}.streamDeckProfile`), zipStore(files));
  profiles.push({ Name: `profiles/${d.name}`, DeviceType: d.type, Readonly: false, DontAutoSwitchWhenInstalled: true });
}
const man = JSON.parse(readFileSync(join(PLUGIN, "manifest.json"), "utf8"));
man.Profiles = profiles;
writeFileSync(join(PLUGIN, "manifest.json"), JSON.stringify(man, null, 2) + "\n");
console.log(`profiles: ${profiles.length}`);

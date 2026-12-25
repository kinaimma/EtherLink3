import { test } from "node:test";
import assert from "node:assert/strict";
import { readModel, autoScene } from "../src/model.js";
import { demoState } from "../src/demo.js";
import { Switches, APPROVED, SW_KEYS, swOn } from "../src/control.js";
import { keyFor, dialFor, fillKeys, KEY_ACTIONS, DIAL_ACTIONS, PLUS_KEYS, MK2_KEYS } from "../src/scenes.js";
import { KEY_FACES } from "../src/draw/keys.js";
import { DIALS } from "../src/draw/strips.js";
import { Hub } from "../src/hub.js";
import { pageDir } from "../src/pagedir.js";

const live = (T: number, patch?: (f: any) => void) => { const st = demoState(T); st.status = "live"; st.switches = true; patch?.(st.frame); return readModel(st, "live", 1_000_000); };

test("the demo reads like Interlink: on foot, flight, combat, quantum, landing", () => {
  const scene = (T: number) => autoScene(live(T), { combatUntil: 0 });
  assert.equal(scene(10), "foot");
  assert.equal(scene(27), "landing");            // sat down, landed
  assert.equal(scene(45), "flight");
  assert.equal(scene(60), "combat");
  assert.equal(scene(103), "quantum");           // NAV: spooling
  assert.equal(scene(114), "quantum");           // in travel
  const m = live(114);
  assert.equal(m.qt.state, "travel"); assert.equal(m.spdU, "km/s"); assert.ok(m.spd > 0);
  assert.equal(live(14).cs, 1); assert.equal(live(20).cs, 2); assert.equal(live(10).cs, 0);
});

test("combat stays up for a while after the last hit", () => {
  const memo = { combatUntil: 0 };
  const hot = live(60); assert.equal(autoScene(hot, memo), "combat");
  const calm = live(90); calm.now = hot.now + 10_000; assert.equal(autoScene(calm, memo), "combat");
  calm.now = hot.now + 25_000; assert.equal(autoScene(calm, memo), "flight");
});

test("every key and dial named in a scene or the manifest has a face", () => {
  for (const [k] of KEY_ACTIONS) if (k !== "auto") assert.ok(KEY_FACES[k], "key face " + k);
  for (const [k] of DIAL_ACTIONS) if (k !== "auto") assert.ok(DIALS[k], "dial " + k);
  for (const L of [PLUS_KEYS, MK2_KEYS]) for (const keys of Object.values(L)) for (const k of keys) assert.ok(KEY_FACES[k], "scene key " + k);
  for (const sc of ["flight", "combat", "quantum", "landing", "foot"] as const){
    for (const [c, r, d] of [[3, 2, false], [8, 4, false], [9, 4, true], [3, 4, true], [4, 2, false], [5, 3, false]] as [number, number, boolean][]){
      const keys = fillKeys(sc, c * r, c, d);
      assert.equal(keys.length, c * r); assert.equal(keys[c * r - 1], "alert");
      for (const k of keys) assert.ok(KEY_FACES[k], `${c}x${r} ${sc} ${k}`);
      if (!d) assert.ok(keys.includes("scene"), `${c}x${r} has a scene key`);
      assert.equal(new Set(keys.filter((k) => k !== "blank")).size, keys.filter((k) => k !== "blank").length, `${c}x${r} ${sc} no key twice`);
    }
    for (let i = 0; i < 6; i++) assert.ok(DIALS[dialFor(sc, i)[0]]);
  }
  assert.equal(keyFor("flight", 0, 4, 2, true), "ship");
  assert.equal(keyFor("flight", 4, 5, 3), "scene");
});

test("switches: only the approved list, power asks twice, shields stay off in NAV, demo never sends", async () => {
  for (const name of APPROVED) assert.ok(!/self_destruct|eject|emergency|speed_limiter_toggle|quantum_travel/.test(name), name);
  let t = 0; const sent: string[] = [];
  const sw = new Switches(async (n) => { sent.push(n); return { status: "OK" }; }, () => t);
  const m = live(60);
  for (const k of SW_KEYS) assert.equal(typeof swOn(k, m), "boolean");
  assert.equal(await sw.press("pp", m), "armed"); assert.equal(sent.length, 0);
  t = 200; assert.equal(await sw.press("pp", m), "none");         // a bounce
  t = 1000; assert.equal(await sw.press("pp", m), "sent"); assert.deepEqual(sent, ["v_power_set_off"]);
  t = 9000; sw.settle(m); assert.equal(sw.view("pp", m).msg, "NO CHANGE");
  const nav = live(103); t = 20000;
  assert.equal(await sw.press("shd", nav), "said"); assert.equal(sw.view("shd", nav).msg, "OFF IN NAV");
  assert.equal(await sw.press("gear", m), "sent"); assert.equal(sent.at(-1), "v_deploy_landing_system");
  const demo = readModel(demoState(60), "demo", 0); t = 30000;
  assert.equal(await sw.press("lights", demo), "said"); assert.equal(sent.length, 2);
  const off = live(60); off.switchesOn = false; off.switches = false; t = 40000;
  assert.equal(await sw.press("lights", off), "said"); assert.equal(sw.view("lights", off).msg, "CONTROLS OFF");
});

test("hangar request and speed limiter (approved 12-21): one press each, a held limiter key sends its hold, the dial queues steps", async () => {
  let t = 0; const sent: [string, number | undefined][] = [];
  const sw = new Switches(async (n, h) => { sent.push([n, h]); return { status: "OK" }; }, () => t);
  const m = live(45);
  assert.equal(await sw.press("atc", m), "sent"); assert.deepEqual(sent.at(-1), ["v_atc_request", undefined]);
  t = 500; sw.settle(m); assert.ok(sw.view("atc", m).pending);
  t = 1200; sw.settle(m); assert.ok(!sw.view("atc", m).pending); assert.ok(sw.view("atc", m).litAgo < 1000);
  assert.equal(await sw.press("slup", m), "sent"); assert.equal(await sw.press("slup", m), "sent");   // steps don't wait for each other
  assert.equal(await sw.press("sldn", m, false, 9000), "sent"); assert.deepEqual(sent.at(-1), ["v_ifcs_speed_limiter_down", 3000]);
  const foot = live(10); assert.equal(await sw.press("atc", foot), "said"); assert.equal(sw.view("atc", foot).msg, "NOT IN A SHIP");
  // the hub: a held key sends on release with the hold; the dial sends one step per click, in order
  let clock = 0; const names: [string, number | undefined][] = [];
  const link: any = { state: "up", last: { status: "live", switches: true, switchesOn: true, frame: demoState(45).frame }, poll: async () => {}, action: async (n: string, h?: number) => { names.push([n, h]); return { status: "OK" }; } };
  const hub = new Hub(link, (s) => s, () => clock); hub.update();
  const key = { id: "k", dial: false, kind: "slup", slot: 0, cols: 4, rows: 2, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
  await hub.keyDown(key); assert.equal(names.length, 0);
  clock = 1200; await hub.keyUp(key); assert.deepEqual(names.at(-1), ["v_ifcs_speed_limiter_up", 1200]);
  clock = 2000; await hub.keyDown(key); clock = 2100; await hub.keyUp(key); assert.deepEqual(names.at(-1), ["v_ifcs_speed_limiter_up", undefined]);
  const dial = { id: "d", dial: true, kind: "limiter", slot: 0, cols: 4, rows: 1, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
  names.length = 0; hub.dialRotate(dial, -3, false);
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(names.map((x) => x[0]), ["v_ifcs_speed_limiter_down", "v_ifcs_speed_limiter_down", "v_ifcs_speed_limiter_down"]);
});

test("the Neo infobar draws every scene", async () => {
  const { neoSvg } = await import("../src/draw/strips.js");
  for (const T of [10, 27, 45, 60, 103, 114, 140]){
    const m = live(T);
    for (const scene of ["flight", "combat", "quantum", "landing", "foot"] as const){
      const { svg } = neoSvg(m, { t: 1, now: 1_000_000, tab: 0, sw: () => ({ on: false, pending: false, armed: false, msg: "", usable: true, litAgo: Infinity }), hitAt: 0, faceHitAt: [0, 0, 0, 0], csAt: 0, pick: 0, pressAt: 0, scene });
      assert.ok(svg.startsWith('<svg') && svg.includes('width="232" height="50"') && !/NaN|undefined/.test(svg), `${scene} at ${T}`);
    }
  }
  for (const l of ["offline", "off", "nogame", "demo"] as const) assert.ok(!/NaN|undefined/.test(neoSvg(readModel(l === "demo" ? demoState(60) : null, l, 0), { t: 1, now: 0, tab: 0, sw: () => ({ on: false, pending: false, armed: false, msg: "", usable: true, litAgo: Infinity }), hitAt: 0, faceHitAt: [0, 0, 0, 0], csAt: 0, pick: 0, pressAt: 0, scene: "flight" }).svg));
});

test("the deck draws every face in every state without throwing", () => {
  let clock = 0;
  const link: any = { state: "up", last: { status: "waiting" }, poll: async () => {}, action: async () => ({ status: "OK" }) };
  const hub = new Hub(link, (s) => s, () => clock); hub.demoT0 = 0;
  const kinds = Object.keys(KEY_FACES), dials = Object.keys(DIALS);
  kinds.forEach((k, i) => hub.surfaces.set("k" + i, { id: "k" + i, dial: false, kind: k, slot: i % 8, cols: 4, rows: 2, device: "d", tab: 0, pressAt: 0, draw: async () => {} }));
  dials.forEach((k, i) => hub.surfaces.set("d" + i, { id: "d" + i, dial: true, kind: k, slot: i % 4, cols: 4, rows: 1, device: "d", tab: 0, pressAt: 0, draw: async () => {} }));
  for (const T of [0, 10, 20, 27, 30, 33, 45, 55, 60, 62, 70, 90, 101, 104, 106, 110, 112, 114, 119.8, 120.5, 130, 136, 140, 150]){
    clock = T * 1000; hub.update();
    for (const s of hub.surfaces.values()){
      for (let tab = 0; tab < 6; tab++){ s.tab = tab; const { svg } = hub.svgOf(s); assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"), s.kind); assert.ok(!/NaN|undefined/.test(svg), `${s.kind} at ${T}: ${svg.match(/.{40}(NaN|undefined).{20}/)?.[0]}`); }
    }
  }
  for (const st of ["offline", "off"]){ link.state = st; hub.update(); for (const s of hub.surfaces.values()) assert.ok(!/NaN|undefined/.test(hub.svgOf(s).svg)); }
});

test("text from the game can't break the picture", () => {
  const m = live(10, (f) => { f.actor.state.tracked_contract.details.title = `</text><script>x</script> & "quoted"`; f.actor.state.location.hierarchy = [{ display_name: "<b>Lorville & co</b>" }]; });
  let clock = 0;
  const link: any = { state: "up", last: null, poll: async () => {}, action: async () => ({}) };
  const hub = new Hub(link, (s) => s, () => clock); hub.m = m;
  for (const k of ["contract", "loc"]){
    const s = { id: k, dial: false, kind: k, slot: 1, cols: 4, rows: 2, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
    const svg = hub.svgOf(s).svg;
    assert.ok(!svg.includes("<script>") && !svg.includes("<b>"), svg);
  }
});

test("the scene picker: push and turn picks, release sets it, a new situation goes back to auto", async () => {
  let clock = 60_000;
  const link: any = { state: "up", last: { status: "waiting" }, poll: async () => {}, action: async () => ({ status: "OK" }) };
  const hub = new Hub(link, (s) => s, () => clock); hub.demoT0 = 0; hub.update();
  assert.equal(hub.scene, "combat");
  const d = { id: "d0", dial: true, kind: "auto", slot: 0, cols: 4, rows: 1, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
  hub.surfaces.set("d0", d);
  hub.dialDown(d); hub.dialRotate(d, 1, true); assert.ok(hub.pick); await hub.dialUp(d);
  assert.equal(hub.manual, "flight"); assert.equal(hub.scene, "flight");
  clock = 104_000; for (let t = 60; t <= 104; t += 1){ clock = t * 1000; hub.update(); }
  assert.equal(hub.manual, null); assert.equal(hub.scene, "quantum");
});

test("profile page folders are named the way the Stream Deck app names them", () => {
  // pairs the app itself wrote (published alongside Elgato-format profile bundles)
  for (const p of ["192bcafe-044c-4650-ba51-f346d132d7b1 34LSLWG49H351EIHVD3D2CMNM4Z", "478ea26d-e256-4a38-8c9a-934f673255f0 8V7A4RF2AP53H34QID7MECILV0Z",
    "b9f2948a-c0e1-4b74-bd69-081ba9daff42 N7P992M0S55N9FB910DQJMNW88Z", "f75031d0-c296-4139-a8a3-38454f24c873 VT833K62IP0JJA53712KV968ECZ"]){
    const [id, dir] = p.split(" "); assert.equal(pageDir(id), dir);
  }
});

test("a tap on the strip picks the tab or power group under it", async () => {
  const { tabAt } = await import("../src/draw/strips.js");
  const tabs = ["SPD", "ALT", "HDG", "V/S", "G", "BST"];
  assert.equal(tabAt(tabs, 190), 5); assert.equal(tabAt(tabs, 5), -1);
  const link: any = { state: "up", last: { status: "waiting" }, poll: async () => {}, action: async () => ({ status: "OK" }) };
  const hub = new Hub(link, (s) => s, () => 0);
  const p = { id: "p", dial: true, kind: "power", slot: 0, cols: 4, rows: 1, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
  hub.touch(p, false, 150, 60); assert.equal(p.tab, 3);
  const i = { id: "i", dial: true, kind: "instr", slot: 0, cols: 4, rows: 1, device: "d", tab: 0, pressAt: 0, draw: async () => {} };
  hub.touch(i, false, 190, 12); assert.equal(i.tab, 5);
  hub.touch(i, false, 100, 60); assert.equal(i.tab, 0);
});

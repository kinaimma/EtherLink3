/* What each "Auto" key and dial shows in each scene. KinaImma's plan (streamdeck-plan.md): Stream Deck + first (8 keys,
   4 dials), then the 15-key MK.2; every other deck is filled from a list, most needed first. */

import type { Scene } from "./model.js";

export const PLUS_KEYS: Record<Scene, string[]> = {
  flight:  ["ship", "mode", "gear", "lights", "pp", "ready", "doors", "alert"],
  combat:  ["shields", "hull", "lamp_hit", "lamp_misl", "wpn", "shd", "cms", "alert"],
  quantum: ["quantum", "qtdest", "eta", "qf", "mode", "gear", "loc", "alert"],
  landing: ["gear", "lights", "vtol", "doors", "atc", "alt", "vsi", "alert"],
  foot:    ["hp", "o2", "cs", "loc", "contract", "hr", "uec", "status"],
};
export const PLUS_DIALS: Record<Scene, [string, number][]> = {    // [dial, starting tab]
  flight:  [["instr", 0], ["ship", 0], ["nav", 0], ["power", 0]],
  combat:  [["instr", 0], ["ship", 1], ["pilot", 0], ["power", 1]],
  quantum: [["nav", 1], ["instr", 0], ["ship", 2], ["power", 0]],
  landing: [["instr", 1], ["ship", 0], ["nav", 0], ["power", 0]],
  foot:    [["vitals", 0], ["pilot", 0], ["nav", 0], ["game", 0]],
};
export const MK2_KEYS: Record<Scene, string[]> = {
  flight:  ["ship", "mode", "gear", "lights", "scene", "pp", "wpn", "thr", "shd", "ready", "speed", "alt", "quantum", "doors", "alert"],
  combat:  ["shields", "hull", "lamp_hit", "lamp_misl", "scene", "wpn", "shd", "cms", "lamp_prox", "mode", "speed", "gload", "boost", "cs", "alert"],
  quantum: ["quantum", "qtdest", "eta", "qf", "scene", "mode", "gear", "lights", "pp", "shd", "speed", "loc", "h2", "cs", "alert"],
  landing: ["gear", "lights", "vtol", "doors", "scene", "locks", "alt", "vsi", "speed", "mode", "pp", "ready", "loc", "atc", "alert"],
  foot:    ["hp", "o2", "hr", "temp", "scene", "cs", "loc", "contract", "uec", "status", "blank", "blank", "blank", "blank", "alert"],
};

/* Every other deck (Mini, XL, + XL, Neo, Galleon, Mobile, Virtual): its keys filled from these lists, most needed first.
   Warnings always take the last key; a deck with no dials gets a Scene key at the end of the top row. */
export const PRIORITY: Record<Scene, string[]> = {
  flight:  ["ship", "mode", "gear", "lights", "pp", "ready", "doors", "speed", "alt", "quantum", "wpn", "thr", "shd", "locks", "vtol", "atc", "hdg", "vsi", "gload", "boost", "h2", "qf",
            "loc", "cs", "contract", "coupled", "gsafe", "esp", "sldn", "slup", "shields", "hull", "lamp_hit", "lamp_misl", "lamp_prox", "cms", "status", "fps"],
  combat:  ["shields", "hull", "lamp_hit", "lamp_misl", "wpn", "shd", "cms", "mode", "speed", "gload", "boost", "lamp_prox", "lamp_shld", "ship", "thr", "pp", "coupled", "esp",
            "gsafe", "hdg", "vsi", "alt", "h2", "qf", "cs", "loc", "lights", "gear", "doors", "quantum", "status", "fps", "lamp_qdrv", "locks", "ready", "contract"],
  quantum: ["quantum", "qtdest", "eta", "qf", "mode", "gear", "loc", "speed", "shields", "hull", "pp", "shd", "h2", "lights", "cs", "contract", "ship", "alt", "hdg", "lamp_qdrv",
            "wpn", "thr", "doors", "locks", "vsi", "gload", "boost", "status", "fps", "cms", "lamp_hit", "lamp_misl", "lamp_prox", "ready", "coupled", "esp", "gsafe", "vtol"],
  landing: ["gear", "lights", "vtol", "doors", "atc", "locks", "alt", "vsi", "speed", "mode", "pp", "ready", "loc", "hdg", "gsafe", "coupled", "ship", "hull", "shields", "lamp_prox",
            "thr", "wpn", "shd", "h2", "qf", "quantum", "cs", "contract", "boost", "gload", "esp", "status", "fps", "lamp_hit", "lamp_misl", "cms"],
  foot:    ["hp", "o2", "hr", "temp", "cs", "loc", "contract", "uec", "status", "fps"],
};
export function fillKeys(scene: Scene, n: number, cols: number, dials: boolean): string[] {
  const out: string[] = new Array(n).fill("");
  out[n - 1] = "alert";
  if (!dials && n >= 4) out[Math.min(cols, n) - 1] = "scene";
  const list = PRIORITY[scene].filter((k) => k !== "alert");
  let i = 0;
  for (let s = 0; s < n; s++){ if (out[s]) continue; out[s] = list[i++] ?? "blank"; }
  return out;
}

/* the key for a slot, by the deck's shape: the Stream Deck + and the MK.2 have their own layouts */
export function keyFor(scene: Scene, slot: number, cols: number, rows: number, dials = cols === 4 && rows === 2): string {
  if (cols === 4 && rows === 2 && dials) return PLUS_KEYS[scene][slot] ?? "blank";
  if (cols === 5 && rows === 3) return MK2_KEYS[scene][slot] ?? "blank";
  const n = Math.max(1, cols * rows);
  return fillKeys(scene, n, cols, dials)[slot] ?? "blank";
}
const MORE_DIALS = ["limiter", "pilot", "game", "vitals", "nav", "ship", "instr"];
export function dialFor(scene: Scene, slot: number): [string, number] {
  if (slot < 4) return PLUS_DIALS[scene][slot] ?? ["game", 0];
  const used = new Set(PLUS_DIALS[scene].map((d) => d[0]));
  const extra = MORE_DIALS.filter((d) => !used.has(d));
  return [extra[(slot - 4) % extra.length] ?? "game", 0];
}

/* the keys a person can place on their own, by name (the manifest lists them; "auto" follows the scene) */
export const KEY_ACTIONS: [string, string, string][] = [   // [kind, name, tooltip]
  ["auto", "Auto key", "Shows what the moment needs: flight, combat, quantum, landing or on foot."],
  ["mode", "Master mode", "NAV or SCM. Press to switch."],
  ["gear", "Landing gear", "Up or down. Press to switch."],
  ["lights", "Lights", "On or off. Press to switch."],
  ["pp", "Power", "The ship's power. Press twice to turn it off."],
  ["wpn", "Weapons power", "Press twice to turn it off."],
  ["thr", "Thruster power", "Press twice to turn it off."],
  ["shd", "Shield power", "Off in NAV. Press twice to turn it off."],
  ["doors", "Doors", "Open or closed. Press to switch."],
  ["locks", "Door locks", "Locked or unlocked. Press to switch."],
  ["ready", "Flight ready", "Press to make the ship flight ready."],
  ["vtol", "VTOL", "Press to switch."],
  ["atc", "Hangar request", "Asks the station for a hangar or landing pad."],
  ["slup", "Speed limiter up", "Press for one step, hold to keep going."],
  ["sldn", "Speed limiter down", "Press for one step, hold to keep going."],
  ["ship", "Ship", "Name, hull and shields."],
  ["shields", "Shields", "Each shield face. Flashes when hit."],
  ["hull", "Hull", "Hull health."],
  ["quantum", "Quantum drive", "Spool, calibration, alignment and travel."],
  ["qtdest", "Quantum target", "Where the drive is going, and how far."],
  ["eta", "Arrival", "Time left in quantum travel."],
  ["speed", "Speed", "Readout."], ["alt", "Altitude", "Radar altitude near the ground."], ["vsi", "Vertical speed", "Readout."],
  ["hdg", "Heading", "Compass."], ["gload", "G-load", "Readout."], ["boost", "Boost", "Boost reserve."],
  ["h2", "Hydrogen fuel", "Readout."], ["qf", "Quantum fuel", "Readout."], ["cms", "Countermeasures", "Decoys and noise left."],
  ["lamp_hit", "Hit lamp", "Lights when you're hit."], ["lamp_misl", "Missile lamp", "Lights on a missile lock."], ["lamp_prox", "Proximity lamp", "Lights near a collision."],
  ["lamp_shld", "Shield lamp", "Lights when shields are low."], ["lamp_qdrv", "Quantum drive lamp", "Lights on a drive fault."],
  ["alert", "Warnings", "The worst warning right now."],
  ["cs", "CrimeStat", "Your CrimeStat. Lights up when it changes."],
  ["loc", "Location", "Where you are, and the zone."],
  ["contract", "Tracked contract", "Objectives done and time left."],
  ["hp", "Health", "Readout."], ["o2", "Oxygen", "Readout."], ["hr", "Heart rate", "A live heartbeat."], ["temp", "Body temperature", "Readout."],
  ["uec", "aUEC", "Your balance."], ["fps", "Game FPS", "Needs Game Telemetry Debug Info."],
  ["status", "Ether Link", "The link to Ether Link and the game."], ["scene", "Scene", "Press for the next scene, hold to go back to auto."],
];
export const DIAL_ACTIONS: [string, string, string, Record<string, string>][] = [   // [kind, name, tooltip, trigger descriptions]
  ["auto", "Auto dial", "Follows the scene. Push and turn to pick a scene.", { Rotate: "Tab", Push: "Action", Touch: "Next tab", LongTouch: "Scene: auto" }],
  ["instr", "Flight instruments", "Speed, altitude, heading, vertical speed, G and boost.", { Rotate: "Tab", Touch: "Next tab" }],
  ["ship", "Ship", "Hull and shields, fuel, weapons.", { Rotate: "Tab", Touch: "Next tab" }],
  ["nav", "Navigation", "Where you are, the quantum drive and your contract. Push twice to switch NAV / SCM.", { Rotate: "Tab", Push: "NAV / SCM (twice)", Touch: "Next tab" }],
  ["power", "Power", "Turn to pick, push to switch. Push twice to turn off.", { Rotate: "Pick", Push: "Switch", Touch: "Pick next" }],
  ["limiter", "Speed limiter", "Turn to step the speed limiter up or down.", { Rotate: "Step" }],
  ["pilot", "Pilot", "CrimeStat, handle and balance.", {}],
  ["vitals", "Vitals", "Heartbeat, health, oxygen and temperature.", {}],
  ["game", "Ether Link", "The link, frame rate and ping.", {}],
];

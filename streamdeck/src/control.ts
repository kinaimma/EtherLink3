/* Ship switches from the deck: the same approved list, the same rules and the same confirmations as Interlink's Flight
   page (deck.js SWACT / swState / sendSwitch). Ether Link checks the list again before anything reaches the game.
   A switch shows its new state only when telemetry confirms it. */

import type { Model } from "./model.js";

export type SwKey = "nav" | "scm" | "mode" | "gear" | "lights" | "pp" | "wpn" | "thr" | "shd" | "doors" | "locks" | "ready" | "vtol" | "coupled" | "gsafe" | "esp" | "atc" | "slup" | "sldn";
export const SW_KEYS: SwKey[] = ["nav", "scm", "mode", "gear", "lights", "pp", "wpn", "thr", "shd", "doors", "locks", "ready", "vtol", "coupled", "gsafe", "esp", "atc", "slup", "sldn"];
/* presses with nothing to confirm in telemetry: done once the game says OK */
const ONE_SHOT = new Set<SwKey>(["ready", "esp", "atc", "slup", "sldn"]);
/* the speed limiter's steps: no wait between them (a dial turns several at once) */
const STEP = new Set<SwKey>(["slup", "sldn"]);

/* the action each switch sends, from its current state (set on / set off, never a toggle where the game has both) */
const ACT: Record<SwKey, (on: boolean, m: Model) => string> = {
  nav: () => "v_master_mode_set_nav", scm: () => "v_master_mode_set_scm",
  mode: (_on, m) => m.mode === "NAV" ? "v_master_mode_set_scm" : "v_master_mode_set_nav",
  gear: (on) => on ? "v_retract_landing_system" : "v_deploy_landing_system",
  lights: (on) => on ? "v_lights_off" : "v_lights_on",
  pp: (on) => on ? "v_power_set_off" : "v_power_set_on",
  wpn: (on) => on ? "v_power_set_weapons_off" : "v_power_set_weapons_on",
  thr: (on) => on ? "v_power_set_thrusters_off" : "v_power_set_thrusters_on",
  shd: (on) => on ? "v_power_set_shields_off" : "v_power_set_shields_on",
  doors: (on) => on ? "v_close_all_doors" : "v_open_all_doors",
  locks: (on) => on ? "v_unlock_all_doors" : "v_lock_all_doors",
  ready: () => "v_flightready",
  vtol: (on) => on ? "v_vtol_off" : "v_vtol_on",
  coupled: (on) => on ? "v_ifcs_vector_decoupling_on" : "v_ifcs_vector_decoupling_off",
  gsafe: (on) => on ? "v_ifcs_gsafe_off" : "v_ifcs_gsafe_on",
  esp: () => "v_ifcs_toggle_esp",
  atc: () => "v_atc_request",
  slup: () => "v_ifcs_speed_limiter_up", sldn: () => "v_ifcs_speed_limiter_down",
};
/* the deck's own copy of the approved list: anything else is never sent (Ether Link refuses it too) */
export const APPROVED = new Set(["v_master_mode_set_nav", "v_master_mode_set_scm", "v_deploy_landing_system", "v_retract_landing_system", "v_lights_on", "v_lights_off",
  "v_power_set_on", "v_power_set_off", "v_power_set_weapons_on", "v_power_set_weapons_off", "v_power_set_thrusters_on", "v_power_set_thrusters_off",
  "v_power_set_shields_on", "v_power_set_shields_off", "v_open_all_doors", "v_close_all_doors", "v_lock_all_doors", "v_unlock_all_doors", "v_flightready",
  "v_vtol_on", "v_vtol_off", "v_ifcs_vector_decoupling_on", "v_ifcs_vector_decoupling_off", "v_ifcs_gsafe_on", "v_ifcs_gsafe_off", "v_ifcs_toggle_esp",
  // the deck's own (KinaImma 12-21): hangar request, speed limiter up / down
  "v_atc_request", "v_ifcs_speed_limiter_up", "v_ifcs_speed_limiter_down"]);

export function swOn(k: SwKey, m: Model): boolean {
  switch (k){
    case "nav": return m.mode === "NAV";
    case "scm": return m.mode === "SCM";
    case "mode": return m.mode === "NAV";
    case "gear": return m.gear === "down" || m.gear === "deploying";
    case "lights": return m.lights;
    case "pp": return m.pw.pp;
    case "wpn": return m.pw.wpn;
    case "thr": return m.pw.thr;
    case "shd": return m.pw.shd;
    case "doors": return m.doors;
    case "locks": return m.locked;
    case "ready": return m.pw.ready;
    case "vtol": return m.vtol;
    case "coupled": return m.coupled;
    case "gsafe": return m.gsafe;
    case "esp": return m.esp;
    case "atc": return false;
    case "slup": case "sldn": return m.limiter;
  }
}

/* what the game's answers mean, short enough for a key */
const GAME_SAYS: Record<string, string> = { MAP_INACTIVE: "PILOT SEAT ONLY", FILTERED: "GAME IS BUSY", RATE_LIMITED: "TOO FAST", UNKNOWN_ACTION: "NOT IN THIS BUILD", HOLD_NOT_ALLOWED: "REFUSED" };
/* the off switches that ask twice (deck.js: the power plant; on the deck every power group, a dial is easy to bump) */
const ASK_TWICE = new Set<SwKey>(["pp", "wpn", "thr", "shd"]);

export interface SwView { on: boolean; pending: boolean; armed: boolean; msg: string; usable: boolean; litAgo: number; }
export type Sender = (name: string, holdMs?: number) => Promise<{ status?: string; message?: string; error?: string }>;

export class Switches {
  pend: Partial<Record<SwKey, { at: number; before: boolean; ok?: boolean; mode?: string }>> = {};
  arm: { k: SwKey; at: number } | null = null;
  msg: { k: SwKey; text: string; at: number } | null = null;
  lit: Partial<Record<SwKey, number>> = {};     // when a switch last confirmed (the key flashes)
  constructor(private send: Sender, private now: () => number = () => performance.timeOrigin + performance.now()) {}

  view(k: SwKey, m: Model): SwView {
    const t = this.now();
    const msg = this.msg && this.msg.k === k && t - this.msg.at < 2600 ? this.msg.text : "";
    const lit = this.lit[k];
    return { on: swOn(k, m), pending: !!this.pend[k], armed: !!(this.arm && this.arm.k === k && t - this.arm.at < 3000), msg, usable: usable(k, m), litAgo: lit == null ? Infinity : t - lit };
  }
  say(k: SwKey, text: string): void { this.msg = { k, text, at: this.now() }; }

  /* a press. Returns what happened, for the key's flash: "sent", "armed", "said", "none" */
  async press(k: SwKey, m: Model, twice = false, holdMs = 0): Promise<"sent" | "armed" | "said" | "none"> {
    const t = this.now();
    if (m.link === "demo"){ this.say(k, "DEMO"); return "said"; }
    if (m.link !== "live"){ this.say(k, "NO GAME"); return "said"; }
    if (!m.switchesOn){ this.say(k, "CONTROLS OFF"); return "said"; }
    if (!m.switches){ this.say(k, "TURN ON ACTIONS"); return "said"; }
    if (!m.inVeh){ this.say(k, "NOT IN A SHIP"); return "said"; }
    if (this.pend[k]) return "none";
    const on = swOn(k, m);
    if (k === "shd" && m.mode === "NAV"){ this.say(k, "OFF IN NAV"); return "said"; }
    if ((k === "nav" && on) || (k === "scm" && on)) return "none";
    const has = ({ vtol: m.hasVtol, gear: m.gear !== "none", doors: m.hasDoors, locks: m.hasDoors } as Partial<Record<SwKey, boolean>>)[k];
    if (has === false){ this.say(k, { vtol: "NO VTOL", gear: "NO GEAR", doors: "NO DOORS", locks: "NO LOCKS" }[k as "vtol"] || "N/A"); return "said"; }
    if ((twice || (ASK_TWICE.has(k) && on)) && !(this.arm && this.arm.k === k && t - this.arm.at < 3000)){ this.arm = { k, at: t }; return "armed"; }
    if (this.arm && this.arm.k === k && t - this.arm.at < 350) return "none";   // a bounce or double press asks, it doesn't answer
    this.arm = null;
    const name = ACT[k](on, m);
    if (!APPROVED.has(name)){ this.say(k, "NOT APPROVED"); return "said"; }
    this.pend[k] = { at: t, before: on, mode: m.mode };
    try {
      const r = await this.send(name, STEP.has(k) && holdMs > 0 ? Math.min(3000, Math.round(holdMs)) : undefined);
      if (r.error){ delete this.pend[k]; this.say(k, shortErr(r.error)); return "said"; }
      if (r.status !== "OK"){ delete this.pend[k]; this.say(k, GAME_SAYS[r.status || ""] || "NOT SWITCHED"); return "said"; }
      if (STEP.has(k)){ delete this.pend[k]; this.lit[k] = this.now(); return "sent"; }
      if (ONE_SHOT.has(k)){ const p = this.pend[k]; if (p) p.ok = true; }
      return "sent";
    } catch (e){ delete this.pend[k]; this.say(k, shortErr(String((e as Error)?.message || e))); return "said"; }
  }

  /* pending switches end when telemetry shows the change, or after 4 s (the game took it but nothing changed) */
  settle(m: Model): void {
    const t = this.now();
    for (const [k, p] of Object.entries(this.pend) as [SwKey, NonNullable<Switches["pend"][SwKey]>][]){
      const now = swOn(k, m);
      const done = k === "mode" ? m.mode !== p.mode : k === "nav" || k === "scm" ? now
        : k === "gear" ? (now !== p.before || m.gear === "deploying" || m.gear === "retracting") : ONE_SHOT.has(k) ? !!p.ok && t - p.at > 900 : now !== p.before;
      if (done){ delete this.pend[k]; this.lit[k] = t; }
      else if (t - p.at > 4000){ delete this.pend[k]; this.say(k, "NO CHANGE"); }
    }
  }
}

export function usable(k: SwKey, m: Model): boolean {
  if (!m.inVeh) return false;
  if (k === "vtol") return m.hasVtol;
  if (k === "gear") return m.gear !== "none";
  if (k === "doors" || k === "locks") return m.hasDoors;
  return true;
}

function shortErr(e: string): string {
  if (/off in Ether Link|switches .*off/i.test(e)) return "CONTROLS OFF";
  if (/Telemetry Actions|doesn't offer/i.test(e)) return "TURN ON ACTIONS";
  if (/connected/i.test(e)) return "NO GAME";
  if (/one switch at a time/i.test(e)) return "ONE AT A TIME";
  if (/can't send/i.test(e)) return "NOT APPROVED";
  return "NOT SWITCHED";
}

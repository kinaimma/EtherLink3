// FrontierNav server debug log: one JSON line per event, through console.log, so it shows in the Cloudflare
// dashboard (Workers & Pages › frontiernav › Logs, kept 7 days, every field searchable) and live in
// `npx wrangler tail` (relay/logs.ps1).
//
// Level: LOG_LEVEL in wrangler.toml (debug | info | warn | error | off).
// Never written: access keys, backup codes or ids, tickets, session keys, signatures, sealed invites, authenticator
// codes or secrets, cookies, Access tokens, or anyone's IP address. Message fields go through scrub().
export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<string, number> = {debug: 10, info: 20, warn: 30, error: 40, off: 99};

// shown as they are; every other field of a message is listed by name and size only
const PLAIN = new Set(["t", "ref", "code", "h", "to", "from", "s", "why", "ok", "auto", "fleet", "handle", "q", "min", "v", "app",
  "op", "kind", "seen", "on", "tr", "label", "limit", "crit", "find", "requests", "appearOffline", "autoNonFriends", "group", "state"]);

export function scrub(m: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!m || typeof m !== "object") return out;
  for (const [k, v] of Object.entries(m)){
    if (Array.isArray(v)) out[k] = `[${v.length}]`;
    else if (v && typeof v === "object") out[k] = `{${Object.keys(v).length}}`;
    else if (typeof v === "number" || typeof v === "boolean" || v == null) out[k] = v;   // ids, counts, flags: never secrets here
    else if (PLAIN.has(k)) out[k] = typeof v === "string" && v.length > 80 ? v.slice(0, 80) + "…" : v;
    else out[k] = typeof v === "string" ? `‹${v.length}›` : "‹›";
  }
  return out;
}

export function mkLog(env: {LOG_LEVEL?: string}, src: string){
  const min = ORDER[(env.LOG_LEVEL || "info").toLowerCase()] ?? 20;
  return (lvl: Level, ev: string, f: Record<string, unknown> = {}) => {
    if (ORDER[lvl] < min) return;
    const line = JSON.stringify({src, lvl, ev, ...f});
    if (lvl === "error") console.error(line); else if (lvl === "warn") console.warn(line); else console.log(line);
  };
}
export type Log = ReturnType<typeof mkLog>;

/** a short id for one connection, so its lines can be followed */
export const cid = () => Math.random().toString(36).slice(2, 8);

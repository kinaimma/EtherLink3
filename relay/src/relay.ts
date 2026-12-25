// FrontierNav relay: carries a fleet's link when members can't reach the host directly.
//
// One shared Durable Object for every relayed fleet. It only passes bytes along: Ether Link runs its normal TLS
// fleet link through it, checked against the host certificate from the FrontierNav invite, so this object sees
// scrambled bytes, their sizes and timing, nothing else.
//
// Tickets come from the Hub ("relay" for the host, and for each invited player with the accepted invite, "invr"),
// signed with a key derived from VAULT_KEY: b64url(JSON {r: room, k: "h" | "m", a: account id, e: expiry, f: fleet,
// i: invite}) "." b64url(HMAC-SHA256). (12-21) f is the fleet the host has open: a member's ticket works only while
// the host's ticket names the same fleet, so it ends when the host closes that fleet, and the host can end one
// player's tickets for it at once (REVOKE, when it kicks them).
//
// Host socket (one per room), binary frames: type(1) sid(4, big-endian) payload
//   1 OPEN  relay → host   a member connected (payload: JSON {a})
//   2 DATA  both ways      bytes for / from that member
//   3 CLOSE both ways      that member's stream ended
//   4 REVOKE host → relay  (sid 0, payload JSON {a}) that player was removed: their streams end and their tickets for
//                          this fleet are refused
// Member socket: each binary message is bytes of its one stream.
// Text "p" is answered "o" without waking the object (keepalive).
import {DurableObject} from "cloudflare:workers";
import {b64, hkdf, unb64, utf8} from "./crypto";
import type {Env} from "./hub";
import {mkLog, type Log} from "./log";

export const RELAY_MAX_MEMBERS = 12;
const STREAMS_PER_MEMBER = 4;   // the live link plus Ether Link's join / leave requests
const MAX_FRAME = 64 << 10;                  // bytes per message
const WINDOW = 60, MAX_BYTES = 4 << 20, MAX_MSGS = 1200;   // per stream, per minute, both ways together
// per room (all its streams together), per minute: a busy relayed fleet of 12 uses a small part of this
// (stress test 12-20: one host could mint tickets for 12 accounts × 4 streams, 48 times one stream's share)
const ROOM_BYTES = 16 << 20, ROOM_MSGS = 6000;

type Ticket = {r: string; k: "h" | "m"; a: number; e: number; f?: string; i?: string};
type HAtt = {k: "h"; r: string; a: number; g: string; f: string};
type MAtt = {k: "m"; r: string; a: number; g: string; sid: number};

const b64u = (b: Uint8Array) => b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4));

let macKey: {vault: string; key: CryptoKey} | null = null;
async function mac(env: Env): Promise<CryptoKey> {
  if (macKey?.vault !== env.VAULT_KEY){
    const raw = await hkdf(unb64(env.VAULT_KEY), "FrontierNav relay v1", "ticket");
    macKey = {vault: env.VAULT_KEY, key: await crypto.subtle.importKey("raw", raw, {name: "HMAC", hash: "SHA-256"}, false, ["sign", "verify"])};
  }
  return macKey.key;
}
/** the host's room: fixed per account, so a reconnecting host gets the same one */
export async function roomOf(env: Env, acct: number): Promise<string> {
  const s = new Uint8Array(await crypto.subtle.sign("HMAC", await mac(env), utf8("room:" + acct)));
  return b64u(s.slice(0, 12));
}
export async function makeTicket(env: Env, t: Ticket): Promise<string> {
  const body = b64u(utf8(JSON.stringify(t)));
  return body + "." + b64u(new Uint8Array(await crypto.subtle.sign("HMAC", await mac(env), utf8(body))));
}
async function readTicket(env: Env, s: string): Promise<Ticket | string> {
  const [body, sig] = s.split("."); if (!body || !sig) return s ? "malformed" : "no ticket";
  try {
    if (!(await crypto.subtle.verify("HMAC", await mac(env), unb64u(sig), utf8(body)))) return "bad signature";
    const t = JSON.parse(new TextDecoder().decode(unb64u(body))) as Ticket;
    if (typeof t.r !== "string" || (t.k !== "h" && t.k !== "m")) return "malformed";
    if (!(t.e > Date.now() / 1000)) return "expired";
    return t;
  } catch { return "malformed"; }
}

const hex8 = (n: number) => n.toString(16).padStart(8, "0");

function frame(type: number, sid: number, payload?: ArrayBuffer | Uint8Array): Uint8Array {
  const p = payload ? new Uint8Array(payload) : new Uint8Array(0);
  const out = new Uint8Array(5 + p.length);
  out[0] = type; new DataView(out.buffer).setUint32(1, sid); out.set(p, 5);
  return out;
}

type Stat = {t0: number; inB: number; outB: number; inN: number; outN: number; at: number};

export class Relay extends DurableObject<Env> {
  use = new Map<string, {t0: number; b: number; n: number}>();   // per stream; resets when the object sleeps, which is fine
  stats = new Map<string, Stat>();                                // per stream, for the debug log (same)
  L: Log;

  constructor(ctx: DurableObjectState, env: Env){
    super(ctx, env);
    this.L = mkLog(env, "relay");
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("p", "o"));
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/close"){   // from the Hub: an account was banned or deleted
      const {a} = await req.json() as {a: number};
      const ws = this.ctx.getWebSockets("a:" + a);
      if (ws.length) this.L("info", "account removed from FrontierNav: closing its relay sockets", {a, sockets: ws.length});
      for (const w of ws) this.end(w, 4003, "GONE");
      return new Response("ok");
    }
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("upgrade required", {status: 426});
    const t = await readTicket(this.env, (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, ""));
    if (typeof t === "string"){ this.L("warn", "ticket refused", {why: t}); return new Response("bad ticket", {status: 403}); }
    const room = t.r.slice(0, 6);
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    if (t.k === "h"){
      const olds = this.ctx.getWebSockets("h:" + t.r), ms = this.ctx.getWebSockets("m:" + t.r);
      this.L("info", "host connected", {room, a: t.a, replaced: olds.length, membersEnded: ms.length});
      for (const old of olds) this.end(old, 4005, "REPLACED");
      for (const m of ms) this.end(m, 4002, "HOST_GONE");   // their TLS sessions were with the old connection
      const f = String(t.f || "");
      const rv = await this.ctx.storage.get<{f: string, a: number[]}>("rv:" + t.r);
      if (rv && rv.f !== f) await this.ctx.storage.delete("rv:" + t.r);   // a new fleet: the last one's removals are done with
      this.ctx.acceptWebSocket(server, ["h:" + t.r, "a:" + t.a]);
      server.serializeAttachment({k: "h", r: t.r, a: t.a, g: crypto.randomUUID(), f} satisfies HAtt);
    } else {
      const host = this.ctx.getWebSockets("h:" + t.r)[0];
      if (!host){ this.L("info", "member refused: host not connected", {room, a: t.a}); return new Response("host not connected", {status: 404}); }
      const hf = (host.deserializeAttachment() as HAtt).f || "";
      if (String(t.f || "") !== hf){ this.L("info", "member refused: ticket for another fleet", {room, a: t.a}); return new Response("old fleet", {status: 403}); }
      const rv = await this.ctx.storage.get<{f: string, a: number[]}>("rv:" + t.r);
      if (rv && rv.f === hf && rv.a.includes(t.a)){ this.L("info", "member refused: removed from this fleet", {room, a: t.a}); return new Response("removed", {status: 403}); }
      const accts = this.ctx.getWebSockets("m:" + t.r).map(m => (m.deserializeAttachment() as MAtt).a);
      const mine = accts.filter(x => x === t.a).length, others = new Set(accts.filter(x => x !== t.a)).size;
      if ((!mine && others >= RELAY_MAX_MEMBERS) || mine >= STREAMS_PER_MEMBER){
        this.L("warn", "member refused: fleet relay full", {room, a: t.a, members: others + (mine ? 1 : 0), streams: mine});
        return new Response("fleet relay full", {status: 429});
      }
      let sid = 0;
      do { sid = crypto.getRandomValues(new Uint32Array(1))[0] || 1; } while (this.ctx.getWebSockets(`s:${t.r}:${sid}`).length);
      const g = (host.deserializeAttachment() as HAtt).g;
      this.ctx.acceptWebSocket(server, ["m:" + t.r, `s:${t.r}:${sid}`, "a:" + t.a]);
      server.serializeAttachment({k: "m", r: t.r, a: t.a, g, sid} satisfies MAtt);
      host.send(frame(1, sid, utf8(JSON.stringify({a: t.a}))));
      this.stats.set(`${t.r}:${sid}`, {t0: Date.now(), inB: 0, outB: 0, inN: 0, outN: 0, at: Date.now()});
      this.L("info", "member stream opened", {room, sid: hex8(sid), a: t.a, members: new Set([...accts, t.a]).size, streams: accts.length + 1});
    }
    return new Response(null, {status: 101, webSocket: client});
  }

  end(ws: WebSocket, code: number, why: string){ try { ws.close(code, why); } catch {} }

  count(key: string, n: number, toHost: boolean){
    const s = this.stats.get(key); if (!s) return;
    if (toHost){ s.inB += n; s.inN++; } else { s.outB += n; s.outN++; }
    if (Date.now() - s.at > 300e3){ s.at = Date.now(); this.L("debug", "stream stats", {stream: key.slice(0, 6) + ":" + hex8(+key.split(":")[1]), ...this.statF(s)}); }
  }
  statF(s: Stat){ return {secs: Math.round((Date.now() - s.t0) / 1000), toHostB: s.inB, toHostMsgs: s.inN, toMemberB: s.outB, toMemberMsgs: s.outN}; }
  closed(key: string, by: string, f: Record<string, unknown> = {}){
    const s = this.stats.get(key); this.stats.delete(key);
    this.L("info", "member stream closed", {room: key.slice(0, 6), sid: hex8(+key.split(":")[1]), by, ...(s ? this.statF(s) : {}), ...f});
  }

  /** false (and the stream is closed) once a stream goes over its share */
  spend(key: string, n: number): boolean {
    const t = Date.now() / 1000, add = (k: string) => {
      let u = this.use.get(k); if (!u || t - u.t0 > WINDOW){ u = {t0: t, b: 0, n: 0}; this.use.set(k, u); }
      u.b += n; u.n++; return u;
    };
    const u = add(key), r = add("room:" + key.split(":")[0]);   // room ids are base64url: no ":"
    if (this.use.size > 4096) for (const [k, v] of this.use) if (t - v.t0 > WINDOW) this.use.delete(k);
    return u.b <= MAX_BYTES && u.n <= MAX_MSGS && r.b <= ROOM_BYTES && r.n <= ROOM_MSGS;
  }

  hostFor(att: MAtt): WebSocket | undefined {
    return this.ctx.getWebSockets("h:" + att.r).find(h => (h.deserializeAttachment() as HAtt).g === att.g);
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer){
    if (typeof msg === "string") return;
    const att = ws.deserializeAttachment() as HAtt | MAtt;
    if (msg.byteLength > MAX_FRAME + 5){ this.L("warn", "message too big: closing", {k: att.k, room: att.r.slice(0, 6), bytes: msg.byteLength}); return this.end(ws, 1009, "TOO_BIG"); }
    if (att.k === "m"){
      const key = `${att.r}:${att.sid}`, host = this.hostFor(att);
      if (!host){ this.closed(key, "relay: host gone"); return this.end(ws, 4002, "HOST_GONE"); }
      if (!this.spend(key, msg.byteLength)){ this.closed(key, "relay: over the limit", {a: att.a}); host.send(frame(3, att.sid)); return this.end(ws, 4029, "RATE"); }
      this.count(key, msg.byteLength, true);
      host.send(frame(2, att.sid, msg));
      return;
    }
    if (msg.byteLength < 5) return;
    const v = new DataView(msg), type = v.getUint8(0), sid = v.getUint32(1);
    if (type === 4) return this.revoke(ws, att as HAtt, msg);
    const m = this.ctx.getWebSockets(`s:${att.r}:${sid}`)[0];
    if (!m || (m.deserializeAttachment() as MAtt).g !== att.g){ if (type === 2) ws.send(frame(3, sid)); return; }
    const key = `${att.r}:${sid}`;
    if (type === 3){ this.closed(key, "host"); return this.end(m, 1000, "CLOSED"); }
    if (type !== 2) return;
    if (!this.spend(key, msg.byteLength - 5)){ this.closed(key, "relay: over the limit (host side)"); ws.send(frame(3, sid)); return this.end(m, 4029, "RATE"); }
    this.count(key, msg.byteLength - 5, false);
    m.send(msg.slice(5));
  }

  /** (12-21) the host removed a player: their open streams end, their tickets for this fleet stop working */
  async revoke(ws: WebSocket, att: HAtt, msg: ArrayBuffer){
    let a = 0; try { a = Number(JSON.parse(new TextDecoder().decode(new Uint8Array(msg, 5))).a) || 0; } catch {}
    if (!a) return;
    const k = "rv:" + att.r, rv = (await this.ctx.storage.get<{f: string, a: number[]}>(k)) || {f: att.f, a: []};
    if (rv.f !== att.f){ rv.f = att.f; rv.a = []; }
    if (!rv.a.includes(a)){ rv.a.push(a); rv.a = rv.a.slice(-64); await this.ctx.storage.put(k, rv); }
    const ms = this.ctx.getWebSockets("m:" + att.r).filter(m => { const x = m.deserializeAttachment() as MAtt; return x.a === a && x.g === att.g; });
    this.L("info", "player removed by the host", {room: att.r.slice(0, 6), a, streamsEnded: ms.length});
    for (const m of ms){ const x = m.deserializeAttachment() as MAtt; this.closed(`${x.r}:${x.sid}`, "host removed the player"); ws.send(frame(3, x.sid)); this.end(m, 4003, "REMOVED"); }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string){ this.gone(ws, code, reason); this.end(ws, 1000, "BYE"); }
  async webSocketError(ws: WebSocket, e: unknown){ this.gone(ws, 0, "error: " + String(e)); }

  gone(ws: WebSocket, code: number, reason: string){
    let att: HAtt | MAtt;
    try { att = ws.deserializeAttachment(); } catch { return; }
    if (!att) return;
    if (att.k === "m"){
      const key = `${att.r}:${att.sid}`;
      this.use.delete(key);
      if (this.stats.has(key)) this.closed(key, "member", {code, reason});
      try { this.hostFor(att)?.send(frame(3, att.sid)); } catch {}
      return;
    }
    const ms = this.ctx.getWebSockets("m:" + att.r).filter(m => (m.deserializeAttachment() as MAtt).g === att.g);
    this.L("info", "host disconnected", {room: att.r.slice(0, 6), a: att.a, code, reason, membersEnded: ms.length});
    for (const m of ms){ const ma = m.deserializeAttachment() as MAtt; if (this.stats.has(`${ma.r}:${ma.sid}`)) this.closed(`${ma.r}:${ma.sid}`, "host gone"); this.end(m, 4002, "HOST_GONE"); }
  }
}

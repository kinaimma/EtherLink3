// FrontierNav hub: one Durable Object holds every account, friendship, group and connected Ether Link.
// WebSocket Hibernation keeps idle connections free; session keys live in each socket's attachment. See PROTOCOL.md.
import {DurableObject} from "cloudflare:workers";
import {makeTicket, roomOf} from "./relay";
import {cid, mkLog, scrub, type Log} from "./log";
import {b64, unb64, cat, rand, sha256, hkdf, edVerify, edSign, x25519Pair, x25519, utf8, fromUtf8} from "./crypto";
import {adminApi} from "./admin";

export interface Env {
  HUB: DurableObjectNamespace; RELAY: DurableObjectNamespace;
  SERVER_SIGN_KEY: string; VAULT_KEY: string; OWNER_EMAIL: string;
  ACCESS_TEAM: string; ACCESS_AUD: string; LOG_LEVEL?: string;
  TOTP_RESET?: string;   // lockout: SHA-256 (hex) of a one-time code made by relay/reset-totp.ps1 (owner only, used once)
}
// abuse limits (stress test 12-20). PER_IP: sockets from one address that aren't signed in yet (signed-in ones are
// capped per account instead, so a whole org at an event behind one address all get on: regression check 12-20).
// MAX_PENDING: sockets not signed in yet have their own small share, so they can never fill MAX_SOCKETS; HS_SECS to
// send hello, HELLO_SECS to be signed in
const PER_IP = 24, CONN_PER_MIN = 120, MAX_SOCKETS = 4000, MAX_PENDING = 300, HS_SECS = 10, HELLO_SECS = 30, PER_ACCT = 4;
// frames per socket: MSG_RATE a second, bursts of MSG_BURST; past that RATE errors, and a socket that keeps going is closed.
// The app sends a few frames per sign-in, one per click or status change; its 30 s keepalive is answered by Cloudflare.
const MSG_RATE = 10, MSG_BURST = 30, PRE_AUTH_FRAMES = 6;
type Att = {st: "hs" | "open" | "auth"; c2s?: string; s2c?: string; h?: string; rin: number; rout: number;
  acct?: number; pend?: string; box?: string; bsig?: string; ip: string; app?: string; s?: "game" | "online"; at: number;
  hf?: string; hn?: number;  // (12-24) hosting a fleet: its name and size, shown to friends (the host can hide it: then not sent)
  g?: string;                // (12-24) the game's player id (Game.log), for friends only: tells who formed an in-game party with you
  c?: string; tr?: string;   // c: connection id, tr: the app's trace id (both only for the debug log)
  x?: 1};                    // closed by the server, waiting for the close handshake: not counted, frames ignored
export type Row = Record<string, any>;
type Live = {st: Map<number, "game" | "online">, ws: Map<number, WebSocket[]>, host: Map<number, {f: string, n: number}>, g: Map<number, string>};
const now = () => Math.floor(Date.now() / 1000);
const INVITE_TTL = 120, REQ_DAYS = 30;

/** the address limits count per IPv4 address and per IPv6 /64 (one home or phone gets a whole /64) */
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i); if (v4) return v4[1];
  const [head, tail] = ip.split("::"), h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return full.slice(0, 4).map(x => (parseInt(x, 16) || 0).toString(16)).join(":") + "::/64";
}
const likeEsc = (s: string) => s.replace(/[\\%_]/g, c => "\\" + c);

/** "3.10.2" vs "3.9" */
export function verLess(a: string, b: string): boolean {
  const x = String(a || "0").split(/[.-]/).map(n => parseInt(n) || 0), y = String(b || "0").split(/[.-]/).map(n => parseInt(n) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++){ if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); }
  return false;
}

export class Hub extends DurableObject<Env> {
  sql: SqlStorage;
  get E(): Env { return this.env; }
  keys = new WeakMap<WebSocket, {c2s: CryptoKey, s2c: CryptoKey}>();
  chain = new WeakMap<WebSocket, Promise<void>>();
  sendq = new WeakMap<WebSocket, Promise<void>>();
  flow = new WeakMap<WebSocket, {n: number, t: number}>();   // per-socket frame budget (in memory: fine to reset)
  buckets = new Map<string, {n: number, t: number}>();         // per-minute limits; hourly ones are in SQL (rl)
  pruned = 0; tidied = 0;
  L: Log;

  constructor(ctx: DurableObjectState, env: Env){
    super(ctx, env);
    this.L = mkLog(env, "hub");
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("p", "o"));   // the app's keepalive, answered without waking the object
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.schema());
  }
  schema(){
    const x = (q: string) => this.sql.exec(q);
    x(`CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY, pub TEXT UNIQUE, box TEXT, bsig TEXT, handle TEXT, hlc TEXT, handles TEXT DEFAULT '[]',
      key_id INTEGER, group_id INTEGER, created INTEGER, seen INTEGER, appear_off INTEGER DEFAULT 0, find TEXT DEFAULT 'all', reqs TEXT DEFAULT 'all',
      auto_nf INTEGER DEFAULT 0, backup_id TEXT, backup_blob TEXT, banned INTEGER DEFAULT 0, clash INTEGER DEFAULT 0, app TEXT)`);
    x(`CREATE INDEX IF NOT EXISTS acc_hlc ON accounts(hlc)`); x(`CREATE INDEX IF NOT EXISTS acc_backup ON accounts(backup_id)`);
    x(`CREATE TABLE IF NOT EXISTS keys(id INTEGER PRIMARY KEY, kind TEXT, label TEXT, group_id INTEGER, kpub TEXT UNIQUE, enc TEXT, hint TEXT,
      state TEXT DEFAULT 'active', created INTEGER, bound INTEGER)`);
    x(`CREATE TABLE IF NOT EXISTS groups(id INTEGER PRIMARY KEY, name TEXT, key_limit INTEGER DEFAULT 1, created INTEGER, quiet_until INTEGER DEFAULT 0)`);
    x(`CREATE TABLE IF NOT EXISTS gadmins(group_id INTEGER, email TEXT, handle TEXT, PRIMARY KEY(group_id, email))`);
    x(`CREATE TABLE IF NOT EXISTS totp(email TEXT PRIMARY KEY, enc TEXT, confirmed INTEGER DEFAULT 0, last INTEGER DEFAULT 0)`);
    x(`CREATE TABLE IF NOT EXISTS sessions(tok TEXT PRIMARY KEY, email TEXT, exp INTEGER)`);
    x(`CREATE TABLE IF NOT EXISTS kgrants(tok TEXT, key_id INTEGER, exp INTEGER, PRIMARY KEY(tok, key_id))`);   // admin: a key shown again without a new code, for 6 minutes
    x(`CREATE TABLE IF NOT EXISTS gbans(group_id INTEGER, account_id INTEGER, handles TEXT, pub TEXT, at INTEGER, PRIMARY KEY(group_id, account_id))`);
    x(`CREATE TABLE IF NOT EXISTS hbans(hlc TEXT PRIMARY KEY, pub TEXT, at INTEGER)`);   // FrontierNav-wide: handles and account keys kept after a banned account deletes itself
    x(`CREATE TABLE IF NOT EXISTS friends(a INTEGER, b INTEGER, auto_a INTEGER DEFAULT 0, auto_b INTEGER DEFAULT 0, since INTEGER, PRIMARY KEY(a, b))`);
    x(`CREATE TABLE IF NOT EXISTS reqs(frm INTEGER, too INTEGER, at INTEGER, PRIMARY KEY(frm, too))`);
    x(`CREATE TABLE IF NOT EXISTS blocks(by INTEGER, who INTEGER, PRIMARY KEY(by, who))`);
    x(`CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, at INTEGER, group_id INTEGER, actor TEXT, text TEXT)`);
    x(`CREATE TABLE IF NOT EXISTS joins(group_id INTEGER, at INTEGER)`);
    x(`CREATE TABLE IF NOT EXISTS config(k TEXT PRIMARY KEY, v TEXT)`);
    // (stress test 12-20) kept through hibernation: hourly limits, open invites, admin code failures
    x(`CREATE TABLE IF NOT EXISTS rl(k TEXT PRIMARY KEY, n REAL, t REAL)`);
    x(`CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v INTEGER)`);
    x(`CREATE TABLE IF NOT EXISTS invites(id TEXT PRIMARY KEY, frm INTEGER, too INTEGER, exp INTEGER)`);
    x(`CREATE TABLE IF NOT EXISTS tfail(email TEXT PRIMARY KEY, n INTEGER, t0 INTEGER)`);
    x(`CREATE INDEX IF NOT EXISTS joins_g ON joins(group_id, at)`); x(`CREATE INDEX IF NOT EXISTS reqs_at ON reqs(at)`);
    x(`CREATE INDEX IF NOT EXISTS acc_banned ON accounts(banned)`);
    // (12-21) columns added after the first deploy: the in-game handle now (verified badge) and the fleet an invite's
    // relay ticket is for
    const has = (t: string, c: string) => this.q(`PRAGMA table_info(${t})`).some(r => r.name === c);
    if (!has("accounts", "gh")) x(`ALTER TABLE accounts ADD COLUMN gh TEXT`);
    if (!has("invites", "fid")) x(`ALTER TABLE invites ADD COLUMN fid TEXT`);
  }
  q(sql: string, ...a: any[]): Row[] { return this.sql.exec(sql, ...a).toArray() as Row[]; }
  /** a write; how many rows it changed */
  run(sql: string, ...a: any[]): number { const c = this.sql.exec(sql, ...a); c.toArray(); return c.rowsWritten; }
  one(sql: string, ...a: any[]): Row | null { return this.q(sql, ...a)[0] || null; }
  cfg(k: string, d = ""): string { return (this.one(`SELECT v FROM config WHERE k=?`, k)?.v as string) ?? d; }
  setCfg(k: string, v: string){ this.sql.exec(`INSERT INTO config(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, k, v); }
  log(group: number | null, actor: string, text: string){
    this.L("info", "activity", {group, actor, text});
    this.sql.exec(`INSERT INTO activity(at,group_id,actor,text) VALUES(?,?,?,?)`, now(), group, actor, text);
    this.sql.exec(`DELETE FROM activity WHERE id < (SELECT MAX(id) - 2000 FROM activity)`);
  }
  limited(key: string){ this.L("warn", "rate limit", {kind: key.split(":")[0], acct: /^\w+:\d+$/.test(key) ? +key.split(":")[1] : undefined}); return false; }
  /** token bucket in memory, for windows up to a minute (lost when the object sleeps, which only refills it); false when over */
  rate(key: string, n: number, win: number): boolean {
    const t = Date.now() / 1000, b = this.buckets.get(key) || {n, t};
    b.n = Math.min(n, b.n + (t - b.t) * n / win); b.t = t;
    if (t - this.pruned > 60){ this.pruned = t; for (const [k, v] of this.buckets) if (t - v.t > 120) this.buckets.delete(k); }   // full again: same as absent
    if (b.n < 1){ this.buckets.set(key, b); return this.limited(key); }
    b.n -= 1; this.buckets.set(key, b);
    return true;
  }
  /** the same in SQL, for hourly and daily limits, so they hold while the object sleeps; no write when refused */
  rateDb(key: string, n: number, win: number, spend = true): boolean {
    const t = Date.now() / 1000, r = this.one(`SELECT n, t FROM rl WHERE k=?`, key);
    const left = r ? Math.min(n, r.n + (t - r.t) * n / win) : n;
    if (left < 1) return this.limited(key);
    if (!spend) return true;   // only looking
    this.sql.exec(`INSERT INTO rl(k, n, t) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET n=excluded.n, t=excluded.t`, key, left - 1, t);
    return true;
  }
  /** expired rows, at most hourly: old limits, invites, friend requests, join counts */
  tidy(){
    const t = now();
    if (!this.tidied) this.tidied = +(this.one(`SELECT v FROM meta WHERE k='tidied'`)?.v || 0) || 1;   // kept through sleep: once an hour, not once per wake
    if (t - this.tidied < 3600) return; this.tidied = t;
    this.sql.exec(`INSERT INTO meta(k, v) VALUES('tidied', ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, t);
    this.sql.exec(`DELETE FROM rl WHERE t<?`, t - 86400);
    this.sql.exec(`DELETE FROM invites WHERE exp<?`, t);
    this.sql.exec(`DELETE FROM reqs WHERE at<?`, t - REQ_DAYS * 86400);
    this.sql.exec(`DELETE FROM joins WHERE at<?`, t - 2 * 86400);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/admin")) return adminApi(this, req);
    if (url.pathname === "/v1/ws"){
      if (req.headers.get("Upgrade") !== "websocket") return new Response("expected a WebSocket", {status: 426});
      /* abuse limits (stress test 12-20: 300 sockets that never signed in stayed open forever, and nothing capped them):
         sockets per address, connects per address per minute, all sockets; ones that don't sign in go after HELLO_SECS */
      const ip = ipKey(req.headers.get("CF-Connecting-IP") || "?");
      const {mine, pending, open} = this.sweep(ip);
      if (mine >= PER_IP || !this.rate("conn:" + ip, CONN_PER_MIN, 60)){
        this.L("warn", "connect refused", {why: mine >= PER_IP ? "per address" : "rate", sockets: mine});
        return new Response("too many connections", {status: 429, headers: {"Retry-After": "30", "X-FN-Limit": "conn"}}); }
      if (pending >= MAX_PENDING || open >= MAX_SOCKETS){
        this.L("warn", "connect refused", {why: open >= MAX_SOCKETS ? "full" : "too many signing in", sockets: open, pending});
        return new Response("busy", {status: 503, headers: {"Retry-After": open >= MAX_SOCKETS ? "60" : "30", "X-FN-Limit": "conn"}}); }
      this.tidy();
      const pair = new WebSocketPair(), [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      const c = cid(), at = now();
      server.serializeAttachment({st: "hs", rin: 0, rout: 0, ip, at, c} satisfies Att);
      // no alarm per connect (a storage write and a wake each, on the free plan's budget: regression check 12-20):
      // sockets past their sign-in deadline are closed by the sweep at the next connect, before anything is counted
      this.L("info", "connect", {c, colo: (req as any).cf?.colo, sockets: open + 1});
      return new Response(null, {status: 101, webSocket: client});
    }
    return new Response("not found", {status: 404});
  }

  /** one pass over the sockets: closes those past their sign-in deadline (HS_SECS for hello, HELLO_SECS to sign in);
   *  counts the rest, those from `ip`, those still signing in, and the earliest deadline left */
  sweep(ip?: string){
    let mine = 0, pending = 0, open = 0, next = 0; const t = now();
    for (const s of this.ctx.getWebSockets()){ let a: Att; try { a = s.deserializeAttachment() as Att; } catch { continue; }
      if (!a || a.x) continue;
      if (a.st !== "auth"){
        const due = a.at + (a.st === "hs" ? HS_SECS : HELLO_SECS);
        if (t > due){ this.L("info", "no sign-in, closed", {c: a.c, secs: t - a.at, st: a.st}); this.shut(s, a, 4008, "sign in timed out"); continue; }
        pending++; if (!next || due < next) next = due;
        if (ip && a.ip === ip) mine++;
      }
      open++;
    }
    return {mine, pending, open, next};
  }
  /** the alarm goes off at the earliest sign-in deadline (one second after it, so the second has passed) */
  async wakeAt(due: number){
    const at = (due + 1) * 1000 + 50, cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > at) await this.ctx.storage.setAlarm(at);
  }
  async alarm(){ const {next} = this.sweep(); if (next) await this.ctx.storage.setAlarm((next + 1) * 1000 + 50); }
  /** close from our side: marked first so it isn't counted or served while the close handshake finishes */
  shut(ws: WebSocket, a: Att, code: number, why: string){
    try { ws.serializeAttachment({...a, x: 1}); } catch {}
    try { ws.close(code, why); } catch {}
  }

  // ---------- frames ----------
  att(ws: WebSocket): Att { return ws.deserializeAttachment() as Att; }
  async sessKeys(ws: WebSocket, a: Att){
    let k = this.keys.get(ws);
    if (!k){
      const imp = (s: string, use: any) => crypto.subtle.importKey("raw", unb64(s), "AES-GCM", false, [use]);
      k = {c2s: await imp(a.c2s!, "decrypt"), s2c: await imp(a.s2c!, "encrypt")}; this.keys.set(ws, k);
    }
    return k;
  }
  iv(seq: number){ const v = new Uint8Array(12); new DataView(v.buffer).setUint32(4, Math.floor(seq / 2 ** 32)); new DataView(v.buffer).setUint32(8, seq >>> 0); return v; }
  send(ws: WebSocket, msg: Row): Promise<void> {
    const p = (this.sendq.get(ws) || Promise.resolve()).then(async () => {
      const a = this.att(ws); if (a.st === "hs") return;
      const seq = a.rout; a.rout++; ws.serializeAttachment(a);
      const k = await this.sessKeys(ws, a), hdr = new Uint8Array(8);
      new DataView(hdr.buffer).setUint32(0, Math.floor(seq / 2 ** 32)); new DataView(hdr.buffer).setUint32(4, seq >>> 0);
      const body = utf8(JSON.stringify(msg));
      const ct = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv: this.iv(seq), additionalData: utf8("FN1")}, k.s2c, body));
      try { ws.send(cat(hdr, ct)); } catch (e) { this.L("warn", "send failed", {c: a.c, acct: a.acct, t: msg.t, err: String(e)}); return; }
      if (msg.t !== "pong") this.L(msg.t === "err" ? "info" : "debug", "out", {...scrub(msg), c: a.c, acct: a.acct, seq, bytes: body.length});
    }).catch(() => {});
    this.sendq.set(ws, p); return p;
  }
  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer){
    // (stress test 12-20) the frame budget is taken as frames arrive, before any decrypting or queueing
    const t = Date.now() / 1000, b = this.flow.get(ws) || {n: MSG_BURST, t};
    b.n = Math.min(MSG_BURST, b.n + (t - b.t) * MSG_RATE) - 1; b.t = t; this.flow.set(ws, b);
    const over = b.n < 0, stop = b.n < -MSG_BURST;
    const p = (this.chain.get(ws) || Promise.resolve()).then(() => this.handle(ws, data, over, stop)).catch(e => {
      let a: Att | undefined; try { a = this.att(ws); } catch {}
      // junk from a socket that hasn't signed in is the sender's problem, not ours: a warning, no stack
      const pre = a?.st !== "auth";
      this.L(pre ? "warn" : "error", "exception", {c: a?.c, acct: a?.acct, err: pre ? String(e) : String(e?.stack || e)});
      try { ws.close(pre ? 1002 : 1011, "error"); } catch {} });
    this.chain.set(ws, p); await p;
  }
  async webSocketClose(ws: WebSocket, code: number, reason: string){ await this.gone(ws, code, reason); }
  async webSocketError(ws: WebSocket, e: unknown){ await this.gone(ws, 0, "error: " + String(e)); }
  async gone(ws: WebSocket, code = 0, reason = ""){
    let a: Att; try { a = this.att(ws); } catch { return; }
    if (a?.st !== "hs" || a?.c) this.L("info", "disconnect", {c: a?.c, tr: a?.tr, acct: a?.acct, code, reason, secs: a?.at ? now() - a.at : undefined});
    try { ws.serializeAttachment({...a, st: "hs", acct: undefined, x: 1}); } catch {}
    try { ws.close(1000, "bye"); } catch {}
    if (a?.acct == null) return;
    this.sql.exec(`UPDATE accounts SET seen=? WHERE id=?`, now(), a.acct);
    if (!this.socketsOf(a.acct).some(s => s !== ws)) await this.presence(a.acct, ws);
  }

  drop(ws: WebSocket, a: Att, code: number, why: string){
    this.L("warn", "protocol error: closing", {c: a.c, tr: a.tr, acct: a.acct, code, why});
    this.shut(ws, a, code, why);
  }
  /** over the frame budget: told why (the app treats an unknown reason as a normal drop and waits before reconnecting) */
  async tooFast(ws: WebSocket, a: Att, why: string){
    this.L("warn", "too many frames: closing", {c: a.c, tr: a.tr, acct: a.acct, st: a.st, why});
    if (a.st !== "hs") await this.send(ws, {t: "bye", why: "RATE"});
    this.shut(ws, this.att(ws), 4029, "RATE");
  }

  async handle(ws: WebSocket, data: string | ArrayBuffer, over = false, stop = false){
    let a = this.att(ws);
    if (a.x) return;   // closed by us: the rest of what it sent is ignored
    if (stop) return this.tooFast(ws, a, "frames");
    if (a.st === "hs"){
      if (typeof data !== "string") return this.drop(ws, a, 1002, "hello first");
      let m: Row, ce: Uint8Array, cn: Uint8Array;
      try { m = JSON.parse(data); ce = unb64(m.ce); cn = unb64(m.cn); } catch { return this.drop(ws, a, 1002, "bad hello"); }
      if (m.t !== "hello" || m.v !== 1) return this.drop(ws, a, 1002, "bad hello");
      if (ce.length !== 32 || cn.length !== 16) return this.drop(ws, a, 1002, "bad hello");
      const eph = await x25519Pair(), sn = rand(16);
      const sig = await edSign(this.env.SERVER_SIGN_KEY, cat("FN1-hi", ce, cn, eph.pub, sn));
      const shared = await x25519(eph.priv, ce), h = await sha256(cat("FN1", ce, cn, eph.pub, sn));
      const min = this.cfg("min", "0"), after = this.cfg("after", ""), crit = this.cfg("crit", "0") === "1";
      ws.send(JSON.stringify({t: "hi", v: 1, se: b64(eph.pub), sn: b64(sn), sig: b64(sig), min, after: after ? +after : null, crit}));
      a = {...a, st: "open", c2s: b64(await hkdf(shared, h, "FN1 c2s")), s2c: b64(await hkdf(shared, h, "FN1 s2c")), h: b64(h),
        app: String(m.app || "").slice(0, 32).replace(/[^0-9A-Za-z.+_-]/g, ""),   // stored, logged and shown on the admin site
        tr: /^[0-9a-f]{8}$/.test(String(m.tr || "")) ? m.tr : undefined};
      ws.serializeAttachment(a);   // (the alarm set for the hello deadline moves itself on to this one)
      this.L("info", "hello", {c: a.c, tr: a.tr, app: a.app});
      if (verLess(a.app!, min) && (crit || (after && now() > +after))){
        this.L("warn", "app too old: refused", {c: a.c, tr: a.tr, app: a.app, min, crit});
        await this.send(ws, {t: "err", code: "UPDATE", min}); ws.close(4000, "UPDATE");
      }
      return;
    }
    if (typeof data === "string") return this.drop(ws, a, 1002, "encrypted frames only");
    const buf = new Uint8Array(data);
    if (buf.length < 8 + 16) return this.drop(ws, a, 1002, "short frame");
    const dv = new DataView(buf.buffer, buf.byteOffset), seq = dv.getUint32(0) * 2 ** 32 + dv.getUint32(4);
    if (seq !== a.rin) return this.drop(ws, a, 1002, "sequence");
    // before sign-in the app sends at most restore, auth and register (stress test 12-20: 500 auth frames were all answered)
    if (a.st === "open" && seq >= PRE_AUTH_FRAMES) return this.tooFast(ws, a, "before sign-in");
    const k = await this.sessKeys(ws, a);
    let pt: Uint8Array;
    try { pt = new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: this.iv(seq), additionalData: utf8("FN1")}, k.c2s, buf.slice(8))); }
    catch { return this.drop(ws, a, 1002, "bad frame"); }
    a = this.att(ws); a.rin = seq + 1; ws.serializeAttachment(a);
    let m: Row; try { m = JSON.parse(fromUtf8(pt)); } catch { return this.drop(ws, a, 1002, "bad json"); }
    if (typeof m !== "object" || !m || typeof m.t !== "string") return;
    if (over){ if (m.ref != null) await this.send(ws, {t: "err", code: "RATE", ref: m.ref}); return; }
    if (m.t !== "ping") this.L("debug", "in", {...scrub(m), c: a.c, acct: a.acct, seq, bytes: pt.length});
    const t0 = Date.now();
    await this.dispatch(ws, a, m);
    if (Date.now() - t0 > 100) this.L("warn", "slow", {c: a.c, acct: this.att(ws).acct, t: m.t, ms: Date.now() - t0});
  }

  // ---------- accounts ----------
  acc(id: number): Row | null { return this.one(`SELECT * FROM accounts WHERE id=?`, id); }
  byHandle(h: string): Row | null { return this.one(`SELECT * FROM accounts WHERE hlc=? AND clash=0 ORDER BY id LIMIT 1`, String(h || "").toLowerCase()); }
  socketsOf(id: number): WebSocket[] { return this.ctx.getWebSockets().filter(s => { try { const a = s.deserializeAttachment() as Att; return a.acct === id && !a.x; } catch { return false; } }); }
  /** one pass over the sockets: every signed-in account's status and sockets (stress test 12-20: was a pass per lookup) */
  live(): Live {
    const L: Live = {st: new Map(), ws: new Map(), host: new Map(), g: new Map()};
    for (const s of this.ctx.getWebSockets()){ let a: Att; try { a = s.deserializeAttachment() as Att; } catch { continue; }
      if (!a || a.x || a.st !== "auth" || a.acct == null) continue;
      if (a.s === "game" || !L.st.has(a.acct)) L.st.set(a.acct, a.s === "game" ? "game" : "online");
      if (a.hf) L.host.set(a.acct, {f: a.hf, n: a.hn || 1});
      if (a.g) L.g.set(a.acct, a.g);
      const l = L.ws.get(a.acct); if (l) l.push(s); else L.ws.set(a.acct, [s]); }
    return L;
  }
  liveStatus(id: number, L = this.live()): "game" | "online" | "off" { return L.st.get(id) || "off"; }
  blockedEither(a: number, b: number){ return !!this.one(`SELECT 1 FROM blocks WHERE (by=? AND who=?) OR (by=? AND who=?)`, a, b, b, a); }
  gbanned(acct: number, group: number | null){ return group != null && !!this.one(`SELECT 1 FROM gbans WHERE group_id=? AND account_id=?`, group, acct); }
  /** may a and b see each other and interact at all (PROTOCOL.md "Who can see and reach whom") */
  allowed(A: Row, B: Row): boolean {
    if (!A || !B || A.id === B.id) return false;
    if (A.banned || B.banned) return false;
    if (this.blockedEither(A.id, B.id)) return false;
    if (this.gbanned(A.id, B.group_id) || this.gbanned(B.id, A.group_id)) return false;
    return true;
  }
  /** (12-24) B's hosted fleet as `viewer` sees it: friends only, and only while B shows as online */
  hostOf(viewer: Row, B: Row, L: Live){ return this.isFriend(viewer.id, B.id) && this.shown(viewer, B, L) !== "off" ? L.host.get(B.id) || null : null; }
  /** (12-24) B's player id as `viewer` sees it: friends only, while B shows as online */
  gidOf(viewer: Row, B: Row, L: Live){ return this.isFriend(viewer.id, B.id) && this.shown(viewer, B, L) !== "off" ? L.g.get(B.id) || null : null; }
  shown(viewer: Row, B: Row, L?: Live){ return !this.allowed(viewer, B) || B.appear_off ? "off" : this.liveStatus(B.id, L); }
  /** may `A` see `B` exists (who, invites): allowed, and a friend, someone who asked A, or B's `find` setting lets them */
  visible(A: Row, B: Row): boolean {
    if (!this.allowed(A, B)) return false;
    if (B.find === "all" || (B.find === "group" && this.sameGroup(A, B)) || this.isFriend(A.id, B.id)) return true;
    return !!this.one(`SELECT 1 FROM reqs WHERE frm=? AND too=?`, B.id, A.id);
  }
  /** B online for A's invite: appearing offline counts as offline unless they're friends */
  reachable(A: Row, B: Row): boolean {
    return this.liveStatus(B.id) !== "off" && (!B.appear_off || !!this.isFriend(A.id, B.id));
  }
  isFriend(a: number, b: number): Row | null { const [x, y] = a < b ? [a, b] : [b, a]; return this.one(`SELECT * FROM friends WHERE a=? AND b=?`, x, y); }
  rel(A: Row, B: Row): string {
    if (this.isFriend(A.id, B.id)) return "friend";
    if (this.one(`SELECT 1 FROM reqs WHERE frm=? AND too=?`, A.id, B.id)) return "sent";
    if (this.one(`SELECT 1 FROM reqs WHERE frm=? AND too=?`, B.id, A.id)) return "incoming";
    return "none";
  }
  sameGroup(A: Row, B: Row){ return A.group_id != null && A.group_id === B.group_id; }
  /** (12-21) verified: the handle the game is signed in with right now is the one this account was registered with.
   *  Signed into someone else's RSI account, it isn't, until signed back in. */
  ver(A: Row): boolean { return !!A.gh && String(A.gh).toLowerCase() === A.hlc && !A.clash && !A.banned; }
  me(A: Row, L = this.live()): Row {
    const friends = this.q(`SELECT * FROM friends WHERE a=? OR b=?`, A.id, A.id).map(f => {
      const other = this.acc(f.a === A.id ? f.b : f.a); if (!other) return null;
      const ok = this.allowed(A, other), s = !ok || other.appear_off ? "off" : this.liveStatus(other.id, L);
      return {h: other.handle, s, v: ok && this.ver(other), seen: ok && !other.appear_off ? other.seen : null, auto: !!(f.a === A.id ? f.auto_a : f.auto_b), box: ok ? other.box : null, bsig: ok ? other.bsig : null, pub: other.pub,
        host: s !== "off" ? L.host.get(other.id) || null : null, g: s !== "off" ? L.g.get(other.id) || null : null};
    }).filter(Boolean);
    const reqIn = this.q(`SELECT r.at, a.handle h FROM reqs r JOIN accounts a ON a.id=r.frm WHERE r.too=?`, A.id);
    const reqOut = this.q(`SELECT r.at, a.handle h FROM reqs r JOIN accounts a ON a.id=r.too WHERE r.frm=?`, A.id);
    const blocked = this.q(`SELECT a.handle h FROM blocks b JOIN accounts a ON a.id=b.who WHERE b.by=?`, A.id).map(r => r.h);
    let group: Row | null = null;
    if (A.group_id != null){
      const g = this.one(`SELECT * FROM groups WHERE id=?`, A.group_id);
      if (g){
        const members = this.q(`SELECT id FROM accounts WHERE group_id=?`, g.id);
        const key = this.one(`SELECT hint, kind FROM keys WHERE id=?`, A.key_id);
        group = {name: g.name, admins: this.q(`SELECT email FROM gadmins WHERE group_id=?`, g.id).map(r => String(r.email).split("@")[0]),
          members: members.length, online: members.filter(m => L.st.has(m.id as number)).length, joined: A.created, hint: key?.hint || ""};
      }
    }
    const key = this.one(`SELECT kind, hint FROM keys WHERE id=?`, A.key_id);
    return {t: "me", handle: A.handle, v: this.ver(A), gh: A.gh || "", key: key ? {kind: key.kind, hint: key.hint} : null, hasBackup: !!A.backup_id,
      settings: {appearOffline: !!A.appear_off, find: A.find, requests: A.reqs, autoNonFriends: !!A.auto_nf}, group, friends, reqIn, reqOut, blocked};
  }
  /** tell everyone who can see `id` its current status */
  async presence(id: number, except?: WebSocket){
    const A = this.acc(id); if (!A) return;
    const L = this.live();
    for (const f of this.q(`SELECT * FROM friends WHERE a=? OR b=?`, id, id)){
      const ws = L.ws.get(f.a === id ? f.b : f.a); if (!ws) continue;   // friends not signed in need nothing
      const other = this.acc(f.a === id ? f.b : f.a); if (!other) continue;
      const msg = {t: "pres", h: A.handle, s: this.shown(other, A, L), v: this.allowed(other, A) && this.ver(A), seen: A.appear_off ? null : A.seen, host: this.hostOf(other, A, L), g: this.gidOf(other, A, L)};
      for (const s of ws) if (s !== except) this.send(s, msg);
    }
  }
  async push(id: number, msg: Row){ for (const s of this.socketsOf(id)) if (this.att(s).st === "auth") await this.send(s, msg); }
  async kick(id: number, why: string){
    this.L("info", "kick", {acct: id, why, sockets: this.socketsOf(id).length});
    for (const s of this.socketsOf(id)){ await this.send(s, {t: "bye", why}); this.shut(s, this.att(s), 4001, why); }
    if (this.env.RELAY) try {   // banned, gone or out of FrontierNav: their relayed fleet (as host or member) ends too
      await this.env.RELAY.get(this.env.RELAY.idFromName("relay")).fetch("https://relay/close", {method: "POST", body: JSON.stringify({a: id})});
    } catch {}
  }
  normHandle(h: any): string { const s = String(h || "").trim(); return /^[A-Za-z0-9_-]{2,60}$/.test(s) ? s : ""; }
  handleBanned(hlc: string, pub?: string){ return !!this.one(`SELECT 1 FROM hbans WHERE hlc=? OR (pub IS NOT NULL AND pub=?)`, hlc, pub || "-") ||
    !!this.one(`SELECT 1 FROM accounts WHERE banned=1 AND (hlc=? OR EXISTS (SELECT 1 FROM json_each(accounts.handles) WHERE value=?))`, hlc, hlc); }   // exact match: `_` was a LIKE wildcard
  /** (12-21) the handle the game is signed in with now: kept beside the account's own, never replacing it.
   *  A banned handle is still refused. "" when it's fine, else the error code */
  gameHandle(A: Row, h: any): string {
    const g = this.normHandle(h); if (!g){ if (A.gh) this.sql.exec(`UPDATE accounts SET gh=NULL WHERE id=?`, A.id); return ""; }
    if (g.toLowerCase() !== A.hlc && this.handleBanned(g.toLowerCase())) return "HANDLE_BANNED";
    if (g !== A.gh) this.sql.exec(`UPDATE accounts SET gh=? WHERE id=?`, g, A.id);
    return "";
  }
  /** an admin's rename (RSI changed the handle): keep the history, flag a clash, refuse a banned one */
  updateHandle(A: Row, h: string): string | null {
    const hlc = h.toLowerCase(); if (!h || hlc === A.hlc) return null;
    if (this.handleBanned(hlc)) return "HANDLE_BANNED";
    // (stress test 12-20) a key could rename on every connection, squatting names and growing the history: a few
    // changes a day (past that the old name stays), and only names held without a clash go in the history (bans follow it)
    if (A.hlc && !this.rateDb("ren:" + A.id, 4, 86400)){ this.L("warn", "handle change refused: too many today", {acct: A.id, handle: A.handle}); return null; }
    const hist: string[] = JSON.parse(A.handles || "[]"); if (A.hlc && !A.clash && !hist.includes(A.hlc)) hist.push(A.hlc);
    hist.splice(0, Math.max(0, hist.length - 20));
    const clash = !!this.one(`SELECT 1 FROM accounts WHERE hlc=? AND id<>?`, hlc, A.id);
    this.sql.exec(`UPDATE accounts SET handle=?, hlc=?, handles=?, clash=? WHERE id=?`, h, hlc, JSON.stringify(hist), clash ? 1 : 0, A.id);
    if (A.hlc) this.log(A.group_id, A.handle, `is now ${h}`);
    if (clash) this.log(A.group_id, h, "claimed by a second account: flagged");
    return null;
  }

  async dispatch(ws: WebSocket, a: Att, m: Row): Promise<any> {
    const err = (code: string, extra: Row = {}) => this.send(ws, {t: "err", code, ref: m.ref, ...extra});
    if (a.st === "open"){
      if (m.t === "restore"){
        if (!this.rateDb("restore:" + a.ip, 5, 3600)) return err("RATE");
        const r = this.one(`SELECT backup_blob FROM accounts WHERE backup_id=?`, String(m.id || ""));
        return r ? this.send(ws, {t: "backup", blob: r.backup_blob, ref: m.ref}) : err("NOT_FOUND");
      }
      if (m.t === "auth"){
        const pub = unb64(m.acct || ""), box = unb64(m.box || ""), h = unb64(a.h!);
        if (!(await edVerify(pub, unb64(m.sig || ""), cat("FN1-auth", h)))) return err("BAD_SIG");
        if (box.length !== 32 || !(await edVerify(pub, unb64(m.bsig || ""), cat("FN1-box", box)))) return err("BAD_SIG");
        const A = this.one(`SELECT * FROM accounts WHERE pub=?`, m.acct);
        Object.assign(a, this.att(ws), {pend: m.acct, box: m.box, bsig: m.bsig}); ws.serializeAttachment(a);   // read again after the awaits
        if (!A || A.key_id == null){
          if (this.handleBanned("-", m.acct)) return err("BANNED");
          return err("NEED_KEY");
        }
        if (A.banned) return err("BANNED");
        return this.signedIn(ws, a, A, m);
      }
      if (m.t === "register"){
        if (!a.pend) return err("AUTH_FIRST");
        const handle = this.normHandle(m.handle); if (!handle) return err("NO_HANDLE");
        // refused tries count (10/hour per address, kept in SQL): good ones are limited by the keys themselves, and a
        // whole org joining from one address at an event mustn't be stopped
        if (!this.rateDb("reg:" + a.ip, 10, 3600, false)) return err("RATE");
        const no = (code: string) => { this.rateDb("reg:" + a.ip, 10, 3600); return err(code); };
        const K0 = this.one(`SELECT * FROM keys WHERE kpub=?`, String(m.kpub || ""));
        if (!K0 || !(await edVerify(unb64(K0.kpub), unb64(m.ksig || ""), cat("FN1-reg", unb64(a.h!), unb64(a.pend))))) return no("BAD_KEY");
        // read again after the await (stress test 12-20: two registers in parallel could both bind a user key); no awaits from here to the writes
        const K = this.one(`SELECT * FROM keys WHERE id=?`, K0.id); if (!K) return no("BAD_KEY");
        if (K.state !== "active") return no("KEY_RETIRED");
        const hlc = handle.toLowerCase();
        if (this.handleBanned(hlc, a.pend)) return no("BANNED");
        let A = this.one(`SELECT * FROM accounts WHERE pub=?`, a.pend);
        if (A?.banned) return no("BANNED");
        if (K.kind === "user" && K.bound != null && K.bound !== A?.id) return no("KEY_USED");
        if (K.kind === "group" && A && this.gbanned(A.id, K.group_id)) return no("BANNED");
        if (K.kind === "group" && this.q(`SELECT handles, pub FROM gbans WHERE group_id=?`, K.group_id).some(r => r.pub === a.pend || JSON.parse(r.handles || "[]").includes(hlc))) return no("BANNED");
        if (!A){
          this.sql.exec(`INSERT INTO accounts(pub, box, bsig, handle, hlc, created, seen) VALUES(?,?,?,?,?,?,?)`, a.pend, a.box, a.bsig, handle, hlc, now(), now());
          A = this.one(`SELECT * FROM accounts WHERE pub=?`, a.pend)!;
          if (this.one(`SELECT 1 FROM accounts WHERE hlc=? AND id<>?`, hlc, A.id)){ this.sql.exec(`UPDATE accounts SET clash=1 WHERE id=?`, A.id); this.log(K.group_id, handle, "claimed by a second account: flagged"); }
        } else if (handle.toLowerCase() !== A.hlc) this.L("info", "key linked from a different game handle: the account keeps its own", {acct: A.id, handle: A.handle, game: handle});
        this.sql.exec(`UPDATE accounts SET key_id=?, group_id=? WHERE id=?`, K.id, K.kind === "group" ? K.group_id : null, A.id);
        if (K.kind === "user") this.sql.exec(`UPDATE keys SET bound=? WHERE id=?`, A.id, K.id);
        else this.sql.exec(`INSERT INTO joins(group_id, at) VALUES(?,?)`, K.group_id, now());
        this.log(K.kind === "group" ? K.group_id : null, handle, `joined with ${K.kind} key “${K.label}”`);
        return this.signedIn(ws, a, this.acc(A.id)!, m);
      }
      return err("AUTH_FIRST");
    }
    // signed in
    const A = this.acc(a.acct!); if (!A){ await this.kick(a.acct!, "GONE"); return; }
    const target = () => { const B = this.byHandle(m.h); return B && B.id !== A.id ? B : null; };
    switch (m.t){
      case "ping": return this.send(ws, {t: "pong", ref: m.ref});
      case "status": {
        const s = m.s === "game" ? "game" : "online"; if (a.s === s) return;
        a.s = s; ws.serializeAttachment(a);
        if (!this.rate("status:" + A.id, 30, 60)) return;   // kept, but friends hear it with the next change
        return this.presence(A.id);
      }
      // (12-24) hosting a fleet: {fleet, n}, or {off: true} when not hosting or the host hides it. Friends see it beside the status
      case "host": {
        const f = m.off ? "" : String(m.fleet || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40) || "Fleet";
        const n = Math.max(1, Math.min(99, Math.floor(+m.n || 1)));
        const hf = m.off ? undefined : f, hn = m.off ? undefined : n;
        if (a.hf === hf && a.hn === hn) return;
        a.hf = hf; a.hn = hn; ws.serializeAttachment(a);
        if (!this.rate("host:" + A.id, 30, 60)) return;   // kept, but friends hear it with the next change
        return this.presence(A.id);
      }
      // (12-24) my player id in the game (Game.log), so friends' Ether Links can tell who formed a party with them
      case "geid": {
        const g = /^\d{1,20}$/.test(String(m.g || "")) ? String(m.g) : undefined;
        if (a.g === g) return;
        a.g = g; ws.serializeAttachment(a);
        if (!this.rate("geid:" + A.id, 10, 60)) return;
        return this.presence(A.id);
      }
      // (12-24) ask a friend who is hosting (and showing it) to let you into their fleet. They answer with a normal
      // invite ("inv"), which the asker's app accepts by itself, or "jdec". One pending ask per host, 2 minutes.
      case "jreq": {
        if (!this.rateDb("jreq:" + A.id, 30, 3600)) return err("RATE");
        const B = target(); if (!B || !this.isFriend(A.id, B.id) || !this.allowed(A, B)) return err("NOT_FOUND");
        const L = this.live(); if (!this.hostOf(A, B, L)) return err("NOT_HOSTING");
        if (!this.rate("jreq1:" + A.id + ":" + B.id, 1, INVITE_TTL)) return err("WAIT");
        const exp = now() + INVITE_TTL;
        await this.push(B.id, {t: "jreq", h: A.handle, exp});
        return this.send(ws, {t: "ok", ref: m.ref, exp});
      }
      case "jdec": {
        if (!this.rate("edit:" + A.id, 30, 60)) return err("RATE");
        const B = target(); if (B && this.isFriend(A.id, B.id)) await this.push(B.id, {t: "jdec", h: A.handle});
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "set": {
        if (!this.rate("set:" + A.id, 20, 60)) return err("RATE");
        const pick = (v: any, ok: string[], d: string) => ok.includes(v) ? v : d;
        const off = m.appearOffline ? 1 : 0;
        this.sql.exec(`UPDATE accounts SET appear_off=?, find=?, reqs=?, auto_nf=? WHERE id=?`, off, pick(m.find, ["all", "group", "none"], A.find), pick(m.requests, ["all", "group", "none"], A.reqs), m.autoNonFriends ? 1 : 0, A.id);
        if (off !== A.appear_off) await this.presence(A.id);
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "search": {
        if (!this.rate("search:" + A.id, 12, 60)) return err("RATE");
        const qs = String(m.q || "").toLowerCase().replace(/[^a-z0-9_-]/g, ""); if (qs.length < 2) return this.send(ws, {t: "res", id: m.id, ref: m.ref, list: []});
        const rows = this.q(`SELECT * FROM accounts WHERE hlc LIKE ? ESCAPE '\\' AND id<>? AND clash=0 AND banned=0 AND key_id IS NOT NULL ORDER BY (hlc=?) DESC, (hlc LIKE ? ESCAPE '\\') DESC, hlc LIMIT 40`, `%${likeEsc(qs)}%`, A.id, qs, `${likeEsc(qs)}%`);
        const list = rows.filter(B => this.allowed(A, B) && (this.isFriend(A.id, B.id) || B.find === "all" || (B.find === "group" && this.sameGroup(A, B))))
          .slice(0, 10).map(B => ({h: B.handle, s: this.shown(A, B), rel: this.rel(A, B)}));
        return this.send(ws, {t: "res", id: m.id, ref: m.ref, list});
      }
      case "who": {
        if (!this.rate("who:" + A.id, 20, 60)) return err("RATE");
        const list = (Array.isArray(m.h) ? m.h : []).slice(0, 30).map((h: any) => {
          const B = this.byHandle(String(h)); const ok = !!B && this.visible(A, B);   // (stress test 12-20: `find` applies here too)
          return {h: String(h), on: ok, rel: ok ? this.rel(A, B!) : "none", v: ok && this.ver(B!), box: ok ? B!.box : null, bsig: ok ? B!.bsig : null, pub: ok ? B!.pub : null};
        });
        return this.send(ws, {t: "who", id: m.id, ref: m.ref, list});
      }
      case "freq": {
        if (!this.rateDb("freq:" + A.id, 20, 3600)) return err("RATE");   // first, so answers can't be used to probe handles
        const B = target(); if (!B || !this.allowed(A, B)) return err("NOT_FOUND");
        if (this.isFriend(A.id, B.id)) return err("ALREADY");
        if (this.one(`SELECT 1 FROM reqs WHERE frm=? AND too=?`, B.id, A.id)) return this.dispatch(ws, a, {t: "facc", h: m.h, ref: m.ref});
        if (B.reqs === "none" || (B.reqs === "group" && !this.sameGroup(A, B))) return err(this.visible(A, B) ? "NOT_ALLOWED" : "NOT_FOUND");
        this.sql.exec(`INSERT OR IGNORE INTO reqs(frm, too, at) VALUES(?,?,?)`, A.id, B.id, now());
        await this.push(B.id, {t: "freq", h: A.handle});
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "facc": {
        const B = target(); if (!B || !this.one(`SELECT 1 FROM reqs WHERE frm=? AND too=?`, B.id, A.id)) return err("NOT_FOUND");
        this.sql.exec(`DELETE FROM reqs WHERE (frm=? AND too=?) OR (frm=? AND too=?)`, B.id, A.id, A.id, B.id);
        if (!this.allowed(A, B)) return err("NOT_ALLOWED");
        const [x, y] = A.id < B.id ? [A.id, B.id] : [B.id, A.id];
        this.sql.exec(`INSERT OR IGNORE INTO friends(a, b, since) VALUES(?,?,?)`, x, y, now());
        await this.push(B.id, {t: "facc", h: A.handle}); await this.send(ws, {t: "ok", ref: m.ref});
        await this.push(A.id, this.me(this.acc(A.id)!)); await this.push(B.id, this.me(this.acc(B.id)!));
        return;
      }
      // (stress test 12-20) the same answer whether the handle exists or not, and the other side hears only when
      // something between them really changed
      case "fdec": case "fcancel": {
        if (!this.rate("edit:" + A.id, 30, 60)) return err("RATE");
        const B = target();
        if (B && this.run(`DELETE FROM reqs WHERE frm=? AND too=?`, ...(m.t === "fdec" ? [B.id, A.id] : [A.id, B.id]))) await this.push(B.id, {t: "fgone", h: A.handle});
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "fremove": case "block": {
        if (!this.rate("edit:" + A.id, 30, 60)) return err("RATE");
        const B = target();
        if (B){
          const [x, y] = A.id < B.id ? [A.id, B.id] : [B.id, A.id];
          let n = this.run(`DELETE FROM friends WHERE a=? AND b=?`, x, y);
          if (m.t === "block"){
            this.sql.exec(`INSERT OR IGNORE INTO blocks(by, who) VALUES(?,?)`, A.id, B.id);
            n += this.run(`DELETE FROM reqs WHERE (frm=? AND too=?) OR (frm=? AND too=?)`, A.id, B.id, B.id, A.id);
          }
          if (n) await this.push(B.id, {t: "fgone", h: A.handle});
        }
        await this.send(ws, {t: "ok", ref: m.ref}); return this.send(ws, this.me(this.acc(A.id)!));
      }
      case "unblock": {
        if (!this.rate("edit:" + A.id, 30, 60)) return err("RATE");
        const B = target(); if (B) this.sql.exec(`DELETE FROM blocks WHERE by=? AND who=?`, A.id, B.id);
        await this.send(ws, {t: "ok", ref: m.ref}); return this.send(ws, this.me(this.acc(A.id)!));
      }
      case "auto": {
        if (!this.rate("edit:" + A.id, 30, 60)) return err("RATE");
        const B = target(); const f = B && this.isFriend(A.id, B.id); if (!f) return err("NOT_FOUND");
        this.sql.exec(`UPDATE friends SET ${f.a === A.id ? "auto_a" : "auto_b"}=? WHERE a=? AND b=?`, m.on ? 1 : 0, f.a, f.b);
        await this.send(ws, {t: "ok", ref: m.ref}); return this.send(ws, this.me(this.acc(A.id)!));
      }
      case "inv": {
        if (!this.rateDb("inv:" + A.id, 30, 3600)) return err("RATE");
        const B = this.byHandle(m.to); if (!B || !this.visible(A, B)) return err("NOT_ALLOWED");
        if (!this.reachable(A, B)) return err("OFFLINE");
        const box = String(m.box || ""); if (box.length > 4096) return err("BAD");   // a sealed invite is under 1 KB
        const id = b64(rand(9)), exp = now() + INVITE_TTL;
        // (12-21) fid: the hosted fleet this invite is for, when the host offers the relay. The player gets a relay
        // ticket only by accepting this invite in time ("invr"), and only for that fleet
        const fid = /^[0-9a-f]{16}$/.test(String(m.fid || "")) ? String(m.fid) : null;
        this.sql.exec(`INSERT INTO invites(id, frm, too, exp, fid) VALUES(?,?,?,?,?)`, id, A.id, B.id, exp, fid);   // in SQL: survives the object sleeping
        const auto = !!m.auto && (!!this.isFriend(A.id, B.id) || !!B.auto_nf);
        await this.push(B.id, {t: "inv", id, from: A.handle, fpub: A.pub, fleet: String(m.fleet || "").slice(0, 40), box, exp, auto});
        return this.send(ws, {t: "ok", ref: m.ref, id, exp});
      }
      case "relay": {   // the host's ticket for the relay (fleet link for members who can't reach it directly)
        if (!this.rateDb("relay:" + A.id, 60, 3600)) return err("RATE");
        const r = await roomOf(this.env, A.id);
        // (12-21) f: the fleet being hosted (a new one each time the host opens a fleet). Members' tickets name it
        // too, so a ticket from an earlier fleet doesn't open this one
        const f = /^[0-9a-f]{16}$/.test(String(m.fid || "")) ? String(m.fid) : "";
        return this.send(ws, {t: "relay", ref: m.ref, ticket: await makeTicket(this.env, {r, k: "h", a: A.id, e: now() + 3600, f})});
      }
      case "rt": return err("UPDATE");   // (12-21) tickets come with an accepted invite now (invr)
      case "invr": {
        const id = String(m.id || ""), I = this.one(`SELECT frm, too, exp, fid FROM invites WHERE id=?`, id);
        if (!I || I.too !== A.id || I.exp < now()) return err("EXPIRED");
        this.sql.exec(`DELETE FROM invites WHERE id=?`, id);
        await this.push(I.frm, {t: "invr", id, from: A.handle, ok: !!m.ok});
        // (12-21) accepted in time: the relay ticket for that host's fleet (12 h, for reconnects). Declined or late: none.
        // The host ends it early by kicking the player or closing the fleet (relay.ts)
        const H = this.acc(I.frm as number);
        if (m.ok && I.fid && H && this.allowed(A, H)){
          const r = await roomOf(this.env, H.id);
          return this.send(ws, {t: "ok", ref: m.ref, ticket: await makeTicket(this.env, {r, k: "m", a: A.id, e: now() + 12 * 3600, f: String(I.fid), i: id})});
        }
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "backup": {
        const id = String(m.id || ""), blob = String(m.blob || "");
        if (!/^[0-9a-f]{32}$/.test(id) || blob.length > 600) return err("BAD");
        if (!this.rateDb("backup:" + A.id, 12, 3600)) return err("RATE");
        this.sql.exec(`UPDATE accounts SET backup_id=?, backup_blob=? WHERE id=?`, id, blob, A.id);
        return this.send(ws, {t: "ok", ref: m.ref});
      }
      case "leave": {
        if (A.group_id == null) return err("NOT_IN_GROUP");
        this.log(A.group_id, A.handle, "left the group");
        this.sql.exec(`UPDATE accounts SET key_id=NULL, group_id=NULL WHERE id=?`, A.id);
        await this.presence(A.id); return this.kick(A.id, "LEFT");
      }
      case "delete": return this.deleteAccount(A, "deleted their account", A.handle);
      case "me": return this.rate("me:" + A.id, 30, 60) ? this.send(ws, this.me(A)) : err("RATE");
      case "gh": {   // (12-21) the game was signed in with another handle (or back with this account's own)
        if (!this.rate("gh:" + A.id, 6, 60)) return err("RATE");
        const was = this.ver(A), e = this.gameHandle(A, m.handle);
        if (e){ await this.send(ws, {t: "err", code: e, ref: m.ref}); return this.kick(A.id, e); }
        const B = this.acc(A.id)!;
        await this.send(ws, {t: "ok", ref: m.ref});
        if (this.ver(B) !== was){ this.L("info", "verified changed", {acct: A.id, handle: A.handle, game: B.gh, v: this.ver(B)}); await this.push(A.id, this.me(B)); await this.presence(A.id); }
        return;
      }
    }
    return err("UNKNOWN");
  }
  async signedIn(ws: WebSocket, a: Att, A: Row, m: Row){
    // (12-21, KinaImma) the account keeps the handle it was registered with. The game's handle now is only kept to
    // tell whether it matches (verified); signed into someone else's RSI account, the account isn't renamed
    { const e = this.gameHandle(A, m.handle);
      if (e){ await this.send(ws, {t: "err", code: e, ref: m.ref}); return this.shut(ws, this.att(ws), 4001, e); }   // not left half signed in
      A = this.acc(A.id)!; }
    if (a.box && a.box !== A.box) this.sql.exec(`UPDATE accounts SET box=?, bsig=? WHERE id=?`, a.box, a.bsig, A.id);
    this.sql.exec(`UPDATE accounts SET seen=?, app=? WHERE id=?`, now(), a.app || "", A.id);
    a.st = "auth"; a.acct = A.id; a.s = m.s === "game" ? "game" : "online"; ws.serializeAttachment(a);
    // one key in many places (two copies of the app, a reconnect loop): the oldest sessions past PER_ACCT go
    const sess = this.socketsOf(A.id).filter(s => this.att(s).st === "auth").sort((x, y) => this.att(x).at - this.att(y).at);
    for (const s of sess.slice(0, Math.max(0, sess.length - PER_ACCT))){ this.L("info", "too many sessions, oldest closed", {acct: A.id, c: this.att(s).c});
      await this.send(s, {t: "bye", why: "TOO_MANY"}); this.shut(s, this.att(s), 4009, "too many sessions"); }
    this.L("info", "signed in", {c: a.c, tr: a.tr, acct: A.id, handle: A.handle, app: a.app, group: A.group_id, clash: !!A.clash});
    await this.send(ws, this.me(this.acc(A.id)!));
    return this.presence(A.id, ws);
  }
  /** "Delete my FrontierNav account": everything goes, except what keeps a ban in force */
  async deleteAccount(A: Row, why: string, actor: string){
    const banned = !!A.banned, hs = [...new Set([A.hlc, ...JSON.parse(A.handles || "[]")])].filter(Boolean);
    if (banned) for (const h of hs) this.sql.exec(`INSERT OR REPLACE INTO hbans(hlc, pub, at) VALUES(?,?,?)`, h, A.pub, now());
    for (const g of this.q(`SELECT group_id FROM gbans WHERE account_id=?`, A.id)) this.sql.exec(`UPDATE gbans SET handles=?, pub=? WHERE group_id=? AND account_id=?`, JSON.stringify(hs), A.pub, g.group_id, A.id);
    for (const f of this.q(`SELECT * FROM friends WHERE a=? OR b=?`, A.id, A.id)) await this.push(f.a === A.id ? f.b : f.a, {t: "fgone", h: A.handle});
    this.sql.exec(`DELETE FROM friends WHERE a=? OR b=?`, A.id, A.id);
    this.sql.exec(`DELETE FROM reqs WHERE frm=? OR too=?`, A.id, A.id);
    this.sql.exec(`DELETE FROM blocks WHERE by=? OR who=?`, A.id, A.id);
    this.sql.exec(`UPDATE keys SET bound=NULL, state=CASE WHEN kind='user' THEN 'retired' ELSE state END WHERE bound=?`, A.id);
    if (!banned) this.sql.exec(`DELETE FROM gbans WHERE account_id=? AND pub IS NULL`, A.id);
    this.sql.exec(`DELETE FROM accounts WHERE id=?`, A.id);
    this.log(A.group_id, actor, why + (banned ? " (ban kept)" : ""));
    return this.kick(A.id, "DELETED");
  }
}

// FrontierNav admin website (/admin): KinaImma (OWNER_EMAIL) sees everything; group admins see only their group.
// The Worker (index.ts) has already checked Cloudflare Access and passes the signed-in email as X-FN-Email.
// Here: the authenticator (TOTP) on top, then every action is checked against the caller's role and group.
import qrcode from "qrcode-generator";
import type {Hub, Row} from "./hub";
import {b32, b64, rand, totpOk, vaultSeal, vaultOpen, newKeyText, keyPub, hex, sha256, utf8} from "./crypto";
import ADMIN_HTML from "./admin.html";
import {scrub} from "./log";

const now = () => Math.floor(Date.now() / 1000);
const SESSION_H = 12;
const SHOW_WINDOW = 360;   // seconds a key can be shown again after one authenticator code (that key, that sign-in only)
const json = (o: any, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), {status, headers: {"Content-Type": "application/json", "Cache-Control": "no-store", ...headers}});
const SEC_HEADERS = {"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store"};

type Who = {email: string, owner: boolean, groups: number[], label: string};
function who(h: Hub, email: string): Who {
  const e = email.toLowerCase();
  const owner = !!h.E.OWNER_EMAIL && e === h.E.OWNER_EMAIL.toLowerCase();
  // (12-21) the activity log names an admin by handle, never by email
  const label = owner ? "admin" : String(h.one(`SELECT handle FROM gadmins WHERE lower(email)=? AND handle IS NOT NULL`, e)?.handle || "group admin");
  return {email: e, owner, groups: h.q(`SELECT group_id FROM gadmins WHERE lower(email)=?`, e).map(r => r.group_id as number), label};
}
function cookie(req: Request, name: string){ const m = (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`)); return m ? m[1] : ""; }

/** every admin request goes in the debug log: who, which action, what it touched (never codes or secrets), the outcome */
export async function adminApi(h: Hub, req: Request): Promise<Response> {
  const t0 = Date.now(), url = new URL(req.url), email = (req.headers.get("X-FN-Email") || "").toLowerCase();
  let m: Row | null = null;   // read once, here, and handed on
  if (url.pathname === "/admin/api" && req.method === "POST") try { m = await req.json(); } catch {}
  const res = await adminInner(h, req, m);
  m = m && typeof m === "object" ? m : {};
  const f = scrub(m); delete f.code;   // here "code" is an authenticator code
  const quiet = !m.op || m.op === "state" || m.op === "hello";
  h.L(res.status >= 400 ? "warn" : quiet ? "debug" : "info", "admin", {email, path: url.pathname, status: res.status, ms: Date.now() - t0, ...f});
  return res;
}

const TRIES = 5, LOCK_SECS = 900;   // wrong authenticator codes per email, then a lock (stress test 12-20: was 120 a minute)

async function adminInner(h: Hub, req: Request, body: Row | null): Promise<Response> {
  const url = new URL(req.url), email = req.headers.get("X-FN-Email") || "";
  if (!email) return new Response("sign-in required", {status: 401});
  const W = who(h, email);
  if (!W.owner && !W.groups.length) return new Response("This account isn't a FrontierNav admin.", {status: 403, headers: SEC_HEADERS});
  if (url.pathname === "/admin" || url.pathname === "/admin/") return new Response(ADMIN_HTML, {headers: {"Content-Type": "text/html; charset=utf-8", ...SEC_HEADERS}});
  if (url.pathname !== "/admin/api" || req.method !== "POST") return new Response("not found", {status: 404});
  if (req.headers.get("X-FN") !== "1") return json({err: "BAD_REQUEST"}, 400);   // custom header: no cross-site form posts
  if (!h.rate("admin:" + W.email, 120, 60)) return json({err: "RATE"}, 429);
  if (!body || typeof body !== "object") return json({err: "BAD_REQUEST"}, 400);
  const m: Row = body;

  // ---- authenticator ----
  const T = h.one(`SELECT * FROM totp WHERE email=?`, W.email);
  // wrong codes: TRIES per LOCK_SECS, then nothing is checked until the window ends; one activity line when it locks
  const locked = () => { const r = h.one(`SELECT n, t0 FROM tfail WHERE email=?`, W.email); return r && now() - r.t0 < LOCK_SECS && r.n >= TRIES ? r.t0 + LOCK_SECS - now() : 0; };
  const failed = () => {
    const r = h.one(`SELECT n, t0 FROM tfail WHERE email=?`, W.email), t = now();
    const n = r && t - r.t0 < LOCK_SECS ? r.n + 1 : 1;
    h.sql.exec(`INSERT INTO tfail(email, n, t0) VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET n=excluded.n, t0=excluded.t0`, W.email, n, n === 1 ? t : r!.t0);
    if (n === TRIES) h.log(null, W.label, `${TRIES} wrong authenticator codes: locked for ${LOCK_SECS / 60} minutes`);
  };
  const lockedRes = (s: number) => json({err: "LOCKED", retry: s}, 429, {"Retry-After": String(s)});
  // a code, once: rejects replays of the last one used. The counter is written only if it is still newer after the
  // await (stress test 12-20: the same code sent twice at once was accepted twice)
  const useCode = async (t: Row, code: string, confirm: boolean) => {
    const ctr = await totpOk(await vaultOpen(h.E.VAULT_KEY, t.enc), code);
    if (ctr == null || !h.run(`UPDATE totp SET last=?${confirm ? ", confirmed=1" : ""} WHERE email=? AND last<?`, ctr, W.email, ctr)){ failed(); return false; }
    h.sql.exec(`DELETE FROM tfail WHERE email=?`, W.email); return true;
  };
  const fresh = async (code: string) => {
    const t = h.one(`SELECT * FROM totp WHERE email=? AND confirmed=1`, W.email); if (!t) return false;
    return useCode(t, code, false);
  };
  if (m.op === "hello"){
    if (T?.confirmed){
      const tok = cookie(req, "fn_s"), s = tok && h.one(`SELECT * FROM sessions WHERE tok=? AND email=? AND exp>?`, tok, W.email, now());
      return json({stage: s ? "in" : "code", email: W.email, owner: W.owner});
    }
    // first visit: make (or re-show) the authenticator secret. Only reachable through Access with an admin's email.
    let secret: string;
    if (T) secret = await vaultOpen(h.E.VAULT_KEY, T.enc);
    else { secret = b32(rand(20)); h.sql.exec(`INSERT INTO totp(email, enc) VALUES(?,?)`, W.email, await vaultSeal(h.E.VAULT_KEY, secret)); }
    const uri = `otpauth://totp/FrontierNav:${encodeURIComponent(W.email)}?secret=${secret}&issuer=FrontierNav&algorithm=SHA1&digits=6&period=30`;
    const qr = qrcode(0, "M"); qr.addData(uri); qr.make();
    return json({stage: "enroll", email: W.email, owner: W.owner, secret: secret.replace(/(.{4})/g, "$1 ").trim(), qr: "data:image/svg+xml;base64," + b64(new TextEncoder().encode(qr.createSvgTag({cellSize: 5, margin: 3, scalable: true})))});
  }
  // lockout (12-21): the owner lost their authenticator. relay/reset-totp.ps1 makes a one-time code on their PC and
  // stores only its SHA-256 as the TOTP_RESET secret. The right code, signed in through Access as the owner, removes
  // the owner's authenticator (next step: set up a new one). Wrong codes count toward the same lock as wrong
  // authenticator codes; a code works once even if the secret is never removed.
  if (m.op === "lockout"){
    if (!W.owner) return json({err: "NOT_ALLOWED"}, 403);
    const lk = locked(); if (lk) return lockedRes(lk);
    const want = String(h.E.TOTP_RESET || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(want)) return json({err: "NO_LOCKOUT"}, 400);
    const got = hex(await sha256(utf8(String(m.code || "").replace(/[\s-]/g, "").toUpperCase())));
    let diff = 0; for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
    if (diff || h.cfg("lockout_used") === want){ failed(); return json({err: "BAD_LOCKOUT"}, 403); }
    h.setCfg("lockout_used", want);
    h.sql.exec(`DELETE FROM totp WHERE email=?`, W.email); h.sql.exec(`DELETE FROM sessions WHERE email=?`, W.email); h.sql.exec(`DELETE FROM tfail WHERE email=?`, W.email);
    h.log(null, W.label, "removed their authenticator with a lockout code");
    return json({ok: true});
  }
  if (m.op === "login"){
    const t = h.one(`SELECT * FROM totp WHERE email=?`, W.email); if (!t) return json({err: "ENROLL_FIRST"}, 400);
    const lk = locked(); if (lk) return lockedRes(lk);
    if (!(await useCode(t, String(m.code || ""), true))) return json({err: "BAD_CODE"}, 403);
    const tok = b64(rand(24)).replace(/[+/=]/g, c => ({"+": "-", "/": "_", "=": ""}[c]!));
    h.sql.exec(`DELETE FROM sessions WHERE exp<?`, now());
    h.sql.exec(`INSERT INTO sessions(tok, email, exp) VALUES(?,?,?)`, tok, W.email, now() + SESSION_H * 3600);
    h.log(null, W.label, "signed in to the admin site");
    return json({ok: true}, 200, {"Set-Cookie": `fn_s=${tok}; Path=/admin; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_H * 3600}`});
  }
  const tok = cookie(req, "fn_s");
  if (!tok || !h.one(`SELECT 1 FROM sessions WHERE tok=? AND email=? AND exp>?`, tok, W.email, now())) return json({err: "SIGNED_OUT"}, 401);
  if (m.op === "logout"){ h.sql.exec(`DELETE FROM sessions WHERE tok=?`, tok); h.sql.exec(`DELETE FROM kgrants WHERE tok=?`, tok); return json({ok: true}, 200, {"Set-Cookie": "fn_s=; Path=/admin; Secure; HttpOnly; SameSite=Strict; Max-Age=0"}); }

  // ---- scope ----
  const actor = W.label;
  const mayGroup = (g: any) => W.owner || W.groups.includes(Number(g));
  const keyRow = (id: any) => h.one(`SELECT * FROM keys WHERE id=?`, Number(id));
  const acctRow = (id: any) => h.one(`SELECT * FROM accounts WHERE id=?`, Number(id));
  const deny = () => json({err: "NOT_ALLOWED"}, 403);
  const protectedHandles = (g: number) => {   // group admins can't ban other admins of the group or KinaImma
    const hs = h.q(`SELECT handle FROM gadmins WHERE group_id=? AND handle IS NOT NULL`, g).map(r => String(r.handle).toLowerCase());
    const oh = h.cfg("owner_handle"); if (oh) hs.push(oh.toLowerCase()); return hs;
  };
  const makeKey = async (kind: "user" | "group", label: string, group: number | null) => {
    const text = newKeyText(kind === "user" ? "FNU" : "FNG"), kp = b64(await keyPub(text));
    h.sql.exec(`INSERT INTO keys(kind, label, group_id, kpub, enc, hint, created) VALUES(?,?,?,?,?,?,?)`, kind, label, group, kp, await vaultSeal(h.E.VAULT_KEY, text), text.slice(-4), now());
    return text;
  };
  const emptyGroup = async (g: number, why: string) => {
    const ids = h.q(`SELECT id FROM accounts WHERE group_id=?`, g).map(r => r.id as number);
    h.sql.exec(`UPDATE accounts SET key_id=NULL, group_id=NULL WHERE group_id=?`, g);
    h.sql.exec(`UPDATE groups SET quiet_until=? WHERE id=?`, now() + 7 * 86400, g);
    for (const id of ids){ await h.presence(id); await h.kick(id, why); }
    return ids.length;
  };

  switch (m.op){
    case "state": return json(state(h, W));
    case "createKey": {
      if (m.kind === "user"){ if (!W.owner) return deny(); const label = String(m.label || "").slice(0, 40) || "User key"; const text = await makeKey("user", label, null); h.log(null, actor, `created user key “${label}”`); return json({ok: true, key: text}); }
      let g = m.group != null ? Number(m.group) : null;
      if (g == null){
        if (!W.owner) return deny();
        const name = String(m.name || "").trim().slice(0, 24); if (!name) return json({err: "NAME"}, 400);
        g = h.one(`INSERT INTO groups(name, key_limit, created, quiet_until) VALUES(?,?,?,?) RETURNING id`, name, Math.max(1, Number(m.limit) || 1), now(), now() + 7 * 86400)!.id as number;
        for (const a of (Array.isArray(m.admins) ? m.admins : []).slice(0, 10)){ const e = String(a.email || "").trim().toLowerCase(); if (/^[^@\s]+@[^@\s]+$/.test(e)) h.sql.exec(`INSERT OR IGNORE INTO gadmins(group_id, email, handle) VALUES(?,?,?)`, g, e, String(a.handle || "").trim() || null); }
      }
      if (!mayGroup(g)) return deny();
      const G = h.one(`SELECT * FROM groups WHERE id=?`, g); if (!G) return json({err: "NO_GROUP"}, 404);
      const active = h.q(`SELECT 1 FROM keys WHERE group_id=? AND state='active'`, g).length;
      if (active >= G.key_limit) return json({err: "LIMIT", limit: G.key_limit}, 400);
      const text = await makeKey("group", G.name, g as number);
      h.sql.exec(`UPDATE groups SET quiet_until=? WHERE id=?`, now() + 7 * 86400, g);
      h.log(g as number, actor, `created a key for ${G.name}`); return json({ok: true, key: text});
    }
    case "showKey": {
      const K = keyRow(m.id); if (!K || K.state !== "active" || (K.kind === "user" ? !W.owner : !mayGroup(K.group_id))) return deny();
      const g = h.one(`SELECT exp FROM kgrants WHERE tok=? AND key_id=? AND exp>?`, tok, K.id, now());
      if (g) return json({ok: true, key: await vaultOpen(h.E.VAULT_KEY, K.enc), left: g.exp - now()});
      if (!m.code) return json({err: "NEED_CODE"});
      const lk = locked(); if (lk) return lockedRes(lk);
      if (!(await fresh(String(m.code)))) return json({err: "BAD_CODE"}, 403);
      h.sql.exec(`DELETE FROM kgrants WHERE exp<?`, now());
      h.sql.exec(`INSERT OR REPLACE INTO kgrants(tok, key_id, exp) VALUES(?,?,?)`, tok, K.id, now() + SHOW_WINDOW);
      h.log(K.group_id, actor, `showed key …${K.hint}`); return json({ok: true, key: await vaultOpen(h.E.VAULT_KEY, K.enc), left: SHOW_WINDOW});
    }
    case "resetKey": case "regenKey": {
      const K = keyRow(m.id); if (!K || K.kind !== "group" || !mayGroup(K.group_id)) return deny();
      const n = await emptyGroup(K.group_id, "GROUP_RESET"); let text: string | undefined;
      if (m.op === "regenKey"){ h.sql.exec(`UPDATE keys SET state='retired' WHERE id=?`, K.id); text = await makeKey("group", K.label, K.group_id); }
      h.log(K.group_id, actor, `${m.op === "regenKey" ? "regenerated" : "reset"} the key · ${n} members removed`);
      return json({ok: true, key: text});
    }
    case "retireKey": { const K = keyRow(m.id); if (!K || !W.owner) return deny(); h.sql.exec(`UPDATE keys SET state='retired' WHERE id=?`, K.id); h.log(K.group_id, actor, `retired key “${K.label}” · accounts stay in`); return json({ok: true}); }
    case "deleteKey": { const K = keyRow(m.id); if (!K || !W.owner || K.bound != null || h.one(`SELECT 1 FROM accounts WHERE key_id=?`, K.id)) return deny(); h.sql.exec(`DELETE FROM keys WHERE id=?`, K.id); h.log(null, actor, `deleted unused key “${K.label}”`); return json({ok: true}); }
    case "resetAccountKey": {   // lets the account use a different key (it's signed out until it does)
      const A = acctRow(m.acct); if (!A || !W.owner) return deny();
      h.sql.exec(`UPDATE keys SET state='retired' WHERE id=? AND kind='user'`, A.key_id);
      h.sql.exec(`UPDATE accounts SET key_id=NULL, group_id=NULL WHERE id=?`, A.id); await h.kick(A.id, "KEY_RESET");
      h.log(A.group_id, actor, `reset key for ${A.handle}`); return json({ok: true});
    }
    case "ban": case "unban": {
      const A = acctRow(m.acct); if (!A || !W.owner) return deny();
      h.sql.exec(`UPDATE accounts SET banned=? WHERE id=?`, m.op === "ban" ? 1 : 0, A.id);
      if (m.op === "ban"){ await h.presence(A.id); await h.kick(A.id, "BANNED"); } else h.sql.exec(`DELETE FROM hbans WHERE pub=?`, A.pub);
      h.log(A.group_id, actor, `${m.op === "ban" ? "banned" : "unbanned"} ${A.handle} from FrontierNav`); return json({ok: true});
    }
    case "gban": {
      const A = acctRow(m.acct), g = A?.group_id; if (!A || g == null || !mayGroup(g)) return deny();
      if (!W.owner && protectedHandles(g).includes(String(A.hlc))) return json({err: "PROTECTED"}, 403);
      const hs = [...new Set([A.hlc, ...JSON.parse(A.handles || "[]")])];
      h.sql.exec(`INSERT OR REPLACE INTO gbans(group_id, account_id, handles, at) VALUES(?,?,?,?)`, g, A.id, JSON.stringify(hs), now());
      h.sql.exec(`UPDATE accounts SET key_id=NULL, group_id=NULL WHERE id=?`, A.id);
      await h.presence(A.id); await h.kick(A.id, "GROUP_BANNED");
      h.log(g, actor, `banned ${A.handle} from ${h.one(`SELECT name FROM groups WHERE id=?`, g)?.name}`); return json({ok: true});
    }
    case "gunban": {
      const g = Number(m.group); if (!mayGroup(g)) return deny();
      const r = h.one(`SELECT * FROM gbans WHERE group_id=? AND account_id=?`, g, Number(m.acct)); if (!r) return json({err: "NOT_FOUND"}, 404);
      h.sql.exec(`DELETE FROM gbans WHERE group_id=? AND account_id=?`, g, Number(m.acct));
      h.log(g, actor, `unbanned ${JSON.parse(r.handles || "[]")[0] || "a player"}`); return json({ok: true});
    }
    case "setHandle": {   // (12-21) RSI changed this player's handle: the account takes the new one (it's otherwise fixed)
      const A = acctRow(m.acct); if (!A || !W.owner) return deny();
      const v = String(m.handle || "").trim(); if (!h.normHandle(v)) return json({err: "HANDLE"}, 400);
      const e = h.updateHandle({...A, hlc: A.hlc}, v); if (e) return json({err: e}, 400);
      h.log(A.group_id, actor, `set ${A.handle}'s handle to ${v}`); await h.push(A.id, h.me(h.acc(A.id)!)); await h.presence(A.id); return json({ok: true}); }
    case "keep": {   // this account keeps the handle; every other claimant is flagged (stress test 12-20: the squatter kept it)
      const A = acctRow(m.acct); if (!A || !W.owner) return deny();
      h.sql.exec(`UPDATE accounts SET clash=0 WHERE id=?`, A.id); h.sql.exec(`UPDATE accounts SET clash=1 WHERE hlc=? AND id<>?`, A.hlc, A.id);
      h.log(A.group_id, actor, `kept ${A.handle} (handle clash)`); return json({ok: true}); }
    case "setGroup": {
      const g = Number(m.group); if (!W.owner || !h.one(`SELECT 1 FROM groups WHERE id=?`, g)) return deny();
      if (m.name) h.sql.exec(`UPDATE groups SET name=? WHERE id=?`, String(m.name).trim().slice(0, 24), g);
      if (m.limit) h.sql.exec(`UPDATE groups SET key_limit=? WHERE id=?`, Math.max(1, Number(m.limit) || 1), g);
      if (Array.isArray(m.admins)){
        h.sql.exec(`DELETE FROM gadmins WHERE group_id=?`, g);
        for (const a of m.admins.slice(0, 10)){ const e = String(a.email || "").trim().toLowerCase(); if (/^[^@\s]+@[^@\s]+$/.test(e)) h.sql.exec(`INSERT OR IGNORE INTO gadmins(group_id, email, handle) VALUES(?,?,?)`, g, e, String(a.handle || "").trim() || null); }
      }
      h.log(g, actor, "changed the group's settings"); return json({ok: true});
    }
    case "resetTotp": { if (!W.owner) return deny(); h.sql.exec(`DELETE FROM totp WHERE email=?`, String(m.email || "").toLowerCase()); h.sql.exec(`DELETE FROM sessions WHERE email=?`, String(m.email || "").toLowerCase()); h.log(null, actor, `reset the authenticator for ${h.one(`SELECT handle FROM gadmins WHERE lower(email)=? AND handle IS NOT NULL`, String(m.email || "").toLowerCase())?.handle || "a group admin"}`); return json({ok: true}); }
    case "version": {
      if (!W.owner) return deny();
      const min = String(m.min || "").trim(); if (!/^\d+(\.\d+){0,3}$/.test(min)) return json({err: "VERSION"}, 400);
      h.setCfg("min", min); h.setCfg("crit", m.critical ? "1" : "0"); h.setCfg("after", String(m.critical ? now() : now() + 3 * 86400));
      h.log(null, actor, `required Ether Link ${min}${m.critical ? " now (critical)" : " from " + new Date((now() + 3 * 86400) * 1000).toISOString().slice(0, 10)}`); return json({ok: true});
    }
    case "ownerHandle": {
      if (!W.owner) return deny();
      const v = String(m.handle || "").trim();
      if (v && !/^[A-Za-z0-9_-]{2,60}$/.test(v)) return json({err: "HANDLE"}, 400);
      h.setCfg("owner_handle", v); h.log(null, actor, v ? `set the owner handle to ${v}` : "cleared the owner handle");
      return json({ok: true});
    }
  }
  return json({err: "UNKNOWN"}, 400);
}

function state(h: Hub, W: Who){
  const L = h.live();   // one pass over the sockets for every account below
  const acctOut = (A: Row) => ({id: A.id, handle: A.handle, was: JSON.parse(A.handles || "[]").filter((x: string) => x !== A.hlc), key: A.key_id, group: A.group_id,
    first: A.created, seen: A.seen, s: A.banned ? "off" : h.liveStatus(A.id, L), clash: !!A.clash, banned: !!A.banned, app: A.app || "",
    game: A.gh || "", v: h.ver(A)});   // (12-21) the handle the game is signed in with now, and whether it's the account's own
  const groupOut = (G: Row) => {
    const joins = h.q(`SELECT COUNT(*) n FROM joins WHERE group_id=? AND at>?`, G.id, now() - 86400)[0].n as number;
    const members = h.q(`SELECT * FROM accounts WHERE group_id=?`, G.id).map(acctOut);
    return {id: G.id, name: G.name, limit: G.key_limit, quietUntil: G.quiet_until, joins24: joins, alert: now() > G.quiet_until && joins > 5,
      admins: h.q(`SELECT email, handle FROM gadmins WHERE group_id=?`, G.id),
      keys: h.q(`SELECT id, kind, label, hint, state, created FROM keys WHERE group_id=? ORDER BY id DESC`, G.id).map(k => ({...k, members: h.q(`SELECT COUNT(*) n FROM accounts WHERE key_id=?`, k.id)[0].n})),
      members, banned: h.q(`SELECT account_id id, handles, at FROM gbans WHERE group_id=?`, G.id).map(b => ({id: b.id, handle: JSON.parse(b.handles || "[]")[0] || "?", at: b.at})),
      activity: h.q(`SELECT at, actor, text FROM activity WHERE group_id=? ORDER BY id DESC LIMIT 40`, G.id)};
  };
  const version = {min: h.cfg("min", ""), after: +h.cfg("after", "0") || null, critical: h.cfg("crit", "0") === "1"};
  const myHandle = W.owner ? h.cfg("owner_handle", "") : (h.one(`SELECT handle FROM gadmins WHERE lower(email)=? AND handle IS NOT NULL`, W.email)?.handle || "");
  if (!W.owner) return {role: "group", email: W.email, myHandle, groups: h.q(`SELECT * FROM groups WHERE id IN (${W.groups.map(() => "?").join(",") || "NULL"})`, ...W.groups).map(groupOut), version};
  const accounts = h.q(`SELECT * FROM accounts ORDER BY seen DESC LIMIT 1000`).map(acctOut);
  const keys = h.q(`SELECT k.*, g.name gname FROM keys k LEFT JOIN groups g ON g.id=k.group_id ORDER BY k.id DESC`).map(k => ({id: k.id, kind: k.kind, label: k.label, group: k.group_id, gname: k.gname, hint: k.hint, state: k.state, created: k.created,
    used: k.kind === "user" ? (k.bound != null ? h.one(`SELECT handle FROM accounts WHERE id=?`, k.bound)?.handle || "deleted" : "") : h.q(`SELECT COUNT(*) n FROM accounts WHERE key_id=?`, k.id)[0].n}));
  return {role: "owner", email: W.email, myHandle, ownerHandle: h.cfg("owner_handle", ""),
    overview: {accounts: h.one(`SELECT COUNT(*) n FROM accounts`)!.n, game: [...L.st.values()].filter(s => s === "game").length,   // all accounts, not just the 1000 listed
      online: [...L.st.values()].filter(s => s === "online").length, banned: h.one(`SELECT COUNT(*) n FROM accounts WHERE banned=1`)!.n},
    keys, groups: h.q(`SELECT * FROM groups ORDER BY id`).map(groupOut), accounts,
    gbans: h.q(`SELECT group_id, account_id FROM gbans`), activity: h.q(`SELECT at, group_id, actor, text FROM activity ORDER BY id DESC LIMIT 80`),
    admins: h.q(`SELECT email, MAX(handle) handle FROM gadmins GROUP BY email`).map(r => ({email: r.email, handle: r.handle || "", enrolled: !!h.one(`SELECT 1 FROM totp WHERE email=? AND confirmed=1`, r.email)})), version};
}

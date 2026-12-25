// FrontierNav Worker entry: health, the app WebSocket (/v1/ws), the fleet relay (/v1/relay) and the admin site (/admin, behind Cloudflare Access).
import {Hub, type Env} from "./hub";
import {Relay} from "./relay";
import {unb64, utf8} from "./crypto";
import {mkLog} from "./log";
export {Hub, Relay};

type DevEnv = Env & {DEV_EMAIL?: string};
let jwks: {at: number, keys: JsonWebKey[]} | null = null;

function b64url(s: string){ return unb64(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)); }
/** Cloudflare Access: verify the signed JWT ourselves (signature, issuer, audience, expiry). Returns the email or null. */
async function accessEmail(req: Request, env: Env): Promise<string | null> {
  const L = mkLog(env, "access"), no = (why: string, f: Record<string, unknown> = {}) => { L("warn", "admin sign-in refused", {why, path: new URL(req.url).pathname, ...f}); return null; };
  const tok = req.headers.get("Cf-Access-Jwt-Assertion") || (req.headers.get("Cookie") || "").match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1];
  if (!tok) return no("no Access token (is the Access app on /admin?)");
  const [h, p, s] = tok.split("."); if (!h || !p || !s) return no("malformed token");
  let head: any, body: any;
  try { head = JSON.parse(new TextDecoder().decode(b64url(h))); body = JSON.parse(new TextDecoder().decode(b64url(p))); } catch { return no("malformed token"); }
  if (head.alg !== "RS256") return no("unexpected algorithm", {alg: head.alg});
  const iss = `https://${env.ACCESS_TEAM}`;
  if (body.iss !== iss) return no("wrong team (ACCESS_TEAM)", {iss: body.iss});
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!aud.includes(env.ACCESS_AUD)) return no("wrong application (ACCESS_AUD)");
  const t = Date.now() / 1000; if (!(body.exp > t) || (body.nbf && body.nbf > t + 60)) return no("expired", {exp: body.exp});
  if (!jwks || Date.now() - jwks.at > 3600e3 || !jwks.keys.some((k: any) => k.kid === head.kid)){
    const r = await fetch(`${iss}/cdn-cgi/access/certs`); if (!r.ok) return no("couldn't fetch Access certificates", {status: r.status});
    jwks = {at: Date.now(), keys: ((await r.json()) as any).keys || []};
  }
  const jwk = jwks.keys.find((k: any) => k.kid === head.kid); if (!jwk) return no("unknown signing key");
  const key = await crypto.subtle.importKey("jwk", jwk, {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"}, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), utf8(`${h}.${p}`));
  if (!ok) return no("bad signature");
  if (typeof body.email !== "string") return no("no email in token");
  L("debug", "admin sign-in ok", {email: body.email.toLowerCase()});
  return body.email.toLowerCase();
}

export default {
  async fetch(req: Request, env: DevEnv): Promise<Response> {
    const url = new URL(req.url);
    const hub = () => env.HUB.get(env.HUB.idFromName("hub"));
    if (url.pathname === "/v1/health") return Response.json({ok: true, v: 1});
    if (url.pathname === "/v1/ws") return hub().fetch(req);
    if (url.pathname === "/v1/relay") return env.RELAY.get(env.RELAY.idFromName("relay")).fetch(req);
    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")){
      // local testing only (wrangler dev on this machine): a fixed email instead of Access
      // (.dev.vars is never deployed; the connecting address is checked too in case DEV_EMAIL were ever set by mistake)
      const ip = req.headers.get("CF-Connecting-IP") || "";
      const local = !!env.DEV_EMAIL && (ip === "" || ip === "127.0.0.1" || ip === "::1");
      const email = local ? (req.headers.get("X-Dev-Email") || env.DEV_EMAIL!).toLowerCase() : await accessEmail(req, env);
      if (!email) return new Response("Sign in through Cloudflare Access.", {status: 401});
      const headers = new Headers(req.headers); headers.delete("X-FN-Email"); headers.set("X-FN-Email", email);
      return hub().fetch(new Request(req.url, {method: req.method, headers, body: req.method === "POST" ? await req.arrayBuffer() : undefined}));
    }
    if (url.pathname === "/") return new Response("FrontierNav", {headers: {"Content-Type": "text/plain"}});
    return new Response("not found", {status: 404});
  },
};

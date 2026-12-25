// FrontierNav crypto helpers (Web Crypto in the Workers runtime). See PROTOCOL.md.
const te = new TextEncoder();
export const utf8 = (s: string) => te.encode(s);
export const fromUtf8 = (b: Uint8Array) => new TextDecoder().decode(b);

export function b64(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = ""; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}
export function unb64(s: string): Uint8Array {
  const bin = atob(s); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export const hex = (b: ArrayBuffer | Uint8Array) => [...(b instanceof Uint8Array ? b : new Uint8Array(b))].map(x => x.toString(16).padStart(2, "0")).join("");
export function cat(...parts: (Uint8Array | string)[]): Uint8Array {
  const bs = parts.map(p => typeof p === "string" ? utf8(p) : p);
  const out = new Uint8Array(bs.reduce((n, b) => n + b.length, 0)); let o = 0;
  for (const b of bs){ out.set(b, o); o += b.length; }
  return out;
}
export const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export async function sha256(b: Uint8Array) { return new Uint8Array(await crypto.subtle.digest("SHA-256", b)); }

export async function hkdf(ikm: Uint8Array, salt: Uint8Array | string, info: string, len = 32): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const s = typeof salt === "string" ? utf8(salt) : salt;
  return new Uint8Array(await crypto.subtle.deriveBits({name: "HKDF", hash: "SHA-256", salt: s, info: utf8(info)}, k, len * 8));
}

// AES-256-GCM
export async function seal(key: Uint8Array, iv: Uint8Array, pt: Uint8Array, aad: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  return new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData: utf8(aad)}, k, pt));
}
export async function open(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, aad: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv, additionalData: utf8(aad)}, k, ct));
}

// Ed25519
export async function edVerify(pub: Uint8Array, sig: Uint8Array, msg: Uint8Array): Promise<boolean> {
  if (pub.length !== 32 || sig.length !== 64) return false;
  try {
    const k = await crypto.subtle.importKey("raw", pub, {name: "Ed25519"}, false, ["verify"]);
    return await crypto.subtle.verify({name: "Ed25519"}, k, sig, msg);
  } catch { return false; }
}
let signKey: Promise<CryptoKey> | null = null, signKeyB64 = "";
export async function edSign(pkcs8b64: string, msg: Uint8Array): Promise<Uint8Array> {
  if (!signKey || signKeyB64 !== pkcs8b64){ signKeyB64 = pkcs8b64; signKey = crypto.subtle.importKey("pkcs8", unb64(pkcs8b64), {name: "Ed25519"}, false, ["sign"]); }
  return new Uint8Array(await crypto.subtle.sign({name: "Ed25519"}, await signKey, msg));
}

// X25519
export async function x25519Pair(): Promise<{priv: CryptoKey, pub: Uint8Array}> {
  const kp = await crypto.subtle.generateKey({name: "X25519"}, true, ["deriveBits"]) as CryptoKeyPair;
  return {priv: kp.privateKey, pub: new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey) as ArrayBuffer)};
}
export async function x25519(priv: CryptoKey, peer: Uint8Array): Promise<Uint8Array> {
  const pk = await crypto.subtle.importKey("raw", peer, {name: "X25519"}, false, []);
  return new Uint8Array(await crypto.subtle.deriveBits({name: "X25519", public: pk} as any, priv, 256));
}

// keys and codes: upper case, 0->O, 1->I, only A-Z 2-9 and '-'
export function normKey(s: string): string {
  return String(s || "").toUpperCase().replace(/0/g, "O").replace(/1/g, "I").replace(/[^A-Z2-9-]/g, "");
}
const ALPHA = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";   // no 0/O/1/I/L
export function newKeyText(prefix: string): string {
  const r = rand(12); let s = prefix;
  for (let i = 0; i < 12; i++){ if (i % 4 === 0) s += "-"; s += ALPHA[r[i] % ALPHA.length]; }
  return s;
}
/** the access key's public half (what the server stores to recognise it without anyone sending it) */
export async function keyPub(keyText: string): Promise<Uint8Array> {
  const seed = await hkdf(utf8(normKey(keyText)), "FrontierNav key v1", "ed25519", 32);
  // PKCS8 wrapper for a raw Ed25519 seed
  const pk8 = cat(new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]), seed);
  const k = await crypto.subtle.importKey("pkcs8", pk8, {name: "Ed25519"}, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", k) as JsonWebKey;
  return unb64(String(jwk.x).replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - String(jwk.x).length % 4) % 4));
}

// vault: secrets at rest (access keys, authenticator seeds) under the VAULT_KEY Worker secret
export async function vaultSeal(vault: string, text: string): Promise<string> {
  const iv = rand(12); return b64(cat(iv, await seal(unb64(vault), iv, utf8(text), "FN1-vault")));
}
export async function vaultOpen(vault: string, blob: string): Promise<string> {
  const b = unb64(blob); return fromUtf8(await open(unb64(vault), b.slice(0, 12), b.slice(12), "FN1-vault"));
}

// TOTP (RFC 6238: SHA-1, 30 s, 6 digits), base32 secrets
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function b32(b: Uint8Array): string {
  let bits = 0, val = 0, out = "";
  for (const x of b){ val = (val << 8) | x; bits += 8; while (bits >= 5){ out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unb32(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, ""); const out: number[] = []; let bits = 0, val = 0;
  for (const c of clean){ val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8){ out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
export async function totp(secretB32: string, t = Date.now(), step = 0): Promise<string> {
  const ctr = Math.floor(t / 30000) + step, msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(4, ctr >>> 0); new DataView(msg.buffer).setUint32(0, Math.floor(ctr / 2 ** 32));
  const k = await crypto.subtle.importKey("raw", unb32(secretB32), {name: "HMAC", hash: "SHA-1"}, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg)), o = h[19] & 15;
  const code = ((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1e6;
  return String(code).padStart(6, "0");
}
export async function totpOk(secretB32: string, code: string): Promise<number | null> {
  const c = String(code || "").replace(/\D/g, ""); if (c.length !== 6) return null;
  for (const s of [0, -1, 1]) if (await totp(secretB32, Date.now(), s) === c) return Math.floor(Date.now() / 30000) + s;
  return null;
}

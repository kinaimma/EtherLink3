/* The link to Ether Link on this PC. Ether Link writes %LOCALAPPDATA%\SCEtherLink\streamdeck.json (its port and a key
   made fresh each run) when the player turns the Stream Deck link on. The key opens only Ether Link's /api/deck/*.
   Nothing here talks to the game or to the internet. */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export interface LinkFile { port: number; key: string; off?: boolean; }
export type LinkState = "offline" | "off" | "up";

/* Ether Link and Interlink Portable each keep their own folder; the newest link file wins */
export function linkFilePaths(): string[] {
  if (process.env.SCEL_LINK_DIR) return [join(process.env.SCEL_LINK_DIR, "streamdeck.json")];
  const base = process.env.LOCALAPPDATA || join(homedir(), ".cache");
  return ["SCEtherLink", "SCEtherLink-Interlink"].map((d) => join(base, d, "streamdeck.json"));
}
const newest = (paths: string[]): string | null => {
  let best: string | null = null, at = -1;
  for (const p of paths){ try { const t = statSync(p).mtimeMs; if (t > at){ at = t; best = p; } } catch { /* not there */ } }
  return best;
};

export class EtherLink {
  file: LinkFile | null = null;
  state: LinkState = "offline";
  last: any = null;           // the last good /api/deck/state
  lastAt = 0;
  fails = 0;
  constructor(private version: string, private decks: () => number, private paths = linkFilePaths()) {}

  private readFile(): LinkFile | null {
    const path = newest(this.paths); if (!path) return null;
    try {
      const j = JSON.parse(readFileSync(path, "utf8"));
      if (j.off === true) return { port: 0, key: "", off: true };      // Ether Link is running with the link turned off
      if (typeof j.port === "number" && j.port > 0 && j.port < 65536 && typeof j.key === "string" && /^[0-9a-f]{16,64}$/.test(j.key)) return { port: j.port, key: j.key };
    } catch { /* no file: Ether Link isn't running, or the link is off */ }
    return null;
  }

  private async req(path: string, init: RequestInit = {}, ms = 1500): Promise<Response> {
    const f = this.file!;
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms);
    try {
      return await fetch(`http://127.0.0.1:${f.port}${path}`, { ...init, signal: ctl.signal, headers: { ...(init.headers || {}), "X-Deck-Key": f.key, "Content-Type": "application/json" } });
    } finally { clearTimeout(tm); }
  }

  /* one poll: the state, or why there isn't one */
  async poll(): Promise<void> {
    if (!this.file || this.fails > 2) { this.file = this.readFile(); this.fails = 0; }
    if (!this.file){ this.state = "offline"; this.last = null; return; }
    if (this.file.off){ this.state = "off"; this.last = null; this.file = null; return; }   // read the file again next time
    try {
      const r = await this.req(`/api/deck/state?v=${encodeURIComponent(this.version)}&n=${this.decks()}`);
      if (r.status === 403){
        const j: any = await r.json().catch(() => ({}));
        if (j.error === "off"){ this.state = "off"; this.last = null; return; }
        this.file = null; this.state = "offline"; this.last = null; return;   // an old key: read the file again
      }
      if (!r.ok) throw new Error(String(r.status));
      const text = await r.text();
      if (text.length > 4 << 20) throw new Error("too big");   // Ether Link's answers are tens of KB; anything this big isn't Ether Link
      this.last = JSON.parse(text); this.lastAt = Date.now(); this.state = "up"; this.fails = 0;
    } catch {
      this.fails++;
      if (this.fails > 2){ this.state = "offline"; this.last = null; }
    }
  }

  /* one approved switch; Ether Link checks it again and answers with the game's own status */
  async action(name: string, holdMs?: number): Promise<{ status?: string; message?: string; error?: string }> {
    if (!this.file || this.file.off) return { error: "connected" };
    const r = await this.req("/api/deck/action", { method: "POST", body: JSON.stringify(holdMs ? { name, holdMs } : { name }) }, 8000);
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) return { error: j.error || String(r.status) };
    return j;
  }
}

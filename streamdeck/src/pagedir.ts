/* The Stream Deck app's folder name for a profile page: the page id in base 32 (0-9, then A-W without U), 26 digits,
   then Z. Checked against folder names the app wrote (test/deck.test.ts). */
export function pageDir(id: string): string {
  const D = "0123456789ABCDEFGHIJKLMNOPQRSTVW";
  let v = BigInt("0x" + id.replace(/-/g, ""));
  const out: string[] = new Array(26);
  out[25] = D[Number(v & 7n) << 2]; v >>= 3n;
  for (let i = 24; i >= 0; i--){ out[i] = D[Number(v & 31n)]; v >>= 5n; }
  return out.join("") + "Z";
}

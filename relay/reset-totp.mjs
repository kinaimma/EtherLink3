// Locked out of the FrontierNav admin site (lost the phone with your authenticator)? Run from the relay folder:
//   node reset-totp.mjs   (or reset-totp.ps1)
// It makes a one-time lockout code HERE, stores only its SHA-256 as the TOTP_RESET Worker secret, and shows you the
// code. On the admin site (signed in through Cloudflare Access as the owner): "Lost your authenticator?", enter the
// code, then set up a new authenticator. The code works once. Press Enter here afterward and the secret is removed.
// Only the owner (OWNER_EMAIL) can use it; a group admin's authenticator is reset from the Admins panel.
import {spawnSync} from "node:child_process";
import {createHash, randomInt} from "node:crypto";
import {createInterface} from "node:readline/promises";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const win = process.platform === "win32";
const wrangler = (args, input) => spawnSync(win ? "npx.cmd" : "npx", ["wrangler", ...args], {cwd: here, input, stdio: ["pipe", "inherit", "inherit"], shell: win});

// 20 characters from an alphabet without look-alikes (no 0/O, 1/I/L), in groups of 4: about 98 bits
const AB = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const raw = Array.from({length: 20}, () => AB[randomInt(AB.length)]).join("");
const shown = raw.match(/.{4}/g).join("-");
const hash = createHash("sha256").update(raw).digest("hex");   // the server strips spaces and dashes and uppercases first

console.log("\nStoring the lockout check in Cloudflare (the code itself never leaves this PC)...");
const put = wrangler(["secret", "put", "TOTP_RESET"], hash + "\n");
if (put.status !== 0){
  console.log("\nCouldn't store it. Is this PC signed in to Cloudflare? Try: npx wrangler login");
  process.exit(1);
}
console.log(`
Your lockout code (works once):

    ${shown}

1. Open the admin site and sign in through Cloudflare Access.
2. On the authenticator page, click "Lost your authenticator?" and enter the code.
3. Scan the new QR code with your authenticator app and sign in.
`);
const rl = createInterface({input: process.stdin, output: process.stdout});
await rl.question("Press Enter when you're back in (this removes the lockout check from Cloudflare)... ");
rl.close();
const del = wrangler(["secret", "delete", "TOTP_RESET"], "y\n");
console.log(del.status === 0 ? "\nRemoved. The code can't be used again." : "\nCouldn't remove it. The code still can't be used twice; remove it later with: npx wrangler secret delete TOTP_RESET");

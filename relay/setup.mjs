// FrontierNav one-time setup, run on KinaImma's PC from the relay folder:  node setup.mjs   (or setup.ps1)
// 1. npm install, 2. Cloudflare sign-in (browser), 3. deploy the Worker, 4. make the server's secret keys HERE and
// store them as Worker secrets (never printed, never in a file), 5. write the server's PUBLIC key for the EL3 build.
// Re-running is safe: existing keys are kept unless you ask for new ones (new ones would lock out every Ether Link
// built with the old public key).
import {execSync, spawnSync} from "node:child_process";
import {generateKeyPairSync, randomBytes} from "node:crypto";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {createInterface} from "node:readline/promises";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {readPrivate, writePrivate, writeDeploy} from "./config.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pubFile = join(here, "..", "app", "frontiernav-server.txt");
const rl = createInterface({input: process.stdin, output: process.stdout});
const win = process.platform === "win32";
const step = t => console.log(`\n=== ${t}`);
const run = (cmd, opts = {}) => execSync(cmd, {cwd: here, stdio: "inherit", ...opts});
function secret(name, value){
  // the value goes to Wrangler on stdin: it is never shown or written to disk
  const r = spawnSync(win ? "npx.cmd" : "npx", ["wrangler", "secret", "put", name], {cwd: here, input: value + "\n", stdio: ["pipe", "inherit", "inherit"], shell: win});
  if (r.status !== 0) throw new Error(`couldn't store ${name}`);
}

step("1/5 Installing Wrangler (Cloudflare's tool) in this folder");
run("npm install");

step("2/5 Signing in to Cloudflare (a browser window opens; approve it)");
try { run("npx wrangler whoami", {stdio: "ignore"}); console.log("Already signed in."); } catch { run("npx wrangler login"); }

// the domain and Access ids stay on this PC (private.toml, not in git): asked for once
let priv = readPrivate() || {};
if (!priv.domain || !priv.access_team || !priv.access_aud){
  step("Your FrontierNav settings (kept on this PC only, in private.toml)");
  priv.domain ||= (await rl.question("The Worker's domain (e.g. frontiernav.example.com): ")).trim();
  priv.access_team ||= (await rl.question("Your Cloudflare Access team domain (e.g. yourteam.cloudflareaccess.com): ")).trim();
  priv.access_aud ||= (await rl.question("The Access application's Audience (AUD) tag for /admin: ")).trim();
  writePrivate(priv);
}
writeDeploy();
step(`3/5 Deploying the FrontierNav Worker to ${priv.domain}`);
run("npx wrangler deploy --config wrangler.deploy.toml");

const havePub = existsSync(pubFile) && readFileSync(pubFile, "utf8").trim().length > 0;
let makeKeys = !havePub;
if (havePub){
  const a = (await rl.question("The server keys are already set. Make NEW ones? Every Ether Link would need a rebuild. (y/N) ")).trim().toLowerCase();
  makeKeys = a === "y" || a === "yes";
}
if (makeKeys){
  step("4/5 Making the server's secret keys and storing them in Cloudflare");
  const email = (await rl.question("Your email for the admin site (the one you sign in to Cloudflare Access with): ")).trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error("that doesn't look like an email address");
  const {privateKey, publicKey} = generateKeyPairSync("ed25519");
  secret("SERVER_SIGN_KEY", privateKey.export({format: "der", type: "pkcs8"}).toString("base64"));
  secret("VAULT_KEY", randomBytes(32).toString("base64"));
  secret("OWNER_EMAIL", email);
  step("5/5 Writing the server's public key for the Ether Link build");
  writeFileSync(pubFile, publicKey.export({format: "der", type: "spki"}).subarray(-32).toString("base64") + "\n");
  console.log(`Wrote ${pubFile}`);
} else console.log("\nKept the existing keys.");

rl.close();
console.log(`
Done.
- Open https://${priv.domain}/admin , sign in through Cloudflare Access, and scan the authenticator QR code.
- Rebuild Ether Link (build-3) so it carries the server's public key.
- Make your user key on the admin site and enter it in Interlink › FrontierNav.`);

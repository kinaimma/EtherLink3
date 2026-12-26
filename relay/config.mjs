// FrontierNav's private settings (12-25): the domain and the Cloudflare Access ids live in private.toml on KinaImma's
// PC, not in git, so the public repo doesn't show where the server is. This writes wrangler.deploy.toml (also not in
// git): wrangler.toml plus the domain's route and the Access ids, which deploy.ps1 and setup.mjs deploy with.
//   node config.mjs            check private.toml and write wrangler.deploy.toml
// private.toml looks like:
//   domain = "frontiernav.example.com"          # the Worker's custom domain (Ether Link's build reads it too)
//   access_team = "yourteam.cloudflareaccess.com"
//   access_aud = "…"                            # the Access application's Audience (AUD) tag
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const privateFile = join(here, "private.toml"), deployFile = join(here, "wrangler.deploy.toml");

export function readPrivate(){
  if (!existsSync(privateFile)) return null;
  const out = {};
  for (const line of readFileSync(privateFile, "utf8").split(/\r?\n/)){
    const m = line.match(/^\s*([a-z_]+)\s*=\s*"([^"]*)"/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

export function writePrivate(p){
  writeFileSync(privateFile, `# FrontierNav's private settings: not in git (see config.mjs)
domain = "${p.domain}"
access_team = "${p.access_team}"
access_aud = "${p.access_aud}"
`);
}

export function writeDeploy(){
  const p = readPrivate();
  const missing = ["domain", "access_team", "access_aud"].filter(k => !p?.[k]);
  if (missing.length) throw new Error(`private.toml is missing ${missing.join(", ")} (run setup.ps1, or see config.mjs)`);
  let t = readFileSync(join(here, "wrangler.toml"), "utf8");
  // the route goes with the top-level keys (before the first [table]); the Access ids at the top of [vars]
  const firstTable = t.search(/^\[/m);
  t = t.slice(0, firstTable) + `routes = [{ pattern = "${p.domain}", custom_domain = true }]\n\n` + t.slice(firstTable);
  if (!/^\[vars\]\s*$/m.test(t)) throw new Error("wrangler.toml has no [vars] section");
  t = t.replace(/^\[vars\]\s*$/m, `[vars]\nACCESS_TEAM = "${p.access_team}"\nACCESS_AUD = "${p.access_aud}"`);
  writeFileSync(deployFile, "# written by config.mjs from wrangler.toml + private.toml: not in git, don't edit\n" + t);
  return p;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]){
  try { const p = writeDeploy(); console.log(`wrangler.deploy.toml written for ${p.domain}`); }
  catch(e){ console.error(e.message); process.exit(1); }
}

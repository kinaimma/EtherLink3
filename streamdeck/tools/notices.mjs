// THIRD-PARTY.txt in the plugin: the licences of what bin/plugin.js and the plugin folder carry
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = join(root, "xyz.kinaimma.etherlink.sdPlugin");
const pkgs = ["@elgato/streamdeck", "@elgato/utils", "@elgato/schemas", "@streamdeck/core", "ws", "zod", "@resvg/resvg-wasm"];
let out = "Ether Link for Stream Deck carries these parts by others, under their own licences.\n\n";
for (const p of pkgs){
  const dir = join(root, "node_modules", p), j = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const lic = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license"].map((f) => join(dir, f)).find(existsSync);
  out += `== ${p} ${j.version} (${j.license})${j.repository ? " — " + (j.repository.url || j.repository) : ""}\n`;
  if (p === "@resvg/resvg-wasm") out += "Mozilla Public License 2.0, unchanged. Source: https://github.com/yisibl/resvg-js (the resvg renderer: https://github.com/linebender/resvg). Licence text: https://mozilla.org/MPL/2.0/\n\n";
  else out += (lic ? readFileSync(lic, "utf8").trim() : "(licence: " + j.license + ")") + "\n\n";
}
out += "== sdpi-components 4.0.1 (MIT) — https://github.com/GeekyEggo/sdpi-components, with Lit (BSD-3-Clause, https://lit.dev)\n\n";
out += "== Barlow Semi Condensed (SIL Open Font License 1.1) — https://github.com/jpt/barlow; licence in fonts/OFL.txt\n";
writeFileSync(join(plugin, "THIRD-PARTY.txt"), out);

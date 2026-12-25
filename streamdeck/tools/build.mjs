// Builds the plugin: the generated files (tools/gen.ts), the plugin code (src → bin/plugin.js, one file) and resvg's
// WebAssembly. Then `npm run pack` makes the .streamDeckPlugin that Ether Link offers to install.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const plugin = join(root, "xyz.kinaimma.etherlink.sdPlugin");
// the plugin folders the build writes into are not kept in git (.gitignore): make them on a fresh copy (12-25)
for (const d of ["bin", "imgs", "profiles", "layouts", "logs"]) mkdirSync(join(plugin, d), { recursive: true });
copyFileSync(join(root, "node_modules/@resvg/resvg-wasm/index_bg.wasm"), join(plugin, "bin", "resvg.wasm"));

const common = { bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning",
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } };
await build({ ...common, entryPoints: [join(root, "tools/gen.ts")], outfile: join(root, "build-tools/gen.mjs") });
execFileSync(process.execPath, [join(root, "build-tools/gen.mjs"), root], { stdio: "inherit", env: { ...process.env, SCEL_PLUGIN_ROOT: plugin } });
await build({ ...common, entryPoints: [join(root, "src/plugin.ts")], outfile: join(plugin, "bin", "plugin.js"), minify: false, sourcemap: false });
// the faces for Ether Link's own Stream Deck page (src/faces.ts → app/web/js/sd-faces.js)
await build({ bundle: true, platform: "browser", format: "iife", globalName: "SDFaces", target: "es2022", logLevel: "warning",
  entryPoints: [join(root, "src/faces.ts")], outfile: join(root, "..", "app", "web", "js", "sd-faces.js"), minify: true, legalComments: "none",
  banner: { js: "/* Stream Deck faces for the Stream Deck page: built from streamdeck/src/faces.ts by tools/build.mjs. Don't edit. */" } });
rmSync(join(root, "build-tools"), { recursive: true, force: true });
execFileSync(process.execPath, [join(root, "tools/notices.mjs")], { stdio: "inherit" });
console.log("built", join(plugin, "bin", "plugin.js"));

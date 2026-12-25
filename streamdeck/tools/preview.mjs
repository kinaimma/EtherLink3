// node tools/preview.mjs <out dir> [device] [moments…]: pictures of the whole deck from the demo (tools/preview.ts)
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await build({ bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning", entryPoints: [join(root, "tools/preview.ts")], outfile: join(root, "build-tools/preview.mjs"),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
execFileSync(process.execPath, [join(root, "build-tools/preview.mjs"), ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, SCEL_PLUGIN_ROOT: join(root, "xyz.kinaimma.etherlink.sdPlugin") } });

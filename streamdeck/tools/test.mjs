// npm test: builds test/*.test.ts with esbuild and runs them with Node's own test runner
import { build } from "esbuild";
import { readdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "build-test");
rmSync(out, { recursive: true, force: true });
const tests = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.ts"));
await build({ bundle: true, platform: "node", format: "esm", target: "node22", logLevel: "warning", entryPoints: tests.map((f) => join(root, "test", f)), outdir: out,
  external: ["@elgato/streamdeck"], banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
try { execFileSync(process.execPath, ["--test", ...tests.map((f) => join(out, f.replace(/\.ts$/, ".js")))], { stdio: "inherit" }); }
finally { rmSync(out, { recursive: true, force: true }); }

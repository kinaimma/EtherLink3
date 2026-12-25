// npm run pack: the .streamDeckPlugin file, written to EtherLink3/dist beside the exe (Ether Link's Stream Deck app offers
// to install it from there). Uses Elgato's own CLI, which checks the plugin first.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2] || join(root, "..", "dist");
mkdirSync(out, { recursive: true });
const cli = join(root, "node_modules", "@elgato", "cli", "bin", "streamdeck.mjs");
execFileSync(process.execPath, [cli, "pack", join(root, "xyz.kinaimma.etherlink.sdPlugin"), "--output", out, "--force", "--no-update-check", "--no-file-list"], { stdio: "inherit" });

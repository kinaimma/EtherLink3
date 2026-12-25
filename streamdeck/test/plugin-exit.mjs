// The plugin must not outlive the Stream Deck app: when the app's socket closes, the plugin process ends.
// node test/plugin-exit.mjs → prints whether it's still running 6 s after the socket closed.
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wss = new WebSocketServer({ port: 0 }), port = wss.address().port;
let sock; wss.on("connection", (ws) => { sock = ws; ws.on("message", () => {}); });
const info = { application: { language: "en", platform: "windows", platformVersion: "10", version: "7.1.0" }, plugin: { uuid: "xyz.kinaimma.etherlink", version: "0.1.0.0" }, devicePixelRatio: 2, colors: {}, devices: [] };
const p = spawn(process.execPath, [join(root, "xyz.kinaimma.etherlink.sdPlugin/bin/plugin.js"), "-port", String(port), "-pluginUUID", "xyz.kinaimma.etherlink", "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)], { stdio: "ignore" });
let exited = null; p.on("exit", (c) => { exited = c; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(3000);
const how = process.argv[2] || "close";
if (how === "kill") wss.close(); else sock?.close();
for (const c of wss.clients) c.terminate();
await wait(6000);
console.log(JSON.stringify({ how, exited, stillRunning: exited === null }));
if (exited === null) p.kill();
process.exit(0);

// A stand-in for the Stream Deck app, to run the real plugin (bin/plugin.js) end to end without hardware:
// node test/fake-streamdeck.mjs <out dir> [seconds] [device: plus|mk2|neo]
// It registers the plugin, shows it a deck of Auto keys and dials, presses a few, and saves what the plugin draws.
import { WebSocketServer } from "ws";
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [out = "/tmp/fakesd", secs = "6", dev = "plus"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const UUID = "xyz.kinaimma.etherlink";
const D = dev === "mk2" ? { columns: 5, rows: 3, type: 0, dials: 0 } : dev === "neo" ? { columns: 4, rows: 2, type: 9, dials: 0, neo: true } : { columns: 4, rows: 2, type: 7, dials: 4 };
const wss = new WebSocketServer({ port: 0 });
const port = wss.address().port;
const images = {}, log = [];
let sock;
const send = (o) => sock.send(JSON.stringify(o));
wss.on("connection", (ws) => {
  sock = ws;
  ws.on("message", (b) => {
    const m = JSON.parse(String(b));
    log.push(m.event);
    if (m.event === "registerPlugin"){
      for (let r = 0; r < D.rows; r++) for (let c = 0; c < D.columns; c++)
        send({ event: "willAppear", action: `${UUID}.key.auto`, context: `k${r}${c}`, device: "DEV1", payload: { controller: "Keypad", coordinates: { column: c, row: r }, isInMultiAction: false, settings: {}, state: 0 } });
      for (let c = 0; c < D.dials; c++)
        send({ event: "willAppear", action: `${UUID}.dial.auto`, context: `d${c}`, device: "DEV1", payload: { controller: "Encoder", coordinates: { column: c, row: 0 }, isInMultiAction: false, settings: {}, state: 0 } });
      if (D.neo) send({ event: "willAppear", action: `${UUID}.neo.auto`, context: "neo", device: "DEV1", payload: { controller: "Neo", isInMultiAction: false, settings: {} } });
    }
    if (m.event === "getGlobalSettings") send({ event: "didReceiveGlobalSettings", payload: { settings: {} } });
    if (m.event === "setImage") images[m.context] = m.payload.image;
    if (m.event === "setFeedback" && m.payload.canvas) images[m.context] = m.payload.canvas;
  });
});
const info = { application: { font: "", language: "en", platform: "windows", platformVersion: "10", version: "7.6.0" }, plugin: { uuid: UUID, version: "0.1.0.0" },
  devicePixelRatio: 2, colors: {}, devices: [{ id: "DEV1", name: "Test deck", size: { columns: D.columns, rows: D.rows }, type: D.type }] };
const p = spawn(process.execPath, [...(process.env.PROF ? ["--prof", "--logfile=" + process.env.PROF + "/v8.log", "--no-logfile-per-isolate"] : []), join(root, "xyz.kinaimma.etherlink.sdPlugin", "bin", "plugin.js"), "-port", String(port), "-pluginUUID", UUID, "-registerEvent", "registerPlugin", "-info", JSON.stringify(info)],
  { cwd: join(root, "xyz.kinaimma.etherlink.sdPlugin"), stdio: ["ignore", "pipe", "pipe"] });
let errs = ""; p.stderr.on("data", (d) => { errs += d; }); p.stdout.on("data", () => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await wait(Number(secs) * 1000);
// press the gear key (a switch) and turn the first dial
if (sock){
  send({ event: "keyDown", action: `${UUID}.key.auto`, context: "k02", device: "DEV1", payload: { controller: "Keypad", coordinates: { column: 2, row: 0 }, settings: {}, state: 0, isInMultiAction: false } });
  send({ event: "keyUp", action: `${UUID}.key.auto`, context: "k02", device: "DEV1", payload: { controller: "Keypad", coordinates: { column: 2, row: 0 }, settings: {}, state: 0, isInMultiAction: false } });
  if (D.dials) send({ event: "dialRotate", action: `${UUID}.dial.auto`, context: "d0", device: "DEV1", payload: { controller: "Encoder", coordinates: { column: 0, row: 0 }, settings: {}, ticks: 1, pressed: false } });
  await wait(700);
}
let cpu = null; try { const f = (await import("node:fs")).readFileSync(`/proc/${p.pid}/stat`, "utf8").split(") ")[1].split(" "); cpu = ((+f[11] + +f[12]) / 100).toFixed(2) + " s"; } catch {}
const count = {}; for (const e of log) count[e] = (count[e] || 0) + 1;
for (const [ctx, img] of Object.entries(images)){
  const m = /^data:image\/png;base64,(.*)$/.exec(img);
  if (m) writeFileSync(join(out, ctx + ".png"), Buffer.from(m[1], "base64"));
  else writeFileSync(join(out, ctx + ".txt"), img.slice(0, 200));
}
console.log(JSON.stringify({ cpu, events: count, contexts: Object.keys(images).length, stderr: errs.slice(0, 800) }));
p.kill(); wss.close(); process.exit(0);

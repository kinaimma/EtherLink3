"use strict";
/* Systems → Keybindings and Game settings: edit the game's own settings files
   (attributes.xml, actionmaps.xml, USER.cfg in the game's channel folder).
   Nothing is written until Save. The backend refuses while the game runs, checks the
   file hasn't changed since it was read, keeps a backup of the old file in the app's
   cache folder, and writes atomically. Default actions and their labels come from the
   game's defaultProfile.xml (built into the app, see keybinds_build.py). */
window.GameCfg = (() => {
const S = {cfg: null, loading: false, err: "", defs: null, defErr: "",
  dom: null, dirty: new Map(),                    // keybinds: "map/action/dev" -> input ("" = cleared, null = back to default)
  attrs: null, attrEdit: {}, userEdit: null,      // settings
  q: "", dev: "kb", cat: "", onlyMine: false, gq: "", grp: ""};
const rr = () => { if (App.cur?.id === "systems") App.render(); };

/* views call this on every render; after a failure it waits for ⟳ Reload instead of asking again each time */
async function load(force){
  if (((S.cfg || S.failed) && !force) || S.loading || !App.desktop) return;
  S.loading = true; S.err = "";
  try {
    S.cfg = await App.api("/api/gamecfg"); S.failed = false;
    parseKeys(); parseAttrs();
  } catch(e){ S.err = e.message; S.failed = true; }
  if (!S.defs) try { S.defs = await App.api("/api/gamedata?name=keybinds"); if (!S.defs?.maps) S.defErr = "The keybinding list didn't load."; } catch(e){ S.defErr = e.message; }
  S.loading = false; rr();
}
const file = k => S.cfg?.files?.[k] || {};

/* ---------------- keybindings ---------------- */
const DEV = {kb: {pre: ["kb1_", "mo1_"], label: "Keyboard & mouse", def: "kb"}, gp: {pre: ["gp1_"], label: "Gamepad", def: "gp"}, js: {pre: ["js1_", "js2_"], label: "Joystick", def: "js"}};
const devOf = input => { const p = String(input || "").slice(0, 4); return p === "gp1_" ? "gp" : p.startsWith("js") ? "js" : "kb"; };
const SKELETON = `<ActionMaps>\n <ActionProfiles version="1" optionsVersion="2" rebindVersion="2" profileName="default">\n  <modifiers />\n </ActionProfiles>\n</ActionMaps>\n`;
function parseKeys(){
  const t = file("actionmaps").text || SKELETON;
  S.dom = new DOMParser().parseFromString(t, "application/xml");
  if (S.dom.querySelector("parsererror")){ S.err = "Your actionmaps.xml couldn't be read, so keybindings are read-only."; S.dom = null; }
  S.dirty.clear();
}
/* custom binds from the file: "map/action" -> {kb, gp, js} (input without the device prefix) */
function mine(){
  const out = {};
  if (!S.dom) return out;
  for (const am of S.dom.querySelectorAll("ActionProfiles > actionmap")) for (const a of am.querySelectorAll(":scope > action")) for (const rb of a.querySelectorAll(":scope > rebind")){
    const inp = rb.getAttribute("input") || "", k = am.getAttribute("name") + "/" + a.getAttribute("name");
    (out[k] = out[k] || {})[devOf(inp)] = inp.replace(/^(kb|mo|gp|js)\d_/, "");
  }
  return out;
}
function current(map, act, dev){
  const k = `${map}/${act.n}/${dev}`;
  if (S.dirty.has(k)) return {v: S.dirty.get(k) ?? act[DEV[dev].def] ?? "", changed: true, custom: S.dirty.get(k) !== null};
  const m = MINE[map + "/" + act.n]?.[dev];
  return m != null ? {v: m.trim(), custom: true} : {v: act[DEV[dev].def] || "", custom: false};
}
let MINE = {};
const pretty = v => !v || !v.trim() ? `<span class="muted">unbound</span>` : esc(v.trim().split("+").map(p => KEYNAME[p] || p.replace(/_/g, " ")).join(" + "));
const KEYNAME = {lalt: "L-Alt", ralt: "R-Alt", lctrl: "L-Ctrl", rctrl: "R-Ctrl", lshift: "L-Shift", rshift: "R-Shift", mouse1: "Mouse 1", mouse2: "Mouse 2", mouse3: "Mouse 3", mouse4: "Mouse 4", mouse5: "Mouse 5", mwheel_up: "Wheel up", mwheel_down: "Wheel down", space: "Space", enter: "Enter", escape: "Esc", backspace: "Backspace", tab: "Tab"};

function viewKeys(){
  load();
  let h = UIx.head("Systems", "Keybindings", dirtyBar("keys"));
  if (!App.desktop) return h + `<div class="note-box">Open this through SCEtherLink.exe to edit the game's keybindings.</div>`;
  if (S.loading && !S.cfg) return h + UIx.loading("Reading your keybindings…");
  h += banner();
  if (S.err && !S.dom) return h + `<div class="note-box bad">${esc(S.err)}</div>`;
  if (!S.defs?.maps) return h + (S.defErr ? `<div class="note-box bad">${esc(S.defErr)}</div>` : UIx.loading("Reading the game's actions…"));
  if (!/\s/.test(String(S.defs.build || ""))) h += `<div class="note-box warn">Showing the built-in ${esc((String(S.defs.build || "").match(/^(\d+\.\d+)\./) || [])[1] || "")} default bindings because your game files couldn't be read. Check the <a href="#" data-feature-go="systems" data-view="folder">game folder</a> in Systems.</div>`;
  MINE = mine();
  const cats = [...new Set(S.defs.maps.map(m => m.c || "Other"))].sort();
  h += `<div class="toolbar"><input class="inp grow" id="searchBox" placeholder="Search actions, e.g. quantum, landing gear, mobiGlas…" value="${esc(S.q)}" data-gcq data-fkey="gcq">
    <div class="chips">${Object.entries(DEV).map(([k, d]) => `<button class="chip ${S.dev === k ? "on" : ""}" data-gcdev="${k}">${d.label}</button>`).join("")}</div>
    <select class="inp" data-gccat><option value="">All categories</option>${cats.map(c => `<option ${S.cat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
    <label class="opt-chk"><input type="checkbox" class="chk" data-gcmine ${S.onlyMine ? "checked" : ""}> Only my changes</label></div>`;
  const q = S.q.trim().toLowerCase();
  let shown = 0;
  for (const m of S.defs.maps){
    if (S.cat && (m.c || "Other") !== S.cat) continue;
    const rows = m.a.filter(a => {
      const c = current(m.n, a, S.dev);
      if (S.onlyMine && !c.custom && !c.changed) return false;
      if (!a.l && !c.custom) return false;                       // unlabelled internal actions, unless you bound them
      return !q || [a.l, a.n, a.d, m.l, c.v].join(" ").toLowerCase().includes(q);
    });
    if (!rows.length) continue;
    const used = {}; for (const a of m.a){ const v = current(m.n, a, S.dev).v.trim(); if (v) (used[v] = used[v] || []).push(a.l || a.n); }
    shown += rows.length;
    h += `<div class="panel mt gc-map"><div class="panel-title">${esc(m.l)} <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· ${esc(m.c || "")}</span></div>
      <div class="tbl-wrap"><table class="tbl gc-tbl"><thead><tr><th>Action</th><th>Default</th><th>Yours</th><th></th></tr></thead><tbody>
      ${rows.slice(0, 400).map(a => { const c = current(m.n, a, S.dev), v = c.v.trim(), clash = v && used[v]?.length > 1 ? used[v].filter(x => x !== (a.l || a.n)) : null, key = `${m.n}/${a.n}`;
        return `<tr class="${c.changed ? "gc-chg" : ""}"><td><b>${esc(a.l || a.n)}</b>${a.d ? `<small class="muted gc-d">${esc(a.d)}</small>` : ""}${a.m && /hold|delayed|double/.test(a.m) ? ` <span class="tag" title="Activation mode">${esc(a.m.replace(/_/g, " "))}</span>` : ""}</td>
          <td class="mono gc-in">${pretty(a[DEV[S.dev].def])}</td>
          <td class="mono gc-in ${c.custom ? "gc-mine" : ""}">${c.custom || c.changed ? pretty(v) : `<span class="muted">default</span>`}${clash ? `<div class="gc-clash" title="Also bound in this group">⚠ also ${esc(clash.slice(0, 2).join(", "))}</div>` : ""}</td>
          <td class="gc-acts"><button class="btn sm" data-gcbind="${esc(key)}">Bind…</button>${c.custom || c.changed ? `<button class="btn sm ghost" data-gcreset="${esc(key)}" title="Back to the game's default">Default</button>` : ""}<button class="btn sm ghost" data-gcclear="${esc(key)}" title="Leave it unbound">Clear</button></td></tr>`; }).join("")}
      </tbody></table></div></div>`;
  }
  if (!shown) h += UIx.empty("⌨", "No actions match", S.onlyMine ? "You haven't changed any bindings for this device yet." : "Try another search or category.");
  const builtIn = !/\s/.test(String(S.defs.build || ""));   // game-built lists carry "<channel> <version>"
  h += `<p class="hint mt">The game's defaults and labels come from its own <code>defaultProfile.xml</code>${S.defs.build ? ` (${builtIn ? "built-in copy, " + esc((String(S.defs.build).match(/^(\d+\.\d+)\./) || [])[1] || S.defs.build) : "build " + esc(S.defs.build)})` : ""}. Your changes go into <code>actionmaps.xml</code>, like the game's Keybindings menu. Close the game before saving: it rewrites that file when it quits.</p>`;
  return h;
}

/* SC input names from a browser key event */
function keyName(e){
  const c = e.code, map = {Space: "space", Enter: "enter", Escape: "escape", Backspace: "backspace", Tab: "tab", CapsLock: "capslock",
    ShiftLeft: "lshift", ShiftRight: "rshift", ControlLeft: "lctrl", ControlRight: "rctrl", AltLeft: "lalt", AltRight: "ralt",
    Minus: "minus", Equal: "equals", BracketLeft: "lbracket", BracketRight: "rbracket", Semicolon: "semicolon", Quote: "apostrophe",
    Comma: "comma", Period: "period", Slash: "slash", Backslash: "backslash", Backquote: "grave", Insert: "insert", Delete: "delete",
    Home: "home", End: "end", PageUp: "pgup", PageDown: "pgdn", ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    NumpadAdd: "np_add", NumpadSubtract: "np_subtract", NumpadMultiply: "np_multiply", NumpadDivide: "np_divide", NumpadDecimal: "np_period", NumpadEnter: "np_enter",
    PrintScreen: "print", ScrollLock: "scrolllock", Pause: "pause"};
  if (map[c]) return map[c];
  let m;
  if ((m = c.match(/^Key([A-Z])$/))) return m[1].toLowerCase();
  if ((m = c.match(/^Digit(\d)$/))) return m[1];
  if ((m = c.match(/^Numpad(\d)$/))) return "np_" + m[1];
  if ((m = c.match(/^F(\d+)$/))) return "f" + m[1];
  return "";
}
const MODS = ["lalt", "ralt", "lctrl", "rctrl", "lshift", "rshift"];
function bindDialog(key){
  const [map, act] = key.split("/"), def = S.defs.maps.find(m => m.n === map)?.a.find(a => a.n === act);
  const kb = S.dev === "kb";
  App.modal("Bind: " + (def?.l || act), `<p class="hint" style="margin-top:0">${kb ? "Press the key or mouse button, with modifiers (Alt, Ctrl, Shift) if you want a combination. Or type the input the way the game writes it." : "Type the input the way the game writes it, e.g. <code>button3</code>, <code>hat1_up</code>, <code>x</code> (gamepad: <code>shoulderl</code>, <code>a</code>)."}</p>
    ${kb ? `<div class="gc-cap" id="gcCap" tabindex="0">Click here, then press a key or mouse button</div>` : ""}
    <input class="inp" id="gcInp" style="width:100%;margin-top:10px" placeholder="${kb ? "e.g. lalt+minus, mouse4, np_multiply" : "e.g. button5"}" value="${esc(current(map, def || {n: act}, S.dev).v.trim())}">`, [
    {label: "Cancel", cls: "ghost"},
    {label: "Set", onClick: () => { const v = ($("#gcInp")?.value || "").trim().toLowerCase().replace(/\s+/g, ""); if (!/^[a-z0-9_+]*$/.test(v)) return App.toast("Use the game's input names: letters, digits, _ and +", true); S.dirty.set(`${key}/${S.dev}`, v); rr(); }}]);
  setTimeout(() => {
    const cap = $("#gcCap"), inp = $("#gcInp"); if (!cap) return inp?.focus();
    cap.focus();
    const held = new Set();
    const put = main => { const mods = MODS.filter(m => held.has(m) && m !== main); inp.value = [...mods, main].join("+"); cap.textContent = "Got: " + inp.value; };
    cap.addEventListener("keydown", e => { e.preventDefault(); e.stopPropagation(); const k = keyName(e); if (!k) return; held.add(k); if (!MODS.includes(k)) put(k); else cap.textContent = "Holding " + [...held].join(" + ") + "…"; });
    cap.addEventListener("keyup", e => { const k = keyName(e); if (MODS.includes(k) && held.size === 1 && !inp.value.includes("+")) put(k); held.delete(k); });
    cap.addEventListener("mousedown", e => { if (e.button === 0 && !held.size && document.activeElement !== cap) return; e.preventDefault(); put("mouse" + (e.button + 1)); });
    cap.addEventListener("wheel", e => { e.preventDefault(); put(e.deltaY < 0 ? "mwheel_up" : "mwheel_down"); }, {passive: false});
    cap.addEventListener("contextmenu", e => e.preventDefault());
  }, 30);
}
/* write S.dirty into the DOM and serialise */
function keysText(){
  const doc = S.dom, prof = doc.querySelector("ActionProfiles");
  for (const [k, v] of S.dirty){
    const [map, act, dev] = k.split("/");
    let am = [...prof.querySelectorAll(":scope > actionmap")].find(x => x.getAttribute("name") === map);
    if (!am){ am = doc.createElement("actionmap"); am.setAttribute("name", map); prof.appendChild(am); }
    let a = [...am.querySelectorAll(":scope > action")].find(x => x.getAttribute("name") === act);
    if (!a){ a = doc.createElement("action"); a.setAttribute("name", act); am.appendChild(a); }
    for (const rb of [...a.querySelectorAll(":scope > rebind")]) if (devOf(rb.getAttribute("input")) === dev) rb.remove();
    if (v !== null){
      const rb = doc.createElement("rebind");
      const pre = dev === "kb" ? "kb1_" : dev === "gp" ? "gp1_" : "js1_";
      rb.setAttribute("input", pre + (v || " "));                  // "kb1_ " is how the game writes an unbound action
      a.appendChild(rb);
    }
    if (!a.querySelector("rebind")) a.remove();
    if (!am.querySelector("action")) am.remove();
  }
  let s = new XMLSerializer().serializeToString(doc);
  s = s.replace(/<(\w+)([^>]*)\/>/g, "<$1$2 />").replace(/ xmlns="[^"]*"/g, "");
  return pp(s);
}
/* light pretty-printer so the file stays readable in a text editor */
function pp(xml){
  const parts = xml.replace(/>\s*</g, "><").split(/(?=<)|(?<=>)/).filter(x => x.trim());
  let depth = 0, out = [];
  for (const p of parts){
    if (/^<\//.test(p)) depth--;
    out.push(" ".repeat(Math.max(0, depth)) + p);
    if (/^<[^/?!][^>]*[^/]>$/.test(p) && !/^<[^>]+\/>$/.test(p)) depth++;
  }
  return out.join("\n").replace(/(<(\w+)[^>]*>)\n\s*(<\/\2>)/g, "$1$3") + "\n";
}

/* ---------------- game settings (attributes.xml, USER.cfg) ---------------- */
function parseAttrs(){
  S.attrEdit = {}; S.userEdit = null; S.attrs = null;
  const t = file("attributes").text; if (!t) return;
  const d = new DOMParser().parseFromString(t, "application/xml");
  if (d.querySelector("parsererror")) return;
  S.attrDoc = d;
  S.attrs = [...d.querySelectorAll("Attributes > Attr")].map(a => [a.getAttribute("name"), a.getAttribute("value")]);
}
const GROUPS = [["Audio", /^Audio/], ["Head tracking & FOIP", /^(HeadTracking|Headtracking|FoIP|Faceware|EnableFaceware)/i], ["Flight & controls", /(Flight|Sensitivity|Mouse|Invert|Deadzone|Joystick|Gamepad|Throttle|ADS|GForce|AutoZoom)/i],
  ["Display & graphics", /(FOV|Gamma|Brightness|Contrast|Resolution|Window|VSync|Sys|Quality|Shader|Texture|Upscal|DLSS|FSR|Scale|Chromatic|FilmGrain|MotionBlur|Sharpen|Aspect|Monitor|Fullscreen|Refresh|Vulkan|Renderer|AutoDetect)/i],
  ["HUD & interface", /(HUD|Crosshair|Hint|UI|Chat|Subtitle|Language|Comms|Notification)/i]];
const groupOf = n => (GROUPS.find(([, re]) => re.test(n)) || ["Other"])[0];
const LABELS = {FOV: "Field of view (°)", AudioMasterVolume: "Master volume", AudioMusicVolume: "Music volume", AudioSfxVolume: "Effects volume", AudioSpeechVolume: "Speech volume", AudioVOIPVolume: "Voice chat volume",
  ChromaticAberration: "Chromatic aberration", FilmGrain: "Film grain", MotionBlur: "Motion blur", Gamma: "Gamma", Brightness: "Brightness", Contrast: "Contrast", Sharpening: "Sharpening",
  CrosshairOpacity: "Crosshair opacity", ADSMouseSensitivity: "Aim-down-sights mouse sensitivity", AutoDetect: "Auto-detect graphics", WindowMode: "Window mode", VSync: "V-Sync", SysSpec: "Graphics quality preset"};
const label = n => LABELS[n] || n.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
function viewGame(){
  load();
  let h = UIx.head("Systems", "Game settings", dirtyBar("game"));
  if (!App.desktop) return h + `<div class="note-box">Open this through SCEtherLink.exe to edit the game's settings.</div>`;
  if (S.loading && !S.cfg) return h + UIx.loading("Reading your game settings…");
  h += banner();
  if (S.cfg?.error) return h + `<div class="note-box bad">${esc(S.cfg.error)}</div>`;
  if (S.err && !S.cfg) return h + `<div class="note-box bad">${esc(S.err)}</div>`;
  const q = S.gq.trim().toLowerCase();
  if (S.attrs){
    const by = {};
    for (const [n, v] of S.attrs){ if (q && !(n + " " + label(n)).toLowerCase().includes(q)) continue; const g = groupOf(n); if (S.grp && g !== S.grp) continue; (by[g] = by[g] || []).push([n, v]); }
    h += `<div class="toolbar"><input class="inp grow" id="searchBox" placeholder="Search settings, e.g. FOV, volume, gamma…" value="${esc(S.gq)}" data-gcgq data-fkey="gcgq">
      <div class="chips"><button class="chip ${!S.grp ? "on" : ""}" data-gcgrp="">All</button>${[...GROUPS.map(g => g[0]), "Other"].map(g => `<button class="chip ${S.grp === g ? "on" : ""}" data-gcgrp="${esc(g)}">${esc(g)}</button>`).join("")}</div></div>`;
    for (const g of [...GROUPS.map(x => x[0]), "Other"]) if (by[g]) h += `<div class="panel mt"><div class="panel-title">${esc(g)}</div><div class="gc-attrs">
      ${by[g].map(([n, v]) => { const e = S.attrEdit[n], val = e ?? v; return `<label class="gc-attr ${e != null && e !== v ? "gc-chg" : ""}"><span>${esc(label(n))}<small class="muted mono">${esc(n)}</small></span><input class="inp mono" data-gcattr="${esc(n)}" data-fkey="gca-${esc(n)}" value="${esc(val)}"></label>`; }).join("")}</div></div>`;
    h += `<p class="hint">These are the values the game saves from its Options menu (<code>attributes.xml</code>). Settings the game doesn't list here keep their defaults; change those in game once and they'll appear.</p>`;
  } else h += `<div class="note-box">${file("attributes").missing ? "No attributes.xml yet. Start the game once and change any option, and it will appear here." : "attributes.xml couldn't be read."}</div>`;
  const u = file("usercfg");
  h += `<div class="panel mt"><div class="panel-title">USER.cfg <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· console variables the game reads at start-up${u.missing ? " · not created yet" : ""}</span></div>
    <textarea class="inp mono gc-user" data-gcuser data-fkey="gcuser" rows="8" spellcheck="false" placeholder="e.g. r_DisplayInfo = 2">${esc(S.userEdit ?? u.text ?? "")}</textarea>
    <div class="toolbar" style="margin:8px 0 0"><span class="hint" style="margin:0">One <code>name = value</code> per line. Some variables are locked by the game and ignored.</span><div class="sp"></div><button class="btn sm" data-gcsave="game">Save to game</button></div></div>`;
  h += backups();
  return h;
}

/* ---------------- shared bits ---------------- */
function banner(){
  const c = S.cfg || {};
  return `<div class="note-box ${c.running ? "warn" : "info"}" style="margin:0 0 12px">${c.running ? "<b>Star Citizen is running.</b> Close it before saving: the game writes these files when it exits and would undo the change. You can still look around." : "Nothing is changed until you press <b>Save to game</b>. The old file is backed up first."}
    ${c.channel ? `<span class="muted"> · ${esc(c.channel)}</span>` : ""} <button class="btn sm ghost" data-gcreload>⟳ Reload</button></div>`;
}
function dirtyBar(which){
  const n = which === "keys" ? S.dirty.size : Object.keys(S.attrEdit).filter(k => S.attrs?.find(a => a[0] === k)?.[1] !== S.attrEdit[k]).length + (S.userEdit != null && S.userEdit !== (file("usercfg").text ?? "") ? 1 : 0);
  return n ? `<div class="toolbar" style="margin:0"><span class="tag warn">${n} unsaved change${n === 1 ? "" : "s"}</span><button class="btn ghost" data-gcdiscard="${which}">Discard</button><button class="btn" data-gcsave="${which}" ${S.saving ? "disabled" : ""}>${S.saving ? "Saving…" : "Save to game"}</button></div>` : "";
}
function backups(){
  const b = S.cfg?.backups || [];
  if (!b.length) return "";
  return `<div class="panel mt"><div class="panel-title">Backups <span class="muted" style="font-weight:400;letter-spacing:0;text-transform:none">· made before every save, kept in the app's own folder</span></div>
    <div class="tbl-wrap" style="max-height:240px;overflow:auto"><table class="tbl"><tbody>${b.slice(0, 40).map(x => `<tr><td class="mono" style="font-size:12px">${esc(x.name)}</td><td class="muted">${esc(new Date(x.at).toLocaleString())}</td><td><button class="btn sm ghost" data-gcrestore="${esc(x.name)}">Put back</button></td></tr>`).join("")}</tbody></table></div></div>`;
}
async function save(kind, text){
  const f = file(kind);
  S.cfg = await App.api("/api/gamecfg", {json: {kind, text, mtime: f.mtime || 0}});
}
/* one save at a time: a double click used to send a second write that failed the file-changed check */
async function doSave(which){
  if (S.saving) return;
  S.saving = true; rr();
  try {
    if (which === "keys"){ if (!S.dom) return; await save("actionmaps", keysText()); parseKeys(); App.toast("Keybindings saved to the game"); }
    else {
      const changed = Object.entries(S.attrEdit).filter(([k, v]) => S.attrs.find(a => a[0] === k)?.[1] !== v);
      if (changed.length){
        for (const [k, v] of changed) [...S.attrDoc.querySelectorAll("Attributes > Attr")].find(a => a.getAttribute("name") === k)?.setAttribute("value", v);
        await save("attributes", pp(new XMLSerializer().serializeToString(S.attrDoc).replace(/<(\w+)([^>]*)\/>/g, "<$1$2/>")));
      }
      if (S.userEdit != null && S.userEdit !== (file("usercfg").text ?? "")) await save("usercfg", S.userEdit.replace(/\r?\n/g, "\r\n"));
      parseAttrs(); parseKeys(); App.toast("Game settings saved");
    }
  } catch(e){ App.toast(e.message, true); }
  finally { S.saving = false; rr(); }
}
function onClick(e){
  const t = e.target;
  const d = t.closest("[data-gcdev]"); if (d){ S.dev = d.dataset.gcdev; return rr(); }
  const g = t.closest("[data-gcgrp]"); if (g){ S.grp = g.dataset.gcgrp; return rr(); }
  const b = t.closest("[data-gcbind]"); if (b) return bindDialog(b.dataset.gcbind);
  const r = t.closest("[data-gcreset]"); if (r){ S.dirty.set(`${r.dataset.gcreset}/${S.dev}`, null); return rr(); }
  const c = t.closest("[data-gcclear]"); if (c){ S.dirty.set(`${c.dataset.gcclear}/${S.dev}`, ""); return rr(); }
  if (t.closest("[data-gcreload]")) return load(true);
  const sv = t.closest("[data-gcsave]"); if (sv) return doSave(sv.dataset.gcsave);
  const ds = t.closest("[data-gcdiscard]"); if (ds){ if (ds.dataset.gcdiscard === "keys") S.dirty.clear(); else { S.attrEdit = {}; S.userEdit = null; } return rr(); }
  const rs = t.closest("[data-gcrestore]"); if (rs){
    const name = rs.dataset.gcrestore, kind = name.split("-")[0];
    App.modal("Put back a backup", `<p>Replace your current <b>${esc(kind === "usercfg" ? "USER.cfg" : kind + ".xml")}</b> with <code>${esc(name)}</code>? The current file is backed up first.</p>`, [
      {label: "Cancel", cls: "ghost"},
      {label: "Put back", onClick: async () => { try { S.cfg = await App.api("/api/gamecfg", {json: {kind, restore: name}}); parseKeys(); parseAttrs(); App.toast("Backup put back"); } catch(err){ App.toast(err.message, true); } rr(); }}]);
  }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.gccat !== undefined){ S.cat = t.value; return rr(); }
  if (t.dataset.gcmine !== undefined){ S.onlyMine = t.checked; return rr(); }
  if (t.dataset.gcattr !== undefined){ S.attrEdit[t.dataset.gcattr] = t.value.trim(); return rr(); }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.gcq !== undefined){ S.q = t.value; App.queueRender(); return true; }
  if (t.dataset.gcgq !== undefined){ S.gq = t.value; App.queueRender(); return true; }
  if (t.dataset.gcuser !== undefined){ S.userEdit = t.value; return true; }
  return false;
}
const pending = () => S.dirty.size;
return {viewKeys, viewGame, onClick, onChange, onInput, pending};
})();

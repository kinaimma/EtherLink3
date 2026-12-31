"use strict";
/* Regolith › Refinery Tracker (KinaImma 12-25). Your refinery work orders, from Game.log and by hand.
   The game logs two things (claude/refinery-gamelog-2026-12-24): "a work order was sent" (no ore, amount or time; the
   station is wherever Ether Link had you) and "N Refinery Work Orders have been Completed at <station>" (repeated at
   every login while they wait). 5.0 doesn't write the first line any more (checked 12-25: nothing at all when a work
   order is sent), so you add an order here, with the station filled in from where you are; it finishes by itself when
   the game says it's completed, and the countdown is the time you type in from the refinery screen. Countdowns are kept as a finish time on the clock, so
   they keep running while Ether Link is closed; one that ran out meanwhile pops up at the next start. */
window.Refinery = (() => {
let cfg = null, timer = 0, ticker = 0;
const S = {gl: null, err: "", on: false};
/* stations the game has named in its notices (KinaImma's and Ladle's logs); the list grows with the ones you use */
const KNOWN = ["Levski", "Nyx Gateway", "CRU-L1 Ambitious Dream Station", "HUR-L2 Faithful Dream Station"];

const C = () => cfg || (cfg = App.sec("refinery"));
const orders = () => C().orders || (C().orders = []);
const save = () => App.saveSettings();
const here = () => App.cur?.id === "mining" && App.byId.mining?.ui?.view === "refinery";
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const norm = s => String(s || "").toLowerCase().replace(/station/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const samePlace = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
const active = () => orders().filter(o => o.state === "refining" || o.state === "ready");

/* ---------- time ---------- */
const clock = t => new Date(t).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"});
const day = t => { const d = new Date(t), n = new Date(); return d.toDateString() === n.toDateString() ? "" : d.toLocaleDateString([], {month: "short", day: "numeric"}) + " "; };
const when = t => day(t) + clock(t);
function dur(ms){
  const m = Math.max(0, Math.round(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${String(mm).padStart(2, "0")}m` : `${mm}m`;
}
function cd(ms){
  const s = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
  const hms = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`;
  return d ? `${d}d ${hms}` : hms;
}

/* ---------- pop-ups (the Friends panel's, so they land in the Notifications list too) ---------- */
function notify(tag, html, sm, key){
  if (window.FN?.toast) FN.toast({k: "a", tag, html, sm, key, life: 20000});
  else App.toast(tag + ": " + html.replace(/<[^>]+>/g, ""));
}
const placeTxt = o => o.place ? `<b>${esc(o.place)}</b>` : "an unknown station";

/* ---------- the game's lines → orders ---------- */
function apply(list){
  const c = C(); c.seen = c.seen || [];
  let changed = false;
  for (const r of list || []){
    const key = r.kind + "|" + r.at + "|" + (r.place || "");
    if (c.seen.includes(key)) continue;
    c.seen.push(key); changed = true;
    if (r.kind === "submit"){
      orders().unshift({id: uid(), place: r.place || "", at: r.at, state: "refining", src: "log", note: "", end: 0});
      if (r.place) remember(r.place);
    } else if (r.kind === "done") done(r);
  }
  if (c.seen.length > 300) c.seen = c.seen.slice(-300);
  if (changed){ save(); App.queueRender(); }
}
function done(r){
  remember(r.place);
  const n = Math.max(1, r.count || 1);
  // the oldest orders still refining at that station, then ones with no station yet
  const open = orders().filter(o => o.state === "refining").sort((a, b) => a.at - b.at);
  const pick = [...open.filter(o => samePlace(o.place, r.place)), ...open.filter(o => !o.place)].slice(0, n);
  for (const o of pick){
    Object.assign(o, {state: "ready", readyAt: r.at, place: r.place, src: "log", timerDone: true});
    notify("Regolith ▸ Refinery", `Work order completed at ${placeTxt(o)}`, o.note || `Took ${dur(r.at - o.at)}`, "ref:" + o.id);
  }
  // the rest are orders Ether Link didn't see start; the notice repeats at each login, so only add what isn't listed yet
  const waiting = orders().filter(o => o.state === "ready" && samePlace(o.place, r.place)).length;
  const add = Math.max(0, n - waiting);
  for (let i = 0; i < add; i++) orders().unshift({id: uid(), place: r.place, at: 0, state: "ready", readyAt: r.at, src: "log", note: "", end: 0, timerDone: true});
  if (add) notify("Regolith ▸ Refinery", `${add === 1 ? "A work order is" : add + " work orders are"} ready at <b>${esc(r.place)}</b>`, "From Game.log", "refnew:" + r.at);
}
function remember(p){
  if (!p) return;
  const c = C(); c.places = c.places || [];
  if (!c.places.some(x => samePlace(x, p))){ c.places.unshift(p); c.places.length = Math.min(c.places.length, 20); }
}
const placeList = () => { const c = C(), out = []; for (const p of [...(c.places || []), ...KNOWN]) if (!out.some(x => samePlace(x, p))) out.push(p); return out; };

/* ---------- countdowns ---------- */
function timers(boot){
  let changed = false;
  for (const o of orders()){
    if (o.state !== "refining" || !o.end || o.timerDone || Date.now() < o.end) continue;
    o.timerDone = true; changed = true;
    notify("Regolith ▸ Refinery", `Timer finished at ${placeTxt(o)}`, (boot ? "While Ether Link was closed. " : "") + (o.note || "Check the refinery screen"), "reft:" + o.id);
  }
  if (changed){ save(); App.queueRender(); }
}
/* the countdown numbers tick in place (a full redraw every second would drop focus in the fields) */
function tickText(){
  if (!here()) return;
  for (const el of document.querySelectorAll("[data-rfcd]")){
    const o = orders().find(x => x.id === el.dataset.rfcd); if (!o?.end) continue;
    const left = o.end - Date.now();
    el.textContent = left > 0 ? cd(left) : "00:00:00";
    el.closest(".rf-timer")?.classList.toggle("over", left <= 0);
  }
}

/* ---------- Game.log ---------- */
async function poll(){
  if (C().watch === false) return;
  try {
    if (!S.on){ S.on = true; await App.api("/api/gamelog", {json: {enabled: true, user: "refinery"}}); }
    const r = await App.api("/api/gamelog");
    const was = S.gl?.path + "|" + S.err;
    S.gl = {path: r.path, error: r.error}; S.err = r.error || "";
    apply(r.state?.refinery);
    if (was !== S.gl.path + "|" + S.err && here()) App.queueRender();
  } catch(e){ S.err = e.message; }
}
function init(){
  if (!App.desktop || timer) return;
  C();
  timers(true);
  poll();
  timer = setInterval(() => { poll(); timers(false); }, 5000);
  ticker = setInterval(tickText, 1000);
}

/* ---------- page ---------- */
const field = (o, k, ph) => `<input class="inp" data-rfset="${o.id}|${k}" value="${esc(o[k] || "")}" placeholder="${ph}" data-fkey="rf-${o.id}-${k}" autocomplete="off"${k === "place" ? ` list="rfPlaces"` : ""}>`;
function timerBox(o){
  if (o.end){
    const left = o.end - Date.now();
    return `<div class="rf-timer ${left <= 0 ? "over" : ""}"><span class="lbl">Time left</span><b class="rf-cd" data-rfcd="${o.id}">${left > 0 ? cd(left) : "00:00:00"}</b>
      <span class="muted">Ready at ${when(o.end)}</span><button class="linkish" data-rfclear="${o.id}">Change</button></div>`;
  }
  return `<div class="rf-timer set"><span class="lbl">Time left ${UIx.help("Type the time the refinery screen shows for this order. The countdown keeps running while Ether Link is closed.")}</span>
    <div class="rf-hm"><input class="inp" inputmode="numeric" data-rfh="${o.id}" placeholder="0" data-fkey="rf-${o.id}-h"><span>h</span><input class="inp" inputmode="numeric" data-rfm="${o.id}" placeholder="0" data-fkey="rf-${o.id}-m"><span>m</span>
    <button class="btn sm primary" data-rfstart="${o.id}">Start</button></div></div>`;
}
function card(o){
  const ready = o.state === "ready";
  const started = o.at ? `Sent ${when(o.at)}` : "Start not seen";
  const sub = ready ? `${o.readyAt ? `Completed ${when(o.readyAt)}` : "Ready"}${o.at && o.readyAt ? ` · took ${dur(o.readyAt - o.at)}` : ""}` : `${started}${o.at ? ` · ${dur(Date.now() - o.at)} ago` : ""}`;
  const src = o.src === "log" ? `<span class="tag" title="Picked up from Game.log">Game.log</span>` : `<span class="tag">Added by you</span>`;
  return `<div class="panel rf-card ${ready ? "ready" : ""}">
    <div class="rf-top"><div class="rf-where">${field(o, "place", "Which station?")}</div>${ready ? `<span class="tag good">Ready</span>` : o.timerDone && o.end ? `<span class="tag warn">Timer done</span>` : `<span class="tag fav">Refining</span>`}</div>
    <div class="rf-sub muted">${sub} ${src}</div>
    ${ready ? "" : timerBox(o)}
    <div class="rf-note">${field(o, "note", "What's in it (optional), e.g. 32 SCU Quantainium")}</div>
    <div class="rf-acts">${ready ? `<button class="btn sm primary" data-rfgot="${o.id}">✓ Collected</button>` : `<button class="btn sm ghost" data-rfready="${o.id}">Mark ready</button>`}<button class="btn sm ghost" data-rfdel="${o.id}">Remove</button></div>
  </div>`;
}
function view(){
  init();
  const all = orders(), ref = all.filter(o => o.state === "refining"), rdy = all.filter(o => o.state === "ready"), hist = all.filter(o => o.state === "collected").slice(0, 15);
  const watch = C().watch !== false;
  let h = UIx.head("Regolith", "Refinery Tracker", `<button class="btn primary" data-rfadd>+ Add order</button>`);
  h += `<datalist id="rfPlaces">${placeList().map(p => `<option value="${esc(p)}">`).join("")}</datalist>`;
  h += `<div class="toolbar rf-status"><label class="opt-chk"><input type="checkbox" class="chk" data-rfwatch ${watch ? "checked" : ""}> Watch Game.log</label>
    <span class="muted">${!App.desktop ? "Needs the desktop app" : !watch ? "Orders are only added by hand" : S.err ? `<span style="color:var(--red)">${esc(S.err)}</span>` : S.gl?.path ? "Orders finish by themselves when the game says they're completed" : "Looking for Game.log…"}</span></div>`;
  if (!all.length) return h + UIx.empty("⚗", "No work orders", "");
  if (rdy.length) h += `<div class="lbl rf-h">Ready to collect <span class="muted">${rdy.length}</span></div><div class="rf-grid">${rdy.map(card).join("")}</div>`;
  h += `<div class="lbl rf-h">Refining <span class="muted">${ref.length}</span></div>${ref.length ? `<div class="rf-grid">${ref.map(card).join("")}</div>` : `<p class="muted">Nothing refining.</p>`}`;
  if (hist.length) h += `<div class="lbl rf-h">Collected <button class="linkish" data-rfclearhist>Clear</button></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Station</th><th>What</th><th>Sent</th><th>Completed</th><th class="num">Took</th></tr></thead><tbody>
    ${hist.map(o => `<tr><td>${esc(o.place || "—")}</td><td class="muted">${esc(o.note || "—")}</td><td>${o.at ? when(o.at) : "—"}</td><td>${o.readyAt ? when(o.readyAt) : "—"}</td><td class="num">${o.at && o.readyAt ? dur(o.readyAt - o.at) : "—"}</td></tr>`).join("")}</tbody></table></div>`;
  h += `<p class="hint mt">The game tells Ether Link when an order is completed and where, but not when you send one, what's in it or how long it takes. Add each order here and type the time from the refinery screen.</p>`;
  return h;
}
function byId(id){ return orders().find(o => o.id === id); }
/* where you are now: the game's own location (telemetry), else Game.log's station */
async function hereNow(){
  try { const te = await App.api("/api/telemetry/state"), fr = te && (te.status === "live" || te.status === "stale") ? te.frame : null;
    const h = (fr?.actor?.state?.location?.hierarchy || []).map(x => x.display_name || x.id).filter(Boolean); if (h.length > 1) return h[h.length - 1]; } catch(e){}
  try { const s = (await App.api("/api/gamelog")).state || {}; if (s.body && !["space", "planet", "moon", "jumppoint"].includes(s.bodyType)) return s.body; } catch(e){}
  return "";
}
function onClick(e){
  const t = e.target, q = s => t.closest(s);
  let el;
  if (q("[data-rfadd]")){
    const o = {id: uid(), place: "", at: Date.now(), state: "refining", src: "you", note: "", end: 0};
    orders().unshift(o); save(); App.render();
    // the station from where you are, then straight to the time box (the time from the refinery screen)
    hereNow().then(p => { if (p && !o.place){ o.place = p; remember(p); save(); const el = document.querySelector(`[data-rfset="${o.id}|place"]`); if (el && document.activeElement !== el) el.value = p; } });
    setTimeout(() => document.querySelector(`[data-rfh="${o.id}"]`)?.focus(), 0);
    return true;
  }
  if ((el = q("[data-rfstart]"))){
    const id = el.dataset.rfstart, hh = parseFloat(document.querySelector(`[data-rfh="${id}"]`)?.value) || 0, mm = parseFloat(document.querySelector(`[data-rfm="${id}"]`)?.value) || 0;
    const ms = (hh * 60 + mm) * 60000; if (!(ms > 0)){ App.toast("Type the hours and minutes the refinery screen shows", true); return true; }
    Object.assign(byId(id), {end: Date.now() + ms, timerDone: false}); save(); App.render(); return true;
  }
  if ((el = q("[data-rfclear]"))){ Object.assign(byId(el.dataset.rfclear), {end: 0, timerDone: false}); save(); App.render(); return true; }
  if ((el = q("[data-rfready]"))){ Object.assign(byId(el.dataset.rfready), {state: "ready", readyAt: Date.now()}); save(); App.render(); return true; }
  if ((el = q("[data-rfgot]"))){ const o = byId(el.dataset.rfgot); Object.assign(o, {state: "collected", collectedAt: Date.now()}); orders().splice(orders().indexOf(o), 1); orders().unshift(o); trim(); save(); App.render(); return true; }
  if ((el = q("[data-rfdel]"))){ const o = byId(el.dataset.rfdel); orders().splice(orders().indexOf(o), 1); save(); App.render(); return true; }
  if (q("[data-rfclearhist]")){ C().orders = orders().filter(o => o.state !== "collected"); save(); App.render(); return true; }
  return false;
}
function trim(){ const h = orders().filter(o => o.state === "collected"); if (h.length > 40){ const drop = new Set(h.slice(40)); C().orders = orders().filter(o => !drop.has(o)); } }
function onChange(e){
  const t = e.target;
  if (t.dataset.rfwatch !== undefined){ C().watch = t.checked; if (!t.checked && S.on){ S.on = false; App.api("/api/gamelog", {json: {enabled: false, user: "refinery"}}).catch(() => {}); } save(); poll(); App.render(); return true; }
  if (t.dataset.rfset){ const [id, k] = t.dataset.rfset.split("|"), o = byId(id); if (!o) return true; o[k] = t.value.trim(); if (k === "place") remember(o[k]); save(); return true; }
  return false;
}
/* typing in a station or note keeps the text without redrawing; it's saved when the field loses focus (onChange) */
function onInput(e){ return !!(e.target.dataset.rfset || e.target.dataset.rfh || e.target.dataset.rfm); }
function onKey(e){ const id = e.target.dataset.rfh || e.target.dataset.rfm; if (e.key === "Enter" && id){ document.querySelector(`[data-rfstart="${id}"]`)?.click(); return true; } return false; }

return {init, view, onClick, onChange, onInput, onKey, count: () => active().length, apply};
})();

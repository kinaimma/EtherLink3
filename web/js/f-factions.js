"use strict";
/* Factions: every reputation faction in the game with its career ladders (rank
   names and thresholds from the game files), your own standing in each, the
   contracts each rank unlocks, and reputation from contracts you finish,
   picked up from Game.log.

   Game.log never says what your standing is, only which contracts you
   accepted, finished or failed. So you set your starting rank once, and
   finished contracts add what the game files say they're worth. */
(() => {
const UI = {view:"mine", id:null, q:"", scope:"", lawful:"all", addF:"", addS:"", addAmt:"", cf:"all", open:new Set()};
const D = {data:null, err:"", loading:false, idx:null, assets:null};
const GL = {state:null, err:"", timer:null};
let cfg;

/* ---------------- data ---------------- */
async function load(){
  if (D.data || D.loading || D.err) return;      // an error stays until the page is reopened (no render loop)
  D.loading = true;
  try {
    const d = App.desktop ? await App.api("/api/gamedata?name=factions") : null;
    if (!d) throw new Error("Faction data needs the desktop app (SCEtherLink.exe).");
    if (d.building){                               // being read from the game files: ask again shortly
      D.loading = false; D.building = true;
      clearTimeout(D.retry); D.retry = setTimeout(() => { D.retry = 0; load(); }, 8000);
      rr(); return;
    }
    D.building = false; D.data = d;
    index();
  } catch(e){ D.err = e.message; }
  D.loading = false;
  if (App.desktop && D.assets === null){
    try { D.assets = (await App.api("/api/asset?status=1")).found; } catch(e){ D.assets = false; }
  }
  rr();
}
const F = () => D.data?.factions || [];
const SC = id => D.data?.scopes?.[id];
function index(){
  const d = D.data, exact = new Map(), pats = [];
  const add = (title, entry) => {
    const t = String(title || "").trim(); if (!t) return;
    if (t.includes("~mission(")){
      const re = "^" + t.split(/~mission\([^)]*\)/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+") + "$";
      if (/[A-Za-z]{3}/.test(t.replace(/~mission\([^)]*\)/g, ""))) pats.push([new RegExp(re, "i"), entry]);
    } else {
      const k = t.toLowerCase();
      if (!exact.has(k)) exact.set(k, []);
      exact.get(k).push(entry);
    }
  };
  for (const m of d.missions || []) for (const t of (m.ts || [m.t])) add(t, {kind:"m", r:m.r, giver:m.g, title:m.t});
  for (const c of d.contracts || []) for (const t of (c.ts || [c.t])) add(t, {kind:"c", r:c.r || [], calc:c.calc || [], f:c.f, s:c.s, title:c.t, min:c.min, max:c.max});
  /* contracts by faction & career, for "what each rank unlocks" */
  const byFS = new Map();
  for (const c of d.contracts || []){ const k = c.f + "|" + c.s; if (!byFS.has(k)) byFS.set(k, []); byFS.get(k).push(c); }
  const missionsByF = new Map();
  for (const m of d.missions || []) for (const [fi] of m.r){ if (!missionsByF.has(fi)) missionsByF.set(fi, new Set()); missionsByF.get(fi).add(m); }
  /* 5.0 guilds: each guild's member factions, and the contracts that raise a guild's standing */
  const guildOf = new Map(), memberOf = new Map(), byGuild = new Map();
  for (const g of d.guilds || []){ guildOf.set(g.f, g); for (const fi of g.members) { if (!memberOf.has(fi)) memberOf.set(fi, []); memberOf.get(fi).push(g.f); } }
  for (const c of d.contracts || []) for (const [fi] of c.r || []) if (guildOf.has(fi) && fi !== c.f){ if (!byGuild.has(fi)) byGuild.set(fi, new Set()); byGuild.get(fi).add(c); }
  D.idx = {exact, pats, byFS, missionsByF, guildOf, memberOf, byGuild: new Map([...byGuild].map(([k, v]) => [k, [...v]]))};
}

/* ---------------- ranks ---------------- */
const repKey = (fid, sid) => fid + "|" + sid;
const repOf = (fid, sid) => { const v = cfg.rep?.[repKey(fid, sid)]; return v == null ? null : +v; };
function setRep(fid, sid, v){
  const s = SC(sid); cfg.rep = cfg.rep || {};
  if (v == null || v === "" || isNaN(v)) delete cfg.rep[repKey(fid, sid)];
  else cfg.rep[repKey(fid, sid)] = Math.max(s?.ranks?.[0]?.min ?? -1e9, Math.min(s?.ceiling || 1e12, Math.round(+v)));
  App.saveSettings();
}
const isAffinity = sid => /affinity/i.test(sid);
function rankName(r, sid){
  let n = r.name || r.id || "";
  if (isAffinity(sid)){ const m = /(Ally|Neutral|Enemy)/i.exec(r.id || n); return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : n; }
  if (/^Racing_|_Rank\d|^[A-Z][a-z]+_[A-Z]/.test(n)) n = n.replace(/^Racing_[A-Za-z]+_?/, "").replace(/_/g, " ").trim() || r.id;
  return n;
}
function rankAt(sid, rep){
  const rs = SC(sid)?.ranks || [];
  let cur = rs[0], next = null;
  for (let i = 0; i < rs.length; i++){ if (rep >= rs[i].min) { cur = rs[i]; next = rs[i + 1] || null; } }
  return {cur, next, ranks: rs};
}
const rankById = (sid, id) => (SC(sid)?.ranks || []).find(r => r.id === id);
function scopeLabel(sid){
  const s = SC(sid); if (!s) return sid;
  if (isAffinity(sid)) return "Relationship";
  if (sid === "FactionReputationScope") return "Standing";
  return s.name || sid;
}
function scopesOf(f){
  const out = [...(f.scopes || [])];
  if (f.primary && !out.includes(f.primary)) out.push(f.primary);
  return out.filter(s => SC(s)).sort((a, b) => isAffinity(a) - isAffinity(b));
}
const asset = p => p && D.assets ? `/api/asset?t=${encodeURIComponent(App.token)}&p=${encodeURIComponent(p)}` : "";
function logo(f, cls = "fx-logo"){
  const src = asset(f.logo), ini = esc((f.name || "?").replace(/[^A-Za-z ]/g, "").split(/\s+/).map(w => w[0]).join("").slice(0, 2));
  return `<span class="${cls}">${src ? `<img src="${src}" alt="" onerror="this.remove()">` : ""}<b>${ini}</b></span>`;
}
/* 5.0 contract boards and reach, in the game's own words (MB_CareerBoard, ContractScope_*) */
const LB = k => D.data?.labels?.[k] || ({Career: "Guild Contracts", Notice: "Personal Contracts", Cluster: "Local", Sector: "Regional", PlanetaryBody: "Global", SolarSystem: "Intra-System", BlueprintRewards: "Blueprint Rewards"})[k] || k;
const AREAS = ["Cluster", "Sector", "PlanetaryBody", "SolarSystem"];
const AREA_HINT = {Cluster: "Pickup and drop-off in the cluster you're in", Sector: "Across the region around you", PlanetaryBody: "Anywhere around the planet you're at", SolarSystem: "Anywhere in the system"};
const areaTag = a => a ? `<span class="tag fx-area" title="${esc(AREA_HINT[a] || "")}">${esc(LB(a))}</span>` : "";
function boardOf(c){
  if (!c.b) return "mobiGlas";
  return LB(c.b) + (c.bo ? "" : ", mobiGlas");
}
const isGuild = fi => D.idx?.guildOf.has(fi);
const guildLink = gi => { const g = F()[gi]; return g ? `<button class="linkish" data-fxopen="${esc(g.id)}">${esc(g.name)}</button>` : ""; };
/* the game still has "TBD" / "WIP" text for some guilds: leave it out */
const realInfo = v => v != null && v !== "" && !/^(TBD|WIP\b)/i.test(String(v).trim());
const lawTag = f => { const l = f.info?.lawful; if (l == null || l === "") return ""; const law = /^(1|true|yes|lawful)$/i.test(String(l)); return `<span class="tag ${law ? "good" : "bad"}">${law ? "Lawful" : "Unlawful"}</span>`; };
/* My standings: factions you starred, plus any you've set a rank for */
function tracked(){
  const ids = new Set(cfg.tracked || []);
  for (const k of Object.keys(cfg.rep || {})) ids.add(k.split("|")[0]);
  for (const id of cfg.untracked || []) ids.delete(id);
  return [...ids].filter(id => F().some(f => f.id === id));
}
const popular = () => F().map((f, i) => [f, [...(D.idx?.byFS.keys() || [])].filter(k => k.startsWith(i + "|")).reduce((n, k) => n + D.idx.byFS.get(k).length, 0) + (f.missions || 0) + (D.idx?.byGuild.get(i)?.length || 0)])
  .filter(([f, n]) => n > 0 && !tracked().includes(f.id)).sort((a, b) => b[1] - a[1]).map(([f]) => f);

/* ---------------- views ---------------- */
// game-built data carries "<channel> <version>"; the built-in copy (used only when the game files can't be read) a bare change number
const builtIn = () => D.data && !/\s/.test(String(D.data.build || ""));
const builtInPatch = () => (String(D.data?.build || "").match(/^(\d+\.\d+)\./) || [])[1] || "";   // "5.0.205.33738" → "5.0"
function head(kicker, title){ return UIx.head("Missions", title, D.data ? (builtIn() ? `<span class="tag warn">Built-in ${builtInPatch()} data</span>${UIx.help(`Your game files couldn't be read, so the built-in ${builtInPatch()} data is shown. Check the game folder in Systems.`)}` : `<span class="tag">Game data ${esc(D.data.build || "")}</span>`) : ""); }
function guard(){
  if (D.err) return UIx.empty("⚠", "Couldn't load faction data", esc(D.err));
  if (!D.data) return UIx.loading(D.building ? "Reading factions from your game files…" : "Reading faction data…");
  return "";
}
function scopeRow(f, sid, compact){
  const s = SC(sid), rep = repOf(f.id, sid), set = rep != null;
  const v = set ? rep : (isAffinity(sid) ? 0 : 0);
  const {cur, next, ranks} = rankAt(sid, v);
  let bar = 0, nextTxt = "";
  if (isAffinity(sid)){
    bar = (v + (s.ceiling || 10000)) / (2 * (s.ceiling || 10000)) * 100;
    nextTxt = `${v >= 0 ? "+" : ""}${fmtNum(v / 100, 1)}`;
  } else if (next){
    bar = Math.max(0, Math.min(100, (v - cur.min) / Math.max(1, next.min - cur.min) * 100));
    nextTxt = `Next: <b>${esc(rankName(next, sid))}</b> at ${fmtNum(next.min)} <span class="muted">(${fmtNum(next.min - v)} to go)</span>`;
  } else { bar = 100; nextTxt = `<span class="muted">Top rank</span>`; }
  const icon = asset(cur?.icon);
  const opts = ranks.filter(r => !isAffinity(sid) || /_(100|075|050|025|000|-025|-050|-075|-100)$/.test(r.id))
    .map(r => `<option value="${r.min}" ${r === cur && set ? "selected" : ""}>${esc(rankName(r, sid))} (${fmtNum(r.min)})</option>`).join("");
  return `<div class="fx-scope ${isAffinity(sid) ? "aff" : ""} ${set ? "" : "unset"}">
    <div class="fx-sname">${esc(scopeLabel(sid))}</div>
    <div class="fx-rank">${icon ? `<img src="${icon}" alt="" onerror="this.remove()">` : ""}<b>${set ? esc(rankName(cur, sid)) : "Not set"}</b></div>
    <div class="fx-prog">${UIx.pctBar(set ? bar : 0, isAffinity(sid) ? "aff" : "")}<div class="fx-next">${set ? nextTxt : `<span class="muted">Pick your rank or type your reputation</span>`}</div></div>
    ${compact ? "" : `<div class="fx-edit"><select class="inp" data-fxrank="${esc(f.id)}|${esc(sid)}"><option value="">Set rank…</option>${opts}</select>
      <input class="inp num" type="number" value="${set ? rep : ""}" placeholder="rep" data-fxrep="${esc(f.id)}|${esc(sid)}" data-fkey="rep-${esc(f.id)}-${esc(sid)}" title="Exact reputation, if you know it"></div>`}
  </div>`;
}
function card(f, edit){
  return `<div class="panel fx-card"><div class="fx-top">${logo(f)}<div class="fx-title"><button class="linkish fx-open" data-fxopen="${esc(f.id)}">${esc(f.name)}</button><div class="fx-meta">${lawTag(f)}${f.info?.headquarters ? `<span class="muted">${esc(f.info.headquarters)}</span>` : ""}</div></div>
    <button class="btn ghost sm" data-fxtrack="${esc(f.id)}" title="${tracked().includes(f.id) ? "Remove from My standings" : "Add to My standings"}">${tracked().includes(f.id) ? "★" : "☆"}</button></div>
    <div class="fx-scopes">${scopesOf(f).map(s => scopeRow(f, s, !edit)).join("") || `<p class="muted">No career ladder in the game files.</p>`}</div></div>`;
}
function viewMine(){
  const g = guard(); if (g) return head("Factions", "My standings") + g;
  const list = tracked().map(id => F().find(f => f.id === id)).filter(Boolean);
  const pending = suggestions().filter(s => !s.done && s.options.length).length;
  return head("Factions", "My standings")
    + `<div class="note-box info sm">Star Citizen doesn't write your standing to Game.log, so set your current rank once per career (it's in mobiGlas → Reputation). After that, contracts you finish are added automatically.${pending ? ` <button class="linkish" data-nav-go="log">${pending} contract${pending > 1 ? "s" : ""} waiting in the log →</button>` : ""}</div>`
    + (list.length ? `<div class="fx-grid mt">${list.map(f => card(f, true)).join("")}</div>` : "")
    + `<div class="panel mt"><div class="panel-title">${list.length ? "Add more" : "Pick the factions you work for"}</div><div class="chips">${popular().slice(0, 24).map(f => `<button class="chip" data-fxtrack="${esc(f.id)}">☆ ${esc(f.name)}</button>`).join("")}<button class="chip" data-nav-go="all">All factions →</button></div></div>`;
}
function viewAll(){
  const g = guard(); if (g) return head("Factions", "All factions") + g;
  const q = UI.q.trim().toLowerCase();
  const list = F().filter((f, i) => f.name && (realInfo(f.info?.description) || f.missions || scopesOf(f).length > 1 || isGuild(i)))
    .filter(f => !q || [f.name, f.info?.focus, f.info?.headquarters, f.info?.area].join(" ").toLowerCase().includes(q))
    .filter(f => UI.lawful === "all" || (UI.lawful === "lawful") === /^(1|true|yes|lawful)$/i.test(String(f.info?.lawful)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return head("Factions", "All factions")
    + `<div class="toolbar"><input class="inp grow" id="searchBox" placeholder="Search factions  ( / )" value="${esc(UI.q)}" data-fxq data-fkey="fxq">
      <div class="chips">${[["all","All"],["lawful","Lawful"],["unlawful","Unlawful"]].map(([k, l]) => `<button class="chip ${UI.lawful === k ? "on" : ""}" data-fxlaw="${k}">${l}</button>`).join("")}</div></div>`
    + `<div class="fx-list mt">${list.map(f => `<button class="fx-row" data-fxopen="${esc(f.id)}">${logo(f, "fx-logo sm")}<span class="fx-rn"><b>${esc(f.name)}</b><span class="muted">${esc([f.info?.focus, f.info?.area].find(realInfo) || (D.idx.memberOf.get(F().indexOf(f)) || []).map(g => F()[g]?.name).filter(Boolean).join(", "))}</span></span>
      <span class="fx-rt">${scopesOf(f).filter(s => !isAffinity(s)).map(s => `<span class="tag">${esc(scopeLabel(s))}</span>`).join("")}${lawTag(f)}</span>
      <span class="fx-star">${tracked().includes(f.id) ? "★" : ""}</span></button>`).join("")}</div>`;
}
function contractsFor(fi, sid){
  const own = D.idx?.byFS.get(fi + "|" + sid) || [];
  if (isGuild(fi) && !own.length) return (D.idx.byGuild.get(fi) || []).filter(c => c.r.some(r => r[0] === fi && r[1] === sid));
  return own;
}
/* Missions › Factions › Contract boards: the guilds' Guild Contracts boards, Personal Contracts, and the reach of each */
function viewBoards(){
  const g = guard(); if (g) return head("Factions", "Contract boards") + g;
  const d = D.data, guilds = d.guilds || [], all = d.contracts || [];
  if (!guilds.length && !(d.personal || []).length) return head("Factions", "Contract boards") + UIx.empty("☰", "No contract boards in this data", "Contract boards came with Star Citizen 5.0.");
  let h = head("Factions", "Contract boards")
    + `<div class="note-box info sm">Since 5.0, most work is posted on boards. Each guild has a <b>${esc(LB("Career"))}</b> board at its Guild Hall, with ranked work from the factions in the guild. <b>${esc(LB("Notice"))}</b> boards at location hubs post local jobs. Every contract says how far it reaches before you accept it.</div>`;
  h += `<div class="fx-grid mt">${guilds.map(gd => {
    const f = F()[gd.f]; if (!f) return "";
    const cs = D.idx.byGuild.get(gd.f) || [], onBoard = cs.filter(c => c.b === "Career").length, bp = cs.filter(c => c.bp?.length).length, gated = cs.filter(c => (c.req || []).some(r => r[0] === gd.f)).length;
    const sid = scopesOf(f).find(x => !isAffinity(x));
    const banner = asset(gd.banner);
    return `<div class="panel fx-card fx-guild">${banner ? `<div class="fx-banner"><img src="${banner}" alt="" onerror="this.parentNode.remove()"></div>` : ""}
      <div class="fx-top">${logo(f)}<div class="fx-title"><button class="linkish fx-open" data-fxopen="${esc(f.id)}">${esc(f.name)}</button>
        <div class="fx-meta"><span class="muted">${esc(LB("Career"))} board${gd.board ? ` · on the map: ${esc(gd.board)}` : ""}</span></div></div>
        <button class="btn ghost sm" data-fxtrack="${esc(f.id)}" title="${tracked().includes(f.id) ? "Remove from My standings" : "Add to My standings"}">${tracked().includes(f.id) ? "★" : "☆"}</button></div>
      <div class="stats fx-gstats"><div class="stat"><div class="k">Contracts</div><div class="v">${fmtNum(cs.length)}</div></div><div class="stat"><div class="k">On the board</div><div class="v">${fmtNum(onBoard)}</div></div>
        <div class="stat"><div class="k">Need a guild rank</div><div class="v">${fmtNum(gated)}</div></div><div class="stat"><div class="k">${esc(LB("BlueprintRewards"))}</div><div class="v">${fmtNum(bp)}</div></div></div>
      ${sid ? `<div class="fx-scopes">${scopeRow(f, sid, true)}</div>` : ""}
      <h4 class="fx-sub">Factions in this guild</h4><div class="chips">${gd.members.map(fi => F()[fi] ? `<button class="chip" data-fxopen="${esc(F()[fi].id)}">${esc(F()[fi].name)}</button>` : "").join("") || `<span class="muted">None listed in the game files.</span>`}</div></div>`;
  }).join("")}</div>`;
  const P = d.personal || [];
  if (P.length){
    const byA = AREAS.map(a => [a, P.filter(p => p.area === a)]).filter(x => x[1].length);
    h += `<div class="panel mt"><div class="panel-title">${esc(LB("Notice"))}${d.labels?.NoticeMap ? ` <span class="muted">· on the map: ${esc(d.labels.NoticeMap)}</span>` : ""}</div>
      <p class="hint">Local jobs from the people around a location hub.</p>
      ${byA.map(([a, ps]) => `<h4 class="fx-sub">${esc(LB(a))} <span class="muted">· ${esc(AREA_HINT[a] || "")}</span></h4><div class="chips">${ps.map(p => `<span class="chip static" title="${esc((p.ts || []).join("\n"))}">${esc((p.ts?.[0] || p.t).replace(/~mission\([^)]*\)/g, "…"))}${p.ts?.length > 1 ? ` <span class="muted">+${p.ts.length - 1} more</span>` : ""}${p.time ? `<span class="n">${Math.round(p.time)} min</span>` : ""}</span>`).join("")}</div>`).join("")}</div>`;
  }
  const cnt = a => all.filter(c => c.area === a).length;
  h += `<div class="panel mt"><div class="panel-title">How far a contract reaches</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Shown as</th><th>Where the work is</th><th class="num">Faction contracts</th><th class="num">${esc(LB("Notice"))}</th></tr></thead><tbody>
    ${AREAS.map(a => `<tr><td>${areaTag(a)}</td><td>${esc(AREA_HINT[a])}</td><td class="num">${fmtNum(cnt(a))}</td><td class="num">${P.filter(p => p.area === a).length ? fmtNum(P.filter(p => p.area === a).length) : "—"}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint mt">Contracts without a reach come from mobiGlas as before and can send you anywhere the contract names.</p></div>`;
  return h;
}
function viewFaction(){
  const g = guard(); if (g) return g;
  const fi = F().findIndex(f => f.id === UI.id), f = F()[fi];
  if (!f) return UIx.empty("?", "Faction not found", "");
  const info = f.info || {};
  const facts = [["Headquarters", info.headquarters], ["Founded", info.founded], ["Leadership", info.leadership], ["Area", info.area], ["Focus", info.focus]].filter(x => realInfo(x[1]));
  const guild = D.idx.guildOf.get(fi), memberOf = D.idx.memberOf.get(fi) || [];
  let h = `<div class="page-head fx-head">${logo(f, "fx-logo lg")}<h1><small>${guild ? "Guild" : "Faction"}</small>${esc(f.name)}</h1><div class="sp"></div>${guild ? "" : lawTag(f)}
    <button class="btn ${tracked().includes(f.id) ? "" : "ghost"}" data-fxtrack="${esc(f.id)}">${tracked().includes(f.id) ? "★ In My standings" : "☆ Add to My standings"}</button></div>`;
  if (memberOf.length) h += `<p class="fx-member">Member of ${memberOf.map(guildLink).join(" and ")}. Its contracts raise your standing with the guild too, and its ranked work is posted on the guild's ${esc(LB("Career"))} board.</p>`;
  if (realInfo(info.description)) h += `<p class="m-desc">${esc(info.description)}</p>`;
  if (facts.length) h += `<div class="stats">${facts.map(([k, v]) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v" style="font-size:15px;white-space:normal">${esc(v)}</div></div>`).join("")}</div>`;
  if (guild) h += `<div class="panel"><div class="panel-title">${esc(LB("Career"))} board${guild.board ? ` <span class="muted">· on the map: ${esc(guild.board)}</span>` : ""}</div>
    <p class="hint">Ranked work from the factions in this guild, posted at the guild's Guild Hall.</p>
    <div class="chips mt">${guild.members.map(x => F()[x] ? `<button class="chip" data-fxopen="${esc(F()[x].id)}">${esc(F()[x].name)}</button>` : "").join("")}</div></div>`;
  h += `<div class="panel ${guild ? "mt" : ""}"><div class="panel-title">Your standing</div><div class="fx-scopes">${scopesOf(f).map(s => scopeRow(f, s, false)).join("")}</div></div>`;
  for (const sid of scopesOf(f)){
    const s = SC(sid), cs = contractsFor(fi, sid), rep = repOf(f.id, sid);
    if (isAffinity(sid) && !cs.length) continue;
    const ranks = (s.ranks || []).filter(r => !isAffinity(sid));
    h += `<div class="panel mt"><div class="panel-title">${esc(scopeLabel(sid))} ladder</div>`;
    if (ranks.length) h += `<div class="tbl-wrap"><table class="tbl fx-ladder"><thead><tr><th>Rank</th><th class="num">Reputation</th><th class="num">Contracts open</th><th>Perk</th></tr></thead><tbody>${ranks.map(r => {
      const open = cs.filter(c => okFor(sid, c, r.min, fi)).length;
      const you = rep != null && rankAt(sid, rep).cur === r;
      return `<tr class="${you ? "on" : ""}"><td>${asset(r.icon) ? `<img class="fx-ri" src="${asset(r.icon)}" alt="" onerror="this.remove()">` : ""}${esc(rankName(r, sid))}${you ? ` <span class="tag good">You</span>` : ""}${r.gated ? ` <span class="tag" title="Needs a special contract to pass">Gated</span>` : ""}</td><td class="num">${fmtNum(r.min)}</td><td class="num">${cs.length ? open : "—"}</td><td class="muted">${esc(r.perk || "")}</td></tr>`;
    }).join("")}</tbody></table></div>`;
    if (cs.length){
      const own = c => c.f === fi, gk = c => own(c) ? (rankById(sid, c.min)?.min ?? -1e9) : Math.max(-1e9, ...(c.req || []).filter(r => r[0] === fi).map(r => +r[3]));
      const filt = {all: () => true, board: c => !!c.b, mobi: c => !c.b || !c.bo, bp: c => !!c.bp?.length}[UI.cf] || (() => true);
      const shown = [...cs].filter(filt).sort((a, b) => gk(a) - gk(b) || (own(a) ? "" : F()[a.f]?.name || "").localeCompare(own(b) ? "" : F()[b.f]?.name || "") || a.t.localeCompare(b.t));
      const n = k => cs.filter({board: c => !!c.b, mobi: c => !c.b || !c.bo, bp: c => !!c.bp?.length}[k]).length;
      h += `<div class="fx-ctool"><h4 class="fx-sub">Contracts (${cs.length})</h4><div class="chips">${[["all", "All", cs.length], ["board", LB("Career"), n("board")], ["mobi", "mobiGlas", n("mobi")], ["bp", LB("BlueprintRewards"), n("bp")]].filter(x => x[0] === "all" || x[2])
        .map(([k, l, c]) => `<button class="chip ${UI.cf === k ? "on" : ""}" data-fxcf="${k}">${esc(l)}<span class="n">${fmtNum(c)}</span></button>`).join("")}</div></div>`;
      h += `<div class="tbl-wrap"><table class="tbl fx-ctbl"><thead><tr><th>Contract</th><th>${guild ? "From" : "Ranks"}</th><th class="num">Rep on success</th><th>Offered on</th><th>Where</th><th class="num">Time</th></tr></thead><tbody>${shown.map(c => {
        const ok = rep == null ? null : okFor(sid, c, rep, fi), key = fi + "|" + sid + "|" + cs.indexOf(c);
        const ranks = own(c) ? `${esc(rankName(rankById(sid, c.min) || {name: "Any"}, sid))} – ${esc(rankName(rankById(sid, c.max) || {name: "Any"}, sid))}` : `<span class="muted">${esc(F()[c.f]?.name || "")}</span>`;
        return `<tr class="${ok === false ? "dim" : ""}"><td>${esc(c.t.replace(/~mission\([^)]*\)/g, "…"))}${rewardTags(c, key) ? `<div class="fx-rw">${rewardTags(c, key)}</div>` : ""}</td><td>${ranks}${reqLine(c, fi)}</td><td class="num">${gainText(c, fi)}</td>
          <td>${esc(boardOf(c))}${c.area ? " " + areaTag(c.area) : ""}</td><td>${esc(locName(c.loc))}</td><td class="num">${c.time ? Math.round(c.time) + " min" : ""}</td></tr>`
          + (UI.open.has(key) ? `<tr class="fx-bprow"><td colspan="6">${bpRows(c)}</td></tr>` : "");
      }).join("") || `<tr><td colspan="6" class="muted">No contracts match.</td></tr>`}</tbody></table></div>`;
    }
    h += `</div>`;
  }
  const ms = [...(D.idx?.missionsByF.get(fi) || [])];
  if (ms.length) h += `<div class="panel mt"><div class="panel-title">Story & one-off missions (${ms.length})</div><div class="fx-mlist">${ms.slice(0, 80).map(m => {
    const gain = m.r.filter(r => r[0] === fi && r[3] === "Completed").map(r => `${r[2] > 0 ? "+" : ""}${fmtNum(r[2])} ${esc(scopeLabel(r[1]))}`).join(", ");
    const title = (m.ts?.[0] || m.t);
    return `<div class="fx-mi"><button class="linkish" data-mission="${esc(title)}" data-mtitle="${esc(title)}">${esc(title.replace(/~mission\([^)]*\)/g, "…"))}</button><span class="muted">${esc(m.g || "")}</span><span class="tag rep">${gain}</span></div>`;
  }).join("")}</div></div>`;
  return h;
}
/* a contract's extra rewards: blueprint pools (one item from each, by weight) and items */
const POOL_KIND = {WeaponPersonal: "FPS weapon", Char_Armor_Helmet: "Helmet", Char_Armor_Torso: "Core", Char_Armor_Arms: "Arms", Char_Armor_Legs: "Legs", Char_Armor_Backpack: "Backpack",
  Char_Clothing_Torso_0: "Clothing", Char_Clothing_Torso_1: "Clothing", Char_Clothing_Legs: "Clothing", Char_Clothing_Feet: "Clothing", WeaponGun: "Ship weapon",
  Cooler: "Cooler", PowerPlant: "Power plant", Shield: "Shield", QuantumDrive: "Quantum drive", Radar: "Radar", WeaponMining: "Mining head", MiningModifier: "Mining module", Gadget: "Mining gadget",
  TractorBeam: "Tractor beam", SalvageHead: "Salvage head", SalvageModifier: "Salvage module", FPS_Consumable: "Consumable", Cargo: "Cargo"};
function bpCount(c){ return (c.bp || []).reduce((n, [pi]) => n + (D.data.bpPools[pi]?.items.length || 0), 0); }
function rewardTags(c, key){
  let h = "";
  const n = bpCount(c);
  if (n) h += `<button class="tag good fx-bpt" data-fxbp="${esc(key)}" title="Show the blueprints">${n} blueprint${n > 1 ? "s" : ""} ${UI.open.has(key) ? "▴" : "▾"}</button>`;
  for (const [name, amt] of c.items || []) h += `<span class="tag">${esc(name)}${amt > 1 ? " ×" + fmtNum(amt) : ""}</span>`;
  return h;
}
function bpRows(c){
  return (c.bp || []).map(([pi, chance]) => {
    const p = D.data.bpPools[pi]; if (!p) return "";
    const one = p.items.length > 1, tot = p.items.reduce((s, x) => s + (+x[1] || 0), 0) || 1;
    return `<div class="fx-bp"><div class="fx-bph">${one ? "One of these" : "Blueprint"}${chance < 1 ? ` · ${fmtNum(chance * 100)}% chance` : ""}</div>
      <div class="fx-bpl">${p.items.map(([name, w, type]) => `<button class="fx-bpi" data-fxbpq="${esc(name)}" title="Open in Blueprints"><b>${esc(one || !p.name ? name : p.name)}</b>${POOL_KIND[type] ? `<span class="muted">${esc(POOL_KIND[type])}</span>` : ""}${one ? `<span class="muted num">${fmtNum(w / tot * 100, w / tot < 0.1 ? 1 : 0)}%</span>` : ""}</button>`).join("")}</div></div>`;
  }).join("");
}
/* rank needs beyond the faction's own ladder (5.0: a guild rank) */
function reqLine(c, fi){
  if (!c.req?.length) return "";
  return `<div class="fx-req">${c.req.map(([f, sid, name]) => `Needs <b>${esc(name)}</b>${f === fi ? "" : ` with ${esc(F()[f]?.name || "?")}`}`).join("<br>")}</div>`;
}
/* the reputation a contract pays on success: the faction's own ladders by name, other factions (a guild) by faction */
function gainText(c, fi){
  return (c.r || []).filter(r => r[3] === "Completed").sort((a, b) => (b[0] === fi) - (a[0] === fi)).map(r => `${r[2] > 0 ? "+" : ""}${fmtNum(r[2])} ${r[0] === fi ? esc(scopeLabel(r[1])) : `<span class="muted">${esc(F()[r[0]]?.name || "?")}</span>`}`).join("<br>") || (c.calc?.length ? `<span class="muted">varies</span>` : "");
}
function okFor(sid, c, rep, fi){
  if (fi != null && c.f !== fi){ // a guild's ladder: what the contract asks of the guild rank
    const lo = Math.max(-Infinity, ...(c.req || []).filter(([f, s]) => f === fi && s === sid).map(x => +x[3]));
    return rep >= lo;
  }
  const lo = rankById(sid, c.min)?.min ?? -Infinity;
  const hiR = rankById(sid, c.max), rs = SC(sid)?.ranks || [];
  const hi = hiR ? (rs[rs.indexOf(hiR) + 1]?.min ?? Infinity) : Infinity;
  return rep >= lo && rep < hi;
}
/* where a contract runs: the planets or systems its MissionLocality lists (5.0 game data); RegionA–D are parts of Pyro */
function locName(l){
  if (!l) return "";
  return D.data?.locs?.[l] || l.replace(/([a-z])([A-Z])/g, "$1 $2");
}

/* ---------------- contracts from Game.log ---------------- */
const OUT = {Complete:"Completed", Completed:"Completed", Failed:"Failed", Abandoned:"Abandoned", Withdrawn:"Withdrawn"};
function matchTitle(title){
  if (!D.idx) return [];
  const t = String(title || "").trim(), hits = [...(D.idx.exact.get(t.toLowerCase()) || [])];
  if (!hits.length) for (const [re, e] of D.idx.pats) if (re.test(t)) hits.push(e);
  return hits;
}
/* every contract the log reports as finished, with the reputation it's worth */
function suggestions(){
  const list = GL.state?.contracts || [];
  cfg.credited = cfg.credited || {};
  const out = [];
  for (const c of list){
    const outcome = OUT[c.state]; if (!outcome || outcome === "InProgress") continue;
    const key = c.id + "|" + outcome;
    const hits = matchTitle(c.title);
    const sets = new Map();
    for (const h of hits){
      const r = (h.r || []).filter(x => x[3] === outcome).map(x => [x[0], x[1], x[2]]);
      if (r.length) sets.set(JSON.stringify(r), r);
    }
    const options = [...sets.values()];
    const calc = hits.flatMap(h => h.calc || []);
    out.push({key, c, outcome, options, calc, done: !!cfg.credited[key], certain: options.length === 1});
  }
  return out.reverse();
}
function credit(key, rewards, title, src){
  cfg.credited = cfg.credited || {}; cfg.history = cfg.history || [];
  if (cfg.credited[key]) return;
  for (const [fi, sid, amt] of rewards){
    const f = F()[fi]; if (!f) continue;
    const cur = repOf(f.id, sid) ?? (SC(sid)?.ranks?.find(r => r.min >= 0)?.min ?? 0);
    setRep(f.id, sid, cur + amt);
    cfg.history.unshift({at: Date.now(), f: f.id, s: sid, amt, title, src, key});
  }
  cfg.credited[key] = Date.now();
  const keys = Object.keys(cfg.credited); if (keys.length > 600) for (const k of keys.slice(0, keys.length - 600)) delete cfg.credited[k];
  cfg.history = cfg.history.slice(0, 300);
  App.saveSettings();
}
function undo(i){
  const h = cfg.history?.[i]; if (!h) return;
  const cur = repOf(h.f, h.s); if (cur != null) setRep(h.f, h.s, cur - h.amt);
  cfg.history.splice(i, 1);
  if (h.key && !cfg.history.some(x => x.key === h.key)) delete cfg.credited[h.key];
  App.saveSettings();
}
function autoCredit(){
  if (!cfg.auto || App.popped || !D.idx) return;
  let n = 0;
  for (const s of suggestions()) if (!s.done && s.certain){ credit(s.key, s.options[0], s.c.title, "Game.log"); n++; }
  if (n){ App.toast(`Added reputation from ${n} finished contract${n > 1 ? "s" : ""}`); rr(); }
}
async function pollLog(){
  try { GL.state = (await App.api("/api/gamelog")).state; GL.err = ""; }
  catch(e){ GL.err = e.message; }
  autoCredit();
  if (here() && UI.view === "log") rr();
}
async function startLog(){
  if (!App.desktop || GL.timer) return;
  try { await App.api("/api/gamelog", {json:{enabled:true, user:"factions"}}); } catch(e){ GL.err = e.message; }
  await load();
  pollLog();
  GL.timer = setInterval(pollLog, 5000);
}
function viewLog(){
  const g = guard(); if (g) return head("Factions", "Contract log") + g;
  const ss = suggestions();
  const fopts = F().filter(f => scopesOf(f).length).sort((a, b) => a.name.localeCompare(b.name));
  const fsel = UI.addF && F().find(f => f.id === UI.addF);
  let h = head("Factions", "Contract log")
    + `<div class="toolbar"><label class="opt-chk"><input type="checkbox" class="chk" data-fxauto ${cfg.auto ? "checked" : ""}> Add reputation automatically when the contract is certain</label><div class="sp"></div>${GL.err ? `<span class="tag bad">${esc(GL.err)}</span>` : `<span class="tag good">Reading Game.log</span>`}</div>`;
  h += `<div class="panel mt"><div class="panel-title">This game session</div>`;
  if (!ss.length) h += `<p class="muted">No finished contracts in this session's Game.log yet. They show up here as soon as the game reports them.</p>`;
  else h += `<div class="fx-loglist">${ss.map(s => {
    const opts = s.options.map((o, i) => `<button class="btn sm ${s.done ? "ghost" : ""}" data-fxcredit="${esc(s.key)}" data-opt="${i}" ${s.done ? "disabled" : ""}>${o.map(([fi, sid, amt]) => `${amt > 0 ? "+" : ""}${fmtNum(amt)} ${esc(scopeLabel(sid))} · ${esc(F()[fi]?.name || "?")}`).join(" & ")}</button>`).join("");
    const none = !s.options.length ? `<span class="muted">${s.calc.length ? `Reputation is worked out in game for ${esc(F()[s.calc[0][0]]?.name || "this faction")}. Add the amount mobiGlas showed below.` : "No reputation listed for this contract in the game files."}</span>` : "";
    return `<div class="fx-li ${s.done ? "done" : ""}"><span class="tag ${s.outcome === "Completed" ? "good" : "bad"}">${esc(s.outcome)}</span><b>${esc(s.c.title)}</b><span class="muted">${new Date(s.c.at).toLocaleTimeString()}</span><div class="fx-lo">${s.done ? `<span class="tag good">Added</span>` : ""}${opts}${none}</div></div>`;
  }).join("")}</div>`;
  h += `</div><div class="panel mt"><div class="panel-title">Add reputation by hand</div><div class="fx-add">
    <select class="inp" data-fxaddf><option value="">Faction…</option>${fopts.map(f => `<option value="${esc(f.id)}" ${UI.addF === f.id ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select>
    <select class="inp" data-fxadds ${fsel ? "" : "disabled"}>${fsel ? scopesOf(fsel).map(s => `<option value="${esc(s)}" ${UI.addS === s ? "selected" : ""}>${esc(scopeLabel(s))}</option>`).join("") : "<option>Career…</option>"}</select>
    <input class="inp num" type="number" placeholder="+ / − amount" value="${esc(UI.addAmt)}" data-fxadda data-fkey="fxadda">
    <button class="btn" data-fxaddgo ${fsel ? "" : "disabled"}>Add</button></div></div>`;
  const hist = cfg.history || [];
  if (hist.length) h += `<div class="panel mt"><div class="panel-title">History</div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>When</th><th>Faction</th><th>Career</th><th class="num">Change</th><th>From</th><th></th></tr></thead><tbody>${hist.slice(0, 60).map((x, i) => {
    const f = F().find(z => z.id === x.f);
    return `<tr><td>${esc(timeAgo(x.at))}</td><td>${esc(f?.name || x.f)}</td><td>${esc(scopeLabel(x.s))}</td><td class="num ${x.amt < 0 ? "bad" : "good"}">${x.amt > 0 ? "+" : ""}${fmtNum(x.amt)}</td><td class="muted">${esc(x.title || x.src || "")}</td><td><button class="linkish" data-fxundo="${i}">Undo</button></td></tr>`;
  }).join("")}</tbody></table></div></div>`;
  return h;
}
function aboutPanel(){
  const d = D.data;
  return `<div class="panel"><div class="panel-title">Factions and reputation</div><p class="hint">Factions, careers, ranks, perks and contract reputation come from your game files, cached per game build${d ? `: ${F().length} factions, ${Object.keys(d.scopes || {}).length} careers, ${fmtNum((d.contracts || []).length)} career contracts and ${fmtNum((d.missions || []).length)} missions with reputation` : ""}.</p>
    <p class="hint">The 5.0 contract boards come from the same files: guilds and their factions, which board posts each contract, the rank it needs and its rewards${d?.guilds ? `: ${d.guilds.length} guilds, ${fmtNum((d.contracts || []).filter(c => c.bp?.length).length)} contracts with blueprint rewards and ${fmtNum((d.personal || []).length)} Personal Contracts` : ""}.</p>
    <p class="hint">A new patch is read the first time this page opens. If your game files can't be read, the built-in 5.0 copy shows instead, labeled.</p>
    <p class="hint">Faction logos and rank icons are the game's own artwork, read from your game files the same way.</p>
    <p class="hint">Game.log doesn't say your standing, so set it once per career. Finished contracts are then matched by title and added. Some bounties and combat contracts work out their reputation on the fly: type those in.</p></div>`;
}
function viewAbout(){ return head("Factions", "Data Source") + aboutPanel(); }

/* ---------------- events ---------------- */
/* Factions now live inside Missions (Missions › Factions); the feature is still registered for routing and the Wikelo standing lookup */
const here = () => App.cur?.id === "factions" || (App.cur?.id === "missions" && App.byId.missions?.ui.view === "fx");
function rr(){ if (here()) App.render(); }
function onClick(e){
  const t = e.target;
  const o = t.closest("[data-fxopen]"); if (o){ UI.view = "faction"; UI.id = o.dataset.fxopen; App.render(); App.main.scrollTop = 0; App.pushHistory(); return; }
  const tr = t.closest("[data-fxtrack]"); if (tr){
    const id = tr.dataset.fxtrack, on = tracked().includes(id);
    cfg.tracked = (cfg.tracked || []).filter(x => x !== id); cfg.untracked = (cfg.untracked || []).filter(x => x !== id);
    if (on) cfg.untracked.push(id); else cfg.tracked.push(id);
    App.saveSettings(); return rr();
  }
  const lw = t.closest("[data-fxlaw]"); if (lw){ UI.lawful = lw.dataset.fxlaw; return rr(); }
  const cf = t.closest("[data-fxcf]"); if (cf){ UI.cf = cf.dataset.fxcf; return rr(); }
  const bp = t.closest("[data-fxbp]"); if (bp){ const k = bp.dataset.fxbp; UI.open.has(k) ? UI.open.delete(k) : UI.open.add(k); return rr(); }
  const bq = t.closest("[data-fxbpq]"); if (bq) return App.byId.blueprints?.searchFor(bq.dataset.fxbpq);
  const cr = t.closest("[data-fxcredit]"); if (cr){
    const s = suggestions().find(x => x.key === cr.dataset.fxcredit);
    if (s) credit(s.key, s.options[+cr.dataset.opt], s.c.title, "Game.log");
    return rr();
  }
  const un = t.closest("[data-fxundo]"); if (un){ undo(+un.dataset.fxundo); return rr(); }
  if (t.closest("[data-fxaddgo]")){
    const amt = Math.round(+UI.addAmt); if (!UI.addF || !UI.addS || !amt) return App.toast("Pick a faction, a career and an amount.", true);
    const fi = F().findIndex(f => f.id === UI.addF);
    credit("hand|" + Date.now(), [[fi, UI.addS, amt]], "Added by hand", "hand");
    UI.addAmt = ""; return rr();
  }
}
function onChange(e){
  const t = e.target;
  if (t.dataset.fxrank !== undefined){ const [fid, sid] = t.dataset.fxrank.split("|"); if (t.value !== "") setRep(fid, sid, +t.value); return rr(); }
  if (t.dataset.fxrep !== undefined){ const [fid, sid] = t.dataset.fxrep.split("|"); setRep(fid, sid, t.value === "" ? null : +t.value); return rr(); }
  if (t.dataset.fxauto !== undefined){ cfg.auto = t.checked; App.saveSettings(); autoCredit(); return rr(); }
  if (t.dataset.fxaddf !== undefined){ UI.addF = t.value; const f = F().find(x => x.id === t.value); UI.addS = f ? scopesOf(f)[0] : ""; return rr(); }
  if (t.dataset.fxadds !== undefined){ UI.addS = t.value; return; }
}
function onInput(e){
  const t = e.target;
  if (t.dataset.fxq !== undefined){ UI.q = t.value; return rr(); }
  if (t.dataset.fxadda !== undefined){ UI.addAmt = t.value; return; }
}

/* other features ask for a standing (e.g. the Wikelo Tracker's reputation filter) */
function standing(nameOrId, scopeId){
  const f = F().find(x => x.id === nameOrId || x.name.toLowerCase() === String(nameOrId).toLowerCase());
  if (!f) return null;
  const rep = repOf(f.id, scopeId); if (rep == null) return null;
  const {cur} = rankAt(scopeId, rep);
  return {rep, rank: rankName(cur, scopeId), min: cur.min};
}

/* Blueprints (KinaImma 12-19): the 5.0 contracts whose blueprint rewards include an item, from the game files.
   null while the data loads; [] when none. Each: {t: title, f: faction id, fn: faction name, chance: 0..1, board} */
function bpContracts(item){
  load(); const d = D.data; if (!d) return D.err ? [] : null;
  const want = String(item || "").trim().toLowerCase(); if (!want) return [];
  const pools = new Map();
  (d.bpPools || []).forEach((p, pi) => { const tot = p.items.reduce((n, x) => n + (+x[1] || 0), 0) || 1, hit = p.items.find(x => String(x[0]).toLowerCase() === want);
    if (hit) pools.set(pi, p.items.length > 1 ? (+hit[1] || 0) / tot : 1); });
  if (!pools.size) return [];
  const out = [], seen = new Set();
  for (const c of d.contracts || []) for (const [pi, chance] of c.bp || []) if (pools.has(pi)){
    const f = F()[c.f], key = c.t + "|" + c.f; if (seen.has(key)) continue; seen.add(key);
    out.push({t: String(c.t || "").replace(/~mission\([^)]*\)/g, "…"), f: f?.id || "", fn: f?.name || "", chance: (chance ?? 1) * pools.get(pi), board: c.b ? LB(c.b) : "mobiGlas"}); }
  return out.sort((a, b) => b.chance - a.chance || a.t.localeCompare(b.t));
}
App.register({
  bpContracts, openFaction: id => { App.switchTo("factions"); UI.view = "faction"; UI.id = id; App.render(); App.pushHistory?.(); },
  id: "factions", hidden: true, name: "Factions", tagline: "Reputation & ranks", icon: "⚑", theme: "factions", rgb: "122,150,255",
  desc: "Your standing with every faction, their career ladders, what each rank unlocks, and reputation from contracts you finish.",
  ui: UI,
  init(){
    cfg = App.sec("factions");
    if (cfg.auto == null) cfg.auto = true;
    if (App.desktop && !App.popped) setTimeout(startLog, 1500); // follow finished contracts in the background
  },
  nav: () => [["Reputation"], ["mine","★","My standings", D.data ? tracked().length : ""], ["all","☰","All factions", D.data ? F().filter((f, i) => f.name && (realInfo(f.info?.description) || f.missions || isGuild(i))).length : ""],
    ["boards","▤","Contract boards", D.data?.guilds?.length || ""],
    ["log","⌁","Contract log", (() => { const n = suggestions().filter(s => !s.done && s.options.length).length; return n || ""; })()], ["About"], ["about","ⓘ","About the data"]],
  current: () => UI.view === "faction" && UI.id ? "faction:" + UI.id : UI.view,
  onNav: key => { if (key.startsWith("faction:")){ UI.view = "faction"; UI.id = key.slice(8); } else UI.view = key; },
  aboutPanel: () => { load(); return aboutPanel(); },
  render: () => { load(); return ({mine: viewMine, all: viewAll, boards: viewBoards, faction: viewFaction, log: viewLog, about: viewAbout}[UI.view] || viewMine)(); },
  prefetch: () => load(),
  enter: () => { load(); if (App.popped) startLog(); },
  onClick, onChange, onInput,
  onSync: type => { if (type === "settings"){ cfg = App.sec("factions"); } },
  focusSearch: () => { if (UI.view !== "all"){ UI.view = "all"; App.render(); } setTimeout(() => $("#searchBox")?.focus(), 0); },
  standing,
  sideFoot: () => (builtIn() ? "BUILT-IN " + builtInPatch() : "GAME FILES · " + (D.data?.build || "…")) + "<br>GAME.LOG FOR CONTRACTS",
});
})();

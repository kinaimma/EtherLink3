"use strict";
/* About: credits, sources and the feature list. A custom build (see
   build-custom.ps1) can bake the credits art into the exe; then it can't be
   replaced from the app. */
(() => {
const UI = {view:"credits"};
const BUILD = window.EL_BUILD || {};
const BAKED = !!BUILD.art;
/* custom builds can place the credits box: right / top / width in % of the art */
function boxStyle(){ const b = BUILD.box || {}; return [b.right != null && `--box-r:${+b.right}%`, b.top != null && `--box-t:${+b.top}%`, b.width != null && `--box-w:${+b.width}%`].filter(Boolean).join(";"); }

/* Original credits illustration: a floating island over a cloud sea at dusk. */
function cloudSeaScene(){
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  // A cloud layer whose bump pattern repeats every 1200 units, so it can drift seamlessly.
  function layer(y, minW, maxW, lift){
    const bumps = []; let x = 0;
    while (x < 1200){ let w = minW + rnd() * (maxW - minW); if (x + w > 1200 - minW * 0.6) w = 1200 - x; bumps.push(w); x += w; }
    let d = `M0 ${y}`; x = 0;
    for (let rep = 0; rep < 2; rep++) for (const w of bumps){ const r = w / 2 * lift; d += ` A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${(x + w).toFixed(1)} ${y}`; x += w; }
    return d + ` L2400 360 L0 360 Z`;
  }
  let stars = "";
  for (let i = 0; i < 70; i++){ const sx = rnd() * 1200, sy = rnd() * 150, r = rnd() * 1.3 + 0.3; stars += `<circle cx="${sx.toFixed(0)}" cy="${sy.toFixed(0)}" r="${r.toFixed(2)}" fill="#fff" opacity="${(0.25 + rnd() * 0.6).toFixed(2)}" ${i % 5 === 0 ? `class="cs-twinkle" style="animation-delay:${(rnd() * 4).toFixed(1)}s"` : ""}/>`; }
  const clouds = [
    {y:250, a:"#8a5d8f", b:"#4b2e63", min:60, max:130, lift:1.05, dur:150, op:.9},
    {y:272, a:"#d98b6f", b:"#6f3f6a", min:80, max:170, lift:1.0, dur:105, op:.95},
    {y:298, a:"#f4b183", b:"#8d4f6e", min:90, max:200, lift:1.0, dur:70, op:1},
    {y:326, a:"#ffd4a3", b:"#b0607a", min:110, max:240, lift:.95, dur:48, op:1},
  ];
  return `<div class="cloudsea">
  <svg viewBox="0 0 1200 360" preserveAspectRatio="xMidYMid slice" role="img" aria-label="A floating island above a sea of clouds at dusk">
    <defs>
      <linearGradient id="csSky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#090c26"/><stop offset=".38" stop-color="#2b1c52"/><stop offset=".62" stop-color="#7a3b6b"/><stop offset=".8" stop-color="#e07a55"/><stop offset="1" stop-color="#ffc58a"/>
      </linearGradient>
      <radialGradient id="csGlow" cx=".28" cy=".72" r=".55"><stop offset="0" stop-color="#ffd59a" stop-opacity=".85"/><stop offset=".35" stop-color="#ff9b5e" stop-opacity=".35"/><stop offset="1" stop-color="#ff9b5e" stop-opacity="0"/></radialGradient>
      <radialGradient id="csSun" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff6dc"/><stop offset=".6" stop-color="#ffd08a"/><stop offset="1" stop-color="#ff9a52"/></radialGradient>
      <linearGradient id="csPlanet" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9fb7ff"/><stop offset=".5" stop-color="#6a6fc4"/><stop offset="1" stop-color="#2a2462"/></linearGradient>
      <linearGradient id="csRock" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a3f5e"/><stop offset=".55" stop-color="#2e2140"/><stop offset="1" stop-color="#1a1428"/></linearGradient>
      <linearGradient id="csGrass" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f0a46e"/><stop offset=".35" stop-color="#5f8f62"/><stop offset="1" stop-color="#2f5a4c"/></linearGradient>
      <linearGradient id="csFall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e8f4ff" stop-opacity=".9"/><stop offset="1" stop-color="#e8f4ff" stop-opacity="0"/></linearGradient>
      <linearGradient id="csTrail" x1="1" y1="0" x2="0" y2="0"><stop offset="0" stop-color="#ffe3b0" stop-opacity=".9"/><stop offset="1" stop-color="#ffe3b0" stop-opacity="0"/></linearGradient>
      ${clouds.map((c, i) => `<linearGradient id="csC${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.a}"/><stop offset="1" stop-color="${c.b}"/></linearGradient>`).join("")}
    </defs>
    <g transform="translate(1200 0) scale(-1 1)"><rect width="1200" height="360" fill="url(#csSky)"/>
    <g>${stars}</g>
    <g opacity=".85" transform="translate(1010 78)">
      <ellipse rx="118" ry="18" fill="none" stroke="#cdbdf5" stroke-opacity=".35" stroke-width="3" transform="rotate(-16)"/>
      <circle r="54" fill="url(#csPlanet)"/>
      <path d="M-54 0a54 54 0 0 0 108 0" fill="#1b1640" opacity=".35"/>
      <path d="M-118 0a118 18 0 0 0 236 0" transform="rotate(-16)" fill="none" stroke="#e4d8ff" stroke-opacity=".55" stroke-width="3"/>
    </g>
    <rect width="1200" height="360" fill="url(#csGlow)"/>
    <circle cx="336" cy="228" r="44" fill="url(#csSun)"/>
    <g class="cs-ship"><path d="M0 0 L-150 6 L0 4 Z" fill="url(#csTrail)"/><path d="M0 -3 L14 1 L0 5 L3 1 Z" fill="#1d1630"/><circle cx="1" cy="1" r="1.6" fill="#ffd9a0"/></g>
    <g fill="#3a2650" opacity=".75"><path d="M120 214 q22 -10 44 0 l-14 16 q-8 10 -16 0z"/><path d="M640 226 q16 -7 32 0 l-10 11 q-6 7 -12 0z"/></g>
    ${clouds.slice(0, 2).map((c, i) => `<g class="cs-drift" style="animation-duration:${c.dur}s"><path d="${layer(c.y, c.min, c.max, c.lift)}" fill="url(#csC${i})" opacity="${c.op}"/></g>`).join("")}
    <g transform="translate(880 0)">
      <rect x="54" y="160" width="5" height="120" fill="url(#csFall)" class="cs-fall"/>
      <path d="M-70 150 Q-60 140 -40 142 L40 140 Q66 140 74 152 L60 168 L44 196 L30 214 L14 236 L0 262 L-12 234 L-30 212 L-46 190 L-60 170 Z" fill="url(#csRock)"/>
      <path d="M-46 190 L-30 212 L-20 200 Z M30 214 L14 236 L22 214 Z" fill="#140f20" opacity=".6"/>
      <path d="M-72 150 Q-60 136 -40 138 L40 136 Q68 136 76 150 Q40 156 0 154 Q-40 156 -72 150 Z" fill="url(#csGrass)"/>
      <rect x="-24" y="112" width="4" height="30" fill="#2a1d24"/>
      <circle cx="-22" cy="104" r="16" fill="#2f5a4c"/><circle cx="-34" cy="112" r="11" fill="#294f43"/><circle cx="-10" cy="112" r="12" fill="#335f50"/>
      <circle cx="-30" cy="100" r="7" fill="#f0a46e" opacity=".55"/>
      <rect x="22" y="128" width="12" height="12" fill="#3b2b3f"/><path d="M20 128 L28 120 L36 128 Z" fill="#4a3550"/><rect x="26" y="132" width="3" height="4" fill="#ffd28e"/>
    </g>
    ${clouds.slice(2).map((c, i) => `<g class="cs-drift" style="animation-duration:${c.dur}s"><path d="${layer(c.y, c.min, c.max, c.lift)}" fill="url(#csC${i + 2})" opacity="${c.op}"/></g>`).join("")}
  </g></svg>
</div>`;
}
/* ---------- credits: the user's own picture or video, with a see-through box on its right side ---------- */
const ART = {info:null, loading:false, uploading:false};
async function loadArtInfo(){
  if (!App.desktop || ART.loading) return;
  ART.loading = true;
  try { ART.info = await App.api("/api/credits-art?info=1"); } catch(e){ ART.info = {present:false}; }
  ART.loading = false;
  if (App.cur?.id === "systems" && UI.view === "about") App.render();
}
function creditsBox(){
  const v = App.info?.version || "dev";
  return `<div class="ch-box">
    <div class="ch-by">Created by</div><div class="ch-name">KinaImma</div><div class="ch-o7">SC · ETHER LINK · o7</div>
    <div class="ch-sep"></div>
    <div class="ch-h">Sources</div>
    <div class="ch-src">
      <span>Wikelo</span><a href="https://starcitizen.tools/Wikelo">Star Citizen Wiki</a>
      <span>Mining</span><a href="https://scminer.rocks/data/ore-by-location">SCMiner</a>
      <span>Items · Missions</span><a href="https://api.star-citizen.wiki/developers">Star Citizen Wiki API</a>
      <span>Markets</span><a href="https://uexcorp.space/">UEX Corp</a>
      <span>Radio</span><a href="https://www.hcnradio.com/" title="Fan-made network by HLN Corp">hcnradio.com</a>
      <span>Telemetry</span><a href="https://github.com/SpartanWolf723/sc-telemetry-api">sc-telemetry-api</a>
      <span>FPS DPS</span><a href="https://citizen-starter-guide.com/star-citizen-fps-weapon-dps-calculator/" title="Method and reload timing">Citizen Starter Guide</a>
      <span>Signature reader</span><a href="https://github.com/loggood22/sc-signature" title="Auto scan: the HUD reader and its digit data (MIT)">sc-signature</a>
      <span>HUD space picture</span><a href="https://images.nasa.gov/details/PIA26385" title="NEOWISE's last image: NASA/JPL-Caltech/IPAC/UCLA">NASA/JPL-Caltech</a>
    </div>
    <div class="ch-h">Thanks</div>
    <div class="ch-src"><span>On foot model</span><b title="For sharing Spooner Systems' on foot model files and attach points">CitizenSpooner</b></div>
    <div class="ch-ver">v${esc(v)} · Alpha ${esc(document.getElementById("verTag")?.textContent || "5.0")}</div>
  </div>`;
}
function creditsHero(){
  const a = BAKED ? {present: true, video: !!BUILD.video} : ART.info;
  if (a?.present){
    const src = BAKED ? BUILD.art : "/api/credits-art?t=" + encodeURIComponent(App.token) + "&v=" + a.v;
    const media = cls => a.video ? `<video class="${cls}" src="${src}" autoplay muted loop playsinline disablepictureinpicture></video>` : `<img class="${cls}" src="${src}" alt="">`;
    return `<div class="ch-hero art" style="${boxStyle()}"><div class="ch-amb">${media("")}</div><div class="ch-stage">${media("ch-media")}${creditsBox()}</div></div>`;
  }
  return `<div class="ch-hero scene">${cloudSeaScene()}${creditsBox()}</div>`;
}
function artControls(){
  if (!App.desktop || BAKED) return "";
  const a = ART.info;
  return `<div class="ch-ctl"><input type="file" accept="video/mp4,video/webm,image/png,image/jpeg,image/gif,image/webp" data-art-file hidden>
    <button class="btn ghost sm" data-act="pickArt" ${ART.uploading ? "disabled" : ""}>${ART.uploading ? "Saving…" : a?.present ? "Change credits art" : "Use my own credits art"}</button>
    ${a?.present ? `<button class="btn ghost sm" data-act="removeArt">Back to the cloud sea</button><span class="muted">${esc(a.file)} · next to the app</span>` : `<span class="muted">Your picture or video (MP4, WebM, GIF, PNG, JPG). It's saved next to the app as credits-art.</span>`}</div>`;
}
async function uploadArt(file){
  ART.uploading = true; App.render();
  try {
    await App.api("/api/credits-art?name=" + encodeURIComponent(file.name), {method:"POST", body:file, headers:{"Content-Type": file.type || "application/octet-stream"}});
    App.toast("Credits art saved");
  } catch(e){ App.toast(e.message, true); }
  ART.uploading = false; ART.info = null; await loadArtInfo(); App.render();
}
function viewCredits(){
  if (!ART.info && App.desktop && !BAKED) loadArtInfo();
  return UIx.head("About", "Credits") + `<div class="panel"><div class="panel-title">Credits & sources</div>
    ${creditsHero()}${artControls()}
    <p class="hint">SC · Ether Link is a fan-made tool and isn't affiliated with Cloud Imperium Games or Roberts Space Industries. Star Citizen® is a trademark of Cloud Imperium Rights LLC.</p></div>`;
}
/* size the art stage to the media's own shape so the box sits on its right side */
function fitCredits(){
  const m = document.querySelector(".ch-media"); if (!m) return;
  const set = () => { const w = m.videoWidth || m.naturalWidth, h = m.videoHeight || m.naturalHeight; if (w && h) m.parentElement.style.setProperty("--ar", w / h); };
  set(); m.addEventListener(m.tagName === "VIDEO" ? "loadedmetadata" : "load", set, {once:true});
  if (m.tagName === "VIDEO" && matchMedia("(prefers-reduced-motion: reduce)").matches) document.querySelectorAll(".ch-hero video").forEach(v => v.pause());
}
function viewFeatures(){
  return UIx.head("About", "Features") + `<div class="panel"><div class="panel-title">Everything in Ether Link</div>
    <div class="ab-feats">${App.features.filter(f => f.id !== "about" && !f.hidden).map(f => `<button class="ab-feat" data-feature-go="${f.id}" style="--f-rgb:${f.rgb}"><span class="fi">${f.iconH}</span><span class="ab-ft"><b>${esc(f.name)}</b><small>${esc(f.tagline || "")}</small><span>${esc(f.desc)}</span></span></button>`).join("")}</div></div>
    <div class="panel mt"><div class="panel-title">Version</div><div class="kv"><b>App</b><span class="mono">SC · Ether Link ${esc(App.info?.version || "dev")}${BAKED ? " · custom build" : ""}</span><b>Game data</b><span class="mono">Alpha ${esc(document.getElementById("verTag")?.textContent || "5.0")}</span></div></div>`;
}
function onClick(e){
  const a = e.target.closest("[data-act]"); if (!a) return;
  if (a.dataset.act === "pickArt") document.querySelector("[data-art-file]")?.click();
  if (a.dataset.act === "removeArt") App.api("/api/credits-art", {method:"DELETE"}).then(() => { ART.info = null; loadArtInfo(); }).catch(err => App.toast(err.message, true));
}
function onChange(e){
  const t = e.target;
  if (t.dataset.artFile !== undefined){ const f = t.files?.[0]; t.value = ""; if (f) uploadArt(f); }
}
App.register({
  id: "about", name: "About", tagline: "Credits & sources", icon: "✧", theme: "about", rgb: "255,180,138",
  desc: "Credits, data sources and a tour of every feature.",
  ui: UI,
  nav: () => [["Ether Link"], ["credits","✧","Credits"], ["features","▦","Features"]],
  render: () => ({credits:viewCredits, features:viewFeatures}[UI.view] || viewCredits)(),
  after: () => fitCredits(),
  onClick, onChange,
  sideFoot: () => "CREATED BY KINAIMMA",
});
})();

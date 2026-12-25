/* Star Map 3D engine (three.js). Data: item/starmap.json.gz from SCUnpacked/m3d-proto/starmap_build.py (game object
   containers + StarMapObject records): bodies with real positions (km, game axes: x/y orbital plane, z up), radii,
   parents; places (stations, gateways, outposts) with lat/lon on their body when on the surface.
   Distances are compressed so a whole system fits: planets at true direction and distance (1 unit = 1 Gm), moons and
   stations pushed out from their planet on a log scale, bodies drawn larger than life. Labels are HTML on top. */
import * as THREE from "three";
import {OrbitControls} from "./OrbitControls.js";

const U = 1e6;                                     // km per scene unit
const SYS_COL = {stanton: 0x4fc3d9, pyro: 0xff7a3d, nyx: 0x46d6a2, terra: 0xe8c66a, magnus: 0x9a8cff};
const BODY_COL = {
  hurston: [0x8a6a4a, 0xb89670], arccorp: [0xb0562e, 0xe08a52], crusader: [0xc9b48a, 0xeee0bc], microtech: [0xbcd2e6, 0xf4fbff],
  arial: [0xa66a3a, 0xd99a5c], aberdeen: [0xb0a060, 0xddd090], magda: [0x6c7a8a, 0x9aa8b8], ita: [0x6e6252, 0xa09078],
  cellin: [0x8a8676, 0xb8b4a2], daymar: [0xa88a5c, 0xd4b88a], yela: [0xc6d6e6, 0xf2f8ff], lyria: [0x9ab8d0, 0xd0e6f6], wala: [0x8a6a80, 0xb898ae],
  calliope: [0x8aa0b4, 0xc4d6e6], clio: [0xa6c6d6, 0xe0f2fa], euterpe: [0xb6c6d0, 0xe8f2f8],
  bloom: [0x6a7a3a, 0xa0b06a], monox: [0x5a5a62, 0x8a8a94], terminus: [0x7a4a3a, 0xb07a62], "pyro i": [0x8a3a22, 0xd06a3a],
  "pyro iv": [0x6a5a4a, 0x9a8a72], "pyro v": [0xb06a3a, 0xe8a060], ignis: [0x9a4a2a, 0xd8784a], vatra: [0x7a5a4a, 0xae8a72],
  adir: [0x8a7a6a, 0xbaa892], fairo: [0x9a6a4a, 0xcc9a72], fuego: [0xa04a2a, 0xdc7a4a], vuur: [0x7a6050, 0xae9280],
  "nyx i": [0x3a5a5a, 0x6a9a90], "nyx ii": [0x4a6a5a, 0x7aa890], "nyx iii": [0x2a4a4a, 0x5a8a82],
};
/* the game's own star map globe textures (planet_tex.py → tex/planet.<code>.webp); Pyro's are built from each body's
   height map because the game's Pyro starmap materials all reuse Hurston's */
const TEX = {hurston: "stanton1", arial: "stanton1a", aberdeen: "stanton1b", magda: "stanton1c", ita: "stanton1d",
  crusader: "stanton2", cellin: "stanton2a", daymar: "stanton2b", yela: "stanton2c", arccorp: "stanton3", lyria: "stanton3a", wala: "stanton3b",
  microtech: "stanton4", calliope: "stanton4a", clio: "stanton4b", euterpe: "stanton4c",
  "pyro i": "pyro1", monox: "pyro2", bloom: "pyro3", "pyro iv": "pyro4", "pyro v": "pyro5", terminus: "pyro6",
  ignis: "pyro5a", vatra: "pyro5b", adir: "pyro5c", fairo: "pyro5d", fuego: "pyro5e", vuur: "pyro5f", delamar: "delamar", "nyx i": "nyx1"};
export const bodyCode = name => TEX[String(name || "").toLowerCase()] || "";
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const rng = seed => () => ((seed = Math.imul(seed ^ (seed >>> 15), 2246822507) ^ Math.imul(seed ^ (seed >>> 13), 3266489909)) >>> 0) / 4294967296;
const g2t = (x, y, z) => new THREE.Vector3(x, z, -y);       // game axes -> three (y up)

function bodyTexture(name, type){                        // procedural bands and blotches, seeded by name
  const key = name.toLowerCase(), r = rng(hash(key) || 1);
  const [a, b] = BODY_COL[key] || (type === "Moon" ? [0x7a7a80, 0xaeaeb6] : [0x6a7a8a, 0xa8b8c8]);
  const W = 256, H = 128, c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d");
  const col = (t) => { const A = new THREE.Color(a), B = new THREE.Color(b); return "#" + A.lerp(B, t).getHexString(); };
  g.fillStyle = col(.5); g.fillRect(0, 0, W, H);
  const gas = type === "Planet" && /crusader|pyro v/.test(key);
  for (let i = 0; i < (gas ? 40 : 14); i++){ const y = r() * H, h = 2 + r() * (gas ? 10 : 6); g.fillStyle = col(r()); g.globalAlpha = gas ? .55 : .25; g.fillRect(0, y, W, h); }
  if (!gas) for (let i = 0; i < 160; i++){ const x = r() * W, y = r() * H, s = 2 + r() * 14; g.globalAlpha = .18 + r() * .25; g.fillStyle = col(r());
    g.beginPath(); g.ellipse(x, y, s * 1.6, s, 0, 0, Math.PI * 2); g.fill(); if (x + s * 2 > W){ g.beginPath(); g.ellipse(x - W, y, s * 1.6, s, 0, 0, Math.PI * 2); g.fill(); } }
  if (/microtech|yela|clio|euterpe/.test(key)){ g.globalAlpha = .8; g.fillStyle = "#f6fbff"; g.fillRect(0, 0, W, 12); g.fillRect(0, H - 12, W, 12); }
  g.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; return t;
}
function glowTexture(inner = "rgba(255,255,255,1)", outer = "rgba(255,255,255,0)", noise = 0, seed = 1){
  const S = 256, c = document.createElement("canvas"); c.width = c.height = S; const g = c.getContext("2d");
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2); gr.addColorStop(0, inner); gr.addColorStop(.25, inner.replace(/[\d.]+\)$/, ".45)")); gr.addColorStop(1, outer);
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  if (noise){ const r = rng(seed); g.globalCompositeOperation = "lighter";
    for (let i = 0; i < noise; i++){ const a = r() * Math.PI * 2, d = r() * S * .32, x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d, s = 10 + r() * 40;
      const q = g.createRadialGradient(x, y, 0, x, y, s); q.addColorStop(0, inner.replace(/[\d.]+\)$/, (.10 + r() * .12).toFixed(2) + ")")); q.addColorStop(1, outer);
      g.fillStyle = q; g.fillRect(x - s, y - s, s * 2, s * 2); } }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const rgba = (hex, a) => { const c = new THREE.Color(hex); return `rgba(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)},${a})`; };

/* place icons (KinaImma, 2026-12-06: "scifi the icons… rather than boring dots"): a glyph per kind of place, drawn once
   per kind and colour on a small canvas, glowing like the hologram */
const ICONS = new Map();
function iconKind(p, surface, gate){
  if (gate) return "gate";
  const n = String(p.name || "");
  if (/^Asteroid/.test(p.type || "")) return "rock";
  if (p.type === "NavPoint") return "nav";
  if (/comm array/i.test(n)) return "comm";
  if (p.type === "Site") return "site";
  if (surface) return p.type === "LandingZone" || p.type === "Settlement" ? "city" : "outpost";
  if (p.type === "LandingZone") return "city";
  return "station";
}
function iconTex(kind, hex){
  const key = kind + hex; if (ICONS.has(key)) return ICONS.get(key);
  const S = 64, c = document.createElement("canvas"); c.width = c.height = S; const g = c.getContext("2d");
  const col = rgba(hex, 1); g.strokeStyle = g.fillStyle = col; g.lineWidth = 3.2; g.lineJoin = g.lineCap = "round";
  g.shadowColor = col; g.shadowBlur = 7; g.translate(S / 2, S / 2);
  const poly = (pts, fill) => { g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); fill ? g.fill() : g.stroke(); };
  switch (kind){
    case "site":      // a small named site (Nyx I): a ring with a dot
      g.lineWidth = 5; g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2); g.stroke(); g.beginPath(); g.arc(0, 0, 5, 0, Math.PI * 2); g.fill(); break;
    case "outpost":   // map pin: a diamond with a lit core
      poly([[0, -20], [14, -4], [0, 20], [-14, -4]]); g.beginPath(); g.arc(0, -4, 4.5, 0, Math.PI * 2); g.fill(); break;
    case "city":      // skyline: three towers on a base line
      g.beginPath(); g.moveTo(-20, 16); g.lineTo(20, 16); g.stroke();
      poly([[-15, 16], [-15, -2], [-8, -2], [-8, 16]]); poly([[-4, 16], [-4, -18], [4, -18], [4, 16]]); poly([[8, 16], [8, 4], [15, 4], [15, 16]]); break;
    case "station":   // ring station: a hexagon around a hub, docking spokes
      { const h = []; for (let i = 0; i < 6; i++){ const a = i / 6 * Math.PI * 2 + Math.PI / 6; h.push([Math.cos(a) * 19, Math.sin(a) * 19]); } poly(h); }
      g.beginPath(); g.arc(0, 0, 6, 0, Math.PI * 2); g.fill();
      for (let i = 0; i < 3; i++){ const a = i / 3 * Math.PI * 2 - Math.PI / 2; g.beginPath(); g.moveTo(Math.cos(a) * 7, Math.sin(a) * 7); g.lineTo(Math.cos(a) * 16, Math.sin(a) * 16); g.stroke(); } break;
    case "comm":      // relay: a dish on a mast with signal arcs
      g.beginPath(); g.moveTo(0, 20); g.lineTo(0, 0); g.stroke(); g.beginPath(); g.arc(0, 2, 11, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
      for (const r of [16, 22]){ g.beginPath(); g.arc(0, 2, r, Math.PI * 1.3, Math.PI * 1.7); g.stroke(); } break;
    case "gate":      // jump gate: a segmented ring
      for (let i = 0; i < 8; i++){ const a = i / 8 * Math.PI * 2; g.beginPath(); g.arc(0, 0, 19, a + .12, a + Math.PI / 4 - .12); g.stroke(); }
      g.beginPath(); g.arc(0, 0, 9, 0, Math.PI * 2); g.stroke(); break;
    case "rock":      // asteroid cluster: three rough stones
      for (const [x, y, r] of [[-8, 4, 9], [9, -6, 7], [7, 11, 5]]){ const pts = []; for (let i = 0; i < 7; i++){ const a = i / 7 * Math.PI * 2, k = .75 + ((i * 37) % 5) / 10; pts.push([x + Math.cos(a) * r * k, y + Math.sin(a) * r * k]); } poly(pts); } break;
    case "nav":       // nav point: a crosshair
      g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2); g.stroke();
      for (const [x, y] of [[0, -1], [1, 0], [0, 1], [-1, 0]]){ g.beginPath(); g.moveTo(x * 8, y * 8); g.lineTo(x * 21, y * 21); g.stroke(); } break;
    case "mate":      // a fleet member: a ship chevron
      poly([[0, -22], [17, 18], [0, 9], [-17, 18]]); g.globalAlpha = .35; poly([[0, -22], [17, 18], [0, 9], [-17, 18]], true); break;
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.userData.cached = true; ICONS.set(key, t); return t;
}

/* station holograms when zoomed in (KinaImma: "render the models of the stations… like CRU-L1 or HUR-L5 when zoomed
   in"): a light procedural model per kind, wireframe and glow, a few hundred lines each; the game's own station
   meshes are thousands of pieces, too heavy for a map that runs beside the game */
function stationModel(kind, hex){
  const grp = new THREE.Group(), mat = new THREE.LineBasicMaterial({color: hex, transparent: true, opacity: .85, depthWrite: false, blending: THREE.AdditiveBlending});
  const face = new THREE.MeshBasicMaterial({color: hex, transparent: true, opacity: .08, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide});
  const add = (geo, pos, rot) => { const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), mat), m = new THREE.Mesh(geo, face);
    for (const o of [e, m]){ if (pos) o.position.set(...pos); if (rot) o.rotation.set(...rot); grp.add(o); } };
  if (kind === "station"){                                  // rest stop: habitat ring, hub, spokes, docking arms
    add(new THREE.TorusGeometry(1, .09, 6, 28), null, [Math.PI / 2, 0, 0]);
    add(new THREE.CylinderGeometry(.22, .22, .9, 10));
    for (let i = 0; i < 4; i++){ const a = i / 4 * Math.PI * 2; add(new THREE.BoxGeometry(.85, .05, .05), [Math.cos(a) * .55, 0, Math.sin(a) * .55], [0, -a, 0]); }
    for (const y of [-.6, .6]) add(new THREE.CylinderGeometry(.08, .14, .35, 8), [0, y, 0]);
    for (let i = 0; i < 6; i++){ const a = i / 6 * Math.PI * 2 + .3; add(new THREE.BoxGeometry(.28, .06, .1), [Math.cos(a) * 1.18, 0, Math.sin(a) * 1.18], [0, -a, 0]); }
  } else if (kind === "comm"){                              // comm array: mast, dish, solar wings
    add(new THREE.CylinderGeometry(.05, .05, 1.6, 6));
    add(new THREE.ConeGeometry(.55, .25, 16, 1, true), [0, .85, 0], [Math.PI, 0, 0]);
    for (const x of [-.6, .6]) add(new THREE.BoxGeometry(.7, .02, .3), [x, -.2, 0]);
  } else if (kind === "gate"){                              // jump gate: a big segmented ring with clamps
    add(new THREE.TorusGeometry(1.2, .08, 6, 40));
    for (let i = 0; i < 8; i++){ const a = i / 8 * Math.PI * 2; add(new THREE.BoxGeometry(.18, .32, .3), [Math.cos(a) * 1.2, Math.sin(a) * 1.2, 0], [0, 0, a]); }
  } else if (kind === "rock"){                              // asteroid cluster
    const r = rng(hash(kind + hex)); for (let i = 0; i < 6; i++){ const ge = new THREE.IcosahedronGeometry(.18 + r() * .25, 0);
      const pa = ge.attributes.position; for (let k = 0; k < pa.count; k++) pa.setXYZ(k, pa.getX(k) * (.8 + r() * .4), pa.getY(k) * (.8 + r() * .4), pa.getZ(k) * (.8 + r() * .4));
      add(ge, [(r() - .5) * 1.6, (r() - .5) * .8, (r() - .5) * 1.6]); }
  } else return null;
  return grp;
}

/* a fleet member's ship as a small low-poly hologram (server: holo.go, mesh/holo.<ship>.m3d.gz, "EM3D") */
const HOLOS = new Map();
function loadHolo(url){
  if (!HOLOS.has(url)) HOLOS.set(url, fetch(url).then(r => r.ok ? r.arrayBuffer() : null).then(buf => {
    if (!buf) return null;
    const dv = new DataView(buf), nv = dv.getUint32(4, true), ni = dv.getUint32(8, true);
    const lo = [0, 1, 2].map(i => dv.getFloat32(12 + i * 4, true)), hi = [0, 1, 2].map(i => dv.getFloat32(24 + i * 4, true));
    const q = new Int16Array(buf, 36, nv * 3), p = new Float32Array(nv * 3);
    const ctr = lo.map((l, a) => (l + hi[a]) / 2), L = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    for (let i = 0; i < nv; i++){                           // game Z-up metres -> unit size, three's Y-up
      const v = [0, 1, 2].map(a => (lo[a] + (q[i * 3 + a] + 32768) / 65535 * (hi[a] - lo[a]) - ctr[a]) / L);
      p[i * 3] = v[0]; p[i * 3 + 1] = v[2]; p[i * 3 + 2] = -v[1];
    }
    const o = 36 + nv * 6 + nv * 4, idx = nv < 65536 ? new Uint16Array(buf.slice(o, o + ni * 2)) : new Uint32Array(buf.slice(o, o + ni * 4));
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(p, 3)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    return {geo: g, edges: new THREE.EdgesGeometry(g, 28)};
  }).catch(() => null));
  return HOLOS.get(url);
}

export function createStarmap(host, opts = {}){
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = "sm-canvas"; host.appendChild(renderer.domElement);
  const labels = document.createElement("div"); labels.className = "sm-labels"; host.appendChild(labels);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.001, 4000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = .08; controls.screenSpacePanning = false; controls.minDistance = .05; controls.maxDistance = 260; controls.zoomSpeed = 1.4;
  scene.add(new THREE.AmbientLight(0xffffff, .22));
  const sun = new THREE.PointLight(0xfff2dd, 3.2, 0, 0); scene.add(sun);
  { const r = rng(7), n = 2600, p = new Float32Array(n * 3), c = new Float32Array(n * 3);          // starfield
    for (let i = 0; i < n; i++){ const u = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - u * u), d = 1200 + r() * 600;
      p.set([Math.cos(a) * s * d, u * d, Math.sin(a) * s * d], i * 3); const w = .5 + r() * .5; c.set([w, w, w * (0.9 + r() * .2)], i * 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(p, 3)); g.setAttribute("color", new THREE.BufferAttribute(c, 3));
    scene.add(new THREE.Points(g, new THREE.PointsMaterial({size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: .8, depthWrite: false}))); }
  let world = new THREE.Group(); scene.add(world);
  const texLoader = new THREE.TextureLoader(), texCache = new Map();
  function globeTex(name){
    const code = bodyCode(name), url = code && opts.texUrl ? opts.texUrl(code) : null; if (!url) return null;
    if (!texCache.has(url)) texCache.set(url, new Promise(res => texLoader.load(url, t => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.userData.cached = true; res(t); }, undefined, () => res(null))));
    return texCache.get(url);
  }
  /* hologram projection: rim glow on every globe, a polar grid on the orbital plane and a slow sweep ring */
  const holoU = {uColor: {value: new THREE.Color(0x4fc3d9)}};
  const rimMat = new THREE.ShaderMaterial({uniforms: holoU, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 3.0); gl_FragColor = vec4(uColor, f * 0.9); }`});
  const holo = new THREE.Group(); scene.add(holo); let sweep = null;
  function holoGrid(R, tint){
    holo.clear(); holoU.uColor.value.set(tint);
    const pg = new THREE.PolarGridHelper(R, 24, 10, 128, tint, tint); pg.material.transparent = true; pg.material.opacity = .09; pg.material.depthWrite = false; holo.add(pg);
    for (const [k, op] of [[1, .4], [1.03, .14]]){ const m = new THREE.Mesh(new THREE.RingGeometry(R * k * .997, R * k, 256), new THREE.MeshBasicMaterial({color: tint, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false}));
      m.rotation.x = -Math.PI / 2; holo.add(m); }
    const tick = new THREE.Group();
    for (let i = 0; i < 72; i++){ const a = i / 72 * Math.PI * 2, l = i % 6 ? R * .012 : R * .03;
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(Math.cos(a) * R, 0, Math.sin(a) * R), new THREE.Vector3(Math.cos(a) * (R + l), 0, Math.sin(a) * (R + l))]);
      tick.add(new THREE.Line(g, new THREE.LineBasicMaterial({color: tint, transparent: true, opacity: .45, depthWrite: false}))); }
    holo.add(tick);
    sweep = new THREE.Mesh(new THREE.RingGeometry(.985, 1, 256), new THREE.MeshBasicMaterial({color: tint, transparent: true, opacity: .0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
    sweep.rotation.x = -Math.PI / 2; sweep.userData.R = R; holo.add(sweep);
  }
  /* the player: a pulsing marker on the place or body they're at, and a dashed line to a quantum target */
  const youGroup = new THREE.Group(); scene.add(youGroup); let you = null, youEl = null;
  const youDot = new THREE.Mesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({color: 0x7dff9a, depthTest: false, depthWrite: false, transparent: true}));
  const youRing = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.9, 48), new THREE.MeshBasicMaterial({color: 0x7dff9a, transparent: true, opacity: .8, side: THREE.DoubleSide, depthTest: false, depthWrite: false}));
  youDot.renderOrder = youRing.renderOrder = 20; youGroup.add(youDot, youRing); youGroup.visible = false;
  let S = null, sysKey = "", items = [], pickables = [], sel = null, route = null, loot = {bodies: new Set(), names: new Set()}, anim = null, focusBody = null;
  const routeGroup = new THREE.Group(); scene.add(routeGroup);
  const selRing = new THREE.Mesh(new THREE.RingGeometry(1.32, 1.38, 96), new THREE.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false}));
  selRing.visible = false; scene.add(selRing);

  function clear(){
    world.traverse(o => { if (!o.userData.sharedGeo) o.geometry?.dispose?.(); if (o.material && o.material !== rimMat){ o.material.userData.gone = true;
      if (o.material.map && !o.material.map.userData.cached) o.material.map.dispose(); o.material.dispose?.(); } });
    scene.remove(world); world = new THREE.Group(); scene.add(world); labels.innerHTML = ""; items = []; pickables = [];
  }
  function label(it, text, cls){ const el = document.createElement("div"); el.className = "sm-lbl " + cls; el.textContent = text; el.dataset.k = it.key; labels.appendChild(el); it.el = el; }
  function orbit(center, radius, color, opacity){
    const pts = []; for (let i = 0; i <= 160; i++){ const a = i / 160 * Math.PI * 2; pts.push(new THREE.Vector3(center.x + Math.cos(a) * radius, center.y, center.z + Math.sin(a) * radius)); }
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color, transparent: true, opacity, depthWrite: false})); world.add(l); return l;
  }

  function setSystem(key, data){
    clear(); sysKey = key; S = data; sel = null; route = null; drawRoute(); focusBody = null; selRing.visible = false;
    const tint = SYS_COL[key] || 0x88aacc;
    // star
    const starR = 1.0, star = new THREE.Mesh(new THREE.SphereGeometry(starR, 48, 24), new THREE.MeshBasicMaterial({color: key === "pyro" ? 0xffb070 : key === "nyx" ? 0xd8fff0 : 0xfff4e0}));
    world.add(star);
    const sg = new THREE.Sprite(new THREE.SpriteMaterial({map: glowTexture(key === "pyro" ? "rgba(255,150,70,1)" : key === "nyx" ? "rgba(170,255,220,1)" : "rgba(255,236,200,1)", "rgba(0,0,0,0)"), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true}));
    sg.scale.setScalar(9); world.add(sg);
    const sIt = {key: "star", kind: "star", name: S.star.name, obj: star, pos: new THREE.Vector3(), r: starR, type: "Star"}; items.push(sIt); label(sIt, S.star.name, "star"); star.userData.it = sIt; pickables.push(star);
    // bodies: planets first, then moons around them
    const byId = {}, bodies = S.bodies.slice().sort((a, b) => (a.parent ? 1 : 0) - (b.parent ? 1 : 0));
    const moonsOf = {}; for (const b of bodies) if (b.parent) (moonsOf[b.parent] ||= []).push(b);
    /* moons: true direction from their planet, distance compressed (log). Moons that would overlap (Clio and Euterpe sit
       almost in line from microTech) are nudged apart around the planet until a moon's width separates them. */
    const layouts = {};
    function moonLayout(P){
      if (layouts[P.id]) return layouts[P.id];
      const out = {}, list = (moonsOf[P.id] || []).map(b => {
        const d = [b.pos[0] - P.b.pos[0], b.pos[1] - P.b.pos[1], b.pos[2] - P.b.pos[2]], dkm = Math.max(1e4, Math.hypot(...d));
        const dir = g2t(...d).normalize(), off = P.r + .12 + Math.max(0, Math.log10(dkm) - 4.2) * .5;
        return {b, off, a: Math.atan2(dir.z, dir.x), y: dir.y};
      });
      const need = (x, z) => (2 * .085 * 1.6) / Math.min(x.off, z.off);          // angle that keeps two moons a little apart
      for (let it = 0; it < 60; it++){
        let moved = false;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++){
          const A = list[i], B = list[j];
          if (Math.abs(A.off - B.off) > .2) continue;                              // on clearly different rings already
          let d = B.a - A.a; d = Math.atan2(Math.sin(d), Math.cos(d));
          const n = need(A, B); if (Math.abs(d) >= n) continue;
          const push = (n - Math.abs(d)) / 2 + .002, sgn = d >= 0 ? 1 : -1; A.a -= sgn * push; B.a += sgn * push; moved = true;
        }
        if (!moved) break;
      }
      for (const m of list){ const h = Math.sqrt(Math.max(0, 1 - m.y * m.y));
        out[m.b.id] = {off: m.off, pos: P.pos.clone().add(new THREE.Vector3(Math.cos(m.a) * h, m.y, Math.sin(m.a) * h).multiplyScalar(m.off))}; }
      return layouts[P.id] = out;
    }
    for (const b of bodies){
      const real = g2t(...b.pos.map(v => v / U)); let pos, r;
      if (!b.parent){ pos = real; r = b.r > 5000 ? .6 : b.type === "Planet" ? .3 : .16;
        if (key !== "nyx" || true) orbit(new THREE.Vector3(0, 0, 0), Math.hypot(pos.x, pos.z), tint, .22); }
      else { const P = byId[b.parent]; if (!P){ pos = real; r = .1; }
        else { const L = moonLayout(P); pos = L[b.id].pos; r = .085; orbit(P.pos, L[b.id].off, tint, .16); } }
      const mat = new THREE.MeshStandardMaterial({map: bodyTexture(b.name, b.type), roughness: .9, metalness: 0, emissive: 0xffffff, emissiveIntensity: .06});
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 64, 32), mat);
      m.position.copy(pos); m.rotation.y = (hash(b.name) % 628) / 100; world.add(m);
      globeTex(b.name)?.then(t => { if (!t || mat.userData.gone) return; mat.map?.dispose?.(); mat.map = t; mat.emissiveMap = t; mat.needsUpdate = true; });
      const rim = new THREE.Mesh(new THREE.SphereGeometry(r * 1.04, 48, 24), rimMat); rim.position.copy(pos); world.add(rim);
      const it = {key: "b:" + b.id, kind: "body", id: b.id, b, name: b.name, obj: m, pos, r, type: b.type, parent: b.parent};
      byId[b.id] = it; items.push(it); m.userData.it = it; pickables.push(m); label(it, b.name, b.type === "Planet" ? "planet" : "moon");
      if (b.rings){ const ring = new THREE.Mesh(new THREE.RingGeometry(r * 1.5, r * 2.3, 96), new THREE.MeshBasicMaterial({color: 0xd8d0c0, transparent: true, opacity: .35, side: THREE.DoubleSide, depthWrite: false}));
        ring.rotation.x = -Math.PI / 2 + .35; ring.position.copy(pos); world.add(ring); }
    }
    if ((S.star.rings || 0) > 0 || key === "stanton"){                       // Aaron Halo (Stanton), between Crusader and ArcCorp
      const r = rng(11), n = 3500, p = new Float32Array(n * 3);
      for (let i = 0; i < n; i++){ const a = r() * Math.PI * 2, d = 20.2 + (r() + r() - 1) * .55; p.set([Math.cos(a) * d, (r() - .5) * .12, Math.sin(a) * d], i * 3); }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(p, 3));
      world.add(new THREE.Points(g, new THREE.PointsMaterial({color: 0xa89f8c, size: 1.4, sizeAttenuation: false, transparent: true, opacity: .55, depthWrite: false})));
    }
    // places
    S.places.forEach((p, i) => {
      const host_ = p.body ? byId[p.body] : null; let pos, surface = false, normal = null;
      const gate = /gateway$/i.test(p.name);
      if (host_ && p.lat != null){ surface = true;
        const la = THREE.MathUtils.degToRad(p.lat), lo = THREE.MathUtils.degToRad(p.lon);
        normal = g2t(Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)).normalize();
        pos = host_.pos.clone().addScaledVector(normal, host_.r * 1.004); }
      else if (host_){ const d = g2t(p.pos[0] - host_.b.pos[0], p.pos[1] - host_.b.pos[1], p.pos[2] - host_.b.pos[2]);
        const dir = d.lengthSq() > 1e-9 ? d.normalize() : new THREE.Vector3(1, 0, 0); pos = host_.pos.clone().addScaledVector(dir, host_.r * 1.35 + .02); }
      else pos = g2t(...p.pos.map(v => v / U));
      const it = {key: "p:" + i, kind: "place", idx: i, p, name: p.name, pos, surface, normal, host: host_, type: p.type, gate, small: p.type === "Site"};
      if (gate){ const dest = (p.name.match(/^(\w+)/) || [])[1]?.toLowerCase(), c = SYS_COL[dest] || 0xffffff;
        const neb = new THREE.Sprite(new THREE.SpriteMaterial({map: glowTexture(rgba(c, 1), rgba(c, 0), 60, hash(p.name)), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .9}));
        neb.scale.setScalar(5.5); neb.position.copy(pos); world.add(neb); it.dest = dest; }
      const hex = gate ? 0xffffff : it.small ? 0xb9c7d2 : surface ? 0xffd27a : 0x9fe8ff, kind = iconKind(p, surface, gate);
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({map: iconTex(kind, hex), transparent: true, depthWrite: false}));
      dot.userData.sharedGeo = true;                         // three's sprites share one quad: never disposed
      dot.position.copy(pos); dot.userData.it = it; it.obj = dot; it.dot = true; it.icon = kind; it.hex = hex; world.add(dot); pickables.push(dot);
      items.push(it); label(it, p.name, gate ? "gate" : it.small ? "surf site" : surface ? "surf" : "orb");
    });
    let R0 = 10; for (const it of items) if (it.kind === "body" && !it.parent) R0 = Math.max(R0, it.pos.length());
    holoGrid(R0 * 1.12, tint);
    markLoot(); placeYou(); placeMates(); home();
  }
  function placeYou(){
    youEl?.remove(); youEl = null; youGroup.visible = false; youGroup.userData.line?.removeFromParent(); youGroup.userData.line = null;
    if (!you || you.sys !== sysKey) return;
    const it = itemOf(you.sel); if (!it) return;
    youGroup.visible = true; youGroup.userData.it = it;
    youEl = document.createElement("div"); youEl.className = "sm-lbl you"; youEl.innerHTML = `<b>YOU</b><span>${you.label ? String(you.label).replace(/[<>&]/g, "") : ""}</span>`; labels.appendChild(youEl);
    const q = you.qt && itemOf(you.qt);
    if (q && q !== it){ const g = new THREE.BufferGeometry().setFromPoints([it.pos, q.pos]);
      const l = new THREE.Line(g, new THREE.LineDashedMaterial({color: 0x7dff9a, dashSize: .2, gapSize: .14, transparent: true, opacity: .9, depthWrite: false})); l.computeLineDistances();
      scene.add(l); youGroup.userData.line = l; youGroup.userData.qt = q; }
  }
  /* fleet mates (KinaImma 12-19 21:12: "more prominent… click them for their status… their ship models… even in
     travel"): a marker per place (or per traveller), a name chip you can click, their ship as a hologram beside it; in
     quantum the marker rides the line to the target, as far along as the distance they have left says */
  const mates = new THREE.Group(); scene.add(mates); let mateList = [], shipModels = opts.shipModels !== false, mateK = new Map();
  const MATE_COL = {ok: 0x5fe3ff, warn: 0xffc04a, crit: 0xff5a4a, lost: 0x6c7a86};
  const mateDots = [];
  function placeMates(){
    mates.children.forEach(o => o.traverse(x => { if (!x.material) return; if (x.material.map && !x.material.map.userData?.cached) x.material.map.dispose(); x.material.dispose?.(); }));
    mates.clear(); mateDots.length = 0; labels.querySelectorAll(".sm-lbl.mate").forEach(e => e.remove());
    for (const it of items) it.mateAt = false;
    const groups = new Map();
    for (const m of mateList){ if (m.sys !== sysKey) continue; const it = itemOf(m.sel); if (!it) continue;
      const to = m.travel ? itemOf(m.travel.to) : null, key = to ? "t:" + m.id : it.key;     // travellers get a marker each
      if (!groups.has(key)) groups.set(key, {it, to, ms: []}); groups.get(key).ms.push(m); }
    const rootOf = it => { let b = it.kind === "place" ? it.host : it; while (b && b.parent){ const P = items.find(x => x.kind === "body" && x.id === b.parent); if (!P) break; b = P; } return b || it; };
    const perRoot = new Map(), esc = t => String(t).replace(/[<>&]/g, "");
    for (const [, g] of groups){
      const {it, to, ms} = g, root = rootOf(it), idx = to ? 0 : perRoot.get(root) || 0; if (!to) perRoot.set(root, idx + 1);
      const worst = ms.map(m => m.state).sort((a, b) => ["crit", "warn", "lost", "ok"].indexOf(a) - ["crit", "warn", "lost", "ok"].indexOf(b))[0] || "ok";
      const hex = MATE_COL[worst] ?? 0x5fe3ff;
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({map: glowTexture(rgba(hex, .55), rgba(hex, 0), 0, 7), blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true}));
      halo.renderOrder = 18; mates.add(halo);
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({map: iconTex("mate", hex), depthTest: false, depthWrite: false, transparent: true}));
      dot.renderOrder = 19; dot.userData = {it, to, halo, ids: ms.map(m => m.id), dy: idx * 44, travel: ms[0].travel || null}; mates.add(dot); mateDots.push(dot);
      // the name chip: who, then what they fly and where (or where they're headed); a click opens their status
      const el = document.createElement("div"); el.className = "sm-lbl mate st-" + worst + (to ? " qt" : "");
      const sub = to ? `→ ${esc(to.name)}` : esc(it.name), ship = ms.length === 1 && ms[0].shipName ? esc(ms[0].shipName) + " · " : "";
      el.innerHTML = `<b>${ms.map(m => `<a data-mate="${esc(m.id)}">${esc(m.name)}</a>`).join(", ")}</b><span>${ship}${sub}<i data-k></i></span>`;
      labels.appendChild(el); dot.userData.el = el;
      if (!to) it.mateAt = true;
      if (to){ const g2 = new THREE.BufferGeometry().setFromPoints([it.pos, to.pos]);
        const l = new THREE.Line(g2, new THREE.LineDashedMaterial({color: hex, dashSize: .16, gapSize: .1, transparent: true, opacity: .8, depthTest: false, depthWrite: false})); l.computeLineDistances(); l.renderOrder = 17; mates.add(l); }
      // the ship they're flying, as a hologram beside the marker (on by default; Show ships toggles it)
      const shipId = ms.find(m => m.ship)?.ship;
      if (shipModels && shipId && opts.m3url){
        const holo = new THREE.Group(); holo.renderOrder = 18; dot.userData.holo = holo; mates.add(holo);
        loadHolo(opts.m3url(`mesh/holo.${shipId}.m3d.gz`)).then(h => { if (!h || !holo.parent) return;
          const e = new THREE.LineSegments(h.edges, new THREE.LineBasicMaterial({color: hex, transparent: true, opacity: .6, depthTest: false, depthWrite: false}));
          const f = new THREE.Mesh(h.geo, new THREE.MeshBasicMaterial({color: new THREE.Color(hex).multiplyScalar(.35), transparent: true, opacity: .55, depthWrite: false}));
          e.userData.sharedGeo = f.userData.sharedGeo = true; e.renderOrder = f.renderOrder = 18; holo.add(f, e); dirtyNow(); });
      }
    }
  }
  function markLoot(){
    for (const it of items){
      const has = it.kind === "body" ? loot.bodies.has(it.name.toLowerCase()) : it.kind === "place" ? loot.names.has(it.name.toLowerCase()) : false;
      it.loot = has; it.el?.classList.toggle("loot", has);
    }
  }
  function home(){
    let R = 10; for (const it of items) if (it.kind === "body" && !it.parent) R = Math.max(R, it.pos.length());
    for (const it of items) if (it.gate) R = Math.max(R, it.pos.length());
    flyTo(new THREE.Vector3(0, 0, 0), R * 2.1, new THREE.Vector3(0, .62, .78)); focusBody = null;
  }
  function flyTo(target, dist, dir){
    const d0 = camera.position.clone().sub(controls.target), from = {t: controls.target.clone(), d: d0.length(), dir: d0.normalize()};
    const to = {t: target.clone(), d: dist, dir: (dir || from.dir).clone().normalize()};
    anim = {from, to, t0: performance.now(), dur: 750};
  }
  function itemOf(s){ if (!s) return null; return items.find(it => s.kind === "body" ? it.kind === "body" && it.id === s.id : s.kind === "place" ? it.kind === "place" && it.idx === s.idx : it.kind === "star"); }
  function select(s, fly = true){
    sel = s; const it = itemOf(s);
    for (const x of items) x.el?.classList.toggle("on", x === it);
    if (!it){ selRing.visible = false; return; }
    const r = it.r || (it.surface ? it.host.r * .06 : .05);
    selRing.visible = true; selRing.position.copy(it.pos); selRing.scale.setScalar(Math.max(r, .03) * (it.kind === "body" || it.kind === "star" ? 0.95 : 1.15));
    if (!fly) return;
    if (it.kind === "body"){ focusBody = it; flyTo(it.pos, it.r * (it.parent ? 9 : 7)); }
    else if (it.kind === "star"){ home(); }
    else if (it.surface){ focusBody = it.host; flyTo(it.host.pos, it.host.r * 3.2, it.normal.clone().add(new THREE.Vector3(0, .25, 0))); }
    else if (it.host){ focusBody = it.host; flyTo(it.pos, it.host.r * 5); }
    else { focusBody = null; flyTo(it.pos, 3); }
  }
  function drawRoute(){
    routeGroup.clear();
    if (!route) return;
    const a = itemOf(route[0]), b = itemOf(route[1]); if (!a || !b) return;
    const g = new THREE.BufferGeometry().setFromPoints([a.pos, b.pos]);
    const l = new THREE.Line(g, new THREE.LineDashedMaterial({color: 0xffffff, dashSize: .25, gapSize: .15, transparent: true, opacity: .9, depthWrite: false}));
    l.computeLineDistances(); routeGroup.add(l);
  }
  // picking: a click (not a drag) on a body, a dot or a label
  let down = null;
  renderer.domElement.addEventListener("pointerdown", e => { down = [e.clientX, e.clientY]; anim = null; host.classList.add("touched"); });
  renderer.domElement.addEventListener("pointerup", e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; down = null;
    const rc = new THREE.Raycaster(), rect = renderer.domElement.getBoundingClientRect();
    rc.setFromCamera(new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1), camera);
    const mh = rc.intersectObjects(mateDots, false)[0];
    if (mh){ opts.onMate?.(mh.object.userData.ids[0]); return; }
    const hit = rc.intersectObjects(pickables.filter(o => o.visible), false)[0];
    if (hit) opts.onPick?.(toSel(hit.object.userData.it));
  });
  renderer.domElement.addEventListener("dblclick", () => { if (sel) select(sel, true); });
  labels.addEventListener("click", e => { const ma = e.target.closest("[data-mate]"); if (ma){ opts.onMate?.(ma.dataset.mate); return; }
    const el = e.target.closest(".sm-lbl"); if (!el) return; const it = items.find(x => x.key === el.dataset.k); if (it) opts.onPick?.(toSel(it)); });
  const toSel = it => it.kind === "body" ? {kind: "body", id: it.id} : it.kind === "place" ? {kind: "place", idx: it.idx} : {kind: "star"};

  const resize = () => { const w = host.clientWidth || 800, h = host.clientHeight || 500; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  const ro = new ResizeObserver(resize); ro.observe(host); resize();
  let alive = true; const tmp = new THREE.Vector3(), camDir = new THREE.Vector3();
  /* runs beside the game: full frame rate only while something moves (a drag, a fly-to, the controls settling); idle,
     the hologram's slow sweep and pulses are drawn at about 12 frames a second */
  let lastActive = performance.now(), lastDraw = 0;
  const dirtyNow = () => { lastActive = performance.now(); };
  controls.addEventListener("change", dirtyNow);
  for (const ev of ["pointerdown", "pointermove", "wheel"]) renderer.domElement.addEventListener(ev, dirtyNow, {passive: true});
  const lblQ = [];
  const stations = new Map();                                // place item -> its hologram model (made the first time it's near)
  (function loop(){
    if (!alive) return; requestAnimationFrame(loop);
    const tNow = performance.now();
    if (!anim && tNow - lastActive > 1500 && tNow - lastDraw < (document.body.classList.contains("el-bg") ? 200 : 80)) return;
    lastDraw = tNow;
    if (anim){ const k = Math.min(1, (performance.now() - anim.t0) / anim.dur), e = k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      controls.target.lerpVectors(anim.from.t, anim.to.t, e);
      const dir = anim.from.dir.clone().lerp(anim.to.dir, e).normalize(), d = Math.exp(THREE.MathUtils.lerp(Math.log(anim.from.d), Math.log(anim.to.d), e));
      camera.position.copy(controls.target).addScaledVector(dir, d); if (k >= 1) anim = null; }
    controls.update();
    const camD = camera.position.distanceTo(controls.target);
    controls.zoomSpeed = 1.4; controls.rotateSpeed = .7;
    // dots keep a steady on-screen size; surface dots only near their body and on its visible side
    const W = renderer.domElement.clientWidth || 1, H = renderer.domElement.clientHeight || 1, fov = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    camera.getWorldDirection(camDir);
    for (const it of items){
      const dist = camera.position.distanceTo(it.pos);
      let show = true;
      if (it.kind === "place"){
        const px = (it.small ? 9 : it.surface ? 15 : it.gate ? 24 : 18) / H * 2 * fov * dist; it.obj.scale.setScalar(px);
        if (it.surface){ const hd = camera.position.distanceTo(it.host.pos);
          show = hd < it.host.r * (it.small ? 3.2 : 9) && tmp.copy(camera.position).sub(it.pos).dot(it.normal) > 0; }
        else if (!it.gate && it.host) show = camera.position.distanceTo(it.host.pos) < it.host.r * 30;
        it.obj.visible = show;
        // close in on a station, a relay, a gate or a cluster: its hologram model fades in around the icon
        if (!it.surface && it.icon !== "nav" && it.icon !== "city"){
          const near = show && dist < (it.gate ? 6 : 3.8);
          let m = stations.get(it);
          if (near && !m){ m = stationModel(it.icon, it.hex); if (m){ m.position.copy(it.pos); world.add(m); stations.set(it, m); } }
          if (m){ m.visible = near; if (near){ const k = Math.min(1, ((it.gate ? 6 : 3.8) / dist - 1) * 1.5);
            m.scale.setScalar((it.gate ? 70 : 42) / H * 2 * fov * dist); m.rotation.set(it.gate ? 0 : .5, performance.now() / 9000, 0);
            m.traverse(o => { if (o.material) o.material.opacity = (o.isLineSegments ? .85 : .08) * Math.max(0, Math.min(1, k)); });
            it.obj.material.opacity = 1 - .5 * Math.max(0, Math.min(1, k)); } else it.obj.material.opacity = 1; }
        }
      }
      if (!it.el) continue;
      tmp.copy(it.pos).project(camera);
      let vis = show && tmp.z < 1 && Math.abs(tmp.x) < 1.05 && Math.abs(tmp.y) < 1.05;
      if (vis && it.kind === "body" && it.parent){ const P = items.find(x => x.kind === "body" && x.id === it.parent); vis = camera.position.distanceTo(P.pos) < 9 || sel && (sel.id === it.id); }
      if (vis && it.kind === "place" && !it.gate && !it.el.classList.contains("on")){ vis = it.surface ? camera.position.distanceTo(it.host.pos) < it.host.r * (it.small ? 1.6 : 4.2) : camera.position.distanceTo(it.pos) < 1.4; }
      if (vis && (it.mateAt || (youEl && youGroup.userData.it === it))) vis = false;   // YOU or a fleet tag already names it
      if (vis && it.kind === "place" && !it.gate && !it.el.classList.contains("on")){ lblQ.push({it, x: (tmp.x + 1) / 2 * W, y: (1 - tmp.y) / 2 * H}); continue; }
      if (vis){ it.el.style.transform = `translate(${((tmp.x + 1) / 2 * W).toFixed(1)}px,${((1 - tmp.y) / 2 * H).toFixed(1)}px)`; }
      if (it.el._v !== vis){ it.el.style.display = vis ? "" : "none"; it.el._v = vis; }
    }
    /* place names that would overlap: the more important place keeps its name (city / settlement, then outposts and
       stations, then small sites); the others show only their icon until there's room */
    const rank = q => q.it.small ? 2 : q.it.icon === "city" ? 0 : 1, taken = [];
    lblQ.sort((a, b) => rank(a) - rank(b));
    for (const q of lblQ){ const el = q.it.el, w = el._w ||= (el.textContent.length * 6.4 + 16), x0 = q.x + 6, y0 = q.y - 9;
      const hit = taken.some(r => x0 < r[2] && x0 + w > r[0] && y0 < r[3] && y0 + 18 > r[1]);
      if (!hit){ taken.push([x0, y0, x0 + w, y0 + 18]); el.style.transform = `translate(${q.x.toFixed(1)}px,${q.y.toFixed(1)}px)`; }
      if (el._v !== !hit){ el.style.display = hit ? "none" : ""; el._v = !hit; } }
    lblQ.length = 0;
    const now = performance.now() / 1000;
    if (sweep){ const k = (now % 9) / 9, R = sweep.userData.R; sweep.scale.setScalar(Math.max(.01, k * R)); sweep.material.opacity = k < .05 ? k * 6 : .3 * (1 - k); }
    if (youGroup.visible){ const it = youGroup.userData.it, base = it.kind === "body" || it.kind === "star" ? it.r * 1.25 : 0;
      const p = tmp.copy(it.pos); if (base) p.y += base;
      const px = 7 / H * 2 * fov * camera.position.distanceTo(p);
      youDot.position.copy(p); youDot.scale.setScalar(px); youDot.rotation.y = now * 1.4;
      youRing.position.copy(p); youRing.lookAt(camera.position); const pu = 1 + .35 * ((now * 1.2) % 1); youRing.scale.setScalar(px * pu); youRing.material.opacity = .85 * (1 - ((now * 1.2) % 1));
      if (youGroup.userData.line) youGroup.userData.line.material.dashOffset = -now * .6;
      const v = p.clone().project(camera), vis = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      if (youEl){ youEl.style.display = vis ? "" : "none"; if (vis) youEl.style.transform = `translate(${((v.x + 1) / 2 * W).toFixed(1)}px,${((1 - v.y) / 2 * H).toFixed(1)}px)`; } }
    for (const dot of mateDots){ const {it, to, halo, holo, el} = dot.userData, base = it.kind === "body" && !to ? it.r * 1.25 : 0;
      const p = tmp.copy(it.pos);
      if (to){ const k = mateK.get(dot.userData.ids[0]); p.lerp(to.pos, k == null ? .5 : k); } else if (base) p.y += base;
      p.y += .0001;
      const u = 1 / H * 2 * fov * camera.position.distanceTo(p);            // world size of one screen pixel there
      dot.position.copy(p).add(new THREE.Vector3(to ? 0 : u * 16, 0, 0)); dot.scale.setScalar(u * 30 * (1 + .1 * Math.sin(now * 3)));
      halo.position.copy(dot.position); halo.scale.setScalar(u * (70 + 18 * Math.sin(now * 2.2))); halo.material.opacity = .65 + .35 * Math.sin(now * 2.2);
      if (holo){ holo.position.copy(dot.position).add(to ? new THREE.Vector3(0, u * 26, 0) : new THREE.Vector3(u * 44, u * 12, 0)); holo.scale.setScalar(u * 62);
        if (to){ holo.lookAt(to.pos); } else holo.rotation.set(0, now * .5, 0); }
      const v = dot.position.clone().project(camera), vis = v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05;
      if (holo) holo.visible = vis;
      if (to){ const k = mateK.get(dot.userData.ids[0]), ke = el.querySelector("[data-k]"); if (ke){ const t = k == null ? "" : ` · ${Math.round(k * 100)}%`; if (ke.textContent !== t) ke.textContent = t; } }
      el.style.display = vis ? "" : "none"; if (vis) el.style.transform = `translate(${((v.x + 1) / 2 * W).toFixed(1)}px,${((1 - v.y) / 2 * H + (dot.userData.dy || 0)).toFixed(1)}px)`; }
    if (selRing.visible){ selRing.lookAt(camera.position); const it = itemOf(sel); if (it?.dot) selRing.scale.setScalar(it.obj.scale.x * .55); }
    renderer.render(scene, camera);
  })();
  return {
    setSystem: (k, d) => { setSystem(k, d); stations.clear(); dirtyNow(); }, select: (s, f) => { select(s, f); dirtyNow(); }, home: () => { home(); dirtyNow(); },
    focus: s => select(s, true),
    setRoute(a, b){ route = a && b ? [a, b] : null; drawRoute(); },
    setLoot(l){ loot = l; markLoot(); },
    /* p: {sys, sel, label, qt (sel of the quantum target)} or null */
    setPlayer(p){ const k = JSON.stringify(p || null); if (k === this._pk) return; this._pk = k; you = p; placeYou(); },
    /* fleet mates: [{sys, sel, name, state}] */
    // the markers are rebuilt when who / where changes; how far along a quantum trip they are only moves them
    setFleet(list){ list = list || []; for (const m of list) mateK.set(m.id, m.travel?.k ?? null); dirtyNow();
      const k = JSON.stringify(list.map(m => ({...m, travel: m.travel ? {...m.travel, k: undefined} : null}))); if (k === this._fk) return; this._fk = k; mateList = list; placeMates(); },
    mateAt(id){ const d = mateDots.find(x => x.userData.ids.includes(id)); return d ? d.position.clone() : null; },
    /* fleet members' ships as small holograms beside their markers */
    setShipModels(on){ on = !!on; if (on === shipModels) return; shipModels = on; placeMates(); dirtyNow(); },
    flyToPlayer(){ const it = you && you.sys === sysKey && itemOf(you.sel); if (it) select(you.sel, true); return !!it; },
    /* real distance in km between two selections (game positions) */
    distance(a, b){ const A = itemOf(a), B = itemOf(b); if (!A || !B) return null;
      const pa = A.kind === "star" ? [0, 0, 0] : A.kind === "body" ? A.b.pos : A.p.pos, pb = B.kind === "star" ? [0, 0, 0] : B.kind === "body" ? B.b.pos : B.p.pos;
      return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]); },
    zoom(f){ const d = camera.position.clone().sub(controls.target); camera.position.copy(controls.target).addScaledVector(d, f); },
    top(){ const d = camera.position.distanceTo(controls.target); flyTo(controls.target, d, new THREE.Vector3(0, 1, .001)); },
    tilt(){ const d = camera.position.distanceTo(controls.target); flyTo(controls.target, d, new THREE.Vector3(0, .5, .86)); },
    _debug(){ return {stations: [...stations].map(([it, m]) => { const w = new THREE.Vector3(); m.getWorldPosition(w); const v = w.clone().project(camera);
      let n = 0, op = []; m.traverse(o => { if (o.material){ n++; op.push(+o.material.opacity.toFixed(2)); } });
      return [it.name, m.visible, +m.scale.x.toFixed(4), +camera.position.distanceTo(it.pos).toFixed(2), !!m.parent, m.parent === world, [v.x, v.y, v.z].map(x => +x.toFixed(3)), n, op.slice(0, 4)]; })}; },
    // the context itself is given back at once (stress test 12-20: left to the garbage collector, closed maps kept theirs
    // until the browser dropped old contexts, the app's other views included)
    dispose(){ alive = false; ro.disconnect(); controls.dispose(); clear(); renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove(); labels.remove(); },
  };
}

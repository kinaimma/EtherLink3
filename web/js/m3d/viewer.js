/* Ether Link 3D viewer: live three.js view of outfit pieces built from the game files.
   Same materials as the 2D renders (mat2.js, shared with the m3d-proto renderer), drawn
   in a dark studio you can orbit, zoom and pan. Data comes from /api/m3d (built into the exe):
     item/<id>.json.gz   mesh name, parts, materials, palette, wear
     mesh/<mesh>.m3d.gz  "EM3D" nv ni bbox | i16 pos (bbox-normalised) | f16 uv | u16/u32 index
     tex/<name>.webp     textures, means.json.gz layer brightness
   Ships (createShipViewer): item/ship.<record>.json.gz holds the hull, its hardpoints and every fitted part
     (mount, gun, barrel, rack, missile) with a world matrix; meshes are "EM3C" (EM3D plus RGBA8 vertex colour).
   three.js r170 and OrbitControls: MIT, (c) three.js authors (LICENSE-three.txt). */
import * as THREE from "three";
import {OrbitControls} from "./OrbitControls.js";
import {RoomEnvironment} from "./RoomEnvironment.js";
import {MeshoptDecoder} from "./meshopt_decoder.module.js";   // meshoptimizer (MIT, Arseny Kapoulkine): "EM3M" meshes

const url = n => `/api/m3d?t=${encodeURIComponent(App.token)}&n=${encodeURIComponent(n)}`;
window.M3D_TEX = f => url("tex/" + f.replace(/\.png$/, ".webp"));
let matLib = null;                                  // mat2.js is a classic script that sets window.makeMat2
function loadMatLib(){
  return matLib ||= new Promise((ok, bad) => { const s = document.createElement("script"); s.src = "/js/m3d/mat2.js"; s.onload = ok; s.onerror = bad; document.head.appendChild(s); });
}
const ITEM = new Map(), MESH = new Map();
/* the cache build draws thousands of models one after another: without this, every model it ever loaded (its meshes
   and its data) stayed in these maps for the whole session, many GB. Viewers that are open keep what they show;
   anything asked for again afterwards is read again from the game cache. */
export function forgetModels(){ MESH.clear(); ITEM.clear(); WPN.clear(); CMP.clear(); FPS.clear(); }
/* picture viewers (opts.snap) share one renderer per kind: thousands of pictures one after another would otherwise
   open and drop a WebGL context each (slow, and browsers cap them). Their scenes are freed piece by piece instead. */
const SNAPR = {};
const snapRenderer = (kind, params) => SNAPR[kind] ||= new THREE.WebGLRenderer(params);
/* The studio light (the RoomEnvironment through PMREM), made once per renderer. Each PMREMGenerator holds a 768 x 1024
   half-float target (about 6 MB) until it's disposed, and the RoomEnvironment its own meshes; the picture viewers share
   a renderer, so making one per picture kept ~6 MB of GPU memory per weapon, component and FPS picture: GBs by the end
   of the cache build (KinaImma, 2026-12-05). */
const ENVS = new WeakMap();
function studioEnv(renderer){
  let rt = ENVS.get(renderer);
  if (!rt){ const pm = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment(); rt = pm.fromScene(room, 0.04); pm.dispose(); room.dispose?.(); ENVS.set(renderer, rt); }
  return rt.texture;
}
/* a viewer with a renderer of its own gives its GPU memory back when it closes: the light, then the whole context. Left
   to the garbage collector, closed Shipyard / Outfits / Armory viewers kept their textures on the GPU until the browser
   dropped old contexts on its own (it keeps up to 16). */
function closeRenderer(renderer){
  ENVS.get(renderer)?.dispose(); ENVS.delete(renderer);
  renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove();
}
const TEXPROPS = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "alphaMap", "bumpMap", "specularMap",
  "clearcoatMap", "clearcoatNormalMap", "sheenColorMap", "iridescenceMap", "lightMap", "displacementMap", "specularColorMap", "specularIntensityMap"];
const texturesOf = (obj, into = new Set()) => { obj.traverse(o => { for (const m of [].concat(o.material || [])){ if (!m) continue;
  for (const k of TEXPROPS) if (m[k]?.isTexture) into.add(m[k]);
  // ShaderMaterial uniforms, and the layered game materials' own (mat2 keeps them in userData.U, added when the shader compiles):
  // without these, only two of a game material's textures were ever freed
  for (const U of [m.uniforms, m.userData?.U]) if (U) for (const u of Object.values(U)){ const v = u?.value;
    if (v?.isTexture) into.add(v); else if (Array.isArray(v)) for (const x of v) if (x?.isTexture) into.add(x); } } }); return into; };
/* free a picture viewer's pieces: GPU buffers and textures (materials stay, so compiled shaders are reused) */
/* Every open viewer's scene: textures are shared through mat2's cache, so a picture viewer that frees its own must leave
   the ones another viewer still draws. Freed anyway, they were taken off the GPU (three tells every renderer) and
   their pictures closed, so the Shipyard model lost its paint as the paint picture or the cache build's ship pictures
   finished beside it: the paint flashed on, then went back to stock or half of another (KinaImma, 2026-12-06). */
const LIVE = new Set();
function freeTree(obj, keep = new Set(), ctx = null){
  obj.traverse(o => o.geometry?.dispose?.());
  for (const sc of LIVE) if (sc !== obj && !obj.getObjectById?.(sc.id)) texturesOf(sc, keep);
  for (const t of texturesOf(obj)) if (!keep.has(t)) window.dropTex2 ? window.dropTex2(t, ctx) : t.dispose();
}
let means = null;
const EXTRA_MEANS = {};                             // from ships built live (getShip), kept if means.json loads later
const loadMeans = async () => { means ||= Object.assign(await fetch(url("means.json.gz")).then(r => r.json()).catch(() => ({})), EXTRA_MEANS); };
const getItem = id => ITEM.get(id) || ITEM.set(id, fetch(url(`item/${id}.json.gz`)).then(r => r.ok ? r.json() : null)
  .then(d => { if (d?.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); } return d; }).catch(() => null)).get(id);
/* Mesh files: "EM3D"/"EM3C" (raw) or "EM3M" (mopt.py: meshoptimizer streams). Both -> {nv, ni, lo, hi, q, uvh, col, idx}. */
async function parseMesh(buf){
  const dv = new DataView(buf), tag = dv.getUint32(0, true), nv = dv.getUint32(4, true), ni = dv.getUint32(8, true);
  const lo = [0, 1, 2].map(i => dv.getFloat32(12 + i * 4, true)), hi = [0, 1, 2].map(i => dv.getFloat32(24 + i * 4, true));
  if (tag === 0x4d334d45){                                     // EM3M: i16 pos[3], pad, f16 uv[2] (, rgba8) interleaved
    await MeshoptDecoder.ready;
    const flags = dv.getUint32(36, true), vl = dv.getUint32(40, true), il = dv.getUint32(44, true), hasCol = flags & 1, st = hasCol ? 16 : 12;
    const vb = new Uint8Array(nv * st), idx = new Uint32Array(ni);
    if (nv) MeshoptDecoder.decodeVertexBuffer(vb, nv, st, new Uint8Array(buf, 48, vl));
    if (ni) MeshoptDecoder.decodeIndexBuffer(new Uint8Array(idx.buffer), ni, 4, new Uint8Array(buf, 48 + vl, il));
    const v16 = new Int16Array(vb.buffer), u16 = new Uint16Array(vb.buffer), h = st / 2;
    const q = new Int16Array(nv * 3), uvh = new Uint16Array(nv * 2), col = hasCol ? new Uint8Array(nv * 4) : null;
    for (let i = 0; i < nv; i++){
      const b = i * h; q[i * 3] = v16[b]; q[i * 3 + 1] = v16[b + 1]; q[i * 3 + 2] = v16[b + 2]; uvh[i * 2] = u16[b + 4]; uvh[i * 2 + 1] = u16[b + 5];
      if (col){ const c = i * st + 12; col[i * 4] = vb[c]; col[i * 4 + 1] = vb[c + 1]; col[i * 4 + 2] = vb[c + 2]; col[i * 4 + 3] = vb[c + 3]; }
    }
    return {nv, ni, lo, hi, q, uvh, col, idx: nv < 65536 ? Uint16Array.from(idx) : idx};
  }
  let o = 36; const q = new Int16Array(buf.slice(o, o + nv * 6)); o += nv * 6;
  const uvh = new Uint16Array(buf.slice(o, o + nv * 4)); o += nv * 4;
  const col = tag === 0x43334d45 ? new Uint8Array(buf.slice(o, o + nv * 4)) : null; if (col) o += nv * 4;   // "EM3C": RGBA8 vertex colour (ship wear mask)
  const idx = nv < 65536 ? new Uint16Array(buf.slice(o, o + ni * 2)) : new Uint32Array(buf.slice(o, o + ni * 4));
  return {nv, ni, lo, hi, q, uvh, col, idx};
}
/* meshes are decoded in two background workers (meshworker.js), so loading a big ship no longer freezes the app;
   if workers can't start, the old main-thread path below still works */
const MW = {pool: null, seq: 0, wait: new Map(), rr: 0};
function workers(){
  if (MW.pool !== null) return MW.pool;
  try {
    MW.pool = [0, 1].map(() => { const w = new Worker(new URL("./meshworker.js", import.meta.url), {type: "module"});
      w.onmessage = e => { const p = MW.wait.get(e.data.id); if (p){ MW.wait.delete(e.data.id); p(e.data); } };
      w.onerror = () => { for (const [k, p] of MW.wait) p({err: "worker"}); MW.wait.clear(); MW.pool = []; };
      return w; });
  } catch(e){ MW.pool = []; }
  return MW.pool;
}
function meshInWorker(name){
  const P = workers(); if (!P.length) return Promise.resolve(null);
  const id = ++MW.seq, w = P[MW.rr++ % P.length];
  return new Promise(res => { MW.wait.set(id, res); w.postMessage({id, url: new URL(url(`mesh/${name}.m3d.gz`), location.href).href}); })
    .then(d => { if (d.err) return d.err === "worker" ? undefined : null;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3)); g.setAttribute("normal", new THREE.BufferAttribute(d.nrm, 3));
      g.setAttribute("uv", new THREE.BufferAttribute(d.uv, 2));
      if (d.col) g.setAttribute("color", new THREE.BufferAttribute(d.col, 4, true));
      g.setIndex(new THREE.BufferAttribute(d.idx, 1)); g.computeBoundingSphere();
      return g; });
}
/* the hologram outline of one mesh's drawn triangles, computed in a mesh worker (null: no workers, do it here) */
function edgesInWorker(pos, idx, deg){
  const P = workers(); if (!P.length) return Promise.resolve(null);
  const id = ++MW.seq, w = P[MW.rr++ % P.length];
  return new Promise(res => { MW.wait.set(id, res); w.postMessage({edges: true, id, pos, idx, deg}); })
    .then(d => d.err ? null : d.lines);
}
function getMesh(name){
  if (!MESH.has(name)) MESH.set(name, meshInWorker(name).then(g => g !== undefined && workers().length ? g : getMeshMain(name)));
  return MESH.get(name);
}
/* %DECALS sheets: each vertex's colour says where on the decal sheet it reads (mat2.js: u = B:G, v = A:R). Worked out
   on the Geist ASD set and its backpack (2026-12-06), the colour needs three fixes before the shader can use it:
   - A stays the same across a whole submesh and only R (the low byte of v) moves, so a decal that crosses a quarter
     line of the sheet wraps (R 255 -> 0) and its triangles smear across a whole quarter. Those triangles map far more
     sheet per metre than the rest of the mesh; across their edges the coordinate is unwrapped (one quarter up or down).
   - The rest of the mesh "parks" on one spot of the sheet (each triangle's three corners read nearly the same texel).
     On the Geist that spot is empty; on the backpack it is the skull, which painted it white: parked triangles get no decal.
   - Triangles touching a parked corner get none either (live flag 1 needed on all three corners).
   Result: attribute decaluv = (u, v, live), computed once per geometry, only over the faces of decal materials. */
function prepDecals(g, mats){
  if (!g || g.attributes.decaluv || !g.attributes.color || !g.index) return;
  const want = (Array.isArray(mats) ? mats : [mats]).map(m => !!m?.userData?.decal);
  if (!want.some(Boolean)) return;
  const col = g.attributes.color.array, idx = g.index.array, pos = g.attributes.position.array, nv = g.attributes.position.count;
  if (!(col instanceof Uint8Array)) return;
  const ranges = g.groups.length ? g.groups.filter(x => want[x.materialIndex]).map(x => [x.start, Math.min(idx.length, x.start + x.count)]) : [[0, idx.length]];
  const tris = []; for (const [a, b] of ranges) for (let i = a; i + 2 < b; i += 3) tris.push(i);
  if (!tris.length) return;
  const R = new Int32Array(nv), U = new Float32Array(nv), H = new Int32Array(nv);
  for (let i = 0; i < nv; i++){ R[i] = col[i * 4]; U[i] = (col[i * 4 + 2] * 256 + col[i * 4 + 1] - 40960) / 16384; H[i] = col[i * 4 + 3] * 256 + col[i * 4] - 64512; }
  const THR = 0.006;                                   // under ~6 texels of a 1024 sheet: parked
  const dens = t => {                                  // sheet units per metre (sqrt of sheet area / world area)
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ex = pos[b * 3] - pos[a * 3], ey = pos[b * 3 + 1] - pos[a * 3 + 1], ez = pos[b * 3 + 2] - pos[a * 3 + 2];
    const fx = pos[c * 3] - pos[a * 3], fy = pos[c * 3 + 1] - pos[a * 3 + 1], fz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const wa = Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx) / 2;
    const du1 = U[b] - U[a], dv1 = (H[b] - H[a]) / 1024, du2 = U[c] - U[a], dv2 = (H[c] - H[a]) / 1024;
    return Math.sqrt(Math.abs(du1 * dv2 - dv1 * du2) / 2 / Math.max(wa, 1e-12));
  };
  const span = t => Math.max(R[idx[t]], R[idx[t + 1]], R[idx[t + 2]]) - Math.min(R[idx[t]], R[idx[t + 1]], R[idx[t + 2]]);
  const ext = (t, V) => { const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    return Math.max(Math.max(U[a], U[b], U[c]) - Math.min(U[a], U[b], U[c]), (Math.max(V(a), V(b), V(c)) - Math.min(V(a), V(b), V(c))) / 1024); };
  const ok = []; for (const t of tris) if (span(t) <= 128 && ext(t, i => H[i]) >= THR) ok.push(dens(t));
  const off = new Int32Array(nv);
  if (ok.length){
    const M = Float64Array.from(ok).sort()[ok.length >> 1];
    const wrapE = new Set(), key = (a, b) => a < b ? a * nv + b : b * nv + a;
    // wrapped: edges of the over-stretched triangles, and any edge that jumps nearly a whole quarter (R 0..47 <-> 208..255);
    // never an edge to a parked corner (the parked spot can sit near a quarter line too: Geist R ~250)
    const parked = new Uint8Array(nv);
    for (const t of tris) if (ext(t, i => H[i]) < THR) for (let k = 0; k < 3; k++) parked[idx[t + k]] = 1;
    for (const t of tris) if (span(t) > 128){ const w = dens(t) > 2 * M;
      for (const [a, b] of [[idx[t], idx[t + 1]], [idx[t + 1], idx[t + 2]], [idx[t + 2], idx[t]]]){
        const d = Math.abs(R[a] - R[b]); if (!parked[a] && !parked[b] && (d >= 208 || (w && d > 128))) wrapE.add(key(a, b)); } }
    if (wrapE.size){
      /* patches joined by ordinary edges share one quarter; patches meeting only across wrapped edges are a quarter
         apart (by the majority of those edges), and each set of joined patches keeps the quarter most of it was given */
      const par = new Int32Array(nv); for (let i = 0; i < nv; i++) par[i] = i;
      const find = x => { while (par[x] !== x){ par[x] = par[par[x]]; x = par[x]; } return x; };
      for (const t of tris) for (let k = 0; k < 3; k++){ const a = idx[t + k], b = idx[t + (k + 1) % 3];
        if (!wrapE.has(key(a, b))){ const ra = find(a), rb = find(b); if (ra !== rb) par[ra] = rb; } }
      const vote = new Map();                          // "ca,cb" -> sum of +1 (cb a quarter up) / -1
      for (const e of wrapE){ const a = Math.floor(e / nv), b = e % nv, ca = find(a), cb = find(b); if (ca === cb) continue;
        const d = R[a] > R[b] ? 1 : -1;
        vote.set(ca + "," + cb, (vote.get(ca + "," + cb) || 0) + d); vote.set(cb + "," + ca, (vote.get(cb + "," + ca) || 0) - d); }
      const nbr = new Map(); for (const [k2, d] of vote){ if (!d) continue; const [ca, cb] = k2.split(",").map(Number); (nbr.get(ca) || nbr.set(ca, []).get(ca)).push([cb, Math.sign(d) * 256]); }
      const size = new Map(); for (const t of tris) for (let k = 0; k < 3; k++){ const c = find(idx[t + k]); size.set(c, (size.get(c) || 0) + 1); }
      const coff = new Map(), cverts = new Map();
      for (const t of tris) for (let k = 0; k < 3; k++){ const i = idx[t + k], c = find(i); if (nbr.has(c)) (cverts.get(c) || cverts.set(c, new Set()).get(c)).add(i); }
      for (const c0 of [...nbr.keys()].sort((a, b) => (size.get(b) || 0) - (size.get(a) || 0))){
        if (coff.has(c0)) continue;
        const grp = [c0]; coff.set(c0, 0);
        for (let h = 0; h < grp.length; h++) for (const [cb, d] of nbr.get(grp[h]) || []) if (!coff.has(cb)){ coff.set(cb, coff.get(grp[h]) + d); grp.push(cb); }
        // which quarter the set sits in: the one that keeps the most of its corners on the sheet, then the most given
        const cand = [...new Set(grp.map(c => coff.get(c)))];
        let best = 0, bs = -1, bw = -1;
        for (const o of cand){ let sc = 0, w = 0;
          for (const c of grp){ const d = coff.get(c) - o; if (!d) w += size.get(c) || 0;
            for (const i of cverts.get(c) || []){ const vv = (H[i] + d) / 1024; if (vv >= 0 && vv <= 1) sc++; } }
          if (sc > bs || (sc === bs && w > bw)){ bs = sc; bw = w; best = o; } }
        for (const c of grp) coff.set(c, coff.get(c) - best);
      }
      for (let i = 0; i < nv; i++){ const o = coff.get(find(i)); if (o) off[i] = o; }
    }
  }
  const out = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++){ out[i * 3] = U[i]; out[i * 3 + 1] = (H[i] + off[i]) / 1024; }
  for (const t of tris) if (ext(t, i => H[i] + off[i]) >= THR) for (let k = 0; k < 3; k++) out[idx[t + k] * 3 + 2] = 1;
  g.setAttribute("decaluv", new THREE.BufferAttribute(out, 3));
}
function getMeshMain(name){
  return fetch(url(`mesh/${name}.m3d.gz`)).then(r => r.ok ? r.arrayBuffer() : null).then(async buf => {
    if (!buf) return null;
    const {nv, lo, hi, q, uvh, col, idx} = await parseMesh(buf);
    const pos = new Float32Array(nv * 3);
    for (let i = 0; i < nv * 3; i++){ const a = i % 3; pos[i] = (q[i] + 32768) / 65535 * (hi[a] - lo[a]) + lo[a]; }
    const uv = new Float32Array(nv * 2); for (let i = 0; i < nv * 2; i++) uv[i] = THREE.DataUtils.fromHalfFloat(uvh[i]);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    if (col) g.setAttribute("color", new THREE.BufferAttribute(col, 4, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1)); g.computeVertexNormals();
    return g;
  }).catch(() => null);
}

export async function createViewer(host, opts = {}){
  await loadMatLib();
  await loadMeans();
  /* GPU: the browser already draws WebGL on the graphics card; this asks for the fast one on laptops with two (Settings → 3D graphics) */
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap, powerPreference: pref};
  const renderer = opts.snap ? snapRenderer("outfit", rp) : new THREE.WebGLRenderer(rp);
  renderer.setPixelRatio(opts.snap ? 1 : Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  const scene = new THREE.Scene(); LIVE.add(scene);
  const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 60);
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; scene.add(root);    // game Z-up -> three Y-up
  window.setupLights2(scene, renderer, THREE, "final", true, RoomEnvironment, {rig: "studio"});
  scene.environmentIntensity = 0.9;
  renderer.toneMappingExposure = 1.05;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(2.4, 64), new THREE.ShadowMaterial({opacity: 0.38}));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.minDistance = 0.45; controls.maxDistance = 7;
  controls.target.set(0, 1.05, 0); controls.maxPolarAngle = Math.PI * 0.62; controls.screenSpacePanning = true;
  /* full body in view: 2.1 m tall plus a little floor, from the front-left three-quarter */
  const home = () => { const d = 1.1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 0.8 / camera.aspect);
    controls.target.set(0, 0.98, 0); camera.position.set(-Math.sin(0.42) * d, 1.22, -Math.cos(0.42) * d); controls.update(); };
  home();
  const ctx = {THREE, B: "", MODE: "final", means, renderer};
  /* hologram style (Compare): every lit material keeps its own shading, which is turned into a blue scanlined
     hologram with a fresnel edge glow. A shared uniform switches it live without rebuilding anything. */
  const HOLO = {value: 0}, TIME = {value: 0}, MINE = new Map();      // MINE: id -> {value}: 1 = this item is drawn as hologram on its own (style "body")
  let holoIds = new Set();
  const mine = id => { if (!MINE.has(id)) MINE.set(id, {value: holoIds.has(id) ? 1 : 0}); return MINE.get(id); };
  const holoize = (m, u = {value: 0}) => {
    if (!m || !m.isMeshStandardMaterial) return m;
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey?.bind(m);
    m.onBeforeCompile = (sh, r) => {
      prev?.call(m, sh, r);
      sh.uniforms.uHolo = HOLO; sh.uniforms.uTime = TIME; sh.uniforms.uMine = u;
      sh.fragmentShader = "uniform float uHolo, uTime, uMine;\n" + sh.fragmentShader.replace("#include <dithering_fragment>", `#include <dithering_fragment>
        if (uHolo > 0.5 || uMine > 0.5){
          float lum = dot(gl_FragColor.rgb, vec3(0.3, 0.59, 0.11));
          float fr = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
          float scan = 0.82 + 0.18 * sin(gl_FragCoord.y * 1.35 - uTime * 5.0);
          float sweep = smoothstep(0.0, 0.08, 1.0 - abs(fract(gl_FragCoord.y * 0.0021 - uTime * 0.12) - 0.5) * 2.0) * 0.35;
          vec3 c = vec3(0.12, 0.5, 1.0) * (0.1 + pow(lum, 0.8) * 1.9) * scan + vec3(0.4, 0.8, 1.0) * fr * 1.3 + vec3(0.2, 0.6, 1.0) * sweep * 0.25;
          gl_FragColor = vec4(c, 1.0);
        }`);
    };
    m.customProgramCacheKey = () => (key ? key() : "") + "|holo";
    m.needsUpdate = true;
    return m;
  };
  const grid = new THREE.GridHelper(3.2, 32, 0x3aa0ff, 0x174a7a); grid.material.transparent = true; grid.material.opacity = 0.45; grid.visible = false; scene.add(grid);
  const shown = new Map();                           // id -> mesh
  let want = [], seq = 0, alive = true, dirty = true, HID = new Set();
  /* body zones covered by worn clothing are not drawn (game data: SCItemClothingParams.Chunks; see zones_patch.py) */
  const setGroups = (g, it) => { g.clearGroups(); it.groups.forEach(([first, count, mat], k) => { if (!(it.zones && HID.has(it.zones[k]))) g.addGroup(first, count, mat); }); };
  async function build(id){
    const it = await getItem(id); if (!it) return null;
    let g = await getMesh(it.mesh); if (!g) return null;
    if (it.zones) g = g.clone();                     // own groups: the body is shared between viewers
    setGroups(g, it);
    const n = Math.max(...it.groups.map(x => x[2])) + 1, mats = [];
    for (let i = 0; i < n; i++) mats.push(holoize(await window.makeMat2(it, i, ctx), mine(id)));
    prepDecals(g, mats);
    const m = new THREE.Mesh(g, mats); m.castShadow = m.receiveShadow = true; m.userData.id = id; m.userData.it = it;
    return m;
  }
  async function setItems(ids){
    want = ids.slice(); const my = ++seq;
    const gone = [];
    for (const [id, m] of shown) if (!want.includes(id)){ root.remove(m); shown.delete(id); dirty = true; gone.push(m); }
    if (opts.snap && gone.length){ const keep = new Set(); for (const m of shown.values()) texturesOf(m, keep); for (const m of gone) freeTree(m, keep, ctx); }
    HID = new Set((await Promise.all(want.map(getItem))).flatMap(it => it?.hides || []));
    if (my !== seq) return;
    for (const m of shown.values()) if (m.userData.it?.zones){ setGroups(m.geometry, m.userData.it); dirty = true; }
    opts.onBusy?.(true);
    await Promise.all(want.filter(id => !shown.has(id)).map(async id => {
      const m = await build(id);
      if (m && my === seq && want.includes(id) && !shown.has(id)){ root.add(m); shown.set(id, m); dirty = true; }
    }));
    if (my === seq) opts.onBusy?.(false);
  }
  let homed = false;
  const resize = () => { const w = host.clientWidth || 300, h = host.clientHeight || 400; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (!homed && host.clientWidth){ home(); homed = true; } dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(host); resize();
  renderer.domElement.addEventListener("pointerdown", () => host.classList.add("touched"), {once: true});
  let syncing = false;
  controls.addEventListener("change", () => { dirty = true; if (!syncing) opts.onCamera?.(camera, controls); });
  const t0 = performance.now();
  let holoT = 0;
  (function loop(){ if (!alive) return; requestAnimationFrame(loop);
    const tn = performance.now();
    if (HOLO.value && tn - holoT > (document.body.classList.contains("el-bg") ? 125 : 33)){ holoT = tn; TIME.value = (tn - t0) / 1000; dirty = true; }     // the hologram animates (~30 fps, ~8 in the background)
    if (controls.update() || dirty){ renderer.render(scene, camera); dirty = false; } })();
  /* which GPU is drawing (shown in the corner, so it's clear whether hardware acceleration is on) */
  let gpu = "";
  try { const gl = renderer.getContext(), ext = gl.getExtension("WEBGL_debug_renderer_info");
    gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch(e){}
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(gpu);
  gpu = gpu.replace(/^ANGLE \((.*)\)$/, "$1").replace(/^[^,]*,\s*/, "").replace(/\s*(Direct3D|vs_|ps_|\(0x).*$/i, "").trim();
  return {
    setItems, home: () => { home(); dirty = true; },
    setStyle(style){ const h = style === "holo" ? 1 : 0, g = style !== "normal"; if (HOLO.value !== h || grid.visible !== g){ HOLO.value = h; grid.visible = g; floor.visible = !g; scene.environmentIntensity = h ? 0.6 : 0.9; dirty = true; } },
    /* style "body": only these items (the stand-in body and head) are drawn as hologram, worn pieces keep their own look */
    setHoloIds(ids){ holoIds = new Set(ids || []); for (const [id, u] of MINE) u.value = holoIds.has(id) ? 1 : 0; dirty = true; },
    /* a picture framed on some of the shown pieces (Outfits' menu icons, drawn by the app): front-left three-quarter,
       transparent, no floor. head: frame the head and shoulders instead (hats, eyewear) */
    snapshot(frameIds, o = {}){
      root.updateMatrixWorld(true);
      const box = new THREE.Box3();
      if (o.head) box.setFromCenterAndSize(new THREE.Vector3(0, 1.62, 0), new THREE.Vector3(0.42, 0.46, 0.42));
      else for (const id of frameIds){ const m = shown.get(id); if (m) box.expandByObject(m); }
      if (box.isEmpty()) return null;
      const fv = floor.visible, gv = grid.visible, cp = camera.position.clone(), ct = controls.target.clone();
      floor.visible = false; grid.visible = false;
      const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2;
      const d = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.02;
      camera.position.set(c.x - Math.sin(0.42) * d, c.y + d * 0.12, c.z - Math.cos(0.42) * d); camera.lookAt(c);
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL("image/png");
      floor.visible = fv; grid.visible = gv; camera.position.copy(cp); controls.target.copy(ct); controls.update(); dirty = true;
      return url;
    },
    gpu: {name: gpu || "unknown", software: soft},
    copyCamera(c, t){ syncing = true; camera.position.copy(c.position); controls.target.copy(t.target); controls.update(); syncing = false; dirty = true; },
    get el(){ return renderer.domElement; },
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose();
      scene.userData.envRT?.dispose(); scene.userData.envRT = null;
      if (opts.snap){ freeTree(root, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- ship weapons (m3d-proto build_wpn_pack.py) ----------------
   item/wpn.<CLASS>.json.gz: the weapon's parts with matrices in its own space (a gun with its barrel, mechanism, ...),
   and for missile racks the missile attach nodes in tube order. item/weapons.json.gz maps a Star Citizen Wiki item
   uuid (= the game record guid) to [CLASS, kind]. */
const WPN = new Map(); let WIDX = null;
export const weaponIndex = () => WIDX ||= fetch(url("item/weapons.json.gz")).then(r => r.ok ? r.json() : {}).catch(() => ({}));
export const getWeapon = cls => WPN.get(cls) || WPN.set(cls, fetch(url(`item/wpn.${cls}.json.gz`)).then(r => r.ok ? r.json() : null).then(d => { if (d?.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); } return d; }).catch(() => null)).get(cls);
/* ship components (m3d-proto build_cmp_pack.py): item/cmp.<CLASS>.json.gz like a weapon doc, item/components.json.gz {uuid: [CLASS, kind]} */
const CMP = new Map(); let CIDX = null;
export const componentIndex = () => CIDX ||= fetch(url("item/components.json.gz")).then(r => r.ok ? r.json() : {}).catch(() => ({}));
export const getComponent = cls => CMP.get(cls) || CMP.set(cls, fetch(url(`item/cmp.${cls}.json.gz`)).then(r => r.ok ? r.json() : null).then(d => { if (d?.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); } return d; }).catch(() => null)).get(cls);
export async function weaponFor(uuid){ const ix = await weaponIndex(); const e = ix[String(uuid || "").toLowerCase()]; return e ? getWeapon(e[0]) : null; }
async function buildPlaced(it, place, ctx){
  const g = await getMesh(it.mesh); if (!g) return null;
  const gg = g.clone(); gg.clearGroups(); it.groups.forEach(([first, count, mat]) => gg.addGroup(first, count, mat));
  const n = Math.max(...it.groups.map(x => x[2])) + 1, mats = [];
  for (let i = 0; i < n; i++) mats.push(await window.makeMat2(it, i, ctx));
  prepDecals(gg, mats);
  const m = new THREE.Mesh(gg, mats); m.matrixAutoUpdate = false; m.matrix.copy(place);
  return m;
}
/* one weapon in a dark studio (Shipyard swap preview, and the 2D pictures: opts.snap + snapshot()) */
export async function createWeaponViewer(host, cls, opts = {}){
  await loadMatLib();
  await loadMeans();
  const doc = await (opts.component ? getComponent(cls) : getWeapon(cls)); if (!doc) throw new Error(opts.component ? "No 3D model for this component yet" : "No 3D model for this weapon yet");
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap, logarithmicDepthBuffer: true};
  const renderer = opts.snap ? snapRenderer("weapon", rp) : new THREE.WebGLRenderer(rp);
  renderer.setPixelRatio(opts.snap ? 1 : Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(); LIVE.add(scene);
  { scene.environment = studioEnv(renderer); scene.environmentIntensity = 0.45;
    const key = new THREE.DirectionalLight(0xfff1dc, 1.8); key.position.set(-30, 40, 25); scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 1.5); rim.position.set(30, 12, -35); scene.add(rim);
    scene.add(new THREE.HemisphereLight(0x9aa6b8, 0x1a1c20, .55)); }
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 500);
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; scene.add(root);
  const ctx = {THREE, B: "", MODE: "final", means, renderer, vehicle: true};
  const parts = [...doc.parts];
  if (doc.kind === "rack" && opts.missile){ const ms = await getWeapon(opts.missile);
    if (ms) for (const a of doc.attach || []) for (const p of ms.parts) parts.push(Object.assign({}, p, {place: new THREE.Matrix4().fromArray(a.m).multiply(new THREE.Matrix4().fromArray(p.place)).toArray()})); }
  for (const p of parts){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m) root.add(m); }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root), center = box.getCenter(new THREE.Vector3()), R = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = !opts.snap; controls.screenSpacePanning = true;
  controls.minDistance = R * 0.5; controls.maxDistance = R * 8;
  const resize = () => { const w = host.clientWidth || opts.w || 320, h = host.clientHeight || opts.h || 200; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  function home(){ const az = THREE.MathUtils.degToRad(opts.az ?? 125), el = THREE.MathUtils.degToRad(opts.el ?? 18);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const d = R / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(1, 1 / camera.aspect);
    controls.target.copy(center); camera.position.copy(center).addScaledVector(dir, d); camera.lookAt(center); camera.updateMatrixWorld(true);
    let ext = 0; for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]){
      const q = new THREE.Vector3(x, y, z).project(camera); ext = Math.max(ext, Math.abs(q.x), Math.abs(q.y)); }
    camera.position.copy(center).addScaledVector(dir, d * Math.max(0.2, ext) * 1.06); controls.update(); }
  resize(); home();
  let alive = true, dirty = true; controls.addEventListener("change", () => { dirty = true; });
  const ro = new ResizeObserver(() => { resize(); dirty = true; }); ro.observe(host);
  if (!opts.snap) (function loop(){ if (!alive) return; requestAnimationFrame(loop); if (controls.update() || dirty){ renderer.render(scene, camera); dirty = false; } })();
  return {
    doc, home: () => { home(); dirty = true; },
    snapshot(){ renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose();
      if (opts.snap){ freeTree(scene, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- FPS weapons (m3d-proto build_fps_pack.py) ----------------
   item/fps.<CLASS>.json.gz: parts with matrices (body on its skeleton bone, skinned parts), ports {name: {m, sub, min, max}}
   at the gun's attach bones, defaults {port: CLASS}; item/fps.json.gz maps a wiki uuid to [CLASS, kind, sub, size, name]. */
const FPS = new Map(); let FIDX = null;
export const fpsIndex = () => FIDX ||= fetch(url("item/fps.json.gz")).then(r => r.ok ? r.json() : {}).catch(() => ({}));
export const getFps = cls => FPS.get(cls) || FPS.set(cls, fetch(url(`item/fps.${cls}.json.gz`)).then(r => r.ok ? r.json() : null).catch(() => null)).get(cls);
export async function createFpsViewer(host, cls, opts = {}){
  await loadMatLib();
  await loadMeans();
  const doc = await getFps(cls); if (!doc) throw new Error("Your game files don't include a 3D model for this weapon");
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap};
  const renderer = opts.snap ? snapRenderer("fps", rp) : new THREE.WebGLRenderer(rp);
  renderer.setPixelRatio(opts.snap ? 1 : Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(); LIVE.add(scene);
  { scene.environment = studioEnv(renderer); scene.environmentIntensity = 0.6;
    const key = new THREE.DirectionalLight(0xfff1dc, 2.0); key.position.set(-3, 4, 2.5); scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 1.6); rim.position.set(3, 1.2, -3.5); scene.add(rim);
    scene.add(new THREE.HemisphereLight(0x9aa6b8, 0x1a1c20, .6)); }
  const camera = new THREE.PerspectiveCamera(28, 1, 0.005, 50);
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; scene.add(root);
  const ctx = {THREE, B: "", MODE: "final", means, renderer, vehicle: true};
  const gun = new THREE.Group(); root.add(gun);
  const gunParts = [];
  for (const p of doc.parts){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m){ gun.add(m); m.userData.mesh = p.mesh; gunParts.push(m); } }
  const slots = {};                                          // port -> group with the fitted attachment
  for (const pn of Object.keys(doc.ports || {})){ const g = new THREE.Group(); g.matrixAutoUpdate = false; g.matrix.fromArray(doc.ports[pn].m); root.add(g); slots[pn] = g; }
  /* fold / unfold (fps_anim.py: MaxLift tractor, multi-tool): the game's select animation, built unfolded; each main bone's run of
     vertices and the ports on moving bones follow B(t) = S(t)·S(unfolded)⁻¹ */
  const GA = doc.anim || null; let gT = 1, gTo = 1, gPrev = 0, GV = null;
  function gPrep(){
    if (GV || !GA) return GV;
    const m = gunParts.find(x => x.userData.mesh === GA.mesh); if (!m) return null;
    const g = m.geometry; GV = {g, pos: g.attributes.position.array.slice(), nrm: g.attributes.normal ? g.attributes.normal.array.slice() : null,
      ports: Object.entries(GA.ports || {}).filter(([pn]) => slots[pn]).map(([pn, arr]) => [slots[pn], slots[pn].matrix.clone(), arr])};
    return GV;
  }
  const _G = new Float32Array(12), _GM = new THREE.Matrix4();
  function gApply(t){
    const A = gPrep(); if (!A) return;
    const F = GA.frames, f = Math.max(0, Math.min(1, t)) * (F - 1), i0 = Math.floor(f), i1 = Math.min(F - 1, i0 + 1), u = f - i0;
    const D = arr => { for (let j = 0; j < 12; j++) _G[j] = arr[i0 * 12 + j] * (1 - u) + arr[i1 * 12 + j] * u; return _G; };
    const P = A.g.attributes.position, N = A.g.attributes.normal, pa = P.array, na = N && N.array;
    for (const [first, count, arr] of GA.bones){ const d = D(arr);
      for (let v = first; v < first + count; v++){ const o = v * 3, x = A.pos[o], y = A.pos[o + 1], z = A.pos[o + 2];
        pa[o] = d[0] * x + d[1] * y + d[2] * z + d[3]; pa[o + 1] = d[4] * x + d[5] * y + d[6] * z + d[7]; pa[o + 2] = d[8] * x + d[9] * y + d[10] * z + d[11];
        if (na && A.nrm){ const a = A.nrm[o], b = A.nrm[o + 1], c = A.nrm[o + 2]; na[o] = d[0] * a + d[1] * b + d[2] * c; na[o + 1] = d[4] * a + d[5] * b + d[6] * c; na[o + 2] = d[8] * a + d[9] * b + d[10] * c; } } }
    P.needsUpdate = true; if (N) N.needsUpdate = true; A.g.computeBoundingSphere();
    for (const [g, base, arr] of A.ports){ const d = D(arr); _GM.set(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], d[10], d[11], 0, 0, 0, 1); g.matrix.multiplyMatrices(_GM, base); }
  }
  function gStep(now){
    if (gT === gTo) return false;
    const dt = gPrev ? (now - gPrev) / 1000 : 0; gPrev = now;
    gT = gTo > gT ? Math.min(gTo, gT + dt / 0.9) : Math.max(gTo, gT - dt / 0.9);     // about as quick as drawing it in game
    gApply(gT); if (gT === gTo) gPrev = 0; return true;
  }
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = !opts.snap; controls.screenSpacePanning = true;
  let box = new THREE.Box3(), center = new THREE.Vector3(), R = 0.3;
  const frame = () => { root.updateMatrixWorld(true); box = new THREE.Box3().setFromObject(gun); center = box.getCenter(new THREE.Vector3()); R = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
    controls.minDistance = R * 0.4; controls.maxDistance = R * 8; };
  frame();
  const resize = () => { const w = host.clientWidth || opts.w || 320, h = host.clientHeight || opts.h || 200; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  function home(){ const az = THREE.MathUtils.degToRad(opts.az ?? 90), el = THREE.MathUtils.degToRad(opts.el ?? 8);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const d = R / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(1, 1 / camera.aspect);
    controls.target.copy(center); camera.position.copy(center).addScaledVector(dir, d); camera.lookAt(center); camera.updateMatrixWorld(true);
    let ext = 0; for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]){
      const q = new THREE.Vector3(x, y, z).project(camera); ext = Math.max(ext, Math.abs(q.x), Math.abs(q.y)); }
    camera.position.copy(center).addScaledVector(dir, d * Math.max(0.2, ext) * 1.12); controls.update(); }
  resize(); home();
  let alive = true, dirty = true, seq = 0; controls.addEventListener("change", () => { dirty = true; });
  const ro = new ResizeObserver(() => { resize(); dirty = true; }); ro.observe(host);
  if (!opts.snap) (function loop(t){ if (!alive) return; requestAnimationFrame(loop); if (gStep(t || performance.now())) dirty = true; if (controls.update() || dirty){ renderer.render(scene, camera); dirty = false; } })();
  return {
    doc, home: () => { home(); dirty = true; },
    /* fold / unfold: null, or {name, deployed, labels}; deployed(true) unfolds (the built pose) */
    get anim(){ return GA ? {name: GA.name, deployed: gTo === 1, labels: GA.labels || ["Fold up", "Unfold"]} : null; },
    deployed(on){ if (!GA) return; gTo = on ? 1 : 0; gPrev = 0; dirty = true; },
    /* fit: {port: CLASS | null}; a port left out keeps its default (the magazine), null leaves it empty */
    async setFit(fit = {}){
      const my = ++seq, want = {};
      for (const pn of Object.keys(slots)) want[pn] = Object.prototype.hasOwnProperty.call(fit, pn) ? fit[pn] : (doc.defaults || {})[pn] || null;
      const built = {};
      for (const [pn, c] of Object.entries(want)){
        built[pn] = [];
        if (!c) continue;
        const a = await getFps(c); if (!a) continue;
        for (const p of a.parts){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m) built[pn].push(m); }
      }
      if (my !== seq) return;
      for (const [pn, g] of Object.entries(slots)){ for (const m of [...g.children]){ g.remove(m); m.geometry.dispose(); } for (const m of built[pn]) g.add(m); }
      dirty = true;
    },
    snapshot(){ renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose();
      if (opts.snap){ freeTree(scene, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- ships ----------------
   Hull plus the default loadout's parts, each placed by its world matrix (game space: +Y nose, +Z up).
   setHidden(paths): parts whose path starts with one of these are not drawn (a swapped gun without a model yet).
   Hardpoint pins: numbered markers that follow the model; opts.onPin(name) when one is clicked. */
const SHIP = new Map();
// a ship built live from the game (Ether Link 3) brings its own layer brightness: merged into means, which may predate it
export const getShip = id => SHIP.get(id) || SHIP.set(id, fetch(url(`item/ship.${id}.json.gz`)).then(r => r.ok ? r.json() : null)
  .then(d => { if (d?.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); } return d; }).catch(() => null)).get(id);
/* loading readout (Ether Link 3): a boot-log panel over the view while a model loads: the game files the app
   reads and caches (when the ship isn't in the cache yet), then each mesh, the materials and the shaders. */
function readout(host, title){
  const el = document.createElement("div"); el.className = "m3d-rd";
  el.innerHTML = `<div class="m3d-rd-h"><b>ETHERLINK OS</b> · ${title} <em>· FROM CACHE</em></div><pre></pre><div class="m3d-rd-bar"><i></i></div>`;
  host.appendChild(el);
  const pre = el.querySelector("pre"), bar = el.querySelector(".m3d-rd-bar i"), t0 = performance.now(), rows = [];
  let alive = true, pending = 0, seq = -1;
  const line = s => { if (!alive) return; rows.push(`[${((performance.now() - t0) / 1000).toFixed(3).padStart(8)}] ${s}`); if (rows.length > 60) rows.shift();
    if (!pending++) requestAnimationFrame(() => { pending = 0; pre.textContent = rows.join("\n"); pre.scrollTop = pre.scrollHeight; }); };
  // the server's own log while it builds this ship from the game files
  const tok = encodeURIComponent(App.token || "");
  const poll = async () => { while (alive && server){
    const d = await fetch(`/api/game/cache?t=${tok}&since=${seq < 0 ? 1e12 : seq}`).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!d) break; if (seq >= 0) for (const l of d.lines || []) line(l.replace(/^\[[ \d.]+\] /, "")); seq = d.seq;
    await new Promise(r => setTimeout(r, 200)); } };
  let server = false;
  return {
    line, el,
    serverLog(on){ if (on && !server){ server = true; el.querySelector("em").textContent = "· BUILDING FROM GAME FILES"; poll(); } else if (!on) server = false; },
    progress(f){ bar.style.width = Math.round(Math.max(0, Math.min(1, f)) * 100) + "%"; },
    mini(){ el.classList.add("mini"); },
    done(){ if (!alive) return; alive = false; server = false; el.classList.add("out"); setTimeout(() => el.remove(), 700); },
    fail(msg){ line(`error  ${msg}`); el.classList.add("err"); alive = false; server = false; },
  };
}

export async function createShipViewer(host, id, opts = {}){
  // the cache build (Ether Link 3): wait here while ships are still building and this one isn't cached yet
  if (opts.gate !== false && !opts.snap && window.GameCache) await GameCache.gate(host, "ships", `item/ship.${id}.json.gz`);
  const rd = opts.readout === false || opts.snap ? null : readout(host, `LOADING ${id.replace(/_/g, " ").toUpperCase()}`);
  rd?.line(`init   viewer · WebGL2 · ${navigator.hardwareConcurrency || "?"} threads`);
  await loadMatLib(); rd?.line("load   material library");
  await loadMeans();
  rd?.line(`fetch  item/ship.${id}.json.gz`);
  // the cache answers in well under this; longer means the server is building the ship from Data.p4k right now
  const slow = setTimeout(() => { rd?.line("build  not cached: reading the game files"); rd?.serverLog(true); }, 350);
  const doc = await getShip(id);
  clearTimeout(slow); rd?.serverLog(false);
  if (!doc){ rd?.fail("no 3D model for this ship yet"); throw new Error("No 3D model for this ship yet"); }
  rd?.line(`doc    ${doc.parts.length} parts · ${(doc.ship.hardpoints || []).length} hardpoints${doc.ship.gear ? " · landing gear" : ""}${doc.ship.anim ? " · fold animation" : ""}`);
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: pref, logarithmicDepthBuffer: true, preserveDrawingBuffer: !!opts.snap});
  renderer.setPixelRatio(opts.snap ? 1 : Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.9; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(); LIVE.add(scene);
  { scene.environment = studioEnv(renderer); scene.environmentIntensity = 0.35;
    const key = new THREE.DirectionalLight(0xfff1dc, 1.7); key.position.set(-30, 40, 25); scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fc4ff, 1.4); rim.position.set(30, 12, -35); scene.add(rim);
    scene.add(new THREE.HemisphereLight(0x9aa6b8, 0x1a1c20, .5)); const fill = new THREE.DirectionalLight(0xa8b4c8, 1.0); fill.position.set(10, -40, 10); scene.add(fill); }
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000);
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; scene.add(root);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.screenSpacePanning = true;
  const ctx = {THREE, B: "", MODE: "final", means, renderer, vehicle: true};
  const parts = [];                                   // {path, mesh}
  let nBuilt = 0;
  /* opts.holoOnly (Interlink): the hull is only ever drawn as the hologram, so no textured materials are made (no
     textures fetched or uploaded, no full shaders compiled): a stand-in per slot that only says drawn or hidden, by
     the same rules the full materials use */
  const STUB = new THREE.MeshBasicMaterial({color: 0x808080}), STUB_HIDE = new THREE.MeshBasicMaterial({visible: false});
  const stubMat = (it, i) => { const m = it.materials?.[i];
    return m && (HIDE_SHADER.has(m.shader) || /^internal_/.test(m.name || "") || m.shader === "UIMesh") ? STUB_HIDE : STUB; };
  const nAll = 1 + (doc.parts?.length || 0);
  async function build(it){
    const g = await getMesh(it.mesh); if (!g){ rd?.line(`miss   mesh/${it.mesh}`); return null; }
    if (rd && !it.userData){ nBuilt++; rd.progress(nBuilt / nAll); rd.line(`mesh   ${it.mesh}  ${(g.attributes.position?.count || 0).toLocaleString()} verts`); }
    g.clearGroups(); it.groups.forEach(([first, count, mat]) => g.addGroup(first, count, mat));   // shared by identical parts (same groups)
    const n = Math.max(...it.groups.map(x => x[2])) + 1, mats = [];
    for (let i = 0; i < n; i++) mats.push(opts.holoOnly ? stubMat(it, i) : await window.makeMat2(it, i, ctx));
    prepDecals(g, mats);
    const m = new THREE.Mesh(g, mats);
    if (it.place){ m.matrixAutoUpdate = false; m.matrix.fromArray(it.place); }
    return m;
  }
  opts.onBusy?.(true);
  const hull = await build(doc.ship); if (hull) root.add(hull);
  if (hull && (doc.ship.anim || doc.ship.gear || doc.ship.open)) hull.geometry = hull.geometry.clone();   // its own copy: the deploy / gear / door animations move vertices (the cache is shared)
  const sameJSON = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
  await Promise.all(doc.parts.map(async it => { const m = await build(Object.assign({}, it)); if (m){ m.userData.path = it.path; m.userData.mesh = it.mesh; root.add(m); parts.push(m); } }));
  /* rigged parts (skin_parts.py: Hull C struts, walkway) bend during Fold / Unfold: this viewer's own copy of each such mesh, shared by
     the identical parts that use it (they all fold the same way) */
  const SKN = doc.ship.skin || {};
  for (const mid of Object.keys(SKN)){ const ms = parts.filter(m => m.userData.mesh === mid); if (!ms.length) continue;
    const g = ms[0].geometry.clone(); for (const m of ms) m.geometry = g; }
  const swapRoot = new THREE.Group(); root.add(swapRoot);
  const cargoRoot = new THREE.Group(); root.add(cargoRoot); const cargoBoxes = [];
  if (opts.onCargo){ const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    renderer.domElement.addEventListener("pointermove", e => { if (!cargoBoxes.length) return;
      const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      ray.setFromCamera(ndc, camera); const hit = ray.intersectObjects(cargoBoxes.filter(m => m.material.opacity > .5), false)[0];
      opts.onCargo(hit ? hit.object.userData.cargo : null, e.clientX - r.left, e.clientY - r.top); });
    renderer.domElement.addEventListener("pointerleave", () => opts.onCargo(null)); }
  root.updateMatrixWorld(true);
  /* frame on what is drawn: the hull file also holds hidden proxies (NoDraw, damage, interior helpers) far from the ship */
  const box = new THREE.Box3();
  if (hull){ const P = hull.geometry.attributes.position, I = hull.geometry.index, v = new THREE.Vector3();
    for (const g of hull.geometry.groups){ const mt = hull.material[g.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0) continue;
      for (let i = g.start; i < g.start + g.count; i += 3){ v.fromBufferAttribute(P, I.getX(i)).applyMatrix4(hull.matrixWorld); box.expandByPoint(v); } } }
  if (box.isEmpty()) box.setFromObject(hull || root);
  const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3()), R = size.length() / 2;
  controls.minDistance = R * 0.25; controls.maxDistance = R * 8; controls.target.copy(center);
  const VIEWS = {"34": [145, 24], top: [0, 89.5], under: [180, -89.5], side: [90, 0], front: [180, 3], rear: [0, 3]};
  function setView(v){ const [az, el] = (VIEWS[v] || (/^-?[\d.]+,-?[\d.]+$/.test(v) ? v.split(",").map(Number) : VIEWS["34"])).map(THREE.MathUtils.degToRad);   // or "azimuth,elevation"
    const d = R / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(0.9, 1.25 / camera.aspect) * 0.92;
    camera.up.set(0, 1, 0); controls.target.copy(center);
    const dir = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    camera.position.copy(center).addScaledVector(dir, d); camera.lookAt(center); camera.updateMatrixWorld(true);
    let ext = 0;                                       // tighten to the hull's projected box
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]){
      const p = new THREE.Vector3(x, y, z).project(camera); ext = Math.max(ext, Math.abs(p.x), Math.abs(p.y)); }
    camera.position.copy(center).addScaledVector(dir, d * Math.max(0.3, ext) * (opts.zoom || 1));
    controls.update(); dirty = true; }
  /* hardpoint pins (weapons and missiles first, then systems), numbered in that order */
  const order = {gun: 0, turret: 0, missile: 1, shield: 2, power: 3, cooler: 4, quantum: 5, radar: 6, cm: 7};
  const hps = (doc.ship.hardpoints || []).slice().sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || a.pos[0] - b.pos[0]);
  const pinLayer = document.createElement("div"); pinLayer.className = "m3d-pins"; host.appendChild(pinLayer);
  const pins = hps.map((h, i) => { const el = document.createElement("button"); el.className = "m3d-pin k-" + h.kind; el.textContent = i + 1; el.title = h.name;
    el.dataset.pin = h.name; el.addEventListener("click", e => { e.stopPropagation(); opts.onPin?.(h.name, h); }); pinLayer.appendChild(el);
    // the part in that port: a pin rides it when the gear or a door moves it (Aurora Mk II wing guns and missiles)
    const pm = parts.find(m => m.userData.path === h.name) || parts.find(m => m.userData.path?.startsWith(h.name + "/"));
    return {h, el, v: new THREE.Vector3(h.pos[0], h.pos[2], -h.pos[1]),       // game -> three (root rotation)
      pm, g: new THREE.Vector3(...h.pos), inv: pm ? pm.matrix.clone().invert() : null}; });
  let showPins = opts.pins !== false, sysPins = !!opts.systems;
  const _pg = new THREE.Vector3();
  function placePins(){
    const w = host.clientWidth, hgt = host.clientHeight;
    for (const p of pins){
      const on = showPins && (sysPins || p.h.kind === "gun" || p.h.kind === "missile" || p.h.kind === "turret");
      if (p.pm){ const g = _pg.copy(p.g).applyMatrix4(p.inv).applyMatrix4(p.pm.matrix); p.v.set(g.x, g.z, -g.y); }
      const s = p.v.clone().project(camera); const vis = on && s.z < 1 && Math.abs(s.x) < 1.05 && Math.abs(s.y) < 1.05;
      p.el.style.display = vis ? "" : "none";
      if (vis) p.el.style.transform = `translate(${((s.x + 1) / 2 * w).toFixed(1)}px,${((1 - s.y) / 2 * hgt).toFixed(1)}px)`;
    }
  }
  let alive = true, dirty = true, swapSeq = 0, paintSeq = 0;
  /* ---- hologram modes and markers (Ship Intel) ---- */
  const holoU = {uColor: {value: new THREE.Color(0x5fe3ff)}, uTime: {value: 0}, uBase: {value: .06}, uRim: {value: .85}, uScan: {value: .5}};
  const holoMat = new THREE.ShaderMaterial({uniforms: holoU, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <logdepthbuf_pars_fragment>
      uniform vec3 uColor; uniform float uTime, uBase, uRim, uScan; varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){
        #include <logdepthbuf_fragment>
         float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); f = pow(f, 2.4);
        float scan = 0.5 + 0.5 * sin(vW.y * 9.0 - uTime * 2.2); float band = smoothstep(0.985, 1.0, sin(vW.y * 0.35 - uTime * 0.9));
        float a = uBase + f * uRim + uScan * (scan * 0.05 + band * 0.18);
        gl_FragColor = vec4(uColor * (0.6 + f), clamp(a, 0.0, 1.0)); }`});
  const hidden = new THREE.MeshBasicMaterial({visible: false});
  const edgeMat = new THREE.LineBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .32, depthWrite: false, blending: THREE.AdditiveBlending});
  const holoRoot = new THREE.Group(); root.add(holoRoot); let edgesBuilt = false, holoMode = "solid";
  function drawnGeometry(m){            // only the groups the model really draws (the hull also holds NoDraw / damage proxies)
    const g = m.geometry, mats = [].concat(m.material), keep = [];
    for (const gr of g.groups.length ? g.groups : [{start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0}]){
      const mt = mats[gr.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0) continue;
      for (let i = gr.start; i < gr.start + gr.count; i++) keep.push(g.index ? g.index.getX(i) : i); }
    const out = new THREE.BufferGeometry(); out.setAttribute("position", g.attributes.position); out.setIndex(keep); return out;
  }
  /* the outlines are worked out in the mesh workers, one part at a time, and appear as they're done: on a big hull this
     took a few hundred ms in one go on the page (the hitch while a ship loads) */
  let edgeGen = 0;
  function clearEdges(){ holoRoot.clear(); edgesBuilt = false; edgeGen++; }
  function buildEdges(){
    if (edgesBuilt) return; edgesBuilt = true;
    const gen = ++edgeGen, list = [hull, ...parts].filter(Boolean);
    (async () => {
      for (const m of list){
        if (!alive || gen !== edgeGen) return;
        try { const sub = drawnGeometry(m); if (!sub.index.count) continue;
          const pos = sub.attributes.position.array, idx = sub.index.array;
          let lines = await edgesInWorker(new Float32Array(pos), idx.slice ? idx.slice() : Uint32Array.from(idx), 32);
          if (!alive || gen !== edgeGen) return;
          let eg;
          if (lines){ eg = new THREE.BufferGeometry(); eg.setAttribute("position", new THREE.BufferAttribute(lines, 3)); }
          else { eg = new THREE.EdgesGeometry(sub, 32); await new Promise(r => setTimeout(r, 0)); }   // no workers: here, yielding between parts
          const e = new THREE.LineSegments(eg, edgeMat); e.matrixAutoUpdate = false; e.matrix.copy(m.matrix); holoRoot.add(e); dirty = true; }
        catch(err){ /* a part too odd to outline: skip it */ } }
    })();
  }
  const grid = new THREE.Group(); scene.add(grid); grid.visible = false;
  { const r = R * 1.05, ring = (rad, op) => { const c = new THREE.Mesh(new THREE.RingGeometry(rad * .995, rad, 128), new THREE.MeshBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false}));
      c.rotation.x = -Math.PI / 2; return c; };
    const pg = new THREE.PolarGridHelper(r, 12, 4, 96, 0x5fe3ff, 0x5fe3ff); pg.material.transparent = true; pg.material.opacity = .12; pg.material.depthWrite = false; grid.add(pg);
    grid.add(ring(r, .35), ring(r * 1.08, .12)); grid.position.set(center.x, box.min.y - R * .08, center.z); }
  const origMats = new Map();
  function holo(mode, color){
    if (opts.holoOnly && mode === "solid") mode = "holo";   // built without its real materials: always the hologram
    holoMode = mode; holoU.uColor.value.set(color); edgeMat.color.set(color);
    for (const r of grid.children) (r.material.color || r.material.color)?.set?.(color);
    const all = [hull, ...parts, ...swapRoot.children].filter(Boolean);
    for (const m of all){
      if (!origMats.has(m)) origMats.set(m, m.material);
      const o = origMats.get(m);
      if (mode === "solid"){ m.material = o; continue; }
      m.material = Array.isArray(o) ? o.map(mt => !mt || mt.visible === false || mt.opacity === 0 ? hidden : holoMat) : holoMat;
    }
    if (mode !== "solid") buildEdges();
    occluder(mode === "holo");
    holoRoot.visible = mode !== "solid"; grid.visible = mode !== "solid";
    holoU.uBase.value = mode === "xray" ? .015 : .3; holoU.uRim.value = mode === "xray" ? .35 : 1.0; holoU.uScan.value = mode === "xray" ? .25 : .7;   // external: one skin layer (occluded), so a denser fill
    const bl = mode === "holo" ? THREE.NormalBlending : THREE.AdditiveBlending; if (holoMat.blending !== bl){ holoMat.blending = bl; holoMat.needsUpdate = true; }
    if (partSolid !== (mode === "holo")){ partSolid = mode === "holo"; for (const m of partMats.values()) m.dispose(); partMats.clear(); if (partMesh && partCols) setParts(partCols, partPick); }
    edgeMat.opacity = mode === "xray" ? .2 : .3;
    for (const k of marks) k.dot.material.opacity = mode === "xray" ? 1 : .9;
    dirty = true;
  }
  /* ---- What to shoot (Ship Intel): the hull drawn in flat colours, one per damage part ----
     cols: one entry per hull draw group (doc.ship.groups order): hex colour, or null for "not part of this view" (faint). */
  let partMesh = null, partCols = null, partPick = null, partMats = new Map(), partSolid = false;
  /* cols entries: "n:#rrggbb" a part in its tier colour, "s:#rrggbb" the isolated part, "d" dimmed, null = not shown.
     Drawn like the hologram (fresnel rim + faint fill + scanlines), tinted per part, so it reads as a tactical overlay. */
  const partMat = key => {
    if (partMats.has(key)) return partMats.get(key);
    const [k, hex] = key.split(":"), col = new THREE.Color(hex || "#3a6f8a");
    const P = partSolid ? (k === "s" ? [.72, 1.0, 1.15] : k === "d" ? [.07, .25, .35] : [.46, .8, .85])   // over the outer skin only: denser, normal blending
                        : (k === "s" ? [.34, 1.25, 1.0] : k === "d" ? [.012, .22, .25] : [.11, .95, .75]);   // X-ray: additive glow; fill, rim, brightness
    const m = new THREE.ShaderMaterial({uniforms: {uColor: {value: col}, uTime: holoU.uTime, uFill: {value: P[0]}, uRim: {value: P[1]}, uBright: {value: P[2]}},
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: partSolid ? THREE.NormalBlending : THREE.AdditiveBlending,
      vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      }`,
      fragmentShader: `#include <logdepthbuf_pars_fragment>
      uniform vec3 uColor; uniform float uTime, uFill, uRim, uBright; varying vec3 vN; varying vec3 vV; varying vec3 vW;
        void main(){
        #include <logdepthbuf_fragment>
         float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
          float scan = 0.5 + 0.5 * sin(vW.y * 9.0 - uTime * 2.2); float band = smoothstep(0.985, 1.0, sin(vW.y * 0.35 - uTime * 0.9));
          float a = uFill + f * uRim * 0.75 + (scan * 0.035 + band * 0.12) * uBright;
          gl_FragColor = vec4(uColor * uBright * (0.55 + f * 0.9), clamp(a, 0.0, 1.0)); }`});
    m.userData.pick = k !== "d"; partMats.set(key, m); return m;
  };
  function setParts(cols, onPick){
    partPick = onPick || null; partCols = cols;
    if (!hull) return;
    if (!cols){ if (partMesh){ root.remove(partMesh); partMesh.geometry.dispose(); partMesh = null; } hull.visible = true; dirty = true; return; }
    const o = origMats.get(hull) || hull.material, mats = [], idx = new Map(), G = hull.geometry;
    const g = new THREE.BufferGeometry(); for (const k in G.attributes) g.setAttribute(k, G.attributes[k]); g.setIndex(G.index);
    G.groups.forEach((gr, k) => { const mt = [].concat(o)[gr.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0) return;
      const c = cols[k]; if (c == null) return;
      if (!idx.has(c)){ idx.set(c, mats.length); mats.push(partMat(c)); }
      g.addGroup(gr.start, gr.count, idx.get(c)); g.groups[g.groups.length - 1].src = k; });
    if (partMesh){ root.remove(partMesh); partMesh.geometry.dispose(); }
    partMesh = new THREE.Mesh(g, mats); partMesh.matrixAutoUpdate = false; partMesh.matrix.copy(hull.matrix); partMesh.renderOrder = 2;
    root.add(partMesh); hull.visible = false; dirty = true;
  }
  /* external hologram: an invisible depth-only copy of the model drawn first, so only the outer skin shows (no see-through
     interior); X-ray leaves it off */
  const depthMat = new THREE.ShaderMaterial({colorWrite: false, depthWrite: true, side: THREE.DoubleSide,     // pushed a hair away from the camera so the skin itself still passes
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); mv.xyz *= 1.002; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <logdepthbuf_pars_fragment>
      void main(){
      #include <logdepthbuf_fragment>
      gl_FragColor = vec4(0.0); }`});
  let occl = null;
  function occluder(on){
    if (on && !occl){ occl = new THREE.Group(); occl.renderOrder = -1;
      for (const m of [hull, ...parts].filter(Boolean)){ try { const og = origMats.get(m) || m.material, save = m.material; m.material = og;
          const sub = drawnGeometry(m); m.material = save; if (!sub.index.count) continue;
          const c = new THREE.Mesh(sub, depthMat); c.matrixAutoUpdate = false; c.matrix.copy(m.matrix); c.renderOrder = -1; occl.add(c); } catch(e){} }
      root.add(occl); }
    if (occl) occl.visible = on; dirty = true;
  }
  { const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let downAt = null;
    const hit = e => { const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      ray.setFromCamera(ndc, camera); root.updateMatrixWorld(true); const h = ray.intersectObject(partMesh, false).find(x => x.face && partMesh.material[x.face.materialIndex]?.userData.pick);
      if (!h) return -1; const at = h.faceIndex * 3; const gr = partMesh.geometry.groups.find(q => at >= q.start && at < q.start + q.count); return gr ? gr.src : -1; };
    renderer.domElement.addEventListener("pointerdown", e => { downAt = [e.clientX, e.clientY]; });
    renderer.domElement.addEventListener("pointerup", e => { if (!partMesh || !partPick || !downAt) return;
      if (Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return; partPick(hit(e), "click"); });
    renderer.domElement.addEventListener("pointermove", e => { if (!partMesh || !partPick || e.buttons) return; partPick(hit(e), "hover", e.offsetX, e.offsetY); });
    renderer.domElement.addEventListener("pointerleave", () => { if (partMesh && partPick) partPick(-1, "hover"); }); }
  /* ---- deploy animation (ship.anim from pose_anim.py: the game's own fold/unfold, sampled; the model is built deployed) ----
     per frame and moving node, D = W(t)·W_built⁻¹ in game space: hull vertices of that node and the parts hung on it follow D */
  const AN = doc.ship.anim || null;
  let animT = 1, animTo = 1, animPrev = 0, AV = null;
  function animPrep(){
    if (AV || !AN || !hull) return AV;
    const G = hull.geometry;
    AV = {verts: hullRuns(AN.nodes), pos: G.attributes.position.array.slice(), nrm: G.attributes.normal ? G.attributes.normal.array.slice() : null,
      parts: parts.map(m => [m, m.matrix.clone(), AN.nodes[doc.parts.find(p => p.path === m.userData.path)?.anchor]]).filter(x => x[2]),
      skins: skinRuns(S => S.tl !== "gear" && S.tl !== "open")};
    return AV;
  }
  function skinRuns(want){                                                   // rigged parts' own copies, with their rest positions
    return Object.entries(SKN).filter(([, S]) => want(S)).map(([mid, S]) => { const pm = parts.find(m => m.userData.mesh === mid), g = pm?.geometry; if (!g) return null;
      pm.frustumCulled = false;   // it moves past its rest bounds while animating
      return {S, g, pos: g.attributes.position.array.slice(), nrm: g.attributes.normal ? g.attributes.normal.array.slice() : null}; }).filter(Boolean);
  }
  function hullRuns(nodeMap, skip){                                          // hull vertices of each moving node (one owner per vertex)
    const G = hull.geometry, nodes = doc.ship.nodes || [], I = G.index, by = new Map(), seen = new Uint8Array(G.attributes.position.count);
    doc.ship.groups.forEach(([first, count], k) => { const n = nodes[k]; if (n == null || !nodeMap[n] || (skip && skip[n])) return;
      let L = by.get(n); if (!L){ L = []; by.set(n, L); }
      for (let i = first; i < first + count; i++){ const v = I.getX(i); if (!seen[v]){ seen[v] = 1; L.push(v); } } });
    return [...by].map(([n, L]) => { const vs = Uint32Array.from(L); let lo = Infinity, hi = -1; for (const v of vs){ if (v < lo) lo = v; if (v > hi) hi = v; } return [nodeMap[n], vs, lo, hi]; });
  }
  /* A moving run only re-sends its own stretch of the vertex buffer to the GPU, not the whole hull (a big hull re-uploaded every
     frame halved the frame rate while gear moved, e.g. Apollo; KinaImma 2026-12-03) */
  function sendRanges(attr, ranges){
    if (!attr) return;            // ranges add up until the next draw uploads them (three clears them then), so gear and doors moving
    for (const [lo, hi] of ranges) attr.addUpdateRange(lo * 3, (hi - lo + 1) * 3);
    attr.needsUpdate = true;      // in the same frame both reach the GPU
  }
  function applySkins(list, t){                                              // rigged parts: each main bone's run of vertices, in the part's own space
    for (const K of list){
      const [s0, s1] = K.S.span || [0, 1], tt = Math.max(0, Math.min(1, (Math.max(0, Math.min(1, t)) - s0) / Math.max(1e-6, s1 - s0)));
      const SF = K.S.frames, sf = tt * (SF - 1), j0 = Math.floor(sf), j1 = Math.min(SF - 1, j0 + 1), su = sf - j0;
      const P2 = K.g.attributes.position, N2 = K.g.attributes.normal, qa = P2.array, qn = N2 && N2.array;
      for (const [first, count, arr] of K.S.bones){
        for (let j = 0; j < 12; j++) _D[j] = arr[j0 * 12 + j] * (1 - su) + arr[j1 * 12 + j] * su; const d = _D;
        for (let v = first; v < first + count; v++){ const o = v * 3, x = K.pos[o], y = K.pos[o + 1], z = K.pos[o + 2];
          qa[o] = d[0] * x + d[1] * y + d[2] * z + d[3]; qa[o + 1] = d[4] * x + d[5] * y + d[6] * z + d[7]; qa[o + 2] = d[8] * x + d[9] * y + d[10] * z + d[11];
          if (qn && K.nrm){ const a = K.nrm[o], b = K.nrm[o + 1], c = K.nrm[o + 2]; qn[o] = d[0] * a + d[1] * b + d[2] * c; qn[o + 1] = d[4] * a + d[5] * b + d[6] * c; qn[o + 2] = d[8] * a + d[9] * b + d[10] * c; } }
      }
      if (!K.rng){ let lo = Infinity, hi = -1; for (const [first, count] of K.S.bones){ lo = Math.min(lo, first); hi = Math.max(hi, first + count - 1); } K.rng = [[lo, hi]]; }
      sendRanges(P2, K.rng); sendRanges(N2, K.rng);
    }
  }
  function applyHull(runs, base, D){
    const P = hull.geometry.attributes.position, N = hull.geometry.attributes.normal, pa = P.array, na = N && N.array;
    for (const [arr, vs] of runs){
      const d = D(arr);
      for (let k = 0; k < vs.length; k++){ const o = vs[k] * 3, x = base.pos[o], y = base.pos[o + 1], z = base.pos[o + 2];
        pa[o] = d[0] * x + d[1] * y + d[2] * z + d[3]; pa[o + 1] = d[4] * x + d[5] * y + d[6] * z + d[7]; pa[o + 2] = d[8] * x + d[9] * y + d[10] * z + d[11];
        if (na && base.nrm){ const a = base.nrm[o], b = base.nrm[o + 1], c = base.nrm[o + 2]; na[o] = d[0] * a + d[1] * b + d[2] * c; na[o + 1] = d[4] * a + d[5] * b + d[6] * c; na[o + 2] = d[8] * a + d[9] * b + d[10] * c; } }
    }
    const rng = runs.map(r => [r[2], r[3]]).filter(r => r[1] >= r[0]);
    sendRanges(P, rng); sendRanges(N, rng);
  }
  function settled(list){                                                   // bounds once the motion stops (not every frame)
    hull?.geometry.computeBoundingSphere();
    for (const K of list || []) K.g.computeBoundingSphere();
  }
  const _D = new Float32Array(12), _M = new THREE.Matrix4();
  function animApply(t){
    const A = animPrep(); if (!A) return;
    const F = AN.frames, f = Math.max(0, Math.min(1, t)) * (F - 1), i0 = Math.floor(f), i1 = Math.min(F - 1, i0 + 1), u = f - i0;
    const D = arr => { for (let j = 0; j < 12; j++) _D[j] = arr[i0 * 12 + j] * (1 - u) + arr[i1 * 12 + j] * u; return _D; };
    applyHull(A.verts, A, D);
    for (const [m, base, arr] of A.parts){ const d = D(arr); _M.set(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], d[10], d[11], 0, 0, 0, 1); m.matrix.multiplyMatrices(_M, base); }
    applySkins(A.skins, t);
    if (edgesBuilt){ clearEdges(); }                  // outlines are rebuilt for the new pose when it settles
    if (occl){ root.remove(occl); occl = null; }
    dirty = true;
  }
  function animStep(now){
    if (animT === animTo) return;
    const dt = animPrev ? (now - animPrev) / 1000 : 0; animPrev = now;
    animT = animTo > animT ? Math.min(animTo, animT + dt / 3) : Math.max(animTo, animT - dt / 3);     // about 3 s end to end
    animApply(animT);
    if (animT === animTo){ animPrev = 0; settled(AV?.skins); if (holoMode !== "solid"){ buildEdges(); occluder(holoMode === "holo"); } opts.onAnim?.(animT); }
  }
  /* ---- landing gear (gear_parts.py): its own timeline, t = 0 retracted (as built, in flight) → 1 deployed. Gear rigs bend per
     bone (ship.skin entries with tl "gear"); the hull's gear doors move per node, D(t) = W(t)·W(0)⁻¹. Nodes the deploy animation
     owns are left to it, and the gear parts ride their anchor with Fold / Unfold like any other part. */
  const GR = doc.ship.gear || null;
  let gearT = 0, gearTo = 0, gearPrev = 0, GRV = null;
  function gearPrep(){
    if (GRV || !GR) return GRV;
    const G = hull?.geometry;
    GRV = {verts: hull ? hullRuns(GR.nodes || {}, AN && AN.nodes) : [], pos: G ? G.attributes.position.array.slice() : null, nrm: G?.attributes.normal ? G.attributes.normal.array.slice() : null,
      skins: skinRuns(S => S.tl === "gear"),
      // parts hung on a hull node the gear moves ride it, as in the game (Reclaimer: the landing pads and thrusters on
      // its engines, which swing down; Carrack: the feet on its wings; KinaImma, 2026-12-06)
      parts: parts.map(m => { const a = doc.parts.find(p => p.path === m.userData.path)?.anchor;
        return [m, m.matrix.clone(), a != null && !(AN?.nodes || {})[a] ? (GR.nodes || {})[a] : null]; }).filter(x => x[2])};
    return GRV;
  }
  function gearApply(t){
    const A = gearPrep(); if (!A) return;
    const F = GR.frames, f = Math.max(0, Math.min(1, t)) * (F - 1), i0 = Math.floor(f), i1 = Math.min(F - 1, i0 + 1), u = f - i0;
    const D = arr => { for (let j = 0; j < 12; j++) _D[j] = arr[i0 * 12 + j] * (1 - u) + arr[i1 * 12 + j] * u; return _D; };
    if (hull && A.verts.length) applyHull(A.verts, A, D);
    for (const [m, base, arr] of A.parts){ const d = D(arr); _M.set(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], d[10], d[11], 0, 0, 0, 1); m.matrix.multiplyMatrices(_M, base); }
    applySkins(A.skins, t);
    if (edgesBuilt){ clearEdges(); }
    if (occl){ root.remove(occl); occl = null; }
    dirty = true;
  }
  function gearStep(now){
    if (gearT === gearTo) return;
    const dt = gearPrev ? (now - gearPrev) / 1000 : 0; gearPrev = now;
    const span = Math.max(1.5, Math.min(5, GR.len || 3));                       // the game's own clip length, within reason
    gearT = gearTo > gearT ? Math.min(gearTo, gearT + dt / span) : Math.max(gearTo, gearT - dt / span);
    gearApply(gearT);
    if (gearT === gearTo){ gearPrev = 0; settled(GRV?.skins); if (holoMode !== "solid"){ buildEdges(); occluder(holoMode === "holo"); } opts.onGear?.(gearT); }
  }
  /* ---- doors, ramps and lifts (openings.go): ship.open.groups, each its own timeline like the gear, t = 0 closed (as built:
     pictures stay closed) → 1 open. Group 0 is Open all (the game's Open Exterior), the rest are the ship's specials. Hull
     nodes move per node, door items bend per node (ship.skin entries with tl "open" and their group g), and parts hung on a
     moving hull node ride it. */
  const OP = doc.ship.open || null, OPS = (OP?.groups || []).map(() => ({t: 0, to: 0, prev: 0, V: null}));
  function openPrep(i){
    const st = OPS[i]; if (st.V) return st.V;
    const g = OP.groups[i], G = hull?.geometry, skip = Object.assign({}, AN?.nodes || {}, GR?.nodes || {});
    st.V = {verts: hull ? hullRuns(g.nodes || {}, skip) : [], pos: G ? G.attributes.position.array.slice() : null, nrm: G?.attributes.normal ? G.attributes.normal.array.slice() : null,
      parts: parts.map(m => [m, m.matrix.clone(), (g.nodes || {})[doc.parts.find(p => p.path === m.userData.path)?.anchor]]).filter(x => x[2]),
      skins: skinRuns(S => S.tl === "open" && S.g === i)};
    return st.V;
  }
  function openApply(i, t){
    const A = openPrep(i), F = OP.frames, f = Math.max(0, Math.min(1, t)) * (F - 1), i0 = Math.floor(f), i1 = Math.min(F - 1, i0 + 1), u = f - i0;
    const D = arr => { for (let j = 0; j < 12; j++) _D[j] = arr[i0 * 12 + j] * (1 - u) + arr[i1 * 12 + j] * u; return _D; };
    if (hull && A.verts.length) applyHull(A.verts, A, D);
    for (const [m, base, arr] of A.parts){ const d = D(arr); _M.set(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7], d[8], d[9], d[10], d[11], 0, 0, 0, 1); m.matrix.multiplyMatrices(_M, base); }
    applySkins(A.skins, t);
    if (edgesBuilt){ clearEdges(); }
    if (occl){ root.remove(occl); occl = null; }
    dirty = true;
  }
  function openStep(now){
    OPS.forEach((st, i) => {
      if (st.t === st.to) return;
      const dt = st.prev ? (now - st.prev) / 1000 : 0; st.prev = now;
      const span = Math.max(1.5, Math.min(5, OP.groups[i].len || 3));
      st.t = st.to > st.t ? Math.min(st.to, st.t + dt / span) : Math.max(st.to, st.t - dt / span);
      openApply(i, st.t);
      if (st.t === st.to){ st.prev = 0; settled(st.V?.skins); if (holoMode !== "solid" && OPS.every(x => x.t === x.to)){ buildEdges(); occluder(holoMode === "holo"); } opts.onOpen?.(i, st.t); }
    });
  }
  // moves are measured from the pose the hull is built in (its rest pose): where a clip's first frame isn't that pose
  // (Carrack: the wing sensors rest extended and fly retracted), the closed state is put in place now
  const startsMoved = nodes => Object.values(nodes || {}).some(a => Math.abs(a[0] - 1) + Math.abs(a[5] - 1) + Math.abs(a[10] - 1) + Math.abs(a[3]) + Math.abs(a[7]) + Math.abs(a[11]) > 1e-3);
  if (GR && startsMoved(GR.nodes)) gearApply(0);
  OP?.groups.forEach((g, i) => { if (startsMoved(g.nodes)) openApply(i, 0); });
  const markLayer = document.createElement("div"); markLayer.className = "m3d-marks"; host.appendChild(markLayer);
  const markRoot = new THREE.Group(); root.add(markRoot); const marks = []; const MCOL = {power: 0xff5a4a, quantum: 0xffb03a, shield: 0x6fb8ff, cooler: 0x7ef0ff, radar: 0xc99bff,
    door: 0x7dff9a, breach: 0x7dff9a, airlock: 0x7dff9a, dock: 0x7dff9a, lift: 0x7dff9a, hatch: 0x7dff9a, cockpit: 0x7dff9a};
  function markers(list, onMark){
    markRoot.clear(); markLayer.innerHTML = ""; marks.length = 0;
    const s = Math.max(.25, R * .012);
    for (const m of list){
      const col = MCOL[m.kind] ?? 0xffffff, size = s * (m.primary ? 1.6 : 1);
      const dot = new THREE.Mesh(new THREE.OctahedronGeometry(size), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .9, depthTest: false, depthWrite: false}));
      dot.position.set(...m.pos); dot.renderOrder = 10; markRoot.add(dot);
      let ring = null;
      if (m.primary){ ring = new THREE.Mesh(new THREE.RingGeometry(size * 1.9, size * 2.3, 40), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .8, depthTest: false, depthWrite: false, side: THREE.DoubleSide}));
        ring.position.copy(dot.position); ring.renderOrder = 10; markRoot.add(ring); }
      const el = document.createElement("button"); el.className = `m3d-mk k-${m.kind}${m.primary ? " pri" : ""}${m.minor ? " minor" : ""}`; el.innerHTML = `<i></i><span>${m.label}</span>`;
      el.dataset.mk = m.key; el.addEventListener("click", e => { e.stopPropagation(); onMark?.(m.key); }); markLayer.appendChild(el);
      marks.push({m, el, dot, ring, v: new THREE.Vector3(m.pos[0], m.pos[2], -m.pos[1])});
    }
    root.updateMatrixWorld(true); dirty = true;
  }
  let markFilter = null;
  function placeMarks(t){
    const w = host.clientWidth, hgt = host.clientHeight;
    for (const k of marks){
      const show = !markFilter || markFilter(k.m);
      k.dot.visible = show; if (k.ring){ k.ring.visible = show; k.ring.quaternion.copy(camera.quaternion); k.ring.quaternion.premultiply(root.quaternion.clone().invert()); const p = 1 + .25 * Math.sin(t * 3); k.ring.scale.setScalar(p); k.ring.material.opacity = .5 + .35 * Math.cos(t * 3); }
      const s = k.v.clone().project(camera); const vis = show && s.z < 1 && Math.abs(s.x) < 1.05 && Math.abs(s.y) < 1.05;
      k.el.style.display = vis ? "" : "none";
      if (vis) k.el.style.transform = `translate(${((s.x + 1) / 2 * w).toFixed(1)}px,${((1 - s.y) / 2 * hgt).toFixed(1)}px)`;
    }
  }
  /* ---- shield wall (the Deck's active-vehicle hologram): a ring of upright panels around the ship, one per shield face,
     brighter the fuller the face; a face that drops flares red and fades back. A hull hit flashes the whole hologram red.
     Faces are matched to directions by the order the telemetry sends them, assumed front, back, left, right (then top,
     bottom, which have no wall panel). */
  let SW = null, flashT = -1e9, flashCol = new THREE.Color(0xff3b3b), baseCol = new THREE.Color(0x5fe3ff);
  const swMat = () => new THREE.ShaderMaterial({uniforms: {uColor: {value: new THREE.Color(0x5fe3ff)}, uA: {value: .5}, uHit: {value: 0}, uTime: holoU.uTime},
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 uColor; uniform float uA, uHit, uTime; varying vec2 vUv;
      void main(){ float h = 1.0 - vUv.y; float fade = pow(h, 1.6);
        float lines = 0.75 + 0.25 * step(0.5, fract(vUv.y * 26.0 - uTime * 0.6));
        float edge = smoothstep(0.0, 0.04, vUv.x) * smoothstep(1.0, 0.96, vUv.x);
        vec3 c = mix(uColor, vec3(1.0, 0.16, 0.12), clamp(uHit, 0.0, 1.0));
        float a = (uA * 0.55 + uHit * 0.9) * fade * lines * edge + h * h * 0.08 * uA;
        gl_FragColor = vec4(c * (1.0 + uHit * 0.6), clamp(a, 0.0, 1.0)); }`});
  function buildShieldWall(n){
    if (SW){ scene.remove(SW.group); SW.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); SW = null; }
    if (!n) return;
    const sz = box.getSize(new THREE.Vector3()), rad = Math.max(sz.x, sz.z) * .62, h = Math.max(sz.y * 1.1, rad * .45);
    const group = new THREE.Group(); group.position.set(center.x, box.min.y - R * .02, center.z); scene.add(group);
    const centre = [Math.PI, 0, Math.PI * 1.5, Math.PI * .5];          // front (-Z), back (+Z), left (-X), right (+X): CylinderGeometry theta 0 = +Z
    const faces = [];
    for (let i = 0; i < Math.min(4, n); i++){
      const span = Math.PI / 2 * .94, g = new THREE.CylinderGeometry(rad, rad, h, 32, 1, true, centre[i] - span / 2, span);
      g.translate(0, h / 2, 0); const m = new THREE.Mesh(g, swMat()); group.add(m); faces.push({m, v: 1, hit: 0});
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(rad * .985, rad, 128), new THREE.MeshBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .45, side: THREE.DoubleSide, depthWrite: false}));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .01; group.add(ring);
    const ticks = [];                                                    // a tick ring just outside the wall
    for (let i = 0; i < 72; i++){ const a = i / 72 * Math.PI * 2, l = i % 6 ? .03 : .08; ticks.push(Math.cos(a) * rad * 1.04, 0, Math.sin(a) * rad * 1.04, Math.cos(a) * rad * (1.04 + l), 0, Math.sin(a) * rad * (1.04 + l)); }
    const tg = new THREE.BufferGeometry(); tg.setAttribute("position", new THREE.Float32BufferAttribute(ticks, 3));
    const tk = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .35, depthWrite: false})); tk.position.y = .01; group.add(tk);
    SW = {group, faces, ring, tk, n};
  }
  function shieldStep(t){
    let busy = false; const now = t / 1000;
    if (SW) for (const f of SW.faces){ if (f.hit > 0.001){ f.hit *= .93; busy = true; } else f.hit = 0; f.m.material.uniforms.uHit.value = f.hit; }
    const k = (now - flashT) / 1.4;
    if (k >= 0 && k <= 1.05){ const e = Math.min(1, k); const c = flashCol.clone().lerp(baseCol, e * e); holoU.uColor.value.copy(c); edgeMat.color.copy(c); busy = true; }
    return busy;
  }
  const resize = () => { const w = host.clientWidth || 300, h = host.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); setView(opts.view || "34");
  renderer.domElement.addEventListener("pointerdown", () => host.classList.add("touched"), {once: true});
  controls.addEventListener("change", () => { dirty = true; });
  if (opts.holo){ holo(opts.holo, opts.holoColor ?? 0x5fe3ff); baseCol.set(opts.holoColor ?? 0x5fe3ff); }   // the hologram from the first frame: only its shaders compile
  if (renderer.extensions.has("KHR_parallel_shader_compile")) try { await renderer.compileAsync(scene, camera); } catch(e){}   // shaders compile in the background where the GPU driver can (no first-frame freeze)
  let lastT = 0, paused = false;
  (function loop(t = 0){ if (!alive) return; requestAnimationFrame(loop); if (paused) return;
    // hologram shimmer and pulsing rings at ~30 fps, ~8 fps while the window is in the background (the game in front)
    const anim = (holoMode !== "solid" || marks.some(k => k.ring)) && t - lastT > (document.body.classList.contains("el-bg") ? 125 : 33);
    if (anim){ lastT = t; holoU.uTime.value = t / 1000; dirty = true; }
    animStep(t); gearStep(t); openStep(t); if (shieldStep(t)) dirty = true;
    if (controls.update() || dirty){ renderer.render(scene, camera); placePins(); placeMarks(t / 1000); dirty = false; } })();
  opts.onBusy?.(false);
  if (rd){ rd.progress(1);
    rd.line(`shader ${renderer.info.programs?.length || 0} programs ready${renderer.extensions.has("KHR_parallel_shader_compile") ? " (compiled in parallel)" : ""}`);
    rd.line("ready"); setTimeout(() => rd.done(), 250); }
  /* interior (Ether Link 3, built from the game's object containers): streamed in after the hull, in small batches so
     the view stays responsive; hidden with setInterior(false). Only when asked: loadInterior() (Shipyard's Interior
     button, after its warning), or opts.interior at once; missing (shipped data, or none) = nothing happens. */
  const intRoot = new THREE.Group(); root.add(intRoot);
  let intN = 0, intState = "none", intLoad = null;           // none → loading → ready | empty
  const startInterior = async () => {
    intState = "loading"; opts.onInterior?.(0);
    const rd = opts.readout === false || opts.snap ? null : readout(host, `LOADING ${id.replace(/_/g, " ").toUpperCase()} INTERIOR`);
    rd?.mini();
    rd?.line(`fetch  item/interior.${id}.json.gz`);
    const slowI = setTimeout(() => { rd?.line("build  interior not cached: reading the game files"); rd?.serverLog(true); }, 350);
    const d = await fetch(url(`item/interior.${id}.json.gz`)).then(r => r.ok ? r.json() : null).catch(() => null);
    clearTimeout(slowI); rd?.serverLog(false);
    if (!d?.interior?.length || !alive){ intState = "empty"; rd?.line("interior none"); rd?.done(); opts.onInterior?.(0); return; }
    rd?.line(`interior ${d.interior.length.toLocaleString()} pieces · ${Object.keys(d.items || {}).length.toLocaleString()} distinct`);
    if (d.means){ Object.assign(EXTRA_MEANS, d.means); Object.assign(means, d.means); }
    /* {items: {id: piece}, interior: [{item, place}]}: each distinct piece built once, then shared by every placement
       (same geometry and materials; an Idris has 1,594 pieces placed 11,244 times) */
    const tpl = new Map();
    const one = async p => {
      if (!d.items) return build(Object.assign({}, p));                       // older documents: the piece inline
      let t = tpl.get(p.item);
      if (t === undefined){
        const it = d.items[p.item];
        t = it ? build(Object.assign({}, it, it.mat !== undefined && d.mats ? {materials: d.mats[it.mat]} : {})) : Promise.resolve(null);
        tpl.set(p.item, t); }
      const m0 = await t; if (!m0) return null;
      const m = new THREE.Mesh(m0.geometry, m0.material); m.matrixAutoUpdate = false; m.matrix.fromArray(p.place); m.userData.mesh = d.items[p.item]?.mesh; return m;
    };
    /* each batch is built off to the side, its new shaders compiled in the background (KHR_parallel_shader_compile:
       a new material compiled on the next frame froze the view for a moment, every batch), then shown; and the page
       gets the main thread back every few ms so it stays usable while a big interior streams in */
    const par = renderer.extensions.has("KHR_parallel_shader_compile");
    const breathe = () => new Promise(r => setTimeout(r, 0));
    for (let i = 0; i < d.interior.length && alive; i += 48){
      const batch = new THREE.Group();
      for (const m of await Promise.all(d.interior.slice(i, i + 48).map(one))) if (m){ m.userData.interior = true; batch.add(m); intN++; }
      await breathe();
      if (par && batch.children.length) try { await renderer.compileAsync(batch, camera, scene); } catch(e){}
      if (!alive) break;
      while (batch.children.length) intRoot.add(batch.children[0]);
      intRoot.updateMatrixWorld(true); dirty = true; opts.onInteriorProgress?.(intN, d.interior.length);
      if (rd){ rd.progress(intN / d.interior.length); if (i % 320 === 0) rd.line(`interior ${intN.toLocaleString()} / ${d.interior.length.toLocaleString()}`); }
      await new Promise(r => setTimeout(r, 0)); }
    intState = "ready"; rd?.line("interior ready"); rd?.done();
    opts.onInterior?.(intN);
  };
  if (opts.interior) intLoad = startInterior();
  return {
    doc, setView, hardpoints: hps,
    get interior(){ return intN ? {on: intRoot.visible, pieces: intN} : null; },
    /* "none" (not asked for), "loading", "ready" or "empty" (this ship has none) */
    get interiorState(){ return intState; },
    loadInterior(){ return intLoad ||= startInterior(); },
    setInterior(on){ intRoot.visible = !!on; dirty = true; },
    xray(on){ if (hull) hull.visible = !on; for (const m of parts) m.visible = !on; dirty = true; },   // interior only (checks)
    /* checks: the camera at eye, looking at at (game space, metres) */
    /* debug: what's under a canvas pixel (interior pieces and parts), nearest first */
    pick(x, y){ const r = renderer.domElement.getBoundingClientRect(), rc = new THREE.Raycaster();
      rc.setFromCamera(new THREE.Vector2(x / r.width * 2 - 1, -(y / r.height) * 2 + 1), camera); root.updateMatrixWorld(true);
      return rc.intersectObject(root, true).slice(0, 6).map(h => { const mt = Array.isArray(h.object.material) ? h.object.material[h.face?.materialIndex] : h.object.material;
        return [h.object.userData.mesh || h.object.userData.path || h.object.name, mt?.name || mt?.type, +h.distance.toFixed(2), mt?.color?.getHexString?.(), mt?.metalness, h.uv && [+h.uv.x.toFixed(3), +h.uv.y.toFixed(3)]]; }); },
    look(eye, at){ camera.position.set(eye[0], eye[2], -eye[1]); controls.target.set(at[0], at[2], -at[1]); controls.update(); dirty = true; },
    get interiorReady(){ return intLoad || Promise.resolve(); },
    bounds: {min: [box.min.x, -box.max.z, box.min.y], max: [box.max.x, -box.min.z, box.max.y]},   // game space
    /* "port/" hides only what sits in that port (a swapped gun on its mount); "port" hides the port's part and everything in it */
    /* swapped weapons on the model: [{uuid, path}] for a gun or rack at a part path ("hardpoint_gun_nose/hardpoint_class_2",
       "hardpoint_missilerack_x"), or {uuid, rack: {path, uuid}, tube} for a missile in tube n of a (possibly swapped) rack.
       The new part goes where the stock part sat; with no stock part there, on the parent's attach node or the hardpoint. */
    /* a paint (item/paints.<id>.json.gz entry): its tint palette, and its own material when it has one (liveries).
       Parts that wear the ship's default palette (thrusters, wings...) take the paint's palette too. null = stock. */
    async setPaint(p){
      const my = ++paintSeq;
      if (p?.means){ Object.assign(EXTRA_MEANS, p.means); if (means) Object.assign(means, p.means); }   // built live: its layers' brightness
      const recolor = async (m, it) => {
        const n = m.material.length, mats = [];
        for (let i = 0; i < n; i++) mats.push(await window.makeMat2(it, i, ctx));
        prepDecals(m.geometry, mats);
        return mats;
      };
      const jobs = [];
      if (hull){
        const useMats = p?.materials && p.materials.length >= hull.material.length ? p.materials : doc.ship.materials;
        // slots the paint fills with a material of its own (livery decals: Dying Star's graffiti in the stock decal_placeholder)
        const livery = new Set(useMats === doc.ship.materials ? [] : useMats.map((x, i) => x?.name !== doc.ship.materials[i]?.name ? i : -1).filter(i => i >= 0));
        jobs.push([hull, Object.assign({}, doc.ship, {palette: p?.palette || doc.ship.palette, materials: useMats, livery})]);
      }
      for (const m of parts){ const it = doc.parts.find(x => x.path === m.userData.path);
        if (it && it.palette && sameJSON(it.palette, doc.ship.palette)) jobs.push([m, Object.assign({}, it, {palette: p?.palette || doc.ship.palette})]); }
      const done = await Promise.all(jobs.map(async ([m, it]) => [m, await recolor(m, it)]));
      if (my !== paintSeq) return;
      for (const [m, mats] of done){ const old = m.material; m.material = mats; for (const x of old) x?.dispose?.(); }
      dirty = true;
    },
    snapshot(){ renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
    async setSwaps(list){
      const my = ++swapSeq;
      const built = [];
      const stockAt = p => doc.parts.find(x => x.path === p);
      const hpMatrix = name => { const h = (doc.ship.hardpoints || []).find(x => x.name.toLowerCase() === String(name).toLowerCase()); if (!h) return null;
        const f = new THREE.Vector3(...h.fwd), u = new THREE.Vector3(...h.up), x = new THREE.Vector3().crossVectors(f, u).normalize();
        return new THREE.Matrix4().makeBasis(x, f, u).setPosition(...h.pos); };
      async function base(path){
        const st = stockAt(path); if (st) return new THREE.Matrix4().fromArray(st.place);
        const i = path.lastIndexOf("/");
        if (i > 0){ const parent = stockAt(path.slice(0, i)), leaf = path.slice(i + 1).toLowerCase();
          if (parent){ const pd = await getWeapon(parent.item), a = (pd?.attach || []).find(a => a.port.toLowerCase() === leaf);
            if (a) return new THREE.Matrix4().fromArray(parent.place).multiply(new THREE.Matrix4().fromArray(a.m)); } }
        return hpMatrix(path.split("/")[0]);
      }
      for (const s of list || []){
        const w = await weaponFor(s.uuid); if (!w) continue;
        let B = null;
        if (s.rack){ const rb = await base(s.rack.path); const rd = s.rack.uuid ? await weaponFor(s.rack.uuid) : (stockAt(s.rack.path) ? await getWeapon(stockAt(s.rack.path).item) : null);
          const a = rd?.attach?.[s.tube]; if (rb && a) B = rb.clone().multiply(new THREE.Matrix4().fromArray(a.m)); }
        else if (s.path) B = await base(s.path);
        if (!B) continue;
        for (const p of w.parts){ const m = await buildPlaced(p, B.clone().multiply(new THREE.Matrix4().fromArray(p.place)), ctx); if (m) built.push(m); }
      }
      if (my !== swapSeq) return;
      for (const m of [...swapRoot.children]){ swapRoot.remove(m); m.geometry.dispose(); }
      for (const m of built) swapRoot.add(m);
      dirty = true;
    },
    setHidden(paths){ const P = [...paths]; for (const m of parts) m.visible = !P.some(p => p.endsWith("/") ? m.userData.path.startsWith(p) : m.userData.path === p || m.userData.path.startsWith(p + "/")); dirty = true; },
    setPins(on, systems){ showPins = on; sysPins = !!systems; dirty = true; },
    /* Cargo planner: the ship's cargo grids and the boxes packed in them.
       grids: [{m (grid attach matrix, game space, column-major), cells: [x, y, z] SCU, boxes: [{x, y, z, w, d, h, color, key, label}]}]
       A grid's node sits at the middle of its floor; cell (0,0,0) is its port-aft-bottom corner, 1 SCU = 1.25 m. */
    setCargo(grids){
      cargoRoot.clear(); cargoBoxes.length = 0;
      const U = 1.25, unit = new THREE.BoxGeometry(1, 1, 1), edges = new THREE.EdgesGeometry(unit);
      for (const g of grids || []){
        const G = new THREE.Group(); G.matrixAutoUpdate = false; G.matrix.fromArray(g.m); cargoRoot.add(G);
        const [cx, cy, cz] = g.cells, ox = -cx * U / 2, oy = -cy * U / 2;
        const frame = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({color: 0x9fe8ff, transparent: true, opacity: .55, depthTest: false}));
        frame.scale.set(cx * U, cy * U, cz * U); frame.position.set(0, 0, cz * U / 2); frame.renderOrder = 3; G.add(frame);
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(cx * U, cy * U), new THREE.MeshBasicMaterial({color: 0x9fe8ff, transparent: true, opacity: .08, side: THREE.DoubleSide, depthWrite: false}));
        floor.position.z = 0.01; G.add(floor);
        for (const b of g.boxes || []){
          const col = new THREE.Color(b.color || "#ffb347");
          const m = new THREE.Mesh(unit, new THREE.MeshStandardMaterial({color: col, roughness: .6, metalness: .1, transparent: true, opacity: .95, emissive: col, emissiveIntensity: .18}));
          const gap = 0.06;
          m.scale.set(b.w * U - gap, b.d * U - gap, b.h * U - gap);
          m.position.set(ox + (b.x + b.w / 2) * U, oy + (b.y + b.d / 2) * U, (b.z + b.h / 2) * U);
          m.userData.cargo = b; G.add(m); cargoBoxes.push(m);
          const e = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({color: 0x000000, transparent: true, opacity: .55}));
          e.scale.copy(m.scale); e.position.copy(m.position); m.userData.edge = e; G.add(e);
        }
      }
      root.updateMatrixWorld(true); dirty = true;
    },
    /* see-through hull so the cargo shows; keys: only these boxes stay solid (null = all) */
    setGhost(on){
      const all = [hull, ...parts].filter(Boolean);
      for (const m of all) for (const mt of [].concat(m.material)){ if (!mt) continue;
        if (mt.userData.o == null) mt.userData.o = [mt.transparent, mt.opacity, mt.depthWrite];
        if (on){ mt.transparent = true; mt.opacity = Math.min(mt.userData.o[1], .14); mt.depthWrite = false; }
        else { [mt.transparent, mt.opacity, mt.depthWrite] = mt.userData.o; }
        mt.needsUpdate = true; }
      dirty = true;
    },
    focusCargo(keys){
      const on = keys && keys.length ? new Set(keys) : null;
      for (const m of cargoBoxes){ const lit = !on || on.has(m.userData.cargo.key);
        m.material.opacity = lit ? .95 : .12; m.material.depthWrite = lit; m.userData.edge.material.opacity = lit ? .55 : .08; }
      dirty = true;
    },
    highlight(name){ for (const p of pins) p.el.classList.toggle("on", p.h.name === name); for (const k of marks) k.el.classList.toggle("on", k.m.key === name); dirty = true; },
    /* Ship Intel: "solid" (normal), "holo" (hologram skin + wire edges), "xray" (faint ghost + edges, markers stand out).
       color: hex for the hologram tint. */
    setHolo(mode, color = 0x5fe3ff){ holo(mode, color); baseCol.set(color); },
    /* kept but not shown (Interlink keeps its ship while you're elsewhere): no drawing until resumed */
    setPaused(p){ paused = !!p; if (!p){ dirty = true; resize(); } },
    /* the Deck: shields(faces 0..1 or null, colour) draws / updates the shield wall; a face that dropped since the last call
       flares. hullHit() flashes the hologram red. */
    shields(faces, color = 0x5fe3ff){
      const n = Array.isArray(faces) ? faces.length : 0;
      if (!SW || SW.n !== n) buildShieldWall(n);
      if (!SW) return;
      SW.faces.forEach((f, i) => { const v = Math.max(0, Math.min(1, +faces[i] || 0));
        if (v < f.v - .004) f.hit = Math.min(1, f.hit + .55 + (f.v - v) * 4);
        f.v = v; const u = f.m.material.uniforms; u.uA.value = .12 + v * .88; u.uColor.value.set(v < .25 ? 0xffb03a : color); });
      SW.ring.material.color.set(color); SW.tk.material.color.set(color); dirty = true;
    },
    hullHit(){ flashT = performance.now() / 1000; dirty = true; },
    /* markers: [{key, pos (game space), kind, label, primary}] → glowing points seen through the hull + labelled chips.
       onMark(key) when a chip is clicked. */
    setMarkers(list, onMark){ markers(list || [], onMark); },
    filterMarkers(fn){ markFilter = fn || null; dirty = true; },
    /* What to shoot: cols = colour per hull draw group (null = faint), onPick(groupIndex | -1, "click" | "hover", x, y); setParts(null) ends it */
    setParts(cols, onPick){ setParts(cols, onPick); },
    /* deploy animation: null, or {name}; deployed(true) unfolds (the built pose), deployed(false) folds up */
    get anim(){ return AN ? {name: AN.name, deployed: animTo === 1, labels: AN.labels || ["Fold up", "Unfold"]} : null; },   // labels: [go to the other end, back to the built pose]
    deployed(on){ if (!AN) return; animTo = on ? 1 : 0; animPrev = 0; dirty = true; },
    /* landing gear: null, or {down, labels: [deploy, retract]}; gearDown(true) lowers it, gearDown(false) raises it (as built) */
    get gear(){ return GR ? {down: gearTo === 1, labels: GR.labels || ["Deploy gear", "Retract gear"]} : null; },
    gearDown(on){ if (!GR) return; gearTo = on ? 1 : 0; gearPrev = 0; dirty = true; },
    /* doors, ramps and lifts: null, or [{id, label, open}] (Open all first, then the ship's specials); setOpen(id, true) opens one */
    get openings(){ return OP ? OP.groups.map((g, i) => ({id: g.id, label: g.label, open: OPS[i].to === 1})) : null; },
    setOpen(id, on){ const i = OP ? OP.groups.findIndex(g => g.id === id) : -1; if (i < 0) return; OPS[i].to = on ? 1 : 0; OPS[i].prev = 0; dirty = true; },
    get groupCount(){ return hull ? hull.geometry.groups.length : 0; },
    get el(){ return renderer.domElement; },
    // a picture viewer frees its meshes and textures (decoded textures were kept in the texture cache for the whole session:
    // the ship pictures stage held every ship's) and gives its WebGL context back at once
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose();
      if (opts.snap) freeTree(scene, undefined, ctx);
      closeRenderer(renderer); pinLayer.remove(); markLayer.remove(); },
  };
}

/* ---------------------------------------------------------------- Fleet holo table
   Every fleet member's ship (or a figure when they're on foot) as a hologram on one projection table, the way a ship's
   tactical display shows a wing. Ships are drawn from their geometry only (no textures): fast enough for a dozen ships.
   setSlots([{key, ship (pack id or ""), label, sub, state: ok|warn|crit|lost|you, hull, shield, faces: [0..1], crew: n}]) */
const HOLO_COL = {ok: 0x5fe3ff, you: 0x7dff9a, warn: 0xffc04a, crit: 0xff5a4a, lost: 0x6c7a86};
function holoMaterial(color){
  return new THREE.ShaderMaterial({uniforms: {uColor: {value: new THREE.Color(color)}, uTime: {value: 0}}, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uTime; varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
        float scan = 0.5 + 0.5 * sin(vW.y * 40.0 - uTime * 3.0); float band = smoothstep(0.97, 1.0, sin(vW.y * 2.0 - uTime * 1.2));
        gl_FragColor = vec4(uColor * (0.55 + f), clamp(0.05 + f * 0.85 + scan * 0.04 + band * 0.2, 0.0, 1.0)); }`});
}
const HIDE_SHADER = new Set(["NoDraw", "MeshDecal", "UIPlane"]);
const SUBGEO = new Map();
async function drawnGeo(it){
  const key = it.mesh + "|" + JSON.stringify(it.groups);
  if (SUBGEO.has(key)) return SUBGEO.get(key);
  const p = getMesh(it.mesh).then(g => {
    if (!g) return null;
    const mats = it.materials || [], keep = [];
    for (const [first, count, mi] of it.groups){
      const m = mats[mi]; if (m && (HIDE_SHADER.has(m.shader) || /^internal_/.test(m.name || "") || m.shader === "UIMesh")) continue;
      for (let i = first; i < first + count; i++) keep.push(g.index.getX(i));
    }
    if (!keep.length) return null;
    const s = new THREE.BufferGeometry(); s.setAttribute("position", g.attributes.position); s.setAttribute("normal", g.attributes.normal);
    s.setIndex(keep); s.computeBoundingSphere(); return s;
  });
  SUBGEO.set(key, p); return p;
}
export async function createFleetViewer(host, opts = {}){
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: pref});
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.domElement.className = "m3d-canvas"; host.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, 0.05, 2000); LIVE.add(scene);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = .08; controls.maxPolarAngle = Math.PI * .49; controls.minDistance = 3; controls.maxDistance = 120;
  const layer = document.createElement("div"); layer.className = "fl-labels"; host.appendChild(layer);
  // the projection table
  const table = new THREE.Group(); scene.add(table); let tableR = 6, sweep = null;
  function buildTable(R){
    table.clear(); tableR = R; const c = 0x5fe3ff;
    const pg = new THREE.PolarGridHelper(R, 16, 6, 128, c, c); pg.material.transparent = true; pg.material.opacity = .12; pg.material.depthWrite = false; table.add(pg);
    for (const [k, op] of [[1, .45], [1.04, .16], [1.08, .08]]){ const m = new THREE.Mesh(new THREE.RingGeometry(R * k - .03, R * k, 160), new THREE.MeshBasicMaterial({color: c, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false})); m.rotation.x = -Math.PI / 2; table.add(m); }
    const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 96), new THREE.MeshBasicMaterial({color: c, transparent: true, opacity: .035, depthWrite: false})); disc.rotation.x = -Math.PI / 2; table.add(disc);
    sweep = new THREE.Mesh(new THREE.RingGeometry(.97, 1, 160), new THREE.MeshBasicMaterial({color: c, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
    sweep.rotation.x = -Math.PI / 2; table.add(sweep);
    // a light cone from the projector below
    const cone = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.02, R * .25, R * .9, 64, 1, true), new THREE.MeshBasicMaterial({color: c, transparent: true, opacity: .035, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
    cone.position.y = -R * .45; table.add(cone);
  }
  buildTable(6);
  const slots = new Map();         // key -> {group, mat, ring, arcs, el, ship, size}
  const figureGeo = (() => { const g = new THREE.Group();
    const body = new THREE.CapsuleGeometry(.16, .55, 6, 12), head = new THREE.SphereGeometry(.13, 16, 10);
    return {body, head}; })();
  async function shipGroup(id, mat){
    const doc = id ? await getShip(id) : null; if (!doc) return null;
    const g = new THREE.Group(), inner = new THREE.Group(); inner.rotation.x = -Math.PI / 2; g.add(inner);     // game z-up -> three y-up
    const items = [doc.ship, ...doc.parts];
    await Promise.all(items.map(async it => { const geo = await drawnGeo(it); if (!geo) return;
      const m = new THREE.Mesh(geo, mat); if (it.place){ m.matrixAutoUpdate = false; m.matrix.fromArray(it.place); } inner.add(m); }));
    const box = new THREE.Box3().setFromObject(g); if (box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    inner.position.sub(ctr);                                            // centre it
    const R = size.length() / 2, k = (.9 + .55 * Math.log2(Math.max(1, R / 6))) / R;   // big ships bigger, not 20x bigger
    g.scale.setScalar(k); g.userData.h = size.y * k; g.userData.r = R * k;
    return g;
  }
  function figure(mat){ const g = new THREE.Group(), b = new THREE.Mesh(figureGeo.body, mat), h = new THREE.Mesh(figureGeo.head, mat);
    b.position.y = .45; h.position.y = .95; g.add(b, h); g.scale.setScalar(1.2); g.userData.h = 1.3; g.userData.r = .4; return g; }
  function arcs(faces, r, color){
    const g = new THREE.Group(), n = faces.length || 0;
    for (let i = 0; i < n; i++){ const a0 = i / n * Math.PI * 2 + .05, len = Math.PI * 2 / n - .1;
      const m = new THREE.Mesh(new THREE.RingGeometry(r * 1.12, r * 1.2, 24, 1, a0, len), new THREE.MeshBasicMaterial({color, transparent: true, opacity: .15 + .75 * Math.max(0, Math.min(1, faces[i])), side: THREE.DoubleSide, depthWrite: false}));
      m.rotation.x = -Math.PI / 2; g.add(m); }
    return g;
  }
  let userMoved = false;
  /* Every ship keeps its spot: one you dragged keeps that spot (saved), and one placed automatically stays where it was put
     when it arrived. Newcomers take the nearest free spot around the table instead of everyone being re-spread. */
  function layout(){
    const list = [...slots.values()];
    const rad = s => Math.max(.7, (s.model?.userData.r || .6) * 1.1);
    const fixed = [];
    for (const s of list){
      if (s.d?.pin && s !== drag?.s){ s.target.set(s.d.pin[0], 0, s.d.pin[1]); s.placed = true; }
      if (s.placed) fixed.push(s);
    }
    for (const s of list){
      if (s.placed || !s.model) continue;                                   // wait for the model so its size is known
      const r = rad(s), free = p => fixed.every(o => p.distanceTo(o.target) >= r + rad(o) + .6);
      let spot = null;
      for (let ring = 0; !spot && ring < 40; ring++){
        const R = ring * 1.6; if (!ring){ const p = new THREE.Vector3(); if (free(p)) spot = p; continue; }
        const steps = Math.max(6, Math.round(Math.PI * 2 * R / 1.6));
        for (let i = 0; i < steps && !spot; i++){ const a = -Math.PI / 2 + i / steps * Math.PI * 2, p = new THREE.Vector3(Math.cos(a) * R, 0, Math.sin(a) * R); if (free(p)) spot = p; }
      }
      s.target.copy(spot || new THREE.Vector3()); if (!s.pos.lengthSq()) s.pos.copy(s.target); s.placed = true; fixed.push(s);
    }
    const reach = Math.max(0, ...list.map(s => s.target.length() + rad(s)));
    const want = Math.max(4, reach + 1);
    if (Math.abs(want - tableR) > .3){ buildTable(want); if (!userMoved) home(); }
  }
  let seq = 0;
  async function setSlots(list){
    const my = ++seq, keep = new Set(list.map(s => s.key));
    for (const [k, s] of slots) if (!keep.has(k)){ s.group.removeFromParent(); s.el.remove(); slots.delete(k); }
    for (const d of list){
      let s = slots.get(d.key);
      if (s && s.ship !== (d.ship || "")){ s.group.removeFromParent(); s.el.remove(); slots.delete(d.key); s = null; }
      if (!s){
        const mat = holoMaterial(HOLO_COL[d.state] || HOLO_COL.ok);
        const group = new THREE.Group(); scene.add(group);
        const el = document.createElement("button"); el.className = "fl-tag"; el.dataset.key = d.key; el.addEventListener("click", () => opts.onPick?.(d.key)); layer.appendChild(el);
        s = {key: d.key, ship: d.ship || "", group, mat, el, model: null, pos: new THREE.Vector3(), target: new THREE.Vector3()};
        slots.set(d.key, s);
        const ring = new THREE.Mesh(new THREE.RingGeometry(.92, 1, 64), new THREE.MeshBasicMaterial({color: HOLO_COL[d.state] || HOLO_COL.ok, transparent: true, opacity: .6, side: THREE.DoubleSide, depthWrite: false}));
        ring.rotation.x = -Math.PI / 2; ring.position.y = .02; group.add(ring); s.ring = ring;
        const beam = new THREE.Mesh(new THREE.CylinderGeometry(.02, .02, 1, 6, 1, true), new THREE.MeshBasicMaterial({color: HOLO_COL[d.state] || HOLO_COL.ok, transparent: true, opacity: .35, depthWrite: false}));
        group.add(beam); s.beam = beam;
        (d.ship ? shipGroup(d.ship, mat) : Promise.resolve(null)).then(m => {
          if (!slots.has(d.key) || slots.get(d.key) !== s) return;
          s.model = m || figure(mat); s.group.add(s.model); s.fly = !!m; placeModel(s); layout(); });
      }
      s.d = d;
      const col = HOLO_COL[d.state] || HOLO_COL.ok;
      s.mat.uniforms.uColor.value.set(col); s.ring.material.color.set(col); s.beam.material.color.set(col);
      const fk = (d.faces || []).map(x => Math.round(x * 20)).join(",") + "|" + col;          // rebuild the shield arcs only when they change
      if (fk !== s.fk){ s.fk = fk; if (s.arcs){ s.arcs.removeFromParent(); s.arcs.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); } s.arcs = d.faces?.length ? arcs(d.faces, 1, col) : null; }
      else if (s.arcs) s.arcs.removeFromParent(); if (s.arcs && s.model) s.arcs.children.forEach(m => m.scale.setScalar(Math.max(.6, (s.model.userData.r || 1) * 1.05))); if (s.arcs){ s.arcs.position.y = .03; s.group.add(s.arcs); }
      if (s.model) placeModel(s);
      const pct = v => v == null ? "" : Math.round(v * 100) + "%";
      s.el.className = `fl-tag st-${d.state}${opts.focus === d.key ? " on" : ""}`;
      s.el.innerHTML = `<b>${d.label}</b>${d.sub ? `<span>${d.sub}</span>` : ""}${d.hull != null || d.shield != null ? `<em>${d.hull != null ? "HULL " + pct(d.hull) : ""}${d.shield != null ? " · SHLD " + pct(d.shield) : ""}</em>` : ""}`;
    }
    layout();
  }
  function placeModel(s){
    const r = s.model.userData.r || 1, h = s.model.userData.h || 1, lift = s.fly ? r * .55 + .5 : 0;
    s.model.position.y = lift + (s.fly ? 0 : 0); s.ring.scale.setScalar(Math.max(.6, r * 1.05));
    s.beam.scale.y = Math.max(.01, lift); s.beam.position.y = lift / 2; s.beam.visible = s.fly;
    s.top = lift + h * .6 + .35;
    if (s.arcs){ s.arcs.children.forEach(m => m.scale.setScalar(Math.max(.6, r * 1.05))); }
  }
  // camera
  function home(){ const asp = Math.max(.6, Math.min(1.6, camera.aspect || 1.4)), d = tableR * 2.35 / Math.min(1, asp); camera.position.set(0, d * .55, d * .83); controls.target.set(0, tableR * .08, 0); controls.update(); }
  let fly = null;
  function focus(key){ opts.focus = key; for (const s of slots.values()) s.el.classList.toggle("on", s.key === key);
    const s = slots.get(key); if (!s) return;
    const t = s.target.clone().setY(1), dir = camera.position.clone().sub(controls.target).normalize();
    fly = {t0: performance.now(), a: controls.target.clone(), b: t, ca: camera.position.clone(), cb: t.clone().addScaledVector(dir, Math.max(5, (s.model?.userData.r || 1) * 4.5))}; }
  const resize = () => { const w = host.clientWidth || 400, h = host.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); home();
  let alive = true, last = 0; const v = new THREE.Vector3();
  (function loop(t = 0){ if (!alive) return; requestAnimationFrame(loop); if (t - last < (document.body.classList.contains("el-bg") ? 125 : 30)) return; const dt = Math.min(1, (t - last) / 1000); last = t; const ease = 1 - Math.exp(-dt * 4);
    const now = t / 1000;
    if (fly){ const k = Math.min(1, (t - fly.t0) / 700), e = k * k * (3 - 2 * k); controls.target.lerpVectors(fly.a, fly.b, e); camera.position.lerpVectors(fly.ca, fly.cb, e); if (k >= 1) fly = null; }
    controls.update();
    if (sweep){ const k = (now % 6) / 6; sweep.scale.setScalar(Math.max(.01, k * tableR)); sweep.material.opacity = k < .05 ? k * 8 : .35 * (1 - k); }
    const W = host.clientWidth, H = host.clientHeight;
    for (const s of slots.values()){
      s.pos.lerp(s.target, ease); s.group.position.copy(s.pos);
      s.mat.uniforms.uTime.value = now;
      if (s.model && s.fly) s.model.position.y = (s.model.position.y * 0 + (s.model.userData.r * .55 + .5)) + Math.sin(now * 1.3 + s.pos.x) * .06;
      s.ring.material.opacity = s.d?.state === "crit" ? .35 + .4 * (0.5 + 0.5 * Math.sin(now * 6)) : .6;
      v.copy(s.pos).setY(s.top || 1.4).project(camera);
      const vis = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      s.el.style.display = vis ? "" : "none";
      if (vis) s.el.style.transform = `translate(${((v.x + 1) / 2 * W).toFixed(1)}px,${((1 - v.y) / 2 * H).toFixed(1)}px)`;
    }
    renderer.render(scene, camera); })();
  /* drag a ship (or a figure) across the table: the new spot goes to opts.onMove(key, [x, z]) to be kept */
  let drag = null; const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitP = new THREE.Vector3();
  const toNdc = e => { const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(ndc, camera); };
  function slotAt(e){
    toNdc(e); let best = null, bd = Infinity;
    for (const s of slots.values()){ const objs = []; s.model?.traverse(o => { if (o.isMesh) objs.push(o); }); objs.push(s.ring);
      const h = ray.intersectObjects(objs, false)[0]; if (h && h.distance < bd){ bd = h.distance; best = s; } }
    return best;
  }
  renderer.domElement.addEventListener("pointerdown", e => {
    fly = null; userMoved = true; host.classList.add("touched");
    if (e.button !== 0) return;
    const s = slotAt(e); if (!s) return;
    if (!ray.ray.intersectPlane(floor, hitP)) return;
    drag = {s, off: s.pos.clone().sub(hitP), x0: e.clientX, y0: e.clientY, moved: false, id: e.pointerId};
    controls.enabled = false; renderer.domElement.setPointerCapture(e.pointerId); host.classList.add("fl-dragging");
  });
  renderer.domElement.addEventListener("pointermove", e => {
    if (!drag){ const s = slotAt(e); renderer.domElement.style.cursor = s ? "grab" : ""; return; }
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
    drag.moved = true; renderer.domElement.style.cursor = "grabbing";
    toNdc(e); if (!ray.ray.intersectPlane(floor, hitP)) return;
    const p = hitP.add(drag.off), lim = tableR * 1.6; if (p.length() > lim) p.setLength(lim);
    drag.s.target.set(p.x, 0, p.z); drag.s.pos.copy(drag.s.target);
  });
  const endDrag = e => {
    if (!drag) return; const d = drag; drag = null; controls.enabled = true; host.classList.remove("fl-dragging");
    try { renderer.domElement.releasePointerCapture(d.id); } catch(err){}
    if (!d.moved){ opts.onPick?.(d.s.key); return; }
    const pin = [+d.s.target.x.toFixed(2), +d.s.target.z.toFixed(2)]; if (d.s.d) d.s.d.pin = pin;
    opts.onMove?.(d.s.key, pin); layout();
  };
  renderer.domElement.addEventListener("pointerup", endDrag); renderer.domElement.addEventListener("pointercancel", endDrag);
  renderer.domElement.addEventListener("wheel", () => { userMoved = true; }, {passive: true});
  return {setSlots, focus, home(){ userMoved = false; layout(); home(); }, relayout(){ for (const s of slots.values()){ s.placed = false; if (s.d) s.d.pin = null; } layout(); }, dispose(){ alive = false; LIVE.delete(scene); ro.disconnect(); controls.dispose(); closeRenderer(renderer); layer.remove(); }};
}

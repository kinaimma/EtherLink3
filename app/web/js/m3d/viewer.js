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
/* a request that never answers (server stuck, connection dropped) gives up instead of leaving a viewer loading forever
   (stress test 12-20); generous, since a ship not cached yet is built from the game files while we wait */
const fetchT = (u, ms = 60000) => fetch(u, typeof AbortSignal.timeout === "function" ? {signal: AbortSignal.timeout(ms)} : undefined);
/* The model caches (stress test 12-20). A load that fails (missing, cut short, timed out) isn't kept, so asking again
   tries again, though not before a wait that doubles each time (30 s … 30 min: each try of a really broken file can
   make the server rebuild the ship, regression check 12-20), so a missing model isn't fetched over and over. Past `cap` entries the least recently used finished ones are dropped, except what an open viewer still
   draws (inUse); anything dropped is read again from the game cache when it's asked for. */
class ModelCache {
  constructor(cap, inUse = null, drop = null){ Object.assign(this, {m: new Map(), miss: new Map(), cap, inUse, drop, next: cap}); }
  get(k, load){
    const e = this.m.get(k);
    if (e){ this.m.delete(k); this.m.set(k, e); return e.p; }      // most recently used last
    const f = this.miss.get(k); if (f && performance.now() < f.until) return Promise.resolve(null);
    const n = {v: undefined};
    n.p = (async () => load())().catch(() => null).then(v => {
      if (v == null){ if (this.m.get(k) === n) this.m.delete(k);
        if (this.miss.size > 4000) this.miss.clear();
        const wait = Math.min(1800000, f ? f.wait * 2 : 30000); this.miss.set(k, {wait, until: performance.now() + wait}); return null; }
      n.v = v; this.miss.delete(k); return v; });
    this.m.set(k, n); this.trim(); return n.p;
  }
  trim(){
    if (this.m.size <= this.next) return;
    const busy = this.inUse?.();
    for (const [k, e] of this.m){ if (this.m.size <= this.cap * .8) break;
      if (e.v === undefined || busy?.(e.v)) continue;                   // still loading, or on screen
      this.m.delete(k); this.drop?.(e.v); }
    this.next = Math.max(this.cap, this.m.size + this.cap * .1);       // all in use: don't scan again on every load
  }
  clear(){ this.m.clear(); this.miss.clear(); this.next = this.cap; }
}
/* what the open viewers draw (and the party card models), for the caches above */
function liveGeometry(){
  const geo = new Set(), attr = new Set();
  const add = o => o?.traverse?.(x => { const g = x.geometry; if (g){ geo.add(g); if (g.attributes?.position) attr.add(g.attributes.position); } });
  for (const sc of LIVE) add(sc);
  for (const e of HOLO_MODEL.m.values()) add(e.v);
  return {geo, attr};
}
/* Freeing a piece that's dropped (stress test 12-20: draw / holster, gear, swaps, markers, cargo left their GPU buffers
   behind). Two things must stay: geometry kept in the module caches (MESH, SUBGEO), which every viewer shares, and
   buffers another live geometry borrows (a sub-geometry drawing the same vertices): disposing a borrowed buffer leaves the
   other geometry drawing from a deleted GL buffer. Those are marked here (keepGeo / KEEP.add) and left alone. */
const KEEP = new WeakSet();
const keepGeo = g => { if (g){ KEEP.add(g); for (const k in g.attributes) KEEP.add(g.attributes[k]); if (g.index) KEEP.add(g.index); } return g; };
function disposeGeo(g){
  if (!g || KEEP.has(g)) return;
  for (const k of Object.keys(g.attributes)) if (KEEP.has(g.attributes[k])) g.deleteAttribute(k);    // borrowed: not ours to free
  if (g.index && KEEP.has(g.index)) g.setIndex(null);
  g.dispose();
}
/* a dropped object's own geometry and (mats) materials; textures stay with mat2's cache, which knows who uses them */
function disposeTree(obj, mats = true){
  obj?.traverse(o => { disposeGeo(o.geometry); if (mats) for (const m of [].concat(o.material || [])) if (m && !KEEP.has(m)) m.dispose(); });
}
const ITEM = new ModelCache(3000), MESH = new ModelCache(1200, () => { const L = liveGeometry(); return g => L.attr.has(g.attributes?.position); });
/* the cache build draws thousands of models one after another: without this, every model it ever loaded (its meshes
   and its data) stayed in these maps for the whole session, many GB. Viewers that are open keep what they show;
   anything asked for again afterwards is read again from the game cache. */
export function forgetModels(){ MESH.clear(); ITEM.clear(); WPN.clear(); CMP.clear(); FPS.clear(); SHIP.clear(); SUBGEO.clear(); }
/* picture viewers (opts.snap) share one renderer per kind: thousands of pictures one after another would otherwise
   open and drop a WebGL context each (slow, and browsers cap them). Their scenes are freed piece by piece instead. */
const SNAPR = {};
const snapRenderer = (kind, params) => SNAPR[kind] ||= new THREE.WebGLRenderer(params);
/* The studio light (the RoomEnvironment through PMREM), made once per renderer. Each PMREMGenerator holds a 768 x 1024
   half-float target (about 6 MB) until it's disposed, and the RoomEnvironment its own meshes; the picture viewers share
   a renderer, so making one per picture kept ~6 MB of GPU memory per weapon, component and FPS picture: GBs by the end
   of the cache build (KinaImma, 2026-12-05). */
const ENVS = new WeakMap();
/* restored: the webglcontextrestored event's timeStamp. A context that was lost comes back empty: three uploads meshes and
   pictures again by itself, but this light is a picture drawn on the GPU, so it's drawn again, once for every viewer
   sharing the renderer (they all see the same event; stress test 12-20: models came back dark) */
function studioEnv(renderer, restored){
  let e = ENVS.get(renderer);
  if (e && restored != null && e.at !== restored) e = null;   // the old one went with the lost context: nothing to free (freeing it was a GL error)
  if (!e){ const pm = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment(); e = {rt: pm.fromScene(room, 0.04), at: restored};
    pm.dispose(); room.dispose?.(); ENVS.set(renderer, e); }
  return e.rt.texture;
}
/* fn(event) after the renderer's context comes back (three has set itself up again by then: its own listener came first) */
function onRestore(renderer, fn){
  const c = renderer.domElement; c.addEventListener("webglcontextrestored", fn);
  return () => c.removeEventListener("webglcontextrestored", fn);
}
/* a viewer with a renderer of its own gives its GPU memory back when it closes: the light, then the whole context. Left
   to the garbage collector, closed Shipyard / Outfits / Armory viewers kept their textures on the GPU until the browser
   dropped old contexts on its own (it keeps up to 16). */
function closeRenderer(renderer){
  ENVS.get(renderer)?.rt.dispose(); ENVS.delete(renderer);
  renderer.dispose(); renderer.forceContextLoss?.(); renderer.domElement.remove();
}
/* a viewer that fails while it's being built (a model with odd data) gives back what it had made so far: its WebGL
   context, canvas, scene and listeners (stress test 12-20: each failed build kept one of the browser's ~16 contexts).
   make(undo) registers each step's undo as it goes. */
async function guarded(make){
  const steps = [];
  try { return await make(f => steps.push(f)); }
  catch(e){ for (const f of steps.reverse()) try { f(); } catch(err){} throw e; }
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
  // a shared mesh another open viewer still draws (directly or through a sub-geometry on its vertices) is left alone: freed,
  // that one went on drawing from deleted buffers (stress test 12-20)
  const L = liveGeometry();
  obj.traverse(o => { const g = o.geometry; if (g && !(KEEP.has(g) && L.attr.has(g.attributes?.position))) g.dispose?.(); });
  for (const sc of LIVE) if (sc !== obj && !obj.getObjectById?.(sc.id)) texturesOf(sc, keep);
  for (const t of texturesOf(obj)) if (!keep.has(t)) window.dropTex2 ? window.dropTex2(t, ctx) : t.dispose();
}
let means = null;
const EXTRA_MEANS = {};                             // from ships built live (getShip), kept if means.json loads later
const loadMeans = async () => { means ||= Object.assign(await fetchT(url("means.json.gz")).then(r => r.json()).catch(() => ({})), EXTRA_MEANS); };
const addMeans = d => { if (d?.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); } return d; };
const getItem = id => ITEM.get(id, () => fetchT(url(`item/${id}.json.gz`)).then(r => r.ok ? r.json() : null).then(addMeans));
/* Mesh files: "EM3D"/"EM3C" (raw) or "EM3M" (mopt.py: meshoptimizer streams). Both -> {nv, ni, lo, hi, q, uvh, col, idx}.
   A file cut short or with indices past its vertices (a half-written cache file) throws: treated as missing (stress test 12-20). */
async function parseMesh(buf){
  const bad = () => { throw new Error("damaged mesh file"); };
  if (buf.byteLength < 36) bad();
  const dv = new DataView(buf), tag = dv.getUint32(0, true), nv = dv.getUint32(4, true), ni = dv.getUint32(8, true);
  const lo = [0, 1, 2].map(i => dv.getFloat32(12 + i * 4, true)), hi = [0, 1, 2].map(i => dv.getFloat32(24 + i * 4, true));
  const checked = idx => { for (let i = 0; i < idx.length; i++) if (idx[i] >= nv) bad(); return idx; };
  if (tag === 0x4d334d45){                                     // EM3M: i16 pos[3], pad, f16 uv[2] (, rgba8) interleaved
    if (buf.byteLength < 48) bad();
    await MeshoptDecoder.ready;
    const flags = dv.getUint32(36, true), vl = dv.getUint32(40, true), il = dv.getUint32(44, true), hasCol = flags & 1, st = hasCol ? 16 : 12;
    if (48 + vl + il > buf.byteLength) bad();
    const vb = new Uint8Array(nv * st), idx = new Uint32Array(ni);
    if (nv) MeshoptDecoder.decodeVertexBuffer(vb, nv, st, new Uint8Array(buf, 48, vl));
    if (ni) MeshoptDecoder.decodeIndexBuffer(new Uint8Array(idx.buffer), ni, 4, new Uint8Array(buf, 48 + vl, il));
    checked(idx);
    const v16 = new Int16Array(vb.buffer), u16 = new Uint16Array(vb.buffer), h = st / 2;
    const q = new Int16Array(nv * 3), uvh = new Uint16Array(nv * 2), col = hasCol ? new Uint8Array(nv * 4) : null;
    for (let i = 0; i < nv; i++){
      const b = i * h; q[i * 3] = v16[b]; q[i * 3 + 1] = v16[b + 1]; q[i * 3 + 2] = v16[b + 2]; uvh[i * 2] = u16[b + 4]; uvh[i * 2 + 1] = u16[b + 5];
      if (col){ const c = i * st + 12; col[i * 4] = vb[c]; col[i * 4 + 1] = vb[c + 1]; col[i * 4 + 2] = vb[c + 2]; col[i * 4 + 3] = vb[c + 3]; }
    }
    return {nv, ni, lo, hi, q, uvh, col, idx: nv < 65536 ? Uint16Array.from(idx) : idx};
  }
  if (tag !== 0x44334d45 && tag !== 0x43334d45) bad();
  if (36 + nv * (tag === 0x43334d45 ? 14 : 10) + ni * (nv < 65536 ? 2 : 4) > buf.byteLength) bad();
  let o = 36; const q = new Int16Array(buf.slice(o, o + nv * 6)); o += nv * 6;
  const uvh = new Uint16Array(buf.slice(o, o + nv * 4)); o += nv * 4;
  const col = tag === 0x43334d45 ? new Uint8Array(buf.slice(o, o + nv * 4)) : null; if (col) o += nv * 4;   // "EM3C": RGBA8 vertex colour (ship wear mask)
  const idx = checked(nv < 65536 ? new Uint16Array(buf.slice(o, o + ni * 2)) : new Uint32Array(buf.slice(o, o + ni * 4)));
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
/* one job for a worker; a worker that never answers (stuck) counts as a failed job after ms (stress test 12-20) */
function askWorker(w, msg, ms){
  return new Promise(res => { MW.wait.set(msg.id, res); w.postMessage(msg);
    setTimeout(() => { if (MW.wait.get(msg.id) === res){ MW.wait.delete(msg.id); res({err: "timeout"}); } }, ms); });
}
function meshInWorker(name){
  const P = workers(); if (!P.length) return Promise.resolve(null);
  const id = ++MW.seq, w = P[MW.rr++ % P.length];
  return askWorker(w, {id, url: new URL(url(`mesh/${name}.m3d.gz`), location.href).href, ms: 90000}, 120000)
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
  return askWorker(w, {edges: true, id, pos, idx, deg}, 60000).then(d => d.err ? null : d.lines);
}
// shared by every viewer (keepGeo): a viewer dropping a piece never frees these
const getMesh = name => MESH.get(name, () => meshInWorker(name).then(g => g !== undefined && workers().length ? g : getMeshMain(name)).then(keepGeo));
/* %DECALS sheets: each vertex's colour says where on the decal sheet it reads. B, G and R hold two 12-bit numbers
   (corrected on the Second Life undersuit and the ADP-mk4 Justified, 2026-12-19; the 2026-12-06 rule read the top of v
   from A and needed quarter-unwrapping to come out right on the Geist):
   - u = (B:G >> 4) - 0xA00 over 1024, v = ((G & 15):R) - 0x200 over 1024;
   - A is not a coordinate: it counts down from 255 per submesh (the material's slot), so it is ignored here.
   The rest of the mesh "parks" on one spot of the sheet (each triangle's three corners read nearly the same texel).
   That spot can hold a picture (the Geist backpack's skull), so parked triangles, and any touching a parked corner, get
   no decal. Result: attribute decaluv = (u, v, live), computed once per geometry, only over the faces of decal materials. */
export function decalUV(c){ return [(c[2] * 256 + c[1] - 40960) / 16384, ((c[1] & 15) * 256 + c[0] - 512) / 1024]; }
function prepDecals(g, mats){
  if (!g || g.attributes.decaluv || !g.attributes.color || !g.index) return;
  const want = (Array.isArray(mats) ? mats : [mats]).map(m => !!m?.userData?.decal);
  if (!want.some(Boolean)) return;
  const col = g.attributes.color.array, idx = g.index.array, nv = g.attributes.position.count;
  if (!(col instanceof Uint8Array)) return;
  const ranges = g.groups.length ? g.groups.filter(x => want[x.materialIndex]).map(x => [x.start, Math.min(idx.length, x.start + x.count)]) : [[0, idx.length]];
  const tris = []; for (const [a, b] of ranges) for (let i = a; i + 2 < b; i += 3) tris.push(i);
  if (!tris.length) return;
  const U = new Float32Array(nv), V = new Float32Array(nv);
  for (let i = 0; i < nv; i++){ const [u, v] = decalUV(col.subarray(i * 4, i * 4 + 4)); U[i] = u; V[i] = v; }
  const THR = 0.006;                                   // under ~6 texels of a 1024 sheet: parked
  const ext = t => { const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    return Math.max(Math.max(U[a], U[b], U[c]) - Math.min(U[a], U[b], U[c]), Math.max(V[a], V[b], V[c]) - Math.min(V[a], V[b], V[c])); };
  const out = new Float32Array(nv * 3);
  for (let i = 0; i < nv; i++){ out[i * 3] = U[i]; out[i * 3 + 1] = V[i]; }
  const parked = new Uint8Array(nv);
  for (const t of tris) if (ext(t) < THR) for (let k = 0; k < 3; k++) parked[idx[t + k]] = 1;
  for (const t of tris) if (ext(t) >= THR && !parked[idx[t]] && !parked[idx[t + 1]] && !parked[idx[t + 2]]) for (let k = 0; k < 3; k++) out[idx[t + k] * 3 + 2] = 1;
  g.setAttribute("decaluv", new THREE.BufferAttribute(out, 3));
}
function getMeshMain(name){
  return fetchT(url(`mesh/${name}.m3d.gz`), 90000).then(r => r.ok ? r.arrayBuffer() : null).then(async buf => {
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

export function createViewer(host, opts = {}){ return guarded(undo => outfitViewer(host, opts, undo)); }
async function outfitViewer(host, opts, undo){
  await loadMatLib();
  await loadMeans();
  /* GPU: the browser already draws WebGL on the graphics card; this asks for the fast one on laptops with two (Settings → 3D graphics) */
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap, powerPreference: pref};
  const renderer = opts.snap ? snapRenderer("outfit", rp) : new THREE.WebGLRenderer(rp);
  undo(() => opts.snap ? renderer.domElement.remove() : closeRenderer(renderer));
  renderer.setPixelRatio(opts.snap ? 1 : Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  const scene = new THREE.Scene(); LIVE.add(scene); undo(() => scene.userData.envRT?.dispose());
  const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 60);
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; scene.add(root);    // game Z-up -> three Y-up
  window.setupLights2(scene, renderer, THREE, "final", true, RoomEnvironment, {rig: "studio"});
  scene.environmentIntensity = 0.9;
  renderer.toneMappingExposure = 1.05;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(2.4, 64), new THREE.ShadowMaterial({opacity: 0.38}));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const controls = new OrbitControls(camera, renderer.domElement); undo(() => controls.dispose());
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.minDistance = 0.45; controls.maxDistance = 7;
  controls.target.set(0, 1.05, 0); controls.maxPolarAngle = Math.PI * 0.62; controls.screenSpacePanning = true;
  /* full body in view: 2.1 m tall plus a little floor, from the front-left three-quarter */
  const home = () => { const d = 1.1 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 0.8 / camera.aspect) / (opts.fill || 1);   // fill: closer (Interlink)
    controls.target.set(0, 0.98, 0); camera.position.set(-Math.sin(0.42) * d, 1.22, -Math.cos(0.42) * d); controls.update(); };
  home();
  const ctx = {THREE, B: "", MODE: "final", means, renderer};
  undo(() => { LIVE.delete(scene); window.disownTex2?.(ctx); if (opts.snap) freeTree(root, undefined, ctx); });
  /* KinaImma 12-24: loading the On foot figure froze the whole app. As the ship viewer does with its batches: what's new is
     made ready off to the side before it's shown: its shaders compile in the background (KHR_parallel_shader_compile)
     and its textures go to the GPU a few at a time, the page getting the main thread back in between. */
  const parallel = renderer.extensions.has("KHR_parallel_shader_compile"), breathe = () => new Promise(r => setTimeout(r, 0));
  async function warm(obj){
    if (!obj || opts.snap) return;
    try {
      obj.updateMatrixWorld(true);
      if (parallel) await renderer.compileAsync(obj, camera, scene);
      let n = 0; for (const t of texturesOf(obj)){ if (!t.image || t.__warm) continue; t.__warm = 1; renderer.initTexture(t); if (++n % 3 === 0) await breathe(); }
    } catch(e){}
    await breathe();
  }
  /* hologram style (Compare): every lit material keeps its own shading, which is turned into a blue scanlined
     hologram with a fresnel edge glow. A shared uniform switches it live without rebuilding anything. */
  const HOLO = {value: 0}, TIME = {value: 0}, MINE = new Map();      // MINE: id -> {value}: 1 = this item is drawn as hologram on its own (style "body")
  /* injuries (Interlink On foot): head, torso, left arm, right arm, left leg, right leg, 0 none … 3 severe; each part of the
     hologram (body and armour alike) is found by where it sits on the body, and glows amber → orange → red */
  const INJ = {value: [0, 0, 0, 0, 0, 0]};
  /* look 1 (Interlink): a dark teal hologram, strong scanlines, bright edges; TINT recolours it (violet: helmet off, no air) */
  const LOOK = {value: opts.look === "interlink" ? 1 : 0}, TINT = {value: new THREE.Color(0x52c8dc)};
  let holoIds = new Set();
  // a piece in a stance ("x@idle", "x@aim") is the same piece as "x" (12-31: Outfits shows the idle stance, so the stand-in
  // ADP armour never matched and showed as real armour in the empty slots)
  const isHolo = id => holoIds.has(id) || holoIds.has(String(id).replace(/@.*$/, ""));
  const mine = id => { if (!MINE.has(id)) MINE.set(id, {value: isHolo(id) ? 1 : 0}); return MINE.get(id); };
  const holoize = (m, u = {value: 0}) => {
    if (!m || !m.isMeshStandardMaterial) return m;
    const prev = m.onBeforeCompile, key = m.customProgramCacheKey?.bind(m);
    m.onBeforeCompile = (sh, r) => {
      prev?.call(m, sh, r);
      sh.uniforms.uHolo = HOLO; sh.uniforms.uTime = TIME; sh.uniforms.uMine = u; sh.uniforms.uInj = INJ; sh.uniforms.uLook = LOOK; sh.uniforms.uTint = TINT;
      sh.vertexShader = "varying vec3 vObjP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vObjP = transformed;");
      sh.fragmentShader = "uniform float uHolo, uTime, uMine, uLook;\nuniform vec3 uTint;\nuniform float uInj[6];\nvarying vec3 vObjP;\n" + sh.fragmentShader.replace("#include <dithering_fragment>", `#include <dithering_fragment>
        if (uHolo > 0.5 || uMine > 0.5){
          float lum = dot(gl_FragColor.rgb, vec3(0.3, 0.59, 0.11));
          float fr = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0);
          float scan = 0.82 + 0.18 * sin(gl_FragCoord.y * 1.35 - uTime * 5.0);
          float sweep = smoothstep(0.0, 0.08, 1.0 - abs(fract(gl_FragCoord.y * 0.0021 - uTime * 0.12) - 0.5) * 2.0) * 0.35;
          vec3 c = vec3(0.12, 0.5, 1.0) * (0.1 + pow(lum, 0.8) * 1.9) * scan + vec3(0.4, 0.8, 1.0) * fr * 1.3 + vec3(0.2, 0.6, 1.0) * sweep * 0.25;
          if (uLook > 0.5){
            float sl = 0.3 + 0.7 * smoothstep(0.15, 0.85, 0.5 + 0.5 * sin(gl_FragCoord.y * 1.45 - uTime * 2.0));
            c = uTint * (0.05 + pow(lum, 0.85) * 0.95) * sl + mix(uTint, vec3(1.0), 0.45) * pow(fr, 1.6) * 0.95 + uTint * sweep * 0.15;
          }
          // which body part (game space: Z up, facing +Y, the body's right is +X)
          float z = vObjP.z, ax = abs(vObjP.x); int part = 1;
          float sh = z > 1.28 ? 0.165 : 0.2;   // the shoulder joins the arm
          if (z > 1.53 && ax < 0.15) part = 0; else if (ax > sh && z > 0.72) part = vObjP.x < 0.0 ? 2 : 3; else if (z < 0.96) part = vObjP.x < 0.0 ? 4 : 5;
          float inj = part == 0 ? uInj[0] : part == 1 ? uInj[1] : part == 2 ? uInj[2] : part == 3 ? uInj[3] : part == 4 ? uInj[4] : uInj[5];
          if (inj > 0.5 && uLook < 0.5){   // a colour aura (classic look; the Interlink look glows inside instead): the hologram shifts toward the injury colour, softened, with a glowing rim
            vec3 ic = inj > 2.5 ? vec3(1.0, 0.22, 0.26) : inj > 1.5 ? vec3(1.0, 0.45, 0.16) : vec3(1.0, 0.7, 0.24);
            vec3 soft = mix(ic, vec3(dot(ic, vec3(0.3, 0.59, 0.11))), 0.28);
            float pulse = 0.8 + 0.2 * sin(uTime * (inj > 2.5 ? 5.0 : inj > 1.5 ? 3.0 : 1.8));
            float sl2 = uLook > 0.5 ? 0.35 + 0.65 * smoothstep(0.15, 0.85, 0.5 + 0.5 * sin(gl_FragCoord.y * 1.45 - uTime * 2.0)) : scan;
            c = mix(c, soft * min(0.95, 0.14 + pow(lum, 0.8) * 1.1) * sl2, 0.8) + ic * fr * 1.1 * pulse;
          }
          gl_FragColor = vec4(c, 1.0);
        }`);
    };
    m.customProgramCacheKey = () => (key ? key() : "") + "|holo";
    m.needsUpdate = true;
    return m;
  };
  const grid = new THREE.GridHelper(3.2, 32, 0x3aa0ff, 0x174a7a); grid.material.transparent = true; grid.material.opacity = 0.45; grid.visible = false; scene.add(grid);
  const shown = new Map();                           // id -> mesh
  let want = [], seq = 0, alive = true, dirty = true, HID = new Set(); undo(() => { alive = false; });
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
  /* a draw / holster swaps the pieces at once (KinaImma 12-24: the figure vanished while the new pose loaded, showed the
     new pose, then jumped back to play the draw): the old pieces stay and the new ones are built hidden until reveal() */
  let swap = null;
  function reveal(){ const h = swap; if (!h) return; swap = null;
    h.old.forEach(m => { root.remove(m); disposeTree(m); }); h.fresh.forEach(m => { if (shown.get(m.userData.id) === m) m.visible = true; }); dirty = true; }
  async function setItems(ids, hold = false){
    reveal();
    want = ids.slice(); const my = ++seq;
    if (hold && !opts.snap) swap = {old: [], fresh: []};
    const gone = [];
    for (const [id, m] of shown) if (!want.includes(id)){ if (!swap) root.remove(m); shown.delete(id); dirty = true; gone.push(m); }
    if (swap) swap.old.push(...gone);
    else if (opts.snap && gone.length){ const keep = new Set(); for (const m of shown.values()) texturesOf(m, keep); for (const m of gone) freeTree(m, keep, ctx); }
    else gone.forEach(m => disposeTree(m));         // (stress test 12-20) its own copy of the geometry (zoned items) and its materials
    // HID only once this is still the newest list: an older call finishing late hid zones for the wrong outfit
    const hid = new Set((await Promise.all(want.map(getItem))).flatMap(it => it?.hides || []));
    if (my !== seq || !alive) return;
    HID = hid;
    for (const m of shown.values()) if (m.userData.it?.zones){ setGroups(m.geometry, m.userData.it); dirty = true; }
    opts.onBusy?.(true);
    const todo = want.filter(id => !shown.has(id)), lb = !hold && !opts.snap && todo.length ? loadBar(host) : null; let nDone = 0;
    await Promise.all(todo.map(async id => {
      const m = await build(id).finally(() => lb?.set(++nDone * .8, todo.length));
      if (m && alive && my === seq) await warm(m);
      if (m && alive && my === seq && want.includes(id) && !shown.has(id)){ if (swap){ m.visible = false; swap.fresh.push(m); } root.add(m); shown.set(id, m); dirty = true; if (id === packFix?.id) applyPack(); }
      else if (m) disposeTree(m);                     // built for a list that's been replaced
    }));
    lb?.done();
    if (my === seq) opts.onBusy?.(false);
    // a standing-built backpack with posed armour (Outfits, On foot in the idle stance): move it with the armour's
    // backpack helper, posed · standing⁻¹ (setGear does the same for Interlink; this covers plain item lists)
    const pk = want.find(id => /backpack/i.test(id) && !id.includes("@")), posed = want.filter(id => id.includes("@"));
    if (pk && posed.length && my === seq && alive && packFix?.id !== pk){
      const hn = "backpack_attach_1_override", docs = await Promise.all(posed.map(getItem)); let M = null;
      for (let k = 0; k < docs.length && !M; k++){ const a1 = docs[k]?.attach?.[hn]; if (!a1) continue;
        const st = await getItem(posed[k].replace(/@.*$/, "")); if (st?.attach?.[hn]) M = new THREE.Matrix4().set(...a1).multiply(new THREE.Matrix4().set(...st.attach[hn]).invert()); }
      if (my === seq && M){ packFix = {id: pk, M}; applyPack(); }
    }
  }
  /* ---- the injury skeleton (Interlink On foot): stylised bones measured from the game's own body (its zones: arms, legs,
     torso, hips), so they sit inside any outfit; drawn through the hologram, one group per body part ---- */
  const SK = {parts: null, building: null, body: "m_body", pose: ""};
  let shownPose = "";     // the pose on screen: a draw's new pose shows only once its clip starts
  const skelRoot = new THREE.Group(); root.add(skelRoot);
  // amber, orange, red, a little toward grey (KinaImma 12-20: the injury shouldn't take over the armour)
  const skelCol = [0xffb23d, 0xff7433, 0xff3848].map(h => { const c = new THREE.Color(h), l = c.r * .3 + c.g * .59 + c.b * .11; return c.lerp(new THREE.Color(l, l, l), .3).getHex(); });
  /* the game's own anatomy skeleton (Characters/Human/<body>/anatomy, one piece per injury part), lit, in the part's colour */
  const PS = () => SK.pose ? "@" + SK.pose : "";
  const SKEL_IDS = f => ["head", "torso", "armL", "armR", "legL", "legR"].map(k => (f ? `f_skeleton_${k}__f` : `m_skeleton_${k}`) + PS());
  async function skelGame(){
    const f = SK.body === "f_body__f", ids = SKEL_IDS(f), its = await Promise.all(ids.map(getItem));
    if (its.some(x => !x)) return null;
    const gs = await Promise.all(its.map(it => getMesh(it.mesh))); if (gs.some(x => !x)) return null;
    let lastClear = -1;
    const clearOnce = r => { const fr = r.info.render.frame; if (fr !== lastClear){ lastClear = fr; r.state.buffers.depth.setMask(true); r.clearDepth(); } };
    // the part itself, glowing see-through around its bones inside the armour: the body's own zones (and the head)
    const PZ = [null, /^(torso0\d|vneck|hips)_zone$/, /^l_(arm0\d|hand)_zone$/, /^r_(arm0\d|hand)_zone$/, /^l_(leg0\d|foot)_zone$/, /^r_(leg0\d|foot)_zone$/];
    const bodyIt = await getItem(SK.body + PS()), bodyG = bodyIt && await getMesh(bodyIt.mesh);
    const headId = (f ? "protos_human_female_face_t1_pu_head__f" : "protos_human_male_face_t1_pu_head") + PS(), headIt = await getItem(headId), headG = headIt && await getMesh(headIt.mesh);
    /* soft seams: each vertex fades in over ~7 cm from where its part meets another (shoulders, hips, neck), so a glowing part
       has no hard edge and two injured neighbours blend */
    const fades = await (async () => { if (!bodyG || !bodyIt.zones) return null;   // a few hundred ms of work: the page gets the main thread back every 4,000 vertices
      const BP = bodyG.attributes.position.array, BI = bodyG.index.array, nb = BP.length / 3, part = new Int8Array(nb).fill(-1);
      bodyIt.groups.forEach(([first, count], k) => { const z = bodyIt.zones[k] || ""; const pi = PZ.findIndex(r => r && r.test(z)); if (pi < 0) return;
        for (let i = first; i < first + count; i++) part[BI[i]] = pi; });
      const HP = headG ? headG.attributes.position.array : new Float32Array(0), nh = HP.length / 3;
      const C = .035, R = .07, grid = new Map(), key = (x, y, z) => `${Math.floor(x / C)},${Math.floor(y / C)},${Math.floor(z / C)}`;
      const put = (P, i, p) => { if (p < 0) return; const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); let c = grid.get(k); if (!c) grid.set(k, c = []); c.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], p); };
      for (let i = 0; i < nb; i++) put(BP, i, part[i]);
      for (let i = 0; i < nh; i++) put(HP, i, 0);
      const fadeOf = (P, i, p) => { const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], cx = Math.floor(x / C), cy = Math.floor(y / C), cz = Math.floor(z / C); let d2 = R * R;
        for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (let c = -2; c <= 2; c++){ const L = grid.get(`${cx + a},${cy + b},${cz + c}`); if (!L) continue;
          for (let j = 0; j < L.length; j += 4) if (L[j + 3] !== p){ const dx = L[j] - x, dy = L[j + 1] - y, dz = L[j + 2] - z, q = dx * dx + dy * dy + dz * dz; if (q < d2) d2 = q; } }
        const t = Math.sqrt(d2) / R; return t * t * (3 - 2 * t); };
      const fb = new Float32Array(nb), fh = new Float32Array(nh);
      for (let i = 0; i < nb; i++){ fb[i] = part[i] < 0 ? 0 : fadeOf(BP, i, part[i]); if ((i & 4095) === 4095) await breathe(); }
      for (let i = 0; i < nh; i++){ fh[i] = fadeOf(HP, i, 0); if ((i & 4095) === 4095) await breathe(); }
      return {body: new THREE.BufferAttribute(fb, 1), head: new THREE.BufferAttribute(fh, 1)}; })();
    const flesh = (g, keep) => { const c = new THREE.BufferGeometry(); c.setAttribute("position", g.attributes.position); c.setAttribute("normal", g.attributes.normal); c.setIndex(g.index);
      c.setAttribute("aFade", fades ? (keep ? fades.body : fades.head) : new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(1), 1));
      if (keep) keep.forEach(([first, count]) => c.addGroup(first, count, 0)); else c.addGroup(0, g.index.count, 0);
      const mt = new THREE.ShaderMaterial({transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
        uniforms: {uC: {value: new THREE.Color(0xff7433)}, uA: {value: 1}, uTime: TIME},
        vertexShader: "attribute float aFade; varying float vF; varying vec3 vN, vV; void main(){ vF = aFade; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
        fragmentShader: "uniform vec3 uC; uniform float uA, uTime; varying float vF; varying vec3 vN, vV; void main(){ float fr = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.8); float sl = 0.65 + 0.35 * sin(gl_FragCoord.y * 1.45 - uTime * 2.0); gl_FragColor = vec4(uC * (0.2 + fr * 0.9) * sl * uA * vF, 1.0); }"});
      const m = new THREE.Mesh(c, [mt]); m.renderOrder = 11; m.userData.flesh = 1; return m; };
    return gs.map((g, i) => { const gp = new THREE.Group();
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({color: 0xffffff, emissive: 0x000000, transparent: true, opacity: .6}));   // transparent: drawn after visor glass
      m.renderOrder = 10; m.onBeforeRender = clearOnce; gp.add(m);
      if (i === 0 && headG) gp.add(flesh(headG));
      else if (i > 0 && bodyG && bodyIt.zones) gp.add(flesh(bodyG, bodyIt.groups.filter((x, k) => PZ[i].test(bodyIt.zones[k] || ""))));
      gp.visible = false; skelRoot.add(gp); return gp; });
  }
  async function skelBuild(){
    const game = await skelGame(); if (game) return game;
    const it = await getItem(SK.body), g = it && await getMesh(it.mesh); if (!g || !it.zones) return null;
    const P = g.attributes.position.array, I = g.index.array, Z = {};
    it.groups.forEach(([first, count], k) => { const z = it.zones[k]; if (!z) return; const b = Z[z] ||= {lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9], s: [0, 0, 0], n: 0};
      for (let i = first; i < first + count; i += 3){ const v = I[i] * 3; for (let a = 0; a < 3; a++){ const x = P[v + a]; if (x < b.lo[a]) b.lo[a] = x; if (x > b.hi[a]) b.hi[a] = x; b.s[a] += x; } b.n++; } });
    const C = z => Z[z] && Z[z].s.map(x => x / Z[z].n), V = (a) => new THREE.Vector3(...a);
    const parts = [0, 1, 2, 3, 4, 5].map(() => new THREE.Group()), R = .0105;
    let lastClear = -1;
    const clearOnce = r => { const f = r.info.render.frame; if (f !== lastClear){ lastClear = f; r.state.buffers.depth.setMask(true); r.clearDepth(); } };   // the mask: the last thing drawn may not write depth
    const mat = () => new THREE.MeshLambertMaterial({color: 0xffffff, emissive: 0x000000, transparent: true, opacity: .95});
    const own = m => { m.renderOrder = 10; m.onBeforeRender = clearOnce; return m; };
    const bone = (gp, a, b, r = R) => { const c = new THREE.LineCurve3(V(a), V(b)); gp.add(own(new THREE.Mesh(new THREE.TubeGeometry(c, 1, r, 8), mat())));
      const j = own(new THREE.Mesh(new THREE.SphereGeometry(r * 1.7, 10, 8), mat())); j.position.copy(V(b)); gp.add(j);
      const j0 = own(new THREE.Mesh(new THREE.SphereGeometry(r * 1.5, 10, 8), mat())); j0.position.copy(V(a)); gp.add(j0); };
    const curve = (gp, pts, r = R * .7, closed = false) => { const c = new THREE.CatmullRomCurve3(pts.map(V), closed); gp.add(own(new THREE.Mesh(new THREE.TubeGeometry(c, pts.length * 6, r, 6, closed), mat()))); };
    const blob = (gp, at, sc, rot = [0, 0, 0], seg = [14, 10]) => { const m = own(new THREE.Mesh(new THREE.SphereGeometry(1, seg[0], seg[1]), mat())); m.position.copy(V(at)); m.scale.set(...sc); m.rotation.set(...rot); gp.add(m); return m; };
    const lerp = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
    // arms and legs: the zone centres from shoulder / hip down, then the hand / foot
    for (const [side, armI, legI] of [["l", 2, 4], ["r", 3, 5]]){
      const arm = [1, 2, 3, 4, 5].map(n => C(`${side}_arm0${n}_zone`)).filter(Boolean).sort((a, b) => b[2] - a[2]), hand = C(`${side}_hand_zone`);
      if (arm.length >= 3 && hand){ const sh = arm[0], el = arm[Math.floor(arm.length / 2)], wr = lerp(arm[arm.length - 1], hand, .55), off = [0, .012, 0];
        bone(parts[armI], sh, el, R * 1.15); bone(parts[armI], el.map((x, i) => x + off[i]), wr.map((x, i) => x + off[i])); bone(parts[armI], el.map((x, i) => x - off[i]), wr.map((x, i) => x - off[i]), R * .8);
        for (const d of [-.018, 0, .018]) bone(parts[armI], wr, lerp(wr, hand, 1.7).map((x, i) => x + (i === 1 ? d : 0)), R * .45); }
      const leg = [1, 2, 3, 4].map(n => C(`${side}_leg0${n}_zone`)).filter(Boolean).sort((a, b) => b[2] - a[2]), foot = C(`${side}_foot_zone`);
      if (leg.length >= 3 && foot){ const hip = leg[0], kn = lerp(leg[1], leg[2], .5), an = lerp(leg[leg.length - 1], foot, .6);
        bone(parts[legI], hip, kn, R * 1.4); bone(parts[legI], kn, an, R * 1.2); bone(parts[legI], kn.map((x, i) => x + (i === 0 ? (side === "l" ? -.02 : .02) : 0)), an.map((x, i) => x + (i === 0 ? (side === "l" ? -.02 : .02) : 0)), R * .6);
        bone(parts[legI], an, [foot[0], foot[1] + .09, Z[`${side}_foot_zone`].lo[2] + .02], R * .8); }
    }
    // torso: spine, ribs, sternum, collarbones, pelvis
    const tz = ["torso01_zone", "torso02_zone", "torso03_zone", "torso04_zone", "vneck_zone"].filter(z => Z[z]);
    if (tz.length){ const lo = [0, 1, 2].map(a => Math.min(...tz.map(z => Z[z].lo[a]))), hi = [0, 1, 2].map(a => Math.max(...tz.map(z => Z[z].hi[a])));
      const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2; let hw = (hi[0] - lo[0]) / 2, hd = (hi[1] - lo[1]) / 2; const back = cy - hd * .55;
      const hips = Z.hips_zone, zb = hips ? (hips.lo[2] + hips.hi[2]) / 2 : lo[2], zt = hi[2];
      { const sp = new THREE.CatmullRomCurve3([[cx, back, zb], [cx, back - hd * .12, lerp([zb], [zt], .45)[0]], [cx, back + hd * .05, zt + .05]].map(V));
        for (let k = 0; k <= 17; k++){ const t = k / 17, p = sp.getPoint(t), w = .016 + .01 * (1 - t); const m = blob(parts[1], [p.x, p.y, p.z], [w, w * .8, .009]); } }
      const r0 = lo[2] + (zt - lo[2]) * .38, r1 = zt - (zt - lo[2]) * .14; hw *= .72;
      for (let k = 0; k < 7; k++){ const z = r0 + (r1 - r0) * k / 6, w = hw * (.62 + .18 * Math.sin(k / 6 * Math.PI)) * (k === 6 ? .8 : 1), d = hd * .8;
        for (const sx of [-1, 1]){ const pts = []; for (let a = 0; a <= 8; a++){ const t = a / 8 * Math.PI * (k > 4 ? .82 : 1); pts.push([cx + sx * Math.sin(t) * w, cy + -Math.cos(t) * d * .95 + d * .05, z - Math.sin(t) * .035]); } curve(parts[1], pts, R * .85); } }
      curve(parts[1], [[cx, cy + hd * .85, r0 + .02], [cx, cy + hd * .9, r1]], R * .9);
      for (const sx of [-1, 1]) curve(parts[1], [[cx, cy + hd * .7, zt - .015], [cx + sx * hw * .55, cy + hd * .3, zt + .01], [cx + sx * hw * .95, cy - hd * .1, zt - .01]], R * .8);
      if (hips){ const pw = (hips.hi[0] - hips.lo[0]) / 2 * .8, pd = (hips.hi[1] - hips.lo[1]) / 2 * .7, pz = hips.lo[2] + (hips.hi[2] - hips.lo[2]) * .45, pc = (hips.lo[1] + hips.hi[1]) / 2;
        const ring = []; for (let a = 0; a < 16; a++){ const t = a / 16 * Math.PI * 2; ring.push([cx + Math.cos(t) * pw * .55, pc + Math.sin(t) * pd * .6, pz - .02 + Math.cos(t * 2) * .012]); } curve(parts[1], ring, R * .8, true);
        for (const sx of [-1, 1]) blob(parts[1], [cx + sx * pw * .55, pc - pd * .05, pz + .07], [pw * .42, .014, .075], [0, 0, sx * -.5], [18, 12]);   // the iliac wings
        blob(parts[1], [cx, pc - pd * .45, pz + .03], [.035, .02, .06]);                                                                        // sacrum
        curve(parts[1], [[cx - pw * .5, pc + pd * .2, pz - .06], [cx, pc + pd * .55, pz - .09], [cx + pw * .5, pc + pd * .2, pz - .06]], R * 1.1); }
    }
    // skull above the neck: a faint cranium shell, eye sockets, nose, jaw, neck bones
    const nk = Z.vneck_zone; if (nk){ const hc = [(nk.lo[0] + nk.hi[0]) / 2, (nk.lo[1] + nk.hi[1]) / 2, nk.hi[2] + .135];
      blob(parts[0], hc, [.07, .085, .095], [0, 0, 0], [20, 14]); blob(parts[0], [hc[0], hc[1] + .055, hc[2] - .07], [.05, .03, .035]);
      const ring = (c, rx, rz, n = 14) => { const pts = []; for (let a = 0; a < n; a++){ const t = a / n * Math.PI * 2; pts.push([c[0] + Math.cos(t) * rx, c[1], c[2] + Math.sin(t) * rz]); } curve(parts[0], pts, R * .55, true); };
      const fy = hc[1] + .088; for (const sx of [-1, 1]) ring([hc[0] + sx * .032, fy, hc[2] - .005], .022, .017);
      curve(parts[0], [[hc[0], fy + .004, hc[2] - .025], [hc[0] - .01, fy + .006, hc[2] - .045], [hc[0] + .01, fy + .006, hc[2] - .045]], R * .5);
      curve(parts[0], [[hc[0] - .06, hc[1] + .01, hc[2] - .05], [hc[0] - .045, hc[1] + .06, hc[2] - .1], [hc[0], hc[1] + .085, hc[2] - .115], [hc[0] + .045, hc[1] + .06, hc[2] - .1], [hc[0] + .06, hc[1] + .01, hc[2] - .05]], R * .8);
      bone(parts[0], [hc[0], hc[1] - .02, hc[2] - .1], [hc[0], hc[1] - .03, nk.lo[2]], R * .9); }
    parts.forEach(p => { p.visible = false; skelRoot.add(p); });
    return parts;
  }
  async function skelShow(){
    const any = INJ.value.some(x => x > 0);
    /* a build started for an older pose or body (weapon drawn or holstered meanwhile) can finish after the new one: it's
       thrown away, or the bones showed one pose behind (KinaImma 12-20: a second arm) */
    if (any && !SK.parts){ if (!SK.building){ const gen = SK.gen = (SK.gen || 0) + 1;
      SK.building = skelBuild().then(p => { if (gen !== SK.gen || !alive){ p?.forEach(x => { skelRoot.remove(x); disposeTree(x); }); return; } SK.parts = p; skelShow(); }); } return; }
    if (!SK.parts) return;
    SK.parts.forEach((gp, i) => { const v = INJ.value[i]; gp.visible = v > 0; if (v > 0) gp.traverse(o => { const c = skelCol[Math.min(2, v - 1)];
      if (o.userData.flesh) o.material[0].uniforms.uC.value.setHex(c); else o.material?.color?.setHex(c); }); });
    dirty = true;
  }
  /* pose or body changed: the bones are built again (the old ones freed) */
  function skelReset(){ SK.parts?.forEach(x => { skelRoot.remove(x); disposeTree(x); }); SK.parts = null; SK.building = null; SK.gen = (SK.gen || 0) + 1; skelShow(); }
  function skelPulse(t){
    if (!SK.parts) return;
    SK.parts.forEach((gp, i) => { const v = INJ.value[i]; if (!gp.visible) return; const op = (.5 + .5 * Math.sin(t * (v > 2 ? 5 : v > 1 ? 3 : 1.8)));
      gp.traverse(o => { if (o.userData.flesh) o.material[0].uniforms.uA.value = .65 + .35 * op; else if (o.material?.emissive) o.material.emissive.setHex(o.material.color.getHex()).multiplyScalar(.15 + .25 * op); }); });
  }
  /* ---- the stage (Interlink look): a glowing ring platform, a faint light column, drifting motes ---- */
  const stage = new THREE.Group(); stage.visible = LOOK.value > 0; scene.add(stage);
  const stMats = [];
  { const add = (geo, op, col = 0x3a9be0) => { const m = new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending});
      stMats.push([m, col]); const o = new THREE.Mesh(geo, m); o.rotation.x = -Math.PI / 2; o.position.y = .004; stage.add(o); return o; };
    add(new THREE.RingGeometry(.52, .545, 96), .9); add(new THREE.RingGeometry(.40, .41, 96), .55); add(new THREE.CircleGeometry(.52, 64), .08);
    const tick = []; for (let i = 0; i < 72; i++){ const a = i / 72 * Math.PI * 2, r0 = i % 6 ? .565 : .555; tick.push(Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * .6, Math.sin(a) * .6, 0); }
    const tg = new THREE.BufferGeometry(); tg.setAttribute("position", new THREE.Float32BufferAttribute(tick, 3));
    const tm = new THREE.LineBasicMaterial({color: 0x3a9be0, transparent: true, opacity: .6, blending: THREE.AdditiveBlending, depthWrite: false}); stMats.push([tm, 0x3a9be0]);
    const tl = new THREE.LineSegments(tg, tm); tl.rotation.x = -Math.PI / 2; tl.position.y = .004; stage.add(tl); stage.userData.ticks = tl;
    const arc = add(new THREE.RingGeometry(.62, .635, 64, 1, 0, Math.PI * .6), .7); stage.userData.arc = arc;
    const arc2 = add(new THREE.RingGeometry(.62, .635, 64, 1, Math.PI, Math.PI * .35), .5); stage.userData.arc2 = arc2;
    // light column: a soft vertical glow rising from the platform
    const cg = new THREE.CylinderGeometry(.5, .52, 2.1, 48, 1, true); cg.translate(0, 1.05, 0);
    const cm = new THREE.ShaderMaterial({transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: {uC: {value: new THREE.Color(0x2f8fd8)}},
      vertexShader: "varying float vY; varying vec3 vN, vV; void main(){ vY = position.y / 2.1; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }",
      fragmentShader: "uniform vec3 uC; varying float vY; varying vec3 vN, vV; void main(){ float e = 1.0 - abs(dot(vN, vV)); gl_FragColor = vec4(uC, pow(1.0 - vY, 2.2) * (0.05 + e * 0.12)); }"});
    stage.add(new THREE.Mesh(cg, cm)); stage.userData.col = cm;
    // motes
    const N = 90, mp = new Float32Array(N * 3), seed = []; for (let i = 0; i < N; i++){ const a = Math.random() * Math.PI * 2, r = .2 + Math.random() * .55; seed.push([a, r, Math.random() * 2, .05 + Math.random() * .12]); }
    const mg = new THREE.BufferGeometry(); mg.setAttribute("position", new THREE.BufferAttribute(mp, 3));
    const mm = new THREE.PointsMaterial({color: 0x6fd6ff, size: .012, transparent: true, opacity: .75, depthWrite: false, blending: THREE.AdditiveBlending}); stMats.push([mm, 0x6fd6ff]);
    stage.add(new THREE.Points(mg, mm)); stage.userData.motes = [mg, seed];
  }
  function stageStep(t){
    if (!stage.visible) return;
    const u = stage.userData; u.ticks.rotation.z = t * .05; u.arc.rotation.z = -t * .25; u.arc2.rotation.z = t * .18;
    const [mg, seed] = u.motes, p = mg.attributes.position.array;
    seed.forEach(([a, r, h, v], i) => { const y = (h + t * v) % 2.1; p[i * 3] = Math.cos(a + t * .05) * r; p[i * 3 + 1] = y; p[i * 3 + 2] = Math.sin(a + t * .05) * r; });
    mg.attributes.position.needsUpdate = true;
  }
  function stageTint(){
    const c = TINT.value, base = new THREE.Color(0x3a9be0); const shift = c.getHex() !== 0x52c8dc;
    for (const [m, col] of stMats) m.color.set(shift ? c.clone().lerp(new THREE.Color(col), .35) : col);
    stage.userData.col.uniforms.uC.value.set(shift ? c : 0x2f8fd8);
  }
  if (LOOK.value){ grid.visible = false; }
  /* ---- carried gear (Interlink On foot): guns and tools on their holsters, the helmet clipped to the belt, the gun in
     your hands when it's drawn. Holster points: footattach.json (each armour mesh's attach helpers, y up, facing -z);
     the drawn gun sits in the right hand of the posed body, pointing through the left. ---- */
  const gearRoot = new THREE.Group(); root.add(gearRoot);
  let gearKey = "", gearSeq = 0, fpsMap = null;
  const RX = new THREE.Matrix4().makeRotationX(Math.PI / 2), RXi = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  const fromAttach = a => RX.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Quaternion(a[3], a[4], a[5], a[6]), new THREE.Vector3(1, 1, 1))).multiply(RXi);
  const holoAll = o => o.traverse(m => { if (m.material) m.material = (Array.isArray(m.material) ? m.material : [m.material]).map(x => holoize(x, mine("gear"))); });
  async function fpsGroup(cls){
    if (!fpsMap){ const ix = await fpsIndex(); fpsMap = {}; for (const v of Object.values(ix || {})) if (v?.[0]) fpsMap[String(v[0]).toLowerCase()] ||= v[0]; }
    const doc = await getFps(fpsMap[String(cls).toLowerCase()] || cls); if (!doc) return null;
    const g = new THREE.Group();
    for (const p of doc.parts || []){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m) g.add(m); }
    holoAll(g); return g;
  }
  // port -> the armour's attach helper bone (each piece's own skeleton, exported per pose as doc.attach)
  const HELPER = {wep_stocked_2: "wep_stocked_attach_2_override", wep_stocked_3: "wep_stocked_attach_3_override", wep_sidearm: "wep_sidearm_attach_override",
    utility_1: "utility_attach_1_override", utility_2: "utility_attach_2_override", hook: "helmethook_attach_override", back: "backpack_attach_1_override"};
  const rowM = a => new THREE.Matrix4().set(...a);
  /* where a port's holster is, from the worn pieces' docs of one pose (or one frame of a draw clip): a worn backpack's own
     rifle / gadget helpers ride the pack (packM: the pack's move from the standing back); else the armour's helper */
  function helperIn(port, docs, packM, packDoc){
    const hn = HELPER[port] || port + "_override";       // medPen_attach_1, grenade_attach_2 … by their own names
    const fix = hangFix(port), pa = PACK_PORTS.test(port) && packDoc?.attach?.[hn];
    if (pa) return (packM ? packM.clone() : new THREE.Matrix4()).multiply(/^wep_stocked_/.test(port) ? packRifle(pa) : rowM(pa)).multiply(fix);
    for (const d of docs){ const a = d?.attach?.[hn]; if (a) return rowM(a).multiply(fix); }
    return null;
  }
  let packRest = {doc: null, a0: null};
  const gearKeyOf = G => JSON.stringify([G?.slots, G?.hand, G?.hook, G?.pieces, G?.pack, SK.pose]);
  async function setGear(G){
    const key = gearKeyOf(G); if (key === gearKey) return; gearKey = key;
    const my = ++gearSeq, add = [];
    const A = G?.attach || {}, pieces = G?.pieces || [], docs = await Promise.all(pieces.map(getItem));
    const meshes = docs.map(m => m?.mesh).filter(Boolean).map(x => x.replace(/@.*$/, "")).concat(["m_clothing_undersuit_01"]);
    // where a helper is in the pose the pieces were built in: their own skeleton first, else the shared standing data
    // the backpack is built on the standing back: in another pose it moves with the armour's backpack helper
    let packM = null, packA0 = null;
    if (G?.pack && SK.pose){ const st = await Promise.all(pieces.map(id => getItem(id.replace(/@.*$/, ""))));
      let a0 = null, a1 = null; for (let k = 0; k < docs.length; k++){ const hn = HELPER.back; if (!a0 && st[k]?.attach?.[hn] && docs[k]?.attach?.[hn]){ a0 = rowM(st[k].attach[hn]); a1 = rowM(docs[k].attach[hn]); } }
      if (a0){ packA0 = a0.clone(); packM = a1.multiply(a0.invert()); } }
    const packDoc = G?.pack ? await getItem(G.pack) : null;
    packRest = {doc: packDoc, a0: packA0};
    const helperM = port => { const h = helperIn(port, docs, packM, packDoc); if (h || SK.pose) return h;
      const jk = port === "hook" ? null : port, src = port === "hook" ? A.hook : null;
      for (const mn of meshes){ const a = src ? src[mn] : A.gear?.[mn]?.[jk]; if (a) return fromAttach(a); }
      return null; };
    for (const [port, cls] of Object.entries(G?.slots || {})){ const M = helperM(port); if (!M) continue;
      const g = await fpsGroup(cls); if (!g) continue;
      if (/^wep_stocked_/.test(port)){   // back rifles face out (KinaImma 12-19: turned around): half a turn about the gun's own centre line
        const b = new THREE.Box3().setFromObject(g), c = b.getCenter(new THREE.Vector3());
        g.matrixAutoUpdate = false; g.matrix.makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(Math.PI)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z)); }
      else if (/^(wep_sidearm|utility_)/.test(port)) gripBack(g, M);   // thigh holsters: grip to the back
      const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M); h.add(g); h.userData.cls = cls; h.userData.port = port; add.push(h); }
    if (G?.hook){ const M = helperM("hook"), m = M && await build(G.hook);
      if (m){ m.geometry.computeBoundingBox(); const c = m.geometry.boundingBox.getCenter(new THREE.Vector3());
        const post = new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z);
        const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M).multiply(post); h.userData.port = "hook"; h.userData.post = post; h.add(m); add.push(h); } }
    if (G?.hand && SK.pose){ const body = await getItem(SK.body + "@" + SK.pose), M = handGunMatrix(body?.bones);
      const g = M && await fpsGroup(G.hand);
      if (g){ const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M); h.add(g); h.userData.hand = G.hand; add.push(h); } }
    if (my === gearSeq && alive) await Promise.all(add.map(x => warm(x)));
    if (my !== gearSeq || !alive){ add.forEach(x => disposeTree(x)); return; }     // a newer gear list won: what this one built is freed
    gearRoot.children.forEach(x => disposeTree(x)); gearRoot.clear(); add.forEach(x => gearRoot.add(x));
    packFix = {id: G?.pack || "", M: packM}; applyPack(); dirty = true;
  }
  /* ---- draw / holster (KinaImma 12-20: the figure shouldn't just change pose): the game's draw clip for the stance,
     its pieces built at DRAW_N points of it (<piece>@draw-<stance>.<k>, same vertices as the stance's), blended frame to
     frame; the gun rides the clip's RightWeaponBone between its holster and the hand. Holstering plays it backwards. ---- */
  const DRAW_N = 5;
  let trans = null;
  function stopTrans(){ if (!trans) return; const t = trans; trans = null; t.finish(); }
  /* (stress test 12-20) the newest change wins: a transition, setItems or dispose while an older transition still loads
     makes that one stop at its next wait (tSeq). Gear sent while it loads (the Deck sends it every second) isn't drawn on
     the old pose but kept in tWant, and the transition puts that on. */
  let tSeq = 0, tWant = null;
  const gunObj = pred => { let o = null; gearRoot.children.forEach(h => { if (!o && pred(h)) o = h; }); return o; };
  const relTo = (o) => { gearRoot.updateMatrixWorld(true); return new THREE.Matrix4().copy(gearRoot.matrixWorld).invert().multiply(o.matrixWorld); };
  async function transition(prevIds, nextIds, G, o){
    stopTrans();
    const my = ++tSeq, stale = () => my !== tSeq || !alive; tWant = {G};
    try { await transitionRun(prevIds, nextIds, o, stale); }
    finally { if (my === tSeq){ tWant = null; if (!trans) shownPose = SK.pose; } reveal(); }
  }
  async function transitionRun(prevIds, nextIds, o, stale){
    const st = o.stance, draw = o.dir > 0, posedIds = (draw ? nextIds : prevIds).filter(id => id.includes("@"));
    const bases = posedIds.map(id => id.replace(/@.*$/, "")), fid = (b, k) => `${b}@draw-${st}.${k}`;
    const body = SK.body, frames = [...Array(DRAW_N)].map((_, k) => k);
    // everything first, while the old pose still shows: the frames, the bodies' weapon bones, the new outfit
    let F, bodies, Fd = null;
    try {
      Fd = bases.map(() => []);
      F = await Promise.all(bases.map((b, i) => Promise.all(frames.map(async k => { const it = await getItem(fid(b, k)); Fd[i][k] = it; const g = it && await getMesh(it.mesh); return g?.attributes?.position?.array || null; }))));
      bodies = await Promise.all(frames.map(k => getItem(`${body}@draw-${st}.${k}`)));
      await Promise.all(nextIds.map(async id => { const it = await getItem(id); if (it?.mesh) await getMesh(it.mesh); }));
    } catch(e){ F = null; }
    if (stale()) return;
    // the gun where it is now: in its holster (drawing) or in the hand (holstering)
    const src = draw ? gunObj(h => h.userData.cls === o.cls) : gunObj(h => h.userData.hand);
    const gunFrom = src && relTo(src.children[0] || src);
    // (12-27) the carried gear and the backpack where they are now: they ride the clip too (KinaImma: they stayed put)
    const prevGear = new Map(); gearRoot.children.forEach(h => { if (h.userData.port && !prevGear.has(h.userData.port)) prevGear.set(h.userData.port, h.matrix.clone()); });
    const packMesh0 = packFix.id && shown.get(packFix.id), prevPack = packMesh0 ? (packFix.M ? packFix.M.clone() : new THREE.Matrix4()) : null;
    const prevPos = new Map(); for (const id of prevIds) { const m = shown.get(id); if (m?.geometry?.attributes?.position) prevPos.set(id.replace(/@.*$/, ""), m.geometry.attributes.position.array.slice()); }
    // the new state
    if ((o.pose || "") !== SK.pose){ SK.pose = o.pose || ""; skelReset(); }
    // the new pieces and the new gear built side by side (12-27: one after the other kept the clip waiting)
    let G = tWant.G; gearKey = ""; await Promise.all([setItems(nextIds, true), setGear(G)]); if (stale()) return;
    if (tWant.G !== G){ G = tWant.G; await setGear(G); if (stale()) return; }      // newer gear came while that one built
    tWant = null;
    if (!F || F.some(l => l.some(a => !a)) || bodies.some(b => !b?.bones?.RightWeaponBone)){ shownPose = SK.pose; return; }   // frames not there: the plain change
    // holstering: the gun that travels to the holster, built before anything changes (a newer change may still win here)
    const ghost = !draw && o.cls ? await fpsGroup(o.cls) : null;
    if (stale()){ disposeTree(ghost); return; }
    // keys: [before, frames…, after] (drawing), or the reverse (holstering); time share: 25 % to the clip's first frame, 75 % through it
    const order = draw ? frames : frames.slice().reverse();
    const piece = bases.map((b, i) => { const id = nextIds.find(x => x.replace(/@.*$/, "") === b) || nextIds.find(x => x.startsWith(b + "@")); const m = id && shown.get(id); if (!m) return null;
      const end = m.geometry.attributes.position.array, from = prevPos.get(b), keys = [from, ...order.map(k => F[i][k]), end];
      if (keys.some(a => !a || a.length !== end.length)) return null;
      const orig = m.geometry, g = orig.clone(); m.geometry = g; return {m, orig, g, keys}; }).filter(Boolean);
    const T = draw ? [0, .25, .4375, .625, .8125, 1, 1] : [0, 0, .1875, .375, .5625, .75, 1];
    // the gun: from where it was, along the clip's weapon bone, to where it ends up
    const rw = order.map(k => new THREE.Matrix4().set(...bodies[k].bones.RightWeaponBone));
    let gunO = null, gunKeys = null, hideSlot = null;
    if (draw){ const h = gunObj(x => x.userData.hand); if (h){ gunO = h; gunKeys = [gunFrom || rw[0], ...rw, h.matrix.clone()]; } }
    else if (o.cls){ const slot = gunObj(x => x.userData.cls === o.cls), g = ghost;
      if (g){ const h = new THREE.Group(); h.matrixAutoUpdate = false; h.add(g); gearRoot.add(h); gunO = h;
        const end = slot ? relTo(slot.children[0] || slot) : rw[rw.length - 1]; gunKeys = [gunFrom || rw[0], ...rw, end]; if (slot){ slot.visible = false; hideSlot = slot; } } }
    // the holstered gear, the helmet on the belt and the backpack: from where they were, through each frame's helpers, to
    // where they end up (each frame's pieces carry their own attach helpers)
    const fdocsOf = k => { const pb = (G?.pieces || []).map(x => x.replace(/@.*$/, "")), out = [];
      for (const b of pb){ const i = bases.indexOf(b); if (i >= 0 && Fd[i][k]) out.push(Fd[i][k]); }
      for (let i = 0; i < bases.length; i++) if (Fd[i][k] && !out.includes(Fd[i][k])) out.push(Fd[i][k]);
      return out; };
    const packAt = k => { const a0 = packRest.a0; if (!a0) return null; for (const d of fdocsOf(k)){ const a = d?.attach?.[HELPER.back]; if (a) return rowM(a).multiply(a0.clone().invert()); } return null; };
    const packKs = order.map(packAt), rides = [];
    gearRoot.children.forEach(h => { const port = h.userData.port; if (!port || h === gunO) return;
      const post = h.userData.post || null, ks = order.map((k, n) => { const M = helperIn(port, fdocsOf(k), packKs[n], packRest.doc); return M && (post ? M.multiply(post) : M); });
      if (ks.some(m => !m)) return;
      rides.push({o: h, keys: [prevGear.get(port) || ks[0], ...ks, h.matrix.clone()]}); });
    const packMesh = packFix.id && shown.get(packFix.id);
    if (packMesh && packKs.every(Boolean)){ const end = packFix.M ? packFix.M.clone() : new THREE.Matrix4(); packMesh.matrixAutoUpdate = false;
      rides.push({o: packMesh, keys: [prevPack || packKs[0], ...packKs, end]}); }
    for (const r of rides) r.o.matrix.copy(r.keys[0]);
    // the gun's own transform inside its group (back rifles are turned about their centre line): carried along
    const inner = gunO && gunO.children[0]; if (inner && draw){ inner.matrixAutoUpdate = false; }
    skelRoot.visible = false;
    // the first frame before the swap shows: the new pieces where the old ones were, the gun where it was
    for (const x of piece){ x.g.attributes.position.array.set(x.keys[0]); x.g.attributes.position.needsUpdate = true; }
    if (gunO && gunKeys) gunO.matrix.copy(gunKeys[0]);
    shownPose = SK.pose;                                // the figure's turn toward you starts with the clip, not before it
    reveal();
    const P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P2 = new THREE.Vector3(), Q2 = new THREE.Quaternion(), S2 = new THREE.Vector3();
    const t0 = performance.now(), dur = o.ms || 750;     // (12-27) 1100: still going well after the game had finished (its draw is ~0.6 s)
    stopTrans();                                       // only one runs: an older one still animating is finished first
    const me = trans = {finish(){ piece.forEach(x => { x.m.geometry = x.orig; x.g.dispose(); });
      if (!draw && gunO){ gearRoot.remove(gunO); disposeTree(gunO); } if (hideSlot) hideSlot.visible = true;
      if (draw && gunO && gunKeys) gunO.matrix.copy(gunKeys[gunKeys.length - 1]); for (const r of rides) r.o.matrix.copy(r.keys[r.keys.length - 1]);
      skelRoot.visible = true; dirty = true; }};
    const tick = () => {
      if (trans !== me) return;
      const u = Math.min(1, (performance.now() - t0) / dur);
      let j = 1; while (j < T.length - 1 && u > T[j]) j++;
      const a = T[j - 1], b = T[j], w = b > a ? (u - a) / (b - a) : 1, e = w * w * (3 - 2 * w);
      for (const x of piece){ const A = x.keys[j - 1], B = x.keys[j], out = x.g.attributes.position.array;
        for (let i = 0; i < out.length; i++) out[i] = A[i] + (B[i] - A[i]) * e;
        x.g.attributes.position.needsUpdate = true; }
      if (gunO && gunKeys){ gunKeys[j - 1].decompose(P, Q, S); gunKeys[j].decompose(P2, Q2, S2);
        P.lerp(P2, e); Q.slerp(Q2, e); gunO.matrix.compose(P, Q, S.lerp(S2, e));
        if (inner && !draw) inner.matrix.identity(); }
      for (const r of rides){ r.keys[j - 1].decompose(P, Q, S); r.keys[j].decompose(P2, Q2, S2); P.lerp(P2, e); Q.slerp(Q2, e); r.o.matrix.compose(P, Q, S.lerp(S2, e)); }
      dirty = true;
      if (u < 1) requestAnimationFrame(tick); else { trans = null; me.finish(); }
    };
    requestAnimationFrame(tick);
  }
  let packFix = {id: "", M: null};
  function applyPack(){ const m = packFix.id && shown.get(packFix.id); if (!m) return;
    if (packFix.M){ m.matrixAutoUpdate = false; m.matrix.copy(packFix.M); } else { m.matrixAutoUpdate = true; m.matrix.identity(); m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.updateMatrix(); }
    dirty = true; }
  let homed = false;
  const resize = () => { const w = host.clientWidth || 300, h = host.clientHeight || 400; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (!homed && host.clientWidth){ home(); homed = true; } dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); undo(() => ro.disconnect());
  /* a lost and restored context (stress test 12-20: models came back dark): the studio light is drawn again */
  const offRestore = onRestore(renderer, () => { if (!alive || !scene.userData.envRT) return;
    const pm = new THREE.PMREMGenerator(renderer), room = new RoomEnvironment();
    scene.userData.envRT = pm.fromScene(room, 0.04); pm.dispose(); room.dispose?.(); scene.environment = scene.userData.envRT.texture; dirty = true; });
  undo(offRestore);
  renderer.domElement.addEventListener("pointerdown", () => host.classList.add("touched"), {once: true});
  let held = 0;   // when the person last turned / zoomed the view (ms); 0 = not since home
  controls.addEventListener("start", () => { held = performance.now(); });
  controls.addEventListener("end", () => { held = performance.now(); });
  renderer.domElement.addEventListener("dblclick", () => { home(); held = 0; dirty = true; });
  let syncing = false;
  controls.addEventListener("change", () => { dirty = true; if (!syncing) opts.onCamera?.(camera, controls); });
  const t0 = performance.now();
  let holoT = 0;
  let paused = false;
  (function loop(){ if (!alive) return; requestAnimationFrame(loop);
    if (paused) return;
    const tn = performance.now();
    if (HOLO.value && frameDue(tn, holoT, 33)){ holoT = tn; TIME.value = (tn - t0) / 1000; skelPulse(TIME.value); stageStep(TIME.value); dirty = true; }     // the hologram animates (~30 fps, ~8 in the background)
    if (controls.update() || dirty){ renderer.render(scene, camera); dirty = false; } })();
  /* which GPU is drawing (shown in the corner, so it's clear whether hardware acceleration is on) */
  let gpu = "";
  try { const gl = renderer.getContext(), ext = gl.getExtension("WEBGL_debug_renderer_info");
    gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch(e){}
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(gpu);
  gpu = gpu.replace(/^ANGLE \((.*)\)$/, "$1").replace(/^[^,]*,\s*/, "").replace(/\s*(Direct3D|vs_|ps_|\(0x).*$/i, "").trim();
  return {
    setItems: ids => { tSeq++; tWant = null; stopTrans(); return setItems(ids); }, transition, get drawFrames(){ return DRAW_N; }, home: () => { home(); dirty = true; },
    setStyle(style){ const h = style === "holo" ? 1 : 0, g = style !== "normal" && !LOOK.value; if (HOLO.value !== h || grid.visible !== g){ HOLO.value = h; grid.visible = g; floor.visible = !g && !LOOK.value; scene.environmentIntensity = h ? 0.6 : 0.9; dirty = true; } },
    /* style "body": only these items (the stand-in body and head) are drawn as hologram, worn pieces keep their own look */
    setHoloIds(ids){ holoIds = new Set(ids || []); for (const [id, u] of MINE) u.value = isHolo(id) ? 1 : 0; dirty = true; },
    /* injuries: [head, torso, left arm, right arm, left leg, right leg], 0 none, 1 minor, 2 moderate, 3 severe; the injured
       part gets a colour aura and its bones light up inside the hologram */
    setInjuries(v){ INJ.value = [0, 1, 2, 3, 4, 5].map(i => +(v?.[i]) || 0); skelShow(); dirty = true; },
    /* the pose the pieces are built in ("" standing, "aim"): the injury skeleton follows it */
    setPose(p){ p = p || ""; shownPose = p; if (p !== SK.pose){ SK.pose = p; skelReset(); } },
    get pose(){ return shownPose; },   // the pose on screen (a draw changes it only once its frames are in)
    setBody(female){ const b = female ? "f_body__f" : "m_body"; if (b !== SK.body){ SK.body = b; skelReset(); } },
    setPaused(p){ paused = !!p; if (!p) dirty = true; },
    /* while a transition loads, the gear waits for it (see tWant); while one animates, different gear ends it first */
    setGear(G){ if (tWant){ tWant.G = G; return Promise.resolve(); } if (trans && gearKeyOf(G) !== gearKey) stopTrans(); return setGear(G); },
    info(){ const g = []; gearRoot.children.forEach(h => { const b = new THREE.Box3().setFromObject(h), k = h.children[0];
        // grip (-Z) and barrel (+Y) of the item in game space (the body faces +Y, Z up): for testing holster turns
        const R = new THREE.Matrix4().extractRotation(h.matrix.clone().multiply(k?.matrix || new THREE.Matrix4())), d = v => v.applyMatrix4(R).toArray().map(x => +x.toFixed(2));
        g.push([h.children.length, b.min.toArray().map(v => +v.toFixed(2)), b.max.toArray().map(v => +v.toFixed(2)), {grip: d(new THREE.Vector3(0, 0, -1)), barrel: d(new THREE.Vector3(0, 1, 0))}]); });
      return {gear: g, pose: SK.pose, items: [...shown.keys()]}; },
    /* the camera: when the person last turned it (Interlink pauses its sway), and back home */
    get held(){ return held; }, reset(){ home(); held = 0; dirty = true; },
    setTint(hex){ TINT.value.set(hex ?? 0x52c8dc); stageTint(); dirty = true; },
    /* turn the figure (Interlink: a slow turntable); radians */
    spin(a){ root.rotation.z = a; dirty = true; },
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
    dispose(){ alive = false; tSeq++; tWant = null; stopTrans(); LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose(); offRestore();
      scene.userData.envRT?.dispose(); scene.userData.envRT = null;
      if (opts.snap){ freeTree(root, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- ship weapons (m3d-proto build_wpn_pack.py) ----------------
   item/wpn.<CLASS>.json.gz: the weapon's parts with matrices in its own space (a gun with its barrel, mechanism, ...),
   and for missile racks the missile attach nodes in tube order. item/weapons.json.gz maps a Star Citizen Wiki item
   uuid (= the game record guid) to [CLASS, kind]. */
const WPN = new ModelCache(400); let WIDX = null;
// the indexes: a failed read isn't kept, so the next caller reads it again (stress test 12-20)
const readIndex = (n, drop) => fetchT(url(n)).then(r => r.ok ? r.json() : null).catch(() => null).then(d => { if (!d) drop(); return d || {}; });
export const weaponIndex = () => WIDX ||= readIndex("item/weapons.json.gz", () => { WIDX = null; });
export const getWeapon = cls => WPN.get(cls, () => fetchT(url(`item/wpn.${cls}.json.gz`)).then(r => r.ok ? r.json() : null).then(addMeans));
/* ship components (m3d-proto build_cmp_pack.py): item/cmp.<CLASS>.json.gz like a weapon doc, item/components.json.gz {uuid: [CLASS, kind]} */
const CMP = new ModelCache(400); let CIDX = null;
export const componentIndex = () => CIDX ||= readIndex("item/components.json.gz", () => { CIDX = null; });
export const getComponent = cls => CMP.get(cls, () => fetchT(url(`item/cmp.${cls}.json.gz`)).then(r => r.ok ? r.json() : null).then(addMeans));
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
export function createWeaponViewer(host, cls, opts = {}){ return guarded(undo => weaponViewer(host, cls, opts, undo)); }
async function weaponViewer(host, cls, opts, undo){
  await loadMatLib();
  await loadMeans();
  const doc = await (opts.component ? getComponent(cls) : getWeapon(cls)); if (!doc) throw new Error(opts.component ? "No 3D model for this component yet" : "No 3D model for this weapon yet");
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap, logarithmicDepthBuffer: true};
  const renderer = opts.snap ? snapRenderer("weapon", rp) : new THREE.WebGLRenderer(rp);
  undo(() => opts.snap ? renderer.domElement.remove() : closeRenderer(renderer));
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
  undo(() => { LIVE.delete(scene); window.disownTex2?.(ctx); if (opts.snap) freeTree(scene, undefined, ctx); });
  const parts = [...doc.parts];
  if (doc.kind === "rack" && opts.missile){ const ms = await getWeapon(opts.missile);
    if (ms) for (const a of doc.attach || []) for (const p of ms.parts) parts.push(Object.assign({}, p, {place: new THREE.Matrix4().fromArray(a.m).multiply(new THREE.Matrix4().fromArray(p.place)).toArray()})); }
  { const lb = opts.snap ? null : loadBar(host); let n = 0;
    for (const p of parts){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m) root.add(m); lb?.set(++n, parts.length); }
    lb?.done(); }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root), center = box.getCenter(new THREE.Vector3()), R = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = !opts.snap; controls.screenSpacePanning = true; undo(() => controls.dispose());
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
  const ro = new ResizeObserver(() => { resize(); dirty = true; }); ro.observe(host); undo(() => { alive = false; ro.disconnect(); });
  const offRestore = onRestore(renderer, e => { if (!alive) return; scene.environment = studioEnv(renderer, e.timeStamp); dirty = true; });   // lost and restored: the light again
  undo(offRestore);
  if (!opts.snap) (function loop(){ if (!alive) return; requestAnimationFrame(loop); if (controls.update() || dirty){ renderer.render(scene, camera); dirty = false; } })();
  return {
    doc, home: () => { home(); dirty = true; },
    snapshot(){ renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose(); offRestore();
      if (opts.snap){ freeTree(scene, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- FPS weapons (m3d-proto build_fps_pack.py) ----------------
   item/fps.<CLASS>.json.gz: parts with matrices (body on its skeleton bone, skinned parts), ports {name: {m, sub, min, max}}
   at the gun's attach bones, defaults {port: CLASS}; item/fps.json.gz maps a wiki uuid to [CLASS, kind, sub, size, name]. */
const FPS = new ModelCache(400); let FIDX = null;
export const fpsIndex = () => FIDX ||= readIndex("item/fps.json.gz", () => { FIDX = null; });
export const getFps = cls => FPS.get(cls, () => fetchT(url(`item/fps.${cls}.json.gz`)).then(r => r.ok ? r.json() : null));
export function createFpsViewer(host, cls, opts = {}){ return guarded(undo => fpsViewer(host, cls, opts, undo)); }
async function fpsViewer(host, cls, opts, undo){
  await loadMatLib();
  await loadMeans();
  const doc = await getFps(cls); if (!doc) throw new Error("Your game files don't include a 3D model for this weapon");
  const rp = {antialias: true, alpha: true, preserveDrawingBuffer: !!opts.snap};
  const renderer = opts.snap ? snapRenderer("fps", rp) : new THREE.WebGLRenderer(rp);
  undo(() => opts.snap ? renderer.domElement.remove() : closeRenderer(renderer));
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
  undo(() => { LIVE.delete(scene); window.disownTex2?.(ctx); if (opts.snap) freeTree(scene, undefined, ctx); });
  const gun = new THREE.Group(); root.add(gun);
  const gunParts = [];
  { const lb = opts.snap ? null : loadBar(host); let n = 0;
    for (const p of doc.parts){ const m = await buildPlaced(p, new THREE.Matrix4().fromArray(p.place), ctx); if (m){ gun.add(m); m.userData.mesh = p.mesh; gunParts.push(m); } lb?.set(++n, doc.parts.length); }
    lb?.done(); }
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
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = !opts.snap; controls.screenSpacePanning = true; undo(() => controls.dispose());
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
  const ro = new ResizeObserver(() => { resize(); dirty = true; }); ro.observe(host); undo(() => { alive = false; ro.disconnect(); });
  const offRestore = onRestore(renderer, e => { if (!alive) return; scene.environment = studioEnv(renderer, e.timeStamp); dirty = true; });   // lost and restored: the light again
  undo(offRestore);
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
      if (my !== seq || !alive){ for (const L of Object.values(built)) L.forEach(m => disposeTree(m)); return; }   // replaced, or closed, meanwhile
      for (const [pn, g] of Object.entries(slots)){ for (const m of [...g.children]){ g.remove(m); disposeTree(m); } for (const m of built[pn]) g.add(m); }
      dirty = true;
    },
    snapshot(){ renderer.render(scene, camera); return renderer.domElement.toDataURL("image/png"); },
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose(); offRestore();
      if (opts.snap){ freeTree(scene, undefined, ctx); renderer.domElement.remove(); } else closeRenderer(renderer); },
  };
}

/* ---------------- ships ----------------
   Hull plus the default loadout's parts, each placed by its world matrix (game space: +Y nose, +Z up).
   setHidden(paths): parts whose path starts with one of these are not drawn (a swapped gun without a model yet).
   Hardpoint pins: numbered markers that follow the model; opts.onPin(name) when one is clicked. */
const SHIP = new ModelCache(24);
// a ship built live from the game (Ether Link 3) brings its own layer brightness: merged into means, which may predate it;
// not cached yet, the server builds it from the game files while we wait (minutes on a slow disk)
export const getShip = id => SHIP.get(id, () => fetchT(url(`item/ship.${id}.json.gz`), 600000).then(r => r.ok ? r.json() : null).then(addMeans));
/* loading readout (Ether Link 3): a boot-log panel over the view while a model loads: the game files the app
   reads and caches (when the ship isn't in the cache yet), then each mesh, the materials and the shaders. */
/* (12-27) the loading bar every model shows while it comes in (KinaImma: an overall bar with the % loaded). It appears
   only when loading takes longer than a moment, so a cached model doesn't flash it. set(done, total) or set(fraction). */
export function loadBar(host, label = "LOADING"){
  let el = null, pct = 0, gone = false;
  const show = setTimeout(() => { if (gone) return; el = document.createElement("div"); el.className = "m3d-lb";
    el.innerHTML = `<div class="m3d-lb-t"><span>${label}</span><b>0%</b></div><div class="m3d-lb-bar"><i></i></div>`; host.appendChild(el); paint(); }, 250);
  const paint = () => { if (!el) return; el.querySelector("b").textContent = pct + "%"; el.querySelector("i").style.width = pct + "%"; };
  return {
    set(a, b){ const f = b == null ? a : (b > 0 ? a / b : 1); const p = Math.floor(Math.max(0, Math.min(1, f)) * 100); if (p > pct){ pct = p; paint(); } },
    done(){ if (gone) return; gone = true; clearTimeout(show); if (!el) return; pct = 100; paint(); const e = el; e.classList.add("out"); setTimeout(() => e.remove(), 500); },
  };
}

/* one bar over a run of loads that start at different times (Fleet, Party): track(promise) */
function barTracker(host){
  let bar = null, n = 0, d = 0;
  return p => { if (!bar){ bar = loadBar(host); n = d = 0; } n++; const b = bar;
    return p.finally(() => { if (b !== bar) return; d++; bar.set(d, n); if (d >= n){ bar.done(); bar = null; } }); };
}

function readout(host, title){
  for (const old of host.querySelectorAll(":scope > .m3d-rd.err")) old.remove();     // a newer model replaces an old failure
  const el = document.createElement("div"); el.className = "m3d-rd";
  const safe = String(title).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");   // a station's or ship's name from the game
  el.innerHTML = `<div class="m3d-rd-h"><b>ETHERLINK OS</b> · ${safe} <em>· FROM CACHE</em><span class="m3d-rd-pct">0%</span></div><pre></pre><div class="m3d-rd-bar"><i></i></div>`;
  host.appendChild(el);
  const pre = el.querySelector("pre"), bar = el.querySelector(".m3d-rd-bar i"), pctEl = el.querySelector(".m3d-rd-pct"), t0 = performance.now(), rows = [];
  let shownPct = 0;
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
    progress(f){ const p = Math.floor(Math.max(0, Math.min(1, f)) * 100); if (p < shownPct) return; shownPct = p; bar.style.width = p + "%"; pctEl.textContent = p + "%"; },
    mini(){ el.classList.add("mini"); },
    done(){ if (!alive) return; alive = false; server = false; bar.style.width = "100%"; pctEl.textContent = "100%"; el.classList.add("out"); setTimeout(() => el.remove(), 700); },
    fail(msg){ line(`error  ${msg}`); el.classList.add("err"); alive = false; server = false; },
  };
}

export function createShipViewer(host, id, opts = {}){ return guarded(undo => shipViewer(host, id, opts, undo)); }
async function shipViewer(host, id, opts, undo){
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
  undo(() => { closeRenderer(renderer); rd?.fail("could not build this model"); });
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
  const controls = new OrbitControls(camera, renderer.domElement); undo(() => controls.dispose());
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.screenSpacePanning = true;
  const ctx = {THREE, B: "", MODE: "final", means, renderer, vehicle: true};
  undo(() => { LIVE.delete(scene); window.disownTex2?.(ctx); if (opts.snap) freeTree(scene, undefined, ctx); opts.onBusy?.(false); });
  const parts = [];                                   // {path, mesh}
  let nBuilt = 0;
  /* opts.holoOnly (Interlink): the hull is only ever drawn as the hologram, so no textured materials are made (no
     textures fetched or uploaded, no full shaders compiled): a stand-in per slot that only says drawn or hidden, by
     the same rules the full materials use */
  const STUB = new THREE.MeshBasicMaterial({color: 0x808080}), STUB_HIDE = new THREE.MeshBasicMaterial({visible: false}); KEEP.add(STUB).add(STUB_HIDE);   // shared: not freed with a part
  const stubMat = (it, i) => { const m = it.materials?.[i];
    return m && (HIDE_SHADER.has(m.shader) || /^internal_/.test(m.name || "") || m.shader === "UIMesh") ? STUB_HIDE : STUB; };
  const nAll = 1 + (doc.parts?.length || 0);
  async function build(it, real = false){
    const g = await getMesh(it.mesh); if (!g){ rd?.line(`miss   mesh/${it.mesh}`); return null; }
    if (rd && !it.userData && !real){ nBuilt++; rd.progress(nBuilt / nAll); rd.line(`mesh   ${it.mesh}  ${(g.attributes.position?.count || 0).toLocaleString()} verts`); }
    g.clearGroups(); it.groups.forEach(([first, count, mat]) => g.addGroup(first, count, mat));   // shared by identical parts (same groups)
    const n = Math.max(...it.groups.map(x => x[2])) + 1, mats = [];
    for (let i = 0; i < n; i++) mats.push(opts.holoOnly && !real ? stubMat(it, i) : await window.makeMat2(it, i, ctx));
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
  const cargoRoot = new THREE.Group(); root.add(cargoRoot); const cargoBoxes = [], cargoGroups = [], cargoRay = new THREE.Raycaster();
  let cargoLast = [], cargoSel = {id: null, key: null}, cargoFocus = null, crateTpl = null, crateLoad = null, cargoGhost = null;
  const CU = 1.25, unitBox = new THREE.BoxGeometry(1, 1, 1), unitEdges = new THREE.EdgesGeometry(unitBox); KEEP.add(unitBox).add(unitEdges);
  /* glowing grid lines (WebGL draws lines 1 px wide): each line is a thin bright bar with wider faint bars around it, added on top */
  const cargoStyle = {frame: [[.02, 0xf2fcff, .95], [.065, 0x8fe6ff, .12]], floor: [[.011, 0xd8f6ff, .55]]};
  const glowBar = new THREE.Matrix4(), glowQ = new THREE.Quaternion(), glowX = new THREE.Vector3(1, 0, 0), glowA = new THREE.Vector3(), glowB = new THREE.Vector3(), glowS = new THREE.Vector3();
  function glowLines(G, pts, layers, onTop, order){
    const n = pts.length / 6, mats = [];
    layers.forEach(([w, col, op], li) => {
      const m = new THREE.InstancedMesh(unitBox, new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: op, depthWrite: false, depthTest: !onTop, blending: li ? THREE.AdditiveBlending : THREE.NormalBlending}), n);
      for (let i = 0; i < n; i++){ glowA.fromArray(pts, i * 6); glowB.fromArray(pts, i * 6 + 3); const len = glowA.distanceTo(glowB);
        glowQ.setFromUnitVectors(glowX, glowB.clone().sub(glowA).normalize()); glowS.set(len + w, w, w);
        glowBar.compose(glowA.clone().add(glowB).multiplyScalar(.5), glowQ, glowS); m.setMatrixAt(i, glowBar); }
      m.renderOrder = order - li * .1; G.add(m); mats.push([m.material, op]); });
    return mats;
  }
  const pickMat = new THREE.MeshBasicMaterial({visible: false}), dimMat = new THREE.MeshBasicMaterial({color: 0x020608, transparent: true, opacity: .62, depthWrite: false});
  /* the game's containers, once (real materials and textures, also on a hologram ship) */
  function loadCrates(){
    return crateLoad ||= (async () => {
      const d = await fetchT(url("item/crates.all.json.gz"), 600000).then(r => r.ok ? r.json() : null).catch(() => null);
      const out = {};
      if (d?.crates){ if (d.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); }
        for (const [scu, id] of Object.entries(d.crates)){ const it0 = d.items?.[id]; if (!it0) continue;
          const m = await build(Object.assign({}, it0, it0.mat !== undefined && d.mats ? {materials: d.mats[it0.mat]} : {}), true).catch(e => { console.warn("container model", scu, e); return null; });
          if (m){ m.geometry.computeBoundingBox(); out[scu] = m; KEEP.add(m.geometry); } } }
      crateTpl = out; return out; })();
  }
  /* the grids: a bright frame, every cell on the floor, faint walls; the containers in them */
  function drawCargo(){
    cargoRoot.traverse(o => { if (o.userData.crate) return;   // the containers' shared model
      if (o.isInstancedMesh) o.dispose();
      if (o.geometry && o.geometry !== unitBox && o.geometry !== unitEdges) o.geometry.dispose();
      for (const mt of [].concat(o.material || [])) if (mt && mt !== pickMat && mt !== dimMat) mt.dispose(); });
    cargoRoot.clear(); cargoBoxes.length = 0; cargoGroups.length = 0;
    (cargoLast || []).forEach((g, gi) => {
      const G = new THREE.Group(); G.matrixAutoUpdate = false; G.matrix.fromArray(g.m); cargoRoot.add(G); cargoGroups[gi] = G;
      const [cx, cy, cz] = g.cells, ox = -cx * CU / 2, oy = -cy * CU / 2;
      const X = cx * CU / 2, Y = cy * CU / 2, Z = cz * CU, fr = [];
      for (const [a, b] of [[[-X, -Y], [X, -Y]], [[X, -Y], [X, Y]], [[X, Y], [-X, Y]], [[-X, Y], [-X, -Y]]]) fr.push(a[0], a[1], 0, b[0], b[1], 0, a[0], a[1], Z, b[0], b[1], Z, a[0], a[1], 0, a[0], a[1], Z);
      G.userData.frame = glowLines(G, fr, cargoStyle.frame, true, 3);
      /* the ship's lines behind and under the grid dimmed (back faces only, so the containers in front stay clear) */
      const shade = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({color: 0x01050a, transparent: true, opacity: .55, depthWrite: false, side: THREE.BackSide}));
      shade.scale.set(cx * CU, cy * CU, cz * CU); shade.position.z = cz * CU / 2; shade.renderOrder = 1; G.add(shade);
      const pts = []; for (let i = 1; i < cx; i++) pts.push(ox + i * CU, oy, .012, ox + i * CU, oy + cy * CU, .012); for (let j = 1; j < cy; j++) pts.push(ox, oy + j * CU, .012, ox + cx * CU, oy + j * CU, .012);
      if (pts.length) glowLines(G, pts, cargoStyle.floor, false, 2);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(cx * CU, cy * CU), new THREE.MeshBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .05, side: THREE.DoubleSide, depthWrite: false}));
      floor.position.z = 0.01; G.add(floor);
      for (const b of g.boxes || []){
        const col = new THREE.Color(b.color || "#ffb347"), sel = cargoSel.id && b.id === cargoSel.id, dim = (cargoSel.key && b.key !== cargoSel.key) || (cargoFocus && !cargoFocus.has(b.key));
        const cxp = ox + (b.x + b.w / 2) * CU, cyp = oy + (b.y + b.d / 2) * CU, slot = new THREE.Vector3(b.w * CU, b.d * CU, b.h * CU);
        const tpl = crateTpl?.[String(b.scu)];
        if (tpl){
          const m = new THREE.Mesh(tpl.geometry, tpl.material), bb = tpl.geometry.boundingBox;
          const longY = (bb.max.y - bb.min.y) >= (bb.max.x - bb.min.x);   // the model's long side
          m.rotation.z = (b.d >= b.w) === longY ? 0 : Math.PI / 2;
          m.userData.crate = true; m.position.set(cxp, cyp, b.z * CU); G.add(m);
          const tint = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: dim ? .08 : .3, depthWrite: false}));   // the contract's colour over the game's texture
          const sx = bb.max.x - bb.min.x, sy = bb.max.y - bb.min.y, turned = m.rotation.z !== 0;   // over the model, which can be smaller than its slot
          tint.scale.set((turned ? sy : sx) + .02, (turned ? sx : sy) + .02, bb.max.z - bb.min.z + .02); tint.position.set(cxp, cyp, b.z * CU + (bb.min.z + bb.max.z) / 2); tint.renderOrder = 1; G.add(tint);
          if (dim){ const o = new THREE.Mesh(unitBox, dimMat); o.scale.copy(slot).multiplyScalar(1.01); o.position.set(cxp, cyp, (b.z + b.h / 2) * CU); o.renderOrder = 4; G.add(o); }
        } else {
          const m = new THREE.Mesh(unitBox, new THREE.MeshStandardMaterial({color: col, roughness: .6, metalness: .1, transparent: dim, opacity: dim ? .25 : 1, emissive: col, emissiveIntensity: .18}));
          m.scale.copy(slot).addScalar(-.06); m.position.set(cxp, cyp, (b.z + b.h / 2) * CU); G.add(m);
        }
        const e = new THREE.LineSegments(unitEdges, new THREE.LineBasicMaterial({color: sel ? 0xffffff : col, transparent: true, opacity: dim ? .25 : sel ? 1 : .9, depthTest: !sel}));
        e.scale.copy(slot).addScalar(-.02); e.position.set(cxp, cyp, (b.z + b.h / 2) * CU); e.renderOrder = sel ? 6 : 1; G.add(e);
        const pk = new THREE.Mesh(unitBox, pickMat); pk.scale.copy(slot); pk.position.copy(e.position); pk.userData.cargo = b; G.add(pk); cargoBoxes.push(pk);
      }
    });
    cargoGhostSet(cargoGhost, true);
    root.updateMatrixWorld(true); dirty = true;
  }
  /* the drop preview: green or red box where it would go, and its footprint on the floor */
  const ghostRoot = new THREE.Group(); root.add(ghostRoot);
  function cargoGhostSet(g, keep){
    if (!keep && JSON.stringify(g) === JSON.stringify(cargoGhost)) return;
    cargoGhost = g || null; ghostRoot.traverse(o => { if (o === ghostRoot) return; o.material?.dispose?.(); if (o.geometry && o.geometry !== unitBox && o.geometry !== unitEdges) o.geometry.dispose(); }); ghostRoot.clear();
    const G = g && cargoGroups[g.gi], cells = g && cargoLast[g.gi]?.cells; if (!G || !cells){ dirty = true; return; }
    const hold = new THREE.Group(); hold.matrixAutoUpdate = false; hold.matrix.copy(G.matrix); ghostRoot.add(hold);
    const ox = -cells[0] * CU / 2, oy = -cells[1] * CU / 2, col = g.ok ? 0x7dff9a : 0xff5a4a;
    const box = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .32, depthWrite: false, depthTest: false}));
    box.scale.set(g.w * CU - .04, g.d * CU - .04, g.h * CU - .04); box.position.set(ox + (g.x + g.w / 2) * CU, oy + (g.y + g.d / 2) * CU, (g.z + g.h / 2) * CU); box.renderOrder = 7; hold.add(box);
    const ed = new THREE.LineSegments(unitEdges, new THREE.LineBasicMaterial({color: col, depthTest: false})); ed.scale.copy(box.scale); ed.position.copy(box.position); ed.renderOrder = 8; hold.add(ed);
    const x0 = Math.max(0, g.x), y0 = Math.max(0, g.y), x1 = Math.min(cells[0], g.x + g.w), y1 = Math.min(cells[1], g.y + g.d);
    if (x1 > x0 && y1 > y0){ const f = new THREE.Mesh(new THREE.PlaneGeometry((x1 - x0) * CU, (y1 - y0) * CU), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .45, depthWrite: false, depthTest: false, side: THREE.DoubleSide}));
      f.position.set(ox + (x0 + x1) / 2 * CU, oy + (y0 + y1) / 2 * CU, .02); f.renderOrder = 6; hold.add(f); }
    root.updateMatrixWorld(true); dirty = true;
  }
  if (opts.onCargo){ const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    renderer.domElement.addEventListener("pointermove", e => { if (!cargoBoxes.length) return;
      const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1);
      ray.setFromCamera(ndc, camera); const hit = ray.intersectObjects(cargoBoxes, false)[0];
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
  const pinLayer = document.createElement("div"); pinLayer.className = "m3d-pins"; host.appendChild(pinLayer); undo(() => pinLayer.remove());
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
  let alive = true, dirty = true, swapSeq = 0, paintSeq = 0; undo(() => { alive = false; });
  /* ---- hologram modes and markers (Ship Intel) ---- */
  const holoU = {uColor: {value: new THREE.Color(0x5fe3ff)}, uTime: {value: 0}, uBase: {value: .06}, uRim: {value: .85}, uScan: {value: .5},
    uPow: {value: 1}, uSweep: {value: -1e9}, uSweepA: {value: 0}, uGlow: {value: 0}};   // Interlink fx: power level, power-up sweep (world y), extra glow
  const holoMat = new THREE.ShaderMaterial({uniforms: holoU, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `#include <logdepthbuf_pars_fragment>
      uniform vec3 uColor; uniform float uTime, uBase, uRim, uScan, uPow, uSweep, uSweepA, uGlow; varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){
        #include <logdepthbuf_fragment>
         float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); f = pow(f, 2.4);
        float scan = 0.5 + 0.5 * sin(vW.y * 9.0 - uTime * 2.2); float band = smoothstep(0.985, 1.0, sin(vW.y * 0.35 - uTime * 0.9));
        float a = (uBase + f * uRim + uScan * (scan * 0.05 + band * 0.18)) * (0.22 + 0.78 * uPow);
        float sw = uSweepA * (1.0 - smoothstep(0.0, 0.9, abs(vW.y - uSweep)));                 // the power-up sweep
        vec3 col = mix(vec3(0.36, 0.42, 0.5), uColor, uPow) * (0.6 + f + uGlow) + vec3(0.7, 0.95, 1.0) * sw;
        gl_FragColor = vec4(col, clamp(a + sw * 0.7 + uGlow * 0.15, 0.0, 1.0)); }`});
  const hidden = new THREE.MeshBasicMaterial({visible: false});
  const edgeMat = new THREE.LineBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .32, depthWrite: false, blending: THREE.AdditiveBlending});
  KEEP.add(holoMat).add(hidden).add(edgeMat);           // shared by every part: not freed with one
  const holoRoot = new THREE.Group(); root.add(holoRoot); let edgesBuilt = false, holoMode = "solid";
  function drawnGeometry(m){            // only the groups the model really draws (the hull also holds NoDraw / damage proxies)
    const g = m.geometry, mats = [].concat(m.material), keep = [];
    for (const gr of g.groups.length ? g.groups : [{start: 0, count: g.index ? g.index.count : g.attributes.position.count, materialIndex: 0}]){
      const mt = mats[gr.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0) continue;
      for (let i = gr.start; i < gr.start + gr.count; i++) keep.push(g.index ? g.index.getX(i) : i); }
    KEEP.add(g.attributes.position);     // borrowed: freeing the copy mustn't free the model's vertices (disposeGeo)
    const out = new THREE.BufferGeometry(); out.setAttribute("position", g.attributes.position); out.setIndex(keep); return out;
  }
  /* the outlines are worked out in the mesh workers, one part at a time, and appear as they're done: on a big hull this
     took a few hundred ms in one go on the page (the hitch while a ship loads) */
  let edgeGen = 0;
  function clearEdges(){ disposeTree(holoRoot); holoRoot.clear(); edgesBuilt = false; edgeGen++; }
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
  let holoK = 1;   // hologram strength: Cargo Planner dims the ship so the grids stand out
  function holo(mode, color){
    if (opts.holoOnly && mode === "solid") mode = "holo";   // built without its real materials: always the hologram
    holoMode = mode; holoU.uColor.value.set(color); edgeMat.color.set(color);
    for (const r of grid.children) r.material.color?.set?.(color);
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
    holoU.uBase.value = (mode === "xray" ? .015 : .3) * holoK; holoU.uRim.value = (mode === "xray" ? .35 : 1.0) * holoK; holoU.uScan.value = (mode === "xray" ? .25 : .7) * holoK;   // external: one skin layer (occluded), so a denser fill
    const bl = mode === "holo" ? THREE.NormalBlending : THREE.AdditiveBlending; if (holoMat.blending !== bl){ holoMat.blending = bl; holoMat.needsUpdate = true; }
    if (partSolid !== (mode === "holo")){ partSolid = mode === "holo"; for (const m of partMats.values()) m.dispose(); partMats.clear(); if (partMesh && partCols) setParts(partCols, partPick); }
    edgeMat.opacity = (mode === "xray" ? .2 : .3) * holoK;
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
    if (!cols){ if (partMesh){ root.remove(partMesh); disposeGeo(partMesh.geometry); partMesh = null; } hull.visible = true; dirty = true; return; }
    const o = origMats.get(hull) || hull.material, mats = [], idx = new Map(), G = hull.geometry;
    // the hull's own buffers, borrowed (KEEP): freeing this copy used to free them, and the hull drew from deleted buffers
    const g = new THREE.BufferGeometry(); for (const k in G.attributes){ KEEP.add(G.attributes[k]); g.setAttribute(k, G.attributes[k]); } KEEP.add(G.index); g.setIndex(G.index);
    G.groups.forEach((gr, k) => { const mt = [].concat(o)[gr.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0) return;
      const c = cols[k]; if (c == null) return;
      if (!idx.has(c)){ idx.set(c, mats.length); mats.push(partMat(c)); }
      g.addGroup(gr.start, gr.count, idx.get(c)); g.groups[g.groups.length - 1].src = k; });
    if (partMesh){ root.remove(partMesh); disposeGeo(partMesh.geometry); }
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
  KEEP.add(depthMat);
  let occl = null;
  function dropOccl(){ if (occl){ root.remove(occl); disposeTree(occl); occl = null; } }   // rebuilt for the new pose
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
    dropOccl();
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
    dropOccl();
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
    dropOccl();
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
  const markLayer = document.createElement("div"); markLayer.className = "m3d-marks"; host.appendChild(markLayer); undo(() => markLayer.remove());
  const markRoot = new THREE.Group(); root.add(markRoot); const marks = []; const MCOL = {power: 0xff5a4a, quantum: 0xffb03a, shield: 0x6fb8ff, cooler: 0x7ef0ff, radar: 0xc99bff,
    door: 0x7dff9a, breach: 0x7dff9a, airlock: 0x7dff9a, dock: 0x7dff9a, lift: 0x7dff9a, hatch: 0x7dff9a, cockpit: 0x7dff9a};
  function markers(list, onMark){
    disposeTree(markRoot); markRoot.clear(); markLayer.innerHTML = ""; marks.length = 0;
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
  /* the wall is built once per face count and then follows the shields: each face rises and brightens as it charges,
     sinks and fades as it drains (NAV, power off), flares red when it drops (a hit). A ship that reports one face gets
     one ring all the way round (Marauder: 1 face; Constellation: 4). */
  function buildShieldWall(n){
    if (SW){ scene.remove(SW.group); SW.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); SW = null; }
    if (!n) return;
    const sz = box.getSize(new THREE.Vector3()), rad = Math.max(sz.x, sz.z) * .62, h = Math.max(sz.y * 1.1, rad * .45);
    const group = new THREE.Group(); group.position.set(center.x, box.min.y - R * .02, center.z); scene.add(group);
    const centre = [Math.PI, 0, Math.PI * 1.5, Math.PI * .5];          // front (-Z), back (+Z), left (-X), right (+X): CylinderGeometry theta 0 = +Z
    const faces = [];
    for (let i = 0; i < Math.min(4, n); i++){
      const one = n === 1, span = one ? Math.PI * 2 : Math.PI / 2 * .94;
      const g = new THREE.CylinderGeometry(rad, rad, h, one ? 96 : 32, 1, true, one ? 0 : centre[i] - span / 2, span);
      g.translate(0, h / 2, 0); const m = new THREE.Mesh(g, swMat()); group.add(m); faces.push({m, v: 1, d: 0, hit: 0});
    }
    const ring = new THREE.Mesh(new THREE.RingGeometry(rad * .985, rad, 128), new THREE.MeshBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .45, side: THREE.DoubleSide, depthWrite: false}));
    ring.rotation.x = -Math.PI / 2; ring.position.y = .01; group.add(ring);
    const ticks = [];                                                    // a tick ring just outside the wall
    for (let i = 0; i < 72; i++){ const a = i / 72 * Math.PI * 2, l = i % 6 ? .03 : .08; ticks.push(Math.cos(a) * rad * 1.04, 0, Math.sin(a) * rad * 1.04, Math.cos(a) * rad * (1.04 + l), 0, Math.sin(a) * rad * (1.04 + l)); }
    const tg = new THREE.BufferGeometry(); tg.setAttribute("position", new THREE.Float32BufferAttribute(ticks, 3));
    const tk = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: .35, depthWrite: false})); tk.position.y = .01; group.add(tk);
    SW = {group, faces, ring, tk, n, rad, h, col: new THREE.Color(0x5fe3ff)};
  }
  let swPrev = 0;
  function shieldStep(t){
    let busy = false; const now = t / 1000;
    const dt = swPrev ? Math.min(.1, (t - swPrev) / 1000) : 0; swPrev = t;
    if (SW) for (const f of SW.faces){
      if (f.hit > 0.001){ f.hit *= .93; busy = true; } else f.hit = 0;
      const want = f.v;                                                  // charge and drain: about a second to follow the game
      if (Math.abs(f.d - want) > .002){ f.d += (want - f.d) * Math.min(1, dt * 2.6); busy = true; } else f.d = want;
      const u = f.m.material.uniforms; u.uHit.value = f.hit; u.uA.value = f.d < .01 ? 0 : .1 + f.d * .9;
      f.m.scale.y = Math.max(.001, .15 + .85 * Math.sqrt(f.d));          // the wall stands up as it charges
      u.uColor.value.copy(f.d < .25 && f.d > .01 ? AMBER : SW.col);
    }
    const k = (now - flashT) / 1.4;
    if (k >= 0 && k <= 1.05){ const e = Math.min(1, k); const c = flashCol.clone().lerp(baseCol, e * e); holoU.uColor.value.copy(c); edgeMat.color.copy(c); busy = true; flashOn = true; }
    else if (flashOn){ flashOn = false; holoU.uColor.value.copy(baseCol); edgeMat.color.copy(baseCol); busy = true; }   // a skipped frame must not leave it half red
    return busy;
  }
  let flashOn = false;
  const AMBER = new THREE.Color(0xffb03a);

  /* ---- Interlink flight effects (opts.fx; KinaImma 12-19: "let's go all out"). Driven by fx(state) from the deck with
     what the game reports, eased here so every change moves:
       - attitude: the ship banks into turns (heading rate), noses up or down with vertical speed, and shakes under G
         (there is no attitude in telemetry: this is motion, never shown as numbers); it floats above the pad in flight
       - quantum: a spool ring fills around the ship (NAV), calibration lights dots on an orbit that spins faster as it
         locks, aligning draws a beam off the nose, travel sends star streaks past the ship, arrival flashes and rings out
       - boost: the engines glow and stretch with boost output
       - power: off dims the hologram to grey; power on sweeps a scan line up the hull
       - hits: a hull hit (hullHit) also jolts the ship; a missile lock puts a red ring round it */
  const FX = {on: !!opts.fx, want: {power: 1, landed: true, speed: 0, vs: 0, g: 1, hdg: null, qt: "", spool: 0, cal: 0, boost: 0, misl: false},
    bank: 0, pitch: 0, hover: 0, pow: 1, spool: 0, cal: 0, align: 0, travel: 0, boost: 0, misl: 0, flash: 0, ring: 0, jolt: 0,
    hdgPrev: null, hdgAt: 0, hdgRate: 0, prev: 0, orbit: 0, qtPrev: "", dp: 0, kick: 0, jflash: 0, stretch: 0, coll: 0};
  let pivot = null, fxRoot = null;
  if (FX.on){
    pivot = new THREE.Group(); pivot.position.copy(center); scene.add(pivot);
    scene.remove(root); pivot.add(root); root.position.copy(center).negate();   // the ship now turns about its own middle
    fxRoot = new THREE.Group(); fxRoot.position.copy(center); scene.add(fxRoot);  // effects that stay level (rings, orbit, streaks)
  }
  const glowTex = (() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d");
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(.25, "rgba(160,240,255,.85)"); gr.addColorStop(1, "rgba(95,227,255,0)");
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
  /* light: adds colour, and raises the canvas alpha only as far as that colour's brightness.
     (12-20) It used to leave the alpha alone. Colour over a clear spot is then "brighter than its alpha", which the
     browser may drop when it composites the canvas (on some GPUs, or under a CSS filter): every quantum effect vanished
     on KinaImma's PC. Alpha = brightest channel keeps each pixel valid, and still no dark smudges (plain additive raised
     the alpha by the full opacity, so faint parts darkened the page behind the transparent canvas). */
  const lightFrag = sh => { sh.fragmentShader = sh.fragmentShader.replace(/\}\s*$/,
    "  gl_FragColor.rgb = clamp(gl_FragColor.rgb * gl_FragColor.a, 0.0, 1.0); gl_FragColor.a = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b));\n}\n"); };
  const additive = (o = {}) => Object.assign({transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    onBeforeCompile: lightFrag, customProgramCacheKey: () => "el-light"}, o);
  const ringMat = (col) => new THREE.ShaderMaterial(additive({uniforms: {uCol: {value: new THREE.Color(col)}, uProg: {value: 0}, uA: {value: 0}, uTime: holoU.uTime},
    side: THREE.DoubleSide,
    vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 uCol; uniform float uProg, uA, uTime; varying vec2 vP;
      void main(){ float a = fract(atan(vP.x, -vP.y) / 6.2831853 + 1.0);
        float lit = step(a, uProg); float head = smoothstep(0.06, 0.0, abs(a - uProg)) * step(0.001, uProg) * step(uProg, 0.999);
        float tick = step(0.5, fract(a * 60.0)) * 0.35 + 0.65;
        float alpha = uA * (0.12 + lit * 0.75 * tick + head * 1.2);
        gl_FragColor = vec4(uCol * (1.0 + head * 1.5), alpha); }`}));
  let FXO = null, rad0 = 1;
  function fxBuild(){
    if (!FX.on || FXO) return;
    const sz = box.getSize(new THREE.Vector3()), rad = Math.max(sz.x, sz.z) * .62, yMid = 0, yLow = box.min.y - center.y;
    FXO = {rad}; rad0 = rad;
    // spool ring: a flat ring round the ship that fills clockwise from the nose
    FXO.spool = new THREE.Mesh(new THREE.RingGeometry(rad * 1.12, rad * 1.17, 192, 1), ringMat(0x5fe3ff));
    FXO.spool.rotation.x = -Math.PI / 2; FXO.spool.position.y = yLow + R * .02; fxRoot.add(FXO.spool);
    /* quantum, after the game's own look (KinaImma's references, 12-19: Ares Inferno, Perseus and Liberator jumps):
       calibrating closes a lock reticle on the spot ahead of the nose, aligning draws a beam to it; the jump kicks only
       the hologram's frame, and the ship drops into a tunnel: streaks rushing past along its length, a blue-violet haze
       streaming by, now and then a broad band of teal, green or violet light, and a blue glow round the hull. The
       ship's angle never changes. Arrival: the tunnel lets go, a flash and a ring. */
    const noseZ = sz.z / 2, dDist = noseZ + R * .42;
    FXO.noseZ = noseZ; FXO.dDist = dDist;
    FXO.dDir = new THREE.Vector3(0, 0, -1);
    FXO.drive = new THREE.Group(); FXO.drive.position.set(0, 0, -dDist); pivot.add(FXO.drive);
    const spr = (col, dt = false) => new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: col, opacity: 0, depthTest: dt})));
    // the lock: a bracket ring that closes in on the point as calibration rises
    FXO.dLockU = {uA: {value: 0}, uCal: {value: 0}, uTime: holoU.uTime};
    FXO.dLock = new THREE.Mesh(new THREE.RingGeometry(.86, 1, 64, 1), new THREE.ShaderMaterial(additive({uniforms: FXO.dLockU, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uA, uCal, uTime; varying vec2 vP; void main(){ float a = atan(vP.y, vP.x) / 6.2831853 + 0.5;
        float seg = step(0.62, fract(a * 4.0 + uTime * (0.15 + uCal * 0.6)));      // four brackets, spinning faster as it locks
        gl_FragColor = vec4(mix(vec3(0.55, 0.85, 1.0), vec3(1.0), uCal * uCal), uA * seg); }`})));
    FXO.drive.add(FXO.dLock);
    // alignment beam: from the nose to the point (a unit strip along -Z, stretched to length)
    const bg = new THREE.PlaneGeometry(R * .035, 1); bg.rotateX(-Math.PI / 2); bg.translate(0, 0, -.5);
    FXO.beamU = {uA: {value: 0}, uTime: holoU.uTime};
    FXO.beam = new THREE.Mesh(bg, new THREE.ShaderMaterial(additive({uniforms: FXO.beamU, side: THREE.DoubleSide,
      vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uA, uTime; varying vec2 vU; void main(){ float d = step(0.5, fract(vU.y * 9.0 - uTime * 3.0));
        float edge = 1.0 - abs(vU.x - 0.5) * 2.0;
        gl_FragColor = vec4(vec3(0.7, 0.95, 1.0), uA * edge * edge * (0.3 + d * 0.7)); }`})));
    FXO.beam.position.z = -noseZ; FXO.beam.scale.z = dDist - noseZ; pivot.add(FXO.beam);
    // the tunnel: everything below runs along the ship's length (front = -Z) and moves with it
    FXO.qy = new THREE.Group(); pivot.add(FXO.qy);
    // streaks: long thin lines rushing past, mostly white, some blue; kept off the hull's middle so the ship stays clear
    const S = 260, sp = new Float32Array(S * 6), sc = new Float32Array(S * 6), seed = [];
    const PAL = [[1, 1, 1], [1, 1, 1], [.9, .95, 1], [.55, .85, 1], [.6, .75, 1]];
    for (let i = 0; i < S; i++){ const a = Math.random() * Math.PI * 2, u = Math.random(), r = rad * (.95 + u * u * 2.4), c = PAL[i % PAL.length];
      seed.push({x: Math.cos(a) * r, y: Math.sin(a) * r * .8, z: (Math.random() * 2 - 1) * R * 4, k: .6 + Math.random() * .8});
      const b = (1 - u * .55) * (.7 + Math.random() * .3); sc.set([c[0] * b, c[1] * b, c[2] * b, 0, 0, 0], i * 6); }   // bright head, the tail fades out
    const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.BufferAttribute(sp, 3)); sg.setAttribute("color", new THREE.BufferAttribute(sc, 3));
    FXO.streaks = new THREE.LineSegments(sg, new THREE.LineBasicMaterial(additive({vertexColors: true, opacity: 0})));
    FXO.streaks.frustumCulled = false; FXO.seed = seed; FXO.qy.add(FXO.streaks);
    FXO.hoops = [];
    // the haze: an open tube round the ship, blue-violet cloud streaming backwards on its inside
    const TL = R * 18, tg = new THREE.CylinderGeometry(R * 4.5, R * 4.5, TL, 48, 1, true); tg.rotateX(Math.PI / 2);   // wide enough that the camera sits inside it: no edges
    FXO.tunU = {uA: {value: 0}, uTime: holoU.uTime, uRun: {value: 0}};
    FXO.tunnel = new THREE.Mesh(tg, new THREE.ShaderMaterial(additive({uniforms: FXO.tunU, side: THREE.BackSide,
      vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform float uA, uTime, uRun; varying vec2 vU;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main(){ vec2 p = vec2(vU.x * 7.0, vU.y * 3.0 + uRun);                 // stretched along the length, running backwards
          float c = n(p) * 0.6 + n(p * 2.3 + 4.0) * 0.4;
          float ends = smoothstep(0.0, 0.4, vU.y) * smoothstep(1.0, 0.6, vU.y);
          vec3 col = mix(vec3(0.25, 0.35, 0.85), vec3(0.55, 0.4, 0.95), n(p * 0.5 + 9.0));
          gl_FragColor = vec4(col, uA * ends * (0.08 + 0.22 * c * c)); }`})));
    FXO.tunnel.visible = false; FXO.qy.add(FXO.tunnel);
    // bands of light: broad soft strips of teal, green, violet or blue that sweep past now and then
    const bandG = new THREE.PlaneGeometry(1, 1); bandG.rotateX(-Math.PI / 2);
    FXO.bands = [0, 1, 2, 3, 4].map(i => { const m = new THREE.Mesh(bandG, new THREE.ShaderMaterial(additive({side: THREE.DoubleSide,
        uniforms: {uA: {value: 0}, uCol: {value: new THREE.Color(0x3ef0c8)}},
        vertexShader: `varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform float uA; uniform vec3 uCol; varying vec2 vU; void main(){ float w = 1.0 - abs(vU.x - 0.5) * 2.0;
          float l = smoothstep(0.0, 0.35, vU.y) * smoothstep(1.0, 0.5, vU.y); gl_FragColor = vec4(uCol, uA * w * w * l); }`})));
      m.visible = false; m.userData = {z: 99, a: 0, k: 1}; FXO.qy.add(m); return m; });
    // dust: fine specks streaming past at different depths
    const ND = 420, dp = new Float32Array(ND * 3), dseed = [];
    for (let i = 0; i < ND; i++){ const a = Math.random() * Math.PI * 2, r = rad * (.6 + Math.random() * 3.2); dseed.push({x: Math.cos(a) * r, y: Math.sin(a) * r * .8, z: (Math.random() * 2 - 1) * R * 4, k: .4 + Math.random()}); }
    const dg = new THREE.BufferGeometry(); dg.setAttribute("position", new THREE.BufferAttribute(dp, 3));
    FXO.dust = new THREE.Points(dg, new THREE.PointsMaterial(additive({map: glowTex, color: 0xcfe6ff, size: R * .03, sizeAttenuation: true, opacity: 0})));
    FXO.dust.frustumCulled = false; FXO.dseed = dseed; FXO.qy.add(FXO.dust);
    // the glow round the hull: blue haze under and along it, a small blue light at the nose
    FXO.haze = [spr(0x3f8cff), spr(0x5fb8ff), spr(0x7fd0ff)];
    FXO.haze[0].position.set(0, -sz.y * .35, 0); FXO.haze[1].position.set(0, 0, noseZ * .6); FXO.haze[2].position.set(0, 0, -noseZ * .95);
    for (const h of FXO.haze) FXO.qy.add(h);
    // the jump: a blue-white flash at the nose
    FXO.jFlash = spr(0xbfe8ff); FXO.jFlash.position.z = -noseZ; pivot.add(FXO.jFlash);
    // arrival: a ring that bursts out on the pad
    FXO.burst = new THREE.Mesh(new THREE.RingGeometry(rad * .96, rad, 128), new THREE.MeshBasicMaterial(additive({color: 0xbff6ff, opacity: 0, side: THREE.DoubleSide})));
    FXO.burst.rotation.x = -Math.PI / 2; FXO.burst.position.y = yLow + R * .03; fxRoot.add(FXO.burst);
    // engines: a core and a wide flare behind the ship (rear = +Z)
    const rear = box.max.z - center.z;
    FXO.eng = [new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: 0xbff6ff, opacity: 0, depthTest: false}))), new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: 0x5fe3ff, opacity: 0, depthTest: false})))];   // seen through the hull, as a hologram would
    for (const e of FXO.eng){ e.position.set(0, (box.min.y + box.max.y) / 2 - center.y, rear + R * .02); pivot.add(e); }
    // missile lock: a red ring that pulses round the pad
    FXO.misl = new THREE.Mesh(new THREE.RingGeometry(rad * 1.22, rad * 1.27, 128), new THREE.MeshBasicMaterial(additive({color: 0xff3b3b, opacity: 0, side: THREE.DoubleSide})));
    FXO.misl.rotation.x = -Math.PI / 2; FXO.misl.position.y = yLow + R * .025; fxRoot.add(FXO.misl);
    FXO.yMid = yMid; FXO.sweep = 1e9;
  }
  /* hull damage marks: embers on the hull, more as hull health falls, placed on the side the hit came from (the shield
     face that dropped just before, from the deck). The side is real; the spot on that side is a best guess: telemetry
     only has one hull number. They clear as the hull is repaired. */
  const DMG = [];
  function hullDamage(h, side){
    if (!FX.on || !FXO) return;
    const want = Math.round(THREE.MathUtils.clamp(1 - h, 0, 1) * 16);
    while (DMG.filter(d => !d.out).length > want){ const d = DMG.find(x => !x.out); d.out = true; }
    const sz = box.getSize(new THREE.Vector3()), hx = sz.x / 2, hy = sz.y / 2, hz = sz.z / 2, cz = center.z, r = () => Math.random() * 2 - 1;
    while (DMG.filter(d => !d.out).length < want){
      const s = side || ["front", "back", "left", "right"][Math.floor(Math.random() * 4)];
      const p = s === "front" ? [r() * hx * .45, r() * hy * .35, -hz * (.55 + Math.random() * .3)] : s === "back" ? [r() * hx * .45, r() * hy * .35, hz * (.55 + Math.random() * .3)]
        : s === "left" ? [-hx * (.35 + Math.random() * .45), r() * hy * .3, r() * hz * .5] : [hx * (.35 + Math.random() * .45), r() * hy * .3, r() * hz * .5];
      const sp = new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: 0xff5a3a, opacity: 0, depthTest: false})));
      sp.position.set(p[0], p[1], p[2]); pivot.add(sp);
      DMG.push({sp, born: performance.now() / 1000, out: false, k: .6 + Math.random() * .8, ph: Math.random() * 6});
    }
    dirty = true;
  }
  function dmgStep(now, dt){
    for (let i = DMG.length - 1; i >= 0; i--){ const d = DMG[i], age = now - d.born;
      const pop = Math.max(0, 1 - age / .6);                                     // a bright pop when it lands, then a smouldering ember
      const ember = (.45 + .25 * Math.sin(now * 3.1 * d.k + d.ph) * Math.sin(now * 1.7 + d.ph)) * FX.pow;
      if (d.out){ d.sp.material.opacity -= dt * 1.2; if (d.sp.material.opacity <= 0){ pivot.remove(d.sp); d.sp.material.dispose(); DMG.splice(i, 1); } continue; }
      d.sp.material.opacity = Math.min(1, ember + pop);
      d.sp.material.color.setHex(pop > .1 ? 0xffd2a0 : 0xff5a3a);
      const sc = R * (.085 * d.k + .2 * pop); d.sp.scale.set(sc, sc, 1);
    }
  }
  /* destroyed (Interlink, KinaImma 2026-12-19): the hologram breaks apart from the part that took the fatal hit.
     Game.log names it ("<FatalCollision> … [Part: Nose"), and it's one of the ship's damage parts: H is
     item/hull.<ship>.json.gz (parts, and the part of each hull draw group), so the pieces are the game's own damage parts.
     The hit part and its children blow out hardest, the rest drift apart less the further they are, and the outline of
     the ship stays where it was as a faint red ghost. Without H the hull splits by region; without a part, from the middle.
     Root space here is game space: +Y forward, +Z up. */
  let WR = null;
  const wreckVS = `#include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); vW = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * mv;
      #include <logdepthbuf_vertex>
      }`;
  const wreckFS = `#include <logdepthbuf_pars_fragment>
      uniform float uTime, uHeat, uA, uSeed; uniform vec3 uCol; varying vec3 vN; varying vec3 vV; varying vec3 vW;
      void main(){
      #include <logdepthbuf_fragment>
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0);
        float scan = 0.5 + 0.5 * sin(vW.y * 11.0 - uTime * 3.0);
        float gl = step(0.9, fract(sin(floor(uTime * 12.0) * 12.9898 + uSeed * 78.233) * 43758.5453));   // a piece drops out for a frame now and then
        vec3 c = mix(uCol, vec3(1.0, 0.86, 0.62), uHeat);
        float a = (0.02 + f * 0.55 + scan * 0.03 + uHeat * 0.3) * uA * (1.0 - gl * 0.55);   // additive and see-through: kept low so stacked layers stay red, not white
        gl_FragColor = vec4(c * (0.45 + f * 0.55 + uHeat * 0.9), clamp(a, 0.0, 1.0)); }`;
  function wreckMat(seed){
    return new THREE.ShaderMaterial({uniforms: {uTime: holoU.uTime, uHeat: {value: 0}, uA: {value: 0}, uSeed: {value: seed}, uCol: {value: new THREE.Color(0xff5236)}},
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, vertexShader: wreckVS, fragmentShader: wreckFS});
  }
  function wreck(o = {}){
    if (WR || !hull) return !!WR;
    const H = o.hull && Array.isArray(o.hull.parts) ? o.hull : null, G = hull.geometry, n = G.groups.length;
    const gm = H ? (H.g?.length === n ? H.g : H.ga?.length === n ? H.ga : null) : null;
    const rootP = H ? Math.max(0, H.parts.findIndex(p => p.tier === "vital" && p.p < 0)) : 0;
    const want = String(o.part || "").toLowerCase(), hitP = H && want ? H.parts.findIndex(p => String(p.n).toLowerCase() === want) : -1;
    const fam = new Set(); if (hitP >= 0){ fam.add(hitP); let grew = true; while (grew){ grew = false; H.parts.forEach((p, i) => { if (!fam.has(i) && fam.has(p.p)){ fam.add(i); grew = true; } }); } }
    const mats = [].concat(origMats.get(hull) || hull.material), P = G.attributes.position, I = G.index, v = new THREE.Vector3();
    // the drawn hull groups, each with its centre (sampled), keyed by damage part
    const box = new THREE.Box3(), byKey = new Map();
    G.groups.forEach((gr, k) => { const mt = mats[gr.materialIndex]; if (!mt || mt.visible === false || mt.opacity === 0 || !gr.count) return;
      const c = new THREE.Vector3(); let m = 0; const step = Math.max(3, Math.floor(gr.count / 60) * 3);
      for (let i = gr.start; i < gr.start + gr.count; i += step){ v.fromBufferAttribute(P, I ? I.getX(i) : i); c.add(v); m++; }
      c.divideScalar(Math.max(1, m)).applyMatrix4(hull.matrix); box.expandByPoint(c);
      let pi = gm ? gm[k] : -1; if (pi < 0) pi = rootP;
      (byKey.get(pi) || byKey.set(pi, []).get(pi)).push({gr, c}); });
    if (!byKey.size) return false;
    const bs = box.getSize(new THREE.Vector3()), bc = box.getCenter(new THREE.Vector3());
    // big parts (the main body, or the whole hull without damage data) split into regions so they come apart too
    const cell = g => `${Math.floor((g.c.x - box.min.x) / (bs.x / 3 + 1e-6))},${Math.floor((g.c.y - box.min.y) / (bs.y / 4 + 1e-6))},${Math.floor((g.c.z - box.min.z) / (bs.z / 2 + 1e-6))}`;
    const chunks = [];
    for (const [pi, list] of byKey){
      const split = list.length > Math.max(12, n * .18) || !gm;
      const sub = new Map(); for (const g of list){ const k = split ? cell(g) : "all"; (sub.get(k) || sub.set(k, []).get(k)).push(g); }
      for (const gs of sub.values()) chunks.push({pi, gs});
    }
    // where it was hit: the named part's centre; else a guess from the name; else the middle
    const hit = new THREE.Vector3(); let hn = 0;
    for (const ch of chunks) if (fam.has(ch.pi)) for (const g of ch.gs){ hit.add(g.c); hn++; }
    if (hn) hit.divideScalar(hn);
    else { hit.copy(bc); const w = want;
      if (/nose|front|canopy|cockpit|neck|bow/.test(w)) hit.y = box.max.y; else if (/tail|rear|engine|thrust|stern|aft/.test(w)) hit.y = box.min.y;
      if (/left/.test(w)) hit.x = box.min.x; else if (/right/.test(w)) hit.x = box.max.x; else if (/wing/.test(w)) hit.x = box.max.x; }
    const group = new THREE.Group(); root.add(group);
    const rnd = (a, b) => a + Math.random() * (b - a), pieces = [];
    const addPiece = (mesh, c, near, inFam) => {
      const d = c.clone().sub(hit), dist = d.length(); if (dist < 1e-3) d.set(rnd(-1, 1), rnd(-1, 1), rnd(0, 1)); d.normalize();
      const fall = 1 / (1 + Math.pow(dist / (R * .45), 2));
      d.z += rnd(.05, .35); d.x += rnd(-.2, .2); d.y += rnd(-.2, .2); d.normalize();
      const reach = R * (.12 + .75 * fall + (inFam ? .6 : 0)) * rnd(.75, 1.3);
      const axis = new THREE.Vector3(rnd(-1, 1), rnd(-1, 1), rnd(-1, 1)).normalize(), spin = (.15 + 1.4 * fall + (inFam ? 1.6 : 0)) * rnd(.6, 1.3) * (Math.random() < .5 ? -1 : 1);
      pieces.push({mesh, c, dir: d, reach, axis, spin, heat: Math.min(1, fall * 1.6 + (inFam ? .6 : 0)), delay: dist / (R * 6) + (near ? 0 : .02), base: mesh.matrix.clone(), drift: rnd(.006, .02)});
    };
    let seed = 0;
    for (const ch of chunks){
      const idx = []; const c = new THREE.Vector3();
      for (const {gr, c: gc} of ch.gs){ c.add(gc); for (let i = gr.start; i < gr.start + gr.count; i++) idx.push(I ? I.getX(i) : i); }
      c.divideScalar(ch.gs.length);
      const g = new THREE.BufferGeometry(); g.setAttribute("position", P); if (G.attributes.normal) g.setAttribute("normal", G.attributes.normal); g.setIndex(idx);
      const m = new THREE.Mesh(g, wreckMat(++seed)); m.matrixAutoUpdate = false; m.matrix.copy(hull.matrix); m.frustumCulled = false; group.add(m);
      addPiece(m, c, true, fam.has(ch.pi));
    }
    // the separate parts (thrusters, guns, turrets) come off as pieces of their own
    const saved = [];
    for (const pm of parts){ if (!pm.visible) continue; saved.push([pm, pm.material, pm.matrix.clone()]);
      pm.geometry.computeBoundingBox?.(); const c = (pm.geometry.boundingBox ? pm.geometry.boundingBox.getCenter(new THREE.Vector3()) : new THREE.Vector3()).applyMatrix4(pm.matrix);
      pm.material = wreckMat(++seed); addPiece(pm, c, false, false); }
    // the flash, the shock shell and the sparks, at the hit
    const flash = new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: 0xfff1d6, opacity: 0, depthTest: false}))); flash.position.copy(hit); group.add(flash);
    const flare = new THREE.Sprite(new THREE.SpriteMaterial(additive({map: glowTex, color: 0xff5a2a, opacity: 0, depthTest: false}))); flare.position.copy(hit); group.add(flare);
    const shell = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.MeshBasicMaterial(additive({color: 0xff7a48, opacity: 0, wireframe: true}))); shell.position.copy(hit); group.add(shell);
    const ring = new THREE.Mesh(new THREE.RingGeometry(.94, 1, 96), new THREE.MeshBasicMaterial(additive({color: 0xffb27a, opacity: 0, side: THREE.DoubleSide}))); ring.position.copy(hit); group.add(ring);
    const NS = 160, sp = new Float32Array(NS * 3), sv = [];
    for (let i = 0; i < NS; i++){ const d = new THREE.Vector3(rnd(-1, 1), rnd(-1, 1), rnd(-.6, 1)).normalize(); sv.push({d, s: R * rnd(.25, 1.4), k: rnd(.6, 1.6)}); sp.set([hit.x, hit.y, hit.z], i * 3); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute("position", new THREE.BufferAttribute(sp, 3));
    const sparks = new THREE.Points(sg, new THREE.PointsMaterial(additive({map: glowTex, color: 0xffa060, size: R * .045, sizeAttenuation: true, opacity: 0, depthTest: false})));
    sparks.frustumCulled = false; group.add(sparks);
    // what stays: the outline (red, fading to a ghost); what goes: the solid hull, its depth copy, shields, every flight effect, the ember marks
    hull.visible = false; if (occl) occl.visible = false; if (partMesh) partMesh.visible = false;
    for (const d of DMG) d.out = true;
    if (FXO){ for (const m of [FXO.streaks, FXO.burst, FXO.misl, ...FXO.eng, ...FXO.haze, FXO.jFlash, FXO.dust]) m.material.opacity = 0;
      FXO.spool.material.uniforms.uA.value = 0; FXO.dLockU.uA.value = 0; FXO.beamU.uA.value = 0;
      FXO.tunnel.visible = false; for (const b of FXO.bands) b.visible = false; }
    renderer.domElement.style.transform = ""; FX.kicking = false;
    if (pivot){ pivot.position.copy(center); pivot.rotation.set(0, 0, 0); pivot.scale.set(1, 1, 1); }
    holoU.uGlow.value = 0;
    WR = {t0: -1, group, pieces, saved, flash, flare, shell, ring, sparks, sv, hit, part: o.part || "", edgeCol: edgeMat.color.clone(), edgeOp: edgeMat.opacity};
    dirty = true; return true;
  }
  function unwreck(){
    if (!WR) return;
    const kept = new Set(WR.saved.map(x => x[0]));
    for (const p of WR.pieces) if (!kept.has(p.mesh)){ p.mesh.geometry.dispose(); p.mesh.material.dispose(); }   // the hull's shared buffers upload again on its next frame
    for (const o of [WR.flash, WR.flare, WR.shell, WR.ring, WR.sparks]){ o.geometry?.dispose?.(); o.material.dispose(); }
    for (const [pm, mat, mx] of WR.saved){ pm.material.dispose(); pm.material = mat; pm.matrix.copy(mx); }
    root.remove(WR.group);
    hull.visible = !partMesh; if (partMesh) partMesh.visible = true; if (occl) occl.visible = holoMode === "holo";
    edgeMat.color.copy(baseCol); edgeMat.opacity = WR.edgeOp; if (SW) SW.group.visible = true;
    WR = null; FX.prev = 0; dirty = true;
  }
  const tmpM = new THREE.Matrix4(), tmpR = new THREE.Matrix4(), tmpT = new THREE.Matrix4(), tmpB = new THREE.Matrix4();
  function wreckStep(t){
    if (!WR) return false;
    const now = t / 1000; if (WR.t0 < 0) WR.t0 = now;
    const k = now - WR.t0;
    for (const p of WR.pieces){
      const a = Math.max(0, k - p.delay), s = 1 - Math.exp(-a * 3.4), drift = a * p.drift * R;           // a fast blast, then a slow drift apart
      const off = p.dir.clone().multiplyScalar(p.reach * s + drift);
      off.z += Math.sin(now * .8 + p.spin * 3) * R * .004 * Math.min(1, a);
      const ang = p.spin * s + a * p.spin * .02;
      tmpT.makeTranslation(p.c.x, p.c.y, p.c.z); tmpR.makeRotationAxis(p.axis, ang); tmpB.makeTranslation(-p.c.x, -p.c.y, -p.c.z);
      tmpM.makeTranslation(off.x, off.y, off.z).multiply(tmpT).multiply(tmpR).multiply(tmpB).multiply(p.base);
      p.mesh.matrix.copy(tmpM);
      const u = p.mesh.material.uniforms;
      u.uHeat.value = p.heat * Math.exp(-a * 1.6) * (a > 0 ? 1 : 0);
      u.uA.value = k < p.delay ? .25 : Math.max(.32, 1.25 - a * .28) * (.85 + .15 * Math.sin(now * 7 + p.spin * 5));
    }
    // the blast
    const fl = Math.exp(-k * 5);
    WR.flash.material.opacity = fl; WR.flash.scale.setScalar(R * (.25 + 1.3 * (1 - fl)));
    WR.flare.material.opacity = Math.min(1, k * 8) * Math.exp(-k * .9) * .8 * (.8 + .2 * Math.sin(now * 31)); WR.flare.scale.setScalar(R * (.35 + .25 * Math.sin(now * 3)));
    const sh = Math.min(1, k / .9); WR.shell.scale.setScalar(R * (.05 + .85 * (1 - Math.pow(1 - sh, 3)))); WR.shell.material.opacity = Math.pow(1 - sh, 2) * .16; WR.shell.rotation.z = now * .4;
    const rk = Math.min(1, k / 1.6); WR.ring.scale.setScalar(R * (.1 + 1.6 * (1 - Math.pow(1 - rk, 2)))); WR.ring.material.opacity = (1 - rk) * .7;
    WR.ring.lookAt(camera.position); WR.ring.quaternion.premultiply(root.getWorldQuaternion(new THREE.Quaternion()).invert());
    const spA = WR.sparks.geometry.attributes.position.array;
    WR.sv.forEach((q, i) => { const s = 1 - Math.exp(-k * 2.4 * q.k); spA[i * 3] = WR.hit.x + q.d.x * q.s * s; spA[i * 3 + 1] = WR.hit.y + q.d.y * q.s * s; spA[i * 3 + 2] = WR.hit.z + q.d.z * q.s * s - k * k * R * .02; });
    WR.sparks.geometry.attributes.position.needsUpdate = true; WR.sparks.material.opacity = Math.max(0, 1 - k / 2.6);
    // the outline: flashes white-hot, then red, then fades to a ghost of where the ship was
    edgeMat.color.setRGB(1, .1 + .75 * fl, .07 + .7 * fl); edgeMat.opacity = .035 + .4 * Math.exp(-k * 1.6);   // dense outlines add up: kept deep red and faint
    if (SW) SW.group.visible = false;
    dmgStep(now, Math.min(.1, k - (WR.k || 0))); WR.k = k;   // the ember marks fade out
    return true;
  }
  const ease = (cur, want, dt, rate) => cur + (want - cur) * Math.min(1, dt * rate);
  function fxStep(t){
    if (!FX.on || !FXO || WR) return false;
    const dt = FX.prev ? Math.min(.1, (t - FX.prev) / 1000) : 0; FX.prev = t; if (!dt) return true;
    const W = FX.want, now = t / 1000;
    // attitude
    const flying = !W.landed && W.power > .5;
    const bankW = flying ? THREE.MathUtils.clamp(-FX.hdgRate * .012, -.5, .5) : 0;
    const pitchW = flying ? THREE.MathUtils.clamp(Math.atan2(W.vs, Math.max(25, W.speed)) * .8, -.35, .35) : 0;
    FX.bank = ease(FX.bank, bankW, dt, 2.2); FX.pitch = ease(FX.pitch, pitchW, dt, 2.2);
    FX.hover = ease(FX.hover, flying ? 1 : 0, dt, 1.4);
    FX.jolt *= Math.pow(.02, dt);
    const shake = Math.max(0, W.g - 2.5) * .004 + FX.jolt * .03 + FX.boost * .0015;
    const bob = Math.sin(now * 1.3) * R * .012 * FX.hover;
    pivot.position.set(center.x + (Math.random() - .5) * R * shake, center.y + FX.hover * R * .06 + bob + (Math.random() - .5) * R * shake, center.z + (Math.random() - .5) * R * shake);
    const tow = FX.travel * (1 - FX.coll);                                    // in quantum: rocked gently, as if towed
    pivot.rotation.set(FX.pitch + Math.sin(now * .9) * .015 * FX.hover + Math.sin(now * 2.3) * .02 * tow, 0,
      FX.bank + Math.sin(now * .7) * .02 * FX.hover + Math.sin(now * 1.7) * .035 * tow, "YXZ");
    pivot.scale.set(1, 1, 1 + FX.stretch);
    // power
    const pw = W.power > .5 ? 1 : 0, wasOff = FX.pow < .5;
    FX.pow = ease(FX.pow, pw, dt, pw ? 1.6 : 3);
    if (pw && wasOff && FX.pow >= .5) FX.sweep = now;                 // powering up: run the sweep once
    holoU.uPow.value = FX.pow; edgeMat.opacity = (holoMode === "xray" ? .2 : .3) * (.3 + .7 * FX.pow);
    const sk = (now - FX.sweep) / 1.3;
    if (sk >= 0 && sk <= 1){ holoU.uSweep.value = box.min.y + (box.max.y - box.min.y + R * .2) * sk; holoU.uSweepA.value = Math.sin(sk * Math.PI); }
    else holoU.uSweepA.value = 0;
    // quantum
    const qt = W.qt, trav = /TRAVELING/.test(qt), align = /ALIGNING/.test(qt), wasTrav = /TRAVELING/.test(FX.qtPrev);
    if (wasTrav && !trav){ FX.flash = 1; FX.ring = 0.001; FX.coll = 1; }   // arrival: the tunnel lets go
    if (trav && !wasTrav){ FX.kick = 1; FX.jflash = 1; FX.stretch = .5; FX.coll = 0; }       // the jump
    FX.qtPrev = qt;
    FX.spool = ease(FX.spool, W.spool, dt, 4); FX.cal = ease(FX.cal, W.cal, dt, 5);
    FX.align = ease(FX.align, align || trav ? 1 : 0, dt, align ? 3 : 1.5);
    FX.travel = ease(FX.travel, trav ? 1 : 0, dt, trav ? 6 : 1.2);
    const spoolA = W.spool > .001 || W.mode === "nav" ? 1 : 0;
    FXO.spool.material.uniforms.uProg.value = FX.spool; FXO.spool.material.uniforms.uA.value = ease(FXO.spool.material.uniforms.uA.value, spoolA * (1 - FX.travel) * (W.spool >= .999 ? .8 + .2 * Math.sin(now * 4) : 1), dt, 3);
    // the lock on the spot ahead of the nose: closes in as calibration rises, flashes while aligning, gone in the jump
    const cal = Math.max(FX.cal, align || trav ? 1 : 0), showP = (W.mode === "nav" && (W.cal > .001 || align)) && !trav ? 1 : 0;
    FX.dp = ease(FX.dp, showP, dt, showP ? 2.5 : 6);
    FXO.dLockU.uCal.value = cal; FXO.dLockU.uA.value = FX.dp * (align ? .55 + .45 * Math.sin(now * 12) : .85);
    FXO.dLock.scale.setScalar(R * (.07 + .3 * (1 - cal) * (1 - cal))); FXO.dLock.lookAt(camera.position);
    FXO.beamU.uA.value = FX.align * (1 - FX.travel) * .9 * FX.dp;
    // the jump: a hard kick of the hologram (only its own frame), a white flash at the nose, the ship stretched forward
    FX.kick *= Math.pow(.004, dt); FX.jflash *= Math.pow(.003, dt); FX.stretch *= Math.pow(.0008, dt);
    if (FX.kick > .01){ const k = FX.kick, j = () => (Math.random() * 2 - 1) * k;
      renderer.domElement.style.transform = `translate(${(j() * 14).toFixed(1)}px,${(j() * 10).toFixed(1)}px) rotate(${(j() * 1.2).toFixed(2)}deg) scale(${(1 + k * .05).toFixed(3)})`; FX.kicking = true; }
    else if (FX.kicking){ renderer.domElement.style.transform = ""; FX.kicking = false; }
    FXO.jFlash.material.opacity = FX.jflash * .9; FXO.jFlash.scale.setScalar(R * (.25 + 1.4 * (1 - FX.jflash)));
    // the tunnel
    FX.coll *= Math.pow(.05, dt); if (FX.coll < .01) FX.coll = 0;
    const tv = FX.travel;
    FXO.tunnel.visible = tv > .01; FXO.tunU.uA.value = tv; FXO.tunU.uRun.value = (FXO.tunU.uRun.value + dt * (.6 + 1.8 * tv)) % 1000;
    for (const b of FXO.bands){ const u = b.userData;
      if (u.z > R * 5){ if (tv < .5 || Math.random() > dt * 1.2) { b.visible = false; continue; }   // a new band now and then
        const a = Math.random() * Math.PI * 2, r = rad0 * (1.2 + Math.random() * 1.2);
        u.z = -R * 5; u.k = .8 + Math.random() * .8; b.position.set(Math.cos(a) * r, Math.sin(a) * r * .8, 0); b.rotation.z = a + Math.PI / 2;
        b.scale.set(rad0 * (.25 + Math.random() * .5), 1, R * (2.5 + Math.random() * 2));
        b.material.uniforms.uCol.value.setHex([0x3ef0c8, 0x7a5cff, 0x4aa8ff, 0x52ff9a][Math.floor(Math.random() * 4)]); }
      u.z += R * (6 + 10 * tv) * u.k * dt; b.position.z = u.z; b.visible = tv > .02; b.material.uniforms.uA.value = tv * .32; }
    const hz = tv * (.85 + .15 * Math.sin(now * 9) * Math.sin(now * 5));
    FXO.haze[0].material.opacity = hz * .45; FXO.haze[0].scale.set(rad0 * 2.2, rad0 * .9, 1);
    FXO.haze[1].material.opacity = hz * .35; FXO.haze[1].scale.setScalar(rad0 * 1.3);
    FXO.haze[2].material.opacity = hz * .5; FXO.haze[2].scale.setScalar(R * (.22 + .05 * Math.sin(now * 13)));
    FXO.dust.material.opacity = tv * .7;
    if (tv > .01){ const da = FXO.dust.geometry.attributes.position.array, L2 = R * 4, dv = R * (1.5 + 9 * tv) * dt;
      FXO.dseed.forEach((q, i) => { q.z += dv * q.k; if (q.z > L2) q.z -= 2 * L2; da[i * 3] = q.x; da[i * 3 + 1] = q.y; da[i * 3 + 2] = q.z; });
      FXO.dust.geometry.attributes.position.needsUpdate = true; }
    // streaks: rushing past along the ship's length
    const sp = FXO.streaks.geometry.attributes.position.array, L = R * 4, v = R * (2 + 16 * tv) * dt, len = R * (.05 + 1.8 * tv + .25 * FX.boost);
    FXO.streaks.material.opacity = Math.min(.85, tv * 1.1 + FX.boost * .35);
    if (FXO.streaks.material.opacity > .01){
      FXO.seed.forEach((q, i) => { q.z += v * q.k; if (q.z > L) q.z -= 2 * L;
        sp.set([q.x, q.y, q.z, q.x, q.y, q.z - len * q.k], i * 6); });
      FXO.streaks.geometry.attributes.position.needsUpdate = true; }
    // arrival flash and ring
    FX.flash *= Math.pow(.05, dt); holoU.uGlow.value = FX.flash * 1.4 + FX.travel * .3 + FX.jflash * 1.6;
    if (FX.ring > 0){ FX.ring += dt * .9; const k = FX.ring; FXO.burst.scale.setScalar(1 + k * 2.2); FXO.burst.material.opacity = Math.max(0, 1 - k) * .9; if (k >= 1) FX.ring = 0; }
    else FXO.burst.material.opacity = 0;
    // engines
    FX.boost = ease(FX.boost, W.boost, dt, W.boost > FX.boost ? 2.5 : 6);
    const thr = W.power > .5 && !W.landed ? .25 : 0, e = Math.max(thr, FX.boost) * FX.pow;
    const flick = .9 + .1 * Math.sin(now * 37) * Math.sin(now * 23);
    FXO.eng[0].material.opacity = e * flick; FXO.eng[0].scale.set(R * (.12 + .18 * e), R * (.12 + .18 * e), 1);
    FXO.eng[1].material.opacity = e * .6 * flick; FXO.eng[1].scale.set(R * (.35 + .9 * FX.boost), R * (.08 + .1 * e), 1);
    dmgStep(now, dt);
    // missile lock
    FX.misl = ease(FX.misl, W.misl ? 1 : 0, dt, 6); FXO.misl.material.opacity = FX.misl * (.35 + .55 * (.5 + .5 * Math.sin(now * 9)));
    FXO.misl.scale.setScalar(1 + .03 * Math.sin(now * 9) * FX.misl);
    return true;
  }
  fxBuild();
  const resize = () => { const w = host.clientWidth || 300, h = host.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); setView(opts.view || "34"); undo(() => ro.disconnect());
  const offRestore = onRestore(renderer, e => { if (!alive) return; scene.environment = studioEnv(renderer, e.timeStamp); dirty = true; });   // lost and restored: the light again
  undo(offRestore);
  renderer.domElement.addEventListener("pointerdown", () => host.classList.add("touched"), {once: true});
  controls.addEventListener("change", () => { dirty = true; });
  if (opts.holo){ holo(opts.holo, opts.holoColor ?? 0x5fe3ff); baseCol.set(opts.holoColor ?? 0x5fe3ff); }   // the hologram from the first frame: only its shaders compile
  if (renderer.extensions.has("KHR_parallel_shader_compile")) try { await renderer.compileAsync(scene, camera); } catch(e){}   // shaders compile in the background where the GPU driver can (no first-frame freeze)
  let lastT = 0, paused = false;
  (function loop(t = 0){ if (!alive) return; requestAnimationFrame(loop); if (paused) return;
    // hologram shimmer and pulsing rings at ~30 fps, ~8 fps while the window is in the background (the game in front)
    const anim = (holoMode !== "solid" || marks.some(k => k.ring)) && frameDue(t, lastT, 33);
    if (anim){ lastT = t; holoU.uTime.value = t / 1000; dirty = true;
      /* the grid a container is being dragged over breathes, so it's clear which grid it lands in */
      cargoGroups.forEach((G, gi) => { const on = cargoGhost && cargoGhost.gi === gi, k = .5 + .5 * Math.sin(t / 260);
        for (const [mt, op] of G?.userData.frame || []) mt.opacity = on ? (op > .5 ? op * (.7 + .3 * k) : op * (1 + 2.2 * k)) : op; }); }
    animStep(t); gearStep(t); openStep(t); if (shieldStep(t)) dirty = true; if (fxStep(t)) dirty = true; if (wreckStep(t)) dirty = true;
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
    const d = await fetchT(url(`item/interior.${id}.json.gz`), 600000).then(r => r.ok ? r.json() : null).catch(() => null);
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
      if (my !== paintSeq || !alive){ for (const [, mats] of done) mats.forEach(x => x?.dispose?.()); return; }   // a newer paint, or closed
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
      if (my !== swapSeq || !alive){ built.forEach(m => disposeTree(m)); return; }   // a newer list, or closed
      for (const m of [...swapRoot.children]){ swapRoot.remove(m); disposeTree(m);
        for (const x of [].concat(origMats.get(m) || [])) if (x && !KEEP.has(x)) x.dispose(); origMats.delete(m); }   // its own materials, kept aside while it's a hologram
      for (const m of built) swapRoot.add(m);
      dirty = true;
    },
    setHidden(paths){ const P = [...paths]; for (const m of parts) m.visible = !P.some(p => p.endsWith("/") ? m.userData.path.startsWith(p) : m.userData.path === p || m.userData.path.startsWith(p + "/")); dirty = true; },
    setPins(on, systems){ showPins = on; sysPins = !!systems; dirty = true; },
    /* Cargo planner: the ship's cargo grids and the containers in them.
       grids: [{m (grid attach matrix, game space, column-major), cells: [x, y, z] SCU, boxes: [{x, y, z, w, d, h, scu, color, key, id, label}]}]
       A grid's node sits at the middle of its floor; cell (0,0,0) is its port-aft-bottom corner, 1 SCU = 1.25 m.
       Containers are the game's own (item/crates.all.json.gz, crates.go) at their own size, centred in their slot, long
       side along the slot's long side, with a coloured outline per contract; a plain box until the models arrive. */
    setCargo(grids){ cargoLast = grids || []; drawCargo(); if (!crateTpl) loadCrates().then(() => { if (alive) drawCargo(); }); },
    /* the selected container (white outline) and the contract it belongs to (others dim) */
    setCargoSel(id, key){ cargoSel = {id: id || null, key: key || null}; drawCargo(); },
    /* where a container would go: {gi, x, y, z, w, d, h, ok} or null */
    setCargoGhost(g){ cargoGhostSet(g); },
    /* the container under the pointer: its id, or null */
    cargoAt(cx, cy){ const r = renderer.domElement.getBoundingClientRect(); if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
      cargoRay.setFromCamera(new THREE.Vector2((cx - r.left) / r.width * 2 - 1, -(cy - r.top) / r.height * 2 + 1), camera);
      const h = cargoRay.intersectObjects(cargoBoxes, false)[0]; return h ? h.object.userData.cargo.id : null; },
    /* the grid floor under the pointer, in cells: {gi, fx, fy}; the nearest grid the ray meets inside (half a cell of slack) */
    cargoFloor(cx, cy){ const r = renderer.domElement.getBoundingClientRect(); if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
      cargoRay.setFromCamera(new THREE.Vector2((cx - r.left) / r.width * 2 - 1, -(cy - r.top) / r.height * 2 + 1), camera);
      let best = null;
      (cargoLast || []).forEach((g, gi) => { const G = cargoGroups[gi]; if (!G) return;
        const inv = new THREE.Matrix4().copy(G.matrixWorld).invert(), o = cargoRay.ray.origin.clone().applyMatrix4(inv), dir = cargoRay.ray.origin.clone().add(cargoRay.ray.direction).applyMatrix4(inv).sub(o);
        if (Math.abs(dir.z) < 1e-6) return;
        const [cxn, cyn, czn] = g.cells, at = k => { const t = (k * CU - o.z) / dir.z; if (t < 0) return null; const p = o.clone().addScaledVector(dir, t);
          return {fx: (p.x + cxn * CU / 2) / CU, fy: (p.y + cyn * CU / 2) / CU, p}; };
        const inside = h => h && h.fx >= 0 && h.fy >= 0 && h.fx < cxn && h.fy < cyn;
        /* the surface under the pointer: the top of a stack, or the floor; else where it points through the grid from above */
        const top = (fx, fy) => { let t = 0; for (const b of g.boxes || []){ if (fx >= b.x && fx < b.x + b.w && fy >= b.y && fy < b.y + b.d) t = Math.max(t, b.z + b.h); } return t; };
        let hit = null;
        for (let k = czn; k >= 0 && !hit; k--){ const h = at(k); if (inside(h) && top(Math.floor(h.fx), Math.floor(h.fy)) === k) hit = h; }
        if (!hit){ const h = at(czn); if (inside(h)) hit = h; }
        if (!hit){ const h = at(0); if (h && h.fx > -.5 && h.fy > -.5 && h.fx < cxn + .5 && h.fy < cyn + .5) hit = h; }
        if (!hit) return;
        const dist = hit.p.applyMatrix4(G.matrixWorld).distanceTo(cargoRay.ray.origin); if (!best || dist < best.dist) best = {gi, fx: hit.fx, fy: hit.fy, dist}; });
      return best; },
    /* turn the orbit controls off while a container is dragged */
    orbit(on){ controls.enabled = !!on; },
    /* close in on the cargo grids, from the angle the camera has now */
    frameCargo(){ const b = new THREE.Box3(); for (const G of cargoGroups) if (G) b.expandByObject(G); if (b.isEmpty()) return false;
      const c = b.getCenter(new THREE.Vector3()), r = Math.max(2, b.getSize(new THREE.Vector3()).length() / 2), dir = camera.position.clone().sub(controls.target).normalize();
      const d = r / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(1, 1.1 / camera.aspect) * 1.05;
      controls.target.copy(c); camera.position.copy(c).addScaledVector(dir, d); camera.lookAt(c); camera.updateMatrixWorld(true); controls.update?.(); dirty = true; return true; },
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
    focusCargo(keys){ cargoFocus = keys && keys.length ? new Set(keys) : null; drawCargo(); },
    highlight(name){ for (const p of pins) p.el.classList.toggle("on", p.h.name === name); for (const k of marks) k.el.classList.toggle("on", k.m.key === name); dirty = true; },
    /* Ship Intel: "solid" (normal), "holo" (hologram skin + wire edges), "xray" (faint ghost + edges, markers stand out).
       color: hex for the hologram tint. */
    setHolo(mode, color = 0x5fe3ff, k = 1){ holoK = k; holo(mode, color); baseCol.set(color); },
    /* kept but not shown (Interlink keeps its ship while you're elsewhere): no drawing until resumed */
    setPaused(p){ paused = !!p; if (!p){ dirty = true; resize(); } },
    /* the Deck: shields(faces 0..1 or null, colour) draws / updates the shield wall; a face that dropped since the last call
       flares. hullHit() flashes the hologram red. */
    shields(faces, color = 0x5fe3ff){
      const n = Array.isArray(faces) ? faces.length : 0;
      if (!n){ if (SW) SW.faces.forEach(f => { f.v = 0; }); dirty = true; return; }   // off (NAV, no power): the wall drains, then stays down
      if (!SW || SW.n !== n) buildShieldWall(n);
      SW.col.set(color);
      SW.faces.forEach((f, i) => { const v = Math.max(0, Math.min(1, +faces[i] || 0));
        if (v < f.v - .004 && f.d > .05) f.hit = Math.min(1, f.hit + .55 + (f.v - v) * 4);
        f.v = v; });
      SW.ring.material.color.set(color); SW.tk.material.color.set(color); dirty = true;
    },
    /* Interlink flight effects (opts.fx): fx({power, landed, speed, vs, g, hdg, qt, spool, cal, boost, misl, mode}) with what
       the game reports; everything eases from there (see the effects block) */
    fx(st){
      if (!FX.on) return;
      const now = performance.now() / 1000;
      if (st.hdg != null){
        if (FX.hdgPrev != null && now > FX.hdgAt){ let d = st.hdg - FX.hdgPrev; d = ((d + 540) % 360) - 180;
          const r = d / Math.max(.05, now - FX.hdgAt); FX.hdgRate += (THREE.MathUtils.clamp(r, -120, 120) - FX.hdgRate) * .35; }
        FX.hdgPrev = st.hdg; FX.hdgAt = now; }
      Object.assign(FX.want, st); dirty = true;
    },
    hullHit(){ flashT = performance.now() / 1000; FX.jolt = 1; dirty = true; },
    /* hull damage on the hologram: h = hull 0..1, side = "front" | "back" | "left" | "right" | null (where the last hit came from) */
    hullDamage(h, side){ hullDamage(h, side); },
    /* destroyed: the hologram breaks apart from o.part (the game's damage part name), using o.hull (item/hull.<ship>.json.gz)
       for the pieces; unwreck() puts it back together (respawned) */
    wreck(o){ return wreck(o); }, unwreck(){ unwreck(); }, get wrecked(){ return !!WR; },
    get fxDebug(){ return {want: FX.want, pow: holoU.uPow.value, glow: holoU.uGlow.value, color: holoU.uColor.value.getHexString(), travel: FX.travel, flash: FX.flash}; },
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
    dispose(){ alive = false; LIVE.delete(scene); window.disownTex2?.(ctx); ro.disconnect(); controls.dispose(); offRestore();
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
const SUBGEO = new ModelCache(1200, () => { const L = liveGeometry(); return g => L.geo.has(g); });
function drawnGeo(it){
  const key = it.mesh + "|" + JSON.stringify(it.groups);
  return SUBGEO.get(key, () => getMesh(it.mesh).then(g => {
    if (!g) return null;
    const mats = it.materials || [], keep = [];
    for (const [first, count, mi] of it.groups){
      const m = mats[mi]; if (m && (HIDE_SHADER.has(m.shader) || /^internal_/.test(m.name || "") || m.shader === "UIMesh")) continue;
      for (let i = first; i < first + count; i++) keep.push(g.index.getX(i));
    }
    if (!keep.length) return null;
    const s = new THREE.BufferGeometry(); s.setAttribute("position", g.attributes.position); s.setAttribute("normal", g.attributes.normal);
    s.setIndex(keep); s.computeBoundingSphere(); return keepGeo(s);       // shared like the mesh it draws
  }));
}
/* Station replicas for the Star Map (3.1, KinaImma 12-27): item/station.<base>.json.gz (station.go: the station's outside
   from its object containers, pieces at the game's lighter detail levels) drawn with the game's materials and the armor
   viewer's studio light and shadows, standing on a hologram projector. The same piece placed many times (a rest stop
   places 600 kinds 8,400 times) is one instanced draw. Renders only when something changes. */
/* (12-27) read a system's station holograms ahead (one at a time, so the page stays free): the card and the map then
   show them at once */
let preQ = Promise.resolve(); const PRE = new Set();
export function preloadStationHolos(bases){
  for (const b of bases){ if (PRE.has(b)) continue; PRE.add(b); preQ = preQ.then(() => stationHoloGeo(b)).catch(() => {}); }
  return preQ;
}
/* (12-27) a station's light hologram mesh for the Star Map: {geo, bb} (stationlo.go) */
export async function stationHoloGeo(base){
  const d = await getItem(`stationlo.${base}`).catch(() => null);
  if (!d?.mesh) return null;
  const geo = await getMesh(d.mesh); if (!geo) return null;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  return {geo, bb: d.bb};
}
export function createStationViewer(host, base, opts = {}){ return guarded(undo => stationViewer(host, base, opts, undo)); }
async function stationViewer(host, base, opts, undo){
  const rd = opts.readout === false ? null : readout(host, `LOADING ${String(opts.title || base).toUpperCase()}`);
  rd?.mini();
  /* (12-27) opts.lo: the light hologram (one welded mesh, no textures: stationlo.go); without it the full textured model */
  const lo = !!opts.lo, docN = lo ? `item/stationlo.${base}.json.gz` : `item/station.${base}.json.gz`;
  if (!lo){ await loadMatLib(); await loadMeans(); }
  rd?.line(`fetch  ${docN}`);
  const slow = setTimeout(() => { rd?.line("build  not cached: reading the game files"); rd?.serverLog(true); }, 350);
  const d = lo ? await getItem(`stationlo.${base}`).catch(() => null) : await fetchT(url(docN), 600000).then(r => r.ok ? r.json() : null).catch(() => null);
  clearTimeout(slow); rd?.serverLog(false);
  if (lo ? !d?.mesh : !d?.interior?.length){ rd?.fail("no model for this station"); throw new Error("No model for this station"); }
  if (d.means){ Object.assign(EXTRA_MEANS, d.means); if (means) Object.assign(means, d.means); }
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: pref, logarithmicDepthBuffer: true});
  undo(() => { closeRenderer(renderer); rd?.fail("could not build this model"); });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  host.appendChild(renderer.domElement); renderer.domElement.className = "m3d-canvas";
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.9; renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = !lo; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene(); LIVE.add(scene);
  scene.environment = studioEnv(renderer); scene.environmentIntensity = 0.35;
  /* the ship viewer's light (a station's pale hull washes out under the armor rig), with the armor rig's soft shadows,
     sized to a station fitted into 2 units */
  const key = new THREE.DirectionalLight(0xfff1dc, 1.7); key.position.set(-2.0, 3.2, -3.0);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, {left: -1.6, right: 1.6, top: 1.6, bottom: -1.6, near: .1, far: 12});
  key.shadow.bias = -0.0004; key.shadow.normalBias = 0.004; key.shadow.radius = 3;
  const rim = new THREE.DirectionalLight(0x9fc4ff, 1.4); rim.position.set(1.8, 1.2, 3.2);
  const fill = new THREE.DirectionalLight(0xa8b4c8, 0.8); fill.position.set(1.0, -3.0, 1.0);
  scene.add(key, rim, fill, new THREE.HemisphereLight(0x9aa6b8, 0x1a1c20, .5));
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 60);
  const fit = new THREE.Group(); scene.add(fit);                 // scales the station into 2 units
  const root = new THREE.Group(); root.rotation.x = -Math.PI / 2; fit.add(root);   // game Z-up -> three Y-up
  const controls = new OrbitControls(camera, renderer.domElement); undo(() => controls.dispose());
  controls.enableDamping = true; controls.dampingFactor = 0.08; controls.screenSpacePanning = true; controls.minDistance = .06; controls.maxDistance = 9;
  const ctx = {THREE, B: "", MODE: "final", means, renderer, vehicle: true};
  undo(() => { LIVE.delete(scene); window.disownTex2?.(ctx); });
  /* fit: the station's box (from the document) to 2 units, its middle over the projector */
  const bb = d.bb && d.bb.length === 6 && isFinite(d.bb[0]) ? d.bb : null;
  const size = bb ? Math.max(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) || 1 : 1000, k = 2 / size;
  if (bb){ const c = [(bb[0] + bb[3]) / 2, (bb[1] + bb[4]) / 2, (bb[2] + bb[5]) / 2]; root.position.set(-c[0] * k, -c[2] * k, c[1] * k); }
  fit.scale.setScalar(k); root.position.multiplyScalar(1 / k);
  const hz = bb ? (bb[5] - bb[2]) * k / 2 : 1;                 // half height after fitting
  fit.position.y = hz + .08;
  /* the projector: a dark disc, rings, a soft cone of light up into the model */
  const tint = new THREE.Color(opts.tint ?? 0x5fe3ff), proj = new THREE.Group(); scene.add(proj);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(1.45, 96), new THREE.MeshStandardMaterial({color: 0x05080b, roughness: .85, metalness: .2, envMapIntensity: .2}));
  disc.rotation.x = -Math.PI / 2; disc.receiveShadow = true; proj.add(disc);
  for (const [r0, r1, op] of [[1.38, 1.45, .9], [1.2, 1.215, .45], [.6, .61, .3]]){
    const m = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 128), new THREE.MeshBasicMaterial({color: tint, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false}));
    m.rotation.x = -Math.PI / 2; m.position.y = .002; proj.add(m); }
  { const cone = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.42, hz * 2 + .2, 64, 1, true),
      new THREE.ShaderMaterial({transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: {c: {value: tint}},
        vertexShader: "varying float vy; void main(){ vy = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: "uniform vec3 c; varying float vy; void main(){ gl_FragColor = vec4(c, pow(1.0 - vy, 2.2) * 0.16); }"}));
    cone.position.y = hz + .1; proj.add(cone); }
  /* pieces: each kind built once (geometry, game materials), drawn instanced at all its places */
  const byItem = new Map();
  for (const p of d.interior || []){ let L = byItem.get(p.item); if (!L) byItem.set(p.item, L = []); L.push(p.place); }
  const kinds = [...byItem.keys()], nAll = kinds.length;
  if (!lo) rd?.line(`doc    ${d.interior.length.toLocaleString()} pieces · ${nAll.toLocaleString()} kinds`);
  let alive = true, dirty = true, shadowDirty = true, nDone = 0;
  undo(() => { alive = false; });
  const M4 = new THREE.Matrix4();
  async function kind(id){
    const it0 = d.items[id]; if (!it0) return null;
    const it = Object.assign({}, it0, it0.mat !== undefined && d.mats ? {materials: d.mats[it0.mat]} : {});
    const g = await getMesh(it.mesh); if (!g) return null;
    g.clearGroups(); it.groups.forEach(([first, count, mat]) => g.addGroup(first, count, mat));
    const n = Math.max(...it.groups.map(x => x[2])) + 1, mats = [];
    for (let i = 0; i < n; i++) mats.push(await window.makeMat2(it, i, ctx));
    prepDecals(g, mats);
    const L = byItem.get(id), m = new THREE.InstancedMesh(g, mats, L.length);
    L.forEach((pl, i) => { M4.fromArray(pl); m.setMatrixAt(i, M4); });
    m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere?.();
    const see = mats.some(x => x && x.visible !== false && !x.transparent);
    m.castShadow = see; m.receiveShadow = true; m.frustumCulled = false;
    return m;
  }
  const par = renderer.extensions.has("KHR_parallel_shader_compile"), breathe = () => new Promise(r => setTimeout(r, 0));
  const build = (async () => {
    if (lo){   // the hologram: a faint fresnel skin and its edges, in the projector's colour
      rd?.progress(.15); const g = await getMesh(d.mesh); if (!g || !alive){ rd?.fail("no model for this station"); return; }
      rd?.progress(.85);
      if (!g.attributes.normal) g.computeVertexNormals();
      const skin = new THREE.Mesh(g, new THREE.ShaderMaterial({transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: {c: {value: tint}},
        vertexShader: "varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }",
        fragmentShader: "uniform vec3 c; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2); gl_FragColor = vec4(c * (0.5 + 0.8 * f), 0.025 + 0.3 * f); }"}));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 40), new THREE.LineBasicMaterial({color: tint, transparent: true, opacity: .14, depthWrite: false, blending: THREE.AdditiveBlending}));
      skin.frustumCulled = edges.frustumCulled = false; root.add(skin, edges);
      undo(() => edges.geometry.dispose());
      dirty = true; rd?.line(`holo   ${(+d.tris || 0).toLocaleString()} triangles`); rd?.done(); opts.onReady?.(); return;
    }
    for (let i = 0; i < kinds.length && alive; i += 24){
      const batch = new THREE.Group();
      for (const m of await Promise.all(kinds.slice(i, i + 24).map(id => kind(id).catch(e => { if (!kind.err){ kind.err = 1; console.warn("station piece", id, e); } return null; })))) if (m) batch.add(m);
      if (!alive) break;
      if (par && batch.children.length) try { await renderer.compileAsync(batch, camera, scene); } catch(e){}
      while (batch.children.length) root.add(batch.children[0]);
      nDone = Math.min(nAll, i + 24); dirty = shadowDirty = true;
      rd?.progress(nDone / nAll); if (i % 120 === 0) rd?.line(`pieces ${nDone.toLocaleString()} / ${nAll.toLocaleString()}`);
      opts.onProgress?.(nDone, nAll); await breathe(); }
    if (alive){ rd?.line("ready"); rd?.done(); spotsDraw(); opts.onReady?.(); }
  })();
  /* (12-27) the map inside the full model: hangars, shops, the clinic, habs… as lit dots seen through the hull, with a
     legend; spots far outside the station (interiors the game streams in elsewhere) are left out */
  const SPOT = {hangar: ["Hangars", 0x5fe3ff], shop: ["Shops", 0xffc04a], clinic: ["Clinic", 0xff6b7a], habs: ["Habs", 0xb48cff], lobby: ["Lobby", 0x7dff9a], refinery: ["Refinery", 0xff9a3d], cargo: ["Cargo", 0xd9e6f0]};
  let legend = null, dots = null;
  function spotsDraw(){
    const L = (d.spots || []).filter(p => SPOT[p.kind] && (!bb || (p.pos[0] > bb[0] - 50 && p.pos[0] < bb[3] + 50 && p.pos[1] > bb[1] - 50 && p.pos[1] < bb[4] + 50 && p.pos[2] > bb[2] - 50 && p.pos[2] < bb[5] + 50)));
    if (!L.length || opts.spots === false) return;
    const dot = hex => { const c = document.createElement("canvas"); c.width = c.height = 32; const x = c.getContext("2d"), col = "#" + new THREE.Color(hex).getHexString();
      const g = x.createRadialGradient(16, 16, 0, 16, 16, 16); g.addColorStop(0, "#fff"); g.addColorStop(.25, col); g.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = g; x.fillRect(0, 0, 32, 32);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
    const count = {};
    // (12-31) inside the station's own frame, so they sit where the pieces are (KinaImma: shops out in space); the dots
    // keep their screen size by undoing the frame's scale
    dots = new THREE.Group(); root.add(dots); scene.updateMatrixWorld(true);
    const ws = new THREE.Vector3(); root.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), ws); const inv = 1 / (ws.x || 1);
    for (const [k, [, hex]] of Object.entries(SPOT)){ const P = L.filter(p => p.kind === k); if (!P.length) continue; count[k] = P.length;
      const mat = new THREE.SpriteMaterial({map: dot(hex), depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false});
      for (const p of P){ const s = new THREE.Sprite(mat); s.scale.setScalar(.02 * inv); s.position.set(p.pos[0], p.pos[1], p.pos[2]); s.renderOrder = 10; dots.add(s); } }
    legend = document.createElement("div"); legend.className = "st-legend";
    legend.innerHTML = Object.entries(count).map(([k, n]) => `<span><i style="background:#${new THREE.Color(SPOT[k][1]).getHexString()}"></i>${SPOT[k][0]} ${n}</span>`).join("");
    host.appendChild(legend); undo(() => legend?.remove()); dirty = true;
  }
  /* from the front-left, a little above, the whole station in view */
  const home = () => { const dist = 1.18 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.max(1, 1.25 / camera.aspect);
    controls.target.set(0, hz + .08, 0); camera.position.set(-Math.sin(.7) * dist * .86, hz + .08 + dist * .5, -Math.cos(.7) * dist * .86); controls.update(); dirty = true; };
  const resize = () => { const w = host.clientWidth || 320, h = host.clientHeight || 240; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(host); undo(() => ro.disconnect()); resize(); home();
  controls.addEventListener("change", () => { dirty = true; });
  let spin = !!opts.spin, lastT = 0;
  (function loop(t){
    if (!alive) return; requestAnimationFrame(loop);
    if (spin && frameDue(t, lastT, 40)){ lastT = t; fit.rotation.y += .0035; dirty = shadowDirty = true; }
    if (controls.update() || dirty){ if (shadowDirty){ renderer.shadowMap.needsUpdate = true; shadowDirty = false; } renderer.render(scene, camera); dirty = false; } })(0);
  return {
    get ready(){ return nDone >= nAll; }, loaded: build,
    home, setSpin(on){ spin = !!on; dirty = true; }, resize,
    _cam(az, el, dist, tx = 0, ty = 0, tz = 0){ controls.target.set(tx, hz + .08 + ty, tz); camera.position.set(controls.target.x + Math.sin(az) * Math.cos(el) * dist, controls.target.y + Math.sin(el) * dist, controls.target.z + Math.cos(az) * Math.cos(el) * dist); controls.update(); dirty = true; },
    _debug(){ const b = new THREE.Box3().setFromObject(fit); return {kinds: root.children.length, of: nAll, box: [b.min.toArray(), b.max.toArray()].map(v => v.map(x => +x.toFixed(3)))}; },
    dispose(){ if (!alive) return; alive = false; ro.disconnect(); legend?.remove(); controls.dispose(); LIVE.delete(scene); window.disownTex2?.(ctx);
      root.traverse(o => { if (o.isInstancedMesh) o.dispose(); }); closeRenderer(renderer); },
  };
}

export function createFleetViewer(host, opts = {}){ return guarded(undo => fleetViewer(host, opts, undo)); }
async function fleetViewer(host, opts, undo){
  const track = barTracker(host);
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: pref}); undo(() => closeRenderer(renderer));
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.domElement.className = "m3d-canvas"; host.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(34, 1, 0.05, 2000); LIVE.add(scene); undo(() => LIVE.delete(scene));
  const controls = new OrbitControls(camera, renderer.domElement); undo(() => controls.dispose());
  controls.enableDamping = true; controls.dampingFactor = .08; controls.maxPolarAngle = Math.PI * .49; controls.minDistance = 3; controls.maxDistance = 120;
  const layer = document.createElement("div"); layer.className = "fl-labels"; host.appendChild(layer); undo(() => layer.remove());
  // the projection table
  const table = new THREE.Group(); scene.add(table); let tableR = 6, sweep = null;
  function buildTable(R){
    disposeTree(table); table.clear(); tableR = R; const c = 0x5fe3ff;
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
    return {body: keepGeo(body), head: keepGeo(head)}; })();        // every figure's: not freed with one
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
    // a member leaving (or changing ship) frees its own hologram: base, beam, arcs, material (the ship meshes are shared)
    const drop = s => { s.group.removeFromParent(); disposeTree(s.group); s.el.remove(); slots.delete(s.key); };
    for (const [k, s] of slots) if (!keep.has(k)) drop(s);
    for (const d of list){
      let s = slots.get(d.key);
      if (s && s.ship !== (d.ship || "")){ drop(s); s = null; }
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
        track(d.ship ? shipGroup(d.ship, mat) : Promise.resolve(null)).then(m => {
          if (!slots.has(d.key) || slots.get(d.key) !== s || !alive) return;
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
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); home(); undo(() => ro.disconnect());
  let alive = true, last = 0; const v = new THREE.Vector3(); undo(() => { alive = false; });
  (function loop(t = 0){ if (!alive) return; requestAnimationFrame(loop); if (!frameDue(t, last, 30)) return; const dt = Math.min(1, (t - last) / 1000); last = t; const ease = 1 - Math.exp(-dt * 4);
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

/* ---------------------------------------------------------------- Party card holograms (KinaImma 12-19 18:13)
   One hidden renderer for every card: each ship or player model is built once per colour and drawn into a small picture,
   so a party costs about what icons do. holoThumb(kind, id, colour) gives a PNG data URL (cached); with live spin on,
   holoDraw draws the same model at an angle straight onto a card's own 2D canvas. kind: "ship" (pack id), "body" (item ids joined with +) or "kit" (on foot: the shared kit as JSON, "null" for a standard set). */
// the models and pictures are kept for the 64 most recently shown (stress test 12-20: every card ever shown stayed)
const HOLO_TH = {r: null, scene: null, cam: null}, HOLO_MODEL = new ModelCache(64, null, g => disposeTree(g)), HOLO_PIC = new ModelCache(64);
function holoRenderer(){
  if (!HOLO_TH.r){
    const r = new THREE.WebGLRenderer({antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: "low-power"});
    r.setPixelRatio(1); r.setSize(200, 200, false); r.setClearColor(0x000000, 0);
    Object.assign(HOLO_TH, {r, scene: new THREE.Scene(), cam: new THREE.PerspectiveCamera(28, 1, .01, 100)});
  }
  return HOLO_TH;
}
function holoModel(kind, id, color){
  const key = kind + ":" + id + ":" + color;
  return HOLO_MODEL.get(key, async () => {
    const mat = holoMaterial(color); mat.uniforms.uTime.value = 1.7;
    // a picture on a clear background: normal blending and a stronger edge glow, or the additive look fades to nothing
    mat.blending = THREE.NormalBlending; mat.fragmentShader = mat.fragmentShader.replace("clamp(0.05 + f * 0.85", "clamp(0.14 + f * 1.5");
    const g = new THREE.Group();
    if (kind === "kit"){        // on foot, as the fleet table draws them (KinaImma 12-20): their armour (id: the shared kit as JSON), else a standard set
      let kit = null; try { kit = JSON.parse(id || "null"); } catch {}
      const k = await holoKitGroup(kit, mat) || await holoBodyGroup(mat); if (!k) return null;
      k.rotation.y = k.userData.yaw || 0; g.add(k);
    } else {
      const items = kind === "ship" ? await getShip(id).then(d => d ? [d.ship, ...d.parts] : []) : (await Promise.all(id.split("+").map(getItem))).filter(Boolean);   // body: pieces joined with +
      if (!items.length) return null;
      const inner = new THREE.Group(); inner.rotation.x = -Math.PI / 2; g.add(inner);     // game z-up -> three y-up
      await Promise.all(items.map(async it => { const geo = await drawnGeo(it); if (!geo) return;
        const m = new THREE.Mesh(geo, mat); if (it.place){ m.matrixAutoUpdate = false; m.matrix.fromArray(it.place); } inner.add(m); }));
    }
    const inner = g.children[0];
    const box = new THREE.Box3().setFromObject(g); if (box.isEmpty()) return null;
    inner.position.sub(box.getCenter(new THREE.Vector3()));
    g.scale.setScalar(1 / (box.getSize(new THREE.Vector3()).length() / 2));          // unit radius
    g.userData.kind = kind; return g;
  });
}
function holoShot(g, angle){
  const T = holoRenderer(), ship = g.userData.kind === "ship";
  g.rotation.y = angle;
  // ships from above the front quarter, a player straight on
  const dir = new THREE.Vector3(...(ship ? [-.8, 1.15, -1] : [0, .12, 1])), d = 1 / Math.sin(THREE.MathUtils.degToRad(T.cam.fov / 2)) * (ship ? .74 : 1.02);
  T.cam.position.copy(dir.normalize().multiplyScalar(d)); T.cam.lookAt(0, 0, 0);
  T.scene.add(g); T.r.render(T.scene, T.cam); T.scene.remove(g);
  return T.r.domElement;
}
export function holoThumb(kind, id, color = 0x5fe3ff){
  return HOLO_PIC.get(kind + ":" + id + ":" + color, () => holoModel(kind, id, color).then(g => g ? holoShot(g, 0).toDataURL("image/png") : null));
}
// a large hologram picture (the boot screen's, while the ship pictures are still being drawn): white, the page tints it
export async function holoBig(kind, id, size = 720){
  const g = await holoModel(kind, id, 0xffffff); if (!g) return null;
  const T = holoRenderer(); T.r.setSize(size, size, false);
  try { return holoShot(g, 0).toDataURL("image/png"); } finally { T.r.setSize(200, 200, false); }
}
export async function holoDraw(kind, id, color, angle, canvas){
  const g = await holoModel(kind, id, color); if (!g) return false;
  const src = holoShot(g, angle), c = canvas.getContext("2d");
  c.clearRect(0, 0, canvas.width, canvas.height); c.drawImage(src, 0, 0, canvas.width, canvas.height); return true;
}

/* ---------------------------------------------------------------- Battle group (KinaImma 12-19 18:42, after Spooner's)
   The fleet members where you are, over a hologram of the planet: each squad a tinted plate, each ship (or player) on its
   own base with its shield faces as ring segments, the leader's base circled in amber. Arrivals warp in on white streaks
   with a shock ring, departures streak out. Click a ship: the camera flies in and an info card opens; "Whole group" flies
   back. setGroup({slots: [{key, squad, ship, body, label, you, leader, state, hull, shield, faces, info}], squads: {A: colour}}) */
const SQUAD_COL = {A: 0xa98bff, B: 0x5ee08a, C: 0xff7ab8, D: 0x6fa8ff, E: 0xffd257, "": 0x7fa3b6};
const BG_STATE = {ok: 0x5fe3ff, you: 0xffc04a, warn: 0xffb547, crit: 0xff4d5e, lost: 0x6c7a86};
const bgCol = d => d.you ? (d.state === "crit" ? BG_STATE.crit : d.state === "warn" ? 0xff8a3d : BG_STATE.you) : BG_STATE[d.state] || BG_STATE.ok;      // yours: gold
async function holoShipGroup(id, mat){
  const doc = id ? await getShip(id) : null; if (!doc) return null;
  const g = new THREE.Group(), inner = new THREE.Group(); inner.rotation.x = -Math.PI / 2; g.add(inner);
  await Promise.all([doc.ship, ...doc.parts].map(async it => { const geo = await drawnGeo(it); if (!geo) return;
    const m = new THREE.Mesh(geo, mat); if (it.place){ m.matrixAutoUpdate = false; m.matrix.fromArray(it.place); } inner.add(m); }));
  const box = new THREE.Box3().setFromObject(g); if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3()); inner.position.sub(box.getCenter(new THREE.Vector3()));
  const R = size.length() / 2, k = (.9 + .55 * Math.log2(Math.max(1, R / 6))) / R;      // big ships bigger, not 20x bigger
  g.scale.setScalar(k); g.userData.r = R * k; g.userData.h = size.y * k; return g;
}
async function holoBodyGroup(mat){
  const items = (await Promise.all(["m_body@idle", "protos_human_male_face_t1_pu_head@idle"].map(getItem))).filter(Boolean); if (!items.length) return null;
  const g = new THREE.Group(), inner = new THREE.Group(); inner.rotation.x = -Math.PI / 2; g.add(inner);
  await Promise.all(items.map(async it => { const geo = await drawnGeo(it); if (geo) inner.add(new THREE.Mesh(geo, mat)); }));
  const box = new THREE.Box3().setFromObject(g); if (box.isEmpty()) return null;
  const c = box.getCenter(new THREE.Vector3()); inner.position.set(-c.x, -box.min.y, -c.z);
  const k = .9 / (box.max.y - box.min.y); g.scale.setScalar(k); g.userData.r = .35; g.userData.h = .9; g.userData.foot = true; return g;
}
/* an on-foot member as their own armour (KinaImma 12-19 19:34–19:35): kit {p: armour classes, h: gun in the right hand,
   k: its kind, f: female, hm: helmet}. With a gun out the figure takes the game's own stance (pistol or rifle) with the gun
   in hand. Anything this PC can't load falls back: a standard armour set, a P4-AR. */
const STD_KIT = ["cds_undersuit_01_01_01", "cds_armor_heavy_core_01_iae2022_01", "cds_armor_heavy_arms_01_iae2022_01", "cds_armor_heavy_legs_01_iae2022_01", "cds_armor_heavy_helmet_01_iae2022_01"];
const STD_GUN = "behr_rifle_ballistic_01";      // P4-AR
let KIT_FPS = null;
/* frame pacing (KinaImma 12-20: small hitches): is a frame due, aiming at `ms` apart (~8 fps while the window is in the
   background, the game in front)? requestAnimationFrame times jitter by a millisecond or so, and a strict "at least 16 ms"
   then skips a whole frame now and then, which shows as a hitch. A quarter of the gap is allowed.
   In the background: ~8 fps (Light, the default) or ~30 fps (Smooth: Systems › Settings & Files, body class bg-smooth). */
function frameDue(t, last, ms){
  const b = document.body.classList, bg = b.contains("el-bg");
  return t - last >= (bg ? (b.contains("bg-smooth") ? Math.max(ms, 33) : 125) : ms) * .75;
}
/* a gun or tool on a thigh holster hangs barrel down with its grip toward the back (KinaImma 12-20: they were sideways).
   FPS items: barrel +Y, top +Z, so the grip is -Z. Turn the item about its own barrel line, through its centre, until the grip
   points at the body's back (-Y in game space, where the holster matrix M is). */
function gripBack(gun, M){
  const t = new THREE.Vector3(0, -1, 0).applyMatrix4(new THREE.Matrix4().extractRotation(M).transpose());   // the back, in the item's own frame
  if (Math.hypot(t.x, t.z) < .2) return;   // barrel not hanging down: leave it as the game places it
  const th = Math.atan2(-t.x, -t.z), b = new THREE.Box3().setFromObject(gun), c = b.getCenter(new THREE.Vector3());
  gun.matrixAutoUpdate = false;
  gun.matrix.makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(th)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z));
}
// the shared kit's ports -> the armour's attach helper names (without "_override")
const KIT_HELPER = {wep_stocked_2: "wep_stocked_attach_2", wep_stocked_3: "wep_stocked_attach_3", wep_sidearm: "wep_sidearm_attach", utility_attach_1: "utility_attach_1", utility_attach_2: "utility_attach_2"};
const KIT_ATT_FIX = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);   // an item hangs on a helper turned -90° about X (matches the shared standing data)
/* how an item hangs on its helper: guns and tools turned -90° about X (matches the shared standing data); grenades,
   medpens, oxypens and magazines straight on it: those helpers point their Z up the body and the items are long
   along Z (KinaImma 12-20: the grenade was sideways) */
const SMALL_PORTS = /^(grenade|medPen|oxyPen|magazine)_attach/i, PACK_PORTS = /^(wep_stocked_[23]|gadget_attach_1)$/;
const hangFix = port => SMALL_PORTS.test(port) ? new THREE.Matrix4() : KIT_ATT_FIX;
/* a worn backpack's own rifle helpers (KinaImma 12-24: rifles sideways on the heavy CDS pack): the pack's helpers turn
   their X front-to-back, where the armour's own (and the game, in his pictures) have it across the back, X toward −X,
   Z up. Same place and up; X is whichever of the helper's ±X / ±Y is nearest −X, Y = Z × X. */
function packRifle(a){
  const M = new THREE.Matrix4().set(...a), x = new THREE.Vector3(), y = new THREE.Vector3(), z = new THREE.Vector3(); M.extractBasis(x, y, z);
  let X = x, best = -2;
  for (const c of [x, x.clone().negate(), y, y.clone().negate()]){ const d = -c.x; if (d > best){ best = d; X = c; } }
  X = X.clone().normalize(); z.normalize(); const Y = new THREE.Vector3().crossVectors(z, X).normalize();
  return new THREE.Matrix4().makeBasis(X, Y, z).setPosition(new THREE.Vector3().setFromMatrixPosition(M));
}
/* particles in the fleet view: round, and a fixed size on screen (sized in the world they turned into big squares
   when the camera zoomed in on one ship or player) */
let ROUND_DOT = null;
function roundDot(){
  if (ROUND_DOT) return ROUND_DOT;
  const c = document.createElement("canvas"); c.width = c.height = 32; const g = c.getContext("2d"), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(.45, "rgba(255,255,255,.8)"); gr.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
  return ROUND_DOT = new THREE.CanvasTexture(c);
}
async function kitGun(cls){
  if (!KIT_FPS){ const ix = await fpsIndex(); KIT_FPS = {}; for (const v of Object.values(ix || {})) if (v?.[0]) KIT_FPS[String(v[0]).toLowerCase()] ||= v[0]; }
  const doc = await getFps(KIT_FPS[String(cls).toLowerCase()] || cls); if (!doc?.parts?.length) return null;
  const g = new THREE.Group();
  await Promise.all(doc.parts.map(async p => { const geo = await drawnGeo(p).catch(() => null); if (!geo) return; const m = new THREE.Mesh(geo, null); if (p.place){ m.matrixAutoUpdate = false; m.matrix.fromArray(p.place); } g.add(m); }));
  return g.children.length ? g : null;
}
/* the body's pose for a weapon in hand: the stance the game's own animation database gives it (gear names' third
   field: stocked, pistol, shouldered, heavyhip), else by its size as before */
export function holdPose(hold, kind, cls){
  const st = {stocked: "aim", pistol: "pistol", shouldered: "shoulder", heavyhip: "hmg"}[hold] || (kind === "small" ? "pistol" : "aim");
  // (12-21) launchers and the Vendetta: the left hand brought onto this gun's own grip ("shoulder~<class>", Go grip.go)
  return (st === "shoulder" || st === "hmg") && /^[a-z0-9_]{1,64}$/.test(String(cls || "").toLowerCase()) ? st + "~" + String(cls).toLowerCase() : st;
}
/* the stance without the gun it grips ("shoulder~animus" → "shoulder") */
export const stanceOf = p => String(p || "").split("~")[0];
/* the gun in hand: on the posed body's RightWeaponBone (the bone the body's weapon_attach_hand_right port uses; the
   weapon animations move it), the gun's own origin on it. From the game's data the gun then points ahead and its left
   grip target lands on the left hand (KinaImma 12-20: the gun sat too far back). Pose docs cached before that have no
   weapon bone: the old guess, from the right hand through the left. */
function handGunMatrix(B){
  const W = B?.RightWeaponBone; if (W) return new THREE.Matrix4().set(...W);
  const R = B?.RightHand, L = B?.LeftHand; if (!R || !L) return null;
  const rp = new THREE.Vector3(R[3], R[7], R[11]), lp = new THREE.Vector3(L[3], L[7], L[11]);
  const fwd = lp.distanceTo(rp) > .14 ? lp.clone().sub(rp).normalize() : new THREE.Vector3((rp.x + lp.x) / 2, (rp.y + lp.y) / 2, 0).normalize(), up = new THREE.Vector3(0, 0, 1), x = new THREE.Vector3().crossVectors(fwd, up).normalize(); up.crossVectors(x, fwd).normalize();
  return new THREE.Matrix4().makeBasis(x, fwd, up).setPosition(rp);
}
async function holoKitGroup(kit, mat){
  const fem = !!kit?.f, sfx = fem ? "__f" : "", hand = kit?.h || "";
  // holstered: the character select screen's relaxed standing idle (not the arms-out bind pose)
  const pose = !hand ? "idle" : holdPose(kit.hd, kit.k, hand), ps = "@" + pose, st = stanceOf(pose);
  const helmOn = !kit || kit.hm === "on" || kit.hm == null;
  const build = async classes => {
    const worn = classes.filter(c => helmOn || !/helmet/i.test(c));
    const ids = (worn.some(c => /undersuit/i.test(c)) ? [] : [fem ? "f_body__f" : "m_body"]).concat(worn.map(c => c + sfx))
      .concat(helmOn ? [] : [fem ? "protos_human_female_face_t1_pu_head__f" : "protos_human_male_face_t1_pu_head"])
      .map(id => id + (pose && !/backpack/i.test(id) ? ps : ""));
    const docs = await Promise.all(ids.map(id => getItem(id).catch(() => null)));
    // the backpack is built on the standing back: move it with the armour's backpack helper (posed · standing⁻¹)
    let packM = null; const hn = "backpack_attach_1_override";
    const posed = docs.find(d => d?.attach?.[hn]);
    if (posed){ const st = await getItem(String(posed.id || "").replace(/@.*$/, "")).catch(() => null);
      if (st?.attach?.[hn]) packM = new THREE.Matrix4().set(...posed.attach[hn]).multiply(new THREE.Matrix4().set(...st.attach[hn]).invert()); }
    const out = (await Promise.all(docs.map(async (d, i) => { const geo = d?.mesh && await drawnGeo(d).catch(() => null); return geo ? {geo, M: /backpack/i.test(ids[i]) ? packM : null} : null; }))).filter(Boolean);
    out.docs = docs; out.pack = docs.find((d, i) => /backpack/i.test(ids[i]) && d) || null; out.packM = packM;
    return out.length >= Math.max(1, Math.ceil(ids.length / 2)) ? out : null;        // most of it, or the standard set
  };
  const own = kit?.p?.length && await build(kit.p), geos = own || await build(STD_KIT); if (!geos) return null;
  const g = new THREE.Group(), inner = new THREE.Group(); inner.rotation.x = -Math.PI / 2; g.add(inner);
  geos.forEach(({geo, M}) => { const m = new THREE.Mesh(geo, mat); if (M){ m.matrixAutoUpdate = false; m.matrix.copy(M); } inner.add(m); });
  /* what they carry on the armour (KinaImma 12-19): holstered guns and tools, medpens, oxypens and grenades on the armour's
     own helpers in this pose, and the helmet clipped to the belt; only on their own armour (the standard set has none) */
  if (own && (kit.s || kit.hk)){
    const at = port => { const hn = (KIT_HELPER[port] || port) + "_override", fix = hangFix(port);
      const pa = PACK_PORTS.test(port) && geos.pack?.attach?.[hn];      // a worn backpack's own helpers (moved with the pack)
      if (pa) return (geos.packM ? geos.packM.clone() : new THREE.Matrix4()).multiply(/^wep_stocked_/.test(port) ? packRifle(pa) : new THREE.Matrix4().set(...pa)).multiply(fix);
      for (const d of geos.docs){ const a = d?.attach?.[hn]; if (a) return new THREE.Matrix4().set(...a).multiply(fix); } return null; };
    await Promise.all(Object.entries(kit.s || {}).map(async ([port, cls]) => { const M = at(port), gun = M && await kitGun(cls).catch(() => null); if (!gun) return;
      gun.traverse(o => { if (o.isMesh) o.material = mat; });
      if (/^wep_stocked_/.test(port)){ const b = new THREE.Box3().setFromObject(gun), c = b.getCenter(new THREE.Vector3());     // back rifles face out
        gun.matrixAutoUpdate = false; gun.matrix.makeTranslation(c.x, 0, c.z).multiply(new THREE.Matrix4().makeRotationY(Math.PI)).multiply(new THREE.Matrix4().makeTranslation(-c.x, 0, -c.z)); }
      else if (/^(wep_sidearm|utility_)/.test(port)) gripBack(gun, M);   // thigh holsters: grip to the back
      const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M); h.add(gun); inner.add(h); }));
    if (kit.hk){ const M = at("helmethook_attach"), d = M && await getItem(kit.hk + sfx).catch(() => null), geo = d?.mesh && await drawnGeo(d).catch(() => null);
      if (geo){ geo.computeBoundingBox(); const c = geo.boundingBox.getCenter(new THREE.Vector3()), m = new THREE.Mesh(geo, mat);
        const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z)); h.add(m); inner.add(h); } }
  }
  if (hand){        // the gun in the right hand, from the posed body's own hand bones (as the On foot page does)
    const body = await getItem((fem ? "f_body__f" : "m_body") + ps).catch(() => null), M = handGunMatrix(body?.bones);
    const gun = M && (await kitGun(hand).catch(() => null) || await kitGun(STD_GUN).catch(() => null));
    if (gun){ gun.traverse(o => { if (o.isMesh) o.material = mat; });
      const h = new THREE.Group(); h.matrixAutoUpdate = false; h.matrix.copy(M); h.add(gun); inner.add(h); } }
  const box = new THREE.Box3().setFromObject(g); if (box.isEmpty()) return null;
  const c = box.getCenter(new THREE.Vector3()); inner.position.set(-c.x, -box.min.y, -c.z);
  const k = 1.25 / (box.max.y - box.min.y); g.scale.setScalar(k);
  g.userData.yaw = st === "aim" || st === "shoulder" ? 1.2 : st === "pistol" ? .7 : st === "hmg" ? .5 : 0;            // turned so the stance reads from the usual view
  g.userData.r = .45; g.userData.h = 1.25; g.userData.foot = true; g.userData.kit = true; return g;
}
// the planet: a dark globe with a hex grid (the dual of a subdivided icosahedron), surface dots and a rim glow
function holoPlanet(R){
  const g = new THREE.Group(), ico = new THREE.IcosahedronGeometry(1, 4), p = ico.attributes.position, nf = p.count / 3;
  const key = v => v.toArray().map(x => x.toFixed(4)).join(","), cent = [], edges = new Map(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let f = 0; f < nf; f++){
    a.fromBufferAttribute(p, f * 3); b.fromBufferAttribute(p, f * 3 + 1); c.fromBufferAttribute(p, f * 3 + 2);
    cent.push(a.clone().add(b).add(c).normalize().multiplyScalar(R));
    for (const [u, v] of [[a, b], [b, c], [c, a]]){ const k = [key(u), key(v)].sort().join("|"); (edges.get(k) || edges.set(k, []).get(k)).push(f); }
  }
  const pts = []; for (const fs of edges.values()) if (fs.length === 2) pts.push(cent[fs[0]], cent[fs[1]]);
  const hex = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({color: 0x4aa6c9, transparent: true, opacity: .38, depthWrite: false}));
  ico.dispose();
  const dots = [], v = new THREE.Vector3(); for (let i = 0; i < 900; i++){ v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1); if (v.lengthSq() > 1 || v.lengthSq() < .01){ i--; continue; } dots.push(v.clone().normalize().multiplyScalar(R * 1.002)); }
  const dot = new THREE.Points(new THREE.BufferGeometry().setFromPoints(dots), new THREE.PointsMaterial({color: 0x5fe3ff, size: .16, transparent: true, opacity: .55, depthWrite: false}));
  const fill = new THREE.Mesh(new THREE.SphereGeometry(R * .995, 96, 64), new THREE.MeshBasicMaterial({color: 0x03111a, transparent: true, opacity: .92}));
  const rim = new THREE.Mesh(new THREE.SphereGeometry(R * 1.01, 96, 64), new THREE.ShaderMaterial({transparent: true, depthWrite: false, side: THREE.FrontSide, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 3.0); gl_FragColor = vec4(vec3(0.37, 0.89, 1.0) * f, f * 0.55); }`}));
  g.add(fill, hex, dot, rim); return g;
}
export function createBattleViewer(host, opts = {}){ return guarded(undo => battleViewer(host, opts, undo)); }
async function battleViewer(host, opts, undo){
  const track = barTracker(host);
  const pref = App.settings?.app?.gpu === "low" ? "low-power" : "high-performance";
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true, powerPreference: pref}); undo(() => closeRenderer(renderer));
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.domElement.className = "m3d-canvas"; host.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(36, 1, 0.05, 4000); LIVE.add(scene); undo(() => LIVE.delete(scene));
  const controls = new OrbitControls(camera, renderer.domElement); undo(() => controls.dispose());
  controls.enableDamping = true; controls.dampingFactor = .08; controls.maxPolarAngle = Math.PI * .47; controls.minDistance = 2.5; controls.maxDistance = 160;
  const layer = document.createElement("div"); layer.className = "bg-labels"; host.appendChild(layer); undo(() => layer.remove());
  const tagAt = [];
  const PR = 90, planet = holoPlanet(PR); planet.position.set(0, -PR - 9, -PR * .55); scene.add(planet);
  let mode = "here";
  const PY = {here: -PR - 9, all: -PR - 95};                // the whole-fleet view lets the planet sink away
  // stars all round
  { const v = [], c = new THREE.Vector3(); for (let i = 0; i < 1400; i++){ c.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1); if (c.lengthSq() > 1 || c.lengthSq() < .05){ i--; continue; } v.push(c.clone().normalize().multiplyScalar(320 + Math.random() * 200)); }
    scene.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(v), new THREE.PointsMaterial({color: 0x9fd6ea, size: 1.1, transparent: true, opacity: .55, depthWrite: false}))); }
  // traffic: small lights on their own orbits round the planet
  const traffic = [...Array(9)].map((_, i) => { const m = new THREE.Mesh(new THREE.SphereGeometry(.35, 8, 6), new THREE.MeshBasicMaterial({color: i % 3 ? 0x9feaff : 0xffc04a, transparent: true, opacity: .9}));
    planet.add(m); return {m, r: PR * (1.04 + Math.random() * .12), sp: (.012 + Math.random() * .02) * (i % 2 ? 1 : -1), ph: Math.random() * 6.3, tilt: new THREE.Euler(Math.random() * .9 - .45, 0, Math.random() * .9 - .45)}; });
  // a scan band sweeping the globe from south to north
  const scan = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([...Array(129)].map((_, i) => new THREE.Vector3(Math.cos(i / 128 * Math.PI * 2), 0, Math.sin(i / 128 * Math.PI * 2)))),
    new THREE.LineBasicMaterial({color: 0x5fe3ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false}));
  planet.add(scan);
  const fx = new THREE.Group(); scene.add(fx);
  const slots = new Map(), plates = new Map();
  let reduce = !!opts.reduce, first = true, userMoved = false, sel = null;
  let clk = 0; const now = () => clk;

  // ---- squad plates: a tinted floor with an outline and its name at the near corner
  let sqNames = {};      // the leader's squad nicknames (setGroup squadNames)
  const escH = t => String(t).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
  const sqLabel = id => id ? "SQUAD " + id + (sqNames[id] ? " (" + sqNames[id] + ")" : "") : "";
  function plate(id){
    let p = plates.get(id); if (p) return p;
    const col = SQUAD_COL[id] ?? SQUAD_COL[""];
    const g = new THREE.Group(); scene.add(g);
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .05, depthWrite: false, side: THREE.DoubleSide}));
    fill.rotation.x = -Math.PI / 2; g.add(fill);
    const edge = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-.5, 0, -.5], [.5, 0, -.5], [.5, 0, .5], [-.5, 0, .5]].map(a => new THREE.Vector3(...a))),
      new THREE.LineBasicMaterial({color: col, transparent: true, opacity: .55, depthWrite: false}));
    g.add(edge);
    const el = document.createElement("div"); el.className = "bg-plate"; el.style.setProperty("--sq", "#" + col.toString(16).padStart(6, "0")); el.textContent = sqLabel(id); layer.appendChild(el);
    el.addEventListener("pointerdown", e => { if (e.button === 0) startDrag(e, id); });
    const run = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({color: 0xffffff, transparent: true, opacity: .9, blending: THREE.AdditiveBlending, depthWrite: false}));
    g.add(run);
    const nm = 26, mp = new Float32Array(nm * 3), mc = new Float32Array(nm * 3), mg = new THREE.BufferGeometry();
    mg.setAttribute("position", new THREE.BufferAttribute(mp, 3)); mg.setAttribute("color", new THREE.BufferAttribute(mc, 3));
    const motes = new THREE.Points(mg, new THREE.PointsMaterial({size: 2.5, sizeAttenuation: false, map: roundDot(), alphaTest: .02, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending}));
    scene.add(motes);
    p = {id, g, fill, edge, el, run, motes, mseed: [...Array(nm)].map(() => [Math.random() - .5, Math.random() - .5, Math.random(), .15 + Math.random() * .25]), col: new THREE.Color(col),
      w: 1, d: 1, pos: new THREE.Vector3(), target: new THREE.Vector3(), tw: 1, td: 1, op: 0, ph: Math.random()};
    plates.set(id, p); return p;
  }
  // ---- a ship or player on its base
  function baseRing(col){
    const g = new THREE.Group();
    const floor = new THREE.Mesh(new THREE.RingGeometry(.86, 1, 72), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .35, side: THREE.DoubleSide, depthWrite: false}));
    floor.rotation.x = -Math.PI / 2; g.add(floor);
    const segs = [];
    for (let i = 0; i < 4; i++){         // four shield faces as raised segments: front, right, back, left
      const m = new THREE.Mesh(new THREE.CylinderGeometry(1.08, 1.08, .16, 24, 1, true, Math.PI - i * Math.PI / 2 - Math.PI / 4 + .08, Math.PI / 2 - .16),   // front faces the nose (-z), right is +x
        new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
      m.position.y = .08; g.add(m); segs.push(m); }
    const lead = new THREE.Mesh(new THREE.RingGeometry(.66, .69, 72), new THREE.MeshBasicMaterial({color: 0xffb547, transparent: true, opacity: .8, side: THREE.DoubleSide, depthWrite: false}));
    lead.rotation.x = -Math.PI / 2; lead.position.y = .01; lead.visible = false; g.add(lead);
    const tk = []; for (let i = 0; i < 48; i++){ const a = i / 48 * Math.PI * 2, r0 = i % 4 ? 1.2 : 1.17; tk.push(new THREE.Vector3(Math.cos(a) * r0, .01, Math.sin(a) * r0), new THREE.Vector3(Math.cos(a) * 1.25, .01, Math.sin(a) * 1.25)); }
    const ticks = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tk), new THREE.LineBasicMaterial({color: col, transparent: true, opacity: .35, depthWrite: false}));
    g.add(ticks);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(.18, .62, 1, 24, 1, true), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .07, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
    g.add(beam);
    return {g, floor, segs, lead, ticks, beam};
  }
  function addSlot(d){
    const col = bgCol(d), mat = holoMaterial(col);
    const group = new THREE.Group(); scene.add(group);
    const base = baseRing(col); group.add(base.g);
    const el = document.createElement("button"); el.className = "bg-tag"; el.addEventListener("click", () => pick(d.key)); layer.appendChild(el);
    const s = {key: d.key, ship: d.ship || "", foot: !d.ship, group, base, mat, el, model: null, pos: new THREE.Vector3(), target: new THREE.Vector3(), r: .8, warp: null, d};
    slots.set(d.key, s);
    s.kitKey = JSON.stringify(d.kit || null);
    track(d.ship ? holoShipGroup(d.ship, mat) : holoKitGroup(d.kit, mat).then(m => m || holoBodyGroup(mat))).then(m => {
      if (slots.get(d.key) !== s || !alive) return;
      if (!m){ m = new THREE.Group(); const b = new THREE.Mesh(new THREE.ConeGeometry(.35, .9, 4), mat); b.rotation.x = Math.PI / 2; m.add(b); m.userData.r = .5; m.userData.h = .4; }
      s.model = m; s.r = Math.max(.6, m.userData.r || .8); s.group.add(m); base.g.scale.setScalar(s.r * .82);
      m.position.y = m.userData.foot ? .02 : s.r * .45 + .35; layout();
    });
    return s;
  }
  // ---- warp in / out: a sheaf of white streaks along a direction, a flash, a shock ring on the floor
  const WDIR = new THREE.Vector3(.62, -.32, .55).normalize();          // where arrivals come in along (from far behind and above)
  function streaks(at, dir, out){
    const n = 9, pos = new Float32Array(n * 6), geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({color: 0xeaffff, transparent: true, opacity: .95, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false}));
    line.renderOrder = 5;
    const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize(), up = new THREE.Vector3().crossVectors(side, dir).normalize();
    const offs = [...Array(n)].map(() => [(Math.random() - .5) * 2.4, (Math.random() - .5) * 1.4, Math.random() * .35, 6 + Math.random() * 7]);
    fx.add(line); return {line, at: at.clone(), dir: dir.clone(), side, up, offs, out, t0: now()};
  }
  function shock(at, col){
    const m = new THREE.Mesh(new THREE.RingGeometry(.96, 1, 96), new THREE.MeshBasicMaterial({color: col, transparent: true, opacity: .8, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
    m.rotation.x = -Math.PI / 2; m.position.copy(at).setY(.03); fx.add(m); return {m, t0: now()};
  }
  const live = [];
  function startWarp(s, dir, wait = 0){
    if (reduce){ if (dir === "out") finish(s); return; }
    s.warp = {dir, t0: now() + wait};
    const d = dir === "in" ? WDIR.clone().negate() : WDIR.clone();
    live.push({kind: "streak", ...streaks(s.target.clone().setY(s.r * .45 + .35), dir === "in" ? WDIR.clone() : WDIR.clone().negate(), dir === "out"), delay: wait});
    live.push({kind: "shock", ...shock(s.target, dir === "in" ? 0xbff4ff : 0xffffff), delay: (dir === "in" ? .42 : 0) + wait, big: s.r * 6});
    s.wdir = d;
  }
  function dome(center, R, out){
    const n = 760, pos = new Float32Array(n * 3), dirs = [];
    for (let i = 0; i < n; i++){ const u = Math.random(), th = Math.random() * Math.PI * 2, y = Math.sqrt(u), q = Math.sqrt(1 - y * y); dirs.push([Math.cos(th) * q, y, Math.sin(th) * q, Math.random()]); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({color: 0xbff4ff, size: 3, sizeAttenuation: false, map: roundDot(), alphaTest: .02, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending}));
    fx.add(pts);
    const rings = [1.15, 1.6].map(k => { const m = new THREE.Mesh(new THREE.RingGeometry(.985, 1, 128), new THREE.MeshBasicMaterial({color: 0xffb547, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending}));
      m.rotation.x = -Math.PI / 2; m.position.copy(center).setY(.04); fx.add(m); return {m, k}; });
    live.push({kind: "dome", pts, dirs, rings, c: center.clone(), R, out, t0: now()});
  }
  function groupEffect(L, out){
    const c = new THREE.Vector3(); L.forEach(s => c.add(s.target)); c.divideScalar(L.length);
    const R = Math.max(...L.map(s => s.target.distanceTo(c) + s.r * 1.6), 3);
    if (!reduce) dome(c, R, out);
    L.forEach((s, i) => { if (out) startWarp(s, "out", .6 + i * .16); else s.delay = .55 + i * .16; });
  }
  // gone: its base, bubble and material are freed with it (the ship meshes are shared)
  function finish(s){ s.group.removeFromParent(); disposeTree(s.group); s.el.remove(); s.mat.dispose(); slots.delete(s.key); if (sel === s.key) wholeGroup(); layout(); }

  // ---- squads dragged by hand: {squad: [x, z]}, kept per view by the page (setGroup pins, opts.onLayout)
  let pins = {}, drag = null;
  const resetEl = document.createElement("button"); resetEl.className = "bg-reset"; resetEl.textContent = "Reset layout"; resetEl.title = "Put the squads back in their rows";
  resetEl.addEventListener("click", () => { pins = {}; opts.onLayout?.({}); userMoved = false; layout(); }); host.appendChild(resetEl); undo(() => resetEl.remove());
  // ---- layout: plates in rows (A, B, C… then no squad), ships in a row on each plate
  function layout(){
    const by = new Map();
    for (const s of slots.values()){ if (s.leaving) continue; const q = s.d.squad || ""; (by.get(q) || by.set(q, []).get(q)).push(s); }
    const order = [...by.keys()].sort((a, b) => (a || "Z").localeCompare(b || "Z"));
    for (const [id, p] of plates) if (!by.has(id)) p.gone = true;
    const rows = [[]]; for (const id of order){ if (rows.at(-1).length >= 3) rows.push([]); rows.at(-1).push(id); }
    let z = 0;
    rows.forEach((row, ri) => {
      const ws = row.map(id => by.get(id).reduce((a, s) => a + s.r * 2.6, 0) + .8), total = ws.reduce((a, b) => a + b, 0) + (row.length - 1) * 1.6;
      let x = -total / 2, depth = 0;
      row.forEach((id, i) => {
        const L = by.get(id).sort((a, b) => (b.d.leader - a.d.leader) || (b.r - a.r) || a.key.localeCompare(b.key)), p = plate(id); p.gone = false;
        const w = ws[i], d = Math.max(...L.map(s => s.r * 2.6)) + .8; depth = Math.max(depth, d);
        p.target.set(x + w / 2, 0, z); p.tw = w; p.td = d;
        let sx = x + .4; for (const s of L){ s.target.set(sx + s.r * 1.3, 0, z); sx += s.r * 2.6; }
        x += w + 1.6;
      });
      z += depth + 1.8;
    });
    // centre the whole group on the origin (rows run toward the camera)
    const zc = (z - 1.8) / 2; for (const p of plates.values()) if (!p.gone) p.target.z -= zc; for (const s of slots.values()) if (!s.leaving) s.target.z -= zc;
    // squads you've dragged somewhere stay there, their ships with them (KinaImma 12-20)
    for (const [id, L] of by){ const at = pins[id], p = plates.get(id); if (!at || !p) continue;
      const dx = at[0] - p.target.x, dz = at[1] - p.target.z; p.target.x += dx; p.target.z += dz; for (const s of L){ s.target.x += dx; s.target.z += dz; } }
    resetEl.classList.toggle("on", Object.keys(pins).length > 0);
    if (!userMoved && !drag) frame();
  }
  // ---- camera
  let camGoal = null, camOff = null, lastC = null, lastD = 0;
  const swayAt = T => Math.sin(T * .045) * .2;   // the idle drift's angle (radians round the vertical)
  function frame(fast){
    const box = new THREE.Box3(); for (const s of slots.values()) if (!s.leaving) box.expandByPoint(s.target.clone().setY(s.r * 1.6));
    for (const p of plates.values()) if (!p.gone) box.expandByPoint(p.target.clone().add(new THREE.Vector3(-p.tw / 2, 0, -p.td / 2))).expandByPoint(p.target.clone().add(new THREE.Vector3(p.tw / 2, 0, p.td / 2)));
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(6, 2, 6));
    const c = box.getCenter(new THREE.Vector3()), R = Math.max(3.5, box.getSize(new THREE.Vector3()).length() / 2);
    const vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * (camera.aspect || 1.4)), dist = R / Math.sin(Math.min(vf, hf) / 2) * .88;
    camOff = new THREE.Vector3(0, .62, .95).normalize().multiplyScalar(dist);
    // (12-25) every fleet update lays the group out again: when nothing moved, leave the camera be. It used to set a goal
    // at the un-drifted spot each time, so the camera snapped back and drifted off again every couple of seconds.
    const same = lastC && lastC.distanceTo(c) < .05 && Math.abs(lastD - dist) < .05;
    lastC = c.clone(); lastD = dist;
    if (same && !fast && !camGoal) return;
    camGoal = {t: c, p: c.clone().add(camOff), k: fast ? 1 : 0, sway: true};
  }
  function pick(key){
    const s = slots.get(key); if (!s) return;
    sel = key; userMoved = true; opts.onPick?.(key);
    const dir = camera.position.clone().sub(controls.target).normalize(); dir.y = Math.max(dir.y, .45); dir.normalize();
    // with the page's detail panel on the left, aim a little left of the ship so it sits in the open part of the view
    const side = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize().multiplyScalar(opts.card === false ? s.r * 1.1 : 0);
    const t = s.target.clone().setY(s.r * .5).sub(side);
    camGoal = {t, p: t.clone().addScaledVector(dir, s.r * 4.6 + 2.5), k: 0};
    card();
  }
  function wholeGroup(){ sel = null; userMoved = false; frame(); card(); opts.onPick?.(null); }
  // the info card next to the picked ship
  const cardEl = document.createElement("div"); cardEl.className = "bg-card"; layer.appendChild(cardEl);
  const backEl = document.createElement("button"); backEl.className = "bg-back"; backEl.textContent = "◂ Whole group"; backEl.addEventListener("click", wholeGroup); host.appendChild(backEl); undo(() => backEl.remove());
  function card(){
    const s = sel && slots.get(sel); backEl.classList.toggle("on", !!s); cardEl.classList.toggle("on", !!s && opts.card !== false); if (!s || opts.card === false) return;
    const i = s.d.info || {}, f = s.d.faces || [], q = !f.length ? null : f.length === 1 ? [f[0], f[0], f[0], f[0]] : f.length < 4 ? [f[0], f[1], (f[0] + f[1]) / 2, (f[0] + f[1]) / 2] : f;
    const pc = v => v == null ? "—" : Math.round(v * 100), bar = (l, v, cls) => `<div class="bg-cb ${cls}"><span>${l}</span><u><i style="width:${v == null ? 0 : Math.round(v * 100)}%"></i></u><b>${v == null ? "—" : pc(v) + "%"}</b></div>`;
    cardEl.style.setProperty("--sq", "#" + (SQUAD_COL[s.d.squad || ""]).toString(16).padStart(6, "0"));
    cardEl.innerHTML = `<div class="bg-ch"><b>${s.d.label}</b>${s.d.squad ? `<em>${escH(sqLabel(s.d.squad))}</em>` : ""}</div><div class="bg-cs">${i.ship || ""}</div>
      ${q ? `<div class="bg-cf"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" fill="none" stroke="currentColor" stroke-width="3" opacity=".9"/><circle cx="20" cy="20" r="5" fill="currentColor" opacity=".5"/></svg>
        <div><span>Front<b>${pc(q[0])}</b></span><span>Right<b>${pc(q[3])}</b></span><span>Rear<b>${pc(q[1])}</b></span><span>Left<b>${pc(q[2])}</b></span></div></div>` : ""}
      ${bar("Hull", s.d.hull, "h")}${bar("Shield", s.d.shield, "s")}
      <div class="bg-ci">${(i.rows || []).map(([l, v]) => `<span>${l}<b>${v}</b></span>`).join("")}</div>`;
  }
  // ---- data in
  function sparks(s){
    const n = 36, pos = new Float32Array(n * 3), vel = [], c = s.pos.clone().setY((s.model?.position.y || .5));
    for (let i = 0; i < n; i++){ pos.set([c.x, c.y, c.z], i * 3); vel.push(new THREE.Vector3(Math.random() - .5, Math.random() * .8, Math.random() - .5).normalize().multiplyScalar(2 + Math.random() * 3)); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(g, new THREE.PointsMaterial({color: 0xffc27a, size: 3, sizeAttenuation: false, map: roundDot(), alphaTest: .02, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending}));
    fx.add(pts); live.push({kind: "sparks", pts, vel, t0: now()});
  }
  const bubbleMat = () => new THREE.ShaderMaterial({uniforms: {uA: {value: 0}}, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vN = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float uA; varying vec3 vN; varying vec3 vV; void main(){ float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.0); gl_FragColor = vec4(vec3(0.5, 0.95, 1.0) * f, f * uA); }`});
  function setGroup(G){
    if (G.mode && G.mode !== mode){ mode = G.mode; }
    if (G.pins && !drag) pins = {...G.pins};
    if (G.squadNames && JSON.stringify(G.squadNames) !== JSON.stringify(sqNames)){ sqNames = {...G.squadNames}; for (const [id, p] of plates) p.el.textContent = sqLabel(id); }
    const seen = new Set();
    for (const d of G.slots || []){
      seen.add(d.key);
      let s = slots.get(d.key);
      if (s && s.leaving){ s.leaving = false; s.warp = null; s.group.visible = true; }
      if (s && s.ship !== (d.ship || "")){ finish(s); s = null; }
      if (!s){ s = addSlot(d); s.arrive = !first || !!opts.introWarp; s.fresh = true; if (first && opts.introWarp) s.delay = Math.random() * 2.2; }
      // hits: the hull dropping flickers red and throws sparks; the shields dropping flash a bubble
      if (s.d && !first && !reduce){
        if (d.hull != null && s.d.hull != null && d.hull < s.d.hull - .008){ s.hitT = now(); sparks(s); }
        else if (d.shield != null && s.d.shield != null && d.shield < s.d.shield - .015 && d.state !== "lost") s.shT = now();
        if (G.mode === "all" && mode === "all" && (d.place || "") !== (s.d.place || "") && s.model){ s.jumpT = now(); live.push({kind: "shock", ...shock(s.target, 0xffc04a), big: s.r * 4}); }
      }
      if (s.model && !d.ship && JSON.stringify(d.kit || null) !== s.kitKey){          // drew or holstered a gun, changed armour
        const kk = s.kitKey = JSON.stringify(d.kit || null);
        holoKitGroup(d.kit, s.mat).then(m => { if (!m || s.kitKey !== kk || slots.get(s.key) !== s || !alive) return;
          s.model.removeFromParent(); disposeTree(s.model, false); s.model = m; s.group.add(m); s.jumpT = now(); }); }   // the material stays: the new model wears it
      s.d = d;
      const col = bgCol(d);
      if (!s.warp && !s.flash) s.mat.uniforms.uColor.value.set(col);
      s.base.lead.visible = !!d.leader;
      const f = d.faces || [], q = !f.length ? [d.shield ?? 1, d.shield ?? 1, d.shield ?? 1, d.shield ?? 1] : f.length === 1 ? [f[0], f[0], f[0], f[0]] : f.length < 4 ? [f[0], (f[0] + f[1]) / 2, f[1], (f[0] + f[1]) / 2] : [f[0], f[3], f[1], f[2]];
      s.base.segs.forEach((m, i) => { const v = d.shield == null && !f.length ? null : q[i]; m.visible = v != null; if (v == null) return;
        m.material.color.set(v < .25 ? 0xff4d5e : v < .5 ? 0xffb547 : 0x5fe3ff); m.material.opacity = .18 + .6 * v; });
      s.base.floor.material.color.set(SQUAD_COL[d.squad || ""] ?? SQUAD_COL[""]);
      const pc = v => v == null ? 0 : Math.round(v * 100);
      s.el.className = `bg-tag st-${d.state}${d.you ? " you" : ""}${d.away ? " away" : ""}${sel === d.key ? " on" : ""}`;
      const html = `<b>${d.label}</b>${mode === "all" && d.place ? `<small>${d.place}</small>` : ""}<u class="h"><i style="width:${pc(d.hull ?? d.health)}%"></i></u><u class="s"><i style="width:${pc(d.shield)}%"></i></u>`;
      if (s.el._h !== html){ s.el._h = html; s.el.innerHTML = html; }
    }
    // gone: one that never showed (its model still loading, or waiting for its turn) just goes, or it would warp in
    // later and stay for good (KinaImma 12-24: out of the Clipper and stored, the ship stayed beside him on foot)
    const outs = []; for (const s of slots.values()) if (!seen.has(s.key) && !s.leaving){ if (s.arrive || !s.model){ finish(s); continue; } s.leaving = true; outs.push(s); }
    const ins = [...slots.values()].filter(s => s.arrive && s.fresh && !first); for (const s of slots.values()) s.fresh = false;
    layout();
    // two or more at once: the whole group jumps (or drops in) together under a dome
    if (outs.length >= 2) groupEffect(outs, true); else outs.forEach(s => startWarp(s, "out"));
    if (ins.length >= 2) groupEffect(ins, false);
    first = false; if (sel) card();
  }
  // ---- render loop
  const resize = () => { const w = host.clientWidth || 400, h = host.clientHeight || 300; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); if (!userMoved) frame(true); };
  const ro = new ResizeObserver(resize); ro.observe(host); resize(); undo(() => ro.disconnect());
  camera.position.set(0, 9, 14); controls.target.set(0, 0, 0);
  let alive = true, last = 0; const v = new THREE.Vector3(); undo(() => { alive = false; });
  (function loop(t = 0){ if (!alive) return; requestAnimationFrame(loop);
    if (!frameDue(t, last, 16)) return; const dt = Math.min(.1, (t - last) / 1000) * (globalThis.__bgSlow || 1); last = t;
    clk += dt; const T = clk, ease = 1 - Math.exp(-dt * 4);
    // a whole-group framing aims at the drifting spot, so the drift carries on through it without a jump
    if (camGoal?.sway && camOff && !userMoved && !sel && !reduce) camGoal.p.copy(camGoal.t).add(camOff.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), swayAt(T)));
    if (camGoal){ const k = camGoal.k ? 1 : 1 - Math.exp(-dt * 3.2); controls.target.lerp(camGoal.t, k); camera.position.lerp(camGoal.p, k); camGoal.k = 0;
      if (camera.position.distanceTo(camGoal.p) < .02) camGoal = null; }
    controls.update();
    planet.rotation.y = T * .006;
    planet.position.y += (PY[mode] - planet.position.y) * (1 - Math.exp(-dt * 1.6));
    for (const x of traffic){ const a = x.ph + T * x.sp; x.m.position.set(Math.cos(a) * x.r, 0, Math.sin(a) * x.r).applyEuler(x.tilt); x.m.visible = !reduce; }
    { const k = (T % 14) / 14, lat = (-.9 + k * 1.9); scan.position.y = Math.sin(lat) * PR * 1.012; scan.scale.setScalar(Math.cos(lat) * PR * 1.012);
      scan.material.opacity = reduce ? 0 : .5 * Math.sin(k * Math.PI); }
    // idle: the camera drifts a little side to side until you touch it
    if (!userMoved && !sel && !camGoal && camOff && !reduce){
      const want = controls.target.clone().add(camOff.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), swayAt(T)));
      camera.position.lerp(want, 1 - Math.exp(-dt * 1.5)); }
    for (const p of plates.values()){
      if (p.gone){ p.op = Math.max(0, p.op - dt * 2); if (p.op <= 0){ p.g.removeFromParent(); p.motes.removeFromParent(); disposeTree(p.g); disposeTree(p.motes); p.el.remove(); plates.delete(p.id); continue; } }
      else p.op = Math.min(1, p.op + dt * 1.5);
      p.pos.lerp(p.target, drag?.id === p.id ? 1 : ease); p.w += (p.tw - p.w) * ease; p.d += (p.td - p.d) * ease;
      p.g.position.copy(p.pos); p.g.scale.set(p.w, 1, p.d); p.fill.material.opacity = .06 * p.op; p.edge.material.opacity = .6 * p.op;
      { // the light running round the edge (in the plate's unit square)
        const per = u => { u = ((u % 1) + 1) % 1; const L = 2 * (p.w + p.d), x = u * L;
          return x < p.w ? [-.5 + x / p.w, -.5] : x < p.w + p.d ? [.5, -.5 + (x - p.w) / p.d] : x < 2 * p.w + p.d ? [.5 - (x - p.w - p.d) / p.w, .5] : [-.5, .5 - (x - 2 * p.w - p.d) / p.d]; };
        const u = T * .07 + p.ph, a = per(u), b = per(u - 1.2 / (2 * (p.w + p.d))), A = p.run.geometry.attributes.position;
        A.setXYZ(0, a[0], .01, a[1]); A.setXYZ(1, b[0], .01, b[1]); A.needsUpdate = true; p.run.material.opacity = .9 * p.op; p.run.visible = !reduce; }
      { // motes rising off the plate
        const A = p.motes.geometry.attributes.position, C = p.motes.geometry.attributes.color;
        p.mseed.forEach(([x, z, ph, sp], i) => { const h = ((T * sp + ph) % 1); A.setXYZ(i, p.pos.x + x * p.w * .9, h * 2.2, p.pos.z + z * p.d * .9);
          const f = Math.sin(h * Math.PI) * .8 * p.op; C.setXYZ(i, p.col.r * f, p.col.g * f, p.col.b * f); });
        A.needsUpdate = C.needsUpdate = true; p.motes.visible = !reduce; }
      v.set(p.pos.x - p.w / 2, 0, p.pos.z + p.d / 2).project(camera);
      p.el.style.opacity = p.op; p.el.style.transform = `translate(${((v.x + 1) / 2 * host.clientWidth).toFixed(1)}px,${((1 - v.y) / 2 * host.clientHeight).toFixed(1)}px)`;
    }
    for (const s of slots.values()){
      if (s.delay > 0) s.delay -= dt;
      // leaving with nothing to play, or still here 2 s after its jump out: gone now
      if (s.leaving && (s.arrive || !s.model || !s.warp || s.warp.dir !== "out" || T > s.warp.t0 + 2)){ finish(s); continue; }
      if (s.arrive){ s.group.visible = false; s.el.style.display = "none";            // waiting for its turn, or its model
        if (s.model && !(s.delay > 0)){ s.arrive = false; s.group.visible = true; startWarp(s, "in"); } else continue; }
      s.pos.lerp(s.target, s.warp || (drag && drag.id === (s.d.squad || "")) ? 1 : ease); s.group.position.copy(s.pos);
      s.mat.uniforms.uTime.value = T;
      if (s.model) s.model.position.set(0, s.model.userData.foot ? .02 : s.r * .3 + .25 + Math.sin(T * 1.3 + s.pos.x) * .05, 0);
      if (s.model){
        const hy = s.model.position.y / (s.r * .82);        // in the base's scale
        s.base.beam.visible = !s.model.userData.foot && !reduce; s.base.beam.scale.y = Math.max(.01, hy - .1); s.base.beam.position.y = (hy - .1) / 2;
        s.base.beam.material.opacity = .05 + .03 * Math.sin(T * 7 + s.pos.x * 3) + (Math.random() < .02 ? .05 : 0);
        s.base.ticks.rotation.y = T * (s.d.leader ? .35 : .2) * (s.pos.x > 0 ? 1 : -1);
        s.model.rotation.y = (s.model.userData.yaw || 0) + Math.sin(T * .35 + s.pos.z) * .12;              // a slow sway, like a hologram on its stand
        const col = bgCol(s.d); s.flash = false;
        if (s.hitT && T - s.hitT < .45){ s.flash = true; const f = Math.floor((T - s.hitT) * 22) % 2; s.mat.uniforms.uColor.value.set(f ? 0xffffff : 0xff4d5e); s.model.position.x += (Math.random() - .5) * .08; }
        else if (s.jumpT && T - s.jumpT < .5){ s.flash = true; s.mat.uniforms.uColor.value.set(0xffffff).lerp(new THREE.Color(col), (T - s.jumpT) / .5); }
        else if (!s.warp){ s.mat.uniforms.uColor.value.set(col);
          // not where you are (Party, Squad, Custom views): washed out, slowly brightening and dimming (~3.5 s a breath)
          if (s.d.away){ const c = s.mat.uniforms.uColor.value, hsl = {}; c.getHSL(hsl); c.setHSL(hsl.h, hsl.s * .25, hsl.l);
            c.multiplyScalar(reduce ? .55 : .35 + .4 * (.5 + .5 * Math.sin(T * 1.8 + s.pos.x))); } }
        if (s.shT && T - s.shT < .6){ if (!s.bubble){ s.bubble = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), bubbleMat()); s.group.add(s.bubble); }
          const e = (T - s.shT) / .6; s.bubble.visible = true; s.bubble.position.y = s.model.position.y; s.bubble.scale.setScalar(s.r * (1.05 + e * .25)); s.bubble.material.uniforms.uA.value = .9 * (1 - e);
          s.base.segs.forEach(m => { m.material.opacity = Math.min(1, m.material.opacity + .4 * (1 - e)); }); }
        else if (s.bubble) s.bubble.visible = false;
      }
      if (s.d.state === "crit") s.base.floor.material.opacity = .25 + .35 * (.5 + .5 * Math.sin(T * 6));
      else if (s.d.away) s.base.floor.material.opacity = reduce ? .12 : .08 + .1 * (.5 + .5 * Math.sin(T * 1.8 + s.pos.x));
      else s.base.floor.material.opacity = .35;
      let show = 1;
      if (s.warp && s.model && T >= s.warp.t0 - (s.warp.dir === "in" ? 9 : 0)){
        const k = T - s.warp.t0, col = bgCol(s.d);
        if (s.warp.dir === "in"){
          // nothing until the streaks land (0.42 s), then the ship snaps in from a long thin smear, white-hot, settling to its colour
          const e = Math.max(0, (k - .42) / .5);
          s.model.visible = k >= .42; s.base.g.visible = k >= .42;
          s.model.scale.setScalar((s.model.userData.s0 ||= s.model.scale.x) * Math.min(1, .2 + .8 * e));
          s.model.position.addScaledVector(s.wdir, -Math.max(0, 1 - e) * 3);
          s.mat.uniforms.uColor.value.set(0xffffff).lerp(new THREE.Color(col), Math.min(1, e));
          s.base.g.scale.setScalar(s.r * .82 * Math.min(1, e * 1.4));
          show = Math.min(1, Math.max(0, (k - .6) / .4));
          if (e >= 1){ s.model.scale.setScalar(s.model.userData.s0); s.base.g.scale.setScalar(s.r * .82); s.warp = null; }
        } else {
          // white flash, then it shoots off along the streaks and the base folds away
          const e = Math.min(1, k / .55);
          s.mat.uniforms.uColor.value.set(col).lerp(new THREE.Color(0xffffff), Math.min(1, k * 4));
          s.model.position.addScaledVector(s.wdir, e * e * 30);
          s.model.scale.setScalar((s.model.userData.s0 ||= s.model.scale.x) * (1 - e * .8));
          s.base.g.scale.setScalar(s.r * .82 * (1 - e)); show = 1 - Math.min(1, k * 3);
          if (k > .7){ finish(s); continue; }
        }
      }
      v.copy(s.pos).setY((s.model ? s.model.position.y : .5) + (s.model?.userData.foot ? (s.model.userData.h || .9) + .06 : s.r * .55 + .25)).project(camera);
      const vis = v.z < 1 && Math.abs(v.x) < 1.15 && Math.abs(v.y) < 1.15 && show > 0.01;
      s.el.style.display = vis ? "" : "none"; s.el.style.opacity = show;
      if (vis) tagAt.push({s, x: (v.x + 1) / 2 * host.clientWidth, y: (1 - v.y) / 2 * host.clientHeight});
    }
    /* name tags that would sit on each other (ships close together, a small window) stack upwards instead */
    tagAt.sort((a, b) => a.x - b.x);
    for (let i = 0; i < tagAt.length; i++){ const a = tagAt[i], w = a.s.el._w ||= a.s.el.offsetWidth || 70; let lift = 0;
      for (let j = 0; j < i; j++){ const b = tagAt[j]; if (Math.abs(a.x - b.x) < (w + b.s.el._w) / 2 + 4 && Math.abs(a.y - (b.y - b.lift)) < 26) lift = Math.max(lift, b.lift + 26 - (b.y - a.y)); }
      a.lift = Math.max(0, lift); a.s.el._dy = (a.s.el._dy || 0) + (a.lift - (a.s.el._dy || 0)) * .2;
      a.s.el.style.transform = `translate(${a.x.toFixed(1)}px,${(a.y - a.s.el._dy).toFixed(1)}px)`; }
    tagAt.length = 0;
    // effects
    for (let i = live.length - 1; i >= 0; i--){
      const x = live[i], k = T - x.t0 - (x.delay || 0);
      if (x.kind === "streak"){
        x.line.visible = k >= 0; if (k < 0) continue;
        const pos = x.line.geometry.attributes.position.array, dur = .5;
        x.offs.forEach(([a, b, lag, len], n) => {
          const kk = Math.max(0, Math.min(1, (k - lag * .3) / dur));
          // in: heads race from far away to the arrival point, tails following; out: they race away from it
          const head = x.out ? 40 * kk * kk : -26 * (1 - kk), L = len * (x.out ? Math.min(1, kk * 3) : (1 - kk * .85));
          const P = x.at.clone().addScaledVector(x.side, a).addScaledVector(x.up, b).addScaledVector(x.dir, x.out ? head : head);
          const Q = P.clone().addScaledVector(x.dir, x.out ? -L : -L);
          pos.set([P.x, P.y, P.z, Q.x, Q.y, Q.z], n * 6);
        });
        x.line.geometry.attributes.position.needsUpdate = true; x.line.material.opacity = .95 * Math.max(0, 1 - Math.max(0, k - .45) / .35);
        if (k > .9){ x.line.removeFromParent(); x.line.geometry.dispose(); x.line.material.dispose(); live.splice(i, 1); }
      } else if (x.kind === "dome"){
        // out: the dots rise into a dome, hold and shimmer while the ships leave, then burst outward and fade; in: the reverse
        const D = 2.6, e = Math.min(1, k / D), A = x.pts.geometry.attributes.position;
        const rise = x.out ? Math.min(1, k / .6) : 1 - Math.min(1, Math.max(0, k - 1.7) / .8), spread = x.out ? 1 + Math.max(0, k - 1.8) * .9 : 1 + Math.max(0, .8 - k) * 1.1;
        x.dirs.forEach(([a, b, c2, ph], i) => { const r = x.R * spread * (.92 + .08 * Math.sin(T * 3 + ph * 20)), h = b * rise;
          A.setXYZ(i, x.c.x + a * r, h * r * .75 + .05, x.c.z + c2 * r); });
        A.needsUpdate = true;
        x.pts.material.opacity = .9 * Math.min(1, k * 2.5) * (x.out ? (1 - Math.max(0, k - 1.9) / .7) : (1 - Math.max(0, k - 2.0) / .6));
        x.rings.forEach(({m, k: rk}, i) => { const q = Math.min(1, Math.max(0, k - i * .25) / 1.8); m.scale.setScalar(x.R * (x.out ? .4 + rk * q : rk * (1.4 - .4 * q))); m.material.opacity = .75 * Math.sin(Math.PI * q); });
        if (e >= 1){ x.pts.removeFromParent(); x.pts.geometry.dispose(); x.pts.material.dispose(); x.rings.forEach(({m}) => { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); }); live.splice(i, 1); }
      } else if (x.kind === "sparks"){
        const A = x.pts.geometry.attributes.position;
        x.vel.forEach((v, n) => { v.y -= dt * 6; A.setXYZ(n, A.getX(n) + v.x * dt, Math.max(.02, A.getY(n) + v.y * dt), A.getZ(n) + v.z * dt); });
        A.needsUpdate = true; x.pts.material.opacity = Math.max(0, 1 - k / .8);
        if (k > .8){ x.pts.removeFromParent(); x.pts.geometry.dispose(); x.pts.material.dispose(); live.splice(i, 1); }
      } else if (x.kind === "shock"){
        if (k < 0){ x.m.visible = false; continue; } x.m.visible = true;
        const e = Math.min(1, k / .8); x.m.scale.setScalar(.5 + e * (x.big || 5)); x.m.material.opacity = .8 * (1 - e);
        if (e >= 1){ x.m.removeFromParent(); x.m.geometry.dispose(); x.m.material.dispose(); live.splice(i, 1); }
      }
    }
    if (sel){ const s = slots.get(sel); if (s){ v.copy(s.pos).setY(s.r * .6).project(camera); const X = (v.x + 1) / 2 * host.clientWidth, Y = (1 - v.y) / 2 * host.clientHeight;
      cardEl.style.transform = `translate(${Math.max(8, X - s.r * 90 - 250).toFixed(0)}px,${Math.max(8, Y - 110).toFixed(0)}px)`; } }
    renderer.render(scene, camera); })();
  renderer.domElement.addEventListener("pointerdown", () => { userMoved = true; camGoal = null; });
  renderer.domElement.addEventListener("wheel", () => { userMoved = true; camGoal = null; }, {passive: true});
  /* click a ship (its body or its base, with some room: a thin hologram is hard to hit on its own triangles), or drag a squad's
     plate (or its name) to move the squad (KinaImma 12-20). Empty space still turns the view. */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), gp = new THREE.Vector3(), sph = new THREE.Sphere();
  const aim = e => { const r = renderer.domElement.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(ndc, camera); };
  const onGround = () => ray.ray.intersectPlane(ground, gp) ? gp.clone() : null;
  function shipAt(){
    let best = null, bd = Infinity; const g = onGround();
    for (const s of slots.values()){ if (s.leaving || s.arrive || !s.group.visible) continue;
      const m = s.model, foot = m?.userData.foot, h = m ? m.position.y : .5;
      sph.center.copy(s.pos).setY(foot ? h + (m.userData.h || .9) / 2 : h); sph.radius = foot ? .5 : s.r * .75;
      const hit = ray.ray.intersectSphere(sph, new THREE.Vector3()); let d = hit ? hit.distanceTo(ray.ray.origin) : Infinity;
      if (g && Math.hypot(g.x - s.pos.x, g.z - s.pos.z) < s.r * 1.05) d = Math.min(d, g.distanceTo(ray.ray.origin));
      if (d < bd){ bd = d; best = s; } }
    return best;
  }
  function plateAt(){ const g = onGround(); if (!g) return null;
    for (const p of plates.values()) if (!p.gone && Math.abs(g.x - p.pos.x) <= p.w / 2 && Math.abs(g.z - p.pos.z) <= p.d / 2) return p.id;
    return null; }
  let down = null; const off = new AbortController(); undo(() => off.abort());
  function startDrag(e, id){
    aim(e); const g = onGround(), p = plates.get(id); if (!g || !p) return;
    drag = {id, from: g, at: [p.target.x, p.target.z], moved: false, x: e.clientX, y: e.clientY, pid: e.pointerId};
    controls.enabled = false; e.preventDefault();
  }
  // capture on the host: before the orbit controls see the press
  host.addEventListener("pointerdown", e => {
    if (e.target !== renderer.domElement || e.button !== 0) return;
    down = [e.clientX, e.clientY]; aim(e);
    const id = !sel && plateAt(); if (id != null && id !== false) startDrag(e, id);
  }, {capture: true, signal: off.signal});     // with the viewer: the Fleet page reuses its host (stress test 12-20)
  /* a drag ends where the press does, even when that's outside the window or the browser takes the pointer over
     (pointercancel), or the plate stayed stuck to the mouse (stress test 12-20) */
  function endDrag(){
    const d = drag; drag = null; controls.enabled = true; host.classList.remove("bg-dragging");
    if (d?.moved){ opts.onLayout?.({...pins}); down = null; }
    return d;
  }
  window.addEventListener("pointermove", e => {
    if (drag && !e.buttons){ endDrag(); return; }          // released somewhere we never heard about
    if (drag){
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      if (!drag.moved){ drag.moved = true; userMoved = true; camGoal = null; host.classList.add("bg-dragging"); }
      aim(e); const g = onGround(); if (!g) return;
      pins[drag.id] = [+(drag.at[0] + g.x - drag.from.x).toFixed(2), +(drag.at[1] + g.z - drag.from.z).toFixed(2)]; layout(); return;
    }
    if (e.target !== renderer.domElement || e.buttons) return;
    aim(e); renderer.domElement.style.cursor = shipAt() ? "pointer" : !sel && plateAt() != null ? "grab" : "";
  }, {signal: off.signal});
  window.addEventListener("pointercancel", () => { endDrag(); down = null; }, {signal: off.signal});
  window.addEventListener("pointerup", e => {
    const d = endDrag();
    if (d?.moved) return;
    if (!down || e.target !== renderer.domElement || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4){ down = null; return; }
    down = null; aim(e); const s = shipAt(); if (s) pick(s.key);
  }, {signal: off.signal});
  // for tests: where each ship and plate is on screen
  const scr = p => { v.copy(p).project(camera); return [Math.round((v.x + 1) / 2 * host.clientWidth), Math.round((1 - v.y) / 2 * host.clientHeight)]; };
  const info = () => ({slots: [...slots.values()].map(s => ({key: s.key, at: scr(s.pos.clone().setY(s.model ? s.model.position.y + (s.model.userData.foot ? .5 : 0) : .5))})),
    plates: [...plates.values()].filter(p => !p.gone).map(p => ({id: p.id, at: scr(p.pos), w: p.w, d: p.d}))});
  return host._bv = {setGroup, pick, wholeGroup, home: wholeGroup, info, setReduce(x){ reduce = !!x; }, get selected(){ return sel; },
    // (stress test 12-20) the context itself is given back, and the orbit controls' key listener on the page goes too:
    // after ~16 Fleet visits the browser was dropping the oldest contexts, shared ones included
    dispose(){ alive = false; LIVE.delete(scene); ro.disconnect(); off.abort(); controls.dispose(); closeRenderer(renderer); layer.remove(); backEl.remove(); resetEl.remove();
      if (host._bv === this) delete host._bv; }};
}

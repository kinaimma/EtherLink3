/* Mesh decoding off the main thread (2.4.0 fix, KinaImma 2026-12-03: the whole app froze while a big model loaded).
   Fetches one /api/m3d mesh, decodes EM3D / EM3C / EM3M (meshoptimizer), dequantizes positions, turns the half-float UVs
   into floats and computes smooth vertex normals exactly as three.js computeVertexNormals does (area-weighted face normals),
   then hands the arrays back without copying (transferables). */
import {MeshoptDecoder} from "./meshopt_decoder.module.js";

const H2F = new Float32Array(65536);
for (let h = 0; h < 65536; h++){
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
  H2F[h] = e === 0 ? s * Math.pow(2, -14) * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * Math.pow(2, e - 15) * (1 + f / 1024);
}

/* a file cut short, of an unknown kind, or with indices past its vertices (a half-written cache file) throws: the
   viewer treats it as missing instead of drawing garbage or reading past the end (stress test 12-20) */
async function parse(buf){
  const bad = () => { throw new Error("damaged mesh file"); };
  if (buf.byteLength < 36) bad();
  const dv = new DataView(buf), tag = dv.getUint32(0, true), nv = dv.getUint32(4, true), ni = dv.getUint32(8, true);
  const lo = [0, 1, 2].map(i => dv.getFloat32(12 + i * 4, true)), hi = [0, 1, 2].map(i => dv.getFloat32(24 + i * 4, true));
  const checked = ix => { for (let i = 0; i < ix.length; i++) if (ix[i] >= nv) bad(); return ix; };
  let q, uvh, col = null, idx;
  if (tag === 0x4d334d45){
    if (buf.byteLength < 48) bad();
    await MeshoptDecoder.ready;
    const flags = dv.getUint32(36, true), vl = dv.getUint32(40, true), il = dv.getUint32(44, true), hasCol = flags & 1, st = hasCol ? 16 : 12;
    if (48 + vl + il > buf.byteLength) bad();
    const vb = new Uint8Array(nv * st), ix = new Uint32Array(ni);
    if (nv) MeshoptDecoder.decodeVertexBuffer(vb, nv, st, new Uint8Array(buf, 48, vl));
    if (ni) MeshoptDecoder.decodeIndexBuffer(new Uint8Array(ix.buffer), ni, 4, new Uint8Array(buf, 48 + vl, il));
    checked(ix);
    const v16 = new Int16Array(vb.buffer), u16 = new Uint16Array(vb.buffer), h = st / 2;
    q = new Int16Array(nv * 3); uvh = new Uint16Array(nv * 2); if (hasCol) col = new Uint8Array(nv * 4);
    for (let i = 0; i < nv; i++){
      const b = i * h; q[i * 3] = v16[b]; q[i * 3 + 1] = v16[b + 1]; q[i * 3 + 2] = v16[b + 2]; uvh[i * 2] = u16[b + 4]; uvh[i * 2 + 1] = u16[b + 5];
      if (col){ const c = i * st + 12; col[i * 4] = vb[c]; col[i * 4 + 1] = vb[c + 1]; col[i * 4 + 2] = vb[c + 2]; col[i * 4 + 3] = vb[c + 3]; }
    }
    idx = nv < 65536 ? Uint16Array.from(ix) : ix;
  } else {
    if (tag !== 0x44334d45 && tag !== 0x43334d45) bad();
    if (36 + nv * (tag === 0x43334d45 ? 14 : 10) + ni * (nv < 65536 ? 2 : 4) > buf.byteLength) bad();
    let o = 36; q = new Int16Array(buf.slice(o, o + nv * 6)); o += nv * 6;
    uvh = new Uint16Array(buf.slice(o, o + nv * 4)); o += nv * 4;
    if (tag === 0x43334d45){ col = new Uint8Array(buf.slice(o, o + nv * 4)); o += nv * 4; }
    idx = checked(nv < 65536 ? new Uint16Array(buf.slice(o, o + ni * 2)) : new Uint32Array(buf.slice(o, o + ni * 4)));
  }
  const pos = new Float32Array(nv * 3);
  for (let i = 0; i < nv * 3; i++){ const a = i % 3; pos[i] = (q[i] + 32768) / 65535 * (hi[a] - lo[a]) + lo[a]; }
  const uv = new Float32Array(nv * 2); for (let i = 0; i < nv * 2; i++) uv[i] = H2F[uvh[i]];
  const nrm = new Float32Array(nv * 3);
  for (let t = 0; t + 2 < idx.length; t += 3){
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const cbx = pos[c] - pos[b], cby = pos[c + 1] - pos[b + 1], cbz = pos[c + 2] - pos[b + 2];
    const abx = pos[a] - pos[b], aby = pos[a + 1] - pos[b + 1], abz = pos[a + 2] - pos[b + 2];
    const nx = cby * abz - cbz * aby, ny = cbz * abx - cbx * abz, nz = cbx * aby - cby * abx;
    nrm[a] += nx; nrm[a + 1] += ny; nrm[a + 2] += nz; nrm[b] += nx; nrm[b + 1] += ny; nrm[b + 2] += nz; nrm[c] += nx; nrm[c + 1] += ny; nrm[c + 2] += nz;
  }
  for (let i = 0; i < nv * 3; i += 3){ const l = Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) || 1; nrm[i] /= l; nrm[i + 1] /= l; nrm[i + 2] /= l; }
  return {pos, uv, nrm, col, idx};
}

/* edges(pos, idx, deg): the hologram's outline, as three.js EdgesGeometry draws it (an edge where its two faces meet at more
   than deg degrees, or that has only one face; positions matched at 4 decimals), returned as line-segment positions.
   Done here so a big hull doesn't stall the app for a few hundred ms (KinaImma 2026-12-04: Interlink froze loading a Hornet). */
function edges(pos, idx, deg){
  const thr = Math.cos(deg * Math.PI / 180), P = 1e4, data = new Map(), out = [];
  const hv = i => `${Math.round(pos[i * 3] * P)},${Math.round(pos[i * 3 + 1] * P)},${Math.round(pos[i * 3 + 2] * P)}`;
  const tri = [0, 0, 0], hs = ["", "", ""];
  const push = (a, b) => out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
  for (let t = 0; t + 2 < idx.length; t += 3){
    tri[0] = idx[t]; tri[1] = idx[t + 1]; tri[2] = idx[t + 2];
    const a = tri[0] * 3, b = tri[1] * 3, c = tri[2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    hs[0] = hv(tri[0]); hs[1] = hv(tri[1]); hs[2] = hv(tri[2]);
    if (hs[0] === hs[1] || hs[1] === hs[2] || hs[2] === hs[0]) continue;   // degenerate
    for (let j = 0; j < 3; j++){
      const k = (j + 1) % 3, h = hs[j] + "_" + hs[k], r = hs[k] + "_" + hs[j], o = data.get(r);
      if (o){ if (nx * o.nx + ny * o.ny + nz * o.nz <= thr) push(tri[j], tri[k]); data.delete(r); }
      else if (!data.has(h)) data.set(h, {a: tri[j], b: tri[k], nx, ny, nz});
    }
  }
  for (const e of data.values()) push(e.a, e.b);
  return new Float32Array(out);
}

self.onmessage = async e => {
  if (e.data.edges){ const {id, pos, idx, deg} = e.data;
    try { const lines = edges(pos, idx, deg); self.postMessage({id, lines}, [lines.buffer]); }
    catch(err){ self.postMessage({id, err: String(err?.message || err)}); }
    return; }
  const {id, url, ms} = e.data;
  try {
    // a request that never answers gives up (stress test 12-20: the viewer waited for it forever)
    const r = await fetch(url, ms && typeof AbortSignal.timeout === "function" ? {signal: AbortSignal.timeout(ms)} : undefined); if (!r.ok) throw new Error("HTTP " + r.status);
    const m = await parse(await r.arrayBuffer());
    self.postMessage({id, ...m}, [m.pos.buffer, m.uv.buffer, m.nrm.buffer, m.idx.buffer, ...(m.col ? [m.col.buffer] : [])]);
  } catch(err){ self.postMessage({id, err: String(err?.message || err)}); }
};

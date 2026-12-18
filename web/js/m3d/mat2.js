/* Star Citizen character materials -> three.js (our own approximation, v2).
   LayerBlend_V2: 4 base layers, each = tint x normalised tiling detail, each with its own wear layer;
   blend map R/G/B lerps layers 2/3/4 over 1; wear map (dark = worn) mixes towards the wear layers;
   PaletteTint 1/2/3 takes the tint from the item's palette entry A/B/C; hal G = cavity AO; ddn = normal map.
   Modes: final (lit), albedo (unlit colour), id (flat colour per sub-material), blend (blend map). */
(() => {
const cache = {};
function tex(THREE, B, file, srgb, repeat){
  if (!file) return Promise.resolve(null);
  const key = file + (srgb ? "|s" : "") + (repeat ? "|r" : "");
  const url = window.M3D_TEX ? window.M3D_TEX(file) : `${B}/tex/${file}`;   // the app's viewer serves its own (WebP) copies
  const done = (t, res) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.flipY = false; t.anisotropy = 8;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    res(t);
  };
  /* pictures are decoded off the main thread (ImageBitmap), so a ship's hundreds of textures don't freeze the app (2.4.0 fix);
     the plain loader stays as the fallback */
  if (typeof createImageBitmap === "function" && THREE.ImageBitmapLoader)
    return cache[key] ||= new Promise(res => { const L = new THREE.ImageBitmapLoader(); L.setOptions({imageOrientation: "none", premultiplyAlpha: "none", colorSpaceConversion: "none"});
      L.load(url, bmp => { const t = new THREE.Texture(bmp); t.needsUpdate = true; done(t, res); }, undefined, () => res(null)); });
  return cache[key] ||= new Promise(res => new THREE.TextureLoader().load(url, t => done(t, res), undefined, () => res(null)));
}
const v3 = s => (s || "1,1,1").split(",").map(Number);
const lin = c => c.map(x => Math.pow(x / 255, 2.2));
const png = (m, s) => m.textures?.[s]?.png || null;
const PAL = Q => new URLSearchParams(location.search).get(Q);

window.makeMat2 = async (it, index, ctx) => {
  const {THREE, B, MODE, means} = ctx;
  const m = it.materials[index];
  const side = THREE.DoubleSide;
  if (MODE === "clay") return new THREE.MeshStandardMaterial({color: 0xb4b0a6, roughness: .8, metalness: 0, side});
  if (MODE === "dq"){                                   // decal debug: sheet colour where vertex G is high, grey elsewhere
    const d = m && /DECALS/.test(m.gen) ? await tex(THREE, B, png(m, "TexSlot9"), true) : null;
    return new THREE.ShaderMaterial({side, uniforms: {t: {value: d}, has: {value: d ? 1 : 0}},
      vertexShader: "attribute vec4 color; varying vec4 vc; varying vec2 vu; void main(){ vc = color; vu = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "uniform sampler2D t; uniform float has; varying vec4 vc; varying vec2 vu; void main(){ vec4 d = has > 0.5 ? texture2D(t, vu) : vec4(0); float m = step(0.08, vc.g); gl_FragColor = vec4(mix(vec3(0.25), d.rgb, d.a * m) + vec3(0.0, 0.0, 0.25 * m * (1.0 - d.a)), 1.0); }"});
  }
  if (MODE === "vc"){                                   // vertex colour debug: ch = r|g|b|a|rgb
    const ch = PAL("ch") || "rgb";
    return new THREE.ShaderMaterial({side, vertexShader: "attribute vec4 color; varying vec4 vc; void main(){ vc = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying vec4 vc; void main(){ gl_FragColor = vec4(" + (ch === "rgb" ? "vc.rgb" : "vec3(vc." + ch + ")") + ", 1.0); }"});
  }
  if (MODE === "id"){
    const c = new THREE.Color().setHSL((index * 0.618) % 1, 0.65, 0.55);
    return new THREE.MeshBasicMaterial({color: c, side});
  }
  if (!m) return new THREE.MeshStandardMaterial({color: 0x777777, roughness: .8, side});
  const unlit = MODE === "albedo" || MODE === "blend" || MODE === "layer";
  const pal = it.palette;

  if (/^VFX/.test(m.shader || "")){   // force fields (cargo bay air shields, Railen, Hull C…): a faint shimmer in their own colour, not a grey slab
    const D = v3(m.diffuse || "0.3,0.5,1");
    return new THREE.MeshBasicMaterial({color: new THREE.Color(...D), transparent: true, opacity: Math.min(.12, Math.max(.05, (+m.opacity || .02) * 3)),
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide});
  }
  if (m.shader === "GlassPBR"){
    const g = pal ? new THREE.Color(...lin(pal.glass)) : new THREE.Color(1, 1, 1);
    // Clothing lenses (glasses, goggles, masks): the .mtl Diffuse is the lens tint, EMISSIVE_MAP lenses glow, THIN_FILM is a
    // mirror coating (game data, 2026-11-25). Armour visors keep the original look so their renders stay unchanged.
    if (/^Char_(Clothing|Accessory)/.test(it.type || "")){
      // Darker tints are denser (a 0.03 lens is a sunglass), pale tints only wash the face behind; the .mtl Opacity thins it further.
      const D = v3(m.diffuse), E = m.emissive ? v3(m.emissive) : [0, 0, 0], lum = 0.3 * D[0] + 0.59 * D[1] + 0.11 * D[2];
      const op = (0.3 + 0.45 * (1 - Math.min(1, lum))) * Math.pow(Math.min(1, +(m.opacity ?? 1)), 3);
      const mat = new THREE.MeshPhysicalMaterial({color: new THREE.Color(...D).multiply(g), transparent: true, opacity: op,
        roughness: .04, metalness: 0, side, depthWrite: false, envMapIntensity: 1.6});
      if (/THIN_FILM/.test(m.gen || "")){ mat.iridescence = 1; mat.iridescenceIOR = 1.8; mat.iridescenceThicknessRange = [250, 420]; }
      if (/EMISSIVE_MAP/.test(m.gen || "") && +m.glow > 0 && E[0] + E[1] + E[2] > 0.01){
        const em = await tex(THREE, B, png(m, "TexSlot9"), true);
        if (em){ mat.emissive = new THREE.Color(...E); mat.emissiveMap = em; mat.emissiveIntensity = unlit ? 1 : 1.4; mat.opacity = Math.max(mat.opacity, .8); mat.color = new THREE.Color(0.02, 0.025, 0.03); }
      }
      return mat;
    }
    return new THREE.MeshPhysicalMaterial({color: new THREE.Color(0.02, 0.025, 0.03).multiply(g), roughness: .04, metalness: 0, transparent: true, opacity: .42, side, depthWrite: false, envMapIntensity: 1.6});
  }
  // Illum only glows when the .mtl gives it a Glow amount (game data, 2026-11-25). Without one it is an ordinary
  // surface: visors (Diffuse 0, coloured Specular = reflective metal), bone/plate pieces with TexSlot1/2 maps.
  if (m.shader === "Illum" && "glow" in m && !(+m.glow > 0)){
    const D = v3(m.diffuse), S = v3(m.specular || "0,0,0"), rough = 1 - (+m.shininess || 10) / 255, op = +(m.opacity ?? 1);
    const metal = D[0] + D[1] + D[2] < 0.05 && Math.max(...S) > 0.2;
    const mat = new THREE.MeshStandardMaterial({color: new THREE.Color(...(metal ? S : D)), metalness: metal ? 1 : 0, roughness: rough, side,
      transparent: op < 0.9, opacity: op < 0.9 ? op : 1});
    if (!metal){ const map = await tex(THREE, B, png(m, "TexSlot1"), true); if (map) mat.map = map; }
    const n = await tex(THREE, B, png(m, "TexSlot2"), false); if (n){ mat.normalMap = n; mat.normalScale = new THREE.Vector2(1, -1); }
    return mat;
  }
  if (m.shader === "Illum" || m.shader === "Monitor"){   // Monitor: helmet light strips, emissive in their Diffuse colour
    const E = m.emissive ? v3(m.emissive) : [0, 0, 0];
    const d = new THREE.Color(...(E[0] + E[1] + E[2] > 0.01 ? E : v3(m.diffuse)));
    const glow = d.r + d.g + d.b < 0.05 ? new THREE.Color(0.35, 0.75, 1) : d;
    const map = await tex(THREE, B, png(m, "TexSlot1"), true);
    return new THREE.MeshStandardMaterial({color: 0x0c0f12, emissive: glow, emissiveMap: map, emissiveIntensity: unlit ? 1 : 1.3, roughness: .4, side});
  }
  if (m.shader === "Eye" && /OVERLAY/.test(m.gen || "")){      // eye overlay shells: wet shine = faint clear coat; AO and caruncle blends are hidden
    if (/EYE_SPECULAR_OVERLAY/.test(m.gen)) return new THREE.MeshStandardMaterial({color: 0xffffff, transparent: true, opacity: 0.06, roughness: 0.04, metalness: 0, depthWrite: false, side});
    return new THREE.MeshBasicMaterial({visible: false});
  }
  if (m.shader === "Eye"){
    return new THREE.MeshStandardMaterial({map: await tex(THREE, B, png(m, "TexSlot1"), true), roughness: .15, side});
  }
  if (m.shader === "HumanSkin_V2"){
    const map = await tex(THREE, B, png(m, "TexSlot1"), true);
    if (unlit) return new THREE.MeshBasicMaterial({map, side});
    const mat = new THREE.MeshStandardMaterial({map, roughness: .55, metalness: 0, side});
    const n = await tex(THREE, B, png(m, "TexSlot2"), false);
    if (n){ mat.normalMap = n; mat.normalScale = new THREE.Vector2(1, -1); }
    return mat;
  }
  if (m.shader === "UIMesh"){   // holographic UI meshes (e.g. Azrael skull): additive glow in Diffuse at the mtl Opacity
    const D = v3(m.diffuse), op = +(m.opacity ?? 1);
    if (D[0] + D[1] + D[2] < 0.01) return new THREE.MeshBasicMaterial({visible: false});
    return new THREE.MeshBasicMaterial({color: new THREE.Color(...D), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide});
  }
  if (m.shader === "MeshDecal" || m.shader === "NoDraw" || m.shader === "UIPlane"){   // NoDraw: hidden proxy geometry; MeshDecal: decal geometry: decals are skipped (KinaImma, 2026-11-24); UIPlane: an in-game screen the game draws its HUD into (multi-tool heads): nothing to show here
    return new THREE.MeshBasicMaterial({visible: false});
  }
  if (m.shader === "HairPBR"){   // hair cards (feathers, fur): colour from the shader's own params, opacity map as cut-out
    const P = m.params || {};
    const base = v3(P.BaseTintColor || "0.5,0.5,0.5").map(x => x * (1 - (+P.BaseMelanin || 0)));
    const dye = v3(P.DyeColor || "0,0,0"), k = +P.DyeAmount || 0;
    const col = base.map((x, i) => x * (1 - k) + dye[i] * k);
    const alphaMap = await tex(THREE, B, png(m, "TexSlot1"), false);
    return new THREE.MeshStandardMaterial({color: new THREE.Color(...col), alphaMap, alphaTest: .5, transparent: false, roughness: 1 - (+P.Smoothness || .5) * .6, metalness: 0, side: THREE.DoubleSide});
  }
  if (ctx.vehicle && (m.shader === "HardSurface" || m.shader === "Illum")){   // vehicle surfaces only (ships pass ctx.vehicle); armour and clothing keep their own rules below
    if (/^internal_/.test(m.name || "")) return new THREE.MeshBasicMaterial({visible: false});   // damage internals
    const P = m.params || {}, wearAmt = +(it.wear ?? 0.3);
    if (m.shader === "Illum"){
      const D = v3(m.diffuse), map = await tex(THREE, B, png(m, "TexSlot1"), true, true);
      const nrm = await tex(THREE, B, png(m, "TexSlot2"), false, true);
      const glow = +(m.glow || 0), E = v3(m.emissive || "0,0,0");
      const mat = new THREE.MeshStandardMaterial({color: new THREE.Color(...D), map, normalMap: nrm, roughness: 1 - Math.min(1, (+m.shininess || 128) / 255) * .85,
        metalness: .2, side, transparent: !!m.alphatest, alphaTest: m.alphatest ? +m.alphatest : 0});
      if (glow > 0){ mat.emissive = new THREE.Color(...D).multiply(new THREE.Color(...E)); mat.emissiveMap = map; mat.emissiveIntensity = glow * 8; }
      return mat;
    }
    const L = n => (m.layers || []).find(l => l.Name === n);
    const pri = L("Primary") || {TintColor: m.diffuse, GlossMult: "0.5"}, wr = L("Wear") || pri;
    const tintOf = l => { const p = +(l.PaletteTint || 0), e = pal && pal["entry" + "ABC"[p - 1]];
      const tc = v3(l.TintColor || "1,1,1"); return p > 0 && e ? lin(e.tint).map((x, i) => x * tc[i]) : tc; };
    const glossOf = l => { const p = +(l.PaletteTint || 0), e = pal && pal["entry" + "ABC"[p - 1]];
      return Math.min(1, (p > 0 && e ? e.gloss / 255 : (+m.shininess || 128) / 255) * +(l.GlossMult || 1)); };
    const [d0, d1, n0] = await Promise.all([tex(THREE, B, pri.diff, true, true), tex(THREE, B, wr.diff, true, true), tex(THREE, B, pri.ddna, false, true)]);
    const k0 = pri.diff && means?.[pri.diff] ? 1 / means[pri.diff] : 1, k1 = wr.diff && means?.[wr.diff] ? 1 / means[wr.diff] : 1;
    const metal = /metal/.test(m.name || "") ? .85 : .05;
    const mat = new THREE.MeshStandardMaterial({color: 0xffffff, normalMap: n0, roughness: 1 - glossOf(pri) * .9, metalness: metal, side});
    mat.normalScale.set(.6, .6); mat.defines = {USE_UV: ""};
    const U = {d0: {value: d0}, d1: {value: d1}, h0: {value: d0 ? 1 : 0}, h1: {value: d1 ? 1 : 0}, k0: {value: k0}, k1: {value: k1},
      t0: {value: new THREE.Color(...tintOf(pri))}, t1: {value: new THREE.Color(...tintOf(wr))}, tl0: {value: +(pri.UVTiling || 1)}, tl1: {value: +(wr.UVTiling || 1)},
      wa: {value: /WEAR_LAYER/.test(m.gen || "") ? wearAmt * .5 : 0}, r1: {value: 1 - glossOf(wr) * .9}, wch: {value: +(PAL("wch") || 0)}};
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, U);
      sh.vertexShader = "attribute vec4 color; varying vec4 vC; varying vec2 vU2;\n" + sh.vertexShader.replace("#include <uv_vertex>", "#include <uv_vertex>\n vC = color; vU2 = uv;");
      sh.fragmentShader = "uniform sampler2D d0, d1; uniform float h0, h1, k0, k1, tl0, tl1, wa, r1, wch; uniform vec3 t0, t1; varying vec4 vC; varying vec2 vU2; float wk;\n" + sh.fragmentShader
        .replace("#include <map_fragment>", `
          vec3 c0 = t0 * (h0 > .5 ? min(texture2D(d0, vU2 * tl0).rgb * k0, vec3(1.6)) : vec3(1));
          vec3 c1 = t1 * (h1 > .5 ? min(texture2D(d1, vU2 * tl1).rgb * k1, vec3(1.6)) : vec3(1));
          float wv = wch < .5 ? vC.r : wch < 1.5 ? vC.g : wch < 2.5 ? vC.b : vC.a;
          wk = clamp((wv - (1.0 - wa)) / max(wa, .01), 0., 1.) * step(.001, wa);
          diffuseColor.rgb *= mix(c0, c1, wk);`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, r1, wk);");
    };
    return mat;
  }
  if (m.shader !== "LayerBlend_V2"){
    console.warn("shader not handled:", m.shader, m.name);
    return new THREE.MeshStandardMaterial({color: 0x666a70, roughness: .7, side});
  }

  // ---- LayerBlend_V2 ----
  const layer = (prefix, i) => m.layers.find(l => l.Name === prefix + i);
  // a missing or empty base layer (no layer material) takes layer 3, else the next real one:
  // matches the Geist ASD in game (black plates from its polished layer 3, camo fabric from its camo layer 3)
  const real = l => l && (l.Path || l.diff);
  const raw = [1, 2, 3, 4].map(i => layer("BaseLayer", i));
  const base = raw.map((l, i) => real(l) ? l : (i === 0 && real(raw[2]) ? raw[2] : raw.slice(i + 1).find(real) || raw.find(real) || l));
  base[0] ||= base.find(Boolean) || {TintColor: "0.4,0.4,0.4", GlossMult: "0.5", UVTiling: "1"};
  for (let i = 1; i < 4; i++) base[i] ||= base[i - 1];
  const wear = [1, 2, 3, 4].map(i => layer("WearLayer", i) || base[i - 1]);
  const palMode = PAL("pal") || "replace";
  const tint = l => {
    const p = +(l.PaletteTint || 0), t = v3(l.TintColor);
    if (p > 0 && pal){
      // PaletteTint 1/2/3 = palette entry A/B/C (checked on Sabine Red Festival and Ultimatum against in-game pictures)
      const order = PAL("palorder") || "ABC";
      const e = lin(pal["entry" + order[p - 1]].tint);
      return palMode === "mul" ? e.map((x, k) => x * t[k]) : e;
    }
    return t;
  };
  const detail = async l => l?.diff ? tex(THREE, B, l.diff, true, true) : null;
  const norm = l => 1;                                  // layer diffuse used as stored (game value)
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); white.needsUpdate = true;
  const iridT = /IRIDESCENCE/.test(m.gen) ? await tex(THREE, B, png(m, "TexSlot5"), true) : null;
  const iridS = iridT ? Math.min(1.2, +(m.params.IridescenceStrength ?? 1)) : 0;
  const iridUV = [+(m.params.IridescenceThicknessU ?? 1), +(m.params.IridescenceThicknessV ?? 1)];
  const decal = /DECALS/.test(m.gen) && +(PAL("decals") ?? 0) ? await tex(THREE, B, png(m, "TexSlot9"), true) : null;
  const [blend, wearMap, hal, ddn] = await Promise.all([
    tex(THREE, B, png(m, "TexSlot12"), false), tex(THREE, B, png(m, "TexSlot11"), false),
    tex(THREE, B, png(m, "TexSlot13"), false), tex(THREE, B, png(m, "TexSlot3"), false)]);
  const dB = await Promise.all(base.map(detail));
  const glossTex = l => l?.ddna && l.ddna.includes("_ddna") ? tex(THREE, B, l.ddna.slice(0, -4) + "_gloss.png", false, true) : null;
  const gT = await Promise.all(base.map(glossTex));
  const V4 = a => new THREE.Vector4(...a);
  const V3a = arr => arr.map(x => new THREE.Vector3(...x));
  const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  // per layer: paint (TintMode 1) = tint x layer diffuse; metal (TintMode 2) = tinted reflection over a dark base
  const phys = l => {
    const t = tint(l), D = v3(l.Diffuse || "1,1,1"), S = v3(l.Specular || "0.04,0.04,0.04");
    const metal = l.TintMode === "2";
    // metal: reflection colour = tint x the layer's own specular colour (a black tint means "untinted")
    // iridescent materials (Sabine): the metal reflection is tinted by the gradient texture (TexSlot5)
    // IRIDESCENCE: the gradient (TexSlot5) colour becomes the metal's reflection colour, blended by IridescenceStrength
    const irS = metal && m.iridLin && /IRIDESCENCE/.test(m.gen) ? Math.min(1, +(m.params.IridescenceStrength ?? 1)) : 0;
    const ir = [1, 1, 1];
    // metal with a palette slot: reflection colour = that slot's specColor (Smolder red, Patina tan, Mire copper, Daybreaker gold),
    // checked against KinaImma's in-game Corbel pictures; metal without a slot: tint x the layer's own specular
    const p = +(l.PaletteTint || 0), order = PAL("palorder") || "ABC";
    const palSpec = metal && p > 0 && pal ? lin(pal["entry" + order[p - 1]].spec).map((x, k) => x * v3(l.TintColor)[k]) : null;
    // metal (TintMode 2), hue = tint / max(tint); tint 0 = layer Specular. Brightness: plain metals = layer Specular
    // (Inquisitor frames, belt, Black Steel); IRIDESCENCE metals = max(Specular, max(tint)) (Daybreaker white tint, Starchaser violet).
    const mx = Math.max(...t);
    const mrule = PAL("mrule") || (/IRIDESCENCE/.test(m.gen) ? "maxhue" : "hue");   // plain metals: hue; iridescent: maxhue
    const sMax = Math.max(...S);
    const metalCol = mx < 0.0005 ? S : mrule === "replace" ? t : mrule === "hue" ? t.map((x, k) => x / mx * S[k])
                   : t.map(x => x / mx * Math.max(sMax, mx));          // "maxhue" (default): hue from tint, brightness = max(reflectance, tint)
    let col = palSpec ? palSpec : metal ? metalCol : t.map((x, k) => x * D[k]);
    const pg = p > 0 && pal ? pal["entry" + order[p - 1]].gloss / 255 : 1;
    return {col, metal: metal ? 1 : 0, gloss: (+(l.Shininess || 255) / 255) * (+(l.GlossMult ?? 1)) * pg};
  };
  // Blend map = splat map (worked out from 4 Sabine variants vs in-game pictures): black = layer 4,
  // R/G/B blend in layers 1/2/3. The shader chain below is "base, then R, G, B", so reorder to [4,1,2,3].
  const ord = {splat: [3, 0, 1, 2], fwd: [0, 1, 2, 3], rev: [3, 2, 1, 0]}[PAL("blendorder") || "splat"];
  const re = a => ord.map(i => a[i]);
  base.splice(0, 4, ...re(base)); wear.splice(0, 4, ...re(wear)); dB.splice(0, 4, ...re(dB)); gT.splice(0, 4, ...re(gT));
  const PB = base.map(phys), PW = wear.map(phys);
  // Clothing: the item's own ddna alpha (TexSlot3) scales the layer gloss, so cotton reads matte (game data, 2026-11-25).
  // Armour keeps its validated look.
  const cloth = /^Char_(Clothing|Accessory)/.test(it.type || "");
  const bG = cloth && png(m, "TexSlot3") && /_ddna\.png$/.test(png(m, "TexSlot3")) ? await tex(THREE, B, png(m, "TexSlot3").slice(0, -4) + "_gloss.png", false) : null;
  const U = {
    tBG: {value: bG || white}, hasBG: {value: bG ? 1 : 0},
    tBlend: {value: blend || white}, tWear: {value: wearMap || white}, tHal: {value: hal || white},
    tB1: {value: dB[0] || white}, tB2: {value: dB[1] || white}, tB3: {value: dB[2] || white}, tB4: {value: dB[3] || white},
    tG1: {value: gT[0] || white}, tG2: {value: gT[1] || white}, tG3: {value: gT[2] || white}, tG4: {value: gT[3] || white},
    hasG: {value: new THREE.Vector4(...gT.map(t => t ? 1 : 0))},
    tDecal: {value: decal || white}, hasDecal: {value: decal ? 1 : 0},
    tIrid: {value: iridT || white}, iridS: {value: iridS}, iridUV: {value: new THREE.Vector2(...iridUV)}, iridM: {value: +(PAL("iridm") ?? 1)},
    dMode: {value: +(PAL("dmode") ?? 0)}, dMask: {value: +(PAL("dmask") ?? 1)}, dLo: {value: +(PAL("dlo") ?? 0.08)}, dHi: {value: +(PAL("dhi") ?? 0.2)},
    gDef: {value: new THREE.Vector4(1, 1, 1, 1)},
    cB: {value: V3a(PB.map(p => p.col))}, cW: {value: V3a(PW.map(p => p.col))},
    mB: {value: V4(PB.map(p => p.metal))}, mW: {value: V4(PW.map(p => p.metal))},
    nB: {value: V4(base.map(norm))}, nW: {value: V4(wear.map(norm))},
    gB: {value: V4(PB.map(p => p.gloss))}, gW: {value: V4(PW.map(p => p.gloss))},
    tileB: {value: V4(base.map(l => +l.UVTiling || 1))}, tileW: {value: V4(wear.map(l => +l.UVTiling || 1))},
    hasBlend: {value: blend ? 1 : 0}, hasWear: {value: wearMap ? 1 : 0}, mode: {value: {final: 0, albedo: 1, blend: 2, layer: 3}[MODE] ?? 0},
    wearAmt: {value: +(PAL("wear") ?? it.wear ?? 0)}, detailAmt: {value: +(PAL("detail") ?? 1)},
  };
  const irid = !unlit && /IRIDESCENCE/.test(m.gen) && +(PAL("irid") ?? 0) > 0;       // thin-film sheen (Sabine); three.js has it built in
  const Mat = unlit ? THREE.MeshBasicMaterial : irid ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
  const mat = new Mat({color: 0xffffff, map: white, side, ...(unlit ? {} : {roughness: 1, metalness: 0}),
    ...(irid ? {iridescence: Math.min(1, +(m.params.IridescenceStrength ?? 1)) * +(PAL("irid") ?? 0), iridescenceIOR: 1.45, iridescenceThicknessRange: [+(PAL("th0") ?? 300), +(PAL("th1") ?? 420)]} : {})});
  if (!unlit && ddn){ mat.normalMap = ddn; mat.normalScale = new THREE.Vector2(1, -1); }
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = "attribute vec4 color; varying vec4 vSbCol;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n vSbCol = color;");
    /* optional maps are compiled in only when the material has them: GPUs allow 16 textures per material
       (ANGLE/D3D11), and all of them at once plus three.js's own map, normal and environment maps came to 18 */
    const decl = `uniform float hasBG; uniform sampler2D tBlend, tWear, tHal, tB1, tB2, tB3, tB4; uniform vec4 hasG, gDef; uniform float iridS, iridM;
      #ifdef SB_BG
      uniform sampler2D tBG;
      #endif
      #ifdef SB_G1
      uniform sampler2D tG1;
      #endif
      #ifdef SB_G2
      uniform sampler2D tG2;
      #endif
      #ifdef SB_G3
      uniform sampler2D tG3;
      #endif
      #ifdef SB_G4
      uniform sampler2D tG4;
      #endif
      #ifdef SB_DECAL
      uniform sampler2D tDecal;
      #endif
      #ifdef SB_IRID
      uniform sampler2D tIrid;
      #endif
       uniform vec2 iridUV; uniform float hasDecal, dMask, dLo, dHi, dMode; varying vec4 vSbCol;
      uniform vec3 cB[4], cW[4]; uniform vec4 mB, mW, nB, nW, gB, gW, tileB, tileW; uniform float hasBlend, hasWear, mode, wearAmt, detailAmt;
      float sbGloss, sbMetal;
      vec3 det(sampler2D t, vec2 uv, float n){ float l = dot(texture2D(t, uv).rgb, vec3(0.2126, 0.7152, 0.0722)); return vec3(mix(1.0, clamp(l * n, 0.0, 2.5), detailAmt)); }   // layer detail = light/dark only
      vec3 lay(vec3 c, float metal, sampler2D t, vec2 uv, float n){ return c * mix(det(t, uv, n), vec3(1.0), metal); }   // metals (Diffuse ~0): the diffuse texture doesn't colour the reflection
      float bl4(vec4 v, vec3 b){ return mix(mix(mix(v.x, v.y, b.r), v.z, b.g), v.w, b.b); }\n`;
    sh.fragmentShader = decl + sh.fragmentShader.replace("#include <map_fragment>", `
      vec2 uv0 = vMapUv;
      vec3 bl = hasBlend > 0.5 ? texture2D(tBlend, uv0).rgb : vec3(0.0);
      float wm = hasWear > 0.5 ? texture2D(tWear, uv0).r : 1.0;
      float w = smoothstep(-0.05, 0.05, wearAmt - wm);          // item Wear from its record: worn where the wear map is below it
      vec3 l1 = mix(lay(cB[0], mB.x, tB1, uv0 * tileB.x, nB.x), lay(cW[0], mW.x, tB1, uv0 * tileB.x, nB.x), w);
      vec3 l2 = mix(lay(cB[1], mB.y, tB2, uv0 * tileB.y, nB.y), lay(cW[1], mW.y, tB2, uv0 * tileB.y, nB.y), w);
      vec3 l3 = mix(lay(cB[2], mB.z, tB3, uv0 * tileB.z, nB.z), lay(cW[2], mW.z, tB3, uv0 * tileB.z, nB.z), w);
      vec3 l4 = mix(lay(cB[3], mB.w, tB4, uv0 * tileB.w, nB.w), lay(cW[3], mW.w, tB4, uv0 * tileB.w, nB.w), w);
      vec3 col = mix(mix(mix(l1, l2, bl.r), l3, bl.g), l4, bl.b);
      vec4 gm = gDef;                                     // layer gloss map (ddna alpha); per-layer default when it has none
      #ifdef SB_G1
      gm.x = texture2D(tG1, uv0 * tileB.x).r;
      #endif
      #ifdef SB_G2
      gm.y = texture2D(tG2, uv0 * tileB.y).r;
      #endif
      #ifdef SB_G3
      gm.z = texture2D(tG3, uv0 * tileB.z).r;
      #endif
      #ifdef SB_G4
      gm.w = texture2D(tG4, uv0 * tileB.w).r;
      #endif
      float bgm = 1.0;
      #ifdef SB_BG
      bgm = texture2D(tBG, uv0).r;
      #endif
      sbGloss = bl4(mix(gB * gm, gW * 0.5, w), bl) * bgm; sbMetal = bl4(mix(mB, mW, w), bl);
      #ifdef SB_DECAL
      if (hasDecal > 0.5){
        vec2 duv = dMode < 0.5 ? uv0 : dMode < 1.5 ? vSbCol.rg : dMode < 2.5 ? vSbCol.gr : dMode < 3.5 ? vec2(vSbCol.r, 1.0 - vSbCol.g) : dMode < 4.5 ? vec2(1.0 - vSbCol.r, vSbCol.g) : dMode < 5.5 ? vec2(uv0.x, 1.0 - uv0.y) : vec2(1.0 - uv0.x, uv0.y);
        vec4 dc = texture2D(tDecal, duv); dc.a *= mix(1.0, smoothstep(dLo, dHi, vSbCol.g), dMask); col = mix(col, dc.rgb, dc.a); sbGloss = mix(sbGloss, 0.55, dc.a); sbMetal = mix(sbMetal, 0.0, dc.a); }
      #endif
      if (mode < 0.5) col *= texture2D(tHal, uv0).g;
      if (mode > 1.5 && mode < 2.5) col = bl;
      if (mode > 2.5){                                   // which layer wins: 1 red, 2 green, 3 blue, 4 yellow; brightness = palette slot (0 dark .. 3 bright)
        vec4 wgt = vec4((1.0 - bl.r) * (1.0 - bl.g) * (1.0 - bl.b), bl.r * (1.0 - bl.g) * (1.0 - bl.b), bl.g * (1.0 - bl.b), bl.b);
        col = wgt.x * vec3(1,0,0) + wgt.y * vec3(0,1,0) + wgt.z * vec3(0,0.3,1) + wgt.w * vec3(1,0.9,0);
      }
      diffuseColor.rgb *= col;`);
    // IRIDESCENCE: metal reflection colour looked up on the TexSlot5 ramp by viewing angle (N.V), at IridescenceStrength
    if (!unlit && iridT) sh.fragmentShader = sh.fragmentShader.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      if (iridS > 0.0){ float nv = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        vec3 irc = texture2D(tIrid, nv * iridUV).rgb; vec3 tgt = iridM > 0.5 ? diffuseColor.rgb * irc : irc;
        diffuseColor.rgb = mix(diffuseColor.rgb, tgt, clamp(iridS, 0.0, 1.0) * sbMetal); }`);
    if (!unlit) sh.fragmentShader = sh.fragmentShader
      .replace("#include <roughnessmap_fragment>", `float roughnessFactor = clamp(1.0 - sbGloss, 0.1, 1.0);`)
      .replace("#include <metalnessmap_fragment>", `float metalnessFactor = sbMetal;`);
  };
  const F = {SB_BG: !!bG, SB_G1: !!gT[0], SB_G2: !!gT[1], SB_G3: !!gT[2], SB_G4: !!gT[3], SB_DECAL: !!decal, SB_IRID: !!iridT && !unlit};
  mat.defines = Object.assign(mat.defines || {}, Object.fromEntries(Object.entries(F).filter(([, v]) => v).map(([k]) => [k, ""])));
  const fkey = Object.values(F).map(v => v ? 1 : 0).join("");
  mat.customProgramCacheKey = () => "sb3-" + MODE + (unlit ? "u" : "l") + (irid ? "i" : "") + fkey;
  return mat;
};

window.setupLights2 = (scene, renderer, THREE, MODE, ICON, RoomEnvironment, opts = {}) => {
  const Q = opts.rig ? new URLSearchParams() : new URLSearchParams(location.search);
  const rig = opts.rig || Q.get("rig") || "hangar";
  const basic = MODE === "clay" || Q.get("lights") === "basic";
  if (basic){                                          // stage renders: plain light, no environment, no shadows, no tone mapping
    scene.add(new THREE.HemisphereLight(0xffffff, 0x30343c, 1.3));
    const d = new THREE.DirectionalLight(0xffffff, 1.7); d.position.set(1.5, 3, 4); scene.add(d);
    return;
  }
  if (MODE !== "final"){ return; }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = +(Q.get("exp") || 1.0);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const env = () => { const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
                      scene.environmentIntensity = +(Q.get("env") || 1.0); };
  const shadowed = (l, size) => { l.castShadow = true; l.shadow.mapSize.set(2048, 2048);
    Object.assign(l.shadow.camera, {left: -size, right: size, top: 2.2, bottom: -0.4}); l.shadow.bias = -0.0004; l.shadow.normalBias = 0.01; l.shadow.radius = 4; };
  let bg = 0x0b0d12, floorCol = 0x161a22;
  if (rig === "studio"){
    env();
    const key = new THREE.DirectionalLight(0xfff3e6, 2.4); key.position.set(-2.0, 3.2, -3.0); shadowed(key, 1.4);
    const rim = new THREE.DirectionalLight(0x9fd0ff, 2.0); rim.position.set(1.8, 2.6, 3.2);
    const fill = new THREE.DirectionalLight(0xdde6ff, 0.6); fill.position.set(2.5, 1.0, -2.0);
    scene.add(key, rim, fill);
  } else if (rig === "env"){                           // direct lights removed: image-based light only
    env();
  } else if (rig === "hangar"){                        // soft overhead work light, neutral grey surroundings, ground bounce
    env(); bg = 0x2a2d32; floorCol = 0x55585d;
    const top = new THREE.DirectionalLight(0xfff8f0, 2.2); top.position.set(-0.8, 4.0, -1.8); shadowed(top, 1.6);
    scene.add(top, new THREE.HemisphereLight(0xe8edf2, 0x6b6a64, 0.7));
  } else if (rig === "flat"){                          // no environment, no shadows: sky/ground fill only
    renderer.shadowMap.enabled = false; scene.add(new THREE.HemisphereLight(0xffffff, 0x55565a, 2.2));
  }
  if (!ICON){
    scene.background = new THREE.Color(bg);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(rig === "hangar" ? 6 : 1.6, 64), new THREE.MeshStandardMaterial({color: floorCol, roughness: .95, envMapIntensity: 0.3}));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    scene.fog = new THREE.Fog(bg, rig === "hangar" ? 6 : 4.5, rig === "hangar" ? 14 : 9);
  }
};
})();

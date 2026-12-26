// Graphics engine for "Vivvi räddar Pluto": photo-scanned surfaces, sculpted and furred figures,
// image based lighting, soft shadows, HDR post-processing, GPU particles and adaptive quality.
// A classic script (not a module) so the game still runs when index.html is opened from disk.
window.VivviGfx = function (THREE) {
  'use strict';
  const V3 = THREE.Vector3, TEX = window.VIVVI_TEX || {};
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const U = { time: { value: 0 }, wind: { value: 1 } }; // uniforms shared by every material

  // ================= QUALITY =================
  const TIERS = [
    { name: 'Låg', pr: 1, shells: 8, msaa: 0, ao: 0, bloom: false, shadow: 1024, grass: 0, amb: 0.35, hdr: false },
    { name: 'Medel', pr: 1.25, shells: 14, msaa: 2, ao: 0, bloom: true, shadow: 2048, grass: 7000, amb: 0.6, hdr: true },
    { name: 'Hög', pr: 2, shells: 22, msaa: 4, ao: 8, bloom: true, shadow: 4096, grass: 18000, amb: 1, hdr: true },
    { name: 'Ultra', pr: 3, shells: 32, msaa: 4, ao: 14, bloom: true, shadow: 4096, grass: 36000, amb: 1, hdr: true },
  ];
  const Q = { tier: 2, auto: true, scale: 1 };
  try { const s = localStorage.getItem('vivvi-gfx'); if (s !== null && s !== 'auto' && TIERS[+s]) { Q.tier = +s; Q.auto = false; } } catch (e) {}

  // ================= SHADER CHUNKS =================
  // Contact-hardening sun shadows: crisp where things touch, softer further away.
  const CH = THREE.ShaderChunk;
  CH.shadowmap_pars_fragment = CH.shadowmap_pars_fragment.replace(/#if defined\( SHADOWMAP_TYPE_PCF \)[\s\S]*?#elif defined\( SHADOWMAP_TYPE_PCF_SOFT \)/, `#if defined( SHADOWMAP_TYPE_PCF )
      vec2 texel = 1.0 / shadowMapSize;
      float ang = 6.2831853 * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      #ifdef FUR
        #define SH_N 4
      #else
        #define SH_N 12
      #endif
      float blk = 0.0, bd = 0.0;
      for ( int i = 0; i < SH_N; i ++ ) {
        float r = sqrt( ( float( i ) + 0.5 ) / float( SH_N ) ), a = float( i ) * 2.399963 + ang;
        float d = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + vec2( cos( a ), sin( a ) ) * r * 9.0 * texel ) );
        if ( d < shadowCoord.z ) { blk += 1.0; bd += d; }
      }
      if ( blk > 0.0 ) {
        float pen = clamp( ( shadowCoord.z - bd / blk ) * 260.0, 1.2, 9.0 ); shadow = 0.0;
        for ( int i = 0; i < SH_N; i ++ ) {
          float r = sqrt( ( float( i ) + 0.5 ) / float( SH_N ) ), a = float( i ) * 2.399963 + ang + 1.7;
          shadow += texture2DCompare( shadowMap, shadowCoord.xy + vec2( cos( a ), sin( a ) ) * r * pen * texel, shadowCoord.z );
        }
        shadow /= float( SH_N );
      }
    #elif defined( SHADOWMAP_TYPE_PCF_SOFT )`);

  const NOISE = `
    float vHash( vec3 p ) { p = fract( p * vec3( .1031, .1030, .0973 ) ); p += dot( p, p.yxz + 33.33 ); return fract( ( p.x + p.y ) * p.z ); }
    float vNoise( vec3 p ) { vec3 i = floor( p ), f = fract( p ); f = f * f * ( 3. - 2. * f );
      return mix( mix( mix( vHash( i ), vHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( vHash( i + vec3( 0, 1, 0 ) ), vHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
                  mix( mix( vHash( i + vec3( 0, 0, 1 ) ), vHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( vHash( i + vec3( 0, 1, 1 ) ), vHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }`;

  // Every shader patch goes through here so materials can be cloned (three.js drops onBeforeCompile when cloning).
  function patch(m, key, fn, remake) {
    m.onBeforeCompile = fn; m.customProgramCacheKey = () => key;
    const base = m.clone;
    m.clone = function () { const c = base.call(this); return remake ? remake(c) : patch(c, key, fn, remake); };
    m.needsUpdate = true; return m;
  }

  // ================= PHOTO-SCANNED TEXTURES =================
  const texCache = {}; let aniso = 8;
  function photo(name, srgb) {
    if (texCache[name]) return texCache[name];
    const neutral = name.endsWith('_n') ? [128, 128, 255] : [205, 205, 205], c = document.createElement('canvas'); c.width = c.height = 2;
    const g = c.getContext('2d'); g.fillStyle = `rgb(${neutral})`; g.fillRect(0, 0, 2, 2);
    const t = new THREE.Texture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
    if (TEX[name]) { const im = new Image(); im.onload = () => { t.dispose(); t.image = im; t.needsUpdate = true; if (t.onReady) t.onReady(); }; im.src = TEX[name]; }
    return texCache[name] = t;
  }
  // Wraps a photo-scanned surface around any mesh, without needing UVs (triplanar mapping).
  // scale = metres per repeat, local = follow the object (moving things), macro = break up tiling on big areas
  const SURF_FN = `
    vec4 triG; vec2 tdx, tdy, tex2, tdx2, tdy2, tex3, tdx3, tdy3; vec3 triW;
    vec4 tri( sampler2D t ) { vec4 c = vec4( 0. );
      if ( triW.x > .02 ) c += textureGrad( t, tex2, tdx2, tdy2 ) * triW.x;
      if ( triW.y > .02 ) c += textureGrad( t, tex3, tdx3, tdy3 ) * triW.y;
      if ( triW.z > .02 ) c += textureGrad( t, triG.xy, tdx, tdy ) * triW.z; return c; }
    vec3 triN( sampler2D t, vec3 N, float k ) { vec3 n = vec3( 0. );
      if ( triW.x > .02 ) { vec3 q = textureGrad( t, tex2, tdx2, tdy2 ).xyz * 2. - 1.; n += vec3( N.x, N.y + q.y * k, N.z + q.x * k ) * triW.x; }
      if ( triW.y > .02 ) { vec3 q = textureGrad( t, tex3, tdx3, tdy3 ).xyz * 2. - 1.; n += vec3( N.x + q.x * k, N.y, N.z + q.y * k ) * triW.y; }
      if ( triW.z > .02 ) { vec3 q = textureGrad( t, triG.xy, tdx, tdy ).xyz * 2. - 1.; n += vec3( N.x + q.x * k, N.y + q.y * k, N.z ) * triW.z; }
      return normalize( n ); }`;
  function surf(m, name, o = {}) {
    if (!TEX[name + '_d']) return m;
    const local = !!o.local, macro = !!o.macro, plain = o.color === false, bump = o.bump ?? 1;
    const u = { tD: { value: photo(name + '_d', true) }, tN: { value: photo(name + '_n') }, tR: { value: photo(name + '_r') }, triS: { value: 1 / (o.scale ?? 1) }, triB: { value: bump }, triRo: { value: o.rough ?? 1 } };
    const key = `surf${+local}${+macro}${+plain}`;
    if (o.replaceMap) m.map = null;
    if (o.rough !== undefined) m.roughness = 1;
    return patch(m, key, s => {
      Object.assign(s.uniforms, u);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTP; varying vec3 vTN;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          { vec4 tp = vec4( position, 1. ); vec3 tn = normal;
          #ifdef USE_INSTANCING
            tp = instanceMatrix * tp; mat3 im = mat3( instanceMatrix ); tn = im * ( tn / vec3( dot( im[ 0 ], im[ 0 ] ), dot( im[ 1 ], im[ 1 ] ), dot( im[ 2 ], im[ 2 ] ) ) );
          #endif
          ${local ? '' : 'tp = modelMatrix * tp; mat3 mm = mat3( modelMatrix ); tn = mm * ( tn / vec3( dot( mm[ 0 ], mm[ 0 ] ), dot( mm[ 1 ], mm[ 1 ] ), dot( mm[ 2 ], mm[ 2 ] ) ) );'}
          vTP = tp.xyz; vTN = tn; }`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
          varying vec3 vTP; varying vec3 vTN; uniform sampler2D tD, tN, tR; uniform float triS, triB, triRo; uniform mat3 normalMatrix;${NOISE}${SURF_FN}`)
        .replace('#include <map_fragment>', `#include <map_fragment>
          vec3 tnn = normalize( vTN ); { vec3 p = vTP * triS; triW = pow( abs( tnn ), vec3( 6. ) ); triW /= triW.x + triW.y + triW.z;
          triG = vec4( p.xy, 0., 0. ); tdx = dFdx( triG.xy ); tdy = dFdy( triG.xy ); tex2 = p.zy; tdx2 = dFdx( tex2 ); tdy2 = dFdy( tex2 ); tex3 = p.xz; tdx3 = dFdx( tex3 ); tdy3 = dFdy( tex3 ); }
          ${plain ? '' : 'diffuseColor.rgb *= tri( tD ).rgb * 1.35;'}
          ${macro ? 'diffuseColor.rgb *= .72 + .36 * vNoise( vTP * .22 ) + .22 * vNoise( vTP * 1.3 );' : ''}`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp( roughnessFactor * triRo * ( .45 + .8 * tri( tR ).g ), .06, 1. );')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          { vec3 wn = triN( tN, tnn, triB ); vec3 dn = ${local ? 'normalMatrix * ( wn - tnn )' : '( viewMatrix * vec4( wn - tnn, 0. ) ).xyz'}; normal = normalize( normal + dn ); }`);
    });
  }

  // Rippling water with real reflections of the surroundings
  function water(m, o = {}) {
    m.roughness = 0.05; m.metalness = 0; m.envMapIntensity = 1.5;
    return patch(m, 'water', s => {
      s.uniforms.uT = U.time; s.uniforms.wS = { value: o.scale ?? 1 };
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = ( modelMatrix * vec4( position, 1. ) ).xyz;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform float uT, wS;${NOISE}
        float wH( vec2 p ) { return vNoise( vec3( p * 1.7 + uT * .25, uT * .5 ) ) * .6 + vNoise( vec3( p * 4.1 - uT * .3, uT * .8 ) ) * .28 + vNoise( vec3( p * 9.7, uT * 1.3 ) ) * .12; }`)
        .replace('#include <normal_fragment_maps>', `{ vec2 p = vW.xz * wS; float e = .04, h = wH( p ), k = 1.1 / ( 1. + length( vViewPosition ) * .06 );
          vec3 wn = normalize( vec3( ( h - wH( p + vec2( e, 0. ) ) ) / e * .22 * k, 1., ( h - wH( p + vec2( 0., e ) ) ) / e * .22 * k ) );
          normal = normalize( ( viewMatrix * vec4( wn, 0. ) ).xyz ); if ( dot( normal, normalize( vViewPosition ) ) < 0. ) normal = - normal; }`)
        .replace('#include <opaque_fragment>', `{ float fr = pow( 1. - clamp( dot( normalize( vViewPosition ), normal ), 0., 1. ), 4. ); diffuseColor.a = mix( diffuseColor.a, 1., fr * .8 ); }\n#include <opaque_fragment>`);
    });
  }

  // ================= SCULPTED FIGURES =================
  // The game describes a figure as simple balls, cylinders and cones hanging in animated groups. sculpt() melts all
  // pieces of a given kind into one continuous skin (a smooth distance field, meshed and then snapped to the exact
  // surface) and rigs it to those same groups, so every existing animation bends the skin instead of moving loose balls.
  const geoCache = new Map();
  function primOf(mesh, boneIdx, rootInv) {
    const g = mesh.geometry, p = g.parameters || {}; let kind, a, b, h;
    if (g.type === 'SphereGeometry') { kind = 0; a = p.radius; }
    else if (g.type === 'CylinderGeometry') { kind = 1; a = p.radiusTop; b = p.radiusBottom; h = p.height; }
    else if (g.type === 'ConeGeometry') { kind = 1; a = p.radius * 0.12; b = p.radius; h = p.height; }
    else return null;
    const pos = new V3(), q = new THREE.Quaternion(), sc = new V3(); new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld).decompose(pos, q, sc);
    const inv = new THREE.Matrix4().compose(pos, q, new V3(1, 1, 1)).invert().elements;
    const c = mesh.material.color, ud = mesh.userData;
    const r = kind === 0 ? [a * sc.x, a * sc.y, a * sc.z] : [Math.max(a, b) * sc.x, h / 2 * sc.y, Math.max(a, b) * sc.z];
    return { kind, inv, r, a: a * sc.x, b: (b || 0) * sc.x, fl: sc.z / sc.x, h: (h || 0) / 2 * sc.y, bone: boneIdx, c: [c.r, c.g, c.b], len: ud.fur ?? 1, pos, R: Math.hypot(...r) };
  }
  function dPrim(P, x, y, z) {
    const m = P.inv, px = m[0] * x + m[4] * y + m[8] * z + m[12], py = m[1] * x + m[5] * y + m[9] * z + m[13], pz = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (P.kind === 0) {
      const [rx, ry, rz] = P.r, k0 = Math.hypot(px / rx, py / ry, pz / rz), k1 = Math.hypot(px / (rx * rx), py / (ry * ry), pz / (rz * rz));
      return k1 < 1e-6 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
    }
    const t = clamp((py + P.h) / (2 * P.h), 0, 1), r = P.b + (P.a - P.b) * t, cy = clamp(py, -P.h, P.h); // tapered capsule
    return Math.hypot(px, (py - cy) * 1.4, pz / P.fl) - r;
  }
  function field(prims, k, x, y, z) { // smooth union
    let s = 0; for (const P of prims) { const d = dPrim(P, x, y, z) / k; if (d < 7) s += Math.exp(-d); }
    return s > 0 ? -k * Math.log(s) : 7 * k;
  }
  function meshField(prims, k, res) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (const P of prims) { const p = [P.pos.x, P.pos.y, P.pos.z]; for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i] - P.R); hi[i] = Math.max(hi[i], p[i] + P.R); } }
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]), c = size / res, B = 4;
    const n = lo.map((l, i) => Math.ceil((hi[i] - l) / c / B + 1) * B + 1), o = lo.map((l, i) => (l + hi[i]) / 2 - (n[i] - 1) * c / 2);
    const nx = n[0], ny = n[1], nz = n[2], V = new Float32Array(nx * ny * nz).fill(1), id = (x, y, z) => x + nx * (y + ny * z), hb = c * B * 0.87;
    // only the blocks near the surface need sampling
    for (let bz = 0; bz < nz - 1; bz += B) for (let by = 0; by < ny - 1; by += B) for (let bx = 0; bx < nx - 1; bx += B) {
      const mx = o[0] + (bx + 2) * c, my = o[1] + (by + 2) * c, mz = o[2] + (bz + 2) * c;
      const near = prims.filter(P => dPrim(P, mx, my, mz) < hb * 1.8 + 5 * k); if (!near.length) continue;
      const d = field(near, k, mx, my, mz), far = Math.abs(d) > hb * 2.6;
      for (let z = bz; z <= bz + B; z++) for (let y = by; y <= by + B; y++) for (let x = bx; x <= bx + B; x++) V[id(x, y, z)] = far ? d : field(near, k, o[0] + x * c, o[1] + y * c, o[2] + z * c);
    }
    // surface nets
    const vid = new Int32Array(nx * ny * nz).fill(-1), pos = [], idx = [];
    for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      let m = 0; for (let i = 0; i < 8; i++) if (V[id(x + (i & 1), y + (i >> 1 & 1), z + (i >> 2))] < 0) m |= 1 << i;
      if (m === 0 || m === 255) continue;
      let sx = 0, sy = 0, sz = 0, cnt = 0;
      for (let i = 0; i < 8; i++) for (let ax = 1; ax < 8; ax <<= 1) if (!(i & ax)) {
        const j = i | ax; if (!!(m >> i & 1) === !!(m >> j & 1)) continue;
        const a = V[id(x + (i & 1), y + (i >> 1 & 1), z + (i >> 2))], b = V[id(x + (j & 1), y + (j >> 1 & 1), z + (j >> 2))], t = a / (a - b);
        sx += (i & 1) + (ax === 1 ? t : 0); sy += (i >> 1 & 1) + (ax === 2 ? t : 0); sz += (i >> 2) + (ax === 4 ? t : 0); cnt++;
      }
      vid[id(x, y, z)] = pos.length / 3; pos.push(o[0] + (x + sx / cnt) * c, o[1] + (y + sy / cnt) * c, o[2] + (z + sz / cnt) * c);
    }
    const quad = (a, b, d, e, f) => { if (a < 0 || b < 0 || d < 0 || e < 0) return; if (f) idx.push(a, b, d, a, d, e); else idx.push(a, d, b, a, e, d); };
    for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
      const a = V[id(x, y, z)] < 0;
      if (a !== V[id(x + 1, y, z)] < 0) quad(vid[id(x, y - 1, z - 1)], vid[id(x, y, z - 1)], vid[id(x, y, z)], vid[id(x, y - 1, z)], a);
      if (a !== V[id(x, y + 1, z)] < 0) quad(vid[id(x - 1, y, z - 1)], vid[id(x - 1, y, z)], vid[id(x, y, z)], vid[id(x, y, z - 1)], a);
      if (a !== V[id(x, y, z + 1)] < 0) quad(vid[id(x - 1, y - 1, z)], vid[id(x, y - 1, z)], vid[id(x, y, z)], vid[id(x - 1, y, z)], a);
    }
    return { pos: new Float32Array(pos), idx, c };
  }
  function buildSkin(prims, k, res, bare = []) {
    const { pos, idx, c } = meshField(prims, k, res), N = pos.length / 3;
    const nor = new Float32Array(N * 3), col = new Float32Array(N * 3), len = new Float32Array(N), si = new Uint16Array(N * 4), sw = new Float32Array(N * 4), e = c * 0.25;
    for (let i = 0; i < N; i++) {
      let x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2], gx = 0, gy = 1, gz = 0;
      const near = prims.filter(P => dPrim(P, x, y, z) < 8 * k + 2 * c), F = (a, b, d) => field(near, k, a, b, d);
      for (let it = 0; it < 3; it++) { // slide onto the exact surface: smooth outline and exact normals
        gx = F(x + e, y, z) - F(x - e, y, z); gy = F(x, y + e, z) - F(x, y - e, z); gz = F(x, y, z + e) - F(x, y, z - e); const l = Math.hypot(gx, gy, gz) || 1; gx /= l; gy /= l; gz /= l;
        if (it < 2) { const d = clamp(F(x, y, z), -c, c); x -= gx * d; y -= gy * d; z -= gz * d; }
      }
      pos.set([x, y, z], i * 3); nor.set([gx, gy, gz], i * 3);
      let ws = 0, r = 0, g = 0, b = 0, L = 0; const bd = new Map();
      for (const P of near) { const d = dPrim(P, x, y, z), w = Math.exp(-Math.max(-2 * k, d) / (k * 0.45)); ws += w; r += P.c[0] * w; g += P.c[1] * w; b += P.c[2] * w; L += P.len * w; bd.set(P.bone, Math.min(bd.get(P.bone) ?? 9, d)); }
      col.set([r / ws, g / ws, b / ws], i * 3); L /= ws; for (const q of bare) L *= clamp((Math.hypot(x - q.x, y - q.y, z - q.z) / q.r - 1.1) / 1.3, 0.02, 1); len[i] = L;
      const s = [...bd].sort((a, b2) => a[1] - b2[1]).slice(0, 4), d0 = s[0][1]; let t = 0; const w = s.map(q => Math.exp(-(q[1] - d0) / (k * 0.9))); w.forEach(q => t += q);
      s.forEach((q, j) => { si[i * 4 + j] = q[0]; sw[i * 4 + j] = w[j] / t; });
    }
    const g = new THREE.BufferGeometry(), A = (n, a, s) => g.setAttribute(n, new THREE.BufferAttribute(a, s));
    A('position', pos, 3); A('normal', nor, 3); A('color', col, 3); A('fLen', len, 1); A('skinIndex', si, 4); A('skinWeight', sw, 4); g.setIndex(idx); g.computeBoundingSphere(); g.boundingSphere.radius *= 1.8; return g;
  }

  const FUR_V = `
    #ifdef SHELL
      float fh = ( float( gl_InstanceID ) + 1. ) / uShells;
    #else
      float fh = 0.;
    #endif
    vFh = fh; vRest = position; float fl = uLen * fLen; vFl = fLen;
    vec3 flow = vec3( 0., -.55, -.9 ) * uFlow; flow -= normal * dot( flow, normal );
    flow += .35 * ( vec3( vNoise( position * uClump ), vNoise( position * uClump + 7.1 ), vNoise( position * uClump + 3.7 ) ) - .5 );
    flow.x += sin( uT * 2.1 + position.y * 9. + position.z * 7. ) * .07;
    transformed += normalize( normal + flow * fh * .9 ) * fl * fh;`;
  function furMat(o) {
    const shell = !!o.shell, u = { uLen: { value: o.len }, uShells: { value: 22 }, uFlow: { value: o.flow ?? 1 }, uClump: { value: o.clump ?? 45 }, uDen: { value: o.density ?? 330 }, uT: U.time, uShine: { value: o.shine ?? 0.5 }, uLock: { value: o.lock ?? 1 } };
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: o.rough ?? 0.78, metalness: 0, alphaToCoverage: shell });
    const make = mm => {
      mm.defines = Object.assign(mm.defines || {}, { FUR: 1 }, shell ? { SHELL: 1 } : {}); mm.userData.fur = u;
      return patch(mm, 'fur' + +shell, s => {
        Object.assign(s.uniforms, u);
        s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute float fLen; uniform float uLen, uShells, uFlow, uClump, uT; varying float vFh, vFl; varying vec3 vRest;${NOISE}`)
          .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + FUR_V);
        s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vFh, vFl; varying vec3 vRest; uniform float uDen, uClump, uShine, uLock;${NOISE}\nfloat strandId = .5, furA = 1.;`)
          .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
            { vec3 p = vRest * uDen; p += 1.6 * vec3( vNoise( vRest * uClump * 2. ), vNoise( vRest * uClump * 2. + 5. ), vNoise( vRest * uClump * 2. + 9. ) ) * vFh * 1.5; // tips lean together in locks
              vec3 c = floor( p ); strandId = vHash( c ); vec3 q = fract( p ) - .5 - ( vec3( vHash( c + 3.1 ), vHash( c + 7.7 ), vHash( c + 1.9 ) ) - .5 ) * .4;
              float lock = mix( .7, vNoise( vRest * uClump * 1.4 ), uLock ), tip = ( .5 + .5 * strandId ) * ( .55 + .6 * lock );
              #ifdef SHELL
                if ( vFl < .06 || vFh > tip * 1.15 ) discard;
                float fw = max( fwidth( p.x ), max( fwidth( p.y ), fwidth( p.z ) ) ), r = .56 * sqrt( max( 0., 1. - vFh / tip ) );
                float a = 1. - smoothstep( r - .12 - fw * .5, r + .04 + fw * .5, length( q ) );
                furA = mix( a, clamp( 1.25 * ( 1. - vFh / tip ), 0., 1. ), smoothstep( .6, 1.6, fw ) );
                if ( furA < .12 ) discard;
              #endif
            }`)
          .replace('#include <color_fragment>', `#include <color_fragment>
            { float fk = clamp( vFl * 1.5, 0., 1. ), lk = mix( .55, vNoise( vRest * uClump * 1.4 ), uLock ); diffuseColor.rgb *= mix( 1., ( .42 + .72 * vFh ) * ( .82 + .34 * strandId ) * ( .8 + .4 * lk ), fk );
              diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.12, 1.05, .95 ) + .02, vFh * fk ); }`)
          .replace('#include <opaque_fragment>', `{ float rim = pow( 1. - abs( dot( normalize( vViewPosition ), normal ) ), 3. ); outgoingLight += outgoingLight * rim * uShine * ( .4 + vFh ); }
            #ifdef SHELL
              diffuseColor.a = furA;
            #endif
            #include <opaque_fragment>`)
          .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n#ifdef SHELL\ngl_FragColor.a = furA;\n#endif');
      }, make);
    };
    return make(m);
  }
  // human skin: slight translucency in the shading edge, pores and flush
  function skinMat(o) {
    const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: o.rough ?? 0.52, clearcoat: o.coat ?? 0.12, clearcoatRoughness: 0.45, sheen: 0.35, sheenColor: new THREE.Color(0xff8866), sheenRoughness: 0.6 });
    return patch(m, 'skin', s => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vRest;${NOISE}`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n{ float a = vNoise( vRest * 22. ), b = vNoise( vRest * 420. ); diffuseColor.rgb *= vec3( .95, .9, .88 ) + vec3( .08, .12, .13 ) * a; diffuseColor.rgb *= .94 + .1 * b; }`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n{ float e = .0016, h = vNoise( vRest * 420. ); vec3 g = vec3( vNoise( ( vRest + vec3( e, 0., 0. ) ) * 420. ), vNoise( ( vRest + vec3( 0., e, 0. ) ) * 420. ), vNoise( ( vRest + vec3( 0., 0., e ) ) * 420. ) ) - h; normal = normalize( normal + ( viewMatrix * vec4( g, 0. ) ).xyz * .18 * clamp( 2. - length( vViewPosition ), 0., 1. ) ); }`);
    });
  }
  const furs = []; // live fur shells (for distance based level of detail)
  // kind: 'fur' | 'skin' | 'cloth' | 'gloss'
  function sculpt(root, mats, o = {}) {
    const set = new Set(mats), kind = o.kind || 'fur'; root.updateMatrixWorld(true);
    const rootInv = root.matrixWorld.clone().invert(), bones = [], prims = [], gone = [];
    root.traverse(ob => {
      if (!ob.isMesh || !set.has(ob.material) || ob.userData.keep) return;
      let bi = bones.indexOf(ob.parent); if (bi < 0) { bi = bones.length; bones.push(ob.parent); }
      const p = primOf(ob, bi, rootInv); if (p) { prims.push(p); gone.push(ob); }
    });
    if (!prims.length) return null;
    const K = o.k ?? 0.02, bare = [];
    for (const [m, sink, fromY] of o.on || []) {
      const from = new V3(0, fromY ?? 0, 0), toRoot = new THREE.Matrix4().multiplyMatrices(rootInv, m.parent.matrixWorld), dir = m.position.clone().sub(from), r = Math.max(m.scale.x, m.scale.y) * (m.geometry.parameters.radius || 1); let a = 0, b = 4;
      const at = t => from.clone().addScaledVector(dir, t).applyMatrix4(toRoot);
      for (let i = 0; i < 26; i++) { const t = (a + b) / 2, p = at(t); if (field(prims, K, p.x, p.y, p.z) < -r * sink) a = t; else b = t; }
      m.position.copy(from).addScaledVector(dir, a); const p = at(a); bare.push({ x: p.x, y: p.y, z: p.z, r: r * (o.bare ?? 1) });
    }
    const key = JSON.stringify([kind, o.k, o.res, bare.map(b => Object.values(b).map(v => Math.round(v * 1000))), prims.map(p => [p.kind, p.bone, p.len, ...p.c, ...p.r, p.a, p.h, ...p.inv].map(v => Math.round(v * 2000)))]);
    let geo = geoCache.get(key); if (!geo) geoCache.set(key, geo = buildSkin(prims, K, o.res ?? 52, bare));
    for (const m of gone) m.parent.remove(m);
    const skel = new THREE.Skeleton(bones, bones.map(b => b.matrixWorld.clone().invert()));
    const add = (g, m) => { const s = new THREE.SkinnedMesh(g, m); root.add(s); s.updateMatrixWorld(true); s.bind(skel, root.matrixWorld.clone()); s.receiveShadow = true; s.boundingSphere = geo.boundingSphere.clone(); s.frustumCulled = o.cull !== false; return s; };
    let base;
    if (kind === 'fur') {
      const len = o.len ?? 0.02, opt = { ...o, len };
      base = add(geo, furMat(opt)); base.castShadow = true;
      const ig = new THREE.InstancedBufferGeometry(); for (const a in geo.attributes) ig.setAttribute(a, geo.attributes[a]); ig.setIndex(geo.index); ig.boundingSphere = geo.boundingSphere; ig.instanceCount = 1;
      const sh = add(ig, furMat({ ...opt, shell: true })); sh.castShadow = false; sh.userData.shell = true; sh.renderOrder = 1; furs.push(sh);
    } else {
      let m;
      if (kind === 'skin') m = skinMat(o); else {
        m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: o.rough ?? 0.9, clearcoat: o.coat ?? 0, clearcoatRoughness: 0.2, sheen: kind === 'cloth' ? 0.4 : 0, sheenRoughness: 0.7, metalness: o.metal ?? 0 });
        if (o.map) { m.map = null; }
        if (o.tex) surf(m, o.tex, { local: true, scale: o.scale ?? 0.4, bump: o.bump ?? 0.8 });
        if (o.camo) camo(m);
        if (o.scales) scales(m, o.scales);
      }
      base = add(geo, m); base.castShadow = true;
    }
    return base;
  }
  function camo(m) {
    const prev = m.onBeforeCompile, k = m.customProgramCacheKey() + 'camo';
    return patch(m, k, s => { prev(s); s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 q = vTP * 9.; float a = vNoise( q ) + .5 * vNoise( q * 2.3 ), b = vNoise( q + 21. ) + .5 * vNoise( q * 2.1 + 9. ), t = vNoise( q + 47. ) + .4 * vNoise( q * 2.6 );
        vec3 c = vec3( .105, .13, .05 ); if ( a > .82 ) c = vec3( .045, .065, .025 ); if ( b > .92 ) c = vec3( .2, .16, .085 ); if ( t > 1. ) c = vec3( .02, .024, .014 ); diffuseColor.rgb *= c / vec3( .11, .13, .06 ) ; }`); });
  }
  function scales(m, size) {
    return patch(m, 'scales', s => {
      s.uniforms.sc = { value: 1 / size }; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vRest; varying vec3 vRN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvRest = position; vRN = normal;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vRest, vRN; uniform float sc;${NOISE}
        vec3 scl( ) { vec2 p = vec2( atan( vRN.x, vRN.y ) * 3.2, vRest.z * sc ); float row = floor( p.y ); p.x += mod( row, 2. ) * .5; vec2 q = vec2( fract( p.x ) - .5, fract( p.y ) ); float d = length( vec2( q.x, q.y * .8 ) ); return vec3( d, vHash( vec3( floor( p.x ), row, 1. ) ), q.x ); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>\nvec3 sk = scl(); { float pat = vNoise( vec3( vRest.xy * 6., vRest.z * 9. ) ); diffuseColor.rgb *= ( .7 + .5 * sk.y ) * ( 1. - .65 * smoothstep( .38, .62, sk.x ) ) * mix( .45, 1.25, smoothstep( .35, .6, pat ) ); diffuseColor.rgb = mix( diffuseColor.rgb, vec3( .42, .4, .2 ), smoothstep( .1, .7, - vRN.y ) * .8 ); }`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize( normal + vec3( sk.z * .35, ( .4 - sk.x ) * .3, 0. ) );');
    });
  }
  // glossy, wet looking eyes and noses
  const wetCache = {};
  function wet(color, o = {}) { const k = color + JSON.stringify(o); return wetCache[k] || (wetCache[k] = new THREE.MeshPhysicalMaterial(Object.assign({ color, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.03 }, o))); }

  // an eyeball with a painted iris that looks along +z; animals: big dark iris, slit = cat and snake
  const irisCache = {}; let ballG = null;
  function eyeball(p, x, y, z, r, iris, o = {}) {
    const size = o.size ?? 0.8, key = [iris, size, o.slit, o.white].join(); let m = irisCache[key];
    if (!m) {
      const c = document.createElement('canvas'); c.width = 512; c.height = 256; const g = c.getContext('2d'), X = 128, Y = 128, R = size * 82, col = new THREE.Color(iris), css = k => `rgb(${[col.r, col.g, col.b].map(v => Math.round(Math.pow(clamp(v * k, 0, 1), 1 / 2.2) * 255))})`;
      g.fillStyle = o.white || '#e9e2da'; g.fillRect(0, 0, 512, 256); for (let i = 0; i < 40; i++) { const a = Math.random() * 6.28; g.strokeStyle = 'rgba(190,70,60,.16)'; g.lineWidth = 1; g.beginPath(); g.moveTo(X + Math.cos(a) * 126, Y + Math.sin(a) * 126); g.lineTo(X + Math.cos(a + 0.15) * R * 1.15, Y + Math.sin(a + 0.15) * R * 1.15); g.stroke(); }
      const gr = g.createRadialGradient(X, Y, R * 0.2, X, Y, R); gr.addColorStop(0, css(1.5)); gr.addColorStop(0.75, css(0.9)); gr.addColorStop(0.93, css(0.25)); gr.addColorStop(1, 'rgba(10,6,4,1)'); g.fillStyle = gr; g.beginPath(); g.arc(X, Y, R, 0, 7); g.fill();
      for (let i = 0; i < 150; i++) { const a = Math.random() * 6.28; g.strokeStyle = Math.random() < 0.5 ? 'rgba(255,235,190,.13)' : 'rgba(0,0,0,.16)'; g.lineWidth = 1 + Math.random(); g.beginPath(); g.moveTo(X + Math.cos(a) * R * 0.4, Y + Math.sin(a) * R * 0.4); g.lineTo(X + Math.cos(a) * R * 0.92, Y + Math.sin(a) * R * 0.92); g.stroke(); }
      g.fillStyle = '#030202'; g.beginPath(); if (o.slit) g.ellipse(X, Y, R * 0.16, R * 0.85, 0, 0, 7); else g.arc(X, Y, R * 0.46, 0, 7); g.fill();
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      m = irisCache[key] = new THREE.MeshPhysicalMaterial({ map: t, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6 });
      if (o.glow) { m.emissive = new THREE.Color(o.glow); m.emissiveMap = t; }
    }
    const e = new THREE.Mesh(ballG || (ballG = new THREE.SphereGeometry(1, 28, 20)), m); e.position.set(x, y, z); e.scale.setScalar(r); e.castShadow = false; e.receiveShadow = true; p.add(e); return e;
  }

  function updateFurs(camera, shellMax) {
    const p = new V3();
    for (let i = furs.length - 1; i >= 0; i--) {
      const f = furs[i]; let r = f; while (r.parent) r = r.parent; if (!r.isScene) { f.userData.lost = (f.userData.lost || 0) + 1; if (f.userData.lost > 600) furs.splice(i, 1); continue; }
      f.userData.lost = 0; f.parent.getWorldPosition(p); const size = f.geometry.boundingSphere.radius, d = p.distanceTo(camera.position) / Math.max(0.3, size);
      const n = Math.max(4, Math.round(shellMax * clamp(7 / Math.max(1, d), 0.2, 1))); f.geometry.instanceCount = n; f.material.userData.fur.uShells.value = n; f.visible = d < 90;
    }
  }

  // ================= FOLIAGE =================
  // a real, curved leaf; unit size like the ball it replaces
  function leafGeometry() {
    const g = new THREE.PlaneGeometry(2, 2, 4, 6), p = g.attributes.position; g.rotateX(-Math.PI / 2);
    for (let i = 0; i < p.count; i++) { const v = (p.getZ(i) + 1) / 2, w = Math.pow(Math.sin(Math.PI * clamp(v * 0.93 + 0.04, 0, 1)), 0.8) * (1 - v * 0.25), x = p.getX(i) * w * 0.95; p.setXYZ(i, x, Math.abs(x) * 0.9 - Math.pow(v * 2 - 1, 2) * 0.9, p.getZ(i)); }
    g.computeVertexNormals(); return g;
  }
  function leafMat(m) {
    m.side = THREE.DoubleSide; m.roughness = 0.5;
    return patch(m, 'leaf', s => {
      s.uniforms.uT = U.time;
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nuniform float uT; varying vec2 vL; varying float vR;${NOISE}`).replace('#include <begin_vertex>', `#include <begin_vertex>
        vL = position.xz; vR = .5;
        #ifdef USE_INSTANCING
          vR = vHash( instanceMatrix[ 3 ].xyz * 31. ); transformed.y += sin( uT * 1.7 + vR * 40. + position.z ) * .12;
        #endif`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vL; varying float vR;').replace('#include <color_fragment>', `#include <color_fragment>
        { float mid = 1. - smoothstep( .0, .07, abs( vL.x ) ), side = 1. - smoothstep( .0, .22, abs( fract( vL.y * 4. - abs( vL.x ) * 2.2 ) - .5 ) );
          diffuseColor.rgb *= .65 + .7 * vR; diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * 1.55 + .015, mid * .8 + side * .22 ); if ( vR > .8 ) diffuseColor.rgb *= vec3( 1.25, 1.1, .7 ); }`)
        .replace('#include <opaque_fragment>', '#if NUM_DIR_LIGHTS > 0\n{ float back = max( 0., dot( - normal, directionalLights[ 0 ].direction ) ); outgoingLight += diffuseColor.rgb * directionalLights[ 0 ].color * back * .18; }\n#endif\n#include <opaque_fragment>');
    });
  }
  // needle covered spruce branch, painted once and used on thousands of cards
  let frondTex = null;
  function frond() {
    if (frondTex) return frondTex;
    const c = document.createElement('canvas'); c.width = 512; c.height = 512; const g = c.getContext('2d'), R = Math.random;
    const twig = (x, y, a, L, w, d) => {
      const n = Math.round(L / 3);
      for (let i = 0; i < n; i++) { const t = i / n, px = x + Math.cos(a) * L * t, py = y + Math.sin(a) * L * t; for (const s of [-1, 1]) { const na = a + s * (0.55 + R() * 0.4), nl = (15 + R() * 9) * (1 - t * 0.35), v = 120 + R() * 135; g.strokeStyle = `rgb(${v * 0.86},${v},${v * 0.8})`; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(na) * nl, py + Math.sin(na) * nl); g.stroke(); } }
      g.strokeStyle = '#8a7350'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * L, y + Math.sin(a) * L); g.stroke();
      if (d) for (let i = 1; i < 11; i++) { const t = i / 11.5, l = L * 0.5 * (1 - t * 0.75) * (0.8 + R() * 0.35); for (const s of [-1, 1]) twig(x + Math.cos(a) * L * t, y + Math.sin(a) * L * t, a + s * (0.75 + R() * 0.2), l, 2, 0); }
    };
    twig(256, 6, Math.PI / 2, 480, 5, 1);
    frondTex = new THREE.CanvasTexture(c); frondTex.colorSpace = THREE.SRGBColorSpace; frondTex.anisotropy = 8; frondTex.flipY = false; return frondTex;
  }
  // one whorl of drooping branches filling the same space as a cone of radius 1 and height 1
  function whorlGeometry(n = 13, layers = 2, snow = false) {
    const P = [], N = [], T = [], I = [];
    for (let l = 0; l < layers; l++) for (let i = 0; i < n; i++) {
      const a = (i + l * 0.5 + ((i * 7) % 5) * 0.06) / n * Math.PI * 2, f = 1 - l * 0.42, y0 = 0.42 + l * 0.34, ca = Math.cos(a), sa = Math.sin(a), hw = 0.3 * f, S = 3, b = P.length / 3;
      for (let s = 0; s <= S; s++) for (const w of [-1, 0, 1]) { const t = s / S, r = t * f * 1.02, y = y0 - t * t * 0.42 * (0.85 + ((i * 3) % 4) * 0.08) + (w ? -0.05 : 0.02) + (snow ? 0.02 : 0); P.push(ca * r - sa * w * hw, y, sa * r + ca * w * hw); N.push(ca * 0.45, 0.85, sa * 0.45); T.push(0.5 + w * 0.5, t); }
      for (let s = 0; s < S; s++) for (let w = 0; w < 2; w++) { const q = b + s * 3 + w; I.push(q, q + 1, q + 3, q + 1, q + 4, q + 3); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(T, 2)); g.setIndex(I); return g;
  }
  function needleMat(color, snow = 0) {
    const m = new THREE.MeshStandardMaterial({ color, map: frond(), alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.85 });
    return patch(m, 'needle' + (snow ? 1 : 0), s => {
      s.uniforms.uT = U.time; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uT; varying vec3 vNW; varying vec3 vNP;').replace('#include <begin_vertex>', `#include <begin_vertex>
        vNP = position; transformed.y += sin( uT * 1.1 + position.x * 5. + modelMatrix[ 3 ].x ) * .012 * uv.y;`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vNP;${NOISE}`).replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= .35 + .9 * vMapUv.y; ${snow ? 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( .86, .9, .97 ), smoothstep( .38, .62, vNoise( vNP * 7. ) + .25 * vMapUv.y ) * float( gl_FrontFacing ) );' : ''}`)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize( vNormal );');
    });
  }

  // Grass that follows the player: blades live on the GPU and only grow where the bare ground is at height 0
  function makeGrass(renderer, scene, groundMat, o = {}) {
    const S = o.area ?? 70, cx = o.cx ?? -8, cz = o.cz ?? 0, rt = new THREE.WebGLRenderTarget(1024, 1024, { minFilter: THREE.LinearFilter });
    const cam = new THREE.OrthographicCamera(-S / 2, S / 2, S / 2, -S / 2, 0, 3); cam.position.set(cx, 0.5, cz); cam.rotation.x = -Math.PI / 2; cam.updateMatrixWorld();
    const mask = new THREE.ShaderMaterial({ side: THREE.DoubleSide, vertexShader: `varying float y; void main(){ vec4 w = vec4( position, 1. );
      #ifdef USE_INSTANCING
        w = instanceMatrix * w;
      #endif
      w = modelMatrix * w; y = w.y; gl_Position = projectionMatrix * viewMatrix * w; }`, fragmentShader: 'varying float y; void main(){ gl_FragColor = vec4( step( abs( y ), .009 ), 0., 0., 1. ); }' });
    const hid = []; scene.traverse(ob => { if ((ob.isPoints || ob.isSprite || ob.isLine || ob.isSkinnedMesh) && ob.visible) { hid.push(ob); ob.visible = false; } });
    const bg = scene.background, fog = scene.fog, om = scene.overrideMaterial, old = renderer.getRenderTarget(), sh = renderer.shadowMap.enabled; scene.background = null; scene.overrideMaterial = mask; renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(rt); renderer.setClearColor(0, 1); renderer.clear(); renderer.render(scene, cam); renderer.setRenderTarget(old);
    scene.background = bg; scene.overrideMaterial = om; scene.fog = fog; renderer.shadowMap.enabled = sh; hid.forEach(ob => ob.visible = true);
    const g = new THREE.InstancedBufferGeometry(), P = [], T = [], I = [], NB = 7; for (let b = 0; b < NB; b++) for (let i = 0; i <= 3; i++) { const t = i / 3, o = P.length / 3; P.push(-1, t, b, 1, t, b); T.push(0, t, 1, t); if (i < 3) I.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(T, 2)); g.setAttribute('normal', new THREE.Float32BufferAttribute(P.map((_, i) => i % 3 === 1 ? 1 : 0), 3)); g.setIndex(I);
    const max = TIERS[3].grass, off = new Float32Array(max * 4); for (let i = 0; i < off.length; i++) off[i] = Math.random(); g.setAttribute('off', new THREE.InstancedBufferAttribute(off, 4));
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide, roughness: 0.75 }), u = { uT: U.time, uC: { value: new V3() }, uR: { value: 7.5 }, uMask: { value: rt.texture }, uM: { value: new THREE.Vector4(cx, cz, S, 0) }, uP: { value: new V3() }, cA: { value: new THREE.Color(o.a ?? 0x3c5a1e) }, cB: { value: new THREE.Color(o.b ?? 0x8fa548) }, uH: { value: o.h ?? 0.085 } };
    patch(m, 'grass', s => {
      Object.assign(s.uniforms, u);
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\nattribute vec4 off; uniform float uT, uR, uH; uniform vec3 uC, uP; uniform vec4 uM; uniform sampler2D uMask; varying vec2 vG;${NOISE}`)
        .replace('#include <begin_vertex>', `vec2 gp = uC.xz + ( fract( off.xy - uC.xz / ( 2. * uR ) ) - .5 ) * 2. * uR; vec2 mu = ( gp - uM.xy ) / uM.z;
          vec2 q0 = gp; float bid = position.z; float ra = bid * 2.4 + off.w * 6.28; gp += vec2( cos( ra ), sin( ra ) ) * .034 * sqrt( bid ); float br = fract( off.z * 7.3 + bid * .37 ); float ok = texture2D( uMask, vec2( mu.x + .5, .5 - mu.y ) ).r; if ( abs( mu.x ) > .5 || abs( mu.y ) > .5 ) ok = 0.;
          float patchy = vNoise( vec3( gp * .7, 1. ) ), fade = 1. - smoothstep( uR * .55, uR, length( gp - uC.xz ) );
          float gh = uH * ( .4 + .9 * br ) * ( .5 + .9 * patchy ) * fade * step( .6, ok ), ga = off.w * 6.2832 + bid * 1.9, t = position.y, lean = .25 + .5 * off.z;
          vec2 dir = vec2( cos( ga ), sin( ga ) ), bend = dir.yx * vec2( -1., 1. ) * lean * t * t * gh; float w = sin( uT * 1.6 + gp.x * .9 + gp.y * .6 ) * .5 + sin( uT * 3.3 + gp.x * 3. ) * .2; bend += vec2( .7, .4 ) * w * t * t * gh * .45;
          vec2 pd = gp - uP.xz; float push = ( 1. - smoothstep( .05, .24, length( pd ) ) ) * step( abs( uP.y ), .25 ); bend += normalize( pd + 1e-4 ) * push * t * gh * 1.2;
          vec3 transformed = vec3( gp.x + dir.x * position.x * .0032 * ( 1.15 - t ) + bend.x, t * gh * ( 1. - push * .6 ), gp.y + dir.y * position.x * .0032 * ( 1.15 - t ) + bend.y ); if ( gh < .004 ) transformed = vec3( 0., -50., 0. ); vG = vec2( t, br * .6 + patchy * .4 );`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vG; uniform vec3 cA, cB;').replace('#include <color_fragment>', 'diffuseColor.rgb = mix( cA, cB, vG.y ) * ( .3 + .95 * vG.x );').replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize( vNormal );');
    });
    const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.userData.grass = u; return mesh;
  }

  // ================= GPU PARTICLES =================
  // The CPU only writes a particle's birth; its whole flight (drag, gravity, turbulence, fade) is computed on the GPU.
  class Particles {
    constructor(scene, max, additive) {
      this.max = max; this.i = 0; this.t = 0; this.lo = max; this.hi = -1; const g = new THREE.BufferGeometry(), A = (n, s) => { const a = new THREE.BufferAttribute(new Float32Array(max * s), s); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, a); return a; };
      this.a = [A('position', 3), A('vel', 4), A('pcol', 4), A('info', 4)]; this.a[3].array.fill(-99);
      this.mat = new THREE.ShaderMaterial({
        uniforms: { scale: { value: 500 }, uNow: { value: 0 }, fogC: { value: new THREE.Color() } },
        vertexShader: `attribute vec4 vel, pcol, info; varying vec4 vC; varying float vS; uniform float scale, uNow;
          void main() { float age = uNow - info.x, k = age / info.y; if ( k < 0. || k >= 1. ) { gl_Position = vec4( 2., 2., 2., 1. ); gl_PointSize = 0.; return; }
            float drag = ${additive ? '0.9' : '1.6'}, e = ( 1. - exp( - drag * age ) ) / drag; vec3 p = position + vel.xyz * e; p.y -= .5 * vel.w * age * age;
            p += .1 * age * vec3( sin( age * 3.1 + info.w * 40. ), cos( age * 2.3 + info.w * 17. ) * .5, cos( age * 2.7 + info.w * 29. ) );
            vec4 mv = modelViewMatrix * vec4( p, 1. ); vC = vec4( pcol.rgb, ${additive ? '( 1. - k * k )' : 'min( 1., k * 9. ) * ( 1. - k ) * ( 1. - k ) * .55'} ); vS = info.w;
            gl_PointSize = min( info.z * ( ${additive ? '1. - .65 * k' : '.7 + 1.6 * k'} ) * scale / max( .05, - mv.z ), 420. ); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: additive ? `varying vec4 vC; void main() { float r = length( gl_PointCoord - .5 ) * 2.; if ( r > 1. ) discard; float core = exp( - r * r * 14. ), halo = pow( 1. - r, 2.5 ) * .35; gl_FragColor = vec4( vC.rgb * ( halo + core * 2.2 ) + core * core * .8, vC.a ); }`
          : `varying vec4 vC; varying float vS;${NOISE} void main() { vec2 d = gl_PointCoord - .5; float r = length( d ) * 2.; if ( r > 1. ) discard; float n = vNoise( vec3( d * 5., vS * 50. ) ) * .65 + vNoise( vec3( d * 11., vS * 90. ) ) * .35;
              float a = smoothstep( 1., .15, r + ( n - .5 ) * .9 ); gl_FragColor = vec4( vC.rgb * ( .72 + .4 * n - d.y * .25 ), vC.a * a ); }`,
        transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
      this.points = new THREE.Points(g, this.mat); this.points.frustumCulled = false; this.points.renderOrder = 5; scene.add(this.points);
      this.additive = additive; this.c = new THREE.Color();
    }
    put(x, y, z, vx, vy, vz, c, size, life, grav) {
      const i = this.i; this.i = (i + 1) % this.max; const [p, v, col, inf] = this.a;
      p.setXYZ(i, x, y, z); v.setXYZW(i, vx, vy, vz, grav); col.setXYZW(i, c.r, c.g, c.b, 1); inf.setXYZW(i, this.t, life, size, Math.random());
      this.lo = Math.min(this.lo, i); this.hi = Math.max(this.hi, i);
    }
    spawn(p, v, color, size, life, grav = 0) {
      const c = color instanceof THREE.Color ? color : this.c.set(color), r = () => Math.random() - 0.5, s = Math.hypot(v.x, v.y, v.z) * 0.5 + 0.08;
      this.put(p.x, p.y, p.z, v.x, v.y, v.z, c, size, life, grav);
      const n = this.additive ? 3 : 2; // finer sparks / puffs around every particle the game asks for
      for (let k = 0; k < n; k++) this.put(p.x + r() * size, p.y + r() * size, p.z + r() * size, v.x + r() * s, v.y + r() * s, v.z + r() * s, c, size * (this.additive ? 0.25 + Math.random() * 0.35 : 0.5 + Math.random() * 0.4), life * (0.6 + Math.random() * 0.7), grav);
    }
    update(dt) {
      this.t += dt; this.mat.uniforms.uNow.value = this.t;
      if (this.hi >= 0) { for (const a of this.a) { a.addUpdateRange(this.lo * a.itemSize, (this.hi - this.lo + 1) * a.itemSize); a.needsUpdate = true; } this.lo = this.max; this.hi = -1; }
    }
  }
  // Air: dust motes, pollen, snowfall or glowing cave spores, wrapped endlessly around the camera
  const AIR = {
    dust: { n: 1400, box: [7, 3, 7], fall: 0.015, sway: 0.12, size: 0.006, c: [1, 0.93, 0.8], a: 0.5, add: 1 }, pollen: { n: 1600, box: [16, 5, 16], fall: 0.03, sway: 0.4, size: 0.011, c: [1, 0.96, 0.75], a: 0.6, add: 1 },
    snow: { n: 14000, box: [26, 14, 26], fall: 1.15, sway: 0.5, size: 0.026, c: [0.8, 0.86, 1], a: 0.9, add: 0 }, spores: { n: 2200, box: [16, 6, 16], fall: -0.05, sway: 0.35, size: 0.012, c: [0.45, 0.8, 1], a: 0.9, add: 1 },
  };
  function makeAir(kind) {
    const A = AIR[kind], g = new THREE.BufferGeometry(), p = new Float32Array(A.n * 3); for (let i = 0; i < p.length; i++) p[i] = Math.random(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    const m = new THREE.ShaderMaterial({ uniforms: { uT: U.time, scale: { value: 500 }, B: { value: new V3(...A.box) }, C: { value: new THREE.Color(...A.c) } }, transparent: true, depthWrite: false, blending: A.add ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `uniform float uT, scale; uniform vec3 B; varying float vA; void main() { vec3 s = position, w = s * B; float h = fract( s.x * 91.7 + s.y * 37.3 );
        w.y -= uT * ${A.fall.toFixed(3)} * ( .6 + .8 * h ); w.xz += ${A.sway.toFixed(3)} * vec2( sin( uT * .7 + h * 40. ), cos( uT * .53 + h * 70. ) ) + uT * ${(A.sway * 0.35).toFixed(3)};
        w = mod( w - cameraPosition + B * .5, B ) - B * .5; vec4 mv = viewMatrix * vec4( w + cameraPosition, 1. ); vec3 e = abs( w ) / ( B * .5 ); float ed = max( e.x, max( e.y, e.z ) );
        vA = ( 1. - smoothstep( .75, 1., ed ) ) * smoothstep( .15, .5, - mv.z ) * ${A.add ? '( .35 + .65 * pow( .5 + .5 * sin( uT * 1.3 + h * 90. ), 3. ) )' : '1.'};
        float ps = ${A.size.toFixed(4)} * ( .5 + h ) * scale / max( .05, - mv.z ); vA *= min( 1., ps * ps ); gl_PointSize = clamp( ps, 1., 28. ); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA; uniform vec3 C; void main() { float r = length( gl_PointCoord - .5 ) * 2.; gl_FragColor = vec4( C, vA * ${A.a.toFixed(2)} * smoothstep( 1., .2, r ) ); }` });
    const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = 6; pts.userData.n = A.n; return pts;
  }

  // ================= SKY + IMAGE BASED LIGHT =================
  function skyDome(name, o = {}) {
    const t = photo('sky_' + name, true); t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
    const m = new THREE.MeshBasicMaterial({ map: t, side: THREE.BackSide, fog: false, depthWrite: false });
    const d = new THREE.Mesh(new THREE.SphereGeometry(o.r ?? 200, 64, 32), m); d.renderOrder = -10; d.rotation.y = o.rot ?? 0; d.onBeforeRender = (r, s, c) => {}; d.frustumCulled = false; return d;
  }
  const envs = {};
  // several brightness steps are prepared in advance so dusk can dim the ambient light
  function envFor(renderer, name, levels, o = {}) {
    const k = name + levels; if (envs[k]) return envs[k];
    const E = envs[k] = { maps: [], levels, ready: false }, pm = new THREE.PMREMGenerator(renderer), sc = new THREE.Scene();
    const m = new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: { t: { value: null }, k: { value: 1 }, tint: { value: new THREE.Color(o.tint ?? 0xffffff) }, cave: { value: name === 'cave' ? 1 : 0 } },
      vertexShader: 'varying vec3 d; varying vec2 u; void main(){ d = normalize( position ); u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1. ); }',
      fragmentShader: `varying vec3 d; varying vec2 u; uniform sampler2D t; uniform float k, cave; uniform vec3 tint; void main(){ vec3 c;
        if ( cave > .5 ) { c = mix( vec3( .05, .04, .07 ), vec3( .09, .08, .16 ), d.y * .5 + .5 ); c += vec3( .1, 1.5, 1.8 ) * pow( max( 0., dot( d, normalize( vec3( 1., .3, .4 ) ) ) ), 24. ) + vec3( 1.8, .3, 1.4 ) * pow( max( 0., dot( d, normalize( vec3( -.8, .5, -.6 ) ) ) ), 20. ) + vec3( 1.5, .9, .2 ) * pow( max( 0., dot( d, normalize( vec3( -.2, .6, 1. ) ) ) ), 30. ); }
        else { c = texture2D( t, u ).rgb; float l = max( c.r, max( c.g, c.b ) ); c *= 1. + 9. * pow( smoothstep( .75, 1., l ), 3. ); }
        gl_FragColor = vec4( c * tint * k, 1. ); }` });
    sc.add(new THREE.Mesh(new THREE.SphereGeometry(5, 48, 24), m));
    const bake = () => { E.maps.forEach(r => r.dispose()); E.maps = levels.map(l => { m.uniforms.k.value = l; return pm.fromScene(sc, 0.01, 0.1, 20); }); E.ready = true; };
    if (name === 'cave') bake(); else { const t = photo('sky_' + name, true); m.uniforms.t.value = t; if (t.image instanceof Image) bake(); else t.onReady = bake; }
    return E;
  }

  // ================= HDR PIPELINE =================
  function pipeline(renderer, scene, camera) {
    const gl = renderer.getContext(); aniso = renderer.capabilities.getMaxAnisotropy(); for (const k in texCache) { texCache[k].anisotropy = aniso; }
    const canHdr = !!gl.getExtension('EXT_color_buffer_float'); renderer.info.autoReset = true;
    const quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))), qs = new THREE.Scene(), qc = new THREE.OrthographicCamera(); quad.frustumCulled = false; qs.add(quad);
    const mk = (fs, un) => new THREE.ShaderMaterial({ uniforms: un, vertexShader: 'varying vec2 u; void main(){ u = position.xy * .5 + .5; gl_Position = vec4( position.xy, 0., 1. ); }', fragmentShader: 'varying vec2 u;\n' + fs, depthTest: false, depthWrite: false });
    const DEPTH = `uniform sampler2D tDepth; uniform vec2 nf; float vz( vec2 p ) { float d = texture2D( tDepth, p ).r; return nf.x * nf.y / ( nf.y - d * ( nf.y - nf.x ) ); }`;
    const aoM = mk(`#define N 14\n${DEPTH} uniform vec2 px, tanF; uniform float cnt;
      vec3 vp( vec2 p ) { float z = vz( p ); return vec3( ( p * 2. - 1. ) * tanF * z, - z ); }
      void main() { vec3 P = vp( u ); if ( - P.z > 60. ) { gl_FragColor = vec4( 1. ); return; }
        vec3 a = vp( u + vec2( px.x, 0. ) ) - P, b = P - vp( u - vec2( px.x, 0. ) ), c = vp( u + vec2( 0., px.y ) ) - P, d = P - vp( u - vec2( 0., px.y ) );
        vec3 n = normalize( cross( abs( a.z ) < abs( b.z ) ? a : b, abs( c.z ) < abs( d.z ) ? c : d ) );
        float R = .11 + .02 * - P.z, rp = clamp( R / ( - P.z * tanF.y * 2. ), px.y * 2., .16 ), ig = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( .06711056, .00583715 ) ) ) ), o = 0.;
        for ( int i = 0; i < N; i ++ ) { if ( float( i ) >= cnt ) break; float f = ( float( i ) + ig ) / cnt, g = ( float( i ) * 2.399963 ) + ig * 6.2832; vec2 q = u + vec2( cos( g ) * tanF.y / tanF.x, sin( g ) ) * f * rp; vec3 v = vp( q ) - P; float l = length( v );
          o += max( 0., dot( n, v / max( l, 1e-4 ) ) - .12 ) * smoothstep( R * 2.4, R * .3, l ); }
        gl_FragColor = vec4( vec3( clamp( 1. - o / cnt * 2.1, 0., 1. ) ), 1. ); }`, { tDepth: { value: null }, nf: { value: new THREE.Vector2() }, px: { value: new THREE.Vector2() }, tanF: { value: new THREE.Vector2() }, cnt: { value: 8 } });
    const blurM = mk(`${DEPTH} uniform sampler2D t; uniform vec2 px; void main() { float z = vz( u ), s = 0., w = 0.; for ( int x = -2; x < 2; x ++ ) for ( int y = -2; y < 2; y ++ ) { vec2 q = u + ( vec2( x, y ) + .5 ) * px; float k = exp( - abs( vz( q ) - z ) * 14. / ( .3 + z * .25 ) ); s += texture2D( t, q ).r * k; w += k; } gl_FragColor = vec4( vec3( s / max( w, 1e-3 ) ), 1. ); }`, { t: { value: null }, tDepth: { value: null }, nf: aoM.uniforms.nf, px: { value: new THREE.Vector2() } });
    const downM = mk(`uniform sampler2D t; uniform vec2 px; uniform float th; vec3 s( vec2 o ) { return min( texture2D( t, u + o * px ).rgb, vec3( 24. ) ); }
      void main() { vec3 c = s( vec2( 0. ) ) * 4. + s( vec2( -1. ) ) + s( vec2( 1. ) ) + s( vec2( 1., -1. ) ) + s( vec2( -1., 1. ) ); c /= 8.; if ( th > 0. ) { float l = max( c.r, max( c.g, c.b ) ); c *= smoothstep( th, th * 2.2, l ); } gl_FragColor = vec4( c, 1. ); }`, { t: { value: null }, px: { value: new THREE.Vector2() }, th: { value: 0 } });
    const upM = mk(`uniform sampler2D t; uniform vec2 px; void main() { vec3 c = vec3( 0. ); for ( int x = -1; x <= 1; x ++ ) for ( int y = -1; y <= 1; y ++ ) c += texture2D( t, u + vec2( x, y ) * px ).rgb * ( 2. - abs( float( x ) ) ) * ( 2. - abs( float( y ) ) ); gl_FragColor = vec4( c / 16., 1. ); }`, { t: { value: null }, px: { value: new THREE.Vector2() } });
    upM.blending = THREE.AdditiveBlending; upM.transparent = true;
    const outM = mk(`uniform sampler2D t, tB, tA; uniform float expo, useA, useB, uT, sat; uniform vec3 tint; uniform vec2 px;
      vec3 aces( vec3 x ) { mat3 a = mat3( .59719, .076, .0284, .35458, .90834, .13383, .04823, .01566, .83777 ), b = mat3( 1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602 ); x = a * x; x = ( x * ( x + .0245786 ) - .000090537 ) / ( x * ( .983729 * x + .432951 ) + .238081 ); return clamp( b * x, 0., 1. ); }
      void main() { vec3 c = texture2D( t, u ).rgb, bl = ( texture2D( t, u + vec2( px.x, 0. ) ).rgb + texture2D( t, u - vec2( px.x, 0. ) ).rgb + texture2D( t, u + vec2( 0., px.y ) ).rgb + texture2D( t, u - vec2( 0., px.y ) ).rgb ) * .25;
        c = max( vec3( 0. ), c + clamp( c - bl, - c * .25, c * .25 ) * .45 ); // lens sharpness
        if ( useA > .5 ) { float a = texture2D( tA, u ).r; c *= mix( vec3( a ), vec3( 1. ), clamp( c * .16, 0., .6 ) ); }
        if ( useB > .5 ) c += texture2D( tB, u ).rgb * .05;
        vec2 d = u - .5; c *= tint * expo * ( 1. - dot( d, d ) * .5 ); c = aces( c / .72 ); float l = dot( c, vec3( .2126, .7152, .0722 ) ); c = mix( vec3( l ), c, sat );
        c = mix( c * 12.92, 1.055 * pow( max( c, 1e-5 ), vec3( 1. / 2.4 ) ) - .055, step( .0031308, c ) );
        c += ( fract( sin( dot( gl_FragCoord.xy + fract( uT ) * 61., vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - .5 ) * .014 * ( 1.1 - l ); gl_FragColor = vec4( c, 1. ); }`,
      { t: { value: null }, tB: { value: null }, tA: { value: null }, expo: { value: 1 }, useA: { value: 1 }, useB: { value: 1 }, uT: U.time, sat: { value: 1.04 }, tint: { value: new THREE.Color(1, 1, 1) }, px: { value: new THREE.Vector2() } });
    const P = { exposure: 0.9, canHdr, out: outM.uniforms }; let rt, a0, a1, mips = [], W = 0, H = 0, built = '';
    const draw = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qs, qc); };
    function build(w, h, T) {
      const key = [w, h, T.msaa, T.ao > 0, T.bloom].join(); if (key === built) return; built = key; W = w; H = h; [rt, a0, a1, ...mips].forEach(r => r && r.dispose()); if (rt && rt.depthTexture) rt.depthTexture.dispose(); mips = []; a0 = a1 = null;
      const hf = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false };
      rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: T.msaa, depthBuffer: true }); rt.depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
      if (T.ao) { a0 = new THREE.WebGLRenderTarget(w >> 1, h >> 1, { depthBuffer: false }); a1 = a0.clone(); }
      if (T.bloom) for (let i = 0, x = w >> 1, y = h >> 1; i < 6 && x > 8 && y > 8; i++, x >>= 1, y >>= 1) mips.push(new THREE.WebGLRenderTarget(x, y, hf));
    }
    const v = new THREE.Vector2();
    P.render = () => {
      const T = TIERS[Q.tier]; U.time.value = performance.now() / 1000; updateFurs(camera, T.shells);
      if (!T.hdr || !canHdr) { renderer.toneMappingExposure = P.exposure; renderer.setRenderTarget(null); renderer.render(scene, camera); return; }
      renderer.getDrawingBufferSize(v); build(v.x, v.y, T); renderer.setRenderTarget(rt); renderer.render(scene, camera);
      const auto = renderer.autoClear; renderer.autoClear = false; const sm = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false;
      if (T.ao) {
        const A = aoM.uniforms; A.tDepth.value = blurM.uniforms.tDepth.value = rt.depthTexture; A.nf.value.set(camera.near, camera.far); A.px.value.set(2 / W, 2 / H); const f = Math.tan(camera.fov * Math.PI / 360); A.tanF.value.set(f * camera.aspect, f); A.cnt.value = T.ao;
        draw(aoM, a0); blurM.uniforms.t.value = a0.texture; blurM.uniforms.px.value.set(2 / W, 2 / H); draw(blurM, a1);
      }
      if (T.bloom && mips.length) {
        let src = rt; mips.forEach((m, i) => { downM.uniforms.t.value = src.texture; downM.uniforms.px.value.set(1 / src.width, 1 / src.height); downM.uniforms.th.value = i ? 0 : 1.1; draw(downM, m); src = m; });
        for (let i = mips.length - 1; i > 0; i--) { upM.uniforms.t.value = mips[i].texture; upM.uniforms.px.value.set(1 / mips[i].width, 1 / mips[i].height); draw(upM, mips[i - 1]); }
      }
      const O = outM.uniforms; O.t.value = rt.texture; O.tA.value = a1 && a1.texture; O.tB.value = mips[0] && mips[0].texture; O.useA.value = T.ao ? 1 : 0; O.useB.value = mips.length ? 1 : 0; O.expo.value = P.exposure; O.px.value.set(1 / W, 1 / H); draw(outM, null);
      renderer.autoClear = auto; renderer.shadowMap.autoUpdate = sm;
    };
    return P;
  }

  return { THREE, U, Q, TIERS, NOISE, patch, photo, surf, water, sculpt, wet, eyeball, leafGeometry, leafMat, whorlGeometry, needleMat, makeGrass, Particles, makeAir, skyDome, envFor, pipeline, furs };
};

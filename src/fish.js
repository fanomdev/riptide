/**
 * Sea life in the water column: schools of small fish, colourful reef fish, a few bigger
 * gliding fish, and drifting jellyfish.
 *
 * Each school is its own InstancedMesh on a shared kind of fish geometry, bounding-sphere
 * culled against the camera frustum: a school behind or outside the view is neither
 * animated nor drawn. A school is an ellipsoid cloud of fish that swims around a slowly
 * wandering centre which keeps near the camera, so there is always life around the diver;
 * each fish circles inside the cloud at its own rate and bobs on its own rhythm, so the
 * school wheels and shifts like a real shoal. Heading and pitch come from each fish's recent movement, and its tail
 * beats in the vertex stage from the shared clock.
 *
 * Everything is ordinary scene geometry with fog-aware materials and is only visible
 * under water (the camera above the surface does not see into the depths), so nothing
 * changes above the water.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SEABED_Y } from './waves.js';
import { clamp, damp } from './math.js';
import { view } from './viewCull.js';
import { LIGHT_GLSL, FISH_KEY_BASE, FISH_KEY_SHAFT } from './underwater/light.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function mergeParts(parts) {
  return mergeGeometries(parts, false);
}

/** Flat polygon in the XY plane (double-sided material draws both faces), with a colour. */
function fin(verts, color) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((verts.length / 3) * 2), 2));
  g.computeVertexNormals();
  const n = verts.length / 3;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = color[0]; col[i * 3 + 1] = color[1]; col[i * 3 + 2] = color[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/**
 * A fish of unit length facing +x (nose at x = +0.5, tail tip at x = -0.5).
 * Vertex colours give countershading: dark back, pale belly, brighter fins.
 */
function buildFish(kind) {
  const spec = {
    slim: { len: 0.94, h: 0.25, w: 0.10, tail: 0.30, tailH: 0.26, dorsal: 0.11, eye: 0.030 },
    reef: { len: 0.84, h: 0.56, w: 0.13, tail: 0.28, tailH: 0.36, dorsal: 0.24, eye: 0.045 },
    big: { len: 0.92, h: 0.36, w: 0.19, tail: 0.34, tailH: 0.32, dorsal: 0.16, eye: 0.032 },
  }[kind];

  // ---- body: a tapered, slightly flattened egg ----
  const body = new THREE.SphereGeometry(0.5, 14, 9);
  const bp = body.attributes.position;
  const bodyLen = spec.len * 0.84;
  const xTail = spec.len * 0.42;
  for (let i = 0; i < bp.count; i++) {
    const ux = bp.getX(i) * 2, uy = bp.getY(i) * 2, uz = bp.getZ(i) * 2;   // unit sphere
    const f = (ux + 1) * 0.5;                                             // 0 tail end .. 1 nose
    const taper = 0.26 + 0.74 * Math.pow(f, 0.62);                        // slim toward the tail
    const shoulder = Math.sin(Math.pow(f, 0.8) * Math.PI) * 0.10;         // full at the shoulders
    const hh = spec.h * 0.5 * (taper + shoulder);
    const ww = spec.w * 0.5 * (taper + shoulder * 0.6);
    // arched back, belly tucked slightly up toward the tail
    const arch = spec.h * 0.06 * Math.sin(f * Math.PI);
    bp.setXYZ(i, ux * bodyLen, uy * hh + arch, uz * ww);
  }
  body.computeVertexNormals();
  const bodyCol = new Float32Array(bp.count * 3);
  const cNormal = body.attributes.normal;
  for (let i = 0; i < bp.count; i++) {
    const ny = cNormal.getY(i);
    const back = sstep(0.05, 0.85, ny);                  // 1 on the top of the back
    const v = 0.58 + 0.62 * (1 - back);                  // dark back, light belly
    bodyCol[i * 3] = v * 0.96; bodyCol[i * 3 + 1] = v; bodyCol[i * 3 + 2] = v * 1.03;
  }
  body.setAttribute('color', new THREE.BufferAttribute(bodyCol, 3));
  const parts = [body.index ? body.toNonIndexed() : body];

  // ---- tail fin: forked fan in the XY plane ----
  const xt = -xTail + 0.04, xTip = -0.5;
  const tH = spec.tailH * 0.5;
  const xMid = xt - (xt - xTip) * 0.55;
  const tailCol = [1.02, 1.02, 1.05];
  parts.push(fin([
    xt, 0.02, 0,  xTip, tH, 0,  xMid, 0.035, 0,
    xt, -0.02, 0,  xMid, -0.035, 0,  xTip, -tH, 0,
  ], tailCol));

  // ---- dorsal fin along the back ----
  const backY = (f) => spec.h * 0.5 * (0.26 + 0.74 * Math.pow(f, 0.62) + Math.sin(Math.pow(f, 0.8) * Math.PI) * 0.10)
    + spec.h * 0.06 * Math.sin(f * Math.PI);
  const fx = (f) => (f * 2 - 1) * bodyLen;
  const fA = 0.72, fB = 0.36, fC = 0.44;
  parts.push(fin([
    fx(fA), backY(fA) - 0.015, 0,   fx(fC), backY(fC) + spec.dorsal, 0,   fx(fB), backY(fB) - 0.015, 0,
  ], [1.0, 1.0, 1.04]));
  // anal fin below
  const bellyY = (f) => -(spec.h * 0.5 * (0.26 + 0.74 * Math.pow(f, 0.62) + Math.sin(Math.pow(f, 0.8) * Math.PI) * 0.10))
    + spec.h * 0.06 * Math.sin(f * Math.PI);
  const aA = 0.42, aB = 0.24, aC = 0.33;
  parts.push(fin([
    fx(aA), bellyY(aA) + 0.015, 0,  fx(aB), bellyY(aB) + 0.015, 0,  fx(aC), bellyY(aC) - spec.dorsal * 0.8, 0,
  ], [0.98, 0.98, 1.0]));

  // ---- pectoral fins on the flanks ----
  for (const side of [-1, 1]) {
    const px = fx(0.64), py = -spec.h * 0.05, pz = side * spec.w * 0.42;
    const sweep = -bodyLen * 0.34, drop = -spec.h * 0.20, out = side * spec.h * 0.26;
    parts.push(fin([
      px, py, pz,   px + sweep * 0.5, py + drop, pz + out * 0.6,   px + sweep, py + drop * 0.3, pz + out,
    ], [0.94, 0.95, 0.98]));
  }

  // ---- eyes: two small dark beads that catch the light ----
  for (const side of [-1, 1]) {
    const f = 0.88;
    const eye = new THREE.SphereGeometry(spec.eye, 6, 4);
    const ep = eye.attributes.position;
    const ec = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) { ec[i * 3] = 0.16; ec[i * 3 + 1] = 0.17; ec[i * 3 + 2] = 0.20; }
    eye.setAttribute('color', new THREE.BufferAttribute(ec, 3));
    eye.translate(fx(f), backY(f) * 0.28, side * spec.w * 0.40);
    parts.push(eye.index ? eye.toNonIndexed() : eye);
  }

  const geo = mergeParts(parts);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Jellyfish: a translucent bell with hanging tentacles and frilly arms. Natural height ~1.5. */
function buildJelly() {
  const parts = [];
  const bell = new THREE.SphereGeometry(0.52, 18, 11, 0, Math.PI * 2, 0, Math.PI * 0.56);
  const bp = bell.attributes.position;
  for (let i = 0; i < bp.count; i++) {
    const x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
    const r = Math.hypot(x, z);
    const ang = Math.atan2(z, x);
    // gentle scalloped rim and a fuller crown
    const scallop = 1 + 0.06 * Math.sin(ang * 8) * sstep(0.15, 0.4, r - 0.2 * (1 - y * 2)) * 0.6;
    bp.setXYZ(i, x * scallop, y * 0.80 - 0.34, z * scallop);
  }
  bell.computeVertexNormals();
  const bc = new Float32Array(bp.count * 3);
  for (let i = 0; i < bp.count; i++) {
    const y = bp.getY(i);
    const v = 0.85 + 0.45 * sstep(-0.35, 0.12, y);
    bc[i * 3] = v * 1.06; bc[i * 3 + 1] = v * 0.92; bc[i * 3 + 2] = v * 1.04;
  }
  bell.setAttribute('color', new THREE.BufferAttribute(bc, 3));
  parts.push(bell.index ? bell.toNonIndexed() : bell);

  // hanging tentacles around the rim
  const rnd = rng(77);
  const strand = (x0, z0, len, w, segs, curl, bright) => {
    const pos = [], uv = [];
    let px = x0, pz = z0;
    const ph = rnd() * 6.28;
    const ring = [];
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const y = -0.30 - f * len;
      const sw = Math.sin(f * 5.0 + ph) * 0.07 * f;
      const rx = px + sw, rz = pz + Math.cos(f * 4.0 + ph) * 0.06 * f;
      const ww = w * (1 - f * 0.8);
      const dx = Math.cos(f * curl + ph), dz = Math.sin(f * curl + ph);
      ring.push({ x: rx + dx * ww, y, z: rz + dz * ww, lx: rx - dx * ww, lz: rz - dz * ww });
    }
    for (let s = 0; s < segs; s++) {
      const a = ring[s], c = ring[s + 1];
      pos.push(a.x, a.y, a.z, c.x, c.y, c.z, a.lx, a.y, a.lz, a.lx, a.y, a.lz, c.x, c.y, c.z, c.lx, c.y, c.lz);
      uv.push(0, s, 0, s + 1, 1, s, 1, s, 0, s + 1, 1, s + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    const col = new Float32Array((pos.length / 3) * 3);
    for (let i = 0; i < pos.length / 3; i++) {
      const f = clamp01((-0.30 - pos[i * 3 + 1]) / len);
      const v = bright * (1.05 - 0.45 * f);
      col[i * 3] = v * 1.04; col[i * 3 + 1] = v * 0.90; col[i * 3 + 2] = v * 1.02;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(g);
  };
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + rnd() * 0.3;
    const r = 0.40 + rnd() * 0.06;
    strand(Math.cos(a) * r, Math.sin(a) * r, 0.62 + rnd() * 0.55, 0.030 + rnd() * 0.014, 6, 2.5 + rnd() * 2.0, 0.92);
  }
  // frilly oral arms under the bell
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.6;
    strand(Math.cos(a) * 0.10, Math.sin(a) * 0.10, 0.50 + rnd() * 0.2, 0.075, 5, 4.0 + rnd() * 2.0, 1.10);
  }
  const geo = mergeParts(parts);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Tail-beat in the vertex stage, and the Blue Hour fish key in the fragment stage: the
 * fish's world position is tested against the same shaft light that drives the god-ray
 * march, so each fish brightens as it swims through a beam (x 0.92 + 1.5 * shaft).
 */
function wiggleFish(material, shared, key) {
  const light = shared.light;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFishTime = shared.uFishTime;
    for (const name of Object.keys(light)) shader.uniforms[name] = light[name];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uFishTime;\nattribute vec2 aFish;\nvarying vec3 vFishWorld;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        transformed.z += sin(uFishTime * aFish.y + aFish.x + position.x * 5.5) * 0.085 * smoothstep(0.30, -0.55, position.x);
      `)
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          vFishWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vFishWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFishWorld;
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform float uSurfaceY;
        uniform int uPattern;
        uniform int uCausticMode;
        ${LIGHT_GLSL}
      `)
      .replace('vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;', `vec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;
        float fishShaft = shaftLightAt(vFishWorld);
        outgoingLight *= ${FISH_KEY_BASE.toFixed(2)} + ${FISH_KEY_SHAFT.toFixed(2)} * fishShaft;
      `);
  };
  material.customProgramCacheKey = () => 'sealife-fish-' + key + '-shaft';
  return material;
}

/** Jellyfish pulse: the bell squeezes and relaxes, the tentacles trail and sway. */
function pulseJelly(material, shared) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uJellyTime = shared.uJellyTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uJellyTime;\nattribute float aJelly;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float jPulse = sin(uJellyTime * 1.9 + aJelly);
        transformed.y *= 1.0 + 0.12 * jPulse;
        transformed.xz *= 1.0 - 0.085 * jPulse;
        float jHang = clamp(-position.y, 0.0, 1.6);
        transformed.x += sin(uJellyTime * 1.15 + aJelly * 1.7 + position.y * 2.4) * 0.075 * jHang;
        transformed.z += cos(uJellyTime * 0.95 + aJelly * 2.3 + position.y * 2.0) * 0.065 * jHang;
      `);
  };
  material.customProgramCacheKey = () => 'sealife-jelly-pulse';
  return material;
}

const KIND_CAP = { slim: 220, reef: 110, big: 24, jelly: 12 };

export function createFish(scene, light = null) {
  const group = new THREE.Group();
  group.name = 'sealife';
  scene.add(group);

  // The light uniforms belong to the app (shared with the god-ray march in cameraLens).
  // A private fallback keeps the fish key working when the fish are created on their own.
  const fishLight = light || {
    uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 0.4, -1).normalize() },
    uPattern: { value: 0 }, uCausticMode: { value: 0 }, uSurfaceY: { value: 0 },
  };
  const shared = { uFishTime: { value: 0 }, uJellyTime: { value: 0 }, light: fishLight };
  const rnd = rng(48271);

  // ---- fish kinds: one geometry per kind; every school gets its own InstancedMesh ----
  const fishMat = wiggleFish(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.38, metalness: 0.22, side: THREE.DoubleSide, color: new THREE.Color('#e9f2f5'),
  }), shared, 'pbr');
  const buckets = {};
  for (const kind of ['slim', 'reef', 'big']) {
    const geo = buildFish(kind);
    buckets[kind] = {
      kind, geo, used: 0, meshes: [],
      tris: (geo.index ? geo.index.count : geo.attributes.position.count) / 3,
    };
  }

  // ---- jellyfish bucket ----
  const jellyGeo = buildJelly();
  const jellyA = new Float32Array(KIND_CAP.jelly);
  jellyGeo.setAttribute('aJelly', new THREE.InstancedBufferAttribute(jellyA, 1));
  const jellyMat = pulseJelly(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.28, metalness: 0.0, side: THREE.DoubleSide,
    transparent: true, opacity: 0.50, depthWrite: false, color: new THREE.Color('#fff0fa'),
    emissive: new THREE.Color('#ff8fcf'), emissiveIntensity: 0.30,
  }), shared);
  const jellies = new THREE.InstancedMesh(jellyGeo, jellyMat, KIND_CAP.jelly);
  jellies.name = 'jellyfish';
  jellies.count = 0;
  jellies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  jellies.frustumCulled = true;
  jellies.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 60);
  jellies.renderOrder = 2;
  group.add(jellies);

  // ---- schools ----
  const fish = [];          // every fish record
  const schools = [];
  const jelly = [];         // jellyfish records

  function addSchool(kind, count, cfg) {
    const b = buckets[kind];
    // One instanced draw per school so the frustum can cull it whole.
    const geo = b.geo.clone();
    const fishA = new Float32Array(count * 2);
    geo.setAttribute('aFish', new THREE.InstancedBufferAttribute(fishA, 2));
    const mesh = new THREE.InstancedMesh(geo, fishMat, count);
    mesh.name = `fish-${kind}-${schools.length}`;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = true;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
    mesh.count = 0;
    group.add(mesh);
    // The school's own world-space sphere drives its view state (see viewCull.js).
    const sphere = new THREE.Sphere(new THREE.Vector3(), 0);
    const s = {
      kind, count, bucket: b, mesh, geo, fishA, cols: cfg.cols, cx: 0, cy: -18, cz: 0, ready: false,
      ox: cfg.ox, oz: cfg.oz, dy: cfg.dy, phase: rnd() * 6.28,
      radius: cfg.radius, sw: cfg.sw || 0.16, depth: cfg.depth || 4,
      fish: [], reach: Math.hypot(cfg.radius[0], cfg.radius[1], cfg.radius[2]) + 1.3, sphere,
    };
    for (let i = 0; i < count; i++) {
      // even scatter inside a squashed ellipsoid
      const a = rnd() * Math.PI * 2;
      const c = Math.acos(2 * rnd() - 1);
      const r = Math.cbrt(rnd()) * 0.92;
      const ox = Math.sin(c) * Math.cos(a) * s.radius[0] * r;
      const oy = Math.cos(c) * s.radius[1] * r;
      const oz = Math.sin(c) * Math.sin(a) * s.radius[2] * r;
      const slot = i;
      const col = s.cols[Math.floor(rnd() * s.cols.length) % s.cols.length];
      mesh.setColorAt(slot, new THREE.Color(col));
      fishA[slot * 2] = rnd() * 6.28;
      fishA[slot * 2 + 1] = 9.0 + rnd() * 5.0;           // tail-beat rate (rad/s)
      const rec = {
        school: s, slot, ox, oy, oz,
        size: cfg.size[0] + rnd() * (cfg.size[1] - cfg.size[0]),
        orbit: 0.55 + rnd() * 0.55, phase: rnd() * 6.28, bob: 0.20 + rnd() * 0.35, bobW: 1.1 + rnd() * 1.4,
        bx: (rnd() - 0.5) * 0.5, bz: (rnd() - 0.5) * 0.5,
        px: 0, py: 0, pz: 0, first: true, yaw: 0, pitch: 0,
      };
      s.fish.push(rec);
      fish.push(rec);
    }
    b.used += count;
    b.meshes.push(mesh);
    mesh.count = count;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    fishA.needsUpdate = true;
    schools.push(s);
    view.add({ name: mesh.name, kind: 'school', sphere, active: () => underNow > 0.02, apply: (on) => { mesh.visible = on; } });
    return s;
  }

  // small blue-silver shoals
  addSchool('slim', 28, { cols: ['#a8cbe8', '#bfdcf0', '#8ab4d8', '#d3e6f2'], size: [0.36, 0.56], ox: -22, oz: 16, dy: -6, radius: [3.4, 1.4, 2.6], sw: 0.20 });
  addSchool('slim', 24, { cols: ['#9cc4e2', '#c4dff0', '#7fa9cf', '#d9ead4'], size: [0.34, 0.52], ox: 26, oz: 8, dy: -14, radius: [3.0, 1.2, 2.2], sw: 0.17 });
  addSchool('slim', 26, { cols: ['#b4d2ea', '#93bcd9', '#e0ecf4', '#a8cfe0'], size: [0.38, 0.58], ox: 8, oz: 30, dy: -22, radius: [3.8, 1.5, 3.0], sw: 0.19 });
  addSchool('slim', 22, { cols: ['#f2d27a', '#f5dc8f', '#efc45f', '#f8e6a8'], size: [0.34, 0.50], ox: -14, oz: -28, dy: -11, radius: [3.1, 1.2, 2.4], sw: 0.21 });
  // colourful reef fish
  addSchool('reef', 16, { cols: ['#ffd23f', '#ffb02e', '#ffe066', '#ff8c42'], size: [0.44, 0.66], ox: 14, oz: -16, dy: -5, radius: [2.6, 0.9, 2.2], sw: 0.16 });
  addSchool('reef', 14, { cols: ['#ff6f91', '#ff8fab', '#ff4f7d', '#ffa07a'], size: [0.42, 0.62], ox: -26, oz: -12, dy: -16, radius: [2.4, 0.8, 2.0], sw: 0.14 });
  addSchool('reef', 14, { cols: ['#4fd6c4', '#3fc0e0', '#6ae0c8', '#2aa8d8'], size: [0.40, 0.60], ox: 30, oz: 26, dy: -24, radius: [2.5, 0.9, 2.1], sw: 0.15 });
  addSchool('reef', 14, { cols: ['#c48bff', '#a66bff', '#f0a0ff', '#ff9ad5'], size: [0.42, 0.62], ox: -6, oz: 34, dy: -9, radius: [2.3, 0.8, 2.0], sw: 0.13 });
  // a few bigger fish gliding through on their own
  addSchool('big', 3, { cols: ['#8fa8b8', '#a8bcc8', '#7c96a8'], size: [1.5, 2.1], ox: -10, oz: 12, dy: -12, radius: [3.2, 1.0, 3.2], sw: 0.11 });
  addSchool('big', 2, { cols: ['#a8b48f', '#93a37f'], size: [1.4, 1.9], ox: 22, oz: -14, dy: -20, radius: [2.0, 0.6, 2.0], sw: 0.10 });
  addSchool('big', 2, { cols: ['#d8a86b', '#c99458'], size: [1.3, 1.7], ox: -28, oz: 30, dy: -26, radius: [2.2, 0.6, 2.2], sw: 0.09 });

  const JELLY_COLS = ['#ff9ad5', '#d7a6ff', '#8fd8ff', '#ffb7c9', '#c0f0ff'];
  for (let i = 0; i < 8; i++) {
    const slot = i;
    jellies.setColorAt(slot, new THREE.Color(JELLY_COLS[i % JELLY_COLS.length]));
    jellyA[slot] = rnd() * 6.28;
    const a = (i / 8) * Math.PI * 2 + rnd() * 0.6;
    const rad = 12 + rnd() * 18;
    jelly.push({
      slot, ox: Math.cos(a) * rad, oz: Math.sin(a) * rad, dy: -8 + rnd() * 22,
      size: 1.4 + rnd() * 1.5, yaw: rnd() * 6.28, yawW: (rnd() - 0.5) * 0.12,
      phase: rnd() * 6.28, wob: 0.7 + rnd() * 0.7, lean: 0.18 + rnd() * 0.16, bob: 0.30 + rnd() * 0.3,
    });
  }
  jellies.count = jelly.length;
  jellies.instanceColor.needsUpdate = true;

  let total = 0;
  for (const k of Object.keys(buckets)) total += buckets[k].used;
  const stats = {
    fish: total, schools: schools.length, jellies: jelly.length,
    slim: buckets.slim.used, reef: buckets.reef.used, big: buckets.big.used,
    triangles: Math.round(buckets.slim.used * buckets.slim.tris + buckets.reef.used * buckets.reef.tris
      + buckets.big.used * buckets.big.tris + jelly.length * (jellyGeo.index ? jellyGeo.index.count : jellyGeo.attributes.position.count) / 3),
  };

  // Instance colours and fish attributes are uploaded once here; positions are written
  // every frame for whichever schools the camera can see.
  for (const k of Object.keys(buckets)) {
    for (const mesh of buckets[k].meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.geometry.computeBoundingSphere();
    }
  }
  jellyGeo.attributes.aJelly.needsUpdate = true;

  // The view culler (viewCull.js) builds this frame's frustum; sea life only lives
  // below the waterline, so the schools and jelly drift wait in pending above it.
  let underNow = 0;
  view.add({
    name: 'jellyfish', kind: 'jellies', sphere: jellies.boundingSphere,
    active: () => underNow > 0.02, apply: (on) => { jellies.visible = on; },
  });

  const dummy = new THREE.Object3D();
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3();
  const camPrev = new THREE.Vector3();
  let hasCam = false;

  /** Position of a fish in its school cloud at time t (centre taken from the school). */
  function fishPos(f, t, out) {
    const s = f.school;
    const ca = Math.cos(Math.sin(t * 0.11 + s.phase) * 0.85);
    const sa = Math.sin(Math.sin(t * 0.11 + s.phase) * 0.85);
    const wob = Math.sin(t * f.orbit + f.phase);
    const wob2 = Math.cos(t * f.orbit * 0.73 + f.phase * 1.3);
    out.set(
      s.cx + (f.ox + f.bx * wob) * ca - (f.oz + f.bz * wob2) * sa,
      s.cy + f.oy + f.bob * Math.sin(t * f.bobW + f.phase * 1.7),
      s.cz + (f.ox + f.bx * wob) * sa + (f.oz + f.bz * wob2) * ca
    );
    return out;
  }

  function update(dt, time, sky, camera, under = 0) {
    shared.uFishTime.value = time;
    shared.uJellyTime.value = time;
    underNow = under;
    group.visible = under > 0.02;            // sea life belongs to the water only
    if (!group.visible || !camera) return;
    const step = Math.min(Math.max(dt, 0), 0.05);
    const cam = camera.position;
    if (!hasCam) { camPrev.copy(cam); hasCam = true; }
    const camVX = step > 0 ? (cam.x - camPrev.x) / step : 0, camVZ = step > 0 ? (cam.z - camPrev.z) / step : 0;
    camPrev.copy(cam);

    // ---- school centres drift around the camera's patch of water ----
    const topLimit = -3.5, bottomLimit = SEABED_Y + 5;
    for (const s of schools) {
      const swT = time * 0.21 + s.phase;
      const tx = cam.x + s.ox + Math.sin(swT) * 9 + Math.sin(swT * 0.47 + 1.3) * 5;
      const tz = cam.z + s.oz + Math.cos(swT * 0.83) * 9 + Math.sin(swT * 0.39) * 5;
      const ty = clamp(cam.y + s.dy + Math.sin(swT * 0.61 + 2.1) * s.depth, bottomLimit, topLimit);
      if (!s.ready) { s.cx = tx; s.cy = ty; s.cz = tz; s.ready = true; }
      // follow the player's patch quickly when they travel, otherwise ease along
      const far = Math.hypot(cam.x - s.cx, cam.z - s.cz) > 80;
      const rate = far ? 2.2 : 0.45;
      s.cx = damp(s.cx, tx, rate, step);
      s.cy = damp(s.cy, ty, 0.6, step);
      s.cz = damp(s.cz, tz, rate, step);
    }

    // ---- publish each school's sphere, then write only the schools the camera can see.
    // The view culler already owns each school's show/hide state; a school whose centre
    // has just drifted into view is picked up here and woken by the culler next frame.
    const h = 0.07;
    for (const s of schools) {
      s.sphere.center.set(s.cx, s.cy, s.cz);
      s.sphere.radius = s.reach;
      s.mesh.boundingSphere.copy(s.sphere);
      if (!s.mesh.visible) continue;
      for (const f of s.fish) {
        fishPos(f, time, v0);
        fishPos(f, time - h, v1);
        const dx = (v0.x - v1.x) / h, dy = (v0.y - v1.y) / h, dz = (v0.z - v1.z) / h;
        const hs = Math.hypot(dx, dz);
        // soft heading: ease toward the direction of travel so turns are smooth, not jerky
        if (hs > 0.05) {
          const raw = Math.atan2(-dz, dx);
          if (f.first) f.yaw = raw;
          let d = raw - f.yaw;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          f.yaw += d * Math.min(1, step * 7.0);
        }
        const pitchRaw = Math.atan2(dy, Math.max(hs, 0.05)) * 0.75;
        f.pitch = damp(f.pitch, clamp(pitchRaw, -0.5, 0.5), 5.0, step);
        f.first = false;

        dummy.position.set(v0.x, v0.y, v0.z);
        dummy.rotation.set(0, f.yaw, f.pitch, 'YZX');
        dummy.scale.setScalar(f.size);
        dummy.updateMatrix();
        s.mesh.setMatrixAt(f.slot, dummy.matrix);
      }
      s.mesh.instanceMatrix.needsUpdate = true;
    }

    // ---- jellyfish drift slowly around and lean into their stroke ----
    for (const j of jelly) {
      const a = time * 0.055 * (0.6 + j.wob * 0.5) + j.phase;
      const x = cam.x + Math.cos(a) * 13 + Math.sin(time * 0.21 + j.phase) * j.wob * 2.2 + j.ox * 0.5;
      const z = cam.z + Math.sin(a) * 13 + Math.cos(time * 0.17 + j.phase * 1.4) * j.wob * 2.2 + j.oz * 0.5;
      const y = clamp(cam.y + j.dy + Math.sin(time * 0.33 + j.phase) * 2.2 + Math.sin(time * 1.9 + j.phase) * j.bob,
        bottomLimit, topLimit - 1.0);
      const yaw = j.yaw + time * j.yawW;
      const tilt = j.lean + Math.sin(time * 1.9 + j.phase) * 0.07;
      dummy.position.set(x, y, z);
      dummy.rotation.set(tilt, yaw, 0.16 * Math.sin(time * 0.5 + j.phase), 'YXZ');
      dummy.scale.setScalar(j.size);
      dummy.updateMatrix();
      jellies.setMatrixAt(j.slot, dummy.matrix);
    }
    jellies.instanceMatrix.needsUpdate = true;
    jellies.boundingSphere.center.set(cam.x, cam.y - 4, cam.z);
  }

  return {
    group,
    shared,
    buckets,
    schools,
    jellies,
    stats,
    meshes: [...Object.values(buckets).flatMap((b) => b.meshes), jellies],
    update,
    get visible() { return group.visible; },
  };
}

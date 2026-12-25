/**
 * Reef on the seabed: boulders, corals, sea fans, tube sponges, sea grass, starfish,
 * urchins and a few streams of bubbles rising from the sand.
 *
 * Like the kelp forest, the reef is scattered at random but fixed in the world: a 13 x 13
 * window of 18 m cells around the camera, where each cell's contents are hashed from its
 * integer coordinates so every cell always holds the same rocks and life in the same
 * spots. Cells that roll a boulder anchor their corals around it, so coral, rock and
 * grass gather into reef patches with open sand between them.
 *
 * Every kind of life is one shared BufferGeometry drawn as a single InstancedMesh with a
 * per-instance colour, normalised to unit height so an instance's scale is simply its
 * height in metres. Sea fans and grass sway in the vertex stage from the shared clock.
 * Bubbles are one small point cloud seen only under water. Nothing here is visible from
 * the boat, so the above-water picture is untouched, and the whole reef costs a dozen
 * draw calls.
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { SEABED_Y } from './waves.js';
import { view } from './viewCull.js';
import { quality } from './quality.js';

const CELL = 18;               // metres per reef cell
const GRID = 13;               // cells across the window
const HALF = (GRID - 1) / 2;
const CAP = GRID * GRID * 3 + 8;   // instances per kind (worst case: 3 in every cell)

const MAX_STREAMS = 8;
const PER_STREAM = 12;
const MAX_BUBBLES = MAX_STREAMS * PER_STREAM;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Deterministic float in [0, 1) from a world cell and a salt; keeps the reef world-fixed. */
function cellHash(ix, iz, salt) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Small seeded generator for the shapes of individual rocks, corals and shells. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function part(g) { return g.index ? g.toNonIndexed() : g; }

function mergeParts(parts) {
  const g = mergeGeometries(parts.map(part), false);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Scale a geometry so its height is exactly 1, centred in x/z with its base on y = 0. */
function fitUnit(geo) {
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const s = 1 / Math.max(bb.max.y - bb.min.y, 1e-3);
  geo.translate(-(bb.min.x + bb.max.x) * 0.5, -bb.min.y, -(bb.min.z + bb.max.z) * 0.5);
  geo.scale(s, s, s);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Write a per-vertex colour (a linear multiplier; the instance colour supplies the hue). */
function colorize(geo, fn) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const c = fn(pos.getX(i), pos.getY(i), pos.getZ(i));
    arr[i * 3] = c[0]; arr[i * 3 + 1] = c[1]; arr[i * 3 + 2] = c[2];
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

// ------------------------------------------------------------------ geometry makers

/** Weathered boulder: a noise-displaced icosahedron, smoothed, with algae on its back. */
function makeRock(seed) {
  const rnd = rng(seed);
  const ph = [rnd() * 6.283, rnd() * 6.283, rnd() * 6.283, rnd() * 6.283, rnd() * 6.283];
  const g = new THREE.IcosahedronGeometry(1, 3);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, y, z) || 1;
    const nx = x / r, ny = y / r, nz = z / r;
    const d = 1.0
      + 0.20 * Math.sin(nx * 2.6 + ph[0]) * Math.sin(ny * 2.2 + ph[1]) * Math.sin(nz * 2.9 + ph[2])
      + 0.11 * Math.sin(nx * 4.7 + ph[3]) * Math.sin(nz * 5.1 + ph[0])
      + 0.06 * Math.sin(ny * 7.3 + ph[2]) * Math.sin(nx * 6.1 + ph[1])
      + 0.03 * Math.sin(nx * 13.0 + ph[4]) * Math.cos(nz * 11.0 + ph[1])
      + 0.018 * Math.sin(ny * 21.0 + ph[3]) * Math.sin(nz * 19.0 + ph[0]);
    // bedded strata: a couple of shallow ledges
    const ledge = 0.045 * Math.sin(ny * 6.0 + ph[3] + 0.6 * Math.sin(nx * 2.4 + nz * 2.0));
    const rr = d + ledge;
    // heavy shoulder, flattened base
    const yy = ny * rr * (ny < 0 ? 0.66 : 0.92) - (ny < -0.2 ? 0.06 : 0);
    p.setXYZ(i, nx * rr, yy, nz * rr);
  }
  const m = mergeVertices(g, 1e-4);
  m.computeVertexNormals();
  colorize(m, (x, y, z) => {
    const up = sstep(-0.15, 0.62, y);
    const grain = 0.86 + 0.14 * Math.sin(x * 9.1 + seed) * Math.sin(z * 8.3 + y * 7.0 + seed * 2.0)
      + 0.06 * Math.sin(x * 27.0 + z * 23.0 + y * 31.0);
    // pale stone with green-brown algae creeping over the top where the light falls
    const r = (0.60 - 0.13 * up) * grain;
    const gc = (0.60 + 0.10 * up) * grain;
    const b = (0.56 - 0.16 * up) * grain;
    return [r, gc, b];
  });
  m.computeBoundingBox();
  m.computeBoundingSphere();
  return m;
}

/** Branching coral: a trunk that forks three times into rounded, tapering polyp tips. */
function makeBranchCoral(seed) {
  const rnd = rng(seed);
  const parts = [];
  const up = new THREE.Vector3(0, 1, 0);
  const grow = (base, dir, len, rad, depth) => {
    const g = new THREE.CylinderGeometry(rad * 0.66, rad, len, 6, 1, false);
    const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
    const m = new THREE.Matrix4().compose(base.clone().addScaledVector(dir, len * 0.5), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    parts.push(g);
    const tip = base.clone().addScaledVector(dir, len * 0.95);
    // a small knob caps every tip so branches end in rounded polyps rather than flat cuts
    const knob = new THREE.SphereGeometry(rad * 0.70, 6, 4);
    knob.translate(tip.x, tip.y, tip.z);
    parts.push(knob);
    if (depth >= 3) return;
    const kids = depth === 0 ? 4 : 3;
    const a = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const u = new THREE.Vector3().crossVectors(dir, a).normalize();
    const v = new THREE.Vector3().crossVectors(dir, u).normalize();
    const a0 = rnd() * Math.PI * 2;
    for (let i = 0; i < kids; i++) {
      const ang = a0 + (i / kids) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
      const spread = 0.50 + rnd() * 0.30;
      const nd = dir.clone().multiplyScalar(Math.cos(spread))
        .addScaledVector(u, Math.cos(ang) * Math.sin(spread))
        .addScaledVector(v, Math.sin(ang) * Math.sin(spread));
      nd.y = Math.max(nd.y, 0.10);
      nd.normalize();
      grow(tip, nd, len * (0.60 + rnd() * 0.18), rad * 0.68, depth + 1);
    }
  };
  grow(new THREE.Vector3(0, 0, 0), up.clone(), 0.36, 0.105, 0);
  const geo = fitUnit(mergeParts(parts));
  colorize(geo, (x, y, z) => {
    const t = sstep(0.10, 0.95, y);
    const n = 0.86 + 0.14 * Math.sin(x * 41.0 + y * 27.0 + z * 33.0);
    const v = (0.50 + 0.66 * t) * n;                  // dark holdfast, luminous tips
    return [v * (0.94 + 0.12 * t), v, v * (0.96 - 0.10 * t)];
  });
  return geo;
}

/** Table coral: a stalk carrying tiered, wavy-edged plates. */
function makeTableCoral(seed) {
  const rnd = rng(seed);
  const parts = [];
  parts.push(new THREE.CylinderGeometry(0.085, 0.12, 0.56, 8, 1, false).translate(0, 0.28, 0));
  for (let i = 0; i < 3; i++) {
    const r = 0.46 - i * 0.11 + rnd() * 0.05;
    const cy = 0.50 + i * 0.15 + rnd() * 0.03;
    const ox = (rnd() - 0.5) * 0.22, oz = (rnd() - 0.5) * 0.22;
    const plate = new THREE.CylinderGeometry(r, r * 0.84, 0.07, 20, 2, false);
    const p = plate.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), z = p.getZ(k), yy = p.getY(k);
      const rad = Math.hypot(x, z);
      const ang = Math.atan2(z, x);
      const wav = Math.sin(ang * 5 + i * 2.1 + seed) * 0.10 + Math.sin(ang * 9 + i * 1.7) * 0.04;
      const sc = rad > 1e-4 ? 1 + (wav * rad) / Math.max(rad, 0.14) : 1;
      const dome = yy > 0 ? 0.035 * (1 - rad / r) : 0;
      // fine radial ridges on the upper surface
      const ridge = yy > 0 ? 0.010 * Math.sin(ang * 23 + rad * 10) : 0;
      p.setXYZ(k, x * sc + ox, yy + cy + dome + ridge, z * sc + oz);
    }
    plate.computeVertexNormals();
    parts.push(plate);
  }
  const geo = fitUnit(mergeParts(parts));
  colorize(geo, (x, y, z) => {
    const ang = Math.atan2(z, x), rad = Math.hypot(x, z);
    const t = sstep(0.34, 0.95, y);
    const rim = sstep(0.44, 0.66, rad) * t;
    const swirl = 0.88 + 0.12 * Math.sin(ang * 7.0 + rad * 14.0 + seed);
    const v = (0.48 + 0.34 * t + 0.40 * rim) * swirl;
    return [v * (0.96 + 0.10 * rim), v, v * (0.94 - 0.06 * rim)];
  });
  return geo;
}

/** Brain coral: a squat dome carved with meandering grooves. */
function makeBrainCoral(seed) {
  const rnd = rng(seed);
  const ph = rnd() * 6.283;
  const g = new THREE.SphereGeometry(0.5, 22, 15).toNonIndexed();
  const p = g.attributes.position;
  for (let k = 0; k < p.count; k++) {
    const nx = p.getX(k) * 2, ny = p.getY(k) * 2, nz = p.getZ(k) * 2;
    const groove = Math.sin(nx * 9.0 + Math.sin(ny * 5.0 + ph) * 1.8 + Math.sin(nz * 4.0 + ph) * 1.3)
      + 0.6 * Math.sin(nz * 13.0 + nx * 6.0 + ph * 2.0)
      + 0.4 * Math.sin(ny * 17.0 + nz * 7.0);
    const d = 0.5 * (1 + 0.050 * groove);
    let yy = ny * d * 0.74;
    if (yy < -0.30) yy = -0.30 + (yy + 0.30) * 0.22;      // flattened where it meets the sand
    p.setXYZ(k, nx * d, yy + 0.30, nz * d);
  }
  g.computeVertexNormals();
  const geo = fitUnit(mergeParts([g]));
  colorize(geo, (x, y, z) => {
    const ang = Math.atan2(z, x), rad = Math.hypot(x, z);
    const ridge = 0.5 + 0.5 * Math.sin(ang * 6.0 + y * 10.0 + seed) * Math.sin(rad * 16.0 - y * 7.0);
    const v = 0.54 + 0.30 * sstep(0.08, 0.9, y) + 0.16 * ridge;
    return [v, v, v * 0.96];
  });
  return geo;
}

/** Sea fan: a flat lattice of forking branches with a gentle bow so it catches the light. */
function makeSeaFan(seed) {
  const rnd = rng(seed);
  const parts = [];
  const ribbon = (ax, ay, bx, by, w0, w1) => {
    const dx = bx - ax, dy = by - ay;
    const L = Math.hypot(dx, dy) || 1e-4;
    const nx = -dy / L, ny = dx / L;
    const z0 = 0.11 * ay * ay, z1 = 0.11 * by * by;
    const v = new Float32Array([
      ax + nx * w0, ay + ny * w0, z0, ax - nx * w0, ay - ny * w0, z0, bx + nx * w1, by + ny * w1, z1,
      ax + nx * w0, ay + ny * w0, z0, bx + nx * w1, by + ny * w1, z1, bx - nx * w1, by - ny * w1, z1,
    ]);
    const uv = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(v, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.computeVertexNormals();
    parts.push(g);
  };
  const grow = (x, y, ang, len, w, depth) => {
    const ex = x + Math.cos(ang) * len, ey = y + Math.sin(ang) * len;
    ribbon(x, y, ex, ey, w, w * 0.74);
    if (depth >= 4) {
      const tip = new THREE.SphereGeometry(w * 1.1, 5, 4);
      tip.translate(ex, ey, 0.11 * ey * ey);
      parts.push(tip);
      return;
    }
    for (const dir of [-1, 1]) {
      const na = ang + dir * (0.26 + rnd() * 0.26);
      grow(ex, ey, na, len * (0.73 + rnd() * 0.14), w * 0.74, depth + 1);
    }
  };
  grow(0, 0, Math.PI / 2, 0.30, 0.038, 0);
  const geo = fitUnit(mergeParts(parts));
  colorize(geo, (x, y, z) => {
    const t = sstep(0.08, 0.95, y);
    const vein = 0.90 + 0.10 * Math.sin(y * 60.0 + x * 38.0);
    const v = (0.50 + 0.68 * t) * vein;
    return [v * (0.96 + 0.08 * t), v, v * (0.95 - 0.06 * t)];
  });
  return geo;
}

/** Tube sponge: a cluster of hollow chimneys, flared and dimpled at the mouth. */
function makeSponge(seed) {
  const rnd = rng(seed);
  const parts = [];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const ang = (i / n) * Math.PI * 2 + rnd() * 0.6;
    const off = i === 0 ? 0 : 0.10 + rnd() * 0.10;
    const h = i === 0 ? 0.95 : 0.42 + rnd() * 0.42;
    const rT = 0.085 + rnd() * 0.035, rB = rT * 0.62;
    const g = new THREE.CylinderGeometry(rT, rB, h, 10, 4, false);
    const p = g.attributes.position;
    const lean = (rnd() - 0.5) * 0.30, leanZ = (rnd() - 0.5) * 0.30;
    const ox = Math.cos(ang) * off, oz = Math.sin(ang) * off;
    for (let k = 0; k < p.count; k++) {
      const y = p.getY(k);
      const f = (y + h * 0.5) / h;                        // 0 base .. 1 mouth
      const rad = Math.hypot(p.getX(k), p.getZ(k));
      const flare = 1 + 0.26 * sstep(0.70, 1.0, f);
      // gentle waist so the chimney is not a straight pipe
      const waist = 1 - 0.10 * Math.sin(f * Math.PI);
      const x = p.getX(k) * flare * waist + lean * f * h + ox;
      const z = p.getZ(k) * flare * waist + leanZ * f * h + oz;
      let yy = y + h * 0.5;
      if (f > 0.999 && rad < rT * 0.5) yy -= rT * 1.0;    // push the mouth centre down into a hollow
      p.setXYZ(k, x, yy, z);
    }
    g.computeVertexNormals();
    parts.push(g);
  }
  const geo = fitUnit(mergeParts(parts));
  colorize(geo, (x, y, z) => {
    const t = sstep(0.15, 0.95, y);
    const band = 0.92 + 0.08 * Math.sin(y * 34.0);
    const v = (0.46 + 0.62 * t) * band;
    return [v * (0.94 + 0.14 * t), v, v * (0.98 - 0.08 * t)];
  });
  return geo;
}

/** Sea grass tuft: a clump of tapering blades leaning out from a common root. */
function makeGrass(seed) {
  const rnd = rng(seed);
  const parts = [];
  const blades = 9;
  for (let b = 0; b < blades; b++) {
    const ang = (b / blades) * Math.PI * 2 + rnd() * 0.7;
    const reach = 0.10 + rnd() * 0.22;
    const h = 0.60 + rnd() * 0.40;
    const w0 = 0.034 + rnd() * 0.016;
    const segs = 5;
    const pos = [], uv = [];
    const ring = [];
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const bend = f * f;
      const cx = Math.cos(ang) * reach * bend + Math.sin(ang * 3 + b) * 0.035 * f;
      const cz = Math.sin(ang) * reach * bend + Math.cos(ang * 2 + b) * 0.035 * f;
      const w = w0 * (1 - f * 0.86);
      const tw = ang + Math.PI * 0.5 + f * 0.9 * (b % 2 ? 1 : -1);
      ring.push({ x: cx + Math.cos(tw) * w, y: f * h, z: cz + Math.sin(tw) * w, lx: cx - Math.cos(tw) * w, lz: cz - Math.sin(tw) * w });
    }
    for (let s = 0; s < segs; s++) {
      const a = ring[s], c = ring[s + 1];
      pos.push(a.x, a.y, a.z, c.x, c.y, c.z, a.lx, a.y, a.lz);
      pos.push(a.lx, a.y, a.lz, c.x, c.y, c.z, c.lx, c.y, c.lz);
      const v0 = s / segs, v1 = (s + 1) / segs;
      uv.push(0, v0, 0, v1, 1, v0, 1, v0, 0, v1, 1, v1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.computeVertexNormals();
    parts.push(g);
  }
  const geo = fitUnit(mergeParts(parts));
  colorize(geo, (x, y, z) => {
    const t = sstep(0.04, 0.95, y);
    const stripe = 0.90 + 0.10 * Math.sin(y * 26.0 + x * 12.0);
    const v = (0.48 + 0.74 * t) * stripe;
    return [v * (0.92 - 0.10 * t), v, v * (0.78 + 0.10 * t)];
  });
  return geo;
}

/** Starfish: five tapering arms with lifted tips around a low hub. Natural size (~0.85 m). */
function makeStarfish(seed) {
  const rnd = rng(seed);
  const parts = [new THREE.SphereGeometry(0.26, 12, 7).scale(1, 0.52, 1).translate(0, 0.10, 0)];
  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2 + (rnd() - 0.5) * 0.16;
    const len = 0.64 + rnd() * 0.10;
    const arm = new THREE.ConeGeometry(0.135, len, 7, 4, false);
    const p = arm.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      const f = (y + len * 0.5) / len;                 // 0 root .. 1 tip
      const taper = 1 - f * 0.70;
      p.setXYZ(k, y, x * taper * 0.52 + 0.09 + f * f * 0.16, z * taper);
    }
    arm.computeVertexNormals();                        // now points along +x, lying flat
    arm.rotateY(ang);
    arm.translate(Math.cos(ang) * 0.16, 0, -Math.sin(ang) * 0.16);
    parts.push(arm);
  }
  const geo = mergeParts(parts);
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  colorize(geo, (x, y, z) => {
    const ang = Math.atan2(-z, x), rad = Math.hypot(x, z);
    const knobs = 0.86 + 0.14 * Math.sin(ang * 22.0 + rad * 18.0) * Math.sin(rad * 31.0);
    const v = (0.72 + 0.24 * sstep(0.0, 0.7, rad)) * knobs;
    return [v * 1.04, v, v * 0.92];
  });
  return geo;
}

/** Sea urchin: a dark test bristling with tapered spines. Natural size (~1.1 m tall). */
function makeUrchin(seed) {
  const rnd = rng(seed);
  const cy = 0.46;
  const parts = [new THREE.SphereGeometry(0.25, 12, 9).translate(0, cy, 0)];
  const up = new THREE.Vector3(0, 1, 0);
  const spikes = 34;
  for (let i = 0; i < spikes; i++) {
    const t = (i + 0.5) / spikes;
    const y = 1 - 2 * t;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399963 + rnd() * 0.35;
    const dir = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).normalize();
    if (dir.y < -0.50) continue;
    const len = 0.30 + rnd() * 0.16;
    const cone = new THREE.ConeGeometry(0.030, len, 5, 1, false);
    const q = new THREE.Quaternion().setFromUnitVectors(up, dir);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(0, cy, 0).addScaledVector(dir, 0.19 + len * 0.5), q, new THREE.Vector3(1, 1, 1));
    cone.applyMatrix4(m);
    parts.push(cone);
  }
  const geo = mergeParts(parts);
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  colorize(geo, (x, y, z) => {
    const rad = Math.hypot(x, z);
    const tip = sstep(0.20, 0.62, rad);                // spine tips catch a little more light
    const v = 0.58 + 0.55 * tip;
    return [v * 0.96, v * 0.92, v * 1.06];
  });
  return geo;
}

// ------------------------------------------------------------------ sway for soft life

/** Bend fan and grass instances in the wind/current: displacement grows with height squared. */
function swayPatch(material, shared, amp) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uReefTime = shared.uReefTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uReefTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 rRoot = instanceMatrix[3].xyz;
          float rH = max(position.y, 0.0);
          float rS = sin(uReefTime * 1.05 + rRoot.x * 0.31 + rRoot.z * 0.27) * 0.62
                   + sin(uReefTime * 1.83 + rRoot.x * 0.73 - rRoot.z * 0.41 + 1.7) * 0.38;
          transformed.x += rS * rH * rH * ${amp.toFixed(3)};
          transformed.z += rS * rH * rH * ${(amp * 0.55).toFixed(3)};
        #endif
      `);
  };
  material.customProgramCacheKey = () => 'reef-sway-' + amp.toFixed(3);
  return material;
}

// ------------------------------------------------------------------ bubbles

const BUBBLE_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uUnder;
  uniform float uFogD;
  uniform float uScale;
  attribute vec4 aBubble;        // phase, rise speed (1/s), size (m), wobble seed
  varying float vA;
  void main() {
    float f = fract(aBubble.x + uTime * aBubble.y);
    float wob = sin(uTime * (1.1 + aBubble.w * 1.9) + aBubble.x * 43.0);
    float wob2 = cos(uTime * (0.8 + aBubble.w * 1.3) + aBubble.x * 31.0);
    float spread = 0.25 + 0.75 * f;
    vec3 wp = vec3(position.x + wob * 0.28 * spread, mix(position.y, -1.2, f), position.z + wob2 * 0.22 * spread);
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    gl_Position = projectionMatrix * mv;
    float dist = max(-mv.z, 0.25);
    gl_PointSize = clamp(aBubble.z * uScale / dist, 1.0, 22.0);
    vA = uUnder * smoothstep(0.0, 0.05, f) * (1.0 - smoothstep(0.86, 1.0, f)) * exp(-dist * uFogD * 0.6);
  }
`;

const BUBBLE_FRAG = /* glsl */ `
  precision highp float;
  varying float vA;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c);
    if (r > 0.5 || vA < 0.004) discard;
    float disc = smoothstep(0.50, 0.42, r);
    float ring = smoothstep(0.50, 0.43, r) * smoothstep(0.22, 0.34, r);
    float glint = smoothstep(0.13, 0.02, length(c - vec2(-0.15, -0.15)));
    float a = clamp((disc * 0.22 + ring * 0.80 + glint * 0.75) * vA, 0.0, 1.0);
    gl_FragColor = vec4(mix(vec3(0.55, 0.85, 0.95), vec3(1.0), glint * 0.7), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ------------------------------------------------------------------ reef

export function createReef(scene) {
  const group = new THREE.Group();
  group.name = 'reef';
  scene.add(group);

  const shared = { uReefTime: { value: 0 } };

  const rockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.02, color: new THREE.Color('#d3e2e4') });
  const coralMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.0, color: new THREE.Color('#d6e4e8') });
  const softMat = swayPatch(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.78, metalness: 0.0, side: THREE.DoubleSide, color: new THREE.Color('#d3e2e4'),
  }), shared, 0.26);
  const groundMat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.60, metalness: 0.0, side: THREE.DoubleSide, color: new THREE.Color('#d6e4e8'),
  });

  const ROCK_TINTS = ['#f4f8f5', '#e2ece6', '#d2e2dc', '#ece5d8', '#d8e8ea'];
  const GRASS_COLS = ['#4fbf5a', '#66cc4f', '#3fae6a', '#7fd35a', '#58c47a'];
  const STAR_COLS = ['#ff7a3d', '#ff5a5a', '#ffb347', '#f06fd0', '#ff9448', '#ffd166'];
  const URCHIN_COLS = ['#5a3f8f', '#3d2f66', '#7a3a5c', '#2f4a6b', '#6b2f5a'];

  // Every kind of reef life: geometry, material, pelette, number of shape variants, height range.
  const TYPES = [
    { key: 'rock', variants: 3, build: [makeRock, [5, 17, 29]], mat: rockMat, palette: ROCK_TINTS, raw: true },
    { key: 'branch', variants: 2, build: [makeBranchCoral, [3, 13]], mat: coralMat, palette: ['#ff5c7c', '#ff8b3d', '#ffb53a', '#c46bff', '#ff5160', '#ffe066'], weight: 27, size: [1.1, 2.5] },
    { key: 'table', variants: 2, build: [makeTableCoral, [11, 23]], mat: coralMat, palette: ['#e46bff', '#46d8c6', '#f4a24d', '#7b8cff', '#ff7aa8'], weight: 16, size: [1.0, 2.1] },
    { key: 'brain', variants: 2, build: [makeBrainCoral, [19, 31]], mat: coralMat, palette: ['#a4e25c', '#ffb347', '#ff8fa3', '#5fd0c0', '#d9a7ff', '#f2d16b'], weight: 18, size: [0.8, 1.9] },
    { key: 'fan', variants: 2, build: [makeSeaFan, [7, 23]], mat: softMat, palette: ['#ff4f7d', '#ff9f43', '#b05cff', '#ffd166', '#ff6b6b', '#ff7ab8'], weight: 15, size: [1.5, 2.9] },
    { key: 'sponge', variants: 2, build: [makeSponge, [3, 19]], mat: coralMat, palette: ['#b86bff', '#ffb347', '#ffd23f', '#ff7a59', '#5cc8ff', '#c8e65a'], weight: 14, size: [1.0, 2.2] },
    { key: 'grass', variants: 2, build: [makeGrass, [31, 47]], mat: softMat, palette: GRASS_COLS, weight: 0 },
    { key: 'star', variants: 2, build: [makeStarfish, [37, 53]], mat: groundMat, palette: STAR_COLS, weight: 0, size: [0.42, 0.80] },
    { key: 'urchin', variants: 2, build: [makeUrchin, [41, 59]], mat: groundMat, palette: URCHIN_COLS, weight: 0, size: [0.50, 0.95] },
  ];
  const T = {}, WEIGHTED = [];
  let weightTotal = 0;
  const buckets = [];
  for (const type of TYPES) {
    type.buckets = [];
    const [fn, seeds] = type.build;
    for (let v = 0; v < type.variants; v++) {
      const geo = fn(seeds[v]);
      const mesh = new THREE.InstancedMesh(geo, type.mat, CAP);
      mesh.name = `reef-${type.key}-${v}`;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = true;
      const tri = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
      const b = { type, variant: v, mesh, used: 0, tris: tri, sphere: new THREE.Sphere(new THREE.Vector3(0, -1000, 0), 0) };
      buckets.push(b);
      type.buckets.push(b);
      group.add(mesh);
      // Each reef bucket is a view part: only buckets the camera can see are drawn.
      // Low also stops drawing the reef while the camera is above the opaque surface.
      view.add({
        name: mesh.name, kind: 'reef', sphere: () => mesh.boundingSphere,
        gate: () => quality.preset.reefAbove || reefUnder > 0.02,
        apply: (on) => { mesh.visible = on; },
      });
    }
    T[type.key] = type;
    if (type.weight > 0) { weightTotal += type.weight; type.w0 = weightTotal - type.weight; }
  }

  // ---- bubbles: one point cloud, streams placed per layout around the reef ----
  const bubbleGeo = new THREE.BufferGeometry();
  const bPos = new Float32Array(MAX_BUBBLES * 3);
  const bAttr = new Float32Array(MAX_BUBBLES * 4);
  bubbleGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  bubbleGeo.setAttribute('aBubble', new THREE.BufferAttribute(bAttr, 4));
  bubbleGeo.setDrawRange(0, 0);
  const bubbleU = {
    uTime: { value: 0 },
    uUnder: { value: 0 },
    uFogD: { value: 0 },
    uScale: { value: 800 },
  };
  const bubbles = new THREE.Points(bubbleGeo, new THREE.ShaderMaterial({
    uniforms: bubbleU,
    vertexShader: BUBBLE_VERT,
    fragmentShader: BUBBLE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  }));
  bubbles.name = 'reef-bubbles';
  bubbles.frustumCulled = false;
  bubbles.visible = false;
  bubbles.renderOrder = 3;
  group.add(bubbles);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  let lastCx = null, lastCz = null, camPos = null;
  let streams = 0;
  let reefUnder = 0;       // underwater blend seen by the last update (reef draw gate)

  const stats = {
    rocks: 0, corals: 0, grass: 0, starfish: 0, urchins: 0, bubbles: 0, streams: 0,
    cells: GRID * GRID, triangles: 0, span: GRID * CELL,
  };
  const field = { cx: 0, cz: 0, cells: GRID * GRID, active: 0, span: GRID * CELL, seabedY: SEABED_Y };

  function addInstance(b, x, y, z, yaw, sx, sy, sz, color) {
    if (b.used >= CAP) return false;
    const i = b.used++;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    b.mesh.setMatrixAt(i, dummy.matrix);
    tmpColor.set(color);
    b.mesh.setColorAt(i, tmpColor);
    return true;
  }

  function pickCoral(r) {
    const w = r * weightTotal;
    for (const type of TYPES) {
      if (type.weight > 0 && w >= type.w0 && w < type.w0 + type.weight) return T[type.key];
    }
    return T.branch;
  }

  function addCoral(type, x, z, sy, sxz, yaw, col) {
    const b = type.buckets[Math.floor(cellHash(Math.floor(x * 7) | 0, Math.floor(z * 11) | 0, 907) * type.variants) % type.variants];
    const y = type.key === 'fan' ? SEABED_Y + 0.02 : type.key === 'grass' ? SEABED_Y - 0.04 : SEABED_Y - 0.06 * sy;
    return addInstance(b, x, y, z, yaw, sxz, sy, sxz, col);
  }

  function place(cx, cz) {
    lastCx = cx; lastCz = cz;
    field.cx = cx; field.cz = cz;
    for (const b of buckets) b.used = 0;
    streams = 0;
    let rocks = 0, corals = 0, grass = 0, stars = 0, urchins = 0, nb = 0;
    const cellOf = (ix, iz) => [(ix + 0.5) * CELL, (iz + 0.5) * CELL];

    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const ix = cx + gx - HALF, iz = cz + gz - HALF;
        const roll = cellHash(ix, iz, 11);
        const hasRock = roll >= 0.24;
        // The first boulder of the cell is the anchor the corals gather round.
        const aFx = 0.20 + cellHash(ix, iz, 101) * 0.60;
        const aFz = 0.20 + cellHash(ix, iz, 102) * 0.60;
        const ax = (ix + aFx) * CELL, az = (iz + aFz) * CELL;
        let r0 = 0;

        if (hasRock) {
          const n = roll < 0.60 ? 1 : roll < 0.88 ? 2 : 3;
          for (let k = 0; k < n; k++) {
            const o = k * 53;
            const fx = k === 0 ? aFx : 0.15 + cellHash(ix, iz, 120 + o) * 0.70;
            const fz = k === 0 ? aFz : 0.15 + cellHash(ix, iz, 130 + o) * 0.70;
            const x = (ix + fx) * CELL, z = (iz + fz) * CELL;
            const v = Math.floor(cellHash(ix, iz, 140 + o) * 3) % T.rock.variants;
            const r = (k === 0 ? 1.9 : 0.9) + cellHash(ix, iz, 150 + o) * (k === 0 ? 1.9 : 1.3);
            const ys = 0.60 + cellHash(ix, iz, 160 + o) * 0.42;
            const yaw = cellHash(ix, iz, 170 + o) * Math.PI * 2;
            const col = ROCK_TINTS[Math.floor(cellHash(ix, iz, 180 + o) * ROCK_TINTS.length) % ROCK_TINTS.length];
            const wide = 0.90 + cellHash(ix, iz, 190 + o) * 0.28;
            if (addInstance(T.rock.buckets[v], x, SEABED_Y + 0.52 * r * ys, z, yaw, r * wide, r * ys, r, col)) rocks++;
            if (k === 0) r0 = r * wide;
          }
        }

        // Corals: clustered around the boulder, a few hardy ones straight on open sand.
        const cc = cellHash(ix, iz, 401);
        let cn = cc < 0.18 ? 0 : cc < 0.50 ? 1 : cc < 0.79 ? 2 : 3;
        if (!hasRock) cn = cc > 0.74 ? 1 : 0;
        for (let k = 0; k < cn; k++) {
          const o = k * 71;
          const ang = cellHash(ix, iz, 410 + o) * Math.PI * 2;
          const dist = hasRock ? r0 * (0.95 + cellHash(ix, iz, 420 + o) * 1.05) : 5.0 + cellHash(ix, iz, 420 + o) * 4.0;
          const x = hasRock ? ax + Math.cos(ang) * dist : (ix + 0.2 + cellHash(ix, iz, 430 + o) * 0.6) * CELL;
          const z = hasRock ? az + Math.sin(ang) * dist : (iz + 0.2 + cellHash(ix, iz, 440 + o) * 0.6) * CELL;
          const type = pickCoral(cellHash(ix, iz, 450 + o));
          const sy = type.size[0] + cellHash(ix, iz, 460 + o) * (type.size[1] - type.size[0]);
          const sxz = sy * (0.86 + cellHash(ix, iz, 470 + o) * 0.34);
          const col = type.palette[Math.floor(cellHash(ix, iz, 480 + o) * type.palette.length) % type.palette.length];
          const yaw = cellHash(ix, iz, 490 + o) * Math.PI * 2;
          if (addCoral(type, x, z, sy, sxz, yaw, col)) corals++;
        }

        // Sea grass: tufts in the sand, thicker near the rocks.
        const gr = cellHash(ix, iz, 701);
        const gn = gr < 0.26 ? 0 : gr < 0.70 ? 1 : 2;
        for (let k = 0; k < gn; k++) {
          const o = k * 43;
          const near = cellHash(ix, iz, 710 + o) < 0.6 && hasRock;
          const ang = cellHash(ix, iz, 720 + o) * Math.PI * 2;
          const x = near ? ax + Math.cos(ang) * r0 * (1.1 + cellHash(ix, iz, 730 + o) * 1.6) : (ix + 0.1 + cellHash(ix, iz, 730 + o) * 0.8) * CELL;
          const z = near ? az + Math.sin(ang) * r0 * (1.1 + cellHash(ix, iz, 740 + o) * 1.6) : (iz + 0.1 + cellHash(ix, iz, 740 + o) * 0.8) * CELL;
          const sy = 1.2 + cellHash(ix, iz, 750 + o) * 1.8;
          const sxz = sy * (0.80 + cellHash(ix, iz, 760 + o) * 0.45);
          const col = GRASS_COLS[Math.floor(cellHash(ix, iz, 770 + o) * GRASS_COLS.length) % GRASS_COLS.length];
          const yaw = cellHash(ix, iz, 780 + o) * Math.PI * 2;
          if (addCoral(T.grass, x, z, sy, sxz, yaw, col)) grass++;
        }

        // Starfish and urchins on the open sand.
        const sc = cellHash(ix, iz, 601);
        if (sc < 0.40 || sc > 0.74) {
          const isStar = sc < 0.40;
          const type = isStar ? T.star : T.urchin;
          let x = (ix + 0.12 + cellHash(ix, iz, 611) * 0.76) * CELL;
          let z = (iz + 0.12 + cellHash(ix, iz, 612) * 0.76) * CELL;
          if (hasRock && Math.hypot(x - ax, z - az) < r0 * 1.15) { x = ax + (x - ax) * 2.2; z = az + (z - az) * 2.2; }
          const sy = type.size[0] + cellHash(ix, iz, 613) * (type.size[1] - type.size[0]);
          const col = type.palette[Math.floor(cellHash(ix, iz, 614) * type.palette.length) % type.palette.length];
          const yaw = cellHash(ix, iz, 615) * Math.PI * 2;
          const b = type.buckets[Math.floor(cellHash(ix, iz, 616) * type.variants) % type.variants];
          const y = isStar ? SEABED_Y + 0.02 : SEABED_Y + 0.03;
          if (addInstance(b, x, y, z, yaw, sy, sy, sy, col)) { if (isStar) stars++; else urchins++; }
        }

        // Bubble vents: a handful of streams in the window, rising from the reef.
        if (streams < MAX_STREAMS && cellHash(ix, iz, 811) < 0.075) {
          const sx = ax + (cellHash(ix, iz, 821) - 0.5) * r0 * 1.6;
          const sz = az + (cellHash(ix, iz, 822) - 0.5) * r0 * 1.6;
          const n = PER_STREAM;
          const base = streams * PER_STREAM;
          const crowd = 0.5 + cellHash(ix, iz, 823) * 0.9;      // spread of the bubbles round the vent
          for (let k = 0; k < n; k++) {
            const j = base + k;
            const a = cellHash(ix, iz, 830 + k * 5) * Math.PI * 2;
            const rr = Math.sqrt(cellHash(ix, iz, 831 + k * 5)) * crowd;
            bPos[j * 3] = sx + Math.cos(a) * rr;
            bPos[j * 3 + 1] = SEABED_Y + 0.25 + cellHash(ix, iz, 832 + k * 5) * 0.5;
            bPos[j * 3 + 2] = sz + Math.sin(a) * rr;
            bAttr[j * 4] = (k + cellHash(ix, iz, 833 + k * 5)) / n;
            bAttr[j * 4 + 1] = 0.085 + cellHash(ix, iz, 834 + k * 5) * 0.075;
            bAttr[j * 4 + 2] = 0.055 + cellHash(ix, iz, 835 + k * 5) * 0.075;
            bAttr[j * 4 + 3] = cellHash(ix, iz, 836 + k * 5);
          }
          streams++;
        }
      }
    }

    // ---- publish instances, colours, culling spheres and counts ----
    let tris = 0;
    for (const b of buckets) {
      const mesh = b.mesh;
      mesh.count = b.used;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (b.used > 0) mesh.computeBoundingSphere();
      tris += b.used * b.tris;
    }
    bubbleGeo.attributes.position.needsUpdate = true;
    bubbleGeo.attributes.aBubble.needsUpdate = true;
    bubbleGeo.setDrawRange(0, Math.max(1, Math.round(streams * PER_STREAM * quality.preset.bubbles)));

    stats.rocks = rocks; stats.corals = corals; stats.grass = grass;
    stats.starfish = stars; stats.urchins = urchins; stats.streams = streams;
    stats.bubbles = streams * PER_STREAM; stats.triangles = Math.round(tris);
    field.active = rocks + corals + grass + stars + urchins;
  }

  return {
    group,
    buckets,
    field,
    stats,
    shared,
    uniform: bubbleU,
    bubbles,
    meshes: buckets.map((b) => b.mesh),
    get triangles() { return buckets.reduce((n, b) => n + b.tris, 0); },
    get cell() { return [lastCx, lastCz]; },
    /** Force a fresh layout (used by tests after teleporting). */
    refresh(camera) {
      if (camera) camPos = camera.position;
      const c = camPos || { x: 0, z: 0 };
      place(Math.floor(c.x / CELL), Math.floor(c.z / CELL));
    },
    update(dt, time, sky, camera, under = 0, viewHeight = 800) {
      shared.uReefTime.value = time;
      reefUnder = under;
      bubbleU.uTime.value = time;
      bubbleU.uUnder.value = under;
      bubbleU.uFogD.value = scene.fog ? scene.fog.density : 0;
      if (camera) {
        camPos = camera.position;
        bubbleU.uScale.value = viewHeight / (2 * Math.tan((camera.fov || 50) * Math.PI / 360));
      }
      const cx = Math.floor((camPos ? camPos.x : 0) / CELL), cz = Math.floor((camPos ? camPos.z : 0) / CELL);
      if (cx !== lastCx || cz !== lastCz) place(cx, cz);
      bubbles.visible = under > 0.02 && streams > 0;
      // Graphics tier trims the bubble streams; the draw range follows it live.
      if (streams > 0) {
        bubbleGeo.setDrawRange(0, Math.max(1, Math.round(streams * PER_STREAM * quality.preset.bubbles)));
      }
    },
  };
}

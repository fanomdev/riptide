/**
 * Kelp forest on the seabed, grown from the bundled kelp plant model.
 *
 * Every plant is an instance of that model rooted at 46 m on the sea floor. The forest
 * is scattered at random (but world-fixed) around the camera: a 18 x 18 window of 13 m
 * cells, each cell holding a random 0-2 plants at random spots with random height,
 * girth, spin and sway timing, so there is no row or grid to read. Plants are split
 * into four world-fixed sectors and three levels of detail, so each bucket is an
 * InstancedMesh that shares one of three geometries and the one patched material.
 *
 * Sway is driven by the same swell field that drives the ocean surface:
 *  - a per-plant damped spring on the CPU integrates the swell slope and a slow
 *    stream oscillation at the holdfast and writes it to the instance `aBend` attribute;
 *  - the vertex stage (see kelpModel.js) adds the immediate swell response and a
 *    delayed secondary term sampled a moment earlier, weighted by the model's own
 *    `_wind.x` (0 at the holdfast, 1 at the tips), so the root stays planted.
 * Stronger waves (higher gain) mean stronger slope, larger amplitude and more bend.
 */
import * as THREE from 'three';
import { SEABED_Y, ambientWaveAt } from '../waves.js';
import { loadKelpModel, KELP_MODEL_HEIGHT } from './kelpModel.js';
import { view } from '../viewCull.js';
import { quality } from '../quality.js';

const GRID = 18;             // GRID x GRID cells around the camera ((18 - 1) * 13 = 221 m of forest)
const CELL = 13;             // metres per cell
const MAX_PER_CELL = 2;      // a cell holds 0-2 plants, scattered at random
const PLANTS = GRID * GRID * MAX_PER_CELL;   // pooled plant records (max the window can hold)
const HALF = GRID * 0.5;
const SECTORS = 4;           // world-fixed 2 x 2 parity blocks of cells
const LODS = 3;              // 0 near (full model), 1 medium, 2 far
const LOD_NAMES = ['near', 'medium', 'far'];
const CAP = 170;             // instances per bucket (a sector holds 81 cells x 2 plants at most)

// Level-of-detail switches, measured horizontally from the camera to the holdfast.
// Each boundary has a keep band so a plant near it does not flicker between levels.
const NEAR_ENTER = 15.2, NEAR_LEAVE = 17;
const MED_ENTER = 46.5, MED_LEAVE = 50;

// Dominant swell direction shared with the ocean shader.
const ALONG_X = 0.942755, ALONG_Z = -0.333487;
const ACROSS_X = 0.333487, ACROSS_Z = 0.942755;

/** Deterministic float in [0, 1) from a world cell and a salt; keeps the forest world-fixed. */
function cellHash(ix, iz, salt) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Lightweight geometry that shares one level's vertex buffers and adds its own aBend. */
function bucketGeometry(base, bendArray) {
  const geo = new THREE.BufferGeometry();
  for (const name of Object.keys(base.attributes)) geo.setAttribute(name, base.attributes[name]);
  if (base.index) geo.setIndex(base.index);
  geo.setAttribute('aBend', new THREE.InstancedBufferAttribute(bendArray, 2));
  return geo;
}

export function createKelp(scene, renderer = null) {
  // Uniforms shared by the one patched material (see kelpModel.js): the swell clock and
  // gain, the sun for backlit fronds, the underwater fill light and the wet sheen.
  const shared = {
    uKelpTime: { value: 0 },
    uKelpGain: { value: 0.82 },
    uKelpSunDir: { value: new THREE.Vector3(0, 0.4, -1).normalize() },
    uKelpSunColor: { value: new THREE.Color('#ffe3bd') },
    uKelpFillColor: { value: new THREE.Color('#5fa6bc') },
    uKelpUnder: { value: 0 },
    uKelpTrans: { value: 0.55 },
  };
  const group = new THREE.Group();
  group.name = 'kelp';
  scene.add(group);

  const buckets = [];
  for (let s = 0; s < SECTORS; s++) {
    for (let l = 0; l < LODS; l++) {
      buckets.push({
        sector: s, lod: l, name: `kelp-${LOD_NAMES[l]}-${s}`,
        mesh: null, bend: new Float32Array(CAP * 2), bendAttr: null,
        used: 0, sphere: new THREE.Sphere(new THREE.Vector3(0, -1000, 0), 0), members: [],
      });
    }
  }

  // Pooled per-plant state; place() fills the first `count` records each layout.
  const plants = new Array(PLANTS);
  for (let p = 0; p < PLANTS; p++) {
    plants[p] = {
      active: false, key: '', x: 0, z: 0, h: 0, girth: 1, yaw: 0, ix: 0, iz: 0, k: 0,
      sector: 0, lod: 2, bucket: null, slot: -1, omega: 1, phase: 0,
      bx: 0, bz: 0, vx: 0, vz: 0,
    };
  }
  let livePlants = 0;   // how many pool records are in use this layout

  const field = { cx: 0, cz: 0, plants: 0, cells: GRID * GRID, active: 0, span: (GRID - 1) * CELL, seabedY: SEABED_Y };
  const lodState = new Map();   // world plant key -> last level, kept only while the plant is in the window
  const dummy = new THREE.Object3D();
  let lastCx = null, lastCz = null;
  let camPos = null;
  let ready = false, failed = null, pending = true, repackNeeded = false;
  let triangles = { near: 0, medium: 0, far: 0 };
  let maxTop = SEABED_Y;

  const stats = {
    ready: false, active: 0, near: 0, medium: 0, far: 0, triangles: 0,
    bendMean: 0, bendMax: 0, rootsOnFloor: true, tipsMin: 0, tipsMax: 0,
  };

  function nextLod(cur, d) {
    if (cur === 0) return d <= NEAR_LEAVE ? 0 : (d <= MED_ENTER ? 1 : 2);
    if (cur === 1) {
      if (d <= NEAR_ENTER) return 0;
      return d > MED_LEAVE ? 2 : 1;
    }
    if (d <= NEAR_ENTER) return 0;
    return d <= MED_ENTER ? 1 : 2;
  }

  function writePlant(p) {
    const b = p.bucket;
    dummy.position.set(p.x, SEABED_Y, p.z);
    dummy.rotation.set(0, p.yaw, 0);
    dummy.scale.set(p.girth, p.h / KELP_MODEL_HEIGHT, p.girth);
    dummy.updateMatrix();
    b.mesh.setMatrixAt(p.slot, dummy.matrix);
    b.bend[p.slot * 2] = p.bx;
    b.bend[p.slot * 2 + 1] = p.bz;
  }

  /** Re-pack every active plant into its sector/LOD bucket (after placement or an LOD switch). */
  function repack() {
    for (const b of buckets) { b.used = 0; b.members.length = 0; }
    for (let i = 0; i < livePlants; i++) {
      const p = plants[i];
      if (p.active) p.bucket = buckets[p.sector * LODS + p.lod];
    }
    for (let i = 0; i < livePlants; i++) {
      const p = plants[i];
      if (!p.active) continue;
      p.slot = p.bucket.used++;
      p.bucket.members.push(p);
    }
    let near = 0, medium = 0, far = 0;
    for (const b of buckets) {
      const mesh = b.mesh;
      if (!mesh) continue;
      mesh.count = b.used;
      mesh.instanceMatrix.needsUpdate = true;
      b.bendAttr.needsUpdate = true;
      for (const p of b.members) writePlant(p);
      // Bounding sphere from the holdfasts and tips (plus canopy and lean margin) so
      // the whole bucket can be culled in one frustum test.
      if (b.used === 0) {
        b.sphere.center.set(0, -1000, 0); b.sphere.radius = 0;
      } else {
        let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9, top = -1e9;
        for (const p of b.members) {
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
          top = Math.max(top, SEABED_Y + p.h);
        }
        b.sphere.center.set((minX + maxX) * 0.5, (SEABED_Y + top) * 0.5, (minZ + maxZ) * 0.5);
        b.sphere.radius = 0.5 * Math.hypot(maxX - minX, top - SEABED_Y, maxZ - minZ) + 5.5;
      }
      mesh.boundingSphere = b.sphere;
    }
    for (let i = 0; i < livePlants; i++) {
      const p = plants[i];
      if (!p.active) continue;
      if (p.lod === 0) near++; else if (p.lod === 1) medium++; else far++;
    }
    stats.near = near; stats.medium = medium; stats.far = far;
    stats.triangles = near * triangles.near + medium * triangles.medium + far * triangles.far;
    repackNeeded = false;
  }

  /**
   * Scatter the forest around the camera's cell. Placement is random but seeded by the
   * world cell, so every cell always holds the same plants in the same spots: the forest
   * stays put in the world while the window slides across it. Each cell holds 0, 1 or 2
   * plants (about 18% open sand, 54% single, 28% doubles) at random spots inside the
   * cell with independent random height, girth, spin and sway timing.
   */
  function place(cx, cz) {
    lastCx = cx; lastCz = cz;
    field.cx = cx; field.cz = cz;
    const alive = new Set();
    let slot = 0, active = 0, top = SEABED_Y, onFloor = true;
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const ix = cx + gx - HALF, iz = cz + gz - HALF;
        const roll = cellHash(ix, iz, 37);
        const count = roll < 0.18 ? 0 : roll < 0.72 ? 1 : MAX_PER_CELL;
        let fx0 = 0, fz0 = 0;
        for (let k = 0; k < count && slot < PLANTS; k++) {
          const o = k * 131;                                  // independent salts per plant in the cell
          let fx = cellHash(ix, iz, 101 + o);
          let fz = cellHash(ix, iz, 211 + o);
          // Two plants in one cell: if they land on top of each other, mirror the second
          // across the cell so the pair never interlocks.
          if (k > 0 && Math.hypot((fx - fx0) * CELL, (fz - fz0) * CELL) < 3.4) {
            fx = 1 - fx; fz = 1 - fz;
          }
          if (k === 0) { fx0 = fx; fz0 = fz; }
          const p = plants[slot++];
          p.active = true;
          p.ix = ix; p.iz = iz; p.k = k;
          p.key = `${ix},${iz},${k}`;
          p.x = (ix + fx - 0.5) * CELL;                       // anywhere in the cell, not a grid point
          p.z = (iz + fz - 0.5) * CELL;
          p.h = 30 + cellHash(ix, iz, 41 + o) * 13;           // 30-43 m tall: tips stay below the waves
          p.girth = 0.82 + cellHash(ix, iz, 53 + o) * 0.48;
          p.yaw = cellHash(ix, iz, 67 + o) * Math.PI * 2;
          p.phase = cellHash(ix, iz, 71 + o);
          p.omega = 0.86 + cellHash(ix, iz, 83 + o) * 0.36;   // near the dominant swell frequency
          p.sector = ((ix & 1) << 1) | (iz & 1);
          p.slot = -1; p.bucket = null;
          p.bx = 0; p.bz = 0; p.vx = 0; p.vz = 0;
          alive.add(p.key);
          const d = camPos ? Math.hypot(p.x - camPos.x, p.z - camPos.z) : 0;
          const prev = lodState.get(p.key);
          p.lod = prev === undefined ? (d <= NEAR_ENTER ? 0 : d <= MED_ENTER ? 1 : 2) : nextLod(prev, d);
          lodState.set(p.key, p.lod);
          active++;
          top = Math.max(top, SEABED_Y + p.h);
          if (Math.abs(SEABED_Y + 46) > 1e-4) onFloor = false;
        }
      }
    }
    livePlants = slot;
    for (let i = slot; i < PLANTS; i++) plants[i].active = false;
    for (const key of lodState.keys()) if (!alive.has(key)) lodState.delete(key);
    field.plants = active;
    field.active = active;
    maxTop = top;
    stats.active = active;
    stats.rootsOnFloor = onFloor;
    stats.tipsMax = top;   // tallest tip at rest (bend only lowers it or lifts a fraction of a metre)
    stats.tipsMin = SEABED_Y;
    repack();
  }

  function updateLods(cam) {
    let changed = false;
    for (let i = 0; i < livePlants; i++) {
      const p = plants[i];
      if (!p.active) continue;
      const d = Math.hypot(p.x - cam.x, p.z - cam.z);
      const lod = nextLod(p.lod, d);
      if (lod !== p.lod) {
        p.lod = lod;
        lodState.set(p.key, lod);
        changed = true;
      }
    }
    if (changed) repackNeeded = true;
  }

  function build(model) {
    triangles = model.triangles;
    for (const b of buckets) {
      const base = b.lod === 0 ? model.geometries.near : b.lod === 1 ? model.geometries.medium : model.geometries.far;
      const geo = bucketGeometry(base, b.bend);
      b.bendAttr = geo.getAttribute('aBend');
      const mesh = new THREE.InstancedMesh(geo, model.material, CAP);
      mesh.name = b.name;
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = true;
      mesh.renderOrder = 1;   // opaque, drawn before the transparent ocean
      mesh.boundingSphere = b.sphere;
      mesh.matrixAutoUpdate = false;
      b.mesh = mesh;
      group.add(mesh);
      // Each patch of forest is its own view part: off-screen patches are hidden (and
      // their sway skipped in update) until the camera looks their way again.
      // The draw gate adds the graphics tier: Low keeps only the nearest level of detail
      // and skips the forest entirely while the camera is above the opaque surface;
      // Medium keeps near and middle plants and hides them above water too. The gate
      // only stops the draw — the sway keeps running for whatever is in view.
      b.entry = view.add({
        name: b.name, kind: 'kelp', sphere: b.sphere,
        gate: () => {
          const q = quality.preset;
          if (!q.kelpLods[b.lod]) return false;
          if (!q.kelpAbove && shared.uKelpUnder.value <= 0.02) return false;
          return true;
        },
        apply: (on) => { mesh.visible = on; },
      });
    }
    ready = true;
    stats.ready = true;
    stats.triangles = 0;
    // Lay the forest out around the camera if one has been seen already.
    if (camPos) {
      lastCx = null; lastCz = null;
      place(Math.floor(camPos.x / CELL), Math.floor(camPos.z / CELL));
    }
  }

  if (renderer) {
    loadKelpModel(renderer, shared).then((model) => {
      pending = false;
      build(model);
    }).catch((err) => {
      pending = false;
      failed = err;
      stats.error = String((err && err.message) || err);
      console.warn('Kelp model unavailable:', stats.error);
    });
  }

  return {
    group,
    buckets,
    field,
    stats,
    shared,
    uniforms: { uTime: shared.uKelpTime, uGain: shared.uKelpGain },
    lods: LOD_NAMES,
    get meshes() { return buckets.map((b) => b.mesh).filter(Boolean); },
    get material() { const b = buckets.find((x) => x.mesh); return b ? b.mesh.material : null; },
    get geometries() { return [0, 1, 2].map((l) => { const b = buckets[l]; return b.mesh ? b.mesh.geometry : null; }); },
    get triangles() { return { ...triangles }; },
    get ready() { return ready; },
    get pending() { return pending; },
    get failed() { return failed; },
    get maxTop() { return maxTop; },
    get cell() { return [lastCx, lastCz]; },
    /** Force a fresh layout (used by tests after teleporting the ship). */
    refresh(camera) {
      if (camera) camPos = camera.position;
      if (!ready) return;
      place(Math.floor((camPos ? camPos.x : 0) / CELL), Math.floor((camPos ? camPos.z : 0) / CELL));
    },
    update(dt, time, sky, camera, gain = 0.82, under = 0) {
      shared.uKelpTime.value = time;
      shared.uKelpGain.value = gain;
      shared.uKelpUnder.value = under;
      if (sky) {
        if (sky.sunDir) shared.uKelpSunDir.value.copy(sky.sunDir);
        if (sky.sunColor) shared.uKelpSunColor.value.copy(sky.sunColor);
      }
      if (!ready) return;
      if (camera) camPos = camera.position;
      if (!camPos) return;
      const cx = Math.floor(camPos.x / CELL), cz = Math.floor(camPos.z / CELL);
      if (cx !== lastCx || cz !== lastCz) place(cx, cz);
      else updateLods(camPos);
      if (repackNeeded) repack();

      // ---- Spring sway driven by the shared swell field ----
      const step = Math.min(Math.max(dt, 0), 0.05);
      const damp = 0.34;       // damping ratio: a crest shoves the plant, it swings through and settles
      let bendSum = 0, bendMax = 0, awake = 0;
      for (let i = 0; i < livePlants; i++) {
        const p = plants[i];
        if (!p.active) continue;
        // Pending patches (outside the camera's view) keep their last pose and cost nothing.
        // A patch hidden only by the draw gate (graphics tier / above water) still sways.
        const pb = p.bucket;
        if (!pb.mesh || (pb.entry ? pb.entry.on === false : !pb.mesh.visible)) continue;
        awake++;
        // The plant's holdfast rides the passing swell: its slope and the rise and fall of
        // the surface are the drive, so the fronds lean with every crest that rolls over.
        const wv = ambientWaveAt(p.x, p.z, time, gain);
        const slopeAlong = wv.sx * ALONG_X + wv.sz * ALONG_Z;
        const slopeAcross = wv.sx * ACROSS_X + wv.sz * ACROSS_Z;
        // Steady stream lean + slow surge, swell slope shove and surface lift, plus a
        // faint cross-swell wander so every plant sways a little differently.
        const alongDrive = 0.12 + 0.07 * Math.sin(time * (0.42 + p.phase * 0.2) + p.phase * 6.283)
          + slopeAlong * 3.1 + wv.height * 0.22 * (0.5 + 0.5 * p.phase);
        const acrossDrive = 0.055 * Math.sin(time * 0.57 + p.phase * 9.1) + slopeAcross * 2.2;
        const tx = ALONG_X * alongDrive + ACROSS_X * acrossDrive;
        const tz = ALONG_Z * alongDrive + ACROSS_Z * acrossDrive;
        const w = p.omega;
        if (step > 0) {
          // Semi-implicit Euler damped spring toward the drive vector.
          p.vx += ((tx - p.bx) * w * w - 2 * damp * w * p.vx) * step;
          p.vz += ((tz - p.bz) * w * w - 2 * damp * w * p.vz) * step;
          p.bx += p.vx * step;
          p.bz += p.vz * step;
          // Keep the spring state finite and bounded under any frame time.
          if (!Number.isFinite(p.bx) || !Number.isFinite(p.bz)) { p.bx = 0; p.bz = 0; p.vx = 0; p.vz = 0; }
          const m = Math.hypot(p.bx, p.bz);
          if (m > 1.25) { p.bx *= 1.25 / m; p.bz *= 1.25 / m; p.vx *= 0.5; p.vz *= 0.5; }
        }
        const b = p.bucket;
        b.bend[p.slot * 2] = p.bx;
        b.bend[p.slot * 2 + 1] = p.bz;
        const mag = Math.hypot(p.bx, p.bz);
        bendSum += mag;
        if (mag > bendMax) bendMax = mag;
      }
      stats.bendMean = awake ? bendSum / awake : 0;
      stats.bendMax = bendMax;
      stats.tipsMax = maxTop + 1.2;   // headroom for the wave lift term at the tips
      stats.tipsMin = SEABED_Y;
      for (const b of buckets) if (b.mesh && b.used && (b.entry ? b.entry.on : b.mesh.visible)) b.bendAttr.needsUpdate = true;
    },
  };
}

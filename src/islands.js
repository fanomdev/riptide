/**
 * Random islands scattered across the game map.
 *
 * The height fields are baked offline (see tools/island-generator.html, which
 * uses the island noise from procedural-terrains) and shipped as
 * public/models/island-seeds.json. Here each field is shaped into an island
 * with its own radial falloff so the coast is real shoreline (not a whole-board
 * plateau), then meshed as a lightweight polar grid with vertex colours and
 * lit by the scene's own sun and fog.
 */
import * as THREE from 'three';
import { view } from './viewCull.js';
import { ISLAND_PARS, ISLAND_COLOR, ISLAND_ROUGH, ISLAND_EMISSIVE, ISLAND_NORMAL } from './shaders/island.js';

const DATA_URL = `${import.meta.env.BASE_URL}models/island-seeds.json`;

// Layout: a fixed ring of islands around the starting water, never touching the
// spawn or each other. Every game load picks seeds/yaw/scale from this layout,
// so the map is random-looking but always navigable.
const ISLAND_COUNT = 8;
const DIST_MIN = 720;      // nearest island is this far from the starting water (m)
const DIST_MAX = 2300;     // farthest island (m) — a long voyage across open sea
const RADIUS_MIN = 68;
const RADIUS_MAX = 140;
const MIN_GAP = 380;       // metres of open water between coastlines
const RINGS = 40;
const SECTORS = 64;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// Same seed the game has always used for the sea surface, so the archipelago is
// stable between reloads unless the player asks for a new map via ?islands=<seed>.
function layoutSeed() {
  const q = new URLSearchParams(location.search).get('islands');
  const n = q == null ? NaN : Number(q);
  return Number.isFinite(n) ? (n | 0) : 20260611;
}

function placeIslands(rng) {
  const spots = [];
  let guard = 0;
  while (spots.length < ISLAND_COUNT && guard++ < 4000) {
    const ang = rng() * Math.PI * 2;
    const dist = DIST_MIN + Math.sqrt(rng()) * (DIST_MAX - DIST_MIN);
    const x = Math.cos(ang) * dist, z = Math.sin(ang) * dist;
    const radius = RADIUS_MIN + rng() * (RADIUS_MAX - RADIUS_MIN);
    let ok = true;
    for (const s of spots) {
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < s.radius + radius + MIN_GAP) { ok = false; break; }
    }
    if (!ok) continue;
    spots.push({ x, z, radius, yaw: rng() * Math.PI * 2, gain: 0.82 + rng() * 0.34, wob: [rng() * 6.283, rng() * 6.283, rng() * 6.283] });
  }
  return spots;
}

function makeIslandMesh(field, spot, mat) {
  const { n, span, data, min, max, seed } = field;
  const R = spot.radius;
  const peak = 44 + ((seed * 2654435761) >>> 0) / 4294967296 * 28; // 44..72 m summit
  const wob = spot.wob;

  // Height in local metres for a point at polar (rn ∈ [0,1], theta).
  const heightAtPolar = (rn, rnWob, theta) => {
    // Sample the baked field with bilinear filtering.
    const u = (Math.cos(theta) * rn * rnWob * 0.86 * 0.5 + 0.5) * (n - 1);
    const v = (Math.sin(theta) * rn * rnWob * 0.86 * 0.5 + 0.5) * (n - 1);
    const i0 = clamp(Math.floor(u), 0, n - 2), j0 = clamp(Math.floor(v), 0, n - 2);
    const fu = clamp(u - i0, 0, 1), fv = clamp(v - j0, 0, 1);
    const a = data[j0 * n + i0], b = data[j0 * n + i0 + 1], c = data[(j0 + 1) * n + i0], d = data[(j0 + 1) * n + i0 + 1];
    const fn = ((a + (b - a) * fu) + ((c + (d - c) * fu) - (a + (b - a) * fu)) * fv - min) / (max - min || 1);
    const raw = fn * (peak + 9) - 9;
    const mask = 1 - smoothstep(0.20, 0.97, rn);
    return clamp(raw * mask - 5 * (1 - mask), -7, 90) * spot.gain;
  };

  const verts = 1 + RINGS * SECTORS;
  const positions = new Float32Array(verts * 3);
  const colors = new Float32Array(verts * 3);
  const heights = new Float32Array(verts);
  const radii = new Float32Array(verts);
  const thetas = new Float32Array(verts);

  heights[0] = heightAtPolar(0, 1, 0); radii[0] = 0; thetas[0] = 0;
  positions[0] = 0; positions[1] = heights[0]; positions[2] = 0;
  let p = 3;
  for (let ring = 1; ring <= RINGS; ring++) {
    const rn = ring / RINGS;
    for (let s = 0; s < SECTORS; s++) {
      const theta = (s / SECTORS) * Math.PI * 2;
      const wobble = 1 + 0.15 * Math.sin(2 * theta + wob[0]) + 0.09 * Math.sin(3 * theta + wob[1]) + 0.05 * Math.sin(5 * theta + wob[2]);
      const idx = 1 + (ring - 1) * SECTORS + s;
      radii[idx] = rn * wobble;
      thetas[idx] = theta;
      const h = ring === RINGS ? -5.5 : heightAtPolar(rn, wobble, theta);
      heights[idx] = h;
      positions[p++] = Math.cos(theta) * R * rn * wobble;
      positions[p++] = h;
      positions[p++] = Math.sin(theta) * R * rn * wobble;
    }
  }

  // Vertex colours: wet sand at the waterline, warm sand beach, grass inland,
  // rock on steep faces and the highest ridges. Noise breaks up the bands.
  const c = new THREE.Color();
  for (let i = 0; i < verts; i++) {
    const h = heights[i];
    let slope = 0;
    if (i > 0) {
      const ring = Math.floor((i - 1) / SECTORS) + 1;
      const s = (i - 1) % SECTORS;
      const h0 = heights[1 + (ring - 1) * SECTORS + s];
      const hA = heights[1 + (Math.min(RINGS, ring + 1) - 1) * SECTORS + s];
      const hB = heights[1 + (ring - 1) * SECTORS + ((s + 1) % SECTORS)];
      const dr = R / RINGS, ds = Math.max(1, R * (ring / RINGS) * (Math.PI * 2 / SECTORS));
      slope = Math.max(Math.abs(hA - h0) / dr, Math.abs(hB - h0) / ds);
    }
    const jitter = Math.sin(i * 12.9898 + seed * 0.37) * 0.5 + 0.5;
    const n = Math.sin(i * 78.233 + seed) * 0.5 + 0.5;
    if (h < 0.35) c.setRGB(0.62, 0.56, 0.42).lerp(new THREE.Color(0.36, 0.38, 0.33), clamp(-h / 6, 0, 1)); // wet shallows
    else if (h < 2.3 + n * 0.8) c.setRGB(0.86, 0.78, 0.58); // beach sand
    else {
      const grass = new THREE.Color().setRGB(0.30 + jitter * 0.06, 0.47 + jitter * 0.07, 0.22 + jitter * 0.04);
      const rock = new THREE.Color().setRGB(0.46 + jitter * 0.06, 0.44 + jitter * 0.05, 0.41 + jitter * 0.05);
      const rocky = clamp(smoothstep(0.85, 1.5, slope) + smoothstep(peak * 0.82, peak * 1.02, h), 0, 1);
      c.copy(grass).lerp(rock, rocky);
      // thin sand fringe where grass starts
      c.lerp(new THREE.Color(0.84, 0.76, 0.57), 1 - smoothstep(2.3, 3.9, h));
    }
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }

  const indices = [];
  const v = (ring, s) => 1 + (ring - 1) * SECTORS + (s % SECTORS);
  for (let s = 0; s < SECTORS; s++) indices.push(0, v(1, s + 1), v(1, s));
  for (let ring = 2; ring <= RINGS; ring++) {
    for (let s = 0; s < SECTORS; s++) {
      const a = v(ring - 1, s), b = v(ring - 1, s + 1), cc = v(ring, s), d = v(ring, s + 1);
      indices.push(a, b, cc, b, d, cc);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  // Where the waterline actually sits in each compass sector of the island: the radius at
  // which the mesh crosses sea level (interpolated between the last dry ring and the first
  // wet one). The coast is lobed, so the hull is kept clear of *this* shore, sector by
  // sector, instead of a circle round the farthest point of land — she can nose right up to
  // every beach and anchor in every cove.
  const coast = new Float32Array(SECTORS);
  let shoreRadius = 0;
  for (let s = 0; s < SECTORS; s++) {
    let dryRing = 0;
    for (let ring = 1; ring <= RINGS; ring++) {
      if (heights[1 + (ring - 1) * SECTORS + s] > 0.05) dryRing = ring;
    }
    if (dryRing === 0) { coast[s] = 0; continue; }
    const rA = R * radii[1 + (dryRing - 1) * SECTORS + s];
    let rCross = rA;
    if (dryRing < RINGS) {
      const hA = heights[1 + (dryRing - 1) * SECTORS + s];
      const hB = heights[1 + dryRing * SECTORS + s];
      const rB = R * radii[1 + dryRing * SECTORS + s];
      const frac = hA - hB > 1e-6 ? clamp(hA / (hA - hB), 0, 1) : 0;
      rCross = rA + frac * (rB - rA);
    }
    coast[s] = rCross;
    if (rCross > shoreRadius) shoreRadius = rCross;
  }

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = `island-${seed}`;
  mesh.position.set(spot.x, 0, spot.z);
  mesh.rotation.y = spot.yaw;
  // Bounding sphere from the baked field lets the renderer skip islands outside the view.
  mesh.frustumCulled = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return { mesh, shoreRadius, coast };
}

/**
 * Load the baked fields and add the archipelago to the scene.
 * Never throws: if the data is missing the sea simply stays open.
 */
export async function createIslands(scene) {
  const info = { ready: false, failed: null, group: null, list: [], seed: 0, triangles: 0, material: null };
  let doc;
  try {
    const res = await fetch(DATA_URL, { cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    doc = await res.json();
    if (doc.format !== 'riptide-island-seeds' || !Array.isArray(doc.fields) || !doc.fields.length) throw new Error('bad island data');
  } catch (err) {
    info.failed = String(err && err.message || err);
    return info;
  }

  const fields = doc.fields.map((f) => {
    let min = Infinity, max = -Infinity;
    for (const h of f.data) { if (h < min) min = h; if (h > max) max = h; }
    return { seed: f.seed, data: f.data, n: doc.n, span: doc.span, min, max };
  });

  const seed = layoutSeed();
  info.seed = seed;
  const rng = mulberry32(seed);
  const spots = placeIslands(rng);
  const group = new THREE.Group();
  group.name = 'islands';

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.0 });
  // Procedural surface on the shared island material: cracks, strata, sand ripples, wet
  // swash with foam, caustics on the shallows and a sky sheen on the wet film (see
  // shaders/island.js). The uniforms are ticked every frame by tickIslands().
  const uniforms = {
    uIslTime: { value: 0 },
    uIslGain: { value: 0.82 },
    uIslRain: { value: 0 },
    uIslCaustic: { value: 1 },
    uIslCausticCol: { value: new THREE.Color('#fff1d6') },
    uIslSky: { value: new THREE.Color('#b6dbef') },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + ISLAND_PARS)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + ISLAND_COLOR)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + ISLAND_ROUGH)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + ISLAND_EMISSIVE)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + ISLAND_NORMAL);
  };
  mat.customProgramCacheKey = () => 'island-real';
  info.material = mat;
  info.uniforms = uniforms;

  for (let i = 0; i < spots.length; i++) {
    const spot = spots[i];
    const field = fields[(i + Math.floor(rng() * fields.length)) % fields.length];
    const { mesh, shoreRadius, coast } = makeIslandMesh(field, spot, mat);
    group.add(mesh);
    info.triangles += mesh.geometry.index.count / 3;
    info.list.push({
      seed: field.seed,
      x: spot.x, z: spot.z, radius: spot.radius, yaw: spot.yaw, gain: spot.gain,
      shoreRadius, // outermost dry land (quick reject); the hull follows `coast` below
      coast,       // waterline radius per compass sector of the island mesh (local polar)
      peak: mesh.geometry.boundingSphere.radius,
      mesh,
    });
  }
  scene.add(group);
  info.group = group;
  info.ready = true;
  // Each island is its own part of the view: only the ones on screen are drawn, the
  // rest wait in pending until the camera turns toward them.
  const _up = new THREE.Vector3(0, 1, 0);
  for (const isl of info.list) {
    const bs = isl.mesh.geometry.boundingSphere;
    const sphere = new THREE.Sphere(
      bs ? bs.center.clone().applyAxisAngle(_up, isl.yaw).add(isl.mesh.position) : new THREE.Vector3(isl.x, 0, isl.z),
      bs ? bs.radius * 1.08 : isl.peak
    );
    view.add({ name: isl.mesh.name, kind: 'island', sphere, apply: (on) => { isl.mesh.visible = on; } });
  }
  return info;
}

const _causticCol = new THREE.Color();
const _causticWhite = new THREE.Color(1, 1, 1);
const _causticFallback = new THREE.Color(1, 0.95, 0.84);

/**
 * Drive the island surface shader each frame: clock, sea state (how high the swash runs
 * up), rain (soaks the surface), and the sun / sky (caustic strength and colour, the
 * Fresnel sheen on the wet band).
 */
export function tickIslands(info, time, gain, sunDir, sunColor, dark, horizon, rain, flash = 0) {
  const u = info && info.uniforms;
  if (!u) return;
  u.uIslTime.value = time;
  u.uIslGain.value = gain;
  u.uIslRain.value = clamp(rain || 0, 0, 1);
  const sunUp = clamp(((sunDir ? sunDir.y : 0.3) - 0.02) / 0.5, 0, 1);
  u.uIslCaustic.value = sunUp * (1 - clamp(dark || 0, 0, 1) * 0.85) + clamp(flash || 0, 0, 1) * 0.6;
  _causticCol.copy(sunColor || _causticFallback).lerp(_causticWhite, 0.35);
  u.uIslCausticCol.value.copy(_causticCol).multiplyScalar(0.9 + clamp(flash || 0, 0, 1) * 1.2);
  u.uIslSky.value.copy(horizon || _causticFallback);
}

/** Height of the tallest island at world (x,z), or 0 when open water. */
export function landHeightAt(info, x, z) {
  if (!info || !info.ready) return 0;
  let best = 0;
  for (const isl of info.list) {
    const dx = x - isl.x, dz = z - isl.z;
    if (dx * dx + dz * dz > isl.radius * isl.radius * 1.45) continue;
    const c = Math.cos(-isl.yaw), s = Math.sin(-isl.yaw);
    const lx = dx * c + dz * s, lz = -dx * s + dz * c;
    const rn = Math.hypot(lx, lz) / isl.radius;
    if (rn >= 1) continue;
    const geo = isl.mesh.geometry;
    const pos = geo.attributes.position;
    // Cheap vertical probe: nearest ring/sector vertex.
    let ring = clamp(Math.round(rn * RINGS), 0, RINGS);
    let theta = Math.atan2(lz, lx); if (theta < 0) theta += Math.PI * 2;
    let sec = Math.round((theta / (Math.PI * 2)) * SECTORS) % SECTORS;
    const h = ring === 0 ? pos.getY(0) : pos.getY(1 + (ring - 1) * SECTORS + sec);
    if (h > best) best = h;
  }
  return best;
}

/** Radius of the island's waterline at local bearing `theta` (radians), interpolated across sectors. */
export function coastRadiusAt(isl, theta) {
  let a = (theta / (Math.PI * 2)) * SECTORS;
  a -= Math.floor(a / SECTORS) * SECTORS;
  const i0 = Math.floor(a) % SECTORS, i1 = (i0 + 1) % SECTORS, f = a - Math.floor(a);
  return isl.coast[i0] * (1 - f) + isl.coast[i1] * f;
}

/**
 * Keep the hull off the beach: when she noses into an island shore, set her back on the
 * water's edge for that stretch of coast and kill the way into the sand. Because the limit
 * follows the real, lobed waterline (not a circle round the island's farthest point), she
 * can sail right up to every beach and round every headland; a glancing angle only scrubs
 * speed, so she keeps sliding along the coast instead of stopping dead in open water.
 */
export function keepShipOffshore(info, ship) {
  if (!info || !info.ready || !ship) return;
  const pad = 6.5; // hull half-length + fender: the bow noses up to the break of the waves
  for (const isl of info.list) {
    const dx = ship.baseX - isl.x, dz = ship.baseZ - isl.z;
    const dist = Math.hypot(dx, dz);
    if (dist >= isl.shoreRadius + pad || dist < 1e-3) continue;
    // Hull bearing in the island mesh's own frame (the mesh is turned by isl.yaw).
    const c = Math.cos(isl.yaw), s = Math.sin(isl.yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const limit = coastRadiusAt(isl, Math.atan2(lz, lx)) + pad;
    if (dist >= limit) continue;
    const nx = dx / dist, nz = dz / dist;
    ship.baseX = isl.x + nx * limit;
    ship.baseZ = isl.z + nz * limit;
    // Only scrub the way when she is driving steeply into the beach; at a glancing angle
    // the hull simply slides along the waterline and keeps her way on.
    const fx = -Math.sin(ship.yaw), fz = -Math.cos(ship.yaw);
    const intoShore = (fx * nx + fz * nz) * Math.sign(ship.speed || 1);
    if (intoShore < -0.5) ship.speed *= 0.35;
  }
}

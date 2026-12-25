/**
 * Sea spray and hull wash. Plumes and fine droplets are simulated on the GPU:
 * every particle records where and when it was born and how it was thrown, and
 * the shader works out where it is now — air drag, wind carry and gravity — so
 * a wave's burst stays smooth at any frame rate and keeps drifting downwind.
 * Two clouds share one blueprint: big soft plume sprites (mist) and small
 * sharp droplets. `hullWash` reads the water level at 28 stations along both
 * sides of the hull every frame: water climbing into the hull, or the bow
 * plunging into a wave, throws plumes, sheets and droplets from that station.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from './math.js';

const MIRROR = 1800;       // caller-visible tally pool (live droplet / mist counts)
const STATIONS = 28;       // 14 along each side of the hull, bow to stern
const MAX_PLUMES = 1792;   // directional mist sprites alive at once
const MAX_PUFFS = 1400;    // round spray clumps alive at once
const MAX_DROPS = 24576;   // fine droplets alive at once
const BOW_Z = -6.3;        // bow probe used to sense a wave being struck head-on
const STERN_Z = 5.2;       // last station sits at the quarter
const STATION_STEP = (STERN_Z - BOW_Z) / 13;

/** Half-width of the hull at a local z, read from the ship's own lofted sections. */
function hullHalfBeam(ship, lz) {
  const sec = ship._sec;
  if (!sec || !sec.length) return 1.55 - 1.05 * Math.pow(Math.max(0, -lz / 6.6), 2.2);
  if (lz <= sec[sec.length - 1].z) return sec[sec.length - 1].w;
  if (lz >= sec[0].z) return sec[0].w;
  for (let i = 1; i < sec.length; i++) {
    const a = sec[i - 1], b = sec[i];      // sections run stern (+z) to bow (-z)
    if (lz <= a.z && lz >= b.z) return a.w + (b.w - a.w) * ((a.z - lz) / (a.z - b.z));
  }
  return 1.4;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Add a soft elliptical blob to a scalar image. */
function stamp(field, S, cx, cy, ux, uy, len, thick, amp) {
  const r = Math.ceil(Math.max(len, thick) * 3.4 * S) + 1;
  const px = cx * S, py = cy * S;
  const x0 = Math.max(0, Math.floor(px) - r), x1 = Math.min(S - 1, Math.floor(px) + r);
  const y0 = Math.max(0, Math.floor(py) - r), y1 = Math.min(S - 1, Math.floor(py) + r);
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5) / S - cy;
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5) / S - cx;
      const a = (dx * ux + dy * uy) / len, b = (-dx * uy + dy * ux) / thick;
      const q = a * a + b * b;
      if (q < 9) field[y * S + x] += amp * Math.exp(-q * 2.2);
    }
  }
}

/**
 * A spray burst: a fan of wispy vapour with droplets scattered through it,
 * drawn once into a texture. The burst leaves the root low in the frame and
 * curls up and outward in feathered strands and soft billows; each plume
 * sprite picks a rotation and mirror so it trails the direction it was thrown.
 */
export function makePlumeTexture(S = 512) {
  const rand = rng(0x5eed51);
  const field = new Float32Array(S * S);
  // The burst: a dense head of thrown water up and to the left, streaming off
  // in torn fingers toward the lower right (v points up).
  const hx = 0.3, hy = 0.7;
  const ax = 0.6, ay = -0.8;           // direction the spray is thrown
  const px = 0.8, py = 0.6;            // across the throw
  const at = (along, across) => [hx + ax * along + px * across, hy + ay * along + py * across];

  // 1) A faint haze so the gaps between sprays are not dead black.
  for (let y = 0; y < S; y++) {
    const v = (y + 0.5) / S;
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S;
      const dx = (u - 0.42) / 0.33, dy = (v - 0.54) / 0.32;
      field[y * S + x] = 0.035 * Math.exp(-(dx * dx + dy * dy));
    }
  }
  // 2) Fingers: long strands of spray thrown out from the head, each a chain of
  //    small beads with stray drops beside it, so they read as torn water.
  const FINGERS = 24;
  const strands = [];
  for (let i = 0; i < FINGERS; i++) {
    const off0 = (i + 0.2 + rand() * 0.6) / FINGERS - 0.5;
    const reach = 0.34 + rand() * 0.56 * (1 - 0.55 * Math.abs(off0));
    const curl = (rand() * 2 - 1) * 0.5;
    const phase = rand() * 6.283, wav = 0.9 + rand() * 0.9;
    const steps = Math.floor(22 + reach * 66);
    let along = (rand() - 0.5) * 0.1, across = off0 * 0.26 + (rand() - 0.5) * 0.05;
    let ang = off0 * 1.4 + (rand() - 0.5) * 0.2;
    const trail = [];
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      const [ux, uy] = at(along, across);
      if ((k & 1) === 0) trail.push([along, across, f]);
      // Beads swell out of the head, then thin to a tip; brightness breaks up
      // along the finger so it looks torn rather than painted.
      const w = (0.008 + 0.022 * Math.sin(Math.PI * Math.min(1, f * 1.25 + 0.14))) * (0.6 + rand() * 0.7);
      stamp(field, S, ux, uy, 1, 0, w * 1.25, w, (0.025 + 0.075 * (1 - f)) * (0.3 + rand() * 1.2));
      if (rand() < 0.6) {
        const side = (rand() * 2 - 1) * (0.018 + 0.07 * f);
        const [sx, sy] = at(along, across + side);
        const dr = 0.0016 + Math.pow(rand(), 2.5) * 0.004;
        stamp(field, S, sx, sy, 1, 0, dr * 1.3, dr, (0.25 + rand() * 0.45) * (1 - 0.5 * f));
      }
      const ds = reach / steps;
      along += ds * Math.cos(ang); across += ds * Math.sin(ang);
      ang += (curl + wav * Math.sin(f * 9 + phase)) * ds * 1.6;
    }
    strands.push(trail);
  }
  // 3) The dense head where the burst leaves the sea: loose soft clumps packed
  //    together with close beads over them, brightest at the core.
  for (let i = 0; i < 18; i++) {
    const a = (rand() * 2 - 1) * 0.2, b = (rand() * 2 - 1) * 0.17;
    const [ux, uy] = at(a, b);
    const r = 0.045 + rand() * 0.06;
    stamp(field, S, ux, uy, 1, 0, r * 1.15, r, 0.03 + rand() * 0.05);
  }
  for (let i = 0; i < 800; i++) {
    const a = (rand() * 2 - 1) * 0.24, b = (rand() * 2 - 1) * 0.21;
    const g = Math.exp(-(a * a + b * b) * 7);
    const [ux, uy] = at(a, b);
    const r = 0.0016 + Math.pow(rand(), 3) * 0.0046;
    stamp(field, S, ux, uy, 1, 0, r * 1.3, r, (0.13 + rand() * 0.3) * (0.4 + 0.6 * g));
  }
  // A few broad, faint billows trailing down the throw to give the fan its body.
  for (let i = 0; i < 16; i++) {
    const along = 0.25 + rand() * 0.75;
    const across = (rand() + rand() - 1) * (0.06 + along * 0.34);
    const [ux, uy] = at(along, across);
    const r = 0.06 + rand() * 0.06;
    stamp(field, S, ux, uy, 1, 0, r * 1.15, r, (0.035 + rand() * 0.04) * (1 - 0.45 * along));
  }
  // 4) Loose droplets: carried along the fingers and scattered wide through the fan.
  for (let i = 0; i < 6200; i++) {
    let along, across;
    if (rand() < 0.58) {
      const trail = strands[Math.floor(rand() * strands.length)];
      const p = trail[Math.floor(rand() * trail.length)];
      const f = p[2], off = (rand() + rand() - 1) * (0.012 + 0.055 * f);
      along = p[0] + (rand() - 0.5) * 0.02; across = p[1] + off;
    } else {
      along = Math.pow(rand(), 0.85) * 1.0;
      across = (rand() + rand() - 1) * (0.06 + along * 0.46);
    }
    const [ux, uy] = at(along, across);
    const r = 0.0013 + Math.pow(rand(), 3) * 0.0036;
    stamp(field, S, ux, uy, 1, 0, r * 1.3, r, (0.26 + rand() * 0.5) * (1 - 0.45 * Math.min(1, along)));
  }
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    const fy = Math.min(1, y / (S * 0.06), (S - 1 - y) / (S * 0.06));
    for (let x = 0; x < S; x++) {
      const fx = Math.min(1, x / (S * 0.06), (S - 1 - x) / (S * 0.06));
      const e = smoothstep(0, 1, Math.min(fx, fy));
      const i = y * S + x;
      const v = Math.round(Math.min(1, field[i] * e) * 255);
      data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * A round clump of spray with no preferred direction: overlapping soft
 * billows with fine droplets scattered through them. Camera-facing billboards
 * of this read as a volume of thrown water from any angle, so driving spray
 * keeps its body when the view swings round from the side to ahead or astern.
 */
export function makePuffTexture(S = 512) {
  const rand = rng(0x9a55f1);
  const field = new Float32Array(S * S);
  // 1) Soft haze so the gaps between billows still carry a little mist.
  for (let y = 0; y < S; y++) {
    const dy = (y + 0.5) / S - 0.5;
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S - 0.5;
      field[y * S + x] = 0.05 * Math.exp(-(dx * dx + dy * dy) / 0.05);
    }
  }
  // 2) Large billows: the body of the clump, kept inside the sprite's round crop.
  for (let i = 0; i < 16; i++) {
    const a = rand() * Math.PI * 2, r = Math.pow(rand(), 0.75) * 0.2;
    const cx = 0.5 + Math.cos(a) * r, cy = 0.5 + Math.sin(a) * r;
    const th = rand() * Math.PI * 2, len = 0.06 + rand() * 0.07, thick = len * (0.62 + rand() * 0.34);
    stamp(field, S, cx, cy, Math.cos(th), Math.sin(th), len, thick, 0.10 + rand() * 0.15);
  }
  // 3) Small torn knots on the billows' rims.
  for (let i = 0; i < 46; i++) {
    const a = rand() * Math.PI * 2, r = Math.pow(rand(), 0.62) * 0.3;
    const cx = 0.5 + Math.cos(a) * r, cy = 0.5 + Math.sin(a) * r;
    const th = rand() * Math.PI * 2, len = 0.016 + rand() * 0.032, thick = len * (0.6 + rand() * 0.4);
    stamp(field, S, cx, cy, Math.cos(th), Math.sin(th), len, thick, 0.14 + rand() * 0.2);
  }
  // 4) Droplets: dense at the heart, thinning to a fine fringe.
  for (let i = 0; i < 2800; i++) {
    const a = rand() * Math.PI * 2, r = Math.pow(rand(), 0.58) * 0.37;
    const cx = 0.5 + Math.cos(a) * r, cy = 0.5 + Math.sin(a) * r;
    const dr = 0.0013 + Math.pow(rand(), 2.6) * 0.0032;
    stamp(field, S, cx, cy, 1, 0, dr * 1.3, dr, (0.24 + rand() * 0.5) * (1 - 0.45 * r / 0.37));
  }
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    const dy = (y + 0.5) / S - 0.5;
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5) / S - 0.5;
      const e = smoothstep(0.49, 0.38, Math.hypot(dx, dy));
      const i = y * S + x;
      const v = Math.round(Math.min(1, field[i] * e) * 255);
      data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

const VERTEX = /* glsl */ `
  attribute float birth;
  attribute vec4 flight;   // launch velocity (m/s) and life (s)
  attribute vec4 look;     // size (m), opacity, spin angle, windage
  uniform float uTime;
  uniform float uScale;
  uniform vec3 uWind;
  uniform float uHullY;
  uniform float uFlash;
  varying vec4 vColor;
  varying vec3 vSpin;
  void main() {
    float age = uTime - birth;
    float t = age / flight.w;
    if (age < 0.0 || t >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return; }
    // Drag bleeds off the launch velocity; whatever it no longer carries is
    // left to the wind. Light particles also fall more slowly.
    float windage = look.w;
    float drag = 1.32 * windage + 0.16;
    float kept = (1.0 - exp(-age * drag)) / drag;
    vec3 p = position + kept * flight.xyz + (age - kept) * uWind;
    p.y -= (4.905 - windage * 1.68) * age * age;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float dist = -mv.z;
    float perMetre = uScale / max(0.75, dist);
    float alpha = look.y * (1.0 - smoothstep(0.29, 1.0, t));
    float size = look.x;
    #ifdef PLUME
      size *= 0.46 + 1.06 * sqrt(t);
      alpha *= smoothstep(0.0, 0.074, t) * (1.0 - 0.62 * t);
    #else
      alpha *= min(1.0, size * perMetre);
    #endif
    alpha *= smoothstep(1.25, 3.4, dist) * (1.0 - smoothstep(88.0, 145.0, dist));
    float seed = fract(sin(look.z * 165.31) * 17.234);
    // Spray catches the sky, so its body brightens as it climbs away from the sea.
    float bright = (0.25 + 0.20 * smoothstep(0.28, 5.2, p.y - uHullY) + 0.17 * windage) * (0.66 + seed * 0.74);
    vec3 col = bright * vec3(0.84, 0.91, 1.0) + uFlash * vec3(0.80, 0.88, 1.0) * 0.34;
    #ifndef PLUME
      col *= 1.46 + windage * 0.54;
    #endif
    #ifdef PUFF
      // A water clump throws light every way; keep it bright whoever is looking.
      col *= 1.9 + 0.5 * windage;
    #endif
    vColor = vec4(col, alpha);
    vec3 dir = mat3(viewMatrix) * vec3(flight.x, 0.0, flight.z);
    float side = dir.x < 0.0 ? -1.0 : 1.0;
    float spin = look.z + side * 0.24 - 0.32 * t;
    vSpin = vec3(cos(spin), sin(spin), side);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(size * perMetre, 1.2, 512.0);
  }
`;

const PLUME_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPlume;
  uniform float uFade;
  varying vec4 vColor;
  varying vec3 vSpin;
  void main() {
    vec2 q = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y) - 0.5;
    vec2 uv = mat2(vSpin.x, vSpin.y, -vSpin.y, vSpin.x) * vec2(q.x * vSpin.z, q.y) + 0.5;
    float mask = texture2D(uPlume, uv).r;
    mask *= 0.29 + 4.21 * mask;
    float a = min(0.88, vColor.a * mask * 0.38 * (1.0 - smoothstep(0.39, 0.5, length(q))));
    gl_FragColor = vec4(vColor.rgb, a * uFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const PUFF_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPlume;
  uniform float uFade;
  varying vec4 vColor;
  varying vec3 vSpin;
  void main() {
    vec2 q = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y) - 0.5;
    vec2 uv = mat2(vSpin.x, vSpin.y, -vSpin.y, vSpin.x) * vec2(q.x * vSpin.z, q.y) + 0.5;
    float mask = texture2D(uPlume, uv).r;
    mask *= 0.55 + 2.6 * mask;
    float a = min(0.86, vColor.a * mask * 0.85 * (1.0 - smoothstep(0.41, 0.5, length(q))));
    gl_FragColor = vec4(vColor.rgb, a * uFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const DROP_FRAG = /* glsl */ `
  precision highp float;
  uniform float uFade;
  varying vec4 vColor;
  varying vec3 vSpin;
  void main() {
    vec2 q = gl_PointCoord - 0.5;
    float a = vColor.a * (1.0 - smoothstep(0.04, 0.245, dot(q, q)));
    gl_FragColor = vec4(vColor.rgb, a * uFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

let plumeMap = null, puffMap = null;

/** One GPU particle pool: twelve floats per particle, only new records uploaded. */
class Pool {
  constructor(capacity, material, renderOrder, name) {
    this.capacity = capacity;
    this.cursor = 0;
    this.uploaded = 0;
    this.count = 0;
    this.data = new Float32Array(capacity * 12);
    this.buffer = new THREE.InterleavedBuffer(this.data, 12);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geo.setAttribute('birth', new THREE.InterleavedBufferAttribute(this.buffer, 1, 3));
    geo.setAttribute('flight', new THREE.InterleavedBufferAttribute(this.buffer, 4, 4));
    geo.setAttribute('look', new THREE.InterleavedBufferAttribute(this.buffer, 4, 8));
    geo.setDrawRange(0, 0);
    this.geometry = geo;
    this.points = new THREE.Points(geo, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = renderOrder;
    this.points.name = name;
  }

  emit(x, y, z, birth, vx, vy, vz, life, size, alpha, angle, windage) {
    const d = this.data;
    let i = this.cursor * 12;
    d[i++] = x; d[i++] = y; d[i++] = z; d[i++] = birth;
    d[i++] = vx; d[i++] = vy; d[i++] = vz; d[i++] = life;
    d[i++] = size; d[i++] = alpha; d[i++] = angle; d[i++] = windage;
    this.cursor = (this.cursor + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  flush() {
    if (this.cursor === this.uploaded) return;
    if (this.cursor < this.uploaded) {
      this.buffer.addUpdateRange(this.uploaded * 12, (this.capacity - this.uploaded) * 12);
      this.uploaded = 0;
    }
    this.buffer.addUpdateRange(this.uploaded * 12, (this.cursor - this.uploaded) * 12);
    this.buffer.needsUpdate = true;
    this.geometry.setDrawRange(0, this.count);
    this.uploaded = this.cursor;
  }

  clear() {
    this.cursor = this.uploaded = this.count = 0;
    this.buffer.clearUpdateRanges();
    this.geometry.setDrawRange(0, 0);
  }
}

export class Spray {
  constructor(scene) {
    // Live-particle tally pool: plumes and droplets write their life, kind and
    // launch here as they are born so callers can count what is in the air.
    this.count = 0;
    this.pos = new Float32Array(MIRROR * 3);
    this.vel = new Float32Array(MIRROR * 3);
    this.life = new Float32Array(MIRROR);
    this.maxLife = new Float32Array(MIRROR);
    this.size = new Float32Array(MIRROR);
    this.kind = new Float32Array(MIRROR);
    this.alpha = new Float32Array(MIRROR);
    this.cursor = 0;

    this.time = 0;
    this._lastDt = 1 / 60;
    this.windX = 0;
    this.windZ = 0;
    this.breezeSink = -0.41;

    // Hull-station memory: water depth last frame, the slam still ringing
    // there, and the bow's own wave impact.
    this._lastDepth = new Float32Array(STATIONS).fill(NaN);
    this._impacts = new Float32Array(STATIONS);
    this._bowPrev = NaN;
    this._impact = 0;
    this.washForce = 0;    // strongest station force seen this frame
    // Graphics tier: fraction of spray particles emitted (1 = full) and hull-station
    // stride (2 = every other station, half the wash reads). Pools keep their full
    // capacity; only what is thrown each frame is trimmed.
    this.emitScale = 1;
    this.stationStride = 1;
    this.washCount = 0;    // clusters emitted since load
    this.impact = 0;       // bow impact driving the wash (0..1)
    this.cloudCount = 0;   // plumes emitted since load
    this.dropCount = 0;    // droplets emitted since load

    if (!plumeMap) plumeMap = makePlumeTexture(512);
    if (!puffMap) puffMap = makePuffTexture(512);
    const shared = {
      uTime: { value: 0 },
      uScale: { value: 800 },
      uWind: { value: new THREE.Vector3(0, -0.41, 0) },
      uHullY: { value: 0 },
      uFlash: { value: 0 },
      uFade: { value: 1 },
      uPlume: { value: plumeMap },
    };
    this.uniforms = shared;
    this.material = new THREE.ShaderMaterial({
      uniforms: shared, transparent: true, depthWrite: false,
      vertexShader: VERTEX, fragmentShader: DROP_FRAG,
    });
    this.plumeMaterial = new THREE.ShaderMaterial({
      uniforms: shared, transparent: true, depthWrite: false,
      defines: { PLUME: 1 }, vertexShader: VERTEX, fragmentShader: PLUME_FRAG,
    });
    this.puffMaterial = new THREE.ShaderMaterial({
      uniforms: { ...shared, uPlume: { value: puffMap } }, transparent: true, depthWrite: false,
      defines: { PLUME: 1, PUFF: 1 }, vertexShader: VERTEX, fragmentShader: PUFF_FRAG,
    });
    this.plumes = new Pool(MAX_PLUMES, this.plumeMaterial, 3, 'spray-plumes');
    this.puffs = new Pool(MAX_PUFFS, this.puffMaterial, 3, 'spray-puffs');
    this.drops = new Pool(MAX_DROPS, this.material, 4, 'spray-drops');
    scene.add(this.plumes.points, this.puffs.points, this.drops.points);
  }

  /** Record a live particle in the tally pool. */
  _tally(x, y, z, vx, vy, vz, life, size, kind, alpha) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MIRROR;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.size[i] = size; this.kind[i] = kind; this.alpha[i] = alpha;
  }

  /** Birth stamp slightly in the past so particles spread across the frame. */
  _birth(rand) { return this.time - (typeof rand === 'function' ? rand() : rand) * this._lastDt; }

  _plume(x, y, z, birth, vx, vy, vz, life, size, alpha, angle, windage) {
    this.plumes.emit(x, y, z, birth, vx, vy, vz, life, size, clamp(alpha, 0, 1.6), angle, windage);
    this.cloudCount++;
    this._tally(x, y, z, vx, vy, vz, life, size, 1, 1);
  }

  /** A round clump of spray; orientation-free, so it reads as volume from every angle. */
  _puff(x, y, z, birth, vx, vy, vz, life, size, alpha, angle, windage) {
    this.puffs.emit(x, y, z, birth, vx, vy, vz, life, size, clamp(alpha, 0, 1.6), angle, windage);
    this.cloudCount++;
    this._tally(x, y, z, vx, vy, vz, life, size, 1, 1);
  }

  _drop(x, y, z, birth, vx, vy, vz, life, size, alpha, windage) {
    this.drops.emit(x, y, z, birth, vx, vy, vz, life, size, clamp(alpha, 0, 1), 0, windage);
    this.dropCount++;
    this._tally(x, y, z, vx, vy, vz, life, size, 0, 1);
  }

  /** Point the spray downwind; (x, z) is the weather wind in world m/s. */
  setWind(x, z) { this.windX = x; this.windZ = z; }

  /** Lightning flash 0..1+ so the spray lights up with the scene. */
  setFlash(v) { this.uniforms.uFlash.value = v; }

  /** Forget the last water depth everywhere (after a teleport or sea change). */
  resetSurface() {
    this.plumes.clear();
    this.puffs.clear();
    this.drops.clear();
    this._lastDepth.fill(NaN);
    this._impacts.fill(0);
    this._bowPrev = NaN;
    this._impact = 0;
    this.life.fill(0);
    this.alpha.fill(0);
  }

  /**
   * A burst of water thrown up from one point: `impact` (~1..8) scales how
   * many droplets and plumes go up and how hard.
   */
  burst(x, y, z, impact = 5, size = 1) {
    const rand = Math.random;
    const power = clamp(0.35 + impact * 0.11, 0.3, 1.6) * (0.6 + 0.4 * Math.sqrt(size));
    const k = this.emitScale;
    const plumes = Math.max(1, Math.round(clamp(2 + impact * 0.7 * size, 2, 14) * k));
    for (let i = 0; i < plumes; i++) {
      const a = rand() * Math.PI * 2, r = rand() * 0.6 * size;
      const vx = Math.cos(a) * (0.3 + rand() * 1.3) * power, vz = Math.sin(a) * (0.3 + rand() * 1.3) * power;
      const up = (0.8 + rand() * 2.6) * power;
      const life = 0.5 + 0.09 * up + rand() * 0.35;
      const birth = this._birth(rand);
      this._plume(
        x + Math.cos(a) * r, y - 0.15 + rand() * 0.3, z + Math.sin(a) * r, birth,
        vx, up, vz, life,
        (0.55 + rand() * 0.95) * (0.8 + 0.5 * size), (0.34 + rand() * 0.5) * power, rand() * 2 - 1, 0.45 + rand() * 0.45
      );
    }
    const drops = Math.max(3, Math.round(clamp(14 + impact * 9 * size, 10, 110) * k));
    for (let i = 0; i < drops; i++) {
      const a = rand() * Math.PI * 2, r = rand() * 0.5 * size;
      const sp = (0.5 + rand() * 1.6) * power;
      const up = (1.1 + rand() * 3.2) * power;
      const vx = Math.cos(a) * sp, vz = Math.sin(a) * sp;
      this._drop(
        x + Math.cos(a) * r, y + rand() * 0.2, z + Math.sin(a) * r, this._birth(rand),
        vx, up, vz, 0.45 + 0.075 * up + rand() * 0.3, 0.007 + rand() * rand() * 0.03,
        0.5 + rand() * 0.45, 0.08 + rand() * 0.6
      );
    }
  }

  /**
   * A sheet of water thrown off a hull edge: (cx, cy, cz) is the edge centre,
   * (nx, nz) the outward normal, (ax, az) the edge tangent and `width` its
   * length; `power` (~0.2..4.4) scales the sheet.
   */
  curtain(cx, cy, cz, nx, nz, ax, az, width, power = 1) {
    const rand = Math.random;
    const p = clamp(power, 0.2, 4.4);
    const k = this.emitScale;
    const plumes = Math.max(1, Math.round(clamp(2 + width * 0.55 + p * 1.7, 3, 22) * k));
    for (let i = 0; i < plumes; i++) {
      const s = (rand() - 0.5) * width;
      const out = (0.4 + rand() * 1.7) * (0.45 + p * 0.32);
      const up = (0.9 + rand() * 2.7) * (0.5 + p * 0.2);
      const life = 0.5 + 0.085 * up + rand() * 0.35;
      this._plume(
        cx + ax * s + nx * (0.1 + rand() * 0.5), cy - 0.12 + rand() * 0.3, cz + az * s + nz * (0.1 + rand() * 0.5),
        this._birth(rand),
        nx * out + ax * (rand() - 0.5) * 0.7, up, nz * out + az * (rand() - 0.5) * 0.7, life,
        (0.55 + rand() * 1.0) * (0.8 + p * 0.14), (0.34 + rand() * 0.5) * (0.55 + p * 0.2), rand() * 2 - 1, 0.45 + rand() * 0.45
      );
    }
    const drops = Math.max(4, Math.round(clamp(22 + width * 9 + p * 13, 16, 190) * k));
    for (let i = 0; i < drops; i++) {
      const s = (rand() - 0.5) * width;
      const out = (0.6 + rand() * 2.4) * (0.45 + p * 0.3);
      const up = (1.3 + rand() * 3.3) * (0.5 + p * 0.2);
      const vx = nx * out + ax * (rand() - 0.5) * 1.4, vz = nz * out + az * (rand() - 0.5) * 1.4;
      this._drop(
        cx + ax * s + nx * (0.08 + rand() * 0.45), cy + rand() * 0.2, cz + az * s + nz * (0.08 + rand() * 0.45),
        this._birth(rand), vx, up, vz, 0.45 + 0.075 * up + rand() * 0.3,
        0.007 + rand() * rand() * 0.032, 0.5 + rand() * 0.45, 0.08 + rand() * 0.6
      );
    }
  }

  /** Small upward fizz when a body lands on the seabed. */
  seabedPuff(x, y, z) {
    const rand = Math.random;
    for (let i = 0; i < 10; i++) {
      const a = rand() * Math.PI * 2;
      this._plume(
        x + Math.cos(a) * 0.3, y + 0.15, z + Math.sin(a) * 0.3, this._birth(rand),
        Math.cos(a) * 0.3, 0.5 + rand(), Math.sin(a) * 0.3, 0.8 + rand() * 0.6,
        0.16 + rand() * 0.1, 0.3 + rand() * 0.2, rand() * 2 - 1, 0.5
      );
    }
  }

  /**
   * Hull-station wash. Reads the swell height along both sides of the hull and
   * compares it with the hull's own height there: water climbing quickly into
   * the hull is a wave hitting the ship, so plumes, sheets and fine droplets
   * are thrown outward and upward from that station.
   */
  hullWash(dt, ship, simTime, seaState) {
    if (!ship || !(dt > 0)) return;
    const rand = Math.random;
    const cs = Math.cos(ship.yaw), sn = Math.sin(ship.yaw);
    const cp = Math.cos(ship.pitch), sp = Math.sin(ship.pitch), sr = Math.sin(ship.roll);
    const speed = ship.speed || 0;
    // Standing wash builds with way on; Riptide's top speed is the full wash.
    const driving = smoothstep(0.3, 6.3, Math.abs(speed));
    const windMag = Math.hypot(this.windX, this.windZ);
    const cross = windMag > 1e-4 ? (this.windX * cs - this.windZ * sn) / windMag : 0;
    const crosswind = cross * (0.73 + 0.27 * Math.sin(1.72 * simTime));
    const lateralX = cs, lateralZ = -sn;      // ship-local +x in world
    const bowX = -sn, bowZ = -cs;             // ship-local -z (forward) in world

    // ---- Bow probe: how fast the water rises into the bow as she drives into it ----
    const bowY = ship.heave - BOW_Z * sp - 0.04;
    const bowHalf = hullHalfBeam(ship, BOW_Z) * 0.92;
    const bowL = ship.waveAt(-bowHalf, BOW_Z, simTime, seaState);
    const bowR = ship.waveAt(bowHalf, BOW_Z, simTime, seaState);
    const bowWater = (bowL + bowR) * 0.5;
    const bowDepth = bowWater - bowY;
    const prevBow = this._bowPrev;
    this._bowPrev = bowDepth;
    const bowRate = Number.isFinite(prevBow) ? (bowDepth - prevBow) / Math.max(0.001, dt) : 0;
    this.bowDepth = bowDepth;
    this.bowRate = bowRate;
    const bowContact = smoothstep(-1.05, -0.32, bowDepth);
    const bowReentry = smoothstep(-0.8, 0.0, bowDepth);
    // She drives her bow down into the face faster than the swell lifts her.
    const bowSlam = smoothstep(0.35, 1.9, Math.max(0, bowRate)) * bowReentry *
      smoothstep(0, 0.3, bowDepth - (Number.isFinite(prevBow) ? prevBow : bowDepth) + 0.16);
    this._impact = Math.max(bowSlam * bowContact, this._impact * Math.exp(-dt * 3.1));
    const impact = this._impact;
    this.impact = impact;

    // Surface speed at the ship (the travelling face lifts the thrown spray with it).
    const surfaceSpeed = clamp((ship.waveAt(0, 0, simTime + 0.006, seaState) - ship.waveAt(0, 0, simTime - 0.006, seaState)) / 0.012, -6, 6);
    let peakForce = 0;
    const emitK = this.emitScale;
    const stride = Math.max(1, this.stationStride | 0);

    for (const side of [-1, 1]) {
      for (let j = 0; j < 14; j++) {
        if (stride > 1 && j % stride !== 0) continue;
        const lz = BOW_Z + j * STATION_STEP;
        const aft = j > 11;
        // How much of the bow the station is: mirrors when she is making sternway.
        const bow = speed < -0.45 ? smoothstep(3.4, 6.0, lz) : 1 - smoothstep(-4.18, -0.81, lz);
        // Stand the stations on this ship's own hull line, a hand's width outboard.
        const lx = side * (hullHalfBeam(ship, lz) + 0.04);
        const p = ship._localToWorld(lx, lz);
        const stationY = ship.heave + lx * sr * cp - lz * sp - 0.04;
        const surface = ship.waveAt(lx, lz, simTime, seaState);
        const depth = surface - stationY;

        const station = side > 0 ? j : j + 14;
        const prior = this._lastDepth[station];
        this._lastDepth[station] = depth;
        // Water rising against the hull: 1 when it climbs several metres a second.
        const entry = Number.isFinite(prior) ? smoothstep(0.45, 2.2, (depth - prior) / Math.max(0.001, dt)) : 0;
        // A sudden port or starboard entry rings on for a moment after it lands.
        const slam = Math.max(this._impacts[station] * Math.exp(-dt * 6.3), entry * smoothstep(-1.15, -0.1, depth));
        this._impacts[station] = slam;
        const contact = smoothstep(-1.21, 0.07, depth);
        if (contact < 0.012) continue;

        // Standing wash along the hull, plus the shock of the wave itself. Scaled
        // up because this ship tops out well below the speeds the sea is drawn for.
        const running = driving * (0.42 + 0.72 * bow + (aft ? 0.56 : 0));
        const shock = impact * (0.14 + 0.7 * bow) + smoothstep(0.15, 1.5, depth) * 0.3 + slam * (0.9 + 0.88 * bow);
        const force = contact * Math.min(2.23, running + shock);
        if (force > peakForce) peakForce = force;
        // Spray is thrown only when a wave hits: a station washing over or the bow
        // coming down into a swell. Calm running water leaves no plume behind.
        const event = Math.max(slam, impact * (0.35 + 0.65 * bow)) * contact;
        if (event < 0.06) continue;
        const lift = 1 - 0.19 * side * crosswind + 0.073 * Math.sin(5.36 * simTime + side * 1.96 + j * 0.26);
        const jet = bow * smoothstep(0.34, 0.9, slam + 0.57 * impact) *
          (0.55 + 0.45 * Math.cos(8.12 * simTime + 1.8 * j + side * 1.06));
        const clusters = Math.floor((dt * (9 + 42 * event) * (0.55 + 0.45 * bow) + rand()) * emitK);
        for (let k = 0; k < clusters; k++) {
          this.washCount++;
          const outboard = 0.12 + rand() * 0.36;
          const x = p.x + (rand() - 0.5) * 0.45 + lateralX * side * outboard;
          const z = p.z + (rand() - 0.5) * 0.6 + lateralZ * side * outboard;
          const h = surface;
          // Each clump is a parcel of water thrown out and up off the hull: it leaves
          // the topsides, fans forward and aft so the burst has depth, and carries its
          // own puff and droplets, so it reads as volume from any viewing angle.
          const out = 0.8 + (1.7 + rand() * 1.9) * event;
          const sideway = (rand() - 0.5) * (1.1 + 2.6 * event);
          const up = 0.75 + rand() * 0.75 + Math.min(4.9, (1.25 + rand() * 1.45) * event * (0.85 + 0.75 * bow * lift));
          const lateral = side * out;
          const forward = speed * (aft ? -0.08 : 0.37 + 0.36 * bow) * (0.64 + rand() * 0.67) + sideway;
          // Ship-local (lateral, forward) to world: +x → (cs, -sn), bow → (-sn, -cs).
          const vx = lateralX * lateral + bowX * forward, vz = lateralZ * lateral + bowZ * forward;
          const size = (1.05 + rand() * 1.15) * (1.0 + event * 0.5 + bow * 0.35);
          const life = 0.5 + 0.07 * up + rand() * 0.3;
          const birth = this._birth(rand);

          // 1) Puff: a round clump of thrown water lifted clear of the boat.
          this._puff(
            x, h - 0.08 + rand() * 0.3, z, birth, vx, up + surfaceSpeed, vz, life, size,
            (0.6 + event * 0.32) * (0.5 + rand() * 0.7), rand() * Math.PI * 2, 0.42 + rand() * 0.5
          );

          // 2) The clump's body: droplets riding out with the puff.
          const parcel = Math.max(1, Math.round((3 + Math.floor(rand() * 4 + event * 4)) * emitK));
          for (let i = 0; i < parcel; i++) {
            this._drop(
              x + (rand() - 0.5) * 0.35, h + rand() * 0.22, z + (rand() - 0.5) * 0.35, birth,
              vx * (0.72 + rand() * 0.5) + (rand() - 0.5) * 0.7, up * (0.78 + rand() * 0.46) + surfaceSpeed,
              vz * (0.72 + rand() * 0.5) + (rand() - 0.5) * 0.7,
              life * (0.85 + rand() * 0.65), 0.011 + rand() * rand() * 0.034, 0.5 + rand() * 0.4, 0.3 + rand() * 0.45
            );
          }

          // 3) Bow sheet: when a wave bursts head-on against the hull the wash stands
          //    up as a flat fan against the bow, streaming out along the view.
          if (jet > 0.25) {
            const vy = Math.min(7.4, up * (1.15 + 0.3 * rand()) + 0.9 * jet);
            this._plume(
              x, h - 0.12, z, birth, vx * 0.9, vy + surfaceSpeed, vz * 0.94, life * 1.15, size * 1.2,
              0.44 * jet, rand() - 0.77, 0.48
            );
            const flights = Math.floor(56 * jet * emitK);
            for (let i = 0; i < flights; i++) {
              const s = 0.75 + rand() * 0.46;
              this._drop(
                x + rand() * 0.45 - 0.22, h, z + rand() * 0.6 - 0.3, birth,
                s * vx + rand() * 1.3 - 0.65, vy * (0.56 + 0.45 * rand()) + surfaceSpeed, s * vz + rand() * 1.3 - 0.65,
                life * (0.8 + rand() * 0.5), 0.008 + rand() * rand() * 0.034, 0.42 + rand() * 0.38, 0.17 + rand() * 0.35
              );
            }
          }

          // 4) Loose fine droplets thrown through and around the burst.
          const drops = Math.floor((3 + event * 14 + rand() * 2) * emitK);
          for (let i = 0; i < drops; i++) {
            const a = rand(), f = 0.34 + rand() * 0.94;
            this._drop(
              x + rand() * 0.3 - 0.15, h - 0.06 + rand() * 0.2, z + rand() * 0.36 - 0.18, birth,
              vx * f + (rand() - 0.5) * (1.2 + 1.6 * event), up * (0.3 + a * 1.15) + rand() * 0.55 + surfaceSpeed,
              vz * f + (rand() - 0.5) * (1.2 + 1.6 * event),
              life * (0.65 + rand() * 0.75), 0.007 + rand() * rand() * rand() * 0.03, 0.46 + rand() * 0.44, rand() * 0.6
            );
          }
        }
      }
    }
    this.washForce = peakForce;
  }

  update(dt, oceanHeight) {
    this._lastDt = Math.max(0.001, dt);
    this.time += dt;
    const u = this.uniforms;
    u.uTime.value = this.time;
    // Horizontal breeze carries the spray downwind; a slight sink is part of the air.
    u.uWind.value.set(this.windX * 2.9, this.breezeSink, this.windZ * 2.9);
    const ship = this._ship;
    if (ship) u.uHullY.value = ship.heave;
    // Age out the live tally pool.
    const life = this.life, alpha = this.alpha;
    for (let i = 0; i < MIRROR; i++) {
      if (life[i] > 0) {
        life[i] = Math.max(0, life[i] - dt);
        alpha[i] = life[i] > 0 ? 1 : 0;
      } else if (alpha[i] !== 0) alpha[i] = 0;
    }
    this.plumes.flush();
    this.puffs.flush();
    this.drops.flush();
  }

  /**
   * Graphics tier: scale how much spray is thrown (emit) and thin the hull stations
   * (stride 2 reads every other station). Pool capacities and the live tally pool are
   * untouched; existing particles simply live out their flight.
   */
  setQuality({ emit = this.emitScale, stride = this.stationStride } = {}) {
    this.emitScale = clamp(emit, 0.1, 1);
    this.stationStride = Math.max(1, stride | 0);
  }

  /** The ship whose hull height shades the spray (set from the frame loop). */
  setShip(ship) { this._ship = ship; }

  setViewport(height, fovDeg) {
    this.uniforms.uScale.value = height / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) * 0.5));
  }

  /** Underwater blend (0 above water .. 1 below); spray droplets belong to the air. */
  setUnderwater(k) {
    this.uniforms.uFade.value = 1 - clamp(k, 0, 1) * 0.92;
  }
}

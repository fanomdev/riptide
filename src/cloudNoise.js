/**
 * Tileable 3D noise volume for the volumetric cloud raymarch.
 *
 * A single 64^3 RGBA8 texture, baked once at startup so the sky shader can sample
 * smooth 3D noise with one hardware-filtered texture lookup instead of building it
 * out of dozens of shader hashes per step:
 *
 *   R  broad low-frequency fbm (the big cloud shapes and the weather/bank field)
 *   G  mid-frequency fbm (towers and lumps breaking up the shape)
 *   B  periodic Worley billows (cauliflower puffs that erode the silhouette)
 *   A  high-frequency fbm (fine wisps at the edges)
 *
 * Every channel is generated on a lattice that wraps around the tile, so lookups
 * repeat seamlessly in all three axes, and each is normalised to mean 0.5 with a
 * full 0..1 spread (mean +/- 3 sigma).
 */
import * as THREE from 'three';

const SIZE = 64;
const TAU = Math.PI * 2;

function ihash(x, y, z, seed) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 1274126177) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const modp = (a, p) => ((a % p) + p) % p;

/** Add one octave of periodic trilinear value noise to a channel buffer. */
function addValueOctave(buf, period, amp, seed) {
  const p = period;
  const lat = new Float32Array(p * p * p);
  for (let z = 0; z < p; z++) for (let y = 0; y < p; y++) for (let x = 0; x < p; x++) {
    lat[(z * p + y) * p + x] = ihash(x, y, z, seed);
  }
  const n = SIZE;
  for (let k = 0; k < n; k++) {
    const fz = ((k + 0.5) / n) * p, z0 = Math.floor(fz), z1 = modp(z0 + 1, p);
    let wz = fz - z0; wz = wz * wz * (3 - 2 * wz);
    const kz0 = modp(z0, p) * p * p, kz1 = z1 * p * p;
    for (let j = 0; j < n; j++) {
      const fy = ((j + 0.5) / n) * p, y0 = Math.floor(fy), y1 = modp(y0 + 1, p);
      let wy = fy - y0; wy = wy * wy * (3 - 2 * wy);
      const ky0 = modp(y0, p) * p, ky1 = y1 * p;
      const row = (k * n + j) * n;
      for (let i = 0; i < n; i++) {
        const fx = ((i + 0.5) / n) * p, x0 = Math.floor(fx), x1 = modp(x0 + 1, p);
        let wx = fx - x0; wx = wx * wx * (3 - 2 * wx);
        const xa = modp(x0, p), xb = x1;
        const c000 = lat[kz0 + ky0 + xa], c100 = lat[kz0 + ky0 + xb];
        const c010 = lat[kz0 + ky1 + xa], c110 = lat[kz0 + ky1 + xb];
        const c001 = lat[kz1 + ky0 + xa], c101 = lat[kz1 + ky0 + xb];
        const c011 = lat[kz1 + ky1 + xa], c111 = lat[kz1 + ky1 + xb];
        const a0 = c000 + (c100 - c000) * wx, a1 = c010 + (c110 - c010) * wx;
        const b0 = c001 + (c101 - c001) * wx, b1 = c011 + (c111 - c011) * wx;
        const lo = a0 + (a1 - a0) * wy, hi = b0 + (b1 - b0) * wy;
        buf[row + i] += amp * (lo + (hi - lo) * wz);
      }
    }
  }
}

/** Worley billows: the inverted distance to the nearest of one feature point per cell. */
function addWorleyOctave(buf, period, amp, seed) {
  const p = period;
  const px = new Float32Array(p * p * p), py = new Float32Array(p * p * p), pz = new Float32Array(p * p * p);
  for (let z = 0; z < p; z++) for (let y = 0; y < p; y++) for (let x = 0; x < p; x++) {
    const i = (z * p + y) * p + x;
    px[i] = 0.12 + 0.76 * ihash(x, y, z, seed + 1);
    py[i] = 0.12 + 0.76 * ihash(x, y, z, seed + 2);
    pz[i] = 0.12 + 0.76 * ihash(x, y, z, seed + 3);
  }
  const n = SIZE;
  for (let k = 0; k < n; k++) {
    const qz = ((k + 0.5) / n) * p, cz = Math.floor(qz);
    for (let j = 0; j < n; j++) {
      const qy = ((j + 0.5) / n) * p, cy = Math.floor(qy);
      const row = (k * n + j) * n;
      for (let i = 0; i < n; i++) {
        const qx = ((i + 0.5) / n) * p, cx = Math.floor(qx);
        let best = 1e9;
        for (let dz = -1; dz <= 1; dz++) {
          const nz = cz + dz, wz = modp(nz, p), oz = dz * p * p;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy, wy = modp(ny, p), oy = oz + dy * p;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx, wx = modp(nx, p), o = oy + dx;
              const fi = wy * p + wx;
              const fx = nx + px[fi] - qx, fy = ny + py[fi] - qy, fz = nz + pz[fi] - qz;
              const d2 = fx * fx + fy * fy + fz * fz;
              if (d2 < best) best = d2;
            }
          }
        }
        const dist = Math.sqrt(best);
        // Billow: 1 at the feature points, falling to 0 in the creases between cells.
        buf[row + i] += amp * (1 - Math.min(1, dist));
      }
    }
  }
}

function normalizeToByte(buf) {
  const n = buf.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += buf[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) { const d = buf[i] - mean; sq += d * d; }
  const sd = Math.sqrt(sq / n) || 1;
  const out = new Uint8Array(n);
  const k = 1 / (sd * 6);
  for (let i = 0; i < n; i++) {
    const v = 0.5 + (buf[i] - mean) * k;
    out[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
  }
  return out;
}

function channel(build) {
  const buf = new Float32Array(SIZE * SIZE * SIZE);
  build(buf);
  return normalizeToByte(buf);
}

export function createCloudNoiseTexture() {
  // Broad shape: 3 -> 24 cells per tile over four octaves.
  const R = channel((b) => {
    let amp = 1, p = 3;
    for (let o = 0; o < 4; o++) { addValueOctave(b, p, amp, 11 + o * 7); amp *= 0.5; p *= 2; }
  });
  // Mid detail: 6 -> 24 cells per tile.
  const G = channel((b) => {
    let amp = 1, p = 6;
    for (let o = 0; o < 3; o++) { addValueOctave(b, p, amp, 101 + o * 7); amp *= 0.5; p *= 2; }
  });
  // Billows: two Worley octaves (4 and 8 cells per tile).
  const B = channel((b) => {
    addWorleyOctave(b, 4, 1.0, 311);
    addWorleyOctave(b, 8, 0.5, 331);
  });
  // Fine wisps: 12 -> 24 cells per tile.
  const A = channel((b) => {
    addValueOctave(b, 12, 1.0, 503);
    addValueOctave(b, 24, 0.5, 521);
  });

  const n = SIZE;
  const data = new Uint8Array(n * n * n * 4);
  for (let i = 0; i < n * n * n; i++) {
    data[i * 4] = R[i];
    data[i * 4 + 1] = G[i];
    data[i * 4 + 2] = B[i];
    data[i * 4 + 3] = A[i];
  }
  const tex = new THREE.Data3DTexture(data, n, n, n);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  // Mip chain: the cloud march samples the volume at a level matched to its step
  // length, so long grazing steps read the smoothly filtered low octaves instead of
  // aliasing the fine detail into stripes.
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

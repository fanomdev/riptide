/**
 * Interactive ripple height field. A small CPU finite-difference wave equation
 * keeps the simulation deterministic and lets the buoyancy solver read the
 * exact same disturbance the GPU draws.
 */
import * as THREE from 'three';
import { clamp } from './math.js';

export const RIPPLE_N = 128;
export const RIPPLE_SIZE = 96;
export const RIPPLE_SCALE = 1.5;

export class RippleField {
  constructor(centerX = 0, centerZ = -2) {
    this.n = RIPPLE_N;
    this.size = RIPPLE_SIZE;
    this.cell = RIPPLE_SIZE / RIPPLE_N;
    this.centerX = centerX;
    this.centerZ = centerZ;
    // Three buffers: current height, previous height and the next height being
    // computed. The next buffer is essential: the wave equation must read one
    // complete, consistent time slice. Updating in place makes the scheme
    // unstable (it grew exponentially and flooded the whole grid with noise).
    this.h = new Float32Array(this.n * this.n);
    this.prev = new Float32Array(this.n * this.n);
    this.next = new Float32Array(this.n * this.n);
    this.c2 = 0.012;     // ripple speed ~= 4.9 m/s
    this.damp = 0.985;   // amplitude falls to 1/e in about 2.2 s
    this.accumulator = 0;

    this.data = new Uint8Array(this.n * this.n * 4);
    for (let i = 3; i < this.data.length; i += 4) this.data[i] = 255;
    this.texture = new THREE.DataTexture(this.data, this.n, this.n, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;
  }

  clear() {
    this.h.fill(0);
    this.prev.fill(0);
    this.next.fill(0);
    this.encode();
  }

  /**
   * Slide the simulated window so it follows a moving focus (the ship). The shift is
   * done in whole cells, so every ripple keeps its exact world position and shape;
   * cells that scroll in from outside the window simply start flat.
   */
  recenter(x, z) {
    const n = this.n;
    const dx = Math.round((x - this.centerX) / this.cell);
    const dz = Math.round((z - this.centerZ) / this.cell);
    if (dx === 0 && dz === 0) return false;
    const shift = (src) => {
      const dst = new Float32Array(n * n);
      const z0 = Math.max(0, dz), z1 = Math.min(n, n + dz);
      const x0 = Math.max(0, dx), x1 = Math.min(n, n + dx);
      for (let iz = z0; iz < z1; iz++) {
        const srcRow = iz * n, dstRow = (iz - dz) * n;
        for (let ix = x0; ix < x1; ix++) dst[dstRow + ix - dx] = src[srcRow + ix];
      }
      return dst;
    };
    this.h = shift(this.h);
    this.prev = shift(this.prev);
    this.next = new Float32Array(n * n);
    this.centerX += dx * this.cell;
    this.centerZ += dz * this.cell;
    this.encode();
    return true;
  }

  /** Add a smooth crater; used for falling objects, clicks and impacts. */
  impulse(x, z, strength, radius = 1.3) {
    this._stamp(x, z, strength, radius, true);
  }

  /** Add velocity only; used for continuous wake forcing under floating objects. */
  push(x, z, strength, radius = 1.0) {
    this._stamp(x, z, strength, radius, false);
  }

  _stamp(x, z, strength, radius, both) {
    const sigma = Math.max(radius, this.cell) * 0.55;
    const reach = Math.ceil(sigma * 3.2 / this.cell);
    const cx = (x - this.centerX) / this.cell + this.n * 0.5;
    const cz = (z - this.centerZ) / this.cell + this.n * 0.5;
    const ix = Math.round(cx), iz = Math.round(cz);
    const inv = 1 / (2 * sigma * sigma);
    for (let dz = -reach; dz <= reach; dz++) {
      const zz = iz + dz;
      if (zz < 1 || zz >= this.n - 1) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const xx = ix + dx;
        if (xx < 1 || xx >= this.n - 1) continue;
        const wx = (xx - cx) * this.cell;
        const wz = (zz - cz) * this.cell;
        const w = Math.exp(-(wx * wx + wz * wz) * inv);
        const idx = zz * this.n + xx;
        const next = clamp(this.h[idx] + strength * w, -0.85, 0.85);
        if (both) this.prev[idx] += next - this.h[idx];
        this.h[idx] = next;
      }
    }
  }

  /** Advance the wave equation with fixed small steps for stability. */
  update(dt) {
    this.accumulator = Math.min(this.accumulator + dt, 0.1);
    const step = 1 / 60;
    let iter = 0;
    while (this.accumulator >= step && iter < 5) {
      this.accumulator -= step;
      this._step(step);
      iter++;
    }
    if (iter > 0) this.encode();
  }

  _step() {
    const n = this.n, h = this.h, p = this.prev, out = this.next;
    // 2D leapfrog wave equation: sqrt(c2) * cell / dt ~= 6.0 m/s ripple speed.
    // c2 is far below the 0.5 stability limit, so with damping this only ever decays.
    const c2 = this.c2;
    const damp = this.damp;
    for (let z = 1; z < n - 1; z++) {
      const row = z * n;
      for (let x = 1; x < n - 1; x++) {
        const i = row + x;
        const lap = h[i - 1] + h[i + 1] + h[i - n] + h[i + n] - 4 * h[i];
        out[i] = clamp((2 * h[i] - p[i] + c2 * lap) * damp, -0.85, 0.85);
      }
    }
    // Soak up energy at the outer ring so nothing bounces back into view.
    for (let k = 0; k < n; k++) {
      out[k] = 0;
      out[(n - 1) * n + k] = 0;
      out[k * n] = 0;
      out[k * n + n - 1] = 0;
    }
    // Rotate buffers: next becomes current, current becomes previous, old prev is scratch.
    this.next = p;
    this.prev = h;
    this.h = out;
  }

  encode() {
    const d = this.data, h = this.h;
    for (let i = 0; i < h.length; i++) {
      const v = clamp(h[i] * RIPPLE_SCALE, -1, 1) * 0.5 + 0.5;
      const q = Math.round(v * 65535);
      const o = i * 4;
      d[o] = q >> 8;
      d[o + 1] = q & 255;
    }
    this.texture.needsUpdate = true;
  }

  heightAt(x, z) {
    const fx = (x - this.centerX) / this.cell + this.n * 0.5 - 0.5;
    const fz = (z - this.centerZ) / this.cell + this.n * 0.5 - 0.5;
    if (fx < 0 || fz < 0 || fx > this.n - 1.001 || fz > this.n - 1.001) return 0;
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    const tx = fx - x0, tz = fz - z0;
    const i = z0 * this.n + x0;
    const a = this.h[i], b = this.h[i + 1], c = this.h[i + this.n], d = this.h[i + this.n + 1];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }

  slopeAt(x, z) {
    const e = this.cell;
    return {
      x: (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e),
      z: (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e),
    };
  }
}

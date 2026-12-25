/** Splash droplets and thin spray mist rendered as a single point cloud. */
import * as THREE from 'three';
import { GRAVITY } from './waves.js';
import { clamp } from './math.js';

const MAX = 1800;

export class Spray {
  constructor(scene) {
    this.count = 0;
    this.pos = new Float32Array(MAX * 3);
    this.vel = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX);
    this.maxLife = new Float32Array(MAX);
    this.size = new Float32Array(MAX);
    this.kind = new Float32Array(MAX);
    this.alpha = new Float32Array(MAX);
    this.cursor = 0;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aKind', new THREE.BufferAttribute(this.kind, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    geo.setDrawRange(0, MAX);

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: {
        uScale: { value: 800 },
        uTint: { value: new THREE.Color('#f4fbff') },
        uFade: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aKind;
        attribute float aAlpha;
        uniform float uScale;
        varying float vAlpha;
        varying float vKind;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float worldSize = aSize * (aKind > 0.5 ? 2.8 : 1.0);
          gl_PointSize = clamp(worldSize * uScale / max(-mv.z, 0.5), 1.0, 110.0);
          vAlpha = aAlpha;
          vKind = aKind;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uTint;
        uniform float uFade;
        varying float vAlpha;
        varying float vKind;
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r = dot(p, p);
          if (r > 1.0) discard;
          float edge = vKind > 0.5 ? smoothstep(1.0, 0.05, r) : smoothstep(1.0, 0.55, r);
          float highlight = vKind > 0.5 ? 1.0 : smoothstep(0.6, 0.0, length(p - vec2(-0.25, -0.3)));
          vec3 col = mix(uTint * 0.72, uTint, highlight * 0.65);
          gl_FragColor = vec4(col, edge * vAlpha * uFade);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 30;
    this.points.name = 'spray';
    scene.add(this.points);
  }

  _emit(x, y, z, vx, vy, vz, life, size, kind) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.size[i] = size; this.kind[i] = kind; this.alpha[i] = 1;
  }

  burst(x, y, z, impact = 5, size = 1) {
    const droplets = Math.round(Math.min(150, 14 + impact * 4.2 * size));
    for (let i = 0; i < droplets; i++) {
      const a = Math.random() * Math.PI * 2;
      const radial = (0.35 + Math.random() * 1.0) * (0.8 + impact * 0.28) * Math.sqrt(size);
      const up = (1.1 + impact * (0.28 + Math.random() * 0.32)) * (0.6 + Math.random() * 0.7) * Math.sqrt(size);
      this._emit(
        x + Math.cos(a) * Math.random() * 0.35 * size, y + 0.08, z + Math.sin(a) * Math.random() * 0.35 * size,
        Math.cos(a) * radial, up, Math.sin(a) * radial,
        0.55 + Math.random() * 0.75, 0.035 + Math.random() * 0.075 * Math.sqrt(size), 0
      );
    }
    const puffs = Math.round(Math.min(30, 4 + impact * 0.6 * size));
    for (let i = 0; i < puffs; i++) {
      const a = Math.random() * Math.PI * 2;
      const radial = (0.2 + Math.random() * 0.6) * Math.sqrt(size);
      this._emit(
        x + Math.cos(a) * 0.4 * size, y + 0.2 + Math.random() * 0.5, z + Math.sin(a) * 0.4 * size,
        Math.cos(a) * radial, 0.8 + Math.random() * 1.5, Math.sin(a) * radial,
        0.9 + Math.random() * 0.9, 0.20 + Math.random() * 0.26, 1
      );
    }
  }

  /**
   * A sheet of water thrown off a hull edge as the ship slams over a swell.
   * (cx, cy, cz) is the edge centre, (nx, nz) the outward normal, (ax, az) the
   * edge tangent and `width` its length. `power` (~0.2..2.4) scales its size.
   */
  curtain(cx, cy, cz, nx, nz, ax, az, width, power = 1) {
    const p = Math.max(0.2, Math.min(4.4, power));
    const drops = Math.round(Math.max(12, Math.min(130, 16 + width * 13 + p * 16)));
    for (let i = 0; i < drops; i++) {
      const s = (Math.random() - 0.5) * width;
      const out = (0.7 + Math.random() * 2.3) * (0.5 + p * 0.6);
      const up = (1.5 + Math.random() * 3.2) * (0.55 + p * 0.55);
      const tan = (Math.random() - 0.5) * 1.5;
      this._emit(
        cx + ax * s + nx * (0.1 + Math.random() * 0.45), cy + 0.02 + Math.random() * 0.18, cz + az * s + nz * (0.1 + Math.random() * 0.45),
        nx * out + ax * tan, up, nz * out + az * tan,
        0.55 + Math.random() * 0.7, 0.04 + Math.random() * 0.085 * (0.75 + p * 0.35), 0
      );
    }
    const puffs = Math.round(Math.max(3, Math.min(28, 3 + width * 1.6 + p * 3.5)));
    for (let i = 0; i < puffs; i++) {
      const s = (Math.random() - 0.5) * width;
      const out = (0.3 + Math.random() * 0.9) * (0.5 + p * 0.5);
      this._emit(
        cx + ax * s + nx * (0.2 + Math.random() * 0.6), cy + 0.15 + Math.random() * 0.45, cz + az * s + nz * (0.2 + Math.random() * 0.6),
        nx * out + ax * (Math.random() - 0.5) * 0.5, 0.9 + Math.random() * 1.4 * (0.6 + p * 0.4), nz * out + az * (Math.random() - 0.5) * 0.5,
        0.8 + Math.random() * 0.8, 0.18 + Math.random() * 0.24, 1
      );
    }
  }

  /** Small upward fizz when a body lands on the seabed. */
  seabedPuff(x, y, z) {
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2;
      this._emit(x + Math.cos(a) * 0.3, y + 0.15, z + Math.sin(a) * 0.3,
        Math.cos(a) * 0.3, 0.5 + Math.random(), Math.sin(a) * 0.3, 0.8 + Math.random() * 0.6, 0.06, 1);
    }
  }

  update(dt, oceanHeight) {
    const p = this.pos, v = this.vel;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      let x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      const k = this.kind[i] > 0.5 ? 0.035 : 0.008;
      v[i * 3] *= Math.exp(-k * 60 * dt);
      v[i * 3 + 2] *= Math.exp(-k * 60 * dt);
      if (this.kind[i] > 0.5) v[i * 3 + 1] -= GRAVITY * 0.04 * dt * 6;
      else v[i * 3 + 1] -= GRAVITY * dt;
      x += v[i * 3] * dt; y += v[i * 3 + 1] * dt; z += v[i * 3 + 2] * dt;
      p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
      const water = oceanHeight(x, z);
      if (this.kind[i] < 0.5 && v[i * 3 + 1] < 0 && y < water) this.life[i] = 0;
      if (this.kind[i] > 0.5) { this.size[i] *= 1 + dt * 0.55; }
      const t = Math.max(this.life[i], 0) / this.maxLife[i];
      this.alpha[i] = this.life[i] > 0 ? (this.kind[i] > 0.5 ? Math.sin(t * Math.PI) * 0.22 : Math.min(1, t * 2.2) * 0.92) : 0;
    }
    const geo = this.points.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.aSize.needsUpdate = true;
    geo.attributes.aAlpha.needsUpdate = true;
  }

  setViewport(height, fovDeg) {
    this.material.uniforms.uScale.value = height / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) * 0.5));
  }

  /** Underwater blend (0 above water .. 1 below); spray droplets belong to the air. */
  setUnderwater(k) {
    this.material.uniforms.uFade.value = 1 - clamp(k, 0, 1) * 0.92;
  }
}

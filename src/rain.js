/**
 * Rain: single falling streaks around the camera (one at a time, 10-20 s apart, picked
 * by the event schedule in the vertex shader) plus CPU rain-drop impacts that feed the
 * shared ripple field (so drops make real, travelling ripples that bob floaters) and
 * drive the splash sparkle in the ocean shader.
 */
import * as THREE from 'three';
import { clamp } from './math.js';

const DROPS = 2400;

export class Rain {
  constructor(scene) {
    this.hits = 0;
    this.rate = 0;
    this._acc = 0;
    this.intensity = 0;
    this.elapsed = 0;
    this.underwater = 0;   // 0 above water .. 1 below: streaks fade out under the surface
    this.streakScale = 1;  // graphics tier: fraction of the streak buffer drawn

    const geo = new THREE.BufferGeometry();
    const verts = DROPS * 2;
    const seeds = new Float32Array(verts * 3);
    const ranks = new Float32Array(verts);
    const ends = new Float32Array(verts);
    const speeds = new Float32Array(verts);
    const index = new Float32Array(verts);
    for (let i = 0; i < DROPS; i++) {
      const sx = Math.random(), sy = Math.random(), sz = Math.random();
      const rank = Math.random();
      const speed = 17 + Math.random() * 9;
      for (let e = 0; e < 2; e++) {
        const v = i * 2 + e;
        seeds[v * 3] = sx; seeds[v * 3 + 1] = sy; seeds[v * 3 + 2] = sz;
        ranks[v] = rank;
        ends[v] = e;
        speeds[v] = speed;
        index[v] = i;
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    geo.setAttribute('aRank', new THREE.BufferAttribute(ranks, 1));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    geo.setAttribute('aIndex', new THREE.BufferAttribute(index, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uCenter: { value: new THREE.Vector3(0, 7, 12) },
      uBox: { value: new THREE.Vector3(34, 26, 34) },
      uWind: { value: new THREE.Vector3(2, 0, 1) },
      uDensity: { value: 0 },
      uDrops: { value: DROPS },
      uLen: { value: 1 },
      uFlash: { value: 0 },
      uTint: { value: new THREE.Color('#c3d2df') },
      uFlashColor: { value: new THREE.Color('#dbe7ff') },
    };

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uCenter;
        uniform vec3 uBox;
        uniform vec3 uWind;
        uniform float uDensity;
        uniform float uDrops;
        uniform float uLen;
        uniform float uFlash;
        uniform vec3 uTint;
        uniform vec3 uFlashColor;
        attribute vec3 aSeed;
        attribute float aRank;
        attribute float aEnd;
        attribute float aSpeed;
        attribute float aIndex;
        varying float vAlpha;
        varying vec3 vCol;
        float h11(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
        void main() {
          // One streak lets go at a time. Event k starts at 15*k + 5*h(k) seconds, so the
          // wait between two streaks is 10 to 20 seconds; it falls through the box once
          // and is gone until the next event picks its drop.
          float on = 0.0;
          float span = uBox.y;
          float fall = 0.0;
          float n = floor(uTime / 15.0);
          for (int i = -1; i <= 1; i++) {
            float k = n + float(i);
            float tau = uTime - (15.0 * k + 5.0 * h11(k));
            if (tau < 0.0 || tau > span / max(aSpeed, 1.0)) continue;
            if (h11(k + 7.0) > 0.30 + 0.70 * uDensity) continue;      // lighter rain lets fewer go
            if (abs(aIndex - floor(h11(k + 40.0) * uDrops)) > 0.5) continue;
            on = 1.0;
            fall = span - tau * aSpeed;
          }
          vec3 p;
          p.x = uCenter.x + (aSeed.x - 0.5) * uBox.x;
          p.z = uCenter.z + (aSeed.z - 0.5) * uBox.z;
          p.y = uCenter.y - 9.0 + fall;
          // Wind pushes drops further sideways the longer they have been falling.
          float drift = (span - fall) / max(aSpeed, 1.0);
          p.x += uWind.x * drift;
          p.z += uWind.z * drift;
          vec3 dir = normalize(vec3(uWind.x, -aSpeed, uWind.z));
          float len = (0.52 + 0.5 * aSeed.x) * uLen * (aSpeed / 20.0);
          vec3 wp = p - dir * (aEnd * len);
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          gl_Position = projectionMatrix * mv;
          float depth = -mv.z;
          float fade = smoothstep(0.4, 2.4, depth) * (1.0 - smoothstep(34.0, 58.0, depth));
          // Drops fade out as they reach the sea instead of popping at the wrap line.
          float ground = smoothstep(-2.4, 0.2, p.y);
          vAlpha = on * fade * ground * mix(0.30, 0.46, uDensity);
          vCol = mix(uTint, uFlashColor, clamp(uFlash * 0.9, 0.0, 1.0)) * (0.62 + uFlash * 1.35);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying float vAlpha;
        varying vec3 vCol;
        out vec4 fragColor;
        #define gl_FragColor fragColor
        void main() {
          if (vAlpha < 0.002) discard;
          gl_FragColor = vec4(vCol, vAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.material.glslVersion = THREE.GLSL3;

    this.lines = new THREE.LineSegments(geo, this.material);
    geo.setDrawRange(0, DROPS * 2);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 26;
    this.lines.name = 'rain';
    this.lines.visible = false;
    scene.add(this.lines);

    this._fwd = new THREE.Vector3();
  }

  /** Inject a single rain-drop impact into the ripple field. Returns true if it landed. */
  hitAt(x, z, ripple, scale = 1) {
    if (x < ripple.centerX - ripple.size * 0.46 || x > ripple.centerX + ripple.size * 0.46) return false;
    if (z < ripple.centerZ - ripple.size * 0.46 || z > ripple.centerZ + ripple.size * 0.46) return false;
    const strength = -(0.085 + Math.random() * 0.07) * clamp(scale, 0.3, 1.5);
    ripple.impulse(x, z, strength, 0.72 + Math.random() * 0.36);
    this.hits++;
    return true;
  }

  /**
   * @param weather  Weather blend (rain 0..1)
   * @param avoid    optional { x, z, r } circle kept clear (ship hull)
   */
  /** Graphics tier: draw only a fraction of the rain streaks (each drop is two vertices). */
  setQuality({ streaks = this.streakScale } = {}) {
    this.streakScale = clamp(streaks, 0.1, 1);
    this.lines.geometry.setDrawRange(0, Math.max(2, Math.round(DROPS * 2 * this.streakScale)));
  }

  /** Underwater blend (0 above water .. 1 below); rain streaks only exist in the air. */
  setUnderwater(k) {
    this.underwater = clamp(k, 0, 1);
  }

  update(dt, camera, weather, ripple, avoid = null, flash = 0, flashColor = null) {
    this.elapsed += dt;
    const level = clamp(weather.rain, 0, 1);
    this.intensity = level;
    const u = this.uniforms;
    u.uTime.value = this.elapsed;
    u.uCenter.value.copy(camera.position);
    u.uDensity.value = clamp(level * 1.08, 0, 1) * (1 - this.underwater);
    u.uLen.value = 0.82 + level * 0.42;
    u.uWind.value.set(1.1 + weather.wind * 1.5, 0, 0.5 + weather.wind * 0.45);
    u.uFlash.value = clamp(flash, 0, 1.4);
    if (flashColor) u.uFlashColor.value.copy(flashColor);
    this.lines.visible = level > 0.012 && this.underwater < 0.9;

    // ---- Rain-drop impacts feeding the ripple field ----
    const targetRate = level > 0.01 ? level * (13 + 19 * level) : 0;
    this.rate = targetRate;
    this._acc += dt * targetRate;
    let budget = 4;
    if (camera) camera.getWorldDirection(this._fwd);
    const cx = camera.position.x + this._fwd.x * 12.5;
    const cz = camera.position.z + this._fwd.z * 12.5;
    while (this._acc >= 1 && budget-- > 0) {
      this._acc -= 1;
      const x = cx + (Math.random() - 0.5) * 32;
      const z = cz + (Math.random() - 0.5) * 28;
      if (avoid && Math.hypot(x - avoid.x, z - avoid.z) < avoid.r) continue;
      this.hitAt(x, z, ripple, 0.8 + 0.35 * level);
    }
    if (this._acc > 3) this._acc = 3;
  }
}

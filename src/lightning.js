/**
 * Thunderstorm lightning: procedural fork geometry (camera-facing additive
 * ribbons), a multi-pulse flicker envelope that briefly lights the real scene
 * (sky dome, clouds, water, reflection, ship, objects and seabed), and
 * distance-delayed thunder scheduled on the weather audio engine.
 */
import * as THREE from 'three';
import { clamp } from './math.js';

const MAX_VERTS = 2400; // ribbon vertices, plenty for a main channel + branches
const AUTO_INTERVAL = 20; // seconds between automatic lightning strikes during a storm
const UP = new THREE.Vector3(0, 1, 0);

function rand(a, b) { return a + Math.random() * (b - a); }

/** Midpoint-displacement fractal polyline between two points. */
function jaggedPath(a, b, levels, roughness) {
  let pts = [a.clone(), b.clone()];
  for (let l = 0; l < levels; l++) {
    const next = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      next.push(p);
      const mid = p.clone().lerp(q, 0.5);
      const len = p.distanceTo(q);
      mid.x += rand(-1, 1) * len * roughness;
      mid.z += rand(-1, 1) * len * roughness;
      mid.y += rand(-1, 1) * len * roughness * 0.28;
      next.push(mid);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
  }
  return pts;
}

export class Lightning {
  constructor(scene, audio = null) {
    this.audio = audio;
    this.flash = 0;
    this.peakFlash = 0;
    this.flashDir = new THREE.Vector3(0, 0.3, -1).normalize();
    this.flashColor = new THREE.Color('#d5e3ff');
    this.strikes = 0;
    this.lastStrike = null;
    this.peakStrikes = 0;
    this.timer = AUTO_INTERVAL;
    this.clock = 0;
    this.pulses = [];
    this.queue = [];
    this.active = false;       // storm is strong enough for automatic strikes
    this.autoStrikes = 0;
    this.thundersQueued = 0;
    this._boltActive = false;
    this._prevCamDir = new THREE.Vector3(0, 0, -1);

    // ---- Bolt ribbon mesh ----
    this.pos = new Float32Array(MAX_VERTS * 3);
    this.across = new Float32Array(MAX_VERTS);
    this.edge = new Float32Array(MAX_VERTS); // 0 at path centre, 1 at ribbon edge (for glow profile)
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(this.across, 1));
    geo.setDrawRange(0, 0);
    this.geometry = geo;

    this.uniforms = {
      uOpacity: { value: 0 },
      uColor: { value: this.flashColor },
      uCore: { value: new THREE.Color('#ffffff') },
    };
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aAcross;
        varying float vAcross;
        varying float vFade;
        void main() {
          vAcross = aAcross;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vFade = 1.0 - smoothstep(900.0, 1400.0, -mv.z) * 0.5;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uOpacity;
        uniform vec3 uColor;
        uniform vec3 uCore;
        varying float vAcross;
        varying float vFade;
        out vec4 fragColor;
        #define gl_FragColor fragColor
        void main() {
          float a = abs(vAcross);
          float core = smoothstep(0.34, 0.0, a);
          float glow = exp(-a * a * 3.6) * 0.75 + smoothstep(1.0, 0.2, a) * 0.22;
          float energy = (glow + core * 1.5) * uOpacity * vFade;
          vec3 col = mix(uColor, uCore, clamp(core * 1.2 + uOpacity * 0.25, 0.0, 1.0));
          gl_FragColor = vec4(col * (1.0 + core * 1.6), clamp(energy, 0.0, 2.2));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.material.glslVersion = THREE.GLSL3;
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 45;
    this.mesh.name = 'lightning';
    this.mesh.visible = false;
    scene.add(this.mesh);

    this._tmpA = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
    this._tmpSide = new THREE.Vector3();
    this._tmpView = new THREE.Vector3();
    this._tmpTan = new THREE.Vector3();
  }

  /**
   * Fire a strike. Options are optional: `distance` (m), `offset` (radians from
   * the camera's view direction), `power` (0.3..1.3). Returns the strike record.
   */
  strike({ distance = null, offset = null, power = null, auto = false, thunder = true } = {}) {
    const cam = this.camera;
    if (!cam) return null;
    cam.getWorldDirection(this._prevCamDir);
    const camYaw = Math.atan2(this._prevCamDir.x, this._prevCamDir.z);
    const d = distance ?? rand(300, 620);
    const off = offset ?? rand(-0.36, 0.36) * (auto ? 1 : 1);
    const yaw = camYaw + off;
    const bx = cam.position.x + Math.sin(yaw) * d;
    const bz = cam.position.z + Math.cos(yaw) * d;
    const topY = rand(170, 255);

    // Top of the channel sits under the cloud deck, shifted sideways so the bolt leans.
    const sideX = Math.cos(yaw) * rand(-1, 1) * d * 0.09;
    const sideZ = -Math.sin(yaw) * rand(-1, 1) * d * 0.09;
    const top = new THREE.Vector3(bx + sideX, topY, bz + sideZ);
    const ground = new THREE.Vector3(bx, -0.6, bz);

    // Channel: jagged path with a couple of forks partway down.
    const main = jaggedPath(top, ground, 5, 0.16);
    const paths = [{ pts: main, width: rand(2.3, 3.3), branch: false }];
    const forks = Math.random() < 0.75 ? (Math.random() < 0.45 ? 2 : 1) : 0;
    for (let f = 0; f < forks; f++) {
      const i = Math.floor(rand(0.18, 0.62) * (main.length - 1));
      const start = main[i];
      const side = Math.random() < 0.5 ? -1 : 1;
      const len = rand(0.18, 0.42) * (topY - start.y);
      const dir = new THREE.Vector3(
        Math.cos(yaw) * side * rand(0.35, 0.8) + rand(-0.25, 0.25),
        -1,
        -Math.sin(yaw) * side * rand(0.35, 0.8) + rand(-0.25, 0.25)
      ).normalize();
      const end = start.clone().addScaledVector(dir, len);
      end.y = Math.max(end.y, 6);
      paths.push({ pts: jaggedPath(start, end, 3, 0.19), width: rand(1.0, 1.6), branch: true });
    }

    this._buildRibbons(paths, cam);

    // ---- Flicker envelope (clock timestamps: the first pulse starts right now) ----
    // A real cloud-to-ground flash is not one smooth fade: a bright leader, a
    // dim beat, a second strong return stroke, then a long low afterglow.
    const t0 = this.clock;
    this.pulses = [
      { t0: t0 + 0.0, amp: 1.0, rise: 0.022, decay: 0.085 },
      { t0: t0 + 0.095, amp: 0.58, rise: 0.02, decay: 0.10 },
      { t0: t0 + 0.235, amp: 0.82, rise: 0.028, decay: 0.15 },
      { t0: t0 + 0.47, amp: 0.34, rise: 0.035, decay: 0.24 },
    ];

    // Flash direction as seen from the camera: toward the upper channel.
    this.flashDir.set(top.x - cam.position.x, topY * 0.62 - cam.position.y, top.z - cam.position.z).normalize();

    const close = clamp(1 - d / 640, 0, 1);
    const pwr = power ?? clamp(0.72 + close * 0.45, 0.5, 1.25);
    this.strikes++;
    if (auto) this.autoStrikes++;
    const strike = {
      id: this.strikes, auto, distance: d, power: pwr, offset: off,
      x: bx, z: bz, at: this.clock, close, segments: this._segments,
    };
    this.lastStrike = strike;

    // Thunder arrives late by roughly the speed of sound (plus a beat of cloud roll).
    if (thunder) {
      const delay = d / 343;
      this.queue.push({
        due: this.clock + delay,
        distance: d,
        power: pwr,
        pan: clamp((bx - cam.position.x) / Math.max(d, 1), -1, 1) * 0.8,
      });
      this.thundersQueued++;
    }
    return strike;
  }

  _buildRibbons(paths, cam) {
    let v = 0;
    const pos = this.pos, across = this.across;
    const camPos = cam.position;
    for (const { pts, width, branch } of paths) {
      // Smooth the polyline slightly so segments join without kinks at the ribbon edges.
      const side = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        this._tmpTan.copy(next).sub(prev);
        if (this._tmpTan.lengthSq() < 1e-8) this._tmpTan.copy(UP);
        this._tmpView.copy(camPos).sub(p).normalize();
        this._tmpSide.crossVectors(this._tmpTan, this._tmpView);
        if (this._tmpSide.lengthSq() < 1e-8) this._tmpSide.set(1, 0, 0);
        this._tmpSide.normalize();
        side.push(this._tmpSide.clone());
      }
      for (let i = 0; i < pts.length - 1; i++) {
        if (v + 6 > MAX_VERTS) break;
        const t0 = i / (pts.length - 1), t1 = (i + 1) / (pts.length - 1);
        // Thick at the cloud base, tapering toward the strike, forks thinner still.
        const w0 = width * (branch ? 0.55 + (1 - t0) * 0.45 : 0.55 + (1 - t0) * 0.72) * 0.5;
        const w1 = width * (branch ? 0.55 + (1 - t1) * 0.45 : 0.55 + (1 - t1) * 0.72) * 0.5;
        const a = pts[i], b = pts[i + 1], sa = side[i], sb = side[i + 1];
        // Quad corners: aL, aR, bL, bR
        const quad = [
          [a.x + sa.x * w0, a.y + sa.y * w0, a.z + sa.z * w0, 1],
          [a.x - sa.x * w0, a.y - sa.y * w0, a.z - sa.z * w0, -1],
          [b.x + sb.x * w1, b.y + sb.y * w1, b.z + sb.z * w1, 1],
          [a.x - sa.x * w0, a.y - sa.y * w0, a.z - sa.z * w0, -1],
          [b.x - sb.x * w1, b.y - sb.y * w1, b.z - sb.z * w1, -1],
          [b.x + sb.x * w1, b.y + sb.y * w1, b.z + sb.z * w1, 1],
        ];
        for (let k = 0; k < 6; k++) {
          pos[v * 3] = quad[k][0]; pos[v * 3 + 1] = quad[k][1]; pos[v * 3 + 2] = quad[k][2];
          across[v] = quad[k][3];
          v++;
        }
      }
    }
    this._segments = Math.floor(v / 6);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.aAcross.needsUpdate = true;
    this.geometry.setDrawRange(0, v);
  }

  _envelope() {
    let f = 0;
    for (const p of this.pulses) {
      const t = this.clock - p.t0;
      if (t <= 0) continue;
      const rise = 1 - Math.exp(-t / p.rise);
      const decay = Math.exp(-t / p.decay);
      f += p.amp * rise * decay;
    }
    return f;
  }

  /**
   * @param dt     simulation seconds
   * @param camera camera used to place strikes in view
   * @param storm  0..1 lightning activity from the weather blend
   */
  update(dt, camera, storm = 0) {
    if (camera) this.camera = camera;
    this.clock += dt;
    // Drop finished pulses to keep the envelope cheap.
    if (this.pulses.length && this.clock - this.pulses[this.pulses.length - 1].t0 > 2.2) this.pulses.length = 0;

    // ---- Automatic storm strikes: one every AUTO_INTERVAL seconds ----
    // The countdown restarts whenever a storm begins or ends, so the first
    // automatic bolt lands AUTO_INTERVAL seconds after the storm becomes active.
    const activity = clamp(storm, 0, 1);
    const wasActive = this.active;
    this.active = activity > 0.12;
    if (!wasActive) this.timer = AUTO_INTERVAL;
    if (this.active && this.camera) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.strike({ auto: true });
        this.timer = AUTO_INTERVAL;
      }
    }

    // ---- Flash envelope ----
    const f = this._envelope();
    this.flash = clamp(f, 0, 1.45);
    if (this.flash > this.peakFlash) this.peakFlash = this.flash;

    // ---- Bolt visibility: flicker with the envelope peaks ----
    const show = this.pulses.length > 0 && this.flash > 0.045;
    this.mesh.visible = show;
    if (show !== this._boltActive) this._boltActive = show;
    this.uniforms.uOpacity.value = clamp(this.flash * 1.15, 0, 1.5);

    // ---- Queued thunder ----
    while (this.queue.length && this.queue[0].due <= this.clock) {
      const q = this.queue.shift();
      this.audio?.thunder({ delay: Math.max(0, q.due - this.clock), power: q.power, distance: q.distance, pan: q.pan });
    }
  }
}

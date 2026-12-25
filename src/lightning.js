/**
 * Thunderstorm lightning: a fractal discharge channel whose main bolt forks
 * repeatedly as it falls, with two crown branches spreading from the cloud
 * base. The channel is drawn as soft additive glow ribbons around a hot core.
 * A leader / return-stroke / echo flicker envelope briefly lights the real
 * scene (sky dome, clouds, water, reflection, ship, objects and seabed);
 * occasional close heavy strikes throw a much larger flash, and thunder is
 * scheduled on the weather audio engine after its travel delay.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from './math.js';

const AUTO_INTERVAL = 20;   // seconds between automatic lightning strikes during a storm
const HEAVY_CHANCE = 0.156; // share of strikes that land close and heavy
const MAX_POWER_AGE = 1.6;  // the flicker envelope is finished by this age (seconds)
const BOLT_COLOR = [0.735, 0.815, 1.0];

function rand(a, b) { return a + Math.random() * (b - a); }

/**
 * Build one discharge channel in local space: root at (0, height, 0), main
 * bolt leaning down into the sea below, branches subdivided perpendicular to
 * their parent and thinning toward their tips. Returns a geometry of glow
 * ribbons (vertices carry `side` -1..1 across the ribbon and `intensity`).
 */
function buildChannel(height, strength) {
  const coords = [], sides = [], power = [], index = [];

  const subdivide = (a, b, depth, pts) => {
    if (depth === 0) { pts.push(b); return; }
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const shift = (Math.random() + Math.random() - 1) * 0.312;
    const mid = [
      (a[0] + b[0]) * 0.5 - dy * shift,
      (a[1] + b[1]) * 0.5 + dx * shift,
      (a[2] + b[2]) * 0.5 + Math.hypot(dx, dy) * (Math.random() - 0.5) * 0.39,
    ];
    subdivide(a, mid, depth - 1, pts);
    subdivide(mid, b, depth - 1, pts);
  };

  const branch = (a, b, size, depth, forks) => {
    const line = [a];
    subdivide(a, b, depth, line);
    const start = coords.length / 3;
    for (let i = 0; i < line.length; i++) {
      const prev = line[Math.max(0, i - 1)], next = line[Math.min(i + 1, line.length - 1)];
      const dx = next[0] - prev[0], dy = next[1] - prev[1];
      const t = i / (line.length - 1);
      const width = size * (depth >= 7 ? 1 : 1 - 0.68 * t);
      const norm = (0.58 + width * 1.75) / Math.max(0.00001, Math.hypot(dx, dy));
      for (const s of [-1, 1]) {
        coords.push(line[i][0] - s * dy * norm, line[i][1] + s * dx * norm, line[i][2]);
        sides.push(s);
        power.push(width * (0.83 + Math.random() * 0.35));
      }
      if (i > 0) {
        const k = start + (i - 1) * 2;
        index.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
      }
    }
    // Forks peel off the parent at random points, kick out sideways and die.
    for (let k = 0; k < forks; k++) {
      const p = line[Math.floor((0.05 + Math.random() * 0.76) * (line.length - 1))];
      const sign = Math.random() < 0.5 ? -1 : 1;
      const span = Math.hypot(b[1] - a[1], b[0] - a[0]) * (0.18 + Math.random() * 0.39);
      const q = [
        p[0] + span * (0.19 + Math.random() * 0.97) * sign,
        p[1] - span * Math.random(),
        p[2] + span * (Math.random() - 0.5),
      ];
      branch(p, q, size * (0.18 + 0.29 * Math.random()), Math.max(3, depth - 2), depth >= 7 ? 3 : 0);
    }
  };

  const root = [0, height, 0];
  branch(root, [(-0.43 + Math.random() * 0.83) * height, -12, 9 * Math.random()], strength, 7, 7);
  // Two crown branches spread up and out from the cloud base.
  for (const s of [-1, 1]) {
    branch(
      root,
      [s * height * Math.random() * 0.81, height * (0.63 + Math.random() * 0.72), 11],
      0.48, 6, 3
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  geo.setAttribute('side', new THREE.Float32BufferAttribute(sides, 1));
  geo.setAttribute('intensity', new THREE.Float32BufferAttribute(power, 1));
  geo.setIndex(index);
  return geo;
}

/**
 * Flicker envelope of a cloud-to-ground strike: a brief dim leader, the
 * blinding return stroke that decays fast, then a soft second beat.
 */
function pulse(age) {
  if (age < 0 || age > MAX_POWER_AGE) return 0;
  const lead = 0.48 * smoothstep(0, 0.031, age) * (1 - smoothstep(0.043, 0.115, age));
  const glow = Math.exp(-4.25 * Math.max(0, age - 0.108)) * smoothstep(0.089, 0.117, age);
  const echo = 0.24 * smoothstep(0.305, 0.343, age) * Math.exp(-6.83 * Math.max(0, age - 0.343));
  return lead + glow + echo;
}

/** Slow, heavy envelope for a close strike right overhead. */
function heavyPulse(age) {
  if (age < 0) return 0;
  return smoothstep(0, 0.055, age) * Math.exp(-2.94 * Math.max(0, age - 0.105));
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
    this.queue = [];
    this.active = false;       // storm is strong enough for automatic strikes
    this.autoStrikes = 0;
    this.thundersQueued = 0;
    this.heavyStrikes = 0;

    this._start = -1e9;        // clock time the current strike fired
    this._power = 0;           // envelope value driving bolt brightness and flash
    this._heavy = false;
    this._strength = 1;
    this._boltTop = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._boltActive = false;

    // ---- Bolt ribbon mesh ----
    this.geometry = new THREE.BufferGeometry();
    this.uniforms = {
      uOpacity: { value: 0 }, // strength of the current flash (also greys out the bolt)
      uCurrent: { value: 0 }, // envelope * current through the channel
    };
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      forceSinglePass: true,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float side;
        attribute float intensity;
        varying float vSide;
        varying float vPower;
        void main() {
          vSide = side;
          vPower = intensity;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float uOpacity;
        uniform float uCurrent;
        varying float vSide;
        varying float vPower;
        out vec4 fragColor;
        #define gl_FragColor fragColor
        void main() {
          // Wide soft halo around a tight hot core.
          float glow = 0.11 * exp(-4.0 * vSide * vSide) + 2.43 * exp(-50.0 * vSide * vSide);
          vec3 col = vec3(${BOLT_COLOR.map((c) => c.toFixed(3)).join(', ')}) * glow * uCurrent * vPower * uOpacity;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.material.glslVersion = THREE.GLSL3;
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 45;
    this.mesh.name = 'lightning';
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /**
   * Fire a strike. Options are optional: `distance` (m), `offset` (radians from
   * the camera's view direction), `power` (flash strength 0.3..1.3), `auto`
   * and `thunder`. Returns the strike record.
   */
  strike({ distance = null, offset = null, power = null, auto = false, thunder = true } = {}) {
    const cam = this.camera;
    if (!cam) return null;
    cam.getWorldDirection(this._camDir);
    const camYaw = Math.atan2(this._camDir.x, this._camDir.z);

    const first = this.strikes === 0;
    // Every so often, once the storm is under way, a bolt lands close and heavy.
    const heavy = !first && distance === null && power === null && Math.random() < HEAVY_CHANCE;
    const d = distance ?? (heavy ? 180 + Math.random() * 178 : first ? 560 + Math.random() * 180 : 360 + Math.random() * 340);
    const off = offset ?? rand(-0.34, 0.34) * (heavy ? 0.62 : 1);
    const yaw = camYaw + off;
    const bx = cam.position.x + Math.sin(yaw) * d;
    const bz = cam.position.z + Math.cos(yaw) * d;
    // Cloud base height: close bolts tower overhead, distant ones sit lower on the horizon.
    const height = heavy ? d * 0.34 : (first ? d * 0.17 : d * (0.145 + Math.random() * 0.193));

    // ---- Channel geometry ----
    this.mesh.geometry.dispose();
    this.geometry = buildChannel(height, d * 0.00193);
    this.mesh.geometry = this.geometry;
    this._segments = (this.geometry.index ? this.geometry.index.count : 0) / 3;

    // Stand the channel upright at the strike point with its glow ribbons
    // facing the camera and its crown branches leaning toward the viewer.
    this.mesh.position.set(bx, 0, bz);
    this.mesh.rotation.set(0, yaw + Math.PI, 0);
    this.mesh.visible = false;
    this._boltActive = false;

    // Flash direction as seen from the camera: toward the top of the channel.
    this._boltTop.set(bx - cam.position.x, height - cam.position.y, bz - cam.position.z).normalize();
    this.flashDir.copy(this._boltTop);

    const strength = power ?? (heavy ? 2.24 : first ? 0.95 : 0.74 + Math.random() * 0.28);
    this._start = this.clock;
    this._heavy = heavy;
    this._strength = strength;
    this._power = 0;

    this.strikes++;
    if (auto) this.autoStrikes++;
    if (heavy) this.heavyStrikes++;
    const close = clamp(1 - d / 820, 0, 1);
    const strike = {
      id: this.strikes, auto, distance: d, power: strength, offset: off,
      x: bx, z: bz, at: this.clock, close, segments: this._segments,
      height, heavy, strength,
    };
    this.lastStrike = strike;

    // Thunder arrives late by roughly the speed of sound.
    if (thunder) {
      const delay = d / 343;
      this.queue.push({
        due: this.clock + delay,
        distance: d,
        power: clamp(strength, 0.35, 1.3) * (heavy ? 1.15 : 1),
        pan: clamp((bx - cam.position.x) / Math.max(d, 1), -1, 1) * 0.8,
      });
      this.thundersQueued++;
    }
    return strike;
  }

  /**
   * @param dt     simulation seconds
   * @param camera camera used to place strikes in view
   * @param storm  0..1 lightning activity from the weather blend
   */
  update(dt, camera, storm = 0) {
    if (camera) this.camera = camera;
    this.clock += dt;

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

    // ---- Flicker envelope ----
    const age = this.clock - this._start;
    const power = this._heavy ? heavyPulse(age) : pulse(age);
    this._power = power;

    const flashValue = power * this._strength * 1.02;
    this.flash = clamp(flashValue, 0, 2.4);
    if (this.flash > this.peakFlash) this.peakFlash = this.flash;

    // ---- Bolt visibility and brightness ----
    const show = power > 0.013;
    this.mesh.visible = show;
    this._boltActive = show;
    this.uniforms.uOpacity.value = clamp(this._strength * 0.55, 0.3, 1.25);
    this.uniforms.uCurrent.value = power * 12.4;

    // ---- Queued thunder ----
    while (this.queue.length && this.queue[0].due <= this.clock) {
      const q = this.queue.shift();
      this.audio?.thunder({ delay: Math.max(0, q.due - this.clock), power: q.power, distance: q.distance, pan: q.pan });
    }
  }
}

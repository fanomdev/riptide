/**
 * Rigid-body buoyancy solver.
 *
 * Every body is driven only by gravity, distributed buoyancy at its submerged
 * sample points, and hydrodynamic drag. Nothing is scripted by density: a crate
 * floats because its submerged volume provides enough lift, and a cannonball
 * sinks because the same volume of displaced water weighs far less than it does.
 */
import * as THREE from 'three';
import { GRAVITY, WATER_DENSITY, SEABED_Y, surfaceCurrent } from './waves.js';
import { OBJECT_DEFS, objectSpec } from './objects.js';
import { clamp } from './math.js';

const _r = new THREE.Vector3();
const _wp = new THREE.Vector3();
const _torque = new THREE.Vector3();
const _force = new THREE.Vector3();
const _fluid = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _spin = new THREE.Quaternion();

function buildSamples(def) {
  const samples = [];
  if (def.shape === 'sphere') return samples;
  const [hx, hy, hz] = def.halfExtents;
  for (let ix = -1; ix <= 1; ix++) for (let iy = -1; iy <= 1; iy++) for (let iz = -1; iz <= 1; iz++) {
    samples.push({ x: ix * hx, y: iy * hy, z: iz * hz });
  }
  return samples;
}

function disposeTree(root) {
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.map) m.map.dispose();
        m.dispose();
      }
    }
  });
}

export class BuoyancyWorld {
  constructor(scene, ocean, ripple, callbacks = {}) {
    this.scene = scene;
    this.ocean = ocean;
    this.ripple = ripple;
    this.callbacks = callbacks;
    this.bodies = [];
    this.nextId = 1;
    this.maxBodies = 16;
    this.seaState = 1.0;
    this.accumulator = 0;
    this.stepSize = 1 / 120;
    this.current = { x: 0, z: 0 };
    this.debug = { lastStepCount: 0 };
  }

  setSeaState(v) { this.seaState = v; }

  spawn(type, x, z, height = 4.6) {
    const def = OBJECT_DEFS.find((d) => d.type === type);
    if (!def) return null;
    const spec = objectSpec(def);
    const mesh = def.build();
    mesh.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

    const surface = this.ocean.heightAt(x, z);
    const body = {
      id: this.nextId++,
      def, spec, mesh,
      mass: def.mass,
      volume: spec.volume,
      density: spec.density,
      radius: spec.radius,
      shape: def.shape,
      samples: buildSamples(def),
      sampleDy: def.shape === 'sphere' ? 0 : Math.max(0.1, def.halfExtents[1]),
      groundReach: def.shape === 'sphere' ? def.radius : Math.min(def.halfExtents[1], Math.max(0.18, Math.max(def.halfExtents[0], def.halfExtents[2]) * 0.68)),
      colliderRadius: def.shape === 'sphere' ? def.radius : Math.min(...def.halfExtents) * 0.92 + Math.max(...def.halfExtents) * 0.22,
      inertia: def.mass * (spec.radius * spec.radius * 0.34 + 0.04),
      pos: new THREE.Vector3(x, surface + height, z),
      vel: new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5),
      quat: new THREE.Quaternion().setFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.22, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.22)),
      angVel: new THREE.Vector3((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.6),
      submerged: 0,
      prevSubmerged: 0,
      state: 'air',
      resting: false,
      rings: 0,
      age: 0,
      wakeTimer: Math.random() * 0.12,
      buoyancyError: 0,
    };
    mesh.position.copy(body.pos);
    mesh.quaternion.copy(body.quat);
    this.scene.add(mesh);
    this.bodies.push(body);

    while (this.bodies.length > this.maxBodies) this.remove(this.bodies[0]);
    return body;
  }

  remove(body) {
    const i = this.bodies.indexOf(body);
    if (i >= 0) this.bodies.splice(i, 1);
    this.scene.remove(body.mesh);
    disposeTree(body.mesh);
  }

  clear() {
    for (const b of [...this.bodies]) this.remove(b);
  }

  /** Exact displaced fraction for a sphere whose centre is `depth` metres below the surface. */
  static sphereSubmerged(radius, depthBelowSurface) {
    const h = clamp(depthBelowSurface + radius, 0, 2 * radius);
    return (h * h * (3 * radius - h)) / (4 * radius * radius * radius);
  }

  update(dt) {
    this.current = surfaceCurrent(this.seaState);
    this.accumulator = Math.min(this.accumulator + dt, 0.06);
    let steps = 0;
    while (this.accumulator >= this.stepSize && steps < 7) {
      this._step(this.stepSize);
      this.accumulator -= this.stepSize;
      steps++;
    }
    if (steps === 7) this.accumulator = 0;
    this.debug.lastStepCount = steps;
    for (const b of this.bodies) {
      b.mesh.position.copy(b.pos);
      b.mesh.quaternion.copy(b.quat);
    }
  }

  _step(h) {
    const time = this.ocean.time;
    for (const body of this.bodies) {
      if (body.resting) continue;
      body.age += h;
      body.prevSubmerged = body.submerged;

      _force.set(0, -body.mass * GRAVITY, 0);
      _torque.set(0, 0, 0);

      // ---- Gravity + buoyancy at the current configuration ----
      const before = body.submerged;
      if (body.shape === 'sphere') {
        const R = body.def.radius;
        const waterY = this.ocean.heightAt(body.pos.x, body.pos.z);
        const frac = BuoyancyWorld.sphereSubmerged(R, waterY - body.pos.y);
        body.submerged = frac;
        const f = WATER_DENSITY * GRAVITY * body.volume * frac;
        _force.y += f;
        // Buoyancy force line passes through the centre for a symmetric sphere.
      } else {
        let frac = 0;
        const N = body.samples.length;
        for (let i = 0; i < N; i++) {
          const s = body.samples[i];
          _r.set(s.x, s.y, s.z).applyQuaternion(body.quat);
          _wp.copy(body.pos).add(_r);
          const waterY = this.ocean.heightAt(_wp.x, _wp.z);
          const w = clamp((waterY - _wp.y) / body.sampleDy + 0.5, 0, 1);
          if (w > 0) {
            frac += w / N;
            const f = WATER_DENSITY * GRAVITY * (body.volume / N) * w;
            _force.y += f;
            _torque.x += -_r.z * f;
            _torque.z += _r.x * f;
          }
        }
        body.submerged = frac;
      }
      const f = body.submerged;
      if (body.age > 0.2) body.buoyancyError = body.submerged * WATER_DENSITY * body.volume - body.mass;

      // ---- Entry splash / wake forcing ----
      if (before <= 0.015 && f > 0.015 && body.vel.y < -0.65 && body.exitLock !== true) {
        const impact = Math.max(0.65, -body.vel.y);
        const size = clamp(body.radius / 0.55, 0.65, 1.8);
        const strength = clamp((0.42 + impact * 0.062) * size, 0.35, 1.85);
        this.ripple.impulse(body.pos.x, body.pos.z, -clamp(impact * 0.085 * size, 0.22, 1.15), Math.max(1.0, body.radius * 1.8));
        this.callbacks.onSplash?.(body, impact, strength);
        body.exitLock = true;
      }
      if (f === 0) body.exitLock = false;

      // ---- Wake: only a body plunging into the water shoulders it aside ----
      // A settled floater leaves the surface alone. (The old constant forcing
      // at fixed points built a permanent chop around every object.)
      body.wakeTimer -= h;
      if (f > 0.03 && f < 0.985 && !body.resting && body.wakeTimer <= 0) {
        const plunge = -body.vel.y;
        if (plunge > 0.6) {
          body.wakeTimer = 0.16;
          const size = clamp(body.radius / 0.55, 0.65, 1.7);
          const push = -clamp((plunge - 0.45) * 0.05 * f, 0.01, 0.12) * size;
          this.ripple.push(body.pos.x, body.pos.z, push, clamp(body.radius * 1.25, 0.8, 1.9));
        } else {
          body.wakeTimer = 0.05;
        }
      }

      // ---- Hydrodynamic drag (quadratic form + linear viscous term) ----
      if (f > 0.004) {
        const slope = this.ripple.slopeAt(body.pos.x, body.pos.z);
        _fluid.set(this.current.x + slope.x * 0.9, 0, this.current.z + slope.z * 0.9);
        _rel.copy(body.vel).sub(_fluid);
        const speed = _rel.length();
        const sub = clamp(f * 1.3, 0, 1);
        const quad = 0.5 * WATER_DENSITY * body.def.dragCoef * body.def.dragArea * sub * speed;
        const lin = body.mass * 0.33 * f;
        _force.addScaledVector(_rel, -(quad + lin));

        const wSpeed = body.angVel.length();
        const angCoeff = body.inertia * (0.55 * f + 0.05) + 0.5 * WATER_DENSITY * body.def.dragCoef * body.def.dragArea * body.radius * body.radius * sub * wSpeed * 0.35;
        _torque.addScaledVector(body.angVel, -angCoeff);

        // Gentle extra righting for the very stable floating shapes when nearly awash.
        if (f > 0.1 && f < 0.9) {
          _torque.addScaledVector(body.angVel, -body.inertia * 0.3 * f);
        }
      } else {
        // Light air drag keeps falling bodies from spinning wildly.
        _force.addScaledVector(body.vel, -0.035 * body.mass * body.vel.length());
        _torque.addScaledVector(body.angVel, -body.inertia * 0.04);
      }

      // ---- Semi-implicit Euler integration ----
      body.vel.addScaledVector(_force, h / body.mass);
      body.angVel.addScaledVector(_torque, h / body.inertia);
      if (body.vel.lengthSq() > 900) body.vel.setLength(30);
      if (body.angVel.lengthSq() > 144) body.angVel.setLength(12);
      body.pos.addScaledVector(body.vel, h);

      const w = body.angVel;
      _spin.set(w.x * h * 0.5, w.y * h * 0.5, w.z * h * 0.5, 0);
      _spin.multiply(body.quat);
      body.quat.x += _spin.x; body.quat.y += _spin.y; body.quat.z += _spin.z; body.quat.w += _spin.w;
      body.quat.normalize();

      // ---- State ----
      if (f > 0.03 && body.state === 'air') {
        body.state = body.spec.density < WATER_DENSITY ? 'floating' : 'sinking';
      }

      // ---- Seabed contact ----
      const floorY = SEABED_Y + body.groundReach;
      if (body.pos.y <= floorY) {
        const hitSpeed = -body.vel.y;
        body.pos.y = floorY;
        if (hitSpeed > 1.2) {
          this.callbacks.onSeabedHit?.(body, hitSpeed);
          this.ripple.impulse(body.pos.x, body.pos.z, -clamp(hitSpeed * 0.025, 0.05, 0.25), body.radius * 1.3);
        }
        if (body.vel.y < 0) body.vel.y = hitSpeed > 0.9 ? hitSpeed * 0.16 : 0;
        const fr = Math.exp(-8.0 * h);
        body.vel.x *= fr; body.vel.z *= fr;
        body.angVel.multiplyScalar(Math.exp(-5.5 * h));
        if (body.state !== 'seabed') {
          body.state = 'seabed';
          body.resting = false;
        }
        if (body.vel.lengthSq() < 0.018 && body.angVel.lengthSq() < 0.16) {
          body.vel.set(0, 0, 0);
          body.angVel.set(0, 0, 0);
          body.resting = true;
          body.submerged = 1;
          this.callbacks.onRest?.(body);
        }
      }
    }

    this._resolvePairs();
  }

  _resolvePairs() {
    const bodies = this.bodies;
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      if (a.resting && a.state === 'seabed') continue;
      if (a.pos.y - this.ocean.heightAt(a.pos.x, a.pos.z) > 3) continue;
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (a.pos.y - this.ocean.heightAt(a.pos.x, a.pos.z) > 3 && b.pos.y - this.ocean.heightAt(b.pos.x, b.pos.z) > 3) continue;
        _delta.copy(b.pos).sub(a.pos);
        const minDist = (a.colliderRadius + b.colliderRadius) * 0.82;
        const d2 = _delta.lengthSq();
        if (d2 > minDist * minDist || d2 < 1e-8) continue;
        const dist = Math.sqrt(d2);
        _normal.copy(_delta).multiplyScalar(1 / dist);
        const invA = 1 / a.mass, invB = 1 / b.mass;
        const overlap = minDist - dist;
        const push = overlap * 0.55;
        if (!a.resting) a.pos.addScaledVector(_normal, -push * invA / (invA + invB) * 1.6);
        if (!b.resting) b.pos.addScaledVector(_normal, push * invB / (invA + invB) * 1.6);
        _rel.copy(b.vel).sub(a.vel);
        const vn = _rel.dot(_normal);
        if (vn < 0) {
          const impulse = (-(1.25) * vn) / (invA + invB);
          if (!a.resting) a.vel.addScaledVector(_normal, -impulse * invA);
          if (!b.resting) b.vel.addScaledVector(_normal, impulse * invB);
        }
      }
    }
  }

  /** Snapshot for HUD cards. */
  describe(body) {
    const surface = this.ocean.heightAt(body.pos.x, body.pos.z);
    return {
      id: body.id,
      type: body.def.type,
      name: body.def.name,
      mass: body.mass,
      volume: body.volume,
      density: body.density,
      state: body.state === 'air' ? 'airborne' : body.state,
      submerged: body.submerged,
      depth: Math.max(0, surface - body.pos.y),
      speed: body.vel.length(),
      resting: body.resting,
    };
  }
}


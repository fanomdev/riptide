/**
 * Free-dive camera. Lets the player step off the helm and swim wherever they look:
 * the dive camera starts from the current camera pose, moves relative to where it is
 * looking (W / forward while looking down descends, Q / E go straight down / up) and
 * blends smoothly back into the ship camera on exit. It never goes through the sea
 * floor, so the deepest the eye can reach is the kelp holdfasts plus a little clearance.
 */
import * as THREE from 'three';
import { clamp, damp } from './math.js';
import { SEABED_Y } from './waves.js';

const DIVE_FOV = 60;
const PITCH_MAX = 1.45;          // radians either way: almost straight down or up
const FLOOR_Y = SEABED_Y + 1.6;  // eye stays just above the sea floor
const CRUISE = 4.6;              // metres per second
const SPRINT = 2.6;              // multiplier while Shift is held
const LOOK_RATE = 16;            // drag-look damping
const MOVE_RATE = 5.5;           // velocity easing
const BLEND_IN = 6.0, BLEND_OUT = 4.6;

const wrapPi = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

export function createDive({ camera }) {
  const state = {
    mode: 'ship',            // 'ship' | 'diving' | 'exiting'
    yaw: 0, pitch: 0,        // current view (pitch positive looks up)
    targetYaw: 0, targetPitch: 0,
    weight: 0,               // 0 = ship camera pose, 1 = dive camera pose
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
  };

  const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _tv = new THREE.Vector3();
  const _qDive = new THREE.Quaternion(), _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _shipPos = new THREE.Vector3(), _shipQuat = new THREE.Quaternion();
  const _outPos = new THREE.Vector3();

  function aimAtCamera() {
    _euler.setFromQuaternion(camera.quaternion, 'YXZ');
    state.yaw = state.targetYaw = _euler.y;
    state.pitch = state.targetPitch = clamp(_euler.x, -PITCH_MAX, PITCH_MAX);
  }

  /** Step off the helm from wherever the camera is right now. */
  function enter() {
    if (state.mode === 'diving') return false;
    if (state.mode === 'exiting') {
      state.mode = 'diving';
      return true;
    }
    state.mode = 'diving';
    state.pos.copy(camera.position);
    state.weight = 0;
    state.vel.set(0, 0, 0);
    aimAtCamera();
    return true;
  }

  /** Swim back into the ship camera; the pose blends across while the ship carries on. */
  function exit() {
    if (state.mode !== 'diving') return false;
    state.mode = 'exiting';
    state.vel.set(0, 0, 0);
    return true;
  }

  function toggle() {
    return state.mode === 'diving' ? exit() : enter();
  }

  /** Drag look in screen pixels, same feel as the deck look. */
  function look(dx, dy) {
    if (state.mode === 'ship') return;
    state.targetYaw = wrapPi(state.targetYaw - dx * 0.0042);
    state.targetPitch = clamp(state.targetPitch - dy * 0.0032, -PITCH_MAX, PITCH_MAX);
  }

  /**
   * Blend the dive pose over the ship camera pose. `shipPos`, `shipQuat` and `shipFov`
   * are the ordinary chase/deck camera for this frame; returns the FOV to use.
   */
  function apply(shipPos, shipQuat, shipFov, dt, input = null) {
    if (state.mode === 'ship') return shipFov;
    _shipPos.copy(shipPos);
    _shipQuat.copy(shipQuat);

    // Look damping, always along the shortest arc so a yaw wrap never spins the view.
    const lk = 1 - Math.exp(-LOOK_RATE * dt);
    state.yaw = wrapPi(state.yaw + wrapPi(state.targetYaw - state.yaw) * lk);
    if (Math.abs(wrapPi(state.targetYaw - state.yaw)) < 0.0004) state.yaw = state.targetYaw;
    state.pitch = damp(state.pitch, state.targetPitch, LOOK_RATE, dt);
    _euler.set(state.pitch, state.yaw, 0, 'YXZ');
    _qDive.setFromEuler(_euler);

    if (state.mode === 'diving') {
      // View-relative swimming: forward follows the gaze (looking down descends),
      // strafing slides sideways, Q / E move straight down / up.
      const fwd = input ? input.forward : 0;
      const strafe = input ? input.strafe : 0;
      const vertical = input ? input.vertical : 0;
      const speed = CRUISE * (input && input.sprint ? SPRINT : 1);
      _fwd.set(0, 0, -1).applyQuaternion(_qDive);
      _right.set(1, 0, 0).applyQuaternion(_qDive);
      _tv.set(0, 0, 0).addScaledVector(_fwd, fwd).addScaledVector(_right, strafe);
      _tv.y += vertical;
      if (_tv.lengthSq() > 1) _tv.normalize();
      _tv.multiplyScalar(speed);
      if (dt > 0) {
        state.vel.x = damp(state.vel.x, _tv.x, MOVE_RATE, dt);
        state.vel.y = damp(state.vel.y, _tv.y, MOVE_RATE, dt);
        state.vel.z = damp(state.vel.z, _tv.z, MOVE_RATE, dt);
        state.pos.addScaledVector(state.vel, dt);
        if (state.pos.y < FLOOR_Y) {
          state.pos.y = FLOOR_Y;
          if (state.vel.y < 0) state.vel.y = 0;
        }
      }
      state.weight = damp(state.weight, 1, BLEND_IN, dt);
      if (state.weight > 0.999) state.weight = 1;
    } else {
      state.weight = damp(state.weight, 0, BLEND_OUT, dt);
      if (state.weight < 0.002) {
        state.weight = 0;
        state.mode = 'ship';
        state.vel.set(0, 0, 0);
        return shipFov;
      }
    }

    const w = state.weight;
    _outPos.lerpVectors(_shipPos, state.pos, w);
    camera.position.copy(_outPos);
    camera.quaternion.slerpQuaternions(_shipQuat, _qDive, w);
    return shipFov + (DIVE_FOV - shipFov) * w;
  }

  /** Test / reset helper: place the dive camera directly (fully blended in). */
  function setPose(x, y, z, yaw = state.yaw, pitch = state.pitch) {
    state.mode = 'diving';
    state.weight = 1;
    state.pos.set(x, Math.max(y, FLOOR_Y), z);
    state.vel.set(0, 0, 0);
    state.yaw = state.targetYaw = wrapPi(yaw);
    state.pitch = state.targetPitch = clamp(pitch, -PITCH_MAX, PITCH_MAX);
  }

  return {
    state,
    enter, exit, toggle, look, apply, setPose,
    FOV: DIVE_FOV,
    FLOOR_Y,
    get mode() { return state.mode; },
    get active() { return state.mode !== 'ship'; },
    get diving() { return state.mode === 'diving'; },
    get weight() { return state.weight; },
    get yaw() { return state.yaw; },
    get pitch() { return state.pitch; },
    get pos() { return state.pos; },
    get vel() { return state.vel; },
    /** FOV the dive camera aims for (for tests and the spray viewport). */
    get fov() { return DIVE_FOV; },
  };
}

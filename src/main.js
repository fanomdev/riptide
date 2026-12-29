import './style.css';
import * as THREE from 'three';
import { clamp, damp, smoothstep } from './math.js';
import { Sky } from './sky.js';
import { RippleField } from './ripples.js';
import { Ocean } from './ocean.js';
import { createSeabed } from './seabed.js';
import { createKelp } from './vegetation/kelp.js';
import { createReef } from './reef.js';
import { createFish } from './fish.js';
import { createIslands, keepShipOffshore, landHeightAt, tickIslands } from './islands.js';
import { createDive } from './dive.js';
import { createUnderwater } from './underwater.js';
import { createLightUniforms } from './underwater/light.js';
import { createCameraLens } from './cameraLens.js';
import { createFog } from './fog.js';
import { view } from './viewCull.js';
import { quality } from './quality.js';
import { Ship } from './ship.js';
import { createDolphins } from './dolphins.js';
import { createLandmarks } from './landmarks.js';
import { createVoyage } from './voyage.js';
import { Spray } from './spray.js';
import { BASE_WIND_ANGLE } from './waves.js';
import { Weather, WEATHER_PRESETS, WEATHER_MODES } from './weather.js';
import { Climate } from './climate.js';
import { Rain } from './rain.js';
import { Lightning } from './lightning.js';
import { WeatherAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const canvas = $('gl');
const loader = $('loader');

function fatal(message) {
  const el = $('fatal');
  el.innerHTML = `<div><strong>The tide wouldn't come in.</strong>${message}</div>`;
  el.hidden = false;
  loader.classList.add('done');
}

let renderer;
try {
  // Anti-aliasing is fixed once the context exists: the chosen graphics mode (or the
  // device hint Auto starts from) decides it here, so changing it applies on reload.
  renderer = new THREE.WebGLRenderer({ canvas, antialias: quality.antialias, alpha: false, powerPreference: 'high-performance', stencil: false });
} catch (err) {
  fatal('WebGL 2 could not start in this browser. Enable hardware acceleration or try a current desktop browser.');
  throw err;
}
// Device pixel ratio capped per graphics tier, then scaled by the adaptive render scale
// (quality.renderScale moves between the tier's min and max when frames run slow/fast).
let dpr = 1;
function targetDpr() {
  return Math.min(window.devicePixelRatio || 1, quality.preset.dprCap) * quality.renderScale;
}
dpr = targetDpr();
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.autoClear = true;
// Sun key-light shadows: the ship, spars and sails cast real shadows that swing with
// the sun (the sun light lives in sky.js; its shadow box follows the ship each frame).
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#12334c');
// Underwater haze. It exists before any mesh or material is created so every PBR
// material compiles with fog support; its density is 0 above the water, so the
// above-water scene looks exactly as it always has (see underwater.js).
scene.fog = new THREE.FogExp2('#07293f', 0);
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.15, 60000);

const sky = new Sky(scene);
const ripple = new RippleField(0, -2);
const ocean = new Ocean(renderer, scene, ripple);
const underwaterLight = createLightUniforms();
const seabed = createSeabed(scene, underwaterLight);
const kelp = createKelp(scene, renderer);
const reef = createReef(scene);
// One light model shared by the marched god rays and the fish key (see underwater/light.js).
const seaLife = createFish(scene, underwaterLight);
const ship = new Ship(scene, ocean);
// Dolphin pod that rides the bow wave whenever she has way on (see dolphins.js).
const dolphins = createDolphins({ scene, ocean, ship });
// Random islands: baked height fields loaded after start so the sea is playable at once.
const islands = { ready: false, failed: null, group: null, list: [], seed: 0, triangles: 0, material: null };
// Landfalls on two of the islands (lighthouse, wreck); filled in once the islands exist.
const landmarks = { ready: false, items: [], group: null, update() {}, getState: () => ({ ready: false, items: [] }) };
// Quiet goals: logbook of islands, messages in bottles and the helm heading (see voyage.js).
const voyage = { ready: false, update() {}, reset() {}, getState: () => ({ ready: false }) };
createIslands(scene).then((info) => {
  Object.assign(islands, info);
  Object.assign(landmarks, createLandmarks({ scene, islands, view }));
  Object.assign(voyage, createVoyage({ scene, ocean, ship, islands, view, notify }));
}).catch((err) => { islands.failed = String(err && err.message || err); });
const spray = new Spray(scene);
const weather = new Weather('clear');
// Live conditions: the day/night cycle and the weather scheduler run on their own
// until the player takes a control (see climate.js and the Live switch).
const climate = new Climate({ sun: sky.sunControl, weather: weather.mode });
const audio = new WeatherAudio();
const lightning = new Lightning(scene, audio);
const rain = new Rain(scene);
// Parts that never belong in the water's mirror pass: rain streaks and the lightning bolt
// span the sky, and the ship's sub-half-metre fittings are too small to read in a
// 768-wide reflection (see ship.js), so each reflection pass skips their draw calls.
const reflectHidden = [rain.lines, lightning.mesh, ...ship.noReflect];
const dive = createDive({ camera });
const underwater = createUnderwater({ scene, camera, ocean, sky, rain, spray });
// Screen-space water lens: sun shafts through the water while under, and a sheet of water
// sliding off the screen when the eye breaks the surface (see cameraLens.js).
const lens = createCameraLens({ scene, camera, underwater, audio, sky, ocean, light: underwaterLight });
// Sea fog volume over the surface: height mist with drifting banks, lit by sun and lightning.
const fog = createFog();

// Audio can only start after a user gesture; every click, tap or key press unlocks it.
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
window.addEventListener('keydown', unlockAudio, { capture: true });

let toastTimer = null;
function notify(html, ms = 2400) {
  const el = $('toast');
  el.innerHTML = html;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------------- Camera: first-person deck look + orbiting chase view ----------------
const DECK_HOME_PITCH = -0.05;
const DECK_PITCH_MIN = -1.15, DECK_PITCH_MAX = 0.95;
const ORBIT_PITCH_MIN = 0.06, ORBIT_PITCH_MAX = 0.88;
const ORBIT_HOME_PITCH = 0.2;
const DIST_MIN = 0, DIST_MAX = 46;
// The player starts (and R returns) in the 3D chase view; zoom all the way in for first person.
const ORBIT_HOME_DIST = 30.5;
const ORBIT_FOV = 50;
const ORBIT_BLEND_DIST = 7.0;

// First-person look (pitch positive = look up), relative to the ship's heading.
const deckLook = { yaw: 0, pitch: DECK_HOME_PITCH, targetYaw: 0, targetPitch: DECK_HOME_PITCH };
// Chase camera, positioned relative to the hull: yaw 0 sits directly astern.
const orbit = {
  yaw: 0, pitch: ORBIT_HOME_PITCH, dist: ORBIT_HOME_DIST,
  targetYaw: 0, targetPitch: ORBIT_HOME_PITCH, targetDist: ORBIT_HOME_DIST,
};

// Heading the chase camera currently trails behind. It lags the hull's yaw slightly so a
// turn reads as the ship swinging round while the camera gets dragged after her, then
// catches up; a jump in yaw (respawn / teleport / test) snaps it straight away.
let camHead = null;
const CAM_HEAD_FOLLOW = 3.1;

const _eye = new THREE.Vector3(), _orbitPos = new THREE.Vector3(), _orbitTarget = new THREE.Vector3();
const _lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _qDeck = new THREE.Quaternion(), _qOrbit = new THREE.Quaternion();
const _lookMat = new THREE.Matrix4();
const _camUp = new THREE.Vector3(0, 1, 0);

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Vertical FOV that keeps roughly a 70° horizontal view on any screen shape. */
function deckFov() {
  const v = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(35)) / Math.max(0.3, camera.aspect));
  return clamp(THREE.MathUtils.radToDeg(v), 52, 92);
}

function resetOrbit() {
  deckLook.targetYaw = 0;
  deckLook.targetPitch = DECK_HOME_PITCH;
  orbit.targetYaw = 0;
  orbit.targetPitch = ORBIT_HOME_PITCH;
  orbit.targetDist = ORBIT_HOME_DIST;
}

function updateCamera(dt) {
  deckLook.yaw = damp(deckLook.yaw, deckLook.targetYaw, 14, dt);
  deckLook.pitch = damp(deckLook.pitch, deckLook.targetPitch, 14, dt);
  orbit.yaw = damp(orbit.yaw, orbit.targetYaw, 8, dt);
  orbit.pitch = damp(orbit.pitch, orbit.targetPitch, 8, dt);
  orbit.dist = damp(orbit.dist, orbit.targetDist, orbit.targetDist === 0 ? 11 : 8, dt);
  if (orbit.targetDist === 0 && orbit.dist < 0.004) orbit.dist = 0;
  if (Math.abs(deckLook.yaw - deckLook.targetYaw) < 0.0005) deckLook.yaw = deckLook.targetYaw;

  ship.group.updateMatrixWorld(true);

  // Deck pose: eye locked to the hull, view rides its heave, pitch and roll.
  _eye.copy(ship.eyeLocal).applyMatrix4(ship.group.matrixWorld);
  _lookEuler.set(deckLook.pitch, deckLook.yaw, 0, 'YXZ');
  _qDeck.setFromEuler(_lookEuler).premultiply(ship.group.quaternion);

  // Orbit pose: behind the ship at yaw 0, turning with the hull as it sails. The heading
  // smoothed in camHead trails the hull a little through a turn.
  if (camHead === null) camHead = ship.yaw;
  const dHead = wrapAngle(ship.yaw - camHead);
  if (Math.abs(dHead) > 0.5) camHead = ship.yaw;
  else {
    camHead = wrapAngle(camHead + dHead * (1 - Math.exp(-CAM_HEAD_FOLLOW * dt)));
    if (Math.abs(dHead) < 1e-5) camHead = ship.yaw;
  }
  const az = camHead + orbit.yaw;
  const narrow = clamp((1.0 - camera.aspect) / 0.55, 0, 1) * 0.6;
  const dist = orbit.dist * (1 + narrow * 0.55);
  _orbitTarget.copy(ship.orbitTargetLocal).applyMatrix4(ship.group.matrixWorld);
  const cp = Math.cos(orbit.pitch);
  _orbitPos.set(
    _orbitTarget.x + Math.sin(az) * cp * dist,
    _orbitTarget.y + Math.sin(orbit.pitch) * dist,
    _orbitTarget.z + Math.cos(az) * cp * dist
  );
  _lookMat.lookAt(_orbitPos, _orbitTarget, _camUp);
  _qOrbit.setFromRotationMatrix(_lookMat);

  // Zoom blend: 0 m is fully first-person, ORBIT_BLEND_DIST+ is the full chase camera.
  const blend = smoothstep(0, ORBIT_BLEND_DIST, orbit.dist);
  camera.position.lerpVectors(_eye, _orbitPos, blend);
  camera.quaternion.slerpQuaternions(_qDeck, _qOrbit, blend);

  let fov = deckFov() + (ORBIT_FOV - deckFov()) * blend;
  // Free-dive camera: when active it blends its own pose, look and FOV over the
  // ship camera computed above (weight 0 = the ship pose untouched).
  if (dive.active) fov = dive.apply(camera.position, camera.quaternion, fov, dt, diveInput());
  if (Math.abs(camera.fov - fov) > 0.02) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
    renderer.getDrawingBufferSize(_bufSize);
    spray.setViewport(_bufSize.y, camera.fov);
  }
  camera.updateMatrixWorld(true);
}

// ---------------- UI state ----------------
const state = { seaState: 1.0, uiHidden: false, weather: 'clear', sound: true };

// ---------------- Sailing input: keyboard + on-screen joystick ----------------
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']);
const pressed = new Set();
const joy = { x: 0, y: 0 };

function readInputs() {
  const fwd = pressed.has('KeyW') || pressed.has('ArrowUp') ? 1 : 0;
  const back = pressed.has('KeyS') || pressed.has('ArrowDown') ? 1 : 0;
  const left = pressed.has('KeyA') || pressed.has('ArrowLeft') ? 1 : 0;
  const right = pressed.has('KeyD') || pressed.has('ArrowRight') ? 1 : 0;
  return {
    throttle: clamp(fwd - back + joy.y, -1, 1),
    steer: clamp(right - left + joy.x, -1, 1),
  };
}

/** Free-dive movement: view-relative, with Q / E straight down / up and Shift sprint. */
function diveInput() {
  const fwd = (pressed.has('KeyW') || pressed.has('ArrowUp') ? 1 : 0) - (pressed.has('KeyS') || pressed.has('ArrowDown') ? 1 : 0);
  const strafe = (pressed.has('KeyD') || pressed.has('ArrowRight') ? 1 : 0) - (pressed.has('KeyA') || pressed.has('ArrowLeft') ? 1 : 0);
  const vertical = (pressed.has('KeyE') ? 1 : 0) - (pressed.has('KeyQ') ? 1 : 0);
  return {
    forward: clamp(fwd + joy.y, -1, 1),
    strafe: clamp(strafe + joy.x, -1, 1),
    vertical,
    sprint: pressed.has('ShiftLeft') || pressed.has('ShiftRight'),
  };
}

// On-screen joystick (shown on touch / narrow screens by CSS).
const joyBase = $('joy-base');
const joyKnob = $('joy-knob');
const JOY_RADIUS = 34;
let joyPointer = null;

function setJoystick(x, y, active = null) {
  let len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; len = 1; }
  joy.x = x;
  joy.y = y;
  joyKnob.style.transform = `translate(${(x * JOY_RADIUS).toFixed(1)}px, ${(-y * JOY_RADIUS).toFixed(1)}px)`;
  joyBase.classList.toggle('active', active ?? len > 0.02);
}

function joyFromEvent(e) {
  const r = joyBase.getBoundingClientRect();
  const cx = r.left + r.width * 0.5, cy = r.top + r.height * 0.5;
  let x = (e.clientX - cx) / JOY_RADIUS;
  let y = -(e.clientY - cy) / JOY_RADIUS;
  const len = Math.hypot(x, y);
  if (len > 1) { x /= len; y /= len; }
  if (Math.hypot(x, y) < 0.08) { x = 0; y = 0; }
  setJoystick(x, y, true);
}

joyBase.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  joyPointer = e.pointerId;
  try { joyBase.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  joyFromEvent(e);
});
joyBase.addEventListener('pointermove', (e) => {
  if (e.pointerId !== joyPointer) return;
  e.preventDefault();
  joyFromEvent(e);
});
function endJoy(e) {
  if (e.pointerId !== joyPointer) return;
  joyPointer = null;
  setJoystick(0, 0, false);
}
joyBase.addEventListener('pointerup', endJoy);
joyBase.addEventListener('pointercancel', endJoy);
joyBase.addEventListener('lostpointercapture', endJoy);
joyBase.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------- Water interaction: churn + stir (no objects) ----------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

/** Project a screen point onto the sea inside the simulated ripple field, away from the hull. */
function waterPointFromClient(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  if (d.y > -0.006) return { ok: false, reason: 'horizon' };
  const t = -o.y / d.y;
  if (t <= 0 || t > 2000) return { ok: false, reason: 'horizon' };
  const x = o.x + d.x * t, z = o.z + d.z * t;
  // Reject points on or right beside the hull (ship-local footprint).
  const dx = x - ship.baseX, dz = z - ship.baseZ;
  const c = Math.cos(ship.yaw), s = Math.sin(ship.yaw);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  if (Math.abs(lx) < 2.0 && lz > -7.5 && lz < 6.2) return { ok: false, reason: 'ship' };
  // Keep the disturbance inside the live ripple field so the wave can travel.
  const reach = ripple.size * 0.44;
  if (Math.abs(x - ripple.centerX) > reach || Math.abs(z - ripple.centerZ) > reach) return { ok: false, reason: 'far' };
  return { ok: true, x, z };
}

function churn() {
  const time = ocean.time;
  // The shove is centred on the ship wherever it has sailed, in a ring outside the hull.
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + Math.random() * 0.6;
    const r = 8.1 + Math.random() * 3.4;
    const x = ship.baseX + Math.cos(a) * r, z = ship.baseZ + Math.sin(a) * r;
    ripple.impulse(x, z, (i % 2 ? -1 : 1) * (0.45 + Math.random() * 0.3), 1.8 + Math.random() * 0.8);
    ocean.addRing(x, z, 0.48 + Math.random() * 0.22, time);
  }
  audio.splash('churn', 0.9);
  notify('Gave the water a shove — watch the rings roll outward.', 1900);
}

// ---------------- Pointer controls ----------------
const pointers = new Map();
let drag = null;
let pinch = null;
let lastStirTime = 0;
let lastStirRing = 0;
let lastStirSplash = 0;

function stirAt(clientX, clientY) {
  const now = performance.now();
  if (now - lastStirTime < 45) return;
  lastStirTime = now;
  const p = waterPointFromClient(clientX, clientY);
  if (!p.ok) return;
  ripple.impulse(p.x, p.z, -(0.085 + Math.random() * 0.05), 1.15 + Math.random() * 0.35);
  if (now - lastStirSplash > 300) {
    lastStirSplash = now;
    audio.splash('light', 0.32);
  }
  if (now - lastStirRing > 150) {
    lastStirRing = now;
    ocean.addRing(p.x, p.z, 0.24, ocean.time - 1.25);
  }
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (pointers.size === 1) {
    // Underwater the drag always looks around; above it, near zero zoom the drag looks
    // from the deck and zoomed out it orbits the ship.
    const orbiting = orbit.targetDist > 0.25 || orbit.dist > 0.25;
    drag = {
      id: e.pointerId, lastX: e.clientX, lastY: e.clientY, sx: e.clientX, sy: e.clientY,
      moved: false,
      mode: dive.active ? 'dive' : e.shiftKey ? 'stir' : orbiting ? 'orbit' : 'deck',
      type: e.pointerType,
    };
    pinch = null;
    if (drag.mode === 'stir') { canvas.classList.add('stirring'); stirAt(e.clientX, e.clientY); }
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    // Pinch changes the chase zoom, which does not exist while diving.
    pinch = dive.active ? null : { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), target: orbit.targetDist };
    drag = null;
    canvas.classList.remove('orbiting', 'stirring');
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pointers.size >= 2) {
    const pts = [...pointers.values()];
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (d > 8) orbit.targetDist = clamp(pinch.target + (pinch.dist - d) * 0.055, DIST_MIN, DIST_MAX);
    return;
  }
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.lastX, dy = e.clientY - drag.lastY;
  drag.lastX = e.clientX; drag.lastY = e.clientY;
  if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) {
    drag.moved = true;
    if (drag.mode === 'orbit') canvas.classList.add('orbiting');
  }
  if (!drag.moved) return;
  if (drag.mode === 'dive') {
    dive.look(dx, dy);
  } else if (drag.mode === 'deck') {
    deckLook.targetYaw = wrapAngle(deckLook.targetYaw - dx * 0.0042);
    deckLook.targetPitch = clamp(deckLook.targetPitch - dy * 0.0032, DECK_PITCH_MIN, DECK_PITCH_MAX);
  } else if (drag.mode === 'orbit') {
    orbit.targetYaw = wrapAngle(orbit.targetYaw - dx * 0.0042);
    orbit.targetPitch = clamp(orbit.targetPitch + dy * 0.0032, ORBIT_PITCH_MIN, ORBIT_PITCH_MAX);
  } else {
    stirAt(e.clientX, e.clientY);
  }
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinch) {
    if (pointers.size < 2) pinch = null;
    drag = null;
    canvas.classList.remove('orbiting', 'stirring');
    return;
  }
  if (!drag || drag.id !== e.pointerId) return;
  canvas.classList.remove('orbiting', 'stirring');
  drag = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (dive.active) return;   // no chase zoom while swimming
  const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 360 : 1;
  // Additive from 0 so the first notch leaves the deck view and later notches pull the camera back.
  orbit.targetDist = clamp(orbit.targetDist + e.deltaY * unit * 0.02, DIST_MIN, DIST_MAX);
}, { passive: false });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function toggleUI(force) {
  state.uiHidden = force ?? !state.uiHidden;
  document.body.classList.toggle('ui-hidden', state.uiHidden);
  const btn = $('btn-ui');
  btn.innerHTML = state.uiHidden ? 'Show UI <kbd>H</kbd>' : 'Hide UI <kbd>H</kbd>';
}

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const el = document.activeElement;
  // Range sliders and buttons keep focus without swallowing sailing keys; text fields still do.
  const typing = !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type)));
  if (typing) return;

  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { pressed.add(e.code); return; }
  if (MOVE_KEYS.has(e.code) && !(e.shiftKey && e.code === 'KeyS')) {
    e.preventDefault();
    if (!e.repeat) pressed.add(e.code);
    return;
  }
  if (e.repeat) return;
  if (e.code === 'KeyH') { toggleUI(); return; }
  if (e.code === 'KeyF') { toggleDive(); return; }
  if (e.code === 'KeyR') {
    if (dive.active) exitDive();
    resetOrbit();
    notify(dive.active ? 'Returning to the helm.' : 'View recentred.', 1200);
    return;
  }
  if (e.shiftKey && e.code === 'KeyS') { churn(); return; }
  if (e.code === 'KeyT') {
    const next = WEATHER_MODES[(WEATHER_MODES.indexOf(weather.mode) + 1) % WEATHER_MODES.length];
    setWeather(next);
    return;
  }
  if (e.code === 'KeyM') { setSound(!audio.enabled, { announce: true }); return; }
  if (e.code === 'KeyL') { triggerLightning(); return; }
});

window.addEventListener('keyup', (e) => {
  pressed.delete(e.code);
});

window.addEventListener('blur', () => {
  pressed.clear();
  joyPointer = null;
  setJoystick(0, 0, false);
});

$('btn-churn').addEventListener('click', () => churn());
$('btn-ui').addEventListener('click', () => toggleUI());

// ---------------- Free dive (below the surface and back) ----------------
const diveBtn = $('btn-dive');
function syncDiveUI() {
  const on = dive.mode === 'diving';
  diveBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  diveBtn.innerHTML = on ? 'Back to helm <kbd>F</kbd>' : 'Dive <kbd>F</kbd>';
  document.body.classList.toggle('diving', on);
}
function toggleDive() {
  audio.unlock();
  dive.toggle();
  if (dive.mode === 'diving') {
    notify('Dived below the surface — W A S D swim where you look, Q / E down / up, Shift to sprint.', 2800);
  } else {
    notify('Returning to the helm.', 1400);
  }
  syncDiveUI();
  return dive.mode;
}
function exitDive() {
  const had = dive.active;
  dive.exit();
  syncDiveUI();
  return had;
}
diveBtn.addEventListener('click', () => toggleDive());

// ---------------- Fullscreen (phones) ----------------
// The button sits beside Hide UI on touch and narrow screens. Browsers that do not allow
// element fullscreen at all (iPhone Safari) simply do not show it.
{
  const fsBtn = $('btn-fullscreen');
  const fsRoot = document.documentElement;
  const fsRequest = fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen;
  const fsExit = document.exitFullscreen || document.webkitExitFullscreen;
  if (fsBtn) {
    if (!fsRequest) {
      fsBtn.hidden = true;
    } else {
      const fsActive = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
      const syncFs = () => {
        const on = fsActive();
        fsBtn.textContent = on ? 'Exit full' : 'Fullscreen';
        fsBtn.title = on ? 'Leave fullscreen' : 'Fullscreen';
        fsBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        // The viewport changes size; fit the renderer once the browser has settled.
        requestAnimationFrame(() => resize());
      };
      fsBtn.addEventListener('click', () => {
        if (fsActive()) { fsExit?.call(document); return; }
        const blocked = () => notify('The browser blocked fullscreen. Tap the button again to retry.', 2000);
        try {
          const p = fsRequest.call(fsRoot);
          if (p && typeof p.catch === 'function') p.catch(blocked);
        } catch (err) { blocked(); }
      });
      document.addEventListener('fullscreenchange', syncFs);
      document.addEventListener('webkitfullscreenchange', syncFs);
      syncFs();
    }
  }
}

const sunInput = $('sun'), seaInput = $('sea'), clarityInput = $('clarity'), fogInput = $('fog');
function sunLabel(v) {
  const deg = Math.round(4 + v * (v >= 0 ? 38 : 26));
  if (deg <= -12) return 'Night';
  if (deg < 1) return 'Dusk';
  if (deg < 9.5) return 'Golden hour';
  return `${deg}°`;
}
/** Sun slider and label written by the live cycle, without taking the controls over. */
function showSun(v) {
  sunInput.value = String(v);
  $('sun-out').textContent = sunLabel(v);
}
function onSun() {
  // Setting the sun by hand holds the whole cycle (weather included) until Live
  // is pressed again, so the scene stays exactly where it was left.
  climate.hold();
  const v = parseFloat(sunInput.value);
  sky.setSunControl(v);
  $('sun-out').textContent = sunLabel(v);
  syncLive();
}
function seaLabel(v) {
  if (v < 0.18) return 'Glassy';
  if (v < 0.45) return 'Calm';
  if (v < 0.8) return 'Light';
  if (v < 1.15) return 'Moderate';
  if (v < 1.5) return 'Rough';
  if (v < 1.8) return 'Heavy';
  return 'Violent';
}
function onSea() {
  const v = parseFloat(seaInput.value);
  state.seaState = v;
  $('sea-out').textContent = seaLabel(v);
}
function onClarity() {
  const v = parseFloat(clarityInput.value);
  ocean.uniforms.uClarity.value = v;
  $('clarity-out').textContent = `${Math.round(v * 100)}%`;
}
function fogLabel(v) {
  if (v < 0.02) return 'Off';
  return `${Math.round(v * 100)}%`;
}
function onFog() {
  const v = parseFloat(fogInput.value);
  fog.setScale(v);
  $('fog-out').textContent = fogLabel(v);
}
sunInput.addEventListener('input', onSun);
seaInput.addEventListener('input', onSea);
clarityInput.addEventListener('input', onClarity);
fogInput.addEventListener('input', onFog);

// ---------------- Helm instruments: heading, speed and the wind over the sails ----------------
// The dial is north-up: the ship's mark turns with her heading and the arrow sits on the
// bearing the wind is blowing toward. Square sails only drive her when that arrow lies
// astern of the heading, so the caption spells out what the canvas is doing right now.
const helmShip = $('helm-ship'), helmWind = $('helm-wind');
const helmKn = $('helm-kn'), helmHdg = $('helm-hdg'), helmWindTxt = $('helm-wind-txt');
const HELM_CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const WIND_BEARING = ((Math.atan2(Math.cos(BASE_WIND_ANGLE), -Math.sin(BASE_WIND_ANGLE)) * 180 / Math.PI) % 360 + 360) % 360;
const helmShown = { kn: '', hdg: '', windTxt: '', shipRot: -1, windOp: -1 };
function helmWindLabel(align) {
  if (align < 0.09) return 'Canvas slack';
  if (align < 0.5) return 'Wind abeam';
  if (align < 0.87) return 'On the quarter';
  return 'Wind astern';
}
function updateHelm() {
  // Ship forward is (-sin yaw, -cos yaw) in the x/z plane, north being -z.
  const bearing = ((-ship.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const kn = (Math.abs(ship.speed) * 1.94384).toFixed(1);
  const deg = Math.round(bearing) % 360;
  const hdg = `${HELM_CARDINALS[Math.round(bearing / 45) % 8]} ${String(deg).padStart(3, '0')}°`;
  const align = -Math.sin(ship.yaw + BASE_WIND_ANGLE);
  const windTxt = helmWindLabel(align);
  const shipRot = Math.round(bearing * 10) / 10;
  const windOp = Math.round(Math.min(1, 0.34 + weather.wind * 0.22) * 20) / 20;
  if (kn !== helmShown.kn) { helmShown.kn = kn; helmKn.textContent = kn; }
  if (hdg !== helmShown.hdg) { helmShown.hdg = hdg; helmHdg.textContent = hdg; }
  if (windTxt !== helmShown.windTxt) {
    helmShown.windTxt = windTxt;
    helmWindTxt.textContent = windTxt;
    helmWindTxt.dataset.state = align < 0.09 ? 'slack' : 'set';
  }
  if (shipRot !== helmShown.shipRot) {
    helmShown.shipRot = shipRot;
    helmShip.setAttribute('transform', `rotate(${shipRot.toFixed(1)})`);
  }
  if (windOp !== helmShown.windOp) {
    helmShown.windOp = windOp;
    helmWind.style.opacity = windOp.toFixed(2);
  }
}
helmWind.setAttribute('transform', `rotate(${WIND_BEARING.toFixed(1)})`);

// ---------------- Weather + sound ----------------
const weatherBtns = new Map([...document.querySelectorAll('#weather-seg .seg-btn')].map((b) => [b.dataset.weather, b]));
const soundBtn = $('btn-sound');
const WEATHER_NOTES = {
  clear: 'Skies clearing.',
  rain: 'Rain rolling in — watch the small rings spread across the water.',
  storm: 'Thunderstorm — lightning strikes about every 20 seconds. Sound on for thunder.',
};

function applyWeatherUI(mode) {
  for (const [m, b] of weatherBtns) b.setAttribute('aria-pressed', m === mode ? 'true' : 'false');
  const out = $('weather-out');
  out.textContent = WEATHER_PRESETS[mode].label;
  out.dataset.mode = mode;
}

/** Live switch state: one chip that says whether the cycle is running or held. */
function syncLive() {
  const live = climate.live;
  const btn = $('btn-live');
  if (!btn) return;
  btn.setAttribute('aria-pressed', live ? 'true' : 'false');
  $('live-state').textContent = live ? 'Live' : 'Held';
  btn.title = live
    ? 'Live conditions — a slow day and night, with weather rolling through on its own. Next change in ' + Math.ceil(climate.pending) + ' s.'
    : 'Conditions held. Use the controls, or press Live to resume the cycle.';
}

/** Apply a weather mode (the shared core: the switch and the live scheduler both use it). */
function applyWeather(mode, { immediate = false, announce = true } = {}) {
  if (!WEATHER_PRESETS[mode]) return false;
  audio.unlock();
  const changed = weather.set(mode, immediate);
  state.weather = weather.mode;
  applyWeatherUI(weather.mode);
  if (changed && announce) notify(WEATHER_NOTES[weather.mode], 2600);
  return true;
}

function setWeather(mode, { immediate = false, announce = true } = {}) {
  // Picking a weather by hand hands the conditions over until Live is pressed again.
  climate.hold();
  const ok = applyWeather(mode, { immediate, announce });
  syncLive();
  return ok;
}

/**
 * Live switch. Held -> resume the cycle from where the sun and the weather were left.
 * Running -> hold them where they are, for hand sailing through one fixed evening.
 */
function toggleLive() {
  if (climate.live) {
    climate.hold();
    syncLive();
    notify('Conditions held — the sun and the weather stay where they are.', 2200);
    return;
  }
  climate.resume(sky.sunControl, weather.mode);
  sky.setSunControl(climate.sun);
  syncLive();
  notify('Live conditions — a slow day and night, with weather rolling through on its own.', 2800);
}

function triggerLightning(opts = {}) {
  audio.unlock();
  return lightning.strike(opts);
}

function setSound(on, { announce = false, unlock = true } = {}) {
  audio.setEnabled(on);
  if (on && unlock) audio.unlock();
  soundBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  $('sound-state').textContent = on ? 'On' : 'Off';
  state.sound = on;
  if (announce) notify(on ? 'Weather sound on.' : 'Weather sound muted.', 1400);
}


for (const [mode, btn] of weatherBtns) btn.addEventListener('click', () => setWeather(mode));
soundBtn.addEventListener('click', () => setSound(!audio.enabled, { announce: true }));
$('btn-live').addEventListener('click', toggleLive);

// ---------------- Sizing ----------------
const _bufSize = new THREE.Vector2();
function resize() {
  dpr = targetDpr();
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
  const rw = quality.preset.reflectionWidth;
  ocean.setReflectionSize(rw, clamp(Math.round(rw / camera.aspect), 160, 1024));
  renderer.getDrawingBufferSize(_bufSize);
  spray.setViewport(_bufSize.y, camera.fov);
}
window.addEventListener('resize', resize);

// ---------------- Graphics quality ----------------
const QUALITY_NOTES = {
  low: 'Graphics: Low — lighter fog, spray, rain and bubbles, no anti-aliasing (applies after reload).',
  medium: 'Graphics: Medium — a balance of reflections, fog and particles.',
  high: 'Graphics: High — full fog, reflections, spray and particles.',
  auto: 'Graphics: Auto — the tier follows how smoothly the scene runs.',
};
const qualityBtns = new Map([...document.querySelectorAll('#quality-seg .seg-btn')].map((b) => [b.dataset.quality, b]));
function applyQualityUI() {
  for (const [m, b] of qualityBtns) b.setAttribute('aria-pressed', m === quality.mode ? 'true' : 'false');
  const out = $('quality-out');
  const info = quality.info();
  out.textContent = quality.mode === 'auto' ? `Auto · ${info.label}` : info.label;
  out.dataset.mode = quality.mode;
  out.dataset.tier = quality.tier;
  document.body.dataset.quality = quality.tier;
}
function applyQuality() {
  resize();
  fog.setQuality({ steps: quality.preset.fogSteps, clearPass: quality.preset.fogClear, ao: quality.preset.ao });
  sky.setShadowQuality(quality.preset.shadow);
  sky.setCloudQuality({ steps: quality.preset.cloudSteps });
  spray.setQuality({ emit: quality.preset.sprayEmit, stride: quality.preset.sprayStride });
  rain.setQuality({ streaks: quality.preset.rainStreaks });
  lens.setQuality({ rayScale: quality.preset.rayScale, sheet: quality.preset.lensSheet });
  underwater.setQuality({ snowDensity: quality.preset.snow });
  applyQualityUI();
}
/** Pick a graphics mode (low | medium | high | auto). Returns true when something changed. */
function setQuality(mode, { announce = true } = {}) {
  const changed = quality.setMode(mode);
  if (changed && announce) notify(QUALITY_NOTES[quality.mode], 3200);
  return changed;
}
for (const [mode, btn] of qualityBtns) btn.addEventListener('click', () => setQuality(mode));
// bind fires onChange once straight away, so the tier's settings are applied before
// the first frame (resize, fog steps, spray stride, rain streaks, shafts, snow).
quality.bind({ onChange: applyQuality, onResize: () => resize() });

// ---------------- Initial state ----------------
// The sliders' own values, applied without holding the live cycle (onSun() would).
sky.setSunControl(parseFloat(sunInput.value));
showSun(parseFloat(sunInput.value));
onSea(); onClarity(); onFog();
applyWeatherUI(weather.mode);
syncLive();
setSound(true, { unlock: false });
setJoystick(0, 0, false);
updateCamera(1 / 60);

// ---------------- Main loop ----------------
let last = performance.now();
let elapsed = 0;
let frameCount = 0;

const api = {
  ready: false, frameCount: 0, renderer, scene, camera, sky, ocean, ripple, ship, seabed, kelp, reef, seaLife, spray, orbit, deckLook, state,
  weather, climate, rain, lightning, audio, dive, underwater, lens, fog, underwaterLight,
  churn, islands, viewCull: view, dolphins, landmarks, voyage,
  getDolphins: () => dolphins.getState(),
  setDolphins: (v) => dolphins.setForce(v),
  getLandmarks: () => landmarks.getState(),
  getVoyage: () => voyage.getState(),
  resetVoyage: () => voyage.reset(),
  landHeightAt: (x, z) => landHeightAt(islands, x, z),
  keepOffshore: (s) => keepShipOffshore(islands, s),
  getIslands: () => ({
    ready: islands.ready, failed: islands.failed, seed: islands.seed, triangles: islands.triangles,
    list: islands.list.map((i) => ({
      seed: i.seed, x: +i.x.toFixed(1), z: +i.z.toFixed(1), radius: +i.radius.toFixed(1), yaw: +i.yaw.toFixed(2), gain: +i.gain.toFixed(2),
      shoreRadius: +i.shoreRadius.toFixed(1), coast: Array.from(i.coast, (v) => +v.toFixed(1)),
    })),
  }),
  setWeather, triggerLightning, setSound,
  quality, getQuality: () => quality.info(), setQuality,
  toggleDive, exitDive, diveInput,
  getLens: () => ({
    active: lens.active, visible: lens.mesh.visible, rays: lens.rays, compositing: lens.compositing, under: lens.under, shaft: lens.shaft,
    sheet: lens.sheet, drain: lens.drain, film: lens.film, splash: lens.splash, triggers: lens.triggers,
    rain: lens.rain, rainVisible: lens.rainVisible,
    audioUnder: audio.underwater, underFreq: audio.underFilter ? audio.underFilter.frequency.value : null,
  }),
  getReef: () => ({ ...reef.stats, cell: reef.cell, active: reef.field.active }),
  getSeaLife: () => ({ ...seaLife.stats, visible: seaLife.visible }),
  getUnderwater: () => ({
    mode: dive.mode, diving: dive.diving, active: dive.active, weight: dive.weight,
    immersion: underwater.immersion, submerged: underwater.submerged, depth: underwater.depth,
    surfaceY: underwater.state.surfaceY, fogDensity: underwater.state.fogDensity,
    fog: scene.fog ? scene.fog.density : null,
    fogColor: scene.fog ? '#' + scene.fog.color.getHexString() : null,
    uUnder: ocean.uniforms.uUnder.value, skyUnder: sky.uniforms.uUnderwater.value,
    rainUnder: rain.underwater, sprayFade: spray.material.uniforms.uFade.value,
    snowVisible: underwater.snow.points.visible, yaw: dive.yaw, pitch: dive.pitch,
    pos: [dive.pos.x, dive.pos.y, dive.pos.z], fov: camera.fov,
  }),
  getWeather: () => ({
    mode: weather.mode, label: weather.label, target: { ...weather.target },
    rain: weather.rain, storm: weather.storm, overcast: weather.overcast,
    dark: weather.dark, lightning: weather.lightning, flash: lightning.flash, auto: lightning.active,
    fog: fog.density, fogHeight: fog.height,
  }),
  getSun: () => sky.sunControl,
  getNight: () => ({
    sunControl: sky.sunControl, elevationDeg: +THREE.MathUtils.radToDeg(sky.elevation).toFixed(2),
    night: +sky.night.toFixed(3), golden: +sky.golden.toFixed(3),
    keyDir: sky.keyDir.toArray().map((v) => +v.toFixed(3)), keySpec: +sky.keySpec.toFixed(3),
    moonDir: sky.moonDir.toArray().map((v) => +v.toFixed(3)),
    ship: { glow: ship.glow ? +ship.glow.intensity.toFixed(2) : 0, deck: ship.deckGlow ? +ship.deckGlow.intensity.toFixed(2) : 0, glowMat: ship.glowMat ? +ship.glowMat.emissiveIntensity.toFixed(2) : 0 },
    background: scene.background.getHexString(),
  }),
  setSun: (v) => { sunInput.value = String(v); onSun(); sky.setSunControl(v, true); },
  // Live conditions: the slow day/night cycle and the weather scheduler (see climate.js).
  getClimate: () => ({
    live: climate.live, phase: +climate.phase.toFixed(4), sun: +climate.sun.toFixed(4),
    secondsToChange: +climate.pending.toFixed(1), daySeconds: climate.day, next: climate.weather,
  }),
  setLive: (on) => {
    if (!!on !== climate.live) toggleLive();
    return climate.live;
  },
  setFog: (v) => { fogInput.value = String(v); onFog(); },
  getFog: () => ({ scale: fog.scale, density: fog.density, active: fog.active, steps: fog.steps, clearPass: fog.clearPass, ao: fog.ao }),
  getShadow: () => ({
    enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type, cast: sky.sunLight.castShadow,
    size: sky.sunLight.shadow.mapSize.x, intensity: sky.sunLight.shadow.intensity,
    target: sky.sunLight.target.position.toArray().map((v) => +v.toFixed(2)),
    light: sky.sunLight.position.toArray().map((v) => +v.toFixed(1)),
    toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure,
  }),
  // Indirect "bounce" light (see sky.js) and the lanterns' real point light on the ship.
  getBounce: () => ({
    intensity: +sky.bounceLight.intensity.toFixed(3),
    color: '#' + sky.bounceLight.color.getHexString(),
    from: sky.bounceLight.position.toArray().map((v) => +v.toFixed(1)),
    hemi: +sky.hemi.intensity.toFixed(2), sun: +sky.sunLight.intensity.toFixed(2), dark: +sky.dark.toFixed(2),
    lantern: ship.group.children.filter((o) => o.isPointLight).map((o) => +o.intensity.toFixed(2)),
  }),
  setSea: (v) => { seaInput.value = String(v); onSea(); },
  setJoystick: (x, y) => {
    const jx = clamp(Number(x) || 0, -1, 1), jy = clamp(Number(y) || 0, -1, 1);
    setJoystick(jx, jy, Math.hypot(jx, jy) > 0.02);
  },
  getInputs: () => readInputs(),
  resetOrbit,
};
window.__riptide = api;

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = (now - last) / 1000;
  const dt = clamp(rawDt, 0.001, 0.05);
  last = now;
  elapsed += dt;
  // Unclamped frame time drives the graphics tier: sustained slow frames step Auto
  // down (and adaptive tiers lower the render scale); comfortable ones step back up.
  quality.tick(rawDt);

  // Live cycle first, so the smoothed weather and sky below pick up its new targets.
  climate.update(dt, {
    sun: (v) => { showSun(v); sky.setSunControl(v); },
    weather: (mode) => { applyWeather(mode, { announce: true }); syncLive(); },
  });
  weather.update(dt);
  // The ship carries on under the surface (drifting on the swell) but ignores the helm
  // while the player is away diving; the camera blends back to her on exit.
  const sailing = readInputs();
  ship.update(dt, ocean.time, state.seaState, elapsed, {
    input: dive.active ? { throttle: 0, steer: 0 } : sailing,
    wind: weather.wind,
    ripple,
    spray,
    keepOffshore: (s) => keepShipOffshore(islands, s),
  });
  updateHelm();
  // Keep the live ripple window centred on the ship so it can sail anywhere.
  ripple.recenter(ship.baseX, ship.baseZ);
  updateCamera(dt);
  // View culling: rebuild the camera's view volume once and let every registered part
  // of the world wake if it is on screen or go to pending (hidden, not simulated) if not.
  view.update(camera);
  renderer.getDrawingBufferSize(_bufSize);
  underwater.update(dt, ocean.time, _bufSize.y);
  lens.setRain(weather.rain);
  lens.update(dt, ocean.time);
  audio.setUnderwater(underwater.immersion);
  audio.setRain(weather.rain, weather.wind, weather.storm, state.seaState);
  lightning.update(dt, camera, weather.lightning);
  sky.setWeather(weather);
  sky.setFlash(lightning.flash, lightning.flashDir, lightning.flashColor);
  rain.update(dt, camera, weather, ripple, { x: ship.baseX, z: ship.baseZ, r: 5.6 }, lightning.flash, lightning.flashColor);
  // Keep the sun's shadow box centred on the ship wherever she sails.
  sky.setKeyTarget(ship.baseX, ship.heave + 2.2, ship.baseZ);
  sky.update(elapsed, camera, dt);
  // Lanterns and deck lamps come up as the sun goes down (see Ship.setNight).
  ship.setNight(sky.night);
  // Landfall lamps and the lighthouse beams follow the night too (see landmarks.js).
  landmarks.update(ocean.time, sky.night, fog.density);
  // Island surface: swash runs up the beaches on the sea state, shallows catch sunlit
  // caustics, and rain / sun / sky drive the wet sheen (see shaders/island.js).
  tickIslands(islands, ocean.time, ocean.uniforms.uGain.value, sky.sunDir, sky.sunColor, sky.dark, sky.horizon, weather.rain, lightning.flash);
  ripple.update(dt);
  spray.setWind(Math.cos(BASE_WIND_ANGLE) * weather.wind, Math.sin(BASE_WIND_ANGLE) * weather.wind);
  spray.setFlash(lightning.flash);
  spray.setShip(ship);
  spray.update(dt, (x, z) => ocean.heightAt(x, z));
  scene.background.copy(sky.horizon).multiplyScalar(0.82 + lightning.flash * 0.25);
  // V wake streaming off the stern quarters while she makes way forward.
  ocean.setWake(ship.baseX, ship.baseZ, -Math.sin(ship.yaw), -Math.cos(ship.yaw), ship.wakeStrength, dt);
  // The dolphin pod follows the ship's slots and the live swell height.
  dolphins.update(dt);
  // Logbook landfalls, bottle pickups and the helm heading for whatever is nearest to find.
  voyage.update(dt, elapsed);
  ocean.update(dt, camera, sky, state.seaState, reflectHidden, weather, lightning);
  seabed.update(ocean.time, sky, camera, ocean.uniforms.uUnder.value);
  kelp.update(dt, ocean.time, sky, camera, ocean.uniforms.uGain.value, ocean.uniforms.uUnder.value);
  reef.update(dt, ocean.time, sky, camera, ocean.uniforms.uUnder.value, _bufSize.y);
  seaLife.update(dt, ocean.time, sky, camera, ocean.uniforms.uUnder.value);

  // Scene, sun shafts and, while water is on the glass, the water-on-lens composite.
  // Above the surface the sea fog volume takes the frame instead: the world is drawn
  // once into its target and composited back through the marched mist.
  const underNow = ocean.uniforms.uUnder.value;
  const windX = Math.cos(BASE_WIND_ANGLE) * weather.wind, windZ = Math.sin(BASE_WIND_ANGLE) * weather.wind;
  fog.update(dt, camera, sky, weather, windX, windZ, underNow);
  if (fog.shouldRender(lens, underNow)) {
    fog.setFrame(camera, elapsed);
    fog.render(renderer, scene, camera);
    // Rain drops still land on the glass in front of the fogged picture.
    lens.renderOnTop(renderer);
  } else {
    lens.renderFrame(renderer, scene, camera);
  }

  frameCount++;
  api.frameCount = frameCount;
  if (!api.ready && frameCount >= 2) {
    api.ready = true;
    loader.classList.add('done');
  }
}
requestAnimationFrame(frame);

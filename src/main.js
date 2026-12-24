import './style.css';
import * as THREE from 'three';
import { clamp, damp, smoothstep } from './math.js';
import { Sky } from './sky.js';
import { RippleField } from './ripples.js';
import { Ocean } from './ocean.js';
import { createSeabed } from './seabed.js';
import { Ship } from './ship.js';
import { Spray } from './spray.js';
import { Weather, WEATHER_PRESETS, WEATHER_MODES } from './weather.js';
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
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance', stencil: false });
} catch (err) {
  fatal('WebGL 2 could not start in this browser. Enable hardware acceleration or try a current desktop browser.');
  throw err;
}
const MAX_DPR = 1.5;
let dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.autoClear = true;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#12334c');
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.15, 60000);

const sky = new Sky(scene);
const ripple = new RippleField(0, -2);
const ocean = new Ocean(renderer, scene, ripple);
const seabed = createSeabed(scene);
const ship = new Ship(scene, ocean);
const spray = new Spray(scene);
const weather = new Weather('clear');
const audio = new WeatherAudio();
const lightning = new Lightning(scene, audio);
const rain = new Rain(scene);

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

  const fov = deckFov() + (ORBIT_FOV - deckFov()) * blend;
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
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']);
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
  notify('Gave the water a shove — watch the rings roll outward.', 1900);
}

// ---------------- Pointer controls ----------------
const pointers = new Map();
let drag = null;
let pinch = null;
let lastStirTime = 0;
let lastStirRing = 0;

function stirAt(clientX, clientY) {
  const now = performance.now();
  if (now - lastStirTime < 45) return;
  lastStirTime = now;
  const p = waterPointFromClient(clientX, clientY);
  if (!p.ok) return;
  ripple.impulse(p.x, p.z, -(0.085 + Math.random() * 0.05), 1.15 + Math.random() * 0.35);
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
    // Near zero zoom the drag looks around from the deck; zoomed out it orbits the ship.
    const orbiting = orbit.targetDist > 0.25 || orbit.dist > 0.25;
    drag = {
      id: e.pointerId, lastX: e.clientX, lastY: e.clientY, sx: e.clientX, sy: e.clientY,
      moved: false, mode: e.shiftKey ? 'stir' : orbiting ? 'orbit' : 'deck', type: e.pointerType,
    };
    pinch = null;
    if (drag.mode === 'stir') { canvas.classList.add('stirring'); stirAt(e.clientX, e.clientY); }
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    pinch = { dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y), target: orbit.targetDist };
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
  if (drag.mode === 'deck') {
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

  if (MOVE_KEYS.has(e.code) && !(e.shiftKey && e.code === 'KeyS')) {
    e.preventDefault();
    if (!e.repeat) pressed.add(e.code);
    return;
  }
  if (e.repeat) return;
  if (e.code === 'KeyH') { toggleUI(); return; }
  if (e.code === 'KeyR') { resetOrbit(); notify('View recentred.', 1200); return; }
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

const sunInput = $('sun'), seaInput = $('sea'), clarityInput = $('clarity');
function onSun() {
  const v = parseFloat(sunInput.value);
  sky.setSunControl(v);
  $('sun-out').textContent = `${Math.round(4 + v * 38)}°`;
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
sunInput.addEventListener('input', onSun);
seaInput.addEventListener('input', onSea);
clarityInput.addEventListener('input', onClarity);

// ---------------- Weather + sound ----------------
const weatherBtns = new Map([...document.querySelectorAll('.seg-btn')].map((b) => [b.dataset.weather, b]));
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

function setWeather(mode, { immediate = false, announce = true } = {}) {
  if (!WEATHER_PRESETS[mode]) return false;
  audio.unlock();
  const changed = weather.set(mode, immediate);
  state.weather = weather.mode;
  applyWeatherUI(weather.mode);
  if (changed && announce) notify(WEATHER_NOTES[weather.mode], 2600);
  return true;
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

// ---------------- Sizing ----------------
const _bufSize = new THREE.Vector2();
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
  camera.updateProjectionMatrix();
  ocean.setReflectionSize(768, clamp(Math.round(768 / camera.aspect), 320, 1024));
  renderer.getDrawingBufferSize(_bufSize);
  spray.setViewport(_bufSize.y, camera.fov);
}
window.addEventListener('resize', resize);

// ---------------- Initial state ----------------
onSun(); onSea(); onClarity(); resize();
applyWeatherUI(weather.mode);
setSound(true, { unlock: false });
setJoystick(0, 0, false);
updateCamera(1 / 60);

// ---------------- Main loop ----------------
let last = performance.now();
let elapsed = 0;
let frameCount = 0;

const api = {
  ready: false, frameCount: 0, renderer, scene, camera, sky, ocean, ripple, ship, seabed, spray, orbit, deckLook, state,
  weather, rain, lightning, audio,
  churn,
  setWeather, triggerLightning, setSound,
  getWeather: () => ({
    mode: weather.mode, label: weather.label, target: { ...weather.target },
    rain: weather.rain, storm: weather.storm, overcast: weather.overcast,
    dark: weather.dark, lightning: weather.lightning, flash: lightning.flash, auto: lightning.active,
  }),
  getSun: () => sky.sunControl,
  setSun: (v) => { sunInput.value = String(v); onSun(); sky.setSunControl(v, true); },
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
  const dt = clamp((now - last) / 1000, 0.001, 0.05);
  last = now;
  elapsed += dt;

  weather.update(dt);
  ship.update(dt, ocean.time, state.seaState, elapsed, {
    input: readInputs(),
    wind: weather.wind,
    ripple,
    spray,
  });
  // Keep the live ripple window centred on the ship so it can sail anywhere.
  ripple.recenter(ship.baseX, ship.baseZ);
  updateCamera(dt);
  audio.setRain(weather.rain, weather.wind, weather.storm);
  lightning.update(dt, camera, weather.lightning);
  sky.setWeather(weather);
  sky.setFlash(lightning.flash, lightning.flashDir, lightning.flashColor);
  rain.update(dt, camera, weather, ripple, { x: ship.baseX, z: ship.baseZ, r: 5.6 }, lightning.flash, lightning.flashColor);
  sky.update(elapsed, camera, dt);
  ripple.update(dt);
  spray.update(dt, (x, z) => ocean.heightAt(x, z));
  scene.background.copy(sky.horizon).multiplyScalar(0.82 + lightning.flash * 0.25);
  // V wake streaming off the stern quarters while she makes way forward.
  ocean.setWake(ship.baseX, ship.baseZ, -Math.sin(ship.yaw), -Math.cos(ship.yaw), ship.wakeStrength, dt);
  ocean.update(dt, camera, sky, state.seaState, [rain.lines, lightning.mesh], weather, lightning);
  seabed.update(ocean.time, sky, camera);

  renderer.setRenderTarget(null);
  renderer.clear();
  renderer.render(scene, camera);

  frameCount++;
  api.frameCount = frameCount;
  if (!api.ready && frameCount >= 2) {
    api.ready = true;
    loader.classList.add('done');
  }
}
requestAnimationFrame(frame);

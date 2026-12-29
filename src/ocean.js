/** Ocean renderer: polar mesh, ripple texture, planar reflection and impact rings. */
import * as THREE from 'three';
import { OCEAN_VERT, OCEAN_FRAG } from './shaders/ocean.js';
import { ambientHeight, seaAmplitude } from './waves.js';
import { RIPPLE_SCALE } from './ripples.js';
import { SURFACE_Y } from './underwater/light.js';

const MAX_RINGS = 10;
// Whitewater patches thrown off the bow and flanks: xy = world position, z = birth
// time, w = strength. They spread, drift with the swell and dissolve into lace.
const MAX_FOAM = 14;
// Ship wake trail: the live hull pose plus up to WAKE_POINTS-1 frozen poses dropped along
// her track, so the V wake bends round a turn and straightens out again on a new course.
const WAKE_POINTS = 18;
const WAKE_DS = 1.8;

// The sea has no rim inside sight: the disc reaches 45 km from the camera (well past the
// horizon at any camera height) with the rings graded from centimetres underfoot to the
// distant swell, and the far sea melts into the horizon haze.
const OCEAN_RADIUS = 45000;
// The sea is one polar surface, but it is handed to the renderer as a set of pieces:
//
//   - one fan for the nearest rings (out to about 53 m), which always surrounds the camera;
//   - two outer bands, each cut into angular wedges. Every wedge has its own tight bounding
//     sphere, so the renderer's per-object frustum test throws away the wedges lying behind
//     the camera or well outside the view: only the water on screen is drawn.
//
// All pieces sample the same vertex function of world position, so shared edges line up
// exactly and the sea is seamless. The ring radii, sectors and wave shape are unchanged.
const OCEAN_RINGS = 320;
const OCEAN_SECTORS = 320;
const OCEAN_FALLOFF = 13.5;
const NEAR_RINGS = 160;       // rings 1..160: the inner fan
const FAR_BAND_RINGS = 80;    // rings 161..240 and 241..320: the two culled bands
const WEDGE_SECTORS = 20;     // 20 sectors (22.5°) per wedge, 16 wedges per band

function ringRadius(i, rings, radius, falloff) {
  return radius * (Math.exp(falloff * (i / rings)) - 1) / (Math.exp(falloff) - 1);
}

/** One piece of the sea: rings r0..r1 (r0 = 1 includes the centre fan) and sectors j0 .. j0+jCount-1. */
function buildPolarChunk(rings, sectors, radius, falloff, r0, r1, j0, jCount) {
  const fan = r0 === 1;
  const firstRing = fan ? 1 : r0 - 1;          // the outer pieces hang their first quad row on the ring behind
  const ringCount = r1 - firstRing + 1;
  const cols = jCount + 1;                     // jCount + 1 columns so the last sector has its far edge
  const positions = new Float32Array(((fan ? 1 : 0) + ringCount * cols) * 3);
  let p = 0;
  if (fan) p = 3;                              // vertex 0 is the centre
  for (let i = firstRing; i <= r1; i++) {
    const r = ringRadius(i, rings, radius, falloff);
    for (let k = 0; k <= jCount; k++) {
      const a = (((j0 + k) % sectors) / sectors) * Math.PI * 2;
      positions[p++] = Math.cos(a) * r;
      positions[p++] = 0;
      positions[p++] = Math.sin(a) * r;
    }
  }
  const base = fan ? 1 : 0;
  const v = (i, k) => base + (i - firstRing) * cols + k;
  const indices = [];
  if (fan) for (let k = 0; k < jCount; k++) indices.push(0, v(1, k + 1), v(1, k));
  for (let i = Math.max(2, r0); i <= r1; i++) {
    for (let k = 0; k < jCount; k++) {
      const a = v(i - 1, k), b = v(i - 1, k + 1), c = v(i, k), d = v(i, k + 1);
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  // A tight world-space sphere around this piece drives the view culling. The fan holds the
  // centre vertex, so its sphere encloses the camera and it is never culled.
  geo.computeBoundingSphere();
  return geo;
}

/** Every piece of the sea: the inner fan first, then the wedges of each outer band. */
function buildPolarChunks() {
  const pieces = [{ r0: 1, r1: NEAR_RINGS, j0: 0, jCount: OCEAN_SECTORS }];
  for (let r0 = NEAR_RINGS + 1; r0 <= OCEAN_RINGS; r0 += FAR_BAND_RINGS) {
    const r1 = Math.min(OCEAN_RINGS, r0 + FAR_BAND_RINGS - 1);
    for (let j0 = 0; j0 < OCEAN_SECTORS; j0 += WEDGE_SECTORS) {
      pieces.push({ r0, r1, j0, jCount: WEDGE_SECTORS });
    }
  }
  return pieces.map((s) => {
    const geo = buildPolarChunk(OCEAN_RINGS, OCEAN_SECTORS, OCEAN_RADIUS, OCEAN_FALLOFF, s.r0, s.r1, s.j0, s.jCount);
    return { geo, fan: s.r0 === 1 };
  });
}

const BIAS = new THREE.Matrix4().set(
  0.5, 0, 0, 0.5,
  0, 0.5, 0, 0.5,
  0, 0, 0.5, 0.5,
  0, 0, 0, 1
);

export class Ocean {
  constructor(renderer, scene, ripple, options = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.ripple = ripple;
    this.time = 0;

    this.uniforms = {
      uTime: { value: 0 },
      uGain: { value: 1 },
      uCamPos: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3(0, 0.4, -1).normalize() },
      uSunColor: { value: new THREE.Color('#ffe3bd') },
      uSunIntensity: { value: 8.5 },
      uZenith: { value: new THREE.Color('#0d54a8') },
      uHorizon: { value: new THREE.Color('#b6dbef') },
      uDeepColor: { value: new THREE.Color('#04294f') },
      uShallowColor: { value: new THREE.Color('#0b7fa6') },
      uFoamColor: { value: new THREE.Color('#f2f7fb') },
      uReflectivity: { value: 0.88 },
      uClarity: { value: 0.58 },
      uNight: { value: 0 },
      uFoamAmount: { value: 1.0 },
      uStorm: { value: 0 },
      uRain: { value: 0 },
      uFlash: { value: 0 },
      uFlashDir: { value: new THREE.Vector3(0, 0.35, -1).normalize() },
      uFlashColor: { value: new THREE.Color('#d5e3ff') },
      uReflection: { value: null },
      uReflectMatrix: { value: new THREE.Matrix4() },
      uRipple: { value: ripple.texture },
      uRippleCenter: { value: new THREE.Vector2(ripple.centerX, ripple.centerZ) },
      uRippleSize: { value: ripple.size },
      uRippleScale: { value: RIPPLE_SCALE },
      uRings: { value: Array.from({ length: MAX_RINGS }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uFoamP: { value: Array.from({ length: MAX_FOAM }, () => new THREE.Vector4(0, 0, 0, 0)) },
      // Ship's V wake: xy = ship position, z = wake strength (0 when not making way),
      // uWakeDir = unit forward direction of the hull in world xz.
      uWake: { value: new THREE.Vector4(0, 0, 0, 0) },
      uWakeDir: { value: new THREE.Vector2(0, -1) },
      // Track poses, newest first: xy = hull position, zw = unit forward direction.
      uTrailPos: { value: Array.from({ length: WAKE_POINTS }, () => new THREE.Vector4(0, 0, 0, 0)) },
      uTrailN: { value: 0 },
      // 0 above water .. 1 below: switches the surface shader to its underside branch.
      uUnder: { value: 0 },
      // Blue Hour water-column light (underwater/light.js): sparse-peak swell, caustic web
      // inside the light, mean surface height the rays and the underside are measured from.
      uPattern: { value: 0 },
      uCausticMode: { value: 0 },
      uSurfaceY: { value: SURFACE_Y },
    };
    this.wakeTrail = [];
    this._wakeFrozen = null;

    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
    });
    // The sea disc in view-cullable pieces; they all follow the camera together.
    // `mesh` keeps the historical single-mesh handle and is the outermost piece, so its
    // geometry still carries the full 45 km rim (and its position tracks the camera).
    this.meshes = buildPolarChunks().map(({ geo, fan }) => {
      const m = new THREE.Mesh(geo, this.material);
      m.frustumCulled = !fan;                   // the inner fan surrounds the camera: always in view
      m.renderOrder = 20;                       // draw after seafloor, objects and particles
      m.name = fan ? 'ocean' : 'ocean-wedge';
      scene.add(m);
      return m;
    });
    this.mesh = this.meshes[this.meshes.length - 1];

    // ---- Planar reflection resources ----
    this.reflectTarget = new THREE.WebGLRenderTarget(768, 432, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.HalfFloatType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.reflectTarget.texture.colorSpace = THREE.NoColorSpace;
    this.reflectCamera = new THREE.PerspectiveCamera();
    this.reflectPlane = new THREE.Plane();
    this._normal = new THREE.Vector3(0, 1, 0);
    this._origin = new THREE.Vector3(0, 0, 0);
    this._camPos = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._look = new THREE.Vector3();
    this._planeVec = new THREE.Vector4();
    this._clipVec = new THREE.Vector4();
    this._q = new THREE.Vector4();
    this.uniforms.uReflection.value = this.reflectTarget.texture;

    this.ringCursor = 0;
    this.rings = [];
    this.foamCursor = 0;
    this.foamPatches = [];
  }

  setReflectionSize(width, height) {
    this.reflectTarget.setSize(Math.max(64, Math.round(width)), Math.max(64, Math.round(height)));
  }

  /** Register a foam ring. `when` is simulation time, not wall-clock time. */
  addRing(x, z, strength = 1, when = this.time) {
    const slot = this.ringCursor % MAX_RINGS;
    this.ringCursor++;
    const target = this.rings[slot];
    if (target) target.set(x, z, when, strength);
    else this.rings[slot] = new THREE.Vector4(x, z, when, strength);
  }

  clearRings() {
    this.rings.length = 0;
    this.ringCursor = 0;
    for (const r of this.uniforms.uRings.value) r.set(0, 0, 0, 0);
  }

  heightAt(x, z) {
    return ambientHeight(x, z, this.time, this._seaState ?? 1) + this.ripple.heightAt(x, z);
  }

  /**
   * Place the ship's V-shaped wake: hull position, unit forward direction and strength 0..1.
   * Pass dt to advance the track the wake is drawn along (frozen hull poses every WAKE_DS m).
   */
  setWake(x, z, fx, fz, strength, dt = 0) {
    const trail = this.wakeTrail;
    if (strength > 0.02) {
      const f = this._wakeFrozen;
      if (!f) {
        this._wakeFrozen = { x, z, fx, fz };
      } else if (Math.hypot(x - f.x, z - f.z) >= WAKE_DS) {
        // Freeze the hull pose she has just left behind; it joins the track the V is laid along.
        trail.unshift(f);
        if (trail.length > WAKE_POINTS - 1) trail.pop();
        this._wakeFrozen = { x, z, fx, fz };
      }
    } else {
      // At rest (or nearly) the wake fades: drop the track so a fresh start begins as a plain V.
      if (trail.length) trail.length = 0;
      if (this._wakeFrozen) this._wakeFrozen = null;
    }

    const pts = this.uniforms.uTrailPos.value;
    let n = 0;
    if (this._wakeFrozen) {
      pts[0].set(x, z, fx, fz);                    // the live hull pose heads the track
      n = 1;
      for (let i = 0; i < trail.length && n < WAKE_POINTS; i++, n++) {
        const e = trail[i];
        pts[n].set(e.x, e.z, e.fx, e.fz);
      }
    }
    for (let i = n; i < WAKE_POINTS; i++) pts[i].set(0, 0, 0, 0);
    this.uniforms.uTrailN.value = n;
    this.uniforms.uWake.value.set(x, z, strength, n > 0 ? 1 : 0);
    this.uniforms.uWakeDir.value.set(fx, fz);
  }

  /** Register a whitewater foam patch (bow wash, hull burst). `when` is simulation time. */
  addFoam(x, z, strength = 1, when = this.time) {
    const slot = this.foamCursor % MAX_FOAM;
    this.foamCursor++;
    const target = this.foamPatches[slot];
    if (target) target.set(x, z, when, strength);
    else this.foamPatches[slot] = new THREE.Vector4(x, z, when, strength);
  }

  clearFoam() {
    this.foamPatches.length = 0;
    this.foamCursor = 0;
    for (const f of this.uniforms.uFoamP.value) f.set(0, 0, 0, 0);
  }

  updateRings() {
    const arr = this.uniforms.uRings.value;
    const fa = this.uniforms.uFoamP.value;
    for (let i = 0; i < MAX_FOAM; i++) {
      const source = this.foamPatches[i];
      if (source) fa[i].copy(source); else fa[i].set(0, 0, 0, 0);
    }
    for (let i = 0; i < MAX_RINGS; i++) {
      const source = this.rings[i];
      if (source) arr[i].copy(source); else arr[i].set(0, 0, 0, 0);
    }
  }

  renderReflection(camera, hidden = []) {
    const rc = this.reflectCamera;
    camera.updateMatrixWorld(true);
    this._camPos.setFromMatrixPosition(camera.matrixWorld);
    this._fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this._up.set(0, 1, 0).applyQuaternion(camera.quaternion);

    rc.position.set(this._camPos.x, -this._camPos.y, this._camPos.z);
    this._look.copy(this._camPos).add(this._fwd);
    this._look.y = -this._look.y;
    this._up.y = -this._up.y;
    rc.up.copy(this._up);
    rc.lookAt(this._look);
    rc.near = camera.near;
    rc.far = camera.far;
    rc.fov = camera.fov;
    rc.aspect = camera.aspect;
    rc.updateProjectionMatrix();
    rc.updateMatrixWorld(true);
    rc.matrixWorldInverse.copy(rc.matrixWorld).invert();

    // Oblique near plane at y = 0 (Lengyel), so nothing below the sea reflects.
    this.reflectPlane.setFromNormalAndCoplanarPoint(this._normal, this._origin);
    this.reflectPlane.applyMatrix4(rc.matrixWorldInverse);
    const p = rc.projectionMatrix.elements;
    const nx = this.reflectPlane.normal.x, ny = this.reflectPlane.normal.y;
    const nz = this.reflectPlane.normal.z, c = this.reflectPlane.constant;
    this._q.set(
      (Math.sign(nx) + p[8]) / p[0],
      (Math.sign(ny) + p[9]) / p[5],
      -1,
      (1 + p[10]) / p[14]
    );
    const dot = nx * this._q.x + ny * this._q.y + nz * this._q.z + c * this._q.w;
    const s = 2 / (Math.abs(dot) < 1e-6 ? 1e-6 : dot);
    p[2] = nx * s;
    p[6] = ny * s;
    p[10] = nz * s + 1 - 0.002;
    p[14] = c * s;

    this.uniforms.uReflectMatrix.value.copy(BIAS).multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);

    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const visibility = hidden.map((o) => o.visible);
    for (const o of hidden) o.visible = false;

    // The mirror copy of the sky is only seen through rippled water, so its cloud deck
    // is marched with half the steps: the same banks, about half the cost of the pass.
    const skyU = this._sky && this._sky.uniforms;
    const skySteps = skyU ? skyU.uCloudSteps.value : 0;
    if (skyU) skyU.uCloudSteps.value = Math.max(24, Math.round(skySteps * 0.5));

    renderer.setRenderTarget(this.reflectTarget);
    renderer.autoClear = true;
    renderer.clear();
    renderer.render(this.scene, rc);

    if (skyU) skyU.uCloudSteps.value = skySteps;
    hidden.forEach((o, i) => { o.visible = visibility[i]; });
    renderer.setRenderTarget(previousTarget);
    renderer.autoClear = previousAutoClear;
  }

  update(dt, camera, sky, seaState, hiddenForReflection = [], weather = null, lightning = null) {
    this.time += dt;
    this._seaState = seaState;
    this._sky = sky;
    const u = this.uniforms;
    u.uTime.value = this.time;
    u.uGain.value = seaAmplitude(seaState);
    u.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    // Key light for the glitter: the sun by day, the moon once night falls (sky.key*),
    // with the old sun fields as the fallback.
    u.uSunDir.value.copy(sky.keyDir || sky.sunDir);
    u.uSunColor.value.copy(sky.keyColor || sky.sunColor);
    u.uSunIntensity.value = sky.keySpec != null ? sky.keySpec : sky.specIntensity;
    u.uZenith.value.copy(sky.zenith);
    u.uHorizon.value.copy(sky.horizon);
    u.uNight.value = sky.night || 0;
    u.uStorm.value = weather ? weather.dark : 0;
    u.uRain.value = weather ? weather.rain : 0;
    u.uFlash.value = lightning ? lightning.flash : 0;
    u.uFlashDir.value.copy(lightning ? lightning.flashDir : sky.flashDir);
    u.uFlashColor.value.copy(sky.flashColor);
    u.uRipple.value = this.ripple.texture;
    // The ripple window and the polar mesh both travel with the ship/camera, so the
    // sea keeps its detail anywhere on the open map.
    u.uRippleCenter.value.set(this.ripple.centerX, this.ripple.centerZ);
    for (const m of this.meshes) m.position.set(camera.position.x, 0, camera.position.z);
    this.updateRings();

    // Hide foam rings whose lifetime is over before reflecting/rendering.
    const un = u.uRings.value;
    for (let i = 0; i < MAX_RINGS; i++) {
      if (un[i].w > 0 && this.time - un[i].z > 3.2) un[i].w = 0;
    }
    const fn = u.uFoamP.value;
    for (let i = 0; i < MAX_FOAM; i++) {
      if (fn[i].w > 0 && this.time - fn[i].z > 4.8) fn[i].w = 0;
    }

    // Below the surface the planar reflection is invisible (the underside branch draws
    // the sky through Snell's window instead), so skip that extra scene pass.
    if (u.uUnder.value < 0.5) this.renderReflection(camera, [...this.meshes, ...hiddenForReflection]);
  }
}

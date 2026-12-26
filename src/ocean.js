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
function buildPolarGeometry(rings = 320, sectors = 320, radius = OCEAN_RADIUS, falloff = 13.5) {
  const positions = new Float32Array((1 + rings * sectors) * 3);
  const indices = [];
  const e = Math.exp(falloff) - 1;
  let p = 3;
  for (let i = 1; i <= rings; i++) {
    const u = i / rings;
    const r = radius * (Math.exp(falloff * u) - 1) / e;
    for (let j = 0; j < sectors; j++) {
      const a = (j / sectors) * Math.PI * 2;
      positions[p++] = Math.cos(a) * r;
      positions[p++] = 0;
      positions[p++] = Math.sin(a) * r;
    }
  }
  const v = (i, j) => 1 + (i - 1) * sectors + (j % sectors);
  for (let j = 0; j < sectors; j++) indices.push(0, v(1, j + 1), v(1, j));
  for (let i = 2; i <= rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = v(i - 1, j), b = v(i - 1, j + 1), c = v(i, j), d = v(i, j + 1);
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  return geo;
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
    this.mesh = new THREE.Mesh(buildPolarGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20; // draw after seafloor, objects and particles
    this.mesh.name = 'ocean';
    scene.add(this.mesh);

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

    renderer.setRenderTarget(this.reflectTarget);
    renderer.autoClear = true;
    renderer.clear();
    renderer.render(this.scene, rc);

    hidden.forEach((o, i) => { o.visible = visibility[i]; });
    renderer.setRenderTarget(previousTarget);
    renderer.autoClear = previousAutoClear;
  }

  update(dt, camera, sky, seaState, hiddenForReflection = [], weather = null, lightning = null) {
    this.time += dt;
    this._seaState = seaState;
    const u = this.uniforms;
    u.uTime.value = this.time;
    u.uGain.value = seaAmplitude(seaState);
    u.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    u.uSunDir.value.copy(sky.sunDir);
    u.uSunColor.value.copy(sky.sunColor);
    u.uSunIntensity.value = sky.specIntensity;
    u.uZenith.value.copy(sky.zenith);
    u.uHorizon.value.copy(sky.horizon);
    u.uStorm.value = weather ? weather.dark : 0;
    u.uRain.value = weather ? weather.rain : 0;
    u.uFlash.value = lightning ? lightning.flash : 0;
    u.uFlashDir.value.copy(lightning ? lightning.flashDir : sky.flashDir);
    u.uFlashColor.value.copy(sky.flashColor);
    u.uRipple.value = this.ripple.texture;
    // The ripple window and the polar mesh both travel with the ship/camera, so the
    // sea keeps its detail anywhere on the open map.
    u.uRippleCenter.value.set(this.ripple.centerX, this.ripple.centerZ);
    this.mesh.position.set(camera.position.x, 0, camera.position.z);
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
    if (u.uUnder.value < 0.5) this.renderReflection(camera, [this.mesh, ...hiddenForReflection]);
  }
}

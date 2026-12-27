/** Procedural sky, sun path, weather blending, lightning flash and matching lights. */
import * as THREE from 'three';
import { SKY_VERT, SKY_FRAG } from './shaders/sky.js';
import { clamp, damp, smoothstep } from './math.js';

const STORM_ZENITH = new THREE.Color('#151c27');
const STORM_HORIZON = new THREE.Color('#46515d');
const STORM_SUN = new THREE.Color('#a7b3c2');
const STORM_HEMI = new THREE.Color('#6f7f92');
const STORM_GROUND = new THREE.Color('#0b131c');
// Indirect light thrown back up by the sunlit sea surface and the warm sand of the
// islands: cool aqua when the sun is high, sandy gold when it sits low on the horizon.
const BOUNCE_COOL = new THREE.Color('#a6dbe4');
const BOUNCE_WARM = new THREE.Color('#e9b98a');

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.sunControl = 0.17;
    this.cloudCover = 0.56;
    this.rayStrength = 0.9;

    this.sunDir = new THREE.Vector3(0, 0.4, -1).normalize();
    this.sunColor = new THREE.Color('#ffe3bd');
    this.zenith = new THREE.Color('#1d66b8');
    this.horizon = new THREE.Color('#b6dbef');
    this.specIntensity = 8.5;
    this.elevation = 0.4;

    // Weather + lightning state, written by the app each frame.
    this.dark = 0;
    this.overcast = 0;
    this.flash = 0;
    this.flashDir = new THREE.Vector3(0, 0.35, -1).normalize();
    this.flashColor = new THREE.Color('#d5e3ff');

    // Clear-weather palette, recomputed whenever the sun moves.
    this.baseZenith = new THREE.Color();
    this.baseHorizon = new THREE.Color();
    this.baseSunColor = new THREE.Color();
    this.baseSpec = 8.5;
    this.baseSunIntensity = 2.8;
    this.baseHemiIntensity = 1.05;
    this.baseHemiSky = new THREE.Color();
    this.baseHemiGround = new THREE.Color();
    this.baseExposure = 1;
    this.baseRay = 0.9;

    this.uniforms = {
      uSunDir: { value: this.sunDir },
      uSunColor: { value: this.sunColor },
      uZenith: { value: this.zenith },
      uHorizon: { value: this.horizon },
      uTime: { value: 0 },
      uCloudCover: { value: this.cloudCover },
      uRayStrength: { value: this.rayStrength },
      uExposure: { value: 1.0 },
      uOvercast: { value: 0 },
      uDark: { value: 0 },
      uSunVis: { value: 1 },
      uFlash: { value: 0 },
      uFlashDir: { value: this.flashDir },
      uFlashColor: { value: this.flashColor },
      uUnderwater: { value: 0 },
      uUnderColor: { value: new THREE.Color('#07293f') },
    };

    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(9000, 48, 32),
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: this.uniforms,
        side: THREE.BackSide,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.mesh.renderOrder = -100;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.sunLight = new THREE.DirectionalLight(0xffe9cf, 2.8);
    this.sunLight.target.position.set(0, 0, -4);
    // Key-light shadows: a tight shadow box that follows the ship (setKeyTarget), so the
    // hull, spars and sails throw crisp shadows across the deck that swing with the sun.
    this.sunLight.castShadow = true;
    const sh = this.sunLight.shadow;
    sh.mapSize.set(2048, 2048);
    sh.camera.left = -18; sh.camera.right = 18;
    sh.camera.top = 18; sh.camera.bottom = -18;
    sh.camera.near = 70; sh.camera.far = 180;
    sh.bias = -0.0006;
    sh.normalBias = 0.045;
    sh.camera.updateProjectionMatrix();
    scene.add(this.sunLight, this.sunLight.target);
    this.hemi = new THREE.HemisphereLight(0xb9dcf6, 0x214254, 1.05);
    scene.add(this.hemi);

    // Bounce (indirect) light: the brightest things in the scene are below everything
    // else — the sunlit sea and the island sand — so they throw light back up onto the
    // hull's night side, the undersides of sails and yards, island overhangs and reef.
    // One shadowless directional light from beneath stands in for that bounce; see
    // _applyWeather for how its warmth and strength follow the sun.
    this.bounceLight = new THREE.DirectionalLight(0xa6dbe4, 0);
    this.bounceLight.target.position.set(0, 0, 0);
    scene.add(this.bounceLight, this.bounceLight.target);

    // Cold, shadowless light that only switches on for lightning flashes.
    this.flashLight = new THREE.DirectionalLight(0xd5e3ff, 0);
    this.flashLight.target.position.set(0, 0, -4);
    scene.add(this.flashLight, this.flashLight.target);

    this._targetAz = -0.06;
    this.setSunControl(this.sunControl, true);
  }

  setSunControl(value, immediate = false) {
    this.sunControl = clamp(value, 0, 1);
    // 4° .. 42°: the low end keeps the disc inside the default framing.
    const el = THREE.MathUtils.degToRad(4 + this.sunControl * 38);
    if (immediate) {
      this.elevation = el;
      this._applySun();
    } else {
      this._targetElevation = el;
    }
  }

  /** Weather blend (0..1 style values) from the Weather state machine. */
  setWeather(weather) {
    this.dark = weather.dark;
    this.overcast = clamp(weather.overcast, 0, 1);
  }

  /** Centre the sun's shadow box on the ship so her shadows stay crisp wherever she sails. */
  setKeyTarget(x, y, z) {
    this.sunLight.target.position.set(x, y, z);
    this.sunLight.target.updateMatrixWorld();
  }

  /** Shadow map resolution chosen by the graphics tier (follows quality.preset.shadow). */
  setShadowQuality(size) {
    const sh = this.sunLight.shadow;
    if (!(size > 0) || sh.mapSize.x === size) return;
    sh.mapSize.set(size, size);
    // Force three to allocate the new map at the new resolution on the next shadow pass.
    if (sh.map) { sh.map.dispose(); sh.map = null; }
  }

  /** Underwater blend (0 above water .. 1 below) and the haze colour the dome fades to. */
  setUnderwater(k, color = null) {
    this.uniforms.uUnderwater.value = clamp(k, 0, 1);
    if (color) this.uniforms.uUnderColor.value.copy(color);
  }

  /** Current lightning flash envelope + direction/colour (sky-space). */
  setFlash(flash, dir, color) {
    this.flash = Math.max(0, flash);
    if (dir) this.flashDir.copy(dir);
    if (color) this.flashColor.copy(color);
  }

  _applySun() {
    const el = this.elevation;
    const az = this._targetAz;
    const ce = Math.cos(el);
    this.sunDir.set(Math.sin(az) * ce, Math.sin(el), -Math.cos(az) * ce).normalize();

    const h = clamp((el - 0.07) / 0.66, 0, 1); // 4deg .. 42deg
    const high = smoothstep(0.08, 0.62, h);
    const golden = 1 - smoothstep(0.02, 0.42, h);

    this.baseZenith.copy(new THREE.Color('#1a5c9e')).lerp(new THREE.Color('#0a4fa6'), high);
    this.baseHorizon.copy(new THREE.Color('#f4b27c')).lerp(new THREE.Color('#9fd2f0'), smoothstep(0.0, 0.40, h));
    this.baseHorizon.lerp(new THREE.Color('#8fc4e4'), this.cloudCover * 0.18);
    this.baseSunColor.copy(new THREE.Color('#ffb066')).lerp(new THREE.Color('#fff4e0'), smoothstep(0.0, 0.5, h));
    this.baseSpec = 5.2 + high * 4.6;
    this.baseExposure = 0.95 + high * 0.10 - golden * 0.04;
    this.baseRay = this.rayStrength * (0.75 + golden * 0.35);
    this.baseSunIntensity = 1.9 + high * 1.15;
    this.baseHemiIntensity = 1.0 + high * 0.3;
    this.baseHemiSky.copy(this.baseHorizon).lerp(new THREE.Color('#8cc4f2'), 0.6);
    this.baseHemiGround.copy(new THREE.Color('#16465f'));

    this._applyWeather();
  }

  _applyWeather() {
    const dark = clamp(this.dark, 0, 1);
    const overcast = clamp(this.overcast, 0, 1);
    const u = this.uniforms;

    // Sky palette slides from clear blue to a heavy slate deck.
    this.zenith.copy(this.baseZenith).lerp(STORM_ZENITH, dark * 0.96);
    this.horizon.copy(this.baseHorizon).lerp(STORM_HORIZON, dark * 0.95);
    this.sunColor.copy(this.baseSunColor).lerp(STORM_SUN, dark * 0.92);
    this.specIntensity = this.baseSpec * (1 - dark * 0.88);

    const cover = clamp(this.cloudCover + (1 - this.cloudCover) * overcast, 0, 1);
    u.uCloudCover.value = cover;
    u.uOvercast.value = overcast;
    u.uDark.value = dark;
    u.uRayStrength.value = this.baseRay * Math.max(0, 1 - dark * 1.15);
    u.uExposure.value = this.baseExposure * (1 - dark * 0.14);
    u.uSunVis.value = 1 - smoothstep(0.04, 0.62, dark);
    u.uFlash.value = this.flash;
    u.uFlashColor.value.copy(this.flashColor);
    u.uSunDir.value = this.sunDir;
    u.uSunColor.value = this.sunColor;
    u.uZenith.value = this.zenith;
    u.uHorizon.value = this.horizon;

    // Scene lights: dim and cool in gloom, then blown out for an instant by a flash.
    this.sunLight.color.copy(this.sunColor);
    this.sunLight.intensity = this.baseSunIntensity * (1 - dark * 0.78);
    // Shadow contrast softens as cloud closes over the sun.
    this.sunLight.shadow.intensity = 1 - dark * 0.72;
    this.hemi.color.copy(this.baseHemiSky).lerp(STORM_HEMI, dark * 0.8);
    this.hemi.groundColor.copy(this.baseHemiGround).lerp(STORM_GROUND, dark * 0.8);
    this.hemi.intensity = this.baseHemiIntensity * (1 - dark * 0.22) + this.flash * 2.4;

    // Bounce light: strongest with the sun well up, warming to sand gold as it drops,
    // gone when the sun is on the horizon or the sky is black with cloud, and blown up
    // for an instant by lightning. It arrives from beneath, tilted toward the sun's side.
    const sunUp = clamp((this.sunDir.y - 0.06) / 0.56, 0, 1);   // 0 near the horizon .. 1 at 42°
    // Ramp quickly off the horizon so golden hour over bright water still throws a warm
    // spill onto the hull and sails, then level off with the sun's own strength.
    const warmRamp = clamp(sunUp * 2.4, 0, 1);
    this.bounceLight.color.copy(BOUNCE_WARM).lerp(BOUNCE_COOL, sunUp);
    this.bounceLight.intensity = (0.45 + sunUp * 0.85) * warmRamp * (1 - dark * 0.88) * (1 - overcast * 0.28) + this.flash * 1.6;
    this.bounceLight.position.set(-this.sunDir.x * 24, -60, -this.sunDir.z * 24).add(this.bounceLight.target.position);
    this.flashLight.color.copy(this.flashColor);
    this.flashLight.intensity = this.flash * 13;
    this.flashLight.position.copy(this.flashDir).multiplyScalar(180).add(this.flashLight.target.position);
  }

  update(elapsed, camera, dt = 1 / 60) {
    if (this._targetElevation !== undefined) {
      this.elevation = damp(this.elevation, this._targetElevation, 3.2, dt);
      this._applySun();
    } else {
      this._applyWeather();
    }
    this.uniforms.uTime.value = elapsed;
    this.mesh.position.copy(camera.position);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(120).add(this.sunLight.target.position);
  }
}

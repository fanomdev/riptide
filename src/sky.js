/** Procedural sky, sun path, weather blending, lightning flash and matching lights. */
import * as THREE from 'three';
import { SKY_VERT, SKY_FRAG } from './shaders/sky.js';
import { createCloudNoiseTexture } from './cloudNoise.js';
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
// Night palette: the sun's warmth drains out of the dome, the sea and the sand go cold
// blue, and a slow moon takes over as the key light.
const NIGHT_ZENITH = new THREE.Color('#040817');
const NIGHT_HORIZON = new THREE.Color('#0f1930');
const EMBER = new THREE.Color('#c8573a');
const NIGHT_SUN = new THREE.Color('#3a1d1a');
const NIGHT_HEMI_SKY = new THREE.Color('#2b3f73');
const NIGHT_HEMI_GROUND = new THREE.Color('#060b14');
const MOON_COLOR = new THREE.Color('#cfd9ff');
const RAY_DAY = new THREE.Color(1, 1, 1);
const RAY_GOLD = new THREE.Color(1.75, 0.98, 0.42);
// The moon keeps to an arc of its own ahead of the starting view (azimuth 0 = ahead,
// negative = to port). It rises out of the sea while the sun sinks through sunset,
// hangs about 9° up through full night so it sits in the default chase framing, and
// slides back under the water at the same pace as the sun climbs back up — day only
// returns once the moon has set.
const MOON_AZ = -0.42;
const MOON_EL_LOW = -0.10;    // radians: under the horizon while there is daylight
const MOON_EL_HIGH = 0.155;   // radians: ~9° up at full night
const MOON_RISE_SUN_HI = 7;   // sun elevation (deg) where the moon starts to lift off the sea
const MOON_RISE_SUN_LO = -14; // sun elevation (deg) where it has reached its full height

// Cloud deck geometry and the CPU mirror of the shader's cloud field (see cloudDensity in
// shaders/sky.js). Each frame the mirror below marches the deck toward the sun to get the
// cloud transmittance there, so the sun disc, glow and shafts fade behind a cloud (uSunCloud)
// and the sea's glitter, the key light and the ambient dim with it.
const CLOUD_BASE = 560;
const CLOUD_TOP = 1520;
const CLOUD_FAR = 26000;
const CLOUD_EXT = 0.0058;
const NOISE_N = 64;
// Sky dome radius: inside camera.far (60000) and the sea disc rim (45000) so it can be
// depth-tested against the scene instead of being redrawn behind it.
const SKY_RADIUS = 42000;

// Wrapped trilinear tap into the baked cloud noise volume at tile coordinates.
function cloudTap(data, ch, x, y, z) {
  const n = NOISE_N;
  const fx = x * n - 0.5, fy = y * n - 0.5, fz = z * n - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const X0 = ((x0 % n) + n) % n, X1 = (X0 + 1) % n;
  const Y0 = ((y0 % n) + n) % n, Y1 = (Y0 + 1) % n;
  const Z0 = ((z0 % n) + n) % n, Z1 = (Z0 + 1) % n;
  const at = (ix, iy, iz) => data[((iz * n + iy) * n + ix) * 4 + ch] / 255;
  const a = at(X0, Y0, Z0) + (at(X1, Y0, Z0) - at(X0, Y0, Z0)) * tx;
  const b = at(X0, Y1, Z0) + (at(X1, Y1, Z0) - at(X0, Y1, Z0)) * tx;
  const c = at(X0, Y0, Z1) + (at(X1, Y0, Z1) - at(X0, Y0, Z1)) * tx;
  const d = at(X0, Y1, Z1) + (at(X1, Y1, Z1) - at(X0, Y1, Z1)) * tx;
  const lo = a + (b - a) * ty, hi = c + (d - c) * ty;
  return lo + (hi - lo) * tz;
}

/** Direction of the moon for a sun elevation in degrees (see MOON_RISE_*). */
function moonDirAtSun(elDeg, target) {
  const k = smoothstep(MOON_RISE_SUN_HI, MOON_RISE_SUN_LO, elDeg);
  const el = MOON_EL_LOW + (MOON_EL_HIGH - MOON_EL_LOW) * k;
  const ce = Math.cos(el);
  return target.set(Math.sin(MOON_AZ) * ce, Math.sin(el), -Math.cos(MOON_AZ) * ce).normalize();
}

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

    // Day → golden hour → night (0..1) and the key light the sea surface glitters under:
    // the sun by day, the moon once the sun has gone.
    this.night = 0;
    this.golden = 0;
    this.moonDir = moonDirAtSun(30, new THREE.Vector3());
    this.moonColor = MOON_COLOR.clone();
    this.moonSpec = 1.25;
    this.keyDir = new THREE.Vector3(0, 0.4, -1).normalize();
    this.keyColor = new THREE.Color('#ffe3bd');
    this.keySpec = 8.5;
    this.rayTint = RAY_DAY.clone();
    this.sunOccl = 0;   // 0 open sun .. 1 a cloud sits over it (CPU mirror of the deck)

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
      // Sun light that gets through the cloud deck toward the sun (1 = open, 0 = a cloud
      // sits over it), mirrored from the CPU sun-occlusion march in update() so the
      // shader does not have to remarch the deck for every sky pixel.
      uSunCloud: { value: 1 },
      uFlash: { value: 0 },
      uFlashDir: { value: this.flashDir },
      uFlashColor: { value: this.flashColor },
      uUnderwater: { value: 0 },
      uUnderColor: { value: new THREE.Color('#07293f') },
      uNight: { value: 0 },
      uMoonDir: { value: this.moonDir },
      uMoonColor: { value: this.moonColor },
      // Volumetric cloud deck: a tileable 3D noise volume (see cloudNoise.js) and the
      // number of raymarch samples the sky shader takes through the deck.
      uCloudNoise: { value: this._cloudTex = createCloudNoiseTexture() },
      uCloudSteps: { value: 56 },
      // Camera position and wind drift, so the deck sits in the world (real parallax
      // when the camera moves) and travels with the weather's wind.
      uCamPos: { value: new THREE.Vector3() },
      uCloudDrift: { value: 11 },
    };

    this.mesh = new THREE.Mesh(
      // Radius sits just inside the far plane and the 45 km sea rim (see ocean.js), so the
      // dome can be depth-tested against everything in front of it.
      new THREE.SphereGeometry(SKY_RADIUS, 48, 32),
      new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: SKY_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: this.uniforms,
        side: THREE.BackSide,
        // Depth-tested and drawn after every opaque object: the sea, hull, sails and
        // islands reject the pixels they cover before the cloud raymarch ever runs, so
        // only the sky that is actually visible is marched. Transparent layers (rain,
        // spray, lens, ocean) still draw on top afterwards.
        depthTest: true,
        depthWrite: false,
      })
    );
    this.mesh.renderOrder = 1000;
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
    this.sunControl = clamp(value, -1, 1);
    // Day: 4° .. 42° over 0..1, the low end keeping the disc inside the default framing.
    // Below 0 the same slider carries on through golden hour and sunset down to -22°,
    // where the sun is well under the horizon and the night is fully in.
    const el = THREE.MathUtils.degToRad(this.sunControl >= 0 ? 4 + this.sunControl * 38 : 4 + this.sunControl * 26);
    if (immediate) {
      this.elevation = el;
      this._applySun();
    } else {
      this._targetElevation = el;
    }
  }

  // CPU mirror of cloudDensity() for a point above the sea at time t, without the
  // distance fade (the sun's own light is what is being blocked, not a view effect).
  _cloudDensity(px, py, pz, t, soft) {
    const data = this._cloudTex.image.data;
    const u = this.uniforms;
    const drift = u.uCloudDrift.value;
    const wx3 = px - 0.90 * drift * t, wy3 = py + 1.5 * t, wz3 = pz - 0.44 * drift * t;
    const baseShift = (cloudTap(data, 1, wx3 * 0.00018 + 0.53, 0.71, wz3 * 0.00018 + 0.19) - 0.5) * 0.18;
    const hf = clamp((py - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE) - baseShift, 0, 1);
    const wx = cloudTap(data, 0, wx3 * 0.00018, 0.37, wz3 * 0.00018);
    const cov = clamp(u.uCloudCover.value * (0.15 + 1.13 * smoothstep(0.36, 0.62, wx)) + u.uOvercast.value * 0.62, 0, 1);
    const qx = wx3 * 0.0005, qy = wy3 * 1.15 * 0.0005, qz = wz3 * 0.0005;
    const rb = cloudTap(data, 0, qx, qy, qz);
    const gm = cloudTap(data, 1, qx * 2.1 + 0.23, qy * 2.1 + 0.11, qz * 2.1 + 0.61);
    const top = 1 - smoothstep(0.45, 1.0, hf);
    const bot = smoothstep(0, 0.09 + soft, hf);
    let lift = rb * 0.66 + gm * 0.34 + top * 0.26 + bot * 0.14 - 0.20;
    const thr = 0.98 + (0.50 - 0.98) * cov;
    const edge = 0.055 + soft;
    if (lift + 0.40 < thr - edge) return 0;
    const bil = cloudTap(data, 2, wx3 * 0.0011 + 0.37, wy3 * 0.0011 + 0.61, wz3 * 0.0011 + 0.19);
    const fin = cloudTap(data, 3, wx3 * 0.0026 + 0.11, wy3 * 0.0026 + 0.43, wz3 * 0.0026 + 0.77);
    lift += (bil - 0.5) * 0.62 + (fin - 0.5) * 0.20;
    return smoothstep(thr - edge, thr + edge, lift) * bot;
  }

  // Fraction of the sun's light blocked by the deck this frame: march the slab from the
  // camera toward the sun through the same field the sky shader draws.
  _sunOcclusion(cam, t) {
    const s = this.sunDir;
    if (s.y < 0.004 || this.night > 0.5) return 0;
    const a0 = Math.max((CLOUD_BASE - cam.y) / s.y, 0);
    const a1 = Math.min((CLOUD_TOP - cam.y) / s.y, CLOUD_FAR);
    if (a1 <= a0) return 0;
    const n = 16, dt = (a1 - a0) / n, soft = clamp(dt * 0.00030, 0, 0.34);
    let T = 1;
    for (let i = 0; i < n; i++) {
      const at = a0 + (i + 0.5) * dt;
      const dens = this._cloudDensity(cam.x + s.x * at, cam.y + s.y * at, cam.z + s.z * at, t, soft);
      T *= Math.exp(-dens * CLOUD_EXT * dt);
      if (T < 0.02) { T = 0; break; }
    }
    return 1 - T;
  }

  /** Weather blend (0..1 style values) from the Weather state machine. */
  setWeather(weather) {
    this.dark = weather.dark;
    this.overcast = clamp(weather.overcast, 0, 1);
    // Cloud wind: a steady breeze under clear skies, racing scud in rain and storm.
    this.uniforms.uCloudDrift.value = 16 + clamp(weather.wind ?? 0.35, 0, 4) * 14;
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

  /** Raymarch sample count for the volumetric cloud deck (graphics tier). */
  setCloudQuality({ steps = this.uniforms.uCloudSteps.value } = {}) {
    this.uniforms.uCloudSteps.value = clamp(Math.round(steps), 6, 96);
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

    // ---- Below the horizon: sunset ember, then night ----
    const elDeg = THREE.MathUtils.radToDeg(el);
    const night = smoothstep(2, -10, elDeg);         // 0 by day .. 1 with the sun 10° under
    const dusk = smoothstep(7, -2, elDeg);           // 0 .. 1 as the disc crosses the waterline
    const goldenRay = (1 - smoothstep(0.05, 0.34, h)) * (1 - night); // low warm sun on the rays
    this.night = night;
    this.golden = goldenRay;
    this.rayTint.copy(RAY_DAY).lerp(RAY_GOLD, goldenRay);
    // Moonrise / moonset: the moon's place on its arc follows the sun's height, so it
    // climbs out of the sea through sunset and sets again as the sun comes back up.
    moonDirAtSun(elDeg, this.moonDir);

    // Sunset afterglow: the horizon burns ember-orange right at the waterline before
    // the night palette takes the sky.
    this.baseHorizon.lerp(EMBER, dusk * (1 - night) * 0.42);
    this.baseSunColor.lerp(new THREE.Color('#ff7a3c'), dusk * 0.8);
    this.baseZenith.lerp(new THREE.Color('#12244f'), dusk * (1 - night) * 0.5);

    this.baseZenith.lerp(NIGHT_ZENITH, night);
    this.baseHorizon.lerp(NIGHT_HORIZON, night);
    this.baseSunColor.lerp(NIGHT_SUN, smoothstep(-1, -9, elDeg));
    this.baseSpec *= 1 - night;
    this.baseSunIntensity *= 1 - night;
    this.baseExposure = this.baseExposure * (1 - night) + 0.94 * night;
    this.baseRay *= 1 - night * 0.8;
    this.baseHemiIntensity = this.baseHemiIntensity * (1 - night) + 0.34 * night;
    this.baseHemiSky.lerp(NIGHT_HEMI_SKY, night);
    this.baseHemiGround.lerp(NIGHT_HEMI_GROUND, night);

    this._applyWeather();
  }

  _applyWeather() {
    const dark = clamp(this.dark, 0, 1);
    const overcast = clamp(this.overcast, 0, 1);
    const occ = clamp(this.sunOccl, 0, 1);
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
    u.uNight.value = this.night;
    u.uMoonDir.value = this.moonDir;
    u.uMoonColor.value = this.moonColor;

    // Key light for the sea's glitter and reflected glow: the sun by day, the moon at
    // night, cross-faded through sunset so the glitter never jumps sides.
    this.keyDir.copy(this.sunDir).lerp(this.moonDir, this.night).normalize();
    this.keyColor.copy(this.sunColor).lerp(this.moonColor, this.night);
    // A cloud crossing the sun (occ) cuts the direct light the same way: the sea's
    // glitter path, the key light and a little of the sky fill fade while it passes.
    this.keySpec = this.specIntensity * (1 - this.night) * (1 - occ * 0.84) + this.moonSpec * this.night * (1 - dark * 0.8);

    // Scene lights: dim and cool in gloom, then blown out for an instant by a flash.
    this.sunLight.color.copy(this.sunColor);
    this.sunLight.intensity = this.baseSunIntensity * (1 - dark * 0.78) * (1 - occ * 0.72);
    // Shadow contrast softens as cloud closes over the sun.
    this.sunLight.shadow.intensity = (1 - dark * 0.72) * (1 - occ * 0.45);
    this.hemi.color.copy(this.baseHemiSky).lerp(STORM_HEMI, dark * 0.8);
    this.hemi.groundColor.copy(this.baseHemiGround).lerp(STORM_GROUND, dark * 0.8);
    this.hemi.intensity = this.baseHemiIntensity * (1 - dark * 0.22) * (1 - occ * 0.20) + this.flash * 2.4;

    // Bounce light: strongest with the sun well up, warming to sand gold as it drops,
    // gone when the sun is on the horizon or the sky is black with cloud, and blown up
    // for an instant by lightning. It arrives from beneath, tilted toward the sun's side.
    const sunUp = clamp((this.sunDir.y - 0.06) / 0.56, 0, 1);   // 0 near the horizon .. 1 at 42°
    // Ramp quickly off the horizon so golden hour over bright water still throws a warm
    // spill onto the hull and sails, then level off with the sun's own strength.
    const warmRamp = clamp(sunUp * 2.4, 0, 1);
    this.bounceLight.color.copy(BOUNCE_WARM).lerp(BOUNCE_COOL, sunUp);
    this.bounceLight.intensity = (0.45 + sunUp * 0.85) * warmRamp * (1 - dark * 0.88) * (1 - overcast * 0.28)
      + this.night * 0.20 * (1 - dark * 0.85) * (1 - overcast * 0.3) + this.flash * 1.6;
    this.bounceLight.position.set(-this.sunDir.x * 24, -60, -this.sunDir.z * 24).add(this.bounceLight.target.position);
    this.flashLight.color.copy(this.flashColor);
    this.flashLight.intensity = this.flash * 13;
    this.flashLight.position.copy(this.flashDir).multiplyScalar(180).add(this.flashLight.target.position);
  }

  update(elapsed, camera, dt = 1 / 60) {
    this.sunOccl = this._sunOcclusion(camera.position, elapsed);
    this.uniforms.uSunCloud.value = 1 - clamp(this.sunOccl, 0, 1);
    if (this._targetElevation !== undefined) {
      this.elevation = damp(this.elevation, this._targetElevation, 3.2, dt);
      this._applySun();
    } else {
      this._applyWeather();
    }
    this.uniforms.uTime.value = elapsed;
    this.uniforms.uCamPos.value.copy(camera.position);
    this.mesh.position.copy(camera.position);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(120).add(this.sunLight.target.position);
  }
}

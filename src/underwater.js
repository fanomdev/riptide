/**
 * Underwater immersion. Watches the camera against the real (dynamic) wave surface and
 * blends the scene into and out of the water:
 *  - immersion is measured as depth below ocean.heightAt(cam.x, cam.z) with a small
 *    hysteresis band around the waterline and damped so crossing the surface is smooth
 *    and never flickers on a passing wave;
 *  - immersion drives distance-based water fog (scene.fog, density 0 above the surface
 *    so the existing above-water look is untouched), the ocean's underside shading,
 *    the sky dome's underwater colour, marine snow, and fades rain and spray out;
 *  - no post-processing is used; everything is a uniform on the existing shaders plus
 *    one small point cloud.
 */
import * as THREE from 'three';
import { clamp, damp, smoothstep } from './math.js';
import { createMarineSnow } from './underwater/particles.js';

// Water colour seen at depth, just under the surface, and in heavy storm light. The two
// water colours are the Blue Hour depth gradient (WATER_DEEP / WATER_SHALLOW in
// shaders/ocean.js) expressed in sRGB, so fog, the surface underside and the god rays
// all agree on one clear deep teal.
const DEEP = new THREE.Color('#061f2c');
const SHALLOW = new THREE.Color('#163d4a');
const STORM = new THREE.Color('#141f2c');
const NIGHT = new THREE.Color('#04101c');   // the water column once the sun is down
const BAND = 0.06;             // metres of hysteresis around the waterline

export function createUnderwater({ scene, camera, ocean, sky, rain = null, spray = null }) {
  const snow = createMarineSnow(scene);
  const state = {
    immersion: 0,        // 0 above water .. 1 fully below
    submerged: false,    // hysteresis latch
    depth: 0,            // metres of water above the camera (negative above the surface)
    surfaceY: 0,         // surface height at the camera's xz
    fogDensity: 0,       // current scene.fog density
  };
  const fogColor = new THREE.Color();
  let lastFade = 0;

  function update(dt, time, viewHeight = 800) {
    const cam = camera.position;
    const surfaceY = ocean.heightAt(cam.x, cam.z);
    const depth = surfaceY - cam.y;
    state.surfaceY = surfaceY;
    state.depth = depth;

    // Hysteresis: go under once the eye is BAND below the surface, come up once it is
    // BAND above, so a wave lapping at the eye cannot flip the state back and forth.
    if (state.submerged) {
      if (depth < -BAND) state.submerged = false;
    } else if (depth > BAND) {
      state.submerged = true;
    }
    const target = state.submerged ? 1 : 0;
    state.immersion = damp(state.immersion, target, state.submerged ? 5.5 : 4.5, dt);
    if (Math.abs(state.immersion - target) < 0.0015) state.immersion = target;
    const k = state.immersion;

    // ---- Fog: distance-based absorption, deep teal, never fully opaque near the view ----
    const storm = clamp(sky.dark || 0, 0, 1);
    const clarity = clamp((ocean.uniforms.uClarity.value - 0.15) / 0.85, 0, 1);
    const nearSurface = 1 - smoothstep(1.0, 18.0, depth);      // lighter right under the waterline
    fogColor.copy(DEEP).lerp(SHALLOW, 0.25 + nearSurface * 0.55).lerp(STORM, storm * 0.72);
    // Night drains the light out of the water column: the haze goes deep blue and dim
    // (the surface dome's underwater colour follows via sky.setUnderwater below).
    const night = clamp(sky.night || 0, 0, 1);
    fogColor.lerp(NIGHT, night * 0.85).multiplyScalar(1 - night * 0.35);
    // Light filters down from the surface, so the water just beneath the eye is a little brighter.
    fogColor.multiplyScalar(0.95 + 0.25 * nearSurface);
    // The sea is thick: the reef and kelp read within a short swim of the eye, then
    // dissolve into the teal long before the edge of the kelp field. Murkier water and
    // storms close in further; clarity 100% still opens the view out to the seabed.
    const density = clamp(0.0220 + (1 - clarity) * 0.0150 + storm * 0.0060, 0.008, 0.046);
    if (scene.fog) {
      scene.fog.color.copy(fogColor);
      scene.fog.density = density * k;
    }
    state.fogDensity = density * k;

    // ---- Shared shader uniforms ----
    ocean.uniforms.uUnder.value = k;
    sky.setUnderwater(k, fogColor);

    // ---- Suspended particles and above-water effects ----
    const scale = viewHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5));
    snow.update(time, camera, k * (0.55 + 0.45 * (1 - storm * 0.5)), scale, sky.flash || 0, sky.flashColor);
    lastFade = k;
    if (rain && rain.setUnderwater) rain.setUnderwater(k);
    if (spray && spray.setUnderwater) spray.setUnderwater(k);
    return k;
  }

  return {
    state,
    snow,
    update,
    /** Graphics tier passes its particle density through to the marine snow. */
    setQuality({ snowDensity = 1 } = {}) { snow.setQuality({ snow: snowDensity }); },
    get immersion() { return state.immersion; },
    get submerged() { return state.submerged; },
    get depth() { return state.depth; },
    get fade() { return lastFade; },
  };
}

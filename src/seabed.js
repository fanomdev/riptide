import * as THREE from 'three';
import { SEABED_FRAG, SEABED_VERT } from './shaders/seabed.js';
import { SEABED_Y } from './waves.js';
import { view } from './viewCull.js';

/**
 * Deep seabed. There are no rocks or shallows: the floor sits far below the surface
 * and simply follows the camera across the open map.
 */
export function createSeabed(scene, light = null) {
  // The shared water-column light drives the god-ray lanes on the floor. It brings the
  // time and sun direction with it; a private fallback keeps the seabed working alone.
  const uniforms = {
    uTime: light ? light.uTime : { value: 0 },
    uSunDir: light ? light.uSunDir : { value: new THREE.Vector3(0, 0.4, -1) },
    uSurfaceY: light ? light.uSurfaceY : { value: 0 },
    uPattern: light ? light.uPattern : { value: 0 },
    uCausticMode: light ? light.uCausticMode : { value: 0 },
    uSunColor: { value: new THREE.Color('#ffe3bd') },
    uSunPower: { value: 8 },
    uHorizon: { value: new THREE.Color('#b6dbef') },
    uDeepColor: { value: new THREE.Color('#062f46') },
    uFlash: { value: 0 },
    uFlashColor: { value: new THREE.Color('#d5e3ff') },
  };
  const deepBase = new THREE.Color('#062f46');
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(5000, 5000, 1, 1),
    new THREE.ShaderMaterial({
      vertexShader: SEABED_VERT,
      fragmentShader: SEABED_FRAG,
      uniforms,
      depthWrite: true,
    })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, SEABED_Y, -20);
  floor.name = 'seabed';
  scene.add(floor);

  // The floor is a part of the world like any other: it is only shown while the camera
  // is under water and looking across it.
  let underNow = 0;
  const floorSphere = new THREE.Sphere(new THREE.Vector3(0, SEABED_Y, 0), 3600);
  view.add({ name: 'seabed', kind: 'seabed', sphere: floorSphere, active: () => underNow > 0.02, apply: (on) => { floor.visible = on; } });

  return {
    mesh: floor,
    rocks: null,
    update(time, sky, camera = null, under = 1) {
      // The floor only exists beneath the surface; from the air the ocean hides it.
      // The view culler turns it back on when the camera goes under and faces it.
      underNow = under;
      if (under <= 0.02) floor.visible = false;
      if (camera) {
        floor.position.set(camera.position.x, SEABED_Y, camera.position.z);
        floorSphere.center.set(camera.position.x, SEABED_Y, camera.position.z);
      }
      uniforms.uTime.value = time;
      uniforms.uSunDir.value.copy(sky.sunDir);
      uniforms.uSunColor.value.copy(sky.sunColor);
      uniforms.uSunPower.value = sky.specIntensity;
      uniforms.uHorizon.value.copy(sky.horizon);
      uniforms.uDeepColor.value.copy(deepBase).multiplyScalar(1 - (sky.dark || 0) * 0.45);
      uniforms.uFlash.value = sky.flash || 0;
      uniforms.uFlashColor.value.copy(sky.flashColor);
    },
  };
}

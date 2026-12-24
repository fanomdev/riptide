import * as THREE from 'three';
import { SEABED_FRAG, SEABED_VERT } from './shaders/seabed.js';
import { SEABED_Y } from './waves.js';

/**
 * Deep seabed. There are no rocks or shallows: the floor sits far below the surface
 * and simply follows the camera across the open map.
 */
export function createSeabed(scene) {
  const uniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 0.4, -1) },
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

  return {
    mesh: floor,
    rocks: null,
    update(time, sky, camera = null) {
      if (camera) floor.position.set(camera.position.x, SEABED_Y, camera.position.z);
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

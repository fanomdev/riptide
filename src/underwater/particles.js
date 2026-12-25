/**
 * Marine snow: fine suspended particles drifting around the camera while it is below
 * the surface. A single point cloud in a box that wraps around the camera in world
 * space, so particles stay put in the water as you swim through them.
 */
import * as THREE from 'three';

const COUNT = 720;

function hash(n) {
  let h = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function createMarineSnow(scene) {
  const seeds = new Float32Array(COUNT * 3);
  const sizes = new Float32Array(COUNT);
  const phases = new Float32Array(COUNT);
  for (let i = 0; i < COUNT; i++) {
    seeds[i * 3] = hash(i * 3 + 1);
    seeds[i * 3 + 1] = hash(i * 3 + 2);
    seeds[i * 3 + 2] = hash(i * 3 + 3);
    sizes[i] = 0.035 + hash(i + 9001) * 0.075;
    phases[i] = hash(i + 17001);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const uniforms = {
    uTime: { value: 0 },
    uCenter: { value: new THREE.Vector3() },
    uBox: { value: new THREE.Vector3(38, 28, 38) },
    uScale: { value: 900 },
    uFade: { value: 0 },
    uColor: { value: new THREE.Color('#bfe9ee') },
    uFlash: { value: 0 },
    uFlashColor: { value: new THREE.Color('#dbe7ff') },
  };

  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    uniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uCenter;
      uniform vec3 uBox;
      uniform float uScale;
      uniform float uFade;
      uniform float uFlash;
      attribute vec3 aSeed;
      attribute float aSize;
      attribute float aPhase;
      out float vAlpha;
      out float vSpark;
      void main() {
        // World-fixed seed wrapped into a box centred on the camera, drifting slowly
        // down and sideways with the current.
        vec3 drift = vec3(uTime * 0.055, -uTime * 0.030, uTime * 0.038);
        vec3 rel = mod(aSeed * uBox + drift - uCenter, uBox) - uBox * 0.5;
        vec3 wp = uCenter + rel;
        wp.x += sin(uTime * 0.63 + aPhase * 6.283 + aSeed.y * 17.0) * 0.14;
        wp.z += cos(uTime * 0.51 + aPhase * 4.1 + aSeed.x * 13.0) * 0.12;
        wp.y += sin(uTime * 0.44 + aPhase * 9.7) * 0.06;
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;
        float depth = -mv.z;
        gl_PointSize = clamp(aSize * uScale / max(depth, 0.25), 1.0, 22.0);
        float nearFade = smoothstep(0.35, 1.1, depth);
        float farFade = 1.0 - smoothstep(13.0, 23.0, depth);
        float twinkle = 0.65 + 0.35 * sin(uTime * (0.8 + aPhase * 1.3) + aPhase * 31.0);
        vAlpha = uFade * nearFade * farFade * twinkle * (0.26 + 0.34 * aSeed.z);
        vSpark = step(0.86, aPhase) * 0.5 + uFlash * 0.8;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uColor;
      uniform vec3 uFlashColor;
      in float vAlpha;
      in float vSpark;
      out vec4 fragColor;
      #define gl_FragColor fragColor
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = dot(p, p);
        if (r > 1.0) discard;
        float soft = smoothstep(1.0, 0.15, r);
        vec3 col = mix(uColor, uFlashColor, clamp(vSpark, 0.0, 1.0)) * (0.75 + 0.5 * (1.0 - r));
        gl_FragColor = vec4(col, soft * vAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const points = new THREE.Points(geo, material);
  geo.setDrawRange(0, COUNT);
  points.name = 'marine-snow';
  points.frustumCulled = false;
  points.renderOrder = 27;
  points.visible = false;
  scene.add(points);

  return {
    points,
    uniforms,
    /** Graphics tier: draw only a fraction of the suspended particles. */
    setQuality({ snow = 1 } = {}) {
      const k = Math.max(0.1, Math.min(1, snow));
      geo.setDrawRange(0, Math.max(1, Math.round(COUNT * k)));
    },
    update(time, camera, fade, scale, flash = 0, flashColor = null) {
      uniforms.uTime.value = time;
      uniforms.uCenter.value.copy(camera.position);
      uniforms.uFade.value = fade;
      uniforms.uScale.value = scale;
      uniforms.uFlash.value = flash;
      if (flashColor) uniforms.uFlashColor.value.copy(flashColor);
      points.visible = fade > 0.01;
    },
  };
}

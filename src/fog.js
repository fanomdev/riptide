/**
 * Sea fog: a thin volume of low mist lying on the water, evaluated once per pixel
 * by marching the view ray from the eye to whatever the scene shows (or to the far
 * mist) and gathering the light scattered by the mist on the way.
 *
 * The volume is densest at the sea surface and thins with height, so troughs fill
 * and crests rise out of it; drifting banks of noise break it into patches that
 * roll downwind. Light scattered toward the sun warms the fog (a broad glow when
 * looking into the sun), and a lightning flash lights the whole layer cold blue.
 *
 * Only the surface world uses it: under water the dive's own water fog and god
 * rays take over, and while the lens is draining a water sheet the ordinary scene
 * is left alone. The world is drawn into a private target with a depth texture and
 * composited back with the fog in one pass, so the scene is still drawn only once.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from './math.js';

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FOG_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uScene;
  uniform sampler2D uDepth;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform vec3 uCamPos;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uFogColor;
  uniform vec3 uFlashColor;
  uniform float uFlash;
  uniform float uDensity;
  uniform float uHeight;
  uniform float uTime;
  uniform vec2 uWind;
  varying vec2 vUv;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
               mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.3); a *= 0.5; }
    return s / 0.875;
  }

  // Extinction per metre at a point in the fog volume.
  float fogDensity(vec3 p) {
    float y = max(p.y, 0.0);
    float base = exp(-y / uHeight);
    if (base < 0.003) return 0.0;
    // Banks drift downwind and climb slightly with height, so the layer rolls and lifts.
    vec2 q = (p.xz - uWind * uTime) * 0.034 + vec2(3.7, 1.9);
    float n = fbm(q + vec2(y * 0.05, -y * 0.03));
    float banks = smoothstep(0.34, 0.80, n);
    return uDensity * base * (0.32 + 1.6 * banks) * (0.72 + 0.28 * n);
  }

  void main() {
    vec3 scene = texture2D(uScene, vUv).rgb;
    float depth = texture2D(uDepth, vUv).x;
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 view = uInvProj * vec4(ndc, depth * 2.0 - 1.0, 1.0);
    view /= view.w;
    vec3 world = (uCamWorld * vec4(view.xyz, 1.0)).xyz;
    vec3 ray = world - uCamPos;
    float tScene = length(ray);
    vec3 dir = ray / max(tScene, 1e-4);
    if (depth >= 0.999995) tScene = 1.0e5;      // open sky: no scene surface behind it

    // The sea surface is transparent and writes no depth, so a ray over open water
    // has only the far seabed (or the sky) behind it. Stop the walk at the mean sea
    // plane: mist lives in the air, never below the waves.
    if (dir.y < -1.0e-4) {
      float tWater = (0.0 - uCamPos.y) / dir.y;
      if (tWater > 0.0) tScene = min(tScene, tWater);
    }

    vec3 col = scene;
    float tEnd = min(tScene, 640.0);
    float tStart = 1.2;
    if (uDensity > 0.00001 && tEnd > tStart) {
      const int STEPS = FOG_STEPS;
      float dt = (tEnd - tStart) / float(STEPS);
      // Static per-pixel offset so the thick slices never band into rings.
      float jitter = hash12(gl_FragCoord.xy);
      float mu = dot(dir, uSunDir);
      // Forward scattering: a warm glow looking toward the sun, soft light elsewhere.
      float phase = 0.42 + 2.1 * pow(max(mu, 0.0), 6.0) + 0.55 * pow(max(mu, 0.0), 2.0);
      vec3 light = uFogColor * 0.90 + uSunColor * (0.17 * phase) + uFlashColor * min(uFlash * 0.18, 0.26);
      float T = 1.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < STEPS; i++) {
        float t = tStart + (float(i) + jitter) * dt;
        float ext = fogDensity(uCamPos + dir * t) * dt;
        float stepT = exp(-ext);
        acc += T * (1.0 - stepT) * light;
        T *= stepT;
      }
      col = scene * T + acc;
    }
    gl_FragColor = vec4(max(col, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const FOG_HEIGHT = 7.5;          // scale height of the mist above the sea (metres)
const FOG_CLEAR = 0.0007;        // faint sea haze on a clear day, well short of a white-out
const FOG_RAIN = 0.0060;         // extra per unit of rain
const FOG_STORM = 0.0210;        // extra per unit of storm

export function createFog() {
  const uniforms = {
    uScene: { value: null },
    uDepth: { value: null },
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uCamPos: { value: new THREE.Vector3() },
    uSunDir: { value: new THREE.Vector3(0, 0.4, -1) },
    uSunColor: { value: new THREE.Color('#ffe3bd') },
    uFogColor: { value: new THREE.Color('#b6dbef') },
    uFlashColor: { value: new THREE.Color('#d5e3ff') },
    uFlash: { value: 0 },
    uDensity: { value: FOG_CLEAR },
    uHeight: { value: FOG_HEIGHT },
    uTime: { value: 0 },
    uWind: { value: new THREE.Vector2(0, 0) },
  };

  const rt = new THREE.WebGLRenderTarget(2, 2, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  rt.texture.generateMipmaps = false;
  rt.depthTexture = new THREE.DepthTexture(2, 2);
  rt.depthTexture.type = THREE.UnsignedIntType;
  rt.depthTexture.minFilter = THREE.NearestFilter;
  rt.depthTexture.magFilter = THREE.NearestFilter;
  uniforms.uScene.value = rt.texture;
  uniforms.uDepth.value = rt.depthTexture;

  const material = new THREE.ShaderMaterial({
    name: 'SeaFog',
    depthTest: false,
    depthWrite: false,
    uniforms,
    // March steps are a compile-time count (12 on High, fewer on lighter graphics tiers).
    defines: { FOG_STEPS: 12 },
    vertexShader: QUAD_VERT,
    fragmentShader: FOG_FRAG,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.name = 'sea-fog';
  mesh.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(mesh);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const _size = new THREE.Vector2();
  const _sun = new THREE.Color(), _grey = new THREE.Color();
  let density = FOG_CLEAR;
  let ready = false;
  let rtW = 0, rtH = 0;
  let strength = 1;          // 0..1 fade for underwater / lens transitions
  let steps = 12;            // march steps compiled into the fog shader
  let clearPass = true;      // whether thin clear-day haze uses the volume pass at all
  let clearAir = true;       // weather is clear (no rain or storm in the target blend)
  const wind = new THREE.Vector2(0, 0);

  /** Blend the fog in with weather, sun, wind and lightning; returns its strength. */
  function update(dt, camera, sky, weather, windX = 0, windZ = 0, under = 0) {
    const step = clamp(dt, 0, 0.08);
    const rain = weather ? weather.rain || 0 : 0;
    const storm = weather ? weather.storm || 0 : 0;
    const target = FOG_CLEAR + rain * FOG_RAIN + storm * FOG_STORM;
    clearAir = rain < 0.01 && storm < 0.01;
    density += (target - density) * (1 - Math.exp(-step * 1.1));
    wind.set(windX, windZ);

    // The surface pass bows out under water and while the lens is busy.
    const want = under > 0.02 ? 0 : 1;
    strength += (want - strength) * (1 - Math.exp(-step * 3.2));
    if (Math.abs(strength - want) < 0.002) strength = want;

    uniforms.uDensity.value = density * strength;
    uniforms.uHeight.value = FOG_HEIGHT;
    uniforms.uWind.value.copy(wind);
    if (sky) {
      uniforms.uSunDir.value.copy(sky.sunDir);
      _sun.copy(sky.sunColor);
      // Brighter, warmer glow when the sun is strong and high.
      const sunUp = smoothstep(-0.05, 0.35, sky.sunDir.y);
      const sunK = clamp((sky.sunLight ? sky.sunLight.intensity : 2.2) * 0.34, 0, 1.15) * (0.35 + 0.65 * sunUp);
      uniforms.uSunColor.value.copy(_sun).multiplyScalar(sunK);
      // Fog colour follows the horizon, a touch greyer and lifted so it reads as mist.
      _grey.setRGB(0.72, 0.78, 0.82);
      uniforms.uFogColor.value.copy(sky.horizon).lerp(_grey, 0.18).multiplyScalar(0.92 + 0.10 * (sky.dark || 0));
      uniforms.uFlash.value = sky.flash || 0;
      uniforms.uFlashColor.value.copy(sky.flashColor);
    }
    ready = true;
    return strength;
  }

  /** True when the fog pass should replace the ordinary frame draw. */
  function shouldRender(lens, under) {
    if (!ready || density * strength < 0.00004) return false;
    if (!clearPass && clearAir) return false;      // light graphics tiers skip clear-day haze
    if (under > 0.02) return false;
    if (lens && (lens.compositing || lens.rays || lens.mesh.visible)) return false;
    return true;
  }

  /** Draw the surface world through the fog volume: scene → target, then composite. */
  function render(renderer, worldScene, camera) {
    renderer.getDrawingBufferSize(_size);
    const w = Math.max(2, _size.x), h = Math.max(2, _size.y);
    if (w !== rtW || h !== rtH) {
      rt.setSize(w, h);
      rtW = w; rtH = h;
    }
    // Keep the renderer's frame statistics across both passes (world + composite), so
    // renderer.info still reports the whole frame rather than just the final blit.
    const autoReset = renderer.info.autoReset;
    renderer.info.autoReset = false;
    renderer.info.reset();
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(worldScene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(quadScene, orthoCam);
    renderer.info.autoReset = autoReset;
  }

  /** Graphics tier: march steps in the fog shader and whether clear air runs the pass. */
  function setQuality({ steps: s = steps, clearPass: c = clearPass } = {}) {
    if (s !== steps) {
      steps = s;
      material.defines.FOG_STEPS = s;
      material.needsUpdate = true;
    }
    clearPass = c;
  }

  /** Called by the frame loop before rendering: camera matrices + clock. */
  function setFrame(camera, time) {
    camera.updateMatrixWorld();
    uniforms.uTime.value = time;
    uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    uniforms.uCamWorld.value.copy(camera.matrixWorld);
    uniforms.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
  }

  return {
    material,
    uniforms,
    renderTarget: rt,
    update,
    shouldRender,
    render,
    setFrame,
    setQuality,
    get steps() { return steps; },
    get clearPass() { return clearPass; },
    get density() { return density * strength; },
    get strength() { return strength; },
    get active() { return density * strength >= 0.00004; },
    get height() { return FOG_HEIGHT; },
  };
}

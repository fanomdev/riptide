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
import { FILMIC_GRADE } from './shaders/grade.js';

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
  uniform mat4 uProj;
  uniform mat4 uCamWorld;
  uniform vec3 uCamPos;
  uniform float uAO;          // screen-space ambient occlusion strength (0 = off)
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

  ${FILMIC_GRADE}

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

  // Patchiness of the mist (how thick the drifting banks are) at a point.
  float bankFactor(vec3 p) {
    // Banks drift downwind and climb slightly with height, so the layer rolls and lifts.
    vec2 q = (p.xz - uWind * uTime) * 0.034 + vec2(3.7, 1.9);
    float n = fbm(q + vec2(p.y * 0.05, -p.y * 0.03));
    float banks = smoothstep(0.34, 0.80, n);
    return (0.32 + 1.6 * banks) * (0.72 + 0.28 * n);
  }

  // Screen-space ambient occlusion read from the scene depth: finds the near
  // occluders around each pixel (rigging, spars, the hull's own recesses) and
  // darkens the creases they hide from the sky. Only the near field (the ship and
  // close islands) is darkened; the sky and far sea are left alone. The depth
  // gradient gives the surface normal, so no extra normal buffer is needed.
  float ambientOcclusion(vec3 vpos, float depth) {
    // Derivatives first, in uniform control flow (they are undefined after a branch).
    // Clamp them so a silhouette against the sky cannot blow up the normal.
    vec3 dx = clamp(dFdx(vpos), vec3(-6.0), vec3(6.0));
    vec3 dy = clamp(dFdy(vpos), vec3(-6.0), vec3(6.0));
    if (uAO <= 0.001 || depth >= 0.99999) return 1.0;
    float dist = -vpos.z;
    if (dist < 0.2 || dist > 260.0) return 1.0;
    float radius = clamp(dist * 0.05, 0.22, 1.6);
    vec3 cr = cross(dx, dy);
    float cl = length(cr);
    if (cl < 1.0e-10) return 1.0;
    vec3 n = cr / cl;
    if (dot(n, vpos) > 0.0) n = -n;                 // face the eye
    vec3 up = abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 t = normalize(cross(up, n));
    vec3 b = cross(n, t);
    float rot = hash12(gl_FragCoord.xy) * 6.2831853;
    float occ = 0.0;
    for (int i = 0; i < 12; i++) {
      float fi = float(i);
      float a = rot + fi * 2.3999632;               // golden-angle spiral around the normal
      float cz = mix(0.22, 1.0, (fi + 0.5) / 12.0); // more samples close to the normal
      float sr = sqrt(max(0.0, 1.0 - cz * cz));
      vec3 k = t * (cos(a) * sr) + b * (sin(a) * sr) + n * cz;
      float sc = (i % 3 == 0) ? 0.32 : ((i % 3 == 1) ? 0.64 : 1.0);
      vec3 sp = vpos + k * (radius * sc);
      vec4 clip = uProj * vec4(sp, 1.0);
      vec2 suv = clip.xy / max(clip.w, 1.0e-5) * 0.5 + 0.5;
      if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) continue;
      float sd = texture2D(uDepth, suv).x;
      vec4 sv = uInvProj * vec4(suv * 2.0 - 1.0, sd * 2.0 - 1.0, 1.0);
      sv /= sv.w;
      float range = smoothstep(0.0, 1.0, radius / max(0.0001, abs(sv.z - vpos.z)));
      occ += (sv.z >= sp.z + 0.035 ? 1.0 : 0.0) * range;
    }
    return 1.0 - clamp(occ / 12.0 * 1.45, 0.0, 0.78) * uAO;
  }

  void main() {
    vec3 scene = texture2D(uScene, vUv).rgb;
    float depth = texture2D(uDepth, vUv).x;
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 view = uInvProj * vec4(ndc, depth * 2.0 - 1.0, 1.0);
    view /= view.w;
    vec3 world = (uCamWorld * vec4(view.xyz, 1.0)).xyz;
    // Ambient occlusion on the air-side near scene only (the ship's recesses,
    // deck and rigging). Plants and the seabed seen through the water write depth
    // as silhouettes, so occluding them would ring their outlines with dark halos.
    scene *= mix(1.0, ambientOcclusion(view.xyz, depth), smoothstep(-0.15, 0.6, world.y));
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
    float tStart = 1.0;
    // Clip the walk to the layer where the mist actually lives (it is spent by
    // 5.8 scale heights). A ray climbing out of the layer stops at its top, and a
    // ray above the layer looking up sees no mist at all. Without this, an upward
    // ray still marched hundreds of metres into empty air, and whichever slice a
    // pixel's jitter happened to land back down in the layer decided whether that
    // pixel saw fog - speckling the sky in storm.
    float yTop = 5.8 * uHeight;
    if (dir.y > 1.0e-4) {
      tEnd = min(tEnd, max((yTop - uCamPos.y) / dir.y, 0.0));
    } else if (dir.y < -1.0e-4 && uCamPos.y > yTop) {
      tStart = max(tStart, (yTop - uCamPos.y) / dir.y);
    }
    if (uDensity > 1.0e-5 && tEnd > tStart) {
      const int STEPS = FOG_STEPS;
      float span = tEnd - tStart;
      float invH = 1.0 / uHeight;
      float slope = dir.y * invH;            // height exponent per metre travelled
      float mu = dot(dir, uSunDir);
      // Forward scattering: a warm glow looking toward the sun, soft light elsewhere.
      float phase = 0.42 + 2.1 * pow(max(mu, 0.0), 6.0) + 0.55 * pow(max(mu, 0.0), 2.0);
      vec3 light = uFogColor * 0.90 + uSunColor * (0.17 * phase) + uFlashColor * min(uFlash * 0.18, 0.26);
      float T = 1.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < STEPS; i++) {
        // Quadratic slice spacing: short slices near the eye where the light still
        // gets through, longer ones far out where the mist has already swallowed the
        // scene. Slices are deterministic (no per-pixel jitter) and the height falloff
        // exp(-y / uHeight) is integrated exactly across each slice, so the grain is
        // gone even in a dense storm.
        float u0 = float(i) / float(STEPS), u1 = float(i + 1) / float(STEPS);
        float ta = tStart + span * u0 * u0;
        float tb = tStart + span * u1 * u1;
        float ya = max(uCamPos.y + dir.y * ta, 0.0);
        float yb = max(uCamPos.y + dir.y * tb, 0.0);
        float e0 = exp(-ya * invH), e1 = exp(-yb * invH);
        float hInt = abs(slope) > 1.0e-4 ? (e0 - e1) / slope : e0 * (tb - ta);
        float tm = 0.5 * (ta + tb);
        vec3 pm = uCamPos + dir * tm;
        pm.y = max(pm.y, 0.0);
        float ext = uDensity * bankFactor(pm) * max(hInt, 0.0);
        float stepT = exp(-ext);
        acc += T * (1.0 - stepT) * light;
        T *= stepT;
      }
      col = scene * T + acc;
    }
    gl_FragColor = vec4(max(col, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = filmGrade(gl_FragColor.rgb, vUv);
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
    uProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
    uCamPos: { value: new THREE.Vector3() },
    uAO: { value: 1 },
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
  let scale = 1;             // player fog slider: 0 = no mist, 1 = weather's own level, up to 3
  const wind = new THREE.Vector2(0, 0);

  /** Blend the fog in with weather, sun, wind and lightning; returns its strength. */
  function update(dt, camera, sky, weather, windX = 0, windZ = 0, under = 0) {
    const step = clamp(dt, 0, 0.08);
    const rain = weather ? weather.rain || 0 : 0;
    const storm = weather ? weather.storm || 0 : 0;
    const target = (FOG_CLEAR + rain * FOG_RAIN + storm * FOG_STORM) * scale;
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
    // Light graphics tiers skip the thin clear-day haze, unless the player has turned
    // the fog slider up beyond the weather's own level.
    if (!clearPass && clearAir && scale < 1.05) return false;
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

  /** Player fog slider: scales the weather's own density (0 = off, 1 = normal, 3 = thick). */
  function setScale(v) {
    scale = clamp(Number.isFinite(v) ? v : 1, 0, 3);
  }

  /** Graphics tier: march steps, whether clear air runs the pass, and AO strength. */
  function setQuality({ steps: s = steps, clearPass: c = clearPass, ao: a = uniforms.uAO.value } = {}) {
    if (s !== steps) {
      steps = s;
      material.defines.FOG_STEPS = s;
      material.needsUpdate = true;
    }
    clearPass = c;
    uniforms.uAO.value = clamp(Number.isFinite(a) ? a : 1, 0, 1.5);
  }

  /** Called by the frame loop before rendering: camera matrices + clock. */
  function setFrame(camera, time) {
    camera.updateMatrixWorld();
    uniforms.uTime.value = time;
    uniforms.uInvProj.value.copy(camera.projectionMatrixInverse);
    uniforms.uProj.value.copy(camera.projectionMatrix);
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
    setScale,
    get steps() { return steps; },
    get clearPass() { return clearPass; },
    get ao() { return uniforms.uAO.value; },
    get scale() { return scale; },
    get density() { return density * strength; },
    get strength() { return strength; },
    get active() { return density * strength >= 0.00004; },
    get height() { return FOG_HEIGHT; },
  };
}

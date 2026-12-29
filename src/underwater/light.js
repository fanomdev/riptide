/**
 * Water-column light shared by the dive view (ported from the Blue Hour light model):
 *
 *  - a drifting swell of four warped sines, laid across the sun direction;
 *  - a finer caustic web multiplied inside the beam march;
 *  - shaftLightAt(p): beam brightness at a world point, used by the 26-step ray march
 *    and by every fish so it brightens as it crosses a shaft;
 *  - underside(p): height and slope of the same swell for the rippling surface seen
 *    from below.
 *
 * LIGHT_GLSL only defines functions. The shader that includes it declares:
 *   uniform float uTime; uniform vec3 uSunDir; uniform float uSurfaceY;
 *   uniform int uPattern; uniform int uCausticMode;
 */
import * as THREE from 'three';

export const RAY_STEPS = 26;
export const RAY_NEAR = 2.2;
export const RAY_FAR = 54.0;
export const RAY_COLOR = [0.16, 0.40, 0.47];
export const RAY_GAIN = 1.7;
export const RAY_SIGMA = 0.030;
export const FISH_KEY_BASE = 0.92;
export const FISH_KEY_SHAFT = 1.5;
export const SURFACE_Y = 0.0;          // Riptide's mean sea level

export const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const LIGHT_GLSL = /* glsl */ `
  // Four warped sines. Cross-sun axis is stretched 1.3x.
  float swellRaw(vec2 p, float t, vec3 sd) {
    vec2 sxz = normalize(sd.xz + vec2(1e-4, 0.0));
    vec2 cr = vec2(-sxz.y, sxz.x);
    vec2 q = vec2(dot(p, cr), dot(p, sxz)) * 0.806;
    float s = 0.0;
    s += 1.00 * sin(q.x + t * 0.42);
    s += 0.62 * sin(q.y + 0.22 * q.x - t * 0.31 + 1.7 + 0.70 * sin(q.x * 0.35 + t * 0.13));
    s += 0.46 * sin(1.25 * (-0.62 * q.x + 0.78 * q.y) + t * 0.53 + 2.9 + 0.80 * sin(q.y * 0.30 - t * 0.11));
    s += 0.32 * sin(1.45 * (1.30 * q.x - 1.05 * q.y) + t * 0.66 + 4.1 + 0.50 * sin((q.x + q.y) * 0.50 + t * 0.19));
    return s * 0.4167;
  }

  // Sparse peaks: smoothstep(-0.05, 1, s)^2. Ridge web: ropes on the crossings.
  float swellShape(vec2 p, float t, vec3 sd) {
    float s = swellRaw(p, t, sd);
    if (uPattern == 0) {
      float m = smoothstep(-0.05, 1.0, s);
      return m * m;
    }
    float r = 1.0 - clamp(abs(s) * 2.3, 0.0, 1.0);
    return pow(r, 5.0) * 1.35;
  }

  // Finer caustic network laid over the swell: rope-thin bright lines that read as
  // rippling inside a beam rather than as noise.
  float causticWeb(vec2 p, float t) {
    vec2 q = p * 0.34;
    float a = sin(q.x * 1.7 + 1.3 * sin(q.y * 1.5 + t * 0.55) + t * 0.85);
    float b = sin(q.y * 1.9 + 1.2 * sin(q.x * 1.3 - t * 0.45) - t * 0.70);
    float c = sin((q.x + q.y) * 2.3 + 1.5 * sin((q.x - q.y) * 1.1 + t * 0.30) + t * 1.05);
    float web = 1.0 - clamp(abs(a * b) * 0.80 + abs(c) * 0.20, 0.0, 1.0);
    return pow(web, 6.0) * 3.2;
  }

  // Where the sun ray through p meets the surface.
  vec2 sunSurfacePoint(vec3 p, vec3 sd) {
    float k = (uSurfaceY - p.y) / max(sd.y, 0.12);
    return p.xz + sd.xz * k;
  }

  // Slanted sheets of sunlight. The bands run across the sun azimuth, so in the water
  // column each one is a long slab hanging along the sun direction: the classic diagonal
  // god rays. Two scales (broad sheets + thin streaks) broken along the sun azimuth so
  // they read as shafts, never as round blobs that pop as the camera turns.
  float beamShape(vec2 sp, float t, vec3 sd) {
    vec2 sxz = normalize(sd.xz + vec2(1e-4, 0.0));
    vec2 cr = vec2(-sxz.y, sxz.x);
    float u = dot(sp, cr);
    float v = dot(sp, sxz);
    // Almost straight bands: only a slow, small bow so shafts sway rather than curl
    // into arcs. Bands run along the sun azimuth, so from any angle they read as
    // diagonal sheets hanging in the water, not rings.
    float w1 = u * 0.40 + sin(v * 0.055 + t * 0.08) * 0.16 + t * 0.025;
    float bands = smoothstep(0.18, 0.88, 0.5 + 0.5 * sin(w1 * 2.0 + 1.1));
    float w2 = u * 0.74 - sin(v * 0.07 - t * 0.10) * 0.12 + t * 0.04 + 1.9;
    float thin = smoothstep(0.55, 0.95, 0.5 + 0.5 * sin(w2 * 2.4));
    float gaps = 0.32 + 0.68 * smoothstep(-0.45, 0.65, sin(v * 0.085 + u * 0.04 + t * 0.07 + 0.8));
    return (bands * 0.58 + thin * bands * 0.80 + thin * 0.20) * gaps;
  }


  // Surface source of a beam (no thickness term). Up close the water uses the same
  // pattern for the volume march, the fish key and the seabed lanes.
  float shaftSource(vec2 sp, float t, vec3 sd) {
    return beamShape(sp, t, sd);
  }

  // Beam brightness at a point in the water column.
  float shaftLightAt(vec3 p) {
    vec3 sd = normalize(uSunDir);
    vec2 sp = sunSurfacePoint(p, sd);
    float below = 1.0 - smoothstep(uSurfaceY - 0.5, uSurfaceY + 1.0, p.y);
    float depthAtten = exp(-max(uSurfaceY - p.y, 0.0) * 0.020);
    return shaftSource(sp, uTime, sd) * depthAtten * below;
  }

  // Rippling underside: height and slope of the same swell, for the surface.
  vec4 underside(vec2 p, float t, vec3 sd) {
    float e = 0.35;
    float h = swellRaw(p, t, sd);
    float hx = swellRaw(p + vec2(e, 0.0), t, sd);
    float hz = swellRaw(p + vec2(0.0, e), t, sd);
    return vec4(h, (hx - h) / e, (hz - h) / e, 0.0);
  }
`;

/** Uniforms shared by the ray march, the overlay and the fish key. */
export function createLightUniforms() {
  return {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 0.4, -1).normalize() },
    uPattern: { value: 0 },      // 0 sparse peaks, 1 ridge web
    uCausticMode: { value: 0 },  // 0 inside the march, 1 painted on screen
    uSurfaceY: { value: SURFACE_Y },
    uRayTex: { value: null },
    uRayRes: { value: new THREE.Vector2(2, 2) },
    uCamPos: { value: new THREE.Vector3() },
    uCamWorld: { value: new THREE.Matrix3() },
    uTanHalfFov: { value: Math.tan((50 * Math.PI) / 360) },
    uAspect: { value: 1 },
    uRayMix: { value: 1 },
    uRayGold: { value: 0 },      // 0 cool daylight shafts .. 1 golden-hour shafts
  };
}

// 26 samples, geometric spacing 4 -> 54 units, dense near the camera. Each ray
// climbs the water column along the sun to the drifting swell at the surface.
const RAY_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform float uSurfaceY;
  uniform int uPattern;
  uniform int uCausticMode;
  uniform vec3 uCamPos;
  uniform mat3 uCamWorld;
  uniform float uTanHalfFov;
  uniform float uAspect;
  uniform vec2 uRayRes;
  uniform float uRayGold;
  ${LIGHT_GLSL}

  const int STEPS = 26;
  const float RAY_NEAR = 2.2;
  const float RAY_FAR = 54.0;
  const float RAY_SIGMA = 0.045;
  const vec3 RAY_COLOR = vec3(0.16, 0.40, 0.47);
  const float RAY_GAIN = 1.7;

  void main() {
    vec2 ndc = vUv * 2.0 - 1.0;
    vec3 rdCam = normalize(vec3(ndc.x * uAspect * uTanHalfFov, ndc.y * uTanHalfFov, -1.0));
    vec3 rd = normalize(uCamWorld * rdCam);
    vec3 sd = normalize(uSunDir);

    // Forward-scattering phase: 0.7 + 0.85 mu^5 + 0.40 mu^40. Blue Hour never points the
    // camera at the sun, so its full-strength near-sun terms (1.1 / 0.9) can stay; the
    // dive camera can look straight up, where those same terms wash the frame white.
    float mu = max(dot(rd, sd), 0.0);
    float phase = 0.55 + 0.60 * pow(mu, 6.0) + 0.22 * pow(mu, 40.0);

    float ratio = pow(RAY_FAR / RAY_NEAR, 1.0 / float(STEPS));
    float T = 1.0;
    float acc = 0.0;

    for (int i = 0; i < STEPS; i++) {
      float t = RAY_NEAR * pow(ratio, float(i) + 0.5);
      float dt = t * (1.0 - 1.0 / ratio);
      if (i == STEPS - 1) dt += RAY_FAR - t;
      vec3 p = uCamPos + rd * t;
      float light = shaftLightAt(p);
      acc += T * light * dt;
      T *= exp(-RAY_SIGMA * dt);
    }
    acc *= RAY_SIGMA * phase;

    // Blend into the sun's glow as the ray points at it. Eased from Blue Hour's 0.70 for
    // the same reason: a dive camera looking up should see the sun disc and beams, not a
    // screen-filling haze.
    float sunward = pow(mu, 9.0);
    acc += sunward * 0.16;

    // Golden hour: the beams warm from teal daylight to low amber sun.
    vec3 rayTint = mix(RAY_COLOR, vec3(0.62, 0.36, 0.12), clamp(uRayGold, 0.0, 1.0));
    vec3 col = rayTint * RAY_GAIN * acc;
    gl_FragColor = vec4(col, 1.0);
  }
`;

export function createRayMaterial(light) {
  return new THREE.ShaderMaterial({
    name: 'GodRayMarch',
    uniforms: {
      uTime: light.uTime, uSunDir: light.uSunDir, uSurfaceY: light.uSurfaceY,
      uPattern: light.uPattern, uCausticMode: light.uCausticMode,
      uCamPos: light.uCamPos, uCamWorld: light.uCamWorld, uTanHalfFov: light.uTanHalfFov,
      uAspect: light.uAspect, uRayRes: light.uRayRes, uRayGold: light.uRayGold,
    },
    vertexShader: QUAD_VERT,
    fragmentShader: RAY_FRAG,
    depthTest: false,
    depthWrite: false,
  });
}

// Adds the marched shafts over the dive view. Five-tap tent upsamples the half-res
// march, then ACES + sRGB so the additive layer sits cleanly over the picture.
export const RAY_OVERLAY_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D uRayTex;
  uniform vec2 uRayRes;
  uniform float uRayMix;

  void main() {
    vec2 px = 1.0 / max(uRayRes, vec2(1.0));
    vec2 ruv = vUv;
    vec3 rays = texture2D(uRayTex, ruv).rgb * 0.4;
    rays += texture2D(uRayTex, ruv + vec2(px.x, px.y) * 0.75).rgb * 0.15;
    rays += texture2D(uRayTex, ruv + vec2(-px.x, px.y) * 0.75).rgb * 0.15;
    rays += texture2D(uRayTex, ruv + vec2(px.x, -px.y) * 0.75).rgb * 0.15;
    rays += texture2D(uRayTex, ruv + vec2(-px.x, -px.y) * 0.75).rgb * 0.15;
    rays *= uRayMix;
    // Soft shoulder on the additive layer: a bright sun glare compresses instead of
    // stacking on the already tone-mapped picture and clipping to white.
    float peak = max(rays.r, max(rays.g, rays.b));
    rays *= 1.0 / (1.0 + 0.45 * peak);
    gl_FragColor = vec4(max(rays, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

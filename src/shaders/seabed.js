import { LIGHT_GLSL } from '../underwater/light.js';

export const SEABED_VERT = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

export const SEABED_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorld;
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunPower;
  uniform vec3 uHorizon;
  uniform vec3 uDeepColor;
  uniform float uFlash;
  uniform vec3 uFlashColor;
  // Shared water-column light (underwater/light.js): god rays reaching the floor.
  uniform float uSurfaceY;
  uniform int uPattern;
  uniform int uCausticMode;
  ${LIGHT_GLSL}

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
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * vnoise(p); p = p * 2.03 + vec2(5.2, 1.3); a *= 0.5; }
    return v;
  }
  float causticLayer(vec2 p, float t) {
    vec2 q = p;
    float a = sin(q.x * 1.3 + t * 0.7) + sin(q.y * 1.7 - t * 0.5 + 1.3);
    q = mat2(0.8, -0.6, 0.6, 0.8) * q * 1.37;
    float b = sin(q.x * 1.1 - t * 0.6 + 2.1) + sin(q.y * 1.5 + t * 0.45 + 0.4);
    float c = abs(a * 0.55 + b * 0.45);
    return pow(1.0 - clamp(c * 0.62, 0.0, 1.0), 5.0);
  }

  void main() {
    vec2 p = vWorld.xz;
    vec3 V = normalize(cameraPosition - vWorld);
    float dist = length(cameraPosition - vWorld);

    // Sand ripples + gravel.
    float grain = fbm(p * 2.6) * 0.65 + fbm(p * 11.0) * 0.35;
    float ripple = sin(p.x * 1.4 + fbm(p * 0.25) * 5.0) * 0.5 + 0.5;
    vec3 sand = mix(vec3(0.085, 0.155, 0.185), vec3(0.30, 0.30, 0.215), grain * 0.7 + ripple * 0.3);

    // Seagrass / rock patches.
    float moss = smoothstep(0.56, 0.72, fbm(p * 0.085 + 7.2));
    vec3 grass = mix(vec3(0.012, 0.065, 0.06), vec3(0.03, 0.12, 0.09), grain);
    vec3 albedo = mix(sand, grass, moss * 0.8);

    float sun = max(uSunDir.y, 0.0);
    vec3 skyLight = mix(uHorizon, vec3(0.08, 0.35, 0.55), 0.45);
    float caust = causticLayer(p * 0.55, uTime) * 0.7 + causticLayer(p * 0.92 + 4.0, uTime * 0.83) * 0.5;
    caust *= smoothstep(0.25, 0.75, fbm(p * 0.4 + 2.0)) * (1.0 - moss * 0.6);
    vec3 light = skyLight * 1.25 + uSunColor * (sun * uSunPower * (0.30 + caust * 1.25));
    // God rays reaching the seabed: the same beams that light the water column and
    // key the fish, thrown onto the floor as moving lanes of sun while diving.
    float under = 1.0 - smoothstep(uSurfaceY - 0.4, uSurfaceY + 0.4, cameraPosition.y);
    float shaft = shaftLightAt(vWorld) * under;
    light += uSunColor * (sun * uSunPower * shaft * 0.60);
    // Lightning flash pours cold light straight down through the water.
    light += uFlashColor * uFlash * 2.4;
    vec3 col = albedo * light;

    // Absorb red light with depth into the view direction, then blue haze.
    float path = clamp((vWorld.y + 7.5 + 3.0) * 0.3, 0.0, 1.0);
    float absorb = exp(-dist * 0.05);
    col = mix(uDeepColor * 0.7, col, 0.42 + 0.58 * absorb);
    float fog = 1.0 - exp(-dist * 0.021);
    col = mix(col, uDeepColor * 0.85, clamp(fog, 0.0, 0.95));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

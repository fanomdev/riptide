/**
 * Shared wave table. The exact same components drive the GPU surface,
 * the CPU buoyancy sampler and the underwater camera, so float behaviour
 * always agrees with what the player can see.
 */
import { clamp } from './math.js';

export const GRAVITY = 9.81;
export const WATER_DENSITY = 1000;
// The sea is open and deep: the floor sits far below so no bottom or rock ever shows through.
export const SEABED_Y = -46;

// dir angle (rad), wavelength (m), amplitude at sea-state 1 (m), crest sharpness, phase offset
const SWELL_ROWS = [
  [-0.34, 96.0, 0.62, 1.45, 0.2],
  [ 0.27, 69.0, 0.46, 1.70, 1.7],
  [-0.65, 48.0, 0.33, 1.35, 3.1],
  [ 0.55, 34.0, 0.24, 1.85, 4.4],
  [-0.10, 24.0, 0.17, 1.50, 0.9],
  [ 0.80, 17.0, 0.12, 1.65, 2.5],
  [-0.50, 12.0, 0.085, 1.40, 5.2],
  [ 0.35, 8.2, 0.058, 1.75, 3.8],
  [-0.85, 5.6, 0.038, 1.50, 1.2],
  [ 0.05, 3.9, 0.024, 1.60, 4.9],
];

export const BASE_WIND_ANGLE = 0.24;

export const SWELL = SWELL_ROWS.map(([angle, wavelength, amp, sharp, phase]) => ({
  angle, wavelength, amp, sharp, phase,
  k: (2 * Math.PI) / wavelength,
  omega: Math.sqrt(GRAVITY * ((2 * Math.PI) / wavelength)),
}));

// Ripple-only wavelets: they live in the normal map, not in the displaced geometry.
const DETAIL_ROWS = [];
{
  const dirs = [-0.9, -0.45, 0.1, 0.55, 1.0, 0.3, -0.2, 0.75, -0.65, 0.45, -0.05, 0.9];
  for (let i = 0; i < dirs.length; i++) {
    const wavelength = 3.8 * Math.pow(0.76, i);
    DETAIL_ROWS.push({
      angle: BASE_WIND_ANGLE + dirs[i],
      wavelength,
      amp: 0.011 * Math.pow(0.9, i),
      phase: i * 1.618,
      k: (2 * Math.PI) / wavelength,
      omega: Math.sqrt(GRAVITY * (2 * Math.PI) / wavelength),
    });
  }
}
export const DETAIL = DETAIL_ROWS;

// Wave-violence curve: 0.05 is glassy, 1.0 is the old moderate sea (gain 0.82),
// and 2.0 builds very large, steep swells (gain ~2.2).
export function seaAmplitude(seaState) {
  return 0.035 + 0.785 * Math.pow(Math.max(0, seaState), 1.45);
}

/** Ambient ocean height at a world xz position. */
export function ambientHeight(x, z, time, seaState) {
  const gain = seaAmplitude(seaState);
  let h = 0;
  for (let i = 0; i < SWELL.length; i++) {
    const w = SWELL[i];
    const dx = Math.cos(w.angle), dz = Math.sin(w.angle);
    const s = 0.5 + 0.5 * Math.sin((dx * x + dz * z) * w.k - w.omega * time + w.phase);
    h += w.amp * gain * (2 * Math.pow(s, w.sharp) - 1);
  }
  return h;
}

/**
 * CPU twin of the shader's ambientWave(): height plus analytic slope (dh/dx, dh/dz)
 * for the same swell table and amplitude gain. The kelp spring simulation samples this
 * so the forest is driven by the visible surface waves rather than a looping animation.
 */
export function ambientWaveAt(x, z, time, gain) {
  let height = 0, sx = 0, sz = 0;
  for (let i = 0; i < SWELL.length; i++) {
    const w = SWELL[i];
    const dx = Math.cos(w.angle), dz = Math.sin(w.angle);
    const ph = (dx * x + dz * z) * w.k - w.omega * time + w.phase;
    const s = Math.max(0.5 + 0.5 * Math.sin(ph), 0.0001);
    const c = Math.cos(ph);
    height += w.amp * gain * (2 * Math.pow(s, w.sharp) - 1);
    const sl = w.amp * gain * w.sharp * Math.pow(s, w.sharp - 1) * c * w.k;
    sx += dx * sl;
    sz += dz * sl;
  }
  return { height, sx, sz };
}

/** Ambient water surface velocity (vertical), used by floaters for added-mass drag. */
export function ambientVerticalVelocity(x, z, time, seaState) {
  const e = 1 / 60;
  const a = ambientHeight(x, z, time, seaState);
  const b = ambientHeight(x, z, time + e, seaState);
  return (b - a) / e;
}

/** Surface current from the breaking swell direction. */
export function surfaceCurrent(seaState) {
  const speed = 0.18 + seaState * 0.22;
  return { x: Math.cos(BASE_WIND_ANGLE - 0.18) * speed, z: Math.sin(BASE_WIND_ANGLE - 0.18) * speed };
}

/** GLSL source for the ambient wave helpers, generated from the table above. */
export function waveGLSL() {
  const swellMacro = SWELL.map((w) => `  SWELL_WAVE(${w.angle.toFixed(6)}, ${w.k.toFixed(6)}, ${w.omega.toFixed(6)}, ${w.amp.toFixed(6)}, ${w.sharp.toFixed(3)}, ${w.phase.toFixed(3)})`).join('\n');
  const detailMacro = DETAIL.map((w) => `  ADD_DETAIL(${w.angle.toFixed(6)}, ${w.k.toFixed(6)}, ${w.omega.toFixed(6)}, ${w.amp.toFixed(6)}, ${w.phase.toFixed(3)})`).join('\n');
  const breakMacro = SWELL.map((w) => `  BREAK_WAVE(${w.angle.toFixed(6)}, ${w.k.toFixed(6)}, ${w.omega.toFixed(6)}, ${w.amp.toFixed(6)}, ${w.sharp.toFixed(3)}, ${w.phase.toFixed(3)})`).join('\n');
  return /* glsl */ `
float swellSharp(float s, float sharp, float amp, float gain) {
  return amp * gain * (2.0 * pow(max(s, 0.0001), sharp) - 1.0);
}
float swellSlope(float s, float sharp, float c, float amp, float gain) {
  return amp * gain * sharp * pow(max(s, 0.0001), sharp - 1.0) * c;
}

// Evaluates ambient height AND analytic slope (dh/dx, dh/dz) for the swell.
float ambientWave(vec2 p, float t, float gain, out vec2 slope) {
  float h = 0.0;
  slope = vec2(0.0);
  #define SWELL_WAVE(ANG, KK, OO, AA, SH, PH) { \\
    vec2 d = vec2(cos(ANG), sin(ANG)); \\
    float ph = dot(d, p) * KK - OO * t + PH; \\
    float c = cos(ph); \\
    float s = 0.5 + 0.5 * sin(ph); \\
    h += swellSharp(s, SH, AA, gain); \\
    slope += d * swellSlope(s, SH, c, AA, gain) * KK; \\
  }
${swellMacro}
  #undef SWELL_WAVE
  return h;
}

float ambientHeightOnly(vec2 p, float t, float gain) {
  float h = 0.0;
  #define SWELL_WAVE(ANG, KK, OO, AA, SH, PH) { \\
    vec2 d = vec2(cos(ANG), sin(ANG)); \\
    float s = 0.5 + 0.5 * sin(dot(d, p) * KK - OO * t + PH); \\
    h += swellSharp(s, SH, AA, gain); \\
  }
${swellMacro}
  #undef SWELL_WAVE
  return h;
}

// Crest-breaking index: rises toward 1 where the strongest swells pile up in phase and
// falls toward 0 in the troughs. It is built from the exact same phases as ambientWave,
// so whitecaps formed from it sit on the real crests and travel at the swell speed.
float breakerIndex(vec2 p, float t) {
  float num = 0.0;
  float den = 0.0;
  #define BREAK_WAVE(ANG, KK, OO, AA, SH, PH) { \\
    vec2 d = vec2(cos(ANG), sin(ANG)); \\
    float s = 0.5 + 0.5 * sin(dot(d, p) * KK - OO * t + PH); \\
    num += AA * pow(max(s, 0.0001), SH * 2.1); \\
    den += AA; \\
  }
${breakMacro}
  #undef BREAK_WAVE
  return num / den;
}

// High-frequency capillary wavelets, faded analytically as a pixel covers more than a wavelength.
#define ADD_DETAIL(ANG, KK, OO, AA, PH) { \\
  vec2 d = vec2(cos(ANG), sin(ANG)); \\
  float ph = dot(d, p) * KK - OO * t + PH; \\
  float atten = exp(-KK * KK * foot * foot * 0.16) * exp(-KK * foot * 0.24); \\
  slope += d * (AA * gain * KK * cos(ph)) * atten; \\
}
void detailSlope(vec2 p, float t, float gain, float foot, inout vec2 slope) {
${detailMacro}
}
#undef ADD_DETAIL
`;
}

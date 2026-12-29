/** Procedural sky dome: atmosphere, cumulus field, sun disc and crepuscular shafts. */
export const SKY_VERT = /* glsl */ `
  out vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const SKY_FRAG = /* glsl */ `
  precision highp float;
  in vec3 vDir;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform float uTime;
  uniform float uCloudCover;
  uniform float uRayStrength;
  uniform float uExposure;
  uniform float uOvercast;
  uniform float uDark;
  uniform float uSunVis;
  uniform float uSunCloud;     // cloud transmittance toward the sun (CPU mirror, see sky.js)
  uniform float uFlash;
  uniform vec3 uFlashDir;
  uniform vec3 uFlashColor;
  uniform float uUnderwater;   // 0 above water .. 1 below (see underwater.js)
  uniform vec3 uUnderColor;    // underwater haze colour the dome fades into
  uniform float uNight;        // 0 day .. 1 full night (see sky.js)
  uniform vec3 uMoonDir;
  uniform vec3 uMoonColor;
  uniform highp sampler3D uCloudNoise;
  uniform float uCloudSteps;
  uniform vec3 uCamPos;       // camera world position: the cloud deck is world-anchored
  uniform float uCloudDrift;  // cloud wind drift, metres per second
  out vec4 fragColor;
  #define gl_FragColor fragColor

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0, a = 0.52;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += a * vnoise(p);
      p = rot * p * 2.03 + vec2(7.3, 2.1);
      a *= 0.5;
    }
    return v;
  }

  // One layer of stars on a direction-mapped grid: each cell holds at most one star, a
  // pinpoint with a very tight glow. Magnitudes follow a steep power law, so most are faint
  // specks and only a few burn bright. Returns (brightness, hue 0 = cool … 1 = warm).
  vec2 starLayer(vec3 d, float scale, float seed, float size) {
    vec2 uv = vec2(atan(d.z, d.x), asin(clamp(d.y, -1.0, 1.0))) * scale;
    vec2 cell = floor(uv);
    vec2 f = fract(uv) - 0.5;
    float h = hash21(cell + seed);
    float present = step(0.84, h);
    vec2 sp = (vec2(hash21(cell + seed + 3.7), hash21(cell + seed + 9.1)) - 0.5) * 0.60;
    float dist = length(f - sp);
    float mag = pow(hash21(cell + seed + 17.3), 3.6);
    float radius = size * (0.50 + 0.85 * mag);
    float r2 = dist * dist / (radius * radius);
    float core = exp(-r2) + 0.10 * mag * exp(-r2 * 0.12);
    float tw = 0.78 + 0.22 * sin(uTime * (1.3 + h * 3.4) + h * 61.0);
    return vec2(present * (0.16 + 1.05 * mag) * core * tw, hash21(cell + seed + 23.9));
  }

  // ---- Volumetric cumulus: a raymarched 3D deck ----
  // The clouds live in a slab above the sea. A tileable 3D noise volume (baked in
  // cloudNoise.js: R broad fbm, G mid fbm, B Worley billows, A fine wisps) builds the
  // lumpy shapes, erodes their edges, and feeds a 3-tap light march for self-shadowing.
  const float CLOUD_BASE = 560.0;
  const float CLOUD_TOP = 1520.0;
  const float CLOUD_FAR = 26000.0;
  const float CLOUD_EXT = 0.0058;
  const float CLOUD_LSTEP = 130.0;
  // Longest march step (metres). A steep ray crosses the 960 m slab in well under one
  // period of the finest noise, so the full 72-step preset would sample the same air
  // again and again down its short path; steps never grow past this, while grazing
  // rays that cross many kilometres still take every one of the preset steps.
  const float CLOUD_STEP = 44.0;
  const float CLOUD_MIN_STEPS = 20.0;

  float hgPhase(float c, float g) {
    float g2 = g * g;
    float k = max(1.0 + g2 - 2.0 * g * c, 1e-4);
    return (1.0 - g2) / (12.566371 * k * sqrt(k));
  }

  // Mip level for a noise lookup whose sample footprint is foot metres and whose
  // coordinate scale is scale (tiles per metre, 64 texels per tile). Up to one base
  // texel per step stays at full detail; beyond that the lookup climbs the mip chain
  // so a long grazing step integrates the smooth low frequencies instead of aliasing
  // the fine octaves into stripes or dither grain.
  float cloudLod(float foot, float scale) {
    return max(0.0, log2(foot * scale * 64.0));
  }

  // detail: 1 on the main march, 0 for the light taps (no erosion). It fades with
  // distance so far grazing rays integrate the smooth shape, not the fine wisps.
  // soft: extra edge width in field units, grown with the step length so a step that
  // jumps across the cloud surface still lands mid-gradient instead of in or out.
  // foot: world-space footprint of this step (metres), sets the noise mip level.
  float cloudDensity(vec3 pos, float detail, float soft, float foot) {
    // The deck is fixed in world space and carried along by the wind, with a slow lift
    // so towers billow up over time instead of sliding past as a frozen picture.
    vec3 wind = vec3(0.90, 0.0, 0.44) * uCloudDrift;
    vec3 w = pos - wind * uTime + vec3(0.0, uTime * 1.5, 0.0);
    // Weather field: where the cumulus sit and the clear blue lanes between them.
    float wx = textureLod(uCloudNoise, vec3(w.x * 0.00018, 0.37, w.z * 0.00018), cloudLod(foot, 0.00018)).r;
    float cover = clamp(uCloudCover * mix(0.15, 1.28, smoothstep(0.36, 0.62, wx)) + uOvercast * 0.62, 0.0, 1.0);
    // Shape: broad bodies plus mid-frequency lumps, with a flat base and a rounded
    // top that only the tallest towers reach.
    vec3 q = vec3(w.x, w.y * 1.15, w.z) * 0.00050;
    float rb = textureLod(uCloudNoise, q, cloudLod(foot, 0.00050)).r;
    float gm = textureLod(uCloudNoise, q * 2.1 + vec3(0.23, 0.11, 0.61), cloudLod(foot, 0.00105)).g;
    float base = rb * 0.66 + gm * 0.34;
    float thr = mix(0.98, 0.50, cover);
    float edge = 0.055 + soft;
    // Early out for empty air before sampling the column base height: the base and
    // rounded top can add at most 0.40 and the billows 0.41, so where even all of that
    // stays under the threshold the field is exactly zero. Skips a texture tap on every
    // empty step (most of a clear-sky march) without changing any cloud pixel.
    if (base + 0.61 < thr - edge) return 0.0;
    // Every cumulus column has its own base height, so the deck never shows one flat
    // shelf line running across the horizon.
    float baseShift = (textureLod(uCloudNoise, vec3(w.x * 0.00018 + 0.53, 0.71, w.z * 0.00018 + 0.19), cloudLod(foot, 0.00018)).g - 0.5) * 0.18;
    float hf = clamp((pos.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE) - baseShift, 0.0, 1.0);
    float top = 1.0 - smoothstep(0.45, 1.0, hf);
    float bot = smoothstep(0.0, 0.09 + soft, hf);
    float lift = base + top * 0.26 + bot * 0.14 - 0.20;
    // Early out for empty air: the billows can raise the field by at most ~0.4.
    if (lift + 0.40 < thr - edge) return 0.0;
    // Cauliflower billows and fine wisps eat into the edges (main march only).
    if (detail > 0.01) {
      float bil = textureLod(uCloudNoise, w * 0.0011 + vec3(0.37, 0.61, 0.19), cloudLod(foot, 0.0011)).b;
      float fin = textureLod(uCloudNoise, w * 0.0026 + vec3(0.11, 0.43, 0.77), cloudLod(foot, 0.0026)).a;
      lift += detail * ((bil - 0.5) * 0.62 + (fin - 0.5) * 0.20);
    }
    return smoothstep(thr - edge, thr + edge, lift) * bot;
  }

  void main() {
    vec3 d = normalize(vDir);
    vec3 sun = normalize(uSunDir);
    float h = clamp(d.y, -0.2, 1.0);
    // Quick lift out of the horizon haze, then a deep blue dome.
    float lowLift = smoothstep(0.0, 0.085, h);
    float up = pow(clamp(h, 0.0, 1.0), 0.44);
    vec3 col = mix(uHorizon, mix(uHorizon, uZenith, 0.42), lowLift);
    col = mix(col, uZenith, smoothstep(0.05, 0.52, h) * 0.92);
    col = mix(col, uZenith * 1.06, up * 0.18);

    float sd = max(dot(d, sun), 0.0);
    float sunSide = smoothstep(-0.35, 0.95, dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(sun.x, 0.0, sun.z))));

    // Warm forward scattering hugging the sun only; keeps the rest of the sky blue.
    // The sun fades out behind rain and storm cloud (uSunVis).
    // A cloud over the sun cuts the light from that patch of sky.
    float sunCl = uSunCloud;
    col += uSunColor * vec3(1.0, 0.70, 0.42) * 0.085 * pow(sd, 5.0) * (0.30 + 0.70 * exp(-max(h, 0.0) * 5.0)) * uSunVis * mix(1.0, sunCl, 0.80);
    col += uSunColor * 0.11 * pow(sd, 30.0) * uSunVis * mix(1.0, sunCl, 0.90);
    col += uSunColor * 0.42 * pow(sd, 220.0) * uSunVis * sunCl;

    // Volumetric-looking shafts fanning out of the sun and falling toward the horizon.
    if (uRayStrength > 0.002) {
      vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), sun));
      vec3 upS = cross(sun, right);
      vec2 sp = vec2(dot(d, right), dot(d, upS));
      float theta = atan(sp.y, sp.x);
      float ang = acos(clamp(dot(d, sun), -1.0, 1.0));
      float spokeA = fbm(vec2(theta * 5.5 + 2.4, 1.7 + uTime * 0.004));
      float spokeB = fbm(vec2(theta * 13.0 - 4.0, 7.1 + uTime * 0.008));
      float fan = smoothstep(0.44, 0.80, spokeA * 0.68 + spokeB * 0.32);
      float fanMask = fan * exp(-ang * 1.55) * smoothstep(2.85, 0.35, ang);
      fanMask *= smoothstep(-0.02, 0.02, h);

      float az = atan(d.x, d.z);
      float sunAz = atan(sun.x, sun.z);
      float da = az - sunAz;
      float horizonFan = fbm(vec2(da * 16.0 + 3.0, 2.2 + uTime * 0.003));
      float horizonRays = smoothstep(0.47, 0.76, horizonFan) * exp(-abs(da) * 3.2);
      horizonRays *= smoothstep(-0.005, 0.025, h) * (1.0 - smoothstep(0.05, 0.42, h));
      float amount = (fanMask * 0.85 + horizonRays * 0.42) * uRayStrength * uSunVis * sunCl;
      col += uSunColor * vec3(1.0, 0.88, 0.70) * amount * (0.55 + 0.45 * sunSide);
    }

    // Sun disc + soft corona (kept above the horizon).
    float sunMask = smoothstep(-0.012, 0.02, sun.y) * uSunVis;
    float disc = smoothstep(0.99968, 0.99988, sd);
    col += uSunColor * (disc * 7.0 + pow(sd, 1400.0) * 2.2 + pow(sd, 160.0) * 0.55) * sunMask;

    // ---- Night sky: stars, a faint galactic band and the moon (all behind the clouds) ----
    vec3 md = normalize(uMoonDir);
    float mdot = max(dot(d, md), 0.0);
    float nightVis = 1.0 - smoothstep(0.30, 0.90, uOvercast * 0.85 + uDark * 0.9);
    if (uNight > 0.001) {
      // Extinction: stars near the horizon dim into the haze, and twinkle more there.
      float air = smoothstep(0.015, 0.30, d.y);
      float starMask = uNight * smoothstep(0.015, 0.14, d.y) * nightVis;
      vec2 s1 = starLayer(d, 26.0, 1.0, 0.060);
      vec2 s2 = starLayer(d, 54.0, 5.3, 0.070);
      vec2 s3 = starLayer(d, 112.0, 9.9, 0.085);
      float stars = s1.x + s2.x * 0.62 + s3.x * 0.34;
      vec3 warm = vec3(1.00, 0.86, 0.70), cool = vec3(0.72, 0.84, 1.00), white = vec3(0.94, 0.96, 1.0);
      vec3 starCol = mix(mix(white, cool, smoothstep(0.45, 0.15, s1.y)), warm, smoothstep(0.72, 0.95, s1.y));
      // Galactic band: an irregular, clumpy river of faint stars split by a dark dust lane.
      float az = atan(d.z, d.x);
      float warp = fbm(vec2(az * 1.1 + 2.0, d.y * 1.8 + 4.0)) - 0.5;
      float bandC = d.y - 0.30 * sin(az + 0.8) - 0.04 + warp * 0.26;
      float width = 0.070 + 0.050 * fbm(vec2(az * 2.2, 3.1));
      float band = exp(-bandC * bandC / (width * width));
      float clump = fbm(vec2(az * 4.5 + 1.3, d.y * 7.0 + 5.7));
      float dustN = fbm(vec2(az * 7.0 + 9.0, d.y * 16.0 + 2.0));
      float lane = exp(-bandC * bandC / 0.0016) * smoothstep(0.40, 0.68, dustN);
      float milky = band * (0.22 + 0.95 * smoothstep(0.34, 0.80, clump)) * (1.0 - 0.75 * lane);
      vec3 mwCol = mix(vec3(0.30, 0.40, 0.68), vec3(0.62, 0.58, 0.70), smoothstep(0.38, 0.76, clump));
      col += mwCol * milky * 0.045 * starMask;
      // Dense faint star dust thickens inside the band.
      vec2 sd2 = starLayer(d, 190.0, 13.1, 0.10);
      col += vec3(0.72, 0.80, 1.0) * sd2.x * (0.20 + 0.80 * milky) * starMask * 0.42;
      col += starCol * stars * mix(0.42, 1.15, air) * starMask * 1.35;
    }
    // Gibbous moon: a tight glare and a soft aureole, a lit face with darker maria, and a
    // curved terminator that bows toward the night side.
    {
      vec3 mr = normalize(cross(vec3(0.0, 1.0, 0.0), md));
      vec3 mu = cross(md, mr);
      float R = 0.020;
      vec2 mp = vec2(dot(d, mr), dot(d, mu)) / R;
      float rr = length(mp);
      float moonVis = (1.0 - smoothstep(0.30, 0.85, uOvercast + uDark * 1.1)) * smoothstep(-0.01, 0.05, d.y) * uNight;
      float halo = pow(mdot, 5200.0) * 0.50 + pow(mdot, 520.0) * 0.15 + pow(mdot, 46.0) * 0.028;
      col += uMoonColor * halo * moonVis;
      if (rr < 1.03) {
        float disc = 1.0 - smoothstep(0.94, 1.0, rr);
        float phase = smoothstep(-0.07, 0.07, mp.x * 0.92 + 0.30 * (1.0 - rr * rr) - 0.04);
        vec2 sq = mp * vec2(1.0, 1.07) + vec2(2.3, 1.1);
        float maria = smoothstep(0.40, 0.64, fbm(sq * 1.6));
        float bright = 0.88 + 0.12 * fbm(sq * 3.3 + 5.0);
        float limb = 0.68 + 0.32 * sqrt(max(1.0 - rr * rr, 0.0));
        vec3 moonCol = uMoonColor * bright * limb * mix(1.0, 0.60, maria * 0.88);
        col = mix(col, moonCol * 1.80, disc * phase * moonVis);
      }
    }

    // Volumetric cumulus: march a 3D deck from the cloud base to its top, shaping each
    // step with the noise volume and lighting it with a 3-tap march toward the sun or
    // moon (self-shadowing). Thin rims glow forward-scattered; dense cores stay heavy.
    float clT = 1.0;
    vec3 clCol = vec3(0.0);
    if (d.y > 0.004) {
      // Intersect the ray from the camera with the cloud slab's world-space altitudes.
      vec3 ro = uCamPos;
      float t0 = max((CLOUD_BASE - ro.y) / d.y, 0.0);
      float t1 = min((CLOUD_TOP - ro.y) / d.y, CLOUD_FAR);
      if (t1 > t0) {
        float path = t1 - t0;
        float maxSteps = max(uCloudSteps, 4.0);
        float steps = clamp(ceil(path / CLOUD_STEP), min(CLOUD_MIN_STEPS, maxSteps), maxSteps);
        float dt = path / steps;
        // Sub-step offset from interleaved gradient noise: every pixel starts its march
        // at a different point inside its first step, so the samples never line up into
        // stacked sheets (the horizontal stripes slicing through the cloud banks).
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + 0.37 + 0.22 * hash21(gl_FragCoord.xy + 5.0));
        // Edge softness grows with the step length so a long grazing step integrates a
        // smooth blend across its width instead of a hard in/out sample.
        float soft = clamp(dt * 0.00030, 0.0, 0.34);
        float detail = 1.0 - smoothstep(2600.0, 9000.0, t0);
        vec3 ld = normalize(uSunDir * (1.0 - uNight) + uMoonDir * uNight + vec3(0.0, 0.0001, 0.0));
        float hg = hgPhase(dot(d, ld), 0.60);
        float phase = mix(0.55, hg * 2.6, 0.50);
        float sunUp = smoothstep(-0.11, 0.03, uSunDir.y);
        vec3 directCol = uSunColor * uSunVis * 1.18 * (1.0 - uNight) * sunUp
                       + uMoonColor * (0.70 * uNight * (0.55 + 0.45 * nightVis));
        vec3 ambCol = mix(uHorizon, uZenith, 0.55) * (0.66 + 0.20 * (1.0 - uNight));
        for (int i = 0; i < 96; i++) {
          if (float(i) >= steps || clT < 0.02) break;
          float t = t0 + (float(i) + jitter) * dt;
          vec3 pos = ro + d * t;
          float dens = cloudDensity(pos, detail, soft, dt);
          if (dens > 0.002) {
            float hf = clamp((pos.y - CLOUD_BASE) / (CLOUD_TOP - CLOUD_BASE), 0.0, 1.0);
            // Light taps are 150 m apart, so they read the volume no sharper than that.
            float footL = max(dt, CLOUD_LSTEP * 1.5);
            float tau = 0.0;
            for (int j = 0; j < 3; j++) {
              tau += cloudDensity(pos + ld * ((float(j) + 0.5) * CLOUD_LSTEP), 0.0, soft, footL);
            }
            float beer = exp(-tau * CLOUD_EXT * CLOUD_LSTEP);
            float powder = 1.0 - exp(-dens * 4.5);
            vec3 light = directCol * beer * phase * (0.55 + 0.45 * powder)
                       + ambCol * (0.40 + 0.60 * hf);
            float a = 1.0 - exp(-dens * CLOUD_EXT * dt);
            clCol += clT * a * light;
            clT *= 1.0 - a;
          }
        }
        // Distant banks sink into the horizon haze.
        float haze = 1.0 - exp(-t0 * 0.000045);
        clCol = mix(clCol, uHorizon * (0.85 + 0.15 * (1.0 - uNight)), haze * 0.75);
        // Lightning lights the cloud deck from inside: thick cloud glows brightest.
        float fdot = max(dot(d, normalize(uFlashDir)), 0.0);
        float fLobe = 0.35 + 0.65 * pow(fdot, 1.5);
        clCol += uFlashColor * uFlash * fLobe * (0.55 + 0.85 * (1.0 - clT));
        col = col * clT + clCol;
      }
    }
    // Open patches of sky pick up a cooler, weaker share of the flash.
    {
      float fdot = max(dot(d, normalize(uFlashDir)), 0.0);
      col += uFlashColor * uFlash * (0.10 + 0.30 * pow(fdot, 2.0)) * smoothstep(-0.02, 0.08, d.y) * clT;
    }

    // Thin haze band right on the horizon, with a faint night airglow lifting it.
    float hband = exp(-max(d.y, 0.0) * 38.0);
    col = mix(col, uHorizon * 1.02 + uSunColor * 0.07 * pow(sd, 2.0) * uSunVis * sunCl, hband * 0.34);
    col += vec3(0.018, 0.036, 0.080) * hband * hband * uNight * (1.0 - smoothstep(0.3, 0.8, uOvercast)) * 0.55;
    col += uFlashColor * uFlash * (0.045 + 0.06 * max(dot(d, normalize(uFlashDir)), 0.0));
    col = max(col, vec3(0.0)) * uExposure;
    if (uUnderwater > 0.001) {
      // Below the surface the dome becomes the water column: brighter overhead where
      // daylight comes down, with a faint glow in the sun's bearing.
      vec3 water = uUnderColor * (0.70 + 0.30 * smoothstep(-0.25, 0.9, d.y)) * (1.0 - uNight * 0.72);
      water += uSunColor * pow(max(dot(d, sun), 0.0), 6.0) * 0.14 * (1.0 - smoothstep(0.2, 0.9, uDark));
      water += uMoonColor * pow(mdot, 5.0) * 0.10 * uNight * nightVis;
      float k = clamp(uUnderwater, 0.0, 1.0);
      vec3 skyCol = col;
      col = mix(skyCol, water, k);
      // Looking up, the real sky shows through the open window of the surface (see the
      // underside branch in shaders/ocean.js): keep the dome, only lightly hazed.
      float upWin = smoothstep(0.0, 0.16, d.y);
      col = mix(col, mix(skyCol, water, 0.30), k * upWin);
    }
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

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
  uniform float uFlash;
  uniform vec3 uFlashDir;
  uniform vec3 uFlashColor;
  uniform float uUnderwater;   // 0 above water .. 1 below (see underwater.js)
  uniform vec3 uUnderColor;    // underwater haze colour the dome fades into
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

  float cloudField(vec2 p, float cover, out float detail) {
    vec2 q = p * 0.62 + vec2(uTime * 0.006, uTime * 0.0025);
    vec2 warp = vec2(fbm(q * 0.55 + 4.1), fbm(q * 0.55 + 9.7)) - 0.5;
    q += warp * 0.85;
    float base = fbm(q * 0.9);
    detail = fbm(q * 2.6 + 12.4);
    float shape = base * 0.74 + detail * 0.26;
    float threshold = mix(0.63, 0.33, cover);
    return smoothstep(threshold, threshold + 0.105, shape);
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
    col += uSunColor * vec3(1.0, 0.70, 0.42) * 0.085 * pow(sd, 5.0) * (0.30 + 0.70 * exp(-max(h, 0.0) * 5.0)) * uSunVis;
    col += uSunColor * 0.11 * pow(sd, 30.0) * uSunVis;
    col += uSunColor * 0.42 * pow(sd, 220.0) * uSunVis;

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
      float amount = (fanMask * 0.85 + horizonRays * 0.42) * uRayStrength * uSunVis;
      col += uSunColor * vec3(1.0, 0.88, 0.70) * amount * (0.55 + 0.45 * sunSide);
    }

    // Sun disc + soft corona (kept above the horizon).
    float sunMask = smoothstep(-0.012, 0.02, sun.y) * uSunVis;
    float disc = smoothstep(0.99968, 0.99988, sd);
    col += uSunColor * (disc * 7.0 + pow(sd, 1400.0) * 2.2 + pow(sd, 160.0) * 0.55) * sunMask;

    // Cumulus layer, approximated on a receding cloud deck.
    if (d.y > -0.01) {
      vec2 cp = d.xz / (max(d.y, 0.0) + 0.135);
      float detail;
      float cloud = cloudField(cp, uCloudCover, detail);
      // Break the deck into distinct banks with clear blue lanes between them.
      // Under heavy overcast the lanes close up into one continuous ceiling.
      float bank = smoothstep(0.33, 0.64, fbm(cp * 0.17 + vec2(3.7, uTime * 0.004)));
      cloud *= mix(mix(0.30, 1.0, bank), 1.0, smoothstep(0.0, 0.85, uOvercast));
      cloud *= smoothstep(0.004, 0.055, d.y) * (1.0 - smoothstep(0.86, 0.995, d.y) * 0.6);
      float sunLift = mix(1.0, 0.32, uDark);
      float lit = clamp(0.06 + detail * 1.05 + (pow(sd, 5.0) * 0.55 + (bank - 0.5) * 0.2) * sunLift, 0.0, 1.0);
      lit = smoothstep(0.06, 0.92, lit);
      vec3 bright = mix(vec3(1.10, 1.07, 1.02), uSunColor * 1.20, 0.36);
      vec3 shade = mix(uHorizon * 0.46, uZenith * 0.60, 0.68);
      // Storm clouds: flat, heavy grey with darker bellies.
      bright = mix(bright, vec3(0.50, 0.55, 0.63), uDark * 0.93);
      shade = mix(shade, vec3(0.085, 0.105, 0.135), uDark);
      vec3 cloudCol = mix(shade, bright, lit);
      cloudCol += uSunColor * pow(sd, 10.0) * 0.42 * (1.0 - cloud * 0.4) * uSunVis;
      // Dense cores stay cool and heavy; thin edges glow.
      cloudCol = mix(cloudCol, shade * 0.92, smoothstep(0.45, 0.95, cloud) * 0.5);
      // Lightning lights the cloud deck from inside: thick cloud glows brightest.
      float fdot = max(dot(d, normalize(uFlashDir)), 0.0);
      float fLobe = 0.35 + 0.65 * pow(fdot, 1.5);
      cloudCol += uFlashColor * uFlash * fLobe * (0.55 + 1.85 * cloud);
      col = mix(col, cloudCol, cloud * 0.95);
      // Open patches of sky pick up a cooler, weaker share of the flash.
      col += uFlashColor * uFlash * (0.10 + 0.30 * pow(fdot, 2.0)) * smoothstep(-0.02, 0.08, d.y) * (1.0 - cloud * 0.55);
    }

    // Thin haze band right on the horizon.
    float band = exp(-max(d.y, 0.0) * 38.0);
    col = mix(col, uHorizon * 1.02 + uSunColor * 0.07 * pow(sd, 2.0) * uSunVis, band * 0.34);
    col += uFlashColor * uFlash * (0.045 + 0.06 * max(dot(d, normalize(uFlashDir)), 0.0));
    col = max(col, vec3(0.0)) * uExposure;
    if (uUnderwater > 0.001) {
      // Below the surface the dome becomes the water column: brighter overhead where
      // daylight comes down, with a faint glow in the sun's bearing.
      vec3 water = uUnderColor * (0.70 + 0.30 * smoothstep(-0.25, 0.9, d.y));
      water += uSunColor * pow(max(dot(d, sun), 0.0), 6.0) * 0.14 * (1.0 - smoothstep(0.2, 0.9, uDark));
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

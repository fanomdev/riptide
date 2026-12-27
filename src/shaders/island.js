/**
 * Island surface detail, injected into the islands' shared MeshStandardMaterial.
 *
 * Everything here is procedural and evaluated per pixel on the coarse island mesh, in
 * world space, and drives the three parts of the PBR material separately:
 *
 *   albedo  — rock with strata, cracks and lichen; mottled grass with dry and lush
 *             patches; sand with ripples and grain speckle. Vertex colours still choose
 *             the sand / grass / rock bands; these masks add the surface on top.
 *   roughness — everything dry is matte; water on the beach (the swash and the damp band
 *             it leaves, and rain) drops roughness to a glossy film, so sun and sky
 *             catch the wet sand instead of it looking the same as the dry beach.
 *   normal  — a bump height field (rock cracks and grain, grass tufts, sand ripples)
 *             differentiated per pixel against the world position, so stones read as
 *             rough and edges catch the light. It fades out with distance (the
 *             derivative vanishes naturally, and the strength is eased to zero) so the
 *             far side of an island never shimmers.
 *
 * Plus the moving parts: the swash (two overlapping run-up / slow-back rhythms, scaled
 * by the sea state) sets where the water sits on the beach at this instant; a bright
 * foam lace marks its leading edge; submerged sand gets sunlit caustics; standing wet
 * sand gets a Fresnel sky sheen.
 */

export const ISLAND_PARS = /* glsl */ `
  varying vec3 vWPos;
  uniform float uIslTime;
  uniform float uIslGain;        // sea amplitude (sea state)
  uniform float uIslRain;        // 0..1, wets the whole surface
  uniform float uIslCaustic;     // sun strength on the shallows (0 at night / heavy storm)
  uniform vec3 uIslCausticCol;
  uniform vec3 uIslSky;          // horizon colour for the Fresnel sheen on wet sand

  float islHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec2 islHash2(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }
  float islNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(islHash(i), islHash(i + vec2(1.0, 0.0)), u.x),
               mix(islHash(i + vec2(0.0, 1.0)), islHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float islFbm(vec2 p) {
    float v = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { v += a * islNoise(p); p = p * 2.03 + vec2(5.2, 1.3); a *= 0.5; }
    return v;
  }
  // Distance to the nearest cell edge (F2 - F1) of a jittered grid: 0 on a crack line.
  float islEdge(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 g = vec2(float(x), float(y));
        vec2 o = islHash2(i + g);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
      }
    }
    return sqrt(d2) - sqrt(d1);
  }
  // Caustic web: two interfering sine lattices pinched into bright filaments.
  float islCausticWeb(vec2 p, float t) {
    float a = sin(p.x * 1.3 + t * 0.7) + sin(p.y * 1.7 - t * 0.5 + 1.3);
    vec2 q = mat2(0.8, -0.6, 0.6, 0.8) * p * 1.37;
    float b = sin(q.x * 1.1 - t * 0.6 + 2.1) + sin(q.y * 1.5 + t * 0.45 + 0.4);
    float c = abs(a * 0.55 + b * 0.45);
    return pow(1.0 - clamp(c * 0.62, 0.0, 1.0), 5.0);
  }
  // One wave's run-up: a fast climb up the beach, then a long slow drain back.
  float islRun(float c, float rise) {
    return smoothstep(0.0, rise, c) * (1.0 - smoothstep(rise, 1.0, c));
  }
  // Swash level (metres above mean sea) at a beach point: two overlapping rhythms, broken
  // up along the coast by noise so the water line is never a straight contour.
  float islSwash(vec2 p, float t, float gain) {
    float along = islFbm(p * 0.018 + vec2(3.1, 7.4));
    float amp = 0.30 + 1.15 * gain;
    float c1 = fract(t * 0.155 + along * 1.35 + islNoise(p * 0.05) * 0.35);
    float c2 = fract(t * 0.235 + along * 0.7 + 0.37 + islNoise(p * 0.07 + 9.0) * 0.30);
    float s = amp * (0.78 * islRun(c1, 0.26) + 0.42 * islRun(c2, 0.22)) * (0.72 + 0.28 * along);
    return s;
  }
`;

// Injected after <color_fragment>: builds the per-pixel surface and writes albedo.
export const ISLAND_COLOR = /* glsl */ `
  vec3 islWN = normalize(inverseTransformDirection(normalize(vNormal), viewMatrix));
  vec3 islV = normalize(cameraPosition - vWPos);
  float islDist = length(cameraPosition - vWPos);
  float islFar = 1.0 - smoothstep(80.0, 280.0, islDist);
  // Fine sand ripples only resolve up close; past ~70 m they would alias into moire.
  float islNear = 1.0 - smoothstep(18.0, 70.0, islDist);
  vec3 islBase = diffuseColor.rgb;
  float islH = vWPos.y;
  // Sheared projection: follows the surface somewhat up cliff faces instead of stretching.
  vec2 islQ = vWPos.xz + vWPos.y * vec2(0.63, -0.41);

  // ---- Material masks (from the vertex-colour bands and the geometry) ----
  float islSand = smoothstep(0.022, 0.072, islBase.r - islBase.g) * smoothstep(0.04, 0.20, islBase.r);
  float islSlope = 1.0 - clamp(islWN.y, 0.0, 1.0);
  float islRock = smoothstep(0.13, 0.33, islSlope);
  islRock = max(islRock, smoothstep(0.56, 0.74, islFbm(islQ * 0.06 + 4.2)) * smoothstep(3.0, 8.0, islH));
  islRock = clamp(islRock * (1.0 - islSand), 0.0, 1.0);

  // ---- Rock: strata bands, voronoi cracks (two scales), grain, lichen ----
  float islE1 = islEdge(islQ * 0.175 + 1.7);
  float islE2 = islEdge(islQ * 0.52 + 5.1);
  float islCrack = clamp((1.0 - smoothstep(0.0, 0.055, islE1)) * 0.95
                       + (1.0 - smoothstep(0.0, 0.042, islE2)) * 0.50, 0.0, 1.0);
  float islStrata = islFbm(vec2(islQ.x * 0.045, islQ.y * 0.33) + 2.0);
  float islRockGrain = islFbm(islQ * 1.6);
  float islRockTone = 0.76 + 0.36 * islStrata + 0.22 * (islRockGrain - 0.5);
  vec3 islRockCol = islBase * islRockTone;
  islRockCol = mix(islRockCol, islRockCol * vec3(1.10, 1.01, 0.88), smoothstep(0.50, 0.82, islStrata) * 0.55);
  islRockCol = mix(islRockCol, islRockCol * vec3(0.86, 0.97, 0.80), smoothstep(0.56, 0.78, islFbm(islQ * 0.42 + 8.0)) * 0.40);
  islRockCol *= 1.0 - 0.62 * islCrack;

  // ---- Ground cover: mottled greens with dry sun-bleached and dark lush patches ----
  float islG1 = islFbm(islQ * 0.09 + 1.0);
  float islG2 = islFbm(islQ * 0.55 + 3.0);
  float islTuft = islNoise(islQ * 1.2);
  vec3 islGrassCol = islBase * (0.80 + 0.34 * islG1) * (0.96 + 0.08 * islTuft);
  islGrassCol = mix(islGrassCol, islGrassCol * vec3(1.24, 1.08, 0.72), smoothstep(0.52, 0.80, islG2) * 0.55);
  islGrassCol = mix(islGrassCol, islGrassCol * vec3(0.74, 0.86, 0.70), smoothstep(0.50, 0.80, 1.0 - islG1) * 0.50);

  // ---- Sand: warm tone variation, wind ripples, grain speckle ----
  float islSMed = islFbm(islQ * 0.35 + 6.0);
  float islSFine = islFbm(islQ * 2.2);
  // Wind ripples run along the beach just above the swash line and are only shown near
  // the camera (low contrast, long wavelength) so they read as sand, not stripes.
  float islRipplePh = (islQ.x * 0.95 + islQ.y * 0.42) * 3.4 + islFbm(islQ * 0.45) * 5.0;
  float islRipple = sin(islRipplePh) * 0.5 + 0.5;
  float islRippleBand = smoothstep(0.25, 0.85, islH) * smoothstep(2.0, 1.1, islH) * islNear;
  float islSpeck = mix(0.5, islHash(floor(islQ * 26.0)), 1.0 - smoothstep(25.0, 90.0, islDist));
  vec3 islSandCol = islBase * (0.90 + 0.18 * islSMed) * (0.93 + 0.14 * islSFine) * (0.97 + 0.06 * islSpeck);
  islSandCol = mix(islSandCol, islSandCol * vec3(0.94, 0.91, 0.87), islRipple * 0.16 * islRippleBand);

  vec3 islCol = mix(islGrassCol, islRockCol, islRock);
  islCol = mix(islCol, islSandCol, islSand);

  // ---- Swash: where the water sits on the beach right now, and what it leaves ----
  float islSwashY = islSwash(vWPos.xz, uIslTime, uIslGain);
  float islWet = 1.0 - smoothstep(islSwashY - 0.045, islSwashY + 0.045, islH);          // under the sheet
  float islDamp = (1.0 - smoothstep(islSwashY, islSwashY + 0.60, islH)) * (1.0 - islWet); // drained band
  float islRainWet = uIslRain * 0.45 * smoothstep(-0.05, 0.25, islH);                   // rain soaks everything
  float islSoak = clamp(islWet + islDamp * 0.75 + islRainWet, 0.0, 1.0);

  // Wet material is darker and richer; dry rock and grass darken a little too, so the
  // whole shore reads soaked during rain.
  islCol *= mix(vec3(1.0), vec3(0.54, 0.51, 0.47), islWet * 0.92);
  islCol *= mix(vec3(1.0), vec3(0.74, 0.72, 0.69), islDamp * 0.80);
  islCol *= 1.0 - 0.16 * islRainWet * (1.0 - islWet);

  // Foam: a bright lacy line riding the leading edge of the swash, plus a fainter broken
  // line of leftover foam where the previous run drained back.
  float islLace = smoothstep(0.30, 0.62, islFbm(islQ * 1.9 + vec2(0.0, uIslTime * 0.12)));
  float islLace2 = smoothstep(0.40, 0.70, islFbm(islQ * 3.4 + vec2(uIslTime * 0.08, 1.7)));
  float islFront = 1.0 - smoothstep(0.0, 0.15, abs(islH - islSwashY));
  float islRelic = 1.0 - smoothstep(0.0, 0.09, abs(islH - islSwashY + 0.30));
  float islFoam = clamp(islFront * (0.30 + 0.70 * islLace) + islRelic * islLace2 * 0.35, 0.0, 1.0);
  islFoam *= smoothstep(0.06, 0.20, islSwashY) * (0.55 + 0.45 * islLace2);
  vec3 islFoamCol = vec3(0.93, 0.96, 0.97) * (0.82 + 0.18 * islLace);
  islCol = mix(islCol, islFoamCol, islFoam * 0.88);

  // ---- Shallows: sunlit caustics on the submerged sand ----
  float islUnder = smoothstep(0.10, -0.25, islH);                     // 1 below the waterline
  float islShallow = islUnder * (1.0 - smoothstep(-1.6, -5.2, islH));  // fades into the deep rim
  float islCaust = islCausticWeb(islQ * 0.85 + 1.3, uIslTime) * 0.72
                 + islCausticWeb(islQ * 1.42 + 5.0, uIslTime * 0.83) * 0.50;
  islCaust *= smoothstep(0.25, 0.72, islFbm(islQ * 0.42 + 2.0));
  islCol += uIslCausticCol * (islCaust * uIslCaustic * islShallow * (0.35 + 0.65 * islSand) * 0.9);
  // submerged sand is a little brighter and cleaner than the wet band above it
  islCol = mix(islCol, islCol * vec3(1.12, 1.10, 1.04), islShallow * 0.7);

  // ---- Fresnel sheen: standing water on the wet band mirrors the sky at grazing angles ----
  float islFres = pow(1.0 - clamp(dot(islWN, islV), 0.0, 1.0), 4.0);
  float islFilm = clamp(islWet * 0.9 + islDamp * 0.55 + islRainWet * 0.25, 0.0, 1.0) * smoothstep(-0.4, 0.05, islH);

  diffuseColor.rgb = islCol;

  // Values carried to the roughness and normal injections below (same function scope).
  float islRoughAdd = islCrack * islRock * 0.12;
  float islWetness = clamp(islSoak + islFoam * 0.5, 0.0, 1.0);
  float islBump =
      islRock * (-0.16 * islCrack + 0.06 * (islStrata - 0.5) + 0.035 * (islRockGrain - 0.5))
    + (1.0 - islRock) * (1.0 - islSand) * 0.035 * (islTuft - 0.5)
    + islSand * (0.016 * islRipple * islRippleBand + 0.010 * (islSFine - 0.5) * islNear)
    - islFoam * 0.01;
`;

// Injected after <roughnessmap_fragment>: PBR roughness per material and wetness.
export const ISLAND_ROUGH = /* glsl */ `
  {
    float islR = roughnessFactor + islRoughAdd;
    islR = mix(islR, 0.34 + 0.14 * islSFine, islSand * (1.0 - islRock) * 0.35);     // sand is matte, never glassy
    // Water film: wet sand and wet rock drop to a glossy finish so the sun glints off
    // the swash; fully wet material goes lower still than the damp band behind it.
    float islGloss = smoothstep(0.05, 0.95, islWetness);
    islR = mix(islR, mix(0.42, 0.10, islWet * 0.65) + 0.08 * islSFine, islGloss * (1.0 - islFoam * 0.75));
    islR = mix(islR, 0.62, islFoam);
    roughnessFactor = clamp(islR, 0.045, 1.0);
  }
`;

// Injected after <emissivemap_fragment>: the wet film mirrors the sky at grazing angles
// (a Fresnel reflection of the horizon colour, independent of the sun's direct light).
export const ISLAND_EMISSIVE = /* glsl */ `
  totalEmissiveRadiance += uIslSky * (islFres * islFilm * 0.55 + islFoam * 0.03);
`;

// Injected after <normal_fragment_begin>: bump the view-space normal by the gradient of
// the procedural height field (Mikkelsen's unparametrised bump, world space first).
export const ISLAND_NORMAL = /* glsl */ `
  {
    vec3 islN = islWN;
    vec3 islDx = dFdx(vWPos), islDy = dFdy(vWPos);
    float islBhx = dFdx(islBump), islBhy = dFdy(islBump);
    vec3 islR1 = cross(islDy, islN), islR2 = cross(islN, islDx);
    float islDet = dot(islDx, islR1);
    vec3 islGrad = sign(islDet) * (islBhx * islR1 + islBhy * islR2);
    vec3 islNp = normalize(abs(islDet) * islN - islGrad * (0.9 * islFar + 0.1));
    normal = normalize((viewMatrix * vec4(islNp, 0.0)).xyz);
  }
`;

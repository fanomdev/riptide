/**
 * Film finish shared by the above-water composites (the sea-fog composite and the
 * water-on-lens sheet). It runs after tone mapping and colour-space conversion, so
 * it grades display-referred colour: a gentle S-curve for filmic contrast, slightly
 * richer colour, cool shadows against warm highlights, and a soft lens vignette.
 * Pairs with the renderer's ACES filmic tone mapping (set in main.js).
 */
export const FILMIC_GRADE = /* glsl */ `
  vec3 filmGrade(vec3 c, vec2 uv) {
    c = clamp(c, 0.0, 1.0);
    // Gentle S-curve: deeper shadows and brighter highlights, like print film.
    vec3 s = c * c * (3.0 - 2.0 * c);
    c = mix(c, s, 0.22);
    // A touch more colour.
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.10);
    // Split tone: cool shadows, warm highlights.
    c += vec3(-0.012, 0.002, 0.024) * (1.0 - smoothstep(0.0, 0.45, l));
    c += vec3(0.024, 0.010, -0.020) * smoothstep(0.55, 1.0, l);
    // Soft lens vignette.
    vec2 q = (uv - 0.5) * vec2(1.12, 1.0);
    float v = smoothstep(0.36, 0.92, length(q) * 1.34);
    c *= 1.0 - 0.20 * v;
    return clamp(c, 0.0, 1.0);
  }
`;

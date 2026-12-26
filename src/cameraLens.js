/**
 * Camera water lens: two screen-space pieces, plus the underwater light. Both are
 * inactive with a dry lens, nothing is added to the world scene, and with a dry lens
 * above water the cost and pixels are as before.
 *
 *  1. Underwater light. Under water every view ray is marched up the water column in 26
 *     steps toward the drifting surface swell (see underwater/light.js), and the shafts
 *     are added over the dive view as a soft half-res layer. They follow the real sun
 *     direction and fade with weather and water clarity. There is no ripple overlay:
 *     the view under water stays clean.
 *  2. Coming out of the water. When the eye breaks the surface the scene is rendered to
 *     a half-resolution target and composited back through a film of water on the lens:
 *     the picture is refracted by moving ripples (with a touch of colour separation and
 *     softness, so it looks like real water rather than a haze). A glassy sheet covers
 *     the whole screen and slides off downward, peeling from the top into long rivulets
 *     with bright meniscus edges, while a wobbling, fingered water line rolls ahead at
 *     the bottom with a highlight lip. Once the sheet has fully slid off the effect ends
 *     right there: nothing is left on the glass and nothing keeps running down the
 *     screen. Diving in only gives a short misty flash.
 *
 * Rendering: renderFrame(renderer, scene, camera) marches the shafts into their own HDR
 * target, then either draws the ordinary scene straight to the canvas or, while the
 * sheet is on the glass, draws the scene into the target and the water composite to the
 * canvas instead. The shaft layer and any mist are added on top.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from './math.js';
import { createLightUniforms, createRayMaterial, RAY_OVERLAY_FRAG } from './underwater/light.js';
import { FILMIC_GRADE } from './shaders/grade.js';

const MIST_RATE = 2.4;         // mist flash decay (seconds to fade)
const SURFACE_COOLDOWN = 0.9;  // seconds between surface triggers
const SHEET_DELAY = 0.24;      // the sheet clings to the glass before it starts to drain
const SHEET_DRAIN = 1.65;      // how long the sheet takes to slide off and peel into rivulets

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// ---- Overlay: the surface mist flash on a transparent quad ----
const OVERLAY_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uAspect;
  uniform float uSplash;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);      // aspect-corrected, y up
    vec2 n = p / vec2(uAspect, 1.0) * 2.0;          // -1..1 on the short axis
    float r = length(n);
    float t = uTime;
    vec3 col = vec3(0.0);
    float alpha = 0.0;

    // ---- Mist flash as the eye plunges in or breaks the surface ----
    if (uSplash > 0.002) {
      float nse = 0.5 + 0.5 * sin(n.x * 17.0 + n.y * 9.0 + t * 3.1) * sin(n.y * 13.0 - t * 2.3);
      alpha = uSplash * 0.30 * (0.40 + 0.60 * nse) * (0.55 + 0.45 * smoothstep(0.2, 1.0, r));
      col = vec3(0.62, 0.80, 0.86);
    }

    if (alpha < 0.0015) discard;
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ---- Water on the glass: refraction through a sheet sliding off the lens ----
const GLASS_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uScene;
  uniform float uTime;
  uniform float uAspect;
  uniform float uSheet;
  uniform float uDrain;
  uniform float uSeed;
  uniform vec3 uWaterTint;
  uniform vec3 uDeepTint;
  uniform vec3 uSkyTint;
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

  // Slope of a field of travelling ripples in the water film (screen-plane gradient).
  vec2 rippleGrad(vec2 q, float t) {
    vec2 g = vec2(0.0);
    g += vec2(7.0, 3.0) * cos(q.x * 7.0 + q.y * 3.0 + t * 2.3) * 0.50;
    g += vec2(-4.5, 9.0) * cos(q.x * -4.5 + q.y * 9.0 + t * 3.0 + 1.7) * 0.34;
    g += vec2(12.0, -7.5) * cos(q.x * 12.0 + q.y * -7.5 - t * 3.7 + 3.1) * 0.20;
    g += vec2(2.2, 5.2) * cos(q.x * 2.2 + q.y * 5.2 + t * 1.25 + 0.6) * 0.55;
    return g;
  }

  // Where the water sits on the glass: 1 where thick water covers it, 0 where dry.
  // Also returns the meniscus rim of the rivulets, the rolled lip of the leading line,
  // how much of it is solid sheet, and how much is rivulet.
  float waterFilm(vec2 uv, vec2 p, float t, out float rim, out float lip, out float thick, out float riv) {
    rim = 0.0; lip = 0.0; thick = 0.0; riv = 0.0;
    if (uSheet < 0.002) return 0.0;
    float x = uv.x, y = uv.y, seed = uSeed, dr = uDrain;

    // Leading water line: wobbling, with fingers pouring ahead down the glass.
    float wob = sin(x * 5.6 + seed * 6.3 + t * 1.2) * 0.055
              + sin(x * 12.5 - seed * 3.1 + t * 2.0) * 0.026
              + sin(x * 2.6 + seed * 2.0 - t * 0.8) * 0.042;
    float fing = pow(0.5 + 0.5 * sin(x * 14.0 + seed * 13.0 + sin(x * 4.3 + seed) * 2.0), 5.0) * 0.13
               + pow(0.5 + 0.5 * sin(x * 33.0 + seed * 7.0 + 1.3), 9.0) * 0.05;
    float front = mix(1.30, -0.40, dr) + (wob - fing) * (0.25 + 0.75 * dr);
    float wet = smoothstep(front + 0.020, front - 0.028, y);

    // The solid sheet clings to the glass in a band riding the front; it tears off from
    // the top down, leaving rivulets behind.
    float peel = smoothstep(0.02, 0.50, dr);
    float band = mix(2.30, 0.17, peel);
    float topEdge = front - band;
    thick = smoothstep(topEdge - 0.09, topEdge + 0.07, y) * wet;

    // Long rivulets with wavy, meandering courses and a beaded core.
    float sx = p.x * (4.2 + seed * 1.6) + seed * 9.0;
    float meander = sin(y * (3.4 + seed * 1.4) + t * 2.0 + seed * 5.0) * 0.60
                  + sin(y * 8.1 - t * 2.8 + seed * 2.0) * 0.24;
    float c1 = 0.5 + 0.5 * sin(sx * 2.35 + meander + y * 0.5);
    float c2 = 0.5 + 0.5 * sin(sx * 5.3 - meander * 0.7 - y * 1.3 + seed * 17.0 + t * 0.9);
    float cut = mix(0.34, 0.66, smoothstep(0.12, 1.0, dr));      // rivulets narrow and part
    float thin = wet * (1.0 - thick);
    riv = thin * smoothstep(cut, cut + 0.16, c1) * (0.70 + 0.30 * c2);
    // Thin bright meniscus along each rivulet's edge.
    rim = thin * smoothstep(cut - 0.05, cut + 0.005, c1) * (1.0 - smoothstep(cut + 0.005, cut + 0.085, c1));

    // Rolled lip of water on the leading line, beaded where the rivulets feed it.
    float d = front - y;
    float lipShape = exp(-pow(max(d - 0.010, 0.0) / 0.017, 2.0)) * step(-0.005, d);
    lip = thin * lipShape * (0.55 + 0.45 * smoothstep(0.30, 0.75, c2));

    float h = thick * (0.78 + 0.22 * smoothstep(0.0, 0.45, band)) + riv * 0.60 + lip * 0.85;
    return clamp(h * mix(1.0, 0.78, dr), 0.0, 1.0);
  }

  void main() {
    vec2 uv = vUv;
    vec2 p = (uv - 0.5) * vec2(uAspect, 1.0);
    float t = uTime;

    float rim, lip, thick, riv;
    float h = waterFilm(uv, p, t, rim, lip, thick, riv);

    // ---- Refraction: moving ripples bend the picture under the water ----
    vec3 col;
    if (h < 0.004) {
      col = texture2D(uScene, uv).rgb;                 // dry glass: crisp, untouched picture
    } else {
      float fall = t * (1.1 + 1.4 * uDrain);           // ripples ride down with the water
      vec2 rq = vec2(p.x * 1.05, p.y + fall);
      vec2 g = rippleGrad(rq, t * 0.85);
      // In rivulets the water forms little cylindrical lenses, bending mostly sideways;
      // in the sheet it bends both ways. The smeary film barely bends at all.
      g.x *= 1.0 + 1.1 * riv * (1.0 - thick);
      g.y *= 1.0 - 0.35 * riv * (1.0 - thick);
      vec2 off = g * (0.0015 + 0.0042 * h);

      // Softness: thick water blurs the scene behind it; a clean sample along the edge
      // keeps the water surface itself sharp.
      float blur = 0.0030 * h;
      vec2 o1 = vec2(0.7071, 0.7071) * blur;
      vec2 o2 = vec2(-0.7071, 0.7071) * blur;

      // A touch of colour separation at the edges of the refraction.
      vec2 offR = off * 1.024, offB = off * 0.978;
      vec3 cR = texture2D(uScene, uv + offR).rgb * 0.44 + texture2D(uScene, uv + offR + o1).rgb * 0.28 + texture2D(uScene, uv + offR + o2).rgb * 0.28;
      vec3 cG = texture2D(uScene, uv + off).rgb * 0.44 + texture2D(uScene, uv + off + o1).rgb * 0.28 + texture2D(uScene, uv + off + o2).rgb * 0.28;
      vec3 cB = texture2D(uScene, uv + offB).rgb * 0.44 + texture2D(uScene, uv + offB + o1).rgb * 0.28 + texture2D(uScene, uv + offB + o2).rgb * 0.28;
      col = vec3(cR.r, cG.g, cB.b);

      // Absorption: a little warm light is lost in thicker water.
      float absorb = clamp(h * 0.55, 0.0, 0.7);
      col *= mix(vec3(1.0), vec3(0.80, 0.94, 1.0), absorb);

      // How hard the ripples tilt decides where the moving water catches the sky.
      vec3 n = normalize(vec3(-g.x * 0.13, g.y * 0.13, 1.0));
      float tilt = clamp(0.5 + 0.5 * (n.x * 0.55 - n.y * 0.85), 0.0, 1.0);
      float spec = pow(tilt, 9.0) * 1.25 + pow(tilt, 40.0) * 1.6;
      float body = 0.10 + 0.90 * spec;

      // Wave crests running down the glass: sharp bright bands over darker troughs, so
      // the water shows its own rippling surface instead of a flat veil.
      float wA = sin(rq.x * 6.5 + rq.y * 2.8 + t * 2.2 + sin(rq.y * 3.0 - t * 0.9) * 0.9);
      float wB = sin(rq.x * -3.9 + rq.y * 8.2 + t * 2.9 + 1.4);
      float wv = wA * 0.58 + wB * 0.42;
      float crest = pow(clamp(0.5 + 0.5 * wv, 0.0, 1.0), 6.0);
      float trough = pow(clamp(0.5 - 0.5 * wv, 0.0, 1.0), 3.0);
      float sheen = pow(0.5 + 0.5 * sin((p.y + fall * 0.9) * 5.2 + sin(p.x * 4.4 + uSeed * 7.0) * 1.8 + uSeed * 5.0), 4.0);

      vec3 water = mix(uDeepTint, uWaterTint, clamp(0.38 + 0.46 * body, 0.0, 1.0));
      water = mix(water, uSkyTint, clamp(body * 0.50 + crest * 0.50 + sheen * 0.34 * thick, 0.0, 1.0));
      water *= 0.86 + 0.42 * spec + 0.20 * sheen * thick;

      float cover = clamp(h * (0.40 + 0.34 * body), 0.0, 0.90);
      col = mix(col, col * 0.62 + water * 0.55, cover);

      // Crest highlights and trough shading on the body of the water.
      float bodyMask = thick * 0.80 + riv * 0.62 + lip * 0.30;
      col += uSkyTint * crest * bodyMask * (0.34 + 0.30 * body);
      col *= 1.0 - trough * h * 0.14;

      // Bright specular glints: sharp points on the ripple crests, inside the sheet and
      // in the beads of the rivulets.
      float spark = pow(spec, 1.6);
      col += uSkyTint * spark * (h * 0.55 + sheen * thick * 0.20);

      // Meniscus edges of the rivulets and the rolled lip of the water line: bright thin
      // lines of water catching the sky, refracting the picture into a crisp highlight.
      vec3 sampleEdge = texture2D(uScene, uv + off * 2.6).rgb;
      float edge = clamp(rim * 0.85 + lip * 1.0, 0.0, 1.0);
      col = mix(col, sampleEdge * 0.80 + uSkyTint * 0.40 + vec3(0.08), edge * 0.72);
      col += uSkyTint * pow(lip, 2.0) * 0.34;
    }

    gl_FragColor = vec4(max(col, 0.0), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor.rgb = filmGrade(gl_FragColor.rgb, vUv);
  }`;

export function createCameraLens({ scene, camera, underwater, audio = null, sky = null, ocean = null, light: sharedLight = null }) {
  // ---- shared drivers for the overlay quad ----
  const uniforms = {
    uTime: { value: 0 },
    uAspect: { value: 1 },
    uSplash: { value: 0 },         // mist flash
  };

  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.PlaneGeometry(2, 2);

  const overlayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: OVERLAY_FRAG,
  });
  const mesh = new THREE.Mesh(quad, overlayMat);
  mesh.name = 'camera-lens';
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  mesh.visible = false;
  const overlayScene = new THREE.Scene();
  overlayScene.add(mesh);

  // ---- Water on the glass: the scene is drawn into this target and composited through
  // the moving water sheet. ----
  const glassU = {
    uScene: { value: null },
    uTime: uniforms.uTime,
    uAspect: uniforms.uAspect,
    uSheet: { value: 0 },
    uDrain: { value: 0 },
    uSeed: { value: 0 },
    uWaterTint: { value: new THREE.Color('#a6dfea') },
    uDeepTint: { value: new THREE.Color('#0a3a52') },
    uSkyTint: { value: new THREE.Color('#f2fbff') },
  };
  const glassMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: glassU,
    vertexShader: QUAD_VERT,
    fragmentShader: GLASS_FRAG,
  });
  const glassMesh = new THREE.Mesh(quad, glassMat);
  glassMesh.name = 'camera-lens-glass';
  glassMesh.frustumCulled = false;
  const glassScene = new THREE.Scene();
  glassScene.add(glassMesh);
  const sceneRT = new THREE.WebGLRenderTarget(2, 2, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  sceneRT.texture.generateMipmaps = false;
  glassU.uScene.value = sceneRT.texture;
  let rtW = 0, rtH = 0;

  // ---- Underwater light: a half-res 26-step march along each view ray, added over the
  // dive view. The same light model keys the fish and the seabed (see underwater/light.js).
  const light = sharedLight || createLightUniforms();
  const rayRT = new THREE.WebGLRenderTarget(2, 2, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  rayRT.texture.generateMipmaps = false;
  light.uRayTex.value = rayRT.texture;
  const rayMat = createRayMaterial(light);
  const rayScene = new THREE.Scene();
  const rayQuad = new THREE.Mesh(quad, rayMat);
  rayQuad.frustumCulled = false;
  rayScene.add(rayQuad);
  const rayOverlayMat = new THREE.ShaderMaterial({
    name: 'GodRayOverlay',
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uRayTex: light.uRayTex, uRayRes: light.uRayRes, uRayMix: light.uRayMix },
    vertexShader: QUAD_VERT,
    fragmentShader: RAY_OVERLAY_FRAG,
  });
  const rayMesh = new THREE.Mesh(quad, rayOverlayMat);
  rayMesh.name = 'camera-lens-rays';
  rayMesh.frustumCulled = false;
  rayMesh.renderOrder = 39;
  rayMesh.visible = false;
  overlayScene.add(rayMesh);
  let rayW = 0, rayH = 0;
  let rayScale = 0.5;          // resolution factor of the shaft march (graphics tier)
  let sheetEnabled = true;     // draw the water-on-lens composite when surfacing
  const _size = new THREE.Vector2();

  let aspect = camera.aspect || 1;
  let sheet = 0, drain = 0, sheetAge = 0, seed = 0;
  let splash = 0, triggers = 0;
  let shaft = 0;
  let wasSub = false, surfaceCooldown = 0, enterCooldown = 0;

  /**
   * Start the water sheet on the lens. Used when the eye breaks the surface (and by the
   * status API). Calling it again while a sheet is running simply restarts it.
   */
  function trigger() {
    triggers++;
    sheet = 1;
    sheetAge = 0;
    drain = 0;
    seed = (triggers * 0.6180339) % 1;
    glassU.uSeed.value = seed;
  }

  function update(dt, time) {
    aspect = camera.aspect || 1;
    const step = Math.min(Math.max(dt, 0), 0.05);

    // ---- Crossing the waterline ----
    const sub = underwater.submerged;
    if (surfaceCooldown > 0) surfaceCooldown -= step;
    if (enterCooldown > 0) enterCooldown -= step;
    if (wasSub && !sub && surfaceCooldown <= 0) {
      // Surfacing: water sheets over the glass and slides off. The picture stays crisp
      // between the rivulets and comes back untouched once the sheet has gone.
      if (audio && audio.splash) audio.splash('surface', 0.62);
      trigger();
      splash = Math.max(splash, 0.42);
      surfaceCooldown = SURFACE_COOLDOWN;
    } else if (!wasSub && sub && enterCooldown <= 0) {
      // Going under: just a short misty flash, no sheet on the glass.
      if (audio && audio.splash) audio.splash('dive', 0.52);
      splash = Math.max(splash, 0.6);
      enterCooldown = 0.6;
    }
    wasSub = sub;

    // ---- The sheet slides off, then the effect ends: no film, nothing keeps running ----
    if (sheet > 0.002) {
      sheetAge += step;
      if (sheetAge > SHEET_DELAY) {
        const t = (sheetAge - SHEET_DELAY) / SHEET_DRAIN;
        drain = clamp(t * (0.55 + 0.45 * t), 0, 1);
      }
      if (drain >= 1) {
        sheet = 0;
        drain = 0;
      }
    } else {
      sheet = 0;
      drain = 0;
    }

    // ---- Mist decay ----
    splash = Math.max(0, splash - step * MIST_RATE);
    if (splash < 0.002) splash = 0;

    // ---- Sun shafts: strength follows the sun, weather, clarity and immersion ----
    const under = clamp(underwater.immersion, 0, 1);
    const sunUp = sky && sky.sunDir ? sky.sunDir.y : 0.35;
    const storm = sky && sky.dark != null ? sky.dark : 0;
    const clar = ocean && ocean.uniforms.uClarity ? (ocean.uniforms.uClarity.value - 0.15) / 0.85 : 0.8;
    // Low sun still throws readable shafts; full strength once it is well up, damped by
    // storm cloud and murky water.
    shaft = under * (0.45 + 0.55 * smoothstep(0.01, 0.38, sunUp)) * (1 - 0.55 * clamp(storm, 0, 1)) * (0.62 + 0.38 * clamp(clar, 0, 1));

    // ---- Overlay / glass uniforms ----
    uniforms.uTime.value = time;
    uniforms.uAspect.value = aspect;
    uniforms.uSplash.value = splash;
    glassU.uTime.value = time;
    glassU.uAspect.value = aspect;
    glassU.uSheet.value = sheet;
    glassU.uDrain.value = drain;

    // ---- Camera and sun for the marched shafts (underwater/light.js) ----
    const m = camera.matrixWorld.elements;
    const tanHalf = Math.tan((camera.fov || 50) * Math.PI / 360);
    light.uTime.value = time;
    light.uAspect.value = aspect;
    light.uTanHalfFov.value = tanHalf;
    light.uCamPos.value.setFromMatrixPosition(camera.matrixWorld);
    light.uCamWorld.value.set(m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]);
    if (sky && sky.sunDir) light.uSunDir.value.copy(sky.sunDir);
    // Looking up into the sun, the march stacks light across the whole frame; ease the
    // overlay back there so the view never whites out. Side-on and away from the sun the
    // shafts stay at full strength and read as angled beams.
    let faceSun = 0;
    if (sky && sky.sunDir) {
      const s = sky.sunDir;
      faceSun = smoothstep(0.25, 0.92, Math.max(-(m[8] * s.x + m[9] * s.y + m[10] * s.z), 0));
    }
    light.uRayMix.value = clamp(shaft * 0.95 * (1 - 0.62 * faceSun), 0, 1);

    rayMesh.visible = under > 0.003 && shaft > 0.004;
    mesh.visible = splash > 0.003;
    return mesh.visible || rayMesh.visible;
  }

  /**
   * Draw the frame. With a dry lens this is the ordinary scene (plus the shafts overlay
   * when it shows). While the water sheet is on the glass the scene is drawn into the
   * half-res target and the water composite goes to the canvas, with the overlay on top.
   */
  function renderFrame(renderer, worldScene, camera) {
    // Keep the renderer's frame statistics across every pass drawn here (shafts, world,
    // water composite, overlay), so renderer.info reports the whole frame's work.
    const autoReset = renderer.info.autoReset;
    renderer.info.autoReset = false;
    renderer.info.reset();
    try {
      drawFrame(renderer, worldScene, camera);
    } finally {
      renderer.info.autoReset = autoReset;
    }
  }

  function drawFrame(renderer, worldScene, camera) {
    // The marched shafts always go into their own HDR target first (half-res on High,
    // smaller on lighter tiers), so the overlay can add a soft tent-upsampled light
    // layer whether or not water is on the glass.
    if (rayMesh.visible) {
      renderer.getDrawingBufferSize(_size);
      const rw = Math.max(2, Math.round(_size.x * rayScale)), rh = Math.max(2, Math.round(_size.y * rayScale));
      if (rw !== rayW || rh !== rayH) {
        rayRT.setSize(rw, rh);
        rayW = rw; rayH = rh;
        light.uRayRes.value.set(rw, rh);
      }
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(rayRT);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(rayScene, orthoCam);
      renderer.setRenderTarget(prevTarget);
    }

    // The sheet still runs its life (mist, drain state) on every tier; the lighter tiers
    // simply skip drawing the half-res composite through the moving water film.
    const compositing = sheet > 0.002 && sheetEnabled;
    if (!compositing) {
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(worldScene, camera);
    } else {
      renderer.getDrawingBufferSize(_size);
      const rw = Math.max(2, Math.round(_size.x * 0.5)), rh = Math.max(2, Math.round(_size.y * 0.5));
      if (rw !== rtW || rh !== rtH) {
        sceneRT.setSize(rw, rh);
        rtW = rw; rtH = rh;
      }
      renderer.setRenderTarget(sceneRT);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(worldScene, camera);
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(glassScene, orthoCam);
    }

    if (mesh.visible || rayMesh.visible) {
      const auto = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(overlayScene, orthoCam);
      renderer.autoClear = auto;
    }
  }

  return {
    mesh,
    rayMesh,
    material: overlayMat,
    glassMaterial: glassMat,
    rayMaterial: rayMat,
    rayOverlayMaterial: rayOverlayMat,
    light,
    uniforms,
    glass: glassU,
    renderTarget: sceneRT,
    rayTarget: rayRT,
    trigger,
    update,
    renderFrame,
    get under() { return underwater.immersion; },
    get shaft() { return shaft; },
    get rays() { return rayMesh.visible; },
    get sheet() { return sheet; },
    get sheetEnabled() { return sheetEnabled; },
    get rayScale() { return rayScale; },
    get drain() { return drain; },
    get film() { return 0; },        // no drying film any more: the sheet's end is clean
    get splash() { return splash; },
    get triggers() { return triggers; },
    get active() { return mesh.visible || rayMesh.visible; },
    get compositing() { return sheet > 0.002 && sheetEnabled; },
    /** Graphics tier: shaft march resolution factor and whether the surfacing sheet draws. */
    setQuality({ rayScale: rs = rayScale, sheet: sh = sheetEnabled } = {}) {
      rayScale = clamp(rs, 0.2, 1);
      sheetEnabled = !!sh;
    },
  };
}

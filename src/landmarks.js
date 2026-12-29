/**
 * Island landfalls: two of the eight islands carry a landmark you can sail up to —
 * a banded lighthouse on the nearest island, whose lamp and sweeping beams come
 * alive at night, and a stranded wreck on a second island, listing in the shallows
 * with an old lantern still burning in its rigging. Everything is procedural
 * geometry built here; nothing is downloaded.
 */
import * as THREE from 'three';
import { clamp, smoothstep } from './math.js';
import { coastRadiusAt, landHeightAt } from './islands.js';

const _col = new THREE.Color();

function frameOf(isl) {
  // Same island-local frame keepShipOffshore uses: delta = R(yaw) * local.
  const c = Math.cos(isl.yaw), s = Math.sin(isl.yaw);
  return {
    toWorld(lx, lz) { return { x: isl.x + lx * c - lz * s, z: isl.z + lx * s + lz * c }; },
  };
}

/** A point at bearing theta and radial fraction k of the island's lobed waterline. */
function shorePoint(isl, theta, k) {
  const r = coastRadiusAt(isl, theta) * k;
  return frameOf(isl).toWorld(Math.cos(theta) * r, Math.sin(theta) * r);
}

function pickShore(islands, isl, want, k) {
  // Try a ring of bearings and keep the one whose land height best matches `want`
  // (the tower wants high, dry ground set back from the beach; the wreck wants the
  // low, gentle shallows).
  let best = null, bestScore = -Infinity;
  for (let i = 0; i < 16; i++) {
    const theta = (i / 16) * Math.PI * 2 + 0.31;
    const p = shorePoint(isl, theta, k);
    const h = landHeightAt(islands, p.x, p.z);
    const score = want === 'high' ? Math.min(h, want === 'high' ? 18 : 0) : -Math.abs(h - 1.5);
    if (score > bestScore) { bestScore = score; best = { theta, x: p.x, z: p.z, h }; }
  }
  return best;
}


// ---- Lighthouse beam -------------------------------------------------------------
// A light shaft is only visible where it scatters off something: clean night air shows a
// thin pale ray, mist lights it up strongly and swallows its far end. The cone mesh runs
// from the lamp (z = 0) out along +Z; the shader brightens where the line of sight passes
// through the thickness of the shaft and attenuates with distance through the fog.
const BEAM_VERT = /* glsl */ `
  uniform float uLen;
  varying float vS;
  varying vec3 vWorld;
  varying vec3 vNormalW;
  void main() {
    vS = position.z / uLen;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BEAM_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform float uNight;
  uniform float uMist;     // sea-fog density (per metre): ~0.0007 clear … ~0.02 storm
  uniform float uLen;
  uniform float uTime;
  uniform float uGain;
  varying float vS;
  varying vec3 vWorld;
  varying vec3 vNormalW;

  float h3(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float n3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(h3(i), h3(i + vec3(1.0, 0.0, 0.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 0.0)), h3(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(h3(i + vec3(0.0, 0.0, 1.0)), h3(i + vec3(1.0, 0.0, 1.0)), f.x), mix(h3(i + vec3(0.0, 1.0, 1.0)), h3(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z);
  }

  void main() {
    float s = clamp(vS, 0.0, 1.0);
    float dist = s * uLen;
    vec3 V = normalize(cameraPosition - vWorld);
    vec3 N = normalize(vNormalW);
    // Look through the core of the shaft: brightest mid-beam, fading at the silhouette.
    float core = pow(smoothstep(0.0, 0.88, abs(dot(N, V))), 1.7);
    // Scattering: thicker mist gives more glow per metre but eats the beam faster. Heavy
    // mist saturates gently, so the shaft brightens without blowing out to white.
    float sigma = 0.003 + uMist * 1.55;
    float amp = max(sigma / (sigma + 0.060), 0.17);
    float ext = exp(-sigma * dist);
    float endFade = 1.0 - smoothstep(0.68, 1.0, s);
    float headFade = smoothstep(0.0, 0.03, s);
    // Uneven mist drifting through the beam, so the shaft is never a flat solid.
    vec3 q = vWorld * 0.15 + vec3(uTime * 0.045, -uTime * 0.02, uTime * 0.03);
    float dust = 0.70 + 0.42 * n3(q) + 0.24 * n3(q * 2.3 + 7.1);
    float I = uNight * uGain * core * amp * ext * endFade * headFade * dust * (1.0 - 0.35 * s);
    gl_FragColor = vec4(uColor * I, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Soft round glow around the lamp room: a sphere shaded by facing so its rim dissolves
// into the night (a flat additive sphere shows as a hard-edged ball in thick fog).
const HALO_VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vW;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const HALO_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uColor;
  uniform float uGlow;
  varying vec3 vN;
  varying vec3 vW;
  void main() {
    float f = abs(dot(normalize(vN), normalize(cameraPosition - vW)));
    float g = 0.72 * pow(f, 2.2) + 0.28 * pow(f, 7.0);
    gl_FragColor = vec4(uColor * g * uGlow, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function buildLighthouse(isl, islands) {
  const spot = pickShore(islands, isl, 'high', 0.86);
  const baseY = Math.max(spot.h, landHeightAt(islands, spot.x, spot.z)) - 0.35;
  const g = new THREE.Group();
  g.name = 'lighthouse';
  g.position.set(spot.x, baseY, spot.z);
  g.rotation.y = Math.atan2(isl.x - spot.x, isl.z - spot.z); // door faces the sea

  const stone = new THREE.MeshStandardMaterial({ color: 0x8d897f, roughness: 0.9 });
  const white = new THREE.MeshStandardMaterial({ color: 0xe8e4d8, roughness: 0.72 });
  const red = new THREE.MeshStandardMaterial({ color: 0xb83a2c, roughness: 0.72 });
  const iron = new THREE.MeshStandardMaterial({ color: 0x23272d, roughness: 0.5, metalness: 0.55 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x5a1f19, roughness: 0.6, metalness: 0.15 });
  const glassMat = new THREE.MeshStandardMaterial({ color: 0xfff0c6, emissive: 0xffb24d, emissiveIntensity: 0.3, roughness: 0.22, metalness: 0.1 });

  const add = (geo, mat, y, cast = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.y = y;
    m.castShadow = cast; m.receiveShadow = true;
    g.add(m); return m;
  };

  // Plinth, a little wider than the tower foot, sunk into the hilltop.
  add(new THREE.CylinderGeometry(3.5, 4.1, 2.4, 14), stone, 0.3);

  // Tapered banded tower: five storeys of alternating white and red.
  const H = 22, BANDS = 5, r0 = 2.75, r1 = 1.7;
  for (let i = 0; i < BANDS; i++) {
    const y0 = 1.4 + (i / BANDS) * H, y1 = 1.4 + ((i + 1) / BANDS) * H;
    const rad0 = r0 + (r1 - r0) * (i / BANDS), rad1 = r0 + (r1 - r0) * ((i + 1) / BANDS);
    add(new THREE.CylinderGeometry(rad1, rad0, y1 - y0, 14, 1, true), i % 2 === 0 ? white : red, (y0 + y1) / 2);
  }
  // Door and a few slit windows so it reads as a building from the water.
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.15, 2.2, 0.4), iron);
  door.position.set(0, 2.5, r0 - 0.12); g.add(door);
  for (let i = 0; i < 3; i++) {
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.95, 0.3), iron);
    const wy = 6.6 + i * 5.4, wr = r0 + (r1 - r0) * ((wy - 1.4) / H) - 0.08;
    w.position.set(0, wy, wr); w.rotation.z = 0.6; g.add(w);
  }

  // Gallery deck, railing and the glazed lamp room.
  const topY = 1.4 + H;
  add(new THREE.CylinderGeometry(2.55, 2.2, 0.45, 14), iron, topY + 0.1);
  const rail = add(new THREE.TorusGeometry(2.38, 0.065, 5, 20), iron, topY + 1.25, false);
  rail.rotation.x = Math.PI / 2;
  const midRail = add(new THREE.TorusGeometry(2.38, 0.04, 5, 20), iron, topY + 0.72, false);
  midRail.rotation.x = Math.PI / 2;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.05, 5), iron);
    post.position.set(Math.cos(a) * 2.38, topY + 0.82, Math.sin(a) * 2.38);
    g.add(post);
  }
  const lampY = topY + 1.75;
  add(new THREE.CylinderGeometry(1.42, 1.42, 0.35, 12), iron, topY + 0.48);
  const glass = add(new THREE.CylinderGeometry(1.32, 1.32, 2.1, 12), glassMat, lampY, false);
  glass.receiveShadow = false;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.11, 2.1, 0.11), iron);
    bar.position.set(Math.cos(a) * 1.34, lampY, Math.sin(a) * 1.34);
    g.add(bar);
  }
  // The lamp itself: a glowing sphere inside the lantern room.
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe6b0 });
  const lampBall = new THREE.Mesh(new THREE.SphereGeometry(0.62, 10, 8), lampMat);
  lampBall.position.y = lampY; g.add(lampBall);

  add(new THREE.CylinderGeometry(1.6, 1.6, 0.28, 12), iron, lampY + 1.14);
  add(new THREE.ConeGeometry(1.72, 2.0, 12), roofMat, lampY + 2.28);
  add(new THREE.SphereGeometry(0.22, 8, 6), iron, lampY + 3.35, false);

  // The warm lamp light and the two sweeping beams (both fade up at night).
  const light = new THREE.PointLight(0xffd08a, 0, 120, 2);
  light.position.set(0, lampY, 0);
  g.add(light);

  const beamLen = 62;
  const beamGeo = new THREE.ConeGeometry(4.6, beamLen, 14, 1, true);
  beamGeo.translate(0, -beamLen / 2, 0);
  beamGeo.rotateX(-Math.PI / 2); // apex at the lamp, spreading out along +Z
  const beamMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xffe7b8) },
      uNight: { value: 0 },
      uMist: { value: 0.0007 },
      uLen: { value: beamLen },
      uTime: { value: 0 },
      uGain: { value: 0.62 },
    },
    vertexShader: BEAM_VERT,
    fragmentShader: BEAM_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  beamMat.opacity = 0;      // effective strength, kept for getState()/probes
  const beamPivot = new THREE.Group();
  beamPivot.position.y = lampY;
  const beamA = new THREE.Mesh(beamGeo, beamMat);
  const beamB = new THREE.Mesh(beamGeo, beamMat);
  beamB.rotation.y = Math.PI;
  beamA.visible = beamB.visible = false;
  beamA.renderOrder = beamB.renderOrder = 4;
  beamPivot.add(beamA, beamB);
  g.add(beamPivot);

  // A small soft halo around the lamp room so the tower reads from afar.
  const haloMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0xffd694) }, uGlow: { value: 0 } },
    vertexShader: HALO_VERT,
    fragmentShader: HALO_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  haloMat.opacity = 0;      // effective strength, kept for probes
  const halo = new THREE.Mesh(new THREE.SphereGeometry(2.3, 12, 9), haloMat);
  halo.position.y = lampY; halo.visible = false; halo.renderOrder = 3;
  g.add(halo);

  return { group: g, light, glassMat, lampMat, lampBall, beamPivot, beamA, beamB, beamMat, halo, haloMat, lampY, spot, beamOpacity: 0, kind: 'lighthouse' };
}

function buildWreck(isl, islands) {
  const spot = pickShore(islands, isl, 'low', 0.955);
  const baseY = Math.max(-0.95, landHeightAt(islands, spot.x, spot.z) - 0.55);
  const g = new THREE.Group();
  g.name = 'wreck';
  g.position.set(spot.x, baseY, spot.z);
  const toSea = Math.atan2(spot.x - isl.x, spot.z - isl.z);
  g.rotation.y = toSea + 0.5;       // bow pointing along the beach at a stranded angle
  const body = new THREE.Group();
  body.rotation.set(0.10, 0, 0.24); // listing to one side and down by the bow
  g.add(body);

  const wetWood = new THREE.MeshStandardMaterial({ color: 0x3a2c20, roughness: 0.92 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x5b4531, roughness: 0.88 });
  const moss = new THREE.MeshStandardMaterial({ color: 0x3d4c33, roughness: 0.95 });
  const iron = new THREE.MeshStandardMaterial({ color: 0x262a2f, roughness: 0.55, metalness: 0.5 });
  const cloth = new THREE.MeshStandardMaterial({ color: 0x9a927c, roughness: 0.96, side: THREE.DoubleSide });
  const lanternMat = new THREE.MeshStandardMaterial({ color: 0xffc66a, emissive: 0xff9838, emissiveIntensity: 0.5, roughness: 0.4 });

  // Ribs of a broken hull: torus arcs standing bow-to-stern like a ribcage.
  const RIB_HALF = 3.0;
  const RIB_COUNT = 9;
  for (let i = 0; i < RIB_COUNT; i++) {
    const t = i / (RIB_COUNT - 1);
    const z = (t - 0.5) * 9.0;
    const along = Math.sin(t * Math.PI);
    const rad = RIB_HALF * (0.32 + 0.68 * Math.pow(along, 0.6));
    // Broken away toward the bow: some ribs are only stubs.
    const broken = i === 2 ? 1.15 : i === 7 ? 1.6 : Math.PI;
    const rib = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.15 + 0.05 * along, 5, 14, broken), i < 3 ? wetWood : wood);
    rib.position.set(0, 0, z);
    rib.rotation.z = i === 7 ? -0.3 : 0;
    rib.castShadow = true; rib.receiveShadow = true;
    body.add(rib);
  }
  // Keel and a few strakes of remaining planking.
  const keel = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 8.6), wetWood);
  keel.position.y = 0.12; keel.castShadow = true; body.add(keel);
  for (const side of [-1, 1]) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.5, 5.6), wood);
    plank.position.set(side * 2.35, 1.45, -0.4 + side * 0.5);
    plank.rotation.z = side * 0.55; plank.castShadow = true; body.add(plank);
    const lower = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.45, 3.6), moss);
    lower.position.set(side * 1.45, 0.72, -1.4);
    lower.rotation.z = side * 1.02; lower.castShadow = true; body.add(lower);
  }
  // Stub of the broken mast, leaning out over the water, with a torn scrap of canvas.
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 8.2, 8), wood);
  mast.position.set(0.3, 3.5, 0.6);
  mast.rotation.set(0.38, 0, -0.22);
  mast.castShadow = true; body.add(mast);
  const yard = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 4.4, 6), wood);
  yard.position.set(-0.35, 6.4, 2.1);
  yard.rotation.set(1.05, 0.25, -0.2);
  yard.castShadow = true; body.add(yard);
  // Ragged triangle of sail hanging from the yard.
  const ragGeo = new THREE.BufferGeometry();
  ragGeo.setAttribute('position', new THREE.Float32BufferAttribute([
    -0.9, 6.85, 2.6,  0.55, 6.3, 1.6,  -0.35, 4.9, 2.9,
    -0.9, 6.85, 2.6,  -0.35, 4.9, 2.9,  -1.15, 5.75, 3.2,
  ], 3));
  ragGeo.computeVertexNormals();
  const rag = new THREE.Mesh(ragGeo, cloth);
  rag.castShadow = true; body.add(rag);

  // The last lantern, hung from the mast stub: a warm point of light at night.
  const hook = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 5), iron);
  hook.position.set(0.85, 5.05, 2.45); body.add(hook);
  const lantern = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.19, 0.36, 8), lanternMat);
  lantern.position.set(0.85, 4.62, 2.45); body.add(lantern);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(0.21, 0.18, 8), iron);
  cap.position.set(0.85, 4.9, 2.45); body.add(cap);
  const lamp = new THREE.PointLight(0xffa64d, 0, 14, 2);
  lamp.position.set(0.85, 4.55, 2.45);
  body.add(lamp);

  return { group: g, lanternMat, lamp, kind: 'wreck', spot };
}

export function createLandmarks({ scene, islands, view = null }) {
  const group = new THREE.Group();
  group.name = 'landmarks';
  scene.add(group);
  const items = [];

  if (islands && islands.ready && islands.list && islands.list.length) {
    // The two islands nearest the ship's starting water get the landfalls.
    const sx = -8.4, sz = -11.2;
    const order = islands.list.map((isl, idx) => ({ isl, idx, d: Math.hypot(isl.x - sx, isl.z - sz) })).sort((a, b) => a.d - b.d);
    const near = order[0].isl, second = order[1].isl;
    const lh = buildLighthouse(near, islands);
    const wk = buildWreck(second, islands);
    near.landmark = 'lighthouse'; near.landmarkName = 'Lantern Isle';
    second.landmark = 'wreck'; second.landmarkName = 'Cinder Head';
    group.add(lh.group, wk.group);
    items.push(lh, wk);

    const center = new THREE.Vector3();
    if (view && view.add) {
      for (const item of items) {
        const c = item.group.position;
        const big = item.kind === 'lighthouse';
        center.set(c.x, c.y + (big ? 12 : 2), c.z);
        const grp = item.group;
        item.viewEntry = view.add({
          name: 'landmark-' + item.kind, kind: 'landmark',
          // Generous spheres: the ship views these from tens of metres offshore, so the
          // culling volume has to reach out past where a boat can get.
          sphere: new THREE.Sphere(center.clone(), big ? 130 : 70),
          apply: (on) => { grp.visible = on; },
        });
      }
    }
  }

  const lh = items.find((i) => i.kind === 'lighthouse') || null;
  const wk = items.find((i) => i.kind === 'wreck') || null;
  let nightNow = 0, timeNow = 0;

  function update(time, night = 0, fogDensity = 0.0007) {
    nightNow = clamp(night, 0, 1);
    timeNow = time;
    if (lh) {
      lh.glassMat.emissiveIntensity = 0.3 + 2.8 * nightNow;
      _col.setRGB(1.0, 0.80, 0.55).multiplyScalar(0.55 + 2.4 * nightNow);
      lh.lampMat.color.copy(_col);
      lh.light.intensity = 420 * nightNow;
      // The beams sweep slowly and only exist after dark. The shader scatters them through
      // the sea fog, so they show thin in clear air and shorten to a bright stub in thick mist.
      const on = nightNow > 0.02;
      const mist = Math.max(0, fogDensity);
      lh.beamA.visible = lh.beamB.visible = on;
      const u = lh.beamMat.uniforms;
      u.uNight.value = nightNow;
      u.uMist.value = mist;
      u.uTime.value = time;
      const sigma = 0.003 + mist * 1.55;
      lh.beamOpacity = 0.62 * nightNow * Math.max(sigma / (sigma + 0.060), 0.17);
      lh.beamMat.opacity = lh.beamOpacity;
      lh.beamPivot.rotation.y = time * 0.42;
      lh.halo.visible = on;
      // The lamp's halo swells and brightens as the mist thickens around it.
      const murk = clamp(mist / 0.022, 0, 1.6);
      const glow = nightNow * (0.15 + 0.17 * murk);
      lh.haloMat.uniforms.uGlow.value = glow;
      lh.haloMat.opacity = glow;
      lh.halo.scale.setScalar(1 + murk * 0.45);
    }
    if (wk) {
      wk.lanternMat.emissiveIntensity = 0.5 + 2.6 * nightNow;
      wk.lamp.intensity = 9 * nightNow;
    }
  }

  function getState() {
    return {
      ready: items.length > 0,
      time: +timeNow.toFixed(2), night: +nightNow.toFixed(2),
      items: items.map((it) => ({
        kind: it.kind, x: +it.group.position.x.toFixed(1), y: +it.group.position.y.toFixed(1), z: +it.group.position.z.toFixed(1),
        visible: it.group.visible,
        light: it.kind === 'lighthouse' ? +it.light.intensity.toFixed(1) : +it.lamp.intensity.toFixed(2),
        beamOpacity: it.kind === 'lighthouse' ? +it.beamOpacity.toFixed(3) : 0,
        beamsVisible: it.kind === 'lighthouse' ? it.beamA.visible : false,
      })),
      lighthouseIsland: islands && islands.ready ? (islands.list.find((i) => i.landmark === 'lighthouse') || null)?.landmarkName || null : null,
      wreckIsland: islands && islands.ready ? (islands.list.find((i) => i.landmark === 'wreck') || null)?.landmarkName || null : null,
    };
  }

  return { group, items, update, getState };
}

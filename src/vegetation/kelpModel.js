/**
 * Kelp model assets. The full-detail plant comes from the bundled GLB (geometry, KTX2
 * colour + normal maps and its wind weights); the two lighter levels are simplified
 * copies of that same plant used at distance. Every level is rendered instanced with
 * the same patched material, which bends each plant with Riptide's swell field.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { waveGLSL } from '../waves.js';

const BASE = import.meta.env.BASE_URL || '/';
export const KELP_MODEL_URL = `${BASE}models/kelp-stalk-v1-lod0.glb`;
const KELP_LOD_URLS = [`${BASE}models/kelp-lod-1.json`, `${BASE}models/kelp-lod-2.json`];
const BASIS_PATH = `${BASE}basis/`;

const WAVES = waveGLSL();

// Height of the bundled plant in model units; baked for the simplified levels.
export const KELP_MODEL_HEIGHT = 5.9148;

// The model's own _wind weights: x = how far up the plant the vertex is (0 at the
// holdfast, 1 at the tips), y = frond phase, z = frond family, w = free.
const KELP_PROJECT = /* glsl */ `
  vec4 kLocal = vec4( transformed, 1.0 );
  vec3 kBase = vec3( 0.0 );
  vec4 kWorld = vec4( 0.0 );
  float kHeight = ${KELP_MODEL_HEIGHT.toFixed(4)};
  #ifdef USE_INSTANCING
    mat4 kIm = instanceMatrix;
    kBase = ( modelMatrix * vec4( kIm[3].xyz, 1.0 ) ).xyz;
    kWorld = modelMatrix * ( kIm * kLocal );
    // The model is 5.9148 units tall; its instance Y scale turns that into metres.
    kHeight = ${KELP_MODEL_HEIGHT.toFixed(4)} * max( length( kIm[1].xyz ), 0.001 );
  #else
    kWorld = modelMatrix * kLocal;
    kBase = kWorld.xyz;
  #endif

  float kFlex = clamp( _wind.x, 0.0, 1.0 );
  float kPhase = _wind.y;
  float kFam = _wind.z;
  // The same swell field that drives the ocean surface, sampled at the plant's holdfast.
  vec2 kSlope;
  float kWave = ambientWave( kBase.xz, uKelpTime, uKelpGain, kSlope );
  const vec2 kAlong = vec2( 0.942755, -0.333487 );
  // Secondary motion arrives late: the tip feels the swell after the stipe does.
  float kLag = 0.35 + kPhase * 0.95 + kFam * 0.35;
  vec2 kLagSlope;
  float kLagWave = ambientWave( kBase.xz - kAlong * 0.6, uKelpTime - kLag, uKelpGain, kLagSlope );
  float kTip = kHeight * ( 0.050 + 0.032 * uKelpGain );
  float kBend = pow( kFlex, 1.3 );
  float kSec = pow( kFlex, 1.9 );
  // aBend is the plant's spring state (set in the update loop); the rest is the
  // immediate swell response. Both vanish at the holdfast, so roots stay planted.
  vec2 kPrimary = aBend + kAlong * kWave * 0.42;
  vec2 kSecondary = ( kLagSlope * 2.0 + kAlong * kLagWave * 0.85 ) * mix( 0.55, 1.0, kPhase );
  // A slow current sweeps the whole forest from side to side and every frond flutters
  // on its own clock, so the plants keep moving even down in the still water near the
  // seabed where the surface swell is only a distant pull.
  float kFlow = uKelpTime * 0.31 + kBase.x * 0.038 + kBase.z * 0.052;
  vec2 kSurge = vec2( 0.70, 0.34 ) * ( sin( kFlow ) + 0.45 * sin( kFlow * 1.9 + 1.3 + kPhase * 6.283 ) );
  kSurge += kAlong * 0.35 * sin( uKelpTime * 0.83 + kPhase * 6.283 + kFam * 2.4 );
  vec2 kFlutter = vec2(
    sin( uKelpTime * ( 1.05 + kFam * 0.5 ) + kPhase * 6.283 + kFlex * 4.2 ),
    cos( uKelpTime * ( 1.15 + kFam * 0.4 ) + kPhase * 4.7 + kBase.x * 0.2 )
  );
  kWorld.xz += ( kPrimary * kBend + kSecondary * kSec + kSurge * 0.13 * ( 0.4 + 0.6 * kSec ) ) * kTip;
  kWorld.xz += kFlutter * kSec * kTip * 0.085;
  kWorld.y += ( kWave * 0.42 + kLagWave * 0.34 ) * kSec * kTip * 0.45;

  vKelpWorld = kWorld.xyz;
  vKelpFlex = kFlex;
  vKelpPhase = kPhase;
  // A stable per-plant random value from its holdfast position.
  vKelpVar = fract( sin( dot( kBase.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  vec4 mvPosition = viewMatrix * kWorld;
  gl_Position = projectionMatrix * mvPosition;
`;

/** Patch the model material so the vertex stage bends it with the shared swell. */
function patchKelpMaterial(material, shared) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uKelpTime = shared.uKelpTime;
    shader.uniforms.uKelpGain = shared.uKelpGain;
    shader.uniforms.uKelpSunDir = shared.uKelpSunDir;
    shader.uniforms.uKelpSunColor = shared.uKelpSunColor;
    shader.uniforms.uKelpFillColor = shared.uKelpFillColor;
    shader.uniforms.uKelpUnder = shared.uKelpUnder;
    shader.uniforms.uKelpTrans = shared.uKelpTrans;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uKelpTime;
        uniform float uKelpGain;
        attribute vec2 aBend;
        attribute vec4 _wind;
        varying vec3 vKelpWorld;
        varying float vKelpFlex;
        varying float vKelpPhase;
        varying float vKelpVar;
        ${WAVES}`
      )
      .replace('#include <project_vertex>', KELP_PROJECT);
    // Shading enhancements on the model's own PBR material:
    //  - the brown/olive texture is re-tinted to a rich sea-green, richer through the middle
    //    of the plant (stipe and broad lower blades) and lighter toward the waving tips;
    //  - each plant drifts a little in value and warmth so the forest is not one flat green;
    //  - the middle of the plant is shaded as a rounded, translucent body: light wraps
    //    around the stipe and blades and glows through the leaf body instead of hitting a
    //    flat ribbon;
    //  - sunlight glows through thin fronds when the sun sits behind them;
    //  - below the surface a soft down-welling fill lights the forest through the haze.
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vKelpWorld;
        varying float vKelpFlex;
        varying float vKelpPhase;
        varying float vKelpVar;
        uniform vec3 uKelpSunDir;
        uniform vec3 uKelpSunColor;
        uniform vec3 uKelpFillColor;
        uniform float uKelpUnder;
        uniform float uKelpTrans;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Sea-green re-tint: keep the texture's light and dark detail (luminance) and its
        // chroma variation, but push the hue from brown/olive to green. The middle of the
        // plant gets a fuller, deeper green and the tips a lighter one.
        float kLum = max( dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) ), 1e-4 );
        vec3 kChroma = diffuseColor.rgb / kLum;
        float kStipeC = smoothstep( 0.04, 0.30, vKelpFlex ) * ( 1.0 - smoothstep( 0.64, 0.95, vKelpFlex ) );
        float kTipsC = smoothstep( 0.70, 1.0, vKelpFlex );
        vec3 kGreenChroma = mix( vec3( 0.56, 1.18, 0.42 ), vec3( 0.76, 1.13, 0.38 ), step( 0.68, vKelpVar ) );
        vec3 kGreen = mix( kChroma, kGreenChroma, 0.88 ) * kLum;
        kGreen *= mix( 0.88, 1.14, vKelpVar ) * ( 0.92 + 0.22 * kStipeC + 0.12 * kTipsC );
        diffuseColor.rgb = mix( diffuseColor.rgb, kGreen, 0.95 );`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          vec3 kEye = normalize( cameraPosition - vKelpWorld );
          vec3 kSun = normalize( uKelpSunDir );
          float kBack = pow( saturate( dot( kEye, -kSun ) ), 2.4 );
          float kThin = pow( clamp( vKelpFlex, 0.0, 1.0 ), 1.25 );
          float kLeaf = 0.55 + 0.45 * sin( vKelpPhase * 6.283 + vKelpWorld.y * 0.9 );
          reflectedLight.directDiffuse += diffuseColor.rgb * uKelpSunColor * kBack * kThin * ( 0.30 + 0.70 * kLeaf ) * uKelpTrans;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * uKelpFillColor * uKelpUnder * ( 0.30 + 0.70 * vKelpFlex );
          // The middle of the plant: light wraps around the stipe and broad blades, and a
          // soft translucent body glow sits in the leaf instead of a flat lit ribbon.
          #if NUM_DIR_LIGHTS > 0
            vec3 kKey = normalize( directionalLights[ 0 ].direction );
            float kFace = dot( normalize( normal ), kKey );
            float kWrap = smoothstep( -0.65, 0.95, kFace );
            float kStipe = smoothstep( 0.06, 0.32, vKelpFlex ) * ( 1.0 - smoothstep( 0.66, 0.96, vKelpFlex ) );
            float kBody = 0.40 + 0.60 * pow( saturate( 0.5 - 0.5 * kFace ), 2.0 );
            vec3 kMid = diffuseColor.rgb * directionalLights[ 0 ].color * kStipe * ( kWrap * 0.24 + kBody * 0.16 );
            reflectedLight.directDiffuse += kMid;
            // Under water the mid-section also picks up the cool down-welling fill on its rim.
            reflectedLight.indirectDiffuse += diffuseColor.rgb * uKelpFillColor * uKelpUnder * kStipe * ( 0.25 + 0.35 * kWrap );
          #endif
        }`
      );
  };
  material.customProgramCacheKey = () => 'riptide-kelp-swell-v4';
  // A soft wet sheen picks up the low sun along the fronds.
  material.sheen = 0.35;
  material.sheenRoughness = 0.6;
  material.sheenColor = new THREE.Color('#7fbf7a');
  material.side = THREE.DoubleSide;
  material.alphaTest = 0.5;
  material.transparent = false;
  material.depthWrite = true;
  material.depthTest = true;
  material.needsUpdate = true;
  return material;
}

function geometryFromLod(data) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(data.position, 3));
  // A few far-LOD vertices carry a zero-length normal. Normalising those in the
  // lighting shader yields NaN, which the HalfFloat water-on-lens target turns into
  // black blocks all over the picture. Give them a valid up-facing normal instead.
  const normals = new Float32Array(data.normal);
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    if (x * x + y * y + z * z < 1e-8) { normals[i] = 0; normals[i + 1] = 1; normals[i + 2] = 0; }
  }
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(data.color, 3));
  geo.setAttribute('_wind', new THREE.Float32BufferAttribute(data.wind, 4));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Kelp level ${url} failed (${res.status})`);
  return res.json();
}

/**
 * Load the full kelp plant and its lighter levels. Resolves to geometries, a shared
 * patched material and triangle counts for each level (near, medium, far).
 */
export async function loadKelpModel(renderer, shared) {
  const ktx2 = new KTX2Loader().setTranscoderPath(BASIS_PATH).detectSupport(renderer);
  const loader = new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  const [gltf, mediumData, farData] = await Promise.all([
    loader.loadAsync(KELP_MODEL_URL),
    fetchJson(KELP_LOD_URLS[0]),
    fetchJson(KELP_LOD_URLS[1]),
  ]);
  ktx2.dispose();

  let source = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => { if (o.isMesh && !source) source = o; });
  if (!source) throw new Error('Kelp model contains no mesh');

  // Bake the glTF node transform (scale + offset) into the geometry so instance
  // matrices can place each plant directly at its holdfast on the seabed.
  const near = source.geometry;
  near.applyMatrix4(source.matrixWorld);
  near.computeBoundingBox();
  near.computeBoundingSphere();

  const material = patchKelpMaterial(source.material, shared);
  material.name = 'kelp';
  const medium = geometryFromLod(mediumData);
  const far = geometryFromLod(farData);

  const tris = (g) => Math.floor((g.index ? g.index.count : g.attributes.position.count) / 3);
  return {
    material,
    geometries: { near, medium, far },
    triangles: { near: tris(near), medium: tris(medium), far: tris(far) },
    height: KELP_MODEL_HEIGHT,
  };
}

/**
 * Dolphin pod: bottlenose dolphins riding the bow wave. Each animal is built from two
 * smooth, counter-shaded lathe sections hinged at the tail stock, with a swept dorsal fin,
 * paddle pectorals and a notched fluke — so the body can arch, the tail stock can drop on
 * the upstroke and the flukes can lift clear of the water as she dives.
 *
 * Motion is a real porpoising cycle rather than a loop of identical hops: they cruise
 * just under the surface, roll up to breathe (the back and dorsal cut the water, the
 * blowhole opens), arch over and slip back down with the flukes flicking. Now and then
 * one puts in a full leap. Height comes from the live swell so they ride the same sea as
 * the ship. Driven only by ship.speed / wakeStrength; setForce(true|false) overrides.
 */
import * as THREE from 'three';
import { clamp, damp, lerp, smoothstep } from './math.js';

const POD_DEFAULT = 3;
const ACTIVE_SPEED = 1.0;        // m/s through the water before the pod joins
const CYCLE_SECONDS = 7.6;       // one full run from midships to the bow and back round
const BOW_F = 8.9;               // ship-local metres ahead of the origin the run ends
const STERN_F = 2.2;             // …and where the run starts, beside midships
const PIVOT_Z = 0.14;            // hinge between the front body and the tail stock
const CRUISE_Y = -0.36;          // body-centre depth while cruising under the surface

// Rarity: under way with no pod forced, the game rolls once per second. A hit (0.10%) starts
// a visit that lasts 34–62 s; afterwards there is a short cooldown, then the rolls resume.
const RARE_CHANCE = 0.001;
const ROLL_INTERVAL = 1.0;
const VISIT_MIN = 34;
const VISIT_MAX = 62;
const COOLDOWN_SECONDS = 25;

// Radius profile from nose (+z) to tail stock, in metres. A short bottle-shaped rostrum,
// a sharp crease where the beak meets the steep forehead (melon), a deep chest tapering
// into a slim peduncle.
const PROFILE = [
  [0.0, 1.150], [0.020, 1.142], [0.036, 1.120], [0.050, 1.085], [0.058, 1.040], [0.060, 0.995],
  [0.056, 0.955], [0.050, 0.930], [0.072, 0.900], [0.108, 0.870], [0.138, 0.835], [0.158, 0.790],
  [0.172, 0.735], [0.186, 0.680], [0.204, 0.600], [0.222, 0.500], [0.236, 0.390], [0.243, 0.270],
  [0.240, 0.150], [0.228, 0.020], [0.208, -0.110], [0.182, -0.250], [0.152, -0.390], [0.122, -0.530],
  [0.095, -0.660], [0.071, -0.780], [0.051, -0.890], [0.035, -0.985], [0.020, -1.055], [0.0, -1.085],
];
const TAIL_TIP = -1.085;

function radiusAt(z) {
  if (z >= PROFILE[0][1]) return 0;
  for (let i = 0; i < PROFILE.length - 1; i++) {
    const a = PROFILE[i], b = PROFILE[i + 1];
    if (z <= a[1] && z >= b[1]) {
      const t = (a[1] - z) / Math.max(a[1] - b[1], 1e-6);
      return lerp(a[0], b[0], t);
    }
  }
  return 0;
}

/** Lathe a radius/z profile into a smooth body section, slightly taller than it is wide. */
function latheBody(points) {
  // Callers hand the profile over nose → tail (descending z). LatheGeometry only winds
  // outward-facing triangles for points running low → high along its axis, so reverse
  // them here; the lathe's +Y then becomes the nose (+Z).
  const ordered = [...points].reverse().map(([r, z]) => new THREE.Vector2(r, z));
  const g = new THREE.LatheGeometry(ordered, 22);
  g.rotateX(Math.PI / 2);        // lathe +Y now runs along +Z from the tail stock to the nose
  g.scale(0.94, 1.05, 1.0);
  g.computeVertexNormals();
  return g;
}

const SKIN = {
  back: new THREE.Color('#1d2a38'),
  shoulder: new THREE.Color('#8698a6'),
  flank: new THREE.Color('#728a9c'),
  belly: new THREE.Color('#e6e4dc'),
};

/**
 * Counter-shading: dark cape over the back, mid blue-grey flank, cream belly, and a paler
 * shoulder blaze sweeping back from above the eye under the dorsal fin.
 */
function shadeBody(g) {
  const pos = g.attributes.position, nor = g.attributes.normal;
  const col = new Float32Array(nor.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < nor.count; i++) {
    const z = pos.getZ(i), ny = nor.getY(i);
    c.copy(SKIN.flank).lerp(SKIN.back, smoothstep(0.12, 0.50, ny)).lerp(SKIN.belly, smoothstep(-0.15, -0.60, ny));
    // Pale shoulder blaze from above the eye back under the dorsal fin.
    const blaze = smoothstep(0.36, 0.56, z) * (1 - smoothstep(0.78, 0.90, z))
      * smoothstep(-0.20, 0.10, ny) * (1 - smoothstep(0.38, 0.60, ny));
    c.lerp(SKIN.shoulder, blaze * 0.6);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

/** A thin dark gape line for one side (+X) of the head: beak tip back to the mouth corner. */
function makeMouthGeometry() {
  const pts = [];
  const tip = 1.135, corner = 0.912;
  for (const z of [tip, 1.105, 1.05, 1.00, 0.96, 0.93, corner]) {
    const t = (z - corner) / (tip - corner);          // 1 at the tip, 0 at the corner
    const vn = lerp(-0.09, -0.25, t);                 // rises toward the corner
    const r = radiusAt(Math.min(z, 1.142));
    pts.push(new THREE.Vector3(r * 0.94 * Math.cos(Math.asin(vn)) * 1.012, r * 1.05 * vn, z));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 20, 0.0052, 5, false);
}

/** Slim and slightly deepen the tail stock (rear section only), then re-derive normals. */
function compressTail(g) {
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const k = smoothstep(0.10, -0.90, pos.getZ(i));
    pos.setX(i, pos.getX(i) * lerp(1, 0.72, k));
    pos.setY(i, pos.getY(i) * lerp(1, 1.07, k));
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

function makeFrontGeometry() {
  // Nose back to the hinge line; the last two rings tuck inward so they stay inside the
  // tail stock however far it bends. (Nose → tail.)
  const pts = PROFILE.filter(([, z]) => z >= PIVOT_Z);
  pts.push([radiusAt(0.115) * 0.94, 0.115], [radiusAt(0.09) * 0.86, 0.09]);
  return shadeBody(latheBody(pts));
}

function makeRearGeometry() {
  // Lead-in rings sit just under the front's skin and guide the surface into the hinge
  // ring; from there the true profile runs on down the tail stock. (Nose → tail.)
  const pts = [[radiusAt(0.20) * 0.90, 0.20], [radiusAt(0.17) * 0.94, 0.17], [radiusAt(PIVOT_Z), PIVOT_Z]];
  for (const [r, z] of PROFILE) if (z <= PIVOT_Z) pts.push([r, z]);
  return shadeBody(compressTail(latheBody(pts)));
}

function extrudeShape(shape, depth, bevel, curveSegments) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, steps: 1, curveSegments,
  });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

function makeDorsalGeometry() {
  // Falcate dorsal fin: long leading edge sweeping back to a hooked tip, concave trailing edge.
  const s = new THREE.Shape();
  s.moveTo(0.30, -0.04);
  s.quadraticCurveTo(0.16, 0.00, 0.03, 0.17);
  s.quadraticCurveTo(-0.06, 0.29, -0.29, 0.34);
  s.quadraticCurveTo(-0.25, 0.23, -0.23, 0.09);
  s.quadraticCurveTo(-0.22, 0.01, -0.20, -0.04);
  s.closePath();
  const g = extrudeShape(s, 0.012, 0.006, 6);    // ~2.4 cm thick: a thin blade, not a slab
  g.rotateY(-Math.PI / 2);       // shape x → +Z (forward), thickness → lateral
  return g;
}

function makeFlukeGeometry() {
  // Swept-back flukes with a central notch; shape +Y becomes trailing (−Z) after lay-down.
  const s = new THREE.Shape();
  s.moveTo(0, -0.06);
  s.quadraticCurveTo(0.17, -0.035, 0.375, 0.25);
  s.quadraticCurveTo(0.28, 0.305, 0.145, 0.235);
  s.quadraticCurveTo(0.055, 0.18, 0, 0.105);
  s.quadraticCurveTo(-0.055, 0.18, -0.145, 0.235);
  s.quadraticCurveTo(-0.28, 0.305, -0.375, 0.25);
  s.quadraticCurveTo(-0.17, -0.035, 0, -0.06);
  const g = extrudeShape(s, 0.014, 0.005, 5);
  g.rotateX(-Math.PI / 2);       // shape y → −Z (trailing), thickness → up
  return g;
}

function makePectoralGeometry() {
  // Paddle-shaped flipper: root at the origin, length along +Y.
  const s = new THREE.Shape();
  s.moveTo(-0.042, 0.0);
  s.quadraticCurveTo(-0.078, 0.08, -0.040, 0.185);
  s.quadraticCurveTo(0.000, 0.285, 0.092, 0.385);   // slender blade sweeping to a pointed tip
  s.quadraticCurveTo(0.088, 0.275, 0.062, 0.170);
  s.quadraticCurveTo(0.048, 0.075, 0.044, 0.0);
  s.closePath();
  return extrudeShape(s, 0.009, 0.0045, 5);
}

// Vertical offset (metres, relative to the water surface) at phase p.
function offsetAt(arcs, p) {
  let y = CRUISE_Y;
  for (const a of arcs) {
    const u = (p - a.start) / a.len;
    if (u > 0 && u < 1) y = Math.max(y, lerp(CRUISE_Y, a.height, Math.pow(Math.sin(Math.PI * u), 0.92)));
  }
  return y;
}

// How far the body is arched / the tail stock dropped, and the fluke stroke, at phase p.
// Rising half: tail stock low, flukes pushing down. Falling half: tail stock high, flukes
// lifting clear as she dives.
function shapeAt(arcs, p, out) {
  out.bend = 0; out.fluke = 0; out.arch = 0;
  for (const a of arcs) {
    const u = (p - a.start) / a.len;
    if (u > 0 && u < 1) {
      const env = Math.pow(Math.sin(Math.PI * u), 0.45);
      const c = Math.cos(Math.PI * u) * env;
      const w = 0.45 + 0.55 * smoothstep(0.18, 0.5, a.height); // leaps flex harder than quiet surfacings
      // Positive = tail stock lifted and flukes cocked up. Rising out of the water the tail
      // trails low and pushes; on the way down the stock lifts and the flukes follow.
      out.bend = -c * 0.34 * w;
      out.fluke = -c * 0.55 * w;
      out.arch = env * w;
      break;
    }
  }
  return out;
}

// Porpoising programme per animal in the pod: one full leap, one higher breach and quiet
// breath-surfacings, staggered so the pod never moves in unison.
// Arc lengths are kept short enough that the flights read as brisk ballistic arcs at
// bow-riding speed, not slow hops.
const ROUTINES = [
  [{ start: 0.08, len: 0.135, height: 0.95 }, { start: 0.62, len: 0.12, height: 0.18 }],
  [{ start: 0.26, len: 0.12, height: 0.62 }, { start: 0.74, len: 0.12, height: 0.24 }],
  [{ start: 0.10, len: 0.12, height: 0.18 }, { start: 0.50, len: 0.125, height: 0.86 }],
];

export function createDolphins({ scene, ocean, ship, count = POD_DEFAULT }) {
  const group = new THREE.Group();
  group.name = 'dolphins';
  scene.add(group);

  const frontGeo = makeFrontGeometry();
  const rearGeo = makeRearGeometry();
  const dorsalGeo = makeDorsalGeometry();
  const flukeGeo = makeFlukeGeometry();
  const pecGeo = makePectoralGeometry();
  const eyeGeo = new THREE.SphereGeometry(0.022, 10, 8);
  const blowGeo = new THREE.SphereGeometry(0.018, 8, 6);
  const mouthGeo = makeMouthGeometry();
  // Double-sided: the −X copy is a mirrored scale, which flips its winding.
  const mouthMat = new THREE.MeshStandardMaterial({ color: 0x0c141c, roughness: 0.55, metalness: 0.0, side: THREE.DoubleSide });

  // Wet-skin material: fairly smooth and glossy so the sun or moon catches the back.
  // Fins and flukes share the dark tone of the cape, as on a real bottlenose.
  const skinMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.30, metalness: 0.05 });
  const finMat = new THREE.MeshStandardMaterial({ color: 0x1f2c3a, roughness: 0.32, metalness: 0.05 });
  const flukeMat = new THREE.MeshStandardMaterial({ color: 0x202d3b, roughness: 0.32, metalness: 0.05 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x070b10, roughness: 0.18, metalness: 0.1 });
  const blowMat = new THREE.MeshStandardMaterial({ color: 0x10171f, roughness: 0.5 });

  const dolphins = [];
  for (let i = 0; i < count; i++) {
    const mesh = new THREE.Group();
    mesh.name = 'dolphin' + i;
    const front = new THREE.Mesh(frontGeo, skinMat);
    const rearPivot = new THREE.Group();
    rearPivot.position.set(0, 0, PIVOT_Z);
    const rear = new THREE.Mesh(rearGeo, skinMat);
    rearPivot.add(rear);
    mesh.add(front, rearPivot);

    const dorsal = new THREE.Mesh(dorsalGeo, finMat);
    dorsal.position.set(0, radiusAt(0.06) * 1.05 - 0.035, 0.04);
    mesh.add(dorsal);

    const flukes = new THREE.Mesh(flukeGeo, flukeMat);
    flukes.position.set(0, 0, TAIL_TIP - PIVOT_Z + 0.035);
    rearPivot.add(flukes);

    for (const side of [-1, 1]) {
      const pec = new THREE.Mesh(pecGeo, finMat);
      pec.position.set(side * 0.185, -0.095, 0.46);
      pec.rotation.set(0.0, side * 0.50, -side * 2.25); // out, drooping down and swept back
      mesh.add(pec);
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(side * radiusAt(0.80) * 0.94 * 0.985, -0.02, 0.80);
      mesh.add(eye);
      const mouth = new THREE.Mesh(mouthGeo, mouthMat);
      mouth.scale.x = side;               // mirror onto the other side of the beak
      mesh.add(mouth);
    }
    const blow = new THREE.Mesh(blowGeo, blowMat);
    blow.position.set(0, radiusAt(0.62) * 1.05 - 0.004, 0.62);
    blow.scale.set(0.75, 0.32, 1.25);
    mesh.add(blow);

    mesh.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; o.frustumCulled = true; } });
    mesh.visible = false;
    group.add(mesh);
    const routine = ROUTINES[i % ROUTINES.length];
    const k = Math.floor(i / ROUTINES.length);
    const arcs = routine.map((a) => ({
      start: (a.start + k * 0.035) % 0.9, len: a.len, height: a.height * (k ? 0.94 : 1),
    }));
    dolphins.push({
      mesh, rearPivot, flukes,
      side: i % 2 === 0 ? 1 : -1,
      lat: 2.35 + i * 0.45,       // metres off the centreline
      f: STERN_F,
      p: (i * 0.29) % 0.9,        // staggered starts
      period: CYCLE_SECONDS * (0.9 + i * 0.13),
      arcs,
      bob: i * 1.7,
      y: 0,
      pitch: 0, roll: 0, bend: 0, fluke: 0,
      dir: new THREE.Vector3(0, 0, -1),
      pos: new THREE.Vector3(),
      prev: new THREE.Vector3(),
      started: false,
    });
  }

  const state = {
    force: null,          // null = follow ship speed, true/false = override
    presence: 0,          // 0..1 pod visibility
    speed: 0,             // smoothed ship speed driving the run
    time: 0,
    swimming: false,      // true while the pod is with the ship
    visit: 0,             // seconds left of the current rare visit (0 = no pod)
    cooldown: 0,          // quiet seconds before the next roll can hit
    rollTimer: 0,         // accumulates toward the next one-second roll
    rolls: 0,             // how many rarity rolls have been made this session
  };

  const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _target = new THREE.Vector3();
  const _shape = { bend: 0, fluke: 0, arch: 0 };

  /** Ship-local (forward metres, lateral metres) → world x/z. */
  function slotToWorld(f, lat, out) {
    const c = Math.cos(ship.yaw), s = Math.sin(ship.yaw);
    _fwd.set(-s, 0, -c);
    _right.set(c, 0, -s);
    out.x = ship.baseX + _fwd.x * f + _right.x * lat;
    out.z = ship.baseZ + _fwd.z * f + _right.z * lat;
    return out;
  }

  /** Bow-wave lift: a nudge up just ahead of the stem where the wave piles up. */
  function bowLift(f) {
    return 0.10 * smoothstep(4.0, BOW_F, f) * state.presence;
  }

  function update(dt) {
    state.time += dt;
    const underWay = ship.speed > ACTIVE_SPEED || Math.abs(ship.wakeStrength) > 0.25;
    // Rarity: the pod is a rare event. While not forced, one roll per second under way
    // has a 0.10% chance of starting a visit; a visit lasts 34–62 s, then a short cooldown.
    if (state.force === null) {
      const wasVisiting = state.visit > 0;
      state.visit = Math.max(0, state.visit - dt);
      if (wasVisiting && state.visit <= 0) state.cooldown = COOLDOWN_SECONDS;   // quiet spell after a pod leaves
      state.cooldown = Math.max(0, state.cooldown - dt);
      if (underWay && state.cooldown <= 0 && state.visit <= 0) {
        state.rollTimer += dt;
        while (state.rollTimer >= ROLL_INTERVAL) {
          state.rollTimer -= ROLL_INTERVAL;
          state.rolls++;
          if (Math.random() < RARE_CHANCE) {
            state.visit = lerp(VISIT_MIN, VISIT_MAX, Math.random());
            state.rollTimer = 0;
            break;
          }
        }
      } else {
        state.rollTimer = 0;
      }
    }
    const alive = state.force !== null ? !!state.force : state.visit > 0;
    const targetPresence = alive ? 1 : 0;
    state.presence = damp(state.presence, targetPresence, alive ? 1.5 : 1.1, dt);
    const speedNow = state.force ? Math.max(Math.abs(ship.speed), 5.0) : Math.abs(ship.speed);
    state.speed = damp(state.speed, speedNow, 2.0, dt);
    state.swimming = alive || state.presence > 0.03;
    group.visible = state.presence > 0.02;
    if (!group.visible) return;

    const runRate = clamp(state.speed / 5.2, 0.35, 1.35);
    const shipSpeed = Math.max(Math.abs(state.speed), 2.6);
    const now = state.time;

    for (const d of dolphins) {
      const advance = alive ? (dt * runRate) / d.period : dt * 0.02;
      d.p += advance;
      if (d.p >= 1) { d.p -= 1; d.started = false; }
      const p = d.p;

      // Track along the hull from midships up to the bow wave, weaving a little.
      const weave = Math.sin(p * Math.PI * 2 + d.bob) * 0.22;
      const f = lerp(STERN_F, BOW_F, smoothstep(0.0, 0.92, p));
      const lat = d.side * (d.lat + weave * (1 - p * 0.4));
      const xz = slotToWorld(f, lat, _target);
      const waterY = ocean.heightAt(xz.x, xz.z) + bowLift(f);

      // Height above the surface from the porpoising programme, plus the live swell.
      const off = offsetAt(d.arcs, p);
      const y = waterY + off;

      // Pitch follows the real flight-path angle: vertical speed against the speed through
      // the water (the ship's way plus the little surge up the hull).
      const eps = 0.006;
      const offA = offsetAt(d.arcs, Math.max(p - eps, 0));
      const offB = offsetAt(d.arcs, Math.min(p + eps, 1));
      const dpdt = alive ? runRate / d.period : 0.02;
      const vy = ((offB - offA) / Math.max(Math.min(p + eps, 1) - Math.max(p - eps, 0), 1e-4)) * dpdt;
      const pitchTarget = alive ? clamp(Math.atan2(vy * 1.55, shipSpeed + (BOW_F - STERN_F) * dpdt), -0.78, 0.78) : 0;
      d.pitch = damp(d.pitch, pitchTarget, 8.5, dt);

      // Body shape: arch and tail stock on the rise and fall, flukes lifting on the dive.
      shapeAt(d.arcs, p, _shape);
      const cruise = 1 - clamp(_shape.arch * 3, 0, 1);
      const bendTarget = _shape.bend + Math.sin(now * 2.4 + d.bob) * 0.055 * cruise;
      const flukeTarget = _shape.fluke + Math.sin(now * 2.9 + d.bob + 0.6) * 0.14 * cruise;
      d.bend = damp(d.bend, bendTarget, 10, dt);
      d.fluke = damp(d.fluke, flukeTarget, 12, dt);

      // A slight bank toward the hull on the way up so the back and eye catch the light.
      // Local +X is the animal's left, so leaning toward the ship is a negative roll on
      // the starboard side and a positive one on the port.
      const rollTarget = -d.side * (0.12 + 0.08 * Math.sin(now * 0.55 + d.bob)) * (0.45 + 0.55 * _shape.arch) + Math.sin(now * 0.8 + d.bob) * 0.07 * cruise;
      d.roll = damp(d.roll, rollTarget, 3.5, dt);

      // Heading: along the ship's track, drifting in toward the stem as she goes forward.
      const c = Math.cos(ship.yaw), s = Math.sin(ship.yaw);
      const inward = -d.side * 0.14 * (0.3 + p * 0.7);
      d.dir.set(-s + c * inward, 0, -c - s * inward);
      if (d.started) {
        const k = 1 - Math.exp(-3.0 * dt);
        const vx = (xz.x - d.pos.x) / Math.max(dt, 1e-3), vz = (xz.z - d.pos.z) / Math.max(dt, 1e-3);
        d.dir.x = lerp(d.dir.x, vx, k * 0.25);
        d.dir.z = lerp(d.dir.z, vz, k * 0.25);
      }
      d.started = true;
      d.pos.set(xz.x, y, xz.z);
      d.prev.copy(d.pos);

      // Vertical easing only removes single-frame jitter; it must not blunt the arc.
      d.y = d.y === 0 ? y : damp(d.y, y, 26, dt);

      d.mesh.position.set(d.pos.x, d.y, d.pos.z);
      _target.set(d.pos.x + d.dir.x * 3, d.y, d.pos.z + d.dir.z * 3);
      d.mesh.lookAt(_target);              // +Z (nose) along the heading
      d.mesh.rotateX(-d.pitch);            // nose up on the rise, down on the dive
      d.mesh.rotateZ(d.roll);

      d.rearPivot.rotation.x = d.bend;
      d.flukes.rotation.x = d.fluke;

      const sc = 0.94 + 0.14 * state.presence;   // ~2.7 m at full size, about a bottlenose
      d.mesh.scale.setScalar(sc);
      d.mesh.visible = state.presence > 0.04;
    }
  }

  function reset() {
    for (const d of dolphins) {
      d.p = 0;
      d.started = false;
      d.y = 0;
      d.pitch = 0; d.roll = 0; d.bend = 0; d.fluke = 0;
      d.prev.copy(d.pos);
      d.rearPivot.rotation.x = 0; d.flukes.rotation.x = 0;
    }
    state.presence = 0;
    state.speed = 0;
    state.visit = 0;
    state.cooldown = 0;
    state.rollTimer = 0;
    state.rolls = 0;
    group.visible = false;
  }

  function getState() {
    return {
      visible: group.visible,
      presence: +state.presence.toFixed(3),
      swimming: state.swimming,
      force: state.force,
      visiting: state.visit > 0,
      visit: +state.visit.toFixed(1),
      cooldown: +state.cooldown.toFixed(1),
      rolls: state.rolls,
      chance: RARE_CHANCE,
      speed: +state.speed.toFixed(2),
      bow: +BOW_F.toFixed(1),
      count: dolphins.length,
      shown: dolphins.filter((d) => d.mesh.visible).length,
      dolphins: dolphins.map((d) => ({
        x: +d.mesh.position.x.toFixed(2), y: +d.mesh.position.y.toFixed(2), z: +d.mesh.position.z.toFixed(2),
        phase: +d.p.toFixed(3), side: d.side, shown: d.mesh.visible, scale: +d.mesh.scale.x.toFixed(2),
        pitch: +d.pitch.toFixed(3), bend: +d.bend.toFixed(3), fluke: +d.fluke.toFixed(3),
        air: d.mesh.position.y - ocean.heightAt(d.mesh.position.x, d.mesh.position.z),
      })),
    };
  }

  /** null = natural rarity; true/false = force the pod in or out (bypasses the roll). */
  function setForce(v) {
    const next = v === null || v === undefined ? null : !!v;
    if (next !== null) {
      // Forcing the pod in or out overrides any natural visit in progress.
      if (state.visit > 0) state.cooldown = next ? 0 : COOLDOWN_SECONDS;
      state.visit = 0;
      state.rollTimer = 0;
    } else if (state.force !== null) {
      // Back to natural rarity: the pod fades out and a quiet spell passes before the rolls resume.
      state.cooldown = Math.max(state.cooldown, COOLDOWN_SECONDS);
      state.rollTimer = 0;
    }
    state.force = next;
  }

  return { group, state, dolphins, update, reset, getState, setForce };
}

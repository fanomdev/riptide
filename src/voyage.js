/**
 * Quiet goals: a logbook of the eight islands to find and five message bottles
 * drifting offshore. No combat, no timers — just a reason to keep sailing.
 *
 * - Each island gets a name (the two landfall islands keep the names landmarks.js
 *   gave them). Sailing within 50 m of an island's shore logs a landfall.
 * - Five bottles float just off five islands; sail close to pick one up and read
 *   its note.
 * - The nearest undiscovered thing (unvisited island or uncollected bottle) is the
 *   "next" heading, shown in the logbook and as a gold marker on the helm dial.
 * - Progress is kept in localStorage under riptide-voyage-goals.
 */
import * as THREE from 'three';
import { coastRadiusAt } from './islands.js';

const STORE_KEY = 'riptide-voyage-goals';
const START_X = -8.4, START_Z = -11.2;
const NAME_POOL = ['Gull Rock', 'Ember Cay', 'Tern Holm', 'Saltspray Isle', 'Willow Bay', 'Mistral Key'];
const VISIT_PAD = 50;        // metres past the outermost shore that count as a landfall
const PICKUP_RADIUS = 14;    // metres from the bottle to the ship to collect it
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const BOTTLE_NOTES = [
  'Lantern Isle keeps a lamp burning for anyone still out after dark.',
  'Cinder Head\'s ribs still stand above the tideline. Watch the swell there.',
  'Eight islands, one logbook. The sea is good company for those who keep going.',
  'The lighthouse beam sweeps only after sundown. Stay out to see it.',
  'Somewhere past the far cay the water goes glassy gold at dusk. Worth the sail.',
];

function bearingDeg(dx, dz) {
  return (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;
}

function cardinal(deg) {
  return CARDINALS[Math.round(deg / 45) % 8];
}

function makeBottleMesh() {
  const g = new THREE.Group();
  const tmp = new THREE.Group(); // local bottle frame: lying on its side, neck along +X
  tmp.rotation.z = Math.PI / 2;
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x9fe0c8, transparent: true, opacity: 0.4, roughness: 0.08, metalness: 0.05,
    emissive: 0x1f5a48, emissiveIntensity: 0.5, depthWrite: false,
  });
  const glass = new THREE.Mesh(new THREE.CapsuleGeometry(0.27, 0.62, 4, 10), glassMat);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 0.26, 8), glassMat);
  neck.position.y = 0.62;
  const cork = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.12, 8),
    new THREE.MeshStandardMaterial({ color: 0x8a6238, roughness: 0.9 }));
  cork.position.y = 0.77;
  const scroll = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.44, 3, 6),
    new THREE.MeshStandardMaterial({ color: 0xffe9b8, emissive: 0xffb347, emissiveIntensity: 0.9, roughness: 0.6 }));
  tmp.add(glass, neck, cork, scroll);
  g.add(tmp);
  // Soft additive glow so a bottle reads as something special from the deck.
  const haloMat = new THREE.MeshBasicMaterial({
    color: 0xffd27a, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending,
    depthWrite: false, fog: false,
  });
  const halo = new THREE.Mesh(new THREE.SphereGeometry(0.95, 10, 8), haloMat);
  g.add(halo);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = true; } });
  return { group: g, haloMat, scrollMat: scroll.material, glassMat };
}

export function createVoyage({ scene, ocean, ship, islands, view = null, notify = null }) {
  const root = document.getElementById('logbook');
  const elCount = document.getElementById('log-count');
  const elList = document.getElementById('log-islands');
  const elBottles = document.getElementById('log-bottle-count');
  const elNext = document.getElementById('log-next');
  const elGoal = document.getElementById('helm-goal');

  // ---- Islands: rank by distance from the start and give each a name ----
  const startDist = (isl) => Math.hypot(isl.x - START_X, isl.z - START_Z);
  const ranked = (islands && islands.list ? islands.list : []).slice()
    .sort((a, b) => startDist(a) - startDist(b));
  const entries = ranked.map((isl, i) => {
    const name = isl.landmarkName || NAME_POOL[i - 2] || `Isle ${i + 1}`;
    isl.voyageName = name;
    return { isl, name, landmark: isl.landmark || null, visited: false, row: null, rowMeta: '', rowFound: null };
  });

  // ---- Bottles: five, each bobbing just offshore of one of the outer islands ----
  const bottles = [];
  const bottleGroup = new THREE.Group();
  bottleGroup.name = 'bottles';
  scene.add(bottleGroup);
  const bottleSpots = [];
  for (let i = 0; i < BOTTLE_NOTES.length && entries.length; i++) {
    const e = entries[2 + i < entries.length ? 2 + i : (i % entries.length)];
    const theta = i * 2.39 + 0.7 + (e.isl.yaw || 0);
    const r = coastRadiusAt(e.isl, theta) + 20;
    const c = Math.cos(e.isl.yaw || 0), s = Math.sin(e.isl.yaw || 0);
    const lx = Math.cos(theta) * r, lz = Math.sin(theta) * r;
    bottleSpots.push({
      id: i, island: e.name, note: BOTTLE_NOTES[i],
      x: e.isl.x + lx * c - lz * s, z: e.isl.z + lx * s + lz * c,
    });
  }
  for (const spot of bottleSpots) {
    const mesh = makeBottleMesh();
    mesh.group.position.set(spot.x, 0.3, spot.z);
    bottleGroup.add(mesh.group);
    const b = { ...spot, found: false, mesh, phase: spot.id * 1.9, entry: null };
    if (view && view.add) {
      b.entry = view.add({
        name: 'bottle-' + b.id, kind: 'bottle',
        sphere: new THREE.Sphere(new THREE.Vector3(b.x, 0.3, b.z), 5),
        apply: (on) => { mesh.group.visible = on && !b.found; },
      });
    }
    bottles.push(b);
  }

  // ---- Saved progress ----
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (Array.isArray(data.visited)) {
        for (const e of entries) e.visited = data.visited.includes(e.name);
      }
      if (Array.isArray(data.bottles)) {
        for (const b of bottles) b.found = data.bottles.includes(b.id);
      }
    } catch (err) { /* corrupt or unavailable storage: start a fresh logbook */ }
  }
  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        visited: entries.filter((e) => e.visited).map((e) => e.name),
        bottles: bottles.filter((b) => b.found).map((b) => b.id),
      }));
    } catch (err) { /* private mode / quota: progress just won't persist */ }
  }
  load();
  for (const b of bottles) b.mesh.group.visible = !b.found;

  // ---- Logbook DOM ----
  if (elList) {
    elList.textContent = '';
    for (const e of entries) {
      const li = document.createElement('li');
      li.className = 'log-row' + (e.visited ? ' found' : '');
      const dot = document.createElement('span'); dot.className = 'log-dot';
      const name = document.createElement('span'); name.className = 'log-name'; name.textContent = e.name;
      const meta = document.createElement('span'); meta.className = 'log-meta';
      li.append(dot, name, meta);
      elList.appendChild(li);
      e.row = li; e.metaEl = meta; e.rowFound = e.visited;
    }
  }
  const shown = { count: '', bottles: '', next: '', goalRot: null, goalOff: null };

  function visitedCount() { let n = 0; for (const e of entries) if (e.visited) n++; return n; }
  function bottlesFound() { let n = 0; for (const b of bottles) if (b.found) n++; return n; }

  function updateCounts() {
    const v = visitedCount(), total = entries.length, bf = bottlesFound();
    const cTxt = `${v} / ${total} islands`;
    if (cTxt !== shown.count && elCount) { shown.count = cTxt; elCount.textContent = cTxt; }
    const bTxt = bf + ' / ' + bottles.length;
    if (bTxt !== shown.bottles && elBottles) { shown.bottles = bTxt; elBottles.textContent = bTxt; }
    if (elList) {
      for (const e of entries) {
        if (e.rowFound !== e.visited) {
          e.rowFound = e.visited;
          if (e.row) e.row.classList.toggle('found', e.visited);
        }
      }
    }
  }
  updateCounts();

  // ---- Per-frame state ----
  const state = { ready: true, time: 0, rowTimer: 0, goal: null, complete: false };
  let lastComplete = state.complete;

  function pickGoal(sx, sz) {
    let best = null, bestD = Infinity;
    for (const e of entries) {
      if (e.visited) continue;
      const dx = e.isl.x - sx, dz = e.isl.z - sz;
      const dist = Math.hypot(dx, dz);
      const edge = Math.max(0, dist - e.isl.shoreRadius);
      if (edge < bestD) { bestD = edge; best = { kind: 'island', name: e.name, x: e.isl.x, z: e.isl.z, dx, dz, km: edge / 1000, id: e.name }; }
    }
    for (const b of bottles) {
      if (b.found) continue;
      const dx = b.x - sx, dz = b.z - sz;
      const dist = Math.hypot(dx, dz);
      // A bottle wins a tie-ish race by getting a small preference: it's the smaller ask.
      const score = dist * 0.85;
      if (score < bestD) { bestD = score; best = { kind: 'bottle', name: 'Message in a bottle', x: b.x, z: b.z, dx, dz, km: dist / 1000, id: b.id }; }
    }
    return best;
  }

  function updateGoalDisplay(goal) {
    state.goal = goal;
    let nextTxt = '—';
    if (goal) {
      const brg = bearingDeg(goal.dx, goal.dz);
      const km = goal.km < 0.1 ? `${Math.round(goal.km * 1000)} m` : `${goal.km.toFixed(2)} km`;
      nextTxt = `${goal.name} · ${cardinal(brg)} · ${km}`;
      if (elGoal) {
        if (shown.goalOff !== false) { shown.goalOff = false; elGoal.classList.remove('off'); }
        const rot = Math.round(brg * 10) / 10;
        if (rot !== shown.goalRot) { shown.goalRot = rot; elGoal.setAttribute('transform', `rotate(${rot.toFixed(1)})`); }
        const near = goal.km < 0.12;
        elGoal.classList.toggle('near', near);
      }
    } else {
      if (elGoal && shown.goalOff !== true) { shown.goalOff = true; elGoal.classList.add('off'); elGoal.classList.remove('near'); }
    }
    if (nextTxt !== shown.next && elNext) { shown.next = nextTxt; elNext.textContent = nextTxt; }
  }

  function updateRows(sx, sz) {
    for (const e of entries) {
      if (!e.metaEl) continue;
      let meta;
      if (e.visited) meta = e.landmark === 'lighthouse' ? 'lighthouse' : e.landmark === 'wreck' ? 'wreck' : 'visited';
      else {
        const dist = Math.max(0, Math.hypot(e.isl.x - sx, e.isl.z - sz) - e.isl.shoreRadius);
        meta = `${(dist / 1000).toFixed(2)} km`;
      }
      if (meta !== e.rowMeta) { e.rowMeta = meta; e.metaEl.textContent = meta; }
    }
  }

  function checkLandfall(sx, sz, time) {
    for (const e of entries) {
      if (e.visited) continue;
      const dist = Math.hypot(e.isl.x - sx, e.isl.z - sz);
      if (dist < e.isl.shoreRadius + VISIT_PAD) {
        e.visited = true;
        save();
        updateCounts();
        const v = visitedCount(), total = entries.length, bf = bottlesFound();
        const all = v >= total;
        if (notify) {
          if (all) notify(`Logbook complete — all ${total} islands found. ${bf} / ${bottles.length} messages.`, 4600);
          else notify(`Landfall — <strong>${e.name}</strong>. ${v} / ${total} islands in your logbook.`, 3200);
        }
        e.rowFound = null;
      }
    }
  }

  function checkBottles(sx, sz, time) {
    for (const b of bottles) {
      if (b.found) continue;
      if (Math.hypot(b.x - sx, b.z - sz) < PICKUP_RADIUS) {
        b.found = true;
        b.mesh.group.visible = false;
        save();
        updateCounts();
        const bf = bottlesFound();
        const allB = bf >= bottles.length;
        if (notify) {
          notify(`Message in a bottle — “${b.note}”${allB ? ' That\'s every message found.' : ` (${bf} / ${bottles.length})`}`, 5600);
        }
      }
    }
  }

  function animateBottles(time) {
    for (const b of bottles) {
      if (b.found) continue;
      const g = b.mesh.group;
      const h = typeof ocean.heightAt === 'function' ? ocean.heightAt(b.x, b.z) : 0;
      g.position.y = h + 0.16 + Math.sin(time * 1.35 + b.phase) * 0.07;
      g.rotation.y = time * 0.28 + b.phase;
      g.rotation.z = Math.sin(time * 0.9 + b.phase * 1.3) * 0.22;
      g.rotation.x = Math.cos(time * 0.75 + b.phase) * 0.12;
      b.mesh.haloMat.opacity = 0.09 + 0.05 * Math.sin(time * 2.1 + b.phase);
    }
  }

  function update(dt, time) {
    state.time = time;
    const sx = ship.baseX, sz = ship.baseZ;
    animateBottles(time);
    checkLandfall(sx, sz, time);
    checkBottles(sx, sz, time);
    // The heading and the logbook distances refresh a few times a second; the ship moves
    // slowly enough that this reads as live without touching the DOM every frame.
    state.rowTimer -= dt;
    if (state.rowTimer <= 0) {
      state.rowTimer = 0.2;
      updateGoalDisplay(pickGoal(sx, sz));
      updateRows(sx, sz);
    }
  }

  function reset() {
    for (const e of entries) { e.visited = false; e.rowFound = null; }
    for (const b of bottles) { b.found = false; b.mesh.group.visible = true; }
    try { localStorage.removeItem(STORE_KEY); } catch (err) { /* ignore */ }
    updateCounts();
    updateGoalDisplay(pickGoal(ship.baseX, ship.baseZ));
    updateRows(ship.baseX, ship.baseZ);
    state.rowTimer = 0.2;
  }

  function getState() {
    const sx = ship.baseX, sz = ship.baseZ;
    const g = state.goal;
    return {
      ready: true,
      total: entries.length,
      visited: visitedCount(),
      complete: visitedCount() >= entries.length,
      bottlesFound: bottlesFound(),
      bottlesTotal: bottles.length,
      islands: entries.map((e) => {
        const dx = e.isl.x - sx, dz = e.isl.z - sz;
        const dist = Math.hypot(dx, dz);
        return {
          name: e.name, x: +e.isl.x.toFixed(1), z: +e.isl.z.toFixed(1),
          km: +(Math.max(0, dist - e.isl.shoreRadius) / 1000).toFixed(3),
          bearing: +bearingDeg(dx, dz).toFixed(1),
          visited: e.visited, landmark: e.landmark,
        };
      }),
      bottles: bottles.map((b) => ({
        id: b.id, island: b.island, found: b.found,
        x: +b.x.toFixed(1), z: +b.z.toFixed(1),
        km: +(Math.hypot(b.x - sx, b.z - sz) / 1000).toFixed(3),
      })),
      goal: g ? { kind: g.kind, name: g.name, id: g.id, bearing: +bearingDeg(g.dx, g.dz).toFixed(1), km: +g.km.toFixed(3) } : null,
    };
  }

  // Prime the display immediately so the logbook reads correctly before the first tick.
  updateGoalDisplay(pickGoal(ship.baseX, ship.baseZ));
  updateRows(ship.baseX, ship.baseZ);

  return { root, entries, bottles, state, update, reset, getState };
}

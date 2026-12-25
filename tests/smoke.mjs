/**
 * Riptide smoke test.
 * Drives the real app in headless Chrome (SwiftShader) and checks that:
 *  - the scene boots in the 3D chase view with no console or page errors
 *  - the droplet / rail / log features are gone and only Churn is left
 *  - the ship sails with WASD (sails hoist and fill, wake rings + spray appear),
 *    hands over to the wind when released (holds her heading, keeps sailing downwind, canvas
 *    stays set and puffed; pointed into the wind she stops and furls), and steers
 *  - zooming all the way in reaches first person; 3D orbit drag and R recentre work
 *  - the map is open: no boundary, deep rock-free seabed, ripple window / ocean /
 *    seabed follow the ship and camera anywhere
 *  - the ship's wheel turns with the helm and sways with the wind on its own
 *  - sailing forward leaves a V-shaped wake of displaced water streaming off the stern
 *    quarters, which fades back to the breeze-driven level as she slows; no foam rings pop up astern while driving
 *  - random islands (baked procedural-terrains height fields) ring the open sea and keep the hull off the beach
 *  - steering eases in and heels the hull outward into the turn
 *  - sailing over a swell throws curtains of water off the bow and both sides
 *  - the Wave violence slider spans calm → violent and drives the ocean gain
 *  - the on-screen joystick (touch layout) drives the ship
 *  - Churn injects waves; Shift + drag stirs; the ripple field never runs away
 *  - weather: Rain adds streaks and raindrop ripples; Thunderstorm fires
 *    automatic lightning + layered thunder (with reverb), with the auto timer fixed at 20 s; Clear decays
 *  - sound can be muted/unmuted and T / M / L shortcuts work
 *
 * Start the dev server first (`npm run dev`), then run `npm test`.
 * Override with RIPTIDE_URL=... and CHROME_PATH=... if needed.
 */
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';

const URL = process.env.RIPTIDE_URL || 'http://127.0.0.1:5200/';
const CHROME = process.env.CHROME_PATH || (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
const SHOT_DIR = process.env.RIPTIDE_SHOTS || '';
const AUTO_INTERVAL = 20;

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const consoleErrors = [];
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`); });

const shot = async (name) => {
  if (!SHOT_DIR) return;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png` });
};

// The page paints in sim-time; wait in sim frames rather than wall-clock ms.
const frames = (n) => page.evaluate((count) => new Promise((resolve) => {
  const start = window.__riptide.frameCount;
  const tick = () => (window.__riptide.frameCount - start >= count ? resolve() : requestAnimationFrame(tick));
  tick();
}), n);
const waitFor = (pred, label, timeout = 260000) => page.waitForFunction(pred, null, { timeout, polling: 120 }).catch(() => { throw new Error(`timed out waiting for: ${label}`); });
const shipState = () => page.evaluate(() => {
  const r = window.__riptide, s = r.ship;
  return {
    x: s.baseX, z: s.baseZ, yaw: s.yaw, speed: s.speed, steer: s.steer, hoist: s.sailHoist, fill: s.sailFill,
    driving: s.driving, heave: s.heave, pitch: s.pitch, roll: s.roll, windDrive: s.windDrive,
  };
});
const camState = () => page.evaluate(() => {
  const r = window.__riptide, s = r.ship, c = r.camera;
  const eye = s.eyeLocal.clone().applyMatrix4(s.group.matrixWorld);
  const target = s.orbitTargetLocal.clone().applyMatrix4(s.group.matrixWorld);
  return {
    dist: r.orbit.dist, targetDist: r.orbit.targetDist, yaw: r.orbit.yaw, targetYaw: r.orbit.targetYaw, pitch: r.orbit.pitch, targetPitch: r.orbit.targetPitch,
    deckYaw: r.deckLook.targetYaw, deckPitch: r.deckLook.targetPitch,
    fov: c.fov, dEye: c.position.distanceTo(eye), dTarget: c.position.distanceTo(target), camX: c.position.x, camY: c.position.y, camZ: c.position.z,
  };
});
const fieldStats = () => page.evaluate(() => {
  const h = window.__riptide.ripple.h;
  let sum = 0, max = 0, active = 0;
  for (let i = 0; i < h.length; i++) {
    const a = Math.abs(h[i]);
    sum += a; if (a > max) max = a; if (a > 0.02) active++;
  }
  return { mean: sum / h.length, max, active, cells: h.length };
});

try {
  const resp = await page.goto(URL, { waitUntil: 'load', timeout: 30000 });
  check('dev server responds', !!resp && resp.ok(), `HTTP ${resp && resp.status()}`);
  await page.waitForFunction(() => window.__riptide && window.__riptide.ready, null, { timeout: 45000 });
  check('app boots and reports ready', true);

  // ---- 1. Boot: 3D chase view with sails down; object UI/API removed ----
  await frames(30);
  const bootCam = await camState();
  const bootShip = await shipState();
  check('player starts in the 3D chase view behind the ship (not first person)',
    Math.abs(bootCam.dist - 30.5) < 0.05 && Math.abs(bootCam.targetDist - 30.5) < 1e-6 && bootCam.dEye > 25 && bootCam.dTarget > 28 && bootCam.fov <= 50.5,
    `dist=${bootCam.dist.toFixed(2)} fov=${bootCam.fov.toFixed(1)} distance from deck eye=${bootCam.dEye.toFixed(1)} m, from ship target=${bootCam.dTarget.toFixed(2)} m`);
  check('orbit pitch and yaw home are the chase view defaults', Math.abs(bootCam.pitch - 0.2) < 0.01 && Math.abs(bootCam.yaw) < 0.01, `yaw=${bootCam.yaw.toFixed(3)} pitch=${bootCam.pitch.toFixed(3)}`);
  // She starts stopped with the wind about 40° off the bow — ahead of the beam — so the helm
  // amidships the canvas hangs furled and limp until she gets way or the wind comes aft.
  check('at boot, stopped with the wind ahead of the beam, the canvas is furled and limp',
    bootShip.hoist < 0.02 && bootShip.fill < 0.02 && Math.abs(bootShip.speed) < 0.01 && bootShip.windDrive < 0.04,
    `hoist=${bootShip.hoist.toFixed(2)} fill=${bootShip.fill.toFixed(2)} speed=${bootShip.speed.toFixed(3)} windDrive=${bootShip.windDrive.toFixed(3)}`);
  // ---- 1b. Random islands ----
  await waitFor(() => window.__riptide.getIslands().ready || window.__riptide.getIslands().failed, 'islands loading');
  const isl = await page.evaluate(() => {
    const r = window.__riptide, i = r.getIslands(), list = i.list;
    let minD = 1e9, minGap = 1e9, tallest = 0;
    for (const a of list) { minD = Math.min(minD, Math.hypot(a.x, a.z)); tallest = Math.max(tallest, r.landHeightAt(a.x, a.z)); }
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) minGap = Math.min(minGap, Math.hypot(list[a].x - list[b].x, list[a].z - list[b].z) - list[a].radius - list[b].radius);
    const g = r.scene.getObjectByName('islands');
    return { ready: i.ready, failed: i.failed, seed: i.seed, n: list.length, tris: i.triangles, minD, minGap, tallest, inScene: !!g && g.children.length === list.length, openSea: r.landHeightAt(0, 0), fog: g ? g.children.every((m) => m.material.fog && m.material.vertexColors) : false };
  });
  check('random islands are built from the baked height fields and added to the sea', isl.ready && !isl.failed && isl.n === 8 && isl.inScene && isl.tris > 20000 && isl.openSea === 0 && isl.fog,
    `${isl.n} islands, ${isl.tris} triangles, map seed ${isl.seed}, open water at the origin`);
  check('islands lie far apart across the open sea with water between them and dry land above the waves', isl.minD > 650 && isl.minGap > 300 && isl.tallest > 8,
    `nearest ${isl.minD.toFixed(0)} m from the spawn, smallest gap ${isl.minGap.toFixed(0)} m, tallest land ${isl.tallest.toFixed(1)} m`);

  // ---- 1c. Every island can be reached: the hull is kept off the real, lobed waterline
  // (not a circle round the island's farthest point of land), so she noses right up to any
  // beach instead of being stopped in open water short of it ----
  const preShore = await page.evaluate(() => { const s = window.__riptide.ship; return { x: s.baseX, z: s.baseZ, yaw: s.yaw, speed: s.speed, hoist: s.sailHoist, fill: s.sailFill }; });
  const shore = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship, dt = 1 / 30, wind = r.weather.wind, sea = r.state.seaState;
    const list = r.getIslands().list;
    const coastAt = (isl, theta) => {
      const N = isl.coast.length; let a = (theta / (Math.PI * 2)) * N; a -= Math.floor(a / N) * N;
      const i0 = Math.floor(a) % N, i1 = (i0 + 1) % N, f = a - Math.floor(a);
      return isl.coast[i0] * (1 - f) + isl.coast[i1] * f;
    };
    const env = { input: { throttle: 1, steer: 0 }, wind, ripple: r.ripple, spray: r.spray, keepOffshore: r.keepOffshore };
    let minGap = 1e9, maxGap = -1e9, maxBow = -1e9, onLand = 0, bad = 0, probes = 0;
    for (const isl of list) {
      const c = Math.cos(isl.yaw), sn = Math.sin(isl.yaw);
      const local = (x, z) => [(x - isl.x) * c - (z - isl.z) * sn, (x - isl.x) * sn + (z - isl.z) * c];
      for (let b = 0; b < 8; b++) {
        const th = (b / 8) * Math.PI * 2, ux = Math.cos(th), uz = Math.sin(th);
        s.baseX = isl.x + ux * 220; s.baseZ = isl.z + uz * 220;
        s.yaw = Math.atan2(ux, uz); // bow straight at the island
        s.speed = 6; s._yawRate = 0; s.steer = 0; s._rideInit = true; s.airborne = false; s.vy = 0;
        for (let k = 0; k < 900; k++) s.update(dt, 0, sea, 3000 + k * dt, env);
        const dx = s.baseX - isl.x, dz = s.baseZ - isl.z, dist = Math.hypot(dx, dz);
        const [lx, lz] = local(s.baseX, s.baseZ);
        const gap = dist - coastAt(isl, Math.atan2(lz, lx));
        // the bow (5.4 m ahead of the hull centre) must kiss the surf, not the sand
        const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);
        const [bx, bz] = local(s.baseX + fx * 5.4, s.baseZ + fz * 5.4);
        const bowGap = Math.hypot(bx, bz) - coastAt(isl, Math.atan2(bz, bx));
        if (![gap, bowGap, s.speed, s.baseX, s.baseZ].every(Number.isFinite)) bad++;
        if (bowGap < 0) onLand++;
        minGap = Math.min(minGap, gap); maxGap = Math.max(maxGap, gap); maxBow = Math.max(maxBow, bowGap);
        probes++;
      }
    }
    return { probes, minGap, maxGap, maxBow, onLand, bad };
  });
  check('every island can be reached: the hull noses right up to the beach from all sides and is never walled off in open water',
    shore.probes === 64 && shore.onLand === 0 && shore.bad === 0 && shore.minGap > 5.5 && shore.maxGap < 8.5 && shore.maxBow < 1.5,
    `${shore.probes} approaches: hull stops ${shore.minGap.toFixed(2)}–${shore.maxGap.toFixed(2)} m off the waterline, bow gap up to ${shore.maxBow.toFixed(2)} m, on land ${shore.onLand}`);
  const glide = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship, dt = 1 / 30, wind = r.weather.wind, sea = r.state.seaState;
    const isl = r.getIslands().list[0], th = 0.7, ux = Math.cos(th), uz = Math.sin(th);
    let a = (th / (Math.PI * 2)) * isl.coast.length; const i0 = Math.floor(a) % isl.coast.length, f = a - Math.floor(a);
    const coast = isl.coast[i0] * (1 - f) + isl.coast[(i0 + 1) % isl.coast.length] * f;
    s.baseX = isl.x + ux * (coast + 10); s.baseZ = isl.z + uz * (coast + 10);
    // bow 20° into the shore: a glancing pass along the coast
    const al = 20 * Math.PI / 180;
    const fwd = { x: -uz * Math.cos(al) - ux * Math.sin(al), z: ux * Math.cos(al) - uz * Math.sin(al) };
    s.yaw = Math.atan2(-fwd.x, -fwd.z); s.speed = 6; s._yawRate = 0; s._rideInit = true; s.airborne = false; s.vy = 0;
    const x0 = s.baseX, z0 = s.baseZ; let minSpeed = 1e9;
    const env = { input: { throttle: 1, steer: 0 }, wind, ripple: r.ripple, spray: r.spray, keepOffshore: r.keepOffshore };
    for (let k = 0; k < 900; k++) { s.update(dt, 0, sea, 5000 + k * dt, env); minSpeed = Math.min(minSpeed, s.speed); }
    return { travelled: Math.hypot(s.baseX - x0, s.baseZ - z0), minSpeed };
  });
  check('sailing past an island at a glancing angle, she keeps her way on along the coast', glide.travelled > 120 && glide.minSpeed > 3,
    `travelled ${glide.travelled.toFixed(0)} m along the shore in 30 s, slowest ${glide.minSpeed.toFixed(1)} m/s`);
  // Put her back where the island probes found her for the sailing checks that follow.
  await page.evaluate((p) => { const s = window.__riptide.ship; s.baseX = p.x; s.baseZ = p.z; s.yaw = p.yaw; s.speed = p.speed; s.sailHoist = p.hoist; s.sailFill = p.fill; s._yawRate = 0; s.steer = 0; s._rideInit = true; s.airborne = false; s.vy = 0; }, preShore);

  const ui = await page.evaluate(() => ({
    drop: !!document.querySelector('#btn-drop'), clear: !!document.querySelector('#btn-clear'), rail: !!document.querySelector('.body-rail, #rail, .rail'),
    log: !!document.querySelector('#log-list'), cards: document.querySelectorAll('.body-card').length, churn: !!document.querySelector('#btn-churn'),
    churnText: document.getElementById('btn-churn')?.textContent, world: typeof window.__riptide.world, select: typeof window.__riptide.select,
    dropFn: typeof window.__riptide.drop, clearFn: typeof window.__riptide.clear,
  }));
  check('object-dropping UI is gone and Churn is the only water action', !ui.drop && !ui.clear && !ui.rail && !ui.log && ui.cards === 0 && ui.churn && /Churn/.test(ui.churnText), JSON.stringify(ui));
  check('object-dropping API is gone', ui.world === 'undefined' && ui.select === 'undefined' && ui.dropFn === 'undefined' && ui.clearFn === 'undefined');
  await shot('smoke-01-boot-3d');

  // ---- 2. Sailing: W hoists and fills the sails, rings + spray appear ----
  const pos0 = await shipState();
  await page.keyboard.down('KeyW');
  const sailed = await waitFor(() => window.__riptide.ship.speed > 5.5, 'ship accelerates under W');
  const top = await shipState();
  const fx = await page.evaluate(() => {
    const o = window.__riptide.ocean;
    return {
      rings: o.rings.filter(Boolean).length, spray: Array.from(window.__riptide.spray.life).filter((v) => v > 0).length, wind: window.__riptide.weather.wind,
      wake: { x: o.uniforms.uWake.value.x, z: o.uniforms.uWake.value.y, strength: o.uniforms.uWake.value.z, dx: o.uniforms.uWakeDir.value.x, dz: o.uniforms.uWakeDir.value.y },
    };
  });
  check('W accelerates the ship forward', top.speed > 5.5 && top.driving === true, `speed=${top.speed.toFixed(2)} m/s`);
  check('driving hoists the square sails, spanker and jibs', top.hoist > 0.8, `hoist=${top.hoist.toFixed(2)}`);
  check('wind fills the sails while driving', top.fill > 0.25, `fill=${top.fill.toFixed(2)}`);
  check('sailing leaves a wake (bow spray, and no foam rings popping up astern)', fx.rings === 0 && fx.spray > 0, `${fx.rings} rings, ${fx.spray} spray droplets`);
  const fxDir = { x: -Math.sin(top.yaw), z: -Math.cos(top.yaw) };
  check('sailing forward streams a V-shaped water wake from the stern along the hull\'s heading',
    fx.wake.strength > 0.5 && Math.abs(fx.wake.x - top.x) < 1e-6 && Math.abs(fx.wake.z - top.z) < 1e-6 && Math.hypot(fx.wake.dx - fxDir.x, fx.wake.dz - fxDir.z) < 1e-6,
    `strength=${fx.wake.strength.toFixed(2)} at (${fx.wake.x.toFixed(1)}, ${fx.wake.z.toFixed(1)}) toward (${fx.wake.dx.toFixed(2)}, ${fx.wake.dz.toFixed(2)})`);
  await shot('smoke-02-sailing');

  // ---- 3. Steering with D turns the ship ----
  const beforeTurn = await shipState();
  await page.keyboard.down('KeyD');
  await frames(40);
  const turning = await shipState();
  const turnWheel = await page.evaluate(() => { const s = window.__riptide.ship; return { angle: s.wheelAngle, rot: s.wheel.rotation.z, helm: s.steer }; });
  const turnFeel = await page.evaluate(() => { const s = window.__riptide.ship; return { roll: s.roll, rate: s._yawRate }; });
  await page.keyboard.up('KeyD');
  check('D steers the ship to starboard', Math.abs(turning.yaw - beforeTurn.yaw) > 0.15 && turning.yaw !== beforeTurn.yaw, `yaw ${beforeTurn.yaw.toFixed(2)} → ${turning.yaw.toFixed(2)}`);
  check('turning eases in and heels the hull outward into the turn', turnFeel.rate < -0.1 && turnFeel.roll > 0.03, `yaw rate ${turnFeel.rate.toFixed(2)} rad/s, roll ${turnFeel.roll.toFixed(3)} rad (starboard up)`);
  check('the steering input registers while W is held', turning.steer > 0.2, `steer=${turning.steer.toFixed(2)}`);
  check('the ship\'s wheel turns with the helm while steering', turnWheel.angle < -0.3 && Math.abs(turnWheel.rot - turnWheel.angle) < 1e-9, `steer=${turnWheel.helm.toFixed(2)} → wheel ${turnWheel.angle.toFixed(2)} rad`);
  await page.keyboard.up('KeyW');

  // ---- 4. With the helm released she holds her heading: the wind on or abaft the beam
  // carries her forward with the canvas set; pointed into the eye of the wind she loses way,
  // stops, and the canvas flattens and rolls back up. She never turns or heels herself. ----
  const drift = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship, wind = r.weather.wind, dt = 1 / 30, sea = r.state.seaState;
    const down = -(Math.PI * 0.5 + 0.24);
    const wrap = (v) => Math.abs(Math.atan2(Math.sin(v), Math.cos(v)));
    const main = s.squareSails[3];
    const depth = () => { let mn = 1e9, mx = -1e9; for (let k = 0; k < main.pos.count; k++) { const z = main.pos.getZ(k); if (z < mn) mn = z; if (z > mx) mx = z; } return mx - mn; };
    // (a) bow pointed downwind, nobody at the helm and the rudder amidships (no leftover
    // turn from the steering checks above) for 40 s of clear-weather breeze
    s.yaw = down; s.speed = 0; s.baseX = 0; s.baseZ = 0; s.sailHoist = 0; s.sailFill = 0; s._yawRate = 0; s.steer = 0;
    for (let i = 0; i < 1200; i++) s.update(dt, 0, sea, 1000 + i * dt, { input: { throttle: 0, steer: 0 }, wind });
    const a = { speed: s.speed, hoist: s.sailHoist, fill: s.sailFill, drive: s.windDrive, push: s.windPush, x: s.baseX, z: s.baseZ, yawDrift: wrap(s.yaw - down), roll: Math.abs(s.roll), belly: depth() };
    // (b) bow pointed straight into the wind, coasting at speed: she loses way, stops, furls
    const up = Math.PI * 0.5 - 0.24;
    s.yaw = up; s.speed = 3; s.sailHoist = 1; s.sailFill = 0.6;
    for (let i = 0; i < 1800; i++) s.update(dt, 0, sea, 3000 + i * dt, { input: { throttle: 0, steer: 0 }, wind });
    const b = { speed: s.speed, hoist: s.sailHoist, fill: s.sailFill, yawDrift: wrap(s.yaw - up), belly: depth() };
    // (c) the wind dies to a flat calm at rest
    s.yaw = down; s.speed = 0; s.sailHoist = 0.9; s.sailFill = 0.5;
    for (let i = 0; i < 600; i++) s.update(dt, 0, sea, 5000 + i * dt, { input: { throttle: 0, steer: 0 }, wind: 0 });
    const c = { hoist: s.sailHoist, fill: s.sailFill, belly: depth() };
    // Leave her hove to for the live scene (she will gather way on the breeze from here).
    s.yaw = down; s.speed = 0; s.baseZ = 0;
    return { a, b, c, wind };
  });
  const dwx = Math.cos(0.24), dwz = Math.sin(0.24);
  check('with the helm released she holds her heading and the wind carries her forward, not backward', drift.a.speed > 0.3 && drift.a.speed <= drift.a.push + 1e-6 && drift.a.yawDrift < 0.002 && drift.a.x * dwx + drift.a.z * dwz > 5,
    `sailed ${(drift.a.x * dwx + drift.a.z * dwz).toFixed(1)} m along the ${drift.a.x.toFixed(1)}, ${drift.a.z.toFixed(1)} downwind bearing, speed ${drift.a.speed.toFixed(2)} m/s, heading drift ${drift.a.yawDrift.toFixed(4)} rad`);
  check('she never swings round or heels herself when nobody is steering', drift.a.yawDrift < 0.002 && drift.a.roll < 0.15 && drift.b.yawDrift < 0.002, `heading drift downwind ${drift.a.yawDrift.toFixed(4)} / upwind ${drift.b.yawDrift.toFixed(4)} rad, idle roll ${drift.a.roll.toFixed(3)} rad`);
  check('the canvas stays hoisted and puffed by the wind with nobody at the helm', drift.a.hoist > 0.95 && drift.a.fill > 0.25 && drift.a.belly > 0.8, `hoist=${drift.a.hoist.toFixed(3)} fill=${drift.a.fill.toFixed(3)}, main course ${drift.a.belly.toFixed(2)} m deep (wind ${drift.wind.toFixed(2)})`);
  check('pointed into the wind she loses way, stops, and the sails flatten and roll up', drift.b.speed < 0.05 && drift.b.hoist < 0.05 && drift.b.fill < 0.05 && drift.b.belly < 0.25 && drift.c.hoist < 0.05 && drift.c.fill < 0.05 && drift.c.belly < 0.25,
    `upwind: speed ${drift.b.speed.toFixed(3)} m/s, hoist ${drift.b.hoist.toFixed(2)}, fill ${drift.b.fill.toFixed(2)}, belly ${drift.b.belly.toFixed(2)} m; calm: hoist ${drift.c.hoist.toFixed(2)}, fill ${drift.c.fill.toFixed(2)}, belly ${drift.c.belly.toFixed(2)} m`);
  await frames(10);
  const stopped = await shipState();
  const wakeStopped = await page.evaluate(() => window.__riptide.ocean.uniforms.uWake.value.z);
  check('the V wake fades back to the breeze-driven level once the throttle is released', wakeStopped < 0.16, `wake strength ${wakeStopped.toFixed(3)}`);
  await shot('smoke-03-stopped');

  // ---- 5. Zoom all the way in → first person; drag looks around from the deck ----
  await page.mouse.move(720, 430);
  for (let i = 0; i < 9; i++) await page.mouse.wheel(0, -200);
  await waitFor(() => window.__riptide.orbit.dist < 0.05, 'zoom reaches the deck view');
  await frames(20);
  const deck = await camState();
  check('zooming all the way in reaches first person on the deck', deck.dist < 1e-6 || deck.dist < 0.05, `dist=${deck.dist.toFixed(3)}`);
  check('deck view locks the camera to the eye on the hull', deck.dEye < 0.02 && Math.abs(deck.fov - 52) < 0.6, `distance to eye=${deck.dEye.toFixed(3)} m, fov=${deck.fov.toFixed(1)}`);
  await shot('smoke-04-deck');
  const d0 = await camState();
  await page.mouse.move(720, 430); await page.mouse.down(); await page.mouse.move(840, 470, { steps: 8 }); await page.mouse.up();
  await frames(10);
  const d1 = await camState();
  check('dragging at zero zoom looks around in first person (no orbit)', Math.abs(d1.deckYaw - d0.deckYaw) > 0.2 && Math.abs(d1.targetYaw - d0.targetYaw) < 1e-6,
    `deck yaw ${d0.deckYaw.toFixed(2)} → ${d1.deckYaw.toFixed(2)}, orbit yaw ${d1.targetYaw.toFixed(2)}`);
  // R from the deck returns to the 3D chase view
  await page.keyboard.press('r');
  await waitFor(() => window.__riptide.orbit.dist > 30.2 && window.__riptide.orbit.targetDist > 30.2, 'R returns to the 3D view');
  const back3d = await camState();
  check('R from first person returns to the 3D chase view', Math.abs(back3d.dist - 30.5) < 0.6 && back3d.dEye > 25, `dist=${back3d.dist.toFixed(2)}`);

  // ---- 6. 3D orbit drag, wheel zoom, R recentre ----
  await frames(15);
  const o0 = await camState();
  await page.mouse.move(620, 560); await page.mouse.down(); await page.mouse.move(780, 530, { steps: 8 }); await page.mouse.up();
  const o1 = await camState();
  check('dragging in the 3D view orbits the camera', Math.abs(o1.targetYaw - o0.targetYaw) > 0.15, `yaw ${o0.targetYaw.toFixed(2)} → ${o1.targetYaw.toFixed(2)}`);
  await page.mouse.move(700, 420); await page.mouse.wheel(0, 300);
  const o2 = await camState();
  check('wheel zooms the camera out', o2.targetDist > o1.targetDist + 0.5 && o2.targetDist <= 46 + 1e-6, `dist ${o1.targetDist.toFixed(1)} → ${o2.targetDist.toFixed(1)}`);
  await page.keyboard.press('r');
  const o3 = await camState();
  check('R recentres the orbit to the 3D home view', Math.abs(o3.targetYaw) < 1e-6 && Math.abs(o3.targetDist - 30.5) < 1e-6 && Math.abs(o3.deckYaw) < 1e-6, `yaw=${o3.targetYaw} dist=${o3.targetDist}`);

  // ---- 6b. The ship's wheel: turns with the helm and always sways with the wind ----
  await frames(20);
  const wheelSamples = [];
  for (let i = 0; i < 4; i++) {
    wheelSamples.push(await page.evaluate(() => {
      const s = window.__riptide.ship;
      const w = s.group.getObjectByName('ship-wheel');
      return { rot: w ? w.rotation.z : NaN, angle: s.wheelAngle, sway: s.wheelSway, lean: s.wheelLean, wx: s._windLocalX };
    }));
    await frames(14);
  }
  const swaySpan = Math.max(...wheelSamples.map((k) => k.rot)) - Math.min(...wheelSamples.map((k) => k.rot));
  const wheelMeshOk = wheelSamples.every((k) => Number.isFinite(k.rot) && Math.abs(k.rot - k.angle) < 1e-9);
  check('the ship\'s wheel exists on the ship and sways left and right on its own at rest', wheelMeshOk && swaySpan > 0.02,
    `rotation ${Math.min(...wheelSamples.map((k) => k.rot)).toFixed(3)}…${Math.max(...wheelSamples.map((k) => k.rot)).toFixed(3)} rad (swing ${swaySpan.toFixed(3)})`);
  const leanBefore = wheelSamples[wheelSamples.length - 1].lean;
  const leanCheck = await page.evaluate(async () => {
    const r = window.__riptide, s = r.ship;
    const before = { yaw: s.yaw, wx: s._windLocalX, lean: s.wheelLean };
    s.yaw += Math.PI;
    await new Promise((res) => { const f = r.frameCount; const t = () => (r.frameCount - f >= 16 ? res() : requestAnimationFrame(t)); t(); });
    const after = { wx: s._windLocalX, lean: s.wheelLean };
    s.yaw -= Math.PI;
    await new Promise((res) => { const f = r.frameCount; const t = () => (r.frameCount - f >= 16 ? res() : requestAnimationFrame(t)); t(); });
    return { before, after };
  });
  check('the wheel\'s lean follows where the wind blows from (flips when the ship comes about)',
    Math.abs(leanBefore) > 0.15 && Math.sign(leanCheck.after.lean) === -Math.sign(leanCheck.before.lean) && Math.abs(Math.abs(leanCheck.after.lean) - Math.abs(leanCheck.before.lean)) < 0.05,
    `wind x ${leanCheck.before.wx.toFixed(2)} → ${leanCheck.after.wx.toFixed(2)}, lean ${leanCheck.before.lean.toFixed(3)} → ${leanCheck.after.lean.toFixed(3)}`);

  // ---- 6c. Open map: no boundary, deep rock-free seabed, everything follows the ship/camera ----
  const open0 = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship;
    s.baseX = 120; s.baseZ = -75; s.speed = 0;
    let rockMeshes = 0;
    r.scene.traverse((o) => { if (/rock/i.test(o.name || '')) rockMeshes++; });
    return { rocks: r.seabed.rocks, seabedY: r.seabed.mesh.position.y, rockMeshes };
  });
  await frames(12);
  const open1 = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship, c = r.camera, o = r.ocean;
    return {
      x: s.baseX, z: s.baseZ, ripple: [r.ripple.centerX, r.ripple.centerZ], cell: r.ripple.cell,
      ocean: [o.mesh.position.x, o.mesh.position.z], cam: [c.position.x, c.position.z], seabed: [r.seabed.mesh.position.x, r.seabed.mesh.position.z],
    };
  });
  check('the map is open: the ship is not clamped or pushed back far outside the old boundary', Math.abs(open1.x - 120) < 1e-6 && Math.abs(open1.z + 75) < 1e-6 && Math.hypot(open1.x, open1.z) > 100,
    `ship stayed at (${open1.x.toFixed(1)}, ${open1.z.toFixed(1)}), ${Math.hypot(open1.x - 2, open1.z + 4.4).toFixed(0)} m from the old boundary centre`);
  check('the live ripple window follows the ship to the new position', Math.abs(open1.ripple[0] - open1.x) <= open1.cell && Math.abs(open1.ripple[1] - open1.z) <= open1.cell,
    `ripple centre (${open1.ripple[0].toFixed(2)}, ${open1.ripple[1].toFixed(2)}) vs ship (${open1.x.toFixed(1)}, ${open1.z.toFixed(1)})`);
  check('ocean mesh and seabed follow the camera across the map', Math.abs(open1.ocean[0] - open1.cam[0]) < 1e-3 && Math.abs(open1.ocean[1] - open1.cam[1]) < 1e-3 && Math.abs(open1.seabed[0] - open1.cam[0]) < 1e-3 && Math.abs(open1.seabed[1] - open1.cam[1]) < 1e-3,
    `ocean (${open1.ocean[0].toFixed(1)}, ${open1.ocean[1].toFixed(1)}) ≈ camera (${open1.cam[0].toFixed(1)}, ${open1.cam[1].toFixed(1)})`);
  const seaRim = await page.evaluate(() => {
    const r = window.__riptide, pos = r.ocean.mesh.geometry.attributes.position;
    let rim = 0;
    for (let i = 0; i < pos.count; i++) rim = Math.max(rim, Math.hypot(pos.getX(i), pos.getZ(i)));
    return { rim, far: r.camera.far, sky: r.sky.mesh.geometry.parameters.radius };
  });
  check('the sea has no visible rim: the ocean disc reaches far past the horizon and the camera sees its edge',
    seaRim.rim >= 40000 && seaRim.far > seaRim.rim + 5000,
    `ocean reaches ${Math.round(seaRim.rim)} m around the camera, camera far ${Math.round(seaRim.far)} m`);
  check('the sea is deep and rock-free: no rock meshes and the floor sits far below the surface', open0.rocks === null && open0.rockMeshes === 0 && Math.abs(open0.seabedY + 46) < 1e-6, `rocks=${open0.rocks}, rock meshes=${open0.rockMeshes}, floor y=${open0.seabedY}`);
  const kelp0 = await page.evaluate(() => {
    const r = window.__riptide, k = r.kelp, cam = r.camera.position;
    const CAP = 170;
    let active = 0, offFloor = 0, maxTop = -1e9, minRoot = 1e9, inReach = 0, overCap = 0, badLod = 0;
    const pts = [], byName = {};
    for (const b of k.buckets) {
      const m = b.mesh;
      if (!m) continue;
      if (!m.isInstancedMesh || m.count > CAP) overCap++;
      const a = m.instanceMatrix.array;
      for (let i = 0; i < m.count; i++) {
        const o = i * 16, x = a[o + 12], y = a[o + 13], z = a[o + 14];
        const sy = Math.hypot(a[o + 4], a[o + 5], a[o + 6]);
        const real = y + sy * 5.9148;             // holdfast + instance Y scale x model height
        active++;
        if (Math.abs(y + 46) > 1e-4) offFloor++;
        minRoot = Math.min(minRoot, y);
        maxTop = Math.max(maxTop, real);
        if (Math.hypot(x - cam.x, z - cam.z) <= 130) inReach++;
        pts.push([x, z]);
        byName[b.name] = (byName[b.name] || 0) + 1;
        // Every plant sits in the bucket its distance calls for (allowing the keep band).
        const d = Math.hypot(x - cam.x, z - cam.z);
        const lo = b.lod === 0 ? d <= 17.01 : b.lod === 1 ? (d >= 15.19 && d <= 50.01) : d >= 46.49;
        if (!lo) badLod++;
      }
    }
    // Nearest-neighbour spread of the holdfasts.
    const nn = [];
    for (let i = 0; i < Math.min(pts.length, 180); i++) {
      let best = 1e9;
      for (let j = 0; j < pts.length; j++) if (j !== i) {
        const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
        if (d < best) best = d;
      }
      nn.push(best);
    }
    nn.sort((a, b) => a - b);
    const q = (f) => nn[Math.floor(f * (nn.length - 1))];
    // How many holdfasts share a 13 m cell: a fixed grid puts exactly one in each.
    const cells = new Map();
    for (const [x, z] of pts) { const key = Math.floor(x / 13) + ',' + Math.floor(z / 13); cells.set(key, (cells.get(key) || 0) + 1); }
    let doubles = 0;
    for (const n of cells.values()) if (n >= 2) doubles++;
    // Per-bucket bounding spheres for whole-bucket frustum culling.
    const spheres = k.buckets.filter((b) => b.mesh).map((b) => ({
      r: b.mesh.boundingSphere ? b.mesh.boundingSphere.radius : -1,
      culled: b.mesh.frustumCulled,
      cap: b.bend.length / 2,
    }));
    const mat = k.material;
    const geo0 = k.buckets[0].mesh ? k.buckets[0].mesh.geometry : null;
    const geo3 = k.buckets[3].mesh ? k.buckets[3].mesh.geometry : null;
    return {
      group: !!r.scene.getObjectByName('kelp'), buckets: k.buckets.length, active, offFloor, minRoot, maxTop, inReach, overCap, badLod,
      cell: [k.field.cx, k.field.cz], wantCell: [Math.floor(cam.x / 13), Math.floor(cam.z / 13)],
      sway: ['uTime', 'uGain'].every((n) => !!k.uniforms[n]),
      triangles: k.triangles, stats: { ...k.stats },
      nn: { min: q(0), p25: q(0.25), median: q(0.5), p75: q(0.75), max: q(1) },
      cells: cells.size, doubles,
      spheresOk: spheres.length === 12 && spheres.every((x) => x.culled && x.cap === 170 && (x.r > 0 || true)),
      bounding: k.buckets.filter((b) => b.mesh && b.used === 0).every((b) => b.mesh.boundingSphere.radius === 0) &&
        k.buckets.filter((b) => b.mesh && b.used > 0).every((b) => b.mesh.boundingSphere.radius > 1),
      shared: !!geo0 && !!geo3 && geo0.attributes.position === geo3.attributes.position && geo0.attributes.position !== k.buckets[1].mesh.geometry.attributes.position,
      windAttr: !!geo0 && !!geo0.attributes._wind && !!geo0.attributes.aBend,
      material: mat ? { type: mat.type, map: !!mat.map, normalMap: !!mat.normalMap, alphaTest: mat.alphaTest, doubleSided: mat.side === 2, fog: mat.fog, patched: typeof mat.customProgramCacheKey === 'function' && mat.customProgramCacheKey() === 'riptide-kelp-swell-v4', sheen: mat.sheen, sheenCol: mat.sheenColor ? '#' + mat.sheenColor.getHexString() : null, trans: mat.transparent } : null,
      sharedLight: ['uKelpSunDir', 'uKelpSunColor', 'uKelpFillColor', 'uKelpUnder', 'uKelpTrans'].every((n) => !!k.shared[n] && k.shared[n].value !== undefined) && k.shared.uKelpUnder.value === 0 && k.shared.uKelpTrans.value > 0.2,
    };
  });
  check('kelp forest grows from the planted model on the seabed and stays rooted at the holdfasts',
    kelp0.group && kelp0.buckets === 12 && kelp0.active > 250 && kelp0.offFloor === 0 && Math.abs(kelp0.minRoot + 46) < 1e-4 && kelp0.inReach > 200 && kelp0.overCap === 0,
    `${kelp0.active} plants in 12 buckets, ${kelp0.inReach} within 130 m, roots all at y=${kelp0.minRoot}`);
  check('kelp uses the model material and textures with level-of-detail instancing that shares geometry',
    kelp0.material && kelp0.material.type === 'MeshPhysicalMaterial' && kelp0.material.map && kelp0.material.normalMap && kelp0.material.doubleSided && kelp0.material.fog && kelp0.material.patched &&
    kelp0.material.sheen > 0 && kelp0.material.trans === false && kelp0.sharedLight &&
    kelp0.windAttr && kelp0.shared && kelp0.spheresOk && kelp0.bounding && kelp0.badLod === 0 &&
    kelp0.triangles.near === 14718 && kelp0.triangles.medium === 1200 && kelp0.triangles.far === 186 &&
    kelp0.stats.near + kelp0.stats.medium + kelp0.stats.far === kelp0.active && kelp0.stats.far > 0 && kelp0.stats.medium > 0,
    `tris near/medium/far ${kelp0.triangles.near}/${kelp0.triangles.medium}/${kelp0.triangles.far}, active ${kelp0.stats.near}/${kelp0.stats.medium}/${kelp0.stats.far}, ${kelp0.active} plants = ${kelp0.stats.triangles} tris, bad LOD ${kelp0.badLod}; sheen ${kelp0.material && kelp0.material.sheen}`);
  check('kelp holdfasts are scattered at random, not laid out on a grid',
    kelp0.nn.median > 3 && kelp0.nn.median < 10 && kelp0.nn.min < 3 && kelp0.nn.p75 > kelp0.nn.p25 * 1.5 && kelp0.doubles >= 20,
    `nearest neighbour min ${kelp0.nn.min.toFixed(1)} m / median ${kelp0.nn.median.toFixed(1)} m / max ${kelp0.nn.max.toFixed(1)} m; ${kelp0.doubles} of ${kelp0.cells} cells hold 2+ plants`);
  check('kelp tips stay under the waves and the forest field wraps with the camera',
    kelp0.maxTop < -1.5 && kelp0.cell[0] === kelp0.wantCell[0] && kelp0.cell[1] === kelp0.wantCell[1] && kelp0.sway,
    `tallest tip y=${kelp0.maxTop.toFixed(2)} m, cell ${kelp0.cell.join(',')}`);

  // ---- 6d. Kelp sways with the waves: spring state moves each frame and grows with wave violence ----
  const kelpBend = () => page.evaluate(() => {
    const r = window.__riptide, k = r.kelp;
    let sum = 0, n = 0, max = 0;
    for (const b of k.buckets) {
      if (!b.mesh) continue;
      for (let i = 0; i < b.used; i++) {
        const m = Math.hypot(b.bend[i * 2], b.bend[i * 2 + 1]);
        sum += m; n++; if (m > max) max = m;
      }
    }
    return { mean: n ? sum / n : 0, max, gain: k.uniforms.uGain.value, oceanGain: r.ocean.uniforms.uGain.value, time: k.uniforms.uTime.value };
  });
  const bA = await kelpBend();
  await frames(5);
  const bB = await kelpBend();
  check('kelp sways with the passing swell (bend state changes frame to frame and follows the ocean gain)',
    Math.abs(bB.mean - bA.mean) > 0.002 && bB.max > 0.05 && Math.abs(bB.gain - bB.oceanGain) < 1e-6 && bB.time > bA.time,
    `mean bend ${bA.mean.toFixed(3)} → ${bB.mean.toFixed(3)} rad, max ${bB.max.toFixed(3)} rad, gain ${bB.gain.toFixed(2)} = ocean gain`);
  await page.fill('#sea', '0.05'); await page.dispatchEvent('#sea', 'input');
  await frames(12);
  const bCalm = await kelpBend();
  await page.fill('#sea', '2'); await page.dispatchEvent('#sea', 'input');
  await frames(14);
  const bWild = await kelpBend();
  await page.fill('#sea', '1'); await page.dispatchEvent('#sea', 'input');
  await frames(4);
  check('stronger waves bend the kelp harder', bWild.mean > bCalm.mean * 1.12 && bWild.max > bCalm.max * 1.2,
    `calm mean ${bCalm.mean.toFixed(3)} / max ${bCalm.max.toFixed(3)} rad → violent mean ${bWild.mean.toFixed(3)} / max ${bWild.max.toFixed(3)} rad`);

  // Sail straight across the old boundary circle: the ship must pass it without being slowed.
  await page.evaluate(() => { const s = window.__riptide.ship; s.baseX = 29; s.baseZ = -4.4; s.yaw = -Math.PI / 2; s.speed = 0; });
  await frames(6);
  await page.keyboard.down('KeyW');
  const crossed = await page.waitForFunction(() => { const s = window.__riptide.ship; return s.baseX > 37.5; }, null, { timeout: 150000, polling: 100 }).then(() => true).catch(() => false);
  const crossInfo = await page.evaluate(() => { const s = window.__riptide.ship; return { x: s.baseX, z: s.baseZ, speed: s.speed }; });
  await page.keyboard.up('KeyW');
  await page.evaluate(() => { const s = window.__riptide.ship; s.speed = 0; s.baseX = 0; s.baseZ = 0; s.yaw = 0; });
  check('the ship sails straight across the old boundary at full speed', crossed && crossInfo.speed > 4 && Math.hypot(crossInfo.x - 2, crossInfo.z + 4.4) > 35.5,
    `x=${crossInfo.x.toFixed(1)} (${Math.hypot(crossInfo.x - 2, crossInfo.z + 4.4).toFixed(1)} m from old centre) at ${crossInfo.speed.toFixed(1)} m/s`);
  await frames(10);

  // ---- 7. Wave violence slider ----
  const seaUi = await page.evaluate(() => {
    const el = document.getElementById('sea');
    const lab = el.closest('label');
    return { min: +el.min, max: +el.max, step: +el.step, value: +el.value, text: lab.querySelector('.row span').textContent };
  });
  check('slider is labelled "Wave violence" and spans calm → violent', seaUi.text === 'Wave violence' && seaUi.min <= 0.1 && seaUi.max >= 2 && seaUi.step <= 0.05, `${seaUi.text}: ${seaUi.min}…${seaUi.max}`);
  const seaCases = [[0.05, /Glassy/], [0.3, /Calm|Light/], [1, /Moderate/], [1.65, /Heavy|Rough/], [2, /Violent/]];
  const gains = [];
  let labelsOk = true;
  for (const [v, re] of seaCases) {
    await page.fill('#sea', String(v)); await page.dispatchEvent('#sea', 'input');
    // The ocean uniform is refreshed on the next rendered frame.
    await page.waitForFunction(() => window.__riptide.frameCount > 0, null, { polling: 30 });
    await frames(1);
    const r = await page.evaluate(() => ({ out: document.getElementById('sea-out').textContent, sea: window.__riptide.state.seaState, gain: window.__riptide.ocean.uniforms.uGain.value }));
    labelsOk = labelsOk && re.test(r.out) && Math.abs(r.sea - v) < 1e-6;
    gains.push({ v, out: r.out, gain: +r.gain.toFixed(3) });
  }
  check('Wave violence labels run Glassy → Violent and update the sea state', labelsOk, gains.map((g) => `${g.v}:${g.out}`).join(' '));
  check('wave gain keeps 0.82 at default 1.0 and spans a wide range', Math.abs(gains[2].gain - 0.82) < 1e-3 && gains[0].gain < 0.06 && gains[4].gain > 2.0,
    gains.map((g) => `${g.v}→${g.gain}`).join(' '));
  await shot('smoke-05-violent');
  await page.fill('#sea', '1'); await page.dispatchEvent('#sea', 'input');

  // ---- 8. Stir, Churn, ripple field ----
  await frames(30);
  const calm = await fieldStats();
  check('water stays calm when left alone (ripple field does not run away)', calm.mean < 0.03 && calm.max < 0.7, `mean |h| = ${calm.mean.toFixed(4)}, max = ${calm.max.toFixed(3)}`);
  // Shift + drag stirs the water directly. It runs on the calm field, before Churn, so the
  // ripples it adds stand out cleanly (stirs are throttled in wall-clock time, so the drag
  // is paced like a real hand movement to land several impulses).
  const stirSum = () => page.evaluate(() => { const h = window.__riptide.ripple.h; let s = 0; for (let i = 0; i < h.length; i++) s += Math.abs(h[i]); return s; });
  const stir = await stirSum();
  await page.keyboard.down('Shift');
  await page.mouse.move(610, 600); await page.mouse.down();
  await page.waitForTimeout(60);
  for (let i = 1; i <= 12; i++) { await page.mouse.move(610 + i * 6, 600 + i * 2.5); await page.waitForTimeout(55); }
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await frames(1);
  const stir2 = await stirSum();
  check('Shift + drag stirs ripples into the water', stir2 > stir + 0.15, `Σ|h| ${stir.toFixed(2)} → ${stir2.toFixed(2)}`);

  const churn = await page.evaluate(() => {
    const r = window.__riptide;
    const h = r.ripple.h;
    const before = Float32Array.from(h);
    const ringsBefore = r.ocean.ringCursor;
    document.getElementById('btn-churn').click();
    let injected = 0, cells = 0;
    for (let i = 0; i < h.length; i++) { const d = Math.abs(h[i] - before[i]); if (d > 1e-6) { injected += d; cells++; } }
    return { injected, cells, rings: r.ocean.ringCursor - ringsBefore, toast: document.getElementById('toast').textContent };
  });
  check('Churn injects waves into the ripple field', churn.cells > 20 && churn.injected > 0.3, `${churn.cells} cells changed (Σ|Δh| = ${churn.injected.toFixed(2)})`);
  check('Churn leaves foam rings on the surface and reports it', churn.rings >= 3 && /shove/.test(churn.toast), `${churn.rings} rings, toast "${churn.toast}"`);
  await frames(10);
  const churnPeak = await page.evaluate(() => { let m = 0; for (const v of window.__riptide.ripple.h) if (Math.abs(v) > m) m = Math.abs(v); return m; });
  check('Churn makes a visible wave ring that stays bounded', churnPeak > 0.02 && churnPeak <= 0.851, `peak |h| = ${churnPeak.toFixed(3)}`);
  await frames(40);
  const afterDecay = await fieldStats();
  check('ripple energy decays once the water is left alone', afterDecay.max < Math.max(churnPeak * 0.8, 0.25), `max ${churnPeak.toFixed(3)} → ${afterDecay.max.toFixed(3)}`);

  // ---- 9. Joystick API drives the ship (kept for touch + tests) ----
  await page.evaluate(() => window.__riptide.setJoystick(0.4, 1));
  const joyIn = await page.evaluate(() => ({ ...window.__riptide.getInputs(), knob: document.getElementById('joy-knob').style.transform, active: document.getElementById('joy-base').classList.contains('active') }));
  await waitFor(() => window.__riptide.ship.speed > 1.5, 'joystick drives the ship');
  const joyShip = await shipState();
  await page.evaluate(() => window.__riptide.setJoystick(0, 0));
  check('joystick input maps to throttle and steer', joyIn.throttle > 0.9 && joyIn.steer > 0.35 && joyIn.active, `throttle=${joyIn.throttle.toFixed(2)} steer=${joyIn.steer.toFixed(2)}`);
  check('joystick input sails the ship', joyShip.speed > 1.5 && joyShip.hoist > 0.4, `speed=${joyShip.speed.toFixed(2)} hoist=${joyShip.hoist.toFixed(2)}`);
  await waitFor(() => { const s = window.__riptide.ship; return s.speed < 1.2 && s.sailHoist > 0.9; }, 'wind takes the ship after the joystick is released');

  // ---- 10. H hides/restores the interface ----
  await page.keyboard.press('h');
  check('H hides the interface', await page.evaluate(() => document.body.classList.contains('ui-hidden')));
  await page.keyboard.press('h');
  check('H restores the interface', !(await page.evaluate(() => document.body.classList.contains('ui-hidden'))));

  // ---- 11. Weather: Rain inside the same scene ----
  const weatherState = () => page.evaluate(() => {
    const r = window.__riptide;
    return {
      ...r.getWeather(),
      lines: r.rain.lines.visible, hits: r.rain.hits, rate: r.rain.rate,
      uRain: r.ocean.uniforms.uRain.value, uStorm: r.ocean.uniforms.uStorm.value,
      sunIntensity: r.sky.sunLight.intensity, sunVis: r.sky.uniforms.uSunVis.value,
      hitsCells: r.rain.lines.geometry.attributes.aRank.count,
      sound: r.audio.enabled, soundReady: r.audio.ready, soundError: r.audio.error, thunders: r.audio.thunders,
      audioRain: r.audio.rainLevel, audioWind: r.audio.wind, audioStorm: r.audio.storm, audioPeal: typeof r.audio._peal === 'function',
      layers: { hissL: !!r.audio.rainHissL, hissR: !!r.audio.rainHissR, roar: !!r.audio.rainRoar, rumble: !!r.audio.rainRumble, patter: !!r.audio.patterSource, wind: !!r.audio.windGain, reverb: !!r.audio.reverb, bus: !!r.audio.thunderBus },
      timer: r.lightning.timer, active: r.lightning.active,
    };
  });
  const clearW = await weatherState();
  await page.click('.seg-btn[data-weather="rain"]');
  check('Rain button updates the weather control', (await page.getAttribute('.seg-btn[data-weather="rain"]', 'aria-pressed')) === 'true'
    && (await page.getAttribute('.seg-btn[data-weather="clear"]', 'aria-pressed')) === 'false'
    && (await page.textContent('#weather-out')) === 'Rain');
  const rainSettled = await page.waitForFunction(() => {
    const w = window.__riptide.weather;
    return w.rain > 0.82 && w.overcast > 0.6 && w.dark > 0.25 && w.dark < 0.7;
  }, null, { timeout: 150000, polling: 100 }).then(() => true).catch(() => false);
  const rainHits = await page.waitForFunction((h0) => window.__riptide.rain.hits - h0 > 30, clearW.hits, { timeout: 150000, polling: 150 }).then(() => true).catch(() => false);
  const rainW = await weatherState();
  check('Rain weather blends in without switching scenes', rainSettled && rainW.mode === 'rain' && rainW.rain > 0.82 && rainW.overcast > 0.6 && rainW.dark > 0.25 && rainW.dark < 0.7,
    `rain=${rainW.rain.toFixed(2)} overcast=${rainW.overcast.toFixed(2)} dark=${rainW.dark.toFixed(2)}`);
  check('rain streaks are drawn in the scene', rainW.lines === true && rainW.hitsCells >= 2000, `${rainW.hitsCells} streak vertices, visible=${rainW.lines}`);
  const layersOk = Object.values(rainW.layers).every(Boolean);
  check('rain sound is layered (stereo hiss, roar, rumble, droplet patter, wind, reverb send) and follows the weather',
    layersOk && rainW.audioPeal && rainW.audioRain > 0.8 && rainW.audioWind > 0.9 && Math.abs(rainW.audioStorm - rainW.storm) < 0.05, `layers=${JSON.stringify(rainW.layers)} rain=${rainW.audioRain.toFixed(2)} wind=${rainW.audioWind.toFixed(2)}`);
  check('rain feeds the ripple field at a steady rate', rainHits && rainW.hits - clearW.hits > 30 && rainW.rate > 15, `${rainW.hits - clearW.hits} drop impacts logged (rate ${rainW.rate.toFixed(1)}/s)`);
  const rainField = [];
  for (let i = 0; i < 4; i++) { await frames(6); rainField.push(await fieldStats()); }
  const rainPeak = Math.max(...rainField.map((f) => f.max));
  const rainActive = Math.max(...rainField.map((f) => f.active));
  check('raindrop impacts make small travelling ripples on the surface', rainPeak > 0.045 && rainActive > 40, `peak |h| = ${rainPeak.toFixed(3)}, up to ${rainActive} active cells`);
  check('ocean shader and sky receive the rain weather uniforms', rainW.uRain > 0.8 && rainW.uStorm > 0.25 && Math.abs(rainW.uRain - rainW.rain) < 1e-6,
    `uRain=${rainW.uRain.toFixed(2)} uStorm=${rainW.uStorm.toFixed(2)}`);
  check('lightning does not strike automatically in Rain', rainW.active === false && Math.abs(rainW.timer - AUTO_INTERVAL) < 1e-6, `active=${rainW.active} timer=${rainW.timer}`);
  await shot('smoke-06-rain');

  // ---- 12. Sound toggle + audio unlock ----
  await page.click('#btn-sound');
  let snd = await page.evaluate(() => ({ on: window.__riptide.audio.enabled, state: window.__riptide.state.sound, label: document.getElementById('sound-state').textContent, pressed: document.getElementById('btn-sound').getAttribute('aria-pressed') }));
  check('Sound button mutes weather audio', snd.on === false && snd.state === false && snd.label === 'Off' && snd.pressed === 'false');
  await page.click('#btn-sound');
  snd = await page.evaluate(() => ({ on: window.__riptide.audio.enabled, state: window.__riptide.state.sound, label: document.getElementById('sound-state').textContent, pressed: document.getElementById('btn-sound').getAttribute('aria-pressed'), ready: window.__riptide.audio.ready, error: window.__riptide.audio.error }));
  check('Sound button unmutes weather audio', snd.on === true && snd.state === true && snd.label === 'On' && snd.pressed === 'true');
  check('audio engine is unlocked by user interaction and runs without error', snd.ready === true && !snd.error, `ready=${snd.ready} state running, error=${snd.error}`);
  const sndLoaded = await page.waitForFunction(() => window.__riptide.audio.samplesReady === true, null, { timeout: 60000, polling: 200 }).then(() => true).catch(() => false);
  const sndPack = await page.evaluate(() => {
    const a = window.__riptide.audio;
    const names = Object.keys(a.samples);
    const nonSilent = names.filter((k) => {
      const d = a.samples[k].getChannelData(0);
      let p = 0;
      for (let i = 0; i < d.length; i += 97) p = Math.max(p, Math.abs(d[i]));
      return p > 0.01;
    });
    return {
      ready: a.samplesReady, count: names.length, nonSilent: nonSilent.length, errors: a.sampleErrors,
      layers: Object.keys(a.sampleLayerMap), seaBus: a.seaGain ? +a.seaGain.gain.value.toFixed(2) : 0,
      splash: a.splash('light', 0.2), overflow: a.error,
    };
  });
  check('water recordings load and play as layered sea, rain and splash sound',
    sndLoaded && sndPack.ready && sndPack.count >= 10 && sndPack.nonSilent === sndPack.count && Object.keys(sndPack.errors).length === 0 && sndPack.layers.length >= 6 && sndPack.seaBus > 0.2 && sndPack.splash && !sndPack.overflow,
    `${sndPack.count} recordings, layers=${sndPack.layers.join(',')}, sea bus gain=${sndPack.seaBus}, errors=${Object.keys(sndPack.errors).length}`);

  // ---- 13. Weather: Thunderstorm with automatic lightning every 20 s + thunder ----
  // Per-frame probe records the brightest lightning values (a flash lasts only a couple of frames).
  await page.evaluate(() => {
    window.__flashProbe = { peakLight: 0, peakOcean: 0, peakSky: 0, peakHemi: 0, bolt: false, boltOpacity: 0, armTimer: null };
    const tick = () => {
      const r = window.__riptide;
      if (r && r.sky && r.ocean && r.lightning) {
        const p = window.__flashProbe, L = r.lightning;
        p.peakLight = Math.max(p.peakLight, r.sky.flashLight.intensity);
        p.peakOcean = Math.max(p.peakOcean, r.ocean.uniforms.uFlash.value);
        p.peakSky = Math.max(p.peakSky, r.sky.uniforms.uFlash.value);
        p.peakHemi = Math.max(p.peakHemi, r.sky.hemi.intensity);
        if (L.mesh.visible) { p.bolt = true; p.boltOpacity = Math.max(p.boltOpacity, L.uniforms.uOpacity.value); }
        if (L.active && p.armTimer === null) p.armTimer = L.timer; // the timer on the first frame the storm arms
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.click('.seg-btn[data-weather="storm"]');
  const stormSettled = await page.waitForFunction(() => {
    const w = window.__riptide.weather;
    return w.rain > 0.85 && w.storm > 0.75 && w.overcast > 0.85 && w.dark > 0.8;
  }, null, { timeout: 180000, polling: 100 }).then(() => true).catch(() => false);
  const stormW = await weatherState();
  check('Storm weather turns the sky dark and heavy', stormSettled && stormW.mode === 'storm' && stormW.rain > 0.85 && stormW.storm > 0.75 && stormW.overcast > 0.85 && stormW.dark > 0.8,
    `rain=${stormW.rain.toFixed(2)} storm=${stormW.storm.toFixed(2)} dark=${stormW.dark.toFixed(2)}`);
  check('storm dims the sun and hides the sun disc', stormW.sunIntensity < clearW.sunIntensity * 0.45 && stormW.sunVis < 0.05,
    `sun light ${clearW.sunIntensity.toFixed(2)} → ${stormW.sunIntensity.toFixed(2)}, sun visibility ${stormW.sunVis.toFixed(2)}`);
  check('storm water is dark in the ocean shader', stormW.uStorm > 0.8 && stormW.uRain > 0.85, `uStorm=${stormW.uStorm.toFixed(2)} uRain=${stormW.uRain.toFixed(2)}`);
  check('storm wind drives the audio wind layer harder', stormW.audioWind > 2.2 && stormW.audioWind > rainW.audioWind * 1.4, `audio wind ${rainW.audioWind.toFixed(2)} → ${stormW.audioWind.toFixed(2)}`);
  await shot('smoke-07-storm');

  // Auto timer: it counts down from 20 s once the storm is active and no bolt is due early.
  const timerSamples = [];
  for (let i = 0; i < 12; i++) {
    timerSamples.push(await page.evaluate(() => ({ t: window.__riptide.lightning.timer, clock: window.__riptide.lightning.clock, s: window.__riptide.lightning.strikes, auto: window.__riptide.lightning.autoStrikes, active: window.__riptide.lightning.active })));
    await frames(4);
  }
  const tFirst = timerSamples[0], tLast = timerSamples[timerSamples.length - 1];
  const armTimer = await page.evaluate(() => window.__flashProbe.armTimer);
  check('storm arms the automatic lightning timer at 20 s', tFirst.active === true && tFirst.auto === 0 && tFirst.s === 0 && armTimer !== null && armTimer <= AUTO_INTERVAL && armTimer > AUTO_INTERVAL - 0.6, `timer=${armTimer === null ? 'n/a' : armTimer.toFixed(2)} s on the first active frame (${tFirst.t.toFixed(2)} s by sample time)`);
  check('the automatic timer counts down in sim time', tLast.t < tFirst.t && tLast.t > tFirst.t - 4, `timer ${tFirst.t.toFixed(2)} → ${tLast.t.toFixed(2)} s, clock ${tFirst.clock.toFixed(1)} → ${tLast.clock.toFixed(1)} s`);

  // Fast-forward the countdown to prove the auto strike fires and re-arms at 20 s.
  await page.evaluate((interval) => { window.__riptide.lightning.timer = 0.05; window.__autoAt = { strikes: window.__riptide.lightning.strikes, auto: window.__riptide.lightning.autoStrikes, clock: window.__riptide.lightning.clock, id: (window.__riptide.lightning.lastStrike || {}).id }; }, AUTO_INTERVAL);
  const fired = await page.waitForFunction(() => window.__riptide.lightning.autoStrikes > window.__autoAt.auto, null, { timeout: 60000, polling: 50 }).then(() => true).catch(() => false);
  const autoInfo = await page.evaluate(() => {
    const L = window.__riptide.lightning, s = L.lastStrike;
    return { strikes: L.strikes, auto: L.autoStrikes, timer: L.timer, clock: L.clock, after: window.__autoAt, lastAuto: s && s.auto, segs: s && s.segments, queued: L.thundersQueued, flash: L.flash };
  });
  check('automatic lightning fires when the timer runs out, marked as an auto strike', fired && autoInfo.lastAuto === true && autoInfo.strikes === autoInfo.after.strikes + 1 && autoInfo.auto === autoInfo.after.auto + 1,
    `strikes ${autoInfo.after.strikes} → ${autoInfo.strikes}, ${autoInfo.segs} ribbon segments`);
  check('the timer re-arms to 20 s after the automatic strike', autoInfo.timer > AUTO_INTERVAL - 0.5 && autoInfo.timer <= AUTO_INTERVAL, `timer=${autoInfo.timer.toFixed(2)} s`);

  const flashed = await page.waitForFunction(() => window.__flashProbe.bolt && window.__flashProbe.peakLight > 2, null, { timeout: 60000, polling: 60 }).then(() => true).catch(() => false);
  const probe = await page.evaluate(() => ({ ...window.__flashProbe }));
  const light = await page.evaluate(() => {
    const L = window.__riptide.lightning;
    return { strikes: L.strikes, auto: L.autoStrikes, active: L.active, peakFlash: L.peakFlash, lastSegs: L.lastStrike ? L.lastStrike.segments : 0, queued: L.thundersQueued, queue: L.queue.length };
  });
  check('the automatic strike draws a bolt and lights the real scene (sky, clouds, ocean, lights)',
    flashed && probe.bolt === true && light.lastSegs >= 12 && probe.boltOpacity > 0.3 && probe.peakSky > 0.2 && probe.peakOcean > 0.2 && probe.peakLight > 2 && probe.peakHemi > 1.5,
    `bolt ${light.lastSegs} segs, opacity ${probe.boltOpacity.toFixed(2)}, uFlash sky ${probe.peakSky.toFixed(2)} / ocean ${probe.peakOcean.toFixed(2)}, light ${probe.peakLight.toFixed(1)}, hemi ${probe.peakHemi.toFixed(2)}`);
  check('each strike schedules thunder', light.queued >= 1, `${light.queued} thunderclaps queued`);
  await frames(75);
  const audioAfter = await page.evaluate(() => ({ thunders: window.__riptide.audio.thunders, reverb: !!window.__riptide.audio.reverb, last: window.__riptide.audio.lastThunder && { delay: window.__riptide.audio.lastThunder.delay, power: window.__riptide.audio.lastThunder.power, distance: window.__riptide.audio.lastThunder.distance }, error: window.__riptide.audio.error }));
  check('thunder plays through the audio engine after its travel delay', audioAfter.thunders >= 1 && !audioAfter.error && audioAfter.reverb === true, `${audioAfter.thunders} thunderclaps played (reverb send=${audioAfter.reverb})${audioAfter.last ? `, last ${Math.round(audioAfter.last.distance)} m away, power ${audioAfter.last.power.toFixed(2)}` : ''}`);

  // ---- 14. Back to Clear: weather, rain, lightning timer and ripples decay ----
  await page.click('.seg-btn[data-weather="clear"]');
  const cleared = await page.waitForFunction(() => {
    const w = window.__riptide.weather;
    return w.rain < 0.009 && w.storm < 0.045 && w.overcast < 0.065 && w.dark < 0.065;
  }, null, { timeout: 150000, polling: 100 }).then(() => true).catch(() => false);
  const clearW2 = await weatherState();
  const clearA = await page.evaluate(() => {
    const r = window.__riptide, L = r.lightning;
    return { uFlash: r.ocean.uniforms.uFlash.value, flash: L.flash, active: L.active, timer: L.timer, rainLevel: r.audio.rainLevel, hits0: r.rain.hits };
  });
  await frames(20);
  const hitsLater = await page.evaluate(() => window.__riptide.rain.hits);
  check('Clear restores skies, sun and ocean', cleared && clearW2.mode === 'clear' && clearW2.rain < 0.02 && clearW2.storm < 0.06 && clearW2.overcast < 0.08 && clearW2.dark < 0.08 && clearW2.uRain < 0.02 && clearW2.uStorm < 0.08,
    `rain=${clearW2.rain.toFixed(3)} storm=${clearW2.storm.toFixed(3)} dark=${clearW2.dark.toFixed(3)} sunVis=${clearW2.sunVis.toFixed(2)}`);
  check('Clear stops rain streaks and raindrop impacts', clearW2.lines === false && clearW2.hits === hitsLater && clearW2.rate === 0 && clearA.rainLevel < 0.02, `streaks visible=${clearW2.lines}, rate=${clearW2.rate}, impacts stopped at ${hitsLater}`);
  check('sun brightness returns after the storm', clearW2.sunIntensity > stormW.sunIntensity * 2, `sun light ${stormW.sunIntensity.toFixed(2)} → ${clearW2.sunIntensity.toFixed(2)}`);
  check('lightning state clears and the timer re-arms for the next storm', clearA.flash === 0 && clearA.active === false && clearA.uFlash === 0 && Math.abs(clearA.timer - AUTO_INTERVAL) < 1e-6, `flash=${clearA.flash} active=${clearA.active} timer=${clearA.timer}`);
  await frames(50);
  const clearField = await fieldStats();
  check('rain ripples die away in Clear weather', clearField.mean < 0.02 && clearField.max < 0.2, `mean |h| = ${clearField.mean.toFixed(4)}, max = ${clearField.max.toFixed(3)}`);

  // ---- 15. Keyboard shortcuts: T cycles weather, M mutes, L fires lightning ----
  await page.keyboard.press('t');
  const t1 = await page.evaluate(() => window.__riptide.weather.mode);
  await page.keyboard.press('t');
  const t2 = await page.evaluate(() => window.__riptide.weather.mode);
  await page.keyboard.press('t');
  const t3 = await page.evaluate(() => window.__riptide.weather.mode);
  check('T cycles Clear → Rain → Storm → Clear', t1 === 'rain' && t2 === 'storm' && t3 === 'clear' && (await page.textContent('#weather-out')) === 'Clear', `${t1} → ${t2} → ${t3}`);
  await page.keyboard.press('m');
  const mOff = await page.evaluate(() => window.__riptide.audio.enabled);
  await page.keyboard.press('m');
  const mOn = await page.evaluate(() => window.__riptide.audio.enabled);
  check('M toggles weather sound', mOff === false && mOn === true);
  const beforeStrikes = await page.evaluate(() => window.__riptide.lightning.strikes);
  await page.keyboard.press('l');
  const afterStrikes = await page.evaluate(() => ({ strikes: window.__riptide.lightning.strikes, segs: window.__riptide.lightning.lastStrike && window.__riptide.lightning.lastStrike.segments, auto: window.__riptide.lightning.lastStrike && window.__riptide.lightning.lastStrike.auto }));
  check('L triggers a manual lightning strike in any weather', afterStrikes.strikes === beforeStrikes + 1 && afterStrikes.segs >= 12 && afterStrikes.auto === false, `strikes ${beforeStrikes} → ${afterStrikes.strikes}, ${afterStrikes.segs} ribbon segments`);
  await frames(3);
  // Shift + S churns
  const sBefore = await fieldStats();
  await page.keyboard.down('Shift'); await page.keyboard.press('s'); await page.keyboard.up('Shift');
  await frames(2);
  const sAfter = await fieldStats();
  check('Shift + S churns the water', sAfter.mean > sBefore.mean + 0.001, `mean |h| ${sBefore.mean.toFixed(4)} → ${sAfter.mean.toFixed(4)}`);

  // ---- 16. Ship stays finite and rides the swell ----
  const shipA = await page.evaluate(() => ({ y: window.__riptide.ship.group.position.y, heave: window.__riptide.ship.heave, pitch: window.__riptide.ship.pitch }));
  await frames(15);
  const shipB = await page.evaluate(() => ({ y: window.__riptide.ship.group.position.y, heave: window.__riptide.ship.heave, pitch: window.__riptide.ship.pitch, x: window.__riptide.ship.group.position.x, z: window.__riptide.ship.group.position.z }));
  const finite = [shipA.y, shipA.heave, shipA.pitch, shipB.y, shipB.heave, shipB.pitch, shipB.x, shipB.z].every(Number.isFinite);
  check('ship motion stays finite (no NaN)', finite, `heave ${shipA.heave.toFixed(3)} → ${shipB.heave.toFixed(3)}, pitch ${shipB.pitch.toFixed(3)}`);
  check('ship heaves with the waves', Math.abs(shipA.heave - shipB.heave) > 1e-5 || Math.abs(shipA.pitch) > 1e-5);
  const sailsFinite = await page.evaluate(() => {
    const r = window.__riptide;
    let bad = 0, verts = 0;
    r.ship.group.traverse((o) => {
      const p = o.geometry && o.geometry.attributes && o.geometry.attributes.position;
      if (!p) return;
      verts += p.count;
      for (let i = 0; i < p.count * 3; i++) if (!Number.isFinite(p.array[i])) bad++;
    });
    return { bad, verts };
  });
  check('every ship and sail vertex is finite (no NaN geometry)', sailsFinite.bad === 0 && sailsFinite.verts > 1000, `${sailsFinite.bad} bad of ${sailsFinite.verts} vertices`);

  // ---- 16b. Wave splash: sailing over swells throws water off the bow and both sides ----
  await page.fill('#sea', '1.6'); await page.dispatchEvent('#sea', 'input');
  await page.evaluate(() => { const s = window.__riptide.ship; s.baseX = 0; s.baseZ = 0; s.yaw = 0; s.speed = 0; });
  await frames(6);
  const spl0 = await page.evaluate(() => ({ splashes: window.__riptide.ship.splashCount, pool: window.__riptide.spray.life.length }));
  await page.keyboard.down('KeyW');
  const splashed = await page.waitForFunction((s0) => window.__riptide.ship.splashCount > s0, spl0.splashes, { timeout: 240000, polling: 60 }).then(() => true).catch(() => false);
  const splashInfo = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship; let live = 0, mist = 0;
    for (let i = 0; i < r.spray.life.length; i++) if (r.spray.life[i] > 0) { if (r.spray.kind[i] > 0.5) mist++; else live++; }
    return { splashes: s.splashCount, live, mist, speed: s.speed, pool: r.spray.life.length };
  });
  await page.keyboard.up('KeyW');
  check('sailing over swells throws curtains of water off the bow and both sides',
    splashed && splashInfo.splashes >= spl0.splashes + 1 && splashInfo.live >= 40 && splashInfo.pool === 1800,
    `${splashInfo.splashes - spl0.splashes} splashes, ${splashInfo.live} live droplets + ${splashInfo.mist} mist puffs at ${splashInfo.speed.toFixed(1)} m/s (pool ${splashInfo.pool})`);
  await page.evaluate(() => { const s = window.__riptide.ship; s.speed = 0; });
  await page.fill('#sea', '1'); await page.dispatchEvent('#sea', 'input');
  await frames(8);

  // ---- 17. Rendering is real ----
  const gl = await page.evaluate(() => {
    const r = window.__riptide;
    return { calls: r.renderer.info.render.calls, tris: r.renderer.info.render.triangles, frames: r.frameCount, programs: r.renderer.info.programs.length };
  });
  check('renderer is drawing the scene', gl.calls > 20 && gl.tris > 50000 && gl.frames > 30, JSON.stringify(gl));
  await shot('smoke-08-final');
  await page.close();

  // ---- 17b. Underwater immersion: dive below the dynamic surface and return ----
  const wet = () => page.evaluate(() => {
    const r = window.__riptide, u = r.getUnderwater();
    return {
      mode: u.mode, diving: u.diving, weight: u.weight, immersion: u.immersion, submerged: u.submerged,
      depth: u.depth, surfaceY: u.surfaceY, fog: r.scene.fog.density, fogDensity: u.fogDensity, col: u.fogColor,
      sceneFogColor: '#' + r.scene.fog.color.getHexString(), uUnder: u.uUnder, skyUnder: u.skyUnder,
      rainUnder: r.rain.underwater, sprayFade: r.spray.material.uniforms.uFade.value, snow: u.snowVisible,
      fov: r.camera.fov, y: u.pos[1], ship: r.ship.speed, rainLines: r.rain.lines.visible,
      btn: document.getElementById('btn-dive').getAttribute('aria-pressed'),
      label: document.getElementById('btn-dive').textContent.trim(),
    };
  });
  const lens = () => page.evaluate(() => {
    const r = window.__riptide, l = r.getLens(), a = r.audio, k = r.kelp;
    return {
      active: l.active, visible: l.visible, under: l.under, film: l.film, splash: l.splash, triggers: l.triggers,
      sheet: l.sheet, drain: l.drain, rays: l.rays, compositing: l.compositing,
      audioUnder: l.audioUnder, audioFreq: l.underFreq, audioRunning: !!(a.ctx && a.ctx.state === 'running'), audioFilter: !!a.underFilter,
      kelpUnder: k.shared.uKelpUnder.value, kelpGain: k.shared.uKelpGain.value,
      kelpBend: k.stats.bendMean, kelpMax: k.stats.bendMax, kelpTime: k.shared.uKelpTime.value,
    };
  });
  const above0 = await wet();
  const dry0 = await lens();
  check('above the water nothing changes: no fog, no underside shading, no marine snow, spray and rain at full strength, lens overlay hidden and audio open',
    above0.mode === 'ship' && above0.fog === 0 && above0.uUnder === 0 && above0.skyUnder === 0 && above0.rainUnder === 0 && above0.sprayFade === 1 && !above0.snow &&
    dry0.active === false && dry0.visible === false && dry0.under === 0 && dry0.film === 0 && dry0.sheet === 0 && dry0.compositing === false && dry0.triggers === 0 && dry0.audioUnder === 0 && dry0.kelpUnder === 0,
    `fog=${above0.fog}, underside=${above0.uUnder}, sky=${above0.skyUnder}, snow=${above0.snow}, sprayFade=${above0.sprayFade}; lens active=${dry0.active} under=${dry0.under}, audio under=${dry0.audioUnder}, kelp under=${dry0.kelpUnder}`);
  await page.evaluate(() => document.getElementById('btn-dive').click());
  await frames(3);
  const entered = await wet();
  check('the Dive button steps off the helm into the free-dive camera', entered.mode === 'diving' && entered.diving && entered.btn === 'true' && /back/i.test(entered.label),
    `mode=${entered.mode}, button "${entered.label}" pressed=${entered.btn}`);
  // Park just above the surface inside the kelp forest, looking steeply down.
  const spot = await page.evaluate(() => {
    const r = window.__riptide, pts = [];
    for (const b of r.kelp.buckets) {
      if (!b.mesh) continue;
      const a = b.mesh.instanceMatrix.array;
      for (let i = 0; i < b.mesh.count; i++) { const o = i * 16; const sy = Math.hypot(a[o + 4], a[o + 5], a[o + 6]); pts.push({ x: a[o + 12], z: a[o + 14], top: a[o + 13] + sy * 5.9148 }); }
    }
    pts.sort((a, b) => b.top - a.top);
    const p = pts[0];
    const x = p.x + 6, z = p.z + 14;
    r.dive.setPose(x, r.ocean.heightAt(x, z) + 0.9, z, Math.atan2(-(p.x - x), -(p.z - z)), -1.2);
    return { x, z };
  });
  await frames(3);
  const hover = await wet();
  check('hovering just above the surface stays dry: the hysteresis band keeps immersion at zero',
    hover.depth < -0.25 && hover.submerged === false && hover.immersion === 0 && hover.fog === 0 && hover.uUnder === 0,
    `depth=${hover.depth.toFixed(2)} m, submerged=${hover.submerged}, immersion=${hover.immersion}, fog=${hover.fog}`);
  // Hold W while looking down: forward is view-relative, so the diver sinks below the surface.
  const shipBeforeDive = await page.evaluate(() => window.__riptide.ship.speed);
  await page.keyboard.down('KeyW');
  await waitFor(() => window.__riptide.getUnderwater().depth > 2.2, 'diving below the surface', 150000);
  const sank = await wet();
  await page.keyboard.up('KeyW');
  await waitFor(() => window.__riptide.getUnderwater().immersion > 0.95, 'immersion blend reaching the water', 150000);
  const under = await wet();
  check('swimming forward while looking down crosses the real surface and latches the immersion blend',
    sank.depth > 2.2 && sank.submerged && sank.immersion > 0 && sank.surfaceY > -3 && Math.abs((sank.surfaceY - sank.y) - sank.depth) < 0.05,
    `depth=${sank.depth.toFixed(2)} m below surface y=${sank.surfaceY.toFixed(2)}, immersion ${sank.immersion.toFixed(2)} → ${under.immersion.toFixed(2)}`);
  check('below the surface the scene fades into distance fog and the ocean renders its underside',
    under.immersion > 0.95 && under.weight > 0.95 && under.fog > 0.012 && under.fog <= 0.046 + 1e-6 && Math.abs(under.fog - under.fogDensity) < 1e-6 &&
    under.fogDensity > 0.008 && under.sceneFogColor === under.col && under.uUnder > 0.95 && under.skyUnder > 0.95 && under.snow && under.sprayFade < 0.15 &&
    Math.abs(under.fov - 60) < 2,
    `depth=${under.depth.toFixed(1)} m, immersion=${under.immersion.toFixed(2)}, fog=${under.fog.toFixed(4)} ${under.col}, underside=${under.uUnder.toFixed(2)}, sky=${under.skyUnder.toFixed(2)}, snow=${under.snow}, sprayFade=${under.sprayFade.toFixed(2)}, fov=${under.fov.toFixed(1)}`);
  check('the ship carries on under the wind while the player is away diving (helm ignored)',
    under.ship >= 0 && under.ship <= 2.7 + 1e-6, `ship speed ${shipBeforeDive.toFixed(3)} → ${under.ship.toFixed(3)} m/s`);
  // Screen water film, underwater audio and the shaded kelp forest all follow the immersion blend.
  const underLens = await lens();
  check('underwater the sun shafts are drawn on the lens (no water sheet, no film) and the kelp bends in the swell',
    underLens.active === true && underLens.visible === true && underLens.rays === true && underLens.under > 0.95 && underLens.sheet === 0 && underLens.drain === 0 && underLens.film === 0 &&
    underLens.kelpUnder > 0.95 && underLens.kelpGain > 0.05,
    `lens visible=${underLens.visible}, rays=${underLens.rays}, strength ${underLens.under.toFixed(2)}, sheet ${underLens.sheet.toFixed(2)}, kelp fill ${underLens.kelpUnder.toFixed(2)}, sway mean ${underLens.kelpBend.toFixed(4)} max ${underLens.kelpMax.toFixed(4)}`);
  const bendA = await page.evaluate(() => ({ t: window.__riptide.kelp.shared.uKelpTime.value, mean: window.__riptide.kelp.stats.bendMean, max: window.__riptide.kelp.stats.bendMax }));
  await frames(6);
  const bendB = await page.evaluate(() => ({ t: window.__riptide.kelp.shared.uKelpTime.value, mean: window.__riptide.kelp.stats.bendMean, max: window.__riptide.kelp.stats.bendMax }));
  check('the kelp forest keeps moving while the camera is down under the waves', bendB.t > bendA.t + 0.02 && (bendB.mean !== bendA.mean || bendB.max !== bendA.max) && bendB.max > 0.005,
    `t ${bendA.t.toFixed(2)} → ${bendB.t.toFixed(2)} s, sway mean ${bendA.mean.toFixed(4)} → ${bendB.mean.toFixed(4)}, max ${bendA.max.toFixed(4)} → ${bendB.max.toFixed(4)}`);
  const audioUnder = underLens.audioRunning && underLens.audioFilter
    ? underLens : await (async () => { await waitFor(() => window.__riptide.audio.ctx && window.__riptide.audio.ctx.state === 'running', 'audio running', 30000); return lens(); })();
  check('underwater the mix is muffled through the low-pass, the surface layers duck and the bubble bed comes up',
    audioUnder.audioRunning && audioUnder.audioFilter && audioUnder.audioUnder > 0.95 && audioUnder.audioFreq !== null && audioUnder.audioFreq < 2000,
    `audio underwater=${audioUnder.audioUnder.toFixed(2)}, master low-pass ${audioUnder.audioFreq === null ? 'n/a' : Math.round(audioUnder.audioFreq) + ' Hz'}`);
  // Drag look works underwater; wheel zoom and stirring are off while diving.
  const look0 = await page.evaluate(() => ({ yaw: window.__riptide.dive.yaw, targetDist: window.__riptide.orbit.targetDist, deckYaw: window.__riptide.deckLook.targetYaw }));
  await page.mouse.move(720, 360);
  await page.mouse.down();
  await page.mouse.move(850, 380, { steps: 5 });
  await page.mouse.up();
  await page.mouse.wheel(0, 400);
  await frames(4);
  const look1 = await page.evaluate(() => ({ yaw: window.__riptide.dive.yaw, targetDist: window.__riptide.orbit.targetDist, deckYaw: window.__riptide.deckLook.targetYaw, stirring: document.getElementById('gl').classList.contains('stirring') }));
  check('underwater drag looks around while wheel zoom and stirring stay off', Math.abs(look1.yaw - look0.yaw) > 0.05 && look1.targetDist === look0.targetDist && look1.deckYaw === look0.deckYaw && !look1.stirring,
    `yaw ${look0.yaw.toFixed(2)} → ${look1.yaw.toFixed(2)} rad, chase zoom unchanged at ${look1.targetDist}`);
  // Rain streaks belong to the air: they fade out under the surface.
  await page.evaluate(() => window.__riptide.setWeather('rain', { announce: false }));
  await frames(8);
  const rainUnder = await wet();
  await page.evaluate(() => window.__riptide.setWeather('clear', { announce: false }));
  check('rain streaks vanish underwater while the rain continues on the surface', rainUnder.rainUnder > 0.95 && !rainUnder.rainLines && rainUnder.fog > 0.008,
    `rain underwater=${rainUnder.rainUnder.toFixed(2)}, streaks visible=${rainUnder.rainLines}, fog=${rainUnder.fog.toFixed(4)}`);
  if (SHOT_DIR) await shot('smoke-07b-underwater');
  // Back to the helm: the dive pose blends into the ship camera and the surface look returns.
  await page.keyboard.press('KeyF');
  await frames(2);
  const leaving = await wet();
  check('leaving the dive starts blending back toward the ship camera', leaving.mode === 'exiting' && leaving.weight < 1 && leaving.btn === 'false',
    `mode=${leaving.mode}, blend weight ${leaving.weight.toFixed(2)}`);
  await waitFor(() => window.__riptide.dive.mode === 'ship', 'dive blend finishing', 240000);
  await frames(4);
  const back = await wet();
  const backCam = await camState();
  check('back on the surface the scene and camera are exactly as before: no fog, no underside, spray and rain restored',
    back.mode === 'ship' && back.fog === 0 && back.uUnder === 0 && back.skyUnder === 0 && back.rainUnder === 0 && back.sprayFade === 1 && !back.snow &&
    Math.abs(back.fov - 50) < 2 && Math.abs(backCam.dTarget - backCam.dist) < 0.6,
    `fog=${back.fog}, underside=${back.uUnder}, sky=${back.skyUnder}, snow=${back.snow}, fov=${back.fov.toFixed(1)}, camera→orbit target ${backCam.dTarget.toFixed(2)} m vs zoom ${backCam.dist.toFixed(2)} m`);
  const backLens0 = await lens();
  // The sheet of water slides off the glass over a couple of seconds; SwiftShader advances sim time slowly, so wait for it.
  await waitFor(() => { const l = window.__riptide.getLens(); return l.sheet === 0 && !l.compositing; }, 'water sheet draining off the lens', 180000).catch(() => {});
  await frames(3);
  const backLens = await lens();
  check('surfacing triggers the water sheet, which drains cleanly off the glass, and returning to the helm restores open-air audio',
    backLens.triggers >= 1 && backLens.under === 0 && backLens.film === 0 && backLens.sheet === 0 && backLens.drain === 0 && backLens.compositing === false &&
    backLens.audioUnder < 0.02 && backLens.audioFreq !== null && backLens.audioFreq > 15000 && backLens.kelpUnder === 0 && backLens.active === (backLens.rays || backLens.compositing),
    `triggers=${backLens.triggers}, sheet ${backLens0.sheet.toFixed(2)} → ${backLens.sheet.toFixed(2)}, drain ${backLens0.drain.toFixed(2)} → ${backLens.drain.toFixed(2)}, compositing=${backLens.compositing}, audio under=${backLens.audioUnder.toFixed(2)} low-pass ${backLens.audioFreq === null ? 'n/a' : Math.round(backLens.audioFreq) + ' Hz'}, kelp fill ${backLens.kelpUnder}, lens active=${backLens.active}`);
  await page.fill('#sea', '1'); await page.dispatchEvent('#sea', 'input');
  await frames(4);

  // ---- 17c. Wave violence thrown between max and lowest while driving: the hull rides the
  // sea up and down smoothly and is never launched. Rogue seas is gone for good ----
  const fling = await page.evaluate(() => {
    const r = window.__riptide, s = r.ship, dt = 1 / 30, wind = r.weather.wind;
    const down = [-(Math.PI * 0.5 + 0.24), 0, 0.62, Math.PI * 0.5 - 0.24];
    const seq = [2, 0.05, 2, 0.4, 2, 0.05, 1.4, 2, 0.05, 2, 0.05, 2];
    let air = 0, maxStep = 0, maxAbs = 0, maxImp = 0, steps = 0, landings = 0;
    for (const yaw of down) {
      s.yaw = yaw; s.speed = 5; s.baseX = 0; s.baseZ = 0; s._rideInit = true; s.airborne = false; s.vy = 0; s._yawRate = 0;
      const land0 = s.landings;
      for (let k = 0; k < 240; k++) {
        r.setSea(seq[Math.floor(k / 20) % seq.length]);
        const t = 8000 + k * dt, h0 = s.heave;
        s.update(dt, t, r.state.seaState, t, { input: { throttle: 1, steer: 0 }, wind, ripple: r.ripple, spray: r.spray });
        if (k > 0) maxStep = Math.max(maxStep, Math.abs(s.heave - h0) / dt); // k = 0 sets her down on the new heading's sea level
        maxAbs = Math.max(maxAbs, Math.abs(s.heave));
        if (s.airborne) air++;
        maxImp = Math.max(maxImp, s.lastImpact);
        if (![s.heave, s.pitch, s.roll, s.vy].every(Number.isFinite)) return { bad: true };
        steps++;
      }
      landings += s.landings - land0;
    }
    r.setSea(1);
    return { air, landings, steps, maxStep: +maxStep.toFixed(2), maxAbs: +maxAbs.toFixed(1), maxImp: +maxImp.toFixed(2) };
  });
  const seaUiNow = await page.evaluate(() => ({ label: document.getElementById('sea-out').textContent, sea: window.__riptide.state.seaState,
    rogueBtn: !!document.getElementById('btn-rogue'), rogueApi: typeof window.__riptide.getRogue + '/' + typeof window.__riptide.setRogue,
    panelText: document.getElementById('panel')?.textContent ?? document.body.textContent }));
  check('throwing Wave violence between max and lowest while driving W never launches or jolts the ship',
    !fling.bad && fling.air === 0 && fling.landings === 0 && fling.maxStep < 10 && fling.maxAbs < 4.5 && fling.steps === 960,
    `${fling.steps} driving steps: airborne ${fling.air}, landing splashes ${fling.landings}, fastest vertical move ${fling.maxStep} m/s (a slip off a 3 m swell is ~7 m/s), |heave| ≤ ${fling.maxAbs} m`);
  check('slider reads its plain label again and there is no Rogue seas button, key, readout or API left',
    /Moderate/.test(seaUiNow.label) && seaUiNow.sea === 1 && !seaUiNow.rogueBtn && seaUiNow.rogueApi === 'undefined/undefined' && !/rogue/i.test(seaUiNow.panelText),
    `label "${seaUiNow.label}", slider=${seaUiNow.sea}, rogue button=${seaUiNow.rogueBtn}, rogue API=${seaUiNow.rogueApi}`);
  // The V key no longer does anything.
  const beforeV = await page.evaluate(() => ({ toast: document.getElementById('toast').textContent, sea: window.__riptide.state.seaState }));
  await page.keyboard.press('v');
  await frames(2);
  const afterV = await page.evaluate(() => ({ toast: document.getElementById('toast').textContent, sea: window.__riptide.state.seaState, sel: document.getElementById('sea').value }));
  check('V no longer toggles any rogue sea', afterV.toast === beforeV.toast && afterV.sea === beforeV.sea && afterV.sel === '1', `toast "${afterV.toast}", slider ${afterV.sel}`);
  await page.evaluate(() => window.__riptide.setWeather('clear', { announce: false }));
  await frames(4);

  // ---- 18. Touch layout: on-screen joystick is visible and drives the ship ----
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36' });
  const m = await ctx.newPage();
  const mobileErrors = [];
  m.on('pageerror', (e) => mobileErrors.push(`pageerror: ${e.message}`));
  m.on('console', (msg) => { if (msg.type() === 'error') mobileErrors.push(`console: ${msg.text()}`); });
  await m.goto(URL, { waitUntil: 'load', timeout: 60000 });
  await m.waitForFunction(() => window.__riptide && window.__riptide.ready, null, { timeout: 60000 });
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 12 ? res() : requestAnimationFrame(t)); t(); }));
  const mBoot = await m.evaluate(() => {
    const r = window.__riptide, el = document.getElementById('joystick'), base = document.getElementById('joy-base').getBoundingClientRect();
    const c = r.camera.position, tg = r.ship.orbitTargetLocal.clone().applyMatrix4(r.ship.group.matrixWorld);
    return { dist: r.orbit.dist, eyeDist: c.distanceTo(tg), joyShown: getComputedStyle(el).display !== 'none', base: { x: base.left + base.width / 2, y: base.top + base.height / 2, w: base.width }, overflowX: document.documentElement.scrollWidth - window.innerWidth };
  });
  check('mobile boots in the 3D view with the joystick on screen and no sideways overflow', mBoot.dist > 25 && mBoot.eyeDist > 20 && mBoot.joyShown && mBoot.overflowX <= 0, `orbit=${mBoot.dist.toFixed(1)}, joystick centre (${mBoot.base.x.toFixed(0)}, ${mBoot.base.y.toFixed(0)}), overflow ${mBoot.overflowX}px`);
  const mFs = await m.evaluate(() => {
    const el = document.getElementById('btn-fullscreen');
    const cs = el ? getComputedStyle(el) : null;
    return { present: !!el, shown: !!el && cs.display !== 'none' && cs.visibility !== 'hidden', text: el ? el.textContent.trim() : '', pressed: el ? el.getAttribute('aria-pressed') : null, can: typeof document.documentElement.requestFullscreen === 'function' };
  });
  check('phone layout shows a working fullscreen toggle next to Hide UI', mFs.present && mFs.shown && mFs.can && /fullscreen/i.test(mFs.text) && mFs.pressed === 'false',
    `shown=${mFs.shown} label="${mFs.text}" pressed=${mFs.pressed}`);
  if (SHOT_DIR) await m.screenshot({ path: `${SHOT_DIR}/smoke-09-mobile.png` });
  // Drag the joystick upward with pointer events (as a finger would).
  const jx = mBoot.base.x, jy = mBoot.base.y;
  const cdp = await ctx.newCDPSession(m);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: jx, y: jy, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: jx + 8, y: jy - 40, id: 1 }] });
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 4 ? res() : requestAnimationFrame(t)); t(); }));
  const jIn = await m.evaluate(() => ({ ...window.__riptide.getInputs(), transform: document.getElementById('joy-knob').style.transform, active: document.getElementById('joy-base').classList.contains('active') }));
  if (SHOT_DIR) await m.screenshot({ path: `${SHOT_DIR}/smoke-10-mobile-joystick.png` });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 4 ? res() : requestAnimationFrame(t)); t(); }));
  const jOut = await m.evaluate(() => window.__riptide.getInputs());
  check('dragging the joystick up drives forward and releasing centres it', jIn.throttle > 0.9 && jIn.steer > 0.1 && jIn.active && jOut.throttle === 0 && jOut.steer === 0,
    `throttle=${jIn.throttle.toFixed(2)} steer=${jIn.steer.toFixed(2)} knob="${jIn.transform}" → released (${jOut.throttle}, ${jOut.steer})`);
  await m.waitForFunction(() => window.__riptide.ship.speed > 1, null, { timeout: 120000 }).then(() => true).catch(() => false);
  const mSpeed = await m.evaluate(() => ({ speed: window.__riptide.ship.speed, hoist: window.__riptide.ship.sailHoist }));
  check('mobile joystick sails the ship', mSpeed.speed > 1 && mSpeed.hoist > 0.3, `speed=${mSpeed.speed.toFixed(2)} hoist=${mSpeed.hoist.toFixed(2)}`);
  // Hiding the UI on a phone clears the HUD away, but the sailing joystick stays on screen and
  // live so the ship can still be driven with nothing else showing.
  await m.evaluate(() => document.getElementById('btn-ui').click());
  const mHideWait = await m.waitForFunction(() => {
    const cs = getComputedStyle(document.querySelector('.panel'));
    return document.body.classList.contains('ui-hidden') && parseFloat(cs.opacity) < 0.05;
  }, null, { timeout: 60000, polling: 100 }).then(() => true).catch(() => false);
  const mHiddenUi = await m.evaluate(() => {
    const joy = document.getElementById('joystick'), base = document.getElementById('joy-base');
    const jcs = getComputedStyle(joy), bcs = getComputedStyle(base), r = base.getBoundingClientRect();
    return { hidden: document.body.classList.contains('ui-hidden'), joyDisplay: jcs.display, joyOpacity: +jcs.opacity, joyPointer: bcs.pointerEvents,
      joyRect: r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, label: document.getElementById('btn-ui').textContent.trim(),
      panelOpacity: +getComputedStyle(document.querySelector('.panel')).opacity };
  });
  const jh = await m.evaluate(() => { const r = document.getElementById('joy-base').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: jh.x, y: jh.y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: jh.x, y: jh.y - 40, id: 1 }] });
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 3 ? res() : requestAnimationFrame(t)); t(); }));
  const jHidden = await m.evaluate(() => ({ ...window.__riptide.getInputs(), active: document.getElementById('joy-base').classList.contains('active') }));
  if (SHOT_DIR) await m.screenshot({ path: `${SHOT_DIR}/smoke-11-mobile-ui-hidden.png` });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 2 ? res() : requestAnimationFrame(t)); t(); }));
  check('with the UI hidden on a phone the joystick stays on screen and still sails the ship',
    mHideWait && mHiddenUi.hidden && mHiddenUi.joyDisplay === 'block' && mHiddenUi.joyOpacity === 1 && mHiddenUi.joyPointer === 'auto' && mHiddenUi.joyRect && mHiddenUi.panelOpacity < 0.05 && /Show UI/i.test(mHiddenUi.label) && jHidden.throttle > 0.9 && jHidden.active,
    `hidden=${mHiddenUi.hidden}, joystick display=${mHiddenUi.joyDisplay} opacity=${mHiddenUi.joyOpacity} pointer-events=${mHiddenUi.joyPointer} on screen=${mHiddenUi.joyRect}, panel opacity=${mHiddenUi.panelOpacity}, button "${mHiddenUi.label}", drag while hidden throttle=${jHidden.throttle.toFixed(2)} active=${jHidden.active}`);
  await m.evaluate(() => document.getElementById('btn-ui').click());
  const mShownUi = await m.evaluate(() => ({ hidden: document.body.classList.contains('ui-hidden'), joyOpacity: +getComputedStyle(document.getElementById('joystick')).opacity, label: document.getElementById('btn-ui').textContent.trim() }));
  check('tapping Show UI brings the interface back on a phone with the joystick still in place', !mShownUi.hidden && mShownUi.joyOpacity === 1 && /Hide UI/i.test(mShownUi.label),
    `hidden=${mShownUi.hidden}, joystick opacity=${mShownUi.joyOpacity}, button "${mShownUi.label}"`);
  // Tapping the fullscreen toggle asks the browser for element fullscreen (or exits it).
  await m.evaluate(() => {
    window.__fsCalls = [];
    const root = document.documentElement;
    root.requestFullscreen = function () { window.__fsCalls.push('enter'); return Promise.resolve(); };
    document.exitFullscreen = function () { window.__fsCalls.push('exit'); return Promise.resolve(); };
  });
  await m.evaluate(() => document.getElementById('btn-fullscreen').click());
  await m.evaluate(() => new Promise((res) => { const s = window.__riptide.frameCount; const t = () => (window.__riptide.frameCount - s >= 2 ? res() : requestAnimationFrame(t)); t(); }));
  const mFsAfter = await m.evaluate(() => ({ calls: window.__fsCalls.slice(), pressed: document.getElementById('btn-fullscreen').getAttribute('aria-pressed') }));
  check('tapping fullscreen requests fullscreen on the page root', mFsAfter.calls.length === 1 && mFsAfter.calls[0] === 'enter', JSON.stringify(mFsAfter));
  check('mobile layout has no console errors', mobileErrors.length === 0, mobileErrors.slice(0, 3).join(' | '));
  await ctx.close();

  // ---- 19. No runtime errors at any point ----
  check('no page or console errors', consoleErrors.length === 0, consoleErrors.slice(0, 4).join(' | '));
} catch (err) {
  check('test run completed without exceptions', false, err.message);
} finally {
  await browser.close();
}

console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

/**
 * Riptide smoke test.
 * Drives the real app in headless Chrome (SwiftShader) and checks that:
 *  - the scene boots in the 3D chase view with no console or page errors
 *  - the droplet / rail / log features are gone and only Churn is left
 *  - the ship sails with WASD (sails hoist and fill, wake rings + spray appear),
 *    stops to a dead stop with sails lowered and limp, and steers
 *  - zooming all the way in reaches first person; 3D orbit drag and R recentre work
 *  - the map is open: no boundary, deep rock-free seabed, ripple window / ocean /
 *    seabed follow the ship and camera anywhere
 *  - the ship's wheel turns with the helm and sways with the wind on its own
 *  - sailing forward leaves a V-shaped wake of displaced water streaming off the stern
 *    quarters, which fades when she stops; no foam rings pop up astern while driving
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
const waitFor = (pred, label, timeout = 150000) => page.waitForFunction(pred, null, { timeout, polling: 120 }).catch(() => { throw new Error(`timed out waiting for: ${label}`); });
const shipState = () => page.evaluate(() => {
  const r = window.__riptide, s = r.ship;
  return {
    x: s.baseX, z: s.baseZ, yaw: s.yaw, speed: s.speed, steer: s.steer, hoist: s.sailHoist, fill: s.sailFill,
    driving: s.driving, heave: s.heave, pitch: s.pitch, roll: s.roll,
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
  check('sails are lowered and limp at rest', bootShip.hoist < 1e-6 && bootShip.fill < 1e-6 && Math.abs(bootShip.speed) < 1e-6, `hoist=${bootShip.hoist} fill=${bootShip.fill} speed=${bootShip.speed}`);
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

  // ---- 4. Releasing the throttle stops the ship and lowers the sails ----
  await waitFor(() => { const s = window.__riptide.ship; return Math.abs(s.speed) < 0.02 && s.sailHoist < 0.03 && s.sailFill < 0.03; }, 'ship stops and sails lower');
  await frames(25);
  const stopped = await shipState();
  check('released keys bring the ship to a dead stop', Math.abs(stopped.speed) < 0.02 && stopped.driving === false, `speed=${stopped.speed.toFixed(3)}`);
  check('stopped ship lowers the sails until they hang limp', stopped.hoist < 0.02 && stopped.fill < 0.02, `hoist=${stopped.hoist.toFixed(3)} fill=${stopped.fill.toFixed(3)}`);
  const wakeStopped = await page.evaluate(() => window.__riptide.ocean.uniforms.uWake.value.z);
  check('the V wake fades away once the ship stops', wakeStopped < 0.08, `wake strength ${wakeStopped.toFixed(3)}`);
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
  await waitFor(() => window.__riptide.ship.sailHoist < 0.03 && Math.abs(window.__riptide.ship.speed) < 0.02, 'ship stops after joystick release');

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

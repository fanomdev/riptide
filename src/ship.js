/**
 * A fully procedural sailing ship that rides the shared wave field.
 * The hull, deck, fittings, masts, rigging, flag and cloth sails are generated
 * at runtime. Sails hoist and fill while the ship is driven and slide down into
 * gathered, limp bundles when it comes to rest.
 */
import * as THREE from 'three';
import { ambientHeight, BASE_WIND_ANGLE, seaAmplitude } from './waves.js';
import { clamp, damp, rng } from './math.js';

const START_X = -8.4;
const START_Z = -11.2;
const START_YAW = 0.62;
const MAX_FORWARD = 7.0;
const MAX_REVERSE = -2.9;
const ACCEL_FORWARD = 2.9;
const ACCEL_REVERSE = 2.1;
const BRAKE = 2.35;
const TURN_RATE = 0.62;
const WIND_VECTOR = new THREE.Vector2(Math.cos(BASE_WIND_ANGLE), Math.sin(BASE_WIND_ANGLE));
const UP = new THREE.Vector3(0, 1, 0);

function texture(size, draw, rx = 1, ry = 1) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  return t;
}

function hullTexture() {
  return texture(512, (ctx, s) => {
    const r = rng(512);
    // Strakes run the length of the hull (canvas x = along the ship, y = keel to sheer).
    ctx.fillStyle = '#5b3b22'; ctx.fillRect(0, 0, s, s);
    const plankH = 22;
    for (let y = 0; y < s; y += plankH) {
      const shade = 0.8 + r() * 0.34;
      const c = new THREE.Color('#6f4a2a').multiplyScalar(shade);
      ctx.fillStyle = `#${c.getHexString()}`; ctx.fillRect(0, y, s, plankH - 2);
      ctx.fillStyle = 'rgba(22,12,6,0.8)'; ctx.fillRect(0, y + plankH - 2, s, 2);
      // Butt joints, treenails and grain along each strake.
      const butt = Math.floor(r() * s);
      ctx.fillStyle = 'rgba(22,12,6,0.5)'; ctx.fillRect(butt, y, 2, plankH - 2);
      ctx.fillRect((butt + s * 0.52) % s, y, 2, plankH - 2);
      ctx.fillStyle = 'rgba(24,13,7,0.6)';
      for (let k = 0; k < 6; k++) { const nx = (butt + 20 + k * 82) % s; ctx.beginPath(); ctx.arc(nx, y + plankH * 0.5, 1.6, 0, Math.PI * 2); ctx.fill(); }
      for (let k = 0; k < 9; k++) {
        const x = r() * s, len = 30 + r() * 150;
        ctx.strokeStyle = `rgba(28,14,7,${0.08 + r() * 0.18})`; ctx.lineWidth = 0.7 + r() * 1.0;
        ctx.beginPath(); ctx.moveTo(x, y + 4 + r() * (plankH - 9)); ctx.lineTo(x + len, y + 4 + r() * (plankH - 9)); ctx.stroke();
      }
    }
    // Waterline (f = -0.175 sits at about 300 px; canvas top is the sheer).
    const wl = 300;
    // Faded ochre paint on the gun strake.
    const ochre = ctx.createLinearGradient(0, 156, 0, wl - 16);
    ochre.addColorStop(0, 'rgba(186,120,42,0.74)');
    ochre.addColorStop(1, 'rgba(158,96,34,0.58)');
    ctx.fillStyle = ochre; ctx.fillRect(0, 156, s, wl - 16 - 156);
    // Tarred wales: dark bands with a lit lower edge.
    for (const [y, h] of [[44, 18], [132, 24], [262, 12]]) {
      ctx.fillStyle = '#1b100a'; ctx.fillRect(0, y, s, h);
      ctx.fillStyle = 'rgba(196,146,64,0.42)'; ctx.fillRect(0, y + h, s, 2);
      ctx.fillStyle = 'rgba(8,5,3,0.5)'; ctx.fillRect(0, y - 2, s, 2);
    }
    // Dark sheer strake along the top with a thin gold moulding.
    ctx.fillStyle = '#23160e'; ctx.fillRect(0, 0, s, 44);
    ctx.fillStyle = 'rgba(214,166,78,0.8)'; ctx.fillRect(0, 40, s, 4);
    // Cream boot-top above the waterline, then the tarred, copper-sheathed bottom.
    ctx.fillStyle = 'rgba(224,200,146,0.86)'; ctx.fillRect(0, wl - 13, s, 9);
    ctx.fillStyle = 'rgba(28,17,10,0.85)'; ctx.fillRect(0, wl - 16, s, 3);
    const bottom = ctx.createLinearGradient(0, wl, 0, s);
    bottom.addColorStop(0, 'rgba(92,52,28,0.92)');
    bottom.addColorStop(0.4, 'rgba(64,36,20,0.96)');
    bottom.addColorStop(1, 'rgba(26,15,9,0.98)');
    ctx.fillStyle = bottom; ctx.fillRect(0, wl, s, s - wl);
    // Copper plate seams on the bottom.
    ctx.fillStyle = 'rgba(168,108,62,0.16)';
    for (let y = wl + 8; y < s; y += 20) ctx.fillRect(0, y, s, 1.5);
    for (let y = wl + 4, k = 0; y < s; y += 20, k++) for (let x = (k % 2) * 40; x < s; x += 80) ctx.fillRect(x, y, 1.5, 20);
    // Weathering: salt and sun bleaching over everything.
    for (let i = 0; i < 22; i++) {
      const x = r() * s, y = r() * s, rad = 22 + r() * 52;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, r() > 0.5 ? 'rgba(214,180,132,0.055)' : 'rgba(20,12,7,0.085)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      // Stretched along the strakes so the bleaching reads as grain, not round blotches.
      ctx.save(); ctx.translate(x, y); ctx.scale(2.3, 0.8);
      ctx.fillStyle = g; ctx.fillRect(-rad, -rad, rad * 2, rad * 2);
      ctx.restore();
    }
  }, 2, 1);
}

function deckTexture() {
  return texture(256, (ctx, s) => {
    const r = rng(81);
    ctx.fillStyle = '#a1784b'; ctx.fillRect(0, 0, s, s);
    for (let x = 0; x < s; x += 21) {
      const c = new THREE.Color('#a1784b').multiplyScalar(0.78 + r() * 0.34);
      ctx.fillStyle = `#${c.getHexString()}`; ctx.fillRect(x, 0, 19, s);
      ctx.fillStyle = '#3a2413'; ctx.fillRect(x + 19, 0, 2, s);
      const butt = Math.floor(r() * s);
      ctx.fillStyle = 'rgba(40,24,11,0.5)'; ctx.fillRect(x, butt, 19, 2);
      for (let k = 0; k < 12; k++) {
        ctx.fillStyle = `rgba(52,30,14,${0.12 + r() * 0.2})`;
        ctx.fillRect(x + 2 + r() * 15, r() * s, 1.1, 14 + r() * 46);
      }
      for (let k = 0; k < 3; k++) {
        ctx.fillStyle = 'rgba(34,20,10,0.55)';
        ctx.fillRect(x + 3, (butt + 14 + k * 66) % s, 2.2, 2.2);
        ctx.fillRect(x + 14, (butt + 40 + k * 66) % s, 2.2, 2.2);
      }
    }
  }, 2, 5);
}

function sailTexture(emblem = false) {
  return texture(512, (ctx, s) => {
    const r = rng(emblem ? 117 : 917);
    const grd = ctx.createLinearGradient(0, 0, s, s);
    grd.addColorStop(0, '#f0e6cf'); grd.addColorStop(0.52, '#dccdac'); grd.addColorStop(1, '#c3b08c');
    ctx.fillStyle = grd; ctx.fillRect(0, 0, s, s);
    // Cloth panels sewn vertically.
    for (let x = 0; x < s; x += 73) {
      ctx.fillStyle = 'rgba(92,68,42,0.36)'; ctx.fillRect(x, 0, 2, s);
      ctx.fillStyle = 'rgba(255,246,222,0.16)'; ctx.fillRect(x + 2, 0, 7, s);
      ctx.fillStyle = 'rgba(86,62,38,0.1)'; ctx.fillRect(x + 9, 0, 1, s);
    }
    // Horizontal reef bands with reef points.
    for (const y of [118, 214, 392]) {
      ctx.strokeStyle = 'rgba(92,66,40,0.34)'; ctx.setLineDash([8, 5]); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(s, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(72,50,30,0.5)';
      for (let x = 26; x < s; x += 47) { ctx.fillRect(x, y - 4, 2, 8); }
    }
    if (emblem) {
      // Faded sailmaker's tide crest on the main course.
      ctx.save();
      ctx.translate(s * 0.5, s * 0.54);
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = '#235b66'; ctx.lineWidth = 10;
      ctx.beginPath(); ctx.arc(0, 0, 112, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, 92, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = '#a7752c'; ctx.lineWidth = 12; ctx.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const y = 34 - i * 30, w = 62 - i * 10;
        ctx.beginPath(); ctx.moveTo(-w, y); ctx.quadraticCurveTo(-w * 0.5, y - 24, 0, y); ctx.quadraticCurveTo(w * 0.5, y + 24, w, y); ctx.stroke();
      }
      ctx.fillStyle = '#235b66';
      ctx.beginPath(); ctx.moveTo(0, -78); ctx.lineTo(11, -52); ctx.lineTo(0, -40); ctx.lineTo(-11, -52); ctx.closePath(); ctx.fill();
      ctx.restore();
      // Break the paint up with wear.
      for (let i = 0; i < 20; i++) {
        ctx.fillStyle = `rgba(214,196,162,${0.12 + r() * 0.14})`;
        ctx.fillRect(s * 0.24 + r() * s * 0.52, s * 0.2 + r() * s * 0.6, 10 + r() * 26, 4 + r() * 10);
      }
    }
    // Weathered patches and soft folds.
    for (let i = 0; i < 26; i++) {
      const x = r() * s, y = r() * s, rad = 20 + r() * 78;
      const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      const dark = r() > 0.46;
      g.addColorStop(0, dark ? 'rgba(74,52,28,0.20)' : 'rgba(255,240,208,0.16)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // Reinforced head and foot bands and corner patches.
    ctx.fillStyle = 'rgba(88,64,40,0.2)'; ctx.fillRect(0, 0, s, 24); ctx.fillRect(0, s - 24, s, 24);
    ctx.fillStyle = 'rgba(96,68,40,0.42)';
    ctx.fillRect(0, 0, 46, 44); ctx.fillRect(s - 46, 0, 46, 44); ctx.fillRect(0, s - 44, 46, 44); ctx.fillRect(s - 46, s - 44, 46, 44);
    ctx.strokeStyle = 'rgba(86,60,36,0.55)'; ctx.lineWidth = 7; ctx.strokeRect(4, 4, s - 8, s - 8);
    ctx.fillStyle = 'rgba(50,32,18,0.62)';
    for (let x = 24; x < s; x += 48) for (let y = 24; y < s; y += 72) { ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill(); }
  });
}

function flagTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#0b0d10'; x.fillRect(0, 0, 256, 160);
  x.fillStyle = '#ece8dd';
  // Stylised skull.
  x.beginPath(); x.ellipse(122, 66, 31, 34, 0, 0, Math.PI * 2); x.fill();
  x.fillRect(108, 88, 28, 24);
  x.fillStyle = '#0b0d10';
  x.beginPath(); x.ellipse(110, 64, 8, 10, 0, 0, Math.PI * 2); x.fill();
  x.beginPath(); x.ellipse(134, 64, 8, 10, 0, 0, Math.PI * 2); x.fill();
  x.beginPath(); x.moveTo(122, 72); x.lineTo(116, 84); x.lineTo(128, 84); x.closePath(); x.fill();
  x.fillStyle = '#ece8dd';
  for (const [y0, x0, x1] of [[96, 105, 117], [98, 120, 132], [100, 127, 137]]) { x.fillRect(x0, y0, 3, 22); }
  x.strokeStyle = '#ece8dd'; x.lineWidth = 13; x.lineCap = 'round';
  x.beginPath(); x.moveTo(66, 118); x.lineTo(170, 144); x.stroke();
  x.beginPath(); x.moveTo(170, 118); x.lineTo(66, 144); x.stroke();
  // Frayed fly edge.
  x.fillStyle = 'rgba(0,0,0,0.35)';
  for (let y = 0; y < 160; y += 10) { x.beginPath(); x.moveTo(256, y); x.lineTo(244 - (y % 3) * 3, y + 5); x.lineTo(256, y + 10); x.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Ship {
  constructor(scene, ocean) {
    this.ocean = ocean;
    this.baseX = START_X;
    this.baseZ = START_Z;
    this.yaw = START_YAW;
    this.heave = 0;
    this.pitch = 0;
    this.roll = 0;

    // Sailing state (updated in update() from the driver inputs).
    this.speed = 0;
    this.throttle = 0;
    this.steer = 0;
    this.wind = 0.35;
    this.driving = false;
    this.sailHoist = 0;
    this.sailFill = 0;
    this._brace = 0;
    this._wakeClock = 0;
    this.wakeStrength = 0;
    this._yawRate = 0;
    this._sprayClock = 0;
    this._crestClock = 0;
    this._splashClock = 0;
    this._foamClock = 0;
    this.splashCount = 0;
    this._prevClear = null;
    // Riding and flying off big swells.
    this.vy = 0;
    this.airborne = false;
    this.airTime = 0;
    this.lastAirTime = 0;
    this.lastImpact = 0;
    this.landings = 0;
    this._rideInit = true;
    this.wheelAngle = 0;
    this.wheelSway = 0;
    this.wheelLean = 0;

    this.rootYaw = START_YAW;
    this.roofY = 2.54;
    // First-person eye on the main deck, just abaft of the main mast, facing the bow (local -z).
    this.eyeLocal = new THREE.Vector3(0.55, 3.03, -0.75);
    this.orbitTargetLocal = new THREE.Vector3(0, 2.65, -0.55);

    const group = new THREE.Group();
    group.position.set(this.baseX, 0.2, this.baseZ);
    group.rotation.order = 'YXZ';
    group.rotation.y = this.yaw;
    this.group = group;
    scene.add(group);

    // ---- Materials ----
    const hullMat = new THREE.MeshStandardMaterial({ map: hullTexture(), roughness: 0.82, side: THREE.DoubleSide });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xc8973e, roughness: 0.42, metalness: 0.55 });
    const darkWood = new THREE.MeshStandardMaterial({ color: 0x352216, roughness: 0.9 });
    const waleMat = new THREE.MeshStandardMaterial({ color: 0x2c1b11, roughness: 0.86 });
    const deckMat = new THREE.MeshStandardMaterial({ map: deckTexture(), roughness: 0.88 });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x6f4a29, roughness: 0.78 });
    const ironMat = new THREE.MeshStandardMaterial({ color: 0x27282d, roughness: 0.48, metalness: 0.62 });
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.95 });
    const ropeLineMat = new THREE.LineBasicMaterial({ color: 0x241a12, transparent: true, opacity: 0.85 });
    const glowMat = new THREE.MeshStandardMaterial({ color: 0xffc66a, emissive: 0xff9636, emissiveIntensity: 1.35, roughness: 0.45 });
    // Sunlit canvas glows; even in shade the cloth keeps a warm cream lift instead of
    // going grey-green, so the sails read bright from every heading.
    const sailMat = new THREE.MeshStandardMaterial({ map: sailTexture(false), roughness: 0.93, side: THREE.DoubleSide, color: 0xfbf6ea, emissive: 0x6b5533, emissiveIntensity: 0.42 });
    const mainSailMat = new THREE.MeshStandardMaterial({ map: sailTexture(true), roughness: 0.93, side: THREE.DoubleSide, color: 0xfbf6ea, emissive: 0x6b5533, emissiveIntensity: 0.42 });
    // Kept so the night cycle can brighten the glass and dim the sails' day-time lift.
    this.glowMat = glowMat;
    this.sailMat = sailMat;
    this.mainSailMat = mainSailMat;
    this._night = -1;

    const addMesh = (geo, mat, x = 0, y = 0, z = 0, parent = group) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m;
    };
    const addCylinder = (x0, y0, z0, x1, y1, z1, r0, r1, mat, seg = 10, parent = group) => {
      const a = new THREE.Vector3(x0, y0, z0), b = new THREE.Vector3(x1, y1, z1);
      const len = a.distanceTo(b);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, len, seg), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
      parent.add(m); return m;
    };
    const addBox = (w, h, d, mat, x, y, z, parent = group) => addMesh(new THREE.BoxGeometry(w, h, d), mat, x, y, z, parent);

    // ---- Hull: lofted station sections from stern (+z) to bow (-z) ----
    const stations = 34, sternZ = 5.6, bowZ = -7.2;
    const sec = [];
    for (let i = 0; i <= stations; i++) {
      const t = i / stations;
      const z = sternZ + (bowZ - sternZ) * t;
      const bowTaper = Math.pow(Math.max(0, 1 - Math.pow(t, 2.4)), 0.58);
      const w = 0.16 + 1.62 * bowTaper * (0.84 + 0.16 * Math.sin(Math.PI * Math.min(1, t * 1.35 + 0.05)));
      const deck = 1.02 + 0.30 * Math.sin(Math.PI * t) + 0.40 * Math.pow(t, 3.1) + 0.10 * Math.pow(1 - t, 4);
      const top = deck + 0.42;
      const draft = (1.24 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.14 + t * 0.78)), 0.55) + 0.08) * (1 - 0.5 * Math.pow(t, 4));
      sec.push({ z, w, deck, top, draft, t });
    }
    this._sec = sec; this._sternZ = sternZ; this._bowZ = bowZ;
    const secAtZ = (z) => {
      const f = clamp((sternZ - z) / (sternZ - bowZ), 0, 1) * stations;
      const i = Math.min(stations - 1, Math.floor(f)), k = f - i;
      const a = sec[i], b = sec[i + 1];
      return { w: a.w + (b.w - a.w) * k, deck: a.deck + (b.deck - a.deck) * k, top: a.top + (b.top - a.top) * k, draft: a.draft + (b.draft - a.draft) * k };
    };
    const deckAt = (z) => secAtZ(z).deck;

    // Hull cross-section: x factor of local beam, f in [-1 keel, +1 sheer].
    const profile = [
      [-0.94, 1.0], [-0.985, 0.72], [-1.0, 0.42], [-1.0, 0.15],
      [-0.95, -0.18], [-0.8, -0.52], [-0.48, -0.82], [0, -1.0],
      [0.48, -0.82], [0.8, -0.52], [0.95, -0.18], [1.0, 0.15],
      [1.0, 0.42], [0.985, 0.72], [0.94, 1.0],
    ];
    const cols = profile.length;
    const hullPos = [], hullUv = [], hullIdx = [];
    // f = -1 is the keel (-draft below the waterline), f = +1 is the top of the bulwark.
    const hullPoint = (s, f) => -s.draft + (s.top + s.draft) * ((f + 1) * 0.5);
    for (let i = 0; i <= stations; i++) {
      const s = sec[i];
      for (let j = 0; j < cols; j++) {
        const [xf, f] = profile[j];
        hullPos.push(xf * s.w, hullPoint(s, f), s.z);
        hullUv.push((s.z - bowZ) / (sternZ - bowZ) * 2.0, (f + 1) * 0.5);
      }
    }
    for (let i = 0; i < stations; i++) for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
      hullIdx.push(a, c, b, b, c, d);
    }
    const hullGeo = new THREE.BufferGeometry();
    hullGeo.setAttribute('position', new THREE.Float32BufferAttribute(hullPos, 3));
    hullGeo.setAttribute('uv', new THREE.Float32BufferAttribute(hullUv, 2));
    hullGeo.setIndex(hullIdx);
    hullGeo.computeVertexNormals();
    group.add(new THREE.Mesh(hullGeo, hullMat));

    // Deck surface following the sheer line.
    const deckGeo = new THREE.BufferGeometry();
    const dp = [], du = [], di = [];
    const dxs = [-1, -0.65, 0, 0.65, 1];
    for (let i = 0; i <= stations; i++) {
      const s = sec[i];
      for (let j = 0; j < dxs.length; j++) {
        dp.push(dxs[j] * s.w * 0.94, s.deck, s.z);
        du.push((dxs[j] + 1) * 0.5 * 2, (s.z - bowZ) / (sternZ - bowZ) * 5);
      }
    }
    for (let i = 0; i < stations; i++) for (let j = 0; j < 4; j++) {
      const a = i * 5 + j, b = a + 1, c = a + 5, d = c + 1;
      di.push(a, b, c, b, d, c);
    }
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3));
    deckGeo.setAttribute('uv', new THREE.Float32BufferAttribute(du, 2));
    deckGeo.setIndex(di); deckGeo.computeVertexNormals();
    group.add(new THREE.Mesh(deckGeo, deckMat));

    // Keel, stem post and gilded bow scroll.
    {
      const keelPts = [];
      for (let i = 0; i <= 16; i++) {
        const s = sec[Math.round((i / 16) * stations)];
        keelPts.push(new THREE.Vector3(0, -s.draft - 0.07, s.z));
      }
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(keelPts), 36, 0.085, 6, false), darkWood));
      const stem = [
        new THREE.Vector3(0, -sec[stations].draft - 0.05, bowZ + 0.05),
        new THREE.Vector3(0, 0.55, bowZ - 0.22),
        new THREE.Vector3(0, 1.45, bowZ - 0.36),
        new THREE.Vector3(0, sec[stations].top + 0.38, bowZ - 0.52),
      ];
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stem), 22, 0.11, 7, false), waleMat));
      const scroll = addMesh(new THREE.TorusGeometry(0.24, 0.06, 8, 22, Math.PI * 1.55), goldMat, 0, sec[stations].top + 0.34, bowZ - 0.62);
      scroll.rotation.set(0.35, Math.PI / 2, -0.4);
      addMesh(new THREE.SphereGeometry(0.095, 10, 8), goldMat, 0, sec[stations].top + 0.52, bowZ - 0.78);
      addCylinder(0, sec[stations].top + 0.42, bowZ - 0.5, 0, sec[stations].top + 0.75, bowZ - 1.15, 0.055, 0.02, goldMat, 8);
    }

    // Carved gilded figurehead leaning out over the stem, under the bow chasers.
    {
      const figMat = new THREE.MeshStandardMaterial({ color: 0xd6a247, roughness: 0.48, metalness: 0.4 });
      const fig = new THREE.Group();
      fig.position.set(0, 1.02, bowZ - 0.16);
      fig.rotation.x = -0.44; // angled forward along the stem
      fig.name = 'figurehead';
      group.add(fig);
      const torso = addMesh(new THREE.CylinderGeometry(0.125, 0.2, 0.62, 10), figMat, 0, 0.3, 0, fig); torso.scale.z = 0.72;
      const chest = addMesh(new THREE.SphereGeometry(0.16, 10, 8), figMat, 0, 0.58, 0.02, fig); chest.scale.set(1.25, 0.8, 0.7);
      const head = addMesh(new THREE.SphereGeometry(0.11, 10, 8), figMat, 0, 0.84, 0.04, fig);
      const hair = addMesh(new THREE.ConeGeometry(0.1, 0.2, 8), hullMat, 0, 0.96, -0.01, fig); hair.rotation.x = 0.2;
      addCylinder(-0.15, 0.56, 0, -0.34, 0.76, -0.12, 0.055, 0.045, figMat, 8, fig);
      addCylinder(0.15, 0.56, 0, 0.36, 0.74, -0.16, 0.055, 0.045, figMat, 8, fig);
      addCylinder(0.36, 0.74, -0.16, 0.42, 1.06, -0.3, 0.035, 0.028, figMat, 7, fig);
      addMesh(new THREE.SphereGeometry(0.05, 8, 6), goldMat, 0.42, 1.08, -0.31, fig);
      const tail = addMesh(new THREE.TorusGeometry(0.17, 0.05, 7, 14, Math.PI * 1.25), figMat, 0, 0.04, 0.07, fig);
      tail.rotation.set(0.2, 0.3, 1.4);
    }

    // Stern transom panel with painted trim and lower gallery windows.
    {
      addBox(2.84, 2.3, 0.16, waleMat, 0, 0.36, sternZ + 0.01);
      addBox(2.94, 0.11, 0.22, goldMat, 0, 1.42, sternZ + 0.03);
      addBox(2.6, 0.08, 0.2, goldMat, 0, -0.62, sternZ + 0.03);
      addBox(2.6, 0.06, 0.2, goldMat, 0, 0.58, sternZ + 0.03);
      for (const x of [-0.78, 0, 0.78]) {
        addBox(0.44, 0.42, 0.06, glowMat, x, 0.98, sternZ + 0.1);
        addBox(0.5, 0.46, 0.04, darkWood, x, 0.98, sternZ + 0.08);
      }
    }

      // Carved gold pilasters, brackets and a centre cartouche on the transom.
      for (const sx of [-1, 1]) {
        addBox(0.13, 2.02, 0.1, goldMat, sx * 1.335, 0.36, sternZ + 0.1);
        addMesh(new THREE.SphereGeometry(0.07, 8, 6), goldMat, sx * 1.335, 1.42, sternZ + 0.12);
        addMesh(new THREE.SphereGeometry(0.07, 8, 6), goldMat, sx * 1.335, -0.7, sternZ + 0.12);
      }
      for (let k = -2; k <= 2; k++) addBox(0.16, 0.12, 0.09, goldMat, k * 0.5, 1.3, sternZ + 0.09);
      const cartouche = addMesh(new THREE.TorusGeometry(0.22, 0.042, 7, 18), goldMat, 0, 0.0, sternZ + 0.1);
      cartouche.scale.set(1.3, 0.72, 1);
      addBox(0.5, 0.09, 0.05, goldMat, 0, 0.0, sternZ + 0.09);

    // Quarter galleries: glazed bays with little cornices on both quarters.
    for (const side of [-1, 1]) {
      const sw = sec[0].w;
      const gal = new THREE.Group();
      gal.position.set(side * sw * 0.97, 1.0, 5.2);
      group.add(gal);
      addBox(0.5, 0.88, 0.92, hullMat, side * 0.14, 0, 0, gal);
      addBox(0.58, 0.075, 1.02, goldMat, side * 0.14, 0.47, 0, gal);
      addBox(0.56, 0.06, 0.98, goldMat, side * 0.14, -0.35, 0, gal);
      addBox(0.5, 0.07, 0.08, goldMat, side * 0.14, 0.06, 0, gal);
      for (const zz of [-0.3, 0.0, 0.3]) {
        addBox(0.05, 0.44, 0.21, glowMat, side * 0.4, 0.06, zz, gal);
        addBox(0.06, 0.5, 0.055, darkWood, side * 0.41, 0.06, zz + 0.12, gal);
      }
      addBox(0.2, 0.44, 0.05, glowMat, side * 0.14, 0.06, 0.47, gal);
      addBox(0.055, 0.5, 0.06, darkWood, side * 0.14, 0.06, 0.48, gal);
      // Carved brackets carrying the bay and a finial on the cornice.
      for (const zz of [4.92, 5.5]) {
        addCylinder(side * (sw + 0.34), 0.56, zz, side * (sw - 0.02), 0.3, zz, 0.045, 0.03, goldMat, 7);
      }
      addMesh(new THREE.SphereGeometry(0.06, 8, 6), goldMat, side * (sw * 0.97 + 0.14), 0.56, 5.68);
    }

    // Rails, wales and sheer trim along both sides.
    for (const side of [-1, 1]) {
      const topPts = [], walePts = [], bandPts = [];
      for (const s of sec) {
        topPts.push(new THREE.Vector3(side * s.w * 0.94, s.top + 0.035, s.z));
        walePts.push(new THREE.Vector3(side * s.w * 1.005, hullPoint(s, 0.34), s.z));
        bandPts.push(new THREE.Vector3(side * s.w * 0.962, s.top - 0.11, s.z));
      }
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(topPts), 64, 0.055, 7, false), goldMat));
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(walePts), 64, 0.072, 7, false), waleMat));
      group.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bandPts), 64, 0.026, 6, false), goldMat));
    }

    // Gun ports with lids and cannon muzzles.
    for (const side of [-1, 1]) for (let k = 0; k < 5; k++) {
      const t = 0.255 + k * 0.105;
      const s = sec[Math.round(t * stations)];
      const x = side * s.w;
      addBox(0.06, 0.38, 0.48, darkWood, side * (x + 0.015), 0.62, s.z);
      addBox(0.035, 0.44, 0.54, goldMat, side * (x - 0.005), 0.62, s.z);
      addBox(0.05, 0.36, 0.46, waleMat, side * (x + 0.04), 0.62, s.z);
      const lid = addBox(0.055, 0.36, 0.44, goldMat, side * (x + 0.075), 0.9, s.z);
      lid.rotation.z = -side * 0.95;
      const muzzle = addMesh(new THREE.CylinderGeometry(0.075, 0.1, 0.42, 10), ironMat, side * (x + 0.14), 0.62, s.z);
      muzzle.rotation.z = Math.PI / 2;
    }

    // ---- Channels, deadeyes and chainplates where the shrouds meet the hull ----
    for (const side of [-1, 1]) {
      for (const mz of [-2.15, 0.25]) {
        const cs = secAtZ(mz);
        addBox(0.26, 0.07, 1.5, darkWood, side * (cs.w + 0.09), cs.top - 0.02, mz);
        for (const dz of [-0.48, 0, 0.48]) {
          const ex = side * (cs.w + 0.17);
          const eye = addMesh(new THREE.CylinderGeometry(0.05, 0.055, 0.07, 8), waleMat, ex, cs.top + 0.2, mz + dz);
          addMesh(new THREE.CylinderGeometry(0.022, 0.022, 0.2, 5), ironMat, ex, cs.top + 0.09, mz + dz);
          addBox(0.03, 0.46, 0.055, ironMat, ex, cs.top - 0.2, mz + dz);
        }
      }
      // Mizzen channels ride on the cabin roof edge.
      addBox(0.22, 0.06, 1.2, darkWood, side * 1.15, this.roofY + 0.03, 4.82);
      for (const dz of [-0.42, 0, 0.42]) {
        addMesh(new THREE.CylinderGeometry(0.045, 0.05, 0.06, 8), waleMat, side * 1.21, this.roofY + 0.22, 4.82 + dz);
        addBox(0.03, 0.4, 0.05, ironMat, side * 1.19, this.roofY - 0.12, 4.82 + dz);
      }
    }

    // ---- Bower anchors hanging at the bow from the catheads ----
    for (const side of [-1, 1]) {
      const sA = secAtZ(-5.15);
      const anchor = new THREE.Group();
      anchor.position.set(side * (sA.w + 0.13), sA.top - 0.36, -5.15);
      anchor.rotation.set(0.12, side * 0.2, side * -0.12);
      anchor.name = 'anchor';
      group.add(anchor);
      addCylinder(0, -0.5, 0, 0, 0.52, 0, 0.045, 0.036, ironMat, 8, anchor);
      addCylinder(-0.3, 0.38, 0, 0.3, 0.38, 0, 0.036, 0.036, darkWood, 7, anchor);
      addMesh(new THREE.TorusGeometry(0.09, 0.026, 6, 12), ironMat, 0, 0.63, 0, anchor);
      const arms = addMesh(new THREE.TorusGeometry(0.27, 0.045, 7, 14, Math.PI), ironMat, 0, -0.5, 0, anchor);
      arms.rotation.z = Math.PI;
      for (const sg of [-1, 1]) {
        const fluke = addMesh(new THREE.ConeGeometry(0.11, 0.24, 4), ironMat, sg * 0.27, -0.38, 0, anchor);
        fluke.rotation.z = sg * -0.45;
        fluke.scale.z = 0.42;
      }
      // Cathead davit and the short rope holding the ring.
      addBox(0.1, 0.1, 0.52, darkWood, side * (sA.w + 0.02), sA.top + 0.05, -5.15);
      addCylinder(side * (sA.w + 0.14), sA.top + 0.08, -5.15, side * (sA.w + 0.14), sA.top - 0.2, -5.15, 0.022, 0.022, ropeMat, 6);
    }

    // ---- Quarterdeck cabin ("castle"), roof, balustrade and stairs ----
    {
      const cabinW = 2.06, cabinBottom = 1.14, cabinTop = this.roofY - 0.055;
      const cabinH = cabinTop - cabinBottom, cabinCz = 3.97;
      addBox(cabinW, cabinH, 2.55, hullMat, 0, (cabinBottom + cabinTop) * 0.5, cabinCz);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        addBox(0.11, cabinH + 0.02, 0.11, waleMat, sx * (cabinW * 0.5 - 0.02), (cabinBottom + cabinTop) * 0.5, cabinCz + sz * 1.235);
      }
      addBox(cabinW + 0.07, 0.075, 0.11, goldMat, 0, 1.44, cabinCz + 1.3);
      addBox(cabinW + 0.07, 0.075, 0.11, goldMat, 0, 2.36, cabinCz + 1.3);
      addBox(cabinW + 0.07, 0.075, 0.11, goldMat, 0, 2.36, cabinCz - 1.3);
      // Roof slab.
      addBox(2.3, 0.12, 2.74, deckMat, 0, this.roofY - 0.06, cabinCz);
      addBox(2.36, 0.07, 0.12, darkWood, 0, this.roofY - 0.02, cabinCz + 1.34);
      addBox(2.36, 0.07, 0.12, darkWood, 0, this.roofY - 0.02, cabinCz - 1.34);
      for (const sx of [-1, 1]) addBox(0.12, 0.07, 2.78, darkWood, sx * 1.12, this.roofY - 0.02, cabinCz);
      const yWin = 1.95;
      for (const x of [-0.62, 0, 0.62]) {
        addBox(0.34, 0.44, 0.06, glowMat, x, yWin, cabinCz + 1.3);
        addBox(0.4, 0.5, 0.035, darkWood, x, yWin, cabinCz + 1.275);
        addBox(0.32, 0.42, 0.06, glowMat, x, yWin, cabinCz - 1.3);
        addBox(0.38, 0.48, 0.035, darkWood, x, yWin, cabinCz - 1.275);
      }
      for (const side of [-1, 1]) for (const z of [3.42, 4.5]) {
        addBox(0.06, 0.42, 0.34, glowMat, side * 1.035, yWin, z);
        addBox(0.035, 0.48, 0.4, darkWood, side * 1.015, yWin, z);
      }

      // Turned balustrade around roof sides and stern.
      const postGeo = new THREE.CylinderGeometry(0.028, 0.034, 0.56, 7);
      const capGeo = new THREE.SphereGeometry(0.045, 8, 6);
      for (const side of [-1, 1]) {
        for (let z = 2.86; z <= 5.16; z += 0.33) {
          addMesh(postGeo, darkWood, side * 1.085, this.roofY + 0.28, z);
          addMesh(capGeo, goldMat, side * 1.085, this.roofY + 0.59, z);
        }
        addBox(0.075, 0.065, 2.52, darkWood, side * 1.085, this.roofY + 0.58, 4.0);
      }
      for (let x = -0.77; x <= 0.78; x += 0.31) {
        addMesh(postGeo, darkWood, x, this.roofY + 0.28, 5.17);
        addMesh(capGeo, goldMat, x, this.roofY + 0.59, 5.17);
      }
      addBox(2.28, 0.065, 0.075, darkWood, 0, this.roofY + 0.58, 5.17);

      // Companion ladders from the main deck up to the quarterdeck, both sides.
      for (const side of [-1, 1]) {
        const sx = side * 0.74;
        for (let i = 0; i < 6; i++) {
          const z = 1.66 + i * 0.2;
          const y = deckAt(z) + 0.07 + i * 0.2;
          addBox(0.43, 0.055, 0.2, deckMat, sx, y, z);
          addBox(0.45, 0.035, 0.035, darkWood, sx, y - 0.04, z + 0.09);
        }
        addCylinder(sx + side * 0.23, deckAt(1.6) + 0.72, 1.6, sx + side * 0.23, this.roofY + 0.68, 2.62, 0.026, 0.026, goldMat, 6);
        addCylinder(sx + side * 0.23, deckAt(1.6), 1.6, sx + side * 0.23, deckAt(1.6) + 0.7, 1.6, 0.03, 0.03, darkWood, 6);
        addCylinder(sx + side * 0.23, this.roofY + 0.12, 2.62, sx + side * 0.23, this.roofY + 0.7, 2.62, 0.03, 0.03, darkWood, 6);
      }
    }

    // ---- Forecastle ----
    {
      const fz = -5.55, fy = 1.95;
      addBox(1.12, 0.58, 1.38, hullMat, 0, fy - 0.29, fz);
      addBox(1.3, 0.1, 1.56, deckMat, 0, fy, fz);
      addBox(1.36, 0.07, 0.1, goldMat, 0, fy + 0.03, fz - 0.78);
      for (const side of [-1, 1]) {
        addBox(0.07, 0.07, 1.5, goldMat, side * 0.63, fy + 0.5, fz);
        for (const z of [fz - 0.7, fz - 0.23, fz + 0.23, fz + 0.7]) {
          addCylinder(side * 0.61, fy + 0.04, z, side * 0.61, fy + 0.52, z, 0.026, 0.03, goldMat, 6);
        }
      }
      for (let i = 0; i < 3; i++) addBox(0.8, 0.055, 0.2, deckMat, 0, 1.5 + i * 0.15, -4.77 + i * 0.09);
    }

    // ---- Deck fittings: gratings, capstan, fife rail, barrels, crates ----
    {
      // Main hatch grating.
      const gz = -1.2, gy = deckAt(gz);
      addBox(1.36, 0.16, 1.66, darkWood, 0, gy + 0.08, gz);
      for (let i = -2; i <= 2; i++) addBox(1.14, 0.045, 0.075, deckMat, 0, gy + 0.175, gz + i * 0.26);
      for (let i = -1; i <= 1; i++) addBox(0.07, 0.05, 1.38, deckMat, i * 0.3, gy + 0.18, gz);
      // Small fore hatch.
      addBox(0.84, 0.14, 0.8, darkWood, 0, deckAt(1.5) + 0.07, 1.5);
      for (let i = -1; i <= 1; i++) addBox(0.68, 0.04, 0.09, deckMat, 0, deckAt(1.5) + 0.15, 1.5 + i * 0.21);

      // Capstan just forward of the quarterdeck ladder.
      const cz = 2.18, cy = deckAt(cz);
      addMesh(new THREE.CylinderGeometry(0.17, 0.24, 0.55, 10), darkWood, 0, cy + 0.275, cz);
      addMesh(new THREE.CylinderGeometry(0.25, 0.25, 0.08, 10), goldMat, 0, cy + 0.57, cz);
      addMesh(new THREE.CylinderGeometry(0.2, 0.22, 0.07, 10), darkWood, 0, cy + 0.05, cz);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.2;
        addCylinder(Math.cos(a) * 0.12, cy + 0.47, cz + Math.sin(a) * 0.12, Math.cos(a) * 0.52, cy + 0.47, cz + Math.sin(a) * 0.52, 0.022, 0.022, mastMat, 6);
      }

      // Fife rail with belaying pins around the main mast.
      const my = deckAt(0.25);
      const rail = addMesh(new THREE.TorusGeometry(0.4, 0.036, 6, 14), mastMat, 0, my + 0.86, 0.25);
      rail.rotation.x = Math.PI / 2;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.26;
        const x = Math.cos(a) * 0.4, z = 0.25 + Math.sin(a) * 0.4;
        addCylinder(x, my + 0.05, z, x, my + 0.88, z, 0.024, 0.03, darkWood, 6);
        addCylinder(x, my + 0.86, z, x, my + 1.02, z, 0.032, 0.026, goldMat, 6);
      }

      // Barrels and a crate lashed near the fore hatch.
      const barrelGeo = new THREE.LatheGeometry([
        new THREE.Vector2(0.15, 0), new THREE.Vector2(0.2, 0.08), new THREE.Vector2(0.23, 0.27),
        new THREE.Vector2(0.2, 0.46), new THREE.Vector2(0.15, 0.54),
      ], 10);
      for (const [bx, bz, s] of [[0.72, -3.25, 1], [-0.62, -3.55, 0.9]]) {
        const b = addMesh(barrelGeo, mastMat, bx, deckAt(bz), bz);
        b.scale.setScalar(s);
        for (const hy of [0.1, 0.44]) {
          const hoop = addMesh(new THREE.TorusGeometry(0.205 * s, 0.017, 5, 12), ironMat, bx, deckAt(bz) + hy * s, bz);
          hoop.rotation.x = Math.PI / 2;
        }
      }
      const crate = addBox(0.46, 0.38, 0.46, deckMat, 0.3, deckAt(-3.62) + 0.19, -3.62);
      crate.rotation.y = 0.28;
      addBox(0.035, 0.4, 0.5, darkWood, 0.3, deckAt(-3.62) + 0.19, -3.62).rotation.y = 0.28;
      addCylinder(0.22, deckAt(-2.35) + 0.03, -2.55, 0.22, deckAt(-2.35) + 0.07, -2.55, 0.2, 0.16, ropeMat, 10);
    }

    // ---- Ship's wheel, binnacle and stern lanterns on the quarterdeck ----
    {
      const wy = this.roofY + 0.68, wz = 3.88, wheelZ = wz;
      const wheel = new THREE.Group();
      wheel.position.set(0, wy, wheelZ);
      wheel.name = 'ship-wheel';
      group.add(wheel);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.036, 7, 22), mastMat); wheel.add(rim);
      const rim2 = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.022, 6, 18), goldMat); wheel.add(rim2);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        const spoke = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.026, 0.62, 6), mastMat);
        spoke.position.set(Math.sin(a) * 0.31, Math.cos(a) * 0.31, 0); spoke.rotation.z = -a; wheel.add(spoke);
        const knob = new THREE.Mesh(new THREE.SphereGeometry(0.035, 7, 5), goldMat);
        knob.position.set(Math.sin(a) * 0.64, Math.cos(a) * 0.64, 0); wheel.add(knob);
      }
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.18, 10), goldMat); hub.rotation.x = Math.PI / 2; wheel.add(hub);
      for (const sx of [-0.27, 0.27]) {
        const post = addMesh(new THREE.CylinderGeometry(0.05, 0.065, 0.62, 8), darkWood, sx, this.roofY + 0.31, wheelZ);
        post.name = 'wheel-post';
      }
      addBox(0.68, 0.08, 0.2, darkWood, 0, this.roofY + 0.04, wheelZ);
      this.wheel = wheel;

      // Binnacle in front of the wheel.
      addBox(0.42, 0.44, 0.36, hullMat, 0, this.roofY + 0.22, 3.34);
      addMesh(new THREE.CylinderGeometry(0.13, 0.13, 0.07, 10), goldMat, 0, this.roofY + 0.47, 3.34);

      // Stern lantern on a carved post, plus two smaller rail lanterns.
      addCylinder(0, this.roofY, 5.15, 0, this.roofY + 1.16, 5.15, 0.055, 0.04, darkWood, 8);
      addMesh(new THREE.CylinderGeometry(0.14, 0.19, 0.34, 8), glowMat, 0, this.roofY + 1.33, 5.15);
      addMesh(new THREE.CylinderGeometry(0.2, 0.22, 0.05, 8), goldMat, 0, this.roofY + 1.15, 5.15);
      addMesh(new THREE.ConeGeometry(0.21, 0.2, 8), goldMat, 0, this.roofY + 1.6, 5.15);
      addMesh(new THREE.SphereGeometry(0.045, 8, 6), goldMat, 0, this.roofY + 1.73, 5.15);
      const glow = new THREE.PointLight(0xffb055, 9, 9, 2);
      glow.position.set(0, this.roofY + 1.34, 5.42);
      group.add(glow);
      this.glow = glow;
      // A second, off-by-day lamp over the main deck: at night it spills warm lantern
      // light across the planks, the masts and the foot of the sails.
      const deckGlow = new THREE.PointLight(0xffc07a, 0, 18, 2);
      deckGlow.position.set(0, this.roofY + 1.4, -0.4);
      group.add(deckGlow);
      this.deckGlow = deckGlow;
      for (const side of [-1, 1]) {
        addCylinder(side * 1.08, this.roofY + 0.6, 5.17, side * 1.08, this.roofY + 1.12, 5.17, 0.032, 0.026, darkWood, 6);
        addMesh(new THREE.SphereGeometry(0.11, 9, 7), glowMat, side * 1.08, this.roofY + 1.2, 5.17);
        addMesh(new THREE.ConeGeometry(0.12, 0.1, 7), goldMat, side * 1.08, this.roofY + 1.31, 5.17);
      }
    }

    // ---- Masts ----
    const masts = [
      { name: 'fore', z: -2.15, base: deckAt(-2.15) - 0.05, top: 12.15, r: 0.16, topPlatform: 7.25 },
      { name: 'main', z: 0.25, base: deckAt(0.25) - 0.05, top: 13.9, r: 0.18, topPlatform: 7.65 },
      { name: 'mizzen', z: 3.25, base: this.roofY, top: 10.1, r: 0.125, topPlatform: 6.95 },
    ];
    this.masts = {};
    for (const m of masts) {
      this.masts[m.name] = m;
      // Lower mast + topmast with a visible doubling.
      const split = m.topPlatform;
      addCylinder(0, m.base, m.z, 0, split, m.z, m.r, m.r * 0.8, mastMat, 12);
      addCylinder(0, split - 0.12, m.z, 0, m.top, m.z, m.r * 0.58, m.r * 0.28, mastMat, 10);
      // Iron hoops and gold mast cap.
      for (const hy of [m.base + 0.6, (m.base + split) * 0.48, split - 0.55]) {
        const rAt = m.r * (1 - 0.2 * (hy - m.base) / (split - m.base));
        addMesh(new THREE.CylinderGeometry(rAt + 0.02, rAt + 0.022, 0.075, 12), ironMat, 0, hy, m.z);
      }
      addMesh(new THREE.CylinderGeometry(m.r * 0.42, m.r * 0.52, 0.18, 10), goldMat, 0, m.top - 0.18, m.z);
      addMesh(new THREE.SphereGeometry(0.075, 9, 7), goldMat, 0, m.top + 0.04, m.z);
      // Fighting top platform.
      addMesh(new THREE.CylinderGeometry(0.48, 0.36, 0.085, 14), darkWood, 0, split, m.z);
      addMesh(new THREE.TorusGeometry(0.46, 0.028, 6, 18), goldMat, 0, split + 0.055, m.z).rotation.x = Math.PI / 2;
    }

    // ---- Cloth sails ----
    // Square sails: a plane grid is re-shaped every frame. Each sail lives in a
    // pivot at its mast so the yard can brace toward the wind.
    this.squareSails = [];
    this.sheets = [];
    const addSquareSail = (spec) => {
      const m = this.masts[spec.mast];
      const mat = spec.emblem ? mainSailMat : sailMat;
      const pivot = new THREE.Group();
      pivot.position.set(0, 0, m.z);
      group.add(pivot);
      const geo = new THREE.PlaneGeometry(spec.width, spec.height, 14, 10);
      const pos = geo.attributes.position;
      const n = pos.count;
      const us = new Float32Array(n), vs = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        us[i] = pos.getX(i) / spec.width + 0.5;
        vs[i] = pos.getY(i) / spec.height + 0.5;
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      pivot.add(mesh);
      // Yard with gilded ends.
      const yard = new THREE.Group();
      const yardMat = mastMat;
      const spar = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, spec.width + 0.86, 8), yardMat);
      spar.rotation.z = Math.PI / 2; yard.add(spar);
      for (const sx of [-1, 1]) {
        const fin = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), goldMat);
        fin.position.x = sx * (spec.width * 0.5 + 0.44); yard.add(fin);
      }
      // Footrope slung under the yard for the topmen, with short stirrups.
      {
        const fw = spec.width * 0.5 + 0.36;
        const ropeCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-fw, -0.06, 0), new THREE.Vector3(-fw * 0.55, -0.36, 0), new THREE.Vector3(0, -0.5, 0),
          new THREE.Vector3(fw * 0.55, -0.36, 0), new THREE.Vector3(fw, -0.06, 0),
        ]);
        const footrope = new THREE.Mesh(new THREE.TubeGeometry(ropeCurve, 16, 0.014, 4, false), ropeMat);
        footrope.position.z = -0.112;
        footrope.name = 'footrope';
        yard.add(footrope);
        for (const sx of [-0.55, 0.55]) {
          const stirrup = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 4), ropeMat);
          stirrup.position.set(sx * fw, -0.19, -0.112);
          yard.add(stirrup);
        }
      }
      yard.position.set(0, spec.top, spec.z);
      pivot.add(yard);
      // Dynamic sheet lines from the foot corners to the rail.
      const sheetGeo = new THREE.BufferGeometry();
      sheetGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
      const sheetLines = new THREE.LineSegments(sheetGeo, ropeLineMat);
      sheetLines.frustumCulled = false;
      group.add(sheetLines);
      const footL = new THREE.Vector3(-spec.width * 0.45, spec.top - spec.height, spec.z);
      const footR = new THREE.Vector3(spec.width * 0.45, spec.top - spec.height, spec.z);
      const railL = new THREE.Vector3(-secAtZ(m.z + 1.1).w * 0.86, deckAt(m.z + 1.1) + 0.62, m.z + 1.1);
      const railR = new THREE.Vector3(secAtZ(m.z + 1.1).w * 0.86, deckAt(m.z + 1.1) + 0.62, m.z + 1.1);
      this.sheets.push({ lines: sheetLines, pivot, footL, footR, railL, railR });
      const sail = {
        kind: 'square', name: spec.name, pivot, mesh, yard, pos, us, vs,
        top: spec.top, height: spec.height, width: spec.width, zOff: spec.z, bulge: spec.bulge,
        drop: spec.height * 0.72, phase: spec.phase ?? this.squareSails.length * 1.31,
        effect: 1, dir: 1, yardY: spec.top, bottomY: spec.top - spec.height,
      };
      this.squareSails.push(sail);
      return sail;
    };
    addSquareSail({ mast: 'fore', name: 'fore-course', top: 7.15, height: 3.25, width: 4.65, z: 0.32, bulge: 0.62 });
    addSquareSail({ mast: 'fore', name: 'fore-topsail', top: 9.9, height: 2.55, width: 4.05, z: 0.28, bulge: 0.55, phase: 1.2 });
    addSquareSail({ mast: 'fore', name: 'fore-topgallant', top: 11.85, height: 1.75, width: 3.25, z: 0.24, bulge: 0.44, phase: 2.4 });
    addSquareSail({ mast: 'main', name: 'main-course', top: 7.55, height: 3.55, width: 5.25, z: 0.36, bulge: 0.72, emblem: true });
    addSquareSail({ mast: 'main', name: 'main-topsail', top: 10.55, height: 2.8, width: 4.6, z: 0.32, bulge: 0.62, phase: 0.7 });
    addSquareSail({ mast: 'main', name: 'main-topgallant', top: 12.75, height: 2.0, width: 3.7, z: 0.27, bulge: 0.48, phase: 1.9 });
    addSquareSail({ mast: 'mizzen', name: 'mizzen-topsail', top: 9.3, height: 2.2, width: 3.15, z: 0.25, bulge: 0.46, phase: 3.1 });

    // Aft spanker (fore-and-aft gaff sail) behind the mizzen.
    {
      const geo = new THREE.PlaneGeometry(1, 1, 10, 10);
      const pos = geo.attributes.position;
      const us = new Float32Array(pos.count), vs = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) { us[i] = pos.getX(i) + 0.5; vs[i] = pos.getY(i) + 0.5; }
      const mesh = new THREE.Mesh(geo, sailMat); mesh.frustumCulled = false; group.add(mesh);
      // Boom is fixed; the gaff lowers with the sail.
      addCylinder(0, 3.1, 3.25, 0, 3.3, 7.0, 0.065, 0.045, mastMat, 8);
      const gaff = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 1, 8), mastMat); group.add(gaff);
      const gaffPts = [new THREE.Vector3(), new THREE.Vector3()];
      this.spanker = {
        kind: 'spanker', mesh, pos, us, vs, gaff, gaffPts,
        boomA: new THREE.Vector3(0, 3.2, 3.38), boomB: new THREE.Vector3(0, 3.36, 6.94),
        root: 3.38, clew: 6.94, zMast: 3.25,
        full: { throatY: 7.0, peakY: 8.4, peakZ: 6.35 },
        furled: { throatY: 3.62, peakY: 3.78, peakZ: 6.72 },
        bulge: 0.5, phase: 0.9, dir: 1,
      };
    }

    // Jibs: triangular fore-and-aft sails whose luffs follow the bowsprit stays.
    this.jibs = [];
    const addJib = (name, top, tack, clew, bulge, phase) => {
      const geo = new THREE.PlaneGeometry(1, 1, 8, 12);
      const pos = geo.attributes.position;
      const us = new Float32Array(pos.count), vs = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) { us[i] = pos.getX(i) + 0.5; vs[i] = pos.getY(i) + 0.5; }
      const mesh = new THREE.Mesh(geo, sailMat); mesh.frustumCulled = false; group.add(mesh);
      this.jibs.push({ kind: 'jib', name, mesh, pos, us, vs, top, tack, clew, bulge, phase, dir: 1 });
    };
    addJib('forestaysail', new THREE.Vector3(0, 10.15, -2.24), new THREE.Vector3(0, 2.2, -6.9), new THREE.Vector3(0, 3.2, -3.7), 0.56, 0.4);
    addJib('flying-jib', new THREE.Vector3(0, 10.85, -2.22), new THREE.Vector3(0, 4.02, -11.35), new THREE.Vector3(0, 4.72, -6.25), 0.66, 1.7);

    // Bowsprit, jib boom and its martingale stay.
    addCylinder(0, 1.92, -6.15, 0, 3.72, -10.2, 0.125, 0.075, mastMat, 10);
    addCylinder(0, 3.72, -10.2, 0, 4.46, -11.75, 0.07, 0.038, mastMat, 8);
    addCylinder(0, 4.46, -11.75, 0, 1.55, -7.06, 0.022, 0.022, ropeMat, 6);
    addCylinder(0, 4.46, -11.75, 0, 5.15, -1.8, 0.024, 0.024, ropeMat, 6);
    addCylinder(0, 4.04, -10.95, 0, 4.46, -11.75, 0.05, 0.035, mastMat, 8);

    // ---- Masthead flag ----
    {
      const flag = new THREE.Mesh(new THREE.PlaneGeometry(2.05, 1.2, 12, 5), new THREE.MeshStandardMaterial({ map: flagTexture(), side: THREE.DoubleSide, roughness: 0.9 }));
      flag.frustumCulled = false;
      // Cloth vertices are rewritten from this rest grid every frame, anchored at the mast.
      const fp = flag.geometry.attributes.position;
      this.flagBaseX = new Float32Array(fp.count);
      this.flagBaseY = new Float32Array(fp.count);
      for (let i = 0; i < fp.count; i++) {
        this.flagBaseX[i] = fp.getX(i) + 1.025;
        this.flagBaseY[i] = fp.getY(i);
      }
      const holder = new THREE.Group();
      holder.position.set(0, this.masts.main.top + 0.02, this.masts.main.z);
      holder.add(flag);
      group.add(holder);
      this.flagHolder = holder;
      this.flag = flag;
      addCylinder(0, this.masts.main.top, this.masts.main.z, 0, this.masts.main.top + 0.8, this.masts.main.z, 0.034, 0.022, mastMat, 6);
    }

    // ---- Standing rigging: shrouds, ratlines and stays ----
    {
      const rig = [];
      const seg = (a, b) => rig.push(a[0], a[1], a[2], b[0], b[1], b[2]);
      for (const m of masts) {
        const topY = m.top - 0.75;
        const sides = {};
        for (const side of [-1, 1]) {
          sides[side] = [];
          for (const dz of [-0.36, 0.0, 0.36]) {
            const cz = m.z + dz * 1.55;
            const secAt = secAtZ(cz);
            const foot = [side * secAt.w * 0.9, secAt.top + 0.03, cz];
            const head = [side * 0.11, topY, m.z + dz * 0.25];
            seg(head, foot);
            sides[side].push({ head, foot });
          }
        }
        // Ratlines between the shrouds on each side.
        for (const side of [-1, 1]) {
          for (const k of [0.24, 0.4, 0.56, 0.72]) {
            for (let r = 0; r < 2; r++) {
              const a = sides[side][r], b = sides[side][r + 1];
              seg(
                [a.head[0] + (a.foot[0] - a.head[0]) * k, a.head[1] + (a.foot[1] - a.head[1]) * k, a.head[2] + (a.foot[2] - a.head[2]) * k],
                [b.head[0] + (b.foot[0] - b.head[0]) * k, b.head[1] + (b.foot[1] - b.head[1]) * k, b.head[2] + (b.foot[2] - b.head[2]) * k]
              );
            }
          }
        }
      }
      // Stays between masts and out along the bowsprit.
      seg([0, 13.1, 0.25], [0, 11.45, -2.15]);
      seg([0, 11.5, -2.15], [0, 4.42, -11.72]);
      seg([0, 11.5, -2.15], [0, 3.7, -10.2]);
      seg([0, 11.5, -2.15], [0, 2.05, -6.7]);
      seg([0, 13.1, 0.25], [0, 9.65, 3.25]);
      seg([0, 9.65, 3.25], [0, 3.35, 5.25]);
      for (const side of [-1, 1]) {
        seg([0, 13.3, 0.25], [side * 1.42, secAtZ(0.65).top + 0.02, 0.65]);
        seg([0, 11.55, -2.15], [side * 1.28, secAtZ(-2.25).top + 0.02, -2.25]);
        seg([0, 9.6, 3.25], [side * 1.07, this.roofY + 0.56, 5.1]);
      }
      const rigGeo = new THREE.BufferGeometry();
      rigGeo.setAttribute('position', new THREE.Float32BufferAttribute(rig, 3));
      group.add(new THREE.LineSegments(rigGeo, ropeLineMat));
    }

    // Invisible interaction volume, parented to the ship so it sails with the hull.
    const hitbox = new THREE.Mesh(new THREE.BoxGeometry(4.6, 12.5, 15.5), new THREE.MeshBasicMaterial({ visible: false }));
    hitbox.position.set(0, 5.0, -0.5);
    hitbox.name = 'ship-hitbox';
    hitbox.visible = false;
    group.add(hitbox);
    this.hitbox = hitbox;

    group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

    // Draw-call budget: the hull, spars, yards, sails and lanterns carry the ship's shadow
    // and her mirror image on the water. The dozens of fittings smaller than half a metre
    // (belaying pins, blocks, ratlines' cleats, gunport lids, figure hands) cannot be read
    // in either pass at this scale, yet each one costs a full draw call there, so they are
    // left out of the shadow map and the reflection; they still draw in the main view.
    // Emissive parts (the lantern glass) keep their reflection: that warm glow on the
    // water is a look, not noise.
    const noReflect = [];
    group.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      const rad = geo.boundingSphere ? geo.boundingSphere.radius : 0;
      if (rad >= 0.5) return;
      o.castShadow = false;
      const mat = o.material;
      // (emissiveIntensity defaults to 1 on every standard material, so the emissive
      // colour itself is what tells a lantern from an ordinary fitting.)
      const glows = (m) => !!(m && m.emissive && m.emissiveIntensity > 0.2 && (m.emissive.r + m.emissive.g + m.emissive.b) > 0.05);
      const emits = Array.isArray(mat) ? mat.some(glows) : glows(mat);
      if (!emits) { o.userData.noReflect = true; noReflect.push(o); }
    });
    this.noReflect = noReflect;

    // Put every cloth vertex and yard in its lowered starting pose.
    this._updateSails(0, 0.35, false);
  }

  /**
   * Night cycle hook (0 day .. 1 full night): the lantern glass and lamps come up as the
   * sun goes down, and the sails lose their daylight lift so they do not glow in the dark.
   */
  setNight(n) {
    const k = clamp(n, 0, 1);
    if (k === this._night) return;
    this._night = k;
    if (this.glowMat) this.glowMat.emissiveIntensity = 1.35 + 4.95 * k;
    if (this.glow) {
      this.glow.intensity = 9 + 40 * k;
      this.glow.distance = 9 + 12 * k;
    }
    if (this.deckGlow) this.deckGlow.intensity = 9 * k;
    const sail = 1 - 0.55 * k;
    if (this.sailMat) this.sailMat.emissiveIntensity = 0.42 * sail;
    if (this.mainSailMat) this.mainSailMat.emissiveIntensity = 0.42 * sail;
  }

  /** Sample the ambient swell height at a point given as ship-local (x, z). */
  waveAt(localX, localZ, time, seaState) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const x = this.baseX + localX * c + localZ * s;
    const z = this.baseZ - localX * s + localZ * c;
    return ambientHeight(x, z, time, seaState);
  }

  _localToWorld(lx, lz) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return { x: this.baseX + lx * c + lz * s, z: this.baseZ - lx * s + lz * c };
  }

  /** Half beam of the hull planking at ship-local z (0 at the stern .. stations to the bow). */
  hullHalfBeamAt(lz) {
    const sec = this._sec;
    if (!sec || !sec.length) return 1.62;
    if (lz <= sec[sec.length - 1].z) return sec[sec.length - 1].w;
    if (lz >= sec[0].z) return sec[0].w;
    for (let i = 1; i < sec.length; i++) {
      const a = sec[i - 1], b = sec[i];      // sections run stern (+z) to bow (-z)
      if (lz <= a.z && lz >= b.z) return a.w + (b.w - a.w) * ((a.z - lz) / (a.z - b.z));
    }
    return 1.62;
  }

  /** Advance sailing physics and cloth animation. Returns nothing; state lives on the ship. */
  update(dt, time, seaState, elapsed, env = {}) {
    const input = env.input || {};
    const wind = env.wind ?? this.wind ?? 0.35;
    this.wind = wind;
    const rawThrottle = clamp(input.throttle ?? 0, -1, 1);
    const steer = clamp(input.steer ?? 0, -1, 1);
    this.throttle = rawThrottle;
    this.steer = steer;

    // ---- Wind in the rigging ----
    // Canvas keeps working with the helm amidships: a breeze down the rigging fills the
    // sails and walks the ship forward on her own, strongest with the wind dead astern
    // and nothing with the wind ahead of the beam (she cannot claw upwind under square
    // sail). The player's throttle still overrides it completely.
    const windPush = Math.min(0.34 + clamp(wind, 0, 3.6) * 0.72, 2.7); // m/s downwind at full alignment
    const windAlign = -Math.sin(this.yaw + BASE_WIND_ANGLE);          // +1 wind dead astern, −1 dead ahead
    const windDrive = Math.pow(clamp(windAlign, 0, 1), 0.85);
    const atHelm = Math.abs(rawThrottle) > 0.02;
    this.windDrive = windDrive;
    this.windPush = windPush;

    // ---- Speed: accelerate toward the throttle's target, brake to a true stop ----
    const targetSpeed = rawThrottle >= 0 ? rawThrottle * MAX_FORWARD : rawThrottle * Math.abs(MAX_REVERSE);
    if (atHelm) {
      const toward = targetSpeed - this.speed;
      const rate = rawThrottle > 0 ? (toward >= 0 ? ACCEL_FORWARD : BRAKE) : (toward <= 0 ? ACCEL_REVERSE : BRAKE);
      this.speed += clamp(toward, -rate * dt, rate * dt);
    } else {
      // Helm amidships: the wind carries her. She gathers way as the canvas fills, then
      // eases off to the breeze's own pace; when the wind comes ahead there is no drive
      // and she coasts down like a ship losing her wind.
      const windTarget = windPush * windDrive;
      const toward = windTarget - this.speed;
      const rate = toward > 0 ? 0.22 + windPush * 0.30 : BRAKE * 0.7;
      this.speed += clamp(toward, -rate * dt, rate * dt);
    }
    if (Math.abs(this.speed) < 0.004 && !atHelm && windDrive < 0.02) this.speed = 0;
    this.speed = clamp(this.speed, MAX_REVERSE, MAX_FORWARD);

    // ---- Steering: needs way on, turns right for positive steer ----
    const speedRatio = clamp(Math.abs(this.speed) / MAX_FORWARD, 0, 1);
    const authority = clamp(Math.abs(this.speed) / 2.2, 0.1, 1) * (this.speed < -0.05 ? -1 : 1);
    // Ease the helm in and out so the hull swings onto the new heading instead of snapping
    // to full turn rate; the rudder takes a moment to bite and the stern carries way past.
    const yawTarget = -steer * authority * TURN_RATE;
    this._yawRate = damp(this._yawRate, yawTarget, 2.8, dt);
    if (Math.abs(this._yawRate) < 0.0005 && Math.abs(yawTarget) < 0.0005) this._yawRate = 0;
    this.yaw += this._yawRate * dt;
    if (this.yaw > Math.PI) this.yaw -= Math.PI * 2;
    if (this.yaw < -Math.PI) this.yaw += Math.PI * 2;

    // ---- Move forward along the bow direction: the whole open sea is free to roam ----
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
    this.baseX += fx * this.speed * dt;
    this.baseZ += fz * this.speed * dt;
    // Islands: keep the hull in open water instead of sailing through a beach.
    if (env.keepOffshore) env.keepOffshore(this);

    // ---- Sails: hoisted and full whenever there is a breeze on the canvas or the ship is
    // under command. Left alone with no wind to drive her (wind ahead of the beam, or a
    // flat calm) she loses way, stops, and the canvas flattens and rolls back up. ----
    this.driving = atHelm || Math.abs(this.speed) > 0.28;
    const breeze = clamp((wind - 0.06) / 0.22, 0, 1); // canvas goes up as soon as any breeze blows
    const stalled = !atHelm && steer === 0 && Math.abs(this.speed) < 0.07 && windDrive < 0.04;
    const hoistTarget = stalled ? 0 : Math.max(atHelm ? 1 : 0, breeze);
    this.sailHoist = damp(this.sailHoist, hoistTarget, hoistTarget > this.sailHoist ? 1.15 : 1.55, dt);
    if (this.sailHoist < 0.004 && hoistTarget === 0) this.sailHoist = 0;
    if (this.sailHoist > 0.996 && hoistTarget === 1) this.sailHoist = 1;
    const windFactor = clamp(0.56 + wind * 0.135, 0.6, 1.0);
    // Wind alone fills the canvas: harder in a strong breeze and with the wind astern,
    // slack and half-empty with the wind on the bow.
    // ...and in a dead calm even a bow pointed downwind gets nothing: the breeze factor
    // scales the fill to nothing, so the canvas hangs flat.
    const windFill = clamp((0.44 + 0.15 * Math.min(wind, 3.4)) * (0.52 + 0.48 * Math.max(windAlign, 0)), 0, 1) * breeze;
    const underWay = clamp((0.38 + 0.62 * speedRatio) * windFactor, 0, 1);
    const fillTarget = stalled ? 0 : (atHelm ? Math.max(underWay, windFill) : windFill);
    this.sailFill = damp(this.sailFill, fillTarget, fillTarget > this.sailFill ? 1.65 : 2.5, dt);
    if (this.sailFill < 0.004 && fillTarget < 0.004) this.sailFill = 0;

    // Wind relative to the hull for bracing square yards and shaping cloth.
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const wx = WIND_VECTOR.x * cy - WIND_VECTOR.y * sy;
    const wz = WIND_VECTOR.x * sy + WIND_VECTOR.y * cy;
    this._windLocalX = wx; this._windLocalZ = wz;

    // ---- Ship's wheel: turns with the helm, and always sways on its own with the wind ----
    // The idle lean follows the wind's direction in ship-local space, so it shifts as the
    // ship comes about; a continuous left-right swing rides on top of it even at rest.
    if (this.wheel) {
      const w = clamp(wind, 0, 1.6);
      const helm = -steer * 0.95 * (0.3 + 0.7 * clamp(Math.abs(this.speed) / 3.5, 0, 1));
      const lean = -clamp(wx, -1, 1) * (0.34 + 0.20 * w);
      const swingRate = 0.95 + w * 0.55;
      const swing = (Math.sin(elapsed * swingRate) + Math.sin(elapsed * swingRate * 0.47 + 1.3) * 0.42) * (0.13 + 0.11 * w);
      this.wheelSway = swing;
      this.wheelLean = lean;
      this.wheelAngle = damp(this.wheelAngle, helm + lean + swing, 7, dt);
      this.wheel.rotation.z = this.wheelAngle;
    }

    // ---- Hull motion on the shared swell ----
    const L = 5.4, B = 1.5;
    const hBow = this.waveAt(0, -L, time, seaState);
    const hStern = this.waveAt(0, L, time, seaState);
    const hPort = this.waveAt(-B, 0, time, seaState);
    const hStar = this.waveAt(B, 0, time, seaState);
    const hMid = this.waveAt(0, 0, time, seaState);
    const targetY = (hBow * 0.3 + hStern * 0.3 + hPort * 0.12 + hStar * 0.12 + hMid * 0.16) + 0.2;
    const seaHarder = 1 + 0.1 * clamp((seaState - 1) / 1, -0.5, 1);
    // Turning heels the hull outward (centrifugal): right rudder → yaw rate negative →
    // starboard rises (positive roll). Scaled by turn rate and way on, so the bank builds
    // as the turn takes hold and relaxes as she straightens out.
    const speedHeel = clamp(Math.abs(this.speed) / 3.2, 0, 1) * Math.sign(this.speed >= 0 ? 1 : -1);
    const turnHeel = clamp(-this._yawRate * speedHeel * 0.34, -0.26, 0.26);
    const turnPitch = Math.abs(this._yawRate) * speedRatio * 0.045; // bows lift a touch as she carves
    // ---- Riding the swell ----
    // The hull sits on the surface and follows it. The swell's own vertical speed and
    // acceleration at the hull are sampled a hair before and after now from the *current*
    // sea state — never from the difference between one frame's surface and the last —
    // so throwing the Wave violence slider about can never jolt or launch her: the ride
    // height simply eases to the new sea level at a bounded rate.
    const G = 9.81;
    const EPS = 0.006;
    const hullSurf = (tt) => (
      this.waveAt(0, -L, tt, seaState) * 0.3 + this.waveAt(0, L, tt, seaState) * 0.3 +
      this.waveAt(-B, 0, tt, seaState) * 0.12 + this.waveAt(B, 0, tt, seaState) * 0.12 +
      this.waveAt(0, 0, tt, seaState) * 0.16
    );
    const sPast = hullSurf(time - EPS), sFut = hullSurf(time + EPS);
    const waterVel = clamp((sFut - sPast) / (2 * EPS), -22, 22);
    const waterAcc = clamp((sFut - 2 * (targetY - 0.2) + sPast) / (EPS * EPS), -90, 90);
    if (this._rideInit) { this.heave = targetY; this.vy = waterVel; this._rideInit = false; this.airborne = false; }
    if (!this.airborne) {
      if (waterAcc < -0.85 * G && targetY - this.heave < 0.8 && this.heave - targetY < 0.8) {
        // The back of a huge swell is falling away faster than gravity can pull her down:
        // she launches clean off the crest, flies a ballistic arc, and slams back in.
        this.airborne = true;
        this.airTime = 0;
        this.vy = waterVel;
      } else {
        // Hold her to the surface as it moves, easing out any gap (a change of sea state,
        // or being set down elsewhere) at a bounded rate. Raising or lowering the Wave
        // violence slider lifts or lowers her smoothly — it can never fling her.
        const followMax = (4 + Math.min(Math.abs(waterVel), 4)) * dt;
        this.heave += clamp(targetY - this.heave, -followMax, followMax);
        this.vy = waterVel;
      }
    }
    if (this.airborne) {
      this.airTime += dt;
      this.vy -= G * dt;
      this.heave += this.vy * dt;
      if (this.heave <= targetY) {
        // Touchdown. `impact` is how hard she meets the water (m/s): her own fall plus
        // the surface's speed relative to her.
        const impact = Math.max(0, waterVel - this.vy);
        this.heave = targetY;
        this.vy = waterVel;
        this.airborne = false;
        this.lastImpact = impact;
        this.lastAirTime = this.airTime;
        if (impact > 1.5 && this.airTime > 0.16) {
          this.landings++;
          this._emitLanding(impact, env);
        }
      }
    }

    let targetPitch = clamp(Math.atan2(hBow - hStern, L * 2) * 0.72 * seaHarder + turnPitch, -0.6, 0.6);
    let targetRoll = clamp(Math.atan2(hStar - hPort, B * 2) * 0.62 * seaHarder + Math.sin(elapsed * 0.55) * 0.015 + turnHeel, -0.68, 0.68);
    if (this.airborne) {
      // In the air the bows follow the flight: up as she rises off the crest, down as she falls.
      targetPitch = clamp(Math.atan2(hBow - hStern, L * 2) * 0.3 + this.vy * 0.035, -0.5, 0.5);
      targetRoll = clamp(Math.atan2(hStar - hPort, B * 2) * 0.25 + turnHeel, -0.35, 0.35);
    }
    this.pitch = damp(this.pitch, targetPitch, this.airborne ? 0.9 : 1.5, dt);
    this.roll = damp(this.roll, targetRoll, this.airborne ? 0.8 : 2.2, dt);

    this.group.position.set(this.baseX, this.heave, this.baseZ);
    this.group.rotation.set(this.pitch, this.yaw, this.roll);

    // ---- Wake: bow ripples, foam rings, bow spray and whitecap spray at high sea ----
    this._updateWake(dt, time, seaState, elapsed, env, fx, fz, speedRatio);

    // ---- Cloth + flag ----
    this._updateSails(dt, elapsed, this.driving);
    this._updateFlag(elapsed, wind);
  }

  _updateWake(dt, simTime, seaState, elapsed, env, fx, fz, speedRatio) {
    const ripple = env.ripple, spray = env.spray;
    const moving = Math.abs(this.speed) > 0.45;
    const dir = this.speed >= 0 ? 1 : -1;
    // Strength of the V-shaped foam wake behind the stern (forward way only): builds
    // quickly as she gathers speed and lingers briefly when she slows or stops.
    const wakeTarget = this.speed > 0.15 ? clamp((this.speed - 0.15) / (MAX_FORWARD - 0.15), 0, 1) : 0;
    this.wakeStrength = damp(this.wakeStrength, wakeTarget, wakeTarget > this.wakeStrength ? 2.4 : 1.0, dt);
    // Bow wave pushing outward and aft: small ripples at the bow and stern quarters keep
    // the interactive ripple field alive under the hull. No foam rings are spawned astern —
    // a ring appearing at full strength behind the transom popped in out of nowhere; the
    // trailing effect is the displaced V wake above.
    this._wakeClock += dt;
    if (moving && ripple && this._wakeClock >= 0.13) {
      this._wakeClock = 0;
      const str = (0.03 + 0.05 * speedRatio);
      const bowL = this._localToWorld(-1.05, -3.6 * dir);
      const bowR = this._localToWorld(1.05, -3.6 * dir);
      ripple.push(bowL.x, bowL.z, -str * dir, 1.25);
      ripple.push(bowR.x, bowR.z, -str * dir, 1.25);
      const stern = this._localToWorld(0, 6.2 * dir);
      ripple.push(stern.x, stern.z, str * 0.7 * dir, 1.6);
    }
    this._sprayClock += dt;
    if (spray && moving && speedRatio > 0.18 && this._sprayClock >= 0.18) {
      this._sprayClock = 0;
      // Just ahead of the stem (the hull runs to z = -7.2), thrown outward along the bow.
      const bow = this._localToWorld(0, -7.45 * dir);
      const y = this.ocean?.heightAt(bow.x, bow.z) ?? 0;
      spray.burst(bow.x, y + 0.18, bow.z, 1.2 + speedRatio * 2.2, 0.42 + speedRatio * 0.28, fx * dir, fz * dir);
    }
    // ---- Bow whitewater: torn foam patches spill off both sides of the stem while she
    // drives, trailing back along the planking, spreading and dissolving on the swell.
    this._foamClock += dt;
    if (this.ocean?.addFoam && this.speed > 0.5 && speedRatio > 0.12 && this._foamClock >= 0.16) {
      this._foamClock = 0;
      const side = Math.random() < 0.5 ? -1 : 1;
      const lzF = side > 0 ? -5.15 : -5.9;
      const lx = side * (this.hullHalfBeamAt(lzF) + 0.32 + Math.random() * 0.3);
      const fp = this._localToWorld(lx, lzF);
      const k = 0.42 + 0.58 * Math.min(1, speedRatio) + (spray ? Math.min(0.35, (spray.impact || 0) * 0.7) : 0);
      this.ocean.addFoam(fp.x, fp.z, k * 0.8, this.ocean.time);
      if (Math.random() < 0.45) {
        const st = this._localToWorld(side * 0.2, -7.75);
        this.ocean.addFoam(st.x, st.z, k * 0.7, this.ocean.time);
      }
    }
    // ---- Wave splash: going over a swell makes the bow and both sides throw water ----
    // Track the bow's clearance over the water beneath it (0 at rest). After a crest
    // passes under the bow the water drops away and the bow comes down into the
    // trough; a fast drop in clearance is a slam, and it throws curtains of spray.
    if (spray) {
      const gain = seaAmplitude(seaState);
      const bowY = this.heave + Math.sin(this.pitch) * 6.0 - 0.2;
      const waterBow = this.waveAt(0, -6.0, simTime, seaState);
      const clear = bowY - waterBow;
      const prevClear = this._prevClear;
      this._prevClear = clear;
      if (prevClear !== null) {
        const drop = (clear - prevClear) / Math.max(dt, 1e-3); // > 0: bow coming down faster than the water
        const slamRate = 0.30 + 0.34 * gain;
        this._splashClock += dt;
        const inWater = clear < 0.24 + 0.2 * gain && clear > -(0.45 + 0.6 * gain);
        // Two ways a wave hits the bow: the bow dropping into a trough, or a
        // crest ahead building over the stem and burying it while she drives on.
        const buriedK = Math.max(0, (-clear - (0.1 + 0.26 * gain)) / (0.32 + 0.32 * gain));
        const slamK = Math.max(0, drop / slamRate - 0.72);
        const driving = Math.abs(this.speed) > 0.8;
        if (inWater && this._splashClock > 0.40 && (drop > slamRate || (buriedK > 0 && driving))) {
          this._splashClock = 0;
          const drive = clamp(Math.abs(this.speed) / MAX_FORWARD, 0, 1);
          const power = clamp(Math.max(slamK, buriedK * 1.05) * (0.55 + 0.8 * drive) * (0.65 + 0.4 * gain) + 0.22, 0.22, 2.3);
          this._emitSplash(spray, power, simTime, seaState);
        }
      }
      // Hull wash: water climbing into the hull along both sides throws spray,
      // sheets and fine drops straight out from the station the wave hits.
      spray.hullWash(dt, this, simTime, seaState);
    }

    // Violent seas throw loose spray off tall crests around the ship.
    if (spray && seaState > 1.15) {
      this._crestClock += dt;
      const level = clamp((seaState - 1.15) / 0.85, 0, 1);
      if (this._crestClock >= 0.24 - level * 0.12) {
        this._crestClock = 0;
        for (let k = 0; k < 2; k++) {
          const a = Math.random() * Math.PI * 2, r = 7 + Math.random() * 20;
          const x = this.baseX + Math.cos(a) * r, z = this.baseZ + Math.sin(a) * r;
          const h = this.ocean?.heightAt(x, z) ?? 0;
          const gain = seaAmplitude(seaState);
          if (h > gain * 0.88) spray.burst(x, h + 0.1, z, 0.5 + level * 0.9, 0.35 + level * 0.35);
        }
      }
    }
  }

  /** A huge splash when the ship falls out of a big swell and lands back in the water. */
  _emitLanding(impact, env) {
    const spray = env.spray;
    const power = clamp(impact * 0.5, 0.8, 4.4);
    // Foam ring where the hull meets the water.
    this.ocean?.addRing?.(this.baseX, this.baseZ, clamp(0.8 + power * 0.45, 1, 3));
    if (!spray) return;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const fx = -s, fz = -c;    // bow direction
    const lx = c, lz = -s;     // starboard
    const surf = (pt) => this.ocean?.heightAt(pt.x, pt.z) ?? this.heave;
    // Low mist thrown off the outside of the hull all round her: bow, stern and
    // both sides, each standing on the outer planking and fanning away from the
    // ship so the burst never comes from inside the boat. The bow and stern sheets
    // sit just clear of the ends of the hull (the stem ends at local z -7.2, the
    // transom at +5.6), and the side sheets follow the curve of the planking.
    const walls = [[0, -8.8, fx, fz, 3.2], [0, 7.9, -fx, -fz, 4.0]];
    for (const [px, pz, nx, nz, width] of walls) {
      const pt = this._localToWorld(px, pz);
      const y = Math.max(surf(pt), this.heave - 0.25);
      spray.curtain(pt.x, y, pt.z, nx, nz, fx, fz, width, power * 0.9);
      spray.curtain(pt.x, y + 0.08, pt.z, nx, nz, fx, fz, width, power * 0.62);
    }
    for (const side of [-1, 1]) {
      const nx = lx * side, nz = lz * side;
      for (const [lzOff, width] of [[-4.0, 4.4], [-0.8, 4.8], [2.6, 4.2]]) {
        const pt = this._localToWorld(side * (this.hullHalfBeamAt(lzOff) + 0.14), lzOff);
        // s runs toward the bow (local -z); each parcel rides the beam at its own lz.
        const at = (s, off) => {
          const lzAt = clamp(lzOff - s, -7.15, 5.55);
          return this._localToWorld(side * (this.hullHalfBeamAt(lzAt) + 0.14 + off), lzAt);
        };
        const y = Math.max(surf(pt), this.heave - 0.25);
        spray.curtain(pt.x, y, pt.z, nx, nz, fx, fz, width, power, at);
        spray.curtain(pt.x, y + 0.08, pt.z, nx, nz, fx, fz, width, power * 0.72, at);
      }
    }
    // The touchdown throws a tall out-and-up fan off the bow and off the stern too,
    // high enough to be seen from the chase camera behind the ship.
    const bowPt = this._localToWorld(0, -7.4), sternPt = this._localToWorld(0, 6.5);
    spray.crash(bowPt.x, Math.max(surf(bowPt), this.heave - 0.25), bowPt.z, fx, fz, lx, lz, 0.8 + power * 0.42);
    spray.crash(sternPt.x, Math.max(surf(sternPt), this.heave - 0.25), sternPt.z, -fx, -fz, lx, lz, 0.6 + power * 0.32);
    this.splashCount++;
    this._splashClock = 0;
  }

  /** Throw water off the bow and down both sides when the hull slams over a swell. */
  _emitSplash(spray, power, simTime = 0, seaState = 1) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const fx = -s, fz = -c;   // bow direction in world space
    const lx = c, lz = -s;    // ship's starboard (+x local) in world space
    const p = clamp(power, 0.2, 2.3);
    const surfY = (pt) => (this.ocean?.heightAt(pt.x, pt.z) ?? this.heave);

    // Impact asymmetry: the swell is rarely level across the bow, and the wind
    // carries the mist. Read both bow shoulders and lean the burst toward the
    // heavier side (starboard = +x local = +tangent), with the crosswind's push.
    const bowHalf = this.hullHalfBeamAt(-6.3) * 0.92;
    const bowL = this.waveAt(-bowHalf, -6.3, simTime, seaState);
    const bowR = this.waveAt(bowHalf, -6.3, simTime, seaState);
    const gain = seaAmplitude(seaState);
    let lean = clamp((bowR - bowL) / (0.5 + 0.35 * gain), -1, 1) * 0.8;
    const windMag = Math.hypot(spray.windX || 0, spray.windZ || 0);
    if (windMag > 1e-4) lean += clamp(((spray.windX || 0) * lx + (spray.windZ || 0) * lz) / windMag, -1, 1) * 0.45;
    lean = clamp(lean, -1, 1);

    // Bow: a low burst of water off the stem, just ahead of the planking and
    // thrown out around the bow (never back across the deck).
    const BOW_OUT = 7.4;                 // local z just ahead of the stem (hull ends at -7.2)
    const bow = this._localToWorld(0, -BOW_OUT);
    const bowY = Math.max(surfY(bow), this.heave + Math.sin(this.pitch) * BOW_OUT - 0.25);
    spray.crash(bow.x, bowY, bow.z, fx, fz, lx, lz, 0.75 + p * 0.85, lean);
    // Torn whitewater patches scattered off the stem and down both bows.
    if (this.ocean?.addFoam) {
      const kf = 0.55 + p * 0.35;
      this.ocean.addFoam(bow.x, bow.z, kf, this.ocean.time);
      for (const side of [-1, 1]) {
        const pt = this._localToWorld(side * (this.hullHalfBeamAt(-4.6) + 0.35), -4.6);
        this.ocean.addFoam(pt.x, pt.z, kf * (0.7 + 0.3 * Math.max(0, side * lean)), this.ocean.time);
      }
    }

    // Both sides: overlapping banks along the hull and smaller sheets off the
    // stern quarters, standing on the outer planking and fanning outboard.
    this.splashCount++;
    for (const side of [-1, 1]) {
      const nx = lx * side, nz = lz * side;
      for (const [lzOff, width, k] of [[-4.2, 3.0, 1.25], [-1.0, 3.6, 1.12], [2.2, 2.8, 0.82]]) {
        const pt = this._localToWorld(side * (this.hullHalfBeamAt(lzOff) + 0.14), lzOff);
        // Each parcel rides the curved planking: s runs toward the bow (local -z)
        // and the outboard offset grows with the half beam at its own station.
        const at = (s, off) => {
          const lzAt = clamp(lzOff - s, -7.15, 5.55);
          return this._localToWorld(side * (this.hullHalfBeamAt(lzAt) + 0.14 + off), lzAt);
        };
        spray.curtain(pt.x, surfY(pt) + 0.05, pt.z, nx, nz, fx, fz, width, p * k, at);
      }
    }
  }

  _updateSails(dt, elapsed, driving) {
    const hoist = this.sailHoist;
    const fill = this.sailFill;
    const wx = this._windLocalX ?? 0.92, wz = this._windLocalZ ?? 0.38;
    // Square sails only ever belly forward (toward the bow, local −z): the wind fills them
    // when it blows from astern. With the wind from ahead of the beam they are taken aback,
    // so they luff slack and hang nearly flat instead of billowing backward over the deck.
    const squareDir = -1;
    // Sideways belly side for the fore-and-aft sails: to leeward. With the wind dead
    // astern hold the last side so the canvas does not flicker port to starboard.
    if (Math.abs(wx) > 0.06) this._leeward = wx >= 0 ? 1 : -1;
    const sideDir = this._leeward ?? (wx >= 0 ? 1 : -1);
    const windSpeed = clamp(this.wind ?? 0.35, 0, 3.6);
    const wLen = Math.hypot(wx, wz) || 1e-4;
    // 1 when the wind blows straight from the bow aft (sails aback), 0 on a reach or run.
    const windAhead = clamp(wz / wLen, 0, 1);
    const foreAftEffect = (0.68 + 0.32 * clamp(0.56 + windSpeed * 0.135, 0.6, 1.0)) * (1 - 0.7 * windAhead);
    // How much wind is blowing toward the bow: 1 dead astern, 0 on the beam or from ahead.
    const aft = clamp(-wz / wLen, 0, 1);
    const PUFF_SQ = 2.95; // square-sail depth: deep round bellies that read from the deck and at a distance
    const PUFF_SP = 2.4;  // spanker depth
    const PUFF_J = 2.4;   // jib depth
    const windFactor = clamp(0.56 + windSpeed * 0.135, 0.6, 1.0);
    const flutter = 2.4 + windSpeed * 1.25 + Math.abs(this.speed) * 0.2;
    // Yards swing round toward the wind: brace hard when the wind is on the beam or quarter.
    const braceTarget = clamp(Math.atan2(wx * squareDir, Math.max(0.18, Math.abs(wz))), -0.56, 0.56) * clamp(fill * 1.25, 0, 1) * (0.35 + 0.65 * aft);
    this._brace = damp(this._brace, braceTarget, 2.0, dt || 0.016);

    // ---- Square sails ----
    for (const s of this.squareSails) {
      const H = s.height, W = s.width;
      const clothH = H * (0.22 + 0.78 * hoist);
      const yardY = s.top - s.drop * (1 - hoist);
      const bottomY = yardY - clothH;
      s.yardY = yardY; s.bottomY = bottomY;
      s.pivot.rotation.y = this._brace + Math.sin(elapsed * 0.35 + s.phase) * 0.015 * fill;
      s.yard.position.set(0, yardY, s.zOff);
      const dir = squareDir;
      // Full canvas with the wind astern; slack and luffing with the wind on the beam or ahead.
      const effect = (0.15 + 0.85 * aft) * (0.82 + 0.18 * windFactor);
      s.dir = dir; s.effect = effect;
      const pos = s.pos;
      for (let i = 0; i < pos.count; i++) {
        const u = clamp(s.us[i], 0, 1), v = clamp(s.vs[i], 0, 1);
        const shape = Math.sin(Math.PI * u);
        // The clews are sheeted in: the foot is narrower than the yard, more so with the wind full.
        const taper = 0.86 + 0.14 * v - 0.07 * fill * effect * (1 - v);
        let x = (u - 0.5) * W * taper;
        // Foot roach lifts in the middle, more so when the sail is full.
        const roach = shape * (1 - v) * (1 - v) * (0.16 * hoist + 0.44 * fill * effect);
        // The clews are sheeted down, so a full sail's foot sags in the middle.
        const sag = shape * (1 - v) * (1 - v) * 0.42 * fill * effect;
        let y = bottomY + v * clothH + roach - sag;
        // A square sail hangs like a bag from its yard: pinned along the yard and at the
        // clews, with the deepest belly low down and the foot carried forward on the wind.
        const belly = Math.pow(Math.sin(Math.PI * 0.5 * Math.pow(1 - v, 1.2)), 0.9) * Math.pow(shape, 0.72);
        // Canvas breathes: a slow swell of pressure through the cloth plus a quicker ripple.
        const swell = 0.5 + 0.5 * Math.sin(elapsed * (0.55 + windSpeed * 0.16) + s.phase * 1.3);
        const gust = 0.84 + 0.16 * Math.sin(elapsed * flutter * 0.78 + s.phase + u * 2.4) * fill + 0.16 * swell * fill;
        let z = s.zOff + dir * fill * effect * PUFF_SQ * s.bulge * belly * gust;
        // Slight S-curve across the canvas and a travelling ripple near the foot.
        z += Math.sin(u * Math.PI * 2 + s.phase) * 0.065 * fill * effect * Math.sin(v * Math.PI);
        z += dir * Math.sin(elapsed * flutter + v * 4.2 + s.phase + u * 3.4) * 0.095 * fill * effect * shape * (1 - v * 0.55);
        // Gathered cloth: tight vertical pleats and a soft sag when lowered.
        const fold = (1 - hoist) * (0.35 + 0.65 * shape);
        z += Math.sin(u * Math.PI * 9 + s.phase * 2.1 + Math.sin(elapsed * 1.6 + s.phase) * 0.5) * 0.115 * fold;
        z += dir * Math.sin(elapsed * 1.9 + s.phase + u * 5.0) * 0.045 * fold;
        y += Math.sin(u * Math.PI * 7 + s.phase) * 0.055 * (1 - hoist) * shape;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
      s.mesh.geometry.computeVertexNormals();
    }

    // ---- Sheet lines follow each sail's foot corners to the rail ----
    for (const sh of this.sheets) {
      const arr = sh.lines.geometry.attributes.position;
      const c = Math.cos(sh.pivot.rotation.y), sn = Math.sin(sh.pivot.rotation.y);
      const rot = (p, out) => out.set(p.x * c + p.z * sn, p.y, -p.x * sn + p.z * c + sh.pivot.position.z);
      rot(sh.footL, _v1); rot(sh.footR, _v2);
      arr.setXYZ(0, _v1.x, _v1.y, _v1.z); arr.setXYZ(1, sh.railL.x, sh.railL.y, sh.railL.z);
      arr.setXYZ(2, _v2.x, _v2.y, _v2.z); arr.setXYZ(3, sh.railR.x, sh.railR.y, sh.railR.z);
      arr.needsUpdate = true;
    }

    // ---- Spanker: gaff lowers, cloth gathers above the boom ----
    {
      const sp = this.spanker;
      const t = hoist;
      const throatY = sp.furled.throatY + (sp.full.throatY - sp.furled.throatY) * t;
      const peakY = sp.furled.peakY + (sp.full.peakY - sp.furled.peakY) * t;
      const peakZ = sp.furled.peakZ + (sp.full.peakZ - sp.furled.peakZ) * t;
      const A = _v1.set(0, sp.boomA.y, sp.root);
      const B = _v2.set(0, sp.boomB.y, sp.clew);
      const D = _v3.set(0, throatY, sp.root + 0.03);
      const C = _v4.set(0, peakY, peakZ);
      // Move the gaff spar between throat D and peak C.
      const mid = _v5.copy(D).add(C).multiplyScalar(0.5);
      sp.gaff.position.copy(mid);
      sp.gaff.quaternion.setFromUnitVectors(UP, _v6.copy(C).sub(D).normalize());
      sp.gaff.scale.set(1, D.distanceTo(C), 1);
      const effect = foreAftEffect;
      sp.dir = sideDir; sp.effect = effect;
      const pos = sp.pos;
      for (let i = 0; i < pos.count; i++) {
        const u = clamp(sp.us[i], 0, 1), v = clamp(sp.vs[i], 0, 1);
        const bx = A.x + (B.x - A.x) * u, by = A.y + (B.y - A.y) * u, bz = A.z + (B.z - A.z) * u;
        const tx = D.x + (C.x - D.x) * u, ty = D.y + (C.y - D.y) * u, tz = D.z + (C.z - D.z) * u;
        let x = bx + (tx - bx) * v;
        const y = by + (ty - by) * v;
        let z = bz + (tz - bz) * v;
        const shape = Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
        // Leech roach pushes the aft edge out when full.
        z += Math.pow(u, 3) * Math.sin(Math.PI * v) * (0.16 * hoist + 0.42 * fill * effect);
        z += Math.pow(v, 3) * Math.sin(Math.PI * u) * 0.18 * fill * effect;
        const swell = 0.5 + 0.5 * Math.sin(elapsed * (0.55 + windSpeed * 0.16) + sp.phase * 1.3);
        const gust = 0.84 + 0.16 * Math.sin(elapsed * flutter * 0.8 + sp.phase + v * 3.0) * fill + 0.16 * swell * fill;
        x += sideDir * fill * effect * PUFF_SP * sp.bulge * shape * gust;
        x += sideDir * Math.sin(elapsed * flutter + u * 4.4 + v * 3.1 + sp.phase) * 0.095 * fill * effect * shape;
        const fold = (1 - hoist) * (0.3 + 0.7 * shape);
        x += Math.sin(v * Math.PI * 8 + sp.phase + Math.sin(elapsed * 1.5 + sp.phase) * 0.5) * 0.12 * fold;
        x += sideDir * Math.sin(elapsed * 1.8 + u * 5.0 + sp.phase) * 0.045 * fold;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
      sp.mesh.geometry.computeVertexNormals();
    }

    // ---- Jibs: hoisted triangles along the bowsprit stays ----
    for (const j of this.jibs) {
      const T = j.top, K = j.tack, C = j.clew;
      j.dir = sideDir;
      // Fore-and-aft sails belly out to leeward: full on a reach or run, slacker when aback.
      const effect = foreAftEffect;
      j.effect = effect;
      const pos = j.pos;
      for (let i = 0; i < pos.count; i++) {
        const u = j.us[i], v = j.vs[i];
        // Luff point on the stay from tack (v=0) to head (v=1).
        const lx = K.x + (T.x - K.x) * v, ly = K.y + (T.y - K.y) * v, lz = K.z + (T.z - K.z) * v;
        // Leech line from the clew up to the head.
        const rx = C.x + (T.x - C.x) * v, ry = C.y + (T.y - C.y) * v, rz = C.z + (T.z - C.z) * v;
        // When dropped the clew is gathered onto the stay, leaving a narrow bundle.
        const widthScale = 0.1 + 0.9 * hoist;
        let x = lx + (rx - lx) * u * widthScale;
        let y = ly + (ry - ly) * u * widthScale;
        let z = lz + (rz - lz) * u * widthScale;
        const shape = Math.sin(Math.PI * clamp(u * widthScale, 0, 1)) * Math.sin(Math.PI * clamp(v, 0, 1));
        const swell = 0.5 + 0.5 * Math.sin(elapsed * (0.55 + windSpeed * 0.16) + j.phase * 1.3);
        const gust = 0.84 + 0.16 * Math.sin(elapsed * flutter * 0.8 + j.phase + v * 3.2) * fill + 0.16 * swell * fill;
        x += sideDir * fill * effect * PUFF_J * j.bulge * shape * gust;
        x += sideDir * Math.sin(elapsed * flutter + v * 5.0 + u * 3.2 + j.phase) * 0.09 * fill * effect * shape;
        const fold = (1 - hoist) * (0.3 + 0.7 * Math.sin(Math.PI * clamp(v, 0, 1)));
        x += sideDir * Math.sin(v * Math.PI * 9 + j.phase + Math.sin(elapsed * 1.6 + j.phase) * 0.5) * 0.10 * fold;
        // Draught pulls the foot up slightly when set.
        y += shape * 0.22 * fill * effect;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
      j.mesh.geometry.computeVertexNormals();
    }
  }

  _updateFlag(elapsed, wind) {
    if (!this.flag) return;
    const wx = this._windLocalX ?? 0.92, wz = this._windLocalZ ?? 0.38;
    // Point the flag holder downwind in ship-local space.
    this.flagHolder.rotation.y = Math.atan2(-wz, wx);
    const wf = clamp(0.6 + wind * 0.135, 0.62, 1.0) + clamp(Math.abs(this.speed) / MAX_FORWARD, 0, 1) * 0.2;
    const t = elapsed * (5.2 + wind * 2.2 + Math.abs(this.speed) * 0.3);
    const pos = this.flag.geometry.attributes.position;
    const restX = this.flagBaseX, restY = this.flagBaseY;
    const windFactor = clamp(0.56 + wind * 0.135, 0.6, 1.0);
    for (let i = 0; i < pos.count; i++) {
      const bx = restX[i], by = restY[i];
      const k = clamp(bx / 2.05, 0, 1);
      const wave = Math.sin(bx * 3.4 - t + by * 0.9) * 0.16 * k * wf + Math.sin(bx * 6.1 - t * 1.7) * 0.045 * k * k * wf;
      pos.setXYZ(i, bx * (0.94 - 0.06 * k), by - k * 0.22 * (1 - windFactor) + Math.sin(bx * 4.2 - t * 1.2 + by) * 0.07 * k * wf, wave);
    }
    pos.needsUpdate = true;
    this.flag.geometry.computeVertexNormals();
  }
}

// Scratch vectors reused each frame.
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3();

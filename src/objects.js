/** Object catalogue and fully procedural three.js meshes (no external assets). */
import * as THREE from 'three';
import { WATER_DENSITY } from './waves.js';
import { rng } from './math.js';

function canvasTexture(size, draw, repeatX = 1, repeatY = 1) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  draw(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = 4;
  return t;
}

function woodTexture(base = '#a87645', dark = '#5e3b20', planks = 6) {
  return canvasTexture(256, (ctx, s) => {
    const r = rng(921);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, s, s);
    for (let p = 0; p < planks; p++) {
      const x0 = (p / planks) * s;
      const shade = 0.82 + r() * 0.3;
      const c = new THREE.Color(base).multiplyScalar(shade);
      ctx.fillStyle = `#${c.getHexString()}`;
      ctx.fillRect(x0, 0, s / planks, s);
      // Grain lines.
      for (let g = 0; g < 18; g++) {
        ctx.strokeStyle = g % 3 === 0 ? 'rgba(40,22,10,0.28)' : 'rgba(255,225,180,0.11)';
        ctx.lineWidth = 0.7 + r() * 1.4;
        ctx.beginPath();
        const gx = x0 + r() * (s / planks);
        ctx.moveTo(gx, 0);
        for (let y = 0; y <= s; y += 16) ctx.lineTo(gx + Math.sin(y * 0.06 + g) * 2.2 + (r() - 0.5) * 1.5, y);
        ctx.stroke();
      }
      // Knots.
      if (r() > 0.45) {
        const kx = x0 + (s / planks) * (0.3 + r() * 0.4), ky = r() * s;
        ctx.strokeStyle = dark;
        ctx.globalAlpha = 0.55;
        for (let k = 0; k < 4; k++) { ctx.beginPath(); ctx.ellipse(kx, ky, 2 + k * 1.6, 4 + k * 2.5, 0.2, 0, Math.PI * 2); ctx.stroke(); }
        ctx.globalAlpha = 1;
      }
      // Seams between planks.
      ctx.fillStyle = dark;
      ctx.fillRect(x0, 0, 2, s);
    }
    // Nail heads near plank ends.
    ctx.fillStyle = 'rgba(30,28,26,0.7)';
    for (let p = 0; p < planks; p++) for (const y of [12, s - 12]) {
      ctx.beginPath(); ctx.arc((p + 0.5) * (s / planks), y, 2.2, 0, Math.PI * 2); ctx.fill();
    }
  });
}

function stoneTexture() {
  return canvasTexture(256, (ctx, s) => {
    const r = rng(3319);
    ctx.fillStyle = '#6c7374';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 2600; i++) {
      const g = 75 + Math.floor(r() * 95);
      ctx.fillStyle = `rgba(${g},${g + 3},${g + 4},${0.25 + r() * 0.5})`;
      const rad = 0.5 + r() * (r() > 0.9 ? 5 : 1.8);
      ctx.beginPath(); ctx.arc(r() * s, r() * s, rad, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 22; i++) {
      ctx.strokeStyle = 'rgba(25,30,31,0.42)';
      ctx.lineWidth = 0.7 + r();
      ctx.beginPath();
      let x = r() * s, y = r() * s;
      ctx.moveTo(x, y);
      for (let k = 0; k < 5; k++) { x += (r() - 0.5) * 38; y += (r() - 0.5) * 38; ctx.lineTo(x, y); }
      ctx.stroke();
    }
  });
}

function buildCrate() {
  const g = new THREE.Group();
  const tex = woodTexture('#b0814f', '#5b391e', 5);
  const side = new THREE.MeshStandardMaterial({ map: tex, color: 0xffffff, roughness: 0.86 });
  const frame = new THREE.MeshStandardMaterial({ color: 0x76502e, roughness: 0.9 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.86, 0.9), side);
  body.castShadow = body.receiveShadow = true;
  g.add(body);
  const t = 0.075, half = 0.46;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(t, 0.94, t), frame);
    post.position.set(sx * half, 0, sz * half); g.add(post);
  }
  for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.99, t, t), frame);
    rail.position.set(0, sy * 0.44, sz * half); g.add(rail);
  }
  for (const sy of [-1, 1]) for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(t, t, 0.99), frame);
    rail.position.set(sx * half, sy * 0.44, 0); g.add(rail);
  }
  // Diagonal brace on the front and back faces.
  for (const sz of [-1, 1]) {
    const brace = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.18, 0.045), frame);
    brace.position.set(0, 0, sz * 0.458);
    brace.rotation.z = sz * 0.76;
    g.add(brace);
  }
  return g;
}

function buildBarrel() {
  const g = new THREE.Group();
  const pts = [];
  const H = 0.98, R = 0.43;
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    const y = -H / 2 + t * H;
    const bulge = 1 - Math.pow(Math.abs(t - 0.5) * 2, 2) * 0.16;
    pts.push(new THREE.Vector2(Math.max(0.001, R * bulge), y));
  }
  const tex = woodTexture('#9a6a3d', '#4b2d16', 10);
  tex.repeat.set(3, 1.2);
  const bodyMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82 });
  const body = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), bodyMat);
  g.add(body);
  const hoopMat = new THREE.MeshStandardMaterial({ color: 0x3d4348, metalness: 0.85, roughness: 0.38 });
  for (const y of [-0.36, -0.17, 0.17, 0.36]) {
    const t = (y + H / 2) / H;
    const bulge = 1 - Math.pow(Math.abs(t - 0.5) * 2, 2) * 0.16;
    const hoop = new THREE.Mesh(new THREE.TorusGeometry(R * bulge + 0.008, 0.022, 8, 36), hoopMat);
    hoop.rotation.x = Math.PI / 2; hoop.position.y = y; g.add(hoop);
  }
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.03, 28), new THREE.MeshStandardMaterial({ map: tex, color: 0xb98c5d, roughness: 0.9 }));
  lid.position.y = 0.475; g.add(lid);
  return g;
}

function buildDriftwood() {
  const g = new THREE.Group();
  const tex = woodTexture('#8b7052', '#3c2b1c', 5);
  tex.repeat.set(2, 0.6);
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.93 });
  const log = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.15, 2.25, 9), mat);
  log.rotation.z = Math.PI / 2; g.add(log);
  const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.085, 0.52, 7), mat);
  stub.position.set(0.35, 0.2, 0.04); stub.rotation.set(0.25, 0, -0.72); g.add(stub);
  const stub2 = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.07, 0.42, 7), mat);
  stub2.position.set(-0.52, -0.12, 0.08); stub2.rotation.set(-0.3, 0.4, 0.95); g.add(stub2);
  const back = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.095, 1.25, 8), mat);
  back.position.set(0.1, 0.03, -0.16); back.rotation.set(0.1, 0.16, Math.PI / 2 + 0.07); g.add(back);
  return g;
}

function buildGlassFloat() {
  const g = new THREE.Group();
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0x49c6b3, roughness: 0.08, metalness: 0.0, clearcoat: 1.0, clearcoatRoughness: 0.06,
    transparent: true, opacity: 0.80, envMapIntensity: 1.2, emissive: 0x0d4f47, emissiveIntensity: 0.35,
  });
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.305, 32, 22), glass);
  g.add(sphere);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), new THREE.MeshStandardMaterial({ color: 0xdaf3dc, roughness: 0.7, emissive: 0x2e5d50, emissiveIntensity: 0.4 }));
  core.position.set(0.04, 0.09, 0.05); g.add(core);
  const ropeMat = new THREE.MeshStandardMaterial({ color: 0xb79a6c, roughness: 0.95 });
  for (const y of [-0.13, 0.13]) {
    const band = new THREE.Mesh(new THREE.TorusGeometry(Math.sqrt(Math.max(0.01, 0.31 * 0.31 - y * y)) + 0.005, 0.018, 7, 30), ropeMat);
    band.rotation.x = Math.PI / 2; band.position.y = y; g.add(band);
  }
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.085, 0.09, 12), new THREE.MeshStandardMaterial({ color: 0x6f5435, roughness: 0.9 }));
  cap.position.y = 0.31; g.add(cap);
  return g;
}

function buildCannonball() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x2b3036, metalness: 0.82, roughness: 0.34 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.28, 32, 22), mat);
  g.add(ball);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.283, 0.006, 6, 36), new THREE.MeshStandardMaterial({ color: 0x515a63, metalness: 0.9, roughness: 0.3 }));
  ring.rotation.x = Math.PI / 2; g.add(ring);
  return g;
}

function buildGranite() {
  const g = new THREE.Group();
  const tex = stoneTexture();
  const mat = new THREE.MeshStandardMaterial({ map: tex, color: 0xbfc6c6, roughness: 0.96, flatShading: true });
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.66, 1), mat);
  rock.scale.set(1.0, 0.68, 0.82); g.add(rock);
  return g;
}

function buildAnchor() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x353b40, metalness: 0.8, roughness: 0.48 });
  const rust = new THREE.MeshStandardMaterial({ color: 0x5e412f, metalness: 0.35, roughness: 0.8 });
  const shank = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.10, 1.55, 12), mat);
  g.add(shank);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.055, 10, 24), rust);
  ring.position.y = 0.88; g.add(ring);
  const stock = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.95, 10), mat);
  stock.rotation.z = Math.PI / 2; stock.position.y = 0.55; g.add(stock);
  for (const sx of [-1, 1]) {
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), mat);
    sphere.position.set(sx * 0.48, 0.55, 0); g.add(sphere);
  }
  // Curved arms and palms.
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.76, 0.16, 0), new THREE.Vector3(-0.64, -0.42, 0), new THREE.Vector3(-0.28, -0.72, 0),
    new THREE.Vector3(0, -0.78, 0), new THREE.Vector3(0.28, -0.72, 0), new THREE.Vector3(0.64, -0.42, 0),
    new THREE.Vector3(0.76, 0.16, 0),
  ]);
  const arms = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.085, 10, false), mat);
  g.add(arms);
  for (const sx of [-1, 1]) {
    const palm = new THREE.Mesh(new THREE.ConeGeometry(0.23, 0.42, 4), mat);
    palm.position.set(sx * 0.8, 0.25, 0);
    palm.rotation.z = sx * -0.2;
    palm.scale.z = 0.55;
    g.add(palm);
  }
  g.rotation.z = 0.0;
  return g;
}

/**
 * Catalog entries carry their own physical properties. Density (mass / volume)
 * is the only thing that decides whether an object floats; size + drag decide how fast it moves.
 */
export const OBJECT_DEFS = [
  {
    type: 'crate', name: 'Crate', blurb: 'Dry goods box', shape: 'box', mass: 310,
    halfExtents: [0.49, 0.47, 0.49], packing: 1.0, dragArea: 0.9, dragCoef: 0.9, build: buildCrate,
  },
  {
    type: 'barrel', name: 'Barrel', blurb: 'Oak cask', shape: 'box', mass: 265,
    halfExtents: [0.42, 0.49, 0.42], packing: 0.76, dragArea: 0.78, dragCoef: 0.85, build: buildBarrel,
  },
  {
    type: 'driftwood', name: 'Driftwood', blurb: 'Long and light', shape: 'box', mass: 100,
    halfExtents: [1.18, 0.17, 0.26], packing: 0.72, dragArea: 0.72, dragCoef: 1.0, build: buildDriftwood,
  },
  {
    type: 'glass', name: 'Glass float', blurb: 'Sealed buoy', shape: 'sphere', radius: 0.305, mass: 55,
    dragArea: 0.29, dragCoef: 0.55, build: buildGlassFloat,
  },
  {
    type: 'cannonball', name: 'Cannonball', blurb: 'Solid iron', shape: 'sphere', radius: 0.28, mass: 700,
    dragArea: 0.246, dragCoef: 0.5, build: buildCannonball,
  },
  {
    type: 'granite', name: 'Granite', blurb: 'Dense boulder', shape: 'box', mass: 2150,
    halfExtents: [0.61, 0.43, 0.51], packing: 0.78, dragArea: 0.95, dragCoef: 0.85, build: buildGranite,
  },
  {
    type: 'anchor', name: 'Anchor', blurb: 'Cast iron', shape: 'box', mass: 950,
    halfExtents: [0.62, 0.86, 0.2], packing: 0.34, dragArea: 1.05, dragCoef: 0.9, build: buildAnchor,
  },
];

export function objectSpec(def) {
  if (def.shape === 'sphere') {
    const volume = (4 / 3) * Math.PI * Math.pow(def.radius, 3);
    return { volume, density: def.mass / volume, radius: def.radius };
  }
  const [hx, hy, hz] = def.halfExtents;
  const volume = 8 * hx * hy * hz * def.packing;
  return { volume, density: def.mass / volume, radius: Math.hypot(hx, hy, hz) };
}

export { WATER_DENSITY };

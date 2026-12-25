/**
 * View culling — the world is loaded by view, not by map.
 *
 * Every distinct part of the world (each island, each kelp or reef patch, each fish
 * school, the jellyfish drift and the seabed) registers itself here with a world-space
 * bounding sphere and a callback that shows or hides it. Once per frame, after the
 * camera has moved, the camera's view volume is built once and every part is tested
 * against its six sides:
 *
 *   - in view  → the part is woken up: shown and (where the part has a per-frame
 *                simulation, like fish schools or kelp sway) updated as normal;
 *   - out of view → the part goes to pending: hidden from the scene, and its per-frame
 *                work is skipped. It keeps its data, so it costs nothing until the
 *                camera turns back toward it.
 *
 * Whichever side the camera looks from — ahead, astern, abeam, from beneath the sea
 * or high above it — only the parts on screen are drawn. Visibility flags are only
 * written when a part actually changes state, so steady frames do no extra work.
 */
import * as THREE from 'three';

export function createViewCuller() {
  const frustum = new THREE.Frustum();
  const projScreen = new THREE.Matrix4();
  const entries = [];
  const stats = {
    parts: 0, visible: 0, pending: 0, toggles: 0, woke: 0, slept: 0, frame: 0,
    island: 0, kelp: 0, reef: 0, school: 0, jellies: 0, seabed: 0,
  };
  let frameNo = 0;

  /**
   * Register a part of the world.
   *   name    label for debugging / stats
   *   kind    'island' | 'kelp' | 'reef' | 'school' | 'jellies' | 'seabed'
   *   sphere  THREE.Sphere, or a function returning one, in world space
   *   apply   (on) => void — show/hide the part's object (sets .visible)
   *   active  optional () => boolean — extra gate, e.g. only below the waterline
   *   gate    optional () => boolean — draw gate (graphics quality, above-water hiding):
   *           when it returns false the part is still in view (`entry.on` stays true and
   *           its simulation keeps running), it is just not drawn
   * The returned entry's `on` field is the part's current view state (true = in view);
   * `shown` is whether it is actually drawn this frame.
   */
  function add({ name = '', kind = 'part', sphere, apply, active = null, gate = null }) {
    const e = { name, kind, sphere, apply, active, gate, on: undefined, shown: undefined };
    entries.push(e);
    stats.parts = entries.length;
    return e;
  }

  /** Rebuild the camera's view volume and wake / sleep each part as needed. */
  function update(camera) {
    if (!camera) return stats;
    camera.updateMatrixWorld();
    projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projScreen);
    frameNo++;

    let visible = 0, pending = 0, woke = 0, slept = 0;
    for (const e of entries) {
      const s = typeof e.sphere === 'function' ? e.sphere() : e.sphere;
      const on = (!e.active || e.active()) && !!s && s.radius > 0 && frustum.intersectsSphere(s);
      if (on !== e.on) {
        if (on) woke++;
        else if (e.on !== undefined) slept++;
        e.on = on;
      }
      // Drawn only when in view and not held back by the draw gate; apply runs on change.
      const shown = on && (!e.gate || e.gate());
      if (shown !== e.shown) {
        e.shown = shown;
        e.apply(shown);
      }
      if (shown) visible++; else pending++;
    }
    stats.visible = visible; stats.pending = pending;
    stats.woke = woke; stats.slept = slept;
    stats.toggles += woke + slept;
    stats.frame = frameNo;
    for (const k of ['island', 'kelp', 'reef', 'school', 'jellies', 'seabed']) stats[k] = 0;
    for (const e of entries) if (e.on) { const k = stats[e.kind]; if (k !== undefined) stats[e.kind] = k + 1; }
    return stats;
  }

  /** True when a world-space bounding sphere is inside the view volume built this frame. */
  function inView(sphere) {
    return !!sphere && sphere.radius > 0 && frustum.intersectsSphere(sphere);
  }

  return {
    add,
    update,
    inView,
    frustum,
    entries,
    stats,
  };
}

/** One shared culler for the game: modules register their parts, the frame loop runs it. */
export const view = createViewCuller();

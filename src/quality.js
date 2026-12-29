/**
 * Graphics quality: Low / Medium / High presets plus an Auto tier that picks its own.
 *
 *   Low     every optimisation at once: adaptive render scale (drops toward half
 *           resolution when frames run slow), no anti-aliasing (decided when the
 *           renderer is created, so it applies on the next load), light fog (no fog
 *           pass in clear air, 6 march steps in rain and storm), about 40% of the
 *           spray particles and every other hull station, only the nearest kelp,
 *           no kelp or reef drawn while the camera is above the opaque surface,
 *           half the rain streaks and reef bubbles, half the marine snow, a smaller
 *           reflection target and cheaper underwater shafts with no water sheet.
 *   Medium  sits in between: 67-100% render scale, 8 fog steps, 70% spray, near and
 *           middle kelp (no far kelp), kelp hidden above water, 75% rain and
 *           bubbles, 75% snow, a 3/4 reflection target and lighter shafts.
 *   High    everything at full strength, exactly the classic look.
 *   Auto    starts from what the device looks like (phone / few cores / data saver
 *           begin lower, a desktop begins High), then watches the real frame time:
 *           frames that stay slow step the tier down, and a tier that turns out
 *           comfortably fast steps back up (once; if stepping up is slow again it
 *           stays put). The chosen mode is remembered in localStorage.
 *
 * The tier can change at any time: systems read `quality.preset` live (view gates,
 * fog steps, rain draw range, bubble and snow draw range, spray emission, shaft
 * resolution) or are updated through the bind() hooks (renderer size, spray, lens).
 */
import { clamp } from './math.js';

const STORE_KEY = 'riptide.graphics';
export const QUALITY_MODES = ['low', 'medium', 'high', 'auto'];
const ORDER = ['low', 'medium', 'high'];

export const PRESETS = {
  low: {
    label: 'Low',
    antialias: false,
    dprCap: 1.0, adaptive: true, startScale: 0.8, minScale: 0.5, maxScale: 1.0,
    fogClear: false, fogSteps: 6,
    sprayEmit: 0.42, sprayStride: 2,
    kelpLods: [true, false, false], kelpAbove: false, reefAbove: false,
    rainStreaks: 0.5, bubbles: 0.5, snow: 0.5,
    reflectionWidth: 384, rayScale: 0.34, lensSheet: false,
    shadow: 512, ao: 0.6, cloudSteps: 40,
  },
  medium: {
    label: 'Medium',
    antialias: true,
    dprCap: 1.25, adaptive: true, startScale: 1.0, minScale: 0.67, maxScale: 1.0,
    fogClear: true, fogSteps: 8,
    sprayEmit: 0.7, sprayStride: 1,
    kelpLods: [true, true, false], kelpAbove: false, reefAbove: true,
    rainStreaks: 0.75, bubbles: 0.75, snow: 0.75,
    reflectionWidth: 576, rayScale: 0.42, lensSheet: true,
    shadow: 1024, ao: 0.85, cloudSteps: 56,
  },
  high: {
    label: 'High',
    antialias: true,
    dprCap: 1.5, adaptive: false, startScale: 1, minScale: 1, maxScale: 1,
    fogClear: true, fogSteps: 12,
    sprayEmit: 1, sprayStride: 1,
    kelpLods: [true, true, true], kelpAbove: true, reefAbove: true,
    rainStreaks: 1, bubbles: 1, snow: 1,
    reflectionWidth: 768, rayScale: 0.5, lensSheet: true,
    shadow: 2048, ao: 1, cloudSteps: 72,
  },
};

// Frame-time thresholds (seconds per frame, averaged over a window of frames).
const WINDOW = 45;          // frames per measurement window
const WARMUP = 15;          // first frames of a window ignored (shader compile, uploads)
const WINDOW_TIME = 0.75;   // seconds: closes the window early on slow machines (45 frames at 60 fps)
const WARMUP_TIME = 0.25;   // seconds: warm-up ends after this long on slow machines (15 frames at 60 fps)
const SLOW_TIER = 0.034;    // below ~29 fps: step the Auto tier down
const FAST_TIER = 0.0115;   // above ~87 fps: Auto may step up toward its starting tier
const SLOW_SCALE = 0.027;   // below ~37 fps: lower the render scale
const FAST_SCALE = 0.0135;  // above ~74 fps: raise the render scale
const MAX_UPS = 3;

/** What the device looks like before a single frame has been measured. */
function deviceProfile() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = nav.userAgent || '';
  let coarse = false;
  try { coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); } catch { /* ignore */ }
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const cores = nav.hardwareConcurrency || 4;
  const mem = nav.deviceMemory || 4;
  const saveData = !!(nav.connection && nav.connection.saveData);
  return { mobile: mobileUA || (coarse && (nav.maxTouchPoints || 0) > 0), cores, mem, saveData };
}

export function detectStartTier() {
  const d = deviceProfile();
  if (d.saveData) return 'low';
  if (d.mobile) return d.cores >= 8 && d.mem >= 6 ? 'medium' : 'low';
  if (d.cores <= 4 || d.mem <= 4) return 'medium';
  return 'high';
}

function loadMode() {
  try {
    const v = window.localStorage.getItem(STORE_KEY);
    if (QUALITY_MODES.includes(v)) return v;
  } catch { /* storage unavailable */ }
  return 'auto';
}

function saveMode(mode) {
  try { window.localStorage.setItem(STORE_KEY, mode); } catch { /* ignore */ }
}

export function createQuality() {
  const mode0 = loadMode();
  const autoStart = detectStartTier();
  const dev = deviceProfile();

  const state = {
    mode: mode0,                 // what the player picked: low | medium | high | auto
    tier: mode0 === 'auto' ? autoStart : mode0,   // effective preset
    renderScale: 1,
    frameMs: 0,                  // last measured average frame time (ms)
    fps: 0,
    autoStart,
    autoCeiling: autoStart,      // highest tier Auto may climb to
    ups: 0,
    lockedUp: false,
    steps: 0,                    // automatic changes this session
  };
  let acc = 0, n = 0, cooldown = 0;
  let handlers = { onChange: null, onResize: null };

  const preset0 = PRESETS[state.tier];
  state.renderScale = preset0.adaptive ? preset0.startScale : 1;

  // Anti-aliasing is fixed when the WebGL context is created, so it is decided once
  // from the saved mode (Auto: phones and small devices go without it).
  const bootAntialias = state.mode === 'auto'
    ? !(dev.mobile && !(dev.cores >= 8 && dev.mem >= 6))
    : PRESETS[state.mode].antialias;

  function fire(what) {
    if (what === 'resize') handlers.onResize && handlers.onResize();
    handlers.onChange && handlers.onChange(info());
  }

  function applyTier(tier, how) {
    if (!PRESETS[tier] || tier === state.tier) return false;
    state.tier = tier;
    const p = PRESETS[tier];
    state.renderScale = p.adaptive ? p.startScale : 1;
    state.steps++;
    state.lastChange = how;
    acc = 0; n = 0; cooldown = 1;
    fire('tier');
    return true;
  }

  function info() {
    const p = PRESETS[state.tier];
    return {
      mode: state.mode, tier: state.tier, label: p.label, antialias: bootAntialias,
      renderScale: +state.renderScale.toFixed(2), dprCap: p.dprCap,
      frameMs: +state.frameMs.toFixed(1), fps: Math.round(state.fps),
      autoStart: state.autoStart, autoCeiling: state.autoCeiling,
      rendererAntialias: bootAntialias, scale: +state.renderScale.toFixed(2),
      preset: p, steps: state.steps,
    };
  }

  return {
    get mode() { return state.mode; },
    get tier() { return state.tier; },
    get preset() { return PRESETS[state.tier]; },
    get renderScale() { return state.renderScale; },
    get antialias() { return bootAntialias; },
    get state() { return state; },
    info,

    /** Wire the app's resize + apply hooks. */
    bind(h) { handlers = { ...handlers, ...h }; if (h.onChange) h.onChange(info()); },

    /** Pick a mode: low | medium | high | auto. Returns true when something changed. */
    setMode(mode) {
      if (!QUALITY_MODES.includes(mode)) return false;
      const was = `${state.mode}|${state.tier}|${state.renderScale}`;
      state.mode = mode;
      saveMode(mode);
      if (mode === 'auto') {
        state.autoCeiling = detectStartTier();
        state.ups = 0;
        state.lockedUp = false;
        acc = 0; n = 0; cooldown = 1;
        if (state.tier !== state.autoCeiling) applyTier(state.autoCeiling, 'auto');
        else fire('mode');
      } else {
        acc = 0; n = 0; cooldown = 1;
        if (state.tier !== mode) applyTier(mode, 'player');
        else fire('mode');
      }
      return was !== `${state.mode}|${state.tier}|${state.renderScale}`;
    },

    /**
     * Feed one frame's wall time (seconds, before clamping). Adjusts the render scale
     * on adaptive tiers and lets Auto step tiers from sustained slow / fast frames.
     */
    tick(frameDt) {
      if (!(frameDt > 0) || frameDt > 1.5) return;   // ignore tab restores and long stalls
      const p = PRESETS[state.tier];
      if (!p.adaptive && state.mode !== 'auto') return;
      // A slow machine can take well over half a second per frame. Those frames must
      // still count, or Auto would never step down from the tier that is too heavy for
      // it. The sample is capped so one huge hitch cannot dominate the window, and the
      // window also closes on elapsed time (WINDOW_MS) so a slow machine measures a whole
      // window in about a second instead of waiting for 45 glacial frames. At 60 fps the
      // two rules coincide and the measurement is the same 45-frame average as before.
      const sample = Math.min(frameDt, 0.5);
      acc += sample; n++;
      if (n < WARMUP && acc < WARMUP_TIME) return;
      if (n < WINDOW && acc < WINDOW_TIME) return;
      const avg = acc / n;
      acc = 0; n = 0;
      state.frameMs = avg * 1000;
      state.fps = 1 / avg;
      if (cooldown > 0) { cooldown--; return; }

      if (state.mode === 'auto') {
        const idx = ORDER.indexOf(state.tier);
        if (avg > SLOW_TIER && idx > 0) {
          // Stepping up earlier made frames slow again: keep that as the ceiling.
          if (state.ups > 0) { state.autoCeiling = state.tier; state.lockedUp = true; }
          applyTier(ORDER[idx - 1], 'auto');
          return;
        }
        if (avg > SLOW_TIER && idx === 0) state.lockedUp = true;
        if (avg < FAST_TIER && !state.lockedUp && state.ups < MAX_UPS && idx < ORDER.indexOf(state.autoCeiling)) {
          state.ups++;
          applyTier(ORDER[idx + 1], 'auto');
          return;
        }
      }

      // Adaptive resolution: only the active preset's own scale moves.
      const q = PRESETS[state.tier];
      if (q.adaptive) {
        let s = state.renderScale;
        if (avg > SLOW_SCALE) s *= 0.86;
        else if (avg < FAST_SCALE) s *= 1.06;
        s = clamp(s, q.minScale, q.maxScale);
        s = Math.round(s * 100) / 100;
        if (Math.abs(s - state.renderScale) >= 0.03) {
          state.renderScale = s;
          fire('resize');
        }
      }
    },
  };
}

/** The game's single quality controller (created when this module first loads). */
export const quality = createQuality();

/**
 * Live conditions: one slow cycle carries the sun from first light through a high
 * noon, a lingering golden hour and a full night, while a weather scheduler rolls
 * clear skies, rain and thunderstorms in and out on its own.
 *
 * Both channels can be taken over by hand at any moment (the Sun height slider, the
 * Weather switch, T or the debug API call hold() first). The cycle remembers where it
 * was, so pressing Live again resumes from the current sun and weather instead of
 * jumping back to where the automation had got to.
 */
import { clamp, smoothstep } from './math.js';

/** One full day, first light to first light, in real seconds. */
export const DAY_SECONDS = 420;

// Sun height over the cycle as [phase, sunControl] keys, where sunControl is the Sky
// slider's -1..1 value (0 is 4 degrees, 1 is 42, below -0.54 the night is fully in).
// Dawn and twilight get extra keys so the golden hour lingers instead of flashing by.
const SUN_KEYS = [
  [0.00, 0.02],   // first light
  [0.06, 0.30],
  [0.16, 0.62],
  [0.24, 0.88],   // high noon
  [0.34, 0.72],
  [0.44, 0.40],
  [0.50, 0.12],   // golden hour
  [0.56, -0.06],  // sunset
  [0.60, -0.28],  // dusk
  [0.67, -0.72],
  [0.71, -1.00],  // night
  [0.90, -1.00],
  [0.95, -0.55],  // pre-dawn
  [1.00, 0.02],
];

/** Sun height for a phase in 0..1 of the cycle, eased through each key. */
export function sunAtPhase(phase) {
  const p = phase - Math.floor(phase);
  for (let i = 1; i < SUN_KEYS.length; i++) {
    if (p <= SUN_KEYS[i][0]) {
      const [p0, v0] = SUN_KEYS[i - 1];
      const [p1, v1] = SUN_KEYS[i];
      return v0 + (v1 - v0) * smoothstep(p0, p1, p);
    }
  }
  return SUN_KEYS[SUN_KEYS.length - 1][1];
}

/**
 * Phase whose sun height is closest to value. When the value occurs twice in a cycle
 * (dawn and dusk, sunset and pre-dawn) the one nearest the hint wins, so resuming the
 * cycle from a held sun picks up its direction of travel instead of jumping a day.
 * The default hint (early morning) makes a fresh start rise toward midday when the
 * sun is up, and sink through sunset into night when it is already below the horizon.
 */
export function phaseAtSun(value, near = 0.05) {
  const N = 1440;
  let best = 0, bestCost = Infinity;
  for (let i = 0; i < N; i++) {
    const p = i / N;
    const cost = Math.abs(sunAtPhase(p) - value) + Math.abs(p - near) * 0.12;
    if (cost < bestCost) { bestCost = cost; best = p; }
  }
  return best;
}

// How long each weather holds, in seconds, and what it tends to turn into next.
const WEATHER_PLAN = {
  clear: { hold: [80, 160], next: [['rain', 0.6], ['storm', 0.15], ['clear', 0.25]] },
  rain: { hold: [55, 100], next: [['clear', 0.45], ['storm', 0.4], ['rain', 0.15]] },
  storm: { hold: [35, 70], next: [['rain', 0.5], ['clear', 0.5]] },
};

function holdFor(mode) {
  const [lo, hi] = (WEATHER_PLAN[mode] || WEATHER_PLAN.clear).hold;
  return lo + Math.random() * (hi - lo);
}

function pickNext(mode) {
  const plan = WEATHER_PLAN[mode] || WEATHER_PLAN.clear;
  let roll = Math.random();
  for (const [next, weight] of plan.next) {
    roll -= weight;
    if (roll <= 0) return next;
  }
  return plan.next[plan.next.length - 1][0];
}

export class Climate {
  constructor({ sun = 0.17, weather = 'clear' } = {}) {
    this.phase = phaseAtSun(sun);
    this.sun = clamp(sun, -1, 1);
    this.weather = weather;
    this.auto = true;
    this.timer = holdFor(weather);
    this.day = DAY_SECONDS;
  }

  /** Hand the conditions over to the player: both channels sit still until resume(). */
  hold() {
    this.auto = false;
  }

  /** Start the cycle again from the current sun height and weather mode. */
  resume(sun = this.sun, weather = this.weather) {
    this.phase = phaseAtSun(clamp(sun, -1, 1), this.phase);
    this.sun = clamp(sun, -1, 1);
    this.weather = weather;
    this.timer = holdFor(weather);
    this.auto = true;
  }

  get live() {
    return this.auto;
  }

  /** Next weather change due in this many seconds (0 while held). */
  get pending() {
    return this.auto ? Math.max(0, this.timer) : 0;
  }

  /**
   * Advance the live cycle. out.sun(value) is called every frame while the sun is
   * running; out.weather(mode) only when the scheduler turns the weather over.
   */
  update(dt, out = {}) {
    if (!this.auto) return;
    this.phase = (this.phase + dt / this.day) % 1;
    this.sun = sunAtPhase(this.phase);
    if (out.sun) out.sun(this.sun);
    this.timer -= dt;
    if (this.timer <= 0) {
      this.weather = pickNext(this.weather);
      this.timer = holdFor(this.weather);
      if (out.weather) out.weather(this.weather);
    }
  }
}

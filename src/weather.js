/**
 * Weather state machine: blends between Clear, Rain and Thunderstorm volumes.
 * Every system (sky, ocean, rain, lightning, audio) reads these smoothed
 * values, so weather changes roll in over a couple of seconds instead of
 * snapping, and everything stays inside the one live scene.
 */
import { clamp, damp } from './math.js';

export const WEATHER_MODES = ['clear', 'rain', 'storm'];

export const WEATHER_PRESETS = {
  clear: { mode: 'clear', label: 'Clear', rain: 0, storm: 0, overcast: 0, wind: 0.35, detail: 1 },
  rain: { mode: 'rain', label: 'Rain', rain: 0.92, storm: 0.28, overcast: 0.8, wind: 1.5, detail: 0.8 },
  storm: { mode: 'storm', label: 'Thunderstorm', rain: 1.0, storm: 1.0, overcast: 1.0, wind: 3.2, detail: 0.45 },
};

export class Weather {
  constructor(mode = 'clear') {
    const p = WEATHER_PRESETS[mode] || WEATHER_PRESETS.clear;
    this.mode = p.mode;
    this.rain = p.rain;
    this.storm = p.storm;
    this.overcast = p.overcast;
    this.wind = p.wind;
    this.detail = p.detail;
    this.target = { ...p };
    this.onChange = null;
  }

  set(mode, immediate = false) {
    const p = WEATHER_PRESETS[mode];
    if (!p) return false;
    const changed = p.mode !== this.mode;
    this.mode = p.mode;
    this.target = { ...p };
    if (immediate) {
      this.rain = p.rain; this.storm = p.storm; this.overcast = p.overcast;
      this.wind = p.wind; this.detail = p.detail;
    }
    if (changed) this.onChange?.(p.mode, this);
    return changed;
  }

  update(dt) {
    const t = this.target;
    // Slightly different rates: cloud deck rolls in first, rain follows, storm settles.
    this.overcast = damp(this.overcast, t.overcast, 0.9, dt);
    this.rain = damp(this.rain, t.rain, 1.25, dt);
    this.storm = damp(this.storm, t.storm, 0.85, dt);
    this.wind = damp(this.wind, t.wind, 0.8, dt);
    this.detail = damp(this.detail, t.detail, 0.8, dt);
    // Snap tiny residuals so "Clear" really reaches zero.
    if (Math.abs(this.rain - t.rain) < 1e-4) this.rain = t.rain;
    if (Math.abs(this.storm - t.storm) < 1e-4) this.storm = t.storm;
    if (Math.abs(this.overcast - t.overcast) < 1e-4) this.overcast = t.overcast;
  }

  /** 0..1 overall gloom used by sky palette, lights and water body colours. */
  get dark() {
    return clamp(this.storm * 0.86 + this.rain * 0.24, 0, 1);
  }

  /** Lightning only builds once the storm is well established. */
  get lightning() {
    return clamp((this.storm - 0.5) / 0.5, 0, 1);
  }

  get label() {
    return (WEATHER_PRESETS[this.mode] || WEATHER_PRESETS.clear).label;
  }
}

/**
 * Weather and sea sound. Two things play together:
 *
 *  - Recorded water layers (shipped in /sounds): a rolling swell bed, deep storm swell,
 *    foamy wave wash, airy wave whoosh, water lapping the hull, underwater bubbles, a sheet
 *    of rain and droplets landing on water, plus one-shot splashes for Churn and stirring.
 *    Recordings loop through a short equal-gain crossfade so swells breathe instead of
 *    clicking at the seam.
 *  - A WebAudio synth for everything that has to react continuously: stereo pink-noise
 *    rain hiss, mid roar, low rumble, a granular droplet-patter bed, a resonant wind band
 *    that opens as the wind rises, and the thunderclaps (peals, crack, sub-bass, reverb).
 *
 * Browsers only allow audio after a user gesture, so the context is created lazily in
 * unlock(). If audio is unavailable (or blocked) every call is a harmless no-op, the
 * synth still works, and the visual weather keeps working.
 */
import { clamp } from './math.js';

const SOUND_BASE = `${(import.meta.env && import.meta.env.BASE_URL) || '/'}sounds/`;

// Recordings used by the engine, keyed by role.
const SAMPLE_FILES = {
  swell: 'swell-rumble.mp3',      // slow ocean swell with deep rolling rumble
  deep: 'swell-deep.mp3',         // thick low swell body
  wash: 'wave-wash.mp3',          // foamy wave rushing over sand, long tail
  whoosh: 'wave-whoosh.mp3',      // airy wave crest
  lap: 'hull-lap.mp3',            // small ripples lapping a wooden hull
  bubbles: 'bubbles.mp3',         // underwater bubble texture
  rain: 'rain-sheet.mp3',         // steady light rain patter
  droplets: 'rain-droplets.mp3',  // small splashes across open water
  splashEntry: 'splash-entry.mp3',
  splashBurst: 'splash-burst.mp3',
  splashSlam: 'splash-slam.mp3',
  splashSoft: 'splash-soft.mp3',
};

// Looping layers: which bus each feeds and its trim gain before weather modulation.
const SAMPLE_LAYERS = [
  { key: 'swell', bus: 'sea', gain: 0.62, rate: 0.78, xf: 1.9 },
  { key: 'deep', bus: 'sea', gain: 0.46, rate: 0.64, xf: 1.5 },
  { key: 'wash', bus: 'sea', gain: 0.34, rate: 0.74, xf: 1.6 },
  { key: 'whoosh', bus: 'sea', gain: 0.36, rate: 0.82, xf: 1.5 },
  { key: 'lap', bus: 'sea', gain: 0.30, rate: 0.92, xf: 1.0 },
  { key: 'bubbles', bus: 'sea', gain: 0.50, rate: 0.62, xf: 1.2 },
  // The rain-on-a-sheet recording is very quiet (peak 0.06) so it is lifted here to sit
  // beside the other layers at an even loudness instead of vanishing under the synth.
  { key: 'rain', bus: 'rain', gain: 5.0, rate: 1.0, xf: 0.9 },
  { key: 'droplets', bus: 'rain', gain: 0.45, rate: 1.04, xf: 0.9 },
];

// One-shot splash recordings for the two interactive water moments.
const SPLASH_SETS = {
  churn: ['splashSlam', 'splashBurst', 'splashEntry'],
  light: ['splashSoft', 'splashEntry'],
  dive: ['splashEntry', 'splashSoft'],
  surface: ['splashSoft', 'splashEntry'],
};

/**
 * A seamlessly repeating sample layer: each voice plays the whole buffer once, fading in
 * at the head while the previous voice fades out at its tail, so the two crossfade across
 * the loop point. Voices are queued slightly ahead of the audio clock.
 */
function createLoopVoice(ctx, buffer, { rate = 1, crossfade = 1.2 } = {}) {
  const out = ctx.createGain();
  out.gain.value = 1;
  const dur = Math.max(0.5, buffer.duration / rate);
  const xf = Math.min(crossfade, dur * 0.32);
  const fadeIn = Math.min(1.3, dur * 0.4);
  let nextStart = 0;
  let started = false;

  const schedule = () => {
    if (ctx.state !== 'running') return;
    const now = ctx.currentTime;
    let guard = 0;
    while (nextStart < now + 0.8 && guard++ < 4) {
      const t0 = Math.max(nextStart, now + 0.04);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      const env = ctx.createGain();
      const rise = started ? xf : fadeIn;
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(1, t0 + rise);
      env.gain.setValueAtTime(1, t0 + Math.max(rise + 0.001, dur - xf));
      env.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      src.connect(env);
      env.connect(out);
      src.onended = () => { try { env.disconnect(); } catch { /* ignore */ } };
      src.start(t0);
      src.stop(t0 + dur + 0.05);
      nextStart = t0 + dur - xf;
      started = true;
    }
  };

  return { out, schedule };
}

export class WeatherAudio {
  constructor() {
    const w = typeof window !== 'undefined' ? window : {};
    this.supported = !!(w.AudioContext || w.webkitAudioContext);
    this.enabled = true;
    this.ctx = null;
    this.master = null;
    this.rainGain = null;
    this.rainLevel = 0;
    this.rainFilter = null;
    this.rainSource = null;
    this.patterSource = null;
    this.patterFilter = null;
    this.windGain = null;
    this.windFilter = null;
    this.reverb = null;
    this.thunderBus = null;
    this.thunders = 0;
    this.lastThunder = null;
    this.lastThunderAt = -1; // AudioContext clock time the last thunder begins
    this.unlockedAt = 0;
    this.error = null;
    this.wind = 0.35;
    this.storm = 0;
    this.sea = 1;
    this._seaDirty = true;
    // Sea bed bus (always-on swell) and the recorded water layers.
    this.seaGain = null;
    this.samples = {};
    this.sampleErrors = {};
    this.samplesReady = false;
    this.sampleLayers = [];
    this.sampleLayerMap = {};
    this._sampleLoad = null;
    this._loopTimer = null;
    this.splashes = 0;
    // Underwater: master low-pass muffle (0 above water .. 1 fully under) and the bubble bed.
    this.underwater = 0;
    this.underFilter = null;
  }

  get ready() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Call from a user gesture (pointerdown / keydown / button click). */
  unlock() {
    this.unlockedAt = (this.ctx && this.ctx.currentTime) || -1;
    if (!this.supported) return;
    try {
      if (!this.ctx) {
        this._build();
        this._applySampleLevels(this.ctx.currentTime, 0.6);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      if (this.rainGain && this.ctx) {
        const t = this.ctx.currentTime;
        this.rainGain.gain.setTargetAtTime(this._rainTarget(), t, 0.3);
        for (const f of this.rainFilters || []) f.frequency.setTargetAtTime(4800 + this.rainLevel * 4200, t, 0.4);
        this.patterSource?.playbackRate.setTargetAtTime(0.9 + this.rainLevel * 0.22, t, 0.4);
        this.patterFilter?.frequency.setTargetAtTime(2600 + this.rainLevel * 2200, t, 0.4);
      }
      // Start fetching/decoding the recorded water layers once there is a context to decode them.
      this._loadSamples();
    } catch (err) {
      this.error = String(err && err.message || err);
    }
  }

  _build() {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const sr = ctx.sampleRate;

    // Master chain: everything -> gentle compressor -> speakers.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 20;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.3;
    comp.connect(ctx.destination);

    const master = ctx.createGain();
    master.gain.value = this.enabled ? 0.9 : 0;
    // Everything passes through a low-pass that only closes while the camera is under
    // water (see setUnderwater); above the surface its cut-off is above hearing range.
    const underFilter = ctx.createBiquadFilter();
    underFilter.type = 'lowpass';
    underFilter.frequency.value = 20000;
    underFilter.Q.value = 0.5;
    master.connect(underFilter);
    underFilter.connect(comp);
    this.master = master;
    this.underFilter = underFilter;

    // Sea bus: the always-on ocean swell. Recorded sea layers attach here once decoded;
    // setRain() breathes its level with wave violence, wind and storm.
    const seaBus = ctx.createGain();
    seaBus.gain.value = 0;
    seaBus.connect(master);
    this.seaGain = seaBus;

    // ---- Generated buffers ----
    // 1) 3 s decorrelated stereo noise (Paul Kellet pink filter: a natural
    //    weather spectrum, far less hissy than raw white noise).
    const len = Math.floor(sr * 3);
    const buf = ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + w * 0.0990460;
        b1 = 0.96300 * b1 + w * 0.2965164;
        b2 = 0.57000 * b2 + w * 1.0526913;
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
      }
    }
    this.noise = buf;

    // 2) 4 s droplet-patter loop: thousands of tiny damped drops baked into a
    //    seamless buffer. This granular bed is what makes rain sound like drops
    //    landing on wood, canvas and water instead of a flat "shhh".
    const plen = Math.floor(sr * 4);
    const patter = ctx.createBuffer(2, plen, sr);
    for (let c = 0; c < 2; c++) {
      const d = patter.getChannelData(c);
      for (let k = 0; k < 3000; k++) {
        const start = Math.floor(Math.random() * plen);
        const crown = Math.random() < 0.15; // bigger plops off rails and canvas
        const f = crown ? 800 + Math.random() * 1400 : 1800 + Math.random() * 4200;
        const decay = crown ? 0.006 + Math.random() * 0.011 : 0.0016 + Math.random() * 0.0034;
        const amp = crown ? 0.45 + Math.random() * 0.5 : 0.1 + Math.random() * 0.3;
        const n = Math.min(plen, Math.ceil(decay * 6 * sr));
        const w = (2 * Math.PI * f) / sr;
        const phase = Math.random() * 6.28;
        for (let i = 0; i < n; i++) {
          const env = Math.exp(-i / (decay * sr));
          const ring = Math.sin(w * i + phase) * env;
          const click = i < 3 ? (Math.random() * 2 - 1) * 0.9 : 0;
          d[(start + i) % plen] += (ring + click) * amp * 0.22;
        }
      }
    }
    this.patter = patter;

    // 3) Thunder impulse response: 3.4 s of darkening, decaying stereo noise for
    //    the rolling open-air tail (ConvolverNode).
    const rlen = Math.floor(sr * 3.4);
    const ir = ctx.createBuffer(2, rlen, sr);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < rlen; i++) {
        const t = i / sr;
        const k = 0.05 + 0.42 * Math.exp(-t * 1.1); // closes down as the tail decays
        lp += k * ((Math.random() * 2 - 1) - lp);
        const fadeIn = Math.min(1, t / 0.03);
        d[i] = lp * Math.exp(-t * 1.35) * fadeIn * 0.6;
      }
    }

    // ---- Thunder reverb send ----
    if (typeof ctx.createConvolver === 'function') {
      const conv = ctx.createConvolver();
      conv.buffer = ir;
      const wet = ctx.createGain();
      wet.gain.value = 0.62;
      const send = ctx.createGain();
      send.gain.value = 1;
      send.connect(conv).connect(wet).connect(master);
      this.reverb = conv;
      this.thunderBus = send;
      this.thunderWet = wet;
    } else {
      this.thunderBus = ctx.createGain();
      this.thunderBus.connect(master);
    }

    // ---- Rain bed: layered so it reads as heavy weather, not filtered static ----
    const bus = ctx.createGain();
    bus.gain.value = 0;
    bus.connect(master);
    this.rainGain = bus;

    const panNode = (p) => {
      if (typeof ctx.createStereoPanner !== 'function') return null;
      const n = ctx.createStereoPanner();
      n.pan.value = p;
      return n;
    };
    const filt = (type, freq, q = 0.6, gainDb = 0) => {
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      if (gainDb) f.gain.value = gainDb;
      return f;
    };
    const source = (buffer, rate, offset) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer; s.loop = true; s.playbackRate.value = rate;
      s.start(0, offset);
      return s;
    };
    // Connect `tail`'s output into the rain bus, optionally through a panner.
    const toBus = (tail, pan) => {
      const p = panNode(pan);
      if (p) tail.connect(p).connect(bus); else tail.connect(bus);
    };

    // Bright hiss: two decorrelated chains panned left and right, each with its own
    // low-pass so the cut-off can open up as the rain gets heavier.
    this.rainFilters = [];
    for (const [pan, rate, offset, key] of [[-0.62, 0.97, 0.4, 'rainHissL'], [0.62, 1.03, 1.7, 'rainHissR']]) {
      const s = source(buf, rate, offset);
      const hp = filt('highpass', 900, 0.5);
      const body = filt('peaking', 2600, 0.8, 2.6);
      const lp = filt('lowpass', 6400, 0.45);
      const g = ctx.createGain(); g.gain.value = 0.24;
      s.connect(hp).connect(body).connect(lp).connect(g);
      toBus(g, pan);
      this[key] = g;
      this.rainFilters.push(lp);
    }
    this.rainFilter = this.rainFilters[0];

    // Mid roar: the body of rain on the sea and deck.
    this.rainSource = source(buf, 0.86, 0.9);
    {
      const bp = filt('bandpass', 480, 0.55);
      const g = ctx.createGain(); g.gain.value = 0.36;
      this.rainSource.connect(bp).connect(g);
      toBus(g, 0);
      this.rainRoar = g;
    }

    // Low rumble: distant sheets of rain and wind over open water.
    {
      const s = source(buf, 0.52, 2.1);
      const lp = filt('lowpass', 210, 0.6);
      const g = ctx.createGain(); g.gain.value = 0.32;
      s.connect(lp).connect(g);
      toBus(g, -0.15);
      this.rainRumble = g;
    }

    // Droplet patter bed.
    this.patterSource = source(patter, 0.95, 0.0);
    {
      const hp = filt('highpass', 500, 0.5);
      const lp = filt('lowpass', 3400, 0.5);
      const g = ctx.createGain(); g.gain.value = 0.46;
      this.patterSource.connect(hp).connect(lp).connect(g);
      toBus(g, 0.12);
      this.patterFilter = lp;
      this.rainPatter = g;
    }

    // Wind: a resonant band of noise that rises as the wind picks up.
    {
      const s = source(buf, 0.7, 1.2);
      const bp = filt('bandpass', 360, 1.3);
      const lp = filt('lowpass', 1200, 0.6);
      const g = ctx.createGain(); g.gain.value = 0.08;
      s.connect(bp).connect(lp).connect(g);
      toBus(g, 0);
      this.windFilter = bp;
      this.windGain = g;
    }

    // Slow gust swells: low-frequency oscillators gently breathe the layers.
    const lfo = (freq, depth, targets) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine'; osc.frequency.value = freq;
      const amp = ctx.createGain(); amp.gain.value = depth;
      osc.connect(amp);
      for (const p of targets) amp.connect(p);
      osc.start();
      return osc;
    };
    lfo(0.083, 0.12, [this.rainHissL.gain, this.rainHissR.gain]);
    lfo(0.047, 0.13, [this.rainRoar.gain]);
    lfo(0.117, 0.10, [this.rainPatter.gain]);
    lfo(0.031, 0.09, [this.rainRumble.gain]);
  }

  _rainTarget() {
    return clamp(this.rainLevel, 0, 1) ** 1.15 * 0.82;
  }

  /** Fetch and decode the recorded water layers; safe to call repeatedly. */
  _loadSamples() {
    if (this._sampleLoad || !this.ctx) return this._sampleLoad;
    const ctx = this.ctx;
    this._sampleLoad = Promise.all(Object.entries(SAMPLE_FILES).map(async ([key, file]) => {
      try {
        const res = await fetch(`${SOUND_BASE}${file}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        this.samples[key] = await new Promise((resolve, reject) => {
          ctx.decodeAudioData(data, resolve, (e) => reject(e || new Error('decode failed')));
        });
      } catch (err) {
        this.sampleErrors[key] = String((err && err.message) || err);
      }
    })).then(() => {
      this.samplesReady = true;
      this._startSampleLayers();
    });
    return this._sampleLoad;
  }

  /** Once the buffers are decoded, attach each looping layer to its bus and start it. */
  _startSampleLayers() {
    const ctx = this.ctx;
    if (!ctx || !this.samplesReady || this.sampleLayers.length) return;
    const buses = { sea: this.seaGain, rain: this.rainGain };
    for (const cfg of SAMPLE_LAYERS) {
      const buffer = this.samples[cfg.key];
      const bus = buses[cfg.bus];
      if (!buffer || !bus) continue;
      const voice = createLoopVoice(ctx, buffer, { rate: cfg.rate, crossfade: cfg.xf });
      voice.out.connect(bus);
      this.sampleLayerMap[cfg.key] = { voice, cfg };
      this.sampleLayers.push(voice);
    }
    this._applySampleLevels(ctx.currentTime, 0.8);
    this._loopTimer = window.setInterval(() => {
      for (const v of this.sampleLayers) v.schedule();
    }, 250);
    for (const v of this.sampleLayers) v.schedule();
  }

  /** Mix the recorded layers for the current sea state, wind and storm. */
  _applySampleLevels(t = this.ctx ? this.ctx.currentTime : 0, tc = 0.6) {
    if (!this.ctx) return;
    const seaN = clamp((this.sea ?? 1) / 2, 0, 1);
    const wn = clamp((this.wind ?? 0.35) / 3.2, 0, 1);
    const st = clamp(this.storm ?? 0, 0, 1);
    const u = clamp(this.underwater ?? 0, 0, 1);
    if (this.seaGain) this.seaGain.gain.setTargetAtTime((0.52 + 0.26 * seaN + 0.14 * st) * (1 - 0.28 * u), t, tc);
    this._seaDirty = false;
    // Above the surface (u = 0) every trim is exactly the open-air mix; below it the
    // surface layers pull back and the bubble bed comes forward.
    const trim = {
      swell: (0.74 + 0.26 * seaN) * (1 - 0.50 * u),
      deep: (0.55 + 0.45 * seaN + 0.20 * st) * (1 - 0.20 * u),
      wash: (0.52 + 0.48 * seaN + 0.24 * st) * (1 - 0.35 * u),
      whoosh: (0.40 + 0.34 * seaN + 0.34 * wn + 0.18 * st) * (1 - 0.40 * u),
      lap: (0.80 + 0.20 * seaN) * (1 - 0.85 * u),
      bubbles: 1 + 1.35 * u,
    };
    for (const [key, layer] of Object.entries(this.sampleLayerMap)) {
      layer.voice.out.gain.setTargetAtTime(layer.cfg.gain * (trim[key] ?? 1), t, tc);
    }
  }

  /** One-shot water splash for an interaction; `kind` is 'churn' (heavy) or 'light' (stir). */
  splash(kind = 'churn', power = 1) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.enabled || ctx.state !== 'running') return false;
    const choices = SPLASH_SETS[kind] || SPLASH_SETS.churn;
    const ready = choices.map((k) => this.samples[k]).filter(Boolean);
    if (!ready.length) return false;
    try {
      const buffer = ready[Math.floor(Math.random() * ready.length)];
      const when = ctx.currentTime + 0.01;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = 0.92 + Math.random() * 0.16;
      const length = buffer.duration / src.playbackRate.value;
      const g = ctx.createGain();
      const peak = clamp(0.42 * power, 0.05, 0.9);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(peak, when + 0.035);
      g.gain.exponentialRampToValueAtTime(0.0001, when + Math.min(length, 6));
      if (typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = (Math.random() * 2 - 1) * 0.45;
        g.connect(p).connect(this.master);
      } else {
        g.connect(this.master);
      }
      src.connect(g);
      src.start(when, Math.random() * 0.2);
      src.stop(when + length + 0.1);
      this.splashes++;
      return true;
    } catch (err) {
      this.error = String((err && err.message) || err);
      return false;
    }
  }

  /**
   * `level` 0..1 from the weather blend; optional `wind` (0..3.2+), `storm` (0..1)
   * and `sea` (wave violence, 0.05..2) bend the wind band, swell bed and rain.
   */
  setRain(level, wind = null, storm = null, sea = null) {
    const next = clamp(level, 0, 1);
    const w = wind ?? this.wind ?? 0.35;
    const st = storm ?? this.storm ?? 0;
    const s = sea ?? this.sea ?? 1;
    const changed = Math.abs(next - this.rainLevel) >= 0.002 || Math.abs(w - this.wind) >= 0.01
      || Math.abs(st - this.storm) >= 0.005 || Math.abs(s - this.sea) >= 0.005 || this._seaDirty;
    this.rainLevel = next;
    this.wind = w;
    this.storm = st;
    this.sea = s;
    if (!changed || !this.ctx || !this.rainGain) return;
    try {
      const t = this.ctx.currentTime;
      this.rainGain.gain.setTargetAtTime(this._rainTarget(), t, 0.5);
      // Heavier rain opens the filters and stirs the droplet bed a little faster.
      for (const f of this.rainFilters || []) f.frequency.setTargetAtTime(4800 + next * 4200, t, 0.5);
      this.patterFilter?.frequency.setTargetAtTime(2600 + next * 2200, t, 0.5);
      this.patterSource?.playbackRate.setTargetAtTime(0.9 + next * 0.22, t, 0.5);
      if (this.windGain && this.windFilter) {
        const wn = clamp(w / 3.2, 0, 1);
        this.windGain.gain.setTargetAtTime(0.08 + wn * wn * 0.95, t, 0.6);
        this.windFilter.frequency.setTargetAtTime(300 + wn * 430 + st * 110, t, 0.6);
      }
      this._applySampleLevels(t, 0.6);
    } catch { /* audio is best-effort */ }
  }

  /**
   * Underwater blend 0 (above the surface) .. 1 (fully under). Closes the master low-pass
   * so the surface world goes hollow and muffled, and brings the bubble bed forward.
   */
  setUnderwater(k) {
    const next = clamp(k, 0, 1);
    const prev = this.underwater;
    this.underwater = next;
    if (!this.ctx || !this.underFilter || Math.abs(next - prev) < 0.002) return;
    try {
      const t = this.ctx.currentTime;
      this.underFilter.frequency.setTargetAtTime(20000 * Math.pow(0.030, next), t, 0.09);
      this._applySampleLevels(t, 0.3);
    } catch { /* audio is best-effort */ }
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.master || !this.ctx) return;
    try {
      this.master.gain.setTargetAtTime(this.enabled ? 0.9 : 0, this.ctx.currentTime, 0.06);
    } catch { /* ignore */ }
  }

  /** One filtered noise peal: fast attack, exponential decay, closing low-pass. */
  _peal(when, { attack = 0.05, hold = 0.2, decay = 1.6, peak = 0.5, playRate = 0.6, f0 = 420, f1 = 90, q = 0.8, dest, offset = 0 }) {
    const ctx = this.ctx;
    const s = ctx.createBufferSource();
    s.buffer = this.noise; s.loop = true; s.playbackRate.value = playRate;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = q;
    lp.frequency.setValueAtTime(Math.max(40, f0), when);
    lp.frequency.exponentialRampToValueAtTime(Math.max(35, f1), when + attack + hold + decay * 0.8);
    const g = ctx.createGain();
    const p = Math.max(0.0005, peak);
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(p, when + attack);
    if (hold > 0) g.gain.exponentialRampToValueAtTime(Math.max(0.0004, p * 0.62), when + attack + hold);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0004, p * 0.3), when + attack + hold + decay * 0.45);
    g.gain.exponentialRampToValueAtTime(0.0001, when + attack + hold + decay);
    s.connect(lp).connect(g).connect(dest);
    s.start(when, offset % 2.5);
    s.stop(when + attack + hold + decay + 0.08);
  }

  /**
   * Schedule one thunderclap. `delay` seconds from now, `power` 0..1.2,
   * `distance` metres (controls how much crack versus rumble is heard),
   * `pan` -1..1 stereo position.
   */
  thunder({ delay = 0, power = 1, distance = 400, pan = 0 } = {}) {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.enabled || ctx.state !== 'running') return false;
    try {
      const when = ctx.currentTime + Math.max(0, delay) + 0.02;
      const close = clamp(1 - distance / 620, 0, 1); // 1 = overhead, 0 = far horizon
      const gainOut = clamp(0.35 + close * 0.75, 0.3, 1.15) * clamp(power, 0.3, 1.3);

      // Destination for this clap: stereo panner -> (dry master + reverb send).
      let dest = this.thunderBus || this.master;
      if (typeof ctx.createStereoPanner === 'function') {
        const outNode = ctx.createStereoPanner();
        outNode.pan.value = clamp(pan, -1, 1) * 0.75;
        outNode.connect(dest);
        dest = outNode;
      }

      // 1) Long rolling tail: dark low noise that swells twice as it drifts away.
      {
        const s = ctx.createBufferSource();
        s.buffer = this.noise; s.loop = true; s.playbackRate.value = 0.5 + Math.random() * 0.12;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass'; lp.Q.value = 0.7;
        const f0 = 150 + close * 120;
        lp.frequency.setValueAtTime(f0, when);
        lp.frequency.exponentialRampToValueAtTime(52, when + 4.5);
        const g = ctx.createGain();
        const peak = 0.72 * gainOut * (0.55 + 0.45 * (1 - close));
        const total = 3.6 + (1 - close) * 2.4;
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.75), when + 0.3 + (1 - close) * 0.3);
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), when + 0.8 + (1 - close) * 0.4);
        g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.5), when + total * 0.55);
        g.gain.exponentialRampToValueAtTime(0.0001, when + total);
        s.connect(lp).connect(g).connect(dest);
        s.start(when, Math.random() * 1.5);
        s.stop(when + total + 0.1);
      }

      // 2) Rolling peals: several overlapping claps that arrive like echoes and
      //    decay as the wave of sound rolls away.
      const peals = close > 0.45 ? 6 : 4;
      for (let i = 0; i < peals; i++) {
        const roll = i / Math.max(1, peals - 1);
        const t0 = when + (i === 0 ? 0 : 0.10 + roll * (1.0 + (1 - close) * 0.9) + Math.random() * 0.16);
        this._peal(t0, {
          attack: i === 0 ? 0.012 + (1 - close) * 0.16 : 0.05 + Math.random() * 0.22,
          hold: i === 0 ? 0.12 + Math.random() * 0.1 : 0.1 + Math.random() * 0.3,
          decay: (i === 0 ? 0.9 : 1.2) + Math.random() * 1.3 + (1 - close) * 0.8,
          peak: gainOut * (i === 0 ? 0.95 : 0.62) * (0.9 - roll * 0.42) * (0.85 + Math.random() * 0.3),
          playRate: (i === 0 ? 0.82 : 0.5 + Math.random() * 0.3) + close * 0.1,
          f0: (i === 0 ? 520 + close * 700 : 240 + Math.random() * 180) + close * 90,
          f1: 70 + Math.random() * 50 + (1 - close) * 30,
          q: 0.7 + Math.random() * 0.5,
          dest,
          offset: Math.random() * 2.5,
        });
      }

      // 3) Tear and crack for close strikes: two short fluttering bursts of bright
      //    noise that rip apart within the first moments of a near clap.
      if (close > 0.18) {
        const crackPeak = 0.8 * close * clamp(power, 0.4, 1.2);
        // A tearing "rip": band-passed noise with a rapidly fluttering envelope.
        {
          const s = ctx.createBufferSource();
          s.buffer = this.noise; s.loop = true; s.playbackRate.value = 1.25 + Math.random() * 0.25;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass'; bp.Q.value = 0.7;
          bp.frequency.setValueAtTime(1500 + close * 1800, when);
          bp.frequency.exponentialRampToValueAtTime(500, when + 0.7);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, when);
          let t = 0;
          const ripLen = 0.35 + close * 0.55;
          while (t < ripLen) {
            const burst = crackPeak * (0.35 + Math.random() * 0.65) * (1 - t / ripLen * 0.75);
            g.gain.setValueAtTime(Math.max(0.0005, burst), when + t);
            const gap = 0.012 + Math.random() * 0.05;
            g.gain.exponentialRampToValueAtTime(Math.max(0.0004, burst * 0.12), when + t + gap);
            t += gap + 0.008 + Math.random() * 0.03;
          }
          g.gain.exponentialRampToValueAtTime(0.0001, when + ripLen + 0.12);
          s.connect(bp).connect(g).connect(dest);
          s.start(when, Math.random() * 1.8);
          s.stop(when + ripLen + 0.2);
        }
        // The first hard crack(s): very short, high, staggered bursts.
        const cracks = 2 + Math.round(close * 2);
        for (let i = 0; i < cracks; i++) {
          const s = ctx.createBufferSource();
          s.buffer = this.noise; s.loop = true; s.playbackRate.value = 1.2 + Math.random() * 0.5;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass'; bp.Q.value = 0.5;
          const t0 = when + i * (0.018 + Math.random() * 0.03);
          bp.frequency.setValueAtTime(1000 + Math.random() * 1600 + close * 1500, t0);
          bp.frequency.exponentialRampToValueAtTime(600, t0 + 0.12);
          const g = ctx.createGain();
          const decay = 0.05 + Math.random() * 0.1;
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.exponentialRampToValueAtTime(Math.max(0.001, crackPeak * (i === 0 ? 1 : 0.6)), t0 + 0.003 + Math.random() * 0.004);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
          s.connect(bp).connect(g).connect(dest);
          s.start(t0, Math.random() * 1.8);
          s.stop(t0 + decay + 0.05);
        }
      }

      // 4) Sub-bass thump: a sine dropping from ~64 Hz to ~26 Hz, with a second
      //    softer swell later that lets the low end roll out rather than cut off.
      for (let i = 0; i < 2; i++) {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        const t0 = when + (i === 0 ? 0 : 0.45 + Math.random() * 0.3);
        const fhi = i === 0 ? 56 + 18 * close : 42 + 10 * close;
        osc.frequency.setValueAtTime(fhi, t0);
        osc.frequency.exponentialRampToValueAtTime(26, t0 + 1.2);
        const og = ctx.createGain();
        const oPeak = (i === 0 ? 0.62 : 0.34) * gainOut;
        og.gain.setValueAtTime(0.0001, t0);
        og.gain.exponentialRampToValueAtTime(Math.max(0.001, oPeak), t0 + 0.04 + (1 - close) * 0.1);
        og.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6 + i * 0.4);
        osc.connect(og).connect(dest);
        osc.start(t0);
        osc.stop(t0 + 2.1 + i * 0.4);
      }

      this.thunders++;
      const startAt = when;
      this.lastThunder = { at: startAt, delay: Math.max(0, delay), power, distance, close };
      this.lastThunderAt = startAt;
      return true;
    } catch (err) {
      this.error = String(err && err.message || err);
      return false;
    }
  }
}

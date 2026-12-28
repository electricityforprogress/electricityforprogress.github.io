/**
 * js/factoryPresets.js
 * bioListener Curated Factory Voice Bank & Guest Artist Preset Loader
 *
 * Architecture:
 * - Read-only Factory Voice Bank organized into 6 musical categories for
 *   immediate playability on raw plant biodata (fast attacks everywhere except
 *   explicit Ambient & Pads; `stealMode: 'env'` so notes ring out naturally).
 * - Optional static Guest Artist bank loaded from `./presets/artist-presets.json`
 *   so Lincoln Center atrium artists' patches are available to all live listeners
 *   AND during post-installation historical CSV playback.
 * - Loads immediately after `js/globals.js` and populates `window.FACTORY_CHANNEL_PRESETS`,
 *   `window.FACTORY_PRESET_CATEGORIES`, `window.ARTIST_CHANNEL_PRESETS`, and
 *   `window.loadArtistPresetBank()`.
 */
(function (window) {
  'use strict';

  const FACTORY_PRESET_CATEGORIES = [
    { id: 'starter',  label: 'Starter Bases' },
    { id: 'bells',    label: 'Bells & Plucks' },
    { id: 'keys',     label: 'Keys & Chords' },
    { id: 'acid',     label: 'Acid & Grit' },
    { id: 'ambient',  label: 'Ambient & Pads' },
    { id: 'rhythm',   label: 'Rhythm & Texture' }
  ];

  const DEFAULT_VIZ_CONFIG = { zoom: 500, smooth: 0.05, freeze: false };

  function buildVoiceParams(overrides = {}) {
    const base = window.defaultParams
      ? JSON.parse(JSON.stringify(window.defaultParams))
      : {
          mixVol: 0.60, muted: false,
          voices: 5, stealMode: 'env', steal: 'env', legato: 0, glide: 0.0,
          sources: { osc1: { type: 'sawtooth', level: 1.0 }, noise: { level: 0.0 } },
          filter: { cutoff: 4000, res: 2.0 },
          lfo:       { shape: 'sine', rate: 2.0, rateMode: 'lo', depth: 0 },
          pitchLfo:  { shape: 'sine', rate: 2.0, rateMode: 'lo', depth: 0 },
          filterLfo: { shape: 'sine', rate: 2.0, rateMode: 'lo', depth: 0 },
          ampLfo:    { shape: 'sine', rate: 2.0, rateMode: 'lo', depth: 0 },
          env:       { atk: 0.01, dec: 0.12, sus: 1.0, rel: 0.12, amt: 0.5, timeMode: 'norm' },
          pitchEnv:  { atk: 0.0, dec: 0.0, sus: 0.0, rel: 0.0, amt: 0.0, timeMode: 'norm' },
          filterEnv: { atk: 0.02, dec: 0.18, sus: 0.75, rel: 0.22, amt: 0.35, timeMode: 'norm' },
          ampEnv:    { atk: 0.01, dec: 0.12, sus: 1.0, rel: 0.12, amt: 1.0, timeMode: 'norm' },
          fx: { drv: 0, drvGrit: 10, drvTone: 2000, drvLvl: 1.0, dly: 0, rev: 0 },
          wiggle: { enabled: false, cc: 74, range: 1.0, offset: 0.0, smooth: 0.5, target: 'filter.cutoff' },
          threshold: 2.0, threshMax: 5.0, noiseFloor: 0.1, density: 100, quantize: 0,
          sampleSize: 40, minNote: 36, maxNote: 84, velMin: 60, velMax: 110,
          spread: 75, durMult: 1.0, scaleRoot: 0, scaleType: 'chromatic',
          activeScaleBits: new Array(12).fill(true)
        };

    // Default to envelope steal so notes finish naturally rather than clicking off
    base.stealMode = 'env';
    base.steal = 'env';

    const next = Object.assign({}, base, overrides);
    if (overrides.stealMode !== undefined && overrides.steal === undefined) {
      next.steal = overrides.stealMode;
    }

    const nestedKeys = [
      'sources', 'filter',
      'lfo', 'pitchLfo', 'filterLfo', 'ampLfo',
      'env', 'pitchEnv', 'filterEnv', 'ampEnv',
      'fx', 'wiggle'
    ];
    for (let i = 0; i < nestedKeys.length; i++) {
      const k = nestedKeys[i];
      if (overrides[k] && typeof overrides[k] === 'object') {
        next[k] = Object.assign({}, base[k] || {}, JSON.parse(JSON.stringify(overrides[k])));
        if (k === 'sources') {
          next.sources.osc1 = Object.assign({}, base.sources.osc1, overrides.sources.osc1 || {});
          next.sources.noise = Object.assign({}, base.sources.noise, overrides.sources.noise || {});
        }
      }
    }

    if (typeof window.normalizeScaleParams === 'function') {
      window.normalizeScaleParams(next);
    }
    return next;
  }

  function makePreset(category, description, overrides, extra = {}) {
    return {
      category,
      description,
      author: extra.author || 'Electricity for Progress',
      isFactory: true,
      params: buildVoiceParams(overrides),
      config: Object.assign({}, DEFAULT_VIZ_CONFIG, extra.config || {})
    };
  }

  // =========================================================================
  // CURATED FACTORY VOICE BANK (22 PLAYABLE, KNOWABLE VOICES)
  // =========================================================================
  const FACTORY_CHANNEL_PRESETS = {
    // --- 1. STARTER BASES (clean, snappy starting points for dialing your own sound) ---
    'Warm Sine': makePreset('starter', 'Pure, snappy sine base with soft hall tail', {
      mixVol: 0.72, voices: 6, stealMode: 'env', legato: 0, glide: 0.02,
      minNote: 48, maxNote: 84, durMult: 0.9,
      sources: { osc1: { type: 'sine', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 4200, res: 1.2 },
      ampEnv: { atk: 0.012, dec: 0.25, sus: 0.55, rel: 0.65, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.2, sus: 0.7, rel: 0.4, amt: 0.15, timeMode: 'norm' },
      fx: { drv: 0.0, drvGrit: 8, drvTone: 2400, drvLvl: 1.0, dly: 0.10, rev: 0.24 }
    }),

    'Soft Triangle': makePreset('starter', 'Warm, rounded triangle starter voice', {
      mixVol: 0.68, voices: 6, stealMode: 'env', legato: 0, glide: 0.02,
      minNote: 48, maxNote: 84, durMult: 0.85,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 3400, res: 1.8 },
      ampEnv: { atk: 0.01, dec: 0.28, sus: 0.45, rel: 0.55, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.25, sus: 0.5, rel: 0.45, amt: 0.30, timeMode: 'norm' },
      fx: { drv: 0.0, drvGrit: 10, drvTone: 2200, drvLvl: 1.0, dly: 0.12, rev: 0.22 }
    }),

    'Clean Saw': makePreset('starter', 'Open analog sawtooth base ready for sculpting', {
      mixVol: 0.58, voices: 6, stealMode: 'env', legato: 0, glide: 0.01,
      minNote: 44, maxNote: 80, durMult: 0.85,
      sources: { osc1: { type: 'sawtooth', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 2600, res: 2.2 },
      ampEnv: { atk: 0.01, dec: 0.24, sus: 0.55, rel: 0.42, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.28, sus: 0.45, rel: 0.35, amt: 0.35, timeMode: 'norm' },
      fx: { drv: 0.04, drvGrit: 12, drvTone: 2400, drvLvl: 1.0, dly: 0.12, rev: 0.20 }
    }),

    'Basic Square': makePreset('starter', 'Woody hollow square starter voice', {
      mixVol: 0.56, voices: 6, stealMode: 'env', legato: 0, glide: 0.01,
      minNote: 44, maxNote: 80, durMult: 0.8,
      sources: { osc1: { type: 'square', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 2100, res: 2.4 },
      ampEnv: { atk: 0.01, dec: 0.22, sus: 0.50, rel: 0.38, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.24, sus: 0.40, rel: 0.30, amt: 0.35, timeMode: 'norm' },
      pitchLfo: { shape: 'sine', rate: 3.8, rateMode: 'lo', depth: 0.04 },
      fx: { drv: 0.03, drvGrit: 10, drvTone: 2000, drvLvl: 1.0, dly: 0.14, rev: 0.20 }
    }),

    // --- 2. BELLS & PLUCKS (responsive acoustic-style percussion, mallets & chimes) ---
    'Vibes': makePreset('bells', 'Warm jazz vibraphone with gentle motor tremolo', {
      mixVol: 0.72, voices: 6, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 53, maxNote: 86, durMult: 1.15,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 3100, res: 1.6 },
      ampEnv: { atk: 0.008, dec: 0.75, sus: 0.12, rel: 1.85, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.32, sus: 0.20, rel: 0.85, amt: 0.42, timeMode: 'norm' },
      ampLfo: { shape: 'sine', rate: 5.2, rateMode: 'lo', depth: 0.24 },
      fx: { drv: 0.0, drvGrit: 8, drvTone: 2600, drvLvl: 1.0, dly: 0.18, rev: 0.42 }
    }),

    'Tubular Bells': makePreset('bells', 'Resonant cathedral chime with long harmonic ring', {
      mixVol: 0.64, voices: 6, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 55, maxNote: 88, durMult: 1.35,
      sources: { osc1: { type: 'square', level: 0.9 }, noise: { level: 0.03 } },
      filter: { cutoff: 2900, res: 6.2 },
      ampEnv: { atk: 0.006, dec: 1.15, sus: 0.06, rel: 2.65, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.55, sus: 0.15, rel: 1.40, amt: 0.58, timeMode: 'norm' },
      pitchEnv: { atk: 0.006, dec: 0.045, sus: 0.0, rel: 0.04, amt: 0.08, timeMode: 'norm' },
      ampLfo: { shape: 'sine', rate: 2.6, rateMode: 'lo', depth: 0.14 },
      fx: { drv: 0.04, drvGrit: 12, drvTone: 3800, drvLvl: 1.0, dly: 0.26, rev: 0.56 }
    }),

    'Kalimba': makePreset('bells', 'Snappy wooden thumb-piano pluck for active plants', {
      mixVol: 0.70, voices: 6, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 55, maxNote: 86, durMult: 0.55,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.02 } },
      filter: { cutoff: 2600, res: 3.4 },
      ampEnv: { atk: 0.006, dec: 0.26, sus: 0.04, rel: 0.65, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.16, sus: 0.10, rel: 0.35, amt: 0.62, timeMode: 'norm' },
      fx: { drv: 0.05, drvGrit: 14, drvTone: 2800, drvLvl: 1.0, dly: 0.24, rev: 0.28 }
    }),

    'Soft Plucks': makePreset('bells', 'Responsive botanical pluck with gentle bloom', {
      mixVol: 0.64, voices: 6, stealMode: 'env', legato: 0, glide: 0.02,
      minNote: 48, maxNote: 76, durMult: 0.65,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 2100, res: 3.6 },
      ampEnv: { atk: 0.012, dec: 0.32, sus: 0.18, rel: 1.35, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.34, sus: 0.22, rel: 0.85, amt: 0.45, timeMode: 'norm' },
      fx: { drv: 0.0, drvGrit: 8, drvTone: 2200, drvLvl: 1.0, dly: 0.22, rev: 0.34 }
    }),

    'Glass Harp': makePreset('bells', 'Crystalline high chime with shimmering echo', {
      mixVol: 0.62, voices: 6, stealMode: 'env', legato: 0, glide: 0.01,
      minNote: 60, maxNote: 92, durMult: 0.9,
      sources: { osc1: { type: 'sine', level: 1.0 }, noise: { level: 0.02 } },
      filter: { cutoff: 5400, res: 2.2 },
      ampEnv: { atk: 0.018, dec: 0.45, sus: 0.16, rel: 1.65, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.02, dec: 0.4, sus: 0.3, rel: 1.1, amt: 0.25, timeMode: 'norm' },
      pitchLfo: { shape: 'sine', rate: 4.2, rateMode: 'lo', depth: 0.03 },
      fx: { drv: 0.0, drvGrit: 8, drvTone: 3200, drvLvl: 1.0, dly: 0.38, rev: 0.52 }
    }),

    // --- 3. KEYS & CHORDS (musical vintage poly synths, keys & arps) ---
    'Electric Piano': makePreset('keys', 'Warm Rhodes-style keys with subtle stereo sway', {
      mixVol: 0.68, voices: 6, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 48, maxNote: 81, durMult: 1.0,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.01 } },
      filter: { cutoff: 2300, res: 2.1 },
      ampEnv: { atk: 0.008, dec: 0.55, sus: 0.32, rel: 0.95, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.36, sus: 0.25, rel: 0.60, amt: 0.50, timeMode: 'norm' },
      ampLfo: { shape: 'sine', rate: 3.9, rateMode: 'lo', depth: 0.18 },
      fx: { drv: 0.09, drvGrit: 14, drvTone: 2200, drvLvl: 0.95, dly: 0.16, rev: 0.30 }
    }),

    'Analog Poly': makePreset('keys', 'Lush vintage Stevie-era polysynth chords', {
      mixVol: 0.58, voices: 6, stealMode: 'env', legato: 0, glide: 0.03,
      minNote: 44, maxNote: 76, durMult: 1.25,
      sources: { osc1: { type: 'sawtooth', level: 0.95 }, noise: { level: 0.02 } },
      filter: { cutoff: 1650, res: 3.0 },
      ampEnv: { atk: 0.035, dec: 0.45, sus: 0.62, rel: 1.35, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.04, dec: 0.55, sus: 0.38, rel: 0.95, amt: 0.48, timeMode: 'norm' },
      pitchLfo: { shape: 'sine', rate: 0.55, rateMode: 'lo', depth: 0.04 },
      filterLfo: { shape: 'triangle', rate: 0.28, rateMode: 'lo', depth: 0.14 },
      fx: { drv: 0.08, drvGrit: 16, drvTone: 2100, drvLvl: 0.95, dly: 0.24, rev: 0.38 }
    }),

    'Dub Chords': makePreset('keys', 'Filtered dub synth stabs soaking in echo', {
      mixVol: 0.58, voices: 5, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 48, maxNote: 76, durMult: 0.45, quantize: 3,
      sources: { osc1: { type: 'sawtooth', level: 0.95 }, noise: { level: 0.03 } },
      filter: { cutoff: 980, res: 4.8 },
      ampEnv: { atk: 0.01, dec: 0.22, sus: 0.08, rel: 0.42, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.014, dec: 0.24, sus: 0.12, rel: 0.38, amt: 0.68, timeMode: 'norm' },
      filterLfo: { shape: 'sine', rate: 0.42, rateMode: 'lo', depth: 0.18 },
      fx: { drv: 0.14, drvGrit: 22, drvTone: 1800, drvLvl: 0.92, dly: 0.52, rev: 0.44 }
    }),

    'Shimmer Arp': makePreset('keys', 'Crisp quantized arpeggio synth with airy echo', {
      mixVol: 0.54, voices: 5, stealMode: 'env', legato: 0, glide: 0.01,
      minNote: 64, maxNote: 92, quantize: 4, durMult: 0.3,
      sources: { osc1: { type: 'sawtooth', level: 0.95 }, noise: { level: 0.0 } },
      filter: { cutoff: 2600, res: 3.4 },
      ampEnv: { atk: 0.008, dec: 0.16, sus: 0.05, rel: 0.45, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.20, sus: 0.15, rel: 0.40, amt: 0.52, timeMode: 'norm' },
      fx: { drv: 0.05, drvGrit: 12, drvTone: 2800, drvLvl: 1.0, dly: 0.38, rev: 0.40 }
    }),

    // --- 4. ACID & GRIT (mono poppers, 303 squelch, resonant sweeps & distortion) ---
    'Acid 303': makePreset('acid', 'Mono legato 303 bass with resonant squelch & drive', {
      mixVol: 0.64, voices: 1, stealMode: 'env', legato: 1, glide: 0.08,
      minNote: 33, maxNote: 60, quantize: 3, durMult: 0.55,
      sources: { osc1: { type: 'sawtooth', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 480, res: 11.5 },
      ampEnv: { atk: 0.008, dec: 0.24, sus: 0.32, rel: 0.18, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.20, sus: 0.06, rel: 0.16, amt: 0.88, timeMode: 'norm' },
      filterLfo: { shape: 'sine', rate: 0.18, rateMode: 'lo', depth: 0.16 },
      fx: { drv: 0.34, drvGrit: 36, drvTone: 2500, drvLvl: 0.88, dly: 0.22, rev: 0.14 }
    }),

    'Filter Squelch': makePreset('acid', 'Bubbly resonant square sweep for playful plant lines', {
      mixVol: 0.60, voices: 1, stealMode: 'env', legato: 1, glide: 0.06,
      minNote: 36, maxNote: 67, durMult: 0.65,
      sources: { osc1: { type: 'square', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 640, res: 10.2 },
      ampEnv: { atk: 0.01, dec: 0.28, sus: 0.40, rel: 0.26, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.014, dec: 0.26, sus: 0.12, rel: 0.24, amt: 0.72, timeMode: 'norm' },
      filterLfo: { shape: 'triangle', rate: 0.45, rateMode: 'lo', depth: 0.48 },
      fx: { drv: 0.22, drvGrit: 28, drvTone: 2200, drvLvl: 0.90, dly: 0.32, rev: 0.20 }
    }),

    'Fuzzy Grit': makePreset('acid', 'Saturated overdriven mono synth with warm crunch', {
      mixVol: 0.56, voices: 1, stealMode: 'env', legato: 1, glide: 0.05,
      minNote: 38, maxNote: 72, durMult: 0.85,
      sources: { osc1: { type: 'sawtooth', level: 1.0 }, noise: { level: 0.04 } },
      filter: { cutoff: 1450, res: 3.8 },
      ampEnv: { atk: 0.01, dec: 0.30, sus: 0.58, rel: 0.36, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.015, dec: 0.32, sus: 0.35, rel: 0.30, amt: 0.55, timeMode: 'norm' },
      pitchLfo: { shape: 'sine', rate: 5.5, rateMode: 'lo', depth: 0.06 },
      fx: { drv: 0.52, drvGrit: 55, drvTone: 1850, drvLvl: 0.82, dly: 0.24, rev: 0.26 }
    }),

    'Mono Popper': makePreset('acid', 'Punchy rubbery bass plucks with quick glide', {
      mixVol: 0.72, voices: 1, stealMode: 'env', legato: 1, glide: 0.04,
      minNote: 33, maxNote: 57, durMult: 0.45,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 1100, res: 4.2 },
      ampEnv: { atk: 0.008, dec: 0.20, sus: 0.14, rel: 0.22, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.012, dec: 0.14, sus: 0.08, rel: 0.18, amt: 0.75, timeMode: 'norm' },
      fx: { drv: 0.16, drvGrit: 20, drvTone: 1600, drvLvl: 0.92, dly: 0.12, rev: 0.14 }
    }),

    // --- 5. AMBIENT & PADS (intentional slow swells & lush atmospheres) ---
    'Warm Plant Pad': makePreset('ambient', 'Gentle breathing poly pad for slow plant rhythms', {
      mixVol: 0.58, voices: 6, stealMode: 'env', legato: 0, glide: 0.06,
      minNote: 44, maxNote: 76, durMult: 2.2,
      sources: { osc1: { type: 'sawtooth', level: 0.9 }, noise: { level: 0.02 } },
      filter: { cutoff: 980, res: 2.4 },
      ampEnv: { atk: 0.48, dec: 0.85, sus: 0.76, rel: 2.40, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.55, dec: 0.90, sus: 0.45, rel: 1.80, amt: 0.42, timeMode: 'norm' },
      filterLfo: { shape: 'sine', rate: 0.18, rateMode: 'lo', depth: 0.30 },
      fx: { drv: 0.04, drvGrit: 10, drvTone: 1600, drvLvl: 0.95, dly: 0.34, rev: 0.58 }
    }),

    'Deep Sub Drone': makePreset('ambient', 'Warm gliding sub bass tuned to bloom on plant triggers', {
      mixVol: 0.78, voices: 1, stealMode: 'env', legato: 1, glide: 0.18,
      minNote: 28, maxNote: 50, durMult: 3.0,
      sources: { osc1: { type: 'sine', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 820, res: 1.6 },
      ampEnv: { atk: 0.35, dec: 0.75, sus: 0.88, rel: 2.40, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.30, dec: 0.60, sus: 0.50, rel: 1.20, amt: 0.25, timeMode: 'norm' },
      fx: { drv: 0.06, drvGrit: 12, drvTone: 1200, drvLvl: 0.95, dly: 0.14, rev: 0.38 }
    }),

    'Cosmic Drift': makePreset('ambient', 'Floating space wash with slow filter sweep & tails', {
      mixVol: 0.58, voices: 6, stealMode: 'env', legato: 0, glide: 0.08,
      minNote: 50, maxNote: 84, durMult: 2.4,
      sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.03 } },
      filter: { cutoff: 1800, res: 4.0 },
      ampEnv: { atk: 0.42, dec: 0.80, sus: 0.65, rel: 2.80, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.40, dec: 0.90, sus: 0.40, rel: 2.00, amt: 0.45, timeMode: 'norm' },
      pitchLfo: { shape: 'sine', rate: 0.32, rateMode: 'lo', depth: 0.05 },
      filterLfo: { shape: 'triangle', rate: 0.14, rateMode: 'lo', depth: 0.36 },
      fx: { drv: 0.0, drvGrit: 10, drvTone: 2200, drvLvl: 1.0, dly: 0.48, rev: 0.64 }
    }),

    // --- 6. RHYTHM & TEXTURE (drums & organic atmospheric noise) ---
    'Bio Percussion': makePreset('rhythm', 'Synthesized drum hits triggered by plant impulses', {
      mixVol: 0.70, voices: 4, stealMode: 'env', legato: 0, glide: 0.0,
      density: 25, quantize: 3, minNote: 36, maxNote: 52, durMult: 0.5,
      sources: { osc1: { type: 'drums', level: 1.0 }, noise: { level: 0.0 } },
      filter: { cutoff: 6500, res: 1.4 },
      ampEnv: { atk: 0.006, dec: 0.18, sus: 0.05, rel: 0.25, amt: 1.0, timeMode: 'norm' },
      fx: { drv: 0.08, drvGrit: 18, drvTone: 2800, drvLvl: 1.0, dly: 0.14, rev: 0.18 }
    }),

    'Soft Rain': makePreset('rhythm', 'Filtered organic noise puffs for canopy texture', {
      mixVol: 0.52, voices: 5, stealMode: 'env', legato: 0, glide: 0.0,
      minNote: 48, maxNote: 84, durMult: 0.9,
      sources: { osc1: { type: 'noise', level: 1.0 }, noise: { level: 0.6 } },
      filter: { cutoff: 1400, res: 3.2 },
      ampEnv: { atk: 0.06, dec: 0.32, sus: 0.14, rel: 0.85, amt: 1.0, timeMode: 'norm' },
      filterEnv: { atk: 0.08, dec: 0.38, sus: 0.22, rel: 0.70, amt: 0.45, timeMode: 'norm' },
      filterLfo: { shape: 'sine', rate: 0.24, rateMode: 'lo', depth: 0.32 },
      fx: { drv: 0.0, drvGrit: 8, drvTone: 2000, drvLvl: 1.0, dly: 0.30, rev: 0.56 }
    })
  };

  window.FACTORY_PRESET_CATEGORIES = FACTORY_PRESET_CATEGORIES;
  window.FACTORY_CHANNEL_PRESETS = FACTORY_CHANNEL_PRESETS;
  window.ARTIST_CHANNEL_PRESETS = window.ARTIST_CHANNEL_PRESETS || {};

  // Default per-channel voice assignments on fresh boot (pure voice-level startup)
  window.DEFAULT_CHANNEL_VOICE_NAMES = ['Vibes', 'Soft Plucks', 'Warm Plant Pad', 'Bio Percussion'];

  // =========================================================================
  // OPTIONAL STATIC GUEST ARTIST PRESET BANK (./presets/artist-presets.json)
  // Enables Atrium guest artists' sounds in both live & historical playback.
  // =========================================================================
  window.registerArtistPresetBank = function (bankPayload) {
    if (!bankPayload || typeof bankPayload !== 'object') return 0;
    const rawMap = (bankPayload.presets && typeof bankPayload.presets === 'object')
      ? bankPayload.presets
      : bankPayload;

    let added = 0;
    Object.keys(rawMap).forEach((rawName) => {
      const entry = rawMap[rawName];
      if (!entry || typeof entry !== 'object') return;
      const cleanName = String(rawName || '').trim().slice(0, 36);
      if (!cleanName) return;

      const srcParams = (entry.params && typeof entry.params === 'object') ? entry.params : entry;
      const Core = window.BioListenerCore || window.BioQuadCore;
      const expanded = (srcParams.v === 1 && srcParams.w !== undefined && Core && typeof Core.decodeCompactVoicePatch === 'function')
        ? Core.decodeCompactVoicePatch(srcParams, window.defaultParams)
        : srcParams;

      window.ARTIST_CHANNEL_PRESETS[cleanName] = {
        category: 'artist',
        description: String(entry.description || entry.notes || '').trim().slice(0, 100),
        author: String(entry.author || entry.artist || 'Guest Artist').trim().slice(0, 40),
        plant: String(entry.plant || '').trim().slice(0, 40),
        isArtist: true,
        isFactory: false,
        params: buildVoiceParams(expanded),
        config: Object.assign({}, DEFAULT_VIZ_CONFIG, entry.config || {})
      };
      added++;
    });

    if (added > 0) {
      if (typeof window.rebuildMergedChannelPresets === 'function') {
        window.rebuildMergedChannelPresets();
      } else if (window.globalChannelPresets && typeof window.globalChannelPresets === 'object') {
        Object.keys(window.ARTIST_CHANNEL_PRESETS).forEach((k) => {
          if (!window.globalChannelPresets[k]) {
            window.globalChannelPresets[k] = window.ARTIST_CHANNEL_PRESETS[k];
          }
        });
      }
      if (typeof window.updateChannelPresetDropdowns === 'function') {
        window.updateChannelPresetDropdowns();
      }
      window.dispatchEvent(new CustomEvent('biolistener_artist_presets_loaded', {
        detail: { count: added }
      }));
    }
    return added;
  };

  window.loadArtistPresetBank = async function (url = './presets/artist-presets.json') {
    if (typeof fetch !== 'function') return 0;
    try {
      const res = await fetch(url, { cache: 'no-cache' });
      if (!res.ok) return 0;
      const data = await res.json();
      return window.registerArtistPresetBank(data);
    } catch (e) {
      return 0;
    }
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => { window.loadArtistPresetBank(); });
    } else {
      setTimeout(() => { window.loadArtistPresetBank(); }, 0);
    }
  }
})(window);

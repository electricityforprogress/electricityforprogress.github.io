/**
 * js/syncCore.js
 * Pure, zero-dependency algorithms for bioListener (formerly bioQuad):
 * - 555 Galvanic Conductance & Rolling Window Deviation Math
 * - Scale Mask & Additive Hardware CC Encoding/Decoding
 * - Session Filename Sanitization
 * - Streaming Line Framing (USB Serial / BLE UART)
 * - Multi-User Playout Sync & Clock Skew Estimator
 * - Pure Binary MQTT 3.1.1 over WebSockets Packet Codec (CONNECT/SUB/UNSUB/PUB/PING/DISCONNECT)
 * - bioListener v2 Topic Routing, Retained /config Normalization, BIO/VOICE Split & Post-Note Transformer
 * - /viz Spring Interpolator & Configurable Wiggly CC (default CC 74)
 *
 * Compatible with both browser (window.BioQuadCore & window.BioListenerCore) and Node.js unit tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BioQuadCore = api;
    root.BioListenerCore = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const MQTT_ROOT = 'biolistener';

  // Standard LMC555 circuit defaults (matches ESP32-S3 Biodata Kit, Quad & Mono firmware)
  //   t_HIGH = rawTicks / cpuHz = ln(2) * (raOhms + R_plant) * (capPf * 1e-12)
  //   G_plant (µS) = 1,000,000 / R_plant
  const DEFAULT_555_CAL = Object.freeze({
    capPf: 4700,        // 4700 pF (4.7 nF) timing capacitor between pins 2/6 and GND
    raOhms: 3900,       // 3.9 kOhm pull-up resistor Ra on pin 7
    cpuHz: 240000000,   // 240 MHz ESP32-S3 cycle counter (xthal_get_ccount)
    minPlantOhms: 100   // Safe floor when electrodes touch directly
  });

  // Backwards-compatible scalar approximation (~781,870 µS·ticks for 4700pF @ 240MHz)
  const CALIBRATION_FACTOR = Math.round(
    DEFAULT_555_CAL.cpuHz * Math.LN2 * (DEFAULT_555_CAL.capPf * 1e-12) * 1e6
  );

  let active555Cal = Object.assign({}, DEFAULT_555_CAL);
  try {
    if (typeof localStorage !== 'undefined') {
      const savedCal = localStorage.getItem('biolistener_555_cal') || localStorage.getItem('bioquad_555_cal');
      if (savedCal) {
        const parsed = JSON.parse(savedCal);
        if (parsed && Number(parsed.capPf) > 10 && Number(parsed.raOhms) >= 0) {
          active555Cal = {
            capPf: Number(parsed.capPf),
            raOhms: Number(parsed.raOhms),
            cpuHz: Number(parsed.cpuHz) > 1e6 ? Number(parsed.cpuHz) : DEFAULT_555_CAL.cpuHz,
            minPlantOhms: Number(parsed.minPlantOhms) > 0 ? Number(parsed.minPlantOhms) : DEFAULT_555_CAL.minPlantOhms
          };
        }
      }
    }
  } catch (e) {}

  function get555Calibration() {
    return Object.assign({}, active555Cal);
  }

  function set555Calibration(overrides = {}, persist = true) {
    if (!overrides || typeof overrides !== 'object') return get555Calibration();
    const next = Object.assign({}, active555Cal);
    if (overrides.capPf !== undefined && Number(overrides.capPf) > 10) next.capPf = Number(overrides.capPf);
    if (overrides.raOhms !== undefined && Number(overrides.raOhms) >= 0) next.raOhms = Number(overrides.raOhms);
    if (overrides.cpuHz !== undefined && Number(overrides.cpuHz) > 1e6) next.cpuHz = Number(overrides.cpuHz);
    if (overrides.minPlantOhms !== undefined && Number(overrides.minPlantOhms) > 0) next.minPlantOhms = Number(overrides.minPlantOhms);
    active555Cal = next;
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('biolistener_555_cal', JSON.stringify(active555Cal));
          localStorage.setItem('bioquad_555_cal', JSON.stringify(active555Cal));
        }
      } catch (e) {}
    }
    return get555Calibration();
  }

  const SCALES = {
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pentatonic_major: [0, 2, 4, 7, 9],
    pentatonic_minor: [0, 3, 5, 7, 10],
    hirajoshi: [0, 2, 3, 7, 8]
  };

  function ticksToConductance(rawTicks, cal = null) {
    const t = Number(rawTicks);
    if (!isFinite(t) || t <= 0) return 0.01;
    const cfg = cal || active555Cal;
    const ticksPerOhm = cfg.cpuHz * Math.LN2 * (cfg.capPf * 1e-12);
    if (!isFinite(ticksPerOhm) || ticksPerOhm <= 0) return 0.01;
    const minOhms = cfg.minPlantOhms > 0 ? cfg.minPlantOhms : 100;
    const rPlant = Math.max(minOhms, (t / ticksPerOhm) - cfg.raOhms);
    return Math.max(0.01, 1e6 / rPlant);
  }

  function conductanceToTicks(conductanceUs, cal = null) {
    const g = Number(conductanceUs);
    if (!isFinite(g) || g <= 0) return 0;
    const cfg = cal || active555Cal;
    const ticksPerOhm = cfg.cpuHz * Math.LN2 * (cfg.capPf * 1e-12);
    const minOhms = cfg.minPlantOhms > 0 ? cfg.minPlantOhms : 100;
    const rPlant = Math.max(minOhms, 1e6 / g);
    return Math.max(1, Math.round((rPlant + cfg.raOhms) * ticksPerOhm));
  }

  function resolveBioRecordValue(rawValue, rawTicks = null, isBiodata = true, isMidiOnly = false) {
    const numVal = Number(rawValue);
    if (!isBiodata || isMidiOnly) {
      return isFinite(numVal) ? numVal : 0;
    }

    if (rawTicks !== null && rawTicks !== undefined && rawTicks !== '') {
      const t = Number(rawTicks);
      if (isFinite(t) && t > 0) {
        return ticksToConductance(t);
      }
    }

    if (!isFinite(numVal)) return 0.01;
    let rVal = Math.abs(numVal);
    if (rVal < 0.01) rVal = 0.01;
    if (rVal > 10000) {
      rVal = ticksToConductance(rVal);
    }
    return rVal;
  }

  function evaluateBioSampleWindow(values, currentVal, threshold = 2.0, isBiodata = true) {
    if (!Array.isArray(values) || values.length === 0) {
      return {
        mean: 0,
        minim: 0,
        maxim: 0,
        rawStdev: 0,
        minStdDev: 1e-4,
        sampleDev: 0,
        maxDev: 0,
        meterStdevi: 1.0,
        meterMaxDev: 0,
        sampleRatio: 0,
        windowRatio: 0,
        normPct: 0,
        isActiveSignal: false,
        isOverThreshold: false
      };
    }

    const len = values.length;
    let sum = 0;
    let maxim = -Infinity;
    let minim = Infinity;
    for (let i = 0; i < len; i++) {
      const v = Number(values[i]) || 0;
      sum += v;
      if (v > maxim) maxim = v;
      if (v < minim) minim = v;
    }
    const mean = sum / len;

    let sumSq = 0;
    let maxDev = 0;
    for (let i = 0; i < len; i++) {
      const dev = Math.abs((Number(values[i]) || 0) - mean);
      sumSq += dev * dev;
      if (dev > maxDev) maxDev = dev;
    }

    const variance = sumSq / len;
    const rawStdev = variance > 0 ? Math.sqrt(variance) : 0;
    const minStdDev = isBiodata
      ? Math.max(1e-5, Math.abs(mean) * 0.00005)
      : 1e-6;

    const cur = (currentVal !== undefined && currentVal !== null && isFinite(Number(currentVal)))
      ? Number(currentVal)
      : (Number(values[len - 1]) || 0);
    const sampleDev = Math.abs(cur - mean);

    const safeThresh = Math.max(1.0, Number(threshold) || 2.0);
    const isActiveSignal = rawStdev > minStdDev;
    const meterStdevi = isActiveSignal ? rawStdev : minStdDev;
    const meterMaxDev = isActiveSignal ? maxDev : 0;
    const sampleRatio = isActiveSignal ? (sampleDev / rawStdev) : 0;
    const windowRatio = isActiveSignal ? (maxDev / rawStdev) : 0;
    const isOverThreshold = isActiveSignal && (sampleDev > (safeThresh * rawStdev));

    const normalized = (safeThresh * rawStdev) > 0 ? (sampleDev / (safeThresh * rawStdev)) : 1.0;
    const normPct = Math.max(1.0, Math.min(2.0, normalized)) - 1.0;

    return {
      mean,
      minim,
      maxim,
      rawStdev,
      minStdDev,
      sampleDev,
      maxDev,
      meterStdevi,
      meterMaxDev,
      sampleRatio,
      windowRatio,
      normPct,
      isActiveSignal,
      isOverThreshold
    };
  }

  function sonifyBioSample(stats, currentVal, params = {}, entropyUnit = Math.random()) {
    const p = params || {};
    const minN = p.minNote ?? 36;
    const maxN = p.maxNote ?? 84;
    const span = stats.maxim - stats.minim;
    let normPitch = span > 1e-5
      ? Math.max(0, Math.min(1, (Number(currentVal) - stats.minim) / span))
      : (stats.normPct ?? 0.5);

    normPitch = applySpreadCurve(normPitch, p.spread ?? 75);
    const rawNote = Math.round(minN + normPitch * (maxN - minN));
    const scaled = scaleNote(rawNote, p.scaleType, p.scaleRoot, p.activeScaleBits, minN, maxN);
    const note = Math.max(0, Math.min(127, Math.round(isFinite(scaled) ? scaled : 60)));

    const velMin = p.velMin ?? 60;
    const velMax = p.velMax ?? 110;
    const normPct = Math.max(0, Math.min(1, Number(stats.normPct) || 0));
    const velocity = Math.max(1, Math.min(127, Math.round(velMin + normPct * (velMax - velMin))));

    const durMult = Number(p.durMult) || 1.0;
    const ent = Math.max(0, Math.min(1, isFinite(Number(entropyUnit)) ? Number(entropyUnit) : 0.5));
    const duration = Math.round((160 + ent * 300) * durMult);

    return { note, velocity, duration };
  }

  function computeWindowStats(values, threshold = 2.0) {
    if (!Array.isArray(values) || values.length === 0) {
      return { mean: 0, minim: 0, maxim: 0, stdevi: 1.0, maxDev: 0, ratio: 0, isOverThreshold: false };
    }
    let sum = 0;
    let maxim = -Infinity;
    let minim = Infinity;
    for (let i = 0; i < values.length; i++) {
      const v = Number(values[i]) || 0;
      sum += v;
      if (v > maxim) maxim = v;
      if (v < minim) minim = v;
    }
    const mean = sum / values.length;
    let sumSq = 0;
    let maxDev = 0;
    for (let i = 0; i < values.length; i++) {
      const dev = Math.abs((Number(values[i]) || 0) - mean);
      sumSq += dev * dev;
      if (dev > maxDev) maxDev = dev;
    }
    const variance = sumSq / values.length;
    let stdevi = variance > 0 ? Math.sqrt(variance) : 1.0;
    if (stdevi < 0.1) stdevi = 1.0;
    const ratio = maxDev / stdevi;
    return {
      mean,
      minim,
      maxim,
      stdevi,
      maxDev,
      ratio,
      isOverThreshold: ratio >= threshold
    };
  }

  function mapScale(value, inMin, inMax, outMin, outMax) {
    if (inMax === inMin) return outMin;
    return (value - inMin) * (outMax - outMin) / (inMax - inMin) + outMin;
  }

  function applySpreadCurve(normPitch, spread) {
    const clamped = Math.max(0, Math.min(1, Number(normPitch) || 0));
    const spreadNorm = Math.max(0, Math.min(100, Number(spread) || 0)) / 100.0;
    const deviation = clamped - 0.5;
    const sign = Math.sign(deviation);
    const pow = spreadNorm < 0.5
      ? mapScale(spreadNorm, 0, 0.5, 3.0, 1.0)
      : mapScale(spreadNorm, 0.5, 1.0, 1.0, 0.33);
    return 0.5 + (sign * Math.pow(Math.abs(deviation) * 2, pow) / 2);
  }

  function decodeScaleBits(rawBits) {
    if (rawBits === null || rawBits === undefined) return null;
    const fromMask = (mask) => {
      const m = Number(mask) & 0x0FFF;
      return Array.from({ length: 12 }, (_, i) => ((m >> i) & 1) !== 0);
    };
    if (typeof rawBits === 'number' && isFinite(rawBits)) return fromMask(rawBits);
    if (Array.isArray(rawBits)) {
      if (rawBits.length === 12) {
        return rawBits.map(b => Boolean(typeof b === 'string' ? (b === '1' || b.toLowerCase() === 'true') : b));
      }
      if (rawBits.length === 2) {
        return fromMask((Number(rawBits[0]) & 0xFF) | ((Number(rawBits[1]) & 0x0F) << 8));
      }
      if (rawBits.length > 0 && rawBits.length < 12) {
        return Array.from({ length: 12 }, (_, i) => Boolean(rawBits[i]));
      }
      return null;
    }
    if (typeof rawBits === 'string') {
      const s = rawBits.trim();
      if (!s) return null;
      if (/^[01]{12}$/.test(s)) return s.split('').map(c => c === '1');
      if (/^0x[0-9a-f]+$/i.test(s)) return fromMask(parseInt(s, 16));
      if (/^\d+$/.test(s)) {
        const num = parseInt(s, 10);
        if (!isNaN(num) && num >= 0 && num <= 4095) return fromMask(num);
      }
    }
    return null;
  }

  function encodeScaleMask(activeScaleBits) {
    const bits = decodeScaleBits(activeScaleBits);
    if (!bits) return 0x0FFF;
    let mask = 0;
    for (let i = 0; i < 12; i++) {
      if (bits[i]) mask |= (1 << i);
    }
    return mask;
  }

  function buildScaleBitsFromPreset(scaleType, scaleRoot = 0) {
    const root = ((parseInt(scaleRoot, 10) || 0) % 12 + 12) % 12;
    const degrees = SCALES[scaleType] || null;
    if (!degrees || scaleType === 'chromatic') return new Array(12).fill(true);
    const bits = new Array(12).fill(false);
    degrees.forEach(deg => { bits[(root + deg) % 12] = true; });
    return bits;
  }

  function scaleNote(rawNote, scaleType, root, activeScaleBits, minNote = 0, maxNote = 127) {
    const snappedNote = Math.max(minNote, Math.min(maxNote, Math.round(rawNote)));
    let bits = decodeScaleBits(activeScaleBits);
    if (!bits && scaleType && SCALES[scaleType]) {
      bits = buildScaleBitsFromPreset(scaleType, root);
    }
    if (!bits || bits.every(Boolean) || bits.every(b => !b)) return snappedNote;
    if (bits[snappedNote % 12]) return snappedNote;
    for (let offset = 1; offset <= 12; offset++) {
      const up = snappedNote + offset;
      if (up <= maxNote && bits[up % 12]) return up;
      const down = snappedNote - offset;
      if (down >= minNote && bits[down % 12]) return down;
    }
    return snappedNote;
  }

  function encodeThresholdCC(threshold) {
    const t = Math.min(10.0, Math.max(1.0, Number(threshold) || 2.0));
    const baseVal = Math.min(5.0, t);
    const boostVal = Math.max(0.0, t - 5.0);
    const cc81 = Math.min(127, Math.max(0, Math.round(((baseVal - 1.0) / 4.0) * 127)));
    const cc80 = Math.min(127, Math.max(0, Math.round((boostVal / 5.0) * 127)));
    return { cc81, cc80 };
  }

  function decodeThresholdCC(cc81, cc80) {
    const base = 1.0 + (Math.min(127, Math.max(0, cc81)) / 127) * 4.0;
    const boost = (Math.min(127, Math.max(0, cc80)) / 127) * 5.0;
    return Math.round((base + boost) * 100) / 100;
  }

  function makeTimestampSlug(prefixOrDate = 'bioListener', maybeDate = new Date()) {
    let prefix = 'bioListener';
    let date = maybeDate;
    if (prefixOrDate instanceof Date) {
      date = prefixOrDate;
    } else if (typeof prefixOrDate === 'string' && prefixOrDate.trim()) {
      prefix = prefixOrDate.trim().replace(/[^a-zA-Z0-9_-]/g, '') || 'bioListener';
    }
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
      date = new Date();
    }
    const y = date.getFullYear();
    const mo = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const h = String(date.getHours()).padStart(2, '0');
    const mi = String(date.getMinutes()).padStart(2, '0');
    const s = String(date.getSeconds()).padStart(2, '0');
    return `${prefix}_${y}${mo}${d}_${h}${mi}${s}`;
  }

  function sanitizeSessionFilename(rawName, fallbackPrefix = 'bioListener') {
    const trimmed = String(rawName || '').trim().replace(/\.(csv|tsv|json|zip|mid)$/i, '');
    const cleaned = trimmed
      .replace(/\s+/g, '_')
      .replace(/[^a-zA-Z0-9._-]/g, '')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64);
    if (!cleaned) {
      return makeTimestampSlug(fallbackPrefix);
    }
    return cleaned;
  }

  function classifyHardwareError(err, transportLabel = 'Hardware', isEmbeddedFrame = false) {
    const name = (err && err.name) ? String(err.name) : '';
    const rawMsg = (err && err.message) ? String(err.message).trim() : String(err || 'Unknown error').trim();
    const msgLower = rawMsg.toLowerCase();

    if (
      name === 'NotFoundError' ||
      name === 'AbortError' ||
      msgLower.includes('user cancelled') ||
      msgLower.includes('user canceled') ||
      msgLower.includes('no port selected') ||
      msgLower.includes('no device selected')
    ) {
      return {
        kind: 'cancelled',
        message: `${transportLabel} selection cancelled.`,
        needsStandaloneTab: false
      };
    }

    const mentionsPolicy =
      msgLower.includes('permissions policy') ||
      msgLower.includes('feature policy') ||
      msgLower.includes('disallowed by permissions') ||
      (name === 'SecurityError' && msgLower.includes('access to the feature'));

    if (Boolean(isEmbeddedFrame) && mentionsPolicy) {
      return {
        kind: 'iframe_policy',
        message: `${transportLabel} is blocked inside this preview frame. Click OPEN TAB to connect directly.`,
        needsStandaloneTab: true
      };
    }

    if (msgLower.includes('user gesture') || msgLower.includes('user activation')) {
      return {
        kind: 'gesture',
        message: `Click Connect again to authorize ${transportLabel}.`,
        needsStandaloneTab: false
      };
    }

    if (
      name === 'NetworkError' ||
      msgLower.includes('failed to open serial port') ||
      msgLower.includes('access denied') ||
      msgLower.includes('port is already open') ||
      msgLower.includes('busy')
    ) {
      return {
        kind: 'port_busy',
        message: `Cannot open ${transportLabel} (${rawMsg}). Close Arduino Serial Monitor or other apps using the device, then retry.`,
        needsStandaloneTab: false
      };
    }

    return {
      kind: 'error',
      message: rawMsg ? `${transportLabel}: ${rawMsg}` : `${transportLabel} connection failed.`,
      needsStandaloneTab: false
    };
  }

  class LineStreamParser {
    constructor(maxBufferLength = 32768) {
      this.buffer = '';
      this.maxBufferLength = maxBufferLength;
      this.decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
    }

    push(chunk) {
      let str = '';
      if (typeof chunk === 'string') {
        str = chunk;
      } else if (chunk && this.decoder) {
        str = this.decoder.decode(chunk, { stream: true });
      }
      if (!str) return [];

      this.buffer += str;
      if (this.buffer.length > this.maxBufferLength) {
        const lastNl = this.buffer.lastIndexOf('\n');
        this.buffer = lastNl >= 0 ? this.buffer.slice(lastNl + 1) : '';
      }

      const parts = this.buffer.split(/\r?\n/);
      this.buffer = parts.pop() || '';
      const lines = [];
      for (let i = 0; i < parts.length; i++) {
        const trimmed = parts[i].trim();
        if (trimmed.length > 0) lines.push(trimmed);
      }
      return lines;
    }

    reset() {
      this.buffer = '';
    }
  }

  class PlayoutSyncController {
    constructor(options = {}) {
      this.playoutBufferMs = options.playoutBufferMs ?? 180;
      this.lateGraceMs = options.lateGraceMs ?? 140;
      this.maxFutureMs = options.maxFutureMs ?? 3000;
      this.windowSize = options.windowSize ?? 24;
      this.samples = [];
      this.offsetMs = null;
      this.jitterMs = 0;
      this.lastDeltaMs = null;
      this.syncedCount = 0;
      this.lateCount = 0;
      this.droppedCount = 0;
    }

    setPlayoutBufferMs(ms) {
      this.playoutBufferMs = Math.max(20, Math.min(1500, Number(ms) || 180));
    }

    reset() {
      this.samples = [];
      this.offsetMs = null;
      this.jitterMs = 0;
      this.lastDeltaMs = null;
    }

    observeTimestamp(remoteTsMs, localNowMs = Date.now()) {
      const rTs = Number(remoteTsMs);
      if (!isFinite(rTs) || rTs <= 0) return this.offsetMs || 0;

      const delta = localNowMs - rTs;
      if (this.offsetMs !== null && Math.abs(delta - this.offsetMs) > 10000) {
        this.samples = [];
        this.offsetMs = null;
      }

      if (this.lastDeltaMs !== null) {
        const instJitter = Math.abs(delta - this.lastDeltaMs);
        this.jitterMs = this.jitterMs * 0.85 + instJitter * 0.15;
      }
      this.lastDeltaMs = delta;

      this.samples.push(delta);
      if (this.samples.length > this.windowSize) {
        this.samples.shift();
      }

      let minDelta = Infinity;
      for (let i = 0; i < this.samples.length; i++) {
        if (this.samples[i] < minDelta) minDelta = this.samples[i];
      }

      if (this.offsetMs === null) {
        this.offsetMs = minDelta;
      } else {
        const alpha = minDelta < this.offsetMs ? 0.35 : 0.08;
        this.offsetMs = this.offsetMs * (1 - alpha) + minDelta * alpha;
      }

      return this.offsetMs;
    }

    schedule(remoteTsMs, localNowMs = Date.now()) {
      const rTs = Number(remoteTsMs);
      if (!isFinite(rTs) || rTs <= 0) {
        return {
          playAtLocalMs: localNowMs + 15,
          delayMs: 15,
          audioTimeOffsetSec: 0.015,
          isLate: false,
          dropped: false,
          offsetMs: this.offsetMs || 0,
          jitterMs: Math.round(this.jitterMs)
        };
      }

      const offset = this.observeTimestamp(rTs, localNowMs);
      const targetLocalMs = rTs + offset + this.playoutBufferMs;
      let delayMs = targetLocalMs - localNowMs;

      if (delayMs < -this.lateGraceMs) {
        this.droppedCount++;
        return {
          playAtLocalMs: localNowMs,
          delayMs: 0,
          audioTimeOffsetSec: 0.005,
          isLate: true,
          dropped: true,
          offsetMs: Math.round(offset),
          jitterMs: Math.round(this.jitterMs)
        };
      }

      let isLate = false;
      if (delayMs < 5) {
        isLate = delayMs < 0;
        if (isLate) this.lateCount++;
        delayMs = 5;
      } else if (delayMs > this.maxFutureMs) {
        delayMs = this.playoutBufferMs;
      } else {
        this.syncedCount++;
      }

      return {
        playAtLocalMs: localNowMs + delayMs,
        delayMs: Math.round(delayMs),
        audioTimeOffsetSec: delayMs / 1000,
        isLate,
        dropped: false,
        offsetMs: Math.round(offset),
        jitterMs: Math.round(this.jitterMs)
      };
    }

    getDiagnostics() {
      return {
        playoutBufferMs: this.playoutBufferMs,
        offsetMs: this.offsetMs !== null ? Math.round(this.offsetMs) : 0,
        jitterMs: Math.round(this.jitterMs),
        syncedCount: this.syncedCount,
        lateCount: this.lateCount,
        droppedCount: this.droppedCount
      };
    }
  }

  function planSmoothRawBatchSchedule(samples, nowPerfMs, delayMs, pacerState = null, options = {}) {
    if (!Array.isArray(samples) || samples.length === 0) {
      return { scheduled: [], spanMs: 0, state: pacerState || { lastArrivalPerfMs: 0, interArrivalMs: 100, lastScheduledPerfMs: 0 } };
    }

    const n = samples.length;
    const defaultBatchMs = Math.max(16, Math.min(200, n * 10));
    const st = pacerState || {
      lastArrivalPerfMs: 0,
      interArrivalMs: defaultBatchMs,
      lastScheduledPerfMs: 0
    };

    if (st.lastArrivalPerfMs > 0) {
      const rawDt = nowPerfMs - st.lastArrivalPerfMs;
      if (rawDt > 1200) {
        st.interArrivalMs = defaultBatchMs;
        st.lastScheduledPerfMs = 0;
      } else if (rawDt >= 0) {
        const clampedDt = Math.max(8, Math.min(300, rawDt));
        st.interArrivalMs = st.interArrivalMs * 0.8 + clampedDt * 0.2;
      }
    } else {
      st.interArrivalMs = defaultBatchMs;
    }
    st.lastArrivalPerfMs = nowPerfMs;

    const minSpanMs = Math.max(12, n * 5);
    const maxSpanMs = Math.max(32, n * 22);
    const baseSpanMs = Math.max(minSpanMs, Math.min(maxSpanMs, st.interArrivalMs));

    const safeDelayMs = Math.max(0, Number(delayMs) || 0);
    const playoutBufferMs = Math.max(40, Number(options.playoutBufferMs) || 180);
    const maxHorizonMs = Math.max(playoutBufferMs + 240, 380);

    const targetEndMs = nowPerfMs + safeDelayMs;
    const idealStartMs = Math.max(nowPerfMs, targetEndMs - baseSpanMs);
    const isContinuousActive = st.lastScheduledPerfMs > 0 && (nowPerfMs - st.lastScheduledPerfMs) <= 600;

    let startMs = isContinuousActive
      ? Math.max(nowPerfMs, st.lastScheduledPerfMs)
      : idealStartMs;

    const bufferErrorMs = (startMs + baseSpanMs) - targetEndMs;
    let effectiveSpanMs = baseSpanMs;
    if (bufferErrorMs > baseSpanMs) {
      effectiveSpanMs = baseSpanMs * 0.82;
    } else if (bufferErrorMs > 24) {
      effectiveSpanMs = baseSpanMs * 0.90;
    } else if (bufferErrorMs < -baseSpanMs) {
      effectiveSpanMs = Math.min(maxSpanMs, baseSpanMs * 1.18);
    } else if (bufferErrorMs < -24) {
      effectiveSpanMs = Math.min(maxSpanMs, baseSpanMs * 1.10);
    }

    const horizonCapMs = nowPerfMs + maxHorizonMs;
    if (startMs + effectiveSpanMs > horizonCapMs) {
      startMs = Math.min(startMs, Math.max(nowPerfMs, horizonCapMs - minSpanMs));
      effectiveSpanMs = Math.max(minSpanMs * 0.5, horizonCapMs - startMs);
    }

    const stepMs = effectiveSpanMs / n;
    const scheduled = [];
    let lastDue = startMs;
    for (let i = 0; i < n; i++) {
      const rawTicks = samples[i];
      if (!rawTicks || rawTicks <= 0) continue;
      lastDue = startMs + (i + 1) * stepMs;
      scheduled.push({ dueMs: lastDue, ticks: rawTicks });
    }

    if (scheduled.length > 0) {
      st.lastScheduledPerfMs = lastDue;
    }

    return {
      scheduled,
      spanMs: effectiveSpanMs,
      state: st
    };
  }

  /**
   * Pure Vanilla Binary MQTT 3.1.1 Packet Codec (for WebSocket 'mqtt' subprotocol)
   */
  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  function encodeVarInt(num) {
    const out = [];
    let x = num >>> 0;
    do {
      let encodedByte = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) encodedByte |= 128;
      out.push(encodedByte);
    } while (x > 0);
    return out;
  }

  function decodeVarInt(bytes, startOffset = 1) {
    let multiplier = 1;
    let value = 0;
    let idx = startOffset;
    let encodedByte = 0;
    do {
      if (idx >= bytes.length) return null;
      encodedByte = bytes[idx++];
      value += (encodedByte & 127) * multiplier;
      if (multiplier > 128 * 128 * 128) throw new Error('Malformed MQTT remaining length');
      multiplier *= 128;
    } while ((encodedByte & 128) !== 0);
    return { value, nextOffset: idx };
  }

  function encodeUtf8Field(str) {
    const utf8 = textEncoder.encode(String(str || ''));
    const out = new Uint8Array(2 + utf8.length);
    out[0] = (utf8.length >> 8) & 0xFF;
    out[1] = utf8.length & 0xFF;
    out.set(utf8, 2);
    return out;
  }

  function concatBytes(chunks) {
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset);
      offset += chunks[i].length;
    }
    return out;
  }

  const MqttCodec = {
    encodeVarInt,
    decodeVarInt,

    encodeConnect(clientId, keepAliveSec = 30, username = '', password = '') {
      const protoName = encodeUtf8Field('MQTT');
      const protoLevel = new Uint8Array([0x04]); // MQTT 3.1.1
      let flags = 0x02; // Clean session
      const payloadParts = [encodeUtf8Field(clientId)];
      if (username) {
        flags |= 0x80;
        payloadParts.push(encodeUtf8Field(username));
        if (password) {
          flags |= 0x40;
          payloadParts.push(encodeUtf8Field(password));
        }
      }
      const varHeader = concatBytes([
        protoName,
        protoLevel,
        new Uint8Array([flags, (keepAliveSec >> 8) & 0xFF, keepAliveSec & 0xFF])
      ]);
      const payload = concatBytes(payloadParts);
      const remLen = encodeVarInt(varHeader.length + payload.length);
      return concatBytes([new Uint8Array([0x10, ...remLen]), varHeader, payload]);
    },

    encodeSubscribe(packetId, topics) {
      const topicList = Array.isArray(topics) ? topics : [topics];
      const idBytes = new Uint8Array([(packetId >> 8) & 0xFF, packetId & 0xFF]);
      const subParts = [idBytes];
      for (let i = 0; i < topicList.length; i++) {
        subParts.push(encodeUtf8Field(topicList[i]));
        subParts.push(new Uint8Array([0x00])); // QoS 0
      }
      const body = concatBytes(subParts);
      const remLen = encodeVarInt(body.length);
      return concatBytes([new Uint8Array([0x82, ...remLen]), body]);
    },

    encodeUnsubscribe(packetId, topics) {
      const topicList = Array.isArray(topics) ? topics : [topics];
      const idBytes = new Uint8Array([(packetId >> 8) & 0xFF, packetId & 0xFF]);
      const unsubParts = [idBytes];
      for (let i = 0; i < topicList.length; i++) {
        unsubParts.push(encodeUtf8Field(topicList[i]));
      }
      const body = concatBytes(unsubParts);
      const remLen = encodeVarInt(body.length);
      // MQTT 3.1.1 Section 3.10: Packet Type 10 (UNSUBSCRIBE), reserved flags 0010 -> 0xA2
      return concatBytes([new Uint8Array([0xA2, ...remLen]), body]);
    },

    encodePublish(topic, payloadStrOrBytes, retain = false) {
      const topicField = encodeUtf8Field(topic);
      const payloadBytes = typeof payloadStrOrBytes === 'string'
        ? textEncoder.encode(payloadStrOrBytes)
        : payloadStrOrBytes;
      const body = concatBytes([topicField, payloadBytes]);
      const remLen = encodeVarInt(body.length);
      const headerByte = 0x30 | (retain ? 0x01 : 0x00); // QoS 0
      return concatBytes([new Uint8Array([headerByte, ...remLen]), body]);
    },

    encodePingReq() {
      return new Uint8Array([0xC0, 0x00]);
    },

    encodeDisconnect() {
      return new Uint8Array([0xE0, 0x00]);
    },

    decodePackets(bufferBytes) {
      const packets = [];
      let offset = 0;
      while (offset < bufferBytes.length) {
        if (bufferBytes.length - offset < 2) break;
        const firstByte = bufferBytes[offset];
        const type = firstByte >> 4;
        const flags = firstByte & 0x0F;
        const rem = decodeVarInt(bufferBytes, offset + 1);
        if (!rem) break;
        const packetEnd = rem.nextOffset + rem.value;
        if (packetEnd > bufferBytes.length) break;

        const body = bufferBytes.subarray(rem.nextOffset, packetEnd);
        if (type === 2) {
          packets.push({ type: 'connack', returnCode: body[1] || 0 });
        } else if (type === 3) {
          const topicLen = (body[0] << 8) | body[1];
          const topic = textDecoder.decode(body.subarray(2, 2 + topicLen));
          const qos = (flags >> 1) & 0x03;
          const payloadStart = 2 + topicLen + (qos > 0 ? 2 : 0);
          const payloadBytes = body.subarray(payloadStart);
          const payloadText = textDecoder.decode(payloadBytes);
          packets.push({
            type: 'publish',
            topic,
            qos,
            retain: (flags & 0x01) !== 0,
            payloadText
          });
        } else if (type === 9) {
          packets.push({ type: 'suback', packetId: (body[0] << 8) | body[1] });
        } else if (type === 11) {
          packets.push({ type: 'unsuback', packetId: (body[0] << 8) | body[1] });
        } else if (type === 13) {
          packets.push({ type: 'pingresp' });
        }
        offset = packetEnd;
      }
      return {
        packets,
        remaining: bufferBytes.subarray(offset)
      };
    }
  };

  /**
   * bioListener v2 Topic Helpers
   * Namespace layout:
   *   biolistener/feeds/{feedId}/{meta|config|notes|viz|raw|ping|raw_req|ctrl}
   *   biolistener/featured/{feedId}/{meta|config|notes|viz|raw|ping|raw_req|ctrl}
   *   biolistener/listeners/{clientId}
   */
  function buildBiolistenerTopic(namespace, feedId, subType) {
    const ns = (namespace === 'featured') ? 'featured' : 'feeds';
    const cleanId = String(feedId || '').trim();
    const cleanSub = String(subType || '').trim();
    if (!cleanId || !cleanSub) return '';
    return `${MQTT_ROOT}/${ns}/${cleanId}/${cleanSub}`;
  }

  function parseBiolistenerTopic(topic) {
    if (!topic || typeof topic !== 'string') return null;
    const parts = topic.split('/');
    if (parts[0] !== MQTT_ROOT) return null;
    if (parts.length === 3 && parts[1] === 'listeners') {
      return { root: MQTT_ROOT, kind: 'listener', clientId: parts[2] };
    }
    if (parts.length === 3 && parts[1] === 'perms') {
      return { root: MQTT_ROOT, kind: 'perms', namespace: 'featured', username: parts[2] };
    }
    if (parts.length === 4 && (parts[1] === 'feeds' || parts[1] === 'featured') && parts[2] === '_perms') {
      return { root: MQTT_ROOT, kind: 'perms', namespace: parts[1], username: parts[3] };
    }
    if (parts.length >= 4 && (parts[1] === 'feeds' || parts[1] === 'featured')) {
      return {
        root: MQTT_ROOT,
        kind: 'feed',
        namespace: parts[1],
        feedId: parts[2],
        subType: parts[3]
      };
    }
    return null;
  }

  function computeSafeEnvelopeTimings(envConfig, type = 'amp', companionAmpRel = 0) {
    const rawAtk = Number(envConfig && envConfig.atk);
    const rawDec = Number(envConfig && envConfig.dec);
    const rawRel = Number(envConfig && envConfig.rel);

    if (type === 'filter') {
      const safeAtk = Math.max(0.012, isFinite(rawAtk) && rawAtk > 0 ? rawAtk : 0.02);
      const safeDec = Math.max(0.045, isFinite(rawDec) && rawDec > 0 ? rawDec : 0.08);
      const baseRel = Math.max(0.050, isFinite(rawRel) && rawRel > 0 ? rawRel : 0.08);
      const coupledRel = (isFinite(rawRel) && rawRel <= 0.02 && companionAmpRel > 0.08)
        ? Math.min(0.35, Math.max(baseRel, companionAmpRel * 0.55))
        : baseRel;
      return { safeAtk, safeDec, safeRel: coupledRel };
    }

    if (type === 'amp') {
      return {
        safeAtk: Math.max(0.006, isFinite(rawAtk) && rawAtk > 0 ? rawAtk : 0.01),
        safeDec: Math.max(0.024, isFinite(rawDec) && rawDec > 0 ? rawDec : 0.024),
        safeRel: Math.max(0.024, isFinite(rawRel) && rawRel > 0 ? rawRel : 0.024)
      };
    }

    return {
      safeAtk: Math.max(0.006, isFinite(rawAtk) && rawAtk > 0 ? rawAtk : 0.01),
      safeDec: Math.max(0.015, isFinite(rawDec) && rawDec > 0 ? rawDec : 0.015),
      safeRel: Math.max(0.015, isFinite(rawRel) && rawRel > 0 ? rawRel : 0.015)
    };
  }

  function evalAdsrAtTime(seg, queryTime) {
    if (!seg) return 0;
    const {
      startTime, stopTime, relEnd,
      startVal, peakVal, susVal, endVal,
      safeAtk, safeDec, exponential
    } = seg;

    if (queryTime <= startTime) return startVal;
    if (queryTime >= relEnd) return endVal;

    const interp = (a, b, frac) => {
      const t = Math.max(0, Math.min(1, frac));
      if (exponential) {
        const sa = Math.max(1e-5, a);
        const sb = Math.max(1e-5, b);
        return sa * Math.pow(sb / sa, t);
      }
      return a + (b - a) * t;
    };

    const noteDur = Math.max(0.01, stopTime - startTime);
    let releaseStartVal = susVal;
    if (noteDur <= safeAtk) {
      releaseStartVal = interp(startVal, peakVal, noteDur / safeAtk);
      if (queryTime <= stopTime) {
        return interp(startVal, peakVal, (queryTime - startTime) / safeAtk);
      }
    } else if (noteDur <= safeAtk + safeDec) {
      const atkEnd = startTime + safeAtk;
      releaseStartVal = interp(peakVal, susVal, (noteDur - safeAtk) / safeDec);
      if (queryTime <= atkEnd) {
        return interp(startVal, peakVal, (queryTime - startTime) / safeAtk);
      }
      if (queryTime <= stopTime) {
        return interp(peakVal, susVal, (queryTime - atkEnd) / safeDec);
      }
    } else {
      const atkEnd = startTime + safeAtk;
      const decEnd = atkEnd + safeDec;
      if (queryTime <= atkEnd) {
        return interp(startVal, peakVal, (queryTime - startTime) / safeAtk);
      }
      if (queryTime <= decEnd) {
        return interp(peakVal, susVal, (queryTime - atkEnd) / safeDec);
      }
      if (queryTime <= stopTime) {
        return susVal;
      }
    }

    const relDur = Math.max(0.001, relEnd - stopTime);
    return interp(releaseStartVal, endVal, (queryTime - stopTime) / relDur);
  }

  function toggleChannelRoute(currentRoutes, localCh, feedId, remoteCh = 0, defaultFollowPatch = true, namespace = 'feeds') {
    const next = Array.isArray(currentRoutes) ? currentRoutes.slice(0, 4) : [null, null, null, null];
    while (next.length < 4) next.push(null);
    const ch = parseInt(localCh, 10);
    if (isNaN(ch) || ch < 0 || ch > 3) return next;

    if (!feedId) {
      next[ch] = null;
      return next;
    }

    const rCh = Math.max(0, Math.min(3, parseInt(remoteCh, 10) || 0));
    const existing = next[ch];
    if (existing && existing.feedId === feedId && existing.remoteCh === rCh) {
      next[ch] = null;
    } else {
      const follow = Boolean(defaultFollowPatch);
      next[ch] = {
        namespace: namespace === 'featured' ? 'featured' : 'feeds',
        feedId: String(feedId),
        remoteCh: rCh,
        syncBio: follow,
        syncVoice: follow,
        syncWiggle: follow,
        followPatch: follow
      };
    }
    return next;
  }

  function isLiveFeedMetaFresh(metaPayload, nowMs = Date.now(), maxAgeMs = 25000, isRetained = true) {
    if (!metaPayload || typeof metaPayload !== 'object') return false;
    if (metaPayload.online === false) return false;
    const ts = Number(metaPayload.ts);
    if (!isRetained && metaPayload.hw === true && isFinite(ts) && ts > 0 && ts <= 1700000000000) {
      return true;
    }
    if (!isFinite(ts) || ts <= 1700000000000) return false;
    const age = nowMs - ts;
    const windowMs = isRetained ? maxAgeMs : Math.max(maxAgeMs, 60000);
    return age >= -windowMs && age <= windowMs;
  }

  const HW_BROKER_PRESETS = {
    eforp: {
      host: 'mqtt.electricityforprogress.com',
      port: 1883,
      tlsPort: 8883,
      tls: false,
      wssUrl: 'wss://mqtt.electricityforprogress.com'
    },
    mosquitto: {
      host: 'test.mosquitto.org',
      port: 1883,
      tlsPort: 8883,
      tls: false,
      wssUrl: 'wss://test.mosquitto.org:8081/mqtt'
    },
    emqx: {
      host: 'broker.emqx.io',
      port: 1883,
      tlsPort: 8883,
      tls: false,
      wssUrl: 'wss://broker.emqx.io:8084/mqtt'
    },
    hivemq: {
      host: 'broker.hivemq.com',
      port: 1883,
      tlsPort: 8883,
      tls: false,
      wssUrl: 'wss://broker.hivemq.com:8884/mqtt'
    }
  };

  function sanitizeBrokerHostInput(rawHost, rawPort = 1883, rawTls = false) {
    let str = String(rawHost || '').trim();
    let impliedTls = Boolean(rawTls);
    let parsedPort = parseInt(rawPort, 10);
    let urlPort = NaN;

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(str)) {
      const schemeMatch = str.match(/^([a-z0-9+.-]+):\/\//i);
      const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : '';
      if (scheme === 'mqtts' || scheme === 'ssl' || scheme === 'tls') {
        impliedTls = true;
      }
      try {
        const u = new URL(str);
        str = u.hostname || '';
        if (u.port) urlPort = parseInt(u.port, 10);
      } catch (e) {
        str = str.replace(/^[a-z0-9+.-]+:\/\//i, '').split('/')[0];
      }
    } else {
      str = str.split('/')[0].trim();
    }

    const colonIdx = str.lastIndexOf(':');
    if (colonIdx > 0 && str.indexOf(':') === colonIdx) {
      const maybePort = parseInt(str.slice(colonIdx + 1), 10);
      if (!isNaN(maybePort) && maybePort > 0 && maybePort <= 65535) {
        urlPort = maybePort;
        str = str.slice(0, colonIdx);
      }
    }

    const host = str.replace(/[^a-zA-Z0-9.-]/g, '').toLowerCase() || 'mqtt.electricityforprogress.com';

    const wsPlainPorts = new Set([8080, 8083, 9001]);
    const wsTlsPorts = new Set([8081, 8084, 8884, 443]);

    let candidatePort = (!isNaN(parsedPort) && parsedPort > 0 && parsedPort <= 65535) ? parsedPort : 1883;
    if (!isNaN(urlPort) && urlPort > 0 && urlPort <= 65535) {
      if (wsPlainPorts.has(urlPort)) {
        candidatePort = 1883;
      } else if (wsTlsPorts.has(urlPort)) {
        const isKnownPlainCapable =
          host === 'mqtt.electricityforprogress.com' ||
          host === 'test.mosquitto.org' ||
          host === 'broker.emqx.io' ||
          host === 'broker.hivemq.com';
        if (isKnownPlainCapable && !rawTls) {
          candidatePort = 1883;
        } else {
          candidatePort = 8883;
          impliedTls = true;
        }
      } else {
        candidatePort = urlPort;
      }
    } else if (wsPlainPorts.has(candidatePort)) {
      candidatePort = 1883;
    } else if (wsTlsPorts.has(candidatePort)) {
      candidatePort = impliedTls ? 8883 : 1883;
    }

    if (candidatePort === 8883) {
      impliedTls = true;
    }

    return {
      host,
      port: candidatePort,
      tls: impliedTls
    };
  }

  function resolveWssUrlForHardwareHost(rawHost, tls = false, currentWssUrl = '') {
    const clean = sanitizeBrokerHostInput(rawHost, tls ? 8883 : 1883, tls);
    const host = clean.host;
    if (host === 'mqtt.electricityforprogress.com') return HW_BROKER_PRESETS.eforp.wssUrl;
    if (host === 'test.mosquitto.org') return HW_BROKER_PRESETS.mosquitto.wssUrl;
    if (host === 'broker.emqx.io') return HW_BROKER_PRESETS.emqx.wssUrl;
    if (host === 'broker.hivemq.com') return HW_BROKER_PRESETS.hivemq.wssUrl;

    if (currentWssUrl) {
      try {
        const cur = new URL(currentWssUrl);
        if (cur.hostname.toLowerCase() === host && (cur.protocol === 'wss:' || cur.protocol === 'ws:')) {
          return currentWssUrl.trim();
        }
      } catch (e) {}
    }

    return `wss://${host}:8884/mqtt`;
  }

  function buildHardwareNetConfigCommand(input = {}, lastHwStatus = null) {
    const en = input.en !== undefined ? (input.en ? 1 : 0) : 1;
    const ssid = String(input.ssid ?? '').trim().slice(0, 64);
    const rawWpass = String(input.wpass ?? '');
    const broker = sanitizeBrokerHostInput(input.host, input.port, Boolean(input.tls));
    const muser = String(input.muser ?? '').trim().slice(0, 64);
    const rawMpass = String(input.mpass ?? '');

    const rawId = String(input.id ?? '').trim();
    const id = rawId
      ? sanitizeSessionFilename(rawId, 'esp32-biolistener').toLowerCase().replace(/\./g, '-').slice(0, 40)
      : 'esp32-biolistener-01';

    const name = String(input.name ?? '').trim().slice(0, 40) || 'ESP32 BioListener';

    let wpass = rawWpass;
    if (
      wpass === '' &&
      !input.clearWpass &&
      lastHwStatus &&
      lastHwStatus.hasWpass &&
      (!lastHwStatus.ssid || lastHwStatus.ssid === ssid)
    ) {
      wpass = '__KEEP__';
    }

    let mpass = rawMpass;
    if (
      mpass === '' &&
      !input.clearMpass &&
      lastHwStatus &&
      lastHwStatus.hasMpass &&
      (!lastHwStatus.muser || lastHwStatus.muser === muser)
    ) {
      mpass = '__KEEP__';
    }

    const payload = {
      en,
      ssid,
      wpass,
      host: broker.host,
      port: broker.port,
      tls: broker.tls ? 1 : 0,
      muser,
      mpass,
      id,
      name
    };

    if (input.envMs !== undefined && input.envMs !== null && input.envMs !== '') {
      payload.envMs = normalizeEnvRateMs(input.envMs);
    }

    return {
      command: `NETCFG:${JSON.stringify(payload)}\n`,
      payload
    };
  }

  function normalizeEnvRateMs(raw) {
    if (raw === 'off' || raw === 'OFF' || raw === 0 || raw === '0') return 0;
    if (raw === 'change' || raw === 'onchange' || raw === 'ON_CHANGE' || raw === -1 || raw === '-1') return -1;
    const parsed = parseInt(raw, 10);
    if (isNaN(parsed)) return 15000;
    if (parsed === 0) return 0;
    if (parsed < 0) return -1;
    return Math.max(100, Math.min(600000, parsed));
  }

  function formatEnvRateLabel(rateMs) {
    const clean = normalizeEnvRateMs(rateMs);
    if (clean === 0) return 'OFF';
    if (clean < 0) return 'ON CHANGE (\u00B10.5\u00B0F)';
    if (clean < 1000) return `${clean}ms`;
    return `${Math.round(clean / 1000)}s`;
  }

  function buildHardwareEnvConfigCommand(rawRate) {
    const ms = normalizeEnvRateMs(rawRate);
    return {
      ms,
      command: `ENVCFG:${JSON.stringify({ ms })}\n`
    };
  }

  function parseStreamSelectValue(rawValue) {
    const str = String(rawValue || '').trim();
    if (!str) return null;
    const sep = str.lastIndexOf(':');
    if (sep <= 0) return null;
    const feedId = str.slice(0, sep).trim();
    const chNum = parseInt(str.slice(sep + 1), 10);
    if (!feedId || isNaN(chNum)) return null;
    return {
      feedId,
      remoteCh: Math.max(0, Math.min(3, chNum))
    };
  }

  // =========================================================================
  // PARAMETER SEPARATION (BIO NOTE ENGINE vs SYNTH VOICE vs WIGGLE CC)
  // =========================================================================
  const BIO_RAW_PARAM_KEYS = Object.freeze(['threshold', 'threshMax', 'sampleSize']);
  const BIO_NOTE_PARAM_KEYS = Object.freeze([
    'density', 'minNote', 'maxNote', 'velMin', 'velMax', 'spread', 'durMult',
    'quantize', 'voices', 'stealMode', 'steal', 'legato',
    'scaleRoot', 'scaleType', 'activeScaleBits', 'scaleMask'
  ]);
  const VOICE_PARAM_KEYS = Object.freeze([
    'sources', 'glide', 'filter',
    'lfo', 'pitchLfo', 'filterLfo', 'ampLfo',
    'env', 'pitchEnv', 'filterEnv', 'ampEnv',
    'fx', 'voicePreset', 'patchName'
  ]);
  const LOCAL_ONLY_PARAM_KEYS = Object.freeze(['midiOutCh', 'mixVol', 'muted']);

  const BIO_RAW_SET = new Set(BIO_RAW_PARAM_KEYS);
  const BIO_NOTE_SET = new Set(BIO_NOTE_PARAM_KEYS);
  const VOICE_SET = new Set(VOICE_PARAM_KEYS);
  const LOCAL_SET = new Set(LOCAL_ONLY_PARAM_KEYS);

  function classifySynthParamChange(attr = '') {
    const raw = String(attr || '').trim();
    if (!raw) return 'voice';
    if (raw.startsWith('master.') || raw.startsWith('globalFX.') || raw.startsWith('globalFx.')) {
      return 'local';
    }
    const rootKey = raw.split('.')[0];
    if (LOCAL_SET.has(rootKey)) return 'local';
    if (rootKey === 'wiggle' || raw.startsWith('wiggle.')) return 'wiggle';
    if (BIO_RAW_SET.has(rootKey)) return 'raw_bio';
    if (BIO_NOTE_SET.has(rootKey)) return 'note_bio';
    if (VOICE_SET.has(rootKey)) return 'voice';
    return 'voice';
  }

  // =========================================================================
  // WIGGLY CC & /viz FLOW INTERPOLATOR (MIRRORABLE BETWEEN APP & ESP32)
  // =========================================================================
  const DEFAULT_WIGGLE_CONFIG = Object.freeze({
    enabled: false,
    cc: 74,                  // Default CC 74 (Brightness/Filter Timbre); configurable 0..127
    range: 1.0,              // Bipolar -1.0 .. +1.0 depth (negative inverts)
    offset: 0.0,             // Center bias -0.5 .. +0.5
    smooth: 0.5,             // 0.0 (snappy ~18 rad/s) .. 1.0 (dreamy ~2 rad/s)
    target: 'filter.cutoff'  // 'off' | 'filter.cutoff' | 'filter.res' | 'pitchLfo.*' | 'filterLfo.*' | 'ampLfo.*' | 'fx.*'
  });

  const WIGGLE_SYNTH_TARGETS = Object.freeze([
    'off',
    'filter.cutoff',
    'filter.res',
    'pitchLfo.depth',
    'pitchLfo.rate',
    'filterLfo.depth',
    'filterLfo.rate',
    'ampLfo.depth',
    'ampLfo.rate',
    'lfo.depth',
    'lfo.rate',
    'fx.drv',
    'fx.dly',
    'fx.rev'
  ]);

  const WIGGLE_TARGET_ALIASES = Object.freeze({
    'pitch.lfo.depth': 'pitchLfo.depth',
    'pitch.lfo.rate': 'pitchLfo.rate',
    'filter.lfo.depth': 'filterLfo.depth',
    'filter.lfo.rate': 'filterLfo.rate',
    'amp.lfo.depth': 'ampLfo.depth',
    'amp.lfo.rate': 'ampLfo.rate'
  });

  function isReservedHardwareConfigCC(ccNum) {
    const n = parseInt(ccNum, 10);
    return (n >= 80 && n <= 97) || n === 102 || n === 103;
  }

  function normalizeWiggleConfig(raw = null) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const ccRaw = src.cc !== undefined ? parseInt(src.cc, 10) : DEFAULT_WIGGLE_CONFIG.cc;
    const cc = isNaN(ccRaw) ? DEFAULT_WIGGLE_CONFIG.cc : Math.max(0, Math.min(127, ccRaw));

    const rangeRaw = src.range !== undefined ? Number(src.range) : DEFAULT_WIGGLE_CONFIG.range;
    const range = isFinite(rangeRaw) ? Math.max(-1.0, Math.min(1.0, Math.round(rangeRaw * 100) / 100)) : DEFAULT_WIGGLE_CONFIG.range;

    const offsetRaw = src.offset !== undefined ? Number(src.offset) : DEFAULT_WIGGLE_CONFIG.offset;
    const offset = isFinite(offsetRaw) ? Math.max(-0.5, Math.min(0.5, Math.round(offsetRaw * 100) / 100)) : DEFAULT_WIGGLE_CONFIG.offset;

    const smoothRaw = src.smooth !== undefined ? Number(src.smooth) : DEFAULT_WIGGLE_CONFIG.smooth;
    const smooth = isFinite(smoothRaw) ? Math.max(0.0, Math.min(1.0, Math.round(smoothRaw * 100) / 100)) : DEFAULT_WIGGLE_CONFIG.smooth;

    const rawTargetStr = String(src.target || DEFAULT_WIGGLE_CONFIG.target).trim();
    const targetStr = WIGGLE_TARGET_ALIASES[rawTargetStr] || rawTargetStr;
    const target = WIGGLE_SYNTH_TARGETS.includes(targetStr) ? targetStr : DEFAULT_WIGGLE_CONFIG.target;

    return {
      enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_WIGGLE_CONFIG.enabled,
      cc,
      range,
      offset,
      smooth,
      target
    };
  }

  function buildHardwareWiggleConfigCommand(chIdx, rawWiggleCfg) {
    const ch = Math.max(0, Math.min(3, parseInt(chIdx, 10) || 0));
    const cfg = normalizeWiggleConfig(rawWiggleCfg);
    const payload = {
      en: cfg.enabled ? 1 : 0,
      cc: cfg.cc,
      rng: Math.round(cfg.range * 100),
      off: Math.round(cfg.offset * 100),
      sm: Math.round(cfg.smooth * 100),
      tgt: cfg.target
    };
    return {
      ch,
      config: cfg,
      payload,
      command: `WIGGLE:${ch},${JSON.stringify(payload)}\n`
    };
  }

  function computeTanhFlow(smoothUs, meanUs, stdUs) {
    const cur = Number(smoothUs);
    const mean = Number(meanUs);
    if (!isFinite(cur) || !isFinite(mean) || mean <= 0) return 500;
    const denom = Math.max(Number(stdUs) || 0, Math.abs(mean) * 0.01, 1e-4);
    const z = (cur - mean) / denom;
    const flow = Math.round(500 + 500 * Math.tanh(0.65 * z));
    return Math.max(0, Math.min(1000, flow));
  }

  function shapeWiggleValue(rawUnit01, wiggleCfg = null) {
    const cfg = normalizeWiggleConfig(wiggleCfg);
    const u = Math.max(0, Math.min(1, isFinite(Number(rawUnit01)) ? Number(rawUnit01) : 0.5));
    const shaped = Math.max(0, Math.min(1, 0.5 + ((u - 0.5) * cfg.range) + cfg.offset));
    return {
      rawUnit: u,
      shapedUnit: shaped,
      ccVal: Math.max(0, Math.min(127, Math.round(shaped * 127))),
      cc: cfg.cc,
      target: cfg.target,
      enabled: cfg.enabled
    };
  }

  class BioFlowInterpolator {
    constructor(numChannels = 4, options = {}) {
      this.ccIntervalMs = Math.max(15, Number(options.ccIntervalMs) || 40);
      this.channels = Array.from({ length: numChannels }, () => ({
        target: 0.5,
        current: 0.5,
        velocity: 0.0,
        lastUs: null,
        lastUpdateMs: 0,
        active: false,
        config: normalizeWiggleConfig(),
        lastCcSent: -1,
        lastCcMs: 0,
        rawEma: null,
        rawSlowMean: null,
        rawSlowVar: 0
      }));
    }

    setChannelConfig(chIdx, partialCfg) {
      if (chIdx < 0 || chIdx >= this.channels.length) return null;
      const merged = Object.assign({}, this.channels[chIdx].config, partialCfg || {});
      this.channels[chIdx].config = normalizeWiggleConfig(merged);
      this.channels[chIdx].lastCcSent = -1;
      return this.getChannelConfig(chIdx);
    }

    getChannelConfig(chIdx) {
      if (chIdx < 0 || chIdx >= this.channels.length) return normalizeWiggleConfig();
      return Object.assign({}, this.channels[chIdx].config);
    }

    resetChannel(chIdx) {
      if (chIdx < 0 || chIdx >= this.channels.length) return;
      const s = this.channels[chIdx];
      s.target = 0.5;
      s.current = 0.5;
      s.velocity = 0.0;
      s.lastUs = null;
      s.lastUpdateMs = 0;
      s.active = false;
      s.lastCcSent = -1;
      s.lastCcMs = 0;
      s.rawEma = null;
      s.rawSlowMean = null;
      s.rawSlowVar = 0;
    }

    pushChannelFlow(chIdx, flow0To1000, uSVal = null, nowMs = Date.now()) {
      if (chIdx < 0 || chIdx >= this.channels.length) return;
      const f = Number(flow0To1000);
      if (!isFinite(f)) return;
      const s = this.channels[chIdx];
      s.target = Math.max(0, Math.min(1, f / 1000));
      if (uSVal !== null && uSVal !== undefined && isFinite(Number(uSVal))) {
        s.lastUs = Number(uSVal);
      }
      s.lastUpdateMs = nowMs;
      s.active = true;
    }

    pushRawConductance(chIdx, uSVal, nowMs = Date.now()) {
      if (chIdx < 0 || chIdx >= this.channels.length) return 500;
      const g = Number(uSVal);
      if (!isFinite(g) || g <= 0) return 500;
      const s = this.channels[chIdx];
      if (s.rawEma === null) {
        s.rawEma = g;
        s.rawSlowMean = g;
        s.rawSlowVar = Math.pow(g * 0.02, 2);
      } else {
        s.rawEma = s.rawEma * 0.88 + g * 0.12;
        const diff = s.rawEma - s.rawSlowMean;
        s.rawSlowMean = s.rawSlowMean * 0.985 + s.rawEma * 0.015;
        s.rawSlowVar = s.rawSlowVar * 0.985 + (diff * diff) * 0.015;
      }
      const std = Math.sqrt(Math.max(0, s.rawSlowVar));
      const flow = computeTanhFlow(s.rawEma, s.rawSlowMean, std);
      this.pushChannelFlow(chIdx, flow, g, nowMs);
      return flow;
    }

    hasActiveChannels(nowMs = Date.now(), staleMs = 10000) {
      for (let i = 0; i < this.channels.length; i++) {
        const s = this.channels[i];
        if (s.active && (nowMs - s.lastUpdateMs) <= staleMs) return true;
      }
      return false;
    }

    step(nowMs, dtSec, onChannelFrame = null) {
      const dt = Math.min(0.05, Math.max(0.001, Number(dtSec) || 0.016));
      const results = [];

      for (let i = 0; i < this.channels.length; i++) {
        const s = this.channels[i];
        if (!s.active) continue;

        const smooth = s.config.smooth;
        const omega = 18.0 * Math.pow(2.0 / 18.0, smooth);

        const diff = s.current - s.target;
        const exp = Math.exp(-omega * dt);
        const next = s.target + (diff + (s.velocity + omega * diff) * dt) * exp;
        s.velocity = (s.velocity - omega * (s.velocity + omega * diff) * dt) * exp;
        s.current = Math.max(0, Math.min(1, next));

        const shaped = shapeWiggleValue(s.current, s.config);
        let ccEmit = false;
        if (s.config.enabled && (nowMs - s.lastCcMs >= this.ccIntervalMs)) {
          if (shaped.ccVal !== s.lastCcSent) {
            s.lastCcSent = shaped.ccVal;
            s.lastCcMs = nowMs;
            ccEmit = true;
          }
        }

        const frame = {
          ch: i,
          uS: s.lastUs,
          rawUnit: shaped.rawUnit,
          shapedUnit: shaped.shapedUnit,
          cc: shaped.cc,
          ccVal: shaped.ccVal,
          ccEmit,
          target: shaped.target,
          enabled: shaped.enabled
        };
        results.push(frame);
        if (onChannelFrame) onChannelFrame(frame);
      }

      return results;
    }
  }

  // =========================================================================
  // COMPACT VOICE PATCH ("vp") CODEC FOR ESP32 NVS, BLE/USB & MQTT /config
  // =========================================================================
  const COMPACT_WAVE_TO_SHORT = Object.freeze({
    sawtooth: 'saw',
    square: 'sqr',
    triangle: 'tri',
    sine: 'sin',
    noise: 'noi',
    drums: 'drm'
  });
  const COMPACT_SHORT_TO_WAVE = Object.freeze({
    saw: 'sawtooth',
    sqr: 'square',
    tri: 'triangle',
    sin: 'sine',
    noi: 'noise',
    drm: 'drums',
    sawtooth: 'sawtooth',
    square: 'square',
    triangle: 'triangle',
    sine: 'sine',
    noise: 'noise',
    drums: 'drums'
  });

  const COMPACT_LFO_TO_SHORT = Object.freeze({
    sine: 'sin',
    square: 'sqr',
    triangle: 'tri',
    sawtooth: 'saw',
    rampdown: 'rmp',
    random: 'rnd'
  });
  const COMPACT_SHORT_TO_LFO = Object.freeze({
    sin: 'sine',
    sqr: 'square',
    tri: 'triangle',
    saw: 'sawtooth',
    rmp: 'rampdown',
    rnd: 'random',
    sine: 'sine',
    square: 'square',
    triangle: 'triangle',
    sawtooth: 'sawtooth',
    rampdown: 'rampdown',
    random: 'random'
  });

  function roundCompact(val, decimals = 3, fallback = 0) {
    const n = Number(val);
    if (!isFinite(n)) return fallback;
    const p = Math.pow(10, decimals);
    return Math.round(n * p) / p;
  }

  function sanitizeHardwareVoiceName(rawName) {
    return String(rawName || '')
      .trim()
      .replace(/[^a-zA-Z0-9 _.*-]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 36);
  }

  function encodeCompactVoicePatch(rawParams) {
    const p = (rawParams && rawParams.params && typeof rawParams.params === 'object')
      ? rawParams.params
      : (rawParams && typeof rawParams === 'object' ? rawParams : {});

    // Idempotent: if already a compact vp object, normalize and return cleanly
    if (p.v === 1 && p.w !== undefined && Array.isArray(p.f)) {
      return JSON.parse(JSON.stringify(p));
    }

    const osc1 = (p.sources && p.sources.osc1) || {};
    const noise = (p.sources && p.sources.noise) || {};
    const flt = p.filter || {};
    const fx = p.fx || {};

    const encEnv = (e, defAtk, defDec, defSus, defRel, defAmt) => {
      const src = e || {};
      return [
        roundCompact(src.atk !== undefined ? src.atk : defAtk, 3, defAtk),
        roundCompact(src.dec !== undefined ? src.dec : defDec, 3, defDec),
        roundCompact(src.sus !== undefined ? src.sus : defSus, 3, defSus),
        roundCompact(src.rel !== undefined ? src.rel : defRel, 3, defRel),
        roundCompact(src.amt !== undefined ? src.amt : defAmt, 3, defAmt),
        src.timeMode === 'ext' ? 1 : 0
      ];
    };

    const encLfo = (l) => {
      const src = l || {};
      const sh = COMPACT_LFO_TO_SHORT[src.shape] || 'sin';
      return [
        sh,
        roundCompact(src.rate !== undefined ? src.rate : 2.0, 2, 2.0),
        roundCompact(src.depth !== undefined ? src.depth : 0, 3, 0),
        src.rateMode === 'hi' ? 1 : 0
      ];
    };

    const rawWave = String(osc1.type || 'sawtooth').toLowerCase();
    const waveCode = COMPACT_WAVE_TO_SHORT[rawWave] || 'saw';

    return {
      v: 1,
      w: waveCode,
      g: roundCompact(p.glide !== undefined ? p.glide : 0, 3, 0),
      ol: roundCompact(osc1.level !== undefined ? osc1.level : 1.0, 2, 1.0),
      nl: roundCompact(noise.level !== undefined ? noise.level : 0.0, 2, 0.0),
      f: [
        Math.round(Math.max(20, Math.min(20000, Number(flt.cutoff !== undefined ? flt.cutoff : 8000) || 8000))),
        roundCompact(flt.res !== undefined ? flt.res : 2.0, 2, 2.0)
      ],
      ae: encEnv(p.ampEnv, 0.01, 0.12, 1.0, 0.12, 1.0),
      fe: encEnv(p.filterEnv, 0.02, 0.18, 0.75, 0.22, 0.35),
      pe: encEnv(p.pitchEnv, 0.0, 0.0, 0.0, 0.0, 0.0),
      pl: encLfo(p.pitchLfo),
      fl: encLfo(p.filterLfo),
      al: encLfo(p.ampLfo),
      x: [
        roundCompact(fx.drv !== undefined ? fx.drv : 0, 3, 0),
        Math.round(Math.max(0, Math.min(100, Number(fx.drvGrit !== undefined ? fx.drvGrit : 10) || 10))),
        Math.round(Math.max(100, Math.min(15000, Number(fx.drvTone !== undefined ? fx.drvTone : 2000) || 2000))),
        roundCompact(fx.drvLvl !== undefined ? fx.drvLvl : 1.0, 2, 1.0),
        roundCompact(fx.dly !== undefined ? fx.dly : 0, 3, 0),
        roundCompact(fx.rev !== undefined ? fx.rev : 0, 3, 0)
      ]
    };
  }

  function decodeCompactVoicePatch(vp, baseDefaults = null) {
    if (!vp || typeof vp !== 'object') return null;
    // Already expanded voice params object
    if (vp.sources && typeof vp.sources === 'object' && vp.filter && typeof vp.filter === 'object') {
      return JSON.parse(JSON.stringify(vp));
    }

    const base = (baseDefaults && typeof baseDefaults === 'object') ? baseDefaults : {};
    const decEnv = (arr, fallback) => {
      const fb = fallback || { atk: 0.01, dec: 0.12, sus: 1.0, rel: 0.12, amt: 1.0, timeMode: 'norm' };
      if (!Array.isArray(arr) || arr.length < 4) return Object.assign({}, fb);
      return {
        atk: isFinite(Number(arr[0])) ? Number(arr[0]) : fb.atk,
        dec: isFinite(Number(arr[1])) ? Number(arr[1]) : fb.dec,
        sus: isFinite(Number(arr[2])) ? Number(arr[2]) : fb.sus,
        rel: isFinite(Number(arr[3])) ? Number(arr[3]) : fb.rel,
        amt: (arr.length > 4 && isFinite(Number(arr[4]))) ? Number(arr[4]) : fb.amt,
        timeMode: arr[5] ? 'ext' : 'norm'
      };
    };

    const decLfo = (arr, fallback) => {
      const fb = fallback || { shape: 'sine', rate: 2.0, rateMode: 'lo', depth: 0 };
      if (!Array.isArray(arr) || arr.length < 3) return Object.assign({}, fb);
      const shape = COMPACT_SHORT_TO_LFO[String(arr[0] || 'sin')] || 'sine';
      return {
        shape,
        rate: isFinite(Number(arr[1])) ? Number(arr[1]) : fb.rate,
        depth: isFinite(Number(arr[2])) ? Number(arr[2]) : fb.depth,
        rateMode: arr[3] ? 'hi' : 'lo'
      };
    };

    const waveType = COMPACT_SHORT_TO_WAVE[String(vp.w || 'saw')] || 'sawtooth';
    const fltArr = Array.isArray(vp.f) ? vp.f : [];
    const fxArr = Array.isArray(vp.x) ? vp.x : [];

    return {
      glide: isFinite(Number(vp.g)) ? Number(vp.g) : (base.glide !== undefined ? base.glide : 0.0),
      sources: {
        osc1: {
          type: waveType,
          level: isFinite(Number(vp.ol)) ? Number(vp.ol) : 1.0
        },
        noise: {
          level: isFinite(Number(vp.nl)) ? Number(vp.nl) : 0.0
        }
      },
      filter: {
        cutoff: isFinite(Number(fltArr[0])) ? Number(fltArr[0]) : ((base.filter && base.filter.cutoff) || 8000),
        res: isFinite(Number(fltArr[1])) ? Number(fltArr[1]) : ((base.filter && base.filter.res) || 2)
      },
      ampEnv: decEnv(vp.ae, base.ampEnv || { atk: 0.01, dec: 0.12, sus: 1.0, rel: 0.12, amt: 1.0, timeMode: 'norm' }),
      filterEnv: decEnv(vp.fe, base.filterEnv || { atk: 0.02, dec: 0.18, sus: 0.75, rel: 0.22, amt: 0.35, timeMode: 'norm' }),
      pitchEnv: decEnv(vp.pe, base.pitchEnv || { atk: 0.0, dec: 0.0, sus: 0.0, rel: 0.0, amt: 0.0, timeMode: 'norm' }),
      pitchLfo: decLfo(vp.pl, base.pitchLfo),
      filterLfo: decLfo(vp.fl, base.filterLfo),
      ampLfo: decLfo(vp.al, base.ampLfo),
      fx: {
        drv: isFinite(Number(fxArr[0])) ? Number(fxArr[0]) : 0,
        drvGrit: isFinite(Number(fxArr[1])) ? Number(fxArr[1]) : 10,
        drvTone: isFinite(Number(fxArr[2])) ? Number(fxArr[2]) : 2000,
        drvLvl: isFinite(Number(fxArr[3])) ? Number(fxArr[3]) : 1.0,
        dly: isFinite(Number(fxArr[4])) ? Number(fxArr[4]) : 0,
        rev: isFinite(Number(fxArr[5])) ? Number(fxArr[5]) : 0
      }
    };
  }

  function buildHardwareVoicePatchCommand(chIdx, rawParams, patchName = 'INIT') {
    const ch = Math.max(0, Math.min(3, parseInt(chIdx, 10) || 0));
    const cleanName = sanitizeHardwareVoiceName(patchName) || 'INIT';
    const vp = encodeCompactVoicePatch(rawParams);
    const json = JSON.stringify(vp);
    return {
      ch,
      patchName: cleanName,
      vp,
      json,
      command: `VPATCH:${ch},${cleanName}|${json}\n`
    };
  }

  function buildRemoteCtrlSetPayload(options = {}) {
    const opts = options || {};
    const out = { cmd: 'set' };

    if (opts.ch !== undefined && opts.ch !== null) {
      const chNum = parseInt(opts.ch, 10);
      if (!isNaN(chNum)) {
        out.ch = Math.max(0, Math.min(3, chNum));
      }
    }

    if (opts.bio && typeof opts.bio === 'object') {
      const b = opts.bio;
      if (b.threshold !== undefined && isFinite(Number(b.threshold))) out.th = roundCompact(Math.max(1.0, Math.min(10.0, Number(b.threshold))), 2, 2.0);
      if (b.sampleSize !== undefined && isFinite(Number(b.sampleSize))) out.win = Math.max(10, Math.min(100, Math.round(Number(b.sampleSize))));
      if (b.density !== undefined && isFinite(Number(b.density))) out.den = Math.max(0, Math.min(100, Math.round(Number(b.density))));
      if (b.minNote !== undefined && isFinite(Number(b.minNote))) out.min = Math.max(0, Math.min(127, Math.round(Number(b.minNote))));
      if (b.maxNote !== undefined && isFinite(Number(b.maxNote))) out.max = Math.max(0, Math.min(127, Math.round(Number(b.maxNote))));
      if (b.velMin !== undefined && isFinite(Number(b.velMin))) out.vMin = Math.max(0, Math.min(127, Math.round(Number(b.velMin))));
      if (b.velMax !== undefined && isFinite(Number(b.velMax))) out.vMax = Math.max(0, Math.min(127, Math.round(Number(b.velMax))));
      if (b.spread !== undefined && isFinite(Number(b.spread))) out.spr = Math.max(0, Math.min(100, Math.round(Number(b.spread))));
      if (b.durMult !== undefined && isFinite(Number(b.durMult))) out.dur = roundCompact(Math.max(0.1, Math.min(5.0, Number(b.durMult))), 2, 1.5);
      if (b.quantize !== undefined && isFinite(Number(b.quantize))) out.qtz = Math.max(0, Math.min(8, Math.round(Number(b.quantize))));
      if (b.bpm !== undefined && isFinite(Number(b.bpm))) out.bpm = Math.max(60, Math.min(240, Math.round(Number(b.bpm))));
      if (b.voices !== undefined && isFinite(Number(b.voices))) out.poly = Math.max(1, Math.min(8, Math.round(Number(b.voices))));
      if (b.stealMode !== undefined || b.steal !== undefined) {
        const st = String(b.stealMode || b.steal || 'oldest');
        out.stl = st === 'oldest' ? 0 : (st === 'lowest' ? 1 : (st === 'highest' ? 2 : 3));
      }
      if (b.legato !== undefined) out.leg = b.legato ? 1 : 0;
      if (b.activeScaleBits !== undefined) {
        out.mask = encodeScaleMask(b.activeScaleBits);
      } else if (b.scaleMask !== undefined) {
        out.mask = Number(b.scaleMask) & 0x0FFF;
      }
    }

    if (opts.wiggle && typeof opts.wiggle === 'object') {
      const w = normalizeWiggleConfig(opts.wiggle);
      out.wEn = w.enabled ? 1 : 0;
      out.wCc = w.cc;
      out.wRng = Math.round(w.range * 100);
      out.wOff = Math.round(w.offset * 100);
      out.wSm = Math.round(w.smooth * 100);
      out.wTgt = w.target;
    }

    if (opts.voiceName !== undefined) {
      out.voice = sanitizeHardwareVoiceName(opts.voiceName) || 'INIT';
    }
    if (opts.voiceParams && typeof opts.voiceParams === 'object') {
      out.vp = encodeCompactVoicePatch(opts.voiceParams);
    }
    if (opts.save) {
      out.save = 1;
    }

    return out;
  }

  // =========================================================================
  // HARDWARE / RETAINED /config NORMALIZATION & LISTENER NOTE TRANSFORMER
  // =========================================================================
  const STEAL_INDEX_MAP = ['oldest', 'lowest', 'highest', 'none'];

  function normalizeHardwareBioChannel(rawBio) {
    if (!rawBio || typeof rawBio !== 'object') return null;
    const out = {};

    const th = rawBio.th !== undefined ? Number(rawBio.th) : Number(rawBio.threshold);
    if (isFinite(th) && th >= 1.0) out.threshold = Math.min(10.0, Math.round(th * 100) / 100);

    const win = rawBio.win !== undefined ? parseInt(rawBio.win, 10) : parseInt(rawBio.sampleSize, 10);
    if (!isNaN(win) && win >= 10) out.sampleSize = Math.min(2000, win);

    const den = rawBio.den !== undefined ? parseInt(rawBio.den, 10) : parseInt(rawBio.density, 10);
    if (!isNaN(den)) out.density = Math.max(0, Math.min(100, den));

    const minN = rawBio.min !== undefined ? parseInt(rawBio.min, 10) : parseInt(rawBio.minNote, 10);
    if (!isNaN(minN)) out.minNote = Math.max(0, Math.min(127, minN));

    const maxN = rawBio.max !== undefined ? parseInt(rawBio.max, 10) : parseInt(rawBio.maxNote, 10);
    if (!isNaN(maxN)) out.maxNote = Math.max(0, Math.min(127, maxN));

    const vMin = rawBio.vMin !== undefined ? parseInt(rawBio.vMin, 10) : parseInt(rawBio.velMin, 10);
    if (!isNaN(vMin)) out.velMin = Math.max(0, Math.min(127, vMin));

    const vMax = rawBio.vMax !== undefined ? parseInt(rawBio.vMax, 10) : parseInt(rawBio.velMax, 10);
    if (!isNaN(vMax)) out.velMax = Math.max(0, Math.min(127, vMax));

    const spr = rawBio.spr !== undefined ? parseInt(rawBio.spr, 10) : parseInt(rawBio.spread, 10);
    if (!isNaN(spr)) out.spread = Math.max(0, Math.min(100, spr));

    const dur = rawBio.dur !== undefined ? Number(rawBio.dur) : Number(rawBio.durMult);
    if (isFinite(dur) && dur > 0) out.durMult = Math.max(0.1, Math.min(5.0, Math.round(dur * 100) / 100));

    const qtz = rawBio.qtz !== undefined ? parseInt(rawBio.qtz, 10) : parseInt(rawBio.quantize, 10);
    if (!isNaN(qtz)) out.quantize = Math.max(0, Math.min(8, qtz));

    const poly = rawBio.poly !== undefined ? parseInt(rawBio.poly, 10) : parseInt(rawBio.voices, 10);
    if (!isNaN(poly)) out.voices = Math.max(1, Math.min(8, poly));

    if (rawBio.stl !== undefined) {
      const sMode = typeof rawBio.stl === 'number'
        ? (STEAL_INDEX_MAP[rawBio.stl] || 'oldest')
        : String(rawBio.stl);
      out.stealMode = sMode;
      out.steal = sMode;
    } else if (rawBio.stealMode !== undefined || rawBio.steal !== undefined) {
      const sMode = String(rawBio.stealMode || rawBio.steal || 'oldest');
      out.stealMode = sMode;
      out.steal = sMode;
    }

    const leg = rawBio.leg !== undefined ? parseInt(rawBio.leg, 10) : parseInt(rawBio.legato, 10);
    if (!isNaN(leg)) out.legato = leg ? 1 : 0;

    if (rawBio.scaleRoot !== undefined) out.scaleRoot = ((parseInt(rawBio.scaleRoot, 10) || 0) % 12 + 12) % 12;
    if (rawBio.scaleType) out.scaleType = String(rawBio.scaleType);

    const bits = decodeScaleBits(
      rawBio.activeScaleBits !== undefined ? rawBio.activeScaleBits : (rawBio.mask !== undefined ? rawBio.mask : rawBio.scaleMask)
    );
    if (bits) {
      out.activeScaleBits = bits;
      if (!out.scaleType) out.scaleType = 'custom';
    }

    if (rawBio.voice && typeof rawBio.voice === 'string') {
      out.voicePreset = rawBio.voice.trim().slice(0, 36);
    }

    return out;
  }

  function normalizeFeedConfigPayload(rawCfg, fallbackMeta = null) {
    const src = (rawCfg && typeof rawCfg === 'object') ? rawCfg : {};
    const fb = (fallbackMeta && typeof fallbackMeta === 'object') ? fallbackMeta : {};

    const rawInfo = (src.info && typeof src.info === 'object') ? src.info : {};
    const info = {
      name: String(rawInfo.name || src.name || fb.name || fb.feedId || '').trim().slice(0, 48),
      location: String(rawInfo.location || src.location || fb.location || '').trim().slice(0, 64),
      caretaker: String(rawInfo.caretaker || src.caretaker || '').trim().slice(0, 48),
      notes: String(rawInfo.notes || src.notes || '').trim().slice(0, 160)
    };

    const plants = [null, null, null, null];
    if (Array.isArray(src.plants)) {
      for (let i = 0; i < src.plants.length; i++) {
        const p = src.plants[i];
        if (!p || typeof p !== 'object') continue;
        const ch = (typeof p.ch === 'number' && p.ch >= 0 && p.ch <= 3) ? p.ch : i;
        if (ch < 0 || ch > 3) continue;
        plants[ch] = {
          ch,
          name: String(p.name || '').trim().slice(0, 40),
          species: String(p.species || '').trim().slice(0, 48),
          type: String(p.type || '').trim().slice(0, 32)
        };
      }
    }

    const bio = [null, null, null, null];
    const voice = [null, null, null, null];
    const wiggle = [null, null, null, null];

    if (Array.isArray(src.bio)) {
      for (let i = 0; i < Math.min(4, src.bio.length); i++) {
        if (!src.bio[i]) continue;
        bio[i] = normalizeHardwareBioChannel(src.bio[i]);
        if (src.bio[i].wiggle) {
          wiggle[i] = normalizeWiggleConfig(src.bio[i].wiggle);
        }
        if (src.bio[i].voice && typeof src.bio[i].voice === 'string' && !voice[i]) {
          voice[i] = { preset: src.bio[i].voice.trim(), params: null };
        }
      }
    }

    if (Array.isArray(src.voice)) {
      for (let i = 0; i < Math.min(4, src.voice.length); i++) {
        const v = src.voice[i];
        if (!v) continue;
        if (typeof v === 'string') {
          voice[i] = { preset: v.trim(), params: null };
        } else if (typeof v === 'object') {
          let expandedParams = null;
          if (v.params && typeof v.params === 'object') {
            expandedParams = JSON.parse(JSON.stringify(v.params));
          } else if (v.vp && typeof v.vp === 'object') {
            expandedParams = decodeCompactVoicePatch(v.vp);
          }
          voice[i] = {
            preset: String(v.preset || v.patchName || '').trim().slice(0, 36),
            params: expandedParams,
            vp: (v.vp && typeof v.vp === 'object') ? JSON.parse(JSON.stringify(v.vp)) : null
          };
        }
      }
    }

    if (Array.isArray(src.wiggle)) {
      for (let i = 0; i < Math.min(4, src.wiggle.length); i++) {
        if (src.wiggle[i]) wiggle[i] = normalizeWiggleConfig(src.wiggle[i]);
      }
    }

    if (Array.isArray(src.patches)) {
      for (let i = 0; i < Math.min(4, src.patches.length); i++) {
        const pt = src.patches[i];
        if (!pt || typeof pt !== 'object') continue;
        const pObj = pt.params || pt;
        if (!bio[i]) bio[i] = normalizeHardwareBioChannel(pObj);
        if (!voice[i]) {
          voice[i] = {
            preset: String(pt.patchName || '').trim().slice(0, 36),
            params: JSON.parse(JSON.stringify(pObj))
          };
        }
        if (!wiggle[i] && pObj.wiggle) {
          wiggle[i] = normalizeWiggleConfig(pObj.wiggle);
        }
      }
    }

    const plantSummary = plants
      .filter(Boolean)
      .map(p => p.species || p.name || p.type)
      .filter(Boolean)
      .slice(0, 4)
      .join(', ');

    return {
      ver: Number(src.ver) || 2,
      ts: Number(src.ts) || Date.now(),
      info,
      plants,
      plantSummary,
      bio,
      voice,
      wiggle
    };
  }

  function transformListenerNote(notePacket, localParams = {}, publisherBio = null, rngUnit = Math.random()) {
    const pkt = notePacket || {};
    const lp = localParams || {};
    const pb = publisherBio || {};

    const density = lp.density !== undefined ? Math.max(0, Math.min(100, Number(lp.density))) : 100;
    const roll = Math.max(0, Math.min(1, isFinite(Number(rngUnit)) ? Number(rngUnit) : Math.random())) * 100;
    const dropped = roll > density;

    const rawInNote = Math.max(0, Math.min(127, Math.round(Number(pkt.n) || 60)));
    const rawInVel = Math.max(1, Math.min(127, Math.round(Number(pkt.v) || 85)));
    const rawInDur = Math.max(40, Number(pkt.d) || 250);

    const locMinN = lp.minNote !== undefined ? Math.max(0, Math.min(127, Number(lp.minNote))) : 36;
    const locMaxN = lp.maxNote !== undefined ? Math.max(locMinN, Math.min(127, Number(lp.maxNote))) : 84;
    const pubMinN = pb.minNote !== undefined ? Number(pb.minNote) : locMinN;
    const pubMaxN = pb.maxNote !== undefined ? Number(pb.maxNote) : locMaxN;

    let mappedNote = rawInNote;
    if (pubMaxN > pubMinN && (pubMinN !== locMinN || pubMaxN !== locMaxN)) {
      const norm = Math.max(0, Math.min(1, (rawInNote - pubMinN) / (pubMaxN - pubMinN)));
      mappedNote = Math.round(locMinN + norm * (locMaxN - locMinN));
    } else {
      mappedNote = Math.max(locMinN, Math.min(locMaxN, rawInNote));
    }
    const finalNote = scaleNote(mappedNote, lp.scaleType, lp.scaleRoot, lp.activeScaleBits, locMinN, locMaxN);

    const locVelMin = lp.velMin !== undefined ? Math.max(1, Math.min(127, Number(lp.velMin))) : 60;
    const locVelMax = lp.velMax !== undefined ? Math.max(locVelMin, Math.min(127, Number(lp.velMax))) : 110;
    const pubVelMin = pb.velMin !== undefined ? Number(pb.velMin) : locVelMin;
    const pubVelMax = pb.velMax !== undefined ? Number(pb.velMax) : locVelMax;

    let finalVel = rawInVel;
    if (pubVelMax > pubVelMin && (pubVelMin !== locVelMin || pubVelMax !== locVelMax)) {
      const vNorm = Math.max(0, Math.min(1, (rawInVel - pubVelMin) / (pubVelMax - pubVelMin)));
      finalVel = Math.round(locVelMin + vNorm * (locVelMax - locVelMin));
    } else {
      finalVel = Math.max(locVelMin, Math.min(locVelMax, rawInVel));
    }

    const locDurMult = Number(lp.durMult) || 1.0;
    const pubDurMult = Number(pb.durMult) || 1.0;
    const durRatio = pubDurMult > 0 ? (locDurMult / pubDurMult) : 1.0;
    const finalDur = Math.max(40, Math.min(30000, Math.round(rawInDur * durRatio)));

    return {
      dropped,
      note: finalNote,
      velocity: finalVel,
      duration: finalDur
    };
  }

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const SCALE_SHORT_LABELS = {
    chromatic: 'Chrom',
    major: 'Maj',
    minor: 'Min',
    pentatonic_major: 'Maj5',
    pentatonic_minor: 'Min5',
    hirajoshi: 'Hira',
    custom: 'Custom'
  };
  const WAVE_SHORT_LABELS = {
    sine: 'Sin',
    triangle: 'Tri',
    sawtooth: 'Saw',
    square: 'Sqr',
    noise: 'Noi',
    drums: 'Drums'
  };

  function summarizePatch(patchObj) {
    if (!patchObj || typeof patchObj !== 'object') return '';
    const pName = String(patchObj.patchName || patchObj.preset || '').trim();
    const p = patchObj.params || patchObj;
    const oscType = p && p.sources && p.sources.osc1 ? p.sources.osc1.type : 'sawtooth';
    const waveLbl = WAVE_SHORT_LABELS[oscType] || 'Syn';
    const rootIdx = ((parseInt(p && p.scaleRoot, 10) || 0) % 12 + 12) % 12;
    const sType = (p && p.scaleType) || 'chromatic';
    const scaleLbl = sType === 'chromatic'
      ? 'Chrom'
      : `${NOTE_NAMES[rootIdx]} ${SCALE_SHORT_LABELS[sType] || sType}`;

    if (pName && pName !== 'INIT') {
      return `${pName} · ${scaleLbl}`;
    }
    return `${waveLbl} · ${scaleLbl}`;
  }

  function extractShareablePatch(rawParams, patchName = 'INIT') {
    if (!rawParams || typeof rawParams !== 'object') return null;
    const cloned = JSON.parse(JSON.stringify(rawParams));
    delete cloned.midiOutCh;
    delete cloned.mixVol;
    delete cloned.muted;
    delete cloned.savedPatchName;

    cloned.scaleMask = encodeScaleMask(cloned.activeScaleBits);
    delete cloned.activeScaleBits;

    const cleanName = String(patchName || rawParams.savedPatchName || 'INIT').trim().slice(0, 36) || 'INIT';
    return {
      patchName: cleanName,
      params: cloned
    };
  }

  function extractSplitConfigSections(rawParams, patchName = 'INIT', wiggleCfg = null) {
    if (!rawParams || typeof rawParams !== 'object') return { bio: null, voice: null, wiggle: null };
    const p = rawParams;
    const bio = {
      th: Number(p.threshold) || 2.0,
      win: parseInt(p.sampleSize, 10) || 40,
      den: p.density !== undefined ? parseInt(p.density, 10) : 100,
      min: p.minNote !== undefined ? parseInt(p.minNote, 10) : 36,
      max: p.maxNote !== undefined ? parseInt(p.maxNote, 10) : 84,
      vMin: p.velMin !== undefined ? parseInt(p.velMin, 10) : 60,
      vMax: p.velMax !== undefined ? parseInt(p.velMax, 10) : 110,
      spr: p.spread !== undefined ? parseInt(p.spread, 10) : 75,
      dur: Number(p.durMult) || 1.0,
      qtz: parseInt(p.quantize, 10) || 0,
      poly: parseInt(p.voices, 10) || 5,
      stl: p.stealMode || p.steal || 'oldest',
      leg: p.legato ? 1 : 0,
      scaleRoot: ((parseInt(p.scaleRoot, 10) || 0) % 12 + 12) % 12,
      scaleType: p.scaleType || 'chromatic',
      mask: encodeScaleMask(p.activeScaleBits)
    };

    const voiceParams = {};
    for (let i = 0; i < VOICE_PARAM_KEYS.length; i++) {
      const k = VOICE_PARAM_KEYS[i];
      if (p[k] !== undefined) {
        voiceParams[k] = JSON.parse(JSON.stringify(p[k]));
      }
    }
    const cleanName = String(patchName || p.savedPatchName || 'INIT').trim().slice(0, 36) || 'INIT';
    const voice = {
      preset: cleanName,
      params: voiceParams
    };

    const wiggle = normalizeWiggleConfig(wiggleCfg || p.wiggle);
    return { bio, voice, wiggle };
  }

  function mergeRemotePatchIntoLocal(localParams, remotePatchOrParams, baseDefaults = null) {
    const incomingRaw = (remotePatchOrParams && remotePatchOrParams.params && typeof remotePatchOrParams.params === 'object')
      ? remotePatchOrParams.params
      : remotePatchOrParams;

    const base = baseDefaults
      ? JSON.parse(JSON.stringify(baseDefaults))
      : (localParams ? JSON.parse(JSON.stringify(localParams)) : {});
    const local = (localParams && typeof localParams === 'object') ? localParams : {};
    const src = (incomingRaw && typeof incomingRaw === 'object') ? JSON.parse(JSON.stringify(incomingRaw)) : {};

    const keepMidiOutCh = local.midiOutCh;
    const keepMixVol = local.mixVol !== undefined ? local.mixVol : (base.mixVol !== undefined ? base.mixVol : 0.5);
    const keepMuted = Boolean(local.muted);

    const merged = Object.assign({}, base, local, src);
    const nestedGroups = ['sources', 'filter', 'lfo', 'pitchLfo', 'filterLfo', 'ampLfo', 'env', 'pitchEnv', 'filterEnv', 'ampEnv', 'fx'];
    for (let i = 0; i < nestedGroups.length; i++) {
      const k = nestedGroups[i];
      if ((base[k] && typeof base[k] === 'object') || (local[k] && typeof local[k] === 'object') || (src[k] && typeof src[k] === 'object')) {
        merged[k] = Object.assign({}, base[k] || {}, local[k] || {}, src[k] || {});
        if (k === 'sources') {
          merged.sources.osc1 = Object.assign(
            {},
            (base.sources && base.sources.osc1) || {},
            (local.sources && local.sources.osc1) || {},
            (src.sources && src.sources.osc1) || {}
          );
          merged.sources.noise = Object.assign(
            {},
            (base.sources && base.sources.noise) || {},
            (local.sources && local.sources.noise) || {},
            (src.sources && src.sources.noise) || {}
          );
        }
      }
    }

    const decodedBits = decodeScaleBits(
      src.activeScaleBits !== undefined ? src.activeScaleBits : (src.scaleMask !== undefined ? src.scaleMask : src.mask)
    );
    if (decodedBits) {
      merged.activeScaleBits = decodedBits;
    } else if (merged.scaleType && SCALES[merged.scaleType]) {
      merged.activeScaleBits = buildScaleBitsFromPreset(merged.scaleType, merged.scaleRoot || 0);
    } else if (!Array.isArray(merged.activeScaleBits) || merged.activeScaleBits.length !== 12) {
      merged.activeScaleBits = new Array(12).fill(true);
    }
    delete merged.scaleMask;
    delete merged.mask;

    if (keepMidiOutCh !== undefined) merged.midiOutCh = keepMidiOutCh;
    else delete merged.midiOutCh;
    merged.mixVol = keepMixVol;
    merged.muted = keepMuted;

    return merged;
  }

  function mergeRemoteConfigSectionIntoLocal(localParams, sectionData, sectionType = 'all', baseDefaults = null) {
    if (sectionType === 'all') {
      return mergeRemotePatchIntoLocal(localParams, sectionData, baseDefaults);
    }
    const merged = localParams ? JSON.parse(JSON.stringify(localParams)) : (baseDefaults ? JSON.parse(JSON.stringify(baseDefaults)) : {});
    if (!sectionData || typeof sectionData !== 'object') return merged;

    if (sectionType === 'bio') {
      const normalized = normalizeHardwareBioChannel(sectionData) || {};
      const bioKeys = BIO_RAW_PARAM_KEYS.concat(BIO_NOTE_PARAM_KEYS);
      for (let i = 0; i < bioKeys.length; i++) {
        const k = bioKeys[i];
        if (normalized[k] !== undefined) {
          merged[k] = Array.isArray(normalized[k]) ? normalized[k].slice() : normalized[k];
        }
      }
      if (normalized.activeScaleBits) {
        merged.activeScaleBits = normalized.activeScaleBits.slice();
      } else if (normalized.scaleType && SCALES[normalized.scaleType]) {
        merged.activeScaleBits = buildScaleBitsFromPreset(normalized.scaleType, merged.scaleRoot || 0);
      }
      return merged;
    }

    if (sectionType === 'voice') {
      const src = (sectionData.params && typeof sectionData.params === 'object') ? sectionData.params : sectionData;
      const base = baseDefaults || {};
      if (src.glide !== undefined && isFinite(Number(src.glide))) merged.glide = Number(src.glide);
      const nestedGroups = ['sources', 'filter', 'lfo', 'pitchLfo', 'filterLfo', 'ampLfo', 'env', 'pitchEnv', 'filterEnv', 'ampEnv', 'fx'];
      for (let i = 0; i < nestedGroups.length; i++) {
        const k = nestedGroups[i];
        if (src[k] && typeof src[k] === 'object') {
          merged[k] = Object.assign({}, base[k] || {}, merged[k] || {}, JSON.parse(JSON.stringify(src[k])));
          if (k === 'sources') {
            merged.sources.osc1 = Object.assign(
              {},
              (base.sources && base.sources.osc1) || {},
              (localParams && localParams.sources && localParams.sources.osc1) || {},
              (src.sources && src.sources.osc1) || {}
            );
            merged.sources.noise = Object.assign(
              {},
              (base.sources && base.sources.noise) || {},
              (localParams && localParams.sources && localParams.sources.noise) || {},
              (src.sources && src.sources.noise) || {}
            );
          }
        }
      }
      return merged;
    }

    if (sectionType === 'wiggle') {
      merged.wiggle = normalizeWiggleConfig(sectionData);
      return merged;
    }

    return merged;
  }

  function filterStreamDirectoryRows(feeds, options = {}) {
    const list = Array.isArray(feeds) ? feeds : [];
    const query = String(options.query || '').trim().toLowerCase();
    const showIdle = Boolean(options.showIdle);
    const showSim = Boolean(options.showSim);
    const routes = Array.isArray(options.channelRoutes) ? options.channelRoutes : [null, null, null, null];
    const txChStats = Array.isArray(options.txChStats) ? options.txChStats : [];

    const rows = [];

    for (let fIdx = 0; fIdx < list.length; fIdx++) {
      const feed = list[fIdx];
      if (!feed || !feed.feedId) continue;

      const isFeedRouted = routes.some(r => r && r.feedId === feed.feedId);
      if (feed.isVirtualUtc && !showSim && !isFeedRouted) {
        continue;
      }

      const chCount = Math.max(1, Math.min(4, parseInt(feed.channels, 10) || 4));
      let anySubActive = false;
      const chPktCounts = [];

      for (let rCh = 0; rCh < chCount; rCh++) {
        const rxPkts = Array.isArray(feed.chStats) && feed.chStats[rCh] ? (feed.chStats[rCh].msgCount || 0) : 0;
        const txPkts = feed.isSelfBroadcast && txChStats[rCh] ? (txChStats[rCh].msgCount || 0) : 0;
        const count = Math.max(rxPkts, txPkts);
        chPktCounts.push(count);
        if (count > 0) anySubActive = true;
      }

      const plantsArr = (feed.config && Array.isArray(feed.config.plants)) ? feed.config.plants : [];

      for (let rCh = 0; rCh < chCount; rCh++) {
        const pktCount = chPktCounts[rCh];
        const routedLocalChs = [];
        for (let lCh = 0; lCh < 4; lCh++) {
          const rt = routes[lCh];
          if (rt && rt.feedId === feed.feedId && (rt.remoteCh || 0) === rCh) {
            routedLocalChs.push(lCh);
          }
        }

        const isActive = Boolean(feed.isVirtualUtc) || pktCount > 0 || Boolean(feed.hasLiveMeta);
        const showAsReadyPlaceholder = !feed.isVirtualUtc && !anySubActive && rCh === 0;
        if (!showIdle && !isActive && routedLocalChs.length === 0 && !showAsReadyPlaceholder) {
          continue;
        }

        const patchObj = Array.isArray(feed.patches) ? feed.patches[rCh] : null;
        const voiceObj = (feed.config && Array.isArray(feed.config.voice)) ? feed.config.voice[rCh] : null;
        const plantInfo = plantsArr[rCh] || null;
        const patchSummary = patchObj
          ? summarizePatch(patchObj)
          : (voiceObj
              ? (voiceObj.preset || (voiceObj.params ? summarizePatch(voiceObj) : ''))
              : '');

        const rowSpecies = (plantInfo && (plantInfo.species || plantInfo.name)) || feed.plantSummary || feed.species || '';

        if (query) {
          const haystack = [
            feed.name || '',
            feed.feedId || '',
            feed.location || '',
            feed.species || '',
            feed.plantSummary || '',
            plantInfo ? (plantInfo.name || '') : '',
            plantInfo ? (plantInfo.species || '') : '',
            plantInfo ? (plantInfo.type || '') : '',
            `s${rCh + 1}`,
            `stream ${rCh + 1}`,
            patchSummary,
            patchObj && patchObj.patchName ? patchObj.patchName : ''
          ].join(' ').toLowerCase();
          if (!haystack.includes(query)) continue;
        }

        rows.push({
          key: `${feed.feedId}:${rCh}`,
          namespace: feed.namespace === 'featured' ? 'featured' : 'feeds',
          isFeatured: feed.namespace === 'featured',
          feedId: feed.feedId,
          feedName: feed.name || feed.feedId,
          location: feed.location || '',
          species: rowSpecies,
          plant: plantInfo,
          remoteCh: rCh,
          streamLabel: `S${rCh + 1}`,
          pktCount,
          isActive: pktCount > 0 || Boolean(feed.isVirtualUtc) || Boolean(feed.hasLiveMeta),
          isVirtualUtc: Boolean(feed.isVirtualUtc),
          isSelfBroadcast: Boolean(feed.isSelfBroadcast),
          routedLocalChs,
          patchSummary,
          hasPatch: Boolean(patchObj || voiceObj)
        });
      }
    }

    rows.sort((a, b) => {
      const aVirt = a.isVirtualUtc ? 1 : 0;
      const bVirt = b.isVirtualUtc ? 1 : 0;
      if (aVirt !== bVirt) return aVirt - bVirt;

      const aRouted = a.routedLocalChs.length > 0 ? 1 : 0;
      const bRouted = b.routedLocalChs.length > 0 ? 1 : 0;
      if (aRouted !== bRouted) return bRouted - aRouted;

      if (a.isSelfBroadcast !== b.isSelfBroadcast) {
        return a.isSelfBroadcast ? -1 : 1;
      }

      if (a.isFeatured !== b.isFeatured) {
        return a.isFeatured ? -1 : 1;
      }

      const aLive = a.pktCount > 0 ? 1 : 0;
      const bLive = b.pktCount > 0 ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;

      const cmpName = a.feedName.localeCompare(b.feedName);
      if (cmpName !== 0) return cmpName;
      return a.remoteCh - b.remoteCh;
    });

    return rows;
  }

  const QUANTIZE_BEAT_STEPS = [
    0,        // 0: FR
    0.0625,   // 1: /64
    0.125,    // 2: /32
    0.25,     // 3: /16
    0.5,      // 4: /8
    1.0,      // 5: /4
    2 / 3,    // 6: /4T
    2.0,      // 7: /2
    4.0       // 8: 1B
  ];

  function computeClockPhaseAtTime(queryAudioTime, anchorAudioTime = 0, anchorTotalBeats = 0, bpm = 120, beatsPerBar = 4, ppqn = 24) {
    const safeBpm = Math.max(20, Math.min(300, Number(bpm) || 120));
    const safeBpb = Math.max(1, Math.round(Number(beatsPerBar) || 4));
    const safePpqn = Math.max(1, Math.round(Number(ppqn) || 24));
    const secPerBeat = 60 / safeBpm;
    const elapsedSec = (Number(queryAudioTime) || 0) - (Number(anchorAudioTime) || 0);
    const rawBeats = (Number(anchorTotalBeats) || 0) + (elapsedSec / secPerBeat);
    const totalBeats = rawBeats >= 0 ? rawBeats : 0;

    const cycle = totalBeats / safeBpb;
    const barIndex = Math.floor(cycle + 1e-9);
    const beatInBarFloat = ((totalBeats % safeBpb) + safeBpb) % safeBpb;
    const beatIndex = Math.floor(beatInBarFloat + 1e-9) % safeBpb;
    const beatPhase = Math.max(0, Math.min(0.999999, beatInBarFloat - Math.floor(beatInBarFloat)));
    const barPhase = Math.max(0, Math.min(0.999999, beatInBarFloat / safeBpb));
    const totalTicks = Math.floor(totalBeats * safePpqn + 1e-6);
    const ticksPerBar = safeBpb * safePpqn;
    const tickInBar = ((totalTicks % ticksPerBar) + ticksPerBar) % ticksPerBar;

    return {
      bpm: safeBpm,
      totalBeats,
      cycle,
      barIndex,
      beatIndex,
      beatInBar: beatIndex,
      beatNumber: beatIndex + 1,
      isDownbeat: beatIndex === 0,
      barPhase,
      beatPhase,
      tickCount: totalTicks,
      tickInBar
    };
  }

  function quantizeAudioTimestamp(rawAudioTime, anchorAudioTime = 0, bpm = 120, quantizeStep = 0, anchorTotalBeats = 0, beatsPerBar = 4) {
    const t = Number(rawAudioTime) || 0;
    const stepIdx = Math.max(0, Math.min(QUANTIZE_BEAT_STEPS.length - 1, Math.round(Number(quantizeStep) || 0)));
    const stepBeats = QUANTIZE_BEAT_STEPS[stepIdx];
    if (!stepBeats || stepBeats <= 0) return t;

    const safeBpm = Math.max(20, Math.min(300, Number(bpm) || 120));
    const safeBpb = Math.max(1, Math.round(Number(beatsPerBar) || 4));
    const secPerBeat = 60 / safeBpm;

    const barOriginAudioTime = (Number(anchorAudioTime) || 0) - ((Number(anchorTotalBeats) || 0) * secPerBeat);
    const beatsFromOrigin = (t - barOriginAudioTime) / secPerBeat;

    const barIdx = Math.floor((beatsFromOrigin + 1e-7) / safeBpb);
    const barStartBeats = barIdx * safeBpb;
    const offsetInBar = Math.max(0, beatsFromOrigin - barStartBeats);
    let snappedInBar = Math.ceil((offsetInBar - 1e-6) / stepBeats) * stepBeats;
    if (snappedInBar >= safeBpb - 1e-6) {
      snappedInBar = safeBpb;
    }
    const targetTotalBeats = barStartBeats + snappedInBar;
    return barOriginAudioTime + (targetTotalBeats * secPerBeat);
  }

  function normalizeEnvSensorPayload(payload, nowMs = Date.now()) {
    if (!payload || typeof payload !== 'object') return null;

    const rawTC = payload.tC !== undefined ? Number(payload.tC) : (payload.tempC !== undefined ? Number(payload.tempC) : NaN);
    const rawTF = payload.tF !== undefined ? Number(payload.tF) : (payload.tempF !== undefined ? Number(payload.tempF) : NaN);
    const rawRh = payload.rh !== undefined ? Number(payload.rh) : (payload.humidity !== undefined ? Number(payload.humidity) : NaN);
    const rawLux = payload.lux !== undefined ? Number(payload.lux) : NaN;
    const rawCo2 = payload.co2 !== undefined ? Number(payload.co2) : NaN;

    let tC = null;
    let tF = null;
    if (Number.isFinite(rawTC) && rawTC >= -60 && rawTC <= 130) {
      tC = Math.round(rawTC * 10) / 10;
      tF = Number.isFinite(rawTF) ? (Math.round(rawTF * 10) / 10) : (Math.round(((rawTC * 1.8) + 32) * 10) / 10);
    } else if (Number.isFinite(rawTF) && rawTF >= -76 && rawTF <= 266) {
      tF = Math.round(rawTF * 10) / 10;
      tC = Math.round(((rawTF - 32) / 1.8) * 10) / 10;
    }

    const rh = (Number.isFinite(rawRh) && rawRh >= 0 && rawRh <= 100) ? (Math.round(rawRh * 10) / 10) : null;
    const lux = (Number.isFinite(rawLux) && rawLux >= 0) ? Math.round(rawLux) : null;
    const co2 = (Number.isFinite(rawCo2) && rawCo2 >= 0) ? Math.round(rawCo2) : null;

    if (tF === null && rh === null && lux === null && co2 === null) {
      return null;
    }

    let ch = null;
    if (typeof payload.ch === 'number' && Number.isInteger(payload.ch) && payload.ch >= 0 && payload.ch <= 3) {
      ch = payload.ch;
    }

    const rawTs = Number(payload.ts);
    const ts = (Number.isFinite(rawTs) && rawTs > 0) ? rawTs : nowMs;
    const sensor = String(payload.sensor || 'sht4x').trim().slice(0, 24) || 'sht4x';

    return {
      sensor,
      ch,
      tC,
      tF,
      rh,
      lux,
      co2,
      ts,
      receivedAt: nowMs
    };
  }

  function formatEnvSensorDisplay(envObj, unit = 'F') {
    if (!envObj || typeof envObj !== 'object') return '';
    const useCelsius = String(unit || 'F').toUpperCase() === 'C';
    if (useCelsius && envObj.tC !== null && envObj.tC !== undefined && Number.isFinite(envObj.tC)) {
      return `${Math.round(envObj.tC)}\u00B0C`;
    }
    if (envObj.tF !== null && envObj.tF !== undefined && Number.isFinite(envObj.tF)) {
      return `${Math.round(envObj.tF)}\u00B0F`;
    }
    if (envObj.tC !== null && envObj.tC !== undefined && Number.isFinite(envObj.tC)) {
      const calcF = (envObj.tC * 1.8) + 32;
      return `${Math.round(calcF)}\u00B0F`;
    }
    if (envObj.rh !== null && envObj.rh !== undefined && Number.isFinite(envObj.rh)) {
      return `${Math.round(envObj.rh)}%RH`;
    }
    if (envObj.lux !== null && envObj.lux !== undefined && Number.isFinite(envObj.lux)) {
      return `${Math.round(envObj.lux)}lx`;
    }
    if (envObj.co2 !== null && envObj.co2 !== undefined && Number.isFinite(envObj.co2)) {
      return `${Math.round(envObj.co2)}ppm`;
    }
    return '';
  }

  function formatEnvSensorTooltip(envObj) {
    if (!envObj || typeof envObj !== 'object') return '';
    const parts = [];
    if (envObj.tF !== null && envObj.tF !== undefined && Number.isFinite(envObj.tF)) {
      const cPart = (envObj.tC !== null && envObj.tC !== undefined && Number.isFinite(envObj.tC))
        ? ` (${envObj.tC.toFixed(1)}\u00B0C)`
        : '';
      parts.push(`${envObj.tF.toFixed(1)}\u00B0F${cPart}`);
    }
    if (envObj.rh !== null && envObj.rh !== undefined && Number.isFinite(envObj.rh)) {
      parts.push(`${Math.round(envObj.rh)}% RH`);
    }
    if (envObj.lux !== null && envObj.lux !== undefined && Number.isFinite(envObj.lux)) {
      parts.push(`${envObj.lux} lx`);
    }
    if (envObj.co2 !== null && envObj.co2 !== undefined && Number.isFinite(envObj.co2)) {
      parts.push(`${envObj.co2} ppm CO2`);
    }
    return parts.join(' \u00B7 ');
  }

  function shouldEmitEnvOnChange(prevEmitted, nextEnv, nowMs = Date.now(), opts = {}) {
    if (!nextEnv || typeof nextEnv !== 'object') return false;
    if (!prevEmitted || typeof prevEmitted !== 'object') return true;

    const cooldownMs = opts.cooldownMs !== undefined ? Number(opts.cooldownMs) : 1000;
    const heartbeatMs = opts.heartbeatMs !== undefined ? Number(opts.heartbeatMs) : 60000;
    const deadbandTempF = opts.deadbandTempF !== undefined ? Number(opts.deadbandTempF) : 0.5;
    const deadbandRh = opts.deadbandRh !== undefined ? Number(opts.deadbandRh) : 1.5;

    const prevTime = Number(prevEmitted.emittedAt ?? prevEmitted.receivedAt ?? 0);
    const elapsed = nowMs - prevTime;
    if (prevTime > 0 && elapsed >= heartbeatMs) return true;
    if (prevTime > 0 && elapsed < cooldownMs) return false;

    if (Number.isFinite(nextEnv.tF) && Number.isFinite(prevEmitted.tF)) {
      if (Math.abs(nextEnv.tF - prevEmitted.tF) >= deadbandTempF) return true;
    } else if (Number.isFinite(nextEnv.tF) !== Number.isFinite(prevEmitted.tF)) {
      return true;
    }

    if (Number.isFinite(nextEnv.rh) && Number.isFinite(prevEmitted.rh)) {
      if (Math.abs(nextEnv.rh - prevEmitted.rh) >= deadbandRh) return true;
    } else if (Number.isFinite(nextEnv.rh) !== Number.isFinite(prevEmitted.rh)) {
      return true;
    }

    if (Number.isFinite(nextEnv.lux)) {
      if (!Number.isFinite(prevEmitted.lux) || Math.abs(nextEnv.lux - prevEmitted.lux) >= Math.max(5, Math.abs(prevEmitted.lux) * 0.05)) {
        return true;
      }
    }

    if (Number.isFinite(nextEnv.co2)) {
      if (!Number.isFinite(prevEmitted.co2) || Math.abs(nextEnv.co2 - prevEmitted.co2) >= 15) {
        return true;
      }
    }

    return false;
  }

  function inferColumnMetricMeta(colName, fileColumns = [], opts = {}) {
    if (opts && opts.forceBiodata) {
      return { isBiodata: true, unit: '\u00B5S', heading: 'ADMITTANCE' };
    }
    if (opts && opts.forceMidiOnly) {
      return { isBiodata: false, unit: '', heading: 'MIDI EVENTS' };
    }

    const rawCol = String(colName || '').trim();
    const lower = rawCol.toLowerCase();
    const colsLower = Array.isArray(fileColumns) ? fileColumns.map(c => String(c || '').trim().toLowerCase()) : [];

    const isExplicitConductance =
      /(^|[_\s-])(conductance|admittance|microsiemens|siemens)([_\s-]|$)/i.test(lower) ||
      /(^|[_\s-])(us|\u00b5s|biometric_us|gsr_us)$/i.test(lower) ||
      ((lower === 'raw_ticks' || lower === 'ticks') && colsLower.some(c => c.includes('conductance')));

    if (isExplicitConductance) {
      return { isBiodata: true, unit: '\u00B5S', heading: 'ADMITTANCE' };
    }

    let unit = '';
    if (/(^|[_\s-])(millivolts?|mv)$/i.test(lower)) unit = 'mV';
    else if (/(^|[_\s-])(volts?|voltage|vdc|vac)$/i.test(lower)) unit = 'V';
    else if (/(^|[_\s-])(milliamps?|ma)$/i.test(lower)) unit = 'mA';
    else if (/(^|[_\s-])(amps?|amperes?)$/i.test(lower)) unit = 'A';
    else if (/(^|[_\s-])(kpa|kilopascals?)$/i.test(lower)) unit = 'kPa';
    else if (/(^|[_\s-])(hpa|mbar)$/i.test(lower)) unit = 'hPa';
    else if (/(^|[_\s-])(psi)$/i.test(lower)) unit = 'psi';
    else if (/((temp|deg)[_\s-]*c|celsius)$/i.test(lower)) unit = '\u00B0C';
    else if (/((temp|deg)[_\s-]*f|fahrenheit)$/i.test(lower)) unit = '\u00B0F';
    else if (/(^|[_\s-])(dps|deg_per_s)$/i.test(lower)) unit = 'dps';
    else if (/(^|[_\s-])(mph)$/i.test(lower)) unit = 'mph';
    else if (/(^|[_\s-])(mps|m_per_s)$/i.test(lower)) unit = 'm/s';
    else if (/(^|[_\s-])(kph|kmh)$/i.test(lower)) unit = 'km/h';
    else if (/(^|[_\s-])(knots?|kts)$/i.test(lower)) unit = 'kn';
    else if (/(^|[_\s-])(bpm)$/i.test(lower)) unit = 'BPM';
    else if (/(^|[_\s-])(hz|hertz)$/i.test(lower)) unit = 'Hz';
    else if (/(^|[_\s-])(pct|percent|rh|humidity)$/i.test(lower)) unit = '%';
    else if (/(^|[_\s-])(ppm)$/i.test(lower)) unit = 'ppm';
    else if (/(^|[_\s-])(lux|lx)$/i.test(lower)) unit = 'lx';

    let cleaned = rawCol
      .replace(/[_\s-]+/g, ' ')
      .trim()
      .toUpperCase();

    if (/^(TEMP C|COOLANT TEMP C|AIR TEMP C)$/.test(cleaned) || cleaned.endsWith(' TEMP C')) {
      cleaned = cleaned.replace(/\s+C$/, '');
    } else if (cleaned.endsWith(' TEMP F')) {
      cleaned = cleaned.replace(/\s+F$/, '');
    }

    if (!cleaned || cleaned === 'VALUE' || cleaned === 'VAL' || cleaned === 'DATA') {
      cleaned = 'RAW DATA';
    } else if (cleaned.length > 16) {
      cleaned = cleaned.slice(0, 16).trim();
    }

    return {
      isBiodata: false,
      unit,
      heading: cleaned
    };
  }

  function formatChannelMetricValue(val, metricMeta = null, includeUnit = true) {
    const num = Number(val);
    if (!Number.isFinite(num)) return includeUnit && (!metricMeta || metricMeta.isBiodata !== false) ? '0.0 \u00B5S' : '0.0';

    const isBio = !metricMeta || metricMeta.isBiodata !== false;
    if (isBio) {
      const absBio = Math.abs(num);
      const s = absBio >= 20 ? num.toFixed(1) : (absBio >= 0.1 || absBio === 0 ? num.toFixed(2) : num.toFixed(3));
      return includeUnit ? `${s} \u00B5S` : s;
    }

    const abs = Math.abs(num);
    let s;
    if (abs === 0) s = '0.0';
    else if (abs >= 10000) s = Math.round(num).toString();
    else if (abs >= 10) s = num.toFixed(1);
    else if (abs >= 1) s = num.toFixed(2);
    else s = num.toFixed(3);

    const unit = (metricMeta && metricMeta.unit) ? String(metricMeta.unit) : '';
    return (includeUnit && unit) ? `${s} ${unit}` : s;
  }

  return {
    MQTT_ROOT,
    DEFAULT_555_CAL,
    CALIBRATION_FACTOR,
    SCALES,
    QUANTIZE_BEAT_STEPS,
    HW_BROKER_PRESETS,
    BIO_RAW_PARAM_KEYS,
    BIO_NOTE_PARAM_KEYS,
    VOICE_PARAM_KEYS,
    LOCAL_ONLY_PARAM_KEYS,
    DEFAULT_WIGGLE_CONFIG,
    WIGGLE_SYNTH_TARGETS,
    get555Calibration,
    set555Calibration,
    ticksToConductance,
    conductanceToTicks,
    resolveBioRecordValue,
    evaluateBioSampleWindow,
    sonifyBioSample,
    computeWindowStats,
    mapScale,
    applySpreadCurve,
    decodeScaleBits,
    encodeScaleMask,
    buildScaleBitsFromPreset,
    scaleNote,
    encodeThresholdCC,
    decodeThresholdCC,
    makeTimestampSlug,
    sanitizeSessionFilename,
    classifyHardwareError,
    computeSafeEnvelopeTimings,
    evalAdsrAtTime,
    toggleChannelRoute,
    isLiveFeedMetaFresh,
    sanitizeBrokerHostInput,
    resolveWssUrlForHardwareHost,
    buildHardwareNetConfigCommand,
    normalizeEnvRateMs,
    formatEnvRateLabel,
    buildHardwareEnvConfigCommand,
    parseStreamSelectValue,
    buildBiolistenerTopic,
    parseBiolistenerTopic,
    classifySynthParamChange,
    isReservedHardwareConfigCC,
    normalizeWiggleConfig,
    buildHardwareWiggleConfigCommand,
    sanitizeHardwareVoiceName,
    encodeCompactVoicePatch,
    decodeCompactVoicePatch,
    buildHardwareVoicePatchCommand,
    buildRemoteCtrlSetPayload,
    computeTanhFlow,
    shapeWiggleValue,
    BioFlowInterpolator,
    normalizeHardwareBioChannel,
    normalizeFeedConfigPayload,
    transformListenerNote,
    summarizePatch,
    extractShareablePatch,
    extractSplitConfigSections,
    mergeRemotePatchIntoLocal,
    mergeRemoteConfigSectionIntoLocal,
    filterStreamDirectoryRows,
    computeClockPhaseAtTime,
    quantizeAudioTimestamp,
    normalizeEnvSensorPayload,
    formatEnvSensorDisplay,
    formatEnvSensorTooltip,
    shouldEmitEnvOnChange,
    inferColumnMetricMeta,
    formatChannelMetricValue,
    LineStreamParser,
    PlayoutSyncController,
    planSmoothRawBatchSchedule,
    MqttCodec,
    concatBytes
  };
});

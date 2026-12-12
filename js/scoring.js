/**
 * Vertical roughness from a phone accelerometer.
 *
 * Gravity is the slow part of accelerationIncludingGravity. Project onto that
 * axis, high-pass it, and take a one-second RMS. Divide by speed so the same
 * road doesn't look worse just because you drove faster. Spikes over a fixed
 * threshold, separated along the road, are bump events.
 */

import { haversineM } from './geo.js';

export const DEFAULTS = Object.freeze({
  gravityTauSec: 0.75,
  highpassTauSec: 0.28,
  rmsWindowSec: 1,
  warmupSec: 1.4,
  minSpeedMps: 4.5,
  bumpThresholdMps2: 6.5,
  bumpMinSeparationM: 18,
  fixMaxAgeSec: 2.5,
  scaleDetectSec: 0.35,
});

function pole(dt, tau) {
  if (!(dt > 0) || !(tau > 0)) return 0;
  return 1 - Math.exp(-dt / tau);
}

export function createTracker(options = {}) {
  const opts = { ...DEFAULTS, ...options };
  return {
    opts,
    scale: Number.isFinite(options.scale) ? options.scale : null,
    scaleSamples: [],
    g: null,
    vLp: 0,
    vLpReady: false,
    startT: null,
    filterT0: null,
    lastT: null,
    lastFilterT: null,
    window: [],
    sumSq: 0,
    rms: 0,
    ready: false,
    lastFix: null,
    lastBumpPos: null,
  };
}

function resetFilters(tracker, t) {
  tracker.g = null;
  tracker.vLpReady = false;
  tracker.window = [];
  tracker.sumSq = 0;
  tracker.rms = 0;
  tracker.ready = false;
  tracker.filterT0 = t;
  tracker.lastFilterT = null;
}

/**
 * @returns {{hp:number, rms:number, ready:boolean, bump:object|null}}
 */
export function pushMotion(tracker, sample) {
  const none = { hp: 0, rms: tracker.rms || 0, ready: false, bump: null };
  if (
    !sample ||
    !Number.isFinite(sample.t) ||
    !Number.isFinite(sample.x) ||
    !Number.isFinite(sample.y) ||
    !Number.isFinite(sample.z)
  ) {
    return none;
  }

  const t = sample.t;
  if (tracker.startT == null) tracker.startT = t;

  if (tracker.scale == null) {
    tracker.scaleSamples.push(Math.hypot(sample.x, sample.y, sample.z));
    const elapsed = t - tracker.startT;
    if (
      elapsed >= tracker.opts.scaleDetectSec &&
      tracker.scaleSamples.length >= 8
    ) {
      const sorted = [...tracker.scaleSamples].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      // Some phones report g-units (~1), others m/s² (~9.8).
      tracker.scale = med < 3 ? 9.80665 : 1;
      resetFilters(tracker, t);
    } else {
      tracker.lastT = t;
      return none;
    }
  }

  const x = sample.x * tracker.scale;
  const y = sample.y * tracker.scale;
  const z = sample.z * tracker.scale;
  const dt = tracker.lastFilterT == null ? 0 : t - tracker.lastFilterT;

  if (dt > 1) {
    resetFilters(tracker, t);
    tracker.lastFilterT = t;
    tracker.lastT = t;
    return none;
  }

  if (tracker.g == null) {
    tracker.g = { x, y, z };
    tracker.filterT0 = t;
  } else if (dt > 0) {
    const a = pole(dt, tracker.opts.gravityTauSec);
    tracker.g.x += a * (x - tracker.g.x);
    tracker.g.y += a * (y - tracker.g.y);
    tracker.g.z += a * (z - tracker.g.z);
  }

  const gmag = Math.hypot(tracker.g.x, tracker.g.y, tracker.g.z) || 1;
  const vertical = (x * tracker.g.x + y * tracker.g.y + z * tracker.g.z) / gmag;

  let hp = 0;
  if (!tracker.vLpReady) {
    tracker.vLp = vertical;
    tracker.vLpReady = true;
  } else if (dt > 0) {
    const a = pole(dt, tracker.opts.highpassTauSec);
    tracker.vLp += a * (vertical - tracker.vLp);
    hp = vertical - tracker.vLp;
  }

  if (dt > 0) {
    tracker.window.push({ t, hp });
    tracker.sumSq += hp * hp;
    const horizon = t - tracker.opts.rmsWindowSec;
    while (tracker.window.length && tracker.window[0].t < horizon) {
      const old = tracker.window.shift();
      tracker.sumSq -= old.hp * old.hp;
    }
    if (tracker.sumSq < 0) tracker.sumSq = 0;
  }

  const rms = tracker.window.length
    ? Math.sqrt(tracker.sumSq / tracker.window.length)
    : 0;
  const ready =
    tracker.filterT0 != null &&
    t - tracker.filterT0 >= tracker.opts.warmupSec &&
    tracker.window.length >= 5;

  tracker.rms = rms;
  tracker.ready = ready;
  tracker.lastFilterT = t;
  tracker.lastT = t;

  let bump = null;
  const fix = tracker.lastFix;
  const fixFresh = fix && t - fix.t <= tracker.opts.fixMaxAgeSec;
  if (
    ready &&
    fixFresh &&
    fix.speed >= tracker.opts.minSpeedMps &&
    Math.abs(hp) >= tracker.opts.bumpThresholdMps2
  ) {
    const pos = { lat: fix.lat, lon: fix.lon };
    const far =
      !tracker.lastBumpPos ||
      haversineM(tracker.lastBumpPos, pos) >= tracker.opts.bumpMinSeparationM;
    if (far) {
      bump = {
        lat: pos.lat,
        lon: pos.lon,
        heading: fix.heading,
        severity: Math.abs(hp),
        t,
      };
      tracker.lastBumpPos = pos;
    }
  }

  return { hp, rms, ready, bump };
}

export function pushFix(tracker, fix) {
  tracker.lastFix = {
    t: fix.t,
    lat: fix.lat,
    lon: fix.lon,
    speed: fix.speed,
    heading: Number.isFinite(fix.heading) ? fix.heading : null,
  };
}

/** Pair the latest GPS fix with the current RMS. Slow samples score as null. */
export function consumeReading(tracker) {
  const fix = tracker.lastFix;
  if (!fix || !tracker.ready) return null;
  const tooSlow = !(fix.speed >= tracker.opts.minSpeedMps);
  return {
    raw: tooSlow ? null : tracker.rms / fix.speed,
    rms: tracker.rms,
    speed: fix.speed,
    lat: fix.lat,
    lon: fix.lon,
    heading: fix.heading,
    tooSlow,
  };
}

export function scoreFromRms(rms, speed, minSpeed = DEFAULTS.minSpeedMps) {
  if (!(speed >= minSpeed) || !(rms >= 0)) return null;
  return rms / speed;
}

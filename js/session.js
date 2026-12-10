/**
 * Live recording. Motion permission must be requested from the tap that
 * starts this — call motionPermissionFromGesture() inside the click handler,
 * before any await.
 */

import { bearingDeg, haversineM } from './geo.js';
import { consumeReading, createTracker, pushFix, pushMotion } from './scoring.js';

export const MAX_ACCURACY_M = 80;
const JUMP_M = 400;

export function motionPermissionFromGesture() {
  const D = globalThis.DeviceMotionEvent;
  if (D && typeof D.requestPermission === 'function') return D.requestPermission();
  return Promise.resolve('granted');
}

export function requestWakeLock() {
  if (!navigator.wakeLock?.request) return Promise.resolve(null);
  return navigator.wakeLock.request('screen').catch(() => null);
}

export function startRecording({ onTick, onError }) {
  const tracker = createTracker();
  const samples = [];
  const bumps = [];
  let bumpsSince = 0;
  let lastFixPos = null;
  let watchId = null;
  let stopped = false;
  let sawMotion = false;
  let wakeLock = null;
  const startedAt = new Date().toISOString();

  function tick(raw) {
    const fix = tracker.lastFix;
    onTick({
      speed: fix ? fix.speed : null,
      rms: tracker.rms || 0,
      ready: Boolean(tracker.ready),
      bumps: bumps.length,
      raw: raw ?? null,
      sawMotion,
    });
  }

  function onMotion(ev) {
    const a = ev.accelerationIncludingGravity;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)) return;
    sawMotion = true;
    const t = performance.now() / 1000;
    const out = pushMotion(tracker, { t, x: a.x, y: a.y, z: a.z });
    if (out.bump) {
      bumps.push({
        id: crypto.randomUUID(),
        lat: out.bump.lat,
        lon: out.bump.lon,
        heading: out.bump.heading,
        severity: out.bump.severity,
        t: out.bump.t,
      });
      bumpsSince += 1;
    }
    tick(null);
  }

  function onPos(pos) {
    const c = pos.coords;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return;
    const t = performance.now() / 1000;
    const cur = { lat: c.latitude, lon: c.longitude, t };
    if (Number.isFinite(c.accuracy) && c.accuracy > MAX_ACCURACY_M) {
      tick(null);
      return;
    }
    if (lastFixPos && haversineM(lastFixPos, cur) > JUMP_M) {
      lastFixPos = cur;
      tick(null);
      return;
    }
    let speed = c.speed;
    if (!Number.isFinite(speed) || speed < 0) {
      if (lastFixPos) {
        const dt = t - lastFixPos.t;
        speed = dt > 0.2 ? haversineM(lastFixPos, cur) / dt : 0;
      } else {
        speed = 0;
      }
    }
    let heading = c.heading;
    if (!Number.isFinite(heading)) {
      heading = lastFixPos && speed >= 4.5 ? bearingDeg(lastFixPos, cur) : null;
    }
    pushFix(tracker, {
      t,
      lat: cur.lat,
      lon: cur.lon,
      speed,
      heading: Number.isFinite(heading) ? heading : null,
    });
    const reading = consumeReading(tracker);
    if (reading && reading.raw != null && Number.isFinite(heading)) {
      samples.push({
        t,
        lat: cur.lat,
        lon: cur.lon,
        speed,
        heading,
        raw: reading.raw,
        bumps: bumpsSince,
      });
      bumpsSince = 0;
    } else {
      bumpsSince = 0;
    }
    lastFixPos = cur;
    tick(reading ? reading.raw : null);
  }

  function onGeoError(err) {
    onError(err && err.code === 1 ? 'denied' : 'geo');
  }

  window.addEventListener('devicemotion', onMotion);
  if (!navigator.geolocation) onError('geo');
  else {
    watchId = navigator.geolocation.watchPosition(onPos, onGeoError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000,
    });
  }

  async function keepAwake() {
    const lock = await requestWakeLock();
    if (stopped) {
      if (lock) lock.release().catch(() => {});
      return;
    }
    wakeLock = lock;
  }
  void keepAwake();

  function onVis() {
    if (document.visibilityState === 'visible' && !stopped) void keepAwake();
  }
  document.addEventListener('visibilitychange', onVis);

  const motionWatch = setTimeout(() => {
    if (!stopped && !sawMotion) onError('motion');
  }, 8000);

  return {
    async stop() {
      stopped = true;
      clearTimeout(motionWatch);
      window.removeEventListener('devicemotion', onMotion);
      document.removeEventListener('visibilitychange', onVis);
      if (watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
      try {
        if (wakeLock) await wakeLock.release();
      } catch {
        /* already released */
      }
      return { samples, bumps, startedAt, endedAt: new Date().toISOString(), sawMotion };
    },
  };
}

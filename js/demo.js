/**
 * A synthetic out-and-back isn't required: the phone is "driven" twice along
 * the real Lake Placid → Keene road, through the same scorer as a live trip.
 * Smooth, ordinary, then rough, with three potholes on the rough third and a
 * short stop that must not score.
 */

import { DEMO_PATH } from './demo-path.js';
import { bearingDeg, haversineM } from './geo.js';
import { consumeReading, createTracker, pushFix, pushMotion } from './scoring.js';

const G = 9.80665;
const SPEED = 12;
const HZ = 40;
const AMP = { smooth: 0.34, moderate: 1.22, rough: 2.55 };

function pathLength(path) {
  const seg = [];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const len = haversineM(
      { lat: path[i - 1][0], lon: path[i - 1][1] },
      { lat: path[i][0], lon: path[i][1] },
    );
    seg.push(len);
    total += len;
  }
  return { seg, total };
}

function buildFixes(path) {
  const { seg, total } = pathLength(path);
  const potholeAt = [0.7, 0.82, 0.93].map((f) => f * total);
  const stopAt = total * 0.5;
  const fixes = [];
  let t = 0;
  let travelled = 0;
  let stopped = false;

  function pose(dist) {
    let d = dist;
    let i = 0;
    while (i < seg.length - 1 && d > seg[i]) {
      d -= seg[i];
      i += 1;
    }
    const len = seg[i] || 1;
    const f = Math.max(0, Math.min(1, d / len));
    const a = path[i];
    const b = path[i + 1];
    const lat = a[0] + (b[0] - a[0]) * f;
    const lon = a[1] + (b[1] - a[1]) * f;
    const heading = bearingDeg({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    return { lat, lon, heading };
  }

  while (travelled < total - 0.4) {
    const { lat, lon, heading } = pose(travelled);
    if (!stopped && travelled >= stopAt) {
      for (let s = 0; s < 6; s++) {
        fixes.push({
          t,
          lat,
          lon,
          speed: 0,
          heading,
          distAlong: travelled,
          potholeAt,
          total,
        });
        t += 1;
      }
      stopped = true;
    }
    fixes.push({
      t,
      lat,
      lon,
      speed: SPEED,
      heading,
      distAlong: travelled,
      potholeAt,
      total,
    });
    t += 1;
    travelled += SPEED;
  }
  return fixes;
}

function poseBetween(fixes, index, tm) {
  const i = Math.max(0, index - 1);
  const a = fixes[i];
  const b = fixes[Math.min(fixes.length - 1, i + 1)];
  const span = b.t - a.t;
  const u = span > 0 ? Math.max(0, Math.min(1, (tm - a.t) / span)) : 0;
  return {
    lat: a.lat + (b.lat - a.lat) * u,
    lon: a.lon + (b.lon - a.lon) * u,
    speed: a.speed,
    heading: a.heading,
    distAlong: a.distAlong + (b.distAlong - a.distAlong) * u,
    potholeAt: a.potholeAt,
    total: a.total,
  };
}

function vertical(st, tm) {
  if (!(st.speed >= 1)) return 0.05 * Math.sin(2 * Math.PI * 1.7 * tm);
  const f = st.distAlong / st.total;
  const amp = f < 0.33 ? AMP.smooth : f < 0.66 ? AMP.moderate : AMP.rough;
  let y = amp * Math.sin(2 * Math.PI * 9 * tm);
  y += 0.045 * Math.sin(2 * Math.PI * 21 * tm + 0.4);
  if (f >= 0.66 && st.potholeAt) {
    for (const d0 of st.potholeAt) {
      const dt = (st.distAlong - d0) / SPEED;
      if (dt >= 0 && dt <= 0.16) y += 28 * Math.sin(Math.PI * (dt / 0.16));
    }
  }
  return y;
}

export function runLap(fixes) {
  const tracker = createTracker({ scale: 1 });
  const samples = [];
  const bumps = [];
  const tEnd = fixes[fixes.length - 1].t;
  const steps = Math.round(tEnd * HZ);
  let nextFix = 0;

  for (let i = 0; i <= steps; i++) {
    const tm = i / HZ;
    const st = poseBetween(fixes, nextFix, tm);
    const out = pushMotion(tracker, {
      t: tm,
      x: 0.07 * Math.sin(2 * Math.PI * 7.5 * tm),
      y: 0.05 * Math.sin(2 * Math.PI * 6.1 * tm + 0.6),
      z: G + vertical(st, tm),
    });
    if (out.bump) bumps.push(out.bump);

    while (nextFix < fixes.length && fixes[nextFix].t <= tm + 1e-9) {
      const fix = fixes[nextFix];
      pushFix(tracker, fix);
      nextFix += 1;
      // Readings are taken with the motion that just ran, then on later
      // iterations the window advances. Consume once per fix.
      // Imported lazily below to keep this function's order obvious.
      const reading = consumeReading(tracker);
      if (reading && reading.raw != null && fix.speed >= tracker.opts.minSpeedMps) {
        samples.push({
          t: fix.t,
          lat: fix.lat,
          lon: fix.lon,
          speed: fix.speed,
          heading: fix.heading,
          raw: reading.raw,
          bumps: 0,
        });
      }
    }
  }

  for (const b of bumps) {
    let host = null;
    for (const s of samples) {
      if (s.t <= b.t + 1e-6) host = s;
      else break;
    }
    if (host) host.bumps += 1;
  }

  return { samples, bumps };
}

export function simulateDemo() {
  const fixes = buildFixes(DEMO_PATH);
  return {
    trips: [runLap(fixes), runLap(fixes)],
    fixes,
  };
}

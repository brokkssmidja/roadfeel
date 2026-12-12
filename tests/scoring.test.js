import assert from 'node:assert/strict';
import test from 'node:test';
import { offsetMeters } from '../js/geo.js';
import {
  consumeReading,
  createTracker,
  pushFix,
  pushMotion,
  scoreFromRms,
} from '../js/scoring.js';

const G = 9.80665;
const ORIGIN = { lat: 44.28, lon: -73.98 };

function run(tracker, { seconds, hz, accel, speed = 12, heading = 0 }) {
  const bumps = [];
  let last = null;
  for (let i = 0; i <= Math.round(seconds * hz); i++) {
    const t = i / hz;
    const dist = speed * t;
    const pos = offsetMeters(ORIGIN, heading, dist);
    if (i % hz === 0) pushFix(tracker, { t, ...pos, speed, heading });
    const a = accel(t);
    const out = pushMotion(tracker, { t, x: a.x, y: a.y, z: a.z });
    if (out.bump) bumps.push(out.bump);
    last = out;
  }
  return { bumps, last, reading: consumeReading(tracker) };
}

test('steady gravity settles to a near-zero roughness', () => {
  const tracker = createTracker({ scale: 1 });
  const { last } = run(tracker, {
    seconds: 4,
    hz: 50,
    accel: () => ({ x: 0, y: 0, z: G }),
  });
  assert.ok(last.ready);
  assert.ok(last.rms < 0.05, `rms ${last.rms}`);
});

test('vertical sine survives the high-pass; horizontal shake does not', () => {
  const vertical = createTracker({ scale: 1 });
  const horizontal = createTracker({ scale: 1 });
  const amp = 2;
  const wave = (t) => amp * Math.sin(2 * Math.PI * 10 * t);
  const v = run(vertical, {
    seconds: 4,
    hz: 50,
    accel: (t) => ({ x: 0, y: 0, z: G + wave(t) }),
  });
  const h = run(horizontal, {
    seconds: 4,
    hz: 50,
    accel: (t) => ({ x: wave(t), y: 0, z: G }),
  });
  assert.ok(v.last.rms > 1.05 && v.last.rms < 1.6, `vertical rms ${v.last.rms}`);
  assert.ok(h.last.rms < 0.25, `horizontal rms ${h.last.rms}`);
  assert.ok(v.last.rms / Math.max(h.last.rms, 1e-6) > 6);
});

test('vibration along a tilted gravity vector still counts as vertical', () => {
  const gx = 0;
  const gy = 5;
  const gz = Math.sqrt(G * G - 25);
  const mag = Math.hypot(gx, gy, gz);
  const ux = gx / mag;
  const uy = gy / mag;
  const uz = gz / mag;
  const tracker = createTracker({ scale: 1 });
  const { last } = run(tracker, {
    seconds: 4,
    hz: 50,
    accel: (t) => {
      const vib = 2 * Math.sin(2 * Math.PI * 10 * t);
      return { x: gx + ux * vib, y: gy + uy * vib, z: gz + uz * vib };
    },
  });
  assert.ok(last.rms > 1.0 && last.rms < 1.65, `tilted rms ${last.rms}`);
});

test('raw score divides by speed and drops samples under the minimum', () => {
  assert.equal(scoreFromRms(1.4, 2), null);
  assert.equal(scoreFromRms(1.4, 0), null);
  assert.ok(Math.abs(scoreFromRms(1.4, 10) / scoreFromRms(1.4, 20) - 2) < 1e-12);

  const tracker = createTracker({ scale: 1 });
  run(tracker, {
    seconds: 3.2,
    hz: 40,
    accel: (t) => ({ x: 0, y: 0, z: G + 1.5 * Math.sin(2 * Math.PI * 8 * t) }),
    speed: 10,
  });
  pushFix(tracker, { t: 3.2, ...ORIGIN, speed: 10, heading: 0 });
  const slowish = consumeReading(tracker);
  pushFix(tracker, { t: 3.2, ...ORIGIN, speed: 20, heading: 0 });
  const faster = consumeReading(tracker);
  pushFix(tracker, { t: 3.2, ...ORIGIN, speed: 1, heading: 0 });
  const crawling = consumeReading(tracker);
  assert.ok(slowish.raw > 0);
  assert.ok(Math.abs(slowish.raw / faster.raw - 2) < 1e-9);
  assert.equal(crawling.raw, null);
  assert.equal(crawling.tooSlow, true);
});

test('a spike is one bump, a near second spike is not, a later one is', () => {
  const tracker = createTracker({ scale: 1 });
  const hz = 50;
  const speed = 12;
  const spikes = new Set([3, 3.2, 5]);
  const { bumps } = run(tracker, {
    seconds: 6,
    hz,
    speed,
    accel: (t) => ({
      x: 0,
      y: 0,
      z: G + (spikes.has(Math.round(t * hz) / hz) ? 30 : 0),
    }),
  });
  assert.equal(bumps.length, 2);
  const apart = offsetMeters(ORIGIN, 0, speed * 2);
  // 2 seconds * 12 m/s = 24 m between the kept spikes (t=3 and t=5).
  assert.ok(apart.lat > ORIGIN.lat);
});

test('g-unit accelerometers are scaled up to m/s²', () => {
  const tracker = createTracker();
  const amp = 1.6 / G;
  const { last } = run(tracker, {
    seconds: 4.5,
    hz: 40,
    speed: 12,
    accel: (t) => ({
      x: 0,
      y: 0,
      z: 1 + amp * Math.sin(2 * Math.PI * 10 * t),
    }),
  });
  assert.equal(tracker.scale, 9.80665);
  assert.ok(last.rms > 0.75 && last.rms < 1.45, `scaled rms ${last.rms}`);
});

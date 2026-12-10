import assert from 'node:assert/strict';
import test from 'node:test';
import { haversineM, offsetMeters } from '../js/geo.js';
import {
  applyPass,
  baselineFromSegments,
  emptyProfileStats,
  foldPasses,
  headingBin,
  mergePassesIntoSegments,
  scoreAt,
  segmentCenter,
  segmentKey,
  segmentLine,
} from '../js/segments.js';
import {
  annotateShareable,
  buildBackup,
  buildSharePayload,
  isBackup,
  summarizeTrip,
  TRIM_M,
} from '../js/share.js';

const HERE = { lat: 44.28, lon: -73.98 };

test('heading quadrants keep nearby courses together and opposite directions apart', () => {
  assert.equal(headingBin(0), headingBin(10));
  assert.equal(headingBin(359), headingBin(1));
  assert.equal(headingBin(-10), headingBin(350));
  assert.notEqual(headingBin(10), headingBin(180));
  assert.notEqual(headingBin(44), headingBin(46));
  assert.equal(headingBin(90), 1);
  assert.equal(headingBin(NaN), null);
});

test('50 m cells round-trip and split by distance and direction', () => {
  const key = segmentKey(HERE.lat, HERE.lon, 10);
  const center = segmentCenter(key);
  assert.equal(segmentKey(center.lat, center.lon, center.headingDeg), key);
  const near = offsetMeters(center, 0, 15);
  assert.equal(segmentKey(near.lat, near.lon, 0), key);
  const far = offsetMeters(center, 0, 40);
  assert.notEqual(segmentKey(far.lat, far.lon, 0), key);
  assert.notEqual(segmentKey(center.lat, center.lon, 0), segmentKey(center.lat, center.lon, 180));
  const line = segmentLine(center.lat, center.lon, 0);
  const span = haversineM(line[0], line[1]);
  assert.ok(span > 40 && span < 52, `span ${span}`);
});

test('a point a few meters off the cell still matches; the other direction does not', () => {
  const key = segmentKey(HERE.lat, HERE.lon, 0);
  const center = segmentCenter(key);
  const index = new Map([[key, 0.2]]);
  const nudged = offsetMeters(center, 45, 15);
  assert.equal(scoreAt(index, nudged.lat, nudged.lon, 5), 0.2);
  assert.equal(scoreAt(index, center.lat, center.lon, 180), null);
  const away = offsetMeters(center, 0, 80);
  assert.equal(scoreAt(index, away.lat, away.lon, 0), null);
});

test('passes average equally, including a second visit after leaving the cell', () => {
  const center = segmentCenter(segmentKey(HERE.lat, HERE.lon, 0));
  const other = offsetMeters(center, 90, 80);
  const samples = [
    { ...center, heading: 0, raw: 1, t: 0, bumps: 0, shareable: true },
    { ...center, heading: 2, raw: 3, t: 1, bumps: 1, shareable: true },
    { ...other, heading: 0, raw: 9, t: 2, bumps: 0, shareable: false },
    { ...center, heading: 0, raw: 5, t: 3, bumps: 0, shareable: false },
  ];
  const passes = foldPasses(samples);
  assert.equal(passes.length, 3);
  assert.ok(Math.abs(passes[0].meanRaw - 2) < 1e-12);
  assert.equal(passes[0].bumps, 1);
  assert.equal(passes[0].shareCount, 2);
  assert.equal(passes[2].shareCount, 0);

  let stats = emptyProfileStats();
  stats = applyPass(stats, passes[0], '2026-06-01');
  stats = applyPass(stats, passes[2], '2026-06-02');
  assert.equal(stats.passCount, 2);
  assert.ok(Math.abs(stats.meanRaw - 3.5) < 1e-12);
  assert.equal(stats.sharePassCount, 1);
  assert.equal(stats.bumpCount, 1);
  assert.equal(stats.lastDriven, '2026-06-02');
});

test('repeated passes keep a running mean rather than the latest drive', () => {
  const key = segmentKey(HERE.lat, HERE.lon, 90);
  const center = segmentCenter(key);
  const pass = (meanRaw) => ({
    key,
    lat: center.lat,
    lon: center.lon,
    headingBin: center.headingBin,
    meanHeading: 90,
    meanRaw,
    count: 4,
    bumps: 0,
    shareSum: meanRaw,
    shareCount: 1,
    shareBumps: 0,
    lastT: 0,
  });
  const merged = mergePassesIntoSegments(new Map(), [pass(1), pass(3)], 'car', '2026-06-01');
  const stats = merged.get(key).profiles.car;
  assert.equal(stats.passCount, 2);
  assert.ok(Math.abs(stats.meanRaw - 2) < 1e-12);
  assert.equal(stats.sharePassCount, 2);
});

test('the first and last 300 m of a trip stay on the phone', () => {
  const samples = [];
  let cursor = { ...HERE };
  for (let i = 0; i <= 20; i++) {
    samples.push({ ...cursor, heading: 0, raw: 1, t: i, bumps: i === 2 ? 1 : 0 });
    cursor = offsetMeters(cursor, 0, 50);
  }
  const ann = annotateShareable(samples, TRIM_M);
  assert.ok(Math.abs(ann.distanceM - 1000) < 5);
  const shareable = ann.samples.filter((s) => s.shareable);
  assert.ok(shareable.length > 0);
  assert.ok(shareable.length < ann.samples.length);
  assert.equal(ann.samples[0].shareable, false);
  assert.equal(ann.samples[ann.samples.length - 1].shareable, false);
  assert.equal(ann.samples.find((s) => s.cumM >= 300 && ann.distanceM - s.cumM >= 300).shareable, true);

  const passes = foldPasses(ann.samples);
  const merged = mergePassesIntoSegments(new Map(), passes, 'car', '2026-06-01T12:00:00Z');
  const payload = buildSharePayload([...merged.values()], 'car');
  assert.equal(payload.kind, 'roadfeel-share');
  assert.ok(payload.segments.length > 0);
  assert.ok(payload.segments.length < passes.length);
  const keys = new Set();
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      walk(v);
    }
  };
  walk(payload);
  for (const banned of ['track', 'samples', 'points', 'path', 'polyline', 'fixes']) {
    assert.equal(keys.has(banned), false, banned);
  }

  const other = buildSharePayload([...merged.values()], 'someone-else');
  assert.equal(other.segments.length, 0);
});

test('a trip shorter than 600 m contributes nothing shareable', () => {
  const samples = [];
  let cursor = { ...HERE };
  for (let i = 0; i < 8; i++) {
    samples.push({ ...cursor, heading: 90, raw: 0.4, t: i, bumps: 0 });
    cursor = offsetMeters(cursor, 90, 40);
  }
  const ann = annotateShareable(samples, 300);
  assert.ok(ann.distanceM < 600);
  assert.ok(ann.samples.every((s) => s.shareable === false));
  const payload = buildSharePayload(
    [...mergePassesIntoSegments(new Map(), foldPasses(ann.samples), 'car', 't').values()],
    'car',
  );
  assert.equal(payload.segments.length, 0);
});

test('trip summaries and backups do not carry a track', () => {
  const trip = summarizeTrip({
    id: 't1',
    profileId: 'car',
    startedAt: 'a',
    endedAt: 'b',
    distanceM: 1200,
    sampleCount: 40,
    bumpCount: 2,
    lat: 44,
    samples: [1, 2, 3],
  });
  assert.deepEqual(Object.keys(trip).sort(), [
    'bumpCount',
    'distanceM',
    'endedAt',
    'id',
    'profileId',
    'sampleCount',
    'startedAt',
  ]);
  const backup = buildBackup(
    { profiles: [], segments: [], bumps: [], trips: [trip], activeProfileId: 'car' },
    '2026-06-01T00:00:00Z',
  );
  assert.equal(isBackup(backup), true);
  assert.equal(isBackup({ kind: 'roadfeel-share', v: 1 }), false);
  const med = baselineFromSegments(
    [
      { profiles: { car: { meanRaw: 1 } } },
      { profiles: { car: { meanRaw: 3 } } },
      { profiles: { car: { meanRaw: 10 } } },
    ],
    'car',
  );
  assert.equal(med, 3);
});

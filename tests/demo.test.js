import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateDemo } from '../js/demo.js';
import { baselineFromSegments, foldPasses, mergePassesIntoSegments } from '../js/segments.js';
import { annotateShareable, buildSharePayload } from '../js/share.js';

test('demo drive scores a real road twice and keeps trip ends private', { timeout: 20000 }, () => {
  const demo = simulateDemo();
  assert.equal(demo.trips.length, 2);
  let map = new Map();
  for (const trip of demo.trips) {
    assert.ok(trip.samples.length > 500);
    assert.ok(trip.samples.every((s) => s.speed >= 4.5));
    assert.ok(trip.bumps.length >= 3);
    const ann = annotateShareable(trip.samples);
    assert.ok(ann.distanceM > 20000);
    map = mergePassesIntoSegments(map, foldPasses(ann.samples), 'demo', '2026-06-01T00:00:00Z');
  }
  const stats = [...map.values()].map((s) => s.profiles.demo);
  const means = stats.map((s) => s.meanRaw);
  assert.ok(Math.min(...means) > 0);
  assert.ok(Math.max(...means) / Math.min(...means) > 3);
  assert.ok(stats.filter((s) => s.passCount === 2).length > 100);
  assert.ok(stats.some((s) => s.passCount > 0 && s.sharePassCount === 0));
  const baseline = baselineFromSegments([...map.values()], 'demo');
  assert.ok(baseline > 0);
  const payload = buildSharePayload([...map.values()], 'demo');
  assert.ok(payload.segments.length > 0);
  assert.ok(payload.segments.length < stats.length);
  assert.equal(payload.kind, 'roadfeel-share');
});

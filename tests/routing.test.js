import assert from 'node:assert/strict';
import test from 'node:test';
import { offsetMeters } from '../js/geo.js';
import { segmentKey } from '../js/segments.js';
import {
  annotateRoutes,
  decodePolyline,
  dedupeRoutes,
  googleMapsUrl,
  parseLatLon,
  pathOverlap,
  pickWaypoints,
  scorePath,
} from '../js/routing.js';

test('polyline decoder matches the Google precision-5 fixture', () => {
  const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5);
  assert.equal(pts.length, 3);
  assert.ok(Math.abs(pts[0].lat - 38.5) < 1e-6);
  assert.ok(Math.abs(pts[0].lon + 120.2) < 1e-6);
  assert.ok(Math.abs(pts[2].lat - 43.252) < 1e-6);
  assert.ok(Math.abs(pts[2].lon + 126.453) < 1e-6);
});

test('coordinates and place names', () => {
  assert.deepEqual(parseLatLon('44.28, -73.98'), { lat: 44.28, lon: -73.98 });
  assert.deepEqual(parseLatLon('44.28 -73.98'), { lat: 44.28, lon: -73.98 });
  assert.equal(parseLatLon('Keene'), null);
  assert.equal(parseLatLon('120, 10'), null);
});

test('a half-known road reports coverage and ignores the unknown half', () => {
  const start = { lat: 44.27, lon: -73.99 };
  const points = [];
  for (let i = 0; i <= 40; i++) points.push(offsetMeters(start, 0, i * 50));
  const index = new Map();
  for (const p of points) {
    if (p.lat < points[20].lat) index.set(segmentKey(p.lat, p.lon, 0), 0.2);
  }
  const scored = scorePath(points, (lat, lon, heading) => {
    const key = segmentKey(lat, lon, heading);
    return key && index.has(key) ? index.get(key) : null;
  }, 50);
  assert.ok(scored.coverage > 0.35 && scored.coverage < 0.65, `coverage ${scored.coverage}`);
  assert.ok(Math.abs(scored.meanRaw - 0.2) < 1e-9);
});

test('near-duplicate alternatives collapse, and Google Maps gets waypoints', () => {
  const start = { lat: 44.27, lon: -73.99 };
  const a = [];
  const b = [];
  const c = [];
  for (let i = 0; i <= 30; i++) {
    const p = offsetMeters(start, 90, i * 80);
    a.push(p);
    b.push(offsetMeters(p, 0, 8));
    c.push(offsetMeters(start, 0, i * 80));
  }
  const routes = [
    { distanceM: 2400, durationS: 200, coordinates: a },
    { distanceM: 2500, durationS: 220, coordinates: b },
    { distanceM: 2400, durationS: 240, coordinates: c },
  ];
  assert.ok(pathOverlap(a, b) > 0.85);
  assert.ok(pathOverlap(a, c) < 0.2);
  const kept = dedupeRoutes(routes);
  assert.equal(kept.length, 2);

  const lookup = (lat, lon, heading) => {
    const north = heading < 45 || heading > 315;
    return north ? 0.05 : 0.2;
  };
  const ranked = annotateRoutes(kept, {
    lookup,
    baseline: 0.1,
    origin: a[0],
    destination: a[a.length - 1],
  });
  assert.equal(ranked.length, 2);
  assert.ok(ranked[0].rank < ranked[1].rank);
  assert.match(ranked[0].googleUrl, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=/);
  assert.match(ranked[0].googleUrl, /travelmode=driving/);
  assert.match(ranked[0].googleUrl, /waypoints=/);
  const via = pickWaypoints(a, 8);
  assert.ok(via.length >= 1 && via.length <= 8);
  const url = googleMapsUrl(a[0], a[a.length - 1], via);
  assert.ok(url.includes(`${a[0].lat.toFixed(5)},${a[0].lon.toFixed(5)}`));
  assert.ok(!url.includes(' '));
});

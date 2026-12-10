/**
 * Place search and alternative driving routes.
 *
 * Valhalla's public OSM server is the default: around the Adirondacks it
 * actually returns a second corridor. OSRM's demo server is the fallback;
 * there it usually has only one plausible road.
 *
 * Both are free, no-key, and best-effort. Nothing is sent except the two
 * endpoints (and, for search, the query).
 */

import { bearingDeg, haversineM } from './geo.js';

export const LOW_COVERAGE = 0.5;
/** Unknown stretches count as a bit worse than a typical road when ordering. */
export const UNKNOWN_FEEL = 1.15;

const BIAS = { lat: 44.28, lon: -73.98 };

export function parseLatLon(text) {
  if (typeof text !== 'string') return null;
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export function decodePolyline(encoded, precision = 5) {
  if (!encoded) return [];
  const factor = 10 ** precision;
  const coords = [];
  let lat = 0;
  let lon = 0;
  let i = 0;
  while (i < encoded.length) {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      byte = encoded.charCodeAt(i++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && i <= encoded.length);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      byte = encoded.charCodeAt(i++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && i <= encoded.length);
    lon += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push({ lat: lat / factor, lon: lon / factor });
  }
  return coords;
}

function pointAlong(points, cum, dist) {
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] < dist) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const span = cum[i] - cum[i - 1] || 1;
  const f = Math.max(0, Math.min(1, (dist - cum[i - 1]) / span));
  const a = points[i - 1];
  const b = points[i];
  return {
    lat: a.lat + (b.lat - a.lat) * f,
    lon: a.lon + (b.lon - a.lon) * f,
  };
}

/** Points every `spacingM`, with heading of travel and distance from the start. */
export function resampleTrack(points, spacingM) {
  if (!points?.length) return [];
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[i - 1] + haversineM(points[i - 1], points[i]));
  }
  const total = cum[cum.length - 1];
  if (!(total > 0)) {
    return [{ lat: points[0].lat, lon: points[0].lon, heading: 0, along: 0 }];
  }
  const step = Math.max(5, spacingM);
  const samples = [];
  for (let d = 0; d < total; d += step) {
    samples.push({ ...pointAlong(points, cum, d), along: d });
  }
  samples.push({ ...pointAlong(points, cum, total), along: total });
  for (let i = 0; i < samples.length; i++) {
    if (i < samples.length - 1) samples[i].heading = bearingDeg(samples[i], samples[i + 1]);
    else samples[i].heading = samples[i - 1] ? samples[i - 1].heading : 0;
  }
  return samples;
}

export function scorePath(points, lookup, spacingM = 50) {
  const samples = resampleTrack(points, spacingM);
  let known = 0;
  let sum = 0;
  for (const s of samples) {
    const raw = lookup(s.lat, s.lon, s.heading);
    if (raw != null && Number.isFinite(raw)) {
      known += 1;
      sum += raw;
    }
  }
  const total = samples.length;
  return {
    samples: total,
    known,
    coverage: total ? known / total : 0,
    meanRaw: known ? sum / known : null,
    lengthM: total ? samples[total - 1].along : 0,
  };
}

/** Fraction of `b` that lies within threshM of `a`. */
export function pathOverlap(a, b, threshM = 80) {
  const as = resampleTrack(a, 120);
  const bs = resampleTrack(b, 120);
  if (!as.length || !bs.length) return 0;
  let near = 0;
  for (const p of bs) {
    let ok = false;
    for (const q of as) {
      if (Math.abs(p.lat - q.lat) > 0.005 || Math.abs(p.lon - q.lon) > 0.005) continue;
      if (haversineM(p, q) <= threshM) {
        ok = true;
        break;
      }
    }
    if (ok) near += 1;
  }
  return near / bs.length;
}

export function dedupeRoutes(routes, overlapMin = 0.85) {
  const kept = [];
  for (const route of routes) {
    if (!route?.coordinates?.length) continue;
    const dup = kept.some(
      (k) => pathOverlap(k.coordinates, route.coordinates) >= overlapMin,
    );
    if (!dup) kept.push(route);
  }
  return kept;
}

export function pickWaypoints(coordinates, maxN = 8) {
  const track = resampleTrack(coordinates, 100);
  if (track.length < 4) return [];
  const total = track[track.length - 1].along;
  if (!(total > 600)) return [];
  const count = Math.max(1, Math.min(maxN, Math.round(total / 2500)));
  const via = [];
  for (let k = 1; k <= count; k++) {
    const dist = (total * k) / (count + 1);
    let best = track[0];
    let bestD = Infinity;
    for (const p of track) {
      const d = Math.abs(p.along - dist);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best.along > 200 && total - best.along > 200) {
      via.push({ lat: best.lat, lon: best.lon });
    }
  }
  const out = [];
  for (const p of via) {
    if (!out.some((q) => haversineM(p, q) < 300)) out.push(p);
  }
  return out.slice(0, maxN);
}

export function googleMapsUrl(origin, destination, via = []) {
  const fmt = (p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const parts = [
    'api=1',
    `origin=${fmt(origin)}`,
    `destination=${fmt(destination)}`,
    'travelmode=driving',
  ];
  if (via.length) parts.push(`waypoints=${via.map(fmt).join('|')}`);
  return `https://www.google.com/maps/dir/?${parts.join('&')}`;
}

export function annotateRoutes(routes, { lookup, baseline, origin, destination }) {
  const calibrated = baseline > 0;
  const ranked = routes.map((route) => {
    const scored = scorePath(route.coordinates, lookup, 50);
    const feel = calibrated && scored.meanRaw != null ? scored.meanRaw / baseline : null;
    let rank;
    if (scored.known === 0) rank = calibrated ? UNKNOWN_FEEL : Number.POSITIVE_INFINITY;
    else if (!calibrated) rank = scored.meanRaw;
    else rank = scored.coverage * feel + (1 - scored.coverage) * UNKNOWN_FEEL;
    return {
      distanceM: route.distanceM,
      durationS: route.durationS,
      coordinates: route.coordinates,
      ...scored,
      feel,
      rank,
      lowCoverage: scored.coverage < LOW_COVERAGE,
      googleUrl: googleMapsUrl(origin, destination, pickWaypoints(route.coordinates, 8)),
    };
  });
  ranked.sort((a, b) => a.rank - b.rank || a.durationS - b.durationS);
  return ranked;
}

export async function geocodePlace(query, fetchImpl = globalThis.fetch) {
  const direct = parseLatLon(query);
  if (direct) return { ...direct, label: query.trim() };
  const url = new URL('https://photon.komoot.io/api/');
  url.searchParams.set('q', query);
  url.searchParams.set('limit', '5');
  url.searchParams.set('lat', String(BIAS.lat));
  url.searchParams.set('lon', String(BIAS.lon));
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('geocode');
  const data = await res.json();
  const feature = data.features && data.features[0];
  if (!feature) return null;
  const [lon, lat] = feature.geometry.coordinates;
  const props = feature.properties || {};
  const label = [props.name, props.state || props.country].filter(Boolean).join(', ');
  return { lat, lon, label: label || query.trim() };
}

function tripToRoute(trip) {
  if (!trip || (trip.status != null && trip.status !== 0)) return null;
  const legs = trip.legs || [];
  if (!legs.length) return null;
  const coordinates = [];
  for (const leg of legs) {
    for (const p of decodePolyline(leg.shape, 6)) coordinates.push(p);
  }
  if (coordinates.length < 2) return null;
  const summary = trip.summary || {};
  return {
    distanceM: (summary.length || 0) * 1000,
    durationS: summary.time || 0,
    coordinates,
  };
}

async function fetchValhalla(origin, destination, fetchImpl) {
  const res = await fetchImpl('https://valhalla1.openstreetmap.de/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      locations: [
        { lon: origin.lon, lat: origin.lat },
        { lon: destination.lon, lat: destination.lat },
      ],
      costing: 'auto',
      alternates: 2,
    }),
  });
  if (!res.ok) throw new Error('valhalla');
  const data = await res.json();
  const trips = [];
  if (data.trip) trips.push(data.trip);
  for (const alt of data.alternates || []) {
    if (alt && alt.trip) trips.push(alt.trip);
  }
  return trips.map(tripToRoute).filter(Boolean);
}

async function fetchOsrm(origin, destination, fetchImpl) {
  const url =
    `https://router.project-osrm.org/route/v1/driving/` +
    `${origin.lon},${origin.lat};${destination.lon},${destination.lat}` +
    `?alternatives=true&overview=full&geometries=geojson&steps=false`;
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error('osrm');
  const data = await res.json();
  if (data.code !== 'Ok' || !Array.isArray(data.routes)) throw new Error('osrm');
  return data.routes
    .map((r) => ({
      distanceM: r.distance,
      durationS: r.duration,
      coordinates: (r.geometry?.coordinates || []).map(([lon, lat]) => ({ lat, lon })),
    }))
    .filter((r) => r.coordinates.length >= 2);
}

export async function fetchAlternativeRoutes(origin, destination, fetchImpl = globalThis.fetch) {
  try {
    const routes = dedupeRoutes(await fetchValhalla(origin, destination, fetchImpl));
    if (routes.length) return routes;
  } catch {
    /* try OSRM */
  }
  const routes = dedupeRoutes(await fetchOsrm(origin, destination, fetchImpl));
  if (!routes.length) throw new Error('no-route');
  return routes;
}

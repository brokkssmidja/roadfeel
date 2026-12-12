/**
 * Road segments: ~50 m cells, split by which way you're heading.
 *
 * A geohash cell would mix the two directions of a two-lane road and jump in
 * size by powers of two. These bins stay about 50 m on a side around the
 * Adirondacks, and a 90° heading quadrant keeps ordinary GPS course noise
 * from splitting one pass into parallel keys.
 */

import { M_PER_DEG_LAT, metersPerDegLon, offsetMeters, wrap360 } from './geo.js';

export const CELL_M = 50;
export const BIN_HEADING = [0, 90, 180, 270];

/** 0 north, 1 east, 2 south, 3 west. Boundaries sit at 45° + 90°·n. */
export function headingBin(deg) {
  if (!Number.isFinite(deg)) return null;
  const d = wrap360(deg);
  if (d >= 315 || d < 45) return 0;
  if (d < 135) return 1;
  if (d < 225) return 2;
  return 3;
}

export function segmentKey(lat, lon, headingDeg, cellM = CELL_M) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const h = headingBin(headingDeg);
  if (h == null) return null;
  const latSize = cellM / M_PER_DEG_LAT;
  const i = Math.floor(lat / latSize);
  const latCenter = (i + 0.5) * latSize;
  const lonSize = cellM / metersPerDegLon(latCenter);
  const j = Math.floor(lon / lonSize);
  return `${i}:${j}:${h}`;
}

export function segmentCenter(key, cellM = CELL_M) {
  const [i, j, h] = String(key).split(':').map(Number);
  const latSize = cellM / M_PER_DEG_LAT;
  const lat = (i + 0.5) * latSize;
  const lonSize = cellM / metersPerDegLon(lat);
  const lon = (j + 0.5) * lonSize;
  return { lat, lon, headingBin: h, headingDeg: BIN_HEADING[h] };
}

/** Short stroke through the cell, along the way the car was actually pointed. */
export function segmentLine(lat, lon, headingDeg, cellM = CELL_M) {
  const half = cellM * 0.46;
  const start = offsetMeters({ lat, lon }, headingDeg + 180, half);
  const end = offsetMeters({ lat, lon }, headingDeg, half);
  return [start, end];
}

/**
 * Look up a score, allowing ~20 m of GPS slop so a route trace that rides a
 * cell boundary still matches. Does not reach a parallel road a cell away.
 */
export function scoreAt(index, lat, lon, heading) {
  const spots = [
    { lat, lon },
    offsetMeters({ lat, lon }, 0, 20),
    offsetMeters({ lat, lon }, 180, 20),
    offsetMeters({ lat, lon }, 90, 20),
    offsetMeters({ lat, lon }, 270, 20),
  ];
  for (const spot of spots) {
    const key = segmentKey(spot.lat, spot.lon, heading);
    if (key && index.has(key)) return index.get(key);
  }
  return null;
}

export function foldPasses(samples) {
  const passes = [];
  let cur = null;

  function close() {
    if (!cur || cur.count === 0) {
      cur = null;
      return;
    }
    passes.push({
      key: cur.key,
      lat: cur.lat,
      lon: cur.lon,
      headingBin: cur.headingBin,
      meanHeading: wrap360((Math.atan2(cur.sin, cur.cos) * 180) / Math.PI),
      meanRaw: cur.sum / cur.count,
      count: cur.count,
      bumps: cur.bumps,
      shareSum: cur.shareSum,
      shareCount: cur.shareCount,
      shareBumps: cur.shareBumps,
      lastT: cur.lastT,
    });
    cur = null;
  }

  for (const s of samples) {
    if (s.raw == null || !Number.isFinite(s.raw) || !Number.isFinite(s.heading)) continue;
    const key = segmentKey(s.lat, s.lon, s.heading);
    if (!key) continue;
    if (!cur || cur.key !== key) {
      close();
      const center = segmentCenter(key);
      cur = {
        key,
        lat: center.lat,
        lon: center.lon,
        headingBin: center.headingBin,
        sin: 0,
        cos: 0,
        sum: 0,
        count: 0,
        bumps: 0,
        shareSum: 0,
        shareCount: 0,
        shareBumps: 0,
        lastT: s.t ?? null,
      };
    }
    const rad = (s.heading * Math.PI) / 180;
    cur.sin += Math.sin(rad);
    cur.cos += Math.cos(rad);
    cur.sum += s.raw;
    cur.count += 1;
    cur.bumps += s.bumps || 0;
    cur.lastT = s.t ?? cur.lastT;
    if (s.shareable) {
      cur.shareSum += s.raw;
      cur.shareCount += 1;
      if (s.bumps) cur.shareBumps += s.bumps;
    }
  }
  close();
  return passes;
}

export function emptyProfileStats() {
  return {
    passCount: 0,
    sumRaw: 0,
    meanRaw: null,
    bumpCount: 0,
    lastDriven: null,
    sharePassCount: 0,
    shareSumRaw: 0,
    shareBumpCount: 0,
  };
}

/** Each pass weighs the same, whether it contributed two samples or ten. */
export function applyPass(stats, pass, drivenAt) {
  const next = {
    passCount: stats.passCount + 1,
    sumRaw: stats.sumRaw + pass.meanRaw,
    bumpCount: stats.bumpCount + (pass.bumps || 0),
    lastDriven: drivenAt,
    sharePassCount: stats.sharePassCount,
    shareSumRaw: stats.shareSumRaw,
    shareBumpCount: stats.shareBumpCount,
  };
  next.meanRaw = next.sumRaw / next.passCount;
  if (pass.shareCount > 0) {
    next.sharePassCount += 1;
    next.shareSumRaw += pass.shareSum / pass.shareCount;
    next.shareBumpCount += pass.shareBumps || 0;
  }
  return next;
}

export function mergePassesIntoSegments(existingById, passes, profileId, drivenAt) {
  const byId = new Map(existingById);
  for (const pass of passes) {
    const prev = byId.get(pass.key);
    const profiles = { ...(prev ? prev.profiles : {}) };
    const prior = profiles[profileId] ? { ...profiles[profileId] } : emptyProfileStats();
    profiles[profileId] = applyPass(prior, pass, drivenAt);
    byId.set(pass.key, {
      id: pass.key,
      lat: pass.lat,
      lon: pass.lon,
      headingBin: pass.headingBin,
      drawHeading: pass.meanHeading,
      profiles,
    });
  }
  return byId;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function baselineFromSegments(segments, profileId) {
  const vals = [];
  for (const seg of segments) {
    const mean = seg.profiles?.[profileId]?.meanRaw;
    if (mean != null && Number.isFinite(mean)) vals.push(mean);
  }
  return median(vals);
}

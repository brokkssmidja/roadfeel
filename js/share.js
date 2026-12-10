/**
 * What a future opt-in upload would be allowed to send, and what a backup is.
 * Nothing here talks to a network.
 */

import { haversineM } from './geo.js';

export const TRIM_M = 300;

export function annotateShareable(samples, trimM = TRIM_M) {
  const n = samples.length;
  if (!n) return { distanceM: 0, samples: [] };
  const cum = new Array(n);
  cum[0] = 0;
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + haversineM(samples[i - 1], samples[i]);
  }
  const total = cum[n - 1];
  const longEnough = total >= trimM * 2;
  return {
    distanceM: total,
    samples: samples.map((s, i) => ({
      ...s,
      cumM: cum[i],
      shareable: Boolean(longEnough && cum[i] >= trimM && total - cum[i] >= trimM),
    })),
  };
}

export function markBumpsShareable(bumps, samples) {
  if (!bumps?.length) return [];
  return bumps.map((b) => {
    let best = null;
    let bestDt = Infinity;
    for (const s of samples) {
      const dt = Math.abs((s.t ?? 0) - (b.t ?? 0));
      if (dt < bestDt) {
        bestDt = dt;
        best = s;
      }
    }
    return { ...b, shareable: Boolean(best && best.shareable) };
  });
}

function round5(n) {
  return Math.round(n * 1e5) / 1e5;
}

/**
 * Aggregated segment scores only. Trip ends (default 300 m) are already
 * excluded from the share* counters. No sample list, no polyline.
 */
export function buildSharePayload(segments, profileId) {
  const list = [];
  for (const seg of segments) {
    const st = seg.profiles?.[profileId];
    if (!st || !(st.sharePassCount > 0)) continue;
    list.push({
      id: seg.id,
      lat: round5(seg.lat),
      lon: round5(seg.lon),
      headingBin: seg.headingBin,
      meanRaw: st.shareSumRaw / st.sharePassCount,
      passCount: st.sharePassCount,
      bumpCount: st.shareBumpCount,
    });
  }
  list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { v: 1, kind: 'roadfeel-share', profileId, segments: list };
}

/** Trip summary stored locally. Times and distance only — not the track. */
export function summarizeTrip(trip) {
  return {
    id: trip.id,
    profileId: trip.profileId,
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    distanceM: trip.distanceM,
    sampleCount: trip.sampleCount,
    bumpCount: trip.bumpCount,
  };
}

export function buildBackup(state, exportedAt) {
  return {
    kind: 'roadfeel-backup',
    v: 1,
    exportedAt,
    profiles: state.profiles || [],
    segments: state.segments || [],
    bumps: state.bumps || [],
    trips: state.trips || [],
    activeProfileId: state.activeProfileId ?? null,
  };
}

export function isBackup(data) {
  return Boolean(
    data &&
      data.kind === 'roadfeel-backup' &&
      data.v === 1 &&
      Array.isArray(data.profiles) &&
      Array.isArray(data.segments) &&
      Array.isArray(data.bumps) &&
      Array.isArray(data.trips),
  );
}

/** Distances and bearings on a sphere. Good to a few meters over Adirondack drives. */

export const EARTH_M = 6371000;
export const M_PER_DEG_LAT = 111320;

export function metersPerDegLon(lat) {
  const c = Math.cos((lat * Math.PI) / 180);
  return M_PER_DEG_LAT * Math.max(0.02, Math.abs(c));
}

export function wrap360(deg) {
  return ((deg % 360) + 360) % 360;
}

export function haversineM(a, b) {
  const φ1 = (a.lat * Math.PI) / 180;
  const φ2 = (b.lat * Math.PI) / 180;
  const dφ = ((b.lat - a.lat) * Math.PI) / 180;
  const dλ = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dφ / 2) ** 2 +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Forward azimuth in degrees, 0 = north, clockwise. */
export function bearingDeg(a, b) {
  const φ1 = (a.lat * Math.PI) / 180;
  const φ2 = (b.lat * Math.PI) / 180;
  const dλ = ((b.lon - a.lon) * Math.PI) / 180;
  const y = Math.sin(dλ) * Math.cos(φ2);
  const x =
    Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(dλ);
  return wrap360((Math.atan2(y, x) * 180) / Math.PI);
}

export function offsetMeters(origin, headingDeg, distM) {
  const δ = distM / EARTH_M;
  const θ = (headingDeg * Math.PI) / 180;
  const φ1 = (origin.lat * Math.PI) / 180;
  const λ1 = (origin.lon * Math.PI) / 180;
  const φ2 = Math.asin(
    Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ),
  );
  const λ2 =
    λ1 +
    Math.atan2(
      Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
      Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2),
    );
  let lon = (λ2 * 180) / Math.PI;
  lon = ((lon + 540) % 360) - 180;
  return { lat: (φ2 * 180) / Math.PI, lon };
}

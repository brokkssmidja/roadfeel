/** Feel colors. 1× is the car's own baseline; lower is smoother. */

export const COLOR_STOPS = [
  { at: 0.55, rgb: [42, 157, 90] },
  { at: 1, rgb: [224, 186, 64] },
  { at: 1.55, rgb: [214, 104, 42] },
  { at: 2.3, rgb: [176, 40, 42] },
];

function rgb(c) {
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function colorForNormalized(value) {
  const stops = COLOR_STOPS;
  if (value == null || !Number.isFinite(value)) return 'rgb(141, 136, 124)';
  if (value <= stops[0].at) return rgb(stops[0].rgb);
  for (let i = 1; i < stops.length; i++) {
    const b = stops[i];
    if (value <= b.at) {
      const a = stops[i - 1];
      const t = (value - a.at) / (b.at - a.at);
      return rgb(a.rgb.map((c, k) => Math.round(c + (b.rgb[k] - c) * t)));
    }
  }
  return rgb(stops[stops.length - 1].rgb);
}

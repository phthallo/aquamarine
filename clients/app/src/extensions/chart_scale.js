// The values a chart's axis is drawn between. ui.js labels them with the
// extension's `format` and frame.js draws them. frame_host.ts puts this
// file's source in front of frame.js inside the frame, so it must not
// import anything.
export function niceMax(v) {
  if (v <= 0) return 0;
  var step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * step).find((n) => n >= v);
}

export function axisEnds(values) {
  var lo = Math.min(0, ...values);
  var hi = niceMax(Math.max(0, ...values));
  return lo === hi ? [lo] : [lo, hi];
}

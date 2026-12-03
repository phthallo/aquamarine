// The brand texture: the dusk gradient with seeded digits that rise from top
// to bottom, drawn into every canvas[data-dusk]. clients/app/src/ui/dusk_field.tsx
// draws the same field in the app. The block keeps these names out of the
// global scope that the page's other classic scripts share.
{
const FULL = [[0, "#0a1633"], [0.45, "#1e3d6e"], [0.68, "#8294a8"], [0.84, "#ebae7e"], [1, "#e66c27"]]
// Home page grounds and frames, by data-dusk value. `alpha` scales the digits;
// on light grounds the digits are drawn darker than the ground.
const MODES = {
  paper: { stops: [[0, "#f3eee6"], [1, "#f3eee6"]], alpha: 0.35 },
  "paper-2": { stops: [[0, "#ede6da"], [1, "#ede6da"]], alpha: 0.35 },
  window: { stops: [[0, "#8294a8"], [1, "#ebae7e"]], alpha: 1 },
  "window-2": { stops: [[0, "#5b6f93"], [1, "#c9a58f"]], alpha: 1 },
  // Navy until most of the way down so text on it keeps its contrast.
  close: { stops: [[0, "#0a1633"], [0.55, "#1e3d6e"], [0.82, "#5b6f93"], [1, "#e98a4f"]], alpha: 1 },
}
let STOPS = FULL
let ALPHA = 1
const BANDS = ["1347", "12347", "12345", "2569", "0689", "0689"]
const CREAM = [244, 237, 228]
const CELL = 16
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const colorAt = (t) => {
  const i = Math.max(1, STOPS.findIndex(([at]) => at >= t))
  const [a, ca] = STOPS[i - 1]
  const [b, cb] = STOPS[i]
  const p = b === a ? 0 : (t - a) / (b - a)
  return rgb(ca).map((v, k) => v + (rgb(cb)[k] - v) * p)
}
const noise = (col, row) => {
  let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h ^= h >>> 12
  return (h >>> 0) / 4294967296
}
const draw = (canvas) => {
  const mode = MODES[canvas.dataset.dusk]
  STOPS = mode ? mode.stops : FULL
  ALPHA = mode ? mode.alpha : 1
  const { width, height } = canvas.getBoundingClientRect()
  if (!width || !height) return
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  ctx.scale(scale, scale)
  const fill = ctx.createLinearGradient(0, 0, 0, height)
  for (const [at, hex] of STOPS) fill.addColorStop(at, hex)
  ctx.fillStyle = fill
  ctx.fillRect(0, 0, width, height)
  ctx.font = `500 ${CELL * 0.8}px ${getComputedStyle(canvas).getPropertyValue("--font-mono") || "monospace"}`
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  const cols = Math.ceil(width / CELL)
  const rows = Math.ceil(height / CELL)
  for (let row = 0; row < rows; row++) {
    const t = (row + 0.5) / rows
    const ground = colorAt(t)
    const light = (ground[0] * 0.3 + ground[1] * 0.59 + ground[2] * 0.11) / 255 > 0.78
    const glyph = ground.map((v, k) => Math.round(light ? v * 0.8 : v + (CREAM[k] - v) * 0.6))
    const edge = Math.min(1, (row + 1) / 6, (rows - row) / 6)
    ctx.fillStyle = `rgba(${glyph.join(",")},${(0.18 + 0.3 * t) * edge * ALPHA})`
    for (let col = 0; col < cols; col++) {
      const band = BANDS[Math.min(BANDS.length - 1, Math.max(0, Math.floor(t * (BANDS.length - 1) + (noise(col, row) - 0.5) * 1.2)))]
      ctx.fillText(band[Math.floor(noise(row, col) * band.length)], col * CELL + CELL / 2, row * CELL + CELL / 2)
    }
  }
}
for (const canvas of document.querySelectorAll("canvas[data-dusk]")) {
  // The mono font loads after the script runs; draw again once it is in.
  document.fonts?.ready.then(() => draw(canvas))
  if ("ResizeObserver" in window) new ResizeObserver(() => draw(canvas)).observe(canvas)
  else draw(canvas)
}
}

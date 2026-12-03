// The brand texture: the dusk gradient with seeded digits that rise from top
// to bottom, drawn into every canvas[data-dusk]. clients/app/src/ui/dusk_field.tsx
// draws the same field in the app. The block keeps these names out of the
// global scope that the page's other classic scripts share.
{
const FULL = [[0, "#0a1633"], [0.45, "#1e3d6e"], [0.68, "#8294a8"], [0.84, "#ebae7e"], [1, "#e66c27"]]
// data-dusk="mid": only the middle stops, for large areas where navy against
// orange is too strong a contrast.
const MID = [[0, "#1e3d6e"], [0.55, "#8294a8"], [1, "#ebae7e"]]
let STOPS = FULL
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
  STOPS = canvas.dataset.dusk === "mid" ? MID : FULL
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
    const glyph = colorAt(t).map((v, k) => Math.round(v + (CREAM[k] - v) * 0.6))
    const edge = Math.min(1, (row + 1) / 6, (rows - row) / 6)
    ctx.fillStyle = `rgba(${glyph.join(",")},${(0.18 + 0.3 * t) * edge})`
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

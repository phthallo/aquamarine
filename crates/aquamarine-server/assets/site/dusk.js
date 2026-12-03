// The brand texture: the dusk gradient with film grain and seeded stars that
// thin out toward the sunset, drawn into every canvas[data-dusk]. The block
// keeps these names out of the global scope that the page's other classic
// scripts share.
{
const FULL = [[0, "#0a1633"], [0.45, "#1e3d6e"], [0.68, "#8294a8"], [0.84, "#ebae7e"], [1, "#e66c27"]]
// Home page grounds and frames, by data-dusk value. `grain` is the grain
// strength out of 26; the paper grounds take less because the page already
// lays its own paper grain over them.
const MODES = {
  paper: { stops: [[0, "#f3eee6"], [1, "#f3eee6"]], grain: 12 },
  "paper-2": { stops: [[0, "#ede6da"], [1, "#ede6da"]], grain: 12 },
  window: { stops: [[0, "#8294a8"], [1, "#ebae7e"]], grain: 26 },
  "window-2": { stops: [[0, "#5b6f93"], [1, "#c9a58f"]], grain: 26 },
  // Navy until most of the way down so text on it keeps its contrast.
  close: { stops: [[0, "#0a1633"], [0.55, "#1e3d6e"], [0.82, "#5b6f93"], [1, "#e98a4f"]], grain: 26 },
}
let STOPS = FULL
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const colorAt = (t) => {
  const i = Math.max(1, STOPS.findIndex(([at]) => at >= t))
  const [a, ca] = STOPS[i - 1]
  const [b, cb] = STOPS[i]
  const p = b === a ? 0 : (t - a) / (b - a)
  return rgb(ca).map((v, k) => v + (rgb(cb)[k] - v) * p)
}
const noise = (x, y) => {
  let h = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h ^= h >>> 12
  return (h >>> 0) / 4294967296
}
// One tile of signed noise, made once and laid over every canvas as a
// pattern: white or black at the noise's strength, at most 5% opacity.
let tile
const grainTile = () => {
  if (tile) return tile
  tile = document.createElement("canvas")
  tile.width = tile.height = 256
  const tctx = tile.getContext("2d")
  const image = tctx.createImageData(256, 256)
  for (let i = 0; i < 256 * 256; i++) {
    const n = noise(i, 7) - 0.5
    image.data.fill(n > 0 ? 255 : 0, i * 4, i * 4 + 3)
    image.data[i * 4 + 3] = Math.abs(n) * 26
  }
  tctx.putImageData(image, 0, 0)
  return tile
}
const draw = (canvas) => {
  const mode = MODES[canvas.dataset.dusk]
  STOPS = mode ? mode.stops : FULL
  const { width, height } = canvas.getBoundingClientRect()
  if (!width || !height) return
  const scale = window.devicePixelRatio || 1
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  const fill = ctx.createLinearGradient(0, 0, 0, canvas.height)
  for (const [at, hex] of STOPS) fill.addColorStop(at, hex)
  ctx.fillStyle = fill
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  ctx.globalAlpha = (mode ? mode.grain : 26) / 26
  ctx.fillStyle = ctx.createPattern(grainTile(), "repeat")
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.globalAlpha = 1

  ctx.scale(scale, scale)
  const stars = Math.round((width * height) / 90)
  for (let i = 0; i < stars; i++) {
    const x = noise(i, 1) * width
    const y = noise(i, 2) ** 1.8 * height
    const t = y / height
    const ground = colorAt(t)
    const light = (ground[0] * 0.3 + ground[1] * 0.59 + ground[2] * 0.11) / 255 > 0.78
    const alpha = (1 - t) * (noise(i, 3) > 0.93 ? 0.9 : 0.45)
    ctx.fillStyle = light ? `rgba(10,22,51,${alpha * 0.35})` : `rgba(255,246,230,${alpha})`
    ctx.beginPath()
    ctx.arc(x, y, noise(i, 4) > 0.97 ? 1.3 : 0.6, 0, Math.PI * 2)
    ctx.fill()
  }
}
for (const canvas of document.querySelectorAll("canvas[data-dusk]")) {
  if ("ResizeObserver" in window) new ResizeObserver(() => draw(canvas)).observe(canvas)
  else draw(canvas)
}
}

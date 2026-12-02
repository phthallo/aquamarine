import { onCleanup, onMount } from "solid-js";
import { DUSK } from "../logo";

// The brand texture: the dusk gradient overlaid with a grid of digits whose
// values rise from top to bottom, like a dithered image. The digits are
// seeded, so the field looks the same on every visit and every resize keeps
// each cell's digit.

const CELL = 16;
const CREAM = [244, 237, 228];
// Digits for each band of the gradient, from the navy top to the orange bottom.
const BANDS = ["1347", "12347", "12345", "2569", "0689", "0689"];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const STOPS = DUSK.map(([at, hex]) => [at, rgb(hex)] as const);

function colorAt(t: number): number[] {
  const i = Math.max(1, STOPS.findIndex(([at]) => at >= t));
  const [a, ca] = STOPS[i - 1];
  const [b, cb] = STOPS[i];
  const p = b === a ? 0 : (t - a) / (b - a);
  return ca.map((v, k) => v + (cb[k] - v) * p);
}

// A fixed hash of the cell's position, in [0, 1).
function noise(col: number, row: number) {
  let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

function draw(canvas: HTMLCanvasElement) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);

  const fill = ctx.createLinearGradient(0, 0, 0, height);
  for (const [at, hex] of DUSK) fill.addColorStop(at, hex);
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, height);

  ctx.font = `500 ${CELL * 0.8}px ${getComputedStyle(canvas).getPropertyValue("--font-mono") || "monospace"}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  for (let row = 0; row < rows; row++) {
    const t = (row + 0.5) / rows;
    const base = colorAt(t);
    const glyph = base.map((v, k) => Math.round(v + (CREAM[k] - v) * 0.6));
    // The digits fade out over the first and last few rows.
    const edge = Math.min(1, (row + 1) / 6, (rows - row) / 6);
    for (let col = 0; col < cols; col++) {
      const n = noise(col, row);
      // Jitter which band a cell reads from, so band edges blend.
      const band = BANDS[Math.min(BANDS.length - 1, Math.max(0, Math.floor(t * (BANDS.length - 1) + (n - 0.5) * 1.2)))];
      const digit = band[Math.floor(noise(row, col) * band.length)];
      ctx.fillStyle = `rgba(${glyph.join(",")},${(0.3 + 0.45 * t) * edge})`;
      ctx.fillText(digit, col * CELL + CELL / 2, row * CELL + CELL / 2);
    }
  }
}

// Sized by its container; decoration only, so it is hidden from assistive
// technology and lets clicks through.
export function DuskField(props: { class?: string }) {
  let canvas!: HTMLCanvasElement;
  onMount(() => {
    draw(canvas);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => draw(canvas));
    observer.observe(canvas);
    onCleanup(() => observer.disconnect());
  });
  return <canvas ref={canvas} class={`dusk-field ${props.class ?? ""}`} aria-hidden="true" />;
}

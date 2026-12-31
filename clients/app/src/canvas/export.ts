// A canvas as one SVG or PNG file: cards, arrows and ink, in the colours of
// the theme on screen. Colours, fonts and sizes are read from the canvas's
// own CSS through hidden sample elements, then written into the file as
// plain values, so it looks the same in any viewer.

import { saveFile } from "../platform";
import { linkInfo } from "./link_info";
import { cardTitle } from "./surface";
import { arrowPoints, labelAt, type Point } from "./edges";
import { allArrows, freeArrows } from "./arrows";
import { readInk, strokeBounds } from "./ink";
import { inkFill } from "./ink_layer";
import { loadFreehand, strokePath } from "./ink_path";
import { soleRecord } from "./cards/resolve";
import { customLine } from "./colour";
import { PRESET_COLORS, shapeOf, type Canvas, type CanvasNode, type FileNode } from "./model";
import { bounds, type Box } from "./viewport";

const PAD = 32;
const ARROW = { length: 12, half: 5 };
// Bigger PNGs fail to allocate in some browsers.
const PNG_MAX_SIDE = 8192;
const PNG_SCALE = 2;

export interface Look {
  bg: string;
  card: { fill: string; border: string; color: string; font: string; bold: string; size: number; lineHeight: number; padX: number; padY: number; radius: number };
  title: { font: string };
  // A link card's address, under its host name.
  url: { color: string; font: string };
  // A file card whose note or file cannot be found.
  missing: { border: string; color: string };
  // Fill and border of a card with a preset colour, "1" to "6".
  presets: Partial<Record<string, { fill: string; border: string }>>;
  group: { fill: string; border: string; label: string; labelFont: string };
  edge: { stroke: string; width: number; label: string; labelFont: string };
  ink: (color: string | undefined) => string;
  measure: (text: string, font: string) => number;
}

// The look of a canvas in the current theme, from sample elements placed off
// screen inside a `.canvas-surface`, so the canvas's CSS applies to them.
function readLook(): Look {
  const host = document.createElement("div");
  host.className = "canvas-surface";
  host.setAttribute("aria-hidden", "true");
  Object.assign(host.style, { position: "fixed", left: "-10000px", top: "0", width: "400px", height: "400px", visibility: "hidden" });
  const card = (color?: string, cls = "canvas-card") => {
    const el = document.createElement("div");
    el.className = cls;
    if (color) el.dataset.color = color;
    host.append(el);
    return el;
  };
  const plain = card();
  const title = document.createElement("div");
  title.className = "canvas-card-title";
  const url = document.createElement("div");
  url.className = "card-url";
  plain.append(title, url);
  const gone = card();
  const goneTitle = document.createElement("div");
  goneTitle.className = "card-title card-missing";
  gone.append(goneTitle);
  const presets = PRESET_COLORS.map((c) => [c, card(c)] as const);
  const group = card(undefined, "canvas-card group");
  const label = document.createElement("div");
  label.className = "canvas-group-label";
  group.append(label);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const edge = document.createElementNS("http://www.w3.org/2000/svg", "g");
  edge.setAttribute("class", "canvas-edge");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
  edge.append(line, text);
  svg.append(edge);
  const inkProbe = document.createElement("span");
  host.append(svg, inkProbe);
  document.body.append(host);
  try {
    const css = (el: Element) => getComputedStyle(el);
    const c = css(plain);
    const fontOf = (s: CSSStyleDeclaration) => `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const size = parseFloat(c.fontSize) || 14;
    // Resolved now: the probe is gone once this returns.
    const inks = new Map<string, string>([undefined, ...PRESET_COLORS].map((k) => {
      inkProbe.style.color = inkFill(k);
      return [k ?? "", css(inkProbe).color] as const;
    }));
    const ctx = document.createElement("canvas").getContext("2d");
    return {
      bg: css(host).backgroundColor,
      card: {
        fill: c.backgroundColor, border: c.borderTopColor, color: c.color, font: fontOf(c), bold: `${c.fontStyle} 600 ${c.fontSize} ${c.fontFamily}`, size,
        lineHeight: parseFloat(c.lineHeight) || size * 1.4,
        padX: parseFloat(c.paddingLeft) || 12, padY: parseFloat(c.paddingTop) || 10,
        radius: parseFloat(c.borderTopLeftRadius) || 0
      },
      title: { font: fontOf(css(title)) },
      url: { color: css(url).color, font: fontOf(css(url)) },
      missing: { border: css(gone).borderTopColor, color: css(goneTitle).color },
      presets: Object.fromEntries(presets.map(([k, el]) => { const s = css(el); return [k, { fill: s.backgroundColor, border: s.borderTopColor }]; })),
      group: { fill: css(group).backgroundColor, border: css(group).borderTopColor, label: css(label).color, labelFont: fontOf(css(label)) },
      edge: { stroke: css(line).stroke, width: parseFloat(css(line).strokeWidth) || 2, label: css(text).fill, labelFont: fontOf(css(text)) },
      ink: (color) => inks.get(color ?? "") ?? inkFill(color),
      measure: (t, font) => {
        if (!ctx) return t.length * size * 0.55;
        ctx.font = font;
        return ctx.measureText(t).width;
      }
    };
  } finally {
    host.remove();
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v: number) => String(Math.round(v * 100) / 100);

// `text` broken into lines that fit `width`, at most `max` of them; the last
// one kept ends with an ellipsis when text was left over.
export function wrap(text: string, width: number, max: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(\s+)/)) {
      const next = line + word;
      if (!line || measure(next) <= width) { line = next; continue; }
      lines.push(line.trimEnd());
      line = word.trimStart();
    }
    lines.push(line);
    if (lines.length > max) break;
  }
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = kept[max - 1];
  while (last && measure(`${last}…`) > width) last = last.slice(0, -1);
  kept[max - 1] = `${last}…`;
  return kept;
}

function arrowHead(at: Point, from: Point, fill: string) {
  const dx = at.x - from.x, dy = at.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const bx = at.x - ux * ARROW.length, by = at.y - uy * ARROW.length;
  return `<path d="M${n(at.x)},${n(at.y)}L${n(bx - uy * ARROW.half)},${n(by + ux * ARROW.half)}L${n(bx + uy * ARROW.half)},${n(by - ux * ARROW.half)}Z" fill="${fill}"/>`;
}

export interface Run { text: string; bold: boolean }

// Markdown as the lines a text card shows, simply: headings and **bold** as
// bold runs, list items with a bullet, tick box or number, and links, code
// and emphasis as their plain text.
function markdownLines(text: string): Run[][] {
  return text.split("\n").map((raw) => {
    let line = raw.replace(/^\s*>\s?/, "");
    let prefix = "";
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (heading) line = heading[1];
    else if (task) { prefix = task[1] === " " ? "☐ " : "☑ "; line = task[2]; }
    else if (bullet) { prefix = "• "; line = bullet[1]; }
    else if (ordered) { prefix = `${ordered[1]}. `; line = ordered[2]; }
    line = line
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(^|[^\w*])[*_](?![*_\s])([^*_]*[^*_\s])[*_](?![\w*])/g, "$1$2");
    const runs: Run[] = prefix ? [{ text: prefix, bold: false }] : [];
    line.split(/\*\*|__/).forEach((part, i) => { if (part) runs.push({ text: part, bold: !!heading || i % 2 === 1 }); });
    return runs;
  });
}

// Lines of runs broken to fit `width`, at most `max` of them; the last one
// kept ends with an ellipsis when text was left over.
function wrapRuns(lines: Run[][], width: number, max: number, measure: (s: string, bold: boolean) => number): Run[][] {
  const out: Run[][] = [];
  let over = false;
  for (const line of lines) {
    if (out.length >= max) { over = true; break; }
    let row: Run[] = [];
    let used = 0;
    for (const run of line) {
      for (const word of run.text.split(/(\s+)/)) {
        if (!word) continue;
        const w = measure(word, run.bold);
        if (row.length && used + w > width && word.trim()) {
          out.push(row);
          if (out.length >= max) { over = true; break; }
          row = [];
          used = 0;
        }
        if (!row.length && !word.trim()) continue;
        const last = row.at(-1);
        if (last && last.bold === run.bold) last.text += word; else row.push({ text: word, bold: run.bold });
        used += w;
      }
      if (over) break;
    }
    if (over) break;
    out.push(row);
  }
  if (!over || !out.length) return out;
  const tail = out[out.length - 1];
  const fits = () => tail.reduce((s, r) => s + measure(r.text, r.bold), 0) + measure("…", false) <= width;
  while (tail.length && !fits()) {
    const r = tail[tail.length - 1];
    r.text = r.text.slice(0, -1);
    if (!r.text) tail.pop();
  }
  tail.push({ text: "…", bold: false });
  return out;
}

const hostOf = (url: string) => { try { return new URL(url).host || url; } catch { return url; } };
const isTaskRecord = (record: string) => /^aquamarine\/task-/.test(record);

interface ExportOptions {
  // True for a file card whose note or file is gone, drawn dashed and muted.
  missing?: (node: FileNode) => boolean;
}

function cardSvg(node: CanvasNode, look: Look, clipId: string, opts: ExportOptions): string {
  const { card } = look;
  const preset = node.color ? look.presets[node.color] : undefined;
  const isGroup = node.type === "group";
  const gone = node.type === "file" && !!opts.missing?.(node);
  const fill = isGroup ? look.group.fill : preset?.fill ?? card.fill;
  const border = preset?.border ?? (isGroup ? look.group.border : gone ? look.missing.border : card.border);
  const box = `x="${n(node.x)}" y="${n(node.y)}" width="${n(node.width)}" height="${n(node.height)}" rx="${n(card.radius)}"`;
  const custom = node.color && !preset ? node.color : null;
  // A hex colour of its own is drawn as a light tint, as presets are.
  const paint = custom ? `fill="${esc(custom)}" fill-opacity="0.14"` : `fill="${esc(fill)}"`;
  const stroke = custom ? customLine(custom, card.color, card.fill) : border;
  const shape = shapeOf(node);
  const dashed = isGroup || gone ? ` stroke-dasharray="6 4"` : "";
  const { x: bx, y: by, width: bw, height: bh } = node;
  let out = shape === "ellipse"
    ? `<ellipse cx="${n(bx + bw / 2)}" cy="${n(by + bh / 2)}" rx="${n(bw / 2)}" ry="${n(bh / 2)}" ${paint} stroke="${esc(stroke)}"/>`
    : shape === "diamond"
      ? `<polygon points="${n(bx + bw / 2)},${n(by)} ${n(bx + bw)},${n(by + bh / 2)} ${n(bx + bw / 2)},${n(by + bh)} ${n(bx)},${n(by + bh / 2)}" ${paint} stroke="${esc(stroke)}"/>`
      : `<rect ${box} ${paint} stroke="${esc(stroke)}"${dashed}/>`;
  if (node.type === "group") {
    if (node.label) out += `<text x="${n(node.x + 2)}" y="${n(node.y - 6)}" fill="${look.group.label}" style="font: ${esc(look.group.labelFont)}">${esc(node.label)}</text>`;
    return out;
  }
  const width = node.width - card.padX * 2;
  const maxLines = Math.max(1, Math.floor((node.height - card.padY * 2) / card.lineHeight));
  const x = node.x + card.padX;
  const top = node.y + card.padY + (card.lineHeight - card.size) / 2 + card.size * 0.8;
  const y = (i: number) => n(top + i * card.lineHeight);
  out += `<clipPath id="${clipId}"><rect ${box}/></clipPath><g clip-path="url(#${clipId})">`;
  const plainLine = (text: string, font: string, color: string, i: number) =>
    `<text x="${n(x)}" y="${y(i)}" fill="${color}" style="font: ${esc(font)}; white-space: pre">${esc(wrap(text, width, 1, (s) => look.measure(s, font))[0] ?? "")}</text>`;
  if (node.type === "text") {
    const record = soleRecord(node.text);
    const lines: Run[][] = record ? [[{ text: `${isTaskRecord(record.record) ? "☐ " : ""}${record.label}`, bold: false }]] : markdownLines(node.text);
    const rows = wrapRuns(lines, width, maxLines, (s, bold) => look.measure(s, bold ? card.bold : card.font));
    out += `<text fill="${card.color}" style="font: ${esc(card.font)}; white-space: pre">`;
    rows.forEach((row, i) => {
      out += `<tspan x="${n(x)}" y="${y(i)}">${row.map((r) => (r.bold ? `<tspan font-weight="600">${esc(r.text)}</tspan>` : esc(r.text))).join("")}</tspan>`;
    });
    out += "</text>";
  } else if (node.type === "link") {
    const info = linkInfo(node);
    out += plainLine(info?.title ?? hostOf(node.url), look.title.font, card.color, 0);
    if (maxLines > 1) out += plainLine(info?.site ?? node.url, look.url.font, look.url.color, 1);
  } else {
    out += plainLine(cardTitle(node), gone ? card.font : look.title.font, gone ? look.missing.color : card.color, 0);
  }
  return `${out}</g>`;
}

// The canvas as an SVG document, `look` giving its colours and fonts.
export async function canvasSvg(canvas: Canvas, look: Look, opts: ExportOptions = {}): Promise<{ svg: string; box: Box }> {
  const strokes = readInk(canvas);
  const freehand = strokes.length ? await loadFreehand() : null;
  const boxes: Box[] = [...canvas.nodes];
  for (const s of strokes) {
    const b = strokeBounds(s);
    boxes.push({ x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY });
  }
  for (const a of freeArrows(canvas)) for (const p of [a.from, a.to]) if (p) boxes.push({ x: p[0], y: p[1], width: 0, height: 0 });
  const b = bounds(boxes) ?? { x: 0, y: 0, width: 0, height: 0 };
  // Group labels sit above their group.
  const box = { x: b.x - PAD, y: b.y - PAD - look.card.lineHeight, width: b.width + PAD * 2, height: b.height + PAD * 2 + look.card.lineHeight };
  const parts: string[] = [];
  parts.push(`<rect x="${n(box.x)}" y="${n(box.y)}" width="${n(box.width)}" height="${n(box.height)}" fill="${look.bg}"/>`);
  canvas.nodes.forEach((node, i) => parts.push(cardSvg(node, look, `card-${i}`, opts)));
  const byId = new Map(canvas.nodes.map((nd) => [nd.id, nd]));
  for (const edge of allArrows(canvas)) {
    const p = arrowPoints(edge, (id) => byId.get(id));
    if (!p) continue;
    const stroke = (edge.color && look.presets[edge.color]?.border) ?? edge.color ?? look.edge.stroke;
    parts.push(`<polyline points="${p.map((q) => `${n(q.x)},${n(q.y)}`).join(" ")}" fill="none" stroke="${esc(stroke)}" stroke-width="${n(look.edge.width)}" stroke-linejoin="round"/>`);
    if (edge.toEnd !== "none") parts.push(arrowHead(p[p.length - 1], p[p.length - 2], esc(stroke)));
    if (edge.fromEnd === "arrow") parts.push(arrowHead(p[0], p[1], esc(stroke)));
    if (edge.label) {
      const at = labelAt(p);
      parts.push(`<text x="${n(at.x)}" y="${n(at.y)}" text-anchor="middle" dominant-baseline="central" fill="${look.edge.label}" stroke="${look.bg}" stroke-width="4" paint-order="stroke" style="font: ${esc(look.edge.labelFont)}">${esc(edge.label)}</text>`);
    }
  }
  if (freehand) for (const s of strokes) parts.push(`<path d="${strokePath(freehand, s)}" fill="${esc(look.ink(s.color))}"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${n(box.width)}" height="${n(box.height)}" viewBox="${n(box.x)} ${n(box.y)} ${n(box.width)} ${n(box.height)}">${parts.join("")}</svg>`;
  return { svg, box };
}

async function pngOf(svg: string, box: Box): Promise<Uint8Array> {
  const scale = Math.min(PNG_SCALE, PNG_MAX_SIDE / Math.max(box.width, box.height, 1));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(box.width * scale));
    canvas.height = Math.max(1, Math.round(box.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser cannot draw a PNG");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("This browser cannot draw a PNG");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Saves the canvas as `<title>.svg` or `<title>.png`. Resolves false when
// the save dialog was dismissed.
export async function exportCanvas(canvas: Canvas, title: string, format: "svg" | "png", opts: ExportOptions = {}): Promise<boolean> {
  const { svg, box } = await canvasSvg(canvas, readLook(), opts);
  const name = `${(title.trim() || "Canvas").replace(/[\\/:*?"<>|]/g, "-")}.${format}`;
  if (format === "svg") return saveFile(name, new TextEncoder().encode(svg), "image/svg+xml");
  return saveFile(name, await pngOf(svg, box), "image/png");
}

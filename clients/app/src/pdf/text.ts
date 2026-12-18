// A page's text as transparent spans over its drawing, so it can be
// selected and highlighted, and the same text as one string for anchors.
// Each span is stretched to the width the PDF gives its text, so a
// selection covers the drawn glyphs.
import type { Rect } from "./highlights";

// pdf.js's TextItem and TextStyle, as far as they are read here.
export interface TextItem { str: string; transform: number[]; width: number; height: number; fontName: string; hasEOL?: boolean }
export interface TextStyle { fontFamily?: string; ascent?: number; vertical?: boolean }
export interface TextContent { items: unknown[]; styles: Record<string, TextStyle> }
// The viewport's transform maps PDF space to CSS pixels.
export interface ViewportLike { transform: number[]; width: number; height: number }

const isItem = (i: unknown): i is TextItem => !!i && typeof (i as TextItem).str === "string" && Array.isArray((i as TextItem).transform);

// Each item's text as the page string holds it: a line's end is a space,
// so words on two lines do not run together.
export function itemTexts(content: TextContent): string[] {
  return content.items.filter(isItem).map((i) => i.str + (i.hasEOL ? " " : ""));
}

export function pageText(content: TextContent): string {
  return itemTexts(content).join("");
}

const multiply = (m1: number[], m2: number[]) => [
  m1[0]! * m2[0]! + m1[2]! * m2[1]!,
  m1[1]! * m2[0]! + m1[3]! * m2[1]!,
  m1[0]! * m2[2]! + m1[2]! * m2[3]!,
  m1[1]! * m2[2]! + m1[3]! * m2[3]!,
  m1[0]! * m2[4]! + m1[2]! * m2[5]! + m1[4]!,
  m1[1]! * m2[4]! + m1[3]! * m2[5]! + m1[5]!
];

let measurer: CanvasRenderingContext2D | null = null;
function measure(text: string, font: string) {
  measurer ??= document.createElement("canvas").getContext("2d");
  if (!measurer) return 0;
  measurer.font = font;
  return measurer.measureText(text).width;
}

// Fills `layer` with a span per text item, placed for `viewport`.
export function buildTextLayer(layer: HTMLElement, content: TextContent, viewport: ViewportLike) {
  layer.replaceChildren();
  const fragment = document.createDocumentFragment();
  const texts = itemTexts(content);
  let n = 0;
  for (const item of content.items) {
    if (!isItem(item)) continue;
    const text = texts[n++]!;
    const span = document.createElement("span");
    span.textContent = text;
    fragment.append(span);
    if (!item.str.trim()) continue;
    const tx = multiply(viewport.transform, item.transform);
    const style = content.styles[item.fontName] ?? {};
    let angle = Math.atan2(tx[1]!, tx[0]!);
    if (style.vertical) angle += Math.PI / 2;
    const size = Math.hypot(tx[2]!, tx[3]!);
    if (!(size > 0)) continue;
    const ascent = style.ascent ?? 0.8;
    const left = angle === 0 ? tx[4]! : tx[4]! + size * ascent * Math.sin(angle);
    const top = angle === 0 ? tx[5]! - size * ascent : tx[5]! - size * ascent * Math.cos(angle);
    const family = style.fontFamily || "sans-serif";
    span.style.left = `${left}px`;
    span.style.top = `${top}px`;
    span.style.fontSize = `${size}px`;
    span.style.fontFamily = family;
    const scale = viewport.transform[0] ? Math.hypot(viewport.transform[0], viewport.transform[1]!) : 1;
    const target = (style.vertical ? item.height : item.width) * scale;
    const natural = measure(item.str, `${size}px ${family}`);
    const stretch = natural > 0 && target > 0 ? target / natural : 1;
    const transforms = [angle ? `rotate(${angle}rad)` : "", stretch !== 1 ? `scaleX(${stretch})` : ""].filter(Boolean);
    if (transforms.length) span.style.transform = transforms.join(" ");
  }
  layer.append(fragment);
}

// The text node and offset at character `at` of the layer's text.
function pointAt(layer: HTMLElement, at: number): [Node, number] | null {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (at <= seen + length) return [node, at - seen];
    seen += length;
  }
  return null;
}

export function rangeOf(layer: HTMLElement, start: number, end: number): Range | null {
  const from = pointAt(layer, start);
  const to = pointAt(layer, end);
  if (!from || !to) return null;
  const range = document.createRange();
  range.setStart(from[0], from[1]);
  range.setEnd(to[0], to[1]);
  return range;
}

// Where a boundary point is in the layer's text, or null outside it.
export function offsetOf(layer: HTMLElement, node: Node, offset: number): number | null {
  if (!layer.contains(node)) return null;
  const before = document.createRange();
  before.setStart(layer, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

// The range's boxes as fractions of `page`, the boxes of one line merged.
export function rectsOf(range: Range, page: DOMRect): Rect[] {
  const lines: { left: number; top: number; right: number; bottom: number }[] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 0.5 || r.height < 0.5) continue;
    const box = { left: r.left - page.left, top: r.top - page.top, right: r.right - page.left, bottom: r.bottom - page.top };
    const line = lines.find((l) => Math.abs(l.top - box.top) < (box.bottom - box.top) / 2 && box.left <= l.right + 4 && box.right >= l.left - 4);
    if (line) {
      line.left = Math.min(line.left, box.left);
      line.right = Math.max(line.right, box.right);
      line.top = Math.min(line.top, box.top);
      line.bottom = Math.max(line.bottom, box.bottom);
    } else lines.push(box);
  }
  if (!(page.width > 0 && page.height > 0)) return [];
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  return lines.map((l) => {
    const x = clamp(l.left / page.width), y = clamp(l.top / page.height);
    return [x, y, clamp(l.right / page.width) - x, clamp(l.bottom / page.height) - y];
  });
}

import { createEffect, createRoot, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { textScale } from "../text_size";

// How much room a tile (a pane of the workspace layout or a dashboard card)
// gives its content. These constants are the only breakpoints the app uses
// for tiles: CSS keys off the `data-tile`, `data-tile-short` and
// `data-tile-wide` attributes that observeTile sets, never off its own
// pixel values.
export type TileSize = "compact" | "medium" | "full";

export const TILE_WIDTHS = { compact: 420, medium: 640 } as const;
export const SHORT_HEIGHT = 420;
// Room for a column beside the content, such as a note's outline.
export const WIDE_WIDTH = 1100;
// From this pane width Today puts the day's note beside the timeline.
// app.css repeats it as `@container (min-width: 760px)`.
export const TODAY_COLUMNS_WIDTH = 760;
// Below this a drawing, such as the links graph, gives way to a list.
export const NARROW_WIDTH = 260;
// At or below this pane width, Today and Lists show their compact layout.
// app.css repeats it as `@container pane (width < 341px)`.
export const COMPACT_SCREEN_WIDTH = 340;

// The window, not a tile: below this width, and on a phone held sideways,
// the app takes its phone layout. The shell mirrors it as
// `:root[data-phone="on"]`, which phone rules in app.css key off.
export const NARROW = "(max-width: 767.98px), (pointer: coarse) and (max-height: 500px)";
export const COARSE = "(pointer: coarse)";
// A phone: taps open in place, and settings for double clicks and panes hide.
export const TOUCH_PHONE = "(max-width: 720px) and (pointer: coarse)";
// Below this width the phone bar has no room for Forward beside the title.
// Kept in eink.ts, whose e-ink sheet also tightens the bar below it.
export { PHONE_BAR_TIGHT } from "../eink";

// Whether `query` matches, kept current until the calling owner is disposed.
export function useMedia(query: string): Accessor<boolean> {
  const list = window.matchMedia?.(query);
  const [matches, setMatches] = createSignal(!!list?.matches);
  if (!list) return matches;
  const update = () => setMatches(list.matches);
  list.addEventListener("change", update);
  onCleanup(() => list.removeEventListener("change", update));
  return matches;
}

// Heard on the document when a tab of a pane is shown or hidden: a hidden one
// can stay loaded (screens/workspace.tsx), with `display: none`.
export const PANE_SHOWN = "paneshown";
export const inHiddenTab = (el: Element | null | undefined) => !!el?.closest(".leaf-kept");

const ORDER: TileSize[] = ["compact", "medium", "full"];
const EVENT = "tilechange";

// Larger text needs a wider tile for the same layout.
export function tileSizeOf(px: number): TileSize {
  const width = px / textScale();
  if (width < TILE_WIDTHS.compact) return "compact";
  if (width < TILE_WIDTHS.medium) return "medium";
  return "full";
}

// True when `size` is `limit` or smaller.
export function atMost(size: TileSize, limit: TileSize) {
  return ORDER.indexOf(size) <= ORDER.indexOf(limit);
}

function flag(el: HTMLElement, key: "tileShort" | "tileWide", on: boolean) {
  if (on) el.dataset[key] = "";
  else delete el.dataset[key];
}

function parse(value: string | null | undefined): TileSize {
  return value === "compact" || value === "medium" ? value : "full";
}

// Makes `el` a tile: keeps its `data-tile` and `data-tile-short` attributes
// in step with its size and tells listeners when the size class changes.
// An element with no layout yet (0 × 0, as before it is attached) keeps
// the "full" default. Returns a function that stops observing.
export function observeTile(el: HTMLElement, onChange?: (size: TileSize) => void): () => void {
  el.dataset.tile ??= "full";
  if (typeof ResizeObserver !== "function") return () => {};
  let measured = false;
  const measure = () => {
    const { width, height } = el.getBoundingClientRect();
    if (!width && !height) return;
    const size = tileSizeOf(width);
    const short = height < SHORT_HEIGHT * textScale();
    const wide = width >= WIDE_WIDTH * textScale();
    if (measured && el.dataset.tile === size && (el.dataset.tileShort != null) === short && (el.dataset.tileWide != null) === wide) return;
    measured = true;
    el.dataset.tile = size;
    flag(el, "tileShort", short);
    flag(el, "tileWide", wide);
    onChange?.(size);
    // Bubbles so a component moved into this tile from another one (the
    // main pane after a layout change) hears it too.
    el.dispatchEvent(new CustomEvent(EVENT, { bubbles: true }));
  };
  const observer = new ResizeObserver(measure);
  observer.observe(el);
  const stop = createRoot((dispose) => (createEffect(on(textScale, measure, { defer: true })), dispose));
  return () => { observer.disconnect(); stop(); };
}

// Pane widgets: a widget's root (`.widget-body`) is the tile's direct child,
// so its CSS keys off `[data-tile="…"] > .widget-body` and
// `[data-tile-short] > .widget-body`, and its code off the `size` prop. The
// helpers below cover what neither gives: the widget's own box in pixels,
// for drawings and for lists cut to the rows that fit.

// The size of `el`, kept current. 0 × 0 until it has a layout.
export function useBox(el: Accessor<Element | undefined>): Accessor<{ width: number; height: number }> {
  const [box, setBox] = createSignal({ width: 0, height: 0 }, { equals: (a, b) => a.width === b.width && a.height === b.height });
  createEffect(() => {
    const node = el();
    if (!node || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      const { width, height } = node.getBoundingClientRect();
      setBox({ width: Math.floor(width), height: Math.floor(height) });
    });
    observer.observe(node);
    onCleanup(() => observer.disconnect());
  });
  return box;
}

// How many rows `row` pixels tall fit in `height` pixels, at least one.
// An unmeasured box (height 0, as in a test) fits `fallback`.
export function rowsThatFit(height: number, row: number, fallback: number) {
  return height > 0 ? Math.max(1, Math.floor(height / row)) : fallback;
}

// True when `size` is `limit` or larger.
export function atLeast(size: TileSize, limit: TileSize) {
  return ORDER.indexOf(size) >= ORDER.indexOf(limit);
}

// The size class of the tile holding `el`, for components that need more
// than CSS (a different layout, which actions go in a menu). The element
// can be built before it is attached or moved between tiles, so its tile is
// looked up again on every size change of any tile and of the element
// itself. Outside any tile it is "full". `el` may be a signal, for an
// element drawn after its owner mounts.
export function useTileSize(el: () => Element | undefined): Accessor<TileSize> {
  const [size, setSize] = createSignal<TileSize>("full");
  createEffect(() => {
    const node = el();
    if (!node) return;
    const read = () => setSize(parse(node.closest<HTMLElement>("[data-tile]")?.dataset.tile));
    read();
    document.addEventListener(EVENT, read);
    onCleanup(() => document.removeEventListener(EVENT, read));
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(read);
      observer.observe(node);
      onCleanup(() => observer.disconnect());
    }
  });
  return size;
}

// A PDF's pages in one scrolling column, drawn only near the screen, with
// selectable text and highlights. Selecting text offers Highlight; a
// highlight is anchored to its passage (./anchor.ts) and drawn where that
// passage is in the file as it is now, so it follows the text into a new
// version. One that is no longer found is listed as such and not drawn.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import { Trash2 } from "lucide-solid";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import type { PdfDocument, PdfPage } from "./load";
import { anchorOf, findAnchor } from "./anchor";
import { buildTextLayer, offsetOf, pageText, rangeOf, rectsOf, type TextContent } from "./text";
import type { Highlight, HighlightData, Rect } from "./highlights";

// Pages drawn at once; ones further away give their pixels back.
const DRAWN = 8;
// The most pixels one page's drawing takes, so a phone keeps its memory.
const MAX_PIXELS = 12_000_000;
const MAX_WIDTH = 920;
const GAP = 12;

interface Size { width: number; height: number }

export interface PdfReaderProps {
  doc: PdfDocument;
  file: string;
  highlights: Highlight[];
  // Without it the reader shows highlights but makes none.
  onAdd?: (data: HighlightData) => void;
  onRemove?: (highlight: Highlight) => void;
  // The highlights list beside the pages.
  listOpen: boolean;
  zoom: number;
  // The id of the highlight to show first.
  openAt?: string | undefined;
  ref?: (api: { goTo: (page: number) => void }) => void;
}

export function PdfReader(props: PdfReaderProps) {
  const count = props.doc.numPages;
  const [sizes, setSizes] = createSignal<Size[]>([]);
  const [width, setWidth] = createSignal(0);
  const [current, setCurrent] = createSignal(1);
  // Each page's text, once read, and where each highlight is now.
  const [texts, setTexts] = createSignal<Map<number, string>>(new Map());
  const [selection, setSelection] = createSignal<{ page: number; start: number; end: number; x: number; y: number } | null>(null);
  const [picked, setPicked] = createSignal<string | null>(null);
  let scroller!: HTMLDivElement;
  const layers = new Map<number, HTMLElement>();

  const pageWidth = () => Math.max(120, Math.min(width() - 2 * GAP, MAX_WIDTH) * props.zoom);
  const sizeOf = (n: number) => {
    const s = sizes()[n - 1] ?? sizes()[0] ?? { width: 612, height: 792 };
    return { width: pageWidth(), height: pageWidth() * (s.height / s.width) };
  };

  onMount(() => {
    const observer = new ResizeObserver(() => setWidth(scroller.clientWidth));
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
    void readSizes();
    props.ref?.({ goTo });
    // A long press and the selection handles on a touch screen change the
    // selection without a pointerup on the pages.
    let settle = 0;
    const changed = () => { clearTimeout(settle); settle = window.setTimeout(readSelection, 150); };
    document.addEventListener("selectionchange", changed);
    onCleanup(() => { clearTimeout(settle); document.removeEventListener("selectionchange", changed); });
  });

  // Page sizes, a page at a time so the column takes its full height early.
  async function readSizes() {
    const out: Size[] = [];
    for (let n = 1; n <= count; n++) {
      const page = await props.doc.getPage(n);
      const v = page.getViewport({ scale: 1 });
      out.push({ width: v.width, height: v.height });
      if (n === 1 || n % 20 === 0 || n === count) setSizes([...out]);
    }
  }

  async function textOf(n: number): Promise<string> {
    const known = texts().get(n);
    if (known != null) return known;
    const page = await props.doc.getPage(n);
    const text = pageText((await page.getTextContent()) as unknown as TextContent);
    setTexts((m) => new Map(m).set(n, text));
    return text;
  }

  // Where each highlight is drawn now: its own page when its passage is
  // still there, else the first page that has it; null when none does.
  const [placed, setPlaced] = createSignal<Map<string, number | null>>(new Map());
  let placing = 0;
  createEffect(on(() => props.highlights, async (list) => {
    // A newer list while pages are still being read wins.
    const run = ++placing;
    const out = new Map<string, number | null>();
    for (const h of list) {
      if (h.page <= count && findAnchor(await textOf(h.page), h)) { out.set(h.id, h.page); continue; }
      let found: number | null = null;
      for (let n = 1; n <= count && found == null; n++) if (n !== h.page && findAnchor(await textOf(n), h)) found = n;
      out.set(h.id, found);
    }
    if (run === placing) setPlaced(out);
  }));

  const sorted = createMemo(() => [...props.highlights].sort((a, b) => (placed().get(a.id) ?? 1e9) - (placed().get(b.id) ?? 1e9) || (a.rects[0]?.[1] ?? 0) - (b.rects[0]?.[1] ?? 0)));

  // Once, when its page is known and every page has its height. One that isn't
  // in this version opens the page it was made on.
  let opened = !props.openAt;
  createEffect(() => {
    const id = props.openAt;
    if (opened || !id || !width() || sizes().length < count || !placed().has(id)) return;
    opened = true;
    const page = placed().get(id) ?? Math.min(count, props.highlights.find((h) => h.id === id)?.page ?? 1);
    setPicked(id);
    requestAnimationFrame(() => goTo(page));
  });

  function goTo(n: number) {
    const page = scroller.querySelector<HTMLElement>(`[data-page="${n}"]`);
    if (page) scroller.scrollTop = page.offsetTop - GAP;
  }

  function onScroll() {
    const mid = scroller.scrollTop + scroller.clientHeight / 3;
    let n = 1;
    for (const el of scroller.querySelectorAll<HTMLElement>("[data-page]")) {
      if (el.offsetTop > mid) break;
      n = Number(el.dataset.page);
    }
    setCurrent(n);
  }

  // A selection inside one page's text offers Highlight above it.
  function readSelection() {
    const sel = document.getSelection();
    if (!props.onAdd || !sel || sel.isCollapsed || sel.rangeCount === 0) return setSelection(null);
    const range = sel.getRangeAt(0);
    for (const [n, layer] of layers) {
      const start = offsetOf(layer, range.startContainer, range.startOffset);
      const end = offsetOf(layer, range.endContainer, range.endOffset);
      if (start == null || end == null || end <= start) continue;
      const box = range.getBoundingClientRect();
      const outer = scroller.getBoundingClientRect();
      return setSelection({ page: n, start, end, x: box.left + box.width / 2 - outer.left, y: box.top - outer.top + scroller.scrollTop });
    }
    setSelection(null);
  }

  function highlight() {
    const s = selection();
    const layer = s && layers.get(s.page);
    if (!s || !layer) return;
    const text = layer.textContent ?? "";
    const range = rangeOf(layer, s.start, s.end);
    const box = layer.getBoundingClientRect();
    const rects = range ? rectsOf(range, box) : [];
    const anchor = anchorOf(text, s.start, s.end);
    document.getSelection()?.removeAllRanges();
    setSelection(null);
    if (!anchor.quote || !rects.length) return;
    props.onAdd?.({ file: props.file, page: s.page, ...anchor, rects });
  }

  // A tap on a drawn highlight picks it and offers Remove above it.
  const [removeAt, setRemoveAt] = createSignal<{ x: number; y: number } | null>(null);
  function tap(e: MouseEvent) {
    if (!document.getSelection()?.isCollapsed) return;
    const page = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
    const hit = page && [...page.querySelectorAll<HTMLElement>("[data-mark]")].find((m) => {
      const r = m.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    setPicked(hit?.dataset.mark ?? null);
    if (!hit || !props.onRemove) return setRemoveAt(null);
    const r = hit.getBoundingClientRect();
    const outer = scroller.getBoundingClientRect();
    setRemoveAt({ x: r.left + r.width / 2 - outer.left, y: r.top - outer.top + scroller.scrollTop });
  }
  const pickedHighlight = () => props.highlights.find((h) => h.id === picked()) ?? null;

  const pageList = Array.from({ length: count }, (_, i) => i + 1);
  return (
    <div class="pdf-reader" data-list={props.listOpen ? "" : undefined}>
      <div class="pdf-pages" ref={scroller} onScroll={onScroll} onPointerUp={readSelection} onKeyUp={readSelection} onClick={tap} tabIndex={0} aria-label="Pages">
        <For each={pageList}>{(n) => (
          <PageView
            doc={props.doc} n={n} size={sizeOf(n)} scroller={() => scroller}
            onLayer={(layer) => { if (layer) layers.set(n, layer); else layers.delete(n); }}
            highlights={props.highlights.filter((h) => placed().get(h.id) === n)}
            picked={picked()}
          />
        )}</For>
        <Show when={selection()}>{(s) => (
          <div class="pdf-select-bar" style={{ left: `${s().x}px`, top: `${s().y}px` }}>
            <Button size="sm" onPointerDown={(e: PointerEvent) => e.preventDefault()} onClick={highlight}>Highlight</Button>
          </div>
        )}</Show>
        <Show when={!selection() && removeAt() && pickedHighlight()}>{(h) => (
          <div class="pdf-select-bar" style={{ left: `${removeAt()!.x}px`, top: `${removeAt()!.y}px` }}>
            <Button size="sm" variant="outline" onClick={(e: MouseEvent) => { e.stopPropagation(); setRemoveAt(null); setPicked(null); props.onRemove?.(h()); }}>Remove highlight</Button>
          </div>
        )}</Show>
      </div>
      <p class="pdf-page-count" aria-live="polite">{current()} / {count}</p>
      <Show when={props.listOpen}>
        <aside class="pdf-highlights" aria-label="Highlights">
          <Show when={sorted().length} fallback={<EmptyState size="line" title="No highlights" />}>
            <ul>
              <For each={sorted()}>{(h) => {
                const at = () => placed().get(h.id);
                return (
                  <li data-picked={picked() === h.id ? "" : undefined}>
                    <button type="button" class="pdf-highlight-row" disabled={at() == null} onClick={() => { setPicked(h.id); goTo(at()!); }}>
                      <span class="pdf-highlight-quote">{h.quote}</span>
                      <span class="pdf-highlight-page">{at() == null ? "Not in this version" : `Page ${at()}`}</span>
                    </button>
                    <Show when={props.onRemove}>
                      <IconButton label="Remove highlight" size="touch" onClick={() => props.onRemove!(h)}><Trash2 /></IconButton>
                    </Show>
                  </li>
                );
              }}</For>
            </ul>
          </Show>
        </aside>
      </Show>
    </div>
  );
}

function PageView(props: { doc: PdfDocument; n: number; size: Size; scroller: () => HTMLElement; onLayer: (layer: HTMLElement | null) => void; highlights: Highlight[]; picked: string | null }) {
  let box!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let layer!: HTMLDivElement;
  const [near, setNear] = createSignal(false);
  // Each highlight's boxes in the text as drawn now.
  const [boxes, setBoxes] = createSignal<Map<string, Rect[]>>(new Map());
  let drawnAt = 0;
  let task: { cancel: () => void } | null = null;
  let text = "";

  onMount(() => {
    const observer = new IntersectionObserver(([e]) => setNear(!!e?.isIntersecting), { root: props.scroller(), rootMargin: "100% 0px" });
    observer.observe(box);
    onCleanup(() => { observer.disconnect(); task?.cancel(); props.onLayer(null); });
  });

  createEffect(on([near, () => props.size.width], async ([on]) => {
    if (!on) {
      if (drawnAt && DRAWN_PAGES.size > DRAWN) release();
      return;
    }
    const width = props.size.width;
    if (drawnAt === width) return;
    drawnAt = width;
    const page: PdfPage = await props.doc.getPage(props.n);
    if (drawnAt !== width) return;
    const base = page.getViewport({ scale: 1 });
    const scale = width / base.width;
    const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / (base.width * base.height * scale * scale)));
    const viewport = page.getViewport({ scale: scale * ratio });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    task?.cancel();
    const render = page.render({ canvas, viewport });
    task = render;
    DRAWN_PAGES.add(release);
    try { await render.promise; } catch { return; }
    const content = (await page.getTextContent()) as unknown as TextContent;
    if (drawnAt !== width) return;
    buildTextLayer(layer, content, page.getViewport({ scale }));
    text = layer.textContent ?? "";
    props.onLayer(layer);
    measure();
  }));

  function release() {
    task?.cancel();
    canvas.width = 0;
    canvas.height = 0;
    layer.replaceChildren();
    drawnAt = 0;
    DRAWN_PAGES.delete(release);
    props.onLayer(null);
  }

  // Boxes from the text as laid out now; a highlight whose text is not
  // laid out yet keeps the boxes it was saved with.
  function measure() {
    const out = new Map<string, Rect[]>();
    const page = box.getBoundingClientRect();
    for (const h of props.highlights) {
      const at = text ? findAnchor(text, h) : null;
      const range = at && rangeOf(layer, at.start, at.end);
      out.set(h.id, range ? rectsOf(range, page) : h.rects);
    }
    setBoxes(out);
  }
  createEffect(on(() => props.highlights, () => measure(), { defer: true }));

  return (
    <div class="pdf-page" data-page={props.n} ref={box} style={{ width: `${props.size.width}px`, height: `${props.size.height}px` }}>
      <canvas ref={canvas} aria-hidden="true" />
      <div class="pdf-marks" aria-hidden="true">
        <For each={props.highlights}>{(h) => (
          <For each={boxes().get(h.id) ?? h.rects}>{(r) => (
            <div class="pdf-mark" data-mark={h.id} data-picked={props.picked === h.id ? "" : undefined}
              style={{ left: `${r[0] * 100}%`, top: `${r[1] * 100}%`, width: `${r[2] * 100}%`, height: `${r[3] * 100}%` }} />
          )}</For>
        )}</For>
      </div>
      <div class="pdf-text" ref={layer} />
    </div>
  );
}

// Release functions of the pages drawn now, oldest first.
const DRAWN_PAGES = new Set<() => void>();

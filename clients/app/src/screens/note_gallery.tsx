import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { Folder, Lock } from "lucide-solid";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import { textScale } from "../text_size";
import type { Store } from "../store";
import type { Page } from "../types";
import { isNoteOrCanvas } from "../page_kind";
import { editedAt, fmtRelative, noteTitle } from "../format";
import { plainText, withoutFrontmatter } from "../markdown";
import { parseCanvas } from "../canvas/model";
import { einkOn, onDisplayChange } from "../eink";
import { EmptyState } from "~/ui/empty-state";
import { PageBar, pageCount, pageOf, pageStart } from "~/ui/pager";
import "../styles/notes.css";

// The task list and calendar load the page bars from here: alone, the pager
// is small enough that the build merges it into a chunk loaded at startup.
export { PageBar, ScrollPageBar } from "~/ui/pager";

// Sizes in CSS px. Cards are at least this wide, so the pane's width sets
// the columns: two on a Supernote Nomad held upright, three on its side.
const CARD_MIN_WIDTH = 240;
const FOLDER_MIN_WIDTH = 200;
const CARD_MIN_HEIGHT = 170;
const CARD_HEIGHT = 188;
const FOLDER_HEIGHT = 52;
// On e-ink a folder's name takes up to two lines.
const PAGED_FOLDER_HEIGHT = 68;
const GAP = 16;
// The page bar and the gap above it.
const BAR_HEIGHT = 88;

// The line of dashes under a table's first row.
const TABLE_RULE = /^(?=.*\|)\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

// A row's cells set apart by a space.
const cellsOf = (row: string) => (TABLE_RULE.test(row) ? "" : row.split(/(?<!\\)\|/).map(plainText).filter(Boolean).join(" "));

interface Item { id: string; group: string | null }

// The start of a note as plain lines: no frontmatter, code blocks or blank
// lines, a table's rows as words, and of a drawing its title, each line as
// plainText reads it, up to about `max` characters.
function noteExcerpt(source: string, max = 400) {
  const rows = withoutFrontmatter(source).split("\n");
  const lines: string[] = [];
  let fenced = false;
  let length = 0;
  // Whether this is the line with a drawing's title.
  let titled = false;
  let table = false;
  for (const [i, raw] of rows.entries()) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; titled = fenced && /^\s*[`~]+\s*drawing\s*$/.test(raw); continue; }
    table = !fenced && raw.includes("|") && (table || TABLE_RULE.test(raw) || TABLE_RULE.test(rows[i + 1] ?? ""));
    const line = table ? cellsOf(raw) : titled ? raw.replace(/^\s*[a-z]+: /, "") : fenced ? "" : plainText(raw);
    titled = false;
    if (!line) continue;
    lines.push(line);
    length += line.length;
    if (length >= max) break;
  }
  return lines.join("\n");
}

// What a level of the gallery shows: its folders, and its notes and
// canvases newest first. A section is a heading in the tree, not a place to
// open, so its notes show at its level with its name, and its folders
// beside the others.
function galleryLevel(tree: Map<string, Page[]>, folderId: string | null) {
  const folders: Page[] = [];
  const items: (Item & { at: string })[] = [];
  const add = (list: Page[], group: string | null) => {
    for (const p of list) {
      if (p.template) continue;
      if (p.kind === "section") add(tree.get(p.id) || [], p.title || "Untitled");
      else if (isNoteOrCanvas(p)) items.push({ id: p.id, group, at: editedAt(p) ?? "" });
      else folders.push(p);
    }
  };
  add(tree.get(folderId ?? "") || [], null);
  items.sort((a, b) => b.at.localeCompare(a.at));
  return { folders, items };
}

// How many columns and rows fit in the space the gallery has.
function galleryLayout(width: number, height: number, folderCount: number) {
  const scale = textScale(), cardMin = CARD_MIN_HEIGHT * scale;
  const cols = Math.max(1, Math.floor((width + GAP) / (CARD_MIN_WIDTH * scale + GAP)));
  const folderCols = Math.max(1, Math.floor((width + GAP) / (FOLDER_MIN_WIDTH * scale + GAP)));
  const folderBlock = folderCount ? Math.ceil(folderCount / folderCols) * (PAGED_FOLDER_HEIGHT * scale + GAP) : 0;
  const space = height - BAR_HEIGHT * scale;
  const fit = (room: number) => {
    const rows = Math.max(0, Math.floor((room + GAP) / (cardMin + GAP)));
    return { rows, height: rows ? Math.max(cardMin, Math.floor((room - GAP * (rows - 1)) / rows)) : cardMin };
  };
  const rest = fit(space);
  rest.rows = Math.max(1, rest.rows);
  // The first page has its own rows, stretched to fill the space under the
  // folders. Folders that fill the page leave no room for cards on it.
  const first = folderCount ? fit(space - folderBlock) : rest;
  return { cols, folderCols, cardHeight: rest.height, firstCardHeight: first.height, sizes: { first: first.rows * cols, rest: rest.rows * cols } };
}

// A canvas's cards as outlined boxes, scaled to fit the card.
function CanvasThumb(props: { body: string }) {
  const boxes = createMemo(() => (parseCanvas(props.body)?.nodes ?? []).filter((n) => n.type !== "group").slice(0, 40));
  const box = createMemo(() => {
    const nodes = boxes();
    if (!nodes.length) return null;
    const x = Math.min(...nodes.map((n) => n.x)), y = Math.min(...nodes.map((n) => n.y));
    const w = Math.max(...nodes.map((n) => n.x + n.width)) - x, h = Math.max(...nodes.map((n) => n.y + n.height)) - y;
    const pad = Math.max(w, h) * 0.05;
    return `${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}`;
  });
  return (
    <Show when={box()} fallback={<span class="note-card-empty">Empty</span>}>
      <svg class="note-card-canvas" viewBox={box()!} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <For each={boxes()}>{(n) => <rect x={n.x} y={n.y} width={n.width} height={n.height} rx="6" vector-effect="non-scaling-stroke" />}</For>
      </svg>
    </Show>
  );
}

type CardWatch = { observe(card: HTMLElement): void; unobserve(card: HTMLElement): void; disconnect(): void };

// Each card asks for its note's body when it first comes into view, as the
// notes list leaves bodies out.
function NoteCard(props: { store: Store; id: string; group: string | null; tagged: boolean; seen: CardWatch }) {
  const store = useStore(props.store);
  const p = () => store().pages.get(props.id);
  const excerpt = createMemo(() => (p()?.body ? noteExcerpt(p()!.body!) : ""));
  let el: HTMLAnchorElement | undefined;
  onMount(() => { props.seen.observe(el!); onCleanup(() => props.seen.unobserve(el!)); });
  return (
    <a ref={el} class="note-card fill-card" href={`#/page/${props.id}`} data-id={props.id}>
      <span class="note-card-title section-title">{noteTitle(p())}</span>
      <Switch>
        <Match when={p()?.locked}><span class="note-card-locked"><Lock size={16} aria-hidden="true" />Encrypted</span></Match>
        <Match when={p()?.body == null}><span class="note-card-text" /></Match>
        <Match when={p()?.kind === "canvas"}><CanvasThumb body={p()!.body!} /></Match>
        <Match when={!excerpt()}><span class="note-card-empty">Empty</span></Match>
        <Match when={excerpt()}><span class="note-card-text">{excerpt()}</span></Match>
      </Switch>
      <span class="note-card-meta">
        <Show when={props.group}>{(g) => <span>{g()}</span>}</Show>
        <span>{fmtRelative(p() && editedAt(p()!), "short")}</span>
        <Show when={props.tagged && p()?.tags?.[0]}>{(tag) => <span class="chip tag">{tag()}</span>}</Show>
      </span>
    </a>
  );
}

// The notes of one folder as cards, folders first. On an e-ink display the
// cards are drawn a page at a time with a page bar; elsewhere they scroll.
export function NoteGallery(props: { store: Store; folderId: string | null }) {
  const store = useStore(props.store);
  const level = createMemo(() => galleryLevel(store().pageTree, props.folderId));
  const [paged, setPaged] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setPaged(einkOn())));
  let el: HTMLDivElement | undefined;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const layout = createMemo(() => galleryLayout(size().width, size().height, level().folders.length));
  // The first card of the page shown, or null on the first page. The page is
  // worked out from it, so a resize (the tablet turned) keeps that card in
  // view. The first page is its own case: folders may fill it.
  const [anchor, setAnchor] = signalPer<number | null>(() => props.folderId, null);

  const count = () => level().items.length;
  const pages = () => (paged() ? pageCount(count(), layout().sizes) : 1);
  const page = () => { const at = anchor(); return at === null ? 0 : Math.min(pageOf(at, layout().sizes), pages() - 1); };
  const shown = createMemo(() => {
    if (!paged()) return level().items;
    const start = pageStart(page(), layout().sizes);
    return level().items.slice(start, start + (page() === 0 ? layout().sizes.first : layout().sizes.rest));
  });
  // Cards are keyed by note, so a body arriving redraws only its own card.
  const shownIds = createMemo(() => shown().map((i) => i.id), [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });
  const groups = createMemo(() => new Map(shown().map((i) => [i.id, i.group])));

  function turn(to: number) {
    const next = Math.max(0, Math.min(pages() - 1, to));
    if (next === page()) return;
    const hadFocus = !!el?.contains(document.activeElement);
    setAnchor(next === 0 ? null : pageStart(next, layout().sizes));
    if (hadFocus) el?.querySelector<HTMLElement>(".note-card, .note-folder")?.focus();
  }

  const asked = new Set<string>();
  const load = (id: string | undefined) => {
    const p = id ? props.store.pages.get(id) : undefined;
    if (!p || p.body != null || p.locked || asked.has(p.id)) return;
    asked.add(p.id);
    void props.store.loadPage(p.id).catch(() => {});
  };
  const seen: CardWatch = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) load((e.target as HTMLElement).dataset.id); }, { rootMargin: "200px" })
    : { observe: (card) => load(card.dataset.id), unobserve: () => {}, disconnect: () => {} };
  onCleanup(() => seen.disconnect());

  // The space from the gallery's top to the bottom of the pane, less the
  // page's own bottom padding. Measured within the pane, as the screen may
  // still be sliding into place when it is first measured.
  const measure = () => {
    if (!el?.isConnected) return;
    const scroller = el.closest<HTMLElement>(".main") ?? el.parentElement!;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const page = el.closest<HTMLElement>(".page");
    const padding = page ? parseFloat(getComputedStyle(page).paddingBottom) || 0 : 0;
    setSize({ width: el.clientWidth, height: Math.floor(scroller.clientHeight - top - padding) });
  };
  onMount(() => {
    // The header beside the gallery too: when it grows after the first
    // measure, the gallery moves down without changing size.
    const observer = new ResizeObserver(measure);
    observer.observe(el!.closest<HTMLElement>(".main") ?? el!.parentElement!);
    observer.observe(el!);
    for (const sibling of el!.parentElement?.children ?? []) if (sibling !== el) observer.observe(sibling);
    measure();
    onCleanup(() => observer.disconnect());
  });
  // The folder trail above the gallery comes and goes with the folder.
  createEffect(on(() => props.folderId, () => requestAnimationFrame(measure), { defer: true }));

  const onKeyDown = (e: KeyboardEvent) => {
    if (!paged() || e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.key === "PageDown" ? 1 : e.key === "PageUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    turn(page() + step);
  };

  const grid = (cols: number, height: number) => ({ "grid-template-columns": `repeat(${cols}, minmax(0, 1fr))`, "grid-auto-rows": `${height}px` });
  // A tag shows on the cards only where some note at this level has one.
  const tagged = createMemo(() => level().items.some((i) => store().pages.get(i.id)?.tags?.[0]));

  return (
    <div ref={el} class="note-gallery" classList={{ paged: paged() }} onKeyDown={onKeyDown}>
      <Show when={count() || level().folders.length} fallback={<EmptyState size="line" title={props.folderId ? "No notes in this folder" : "No notes yet"} />}>
        <Show when={level().folders.length && (!paged() || page() === 0)}>
          <div class="note-folders" style={grid(layout().folderCols, (paged() ? PAGED_FOLDER_HEIGHT : FOLDER_HEIGHT) * textScale())}>
            <For each={level().folders}>{(f) => {
              const n = () => (store().pageTree.get(f.id) || []).length;
              return (
                <a class="note-folder fill-card" href={`#/pages/${f.id}`}>
                  <Folder size={16} aria-hidden="true" />
                  <span class="note-folder-name section-title">{f.title || "Untitled"}</span>
                  <span class="note-folder-count"><span class="sr-only">, </span>{n()}<span class="sr-only"> {n() === 1 ? "item" : "items"}</span></span>
                </a>
              );
            }}</For>
          </div>
        </Show>
        <Show when={shownIds().length}>
          <div class="note-cards" style={grid(layout().cols, !paged() ? CARD_HEIGHT * textScale() : page() === 0 ? layout().firstCardHeight : layout().cardHeight)}>
            <For each={shownIds()}>{(id) => <NoteCard store={props.store} id={id} group={groups().get(id) ?? null} tagged={tagged()} seen={seen} />}</For>
          </div>
        </Show>
        <Show when={paged() && pages() > 1}>
          <PageBar page={page()} pages={pages()} onPage={turn} label="Note pages" />
        </Show>
      </Show>
    </div>
  );
}

// "Notes › Projects": the folders above `folderId`, each a link.
export function FolderCrumbs(props: { store: Store; folderId: string }) {
  const store = useStore(props.store);
  const trail = createMemo(() => {
    const out: Page[] = [];
    const seen = new Set<string>();
    let p = store().pages.get(props.folderId);
    while (p && !seen.has(p.id)) {
      seen.add(p.id);
      if (p.kind !== "section") out.unshift(p);
      p = p.parent_id ? store().pages.get(p.parent_id) : undefined;
    }
    return out;
  });
  return (
    <nav class="note-crumbs" aria-label="Folders">
      <a href="#/pages">Notes</a>
      <For each={trail()}>{(f, i) => (
        <>
          <span aria-hidden="true">›</span>
          <Show when={i() < trail().length - 1} fallback={<span aria-current="page">{f.title || "Untitled"}</span>}>
            <a href={`#/pages/${f.id}`}>{f.title || "Untitled"}</a>
          </Show>
        </>
      )}</For>
    </nav>
  );
}

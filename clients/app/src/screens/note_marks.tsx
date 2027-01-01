import { batch, createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { ChevronLeft, ChevronRight, History } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import { Button } from "~/ui/button";
import { safeEdges } from "~/ui/safe_edges";
import { Sheet } from "~/ui/sheet";
import type { Store } from "../store";
import { notice } from "../notify";
import { decideChanges, FAILED, tellDecided, type Decided } from "../mark_decisions";
import { fitOf, stands } from "../editor/note_edit";
import type { AiAction } from "../types";
import { dayLabel, fmtTime } from "../format";
import { dayOf } from "../zone";
import { listShortcut, noteShortcut, withKeys } from "../shortcuts";
import { motionOff } from "../eink";
import { setUnseen, unseen as unseenNotes } from "./page_tree";
import { DraftCard } from "~/ui/draft-card";
import { MarkDot, MarkTint } from "~/ui/mark-dot";
import { blockFinder, DESCRIBE_EVENT, findBlock, INSERT_AFTER, MARGIN, type Described, markBlocks, markHue, markPlace, markSummary, proposedText, rangesOf, shownBlocks, suggestionActions, suggestionReason, suggestionWhat, writerName, type Mark, type MarkedBlock, type MarksPage } from "../editor/marks";
import "../styles/marks.css";
import { inHiddenTab } from "~/ui/responsive";

// Change marks (G9) and the changes button (G10) on a note. Changes already
// made show nothing until the button is pressed: each block they touched
// then has one mark in the right margin, and the one pointed at or open is
// tinted, with the words they added underlined. A suggestion that waits for
// an answer always has its mark. A mark opens a popover with Undo and "1 of
// N", and stands to the right of a proposal's dot on the same line. Where
// the right margin is under MARGIN px (tiles, phones, narrow windows) there
// are no marks: the changes button opens a sheet listing the changes instead.
// The anchored AI cards (ai_anchored.tsx) step down past an open popover
// and end their lines at a block's mark.

const POP_GAP = 12;
const POP_WIDTH = 248;
const POP_MIN = 200;
const FLASH_MS = 1200;
const SETTLE_MS = 400;

// A change and the blocks it touched, first to last.
interface Entry { mark: Mark; blocks: number[] }
interface Placed { block: number; el: Element; rect: DOMRect; x: number; y: number }

interface Layout { wide: boolean; placed: Placed[]; clip: DOMRect | null }

const sameRect = (a: DOMRect | null, b: DOMRect | null) => a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
// Most keys move no block, and drawing the marks again has the browser lay out
// a long note a second time.
const sameLayout = (a: Layout, b: Layout) => a.wide === b.wide && sameRect(a.clip, b.clip) && a.placed.length === b.placed.length
  && a.placed.every((p, i) => { const q = b.placed[i]; return p.block === q.block && p.el === q.el && p.x === q.x && p.y === q.y && sameRect(p.rect, q.rect); });

const EDITABLE = (el: EventTarget | null) => el instanceof HTMLElement && !!el.closest("input, textarea, select, [contenteditable='true'], .cm-content");

const waits = (m: Mark) => m.kind === "suggestion" && m.status === "proposed";

const textOf = (root: HTMLElement) => root.querySelector(".ProseMirror, .cm-content, .prose");

// Where each block's mark goes, and whether there is room for marks at all.
// `texts` are all the note's blocks. The element of a block is kept in `found`
// while it stands, as looking for it reads the whole note.
function place(root: HTMLElement, blocks: MarkedBlock[], texts: string[], found: WeakMap<MarkedBlock, Element>): Layout {
  const text = textOf(root);
  if (!text) return { wide: false, placed: [], clip: null };
  const column = text.getBoundingClientRect();
  const pane = (root.closest(".leaf-body, .pane, main") ?? root).getBoundingClientRect();
  let find: ReturnType<typeof blockFinder> | undefined;
  const placed: Placed[] = [];
  // Where the AI's proposals (note_suggestions.tsx) have their dots.
  const proposals = [...root.querySelectorAll(".sg-dots .mark-dot")].map((dot) => { const at = dot.getBoundingClientRect(); return at.top + at.height / 2; });
  blocks.forEach((b, block) => {
    let el = found.get(b) ?? null;
    if (!el?.isConnected) el = (find ??= blockFinder(text.children, texts))(b.index);
    if (!el) return;
    found.set(b, el);
    const rect = el.getBoundingClientRect();
    if (!rect.height) return;
    const at = markPlace(rect.top + Math.min(rect.height / 2, 12), proposals, pane.right - column.right);
    placed.push({ block, el, rect, x: column.right + at.x, y: at.y });
  });
  return { wide: pane.right - column.right >= MARGIN, placed, clip: pane };
}

export default function NoteMarks(props: {
  store: Store;
  pageId: string;
  page: MarksPage;
  // The changes in `page` have their texts, which `loadTexts` fetches.
  texts: boolean;
  loadTexts: () => Promise<void>;
  body: string;
  root: HTMLElement;
  slot: HTMLElement | undefined;
  onSeen: () => void;
  onChanged: () => void;
  // The member started an agent on the note here, so its changes show as they land.
  watching?: boolean | undefined;
}) {
  // The body as typed, read again once typing pauses: each read diffs every
  // change's blocks.
  const [body, setBody] = createSignal(props.body);
  createEffect(on([() => props.body, () => props.page], ([next, page], before) => {
    // At once for a new list of changes, and for a line that an agent just put in.
    if (page !== before?.[1] || page.marks.some((m) => m.edit && m.kind === "change" && stands(m, next) && !stands(m, body()))) { setBody(next); return; }
    const timer = setTimeout(() => setBody(next), SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  }, { defer: true }));
  // The changes button is pressed, and the changes already made show too: in
  // the margin, or in the sheet on a narrow note.
  const [all, setAll] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  // The blocks of the change whose row was tapped.
  const [flash, setFlash] = createSignal<number[] | null>(null);
  // A line that waits goes once the member's own words no longer fit in it.
  const listed = createMemo(() => props.page.marks.filter((m) => !(m.edit && waits(m)) || fitOf(m, body()).kind !== "gone"));
  // A change has no block until its texts are here, and none is looked for
  // while the changes don't show, since that compares the note's texts.
  const blocks = createMemo(() => markBlocks(body(), all() || sheet() || flash() ? listed().filter((m) => props.texts || m.edit || m.kind === "suggestion") : listed().filter((m) => m.kind === "suggestion")));
  const texts = createMemo(() => shownBlocks(body()));
  const [layout, setLayout] = createSignal<Layout>({ wide: false, placed: [], clip: null }, { equals: sameLayout });
  const [hovered, setHovered] = createSignal<Element | null>(null);
  // The marks of a block that show now.
  const shownMarks = (block: number) => (blocks()[block]?.marks ?? []).filter((m) => all() || waits(m));
  // Every change once, in the order of the blocks they start in.
  const entries = createMemo(() => {
    const found = new Map<Mark, Entry>();
    blocks().forEach((b, block) => {
      for (const mark of b.marks) {
        const entry = found.get(mark);
        if (entry) entry.blocks.push(block);
        else found.set(mark, { mark, blocks: [block] });
      }
    });
    return [...found.values()];
  });
  // The ones to step through on a wide note.
  const steps = createMemo(() => (all() ? entries() : entries().filter((e) => waits(e.mark))));
  // The step whose popover is open, and the block it stands beside when that
  // isn't the change's first.
  const [open, setOpen] = createSignal<number | null>(null);
  const [beside, setBeside] = createSignal<number | null>(null);
  const opened = () => { const o = open(); return o == null ? undefined : steps()[o]; };
  const openBlock = () => { const e = opened(), at = beside(); return e && (at != null && e.blocks.includes(at) ? at : e.blocks[0]); };
  const [busy, setBusy] = createSignal(false);
  // Read out when stepping, where the focus stays on the same button.
  const [said, setSaid] = createSignal("");
  let seen = false;
  let live = true;
  onCleanup(() => { live = false; });
  let popEl: HTMLDivElement | undefined;
  let layerEl: HTMLDivElement | undefined;
  let listEl: HTMLUListElement | undefined;
  // Where the focus was when Alt+C showed the changes.
  let from: HTMLElement | null = null;
  const dots = new Map<number, HTMLButtonElement>();
  const button = () => props.slot?.querySelector("button");
  // The marks, the popover and the sheet are on `body`, outside the note.
  const inMarks = (el: Element | null) => !!popEl?.contains(el) || !!layerEl?.contains(el);
  const sheetEl = () => listEl?.closest<HTMLElement>(".marks-sheet");
  const inSheet = (el: Element | null) => !!sheetEl()?.contains(el);

  // The suggestions the member accepted here. Each comes back as a change made
  // since the note was last seen, which is no news to them.
  const accepted = new Set<string>();
  const unseen = (m: Mark) => !m.seen && !accepted.has(m.id);
  // "Undo N new" covers the changes that were unseen when the note opened or
  // landed since, not the older ones listed with them.
  const fresh = new Set<string>();
  const undoable = createMemo(() => {
    for (const m of props.page.marks) if (m.kind === "change" && unseen(m)) fresh.add(m.id);
    return props.page.marks.filter((m) => m.status === "applied" && fresh.has(m.id));
  });

  const markSeen = () => {
    if (seen && !props.page.unseen) return;
    seen = true;
    if (unseenNotes().has(props.pageId)) { const next = new Map(unseenNotes()); next.delete(props.pageId); setUnseen(next); }
    props.onSeen();
    // Up to the newest one shown: a change made since the last load is unseen.
    const at = props.page.marks.reduce((newest, m) => (Date.parse(m.at) > Date.parse(newest) ? m.at : newest), props.page.marks[0].at);
    void props.store.api.post(`/records/page/${props.pageId}/seen`, { at }).catch(() => { seen = false; });
  };
  // The server keeps one time up to which changes are seen, so an accepted
  // suggestion is reported once nothing else is unseen.
  createEffect(() => {
    if (props.page.unseen && props.page.marks.some((m) => accepted.has(m.id)) && !props.page.marks.some(unseen)) markSeen();
  });

  // Measured on the next frame after anything that moves the blocks.
  let frame = 0;
  const found = new WeakMap<MarkedBlock, Element>();
  const measureNow = () => setLayout(place(props.root, blocks(), texts(), found));
  const measure = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; measureNow(); });
  };
  onMount(() => {
    const scroll = () => measure();
    document.addEventListener("scroll", scroll, { capture: true, passive: true });
    window.addEventListener("resize", scroll);
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    resized?.observe(props.root);
    // The text has a minimum height, so in a short note blocks can grow and
    // move the ones below without resizing the text or the note.
    const watched = new Set<Element>();
    const watch = () => {
      for (const el of watched) if (!el.isConnected) { resized?.unobserve(el); watched.delete(el); }
      for (const el of textOf(props.root)?.children ?? []) if (!watched.has(el)) { resized?.observe(el); watched.add(el); }
      measure();
    };
    const mutated = new MutationObserver(watch);
    mutated.observe(props.root, { childList: true, subtree: true, characterData: true });
    watch();
    onCleanup(() => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", scroll, { capture: true });
      window.removeEventListener("resize", scroll);
      resized?.disconnect();
      mutated.disconnect();
      CSS_HIGHLIGHTS?.forEach((name) => globalThis.CSS?.highlights?.delete(name));
    });
  });
  // At once: the places are by block number, which now names other blocks.
  createEffect(on(blocks, measureNow, { defer: true }));
  // A note that becomes narrow has nowhere for marks, and one that becomes
  // wide has no use for the sheet.
  createEffect(on(layout, (now) => {
    if (now.clip && (now.wide ? sheet() : all() || open() != null)) hide();
  }, { defer: true }));

  // Each block with a mark is described by it. The rich editor sets the
  // attribute itself; the reading view's blocks are plain DOM. The source
  // view has a line per element, not a block, so it gets none.
  const uid = createUniqueId();
  const dotId = (block: number) => `mark-${uid}-${block}`;
  let described: Element[] = [];
  const describe = (list: Described[]) => {
    const text = props.root.querySelector(".ProseMirror, .cm-content, .prose");
    if (text?.matches(".ProseMirror")) { text.dispatchEvent(new CustomEvent(DESCRIBE_EVENT, { detail: list })); return; }
    for (const el of described) el.removeAttribute("aria-describedby");
    if (text?.matches(".cm-content")) list = [];
    described = list.map((d) => d.el);
    for (const { el, id } of list) el.setAttribute("aria-describedby", id);
  };
  const marked = () => (layout().wide ? layout().placed.filter((p) => shownMarks(p.block).length) : []);
  createEffect(() => describe(marked().map((p) => ({ el: p.el, id: dotId(p.block) }))));
  onCleanup(() => describe([]));
  // An open popover stays on its change when the list is fetched again.
  createEffect(on(steps, (list, prev) => {
    const o = open();
    if (o == null || !prev?.[o]) return;
    const i = list.findIndex((e) => e.mark.id === prev[o].mark.id);
    setOpen(i >= 0 ? i : null);
  }, { defer: true }));

  onMount(() => {
    const over = (e: PointerEvent) => {
      if (e.pointerType === "mouse") setHovered([...textOf(props.root)?.children ?? []].find((el) => el.contains(e.target as Node)) ?? null);
    };
    const leave = () => setHovered(null);
    props.root.addEventListener("pointerover", over);
    props.root.addEventListener("pointerleave", leave);
    onCleanup(() => {
      props.root.removeEventListener("pointerover", over);
      props.root.removeEventListener("pointerleave", leave);
    });
  });
  // The blocks shown in detail: the open change's, those of the change whose
  // row was tapped, and the one pointed at while the changes show.
  const detailed = (p: Placed) => !!opened()?.blocks.includes(p.block) || !!flash()?.includes(p.block)
    || (all() && hovered() === p.el && !!blocks()[p.block]?.marks.some((m) => m.kind === "change"));

  // Underlines of added words: CSS highlights, so the editors' documents
  // and DOM are never touched.
  createEffect(() => {
    const highlights = globalThis.CSS?.highlights;
    if (!highlights || typeof Highlight !== "function") return;
    const byHue = new Map<string, Range[]>();
    for (const p of layout().placed) {
      const b = blocks()[p.block];
      // An open suggestion doesn't give away the changes in its block.
      if (!b || !detailed(p) || (!all() && !flash()?.includes(p.block))) continue;
      const name = `mark-added-${b.marks[b.marks.length - 1].writer.kind === "workflow" ? "workflow" : b.marks[b.marks.length - 1].writer.kind === "mcp" ? "mcp" : "agent"}`;
      byHue.set(name, [...(byHue.get(name) ?? []), ...rangesOf(p.el, b.added)]);
    }
    for (const name of CSS_HIGHLIGHTS) {
      const ranges = byHue.get(name);
      if (ranges?.length) highlights.set(name, new Highlight(...ranges));
      else highlights.delete(name);
    }
  });

  const elementOf = (block: number) => layout().placed.find((p) => p.block === block)?.el
    ?? findBlock(textOf(props.root)?.children ?? [], texts(), blocks()[block]?.index ?? 0);
  // `focus`: opened from the keyboard, so the popover takes the focus.
  const openAt = (index: number, focus = false, block: number | null = null) => {
    const count = steps().length;
    if (!count) return;
    batch(() => { setBeside(block); setOpen((index + count) % count); });
    if (focus) popEl?.focus({ preventScroll: true });
    elementOf(openBlock()!)?.scrollIntoView({ block: "nearest" });
    // Unseen changes that don't show yet are not seen by opening a suggestion.
    if (all() || !props.page.marks.some((m) => m.kind === "change" && unseen(m))) markSeen();
  };
  const step = (by: 1 | -1, focus = false) => {
    openAt((open() ?? (by > 0 ? -1 : 0)) + by, focus);
    const entry = opened();
    if (entry) setSaid(`${suggestionWhat(entry.mark)}, ${open()! + 1} of ${steps().length}`);
  };
  const close = () => {
    const was = openBlock();
    setOpen(null);
    if (was != null) (dots.get(was) ?? button())?.focus();
  };
  const hide = () => {
    const at = document.activeElement;
    const back = inMarks(at) || inSheet(at) ? (from?.isConnected ? from : button()) : null;
    // A change that landed while the others showed was shown with them.
    if (props.texts && (all() || sheet())) markSeen();
    batch(() => { setOpen(null); setAll(false); setSheet(false); setSaid(""); });
    back?.focus();
  };

  // The Next and Previous shortcuts step through the marks while they are all shown or one is open.
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      if (inHiddenTab(props.root)) return;
      // The Comments shortcut belongs to the note with the focus, or the only note open.
      const at = document.activeElement;
      const mine = !at || at === document.body ? [...document.querySelectorAll(".marks-slot")].filter((slot) => !inHiddenTab(slot)).length === 1
        : props.root.contains(at) || !!props.slot?.contains(at) || inMarks(at) || inSheet(at);
      if (noteShortcut(e) === "comments" && mine) {
        e.preventDefault();
        void press(true, at instanceof HTMLElement && props.root.contains(at) ? at : null);
        return;
      }
      if (open() == null && !all()) return;
      if (e.key === "Escape" && open() != null) { e.preventDefault(); close(); return; }
      if (EDITABLE(e.target)) return;
      const asked = listShortcut(e);
      if (asked === "next") { e.preventDefault(); step(1, true); }
      else if (asked === "previous") { e.preventDefault(); step(-1, true); }
    };
    // A press outside the popover and the marks closes it.
    const outside = (e: PointerEvent) => {
      if (open() != null && !(e.target as Element | null)?.closest?.(".mark-pop, .marks-layer .mark-dot, .changes-btn")) setOpen(null);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside, true); });
  });

  // The changes button: every mark, with the first unseen one open, where
  // there is room; otherwise the sheet.
  const press = async (keyboard: boolean, focused: HTMLElement | null = null) => {
    if (all() || sheet()) { hide(); return; }
    if (!props.page.marks.length) return;
    from = focused;
    const show = layout().wide ? setAll : setSheet;
    show(true);
    // The focus stays with someone who types or moves on while the texts load.
    let focus = keyboard;
    if (!props.texts) {
      const used = () => { focus = false; };
      for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, used, true);
      try {
        await props.loadTexts();
      } catch (e) {
        if (!live) return;
        show(false);
        notice({ kind: "failed", text: (e as Error).message || FAILED });
        return;
      } finally {
        for (const type of ["keydown", "pointerdown"]) document.removeEventListener(type, used, true);
      }
      if (!live || !props.texts) return;
    }
    if (sheet()) {
      markSeen();
      if (focus) sheetEl()?.focus();
    } else if (all()) openAt(Math.max(0, steps().findIndex((e) => unseen(e.mark))), focus);
  };
  // Every change shows from the first one that lands, unless the member hid them.
  createEffect(on(() => !!props.watching && layout().wide && props.page.marks.some((m) => m.edit && m.kind === "change"), (now, before) => {
    if (!now || before || all()) return;
    setAll(true);
    if (!props.texts && props.page.marks.some((m) => m.kind === "change" && !m.edit)) void props.loadTexts().catch(() => {});
  }));
  // The reading view's text takes no focus of its own.
  const focusText = () => {
    const text = textOf(props.root) as HTMLElement | null;
    if (text && text.tabIndex < 0) text.tabIndex = -1;
    text?.focus({ preventScroll: true });
  };

  const decide = async (marks: Mark[], decision: "accept" | "skip" | "undo") => {
    if (busy() || !marks.length) return;
    const popover = inMarks(document.activeElement), listed = inSheet(document.activeElement);
    setBusy(true);
    // Where notes are end-to-end encrypted this app writes the note itself.
    const own = decision === "accept" ? marks.map((m) => ({ ...m, created_at: m.at }) as unknown as AiAction) : [];
    let decided: Decided = { now: [], done: 0, answered: false, error: null };
    try {
      if (own.length && await props.store.sealsNoteOf(own[0])) {
        for (const action of own) {
          decided.now.push(await props.store.ai.accept(action));
          accepted.add(action.id);
          decided.answered = true;
          decided.done++;
        }
      } else {
        // Words the member wrote after a line stay in the agent's version of it.
        for (const m of decision === "accept" ? marks : []) {
          const fit = m.edit ? fitOf(m, props.body) : null;
          if (fit?.kind === "written") await props.store.api.patch(`/ai/actions/${m.id}`, { arguments: fit.arguments });
        }
        decided = await decideChanges(props.store, marks.map((m) => m.id), decision, (id) => { if (decision === "accept") accepted.add(id); });
      }
    } catch (e) {
      decided.error = (e as Error).message || FAILED;
    }
    const { answered, done } = decided;
    tellDecided(decided, marks.length, decision === "accept" ? suggestionActions(marks[0]).accepted : decision === "skip" ? suggestionActions(marks[0]).skipped : undefined);
    if (answered) void props.store.sync();
    if (!live) return;
    setBusy(false);
    if (!answered) return;
    // The pressed button goes with its change.
    const last = decision !== "accept" && done >= props.page.marks.length;
    setOpen(null);
    if (last && (popover || listed)) focusText();
    else if (popover) button()?.focus();
    else if (listed) sheetEl()?.focus();
    props.onChanged();
  };
  // A change with the applied changes that use what it made, newest first.
  const withDependents = (mark: Mark) => {
    const out = [mark];
    for (let i = 0; i < out.length; i++)
      for (const m of props.page.marks) if (m.status === "applied" && m.depends_on.includes(out[i].id) && !out.includes(m)) out.push(m);
    return out.reverse();
  };
  // New text an agent asked in place would add: shown as a draft to insert.
  const drafted = (mark: Mark) => (mark.tool === INSERT_AFTER && mark.status === "proposed" && typeof mark.arguments.text === "string" ? mark.arguments.text.trim() : null) || null;

  // The popover beside its mark. It keeps that place: the anchored AI cards
  // step past it (ai_anchored.tsx layout), so the two never push each other.
  const popAt = () => {
    const block = openBlock();
    if (block == null) return null;
    const spot = layout().placed.find((p) => p.block === block);
    const h = popEl?.offsetHeight || 120;
    // A block the note shows differently, such as a table, has no place found.
    if (!spot) { const clip = layout().clip; return clip && { x: Math.round(clip.right - POP_WIDTH - POP_GAP), y: Math.round(Math.max(8, clip.top) + POP_GAP), width: POP_WIDTH }; }
    const { right, bottom } = safeEdges();
    let x = spot.x + POP_GAP, y = spot.y - 18;
    let width = Math.min(POP_WIDTH, Math.floor(innerWidth - 8 - right - x));
    // No room in the margin: under the block, so the block stays readable.
    if (width < POP_MIN) { width = POP_WIDTH; x = Math.max(8, spot.x + 12 - POP_WIDTH); y = spot.rect.bottom + 6; }
    return { x: Math.round(x), y: Math.round(Math.min(Math.max(8, y), innerHeight - h - 8 - bottom)), width };
  };

  // What the change's first block said before it; none for a block it added.
  const earlier = (e: Entry) => (e.mark.kind === "change" ? blocks()[e.blocks[0]]?.was.get(e.mark) : undefined) || null;
  const editedSince = (m: Mark) => !!m.edit && m.kind === "change" && !stands(m, body());
  // The line a waiting change would leave, with the member's words since.
  const proposes = (m: Mark) => {
    const fit = m.edit && waits(m) ? fitOf(m, body()) : null;
    return suggestionWhat(fit?.kind === "written" ? { ...m, arguments: fit.arguments } : m);
  };

  const where = (e: Entry) => {
    // A suggestion is about what it would write, not the block it sits by.
    const text = (e.mark.kind === "suggestion" ? proposedText(e.mark) : blocks()[e.blocks[0]]?.text) ?? "";
    return text.length > 48 ? `${text.slice(0, 47)}…` : text;
  };
  const showBlocks = (list: number[]) => {
    // Before the sheet goes, since the changes have blocks only while shown.
    setFlash(list);
    hide();
    elementOf(list[0])?.scrollIntoView({ block: "center", behavior: motionOff() ? "auto" : "smooth" });
    setTimeout(() => setFlash(null), FLASH_MS);
  };

  const label = (marks: Mark[]) => {
    const last = marks[marks.length - 1];
    const more = marks.length > 1 ? `, and ${marks.length - 1} more` : "";
    return `${writerName(last)}: ${markSummary(last)}${more}`;
  };
  // The time, after the day when that isn't today.
  const when = (at: string) => {
    const tz = props.store.pref("timezone") || undefined;
    const day = dayOf(new Date(at), tz), today = dayOf(new Date(), tz);
    const time = fmtTime(at, props.store.timeFormat, tz);
    return day === today ? time : `${dayLabel(day, today)}, ${time}`;
  };

  const counted = () => {
    if (!props.page.unseen) return "Changes";
    const changes = props.page.marks.filter((m) => m.kind === "change" && unseen(m)).length;
    const suggestions = props.page.marks.filter(waits).length;
    return [
      changes && `${changes} unseen ${changes === 1 ? "change" : "changes"}`,
      suggestions && `${suggestions} ${suggestions === 1 ? "suggestion" : "suggestions"}`
    ].filter(Boolean).join(", ") || "Changes";
  };
  return (
    <>
      <Show when={props.page.marks.length > 0 && props.slot}>{(slot) => (
        <Portal mount={slot()}>
          <IconButton size="sm" class="changes-btn" label={counted()}
            title={withKeys(counted(), "comments")} pressed={all() || sheet()} onClick={(e) => void press(e.detail === 0)}>
            <History size={16} />
            <Show when={props.page.unseen}><span class="changes-dot" aria-hidden="true" /></Show>
          </IconButton>
        </Portal>
      )}</Show>
      <Portal><span class="sr-only" aria-live="polite">{said()}</span></Portal>
      <Show when={layout().clip}>{(clip) => (
        <Portal>
          <div class="marks-layer" ref={(el) => (layerEl = el)} style={{ "clip-path": `inset(${Math.max(0, clip().top)}px ${Math.max(0, innerWidth - clip().right)}px ${Math.max(0, innerHeight - clip().bottom)}px ${Math.max(0, clip().left)}px)` }}>
            <For each={layout().placed}>{(p) => (
              <Show when={detailed(p) && blocks()[p.block]}>{(b) => (
                <MarkTint box={{ left: p.rect.left - 6, top: p.rect.top - 2, width: p.rect.width + 12, height: p.rect.height + 4 }}
                  hue={markHue(b().marks[b().marks.length - 1].writer.kind)} flash={!!flash()?.includes(p.block)} />
              )}</Show>
            )}</For>
            <For each={marked()}>{(p) => {
              const marks = createMemo(() => shownMarks(p.block));
              return (
                <Show when={marks().length}>
                  <MarkDot x={p.x} y={p.y} hue={markHue(marks()[marks().length - 1].writer.kind)} kind={marks().every((m) => m.kind === "suggestion") ? "suggestion" : "change"}
                    label={label(marks())} open={openBlock() === p.block}
                    id={dotId(p.block)} ref={(el) => { dots.set(p.block, el); onCleanup(() => { if (dots.get(p.block) === el) dots.delete(p.block); }); }}
                    data-seen={marks().some(unseen) ? undefined : ""}
                    onPointerEnter={() => setHovered(p.el)} onPointerLeave={() => setHovered(null)}
                    onClick={(e) => openAt(steps().findIndex((s) => s.blocks.includes(p.block)), e.detail === 0, p.block)} />
                </Show>
              );
            }}</For>
          </div>
        </Portal>
      )}</Show>
      <Show when={layout().wide && opened()}>{(entry) => {
        const pos = () => popAt();
        return (
          <Portal>
            <div class="mark-pop" role="dialog" tabindex={-1} aria-label={`Change by ${writerName(entry().mark)}`} data-ai-ui ref={(el) => (popEl = el)}
              style={{ transform: pos() ? `translate(${pos()!.x}px, ${pos()!.y}px)` : "translate(-9999px, 0)", width: `${pos()?.width ?? POP_WIDTH}px`, "--mark-hue": markHue(entry().mark.writer.kind) }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
              <div class="mark-pop-head">
                <span class="mark-pop-dot" data-kind={entry().mark.kind} aria-hidden="true" />
                <strong>{writerName(entry().mark)}</strong>
                <span class="mark-pop-time">{when(entry().mark.at)}</span>
              </div>
              <Show when={suggestionReason(entry().mark)}>{(reason) => <p class="mark-pop-why">{reason()}</p>}</Show>
              <Show when={drafted(entry().mark)} fallback={<>
                <Show when={!entry().mark.edit || entry().mark.kind !== "change" || !earlier(entry())}><p class="mark-pop-what">{proposes(entry().mark)}</p></Show>
                <Show when={earlier(entry())}>{(was) => <p class="mark-pop-what"><del>{was()}</del></p>}</Show>
              </>}>
                {(text) => (
                  <DraftCard class="mark-pop-draft" title={text().split("\n")[0]} preview={text().split("\n").slice(1).join(" ").trim() || undefined}
                    keepLabel={suggestionActions(entry().mark).accept} disabled={busy()}
                    onKeep={() => void decide([entry().mark], "accept")} onDiscard={() => void decide([entry().mark], "skip")} />
                )}
              </Show>
              <Show when={!drafted(entry().mark) || steps().length > 1}><div class="mark-pop-foot">
                <Show when={!drafted(entry().mark)}>
                <Show when={entry().mark.kind === "change"} fallback={<>
                  <Button size="sm" disabled={busy()} onClick={() => void decide([entry().mark], "accept")}>{suggestionActions(entry().mark).accept}</Button>
                  <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void decide([entry().mark], "skip")}>{suggestionActions(entry().mark).skip}</Button>
                </>}>
                  <Show when={!editedSince(entry().mark)} fallback={<span class="mark-pop-since">You edited this since</span>}>
                    <Button size="sm" variant="outline" disabled={busy() || entry().mark.status !== "applied"} onClick={() => void decide(withDependents(entry().mark), "undo")}>Undo</Button>
                  </Show>
                </Show>
                </Show>
                <Show when={steps().length > 1}>
                  <span class="mark-pop-nav">
                    <span class="mark-pop-count">{open()! + 1} of {steps().length}</span>
                    <IconButton size="sm" label="Previous change" title={`Previous change (K)`} onClick={() => step(-1)}><ChevronLeft size={16} /></IconButton>
                    <IconButton size="sm" label="Next change" title={`Next change (J)`} onClick={() => step(1)}><ChevronRight size={16} /></IconButton>
                  </span>
                </Show>
              </div></Show>
            </div>
          </Portal>
        );
      }}</Show>
      <Sheet open={sheet() && props.texts} onClose={hide} title="Changes" class="marks-sheet"
        actions={<Show when={undoable().length > 1}><Button size="sm" variant="outline" disabled={busy()} onClick={() => void decide([...undoable()].reverse(), "undo")}>{`Undo ${undoable().length} new`}</Button></Show>}>
        <ul class="marks-list" ref={(el) => (listEl = el)}>
          <For each={entries()}>{(e) => (
            <li class="marks-item">
              <button type="button" class="marks-row" onClick={() => showBlocks(e.blocks)}>
                <span class="mark-pop-dot" data-kind={e.mark.kind} style={{ "--mark-hue": markHue(e.mark.writer.kind) }} aria-hidden="true" />
                <span class="marks-row-text">
                  <span><strong>{writerName(e.mark)}</strong> {suggestionReason(e.mark) ?? markSummary(e.mark)}</span>
                  <span class="marks-row-where">{where(e)}</span>
                  <Show when={earlier(e)}>{(was) => <del class="marks-row-was">{was()}</del>}</Show>
                </span>
              </button>
              {/* A phone has no margin, so each one is decided here. */}
              <Show when={e.mark.status === "applied" && editedSince(e.mark)}><span class="mark-pop-since">You edited this since</span></Show>
              <Show when={e.mark.status === "applied" && !editedSince(e.mark)}>
                <Button size="sm" variant="ghost" aria-label={`Undo: ${markSummary(e.mark)}`} disabled={busy()} onClick={() => void decide(withDependents(e.mark), "undo")}>Undo</Button>
              </Show>
              <Show when={waits(e.mark)}>
                <div class="marks-row-actions">
                  <Button size="sm" variant="outline" disabled={busy()} onClick={() => void decide([e.mark], "accept")}>{suggestionActions(e.mark).accept}</Button>
                  <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void decide([e.mark], "skip")}>{suggestionActions(e.mark).skip}</Button>
                </div>
              </Show>
            </li>
          )}</For>
        </ul>
      </Sheet>
    </>
  );
}

const CSS_HIGHLIGHTS = ["mark-added-agent", "mark-added-workflow", "mark-added-mcp"];

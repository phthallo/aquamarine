import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { ChevronLeft, ChevronRight, History } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import { Button } from "~/ui/button";
import { Sheet } from "~/ui/sheet";
import type { Store } from "../store";
import { notice } from "../notify";
import { fmtTime } from "../format";
import { keyLabel } from "./palette";
import { motionOff } from "../eink";
import { setUnseen, unseen as unseenNotes } from "./page_tree";
import { DraftCard } from "~/ui/draft-card";
import { MarkDot, MarkTint } from "~/ui/mark-dot";
import { DESCRIBE_EVENT, findBlock, INSERT_AFTER, MARGIN, type Described, markBlocks, markHue, markPlace, markSummary, proposedText, rangesOf, suggestionActions, suggestionReason, suggestionWhat, writerName, type Mark, type MarkedBlock, type MarksPage } from "../editor/marks";
import "../styles/marks.css";

// Change marks (G9) and the changes button (G10) on a note. At rest each
// block with changes has one mark in the right margin; nothing shows in the
// text. Hovering or focusing a block tints it and underlines the words its
// changes added. A mark opens a popover with Undo and "1 of N", and stands
// to the right of a proposal's dot on the same line. Where the
// right margin is under MARGIN px (tiles, phones, narrow windows) there are
// no marks: the changes button opens a sheet listing the changes instead.
// The anchored AI cards (ai_anchored.tsx) step down past an open popover
// and end their lines at a block's mark.

const POP_GAP = 12;
const POP_WIDTH = 248;
const FLASH_MS = 1200;
const SETTLE_MS = 400;

interface Entry { block: number; mark: Mark }
interface Placed { block: number; el: Element; rect: DOMRect; x: number; y: number }

const EDITABLE = (el: EventTarget | null) => el instanceof HTMLElement && !!el.closest("input, textarea, select, [contenteditable='true'], .cm-content");

// Where each block's mark goes, and whether there is room for marks at all.
function place(root: HTMLElement, blocks: MarkedBlock[]): { wide: boolean; placed: Placed[]; clip: DOMRect | null } {
  const text = root.querySelector(".ProseMirror, .cm-content, .prose");
  if (!text) return { wide: false, placed: [], clip: null };
  const column = text.getBoundingClientRect();
  const pane = (root.closest(".leaf-body, .pane, main") ?? root).getBoundingClientRect();
  if (pane.right - column.right < MARGIN) return { wide: false, placed: [], clip: pane };
  const children = [...text.children];
  const placed: Placed[] = [];
  // Where the AI's proposals (note_suggestions.tsx) have their dots.
  const proposals = [...root.querySelectorAll(".sg-dots .mark-dot")].map((dot) => { const at = dot.getBoundingClientRect(); return at.top + at.height / 2; });
  blocks.forEach((b, block) => {
    const el = findBlock(children, b.text);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.height) return;
    const at = markPlace(rect.top + Math.min(rect.height / 2, 12), proposals, pane.right - column.right);
    placed.push({ block, el, rect, x: column.right + at.x, y: at.y });
  });
  return { wide: true, placed, clip: pane };
}

export default function NoteMarks(props: {
  store: Store;
  pageId: string;
  page: MarksPage;
  body: string;
  root: HTMLElement;
  slot: HTMLElement | undefined;
  onSeen: () => void;
  onChanged: (decided: string[]) => void;
}) {
  // The body as typed, read again once typing pauses: each read diffs every
  // change's blocks.
  const [body, setBody] = createSignal(props.body);
  createEffect(on(() => props.body, (next) => {
    const timer = setTimeout(() => setBody(next), SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  }, { defer: true }));
  const blocks = createMemo(() => markBlocks(body(), props.page.marks));
  const entries = createMemo<Entry[]>(() => blocks().flatMap((b, block) => b.marks.map((mark) => ({ block, mark }))));
  const [layout, setLayout] = createSignal<ReturnType<typeof place>>({ wide: false, placed: [], clip: null });
  const [hovered, setHovered] = createSignal<number | null>(null);
  const [open, setOpen] = createSignal<number | null>(null);
  const [all, setAll] = createSignal(false);
  const [sheet, setSheet] = createSignal(false);
  const [flash, setFlash] = createSignal<ReadonlySet<number>>(new Set());
  const [busy, setBusy] = createSignal(false);
  let seen = false;
  let popEl: HTMLDivElement | undefined;
  const dots = new Map<number, HTMLButtonElement>();

  const markSeen = () => {
    if (seen) return;
    seen = true;
    if (unseenNotes().has(props.pageId)) { const next = new Map(unseenNotes()); next.delete(props.pageId); setUnseen(next); }
    props.onSeen();
    void props.store.api.post(`/records/page/${props.pageId}/seen`, {}).catch(() => { seen = false; });
  };

  // Measured on the next frame after anything that moves the blocks.
  let frame = 0;
  const measure = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; setLayout(place(props.root, blocks())); });
  };
  onMount(() => {
    const scroll = () => measure();
    document.addEventListener("scroll", scroll, { capture: true, passive: true });
    window.addEventListener("resize", scroll);
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    resized?.observe(props.root);
    const mutated = new MutationObserver(measure);
    mutated.observe(props.root, { childList: true, subtree: true, characterData: true });
    measure();
    onCleanup(() => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", scroll, { capture: true });
      window.removeEventListener("resize", scroll);
      resized?.disconnect();
      mutated.disconnect();
      CSS_HIGHLIGHTS?.forEach((name) => globalThis.CSS?.highlights?.delete(name));
    });
  });
  createEffect(on(blocks, measure, { defer: true }));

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
  createEffect(() => describe(layout().wide ? layout().placed.map((p) => ({ el: p.el, id: dotId(p.block) })) : []));
  onCleanup(() => describe([]));
  // An open popover stays on its change when the list is fetched again.
  createEffect(on(entries, (list, prev) => {
    const o = open();
    if (o == null || !prev?.[o]) return;
    const i = list.findIndex((e) => e.mark.id === prev[o].mark.id);
    setOpen(i >= 0 ? i : null);
  }, { defer: true }));

  // A change that lands while the note is open and on screen flashes once.
  createEffect(on(() => props.page.marks.map((m) => m.id), (ids, prev) => {
    if (!prev || motionOff()) return;
    const fresh = new Set(ids.filter((id) => !prev.includes(id)));
    const landed = new Set(entries().filter((e) => fresh.has(e.mark.id)).map((e) => e.block));
    if (!landed.size) return;
    setFlash(landed);
    setTimeout(() => setFlash(new Set<number>()), FLASH_MS);
  }));

  // Hover or focus in a block shows its inline detail.
  const blockAt = (target: Node | null) => {
    const placed = layout().placed;
    for (const p of placed) if (target && p.el.contains(target)) return p.block;
    return null;
  };
  onMount(() => {
    const over = (e: PointerEvent) => { if (e.pointerType === "mouse") setHovered(blockAt(e.target as Node)); };
    const leave = () => setHovered(null);
    const selection = () => {
      const at = document.getSelection()?.anchorNode ?? null;
      if (at && props.root.contains(at)) setHovered(blockAt(at));
    };
    props.root.addEventListener("pointerover", over);
    props.root.addEventListener("pointerleave", leave);
    document.addEventListener("selectionchange", selection);
    onCleanup(() => {
      props.root.removeEventListener("pointerover", over);
      props.root.removeEventListener("pointerleave", leave);
      document.removeEventListener("selectionchange", selection);
    });
  });

  // Underlines of added words: CSS highlights, so the editors' documents
  // and DOM are never touched.
  createEffect(() => {
    const highlights = globalThis.CSS?.highlights;
    if (!highlights || typeof Highlight !== "function") return;
    const show = new Set<number>();
    if (all()) blocks().forEach((_, i) => show.add(i));
    const h = hovered(), o = open();
    if (h != null) show.add(h);
    if (o != null && entries()[o]) show.add(entries()[o].block);
    const byHue = new Map<string, Range[]>();
    for (const p of layout().placed) {
      if (!show.has(p.block)) continue;
      const b = blocks()[p.block];
      const name = `mark-added-${b.marks[b.marks.length - 1].writer.kind === "workflow" ? "workflow" : b.marks[b.marks.length - 1].writer.kind === "mcp" ? "mcp" : "agent"}`;
      byHue.set(name, [...(byHue.get(name) ?? []), ...rangesOf(p.el, b.added)]);
    }
    for (const name of CSS_HIGHLIGHTS) {
      const ranges = byHue.get(name);
      if (ranges?.length) highlights.set(name, new Highlight(...ranges));
      else highlights.delete(name);
    }
  });

  const openAt = (index: number) => {
    if (!entries().length) return;
    const i = (index + entries().length) % entries().length;
    setOpen(i);
    markSeen();
  };
  const close = () => {
    const was = open();
    setOpen(null);
    if (was != null) dots.get(entries()[was]?.block ?? -1)?.focus();
  };

  // J and K step through the marks while they are all shown or one is open.
  onMount(() => {
    const key = (e: KeyboardEvent) => {
      // Alt+C belongs to the note with the focus, or the only note open.
      const at = document.activeElement;
      const mine = !at || at === document.body ? document.querySelectorAll(".marks-slot").length === 1 : props.root.contains(at) || !!props.slot?.contains(at);
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyC" && mine) { e.preventDefault(); press(); return; }
      if (open() == null && !all()) return;
      if (e.key === "Escape" && open() != null) { e.preventDefault(); close(); return; }
      if (EDITABLE(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "j" || e.key === "J") { e.preventDefault(); openAt((open() ?? -1) + 1); }
      else if (e.key === "k" || e.key === "K") { e.preventDefault(); openAt((open() ?? 0) - 1); }
    };
    // A press outside the popover and the marks closes it.
    const outside = (e: PointerEvent) => {
      if (open() != null && !(e.target as Element | null)?.closest?.(".mark-pop, .marks-layer .mark-dot, .changes-btn")) setOpen(null);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside, true); });
  });

  // The changes button: every block's detail at once where there is room,
  // otherwise the sheet.
  const press = () => {
    if (!props.page.marks.length) return;
    markSeen();
    if (layout().wide) {
      const on = !all();
      setAll(on);
      if (on) openAt(0); else setOpen(null);
    } else setSheet(!sheet());
  };

  const decide = async (marks: Mark[], decision: "accept" | "skip" | "undo") => {
    if (busy() || !marks.length) return;
    setBusy(true);
    try {
      const r = await props.store.api.post<{ results: { id: string; status: number; error?: string }[] }>("/ai/actions/batch", {
        ids: marks.map((m) => m.id), decision, together: decision === "undo"
      });
      const failed = r.results.find((x) => x.status >= 400);
      if (failed) notice({ kind: "failed", text: failed.error || "That didn't work. Try again." });
      else notice({ text: decision === "undo" ? (marks.length === 1 ? "Undone" : `Undid ${marks.length} changes`) : decision === "accept" ? suggestionActions(marks[0]).accepted : suggestionActions(marks[0]).skipped });
      setOpen(null);
      props.onChanged(marks.map((m) => m.id));
      void props.store.sync();
    } catch (e) {
      notice({ kind: "failed", text: (e as Error).message || "That didn't work. Try again." });
    } finally {
      setBusy(false);
    }
  };
  // A change with the applied changes that use what it made, newest first.
  const withDependents = (mark: Mark) => {
    const out = [mark];
    for (let i = 0; i < out.length; i++)
      for (const e of entries()) if (e.mark.status === "applied" && e.mark.depends_on.includes(out[i].id) && !out.includes(e.mark)) out.push(e.mark);
    return out.reverse();
  };
  const undoable = () => props.page.marks.filter((m) => m.status === "applied");
  // New text an agent asked in place would add: shown as a draft to insert.
  const drafted = (mark: Mark) => (mark.tool === INSERT_AFTER && mark.status === "proposed" && typeof mark.arguments.text === "string" ? mark.arguments.text.trim() : null) || null;

  // The popover beside its mark. It keeps that place: the anchored AI cards
  // step past it (ai_anchored.tsx layout), so the two never push each other.
  const popAt = () => {
    const o = open();
    const entry = o == null ? null : entries()[o];
    const spot = entry && layout().placed.find((p) => p.block === entry.block);
    if (!spot) return null;
    const h = popEl?.offsetHeight || 120;
    let x = spot.x + POP_GAP, y = spot.y - 18;
    // No room in the margin: under the block, so the block stays readable.
    if (x + POP_WIDTH > innerWidth - 8) { x = Math.max(8, spot.x + 12 - POP_WIDTH); y = spot.rect.bottom + 6; }
    return { x: Math.round(x), y: Math.round(Math.min(Math.max(8, y), innerHeight - h - 8)) };
  };

  const where = (e: Entry) => {
    // A suggestion is about what it would write, not the block it sits by.
    const text = (e.mark.kind === "suggestion" ? proposedText(e.mark) : blocks()[e.block]?.text) ?? "";
    return text.length > 48 ? `${text.slice(0, 47)}…` : text;
  };
  const showBlock = (block: number) => {
    setSheet(false);
    const p = layout().placed.find((x) => x.block === block);
    const el = p?.el ?? findBlock(props.root.querySelector(".ProseMirror, .cm-content, .prose")?.children ?? [], blocks()[block]?.text ?? "");
    el?.scrollIntoView({ block: "center", behavior: motionOff() ? "auto" : "smooth" });
    setFlash(new Set([block]));
    setTimeout(() => setFlash(new Set<number>()), FLASH_MS);
  };

  const label = (b: MarkedBlock) => {
    const last = b.marks[b.marks.length - 1];
    const more = b.marks.length > 1 ? `, and ${b.marks.length - 1} more` : "";
    return `${writerName(last)}: ${markSummary(last)}${more}`;
  };
  const tz = () => props.store.pref("timezone") || undefined;
  const timeFormat = () => props.store.timeFormat;

  const unseen = () => props.page.unseen;
  // A narrow note has no margin for a waiting suggestion's ring, so the
  // button stays while one waits; otherwise the sheet is the only way to it.
  const waitingHere = () => !layout().wide && props.page.marks.some((m) => m.kind === "suggestion" && m.status === "proposed");
  return (
    <>
      <Show when={(unseen() > 0 || waitingHere() || all() || sheet() || open() != null) && props.slot}>{(slot) => (
        <Portal mount={slot()}>
          <IconButton size="sm" class="changes-btn" label={unseen() ? `${unseen()} unseen ${unseen() === 1 ? "change" : "changes"}` : "Changes"}
            title={`Changes (${keyLabel("Alt+C")})`} pressed={all() || sheet()} onClick={press}>
            <History size={14} />
            <Show when={unseen()}><span class="changes-count" aria-hidden="true">{unseen()}</span></Show>
          </IconButton>
        </Portal>
      )}</Show>
      <Show when={layout().wide && layout().clip}>{(clip) => (
        <Portal>
          <div class="marks-layer" style={{ "clip-path": `inset(${Math.max(0, clip().top)}px ${Math.max(0, innerWidth - clip().right)}px ${Math.max(0, innerHeight - clip().bottom)}px ${Math.max(0, clip().left)}px)` }}>
            <For each={layout().placed}>{(p) => {
              const b = () => blocks()[p.block];
              const hue = () => markHue(b().marks[b().marks.length - 1].writer.kind);
              const tinted = () => hovered() === p.block || flash().has(p.block) || (open() != null && entries()[open()!]?.block === p.block);
              return (
                <>
                  <Show when={tinted()}>
                    <MarkTint box={{ left: p.rect.left - 6, top: p.rect.top - 2, width: p.rect.width + 12, height: p.rect.height + 4 }} hue={hue()} flash={flash().has(p.block)} />
                  </Show>
                  <MarkDot x={p.x} y={p.y} hue={hue()} kind={b().marks.every((m) => m.kind === "suggestion") ? "suggestion" : "change"}
                    label={label(b())} open={open() != null && entries()[open()!]?.block === p.block}
                    id={dotId(p.block)} ref={(el) => dots.set(p.block, el)} data-seen={b().marks.every((m) => m.seen) ? "" : undefined}
                    onPointerEnter={() => setHovered(p.block)} onPointerLeave={() => setHovered(null)}
                    onClick={() => openAt(entries().findIndex((e) => e.block === p.block))} />
                </>
              );
            }}</For>
          </div>
        </Portal>
      )}</Show>
      <Show when={layout().wide && open() != null && entries()[open()!]}>{(entry) => {
        const pos = () => popAt();
        return (
          <Portal>
            <div class="mark-pop" role="dialog" aria-label={`Change by ${writerName(entry().mark)}`} data-ai-ui ref={(el) => (popEl = el)}
              style={{ transform: pos() ? `translate(${pos()!.x}px, ${pos()!.y}px)` : "translate(-9999px, 0)", "--mark-hue": markHue(entry().mark.writer.kind) }}
              onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
              <div class="mark-pop-head">
                <span class="mark-pop-dot" data-kind={entry().mark.kind} aria-hidden="true" />
                <strong>{writerName(entry().mark)}</strong>
                <span class="mark-pop-time">{fmtTime(entry().mark.at, timeFormat(), tz())}</span>
              </div>
              <Show when={suggestionReason(entry().mark)}>{(reason) => <p class="mark-pop-why">{reason()}</p>}</Show>
              <Show when={drafted(entry().mark)} fallback={<p class="mark-pop-what">{suggestionWhat(entry().mark)}</p>}>
                {(text) => (
                  <DraftCard class="mark-pop-draft" title={text().split("\n")[0]} preview={text().split("\n").slice(1).join(" ").trim() || undefined}
                    keepLabel={suggestionActions(entry().mark).accept} disabled={busy()}
                    onKeep={() => void decide([entry().mark], "accept")} onDiscard={() => void decide([entry().mark], "skip")} />
                )}
              </Show>
              <div class="mark-pop-foot">
                <Show when={!drafted(entry().mark)}>
                <Show when={entry().mark.kind === "change"} fallback={<>
                  <Button size="sm" variant="outline" disabled={busy()} onClick={() => void decide([entry().mark], "accept")}>{suggestionActions(entry().mark).accept}</Button>
                  <Button size="sm" variant="ghost" disabled={busy()} onClick={() => void decide([entry().mark], "skip")}>{suggestionActions(entry().mark).skip}</Button>
                </>}>
                  <Button size="sm" variant="outline" disabled={busy() || entry().mark.status !== "applied"} onClick={() => void decide(withDependents(entry().mark), "undo")}>Undo</Button>
                </Show>
                </Show>
                <span class="mark-pop-nav">
                  <span class="mark-pop-count">{open()! + 1} of {entries().length}</span>
                  <Show when={entries().length > 1}>
                    <IconButton size="sm" label="Previous change" title={`Previous change (K)`} onClick={() => openAt(open()! - 1)}><ChevronLeft size={14} /></IconButton>
                    <IconButton size="sm" label="Next change" title={`Next change (J)`} onClick={() => openAt(open()! + 1)}><ChevronRight size={14} /></IconButton>
                  </Show>
                </span>
              </div>
            </div>
          </Portal>
        );
      }}</Show>
      <Sheet open={sheet()} onClose={() => setSheet(false)} title={`${entries().length} ${entries().length === 1 ? "change" : "changes"}`} class="marks-sheet"
        actions={<Show when={undoable().length}><Button size="sm" variant="outline" disabled={busy()} onClick={() => void decide([...undoable()].reverse(), "undo")}>Undo all</Button></Show>}>
        <ul class="marks-list">
          <For each={entries()}>{(e) => (
            <li>
              <button type="button" class="marks-row" onClick={() => showBlock(e.block)}>
                <span class="mark-pop-dot" data-kind={e.mark.kind} style={{ "--mark-hue": markHue(e.mark.writer.kind) }} aria-hidden="true" />
                <span class="marks-row-text">
                  <span><strong>{writerName(e.mark)}</strong> {suggestionReason(e.mark) ?? markSummary(e.mark)}</span>
                  <span class="marks-row-where">{where(e)}</span>
                </span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
              {/* A phone has no margin, so a suggestion is decided here. */}
              <Show when={e.mark.kind === "suggestion" && e.mark.status === "proposed"}>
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

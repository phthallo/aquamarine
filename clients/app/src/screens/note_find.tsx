import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Sheet } from "~/ui/sheet";
import { COARSE, TOUCH_PHONE, useMedia } from "~/ui/responsive";
import type { Finder, FindStatus, Replaced } from "../editor/find";
import { readFinder } from "../editor/find_read";
import { keepFocus } from "../keep_focus";
import { notice, Partly } from "../notify";
import "../styles/note_find.css";

const GAP = 8;
const NONE: FindStatus = { count: 0, now: 0, fixed: false };

const quoted = (text: string) => `“${text.length > 30 ? `${text.slice(0, 29).trimEnd()}…` : text}”`;

export function replacedText(find: string, by: string, { replaced, links, others }: Pick<Replaced, "replaced" | "links" | "others">) {
  const left = links + others;
  const done = !replaced ? "Nothing was replaced" : by ? `Replaced ${replaced} ${quoted(find)} with ${quoted(by)}` : `Removed ${replaced} ${quoted(find)}`;
  if (!left) return done;
  const what = others ? `${left}` : left === 1 ? "1 link" : `${left} links`;
  return `${done}. ${what} ${left === 1 ? "was" : "were"} left.`;
}

// Find and replace for the note under `head`: a card over the note's top
// right corner, a sheet above the keyboard on a phone. `opened` goes up each
// time Find is asked for. The note's text is searched through `finder`, or
// as read at `prose`.
export function NoteFind(props: { finder: Finder | null; prose: HTMLElement | null; head: HTMLElement; opened: number; onClose: () => void }) {
  const phone = useMedia(TOUCH_PHONE);
  const coarse = useMedia(COARSE);
  const [text, setText] = createSignal("");
  const [by, setBy] = createSignal("");
  const [matchCase, setMatchCase] = createSignal(false);
  const [status, setStatus] = createSignal(NONE);
  let field: HTMLInputElement | undefined;
  let slot: HTMLDivElement | undefined;
  let card: HTMLElement | undefined;

  const scroller = () => {
    let el = props.head.parentElement;
    while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    return el ?? document.documentElement;
  };
  const visibleTop = () => Math.max(0, scroller().getBoundingClientRect().top);

  const finder = createMemo(() => {
    if (props.finder) return props.finder;
    if (!props.prose) return null;
    const read = readFinder(props.prose, visibleTop);
    onCleanup(() => read.stop?.());
    return read;
  });
  createEffect(on(finder, (f) => {
    setStatus(NONE);
    if (!f) return;
    f.watch((s, loaded) => {
      setStatus(s);
      if (loaded && card?.contains(document.activeElement)) revealSoon();
    });
    onCleanup(() => f.search(null));
  }));
  // Letters typed quickly are searched for together: a first "e" can have
  // thousands of matches to mark.
  const [searched, setSearched] = createSignal(false);
  let pending: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on([finder, text, matchCase], ([f, t, c], before) => {
    clearTimeout(timer);
    if (!t) setStatus(NONE);
    pending = () => {
      clearTimeout(timer);
      pending = undefined;
      f?.search(t ? { text: t, matchCase: c } : null);
      setSearched(!!t);
      revealSoon();
    };
    if (t && before?.[0] === f && before?.[2] === c) timer = setTimeout(pending, 100);
    else pending();
  }));
  onCleanup(() => clearTimeout(timer));
  // Asked for again with other words selected: finds those.
  createEffect(on(() => props.opened, () => {
    const selected = finder()?.selected() ?? "";
    if (selected.trim() && selected.length <= 200 && !/[\n\uFFFC]/.test(selected)) setText(selected);
    requestAnimationFrame(() => {
      field?.focus({ preventScroll: true });
      field?.select();
    });
  }));

  // Room under the title, for a match in the first lines that can't be
  // scrolled down from under the card.
  let room = 0;
  function setRoom(px: number) {
    room = px;
    props.head.style.paddingBottom = px ? `${px}px` : "";
  }
  let frame = 0;
  function revealSoon() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reveal);
  }
  // Scrolls the current match into view, clear of the card or the sheet.
  function reveal() {
    const at = finder()?.rect();
    if (!at || !card) return;
    const box = scroller();
    const over = card.getBoundingClientRect();
    const top = visibleTop();
    const bottom = Math.min(box.getBoundingClientRect().bottom, phone() ? over.top : innerHeight) - GAP;
    const covered = (m: DOMRect) => !phone() && m.right > over.left - GAP && m.left < over.right + GAP && m.top < over.bottom + GAP && m.bottom > over.top - GAP;
    if (at.top >= top + GAP && at.bottom <= bottom && !covered(at)) return;
    // Where the card stays once the note is scrolled under it.
    const stuck = phone() ? top + GAP : top + parseFloat(getComputedStyle(slot!).top) + card.offsetTop + over.height + GAP;
    box.scrollTop += at.top - (stuck + Math.max(0, bottom - stuck - at.height) / 3);
    if (phone()) return;
    const now = finder()!.rect();
    const place = card.getBoundingClientRect();
    if (now && covered(now) && now.top < place.bottom + GAP) setRoom(room + place.bottom + GAP - now.top);
  }

  // The card hangs under the note's toolbar, so its buttons stay in reach,
  // and at the right edge of the pane rather than of the text.
  function place() {
    if (phone() || !slot || !card) return;
    const box = scroller();
    const pane = box.getBoundingClientRect().left + box.clientLeft + box.clientWidth;
    const width = Math.min(coarse() ? 500 : 380, box.clientWidth - 2 * GAP);
    const edge = box.clientWidth < width + 4 * GAP ? GAP : 2 * GAP;
    slot.style.setProperty("--find-under", `${props.head.querySelector<HTMLElement>(".toolbar")?.offsetHeight ?? 0}px`);
    card.style.width = `${width}px`;
    card.style.right = `${slot.getBoundingClientRect().right - pane + edge}px`;
  }
  onMount(() => {
    const box = scroller();
    const note = props.head.parentElement!;
    const anchoring = box.style.overflowAnchor;
    box.style.overflowAnchor = "none";
    const moved = () => { place(); revealSoon(); };
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(moved) : null;
    watch?.observe(box);
    visualViewport?.addEventListener("resize", moved);
    createEffect(() => {
      if (!phone()) { place(); return; }
      // The end of the note can be scrolled up from under the sheet.
      setRoom(0);
      const foot = parseFloat(getComputedStyle(note).paddingBottom) || 0;
      requestAnimationFrame(() => { if (card?.isConnected) note.style.paddingBottom = `${foot + card.offsetHeight}px`; });
      onCleanup(() => { note.style.paddingBottom = ""; });
    });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      watch?.disconnect();
      visualViewport?.removeEventListener("resize", moved);
      if (room) {
        const text = props.head.nextElementSibling;
        const before = text?.getBoundingClientRect().top ?? 0;
        setRoom(0);
        box.scrollTop += (text?.getBoundingClientRect().top ?? 0) - before;
      }
      requestAnimationFrame(() => { box.style.overflowAnchor = anchoring; });
    });
  });

  // Also when the note stops being one to search, so that it doesn't open
  // again by itself.
  onCleanup(() => props.onClose());
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    finder()?.focus();
    props.onClose();
  }
  function step(by: 1 | -1) {
    pending?.();
    finder()?.step(by);
    reveal();
  }
  // A match that hasn't been shown yet is only shown.
  function replace() {
    if (pending) pending();
    else finder()?.replace?.(by());
    reveal();
  }
  function replaceAll() {
    pending?.();
    const find = text();
    const done = finder()?.replaceAll?.(by());
    if (!done) return;
    const said = replacedText(find, by(), done);
    if (!done.replaced) { notice({ text: said }); return; }
    const turn = (run: () => number) => () => {
      const kept = run();
      return kept ? new Partly(kept, said, "place") : undefined;
    };
    notice({ text: said, undo: { run: turn(done.undo), redo: turn(done.redo), until: done.gone } });
  }
  // With no match left the pressed button goes off. Escape closes the card only
  // while the focus is in it.
  function hold(el: HTMLElement | null) {
    card = el ?? undefined;
    if (el) keepFocus(el, () => field?.focus({ preventScroll: true }));
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (e.target === field) step(e.shiftKey ? -1 : 1);
      else if (coarse()) e.target.blur();
      else replace();
    }
  };

  const canReplace = () => !!finder()?.replaceAll;
  const findRow = () => (
    <div class="find-row">
      <div class="find-field">
        <input ref={field} type="text" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck={false} aria-label="Find" placeholder="Find" value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        <span class="find-count" role="status">{!text() ? "" : status().count ? `${status().now} of ${status().count}` : searched() ? "No matches" : ""}</span>
        <IconButton size="sm" label="Match case" pressed={matchCase()} onClick={() => setMatchCase(!matchCase())}><CaseSensitive size={16} /></IconButton>
      </div>
      <IconButton size="sm" label="Previous" title="Previous (Shift+Enter)" disabled={!status().count} onClick={() => step(-1)}><ChevronUp size={16} /></IconButton>
      <IconButton size="sm" label="Next" title="Next (Enter)" disabled={!status().count} onClick={() => step(1)}><ChevronDown size={16} /></IconButton>
      <Show when={!phone()}><IconButton size="sm" label="Close" title="Close (Esc)" onClick={close}><X size={16} /></IconButton></Show>
    </div>
  );
  const replaceRow = () => (
    <Show when={canReplace()}>
      <div class="find-row">
        <input type="text" enterkeyhint="done" autocomplete="off" aria-label="Replace with" placeholder="Replace with" value={by()} onInput={(e) => setBy(e.currentTarget.value)} />
        <Button variant="outline" size="sm" disabled={!status().count || status().fixed} onClick={replace}>Replace</Button>
        <Button variant="outline" size="sm" disabled={!status().count} onClick={replaceAll}>Replace all</Button>
      </div>
    </Show>
  );
  const held = (children: JSX.Element) => (
    <div class="find-slot" ref={slot}>
      <div class="note-find find-card" role="search" aria-label="Find in note" tabIndex={-1} ref={hold} onKeyDown={onKeyDown}>{children}</div>
    </div>
  );
  const sheet = () => {
    const head = <div ref={(el) => queueMicrotask(() => hold(el.closest<HTMLElement>(".find-sheet")))} onKeyDown={onKeyDown}>{findRow()}</div>;
    return <Sheet open onClose={close} title="Find in note" class="note-find find-sheet" head={head}><div onKeyDown={onKeyDown}>{replaceRow()}</div></Sheet>;
  };
  return <Show when={phone()} fallback={held(<>{findRow()}{replaceRow()}</>)}>{sheet()}</Show>;
}

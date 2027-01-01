import { Show, Suspense, createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { lazy } from "../lazy";
import type { Store } from "../store";
import type { MenuEntry } from "../actions/action";
import { createSelection, type RecordRef, type Selection } from "../actions/selection";
import { inHiddenTab } from "~/ui/responsive";

// Multi-select for a list of record rows: the task views, the note tree and
// search. Ctrl or Cmd with a click adds or takes away one row, Shift with a
// click adds the rows from the last one picked, and Escape ends it. The
// record menu's "Select" starts it too, which is how a finger does: a hold
// still opens the menu. While anything is selected a plain click or tap on
// a row picks it, and the row's own controls (its tick, star or ⋯) still do
// their own job. Ctrl+Space picks the focused row and Ctrl+A every row shown.
//
// Rows are found in the list's markup, not drawn by it, so the views keep
// their cached rows: a row is a task while it has `data-task-id`, a page
// while it has `data-page-id` or links to `#/page/<id>`.

export interface ListSelection extends Selection {
  // Something is selected.
  active: Accessor<boolean>;
  count: Accessor<number>;
  // Put on the element holding the rows.
  attach: (el: HTMLElement) => void;
  // The actions for what is selected, once the bar has loaded them; the
  // record menu shows them for a right-click on a selected row.
  menu: Accessor<(() => MenuEntry[]) | null>;
  setMenu: (entries: (() => MenuEntry[]) | null) => void;
}

const ROWS = "[data-task-id], [data-page-id], a[href^='#/page/']";
// A click here belongs to the control, not the row: its tick, star, ⋯ or a chip.
const OWN = "button:not(.open-task), a[target], input, select, textarea, [role=checkbox], [data-tag], [data-project], .chip";
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable=false])";

export function refOf(row: Element): RecordRef | null {
  const el = row as HTMLElement;
  if (el.dataset.taskId) return { kind: "task", id: el.dataset.taskId };
  if (el.dataset.pageId) return { kind: "page", id: el.dataset.pageId };
  const href = el.getAttribute("href");
  return href?.startsWith("#/page/") ? { kind: "page", id: href.slice(7) } : null;
}

const same = (a: RecordRef | null, b: RecordRef | null) => !!a && !!b && a.kind === b.kind && a.id === b.id;

const lists = new WeakMap<Element, { selection: ListSelection; skip: string | undefined }>();

// The list `el` is a row of, or holds a row of, with the row and its
// record, for the record menu's "Select" and its bulk actions.
export function listAt(el: Element): { selection: ListSelection; row: HTMLElement; ref: RecordRef } | null {
  const list = el.closest("[data-select-list]");
  const entry = list && lists.get(list);
  const row = entry && (el.closest<HTMLElement>(ROWS) ?? el.querySelector<HTMLElement>(ROWS));
  const ref = row && list!.contains(row) && (!entry.skip || !row.matches(entry.skip)) ? refOf(row) : null;
  return entry && row && ref ? { selection: entry.selection, row, ref } : null;
}

// The `kind:id` of every selected row on screen, for Ctrl+J.
export function selectedRefs(doc: Document = document): string[] {
  const refs = [...doc.querySelectorAll("[data-select-list] [data-selected]")].map(refOf).filter((r): r is RecordRef => !!r);
  return [...new Set(refs.map((r) => `${r.kind}:${r.id}`))];
}

// `skip`: rows of the list that take no part, such as the note tree's section heads.
export function createListSelection(options: { skip?: string } = {}): ListSelection {
  const selection = createSelection();
  const [refs, setRefs] = createSignal<RecordRef[]>([]);
  const [menu, setMenu] = createSignal<(() => MenuEntry[]) | null>(null);
  // Every change goes through here, so `refs` follows the selection.
  const sync = () => setRefs(selection.refs());
  let list: HTMLElement | undefined;
  let anchor: RecordRef | null = null;

  const rowsOf = () => [...(list?.querySelectorAll<HTMLElement>(ROWS) ?? [])].filter((r) => !options.skip || !r.matches(options.skip));
  const rowAt = (target: EventTarget | null) => {
    if (!list || !(target instanceof Element)) return null;
    const row = target.closest<HTMLElement>(ROWS);
    return row && list.contains(row) && (!options.skip || !row.matches(options.skip)) ? row : null;
  };

  const set = (next: RecordRef[]) => { selection.set(next); sync(); };
  const toggle = (ref: RecordRef) => { selection.toggle(ref); anchor = ref; sync(); };
  const clear = () => { selection.clear(); anchor = null; sync(); };

  // The rows from the anchor to `ref`, in the order the list shows them,
  // added to what is selected.
  function extend(ref: RecordRef) {
    const order = rowsOf().map(refOf).filter((r): r is RecordRef => !!r);
    const from = order.findIndex((r) => same(r, anchor));
    const to = order.findIndex((r) => same(r, ref));
    if (from < 0 || to < 0) return toggle(ref);
    const [lo, hi] = from < to ? [from, to] : [to, from];
    set([...selection.refs(), ...order.slice(lo, hi + 1)]);
    anchor = ref;
  }

  function onClick(e: MouseEvent) {
    if (e.button !== 0 || e.altKey) return;
    const row = rowAt(e.target);
    const ref = row && refOf(row);
    if (!ref) return;
    const mod = e.ctrlKey || e.metaKey;
    const own = (e.target as Element).closest(OWN);
    // A link out of the app is no part of its row, whatever key is held.
    if (own?.matches("a[target]")) return;
    if (!mod && !e.shiftKey && (!refs().length || (own && own !== row))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey && anchor) extend(ref);
    else toggle(ref);
  }

  // A modified press would start a drag or a text selection.
  function onPress(e: PointerEvent) {
    if (e.pointerType === "mouse" && (e.shiftKey || e.ctrlKey || e.metaKey) && rowAt(e.target)) e.preventDefault();
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || (e.target as Element).closest?.(TYPING)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Escape" && refs().length) {
      e.preventDefault();
      e.stopPropagation();
      clear();
    } else if (mod && e.key === " ") {
      const row = rowAt(e.target);
      const ref = row && refOf(row);
      if (!ref) return;
      e.preventDefault();
      toggle(ref);
    } else if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a" && rowAt(e.target)) {
      e.preventDefault();
      set(rowsOf().map(refOf).filter((r): r is RecordRef => !!r));
    }
  }

  // Escape from anywhere outside a menu, dialog or field ends the selection.
  function onWindowKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.defaultPrevented || !refs().length || inHiddenTab(list)) return;
    const at = e.target as Element;
    if (at.closest?.(`${TYPING}, [role=menu], [role=dialog], dialog`)) return;
    clear();
  }

  // Marks the selected rows, and lets go of records whose rows are gone
  // (deleted, filtered out, or in a folder that closed).
  function paint() {
    if (!list) return;
    const keep: RecordRef[] = [];
    for (const row of rowsOf()) {
      const ref = refOf(row);
      const on = !!ref && selection.has(ref);
      if (on && !keep.some((r) => same(r, ref))) keep.push(ref!);
      if (row.hasAttribute("data-selected") !== on) row.toggleAttribute("data-selected", on);
      if (row.getAttribute("role") === "treeitem") row.setAttribute("aria-selected", on ? "true" : "false");
    }
    list.toggleAttribute("data-selecting", keep.length > 0);
    if (keep.length !== selection.refs().length) set(keep);
  }

  const self: ListSelection = {
    refs,
    has: (ref) => refs().some((r) => same(r, ref)),
    set,
    toggle,
    clear,
    active: () => refs().length > 0,
    count: () => refs().length,
    menu,
    setMenu: (entries) => setMenu(() => entries),
    attach(el: HTMLElement) {
      list = el;
      el.dataset.selectList = "";
      lists.set(el, { selection: self, skip: options.skip });
      el.addEventListener("click", onClick, true);
      el.addEventListener("pointerdown", onPress, true);
      el.addEventListener("keydown", onKey);
      window.addEventListener("keydown", onWindowKey);
      let frame = 0;
      const watch = new MutationObserver(() => {
        if (!refs().length || frame) return;
        frame = requestAnimationFrame(() => { frame = 0; paint(); });
      });
      watch.observe(el, { childList: true, subtree: true });
      createEffect(on(refs, paint, { defer: true }));
      onCleanup(() => {
        lists.delete(el);
        el.removeEventListener("click", onClick, true);
        el.removeEventListener("pointerdown", onPress, true);
        el.removeEventListener("keydown", onKey);
        window.removeEventListener("keydown", onWindowKey);
        watch.disconnect();
        cancelAnimationFrame(frame);
      });
    }
  };
  return self;
}

const Bar = lazy(() => import("./selection_bar"));

// The selection bar of `list`, loaded and shown while something is selected.
export function SelectionSlot(props: { list: ListSelection; store: Store }) {
  return (
    <Show when={props.list.active()}>
      <Suspense><Bar list={props.list} store={props.store} /></Suspense>
    </Show>
  );
}

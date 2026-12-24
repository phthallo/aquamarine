// Undo of what was drawn and erased on one surface. Each group is on the
// app's own list of changes (../notify.ts), so Ctrl+Z takes them back in
// order with everything else; the surface's button takes back its newest.
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { fmtDayLabel, noteTitle } from "../format";
import { notice, silentUndo, undoFirst } from "../notify";
import type { Store } from "../store";
import type { InkGroup, Target } from "./cache";

const QUOTE_MAX = 40;

// Where ink is, for a change that may be undone from another screen: " in
// Plan", " on 24 Dec", or nothing when the name isn't known here. An
// extension's record is named by the text the ink is on.
function place(store: Store, target: Target, quote = "") {
  if (target.kind === "day") return target.field ? ` on ${fmtDayLabel(new Date(`${target.field}T12:00`))}` : "";
  const name = () => {
    switch (target.kind) {
      case "page": { const page = store.pages.get(target.id); return page && noteTitle(page); }
      case "task": return (store.tasks.get(target.id) ?? [...store.subtasks.values()].flat().find((t) => t.id === target.id))?.title;
      case "event": return store.cachedEvents().find((e) => (e.series_id || e.id) === target.id)?.title;
      default: { const text = quote.trim(); return text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX).trimEnd()}…` : text; }
    }
  };
  const found = name();
  return found ? ` in ${found}` : "";
}

const targetOf = (g: InkGroup): Target => ({ kind: g.target_kind, id: g.target_id, ...(g.field && { field: g.field }) });

// The cache shows a write at once, then queues, sends and retries it, so an
// undo doesn't wait for the network. A write that failed at once, as with
// full storage, changed nothing and still fails the undo.
const shown = (writes: Promise<unknown>[]) => Promise.race([...writes, null]);

// `within` is the surface's element, for Undo while it is in a dialog.
export function inkUndo(store: Store, pending: Accessor<readonly unknown[]>, dropStroke: () => void, within?: () => Element) {
  // Groups drawn here since the surface opened whose change is still on the
  // app's list, newest last. An erased one waits for the eraser's own Undo.
  const [drawn, setDrawn] = createSignal<{ id: string; undo: () => unknown }[]>([]);
  const [erased, setErased] = createSignal<ReadonlySet<string>>(new Set());
  const newest = () => drawn().filter((d) => !erased().has(d.id)).at(-1);
  // A stroke of a group not saved yet is not a change so far.
  createEffect(() => { if (pending().length) onCleanup(undoFirst(dropStroke, within)); });
  return {
    canUndo: () => pending().length > 0 || !!newest(),
    undo() {
      if (pending().length) dropStroke();
      else void newest()?.undo();
    },
    drew(target: Target, id: string, add: () => Promise<unknown>, remove: () => Promise<unknown>, quote?: string) {
      const forget = () => setDrawn((list) => list.filter((d) => d !== group));
      const group = {
        id,
        undo: silentUndo(`Drew ink${place(store, target, quote)}`,
          async () => { await shown([remove()]); forget(); },
          async () => { await shown([add()]); setDrawn((list) => [...list, group]); },
          { within, dropped: forget })
      };
      setDrawn((list) => [...list, group]);
      void add();
    },
    erase(groups: InkGroup[], add: (g: InkGroup) => Promise<unknown>, remove: (g: InkGroup) => Promise<unknown>) {
      if (!groups.length) return;
      const mark = (gone: boolean) => setErased((now) => {
        const next = new Set(now);
        for (const g of groups) if (gone) next.add(g.id); else next.delete(g.id);
        return next;
      });
      const places = new Set(groups.map((g) => place(store, targetOf(g), g.data?.anchor.quote)));
      const at = places.size === 1 ? [...places][0] : "";
      for (const g of groups) void remove(g);
      mark(true);
      notice({
        text: `${groups.length === 1 ? "Erased ink" : `Erased ${groups.length} groups of ink`}${at}`,
        undo: {
          run: async () => { await shown(groups.map(add)); mark(false); },
          redo: async () => { await shown(groups.map(remove)); mark(true); },
          within
        }
      });
    }
  };
}

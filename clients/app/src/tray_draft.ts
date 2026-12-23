import { createMemo, createSignal, untrack, type Accessor, type Signal } from "solid-js";
import type { ReadingId } from "./composer_readings";
import type { Landed } from "./screens/landed";
import { useStore } from "./solid";
import type { Store } from "./store";

// Today's write box, whichever tray draws it: the words not sent yet and what
// the box shows with them. In memory only; Store.trayDrafts holds one for each
// person and workspace until sign-out.
export interface TrayDraft {
  text: Signal<string>;
  // The reading and the task length the person picked for the words.
  picked: Signal<ReadingId | null>;
  length: Signal<number | null>;
  // Words typed as the answer to an extension's question.
  answer: Signal<string>;
  // The trays drawing this box, oldest first. `answerIn` and `landed` name the
  // one that shows the AI's answer or the record just made.
  trays: symbol[];
  answerIn: Signal<symbol | null>;
  landed: Signal<{ tray: symbol; made: Landed } | null>;
}

export const newTrayDraft = (): TrayDraft => ({
  text: createSignal(""),
  picked: createSignal<ReadingId | null>(null),
  length: createSignal<number | null>(null),
  answer: createSignal(""),
  trays: [],
  answerIn: createSignal<symbol | null>(null),
  landed: createSignal<{ tray: symbol; made: Landed } | null>(null)
});

export const addLine = (text: string, line: string) => (text.trim() ? `${text}\n${line}` : line);

// The draft of the open person and workspace. Until the person is known the
// tray has one of its own, which then becomes theirs or joins the one they have.
export function todayDraft(store: Store): Accessor<TrayDraft> {
  const current = useStore(store);
  let own = newTrayDraft();
  return createMemo(() => {
    const key = current().keptKey("draft");
    if (!key) return own;
    const kept = store.trayDrafts.get(key);
    if (kept) {
      const typed = untrack(own.text[0]);
      if (typed.trim()) {
        own = newTrayDraft();
        kept.text[1]((text) => addLine(text, typed));
      }
      return kept;
    }
    const draft = own;
    own = newTrayDraft();
    store.trayDrafts.set(key, draft);
    return draft;
  });
}

// Adds a tray to those drawing the box. Its removal hands what it shows to
// another tray on screen, or closes it when there is none.
export function joinDraft(draft: TrayDraft, tray: symbol) {
  draft.trays.push(tray);
  return () => {
    draft.trays = draft.trays.filter((t) => t !== tray);
    const next = draft.trays.at(-1);
    draft.answerIn[1]((shown) => (shown === tray ? next ?? null : shown));
    draft.landed[1]((shown) => (shown?.tray === tray ? (next ? { ...shown, tray: next } : null) : shown));
  };
}

// Where a result that arrives now shows: the tray that asked, or the one that
// took over from it.
export const trayFor = (draft: TrayDraft, tray: symbol) => (draft.trays.includes(tray) ? tray : draft.trays.at(-1) ?? null);

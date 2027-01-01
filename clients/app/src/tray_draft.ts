import { createMemo, createSignal, untrack, type Accessor, type Signal } from "solid-js";
import { addLine } from "./ai_drafts";
import type { Piece } from "./capture_kinds";
import type { ReadingId } from "./composer_readings";
import type { TrayOffer } from "./extensions/host";
import type { Landed } from "./screens/landed";
import { useStore } from "./solid";
import type { Store } from "./store";

export interface LinkPiece { id: string; url: string }
// What one send took out of the box.
export interface SentPart { text: string; picked: ReadingId | null; length: number | null; links: LinkPiece[]; pieces: Piece[] }

// A day's write box, whichever tray draws it: the words not sent yet and what
// the box shows with them. Store.trayDrafts holds one for each day, person and
// workspace until sign-out, and kept_drafts.ts keeps it over a reload.
export interface TrayDraft {
  text: Signal<string>;
  // The photos and files sent with the words.
  pieces: Signal<Piece[]>;
  // The sounds being recorded, which join the pieces when they stop.
  recordings: Set<string>;
  // The web addresses pasted on their own, which are sent as links.
  links: Signal<LinkPiece[]>;
  // The reading and the task length the person picked for the words.
  picked: Signal<ReadingId | null>;
  length: Signal<number | null>;
  // Words typed as answers to extensions' questions, by the question's key.
  answers: Map<string, { offer: TrayOffer; words: Signal<string> }>;
  // The trays drawing this box, oldest first. `answerIn` and `landed` name the
  // one that shows the AI's answer or the record just made.
  trays: symbol[];
  answerIn: Signal<symbol | null>;
  landed: Signal<{ tray: symbol; made: Landed } | null>;
  // What is on its way from the box and isn't kept anywhere else yet.
  out: Signal<SentPart[]>;
  // On this device: the ids of the files, and whether the rest is as it is now.
  kept: { files: Set<string>; words: boolean };
}

export const newTrayDraft = (): TrayDraft => ({
  text: createSignal(""),
  pieces: createSignal<Piece[]>([]),
  recordings: new Set(),
  links: createSignal<LinkPiece[]>([]),
  picked: createSignal<ReadingId | null>(null),
  length: createSignal<number | null>(null),
  answers: new Map(),
  trays: [],
  answerIn: createSignal<symbol | null>(null),
  landed: createSignal<{ tray: symbol; made: Landed } | null>(null),
  out: createSignal<SentPart[]>([]),
  kept: { files: new Set(), words: false }
});

// The draft for today of the open person and workspace.
export const todayDraft = (store: Store) => keptDraft(store, () => store.keptKey("draft"));

// The draft kept under `key`, which names the person and workspace. Until the
// person is known (null) the tray has one of its own, which then becomes theirs
// or joins the one they have.
export function keptDraft(store: Store, keyOf: () => string | null): Accessor<TrayDraft> {
  const current = useStore(store);
  let own = newTrayDraft();
  return createMemo(() => {
    current();
    const key = keyOf();
    if (!key) return own;
    const kept = store.trayDrafts.get(key);
    if (kept) {
      const typed = untrack(own.text[0]);
      const added = untrack(own.pieces[0]);
      const links = untrack(own.links[0]);
      if (typed.trim() || added.length || links.length) own = newTrayDraft();
      if (typed.trim()) kept.text[1]((text) => addLine(text, typed));
      if (links.length) kept.links[1]((list) => [...list, ...links]);
      if (added.length) kept.pieces[1]((pieces) => [...pieces, ...added]);
      return kept;
    }
    const draft = own;
    own = newTrayDraft();
    store.trayDrafts.set(key, draft);
    // Without it the draft is in memory only.
    void import("./kept_drafts").then((m) => m.keepDraft(store, key, draft)).catch(() => {});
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

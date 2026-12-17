import { einkOn } from "./eink";

// How the Notes screen shows notes on this device: cards or the tree. Kept in
// localStorage, not the synced preferences, so an e-ink reader can show cards
// while the same account's desktop keeps the tree.
const KEY = "aquamarine.notes-view";

export type NotesView = "gallery" | "list";

export function notesView(): NotesView {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "gallery" || saved === "list") return saved;
  } catch { /* storage unavailable */ }
  return einkOn() ? "gallery" : "list";
}

export function saveNotesView(view: NotesView) {
  try { localStorage.setItem(KEY, view); } catch { /* storage unavailable */ }
}

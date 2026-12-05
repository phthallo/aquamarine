// A short status line at the bottom of the window, for saves and failures.
import type { Store } from "./store";

let noteTimer: ReturnType<typeof setTimeout> | undefined;

const ACTION_MS = 8000;
// How long a change that can't be undone for ever stays undoable: past the
// Undo note's own time, so its button never acts on a change already gone.
const UNDO_WINDOW_MS = ACTION_MS + 2000;
export const undoWindow = () => new Promise<void>((done) => setTimeout(done, UNDO_WINDOW_MS));

// `action` adds a button, such as Undo; the line then stays up longer.
export function note(text: string, kind = "", action?: { label: string; run: () => void }) {
  let el = document.getElementById("note");
  if (!el) {
    el = document.createElement("div");
    el.id = "note";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  const shown = el;
  shown.textContent = text;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.label;
    button.addEventListener("click", () => { shown.hidden = true; action.run(); }, { once: true });
    shown.append(button);
  }
  shown.className = `note ${kind}`;
  shown.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { shown.hidden = true; }, action ? ACTION_MS : kind === "error" || kind === "warning" ? 6000 : 2500);
}

// The changes made outside the editor, newest last, for Undo and Redo. The
// note shows the newest; Ctrl+Z (⌘Z) outside a text field walks back through
// the list however long ago a change was made. A change without `redo` can
// be undone but not done again.
interface Change { text: string; undo: () => unknown; redo?: () => unknown }
const UNDO_KEPT = 100;
const undos: Change[] = [];
const redos: Change[] = [];

// Records a change and shows it with an Undo button. A failed undo shows as
// an error note and leaves the change on the list. Once `until` settles the
// change can no longer be undone and leaves the list.
export function undoNote(text: string, undo: () => unknown, redo?: () => unknown, until?: Promise<unknown>) {
  const change: Change = { text, undo, redo };
  undos.push(change);
  if (undos.length > UNDO_KEPT) undos.shift();
  redos.length = 0;
  note(text, "", { label: "Undo", run: () => { void undoLast(); } });
  void until?.then(() => {
    for (const list of [undos, redos]) {
      const at = list.indexOf(change);
      if (at >= 0) list.splice(at, 1);
    }
  });
}

// A delete the store holds back until its Undo window ends (Store.holdDelete).
export function deleteNote(text: string, held: { undo: () => void; settled: Promise<void> }) {
  undoNote(text, held.undo, undefined, held.settled);
}

export async function undoLast() {
  const change = undos.pop();
  if (!change) { note("Nothing to undo"); return false; }
  if (!(await attempt(change.undo))) { undos.push(change); return false; }
  if (change.redo) redos.push(change);
  note(`Undone: ${change.text}`, "", change.redo ? { label: "Redo", run: () => { void redoLast(); } } : undefined);
  return true;
}

export async function redoLast() {
  const change = redos.pop();
  if (!change?.redo) { note("Nothing to redo"); return false; }
  if (!(await attempt(change.redo))) { redos.push(change); return false; }
  undos.push(change);
  note(`Redone: ${change.text}`, "", { label: "Undo", run: () => { void undoLast(); } });
  return true;
}

// Completes a task and offers to reopen it. Resolves true on success.
export function finishTask(store: Store, id: string) {
  return attempt(async () => {
    // Completing a repeating task makes its next occurrence, which a reopen would leave behind.
    const repeats = !!store.tasks.get(id)?.recurrence;
    await store.completeTask(id);
    if (repeats) note("Task done");
    else undoNote("Task done", () => store.reopenTask(id), () => store.completeTask(id));
  });
}

// The words to show for a failure. The Api already words its errors for
// people (see UNREACHABLE and SERVER_FAULT in api.ts), so this only fills
// in for an error without a message.
export function errorText(e: unknown) {
  return (e as Error)?.message || "That didn't work. Try again.";
}

// Runs an action and shows an API failure as a note. Resolves true on success.
export async function attempt(action: () => unknown) {
  try {
    await action();
    return true;
  } catch (e) {
    note(errorText(e), "error");
    return false;
  }
}

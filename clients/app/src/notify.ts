// A short status line at the bottom of the window, for saves and failures.
import type { Store } from "./store";

let noteTimer: ReturnType<typeof setTimeout> | undefined;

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
  noteTimer = setTimeout(() => { shown.hidden = true; }, action ? 8000 : kind === "error" || kind === "warning" ? 6000 : 2500);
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
// an error note and leaves the change on the list.
export function undoNote(text: string, undo: () => unknown, redo?: () => unknown) {
  undos.push({ text, undo, redo });
  if (undos.length > UNDO_KEPT) undos.shift();
  redos.length = 0;
  note(text, "", { label: "Undo", run: () => { void undoLast(); } });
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

// Runs an action and shows an API failure as a note. Resolves true on success.
export async function attempt(action: () => unknown) {
  try {
    await action();
    return true;
  } catch (e) {
    note((e as Error)?.message || "That didn't work. Try again.", "error");
    return false;
  }
}

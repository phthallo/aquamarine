// Undo of a change to a task's fields, which never overwrites a newer edit
// of the same fields. The server's undo of an AI change refuses the same way.

import type { Store } from "./store";
import type { Task } from "./types";
import { attempt, EditedSince, undoNote } from "./notify";
import { isClosed } from "./task_status";

type Fields = Partial<Task>;
export type Step = { undo: () => unknown; redo: () => unknown };

const pick = (task: Task, fields: Fields) => Object.fromEntries(Object.keys(fields).map((k) => [k, task[k as keyof Task] ?? null])) as Fields;

// Called right after `saved` was written to a task: answers whether one of
// those fields has been given another value since.
export function editedSince(store: Store, id: string, saved: Fields) {
  // A link to a record made on this device takes the server's id later.
  const comparable = (key: string, value: unknown) => {
    if (key === "scheduled_at" && value) return Date.parse(String(value));
    if (Array.isArray(value)) return [...value].sort().join("\n");
    return typeof value === "string" ? store.serverId(value) : value ?? null;
  };
  const now = () => store.tasks.get(store.serverId(id));
  // Until the server has answered, the store may show another value than was sent.
  const shown = now();
  const left = shown ? [saved, pick(shown, saved)] : [saved];
  return () => {
    const task = now();
    return !!task && Object.entries(pick(task, saved)).some(([k, v]) => !left.some((l) => comparable(k, l[k as keyof Task]) === comparable(k, v)));
  };
}

// Saves `patch` on `task` with `save` and answers how to undo and redo it.
// The task's create may be answered in between, so `save` looks its id up
// each time.
export async function undoable(store: Store, task: Task, patch: Fields, save: (fields: Fields) => unknown): Promise<Step> {
  const before = pick(task, patch);
  // A closed task belongs in the Done column, though its own may say otherwise
  // until the server has answered.
  if ("board_column" in patch && isClosed(task)) before.board_column = 3;

  let edited = () => false;
  const write = async (fields: Fields) => {
    await save(fields);
    edited = editedSince(store, task.id, fields);
  };
  const turn = (verb: "undo" | "redo", fields: Fields) => async () => {
    if (edited()) throw new EditedSince(verb);
    await write(fields);
  };

  await write(patch);
  return { undo: turn("undo", before), redo: turn("redo", patch) };
}

// Runs every one of `turns`, past those refused for a newer edit, then says
// why one was refused.
export async function runAll(turns: (() => unknown)[]) {
  let refused: EditedSince | undefined;
  for (const run of turns) {
    try {
      await run();
    } catch (e) {
      if (!(e instanceof EditedSince)) throw e;
      refused = e;
    }
  }
  if (refused) throw refused;
}

// As `undoable`, with the change put on the undo list under `text`.
export async function saveWithUndo(store: Store, task: Task, patch: Fields, save: (fields: Fields) => unknown, text: string) {
  const { undo, redo } = await undoable(store, task, patch, save);
  undoNote(text, undo, redo);
}

// `saveWithUndo` for a plain update, with a failure shown as a note.
export function updateWithUndo(store: Store, task: Task, patch: Fields, text: string) {
  return attempt(() => saveWithUndo(store, task, patch, (fields) => store.updateTask(store.serverId(task.id), fields), text));
}

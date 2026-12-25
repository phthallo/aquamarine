// What an entry's checkbox lines became, loaded only when it is needed: capture.ts is loaded at startup.
import { taskLines, type CaptureMessage } from "./capture";
import { isoDate } from "./format";
import { decisionsRead, recordDecision, removeDecisions, UNDONE_LINE } from "./suggest_decisions";
import type { Store } from "./store";
import type { Task } from "./types";

// The server refuses text that ends in half an emoji.
const cut = (text: string) => text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "");
const undoneKey = (line: string) => UNDONE_LINE + cut(line.toLowerCase());

// The ids of the tasks made from the lines of `text`, after a restart too.
// That can lose the id that the server or Redo gave a task, so a task in
// `made`, those now linked to the entry, goes to the shortest line with every
// word of its title.
export function foundAgain(store: Store, quick: string[], text: string, made: Task[]) {
  const lines = taskLines(text);
  const ids = quick.map((id) => store.serverId(id));
  // One whose create still waits can be in the outbox only.
  for (const e of store.outbox) {
    if (e.kind !== "capture" || !ids.includes(e.id) || store.tasks.has(e.id) || store.outbox.some((d) => d.kind === "task.delete" && d.id === e.id)) continue;
    store.tasks.set(e.id, { id: e.id, title: e.text, status: "inbox", position: 1e9, tags: [], page_id: e.from?.pageId ?? null, source_anchor: e.from?.anchor ?? null } as unknown as Task);
  }
  const lost = ids.map((id, i) => (!store.tasks.has(id) && lines[i]?.toLowerCase()) || "");
  for (const { id, title } of made) {
    if (ids.includes(id)) continue;
    const words = title.toLowerCase().split(/\s+/);
    const at = lost.reduce((best, line, i) => (line && words.every((w) => line.includes(w)) && !(line.length >= lost[best]?.length) ? i : best), -1);
    if (at < 0) continue;
    ids[at] = id;
    lost[at] = "";
  }
  return ids;
}

// Loads the subtasks of the tasks that the message's run put its lines' tasks
// under. A subtask is not in `store.tasks`, and Redo makes a task again only
// with the subtasks that this device has.
export async function loadNested(store: Store, { run, quick }: CaptureMessage) {
  for (const { tool, status, arguments: { id, parent_id } } of run?.actions ?? []) {
    if (tool === "tasks_update" && status === "applied" && quick.includes(String(id)) && typeof parent_id === "string") await store.loadSubtasks(parent_id);
  }
}

export function isGone(store: Store, id: string) {
  const now = store.serverId(id);
  return !store.tasks.has(now) && ![...store.subtasks.values()].flat().some((t) => t.id === now);
}

// The line whose task was undone stays in the note, which would offer it again.
export function dismissLine(store: Store, message: CaptureMessage, line: string, task?: Task) {
  const pageId = message.written ? message.pageId : null;
  if (!pageId) return { pageId, rows: [] };
  const at = task?.scheduled_at ? new Date(task.scheduled_at) : null;
  const day = at ? isoDate(at) : task?.due_on ?? null;
  const time = at ? at.toTimeString().slice(0, 5) : null;
  // The note reads each sentence by itself.
  const rows = line.split(/(?<=[.!?]["')\]]?)\s+/).map((sentence) => {
    const text = cut(sentence);
    return recordDecision(store, pageId, "task", "dismissed", { key: undoneKey(line), text, about: { title: text, day, time, said: text } });
  });
  return { pageId, rows };
}

// What an Undo before this message dismissed for the same words in this note
// no longer holds.
export async function takeBackUndone(store: Store, { pageId, written, text, sent }: CaptureMessage) {
  const { generation } = store;
  const keys = new Set(taskLines(text).map(undoneKey));
  if (!pageId || !written || !keys.size) return;
  const rows = (await decisionsRead(store, pageId)).filter((d) => d.data && keys.has(d.data.key) && new Date(d.created_at) < sent);
  if (rows.length && !store.stale(generation)) removeDecisions(store, pageId, rows);
}

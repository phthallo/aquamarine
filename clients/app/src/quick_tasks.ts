// What an entry's checkbox lines became, loaded only when it is needed: capture.ts is loaded at startup.
import { taskLines, type CaptureMessage } from "./capture";
import { taskAttrs } from "./composer_readings";
import { toInput } from "./zone";
import { parseLine, type taskLinesOf } from "./quick_parse";
import { captureLines } from "./store/shared";
import { decisionsRead, recordDecision, removeDecisions, UNDONE_LINE } from "./suggest_decisions";
import type { Store } from "./store";
import type { Parsed, Task } from "./types";

// The server refuses text that ends in half an emoji.
const cut = (text: string) => text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, "");
const undoneKey = (line: string) => UNDONE_LINE + cut(line.toLowerCase());

// The fields of each indented line's task, and null for a top line, which the
// server reads. A capture can't name a parent, so this device reads the others
// as the server would.
export function readUnder(store: Store, lines: ReturnType<typeof taskLinesOf>) {
  return Promise.all(lines.map(async ({ text, under }) => {
    if (under == null) return null;
    const [{ text: title }] = captureLines(text);
    return taskAttrs(await parseLine(store, title).catch(() => ({ title, tags: [], priority: 0 } as unknown as Parsed)));
  }));
}

// The ids of the tasks made from the lines of `text`, after a restart too.
// That can lose the id that the server or Redo gave a task, so a task in
// `made`, those now linked to the entry, goes to the shortest line with every
// word of its title.
export function foundAgain(store: Store, quick: string[], text: string, made: Task[]) {
  const lines = taskLines(text);
  const ids = quick.map((id) => store.serverId(id));
  // One whose create still waits can be in the outbox only.
  for (const e of store.outbox) {
    if ((e.kind !== "capture" && e.kind !== "task.create") || !ids.includes(e.id) || store.knownTask(e.id) || store.outbox.some((d) => d.kind === "task.delete" && d.id === e.id)) continue;
    const parent = e.kind === "task.create" && e.attrs.parent_id;
    if (parent) store.subtasks.set(parent, [...(store.subtasks.get(parent) ?? []), { status: "inbox", position: 1e9, tags: [], ...e.attrs, id: e.id } as Task]);
    if (e.kind === "capture") store.tasks.set(e.id, { id: e.id, title: e.text, status: "inbox", position: 1e9, tags: [], page_id: e.from?.pageId ?? null, source_anchor: e.from?.anchor ?? null } as unknown as Task);
  }
  const lost = ids.map((id, i) => (!store.knownTask(id) && lines[i]?.toLowerCase()) || "");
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
// under, and of those it took them from. A subtask is not in `store.tasks`, and
// Redo makes a task again only with the subtasks that this device has.
export async function loadNested(store: Store, { run, quick }: CaptureMessage) {
  for (const { tool, status, arguments: { id, parent_id } } of run?.actions ?? []) {
    if (tool !== "tasks_update" || status !== "applied" || !quick.includes(String(id)) || parent_id === undefined) continue;
    const parents = new Set([...store.subtasks].flatMap(([parent, list]) => (list.some((t) => t.id === id) ? [parent] : [])));
    if (typeof parent_id === "string" && parent_id) parents.add(parent_id);
    for (const parent of parents) await store.loadSubtasks(parent);
  }
}

// The line whose task was undone stays in the note, which would offer it again.
export function dismissLine(store: Store, message: CaptureMessage, line: string, task?: Task) {
  const pageId = message.written ? message.pageId : null;
  if (!pageId) return { pageId, rows: [] };
  const at = task?.scheduled_at ? new Date(task.scheduled_at) : null;
  const [day, time = null] = at ? toInput(at, store.timezone).split("T") : [task?.due_on ?? null];
  // The note reads each sentence by itself.
  const rows = line.split(/(?<=[.!?]["')\]]?)\s+/).map((sentence) => {
    const text = cut(sentence);
    return recordDecision(store, pageId, "task", "dismissed", { key: undoneKey(line), text, message: message.id, about: { title: text, day, time, said: text } });
  });
  return { pageId, rows };
}

// What an Undo of another message dismissed for the same words in this note no
// longer holds. By the message and not the time, as the server and each device
// have their own clock.
export async function takeBackUndone(store: Store, { id, pageId, written, text }: CaptureMessage) {
  const { generation } = store;
  const keys = new Set(taskLines(text).map(undoneKey));
  if (!pageId || !written || !keys.size) return;
  const rows = (await decisionsRead(store, pageId, true)).filter((d) => d.data && keys.has(d.data.key) && d.data.message !== id);
  if (rows.length && !store.stale(generation)) removeDecisions(store, pageId, rows);
}

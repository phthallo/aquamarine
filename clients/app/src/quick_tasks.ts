// What an entry's checkbox lines became, loaded only when it is needed: capture.ts is loaded at startup.
import { taskLines, type CaptureChat, type CaptureMessage, type QuickAdded } from "./capture";
import { taskAttrs } from "./composer_readings";
import { isoDate } from "./format";
import { addedTasks, notice, NOTHING, Partly } from "./notify";
import { parseLine, type taskLinesOf } from "./quick_parse";
import { captureLines } from "./store/shared";
import { decisionsRead, recordDecision, removeDecisions, UNDONE_LINE } from "./suggest_decisions";
import { isLocal, type Store } from "./store";
import type { Parsed, SuggestionDecision, Task } from "./types";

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

// The notice that the lines of `added` became tasks, whose Undo takes them back.
export function saidTasks(chat: CaptureChat, added: QuickAdded[], step: ReturnType<typeof addedTasks>) {
  const { store } = chat;
  const said = (n: number) => (n === 1 ? "Added 1 task" : `Added ${n} tasks`);
  const lines = added.flatMap(({ message, ids, lines }) => ids.map((id, i) => ({ id, message, line: lines[i] })));
  const count = (messages: CaptureMessage[], by: number) => {
    for (const message of messages) message.tasks = Math.max(0, message.tasks + by);
    for (const message of new Set(messages)) chat.update(message);
  };
  let undone: { id: string; message: CaptureMessage; task?: Task | undefined; pageId: string | null; rows: SuggestionDecision[] }[] = [];
  notice({ text: said(lines.length), undo: { run: async () => {
    // A create still being sent would otherwise be dropped from the queue
    // here and saved on the server anyway.
    if (lines.some(({ id }) => isLocal(store.serverId(id)))) await store.flush();
    const before = lines.map((l) => ({ ...l, task: store.knownTask(store.serverId(l.id)) }));
    const { kept } = await step.undo((ids) => {
      const back = undone.filter((u) => ids.includes(u.id));
      undone = undone.filter((u) => !back.includes(u));
      for (const { pageId, rows } of back) if (pageId) removeDecisions(store, pageId, rows);
      count(back.map((u) => u.message), 1);
    });
    undone = before.filter(({ id }) => !store.knownTask(store.serverId(id))).map(({ id, message, line, task }) => ({ id, message, task, ...dismissLine(store, message, line, task) }));
    count(undone.map((u) => u.message), -1);
    return new Partly(kept, said(undone.length));
  }, redo: async () => {
    await step.redo();
    // Redo makes only a task that this device knew.
    const redone = undone.filter((u) => u.task);
    for (const { pageId, rows } of redone) if (pageId) removeDecisions(store, pageId, rows);
    count(redone.map((u) => u.message), 1);
    return redone.length ? new Partly(0, said(redone.length)) : NOTHING;
  } } });
}

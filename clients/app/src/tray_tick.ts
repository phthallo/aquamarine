// A press on a box in Today's note column, loaded with the first one.
import { ApiError } from "./api";
import { lineNow, withMark } from "./box_marks";
import { attempt, finishTask } from "./notify";
import { nextTask } from "./next_task";
import { parseCoreRef, referencesIn } from "./references";
import type { Store } from "./store";
import { isClosed } from "./task_status";
import type { Task } from "./types";

// Null for a task that is gone. One this device doesn't hold, such as a
// subtask, is asked for; with no server to ask, the change waits in the queue.
// `others` are the tasks blocking it that aren't held here either.
async function linkedTask(store: Store, line: string): Promise<{ id: string; closed?: boolean; task?: Task; others?: Task[] } | null> {
  const link = referencesIn(line).map(parseCoreRef).find((ref) => ref?.kind === "task");
  if (!link) return null;
  const id = store.serverId(link.id);
  if (store.outbox.some((e) => e.kind === "task.delete" && e.id === id)) return null;
  const known = store.tasks.get(id);
  if (known) return { id, closed: isClosed(known) };
  try {
    const task = await store.api.task(id);
    // The device holds every open task but one whose delete still has its Undo.
    if (task.parent_id == null && !isClosed(task)) return null;
    const missing = isClosed(task) ? [] : (task.blocked_by ?? []).filter((b) => !store.tasks.has(b));
    const others = await Promise.all(missing.map((b) => store.api.task(b).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    })));
    return { id, closed: isClosed(task), task, others: others.filter((t) => t !== null) };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    if (e instanceof ApiError && e.unreachable) return { id };
    throw e;
  }
}

// Sets the box on line `line` of the note `id`, which read `body` when it was
// pressed, and closes or reopens the task the line links. `same` throws once
// another workspace is open.
export async function tickLine(store: Store, { id, body, line, done }: { id: string; body: string; line: number; done: boolean }, same: () => void) {
  same();
  const probe = Object.assign(new Event("editing-note"), { id: store.serverId(id), editing: false });
  store.dispatchEvent(probe);
  if (probe.editing) {
    store.dispatchEvent(new Event("save-drafts"));
    // The editor takes the note's new text only once its own save has ended.
    await new Promise<void>((resolve) => nextTask(resolve));
    same();
  }
  const place = store.serverId(id);
  if (store.pages.get(place)?.body == null) await store.loadPage(place);
  // Read and written with no wait between, so no other edit is lost.
  const find = () => {
    same();
    const page = store.pages.get(store.serverId(id));
    const at = page?.body == null || page.locked || page.archived_at ? null : lineNow(body, page.body, line);
    if (at == null) throw new Error("Not saved: this line changed in the note.");
    return { lines: page!.body!.split("\n"), at };
  };
  const before = find();
  const linked = await linkedTask(store, before.lines[before.at]);
  // The task stays as it is when its line went meanwhile.
  find();
  // A blocked task stays open, and finishTask says why.
  if (linked && linked.closed !== done && !(await (done ? finishTask(store, linked.id, false, linked.task, linked.others) : attempt(() => store.reopenTask(linked.id))))) return;
  const { lines, at } = find();
  const next = withMark(lines[at], done);
  if (next === lines[at]) return;
  lines[at] = next;
  await store.updatePage(id, { body: lines.join("\n") });
}

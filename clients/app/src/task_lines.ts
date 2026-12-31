import { isLocal, type Store } from "./store";
import { coreRef, notesLinking } from "./link_search";
import { isClosed } from "./task_status";
import { stampLength } from "./journal";

// Not code that ends on its own line, such as ```ls```.
const FENCE = /^\s*(`{3,}(?!.*`)|~{3,})/;
const BOX = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)+\[)([ xX])(?=\]\s)/;

// Ticks, or clears, the checkbox of every list item in `body` that links
// task `id`. Null when no line changes.
export function tickTaskLines(body: string, id: string, done: boolean): string | null {
  const href = `](aquamarine:${coreRef("task", id)})`;
  let fence = "";
  let changed = false;
  const lines = body.split("\n").map((line) => {
    const [, mark] = FENCE.exec(line) ?? [];
    if (mark && (!fence || (mark.startsWith(fence) && line.trim() === mark))) { fence = fence ? "" : mark; return line; }
    // Today's note column draws a box right after an entry's stamp too.
    const from = stampLength(line);
    const box = fence || !line.includes(href) ? null : BOX.exec(line.slice(from));
    if (!box || (box[2] !== " ") === done) return line;
    changed = true;
    return line.slice(0, from) + box[1] + (done ? "x" : " ") + line.slice(from + box[0].length);
  });
  return changed ? lines.join("\n") : null;
}

// Brings the checklist lines that link task `taskId` in line with its done
// state. Offline, only the note bodies on this device are searched; locked
// notes are left alone.
export async function syncTaskLines(store: Store, taskId: string, done: boolean) {
  const id = store.serverId(taskId);
  // A link holds the server's id, so a task without one has no lines yet.
  if (isLocal(id)) return;
  const generation = store.generation;
  const href = `](aquamarine:${coreRef("task", id)})`;
  const found = await notesLinking(store, coreRef("task", id))
    .catch(() => store.pageList.filter((p) => !p.archived_at && p.body?.includes(href)));
  for (const { id: pageId } of found) {
    // Another workspace was opened meanwhile; these notes are not in it.
    if (store.generation !== generation) return;
    let page = store.pages.get(pageId);
    if (page?.body == null && !page?.locked) page = await store.loadPage(pageId).catch(() => undefined);
    if (store.generation !== generation || !page || page.locked || page.body == null) continue;
    // Read now: an Undo may have reopened the task while the search ran.
    const status = store.tasks.get(taskId)?.status;
    // A won't-do task's line is ticked too: a checkbox has no third state.
    const body = tickTaskLines(page.body, id, status ? isClosed({ status }) : done);
    if (body != null) await store.updatePage(pageId, { body });
  }
}

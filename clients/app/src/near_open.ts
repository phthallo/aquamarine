// What becomes of an entry that this device reads as a task when an open task
// may cover it: the AI reads it, and is told of the open tasks first
// (crates/aquamarine-server/src/routes/ai/near_tasks.rs). Loaded when the
// write box takes focus, as today_tray.tsx and capture.ts load at startup.
import type { CaptureChat, CaptureMessage } from "./capture";
import type { Readings } from "./composer_readings";
import type { Store } from "./store";
import { captureAiAgreed, notesSealed, providerEndpoint } from "./suggest_setting";
import { isClosed } from "./task_status";
import { near_open } from "./wasm/aquamarine_wasm.js";

// One line, in lower case and without accents, as the server compares titles.
const fold = (title: string) => title.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("\n", " ").toLowerCase();

// Answers what gives the readings of a line in Today's box their pick: the
// journal, with the task it stands for in `instead`, when the AI can read the
// entry and an open task shares a word with it.
export async function nearOpen(store: Store) {
  const { generation } = store;
  const [settings, sealed] = await Promise.all([store.api.aiSettings(), notesSealed(store)]);
  const endpoint = providerEndpoint(settings);
  const canRead = () => !store.stale(generation) && store.aiEnabled && settings.ready && !store.offline && (!sealed || (!!endpoint && captureAiAgreed(store, endpoint)));
  return (read: Readings): Readings => {
    // A checkbox line asks for its task outright.
    if (read.fallback !== "task" || read.under?.length || !canRead()) return read;
    const tasks = read.task!.tasks;
    const mine = (id: string | null | undefined) => !id || id === store.me?.user.id;
    // The AI can't make a task repeat, and an open task of the member's is not
    // one for somebody else.
    if (tasks.some((t) => t.recurrence) || !read.assignees.every(mine)) return read;
    const open = [...store.tasks.values(), ...[...store.subtasks.values()].flat()].filter((t) => !isClosed(t) && mine(t.assignee_id)).map((t) => fold(t.title)).join("\n");
    return tasks.some((t) => near_open(fold(t.title), open)) ? { ...read, fallback: "journal", instead: read.fallback } : read;
  };
}

// No run reads the entry after all, so it becomes what the box read it as, in
// place of the words in the note.
export async function makeInstead(chat: CaptureChat, message: CaptureMessage) {
  if (!(await message.make!())) {
    message.plain = true;
    return chat.update(message);
  }
  await chat.unjournal(message.id);
  if (message.written) return;
  chat.drop(message);
  if (!message.failed) return;
  chat.unkeep(message);
  await chat.persist();
}

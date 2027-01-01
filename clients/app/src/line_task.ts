// "Make it a task" on a line of a day's note, loaded with the first press. The
// line stays in the note, and the task names it by its stamp.
import { changeTaskNotes, type CaptureMessage } from "./capture";
import { taskAttrs } from "./composer_readings";
import { LINK_LINE, linkWords } from "./journal_links";
import { addedTasks, silentUndo } from "./notify";
import { parseLine } from "./quick_parse";
import { captureLines } from "./store/shared";
import type { Store } from "./store";
import type { Task } from "./types";

// The server's limit.
const TITLE_MAX = 300;

export interface NoteLine {
  pageId: string;
  anchor: string;
  // The day it was written, which "tomorrow" in it counts from.
  day: string;
  text: string;
  // How many links to files it starts with, one to a line.
  files: number;
  message?: CaptureMessage | undefined;
}

// The links before the words go in the task's notes.
function parts(line: NoteLine) {
  const lines = line.text.split("\n");
  let from = 0;
  while (from < lines.length && (from < line.files || LINK_LINE.test(lines[from]!))) from++;
  return { links: lines.slice(0, from).join("\n"), words: linkWords(lines.slice(from).join("\n")).trim() };
}

// Makes one task of the line, its first line read as a typed task is and the
// rest in the notes. `line` is read again after each wait, as an upload can
// end under another name meanwhile. Answers its Undo, or null when the line
// has a task by now.
export async function makeLineTask(store: Store, line: () => NoteLine): Promise<(() => Promise<boolean>) | null> {
  const { generation } = store;
  const { words, links } = parts(line());
  const [first = "", ...rest] = (words || linkWords(links)).split("\n").filter((l) => l.trim());
  const said = captureLines(first)[0]?.text || first.trim();
  const read = taskAttrs(await parseLine(store, said, undefined, line().day));
  const now = line();
  const { pageId, anchor, message } = now;
  if (store.stale(generation) || store.captureChat.tasksOf({ pageId, anchor }).length) return null;
  const long = [...(read.title || said)];
  const notes = [long.length > TITLE_MAX && said, ...rest, parts(now).links].filter(Boolean).join("\n");
  const attrs: Partial<Task> = { ...read, title: long.slice(0, TITLE_MAX).join(""), ...(notes && { notes }), page_id: pageId, source_anchor: anchor };
  const task = await store.createTask(attrs);
  // A file still going up can get another name, which its link here takes too.
  if (message) message.madeTasks = [task.id];
  store.captureChat.lineTaken(pageId, anchor);
  const { text, undo, redo } = addedTasks(store, [task.id]);
  return silentUndo(text, undo, redo);
}

import { createEffect, createRoot } from "solid-js";
import type { Store } from "./store";
import type { Task } from "./types";
import { dayOf } from "./zone";
import { fmtDayLabel, localDay } from "./format";
import { isClosed } from "./task_status";
import { LIST_MARK, listText } from "./live_list";
import { linkedIn, listParts, readLines, sourceOf } from "./live_list_filter";
import { missingText, rowsOf, unreadText, useList } from "./screens/live_list";

// The live lists of an exported or printed note, with their rows as they are
// now and nothing to press.

const ROWS = 200;
// How long to wait for a collection that is still being read.
const WAIT_MS = 15_000;

function detail(store: Store, task: Task, project: string | undefined) {
  const day = (ymd: string) => fmtDayLabel(localDay(ymd), store.today?.date);
  return [
    task.scheduled_at ? day(dayOf(new Date(task.scheduled_at), store.timezone)) : "",
    task.due_on ? `due ${day(task.due_on)}` : "",
    task.project_id && task.project_id !== project ? store.projects.get(task.project_id)?.name ?? "" : ""
  ].filter(Boolean).join(", ");
}

function rows(store: Store, pageId: string, text: string): Promise<string[] | string> {
  const list = listText(text)!;
  const from = sourceOf(list.source);
  const host = { store, nav: { go() {}, task() {}, page() {} }, pageId: () => pageId };
  return new Promise((resolve) => createRoot((dispose) => {
    const { source, lines } = useList(host, from, (s) => readLines(store, listParts(store, from, s.fields, s.tags(), linkedIn(store, list.lines)), list));
    const answer = () => {
      clearTimeout(timer);
      const s = source();
      const items = rowsOf(host, from.kind, s, lines());
      const texts = items.slice(0, ROWS).map((item) => {
        const task = from.kind === "tasks" ? store.tasks.get(item.id) as Task | undefined : undefined;
        const more = task ? detail(store, task, lines().filter.project_id) : "";
        return `${task && isClosed(task) ? "✓ " : ""}${item.title}${more && ` (${more})`}`;
      });
      if (items.length > ROWS) texts.push(`${items.length - ROWS} more`);
      const failed = s.missing() ? missingText(s.missing()!) : s.failed?.error() || (lines().unread.length ? unreadText(lines().unread[0]) : "");
      resolve(failed || (texts.length ? texts : "Nothing matches these filters"));
      queueMicrotask(dispose);
    };
    const timer = setTimeout(answer, WAIT_MS);
    createEffect(() => { if (!source().loading()) answer(); });
  }));
}

// `html`, a note drawn with markedLists, with the rows of `lists` in it.
export async function withRows(store: Store, pageId: string, html: string, lists: string[]) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  await Promise.all(lists.map(async (text, at) => {
    const found = doc.querySelector(`[data-callout="${LIST_MARK}-${at}"]`);
    if (!found) return;
    const section = doc.createElement("section");
    const heading = doc.createElement("p");
    heading.append(Object.assign(doc.createElement("strong"), { textContent: listText(text)!.heading }));
    const got = await rows(store, pageId, text);
    const body = doc.createElement(typeof got === "string" ? "p" : "ul");
    if (typeof got === "string") body.textContent = got;
    else body.append(...got.map((row) => Object.assign(doc.createElement("li"), { textContent: row })));
    section.append(heading, body);
    found.replaceWith(section);
  }));
  return doc.body.innerHTML;
}

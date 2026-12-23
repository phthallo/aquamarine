import { Archive, CalendarDays, Check, Download, FolderInput, Tag, Trash2, X } from "lucide-solid";
import type { Store } from "../store";
import type { Page, Task } from "../types";
import { isClosed } from "../task_status";
import { isNoteOrCanvas } from "../page_kind";
import { noteTitle } from "../format";
import { attempt, deleteNote, undoNote } from "../notify";
import { confirm } from "../screens/confirm";
import { moveDestinations } from "../screens/page_tree";
import { addDays } from "../calendar";
import { endOfWeek, moveToDay, type Patch } from "../views/task_views";
import { SEPARATOR, type Action, type ActionGroup, type MenuEntry } from "./action";
import type { RecordRef } from "./selection";

// What the selection bar and a right-click on a selected row offer for
// several records at once. Each action is one write on the undo list,
// however many records it changes.
export interface BulkContext {
  store: Store;
  refs: RecordRef[];
  today: string;
  tz?: string | undefined;
  weekStart?: string | undefined;
  // Runs after an action has been taken, to end the selection.
  done: () => void;
}

const plural = (n: number, noun: string) => `${n} ${n === 1 ? noun : `${noun}s`}`;

// One undo for a set of changes, each undone and redone in turn.
function undoSet(text: string, steps: { undo: () => unknown; redo: () => unknown }[]) {
  if (!steps.length) return;
  undoNote(text, async () => { for (const s of steps) await s.undo(); }, async () => { for (const s of steps) await s.redo(); });
}

// The fields `patch` changes, as they are on `task` now.
const before = (task: Task, patch: Patch) => Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task] ?? null])) as Patch;

function updateTasks(store: Store, tasks: Task[], patchOf: (t: Task) => Patch | null, text: string) {
  return attempt(async () => {
    const steps: { undo: () => unknown; redo: () => unknown }[] = [];
    for (const task of tasks) {
      const patch = patchOf(task);
      if (!patch) continue;
      const old = before(task, patch);
      await store.updateTask(task.id, patch);
      steps.push({ undo: () => store.updateTask(task.id, old), redo: () => store.updateTask(task.id, patch) });
    }
    undoSet(text, steps);
  });
}

// Completing a repeating task makes its next occurrence, which a reopen
// would leave behind, so Undo reopens only the others (as finishTask does).
export function completeTasks(store: Store, tasks: Task[]) {
  const open = tasks.filter((t) => !isClosed(t));
  return attempt(async () => {
    for (const t of open) await store.completeTask(t.id);
    const undoable = open.filter((t) => !t.recurrence);
    undoSet(`Completed ${plural(open.length, "task")}`, undoable.map((t) => ({ undo: () => store.reopenTask(t.id), redo: () => store.completeTask(t.id) })));
  });
}

// As completeTasks, closing them as won't do.
export function skipTasks(store: Store, tasks: Task[]) {
  const open = tasks.filter((t) => !isClosed(t));
  return attempt(async () => {
    for (const t of open) await store.wontDoTask(t.id);
    const undoable = open.filter((t) => !t.recurrence);
    undoSet(`Marked ${plural(open.length, "task")} as won't do`, undoable.map((t) => ({ undo: () => store.reopenTask(t.id), redo: () => store.wontDoTask(t.id) })));
  });
}

// Deleted tasks are held back for the Undo window, as one delete is.
export function deleteTasks(store: Store, tasks: Task[]) {
  const held = tasks.map((t) => store.holdDelete("task", t.id));
  if (!held.length) return;
  deleteNote(`Deleted ${plural(held.length, "task")}`, {
    undo: () => { for (const h of held) h.undo(); },
    settled: Promise.all(held.map((h) => h.settled)).then(() => {})
  });
}

// Notes are archived and folders deleted, their contents moving up a level,
// as the tree's own Archive does. Published notes go offline, so that asks first.
export async function archivePages(store: Store, pages: Page[]) {
  const live = pages.filter((p) => p.publication?.live);
  if (live.length) {
    const ok = await confirm(`Archive ${plural(pages.length, "item")} and unpublish ${live.length === 1 ? `“${noteTitle(live[0])}”` : plural(live.length, "note")}?`, {
      body: "Restoring from Archived puts them back online.", action: "Archive and unpublish", danger: true
    });
    if (!ok) return false;
  }
  const options = { confirmTakedown: live.length > 0 };
  return attempt(async () => {
    const steps: { undo: () => unknown; redo: () => unknown }[] = [];
    for (const p of pages) {
      const children = isNoteOrCanvas(p) ? [] : [...store.pages.values()].filter((c) => c.parent_id === p.id && !c.archived_at).map((c) => c.id);
      const up = p.parent_id ?? null;
      await store.archivePage(p.id, options);
      steps.push({
        undo: async () => {
          await store.restorePage(p.id);
          for (const id of children) if ((store.pages.get(id)?.parent_id ?? null) === up) store.movePage(id, p.id);
        },
        redo: () => store.archivePage(p.id, options)
      });
    }
    undoSet(pages.every(isNoteOrCanvas) ? `Archived ${plural(pages.length, "note")}` : `Deleted ${plural(pages.length, "item")}`, steps);
  });
}

export function movePages(store: Store, pages: Page[], parentId: string | null, label: string) {
  const steps: { undo: () => unknown; redo: () => unknown }[] = [];
  for (const p of pages) {
    const from = p.parent_id ?? null;
    store.movePage(p.id, parentId);
    if ((store.pages.get(p.id)?.parent_id ?? null) !== from) steps.push({ undo: () => store.movePage(p.id, from), redo: () => store.movePage(p.id, parentId) });
  }
  undoSet(`Moved ${plural(steps.length, pages.every(isNoteOrCanvas) ? "note" : "item")} to ${label}`, steps);
}

// The day presets of "Set date". A scheduled task keeps its clock time.
function dateActions(c: BulkContext, tasks: Task[], run: (fn: () => unknown) => () => void): Action[] {
  const nextWeek = addDays(endOfWeek(c.today, c.weekStart ?? "monday"), 1);
  const to = (label: string, day: string): Action => ({
    label, run: run(() => updateTasks(c.store, tasks, (t) => moveToDay(t, day, c.tz), `Moved ${plural(tasks.length, "task")} to ${label.toLowerCase()}`))
  });
  return [
    to("Today", c.today),
    to("Tomorrow", addDays(c.today, 1)),
    to("Next week", nextWeek),
    { label: "No date", run: run(() => updateTasks(c.store, tasks, (t) => (t.due_on || t.scheduled_at ? { due_on: null, scheduled_at: null } : null), `Took the date off ${plural(tasks.length, "task")}`)) }
  ];
}

function taskActions(c: BulkContext, tasks: Task[], run: (fn: () => unknown) => () => void): MenuEntry[] {
  const { store } = c;
  const n = tasks.length;
  const projects: ActionGroup = {
    label: "Move to", glyph: FolderInput,
    items: [
      ...store.projectList.map((p) => ({ label: p.name, run: run(() => updateTasks(store, tasks, (t) => (t.project_id === p.id ? null : { project_id: p.id }), `Moved ${plural(n, "task")} to ${p.name}`)) })),
      { label: "No project", run: run(() => updateTasks(store, tasks, (t) => (t.project_id ? { project_id: null } : null), `Took ${plural(n, "task")} out of their project`)) }
    ]
  };
  const names = [...new Set([...store.tasks.values()].flatMap((t) => t.tags ?? []))].filter((name) => !store.heldTags.has(name)).sort();
  const tags: ActionGroup = {
    label: "Tag", glyph: Tag,
    items: names.map((name) => ({
      label: `#${name}`,
      run: run(() => updateTasks(store, tasks, (t) => (t.tags?.includes(name) ? null : { tags: [...(t.tags ?? []), name] }), `Tagged ${plural(n, "task")} #${name}`))
    }))
  };
  const open = tasks.some((t) => !isClosed(t));
  return [
    ...(open ? [{ label: "Complete", glyph: Check, run: run(() => completeTasks(store, tasks)) },
      { label: "Won't do", glyph: X, run: run(() => skipTasks(store, tasks)) }] : []),
    projects,
    ...(names.length ? [tags] : []),
    { label: "Set date", glyph: CalendarDays, items: dateActions(c, tasks, run) },
    {
      label: "Export", glyph: Download,
      items: ([["CSV", "csv"], ["Markdown", "md"], ["Calendar (.ics)", "ics"]] as const).map(([label, format]) => ({
        label, run: run(() => attempt(async () => (await import("../exports")).exportTasks(store, tasks, format, "Tasks")))
      }))
    },
    SEPARATOR,
    { label: "Delete", glyph: Trash2, danger: true, run: run(() => deleteTasks(store, tasks)) }
  ];
}

function pageActions(c: BulkContext, pages: Page[], run: (fn: () => unknown) => () => void): MenuEntry[] {
  const { store } = c;
  // Places every selected page may go: none of them is moved into itself
  // or into a folder it holds.
  const ids = new Set(pages.map((p) => p.id));
  const inside = (id: string | null) => {
    for (let at = id ? store.pages.get(id) : undefined; at; at = at.parent_id ? store.pages.get(at.parent_id) : undefined) if (ids.has(at.id)) return true;
    return false;
  };
  const places = moveDestinations(store, null).filter((d) => !inside(d.id));
  const notes = pages.every(isNoteOrCanvas);
  return [
    ...(pages.some((p) => p.kind === "section") ? [] : [{
      label: "Move to", glyph: FolderInput,
      items: places.map((d) => ({ label: d.label, run: run(() => movePages(store, pages, d.id, d.label)) }))
    } satisfies ActionGroup]),
    ...(notes ? [{ label: "Export as Markdown", glyph: Download, run: run(() => attempt(async () => (await import("../exports")).exportNotes(store, pages.map((p) => p.id)))) }] : []),
    SEPARATOR,
    { label: notes ? "Archive" : "Delete", glyph: notes ? Archive : Trash2, run: run(() => archivePages(store, pages)) }
  ];
}

// The actions every selected record takes. A selection of tasks and notes
// together has none: no write means the same for both.
export function bulkActions(c: BulkContext): MenuEntry[] {
  const run = (fn: () => unknown) => () => { c.done(); void fn(); };
  const kinds = new Set(c.refs.map((r) => r.kind));
  if (kinds.size !== 1) return [];
  if (kinds.has("task")) {
    const tasks = c.refs.map((r) => c.store.tasks.get(r.id)).filter((t): t is Task => !!t);
    return tasks.length ? taskActions(c, tasks, run) : [];
  }
  if (kinds.has("page")) {
    const pages = c.refs.map((r) => c.store.pages.get(r.id)).filter((p): p is Page => !!p);
    return pages.length ? pageActions(c, pages, run) : [];
  }
  return [];
}

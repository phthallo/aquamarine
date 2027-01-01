// Writes the ticked rows of a change set, and takes them back as a whole.
// Attachments go up first so the notes can point at the names a clash gave
// them; then folders and notes, outer ones first, in batches (sealed on this
// device where notes are encrypted); then projects, tasks with their
// subtasks, routines and workflows through the usual writes; saved views
// last, in one write to the member's preference.
import { renameLinks } from "../attachments";
import { madeTask, Partly } from "../notify";
import { pageEditedSince } from "../page_edits";
import { freeColor } from "../project_colors";
import type { Store } from "../store";
import { addViews, removeViews } from "../views/generic/saved";
import type { NewPage } from "../store/imports";
import type { Project, Routine } from "../types";
import { foldersFor, type ChangeSetPlan, type Parent } from "./plan";

export interface Applied {
  // Pages in the order written, folders included.
  pages: string[];
  notes: string[];
  projects: string[];
  tasks: string[];
  routines: string[];
  workflows: string[];
  views: string[];
  files: { added: number; failed: number };
}

// Sets up an extension's workflow; answers the workflow's id.
export type EnsureWorkflow = (extension: string, id: string) => Promise<string>;

export async function applyPlan(store: Store, plan: ChangeSetPlan, ticked: string[], ensure?: EnsureWorkflow): Promise<Applied> {
  const keep = new Set(ticked);
  const done: Applied = { pages: [], notes: [], projects: [], tasks: [], routines: [], workflows: [], views: [], files: { added: 0, failed: 0 } };
  const rows = plan.rows.filter((r) => keep.has(r.id));
  const notes = rows.flatMap((r) => { const w = plan.writes.get(r.id); return w?.kind === "note" ? [w] : []; });

  if (notes.length && plan.attachments.length) {
    const { placed, added, failed } = await store.importFiles(plan.attachments);
    done.files = { added, failed };
    for (const note of notes) note.body = renameLinks(note.body, note.note.path, placed, note.note.links);
  }
  const folders = foldersFor(plan, keep);
  const idOf = (parent: Parent): string | null => {
    if (!parent) return null;
    if ("page" in parent) return parent.page;
    if ("folder" in parent) return plan.folders.get(parent.folder)!.id;
    const write = plan.writes.get(parent.note);
    return write?.kind === "note" ? write.id : null;
  };
  const pages: NewPage[] = [
    ...folders.map((f) => ({ id: f.id, title: f.title, body: "", kind: f.kind, parent_id: idOf(f.parent) })),
    ...notes.map((n) => ({ id: n.id, title: n.title, body: n.body, kind: n.note.canvas ? "canvas" as const : "page" as const, parent_id: idOf(n.parent), ...(n.note.template && { template: true }), ...(n.note.icon && { icon: n.note.icon }) }))
  ];
  if (pages.length) {
    const written = await store.writePages(pages);
    done.pages = written.map((p) => p.id);
    const noteIds = new Set(notes.map((n) => n.id));
    done.notes = done.pages.filter((id) => noteIds.has(id));
  }

  const projects = new Map<string, string>();
  for (const r of rows) {
    const w = plan.writes.get(r.id);
    if (w?.kind !== "project") continue;
    const project = await store.createProject({ name: w.project.name, color: freeColor(store), imported: true });
    projects.set(r.id, project.id);
    done.projects.push(project.id);
  }
  for (const r of rows) {
    const w = plan.writes.get(r.id);
    if (w?.kind !== "task") continue;
    const t = w.task;
    const project_id = !w.project ? null : "id" in w.project ? w.project.id : projects.get(w.project.row) ?? null;
    const task = await store.createTask({
      title: t.title, tags: t.tags, project_id,
      ...(t.notes && { notes: t.notes }), ...(t.due_on && { due_on: t.due_on }), ...(t.snoozed_until && { snoozed_until: t.snoozed_until })
    });
    done.tasks.push(task.id);
    for (const step of t.checklist) {
      const sub = await store.createTask({ title: step.title, parent_id: task.id, tags: [] });
      if (step.done) await store.completeTask(sub.id);
    }
    if (t.done) await store.completeTask(task.id);
  }
  for (const r of rows) {
    const w = plan.writes.get(r.id);
    if (w?.kind !== "routine") continue;
    const routine = await store.createRoutine({ name: w.routine.name, days: w.routine.days, steps_attributes: w.routine.steps.map((s) => ({ name: s.name, estimated_seconds: s.estimated_seconds })) });
    done.routines.push(routine.id);
  }
  for (const r of rows) {
    const w = plan.writes.get(r.id);
    if (w?.kind !== "workflow" || !ensure) continue;
    done.workflows.push(await ensure(w.workflow.extension, w.workflow.id));
  }
  const views = rows.flatMap((r) => { const w = plan.writes.get(r.id); return w?.kind === "view" ? [w.view.view] : []; });
  if (views.length) done.views = await addViews(store, views);
  return done;
}

// What a person sets in a project or a routine. The server fills the rest in.
const ofProject = (p: Project) => [p.name.trim(), p.color, p.keyword || "", p.page_id ?? "", p.other_names ?? []];
const ofRoutine = (r: Routine) => [r.name.trim(), r.color, r.icon || "", r.finish_by || "", [...(r.days ?? [])].sort(), (r.steps ?? []).map((s) => [s.name.trim(), s.icon || "", s.estimated_seconds, !!s.optional, s.page_id ?? ""])];

function editedSince<T>(read: () => T | undefined, parts: (record: T) => unknown[]) {
  const text = () => { const record = read(); return record && JSON.stringify(parts(record)); };
  const made = text();
  return () => { const now = text(); return !!now && now !== made; };
}

// Called right after `applyPlan`: answers how to take back what it made,
// notes before the folders that hold them, inner ones first. What was edited
// since stays: a task, also with a subtask added since, with its project, and
// a note with the folders it is in. Workflows are paused, as only
// uninstalling an extension deletes its workflows. Files added as attachments
// stay; a later import of the same files adds nothing.
export function undoApplied(store: Store, done: Applied, text: string, pauseWorkflow?: (id: string) => Promise<unknown>) {
  const tasks = done.tasks.map((id) => madeTask(store, id));
  const projectsMade = done.projects.map((id) => ({ id, edited: editedSince(() => store.projects.get(store.serverId(id)), ofProject) }));
  const routines = done.routines.map((id) => ({ id, edited: editedSince(() => store.routines.get(store.serverId(id)), ofRoutine) }));
  const pages = done.pages.map((id) => ({ id, edited: pageEditedSince(store, id) }));
  return async () => {
    const projectOf = (t: { id: string }) => store.serverId(store.tasks.get(store.serverId(t.id))?.project_id ?? "");
    const projects = new Map(tasks.map((t) => [t, projectOf(t)]));
    const { deleted } = await store.deleteMadeTasks(tasks.filter((t) => !t.edited()));
    const gone = new Set(deleted);
    const kept = { task: tasks.filter((t) => !gone.has(t)), routine: routines.filter((r) => r.edited()), project: projectsMade.filter((p) => p.edited()), note: pages.filter((p) => p.edited()) };
    const used = new Set([...kept.task.map(projectOf), ...kept.project.map((p) => store.serverId(p.id))]);
    for (const id of done.workflows) await pauseWorkflow?.(id);
    for (const r of routines) if (!kept.routine.includes(r)) await store.deleteRoutine(store.serverId(r.id));
    for (const id of done.projects.map((p) => store.serverId(p))) {
      if (!used.has(id)) await store.deleteProject(id, tasks.filter((t) => store.serverId(projects.get(t)!) === id).map((t) => store.serverId(t.id)));
    }
    const held = new Set<string>();
    for (const { id } of kept.note) {
      for (let at: string | null | undefined = store.serverId(id); at && !held.has(at); at = store.pages.get(at)?.parent_id) held.add(at);
    }
    for (const id of [...done.pages].reverse()) if (!held.has(store.serverId(id))) await store.archivePage(id);
    await removeViews(store, done.views);
    const units = Object.entries(kept).filter(([, list]) => list.length);
    return new Partly(units.reduce((n, [, list]) => n + list.length, 0), text, units.length > 1 ? "record" : units[0]?.[0]);
  };
}

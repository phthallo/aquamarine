// Writes the ticked rows of a change set, and takes them back as a whole.
// Attachments go up first so the notes can point at the names a clash gave
// them; then folders and notes, outer ones first, in batches (sealed on this
// device where notes are encrypted); then projects, tasks with their
// subtasks, routines and workflows through the usual writes; saved views
// last, in one write to the member's preference.
import { renameLinks } from "../attachments";
import { madeTask, Partly } from "../notify";
import { freeColor } from "../project_colors";
import type { Store } from "../store";
import { addViews, removeViews } from "../views/generic/saved";
import type { NewPage } from "../store/imports";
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

// Called right after `applyPlan`: answers how to take back what it made,
// notes before the folders that hold them, inner ones first. A task edited
// since, or with a subtask added since, stays, with its project. Workflows are
// paused, as only uninstalling an extension deletes its workflows. Files added
// as attachments stay; a later import of the same files adds nothing.
export function undoApplied(store: Store, done: Applied, text: string, pauseWorkflow?: (id: string) => Promise<unknown>) {
  const tasks = done.tasks.map((id) => madeTask(store, id));
  return async () => {
    const projectOf = (t: { id: string }) => store.serverId(store.tasks.get(store.serverId(t.id))?.project_id ?? "");
    const projects = new Map(tasks.map((t) => [t, projectOf(t)]));
    const { deleted } = await store.deleteMadeTasks(tasks.filter((t) => !t.edited()));
    const kept = tasks.filter((t) => !deleted.includes(t));
    const used = new Set(kept.map(projectOf));
    for (const id of done.workflows) await pauseWorkflow?.(id);
    for (const id of done.routines) await store.deleteRoutine(store.serverId(id));
    for (const id of done.projects.map((p) => store.serverId(p))) {
      if (!used.has(id)) await store.deleteProject(id, tasks.filter((t) => store.serverId(projects.get(t)!) === id).map((t) => store.serverId(t.id)));
    }
    for (const id of [...done.pages].reverse()) await store.archivePage(id);
    await removeViews(store, done.views);
    return new Partly(kept.length, text);
  };
}

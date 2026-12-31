// A preview as one change set: a row per note, project, task, routine,
// workflow and saved view it would add, matched against the workspace as an import always
// has been. A note whose title is already in the same place with the same
// text adds nothing; with other text it comes in as "Title (imported)"
// beside it. Folders are made only for the notes that are kept, and a note
// inside another note of the import depends on it, so unticking the outer
// one unticks the notes inside.
import type { AiAction, Page, Project, Routine, Task } from "../types";
import { isNote } from "../page_kind";
import { renameLinks, type Placed } from "../attachments";
import type { SavedView } from "../views/generic/types";
import type { ImportPreview, PlannedNote, PlannedProject, PlannedRoutine, PlannedTask, PlannedView, PlannedWorkflow, Rejected, SourceFile } from "./types";

// What the import is placed in, as the workspace has it now.
export interface Workspace {
  pages: Page[];
  // The text of a note the bulk load left without one.
  body(page: Page): Promise<string | undefined>;
  // The names of the import's files that are here already, and whether a file
  // of that name is.
  placed?(files: SourceFile[]): Promise<Placed>;
  hasFile?(name: string): Promise<boolean>;
  tasks: Task[];
  projects: Project[];
  routines: Routine[];
  // Workflows already set up, as "<extension>/<id>".
  workflows: string[];
  // The folder daily notes are made in.
  dailyFolder: string;
  // The member's saved views, which a blueprint's views match against.
  views?: SavedView[];
}

// Saved views a member may keep (views/generic/saved.ts).
const MAX_VIEWS = 100;

// Where a new page goes: an existing page, a folder the import makes, or a
// note the import makes; null for the top level.
export type Parent = { page: string } | { folder: string } | { note: string } | null;

export interface PlannedFolder { key: string; id: string; title: string; parent: Parent; kind: "folder" | "page" }

export type Write =
  | { kind: "note"; id: string; title: string; body: string; parent: Parent; copy: boolean; note: PlannedNote }
  | { kind: "project"; project: PlannedProject }
  | { kind: "task"; task: PlannedTask; project: { id: string } | { row: string } | null }
  | { kind: "routine"; routine: PlannedRoutine }
  | { kind: "workflow"; workflow: PlannedWorkflow }
  | { kind: "view"; view: PlannedView };

export interface ChangeSetPlan {
  source: string;
  rows: AiAction[];
  writes: Map<string, Write>;
  folders: Map<string, PlannedFolder>;
  // Notes, tasks and the rest already in the workspace as they are.
  unchanged: number;
  rejected: Rejected[];
  // A line for each saved view left out, saying why.
  refused: string[];
  attachments: SourceFile[];
}

// "Plan (imported)", then "Plan (imported 2)", within 200 characters.
export function copyTitle(base: string, n: number) {
  const suffix = n === 1 ? " (imported)" : ` (imported ${n})`;
  return Array.from(base).slice(0, 200 - suffix.length).join("") + suffix;
}

const quote = (text: string) => `“${text || "Untitled"}”`;

function row(id: string, tool: string, summary: string, title: string, dependsOn: string[] = []): AiAction {
  return {
    id, tool, summary, arguments: { title }, status: "proposed", error: null, remote: false, server: null,
    undoable: true, client: null, created_at: new Date().toISOString(), ...(dependsOn.length && { depends_on: dependsOn })
  };
}

const parentId = (parent: Parent) => (!parent ? "" : "page" in parent ? parent.page : "folder" in parent ? `f:${parent.folder}` : `n:${parent.note}`);

export async function toChangeSet(preview: ImportPreview, ws: Workspace): Promise<ChangeSetPlan> {
  const plan: ChangeSetPlan = { source: preview.source, rows: [], writes: new Map(), folders: new Map(), unchanged: 0, rejected: [...preview.rejected], refused: [...preview.refused], attachments: preview.attachments };
  const key = (parent: Parent, title: string) => `${parentId(parent)}\n${title.trim().toLowerCase()}`;
  // What a path segment can be: a folder, section or note, existing or
  // planned, with the rows of the planned notes it sits in.
  const containers = new Map<string, { parent: Parent; kind: "folder" | "page"; deps: string[] }>();
  // Notes by place and title, to match an imported note against.
  const notes = new Map<string, { page?: Page; body?: string }>();
  for (const p of ws.pages) {
    if (p.archived_at || p.kind === "canvas") continue;
    const at: Parent = p.parent_id ? { page: p.parent_id } : null;
    const k = key(at, p.title ?? "");
    if (!containers.has(k)) containers.set(k, { parent: { page: p.id }, kind: isNote(p) ? "page" : "folder", deps: [] });
    if (isNote(p) && !notes.has(k)) notes.set(k, { page: p });
  }
  // An earlier import wrote its links by the names its files have here. The
  // files are compared once, and only for a note that is here with other text.
  let here: Promise<Placed> | undefined;
  const asWritten = async (note: PlannedNote) => {
    if (!preview.attachments.length || !ws.placed) return note.body;
    return renameLinks(note.body, note.path, await (here ??= ws.placed(preview.attachments)), note.links);
  };
  let n = 0;
  const rowId = (kind: string) => `import:${kind}:${++n}`;

  for (const note of preview.notes) {
    let parent: Parent = null;
    let parentKind: "folder" | "page" = "folder";
    // Every planned note this one sits in, however deep.
    let dependsOn: string[] = [];
    for (const name of note.daily ? [ws.dailyFolder, ...note.folders] : note.folders) {
      const k = key(parent, name);
      let found = containers.get(k);
      if (!found) {
        // A folder cannot sit in a note, so inside one an empty note holds the rest.
        const kind: "folder" | "page" = parentKind === "page" ? "page" : "folder";
        const folder: PlannedFolder = { key: k, id: crypto.randomUUID(), title: name, parent, kind };
        plan.folders.set(k, folder);
        containers.set(k, (found = { parent: { folder: k }, kind, deps: dependsOn }));
      }
      parent = found.parent;
      parentKind = found.kind;
      dependsOn = found.deps;
    }
    // The note of that title here when it has the same text, else the first
    // free or identical "Title (imported)", "Title (imported 2)"…
    let title = note.title;
    let copy = false;
    let same = false;
    for (let i = 1; ; i++) {
      const existing = notes.get(key(parent, title));
      if (!existing) break;
      const text = existing.body ?? (existing.page ? existing.page.body ?? (await ws.body(existing.page)) : undefined);
      if (text === note.body || (existing.page && text === (await asWritten(note)))) { same = true; break; }
      title = copyTitle(note.title, i);
      copy = true;
    }
    if (same) { plan.unchanged++; continue; }
    const id = rowId("note");
    const pageId = crypto.randomUUID();
    const summary = copy ? `Add note ${quote(title)} beside ${quote(note.title)}` : `Add note ${quote(title)}`;
    plan.rows.push(row(id, "notes_create", summary, title, dependsOn));
    plan.writes.set(id, { kind: "note", id: pageId, title, body: note.body, parent, copy, note });
    const k = key(parent, title);
    notes.set(k, { body: note.body });
    if (!containers.has(k)) containers.set(k, { parent: { note: id }, kind: "page", deps: [...dependsOn, id] });
  }

  const gone = new Set<string>();
  for (const { path, byName } of preview.notes.flatMap((note) => note.missing ?? [])) {
    const name = path.split("/").pop()!.toLowerCase();
    if (gone.has(path.toLowerCase()) || (byName && (await ws.hasFile?.(name)))) continue;
    gone.add(path.toLowerCase());
    plan.rejected.push({ path, reason: "not-found" });
  }

  const projectRows = new Map<string, { id: string } | { row: string }>();
  for (const project of preview.projects) {
    const found = ws.projects.find((p) => !p.archived_at && p.name.trim().toLowerCase() === project.name.trim().toLowerCase());
    if (found) { projectRows.set(project.key, { id: found.id }); plan.unchanged++; continue; }
    const id = rowId("project");
    plan.rows.push(row(id, "projects_create", `Add project ${quote(project.name)}`, project.name));
    plan.writes.set(id, { kind: "project", project });
    projectRows.set(project.key, { row: id });
  }
  const open = new Set(ws.tasks.filter((t) => t.parent_id == null).map((t) => `${t.project_id ?? ""}\n${t.title.trim().toLowerCase()}`));
  for (const task of preview.tasks) {
    const project = task.project ? projectRows.get(task.project) ?? null : null;
    if (project && "id" in project && open.has(`${project.id}\n${task.title.trim().toLowerCase()}`)) { plan.unchanged++; continue; }
    if (!project && open.has(`\n${task.title.trim().toLowerCase()}`)) { plan.unchanged++; continue; }
    const id = rowId("task");
    plan.rows.push(row(id, "tasks_create", `Add task ${quote(task.title)}`, task.title, project && "row" in project ? [project.row] : []));
    plan.writes.set(id, { kind: "task", task, project });
  }
  for (const routine of preview.routines) {
    if (ws.routines.some((r) => !r.archived_at && r.name.trim().toLowerCase() === routine.name.trim().toLowerCase())) { plan.unchanged++; continue; }
    const id = rowId("routine");
    plan.rows.push(row(id, "routines_create", `Add routine ${quote(routine.name)}`, routine.name));
    plan.writes.set(id, { kind: "routine", routine });
  }
  for (const workflow of preview.workflows) {
    if (ws.workflows.includes(`${workflow.extension}/${workflow.id}`)) { plan.unchanged++; continue; }
    const id = rowId("workflow");
    plan.rows.push(row(id, "workflows_create", `Add workflow ${quote(workflow.name)}`, workflow.name));
    plan.writes.set(id, { kind: "workflow", workflow });
  }
  // A view already saved under the same name and source is left alone.
  const views = ws.views ?? [];
  let room = MAX_VIEWS - views.length;
  for (const planned of preview.views) {
    const { name, source } = planned.view;
    const same = (s: SavedView["source"]) => s.kind === source.kind && (s.kind !== "records" || (source.kind === "records" && s.extension === source.extension && s.collection === source.collection));
    if (views.some((v) => v.name.trim().toLowerCase() === name.toLowerCase() && same(v.source))) { plan.unchanged++; continue; }
    if (room-- <= 0) { plan.refused.push(`Saved view ${quote(name)} left out: you have ${MAX_VIEWS} saved views.`); continue; }
    const id = rowId("view");
    plan.rows.push(row(id, "views_create", `Add saved view ${quote(name)}`, name));
    plan.writes.set(id, { kind: "view", view: planned });
  }
  return plan;
}

// The folders the kept notes need, outer ones first.
export function foldersFor(plan: ChangeSetPlan, kept: Iterable<string>): PlannedFolder[] {
  const needed = new Map<string, PlannedFolder>();
  const add = (parent: Parent) => {
    if (!parent || !("folder" in parent)) return;
    const folder = plan.folders.get(parent.folder)!;
    if (needed.has(folder.key)) return;
    add(folder.parent);
    needed.set(folder.key, folder);
  };
  for (const id of kept) {
    const write = plan.writes.get(id);
    if (write?.kind === "note") add(write.parent);
  }
  return [...needed.values()];
}

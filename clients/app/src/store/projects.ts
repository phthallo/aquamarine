import { ApiError } from "../api";
import type { Project, Routine, RoutineAttrs } from "../types";
import { localId, localRoutine } from "./shared";
import { StoreImports } from "./imports";

export abstract class StoreProjects extends StoreImports {
  async createProject(attrs: Partial<Project>) {
    const project: Project = { color: "gray", keyword: null, archived_at: null, position: this.projects.size, ...attrs, id: localId(), updated_at: new Date().toISOString() } as Project;
    this.projects.set(project.id, project);
    this.enqueue({ kind: "project.create", id: project.id, uid: crypto.randomUUID(), attrs });
    return project;
  }

  async updateProject(id: string, attrs: Partial<Project>) {
    const project = this.patchProject(id, attrs);
    this.enqueue({ kind: "project.update", id, attrs });
    return project;
  }

  async archiveProject(id: string) {
    const project = this.patchProject(id, { archived_at: new Date().toISOString() });
    this.enqueue({ kind: "project.archive", id });
    return project;
  }

  async restoreProject(id: string) {
    const project = this.patchProject(id, { archived_at: null });
    this.enqueue({ kind: "project.restore", id });
    return project;
  }

  // Tasks keep existing without the project; the server clears their project_id.
  // `unless`: tasks being deleted, and the project stays if the server
  // refuses one of those.
  async deleteProject(id: string, unless?: string[]) {
    this.projects.delete(id);
    for (const task of this.tasks.values()) if (task.project_id === id) this.tasks.set(task.id, { ...task, project_id: null });
    this.enqueueDelete({ kind: "project.delete", id, ...(unless?.length && { unless }) });
  }

  // Puts the active projects in the order of `ids`.
  async reorderProjects(ids: string[]) {
    ids.forEach((id, index) => { this.patchProject(id, { position: index }); });
    this.enqueue({ kind: "project.reorder", ids });
  }

  protected patchProject(id: string, attrs: Partial<Project>): Project {
    const known = this.projects.get(id);
    const project = { ...(known || { id, name: "" }), ...attrs, id, updated_at: new Date().toISOString() } as Project;
    if (known) this.projects.set(id, project);
    return project;
  }

  async createRoutine(attrs: RoutineAttrs) {
    const routine: Routine = {
      color: "blue", days: [], archived_at: null, position: this.routines.size,
      ...localRoutine(attrs, []), id: localId(), updated_at: new Date().toISOString()
    } as Routine;
    this.routines.set(routine.id, routine);
    this.enqueue({ kind: "routine.create", id: routine.id, uid: crypto.randomUUID(), attrs });
    return routine;
  }

  async updateRoutine(id: string, attrs: RoutineAttrs) {
    const routine = this.patchRoutine(id, localRoutine(attrs, this.routines.get(id)?.steps || []));
    this.enqueue({ kind: "routine.update", id, attrs });
    return routine;
  }

  async archiveRoutine(id: string) {
    const routine = this.patchRoutine(id, { archived_at: new Date().toISOString() });
    this.enqueue({ kind: "routine.archive", id });
    return routine;
  }

  async restoreRoutine(id: string) {
    const routine = this.patchRoutine(id, { archived_at: null });
    this.enqueue({ kind: "routine.restore", id });
    return routine;
  }

  // Its runs go with it.
  async deleteRoutine(id: string) {
    this.routines.delete(id);
    this.enqueueDelete({ kind: "routine.delete", id });
  }

  // Fetches a routine the first sync has not brought yet. Null when the
  // server no longer has it.
  async loadRoutine(id: string): Promise<Routine | null> {
    const known = this.routines.get(id);
    if (known) return known;
    try {
      const { running_run_id: _, ...routine } = await this.api.routine(id);
      // The sync may have brought it meanwhile, with newer local edits.
      if (!this.routines.has(id)) {
        this.routines.set(id, routine);
        this.changed();
      }
      return this.routines.get(id)!;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) return null;
      throw e;
    }
  }

  protected patchRoutine(id: string, attrs: Partial<Routine>): Routine {
    const known = this.routines.get(id);
    const routine = { ...(known || { id, name: "" }), ...attrs, id, updated_at: new Date().toISOString() } as Routine;
    if (known) this.routines.set(id, routine);
    return routine;
  }
}

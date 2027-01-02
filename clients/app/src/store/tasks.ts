import type { JournalSource, Task, TaskTime } from "../types";
import type { AutoplanPlacement } from "../types";
import { ApiError, Superseded } from "../api";
import { EditedSince, Refused } from "../notify";
import { isLocal, localId, captureLines, headingContext } from "./shared";
import { StoreCalendar } from "./calendar";
import { isClosed } from "../task_status";
import { restoredFields } from "../task_restore";
import { timeEdits, timeId } from "../task_times";

export abstract class StoreTasks extends StoreCalendar {
  // One task per line the server will make, so an unsent capture of a list
  // shows as that list. The server's answer replaces them in order.
  // `id`: a local id picked before, for the first of them.
  async capture(text: string, from?: JournalSource, id = localId()) {
    const lines = captureLines(text);
    const made: Task[] = (lines.length ? lines : [{ text, heading: null }]).map(({ text: title, heading }, i) => {
      const context = headingContext(heading, this.projectList);
      return {
        id: i ? localId() : id, title, status: "inbox", position: 1e9, created_at: new Date().toISOString(), page_id: from?.pageId ?? null, source_anchor: from?.anchor ?? null,
        tags: context && "tag" in context ? [context.tag] : [],
        ...(context && "project_id" in context && { project_id: context.project_id })
      };
    });
    for (const task of made) this.tasks.set(task.id, task);
    const more = made.slice(1).map((t) => t.id);
    this.enqueue({ kind: "capture", id: made[0].id, uid: crypto.randomUUID(), text, ...(from && { from }), ...(more.length && { more }) });
    return made;
  }

  // `madeFrom`: the tasks and events whose text it takes over, deleted ones too.
  // `id`: a local id picked before, for its subtasks to name. `uid`: the id the
  // server gives it, so that the same task made twice is one.
  async createTask({ id = localId(), ...attrs }: Partial<Task>, madeFrom: string[] = [], uid: string = crypto.randomUUID()) {
    // A parent made on this device has no subtasks but those added here.
    const own = !!attrs.parent_id && isLocal(attrs.parent_id);
    if (attrs.parent_id) attrs.parent_id = this.serverId(attrs.parent_id);
    const task: Task = { status: "inbox", position: 1e9, tags: [], ...attrs, id, created_at: new Date().toISOString() } as Task;
    // Subtasks stay out of the map, as in the change feed; their parent's
    // editor loads them from the server.
    if (task.parent_id == null) this.tasks.set(task.id, task);
    else if (own) this.subtasks.set(task.parent_id, [...(this.subtasks.get(task.parent_id) ?? []), task]);
    else this.keepSubtask(task);
    this.enqueue({ kind: "task.create", id: task.id, uid, attrs, ...this.sources(task.id, madeFrom) });
    return task;
  }

  // `editedNotes`: the notes the change started from, when the store may have
  // newer ones by now. `whenRefused` runs if the server refuses the change.
  // A `scheduled_at` or `duration_minutes` is of the time `time_id`, else of
  // the next one.
  async updateTask(id: string, { time_id, this_one_only, ...attrs }: Partial<Task>, editedNotes?: string, whenRefused?: () => void): Promise<Task> {
    const known = this.knownTask(id);
    const time = time_id ?? (known?.scheduled_at && ("scheduled_at" in attrs || "duration_minutes" in attrs) ? timeId(known) : undefined);
    if (known && (time ? known.other_times?.length || time !== timeId(known) : attrs.scheduled_at && known.other_times?.length)) {
      return (await timeEdits()).updateTime(this.store, known, time, attrs, editedNotes, whenRefused);
    }
    const baseNotes = editedNotes ?? (known && (known.notes ?? ""));
    // The server plans or unplans an open task to match its time.
    const planned = attrs.scheduled_at !== undefined && !attrs.status && !this.closed(id);
    const task = this.patchTask(id, planned ? { ...attrs, status: attrs.scheduled_at ? "planned" : "inbox" } : attrs);
    // The time that was changed, if another is the next one when this is sent.
    if (time) attrs = { ...attrs, time_id: time, ...(this_one_only && { this_one_only }) } as Partial<Task>;
    this.enqueue({ kind: "task.update", id, attrs, ...(attrs.notes !== undefined && baseNotes !== undefined && { base_notes: baseNotes }) }, whenRefused);
    return task;
  }

  // Changes one of a task's times, adds it, or without `set` removes it.
  async changeTime(id: string, time: string, set: Partial<TaskTime> | null, add = false) {
    const { withTime } = await timeEdits();
    id = this.serverId(id);
    const known = this.knownTask(id);
    const task = this.patchTask(id, known ? withTime(known, time, set, add) : {});
    this.enqueue({ kind: "task.time", id, time, set, add });
    return task;
  }

  // A task or subtask on this device.
  knownTask(id: string) {
    return this.tasks.get(id) ?? [...this.subtasks.values()].flat().find((t) => t.id === id);
  }

  protected closed(id: string) {
    const known = this.knownTask(id);
    return !!known && isClosed(known);
  }

  async completeTask(id: string) {
    const task = this.patchTask(id, { status: "done", completed_at: new Date().toISOString() });
    this.enqueue({ kind: "task.complete", id });
    this.syncTaskLines(id, true);
    return task;
  }

  // Closes the task without finishing it. The server makes a repeating
  // task's next occurrence, as for a completion.
  async wontDoTask(id: string) {
    const task = this.patchTask(id, { status: "wont_do", completed_at: null, paused_at: null });
    this.enqueue({ kind: "task.wont_do", id });
    this.syncTaskLines(id, true);
    return task;
  }

  async reopenTask(id: string) {
    // As the server decides: a task with a time is planned again.
    const task = this.patchTask(id, { status: this.knownTask(id)?.scheduled_at ? "planned" : "inbox", completed_at: null });
    this.enqueue({ kind: "task.reopen", id });
    this.syncTaskLines(id, false);
    return task;
  }

  // Imported late: task_lines reaches the store through links. A failed
  // sync leaves the note as it was.
  protected syncTaskLines(id: string, done: boolean) {
    void import("../task_lines").then((m) => m.syncTaskLines(this.store, id, done)).catch(() => {});
  }

  // `only`: the server refuses it while the task has any other subtask.
  async deleteTask(id: string, only?: string[]) {
    this.tasks.delete(id);
    this.dropSubtask(id);
    this.enqueueDelete({ kind: "task.delete", id, ...(only && { only: only.map((s) => this.serverId(s)) }) });
  }

  // `deleteMadeTasks` for one task made without subtasks. Answers whether it
  // was deleted.
  async deleteTaskAlone(id: string, whenRefused?: () => void) {
    return (await this.deleteMadeTasks([{ id }], whenRefused)).deleted.length > 0;
  }

  // Deletes tasks that an action made, each with the subtasks the action
  // made. One that has any other stays whole. Answers those deleted, and why
  // the first of the others was refused; a refusal, here or by the server, is
  // also told as "refused". `whenRefused` runs for one that the server
  // refuses only after this has answered. `unless`: records just written, and
  // the tasks stay if the server refuses one of those writes. `queued` runs
  // once the deletes wait to be sent, for a write that goes after them.
  async deleteMadeTasks<T extends { id: string; subtasks?: string[] }>(tasks: T[], whenRefused?: (task: T) => void, unless: string[] = [], queued?: () => unknown): Promise<{ deleted: T[]; refused: Refused | null }> {
    if (!tasks.length) return { deleted: [], refused: null };
    const generation = this._generation;
    // A create still being sent would otherwise be saved on the server anyway.
    await this.flush();
    if (this.stale(generation)) throw new Superseded();
    for (const id of unless) {
      const reason = this._refusals.get(this.serverId(id));
      if (reason) throw new Refused(reason);
    }
    const made = ({ subtasks = [] }: T) => subtasks.map((s) => this.serverId(s));
    const others = (task: T) => {
      const id = this.serverId(task.id);
      const own = made(task);
      const list = this.subtasks.get(id);
      return this.unsentUnder([id]).some((s) => !own.includes(s))
        || (list && !this.partLists.has(id) ? list.some((t) => !own.includes(t.id)) : (this.knownTask(id)?.subtasks_total ?? 0) > own.length);
    };
    const refused = new Map<T, Refused>();
    for (const task of tasks) {
      if (!others(task)) continue;
      // They may be gone from the server.
      const there = await this.loadSubtasks(this.serverId(task.id)).then(() => true, (e) => {
        if (e instanceof ApiError && e.status === 404) return false;
        throw e;
      });
      if (this.stale(generation)) throw new Superseded();
      if (there && others(task)) refused.set(task, new EditedSince("undo"));
    }
    if (refused.size) this.dispatchEvent(new CustomEvent("refused", { detail: new EditedSince("undo").message }));
    let answered = false;
    for (const task of tasks.filter((t) => !refused.has(t))) {
      const id = this.serverId(task.id);
      const { restore } = this.removeForHold("task", id);
      this.enqueueDelete({ kind: "task.delete", id, only: made(task), ...(unless.length && { unless: unless.map((u) => this.serverId(u)) }) }, (refusal) => {
        restore(this.serverId(id));
        refused.set(task, refusal && refusal.status !== 409 ? new Refused(refusal.message) : new EditedSince("undo"));
        if (answered) whenRefused?.(task);
      });
    }
    if (refused.size < tasks.length) queued?.();
    await this.flush();
    if (this.stale(generation)) throw new Superseded();
    answered = true;
    return { deleted: tasks.filter((t) => !refused.has(t)), refused: refused.values().next().value ?? null };
  }

  // Makes a deleted task again, without its subtasks. The server never takes
  // a deleted id back, so the task gets a new one, which `serverId` answers
  // for the old.
  async remakeTask(task: Task, attrs: Partial<Task> = {}) {
    const made = await this.createTask({ ...restoredFields(task), ...attrs, status: isClosed(task) ? "inbox" : task.status }, [task.id]);
    if (task.other_times?.length) await (await timeEdits()).remakeTimes(this.store, task, made.id);
    if (task.status === "done") await this.completeTask(made.id);
    else if (task.status === "wont_do") await this.wontDoTask(made.id);
    this.remade.set(task.id, made.id);
    return made;
  }

  async pauseTask(id: string) {
    const task = this.patchTask(id, { paused_at: new Date().toISOString() });
    this.enqueue({ kind: "task.pause", id });
    return task;
  }

  async resumeTask(id: string) {
    const task = this.patchTask(id, { paused_at: null });
    this.enqueue({ kind: "task.resume", id });
    return task;
  }

  async unscheduleTask(id: string) {
    const known = this.knownTask(id);
    if (known?.other_times?.length) return this.updateTask(id, { scheduled_at: null });
    const task = this.patchTask(id, { scheduled_at: null, ...(!this.closed(id) && { status: "inbox" }) });
    this.enqueue({ kind: "task.unschedule", id, time: known && timeId(known) });
    return task;
  }

  // Puts the tasks in the order of `ids`.
  async reorderTasks(ids: string[]) {
    ids.forEach((id, index) => { this.patchTask(id, { position: index }); });
    this.enqueue({ kind: "task.reorder", ids });
  }

  // What Autoplan would place in the days from `from` to `to`, saving
  // nothing. With `taskIds`, only those tasks are considered; with
  // `replan`, also those of them whose time has passed. With
  // `nextWorkDay`, days off are planned as the next work day.
  autoplanPreview(from?: string, to?: string, taskIds?: string[], { replan = false, nextWorkDay = false, realistic = false } = {}) {
    return this.api.autoplan(from, to, { preview: true, ...(taskIds && { task_ids: taskIds }), ...(replan && { replan }), ...(nextWorkDay && { next_work_day: true }), ...(realistic && { realistic }) });
  }

  // Schedules unscheduled open tasks into the free time of the days from
  // `from` to `to` on the server and takes the result; answers how many
  // were placed and how many of `placements` had to move. With
  // `placements` from a preview, only those tasks are placed, at those
  // times while they are still free. With `replan`, the placements may be
  // of tasks whose time has passed, as `autoplanPreview`.
  async autoplan(from?: string, to?: string, placements?: AutoplanPlacement[], { replan = false, realistic = false } = {}) {
    const sent = placements?.map(({ id, scheduled_at }) => ({ id, scheduled_at }));
    const result = await this.api.autoplan(from, to, {
      ...(sent && { placements: sent }),
      ...(replan && sent && { task_ids: sent.map((p) => p.id), replan }),
      ...(realistic && { realistic })
    });
    const [tasks, today] = await Promise.all([this.api.tasks(), this.api.today()]);
    this.replaceRecords(this.tasks, tasks);
    this.today = today;
    this.snapshot();
    this.changed();
    return { planned: result.planned, moved: result.moved };
  }

  protected patchTask(id: string, attrs: Partial<Task>): Task {
    const known = this.tasks.get(id);
    let sub: Task | undefined;
    if (!known) for (const list of this.subtasks.values()) if ((sub = list.find((t) => t.id === id))) break;
    const task = { ...(known || sub || { id, title: "", status: "inbox", tags: [] }), ...attrs, id } as Task;
    if (known) this.tasks.set(id, task);
    else if (sub) this.keepSubtask(task);
    return task;
  }
}

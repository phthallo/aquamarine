import { Api, ApiError } from "../api";
import { errorText, notice, undoWindow, undoWindowOver } from "../notify";
import { type Held, type Entry, isLocal, isCreate, madeIds } from "./shared";
import { StoreOutbox } from "./outbox";

export abstract class StoreHolds extends StoreOutbox {
  // Queues a delete. A record made on this device whose create was never
  // sent is just forgotten; once sent, the server may have it, so the
  // create stays and the delete follows it, moved to the server's id by
  // `adopt`. A capture of several lines also stays for its other lines, and
  // a record whose delete a queued write can still call off stays for that.
  protected enqueueDelete(entry: Entry & { kind: "task.delete" | "project.delete" | "routine.delete" | "event.delete"; id: string }, whenRefused?: (refusal?: ApiError) => void) {
    entry.id = this.serverId(entry.id);
    const id = entry.id;
    const create = isLocal(id) ? this.outbox.find((e) => isCreate(e) && madeIds(e).includes(id)) as Extract<Entry, { uid: string }> | undefined : undefined;
    const calledOff = "unless" in entry && this.outbox.some((e) => "id" in e && entry.unless!.includes(e.id));
    const kept = !!create && create.refused == null && (create.tried || madeIds(create).length > 1 || calledOff);
    // A task whose delete the server can refuse stays with all its subtasks,
    // so those not sent yet still are, and go with it.
    const whole = "only" in entry && (kept || !isLocal(id));
    for (const sub of this.unsentUnder([id])) if (!whole || this.draftOf(sub)) this.enqueueDelete({ kind: "task.delete", id: sub });
    if (!isLocal(id)) return this.enqueue(entry, whenRefused);
    // The server made nothing for a draft: deleting it discards it, or one
    // line of a refused capture.
    if (create?.refused != null && !(create.kind === "capture" && madeIds(create).some((i) => i !== id && this.tasks.has(i)))) {
      return this.discardDraft(id);
    }
    this.outbox = this.outbox.filter((e) => (e === create && (kept || create.refused != null)) || !("id" in e && e.id === id));
    if (kept) return this.enqueue(entry, whenRefused);
    this.snapshot();
    this.changed();
  }

  // Commits the holds whose Undo window has run out while a timer of the
  // page, put in the background, was stopped: a mobile browser may close it
  // there without a pagehide.
  commitEndedHolds() {
    for (const { commit, until } of [...this.holds.values()]) if (until && undoWindowOver(until)) commit(true);
  }

  protected heldBack(id: string) {
    for (const key of this.holds.keys()) if (key === id || this.serverId(key) === id) return true;
    return false;
  }

  // Settles once the deletes sent straight to the server are answered.
  protected commitHolds(closing = false, dead = false) {
    return Promise.all([...this.holds.values()].map(({ commit }) => commit(closing, dead)));
  }

  // `only` as for deleteTask.
  holdDelete(kind: "task" | "project" | "routine", id: string, wait?: Promise<unknown>, only?: string[]) {
    const already = this.holds.get(id);
    if (already) return already.handle;
    const until = wait ?? undoWindow();
    const generation = this._generation;
    const { restore, saved } = this.removeForHold(kind, id);
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => this.holds.get(id)?.commit === commit;
    const commit = () => {
      settle();
      if (!current()) return;
      this.holds.delete(id);
      if (this.stale(generation)) return;
      const now = this.serverId(id);
      void (kind === "task" ? this.deleteTask(now, only) : kind === "project" ? this.deleteProject(now) : this.deleteRoutine(now));
    };
    const handle = {
      undo: () => {
        if (!current()) throw new Error("It was already deleted, so it can't be brought back.");
        this.holds.delete(id);
        settle();
        if (this.stale(generation)) return;
        restore(this.serverId(id));
        this.snapshot();
        this.changed();
      },
      settled
    };
    this.holds.set(id, { commit, handle, until, saved });
    void until.then(commit, commit);
    this.snapshot();
    this.changed();
    return handle;
  }

  // A tag whose delete is held keeps its name: the delete is still sent
  // when its Undo window ends.
  async renameTag(tag: { id: string; name: string }, name: string) {
    if (this.heldTags.has(tag.name)) throw new Error(`#${tag.name} was deleted. Undo the delete to rename it.`);
    return this.api.updateTag(tag.id, { name });
  }

  // A delete the server cannot undo and that has no outbox entry, held like
  // holdDelete's and sent when its window ends, with the Api of the
  // workspace it was made in. Nothing is sent once the workspace or session
  // changed, or after a leave whose token no longer works. `answer` hears
  // null once the server deleted it (a 404 too: another device did first),
  // the error when it did not, and undefined when it was not sent.
  protected holdServerDelete(key: string, send: (api: Api, closing: boolean) => Promise<unknown>, answer: (error: unknown) => unknown, wait?: Promise<unknown>) {
    const already = this.holds.get(key);
    if (already) return already.handle;
    const generation = this._generation;
    const api = this.api;
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => this.holds.get(key)?.commit === commit;
    const commit = (closing = false, dead = false) => {
      settle();
      if (!current()) return;
      this.holds.delete(key);
      if (dead || this.stale(generation)) return answer(undefined);
      return send(api, closing).then(() => answer(null), (e) => answer(e instanceof ApiError && e.status === 404 ? null : e));
    };
    const end = () => commit();
    const handle = {
      undo: () => {
        if (!current()) throw new Error("It was already deleted, so it can't be brought back.");
        this.holds.delete(key);
        settle();
        answer(undefined);
      },
      settled,
      end
    };
    const until = wait ?? undoWindow();
    this.holds.set(key, { commit, handle, until });
    void until.then(end, end);
    return handle;
  }

  // A tag's delete. The server cannot bring a tag back: the delete also
  // takes the "#" out of titles and bodies. A failure puts the tag back and
  // says which one.
  holdTagDelete(tag: { id: string; name: string }, wait?: Promise<unknown>) {
    const generation = this._generation;
    const putBack = () => {
      if (this.stale(generation)) return;
      this.heldTags.delete(tag.name);
      this.changed();
    };
    const handle = this.holdServerDelete(`tag:${tag.id}`, (api, closing) => api.deleteTag(tag.id, closing), async (e) => {
      if (e === null && !this.stale(generation)) {
        this.setTagColor(tag.name, null);
        // Items still carry the tag until the refresh brings them back without it.
        await this.refresh().catch(() => {});
      }
      putBack();
      if (e != null) notice({ kind: "failed", text: `#${tag.name} wasn't deleted: ${errorText(e)}` });
    }, wait);
    this.heldTags.add(tag.name);
    this.changed();
    return handle;
  }

  // A workflow's delete. `sent` answers whether the server deleted it.
  holdWorkflowDelete(id: string, wait?: Promise<unknown>) {
    let answer!: (deleted: boolean) => void;
    const sent = new Promise<boolean>((done) => (answer = done));
    const handle = this.holdServerDelete(`workflow:${id}`, (api, closing) => api.deleteWorkflow(id, closing), (e) => {
      answer(e === null);
      if (e != null) notice({ kind: "failed", text: `The workflow wasn't deleted: ${errorText(e)}` });
    }, wait);
    return { ...handle, sent, end: handle.end! };
  }

  // Takes a record out of the maps as its delete would, and answers how to
  // put it back under its id at that time.
  protected removeForHold(kind: "task" | "project" | "routine", id: string): { restore: (now: string) => void; saved: Held } {
    const saved: Held = { tasks: [], children: [], under: [], projects: [], projectTasks: [], routines: [] };
    if (kind === "routine") {
      const routine = this.routines.get(id);
      if (routine) saved.routines.push(routine);
      this.routines.delete(id);
      return { saved, restore: (now) => { if (routine) this.routines.set(now, { ...routine, id: now }); } };
    }
    if (kind === "project") {
      const project = this.projects.get(id);
      if (project) saved.projects.push(project);
      const tasks = [...this.tasks.values()].filter((t) => t.project_id === id).map((t) => t.id);
      saved.projectTasks = tasks;
      this.projects.delete(id);
      for (const t of tasks) this.tasks.set(t, { ...this.tasks.get(t)!, project_id: null });
      return {
        saved,
        restore: (now) => {
          if (project) this.projects.set(now, { ...project, id: now });
          for (const t of tasks) {
            const task = this.tasks.get(this.serverId(t));
            if (task && task.project_id == null) this.tasks.set(task.id, { ...task, project_id: now });
          }
        }
      };
    }
    const task = this.tasks.get(id);
    const children = this.subtasks.get(id);
    const under = [...this.subtasks].flatMap(([parent, list]) => {
      const at = list.findIndex((t) => t.id === id);
      return at < 0 ? [] : [{ parent, at, sub: list[at] }];
    });
    if (task) saved.tasks.push(task);
    if (children) saved.children.push([id, children]);
    saved.under = under;
    this.tasks.delete(id);
    this.dropSubtask(id);
    return { saved, restore: (now) => {
      if (task) this.tasks.set(now, { ...task, id: now });
      if (children) this.subtasks.set(now, children.map((t) => ({ ...t, id: this.serverId(t.id), parent_id: now })));
      for (const { parent, at, sub } of under) {
        const key = this.serverId(parent);
        const list = this.subtasks.get(key) ?? [];
        if (!list.some((t) => t.id === now)) this.subtasks.set(key, [...list.slice(0, at), { ...sub, id: now, parent_id: key }, ...list.slice(at)]);
      }
    } };
  }

  // The tasks, subtasks, projects and routines to save: held deletes are
  // not queued yet, so their records are saved as they were.
  protected withHeld() {
    const tasks = new Map(this.tasks);
    const subtasks = new Map(this.subtasks);
    const projects = new Map(this.projects);
    const routines = new Map(this.routines);
    const now = <T extends { id: string }>(r: T) => ({ ...r, id: this.serverId(r.id) });
    for (const { saved } of this.holds.values()) {
      if (!saved) continue;
      for (const t of saved.tasks) tasks.set(this.serverId(t.id), now(t));
      for (const [parent, list] of saved.children) subtasks.set(this.serverId(parent), list);
      for (const { parent, at, sub } of saved.under) {
        const key = this.serverId(parent);
        const list = subtasks.get(key) ?? [];
        if (!list.some((t) => t.id === this.serverId(sub.id))) subtasks.set(key, [...list.slice(0, at), now(sub), ...list.slice(at)]);
      }
      for (const p of saved.projects) {
        projects.set(this.serverId(p.id), now(p));
        for (const t of saved.projectTasks) {
          const task = tasks.get(this.serverId(t));
          if (task && task.project_id == null) tasks.set(task.id, { ...task, project_id: this.serverId(p.id) });
        }
      }
      for (const r of saved.routines) routines.set(this.serverId(r.id), now(r));
    }
    return { tasks: [...tasks.values()], subtasks: [...subtasks], projects: [...projects.values()], routines: [...routines.values()] };
  }
}

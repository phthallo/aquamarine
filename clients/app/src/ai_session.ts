import { ApiError } from "./api";
import type { Store } from "./store";
import type { AiAction, AiContext, AiRun, CalendarEvent, Task } from "./types";
import { note } from "./notify";

export type Verb = "apply" | "reject" | "undo";
export interface Bulk {
  verb: Verb;
  // What the done ones read as: "5 added".
  past: string;
  total: number;
  done: number;
  failed: { action: AiAction; error: string }[];
  running: boolean;
}

// The server decides at most this many changes per batch request.
const BATCH = 100;

// The AI conversation and the changes it proposed, kept apart from the bar
// that shows them: closing the bar leaves its proposals on the screens
// they change. After a reload the conversation starts over, and the
// proposals still waiting come back from the server.
export class AiSession {
  runs: AiRun[] = [];
  // Every action seen in this session, newest state, oldest first.
  actions = new Map<string, AiAction>();
  busy = false;
  error: string | null = null;

  constructor(private store: Store) {}

  // Undecided workspace changes; another service's actions stay in the bar.
  get proposals(): AiAction[] { return [...this.actions.values()].filter((a) => a.status === "proposed" && !a.remote); }
  // Accepted workspace changes that can still be taken back.
  get undoable(): AiAction[] { return [...this.actions.values()].filter((a) => a.status === "applied" && a.undoable && !a.remote); }
  latest(action: AiAction) { return this.actions.get(action.id) || action; }

  private put(run: AiRun) {
    const i = this.runs.findIndex((r) => r.id === run.id);
    this.runs = i < 0 ? [...this.runs, run] : this.runs.map((r, n) => (n === i ? run : r));
    for (const action of run.actions) this.actions.set(action.id, action);
    this.store.changed();
  }

  // A run started elsewhere, such as a question asked in a note: the
  // changes it proposes wait on the screens they change, as the bar's do.
  // The run stays out of the bar's conversation.
  track(run: AiRun) {
    if (!run.actions.length) return;
    for (const action of run.actions) this.actions.set(action.id, action);
    this.store.changed();
  }

  private set(action: AiAction) {
    this.actions.set(action.id, action);
    this.store.changed();
  }

  // Starts a run and answers once the server has it; the run is then
  // polled until it ends, whether or not the bar stays open.
  async ask(prompt: string, context: AiContext): Promise<boolean> {
    if (this.busy) return false;
    const generation = this.store.generation;
    this.busy = true;
    this.error = null;
    this.store.changed();
    let run: AiRun;
    try {
      run = await this.store.api.aiRun(prompt, context, this.runs.at(-1)?.conversation_id);
    } catch (e) {
      if (this.store.stale(generation)) return false;
      this.busy = false;
      this.error = (e as Error).message;
      this.store.changed();
      return false;
    }
    if (this.store.stale(generation)) return false;
    this.put(run);
    void this.poll(run, generation);
    return true;
  }

  private async poll(run: AiRun, generation: number) {
    try {
      // Checked quickly once, then every second.
      for (let delay = 300; run.status === "running"; delay = 1000) {
        await new Promise((r) => setTimeout(r, delay));
        if (this.store.stale(generation)) return;
        run = await this.store.api.aiRunStatus(run.id);
        if (this.store.stale(generation)) return;
        this.put(run);
      }
      await this.refreshReplaced(run, generation);
    } catch (e) {
      if (!this.store.stale(generation)) this.error = (e as Error).message;
    } finally {
      if (!this.store.stale(generation)) {
        this.busy = false;
        this.store.changed();
      }
    }
  }

  // A run's proposal can replace one still waiting from an earlier run of
  // the conversation; the earlier runs are fetched again to show that.
  private async refreshReplaced(run: AiRun, generation: number) {
    if (!run.actions.length) return;
    const waiting = this.runs.some((r) => r.id !== run.id && r.actions.some((a) => this.latest(a).status === "proposed"));
    if (!waiting) return;
    let all: AiRun[];
    try {
      all = await this.store.api.aiConversation(run.conversation_id);
    } catch {
      // Best effort; the earlier proposal is refused by the server if accepted.
      return;
    }
    if (this.store.stale(generation)) return;
    for (const r of all) if (r.id !== run.id && this.runs.some((x) => x.id === r.id)) this.put(r);
  }

  // Accepts, skips or undoes one change, then fetches what it changed.
  async decide(action: AiAction, verb: Verb): Promise<boolean> {
    const api = this.store.api;
    try {
      this.set(await (verb === "apply" ? api.applyAiAction(action) : verb === "reject" ? api.rejectAiAction(action.id) : api.undoAiAction(action.id)));
    } catch (e) {
      // A change decided elsewhere comes back as it now stands.
      if (e instanceof ApiError && e.status === 409 && e.data?.action) this.set(e.data.action);
      note((e as Error).message || "That didn't work. Try again.", "error");
      return false;
    }
    if (verb !== "reject" && !action.remote) await this.reload([action]);
    return true;
  }

  // A proposal with changed arguments, then accepted: a note edit with
  // some parts skipped.
  async editAndApply(action: AiAction, args: Record<string, unknown>): Promise<boolean> {
    return (await this.edit(action, args)) && this.decide(this.latest(action), "apply");
  }

  // A proposal with changed arguments, still waiting.
  async edit(action: AiAction, args: Record<string, unknown>): Promise<boolean> {
    try {
      this.set(await this.store.api.editAiAction(action.id, args));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.data?.action) this.set(e.data.action);
      note((e as Error).message || "That didn't work. Try again.", "error");
      return false;
    }
    return true;
  }

  // The proposals still waiting from before the app started, once per
  // workspace; ones this session already has keep their newer state.
  async loadProposals() {
    if (this.loaded) return;
    this.loaded = true;
    const generation = this.store.generation;
    let saved: AiAction[];
    try {
      saved = await this.store.api.aiProposals();
    } catch {
      // Best effort; the next workspace load asks again.
      return;
    }
    if (this.store.stale(generation)) return;
    const known = this.actions;
    this.actions = new Map([...saved.reverse().filter((a) => !known.has(a.id)).map((a) => [a.id, a] as const), ...known]);
    this.store.changed();
  }
  private loaded = false;

  // Decides a group of changes in batches the server runs in order. A
  // failure does not stop the rest; `bulks` holds the progress and what
  // failed, under the caller's key, until the next run. A retry keeps
  // counting what the first pass got done.
  async bulk(key: string, actions: AiAction[], verb: Verb, retry = false) {
    const prior = this.bulks.get(key);
    if (prior?.running) return;
    const past = verb === "apply" && actions[0] ? pastOfAll(actions) : verb === "reject" ? "skipped" : "undone";
    const done = retry && prior ? prior.done : 0;
    // Replaced, not changed in place, so what shows it sees each step.
    let state: Bulk = { verb, past, total: done + actions.length, done, failed: [], running: true };
    const update = (next: Partial<Bulk>) => {
      state = { ...state, ...next };
      this.bulks.set(key, state);
      this.store.changed();
    };
    update({});
    const decision = verb === "apply" ? "accept" : verb === "reject" ? "skip" : "undo";
    for (let i = 0; i < actions.length; i += BATCH) {
      const chunk = actions.slice(i, i + BATCH);
      try {
        const { results } = await this.store.api.decideAiActions(chunk, decision);
        let done = 0;
        const failed: Bulk["failed"] = [];
        for (const [n, result] of results.entries()) {
          const action = chunk[n];
          if (result.action) this.actions.set(action.id, result.action);
          if (result.status === 200) done++;
          else failed.push({ action, error: result.error || "That didn't work." });
        }
        update({ done: state.done + done, failed: [...state.failed, ...failed] });
      } catch (e) {
        const error = (e as Error).message || "That didn't work.";
        update({ failed: [...state.failed, ...chunk.map((action) => ({ action, error }))] });
      }
    }
    update({ running: false });
    if (verb !== "reject" && state.done) await this.reload(actions.filter((a) => !a.remote));
  }

  bulks = new Map<string, Bulk>();

  // A sync brings tasks, events and the page list; a note's body is only
  // fetched when asked for.
  private async reload(actions: AiAction[]) {
    await this.store.refresh();
    for (const action of actions) {
      if (action.tool === "notes_update" && typeof action.arguments.id === "string" && this.store.pages.has(action.arguments.id)) {
        await this.store.loadPage(action.arguments.id).catch(() => {});
      }
    }
  }

  // A new conversation; changes still waiting keep showing in place.
  restart() {
    this.runs = [];
    this.error = null;
    for (const [id, action] of this.actions) if (action.status !== "proposed") this.actions.delete(id);
    for (const [key, bulk] of this.bulks) if (!bulk.running) this.bulks.delete(key);
    this.store.changed();
  }

  clear() {
    this.runs = [];
    this.loaded = false;
    this.actions.clear();
    this.bulks.clear();
    this.busy = false;
    this.error = null;
  }
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

// The record an action changes or made, for showing and linking to it.
export function targetOf(action: AiAction): { kind: "task" | "page" | "event"; id: string } | null {
  const id = str(action.arguments.id) || (action.status === "applied" || action.status === "undone" ? str(action.result?.id) : null);
  if (!id || action.remote) return null;
  const kind = action.tool.startsWith("tasks_") ? "task" : action.tool.startsWith("notes_") ? "page" : action.tool.startsWith("events_") ? "event" : null;
  return kind && { kind, id };
}

// The task a proposed tasks_create would make, as the lists would show it.
export function pendingTask(action: AiAction): Task {
  const a = action.arguments;
  const scheduled = str(a.scheduled_at);
  return {
    id: `ai-${action.id}`,
    title: str(a.title) || "Untitled",
    status: scheduled ? "planned" : "inbox",
    tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === "string") : [],
    due_on: str(a.due_on),
    scheduled_at: scheduled,
    duration_minutes: typeof a.duration_minutes === "number" ? a.duration_minutes : null,
    priority: typeof a.priority === "number" ? a.priority : 0,
    project_id: str(a.project_id),
    page_id: str(a.page_id),
    parent_id: str(a.parent_id)
  };
}

export function pendingEvent(action: AiAction): CalendarEvent {
  const a = action.arguments;
  return {
    id: `ai-${action.id}`,
    title: str(a.title) || "Untitled",
    starts_at: str(a.starts_at) || "",
    ends_at: str(a.ends_at) || "",
    all_day: a.all_day === true,
    location: str(a.location),
    tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === "string") : []
  };
}

const CORE: Record<string, [string, string]> = {
  tasks_create: ["Add", "task"], tasks_update: ["Change", "task"], tasks_complete: ["Complete", "task"], tasks_reopen: ["Reopen", "task"],
  events_create: ["Add", "event"], events_update: ["Change", "event"], events_delete: ["Delete", "event"],
  notes_create: ["Add", "note"], notes_update: ["Edit", "note"], notes_move: ["Move", "note"], notes_archive: ["Archive", "note"],
  notes_publish: ["Publish", "note"], notes_unpublish: ["Unpublish", "note"], routines_start: ["Start", "routine"]
};
const VERBS: Record<string, string> = { create: "Add", add: "Add", update: "Change", edit: "Change", delete: "Delete", remove: "Remove" };

// One run's workspace changes, or its changes in one other service, shown
// as one card: "Add 8 people", "3 changes".
export interface Group { key: string; label: string; actions: AiAction[] }

export function groupActions(run: AiRun): Group[] {
  const groups = new Map<string, Group>();
  for (const action of run.actions) {
    const key = `${run.id}:${action.remote ? `remote:${action.server}` : "workspace"}`;
    const group = groups.get(key) || { key, label: "", actions: [] };
    group.actions.push(action);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.label = groupLabel(group.actions);
  return [...groups.values()];
}

// The verb and the kind of record an action works on: ["Add", "task"].
// An extension's summary reads "People: create “Ben”", and its kind stays
// plural: "Add 8 people".
function verbOf(action: AiAction): [string, string, boolean] | null {
  const core = CORE[action.tool];
  if (core) return [core[0], core[1], false];
  if (action.remote) return null;
  const match = action.summary.match(/^([^:]+):\s*(\S+)/);
  if (!match) return null;
  return [VERBS[match[2].toLowerCase()] || match[2][0].toUpperCase() + match[2].slice(1), match[1].toLowerCase(), true];
}

export function groupLabel(actions: AiAction[]) {
  const first = actions[0];
  const n = actions.length;
  if (!first) return "";
  if (n === 1) return first.summary;
  if (first.remote) return `${n} changes in ${first.server || "another service"}`;
  const verb = verbOf(first);
  if (!verb || actions.some((a) => a.tool !== first.tool)) return `${n} changes`;
  return `${verb[0]} ${n} ${verb[2] ? verb[1] : `${verb[1]}s`}`;
}

const PAST: Record<string, string> = {
  Add: "added", Change: "changed", Edit: "edited", Complete: "completed", Reopen: "reopened", Delete: "deleted", Remove: "removed",
  Move: "moved", Archive: "archived", Publish: "published", Unpublish: "unpublished", Start: "started"
};

// "added", for "6 added · Undo all".
export function pastOf(action: AiAction) {
  const verb = verbOf(action);
  return (verb && PAST[verb[0]]) || "accepted";
}

export function pastOfAll(actions: AiAction[]) {
  const verbs = new Set(actions.map(pastOf));
  return verbs.size === 1 ? [...verbs][0] : "accepted";
}

// The word on a change's accept button: "Add", "Change", "Delete". "Edit"
// would read as opening an editor, so a note edit says "Apply".
export function acceptVerb(action: AiAction) {
  const verb = verbOf(action)?.[0];
  return verb === "Edit" ? "Apply" : verb || "Accept";
}

// The name an action's summary quotes, or the whole summary.
export function itemLabel(action: AiAction) {
  return action.summary.match(/“([^”]*)”/)?.[1] || action.summary;
}

// The extension a tool belongs to: its MCP name starts with the
// extension's id, dashes as underscores.
export function extensionOf(action: AiAction, extensionId: string) {
  return !action.remote && !CORE[action.tool] && action.tool.startsWith(`${extensionId.replace(/-/g, "_")}_`);
}

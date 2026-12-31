import type { AiContext, CalendarEvent, Members, Page, RunAgain, SearchResults, Task } from "../types";
import { dailyNotesOn, dateOrder } from "../date_phrases";
import { CORE, keysFor } from "../collection_keys";
import { anyFilter, passes, typedFilters, type SearchFilters } from "../search_filters";
import { isNote } from "../page_kind";
import { isClosed } from "../task_status";
import { memory_pick } from "../wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "../wasm";
import { MEMORY_LIMIT, byMatch, byPosition, byRecent, holdsWords } from "./shared";
import { StoreNotifications } from "./notifications";

const eventFields = (e: CalendarEvent): [string, string | null | undefined] => [e.title, e.location];
const latestStart = (a: CalendarEvent, b: CalendarEvent) => Date.parse(b.starts_at) - Date.parse(a.starts_at);
const openFirst = (a: Task, b: Task) => Number(isClosed(a)) - Number(isClosed(b)) || byRecent(a, b);

export abstract class StoreSearch extends StoreNotifications {
  // Asks the AI. Where notes are end-to-end encrypted the server can't read
  // the note titled "memory", so what fits the request goes with it; the
  // server reads it only in a one-member workspace and keeps it until the run
  // ends.
  async aiRun(prompt: string, context: AiContext, conversationId?: string, again?: RunAgain) {
    const memory = await this.memoryFor(prompt, context).catch(() => undefined);
    const words = `${prompt}\n${context.selection ?? ""}`;
    if (!context.capture && words.includes("![[")) context = { ...context, pictures: await (await import("../pictures")).pictureIds(this, words) };
    return this.api.aiRun(prompt, { ...context, ...memory }, conversationId, again);
  }
  // A run as it is now. One that waits for its message's pictures gets them.
  async aiRunStatus(id: string) {
    const run = await this.api.aiRunStatus(id);
    if (run.pictures_wanted) void import("../pictures").then((m) => m.sendPictures(this, run)).catch(() => {});
    return run;
  }
  get shared() { return this.members.length > 1; }
  // Whether a task is for the signed-in member: theirs, or nobody's. Without
  // a member list the workspace counts as one member's, so every task is.
  mine(task: Pick<Task, "assignee_id">) { return !this.shared || !task.assignee_id || task.assignee_id === this.me?.user.id; }
  // Who a task can be assigned to, in the server's order: members, then agents.
  get assignable(): { user_id: string; name: string; you?: boolean }[] { return [...this.members, ...this.agents]; }
  memberName(userId: string | null | undefined) { return this.assignable.find((m) => m.user_id === userId)?.name ?? null; }
  protected loadMembers(generation: number) {
    void this.api.members().then((list) => {
      if (!this.stale(generation)) this.takeMembers(list);
    }, () => {});
  }
  // A member list the server answered, also after Settings changed it.
  takeMembers(list: Pick<Members, "members" | "agents">) {
    const was = this.shared;
    const same = JSON.stringify(list.members) === JSON.stringify(this.members);
    const agents = (list.agents ?? []).map(({ user_id, name }) => ({ user_id, name }));
    const sameAgents = JSON.stringify(agents) === JSON.stringify(this.agents);
    this.members = list.members;
    this.loadedAgents = agents;
    if ((!same && (was || this.shared)) || !sameAgents) this.changed();
  }
  alone() {
    if (this.aloneIn?.account !== this.accountId) {
      this.aloneIn = { account: this.accountId, alone: this.api.members().then((m) => m.members.length === 1, () => false) };
    }
    return this.aloneIn.alone;
  }

  // Picked here with the server's rules, so that no more of a long note than
  // this leaves the device.
  private async memoryFor(prompt: string, context: AiContext): Promise<Pick<AiContext, "memory" | "memory_picked"> | undefined> {
    const body = await this.memoryBody();
    if (body == null) return undefined;
    if ([...body].length <= MEMORY_LIMIT) return { memory: body };
    if (!wasmLoaded()) await wasmReady;
    const { always, picked } = JSON.parse(memory_pick(body, `${this.titlesIn(context).join("\n")}\n${prompt}`));
    return { memory: always, ...(picked && { memory_picked: picked }) };
  }
  // The titles of the records that a request is about.
  private titlesIn(context: AiContext) {
    const { page_id, page_ids = [], task_ids = [], event_ids = [], project_ids = [] } = context;
    const pages = [...(page_id ? [page_id] : []), ...page_ids].map((id) => this.pages.get(id)?.title);
    const tasks = task_ids.map((id) => this.tasks.get(id)?.title);
    const events = event_ids.map((id) => this.eventNow(id)?.title);
    const projects = project_ids.map((id) => this.projects.get(id)?.name);
    return [...pages, ...tasks, ...events, ...projects, ...Object.values(context.labels ?? {})].filter(Boolean);
  }
  // The start of the memory note for a workflow's run, as the server gives it
  // one where it can read the note.
  async sealedMemory() {
    const body = await this.memoryBody();
    return body == null ? undefined : [...body].slice(0, MEMORY_LIMIT).join("");
  }
  // The memory note's text, only where the server can't read it itself.
  private async memoryBody() {
    if (!(await this.encryptsPages()) || !(await this.alone())) return undefined;
    // A sealed page not opened yet has no title.
    let page = this.pageList.find((p) => (p.title || "").trim().toLowerCase() === "memory");
    if (page && page.body == null && !page.locked) page = await this.loadPage(page.id);
    const body = page?.locked ? null : page?.body;
    return body?.trim() ? body : undefined;
  }

  // The server's search, with the encrypted bodies it cannot read searched
  // here. The server still matches their titles.
  async search(typed: string, chosen: SearchFilters = {}): Promise<SearchResults> {
    const { query, filters } = typedFilters(typed, chosen);
    const answer = await this.api.search(query, filters);
    // A server from before events and records were searched leaves them out.
    const results = { ...answer, events: answer.events || [], records: answer.records || [] };
    // The server cannot read a sealed event, so this device's copy is searched.
    const shown = new Set(results.events.map((e) => e.id));
    const sealed = this.localSearch(query, filters).events.filter((e) => this._sealedEvents.has(e.id) && !shown.has(e.id));
    const q = query.trim().toLowerCase();
    if (sealed.length) results.events = byMatch(q, [...results.events, ...sealed], eventFields, latestStart);
    if (!(await this.encryptsPages())) return results;
    const found = new Set(results.pages.map((p) => p.id));
    const pages = [...results.pages, ...this.localSearch(query, filters).pages.filter((p) => !found.has(p.id))];
    // The server's rows have no body, so this device's copy is read for it,
    // but a canvas's is a file of JSON.
    const text = (p: SearchResults["pages"][number]) => (isNote(p) && (p.body ?? this.pages.get(p.id)?.body)) || p.snippet;
    return { ...results, pages: byMatch(q, pages, (p) => [p.title, text(p)], byRecent, this.dailyNotesOn(query, pages)) };
  }

  // The ids of the `pages` that are daily notes on the date `query` names,
  // as views.rs `daily_notes_on` finds them. Only a date format the user
  // chose says how they write 3/4; the default does not.
  protected dailyNotesOn(query: string, pages: Page[]): Set<string> {
    const order = dateOrder(this.me?.account?.preferences?.date_format as string | undefined);
    const notes = pages.filter(isNote);
    return new Set(dailyNotesOn(query.trim(), notes.map((p) => p.title || ""), order).map((i) => notes[i].id));
  }

  // Every encrypted page body, decrypted onto this device so search and the
  // workspace folder have them. The page list leaves bodies out.
  protected async loadEncryptedBodies(generation: number) {
    const keys = keysFor(this);
    if (!(await this.encryptsPages()) || !keys.holds(CORE, "pages")) return;
    const rows = await keys.openAll(await keys.readAll(this.api, CORE, "pages"));
    if (this.stale(generation)) return;
    for (const row of rows) {
      const page = this.pages.get(row.id);
      if (!page || this.outbox.some((e) => "id" in e && e.id === row.id)) continue;
      // An edit saved while the bodies were loading is newer than this row.
      if (page.updated_at && row.updated_at && Date.parse(page.updated_at) > Date.parse(row.updated_at)) continue;
      const title = typeof row.data?.title === "string" ? { title: row.data.title } : {};
      this.pages.set(row.id, { ...page, ...title, body: typeof row.data?.body === "string" ? row.data.body : "", locked: false });
    }
    this.snapshot();
    this.changed();
  }

  // What the server's search answers, in its order, from the records on
  // this device: events of the days it last fetched, and no extension records.
  localSearch(typed: string, chosen: SearchFilters = {}): SearchResults {
    const { query, filters } = typedFilters(typed, chosen);
    const q = query.trim().toLowerCase();
    const open = q === "" && anyFilter(filters);
    const hit = (...fields: (string | null | undefined)[]) => open || (q !== "" && holdsWords(q, ...fields));
    const notes = [...this.pageList, ...this.archivedPages.filter(isNote)].filter((p) => passes(filters, "pages", p));
    const days = this.dailyNotesOn(q, notes);
    const pages = notes.filter((p) => hit(p.title, p.body) || days.has(p.id));
    const tasks = [...this.tasks.values()].filter((t) => hit(t.title, t.notes) && passes(filters, "tasks", t));
    const projects = [...this.projectList, ...this.archivedProjects].filter((p) => hit(p.name, p.other_names?.join("\n")) && passes(filters, "projects", p));
    const routines = [...this.routineList, ...this.archivedRoutines].filter((r) => hit(r.name) && passes(filters, "routines", r));
    const events = this.cachedEvents().filter((e) => !e.locked && hit(e.title, e.location) && passes(filters, "events", e));
    return {
      query: query.trim(),
      pages: byMatch(q, pages, (p) => [p.title, p.body], byRecent, days),
      tasks: byMatch(q, tasks, (t) => [t.title, t.notes], openFirst),
      projects: byMatch(q, projects, (p) => [p.name, p.other_names?.join("\n")], byPosition),
      routines: byMatch(q, routines, (r) => [r.name], byPosition),
      events: byMatch(q, events, eventFields, latestStart),
      records: []
    };
  }
}

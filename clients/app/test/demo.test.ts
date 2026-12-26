import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoBackend, NOT_IN_DEMO, PARAGRAPH_MS } from "../src/demo/backend";
import { startExtensions } from "../src/demo/extensions";
import { FIXTURES, playable } from "../src/demo/fixtures";
import { hostFor } from "../src/extensions/hosts";
import { Store } from "../src/store";
import { openDemoStorage, prefixedStorage, type Backing } from "../src/demo/storage";

const API = "http://localhost/demo/api/v1";

function call(backend: DemoBackend, method: string, path: string, body?: unknown) {
  return backend.fetch(`${API}${path}`, { method, body: body === undefined ? null : JSON.stringify(body), headers: { "content-type": "application/json" } });
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

// The demo's IndexedDB database, as a reload finds it.
function memoryBacking() {
  const kept = new Map<string, string>();
  const backing: Backing = {
    async load() { return [...kept]; },
    async write(changes) { for (const [k, v] of changes) { if (v == null) kept.delete(k); else kept.set(k, v); } }
  };
  return { kept, backing };
}

// A page load of demo.html: its storage, read in full, and the stand-in.
async function load(backing: Backing) {
  const storage = await openDemoStorage(backing, localStorage);
  return { storage, backend: new DemoBackend(storage) };
}

describe("the demo", () => {
  // The owner's browser: signed in to the real app on the same origin, with
  // localStorage nearly full and keys an earlier demo left behind.
  it("seeds its own workspace beside a signed-in session and an earlier demo's keys", async () => {
    localStorage.setItem("server", "https://example.test");
    localStorage.setItem("token", "real-token");
    localStorage.setItem("account", "real-account");
    localStorage.setItem("snapshot:https://example.test|real-account", "{}");
    const real = { ...localStorage };
    localStorage.setItem("aquamarine_demo:account", "demo-workspace");
    localStorage.setItem("aquamarine_demo:token", "demo");
    localStorage.setItem("aquamarine_demo:needs_profile", "false");
    localStorage.setItem("aquamarine_demo:demo_state", JSON.stringify({ version: 1, pages: [], tasks: [], events: [], projects: [], changes: [], cursor: 0, preferences: {}, writes: 0 }));
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("exceeded the quota", "QuotaExceededError"); });
    const { kept, backing } = memoryBacking();

    const { backend } = await load(backing);
    expect(backend.state.pages.some((p) => p.title === "Driftwood Hack")).toBe(true);
    expect((await call(backend, "GET", "/me")).status).toBe(200);
    await call(backend, "POST", "/tasks", { title: "Pack the extension leads" });
    await backend.written();

    expect(full).not.toHaveBeenCalled();
    expect({ ...localStorage }).toEqual(real);
    expect(kept.has("demo_state")).toBe(true);
  });

  it("keeps the workspace across a reload, and starts over with a new one", async () => {
    const { kept, backing } = memoryBacking();
    const first = await load(backing);
    await call(first.backend, "POST", "/tasks", { title: "Pack the extension leads" });
    first.storage.setItem("snapshot:demo", "{}");
    await first.backend.written();

    const again = await load(backing);
    expect(again.backend.account).toBe(first.backend.account);
    expect(again.backend.state.tasks.some((t) => t.title === "Pack the extension leads")).toBe(true);

    again.backend.reset();
    await again.backend.written();
    expect([...kept.keys()]).toEqual(["demo_state"]);
    const fresh = await load(backing);
    expect(fresh.backend.account).not.toBe(first.backend.account);
    expect(fresh.backend.state.tasks.some((t) => t.title === "Pack the extension leads")).toBe(false);
    expect(fresh.backend.state.pages.some((p) => p.title === "Driftwood Hack")).toBe(true);

    // A workspace an older demo kept has no tasks for Study's records.
    kept.set("demo_state", JSON.stringify({ ...JSON.parse(kept.get("demo_state")!), version: 1, tasks: [] }));
    kept.set("snapshot:demo", "{}");
    const newer = await load(backing);
    await newer.backend.written();
    expect(newer.backend.account).not.toBe(fresh.backend.account);
    expect(newer.backend.state.tasks.length).toBeGreaterThan(0);
    expect([...kept.keys()]).toEqual(["demo_state"]);
  });

  it("runs for the tab when its database cannot be read", async () => {
    const { backend } = await load({ load: () => Promise.reject(new Error("blocked")), write: () => Promise.reject(new Error("blocked")) });
    expect(backend.state.pages.length).toBeGreaterThan(0);
    await call(backend, "POST", "/tasks", { title: "Pack the extension leads" });
    await backend.written();
  });

  it("sends nothing over the network and refuses writes it doesn't know", async () => {
    const network = vi.spyOn(globalThis, "fetch");
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const refused = await call(backend, "POST", "/ai/providers", { name: "x", base_url: "https://example.test/v1" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: NOT_IN_DEMO });
    expect((await call(backend, "GET", "/integrations")).status).toBe(404);
    expect(network).not.toHaveBeenCalled();
  });

  // Weekday and week references cross a week, month or year end on some days.
  it.each(["2026-12-14", "2026-12-20", "2026-12-31", "2027-02-28", "2027-06-07"])("answers every scripted question in full on %s", (day) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T09:00:00`) });
    try {
      for (const fixture of FIXTURES) {
        const backend = new DemoBackend(prefixedStorage(localStorage));
        expect(backend.play(fixture).map((a) => a.summary)).toHaveLength(fixture.actions.length);
        localStorage.clear();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies a proposal through the change feed and undoes it", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const plan = FIXTURES.find((f) => f.id === "plan-hackathon-week")!;
    const change = backend.play(plan).find((a) => a.tool === "tasks_update")!;
    const taskId = String(change.arguments.id);
    const original = await (await call(backend, "GET", `/tasks/${taskId}`)).json();
    const { cursor } = await (await call(backend, "GET", "/changes?since=0")).json();

    expect(await (await call(backend, "POST", `/ai/actions/${change.id}/apply`)).json()).toMatchObject({ status: "applied" });
    const feed = await (await call(backend, "GET", `/changes?since=${cursor}`)).json();
    expect(feed.changes.map((c: any) => [c.record_id, c.record?.scheduled_at])).toEqual([[taskId, change.arguments.scheduled_at]]);
    expect((await call(backend, "POST", `/ai/actions/${change.id}/apply`)).status).toBe(409);

    await call(backend, "POST", `/ai/actions/${change.id}/undo`);
    const restored = await (await call(backend, "GET", `/tasks/${taskId}`)).json();
    expect(restored.scheduled_at).toBe(original.scheduled_at);
    expect(new DemoBackend(prefixedStorage(localStorage)).state.tasks.find((t) => t.id === taskId)?.scheduled_at).toBe(original.scheduled_at);
  });

  // The app's own ask and poll, then the answer card's edit and accept button.
  it("answers a demo question as an AI run, then decides its changes in one batch", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const backend = new DemoBackend(prefixedStorage(localStorage));
      const plan = FIXTURES.find((f) => f.id === "plan-hackathon-week")!;
      expect((await call(backend, "POST", "/ai/runs", { prompt: "Something else", context: {} })).status).toBe(403);
      const started = await (await call(backend, "POST", "/ai/runs", { prompt: plan.prompt, context: {} })).json();
      expect(started).toMatchObject({ status: "running", reply: null, actions: [] });
      vi.advanceTimersByTime(PARAGRAPH_MS);
      expect(await (await call(backend, "GET", `/ai/runs/${started.id}`)).json()).toMatchObject({ status: "running", reply: plan.reply[0] });
      vi.advanceTimersByTime(PARAGRAPH_MS * plan.reply.length);
      const done = await (await call(backend, "GET", `/ai/runs/${started.id}`)).json();
      expect(done.status).toBe("done");
      expect(done.reply).toBe(plan.reply.join("\n\n"));
      expect(done.actions).toHaveLength(plan.actions.length);
      expect((await (await call(backend, "GET", `/ai/runs/${started.id}`)).json()).actions.map((a: any) => a.id)).toEqual(done.actions.map((a: any) => a.id));

      const made = done.actions.find((a: any) => a.tool === "tasks_create");
      await call(backend, "PATCH", `/ai/actions/${made.id}`, { arguments: { ...made.arguments, title: "Shop for snacks and drinks" } });
      const ids = done.actions.map((a: any) => a.id);
      await call(backend, "POST", `/ai/actions/${ids[1]}/reject`);
      const { results } = await (await call(backend, "POST", "/ai/actions/batch", { ids, decision: "accept" })).json();
      expect(results.map((r: any) => r.status)).toEqual(ids.map((_: string, n: number) => (n === 1 ? 409 : 200)));
      expect(backend.state.tasks.some((t) => t.title === "Shop for snacks and drinks")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // The hackathon's and the courses' own times on that Monday: tasks at
  // 10:00, 13:30, 14:00 and 17:00, a lecture 09:00 to 10:30, office hours at 15:00.
  it("plans open tasks into the free work hours, then replans what is overdue", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T08:00:00") });
    try {
      const backend = new DemoBackend(prefixedStorage(localStorage));
      const plan = async (body: object) => (await call(backend, "POST", "/tasks/autoplan", body)).json();
      const clock = (p: any) => [p.title, new Date(p.scheduled_at).toTimeString().slice(0, 5)];

      const preview = await plan({ preview: true, next_work_day: true });
      expect(preview.placements.slice(0, 3).map(clock)).toEqual([
        ["Collect photo consent forms", "10:35"], ["Buy 10 more extension leads", "11:05"], ["Read the urchin grazing paper", "11:40"]
      ]);
      expect(preview.unplaced.length).toBeGreaterThan(0);
      expect(backend.writes).toBe(0);
      expect(backend.state.tasks.find((t) => t.id === preview.placements[0].id)?.scheduled_at).toBeNull();

      const kept = preview.placements.slice(1, 3).map(({ id, scheduled_at }: any) => ({ id, scheduled_at }));
      expect(await plan({ placements: kept })).toMatchObject({ planned: 2, moved: 0, placements: kept });
      await call(backend, "POST", `/tasks/${kept[0].id}/unschedule`);
      expect(backend.state.tasks.find((t) => t.id === kept[0].id)).toMatchObject({ scheduled_at: null, status: "inbox" });

      vi.setSystemTime(new Date("2026-12-26T12:00:00"));
      expect(await plan({ preview: true, next_work_day: true })).toMatchObject({ from: "2026-12-28", to: "2026-12-28" });
      const slipped = kept[1].id;
      const again = await plan({ from: "2026-12-26", to: "2027-01-01", task_ids: [slipped], replan: true, preview: true });
      expect(again.placements.map(clock)).toEqual([["Read the urchin grazing paper", "10:35"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("plans a task before the ones that wait for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T08:00:00") });
    try {
      const backend = new DemoBackend(prefixedStorage(localStorage));
      const s = backend.state;
      s.events = [];
      s.tasks = s.tasks.slice(0, 2);
      const [leads, booth] = s.tasks;
      const open = { status: "inbox" as const, duration_minutes: 30, priority: 0, due_on: null, snoozed_until: null };
      const plan = async (body: object) => (await call(backend, "POST", "/tasks/autoplan", { from: "2026-12-21", preview: true, ...body })).json();

      Object.assign(leads, open, { scheduled_at: null });
      Object.assign(booth, open, { scheduled_at: new Date("2026-12-21T09:20:00").toISOString(), blocked_by: [leads.id] });
      expect(await plan({})).toMatchObject({ placements: [], unplaced: [{ id: leads.id, reason: "blocks" }] });
      const late = { id: leads.id, scheduled_at: new Date("2026-12-21T11:00:00").toISOString() };
      expect(await plan({ placements: [late] })).toMatchObject({ planned: 0, moved: 1 });

      // Both overdue: the one that waits goes second, whatever its priority.
      Object.assign(leads, { scheduled_at: new Date("2026-12-20T09:00:00").toISOString() });
      Object.assign(booth, { scheduled_at: new Date("2026-12-20T10:00:00").toISOString(), priority: 3 });
      const both = await plan({ replan: true, task_ids: [leads.id, booth.id] });
      expect(both.placements.map((p: any) => p.id)).toEqual([leads.id, booth.id]);
    } finally {
      vi.useRealTimers();
    }
  });

  // What Today, a note, Needs you and the sidebar read on every visit. A
  // refusal here puts an error where the screen should be.
  it("answers what the app's screens read instead of refusing it", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const note = backend.state.pages.find((p) => p.kind === "page")!;
    for (const path of ["/needs", "/working", "/presence/away", "/best_hours", "/stuck_tasks", "/follow_ups", "/related?ref=task:1", "/records/unseen", `/records/page/${note.id}/marks`, "/web/watches", "/focus_sessions", "/activity"]) {
      expect((await call(backend, "GET", path)).status, path).toBe(200);
    }
    for (const [method, path] of [["PUT", `/records/page/${note.id}/viewing`], ["DELETE", `/records/page/${note.id}/viewing`], ["POST", `/records/page/${note.id}/seen`], ["POST", "/notifications/read_all"], ["PUT", "/needs/snoozes/changes:1"], ["DELETE", "/needs/snoozes/changes:1"]]) {
      expect((await call(backend, method, path, {})).status, `${method} ${path}`).toBeLessThan(400);
    }
  });

  it("starts and finishes a focus session, completing its task", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const task = backend.state.tasks.find((t) => t.status !== "done")!;
    const { cursor } = await (await call(backend, "GET", "/changes?since=0")).json();
    const started = await (await call(backend, "POST", "/focus_sessions", { task_id: task.id, planned_minutes: 20 })).json();
    expect(started).toMatchObject({ task_id: task.id, task_title: task.title, planned_minutes: 20, ended_at: null });
    expect((await (await call(backend, "PATCH", `/focus_sessions/${started.id}`, { delta: 15, if_planned_minutes: 20 })).json()).planned_minutes).toBe(35);
    const ended = await (await call(backend, "POST", `/focus_sessions/${started.id}/finish`, { outcome: "finished", then: "done" })).json();
    expect(ended.outcome).toBe("finished");
    expect((await (await call(backend, "GET", `/tasks/${task.id}`)).json()).status).toBe("done");
    const feed = await (await call(backend, "GET", `/changes?since=${cursor}`)).json();
    expect(feed.changes.filter((c: any) => c.type === "FocusSession").map((c: any) => c.action)).toEqual(["created", "updated", "updated"]);
  });

  // The app keeps its copy of the workspace under the workspace's id, so a
  // new id is what keeps it from showing the old records after Start over.
  it("is a new workspace after starting over", async () => {
    const storage = prefixedStorage(localStorage);
    const backend = new DemoBackend(storage);
    const before = backend.account;
    expect(new DemoBackend(storage).account).toBe(before);
    backend.reset();
    expect(backend.account).not.toBe(before);
    expect((await (await call(backend, "GET", "/me")).json()).account.id).toBe(backend.account);
    expect(new DemoBackend(storage).account).toBe(backend.account);
  });

  it("offers a question only while the records it is about are there", () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const s = backend.state;
    const lookup = {
      task: (title: string) => s.tasks.find((t) => t.title === title && t.status !== "done"),
      project: () => undefined,
      note: (title: string) => s.pages.find((p) => p.title === title && p.kind !== "folder")?.id
    };
    const offered = () => FIXTURES.filter((f) => playable(f, lookup)).map((f) => f.id);
    expect(offered()).toEqual(FIXTURES.map((f) => f.id));
    s.pages = s.pages.filter((p) => p.title !== "BIO 214 lecture 5, kelp forests");
    s.tasks = s.tasks.filter((t) => t.title !== "Collect photo consent forms");
    expect(offered()).toEqual(["plan-hackathon-week"]);
    s.pages = s.pages.filter((p) => p.title !== "Driftwood Hack" || p.kind === "folder");
    expect(offered()).toEqual([]);
  });

  it("names each scripted change by its task, then its time in the person's format", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T09:00:00") });
    try {
      const backend = new DemoBackend(prefixedStorage(localStorage));
      backend.state.preferences.time_format = "12h";
      const plan = FIXTURES.find((f) => f.id === "plan-hackathon-week")!;
      const summaries = backend.play(plan).map((a) => a.summary);
      expect(summaries[0]).toMatch(/^Schedule “Collect photo consent forms”: \S+ 11:00 am$/);
      expect(summaries.some((s) => /\b0\d:\d\d [ap]m/.test(s))).toBe(false);
      expect(summaries.at(-1)).toMatch(/^Add “.+”: due /);
    } finally {
      vi.useRealTimers();
    }
  });

  // The page's policy refuses code from text, which vitest doesn't enforce, so
  // Function is taken away.
  it("runs its extensions on invented records, and Study changes nothing when it opens", async () => {
    const storage = prefixedStorage(localStorage);
    const backend = new DemoBackend(storage);
    storage.setItem("server", "http://localhost/demo");
    storage.setItem("token", "demo");
    storage.setItem("account", backend.account);
    for (const key of ["ext_installed", "ext_enabled"]) storage.setItem(`${key}:${backend.account}`, '["people","recipes","study"]');
    vi.stubGlobal("Function", function () { throw new EvalError("refused by the page's policy"); });
    const store = new Store(storage, { fetch: backend.fetch });
    try {
      await store.refresh();
      await startExtensions(store);
      const host = hostFor(store)!;
      await vi.waitFor(() => expect(host.views().map((v) => v.name)).toEqual(["People", "Recipes", "Study"]));
      const seeded = structuredClone({ tasks: backend.state.tasks, events: backend.state.events });
      expect(await host.renderView("study", "study", "")).toContain("Marine Ecology");
      const samples = structuredClone(backend.state.records);
      expect(samples!.filter((r) => r.data?.task_id || r.data?.event_id)).toHaveLength(9);
      await new Promise((r) => setTimeout(r, 300));
      expect({ tasks: backend.state.tasks, events: backend.state.events }).toEqual(seeded);
      expect(backend.state.records).toEqual(samples);
      expect(backend.writes).toBe(0);
      expect(await host.renderView("people", "people", "")).toContain("Maren Oduya");
      expect(await host.renderView("recipes", "recipes", "")).toContain("Volunteer chili");
      const course = samples!.find((r) => r.data?.name === "Marine Ecology")!;
      expect((await (await call(backend, "GET", `/pages?reference=study/${course.id}`)).json()).map((p: any) => p.title)).toEqual(["BIO 214 lecture 5, kelp forests"]);

      await host.disable("people");
      await store.flush();
      expect(host.views().map((v) => v.name)).toEqual(["Recipes", "Study"]);
      await host.enable("people");
      await store.flush();
      await vi.waitFor(() => expect(host.views().map((v) => v.name).sort()).toEqual(["People", "Recipes", "Study"]));
      expect(Object.keys(backend.state.preferences.extensions as object).sort()).toEqual(["people", "recipes", "study"]);
    } finally {
      vi.unstubAllGlobals();
      store.stop();
    }
  });

  it("lists in Activity what the person, the AI and an extension changed, and nothing before that", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const receipts = async (query = "") => (await (await call(backend, "GET", `/activity${query}`)).json()).receipts;
    const brief = (r: any) => [r.writer.kind, r.count, ...r.items.map((i: any) => [i.action, i.title, i.fields, i.present])];
    await call(backend, "GET", "/extensions/people/records/people");
    expect(await receipts()).toEqual([]);

    const task = await (await call(backend, "POST", "/tasks", { title: "Print name badges" })).json();
    await call(backend, "PATCH", `/tasks/${task.id}`, { priority: 2 });
    await call(backend, "PATCH", `/tasks/${task.id}`, { due_on: "2026-12-30" });
    await call(backend, "PATCH", "/me", { preferences: { theme: "dark" } });
    const [change, second] = backend.play(FIXTURES.find((f) => f.id === "plan-hackathon-week")!);
    await call(backend, "POST", "/ai/actions/batch", { ids: [change.id, second.id], decision: "accept" });
    await backend.fetch(`${API}/extensions/people/records/people`, { method: "POST", body: JSON.stringify({ data: { name: "Sana Whitcombe" } }), headers: { Authorization: "Bearer demo-ext-people" } });
    await call(backend, "DELETE", `/tasks/${task.id}`);

    const all = await receipts();
    expect(all.map(brief)).toEqual([
      ["you", 1, ["deleted", null, [], false]],
      ["extension", 1, ["created", "Sana Whitcombe", [], true]],
      ["ai", 2],
      ["you", 1, ["updated", null, ["due_on", "priority"], false]],
      ["you", 1, ["created", null, [], false]]
    ]);
    expect(all[2].actions.map((a: any) => a.summary)).toEqual([change.summary, second.summary]);
    expect(all[3].saves).toBe(2);
    expect((await receipts("?writer=ai")).map(brief)).toEqual([["ai", 2]]);
    const page = await (await call(backend, "GET", "/activity?limit=2")).json();
    expect(await receipts(`?after=${encodeURIComponent(page.next)}`)).toEqual(all.slice(2));
  });

  it("lists the recipe and the person that link a person, as the server does", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const about = async (ref: string) => (await (await call(backend, "GET", `/about?ref=${ref}&linking=1`)).json()).connections;
    await about("people/none");
    const maren = backend.state.records!.find((r) => r.data?.name === "Maren Oduya")!;
    expect((await about(`people/${maren.id}`)).map((c: any) => [c.kind, c.title]).sort()).toEqual([["people/people", "Tobias Feld"], ["recipes/recipes", "Volunteer chili"]]);
  });

  it("has a workflow with a finished run, whose changes can be undone", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const read = async (path: string) => (await call(backend, "GET", path)).json();
    const [run] = await read("/workflows/runs");
    const sessions = () => backend.state.tasks.filter((t) => run.actions.some((a: any) => a.arguments.id === t.id));
    expect(run).toMatchObject({ status: "done", workflow: { name: "Study sessions" } });
    expect(new Date(run.created_at).getTime()).toBeLessThanOrEqual(Date.now());
    expect(sessions().map((t) => t.scheduled_at)).toEqual(run.actions.map((a: any) => a.arguments.scheduled_at));
    expect(await read("/workflows")).toMatchObject([{ level: "auto", last_run: { id: run.id, undoable: true } }]);

    for (const a of run.actions) await call(backend, "POST", `/ai/actions/${a.id}/undo`);
    expect(sessions().map((t) => [t.scheduled_at, t.status])).toEqual([[null, "inbox"], [null, "inbox"]]);
    expect(await read("/workflows")).toMatchObject([{ level: "ask", last_run: { undoable: false } }]);
  });

  it("refuses to undo a change whose task was edited or deleted since", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    const [run] = await (await call(backend, "GET", "/workflows/runs")).json();
    const [edited, deleted] = run.actions;
    const undo = async (action: any) => {
      const answer = await call(backend, "POST", `/ai/actions/${action.id}/undo`);
      return [answer.status, (await answer.json()).error];
    };
    await call(backend, "PATCH", `/tasks/${edited.arguments.id}`, { title: "Revise kelp zonation" });
    await call(backend, "DELETE", `/tasks/${deleted.arguments.id}`);
    expect(await undo(edited)).toEqual([409, "This was edited after the change, so undo would lose that edit."]);
    expect(await undo(deleted)).toEqual([409, "What this change touched no longer exists."]);
    expect(backend.state.tasks.find((t) => t.id === edited.arguments.id)).toMatchObject({ title: "Revise kelp zonation", scheduled_at: edited.arguments.scheduled_at });
    expect(backend.state.tasks.some((t) => t.id === deleted.arguments.id)).toBe(false);
  });

  it("counts only changes to the person's records towards the sign-up offer", async () => {
    const backend = new DemoBackend(prefixedStorage(localStorage));
    await call(backend, "PATCH", "/me", { preferences: { theme: "dark" } });
    expect(backend.writes).toBe(0);
    await call(backend, "POST", "/tasks", { title: "Print name badges" });
    await call(backend, "POST", "/pages", { title: "Sponsor thank-yous", body: "" });
    expect(backend.writes).toBe(2);

    // Undo after Autoplan sends one request for each task.
    for (const task of backend.state.tasks.filter((t) => t.scheduled_at)) await call(backend, "POST", `/tasks/${task.id}/unschedule`);
    expect(backend.writes).toBe(3);
  });
});

// @vitest-environment jsdom
// The community Study extension, run by the real host against the fake
// server: the tasks and events its assessments keep, the grade it shows,
// study sessions and deleting with Undo.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import type { CalendarEvent, Task } from "../../src/types";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

async function study(preferences: Record<string, unknown> = {}) {
  const server = fakeServer({ preferences });
  // `before` runs ahead of the next request to a matching address.
  const during: { path?: string; before?: () => Promise<unknown> } = {};
  const fetch: typeof server.fetch = async (url: any, init: any) => {
    const { path, before } = during;
    if (before && String(url).includes(path!)) {
      delete during.before;
      await before();
    }
    return server.fetch(url, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "study")!);
  await host.enable("study");
  await settle();
  await settle();
  const records = (collection: string) => server.state.records.filter((r: any) => r.extension_id === "study" && r.collection === collection);
  // As an MCP client's study_*_add would store it.
  const add = (collection: string, data: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    server.state.records.push({ id, extension_id: "study", collection, data, tags: [] });
    return id;
  };
  // The grade lines of a course page.
  const figures = async (path: string) => {
    const div = document.createElement("div");
    div.innerHTML = await host.renderView("study", "study", path);
    return [...div.querySelectorAll(".ext-figures p")].map((p) => p.textContent!.replace(/\s+/g, " ").trim()).join(" | ");
  };
  return {
    server,
    store,
    during,
    host,
    records,
    add,
    figures,
    list: () => host.renderView("study", "study", ""),
    data: (id: string) => server.state.records.find((r: any) => r.id === id)!.data,
    tasks: () => (server.state.tasks as Task[]).filter((t) => t.record_refs?.some((r) => r.startsWith("study/"))),
    events: () => server.state.events as CalendarEvent[],
    act: (name: string, data: Record<string, unknown>, path = "") => host.viewAction("study", "study", name, data, path),
    undo: (outcome: Awaited<ReturnType<ExtensionHost["viewAction"]>>, path: string) => {
      const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
      return host.viewAction("study", "study", undo.action, { value: undo.value }, path);
    }
  };
}

const today = (day: string) => vi.setSystemTime(new Date(`${day}T09:00:00`));

afterEach(() => {
  vi.useRealTimers();
});

describe("study extension", () => {
  it("keeps a task for a deadline and an event for a timed exam, and ticks the task once it is marked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    // UTC+14, so the exam's time is read in the workspace's zone.
    const s = await study({ timezone: "Pacific/Kiritimati" });
    const course = s.add("courses", { name: "Cell biology", code: "BIOL1001" });
    const report = s.add("assessments", { course_id: course, title: "Lab report", kind: "assignment", due: "2027-03-10", weight: 15 });
    const exam = s.add("assessments", { course_id: course, title: "Midterm", kind: "exam", due: "2027-03-12", at: "09:30", minutes: 90, location: "Hall B", weight: 25 });
    await s.list();
    await vi.waitFor(() => expect(s.data(exam).event_id).toBeTruthy());

    expect(s.tasks()).toEqual([expect.objectContaining({ id: s.data(report).task_id, title: "Lab report · BIOL1001", due_on: "2027-03-10", record_refs: [`study/${report}`] })]);
    expect(s.events()).toEqual([expect.objectContaining({ id: s.data(exam).event_id, title: "Midterm · BIOL1001", location: "Hall B", record_id: exam })]);
    const [event] = s.events();
    expect([Date.parse(event.starts_at), Date.parse(event.ends_at)]).toEqual([Date.parse("2027-03-11T19:30:00Z"), Date.parse("2027-03-11T21:00:00Z")]);

    // Rendering again changes nothing.
    const before = JSON.stringify([s.server.state.records, s.events(), s.tasks()]);
    await s.act("save", { "f.course_id": course, "f.title": "Lab report", "f.kind": "assignment", "f.due": "2027-03-10", "f.weight": "15", "f.score": "12", "f.out_of": "15" }, `${course}/${report}/edit`);
    await vi.waitFor(() => expect(s.tasks()[0].status).toBe("done"));
    expect(JSON.stringify(s.events())).toBe(JSON.stringify(JSON.parse(before)[1]));
  });

  it("keeps one pair of dates for a term and renames it on all of its courses", async () => {
    const s = await study();
    const term = (id: string) => s.data(id).term;
    const [a, b, other] = [["Cell biology", "Spring term"], ["Data structures", "spring term "], ["Creative writing", "Summer school"]].map(([name, term]) => s.add("courses", { name, term }));
    const address = async (section: string) => {
      const div = document.createElement("div");
      div.innerHTML = await s.list();
      return [...div.querySelectorAll(".ext-section")].find((e) => e.querySelector("h2")!.textContent!.startsWith(section))!.querySelector("[data-go^=term]")!.getAttribute("data-go")!;
    };
    const save = async (section: string, term_name: string, starts: string, ends: string) => s.act("save_term", { term_name, starts, ends }, await address(section));
    await save("Spring term", "Spring term", "2027-03-26", "2027-01-04");
    expect(s.records("terms")).toEqual([]);
    await save("Spring term", "Spring 2027", "2027-01-04", "2027-03-26");
    expect([term(a!), term(b!), term(other!)]).toEqual(["Spring 2027", "Spring 2027", "Summer school"]);
    await save("Spring 2027", "Spring 2027", "2027-01-11", "2027-03-26");
    expect(s.records("terms").map((r: any) => r.data)).toEqual([{ name: "Spring 2027", starts: "2027-01-11", ends: "2027-03-26" }]);
  });

  it("takes over a date or tick changed in Lists, also from before it noted them, and a second pass changes nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const lists = (method: string, path: string, body: object) => s.server.fetch(`https://s/api/v1/tasks${path}`, { method, body: JSON.stringify(body) });
    const change = (id: string, attrs: Partial<Task>) => lists("PATCH", `/${s.data(id).task_id}`, attrs);
    // As Study 0.1.3 left them: linked, and changed in Lists since.
    const linked = async (title: string, task: Partial<Task>) => {
      const task_id = crypto.randomUUID();
      const id = s.add("assessments", { course_id: course, title, due: "2027-03-10", task_id });
      await lists("POST", "", { id: task_id, title, due_on: "2027-03-10", record_refs: [`study/${id}`], ...task });
      return id;
    };
    const moved = await linked("Essay", { due_on: "2027-03-12" });
    const finished = await linked("Report", { status: "done" });
    const undated = await linked("Reading", { due_on: null });
    const task = (id: string) => (s.server.state.tasks as Task[]).find((t) => t.id === s.data(id).task_id)!;
    const shown = (id: string) => [s.data(id).due, s.data(id).done ?? false, task(id).due_on, task(id).status];
    const kept = () => structuredClone([moved, finished, undated].map((id) => [s.data(id), task(id)]));
    // A pass goes through the assessments in order, so it is over once the
    // newest has its task.
    const pass = async () => {
      const last = s.add("assessments", { course_id: course, title: "Quiz", due: "2027-03-31" });
      await s.store.refresh();
      await s.host.renderView("study", "study", course);
      await vi.waitFor(() => expect(s.data(last).task_id).toBeTruthy());
    };

    await pass();
    expect([moved, finished, undated].map(shown)).toEqual([
      ["2027-03-12", false, "2027-03-12", "inbox"], ["2027-03-10", true, "2027-03-10", "done"], ["2027-03-10", false, null, "inbox"]
    ]);
    const page = document.createElement("div");
    page.innerHTML = await s.host.renderView("study", "study", course);
    const section = (title: string) => [...page.querySelectorAll("section")].find((e) => e.querySelector("h2")?.textContent?.includes(title))?.textContent ?? "";
    expect([section("Upcoming").includes("Report"), section("Done").includes("Report")]).toEqual([false, true]);
    // Another device's pass finds the same records.
    const first = kept();
    await pass();
    expect(kept()).toEqual(first);

    // Each side's later change goes to the other.
    await change(moved, { due_on: "2027-03-15" });
    await change(finished, { status: "inbox" });
    s.data(undated).due = "2027-03-20";
    await pass();
    expect([moved, finished, undated].map(shown)).toEqual([
      ["2027-03-15", false, "2027-03-15", "inbox"], ["2027-03-10", false, "2027-03-10", "inbox"], ["2027-03-20", false, "2027-03-20", "inbox"]
    ]);

    // A score ticks the task once: unticked in Lists it stays open, and
    // removing the score of a ticked one reopens it.
    s.data(moved).score = 70;
    s.data(finished).score = 80;
    await pass();
    expect([task(moved).status, task(finished).status]).toEqual(["done", "done"]);
    await change(moved, { status: "inbox" });
    delete s.data(finished).score;
    await pass();
    expect([task(moved).status, task(finished).status]).toEqual(["inbox", "inbox"]);
  });

  it("follows a task ticked in Lists from the Coming up widget, and leaves a due date that another device saved after the task", async () => {
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const stamp = (row: object, minutes: number) => Object.assign(row, { updated_at: new Date(Date.now() + minutes * 60_000).toISOString() });
    const made = (title: string, data: object, task: object) => {
      const task_id = crypto.randomUUID();
      const id = s.add("assessments", { course_id: course, title, due: "2099-03-10", task_id, task_due: "2099-03-10", ...data });
      stamp(s.server.state.records.find((r: any) => r.id === id)!, -5);
      s.server.state.tasks.push({ id: task_id, title, due_on: "2099-03-10", status: "inbox", position: 1, tags: [], record_refs: [`study/${id}`], ...task });
      return { id, task: s.server.state.tasks.at(-1)! };
    };
    const essay = made("Essay", {}, { status: "done" }), report = made("Report", { due: "2099-03-20", task_due: "2099-03-20" }, {});
    // This device has the record as it is now, and the task from before it.
    for (const { task } of [essay, report]) stamp(task, -10);
    const draw = async () => { await s.host.render("study", "coming-up", { route: "", pageId: null } as never); await new Promise((r) => setTimeout(r, 300)); };
    await s.store.refresh();
    await draw();
    expect([s.data(essay.id).done, s.data(report.id).due]).toEqual([undefined, "2099-03-20"]);
    s.server.state.tasks = s.server.state.tasks.filter((t: any) => t !== report.task);
    s.server.state.records = s.server.state.records.filter((r: any) => r.id !== report.id);
    stamp(essay.task, 0);
    await s.store.refresh();
    await draw();
    await vi.waitFor(() => expect(s.data(essay.id).done).toBe(true));
  });

  it("draws the open tab again once a visit has taken over ticks from Lists, and then stops", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const ids = ["Essay", "Report"].map((title) => s.add("assessments", { course_id: course, title, due: "2027-03-10" }));
    await s.list();
    await vi.waitFor(() => expect(ids.every((id) => s.data(id).task_id)).toBe(true));
    // The tab draws again each time this moves on (extensions/view.tsx).
    const version = () => s.store.extensionRecordsVersion;
    const quiet = async () => {
      let last;
      do { last = version(); await new Promise((r) => setTimeout(r, 400)); } while (version() !== last);
      return last;
    };
    await quiet();
    for (const id of ids) await s.server.fetch(`https://s/api/v1/tasks/${s.data(id).task_id}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    await s.store.refresh();
    const visited = await quiet();

    await s.list();
    expect(await quiet()).toBe(visited + 1);
    expect(await s.list()).not.toContain("Next two weeks");
    expect(await quiet()).toBe(visited + 1);
  });

  it("takes over an exam time moved in the Calendar, unless the exam was moved in Study or the event read is an old copy", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study({ timezone: "Australia/Sydney" });
    const course = s.add("courses", { name: "Cell biology" });
    const exam = s.add("assessments", { course_id: course, title: "Midterm", due: "2027-03-12", at: "09:30" });
    const shown = () => [s.data(exam).due, s.data(exam).at, s.data(exam).minutes, s.events()[0].starts_at, s.events()[0].ends_at].join(" ");
    const move = (starts_at: string, ends_at: string) => Object.assign(s.events()[0], { starts_at, ends_at, updated_at: new Date().toISOString() });
    await s.list();
    await vi.waitFor(() => expect(s.data(exam).event_seen).toBeTruthy());

    today("2027-03-02");
    move("2027-03-14T22:00:00Z", "2027-03-15T00:00:00Z");
    await s.list();
    await vi.waitFor(() => expect(shown()).toBe("2027-03-15 09:00 120 2027-03-14T22:00:00Z 2027-03-15T00:00:00Z"));

    today("2027-03-03");
    move("2027-03-15T22:00:00Z", "2027-03-16T00:00:00Z");
    Object.assign(s.data(exam), { due: "2027-03-20" });
    await s.store.refresh();
    await s.list();
    await vi.waitFor(() => expect(shown()).toBe("2027-03-20 09:00 120 2027-03-19T22:00:00.000Z 2027-03-20T00:00:00.000Z"));

    Object.assign(s.events()[0], { starts_at: "2027-03-14T22:00:00Z", ends_at: "2027-03-15T00:00:00Z", updated_at: "2026-10-01T00:00:00Z" });
    await s.list();
    await vi.waitFor(() => expect(shown()).toBe("2027-03-20 09:00 120 2027-03-19T22:00:00.000Z 2027-03-20T00:00:00.000Z"));
  });

  it("makes no exam event while it can't read the calendar, however often the tab draws, and one once it can", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const exam = s.add("assessments", { course_id: course, title: "Midterm", kind: "exam", due: "2027-03-12", at: "09:30" });
    // The connection drops before this device has read the exam's events.
    s.during.path = "/calendar_events";
    s.during.before = async () => { s.server.state.down = true; };
    const queued = () => s.store.outbox.filter((e) => e.kind === "event.create").length;
    for (let i = 0; i < 3; i++) {
      await s.list();
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(s.server.state.down).toBe(true);
    expect(queued()).toBe(0);

    s.server.state.down = false;
    await s.store.refresh();
    await s.list();
    await vi.waitFor(() => expect(s.data(exam).event_id).toBeTruthy());
    expect(s.events().map((e) => e.id)).toEqual([s.data(exam).event_id]);
  });

  it("makes one task offline for each marked or finished assessment, however often the tab draws, and ticks it once it can", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const marked = s.add("assessments", { course_id: course, title: "Essay", due: "2027-03-10", score: 80 });
    const finished = s.add("assessments", { course_id: course, title: "Reading", due: "2027-03-12", done: true });
    // The connection drops as Study makes the first task.
    s.during.path = "/tasks";
    s.during.before = async () => { s.server.state.down = true; };
    const made = () => [...s.store.tasks.values()].filter((t) => / · /.test(t.title)).map((t) => t.title).sort();
    for (let i = 0; i < 3; i++) {
      await s.list();
      await new Promise((r) => setTimeout(r, 300));
    }
    expect(s.server.state.down).toBe(true);
    expect(made()).toEqual(["Essay · Cell biology", "Reading · Cell biology"]);

    s.server.state.down = false;
    await s.store.refresh();
    await vi.waitFor(() => expect(s.store.pending).toBe(0));
    await s.list();
    await vi.waitFor(() => expect(s.tasks().map((t) => [t.id, t.status])).toEqual([[s.data(marked).task_id, "done"], [s.data(finished).task_id, "done"]]));
    await vi.waitFor(() => expect([s.data(marked).done, s.data(finished).done]).toEqual([true, true]));
  });

  // Two assessments made elsewhere, whose tasks this device made offline and
  // could not tick yet.
  async function unticked(first: Record<string, unknown>, second: Record<string, unknown>) {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const ids = [first, second].map((data, i) => s.add("assessments", { course_id: course, title: ["Essay", "Reading"][i], due: "2027-03-10", ...data }));
    s.during.path = "/tasks";
    s.during.before = async () => { s.server.state.down = true; };
    const pass = async () => { await s.list(); await new Promise((r) => setTimeout(r, 300)); };
    await pass();
    const task = (title: string) => [...s.store.tasks.values()].find((t) => t.title === `${title} · Cell biology`);
    expect([task("Essay")?.status, task("Reading")?.status]).toEqual(["inbox", "inbox"]);
    return {
      ...s,
      ids,
      pass,
      task,
      save: async (id: string, title: string, fields: Record<string, string>) => {
        await s.act("save", { "f.course_id": course, "f.title": title, ...fields }, `${course}/${id}/edit`);
        await pass();
      },
      online: async () => {
        s.server.state.down = false;
        await s.store.refresh();
        await vi.waitFor(() => expect(s.store.pending).toBe(0));
        await pass();
      }
    };
  }

  it.each([
    ["gets a time", { "f.due": "2027-03-10", "f.at": "09:00" }],
    ["loses its due date", { "f.due": "" }]
  ])("keeps an assessment finished when it %s before its task could be ticked", async (_label, fields) => {
    const s = await unticked({ done: true }, {});
    const [essay] = s.ids;
    await s.save(essay, "Essay", fields);
    await s.online();
    expect(s.data(essay).done).toBe(true);
    await s.save(essay, "Essay", { "f.due": "2027-03-20" });
    await vi.waitFor(() => expect(s.tasks().find((t) => t.id === s.data(essay).task_id)).toMatchObject({ status: "done", due_on: "2027-03-20" }));
  });

  it("moves an assessment's task offline while an earlier one can't be ticked, and leaves that one open once its score is removed", async () => {
    const s = await unticked({ done: true, score: 80 }, {});
    const [essay, reading] = s.ids;
    await s.save(reading, "Reading", { "f.due": "2027-03-20" });
    expect(s.task("Reading")?.due_on).toBe("2027-03-20");

    await s.save(essay, "Essay", { "f.due": "2027-03-10", "f.score": "" });
    await s.online();
    expect(s.tasks().map((t) => [t.title, t.status, t.due_on])).toEqual([["Essay · Cell biology", "inbox", "2027-03-10"], ["Reading · Cell biology", "inbox", "2027-03-20"]]);
    expect(s.data(essay).done).toBeUndefined();
  });

  it("keeps a finished assessment and its task through a time added and removed, and a due date cleared and set again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const essay = s.add("assessments", { course_id: course, title: "Essay", due: "2027-03-10" });
    const save = (fields: Record<string, string>) => s.act("save", { "f.course_id": course, "f.title": "Essay", ...fields }, `${course}/${essay}/edit`);
    await s.list();
    await vi.waitFor(() => expect(s.data(essay).task_id).toBeTruthy());
    const { task_id } = s.data(essay);
    const setStatus = async (status: string) => {
      await s.server.fetch(`https://s/api/v1/tasks/${task_id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await s.store.refresh();
    };
    await setStatus("done");
    await s.list();
    await vi.waitFor(() => expect(s.data(essay).done).toBe(true));

    await save({ "f.due": "2027-03-10", "f.at": "09:00" });
    await vi.waitFor(() => expect(s.data(essay).event_id).toBeTruthy());
    expect(s.data(essay)).toMatchObject({ task_id, done: true });
    await save({ "f.due": "" });
    await vi.waitFor(() => expect(s.events()).toEqual([]));
    await save({ "f.due": "2027-03-20" });
    await vi.waitFor(() => expect(s.tasks()).toEqual([expect.objectContaining({ id: task_id, status: "done", due_on: "2027-03-20" })]));
    await vi.waitFor(() => expect(s.data(essay)).toMatchObject({ task_id, task_due: "2027-03-20", done: true }));

    // The assessment's own page follows Lists too.
    await setStatus("inbox");
    await s.host.renderView("study", "study", `${course}/${essay}`);
    await vi.waitFor(() => expect(s.data(essay).done).toBeUndefined());
  });

  it.each([
    ["while a pass takes over the task's date", { task_due: "2027-03-10" }, true],
    ["for an assessment from before Study noted the task's date", {}, false]
  ])("keeps a due date saved in Study %s", async (_label, noted, midPass) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const task_id = crypto.randomUUID();
    const essay = s.add("assessments", { course_id: course, title: "Essay", due: "2027-03-10", task_id, ...noted });
    await s.server.fetch("https://s/api/v1/tasks", { method: "POST", body: JSON.stringify({ id: task_id, title: "Essay", due_on: "2027-03-15", record_refs: [`study/${essay}`] }) });
    await s.store.refresh();
    const save = () => s.act("save", { "f.course_id": course, "f.title": "Essay", "f.due": "2027-03-25" }, `${course}/${essay}/edit`);
    if (midPass) {
      // The pass has read the assessment and its task by the time it asks for events.
      Object.assign(s.during, { path: `record_id=${essay}`, before: save });
      await s.list();
    } else await save();
    await vi.waitFor(() => expect([s.data(essay).due, s.data(essay).task_due, s.tasks()[0].due_on]).toEqual(["2027-03-25", "2027-03-25", "2027-03-25"]));
  });

  it.each([["task", {}], ["event", { at: "09:30" }]])("leaves no %s behind when an assessment is deleted during a pass, and goes on to the next one", async (_label, timed) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const essay = s.add("assessments", { course_id: course, title: "Essay", due: "2027-03-10", ...timed });
    const report = s.add("assessments", { course_id: course, title: "Report", due: "2027-03-12" });
    Object.assign(s.during, { path: `record_id=${essay}`, before: () => s.act("delete_assessment", { value: essay }, `${course}/${essay}`) });
    await s.host.renderView("study", "study", `${course}/${essay}`);
    await vi.waitFor(() => expect(s.data(report).task_id).toBeTruthy());
    expect(s.records("assessments").map((r: any) => r.id)).toEqual([report]);
    expect([s.tasks().map((t) => t.title), s.events()]).toEqual([["Report · Cell biology"], []]);
  });

  it.each([
    ["a marked quiz under the target", [{ weight: 10, score: 6, out_of: 10 }], 75, "60% of 10% marked | Needs 76.7% on the rest for 75%"],
    ["unweighted work, which counts for nothing", [{ score: 2, out_of: 10 }, { weight: 50, score: 40, out_of: 50 }], 75, "80% of 50% marked | Needs 70% on the rest for 75%"],
    ["a target already secured", [{ weight: 80, score: 80, out_of: 80 }], 75, "100% of 80% marked | 75% reached"],
    ["a score out of 100 when out_of is unset", [{ weight: 20, score: 85 }], null, "85% of 20% marked"]
  ])("shows the grade for %s", async (_label, marks, target, shown) => {
    const s = await study();
    const course = s.add("courses", target == null ? { name: "Maths" } : { name: "Maths", target });
    marks.forEach((m, i) => s.add("assessments", { course_id: course, title: `Task ${i}`, ...m }));
    expect(await s.figures(course)).toBe(shown);
  });

  it("plans study sessions due before the assessment, and Undo puts back the ones they replaced", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology" });
    const exam = s.add("assessments", { course_id: course, title: "Final", due: "2027-03-09", at: "09:00", weight: 40 });
    const sessions = () => s.tasks().filter((t) => t.title.startsWith("Study for"));

    await s.act("plan_sessions", { count: "2", minutes: "45" }, `${course}/${exam}/sessions`);
    expect(sessions().map((t) => [t.title, t.due_on, t.duration_minutes])).toEqual([["Study for Final (1/2)", "2027-03-04", 45], ["Study for Final (2/2)", "2027-03-08", 45]]);

    const outcome = await s.act("plan_sessions", { count: "4" }, `${course}/${exam}/sessions`);
    expect(sessions().map((t) => t.due_on)).toEqual(["2027-03-02", "2027-03-04", "2027-03-06", "2027-03-08"]);
    expect(outcome.toast).toMatchObject({ text: "Added 4 study sessions for Final" });

    await s.undo(outcome, `${course}/${exam}`);
    expect(sessions().map((t) => [t.title, t.duration_minutes])).toEqual([["Study for Final (1/2)", 45], ["Study for Final (2/2)", 45]]);
    expect(s.data(exam).session_ids).toHaveLength(2);
  });

  it("deletes a course with its assessments, tasks and events, and Undo brings them all back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-01");
    const s = await study();
    const course = s.add("courses", { name: "Cell biology", code: "BIOL1001" });
    const report = s.add("assessments", { course_id: course, title: "Lab report", due: "2027-03-10" });
    s.add("assessments", { course_id: course, title: "Midterm", due: "2027-03-12", at: "09:30" });
    await s.list();
    await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    await s.act("plan_sessions", { count: "1" }, `${course}/${report}/sessions`);

    const outcome = await s.act("delete_course", { value: course }, course);
    expect([s.records("courses"), s.records("assessments"), s.tasks(), s.events()]).toEqual([[], [], [], []]);

    await s.undo(outcome, "");
    await vi.waitFor(() => expect(s.events()).toHaveLength(1));
    expect(s.records("assessments").map((r: any) => r.data.title).sort()).toEqual(["Lab report", "Midterm"]);
    expect(s.tasks().map((t) => t.title).sort()).toEqual(["Lab report · BIOL1001", "Study for Lab report (1/1)"]);
  });
});

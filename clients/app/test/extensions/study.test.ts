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
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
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

  it.each([
    ["nothing marked", [], 75, "Nothing marked yet"],
    ["a marked quiz under the target", [{ weight: 10, score: 6, out_of: 10 }], 75, "60% of 10% marked | Needs 76.7% on the rest for 75%"],
    ["unweighted work, which counts for nothing", [{ score: 2, out_of: 10 }, { weight: 50, score: 40, out_of: 50 }], 75, "80% of 50% marked | Needs 70% on the rest for 75%"],
    ["a target already secured", [{ weight: 80, score: 80, out_of: 80 }], 75, "100% of 80% marked | 75% reached"],
    ["a target out of reach", [{ weight: 90, score: 30, out_of: 90 }], 75, "33.3% of 90% marked | 75% is out of reach"],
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

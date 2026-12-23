// @vitest-environment jsdom
// The community Goals extension, run by the real host against the fake
// server: progress from a project's or tag's tasks and the time report,
// the weekly review note, and the Time view's ranges.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const THESIS = "11111111-1111-4111-8111-111111111111";
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

const task = (id: string, title: string, extra: Record<string, unknown>) => ({ id, title, status: "planned", position: 1, tags: [], ...extra });

async function goals(tasks: unknown[] = [], preferences: Record<string, unknown> = {}) {
  const server = fakeServer({ tasks: tasks as never, preferences });
  // Thesis has 2h this week; #running 45m.
  server.state.timeReport = ({ from, to }) => ({
    from, to, minutes: 165,
    by_day: [{ date: from, minutes: 120 }, { date: to, minutes: 45 }],
    by_project: [
      { project_id: THESIS, name: "Thesis", keyword: null, archived: false, minutes: 120, tasks: 2 },
      { project_id: null, name: "No project", keyword: null, archived: false, minutes: 45, tasks: 1 }
    ],
    by_tag: [{ tag: "running", minutes: 45 }]
  });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "goals")!);
  await host.enable("goals");
  await settle();
  const records = (collection: string) => server.state.records.filter((r: any) => r.extension_id === "goals" && r.collection === collection);
  const add = (data: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    server.state.records.push({ id, extension_id: "goals", collection: "goals", data, tags: [] });
    return id;
  };
  const page = async (view: string, path: string) => {
    const div = document.createElement("div");
    div.innerHTML = await host.renderView("goals", view, path);
    return div;
  };
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("goals", "goals", name, data, path);
  return { server, store, host, records, add, page, act };
}

const today = (day: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${day}T09:00:00`));
};

afterEach(() => {
  vi.useRealTimers();
});

describe("goals extension", () => {
  it("counts a project's tasks and time this week, or a tag's when it has no project", async () => {
    today("2027-03-10");
    const s = await goals([
      task("a", "Outline", { project_id: THESIS, status: "done" }),
      task("b", "Draft chapter 1", { project_id: THESIS }),
      task("c", "Long run", { tags: ["Running"], status: "done" })
    ]);
    s.add({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, tag: "running", hours: 5, due_on: "2027-03-13", position: 0 });
    s.add({ title: "Run more", tag: "running", position: 1 });
    s.add({ title: "Learn Welsh", position: 2, status: "done" });

    const div = await s.page("goals", "");
    const rows = [...div.querySelectorAll(".ext-rows li")].map((li) => li.textContent!.replace(/\s+/g, " ").trim());
    expect(rows).toEqual([
      "Finish the thesis1 of 2 tasks · 2h of 5h this week · Due in 3 days",
      "Run more1 of 1 tasks · 45m this week",
      "Learn WelshDone"
    ]);
    // This week runs from Monday.
    expect(s.server.state.timeReportAsks.at(-1)).toEqual({ from: "2027-03-08", to: "2027-03-10" });

    const detail = await s.page("goals", s.records("goals")[0].id);
    expect([...detail.querySelectorAll(".ext-stat")].map((el) => `${el.querySelector("dt")!.textContent} ${el.querySelector("dd")!.textContent}`))
      .toEqual(["Tasks done 1 of 2", "This week 2h of 5h", "Due 13 Mar"]);
  });

  it("writes the week's review note once, so later edits to it stay", async () => {
    today("2027-03-10");
    const s = await goals([task("a", "Outline", { project_id: THESIS, status: "done", completed_at: "2027-03-09T10:00:00Z" })]);
    s.add({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}` });
    const before = s.server.state.pages.length;
    const unwritten = await s.page("goals", "");
    expect([...unwritten.querySelectorAll("p.muted")].map((p) => p.textContent)).toContain("Not written for this week yet");

    expect((await s.act("review", {})).toast).toMatchObject({ text: "Wrote this week's review" });
    const [review] = s.records("reviews");
    expect(review.data.week).toBe("2027-03-08");
    const note = s.server.state.pages.find((p: any) => p.id === review.data.page_id);
    expect(note.title).toBe("Weekly review, week of 8 March 2027");
    expect(note.body).toBe("Week of 8 March 2027, 2h 45m logged.\n\n## Finish the thesis\n\n1 of 1 tasks · 2h this week\n\n- [x] Outline\n\n## Time by project\n\n- Thesis: 2h\n- No project: 45m\n");

    expect((await s.act("review", {})).toast).toMatchObject({ text: "This week's review is already written" });
    expect(s.server.state.pages.length).toBe(before + 1);
    expect((await s.page("goals", "")).querySelector("[data-action='review']")).toBeNull();
  });

  it.each([
    ["month_day", "Due Mar 13", "Week of March 8, 2027, 2h 45m logged."],
    ["dmy", "Due 13/03/2027", "Week of 08/03/2027, 2h 45m logged."]
  ])("writes dates in the workspace's %s format", async (format, due, line) => {
    today("2027-03-10");
    const s = await goals([], { date_format: format });
    s.add({ title: "Finish the thesis", due_on: "2027-03-13" });
    const detail = await s.page("goals", s.records("goals")[0].id);
    expect([...detail.querySelectorAll(".ext-stat")].map((el) => `${el.querySelector("dt")!.textContent} ${el.querySelector("dd")!.textContent}`)).toContain(due);
    await s.act("review", {});
    const note = s.server.state.pages.find((p: any) => p.id === s.records("reviews")[0].data.page_id);
    expect(note.title).toBe("Weekly review, week of 8 March 2027");
    expect(note.body.split("\n")[0]).toBe(line);
  });

  it("shows goals with their tasks alone when the time report can't be reached", async () => {
    today("2027-03-10");
    const s = await goals([task("a", "Outline", { project_id: THESIS, status: "done" })]);
    s.add({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, hours: 5 });
    s.server.state.timeReport = () => { throw new Error("offline"); };
    const rows = [...(await s.page("goals", "")).querySelectorAll(".ext-rows li")].map((li) => li.textContent!.replace(/\s+/g, " ").trim());
    expect(rows).toEqual(["Finish the thesis1 of 1 tasks"]);
    expect((await s.page("time", "")).textContent).toContain("Time needs a connection to your server");
  });

  it("saves a goal with its project or tag, and refuses an empty title or zero hours", async () => {
    const s = await goals();
    const made = await s.act("save", { "f.title": " Finish the thesis ", "f.project": `aquamarine/note-x,aquamarine/project-${THESIS}`, "f.tag": "#thesis, uni", "f.hours": "4.5", "f.due_on": "" }, "new");
    const id = made.path as string;
    expect(s.records("goals").find((r: any) => r.id === id)!.data).toEqual({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, tag: "thesis", hours: 4.5, position: 0 });

    const refused = await s.act("save", { "f.title": "", "f.hours": "0" }, `${id}/edit`);
    expect(refused.path).toBe(`${id}/edit`);
    const form = await s.page("goals", `${id}/edit`);
    expect(form.textContent).toContain("Write the goal.");
    expect(form.textContent).toContain("More than 0, or leave it empty");
  });

  it("marks a goal done, and Undo makes it active again", async () => {
    const s = await goals();
    const id = s.add({ title: "Run more", tag: "running" });
    const outcome = await s.act("status", { value: "done" }, id);
    expect(s.records("goals")[0].data.status).toBe("done");
    const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
    await s.act(undo.action, { value: undo.value }, id);
    expect(s.records("goals")[0].data).not.toHaveProperty("status");
  });

  it.each([
    ["", { from: "2027-03-08", to: "2027-03-10" }],
    ["last-week", { from: "2027-03-01", to: "2027-03-07" }],
    ["30-days", { from: "2027-02-09", to: "2027-03-10" }],
    ["year", { from: "2026-03-11", to: "2027-03-10" }]
  ])("goes to the Time view's %j range and asks for its dates", async (path, range) => {
    today("2027-03-10");
    const s = await goals();
    const chosen = await s.host.viewAction("goals", "time", "range", { value: path }, "elsewhere");
    expect(chosen.path).toBe(path);
    const div = await s.page("time", path);
    expect(div.querySelector<HTMLSelectElement>('select[data-action="range"]')!.value).toBe(path);
    expect(s.server.state.timeReportAsks.at(-1)).toEqual(range);
    expect([...div.querySelectorAll(".ext-stat")].map((el) => el.querySelector("dd")!.textContent)).toEqual(["2h 45m", path === "" ? "55m" : expect.any(String), "3"]);
  });

  it("tells two projects with the same name apart in the Time view", async () => {
    const s = await goals();
    s.server.state.timeReport = ({ from, to }) => ({
      from, to, minutes: 165,
      by_day: [{ date: from, minutes: 165 }],
      by_project: [
        { project_id: THESIS, name: "Thesis", keyword: "thesis", archived: false, minutes: 120, tasks: 2 },
        { project_id: "p-old", name: "Thesis", keyword: null, archived: true, minutes: 45, tasks: 1 }
      ],
      by_tag: []
    });
    const div = await s.page("time", "");
    expect([...div.querySelectorAll(".ext-rows li .muted")].map((el) => el.textContent)).toEqual(["#thesis · 2 tasks", "Archived · 1 task"]);
  });

  it("passes only dates to the time report", async () => {
    const s = await goals();
    await s.host.call("goals", "reports.time", [{ from: "2027-03-01", to: "2027-03-07", extra: 1 }]);
    expect(s.server.state.timeReportAsks.at(-1)).toEqual({ from: "2027-03-01", to: "2027-03-07" });
    await expect(s.host.call("goals", "reports.time", [{ from: "last monday" }])).rejects.toThrow("from must be a date such as 2027-03-01");
  });

  it("shows the Time view empty when nothing was logged", async () => {
    const s = await goals();
    s.server.state.timeReport = null;
    const div = await s.page("time", "");
    expect(div.querySelector(".ext-stats")).toBeNull();
    expect(div.textContent).toContain("No focus sessions or done tasks this week");
  });
});

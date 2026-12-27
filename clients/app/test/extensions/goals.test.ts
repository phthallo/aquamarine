// @vitest-environment jsdom
// The community Goals extension, run by the real host against the fake
// server: progress from a project's or tag's tasks and the time report,
// the weekly review note, and the Time view's ranges.
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeAi, fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineFrame } from "../../src/extensions/frame_host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { appParts } from "../../src/extensions/app_parts";
import { extensionViewScreen } from "../../src/extensions/view";
import { clearNote } from "../../src/notify";
import type { Nav } from "../../src/screens/shell";
import { declarations } from "../css_rules";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const THESIS = "11111111-1111-4111-8111-111111111111";
const GOAL_TASK = "22222222-2222-4222-8222-222222222222";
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

async function goals(tasks: unknown[] = [], preferences: Record<string, unknown> = {}, sandbox = inlineSandbox) {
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
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox });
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
    expect([...detail.querySelectorAll(".goal-facts")].map((el) => [...el.children].map((c) => c.textContent).join(", ")))
      .toEqual(["1 of 2 tasks, Due in 3 days", "Time, 2h of 5h this week"]);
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
    ["month_day", "Due May 13", "Week of March 8, 2027, 2h 45m logged."],
    ["dmy", "Due 13/05/2027", "Week of 08/03/2027, 2h 45m logged."]
  ])("writes dates in the workspace's %s format", async (format, due, line) => {
    today("2027-03-10");
    const s = await goals([], { date_format: format });
    s.add({ title: "Finish the thesis", due_on: "2027-05-13" });
    const detail = await s.page("goals", s.records("goals")[0].id);
    expect(detail.querySelector(".goal-facts")!.textContent).toBe(due);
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
    const made = await s.act("save", { "f.title": " Finish the thesis ", "f.project": `aquamarine/project-${THESIS}`, "f.tag": "#thesis, uni", "f.hours": "4.5", "f.due_on": "" }, "new");
    const id = made.path as string;
    expect(s.records("goals").find((r: any) => r.id === id)!.data).toEqual({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, tag: "thesis", hours: 4.5, position: 0 });

    const refused = await s.act("save", { "f.title": "", "f.hours": "0" }, `${id}/edit`);
    expect(refused.path).toBe(`${id}/edit`);
    const form = await s.page("goals", `${id}/edit`);
    expect(form.textContent).toContain("Write the goal.");
    expect(form.textContent).toContain("More than 0, or leave it empty");
  });

  // An app older than the picker's `kinds` still offers every record.
  it("says so when another record is chosen as the project, saves nothing and keeps what was typed", async () => {
    const s = await goals();
    const typed = { "f.title": "Finish the thesis", "f.project": ["aquamarine/event-e1"], "f.tag": "uni", "f.hours": "4", "f.due_on": "2027-03-13", "f.why": "To graduate" };
    expect((await s.act("save", typed, "new")).path).toBe("new");
    expect(s.records("goals")).toEqual([]);
    const form = await s.page("goals", "new");
    const field = form.querySelector("[name='f.project']")!.closest(".ext-field")!;
    expect(field.querySelector("[role=alert]")!.textContent).toBe("Only a project can be chosen here.");
    expect(Object.fromEntries([...form.querySelectorAll<HTMLInputElement>("[name^='f.']")].map((el) => [el.name, el.value])))
      .toEqual({ ...typed, "f.project": "aquamarine/event-e1" });
    await s.page("goals", "");
    expect((await s.page("goals", "new")).querySelector<HTMLInputElement>("[name='f.title']")!.value).toBe("");
  });

  it("offers only projects as the project, also when many other records match first", async () => {
    const s = await goals([task("t1", "Drift tyres", {})]);
    for (let i = 0; i < 9; i++) s.server.state.pages.push({ id: `n${i}`, title: `Drift ${i}`, kind: "page", tags: [], position: i });
    s.server.state.projects.push({ id: THESIS, name: "Continental drift", position: 1 });
    await s.store.refresh();
    s.host.makeFrame = inlineFrame;
    const screen = extensionViewScreen(s.store, { go: vi.fn() } as unknown as Nav, "ext/goals/goals/new");
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); s.store.stop(); });
    const box = await vi.waitFor(() => {
      const found = screen.el.querySelector<HTMLInputElement>("input[placeholder*='project']");
      expect(found?.getAttribute("role")).toBe("combobox");
      return found!;
    });
    box.value = "drift";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect([...box.closest(".ext-combo")!.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual(["Continental drift"]));
  });

  it.each([
    ["nothing else", {}, ""],
    ["a due date", { due_on: "2027-03-13" }, "Due in 3 days"],
    ["hours a week", { hours: 3 }, ""],
    ["why it matters", { why: "To feel better" }, "To feel better"]
  ])("asks once for a project or tag on a goal with neither and %s", async (_, data, beside) => {
    today("2027-03-10");
    const s = await goals();
    const id = s.add({ title: "Run more", ...data });
    const div = await s.page("goals", id);
    expect([...div.querySelectorAll(".goal-main .ext-empty p")].map((p) => p.textContent)).toEqual(["Link a project or a tag to count its tasks and time"]);
    expect(div.querySelector(".ext-empty [data-go]")!.getAttribute("data-go")).toBe(`${id}/edit`);
    expect(div.querySelector(".goal-side")?.textContent ?? "").toBe(beside);
    s.records("goals")[0].data.tag = "running";
    expect((await s.page("goals", id)).querySelector(".ext-empty")).toBeNull();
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

  // The released 0.1.11 updates the extension from the server by itself.
  it("links the open tasks and leaves the Goal keeper out in an app without ui.part", async () => {
    today("2027-03-10");
    const s = await goals([task(GOAL_TASK, "Draft chapter 1", { project_id: THESIS }), task("t2", "Outline", { project_id: THESIS, status: "done" })], {},
      (code, init) => inlineSandbox(`aquamarine = { ...aquamarine, ui: { ...aquamarine.ui, part: undefined } };\n${code}`, init));
    const id = s.add({ title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, why: "To graduate" });
    const div = await s.page("goals", id);
    expect(div.querySelector("h1")!.textContent).toBe("Finish the thesis");
    expect([...div.querySelectorAll(".goal-tasks li [data-ref]")].map((el) => el.getAttribute("data-ref"))).toEqual([`aquamarine/task-${GOAL_TASK}`]);
    expect(div.querySelector(".goal-facts strong")!.textContent).toBe("1 of 2 tasks");
    expect(div.querySelector("[data-app-part]")).toBeNull();
  });

  it("shows the Time view empty when nothing was logged", async () => {
    const s = await goals();
    s.server.state.timeReport = null;
    const div = await s.page("time", "");
    expect(div.querySelector(".ext-stats")).toBeNull();
    expect(div.textContent).toContain("No focus sessions or done tasks this week");
  });
});

// The parts of a goal's page that the app draws (extensions/app_parts.ts),
// in the real view.
describe("a goal's next step and keeper", () => {
  const GOAL = "33333333-3333-4333-8333-333333333333";
  const step = (id: string, title: string, more = {}) => ({ id, run_id: "r1", tool: "tasks_create", summary: `Create task “${title}”`, arguments: { title, project_id: THESIS }, created_at: `2027-03-10T07:00:0${id.at(-1)}Z`, goal: { id: GOAL, reason: "It comes first" }, workflow_name: "Goal keeper", undoable: true, ...more });

  async function open({ actions = [] as object[], keeper = { on: true } as object | null, tasks = [task("t1", "Draft chapter 1", { project_id: THESIS }), task("t2", "Outline", { project_id: THESIS })], data = {}, ai: aiOn = true } = {}) {
    today("2027-03-10");
    clearNote();
    const s = await goals(tasks, { timezone: "UTC" });
    s.server.me.user.ai_enabled = aiOn;
    s.server.state.today = "2027-03-10";
    s.server.state.records.push({ id: GOAL, extension_id: "goals", collection: "goals", data: { title: "Finish the thesis", project: `aquamarine/project-${THESIS}`, ...data }, tags: [] });
    if (keeper) {
      s.server.state.agents.push({ id: "agent-1", user_id: "agent-1", name: "Goal keeper", slug: "goal-keeper", owner_id: "u1", yours: true });
      s.server.state.workflows.push({ id: "w1", name: "Goal keeper", agent_id: "agent-1", enabled: true, level: "ask", starts: [] });
      s.server.state.keepers[GOAL] = { on: false, checked_at: "2027-03-10T07:00:00Z", failed: false, earlier: [], ...keeper };
    }
    const ai = fakeAi(s.server, actions, { saved: true });
    // What this session applied, which `status=undoable` lists.
    s.store.api.fetch = (async (url: string, init?: RequestInit) => (String(url).includes("status=undoable") ? new Response("[]", { status: 200 }) : ai.fetch(url, init))) as typeof fetch;
    await s.store.refresh();
    await s.store.ai.loadProposals(true);
    s.host.makeFrame = inlineFrame;
    const nav = { go: vi.fn(), task: vi.fn() };
    const screen = extensionViewScreen(s.store, nav as unknown as Nav, `ext/goals/goals/${GOAL}`);
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); s.store.stop(); });
    const part = (kind: string) => screen.el.querySelector<HTMLElement>(`[data-app-part*='"${kind}"']`)?.querySelector("div")?.shadowRoot?.firstElementChild ?? null;
    const words = (kind: string) => [...(part(kind)?.querySelectorAll("h2, p > span, .part-more, .part-title, summary, button.part-link") ?? [])].map((n) => n.textContent);
    const button = (kind: string, name: string) => [...part(kind)!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!;
    const focused = () => (document.activeElement?.shadowRoot?.activeElement as HTMLElement | null)?.textContent;
    const on = () => part("goal-keeper")?.querySelector("[role=switch]")?.getAttribute("aria-checked");
    await vi.waitFor(() => expect(screen.el.querySelector("h1")).toBeTruthy());
    return { ...s, ai, nav, screen, part, words, button, focused, on };
  }

  it("shows one step at a time, says what a choice did with Undo, and draws the next step", async () => {
    const s = await open({ actions: [step("a1", "Read two papers"), step("a2", "", { tool: "tasks_update", summary: "Change task", arguments: { id: "t1", due_on: "2027-04-08" } })] });
    await vi.waitFor(() => expect(s.words("goal-step")).toEqual(["Read two papers", "1 more"]));
    expect(s.part("goal-step")!.querySelectorAll(".btn-primary")).toHaveLength(1);

    s.button("goal-step", "Add task").focus();
    s.button("goal-step", "Add task").click();
    await vi.waitFor(() => expect(s.words("goal-step")).toEqual(["Draft chapter 1 by 8 Apr", "Task added"]));
    expect(s.focused()).toBe("Undo");
    expect(s.server.state.tasks.map((t: any) => t.title)).toContain("Read two papers");
    // The view counts the new task.
    await vi.waitFor(() => expect(s.screen.el.querySelector(".goal-facts strong")!.textContent).toBe("0 of 3 tasks"));

    s.button("goal-step", "Dismiss").click();
    await vi.waitFor(() => expect(s.words("goal-step")).toEqual(["Dismissed"]));
    s.button("goal-step", "Undo").click();
    await vi.waitFor(() => expect(s.words("goal-step")).toEqual(["Draft chapter 1 by 8 Apr"]));
  });

  it("follows a decision made on another device, and shows no card with nothing left", async () => {
    const s = await open({ actions: [step("a1", "Read two papers")] });
    await vi.waitFor(() => expect(s.words("goal-step")).toEqual(["Read two papers"]));
    await s.ai.fetch("https://s/api/v1/ai/actions/a1/reject", { method: "POST" });
    s.server.state.keepers[GOAL].earlier = [{ text: "Read two papers", due_on: null, outcome: "rejected" }];
    await s.store.ai.loadProposals(true);
    await vi.waitFor(() => expect(s.part("goal-step")).toBeNull());
    expect(s.store.ai.proposals).toEqual([]);
    await vi.waitFor(() => expect(s.words("goal-keeper")).toEqual(["Goal keeper", "Checked today at 07:00", "Earlier suggestions", "Dismissed"]));
  });

  it("adds the agent once when two goals or two devices switch it on", async () => {
    const s = await open({ keeper: null });
    await vi.waitFor(() => expect(s.words("goal-keeper")).toEqual(["Goal keeper", "Suggests next steps once a day, with your AI model"]));
    expect(s.on()).toBe("false");
    const fetch = s.store.api.fetch;
    // The other device's request got there first.
    s.store.api.fetch = (async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith("/settings/agents") || s.server.state.agents.length) return fetch(url, init);
      await fetch(url, init);
      s.server.state.workflows.push({ id: "w1", name: "Goal keeper", agent_id: s.server.state.agents[0].id, enabled: true, level: "ask", starts: [] });
      return new Response(JSON.stringify({ error: "You already have this agent" }), { status: 422 });
    }) as typeof fetch;
    s.button("goal-keeper", "Goal keeper").click();
    await vi.waitFor(() => expect(s.on()).toBe("true"));
    expect(s.server.state.agents).toHaveLength(1);
    expect(s.server.state.workflows).toHaveLength(1);
    s.button("goal-keeper", "Goal keeper").click();
    await vi.waitFor(() => expect(s.on()).toBe("false"));
    s.button("goal-keeper", "Goal keeper").click();
    await vi.waitFor(() => expect(s.on()).toBe("true"));
    expect(s.server.state.agents).toHaveLength(1);
  });

  it("adds it under another name where another member's agent has that one", async () => {
    const s = await open({ keeper: null });
    s.server.state.agents.push({ id: "agent-kim", user_id: "agent-kim", name: "Goal keeper", slug: null, owner_id: "u2", yours: false });
    await vi.waitFor(() => expect(s.on()).toBe("false"));
    s.button("goal-keeper", "Goal keeper").click();
    await vi.waitFor(() => expect(s.on()).toBe("true"));
    const [, mine] = s.server.state.agents;
    expect(mine).toMatchObject({ name: "Ada's goal keeper", slug: "goal-keeper" });
    expect(s.server.state.workflows).toMatchObject([{ agent_id: mine.id }]);
  });

  it.each([["the agent that lost it", { on: true }], ["a new agent", null]])("keeps one workflow when another window adds it to %s first", async (_, keeper) => {
    const s = await open({ keeper });
    s.server.state.workflows.length = 0;
    await s.store.ai.loadProposals(true);
    await vi.waitFor(() => expect(s.words("goal-keeper")[1]).toBe(keeper ? "Goal keeper was removed" : "Suggests next steps once a day, with your AI model"));
    const fetch = s.store.api.fetch;
    const sent: string[] = [];
    s.store.api.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") sent.push(`${init.method} ${String(url).split("/").at(-1)}`);
      if (sent.at(-1) === "POST workflows") await fetch(url, init);
      return fetch(url, init);
    }) as typeof fetch;
    s.button("goal-keeper", "Goal keeper").click();
    // The refusal doesn't stop the switch.
    await vi.waitFor(() => expect(sent.at(-1)).toBe("PUT keeper"));
    await vi.waitFor(() => expect(s.on()).toBe("true"));
    expect(s.server.state.agents).toHaveLength(1);
    expect(s.server.state.workflows).toHaveLength(1);
  });

  it("installs the agent on Ask, as the Ready-made tab does", async () => {
    const s = await open({ keeper: null });
    await vi.waitFor(() => expect(s.on()).toBe("false"));
    s.button("goal-keeper", "Goal keeper").click();
    await vi.waitFor(() => expect(s.on()).toBe("true"));
    expect(s.server.state.workflows).toMatchObject([{ name: "Goal keeper", level: "ask", agent_id: s.server.state.agents[0].id }]);
  });

  it.each([
    ["paused", { state: "paused" }, true, "Paused in Workflows"],
    ["removed", { state: "removed" }, true, "Goal keeper was removed"],
    ["held by Pause all", { state: "all_paused" }, true, "All background work is paused"],
    ["without a model", { state: "no_model" }, true, "No AI model"],
    ["with AI off", {}, false, "AI is off"],
    ["over encrypted goals", { state: "encrypted" }, true, "Can't read end-to-end encrypted goals"]
  ])("never looks as if it runs while %s", async (_, keeper, ai, line) => {
    const s = await open({ keeper: { on: true, ...keeper }, ai });
    await vi.waitFor(() => expect(s.words("goal-keeper")[1]).toBe(line));
    expect(s.on()).not.toBe("true");
  });

  it("says that the last check failed, and that it needs a connection", async () => {
    const s = await open({ keeper: { on: true, failed: true, checked_at: "2027-03-09T07:00:00Z" }, actions: [step("a1", "Read two papers")] });
    await vi.waitFor(() => expect(s.words("goal-keeper")).toEqual(["Goal keeper", "Couldn't check 9 Mar at 07:00"]));
    s.store.offline = true;
    s.store.changed();
    await vi.waitFor(() => expect(s.words("goal-keeper")).toEqual(["Goal keeper", "Needs a connection"]));
    expect(s.button("goal-step", "Add task").getAttribute("aria-disabled")).toBe("true");
  });

  it("ticks and opens a task with the app's own control and Undo", async () => {
    const s = await open();
    await vi.waitFor(() => expect(s.words("tasks")).toEqual(["Draft chapter 1", "Outline"]));
    s.button("tasks", "Outline").click();
    await vi.waitFor(() => expect(s.nav.task).toHaveBeenCalledWith("t2"));
    s.button("tasks", "Mark ‘Draft chapter 1’ done").click();
    await vi.waitFor(() => expect(s.words("tasks")).toEqual(["Outline"]));
    await vi.waitFor(() => expect(s.screen.el.querySelector(".goal-facts strong")!.textContent).toBe("1 of 2 tasks"));
    expect(document.querySelector(".notice, [role=status]")).toBeTruthy();
  });

  it("leaves out what a goal doesn't have", async () => {
    const s = await open({ tasks: [], data: { project: null } });
    expect(s.screen.el.querySelector("h1")!.textContent).toBe("Finish the thesis");
    expect(s.screen.el.querySelector(".goal-side, .goal-tasks h2, [data-app-part]")).toBeNull();
    const done = await open({ data: { status: "done" }, actions: [step("a1", "Read two papers")] });
    expect(done.screen.el.querySelector("[data-app-part*=goal]")).toBeNull();
  });

  // What the app draws for `extension`'s page, and a press on it.
  function drawn(s: Awaited<ReturnType<typeof open>>, extension: string, kind: string, value: unknown) {
    const sent: { trees: unknown[] }[] = [];
    const parts = appParts(s.store, s.nav as unknown as Nav, extension, (m) => sent.push(m as { trees: unknown[] }), () => {});
    onTestFinished(() => parts.end());
    const slot = document.createElement("div");
    slot.dataset.appPart = JSON.stringify({ kind, value });
    parts.show(slot.outerHTML, "");
    return { parts, shown: () => (sent.at(-1)?.trees ?? []).filter(Boolean) };
  }

  it("draws tasks for the Goals extension only, and only while it may read them", async () => {
    const s = await open();
    await s.host.install((await s.host.index()).find((e) => e.id === "study")!);
    await s.host.enable("study");
    const status = () => s.store.tasks.get("t1")!.status;
    // Study may read tasks too.
    expect(s.host.marksKind("study", "t1", "task")).toBe("task");
    const other = drawn(s, "study", "tasks", ["t1"]);
    expect(other.shown()).toEqual([]);
    await other.parts.press("done:t1");
    expect(status()).toBe("planned");

    const goal = drawn(s, "goals", "tasks", ["t1"]);
    expect(goal.shown()).toHaveLength(1);
    vi.spyOn(s.host, "marksKind").mockReturnValue(null);
    const unread = drawn(s, "goals", "tasks", ["t1"]);
    expect(unread.shown()).toEqual([]);
    await unread.parts.press("done:t1");
    expect(status()).toBe("planned");
  });

  it("decides only on a suggestion for the goal on the page", async () => {
    const s = await open({ actions: [step("a1", "Read two papers"), step("a2", "Book a lesson", { goal: { id: "44444444-4444-4444-8444-444444444444", reason: "It comes first" } })] });
    const { parts } = drawn(s, "goals", "goal-step", GOAL);
    const status = (id: string) => s.store.ai.actions.get(id)!.status;
    await parts.press("apply:a2");
    await parts.press("reject:a2");
    expect(status("a2")).toBe("proposed");
    await parts.press("reject:a1");
    expect(status("a1")).toBe("rejected");
  });

  it("gives the tick and the switch 44 px on a touch screen", () => {
    const rules = declarations(readFileSync(resolve(COMMUNITY, "../clients/app/src/extensions/frame_suggest.css"), "utf8"));
    const touch = "@media (pointer: coarse) .app-part";
    expect(rules).toContainEqual({ selector: `${touch} :is(.check-btn, .ext-switch)`, declaration: "position: relative" });
    expect(rules).toContainEqual({ selector: `${touch} :is(.check-btn, .ext-switch)::before`, declaration: "inset: calc(50% - 22px)" });
    expect(rules).toContainEqual({ selector: `${touch} .check-btn::before`, declaration: "inset-inline: calc(50% - 10px) calc(50% - 34px)" });
    expect(rules).toContainEqual({ selector: "@media (pointer: coarse) .part-tasks > li", declaration: "gap: 24px" });
    expect(rules).toContainEqual({ selector: `${touch} .ext-switch::before`, declaration: "inset-inline: calc(50% - 26px) calc(50% - 18px)" });
  });
});

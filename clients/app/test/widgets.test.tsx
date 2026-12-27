// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { fireEvent, render } from "@solidjs/testing-library";
import { Dynamic } from "solid-js/web";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { widgetByKind } from "../src/screens/widgets";
import { SCREEN_WIDGET } from "../src/screens/screen_widget";
import type { Nav } from "../src/screens/shell";
import type { Widget } from "../src/layout";
import { preload } from "./preload";
import { NARROW } from "../src/ui/responsive";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mountWidget(kind: string, options: Record<string, unknown>, config: Record<string, unknown> = {}, size: "compact" | "medium" | "full" = "full",
  before?: (store: Store) => Promise<void>) {
  const server = fakeServer(options);
  // A create the server refuses, for a draft made in `before`.
  // Every write but the task create, for checks that a widget left the workspace's settings alone.
  const writes: string[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (init.method && init.method !== "GET") writes.push(`${init.method} ${new URL(String(url)).pathname}`);
    return init.method === "POST" && new URL(String(url)).pathname.endsWith("/tasks")
      ? new Response(JSON.stringify({ error: "Title is too long" }), { status: 422 }) : server.fetch(url, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  await before?.(store);
  const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), routine: vi.fn(), page: vi.fn(), replace: vi.fn(), newTask: vi.fn(), newPage: vi.fn(), daily: vi.fn() } as unknown as Nav;
  const head = document.body.appendChild(document.createElement("header"));
  const saved: Widget = { kind, ...config };
  const save = vi.fn();
  const { container, unmount } = render(() => (
    <Dynamic component={(kind === SCREEN_WIDGET.kind ? SCREEN_WIDGET : widgetByKind(kind))!.component} store={store} nav={nav} config={saved}
      view={() => ({ route: "today", pageId: null })} tools={{ save }} size={() => size} head={() => head} />
  ));
  await wait();
  return { store, nav, container, head, saved, save, writes, done: () => { unmount(); store.stop(); } };
}

// Opens the widget's ⋯ View settings menu in the pane header and returns its items' labels.
async function openSettings(head: HTMLElement) {
  const trigger = head.querySelector<HTMLElement>('[aria-label="View settings"]')!;
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  await vi.waitFor(() => expect(document.querySelector("[role=menu] [role^=menuitem]")).not.toBeNull());
  return [...document.querySelectorAll<HTMLElement>("[role=menu] [role^=menuitem]")].map((el) => el.textContent!.trim());
}

async function pickSetting(name: string) {
  const item = [...document.querySelectorAll<HTMLElement>("[role=menu] [role^=menuitem]")].find((el) => el.textContent!.trim() === name)!;
  item.focus();
  fireEvent.keyDown(item, { key: "Enter" });
  await wait();
}

beforeAll(() => preload("screens/pane_widgets"));
afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

describe("week widgets", () => {
  beforeAll(() => preload("screens/task_list_widget"));
  it("lists the next seven days with only the busy ones holding items, and no week report", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { container, done } = await mountWidget("week", { tasks: [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }] });
    const days = [...container.querySelectorAll(".wday")];
    expect(days.map((d) => d.querySelector(".wday-head")!.textContent)).toEqual(["Tue3", "Wed4", "Thu5", "Fri6", "Sat7", "Sun8", "Mon9"]);
    expect(days.map((d) => d.querySelector(".witems")?.textContent ?? null)).toEqual([null, "Dig", null, null, null, null, null]);
    expect(container.textContent).not.toContain("Week of");
    expect(container.textContent).not.toContain("Nothing planned this week");
    done();
  });

  it.each([
    ["This week", "week", ".witem.wtask"],
    ["Task list", "tasks", ".simple-tasks .task"]
  ])("says Not saved on a task row in %s when the server refused the task", async (_name, kind, row) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { container, done } = await mountWidget(kind, { tasks: [] }, {}, "full", async (store) => {
      await store.createTask({ title: "Dig", status: "planned", due_on: "2026-11-04" }).catch(() => {});
      await store.flush();
    });
    await wait();
    expect(container.querySelector(row)!.textContent).toContain("Not saved");
    done();
  });

  it("says nothing is planned when no day of the week has an item", async () => {
    const { container, done } = await mountWidget("week", { tasks: [] });
    expect(container.querySelectorAll(".witems").length).toBe(0);
    expect(container.textContent).toContain("Nothing planned this week");
    done();
  });

  it("orders a day's events and tasks by time, with all-day events first and untimed tasks last", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const at = (hh: string) => `2026-11-03T${hh}:00.000Z`;
    const { container, done } = await mountWidget("week", {
      preferences: { timezone: "UTC", time_format: "24h" },
      events: [
        { id: "e1", title: "Lunch", starts_at: at("12:30"), ends_at: at("13:30"), all_day: false, tags: [] },
        { id: "e2", title: "Holiday", starts_at: "2026-11-03", ends_at: "2026-11-03", all_day: true, tags: [] }
      ],
      tasks: [
        { id: "t1", title: "Tax", status: "planned", scheduled_at: at("09:30"), tags: [] },
        { id: "t2", title: "Dig", status: "planned", due_on: "2026-11-03", tags: [] }
      ]
    });
    await wait(50);
    const titles = [...container.querySelector(".wday")!.querySelectorAll(".witem .title")].map((t) => t.textContent);
    expect(titles).toEqual(["Holiday", "Tax", "Lunch", "Dig"]);
    done();
  });

  it("shows a task on the day and at the time it is scheduled for, as the calendar does, before the day it is due", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { container, done } = await mountWidget("week", {
      preferences: { timezone: "UTC", time_format: "24h" },
      tasks: [
        { id: "t1", title: "Venue", status: "planned", due_on: "2026-11-05", scheduled_at: "2026-11-03T18:00:00.000Z", tags: [] },
        { id: "t2", title: "Tax", status: "planned", due_on: "2026-11-04", scheduled_at: "2026-11-04T09:30:00.000Z", tags: [] }
      ]
    });
    await wait(50);
    const rows = [...container.querySelectorAll(".witem.wtask")].map((li) => [li.querySelector(".title")!.textContent, li.querySelector(".time")!.textContent]);
    expect(rows).toEqual([["Venue", "18:00"], ["Tax", "09:30"]]);
    done();
  });

  it.each([
    ["compact", ["Away 1", "Away 2", "+2 more", "Lunch"]],
    ["full", ["Away 1", "Away 2", "Away 3", "Away 4", "Lunch"]]
  ] as const)("in a %s tile, shows a day's all-day events as %j", async (size, lines) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const away = (n: number) => ({ id: `a${n}`, title: `Away ${n}`, starts_at: "2026-11-03", ends_at: "2026-11-03", all_day: true, tags: [] });
    const { container, nav, done } = await mountWidget("week", {
      preferences: { timezone: "UTC", time_format: "24h" },
      events: [away(1), away(2), away(3), away(4), { id: "e1", title: "Lunch", starts_at: "2026-11-03T12:30:00.000Z", ends_at: "2026-11-03T13:30:00.000Z", all_day: false, tags: [] }]
    }, {}, size);
    await wait(50);
    const day = container.querySelector(".wday")!;
    expect([...day.querySelectorAll(".witem")].map((li) => li.querySelector(".title")?.textContent ?? li.textContent)).toEqual(lines);
    const more = day.querySelector<HTMLButtonElement>(".wmore button");
    if (size === "compact") expect(more!.getAttribute("aria-label")).toBe("2 more events on Tue 3 Nov 2026");
    more?.click();
    if (size === "compact") expect(nav.open).toHaveBeenCalledWith("calendar", { filter: { date: "2026-11-03" } });
    done();
  });

  it("shows the week report's figures as a list, with the bars in a full tile", async () => {
    const report = {
      week: { start: "2026-11-02", end: "2026-11-08", previous: "2026-10-26", next: "2026-11-09" }, empty: false,
      focus_minutes: 160, flow_sessions: 3, tasks_done: 11, flow_efficiency: 18, unended_sessions: 1, routines_finished: 2, peak_day: null,
      by_day: [],
      by_project: [
        { project_id: "p1", name: "Thesis", keyword: "thesis", archived: false, minutes: 55, tasks: 2 },
        { project_id: "p2", name: "Thesis", keyword: null, archived: true, minutes: 45, tasks: 1 }
      ],
      routine_runs: []
    };
    const { container, done } = await mountWidget("week-report", { report });
    await wait();
    expect([...container.querySelectorAll("table tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent))).toEqual([
      ["Thesis", "55 min", "#thesis · 2 tasks"], ["Thesis", "45 min", "Archived · 1 task"]
    ]);
    expect([...container.querySelectorAll(".week-figures > div")].map((row) => [row.querySelector("dt")!.textContent, row.querySelector("dd")!.textContent])).toEqual([
      ["Time in focus sessions", "2 h 40 min"], ["Sessions of 25 min or more", "3"], ["Tasks done", "11"], ["Work hours spent in focus sessions", "18%"],
      ["Sessions never ended, not counted", "1"], ["Routines finished", "2"]
    ]);
    expect(container.querySelector(".bars")).not.toBeNull();
    done();
  });

  it("heads the week report with the week shown, once, and says what fills an empty one", async () => {
    const report = {
      week: { start: "2026-11-02", end: "2026-11-08", previous: "2026-10-26", next: "2026-11-09" }, empty: true,
      focus_minutes: 0, flow_sessions: 0, tasks_done: 0, flow_efficiency: 0, unended_sessions: 0, routines_finished: 0, peak_day: null,
      by_day: [], by_project: [], routine_runs: []
    };
    const { container, done } = await mountWidget("week-report", { report });
    await wait();
    const nav = () => container.querySelector(".week-nav")!.textContent;
    expect(nav()).toBe("This week");
    expect(container.querySelector(".empty")!.textContent).toBe("Nothing recorded. Finished tasks and focus sessions show here.");
    container.querySelector<HTMLButtonElement>("[aria-label='Previous week']")!.click();
    await wait();
    expect(nav()).toBe("Week of 2 Nov");
    container.querySelector<HTMLButtonElement>("[title='Back to this week']")!.click();
    await wait();
    expect(nav()).toBe("This week");
    done();
  });

  it("fetches the week report again for a sync, not for every other store change", async () => {
    const report = {
      week: { start: "2026-11-02", end: "2026-11-08", previous: "2026-10-26", next: "2026-11-09" }, empty: true,
      focus_minutes: 0, flow_sessions: 0, tasks_done: 0, flow_efficiency: 0, unended_sessions: 0, routines_finished: 0, peak_day: null,
      by_day: [], by_project: [], routine_runs: []
    };
    const { store, done } = await mountWidget("week-report", { report });
    const fetched = vi.spyOn(store.api, "report");
    store.dispatchEvent(new Event("change"));
    store.dispatchEvent(new Event("change"));
    expect(fetched).not.toHaveBeenCalled();
    store.syncedAt = new Date("2026-11-03T07:05:00Z");
    store.dispatchEvent(new Event("change"));
    expect(fetched).toHaveBeenCalledTimes(1);
    done();
  });
});

describe("calendar widget", () => {
  beforeAll(() => preload("screens/calendar"));

  it("offers Month, then the calendar screen's views and its View menu", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { calendarScreen } = await import("../src/screens/calendar");
    const screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    const views = await vi.waitFor(() => { const el = screen.el.querySelectorAll<HTMLElement>('[role=group][aria-label="View"] button'); expect(el.length).toBeGreaterThan(1); return [...el].map((b) => b.textContent!.trim()); });
    const trigger = screen.el.querySelector<HTMLElement>(".view-picker")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await wait();
    const menu = [...document.querySelectorAll<HTMLElement>("[role=menu] [role^=menuitem]")].map((el) => el.textContent!.trim());
    screen.dispose?.();
    store.stop();
    document.body.innerHTML = "";

    const { head, done } = await mountWidget("calendar", {});
    expect(await openSettings(head)).toEqual(["Month", ...views]);
    await pickSetting("Week");
    expect(await openSettings(head)).toEqual(["Month", ...views, ...menu]);
    done();
    vi.unstubAllGlobals();
  });

  it("keeps its view and calendar settings in its own config, apart from the calendar screen's", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    localStorage.clear();
    const a = await mountWidget("calendar", {});
    const b = await mountWidget("calendar", {});
    await openSettings(a.head);
    await pickSetting("Day");
    await vi.waitFor(() => expect(a.container.querySelector(".calendar-page header")).not.toBeNull());
    await openSettings(a.head);
    await pickSetting("Fit day in pane");
    expect(a.saved.calendar).toEqual({ mode: "day", fit: false });
    expect(b.saved.calendar).toBeUndefined();
    expect(b.container.querySelector(".cal-month")).not.toBeNull();
    expect(["calendar_fit_day", "calendar_rolling_week", "calendar_zone"].map((k) => localStorage.getItem(k))).toEqual([null, null, null]);
    expect(a.writes).toEqual([]);
    a.done();
    b.done();
    vi.unstubAllGlobals();
  });

  it("marks the days of the month with an open task or an event, named in a full tile", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { container, done } = await mountWidget("calendar", {
      today: "2026-11-03",
      tasks: [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }],
      events: [{ id: "e1", title: "Dentist", starts_at: "2026-11-12T09:00:00Z", ends_at: "2026-11-12T10:00:00Z", source: "aquamarine" }]
    });
    await wait();
    expect([...container.querySelectorAll(".cal-grid button.busy")].map((b) => [b.querySelector(".n")!.textContent, b.querySelector(".cal-items")?.textContent])).toEqual([["4", "Dig"], ["12", "Dentist"]]);
    done();
  });

  it.each([
    [160, "grid", true],
    [130, "grid", true],
    [112, "strip", true],
    [300, "grid", false]
  ])("in a month %dpx wide shows the %s, with small digits: %s", async (width, shape, small) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width, height: 300 }) as DOMRect; queueMicrotask(this.cb); }
      disconnect() {}
    });
    const { container, nav, done } = await mountWidget("calendar", { today: "2026-11-03", tasks: [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }] }, {}, "compact");
    expect(!!container.querySelector(".cal-strip")).toBe(shape === "strip");
    expect(!!container.querySelector(".cal-grid")).toBe(shape === "grid");
    expect(container.querySelector(".cal-month")!.classList.contains("cal-small")).toBe(small);
    if (shape === "strip") {
      // The week holding today, Monday first, each day named.
      const days = [...container.querySelectorAll<HTMLButtonElement>(".cal-strip button")];
      expect(days.map((d) => d.textContent)).toEqual(["M2", "T3", "W4", "T5", "F6", "S7", "S8"]);
      expect(days.map((d) => d.className)).toEqual(["", "today", "busy", "", "", "", ""]);
      days[2].click();
      expect(nav.open).toHaveBeenCalledWith("calendar", { filter: { date: "2026-11-04" } });
      expect(container.querySelector(".cal-today")).toBeNull();
    }
    vi.unstubAllGlobals();
    done();
  });

  // This week's range follows the workspace's today, which the store holds.
  it("fetches events again for a sync, not for every other store change", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { store, done } = await mountWidget("week", { today: "2026-11-03" });
    const calendar = vi.spyOn(store, "calendar");
    store.dispatchEvent(new Event("change"));
    store.dispatchEvent(new Event("change"));
    expect(calendar).not.toHaveBeenCalled();
    store.syncedAt = new Date("2026-11-03T07:05:00Z");
    store.dispatchEvent(new Event("change"));
    expect(calendar).toHaveBeenCalledTimes(1);
    done();
  });
});

describe("routine widget", () => {
  const steps = [{ id: "s1", name: "Stretch", estimated_seconds: 300 }, { id: "s2", name: "Coffee", estimated_seconds: 600 }];
  const mountRoutine = (routine: Record<string, unknown>) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    return mountWidget("routine", { preferences: { timezone: "UTC", time_format: "24h" }, routines: [{ id: "r1", name: "Morning", ...routine }] }, { routine_id: "r1" });
  };

  it("times each step from now, opens the routine from the list and starts it from Start", async () => {
    const { nav, container, done } = await mountRoutine({ steps, predicted_seconds: 900 });
    expect([...container.querySelectorAll(".tl-row")].map((r) => [r.querySelector("time")!.textContent, r.querySelector(".tl-title")!.textContent])).toEqual([["07:00", "Stretch"], ["07:05", "Coffee"]]);
    expect(container.querySelector(".routine-foot")!.textContent).toContain("Done around 07:15");
    container.querySelector<HTMLAnchorElement>(".routine-open")!.click();
    expect(nav.routine).toHaveBeenCalledWith("r1");
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Start")!.click();
    expect(nav.routine).toHaveBeenCalledWith("r1", true);
    done();
  });

  it.each([
    ["misses its finish time", "07:10", "Finishes after 07:10"],
    ["makes its finish time", "07:15", "Done around 07:15"],
    ["is past today's finish time", "06:30", "Done around 07:15"]
  ])("says when starting now %s", async (_name, finishBy, footer) => {
    const { container, done } = await mountRoutine({ steps, predicted_seconds: 900, finish_by: finishBy });
    expect(container.querySelector(".routine-foot")!.textContent).toContain(footer);
    done();
  });
});

describe("task widget", () => {
  beforeAll(() => preload("screens/record_widgets"));

  it("shows the task with its subtasks, opens it from its title and ticks a subtask", async () => {
    const { store, nav, container, done } = await mountWidget("task", {
      tasks: [
        { id: "t1", title: "Email Sam", status: "planned", tags: ["email"], notes: "Ask about **matte**" },
        { id: "s1", title: "Check proofs", status: "planned", tags: [], parent_id: "t1" }
      ]
    }, { task_id: "t1" });
    expect(container.querySelector(".task-notes strong")?.textContent).toBe("matte");
    container.querySelector<HTMLButtonElement>(".task-title")!.click();
    expect(nav.task).toHaveBeenCalledWith("t1");
    container.querySelector<HTMLButtonElement>(".task-subtasks .check-btn")!.click();
    await wait();
    expect(store.tasks.get("s1")?.status).toBe("done");
    done();
  });
});

describe("projects widget", () => {
  it("lists active projects with their open tasks", async () => {
    const { nav, container, done } = await mountWidget("projects", {
      projects: [
        { id: "pr1", name: "Garden", color: "green", keyword: null, archived_at: null, position: 1 },
        { id: "pr2", name: "Old", color: "gray", keyword: null, archived_at: "2026-10-01T00:00:00Z", position: 2 },
        { id: "pr3", name: "Shed", color: "blue", keyword: null, archived_at: null, position: 3 }
      ],
      tasks: [
        { id: "t1", title: "Dig", status: "planned", project_id: "pr1", tags: [], due_on: "2026-11-09" },
        { id: "t2", title: "Seed", status: "inbox", project_id: "pr1", tags: [], due_on: "2026-11-05" },
        { id: "t3", title: "Plan", status: "done", project_id: "pr1", completed_at: "2026-11-01T10:00:00Z", tags: [] }
      ]
    });
    expect([...container.querySelectorAll(".project-list > li > a")].map((a) => a.textContent)).toEqual(["Garden2 open", "Shed"]);
    // A full tile lists each project's open tasks, soonest first.
    const next = [...container.querySelectorAll<HTMLButtonElement>(".project-next button")];
    expect(next.map((b) => b.textContent)).toEqual(["Seed", "Dig"]);
    next[0].click();
    expect(nav.task).toHaveBeenCalledWith("t2");
    container.querySelector("a")!.click();
    // In a new tab, so the note beside the widget stays open.
    expect(nav.openTab).toHaveBeenCalledWith("project/pr1");
    done();
  });

  it("gives the room a small project does not need to one with more tasks", async () => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width: 300, height: 300 }) as DOMRect; queueMicrotask(this.cb); }
      disconnect() {}
    });
    const task = (id: string, project_id: string) => ({ id, title: id, status: "planned", project_id, tags: [] });
    const { container, done } = await mountWidget("projects", {
      projects: [
        { id: "pr1", name: "Garden", color: "green", keyword: null, archived_at: null, position: 1 },
        { id: "pr2", name: "Shed", color: "blue", keyword: null, archived_at: null, position: 2 }
      ],
      tasks: [task("Paint", "pr2"), ...Array.from({ length: 8 }, (_, i) => task(`Bed ${i}`, "pr1"))]
    }, {}, "compact");
    const listed = () => [...container.querySelectorAll(".project-next")].map((l) => l.children.length);
    await vi.waitFor(() => expect(listed()).toEqual([8, 1]));
    done();
    vi.unstubAllGlobals();
  });
});

// Today's compact tile is CSS only (container queries); Lists also swaps
// the view in code, which jsdom can check with the page given a width.
describe("task list widget", () => {
  beforeAll(() => preload("screens/views", "screens/task_list_widget"));

  // A workspace with no timezone preference reads it as "", which once threw
  // in the simple view and left the widget empty after the switch.
  // The tile's CSS gives its height to a view that is a child of its box.
  it.each(["list", "kanban", "grid", "planner", "skyline", "stream", "workload", "matrix", "calendar"])("gives the tile's height to %s", async (view) => {
    const tasks = [{ id: "t1", title: "Dig", status: "inbox", position: 1, tags: [] }];
    const { container, done } = await mountWidget("tasks", { tasks }, { detailed: true, view }, "full");
    await vi.waitFor(() => expect(container.querySelector(".compact-views > .view")).not.toBeNull());
    done();
  });

  it("keeps its rows when switched to the detailed view and back, with no timezone set", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const { container, head, done } = await mountWidget("tasks", { tasks: [
      { id: "t1", title: "Tax", status: "planned", scheduled_at: "2026-11-03T09:30:00.000Z", tags: [] },
      { id: "t2", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }
    ] }, {}, "medium");
    const titles = () => [...container.querySelectorAll(".widget-body .task .title")].map((t) => t.textContent);
    expect(titles()).toEqual(["Tax", "Dig"]);
    await openSettings(head);
    await pickSetting("List");
    await vi.waitFor(() => expect(container.querySelector(".compact-views")?.textContent).toContain("Dig"));
    await openSettings(head);
    await pickSetting("Simple");
    await wait();
    expect(titles()).toEqual(["Tax", "Dig"]);
    done();
  });

  it.each(["simple", "list"])("shows its filter's typed text, which opens and closes the filters, in the %s format", async (format) => {
    const { container, saved, done } = await mountWidget("tasks", { tasks: [{ id: "t1", title: "Buy milk", tags: [] }, { id: "t2", title: "Dig", tags: [] }] },
      { filter: { text: " milk " }, ...(format === "list" && { detailed: true, view: "list" }) }, "medium");
    const chip = () => container.querySelector<HTMLButtonElement>(".filter-text button");
    const pressed = () => chip()!.getAttribute("aria-pressed");
    const field = () => container.querySelector<HTMLInputElement>('[aria-label="Search tasks"]');
    expect([chip()?.textContent, chip()?.title, chip()?.getAttribute("aria-label"), chip()?.getAttribute("aria-expanded")]).toEqual(["milk", "milk", "Filters, milk", "false"]);
    expect(pressed()).toBe("false");
    chip()!.click();
    await vi.waitFor(() => expect(field()?.value).toBe(" milk "));
    expect([chip()!.getAttribute("aria-expanded"), pressed()]).toEqual(["true", "true"]);
    chip()!.click();
    expect(pressed()).toBe("false");
    expect([field(), chip()?.textContent, saved.filter]).toEqual([null, "milk", { text: " milk " }]);
    chip()!.click();
    await vi.waitFor(() => expect(field()).not.toBeNull());
    fireEvent.input(field()!, { target: { value: " " } });
    expect(chip()).toBeNull();
    done();
  });

  it("offers every view the Lists screen's picker offers, plus Simple, and the filters", async () => {
    const server = fakeServer({ tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn(), replace: vi.fn(), newTask: vi.fn() } as unknown as Nav;
    const screen = render(() => (
      <Dynamic component={SCREEN_WIDGET.component} store={store} nav={nav} config={{ kind: "screen", route: "tasks" }}
        view={() => ({ route: "today", pageId: null })} tools={{ save: () => {} }} size={() => "full" as const} head={() => undefined} />
    ));
    const picker = await vi.waitFor(() => { const el = screen.container.querySelector<HTMLElement>('[aria-label^="Display"]'); expect(el).not.toBeNull(); return el!; });
    picker.focus();
    fireEvent.keyDown(picker, { key: "Enter" });
    await wait();
    const screenViews = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].map((el) => el.textContent!.trim());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    screen.unmount();
    store.stop();
    document.body.innerHTML = "";
    expect(screenViews.length).toBeGreaterThan(3);

    const { head, done } = await mountWidget("tasks", { tasks: [] });
    expect(await openSettings(head)).toEqual(["Simple", ...screenViews, "Filters"]);
    done();
  });

  it.each([
    ["short", { width: 700, height: 200 }, false],
    ["narrow", { width: 450, height: 500 }, false],
    ["roomy", { width: 700, height: 500 }, true]
  ])("draws a month of cards only where it fits: %s", async (_, box, month) => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => box as DOMRect; queueMicrotask(this.cb); }
      disconnect() {}
    });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const tasks = [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }];
    const view = { id: "v1", name: "Month", source: { kind: "tasks" }, kind: "calendar", date: "due_on", created_at: "2026-11-01T00:00:00Z" };
    for (const [kind, config] of [["tasks", { detailed: true, view: "calendar" }], ["saved-view", { view_id: "v1" }]] as const) {
      const { container, done } = await mountWidget(kind, { tasks, preferences: { saved_views: { v1: view } } }, config);
      await vi.waitFor(() => expect(container.textContent).toContain("Dig"));
      expect(!!container.querySelector(".vcal"), kind).toBe(month);
      done();
    }
    vi.unstubAllGlobals();
  });

  it("filters Simple by days that move, less the snoozed tasks", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    const task = (id: string, due_on: string, extra = {}) => ({ id, title: id, status: "inbox", due_on, tags: [], ...extra });
    const tasks = [task("Sunday", "2026-11-08"), task("Monday", "2026-11-09"), task("Asleep", "2026-11-05", { snoozed_until: "2026-11-05T00:00:00Z" })];
    const { container, done } = await mountWidget("tasks", { tasks }, { filter: { when: "this_week" } });
    expect([...container.querySelectorAll(".open-task")].map((el) => el.textContent)).toEqual(["Sunday"]);
    done();
  });

  it("marks List in use in a tile too small for the board picked, names the board as needing more room, and keeps List when picked", async () => {
    const tasks = [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }];
    const { container, head, saved, done } = await mountWidget("tasks", { tasks }, { detailed: true, view: "planner" }, "medium");
    await vi.waitFor(() => expect(container.querySelector(".compact-views")?.textContent).toContain("Dig"));
    expect(container.querySelector(".view-planner")).toBeNull();
    const labels = await openSettings(head);
    expect(labels).toContain("Planner (needs more room)");
    const checked = () => [...document.querySelectorAll<HTMLElement>("[role=menuitemradio][aria-checked=true]")].map((el) => el.textContent!.trim());
    expect(checked()).toEqual(["List"]);
    await pickSetting("List");
    expect(saved).toMatchObject({ detailed: true, view: "list" });
    expect(await openSettings(head)).toContain("Planner");
    expect(checked()).toEqual(["List"]);
    done();
  });

  it("keeps its format, filter and owner in its own config, never in the workspace's Lists settings", async () => {
    const tasks = [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }];
    const a = await mountWidget("tasks", { tasks, preferences: { task_view: "list" } });
    const b = await mountWidget("tasks", { tasks, preferences: { task_view: "list" } });
    await openSettings(a.head);
    await pickSetting("Kanban");
    await vi.waitFor(() => expect(a.container.querySelector(".view-kanban")).not.toBeNull());
    expect(a.saved).toMatchObject({ detailed: true, view: "kanban" });
    expect(a.save).toHaveBeenCalled();
    expect(b.saved).toEqual({ kind: "tasks" });
    expect(b.container.querySelector(".simple-tasks")).not.toBeNull();
    expect(a.store.pref("task_view")).toBe("list");
    expect(a.writes).toEqual([]);
    a.done();
    b.done();
  });
});

describe("Lists screen in a pane", () => {
  beforeAll(() => preload("screens/views"));
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["compact", 340.6, "list", false, false],
    ["full", 341, "kanban", true, false],
    // A 360px phone with rounded panels leaves a 338px pane, and it is the whole screen.
    ["phone's", 338, "kanban", true, true]
  ])("in a %s pane (%dpx) shows the %s view, with the view picker: %s", async (_size, width, view, picker, phone) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query === NARROW, addEventListener() {}, removeEventListener() {} }));
    // The page sits inside the pane, less a 12px scrollbar gutter. A browser
    // reports sizes after layout, by when the loaded screen is in the pane.
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width: width - 12, height: 400 }) as DOMRect; setTimeout(this.cb); }
      disconnect() {}
    });
    const pane = (el: HTMLDivElement) => { el.getBoundingClientRect = () => ({ width, height: 400 }) as DOMRect; };
    const server = fakeServer({ preferences: { task_view: "kanban" }, tasks: [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn(), replace: vi.fn(), newTask: vi.fn() } as unknown as Nav;
    const { container, unmount } = render(() => (
      <div class="leaf-body" ref={pane}>
        <Dynamic component={SCREEN_WIDGET.component} store={store} nav={nav} config={{ kind: "screen", route: "tasks" }}
          view={() => ({ route: "today", pageId: null })} tools={{ save: () => {} }} size={() => "compact" as const} head={() => undefined} />
      </div>
    ));
    await vi.waitFor(() => expect(container.querySelector(".lists-page")).not.toBeNull());
    await wait();
    expect(container.querySelector(".view")!.classList.contains(`view-${view}`)).toBe(true);
    expect(!!container.querySelector('[aria-label^="Display"]')).toBe(picker);
    expect(container.textContent).toContain("Dig");
    unmount();
    store.stop();
  });
});

describe("saved view widget", () => {
  beforeAll(() => preload("views/generic/screen"));

  it("shows the saved view as another kind from its own View settings, leaving the saved view as it was", async () => {
    const { createView, savedView } = await import("../src/views/generic/saved");
    const config: Record<string, unknown> = {};
    const tasks = [{ id: "t1", title: "Dig", status: "planned", position: 1, tags: [] }];
    const { container, head, saved, store, done } = await mountWidget("saved-view", { tasks }, config, "full", async (store) => {
      config.view_id = createView(store, { name: "Open work", source: { kind: "tasks" }, kind: "table", filter: { status: "open" } })!.id;
    });
    const id = saved.view_id!;
    await vi.waitFor(() => expect(container.querySelector(".gview-table")).not.toBeNull());
    head.querySelector<HTMLElement>('[aria-label="View settings"]')!.click();
    const display = await vi.waitFor(() => { const el = document.querySelector<HTMLElement>(".gview-display"); expect(el).not.toBeNull(); return el!; });
    expect(display.querySelector('[aria-label^="Filters"]')).not.toBeNull();
    [...display.querySelectorAll<HTMLElement>("[role=radio]")].find((b) => b.textContent!.trim() === "Board")!.click();
    await vi.waitFor(() => expect(container.querySelector(".vcol")).not.toBeNull());
    expect(saved.view_patch).toEqual({ kind: "board" });
    expect(savedView(store, id)!.kind).toBe("table");
    done();
  });
});

describe("screens in a pane", () => {
  beforeAll(() => preload("screens/views", "screens/pages", "screens/calendar"));

  it("keeps the Lists screen's view in the pane's config, leaving the workspace's Lists view as it was", async () => {
    const { container, saved, store, writes, nav, done } = await mountWidget("screen", { tasks: [{ id: "t1", title: "Dig", status: "planned", due_on: "2026-11-04", tags: [] }], preferences: { task_view: "list" } }, { route: "tasks" });
    const picker = await vi.waitFor(() => { const el = container.querySelector<HTMLElement>('[aria-label^="Display"]'); expect(el).not.toBeNull(); return el!; });
    picker.focus();
    fireEvent.keyDown(picker, { key: "Enter" });
    await wait();
    await pickSetting("Kanban");
    await vi.waitFor(() => expect(container.querySelector(".view-kanban")).not.toBeNull());
    expect(saved.view).toBe("kanban");
    expect(store.pref("task_view")).toBe("list");
    expect(nav.replace).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    done();
  });

  it("offers the Notes screen's Gallery and List from the pane's View settings and keeps the choice in its config", async () => {
    localStorage.removeItem("aquamarine.notes-view");
    const { container, head, saved, done } = await mountWidget("screen", {}, { route: "pages" });
    await vi.waitFor(() => expect(container.querySelector(".notes-head")).not.toBeNull());
    expect(container.querySelector(".notes-view")).toBeNull();
    expect(await openSettings(head)).toEqual(["Gallery", "List"]);
    await pickSetting("Gallery");
    expect(saved.notes_view).toBe("gallery");
    expect(localStorage.getItem("aquamarine.notes-view")).toBeNull();
    done();
  });

  it("shows the calendar screen's week with the calendar's View settings in the pane bar", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { container, head, done } = await mountWidget("screen", {}, { route: "calendar" });
    await vi.waitFor(() => expect(container.querySelector(".calendar-page header")).not.toBeNull());
    expect(container.querySelector(".calendar-page .view-picker")).toBeNull();
    expect(await openSettings(head)).toContain("Week");
    done();
    vi.unstubAllGlobals();
  });
});

describe("recent notes widget", () => {
  it("lists canvases with the notes, newest first, and leaves folders out", async () => {
    const pages = [
      { id: "n1", title: "Trip", kind: "page", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" },
      { id: "c1", title: "Board", kind: "canvas", body: "", tags: [], updated_at: "2026-11-03T00:00:00Z" },
      { id: "f1", title: "Work", kind: "folder", body: "", tags: [], updated_at: "2026-11-04T00:00:00Z" }
    ];
    const { container, nav, done } = await mountWidget("recent", { pages });
    const rows = [...container.querySelectorAll<HTMLAnchorElement>("a.recent")];
    expect(rows.map((r) => r.firstElementChild?.textContent)).toEqual(["Board", "Trip"]);
    rows[0].click();
    expect(nav.page).toHaveBeenCalledWith("c1");
    done();
  });
});

describe("needs widget", () => {
  it("names each change set by its agent, then the set's title, with no second colon", async () => {
    const server = fakeServer({ needs: [], pages: [{ id: "p1", title: "Spring hackathon", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    server.me.user.ai_enabled = true;
    const agent = { id: "ag1", name: "Link gardener" };
    const line = (id: string, text: string) => ({ id, run_id: "r1", agent, tool: "notes_replace_line", summary: `Edit “Spring hackathon”: “${text}”`, arguments: { id: "p1", text } });
    const ai = fakeAi(server, [line("a1", "Venue"), line("a2", "Catering")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    await store.ai.loadProposals();
    const nav = { open: vi.fn() } as unknown as Nav;
    const head = document.body.appendChild(document.createElement("header"));
    const { container, unmount } = render(() => (
      <Dynamic component={widgetByKind("needs")!.component} store={store} nav={nav} config={{ kind: "needs" }}
        view={() => ({ route: "today", pageId: null })} tools={{ save: () => {} }} size={() => "full" as const} head={() => head} />
    ));
    await vi.waitFor(() => expect([...container.querySelectorAll(".needs-widget-list li")].map((li) => li.textContent)).toEqual(["Link gardener · Check 2 changes to Spring hackathon"]));
    unmount();
    store.stop();
  });
});

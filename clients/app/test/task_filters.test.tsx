// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { EMPTY_FILTER, normalizeFilter, filterActive, filterCount, filterTasks, FilterBar, tagNames, type TaskFilter } from "../src/views/task_filters";
import type { Task } from "../src/types";
import viewCases from "../../../crates/aquamarine-core/src/views_cases.json";

afterEach(cleanup);

const task = (over: Partial<Task> = {}): Task => ({ id: over.id || "t", title: "Task", status: "inbox", priority: 0, tags: [], ...over });
const tasks = [
  task({ id: "a", title: "Pay rent", due_on: "2026-11-01", priority: 3, tags: ["home"] }),
  task({ id: "b", title: "Write report", scheduled_at: "2026-11-05T09:30:00Z", project_id: "p1", tags: ["work"], notes: "quarterly numbers" }),
  task({ id: "c", title: "Someday", priority: 1, created_by: "Claude Code" }),
  task({ id: "d", title: "Finished", status: "done", tags: ["home"] })
];
const ids = (list: Task[]) => list.map((t) => t.id);

describe("filterTasks", () => {
  // The same cases as the server's filter for a saved view's calendar feed
  // (aquamarine-core views.rs), so the feed holds what the view shows.
  it.each(viewCases.map((c) => [c.name, c] as const))("agrees with the feed: %s", (_name, c) => {
    const t = task({ title: "Write report", notes: "", ...(c.task as Partial<Task>) });
    const clock = { now: Date.parse(c.now ?? "2026-12-19T12:00:00Z"), tz: "UTC", weekStart: c.week_start ?? "monday" };
    expect(filterTasks([t], c.filter, clock).length === 1).toBe(c.pass);
  });

  it("hides done tasks by default and shows them on request", () => {
    expect(ids(filterTasks(tasks, EMPTY_FILTER))).toEqual(["a", "b", "c"]);
    expect(ids(filterTasks(tasks, { status: "all" }))).toEqual(["a", "b", "c", "d"]);
    expect(ids(filterTasks(tasks, { status: "done" }))).toEqual(["d"]);
  });

  it("filters by tag, project, priority and date range", () => {
    expect(ids(filterTasks(tasks, { tag: "home" }))).toEqual(["a"]);
    expect(ids(filterTasks(tasks, { status: "all", tag: "home" }))).toEqual(["a", "d"]);
    expect(ids(filterTasks(tasks, { project_id: "p1" }))).toEqual(["b"]);
    expect(ids(filterTasks(tasks, { priority: "1" }))).toEqual(["a", "c"]);
    expect(ids(filterTasks(tasks, { priority: "3" }))).toEqual(["a"]);
    expect(ids(filterTasks(tasks, { from: "2026-11-02" }))).toEqual(["b"]);
    expect(ids(filterTasks(tasks, { from: "2026-11-01", to: "2026-11-01" }))).toEqual(["a"]);
    expect(ids(filterTasks(tasks, { made_by: "agents" }))).toEqual(["c"]);
  });

  it("reads the days that move in the workspace's zone", () => {
    const due = [task({ due_on: "2026-12-28" })];
    const at = (tz: string) => filterTasks(due, { when: "today" }, { now: Date.parse("2026-12-27T13:00:00Z"), tz }).length;
    expect([at("Australia/Sydney"), at("UTC")]).toEqual([1, 0]);
  });

  it("searches title, notes and tags", () => {
    expect(ids(filterTasks(tasks, { text: "QUARTERLY" }))).toEqual(["b"]);
    expect(ids(filterTasks(tasks, { text: "home" }))).toEqual(["a"]);
  });

  it("normalizes unknown values", () => {
    expect(normalizeFilter({ status: "weird", extra: 1, tag: 5 })).toEqual({ ...EMPTY_FILTER, tag: "5" });
    expect(normalizeFilter({ when: "someday", by: "start", from: "2026-11-01" })).toEqual({ ...EMPTY_FILTER, from: "2026-11-01" });
    expect(normalizeFilter({ when: "today", by: "due", from: "2026-11-01" })).toEqual({ ...EMPTY_FILTER, when: "today", by: "due" });
    expect([{ when: "today", by: "due" }, { from: "2026-11-01", to: "2026-11-02", tag: "home" }, { by: "due" }].map(filterCount)).toEqual([1, 2, 0]);
    expect(filterActive(EMPTY_FILTER)).toBe(false);
    expect(filterActive({ text: "x" })).toBe(true);
    expect(tagNames(tasks)).toEqual(["home", "work"]);
  });
});

describe("filterBar", () => {
  it("reports every change with the whole filter and clears", () => {
    const changes: TaskFilter[] = [];
    const bar = render(() => <FilterBar filter={{ tag: "home" }} projects={[{ id: "p1", name: "Work" }]} tags={["home", "work"]} onChange={(f) => changes.push(f)} />).container.firstElementChild!;
    expect(bar.classList.contains("active")).toBe(true);
    const status = bar.querySelector<HTMLSelectElement>('select[aria-label="Status"]')!;
    expect([...status.options].find((o) => o.value === "inbox")?.textContent).toBe("Unscheduled");
    status.value = "done";
    status.dispatchEvent(new Event("change"));
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, tag: "home", status: "done" });
    bar.querySelector("button")!.click();
    expect(changes.at(-1)).toEqual(EMPTY_FILTER);
    expect(render(() => <FilterBar filter={EMPTY_FILTER} onChange={() => {}} />).container.querySelector("button")).toBeNull();
  });

  const field = (label: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`.vfilter [aria-label="${label}"]`);
  const set = (label: string, value: string) => fireEvent.change(field(label)!, { target: { value } });
  const days = () => ["Day", "From", "To", "Which day"].map((label) => field(label)?.value ?? null);
  function mount(filter: Partial<TaskFilter>) {
    const [now, setNow] = createSignal<Partial<TaskFilter>>(filter);
    const changes: TaskFilter[] = [];
    render(() => <FilterBar filter={now()} onChange={(f) => { changes.push(f); setNow(f); }} />);
    return { changes, setNow };
  }

  it("picks days that move, and dates only under Dates", () => {
    const { changes } = mount({});
    expect([...(field("Day") as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["Any day", "Overdue", "Today", "Tomorrow", "This week", "Next week", "This month", "Next month", "Dates"]);
    expect(days()).toEqual(["", null, null, null]);
    set("Day", "this_week");
    set("Which day", "due");
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, when: "this_week", by: "due" });
    expect(days()).toEqual(["this_week", null, null, "due"]);
    set("Day", "dates");
    expect(days()).toEqual(["dates", "", "", "due"]);
    set("To", "2026-12-31");
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, to: "2026-12-31", by: "due" });
    set("Day", "");
    expect(changes.at(-1)).toEqual(EMPTY_FILTER);
    expect(days()).toEqual(["", null, null, null]);
  });

  it("opens a filter with dates as Dates, and keeps the fields while a date is retyped", () => {
    const { changes, setNow } = mount({ from: "2026-12-01" });
    const from = field("From");
    expect(days()).toEqual(["dates", "2026-12-01", "", ""]);
    set("From", "");
    expect(days()).toEqual(["dates", "", "", ""]);
    set("From", "2026-12-02");
    expect(field("From")).toBe(from);
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, from: "2026-12-02" });
    setNow({});
    expect(days()).toEqual(["", null, null, null]);
  });

  it("reports nothing when Dates is picked with no dates, and Clear closes it", () => {
    const { changes } = mount({ tag: "home" });
    set("Day", "dates");
    expect(changes).toEqual([]);
    fireEvent.click(document.querySelector(".vfilter button")!);
    expect(days()).toEqual(["", null, null, null]);
  });
});

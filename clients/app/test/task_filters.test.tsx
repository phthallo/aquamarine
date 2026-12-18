// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { EMPTY_FILTER, normalizeFilter, filterActive, filterTasks, FilterBar, tagNames, type TaskFilter } from "../src/views/task_filters";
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
    expect(filterTasks([t], c.filter).length === 1).toBe(c.pass);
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

  it("searches title, notes and tags", () => {
    expect(ids(filterTasks(tasks, { text: "QUARTERLY" }))).toEqual(["b"]);
    expect(ids(filterTasks(tasks, { text: "home" }))).toEqual(["a"]);
  });

  it("normalizes unknown values", () => {
    expect(normalizeFilter({ status: "weird", extra: 1, tag: 5 })).toEqual({ ...EMPTY_FILTER, tag: "5" });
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
});

// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { EMPTY_FILTER, normalizeFilter, filterActive, filterCount, filterTasks, tagNames, withUnread, type TaskFilter } from "../src/views/task_filters";
import { FilterBar } from "../src/views/filter_bar";
import { Store } from "../src/store";
import { memoryStorage } from "./fake_server.js";
import { openFilter, pickFilter } from "./pick_filter";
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

describe("filterTasks", () => {
  // The same cases as the server's filter for a saved view's calendar feed
  // (aquamarine-core views.rs), so the feed holds what the view shows.
  it.each(viewCases.map((c) => [c.name, c] as const))("agrees with the feed: %s", (_name, c) => {
    const t = task({ title: "Write report", notes: "", ...(c.task as Partial<Task>) });
    const clock = { now: Date.parse(c.now ?? "2026-12-19T12:00:00Z"), tz: "UTC", weekStart: c.week_start ?? "monday" };
    expect(filterTasks([t], c.filter, clock).length === 1).toBe(c.pass);
  });

  it("reads the days that move in the workspace's zone", () => {
    const due = [task({ due_on: "2026-12-28" })];
    const at = (tz: string) => filterTasks(due, { when: "today" }, { now: Date.parse("2026-12-27T13:00:00Z"), tz }).length;
    expect([at("Australia/Sydney"), at("UTC")]).toEqual([1, 0]);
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

describe("withUnread", () => {
  const edit = (filter: Record<string, unknown>, patch: Partial<TaskFilter>) => withUnread(filter, { ...normalizeFilter(filter), ...patch });

  it("keeps what a newer app saved through a change of another part", () => {
    const newer = { status: "waiting", when: "next_year", by: "start", tag: "home", area: "garden" };
    expect(edit(newer, { tag: "work" })).toEqual({ ...EMPTY_FILTER, ...newer, tag: "work" });
    expect(edit(newer, { status: "done", when: "today" })).toEqual({ ...EMPTY_FILTER, status: "done", when: "today", tag: "home", area: "garden" });
    expect(edit(newer, { from: "2026-11-01" })).toMatchObject({ when: "", from: "2026-11-01" });
  });

  it("drops the dates that a day that moves replaced", () => {
    expect(edit({ when: "today", from: "2026-11-01" }, { when: "" })).toEqual(EMPTY_FILTER);
  });
});

describe("filterBar", () => {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async () => new Response("{}") });
  const chips = () => [...document.querySelectorAll(".filter-row .chip-words")].map((c) => c.textContent);
  const button = (name: string) => [...document.querySelectorAll<HTMLElement>(".filter-row button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
  const field = (label: string) => [...document.querySelectorAll<HTMLLabelElement>(".filter-menu[data-expanded] label")].find((l) => l.textContent === label)?.querySelector("input");
  const set = (label: string, value: string) => fireEvent.change(field(label)!, { target: { value } });
  const pressed = () => [...document.querySelectorAll(".filter-menu[data-expanded] [aria-pressed=true]")].map((b) => b.textContent);
  function mount(filter: Partial<TaskFilter>) {
    const [now, setNow] = createSignal<Partial<TaskFilter>>(filter);
    const changes: TaskFilter[] = [];
    render(() => <FilterBar store={store} filter={now()} tags={["home", "work"]} onChange={(f) => { changes.push(f); setNow(f); }} />);
    return { changes, setNow };
  }

  it("reports every change with the whole filter and clears", () => {
    const { changes } = mount({ tag: "home" });
    pickFilter(document, "Status", "Done");
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, tag: "home", status: "done" });
    button("Clear")!.click();
    expect(changes.at(-1)).toEqual(EMPTY_FILTER);
    expect(button("Clear")).toBeUndefined();
  });

  it("picks days that move, and dates in their place", () => {
    const { changes } = mount({});
    pickFilter(document, "Day", "This week");
    pickFilter(document, "Day", "Due date");
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, when: "this_week", by: "due" });
    expect(chips()).toEqual(["Due this week"]);
    openFilter(document, "Day");
    expect(pressed()).toEqual(["This week", "Due date"]);
    set("To", "2026-12-31");
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, to: "2026-12-31", by: "due" });
    fireEvent.click([...document.querySelectorAll<HTMLElement>(".filter-menu[data-expanded] button")].find((b) => b.textContent === "Any day")!);
    expect(changes.at(-1)).toEqual(EMPTY_FILTER);
    expect(chips()).toEqual([]);
  });

  it("keeps the fields while a date is retyped", () => {
    const { changes } = mount({ from: "2026-12-01", by: "due" });
    openFilter(document, "Day");
    const from = field("From");
    expect(from!.value).toBe("2026-12-01");
    set("From", "");
    expect(changes.at(-1)).toEqual(EMPTY_FILTER);
    expect(field("From")).toBe(from);
    set("From", "2026-12-02");
    expect(field("From")).toBe(from);
    expect(changes.at(-1)).toEqual({ ...EMPTY_FILTER, from: "2026-12-02", by: "due" });
  });

  it("marks a deleted project, which goes on filtering until its chip is removed", () => {
    const { changes } = mount({ project_id: "gone", tag: "old" });
    expect(chips()).toEqual(["Tag: old", "Project: deleted"]);
    button("Remove Project: deleted")!.click();
    expect(changes).toEqual([{ ...EMPTY_FILTER, tag: "old" }]);
  });
});

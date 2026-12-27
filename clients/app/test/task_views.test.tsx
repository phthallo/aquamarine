// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import {
  VIEW_IDS, TaskView, skylineBucket, workloadBucket, planMove, isUrgent, endOfWeek, type ViewOptions
} from "../src/views/task_views";
import { moveToDay, taskDay } from "../src/views/task_day";
import type { Task } from "../src/types";

afterEach(cleanup);

// Mounted in the document, since Solid's click handlers run from it.
function renderTaskView(view: string, tasks: Task[], options: ViewOptions = {}) {
  return render(() => <TaskView view={view} tasks={tasks} {...options} />).container.firstElementChild as HTMLElement;
}

const q = (node: Element, selector: string) => node.querySelector<HTMLElement>(selector)!;

const today = "2026-11-03";
const task = (over: Partial<Task> = {}): Task => ({ id: over.id || "t", title: "Task", status: "inbox", priority: 0, board_column: 0, tags: [], ...over });
const tasks = [
  task({ id: "a", title: "Overdue one", due_on: "2026-11-01", priority: 3 }),
  task({ id: "b", title: "Due today", due_on: today, duration_minutes: 20 }),
  task({ id: "c", title: "Scheduled", scheduled_at: "2026-11-05T09:30:00", duration_minutes: 90, board_column: 2, project_id: "p1" }),
  task({ id: "d", title: "Next month", due_on: "2026-12-20", priority: 2 }),
  task({ id: "e", title: "Someday" }),
  task({ id: "f", title: "Finished", status: "done", board_column: 3, completed_at: "2026-11-02T10:00:00Z" }),
  task({ id: "g", title: "Subtask", parent_id: "a" })
];
const projects = [{ id: "p1", name: "Work", color: "blue" }];

describe("buckets", () => {
  it("takes the day from the scheduled time, else the due date", () => {
    expect(taskDay(tasks[0])).toBe("2026-11-01");
    expect(taskDay(tasks[2])).toBe("2026-11-05");
    expect(taskDay(tasks[4])).toBeNull();
    // Planned for the day before it is due: the calendar's day wins.
    expect(taskDay(task({ due_on: "2026-11-05", scheduled_at: "2026-11-04T10:00:00Z" }), "UTC")).toBe("2026-11-04");
  });

  it("sorts tasks into skyline columns", () => {
    expect(tasks.slice(0, 5).map((t) => skylineBucket(t, today))).toEqual([0, 0, 1, 3, 4]);
    expect(skylineBucket(task({ due_on: "2027-01-05" }), today)).toBe(4);
    expect(skylineBucket(task({ due_on: "2026-11-20" }), today)).toBe(2);
    expect(skylineBucket(task({ due_on: "2026-11-08" }), today, "sunday")).toBe(2);
    expect(skylineBucket(task({ due_on: "2026-11-08" }), today, "monday")).toBe(1);
    expect(skylineBucket(task({ due_on: "2026-11-09" }), today, "monday")).toBe(2);
  });

  // In December this month holds the rest of the year, so column 3 holds next year.
  it.each([
    ["2026-12-28", 2], ["2027-01-05", 3], ["2027-11-30", 3], ["2028-01-01", 4]
  ])("puts %s in skyline column %i on 14 December", (due_on, column) => {
    expect(skylineBucket(task({ due_on }), "2026-12-14")).toBe(column);
  });

  it("sizes work by duration", () => {
    expect([5, 15, 16, 60, 61, 120, 121, undefined].map((m) => workloadBucket(task(m === undefined ? {} : { duration_minutes: m })))).toEqual([0, 0, 1, 2, 3, 3, 4, 5]);
  });

  it("calls a task urgent within two days", () => {
    expect(isUrgent(task({ due_on: "2026-11-05" }), today)).toBe(true);
    expect(isUrgent(task({ due_on: "2026-11-06" }), today)).toBe(false);
    expect(isUrgent(task(), today)).toBe(false);
  });

  it("ends the week on Sunday or Saturday", () => {
    expect(endOfWeek("2026-11-03", "monday")).toBe("2026-11-08");
    expect(endOfWeek("2026-11-03", "sunday")).toBe("2026-11-07");
    expect(endOfWeek("2026-11-08", "monday")).toBe("2026-11-08");
  });
});

describe("moves", () => {
  it("moves a due date, or a scheduled time keeping its clock time", () => {
    expect(moveToDay(task({ due_on: today }), "2026-11-10")).toEqual({ due_on: "2026-11-10" });
    const moved = moveToDay(task({ scheduled_at: "2026-11-05T09:30:00" }), "2026-11-10");
    expect(new Date(moved.scheduled_at!).getHours()).toBe(9);
    expect(new Date(moved.scheduled_at!).getDate()).toBe(10);
    // Planning a task for another day leaves its deadline alone.
    expect(moveToDay(task({ scheduled_at: "2026-11-05T09:30:00", due_on: "2026-11-06" }), "2026-11-10")).not.toHaveProperty("due_on");
  });

  it("reads and keeps clock times in the workspace timezone", () => {
    const t = task({ scheduled_at: "2026-11-03T23:30:00Z" });
    expect(taskDay(t, "Europe/London")).toBe("2026-11-03");
    expect(taskDay(t, "Asia/Tokyo")).toBe("2026-11-04");
    const moved = moveToDay(t, "2026-11-10", "Asia/Tokyo");
    expect(moved.scheduled_at).toBe("2026-11-09T23:30:00.000Z");
    // Under the Tomorrow heading a card keeps only its time.
    const node = renderTaskView("list", [t], { today: "2026-11-03", timezone: "Asia/Tokyo" });
    expect(q(node, ".vgroup h2").firstChild!.textContent).toBe("Tomorrow");
    expect(q(node, ".vmeta span").textContent).toBe("08:30");
    // Under the Today heading a card keeps only its time.
    const today = renderTaskView("list", [t], { today: "2026-11-04", timezone: "Asia/Tokyo" });
    expect(q(today, ".vmeta span").textContent).toBe("08:30");
    const fallback = renderTaskView("list", [t], { today: "2026-11-03", timezone: "Nowhere/Nope", timeFormat: "12h" });
    expect(q(fallback, ".vcard .vtitle").textContent).toBe("Task");
  });

  it("shows when a task is planned apart from when it is due", () => {
    const days = (t: Task) => [...renderTaskView("kanban", [t], { today, timezone: "UTC" }).querySelectorAll(".vday")].map((el) => el.textContent);
    expect(days(task({ due_on: "2026-11-08", scheduled_at: "2026-11-03T18:00:00Z" }))).toEqual(["Today 18:00", "due Sun 8"]);
    expect(days(task({ due_on: "2026-11-04", scheduled_at: "2026-11-04T09:00:00Z" }))).toEqual(["Tomorrow 09:00"]);
    expect(days(task({ due_on: "2026-11-04" }))).toEqual(["due tomorrow"]);
  });

  it("completes on the Done column and reopens when leaving it", () => {
    expect(planMove(task(), { board_column: 3 })).toEqual([["complete"]]);
    expect(planMove(task({ status: "done" }), { board_column: 1 })).toEqual([["reopen"], ["update", { board_column: 1 }]]);
    expect(planMove(task(), { board_column: 1 })).toEqual([["update", { board_column: 1 }]]);
    expect(planMove(task({ status: "done" }), { due_on: today })).toEqual([["update", { due_on: today }]]);
  });
});

describe("reordering", () => {
  // jsdom has no layout: each card is 100px tall, stacked in the order shown.
  const layOut = (node: HTMLElement) => node.querySelectorAll<HTMLElement>(".vcard").forEach((c) => {
    const i = [...(c.parentElement?.children || [])].indexOf(c);
    c.getBoundingClientRect = () => ({ top: i * 100, height: 100, bottom: i * 100 + 100, left: 0, right: 100, width: 100, x: 0, y: i * 100, toJSON() {} });
  });
  // A mouse drag: pressed on the card, moved past the threshold, then over
  // `to`, where jsdom's missing hit test makes the move's target the one under the pointer.
  // The browser then clicks the element holding both ends, `to` here, at
  // the pointerup's place.
  const pointer = (type: string, clientY: number, clientX = 50) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 });
  const drag = (from: HTMLElement, to: HTMLElement, y: number, { escape = false, click = true } = {}) => {
    from.dispatchEvent(pointer("pointerdown", 0, 0));
    window.dispatchEvent(pointer("pointermove", 0));
    to.dispatchEvent(pointer("pointermove", y));
    if (escape) window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    window.dispatchEvent(pointer("pointerup", y));
    if (click) to.dispatchEvent(pointer("click", y));
  };
  const column = [
    task({ id: "x", title: "X", position: 0 }), task({ id: "y", title: "Y", position: 1 }), task({ id: "z", title: "Z", position: 2 }),
    task({ id: "n", title: "N", board_column: 1 })
  ];
  const card = (node: HTMLElement, id: string) => q(node, `.vcard[data-id="${id}"]`);

  it("puts a card dropped between two cards of a Kanban column there, and a card from another column too", () => {
    const moves: [string, Partial<Task>][] = [];
    const orders: string[][] = [];
    const node = renderTaskView("kanban", column, { today, onMove: (t, p) => moves.push([t.id, p]), onReorder: (_t, ids) => orders.push(ids) });
    layOut(node);
    const backlog = node.querySelectorAll<HTMLElement>(".vcol")[0];
    drag(card(node, "z"), backlog, 40);
    drag(card(node, "n"), backlog, 160);
    drag(card(node, "x"), backlog, 40);
    expect(orders).toEqual([["z", "x", "y"], ["x", "y", "n", "z"]]);
    expect(moves).toEqual([["n", { board_column: 0 }]]);
  });

  // The column's empty space, which that click lands on, adds a task.
  it("opens nothing with the click that ends a drag, moved or put back with Escape", () => {
    const moves: [string, Partial<Task>][] = [];
    const added: Partial<Task>[] = [];
    const opened: string[] = [];
    const node = renderTaskView("kanban", column, { today, onMove: (t, p) => moves.push([t.id, p]), onReorder: () => {}, onAdd: (p) => added.push(p), onOpen: (t) => opened.push(t.id) });
    layOut(node);
    const cards = (i: number) => node.querySelectorAll<HTMLElement>(".vcol .vcards")[i];
    drag(card(node, "n"), cards(0), 400);
    expect(moves).toEqual([["n", { board_column: 0 }]]);
    drag(card(node, "x"), cards(1), 400, { escape: true });
    expect(moves).toHaveLength(1);
    expect(added).toEqual([]);
    expect(opened).toEqual([]);
    // A click away from where a drag ended is another gesture's, and opens.
    drag(card(node, "y"), cards(1), 400, { click: false });
    q(card(node, "x"), ".vtitle").click();
    cards(1).click();
    expect(opened).toEqual(["x"]);
    expect(added).toHaveLength(1);
  });

  it("reorders a List group by drag and takes no cards from other groups", () => {
    const orders: string[][] = [];
    const tasks = [task({ id: "a", title: "A", due_on: today }), task({ id: "b", title: "B", due_on: today }), task({ id: "c", title: "C" })];
    const node = renderTaskView("list", tasks, { today, onReorder: (_t, ids) => orders.push(ids) });
    layOut(node);
    const [todayGroup] = node.querySelectorAll<HTMLElement>(".vgroup");
    drag(card(node, "b"), todayGroup, 10);
    drag(card(node, "c"), todayGroup, 10);
    expect(orders).toEqual([["b", "a"]]);
  });
});

describe("ticking a task in the List", () => {
  afterEach(() => vi.useRealTimers());

  // A List whose tick marks the task done at once, as the store does.
  function liveList() {
    const [list, setList] = createSignal([task({ id: "a", title: "A", due_on: today }), task({ id: "b", title: "B", due_on: today })]);
    const onToggle = (t: Task) => setList((all) => all.map((x) => (x.id === t.id ? { ...x, status: x.status === "done" ? "inbox" : "done", completed_at: "2026-11-03T10:00:00Z" } : x)));
    const node = render(() => <TaskView view="list" tasks={list()} today={today} onToggle={onToggle} />).container.firstElementChild as HTMLElement;
    const groupOf = (id: string) => node.querySelector(`.vcard[data-id="${id}"]`)!.closest(".vgroup")!.querySelector("h2")!.firstChild!.textContent;
    const check = (id: string) => node.querySelector<HTMLButtonElement>(`.vcard[data-id="${id}"] .check-btn`)!;
    // A pointer click has a click count; a keyboard press on the button has none.
    return { node, list, groupOf, tick: (id: string) => fireEvent.click(check(id), { detail: 1 }), keyTick: (id: string) => check(id).click() };
  }

  it("keeps a ticked row in place, struck through, for 1.5 s so the next row doesn't slide under the pointer", () => {
    vi.useFakeTimers();
    const { node, list, groupOf, tick } = liveList();
    tick("a");
    expect(list().find((t) => t.id === "a")!.status).toBe("done");
    expect(groupOf("a")).toBe("Today");
    expect(node.querySelector(`.vcard[data-id="a"]`)!.classList.contains("done")).toBe(true);
    expect(groupOf("b")).toBe("Today");
    vi.advanceTimersByTime(1499);
    expect(groupOf("a")).toBe("Today");
    vi.advanceTimersByTime(1);
    expect(groupOf("a")).toBe("Done");
  });

  it("lets the row go as soon as the pointer leaves the list, and a second tick on it reopens it", () => {
    vi.useFakeTimers();
    const { node, list, groupOf, tick } = liveList();
    tick("a");
    node.dispatchEvent(new Event("pointerleave"));
    expect(groupOf("a")).toBe("Done");

    tick("b");
    tick("b");
    expect(list().find((t) => t.id === "b")!.status).toBe("inbox");
    expect(groupOf("b")).toBe("Today");
  });

  it("keeps every row's element when a task is ticked, the ticked one too as it moves to Done with focus", async () => {
    vi.useFakeTimers();
    const { node, tick } = liveList();
    const row = (id: string) => node.querySelector(`.vcard[data-id="${id}"]`)!;
    const [a, b] = [row("a"), row("b")];
    const check = q(a as HTMLElement, ".check-btn");
    check.focus();
    tick("a");
    expect(row("b")).toBe(b);
    expect(row("a")).toBe(a);
    expect(a.classList.contains("done")).toBe(true);
    vi.advanceTimersByTime(1500);
    await Promise.resolve();
    expect(row("b")).toBe(b);
    expect(row("a")).toBe(a);
    expect(a.closest(".vgroup")!.querySelector("h2")!.firstChild!.textContent).toBe("Done");
    expect(document.activeElement).toBe(check);
  });

  it("moves a row ticked from the keyboard to Done at once, so the cursor goes on to the next open row", () => {
    const { node, groupOf, keyTick } = liveList();
    keyTick("a");
    expect(groupOf("a")).toBe("Done");
    expect(node.querySelector("[data-settling]")).toBeNull();
  });

  it("keeps focus and the row's element when another task changes", () => {
    const [list, setList] = createSignal([task({ id: "a", title: "A", due_on: today }), task({ id: "b", title: "B", due_on: today })]);
    const node = render(() => <TaskView view="list" tasks={list()} today={today} onToggle={() => {}} />).container.firstElementChild as HTMLElement;
    const row = (id: string) => node.querySelector<HTMLElement>(`.vcard[data-id="${id}"]`)!;
    const a = row("a");
    q(a, ".check-btn").focus();
    setList((all) => all.map((t) => (t.id === "b" ? { ...t, title: "B renamed" } : t)));
    expect(row("b").textContent).toContain("B renamed");
    expect(row("a")).toBe(a);
    expect(document.activeElement).toBe(q(a, ".check-btn"));
  });
});

describe("ticking a card on the board", () => {
  it("moves it to the folded Done column and keeps the other columns' elements", () => {
    const [list, setList] = createSignal([task({ id: "x", title: "X" }), task({ id: "y", title: "Y", board_column: 2 })]);
    const onToggle = (t: Task) => setList((all) => all.map((x) => (x.id === t.id ? { ...x, status: "done", completed_at: "2026-11-03T10:00:00Z" } : x)));
    const node = render(() => <TaskView view="kanban" tasks={list()} today={today} onToggle={onToggle} />).container.firstElementChild as HTMLElement;
    const counts = () => [...node.querySelectorAll(".vcol > h2 .count")].map((n) => n.textContent);
    const doing = node.querySelectorAll(".vcol")[2];
    q(node, `.vcard[data-id="x"] .check-btn`).click();
    expect(counts()).toEqual(["0", "0", "1", "1"]);
    expect(node.querySelector(`.vcard[data-id="x"]`)).toBeNull();
    expect(node.querySelectorAll(".vcol")[2]).toBe(doing);
  });
});

describe("list groups", () => {
  // One task due on each of the nine days after `from`.
  const nineDays = (from: string) => Array.from({ length: 9 }, (_, i) => {
    const d = new Date(`${from}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i + 1);
    return task({ id: `d${i}`, title: `Day ${i + 1}`, due_on: d.toISOString().slice(0, 10) });
  });
  const groups = (node: HTMLElement) => [...node.querySelectorAll(".vgroup > h2")].map((h) => `${h.firstChild!.textContent} ${h.querySelector(".count")!.textContent}`);

  // On the week's last two days nothing is left of it after tomorrow, so
  // next week takes the place of the rest of this week.
  it.each([
    ["Tuesday", "2026-11-03", "monday", ["Tomorrow 1", "Rest of this week 4", "Later 4"]],
    ["Saturday", "2026-11-07", "monday", ["Tomorrow 1", "Next week 7", "Later 1"]],
    ["Sunday", "2026-11-08", "monday", ["Tomorrow 1", "Next week 6", "Later 2"]],
    ["Friday", "2026-11-06", "sunday", ["Tomorrow 1", "Next week 7", "Later 1"]],
    ["Saturday", "2026-11-07", "sunday", ["Tomorrow 1", "Next week 6", "Later 2"]]
  ])("groups the days after a %s (%s, weeks from %s)", (_, day, weekStart, expected) => {
    expect(groups(renderTaskView("list", nineDays(day), { today: day, weekStart }))).toEqual(expected);
  });

  it("starts a task added in a group on that group's first day", () => {
    const added: Partial<Task>[] = [];
    const node = renderTaskView("list", nineDays("2026-11-08"), { today: "2026-11-08", onAdd: (p) => added.push(p) });
    node.querySelectorAll<HTMLElement>(".vadd").forEach((b) => b.click());
    expect(added).toEqual([{ due_on: "2026-11-09" }, { due_on: "2026-11-10" }, { due_on: "2026-11-16" }]);
  });

  it("shows five rows of a group after Today until Show more opens it, then focuses the first row it showed", async () => {
    const many = (day: string, n: number, name: string) => Array.from({ length: n }, (_, i) => task({ id: `${name}${i}`, title: `${name} ${i}`, due_on: day, position: i }));
    const node = renderTaskView("list", [...many("2026-11-01", 7, "late"), ...many("2026-11-04", 8, "soon")], { today });
    const rows = (n: number) => node.querySelectorAll(".vgroup")[n].querySelectorAll(".vcard").length;
    expect([rows(0), rows(1)]).toEqual([7, 5]);
    const more = q(node.querySelectorAll(".vgroup")[1], ".vmore");
    expect(more.textContent).toBe("Show 3 more");
    more.click();
    expect(rows(1)).toBe(8);
    await Promise.resolve();
    expect(document.activeElement?.textContent).toContain("soon 5");
  });
});

describe("rendering", () => {
  it("renders every view with every root task and no subtasks", () => {
    for (const view of VIEW_IDS) {
      const node = renderTaskView(view, tasks, { today, projects });
      const titles = [...node.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent);
      expect(titles, view).not.toContain("Subtask");
      const shown = { list: 6, kanban: 5, stream: 6, grid: 5, skyline: 5, workload: 5, matrix: 5, calendar: 3, planner: 3 }[view];
      expect(titles.length, view).toBe(shown);
    }
  });

  it("puts tasks in the right kanban and matrix cells", () => {
    const board = renderTaskView("kanban", tasks, { today, projects });
    const heads = [...board.querySelectorAll(".vcol > h2")].map((n) => n.textContent);
    expect(heads).toEqual(["Backlog4", "Next0", "Doing1", "Done1"]);
    const titles = () => [...board.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent);
    expect(titles()).not.toContain("Finished");
    q(board, ".vfold").click();
    expect(titles()).toContain("Finished");
    const stream = renderTaskView("stream", tasks, { today, projects });
    expect([...stream.querySelectorAll(".vcol")[1].querySelectorAll(".vtitle")].map((n) => n.textContent)).toEqual(["Due today", "Scheduled", "Next month!", "Someday"]);
    const matrix = renderTaskView("matrix", tasks, { today, projects });
    expect([...matrix.querySelectorAll(".vcol > h2")].map((n) => n.textContent)).toEqual(["Urgent and important1", "Important1", "Urgent2", "Neither1"]);
  });

  it("draws a proposed task in the box where the view would put it, without counting it", () => {
    const proposed = [task({ id: "ai-x", title: "Borrow an urn", due_on: "2026-11-04", priority: 2, duration_minutes: 30, project_id: "p1" })];
    const drawProposed = (id: string) => <p class="drawn">{id}</p>;
    const box = { matrix: "Urgent and important1", kanban: "Backlog4", grid: "Work1", planner: "Wed 40", skyline: "This week1", stream: "Upcoming4", workload: "S20 min1" };
    for (const [view, head] of Object.entries(box)) {
      const node = renderTaskView(view, tasks, { today, projects, proposed, drawProposed });
      const drawn = node.querySelectorAll(".drawn");
      expect([...drawn].map((d) => d.textContent), view).toEqual(["ai-x"]);
      expect(drawn[0].closest(".vcol")!.querySelector("h2")!.textContent, view).toBe(head);
    }
    // The others leave it to the row above them.
    for (const view of ["list", "calendar"]) expect(renderTaskView(view, tasks, { today, projects, proposed, drawProposed }).querySelector(".drawn"), view).toBeNull();
  });

  it("gives the proposed tasks that no day of Planner's week takes a box of their own", () => {
    const drawProposed = (id: string) => <p class="drawn">{id}</p>;
    const proposed = [task({ id: "none" }), task({ id: "later", due_on: "2026-12-24" }), task({ id: "late", due_on: "2026-10-01" }), task({ id: "wed", due_on: "2026-11-04" })];
    const boxes = (proposed: Task[]) => [...renderTaskView("planner", tasks, { today, projects, proposed, drawProposed }).querySelectorAll(".vcol")]
      .map((box) => [box.querySelector("h2 > span")!.textContent, [...box.querySelectorAll(".drawn")].map((d) => d.textContent).join()]);
    expect(boxes(proposed).filter(([, drawn]) => drawn)).toEqual([["Overdue", "late"], ["Other or no date", "later,none"], ["Wed 4", "wed"]]);
    expect(boxes([proposed[3]]).map(([name]) => name)).not.toContain("Other or no date");
  });

  it("puts open tasks from before the week shown in an Overdue column, with their dates", () => {
    const planner = renderTaskView("planner", tasks, { today, projects, timezone: "UTC" });
    const first = planner.querySelector(".vcol")!;
    expect(first.querySelector("h2")!.textContent).toBe("Overdue1");
    expect([...first.querySelectorAll(".vday")].map((n) => n.textContent)).toEqual(["due Sun 1"]);
    // A week with nothing late has no Overdue column.
    const later = renderTaskView("planner", tasks.slice(1), { today, projects });
    expect(later.querySelector(".vcol > h2")!.textContent).not.toContain("Overdue");
    // Skyline's Today keeps the date only on late cards.
    const skyline = renderTaskView("skyline", tasks, { today, projects, timezone: "UTC" });
    expect([...skyline.querySelector(".vcol")!.querySelectorAll(".vday")].map((n) => n.textContent)).toEqual(["due Sun 1"]);
  });

  it("renders a long board column 50 cards at a time", () => {
    const many = Array.from({ length: 120 }, (_, i) => task({ id: `n${i}`, title: `Task ${i}`, position: i }));
    const board = renderTaskView("kanban", many, { today });
    const backlog = () => board.querySelectorAll(".vcol")[0];
    expect(backlog().querySelectorAll(".vcard")).toHaveLength(50);
    q(backlog() as HTMLElement, ".vmore").click();
    expect(backlog().querySelectorAll(".vcard")).toHaveLength(100);
    expect(q(backlog() as HTMLElement, ".vmore").textContent).toBe("Show 20 more");
  });

  it("links a task to the journal entry it came from, without opening the task", () => {
    const opened: string[] = [];
    const sourced: string[] = [];
    const titles: Record<string, string> = { day: "2026-11-02", ideas: "Ideas" };
    const linked = [
      task({ id: "j", title: "From the journal", page_id: "day", source_anchor: "09:05" }),
      task({ id: "k", title: "From a note", page_id: "ideas", source_anchor: "10:00" }),
      task({ id: "n", title: "Page only", page_id: "day" })
    ];
    const node = renderTaskView("list", linked, { today, pageTitle: (id) => titles[id], onOpen: (t) => opened.push(t.id), onSource: (t) => sourced.push(t.id) });
    const chips = [...node.querySelectorAll<HTMLElement>(".vcard")].map((card) => card.querySelector(".meta-source")?.textContent ?? null);
    expect(chips).toEqual(["From journal Yesterday", "From journal", null]);
    q(node, ".meta-source").click();
    expect(sourced).toEqual(["j"]);
    expect(opened).toEqual([]);
    expect(renderTaskView("list", linked, { today }).querySelector(".meta-source")).toBeNull();
  });

  it("puts a List row's details on one line under its title, with the first tag only, and keeps chips on cards", () => {
    const busy = task({ id: "a", title: "Book the hall", due_on: "2026-11-05", duration_minutes: 30, project_id: "p1", tags: ["venue", "money"] });
    const row = q(renderTaskView("list", [busy], { today, projects }), ".vcard");
    expect([...row.querySelectorAll(".vbody > .meta-line > *")].map((part) => part.textContent)).toEqual(["due Thu 5", "30 min", "Work", "#venue"]);
    const card = q(renderTaskView("kanban", [busy], { today, projects }), ".vcard");
    expect([...card.querySelectorAll(".vmeta .chip")].map((chip) => chip.textContent)).toEqual(["Work", "venue", "money"]);
  });

  // Who made a task shows in the task (task_editor.test.tsx), not on its row.
  it("leaves out who made a task", () => {
    const made = [task({ id: "a", title: "Follow up", created_by: "Workflow: Chase replies", created_by_kind: "workflow" })];
    for (const view of ["list", "kanban"]) expect(renderTaskView(view, made, { today }).textContent, view).not.toContain("Chase replies");
  });

  it("leaves the project out of rows when the view is filtered to it", () => {
    const two = [...projects, { id: "p2", name: "Home", color: "green" }];
    const rows = [task({ id: "a", title: "Work task", project_id: "p1" }), task({ id: "b", title: "Home task", project_id: "p2" })];
    const names = (node: HTMLElement) => [...node.querySelectorAll(".vcard")].map((card) => card.querySelector("[data-project]")?.textContent ?? null);
    expect(names(renderTaskView("list", rows, { today, projects: two }))).toEqual(["Work", "Home"]);
    expect(names(renderTaskView("list", rows, { today, projects: two, project: "p1" }))).toEqual([null, "Home"]);
  });

  it("shows how many subtasks are done on a task that has them", () => {
    const parents = [task({ id: "a", title: "Mow", subtasks_done: 1, subtasks_total: 3 }), task({ id: "b", title: "Rake" })];
    const node = renderTaskView("kanban", parents, { today });
    expect([...node.querySelectorAll(".vcard")].map((card) => card.querySelector("[title='Subtasks done']")?.textContent ?? null)).toEqual(["1/3", null]);
  });

  it("adds a task placed where the click was, in every view", () => {
    const added: Partial<Task>[] = [];
    const render = (view: string, extra: ViewOptions = {}) => renderTaskView(view, tasks, { today, projects, onAdd: (p) => added.push(p), ...extra });
    const plus = (node: HTMLElement, n: number) => (node.querySelectorAll(".vadd")[n] as HTMLElement).click();

    plus(render("kanban"), 2);
    plus(render("grid"), 0);
    plus(render("planner", { anchor: today }), 1);
    const skyline = render("skyline");
    [0, 1, 2, 3, 4].forEach((n) => plus(skyline, n));
    plus(render("stream"), 0);
    plus(render("workload"), 2);
    plus(render("matrix"), 0);
    plus(render("list"), 0);
    q(render("calendar", { anchor: today }), ".vcal-day.today").click();
    expect(added).toEqual([
      { board_column: 2 }, { project_id: "p1" }, { due_on: "2026-11-04" },
      { due_on: today }, { due_on: "2026-11-04" }, { due_on: "2026-11-09" }, { due_on: "2026-12-01" }, {},
      { due_on: today }, { duration_minutes: 60 }, { priority: 2, due_on: today }, { due_on: today }, { due_on: today }
    ]);

    added.length = 0;
    const kanban = render("kanban");
    q(kanban, ".vcard").click();
    q(kanban.querySelectorAll(".vcards")[1], ".vnone").click();
    (kanban.querySelectorAll(".vcards")[0] as HTMLElement).click();
    expect(added).toEqual([{ board_column: 1 }, { board_column: 0 }]);
    expect(renderTaskView("kanban", tasks, { today, projects }).querySelector(".vadd")).toBeNull();
    expect(renderTaskView("list", [], { today, projects, onAdd: () => {} }).querySelectorAll(".vadd").length).toBe(1);
  });

  it("shows the month around the anchor and navigates", () => {
    const seen: string[] = [];
    const node = renderTaskView("calendar", tasks, { today, anchor: "2026-11-15", projects, onNavigate: (d) => seen.push(d) });
    expect(q(node, ".vnav .range").textContent).toBe("November 2026");
    expect(node.querySelectorAll(".vcal-day").length).toBe(42);
    expect(q(node, ".vcal-day.today .n").textContent).toBe("3");
    q(node, ".vnav button[aria-label='Next month']").click();
    q(node, ".vnav button[aria-label='Previous month']").click();
    expect(seen).toEqual(["2026-12-01", "2026-10-01"]);
  });
});

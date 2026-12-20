// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { TaskView } from "../src/views/task_views";
import type { Task } from "../src/types";

afterEach(cleanup);

const done = (n: number): Task => ({
  id: `t${n}`, title: `Done ${n}`, status: "done", priority: 0, board_column: 3, tags: [],
  completed_at: `2026-10-${String(31 - n).padStart(2, "0")}T10:00:00Z`
});

// Overdue never folds to its first rows, so its paging shows alone.
const OVERDUE = "2026-11-01";

describe("list view paging", () => {
  it("shows the newest twenty finished tasks and pages back through older ones", async () => {
    const tasks = Array.from({ length: 25 }, (_, i) => done(i));
    const el = render(() => <TaskView view="list" tasks={tasks} today="2026-11-03" />).container;
    const titles = () => [...el.querySelectorAll(".vcard .vtitle")].map((t) => t.textContent);
    const older = () => [...el.querySelectorAll("button")].find((b) => b.textContent === "Show older");

    expect(titles()).toHaveLength(20);
    expect(titles()[0]).toContain("Done 0");
    older()!.click();
    expect(titles()).toHaveLength(25);
    expect(titles()[24]).toContain("Done 24");
    expect(older()).toBeUndefined();
  });

  it("renders a long group 200 rows at a time and keeps its full count", () => {
    const open = Array.from({ length: 450 }, (_, i): Task => ({ id: `o${i}`, title: `Open ${i}`, status: "inbox", priority: 0, board_column: 0, tags: [], due_on: OVERDUE }));
    const el = render(() => <TaskView view="list" tasks={open} today="2026-11-03" />).container;
    const rows = () => el.querySelectorAll(".vcard").length;
    const more = () => [...el.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Show ") && b.textContent.endsWith(" more"));

    expect(el.querySelector(".vgroup h2 .count")!.textContent).toBe("450");
    expect(rows()).toBe(200);
    more()!.click();
    expect(rows()).toBe(400);
    expect(more()!.textContent).toBe("Show 50 more");
    more()!.click();
    expect(rows()).toBe(450);
    expect(more()).toBeUndefined();
  });

  it("loads no page when a task is ticked, and still loads one when scrolled to", () => {
    // A browser reports a newly watched element where it is. Here the
    // button starts off screen and is near it once `near` is set, as after
    // the user scrolls down.
    let near = false;
    let fire = () => {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() { fire = () => this.callback([{ isIntersecting: true }]); if (near) fire(); }
      disconnect() {}
    });
    try {
      const [open, setOpen] = createSignal(Array.from({ length: 450 }, (_, i): Task => ({ id: `o${i}`, title: `Open ${i}`, status: "inbox", priority: 0, board_column: 0, tags: [], due_on: OVERDUE })));
      const tick = (t: Task) => setOpen((all) => all.map((x) => (x.id === t.id ? { ...x, status: "done", completed_at: "2026-11-03T10:00:00Z" } : x)));
      const el = render(() => <TaskView view="list" tasks={open()} today="2026-11-03" onToggle={tick} />).container;
      const rows = () => el.querySelectorAll(".vcard:not(.done)").length;
      expect(rows()).toBe(200);
      near = true;
      el.querySelector<HTMLButtonElement>(".vcard .check-btn")!.click();
      expect(rows()).toBe(200);
      fire();
      expect(rows()).toBeGreaterThan(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("loads the next page by itself when the button nears the screen", () => {
    // jsdom has no IntersectionObserver; this one reports the button as
    // near the screen once it is observed.
    let fire = () => {};
    vi.stubGlobal("IntersectionObserver", class {
      constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() { fire = () => this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    });
    try {
      const open = Array.from({ length: 250 }, (_, i): Task => ({ id: `o${i}`, title: `Open ${i}`, status: "inbox", priority: 0, board_column: 0, tags: [], due_on: OVERDUE }));
      const el = render(() => <TaskView view="list" tasks={open} today="2026-11-03" />).container;
      expect(el.querySelectorAll(".vcard").length).toBe(200);
      fire();
      expect(el.querySelectorAll(".vcard").length).toBe(250);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

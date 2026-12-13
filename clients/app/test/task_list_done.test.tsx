// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { TaskView } from "../src/views/task_views";
import type { Task } from "../src/types";

afterEach(cleanup);

const done = (n: number): Task => ({
  id: `t${n}`, title: `Done ${n}`, status: "done", priority: 0, board_column: 3, tags: [],
  completed_at: `2026-10-${String(31 - n).padStart(2, "0")}T10:00:00Z`
});

describe("list view Done group", () => {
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
});

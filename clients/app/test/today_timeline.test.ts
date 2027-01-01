import { describe, it, expect } from "vitest";
import { buildTimeline, dayRows, endOfWeek, focusMinutes, nextQuestion,questions, startIn, tookTasks, tooLateForLater, type TimelineInput } from "../src/today_timeline";
import { blockMinutes } from "../src/store";
import type { CalendarEvent, Task } from "../src/types";

const at = (h: number, m = 0) => new Date(2026, 10, 3, h, m).getTime();
const iso = (h: number, m = 0) => new Date(at(h, m)).toISOString();
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id, status: "planned", parent_id: null, project_id: null, tags: [], ...extra } as Task);
const event = (id: string, h: number, end: number, endMinute = 0): CalendarEvent => ({ id, title: id, starts_at: iso(h), ends_at: iso(end, endMinute), all_day: false } as CalendarEvent);

function timeline(input: Partial<TimelineInput>) {
  return buildTimeline({
    now: at(9), workStart: at(9), workEnd: at(17), events: [], scheduled: [], doneToday: [], unscheduled: [],
    skipped: new Set(), defaultMinutes: 30, ...input
  });
}
const shape = (t: ReturnType<typeof timeline>) => t.rows.map((r) =>
  r.kind === "gap" ? `gap ${new Date(r.at).getHours()}:${String(new Date(r.at).getMinutes()).padStart(2, "0")} ${r.minutes} [${r.tasks.map((x) => x.id)}]`
    : r.kind === "event" ? `event ${r.event.id}` : `${r.kind} ${r.task.id}`);

describe("today timeline", () => {
  it("shows free time between fixed things inside the work window", () => {
    const t = timeline({
      events: [event("standup", 10, 10, 30), event("lunch", 12, 13)],
      scheduled: [task("review", { scheduled_at: iso(14), duration_minutes: 60 })]
    });
    expect(shape(t)).toEqual([
      "gap 9:00 60 []", "event standup", "gap 10:30 90 []", "event lunch", "gap 13:00 60 []", "task review", "gap 15:00 120 []"
    ]);
  });

  it("leaves out free time shorter than 15 minutes and past the work end, and keeps every task then without a time", () => {
    expect(shape(timeline({ now: at(16, 50), events: [event("late", 18, 19)] }))).toEqual(["event late"]);
    const t = timeline({ now: at(18), unscheduled: [task("a"), task("b")] });
    expect(shape(t)).toEqual([]);
    expect(t.left.map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("makes the running scheduled task Now, else the newest missed one", () => {
    const missed = task("missed", { scheduled_at: iso(8) });
    const running = task("running", { scheduled_at: iso(9), duration_minutes: 60 });
    const nowRow = (input: Partial<TimelineInput>) => shape(timeline({ now: at(9, 30), ...input })).filter((r) => r.startsWith("now"));
    expect(nowRow({ scheduled: [missed, running] })).toEqual(["now running"]);
    expect(nowRow({ scheduled: [missed] })).toEqual(["now missed"]);
    expect(nowRow({ scheduled: [missed, running], skipped: new Set(["running"]) })).toEqual(["now missed"]);
  });

  // After days away a task without a day led, and a missed call was only "Overdue".
  it("leads with the newest task missed on an earlier day before a task with no day, not before one due today", () => {
    const missed = (id: string, days: number) => task(id, { scheduled_at: new Date(2026, 10, 3 - days, 15).toISOString(), due_on: "2026-10-01", duration_minutes: 480 });
    const late = [missed("old", 90), missed("newest", 2), missed("older", 5), task("untimed", { due_on: "2026-11-02", priority: 3 })];
    const leads = (input: Partial<TimelineInput>) => timeline({ now: at(10), late, ...input }).rows.find((r) => r.kind === "now")?.task.id;
    expect(leads({ unscheduled: [task("someday")] })).toBe("newest");
    expect(leads({ unscheduled: [task("someday"), task("today", { due_on: "2026-11-03" })] })).toBe("today");
    expect(leads({ unscheduled: [task("someday")], skipped: new Set(["newest", "older", "old"]) })).toBe("someday");
    expect(leads({ events: [event("call", 9, 11)] })).toBeUndefined();
    expect(leads({ now: at(18) })).toBeUndefined();
  });

  it("draws a scheduled task with an end time and no length for as long as the calendar does", () => {
    const late = task("late", { scheduled_at: iso(23, 30), scheduled_end: new Date(2026, 10, 4, 0, 30).toISOString() });
    const row = timeline({ now: at(23, 54), scheduled: [late] }).rows.find((r) => r.kind === "now");
    expect(row).toMatchObject({ task: { id: "late" }, minutes: 60 });
    expect(blockMinutes(late)).toBe(60);
    expect(focusMinutes(late, at(23, 54), new Date(2026, 10, 4).getTime(), 30)).toBe(36);
  });

  it("lists in each stretch every unscheduled task that fits it, most urgent first", () => {
    const t = timeline({
      events: [event("call", 10, 11)],
      unscheduled: [
        task("long", { duration_minutes: 120 }),
        task("old", { created_at: "2026-01-01T00:00:00Z", duration_minutes: 20 }),
        task("due", { due_on: "2026-11-03", duration_minutes: 20 }),
        task("high", { priority: 3, duration_minutes: 20 }),
        task("spare", { duration_minutes: 20 })
      ]
    });
    // "due" takes the Now row and its 20 minutes.
    expect(shape(t)).toEqual(["now due", "gap 9:20 40 [high,old,spare]", "event call", "gap 11:00 360 [high,old,long,spare]"]);
    expect(t.left).toEqual([]);
  });

  it("returns the tasks that fit no free time", () => {
    const t = timeline({ workEnd: at(10), unscheduled: [task("a", { duration_minutes: 10 }), task("b", { duration_minutes: 10 }), task("huge", { duration_minutes: 600 })] });
    expect(shape(t)).toEqual(["now a", "gap 9:10 50 [b]"]);
    expect(t.left.map((x) => x.id)).toEqual(["huge"]);
  });

  it("starts at the next five-minute mark in a stretch that has begun, for what still fits then, and at the start of a later one", () => {
    const t = timeline({
      now: at(9, 12) + 20_000, events: [event("call", 10, 11)], skipped: new Set(["exact", "short"]),
      unscheduled: [task("exact", { duration_minutes: 47 }), task("short", { duration_minutes: 45 })]
    });
    expect(shape(t)).toEqual(["gap 9:12 48 [short]", "event call", "gap 11:00 360 [exact,short]"]);
    expect(t.rows.map((r) => r.kind === "gap" && startIn(r, at(9, 12) + 20_000))).toEqual([at(9, 15), false, at(11)]);
  });

  it("puts a picked unscheduled task in the Now row, even over a running scheduled one", () => {
    expect(shape(timeline({ unscheduled: [task("a"), task("b")], picked: "b" }))[0]).toBe("now b");
    const running = task("running", { scheduled_at: iso(9), duration_minutes: 60 });
    expect(shape(timeline({ now: at(9, 10), scheduled: [running], unscheduled: [task("b")], picked: "b" }))).toEqual(["task running", "now b", "gap 10:00 420 []"]);
  });

  it("keeps a task moved out of the Now row in the free time", () => {
    const t = timeline({ unscheduled: [task("a"), task("b")], skipped: new Set(["a"]) });
    expect(shape(t)).toEqual(["now b", "gap 9:30 450 [a]"]);
  });

  it("orders finished tasks by when they were done", () => {
    const t = timeline({ now: at(17, 30), doneToday: [task("late", { status: "done", completed_at: iso(15) }), task("early", { status: "done", completed_at: iso(9) })] });
    expect(shape(t)).toEqual(["done early", "done late"]);
  });

  it("doesn't suggest a second task with the Now task's title, and keeps it without a time", () => {
    const t = timeline({ unscheduled: [task("a", { title: "Merge the widgets branch" }), task("b", { title: "merge the widgets branch " }), task("c")] });
    expect(shape(t)).toEqual(["now a", "gap 9:30 450 [c]"]);
    expect(t.left.map((x) => x.id)).toEqual(["b"]);
  });

  describe("near midnight", () => {
    const midnight = new Date(2026, 10, 4).getTime();
    const late = { now: at(23, 54), workStart: null, workEnd: null, dayEnd: midnight };
    const nowRow = (t: ReturnType<typeof timeline>) => t.rows.find((r) => r.kind === "now");

    it("ends a picked task's Now block at midnight", () => {
      for (const now of [at(23, 54), at(23, 54) + 30_000]) {
        const row = nowRow(timeline({ ...late, now, unscheduled: [task("a")], picked: "a" }));
        expect(row && row.at + (row as { minutes: number }).minutes * 60_000).toBe(midnight);
      }
    });

    it("only puts a task in the Now row by itself when it fits before midnight", () => {
      expect(nowRow(timeline({ ...late, unscheduled: [task("a")] }))).toBeUndefined();
      expect(nowRow(timeline({ ...late, now: at(23, 20), unscheduled: [task("a")] }))?.task.id).toBe("a");
    });

    it("stops free time at midnight when the work day runs to it", () => {
      expect(shape(timeline({ now: at(23), workStart: at(9), workEnd: midnight + 60 * 60_000, dayEnd: midnight }))).toEqual(["gap 23:00 60 []"]);
    });

    it("offers Later today only while at least 15 minutes are left, and has no limit once the date is stale", () => {
      expect(tooLateForLater(at(23, 45), midnight)).toBe(false);
      expect(tooLateForLater(at(23, 46), midnight)).toBe(true);
      expect(tooLateForLater(midnight + 60_000, midnight)).toBe(false);
    });
  });
});

describe("today question", () => {
  const now = Date.parse("2026-11-03T12:00:00Z");

  it("asks only about tasks without a due date untouched for four weeks", () => {
    const recent = task("recent", { created_at: "2026-10-20T00:00:00Z" });
    const dated = task("dated", { created_at: "2026-01-01T00:00:00Z", due_on: "2026-12-20" });
    const touched = task("touched", { created_at: "2026-01-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" });
    expect(nextQuestion([recent, dated, touched], now, new Set())).toBeNull();
  });

  it("pages every overdue task, then the stale one, leaving out answered ones", () => {
    const stale = task("stale", { created_at: "2026-09-01T00:00:00Z" });
    const ids = (dismissed: string[]) => questions([task("a"), task("b")], [stale], now, new Set(dismissed)).map((q) => q.task.id);
    expect(ids([])).toEqual(["a", "b", "stale"]);
    expect(ids(["a", "stale"])).toEqual(["b"]);
  });

  it("asks the time taken of today's finished tasks with a set length and little focus time, newest first, three a day", () => {
    const dayStart = Date.parse("2026-11-03T00:00:00Z");
    const done = (id: string, hour: number, extra: Partial<Task> = {}) =>
      task(id, { status: "done", completed_at: `2026-11-03T${String(hour).padStart(2, "0")}:00:00Z`, estimated_minutes: 60, ...extra });
    const tasks = [
      done("a", 9), done("b", 10), done("c", 11), done("d", 8),
      done("yesterday", 9, { completed_at: "2026-11-02T20:00:00Z" }),
      done("no-length", 9, { estimated_minutes: null }),
      done("answered", 9, { actual_minutes: 45 }),
      done("focused", 9)
    ];
    const focus = new Map([["focused", 30], ["a", 29]]);
    const ids = (asked: string[]) => tookTasks(tasks, focus, dayStart, asked).map((t) => t.id);
    expect(ids([])).toEqual(["c", "b", "a"]);
    expect(ids(["c", "b"])).toEqual(["a"]);
    expect(ids(["c", "b", "a"])).toEqual([]);
    expect(questions([task("late")], [], now, new Set(), tookTasks(tasks, focus, dayStart, [])).map((q) => `${q.kind} ${q.task.id}`))
      .toEqual(["overdue late", "took c", "took b", "took a"]);
  });
});

describe("past day", () => {
  it("lists done tasks, events and undone scheduled tasks in time order", () => {
    const rows = dayRows({
      past: true,
      events: [event("standup", 9, 10)],
      scheduled: [task("bank", { scheduled_at: iso(15) }), task("venue", { scheduled_at: iso(14), status: "done" })],
      doneThatDay: [task("gym", { completed_at: iso(8) })]
    });
    expect(rows.map((r) => `${r.kind} ${r.kind === "event" ? r.event.id : r.task.id}`)).toEqual(["done gym", "event standup", "done venue", "missed bank"]);
  });
});

describe("end of week", () => {
  it("is the coming Friday on a weekday and today at the weekend", () => {
    expect(endOfWeek("2026-11-03")).toBe("2026-11-06");
    expect(endOfWeek("2026-11-06")).toBe("2026-11-06");
    expect(endOfWeek("2026-11-07")).toBe("2026-11-07");
  });
});

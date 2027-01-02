import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { composerReadings, eventAttrs, readTasks, taskAttrs, tasksFor } from "../src/composer_readings";
import { parseLine, readingsOf, workflowsNamed } from "../src/quick_parse";
import { occurrencesIn } from "../src/recurrence";
import type { Store } from "../src/store";
import type { CalendarEvent } from "../src/types";
import { wasmReady } from "../src/wasm";
import { dateOrder } from "../src/date_phrases";

// The rules are tested in crates/aquamarine-core/src/dates/intent.rs, and
// the server's /parse in routes/captures.rs, with these cases. This checks
// that the WebAssembly build the device reads lines with gives the same
// readings.
const table = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/src/dates/intent_cases.json"), "utf8"));

type Case = { text: string; today?: string; order?: string; readings: unknown[] };

describe("intent readings on the device", () => {
  it.each(table.cases as Case[])("$text $order", async (c) => {
    await wasmReady;
    const got = readingsOf(c.text, { today: c.today ?? table.today, order: dateOrder(c.order), projects: table.projects });
    expect(got).toEqual(c.readings);
  });
});

// Shared with crates/aquamarine-core/src/dates/run_line.rs.
const runs: { names: string[]; cases: { text: string; command: boolean; more: boolean; found: string[] }[] }[] = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/src/dates/run_line_cases.json"), "utf8"));

describe("lines that name a workflow, on the device", () => {
  it.each(runs)("with $names", async ({ names, cases }) => {
    await wasmReady;
    const got = cases.map(({ text }) => { const r = workflowsNamed(text, names); return { text, ...r, found: r.found.map((at) => names[at]) }; });
    expect(got).toEqual(cases);
  });
});

describe("the Event chip", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["dinner with sam", "Event Today", "today", "2026-11-03T00:00:00.000Z"],
    ["dinner with sam the other night 7pm", "Event Today", "today", "2026-11-03T00:00:00.000Z"],
    ["dinner with sam friday 7pm", "Event Fri 6 19:00 – 20:00", "Fri 6 19:00 – 20:00", "2026-11-06T19:00:00.000Z"],
    ["gym every friday 5pm", "Event Fri 6 17:00 – 18:00", "Fri 6 17:00 – 18:00, Weekly on Fri", "2026-11-06T17:00:00.000Z"],
    ["standup mon-fri 5pm until 20 nov", "Event Today 17:00 – 18:00", "today 17:00 – 18:00, Every weekday until Fri 20 Nov", "2026-11-03T17:00:00.000Z"],
    ["conference mon-fri", "Event Mon 9", "Mon 9", "2026-11-09T00:00:00.000Z"]
  ])("names the day and repeat %j is saved with", async (text, chip, line, starts_at) => {
    await wasmReady;
    const store = {
      timezone: "UTC", pref: () => undefined, projects: new Map(), members: [], today: { date: "2026-11-03" },
      memberName: () => null, clock: (iso: string) => iso.slice(11, 16)
    } as unknown as Store;
    const read = composerReadings(store, text, { ai: false, day: null });
    const event = read.list.find((r) => r.id === "event")!;
    expect([event.label, event.preview!.parts.join(", "), eventAttrs(store, read.events[0]).starts_at]).toEqual([chip, line, starts_at]);
  });
});

// The rules are in
// `a_line_is_several_tasks_only_when_each_part_has_a_day_of_its_own`
// (intent.rs); this checks the preview, that an "@name" goes to its part, and
// the choice of one task instead.
describe("several deadlines in one line", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const members = [{ user_id: "u1", name: "Ada" }, { user_id: "u2", name: "Ben Okafor" }];
  const store = {
    timezone: "UTC", pref: () => undefined, projects: new Map(), members, today: { date: "2026-11-03" },
    memberName: (id: string | null) => members.find((m) => m.user_id === id)?.name ?? null, clock: (iso: string) => iso.slice(11, 16)
  } as unknown as Store;

  it.each([
    ["essay on tides due next friday, stats quiz 12 jan, library books back by monday", ["essay on tides, Fri 6", "stats quiz, Tue 12 Jan 2027", "library books back, Mon 9"], [null, null, null]],
    ["essay friday, quiz monday @ben", ["essay, Fri 6", "quiz, Mon 9, For Ben Okafor"], [null, "u2"]],
    ["essay friday @ada, @ben call the plumber monday", ["essay, Fri 6, For Ada", "call the plumber, Mon 9, For Ben Okafor"], ["u1", "u2"]],
    ["essay friday  @ben and quiz monday", ["essay, Fri 6, For Ben Okafor", "quiz, Mon 9"], ["u2", null]],
    ["essay friday @ada, then quiz monday @ben", ["essay, Fri 6, For Ada", "quiz, Mon 9, For Ben Okafor"], ["u1", "u2"]],
    ["CS220: essay friday @ada, quiz monday @ben, lab 12 jan", ["CS220: essay, Fri 6, For Ada", "CS220: quiz, Mon 9, For Ben Okafor", "CS220: lab, Tue 12 Jan 2027"], ["u1", "u2", null]],
    ["call mum friday @ada, dad monday @ben", ["call mum, Fri 6, For Ada", "call dad, Mon 9, For Ben Okafor"], ["u1", "u2"]]
  ])("previews %j", async (text, lines, assignees) => {
    await wasmReady;
    const read = composerReadings(store, text, { ai: false, day: null });
    expect(read.list.find((r) => r.id === "task")!.preview).toEqual({ head: `Adds ${lines.length} tasks`, parts: [], lines });
    expect(read.fallback).toBe("task");
    expect(readTasks(store, read, null).map((t) => t.assignee_id)).toEqual(assignees);
  });

  it("picks several events when each part is one, with the tasks beside them", async () => {
    await wasmReady;
    const read = composerReadings(store, "lunch with priya friday 12:30, physics exam 12 jan", { ai: true, day: null });
    expect(read.list.slice(0, 3).map((r) => r.label)).toEqual(["2 tasks", "1 task", "2 events"]);
    expect(read.list[2].preview).toEqual({ head: "Adds 2 events", parts: [], lines: ["lunch with priya, Fri 6 12:30 – 13:30", "physics exam, Tue 12 Jan 2027"] });
    expect(read.fallback).toBe("event");
    expect(composerReadings(store, "essay friday, physics exam 12 jan", { ai: true, day: null }).fallback).toBe("task");
  });

  it.each([
    ["lunch with @ben friday, dinner with @ada saturday", ["lunch with ben", "dinner with ada"], ["lunch with @ben friday", "dinner with @ada saturday"]],
    ["physics exam friday @ben okafor, @ada birthday dinner saturday", ["physics exam ben okafor", "ada birthday dinner"], ["physics exam friday @ben okafor", "@ada birthday dinner saturday"]],
    ["CS220: exam friday, review class with @ben 12 jan", ["CS220: exam", "CS220: review class with ben"], ["CS220: exam friday", "CS220: review class with @ben 12 jan"]],
    ["lunch with @ben friday 1pm", ["lunch with ben"], []],
    ["lunch friday 1pm. ask for @ben", ["lunch"], []]
  ])("keeps the member's name in the events of %s", async (line, titles, parts) => {
    await wasmReady;
    const read = composerReadings(store, line, { ai: true, day: null });
    expect(read.fallback).toBe("event");
    expect(read.events.map((e) => e.title)).toEqual(titles);
    expect(read.eventParts).toEqual(parts);
  });

  // A new event from either line was a second rehearsal, or one named by the
  // whole line.
  it.each([
    ["the choir rehearsal moved to thu 12 nov 5pm", "ask", "event"],
    ["dentist fri 3pm. need milk", "journal", "event"],
    ["lunch with @ben moved to friday 1pm", "ask", "event"],
    ["print stage meeting: need to order the lanyards by wednesday. Tomas said he will book the van. maybe we could repaint the sign one day, not sure", "journal", "task"],
    ["dentist tuesday 9am. Need to fast for 12 hours before", "event", "event"],
    ["lunch with Sam friday 1pm. We need to talk about the trip", "event", "event"],
    ["drinks friday 6pm. We'll go to the pub after", "event", "event"],
    ["haircut saturday 2pm. Tina is doing it this time.", "event", "event"],
    ["call mum friday. I need to tell her about the baby", "task", "task"],
    ["pick up parcel tomorrow. I will need ID", "task", "task"],
    ["- [ ] choir rehearsal moved to thu 5pm", "task", "task"]
  ])("picks %j as %s with the AI on, and as %s without", async (line, on, off) => {
    await wasmReady;
    const read = (ai: boolean) => composerReadings(store, line, { ai, day: null });
    expect([read(true).fallback, read(false).fallback]).toEqual([on, off]);
    expect(read(true).list.map((r) => r.id)).toEqual(["task", "event", "journal", "ask"]);
  });

  it("offers one task beside several, and only then", async () => {
    await wasmReady;
    const chips = (text: string) => composerReadings(store, text, { ai: false, day: null }).list.map((r) => r.label);
    const read = composerReadings(store, "essay friday, quiz monday @ben", { ai: false, day: null });
    expect(read.list.slice(0, 2).map((r) => r.label)).toEqual(["2 tasks", "1 task"]);
    expect(read.list[1].preview).toEqual({ head: "Adds a task: essay, quiz monday", parts: ["Fri 6", "For Ben Okafor"] });
    expect(readTasks(store, tasksFor(read, "whole")!, null).map((t) => [t.title, t.assignee_id])).toEqual([["essay, quiz monday", "u2"]]);
    for (const text of ["essay friday", "- [ ] essay friday, quiz monday", "- [ ] essay friday\n- [ ] quiz monday"]) expect(chips(text)).not.toContain("1 task");
  });

  it("previews an indented box under its task, and one beside an indented first line beside it", async () => {
    await wasmReady;
    const lines = (text: string) => {
      const read = composerReadings(store, text, { ai: false, day: null });
      return [read.fallback, read.list[0].label, read.list[0].preview];
    };
    const preview = (...lines: string[]) => ["task", `${lines.length} tasks`, { head: `Adds ${lines.length} tasks`, parts: [], lines }];
    expect(lines("- [ ] pack the craft box friday\r\n\t- [ ] glue sticks\r\n\t\t- [ ] 2. safety scissors\r\n- [ ] milk")).toEqual(preview("pack the craft box, Fri 6", "\u2003glue sticks", "\u2003safety scissors", "milk"));
    expect(lines("  - [ ] glue sticks\n  - [ ] glue sticks\n    - [ ] lid")).toEqual(preview("glue sticks", "glue sticks", "\u2003lid"));
  });

  it("keeps a line whole when one part names two members", async () => {
    await wasmReady;
    const read = composerReadings(store, "essay friday, quiz monday @ben @ada", { ai: false, day: null });
    expect(readTasks(store, read, null).map((t) => t.assignee_id)).toEqual(["u2"]);
  });
});

// The rules are in `a_line_that_names_no_day_is_on_the_day_of_its_page`
// (intent.rs); this checks that the chips, the preview and what is saved
// agree. Written on Tuesday 3 November in Sydney, where UTC is still Monday.
describe("a line typed on another day's page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-02T13:30:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const store = {
    timezone: "Australia/Sydney", pref: () => undefined, projects: new Map(), members: [], today: { date: "2026-11-03" },
    memberName: () => null, clock: (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit" })
  } as unknown as Store;

  it.each([
    ["dinner at 24:00", "2026-11-04", "Task Thu 5 00:00", "Event Thu 5 00:00 – 01:00", "2026-11-05", "2026-11-04T13:00:00.000Z"],
    ["gym every friday 5pm", "2026-11-10", "Task Fri 6 17:00", "Event Fri 6 17:00 – 18:00", "2026-11-06", "2026-11-06T06:00:00.000Z"],
    ["gym every weekday 9am", "2026-11-02", "Task Today 09:00", "Event Today 09:00 – 10:00", "2026-11-03", "2026-11-02T22:00:00.000Z"],
    ["gym every weekday 9am", "2026-11-07", "Task Today 09:00", "Event Today 09:00 – 10:00", "2026-11-03", "2026-11-02T22:00:00.000Z"],
    ["watch tonight's game 5pm", "2026-11-04", "Task Tomorrow 17:00", "Event Tomorrow 17:00 – 18:00", "2026-11-04", "2026-11-04T06:00:00.000Z"],
    ["dinner at 5pm", "2026-11-04", "Task Tomorrow 17:00", "Event Tomorrow 17:00 – 18:00", "2026-11-04", "2026-11-04T06:00:00.000Z"],
    ["gym every tuesday 5pm", "2026-11-10", "Task Today 17:00", "Event Today 17:00 – 18:00", "2026-11-03", "2026-11-03T06:00:00.000Z"],
    ["gym friday at 24:00", "2026-11-04", "Task Sat 7 00:00", "Event Sat 7 00:00 – 01:00", "2026-11-07", "2026-11-06T13:00:00.000Z"],
    ["gym every friday at 24:00", "2026-11-04", "Task Sat 7 00:00", "Event Sat 7 00:00 – 01:00", "2026-11-07", "2026-11-06T13:00:00.000Z"],
    ["dinner at 5pm", "2026-11-02", "Task Yesterday 17:00", "Event Yesterday 17:00 – 18:00", "2026-11-02", "2026-11-02T06:00:00.000Z"],
    ["dinner today at 5pm", "2026-11-04", "Task Today 17:00", "Event Today 17:00 – 18:00", "2026-11-03", "2026-11-03T06:00:00.000Z"],
    ["dinner tonight at 5pm", "2026-11-04", "Task Today 17:00", "Event Today 17:00 – 18:00", "2026-11-03", "2026-11-03T06:00:00.000Z"]
  ])("puts %j on %s's page on the day its chips name", async (text, day, taskChip, eventChip, due_on, at) => {
    await wasmReady;
    const read = composerReadings(store, text, { ai: false, day });
    const chip = (id: string) => read.list.find((r) => r.id === id)!;
    expect([chip("task").label, chip("event").label]).toEqual([taskChip, eventChip]);
    expect(chip("task").preview!.parts[0].toLowerCase()).toBe(taskChip.slice("Task ".length).toLowerCase());
    const [task] = readTasks(store, read, day);
    expect(taskAttrs(task)).toMatchObject({ due_on, scheduled_at: at });
    expect(eventAttrs(store, read.events[0])).toMatchObject({ starts_at: at, all_day: false });
  });

  it.each([
    ["dinner with sam 7pm", "2026-11-02", "journal"],
    ["gym at 5pm", "2026-11-02", "journal"],
    ["gym at 5pm", "2026-11-04", "task"],
    ["gym tomorrow at 5pm", "2026-11-02", "task"],
    ["- [ ] milk", "2026-11-02", "task"]
  ])("picks for %j on %s's page, with Task still offered", async (text, day, picked) => {
    await wasmReady;
    const read = composerReadings(store, text, { ai: false, day });
    expect(read.fallback).toBe(picked);
    expect(read.list.map((r) => r.id)).toContain("task");
  });
});

// Typed at 15:00 on Tuesday 3 November in Sydney.
describe("something that repeats at a time that has gone by today", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["gym every tuesday 7am", "Tue 10 Nov 07:00", "2026-11-09T20:00:00.000Z"],
    ["gym every tuesday 3pm", "Tue 10 Nov 15:00", "2026-11-10T04:00:00.000Z"],
    ["gym every tuesday 5pm", "Today 17:00", "2026-11-03T06:00:00.000Z"],
    ["gym every weekday 7am", "Tomorrow 07:00", "2026-11-03T20:00:00.000Z"],
    ["gym every day 7am", "Tomorrow 07:00", "2026-11-03T20:00:00.000Z"],
    ["gym 7am", "Today 07:00", "2026-11-02T20:00:00.000Z"]
  ])("%j starts %s", async (text, when, at) => {
    await wasmReady;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T04:00:00Z"));
    const store = {
      timezone: "Australia/Sydney", pref: () => undefined, projects: new Map(), members: [], today: { date: "2026-11-03" },
      memberName: () => null, clock: (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit" })
    } as unknown as Store;
    const read = composerReadings(store, text, { ai: false, day: null });
    const label = (id: string) => read.list.find((r) => r.id === id)!.label;
    expect(label("task")).toBe(`Task ${when}`);
    expect(label("event")).toMatch(`Event ${when} – `);
    expect(taskAttrs(readTasks(store, read, null)[0])).toMatchObject({ scheduled_at: at });
    expect(eventAttrs(store, read.events[0]).starts_at).toBe(at);
  });
});

// Sydney's clocks go back at 03:00 on Sunday 5 April 2026, and forward at
// 02:00 on Sunday 4 October 2026. A series takes its clock times from its
// first meeting, so a wrong first one is wrong every week.
describe("an event that repeats across a clock change", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["yoga every sunday 2:30am", "2026-04-02", "Event Sun 5 02:30 – 03:30", "2026-04-04T15:30:00.000Z"],
    ["yoga every sunday 2:30am", "2026-10-01", "Event Sun 11 Oct 02:30 – 03:30", "2026-10-10T15:30:00.000Z"],
    ["yoga every sunday 1:30am", "2026-10-01", "Event Sun 11 Oct 01:30 – 02:30", "2026-10-10T14:30:00.000Z"],
    ["yoga every day 2:30am", "2026-10-04", "Event Tomorrow 02:30 – 03:30", "2026-10-04T15:30:00.000Z"]
  ])("%j typed on %s starts on a day that has its times", async (text, today, chip, starts_at) => {
    await wasmReady;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${today}T02:00:00Z`));
    const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit" });
    const store = {
      timezone: "Australia/Sydney", pref: () => undefined, projects: new Map(), members: [], today: { date: today },
      memberName: () => null, clock: time
    } as unknown as Store;
    const read = composerReadings(store, text, { ai: false, day: null });
    expect(read.list.find((r) => r.id === "event")!.label).toBe(chip);
    const saved = eventAttrs(store, read.events[0]) as CalendarEvent;
    expect(saved.starts_at).toBe(starts_at);
    const later = occurrencesIn(saved, "2026-11-08", "2026-11-08").filter((o) => o.starts_at.startsWith("2026-11-07"));
    expect(later.map((o) => `${time(o.starts_at)} – ${time(o.ends_at)}`)).toEqual([chip.slice(-13)]);
  });
});

// The server's test of the same line: a_parse_answers_in_the_workspace_zone_with_project_ids.
describe("parseLine", () => {
  afterEach(() => vi.useRealTimers());

  it("answers as /parse does: in the workspace's zone, its date order and project ids", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T01:00:00Z"));
    const prefs: Record<string, string> = { timezone: "Australia/Sydney", date_format: "dmy" };
    const store = {
      timezone: prefs.timezone,
      pref: (key: string) => prefs[key],
      projects: new Map([["p-1", { id: "p-1", name: "Work", keyword: "work", other_names: ["Day Job"] }], ["p-2", { id: "p-2", name: "Old", keyword: "old", archived_at: "2026-01-01" }]]),
      assignable: [{ user_id: "u-1", name: "Ann Lee" }, { user_id: "u-2", name: "Sam Ng" }]
    } as unknown as Store;
    const task = await parseLine(store, "Call Bob 4/12 at 5pm @work @ann");
    // 5pm in Sydney in December is 6am UTC.
    expect(task).toMatchObject({ title: "Call Bob", due_on: "2026-12-04", scheduled_at: "2026-12-04T06:00:00.000Z", project_id: "p-1", assignee_id: "u-1" });
    expect((await parseLine(store, "Fix it #old")).project_id).toBeNull();
    expect((await parseLine(store, "Fix it #day-job")).project_id).toBe("p-1");
    const event = await parseLine(store, "CS101 every mon and wed 10-11:30am", "event");
    expect(event).toMatchObject({ title: "CS101", duration_minutes: 90, repeat: "FREQ=WEEKLY;BYDAY=MO,WE", recurrence: null });
    expect(event).not.toHaveProperty("assignee_id");
  });
});

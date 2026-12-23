import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { composerReadings, eventAttrs, readTasks, taskAttrs } from "../src/composer_readings";
import { parseLine, readingsOf, workflowsNamed } from "../src/quick_parse";
import type { Store } from "../src/store";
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
    ["dinner with sam", "Event · Today", "today", "2026-11-03T00:00:00.000Z"],
    ["dinner with sam the other night 7pm", "Event · Today", "today", "2026-11-03T00:00:00.000Z"],
    ["dinner with sam friday 7pm", "Event · Fri 6 19:00–20:00", "Fri 6 19:00–20:00", "2026-11-06T19:00:00.000Z"],
    ["gym every friday 5pm", "Event · Fri 6 17:00–18:00", "Fri 6 17:00–18:00", "2026-11-06T17:00:00.000Z"]
  ])("names the day %j is saved on", async (text, chip, line, starts_at) => {
    await wasmReady;
    const store = {
      timezone: "UTC", pref: () => undefined, projects: new Map(), members: [], today: { date: "2026-11-03" },
      memberName: () => null, clock: (iso: string) => iso.slice(11, 16)
    } as unknown as Store;
    const read = composerReadings(store, text, { ai: false, day: null });
    const event = read.list.find((r) => r.id === "event")!;
    expect([event.label, event.preview!.parts[0], eventAttrs(store, read.event!).starts_at]).toEqual([chip, line, starts_at]);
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
    ["dinner at 24:00", "2026-11-04", "Task · Thu 5 00:00", "Event · Thu 5 00:00–01:00", "2026-11-05", "2026-11-04T13:00:00.000Z"],
    ["gym every friday 5pm", "2026-11-10", "Task · Fri 6 17:00", "Event · Fri 6 17:00–18:00", "2026-11-06", "2026-11-06T06:00:00.000Z"],
    ["gym every weekday 9am", "2026-11-02", "Task · Today 09:00", "Event · Today 09:00–10:00", "2026-11-03", "2026-11-02T22:00:00.000Z"],
    ["gym every weekday 9am", "2026-11-07", "Task · Today 09:00", "Event · Today 09:00–10:00", "2026-11-03", "2026-11-02T22:00:00.000Z"],
    ["watch tonight's game 5pm", "2026-11-04", "Task · Tomorrow 17:00", "Event · Tomorrow 17:00–18:00", "2026-11-04", "2026-11-04T06:00:00.000Z"],
    ["dinner at 5pm", "2026-11-04", "Task · Tomorrow 17:00", "Event · Tomorrow 17:00–18:00", "2026-11-04", "2026-11-04T06:00:00.000Z"],
    ["dinner at 5pm", "2026-11-02", "Task · Yesterday 17:00", "Event · Yesterday 17:00–18:00", "2026-11-02", "2026-11-02T06:00:00.000Z"],
    ["dinner today at 5pm", "2026-11-04", "Task · Today 17:00", "Event · Today 17:00–18:00", "2026-11-03", "2026-11-03T06:00:00.000Z"],
    ["dinner tonight at 5pm", "2026-11-04", "Task · Today 17:00", "Event · Today 17:00–18:00", "2026-11-03", "2026-11-03T06:00:00.000Z"]
  ])("puts %j on %s's page on the day its chips name", async (text, day, taskChip, eventChip, due_on, at) => {
    await wasmReady;
    const read = composerReadings(store, text, { ai: false, day });
    const chip = (id: string) => read.list.find((r) => r.id === id)!;
    expect([chip("task").label, chip("event").label]).toEqual([taskChip, eventChip]);
    expect(chip("task").preview!.parts[0].toLowerCase()).toBe(taskChip.slice("Task · ".length).toLowerCase());
    const [task] = readTasks(store, read, day);
    expect(taskAttrs(task)).toMatchObject({ due_on, scheduled_at: at });
    expect(eventAttrs(store, read.event!)).toMatchObject({ starts_at: at, all_day: false });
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
      projects: new Map([["p-1", { id: "p-1", name: "Work", keyword: "work" }], ["p-2", { id: "p-2", name: "Old", keyword: "old", archived_at: "2026-01-01" }]]),
      assignable: [{ user_id: "u-1", name: "Ann Lee" }, { user_id: "u-2", name: "Sam Ng" }]
    } as unknown as Store;
    const task = await parseLine(store, "Call Bob 4/12 at 5pm @work @ann");
    // 5pm in Sydney in December is 6am UTC.
    expect(task).toMatchObject({ title: "Call Bob", due_on: "2026-12-04", scheduled_at: "2026-12-04T06:00:00.000Z", project_id: "p-1", assignee_id: "u-1" });
    expect((await parseLine(store, "Fix it #old")).project_id).toBeNull();
    const event = await parseLine(store, "CS101 every mon and wed 10-11:30am", "event");
    expect(event).toMatchObject({ title: "CS101", duration_minutes: 90, repeat: "FREQ=WEEKLY;BYDAY=MO,WE", recurrence: null });
    expect(event).not.toHaveProperty("assignee_id");
  });
});

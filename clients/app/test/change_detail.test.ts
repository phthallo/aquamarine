// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { summaryText } from "../src/ai_session";
import { changeDetail } from "../src/change_detail";
import { setDateFormat, setWorkspaceClock } from "../src/format";
import { wasmReady } from "../src/wasm";
import type { AiAction } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const BLOCKER = "11111111-2222-4333-8444-555555555555";
const action = (tool: string, args: Record<string, unknown>, more: Partial<AiAction> = {}): AiAction => ({
  id: "a1", tool, summary: "", arguments: args, status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: "2026-11-03T01:00:00Z", ...more
});

let store: Store;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T20:00:00Z") });
  await wasmReady;
  const server = fakeServer({
    today: "2026-11-03",
    preferences: { timezone: "UTC" },
    projects: [{ id: "pr1", name: "Open day" }],
    tasks: [
      { id: "t1", title: "Book the hall", status: "inbox", position: 1, tags: [], due_on: "2026-11-04", priority: 0, blocked_by: [] },
      { id: "t2", title: "Ask for a quote", status: "inbox", position: 2, tags: [], record_refs: ["people:p1"] }
    ],
    pages: [{ id: "n1", title: "Hall hire", tags: [] }],
    events: [
      { id: "e1", title: "Committee", starts_at: "2026-11-03T02:00:00Z", ends_at: "2026-11-03T03:00:00Z", all_day: false, location: "Room 1" },
      { id: "e3", title: "Camp", starts_at: "2026-11-03T05:00:00Z", ends_at: "2026-11-05T05:00:00Z", all_day: true, timezone: "America/New_York" },
      { id: "e2", title: "Stand-up", starts_at: "2026-11-03T04:00:00Z", ends_at: "2026-11-03T05:00:00Z", all_day: false, recurrence: "FREQ=WEEKLY" }
    ]
  });
  store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  store.ai.actions.set(BLOCKER, action("tasks_create", { title: "Print posters" }, { id: BLOCKER, summary: "Add task “Print posters”" }));
});
afterAll(() => vi.useRealTimers());

describe("what a change's row says after its name", () => {
  it.each<[string, AiAction, string[]]>([
    ["a new event's day and time", action("events_create", { title: "Open day", starts_at: "2026-11-04T10:00:00Z", ends_at: "2026-11-04T12:00:00Z", location: "Hall" }), ["tomorrow, 10:00 – 12:00", "Hall"]],
    ["how a new event repeats", action("events_create", { title: "Drinks", starts_at: "2026-11-04T18:00", ends_at: "2026-11-04T19:00", recurrence: "FREQ=WEEKLY" }), ["tomorrow, 18:00 – 19:00, weekly"]],
    ["an all-day event's day without a time", action("events_create", { title: "Fair", starts_at: "2026-11-04", ends_at: "2026-11-05", all_day: true }), ["tomorrow"]],
    ["everything else that a new event sets", action("events_create", { title: "Drinks", starts_at: "2026-11-04T18:00", ends_at: "2026-11-04T19:00", description: "Bring a mug", meeting_url: "https://meet.example/a", tags: ["club"], excluded_dates: ["2026-11-05", "2026-11-06"], record_refs: ["people:p1", "people:p2"], timezone: "Europe/Paris", attendees: "all" }), ["tomorrow, 18:00 – 19:00", "linked to 2 records, #club, skips Thu 5 and Fri 6, Paris time, with a meeting link, with a description, Attendees all"]],
    ["a new event's time with an offset of hours alone", action("events_create", { title: "Drinks", starts_at: "2026-11-04T18:00-02", ends_at: "2026-11-04T19:00-02" }), ["tomorrow, 20:00 – 21:00"]],
    ["the skipped days that a model sent as text", action("events_create", { title: "Drinks", starts_at: "2026-11-04T18:00", ends_at: "2026-11-04T19:00", excluded_dates: "2026-11-5, 2026-11-06" }), ["tomorrow, 18:00 – 19:00", "skips Thu 5 and Fri 6"]],
    ["the skipped days of a list that holds more than text", action("events_update", { id: "e1", excluded_dates: [{ toString: 1 }, 7, "2026-11-05"] }), ["Skipped dates none → 7 and Thu 5"]],
    ["the value of a record's time that isn't one", action("people_add_gift", { person_id: "p1", given_at: "2026-11-04T25:00" }), ["Given at 2026-11-04T25:00"]],
    ["a new event's day in the timezone it names, where the day has begun", action("events_create", { title: "Swim", starts_at: "2026-11-04T09:00", ends_at: "2026-11-04T10:00", timezone: "Australia/Sydney" }), ["today, 09:00 – 10:00", "Sydney time"]],
    ["both times of a moved event", action("events_update", { id: "e1", starts_at: "2026-11-04T05:00:00Z", ends_at: "2026-11-04T06:00:00Z" }), ["today, 02:00 – 03:00 → tomorrow, 05:00 – 06:00"]],
    ["the length that an event moved by its start alone keeps", action("events_update", { id: "e1", starts_at: "2026-11-04T05:30:00Z" }), ["today, 02:00 – 03:00 → tomorrow, 05:30 – 06:30"]],
    // New York's clocks go forward on 14 March 2027.
    ["the days that an all-day event moved by its start alone keeps", action("events_update", { id: "e3", starts_at: "2027-03-13" }), ["today – tomorrow → Sat 13 Mar 2027 – Sun 14 Mar 2027"]],
    ["the one day of an event made all-day by its start alone", action("events_update", { id: "e1", starts_at: "2026-11-04", all_day: true }), ["today, 02:00 – 03:00 → tomorrow"]],
    ["only the field that changes", action("events_update", { id: "e1", starts_at: "2026-11-03T02:00:00Z", location: "Room 2" }), ["Location Room 1 → Room 2"]],
    ["that an event stops repeating", action("events_update", { id: "e2", recurrence: null }), ["today, 04:00 – 05:00, weekly → today, 04:00 – 05:00"]],
    ["the new end of an event that this device doesn't have", action("events_update", { id: "gone", ends_at: "2026-11-04T15:00:00Z" }), ["End tomorrow 15:00"]],
    ["when a deleted event is", action("events_delete", { id: "e1" }), ["today, 02:00 – 03:00"]],
    ["a new task's time and priority", action("tasks_create", { title: "Call", scheduled_at: "2026-11-04T09:30:00Z", due_on: "2026-11-04", priority: 3, project_id: "pr1" }), ["tomorrow 09:30, High priority", "Open day"]],
    ["a due day that isn't the planned one", action("tasks_create", { title: "Call", scheduled_at: "2026-11-04T09:30:00Z", due_on: "2026-11-05" }), ["tomorrow 09:30, due Thu 5"]],
    ["the blocking tasks by name, one of them not made yet", action("tasks_create", { title: "Call", blocked_by: ["t2", `new:${BLOCKER}`] }), ["blocked by Ask for a quote and Print posters"]],
    ["everything else that a new task sets, also what isn't on this device", action("tasks_create", { title: "Call", priority: 0, tags: ["club"], notes: "Ask about parking", project_id: "gone", page_id: "n1", record_refs: ["people:p1"], source_anchor: "22:20" }), ["a project, linked to Hall hire, linked to 1 record, #club, with notes"]],
    ["the words of a note that a task is suggested from", action("tasks_create", { title: "Call the hall", page_id: "n1", source_text: "The hall hasn't answered." }), ["linked to Hall hire, from “The hall hasn't answered.”"]],
    ["a line suggested for a note, and the words it comes from", action("notes_upsert", { id: "n1", section: "Decisions", entries: ["We take Hall B"], source_text: "OK, Hall B it is." }), ["We take Hall B", "from “OK, Hall B it is.”"]],
    ["each changed field of a task", action("tasks_update", { id: "t1", due_on: "2026-11-05", priority: 2, blocked_by: ["t2"] }), ["Due tomorrow → Thu 5, No priority → Medium priority", "Blocked by none → Ask for a quote"]],
    ["that a task's notes go", action("tasks_update", { id: "t1", notes: "" }), ["Notes removed"]],
    ["that an event's description changes", action("events_update", { id: "e1", description: "Bring a mug" }), ["Description edited"]],
    ["that a task links to another record", action("tasks_update", { id: "t2", record_refs: ["people:p2"] }), ["Links changed"]],
    ["what a saved change set", action("tasks_update", { id: "t1", due_on: "2026-11-04" }, { status: "applied" }), ["Due tomorrow"]],
    ["the day of an extension's record", action("people_add_gift", { person_id: "p1", name: "Tea", given_on: "2026-11-04" }), ["Given on tomorrow"]],
    ["nothing for a change to another server", action("work__add", { date: "2026-11-02" }, { remote: true, server: "Work" }), []]
  ])("is %s", (_, change, lines) => {
    expect(changeDetail(store, change)).toEqual(lines);
  });

  // Whatever zone the device is in, at least one of these is far from it.
  it.each(["Pacific/Auckland", "America/Los_Angeles"])("reads a time without an offset on the workspace's clock, in %s", async (timezone) => {
    const server = fakeServer({ today: "2026-11-03", preferences: { timezone } });
    const there = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await there.refresh();
    expect(changeDetail(there, action("tasks_create", { title: "Call", scheduled_at: "2026-11-04T23:30", due_on: "2026-11-04" }))).toEqual(["tomorrow 23:30"]);
    expect(changeDetail(there, action("tasks_create", { title: "Call", scheduled_at: "2026-11-04T00:30", due_on: "2026-11-05", snoozed_until: "2026-11-04T00:15" }))).toEqual(["tomorrow 00:30, due Thu 5", "snoozed until tomorrow 00:15"]);
    there.stop();
  });
});

it("writes the dates of a merge in the member's formats, also in a sentence from before it had the year", () => {
  setDateFormat("month_day");
  setWorkspaceClock("UTC", "12h");
  const merge = (summary: string) => summaryText(action("tasks_merge", { id: "t1", from: "t2" }, { summary }));
  expect(merge("Merge task “Pay (due Mon 4 Jan)” (at Mon 28 Dec 2026 21:05, repeats weekly) into “Pay” (already done, due Tue 28 Dec 2027). Drops: scheduled time Mon 28 Dec 2026 10:30 pm"))
    .toBe("Merge task “Pay (due Mon 4 Jan)” (at Mon Dec 28 9:05 pm, repeats weekly) into “Pay” (already done, due Tue Dec 28 2027). Drops: scheduled time Mon Dec 28 10:30 pm");
  expect(merge("Merge task “Pay” (due Tue 28 Dec) into “Pay” (no date)")).toBe("Merge task “Pay” (due Tue Dec 28 2027) into “Pay” (no date)");
  setDateFormat("day_month");
  setWorkspaceClock("UTC", "24h");
});

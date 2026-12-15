import { describe, it, expect } from "vitest";
import { convert, TEXT_LIMIT, type Original, type RecordKind } from "../src/convert";
import type { CalendarEvent, Page, Task } from "../src/types";

// Wednesday 9 December 2026, 14:20 in Sydney (UTC+11).
const ctx = {
  now: new Date("2026-12-09T03:20:00Z"),
  zone: "Australia/Sydney",
  label: (ref: string) => ({ "people/r1": "@Anna" } as Record<string, string>)[ref],
  pageTitle: (id: string) => ({ p1: "Visa" } as Record<string, string>)[id]
};

const task = (extra: Partial<Task> = {}, subtasks: Partial<Task>[] = []): Original => ({
  kind: "task",
  task: { id: "t1", title: "Renew visa", status: "inbox", tags: [], ...extra } as Task,
  subtasks: subtasks.map((s, i) => ({ id: `s${i}`, status: "inbox", tags: [], ...s }) as Task)
});
const event = (extra: Partial<CalendarEvent> = {}, occurrence = false): Original => ({
  kind: "event",
  event: { id: "e1", title: "Standup", source: "aquamarine", starts_at: "2026-12-10T22:00:00Z", ends_at: "2026-12-10T23:30:00Z", timezone: "Australia/Sydney", ...extra } as CalendarEvent,
  occurrence
});
const page = (body: string, title = "Trip notes"): Original => ({ kind: "note", page: { id: "n1", title, tags: [], links: [] } as Page, body });

// Each row: what is converted, to what, the fields it is made with, and
// what the toast says didn't carry over.
const rows: [string, Original, RecordKind, Record<string, unknown>, string[]][] = [
  ["task with a time to a timed event, with notes, subtasks, links and a weekday repeat",
    task({ scheduled_at: "2026-12-10T23:00:00Z", duration_minutes: 30, notes: "Bring forms", tags: ["admin"], record_refs: ["people/r1"], location: "Office", recurrence: "weekdays", page_id: "p1" },
      [{ title: "Print", status: "inbox" }, { title: "Sign", status: "done" }]),
    "event",
    { title: "Renew visa", description: "Bring forms\n\n- [ ] Print\n- [x] Sign", tags: ["admin"], record_refs: ["people/r1", "aquamarine/note-p1"], location: "Office",
      all_day: false, starts_at: "2026-12-10T23:00:00.000Z", ends_at: "2026-12-10T23:30:00.000Z", timezone: "Australia/Sydney", recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" },
    []],
  ["task with a time and no length to an hour-long event",
    task({ scheduled_at: "2026-12-10T23:00:00Z" }), "event",
    { starts_at: "2026-12-10T23:00:00.000Z", ends_at: "2026-12-11T00:00:00.000Z", recurrence: undefined }, []],
  ["task with a due date only to an all-day event",
    task({ due_on: "2026-12-12" }), "event",
    { all_day: true, starts_at: "2026-12-11T13:00:00.000Z", ends_at: "2026-12-12T13:00:00.000Z" }, []],
  ["task with no date to the next full hour today",
    task(), "event",
    { all_day: false, starts_at: "2026-12-09T04:00:00.000Z", ends_at: "2026-12-09T05:00:00.000Z", description: null }, []],
  ["task repeating from completion to an event repeating from its date",
    task({ due_on: "2026-12-12", recurrence: "monthly", repeat_from_completion: true }), "event",
    { recurrence: "FREQ=MONTHLY" }, ["Repeat now counts from the date"]],
  ["task with a weekday repeat on a Saturday to an event that starts on Monday",
    task({ due_on: "2026-12-12", recurrence: "weekdays" }), "event",
    { starts_at: "2026-12-13T13:00:00.000Z", recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" }, []],
  ["task to a note with tags, date and place as properties and links as lines",
    task({ due_on: "2026-12-12", notes: "Bring forms", tags: ["admin", "trip"], record_refs: ["people/r1", "crm/x9"], location: "Office", page_id: "p1", recurrence: "weekly" }, [{ title: "Print", status: "inbox" }]),
    "note",
    { title: "Renew visa", body: "---\ntags: [admin, trip]\ndate: 2026-12-12\nlocation: Office\n---\nBring forms\n\n- [ ] Print\n\n- [@Anna](aquamarine:people/r1)\n- [crm/x9](aquamarine:crm/x9)\n\n[[Visa]]\n" },
    ["Repeat wasn't carried over"]],
  ["task to a note, with subtasks saved with a box in their titles written with one box each",
    task({}, [{ title: "[ ] check the bundle", status: "inbox" }, { title: "- [ ] ask Sam", status: "done" }, { title: "see [ ] later", status: "inbox" }]),
    "note",
    { body: "- [ ] check the bundle\n- [x] ask Sam\n- [ ] see [ ] later\n" },
    []],
  ["task with a reminder at its time to an event without one",
    task({ scheduled_at: "2026-12-10T23:00:00Z", reminder_minutes: 0 }), "event",
    { starts_at: "2026-12-10T23:00:00.000Z", reminder_minutes: undefined }, ["The reminder wasn't kept"]],
  ["task with a reminder to a note without one",
    task({ due_on: "2026-12-12", reminder_minutes: 30 }), "note",
    { body: "---\ndate: 2026-12-12\n---\n" }, ["The reminder wasn't kept"]],
  ["task with a time and no due date to a note dated that day",
    task({ scheduled_at: "2026-12-10T23:00:00Z" }), "note",
    { body: "---\ndate: 2026-12-11\n---\n" }, []],
  ["timed event to a scheduled task with its length, description and meeting link",
    event({ description: "Agenda", meeting_url: "https://meet.example/x", tags: ["team"], record_refs: ["people/r1"], location: "Room 4" }), "task",
    { title: "Standup", notes: "Agenda\n\nhttps://meet.example/x", tags: ["team"], record_refs: ["people/r1"], location: "Room 4", scheduled_at: "2026-12-10T22:00:00.000Z", duration_minutes: 90 },
    []],
  ["all-day event to a task due that day",
    event({ all_day: true, starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-12T13:00:00Z" }), "task",
    { due_on: "2026-12-12", scheduled_at: undefined }, []],
  ["all-day event over three days to a task due on the first",
    event({ all_day: true, starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-14T13:00:00Z" }), "task",
    { due_on: "2026-12-12" }, ["Only the first day was kept"]],
  ["event over a day long to a task without a length",
    event({ ends_at: "2026-12-12T23:30:00Z" }), "task",
    { scheduled_at: "2026-12-10T22:00:00.000Z", duration_minutes: undefined }, ["The length wasn't kept: tasks last at most a day"]],
  ["event on its own weekday each week to a weekly task",
    event({ recurrence: "FREQ=WEEKLY;BYDAY=FR" }), "task", { recurrence: "weekly" }, []],
  ["event on weekdays to a weekday task",
    event({ recurrence: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" }), "task", { recurrence: "weekdays" }, []],
  ["yearly event to a yearly task",
    event({ recurrence: "yearly" }), "task", { recurrence: "yearly" }, []],
  ["fortnightly event to a task with the same rule",
    event({ recurrence: "FREQ=WEEKLY;INTERVAL=2" }), "task", { recurrence: "FREQ=WEEKLY;INTERVAL=2" }, []],
  ["event repeating a number of times to a task without a repeat",
    event({ recurrence: "FREQ=DAILY;COUNT=5" }), "task", { recurrence: undefined }, ["Repeat wasn't carried over"]],
  ["one occurrence of a repeating event to a task at that occurrence, not repeating",
    event({ recurrence: "FREQ=DAILY", starts_at: "2026-12-12T22:00:00Z", ends_at: "2026-12-12T22:15:00Z", series_starts_at: "2026-12-10T22:00:00Z", series_ends_at: "2026-12-10T22:15:00Z" }, true), "task",
    { scheduled_at: "2026-12-12T22:00:00.000Z", duration_minutes: 15, recurrence: undefined }, []],
  ["an occurrence of a repeating event, all of them, to a task from the first",
    event({ recurrence: "FREQ=DAILY", starts_at: "2026-12-12T22:00:00Z", ends_at: "2026-12-12T22:15:00Z", series_starts_at: "2026-12-10T22:00:00Z", series_ends_at: "2026-12-10T22:15:00Z" }), "task",
    { scheduled_at: "2026-12-10T22:00:00.000Z", recurrence: "daily" }, []],
  ["connected calendar's repeating event to an event made here, with its times, text and repeat but not its source, extension or task",
    event({ source: "google", extension_id: "crm", record_id: "r9", task_id: "t7", all_day: true, starts_at: "2026-12-11T13:00:00Z", ends_at: "2026-12-14T13:00:00Z", timezone: null, description: "Leave", meeting_url: "https://meet.example/x", recurrence: "yearly", excluded_dates: ["2027-12-12"], series_id: "s1", original_date: "2026-12-12" }), "event",
    { title: "Standup", all_day: true, starts_at: "2026-12-11T13:00:00.000Z", ends_at: "2026-12-14T13:00:00.000Z", timezone: "Australia/Sydney", description: "Leave", meeting_url: "https://meet.example/x",
      recurrence: "yearly", excluded_dates: ["2027-12-12"], source: undefined, extension_id: undefined, record_id: undefined, task_id: undefined, series_id: undefined, original_date: undefined },
    []],
  ["connected calendar's event with a rule this device can't read to an event without a repeat",
    event({ source: "google", recurrence: "FREQ=MONTHLY;BYMONTHDAY=15" }), "event", { recurrence: null }, ["Repeat wasn't carried over"]],
  ["event to a note dated on its day, with the meeting link as a line",
    event({ description: "Agenda", meeting_url: "https://meet.example/x", tags: ["team"] }), "note",
    { title: "Standup", body: "---\ntags: [team]\ndate: 2026-12-11\n---\nAgenda\n\nhttps://meet.example/x\n" }, []],
  ["note to a task: the text without its frontmatter, tags, links, date and category",
    page("---\ntags: [trip]\ndate: 2026-12-20\ncategory: travel\n---\nPack for [@Anna](aquamarine:people/r1) #packing\n"), "task",
    { title: "Trip notes", notes: "Pack for [@Anna](aquamarine:people/r1) #packing", tags: ["trip", "packing"], record_refs: ["people/r1"], due_on: "2026-12-20", category: "travel" },
    []],
  ["note with no date to an all-day event today",
    page("Ideas"), "event",
    { title: "Trip notes", description: "Ideas", all_day: true, starts_at: "2026-12-08T13:00:00.000Z", ends_at: "2026-12-09T13:00:00.000Z" }, []],
  ["note dated in words to a task without a date",
    page("---\ndate: next week\n---\nIdeas"), "task", { due_on: undefined }, ["The date “next week” wasn't read"]],
  ["untitled note to a task called Untitled",
    page("Ideas", ""), "task", { title: "Untitled" }, []],
  ["note with a long title to a task with the title cut",
    page("Ideas", "x".repeat(320)), "task", { title: "x".repeat(300) }, ["Title cut to 300 characters"]],
  ["task with 22 links to an event with the first 20",
    task({ record_refs: Array.from({ length: 22 }, (_, i) => `people/r${i}`) }), "event",
    { record_refs: Array.from({ length: 20 }, (_, i) => `people/r${i}`) }, ["Only the first 20 links were kept"]]
];

describe("convert", () => {
  it.each(rows)("%s", (_, from, to, fields, dropped) => {
    const result = convert(from, to, ctx);
    expect(result.made.kind).toBe(to);
    const made = result.made as { attrs?: Record<string, unknown> } & Record<string, unknown>;
    const got = made.attrs ?? made;
    for (const [key, value] of Object.entries(fields)) expect([key, got[key]]).toEqual([key, value]);
    expect(result.dropped).toEqual(dropped);
    expect(result.warn).toEqual([]);
  });

  it("cuts a note's text to the limit and says so before converting", () => {
    const result = convert(page("a".repeat(TEXT_LIMIT + 10)), "task", ctx);
    expect(result.made.kind === "task" && result.made.attrs.notes?.length).toBe(TEXT_LIMIT);
    expect(result.warn).toEqual([`The text is cut to its first ${TEXT_LIMIT.toLocaleString("en")} characters.`]);
  });
});

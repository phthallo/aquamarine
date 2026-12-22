// @vitest-environment jsdom
// The Android home-screen widgets' days (src/android_widget.ts) and the way
// shared text reaches the composer (src/ui/composer.tsx).
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchWidgetDays, widgetDays, WIDGET_ROWS, type WidgetDays } from "../src/android_widget";
import { compose, setComposeEntry } from "../src/ui/composer";
import { addDays } from "../src/calendar";
import { Store } from "../src/store";
import type { Calendar, CalendarDay, CalendarEvent, Task, Today } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: `Task ${id}`, status: "planned", ...extra }) as Task;
const event = (id: string, starts_at: string, extra: Partial<CalendarEvent> = {}) => ({ id, title: `Event ${id}`, starts_at, ends_at: starts_at, ...extra }) as CalendarEvent;
const day = (extra: Partial<Today> = {}): Today => ({ date: "2026-12-18", scheduled: [], due: [], overdue: [], events: [], routines: [], inbox_count: 0, next_task: null, ...extra });
const read = { zone: "UTC", sunday: false, user: "u1", tagColors: {}, titled: () => true, clock: (at: string) => at.slice(11, 16) };
// The calendar's answer from 14 December, with these days filled in.
const calendar = (filled: Record<string, Partial<CalendarDay>>): Calendar => {
  const days = Array.from({ length: 21 }, (_, i) => addDays("2026-12-14", i)).map((date) => ({ date, events: [], scheduled: [], due: [], ...filled[date] }));
  return { from: "2026-12-14", to: "2027-01-03", today: "2026-12-18", hours: [], days };
};
const lines = (days: WidgetDays, date: string) => days.days[date].rows.map((r) => `${r.at} ${r.text}`);

describe("widget days", () => {
  it("puts all-day events first, then timed items by time, then overdue and due tasks, each task once", () => {
    const today = day({
      events: [event("late", "2026-12-18T15:00:00Z"), event("all", "2026-12-18T00:00:00Z", { all_day: true })],
      scheduled: [task("early", { scheduled_at: "2026-12-18T09:00:00Z" }), task("done", { scheduled_at: "2026-12-18T10:00:00Z", status: "done" })],
      overdue: [task("old")],
      due: [task("old"), task("due")]
    });
    expect(lines(widgetDays(today, null, read), "2026-12-18")).toEqual(["All day Event all", "09:00 Task early", "15:00 Event late", "Overdue Task old", "Due Task due"]);
  });

  it("sends an event's end, place, colour and route, and only its times when it is encrypted", () => {
    const meeting = event(ID, "2026-12-18T11:00:00Z", { title: "Dentist", ends_at: "2026-12-18T11:30:00Z", location: "12 High St", tags: ["plain", "health"] });
    const shown = { ...read, tagColors: { health: "teal" } };
    const times = { at: "11:00", end: "11:30", starts: Date.parse("2026-12-18T11:00:00Z"), ends: Date.parse("2026-12-18T11:30:00Z"), kind: "event" };
    const rows = (titled: boolean) => widgetDays(day({ events: [meeting] }), null, { ...shown, titled: () => titled }).days["2026-12-18"].rows;
    expect(rows(true)).toEqual([{ ...times, text: "Dentist", colour: "teal", place: "12 High St", open: `event/${ID}/2026-12-18` }]);
    expect(rows(false)).toEqual([{ ...times, text: "Event", open: "calendar/2026-12-18" }]);
  });

  it("keeps the first rows and later events, and counts the rest", () => {
    const scheduled = Array.from({ length: WIDGET_ROWS + 3 }, (_, i) => task(String(i), { scheduled_at: "2026-12-18T08:00:00Z" }));
    const shown = widgetDays(day({ scheduled, events: [event("evening", "2026-12-18T19:00:00Z")] }), null, read).days["2026-12-18"];
    expect(shown.rows).toHaveLength(WIDGET_ROWS + 1);
    expect(shown.rows.at(-1)!.text).toBe("Event evening");
    expect(shown).toMatchObject({ count: WIDGET_ROWS + 4, events: 1 });
  });

  it("has the days past and to come, with an unfinished task overdue once its day and time have passed", () => {
    const planned = task("planned", { due_on: "2026-12-18", scheduled_at: "2026-12-20T09:00:00Z" });
    const days = widgetDays(day({ due: [task("today", { due_on: "2026-12-18" })], overdue: [task("old", { due_on: "2026-12-10" })] }), calendar({
      "2026-12-15": { events: [event("past", "2026-12-15T10:00:00Z")], due: [task("missed", { due_on: "2026-12-15" })] },
      "2026-12-18": { due: [task("today", { due_on: "2026-12-18" })] },
      "2026-12-20": { scheduled: [planned] }
    }), read);
    expect(Object.keys(days.days)).toHaveLength(21);
    expect(lines(days, "2026-12-15")).toEqual(["10:00 Event past", "Due Task missed"]);
    expect(lines(days, "2026-12-16")).toEqual([]);
    expect(lines(days, "2026-12-19")).toEqual(["Overdue Task old", "Overdue Task today"]);
    expect(lines(days, "2026-12-20")).toEqual(["09:00 Task planned", "Overdue Task old", "Overdue Task today"]);
    expect(lines(days, "2026-12-21")).toEqual(["Overdue Task old", "Overdue Task today", "Overdue Task planned"]);
  });

  it("leaves out another member's tasks, and snoozed ones until their day in the workspace's zone", () => {
    const days = widgetDays(day(), calendar({
      "2026-12-19": { due: [
        task("theirs", { due_on: "2026-12-19", assignee_id: "u2" }),
        // 20 December, 9 in the morning, in Sydney.
        task("snoozed", { due_on: "2026-12-19", assignee_id: "u1", snoozed_until: "2026-12-19T22:00:00Z" })
      ] }
    }), { ...read, zone: "Australia/Sydney" });
    expect(lines(days, "2026-12-19")).toEqual([]);
    expect(lines(days, "2026-12-20")).toEqual(["Overdue Task snoozed"]);
  });
});

describe("widget updates", () => {
  afterEach(() => { delete window.aquamarineAndroid; });

  // `sent`: what the widgets hold after each call, null once cleared.
  function watch(options: { signedOut?: boolean; hold?: Promise<unknown>; data?: object } = {}) {
    const server = fakeServer({ today: "2026-11-04", ...options.data });
    const asked: string[] = [];
    const net = { down: false };
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (net.down) throw new TypeError("Failed to fetch");
      const url = new URL(String(input instanceof Request ? input.url : input), "https://s");
      if (url.pathname.endsWith("/calendar")) {
        asked.push(url.search);
        await options.hold;
      }
      return server.fetch(input as string, init);
    };
    const sent: (WidgetDays | null)[] = [];
    window.aquamarineAndroid = {
      setWidgetDays: (json: string) => { sent.push(JSON.parse(json)); },
      clearWidgetDays: () => { sent.push(null); }
    } as unknown as NonNullable<typeof window.aquamarineAndroid>;
    const store = new Store(memoryStorage({ server: "https://s", account: "a1", ...(options.signedOut ? {} : { token: "tok" }) }), { fetch });
    watchWidgetDays(store);
    return { server, store, asked, sent, net };
  }
  const settled = () => new Promise((r) => setTimeout(r, 20));

  it("asks for the current week and two more, once until a task or an event changes", async () => {
    const { store, asked, sent } = watch();
    await store.refresh();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // 4 November 2026 is a Wednesday.
    expect(asked).toEqual(["?from=2026-11-02&to=2026-11-22"]);
    store.today = { ...store.today! };
    store.changed();
    await settled();
    expect(asked).toHaveLength(1);
    store.apply({ type: "CalendarEvent", record_id: "e9", action: "create", record: null } as never);
    store.changed();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
  });

  it("keeps the days it has when the server cannot be reached", async () => {
    const { store, sent, asked, net } = watch({ data: { events: [event("later", "2026-11-10T09:00:00Z")] } });
    await store.refresh();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    net.down = true;
    store.calendarVersion++;
    store.today = { ...store.today!, due: [task("new")] };
    store.changed();
    await vi.waitFor(() => expect(lines(sent.at(-1)!, "2026-11-04")).toContain("Due Task new"));
    expect(asked).toHaveLength(1);
    expect(sent.at(-1)!.days["2026-11-10"].rows[0].text).toBe("Event later");
  });

  it("sends titles only for plain events where events are encrypted", async () => {
    const { store, sent } = watch({ data: { events: [event("mine", "2026-11-04T08:00:00Z", { source: "aquamarine" }), event("google", "2026-11-04T09:00:00Z", { source: "google" })] } });
    vi.spyOn(store.api.sealing!, "encrypts").mockResolvedValue(true);
    await store.refresh();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.days["2026-11-04"].rows.map((r) => r.text)).toEqual(["Event", "Event google"]);
  });

  it("clears on sign-out and on a workspace switch", async () => {
    const { store, sent } = watch();
    await store.refresh();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await store.switchWorkspace("a2");
    expect(sent[1]).toBeNull();
    await vi.waitFor(() => expect(sent.at(-1)).not.toBeNull());
    await store.signOut();
    await settled();
    expect(sent.at(-1)).toBeNull();
  });

  it("does not send days that were being read when the person signed out", async () => {
    let answer!: () => void;
    const { store, asked, sent } = watch({ hold: new Promise<void>((r) => { answer = r; }) });
    await store.refresh();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await store.signOut();
    answer();
    await settled();
    expect(sent).toEqual([null]);
  });

  it("clears what is stored when the app starts signed out", () => {
    expect(watch({ signedOut: true }).sent).toEqual([null]);
  });
});

describe("shared text", () => {
  it("waits for the composer when it arrives first, and is put in the box once", () => {
    compose("https://example.com/recipe");
    const open = vi.fn();
    const stop = setComposeEntry(open);
    expect(open).toHaveBeenCalledWith("https://example.com/recipe");
    compose("later");
    expect(open).toHaveBeenLastCalledWith("later");
    expect(open).toHaveBeenCalledTimes(2);
    stop();
    compose("after the shell left");
    const next = vi.fn();
    setComposeEntry(next);
    expect(next).toHaveBeenCalledWith("after the shell left");
  });
});

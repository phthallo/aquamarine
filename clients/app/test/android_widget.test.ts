// @vitest-environment jsdom
// The Android home-screen widget's day (src/android_widget.ts) and the way
// shared text reaches the composer (src/ui/composer.tsx).
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchTodayWidget, widgetToday, WIDGET_ROWS } from "../src/android_widget";
import { compose, setComposeEntry } from "../src/ui/composer";
import type { CalendarEvent, Task, Today } from "../src/types";
import type { Store } from "../src/store";

const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: `Task ${id}`, status: "planned", ...extra }) as Task;
const event = (id: string, starts_at: string, extra: Partial<CalendarEvent> = {}) => ({ id, title: `Event ${id}`, starts_at, ends_at: starts_at, ...extra }) as CalendarEvent;
const day = (extra: Partial<Today> = {}): Today => ({ date: "2026-12-18", scheduled: [], due: [], overdue: [], events: [], routines: [], inbox_count: 0, next_task: null, ...extra });
const read = { titled: () => true, clock: (at: string) => at.slice(11, 16) };

describe("widget day", () => {
  it("puts all-day events first, then timed items by time, then overdue and due tasks, each task once", () => {
    const today = day({
      events: [event("late", "2026-12-18T15:00:00Z"), event("all", "2026-12-18T00:00:00Z", { all_day: true })],
      scheduled: [task("early", { scheduled_at: "2026-12-18T09:00:00Z" }), task("done", { scheduled_at: "2026-12-18T10:00:00Z", status: "done" })],
      overdue: [task("old")],
      due: [task("old"), task("due")]
    });
    expect(widgetToday(today, read).rows).toEqual([
      { at: "All day", text: "Event all" },
      { at: "09:00", text: "Task early" },
      { at: "15:00", text: "Event late" },
      { at: "Overdue", text: "Task old" },
      { at: "Due", text: "Task due" }
    ]);
  });

  it("shows an encrypted event's time without its title", () => {
    const today = day({ events: [event("secret", "2026-12-18T11:00:00Z")] });
    expect(widgetToday(today, { ...read, titled: () => false }).rows).toEqual([{ at: "11:00", text: "Event" }]);
  });

  it("keeps the first rows and counts the rest", () => {
    const due = Array.from({ length: WIDGET_ROWS + 3 }, (_, i) => task(String(i)));
    const shown = widgetToday(day({ due }), read);
    expect(shown.rows).toHaveLength(WIDGET_ROWS);
    expect(shown.more).toBe(3);
  });
});

describe("widget updates", () => {
  afterEach(() => { delete window.aquamarineAndroid; });

  interface Fields { accountId: string | null; signedIn: boolean; today: Today | null }
  function fakeStore(sealed: boolean) {
    const listeners = new Set<() => void>();
    const store = {
      accountId: "a1",
      signedIn: true,
      today: null,
      api: { sealing: { encrypts: async () => sealed } },
      plainEvent: (e: CalendarEvent) => e.source === "google",
      clock: (at: string) => at.slice(11, 16),
      subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
      set(patch: Partial<Fields>) { Object.assign(store, patch); for (const fn of listeners) fn(); }
    } as Fields & { set(patch: Partial<Fields>): void };
    return store;
  }

  it("sends titles only for plain events where events are encrypted, and clears on sign-out and workspace switch", async () => {
    const host = { setTodayWidget: vi.fn(), clearTodayWidget: vi.fn() };
    window.aquamarineAndroid = host as unknown as NonNullable<typeof window.aquamarineAndroid>;
    const store = fakeStore(true);
    watchTodayWidget(store as unknown as Store);
    store.set({ today: day({ events: [event("mine", "2026-12-18T08:00:00Z"), event("google", "2026-12-18T09:00:00Z", { source: "google" })] }) });
    await vi.waitFor(() => expect(host.setTodayWidget).toHaveBeenCalledOnce());
    const sent = JSON.parse(host.setTodayWidget.mock.calls[0][0]);
    expect(sent.rows.map((r: { text: string }) => r.text)).toEqual(["Event", "Event google"]);

    store.set({ accountId: "a2" });
    expect(host.clearTodayWidget).toHaveBeenCalledOnce();
    store.set({ today: day({ due: [task("t")] }) });
    await vi.waitFor(() => expect(host.setTodayWidget).toHaveBeenCalledTimes(2));
    store.set({ signedIn: false, today: null });
    expect(host.clearTodayWidget).toHaveBeenCalledTimes(2);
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

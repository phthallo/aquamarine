// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { Store } from "../src/store";
import type { CalendarEvent, FocusSession } from "../src/types";
import { NextEvent } from "../src/screens/head_status";
import { Shell } from "../src/screens/shell";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";
import { screen } from "./screen_media";

beforeAll(() => preload("screens/today", "screens/pages", "screens/calendar", "screens/focus", "ui/history-buttons"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); document.body.replaceChildren(); });

async function signedIn(options: object) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

describe("the next event in the header", () => {
  // 18:00 on 3 November in Tokyo, where that day ends at 15:00 UTC.
  const now = Date.parse("2026-11-03T09:00:00Z");
  const event = (title: string, starts_at: string, ends_at = starts_at, more: Partial<CalendarEvent> = {}) => ({ id: title, title, starts_at, ends_at, ...more }) as CalendarEvent;
  const standup = event("Standup", "2026-11-03T09:25:00Z");
  const cases: [string, "12h" | "24h", CalendarEvent[], string | null][] = [
    ["counts down the last hour", "24h", [event("Review", "2026-11-03T13:00:00Z"), standup], "Standup in 25 min"],
    ["gives a later time in the member's zone", "24h", [event("Review", "2026-11-03T13:00:00Z")], "Review at 22:00"],
    ["and in the member's time format", "12h", [event("Review", "2026-11-03T13:00:00Z")], "Review at 10:00 pm"],
    ["counts events that start together", "24h", [standup, event("Sponsor call", "2026-11-03T09:25:00Z")], "Standup and 1 more in 25 min"],
    ["keeps one that runs past midnight", "24h", [event("Night train", "2026-11-03T14:30:00Z", "2026-11-03T21:00:00Z")], "Night train at 23:30"],
    ["leaves out one that began before midnight yesterday", "24h", [event("Night train", "2026-11-02T14:30:00Z", "2026-11-03T21:00:00Z")], null],
    ["leaves out tomorrow in the member's zone", "24h", [event("Early call", "2026-11-03T16:00:00Z")], null],
    ["leaves out an all-day event", "24h", [event("Holiday", "2026-11-03T10:00:00Z", undefined, { all_day: true })], null],
    ["shows nothing once the last one has begun", "24h", [event("Lunch", "2026-11-03T08:59:00Z", "2026-11-03T10:00:00Z")], null]
  ];
  it.each(cases)("%s", async (_, time_format, events, want) => {
    const { store } = await signedIn({ preferences: { timezone: "Asia/Tokyo", time_format } });
    store.today = { ...store.today!, events };
    const { container } = render(() => <NextEvent store={store} nav={{ go: vi.fn(), open: vi.fn() }} at={now} />);
    // The machine's language decides between "pm" and "PM".
    expect(container.textContent!.replace(/\s/g, " ").replace("PM", "pm") || null).toBe(want);
  });
});

describe("the paused focus task", () => {
  const ended = "2026-11-03T01:30:00.000Z";
  const session = (id: string, started_at: string, ended_at: string, task_id: string | null) => ({ id, task_id, task_title: null, started_at, ended_at, planned_minutes: 25, outcome: "stopped" }) as FocusSession;
  async function pausedAt(paused_at: string, ...earlier: FocusSession[]) {
    const { store } = await signedIn({ preferences: { timezone: "Australia/Sydney" }, focusSessions: [session("f1", "2026-11-03T01:05:00Z", ended, "t1"), ...earlier] });
    store.today = { ...store.today!, date: "2026-11-03" };
    store.tasks.set("t1", { ...store.tasks.get("t1")!, paused_at });
    return store.pausedFocus?.id;
  }

  it("is the one its last session paused, not one put off to Someday later", async () => {
    expect(await pausedAt("2026-11-03T12:30:00.000+11:00")).toBe("f1");
    expect(await pausedAt("2026-11-03T02:10:00.000Z")).toBeUndefined();
  });

  it("comes from the latest session by time, also when an earlier one was written with another offset", async () => {
    expect(await pausedAt(ended, session("f0", "2026-11-03T11:40:00+11:00", "2026-11-03T11:50:00+11:00", null))).toBe("f1");
  });
});

describe("the header's right side", () => {
  async function mount(session: Partial<FocusSession>, event: Partial<CalendarEvent> = {}) {
    screen(1440, 900, "fine");
    const now = new Date();
    // Noon, so the event is still today when the test runs.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12) });
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const events = [{ id: "e1", title: "Standup", starts_at: new Date(Date.now() + 25 * 60_000).toISOString(), ends_at: new Date(Date.now() + 55 * 60_000).toISOString(), ...event }];
    const pages = [{ id: "p1", title: "Trip", body: "", links: [], tags: [], updated_at: "2026-11-01T00:00:00Z" }];
    const focusSessions = [{ id: "f1", task_id: null, task_title: null, started_at: new Date(Date.now() - 5 * 60_000).toISOString(), ended_at: null, planned_minutes: 25, outcome: null, ...session }];
    const { store, server } = await signedIn({ today, events, focusSessions, pages });
    location.hash = "#/today";
    const { container } = render(() => <Shell store={store} />);
    const row = await vi.waitFor(() => container.querySelector<HTMLElement>(".app-head .head-status") ?? Promise.reject(new Error("no header")));
    await vi.waitFor(() => expect(row.querySelector(".head-focus")).not.toBeNull());
    return { store, server, container, row };
  }
  afterEach(() => { vi.useRealTimers(); });
  const stops = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>("a, button")].map((el) => el.getAttribute("aria-label") || el.textContent);

  it("holds the event, the running focus with its time left, Widgets and the bell in Tab order, and Pause pauses the task", async () => {
    const { server, store, container, row } = await mount({ task_id: "t1", task_title: "Buy milk" });
    expect(stops(row)).toEqual(["Standup in 25 min", "Focus: Buy milk 20:00", "Pause focus", "Widgets", "Notifications"]);
    expect(container.querySelectorAll('a[href="#/focus"]')).toHaveLength(1);
    const pause = row.querySelector<HTMLElement>('[aria-label="Pause focus"]')!;
    pause.focus();
    fireEvent.click(pause);
    await vi.waitFor(() => expect(stops(row).slice(1, 3)).toEqual(["Focus: Buy milk Paused", "Resume focus"]));
    await vi.waitFor(() => expect(server.state.requests.find((r) => r.path === "/focus_sessions/f1/finish")!.body).toMatchObject({ outcome: "stopped", then: "pause" }));
    expect(store.runningFocus).toBeNull();
    // The same button, so a second press resumes.
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Resume focus");
    fireEvent.click(document.activeElement!);
    await vi.waitFor(() => expect(store.runningFocus?.task_id).toBe("t1"));
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Pause focus");
  });

  async function mountPaused() {
    const mounted = await mount({ task_id: "t1", task_title: "Buy milk" });
    fireEvent.click(mounted.row.querySelector('[aria-label="Pause focus"]')!);
    const resume = await vi.waitFor(() => mounted.row.querySelector<HTMLElement>('[aria-label="Resume focus"]') ?? Promise.reject(new Error("not paused")));
    return { ...mounted, resume };
  }

  it("keeps the paused task when the server has another end for the session", async () => {
    const { store, server, row } = await mount({ task_id: "t1", task_title: "Buy milk" });
    const ended = new Date(Date.now() - 60_000).toISOString();
    server.state.focusSessions[0].ended_at = ended;
    fireEvent.click(row.querySelector('[aria-label="Pause focus"]')!);
    await vi.waitFor(() => expect(store.focusSessions.get("f1")!.ended_at).toBe(ended));
    expect(stops(row).slice(1, 3)).toEqual(["Focus: Buy milk Paused", "Resume focus"]);
  });

  it("follows a new name of the task", async () => {
    const { store, row } = await mountPaused();
    await store.updateTask("t1", { title: "Buy oat milk" });
    await vi.waitFor(() => expect(stops(row)[1]).toBe("Focus: Buy oat milk Paused"));
  });

  it("drops a paused task once it is done", async () => {
    const { store, row } = await mountPaused();
    await store.completeTask("t1");
    await vi.waitFor(() => expect(row.querySelector(".head-focus")).toBeNull());
  });

  it("removes a paused task from the header through its menu, with Undo", async () => {
    const { row, resume } = await mountPaused();
    const event = row.querySelector<HTMLElement>(".head-event")!;
    resume.focus();
    fireEvent.contextMenu(resume);
    const remove = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Remove from header") ?? Promise.reject(new Error("no menu")));
    remove.focus();
    fireEvent.keyDown(remove, { key: "Enter" });
    await vi.waitFor(() => expect(stops(row)).toEqual([event.textContent, "Widgets", "Notifications"]));
    await vi.waitFor(() => expect(document.activeElement!.getAttribute("aria-label")).toBe("Widgets"));
    fireEvent.click([...document.querySelectorAll("button")].find((b) => b.textContent === "Undo")!);
    await vi.waitFor(() => expect(row.querySelector('[aria-label="Resume focus"]')).not.toBeNull());
  });

  it("doesn't resume on the second click of a double click", async () => {
    const { store, resume } = await mountPaused();
    fireEvent.click(resume, { detail: 2 });
    expect(store.runningFocus).toBeNull();
    fireEvent.click(resume, { detail: 1 });
    await vi.waitFor(() => expect(store.runningFocus?.task_id).toBe("t1"));
  });

  it("moves on to the next button when Pause ends the session of a task that is done", async () => {
    const { store, row } = await mount({ task_id: "t1", task_title: "Buy milk" });
    await store.completeTask("t1");
    const pause = row.querySelector<HTMLElement>('[aria-label="Pause focus"]')!;
    pause.focus();
    fireEvent.click(pause);
    await vi.waitFor(() => expect(row.querySelector(".head-focus")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement!.getAttribute("aria-label")).toBe("Widgets"));
  });

  it("offers Stop for a session without a task, and says how far past its end it is", async () => {
    const { row } = await mount({ planned_minutes: 3 });
    expect(stops(row).slice(1, 3)).toEqual(["Focus 2:00 over", "Stop focus"]);
  });

  it("can't be reached while a pane covers it, and Escape and the search key leave full screen", async () => {
    const { container, row } = await mount({});
    const head = row.closest<HTMLElement>(".app-head")!;
    const full = () => container.querySelector<HTMLElement>('.main-leaf [aria-label="Full screen"]')!;
    for (const key of [{ key: "Escape" }, { key: "k", code: "KeyK", altKey: true }]) {
      fireEvent.click(full());
      expect(head.inert).toBe(true);
      // Escape cancels a word being composed first.
      fireEvent.keyDown(full(), { key: "Escape", isComposing: true });
      expect(head.inert).toBe(true);
      fireEvent.keyDown(full(), key);
      expect(head.inert).toBe(false);
    }
    expect(document.activeElement).toBe(head.querySelector("input"));
  });

  it("opens the event in Calendar", async () => {
    const { row } = await mount({});
    fireEvent.click(row.querySelector(".head-event")!);
    await vi.waitFor(() => expect(location.hash).toBe("#/calendar"));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe("Standup"));
  });

  it("opens the record of an event made from one with a single mouse click", async () => {
    const { row } = await mount({}, { extension_id: "aquamarine", record_id: "note-p1" });
    // The app opens one screen for each mouse click; a click with no detail is a key press.
    fireEvent.click(row.querySelector(".head-event")!, { detail: 1 });
    await vi.waitFor(() => expect(location.hash).toBe("#/page/p1"));
  });
});

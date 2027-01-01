// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiError } from "../src/api";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { itemNames, pickInForm } from "./form_menu";
import { CalendarView, calendarScreen, eventEditor, type CalendarSettings } from "../src/screens/calendar";
import type { Nav, Screen } from "../src/screens/shell";
import { keysFor, CORE } from "../src/collection_keys";
import { saveEink } from "../src/eink";
import { moveTask } from "../src/task_drop";
import { clearUndo, notice, undoLast } from "../src/notify";
import { mountScreen } from "../src/solid";
import { pointTargets } from "../src/point_context";
import { addDays } from "../src/calendar";
import { convertRecord } from "../src/convert";
import { instant } from "../src/zone";
import type { CalendarEvent } from "../src/types";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
// The fake server's workspace date is 2026-11-03.
const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();

let screen: Screen | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  screen?.dispose?.();
  screen = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("calendar screen", () => {
  it("marks an event made while the server is down as not saved yet until it is sent", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    server.state.down = true;
    store.createEvent({ title: "Physio", starts_at: at(3, 15), ends_at: at(3, 16), all_day: false });
    await store.flush();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const block = () => [...screen!.el.querySelectorAll<HTMLElement>(".block.event")].find((b) => b.textContent?.includes("Physio"));
    expect(block()?.classList.contains("not-sent")).toBe(true);
    expect(block()?.textContent).toContain("Not saved yet");

    server.state.down = false;
    await store.flush();
    await vi.waitFor(() => expect(block()?.classList.contains("not-sent")).toBe(false));
    expect(block()?.textContent).not.toContain("Not saved yet");
  });

  it("has Ctrl+J over empty hours ask about that day and time, and over an event about the event", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    store.createEvent({ title: "Physio", starts_at: "2026-11-04T15:00:00Z", ends_at: "2026-11-04T16:00:00Z", all_day: false });
    await store.flush();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    const col = await vi.waitFor(() => screen!.el.querySelector<HTMLElement>('.col[data-date="2026-11-04"]') ?? Promise.reject(new Error("no day")));
    const at = (under: Element) => pointTargets({ picked: [], under, focused: null, route: "calendar" })[0];
    col.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientY: 0 }));
    const first = at(col.querySelector(".hour")!)!;
    const hour = screen.el.querySelector(".gutter .hour")!.textContent!;
    expect(first.context).toMatchObject({ days: ["2026-11-04"], selection: `The time 2026-11-04 ${hour}:00` });
    expect(first.label).toContain(`${hour}:00`);
    const event = await vi.waitFor(() => col.querySelector(".block.event") ?? Promise.reject(new Error("no event")));
    expect(at(event)!.context.event_ids).toHaveLength(1);
    screen.el.remove();
  });

  it("shows as many overlapping events side by side as fit a day column, and the rest from a +N list that a sync leaves open", async () => {
    // Week columns 160 px wide hold two lanes of at least 48 px.
    vi.stubGlobal("ResizeObserver", class { constructor(private fn: (entries: unknown[]) => void) {} observe(target: Element) { this.fn([{ target, contentRect: { width: 1168, height: 900 } }]); } unobserve() {} disconnect() {} });
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1168);
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    for (let i = 0; i < 5; i++) store.createEvent({ title: `Overlap ${i + 1}`, starts_at: new Date(2026, 10, 3, 9, i * 10).toISOString(), ends_at: at(3, 11), all_day: false });
    await store.flush();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const col = () => screen!.el.querySelector('.col[data-date="2026-11-03"]')!;
    await vi.waitFor(() => expect([...col().querySelectorAll(".block.event .n")].map((n) => n.textContent)).toEqual(["Overlap 1", "Overlap 2"]));
    const more = col().querySelector<HTMLButtonElement>(".block-more")!;
    expect(more.textContent).toBe("+3");
    more.click();
    const list = await vi.waitFor(() => document.querySelector(".allday-list") ?? Promise.reject(new Error("no list")));
    const listed = () => [...document.querySelectorAll(".allday-list .block .n")].map((n) => n.textContent);
    expect(listed()).toEqual(["Overlap 3", "Overlap 4", "Overlap 5"]);

    // A sync that brings another overlap leaves the list open, and the focus
    // where it was in the list and on a block of the grid.
    const add = async (n: number) => {
      store.createEvent({ title: `Overlap ${n}`, starts_at: new Date(2026, 10, 3, 9, n * 5 + 20).toISOString(), ends_at: at(3, 11), all_day: false });
      await store.flush();
      await store.refresh();
      await vi.waitFor(() => expect(col().querySelector(".block-more")!.textContent).toBe(`+${n - 2}`));
    };
    const fourth = list.querySelectorAll<HTMLButtonElement>(".block")[1];
    fourth.focus();
    await add(6);
    expect(listed()).toEqual(["Overlap 3", "Overlap 4", "Overlap 5", "Overlap 6"]);
    expect(document.activeElement).toBe(fourth);
    const first = col().querySelector<HTMLButtonElement>(".block.event")!;
    first.focus();
    await add(7);
    expect(document.activeElement).toBe(first);
    width.mockRestore();
    store.stop();
  });

  it("says which day a new event went to when that day is out of view, and Show moves there", async () => {
    // Titles are read on the device against today.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const save = async (title: string) => {
      [...screen!.el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("New event"))!.click();
      const input = await vi.waitFor(() => document.querySelector<HTMLInputElement>(".event-editor #event-title") ?? Promise.reject(new Error("no editor")));
      input.value = title;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(400);
      [...document.querySelectorAll<HTMLButtonElement>(".event-editor button")].find((b) => b.textContent === "Save")!.click();
      await vi.waitFor(() => expect(document.querySelector(".event-editor")).toBeNull());
      await wait();
    };
    const noteText = () => document.querySelector("#note")?.textContent ?? "";

    await save("Standup 10am");
    expect(noteText()).not.toContain("Added to");

    await save("Dentist next week 3pm");
    expect(noteText()).toContain("Added to Mon 9 Nov");
    expect(screen.el.querySelector('.col[data-date="2026-11-09"]')).toBeNull();
    [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Show")!.click();
    await vi.waitFor(() => expect(screen!.el.querySelector('.col[data-date="2026-11-09"]')).not.toBeNull());
    store.stop();
  });

  it("moves an event dragged to another day, keeping its length, and leaves extension events and connected ones it can't send where they are", async () => {
    const server = fakeServer({
      events: [
        { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine" },
        { id: "e2", title: "Dentist", starts_at: at(3, 13), ends_at: at(3, 14), all_day: false, source: "google" },
        { id: "e3", title: "Dinner", starts_at: at(3, 18), ends_at: at(3, 19), all_day: false, source: "aquamarine", extension_id: "recipes", record_id: "r1" },
        { id: "e4", title: "Lunch", starts_at: at(3, 15), ends_at: at(3, 16), all_day: false, source: "google", google_sync: "synced" },
        { id: "e5", title: "Yoga", starts_at: at(3, 20), ends_at: at(3, 21), all_day: false, source: "google", google_sync: "repeating", recurrence: "FREQ=WEEKLY" }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();

    // jsdom has no layout: the pointer is over the element the move is sent to.
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 });
    const block = (id: string) => screen!.el.querySelector<HTMLElement>(`.block[data-ref="event:${id}"]`)!;
    const column = screen.el.querySelector<HTMLElement>('.col[data-date="2026-11-04"]')!;
    const drag = async (id: string) => {
      block(id).dispatchEvent(pointer("pointerdown", 0));
      window.dispatchEvent(pointer("pointermove", 30));
      column.dispatchEvent(pointer("pointermove", 0));
      window.dispatchEvent(pointer("pointerup", 0));
      await wait();
    };
    const patches = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path.startsWith("/calendar_events/"));

    for (const id of ["e2", "e3", "e5"]) await drag(id);
    expect(patches()).toEqual([]);

    await drag("e1");
    expect(patches().map((r: { path: string }) => r.path)).toEqual(["/calendar_events/e1"]);
    const { starts_at, ends_at } = patches()[0].body as { starts_at: string; ends_at: string };
    expect(new Date(starts_at).getDate()).toBe(4);
    expect(new Date(ends_at).getTime() - new Date(starts_at).getTime()).toBe(3600000);

    await drag("e4");
    expect(patches().map((r: { path: string }) => r.path)).toEqual(["/calendar_events/e1", "/calendar_events/e4"]);
  });

  // Undo writes over the event, so a wrong one loses its times or its series.
  it("puts a moved event back with each Undo, and an occurrence moved on its own back in its series", async () => {
    clearUndo();
    const weekly = { recurrence: "FREQ=WEEKLY;BYDAY=TU", excluded_dates: ["2026-11-17"], timezone: "UTC" };
    const server = fakeServer({
      events: [
        { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine" },
        { id: "e2", title: "Seminar", starts_at: at(3, 13), ends_at: at(3, 14), all_day: false, source: "aquamarine", ...weekly }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 });
    const drag = async (id: string, day: string) => {
      screen!.el.querySelector(`.block[data-ref="event:${id}"]`)!.dispatchEvent(pointer("pointerdown", 0));
      window.dispatchEvent(pointer("pointermove", 30));
      screen!.el.querySelector(`.col[data-date="${day}"]`)!.dispatchEvent(pointer("pointermove", 0));
      window.dispatchEvent(pointer("pointerup", 0));
      await wait();
    };
    const times = (id: string) => { const e = store.eventNow(id)!; return [e.starts_at, e.ends_at].map((t) => new Date(t).toISOString()); };
    const start = [at(3, 10), at(3, 11)];

    await drag("e1", "2026-11-04");
    const second = times("e1");
    await drag("e1", "2026-11-05");
    expect(await undoLast()).toBe(true);
    expect(times("e1")).toEqual(second);
    expect(await undoLast()).toBe(true);
    expect(times("e1")).toEqual(start);

    const change = async (scope: string) => {
      await drag("e2", "2026-11-04");
      const dialog = await vi.waitFor(() => { const d = document.querySelector("[role=dialog]"); if (!d) throw new Error("no dialog"); return d; });
      [...dialog.querySelectorAll<HTMLElement>("label")].find((l) => l.textContent?.includes(scope))!.click();
      [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Change")!.click();
      await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
      await wait(30);
    };
    const series = () => { const e = store.eventNow("e2")!; return [...times("e2"), e.recurrence, e.excluded_dates]; };
    const whole = [at(3, 13), at(3, 14), weekly.recurrence, weekly.excluded_dates];
    await change("All events");
    expect(series()).not.toEqual(whole);
    expect(await undoLast()).toBe(true);
    expect(series()).toEqual(whole);

    await change("This event");
    await vi.waitFor(() => expect(server.state.events).toHaveLength(3));
    expect(store.eventNow("e2")!.excluded_dates).toContain("2026-11-03");
    expect(await undoLast()).toBe(true);
    expect(series()).toEqual(whole);
    await vi.waitFor(() => expect(server.state.events).toHaveLength(2));
  });

  it("moves an event dragged in a calendar this device has no key for, since its times are not sealed", async () => {
    const server = fakeServer({
      events: [{ id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine", tags: [] }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await keysFor(store).ready(true, true);
    server.state.encrypted[CORE] = { calendar_events: 1 };
    await keysFor(store).ready(true);
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const from = server.state.requests.length;

    // jsdom has no layout: the pointer is over the element the move is sent to.
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 });
    screen.el.querySelector<HTMLElement>('.block[data-ref="event:e1"]')!.dispatchEvent(pointer("pointerdown", 0));
    window.dispatchEvent(pointer("pointermove", 30));
    screen.el.querySelector<HTMLElement>('.col[data-date="2026-11-04"]')!.dispatchEvent(pointer("pointermove", 0));
    window.dispatchEvent(pointer("pointerup", 0));

    // Only the times change, and they are not sealed, so the server takes
    // the move without the key.
    const patches = () => server.state.requests.slice(from).filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/calendar_events/e1");
    await vi.waitFor(() => expect(patches()).toHaveLength(1));
    const { starts_at, ends_at } = patches()[0].body as { starts_at: string; ends_at: string };
    expect(new Date(starts_at).getDate()).toBe(4);
    expect(new Date(ends_at).getTime() - new Date(starts_at).getTime()).toBe(3600000);
    await vi.waitFor(() => expect(store.outbox).toEqual([]));
    expect(document.body.textContent).not.toContain("Not moved");
  });

  it("changes an event's end by dragging its bottom edge, to no less than 15 minutes, and offers no edge on a connected event", async () => {
    const server = fakeServer({
      events: [
        { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine" },
        { id: "e2", title: "Dentist", starts_at: at(3, 13), ends_at: at(3, 14), all_day: false, source: "google" }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();

    const edge = (id: string) => screen!.el.querySelector<HTMLElement>(`.block[data-ref="event:${id}"] .resize`);
    expect(edge("e2")).toBeNull();
    // jsdom has no layout: the column's top is at 0, so a pointer at 0 is
    // above the event's start and the end stops 15 minutes after it.
    edge("e1")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientY: 500, button: 0 }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: 0 }));
    window.dispatchEvent(new MouseEvent("pointerup", { clientY: 0 }));
    // The browser's click after a release over the event.
    screen.el.querySelector(`.block[data-ref="event:e1"]`)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await wait();

    const patches = server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/calendar_events/e1");
    expect(patches.map((r: { body: unknown }) => r.body)).toEqual([{ ends_at: new Date(Date.parse(at(3, 10)) + 15 * 60000).toISOString() }]);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("on a touch screen, leaves a swipe over a day to scrolling, makes an hour-long event on a tap, and selects a range on a hold and a drag", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const col = screen.el.querySelector<HTMLElement>('.col[data-date="2026-11-03"]')!;
    // jsdom has no layout: the column's top is at 0 and its hours are 48px.
    Object.defineProperty(col, "clientHeight", { value: 48 * 24 });
    const finger = (type: string, y: number) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 });
      Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: "touch" } });
      return e;
    };
    let began = 0;
    const minutes = async () => {
      const times = await vi.waitFor(() => {
        const inputs = [...document.querySelectorAll<HTMLInputElement>("#event-start-time, #event-end-time")];
        return inputs.length === 2 ? inputs : Promise.reject(new Error("no editor"));
      });
      const [start, end] = times.map((i) => /^(\d+):(\d+)/.exec(i.value)!).map(([, h, m]) => Number(h) * 60 + Number(m));
      document.querySelector<HTMLElement>(".event-editor")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await vi.waitFor(() => expect(document.querySelector(".event-editor")).toBeNull());
      began = start;
      return end - start;
    };

    col.dispatchEvent(finger("pointerdown", 480));
    window.dispatchEvent(finger("pointermove", 520));
    window.dispatchEvent(finger("pointerup", 520));
    await wait(450);
    expect(document.querySelector(".event-editor")).toBeNull();

    // The first hour shown is 8:00, so this is 18:50, which starts at 18:30.
    col.dispatchEvent(finger("pointerdown", 520));
    window.dispatchEvent(finger("pointerup", 520));
    col.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect([await minutes(), began]).toEqual([60, 1110]);

    col.dispatchEvent(finger("pointerdown", 480));
    await wait(450);
    window.dispatchEvent(finger("pointermove", 600));
    window.dispatchEvent(finger("pointerup", 600));
    // 10:00 to the end of the quarter hour from 12:30 that the finger is on.
    expect(await minutes()).toBe(165);
    store.stop();
  });

  it("draws a feed's event in the feed's colour and opens it read-only, with Close and no Save, Delete or extra fields", async () => {
    const event = {
      id: "f1", title: "Maths", starts_at: at(3, 9), ends_at: at(3, 10), all_day: false, source: "feed",
      feed: { id: "feed1", name: "School", colour: "rose" }, read_only: true
    };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();

    const block = screen.el.querySelector<HTMLElement>('.block[data-ref="event:f1"]')!;
    expect(block.querySelector(".resize")).toBeNull();

    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    const sheet = document.querySelector(".event-editor")!;
    expect(sheet.textContent).toContain("From School. Read-only");
    const labels = [...sheet.querySelectorAll("button")].map((b) => b.textContent?.trim());
    expect(labels).toContain("Close");
    expect(labels.some((l) => l === "Save" || l?.includes("Delete") || l?.includes("Tags"))).toBe(false);
    [...sheet.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Close")!.click();
    expect(await closed).toBe(false);
    expect(server.state.requests.some((r: { method: string }) => r.method !== "GET")).toBe(false);
    store.stop();
  });
});

describe("tasks on the calendar", () => {
  it("ticks a planned task done from its block and a due task from the all-day row, and keeps the time of a short block on its title line", async () => {
    const server = fakeServer({
      tasks: [
        { id: "t1", title: "Call mum", status: "planned", scheduled_at: at(3, 9), duration_minutes: 60, tags: [] },
        { id: "t2", title: "Water plants", status: "planned", scheduled_at: at(3, 14), duration_minutes: 15, tags: [] },
        { id: "t3", title: "Pay rent", status: "inbox", due_on: "2026-11-04", tags: [] }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { task: vi.fn() } as unknown as Nav;
    screen = calendarScreen(store, nav);
    document.body.append(screen.el);
    await wait();

    const block = (id: string) => screen!.el.querySelector<HTMLElement>(`.block[data-ref="task:${id}"]`)!;

    block("t1").querySelector<HTMLButtonElement>("[aria-label='Mark ‘Call mum’ done']")!.click();
    await vi.waitFor(() => expect(block("t1").classList.contains("done")).toBe(true));
    expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").status).toBe("done");
    // The tick does not open the task; the rest of the block does.
    expect(nav.task).not.toHaveBeenCalled();
    block("t1").querySelector<HTMLButtonElement>("button.open")!.click();
    expect(nav.task).toHaveBeenCalledWith("t1");

    // A task due that day with no time has the same tick in the all-day row.
    screen.el.querySelector<HTMLButtonElement>(".allday .block.task [aria-label='Mark ‘Pay rent’ done']")!.click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t3").status).toBe("done"));
    expect(nav.task).toHaveBeenCalledTimes(1);
  });
});

describe("tasks moved outside the calendar", () => {
  it.each([["a week", 1168, 7]])("asks for %s once for a drop on the sidebar, its undo, and a sync that brings many tasks", async (_range, width, columns) => {
    vi.stubGlobal("ResizeObserver", class { constructor(private fn: () => void) {} observe() { this.fn(); } unobserve() {} disconnect() {} });
    const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
    const tasks = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: "planned", scheduled_at: at(3, 9 + i), duration_minutes: 60, tags: [] }));
    const server = fakeServer({ tasks });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    const blocks = () => screen!.el.querySelectorAll('.block[data-ref^="task:"]').length;
    await vi.waitFor(() => expect(blocks()).toBe(5));
    expect(screen.el.querySelectorAll(".col[data-date]").length).toBe(columns);

    const asked = async (change: () => unknown) => {
      const count = () => server.state.requests.filter((r: { path: string }) => r.path === "/calendar").length;
      const before = count();
      await change();
      await store.flush();
      await wait(50);
      return count() - before;
    };
    expect(await asked(() => moveTask(store, "t0", { kind: "inbox" }))).toBe(1);
    expect(blocks()).toBe(4);
    expect(await asked(() => undoLast())).toBe(1);
    expect(blocks()).toBe(5);

    server.state.tasks.forEach((task: { scheduled_at: string }, i: number) => {
      task.scheduled_at = at(4, 9 + i);
      (server.state.changes as unknown[]).push({ id: ++server.state.cursor, type: "Task", record_id: `t${i}`, record: { ...task }, action: "updated" });
    });
    expect(await asked(() => store.sync())).toBe(1);
    expect(screen.el.querySelectorAll('.col[data-date="2026-11-04"] .block[data-ref^="task:"]').length).toBe(5);
    store.stop();
    clientWidth.mockRestore();
  });
});

describe("calendar reload error", () => {
  it("shows a failed reload above the grid with Try again, and clears it once a retry loads", async () => {
    const server = fakeServer();
    let refuse = false;
    const fetch = ((url: string, init?: RequestInit) => refuse && new URL(url).pathname.endsWith("/calendar")
      ? Promise.resolve(new Response(JSON.stringify({ error: "Not allowed" }), { status: 403, headers: { "Content-Type": "application/json" } }))
      : server.fetch(url, init)) as typeof server.fetch;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen!.el.querySelector(".week-wrap")).not.toBeNull());

    refuse = true;
    screen.el.querySelector<HTMLButtonElement>('.stepper [aria-label^="Next "]')!.click();
    const alert = () => screen!.el.querySelector<HTMLElement>("[role=alert]");
    await vi.waitFor(() => expect(alert()?.textContent).toContain("Not allowed"));

    refuse = false;
    [...alert()!.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
    await vi.waitFor(() => expect(alert()).toBeNull());
    store.stop();
  });
});

describe("calendar while the server is slow", () => {
  // The calendar answers wait until released, oldest first.
  function slowCalendar() {
    const server = fakeServer();
    const held: (() => void)[] = [];
    let hold = false;
    const fetch = ((url: string, init?: RequestInit) => hold && new URL(url).pathname.endsWith("/calendar")
      ? new Promise<void>((r) => held.push(r)).then(() => server.fetch(url, init))
      : server.fetch(url, init)) as typeof server.fetch;
    return { server, fetch, held, holdFrom: () => { hold = true; } };
  }
  const shows = (title: string) => [...screen!.el.querySelectorAll(".block.event")].some((b) => b.textContent?.includes(title));

  it("shows the days this device kept from its last visit before the server answers", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const slow = slowCalendar();
    const first = new Store(storage, { fetch: slow.fetch });
    await first.refresh();
    first.createEvent({ title: "Kept dentist", starts_at: at(3, 9), ends_at: at(3, 10), all_day: false });
    await first.flush();
    screen = calendarScreen(first, {} as Nav);
    document.body.append(screen.el);
    await vi.waitFor(() => expect(shows("Kept dentist")).toBe(true));
    screen.dispose?.();
    await first.saveNow();
    first.stop();

    slow.holdFrom();
    const store = await Store.open(storage, { fetch: slow.fetch });
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await vi.waitFor(() => expect(shows("Kept dentist")).toBe(true));
    store.stop();
  });

  it("shows an answer while a later one for the same days, asked after a sync, is still out", async () => {
    const slow = slowCalendar();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: slow.fetch });
    await store.refresh();
    store.createEvent({ title: "Early answer", starts_at: at(3, 9), ends_at: at(3, 10), all_day: false });
    await store.flush();
    slow.holdFrom();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await vi.waitFor(() => expect(slow.held.length).toBe(1));
    await store.sync();
    await vi.waitFor(() => expect(slow.held.length).toBe(2));
    slow.held[0]();
    await vi.waitFor(() => expect(shows("Early answer")).toBe(true));
    store.stop();
  });
});

describe("event sheet delete", () => {
  it("deletes an event without asking and makes it again on Undo", async () => {
    const event = { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine", location: "Room 2", tags: ["work"] };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    await pickInForm(".event-editor", "Delete");
    expect(await closed).toBe(true);
    expect(document.querySelector(".confirm")).toBeNull();
    await store.flush();
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "DELETE" && r.path === "/calendar_events/e1")).toBe(true);

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")).toBe(true));
    const made = server.state.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")!.body as Record<string, unknown>;
    expect(made).toMatchObject({ title: "Standup", starts_at: event.starts_at, ends_at: event.ends_at, location: "Room 2", tags: ["work"] });
    store.stop();
  });
});

describe("an event and Google Calendar", () => {
  const lunch = { id: "g1", title: "Lunch", starts_at: at(3, 12), ends_at: at(3, 13), timezone: "UTC", all_day: false, source: "google", google_sync: "synced", location: "Café", meeting_url: "https://meet.example/x", tags: [], record_refs: [] };
  const open = async (shown: Record<string, unknown>, options: Record<string, unknown> = {}) => {
    const server = fakeServer({ events: [{ ...lunch }], ...options });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { event: shown as never });
    const form = await vi.waitFor(() => document.querySelector<HTMLFormElement>(".event-editor form") ?? Promise.reject(new Error("no editor")));
    const writes = () => server.state.requests
      .filter((r: { method: string; path: string }) => r.method !== "GET" && r.path.startsWith("/calendar_events"))
      .map((r: { method: string; path: string; body: unknown }) => [r.method, r.path, r.body]);
    return { server, store, closed, form, writes };
  };
  const button = (within: string, text: string) => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) => b.textContent?.trim() === text);
  const set = (id: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(id)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  afterEach(() => { document.body.innerHTML = ""; });

  it("sends only the fields changed on a Google event, and nothing when none were", async () => {
    const one = await open(lunch);
    expect(document.querySelector<HTMLInputElement>("#event-meeting_url")!.matches(":disabled")).toBe(true);
    set("#event-title", "Lunch tomorrow 3pm");
    one.form.requestSubmit();
    expect(await one.closed).toBe(true);
    await one.store.flush();
    // The title is Google's text, so its words are not read as a date.
    expect(one.writes()).toEqual([["PATCH", "/calendar_events/g1", { title: "Lunch tomorrow 3pm" }]]);
    one.store.stop();

    const two = await open(lunch);
    two.form.requestSubmit();
    expect(await two.closed).toBe(true);
    await two.store.flush();
    expect(two.writes()).toEqual([]);
    two.store.stop();
  });

  it("sends the whole time of a Google event when a part of it changed", async () => {
    const { store, closed, form, writes } = await open(lunch);
    // The end moves with the start.
    set("#event-start-date", "2026-11-04");
    form.requestSubmit();
    expect(await closed).toBe(true);
    await store.flush();
    expect(writes()).toHaveLength(1);
    expect(Object.keys(writes()[0][2] as object).sort()).toEqual(["all_day", "ends_at", "starts_at", "timezone"]);
    store.stop();
  });

  it("asks before it deletes a Google event there too, and offers no Undo", async () => {
    const { store, closed, writes } = await open(lunch);
    await pickInForm(".event-editor", "Delete");
    const question = await vi.waitFor(() => document.querySelector(".confirm") ?? Promise.reject(new Error("no question")));
    expect(question.textContent).toContain("Delete “Lunch” here and in Google Calendar?");
    expect(writes()).toEqual([]);
    button(".confirm", "Delete")!.click();
    expect(await closed).toBe(true);
    await store.flush();
    expect(writes().map(([method, path]: unknown[]) => [method, path])).toEqual([["DELETE", "/calendar_events/g1"]]);
    expect(button("#note", "Undo")).toBeUndefined();
    store.stop();
  });

  it("locks a Google event once the server says events are no longer sent", async () => {
    const { store } = await open(lunch, { events: [{ ...lunch, google_sync: undefined }] });
    await vi.waitFor(() => expect(document.querySelector("#event-title")!.matches(":disabled")).toBe(true));
    expect(await itemNames(".event-editor")).not.toContain("Delete");
    store.stop();
  });

  it.each([
    ["refused", "Google refused the last change, which is saved only here"],
    ["synced", null]
  ])("says in the sheet what Google doesn't have when the server reports %s", async (state, says) => {
    const event = { ...lunch, source: "aquamarine", meeting_url: null };
    // The sheet opens on a copy read before the server's state changed.
    const { store, form } = await open({ ...event, google_sync: state === "synced" ? "pending" : "synced" }, { events: [{ ...event, google_sync: state }] });
    if (says) await vi.waitFor(() => expect(form.textContent).toContain(says));
    else await vi.waitFor(() => expect(form.textContent).not.toContain("Google"));
    store.stop();
  });
});

describe("event sheet all-day dates", () => {
  // Stored as iCalendar stores them: midnight on the first day to midnight after the last.
  const midnight = (month: number, day: number) => new Date(2026, month - 1, day).toISOString();
  const shown = () => [document.querySelector<HTMLInputElement>("#event-start-date")!.value, document.querySelector<HTMLInputElement>("#event-end-date")?.value];

  it.each([
    { name: "one day", starts: midnight(12, 15), ends: midnight(12, 16), source: "aquamarine", days: ["2026-12-15", "2026-12-15"] },
    { name: "crossing a month", starts: midnight(11, 30), ends: midnight(12, 2), source: "aquamarine", days: ["2026-11-30", "2026-12-01"] }
  ])("shows the last day of an all-day event, $name", async ({ starts, ends, source, days }) => {
    const event = { id: "e1", title: "Away", starts_at: starts, ends_at: ends, all_day: true, source };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    void eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector("#event-start-date")).not.toBeNull());
    expect(shown()).toEqual(days);
    document.body.innerHTML = "";
    store.stop();
  });

  it("shows the days of an event with no timezone on the workspace's clock, not the calendar's", async () => {
    const event = { id: "e1", title: "Away", starts_at: "2026-12-26T13:00:00Z", ends_at: "2026-12-27T13:00:00Z", all_day: true, source: "google", timezone: null };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ events: [event], preferences: { timezone: "Australia/Sydney" } }).fetch });
    await store.refresh();
    void eventEditor(store, { event, zone: "America/New_York" });
    await vi.waitFor(() => expect(document.querySelector("#event-start-date")).not.toBeNull());
    expect(shown()).toEqual(["2026-12-27", "2026-12-27"]);
    document.body.innerHTML = "";
    store.stop();
  });

  it("saves a last day picked in the sheet as the midnight after it", async () => {
    const event = { id: "e1", title: "Away", starts_at: midnight(12, 15), ends_at: midnight(12, 16), all_day: true, source: "aquamarine" };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector("#event-end-date")).not.toBeNull());
    const end = document.querySelector<HTMLInputElement>("#event-end-date")!;
    end.value = "2026-12-16";
    end.dispatchEvent(new InputEvent("input", { bubbles: true }));
    document.querySelector<HTMLFormElement>(".event-editor form")!.requestSubmit();
    expect(await closed).toBe(true);
    await store.flush();
    const patch = server.state.requests.find((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/calendar_events/e1")!.body as Record<string, unknown>;
    expect(patch).toMatchObject({ starts_at: midnight(12, 15), ends_at: midnight(12, 17) });
    store.stop();
  });
});

async function pickMenu(path: string[]) {
  const trigger = document.querySelector<HTMLElement>(".event-editor [aria-label='More actions']")!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  for (const [i, label] of path.entries()) {
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === label) ?? Promise.reject(new Error(`no ${label}`)));
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: i < path.length - 1 ? "ArrowRight" : "Enter", bubbles: true }));
  }
}

describe("event sheet convert", () => {
  const menuItems = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((m) => m.textContent?.trim());
  it("converts an event to a note dated on its day, and Undo makes the event again and drops the note", async () => {
    const event = { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine", description: "Agenda", tags: ["work"] };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    await pickMenu(["Convert to", "Note"]);
    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/page\//));
    const made = [...store.pages.values()].find((p) => p.title === "Standup")!;
    expect(made.body).toBe(`---\ntags: [work]\ndate: 2026-11-03\n---\nAgenda\n`);
    expect(document.getElementById("note")!.textContent).toContain("Converted to note");
    await store.flush();
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "DELETE" && r.path === "/calendar_events/e1")).toBe(true);

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")).toBe(true));
    const remade = server.state.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")!.body as Record<string, unknown>;
    expect(remade).toMatchObject({ title: "Standup", starts_at: event.starts_at, description: "Agenda" });
    const note = store.pages.get(store.serverId(made.id));
    expect(!note || !!note.archived_at).toBe(true);
    location.hash = "";
    store.stop();
  });

  // Another device's subtask makes the server refuse the task's delete.
  it.each([
    ["loses neither when the page reloads before the task's delete is answered", "reload", ["event"], ""],
    ["changes nothing when the server refuses the delete", "given", ["task"], "This was edited after the change, so undo would lose that edit."],
    ["keeps both when the event can't go again after such a refusal", "stuck", ["event", "task"], "Can't delete this event"],
    ["keeps both when the server refuses the delete after a reload offline", "given later", ["event", "task"], "This was edited after the change, so undo would lose that edit."],
    ["keeps the task when the server refuses the event", "refused", ["task"], "Can't save this event"],
    ["keeps the task when the server refuses the event after a reload offline", "refused later", ["task"], "Can't save this event"],
    ["keeps the task not sent yet when the server refuses the event", "refused unsent", ["task"], "Can't save this event"],
    ["keeps the task not sent yet when the server refuses the event after a reload offline", "refused unsent later", ["task"], "Can't save this event"]
  ])("converts an event to a task, and Undo %s", async (_, how, left, says) => {
    clearUndo();
    const event = { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine", description: "Agenda", tags: ["work"], record_refs: ["aquamarine/note-p1"], timezone: "Europe/Oslo" };
    const server = fakeServer({ events: [event], tasks: [] });
    const refuses: Record<string, string> = {};
    let hang = false;
    const fetch: typeof server.fetch = (url: string, init: { method?: string } = {}) => {
      const request = `${init.method ?? "GET"} ${new URL(url).pathname.split("/").slice(3, 4)}`;
      if (hang && request === "DELETE tasks") return new Promise(() => {});
      if (refuses[request] && !server.state.down) return Promise.resolve(Response.json({ error: refuses[request] }, { status: 422 }));
      return server.fetch(url, init);
    };
    const session = memoryStorage();
    const told = (s: Store) => s.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
    let store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch, session });
    told(store);
    await store.refresh();
    // The write ahead of the task keeps it from being tried.
    const unsent = how.includes("unsent");
    server.state.down = unsent;
    if (unsent) await store.createProject({ name: "Home" });
    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    await pickMenu(["Convert to", "Task"]);
    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Converted to task"));
    await store.flush();
    expect([server.state.events, server.state.tasks.length]).toEqual(unsent ? [[event], 0] : [[], 1]);

    const later = unsent || how.endsWith("later");
    const refuse = () => {
      if (how.startsWith("refused")) refuses["POST calendar_events"] = "Can't save this event";
      else if (how !== "reload") server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: server.state.tasks[0].id });
      if (how === "stuck") refuses["DELETE calendar_events"] = "Can't delete this event";
    };
    server.state.down = later;
    hang = how === "reload";
    if (!later) refuse();
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    if (hang) await vi.waitFor(() => expect(store.tasks.size).toBe(0));
    else if (later) await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Undone"));
    else await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain(says));
    if (hang || later) {
      const reload = how !== "refused unsent";
      if (reload) {
        await store.saveNow();
        store.stop();
      }
      hang = false;
      server.state.down = false;
      refuse();
      if (reload) {
        store = new Store(store.storage, { fetch, session });
        told(store);
      }
      await store.refresh();
    }
    await store.flush();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain(says));
    expect([...server.state.events.map(() => "event"), ...server.state.tasks.filter((t: { parent_id?: string }) => !t.parent_id).map(() => "task")]).toEqual(left);
    const { id: _id, source: _source, ...fields } = event;
    if (left.includes("event")) expect(server.state.events).toMatchObject([fields]);
    if (left.includes("task")) expect([...store.tasks.values()].map((t) => t.title)).toContain("Standup");
    [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Cancel")?.click();
    store.stop();
  });

  it("offers only Copy for an event from a connected calendar, including as an event made here", async () => {
    const event = { id: "e2", title: "Dentist", starts_at: at(3, 13), ends_at: at(3, 14), all_day: false, source: "google", task_id: null };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { event });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    await pickMenu(["Copy as"]);
    await vi.waitFor(() => expect(menuItems()).toEqual(["Copy as", "Task", "Event", "Note"]));
    const copyAsEvent = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Event")!;
    copyAsEvent.focus();
    copyAsEvent.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(await closed).toBe(true);
    // The copy opens in a sheet whose fields can be edited.
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".event-editor #event-title")?.disabled).toBe(false));
    await store.flush();
    const made = server.state.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")!.body as Record<string, unknown>;
    expect(made).toMatchObject({ title: "Dentist", starts_at: event.starts_at, ends_at: event.ends_at });
    expect([made.source ?? "aquamarine", made.extension_id, made.task_id]).toEqual(["aquamarine", undefined, undefined]);
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "DELETE" || r.path === "/calendar_events/e2")).toBe(false);
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(document.querySelector(".event-editor")).toBeNull());
    store.stop();
  });
});

describe("repeating events", () => {
  // A class every Tuesday and Thursday from 3 November, and the one of
  // Thursday 5 November moved to the Friday.
  const lecture = { id: "e1", title: "CS101", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine", recurrence: "FREQ=WEEKLY;BYDAY=TU,TH", excluded_dates: ["2026-11-05"], updated_at: "2026-10-20T09:00:00.000Z" };
  const moved = { id: "e2", title: "CS101", starts_at: at(6, 14), ends_at: at(6, 15), all_day: false, source: "aquamarine", series_id: "e1", original_date: "2026-11-05" };
  const requests = (server: ReturnType<typeof fakeServer>, method: string) => server.state.requests
    .filter((r: { method: string; path: string }) => r.method === method && r.path.startsWith("/calendar_events"))
    .map((r: { path: string; body: unknown }) => [r.path, r.body]);
  const open = async (occurrence: Record<string, unknown>) => {
    const server = fakeServer({ events: [{ ...lecture }, { ...moved }] });
    const session = memoryStorage();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch, session });
    await store.refresh();
    const closed = eventEditor(store, { event: occurrence as never });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    return { server, store, session, closed };
  };
  const button = (within: string, text: string) => [...document.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) => b.textContent?.includes(text))!;
  const pick = async (label: string) => {
    await vi.waitFor(() => expect(document.querySelector(".confirm")).not.toBeNull());
    const options = [...document.querySelectorAll<HTMLLabelElement>(".confirm label")];
    options.find((l) => l.textContent?.trim() === label)!.querySelector("input")!.click();
    document.querySelector<HTMLFormElement>(".confirm form")!.requestSubmit();
  };
  // The class of Tuesday 10 November, as the calendar draws it.
  const tenth = { ...lecture, starts_at: at(10, 10), ends_at: at(10, 11), series_starts_at: lecture.starts_at, series_ends_at: lecture.ends_at };

  it("deletes one class by skipping its day, and Undo brings it back", async () => {
    const { server, store, closed } = await open(tenth);
    await pickInForm(".event-editor", "Delete");
    await pick("This event");
    expect(await closed).toBe(true);
    await store.flush();
    expect(requests(server, "DELETE")).toEqual([]);
    expect(requests(server, "PATCH")).toEqual([["/calendar_events/e1", { excluded_dates: ["2026-11-05", "2026-11-10"], base_updated_at: lecture.updated_at }]]);

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05"]);
    store.stop();
  });

  // Another device or the AI saves `days` as the skipped ones.
  const skipElsewhere = (server: ReturnType<typeof fakeServer>, days: string[]) =>
    Object.assign(server.state.events[0], { excluded_dates: days, updated_at: new Date(Date.parse(server.state.events[0].updated_at) + 1).toISOString() });
  const remove = async () => {
    await pickInForm(".event-editor", "Delete");
    await pick("This event");
  };
  const change = async () => {
    button(".event-editor .te-add", "Location").click();
    type("event-location", "Room 9");
    button(".event-editor", "Save").click();
    await pick("This event");
  };

  it.each([
    ["deleted", remove, false, false, ["2026-11-05", "2026-11-10", "2026-11-17"]],
    ["changed", change, false, false, ["2026-11-05", "2026-11-10", "2026-11-17"]],
    ["deleted offline, sent after a reload", remove, true, false, ["2026-11-05", "2026-11-10", "2026-11-17"]],
    ["changed offline, sent after a reload", change, true, false, ["2026-11-05", "2026-11-10", "2026-11-17"]],
    ["deleted and brought back", remove, false, true, ["2026-11-05", "2026-11-17"]],
    ["deleted and brought back offline, sent after a reload", remove, true, true, ["2026-11-05", "2026-11-17"]]
  ])("keeps a day skipped on another device when one class is %s", async (_, act, offline, undo, left) => {
    clearUndo();
    const opened = await open(tenth);
    const { server, session, closed } = opened;
    let { store } = opened;
    // This device last read the class before the other's change.
    skipElsewhere(server, ["2026-11-05", "2026-11-17"]);
    server.state.down = offline;
    await act();
    expect(await closed).toBe(true);
    await store.flush();
    if (undo) document.querySelector<HTMLButtonElement>("#note button")!.click();
    await store.flush();
    if (offline) {
      await store.saveNow();
      store.stop();
      store = new Store(store.storage, { fetch: server.fetch, session });
      store.restore();
      server.state.down = false;
      await store.flush();
    }
    expect(server.state.events[0].excluded_dates).toEqual(left);
    expect(server.state.events.filter((e: { location?: string }) => e.location === "Room 9")).toHaveLength(act === change ? 1 : 0);
    store.stop();
  });

  it("skips a day once that another device skipped too, and Undo brings it back", async () => {
    clearUndo();
    const { server, store, closed } = await open(tenth);
    skipElsewhere(server, ["2026-11-05", "2026-11-10"]);
    await remove();
    await closed;
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05", "2026-11-10"]);
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05"]);
    store.stop();
  });

  // The notes in `server`, and the event that links each.
  const meetingNotes = (server: ReturnType<typeof fakeServer>) => server.state.pages
    .filter((p: { kind: string; title: string }) => p.kind === "page" && p.title.startsWith("CS101"))
    .map((p: { id: string; title: string }) => [p.title, server.state.events.filter((e: CalendarEvent) => e.record_refs?.includes(`aquamarine/note-${p.id}`)).map((e: CalendarEvent) => e.original_date)]);
  const addNotes = async () => {
    button(".event-editor .te-add", "Meeting notes").click();
    await vi.waitFor(() => expect(document.querySelector("#event-meeting")).not.toBeNull());
  };

  it.each([
    ["has another day", "", "CS101 every friday", "2026-11-13"],
    ["is new", null, "CS101 every tuesday", "2026-11-10"]
  ])("puts the meeting notes on one class of a rule that %s", async (_, was, words, day) => {
    const { server, store, closed } = await open(was === null ? { ...tenth, recurrence: null, series_starts_at: undefined, series_ends_at: undefined } : tenth);
    await addNotes();
    type("event-title", words);
    await vi.waitFor(() => expect(document.querySelector(".event-editor")!.textContent).toContain("Saved as"));
    button(".event-editor", "Save").click();
    if (was !== null) await pick("All events");
    await closed;
    await store.flush();
    expect(server.state.events[0].excluded_dates).toContain(day);
    expect(server.state.events.slice(2).map((e: CalendarEvent) => e.original_date)).toEqual([day]);
    expect(meetingNotes(server)).toEqual([[expect.any(String), [day]]]);
    store.stop();
  });

  it.each([
    ["makes no meeting notes", ""],
    ["keeps meeting notes written offline", "Bring the lab sheet"]
  ])("%s for a class that was deleted meanwhile", async (_, written) => {
    const { server, store, closed } = await open(tenth);
    await addNotes();
    server.state.events.length = 0;
    server.state.down = true;
    button(".event-editor", "Save").click();
    await closed;
    await store.flush();
    const note = [...store.pages.values()].find((p) => p.kind === "page" && p.title?.startsWith("CS101"))!;
    if (written) await store.updatePage(note.id, { body: written });
    await store.flush();
    server.state.down = false;
    await store.flush();
    const bodies = server.state.pages.filter((p: { title: string }) => p.title.startsWith("CS101")).map((p: { body: string }) => p.body);
    expect(bodies).toEqual(written ? [written] : []);
    expect(store.pages.has(note.id)).toBe(!!written);
    store.stop();
  });

  it("gives meeting notes made again after a delete another id", async () => {
    const { meetingNote } = await import("../src/meeting_notes");
    const { store, closed } = await open(tenth);
    const first = await meetingNote(store, tenth as CalendarEvent, []);
    const again = await meetingNote(store, { ...tenth, updated_at: "2026-11-03T10:00:00.000Z" } as CalendarEvent, []);
    expect((await meetingNote(store, tenth as CalendarEvent, [])).id).toBe(first.id);
    expect(again.id).not.toBe(first.id);
    expect(again.event).not.toBe(first.event);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await closed;
    store.stop();
  });

  it("skips both days of two classes changed offline in a row", async () => {
    const { server, store, closed } = await open(tenth);
    server.state.down = true;
    await change();
    await closed;
    const next = eventEditor(store, { event: { ...tenth, starts_at: at(12, 10), ends_at: at(12, 11) } });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    await change();
    await next;
    await store.flush();
    server.state.down = false;
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05", "2026-11-10", "2026-11-12"]);
    expect(server.state.events.slice(2).map((e: CalendarEvent) => e.original_date)).toEqual(["2026-11-10", "2026-11-12"]);
    store.stop();
  });

  it.each([
    ["once", 1, ["2026-11-05", "2026-11-10", "2026-11-17"]],
    ["each time, until the next sync", 2, ["2026-11-05", "2026-11-10", "2026-11-17", "2026-11-19"]]
  ])("skips a day of a class saved elsewhere between the read and the write %s", async (_, times, left) => {
    const { server, store, closed } = await open(tenth);
    const days = ["2026-11-17", "2026-11-19"].slice(0, times);
    const send = store.api.updateEvent.bind(store.api);
    vi.spyOn(store.api, "updateEvent").mockImplementation((...args) => {
      const day = days.shift();
      if (day) skipElsewhere(server, [...server.state.events[0].excluded_dates, day]);
      return send(...args);
    });
    await change();
    await closed;
    await store.flush();
    if (times === 2) {
      // Neither goes without the other.
      expect(store.pending).toBe(2);
      await store.flush();
    }
    expect(server.state.events[0].excluded_dates).toEqual(left);
    expect(server.state.events).toHaveLength(3);
    store.stop();
  });

  it.each([
    ["deleted on another device", 404],
    ["that skips as many days as it can", 422]
  ])("makes no event in place of a class of an event %s", async (_, status) => {
    const { server, store, closed } = await open(tenth);
    if (status === 404) server.state.events = [];
    else vi.spyOn(store.api, "updateEvent").mockRejectedValue(new ApiError(422, "Excluded dates must be at most 500 YYYY-MM-DD dates"));
    const refused: string[] = [];
    store.addEventListener("refused", (e) => refused.push((e as CustomEvent).detail));
    await change();
    await closed;
    await store.flush();
    expect(refused).toHaveLength(1);
    expect(requests(server, "POST")).toEqual([]);
    expect(store.pending).toBe(0);
    store.stop();
  });

  it.each([
    ["before it", false, ["2026-11-05", "2026-11-17", "2026-11-19"]],
    ["before one that the server refuses", true, ["2026-11-05", "2026-11-10", "2026-11-17", "2026-11-19"]],
    ["before one made offline that the server refuses later", "later", ["2026-11-05", "2026-11-17", "2026-11-19"]]
  ])("keeps a day skipped on another device when Undo brings back one converted class: skipped %s", async (_, refused, left) => {
    clearUndo();
    const { server, store, closed } = await open(tenth);
    const skipped = () => server.state.events[0].excluded_dates;
    // This device last read the class before either of the other's changes.
    server.state.events[0].excluded_dates = ["2026-11-05", "2026-11-17"];
    await pickMenu(["Convert to", "Task"]);
    await pick("This event");
    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Converted to task"));
    await store.flush();
    expect(skipped()).toEqual(["2026-11-05", "2026-11-10", "2026-11-17"]);
    server.state.events[0].excluded_dates = [...skipped(), "2026-11-19"];
    if (refused) server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: server.state.tasks.at(-1).id });
    server.state.down = refused === "later";
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain(refused === true ? "This was edited after the change" : "Undone"));
    server.state.down = false;
    await store.flush();
    await vi.waitFor(() => expect(skipped()).toEqual(left));
    expect(server.state.tasks.some((t: { title: string }) => t.title === "CS101")).toBe(!!refused);
    [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Cancel")?.click();
    store.stop();
  });

  it("keeps the event's converted days out of the calendar while offline, after a reload too, and Undo brings back only its own", async () => {
    clearUndo();
    const server = fakeServer({ events: [{ ...lecture }] });
    const on = (date: number) => ({ starts_at: at(date, 10), ends_at: at(date, 11), series_starts_at: lecture.starts_at, series_ends_at: lecture.ends_at });
    // The server answers each day of the series that isn't skipped.
    const fetch: typeof server.fetch = async (url: string, init: { method?: string } = {}) => {
      const answer = await server.fetch(url, init);
      if (new URL(url).pathname !== "/api/v1/calendar") return answer;
      const calendar = await answer.json();
      const event = server.state.events[0];
      for (const day of calendar.days) if ([10, 12, 17, 19].some((d) => day.date === `2026-11-${d}`) && !event.excluded_dates.includes(day.date)) day.events = [{ ...event, ...on(Number(day.date.slice(-2))) }];
      return Response.json(calendar);
    };
    const session = memoryStorage();
    let store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch, session });
    await store.refresh();
    const days = async () => (await store.calendar("2026-11-09", "2026-11-20")).days.filter((d) => d.events.length).map((d) => d.date);
    expect(await days()).toEqual(["2026-11-10", "2026-11-12", "2026-11-17", "2026-11-19"]);
    server.state.down = true;
    const convert = async (date: number) => {
      const event = { ...lecture, ...on(date) };
      const converted = convertRecord(store, { kind: "event", event: event as never }, "task", "convert");
      await pick("This event");
      expect(await converted).toBe(true);
      await vi.waitFor(() => expect(document.querySelector(".confirm")).toBeNull());
    };
    await convert(10);
    await convert(12);
    expect(await days()).toEqual(["2026-11-17", "2026-11-19"]);
    await store.saveNow();
    store.stop();
    store = new Store(store.storage, { fetch, session });
    store.restore();
    await store.refresh().catch(() => {});
    expect(await days()).toEqual(["2026-11-17", "2026-11-19"]);
    await convert(17);
    expect(await days()).toEqual(["2026-11-19"]);
    store.skipDay("e1", "2026-11-10", false);
    expect(await days()).toEqual(["2026-11-10", "2026-11-19"]);
    server.state.down = false;
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05", "2026-11-12", "2026-11-17"]);
    expect(await days()).toEqual(["2026-11-10", "2026-11-19"]);
    for (const b of document.querySelectorAll<HTMLButtonElement>(".task-editor button")) if (b.getAttribute("aria-label") === "Cancel") b.click();
    store.stop();
  });

  it("keeps the new task and says why when Undo finds the event deleted on another device", async () => {
    clearUndo();
    const { server, store, closed } = await open(tenth);
    await pickMenu(["Convert to", "Task"]);
    await pick("This event");
    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Converted to task"));
    await store.flush();
    server.state.events = [];
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("The original was already deleted."));
    expect(server.state.tasks.some((t: { title: string }) => t.title === "CS101")).toBe(true);
    [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Cancel")?.click();
    store.stop();
  });

  it.each([
    ["All events, including 1 changed one", [], []],
    ["All events, but keep 1 changed one", [["/calendar_events/e2", { series_id: null, original_date: null }]], ["e2"]]
  ])("names the moved class when every class is deleted: %s", async (label, patches, left) => {
    const { server, store, closed } = await open(tenth);
    await pickInForm(".event-editor", "Delete");
    await pick(label);
    expect(await closed).toBe(true);
    await store.flush();
    expect(requests(server, "PATCH")).toEqual(patches);
    expect(requests(server, "DELETE").map((r: unknown[]) => r[0])).toEqual(["/calendar_events/e1"]);
    expect(server.state.events.map((e: { id: string }) => e.id)).toEqual(left);
    store.stop();
  });

  it("makes the moved class again with the classes on Undo", async () => {
    const { server, store, closed } = await open(tenth);
    await pickInForm(".event-editor", "Delete");
    await pick("All events, including 1 changed one");
    await closed;
    await store.flush();
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(server.state.events).toHaveLength(2));
    const [again, changed] = server.state.events;
    expect(again).toMatchObject({ title: "CS101", starts_at: lecture.starts_at, recurrence: lecture.recurrence, excluded_dates: ["2026-11-05"] });
    expect(changed).toMatchObject({ starts_at: moved.starts_at, series_id: again.id, original_date: "2026-11-05" });
    store.stop();
  });

  it("saves a change to one class as an event in its place", async () => {
    const { server, store, closed } = await open(tenth);
    button(".event-editor .te-add", "Location").click();
    const place = document.querySelector<HTMLInputElement>(".event-editor #event-location")!;
    place.value = "Room 9";
    place.dispatchEvent(new Event("input", { bubbles: true }));
    button(".event-editor", "Save").click();
    await pick("This event");
    expect(await closed).toBe(true);
    await store.flush();
    expect(server.state.events[0].excluded_dates).toEqual(["2026-11-05", "2026-11-10"]);
    expect(requests(server, "POST")[0][1]).toMatchObject({ title: "CS101", location: "Room 9", starts_at: tenth.starts_at, recurrence: null, series_id: "e1", original_date: "2026-11-10" });
    store.stop();
  });

  const type = (id: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(`.event-editor #${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it.each([
    ["This event", "FREQ=WEEKLY;BYDAY=TU,TH", { recurrence: null, series_id: "e1", original_date: "2026-11-10" }],
    ["This and following events", "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261109", { recurrence: "FREQ=WEEKLY;BYDAY=WE,FR" }]
  ])("moves a class to the next day for: %s", async (label, kept, made) => {
    const { server, store, closed } = await open(tenth);
    type("event-start-date", "2026-11-11");
    button(".event-editor", "Save").click();
    await pick(label);
    expect(await closed).toBe(true);
    await store.flush();
    expect(server.state.events.find((e: { id: string }) => e.id === "e1")).toMatchObject({ recurrence: kept });
    expect(requests(server, "POST")[0][1]).toMatchObject({ starts_at: at(11, 10), ...made });
    store.stop();
  });

  it("does not read a saved title again on a save that leaves it alone", async () => {
    // The fake parser takes "#work" out of a title, as the server takes "Weekly" out for a repeat.
    const review = { id: "e3", title: "Weekly review #work", starts_at: at(4, 9), ends_at: at(4, 10), all_day: false, source: "aquamarine" };
    const { server, store, closed } = await open(review);
    button(".event-editor .te-add", "Location").click();
    type("event-location", "Room 9");
    button(".event-editor", "Save").click();
    expect(await closed).toBe(true);
    await store.flush();
    expect(requests(server, "PATCH")).toEqual([["/calendar_events/e3", expect.objectContaining({ title: "Weekly review #work", recurrence: null })]]);
    store.stop();
  });

  it("gives a class moved earlier to the event that takes over from this class on", async () => {
    // Opened on Tuesday 3 November, before the class that was moved.
    const first = { ...lecture, series_starts_at: lecture.starts_at, series_ends_at: lecture.ends_at };
    const { server, store, closed } = await open({ ...first, starts_at: at(5, 10), ends_at: at(5, 11), excluded_dates: [] });
    button(".event-editor .te-add", "Location").click();
    const place = document.querySelector<HTMLInputElement>(".event-editor #event-location")!;
    place.value = "Room 9";
    place.dispatchEvent(new Event("input", { bubbles: true }));
    button(".event-editor", "Save").click();
    await pick("This and following events");
    expect(await closed).toBe(true);
    await store.flush();
    const made = server.state.events.find((e: { location?: string }) => e.location === "Room 9");
    expect(made).toMatchObject({ recurrence: "FREQ=WEEKLY;BYDAY=TU,TH", starts_at: at(5, 10) });
    expect(server.state.events.find((e: { id: string }) => e.id === "e1")).toMatchObject({ recurrence: "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261104" });
    expect(server.state.events.find((e: { id: string }) => e.id === "e2")).toMatchObject({ series_id: made.id, original_date: "2026-11-05" });
    store.stop();
  });
});

describe("event sheet in an hour the clocks skip", () => {
  // Sydney's clocks go from 02:00 to 03:00 on Sunday 4 October 2026.
  const open = async () => {
    const server = fakeServer({ preferences: { timezone: "Australia/Sydney" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { title: "Gym", start: new Date("2026-10-03T14:00:00Z"), end: new Date("2026-10-03T15:00:00Z"), zone: "Australia/Sydney", parseTitle: false });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    return { server, store, closed };
  };
  const type = (id: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(`.event-editor #${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const day = () => document.querySelector<HTMLInputElement>("#event-start-date")!.value;
  const said = () => document.querySelector(".event-editor .erow [role=status]")!.textContent;

  // `moved` is the day a Save stops at once to show, before the next one saves.
  it.each([
    { name: "an event moves an hour on and keeps its length", more: [], moved: null, starts_at: "2026-10-03T16:30:00.000Z", ends_at: "2026-10-03T17:00:00.000Z" },
    { name: "a repeating event starts a week later", more: [["event-repeat", "WEEKLY"]],moved: "Sun 11 Oct", starts_at: "2026-10-10T15:30:00.000Z", ends_at: "2026-10-10T16:00:00.000Z" },
    { name: "an event that repeats on Mondays has its first at the typed time", more: [["event-title", "Gym every monday"]], moved: "Mon 5 Oct", starts_at: "2026-10-04T15:30:00.000Z", ends_at: "2026-10-04T16:00:00.000Z" }
  ])("$name", async ({ more, moved, starts_at, ends_at }) => {
    const { server, store, closed } = await open();
    const made = () => server.state.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events");
    const save = () => document.querySelector<HTMLFormElement>(".event-editor form")!.requestSubmit();
    for (const [id, value] of more) type(id, value);
    type("event-start-time", "02:30");
    type("event-end-time", "03:00");
    if (moved) {
      // A press on Save from the time field.
      window.dispatchEvent(new Event("pointerdown"));
      document.querySelector("#event-end-time")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      save();
      await vi.waitFor(() => expect(said()).toBe(`Moved to ${moved} because of a clock change`));
      await store.flush();
      expect(made()).toBeUndefined();
    }
    save();
    expect(await closed).toBe(true);
    await store.flush();
    expect(made()!.body).toMatchObject({ starts_at, ends_at });
    store.stop();
  });

  it("moves a repeat's date once its skipped time is typed in full, and back when the repeat goes", async () => {
    const { store } = await open();
    const typeTime = (value: string) => {
      const input = document.querySelector<HTMLInputElement>("#event-start-time")!;
      input.focus();
      type("event-start-time", value);
      return input;
    };
    type("event-repeat", "WEEKLY");
    typeTime("2");
    expect(day()).toBe("2026-10-04");
    typeTime("2pm").blur();
    expect([day(), said()]).toEqual(["2026-10-04", ""]);
    typeTime("2:30am").blur();
    expect([day(), said()]).toEqual(["2026-10-11", "Moved to Sun 11 Oct because of a clock change"]);
    type("event-repeat", "");
    expect([day(), said()]).toEqual(["2026-10-04", ""]);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });

  it("keeps a day picked by hand after the move", async () => {
    const { store } = await open();
    const leave = () => document.querySelector("#event-start-time")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    type("event-start-time", "02:30");
    type("event-repeat", "WEEKLY");
    expect(day()).toBe("2026-10-11");
    type("event-start-date", "2026-10-18");
    expect(said()).toBe("");
    type("event-start-date", "2026-10-11");
    type("event-start-time", "09:00");
    leave();
    expect([day(), said()]).toEqual(["2026-10-11", ""]);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });

  it("starts a repeat typed in the title on the first day that has its time", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-01T00:00:00Z") });
    const { store } = await open();
    type("event-title", "Gym every sunday 2:30am");
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#event-start-time")!.value).toBe("02:30"));
    expect([day(), said()]).toEqual(["2026-10-11", "Moved to Sun 11 Oct because of a clock change"]);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });
});

describe("event sheet title", () => {
  it.each([false, true])("events encrypted: %s; the typed title is read on the device and never sent to be parsed", async (encrypted) => {
    // The title's clock time is read in the workspace's zone, the editor's too.
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = (_extension: string, collection: string) => encrypted && collection === "calendar_events";
    void eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    const title = document.querySelector<HTMLInputElement>(".event-editor #event-title")!;
    title.value = "Lunch with Sam tomorrow at 1pm";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#event-start-time")!.value).toBe("13:00"));
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/parse")).toEqual([]);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });

  it("says why events can't be saved on open, without Not saved before anything was typed", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const problem = "This device doesn't have the key for this workspace's encrypted calendar events, so it can't save them. Approve it from the desktop app in Settings > Encryption.";
    vi.spyOn(store, "writeBlocked").mockResolvedValue(problem);
    void eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" });
    const alert = await vi.waitFor(() => document.querySelector<HTMLElement>(".event-editor .form-error") ?? Promise.reject(new Error("no notice")));
    expect(alert.firstChild!.textContent).toBe(problem);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });
});

describe("the day New event starts on", () => {
  let store: Store;
  afterEach(() => {
    document.body.innerHTML = "";
    store.stop();
  });

  const show = async (server: ReturnType<typeof fakeServer>, settings: CalendarSettings, date: string) => {
    store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = mountScreen(() => <CalendarView store={store} nav={{} as Nav} date={date} settings={{ get: () => settings, set: () => {} }} />, "page wide calendar-page");
    document.body.append(screen.el);
  };
  const newEventStart = async () => {
    [...screen!.el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("New event"))!.click();
    const input = (id: string) => document.querySelector<HTMLInputElement>(`.event-editor #${id}`);
    await vi.waitFor(() => expect(input("event-start-date")).not.toBeNull());
    return [input("event-start-date")!.value, input("event-start-time")!.value];
  };

  // Today is Tue 3 Nov 2026.
  it.each<{ name: string; settings: CalendarSettings; date: string; day: string }>([
    { name: "a week away from today", settings: { mode: "week" }, date: "2026-11-12", day: "2026-11-09" },
    { name: "a week with today in it", settings: { mode: "week" }, date: "2026-11-05", day: "2026-11-03" }
  ])("$name: $day", async ({ settings, date, day }) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    await show(fakeServer({ preferences: { timezone: "UTC", work_start: "08:30" } }), settings, date);
    await vi.waitFor(() => expect(screen!.el.querySelector(`.col[data-date="${day}"]`)).not.toBeNull());
    expect(await newEventStart()).toEqual([day, "08:30"]);
  });

  it("the new day once midnight passes offline", async () => {
    // The clock beforeEach set has no intervals.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-11-03T23:58:00Z") });
    const server = fakeServer({ preferences: { timezone: "UTC", work_start: "08:30" } });
    await show(server, { mode: "week" }, "2026-11-03");
    await vi.waitFor(() => expect(screen!.el.querySelector('.col[data-date="2026-11-04"]')).not.toBeNull());
    server.state.down = true;
    vi.advanceTimersByTime(3 * 60000);
    expect(await newEventStart()).toEqual(["2026-11-04", "08:30"]);
  });

  it("the new day in the workspace's zone when Calendar opens offline after midnight", async () => {
    // 23:58 on 3 November in Auckland, 13 hours ahead of UTC.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:58:00Z") });
    const server = fakeServer({ preferences: { timezone: "Pacific/Auckland", work_start: "08:30" } });
    store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.today?.date).toBe("2026-11-03");
    server.state.down = true;
    vi.setSystemTime(new Date("2026-11-03T11:01:00Z"));
    screen = mountScreen(() => <CalendarView store={store} nav={{} as Nav} settings={{ get: () => ({ mode: "day" }), set: () => {} }} />, "page wide calendar-page");
    document.body.append(screen.el);
    expect(await newEventStart()).toEqual(["2026-11-04", "08:30"]);
  });
});

describe("the all-day row", () => {
  // Monday 21 to Sunday 27 December 2026, or the week in the case.
  const midnight = (day: string, zone: string) => instant(day, 0, 0, zone).toISOString();
  const saved = (days: [string, string], timezone: string, extra: Partial<CalendarEvent> = {}) =>
    ({ title: "Away", all_day: true, timezone, starts_at: midnight(days[0], timezone), ends_at: midnight(days[1], timezone), ...extra });
  it.each<{ name: string; home?: string; shown: string; event: Partial<CalendarEvent>; days: string[] }>([
    { name: "west of the event's zone", shown: "America/New_York", event: saved(["2026-12-23", "2026-12-24"], "Australia/Sydney"), days: ["2026-12-23"] },
    { name: "east of it", shown: "Australia/Sydney", event: saved(["2026-12-23", "2026-12-24"], "America/New_York"), days: ["2026-12-23"] },
    { name: "a day ahead of it", shown: "Pacific/Kiritimati", event: saved(["2026-12-23", "2026-12-24"], "Etc/GMT+12"), days: ["2026-12-23"] },
    { name: "with no zone, in the workspace's", home: "Pacific/Kiritimati", shown: "America/New_York", event: { ...saved(["2026-12-23", "2026-12-24"], "Pacific/Kiritimati"), timezone: null }, days: ["2026-12-23"] },
    { name: "repeating with no zone", home: "Pacific/Kiritimati", shown: "America/New_York", event: { ...saved(["2000-12-23", "2000-12-24"], "Pacific/Kiritimati"), timezone: null, recurrence: "yearly" }, days: ["2026-12-23"] },
    { name: "several days, past both ends of the week", shown: "America/New_York", event: saved(["2026-12-20", "2026-12-29"], "Australia/Sydney"), days: [21, 22, 23, 24, 25, 26, 27].map((d) => `2026-12-${d}`) },
    { name: "last on the first day shown", shown: "Australia/Sydney", event: saved(["2026-12-20", "2026-12-22"], "America/New_York"), days: ["2026-12-21"] },
    { name: "first on the last day shown", shown: "America/New_York", event: saved(["2026-12-27", "2026-12-30"], "Australia/Sydney"), days: ["2026-12-27"] },
    { name: "the day before the first shown", shown: "Australia/Sydney", event: saved(["2026-12-20", "2026-12-21"], "America/New_York"), days: [] },
    { name: "an end saved as its start", shown: "America/New_York", event: saved(["2026-12-23", "2026-12-23"], "Australia/Sydney"), days: ["2026-12-23"] },
    { name: "daily over a clock change", shown: "America/New_York", event: saved(["2026-04-04", "2026-04-05"], "Australia/Sydney", { recurrence: "FREQ=DAILY;COUNT=2" }), days: ["2026-04-04", "2026-04-05"] }
  ])("shows an event made here on its own days: $name", async ({ home = "Australia/Sydney", shown, event, days }) => {
    const server = fakeServer({ preferences: { timezone: home } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const [from, to] = event.starts_at! < "2026-04-10" && event.starts_at! > "2026" ? ["2026-03-30", "2026-04-05"] : ["2026-12-21", "2026-12-27"];
    await store.calendar(from, to, shown);
    server.state.down = true;
    store.createEvent(event);
    screen = mountScreen(() => <CalendarView store={store} nav={{} as Nav} date={from} settings={{ get: () => ({ mode: "week", zone: shown }), set: () => {} }} />, "page wide calendar-page");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen!.el.querySelectorAll(".allday, .col")).not.toHaveLength(0));
    await wait();
    const drawn = [...screen.el.querySelectorAll(".allday")].flatMap((d, i) => (d.textContent?.includes("Away") ? [addDays(from, i)] : []));
    expect(drawn).toEqual(days);

    // Once saved, the copy kept for offline has it on the same days.
    server.state.down = false;
    await store.flush();
    server.state.down = true;
    const kept = store.keptCalendar(from, to, shown)!;
    expect(kept.days.filter((d) => d.events.length).map((d) => d.date)).toEqual(days);
    store.stop();
  });

  it("shows three items a day and +N more, which lists all of them and keeps the focus through a sync", async () => {
    const away = (n: number) => ({ id: `a${n}`, title: `Away ${n}`, starts_at: "2026-11-03", ends_at: "2026-11-03", all_day: true, source: "aquamarine", tags: [] });
    const server = fakeServer({ events: [1, 2, 3, 4, 5, 6, 7, 8].map(away) });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();
    const titles = (el: Element) => [...el.querySelectorAll(".block")].map((b) => b.textContent);

    const day = [...screen.el.querySelectorAll(".allday")].find((d) => d.textContent?.includes("Away"))!;
    expect(titles(day)).toEqual(["Away 1", "Away 2", "Away 3"]);
    const more = day.querySelector<HTMLButtonElement>(".allday-more")!;
    expect([more.textContent, more.getAttribute("aria-label")]).toEqual(["+5 more", "5 more all-day items on Tue 3 Nov"]);
    more.click();
    const list = await vi.waitFor(() => document.querySelector(".allday-list") ?? Promise.reject(new Error("no list")));
    expect(titles(list)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Away ${n}`));

    // A sync that brings a ninth leaves the list open and the focus where it was.
    const second = list.querySelectorAll<HTMLButtonElement>(".block")[1];
    second.focus();
    store.createEvent({ title: "Away 9", starts_at: "2026-11-03", ends_at: "2026-11-03", all_day: true });
    await store.flush();
    await store.refresh();
    await vi.waitFor(() => expect(titles(document.querySelector(".allday-list")!)).toHaveLength(9));
    expect(document.activeElement).toBe(second);
    store.stop();
  });
});

describe("the calendar on an e-ink display", () => {
  afterEach(() => saveEink(false));

  it("keeps each hour at least 56px high with Fit day and pages the hours that do not fit", async () => {
    // 600 px for the hours row holds 10 hours; the workday has 11.
    // The grid also covers the current hour, so it is 10:00 on the device.
    vi.setSystemTime(at(3, 10));
    vi.stubGlobal("ResizeObserver", class { constructor(private fn: (entries: unknown[]) => void) {} observe(target: Element) { this.fn([{ target, contentRect: { width: 1168, height: 900 } }]); } unobserve() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1168);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    saveEink(true);
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    const labels = () => [...screen!.el.querySelectorAll<HTMLElement>(".gutter .hour")].map((h) => [h.textContent, parseFloat(h.style.height) >= 56]);
    const bar = await vi.waitFor(() => screen!.el.querySelector<HTMLElement>(".page-bar") ?? Promise.reject(new Error("no page bar")));
    const [earlier, later] = [...bar.querySelectorAll("button")];
    expect(labels()).toHaveLength(10);
    expect(labels().every(([, tall]) => tall)).toBe(true);
    expect([earlier.disabled, later.disabled]).toEqual([true, false]);
    const first = labels()[0][0];

    later.click();
    await vi.waitFor(() => expect(labels()).toHaveLength(1));
    expect(labels()[0][0]).not.toBe(first);
    expect([earlier.disabled, later.disabled]).toEqual([false, true]);
    vi.restoreAllMocks();
    store.stop();
  });
});

describe("weekly notes", () => {
  it("makes the week's note once, in Weekly notes, from the Weekly note template", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Weekly note", body: "# Week of {{date}}", template: true, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const made = await store.weeklyPageFor("2026-11-02");
    expect(made.title).toBe("2026-W45");
    expect(made.body).toBe("# Week of 2026-11-02");
    expect(store.pages.get(made.parent_id!)?.title).toBe("Weekly notes");
    expect((await store.weeklyPageFor("2026-11-02")).id).toBe(made.id);
    store.stop();
  });
});

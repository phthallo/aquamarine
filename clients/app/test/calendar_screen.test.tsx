// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { calendarScreen, eventEditor } from "../src/screens/calendar";
import type { Nav, Screen } from "../src/screens/shell";
import { keysFor } from "../src/collection_keys";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
// The fake server's workspace date is 2026-11-03.
const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();

let screen: Screen | null = null;
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => {
  screen?.dispose?.();
  screen = null;
  vi.unstubAllGlobals();
});

describe("calendar screen", () => {
  it("moves an event dragged to another day, keeping its length, and leaves connected, extension and yearly events where they are", async () => {
    const server = fakeServer({
      events: [
        { id: "e1", title: "Standup", starts_at: at(3, 10), ends_at: at(3, 11), all_day: false, source: "aquamarine" },
        { id: "e2", title: "Dentist", starts_at: at(3, 13), ends_at: at(3, 14), all_day: false, source: "google" },
        { id: "e3", title: "Dinner", starts_at: at(3, 18), ends_at: at(3, 19), all_day: false, source: "aquamarine", extension_id: "recipes", record_id: "r1" },
        { id: "e4", title: "Call home", starts_at: at(3, 20), ends_at: at(3, 21), all_day: false, source: "aquamarine", recurrence: "yearly" }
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

    for (const id of ["e2", "e3", "e4"]) await drag(id);
    expect(patches()).toEqual([]);

    await drag("e1");
    expect(patches().map((r: { path: string }) => r.path)).toEqual(["/calendar_events/e1"]);
    const { starts_at, ends_at } = patches()[0].body as { starts_at: string; ends_at: string };
    expect(new Date(starts_at).getDate()).toBe(4);
    expect(new Date(ends_at).getTime() - new Date(starts_at).getTime()).toBe(3600000);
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
    expect(alert()!.compareDocumentPosition(screen.el.querySelector(".week-wrap")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    refuse = false;
    [...alert()!.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
    await vi.waitFor(() => expect(alert()).toBeNull());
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
    [...document.querySelectorAll<HTMLButtonElement>(".event-editor button")].find((b) => b.textContent?.includes("Delete"))!.click();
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

describe("event sheet title", () => {
  it.each([[false, 1], [true, 0]])("events encrypted: %s; the server parses the typed title %i times",async (encrypted, parses) => {
    const server = fakeServer();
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
    await wait(400);
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/parse")).toHaveLength(parses);
    document.querySelector(".event-editor")?.remove();
    store.stop();
  });
});

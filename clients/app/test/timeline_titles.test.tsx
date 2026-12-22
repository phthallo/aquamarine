// @vitest-environment jsdom
// Where a saved view's timeline writes each title: in its bar, or beside a
// bar that is too short for it.
import { describe, it, expect, vi, afterEach } from "vitest";
import { within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import type { Nav } from "../src/screens/shell";
import { savedViewScreen } from "../src/views/generic/screen";
import { createView } from "../src/views/generic/saved";

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

// Each row as drawn, with the bar in brackets. A bar that goes on past the
// days shown has a dash for that bracket.
const rows = (el: Element) => [...el.querySelectorAll(".gview-lane")].map((lane) =>
  [...lane.querySelector("button")!.children].map((part) => {
    const has = (name: string) => part.classList.contains(name);
    return has("gview-bar") ? `${has("cut-start") ? "-" : "["}${part.textContent}${has("cut-end") ? "-" : "]"}` : part.textContent;
  }).join(" "));

describe("timeline titles", () => {
  it("sit beside a bar too short for them, on the side with room, and move when the width changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T09:00:00") });
    let width = 700;
    const observers = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe() { observers.add(this.cb); queueMicrotask(this.cb); }
      disconnect() { observers.delete(this.cb); }
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width, height: 600 }) as DOMRect);
    // 10px a letter.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({ measureText: (text: string) => ({ width: text.length * 10 }) })) as never);

    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ today: "2026-12-22", tasks: [
      { id: "a", title: "Chapter 3", status: "planned", position: 1, tags: [], scheduled_at: "2026-12-18T09:00:00", due_on: "2026-12-29" },
      { id: "b", title: "Call Grandma", status: "done", position: 2, tags: [], scheduled_at: "2026-12-22T09:00:00" },
      { id: "c", title: "Return library books", status: "planned", position: 3, tags: [], scheduled_at: "2027-01-15T09:00:00", due_on: "2027-01-20" }
    ] }).fetch });
    await store.refresh();
    const view = createView(store, { name: "Thesis", source: { kind: "tasks" }, kind: "timeline", date: "scheduled_at", end: "due_on", filter: { status: "all" } })!;
    const screen = savedViewScreen(store, {} as Nav, view.id);
    await settle();

    // Four weeks of 25px days.
    expect(rows(screen.el)).toEqual(["-Chapter 3]", "[] Call Grandma", "Return library books [-"]);
    // The dates and "done" are only drawn, so the names say them.
    for (const name of ["Chapter 3, 18 to 29 Dec", "Call Grandma, 22 Dec, done", "Return library books, 15 to 20 Jan 2027"]) within(screen.el).getByRole("button", { name });

    width = 7000;
    for (const run of observers) run();
    await settle();
    expect(rows(screen.el)).toEqual(["-Chapter 3]", "[Call Grandma]", "[Return library books-"]);
    screen.dispose();
  });
});

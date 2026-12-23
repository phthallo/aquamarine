// @vitest-environment jsdom
// The order of a day's items in the Calendar widget's month.
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, within } from "@solidjs/testing-library";
import { Dynamic } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { widgetByKind } from "../src/screens/widgets";
import type { Nav } from "../src/screens/shell";
import { preload } from "./preload";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => preload("screens/pane_widgets"));
afterEach(() => { document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.useRealTimers(); });

const event = (id: string, title: string, hour: string, all_day = false) =>
  ({ id, title, all_day, starts_at: `2026-12-22T${hour}:00Z`, ends_at: `2026-12-22T${hour}:30Z`, source: "aquamarine" });
const task = (id: string, title: string, at: Record<string, string>) => ({ id, title, status: "planned", tags: [], ...at });

const ORDER = ["Holiday", "Standup", "Dentist", "Lunch", "Call", "Review", "Water plants"];

describe("a day's items in the calendar widget", () => {
  it.each([
    ["list under the month", "medium" as const, ".cal-agenda .title"],
    ["day of a full tile", "full" as const, ".cal-item"]
  ])("go all-day first, then by start time, then those with no time, in the %s", async (_name, size, selector) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T07:00:00Z") });
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width: size === "full" ? 900 : 500, height: 1100 }) as DOMRect; queueMicrotask(this.cb); }
      disconnect() {}
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({
      today: "2026-12-22",
      preferences: { timezone: "UTC", time_format: "12h" },
      // The fake server files events by this machine's day, so every hour is
      // on 22 Dec from UTC to Sydney.
      events: [event("e2", "Dentist", "09:00"), event("e3", "Review", "12:00"), event("e1", "Holiday", "00:00", true)],
      tasks: [
        task("t0", "Water plants", { due_on: "2026-12-22" }),
        task("t3", "Call", { scheduled_at: "2026-12-22T11:30:00Z" }),
        task("t2", "Lunch", { scheduled_at: "2026-12-22T10:30:00Z" }),
        task("t1", "Standup", { scheduled_at: "2026-12-22T08:00:00Z" })
      ]
    }).fetch });
    await store.refresh();
    const head = document.createElement("header");
    const { container, unmount } = render(() => (
      <Dynamic component={widgetByKind("calendar")!.component} store={store} nav={{ open: vi.fn() } as unknown as Nav} config={{ kind: "calendar" }}
        view={() => ({ route: "today", pageId: null })} tools={{ save: vi.fn() }} size={() => size} head={() => head} />
    ));
    await wait();
    expect([...container.querySelectorAll(selector)].map((el) => el.textContent)).toEqual(ORDER);
    if (size === "medium") {
      // The day shows once, and every row's name still says it.
      expect([...container.querySelectorAll(".cal-agenda .day")].map((el) => el.textContent)).toEqual(["Tue 22", ...ORDER.slice(1).map(() => "")]);
      for (const title of ORDER) within(container).getByRole("button", { name: new RegExp(`^Tue 22 ${title}`) });
      within(container).getByRole("button", { name: "Tue 22 Dec 2026, 7 items" });
    } else {
      within(container).getByRole("button", { name: `Tue 22 Dec 2026, ${ORDER.join(", ")}` });
    }
    unmount();
    store.stop();
  });
});

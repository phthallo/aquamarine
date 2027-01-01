import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { todayScreen } from "../src/screens/today";
import type { Nav } from "../src/screens/shell";
import { clearUndo, undoLast } from "../src/notify";
import { fakeServer, memoryStorage } from "./fake_server.js";

const DAY = "2026-11-03";
const at = (time: string, day = DAY) => `${day}T${time}:00.000Z`;

describe("Move later", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(at("10:00")));
  });
  afterEach(() => { vi.useRealTimers(); clearUndo(); document.body.innerHTML = ""; });

  it("moves only today's time of what repeats, leaves a feed's event, and puts all back with one undo", async () => {
    const server = fakeServer({
      today: DAY, preferences: { timezone: "UTC" },
      tasks: [
        { id: "daily", title: "Water plants", status: "planned", position: 1, tags: [], recurrence: "daily", scheduled_at: at("14:00"), duration_minutes: 30 },
        { id: "late", title: "Late call", status: "planned", position: 2, tags: [], scheduled_at: at("23:20"), duration_minutes: 30 }
      ],
      events: [
        { id: "series", title: "Standup", starts_at: at("12:00"), ends_at: at("12:30"), recurrence: "FREQ=DAILY", source: "aquamarine", series_starts_at: at("12:00", "2026-11-01"), series_ends_at: at("12:30", "2026-11-01") },
        { id: "fed", title: "Choir practice", starts_at: at("17:30"), ends_at: at("19:30"), source: "feed", read_only: true, feed: { id: "f", name: "Choir", colour: "purple" } }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const updateTask = vi.spyOn(store, "updateTask"), skipDay = vi.spyOn(store, "skipDay"), createEvent = vi.spyOn(store, "createEvent"), updateEvent = vi.spyOn(store, "updateEvent"), deleteEvent = vi.spyOn(store, "deleteEvent");
    const view = todayScreen(store, { go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn(), openTab: vi.fn() } as unknown as Nav);
    document.body.append(view.el);

    await vi.waitFor(async () => {
      if (!screen.queryByRole("menuitem", { name: "Move later" })) fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
      expect(screen.getByRole("menuitem", { name: "Move later" })).toBeTruthy();
    });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Move later" }), { key: "Enter" });
    const press = await screen.findByRole("button", { name: "Move 2" });
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Choir practice/ }).disabled).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Late call/ }).disabled).toBe(true);
    fireEvent.click(press);
    await screen.findByText("Moved 2 by 30 min", { selector: "#note" });

    expect(updateTask.mock.calls).toEqual([["daily", { scheduled_at: at("14:30"), this_one_only: true }]]);
    expect(skipDay.mock.calls).toEqual([["series", DAY, true]]);
    expect(createEvent.mock.calls[0]![0]).toMatchObject({ starts_at: at("12:30"), ends_at: at("13:00"), recurrence: null, series_id: "series", original_date: DAY });
    await undoLast();
    expect(updateTask.mock.calls.at(-1)).toEqual(["daily", { scheduled_at: at("14:00"), this_one_only: true }]);
    expect(skipDay.mock.calls.at(-1)).toEqual(["series", DAY, false]);
    expect(deleteEvent).toHaveBeenCalledTimes(1);
    expect(updateEvent).not.toHaveBeenCalled();
    view.dispose!();
    store.stop();
  });
});

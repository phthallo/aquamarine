import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { holdsWords } from "../src/store/shared";
import { datePhrases, dailyNotesOn } from "../src/date_phrases";
import { occurrencesIn } from "../src/recurrence";
import { capture, watchCrashes } from "../src/crash_report";
import { crashReports } from "../src/crash_queue";
import { wasmReady } from "../src/wasm";
import type { Calendar, CalendarEvent } from "../src/types";
import { memoryStorage } from "./fake_server.js";

// The WebAssembly loads while the app draws. Its functions throw until it
// has, as the real module's do, and it loads when the test says so.
const held = vi.hoisted(() => {
  let open = () => {};
  const ready = new Promise<void>((r) => { open = r; });
  return { ready, loaded: false, open: () => open() };
});
vi.mock("../src/wasm/aquamarine_wasm.js", async (original) => {
  const wasm = await original<Record<string, unknown> & { initSync: (o: { module: Buffer }) => void }>();
  wasm.initSync({ module: readFileSync(resolve(__dirname, "../src/wasm/aquamarine_wasm_bg.wasm")) });
  const guarded = Object.fromEntries(Object.entries(wasm).map(([name, f]) => [name, typeof f !== "function" ? f : (...args: unknown[]) => {
    if (!held.loaded) throw new Error(`${name} called before the WebAssembly loaded`);
    return (f as (...a: unknown[]) => unknown)(...args);
  }]));
  return { ...guarded, default: () => held.ready.then(() => { held.loaded = true; }) };
});

const daily: CalendarEvent = {
  id: "e1", source: "aquamarine", title: "Standup", starts_at: "2026-12-15T12:00:00Z", ends_at: "2026-12-15T12:15:00Z",
  timezone: "UTC", recurrence: "FREQ=DAILY"
} as CalendarEvent;
const days = ["2026-12-15", "2026-12-16", "2026-12-17"];
const calendar: Calendar = { from: days[0], to: days[2], today: days[0], hours: [], days: days.map((date) => ({ date, events: [], scheduled: [], due: [] })) };
const shown = (store: Store, id: string) => store.withPendingEvents(calendar).days.flatMap((d) => d.events.filter((e) => e.id === id).map((e) => e.starts_at.slice(0, 10)));

describe("the app before its WebAssembly has loaded", () => {
  it("reads nothing, holds writes, and fills in once it loads", async () => {
    let consent: "granted" | null = "granted";
    watchCrashes({ consent: () => consent, pagesSealed: () => false });
    const store = new Store(memoryStorage());
    let changes = 0;
    store.addEventListener("change", () => changes++);

    expect(datePhrases("lunch on friday", "2026-12-15")).toEqual([]);
    expect(dailyNotesOn("15 december", ["2026-12-15"])).toEqual([]);
    expect(occurrencesIn(daily, days[0], days[2])).toEqual([]);
    expect([holdsWords("stickers", "Stickers"), holdsWords("stickers", "Sticker")]).toEqual([true, false]);
    const { id: _, ...attrs } = daily;
    const made = store.createEvent(attrs);
    expect(shown(store, made)).toEqual([]);
    store.today = { date: days[0], scheduled: [], due: [], overdue: [], events: [daily], routines: [], inbox_count: 0, next_task: null };
    store.updateEvent(daily.id, { title: "Daily standup" });
    expect(store.today.events.map((e) => e.title)).toEqual(["Standup"]);
    capture(new Error("failed before the WebAssembly loaded"));
    expect(crashReports().waiting).toEqual([]);

    changes = 0;
    held.open();
    await wasmReady;
    await Promise.resolve();

    expect(changes).toBeGreaterThan(0);
    expect(shown(store, made)).toEqual(days);
    expect(store.today.events.map((e) => [e.id, e.title, Date.parse(e.starts_at)])).toEqual([[daily.id, "Daily standup", Date.parse(daily.starts_at)]]);
    expect(datePhrases("lunch on friday", "2026-12-15").map((p) => p.date)).toEqual(["2026-12-18"]);
    expect(dailyNotesOn("15 december", ["2026-12-15"])).toEqual([0]);
    expect(holdsWords("stickers", "Sticker")).toBe(true);
    expect(crashReports().waiting).toHaveLength(1);
    consent = null;
  });
});

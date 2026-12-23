import { afterEach, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { memoryStorage } from "../src/store/shared";
import { routeDestination } from "../src/task_drop";

afterEach(() => { vi.useRealTimers(); });

it("takes a task dropped on Today to the workspace's day before the day has loaded", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T10:30:00Z"));
  const store = new Store(memoryStorage());
  const dayIn = (timezone: string) => {
    store.me = { account: { preferences: { timezone } } } as unknown as Store["me"];
    return routeDestination("today", store);
  };
  // 14 hours ahead of UTC and 11 behind, so one of them is on another day
  // than this device whatever its zone.
  expect(dayIn("Pacific/Kiritimati")).toEqual({ kind: "day", date: "2026-11-04" });
  expect(dayIn("Pacific/Pago_Pago")).toEqual({ kind: "day", date: "2026-11-02" });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addDays } from "../src/calendar";
import { datePhrases } from "../src/date_phrases";
import { isoDate } from "../src/format";
import { localStamp, makeRecord } from "../src/screens/suggest_records";
import { Store } from "../src/store";
import { renderTemplate } from "../src/store/shared";
import { dayOf, instant } from "../src/zone";
import { fakeServer, memoryStorage } from "./fake_server.js";

const now = new Date("2026-12-10T11:00:00Z");
// One of them is on another day than this device, wherever the test runs.
const zone = ["Pacific/Kiritimati", "Etc/GMT+12"].find((z) => dayOf(now, z) !== isoDate(now))!;

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now }); });
afterEach(() => { vi.useRealTimers(); });

it("saves the workspace's day, not the device's, and the next one after its midnight", async () => {
  const server = fakeServer({ preferences: { timezone: zone } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const today = dayOf(now, zone);
  const tomorrow = () => datePhrases("call mum tomorrow").find((p) => p.date)!.date;

  expect(tomorrow()).toBe(addDays(today, 1));
  expect(renderTemplate("{{date}}", "")).toBe(today);

  const made = await makeRecord(store, "task", { title: "Call mum", scheduled_at: `${today}T23:30` }, null);
  const saved = store.tasks.get(store.serverId(made!.id))!.scheduled_at;
  expect(Date.parse(saved!)).toBe(instant(today, 23, 30, zone).getTime());
  expect(localStamp(saved)).toBe(`${today}T23:30`);
  const offline = (store as unknown as { localCalendar(from: string, to: string): { days: { date: string; scheduled: { title: string }[] }[] } }).localCalendar(addDays(today, -1), addDays(today, 1));
  expect(offline.days.filter((d) => d.scheduled.length).map((d) => d.date)).toEqual([today]);

  vi.setSystemTime(instant(today, 24, 1, zone));
  expect(tomorrow()).toBe(addDays(today, 2));
});

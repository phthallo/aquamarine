import { describe, it, expect } from "vitest";
import { activeMinutesByHour, byApp, clipSpans, minutesByHour } from "../src/activity_log";
import type { Store } from "../src/store";

const at = (iso: string) => Date.parse(iso);
const span = (app: string, from: string, to: string, title?: string) => ({ app, start: at(from), end: at(to), ...(title ? { title } : {}) });

describe("activity log", () => {
  it("cuts spans to the range and sums minutes per app, with its top titles", () => {
    const spans = clipSpans([
      span("code", "2026-12-19T08:30:00Z", "2026-12-19T10:00:00Z", "focus.tsx"),
      span("org.mozilla.firefox", "2026-12-19T10:00:00Z", "2026-12-19T10:20:00Z"),
      span("code", "2026-12-19T10:20:00Z", "2026-12-19T10:50:00Z", "lib.rs"),
      span("slack", "2026-12-19T10:50:00Z", "2026-12-19T10:50:20Z")
    ], at("2026-12-19T09:00:00Z"), at("2026-12-19T11:00:00Z"));
    expect(byApp(spans)).toEqual([
      { app: "Code", minutes: 90, titles: [{ title: "focus.tsx", minutes: 60 }, { title: "lib.rs", minutes: 30 }] },
      { app: "Firefox", minutes: 20, titles: [] }
    ]);
  });

  it("counts active minutes per hour in the workspace's zone, split at the hour", () => {
    // 22:40 to 00:10 in Adelaide (+10:30): 20 min at 22, 60 at 23, 10 at 0.
    const hours = minutesByHour([span("code", "2026-12-19T12:10:00Z", "2026-12-19T13:40:00Z", "secret.txt")], "Australia/Adelaide");
    expect(hours.length).toBe(24);
    expect([hours[22], hours[23], hours[0]]).toEqual([20, 60, 10]);
    expect(hours.reduce((a, b) => a + b, 0)).toBe(90);
  });

  it("gives Best hours an empty list outside the desktop app", async () => {
    expect(await activeMinutesByHour({} as Store, 0, Date.now())).toEqual([]);
  });
});

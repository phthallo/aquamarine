// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { serverStatsScreen } from "../src/screens/server_stats";
import type { Store } from "../src/store";

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

describe("the sign-ups chart on server stats", () => {
  it("draws a bar for every day of the range when the server has rows for only some", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-17T10:00:00Z"), toFake: ["Date"] });
    const day = { workspaces: 0, onboarded: 0, daily_active: 1, active_by_platform: {} };
    const api = {
      adminStats: async () => ({
        small_count: 5, signups: 5, weekly_active: 1, monthly_active: 1,
        retention_week_1: null, retention_week_4: null, sealed_workspaces: 0,
        consent: { granted: 0, declined: 0, unasked: 0 },
        days: [{ ...day, day: "2026-12-10", signups: 1 }, { ...day, day: "2026-12-17", signups: 4 }],
      }),
      adminCrashes: async () => ({ groups: [] }),
      adminSignups: async () => ({ open: true, requests: [] }),
      launchList: async () => ({ count: 0, enabled: false }),
    };
    const { el } = serverStatsScreen({ api } as unknown as Store);
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelectorAll(".stats-bars > i").length).toBe(30));
    const heights = [...el.querySelectorAll<HTMLElement>(".stats-bars > i")].map((b) => b.style.height);
    expect(heights.at(-1)).toBe("100%");
    expect(heights.at(-8)).toBe("25%");
    expect(heights.filter((h) => h === "0%").length).toBe(28);
  });
});

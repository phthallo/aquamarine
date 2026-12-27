// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { serverStatsScreen } from "../src/screens/server_stats";
import type { Store } from "../src/store";
import type { RecurringJob } from "../src/types";

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

describe("the sign-ups chart on server stats", () => {
  it("draws a bar for every day of the range when the server has rows for only some", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-17T10:00:00Z"), toFake: ["Date"] });
    const day = { workspaces: 0, onboarded: 0, daily_active: 1, active_by_platform: {} };
    const api = {
      adminStats: async () => ({
        small_count: 5, signups: 5, weekly_active: 1, monthly_active: 1,
        retention_week_1: null, retention_week_4: null, sealed_workspaces: 0,
        consent: { granted: 0, declined: 0, unasked: 0 }, recurring: [],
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

describe("the recurring jobs on server stats", () => {
  const stats = {
    small_count: 5, days: [], signups: 0, weekly_active: 0, monthly_active: 0,
    retention_week_1: null, retention_week_4: null, sealed_workspaces: 3,
    consent: { granted: 0, declined: 0, unasked: 0 },
  };
  const screen = (recurring?: RecurringJob[]) => {
    const api = {
      adminStats: async () => ({ ...stats, ...(recurring && { recurring }) }),
      adminCrashes: async () => ({ groups: [] }),
      adminSignups: async () => ({ open: true, requests: [] }),
      launchList: async () => ({ count: 0, enabled: false }),
    };
    const { el } = serverStatsScreen({ api } as unknown as Store);
    document.body.append(el);
    return el;
  };

  it("lists those that stopped first, with the last success and how the last try failed", async () => {
    const worked = new Date(Date.now() - 5 * 60_000).toISOString();
    const el = screen([
      { name: "Sending of reminders", last_succeeded_at: worked, last_failure: "error", stopped: false },
      { name: "A", last_succeeded_at: null, last_failure: null, stopped: true },
      { name: "B", last_succeeded_at: worked, last_failure: "error", stopped: true },
      { name: "C", last_succeeded_at: worked, last_failure: "timeout", stopped: true },
      { name: "D", last_succeeded_at: worked, last_failure: "panic", stopped: true },
      { name: "E", last_succeeded_at: null, last_failure: "interrupted", stopped: true },
    ]);
    const group = await vi.waitFor(() => {
      const found = [...el.querySelectorAll(".group")].find((g) => g.querySelector("h2")?.textContent === "Recurring jobs");
      expect(found).toBeTruthy();
      return found!;
    });
    expect([...group.querySelectorAll(".row")].map((r) => [r.querySelector("label")!.textContent, r.querySelector(".hint")!.textContent, r.querySelector(".chip")?.textContent])).toEqual([
      ["A", "No success recorded yet", "Stopped"],
      ["B", "Last worked 5 min ago, last try ended with an error", "Stopped"],
      ["C", "Last worked 5 min ago, last try took too long", "Stopped"],
      ["D", "Last worked 5 min ago, last try crashed", "Stopped"],
      ["E", "No success recorded yet, last try was cut off when the server stopped", "Stopped"],
      ["Sending of reminders", "Last worked 5 min ago", undefined],
    ]);
  });

  it("shows the numbers of an older server, which sends no jobs", async () => {
    const el = screen();
    await vi.waitFor(() => expect(el.textContent).toContain("3 workspaces with encrypted notes"));
    expect(el.textContent).not.toContain("Recurring jobs");
  });
});

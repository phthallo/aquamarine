// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { serverStatsScreen } from "../src/screens/server_stats";
import type { Store } from "../src/store";

afterEach(() => { document.body.innerHTML = ""; });

describe("the recurring jobs on server stats", () => {
  const stats = {
    small_count: 5, days: [], signups: 0, weekly_active: 0, monthly_active: 0,
    retention_week_1: null, retention_week_4: null, sealed_workspaces: 3,
    consent: { granted: 0, declined: 0, unasked: 0 },
  };
  const screen = () => {
    const api = {
      adminStats: async () => stats,
      adminCrashes: async () => ({ groups: [] }),
      adminSignups: async () => ({ open: true, requests: [] }),
      launchList: async () => ({ count: 0, enabled: false }),
    };
    const { el } = serverStatsScreen({ api } as unknown as Store);
    document.body.append(el);
    return el;
  };

  it("shows the numbers of an older server, which sends no jobs", async () => {
    const el = screen();
    await vi.waitFor(() => expect(el.textContent).toContain("3 workspaces with encrypted notes"));
    expect(el.textContent).not.toContain("Recurring jobs");
  });
});

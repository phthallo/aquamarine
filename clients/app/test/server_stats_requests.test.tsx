// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { serverStatsScreen } from "../src/screens/server_stats";
import type { Store } from "../src/store";

afterEach(() => { document.body.innerHTML = ""; });

const request = (n: number) => ({ id: `r${n}`, email: `person${n}@unimelb.edu.au`, note: null, verified: true, approved_at: null, created_at: "2026-12-16T00:00:00Z" });

function mount(count: number) {
  const api = {
    adminStats: () => new Promise(() => {}),
    adminCrashes: async () => ({ groups: [] }),
    adminSignups: async () => ({ open: false, requests: Array.from({ length: count }, (_, i) => request(i)) }),
    approveAccessRequest: async () => {},
    launchList: async () => ({ count: 0, max: 10_000, enabled: false }),
  };
  const { el } = serverStatsScreen({ api } as unknown as Store);
  document.body.append(el);
  return el;
}
const approveButtons = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Approve");
const named = (el: HTMLElement, name: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === name)!;

describe("access requests on server stats", () => {
  it("moves focus to the next request after Approve, and to the heading after the last", async () => {
    const el = mount(2);
    await vi.waitFor(() => expect(approveButtons(el).length).toBe(2));

    named(el, "Approve person0@unimelb.edu.au").click();
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Approve person1@unimelb.edu.au"));

    named(el, "Approve person1@unimelb.edu.au").click();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Access requests"));
  });

  it("shows the first three waiting requests until Show all", async () => {
    const el = mount(5);
    await vi.waitFor(() => expect(approveButtons(el).length).toBe(3));
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Show all 5")!.click();
    await vi.waitFor(() => expect(approveButtons(el).length).toBe(5));
  });
});

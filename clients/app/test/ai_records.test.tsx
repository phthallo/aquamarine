// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import type { AiRecordItem } from "../src/types";
import { Records } from "../src/screens/ai_records";
import { fakeServer, memoryStorage } from "./fake_server.js";

const TODAY = "2026-12-24";
const item = (id: string, changes: Partial<AiRecordItem> = {}): AiRecordItem => ({ kind: "task", id, title: id, when: null, all_day: true, status: "inbox", ...changes });

async function show(items: AiRecordItem[], tasks: Record<string, unknown>[] = [], events: Record<string, unknown>[] = []) {
  const server = fakeServer({ today: TODAY, tasks, events });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
  render(() => <Records store={store} nav={nav} block={{ type: "records", title: "Left to do", empty: null, items }} />);
  return nav;
}
const rows = () => [...document.querySelectorAll(".ai-ref")].map((r) => [...r.querySelectorAll(".t, .when, .why")].map((e) => e.textContent).join(" | "));

afterEach(cleanup);

describe("records under an answer", () => {
  it("shows the five most urgent first and the rest on request", async () => {
    await show([
      item("Sweep up", { status: "done", when: "2026-12-20" }),
      item("Buy tape"),
      item("Print posters", { when: "2026-12-25" }),
      item("Kickoff call", { kind: "event", all_day: false, when: "2026-12-24T15:00:00" }),
      item("Book hall", { when: "2026-12-23" }),
      item("Send pack", { when: "2026-12-21" }),
      item("Order food", { when: "2026-12-24" }),
    ]);
    const first = ["Send pack", "Book hall", "Order food", "Kickoff call", "Print posters"];
    const names = () => rows().map((r) => r.split(" | ")[0]);
    expect(names()).toEqual(first);
    expect(rows().filter((r) => r.includes("Overdue")).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
    expect(names()).toEqual([...first, "Buy tape", "Sweep up"]);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(names()).toEqual(first);
  });

  it("follows a task as it is now, so one moved or finished since the answer is not overdue", async () => {
    await show(
      [item("t1", { title: "Send pack", when: "2026-12-21" }), item("t2", { title: "Book hall", when: "2026-12-22" })],
      [
        { id: "t1", title: "Send pack", status: "inbox", due_on: TODAY, position: 1, tags: [] },
        { id: "t2", title: "Book hall", status: "done", due_on: "2026-12-22", position: 2, tags: [] },
      ],
    );
    expect(rows()[0]).toBe("Send pack | today");
    expect(rows()[1]).toMatch(/^Book hall/);
    expect(document.body.textContent).not.toContain("Overdue");
  });

  it("reads the title of an event that the server no longer keeps, near or far, from the event", async () => {
    const event = (id: string, day: string, title: string | null) => ({ id, title, locked: title === null, starts_at: `${day}T10:00:00Z`, ends_at: `${day}T11:00:00Z`, all_day: false, tags: [] });
    await show(
      ["e1", "e2", "e3", "gone"].map((id) => item(id, { kind: "event", title: null, when: TODAY })),
      [],
      [event("e1", TODAY, "Kickoff call"), event("e2", "2027-06-01", "Camp"), event("e3", TODAY, null)],
    );
    await vi.waitFor(() => expect(rows()).toEqual(["Kickoff call | today", "Camp | today", "Untitled | today", "Untitled | today"]));
  });
});

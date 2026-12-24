// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import type { AiRecordItem } from "../src/types";
import { foldReply, Records } from "../src/screens/ai_records";
import { fakeServer, memoryStorage } from "./fake_server.js";

const TODAY = "2026-12-24";
const item = (id: string, changes: Partial<AiRecordItem> = {}): AiRecordItem => ({ kind: "task", id, title: id, when: null, all_day: true, status: "inbox", ...changes });

async function show(items: AiRecordItem[], tasks: Record<string, unknown>[] = []) {
  const server = fakeServer({ today: TODAY, tasks });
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

  it("gives a person a row with the reason they are in the list", async () => {
    await show([item("Mira", { kind: "person", status: null, reason: "check-in due today" })]);
    expect(rows()).toEqual(["Mira | check-in due today"]);
  });
});

describe("a long reply", () => {
  const points = ["Two things block the print run.", "- Theo has no pack", "- The hall is unpaid", "- Nobody has the banner"];
  const sentence = "The brief asks for forty seats and a projector. ";
  it.each([
    ["a sentence and three points stay whole", points.join("\n"), points.join("\n")],
    ["a fifth line folds at the line before it", [...points, "- Ask Mira"].join("\n"), points.join("\n")],
    ["blank lines are not counted", points.join("\n\n"), points.join("\n\n")],
    ["one long line folds after a whole sentence", sentence.repeat(9).trim(), sentence.repeat(7).trim()],
    ["a sentence too long to fold is cut between words", "stickers ".repeat(60).trim(), `${"stickers ".repeat(39)}stickers…`],
    ["a short introduction takes the first sentences after it along", `Here is the brief:\n\n${sentence.repeat(9)}`, `Here is the brief:\n\n${sentence.repeat(7).trim()}`],
    ["a sentence that answers stands without the paragraph after it", `${sentence.repeat(2)}\n${sentence.repeat(9)}`, sentence.repeat(2).trim()],
  ])("%s", (_name, text, want) => expect(foldReply(text)).toBe(want));

  it("folds sooner in a small card with buttons", () => {
    expect(foldReply(points.slice(0, 2).join("\n"), true)).toBe(points.slice(0, 2).join("\n"));
    expect(foldReply(points.join("\n"), true)).toBe(points.slice(0, 2).join("\n"));
    expect(foldReply(sentence.repeat(4), true)).toBe(sentence.repeat(3).trim());
  });
});

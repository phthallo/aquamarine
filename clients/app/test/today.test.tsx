// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import { normalizeDashboard } from "../src/today_dashboard";
import type { Nav } from "../src/screens/shell";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const titles = (root: ParentNode) => [...root.querySelectorAll(".dashboard .card > header h2")].map((h) => h.textContent);
const card = (root: ParentNode, title: string) => [...root.querySelectorAll<HTMLElement>(".dashboard .card")].find((c) => c.querySelector("h2")?.textContent === title)!;
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;

const tasks = [
  { id: "t1", title: "Done today", status: "done", due_on: "2026-11-03", completed_at: "2026-11-03T12:00:00Z", tags: [] },
  { id: "t2", title: "Still due", status: "planned", due_on: "2026-11-03", tags: [] },
  { id: "t3", title: "Late", status: "planned", due_on: "2026-11-01", tags: [] }
];

async function mount() {
  const server = fakeServer({ tasks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn() } as unknown as Nav);
  document.body.append(screen.el);
  await wait();
  return { server, store, screen };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("today dashboard", () => {
  it("shows the default cards with a summary of today's tasks", async () => {
    // The fake server's day; completing a task stamps the current time.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T15:00:00Z") });
    const { store, screen } = await mount();
    expect(titles(screen.el)).toEqual(["Task summary", "Next up", "Schedule", "Due today", "Overdue", "Routines", "This week"]);
    const summary = card(screen.el, "Task summary");
    expect(summary.querySelector(".big")!.textContent).toBe("1 of 2 done");
    expect(summary.querySelector(".count.warn b")!.textContent).toBe("1");

    await store.completeTask("t2");
    await wait();
    expect(summary.querySelector(".big")!.textContent).toBe("2 of 2 done");
    screen.dispose();
    store.stop();
  });

  it("saves cards moved, removed and added in edit mode", async () => {
    const { server, store, screen } = await mount();
    button(screen.el, "Edit").click();
    await wait();
    button(card(screen.el, "Task summary"), "Move later").click();
    await wait();
    button(card(screen.el, "Overdue"), "Remove card").click();
    await wait();
    button(screen.el, "Add card").click();
    await wait();
    button(screen.el.querySelector(".card-picker")!, "Counts").click();
    await wait(50);

    const expected = ["Next up", "Task summary", "Schedule", "Due today", "Routines", "This week", "Counts"];
    expect(titles(screen.el)).toEqual(expected);
    const saved = server.me.account.preferences.today_dashboard as { cards: { kind: string }[] };
    expect(saved.cards.map((c) => c.kind)).toEqual(["next", "summary", "schedule", "due", "routines", "week", "counts"]);
    screen.dispose();
    store.stop();
  });

  it("falls back to the default cards for a missing or malformed saved dashboard", () => {
    const kinds = (raw: unknown) => normalizeDashboard(raw).cards.map((c) => c.kind);
    expect(kinds(undefined)).toContain("summary");
    expect(kinds({ cards: "x" })).toContain("summary");
    expect(kinds({ cards: [{ kind: "toc" }, { nope: 1 }, { kind: "calendar" }] })).toEqual(["calendar"]);
  });
});

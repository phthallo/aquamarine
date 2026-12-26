// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { calendarScreen } from "../src/screens/calendar";
import { applyPlan, autoplanSheet } from "../src/screens/autoplan";
import type { Nav, Screen } from "../src/screens/shell";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
async function pickMore(root: ParentNode, label: string) {
  const trigger = root.querySelector<HTMLElement>("[aria-label='More actions']")!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === label) ?? Promise.reject(new Error(`no ${label}`)));
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}
const TASKS = [
  { id: "a", title: "Call the bank", status: "inbox", priority: 2, position: 1, tags: [] },
  { id: "b", title: "Book the dentist", status: "inbox", priority: 1, position: 2, tags: [] },
  { id: "c", title: "Write the report", status: "inbox", duration_minutes: 600, position: 3, tags: [] }
];

async function storeWith() {
  const server = fakeServer({ tasks: structuredClone(TASKS) });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { store, server };
}
const autoplanCalls = (server: ReturnType<typeof fakeServer>) =>
  server.state.requests.filter((r: { path: string }) => r.path === "/tasks/autoplan").map((r: { body: unknown }) => r.body);
const status = (server: ReturnType<typeof fakeServer>, id: string) => server.state.tasks.find((t: { id: string }) => t.id === id)!.status;

let screen: Screen | null = null;
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => {
  vi.useRealTimers();
  screen?.dispose?.();
  screen = null;
  vi.unstubAllGlobals();
});

describe("autoplan preview", () => {
  it("on the calendar, shows dashed blocks, drops the one clicked and adds only the rest", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    const { store, server } = await storeWith();
    screen = calendarScreen(store, {} as Nav);
    document.body.append(screen.el);
    await wait();

    await pickMore(screen.el, "Autoplan");
    const proposed = () => [...screen!.el.querySelectorAll<HTMLButtonElement>(".block.proposed")];
    await vi.waitFor(() => expect(proposed().length).toBeGreaterThan(0));
    expect(proposed().map((b) => b.querySelector(".n")!.textContent)).toEqual(["Call the bank", "Book the dentist"]);
    expect(screen.el.querySelector(".plan-count")!.textContent!.trim()).toBe("2 blocks · 1 left for later");
    button(screen.el, "1 left for later")!.click();
    expect(screen.el.querySelector("#plan-unplaced")!.textContent).toBe("Write the report 10 h, longer than work hours");
    expect(status(server, "a")).toBe("inbox");

    proposed()[0].click();
    expect(proposed()[0].getAttribute("aria-pressed")).toBe("false");
    button(screen.el, "Add 1 block")!.click();
    await wait();

    expect(autoplanCalls(server)).toEqual([
      expect.objectContaining({ preview: true }),
      expect.objectContaining({ placements: [{ id: "b", scheduled_at: new Date(2026, 10, 2, 9, 35).toISOString() }] })
    ]);
    expect([status(server, "a"), status(server, "b"), status(server, "c")]).toEqual(["inbox", "planned", "inbox"]);
    expect(proposed()).toEqual([]);
    expect(screen.el.querySelector(".plan-bar")).toBeNull();
    expect(store.tasks.get("b")!.status).toBe("planned");
  });

  it("from Today, shows the blocks as one change set and adds the ones kept", async () => {
    const { store, server } = await storeWith();
    server.state.tasks[0].due_on = "2026-11-20";
    await store.refresh();
    const done = autoplanSheet(store, "2026-11-03");
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    expect(sheet.querySelector(".uc-label")!.textContent).toBe("Plan 2 tasks");
    const rows = [...sheet.querySelectorAll<HTMLInputElement>(".uc-items input.uc-tick")];
    expect(rows.map((r) => r.closest("label")!.querySelector(".n")!.textContent)).toEqual(["Call the bank", "Book the dentist"]);
    // Planned early, the task keeps its due date, which the row names.
    expect(rows.map((r) => r.closest("label")!.querySelector(".due")?.textContent ?? null)).toEqual(["due Fri 20 Nov", null]);
    expect(sheet.querySelector(".left-for-later")!.textContent).toContain("Write the report");

    rows[1].click();
    button(sheet, "Plan 1")!.click();
    await done;

    expect(autoplanCalls(server)[1]).toEqual(expect.objectContaining({ from: "2026-11-03", placements: [{ id: "a", scheduled_at: new Date(2026, 10, 3, 9).toISOString() }] }));
    expect([status(server, "a"), status(server, "b")]).toEqual(["planned", "inbox"]);
    expect(document.querySelector(".autoplan-sheet")).toBeNull();

    button(document.getElementById("note")!, "Undo")!.click();
    await wait();
    expect(status(server, "a")).toBe("inbox");
    expect(store.tasks.get("a")!.scheduled_at).toBeNull();
  });

  it("keeps a time or length set after the plan, and Undo takes back the rest", async () => {
    const { store, server } = await storeWith();
    const yesterday = new Date(2026, 10, 2, 9).toISOString();
    Object.assign(server.state.tasks[2], { status: "planned", scheduled_at: yesterday, duration_minutes: 30 });
    await store.refresh();
    const at = (hour: number, minute = 0) => new Date(2026, 10, 3, hour, minute).toISOString();
    const kept = [["a", at(9)], ["b", at(9, 35)], ["c", at(10, 10)]].map(([id, scheduled_at]) => ({ id, title: "", scheduled_at, duration_minutes: 30 }));
    await applyPlan(store, "2026-11-03", "2026-11-03", kept, { replan: true });
    await store.updateTask("a", { scheduled_at: at(15) });
    await store.updateTask("c", { duration_minutes: 60 });

    button(document.getElementById("note")!, "Undo")!.click();
    await wait();
    const { a, b, c } = Object.fromEntries(store.tasks);
    expect([a.scheduled_at, b.scheduled_at]).toEqual([at(15), null]);
    expect([c.scheduled_at, c.duration_minutes]).toEqual([yesterday, 60]);
    expect(document.getElementById("note")!.firstChild!.textContent).toBe("Undone, except 1 task edited since.");
  });

  it("lists every block in the dialog past 10, with the accept button as the one filled button", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, status: "inbox", position: i, tags: [] }));
    const server = fakeServer({ tasks: many });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const done = autoplanSheet(store, "2026-11-03");
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    expect(sheet.querySelector(".uc-label")!.textContent).toBe("Plan 11 tasks");
    expect(sheet.querySelectorAll(".uc-items .plan-row")).toHaveLength(11);
    expect(button(sheet, "Review")).toBeUndefined();
    expect([...sheet.querySelectorAll("button[data-variant=default]")].map((b) => b.textContent?.trim())).toEqual(["Plan 11"]);
    button(sheet, "Dismiss all")!.click();
    await done;
  });

  it.each([
    { asked: ["2026-11-08"], line: "Sunday isn't a work day, so this plans Monday 9 Nov." },
    { asked: ["2026-11-07", "2026-11-08"], line: "Saturday to Sunday aren't work days, so this plans Monday 9 Nov." }
  ])("on days off ($asked), plans the next work day and says so", async ({ asked, line }) => {
    const { store, server } = await storeWith();
    const done = autoplanSheet(store, ...(asked as [string, string?]));
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    expect(sheet.querySelector("p.muted")!.textContent).toBe(line);
    expect(sheet.querySelector(".uc-label")!.textContent).toBe("Plan 2 tasks");
    button(sheet, "Plan 2")!.click();
    await done;
    expect(autoplanCalls(server)[1]).toEqual(expect.objectContaining({ from: "2026-11-09", to: "2026-11-09" }));
    expect(store.tasks.get("a")!.scheduled_at).toBe(new Date(2026, 10, 9, 9).toISOString());
  });

  it("on a work day, says nothing about other days", async () => {
    const { store } = await storeWith();
    const done = autoplanSheet(store);
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    expect(sheet.textContent).not.toContain("work day");
    button(sheet, "Dismiss all")!.click();
    await done;
  });

  it.each([
    {
      name: "nothing fits for one reason: the reason is the headline, not on each row",
      tasks: [{ id: "c", title: "Write the report", duration_minutes: 600 }, { id: "d", title: "Paint the fence", duration_minutes: 540 }],
      headline: "Each task is longer than the work hours.",
      rows: ["Write the report 10 h", "Paint the fence 9 h"]
    },
    {
      name: "some fit and the rest share a reason: it is said once under Left for later",
      tasks: [{ id: "a", title: "Call the bank" }, { id: "c", title: "Write the report", duration_minutes: 600 }],
      headline: null,
      note: "This task is longer than the work hours.",
      rows: ["Write the report 10 h"]
    },
    {
      name: "reasons differ: each run of rows with one reason says it once",
      tasks: [{ id: "a", title: "Call the bank", priority: 3 }, { id: "d", title: "Sort the shed", duration_minutes: 470 }, { id: "c", title: "Write the report", duration_minutes: 600 }, { id: "e", title: "Paint the fence", duration_minutes: 540 }],
      headline: null,
      rows: ["Sort the shed 7 h 50 min, no free gap that long", "Write the report 10 h, longer than work hours", "Paint the fence 9 h"]
    }
  ])("$name", async ({ tasks, headline, note, rows }) => {
    const server = fakeServer({ tasks: tasks.map((t, i) => ({ status: "inbox", position: i, tags: [], ...t })) });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const done = autoplanSheet(store, "2026-11-03");
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".autoplan-sheet") ?? Promise.reject(new Error("no sheet")));
    const later = sheet.querySelector(".left-for-later")!;
    if (headline) expect(sheet.querySelector(":scope > p.muted")!.textContent).toBe(headline);
    expect(later.querySelector("p.why")?.textContent ?? null).toBe(note ?? null);
    expect([...later.querySelectorAll("li")].map((li) => li.textContent)).toEqual(rows);
    button(sheet, headline ? "Close" : "Dismiss")!.click();
    await done;
  });

  it("folds more than 3 tasks left for later behind a toggle that opens them", async () => {
    const long = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, title: `Long ${i}`, status: "inbox", position: i, tags: [], duration_minutes: 600 }));
    const server = fakeServer({ tasks: long });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const done = autoplanSheet(store, "2026-11-03");
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".autoplan-sheet") ?? Promise.reject(new Error("no sheet")));
    const toggle = button(sheet, "5 tasks left for later")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(sheet.querySelectorAll(".left-for-later li")).toHaveLength(0);
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(sheet.querySelectorAll(".left-for-later li")).toHaveLength(5);
    button(sheet, "Close")!.click();
    await done;
  });

  it("with nothing placed, offers the next work day by name and lists late tasks without a second note", async () => {
    const weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday"];
    const server = fakeServer({ preferences: { work_days: weekdays }, tasks: [{ id: "c", title: "Write the report", status: "inbox", position: 0, tags: [], duration_minutes: 600 }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const real = store.autoplanPreview.bind(store);
    vi.spyOn(store, "autoplanPreview").mockImplementation(async (...args) => {
      const plan = await real(...args);
      return { ...plan, unplaced: plan.unplaced.map((u) => ({ ...u, reason: "due_date" as const })) };
    });
    const done = autoplanSheet(store, "2026-11-06");
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".autoplan-sheet") ?? Promise.reject(new Error("no sheet")));
    expect([...sheet.querySelectorAll("button[data-variant=default]")].map((b) => b.textContent?.trim())).toEqual(["Plan Monday"]);
    expect(sheet.querySelector(".left-for-later li")!.textContent).toBe("Write the report 10 h");
    expect(document.getElementById("note")?.textContent ?? "").not.toMatch(/didn't fit/);
    button(sheet, "Close")!.click();
    await done;
  });

  it("for days that are over, says so and offers nothing to add", async () => {
    const { store } = await storeWith();
    const done = autoplanSheet(store, "2026-10-30");
    await wait();
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    expect(sheet.textContent).toContain("These days are over. Nothing to plan.");
    expect(sheet.querySelector(".left-for-later")).toBeNull();
    expect(button(sheet, "Add blocks")!.disabled).toBe(true);
    button(sheet, "Cancel")!.click();
    await done;
  });

  it("asks again with the time tasks really take when the switch is on, names the source, and saves those lengths", async () => {
    const server = fakeServer({ tasks: [
      { id: "a", title: "Call the bank", status: "inbox", position: 1, tags: [], duration_minutes: 30 },
      { id: "b", title: "Book the dentist", status: "inbox", position: 2, tags: [] },
      { id: "c", title: "Water the plants", status: "inbox", position: 3, tags: [] }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const done = autoplanSheet(store, "2026-11-03");
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    const sheet = document.querySelector<HTMLElement>(".autoplan-sheet")!;
    const dues = () => [...sheet.querySelectorAll(".plan-row")].map((r) => r.querySelector(".due")?.textContent ?? null);
    expect(dues()).toEqual([null, null, null]);
    const toggle = sheet.querySelector<HTMLInputElement>(".realistic-switch input")!;
    expect(toggle.checked).toBe(false);

    toggle.click();
    await vi.waitFor(() => expect(dues()).toEqual(["1 h from 10 of your tasks", null, null]));
    expect(autoplanCalls(server)[1]).toEqual(expect.objectContaining({ preview: true, realistic: true }));
    sheet.querySelectorAll<HTMLInputElement>(".uc-items input.uc-tick")[2].click();
    button(sheet, "Plan 2")!.click();
    await done;
    expect(autoplanCalls(server)[2]).toEqual(expect.objectContaining({ realistic: true }));
    expect(store.tasks.get("a")!.duration_minutes).toBe(60);

    // The choice is kept for the next sheet.
    const again = autoplanSheet(store, "2026-11-04");
    await vi.waitFor(() => expect(autoplanCalls(server)[3]).toEqual(expect.objectContaining({ preview: true, realistic: true })));
    await vi.waitFor(() => expect(document.querySelector(".autoplan-sheet .uc-set")).not.toBeNull());
    button(document.querySelector(".autoplan-sheet")!, "Dismiss")!.click();
    await again;
  });
});

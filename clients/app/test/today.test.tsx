// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import type { Nav } from "../src/screens/shell";
import { encryptPages } from "./account_key_fixture";
import { watchFocus } from "../src/focus_return";
import { clearUndo, redoLast, undoLast } from "../src/notify";
import { wasmReady } from "../src/wasm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declarations, repoRoot } from "./css_rules";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;
// A stretch of free time ("48 min free") or "Without a time", which start closed.
const freeRow = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>(".tl-free > button")].find((b) => b.textContent!.startsWith(label))!;
const inFree = (root: ParentNode) => [...root.querySelectorAll(".tl-free .tl-pick span")].map((s) => s.textContent!.trim());
// Replies start folded unless they wait for an answer or a decision.
const openReply = async (root: ParentNode) => {
  await vi.waitFor(() => expect(root.querySelector(".tray-ai-toggle")).not.toBeNull());
  root.querySelector<HTMLButtonElement>(".tray-ai-toggle")!.click();
};

const signedIn = () => memoryStorage({ server: "https://s", token: "tok", account: "a1" });

async function mount(options: Record<string, unknown> = {}, storage = signedIn(), server = fakeServer(options)) {
  const store = new Store(storage, { fetch: server.fetch });
  await store.refresh();
  const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn() };
  const screen = todayScreen(store, nav as unknown as Nav);
  document.body.append(screen.el);
  onTestFinished(() => screen.dispose!());
  await wait();
  return { server, store, screen, nav };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("today timeline", () => {
  it("says an event made while the server is down is not saved yet until it is sent", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10));
    const { server, store, screen } = await mount({ preferences: { work_start: "09:00", work_end: "17:00" } });
    server.state.down = true;
    store.createEvent({ title: "Physio", starts_at: new Date(2026, 10, 3, 15).toISOString(), ends_at: new Date(2026, 10, 3, 16).toISOString(), all_day: false });
    await store.flush();
    const row = () => [...screen.el.querySelectorAll(".tl-event")].find((r) => r.textContent?.includes("Physio"));
    await vi.waitFor(() => expect(row()?.querySelector("small")?.textContent).toBe("Not saved yet"));
    expect(row()?.querySelector("small")?.getAttribute("title")).toBe("Not saved yet: waiting for the connection");

    server.state.down = false;
    await store.flush();
    await vi.waitFor(() => expect(row()?.querySelector("small")?.textContent).toBe("1 h"));
    screen.dispose!();
  });

  it("shows related notes on the Now task and on an event from 30 minutes before it, and opens them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const at = (h: number, m = 0) => new Date(2026, 10, 3, h, m).toISOString();
    const { screen, nav } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [{ id: "t1", title: "Venue walkthrough", status: "planned", due_on: "2026-11-03", duration_minutes: 15, tags: [] }],
      pages: [{ id: "p2", title: "Floor plan", icon: null, updated_at: "2026-11-01T10:00:00Z" }],
      events: [
        { id: "e1", title: "Sponsor call", starts_at: at(10, 25), ends_at: at(11), all_day: false, tags: [] },
        { id: "e2", title: "Budget review", starts_at: at(15), ends_at: at(16), all_day: false, tags: [] }
      ],
      related: {
        "task:t1": [{ id: "p1", title: "Venue options" }, { id: "p2", title: null }],
        "event:e1": [{ id: "p3", title: "Sponsor list" }],
        "event:e2": [{ id: "p4", title: "Budget 2027" }]
      }
    });
    (nav as unknown as { page: unknown }).page = vi.fn();
    const strip = (el: Element | null | undefined) => [...(el?.querySelectorAll(".related-link") ?? [])].map((a) => a.textContent);
    // An encrypted note's title comes from this device's copy.
    await vi.waitFor(() => expect(strip(screen.el.querySelector(".tl-now"))).toEqual(["Venue options", "Floor plan"]));
    await vi.waitFor(() => expect(strip(screen.el.querySelector("[data-ref='event:e1']"))).toEqual(["Sponsor list"]));
    expect(strip(screen.el.querySelector("[data-ref='event:e2']"))).toEqual([]);
    screen.el.querySelector<HTMLButtonElement>(".tl-now .related-link")!.click();
    expect((nav as unknown as { page: ReturnType<typeof vi.fn> }).page).toHaveBeenCalledWith("p1");
  });

  it("marks the task a run is on while Today shows, and stops asking about runs once it closes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const { screen, store } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [{ id: "t1", title: "Venue walkthrough", status: "planned", due_on: "2026-11-03", duration_minutes: 15, tags: [] }],
      working: [{ kind: "run", id: "r1", writer: { kind: "agent", name: "Scout" }, title: "Venue walkthrough", at: new Date().toISOString(), target: { kind: "task", id: "t1" }, ran_on: { kind: "server" }, steps: [], step_count: 0 }]
    });
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-now")?.textContent).toContain("Scout is on it"));
    expect(store.workWatch).not.toBeNull();
    screen.dispose!();
    expect(store.workWatch).toBeNull();
  });

  it("leads with one task, suggests others for the free time and asks about a forgotten one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const { server, screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "t1", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
        { id: "t2", title: "Tidy desk", status: "planned", duration_minutes: 15, tags: [] },
        { id: "t3", title: "Learn Spanish", status: "planned", created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-01T00:00:00Z", tags: [] }
      ]
    });

    expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Send invoice");
    freeRow(screen.el, "6 h 30 min free").click();
    expect(inFree(screen.el)).toEqual(["Tidy desk"]);
    button(screen.el, "To decide, 1 task").click();
    await vi.waitFor(() => expect(document.querySelector(".q-pop")?.textContent).toContain("Learn Spanish"));

    button(document.body, "Someday").click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t3").paused_at).toBeTruthy());
    await vi.waitFor(() => expect(button(screen.el, "To decide, 1 task")).toBeUndefined());

    button(screen.el, "Done").click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").status).toBe("done"));
    // Done rows fold into one line before the rest of the day.
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-fold")?.textContent).toBe("Earlier, 1 of 1 done"));
    screen.el.querySelector<HTMLButtonElement>(".tl-fold")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-row.done")?.textContent).toContain("Send invoice"));
    screen.dispose!();
  });

  describe("the Overdue chip", () => {
    const late = (id: string, title: string, more = {}) => ({ id, title, status: "planned", due_on: "2026-11-01", tags: [], ...more });
    // `overdue` is what /today lists; it stays the same for the whole test.
    async function chipFor(overdue: ReturnType<typeof late>[], others: object[] = []) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 10, 3, 15, 0));
      const server = fakeServer({ preferences: { work_start: "09:00", work_end: "17:00" }, tasks: [...overdue, ...others] });
      const answer = server.fetch;
      server.fetch = async (url: string, init?: RequestInit) => {
        const response = await answer(url, init);
        return new URL(url).pathname.endsWith("/today") ? new Response(JSON.stringify({ ...await response.json(), overdue }), { status: 200, headers: { "Content-Type": "application/json" } }) : response;
      };
      const { screen, store } = await mount({}, signedIn(), server);
      const chip = () => screen.el.querySelector<HTMLButtonElement>(".q-link");
      const reads = (words: string | undefined) => vi.waitFor(() => expect(chip()?.getAttribute("aria-label")).toBe(words));
      return { server, screen, store, chip, reads };
    }

    it("counts each late task once, whether Replan plans it, it waits on another or its time ended today", async () => {
      const missed = { id: "t3", title: "Tidy desk", status: "planned", scheduled_at: new Date(2026, 10, 3, 9).toISOString(), duration_minutes: 30, tags: [] };
      const { screen, chip, reads } = await chipFor([late("t1", "Send invoice"), late("t2", "Post the parcel", { blocked_by: ["t1"] })], [missed]);
      await reads("Overdue, 3 tasks");
      chip()!.click();
      await vi.waitFor(() => expect(document.querySelector(".q-replan span")?.textContent).toBe("Overdue tasks"));
      expect(document.querySelector(".q-pager")?.textContent).toContain("1 of 2");
      screen.dispose!();
    });

    it("calls a late task that waits on another one overdue", async () => {
      const { screen, chip, reads } = await chipFor([late("t2", "Post the parcel", { blocked_by: ["t1"] })], [{ id: "t1", title: "Buy a box", status: "inbox", tags: [] }]);
      await reads("Overdue, 1 task");
      expect(chip()!.textContent).toBe("Overdue");
      screen.dispose!();
    });

    it("clears a time that has passed with Do today, and puts both back with Undo", async () => {
      const timed = new Date(2026, 10, 2, 9).toISOString();
      const { screen, store, chip, reads } = await chipFor([late("t1", "Send invoice", { scheduled_at: timed }), late("t2", "Call the bank")]);
      await reads("Overdue, 2 tasks");
      chip()!.click();
      await vi.waitFor(() => expect(document.querySelector(".q-pop .q-title")?.textContent).toBe("Send invoice"));
      button(document.querySelector(".q-pop")!, "Do today").click();
      await reads("Overdue, 1 task");
      expect(store.tasks.get("t1")).toMatchObject({ due_on: "2026-11-03", scheduled_at: null });
      await vi.waitFor(() => button(document.getElementById("note")!, "Undo").click());
      await reads("Overdue, 2 tasks");
      expect(store.tasks.get("t1")).toMatchObject({ due_on: "2026-11-01", scheduled_at: timed });
      screen.dispose!();
    });

    it("refuses to undo an answer once the task has a newer due date, and does not ask again", async () => {
      const { screen, store, chip, reads } = await chipFor([late("t1", "Send invoice"), late("t2", "Call the bank")]);
      await reads("Overdue, 2 tasks");
      chip()!.click();
      await vi.waitFor(() => button(document.querySelector(".q-pop")!, "Do today").click());
      await reads("Overdue, 1 task");
      const undo = await vi.waitFor(() => button(document.getElementById("note")!, "Undo"));
      await store.updateTask("t1", { due_on: "2026-11-09" });
      undo.click();
      await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toMatch(/edited|changed/i));
      expect(store.tasks.get("t1")!.due_on).toBe("2026-11-09");
      expect(chip()!.getAttribute("aria-label")).toBe("Overdue, 1 task");
      screen.dispose!();
    });

    // The server copies the time of a finished task to its next occurrence.
    it("keeps the clock time of a repeating task with Do today, and asks again after Undo", async () => {
      const at = (day: number) => new Date(2026, 10, day, 8).toISOString();
      const { screen, store, chip, reads } = await chipFor([late("t1", "Water plants", { scheduled_at: at(2), recurrence: "daily" })]);
      await reads("Overdue, 1 task");
      chip()!.click();
      await vi.waitFor(() => button(document.querySelector(".q-pop")!, "Do today").click());
      await vi.waitFor(() => expect(chip()).toBeNull());
      expect(store.tasks.get("t1")).toMatchObject({ due_on: "2026-11-03", scheduled_at: at(3) });
      await vi.waitFor(() => button(document.getElementById("note")!, "Undo").click());
      await reads("Overdue, 1 task");
      expect(store.tasks.get("t1")).toMatchObject({ due_on: "2026-11-01", scheduled_at: at(2) });
      expect(document.querySelector(".q-pop")).toBeNull();
      screen.dispose!();
    });

    it("says nothing is overdue for one missed block beside a How long question", async () => {
      const missed = { id: "t1", title: "Tidy desk", status: "planned", scheduled_at: new Date(2026, 10, 3, 9).toISOString(), duration_minutes: 30, tags: [] };
      const finished = { id: "t2", title: "Call the bank", status: "done", completed_at: new Date(2026, 10, 3, 12).toISOString(), estimated_minutes: 60, duration_minutes: 60, tags: [] };
      const { screen, chip, reads } = await chipFor([], [missed, finished]);
      await reads("How long, 1 task");
      expect(chip()!.textContent).toBe("How long?");
      screen.dispose!();
    });

    it.each<[string, (store: Store) => unknown]>([
      ["finished", (store) => store.completeTask("t1")],
      ["deleted", (store) => store.holdDelete("task", "t1")],
      ["snoozed", (store) => store.updateTask("t1", { snoozed_until: new Date(2026, 10, 4).toISOString() })]
    ])("drops a task %s while the card is open, and stays on the task shown", async (_, leave) => {
      const { screen, store, chip, reads } = await chipFor([late("t1", "Send invoice"), late("t2", "Call the bank"), late("t3", "Post the parcel")]);
      await reads("Overdue, 3 tasks");
      chip()!.click();
      const title = () => document.querySelector(".q-pop .q-title")?.textContent;
      await vi.waitFor(() => expect(title()).toBe("Send invoice"));
      button(document.querySelector(".q-pop")!, "Next question").click();
      await vi.waitFor(() => expect(title()).toBe("Call the bank"));
      await leave(store);
      await vi.waitFor(() => expect(document.querySelector(".q-pager")?.textContent).toContain("1 of 2"));
      expect(title()).toBe("Call the bank");
      screen.dispose!();
    });

    it("closes the card when its only task is finished elsewhere", async () => {
      const { screen, store, chip, reads } = await chipFor([late("t1", "Send invoice")]);
      await reads("Overdue, 1 task");
      chip()!.click();
      await vi.waitFor(() => expect(document.querySelector(".q-pop")).not.toBeNull());
      await store.completeTask("t1");
      await vi.waitFor(() => expect(chip()).toBeNull());
      await store.reopenTask("t1");
      await reads("Overdue, 1 task");
      expect(chip()!.getAttribute("aria-expanded")).toBe("false");
      screen.dispose!();
    });
  });

  it("asks how long a finished task took, saves one tap with Undo, skips, and stays quiet with the preference off", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 15, 0));
    const finished = (id: string, title: string, hour: number) =>
      ({ id, title, status: "done", completed_at: new Date(2026, 10, 3, hour).toISOString(), estimated_minutes: 60, duration_minutes: 60, tags: [] });
    const tasks = [finished("t1", "Write the report", 11), finished("t2", "Call the bank", 12)];
    const { server, screen } = await mount({ preferences: { work_start: "09:00", work_end: "17:00" }, tasks });
    const saved = (id: string) => server.state.tasks.find((t: { id: string }) => t.id === id).actual_minutes;

    button(screen.el, "How long, 2 tasks").click();
    await vi.waitFor(() => expect(document.querySelector(".q-pop .q-title")?.textContent).toBe("Call the bank"));
    expect(document.querySelector(".q-pop .tl-meta")?.textContent).toBe("How long did it take? You planned 1 h.");
    expect(screen.el.querySelector(".q-link")?.textContent).toBe("How long?");
    button(document.querySelector(".q-pop")!, "2×").click();
    await vi.waitFor(() => expect(saved("t2")).toBe(120));
    await vi.waitFor(() => expect(document.querySelector(".q-pop .q-title")?.textContent).toBe("Write the report"));
    button(document.querySelector(".q-pop")!, "Skip").click();
    await vi.waitFor(() => expect(button(screen.el, "How long, 1 task")).toBeUndefined());
    expect(saved("t1")).toBeUndefined();
    await undoLast();
    await vi.waitFor(() => expect(saved("t2")).toBeNull());
    screen.dispose!();
    document.body.innerHTML = "";

    const off = await mount({ preferences: { work_start: "09:00", work_end: "17:00", ask_task_actuals: false }, tasks: [finished("t3", "Book trains", 11)] });
    expect(off.screen.el.querySelector(".q-link")).toBeNull();
    off.screen.dispose!();
  });

  it("shows the member's own tasks and unassigned ones, never another member's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const { screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      members: [
        { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" },
        { id: "m2", role: "member", user_id: "u2", name: "Ben", email_address: "ben@example.com", you: false, created_at: "2026-11-02T10:00:00Z" }
      ],
      tasks: [
        { id: "t1", title: "Send invoice", status: "inbox", due_on: "2026-11-03", tags: [], assignee_id: "u1" },
        { id: "t2", title: "Fix the gate", status: "planned", scheduled_at: new Date(2026, 10, 3, 11).toISOString(), tags: [], assignee_id: "u2" },
        { id: "t3", title: "Tidy desk", status: "inbox", due_on: "2026-11-03", tags: [], assignee_id: null }
      ]
    });
    freeRow(screen.el, "6 h 30 min free").click();
    expect(screen.el.textContent).toContain("Send invoice");
    expect(screen.el.textContent).toContain("Tidy desk");
    expect(screen.el.textContent).not.toContain("Fix the gate");
    screen.dispose!();
  });

  it("opens a free-time task on tap, starts it with Do now, and keeps Later today and its undo across a reload", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const options = {
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "t1", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
        { id: "t2", title: "Tidy desk", status: "planned", duration_minutes: 15, tags: [] }
      ]
    };
    const storage = signedIn();
    const server = fakeServer(options);
    const nowTitle = (el: Element) => el.querySelector(".tl-now-title")?.textContent;
    const undoLine = (el: Element) => el.querySelector(".tray-undo");

    let { screen, nav, store } = await mount(options, storage, server);
    freeRow(screen.el, "6 h 30 min free").click();
    screen.el.querySelector<HTMLButtonElement>(".tl-gap .tl-pick")!.click();
    expect(nav.task).toHaveBeenCalledWith("t2");
    expect(nowTitle(screen.el)).toBe("Send invoice");

    button(screen.el, "Do now: Tidy desk").click();
    await vi.waitFor(() => expect(nowTitle(screen.el)).toBe("Tidy desk"));
    button(screen.el, "Later today").click();
    await vi.waitFor(() => expect(nowTitle(screen.el)).toBe("Send invoice"));
    expect(undoLine(screen.el)?.textContent).toContain("Moved “Tidy desk” to later today");
    screen.dispose!();
    store.stop();

    ({ screen, store } = await mount(options, storage, server));
    expect(undoLine(screen.el)?.textContent).toContain("Tidy desk");
    button(undoLine(screen.el)!, "Undo").click();
    await vi.waitFor(() => expect(undoLine(screen.el)).toBeNull());
    screen.dispose!();
    store.stop();

    ({ screen, store } = await mount(options, storage, server));
    expect(undoLine(screen.el)).toBeNull();
    freeRow(screen.el, "6 h 30 min free").click();
    expect(inFree(screen.el)).toEqual(["Tidy desk"]);
    screen.dispose!();
    store.stop();
  });

  it("at 23:54, ends a Do now block at midnight, drops Later today and focuses for the minutes left", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 23, 54));
    const { server, screen, nav } = await mount({ tasks: [{ id: "t1", title: "Merge the widgets branch", status: "planned", tags: [] }] });

    freeRow(screen.el, "Without a time 1").click();
    button(screen.el, "Do now: Merge the widgets branch").click();
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Merge the widgets branch"));
    expect(screen.el.querySelector(".tl-until")?.textContent).toMatch(/^Until (00:00|12:00\s?AM)$/i);
    expect(button(screen.el, "Later today")).toBeUndefined();

    button(screen.el, "Start focus").click();
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith("focus"));
    await vi.waitFor(() => expect(server.state.focusSessions[0]?.planned_minutes).toBe(6));
    screen.dispose!();
  });

  it("says a missed task in the Now row was missed, keeps it above the Earlier line and reschedules it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 19, 21));
    const { server, screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [{ id: "t1", title: "Draft the methods section", status: "planned", scheduled_at: new Date(2026, 10, 3, 10).toISOString(), duration_minutes: 60, tags: [] }],
      events: [{ id: "e1", title: "Lunch", starts_at: new Date(2026, 10, 3, 12, 30).toISOString(), ends_at: new Date(2026, 10, 3, 13, 30).toISOString(), all_day: false, tags: [] }]
    });

    expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Draft the methods section");
    for (const sel of [".tl-until", ".tl-now-when"]) expect(screen.el.querySelector(sel)?.textContent).toMatch(/^Missed, (10:00|10:00\s?AM) to (11:00|11:00\s?AM)$/i);
    expect(screen.el.querySelector(".tl-now")?.getAttribute("aria-label")).toMatch(/^Missed, (10:00|10:00\s?AM) to (11:00|11:00\s?AM)$/i);
    expect([...screen.el.querySelectorAll(".tl > li")].map((li) => li.classList.contains("now") ? "now" : li.classList.contains("tl-earlier") ? "earlier" : "other").slice(0, 2)).toEqual(["now", "earlier"]);

    // One row of actions: "Later today" leads the Reschedule menu instead.
    expect([...screen.el.querySelectorAll(".tl-now .tl-actions button")].map((b) => b.textContent)).toEqual(["Start focus", "Done", "Reschedule"]);
    button(screen.el, "Reschedule").click();
    await vi.waitFor(() => expect(document.querySelector(".tl-slot-at input")).not.toBeNull());
    expect(document.querySelector(".tl-slots .tl-slot")?.textContent).toBe("Later today");
    const input = document.querySelector<HTMLInputElement>(".tl-slot-at input")!;
    input.value = "20:00";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector<HTMLFormElement>(".tl-slot-at")!.requestSubmit();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").scheduled_at).toBe(new Date(2026, 10, 3, 20).toISOString()));
    // Planned for later, it leaves the Now row.
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-row.planned")?.textContent).toContain("Draft the methods section"));
    expect(screen.el.querySelector(".tl-now-title")).toBeNull();
    screen.dispose!();
  });

  it("folds only past rows into Earlier, keeping a task for tonight ticked last night at its time tonight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 9, 45));
    const { screen } = await mount({
      tasks: [
        { id: "t1", title: "Book the dentist", status: "done", scheduled_at: new Date(2026, 10, 3, 23, 5).toISOString(), completed_at: new Date(2026, 10, 2, 23, 5).toISOString(), tags: [] },
        { id: "t2", title: "Water the plants", status: "done", completed_at: new Date(2026, 10, 3, 8, 30).toISOString(), tags: [] }
      ]
    });

    const rows = [...screen.el.querySelectorAll(".tl > li")];
    const earlier = rows.findIndex((li) => li.classList.contains("tl-earlier"));
    const ticked = rows.findIndex((li) => li.classList.contains("done") && li.textContent?.includes("Book the dentist"));
    expect(rows[earlier]?.querySelector("time")?.textContent).toMatch(/^(08:30|8:30\s?AM)$/i);
    expect(ticked).toBeGreaterThan(earlier);
    expect(rows[ticked]!.querySelector("time")?.textContent).toMatch(/^(23:05|11:05\s?PM)$/i);
    screen.dispose!();
  });

  // A morning with 48 minutes free after the Now task, then 2 and 4 hours.
  const morning = {
    preferences: { work_start: "09:00", work_end: "18:00" },
    tasks: [
      { id: "now", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
      ...["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id, title: `Task ${id}`, status: "planned", duration_minutes: 45, tags: [] })),
      { id: "long", title: "Prepare the move", status: "planned", duration_minutes: 600, tags: [] }
    ],
    events: [
      { id: "e1", title: "Standup", starts_at: new Date(2026, 10, 3, 11, 20).toISOString(), ends_at: new Date(2026, 10, 3, 12).toISOString(), all_day: false, tags: [] },
      { id: "e2", title: "Review", starts_at: new Date(2026, 10, 3, 14).toISOString(), ends_at: new Date(2026, 10, 3, 14, 30).toISOString(), all_day: false, tags: [] }
    ],
    dueRoutines: [
      { id: "r1", name: "Stretch", icon: "🤸", predicted_seconds: 600 },
      { id: "r2", name: "Tidy up", icon: "🧹", finish_by: "17:30", predicted_seconds: 1200 },
      { id: "r3", name: "Deep clean", icon: "🧽", predicted_seconds: 36_000 }
    ]
  };
  const openRows = (root: ParentNode) => [...root.querySelectorAll('.tl-free [aria-expanded="true"]')].map((b) => b.textContent!.trim());

  it("keeps each stretch of free time closed, opens one at a time with the tasks and routines that fit, and keeps the rest in Without a time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 2));
    const { server, store, screen, nav } = await mount(morning);
    (nav as unknown as { routine: unknown }).routine = vi.fn();
    expect([...screen.el.querySelectorAll(".tl-free")].map((r) => r.querySelector("button")!.textContent!.trim())).toEqual(["48 min free", "2 h free", "3 h 30 min free", "Without a time 2"]);
    expect([openRows(screen.el), inFree(screen.el)]).toEqual([[], []]);

    freeRow(screen.el, "2 h free").click();
    expect(inFree(screen.el)).toEqual(["Task a", "Task b", "Task c", "Task d", "Task e"]);
    button(screen.el, "Show 3 more").click();
    expect(inFree(screen.el).slice(5)).toEqual(["Task f", "Task g", "🤸 Stretch"]);
    [...screen.el.querySelectorAll<HTMLButtonElement>(".tl-free .tl-pick")].at(-1)!.click();
    expect((nav as unknown as { routine: unknown }).routine).toHaveBeenCalledWith("r1");

    freeRow(screen.el, "Without a time").click();
    expect(openRows(screen.el)).toEqual(["Without a time 2"]);
    expect(inFree(screen.el)).toEqual(["Prepare the move", "🧽 Deep clean"]);
    // Its row is where it must start to be done at 17:30.
    const routine = [...screen.el.querySelectorAll(".tl-row")].find((r) => r.textContent!.includes("Tidy up"))!;
    expect([routine.querySelector("time")!.textContent, routine.querySelector("small")!.textContent]).toEqual(["17:10", "20 min, by 17:30"]);

    const pick = screen.el.querySelector<HTMLButtonElement>(".tl-free .tl-pick")!;
    pick.focus();
    pick.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect([openRows(screen.el), document.activeElement]).toEqual([[], freeRow(screen.el, "Without a time")]);

    freeRow(screen.el, "Without a time").click();
    server.state.today = "2026-11-04";
    await store.refresh();
    await vi.waitFor(() => expect(openRows(screen.el)).toEqual([]));
  });

  it("ignores a second click right after a row opened, but not a key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 2));
    const { screen } = await mount(morning);
    vi.setSystemTime(new Date(2026, 10, 3, 10, 2, 5));
    const press = (el: Element, detail: number) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
    press(freeRow(screen.el, "2 h free"), 1);
    press(freeRow(screen.el, "2 h free"), 2);
    press(freeRow(screen.el, "48 min free"), 1);
    expect(openRows(screen.el)).toEqual(["2 h free"]);
    press(freeRow(screen.el, "48 min free"), 0);
    expect(openRows(screen.el)).toEqual(["48 min free"]);
    vi.setSystemTime(new Date(2026, 10, 3, 10, 2, 6));
    press(freeRow(screen.el, "48 min free"), 1);
    expect(openRows(screen.el)).toEqual([]);
  });

  it("places a task by keyboard in a stretch that has begun at the next five minutes, keeps the focus in the open row, and gives the task back with Undo", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 2));
    onTestFinished(watchFocus());
    const { server, screen } = await mount(morning);
    const placed = () => server.state.tasks.find((t: { id: string }) => t.id === "a").scheduled_at;
    freeRow(screen.el, "48 min free").click();
    const add = button(screen.el, "Add Task a to the timeline");
    add.focus();
    add.click();
    const slots = () => [...document.querySelectorAll<HTMLButtonElement>(".tl-slot")];
    await vi.waitFor(() => expect(slots().map((b) => b.querySelector("span")?.textContent ?? b.textContent)).toEqual(["Do now", "10:35", "12:00", "14:30"]));
    slots()[1].focus();
    slots()[1].click();
    await vi.waitFor(() => expect(placed()).toBe(new Date(2026, 10, 3, 10, 35).toISOString()));
    // No room is left there, so the row went; the focus is on the task's own row.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Task a"));

    const undo = button(document.body, "Undo");
    undo.focus();
    undo.click();
    await vi.waitFor(() => expect(placed()).toBeNull());
    await vi.waitFor(() => expect(openRows(screen.el)).toEqual(["48 min free"]));
    await vi.waitFor(() => expect(screen.el.contains(document.activeElement)).toBe(true));

    // Ten minutes later 45 minutes no longer fit: the slot goes, and nothing is placed.
    button(screen.el, "Add Task a to the timeline").click();
    await vi.waitFor(() => expect(slots()).toHaveLength(4));
    vi.setSystemTime(new Date(2026, 10, 3, 10, 12));
    slots()[1].click();
    await wait();
    expect([placed(), slots().some((b) => b.textContent!.startsWith("10:35"))]).toEqual([null, false]);
  });

  // jsdom has no layout, so app.css's compact rules (which rows show) are
  // checked in screenshots; this checks what they rest on.
  // Do now shows only under the pointer (app.css); without one, a finger
  // held on the row sends the contextmenu that opens its menu (ui/press.ts).
  it("in a pane 340px wide or narrower, keeps an unscheduled task whose held row offers Do now", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // After work hours, so the task waits without a time rather than as Now.
    vi.setSystemTime(new Date(2026, 10, 3, 18, 0));
    // Called with no entries, as the menu's positioning reads them.
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: (entries: unknown[]) => void) {}
      observe() { queueMicrotask(() => this.cb([])); }
      unobserve() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 330, height: 700, top: 0, left: 0, right: 330, bottom: 700, x: 0, y: 0, toJSON() {} } as DOMRect);
    try {
      const server = fakeServer({ preferences: { work_start: "09:00", work_end: "17:00" }, tasks: [{ id: "t1", title: "Buy milk", status: "planned", duration_minutes: 30, tags: [] }] });
      const store = new Store(signedIn(), { fetch: server.fetch });
      await store.refresh();
      const pane = document.createElement("div");
      pane.className = "leaf-body";
      document.body.append(pane);
      const screen = todayScreen(store, { task: vi.fn(), go: vi.fn() } as unknown as Nav);
      pane.append(screen.el);
      await wait();

      freeRow(screen.el, "Without a time 1").click();
      expect(screen.el.querySelector(".tl-item")?.textContent).toContain("Buy milk");
      expect(screen.el.querySelector(".today-tray")).not.toBeNull();
      screen.el.querySelector(".tl-item .tl-pick")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>(".tl-slots .tl-slot")].find((b) => b.textContent === "Do now") ?? Promise.reject(new Error("no menu")));
      item.click();
      await vi.waitFor(() => expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Buy milk"));
      screen.dispose!();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  // A 360px phone with rounded panels leaves a 338px pane, which is the whole
  // screen: the compact tile must not hide its tray or rows there.
  it("hides rows only in a compact tile outside the phone layout", () => {
    const hidden = declarations(readFileSync(join(repoRoot, "clients/app/src/styles/app/today.css"), "utf8"))
      .filter(({ selector, declaration }) => /@container pane \(width < 341px\)/.test(selector) && /^display\s*:\s*none/.test(declaration));
    expect(hidden.some(({ selector }) => selector.includes(".today-tray"))).toBe(true);
    expect(hidden.filter(({ selector }) => !/@media[^{]*min-width: 768px/.test(selector)).map((d) => d.selector)).toEqual([]);
  });

  it("pages to yesterday with its note, and writes there", async () => {
    const { server, screen } = await mount({
      preferences: { timezone: "UTC" },
      tasks: [{ id: "t1", title: "Groceries", status: "done", scheduled_at: "2026-11-02T09:00:00Z", completed_at: "2026-11-02T09:30:00Z", tags: [] }],
      pages: [{ id: "y", title: "2026-11-02", body: "## Journal\n\n**00:05 · 2026-11-03** fed the cat\n\n**21:00** quiet evening\n", updated_at: "2026-11-02T21:00:00Z" }]
    });

    button(screen.el, "Previous day").click();
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("quiet evening"));
    expect(screen.el.querySelector(".page > header h1, header h1")?.textContent).toBe("Yesterday");
    expect(screen.el.querySelector(".tl-row.done")?.textContent).toContain("Groceries");

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "forgot the charger";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(server.state.pages.find((p: { id: string }) => p.id === "y").body).toMatch(/quiet evening\n\n\*\*\d\d:\d\d · \d{4}-\d\d-\d\d\*\* forgot the charger/));
    // Listed after the day's own entry, whatever its time or place in the note.
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".tray-entry")].map((e) => /quiet evening|fed the cat|forgot the charger/.exec(e.textContent!)?.[0])).toEqual(["quiet evening", "fed the cat", "forgot the charger"]));
    expect(screen.el.querySelectorAll(".tray-entry time")[1]!.textContent).toMatch(/\w+, \d/);

    button(screen.el, "Back to today").click();
    await vi.waitFor(() => expect(screen.el.querySelector("header h1")?.textContent).toBe("Today"));
    screen.dispose!();
  });

  it("opens Needs you on today from another day, and goes back to the timeline with the day arrows", async () => {
    const { screen } = await mount({ preferences: { timezone: "UTC" } });
    const shown = () => [screen.el.querySelector("header h1")?.textContent, screen.el.querySelector('[role="tab"][aria-selected="true"]')?.textContent];
    const needs = [...screen.el.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === "Needs you")!;

    button(screen.el, "Previous day").click();
    await vi.waitFor(() => expect(shown()).toEqual(["Yesterday", "Timeline"]));
    needs.click();
    await vi.waitFor(() => expect(shown()).toEqual(["Today", "Needs you"]));

    button(screen.el, "Previous day").click();
    await vi.waitFor(() => expect(shown()).toEqual(["Yesterday", "Timeline"]));
    button(screen.el, "Next day").click();
    await vi.waitFor(() => expect(shown()).toEqual(["Today", "Timeline"]));
    screen.dispose!();
  });

  it.each([
    ["its work hours", { work_start: "09:00", work_end: "12:00" }, ["09:00", "12:00"]],
    ["9 to 5 on a day off", { work_start: "09:00", work_end: "12:00", work_days: ["tuesday"] }, ["09:00", "11:00", "13:00", "15:00", "17:00"]]
  ])("draws a past day with nothing on it as %s, empty", async (_, hours, marks) => {
    const { screen } = await mount({ preferences: { timezone: "UTC", time_format: "24h", ...hours } });
    button(screen.el, "Previous day").click();
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".tl-hour time")].map((t) => t.textContent)).toEqual(marks));
    expect(screen.el.querySelector(".tl-empty, .tl-row:not(.tl-hour)")).toBeNull();
    screen.dispose!();
  });

  it("zooms an empty past day in to every half hour, with the buttons or a pinch", async () => {
    const { screen } = await mount({ preferences: { timezone: "UTC", time_format: "24h", work_start: "09:00", work_end: "12:00" } });
    button(screen.el, "Previous day").click();
    const marks = () => [...screen.el.querySelectorAll(".tl-hour time")].map((t) => t.textContent);
    await vi.waitFor(() => expect(marks()).toEqual(["09:00", "12:00"]));
    button(screen.el, "Zoom in").click();
    expect(marks()).toEqual(["09:00", "10:00", "11:00", "12:00"]);
    const pinch = (deltaY: number) => screen.el.querySelector(".tl")!.dispatchEvent(new WheelEvent("wheel", { deltaY, ctrlKey: true, cancelable: true }));
    pinch(-30);
    expect(marks()).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00"]);
    // Not disabled, which would drop the keyboard focus.
    expect((button(screen.el, "Zoom in") as HTMLButtonElement).disabled).toBe(false);
    expect(button(screen.el, "Zoom in").getAttribute("aria-disabled")).toBe("true");
    pinch(30);
    button(screen.el, "Zoom out").click();
    expect(marks()).toEqual(["09:00", "12:00"]);
    screen.dispose!();
  });

  // Each slot's height, with the hours whose times show in it. The last row
  // is sized by its own rule, when it has one.
  it.each([
    [9, 48, [0, 1, 2, 3, 4, 5, 6, 7, 8]],
    [9, 20, [0, 2, 4, 6, 8]],
    [8, 20, [0, 2, 4, 7]],
    [9, 6, [0, 4, 8]],
    [24, 20, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 23]],
    [24, 8, [0, 4, 8, 12, 16, 20, 23]],
    [24, 4, [0, 6, 12, 23]],
    [25, 4, [0, 6, 12, 18, 24]],
    [25, 2, [0, 24]]
  ])("labels the last of %i empty hours in %ipx slots, and none that touch", (count, height, shown) => {
    const css = declarations(readFileSync(join(repoRoot, "clients/app/src/styles/app/today.css"), "utf8"));
    const last = css.find(({ selector, declaration }) => selector.endsWith(".tl-hour:last-child") && declaration.startsWith("flex:"));
    const lastHeight = last ? parseFloat(last.declaration.split(" ").at(-1)!) : height;
    const hiding = css.flatMap(({ selector, declaration }) => {
      const rule = selector.match(/^@container tl-hour \((?:(\d+)px <= )?height < (\d+)px\) (.+)$/);
      return rule && declaration === "visibility: hidden" ? [{ from: +(rule[1] ?? 0), below: +rule[2], hours: rule[3] }] : [];
    });
    const list = document.createElement("ol");
    list.innerHTML = `<li class="sr-only"></li>${'<li class="tl-hour"><time></time></li>'.repeat(count)}`;
    const labels = [...list.querySelectorAll("time")].flatMap((time, i) => {
      const slot = i === count - 1 ? lastHeight : height;
      return hiding.some(({ from, below, hours }) => from <= slot && slot < below && time.matches(hours)) ? [] : [i];
    });
    expect(labels).toEqual(shown);
  });

  // Whatever zone the device is in, at least one of these is far from it.
  it.each(["Pacific/Auckland", "America/Los_Angeles"])("shows a waiting change at its time on the workspace's clock, in %s", async (timezone) => {
    const server = fakeServer({ today: "2026-11-03", preferences: { timezone, time_format: "24h" } });
    server.state.events.push({ id: "e1", title: "Dentist", tags: [], all_day: false, starts_at: "2026-11-03T09:00:00Z", ends_at: "2026-11-03T09:30:00Z" });
    const waits = (id: string, tool: string, args: object) => ({ id, tool, summary: tool, arguments: args, auto_apply: false });
    const ai = fakeAi(server, [
      waits("x1", "tasks_create", { title: "Call", scheduled_at: "2026-11-03T00:30" }),
      waits("x2", "events_create", { title: "Drinks", starts_at: "2026-11-03T23:30", ends_at: "2026-11-03T23:45" }),
      waits("x3", "events_update", { id: "e1", starts_at: "2026-11-03T14:00", ends_at: "2026-11-03T14:30" })
    ], { saved: true });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: ai.fetch });
    await store.refresh();
    await store.ai.loadProposals();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); store.stop(); });
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".tl-row.ai-pending time")].map((t) => t.textContent)).toEqual(["00:30", "14:00", "23:30"]));
  });

  it("makes the note for a later day when something is first written to it", async () => {
    const { server, screen } = await mount({ preferences: { timezone: "UTC" } });
    button(screen.el, "Next day").click();
    await vi.waitFor(() => expect(screen.el.querySelector("header h1")?.textContent).toBe("Tomorrow"));
    expect(server.state.pages.some((p: { title: string }) => p.title === "2026-11-04")).toBe(false);

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "dentist at 9";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => button(screen.el, "Journal").click());
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(server.state.pages.find((p: { title: string }) => p.title === "2026-11-04")?.body).toMatch(/\*\*\d\d:\d\d · \d{4}-\d\d-\d\d\*\* dentist at 9/));
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("dentist at 9"));
    screen.dispose!();
  });

  it("offers tasks due in the next 3 days in today's free time, soonest first, and lists them on their own day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10));
    const { screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "b", title: "Water plants", status: "inbox", tags: [] },
        { id: "a", title: "Pots and pans", status: "inbox", due_on: "2026-11-04", tags: [] },
        { id: "c", title: "Book the venue", status: "inbox", due_on: "2026-11-06", tags: [] },
        { id: "d", title: "Renew passport", status: "inbox", due_on: "2026-11-07", tags: [] }
      ],
      events: [{ id: "e1", title: "Standup", starts_at: new Date(2026, 10, 3, 13).toISOString(), ends_at: new Date(2026, 10, 3, 14).toISOString(), all_day: false, tags: [] }]
    });
    const timeline = () => screen.el.querySelector(".tl-main")!.textContent;
    freeRow(screen.el, "2 h 30 min free").click();
    expect([screen.el.querySelector(".tl-now-title")?.textContent, ...inFree(screen.el)]).toEqual(["Pots and pans", "Book the venue", "Water plants"]);
    expect(timeline()).not.toContain("Renew passport");
    // An event row ends in its length, as a task row does.
    expect(screen.el.querySelector(".tl-event small")?.textContent).toBe("1 h");

    button(screen.el, "Next day").click();
    await vi.waitFor(() => expect(freeRow(screen.el, "8 h free")).toBeDefined());
    freeRow(screen.el, "8 h free").click();
    expect(inFree(screen.el)).toEqual(["Pots and pans"]);
    expect(timeline()).not.toContain("Water plants");
    screen.dispose!();
  });

  it("shows a task the capture added as a day, time and project, and opens it in the task editor", async () => {
    const server = fakeServer({ today: "2026-11-03", preferences: { timezone: "UTC" }, projects: [{ id: "pr1", name: "Aquamarine releases" }] });
    const args = { title: "Check prod deploy", scheduled_at: "2026-11-04T09:30:00Z", due_on: "2026-11-04", project_id: "pr1", page_id: "p-daily", source_anchor: "22:20" };
    const ai = fakeAi(server, [{ id: "x1", tool: "tasks_create", summary: "Create task “Check prod deploy”", arguments: args, auto_apply: true }]);
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn() };
    const screen = todayScreen(store, nav as unknown as Nav);
    document.body.append(screen.el);
    await wait();
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "check prod deploy around 9:30 tmrw";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => button(screen.el, "Journal").click());
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const row = () => screen.el.querySelector<HTMLElement>('.tray-reply [data-ai-action="x1"], .tray-reply .ai-item');
    await openReply(screen.el);
    await vi.waitFor(() => expect(row()).not.toBeNull());
    // The server saves a capture's tasks at once; this stand-in waits to be accepted.
    button(row()!, "Add task").click();
    await vi.waitFor(() => expect([...row()!.querySelectorAll(".detail")].map((line) => line.textContent)).toEqual([`tomorrow ${store.clock("2026-11-04T09:30:00Z")}`, expect.stringMatching(/^Aquamarine releases, linked to /)]));
    row()!.querySelector<HTMLButtonElement>(".name")!.click();
    expect(nav.task).toHaveBeenCalledWith("t-x1");
    screen.dispose!();
    store.stop();
  });

  it("stamps a message left out of the note with its time and answers under it", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const ai = fakeAi(server, [], { blocks: [{ type: "not_journal" }, { type: "text", text: "Both are on tomorrow's list." }] });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "plan tomorrow: pots and pans";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => button(screen.el, "Journal").click());
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const entry = () => [...screen.el.querySelectorAll(".tray-entry")].find((e) => e.textContent?.includes("pots and pans"));
    await openReply(screen.el);
    await vi.waitFor(() => expect(entry()?.querySelector(".tray-reply")?.textContent).toContain("Both are on tomorrow's list."));
    expect(store.captureChat.messages[0].written).toBeNull();
    expect(entry()!.querySelector("time")!.textContent).toMatch(/^\d\d:\d\d$/);
    screen.dispose!();
    store.stop();
  });

  it("shows under a message why the workflow it asked for didn't start, with Run, then a link to the workflow", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: [{ id: "w1", name: "Weekly review", runs_on: "server" }] });
    const ai = fakeAi(server, [], { blocks: [{ type: "not_journal" }, { type: "workflow", id: "w1", name: "Weekly review" }] });
    server.me.user.ai_enabled = true;
    const answers = [new Response(JSON.stringify({ error: "This workflow is already running." }), { status: 422 }), new Response(JSON.stringify({ run_id: "r7" }), { status: 201 })];
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith("/workflows/w1/run") ? answers.shift()! : ai.fetch(url, init)) });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav;
    const screen = todayScreen(store, nav);
    document.body.append(screen.el);
    await wait();

    void store.captureChat.send("run my weekly review");
    const entry = () => [...screen.el.querySelectorAll(".tray-entry")].find((e) => e.textContent?.includes("run my weekly review"));
    await vi.waitFor(() => expect(entry()?.textContent).toContain("Not started: Weekly review"));
    expect(entry()!.textContent).toContain("This workflow is already running.");

    button(entry()!, "Run Weekly review").click();
    await vi.waitFor(() => expect(entry()!.textContent).toContain("Started: Weekly review"));
    expect(entry()!.textContent).not.toContain("already running");
    button(entry()!, "Open workflow").click();
    expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w1");
    screen.dispose!();
    store.stop();
  });

  it("keeps the line of a workflow asked for from Needs you after a newer message, and says Started once Run starts it", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: [{ id: "w1", name: "Weekly review", runs_on: "server" }] });
    const blocks: unknown[] = [{ type: "workflow", id: "w1", name: "Weekly review" }];
    const ai = fakeAi(server, [], { blocks });
    server.me.user.ai_enabled = true;
    const answers = [new Response(JSON.stringify({ error: "This workflow is already running." }), { status: 422 }), new Response(JSON.stringify({ run_id: "r7" }), { status: 201 })];
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith("/workflows/w1/run") ? answers.shift()! : ai.fetch(url, init)) });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();

    await store.captureChat.answer("Weekly review", { id: "r8", conversation_id: "c9" });
    blocks.length = 0;
    await store.captureChat.send("had lunch");
    const log = screen.el.querySelector(".tray-log")!;
    await vi.waitFor(() => expect(log.textContent).toContain("Not started: Weekly review"));
    button(log, "Run Weekly review").click();
    await vi.waitFor(() => expect(log.textContent).toContain("Started: Weekly review"));
    screen.dispose!();
    store.stop();
  });

  it("opens a reply that waits for a decision, and keeps it folded for the session once folded", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const ai = fakeAi(server, [{ id: "x1", tool: "tasks_create", summary: "Create task “Call the plumber”", arguments: { title: "Call the plumber" }, auto_apply: false }]);
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav;
    let screen = todayScreen(store, nav);
    document.body.append(screen.el);
    await wait();
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "plumber";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const fold = () => screen.el.querySelector<HTMLButtonElement>(".tray-ai-toggle");
    const time = () => screen.el.querySelector(".tray-entry time")!.textContent;
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-reply .ai-item")).not.toBeNull());
    expect([fold()!.getAttribute("aria-expanded"), fold()!.textContent]).toEqual(["true", `Reply to ${time()}: 1 to review`]);
    fold()!.click();
    expect([fold()!.getAttribute("aria-expanded"), fold()!.textContent, screen.el.querySelector(".tray-reply")]).toEqual(["false", `Reply to ${time()}: 1 to review`, null]);
    screen.dispose!();
    screen.el.remove();

    screen = todayScreen(store, nav);
    document.body.append(screen.el);
    await wait();
    expect([fold()!.getAttribute("aria-expanded"), screen.el.querySelector(".tray-reply")]).toEqual(["false", null]);
    screen.dispose!();
    store.stop();
  });

  it("says why a folded reply's Undo failed after a switch of workspace", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    server.me.accounts.push({ id: "a2", name: "Work" });
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [{ id: "x1", tool: "tasks_create", summary: "Create task “Pack”", arguments: { title: "Pack" }, auto_apply: true }]);
    await ai.fetch("https://s/api/v1/ai/actions/x1/apply", { method: "POST" });
    let refuse: (() => void) | undefined;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(url).endsWith("/ai/actions/batch")) return ai.fetch(url, init);
      return new Promise<Response>((done) => { refuse = () => done(Response.json({ error: "The server is busy" }, { status: 503 })); });
    } });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), page: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); store.stop(); });
    await wait();
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "Help pack";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(button(screen.el, "Undo")).toBeDefined());
    button(screen.el, "Undo").click();
    await vi.waitFor(() => expect(refuse).toBeDefined());
    await store.switchWorkspace("a2");
    refuse!();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("The server is busy"));
  });

  it("folds a reply whose changes saved at once into one line that opens it and undoes them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const words = "Dinner with Shurui at the noodle place, she's moving to Melbourne in March and wants a hand packing";
    const ai = fakeAi(server, [
      { id: "x1", tool: "tasks_create", summary: "Create task “Help Shurui pack”", arguments: { title: "Help Shurui pack" }, auto_apply: true },
      { id: "x2", tool: "people_log_interaction", summary: "People: log interaction “2026-12-18”", arguments: { date: "2026-12-18", kind: "meal" }, auto_apply: true, undoable: false },
      // Sent, not a change: left out of the count.
      { id: "x3", tool: "notify_me", summary: "Notify you: “Shurui moves in March”", arguments: { title: "Shurui moves in March" }, auto_apply: true, undoable: false }
    ], { blocks: [
      { type: "text", text: "Logged your dinner with Shurui, who is now in People with a meal entry for today, and added a task to help her pack." },
      { type: "journal", text: "The noodle place closes at nine.", links: [{ words: "noodle place", record: "aquamarine/note-noodles" }] }
    ] });
    server.state.pages.push({ id: "noodles", kind: "page", title: "Noodle House", body: "", updated_at: "2026-11-01T10:00:00Z" });
    // The server saved all of them before the run ended.
    for (const id of ["x1", "x2", "x3"]) await ai.fetch(`https://s/api/v1/ai/actions/${id}/apply`, { method: "POST" });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), page: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = words;
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const fold = () => screen.el.querySelector<HTMLButtonElement>(".tray-ai-toggle")!;
    const time = () => screen.el.querySelector(".tray-entry time")!.textContent;
    await vi.waitFor(() => expect(fold()?.textContent).toBe(`Reply to ${time()}: Task added, interaction logged, linked to Noodle House`));
    expect([screen.el.querySelector(".tray-said")!.textContent, fold().getAttribute("aria-expanded"), screen.el.querySelector(".tray-reply")]).toEqual([words, "false", null]);
    // One Undo, and nothing says it a second time.
    const undos = () => [...screen.el.querySelectorAll(".tray-entry button")].filter((b) => b.textContent!.startsWith("Undo")).length;
    expect([undos(), screen.el.querySelector(".tray-meta")!.textContent]).toEqual([1, ""]);

    fold().click();
    const reply = () => screen.el.querySelector(".tray-reply")!;
    await vi.waitFor(() => expect(reply().querySelectorAll(".ai-item")).toHaveLength(3));
    // Opened, the reply shows whole, and each change by what it is.
    expect(reply().querySelector(".ai-reply")!.textContent).toBe("Logged your dinner with Shurui, who is now in People with a meal entry for today, and added a task to help her pack.");
    // The journal block's text shows neither here nor in the note.
    expect(reply().textContent).not.toContain("closes at nine");
    await store.flush();
    expect(server.state.pages.some((p: any) => p.body?.includes("closes at nine"))).toBe(false);
    const rows = [...reply().querySelectorAll(".ai-item")].map((r) => [r.querySelector(".name")!.textContent, r.querySelector(".state")!.textContent]);
    expect(rows[0]).toEqual(["Help Shurui pack", "Added"]);
    expect(rows[1][0]).toMatch(/^Interaction on 18 Dec/);
    expect(rows[1][1]).toBe("Logged");
    // The notification is listed, and the set's title counts what the folded line counted.
    expect(rows[2][1]).toBe("Sent");
    expect(reply().querySelector(".uc-label")!.textContent).toBe("2 changes");

    // Folded again, Undo takes back the task and the link without opening it.
    fold().click();
    button(screen.el, "Undo").click();
    await vi.waitFor(() => expect(fold().textContent).toBe(`Reply to ${time()}: Interaction logged`));
    expect([server.state.tasks.some((t: { title: string }) => t.title === "Help Shurui pack"), screen.el.querySelector(".tray-reply"), undos()]).toEqual([false, null, 0]);
    await store.flush();
    expect(screen.el.querySelector(".tray-said")!.textContent).toBe(words);
    expect(server.state.pages.some((p: any) => p.body?.includes("[["))).toBe(false);
    screen.dispose!();
    store.stop();
  });

  const task = (id: string, more = {}) => ({ id, tool: "tasks_create", summary: `Create task “${id}”`, arguments: { title: id }, auto_apply: true, ...more });
  const journal = { type: "journal", links: [{ words: "Priya", record: "aquamarine/note-priya" }] };
  const covered = { type: "covered", tasks: [{ id: "t1", title: "Print flyers" }] };
  const waits = { auto_apply: false };
  it.each([
    { came: "only a link", actions: [], blocks: [journal], line: "Linked to PriyaUndo", then: "" },
    { came: "only a task", actions: [task("a")], blocks: [], line: "Task addedUndo", then: "Undone" },
    { came: "two tasks and a link", actions: [task("a"), task("b")], blocks: [journal], line: "2 tasks added, linked to PriyaUndo", then: "Undone" },
    { came: "a change of another kind", actions: [{ id: "e", tool: "events_create", summary: "Create event “Lunch”", arguments: { title: "Lunch", starts_at: "2026-11-04T12:00:00Z", ends_at: "2026-11-04T13:00:00Z" }, auto_apply: true }], blocks: [], line: "Event addedUndo", then: "Undone" },
    { came: "a change that failed", actions: [task("a"), task("fails")], blocks: [], line: "Task added, 1 failedUndo", then: "Failed" },
    { came: "a change undone before", actions: [task("a"), task("b"), task("undone")], blocks: [], line: "2 tasks addedUndo", then: "Undone" },
    { came: "a change that waits, beside a link", actions: [task("a", waits)], blocks: [journal], line: "1 to review, linked to PriyaUndo", then: "1 to review" },
    { came: "a task that is open already", actions: [], blocks: [covered], line: "Already a task: Print flyers for the fair", then: null },
    { came: "a task that is open already and got a day", actions: [{ id: "u", tool: "tasks_update", summary: "Change task “Print flyers for the fair”: due on", arguments: { id: "t1", due_on: "2026-11-04" }, auto_apply: true }], blocks: [covered], line: "Already a task: Print flyers for the fairTask changedUndo", then: "Already a task: Print flyers for the fairUndone" }
  ])("says what became of an entry with $came once, with one Undo for all of it", async ({ actions, blocks, line, then }) => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, tasks: [{ id: "t1", title: "Print flyers for the fair", status: "inbox", position: 1, tags: [] }] });
    server.state.pages.push({ id: "priya", kind: "page", title: "Priya", body: "", updated_at: "2026-11-01T10:00:00Z" });
    const ai = fakeAi(server, actions, { blocks, reply: "", beforeApply: (a, stored) => { if (a.id === "fails") stored.set(a.id, { ...a, status: "failed", error: "not found" }); } });
    for (const a of actions) if (a.auto_apply) await ai.fetch(`https://s/api/v1/ai/actions/${a.id}/apply`, { method: "POST" });
    if (actions.some((a) => a.id === "undone")) await ai.fetch("https://s/api/v1/ai/actions/undone/undo", { method: "POST" });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: ai.fetch });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), page: vi.fn(), task: vi.fn() };
    const screen = todayScreen(store, nav as unknown as Nav);
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); store.stop(); });
    await store.captureChat.send("print stuff and see Priya");
    const said = () => [...screen.el.querySelectorAll(".tray-entry > :is(.tray-meta, .tray-ai)")].map((e) => e.textContent!.replace(/^(.*)Reply to [\d:apm ]+: /i, "$1")).join("");
    await vi.waitFor(() => expect(said()).toBe(line));
    if (then === null) return;
    button(screen.el.querySelector(".tray-entry")!, "Undo").click();
    await vi.waitFor(() => expect(said()).toBe(then));
    await store.flush();
    expect(server.state.pages.some((p: any) => p.body?.includes("[["))).toBe(false);
  });

  it("opens the open task that covered an entry", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const ai = fakeAi(server, [], { blocks: [{ ...covered, tasks: [{ id: "t9", title: "Print flyers" }] }], reply: "" });
    server.me.user.ai_enabled = true;
    const { screen, store, nav } = await mount({}, signedIn(), { ...server, fetch: ai.fetch });
    await store.captureChat.send("print stuff");
    // Not on this device, so its title is the server's.
    await vi.waitFor(() => expect(button(screen.el, "Print flyers")).toBeDefined());
    button(screen.el, "Print flyers").click();
    expect(nav.task).toHaveBeenCalledWith("t9");
  });

  const told = { id: "x1", tool: "notify_me", summary: "Notify you: “Badges are printed”", arguments: { title: "Badges are printed" }, auto_apply: true, undoable: false };
  it.each([
    { came: "only a notification sent", actions: [told], line: /: Notification sent$/ },
    { came: "a failed change beside one", actions: [told, { id: "x2", tool: "notes_append", summary: "Add to “Badges”", arguments: { id: "gone", text: "Printed" }, auto_apply: true }], line: /: Failed$/ }
  ])("says in a folded reply's line what came of a run with $came", async ({ actions, line }) => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const ai = fakeAi(server, actions, { beforeApply: (a, stored) => { if (a.id === "x2") stored.set(a.id, { ...a, status: "failed", error: "not found" }); } });
    for (const { id } of actions) await ai.fetch(`https://s/api/v1/ai/actions/${id}/apply`, { method: "POST" });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "tell me when the badges are printed";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-ai-toggle")?.textContent).toMatch(line));
    screen.dispose!();
    store.stop();
  });

  it("shows a page the capture read from a link as a card that opens it", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const url = "https://www.example.com/apple-pie";
    const ai = fakeAi(server, [], { blocks: [{ type: "link", url, title: "Apple pie", site: "example.com" }] });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = `try this ${url}`;
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const card = () => screen.el.querySelector<HTMLAnchorElement>(".tray-reply a.ai-link-card");
    await openReply(screen.el);
    await vi.waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.getAttribute("href")).toBe(url);
    expect([...card()!.querySelectorAll("span")].map((s) => s.textContent)).toEqual(["Apple pie", "example.com"]);
    screen.dispose!();
    store.stop();
  });

  it("names the Now row and each Do now, and keeps a keyboard Done's focus on the next task's Done", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    // The shell watches focus for every screen.
    const stop = watchFocus();
    const { server, screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "t1", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
        { id: "t2", title: "Tidy desk", status: "planned", due_on: "2026-11-04", duration_minutes: 15, tags: [] }
      ]
    });
    expect(screen.el.querySelector(".tl-now")!.getAttribute("aria-label")).toBe("Now, until 10:30");
    freeRow(screen.el, "6 h 30 min free").click();
    expect(button(screen.el, "Do now: Tidy desk")).toBeDefined();

    const done = button(screen.el, "Done");
    done.focus();
    // A click with no pointer, as Enter gives.
    done.click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").status).toBe("done"));
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Tidy desk"));
    await vi.waitFor(() => expect(document.activeElement).toBe(button(screen.el, "Done")));
    stop();
    screen.dispose!();
  });
});

describe("today tray readings", () => {
  // The device reads the line against today, as the fake server's day.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
  });
  const parses = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: { path: string }) => r.path === "/parse");
  function type(root: ParentNode, value: string, caret = value.length) {
    const box = root.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = value;
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }

  // The checked chip, and the preview's head and fields, or null for none.
  const reading = (root: ParentNode) => {
    const p = root.querySelector<HTMLElement>(".tray-preview");
    return [root.querySelector('.reading-chips [aria-checked="true"]')?.textContent ?? null, p ? [p.querySelector("strong")!.textContent, p.querySelector("span")?.textContent ?? ""] : null];
  };
  const box = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
  const key = (root: ParentNode, k: string, shiftKey = false) => box(root).dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true }));

  // Typed the way people type: boxes, typos, slang, prose, questions.
  it.each([
    ["- [ ] call mum tomorrow 3pm #family", "Task · Tomorrow 15:00", ["Adds a task: call mum", "tomorrow 15:00 · #family"]],
    ["[ ] buy milk !high", "Task", ["Adds a task: buy milk", "High priority"]],
    ["-[] water plants @ the shed", "Task", ["Adds a task: water plants", "@ the shed"]],
    ["call mum tomorow 5pm", "Task · Tomorrow 17:00", ["Adds a task: call mum", "tomorrow 17:00"]],
    ["gotta ring the landlord fri", "Task · Fri 6", ["Adds a task: gotta ring the landlord", "Fri 6"]],
    ["lunch with sam friday 12:30", "Event · Fri 6 12:30–13:30", ["Adds an event: lunch with sam", "Fri 6 12:30–13:30"]],
    ["buy milk", "Journal", null],
    ["slept badly, coffee helped", "Journal", null],
    ["went for a run\n- [ ] book physio tomorrow", "Journal", null],
    ["what is the capital of france?", "Journal", null]
  ])("reads %j on the device", async (typed, checked, preview) => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" } });
    type(screen.el, typed);
    await vi.waitFor(() => expect(reading(screen.el)).toEqual([checked, preview]));
    expect(parses(server)).toEqual([]);
    screen.dispose!();
    store.stop();
  });

  it("offers Ask AI only with the AI on, and picks it for a question", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: server.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    type(screen.el, "what is the capital of france?");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Ask AI"));
    expect([...screen.el.querySelectorAll(".reading-chips [role=radio]")].map((c) => c.textContent)).toEqual(["Task", "Journal", "Ask AI"]);
    screen.dispose!();
    store.stop();
  });

  it.each([
    ["every Friday 4pm summarise my week", "Summarise my week", { kind: "schedule", days: "FR", run_at: "16:00" }, "Fri at"],
    ["evry weekday at 9am send me a digest of overdue tasks", "Send me a digest of overdue tasks", { kind: "schedule", days: "weekdays", run_at: "09:00" }, "Weekdays at"],
    ["every 6 hours tidy my inbox notes", "Tidy my inbox notes", { kind: "interval", every_hours: 6 }, "Every 6 hours"],
    ["when a task is completed, add it to the done log", "Add it to the done log", { kind: "change", on_record: "Task", on_action: "completed" }, "When a task is completed"]
  ])("reads %j as a workflow with the AI on, and Enter opens its form filled", async (typed, instructions, start, when) => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: server.fetch });
    await store.refresh();
    const open = vi.fn();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open, ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    const tasks = server.state.tasks.length;
    type(screen.el, typed);
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Workflow"));
    expect((reading(screen.el)[1] as string[])[0]).toBe(`New workflow: ${instructions}`);
    expect((reading(screen.el)[1] as string[])[1]).toContain(when);
    box(screen.el).focus();
    key(screen.el, "Enter");
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    const [route, query] = (open.mock.calls[0][0] as string).split("?");
    expect(route).toBe("workflows");
    expect(JSON.parse(new URLSearchParams(query).get("draft")!)).toEqual({ start: expect.objectContaining(start), instructions });
    expect(server.state.tasks).toHaveLength(tasks);
    expect(server.state.requests.some((r: { path: string }) => r.path === "/ai/ask" || r.path.startsWith("/ai/conversations"))).toBe(false);
    screen.dispose!();
    store.stop();
  });

  // A repeated chore stays a task, with Workflow offered last; the core's
  // own table (intent.rs) holds the wider set of phrasings.
  it.each([
    ["clean the bathroom every saturday", "Task"],
    ["evry sunday clean teh kitchen", "Task"],
    ["take out the bins every tuesday 7pm", "Task"],
    ["each morning sort my inbox notes", "Workflow"]
  ])("picks %j as %s with the AI on, and offers Workflow last", async (typed, checked) => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: server.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    type(screen.el, typed);
    await vi.waitFor(() => expect((reading(screen.el)[0] as string | null)?.split(" · ")[0]).toBe(checked));
    expect([...screen.el.querySelectorAll(".reading-chips [role=radio]")].map((c) => c.textContent).at(-1)).toBe("Workflow");
    screen.dispose!();
    store.stop();
  });

  const runChips = (root: ParentNode) => [...root.querySelectorAll(".reading-chips [role=radio]")].map((c) => c.textContent!).filter((label) => label.startsWith("Run "));
  const mine = [
    { id: "w1", name: "Weekly review", runs_on: "server", enabled: true, starts: [{ kind: "schedule", days: "FR", run_at: "16:00" }] },
    { id: "w2", name: "Inbox triage", runs_on: "server", enabled: true, starts: [{ kind: "schedule", days: "MO", run_at: null }] },
    { id: "w3", name: "Inbox triage", runs_on: "server", enabled: true, starts: [{ kind: "interval", every_hours: 6 }] },
    { id: "w4", name: "Expense report", runs_on: "server", enabled: false, starts: [] },
    { id: "w5", name: "Travel plan", runs_on: "server", enabled: true, proposed_by: "Codex", starts: [] },
    { id: "w6", name: "Travel plans", runs_on: "server", enabled: true, starts: [] },
    { id: "w7", name: "Summarise the client meetings for Alpha", runs_on: "server", enabled: true, starts: [{ kind: "schedule", days: "TU", run_at: null }] },
    { id: "w8", name: "Summarise the client meetings for Alpine", runs_on: "server", enabled: true, starts: [{ kind: "schedule", days: "TH", run_at: null }] },
    { id: "w9", name: "Book the hall", runs_on: "server", enabled: true, starts: [{ kind: "change", on_record: "Task", on_action: "tagged:ready" }] },
    { id: "w10", name: "Book the hall", runs_on: "server", enabled: true, starts: [{ kind: "change", on_record: "Task", on_action: "completed" }] }
  ];

  // The shared table (dates/run_line_cases.json) holds the wider set of
  // phrasings. "Travel plan" is not accepted yet, so its line starts nothing,
  // not even "Travel plans".
  it.each([
    ["run my weekly review", "Run Weekly review", ["Run Weekly review"]],
    ["strat teh weekly reveiw pls", "Journal", ["Run Weekly review"]],
    ["run summarise the client meetings", "Journal", ["Run Summarise the client meetings for A… · Tue", "Run Summarise the client meetings for A… · Thu"]],
    ["finished my weekly review, felt good", "Journal", []],
    ["weekly review every friday 4pm", "Task", []],
    ["do the weekly review friday 3pm", "Task", ["Run Weekly review"]],
    ["run inbox triage", "Journal", ["Run Inbox triage · Mon", "Run Inbox triage · Every 6 hours"]],
    ["run book the hall", "Journal", ["Run Book the hall · When a task gets the tag ready", "Run Book the hall · When a task is completed"]],
    ["run the expense report", "Journal", []],
    ["run my travel plan", "Journal", []],
    ["- [ ] run my weekly review", "Task", []]
  ])("picks %j as %s and offers the workflows it names", async (typed, checked, offered) => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: mine });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: server.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    box(screen.el).focus();
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string }) => r.path === "/workflows")).toBe(true));
    await wait();
    type(screen.el, typed);
    await vi.waitFor(() => expect((reading(screen.el)[0] as string | null)?.split(" · ")[0]).toBe(checked));
    expect(runChips(screen.el)).toEqual(offered);
    screen.dispose!();
    store.stop();
  });

  it("offers a workflow whose list arrives after the words, and picks it only at the next keystroke", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: mine });
    server.me.user.ai_enabled = true;
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    const store = new Store(signedIn(), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => { if (String(url).endsWith("/workflows")) await held; return server.fetch(url, init); } });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    type(screen.el, "run my weekly review");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Journal"));
    answer();
    await vi.waitFor(() => expect(runChips(screen.el)).toEqual(["Run Weekly review"]));
    expect(reading(screen.el)[0]).toBe("Journal");
    type(screen.el, "run my weekly review ");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Run Weekly review"));
    screen.dispose!();
    store.stop();
  });

  it("keeps a line that says more than the workflow to start in the note, and sends it to no model", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: mine });
    server.me.user.ai_enabled = true;
    const store = new Store(signedIn(), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith("/workflows/w1/run") ? new Response(JSON.stringify({ run_id: "r7" }), { status: 201 }) : server.fetch(url, init)) });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    type(screen.el, "run my weekly review and add milk");
    await vi.waitFor(() => expect(runChips(screen.el)).toEqual(["Run Weekly review"]));
    button(screen.el, "Run Weekly review").click();
    box(screen.el).focus();
    key(screen.el, "Enter");
    const log = screen.el.querySelector(".tray-log")!;
    await vi.waitFor(() => expect(log.textContent).toContain("Started: Weekly review"));
    await vi.waitFor(() => expect(log.querySelector(".tray-entry")?.textContent).toContain("run my weekly review and add milk"));
    await vi.waitFor(() => expect(server.state.pages.some((p: { body?: string }) => p.body?.includes("run my weekly review and add milk"))).toBe(true));
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method !== "GET" && r.path.startsWith("/ai"))).toBe(false);
    screen.dispose!();
    store.stop();
  });

  it("starts the workflow a line names on Enter, shows why one did not start, and writes nothing to the journal", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" }, workflows: mine });
    server.me.user.ai_enabled = true;
    const answers = [new Response(JSON.stringify({ error: "This workflow is already running." }), { status: 422 }), new Response(JSON.stringify({ run_id: "r7" }), { status: 201 })];
    const store = new Store(signedIn(), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => (String(url).endsWith("/workflows/w1/run") ? answers.shift()! : server.fetch(url, init)) });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), ai: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    const tasks = server.state.tasks.length;
    box(screen.el).focus();
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string }) => r.path === "/workflows")).toBe(true));
    await wait();
    type(screen.el, "run my weekly review");
    await vi.waitFor(() => expect(reading(screen.el)).toEqual(["Run Weekly review", null]));
    box(screen.el).focus();
    key(screen.el, "Enter");
    const log = screen.el.querySelector(".tray-log")!;
    await vi.waitFor(() => expect(log.textContent).toContain("Not started: Weekly review"));
    expect(log.textContent).toContain("This workflow is already running.");
    expect(box(screen.el).value).toBe("");
    button(log, "Run Weekly review").click();
    await vi.waitFor(() => expect(log.textContent).toContain("Started: Weekly review"));
    expect(log.querySelectorAll(".tray-entry")).toHaveLength(0);
    expect(server.state.tasks).toHaveLength(tasks);
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method !== "GET" && /^\/(ai|pages|captures)/.test(r.path))).toBe(false);
    screen.dispose!();
    store.stop();
  });

  it("offers no Workflow reading with the AI off", async () => {
    const { store, screen } = await mount({ preferences: { timezone: "UTC" } });
    type(screen.el, "every Friday 4pm summarise my week");
    await vi.waitFor(() => expect(reading(screen.el)[0]).not.toBeNull());
    expect([...screen.el.querySelectorAll(".reading-chips [role=radio]")].map((c) => c.textContent)).not.toContain("Workflow");
    screen.dispose!();
    store.stop();
  });

  it("makes the task a line reads as, says it once in a line above the box with Undo, and writes nothing to the journal", async () => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, projects: [{ id: "pr1", name: "Spring hackathon", keyword: "hackathon" }] });
    type(screen.el, "venue walkthrough fri 3pm #hackathon");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Task · Fri 6 15:00"));
    box(screen.el).focus();
    key(screen.el, "Enter");

    const line = () => screen.el.querySelector<HTMLElement>(".today-tray > .landed[role=status]");
    const shown = () => [".landed-title", ".landed-when", ".landed-more"].map((part) => line()?.querySelector(part)?.textContent);
    await vi.waitFor(() => expect(shown()).toEqual(["Saved: venue walkthrough", `Fri 6, ${store.clock("2026-11-06T15:00:00Z")}`, "Spring hackathon"]));
    expect(line()!.nextElementSibling).toBe(box(screen.el).form);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(box(screen.el));
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("venue walkthrough"));
    expect(server.state.pages.some((p: { body?: string }) => p.body?.includes("venue walkthrough"))).toBe(false);
    expect(screen.el.querySelector(".tray-entry")).toBeNull();

    button(line()!, "Undo").focus();
    button(line()!, "Undo").click();
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("venue walkthrough"));
    await vi.waitFor(() => expect(line()).toBeNull());
    expect(document.activeElement).toBe(box(screen.el));
    screen.dispose!();
    store.stop();
  });

  it("opens the saved record from its line, closes the line on Escape and Close, and shows only the newest entry", async () => {
    const { server, store, screen, nav } = await mount({ preferences: { timezone: "UTC" }, tasks: [] });
    const line = () => screen.el.querySelector<HTMLElement>(".landed");
    const title = () => line()?.querySelector(".landed-title")?.textContent;
    const enter = (text: string) => { type(screen.el, text); box(screen.el).focus(); key(screen.el, "Enter"); };
    enter("call the florist tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: call the florist"));
    enter("order chairs tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: order chairs"));
    button(line()!, "Open task").click();
    expect(nav.task).toHaveBeenCalledWith(server.state.tasks.find((t: { title: string }) => t.title === "order chairs").id);
    expect(line()).toBeNull();

    enter("print the badges tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: print the badges"));
    key(screen.el, "Escape");
    expect(line()).toBeNull();

    enter("book the van tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: book the van"));
    button(line()!, "Close").focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect([line(), document.activeElement]).toEqual([null, box(screen.el)]);

    enter("sweep the hall tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: sweep the hall"));
    enter("The hall smells of paint");
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("smells of paint"));
    expect(line()).toBeNull();
    screen.dispose!();
    store.stop();
  });

  it("an undo that ends after a newer record came leaves the newer one's line", async () => {
    const { store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [] });
    const title = () => screen.el.querySelector(".landed-title")?.textContent;
    const enter = (text: string) => { type(screen.el, text); box(screen.el).focus(); key(screen.el, "Enter"); };
    enter("call the florist tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: call the florist"));
    let go!: () => void;
    const held = new Promise<void>((resolve) => (go = resolve));
    const remove = store.deleteTask.bind(store);
    vi.spyOn(store, "deleteTask").mockImplementation(async (id) => { await held; return remove(id); });
    button(screen.el.querySelector(".landed")!, "Undo").click();
    enter("order chairs tomorrow");
    await vi.waitFor(() => expect(title()).toBe("Saved: order chairs"));
    go();
    await vi.waitFor(() => expect([...store.tasks.values()].map((t) => t.title)).toEqual(["order chairs"]));
    await wait();
    expect(title()).toBe("Saved: order chairs");
    screen.dispose!();
    store.stop();
  });

  it("makes one task of a line read as several when that is picked with Tab", async () => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [] });
    type(screen.el, "essay friday, quiz monday");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("2 tasks"));
    expect([...screen.el.querySelectorAll(".tray-preview > span")].map((line) => line.textContent)).toEqual(["essay · Fri 6", "quiz · Mon 9"]);
    box(screen.el).focus();
    key(screen.el, "Tab");
    await vi.waitFor(() => expect(reading(screen.el)).toEqual(["1 task", ["Adds a task: essay, quiz monday", "Fri 6"]]));
    key(screen.el, "Enter");
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["essay, quiz monday"]));
    screen.dispose!();
    store.stop();
  });

  const CRAFT = "- [ ] pack the craft box\n  - [ ] glue sticks\n    - [ ] safety scissors";
  const under = (server: ReturnType<typeof fakeServer>) => {
    const tasks: { id: string; title: string; parent_id?: string }[] = server.state.tasks;
    return tasks.map((t) => [t.title, tasks.find((p) => p.id === t.parent_id)?.title ?? null]);
  };

  it("saves indented task boxes as subtasks, counts them in the saved line, and Undo removes them all", async () => {
    await wasmReady;
    clearUndo();
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [] });
    type(screen.el, CRAFT);
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".tray-preview > *")].map((l) => l.textContent)).toEqual(["Adds 3 tasks", "pack the craft box", "\u2003glue sticks", "\u2003safety scissors"]));
    box(screen.el).focus();
    key(screen.el, "Enter");
    const saved = [["pack the craft box", null], ["glue sticks", "pack the craft box"], ["safety scissors", "pack the craft box"]];
    await vi.waitFor(() => expect(under(server)).toEqual(saved));
    const line = () => document.querySelector<HTMLElement>(".landed");
    await vi.waitFor(() => expect(line()?.querySelector(".landed-title")?.textContent).toBe("Saved: 3 tasks"));
    expect(button(line()!, "Open task")).toBeUndefined();
    button(line()!, "Undo all").click();
    await vi.waitFor(() => expect(server.state.tasks).toEqual([]));
    await redoLast();
    await vi.waitFor(() => expect(under(server)).toEqual(saved));
    screen.dispose!();
    store.stop();
  });

  it("sends indented boxes typed offline as subtasks once back online, and none of them after Undo", async () => {
    await wasmReady;
    clearUndo();
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [] });
    const enter = async () => {
      type(screen.el, CRAFT);
      box(screen.el).focus();
      key(screen.el, "Enter");
      await vi.waitFor(() => expect(store.outbox).toHaveLength(3));
    };
    server.state.down = true;
    await enter();
    await undoLast();
    server.state.down = false;
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    server.state.down = true;
    await enter();
    server.state.down = false;
    await store.flush();
    expect(under(server)).toEqual([["pack the craft box", null], ["glue sticks", "pack the craft box"], ["safety scissors", "pack the craft box"]]);
    screen.dispose!();
    store.stop();
  });

  it("suggests a length from similar done tasks and gives the new task that length only once tapped", async () => {
    await wasmReady;
    const done = (id: string) => ({ id, title: "Tidy the garage", status: "done", tags: [], completed_at: "2026-11-01T10:00:00Z", actual_minutes: 120 });
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [done("d1"), done("d2")] });
    type(screen.el, "- [ ] tidy the garage");
    const chip = () => screen.el.querySelector<HTMLButtonElement>(".tray-length");
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Tasks like this took about 2 h · Use 2 h"));
    expect(chip()!.getAttribute("aria-pressed")).toBe("false");
    chip()!.click();
    await vi.waitFor(() => expect(chip()!.getAttribute("aria-pressed")).toBe("true"));
    box(screen.el).focus();
    key(screen.el, "Enter");
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string; title: string }) => t.title === "tidy the garage")).toMatchObject({ duration_minutes: 120 }));
    screen.dispose!();
    store.stop();
  });

  it("gives the tapped length to no task once the line makes several", async () => {
    await wasmReady;
    const done = (id: string) => ({ id, title: "Tidy the garage", status: "done", tags: [], completed_at: "2026-11-01T10:00:00Z", actual_minutes: 120 });
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" }, tasks: [done("d1"), done("d2")] });
    type(screen.el, "tidy the garage friday");
    const chip = () => screen.el.querySelector<HTMLButtonElement>(".tray-length");
    await vi.waitFor(() => expect(chip()?.textContent?.trim()).toBe("Tasks like this took about 2 h · Use 2 h"));
    chip()!.click();
    await vi.waitFor(() => expect(chip()!.getAttribute("aria-pressed")).toBe("true"));
    type(screen.el, "tidy the garage friday, quiz monday");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("2 tasks"));
    box(screen.el).focus();
    key(screen.el, "Enter");
    const made = () => server.state.tasks.filter((t: { status?: string }) => t.status !== "done").map((t: { title: string; duration_minutes?: number | null }) => [t.title, t.duration_minutes ?? null]);
    await vi.waitFor(() => expect(made()).toEqual([["tidy the garage", null], ["quiz", null]]));
    screen.dispose!();
    store.stop();
  });

  it("steps through the readings with Tab and Shift+Tab, lets the key leave the box past either end, and writes a line picked as Journal to the note", async () => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" } });
    type(screen.el, "dentist at 9");
    await vi.waitFor(() => expect(reading(screen.el)[0]).toBe("Event · Today 09:00–10:00"));
    // dispatchEvent answers false when the key was used by the box.
    expect(key(screen.el, "Tab", true)).toBe(false);
    expect(reading(screen.el)[0]).toBe("Task · Today 09:00");
    expect(key(screen.el, "Tab", true)).toBe(true);
    expect(key(screen.el, "Tab")).toBe(false);
    expect(key(screen.el, "Tab")).toBe(false);
    expect(reading(screen.el)[0]).toBe("Journal");
    expect(key(screen.el, "Tab")).toBe(true);
    key(screen.el, "Enter");
    await vi.waitFor(() => expect(server.state.pages.find((p: { title: string }) => p.title === "2026-11-03")?.body).toMatch(/\*\*\d\d:\d\d\*\* dentist at 9/));
    expect(server.state.events ?? []).toEqual([]);
    expect(screen.el.querySelector(".reading-chips")).toBeNull();
    screen.dispose!();
    store.stop();
  });

  it("while notes are encrypted, reads the line and a member's @name on the device and sends nothing to be parsed", async () => {
    const member = (n: number, name: string) => ({ id: `m${n}`, role: n === 1 ? "owner" : "member", user_id: `u${n}`, name, email_address: `${n}@example.com`, you: n === 1, created_at: `2026-11-0${n}T10:00:00Z` });
    const server = fakeServer({ preferences: { timezone: "UTC" }, members: [member(1, "Ada"), member(2, "Ben Okafor"), member(3, "José Ruiz"), member(4, "Sam Ng"), member(5, "Sam Ito")] });
    const { store, screen } = await mount(undefined, undefined, server);
    await encryptPages(server, store, "sealed\n");
    await vi.waitFor(() => expect(store.shared).toBe(true));
    const cases: [string, [string, string]][] = [
      ["- [ ] fix the gate @ben", ["Adds a task: fix the gate", "For Ben Okafor"]],
      ["- [ ] fix the gate @BEN okafor tomorrow", ["Adds a task: fix the gate", "tomorrow · For Ben Okafor"]],
      ["- [ ] pay rent @jose", ["Adds a task: pay rent", "For José Ruiz"]],
      ["- [ ] pay rent @José", ["Adds a task: pay rent", "For José Ruiz"]],
      ["- [ ] lunch @sam ito", ["Adds a task: lunch", "For Sam Ito"]],
      // Two Sams, a non-member, a place, an email and a line of only the
      // name: no member, so the "@" is a place or stays in the title.
      ["- [ ] lunch @sam", ["Adds a task: lunch", "@ sam"]],
      ["- [ ] call @greg", ["Adds a task: call", "@ greg"]],
      ["- [ ] meet @ the office", ["Adds a task: meet", "@ the office"]],
      ["- [ ] email ben@example.com", ["Adds a task: email ben@example.com", ""]],
      ["- [ ] @ben", ["Adds a task: @ben", "@ ben"]]
    ];
    for (const [typed, shown] of cases) {
      type(screen.el, typed);
      await wait();
      expect([typed, reading(screen.el)[1]]).toEqual([typed, shown]);
    }
    expect(parses(server)).toEqual([]);
    screen.dispose!();
    store.stop();
  });
});

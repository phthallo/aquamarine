// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { fireEvent } from "@solidjs/testing-library";
import { filterCount } from "../src/views/task_filters";
import { pickFilter } from "./pick_filter";
import { screen as screenOf } from "./screen_media";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { viewsScreen } from "../src/screens/views";
import { Shell, type Nav } from "../src/screens/shell";
import { render } from "solid-js/web";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nav = { task() {}, newTask() {}, capture() {}, replace() {} } as unknown as Nav;
const tasks = [
  { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"] },
  { id: "t2", title: "Write report", status: "inbox", position: 2, tags: ["work"] }
];

async function setup() {
  const server = fakeServer({ tasks: structuredClone(tasks) });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

const titles = (el: HTMLElement) => [...el.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent);
// Solid delegates clicks through the document, so the screen is attached first.
const pickTag = (el: HTMLElement, tag: string) => {
  document.body.append(el);
  pickFilter(el, "Tag", `#${tag}`);
};

describe("views screen filters", () => {
  it("saves the global filter as a preference and applies it to the main tab", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    expect(titles(main.el)).toEqual(["Buy milk", "Write report"]);
    pickTag(main.el, "home");
    expect(titles(main.el)).toEqual(["Buy milk"]);
    await wait(450);
    expect((store.preferences.task_filter as { tag: string }).tag).toBe("home");
    expect(viewsScreen(store, nav, "list").filter.tag).toBe("home");
  });

  const type = (el: HTMLElement, text: string) => {
    const search = el.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = text;
    search.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const toggle = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(".filter-btn")!.click();
  const bar = (el: HTMLElement) => el.querySelector<HTMLInputElement>("input[type=search]")?.value ?? null;

  it("keeps typed text between screens, with the bar open, and drops it on a reload, which keeps the other parts", async () => {
    const { server, store } = await setup();
    const main = viewsScreen(store, nav, "list");
    pickTag(main.el, "home");
    type(main.el, "milk");
    main.dispose!();
    main.el.remove();
    const back = viewsScreen(store, nav, "list");
    expect([titles(back.el), bar(back.el)]).toEqual([["Buy milk"], "milk"]);
    await store.flush();
    expect(server.me.account.preferences.task_filter).toMatchObject({ tag: "home", text: "" });

    const again = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await again.refresh();
    const reloaded = viewsScreen(again, nav, "list");
    expect([reloaded.filter.tag, reloaded.filter.text, bar(reloaded.el)]).toEqual(["home", "", ""]);
  });

  it("saves the parts of the global filter that a newer app wrote with a change to another", async () => {
    const { store } = await setup();
    await store.updatePreferences({ task_filter: { status: "waiting", when: "next_year" } });
    const main = viewsScreen(store, nav, "list");
    pickTag(main.el, "home");
    main.dispose!();
    expect(store.preferences.task_filter).toMatchObject({ status: "waiting", when: "next_year", tag: "home" });
  });

  it("moves the days of an open screen on at the workspace's midnight, by its week start", async () => {
    const at = (zoned: string) => vi.setSystemTime(new Date(zoned));
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: new Date("2026-12-26T23:59:30+11:00") });
    onTestFinished(() => { vi.useRealTimers(); });
    const due = (id: string, due_on: string) => ({ id, title: due_on, status: "inbox", position: 1, tags: [], due_on });
    const server = fakeServer({ tasks: [due("t1", "2026-12-26"), due("t2", "2026-12-27")], preferences: { timezone: "Australia/Sydney", week_start: "sunday" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { el, dispose } = viewsScreen(store, nav, "list", { scope: "local", filter: { when: "this_week" } });
    expect(titles(el)).toEqual(["2026-12-26"]);
    at("2026-12-26T23:59:31+11:00");
    vi.advanceTimersByTime(60_000);
    expect(titles(el)).toEqual(["2026-12-27"]);
    dispose!();
  });

  it("does not bring back text that an older version saved", async () => {
    const server = fakeServer({ tasks: structuredClone(tasks), preferences: { task_filter: { status: "open", text: "report" } } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const main = viewsScreen(store, nav, "list");
    expect([titles(main.el), filterCount(main.filter)]).toEqual([["Buy milk", "Write report"], 0]);
  });

  it("does not carry typed text into the workspace switched to", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    document.body.append(main.el);
    type(main.el, "milk");
    store.chooseWorkspace("a2");
    main.dispose!();
    main.el.remove();
    expect(viewsScreen(store, nav, "list").filter.text).toBe("");
  });

  it.each(["global"] as const)("clears the text and keeps the other parts when the bar of a %s filter closes", async (scope) => {
    // The row closes only on a phone and in a narrow pane.
    screenOf(390, 844, "fine");
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { store } = await setup();
    const { el } = viewsScreen(store, nav, "list", { scope });
    document.body.append(el);
    toggle(el);
    pickTag(el, "home");
    type(el, "report");
    expect(titles(el)).toEqual([]);
    toggle(el);
    expect([titles(el), bar(el)]).toEqual([["Buy milk"], null]);
    toggle(el);
    expect(bar(el)).toBe("");
    el.remove();
  });

  it("opens the bar of a list opened with text", async () => {
    const { store } = await setup();
    const { el } = viewsScreen(store, nav, "list", { scope: "local", filter: { text: "milk" } });
    expect([titles(el), bar(el)]).toEqual([["Buy milk"], "milk"]);
  });

  it("shows finished tasks in the board's Done column under the default Open filter, and nowhere in the planner", async () => {
    const server = fakeServer({ tasks: [...tasks, { id: "t3", title: "Filed taxes", status: "done", position: 3, board_column: 0, due_on: "2026-11-02", completed_at: "2026-11-02T10:00:00Z", tags: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const board = viewsScreen(store, nav, "kanban", { scope: "local" });
    // Done starts folded; the click is delegated, so the board must be in the document.
    document.body.append(board.el);
    board.el.querySelector<HTMLButtonElement>(".vfold")!.click();
    board.el.remove();
    const columns = [...board.el.querySelectorAll(".vcol")].map((c) => [...c.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent));
    expect(columns).toEqual([["Buy milk", "Write report"], [], [], ["Filed taxes"]]);
    expect(titles(viewsScreen(store, nav, "planner", { scope: "local" }).el)).not.toContain("Filed taxes");
  });

  it("says that nothing matches only when no row is left, finished ones included", async () => {
    const { store } = await setup();
    const { el } = viewsScreen(store, nav, "list", { scope: "local" });
    pickTag(el, "home");
    el.querySelector<HTMLButtonElement>(".vcard .check-btn")!.click();
    await vi.waitFor(() => expect(store.tasks.get("t1")!.status).toBe("done"));
    expect(titles(el)).toEqual(["Buy milk"]);
    expect(el.textContent).not.toContain("Nothing matches these filters");

    const search = el.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "no such task";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(el.textContent).toContain("Nothing matches “no such task” with these filters"));
    expect(titles(el)).toEqual([]);
  });

  it("keeps a local filter to its own screen", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    const pane = viewsScreen(store, nav, "list", { scope: "local" });
    pickTag(pane.el, "work");
    expect(titles(pane.el)).toEqual(["Write report"]);
    expect(titles(main.el)).toEqual(["Buy milk", "Write report"]);
    await wait(450);
    expect(store.preferences.task_filter).toBeUndefined();
    expect(pane.filter.tag).toBe("work");
  });

  it("saves a global filter change made just before the screen closes", async () => {
    const { store } = await setup();
    const main = viewsScreen(store, nav, "list");
    pickTag(main.el, "home");
    main.dispose!();
    main.el.remove();
    await wait(10);
    expect((store.preferences.task_filter as { tag: string }).tag).toBe("home");
  });

  it("does not carry a filter change into the workspace switched to", async () => {
    const { store, server } = await setup();
    const main = viewsScreen(store, nav, "list");
    pickTag(main.el, "home");
    store.chooseWorkspace("a2");
    main.dispose!();
    main.el.remove();
    await wait(450);
    const sent = server.state.requests.filter((r: { body?: { preferences?: object } }) => r.body?.preferences && "task_filter" in r.body.preferences);
    expect(sent).toEqual([]);
  });

  it.each([
    ["done", "done"],
    ["inbox", "open"]
  ])("keeps the %s status when a project tab is picked, except the inbox's", async (status, kept) => {
    const server = fakeServer({ tasks, projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const pane = viewsScreen(store, nav, "list", { scope: "local", filter: { status } });
    document.body.append(pane.el);
    [...pane.el.querySelectorAll<HTMLButtonElement>(".view-tabs [role=tab]")].find((c) => c.textContent?.includes("Work"))!.click();
    expect([pane.filter.status, pane.filter.project_id]).toEqual([kept, "pr1"]);
    expect(pane.el.querySelector("[role=tab][aria-selected=true]")!.getAttribute("data-drag")).toBe("project");
    pane.el.remove();
  });
});

describe("the keys of Lists", () => {
  const open = async (extra: object = {}) => {
    const server = fakeServer({ tasks: tasks.map((t) => ({ ...t, ...extra })) });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/tasks/list";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    onTestFinished(() => { dispose(); root.remove(); });
    await vi.waitFor(() => expect(root.querySelectorAll("[data-row], .task").length).toBeGreaterThan(0));
    return { root, server, store };
  };

  it("shows the search field on / and puts the letters typed next in it", async () => {
    const { root, store } = await open();
    fireEvent.keyDown(document.body, { key: "/" });
    const field = root.querySelector<HTMLInputElement>('input[aria-label="Search tasks"]')!;
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "f" });
    expect(store.runningFocus).toBeNull();
  });

  it.each([["a task", {}, null], ["a paused task", { paused_at: "2026-11-02T10:00:00Z" }, expect.any(String)]])("offers Undo when F starts focus on %s, which stops the session and goes back to the list", async (_name, extra, pausedAt) => {
    const { root, store } = await open(extra);
    root.querySelector<HTMLElement>("[data-row], .task")!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "f" });
    await vi.waitFor(() => expect(location.hash).toBe("#/focus"));
    const task = store.runningFocus!.task_id!;
    expect(document.getElementById("note")!.textContent).toContain(`Started focus on ${store.tasks.get(task)!.title}`);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await vi.waitFor(() => expect(location.hash).toBe("#/tasks/list"));
    expect(store.runningFocus).toBeNull();
    expect(store.tasks.get(task)!.paused_at ?? null).toEqual(pausedAt);
  });

  it("leaves a session for another task running on Undo after F, when that session was started on another device", async () => {
    const { root, server, store } = await open();
    root.querySelector<HTMLElement>("[data-row], .task")!.focus();
    server.state.focusSessions.push({ id: "f1", task_id: "t2", task_title: "Write report", started_at: new Date().toISOString(), ended_at: null, planned_minutes: 25, outcome: null });
    fireEvent.keyDown(document.activeElement!, { key: "f" });
    await vi.waitFor(() => expect(store.runningFocus?.task_id).toBe("t1"));
    await store.flush();
    expect(store.runningFocus!.task_id).toBe("t2");
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("That focus session has already ended."));
    expect(store.runningFocus!.id).toBe("f1");
  });
});

describe("whose tasks Lists shows", () => {
  const ben = { id: "m2", role: "member", user_id: "u2", name: "Ben", email_address: "ben@example.com", you: false, created_at: "2026-11-02T10:00:00Z" };
  const ada = { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" };
  const assigned = [
    { id: "a1", title: "Mine", status: "inbox", position: 1, tags: [], assignee_id: "u1" },
    { id: "a2", title: "Ben's", status: "inbox", position: 2, tags: [], assignee_id: "u2" },
    { id: "a3", title: "Anyone's", status: "inbox", position: 3, tags: [], assignee_id: null }
  ];

  it("in a shared workspace starts at Mine, keeps Everyone as a preference and leaves the filter's Clear alone", async () => {
    const server = fakeServer({ tasks: assigned, members: [ada, ben] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = viewsScreen(store, nav, "list");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(titles(screen.el)).toEqual(["Mine", "Anyone's"]));
    const everyone = [...screen.el.querySelectorAll<HTMLButtonElement>(".task-owner button")].find((b) => b.textContent === "Everyone")!;
    everyone.click();
    await vi.waitFor(() => expect(titles(screen.el)).toEqual(["Mine", "Ben's", "Anyone's"]));
    await vi.waitFor(() => expect(store.pref("task_owner")).toBe("everyone"));
    expect(filterCount(viewsScreen(store, nav, "list").filter)).toBe(0);
    screen.el.remove();
  });

  it("in a workspace of one has no choice and shows every task", async () => {
    const server = fakeServer({ tasks: assigned });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = viewsScreen(store, nav, "list");
    await wait(20);
    expect(screen.el.querySelector(".task-owner")).toBeNull();
    expect(titles(screen.el)).toEqual(["Mine", "Ben's", "Anyone's"]);
  });
});

describe("a task the server refused after reconnecting", () => {
  async function refusedOnce(text = "Pick up the dry cleaning") {
    const server = fakeServer({ tasks: tasks.map((t) => ({ ...t })) });
    let refuse = true;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (refuse && init.method === "POST" && new URL(String(url)).pathname.endsWith("/captures")) {
        refuse = false;
        return new Response(JSON.stringify({ error: "Title is too long" }), { status: 422 });
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const told: string[] = [];
    store.addEventListener("refused", (e) => told.push((e as CustomEvent<string>).detail));
    const errors = new Set<string>();
    store.addEventListener("change", () => { if (store.error) errors.add(store.error); });
    server.state.down = true;
    await store.capture(text).catch(() => {});
    server.state.down = false;
    errors.clear();
    await store.sync();
    await store.flush();
    const screen = viewsScreen(store, nav, "list");
    document.body.append(screen.el);
    const card = () => [...screen.el.querySelectorAll<HTMLElement>(".vcard")].find((c) => c.textContent?.includes("Pick up the dry cleaning"));
    return { server, store, screen, card, told, errors };
  }
  const button = (el: HTMLElement, label: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === label)!;

  it("says Not saved on its card, once, and Try again sends it", async () => {
    const { server, store, screen, card, told, errors } = await refusedOnce();
    expect(card()!.querySelector(".draft-error")!.textContent).toContain("Not saved: Title is too long");
    expect(told).toEqual([]);
    // The card says it; the sync is not failed with a Retry that only refreshes.
    expect([...errors]).toEqual([]);
    expect(store.notSaved).toHaveLength(1);
    button(card()!, "Try again").click();
    await wait(50);
    await store.flush();
    expect(card()!.querySelector(".draft-error")).toBeNull();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("Pick up the dry cleaning");
    screen.el.remove();
  });

  it("drops it from the list on Discard, and Undo brings the draft back", async () => {
    const { server, store, screen, card } = await refusedOnce();
    button(card()!, "Discard").click();
    await wait(50);
    expect(card()).toBeUndefined();
    expect(store.notSaved).toEqual([]);
    expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("Pick up the dry cleaning");
    const note = document.getElementById("note")!;
    expect(note.textContent).toContain("Discarded Pick up the dry cleaning");
    button(note, "Undo").click();
    await wait(50);
    expect(card()!.querySelector(".draft-error")!.textContent).toContain("Not saved: Title is too long");
    expect(store.notSaved).toHaveLength(1);
    screen.el.remove();
  });

  it("points Show at a line of a refused capture that is still here once its first line is deleted", async () => {
    const { store, screen } = await refusedOnce("- Pick up the dry cleaning\n- Call the plumber");
    const id = (title: string) => [...store.tasks.values()].find((t) => t.title === title)!.id;
    const second = id("Call the plumber");
    await store.deleteTask(id("Pick up the dry cleaning"));
    expect(store.notSaved).toEqual([{ id: second, kind: "task" }]);
    screen.el.remove();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { filterCount } from "../src/views/task_filters";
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
  const server = fakeServer({ tasks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

const titles = (el: HTMLElement) => [...el.querySelectorAll(".vcard .vtitle")].map((n) => n.textContent);
// The filter bar is behind the Filter button until a filter is set. Solid
// delegates clicks through the document, so the screen is attached first.
const pickTag = (el: HTMLElement, tag: string) => {
  document.body.append(el);
  el.querySelector<HTMLButtonElement>('button[title="Filters"]')!.click();
  const select = el.querySelector<HTMLSelectElement>('select[aria-label="Tag"]')!;
  select.value = tag;
  select.dispatchEvent(new Event("change"));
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
    ["all", "all"],
    ["inbox", "open"]
  ])("keeps the %s status when a project chip is picked, except the inbox's", async (status, kept) => {
    const server = fakeServer({ tasks, projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const pane = viewsScreen(store, nav, "list", { scope: "local", filter: { status } });
    document.body.append(pane.el);
    [...pane.el.querySelectorAll<HTMLButtonElement>(".project-bar .chip")].find((c) => c.textContent?.includes("Work"))!.click();
    expect([pane.filter.status, pane.filter.project_id]).toEqual([kept, "pr1"]);
    pane.el.remove();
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

describe("the made-by chip on a task card", () => {
  it("marks a workflow only by the kind the server sends, never by the token's name", async () => {
    const server = fakeServer({ tasks: [
      { id: "w1", title: "Made by a workflow", status: "inbox", position: 1, tags: [], created_by: "Workflow: Tidy", created_by_kind: "workflow" },
      { id: "w2", title: "Made by a token named like one", status: "inbox", position: 2, tags: [], created_by: "Workflow: Tidy", created_by_kind: "client" },
      // An older server sends no kind.
      { id: "w3", title: "Made before kinds", status: "inbox", position: 3, tags: [], created_by: "Workflow: Tidy" }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = viewsScreen(store, nav, "list");
    const chip = (id: string) => screen.el.querySelector<HTMLElement>(`.vcard[data-id="${id}"] .chip.agent`)!;
    expect(["w1", "w2", "w3"].map((id) => chip(id).classList.contains("workflow"))).toEqual([true, false, false]);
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

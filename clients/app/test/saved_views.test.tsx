// @vitest-environment jsdom
// A saved view of the member's tasks, switched between table, board and
// gallery from its settings, and deleted and put back with Undo.
import { afterEach, beforeAll, describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Shell } from "../src/screens/shell";
import { tagScreen } from "../src/screens/tag";
import { viewsScreen } from "../src/screens/views";
import { preload } from "./preload";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import type { Nav } from "../src/screens/shell";
import { savedViewScreen } from "../src/views/generic/screen";
import { createView, deleteView, retagViews, savedView, savedViews, updateView } from "../src/views/generic/saved";
import { undoLast } from "../src/notify";

const settle = () => new Promise((r) => setTimeout(r, 0));
const nav = { task() {}, newTask() {}, open() {}, go() {}, replace() {} } as unknown as Nav;
const tasks = [
  { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"], priority: 1 },
  { id: "t2", title: "Write report", status: "planned", position: 2, tags: ["work"], priority: 3 },
  { id: "t3", title: "Filed taxes", status: "done", position: 3, tags: [], priority: 0 }
];

async function setUp() {
  const server = fakeServer({ tasks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return store;
}

const texts = (el: Element, sel: string) => [...el.querySelectorAll(sel)].map((n) => n.textContent!.trim());

describe("a saved view of tasks", () => {
  it("shows the open tasks as a table, a board and a gallery", async () => {
    const store = await setUp();
    const view = createView(store, { name: "Open work", source: { kind: "tasks" }, kind: "table", columns: ["priority"], group: "status", filter: { status: "open" } })!;
    await settle();
    const screen = savedViewScreen(store, nav, view.id);

    expect(screen.el.querySelector("h1")!.textContent).toBe("Open work");
    expect(texts(screen.el, ".gview-table tbody tr .gview-open")).toEqual(["Buy milk", "Write report"]);

    updateView(store, view.id, { kind: "board" });
    await settle();
    const columns = [...screen.el.querySelectorAll(".vcol")].map((c) => [c.querySelector("h2")!.textContent!.replace(/\d+$/, "").trim(), texts(c, ".vtitle")]);
    expect(columns).toEqual([["Unscheduled", ["Buy milk"]], ["Planned", ["Write report"]], ["Done", []], ["Won't do", []]]);

    updateView(store, view.id, { kind: "gallery" });
    await settle();
    expect(texts(screen.el, ".gview-card .gview-card-title")).toEqual(["Buy milk", "Write report"]);

    // A kind change shows no notice, and Ctrl+Z still takes it back.
    await undoLast();
    await settle();
    expect(screen.el.querySelector(".vcol")).not.toBeNull();
    screen.dispose();
  });

  it.each([
    ["the workspace's zone", { timezone: "Australia/Sydney" }],
    ["no zone set", {}]
  ])("lists a table with no sort by day and time, tasks with no day last, with %s", async (_name, zone) => {
    const server = fakeServer({ tasks: [
      { id: "a", title: "Thu", status: "planned", position: 1, tags: [], due_on: "2026-12-24" },
      { id: "b", title: "None", status: "inbox", position: 2, tags: [] },
      { id: "c", title: "Mon late", status: "planned", position: 3, tags: [], scheduled_at: "2026-12-21T06:00:00Z" },
      { id: "d", title: "Mon early", status: "planned", position: 4, tags: [], scheduled_at: "2026-12-20T22:00:00Z" }
    ], preferences: zone });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const view = createView(store, { name: "Week", source: { kind: "tasks" }, kind: "table", columns: ["day"] })!;
    await settle();
    const screen = savedViewScreen(store, nav, view.id);
    expect(texts(screen.el, ".gview-table tbody tr .gview-open")).toEqual(["Mon early", "Mon late", "Thu", "None"]);
    screen.dispose();
  });

  it("hides a snoozed task as Lists does, except under All", async () => {
    const until = "2999-01-01T00:00:00Z";
    const server = fakeServer({ tasks: [...tasks,
      { id: "t4", title: "Renew passport", status: "inbox", position: 4, tags: [], snoozed_until: until },
      { id: "t5", title: "Old idea", status: "wont_do", position: 5, tags: [], snoozed_until: until }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const view = createView(store, { name: "Work", source: { kind: "tasks" }, kind: "table" })!;
    await settle();
    const screen = savedViewScreen(store, nav, view.id);
    const shown = async (status: string) => { updateView(store, view.id, { filter: { status } }); await settle(); return texts(screen.el, ".gview-table tbody tr .gview-open"); };
    expect(await shown("open")).toEqual(["Buy milk", "Write report"]);
    expect(await shown("done")).toEqual(["Filed taxes", "Old idea"]);
    expect(await shown("all")).toEqual(["Buy milk", "Write report", "Filed taxes", "Renew passport", "Old idea"]);
    screen.dispose();
  });

  it("is deleted, and Undo puts it back with its settings", async () => {
    const store = await setUp();
    const view = createView(store, { name: "Later", source: { kind: "tasks" }, kind: "board", group: "priority" })!;
    await settle();
    await deleteView(store, view.id, false);
    expect(savedViews(store)).toEqual([]);
    await undoLast();
    await settle();
    expect(savedViews(store)).toEqual([expect.objectContaining({ id: view.id, name: "Later", kind: "board", group: "priority" })]);
  });
});

describe("the views of Lists as tabs", () => {
  beforeAll(() => preload("screens/today", "screens/views", "screens/tag", "views/generic/screen"));
  let close = () => {};
  afterEach(() => { close(); close = () => {}; });

  async function lists(hash = "#/tasks/list", seed?: (store: Store) => void, wrap: (fetch: typeof globalThis.fetch) => typeof globalThis.fetch = (f) => f) {
    const server = fakeServer({ tasks: structuredClone(tasks), projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: wrap(server.fetch) });
    await store.refresh();
    seed?.(store);
    location.hash = hash;
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    close = () => { dispose(); root.remove(); };
    const tab = (name: string) => [...root.querySelectorAll<HTMLElement>(".view-tabs [role=tab]")].find((t) => t.textContent!.startsWith(name))!;
    const tabs = () => [...root.querySelectorAll(".view-tabs [role=tab]")].map((t) => `${t.querySelector(".tab-label")!.textContent}${t.getAttribute("aria-selected") === "true" ? " (chosen)" : ""}`);
    const choose = async (el: HTMLElement, entry: string) => {
      el.focus();
      fireEvent.keyDown(el, { key: "Enter" });
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === entry) ?? Promise.reject(new Error(`no ${entry}`)));
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
    };
    const named = (name: string) => root.querySelector<HTMLElement>(`.view-tabs [aria-label="${name}"]`)!;
    await vi.waitFor(() => expect(tabs().length).toBeGreaterThan(2));
    return { server, store, root, tab, tabs, choose, named };
  }
  const table = (store: Store, name: string, filter = { status: "open" } as Record<string, string>) => createView(store, { name, source: { kind: "tasks" }, kind: "table", filter })!;
  const rows = () => texts(document.body, ".gview-table .gview-open");

  it("puts them after the projects, opens one in Lists, and goes back to the project", async () => {
    const { store, root, tab, tabs } = await lists("#/tasks/list", (s) => { table(s, "Mine", { status: "open", tag: "work" }); createView(s, { name: "Pages", source: { kind: "notes" }, kind: "table" }); });
    expect(tabs()).toEqual(["All (chosen)", "Unscheduled", "Work", "Mine"]);
    tab("Work").click();
    tab("Mine").click();
    await vi.waitFor(() => expect(rows()).toEqual(["Write report"]));
    expect([location.hash, root.querySelector("h1")!.textContent, tabs()]).toEqual([`#/tasks/view/${savedViews(store)[0]!.id}`, "Mine", ["All", "Unscheduled", "Work", "Mine (chosen)"]]);
    expect(root.querySelector("[role=tabpanel]")!.getAttribute("aria-labelledby")).toBe(tab("Mine").id);
    history.back();
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Unscheduled", "Work (chosen)", "Mine"]));
  });

  it("goes back to the filter of a tab that has its own", async () => {
    const { tab, tabs } = await lists("#/project/pr1", (s) => { table(s, "Mine"); });
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Unscheduled", "Work (chosen)", "Mine"]));
    tab("Mine").click();
    await vi.waitFor(() => expect(tabs().at(-1)).toBe("Mine (chosen)"));
    history.back();
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Unscheduled", "Work (chosen)", "Mine"]));
  });

  it("offers a view and a project under +, and opens the view it makes", async () => {
    const { store, tabs, choose, named, tab } = await lists();
    await choose(named("Add a view"), "New view");
    const name = await vi.waitFor(() => { const el = document.querySelector<HTMLInputElement>("#gview-new-name"); expect(el).not.toBeNull(); return el!; });
    expect(document.querySelector("#gview-new-source")).toBeNull();
    fireEvent.input(name, { target: { value: "Board" } });
    fireEvent.submit(name.form!);
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Unscheduled", "Work", "Board (chosen)"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(tab("Board")));
    expect(savedViews(store)[0]).toMatchObject({ name: "Board", source: { kind: "tasks" } });
    await choose(named("Add a view"), "New project");
    await vi.waitFor(() => expect(document.querySelector(".project-editor")).not.toBeNull());
  });

  it("drops a typed name on Escape, duplicates, and deletes with Undo and the focus on a tab", async () => {
    const { store, tabs, choose, named, tab } = await lists("#/tasks/list", (s) => { table(s, "Mine", { status: "done" }); });
    tab("Mine").click();
    await vi.waitFor(() => expect(named("Mine actions")).not.toBeNull());
    await choose(named("Mine actions"), "Rename");
    const field = await vi.waitFor(() => { const el = document.querySelector<HTMLInputElement>("#gview-rename"); expect(el).not.toBeNull(); return el!; });
    fireEvent.input(field, { target: { value: "Else" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector("#gview-rename")).toBeNull());
    expect(tabs().at(-1)).toBe("Mine (chosen)");

    await choose(named("Mine actions"), "Duplicate");
    await vi.waitFor(() => expect(tabs().slice(-2)).toEqual(["Mine", "Mine copy (chosen)"]));
    expect(savedViews(store)[1]!.filter).toEqual({ status: "done" });
    await vi.waitFor(() => expect(named("Mine copy actions")).not.toBeNull());
    await choose(named("Mine copy actions"), "Delete");
    await vi.waitFor(() => expect(tabs()).toEqual(["All (chosen)", "Unscheduled", "Work", "Mine"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(tab("All")));
    expect(document.getElementById("note")!.textContent).toContain("Deleted view Mine copy");
    await undoLast();
    await vi.waitFor(() => expect(tabs().at(-1)).toBe("Mine copy"));
  });

  it("goes to All and says so when another device deletes the open view", async () => {
    const { store, tabs, tab } = await lists("#/tasks/list", (s) => { table(s, "Mine"); });
    tab("Mine").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    await store.updatePreferences({ saved_views: {} });
    await vi.waitFor(() => expect([location.hash, tabs()]).toEqual(["#/tasks/list", ["All (chosen)", "Unscheduled", "Work"]]));
    expect(document.getElementById("note")!.textContent).toContain("Mine was deleted");
  });

  it("resets the filter when All is chosen again", async () => {
    const { store, tab, tabs } = await lists("#/tasks/list", (s) => { void s.updatePreferences({ task_filter: { status: "done" } }); });
    await vi.waitFor(() => expect([tabs()[0], texts(document.body, ".vtitle")]).toEqual(["All (chosen)", ["Filed taxes"]]));
    tab("All").click();
    await vi.waitFor(() => expect(texts(document.body, ".vtitle")).toEqual(expect.arrayContaining(["Buy milk", "Write report!!"])));
    await vi.waitFor(() => expect(store.preferences.task_filter).toMatchObject({ status: "open" }));
  });

  it("opens Unscheduled in a new tab from its right-click menu", async () => {
    const { tab, tabs } = await lists();
    const before = document.querySelectorAll(".tabs .tab").length;
    fireEvent.contextMenu(tab("Unscheduled"));
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Open in new tab") ?? Promise.reject(new Error("no menu")));
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await vi.waitFor(() => expect([document.querySelectorAll(".tabs .tab").length, tabs()[1]]).toEqual([before + 1, "Unscheduled (chosen)"]));
  });

  it("says that a view was deleted only once the server's list is known", async () => {
    const server = fakeServer({ tasks });
    const session = { server: "https://s", token: "tok", account: "a1" };
    const store = new Store(memoryStorage(session), { fetch: server.fetch });
    const screens = [savedViewScreen(store, nav, "gone"), viewsScreen(store, nav, undefined, { saved: "gone" }), tagScreen(store, nav, "home", { saved: "gone" })];
    const said = () => screens.map((s) => ["deleted", "can't be loaded"].filter((words) => s.el.textContent!.includes(`This view ${words === "deleted" ? "was deleted" : words}`)));
    await settle();
    expect(said()).toEqual([[], [], []]);
    server.state.down = true;
    await store.refresh();
    await vi.waitFor(() => expect(said()).toEqual(Array(3).fill(["can't be loaded"])));
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(said()).toEqual(Array(3).fill(["deleted"])));
    for (const s of screens) s.dispose?.();
  });

  it("follows a tag renamed on another device to its new page, with the view open", async () => {
    const { store, tab, root } = await lists("#/tasks/list", (s) => { table(s, "Home tasks", { status: "open", tag: "home" }); });
    const { id } = savedViews(store)[0]!;
    location.hash = `#/tag/home/view/${id}`;
    await vi.waitFor(() => expect(root.querySelector("h1")!.textContent).toBe("#home"));
    await vi.waitFor(() => expect(tab("Home tasks").getAttribute("aria-selected")).toBe("true"));
    await retagViews(store, "home", "house");
    await vi.waitFor(() => expect([location.hash, root.querySelector("h1")!.textContent]).toEqual([`#/tag/house/view/${id}`, "#house"]));
    expect(tab("Home tasks").getAttribute("aria-selected")).toBe("true");

    // A pane has no address: it keeps the new name itself.
    const names: string[] = [];
    const pane = tagScreen(store, nav, "house", { saved: id, onRename: (name) => names.push(name) });
    await retagViews(store, "house", "flat");
    await vi.waitFor(() => expect([names, pane.el.querySelector("h1")!.textContent, texts(pane.el, "[role=tab][aria-selected=true]")]).toEqual([["flat"], "#flat", ["Home tasks"]]));
    pane.dispose?.();
  });

  it("takes the new name when the tag is renamed on its own page", async () => {
    const { store, root, tab, tabs, named } = await lists("#/tasks/list", (s) => { table(s, "Home tasks", { status: "open", tag: "home" }); });
    location.hash = "#/tag/home";
    const field = await vi.waitFor(() => root.querySelector<HTMLInputElement>(".tag-edit input") ?? Promise.reject(new Error("no field")));
    const rename = (name: string) => { field.focus(); fireEvent.change(field, { target: { value: name } }); };
    const page = () => [location.hash, root.querySelector("h1")!.textContent, tabs(), texts(root, ".section .title"), field.value];
    rename("chores");
    await vi.waitFor(() => expect(page()).toEqual(["#/tag/chores", "#chores", ["All (chosen)", "Home tasks"], ["Buy milk"], "chores"]));
    expect(document.activeElement).toBe(field);

    named("Add a view").click();
    const name = await vi.waitFor(() => document.querySelector<HTMLInputElement>("#gview-new-name") ?? Promise.reject(new Error("no dialog")));
    fireEvent.input(name, { target: { value: "Later" } });
    fireEvent.submit(name.form!);
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Home tasks", "Later (chosen)"]));
    expect([location.hash, savedViews(store).map((v) => v.filter?.tag)]).toEqual([`#/tag/chores/view/${savedViews(store)[1]!.id}`, ["chores", "chores"]]);
    tab("All").click();
    await vi.waitFor(() => expect(location.hash).toBe("#/tag/chores"));
  });

  it("follows a tag renamed elsewhere from its All tab, in the main view and in a pane", async () => {
    const { store, server, root, tabs } = await lists("#/tasks/list", (s) => { table(s, "Home tasks", { status: "open", tag: "home" }); });
    location.hash = "#/tag/home";
    const names: string[] = [];
    const pane = tagScreen(store, nav, "home", { onRename: (name) => names.push(name) });
    await vi.waitFor(() => expect([root, pane.el].map((el) => el.querySelector<HTMLInputElement>(".tag-edit input")?.value)).toEqual(["home", "home"]));
    await server.fetch("https://s/api/v1/settings/tags/home", { method: "PATCH", body: JSON.stringify({ name: "house" }) });
    server.change("Tag", { id: "home" });
    await store.sync();
    await vi.waitFor(() => expect([location.hash, root.querySelector("h1")!.textContent, texts(root, ".section .title")]).toEqual(["#/tag/house", "#house", ["Buy milk"]]));
    expect(tabs()[0]).toBe("All (chosen)");
    await vi.waitFor(() => expect([names, pane.el.querySelector("h1")!.textContent, pane.el.querySelector<HTMLInputElement>(".tag-edit input")!.value]).toEqual([["house"], "#house", "house"]));
    pane.dispose?.();
  });

  it("stays on a tag renamed elsewhere, with what carries it, until what carries the new name could be fetched", async () => {
    let failing = false;
    const { store, server, root } = await lists("#/tasks/list", undefined, (fetch) => (url, init) => (failing && String(url).includes("/routines") ? Promise.resolve(new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 })) : fetch(url, init)));
    location.hash = "#/tag/home";
    await vi.waitFor(() => expect(texts(root, ".section .title")).toEqual(["Buy milk"]));
    await server.fetch("https://s/api/v1/settings/tags/home", { method: "PATCH", body: JSON.stringify({ name: "house" }) });
    server.change("Tag", { id: "home" });
    const added = { id: "t9", title: "Sweep", status: "inbox", position: 9, tags: ["house"] };
    server.state.tasks.push(added);
    server.change("Task", added, "created");
    failing = true;
    const page = () => [location.hash, texts(root, ".section .title")];
    await store.sync();
    await store.idle();
    await new Promise((done) => setTimeout(done, 50));
    expect(store.tasks.has("t9")).toBe(true);
    expect(page()).toEqual(["#/tag/home", ["Buy milk"]]);
    failing = false;
    await store.sync();
    await vi.waitFor(() => expect(page()).toEqual(["#/tag/house", ["Buy milk", "Sweep"]]));
  });

  it("keeps a name being typed when another tag changes", async () => {
    const { store, server, root } = await lists("#/tasks/list");
    location.hash = "#/tag/home";
    const field = await vi.waitFor(() => root.querySelector<HTMLInputElement>(".tag-edit input") ?? Promise.reject(new Error("no field")));
    field.focus();
    fireEvent.input(field, { target: { value: "home-reno" } });
    const reads = () => server.state.requests.filter((r) => r.path === "/settings/tags" && r.method === "GET").length;
    const before = reads();
    server.change("Tag", { id: "work" });
    await store.sync();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    await store.idle();
    await new Promise((done) => setTimeout(done, 20));
    expect(field.value).toBe("home-reno");
  });

  it("follows the rename in a pane, and leaves the address of the main view", async () => {
    const { store } = await lists("#/tasks/list", (s) => { table(s, "Home tasks", { status: "open", tag: "home" }); });
    const names: string[] = [];
    const replace = vi.fn();
    const pane = tagScreen(store, { ...nav, replace }, "home", { onRename: (name) => names.push(name) });
    const field = await vi.waitFor(() => pane.el.querySelector<HTMLInputElement>(".tag-edit input") ?? Promise.reject(new Error("no field")));
    fireEvent.change(field, { target: { value: "chores" } });
    await vi.waitFor(() => expect([names, pane.el.querySelector("h1")!.textContent, texts(pane.el, ".view-tabs .tab-label")]).toEqual([["chores"], "#chores", ["All", "Home tasks"]]));
    expect(replace).not.toHaveBeenCalled();
    pane.dispose?.();
  });

  it("puts Filter and Display in More where they don't fit, and + and the view's menu after them", async () => {
    // What is left for the tabs once the row has moved controls into More.
    let left = [20, 60, 90];
    let tabWidth = 44;
    const step = (el: Element) => Number(el.closest<HTMLElement>(".view-tabs")?.dataset.fold ?? 0);
    const spies = [
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return left[step(this)] ?? 0; }),
      vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) { return Math.max(44, left[step(this)] ?? 0); }),
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, tabWidth, 32))
    ];
    try {
      const { root, choose, store } = await lists("#/tasks/list", (s) => { table(s, "Mine", { status: "open", tag: "work" }); });
      location.hash = `#/tasks/view/${savedViews(store)[0]!.id}`;
      const more = await vi.waitFor(() => root.querySelector<HTMLElement>('.view-tabs .tab-more:not([hidden]) > [aria-label="More, 1 filter on"]') ?? Promise.reject(new Error("no More")));
      await choose(more, "Filter");
      await vi.waitFor(() => expect(root.querySelector(".vfilter")).not.toBeNull());
      await choose(more, "Display");
      const board = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>(".gview-display [role=radio]")].find((r) => r.textContent === "Board") ?? Promise.reject(new Error("no Display")));
      board.click();
      expect(savedViews(store)[0]!.kind).toBe("board");
      expect(root.querySelector<HTMLElement>(".view-tabs")!.dataset.fold).toBe("1");
      fireEvent.keyDown(board, { key: "Escape" });
      await vi.waitFor(() => expect(document.querySelector(".gview-display[data-expanded]")).toBeNull());

      left = [20, 30, 90];
      document.documentElement.dataset.refit = "";
      await vi.waitFor(() => expect(root.querySelector<HTMLElement>(".view-tabs")!.dataset.fold).toBe("2"));
      more.focus();
      fireEvent.keyDown(more, { key: "Enter" });
      await vi.waitFor(() => expect(texts(document.body, "[role=menuitem]").slice(-5)).toEqual(["Filter", "Display", "New view", "New project", "Mine actions"]));
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });

      // A longer name keeps the buttons beside it only while it has 96 px.
      const row = root.querySelector<HTMLElement>(".view-tabs")!;
      const refit = async (widths: number[], fold: string) => {
        left = widths;
        document.documentElement.dataset.refit = String(widths);
        await vi.waitFor(() => expect(row.dataset.fold).toBe(fold));
        return row.querySelector<HTMLElement>("[role=tablist]")!.style.getPropertyValue("--tab-room");
      };
      tabWidth = 180;
      expect(await refit([96, 130, 160], "0")).toBe("96px");
      const filter = row.querySelector<HTMLElement>(".filter-btn")!;
      filter.focus();
      expect(document.activeElement).toBe(filter);
      row.querySelector<HTMLElement>(".view-controls")!.style.visibility = "hidden";
      expect(await refit([95, 130, 160], "1")).toBe("130px");
      expect(document.activeElement).toBe(more);
      expect(await refit([95, 95, 95, 60], "3")).toBe("60px");
      expect(await refit([200, 200, 200], "0")).toBe("");
    } finally {
      for (const spy of spies) spy.mockRestore();
      delete document.documentElement.dataset.refit;
    }
  });

  it("edits a project on a double click over a view, and opens no app tab", async () => {
    const { store, root, tab, tabs } = await lists("#/tasks/list", (s) => { table(s, "Mine"); });
    await store.updatePreferences({ double_click_new_tab: true });
    location.hash = `#/tasks/view/${savedViews(store)[0]!.id}`;
    await vi.waitFor(() => expect(tabs()).toContain("Mine (chosen)"));
    fireEvent.click(tab("Work"), { detail: 1 });
    fireEvent.click(tab("Work"), { detail: 2 });
    fireEvent.dblClick(tab("Work"));
    await vi.waitFor(() => expect(document.querySelector(".project-editor")).not.toBeNull());
    await vi.waitFor(() => expect(tabs()).toContain("Work (chosen)"));
    await new Promise((r) => setTimeout(r, 600));
    expect(root.querySelectorAll(".tabs .tab")).toHaveLength(1);
  });

  it("asks for no name once there are 100", async () => {
    const { choose, named } = await lists("#/tasks/list", (s) => { void s.updatePreferences({ saved_views: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`v${i}`, { name: `View ${i}`, kind: "table", source: { kind: "tasks" }, created_at: String(i) }])) }); });
    await choose(named("Add a view"), "New view");
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("You have 100 saved views."));
    expect(document.querySelector("#gview-new-name")).toBeNull();
  });

  it("shows a tag's views on its page, and keeps them when the tag is renamed", async () => {
    const store = await setUp();
    const mine = table(store, "Home tasks", { status: "open", tag: "home" });
    table(store, "Other");
    const event = createView(store, { name: "Home days", source: { kind: "events" }, kind: "calendar", tag: "home" })!;
    const screen = tagScreen(store, nav, "home", { saved: mine.id });
    document.body.append(screen.el);
    await vi.waitFor(() => expect(texts(screen.el, ".gview-open")).toEqual(["Buy milk"]));
    expect(texts(screen.el, "[role=tab]")).toEqual(["All", "Home tasks", "Home days"]);
    expect(screen.show?.("tag/home")).toBe(true);
    expect(screen.el.querySelector("[role=tab][aria-selected=true]")!.textContent).toBe("All");
    screen.dispose?.();
    screen.el.remove();
    await retagViews(store, "home", "house");
    expect([savedView(store, mine.id)!.filter, savedView(store, event.id)!.tag]).toEqual([{ status: "open", tag: "house" }, "house"]);
  });
});

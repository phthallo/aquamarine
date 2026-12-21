// @vitest-environment jsdom
// A saved view of the member's tasks, switched between table, board and
// gallery from its settings, and deleted and put back with Undo.
import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import type { Nav } from "../src/screens/shell";
import { savedViewScreen } from "../src/views/generic/screen";
import { createView, deleteView, savedViews, updateView } from "../src/views/generic/saved";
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

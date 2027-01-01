// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { TaskView } from "../src/views/task_views";
import { createListSelection, type ListSelection } from "../src/views/selection";
import { bulkActions } from "../src/actions/bulk";
import { isGroup, type Action, type MenuEntry } from "../src/actions/action";
import { RecordMenu } from "../src/screens/record_menu";
import { resetMyDay } from "../src/screens/autoplan";
import { clearUndo, redoLast, undoLast } from "../src/notify";
import type { Task } from "../src/types";
import type { Nav } from "../src/screens/shell";

const nav = new Proxy({}, { get: () => vi.fn() }) as unknown as Nav;
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

const TASKS: Task[] = [
  { id: "a", title: "Call the bank", status: "inbox", position: 1, tags: [], due_on: "2026-11-03" },
  { id: "b", title: "Book the dentist", status: "inbox", position: 2, tags: ["home"], due_on: "2026-11-03" },
  { id: "c", title: "Water the plants", status: "inbox", position: 3, tags: [], due_on: "2026-11-03" },
  { id: "d", title: "Pay the rent", status: "inbox", position: 4, tags: [], due_on: "2026-11-03" }
];

async function storeWith(tasks: Task[] = TASKS) {
  const server = fakeServer({ tasks: structuredClone(tasks), projects: [{ id: "p1", name: "House" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { store, server };
}

let dispose: (() => void) | undefined;
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }));
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  clearUndo();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// The List view of `tasks` with a selection on it, as the Lists screen has.
function listOf(tasks: () => Task[], handlers: { onOpen?: (t: Task) => void; onToggle?: (t: Task) => void } = {}) {
  let selection!: ListSelection;
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => {
    selection = createListSelection();
    return <TaskView ref={selection.attach} view="list" tasks={tasks()} today="2026-11-03" {...handlers} />;
  }, root);
  const card = (id: string) => root.querySelector<HTMLElement>(`.vcard[data-task-id="${id}"]`)!;
  const click = (id: string, init: MouseEventInit = {}) => card(id).querySelector<HTMLElement>(".vtitle")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
  const ids = () => selection.refs().map((r) => r.id).sort();
  return { root, card, click, ids, selection: () => selection };
}

describe("selecting rows in a task view", () => {
  it("adds and takes away rows with Ctrl or Cmd, adds a range with Shift, and opens nothing", async () => {
    const onOpen = vi.fn();
    const list = listOf(() => TASKS, { onOpen });
    list.click("a", { ctrlKey: true });
    list.click("c", { shiftKey: true });
    expect(list.ids()).toEqual(["a", "b", "c"]);
    list.click("b", { metaKey: true });
    expect(list.ids()).toEqual(["a", "c"]);
    expect(onOpen).not.toHaveBeenCalled();
    await wait();
    expect(list.card("a").hasAttribute("data-selected")).toBe(true);
    expect(list.card("b").hasAttribute("data-selected")).toBe(false);
  });

  it("picks with a plain click while selecting, while the row's tick still ticks", () => {
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const list = listOf(() => TASKS, { onOpen, onToggle });
    list.click("a", { ctrlKey: true });
    list.click("d");
    expect(list.ids()).toEqual(["a", "d"]);
    list.card("b").querySelector<HTMLElement>("button:not(.vtitle)")!.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(list.ids()).toEqual(["a", "d"]);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ends with Escape, and a plain click opens again", () => {
    const onOpen = vi.fn();
    const list = listOf(() => TASKS, { onOpen });
    list.click("a", { ctrlKey: true });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(list.ids()).toEqual([]);
    list.click("b");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("lets go of a selected task once its row is gone", async () => {
    const [shown, setShown] = createSignal(TASKS);
    const list = listOf(shown);
    list.click("a", { ctrlKey: true });
    list.click("b", { ctrlKey: true });
    setShown(TASKS.filter((t) => t.id !== "b"));
    await wait(50);
    expect(list.ids()).toEqual(["a"]);
  });
});

describe("the record menu on a list row", () => {
  function openMenu(store: Store, el: HTMLElement) {
    const root = document.createElement("div");
    document.body.append(root);
    const stop = render(() => <RecordMenu store={store} nav={nav} at={{ target: { kind: "task", id: el.dataset.taskId!, el }, x: 0, y: 0, within: null }} onClose={() => {}} onTag={() => {}} onDay={() => {}} />, root);
    const prev = dispose;
    dispose = () => { stop(); prev?.(); };
  }
  const items = () => [...document.querySelectorAll("[role=menuitem]")].map((m) => m.textContent?.trim());

  it("offers Select on a row not yet selected, which starts selecting with it", async () => {
    const { store } = await storeWith();
    const list = listOf(() => [...store.tasks.values()]);
    openMenu(store, list.card("a"));
    await wait();
    const select = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Select")!;
    select.focus();
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // Menu items run once the menu has closed, or after 400 ms.
    await vi.waitFor(() => expect(list.ids()).toEqual(["a"]), { timeout: 1000 });
    expect(list.ids()).toEqual(["a"]);
  });

  it("acts on every selected row when one of several selected is right-clicked", async () => {
    const { store } = await storeWith();
    const list = listOf(() => [...store.tasks.values()]);
    list.click("a", { ctrlKey: true });
    list.click("b", { ctrlKey: true });
    list.selection().setMenu(() => [{ label: "Complete", run: () => {} }]);
    openMenu(store, list.card("b"));
    await wait();
    expect(items()).toEqual(["Complete"]);
  });
});

describe("bulk actions", () => {
  const act = (entries: MenuEntry[], label: string, item?: string) => {
    const entry = entries.find((e) => typeof e === "object" && e.label === label)!;
    (isGroup(entry) ? entry.items.find((i) => i.label === item)! : (entry as Action)).run();
  };
  const contextOf = (store: Store, ids: string[], done = vi.fn()) =>
    bulkActions({ store, refs: ids.map((id) => ({ kind: "task", id })), today: "2026-11-03", done });

  it.each([
    ["Complete", undefined, (t: Task) => t.status === "done"],
    ["Move to", "House", (t: Task) => t.project_id === "p1"],
    ["Tag", "#home", (t: Task) => !!t.tags?.includes("home")],
    ["Set date", "Tomorrow", (t: Task) => t.due_on === "2026-11-04"]
  ] as const)("%s %s changes every selected task, and one Undo puts all of them back", async (label, item, changed) => {
    const { store } = await storeWith();
    const done = vi.fn();
    act(contextOf(store, ["a", "c"], done), label, item);
    await wait();
    expect(done).toHaveBeenCalled();
    expect(["a", "c"].map((id) => changed(store.tasks.get(id)!))).toEqual([true, true]);
    expect(changed(store.tasks.get("d")!)).toBe(false);
    await undoLast();
    expect(["a", "c"].map((id) => changed(store.tasks.get(id)!))).toEqual([false, false]);
  });

  it("keeps the date a task was given since, and undoes and redoes the others", async () => {
    const { store } = await storeWith();
    act(contextOf(store, ["a", "c"]), "Set date", "Tomorrow");
    await wait();
    await store.updateTask("a", { due_on: "2026-11-20" });
    await undoLast();
    const dates = () => ["a", "c"].map((id) => store.tasks.get(id)!.due_on);
    const note = () => document.getElementById("note")!.firstChild!.textContent;
    expect(dates()).toEqual(["2026-11-20", "2026-11-03"]);
    expect(note()).toBe("Undone, except 1 task edited since.");
    await redoLast();
    expect(dates()).toEqual(["2026-11-20", "2026-11-04"]);
    expect(note()).toBe("Redone: Moved 1 task to tomorrow");

    await store.updateTask("c", { due_on: "2026-11-21" });
    await undoLast();
    expect(dates()).toEqual(["2026-11-20", "2026-11-21"]);
    expect(note()).toBe("This was edited after the change, so undo would lose that edit.");
  });

  it("deletes every selected task, and one Undo brings all of them back", async () => {
    const { store } = await storeWith();
    act(contextOf(store, ["a", "b"]), "Delete");
    expect(store.tasks.has("a") || store.tasks.has("b")).toBe(false);
    await undoLast();
    expect(store.tasks.has("a") && store.tasks.has("b")).toBe(true);
  });

  it("offers nothing for tasks and notes selected together", async () => {
    const { store } = await storeWith();
    expect(bulkActions({ store, refs: [{ kind: "task", id: "a" }, { kind: "page", id: "n1" }], today: "2026-11-03", done: () => {} })).toEqual([]);
  });
});

describe("replan", () => {
  const OVERDUE: Task[] = [
    { id: "late", title: "Renew the insurance", status: "inbox", position: 1, tags: [], due_on: "2026-11-01" },
    { id: "missed", title: "Call the bank", status: "planned", position: 2, tags: [], scheduled_at: "2026-11-02T09:00:00Z", duration_minutes: 30 },
    // A missed 10 h block, due in two weeks: too long for any day.
    { id: "huge", title: "Write the report", status: "planned", position: 3, tags: [], scheduled_at: "2026-11-02T08:00:00Z", duration_minutes: 600, due_on: "2026-11-17" },
    { id: "snoozed", title: "Fix the gate", status: "inbox", position: 4, tags: [], due_on: "2026-11-01", snoozed_until: "2026-11-10T00:00:00Z" },
    { id: "later", title: "Plan the trip", status: "inbox", position: 5, tags: [], due_on: "2026-11-09" },
    // Overdue, but waiting on "later", which is still open.
    { id: "blocked", title: "Book the flights", status: "inbox", position: 6, tags: [], due_on: "2026-11-01", blocked_by: ["later"] }
  ];

  it("replans slipped tasks over seven days with the day in each row, skips snoozed and blocked ones, leaves what doesn't fit, keeps due dates, and undoes the times", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 8));
    const { store, server } = await storeWith(OVERDUE);
    void resetMyDay(store);
    const accept = await vi.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Plan 2") ?? Promise.reject(new Error("no set")));
    const asked = () => server.state.requests.filter((r: { path: string }) => r.path === "/tasks/autoplan").map((r: { body: Record<string, unknown> }) => r.body);
    expect(asked()).toEqual([expect.objectContaining({ from: "2026-11-03", to: "2026-11-09", preview: true, replan: true, task_ids: ["late", "missed", "huge"] })]);
    const sheet = document.querySelector<HTMLElement>(".reset-day")!;
    const rows = [...sheet.querySelectorAll(".plan-row")].map((r) => [r.querySelector(".t")!.textContent, r.querySelector(".n")!.textContent, r.querySelector(".due")!.textContent]);
    expect(rows).toEqual([["Tue 09:00 – 09:30", "Renew the insurance", "due Sun 1"], ["Tue 09:35 – 10:05", "Call the bank", ""]]);
    expect(sheet.querySelector(".left-for-later")!.textContent).toContain("Write the report");

    accept.click();
    await wait();
    // One request saves the times the server checks again.
    expect(asked()[1]).toEqual(expect.objectContaining({ replan: true, task_ids: ["late", "missed"], placements: [expect.objectContaining({ id: "late" }), expect.objectContaining({ id: "missed" })] }));
    const task = (id: string) => store.tasks.get(id)!;
    expect(task("late")).toMatchObject({ due_on: "2026-11-01", scheduled_at: new Date(2026, 10, 3, 9).toISOString() });
    expect(task("missed").scheduled_at).toBe(new Date(2026, 10, 3, 9, 35).toISOString());
    expect(task("huge")).toMatchObject({ due_on: "2026-11-17", scheduled_at: "2026-11-02T08:00:00Z" });
    expect(task("snoozed").due_on).toBe("2026-11-01");
    expect(task("blocked").scheduled_at ?? null).toBeNull();

    [...document.getElementById("note")!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Undo")!.click();
    await wait();
    expect(task("late").scheduled_at ?? null).toBeNull();
    expect(task("missed").scheduled_at).toBe("2026-11-02T09:00:00Z");
    expect(task("huge").scheduled_at).toBe("2026-11-02T08:00:00Z");
  });

  it("puts a task left for later on Someday from the sheet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 8));
    const { store } = await storeWith(OVERDUE);
    void resetMyDay(store);
    const left = await vi.waitFor(() => document.querySelector<HTMLElement>(".reset-day .left-for-later") ?? Promise.reject(new Error("no sheet")));
    [...left.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Someday")!.click();
    await wait();
    expect(store.tasks.get("huge")!.paused_at).toBeTruthy();
    await vi.waitFor(() => expect(document.querySelector(".reset-day .left-for-later")).toBeNull());
  });
});

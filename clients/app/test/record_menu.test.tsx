// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { runFrame } from "../src/extensions/frame.js";
import { connectFrame } from "../src/extensions/frame_host";
import { undoNote } from "../src/notify";
import { contextMenu, rowMenu } from "../src/extensions/ui.js";
// Loaded with the file, while the window exists: the Focus route imports it
// lazily, and a load that finished after teardown would throw.
import "../src/screens/focus";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "screens/calendar", "screens/routines", "screens/pane_widgets", "extensions/view"));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rightClick = (el: Element) => {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
  el.dispatchEvent(e);
  return e;
};
const items = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((i) => i.textContent);
const pick = (text: string) => {
  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === text)!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
};

// On the fake server's today, which the calendar opens on.
const at = (h: number) => new Date(2026, 10, 3, h).toISOString();

async function shell(hash: string, tasks: object[] = [], more: Record<string, unknown> = {}) {
  const server = fakeServer({
    tasks: [
      { id: "a", title: "Water the plants", status: "inbox", position: 1, tags: [] },
      { id: "s1", title: "Fill the can", status: "inbox", position: 1, tags: [], parent_id: "a" },
      ...tasks
    ],
    pages: [{ id: "n1", title: "Plans", body: "", kind: "page", parent_id: null, tags: [] }],
    routines: [{ id: "r1", name: "Morning", steps: [{ title: "Stretch", minutes: 5 }] }],
    events: [{ id: "e1", title: "Standup", starts_at: at(10), ends_at: at(11), all_day: false, tags: [] }],
    ...more
  });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = hash;
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  await wait(30);
  return { server, store, root, dispose };
}

afterEach(() => vi.useRealTimers());

describe("right-clicking in the shell", () => {
  it("opens a task's actions on its row, and Mark done completes it", async () => {
    const { server, store, root, dispose } = await shell("#/tasks/list");
    const row = root.querySelector<HTMLElement>('[data-ref="task:a"]')!;
    expect(rightClick(row).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(items()).toContain("Mark done"));
    expect(items()).toContain("Delete");
    pick("Mark done");
    await vi.waitFor(() => expect(store.tasks.get("a")?.status).toBe("done"));
    await store.flush();
    expect(server.state.tasks.find((t: { id: string }) => t.id === "a").status).toBe("done");
    dispose();
  });

  it("moves a task up or down its List group in place of a drag, and offers no move the group's day order would undo", async () => {
    const { server, store, root, dispose } = await shell("#/tasks/list", [
      { id: "b", title: "Sweep the porch", status: "inbox", position: 2, tags: [] },
      { id: "c", title: "Call the plumber", status: "inbox", position: 1, tags: [], due_on: "2026-11-05" },
      { id: "d", title: "Pay the rent", status: "inbox", position: 2, tags: [], due_on: "2026-11-06" }
    ]);
    const open = async (id: string) => {
      rightClick(await vi.waitFor(() => root.querySelector<HTMLElement>(`[data-ref="task:${id}"]`) ?? Promise.reject(new Error("no row"))));
      await vi.waitFor(() => expect(items()).toContain("Open"));
    };
    const disabled = (text: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === text)!.hasAttribute("data-disabled");

    await open("d");
    expect(items()).not.toContain("Move up");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(items()).toEqual([]));

    await open("b");
    expect(disabled("Move up")).toBe(false);
    expect(disabled("Move down")).toBe(true);
    pick("Move up");
    await vi.waitFor(() => expect(store.tasks.get("b")?.position).toBe(0));
    await store.flush();
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/tasks/reorder").map((r: { body: unknown }) => r.body)).toEqual([{ ids: ["b", "a"] }]);
    dispose();
  });

  it("gives a subtask the same actions as a task", async () => {
    const { server, store, root, dispose } = await shell("#/tasks/list");
    await store.loadSubtasks("a");
    const row = document.createElement("div");
    row.dataset.ref = "task:s1";
    root.append(row);
    rightClick(row);
    await vi.waitFor(() => expect(items()).toContain("Mark done"));
    pick("Mark done");
    await vi.waitFor(() => expect(store.subtasks.get("a")?.find((t) => t.id === "s1")?.status).toBe("done"));
    await store.flush();
    expect(server.state.tasks.find((t: { id: string }) => t.id === "s1").status).toBe("done");
    dispose();
  });

  it("deletes a routine from its row, with Undo", async () => {
    const { server, store, root, dispose } = await shell("#/routines");
    const row = () => root.querySelector<HTMLElement>('[data-routine="r1"]');
    await vi.waitFor(() => expect(row()).not.toBeNull());
    rightClick(row()!);
    await vi.waitFor(() => expect(items()).toContain("Start"));
    pick("Delete");
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Deleted Morning"));
    await vi.waitFor(() => expect(row()).toBeNull());
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(row()).not.toBeNull());
    await store.flush();
    expect(server.state.routines.some((r: { id: string }) => r.id === "r1")).toBe(true);
    dispose();
  });

  it("deletes an event from its calendar block", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    const { server, store, root, dispose } = await shell("#/calendar");
    const block = () => root.querySelector<HTMLElement>('[data-ref="event:e1"]');
    await vi.waitFor(() => expect(block()).not.toBeNull());
    rightClick(block()!);
    await vi.waitFor(() => expect(items()).toContain("Delete"));
    pick("Delete");
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Deleted Standup"));
    await store.flush();
    expect(server.state.events.some((e: { id: string }) => e.id === "e1")).toBe(false);
    dispose();
  });

  it("opens a note row's menu from its ⋯ button without opening the note", async () => {
    const { root, dispose } = await shell("#/today");
    const button = root.querySelector<HTMLElement>('.page-tree [aria-label="Plans actions"]')!;
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    await wait(400);
    expect(location.hash).toBe("#/today");
    expect(items().some((t) => t?.startsWith("Rename"))).toBe(true);
    dispose();
  });

  it.each([
    ["a text field", () => { const el = document.createElement("input"); el.dataset.ref = "task:a"; return el; }]
  ])("keeps the browser's own menu on %s", async (_name, make) => {
    const { root, dispose } = await shell("#/tasks/list");
    const host = document.createElement("div");
    host.dataset.ref = "task:a";
    const el = make();
    host.append(el);
    root.append(host);
    expect(rightClick(el).defaultPrevented).toBe(false);
    dispose();
  });

  it("starts focus on a task for the minutes left in the day at 23:54, as the Now row does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 23, 54));
    try {
      const { server, store, root, dispose } = await shell("#/tasks/list");
      rightClick(root.querySelector<HTMLElement>('[data-ref="task:a"]')!);
      await vi.waitFor(() => expect(items()).toContain("Start focus"));
      pick("Start focus");
      await vi.waitFor(() => expect(store.runningFocus).not.toBeNull());
      await store.flush();
      expect(server.state.focusSessions[0].planned_minutes).toBe(6);
      // Starting focus opens the lazily loaded Focus screen; it must finish
      // loading before teardown removes the window it registers events on.
      await vi.waitFor(() => expect(document.querySelector(".focus-screen")).not.toBeNull());
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the app's menu on objects outside the record lists", () => {
  it("offers Close tab and the note's own actions on a note's tab, and Close tab closes it", async () => {
    const { root, dispose } = await shell("#/page/n1");
    const tab = () => [...root.querySelectorAll<HTMLElement>(".tab-list [role=tab]")].find((t) => t.textContent === "Plans");
    await vi.waitFor(() => expect(tab()).toBeDefined());
    expect(rightClick(tab()!).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(items()).toContain("Close tab"));
    expect(items()).toContain("Archive");
    expect(items()).not.toContain("Open");
    pick("Close tab");
    await vi.waitFor(() => expect(tab()).toBeUndefined());
    dispose();
  });

  it("gives a note's links and checkboxes their actions and leaves plain text to the browser", async () => {
    const body = "Read [the guide](https://example.com/guide) today.\n\n- [ ] Pack the bag\n";
    const { store, dispose } = await shell("#/page/n1", [], { pages: [{ id: "n1", title: "Plans", body, kind: "page", parent_id: null, tags: [] }] });
    const editor = () => document.querySelector<HTMLElement>(".ProseMirror");
    await vi.waitFor(() => expect(editor()?.querySelector('a[href="https://example.com/guide"]')).toBeTruthy(), { timeout: 5000 });

    rightClick(editor()!.querySelector("a")!);
    await vi.waitFor(() => expect(items()).toEqual(["Open link", "Edit link", "Copy link address"]));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(items()).toEqual([]));

    expect(rightClick(editor()!.querySelector("p")!.firstChild!.parentElement!).defaultPrevented).toBe(false);

    rightClick(editor()!.querySelector("li.todo > input")!);
    await vi.waitFor(() => expect(items()).toEqual(["Mark done"]));
    pick("Mark done");
    await vi.waitFor(() => expect(store.pages.get("n1")?.body).toContain("- [x] Pack the bag"));
    dispose();
  });
});

describe("right-clicking a widget pane", () => {
  const PAGES = [
    { id: "n1", title: "Plans", body: "See [[Packing]]", kind: "page", parent_id: null, tags: [] },
    { id: "n2", title: "Packing", body: "", kind: "page", parent_id: null, tags: [] }
  ];
  // The main view and a pane holding `widgets`.
  const panes = (...widgets: object[]) => ({ preferences: { layout: { tabs: [{ route: "page/n1" }], active: 0, root: { type: "split", dir: "row", sizes: [1, 1], children: [{ type: "main" }, { type: "leaf", widgets, active: 0 }] } } } });

  it("offers the bar's buttons on a widget pane's bar, opens View settings from it, and Close pane closes the pane", async () => {
    const { root, dispose } = await shell("#/page/n1", [], { pages: PAGES, ...panes({ kind: "tasks" }) });
    const head = await vi.waitFor(() => root.querySelector<HTMLElement>("section.leaf .leaf-head .leaf-tools button") ? root.querySelector<HTMLElement>("section.leaf .leaf-head")! : Promise.reject(new Error("no tools")));
    expect(rightClick(head).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(items()).toEqual(["View settings", "Open list", "Full screen", "Close pane"]));
    pick("View settings");
    const kanban = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>(".widget-settings-menu [role=menuitemradio]")].find((i) => i.textContent === "Kanban") ?? Promise.reject(new Error("no settings")));
    kanban.focus();
    kanban.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    kanban.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector("section.leaf .vboard")).toBeTruthy());
    rightClick(head);
    await vi.waitFor(() => expect(items()).toContain("Close pane"));
    pick("Close pane");
    await vi.waitFor(() => expect(root.querySelector("section.leaf")).toBeNull());
    dispose();
  });
});

const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const check = (root: ParentNode, id: string) => root.querySelector<HTMLButtonElement>(`[data-task-id="${id}"] .check-btn`);

describe("keyboard focus in the shell", () => {
  it("goes back to the row after its menu, opened from the keyboard, closes with Escape", async () => {
    const { root, dispose } = await shell("#/tasks/list");
    const title = () => root.querySelector<HTMLElement>('[data-task-id="a"] .open-task')!;
    title().focus();
    // The menu key sends a contextmenu event with no pointer position.
    title().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
    key(document.activeElement!, "Escape");
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(title()));
    dispose();
  });

  it("keeps focus in the list after a tick from the keyboard and its Undo, and says the undo", async () => {
    const { store, root, dispose } = await shell("#/tasks/list");
    check(root, "a")!.focus();
    // A click with no pointer, as Space or Enter gives.
    check(root, "a")!.click();
    await vi.waitFor(() => expect(store.tasks.get("a")?.status).toBe("done"));
    // The row is drawn again in the Done group; focus stays on its tick.
    await vi.waitFor(() => expect(document.activeElement).toBe(check(root, "a")));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Reopen ‘Water the plants’");

    const undo = await vi.waitFor(() => {
      const button = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo");
      expect(button).toBeTruthy();
      return button!;
    });
    undo.focus();
    undo.click();
    await vi.waitFor(() => expect(store.tasks.get("a")?.status).toBe("inbox"));
    await vi.waitFor(() => expect(document.getElementById("note-live")?.textContent).toBe("Undone: Task done"));
    await vi.waitFor(() => expect(document.activeElement).toBe(check(root, "a")));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Mark ‘Water the plants’ done");
    dispose();
  });
});

describe("the Undo key in an extension view", () => {
  const cyrillicZ = { key: "я", code: "KeyZ", ctrlKey: true };
  it.each<[string, KeyboardEventInit, object]>([
    ["Ctrl+Z", { key: "z", code: "KeyZ", ctrlKey: true }, {}],
    ["Ctrl+Z on a Cyrillic layout", cyrillicZ, {}],
    ["the member's own Undo key", { key: "u", code: "KeyU", altKey: true }, { shortcuts: { undo: "Alt+U" } }]
  ])("undoes one change with each press of %s, also from a checkbox, but not from one of the view's text fields", async (_, keys, preferences) => {
    Object.defineProperty(navigator, "userActivation", { value: { isActive: true }, configurable: true });
    const { dispose } = await shell("#today", [], { preferences });
    const el = document.createElement("div");
    const view = document.createElement("div");
    view.innerHTML = '<input type="text"><input type="checkbox"><button type="button">Add</button>';
    // The view stays out of the page, as in its own frame: its keys reach the
    // app only when the frame relays them.
    document.body.append(el);
    let toApp: (m: unknown) => void = () => {};
    connectFrame({ el, post: () => {}, onMessage: (fn) => { toApp = fn; }, destroy: () => {} }, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [] });
    runFrame(view, { post: (m: unknown) => toApp(m), onMessage: () => {} }, view, true);
    const undo = vi.fn(), earlier = vi.fn();
    undoNote("Note archived", earlier);
    undoNote("Task done", undo);
    const press = async (at: string, repeat = false) => {
      const e = new KeyboardEvent("keydown", { ...keys, repeat, bubbles: true, cancelable: true });
      view.querySelector(at)!.dispatchEvent(e);
      await wait(20);
      return e;
    };

    const typed = await press("[type=text]");
    expect(undo).not.toHaveBeenCalled();
    // The field's own undo still runs.
    if (keys.ctrlKey) expect(typed.defaultPrevented).toBe(false);
    await press("[type=checkbox]");
    expect(undo).toHaveBeenCalledTimes(1);
    await press("button", true);
    expect(earlier).not.toHaveBeenCalled();
    await press("button");
    expect(earlier).toHaveBeenCalledTimes(1);
    dispose();
    el.remove();
    Reflect.deleteProperty(navigator, "userActivation");
  });
});

describe("right-clicking in an extension view", () => {
  it("hands the app the record under the pointer, and nothing elsewhere", () => {
    const root = document.createElement("div");
    root.innerHTML = '<div data-record="books/b1"><strong>Dune</strong> by Herbert</div><p>Shelf</p>';
    document.body.append(root);
    const sent: Record<string, unknown>[] = [];
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: () => {} }, document.createElement("div"), true);
    const menus = () => sent.filter((m) => m.t === "menu");

    expect(rightClick(root.querySelector("strong")!).defaultPrevented).toBe(true);
    expect(menus()).toEqual([{ t: "menu", ref: "books/b1", label: "Dune", x: 5, y: 5, items: [] }]);
    rightClick(root.querySelector("p")!);
    expect(menus()).toHaveLength(1);
    root.remove();
  });

  it("offers a list row's Open and ⋯ items, danger last, and runs the one picked in the frame", () => {
    const root = document.createElement("div");
    root.innerHTML = `<ul><li data-record="books/b1"><button type="button" data-go="b1"><strong>Dune</strong></button>${rowMenu([
      { label: "Delete book", action: "delete", value: "b1", danger: true },
      { label: "Edit", go: "b1/edit" },
      { label: "Ask about this", ask: true }
    ])}</li></ul>`;
    document.body.append(root);
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), true);

    rightClick(root.querySelector("strong")!);
    expect(sent.find((m) => m.t === "menu")!.items).toEqual([
      { label: "Open", icon: "file", danger: false },
      { label: "Edit", icon: "pencil", danger: false },
      { label: "Delete book", icon: "trash", danger: true }
    ]);
    toFrame({ t: "pick", index: 2 });
    expect(sent.filter((m) => m.t === "act")).toEqual([{ t: "act", n: 1, told: expect.any(Number), action: "delete", data: { value: "b1" }, confirm: null }]);
    toFrame({ t: "pick", index: 0 });
    expect(sent.filter((m) => m.t === "go").map((m) => m.path)).toEqual(["b1"]);
    root.remove();
  });

  it("offers a card's declared right-click actions, which show nothing on the page", () => {
    const root = document.createElement("div");
    root.innerHTML = `<div data-record="books/b1"><strong>Dune</strong>${contextMenu([{ label: "Mark read", action: "read", value: "b1" }, { label: "Delete book", action: "delete", value: "b1", danger: true }])}</div>`;
    document.body.append(root);
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), true);

    expect(root.querySelector<HTMLElement>(".ext-context-items")!.hidden).toBe(true);
    rightClick(root.querySelector("strong")!);
    expect(sent.find((m) => m.t === "menu")!.items).toEqual([
      { label: "Mark read", icon: "", danger: false },
      { label: "Delete book", icon: "trash", danger: true }
    ]);
    toFrame({ t: "pick", index: 0 });
    expect(sent.filter((m) => m.t === "act")).toEqual([{ t: "act", n: 1, told: expect.any(Number), action: "read", data: { value: "b1" }, confirm: null }]);
    root.remove();
  });
});

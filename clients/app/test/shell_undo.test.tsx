// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { taskEditor } from "../src/screens/task_editor";
import { DayTray } from "../src/screens/today_tray";
import { clearNote, clearUndo, redoLast, undoLast, undoNote, updateWithUndo } from "../src/notify";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages"));
beforeEach(() => clearUndo());
afterEach(cleanup);

const at = "2026-11-03T10:00:00Z";
const shown = () => document.getElementById("note")!.firstChild!.textContent;

async function open(data: object) {
  const server = fakeServer({ today: "2026-11-03", ...data });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  onTestFinished(() => store.stop());
  return { server, store };
}

describe("Undo in a note", () => {
  it("leaves a change made on another screen alone, and undoes and redoes those made in the note", async () => {
    const { store } = await open({ pages: [{ id: "p1", title: "Plans", body: "Pack the tent", updated_at: at }] });
    const made: string[] = [];
    const change = (name: string) => {
      made.push(name);
      undoNote(`Added ${name}`, () => { made.splice(made.indexOf(name), 1); }, () => { made.push(name); });
      clearNote();
    };
    const key = (init: object) => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, ...init });
    const goTo = async (hash: string) => {
      location.hash = hash;
      await vi.waitFor(() => expect(document.querySelector('.tab[aria-selected="true"]')!.textContent).toContain(hash === "#/page/p1" ? "Plans" : "Lists"));
    };
    location.hash = "#/tasks/list";
    render(() => <Shell store={store} />);
    await goTo("#/tasks/list");
    change("task");
    await goTo("#/page/p1");
    change("card");

    key({});
    await vi.waitFor(() => expect(shown()).toBe("Undone: Added card"));
    key({});
    await vi.waitFor(() => expect(shown()).toBe("Nothing to undo in this note outside its text"));
    expect(made).toEqual(["task"]);
    key({ shiftKey: true });
    await vi.waitFor(() => expect(made).toEqual(["task", "card"]));

    await goTo("#/tasks/list");
    key({});
    await vi.waitFor(() => expect(made).toEqual(["task"]));
    key({});
    await vi.waitFor(() => expect(made).toEqual([]));
  });

  it("follows the pane that has the keyboard, not the main tab", async () => {
    const pages = [{ id: "p1", title: "Plans", body: "", updated_at: at }, { id: "p2", title: "Packing", body: "", updated_at: at }];
    const pane = (widget: object) => ({ type: "leaf", widgets: [widget], active: 0 });
    const layout = { tabs: [{ route: "page/p1" }], active: 0, root: { type: "split", dir: "row", sizes: [1, 1, 1], children: [{ type: "main" }, pane({ kind: "tasks" }), pane({ kind: "note", page_id: "p2" })] } };
    const { store } = await open({ pages, preferences: { layout } });
    const undone: string[] = [];
    const change = (name: string) => { undoNote(name, () => { undone.push(name); }); clearNote(); };
    location.hash = "#/page/p1";
    render(() => <Shell store={store} />);
    const panes = await vi.waitFor(() => {
      const found = document.querySelectorAll<HTMLElement>("section.leaf");
      expect(found).toHaveLength(2);
      return [...found];
    });
    const main = document.querySelector<HTMLElement>(".main-leaf")!;
    const focus = (leaf: HTMLElement) => leaf.querySelector<HTMLElement>("button")!.focus();
    const undo = () => fireEvent.keyDown(document.activeElement!, { key: "z", ctrlKey: true });
    focus(main);
    change("in Plans");
    focus(panes[1]);
    change("in Packing");
    focus(main);
    undo();
    await vi.waitFor(() => expect(undone).toEqual(["in Plans"]));
    focus(panes[1]);
    undo();
    await vi.waitFor(() => expect(undone).toEqual(["in Plans", "in Packing"]));
    focus(main);
    change("again in Plans");
    focus(panes[0]);
    undo();
    await vi.waitFor(() => expect(undone).toEqual(["in Plans", "in Packing", "again in Plans"]));
  });
});

async function addInTray(data: object = {}) {
  const { server, store } = await open({ tasks: [], pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: at }], ...data });
  render(() => <DayTray store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn() }} date="2026-11-03" offset={0} />);
  const box = await screen.findByRole("textbox");
  fireEvent.input(box, { target: { value: "essay friday, quiz monday" } });
  await screen.findByRole("radio", { name: "2 tasks", checked: true });
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByText("2 tasks", { selector: ".landed-title" });
  await store.flush();
  const titles = () => [...store.tasks.values()].map((t) => t.title).sort();
  return { server, store, titles, find: (title: string) => [...store.tasks.values()].find((t) => t.title === title)! };
}

describe("Undo and Redo of what was just added", () => {
  it("undoes and redoes from the emptied write box, and closes the saved line", async () => {
    const { store } = await open({ tasks: [], pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: at }] });
    location.hash = "#/today";
    render(() => <Shell store={store} />);
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Write to today's note" });
    box.focus();
    fireEvent.input(box, { target: { value: "essay friday" } });
    await screen.findByRole("radio", { name: /^Task/, checked: true });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("essay", { selector: ".landed-title" });
    const titles = () => [...store.tasks.values()].map((t) => t.title);

    fireEvent.keyDown(box, { key: "z", ctrlKey: true });
    await vi.waitFor(() => expect(shown()).toBe("Undone: Added task essay"));
    expect(titles()).toEqual([]);
    expect(box.value).toBe("essay friday");
    await vi.waitFor(() => expect(screen.queryByText(/essay|Task/, { selector: ".landed-title" })).toBeNull());
    fireEvent.keyDown(box, { key: "z", ctrlKey: true, shiftKey: true });
    await vi.waitFor(() => expect(titles()).toEqual(["essay"]));
    expect(box.value).toBe("");

    // Text typed and deleted again has an undo of its own.
    fireEvent.input(box, { target: { value: "x" } });
    fireEvent.input(box, { target: { value: "" } });
    expect(fireEvent.keyDown(box, { key: "z", ctrlKey: true })).toBe(true);
    expect(titles()).toEqual(["essay"]);
  });

  it("makes a task from the dialog again with its subtasks, and keeps it once a subtask was edited", async () => {
    const { store } = await open({ tasks: [] });
    const closed = taskEditor(store, {});
    const title = await vi.waitFor(() => document.querySelector<HTMLInputElement>("#task-title")!);
    fireEvent.input(title, { target: { value: "Pack" } });
    fireEvent.click(screen.getByRole("button", { name: "Subtasks" }));
    const add = await vi.waitFor(() => document.querySelector<HTMLInputElement>("#task-subtask")!);
    fireEvent.input(add, { target: { value: "Socks" } });
    fireEvent.keyDown(add, { key: "Enter" });
    fireEvent.submit(title.form!);
    await closed;
    await store.flush();
    const tasks = () => [...store.tasks.values()].map((t) => [t.title, (store.subtasks.get(t.id) ?? []).map((s) => s.title)]);
    expect(tasks()).toEqual([["Pack", ["Socks"]]]);

    await undoLast();
    await store.flush();
    expect(tasks()).toEqual([]);
    await redoLast();
    await store.flush();
    expect(tasks()).toEqual([["Pack", ["Socks"]]]);

    const [pack] = store.tasks.values();
    await store.updateTask(store.subtasks.get(pack.id)![0].id, { title: "Wool socks" });
    await undoLast();
    expect(shown()).toBe("This was edited after the change, so undo would lose that edit.");
    expect(tasks()).toEqual([["Pack", ["Wool socks"]]]);
  });

  it("makes an event again, and closes its saved line", async () => {
    const { server, store } = await open({ tasks: [], events: [], pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: at }] });
    render(() => <DayTray store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn() }} date="2026-11-03" offset={0} />);
    const box = await screen.findByRole("textbox");
    fireEvent.input(box, { target: { value: "dentist tomorrow 3-4pm" } });
    await screen.findByRole("radio", { name: /^Event/, checked: true });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByText("dentist", { selector: ".landed-title" });
    await store.flush();
    const events = () => server.state.events.map((e: { title: string }) => e.title);
    expect(events()).toEqual(["dentist"]);

    await undoLast();
    await store.flush();
    expect(events()).toEqual([]);
    await vi.waitFor(() => expect(screen.queryByText("dentist", { selector: ".landed-title" })).toBeNull());
    await redoLast();
    await store.flush();
    expect(events()).toEqual(["dentist"]);
  });
});

describe("Undo and Redo of tasks added in the tray", () => {
  it("keeps the tasks edited or finished since, and makes only the deleted one again", async () => {
    const { store, titles, find } = await addInTray();
    await store.updateTask(find("quiz").id, { title: "maths quiz" });
    await store.flush();
    await undoLast();
    expect(shown()).toBe("Undone, except 1 task edited since.");
    expect(titles()).toEqual(["maths quiz"]);
    await redoLast();
    expect(titles()).toEqual(["essay", "maths quiz"]);
    await store.flush();
    await store.completeTask(find("essay").id);
    await undoLast();
    expect(shown()).toBe("This was edited after the change, so undo would lose that edit.");
    expect(titles()).toEqual(["essay", "maths quiz"]);
  });

  it("makes them again, and then the edits made to them", async () => {
    const { server, store, titles } = await addInTray();
    const refused = vi.fn();
    store.addEventListener("refused", refused);
    await updateWithUndo(store, [...store.tasks.values()].find((t) => t.title === "quiz")!, { title: "maths quiz" }, "Renamed");
    await store.flush();

    await undoLast();
    await undoLast();
    await store.flush();
    expect(titles()).toEqual([]);
    await redoLast();
    expect(titles()).toEqual(["essay", "quiz"]);
    await redoLast();
    await store.flush();
    expect(titles()).toEqual(["essay", "maths quiz"]);
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["essay", "maths quiz"]);

    await undoLast();
    await undoLast();
    await store.flush();
    expect(titles()).toEqual([]);
    expect(refused).not.toHaveBeenCalled();
  });
});

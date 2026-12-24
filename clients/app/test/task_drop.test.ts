import { afterEach, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { moveTask, routeDestination, type TaskDestination } from "../src/task_drop";
import { clearUndo, finishTask, redoLast, saveWithUndo, skipTask, undoLast } from "../src/notify";
import { completeTasks } from "../src/actions/bulk";
import { applyMove } from "../src/views/task_views";
import type { Task } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

afterEach(() => { vi.useRealTimers(); clearUndo(); });

// Two tasks in a workspace 14 hours ahead of UTC. The server stops answering
// once they have loaded, so what shows is the store's own.
async function twoTasks(fields: Partial<Task>) {
  const b: Task = { id: "b", title: "Book the dentist", status: "inbox", position: 2, tags: [], due_on: null, scheduled_at: null, project_id: null, ...fields };
  const server = fakeServer({ tasks: [{ ...b, id: "a", title: "Call the bank" }, b], projects: [{ id: "p1", name: "House" }, { id: "p2", name: "Garden" }], preferences: { timezone: "Pacific/Kiritimati" } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  server.state.down = true;
  const places = () => ["a", "b"].map((id) => {
    const { due_on, scheduled_at, project_id, status } = store.tasks.get(id)!;
    return { due_on, scheduled_at, project_id, status };
  });
  return { server, store, places };
}

const planned = (scheduled_at: string): Partial<Task> => ({ scheduled_at, status: "planned" });
const unplanned: Partial<Task> = { scheduled_at: null, status: "inbox" };
const today: TaskDestination = { kind: "day", date: "2026-11-03" };
const slot: TaskDestination = { kind: "slot", at: new Date("2026-11-04T10:15:00Z") };

it.each<[string, Partial<Task>, TaskDestination, Partial<Task>, string]>([
  ["Today", { due_on: "2026-11-08" }, today, { due_on: "2026-11-03" }, "Moved Book the dentist to Today"],
  // 02:00 on 6 November there, and still 5 November on most devices.
  ["Today, with a time", planned("2026-11-05T12:00:00.000Z"), today, planned("2026-11-02T12:00:00.000Z"), "Moved Book the dentist to Today"],
  ["Unscheduled", { ...planned("2026-11-05T09:00:00.000Z"), due_on: "2026-11-08" }, { kind: "inbox" }, unplanned, "Unscheduled Book the dentist"],
  ["a project", {}, { kind: "project", project_id: "p1" }, { project_id: "p1" }, "Moved Book the dentist to House"],
  ["a calendar slot", {}, slot, planned("2026-11-04T10:15:00.000Z"), "Moved Book the dentist"]
])("undoes and redoes a task's drop on %s, leaving the move before it", async (_place, fields, to, dropped, text) => {
  const { store, places } = await twoTasks(fields);
  await moveTask(store, "a", { kind: "project", project_id: "p2" });
  const [movedA, placeB] = places();
  expect(movedA.project_id).toBe("p2");

  await moveTask(store, "b", to);
  expect(document.getElementById("note")!.firstChild!.textContent).toBe(text);
  expect(places()).toEqual([movedA, { ...placeB, ...dropped }]);
  await undoLast();
  expect(places()).toEqual([movedA, placeB]);
  await redoLast();
  expect(places()).toEqual([movedA, { ...placeB, ...dropped }]);
});

it.each<[string, Partial<Task>, TaskDestination]>([
  ["Today", { due_on: "2026-11-03" }, today],
  ["Today, with a time", planned("2026-11-02T12:00:00.000Z"), today],
  ["Unscheduled", {}, { kind: "inbox" }],
  ["its project", { project_id: "p1" }, { kind: "project", project_id: "p1" }],
  ["its calendar slot", planned("2026-11-04T10:15:00Z"), slot]
])("adds nothing to undo for a task dropped on %s when it is there already", async (_place, fields, to) => {
  const { store, places } = await twoTasks(fields);
  const before = places();
  await moveTask(store, "a", { kind: "project", project_id: "p2" });
  await moveTask(store, "b", to);
  await undoLast();
  expect(places()).toEqual(before);
});

it.each<[string, Partial<Task>, TaskDestination]>([
  ["a calendar slot", {}, slot],
  ["Unscheduled", planned("2026-11-05T09:00:00.000Z"), { kind: "inbox" }]
])("keeps a task done when its drop on %s is undone after it was ticked off", async (_place, fields, to) => {
  const { store, places } = await twoTasks(fields);
  const [, before] = places();
  await moveTask(store, "b", to);
  await store.completeTask("b");
  await undoLast();
  expect(places()[1]).toEqual({ ...before, status: "done" });
});

it("undoes the drop of a task that the server only then took", async () => {
  const { server, store } = await twoTasks({});
  const { id } = await store.createTask({ title: "Water the plants" });
  await moveTask(store, id, slot);
  await store.flush();
  server.state.down = false;
  await store.flush();
  expect(store.serverId(id)).not.toBe(id);
  const sent = () => server.state.tasks.find((t: Task) => t.id === store.serverId(id));
  expect(sent().scheduled_at).toBe("2026-11-04T10:15:00.000Z");
  await undoLast();
  expect(store.tasks.get(store.serverId(id))!.scheduled_at).toBeNull();
  await store.flush();
  expect(sent().scheduled_at).toBeNull();
});

const noteText = () => document.getElementById("note")!.firstChild!.textContent;

// A drop of "b" that has reached the server, then `fields` set on another device.
async function editedElsewhere(to: TaskDestination, fields: Partial<Task>) {
  const made = await twoTasks({ due_on: "2026-11-08" });
  await moveTask(made.store, "a", { kind: "project", project_id: "p2" });
  await moveTask(made.store, "b", to);
  made.server.state.down = false;
  await made.store.flush();
  Object.assign(made.server.state.tasks.find((t: Task) => t.id === "b"), fields);
  await made.store.refresh();
  return made;
}

it("keeps a newer edit of the field a drop changed, and undoes the change before it next", async () => {
  const { store, places } = await editedElsewhere({ kind: "project", project_id: "p1" }, { project_id: "p2" });
  await undoLast();
  expect(places()[1].project_id).toBe("p2");
  expect(noteText()).toBe("This was edited after the change, so undo would lose that edit.");
  await undoLast();
  expect(places().map((p) => p.project_id)).toEqual([null, "p2"]);
  expect(store.tasks.get("b")!.due_on).toBe("2026-11-08");
});

it("undoes a drop when only another field was edited since", async () => {
  // The same time, in the form the server writes it.
  const { places } = await editedElsewhere(slot, { due_on: "2026-11-20", scheduled_at: "2026-11-04T10:15:00Z" });
  await undoLast();
  expect(places()[1]).toEqual(expect.objectContaining({ due_on: "2026-11-20", scheduled_at: null }));
});

it("keeps an edit made after an undo when that is redone", async () => {
  const { store, places } = await twoTasks({});
  await moveTask(store, "b", { kind: "project", project_id: "p1" });
  await undoLast();
  await store.updateTask("b", { project_id: "p2" });
  await redoLast();
  expect(places()[1].project_id).toBe("p2");
  expect(noteText()).toBe("This was edited after the undo, so redo would lose that edit.");
});

// A card dragged to a column of the board, as Lists saves it.
function drag(store: Store, column: number) {
  const task = store.tasks.get("b")!;
  return saveWithUndo(store, task, { board_column: column }, (fields) => applyMove(store, store.tasks.get("b")!, fields), `Moved ${task.title}`);
}
const card = (store: Store) => { const { status, board_column } = store.tasks.get("b")!; return [status, board_column]; };

it.each<[string, (store: Store) => unknown]>([
  ["done", (store) => finishTask(store, "b")],
  ["won't do", (store) => skipTask(store, "b")],
  ["done in a selection", (store) => completeTasks(store, [store.tasks.get("b")!])]
])("puts a card marked %s back in its column, then where it was dragged from", async (_how, close) => {
  const { server, store } = await twoTasks({ board_column: 0 });
  server.state.down = false;
  await drag(store, 1);
  await store.flush();
  await close(store);
  await store.flush();
  expect(card(store)[1]).toBe(3);
  await undoLast();
  await store.flush();
  expect(card(store)).toEqual(["inbox", 1]);
  await undoLast();
  await store.flush();
  expect(card(store)).toEqual(["inbox", 0]);
});

it("keeps a card done when its drag is undone after it was ticked off", async () => {
  const { store } = await twoTasks({ board_column: 0, recurrence: "daily" });
  await drag(store, 1);
  await finishTask(store, "b");
  await undoLast();
  expect(card(store)[0]).toBe("done");
});

it("keeps a card marked won't do since, when its drag to Done is undone or redone", async () => {
  const { server, store } = await twoTasks({ board_column: 0 });
  await drag(store, 3);
  await undoLast();
  expect(card(store)).toEqual(["inbox", 0]);
  await store.wontDoTask("b");
  await redoLast();
  expect(card(store)[0]).toBe("wont_do");

  await store.reopenTask("b");
  await drag(store, 3);
  await changedElsewhere({ server, store }, { status: "wont_do", completed_at: null });
  await undoLast();
  expect(card(store)[0]).toBe("wont_do");
});

// `fields` set on "b" on another device, once this one's changes are saved.
async function changedElsewhere({ server, store }: Pick<Awaited<ReturnType<typeof twoTasks>>, "server" | "store">, fields: Partial<Task>) {
  server.state.down = false;
  // The first call may join a flush that already failed while the server was down.
  await store.flush();
  await store.flush();
  expect(store.pending).toBe(0);
  Object.assign(server.state.tasks.find((t: Task) => t.id === "b"), fields);
  await store.refresh();
}

it.each<[string, (store: Store) => unknown, Partial<Task>]>([
  ["done, then won't do", (store) => finishTask(store, "b"), { status: "wont_do", completed_at: null }],
  ["won't do, then done", (store) => skipTask(store, "b"), { status: "done" }],
  ["done, then reopened", (store) => finishTask(store, "b"), { status: "inbox", completed_at: null, board_column: 2 }]
])("keeps a task marked %s elsewhere when the first is undone", async (_how, close, fields) => {
  const made = await twoTasks({ board_column: 1 });
  made.server.state.down = false;
  await close(made.store);
  await changedElsewhere(made, fields);
  const before = card(made.store);
  expect(before[0]).toBe(fields.status);
  await undoLast();
  expect(card(made.store)).toEqual(before);
  expect(noteText()).toBe("This was edited after the change, so undo would lose that edit.");
});

it("redoes a completion only while the task is as the undo left it", async () => {
  const made = await twoTasks({ board_column: 1 });
  await finishTask(made.store, "b");
  await undoLast();
  await redoLast();
  expect(card(made.store)[0]).toBe("done");
  await undoLast();
  await changedElsewhere(made, { status: "wont_do", board_column: 3 });
  await redoLast();
  expect(card(made.store)[0]).toBe("wont_do");
  expect(noteText()).toBe("This was edited after the undo, so redo would lose that edit.");
});

it.each<[string, (store: Store) => unknown]>([
  ["a selection", (store) => completeTasks(store, ["a", "b"].map((id) => store.tasks.get(id)!))],
  ["quick succession", async (store) => { await finishTask(store, "a"); await finishTask(store, "b"); }]
])("leaves out a task marked won't do since when tasks done in %s are undone and redone", async (_how, close) => {
  const made = await twoTasks({});
  await close(made.store);
  await changedElsewhere(made, { status: "wont_do", completed_at: null });
  const statuses = () => made.places().map((p) => p.status);
  await undoLast();
  expect(statuses()).toEqual(["inbox", "wont_do"]);
  expect(noteText()).toBe("Undone, except 1 task edited since.");
  await redoLast();
  expect(statuses()).toEqual(["done", "wont_do"]);
  expect(noteText()).toMatch(/^Redone: (Completed 1 task|Task done)$/);
});

it("puts a won't-do card dragged out of Done back as won't do", async () => {
  const { server, store } = await twoTasks({ status: "wont_do", board_column: 3 });
  server.state.down = false;
  await drag(store, 1);
  await store.flush();
  expect(card(store)).toEqual(["inbox", 1]);
  await undoLast();
  await store.flush();
  expect(card(store)).toEqual(["wont_do", 3]);
});

it("reopens a card made offline when its drag to Done is undone", async () => {
  const { store } = await twoTasks({});
  await drag(store, 3);
  await undoLast();
  expect(card(store)).toEqual(["inbox", 0]);
});

it("takes a task dropped on Today to the workspace's day before the day has loaded", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T10:30:00Z"));
  const store = new Store(memoryStorage());
  const dayIn = (timezone: string) => {
    store.me = { account: { preferences: { timezone } } } as unknown as Store["me"];
    return routeDestination("today", store);
  };
  // 14 hours ahead of UTC and 11 behind, so one of them is on another day
  // than this device whatever its zone.
  expect(dayIn("Pacific/Kiritimati")).toEqual({ kind: "day", date: "2026-11-04" });
  expect(dayIn("Pacific/Pago_Pago")).toEqual({ kind: "day", date: "2026-11-02" });
});

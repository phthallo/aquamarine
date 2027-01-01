// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { itemNames } from "./form_menu";
import { taskEditor, type TaskEditorOptions } from "../src/screens/task_editor";
import { clearUndo, redoLast, undoLast } from "../src/notify";
import { eventEditor } from "../src/screens/calendar";
import { wasmReady } from "../src/wasm";
import type { Task } from "../src/types";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(options: TaskEditorOptions, serverOptions = {}) {
  const server = fakeServer(serverOptions);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const closed = taskEditor(store, options);
  await wait(0);
  const dialog = document.querySelector<HTMLElement>(".task-editor")!;
  return { server, store, dialog, closed };
}

const q = <T extends HTMLElement = HTMLInputElement>(node: Element, selector: string) => node.querySelector<T>(selector)!;
const type = (input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = (dialog: HTMLElement) => q(dialog, "form").dispatchEvent(new Event("submit", { cancelable: true }));
const button = (root: Element, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label)!;
// Closing a sheet that was typed in asks first.
const discard = async () => {
  await wait(0);
  button(document.body, "Discard").click();
};
// Picks "New note" in the Links box, which the Add row has just focused.
const newNote = async (dialog: Element) => {
  const option = await vi.waitFor(() => [...dialog.querySelectorAll<HTMLElement>("#task-record_refs-list [role=option]")].find((o) => o.textContent === "New note") ?? Promise.reject(new Error("no New note")));
  option.click();
};
type Request = { method: string; path: string; body: Record<string, unknown> };
const request = (server: { state: { requests: Request[] } }, method: string, path: string) =>
  server.state.requests.find((r) => r.method === method && r.path === path)!;

// The title is read on the device against today: the fake server's day.
const onTuesday = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-03T10:00:00Z"));
};

describe("task editor", () => {
  afterEach(() => vi.useRealTimers());

  it("fills fields from the parsed title and saves the cleaned title with the placement", async () => {
    onTuesday();
    const { server, dialog, closed } = await open({ patch: { board_column: 2 } });
    type(q(dialog, "#task-title"), "Call mum tomorrow !high #family @ the office");
    await wait(350);
    expect(q(dialog, ".save-as").textContent).toBe("Saved as “Call mum”");
    expect(q(dialog, "#task-priority").value).toBe("3");
    expect(q(dialog, "#task-date").value).toBe("2026-11-04");
    expect([...dialog.querySelectorAll("#task-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["family"]);
    expect(q(dialog, "#task-location").value).toBe("the office");

    submit(dialog);
    await wait(10);
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04", tags: ["family"], location: "the office", board_column: 2 });
    expect(await closed).toBe(true);
    expect(document.querySelector(".task-editor")).toBeNull();
  });

  it("parses the title before saving when Enter comes inside the debounce", async () => {
    onTuesday();
    const { server, dialog, closed } = await open({});
    type(q(dialog, "#task-title"), "Call mum tomorrow !high");
    submit(dialog);
    await closed;
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04" });
  });

  it("takes a new task back on Undo with the subtasks saved with it, and stays whole once another device adds one", async () => {
    clearUndo();
    const { server, store, dialog, closed } = await open({}, { tasks: [] });
    type(q(dialog, "#task-title"), "Pack");
    button(dialog, "Subtasks").click();
    await wait(0);
    const line = q(dialog, "#task-subtask");
    for (const title of ["Charger", "Passport"]) {
      type(line, title);
      line.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    }
    submit(dialog);
    await closed;
    await store.flush();
    const saved = () => server.state.tasks.map((t: { title: string; parent_id?: string }) => [t.title, server.state.tasks.find((p: { id: string }) => p.id === t.parent_id)?.title ?? null]);
    const all = [["Pack", null], ["Charger", "Pack"], ["Passport", "Pack"]];
    expect(saved()).toEqual(all);
    await undoLast();
    expect(saved()).toEqual([]);
    await redoLast();
    await store.flush();
    expect(saved()).toEqual(all);
    server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: server.state.tasks[0].id });
    await undoLast();
    await store.flush();
    expect(saved()).toEqual([...all, ["Mine", "Pack"]]);
    expect(document.querySelector("#note")?.textContent).toContain("This was edited after the change, so undo would lose that edit.");
    store.stop();
  });

  it("keeps a field the person set by hand when the title parses later", async () => {
    const { dialog, closed } = await open({ patch: {} });
    type(q(dialog, "#task-priority"), "1");
    type(q(dialog, "#task-title"), "Plan !high");
    await wait(350);
    expect(q(dialog, "#task-priority").value).toBe("1");
    expect(q(dialog, ".save-as").textContent).toBe("Saved as “Plan”");
    button(dialog, "Cancel").click();
    await discard();
    expect(await closed).toBeNull();
  });

  it("puts a field back when its fragment is deleted from the title, unless it was set by hand", async () => {
    onTuesday();
    const { server, dialog, closed } = await open({ patch: {} });
    type(q(dialog, "#task-title"), "Call mum tomorrow !high @ the office");
    await wait(350);
    expect(q(dialog, "#task-date").value).toBe("2026-11-04");
    type(q(dialog, "#task-location"), "home");
    type(q(dialog, "#task-title"), "Call mum");
    await wait(350);
    expect(q(dialog, "#task-date").value).toBe("");
    expect(q(dialog, "#task-priority").value).toBe("0");
    expect(q(dialog, "#task-location").value).toBe("home");

    submit(dialog);
    await closed;
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Call mum", priority: 0, due_on: null, location: "home" });
  });

  it("makes the page picked with New only when the task saves", async () => {
    const first = await open({});
    const pages = () => first.store.pages.size;
    const before = pages();
    type(q(first.dialog, "#task-title"), "Read the lease");
    button(first.dialog, "Links").click();
    await newNote(first.dialog);
    button(first.dialog, "Cancel").click();
    await discard();
    expect(await first.closed).toBeNull();
    expect(pages()).toBe(before);

    const closed = taskEditor(first.store, {});
    await wait(0);
    const dialog = document.querySelector<HTMLElement>(".task-editor")!;
    type(q(dialog, "#task-title"), "Read the lease");
    button(dialog, "Links").click();
    await newNote(dialog);
    submit(dialog);
    expect(await closed).toBe(true);
    const page = [...first.store.pages.values()].find((p) => p.title === "Read the lease")!;
    expect(pages()).toBe(before + 1);
    expect([...first.store.tasks.values()].find((t) => t.title === "Read the lease")!.page_id).toBe(page.id);
  });

  it("opens a task another device made since the last sync, and says so when the server can't be reached", async () => {
    const server = fakeServer();
    let down = false;
    const fetch: typeof server.fetch = (...args) => (down ? Promise.reject(new TypeError("Failed to fetch")) : server.fetch(...args));
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const task = { id: "t9", title: "Return the tent", status: "inbox", position: 1, tags: [] };
    server.state.tasks.push(task);
    server.change("Task", task, "created");

    down = true;
    void taskEditor(store, { id: "t9" });
    await vi.waitFor(() => expect(document.querySelector(".task-editor")).toBeTruthy());
    expect(document.querySelector(".task-editor")!.textContent).not.toContain("deleted");
    fireEvent.keyDown(document.querySelector(".task-editor")!, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".task-editor")).toBeNull());

    down = false;
    void taskEditor(store, { id: "t9" });
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#task-title")?.value).toBe("Return the tent"));
  });

  it("edits an existing task with its subtasks", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"], notes: "Light", priority: 2, location: "home" },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }
    ];
    const { server, dialog, store } = await open({ id: "t1" }, { tasks });
    await wait(10);
    expect(q(dialog, "#task-title").value).toBe("Pack");
    expect([...dialog.querySelectorAll("#task-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["trip"]);
    expect(q(dialog, "#task-location").value).toBe("home");
    const names = () => [...dialog.querySelectorAll<HTMLInputElement>(".subtasks .subtask-title")].map((n) => n.value);
    expect(names()).toEqual(["Socks"]);

    const socks = q(dialog, ".subtasks .subtask-title");
    socks.value = "Wool socks";
    socks.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t2").body).toEqual({ title: "Wool socks" });
    expect(names()).toEqual(["Wool socks"]);

    const add = q(dialog, "#task-subtask");
    type(add, "Charger");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
    await wait(10);
    expect(names()).toEqual(["Wool socks", "Charger"]);
    expect([...store.tasks.values()].some((t) => t.title === "Charger")).toBe(false);

    // The box before the title marks it done, saving the edit first.
    type(q(dialog, "#task-notes"), "Light and warm");
    button(dialog, "Mark ‘Pack’ done").click();
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ notes: "Light and warm" });
    expect(store.tasks.get("t1")?.status).toBe("done");
  });

  it("keeps a line another device added to the notes while the sheet was open", async () => {
    const { server, dialog, store, closed } = await open({ id: "t1" }, { tasks: [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], notes: "Socks" }] });
    server.state.tasks[0].notes = "Socks\nCharger";
    await store.refresh();
    expect(store.tasks.get("t1")?.notes).toBe("Socks\nCharger");
    type(q(dialog, "#task-notes"), "Wool socks");
    submit(dialog);
    await closed;
    await store.flush();
    expect(server.state.tasks[0].notes).toBe("Wool socks\nCharger");
  });

  it("saves notes put back as they were after Done saved an edit and a blocker kept the sheet open", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], notes: "Socks", blocked_by: ["t2"] },
      { id: "t2", title: "Buy a bag", status: "inbox", position: 2, tags: [] }
    ];
    const { server, dialog, store, closed } = await open({ id: "t1" }, { tasks });
    type(q(dialog, "#task-notes"), "Wool socks");
    button(dialog, "Mark ‘Pack’ done").click();
    await wait(10);
    expect(server.state.tasks[0]).toMatchObject({ status: "inbox", notes: "Wool socks" });
    type(q(dialog, "#task-notes"), "Socks");
    submit(dialog);
    await closed;
    await store.flush();
    expect(server.state.tasks[0].notes).toBe("Socks");
  });

  // Done saves the edits, a blocker keeps the sheet open, and the server
  // refuses each of those saves.
  it.each([
    ["one save", 422, ["Socks\nCall Maya"], "Socks\nCall Maya"],
    ["one save, with more typed after it", 422, ["Socks\nCall Maya"], "Socks\nCall Maya\nBring keys"],
    ["two saves made offline", 422, ["Socks\nCall Maya", "Socks\nCall Maya\nBring keys"], "Socks\nCall Maya\nBring keys"],
    ["two saves with a 404", 404, ["Socks\nCall Maya", "Socks\nCall Maya\nBring keys"], "Socks\nCall Maya\nBring keys"]
  ])("sends every field again after the server refused %s and the sheet stayed open", async (_what, status, saves, last) => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], notes: "Socks", location: "home", blocked_by: ["t2"] },
      { id: "t2", title: "Buy a bag", status: "inbox", position: 2, tags: [] }
    ];
    const { server, dialog, store, closed } = await open({ id: "t1" }, { tasks });
    server.state.down = true;
    type(q(dialog, "#task-location"), "office");
    for (const notes of saves) {
      type(q(dialog, "#task-notes"), notes);
      button(dialog, "Mark ‘Pack’ done").click();
      await wait(10);
    }
    expect(store.pending).toBe(saves.length);
    server.state.down = false;
    server.state.refuse = status;
    await store.flush();
    expect(store.pending).toBe(0);
    server.state.refuse = false;
    type(q(dialog, "#task-notes"), last);
    submit(dialog);
    await closed;
    await store.flush();
    expect(server.state.tasks[0]).toMatchObject({ notes: last, location: "office" });
  });

  it.each(["on Saturday"])("renaming an existing task with a date in the title keeps its due date and offers the new one: %s", async (words) => {
    onTuesday();
    const tasks = [{ id: "t1", title: "Book the venue", status: "inbox", position: 1, tags: [], due_on: "2026-11-06" }];
    const { server, dialog, closed } = await open({ id: "t1" }, { tasks });
    const typed = `Book the venue ${words}`;
    type(q(dialog, "#task-title"), typed);
    await wait(350);
    expect(q(dialog, "#task-date").value).toBe("2026-11-06");
    const offer = q<HTMLElement>(dialog, ".te-read .offer");
    expect(offer.textContent).toContain("was Fri 6 Nov");
    expect(q(dialog, ".save-as").textContent).toBe("");

    // Use sets it, and its × puts the old date back.
    button(offer, "Use").click();
    expect(q(dialog, "#task-date").value).not.toBe("2026-11-06");
    expect(q(dialog, ".save-as").textContent).toBe("Saved as “Book the venue”");
    q<HTMLButtonElement>(dialog, ".te-read .chip:not(.offer) button").click();
    expect(q(dialog, "#task-date").value).toBe("2026-11-06");

    submit(dialog);
    expect(await closed).toBe(true);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ title: typed });
  });

  it("closes without asking after only subtask changes, which saved as they were made", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }
    ];
    const { server, dialog, closed } = await open({ id: "t1" }, { tasks });
    await wait(10);
    const socks = q(dialog, ".subtasks .subtask-title");
    socks.value = "Wool socks";
    socks.dispatchEvent(new Event("change", { bubbles: true }));
    const add = q(dialog, "#task-subtask");
    type(add, "Charger");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
    await wait(10);
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Charger", parent_id: "t1" });

    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    await wait(0);
    expect(document.querySelector(".confirm")).toBeNull();
    expect(await closed).toBeNull();
  });

  it("sets a repeat to count from completion", async () => {
    const tasks = [{ id: "t1", title: "Water the fig", status: "inbox", position: 1, tags: [], recurrence: "weekly" }];
    const { server, dialog } = await open({ id: "t1" }, { tasks });
    const box = [...dialog.querySelectorAll<HTMLLabelElement>("label.check")].find((l) => l.textContent === "Count from completion")!.querySelector("input")!;
    box.click();
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ repeat_from_completion: true });
  });

  it("saves a custom repeat as a rule and reopens it on Custom", async () => {
    const tasks = [{ id: "t1", title: "Pay rent", status: "inbox", position: 1, tags: [], due_on: "2026-12-14" }];
    const { server, dialog } = await open({ id: "t1" }, { tasks });
    button(dialog, "Repeat").click();
    type(q<HTMLSelectElement>(dialog, "#task-recurrence"), "custom");
    const every = q<HTMLInputElement>(dialog, "#task-repeat-interval");
    every.value = "3";
    every.dispatchEvent(new Event("change", { bubbles: true }));
    expect([...q<HTMLSelectElement>(dialog, "#task-repeat-ends").options].map((o) => o.value)).toEqual(["never", "until"]);
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ recurrence: "FREQ=WEEKLY;INTERVAL=3" });
  });

  it("counts a due date's reminder back from the workspace's work start", async () => {
    const tasks = [{ id: "t1", title: "Call", status: "planned", position: 1, tags: [], due_on: "2026-12-18" }];
    const { dialog } = await open({ id: "t1" }, { tasks, preferences: { work_start: "18:00" } });
    button(dialog, "Reminder").click();
    type(q<HTMLSelectElement>(dialog, "#task-reminder"), "0");
    expect(q<HTMLSelectElement>(dialog, "#task-reminder").selectedOptions[0].textContent).toBe("At 18:00 on Fri 18 Dec");
  });

  it("adds a reminder from the Add row and removes it again", async () => {
    const tasks = [{ id: "t1", title: "Call", status: "planned", position: 1, tags: [], scheduled_at: "2026-11-20T04:15:00.000Z" }];
    const { server, dialog } = await open({ id: "t1" }, { tasks, preferences: { timezone: "Australia/Sydney" } });
    button(dialog, "Reminder").click();
    type(q<HTMLSelectElement>(dialog, "#task-reminder"), "15");
    expect(q<HTMLSelectElement>(dialog, "#task-reminder").selectedOptions[0].textContent).toBe("At 15:00 on Fri 20 Nov, 15 min before");
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ reminder_minutes: 15 });
  });

  it("says which workflow or agent made the task, with a link to the workflow", async () => {
    const tasks = [
      { id: "t1", title: "Follow up", status: "inbox", position: 1, tags: [], created_by: "Workflow: Chase replies", created_by_kind: "workflow" },
      // Any token may take a workflow's name; only the kind marks a workflow.
      { id: "t2", title: "Draft", status: "inbox", position: 2, tags: [], created_by: "Workflow: Chase replies", created_by_kind: "client" }
    ];
    const { dialog } = await open({ id: "t1" }, { tasks, workflows: [{ id: "w9", name: "Chase replies" }] });
    await vi.waitFor(() => expect(q<HTMLAnchorElement>(dialog, ".te-made-by a").getAttribute("href")).toBe("#/workflows?workflow=w9"));
    expect(q(dialog, ".te-made-by").textContent).toBe("Made by the workflow Chase replies");
    submit(dialog);
    await wait(10);
    const other = await open({ id: "t2" }, { tasks });
    expect(q(other.dialog, ".te-made-by").textContent).toBe("Made by Workflow: Chase replies");
    submit(other.dialog);
    await wait(10);
  });

  it("shows and saves Scheduled on the workspace's clock, not the device's", async () => {
    // +05:45 all year, unlike any zone a test machine is likely set to.
    const tasks = [{ id: "t1", title: "Call", status: "planned", position: 1, tags: [], scheduled_at: "2026-11-20T04:15:00.000Z" }];
    const { server, dialog } = await open({ id: "t1" }, { tasks, preferences: { timezone: "Asia/Kathmandu" } });
    expect([q(dialog, "#task-scheduled-date").value, q(dialog, "#task-scheduled-time").value]).toEqual(["2026-11-20", "10:00"]);
    type(q(dialog, "#task-scheduled-time"), "11:30");
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ scheduled_at: "2026-11-20T05:45:00.000Z", time_id: "t1" });
  });

  it("schedules a task at 09:00 on a picked day and clears Scheduled and Due with their buttons", async () => {
    const tasks = [{ id: "t1", title: "Call", status: "planned", position: 1, tags: [], due_on: "2026-11-21" }];
    const { server, dialog } = await open({ id: "t1" }, { tasks, preferences: { timezone: "UTC" } });
    expect(dialog.querySelector("#task-scheduled-time")).toBeNull();
    type(q(dialog, "#task-scheduled-date"), "2026-11-20");
    expect(q(dialog, "#task-scheduled-time").value).toBe("09:00");
    button(dialog, "Clear due date").click();
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toEqual({ scheduled_at: "2026-11-20T09:00:00.000Z", due_on: null });
    server.state.requests.length = 0;

    const again = await open({ id: "t1" }, { tasks: server.state.tasks, preferences: { timezone: "UTC" } });
    button(again.dialog, "Clear scheduled date").click();
    expect(again.dialog.querySelector("#task-scheduled-time")).toBeNull();
    submit(again.dialog);
    await wait(10);
    expect(request(again.server, "PATCH", "/tasks/t1").body).toEqual({ scheduled_at: null, time_id: "t1" });
  });

  it("shows why a refused task was not saved, sends it again on Save, and discards it", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    server.state.refuse = true;
    const draft = await store.createTask({ title: "Pack everything" });
    const other = await store.createTask({ title: "Unwanted" });
    await store.flush();
    server.state.refuse = false;

    let closed = taskEditor(store, { id: draft.id });
    await wait(0);
    let dialog = document.querySelector<HTMLElement>(".task-editor")!;
    expect(q(dialog, ".draft-notice").textContent).toContain("Not saved: Title is too long. Save to try again.");
    type(q(dialog, "#task-title"), "Pack");
    submit(dialog);
    await closed;
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("Pack"));
    expect(store.draftError(draft.id)).toBeNull();

    closed = taskEditor(store, { id: other.id });
    await wait(0);
    dialog = document.querySelector<HTMLElement>(".task-editor")!;
    button(q(dialog, ".draft-notice"), "Discard").click();
    await closed;
    expect(store.tasks.has(other.id)).toBe(false);
    expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("Unwanted");
  });

  it("keeps a subtask the server refuses in the list, marked, and sends it once renamed", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }
    ];
    const { server, dialog, store, closed } = await open({ id: "t1" }, { tasks });
    await wait(10);
    const names = () => [...dialog.querySelectorAll<HTMLInputElement>(".subtasks .subtask-title")].map((n) => n.value);
    const marks = () => [...dialog.querySelectorAll<HTMLElement>(".subtasks .draft-error")].map((m) => [m.textContent, m.title]);
    server.state.refuse = true;
    const add = q(dialog, "#task-subtask");
    type(add, "Charger");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
    await store.flush();
    await wait(10);
    expect(names()).toEqual(["Socks", "Charger"]);
    expect(marks()).toEqual([["Not saved", "Title is too long"]]);

    server.state.refuse = false;
    const charger = dialog.querySelectorAll<HTMLInputElement>(".subtasks .subtask-title")[1];
    charger.value = "Phone charger";
    charger.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string; parent_id?: string }) => t.parent_id === "t1" && t.id !== "t2")?.title).toBe("Phone charger"));
    await wait(10);
    expect(marks()).toEqual([]);
    submit(dialog);
    await closed;
  });

  // An extension that reads or changes a subtask puts it among the tasks.
  it("offers no subtasks in a subtask's editor, and still shows those it has", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" },
      { id: "t3", title: "Hat", status: "inbox", position: 3, tags: [], parent_id: "t1" },
      { id: "t4", title: "Bobble", status: "inbox", position: 4, tags: [], parent_id: "t3" }
    ];
    const { server, store, dialog, closed } = await open({ id: "t1" }, { tasks });
    submit(dialog);
    await closed;
    for (const t of tasks.slice(1, 3)) store.tasks.set(t.id, { ...t } as Task);
    const editor = async (id: string) => {
      const done = taskEditor(store, { id });
      await wait(10);
      const el = document.querySelector<HTMLElement>(".task-editor")!;
      const seen = [!!button(el, "Subtasks"), !!el.querySelector("#task-subtask"), el.querySelector(".subtask-note")?.textContent, [...el.querySelectorAll<HTMLInputElement>(".subtask-title")].map((n) => n.value)];
      submit(el);
      await done;
      return seen;
    };
    expect(await editor("t2")).toEqual([false, false, undefined, []]);
    expect(await editor("t3")).toEqual([false, false, undefined, ["Bobble"]]);
    store.subtasks.clear();
    server.state.down = true;
    expect(await editor("t2")).toEqual([false, false, undefined, []]);
  });

  it("shows the subtasks last loaded while the server is unreachable, and says so when there are none on this device", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" },
      { id: "t3", title: "Book", status: "inbox", position: 3, tags: [] }
    ];
    const first = await open({ id: "t1" }, { tasks });
    await wait(10);
    const names = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLInputElement>(".subtasks .subtask-title")].map((n) => n.value);
    expect(names(first.dialog)).toEqual(["Socks"]);
    submit(first.dialog);
    await first.closed;

    // A second launch from the stored copy, with the server down. The first
    // page closes before it, as a relaunch does.
    await first.store.saveNow(true);
    first.server.state.down = true;
    const store = new Store(first.store.storage, { fetch: first.server.fetch });
    store.restore();
    const closed = taskEditor(store, { id: "t1" });
    await wait(10);
    const offline = document.querySelector<HTMLElement>(".task-editor")!;
    expect(names(offline)).toEqual(["Socks"]);
    expect(offline.querySelector(".subtask-note")).toBeNull();
    submit(offline);
    await closed;

    taskEditor(store, { id: "t3" });
    await wait(10);
    expect(document.querySelector(".task-editor .subtask-note")?.textContent).toBe("This task's subtasks show once the server can be reached.");
  });

  it("closes an open suggestion list on Escape before the sheet, keeping what was typed", async () => {
    const tasks = [{ id: "t9", title: "Socks", status: "inbox", position: 1, tags: [] }];
    const { dialog, closed } = await open({}, { tasks });
    const escape = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    type(q(dialog, "#task-title"), "Pack");

    button(dialog, "Links").click();
    q(dialog, "#task-record_refs").focus();
    type(q(dialog, "#task-record_refs"), "Soc");
    await vi.waitFor(() => expect(dialog.querySelector("#task-record_refs-list")).not.toBeNull());
    escape();
    await wait(0);
    expect(dialog.querySelector("#task-record_refs-list")).toBeNull();

    button(dialog, "Tags").click();
    type(q(dialog, "#task-tags"), "trip");
    expect(dialog.querySelector("#task-tags-list")).not.toBeNull();
    escape();
    await wait(0);
    expect(dialog.querySelector("#task-tags-list")).toBeNull();
    expect(document.querySelector(".task-editor")).not.toBeNull();
    expect(q(dialog, "#task-title").value).toBe("Pack");

    // What was typed is not dropped without asking.
    escape();
    await wait(0);
    expect(document.querySelector(".confirm")!.textContent).toContain("Discard changes?");
    expect(document.querySelector(".task-editor")).not.toBeNull();
    await discard();
    expect(await closed).toBeNull();
  });

  it("deletes without asking and offers Undo, which brings back the same task", async () => {
    const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] }];
    const { dialog, store, closed } = await open({ id: "t1" }, { tasks });
    const more = q<HTMLButtonElement>(dialog, "[aria-label='More actions']");
    more.focus();
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(10);
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Delete")!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(await closed).toBe(true);
    expect(document.querySelector(".confirm")).toBeNull();
    expect(store.tasks.has("t1")).toBe(false);
    expect(document.getElementById("note")!.textContent).toContain("Deleted Pack");

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(store.tasks.get("t1")?.title).toBe("Pack"));
  });

  it("converts to an event from the menu and opens it; Undo closes the event's sheet, whose Save then writes nothing, and brings back the task", async () => {
    const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"], due_on: "2026-11-05" }];
    const { dialog, store, server, closed } = await open({ id: "t1" }, { tasks });
    await pickMenu(q<HTMLButtonElement>(dialog, "[aria-label='More actions']"), ["Convert to", "Event"]);
    expect(await closed).toBe(true);
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".event-editor") ?? Promise.reject(new Error("no event sheet")));
    expect(q(sheet, "#event-title").value).toBe("Pack");
    expect(store.tasks.has("t1")).toBe(false);
    expect(document.getElementById("note")!.textContent).toContain("Converted to event");

    type(q(sheet, "#event-title"), "Pack bags");
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(store.tasks.get("t1")?.title).toBe("Pack"));
    await vi.waitFor(() => expect(document.querySelector(".event-editor")).toBeNull());
    submit(sheet);
    await wait(10);
    await store.flush();
    expect(request(server, "POST", "/calendar_events").body).toMatchObject({ title: "Pack", all_day: true, tags: ["trip"] });
    const writes = server.state.requests.filter((r: Request) => ["PATCH", "DELETE"].includes(r.method)).map((r: Request) => `${r.method} ${r.path}`);
    expect(writes).toEqual([expect.stringMatching(/^DELETE \/calendar_events\//)]);
    store.stop();
  });

  it("keeps the event of a conversion that was edited since, and doesn't bring back the task", async () => {
    const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], due_on: "2026-11-05" }];
    const { dialog, store, server, closed } = await open({ id: "t1" }, { tasks });
    await pickMenu(q<HTMLButtonElement>(dialog, "[aria-label='More actions']"), ["Convert to", "Event"]);
    await closed;
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".event-editor") ?? Promise.reject(new Error("no event sheet")));
    const undo = document.querySelector<HTMLButtonElement>("#note button")!;
    type(q(sheet, "#event-title"), "Pack bags");
    submit(sheet);
    await vi.waitFor(() => expect(document.querySelector(".event-editor")).toBeNull());
    await store.flush();
    undo.click();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("undo would lose that edit"));
    await store.flush();
    expect(store.tasks.has("t1")).toBe(false);
    expect(server.state.events.map((e: { title: string }) => e.title)).toContain("Pack bags");
    store.stop();
  });

  it("suggests lengths from done tasks and sets one only when tapped", async () => {
    await wasmReady;
    const done = (id: string, title: string, estimated: number, actual: number) =>
      ({ id, title, status: "done", tags: [], completed_at: "2026-11-01T10:00:00Z", duration_minutes: estimated, estimated_minutes: estimated, actual_minutes: actual });
    const tasks = [
      ...["d1", "d2", "d3", "d4", "d5"].map((id) => done(id, "Weekly review", 60, 120)),
      { id: "t1", title: "Weekly review", status: "planned", duration_minutes: 60, estimated_minutes: 60, tags: [] }
    ];
    const { store, dialog } = await open({ id: "t1" }, { tasks });
    const duration = q<HTMLSelectElement>(dialog, "#task-duration_minutes");
    expect(duration.value).toBe("60");
    button(dialog, "Use 2 h").click();
    await wait(0);
    expect(duration.value).toBe("120");

    type(duration, "");
    await wait(0);
    const chip = dialog.querySelector<HTMLButtonElement>(".te-suggest .chip")!;
    expect(duration.value).toBe("");
    chip.click();
    await wait(0);
    expect(duration.value).toBe("120");
    store.stop();
  });
});

describe("task editor assignee", () => {
  const members = [
    { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" },
    { id: "m2", role: "member", user_id: "u2", name: "Ben", email_address: "ben@example.com", you: false, created_at: "2026-11-02T10:00:00Z" }
  ];
  const pick = async (name: string) => {
    const trigger = q<HTMLButtonElement>(document.body, "#task-assignee");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await wait(0);
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) => el.textContent === name)!;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await wait(0);
  };

  it("in a shared workspace starts a new task as the member's own and saves the member picked, or Anyone as null", async () => {
    const { server, dialog, closed } = await open({}, { members });
    expect(q(dialog, "#task-assignee").textContent).toBe("Ada (you)");
    type(q(dialog, "#task-title"), "Fix the gate");
    await pick("Ben");
    submit(dialog);
    await closed;
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Fix the gate", assignee_id: "u2" });

    const again = await open({ id: "t9" }, { members, tasks: [{ id: "t9", title: "Fix the gate", status: "inbox", tags: [], assignee_id: "u2" }] });
    await wait(10);
    expect(q(again.dialog, "#task-assignee").textContent).toBe("Ben");
    await pick("Anyone");
    submit(again.dialog);
    await again.closed;
    expect(again.server.state.requests.find((r: Request) => r.method === "PATCH")!.body).toMatchObject({ assignee_id: null });
  });

  it("keeps the sheet open and gives nothing to an outside agent when the edit saved before it is refused", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Weed", status: "inbox", tags: [], notes: "" }] });
    const given: string[] = [];
    const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), {
      fetch: (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/channels/orchestrator")) return answer({ agent: null, agents: [{ user_id: "u1", client: "Codex", name: "Codex", member: "Ada" }] });
        if (path.endsWith("/channels/claims")) return answer([]);
        if (path.includes("/channels/given/")) { given.push(path); return answer({ state: "given" }); }
        return server.fetch(url, init);
      }
    } as ConstructorParameters<typeof Store>[1]);
    await store.refresh();
    const closed = taskEditor(store, { id: "t1" });
    await wait(10);
    const dialog = document.querySelector<HTMLElement>(".task-editor")!;
    type(q(dialog, "#task-notes"), "Behind the shed");
    await pick("Codex");
    server.state.refuse = true;
    submit(dialog);
    await wait(20);
    expect(given).toEqual([]);
    expect(q(dialog, "#task-notes").value).toBe("Behind the shed");
    expect(dialog.isConnected).toBe(true);

    server.state.refuse = false;
    submit(dialog);
    await closed;
    expect(server.state.tasks[0]).toMatchObject({ notes: "Behind the shed" });
    expect(given).toHaveLength(1);
    store.stop();
  });

  it("in a workspace of one has no Assignee field and sends none", async () => {
    const { server, dialog, closed } = await open({});
    expect(dialog.querySelector("#task-assignee")).toBeNull();
    type(q(dialog, "#task-title"), "Fix the gate");
    submit(dialog);
    await closed;
    expect(request(server, "POST", "/tasks").body).not.toHaveProperty("assignee_id");
  });
});

// Opens the menu under `trigger` and picks each label in turn, opening
// submenus on the way.
async function pickMenu(trigger: HTMLElement, path: string[]) {
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  for (const [i, label] of path.entries()) {
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === label) ?? Promise.reject(new Error(`no ${label}`)));
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: i < path.length - 1 ? "ArrowRight" : "Enter", bubbles: true }));
  }
}

describe("event editor", () => {
  it("creates the event when opened over a time range, as a drag on the calendar does", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const closed = eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:30:00Z"), zone: "UTC" });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>(".event-editor")!;
    type(q(dialog, "#event-title"), "Dentist");
    submit(dialog);

    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(request(server, "POST", "/calendar_events")).toBeDefined());
    expect(request(server, "POST", "/calendar_events").body).toMatchObject({ title: "Dentist", starts_at: "2026-11-20T10:00:00.000Z", ends_at: "2026-11-20T11:30:00.000Z" });
  });

  it("saves only tags and linked records for an event from a connected calendar", async () => {
    const event = { id: "e1", title: "Standup", starts_at: "2026-11-20T10:00:00.000Z", ends_at: "2026-11-20T10:15:00.000Z", timezone: "UTC", all_day: false, source: "google", location: "Room 1", description: "Daily", tags: [], record_refs: [] };
    const server = fakeServer({ events: [event] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const loaded = (await store.calendar("2026-11-20", "2026-11-20")).days[0].events.find((e) => e.id === "e1")!;
    const closed = eventEditor(store, { event: loaded, zone: "UTC" });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>(".event-editor")!;

    for (const id of ["#event-title", "#event-start-date", "#event-start-time", "#event-end-time", "#event-location", "#event-description"]) expect(q(dialog, id).matches(":disabled")).toBe(true);
    // An empty field that belongs to the connected calendar cannot be added here.
    expect([...dialog.querySelectorAll(".te-add button")].map((b) => b.textContent)).toEqual(["Reminder", "Tags", "Links", "Meeting notes"]);
    button(dialog, "Tags").click();
    expect(q(dialog, "#event-tags").matches(":disabled")).toBe(false);
    expect(await itemNames(".event-editor")).not.toContain("Delete");
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    type(q(dialog, "#event-title"), "Renamed");
    type(q(dialog, "#event-tags"), "work,");
    submit(dialog);
    expect(await closed).toBe(true);
    await vi.waitFor(() => expect(request(server, "PATCH", "/calendar_events/e1")).toBeDefined());
    expect(request(server, "PATCH", "/calendar_events/e1").body).toEqual({ tags: ["work"], record_refs: [] });
  });

  it("starts focus from the sheet for the minutes left in the day at 23:54, as the Now row does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 23, 54));
    try {
      const { server, store, dialog } = await open({ id: "t1" }, { tasks: [{ id: "t1", title: "Write the report", status: "planned", duration_minutes: 30, tags: [] }] });
      button(dialog, "Focus").click();
      await vi.waitFor(() => expect(store.runningFocus).not.toBeNull());
      await store.flush();
      expect(server.state.focusSessions[0].planned_minutes).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("focus when a sheet opens", () => {
  const event = { id: "e1", title: "Standup", starts_at: "2026-11-20T10:00:00.000Z", ends_at: "2026-11-20T10:15:00.000Z", timezone: "UTC", all_day: false, tags: [], record_refs: [] };
  const task = { id: "t1", title: "Book ferry", status: "inbox", position: 1, tags: [] };
  const sheets = [
    ["a new task", ".task-editor", "New task", "#task-title", (store: Store) => taskEditor(store, {})],
    ["an existing task", ".task-editor", "Task: Book ferry", null, (store: Store) => taskEditor(store, { id: "t1" })],
    ["a new event", ".event-editor", "New event", "#event-title", (store: Store) => eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" })],
    ["an existing event", ".event-editor", "Event: Standup", null, async (store: Store) => eventEditor(store, { event: (await store.calendar("2026-11-20", "2026-11-20")).days[0].events[0]!, zone: "UTC" })]
  ] as const;
  it.each(["coarse"].flatMap((pointer) => sheets.map((sheet) => [pointer, ...sheet] as const)))("with a %s pointer, %s focuses its title when it is new and else the sheet, named after it", async (pointer, _, sheet, name, field, openSheet) => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === `(pointer: ${pointer})`, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const server = fakeServer({ events: [event], tasks: [task] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    try {
      void openSheet(store);
      const dialog = await vi.waitFor(() => document.querySelector<HTMLElement>(`${sheet}[role=dialog]`) ?? Promise.reject(new Error("no sheet")));
      expect(document.activeElement).toBe(field ? q(dialog, field) : dialog);
      expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)!.textContent).toBe(name);
    } finally {
      window.matchMedia = matchMedia;
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
      await vi.waitFor(() => expect(document.querySelector(sheet)).toBeNull());
    }
  });
});

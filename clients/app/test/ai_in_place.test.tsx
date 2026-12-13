// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { isoDate } from "../src/format";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
// jsdom has no layout; the calendar measures its columns with one.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;
const content = () => document.querySelector<HTMLElement>(".content")!;

const task = (id: string, args: Record<string, unknown>) => ({ id, tool: "tasks_create", summary: `Add task “${args.title}”`, arguments: args });

// Opens the app on `route`, asks the AI something, and waits for the run
// that proposes `actions`.
async function ask(route: string, actions: any[], options: { fail?: Record<string, string>; server?: Record<string, unknown>; blocks?: unknown[] } = {}) {
  location.hash = `#/${route}`;
  const server = fakeServer(options.server);
  const ai = fakeAi(server, actions, { fail: options.fail, blocks: options.blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  await wait();
  fireEvent.keyDown(document, { key: "j", ctrlKey: true });
  await wait();
  const input = document.querySelector<HTMLTextAreaElement>(".ai-bar textarea")!;
  fireEvent.input(input, { target: { value: "do it" } });
  fireEvent.keyDown(input, { key: "Enter" });
  // A loaded machine can take longer than one poll to finish the run.
  await waitFor(() => expect(store.ai.busy).toBe(false), { timeout: 3000 });
  await wait(400);
  return { server, store, ai, applied: () => ai.requests.filter((r) => r.path.endsWith("/apply")).map((r) => r.path.split("/")[3]) };
}

// These cover the docked bar; the other layouts are in ai_layouts.test.tsx.
beforeEach(() => localStorage.setItem("aquamarine.ai_layout", "docked"));
afterEach(() => {
  cleanup();
  localStorage.removeItem("aquamarine.ai_layout");
  document.getElementById("note")?.remove();
  location.hash = "";
});

describe("AI changes in place", () => {
  it("shows a proposed task in the inbox after the bar is hidden, adds it on Add task and takes it back on Undo", async () => {
    const { server, store } = await ask("inbox", [task("a1", { title: "Call the dentist" })]);

    fireEvent.keyDown(document.querySelector(".ai-bar textarea")!, { key: "Escape" });
    await wait();
    expect(document.querySelector(".ai-bar")).toBeNull();
    expect(button(document, "1 pending")).toBeTruthy();
    const pending = content().querySelector<HTMLElement>(".task.ai-pending")!;
    expect(pending.textContent).toContain("Call the dentist");
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk"]);

    fireEvent.click(button(pending, "Add task"));
    await wait(60);
    expect(content().querySelector(".ai-pending")).toBeNull();
    expect(content().querySelector('[data-ref="task:t-a1"]')!.textContent).toContain("Call the dentist");
    expect(document.querySelector(".ai-pill")).toBeNull();

    fireEvent.click(button(content().querySelector('[data-ref="task:t-a1"]')!, "Undo"));
    await wait(60);
    expect(content().querySelector('[data-ref="task:t-a1"]')).toBeNull();
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk"]);
    store.stop();
  });

  it("marks a proposed rename on the task's row, and Dismiss leaves the task as it was", async () => {
    const { server, store, ai } = await ask("inbox", [{ id: "a1", tool: "tasks_update", summary: "Rename task “Buy milk”", arguments: { id: "t1", title: "Oat milk" } }]);

    // The list draws the card again when the proposal goes.
    const row = () => content().querySelector<HTMLElement>('[data-ref="task:t1"]')!;
    expect(row().querySelector(".ai-change del")!.textContent).toBe("Buy milk");
    expect(row().querySelector(".ai-change ins")!.textContent).toBe("Oat milk");

    fireEvent.click(button(row(), "Dismiss"));
    await wait(60);
    expect(ai.requests.at(-1)!.path).toBe("/ai/actions/a1/reject");
    expect(row().querySelector(".ai-change")).toBeNull();
    expect(row().querySelector(".vtitle")!.textContent).toBe("Buy milk");
    expect(server.state.tasks[0].title).toBe("Buy milk");
    store.stop();
  });

  it("shows a proposed note edit as a diff without saving it, then replaces the body on Accept all", async () => {
    const pages = [{ id: "p1", title: "Shopping", body: "Buy eggs today", icon: null, updated_at: "2026-11-01T10:00:00Z" }];
    const { server, store } = await ask("page/p1", [{ id: "a1", tool: "notes_update", summary: "Edit note “Shopping”", arguments: { id: "p1", body: "Buy milk today" } }], { server: { pages } });

    const diff = content().querySelector<HTMLElement>(".ai-diff")!;
    expect(diff.querySelector("del")!.textContent).toBe("eggs");
    expect(diff.querySelector("ins")!.textContent).toBe("milk");
    expect(content().querySelector(".ai-proposal-bar .label")!.textContent).toBe("Edit note “Shopping”");
    await wait(900);
    expect(server.state.requests.some((r: any) => r.method === "PATCH" && r.path === "/pages/p1")).toBe(false);

    fireEvent.click(button(content(), "Accept all"));
    await wait(60);
    expect(server.state.pages[0].body).toBe("Buy milk today");
    expect(content().querySelector(".ai-diff")).toBeNull();
    expect(content().textContent).toContain("Buy milk today");
    expect(content().querySelector(".ai-proposal-bar.applied")!.textContent).toContain("Edited");

    // The server refuses Undo after a later edit, so the bar goes.
    void store.updatePage("p1", { body: "Buy milk today and bread" });
    await wait(60);
    expect(content().querySelector(".ai-proposal-bar.applied")).toBeNull();
    store.stop();
  });

  it("draws a proposed event dashed on the calendar and adds it on accept", async () => {
    const day = isoDate(new Date());
    // Local times: the fake server files events by the date they start with.
    const event = { title: "Dentist", starts_at: `${day}T10:00:00`, ends_at: `${day}T11:00:00` };
    const { server, store, ai } = await ask("calendar", [{ id: "a1", tool: "events_create", summary: "Add event “Dentist”", arguments: event }], { server: { today: day } });
    // With no workspace zone, the calendar shows the device's, and the run reads times in it.
    const sent = ai.requests.find((r) => r.path === "/ai/runs" && r.method === "POST")!;
    expect(sent.body.context.timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);

    const block = content().querySelector<HTMLElement>(`.col[data-date="${day}"] .block.ai-pending`)!;
    expect(block.textContent).toContain("Dentist");
    fireEvent.click(button(block, "Add event"));
    await wait(150);
    expect(server.state.events.map((e: any) => e.title)).toEqual(["Dentist"]);
    expect(content().querySelector(".block.ai-pending")).toBeNull();
    expect(content().querySelector('[data-ref="event:e-a1"]')!.textContent).toContain("Dentist");
    store.stop();
  });

  it("draws a proposed move dashed at the new time and strikes the event where it is now", async () => {
    const day = isoDate(new Date());
    // Local times: the fake server files events by the date they start with.
    const at = (h: number) => `${day}T${String(h).padStart(2, "0")}:00:00`;
    const lab = { id: "e1", title: "Lab", starts_at: at(9), ends_at: at(10), all_day: false, tags: [] };
    const move = { id: "a1", tool: "events_update", summary: "Change event “Lab”", arguments: { id: "e1", starts_at: at(14) } };
    const { store } = await ask("calendar", [move], { server: { today: day, events: [lab] } });
    const column = content().querySelector<HTMLElement>(`.col[data-date="${day}"]`)!;
    expect(column.querySelector('[data-ref="event:e1"]')!.classList.contains("ai-struck")).toBe(true);
    const moved = column.querySelector<HTMLElement>(".block.ai-pending")!;
    expect(moved.textContent).toContain("Lab");
    expect(moved.querySelector(".t")!.textContent).toBe(store.clock(at(14)));
    store.stop();
  });

  it("answers with record lists, a card of proposals with an editable title, and next-step buttons", async () => {
    const blocks = [
      { type: "text", text: "Nothing next week yet." },
      { type: "records", title: "Next week · Nov 23–29", empty: "Nothing scheduled", items: [] },
      { type: "records", title: "Review", empty: null, items: [{ kind: "note", id: "p1", title: "Old title", when: null, all_day: false, status: null }] },
      { type: "proposals" },
      { type: "actions", items: [{ label: "Plan next week", prompt: "Plan my next week" }] },
      { type: "chart", text: "A chart this app can't draw" }
    ];
    const { server, store, ai } = await ask("today", [task("a1", { title: "Pay rent" }), task("a2", { title: "Call landlord" })], { blocks });
    const bar = document.querySelector<HTMLElement>(".ai-bar")!;
    expect([...bar.querySelectorAll(".ai-reply")].map((r) => r.textContent!.trim())).toEqual(["Nothing next week yet.", "A chart this app can't draw"]);
    expect(bar.querySelector(".ai-records-empty")!.textContent).toBe("Nothing scheduled");
    expect(bar.querySelector(".ai-records.chips .ai-ref")!.textContent).toBe("Home");

    const card = bar.querySelector<HTMLElement>(".ai-group")!;
    expect(card.querySelector(".ai-group-head .label")!.textContent).toBe("Add 2 tasks");
    fireEvent.change(card.querySelector<HTMLInputElement>('.ai-item input[aria-label="Title"]')!, { target: { value: "Pay rent by Friday" } });
    fireEvent.click(button(card, "Add all"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pay rent by Friday", "Call landlord"]);
    expect(card.querySelector(".ai-applied")!.textContent).toContain("2 added");

    const input = bar.querySelector<HTMLTextAreaElement>("textarea")!;
    fireEvent.input(input, { target: { value: "half-typed" } });
    fireEvent.click(button(bar, "Plan next week"));
    await wait();
    expect(ai.requests.filter((r: any) => r.path === "/ai/runs").at(-1)!.body).toEqual({ prompt: "Plan my next week", conversation_id: "r1", context: { screen: "today" } });
    expect(input.value).toBe("half-typed");
    store.stop();
  });

  it("accepts all of a list's proposed tasks, says which one failed and why, and retries it", async () => {
    const actions = [task("a1", { title: "Pack bags" }), task("a2", { title: "Book taxi" }), task("a3", { title: "Water plants" })];
    const fail: Record<string, string> = { a2: "Title is too long" };
    const { server, store } = await ask("inbox", actions, { fail });

    expect(content().querySelector(".ai-proposal-bar .label")!.textContent).toBe("Add 3 tasks");
    // The inbox list shows them, so the bar folds them to one line.
    expect(document.querySelector(".ai-bar .ai-group-head .toggle")!.textContent).toBe("Add 3 tasks· shown in Lists");
    expect(document.querySelector(".ai-bar .ai-items")).toBeNull();
    fireEvent.click(button(content(), "Accept all"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pack bags", "Water plants"]);
    const status = content().querySelector<HTMLElement>(".ai-bulk")!;
    expect(status.textContent).toBe("2 added, 1 failed: Title is too longTry again");
    expect([...content().querySelectorAll(".task.ai-pending")].map((r) => r.querySelector(".title")!.textContent)).toEqual(["Book taxi"]);

    delete fail.a2;
    fireEvent.click(button(status, "Try again"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pack bags", "Water plants", "Book taxi"]);
    expect(content().querySelector(".ai-pending-group")).toBeNull();
    store.stop();
  });

  it("keeps one change of a note edit and dismisses the other", async () => {
    const pages = [{ id: "p1", title: "Packing", body: "Passport\nCharger\nSocks\n", icon: null, updated_at: "2026-11-01T10:00:00Z" }];
    const edit = { id: "a1", tool: "notes_update", summary: "Edit note “Packing”", arguments: { id: "p1", body: "Passport\nPhone charger\nSocks\nSun cream\n" } };
    const { server, store } = await ask("page/p1", [edit], { server: { pages } });

    const [charger, sun] = content().querySelectorAll<HTMLElement>(".ai-diff .ai-hunk");
    fireEvent.click(button(sun, "Dismiss this change"));
    fireEvent.click(button(charger, "Keep this change"));
    await wait(100);
    expect(server.state.pages[0].body).toBe("Passport\nPhone charger\nSocks\n");
    expect(content().querySelector(".ai-diff")).toBeNull();
    store.stop();
  });

  it("shows proposals still waiting from before the app started", async () => {
    location.hash = "#/inbox";
    const server = fakeServer();
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [task("a1", { title: "Call the dentist" })], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait(60);
    expect(content().querySelector(".task.ai-pending")!.textContent).toContain("Call the dentist");
    fireEvent.click(button(content().querySelector(".task.ai-pending")!, "Add task"));
    await wait(60);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Call the dentist"]);
    store.stop();
  });

  it("says why a workflow's change waits for a decision, until it is decided", async () => {
    location.hash = "#/inbox";
    const server = fakeServer();
    server.me.user.ai_enabled = true;
    const reason = "Waits for you because this run read encrypted notes and tasks are not encrypted.";
    const ai = fakeAi(server, [{ ...task("a1", { title: "Call the dentist" }), wait_reason: reason }], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait(60);
    const row = () => content().querySelector<HTMLElement>(".task.ai-pending");
    expect(row()!.querySelector(".wait-reason")!.textContent).toBe(reason);
    fireEvent.click(button(row()!, "Add task"));
    await wait(60);
    expect(content().textContent).not.toContain(reason);
    store.stop();
  });
});

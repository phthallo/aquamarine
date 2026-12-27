// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import type { AiAction } from "../src/types";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { isoDate } from "../src/format";
import { TaskMetaLine } from "../src/views/task_meta_line";
import { cssFiles, declarations, repoRoot } from "./css_rules";
import { clearUndo, undoNote } from "../src/notify";
import { preload } from "./preload";
import { narrowWindow } from "./screen_media";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages"));
// Asked from the composer, which is the AI on a narrow window.
beforeEach(narrowWindow);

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
async function ask(route: string, actions: any[], options: { fail?: Record<string, string>; server?: Record<string, unknown>; blocks?: unknown[]; prompt?: string; wrap?: (real: typeof fetch) => typeof fetch } = {}) {
  location.hash = `#/${route}`;
  const server = fakeServer(options.server);
  // Proposed just now unless it says otherwise, so that no event of today
  // ended while it waited, whatever time the suite runs at.
  const created_at = new Date().toISOString();
  const ai = fakeAi(server, actions.map((a) => ({ created_at, ...a })), { fail: options.fail, blocks: options.blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: options.wrap?.(ai.fetch) ?? ai.fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  await wait();
  fireEvent.keyDown(document, { key: "j", ctrlKey: true });
  const input = await waitFor(() => askBox() ?? Promise.reject(new Error("no composer in ask mode")));
  fireEvent.input(input, { target: { value: options.prompt ?? "do it" } });
  fireEvent.keyDown(input, { key: "Enter" });
  // A loaded machine can take longer than one poll to finish the run.
  await waitFor(() => expect(store.ai.busy).toBe(false), { timeout: 3000 });
  await wait(400);
  return { server, store, ai, applied: () => ai.requests.filter((r) => r.path.endsWith("/apply")).map((r) => r.path.split("/")[3]) };
}

// Ctrl+J focuses the composer with its words read as a question.
const askBox = () => [...document.querySelectorAll<HTMLTextAreaElement>(".today-tray textarea")].find((t) => t.placeholder.startsWith("Ask"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.getElementById("note")?.remove();
  location.hash = "";
});

describe("AI changes in place", () => {
  // jsdom lays nothing out, so this reads the rules that let the browser break the line.
  it("breaks a long detail line of a suggested task inside its card, and a long tag inside a task's row", async () => {
    const rules = cssFiles(join(repoRoot, "clients/app/src/styles")).flatMap((file) => declarations(readFileSync(file, "utf8")));
    const set = (el: Element, name: string) => rules.filter(({ selector, declaration }) => declaration.startsWith(`${name}:`) && !selector.includes("@") && el.matches(selector)).at(-1)?.declaration.slice(name.length + 1).trim();
    const long = "collect-the-costumes-from-the-community-hall";
    const { store } = await ask("inbox", [task("a1", { title: "Call the dentist", location: `${long} ${long}`, tags: [long] })]);
    const { container } = render(() => <TaskMetaLine parts={[{ kind: "tag", tag: long }]} />);
    const details = [...content().querySelectorAll(".task.ai-pending .meta")];
    expect(details.map((el) => el.textContent).join()).toContain(long);
    for (const el of [...details, container.querySelector(".tag-link")!]) {
      expect([el.className, set(el, "white-space") ?? "normal", set(el, "overflow-wrap")]).toEqual([el.className, "normal", "anywhere"]);
    }
    store.stop();
  });

  it("puts a proposed task in its Matrix box, and the answer shows the task itself where the box hides it", async () => {
    // jsdom has no layout: the row is left of the answer, and `hidden` stands for a box too small for cards.
    let hidden = false, left = 0;
    const proto = HTMLElement.prototype as HTMLElement & { checkVisibility?: () => boolean };
    proto.checkVisibility = function (this: HTMLElement) { return !(hidden && this.matches(".vcards *")); };
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.matches(".ai-group") ? new DOMRect(500, 300, 200, 40) : this.matches(".ai-pending") ? new DOMRect(left, 100, 200, 40) : new DOMRect();
    });
    const { store } = await ask("tasks/matrix", [task("a1", { title: "Call the dentist", priority: 2, due_on: "2026-11-03" })]);
    try {
      const pending = content().querySelector<HTMLElement>(".vcol .ai-pending")!;
      expect(pending.closest(".vcol")!.querySelector("h2")!.textContent).toContain("Urgent and important");
      expect(content().querySelectorAll(".ai-pending")).toHaveLength(1);
      expect(button(pending, "Add task")).toBeDefined();
      expect(button(pending, "Dismiss")).toBeDefined();
      const link = () => document.querySelector(".ai-answer .ai-to-rows")?.textContent;
      await vi.waitFor(() => expect(link()).toBe("Show 1 task"));
      left = 500;
      fireEvent.scroll(document);
      await vi.waitFor(() => expect(link()).toBe("1 task above"));
      hidden = true;
      fireEvent.scroll(document);
      await vi.waitFor(() => expect(link()).toBeUndefined());
      expect(document.querySelector<HTMLTextAreaElement>(".ai-answer .ai-item textarea")!.value).toBe("Call the dentist");
    } finally {
      Reflect.deleteProperty(proto, "checkVisibility");
      rect.mockRestore();
      store.stop();
    }
  });

  it("leaves the changes that have a row on the screen to their rows, and keeps the buttons of the others in the answer", async () => {
    const event = { id: "a3", tool: "events_create", summary: "Add event “Glaze test”", arguments: { title: "Glaze test", starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T11:00:00Z" } };
    const note = { id: "a4", tool: "notes_create", summary: "Create note “Run of show”", arguments: { title: "Run of show" } };
    const { store } = await ask("inbox", [task("a1", { title: "Call the dentist" }), task("a2", { title: "Post the letter" }), event, note]);
    const answer = () => document.querySelector<HTMLElement>(".ai-answer")!;
    const listed = () => [...answer().querySelectorAll<HTMLElement>("li[data-ai-action]")].map((li) => li.dataset.aiAction);
    const links = () => [...answer().querySelectorAll(".ai-to-rows")].map((b) => b.textContent);
    await vi.waitFor(() => expect(links()).toEqual(["2 tasks below"]));
    expect(listed()).toEqual(["a3", "a4"]);
    expect(content().querySelectorAll(".ai-pending-group .accept")).toHaveLength(3);
    expect(button(answer(), "Dismiss all")).toBeTruthy();

    // A key press goes along to the row's buttons.
    const link = answer().querySelector<HTMLElement>(".ai-to-rows")!;
    fireEvent.click(link, { detail: 0 });
    expect(document.activeElement!.closest(".ai-pending")!.textContent).toContain("Call the dentist");

    // With their rows gone, the answer has all the buttons again.
    location.hash = "#/settings";
    await vi.waitFor(() => expect(listed()).toEqual(["a1", "a2", "a3", "a4"]));
    expect(links()).toEqual([]);
    location.hash = "#/inbox";
    await vi.waitFor(() => expect(listed()).toEqual(["a3", "a4"]));
    fireEvent.click(button(answer(), "Add 2"));
    const waiting = () => store.ai.proposals.map((a) => a.id).sort();
    await vi.waitFor(() => expect(waiting()).toEqual(["a1", "a2"]));
    store.stop();
  });

  it("shows the buttons of a suggested task and event without hover", async () => {
    const rules = cssFiles(join(repoRoot, "clients/app/src/styles")).flatMap((file) => declarations(readFileSync(file, "utf8")));
    const hidden = (el: Element) => rules.filter(({ selector, declaration }) => /^opacity:\s*0$/.test(declaration) && !selector.includes("@") && el.matches(selector)).map((r) => r.selector);
    const day = isoDate(new Date());
    for (const [route, action, at] of [
      ["inbox", task("a1", { title: "Call the dentist" }), ".task.ai-pending"],
      ["calendar", { id: "a1", tool: "events_create", summary: "Add event “Swim”", arguments: { title: "Swim", starts_at: `${day}T10:00:00`, ends_at: `${day}T11:00:00` } }, ".col .ai-pending"]
    ] as const) {
      const { store } = await ask(route, [action], { server: { today: day } });
      const buttons = await waitFor(() => content().querySelector(`${at} .ai-decide`) ?? Promise.reject(new Error("no buttons")));
      expect(hidden(buttons)).toEqual([]);
      store.stop();
      cleanup();
    }
  });

  describe("on the calendar", () => {
    const today = isoDate(new Date()), before = new Date(Date.now() - 1000).toISOString();
    const event = (id: string, title: string, day: string, more: object = {}, args: object = {}) => ({ id, tool: "events_create", summary: `Add event “${title}”`, arguments: { title, starts_at: `${day}T10:00:00`, ends_at: `${day}T11:00:00`, ...args }, ...more });
    const answer = () => document.querySelector<HTMLElement>(".ai-answer")!;
    const listed = () => [...answer().querySelectorAll<HTMLElement>("li[data-ai-action]")].map((li) => li.dataset.aiAction);
    const links = () => [...answer().querySelectorAll(".ai-to-rows")].map((b) => b.textContent);
    const barRows = () => [...content().querySelectorAll(".calendar-proposals li .summary")].map((el) => el.textContent);
    const bigBar = () => content().querySelector(".calendar-proposals .ai-proposal-bar > .ai-decide");
    const server = { today, preferences: { timezone: "UTC" } };
    const closeAnswer = async () => { fireEvent.keyDown(document.querySelector(".today-tray textarea")!, { key: "Escape" }); await wait(); };
    afterEach(() => { delete (Element.prototype as any).checkVisibility; });

    it("leaves an earlier change on a day not shown to the answer", async () => {
      const far = isoDate(new Date(Date.now() + 40 * 864e5));
      const { store } = await ask("calendar", [event("a1", "Far away", far, { run_id: "old", created_at: before }), event("a2", "Dentist", today)], { server });
      await waitFor(() => expect(listed()).toEqual(["a1"]));
      expect(button(answer(), "Add event")).toBeTruthy();
      expect(links()).toEqual(["1 event below"]);
      // The other is decided on its block, not on the bar as well.
      expect(content().querySelectorAll(".col .ai-pending .accept")).toHaveLength(1);
      expect(bigBar()).toBeNull();
      expect(content().querySelector(".calendar-proposals .label")!.textContent!.trim()).toBe("1 more from earlier");
      store.stop();
    });

    it("leaves the changes in a closed list to the answer, and gives them a row on the bar without it", async () => {
      const whole = (n: number) => event(`a${n}`, `Whole ${n}`, today, { run_id: "old", created_at: before }, { all_day: true, starts_at: `${today}T00:00:00Z`, ends_at: `${today}T00:00:00Z` });
      const { store } = await ask("calendar", [...[1, 2, 3, 4, 5].map(whole), event("a6", "Newer", today)], { server });
      await waitFor(() => expect(content().querySelectorAll(".allday .ai-pending")).toHaveLength(3));
      await waitFor(() => expect(listed()).toEqual(["a4", "a5"]));
      expect(links()).toEqual(["4 events below"]);
      expect(barRows()).toEqual([]);

      await closeAnswer();
      await waitFor(() => expect(barRows().map((t) => t!.slice(0, 19))).toEqual(["Add event “Whole 4”", "Add event “Whole 5”"]));
      expect(content().querySelectorAll(".calendar-proposals li .accept")).toHaveLength(2);
      store.stop();
    });

    it("counts no block that is too small for its buttons", async () => {
      (Element.prototype as any).checkVisibility = function (this: Element) { return !this.matches(".col .ai-decide"); };
      const { store } = await ask("calendar", [event("a1", "Dentist", today)], { server });
      await waitFor(() => expect(listed()).toEqual(["a1"]));
      expect(links()).toEqual([]);
      await closeAnswer();
      await waitFor(() => expect(barRows()).toHaveLength(1));
      expect(content().querySelector(".calendar-proposals li .accept")).toBeTruthy();

      // Opened from its block, it is decided there.
      fireEvent.click(content().querySelector(".col .ai-pending .open")!);
      await waitFor(() => expect(barRows()).toEqual([]));
      expect(document.querySelector(".proposed-event .accept")).toBeTruthy();
      store.stop();
    });
  });

  it("links once to the rows of one answer in the boxes of a board", async () => {
    const { store } = await ask("tasks", [task("a1", { title: "Call the dentist", priority: 3 }), task("a2", { title: "Post the letter" })], { server: { preferences: { task_view: "matrix" } } });
    const links = () => [...document.querySelectorAll(".ai-answer .ai-to-rows")].map((b) => b.textContent);
    await waitFor(() => expect(links()).toEqual(["2 tasks below"]));
    expect(content().querySelectorAll(".vcards .ai-pending .accept")).toHaveLength(2);
    store.stop();
  });

  it("shows a proposed task in the inbox after the answer is closed, adds it on Add task and takes it back on Undo", async () => {
    const { server, store } = await ask("inbox", [task("a1", { title: "Call the dentist" })]);

    fireEvent.keyDown(document.querySelector(".today-tray textarea")!, { key: "Escape" });
    await wait();
    expect(document.querySelector(".ai-answer")).toBeNull();
    // The waiting change is counted on Today's Needs you, not in the header row.
    expect(document.querySelector(".app-head .ai-proposal-bar")).toBeNull();
    const pending = content().querySelector<HTMLElement>(".task.ai-pending")!;
    expect(pending.textContent).toContain("Call the dentist");
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk"]);

    fireEvent.click(button(pending, "Add task"));
    await wait(60);
    expect(content().querySelector(".ai-pending")).toBeNull();
    expect(content().querySelector('[data-ref="task:t-a1"]')!.textContent).toContain("Call the dentist");

    fireEvent.click(button(content().querySelector('[data-ref="task:t-a1"]')!, "Undo"));
    await wait(60);
    expect(content().querySelector('[data-ref="task:t-a1"]')).toBeNull();
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk"]);
    store.stop();
  });

  const ctrlZ = (on: Element = document.body) => fireEvent.keyDown(on, { key: "z", ctrlKey: true });
  const titles = (server: { state: { tasks: { title: string }[] } }) => server.state.tasks.map((t) => t.title);
  const said = () => document.getElementById("note")?.textContent;

  it("takes an accepted change back with Ctrl+Z while its accept still loads, not the change before it", async () => {
    clearUndo();
    const { server, store } = await ask("inbox", [task("a1", { title: "Call the dentist" })]);
    const older = vi.fn();
    undoNote("Older change", older);
    let loaded = () => {};
    server.state.hold = new Promise<void>((done) => { loaded = done; });

    fireEvent.click(button(content().querySelector(".task.ai-pending")!, "Add task"));
    await waitFor(() => expect(titles(server)).toEqual(["Buy milk", "Call the dentist"]));
    ctrlZ();
    await wait(60);
    expect(older).not.toHaveBeenCalled();
    server.state.hold = null;
    loaded();
    await waitFor(() => expect(titles(server)).toEqual(["Buy milk"]));
    await waitFor(() => expect(said()).toContain("Undone: Add task “Call the dentist”"));
    expect(older).not.toHaveBeenCalled();
    store.stop();
  });

  it("takes an accepted set back with Ctrl+Z in the answer, and keeps it on the list when that fails offline", async () => {
    clearUndo();
    const { server, store } = await ask("settings", [task("a1", { title: "Call the dentist" }), task("a2", { title: "Post the letter" })]);
    const older = vi.fn();
    undoNote("Older change", older);
    const set = document.querySelector<HTMLElement>(".ai-answer .ai-group")!;
    fireEvent.click(button(set, "Add 2"), { detail: 1 });
    await waitFor(() => expect(button(set, "Undo all")).toBeTruthy());

    const offline = vi.spyOn(store.api, "decideAiActions").mockRejectedValueOnce(new TypeError("fetch failed"));
    ctrlZ(button(set, "Undo all"));
    await waitFor(() => expect(offline).toHaveBeenCalledOnce());
    await wait(60);
    expect(titles(server)).toEqual(["Buy milk", "Call the dentist", "Post the letter"]);

    ctrlZ(button(set, "Undo all"));
    await waitFor(() => expect(titles(server)).toEqual(["Buy milk"]));
    await waitFor(() => expect(said()).toContain("Undone: 2 tasks"));
    expect(older).not.toHaveBeenCalled();
    store.stop();
  });

  it.each(["with its own Undo", "on another device"])("leaves a change undone %s off the Ctrl+Z list, which goes on to the one before", async (where) => {
    clearUndo();
    const { store } = await ask("inbox", [task("a1", { title: "Call the dentist" })]);
    const older = vi.fn();
    undoNote("Older change", older);
    const added = () => content().querySelector<HTMLElement>('[data-ref="task:t-a1"]');
    fireEvent.click(button(content().querySelector(".task.ai-pending")!, "Add task"));
    await waitFor(() => expect(added()).not.toBeNull());
    await wait(60);
    if (where === "with its own Undo") {
      fireEvent.click(button(added()!, "Undo"));
      await waitFor(() => expect(added()).toBeNull());
      await wait(60);
    } else store.ai.set(await store.api.undoAiAction("a1"));

    ctrlZ();
    await waitFor(() => expect(older).toHaveBeenCalledOnce());
    await waitFor(() => expect(said()).toContain("Undone: Older change"));
    store.stop();
  });

  it("marks a proposed rename and a daily note by its day on the task's row, and Dismiss leaves the task as it was", async () => {
    const day = { id: "p-day", kind: "page", title: "2024-12-18", body: "", tags: [], links: [], updated_at: "2024-12-18T00:00:00Z" };
    const { server, store, ai } = await ask("inbox", [{ id: "a1", tool: "tasks_update", summary: "Rename task “Buy milk”", arguments: { id: "t1", title: "Oat milk", page_id: "p-day" } }], { server: { pages: [day] } });

    // The list draws the card again when the proposal goes.
    const row = () => content().querySelector<HTMLElement>('[data-ref="task:t1"]')!;
    expect(row().querySelector(".ai-change del")!.textContent).toBe("Buy milk");
    expect([...row().querySelectorAll(".ai-change ins")].map((ins) => ins.textContent)).toEqual(["Oat milk", "18 Dec 2024"]);

    fireEvent.click(button(row(), "Dismiss"));
    await wait(60);
    expect(ai.requests.at(-1)!.path).toBe("/ai/actions/a1/reject");
    expect(row().querySelector(".ai-change")).toBeNull();
    expect(row().querySelector(".vtitle")!.textContent).toBe("Buy milk");
    expect(server.state.tasks[0].title).toBe("Buy milk");
    store.stop();
  });

  it("names a proposed change's fields and values in the app's words", async () => {
    const tasks = [
      { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [], assignee_id: "u1", reminder_minutes: 0, blocked_by: [] },
      { id: "t2", title: "Find the list", status: "inbox", position: 2, tags: [] }
    ];
    const members = [{ id: "m1", role: "owner", user_id: "u1", name: "Ada", you: true }, { id: "m2", role: "member", user_id: "u2", name: "Ben" }];
    // The fake server's today is 3 November 2026.
    const snooze = new Date(2026, 10, 4, 9);
    const { store } = await ask("inbox", [
      { id: "a1", tool: "tasks_update", summary: "Change task “Buy milk”", arguments: { id: "t1", assignee: "u2", blocked_by: ["t2"], reminder_minutes: 1440, snoozed_until: snooze.toISOString() } },
      { id: "a2", tool: "tasks_update", summary: "Change task “Find the list”", arguments: { id: "t2", assignee: "me" } }
    ], { server: { tasks, members } });
    const fields = (id: string) => [...content().querySelectorAll(`[data-ref="task:${id}"] .ai-field`)].map((f) => f.textContent!.trim());
    expect(fields("t1")).toEqual(["Assignee Ada → Ben", "Blocked by none → Find the list", "Reminder At the time → 1 day before", "Snooze none → tomorrow 09:00"]);
    expect(fields("t2")).toEqual(["Assignee none → Ada"]);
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
    expect(content().querySelector(".ai-proposal-bar.applied")!.textContent).toContain("Edited by the assistant");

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

  it("says a proposed event's time has passed on its row in the answer, and leaves its buttons in their places", async () => {
    const event = { title: "Dentist", starts_at: "2026-11-02T10:00:00Z", ends_at: "2026-11-02T11:00:00Z" };
    const { store } = await ask("inbox", [{ id: "a1", tool: "events_create", created_at: "2026-11-01T10:00:00Z", summary: "Add event “Dentist”", arguments: event }]);
    const row = document.querySelector<HTMLElement>(".ai-item[data-ai-action='a1']")!;
    expect(row.querySelector(".wait-reason")!.textContent).toBe("This time has passed.");
    expect([...row.querySelectorAll(".ai-decide button")].map((b) => b.textContent)).toEqual(["Add event", "Dismiss"]);
    store.stop();
  });

  it("decides one of two proposed events from a press on it, and a sync leaves its popover open", async () => {
    const day = isoDate(new Date());
    const event = (id: string, title: string, hour: string) => ({ id, tool: "events_create", summary: `Add event “${title}”`, arguments: { title, starts_at: `${day}T${hour}:00:00`, ends_at: `${day}T${hour}:15:00` } });
    const { store, ai, applied } = await ask("calendar", [event("a1", "Dentist", "10"), event("a2", "Stand-up", "14")], { server: { today: day, preferences: { timezone: "UTC" } } });
    const blocks = () => [...content().querySelectorAll<HTMLElement>(`.col[data-date="${day}"] .block.ai-pending`)];
    const popover = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Dentist']");

    fireEvent.click(button(blocks()[0], "Proposed: Dentist, 10:00"));
    await waitFor(() => expect(popover()).not.toBeNull());
    await store.refresh();
    await wait(150);
    expect(popover()).not.toBeNull();

    fireEvent.click(button(popover()!, "Dismiss"));
    await waitFor(() => expect(blocks().map((b) => b.querySelector(".n")!.textContent)).toEqual(["Stand-up"]));
    expect(ai.requests.at(-1)!.path).toBe("/ai/actions/a1/reject");
    expect(applied()).toEqual([]);
    expect(popover()).toBeNull();
    store.stop();
  });

  it("says in the popover of a proposed event that its time has passed, and opens it with the focus on Dismiss", async () => {
    // Midnight to 00:01 today, over at any minute the suite is likely to run.
    // The day is the workspace's, in UTC, which can be behind the machine's.
    const day = new Date().toISOString().slice(0, 10);
    const event = { title: "Dentist", starts_at: `${day}T00:00:00`, ends_at: `${day}T00:01:00` };
    const { store } = await ask("calendar", [{ id: "a1", tool: "events_create", created_at: "2026-11-01T10:00:00Z", summary: "Add event “Dentist”", arguments: event }], { server: { today: day, preferences: { timezone: "UTC" } } });
    fireEvent.click(await waitFor(() => button(content(), "Proposed: Dentist, 00:00. This time has passed.") ?? Promise.reject(new Error("no block"))));
    const popover = await waitFor(() => document.querySelector<HTMLElement>("[role=dialog][aria-label='Dentist']") ?? Promise.reject(new Error("no popover")));
    expect(popover.textContent).toContain("This time has passed.");
    await waitFor(() => expect(document.activeElement).toBe(button(popover, "Dismiss")));
    store.stop();
  });

  // Whatever zone the device is in, at least one of these is far from it.
  it.each(["Pacific/Auckland", "America/Los_Angeles"])("draws a proposed event and a move at their times on the workspace's clock, in %s", async (timezone) => {
    const day = "2026-11-17";
    // 17 November in both zones.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T09:30:00Z`) });
    const { store } = await ask("calendar", [
      { id: "a1", tool: "events_create", summary: "Add event “Drinks”", arguments: { title: "Drinks", starts_at: `${day}T23:15`, ends_at: `${day}T23:45` } },
      { id: "a2", tool: "events_update", summary: "Change event “Dentist”", arguments: { id: "e1", starts_at: `${day}T00:30`, ends_at: `${day}T01:00` } }
    ], {
      server: {
        today: day, preferences: { timezone, time_format: "24h" },
        events: [{ id: "e1", title: "Dentist", tags: [], all_day: false, starts_at: `${day}T20:00:00Z`, ends_at: `${day}T20:30:00Z` }]
      }
    });
    const blocks = () => [...content().querySelectorAll<HTMLElement>(`.col[data-date="${day}"] .block.ai-pending`)];
    await waitFor(() => expect(blocks()).toHaveLength(2));
    expect(button(content(), "Proposed: Drinks, 23:15")).toBeTruthy();
    expect(button(content(), "Proposed: Dentist, 00:30")).toBeTruthy();
    const bar = content().querySelector<HTMLElement>(".ai-proposal-bar")!;
    fireEvent.click(bar.querySelector(".label")!);
    expect([...bar.querySelectorAll("li")].map((li) => li.textContent)).toEqual([expect.stringContaining("today, 23:15–23:45"), expect.stringContaining("today, 00:30–01:00")]);
    store.stop();
  });

  it("draws an event moved by its start alone, and names it, with the length that it keeps", async () => {
    const day = "2026-11-17";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${day}T09:30:00Z`) });
    const event = (id: string, title: string) => ({ id, title, tags: [], all_day: false, timezone: "UTC", starts_at: `${day}T15:00:00Z`, ends_at: `${day}T16:00:00Z` });
    const { store } = await ask("calendar", [
      { id: "a1", tool: "events_update", summary: "Change event “Dentist”", arguments: { id: "e1", starts_at: `${day}T15:30:00Z` } },
      { id: "a2", tool: "events_update", summary: "Change event “Visit”", arguments: { id: "e2", starts_at: "2026-11-18", all_day: true } }
    ], { server: { today: day, preferences: { timezone: "UTC", time_format: "24h" }, events: [event("e1", "Dentist"), event("e2", "Visit")] } });
    const bar = await waitFor(() => content().querySelector<HTMLElement>(".ai-proposal-bar .label") ?? Promise.reject(new Error("no bar")));
    fireEvent.click(bar);
    const lines = () => [...content().querySelectorAll(".ai-proposal-bar li")].map((li) => li.textContent);
    await waitFor(() => expect(lines()).toEqual([expect.stringContaining("today, 15:30–16:30"), expect.stringMatching(/tomorrow(?!, | –)/)]));
    store.stop();
  });

  it.each(["inbox", "calendar", "today"])("still shows %s with proposed changes whose arguments are gone", async (route) => {
    const { store } = await ask(route, [
      { id: "a1", tool: "tasks_create", summary: "Add task “Call the dentist”", arguments: null },
      { id: "a2", tool: "events_create", summary: "Create event “Fair”", arguments: null },
      { id: "a3", tool: "events_update", summary: "Change event “Fair”", arguments: null }
    ]);
    if (route === "inbox") expect(content().querySelector(".task.ai-pending")!.textContent).toContain("Untitled");
    expect(content().querySelector(route === "calendar" ? ".week" : route === "today" ? ".today-timeline" : ".task")).not.toBeNull();
    expect(store.ai.proposals.map((a) => a.arguments)).toEqual([{}, {}, {}]);
    store.stop();
  });

  it("draws a proposed repeating event on each day it falls on, and decides it as one change", async () => {
    // Monday to Sunday of one week, whatever day the suite runs on.
    const week = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"];
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${week[1]}T09:30:00Z`) });
    const event = { title: "Revision", starts_at: `${week[1]}T10:00:00`, ends_at: `${week[1]}T11:00:00`, recurrence: "FREQ=DAILY;COUNT=5", excluded_dates: [week[3]] };
    const { store, applied } = await ask("calendar", [{ id: "a1", tool: "events_create", summary: "Add event “Revision”", arguments: event }], { server: { today: week[1], preferences: { timezone: "UTC" } } });
    const blocks = () => [...content().querySelectorAll<HTMLElement>(".col .block.ai-pending")];
    const days = () => blocks().map((b) => b.closest<HTMLElement>(".col")!.dataset.date);
    await waitFor(() => expect(days()).toEqual([week[1], week[2], week[4], week[5]]));

    fireEvent.click(button(blocks()[1], "Proposed: Revision, 10:00"));
    await waitFor(() => expect(document.querySelectorAll("[role=dialog][aria-label='Revision']")).toHaveLength(1));
    fireEvent.click(button(document.querySelector("[role=dialog][aria-label='Revision']")!, "Add event"));
    await waitFor(() => expect(blocks()).toEqual([]));
    expect(applied()).toEqual(["a1"]);
    store.stop();
  });

  it.each(["inbox", "calendar"])("shows a moved date of a repeating event as one change, beside %s", async (route) => {
    const [monday, tuesday] = ["2026-11-16", "2026-11-17"];
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${monday}T08:30:00Z`) });
    const swap = (day: string) => ({ id: "s1", title: "Toy library swap", tags: [], all_day: false, starts_at: `${day}T10:00:00Z`, ends_at: `${day}T11:00:00Z`, recurrence: "FREQ=DAILY", excluded_dates: [] });
    const { store } = await ask(route, [{
      id: "a2", tool: "events_create", summary: "Create event “Toy library swap” at Tue 17 Nov 14:00",
      arguments: { title: "Toy library swap", starts_at: `${tuesday}T14:00:00Z`, ends_at: `${tuesday}T15:00:00Z`, series_id: "s1", original_date: monday },
      moves: { id: "a1", series: "s1", on: monday, from: monday, to: tuesday, title: "Toy library swap", at: ["14:00", "15:00"] }
    }], { server: { today: monday, preferences: { timezone: "UTC" }, events: [swap(monday)] } });
    const title = "Move “Toy library swap” from today to Tue 17 Nov, 14:00–15:00";
    const block = () => content().querySelector<HTMLElement>(`.col[data-date="${tuesday}"] .block.ai-pending`)!;
    if (route === "calendar") {
      expect([...content().querySelectorAll<HTMLElement>(".ai-struck")].map((b) => b.closest<HTMLElement>(".col")!.dataset.date)).toEqual([monday]);
      fireEvent.click(button(block(), "Proposed: Toy library swap, 14:00"));
      await waitFor(() => expect(document.querySelector(".proposed-event .n")!.textContent).toBe(title));
    } else {
      expect([...document.querySelectorAll(".ai-item .name, .ai-item .detail")].map((n) => n.textContent)).toEqual([title, "tomorrow, 14:00–15:00"]);
    }

    // The skip can come first, while the run goes on.
    const { moves, ...skip } = store.ai.actions.get("a2")!;
    store.ai.set({ ...skip, id: "a1" });
    store.ai.set({ ...skip, moves: moves! });
    expect(store.ai.proposals.map((a) => a.id)).toEqual(["a2"]);

    fireEvent.click(button(document.querySelector(route === "calendar" ? ".proposed-event" : ".ai-item")!, "Move event"));
    await waitFor(() => expect(store.ai.proposals).toEqual([]));
    expect(store.ai.latest({ id: "a2" } as AiAction).status).toBe("applied");
    store.stop();
  });

  it("draws a repeating event proposed in another timezone on the days it falls on there", async () => {
    // 09:00 on Tuesdays in Sydney is 22:00 on Mondays in UTC.
    const monday = "2026-11-16";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${monday}T09:30:00Z`) });
    const event = { title: "Swim", starts_at: "2026-11-17T09:00", ends_at: "2026-11-17T10:00", recurrence: "FREQ=WEEKLY;BYDAY=TU", timezone: "Australia/Sydney" };
    const { store } = await ask("calendar", [{ id: "a1", tool: "events_create", summary: "Add event “Swim”", arguments: event }], { server: { today: monday, preferences: { timezone: "UTC" } } });
    const blocks = () => [...content().querySelectorAll<HTMLElement>(".col .block.ai-pending")];
    await waitFor(() => expect(blocks().map((b) => b.closest<HTMLElement>(".col")!.dataset.date)).toEqual([monday]));
    expect(button(blocks()[0], "Proposed: Swim, 22:00")).toBeTruthy();
    store.stop();
  });

  it("draws a change to or from an all-day event on the days it is on in its own timezone", async () => {
    const monday = "2026-11-16", tuesday = "2026-11-17", timezone = "Australia/Sydney";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${monday}T09:30:00Z`) });
    const events = [
      { id: "e1", title: "Visit", tags: [], all_day: false, timezone, starts_at: `${monday}T02:00:00Z`, ends_at: `${monday}T03:00:00Z` },
      { id: "e2", title: "Trip", tags: [], all_day: true, timezone, starts_at: "2026-11-16T13:00:00Z", ends_at: "2026-11-17T13:00:00Z" }
    ];
    const { store } = await ask("calendar", [
      { id: "a1", tool: "events_update", summary: "Change event “Visit”", arguments: { id: "e1", all_day: true, starts_at: tuesday, ends_at: "2026-11-18" } },
      { id: "a2", tool: "events_update", summary: "Change event “Trip”", arguments: { id: "e2", all_day: false, starts_at: `${tuesday}T09:00:00Z`, ends_at: `${tuesday}T10:00:00Z` } }
    ], { server: { today: monday, preferences: { timezone: "UTC" }, events } });
    const drawn = (cells: string) => [...content().querySelectorAll<HTMLElement>(cells)].flatMap((cell, day) => [...cell.querySelectorAll<HTMLElement>(".ai-pending")].map((el) => [day, el.title]));
    // Monday is the first day shown.
    await waitFor(() => expect([drawn(".allday"), drawn(".col")]).toEqual([[[1, "Proposed: Visit"]], [[1, "Proposed: Trip, 09:00"]]]));
    store.stop();
  });

  it("adds only the newest answer's events from the calendar's bar, and names the earlier ones", async () => {
    const day = isoDate(new Date());
    const event = (id: string, title: string, hour: string, run_id: string, created_at: string, recurrence?: string) => ({ id, run_id, created_at, tool: "events_create", summary: `Add event “${title}”`, arguments: { title, starts_at: `${day}T${hour}:00:00`, ends_at: `${day}T${hour}:15:00`, recurrence } });
    // Proposed just now, so that no event ended while it waited, whatever
    // time the suite runs at.
    const now = Date.now(), earlier = new Date(now - 1000).toISOString(), newest = new Date(now).toISOString();
    const { server, store } = await ask("calendar", [
      event("a1", "Dentist", "10", "old", earlier),
      event("a2", "Reading", "12", "new", newest, "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4"),
      event("a3", "Stand-up", "14", "new", newest)
    ], { server: { today: day, preferences: { timezone: "UTC" } } });
    const bar = () => content().querySelector<HTMLElement>(".ai-proposal-bar")!;
    expect(bar().querySelector(".label")!.textContent).toBe("Add 2 events 1 more from earlier");
    fireEvent.click(bar().querySelector(".label")!);
    expect([...bar().querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "Add event “Reading” today, 12:00–12:15, every 2 weeks on Mon, Wed, 4 times",
      "Add event “Stand-up” today, 14:00–14:15",
      "From earlier",
      "Add event “Dentist” today, 10:00–10:15"
    ]);

    fireEvent.click(button(bar(), "Add 2"));
    await waitFor(() => expect(server.state.events.map((e: any) => e.title).sort()).toEqual(["Reading", "Stand-up"]));
    await waitFor(() => expect([...content().querySelectorAll(".block.ai-pending .n")].map((n) => n.textContent)).toEqual(["Dentist"]));
    store.stop();
  });

  it("leaves an event whose time has passed, and one that uses it, out of the calendar bar's Add, which says so", async () => {
    const day = isoDate(new Date());
    const event = (id: string, title: string, on: string, more: object = {}) => ({ id, run_id: "new", created_at: "2026-11-01T10:00:00Z", tool: "events_create", summary: `Add event “${title}”`, arguments: { title, starts_at: `${on}T10:00:00Z`, ends_at: `${on}T11:00:00Z` }, ...more });
    // The follow-up uses the event through a task, which the calendar's bar doesn't list.
    const { server, store } = await ask("calendar", [
      event("a1", "Dentist", "2026-11-02"), event("a2", "Reading", "2099-11-02"),
      { ...task("a3", { title: "Book follow-up" }), run_id: "new", depends_on: ["a1"] },
      event("a4", "Dentist follow-up", "2099-11-03", { depends_on: ["a3"] })
    ], { server: { today: day } });
    const bar = content().querySelector<HTMLElement>(".ai-proposal-bar")!;
    const notice = () => bar.querySelector(":scope > .wait-reason")?.textContent;
    const decide = () => [...bar.querySelectorAll(":scope > .ai-decide > button")].map((b) => b.textContent);
    expect(notice()).toBe("Leaves out Dentist (passed) and Dentist follow-up.");
    fireEvent.click(bar.querySelector(".label")!);
    expect([...bar.querySelectorAll("li")].map((li) => li.querySelector(".wait-reason")?.textContent)).toEqual(["This time has passed.", "Uses Dentist", undefined]);
    // The rows of the open list say it.
    expect(notice()).toBeUndefined();
    fireEvent.click(bar.querySelector(".label")!);
    fireEvent.click(button(bar, "Add 1"));
    await waitFor(() => expect(server.state.events.map((e: any) => e.title)).toEqual(["Reading"]));
    await waitFor(() => expect(store.ai.proposals.map((a) => a.id)).toEqual(["a1", "a3", "a4"]));
    // One of the two left is still to come, so the buttons stay as they were,
    // and the follow-up can only be added with the passed event it uses.
    expect(notice()).toBe("Dentist has passed.");
    expect(decide()).toEqual(["Add 2", "Dismiss all"]);
    expect(bar.querySelector(":scope > .ai-decide")!.hasAttribute("data-passed")).toBe(false);
    store.stop();
  });

  it("offers a passed event that failed as it was, not in Try again", async () => {
    const event = (id: string, title: string) => ({ id, run_id: "new", created_at: "2026-11-01T10:00:00Z", tool: "events_create", summary: `Add event “${title}”`, arguments: { title, starts_at: "2026-11-02T10:00:00Z", ends_at: "2026-11-02T11:00:00Z" } });
    const { store } = await ask("calendar", [event("a1", "Dentist"), event("a2", "Reading")], { server: { today: isoDate(new Date()) }, fail: { a2: "calendar is full" } });
    const bar = content().querySelector<HTMLElement>(".ai-proposal-bar")!;
    fireEvent.click(button(bar, "Add 2"));
    await waitFor(() => expect(bar.querySelector(".ai-bulk")?.textContent).toContain("1 failed: calendar is full"));
    expect(button(bar, "Try again")).toBeUndefined();
    expect([button(bar, "Add"), button(bar, "Dismiss")].every(Boolean)).toBe(true);
    store.stop();
  });

  it("answers with record lists, a card of proposals with an editable title, and next-step buttons", async () => {
    const blocks = [
      { type: "text", text: "Nothing next week yet." },
      { type: "records", title: "Next week · Nov 23–29", empty: "Nothing scheduled", items: [] },
      { type: "records", title: "Ana's record", empty: null, items: [] },
      { type: "records", title: "Review", empty: null, items: [{ kind: "note", id: "p1", title: "Old title", when: null, all_day: false, status: null }] },
      { type: "proposals" },
      { type: "actions", items: [{ label: "Plan next week", prompt: "Plan my next week" }] },
      { type: "chart", text: "A chart this app can't draw" }
    ];
    // On a screen that doesn't list the tasks, so the answer shows the change set itself.
    const { server, store, ai } = await ask("settings", [task("a1", { title: "Pay rent" }), task("a2", { title: "Call landlord" })], { blocks });
    const bar = document.querySelector<HTMLElement>(".ai-answer")!;
    expect([...bar.querySelectorAll(".ai-reply")].map((r) => r.textContent)).toEqual([expect.stringContaining("Nothing next week yet."), expect.stringContaining("A chart this app can't draw")]);
    // A list with no rows and no line of its own is left out, title included.
    expect([...bar.querySelectorAll(".ai-records-title")].map((t) => t.textContent)).toEqual(["Next week · Nov 23–29", "Review"]);
    expect([...bar.querySelectorAll(".ai-records-empty")].map((e) => e.textContent)).toEqual(["Nothing scheduled"]);
    expect(bar.querySelector(".ai-records.chips .ai-ref")!.textContent).toBe("Home");

    const card = bar.querySelector<HTMLElement>(".ai-group")!;
    expect(card.querySelector(".uc-label")!.textContent).toBe("Add 2 tasks");
    fireEvent.change(card.querySelector<HTMLTextAreaElement>('.ai-item [aria-label="Title"]')!, { target: { value: "Pay rent by Friday" } });
    fireEvent.click(button(card, "Add 2"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pay rent by Friday", "Call landlord"]);
    expect(card.querySelector(".uc-label")!.textContent).toBe("2 tasks added");
    expect(card.querySelector(".uc-done")).toBeNull();
    expect(button(card, "Undo all")).toBeTruthy();
    expect([...card.querySelectorAll(".ai-item .state")].map((s) => s.textContent)).not.toContain("Added");

    // The composer under the answer keeps a half-typed message when a next step is clicked.
    const input = document.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    fireEvent.input(input, { target: { value: "half-typed" } });
    fireEvent.click(button(bar, "Plan next week"));
    await wait();
    expect(ai.requests.filter((r: any) => r.path === "/ai/runs").at(-1)!.body).toEqual({ prompt: "Plan my next week", conversation_id: "r1", context: { screen: "settings" } });
    expect(input.value).toBe("half-typed");
    store.stop();
  });

  it("says under each name in the answer's card when it is and what it changes", async () => {
    const utcDay = (later = 0) => new Date(Date.now() + later).toISOString().slice(0, 10);
    const tomorrow = (time: string) => `${utcDay(86_400_000)}T${time}:00Z`;
    const { store } = await ask("settings", [
      { id: "a1", tool: "events_create", summary: "Add event “Committee”", arguments: { title: "Committee", starts_at: tomorrow("10:00"), ends_at: tomorrow("11:00") } },
      { id: "a2", tool: "tasks_update", summary: "Change task “Buy milk”", arguments: { id: "t1", priority: 3, blocked_by: ["new:a3"] } },
      task("a3", { title: "Find the list", priority: 2 })
    ], { server: { today: utcDay(), preferences: { timezone: "UTC", time_format: "24h" } } });
    const answer = document.querySelector<HTMLElement>(".ai-answer")!;
    expect([...answer.querySelectorAll(".ai-item")].map((row) => [...row.querySelectorAll(".detail")].map((line) => line.textContent))).toEqual([
      ["tomorrow, 10:00–11:00"],
      [expect.stringMatching(/High priority$/), expect.stringMatching(/^Blocked by .*Find the list$/)],
      ["Medium priority"]
    ]);
    store.stop();
  });

  it.each([
    ["every monday summarise my week", { kind: "schedule", days: "MO" }, "Summarise my week"],
    ["every friday afternoon, list my overdue tasks in my daily note", { days: "FR", run_at: "14:00" }, "List my overdue tasks in my daily note"],
    ["every friday arvo, list my overdue tasks in my daily note", { days: "FR", run_at: "14:00" }, "List my overdue tasks in my daily note"],
    ["friday afternoons, list my overdue tasks in my daily note", { days: "FR", run_at: "14:00" }, "List my overdue tasks in my daily note"],
    ["each weekday morning, list my tasks", { days: "weekdays", run_at: "08:00" }, "List my tasks"],
    ["every evening, list my tasks", { days: "daily", run_at: "18:00" }, "List my tasks"],
    ["every friday at 4pm, list my tasks", { days: "FR", run_at: "16:00" }, "List my tasks"],
    ["every friday, plan my saturday afternoon", { days: "FR", run_at: null }, "Plan my saturday afternoon"],
    ["can you keep an eye on my garden notes", undefined, "Can you keep an eye on my garden notes"]
  ])("opens a new workflow filled from the request %j, instead of sending the button's message", async (prompt, start, instructions) => {
    const { store, ai } = await ask("settings", [], { prompt, blocks: [{ type: "actions", items: [{ label: "Open Workflows", prompt: "Open Workflows", open: "workflows" }] }] });
    const asked = () => ai.requests.filter((r) => r.method === "POST" && r.path === "/ai/runs").length;
    expect(asked()).toBe(1);
    fireEvent.click(button(document.querySelector<HTMLElement>(".ai-answer")!, "Open Workflows"));
    const [screen, query] = location.hash.split("?");
    expect(screen).toBe("#/workflows");
    const draft = JSON.parse(new URLSearchParams(query).get("draft")!);
    expect(draft.instructions).toBe(instructions);
    if (start) expect(draft.start).toMatchObject(start);
    else expect(draft.start).toBeUndefined();
    await wait();
    expect(asked()).toBe(1);
    store.stop();
  });

  it("accepts only a set's ticked changes, and unticking a change unticks the ones that use it", async () => {
    const actions = [task("a1", { title: "Pack bags" }), task("a2", { title: "Book taxi" }), { ...task("a3", { title: "Tip driver" }), depends_on: ["a2"] }];
    const { server, store, ai } = await ask("settings", actions);
    const card = document.querySelector<HTMLElement>(".ai-answer .ai-group")!;
    const tick = (title: string) => card.querySelector<HTMLInputElement>(`input[aria-label="Include Add task “${title}”"]`)!;

    fireEvent.click(tick("Book taxi"));
    expect(tick("Tip driver").checked).toBe(false);
    fireEvent.click(tick("Tip driver"));
    expect(tick("Book taxi").checked).toBe(true);
    fireEvent.click(tick("Book taxi"));
    fireEvent.click(button(card, "Add 1"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pack bags"]);
    expect(ai.requests.find((r: any) => r.path === "/ai/actions/batch")!.body).toEqual({ ids: ["a1"], decision: "accept", together: true });
    store.stop();
  });

  it("opens the notes of a suggested task under the line that only mentions them", async () => {
    const { store } = await ask("settings", [task("a1", { title: "Call the dentist", notes: "Ask about Friday" }), task("a2", { title: "Book taxi" })]);
    const [item, other] = document.querySelectorAll<HTMLElement>(".ai-answer .ai-item");
    expect(item.textContent).toContain("with notes");
    expect(item.textContent).not.toContain("Ask about Friday");
    fireEvent.click(item.querySelector('[aria-label="Details"]')!);
    expect(item.querySelector(".ai-args")!.textContent).toBe("Ask about Friday");
    expect(other.querySelector('[aria-label="Details"]')).toBeNull();
    store.stop();
  });

  it("shows what a waiting change sends to another server, with no Details button to close it", async () => {
    const comment = { ...task("a1", { body: "Fixed in March" }), tool: "work__comment", summary: "Comment on #42", remote: true, server: "Work" };
    const { store } = await ask("settings", [comment]);
    const item = document.querySelector<HTMLElement>(".ai-answer .ai-item")!;
    expect(item.textContent).toContain("Fixed in March");
    expect(item.querySelector('[aria-label="Details"]')).toBeNull();
    store.stop();
  });

  it("repeats a call that a service didn't confirm only once the change says so", async () => {
    const comment = { ...task("a1", { body: "Fixed in March" }), tool: "work__comment", summary: "Comment on #42", status: "proposed", remote: true, server: "Work" };
    const error = "Work didn’t confirm this change. If it’s already there, dismiss it. If not, accept it again.";
    const sent: unknown[] = [];
    const { store } = await ask("settings", [comment], {
      wrap: (fetch) => async (url, init) => {
        if (!String(url).endsWith("/a1/apply")) return fetch(url, init);
        sent.push(JSON.parse(String(init?.body ?? "{}")));
        // The app stops waiting for the first answer.
        if (sent.length === 1) throw new TypeError("Failed to fetch");
        const action = { ...comment, error, unconfirmed_at: "2026-11-03T07:00:00+00:00" };
        return new Response(JSON.stringify({ error, action }), { status: 409, headers: { "Content-Type": "application/json" } });
      }
    });
    const item = () => document.querySelector<HTMLElement>(".ai-answer .ai-item")!;
    const accept = () => item().querySelector<HTMLButtonElement>(".ai-decide .accept")!;
    for (const presses of [1, 2, 3]) {
      await waitFor(() => expect(accept().disabled).toBe(false));
      fireEvent.click(accept());
      await waitFor(() => expect(sent).toHaveLength(presses));
      if (presses === 2) await waitFor(() => expect(item().textContent).toContain(error));
    }
    expect(sent).toEqual([{}, {}, { again: "2026-11-03T07:00:00+00:00" }]);
    store.stop();
  });

  it("repeats the one call of a set that a service didn't confirm on Try again", async () => {
    const comment = (id: string, summary: string) => ({ ...task(id, { body: "Fixed" }), tool: "work__comment", summary, status: "proposed", remote: true, server: "Work" });
    const comments = [comment("a1", "Comment on #42"), comment("a2", "Comment on #43")];
    const error = "Work didn’t confirm this change. If it’s already there, dismiss it. If not, accept it again.";
    const sent: unknown[] = [];
    const { store } = await ask("settings", comments, {
      wrap: (fetch) => async (url, init) => {
        if (!String(url).endsWith("/ai/actions/batch")) return fetch(url, init);
        sent.push(JSON.parse(String(init?.body)));
        const results = [
          { id: "a1", status: 200, action: { ...comments[0], status: "applied" } },
          { id: "a2", status: 409, error, action: { ...comments[1], error, unconfirmed_at: "2026-11-03T07:00:00+00:00" } }
        ];
        return new Response(JSON.stringify({ results }), { headers: { "Content-Type": "application/json" } });
      }
    });
    const group = () => document.querySelector<HTMLElement>(".ai-answer .ai-group")!;
    fireEvent.click(group().querySelector<HTMLButtonElement>(".uc-decide .accept")!);
    fireEvent.click(await waitFor(() => button(group(), "Try again") ?? Promise.reject(new Error("no Try again"))));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toEqual([
      { ids: ["a1", "a2"], decision: "accept" },
      { ids: ["a2"], decision: "accept", again: { a2: "2026-11-03T07:00:00+00:00" } }
    ]);
    store.stop();
  });

  it("names the repository in every row of a set of changes to GitHub", async () => {
    const to = (id: string, tool: string, summary: string, args: Record<string, unknown>) => ({ id, tool: `github_1a2b__${tool}`, summary, arguments: args, remote: true, server: "GitHub" });
    const { store } = await ask("settings", [
      to("a1", "github_open_issue", "Open an issue in mona/notes: “Typo”", { owner: "mona", repo: "notes", title: "Typo" }),
      to("a2", "github_open_issue", "Open an issue in acme/public: “Login fails”", { owner: "acme", repo: "public", title: "Login fails" }),
      to("a3", "github_comment", "Comment on mona/notes#12", { owner: "mona", repo: "notes", issue_number: 12, body: "Fixed" }),
      to("a4", "github_edit_issue", "Edit acme/public#7", { owner: "acme", repo: "public", issue_number: 7, labels: ["bug"] })
    ]);
    expect([...document.querySelectorAll(".ai-answer .ai-item .name")].map((name) => name.textContent))
      .toEqual(["Open an issue in mona/notes: “Typo”", "Open an issue in acme/public: “Login fails”", "Comment on mona/notes#12", "Edit acme/public#7"]);
    store.stop();
  });

  it("heads a set of more than 10 changes by kind and lists them in a sheet", async () => {
    const adds = Array.from({ length: 11 }, (_, n) => task(`a${n}`, { title: `Step ${n}` }));
    const rename = { id: "b1", tool: "tasks_update", summary: "Change task “Buy milk”", arguments: { id: "t1", title: "Buy oat milk" } };
    const { store } = await ask("today", [...adds, rename]);
    const card = document.querySelector<HTMLElement>(".ai-answer .ai-group")!;
    expect(card.querySelector(".uc-label")!.textContent).toBe("Add 11 tasks and change a task");
    expect(card.querySelector(".ai-item")).toBeNull();

    fireEvent.click(button(card, "Review"));
    const sheet = await waitFor(() => document.querySelector<HTMLElement>(".uc-sheet") ?? Promise.reject(new Error("no sheet")));
    expect(sheet.querySelectorAll(".ai-item")).toHaveLength(12);
    expect(sheet.querySelector('.ai-more[aria-expanded="true"]')).toBeNull();
    expect(button(sheet, "Accept 12")).toBeTruthy();
    store.stop();
  });

  it("accepts all of a list's proposed tasks, says which one failed and why, and retries it", async () => {
    const actions = [task("a1", { title: "Pack bags" }), task("a2", { title: "Book taxi" }), task("a3", { title: "Water plants" })];
    const fail: Record<string, string> = { a2: "Title is too long" };
    const { server, store } = await ask("inbox", actions, { fail });

    expect(content().querySelector(".ai-proposal-bar .label")!.textContent).toBe("Add 3 tasks");
    // The inbox list shows them, so the bar is one link to them, with no buttons of its own.
    await wait();
    const group = document.querySelector<HTMLElement>(".ai-answer .ai-group")!;
    expect(group.querySelector(".ai-to-rows")!.textContent).toBe("3 tasks below");
    expect(group.querySelector(".ai-items, .ai-decide")).toBeNull();
    fireEvent.click(button(content(), "Add 3"));
    await wait(100);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Pack bags", "Water plants"]);
    const status = content().querySelector<HTMLElement>(".ai-bulk")!;
    expect(status.textContent).toContain("2 added, 1 failed");
    expect(status.textContent).toContain("Title is too long");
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

  it("shows a proposal waiting from before the app started, says why a workflow's change waits, and adds it", async () => {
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
    expect(row()!.textContent).toContain("Call the dentist");
    expect(row()!.querySelector(".wait-reason")!.textContent).toBe(reason);
    fireEvent.click(button(row()!, "Add task"));
    await wait(60);
    expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Buy milk", "Call the dentist"]);
    expect(content().textContent).not.toContain(reason);
    store.stop();
  });
});

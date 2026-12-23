// @vitest-environment jsdom
import { beforeAll, describe, it, expect, vi, onTestFinished } from "vitest";
import { preload } from "./preload";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { follow, followClicked, Notifications } from "../src/screens/notifications";
import { workflowsScreen } from "../src/screens/workflows_screen";
import type { Nav } from "../src/screens/shell";
import type { OnboardingUpdate } from "../src/types";
import { undoLast } from "../src/notify";

beforeAll(() => preload("screens/settings/workflows"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const notifications = [
  { id: "n1", kind: "task_due", title: "Old", body: null, path: null, read_at: "2026-11-01T10:00:00Z", created_at: "2026-11-01T09:00:00Z" },
  { id: "n2", kind: "routine_due", title: "Morning", body: "start now", path: "/a1/routines/r1/runs/new", read_at: null, created_at: "2026-10-30T09:00:00Z" }
];

describe("follow", () => {
  it("maps the Rails paths notifications carry to client routes", () => {
    const nav = { go: vi.fn(), task: vi.fn() };
    expect(follow(nav, "/a1/routines/r1/runs/new")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("routines/r1");
    expect(follow(nav, "/a1/settings/connections")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings");
    // A workflow_key notification: a member gave the server a key.
    expect(follow(nav, "/a1/settings/encryption")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings/encryption");
    // A member_joined notification: the members list, to set a role.
    expect(follow(nav, "/a1/settings/workspace")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings/workspace");
    // A workflow's "Notify me".
    expect(follow(nav, "/a1/activity")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("activity");
    expect(follow(nav, "/a1/pages/p1")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("page/p1");
    expect(follow(nav, "/a1/tasks/t1")).toBe(true);
    expect(nav.task).toHaveBeenCalledWith("t1");
    expect(follow(nav, "/a1/report")).toBe(false);
    expect(follow(nav, null)).toBe(false);
  });
});

describe("a clicked system notification", () => {
  const open = async () => {
    const server = fakeServer({});
    server.me.accounts.push({ id: "a2", name: "Work" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    return { store, nav: { go: vi.fn(), task: vi.fn() } };
  };

  it("fetches a task that isn't on this device before opening it", async () => {
    const { store, nav } = await open();
    const sync = vi.spyOn(store, "sync").mockImplementation(async () => { store.tasks.set("t9", { id: "t9", title: "Call" } as never); });
    nav.task.mockImplementation((id: string) => expect(store.tasks.has(id)).toBe(true));
    await followClicked(store, nav, "/a1/tasks/t9");
    expect(sync).toHaveBeenCalledTimes(1);
    expect(nav.task).toHaveBeenCalledWith("t9");
  });

  it("switches to the notification's workspace, but only to one the person is in", async () => {
    const { store, nav } = await open();
    await followClicked(store, nav, "/a3/today");
    expect(store.accountId).toBe("a1");
    expect(nav.go).not.toHaveBeenCalled();
    await followClicked(store, nav, "/a2/today");
    expect(store.accountId).toBe("a2");
    expect(nav.go).toHaveBeenCalledWith("today");
  });
});

describe("a workflow_review notification", () => {
  it("opens the page on the workflow's runs, with the change to review", async () => {
    const nav = { go: vi.fn(), task: vi.fn() };
    expect(follow(nav, "/a1/settings/ai?workflow=w2")).toBe(true);
    const route: string = nav.go.mock.calls[0][0];
    expect(route).toBe("workflows?workflow=w2");

    const workflow = { instructions: "Sort the inbox", fetches: false, remote_server_ids: [], enabled: true, failures: 0, starts: [], conditions: null, last_run: null };
    const action = { id: "x1", tool: "tasks_create", summary: "Add task “Call the bank”", arguments: { title: "Call the bank" }, status: "proposed", error: null, remote: false, server: null, undoable: false, client: null };
    const run = { id: "r1", conversation_id: "r1", prompt: "Sort the inbox", reply: "One task to add.", status: "done", error: null, question: null, actions: [action], created_at: "2026-11-03T07:00:00Z" };
    const server = fakeServer({
      ai: {},
      workflows: [{ ...workflow, id: "w1", name: "Other" }, { ...workflow, id: "w2", name: "Inbox", last_run: { id: "r1", status: "done", at: run.created_at, error: null, waiting: 1 } }],
      workflowRuns: { w2: [run] }
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    // As the shell's router hands Settings the rest of the route.
    const el = workflowsScreen(store, nav as unknown as Nav, route.split("?")[1] ?? "").el;
    document.body.append(el);

    await vi.waitFor(() => expect(el.querySelector(".ai-history-thread")).not.toBeNull());
    const thread = el.querySelector<HTMLElement>(".ai-history-thread")!;
    expect(thread.querySelector(".summary")!.textContent).toBe("Add task “Call the bank”");
    expect([...thread.querySelectorAll("button:not(.workflow-try button)")].map((b) => b.textContent)).toEqual(["Add task", "Dismiss"]);
    expect([...el.querySelectorAll("tr[aria-current=true] .gview-open")].map((b) => b.textContent)).toEqual(["Inbox"]);
    expect(server.state.requests.some((r) => r.path === "/workflows/w1/runs")).toBe(false);
    store.stop();
  });
});

// Notifications to a workflow's owner that open its runs from the popover.
// `hint`: what the workflow's row then says.
const workflowNotices = [
  { kind: "workflow_loop", title: "Sort may be in a loop with Claude", body: "Its last 5 runs each started from a change Claude made minutes after the previous run. It is paused.", paused: true, hint: "may be in a loop with Claude" },
  { kind: "workflow_key_search", title: "Sort searched the web after reading encrypted data", body: null, paused: false, hint: null },
  { kind: "workflow_key_saved", title: "Sort saved 3 changes outside encrypted data after reading it", body: null, paused: false, hint: null }
];
describe.each(workflowNotices)("a $kind notification", ({ kind, title, body, paused, hint }) => {
  it("opens from the popover onto the workflow's runs", async () => {
    const workflow = { instructions: "Sort new tasks", level: "auto", fetches: false, remote_server_ids: [], enabled: true, failures: 0, starts: [{ id: "s1", kind: "change", days: null, run_at: null, every_hours: null, on_record: "Task", on_action: "created" }], conditions: null, last_run: null };
    const run = { id: "r1", conversation_id: "r1", prompt: "Sort new tasks", reply: "Sorted one task.", status: "done", error: null, question: null, actions: [], created_at: "2026-11-03T07:00:00Z" };
    const server = fakeServer({
      ai: {},
      notifications: [{ id: "n4", kind, title, body, path: "/a1/settings/ai?workflow=w2", read_at: null, created_at: "2026-11-03T07:05:00Z" }],
      workflows: [{ ...workflow, id: "w1", name: "Other" }, { ...workflow, id: "w2", name: "Sort", ...(paused ? { enabled: false, may_loop: { client: "Claude" } } : {}) }],
      workflowRuns: { w2: [run] }
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() };
    const popover = document.createElement("div");
    document.body.append(popover);
    const dispose = render(() => <Notifications store={store} nav={nav as unknown as Nav} />, popover);
    popover.querySelector<HTMLButtonElement>("button.notif")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    const route: string = nav.go.mock.calls[0][0];
    dispose();

    const el = workflowsScreen(store, nav as unknown as Nav, route.split("?")[1] ?? "").el;
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector(".ai-history-thread")).not.toBeNull());
    expect(el.querySelector(".ai-history-thread .ai-reply")!.textContent).toContain("Sorted one task.");
    const row = el.querySelector<HTMLElement>("tr[aria-current=true]")!;
    expect(row.querySelector(".gview-open")!.textContent).toBe("Sort");
    if (hint) expect(row.textContent).toContain(hint);
    store.stop();
  });
});

describe("a workflow_proposed notification", () => {
  it("opens from the popover onto the proposal's review", async () => {
    const proposal = { instructions: "Sort new tasks", fetches: false, remote_server_ids: [], enabled: false, failures: 0, starts: [], conditions: null, last_run: null, proposed_by: "Claude", proposed_saves: true, proposed_fetches: false };
    const server = fakeServer({
      ai: {},
      notifications: [{ id: "n5", kind: "workflow_proposed", title: "Claude proposed a workflow: Sort", body: "It runs only after you review and save it.", path: "/a1/settings/ai?workflow=w2", read_at: null, created_at: "2026-11-03T07:05:00Z" }],
      workflows: [{ ...proposal, id: "w1", name: "Other" }, { ...proposal, id: "w2", name: "Sort" }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() };
    const popover = document.createElement("div");
    document.body.append(popover);
    const dispose = render(() => <Notifications store={store} nav={nav as unknown as Nav} />, popover);
    popover.querySelector<HTMLButtonElement>("button.notif")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    const route: string = nav.go.mock.calls[0][0];
    dispose();

    const el = workflowsScreen(store, nav as unknown as Nav, route.split("?")[1] ?? "").el;
    document.body.append(el);
    await vi.waitFor(() => expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("Review Sort"));
    expect(server.state.requests.some((r) => r.path.endsWith("/runs"))).toBe(false);
    store.stop();
  });
});

describe("notifications popover", () => {
  it("lists unread first, marks one read on click and follows its path", async () => {
    const server = fakeServer({ notifications });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.unreadCount).toBe(1);
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const rows = () => [...el.querySelectorAll<HTMLElement>(".notif")];
    expect(rows().map((r) => r.querySelector(".title")!.textContent)).toEqual(["Morning", "Old"]);
    expect(rows()[0].classList.contains("unread")).toBe(true);

    rows()[0].click();
    await wait(10);
    expect(nav.go).toHaveBeenCalledWith("routines/r1");
    expect(store.unreadCount).toBe(0);
    expect(el.querySelector(".notif.unread")).toBeNull();
    expect(el.querySelector(".pop-head button")).toBeNull();
    dispose();
  });

  it("folds one workflow's notifications of a kind into the newest, and opening it marks them all read", async () => {
    const review = (id: string, day: number, read_at: string | null) => ({
      id, kind: "workflow_review", title: "News has 4 changes to review", body: "Add to a note", path: "/a1/settings/workflows?workflow=w1",
      read_at, created_at: `2026-12-${day}T07:00:00Z`
    });
    const failed = (id: string, day: number) => ({ id, kind: "workflow_failed", title: "Digest failed", body: null, path: "/a1/settings/workflows?workflow=w3", read_at: "2026-12-09T08:00:00Z", created_at: `2026-12-0${day}T07:00:00Z` });
    const others = { id: "n9", kind: "workflow_review", title: "Sort has 1 change to review", body: null, path: "/a1/settings/workflows?workflow=w2", read_at: null, created_at: "2026-12-10T07:00:00Z" };
    const server = fakeServer({ notifications: [review("n3", 12, null), review("n2", 11, null), review("n1", 9, "2026-12-09T08:00:00Z"), others, failed("n8", 8), failed("n7", 7)] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const rows = () => [...el.querySelectorAll<HTMLElement>(".notif")];
    expect(rows().map((r) => [r.querySelector(".title")!.textContent, r.querySelector(".count")?.textContent])).toEqual([
      // A review's title is the total over its runs; "3 times" would multiply it.
      ["News has 4 changes to review", undefined], ["Sort has 1 change to review", undefined], ["Digest failed", "2 times"]
    ]);
    // Three unread notifications in two rows.
    expect([store.unreadCount, store.attentionCount]).toEqual([3, 2]);
    expect(el.querySelector(".pop-new")!.textContent).toBe("2 new");

    rows()[0].click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(1));
    expect(rows().map((r) => [r.querySelector(".title")!.textContent, r.classList.contains("unread")])).toEqual([
      ["Sort has 1 change to review", true], ["News has 4 changes to review", false], ["Digest failed", false]
    ]);
    dispose();
  });

  it("puts what needs the person first and folds a day's extension updates into one row per extension, which opening marks read", async () => {
    const update = (id: string, title: string, created_at: string, read_at: string | null = null) => ({ id, kind: "extension_updated", title, body: null, path: "/a1/settings/extensions", read_at, created_at });
    const server = fakeServer({ notifications: [
      update("u1", "Updated People to 2.13.2", "2026-12-10T12:10:00Z"),
      update("u2", "Updated People to 2.13.3", "2026-12-10T12:50:00Z"),
      update("u3", "Updated Recipes to 1.11.4", "2026-12-10T12:40:00Z"),
      update("u4", "Updated People to 2.13.1", "2026-12-09T12:00:00Z", "2026-12-09T13:00:00Z"),
      { id: "f1", kind: "workflow_failed", title: "Inbox sort failed", body: null, path: "/a1/settings/workflows?workflow=w1", read_at: null, created_at: "2026-12-10T08:00:00Z" }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect([store.unreadCount, store.attentionCount]).toEqual([4, 1]);
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const titles = (list: Element) => [...list.querySelectorAll(":scope > li > .notif .title")].map((t) => t.textContent);
    const list = el.querySelector(".notif-list")!;
    expect(titles(list)).toEqual(["Inbox sort failed", "2 extensions updated", "People updated to 2.13.1"]);

    const fold = [...el.querySelectorAll<HTMLButtonElement>("button.notif")].find((b) => b.getAttribute("aria-expanded"))!;
    fold.focus();
    fold.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(1));
    // Marking them read keeps the same button, and with it the focus.
    expect(document.activeElement).toBe(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const nested = el.querySelector(".notif-list.nested")!;
    expect(titles(nested)).toEqual(["People updated to 2.13.3", "Recipes updated to 1.11.4"]);
    nested.querySelector<HTMLButtonElement>("button.notif")!.click();
    expect(nav.go).toHaveBeenCalledWith("settings/extensions");
    dispose();
  });

  it("words a reminder as past once its event has started, below what needs the person, uncounted and still unread", async () => {
    const opened = Date.parse("2026-12-22T14:31:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(opened);
    onTestFinished(() => now.mockRestore());
    const ago = (minutes: number) => new Date(opened - minutes * 60_000).toISOString();
    const reminder = (id: string, title: string, minutes: number, starts_at?: string) => ({ id, kind: "event_reminder", title, body: "Starts at 14:30", path: "/a1/today", read_at: null, created_at: ago(minutes), ...(starts_at ? { data: { starts_at } } : {}) });
    const server = fakeServer({ preferences: { timezone: "UTC", time_format: "12h" }, notifications: [
      reminder("e3", "Standup", 10, ago(1)),
      reminder("e4", "Review", 9, ago(-1)),
      // Stored before reminders carried `starts_at`: at most an hour ahead.
      reminder("e1", "Lunch", 61),
      reminder("e2", "Dentist", 59),
      { id: "f1", kind: "workflow_failed", title: "Inbox sort failed", body: null, path: "/a1/settings/ai?workflow=w1", read_at: null, created_at: ago(600) }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    const rows = () => [...el.querySelectorAll(".notif")].map((r) => [r.querySelector(".title")!.textContent, r.querySelector(".text")?.textContent, r.classList.contains("unread")]);
    expect(rows()).toEqual([
      ["Review", "Starts at 2:32 pm", true], ["Dentist", "Starts at 14:30", true], ["Inbox sort failed", undefined, true],
      ["Standup", "Was due to start at 2:30 pm", true], ["Lunch", "Was due to start at 14:30", true]
    ]);
    expect([store.unreadCount, store.attentionCount]).toEqual([5, 3]);

    // Two more start while the list is open: their rows stay where they are.
    const focused = el.querySelector<HTMLElement>("button.notif")!;
    focused.focus();
    now.mockReturnValue(opened + 2 * 60_000);
    await store.markNotification("e3");
    expect(document.activeElement).toBe(focused);
    expect(rows()).toEqual([
      ["Review", "Was due to start at 2:32 pm", true], ["Dentist", "Was due to start at 14:30", true], ["Inbox sort failed", undefined, true],
      ["Lunch", "Was due to start at 14:30", true], ["Standup", "Was due to start at 2:30 pm", false]
    ]);
    expect(store.attentionCount).toBe(1);
  });

  it("names the day of a reminder's start when it isn't today, and keeps counting a task whose start has passed", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-15T14:31:00Z"));
    onTestFinished(() => now.mockRestore());
    // The server's words are in the member's time format when it was sent.
    const reminder = (id: string, minute: number, starts_at?: string) => ({ id, kind: "task_reminder", title: id, body: starts_at ? "Starts at 09:00" : "Due today", path: `/a1/tasks/${id}`, read_at: null, created_at: `2026-12-15T14:${minute}:00Z`, ...(starts_at ? { data: { starts_at } } : {}) });
    const server = fakeServer({ preferences: { timezone: "Australia/Sydney", time_format: "24h" }, notifications: [
      reminder("Later today", 30, "2026-12-15T22:00:00Z"),
      reminder("Tomorrow", 29, "2026-12-16T22:00:00Z"),
      reminder("Friday", 28, "2026-12-18T05:00:00Z"),
      reminder("Passed", 27, "2026-12-15T14:30:00Z"),
      reminder("Passed yesterday", 26, "2026-12-15T12:00:00Z"),
      reminder("Untimed", 25),
      // Stored before reminders carried `starts_at`: at most 7 days ahead.
      { ...reminder("Old", 24), body: "Starts at 02:43", created_at: "2026-12-08T14:32:00Z" },
      { ...reminder("Older", 23), body: "Starts at 02:43", created_at: "2026-12-08T14:30:00Z" },
      { id: "f1", kind: "workflow_failed", title: "Inbox sort failed", body: null, path: "/a1/settings/ai?workflow=w1", read_at: null, created_at: "2026-12-15T14:00:00Z" }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); store.stop(); });
    expect([...el.querySelectorAll(".notif")].map((r) => [r.querySelector(".title")!.textContent, r.querySelector(".text")?.textContent])).toEqual([
      ["Later today", "Starts at 09:00"], ["Tomorrow", "Starts at 09:00 tomorrow"], ["Friday", "Starts at 16:00 on Fri 18"],
      ["Passed", "Was due to start at 01:30"], ["Passed yesterday", "Was due to start at 23:00 yesterday"],
      ["Untimed", "Due today"], ["Inbox sort failed", undefined],
      ["Old", "Starts at 02:43"], ["Older", "Was due to start at 02:43"]
    ]);
    expect(store.attentionCount).toBe(9);
  });

  it("leaves sent notifications out of Not by you, and gives its times as the list does", async () => {
    const at = new Date(Date.now() - 4 * 3_600_000).toISOString();
    const action = (id: string, tool: string, summary: string, title: string) => ({ id, tool, summary, arguments: { title }, status: "applied", error: null, remote: false, server: null, undoable: false, client: null });
    const sent = (id: string) => action(id, "notify_me", "Send notification “Bins tonight”", "Bins tonight");
    const receipt = (id: string, actions: object[]) => ({ id, at, writer: { kind: "workflow", name: "Evening", extension_id: null }, count: actions.length, items: [], actions });
    const server = fakeServer({ activity: [
      receipt("a:1", [sent("x1")]),
      receipt("a:2", [sent("x2"), action("x3", "tasks_create", "Add task “Take bins out”", "Take bins out")])
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    await vi.waitFor(() => expect(el.querySelector(".uc-receipt")).not.toBeNull());
    const rows = [...el.querySelectorAll(".uc-receipt")].map((r) => r.textContent);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Take bins out");
    expect(rows[0]).toContain("4 h ago");
    expect(rows[0]).not.toMatch(/notification/i);
  });

  it("shows a notification with nowhere to go as text with its own Mark read", async () => {
    const server = fakeServer({ notifications: [{ id: "n3", kind: "other", title: "Report ready", body: null, path: "/a1/report", read_at: null, created_at: "2026-11-02T09:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);

    const row = el.querySelector<HTMLElement>(".notif")!;
    expect(row.tagName).toBe("DIV");
    row.click();
    await wait(10);
    expect(store.unreadCount).toBe(1);

    [...row.querySelectorAll("button")].find((b) => b.textContent === "Mark read")!.click();
    await wait(10);
    expect(store.unreadCount).toBe(0);
    expect(el.querySelector(".notif button")).toBeNull();
    expect(nav.go).not.toHaveBeenCalled();
    dispose();
  });
});

describe("a workflow's first run on Auto", () => {
  it("carries Back to Ask, which sets that workflow to Ask, and Undo puts Auto back", async () => {
    const server = fakeServer({
      notifications: [{ id: "n9", kind: "workflow_auto", title: "Close-out saved 3 changes without asking", body: "Each has Undo in Activity.", path: "/a1/settings/ai?workflow=w1",
        read_at: null, created_at: "2026-12-21T23:00:00Z", data: { workflow_id: "w1", workflow_name: "Close-out" } }],
      workflows: [{ id: "w1", name: "Close-out", instructions: "Close out", enabled: true, level: "auto", starts: [], conditions: null, last_run: null }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    const back = () => [...el.querySelectorAll<HTMLButtonElement>(".notif button")].find((b) => b.textContent === "Back to Ask");
    await vi.waitFor(() => expect(back()).toBeDefined());
    back()!.click();
    await vi.waitFor(() => expect(server.state.workflows[0].level).toBe("ask"));
    await vi.waitFor(() => expect(back()).toBeUndefined());
    await undoLast();
    await vi.waitFor(() => expect(server.state.workflows[0].level).toBe("auto"));
  });
});

describe("a workflow_limited notification", () => {
  const claude = { id: "d2", kind: "device", name: "Claude", user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-01T10:00:00Z", current: false, scopes: ["read:tasks", "write:tasks"] };
  type Starter = { client: { id: string; name: string } } | { integration: { provider: string; name: string } };
  const limitedNote = (unreached: string[], starter: Starter) => ({
    id: "n1", kind: "workflow_limited", title: `${"client" in starter ? starter.client.name : starter.integration.name} started Tidy tasks with limited reach`, body: "It could not reach notes.", path: "/a1/settings/ai?workflow=w1",
    read_at: null, created_at: "2026-12-09T09:00:00Z", data: { workflow_id: "w1", ...starter, unreached }
  });
  // What the server sends when a client's change did not run a fixed step.
  const skippedNote = {
    id: "n1", kind: "workflow_limited", title: "Claude's change did not run Tidy tasks", body: "Its step uses another service or publishes, which a change with limited access does not run.", path: "/a1/settings/ai?workflow=w1",
    read_at: null, created_at: "2026-12-09T09:00:00Z", data: { workflow_id: "w1", workflow_name: "Tidy tasks", ran: false, client: { id: "d2", name: "Claude" }, unreached: [] }
  };
  async function popover(unreached: string[], starter: Starter = { client: { id: "d2", name: "Claude" } }, note: object = limitedNote(unreached, starter)) {
    const server = fakeServer({
      notifications: [note],
      devices: [claude],
      workflows: [{ id: "w1", name: "Tidy tasks", instructions: "Tidy", fetches: true, remote_server_ids: [], enabled: true, failures: 0, starts: [], conditions: null, last_run: null, writers: [{ id: "d2", name: "Claude", scopes: "read:tasks, write:tasks", full_access: false }], full_access_clients: [] }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    await vi.waitFor(() => expect(el.querySelector(".notif .text")!.textContent).toContain(note === skippedNote ? "does not run" : "can only reach"));
    const answer = (text: string) => [...el.querySelectorAll<HTMLButtonElement>(".notif button")].find((b) => b.textContent === text);
    const confirmButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text)!;
    const puts = () => server.state.requests.filter((r) => r.method === "PUT").map((r) => [r.path, r.body]);
    return { server, store, el, nav, dispose, answer, confirmButton, puts };
  }

  it("names the workflow, the client's reach and what the run missed, and opens the workflow from its title", async () => {
    const { el, nav, dispose } = await popover(["notes", "web pages"]);
    const row = el.querySelector<HTMLElement>(".notif")!;
    expect(row.tagName).toBe("DIV");
    expect(row.querySelector(".head .title")!.textContent).toBe("Tidy tasks ran with limited access");
    expect(row.querySelector(".head .when")).not.toBeNull();
    expect(row.querySelector(".text")!.textContent).toBe("Started by Claude, which can only reach tasks.");
    row.querySelector<HTMLButtonElement>(".title")!.click();
    expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w1");
    dispose();
  });

  it("says a workflow that did not run did not run, with the server's reason, and still offers full access", async () => {
    const { el, answer, dispose } = await popover([], undefined, skippedNote);
    const row = el.querySelector<HTMLElement>(".notif")!;
    expect(row.querySelector(".head .title")!.textContent).toBe("Tidy tasks did not run");
    expect(row.querySelector(".text")!.textContent).toBe("Its step uses another service or publishes, which a change with limited access does not run.");
    expect(answer("Give full access")).toBeDefined();
    dispose();
  });

  it("gives the client full access after the confirm, which names what runs gain, says so, and a cancelled confirm sends nothing", async () => {
    const { server, store, answer, confirmButton, puts, dispose } = await popover(["notes"]);
    answer("Give full access")!.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Give Claude full access to this workflow?"));
    expect(document.querySelector(".confirm")!.textContent).toContain("Its runs can then also reach notes.");
    confirmButton("Cancel").click();
    await wait(10);
    expect(puts()).toEqual([]);
    answer("Give full access")!.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm")).not.toBeNull());
    confirmButton("Allow").click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(puts()).toEqual([["/workflows/w1/clients/d2", { access: "full" }]]);
    expect(server.state.workflows[0].full_access_clients).toEqual(["d2"]);
    expect(document.getElementById("note")?.textContent).toBe("Claude has full access to Tidy tasks");
    expect(answer("Keep limited")).toBeUndefined();
    dispose();
  });

  it("marks the notification read and says so when the workflow is gone", async () => {
    const { server, store, answer, puts, dispose } = await popover(["notes"]);
    server.state.workflows.length = 0;
    answer("Keep limited")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(puts()).toHaveLength(1);
    expect(document.getElementById("note")?.textContent).toBe("That workflow or client no longer exists.");
    dispose();
  });

  it("keeps the client limited without asking, and says what a run with nothing missing went without", async () => {
    const { store, el, answer, puts, dispose } = await popover([]);
    expect(el.querySelector(".notif .text")!.textContent).toBe("Started by Claude, which can only reach tasks. It ran without web pages, remote servers or your Behaviour instructions.");
    answer("Keep limited")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(puts()).toEqual([["/workflows/w1/clients/d2", { access: "limited" }]]);
    expect(document.querySelector(".confirm")).toBeNull();
    dispose();
  });

  it("names a connected account's reach, warns that it brings in others' text, and answers through its own route", async () => {
    const { server, store, el, answer, confirmButton, puts, dispose } = await popover(["notes"], { integration: { provider: "todoist", name: "Todoist" } });
    expect(el.querySelector(".notif .title")!.textContent).toBe("Tidy tasks ran with limited access");
    expect(el.querySelector(".notif .text")!.textContent).toBe("Started by Todoist, which can only reach tasks.");
    answer("Give full access")!.click();
    await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Text in Todoist could steer the run. Its runs can then also reach notes."));
    confirmButton("Allow").click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(puts()).toEqual([["/workflows/w1/integrations/todoist", { access: "full" }]]);
    expect(server.state.workflows[0].full_access_integrations).toEqual(["todoist"]);
    dispose();
  });
});

describe("the crash report question", () => {
  const show = async (options: Record<string, unknown>) => {
    const server = fakeServer({ diagnosticsConsent: null, ...options });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() };
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav as unknown as Nav} />, el);
    const row = () => [...el.querySelectorAll<HTMLElement>(".notif")].find((r) => r.querySelector(".title")?.textContent === "Crash reports are off");
    const button = (label: string) => [...row()!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
    onTestFinished(() => { dispose(); store.stop(); localStorage.clear(); });
    return { server, store, nav, row, button };
  };

  it("asks as one unread notification, and Turn on answers it, which takes it away", async () => {
    const { server, store, row, button } = await show({});
    expect(store.unreadCount).toBe(1);
    expect(row()!.classList.contains("unread")).toBe(true);
    button("Turn on").click();
    await vi.waitFor(() => expect(row()).toBeUndefined());
    expect(server.state.requests.some((r: { method: string; path: string; body?: { diagnostics_consent?: string } }) => r.method === "PATCH" && r.path === "/me" && r.body?.diagnostics_consent === "granted")).toBe(true);
    expect(store.unreadCount).toBe(0);
  });

  it("keeps the focus on its button when something else in the list changes", async () => {
    const { store, button } = await show({ notifications });
    const settings = button("Settings");
    settings.focus();
    await store.markNotification("n2");
    expect(document.activeElement).toBe(settings);
  });

  it("waits through a joining member's steps, and Settings marks it read without answering", async () => {
    const { store, nav, row, button } = await show({ setupPending: true, role: "member" });
    expect(row()).toBeUndefined();
    await store.onboardingStep("first", { skip: true } as OnboardingUpdate);
    await vi.waitFor(() => expect(row()).toBeDefined());
    button("Settings").click();
    expect(nav.go).toHaveBeenCalledWith("settings/about/diagnostics");
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(row()!.classList.contains("unread")).toBe(false);
  });
});

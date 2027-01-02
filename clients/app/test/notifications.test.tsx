// @vitest-environment jsdom
import { beforeAll, describe, it, expect, vi, onTestFinished } from "vitest";
import { preload } from "./preload";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { follow, followClicked, Notifications } from "../src/screens/notifications";
import { cardToShow, setCardToShow, setTodayTab, todayTab } from "../src/needs";
import { workflowsScreen } from "../src/screens/workflows_screen";
import type { Nav } from "../src/screens/shell";
import type { OnboardingUpdate } from "../src/types";
import { clearNote, undoLast } from "../src/notify";

beforeAll(() => preload("screens/settings/workflows"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const part = (row: Element, name: string) => row.querySelector(`.uc-notice-${name}`)?.textContent;
const noticeRows = (el: Element) => [...el.querySelectorAll<HTMLElement>(".uc-notice")];
// A row's name and what came of it.
const words = (row: Element) => [part(row, "name"), part(row, "result")].filter(Boolean).join(" ");
const unread = (row: Element) => row.textContent!.startsWith("Unread:");
const buttonIn = (el: Element, label: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const openChanges = (el: Element) => el.querySelector<HTMLButtonElement>("[role=tab][data-tab=changes]")!.click();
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
    expect(nav.go).toHaveBeenLastCalledWith("settings/integrations");
    // A workflow_key notification: a member gave the server a key.
    expect(follow(nav, "/a1/settings/encryption")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings/encryption");
    // A member_joined notification: the members list, to set a role.
    expect(follow(nav, "/a1/settings/workspace")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings/workspace");
    // A workflow's "Notify me".
    expect(follow(nav, "/a1/activity")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("activity");
    // A recurring_job notification, for the operators.
    expect(follow(nav, "/a1/server-stats")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("server-stats");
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

it("opens the failed run that a workflow_failed notification names", () => {
  const nav = { go: vi.fn(), task: vi.fn() };
  expect(follow(nav, "/a1/settings/ai?workflow=w2&run=r7")).toBe(true);
  expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w2&run=r7");
});

// Notifications to a workflow's owner that open its runs from the popover.
// `hint`: what the workflow's row then says.
const workflowNotices = [
  { kind: "workflow_loop", title: "Sort may be in a loop with Claude", body: "Its last 5 runs each started from a change Claude made minutes after the previous run. It is paused.", paused: true, hint: "may be in a loop with Claude" }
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
    popover.querySelector<HTMLButtonElement>("button.uc-notice-line")!.click();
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
    popover.querySelector<HTMLButtonElement>("button.uc-notice-line")!.click();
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
  it("opens news from Waiting on a click, which marks it read and moves it to Changes at its own time", async () => {
    const server = fakeServer({ notifications });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.unreadCount).toBe(1);
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const rows = () => noticeRows(el);
    expect(rows().map((r) => [words(r), unread(r)])).toEqual([["Morning", true]]);
    expect(buttonIn(el, "Mark all read")).toBeDefined();

    rows()[0].querySelector("button")!.click();
    await wait(10);
    expect(nav.go).toHaveBeenCalledWith("routines/r1");
    expect(store.unreadCount).toBe(0);
    expect(el.textContent).toContain("Nothing waiting");
    expect(buttonIn(el, "Mark all read")).toBeUndefined();
    openChanges(el);
    expect(rows().map((r) => [words(r), unread(r)])).toEqual([["Old", false], ["Morning", false]]);
    dispose();
  });

  it("folds one workflow's notifications of a kind into the newest, and opening it marks them all read", async () => {
    const review = (id: string, day: number, read_at: string | null) => ({
      id, kind: "workflow_review", title: "News has 4 changes to review", body: "Add to a note", path: "/a1/settings/workflows?workflow=w1",
      read_at, created_at: `2026-12-${String(day).padStart(2, "0")}T07:00:00Z`, waits: true
    });
    const failed = (id: string, day: number) => ({ id, kind: "workflow_failed", title: "Digest failed", body: null, path: `/a1/settings/workflows?workflow=w3&run=${id}`, read_at: "2026-12-09T08:00:00Z", created_at: `2026-12-0${day}T07:00:00Z` });
    const others = { id: "n9", kind: "workflow_review", title: "Sort has 1 change to review", body: null, path: "/a1/settings/workflows?workflow=w2", read_at: null, created_at: "2026-12-10T07:00:00Z", waits: true };
    const server = fakeServer({ notifications: [review("n3", 12, null), review("n2", 11, null), review("n1", 9, "2026-12-09T08:00:00Z"), others, failed("n8", 8), failed("n7", 7)] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const rows = () => noticeRows(el);
    expect(rows().map((r) => [words(r), unread(r)])).toEqual([["News 4 to review", true], ["Sort 1 to review", true]]);
    // Three unread notifications in two rows.
    expect([store.unreadCount, store.attentionCount]).toEqual([3, 2]);

    rows()[0].querySelector("button")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(1));
    expect(rows().map((r) => [words(r), unread(r)])).toEqual([["News 4 to review", false], ["Sort 1 to review", true]]);
    openChanges(el);
    expect(rows().map(words)).toEqual(["Digest Failed"]);
    dispose();
  });

  it("drops a workflow's row when a sync says that nothing is left to review, though its older review still says it waits", async () => {
    const review = (id: string, day: number) => ({ id, kind: "workflow_review", title: "News has 2 changes to review", body: "Add to a note", path: "/a1/settings/ai?workflow=w1", read_at: "2026-12-12T08:00:00Z", created_at: `2026-12-${day}T07:00:00Z`, waits: true, change_ids: ["x1", "x2"] });
    const newest = review("n2", 11);
    const server = fakeServer({ notifications: [newest, review("n1", 10)] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    expect(noticeRows(el).map(words)).toEqual(["News 2 to review"]);
    // The server rewords and logs only the newest.
    server.change("Notification", { ...newest, title: "News has nothing left to review", body: null, waits: false, change_ids: [] });
    await store.sync();
    await vi.waitFor(() => expect(noticeRows(el)).toEqual([]));
    openChanges(el);
    expect(noticeRows(el)).toEqual([]);
  });

  it("keeps a review and a question under Waiting with their buttons after Mark all read, which moves only the news", async () => {
    const add = (id: string, title: string) => ({ id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title }, workflow_name: "News" });
    const server = fakeServer({ notifications: [
      { id: "n1", kind: "workflow_review", title: "News has 1 change to review", body: "Add 1 task", path: "/a1/settings/ai?workflow=w1", read_at: "2026-12-10T09:00:00Z", created_at: "2026-12-10T08:00:00Z", waits: true, change_ids: ["x1"] },
      { id: "n2", kind: "workflow_limited", title: "Claude started Tidy with limited reach", body: null, path: "/a1/settings/ai?workflow=w2", read_at: null, created_at: "2026-12-09T08:00:00Z", waits: true, data: { workflow_id: "w2", workflow_name: "Tidy", client: { id: "d2", name: "Claude" }, unreached: [] } },
      { id: "n3", kind: "member_joined", title: "Ana Ruiz joined", body: null, path: "/a1/settings/workspace", read_at: null, created_at: "2026-12-11T08:00:00Z" }
    ] });
    const offer = { id: "o1", tool: "workflows_set_level", arguments: { workflow: "w3", level: "auto" }, workflow_name: "Sort", created_at: "2026-12-08T08:00:00Z", summary: "You accepted all of Sort's changes 5 times in 2 weeks." };
    // Two proposals of one workflow, of which the review counts one.
    const ai = fakeAi(server, [add("x1", "Take bins out"), add("x2", "Held back"), offer], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    const rows = () => noticeRows(el).map((r) => [words(r), unread(r), r.hasAttribute("data-strong")]);
    const waiting = [["News in Needs you", false, true], ["Tidy Limited access", true, true], ["Let Sort save without asking?", false, true]];
    await vi.waitFor(() => expect(rows()).toEqual([...waiting, ["Ana Ruiz joined", true, false]]));
    await vi.waitFor(() => expect(part(noticeRows(el)[0], "detail")).toBe("Take bins out"));
    // The bell counts what is new, without the offer and the review, which Needs you counts. The tab has no mark of its own.
    expect(store.attentionCount).toBe(2);
    expect(el.querySelector("[role=tab][data-tab=waiting]")!.getAttribute("aria-label")).toBeNull();

    buttonIn(el, "Mark all read")!.click();
    await vi.waitFor(() => expect(rows()).toEqual(waiting));
    expect(buttonIn(el, "Mark all read")).toBeUndefined();
    await store.markNotification("n2");
    await store.flush();
    expect(rows()).toEqual([waiting[0], ["Tidy Limited access", false, true], waiting[2]]);
    expect(buttonIn(el, "Keep limited")).toBeDefined();
    expect(store.attentionCount).toBe(0);
    openChanges(el);
    expect(noticeRows(el).map(words)).toEqual(["Ana Ruiz joined"]);
  });

  it("opens a review's card in Needs you, or its run once another device answered it", async () => {
    const add = (id: string, run_id: string, created_at: string) => ({ id, tool: "tasks_create", summary: `Add task “${id}”`, arguments: { title: id }, workflow_name: "News", workflow_id: "w1", run_id, created_at });
    const server = fakeServer({ notifications: [
      { id: "n1", kind: "workflow_review", title: "News in Needs you", body: "Add a task", path: "/a1/settings/ai?workflow=w1", read_at: null, created_at: "2026-12-10T08:00:00Z", waits: true, change_ids: ["x1", "x2", "x3"] }
    ] });
    const ai = fakeAi(server, [add("x1", "r1", "2026-12-09T08:00:00Z"), add("x2", "r2", "2026-12-10T08:00:00Z"), add("x3", "r2", "2026-12-10T08:00:00Z")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() };
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); setCardToShow(null); setTodayTab("timeline"); });
    await vi.waitFor(() => expect(noticeRows(el).map((r) => [words(r), part(r, "detail")])).toEqual([["News in Needs you", "Add 2 tasks, x1"]]));
    expect(store.attentionCount).toBe(0);
    const press = () => noticeRows(el)[0].querySelector("button")!.click();
    press();
    await vi.waitFor(() => expect(nav.go).toHaveBeenLastCalledWith("today"));
    expect([cardToShow(), todayTab()]).toEqual(["changes:r2", "needs"]);

    setCardToShow(null);
    await followClicked(store, nav, "/a1/settings/ai?workflow=w1");
    expect(cardToShow()).toBe("changes:r2");

    setCardToShow(null);
    for (const id of ["x1", "x2", "x3"]) await ai.fetch(`https://s/api/v1/ai/actions/${id}/reject`, { method: "POST", headers: { Authorization: "Bearer tok" } });
    press();
    await vi.waitFor(() => expect(nav.go).toHaveBeenLastCalledWith("workflows?workflow=w1&run=r2"));
    expect(cardToShow()).toBeNull();
  });

  it("words a reminder as past once its event has started, below what needs the person, uncounted and still unread", async () => {
    const opened = Date.parse("2026-12-22T14:31:00Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(opened);
    onTestFinished(() => now.mockRestore());
    const ago = (minutes: number) => new Date(opened - minutes * 60_000).toISOString();
    const reminder = (id: string, title: string, minutes: number, starts_at?: string, ends_at?: string) => ({ id, kind: "event_reminder", title, body: "Starts at 14:30", path: "/a1/today", read_at: null, created_at: ago(minutes), ...(starts_at ? { data: { starts_at, ends_at } } : {}) });
    const server = fakeServer({ preferences: { timezone: "UTC", time_format: "12h" }, notifications: [
      // It has ended, so it is among the read ones.
      reminder("e5", "Breakfast", 90, ago(80), ago(50)),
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
    const rows = () => noticeRows(el).map((r) => [words(r), part(r, "detail"), unread(r)]);
    expect(rows()).toEqual([
      ["Review", "Starts at 2:32 pm", true], ["Dentist", "Starts at 14:30", true], ["Inbox sort Failed", undefined, true],
      ["Standup", "Was due to start at 2:30 pm", true], ["Lunch", "Was due to start at 14:30", true]
    ]);
    expect([store.unreadCount, store.attentionCount]).toEqual([6, 3]);

    // Two more start while the list is open: their rows stay where they are.
    const focused = el.querySelector<HTMLElement>("button.uc-notice-line")!;
    focused.focus();
    now.mockReturnValue(opened + 2 * 60_000);
    await store.markNotification("e3");
    expect(document.activeElement).toBe(focused);
    expect(rows()).toEqual([
      ["Review", "Was due to start at 2:32 pm", true], ["Dentist", "Was due to start at 14:30", true], ["Inbox sort Failed", undefined, true],
      ["Lunch", "Was due to start at 14:30", true]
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
    expect(noticeRows(el).map((r) => [words(r), part(r, "detail")])).toEqual([
      ["Later today", "Starts at 09:00"], ["Tomorrow", "Starts at 09:00 tomorrow"], ["Friday", "Starts at 16:00 on Fri 18"],
      ["Passed", "Was due to start at 01:30"], ["Passed yesterday", "Was due to start at 23:00 yesterday"],
      ["Untimed", "Due today"], ["Inbox sort Failed", undefined],
      ["Old", "Starts at 02:43"], ["Older", "Was due to start at 02:43"]
    ]);
    expect(store.attentionCount).toBe(9);
  });

  it("gives Changes one line for each run and one a day for a client's saves, folds its calls of one kind into a line that opens to each with its Undo, and leaves out the member's own and sent notifications", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-22T14:00:00Z"));
    onTestFinished(() => now.mockRestore());
    const at = "2026-12-22T10:00:00Z";
    const action = (id: string, tool: string, summary: string, title: string) => ({ id, tool, summary, arguments: { title }, status: "applied", error: null, remote: false, server: null, undoable: false, client: null });
    const sent = (id: string) => action(id, "notify_me", "Send notification “Bins tonight”", "Bins tonight");
    const receipt = (id: string, actions: object[], kind = "workflow", name = "Evening") => ({ id, at, writer: { kind, name, extension_id: null }, count: actions.length, items: [], actions });
    const saved = (id: string, kind: string, name: string, record: string, day = "2026-12-22") => ({ id, at: `${day}T09:00:00Z`, writer: { kind, name, extension_id: null }, count: 1, actions: [],
      items: [{ record_type: "Page", record_id: record, action: "updated", title: record, present: true }] });
    const call = (id: string, title: string, tool = "tasks_create", summary = `Add task “${title}”`) => receipt(`a:${id}`, [{ ...action(id, tool, summary, title), undoable: true }], "mcp", "Claude");
    const server = fakeServer({ preferences: { timezone: "UTC" }, activity: [
      // More of the member's own than the panel asks for.
      ...Array.from({ length: 50 }, (_, i) => saved(`c:own${i}`, "you", "Kim", "Mine")),
      call("x4", "Buy milk"), call("x5", "Post parcel"), call("x6", "Garden", "notes_create", "Create “Garden”"),
      receipt("a:1", [sent("x1")]),
      receipt("a:2", [sent("x2"), action("x3", "tasks_create", "Add task “Take bins out”", "Take bins out")]),
      saved("c:1", "mcp", "Claude", "Plans"), saved("c:3", "mcp", "Claude", "Plans"), saved("c:4", "mcp", "Claude", "Trip"),
      saved("c:5", "mcp", "Claude", "Plans", "2026-12-21")
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    expect(el.textContent).toContain("Nothing waiting");
    openChanges(el);
    await vi.waitFor(() => expect(noticeRows(el).map((r) => [words(r), part(r, "when")])).toEqual([
      ["Claude added 2 tasks", "4 h ago"], ["Claude added note Garden", "4 h ago"],
      ["Evening added task Take bins out", "4 h ago"], ["Claude updated 2 notes", "5 h ago"], ["Claude updated note Plans", "Mon 21 Dec"]
    ]));
    expect(part(noticeRows(el)[0], "detail")).toBe("Buy milk, Post parcel");
    noticeRows(el)[0].querySelector("button")!.click();
    expect(noticeRows(el).slice(0, 4).map((r) => [words(r), buttonIn(r, "Undo")?.getAttribute("aria-label")])).toEqual([
      ["Claude added 2 tasks", undefined], ["Buy milk", "Undo added task Buy milk"], ["Post parcel", "Undo added task Post parcel"],
      ["Claude added note Garden", "Undo Claude, added note Garden"]
    ]);
  });

  it("asks whether a workflow may save without asking as a question under Waiting, with Undo on either answer, and takes one answer at a time", async () => {
    const offer = { id: "o1", tool: "workflows_set_level", arguments: { workflow: "w1", level: "auto", before: "ask" }, workflow_name: "Close-out",
      summary: "You accepted all of Close-out's changes 6 times in 2 weeks. Let it save without asking?" };
    const ai = fakeAi(fakeServer({ activity: [{ id: "a:1", at: "2026-12-22T10:00:00Z", writer: { kind: "workflow", name: "Close-out", extension_id: null }, count: 1, items: [], actions: [{ ...offer, status: "proposed" }] }] }), [offer], { saved: true });
    let held: Promise<void> | undefined;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/ai/actions/batch")) await held;
      return ai.fetch(url, init);
    } });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    await vi.waitFor(() => expect(noticeRows(el).map((r) => [words(r), part(r, "detail")])).toEqual([["Let Close-out save without asking?", "You accepted its last 6 sets of changes"]]));

    buttonIn(el, "Dismiss")!.click();
    await vi.waitFor(() => expect(noticeRows(el)).toEqual([]));
    await undoLast();
    await vi.waitFor(() => expect(buttonIn(el, "Turn on Auto")).toBeDefined());
    // It is no change of the workflow's.
    openChanges(el);
    await vi.waitFor(() => expect(el.textContent).toContain("No changes by others"));
    el.querySelector<HTMLButtonElement>("[role=tab][data-tab=waiting]")!.click();
    let release!: () => void;
    held = new Promise((done) => { release = done; });
    buttonIn(el, "Turn on Auto")!.click();
    buttonIn(el, "Turn on Auto")!.click();
    buttonIn(el, "Dismiss")!.click();
    await wait(10);
    expect([buttonIn(el, "Turn on Auto"), buttonIn(el, "Dismiss")].map((b) => b!.getAttribute("aria-disabled"))).toEqual(["true", "true"]);
    expect(document.getElementById("note")?.textContent ?? "").not.toContain("saves without asking");
    release();
    await vi.waitFor(() => expect(noticeRows(el)).toEqual([]));
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Close-out saves without asking"));
    await undoLast();
    expect(ai.requests.filter((r) => r.path === "/ai/actions/batch").map((r) => [r.body.decision, r.body.ids])).toEqual([["skip", ["o1"]], ["reopen", ["o1"]], ["accept", ["o1"]], ["undo", ["o1"]]]);
  });

  it.each([["Turn on Auto", "away"], ["Turn on Auto", "away and back"]])("after %s is pressed and the workspace switched %s, shows the notice with Undo only in its own workspace", async (label, where) => {
    const offer = { id: "o1", tool: "workflows_set_level", arguments: { workflow: "w1", level: "auto", before: "ask" }, workflow_name: "Close-out",
      summary: "You accepted all of Close-out's changes 6 times in 2 weeks. Let it save without asking?" };
    const server = fakeServer({});
    server.me.accounts.push({ id: "a2", name: "Work" });
    const ai = fakeAi(server, [offer], { saved: true });
    const sent: (string | null)[] = [];
    let release = () => {};
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/ai/actions/batch")) {
        sent.push(new Headers(init?.headers).get("X-Aquamarine-Account"));
        await new Promise<void>((done) => { release = done; });
      }
      return ai.fetch(url, init);
    } });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={{ go: vi.fn(), task: vi.fn() } as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    await vi.waitFor(() => expect(buttonIn(el, label)).toBeDefined());
    clearNote();
    buttonIn(el, label)!.click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await store.switchWorkspace("a2");
    if (where === "away and back") await store.switchWorkspace("a1");
    release();
    await wait(30);
    const note = document.getElementById("note");
    if (where === "away and back") expect(note!.textContent).toContain("Close-out saves without asking");
    else expect(!note || note.hidden).toBe(true);
    if (where === "away") await undoLast();
    expect(sent).toEqual(["a1"]);
  });

  it("undoes a run's changes from its line under Changes, which keeps the focus, says only what the server undid, and lists what a sync brings", async () => {
    const add = { id: "x1", tool: "tasks_create", summary: "Add task “Take bins out”", arguments: { title: "Take bins out" }, undoable: true };
    const server = fakeServer({});
    const ai = fakeAi(server, [add], { saved: true });
    let refused = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
      if (refused && String(init?.body).includes('"undo"')) return new Response(JSON.stringify({ results: [{ id: "x1", status: 409, error: "The task changed since." }] }), { headers: { "Content-Type": "application/json" } });
      return ai.fetch(url, init);
    } });
    await store.refresh();
    await vi.waitFor(() => expect(store.ai.proposals).toHaveLength(1));
    const [proposed] = store.ai.proposals;
    await store.ai.bulk("test", [proposed], "apply");
    server.state.activity.push({ id: "a:1", at: "2026-12-22T10:00:00Z", writer: { kind: "workflow", name: "Evening", extension_id: null }, count: 1, items: [], actions: [store.ai.latest(proposed)] });
    const nav = { go: vi.fn(), task: vi.fn() };
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav as unknown as Nav} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    openChanges(el);
    await vi.waitFor(() => expect(buttonIn(el, "Undo")).toBeDefined());
    const line = el.querySelector<HTMLButtonElement>("button.uc-notice-line")!;
    expect(buttonIn(el, "Undo")!.getAttribute("aria-label")).toBe("Undo Evening, added task Take bins out");
    buttonIn(el, "Undo")!.click();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("The task changed since."));
    expect(part(noticeRows(el)[0], "detail")).toBeUndefined();
    refused = false;
    buttonIn(el, "Undo")!.focus();
    buttonIn(el, "Undo")!.click();
    await vi.waitFor(() => expect(buttonIn(el, "Undo")).toBeUndefined());
    expect(server.state.tasks.some((t: { title: string }) => t.title === "Take bins out")).toBe(false);
    expect(part(noticeRows(el)[0], "detail")).toBe("Undone");
    expect(document.activeElement).toBe(line);
    line.click();
    expect(nav.go).toHaveBeenCalledWith("activity/receipt/a%3A1");

    // Another device's save arrives while the panel is open.
    const task = { id: "t9", title: "Water plants", status: "inbox", position: 9, tags: [] };
    server.state.activity.unshift({ id: "c:9", at: "2026-12-22T11:00:00Z", writer: { kind: "mcp", name: "Claude", extension_id: null }, count: 1, actions: [], items: [{ record_type: "Task", record_id: "t9", action: "created", fields: [], title: "Water plants", present: true }] });
    server.state.tasks.push(task);
    server.change("Task", task, "created");
    await store.sync();
    await vi.waitFor(() => expect(noticeRows(el).map(words)).toContain("Claude added task Water plants"));
  });

  it("shows a notification with nowhere to go as text with its own Mark read", async () => {
    const server = fakeServer({ notifications: [{ id: "n3", kind: "other", title: "Report ready", body: null, path: "/a1/report", read_at: null, created_at: "2026-11-02T09:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);

    const row = noticeRows(el)[0];
    expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Mark read"]);
    row.querySelector<HTMLElement>(".uc-notice-line")!.click();
    await wait(10);
    expect(store.unreadCount).toBe(1);

    buttonIn(row, "Mark read")!.click();
    await wait(10);
    expect(store.unreadCount).toBe(0);
    expect(el.querySelector(".uc-notice button")).toBeNull();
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
    const back = () => buttonIn(el, "Back to Ask");
    await vi.waitFor(() => expect(back()).toBeDefined());
    back()!.click();
    await vi.waitFor(() => expect(server.state.workflows[0].level).toBe("ask"));
    await vi.waitFor(() => expect(back()).toBeUndefined());
    await undoLast();
    await vi.waitFor(() => expect(server.state.workflows[0].level).toBe("auto"));
    // Reading the notice doesn't take the answer away while Auto is on.
    openChanges(el);
    await vi.waitFor(() => expect(back()).toBeDefined());
    expect(store.unreadCount).toBe(0);
    back()!.focus();
    back()!.click();
    await vi.waitFor(() => expect(back()).toBeUndefined());
    expect(server.state.workflows[0].level).toBe("ask");
    expect(document.activeElement).toBe(el.querySelector("button.uc-notice-line"));
  });
});

describe("a workflow_limited notification", () => {
  const claude = { id: "d2", kind: "device", name: "Claude", user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-01T10:00:00Z", current: false, scopes: ["read:tasks", "write:tasks"] };
  type Starter = { client: { id: string; name: string } } | { integration: { provider: string; name: string } };
  const limitedNote = (unreached: string[], starter: Starter) => ({
    id: "n1", kind: "workflow_limited", title: `${"client" in starter ? starter.client.name : starter.integration.name} started Tidy tasks with limited reach`, body: "It could not reach notes.", path: "/a1/settings/ai?workflow=w1",
    read_at: null, created_at: "2026-12-09T09:00:00Z", waits: true, data: { workflow_id: "w1", ...starter, unreached }
  });
  async function popover(unreached: string[], starter: Starter = { client: { id: "d2", name: "Claude" } }) {
    const server = fakeServer({
      notifications: [limitedNote(unreached, starter)],
      devices: [claude],
      workflows: [{ id: "w1", name: "Tidy tasks", instructions: "Tidy", fetches: true, remote_server_ids: [], enabled: true, failures: 0, starts: [], conditions: null, last_run: null, writers: [{ id: "d2", name: "Claude", scopes: "read:tasks, write:tasks", full_access: false }], full_access_clients: [] }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    await vi.waitFor(() => expect(part(noticeRows(el)[0], "detail")).toContain("can only reach"));
    const answer = (text: string) => buttonIn(el, text);
    const confirmButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text)!;
    const puts = () => server.state.requests.filter((r) => r.method === "PUT").map((r) => [r.path, r.body]);
    return { server, store, el, nav, dispose, answer, confirmButton, puts };
  }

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
    expect(part(noticeRows(el)[0], "detail")).toBe("Started by Claude, which can only reach tasks. It ran without web pages, remote servers or your Behaviour instructions.");
    answer("Keep limited")!.click();
    await vi.waitFor(() => expect(store.unreadCount).toBe(0));
    expect(puts()).toEqual([["/workflows/w1/clients/d2", { access: "limited" }]]);
    expect(document.querySelector(".confirm")).toBeNull();
    dispose();
  });

  it("names a connected account's reach, warns that it brings in others' text, and answers through its own route", async () => {
    const { server, store, el, answer, confirmButton, puts, dispose } = await popover(["notes"], { integration: { provider: "todoist", name: "Todoist" } });
    const row = noticeRows(el)[0];
    expect([words(row), part(row, "detail")]).toEqual(["Tidy tasks Limited access", "Started by Todoist, which can only reach tasks."]);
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
    const row = () => noticeRows(el).find((r) => words(r) === "Crash reports are off");
    const button = (label: string) => buttonIn(row()!, label)!;
    onTestFinished(() => { dispose(); store.stop(); localStorage.clear(); });
    return { server, store, nav, row, button };
  };

  it("asks as one unread notification, and Turn on answers it, which takes it away", async () => {
    const { server, store, row, button } = await show({});
    expect(store.unreadCount).toBe(1);
    expect(unread(row()!)).toBe(true);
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
    expect(unread(row()!)).toBe(false);
    expect(button("Turn on")).toBeDefined();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { activityScreen } from "../src/screens/activity";
import { currentRoute } from "../src/merged_routes";
import type { Nav } from "../src/screens/shell";
import type { Receipt } from "../src/activity";
import { notice } from "../src/notify";

const now = Date.now();
const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const note = (n: number): Receipt => ({
  id: `c:${n}`, at: at(n), writer: { kind: "workflow", name: "Sort", extension_id: null }, count: 1,
  items: [{ record_type: "Page", record_id: `p${n}`, action: "updated", fields: ["body"], title: `Note ${n}`, present: true }], actions: []
});
const added: Receipt = {
  id: "c:0", at: at(0), writer: { kind: "you", name: null, extension_id: null }, count: 1,
  items: [{ record_type: "Task", record_id: "t1", action: "created", fields: [], title: "Call the bank", present: true }], actions: []
};
const aiRun: Receipt = {
  id: "a:r1", at: at(1), writer: { kind: "ai", name: null, extension_id: null }, count: 1, items: [],
  actions: [{ id: "x1", run_id: "r1", tool: "tasks_create", summary: "Add task “Book the venue”", arguments: { title: "Book the venue" }, status: "applied", error: null, remote: false, server: null, undoable: false, client: null } as never]
};

async function open(activity: Receipt[], path: string[] = []) {
  const server = fakeServer({ activity, tasks: [{ id: "t1", title: "Call the bank", status: "inbox" }] });
  const session = memoryStorage();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch, session });
  await store.refresh();
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() } as unknown as Nav;
  const screen = activityScreen(store, nav, path);
  document.body.append(screen.el);
  onTestFinished(() => { screen.dispose?.(); screen.el.remove(); store.stop(); });
  const rows = () => [...screen.el.querySelectorAll<HTMLElement>(".uc-receipt-item")];
  const asked = () => server.state.requests.filter((r: { path: string }) => r.path === "/activity").map((r: { query: string }) => r.query);
  return { server, store, session, nav, el: screen.el, rows, asked };
}

const words = (row: HTMLElement) => row.querySelector(".name")!.textContent!.replace(/\s+/g, " ").trim();
const buttons = (row: HTMLElement) => [...row.querySelectorAll(".uc-act button")].map((b) => b.textContent);

describe("Activity", () => {
  it("names each writer and record, offers Undo only where it can work, and loads the next page", async () => {
    const told: Receipt = { ...aiRun, id: "a:r2", writer: { kind: "workflow", name: "Printer", extension_id: null },
      actions: [{ ...aiRun.actions[0], id: "x2", tool: "notify_me", summary: "Notify you: “Badges are printed”", arguments: { title: "Badges are printed" } }] };
    const { rows, el, asked } = await open([added, aiRun, told, ...Array.from({ length: 49 }, (_, i) => note(i + 2))]);
    await vi.waitFor(() => expect(rows()).toHaveLength(50));
    expect(rows().slice(0, 4).map((r) => [words(r), buttons(r)])).toEqual([
      ["You Added task Call the bank", ["Undo"]],
      // Applied but not undoable: nothing to press, and the line names the record.
      ["AI Added task Book the venue", []],
      ["Printer Sent notification Badges are printed", []],
      ["Sort Updated note Note 2", []]
    ]);
    expect(rows()[3].querySelector(".snippet")!.textContent).toBe("Workflow, changed text");
    [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Show more")!.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(52));
    expect(asked()).toEqual(["?limit=50", "?after=c%3A48&limit=50"]);
    expect(el.textContent).not.toContain("Show more");
  });

  it("brings a deleted task back on Undo and links its name again", async () => {
    const gone = (id: string, title: string) => ({ record_type: "Task", record_id: id, action: "deleted" as const, fields: [], title, present: false });
    const deleted: Receipt = { ...added, writer: { kind: "member", name: "Sam", extension_id: null }, count: 2, items: [gone("t3", "Look up the number"), gone("t2", "Call the vet")], restore: [gone("t2", "Call the vet")] };
    const { rows, server } = await open([deleted]);
    await vi.waitFor(() => expect(rows().map((r) => [words(r), buttons(r)])).toEqual([["Sam Deleted task Call the vet", ["Undo"]]]));
    expect(rows()[0].querySelector("a")).toBeNull();
    rows()[0].querySelector<HTMLButtonElement>(".uc-act button")!.click();
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual([]));
    expect(rows()[0].querySelector("a")!.textContent).toBe("Call the vet");
    expect(server.state.requests.filter((r: { method: string }) => r.method === "POST").map((r: { path: string }) => r.path)).toEqual(["/tasks/t2/restore"]);
  });

  it("puts a deleted collection back on Undo, and says what a task came back without", async () => {
    const gone = (record_type: string, id: string, title: string, more = {}) => ({ record_type, record_id: id, action: "deleted" as const, fields: [], title, present: false, ...more });
    const line = (id: string, item: ReturnType<typeof gone>): Receipt => ({ ...added, id, items: [item], restore: [item] });
    const { rows, server, nav } = await open([line("c:2", gone("Collection", "i1", "Lent books", { extension_id: "own-0a1b2c3d" })), line("c:1", gone("Task", "t2", "Call the vet"))]);
    await vi.waitFor(() => expect(rows().map((r) => [words(r), buttons(r)])).toEqual([["You Deleted collection Lent books", ["Undo"]], ["You Deleted task Call the vet", ["Undo"]]]));
    rows()[0].querySelector<HTMLButtonElement>(".uc-act button")!.click();
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual([]));
    rows()[0].querySelector<HTMLElement>("a")!.click();
    expect(nav.go).toHaveBeenCalledWith("ext/own-0a1b2c3d");
    server.state.leftOut = ["project_id", "tags"];
    rows()[1].querySelector<HTMLButtonElement>(".uc-act button")!.click();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Undone, except its project and tags"));
    expect(server.state.requests.filter((r: { method: string }) => r.method === "POST").map((r: { path: string }) => r.path)).toEqual(["/collections/own-0a1b2c3d/restore", "/tasks/t2/restore"]);
  });

  it("asks the server again for one writer or the words searched", async () => {
    const { rows, el, asked } = await open([added, aiRun, note(2)]);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "AI")!.click();
    await vi.waitFor(() => expect(rows().map(words)).toEqual(["AI Added task Book the venue"]));
    const search = el.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "bank";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(el.textContent).toContain("Nothing matches"));
    expect(search.isConnected).toBe(true);
    [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "While you were away")!.click();
    await vi.waitFor(() => expect(asked()).toHaveLength(4));
    expect(asked().slice(1)).toEqual(["?writer=ai&limit=50", "?writer=ai&q=bank&limit=50", "?writer=ai&q=bank&limit=50&away=1"]);
  });

  const three: Receipt = { ...added, count: 3, items: ["t1", "s1", "t2"].map((record_id) => ({ ...added.items[0], record_id })) };
  it.each([
    ["one added task", added, false, []],
    ["one added task that another device gave a subtask", added, true, ["t1", "s1", "mine", "t2"]],
    ["tasks added with a subtask", three, false, []],
    ["tasks added with a subtask, one of which another device gave another", three, true, ["t1", "s1", "mine"]],
    ["the same with the subtasks not on this device", three, true, ["t1", "s1", "mine"], false]
  ])("deletes on Undo no subtask that the receipt didn't make: %s", async (_, receipt, given, left, loaded = true) => {
    const { rows, store, server } = await open([receipt]);
    const refused = vi.fn();
    store.addEventListener("refused", (e) => refused((e as CustomEvent<string>).detail));
    if (receipt === three || given) server.state.tasks.push({ id: "s1", title: "Find the card", status: "inbox", parent_id: "t1" });
    if (loaded) await store.loadSubtasks("t1");
    if (given) server.state.tasks.push({ id: "mine", title: "Mine", status: "inbox", parent_id: "t1" });
    if (receipt === three || given) server.state.tasks.push({ id: "t2", title: "Pay rent", status: "inbox" });
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual(["Undo"]));
    rows()[0].querySelector<HTMLButtonElement>(".uc-act button")!.click();
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual([]));
    expect(document.getElementById("note")!.textContent).toContain(receipt === three ? "Deleted 3 records" : "Deleted Call the bank");
    await store.saveNow(true);
    await store.flush();
    expect(server.state.tasks.map((t: { id: string }) => t.id)).toEqual(left);
    expect(refused.mock.calls).toEqual(given ? [["This was edited after the change, so undo would lose that edit."]] : []);
    expect(store.tasks.has("t1")).toBe(given);
  });

  it.each([
    ["offline", ["t1", "s1", "t2"]],
    ["after a reload", ["t1", "s1", "t2"]],
    ["while a task can't be read", ["t1", "s1", "t2"]],
    ["offline, with the subtask first", ["s1", "t1", "t2"]]
  ])("keeps on Undo a subtask this device doesn't have with its task that stays: %s", async (how, ids) => {
    const tasks = () => server.state.tasks.map((t: { id: string }) => t.id);
    const opened = await open([{ ...three, items: ids.map((record_id) => ({ ...added.items[0], record_id })) }]);
    const { rows, server } = opened;
    let { store } = opened;
    server.state.tasks.push({ id: "s1", title: "Find the card", status: "inbox", parent_id: "t1" }, { id: "mine", title: "Mine", status: "inbox", parent_id: "t1" }, { id: "t2", title: "Pay rent", status: "inbox" });
    const fetch: typeof server.fetch = async (url: string, init: { method?: string } = {}) => (
      how === "while a task can't be read" && (init.method ?? "GET") === "GET" && /\/tasks\/[^/]+$/.test(new URL(url).pathname) ? Response.json({ error: "internal error" }, { status: 500 }) : server.fetch(url, init));
    store.api.fetch = fetch;
    const told: string[] = [];
    const listen = () => store.addEventListener("refused", (e) => told.push((e as CustomEvent<string>).detail));
    listen();
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual(["Undo"]));
    server.state.down = how !== "while a task can't be read";
    rows()[0].querySelector<HTMLButtonElement>(".uc-act button")!.click();
    await vi.waitFor(() => expect(buttons(rows()[0])).toEqual([]));
    await store.saveNow(true);
    if (how === "after a reload") {
      store.stop();
      store = new Store(store.storage, { fetch, session: opened.session });
      store.restore();
      onTestFinished(() => store.stop());
      listen();
      await store.refresh().catch(() => {});
    }
    server.state.down = false;
    await store.flush();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(tasks()).toEqual(["t1", "s1", "mine"]);
    expect([...new Set(told)]).toEqual(["This was edited after the change, so undo would lose that edit."]);
  });

  it("keeps its routes when a tab or link opens them, which unknown routes are not", () => {
    expect(["activity", "activity/task/t1"].map((r) => currentRoute(r).route)).toEqual(["activity", "activity/task/t1"]);
  });

  it("opens one receipt from its route, which a notice's View links to", async () => {
    location.hash = "";
    notice({ text: "Added task Book the venue", receipt: aiRun.id });
    const view = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "View")!;
    view.click();
    expect(location.hash).toBe("#/activity/receipt/a%3Ar1");
    await open([added, aiRun], location.hash.slice(2).split("/").slice(1));
    await vi.waitFor(() => expect(document.querySelector(".activity-facts")?.textContent).toContain("AI"));
  });

  it("shows one record's History from its route", async () => {
    const { rows, el, asked, nav } = await open([added, note(2)], ["task", "t1"]);
    await vi.waitFor(() => expect(rows().map(words)).toEqual(["You Added task Call the bank"]));
    expect(el.querySelector("h1")!.textContent).toBe("HistoryCall the bank");
    expect(asked()).toEqual(["?record_type=Task&record_id=t1&limit=50"]);
    [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "All activity")!.click();
    expect(nav.go).toHaveBeenCalledWith("activity");
  });
});

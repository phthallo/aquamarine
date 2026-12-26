// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { DayTray } from "../src/screens/today_tray";
import { encryptPages } from "./account_key_fixture";
import type { Task } from "../src/types";
// The first press and a finished task import these late; loaded here, their
// slow first compile falls in collection.
import "../src/task_lines";

let store: Store | undefined;
afterEach(() => {
  cleanup();
  store?.stop();
  document.getElementById("note")?.remove();
  localStorage.clear();
});

const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
const DAY = "2026-11-03";
const link = (id: string, title = "Buy milk") => `[${title}](aquamarine:aquamarine/task-${id})`;
const task = (attrs: Partial<Task>) => ({ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [], ...attrs });

type Server = ReturnType<typeof fakeServer>;
async function tray(entries: string, { tasks = [] as unknown[], fetch }: { tasks?: unknown[]; fetch?: (server: Server) => typeof globalThis.fetch } = {}) {
  const server = fakeServer({ today: DAY, pages: [{ id: "p1", title: DAY, body: `## Journal\n\n${entries}\n`, updated_at: "2026-11-03T10:00:00Z" }], tasks });
  store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch?.(server) ?? server.fetch });
  await store.refresh();
  render(() => <DayTray store={store!} nav={nav} date={DAY} offset={0} />);
  await vi.waitFor(() => expect(boxes().length).toBeGreaterThan(0));
  await settled();
  return server;
}
const boxes = () => screen.queryAllByRole<HTMLInputElement>("checkbox");
const marks = () => boxes().map((b) => (b.checked ? "x" : " ")).join("");
// Past the loads that follow a change, which end within a few timers.
const settled = async () => { for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r)); await store!.flush(); } };
const saved = (server: Server) => server.state.pages[0].body.slice("## Journal\n\n".length, -1) as string;
const holds = (server: Server, entries: string) => vi.waitFor(async () => { await store!.flush(); expect(saved(server)).toBe(entries); });
const notes = () => document.getElementById("note")?.textContent ?? "";

describe("a box in today's note", () => {
  it("ticks and clears exactly the pressed line among lines that read the same", async () => {
    const entries = [
      "**09:00** - [ ] call mum", "- [ ] call mum", "  * [ ] call mum", "", "**09:30** ![[a.png]]", "a long day", "1. [ ] call mum", "```", "- [ ] call mum", "```", "+ [X] call mum", "2) [ ] call mum"
    ];
    const server = await tray(entries.join("\n"));
    expect(marks()).toBe("    x ");
    const lines = [0, 1, 2, 6, 10, 11];
    for (const [i, line] of lines.entries()) {
      const before = boxes()[i].checked;
      fireEvent.click(boxes()[i].labels![0]);
      expect(boxes()[i].checked).toBe(!before);
      const now = entries.map((text, at) => (at === line ? text.replace(/\[[ X]\]/, before ? "[ ]" : "[x]") : text)).join("\n");
      await holds(server, now);
      await settled();
      fireEvent.click(boxes()[i]);
      await holds(server, before ? now.replace(entries[line].replace("[X]", "[ ]"), entries[line].replace("[X]", "[x]")) : entries.join("\n"));
      await settled();
      entries[line] = entries[line].replace("[X]", "[x]");
    }
  });

  it("draws and ticks lines that end in CRLF, and leaves their ends as they are", async () => {
    const server = await tray("**09:00** plans\r\n- [ ] call mum\r\n- [ ]\r\n- [ ] pay rent\r\n");
    expect(marks()).toBe("   ");
    expect(boxes()[0].labels![0].textContent).toBe("call mum");
    fireEvent.click(boxes()[0]);
    await holds(server, "**09:00** plans\r\n- [x] call mum\r\n- [ ]\r\n- [ ] pay rent\r\n");
  });

  it("keeps the box and its focus through the redraw, and ends as the last of fast presses left it", async () => {
    const server = await tray("**09:00** - [ ] call mum\n- [ ] pay rent");
    const box = boxes()[1];
    box.focus();
    fireEvent.click(box);
    fireEvent.click(box);
    fireEvent.click(box);
    await holds(server, "**09:00** - [ ] call mum\n- [x] pay rent");
    await settled();
    expect(document.activeElement).toBe(box);
    expect(boxes()[1]).toBe(box);
    fireEvent.click(box);
    fireEvent.click(box);
    await settled();
    expect([marks(), saved(server)]).toEqual([" x", "**09:00** - [ ] call mum\n- [x] pay rent"]);
  });

  it("completes the linked task and reopens it", async () => {
    const server = await tray(`**09:00** - [ ] ${link("t1")}`, { tasks: [task({})] });
    fireEvent.click(boxes()[0]);
    await holds(server, `**09:00** - [x] ${link("t1")}`);
    await vi.waitFor(() => expect(server.state.tasks[0].status).toBe("done"));
    expect(notes()).toContain("Task done");
    await settled();
    fireEvent.click(boxes()[0]);
    await holds(server, `**09:00** - [ ] ${link("t1")}`);
    await vi.waitFor(() => expect(server.state.tasks[0].status).toBe("inbox"));
  });

  it.each([
    ["in a list inside a list item", "**09:00** - - [ ] LINK"],
    ["in a numbered list inside a list item, with CRLF", "**09:00** - 1. [ ] LINK\r\n- [ ] pay rent\r"],
    ["after code that ends on its own line", "**09:00** ran\n```ls```\n- [ ] LINK"],
    ["after a fence with a shorter one inside", "**09:00** ran\n````\n```\n````\n- [ ] LINK"]
  ])("ticks a line %s with its task, and Undo clears it", async (_, entries) => {
    const open = entries.replace("LINK", link("t1"));
    const server = await tray(open, { tasks: [task({})] });
    fireEvent.click(boxes()[0]);
    await holds(server, open.replace("[ ]", "[x]"));
    await vi.waitFor(() => expect(server.state.tasks[0].status).toBe("done"));
    await settled();
    expect(boxes()[0].checked).toBe(true);
    [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!.click();
    await vi.waitFor(() => expect(server.state.tasks[0].status).toBe("inbox"));
    await holds(server, open);
    await settled();
    expect(boxes()[0].checked).toBe(false);
  });

  it.each([
    ["is done already", [task({ status: "done" })], "done"],
    ["was deleted", [], undefined],
    ["repeats", [task({ recurrence: "FREQ=WEEKLY" } as Partial<Task>)], "done"]
  ])("ticks the line when its task %s", async (_, tasks, status) => {
    const calls: string[] = [];
    const server = await tray(`**09:00** - [ ] ${link("t1")}`, { tasks, fetch: (s) => (url, init) => { calls.push(String(url)); return s.fetch(url, init); } });
    fireEvent.click(boxes()[0]);
    await holds(server, `**09:00** - [x] ${link("t1")}`);
    await settled();
    expect(server.state.tasks.find((t: { id: string }) => t.id === "t1")?.status).toBe(status);
    expect(calls.filter((c) => c.endsWith("/complete"))).toHaveLength(_ === "repeats" ? 1 : 0);
  });

  it.each([
    ["task is blocked", {}, {}],
    ["subtask is blocked", { parent_id: "t3" }, {}],
    ["subtask is blocked by another subtask", { parent_id: "t3" }, { parent_id: "t3" }]
  ])("leaves the box open and says why when the linked %s", async (_, blocked, blocker) => {
    const entries = `**09:00** - [ ] ${link("t1")}`;
    const server = await tray(entries, { tasks: [task({ blocked_by: ["t2"], ...blocked }), task({ id: "t2", title: "Find the shop", ...blocker }), task({ id: "t3", title: "Shopping" })] });
    // The server lists no subtasks.
    for (const t of server.state.tasks) if (t.parent_id) store!.tasks.delete(t.id);
    fireEvent.click(boxes()[0]);
    await vi.waitFor(() => expect(notes()).toContain("Blocked by Find the shop"));
    await settled();
    expect([marks(), saved(server), server.state.tasks[0].status]).toEqual([" ", entries, "inbox"]);
  });

  it("leaves a subtask open when its line goes while it is read", async () => {
    let answer = () => {};
    const server = await tray(`**09:00** - [ ] ${link("s1")}`, {
      tasks: [task({}), task({ id: "s1", parent_id: "t1" })],
      fetch: (s) => async (url, init) => {
        if (String(url).endsWith("/tasks/s1")) await new Promise<void>((go) => (answer = go));
        return s.fetch(url, init);
      }
    });
    store!.tasks.delete("s1");
    fireEvent.click(boxes()[0]);
    await settled();
    await store!.updatePage("p1", { body: "## Journal\n\n**09:00** plans\n" });
    answer();
    await vi.waitFor(() => expect(notes()).toContain("Not saved: this line changed in the note."));
    await settled();
    expect(server.state.tasks[1].status).toBe("inbox");
  });

  it.each([
    ["an entry", "**08:00** early\n- [ ] water the plants\n\n**09:00** plans\n"],
    ["a line of its entry", "**09:00** plans\n- [ ] water the plants\n"]
  ])("keeps the press on its line when %s comes above while it waits, and a second press on that box follows it", async (_, above) => {
    const answers: (() => void)[] = [];
    const server = await tray(`**09:00** plans\n- [ ] ${link("s1")}\n- [ ] pay rent`, {
      tasks: [task({}), task({ id: "s1", parent_id: "t1" })],
      fetch: (s) => async (url, init) => {
        if (String(url).endsWith("/tasks/s1")) await new Promise<void>((go) => answers.push(go));
        return s.fetch(url, init);
      }
    });
    store!.tasks.delete("s1");
    fireEvent.click(boxes()[0]);
    expect(marks()).toBe("x ");
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const now = `${above}- [ ] ${link("s1")}\n- [ ] pay rent`;
    await store!.updatePage("p1", { body: `## Journal\n\n${now}\n` });
    expect(marks()).toBe(" x ");
    fireEvent.click(boxes()[1]);
    expect(marks()).toBe("   ");
    fireEvent.click(boxes()[1]);
    expect(marks()).toBe(" x ");
    // The second press waits for the first.
    await settled();
    expect(answers).toHaveLength(1);
    answers[0]();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]();
    await holds(server, now.replace("[ ] [Buy", "[x] [Buy"));
    await settled();
    expect([marks(), server.state.tasks[1].status]).toEqual([" x ", "done"]);
  });

  it("keeps what another window wrote meanwhile", async () => {
    const server = await tray("**09:00** - [ ] call mum\n- [ ] pay rent");
    Object.assign(server.state.pages[0], { body: "## Journal\n\n**08:00** early\n\n**09:00** - [ ] call mum\n- [ ] pay the rent\n", updated_at: "2026-11-03T11:00:00Z" });
    fireEvent.click(boxes()[0]);
    await holds(server, "**08:00** early\n\n**09:00** - [x] call mum\n- [ ] pay the rent");
  });

  it("keeps a neighbouring box that another window ticked meanwhile", async () => {
    const server = await tray("**09:00** - [ ] call mum\n- [ ] pay rent");
    Object.assign(server.state.pages[0], { body: "## Journal\n\n**09:00** - [ ] call mum\n- [x] pay rent\n", updated_at: "2026-11-03T11:00:00Z" });
    fireEvent.click(boxes()[0]);
    await holds(server, "**09:00** - [x] call mum\n- [x] pay rent");
    expect(server.state.pages).toHaveLength(1);
  });

  it("saves an open editor's text first, and refuses a line that text took out", async () => {
    const server = await tray("**09:00** - [ ] call mum\n- [ ] pay rent");
    let typed = "**08:00** typed\n\n**09:00** - [ ] call mum\n- [ ] pay rent";
    let unsaved = true;
    store!.addEventListener("editing-note", (e) => { (e as Event & { editing: boolean }).editing ||= unsaved; });
    store!.addEventListener("save-drafts", () => { unsaved = false; void store!.updatePage("p1", { body: `## Journal\n\n${typed}\n` }); });
    fireEvent.click(boxes()[1]);
    await holds(server, typed = typed.replace("[ ] pay", "[x] pay"));
    await settled();

    typed = typed.replace("\n- [x] pay rent", "");
    unsaved = true;
    fireEvent.click(boxes()[1]);
    await vi.waitFor(() => expect(notes()).toContain("Not saved: this line changed in the note."));
    await holds(server, typed);
  });

  it("holds ticks made offline and sends them later", async () => {
    const server = await tray(`**09:00** - [ ] ${link("t1")}\n- [ ] pay rent`, { tasks: [task({})] });
    server.state.down = true;
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await vi.waitFor(() => expect(store!.pages.get("p1")!.body).toContain("- [x] pay rent"));
    await settled();
    expect(marks()).toBe("xx");
    server.state.down = false;
    await store!.sync();
    await holds(server, `**09:00** - [x] ${link("t1")}\n- [x] pay rent`);
    expect(server.state.tasks[0].status).toBe("done");
  });

  it("puts the box back when the server refuses the save", async () => {
    const entries = "**09:00** - [ ] call mum";
    const server = await tray(entries);
    const refused: string[] = [];
    store!.addEventListener("refused", (e) => refused.push((e as CustomEvent<string>).detail));
    server.state.refuse = true;
    fireEvent.click(boxes()[0]);
    expect(marks()).toBe("x");
    await vi.waitFor(() => expect(refused).toEqual(["Title is too long"]));
    await vi.waitFor(() => expect(marks()).toBe(" "));
    expect(saved(server)).toBe(entries);
  });

  it("keeps a box ticked when the note, asked for before the press, arrives after it", async () => {
    let hold: Promise<unknown> | null = null;
    const server = await tray("**09:00** - [ ] call mum", { fetch: (s) => async (url, init) => {
      const answer = await s.fetch(url, init);
      const body = await answer.text();
      if (hold && String(url).endsWith("/pages/p1")) await hold;
      return new Response(body, { status: answer.status });
    } });
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const loading = store!.loadPage("p1");
    await new Promise((r) => setTimeout(r));
    fireEvent.click(boxes()[0]);
    await vi.waitFor(() => expect(store!.pages.get("p1")!.body).toContain("[x]"));
    hold = null;
    const kept: string[] = [];
    store!.addEventListener("change", () => kept.push(store!.pages.get("p1")!.body!));
    release();
    await loading;
    await holds(server, "**09:00** - [x] call mum");
    expect(kept.every((body) => body.includes("[x]"))).toBe(true);
    expect(marks()).toBe("x");
  });

  it("writes nothing once another workspace is open", async () => {
    const server = await tray("**09:00** - [ ] call mum");
    const update = vi.spyOn(store!, "updatePage");
    const stale = vi.spyOn(store!, "stale");
    fireEvent.click(boxes()[0]);
    stale.mockReturnValue(true);
    await new Promise((r) => setTimeout(r, 50));
    stale.mockRestore();
    expect(update).not.toHaveBeenCalled();
    expect([marks(), saved(server), notes()]).toEqual([" ", "**09:00** - [ ] call mum", ""]);
  });

  it("sends a tick in an encrypted note sealed", async () => {
    const server = fakeServer({ today: DAY, pages: [] });
    store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, "## Journal\n\n**09:00** - [ ] call mum\n");
    await store.loadPage(id);
    vi.spyOn(store, "dailyNoteOf").mockImplementation(() => store!.pages.get(id)!);
    render(() => <DayTray store={store!} nav={nav} date={DAY} offset={0} />);
    await vi.waitFor(() => expect(boxes()).toHaveLength(1));
    const before = server.state.pages[0].ciphertext;
    fireEvent.click(boxes()[0]);
    await vi.waitFor(async () => { await store!.flush(); expect(server.state.pages[0].ciphertext).not.toBe(before); });
    expect(JSON.stringify(server.state.pages)).not.toContain("call mum");
    expect((await store.loadPage(id)).body).toBe("## Journal\n\n**09:00** - [x] call mum\n");
  });

  it("only draws the box of an entry whose note can't be changed", async () => {
    await tray("**09:00** - [ ] call mum");
    vi.spyOn(store!, "writeBlockedNow").mockReturnValue("no key");
    store!.changed();
    expect(boxes()[0].disabled).toBe(true);
  });
});

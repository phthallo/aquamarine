// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { suggestSource } from "../src/screens/note_suggestions";
import { openPasteOffers } from "../src/editor/paste_offers";
import type { PasteEditor, PasteRow } from "../src/editor/paste";
import { clearUndo, undoLast } from "../src/notify";
import { wasmReady } from "../src/wasm";
import type { Nav } from "../src/screens/shell";
import type { Sealing } from "../src/sealing";

type Made = { title: string; due_on?: string | null; page_id?: string | null; record_refs?: string[] };
// What paste offers made: the fake server starts with tasks of its own.
const fromNote = (records: Made[]) => records.filter((r) => r.page_id === "p1" || r.record_refs?.includes("aquamarine/note-p1"));

const nav = new Proxy({}, { get: () => vi.fn() }) as unknown as Nav;
const PAGE = { id: "p1", title: "Plans", body: "", updated_at: "2026-12-19T09:00:00Z" };

beforeAll(async () => { await wasmReady; });

// The page screen's real store and suggestion source, over the fake
// server; the editor is the note's Markdown, as both editors give it.
async function setUp(body: string, opts: { sealed?: boolean; title?: string } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T09:00:00Z") });
  const server = fakeServer({ today: "2026-12-19", pages: [{ ...PAGE, title: opts.title ?? PAGE.title, body }] });
  const reads: string[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (new URL(String(url)).pathname.endsWith("/web/read")) {
      reads.push(JSON.parse(String(init.body)).url);
      return new Response(JSON.stringify({ url: "https://example.com/post", untrusted: true, as: "metadata", title: "A post", description: "What it says", site_name: null, image: null, type: null, author: null, published: null, canonical: null }));
    }
    return server.fetch(url, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  if (opts.sealed) store.api.sealing = { encrypts: async () => true, open: async (json: unknown) => json } as unknown as Sealing;
  const dom = document.createElement("div");
  document.body.append(dom);
  const note = { body };
  const editor: PasteEditor = { caret: () => new DOMRect(20, 20, 0, 16), dom: () => dom, body: () => note.body, setBody: (b) => { note.body = b; }, inCode: () => false, focus: () => {} };
  const { suggest, dispose } = createRoot((dispose) => ({ dispose, suggest: suggestSource(store, nav, { pageId: () => "p1", self: () => ["Plans"], open: () => {} }) }));
  const open = (text: string) => openPasteOffers(text, { store, pageId: () => "p1" }, suggest, editor, () => {});
  return { server, store, note, reads, open, done: () => { dispose(); store.stop(); dom.remove(); } };
}

const chips = () => [...document.querySelectorAll<HTMLElement>(".paste-offers [role=radio]")].map((c) => c.textContent);
const pick = (name: string) => {
  const chip = [...document.querySelectorAll<HTMLElement>(".paste-offers [role=radio]")].find((c) => c.textContent === name)!;
  fireEvent.pointerDown(chip);
  fireEvent.click(chip);
};

afterEach(() => {
  clearUndo();
  vi.useRealTimers();
  document.querySelectorAll(".paste-offers").forEach((e) => e.remove());
});

describe("paste offers", () => {
  it("offer each kind beside the text as pasted, which stays picked", async () => {
    const t = await setUp("");
    const row = await t.open("- book flights\n- pack charger\nFlight leaves monday 6am\nhttps://example.com/post");
    expect(chips()).toEqual(["Text", "2 tasks", expect.stringMatching(/^Event · Mon 21/), "Link card"]);
    expect(document.querySelector(".paste-offers [aria-checked=true]")!.textContent).toBe("Text");
    row!.close();
    t.done();
  });

  it("show nothing when the paste offers nothing", async () => {
    const t = await setUp("");
    expect(await t.open("It rained all day and the river was high.")).toBeNull();
    expect(document.querySelector(".paste-offers")).toBeNull();
    t.done();
  });

  it("make the tasks, link their lines, and take both back on Undo", async () => {
    const before = "Trip\n- book flights\n- pack charger tomorrow";
    const t = await setUp(before);
    await t.open("- book flights\n- pack charger tomorrow");
    pick("2 tasks");
    expect(document.querySelector(".paste-offers")).toBeNull();
    await vi.waitFor(() => expect(t.note.body).toMatch(/^Trip\n- \[ \] \[book flights\]\(aquamarine:aquamarine\/task-[^)]+\)\n- \[ \] \[pack charger tomorrow\]\(aquamarine:aquamarine\/task-[^)]+\)$/));
    await t.store.flush();
    expect(fromNote(t.server.state.tasks).map((x) => [x.title, x.due_on ?? null])).toEqual([["book flights", null], ["pack charger", "2026-12-20"]]);

    await undoLast();
    await t.store.flush();
    expect(t.note.body).toBe(before);
    expect(fromNote(t.server.state.tasks)).toEqual([]);
    t.done();
  });

  it("keep on Undo a task and an event edited since, and take back the others", async () => {
    const before = "- book flights\n- pack charger";
    const t = await setUp(before);
    await t.open(before);
    pick("2 tasks");
    await vi.waitFor(() => expect(t.note.body).toContain("task-"));
    await t.store.flush();
    const linked = t.note.body.split("\n");
    const task = fromNote(t.server.state.tasks).find((x) => x.title === "pack charger") as Made & { id: string };
    await t.store.updateTask(task.id, { due_on: "2026-12-22" });
    await undoLast();
    await t.store.flush();
    expect(document.getElementById("note")!.firstChild!.textContent).toBe("Undone, except 1 task edited since.");
    expect(t.note.body).toBe(["- book flights", linked[1]].join("\n"));
    expect(fromNote(t.server.state.tasks).map((x) => x.title)).toEqual(["pack charger"]);

    await t.open("Dentist on Monday at 3pm");
    pick(chips()[1]!);
    await t.store.flush();
    const event = fromNote(t.server.state.events)[0] as Made & { id: string };
    await t.store.calendar("2026-12-21", "2026-12-21");
    await t.store.updateEvent(event.id, { title: "Dentist, bring x-rays" });
    await t.store.flush();
    await undoLast();
    await t.store.flush();
    expect(document.getElementById("note")!.firstChild!.textContent).toBe("This was edited after the change, so undo would lose that edit.");
    expect(fromNote(t.server.state.events).map((e) => e.title)).toEqual(["Dentist, bring x-rays"]);
    t.done();
  });

  it.each([["online", false], ["made offline", true]])("keep on Undo %s a task that another device gave a subtask, with its line", async (_, offline) => {
    const before = "- book flights\n- pack charger";
    const t = await setUp(before);
    await t.open(before);
    pick("2 tasks");
    await vi.waitFor(() => expect(t.note.body).toContain("task-"));
    await t.store.flush();
    const linked = t.note.body.split("\n");
    const task = fromNote(t.server.state.tasks).find((x) => x.title === "pack charger") as Made & { id: string };
    const elsewhere = () => t.server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: task.id });
    if (offline) t.server.state.down = true;
    else elsewhere();
    await undoLast();
    if (offline) {
      expect(t.note.body).toBe(before);
      elsewhere();
      // The try made offline may still be ending.
      await t.store.flush();
      t.server.state.down = false;
      await t.store.flush();
    } else expect(document.getElementById("note")!.firstChild!.textContent).toBe("Undone, except 1 task edited since.");
    expect(t.note.body).toBe(["- book flights", linked[1]].join("\n"));
    expect(t.server.state.tasks.filter((x: { id: string; parent_id?: string }) => x.parent_id === task.id || fromNote([x as never]).length).map((x: Made) => x.title)).toEqual(["pack charger", "Mine"]);
    t.done();
  });

  it("make one task of a line that names several days", async () => {
    const t = await setUp("- pay rent friday, call mum monday\n- milk");
    await t.open("- pay rent friday, call mum monday\n- milk");
    pick("2 tasks");
    await t.store.flush();
    expect(fromNote(t.server.state.tasks).map((x) => x.title)).toEqual([expect.stringMatching(/^pay rent.* call mum monday$/), "milk"]);
    t.done();
  });

  it("make the event on its day, linked to the note, until Undo", async () => {
    const t = await setUp("");
    await t.open("Dentist on Monday at 3pm");
    pick(chips()[1]!);
    await t.store.flush();
    expect(fromNote(t.server.state.events).map((e) => e.title)).toEqual([expect.stringMatching(/^Dentist/)]);
    await undoLast();
    await t.store.flush();
    expect(fromNote(t.server.state.events)).toEqual([]);
    t.done();
  });

  it.each([
    ["2026-12-19", "gym at 5pm", ["Task · Today 17:00"]],
    ["2026-12-21", "gym at 5pm", ["Task · Mon 21 17:00"]],
    ["2026-12-21", "gym today at 5pm", ["Task · Today 17:00"]],
    ["2026-12-21", "call the dentist", []],
    ["2026-12-21", "- milk\n- eggs\nDinner with Sam 7pm", ["2 tasks", "Event · Mon 21 19:00"]],
    ["2026-12-18", "- milk\n- eggs\nDinner with Sam 7pm", ["2 tasks"]],
    ["2026-12-18", "gym at 5pm", []],
    ["2026-12-18", "- gym at 5pm\n- milk", ["Task"]],
    ["2026-12-18", "- gym at 5pm\n- run at 6pm", []]
  ])("in the note of %s, read %j as %j", async (title, text, offers) => {
    const t = await setUp("", { title });
    const row = await t.open(text);
    expect(chips().slice(1)).toEqual(offers);
    row?.close();
    t.done();
  });

  it("read the page only when Link card is picked, and put the address back on Undo", async () => {
    const t = await setUp("See\nhttps://example.com/post");
    await t.open("https://example.com/post");
    expect(t.reads).toEqual([]);
    pick("Link card");
    await vi.waitFor(() => expect(t.note.body).toBe("See\n> [!link|untrusted] [A post](https://example.com/post)\n> What it says"));
    expect(t.reads).toEqual(["https://example.com/post"]);
    await undoLast();
    expect(t.note.body).toBe("See\nhttps://example.com/post");
    t.done();
  });

  it("offer no link card where notes are end-to-end encrypted", async () => {
    const t = await setUp("", { sealed: true });
    const row = await t.open("- milk\n- eggs\nhttps://example.com/post");
    expect(chips()).toEqual(["Text", "2 tasks"]);
    row!.close();
    t.done();
  });

  it("change nothing on Escape or Text", async () => {
    const t = await setUp("- milk\n- eggs");
    const row: PasteRow | null = await t.open("- milk\n- eggs");
    expect(row!.key(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(true);
    expect(document.querySelector(".paste-offers")).toBeNull();
    await t.open("- milk\n- eggs");
    pick("Text");
    expect(document.querySelector(".paste-offers")).toBeNull();
    await t.store.flush();
    expect(fromNote(t.server.state.tasks)).toEqual([]);
    expect(t.note.body).toBe("- milk\n- eggs");
    t.done();
  });

  it("move Tab from the editor to the first offer", async () => {
    const t = await setUp("");
    const row = await t.open("- milk\n- eggs");
    expect(row!.key(new KeyboardEvent("keydown", { key: "Tab" }))).toBe(true);
    expect(document.activeElement?.textContent).toBe("2 tasks");
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    row!.close();
    t.done();
  });
});

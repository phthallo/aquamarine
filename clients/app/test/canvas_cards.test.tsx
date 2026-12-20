// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { Store } from "../src/store";
import type { Nav } from "../src/screens/shell";
import type { AiRun, Page } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { CanvasCard, cardSlot, tapEdits } from "../src/canvas/cards";
import { screen } from "./screen_media";
import { cardFor } from "../src/canvas/cards/drop";
import { cardPage, soleRecord } from "../src/canvas/cards/resolve";
import { PAGE_FIELD, serializeCanvas, type CanvasNode, type FileNode } from "../src/canvas/model";
import CanvasPage from "../src/canvas/canvas_page";

// Counts Markdown renders, the costly part of drawing a card.
const renders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/markdown_render", async (load) => {
  const real = await load<typeof import("../src/markdown_render")>();
  return { ...real, render: (...args: Parameters<typeof real.render>) => { renders.count++; return real.render(...args); } };
});

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const page = (id: string, title: string, extra: Partial<Page> = {}): Page => ({ id, title, tags: [], links: [], ...extra });
const pages = (...list: Page[]) => new Map(list.map((p) => [p.id, p]));
const file = (path: string, extra: Partial<FileNode> = {}): FileNode => ({ id: "n", type: "file", file: path, x: 0, y: 0, width: 400, height: 400, ...extra });

describe("the page a file card shows", () => {
  const work = page("f", "Work", { kind: "folder" });
  const plan = page("p", "Plan", { parent_id: "f" });
  const board = page("c", "Plan", { kind: "canvas" });
  const old = page("o", "Old", { archived_at: "2026-12-01T00:00:00Z" });
  const all = pages(work, plan, board, old);
  it.each([
    ["its id, wherever the path points", file("Elsewhere/Gone.md", { [PAGE_FIELD]: "p" }), "p"],
    ["its path when the id is in the trash", file("Work/Plan.md", { [PAGE_FIELD]: "o" }), "p"],
    ["its path", file("Work/Plan.md"), "p"],
    ["a note with the title its path names, after a move", file("Moved/Plan.md"), "p"],
    ["the canvas, for a .canvas path", file("Plan.canvas"), "c"],
    ["nothing for a trashed note", file("Old.md"), null],
    ["nothing for a title no page has", file("Nope.md"), null],
    ["nothing for an image", file("Plan.png"), null]
  ])("%s", (_, node, id) => {
    expect(cardPage(all, node)?.id ?? null).toBe(id);
  });
});

describe("a text card holding one record", () => {
  it.each([
    ["[Buy milk](aquamarine:aquamarine/task-t1)", { record: "aquamarine/task-t1", label: "Buy milk" }],
    ["  [@Anna](aquamarine:people/r9)\n", { record: "people/r9", label: "@Anna" }],
    ["[a \\[b\\]](aquamarine:aquamarine/note-p1)", { record: "aquamarine/note-p1", label: "a [b]" }],
    ["See [Buy milk](aquamarine:aquamarine/task-t1)", null],
    ["[Buy milk](aquamarine:aquamarine/task-t1) and more", null],
    ["[Site](https://example.com)", null],
    ["Plain text", null]
  ])("%j", (text, want) => {
    expect(soleRecord(text)).toEqual(want);
  });
});

async function mount(node: CanvasNode, options: Record<string, unknown> = {}, editing = false) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const nav = { go: vi.fn(), page: vi.fn(), task: vi.fn(), open: vi.fn(), openTab: vi.fn() } as unknown as Nav;
  const [current, setCurrent] = createSignal(node);
  const [isEditing, setEditing] = createSignal(editing);
  const change = vi.fn((next: CanvasNode) => setCurrent(() => next));
  const slot = cardSlot({ node: current, editing: isEditing, change, stopEditing: () => setEditing(false) });
  const { container, unmount } = render(() => <div class="canvas-card"><CanvasCard store={store} nav={nav} slot={slot} /></div>);
  await wait();
  return { store, server, container, change, current, done: () => { unmount(); store.stop(); } };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("canvas cards", () => {
  it("draws a note card with its title and body, pointed at by its page", async () => {
    const { container, done } = await mount(file("Plan.md", { [PAGE_FIELD]: "p1" }), { pages: [{ id: "p1", title: "Plan", body: "First **step**", tags: [], links: [] }] });
    expect(container.querySelector(".card-note")?.getAttribute("data-ref")).toBe("page:p1");
    expect(container.querySelector(".card-title")?.textContent).toBe("Plan");
    expect(container.querySelector(".card-prose strong")?.textContent).toBe("step");
    done();
  });

  it("keeps a text card's single line breaks, as Obsidian does, but not a note card's", async () => {
    const text = await mount({ id: "t", type: "text", text: "a\nb", x: 0, y: 0, width: 240, height: 120 });
    expect(text.container.querySelector(".card-prose")?.innerHTML).toBe("<p>a<br>b</p>\n");
    text.done();
    const note = await mount(file("Plan.md", { [PAGE_FIELD]: "p1" }), { pages: [{ id: "p1", title: "Plan", body: "a\nb", tags: [], links: [] }] });
    expect(note.container.querySelector(".card-prose br")).toBeNull();
    note.done();
  });

  it("shows a card whose note is gone in the missing style, under the name it had", async () => {
    const { container, done } = await mount(file("Notes/Gone.md", { [PAGE_FIELD]: "nope" }));
    expect(container.querySelector(".card-missing")?.textContent).toBe("Gone");
    done();
  });

  it.each([
    ["fine", "Double-click to write"],
    ["coarse", "Tap to write"]
  ] as const)("asks an empty text card on a %s pointer to be written in the way that pointer opens it", async (pointer, want) => {
    screen(pointer === "coarse" ? 390 : 1440, 844, pointer);
    const { container, done } = await mount({ id: "t", type: "text", text: "", x: 0, y: 0, width: 240, height: 120 });
    expect(container.querySelector(".card-placeholder")?.textContent).toBe(want);
    done();
    vi.unstubAllGlobals();
  });

  it("starts editing a text card from a tap outside the surface, except on its checkbox or record", async () => {
    const { container, done } = await mount({ id: "t", type: "text", text: "[Buy milk](aquamarine:aquamarine/task-t1)", x: 0, y: 0, width: 260, height: 60 });
    const text: CanvasNode = { id: "t", type: "text", text: "Pack", x: 0, y: 0, width: 260, height: 60 };
    expect([
      tapEdits(text, container.querySelector(".card-record")),
      tapEdits(text, container.querySelector(".card-check")),
      tapEdits(text, container.querySelector("a.record-card")),
      tapEdits(file("Plan.md"), container.querySelector(".card-record"))
    ]).toEqual([true, false, false, false]);
    done();
  });

  it("fills a card with the image it names, and shows another attachment as its name", async () => {
    // jsdom has no blob URLs.
    Object.assign(URL, { createObjectURL: () => "blob:beach", revokeObjectURL: () => {} });
    onTestFinished(() => {
      delete (URL as { createObjectURL?: unknown }).createObjectURL;
      delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
    });
    const { container, server, store, done } = await mount(file("Attachments/beach.png"));
    const row = (id: string, name: string, type: string) => ({ id, name, content_type: type, size: 3, sha256: "x", sealed: false, created_at: "2026-12-15T00:00:00Z", bytes: new Uint8Array([1, 2, 3]) });
    server.state.attachments.push(row("a1", "beach.png", "image/png"));
    await store.attachments.load();
    await vi.waitFor(() => expect(container.querySelector<HTMLImageElement>("img.card-image")?.getAttribute("src")).toBe("blob:beach"));
    expect(container.querySelector("img.card-image")?.getAttribute("alt")).toBe("beach.png");
    done();
    const pdf = await mount(file("Ferry.pdf"));
    pdf.server.state.attachments.push(row("a2", "Ferry.pdf", "application/pdf"));
    await pdf.store.attachments.load();
    await vi.waitFor(() => expect(pdf.container.querySelector(".card-file a")?.textContent).toBe("Ferry.pdf"));
    pdf.done();
  });

  it("renders a text card again only when its text or a note it links to changes, not when it moves or the store changes elsewhere", async () => {
    const node: CanvasNode = { id: "t", type: "text", text: "Pack for [[Cabin]]", x: 0, y: 0, width: 260, height: 120 };
    const { container, store, change, current, done } = await mount(node);
    const link = () => container.querySelector(".card-prose a, .card-prose span[class]");
    const before = renders.count;
    // A drag sends a new node on every move.
    for (let x = 1; x <= 5; x++) change({ ...current(), x });
    store.dispatchEvent(new Event("change"));
    await wait();
    expect(renders.count - before).toBe(0);
    const unresolved = link()?.outerHTML;
    store.createPage("Cabin", "Wood stove");
    await wait();
    expect(renders.count - before).toBe(1);
    expect(link()?.outerHTML).not.toBe(unresolved);
    change({ ...current(), text: "Pack for the [[Cabin]]" });
    await wait();
    expect(renders.count - before).toBe(2);
    done();
  });

  it("shows an encrypted note this device cannot read without its title", async () => {
    const { container, done } = await mount(file("Plan.md", { [PAGE_FIELD]: "p1" }), { pages: [{ id: "p1", title: "Plan", locked: true, tags: [], links: [] }] });
    expect(container.querySelector(".card-locked")?.textContent).toBe("Encrypted note");
    expect(container.textContent).not.toContain("Plan");
    done();
  });

  it("completes a task from its card's checkbox", async () => {
    const node: CanvasNode = { id: "n", type: "text", text: "[Buy milk](aquamarine:aquamarine/task-t1)", x: 0, y: 0, width: 260, height: 60 };
    const { container, store, done } = await mount(node);
    expect(container.querySelector(".card-record")?.getAttribute("data-ref")).toBe("task:t1");
    const box = container.querySelector<HTMLButtonElement>(".card-check")!;
    expect(box.getAttribute("aria-label")).toBe("Mark ‘Buy milk’ done");
    box.click();
    await vi.waitFor(() => expect(store.tasks.get("t1")?.status).toBe("done"));
    done();
  });

  it("renames a group in one change when Enter is pressed, and Escape keeps the old name", async () => {
    const group: CanvasNode = { id: "g", type: "group", label: "Ideas", x: 0, y: 0, width: 400, height: 300 };
    const named = await mount(group, {}, true);
    const input = named.container.querySelector<HTMLInputElement>(".card-group-input")!;
    input.value = "Plans";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(named.change).toHaveBeenCalledTimes(1);
    expect(named.current()).toMatchObject({ label: "Plans" });
    named.done();

    const kept = await mount(group, {}, true);
    const field = kept.container.querySelector<HTMLInputElement>(".card-group-input")!;
    field.value = "Plans";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(kept.change).not.toHaveBeenCalled();
    expect(kept.container.querySelector(".canvas-group-label")?.textContent).toBe("Ideas");
    kept.done();
  });
});

describe("dropping on a canvas", () => {
  it("makes a note card centred where it lands, carrying the note's id and path", async () => {
    const { store, done } = await mount(file("x.md"), { pages: [{ id: "f", title: "Work", kind: "folder", tags: [], links: [] }, { id: "p1", title: "Plan", parent_id: "f", tags: [], links: [] }] });
    const node = cardFor(store, { type: "page", page_id: "p1" }, { x: 500, y: 300 }, "c1");
    expect(node).toMatchObject({ type: "file", file: "Work/Plan.md", [PAGE_FIELD]: "p1", x: 300, y: 100, width: 400, height: 400 });
    expect(cardFor(store, { type: "page", page_id: "f" }, { x: 0, y: 0 }, "c1")).toBeNull();
    expect(cardFor(store, { type: "page", page_id: "p1" }, { x: 0, y: 0 }, "p1")).toBeNull();
    done();
  });

  it("makes a task card holding one link to the task", async () => {
    const { store, done } = await mount(file("x.md"));
    expect(cardFor(store, { type: "task", task_id: "t1" }, { x: 130, y: 30 }, null)).toMatchObject({ type: "text", text: "[Buy milk](aquamarine:aquamarine/task-t1)", x: 0, y: 0 });
    expect(cardFor(store, { type: "task", task_id: "gone" }, { x: 0, y: 0 }, null)).toBeNull();
    done();
  });

  it("makes a text card from a dragged answer block, the question in bold above it", async () => {
    const { store, done } = await mount(file("x.md"));
    const thread = store.ai.branch({});
    const run = { id: "r1", prompt: "What's left before *launch*?", status: "done", reply: "", blocks: [{ type: "records", title: "", empty: null, items: [] }, { type: "text", text: "Two tasks: the venue and the slides." }], actions: [], created_at: "" } as unknown as AiRun;
    thread.runs = [run];
    const node = cardFor(store, { type: "answer", run_id: "r1", block: 1 }, { x: 0, y: 0 }, null);
    expect(node).toMatchObject({ type: "text", text: "**What's left before \\*launch\\*?**\n\nTwo tasks: the venue and the slides.", width: 360 });
    expect(node!.x + node!.width / 2).toBe(0);
    expect(cardFor(store, { type: "answer", run_id: "r1", block: 0 }, { x: 0, y: 0 }, null)).toBeNull();
    expect(cardFor(store, { type: "answer", run_id: "gone", block: 1 }, { x: 0, y: 0 }, null)).toBeNull();
    done();
  });

  it("makes cards for records listed in an answer, by their own payload, and none for the canvas itself", async () => {
    const { store, done } = await mount(file("x.md"), { pages: [{ id: "p1", title: "Plan", tags: [], links: [] }] });
    expect(cardFor(store, { type: "record", kind: "task", id: "t1", title: "Old title" }, { x: 130, y: 30 }, null)).toMatchObject({ text: "[Buy milk](aquamarine:aquamarine/task-t1)" });
    expect(cardFor(store, { type: "record", kind: "event", id: "e9", title: "Standup" }, { x: 130, y: 30 }, null)).toMatchObject({ text: "[Standup](aquamarine:aquamarine/event-e9)" });
    expect(cardFor(store, { type: "record", kind: "note", id: "p1", title: "Plan" }, { x: 0, y: 0 }, "c1")).toMatchObject({ type: "file", [PAGE_FIELD]: "p1" });
    expect(cardFor(store, { type: "record", kind: "note", id: "p1", title: "Plan" }, { x: 0, y: 0 }, "p1")).toBeNull();
    done();
  });
});

// A canvas page on a 1600 by 1200 surface, opened fitted to `nodes`.
async function board(nodes: CanvasNode[], pageList: Page[] = []) {
  const proto = HTMLElement.prototype as unknown as { getBoundingClientRect?: () => DOMRect };
  proto.getBoundingClientRect = () => new DOMRect(0, 0, 1600, 1200);
  onTestFinished(() => { delete proto.getBoundingClientRect; });
  const server = fakeServer({ pages: pageList });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const nav = { go: vi.fn(), page: vi.fn(), task: vi.fn(), open: vi.fn(), openTab: vi.fn() } as unknown as Nav;
  const { container, unmount } = render(() => <CanvasPage store={store} nav={nav} pageId="c1" title="Board" body={serializeCanvas({ nodes, edges: [] })} onBody={() => {}} />);
  onTestFinished(() => { unmount(); store.stop(); });
  await wait();
  const label = (id: string) => container.querySelector(`[data-node="${id}"]`)?.getAttribute("aria-label");
  return { store, container, label };
}

describe("cards zoomed out to the title level", () => {
  it("keep their look and lead with the same label as up close, without their bodies", async () => {
    // Fitted across 5000 px, the view opens at about 30%.
    const { container } = await board([
      { id: "a", type: "text", text: "\n## **Pack** the [[Tent|tent]]\n\nRest of the card", x: 0, y: 0, width: 300, height: 200 },
      { id: "b", type: "text", text: "[Milk run](aquamarine:aquamarine/task-t1)", x: 2400, y: 0, width: 260, height: 60 },
      { id: "c", type: "text", text: "Done?", x_aquamarine_shape: "ellipse", color: "4", x: 4700, y: 0, width: 300, height: 200 }
    ]);
    expect(container.querySelector(".canvas-world")?.getAttribute("data-level")).toBe("title");
    const card = (id: string) => container.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
    expect(["a", "b", "c"].map((id) => card(id).querySelector(".card-heading")?.textContent)).toEqual(["Pack the tent", "Buy milk", "Done?"]);
    // The open check of a task not done.
    expect(card("b").querySelector(".card-heading-check")?.classList.contains("done")).toBe(false);
    expect([card("c").dataset.shape, card("c").dataset.color]).toEqual(["ellipse", "4"]);
    expect(container.querySelector(".card-prose, .card-record")).toBeNull();
  });
});

describe("cards for screen readers", () => {
  it("names a card whose note, canvas or file is gone as missing", async () => {
    const { label } = await board([
      file("Notes/Gone.md", { id: "a" }),
      file("Old board.canvas", { id: "b", x: 500 }),
      file("photo.png", { id: "c", x: 1000 }),
      file("Plan.md", { id: "d", y: 500 })
    ], [page("p1", "Plan")]);
    expect([label("a"), label("b"), label("c"), label("d")]).toEqual(["Missing note: Gone", "Missing canvas: Old board", "Missing file: photo.png", "Plan"]);
  });

  it("drops the missing name once the note arrives", async () => {
    const { store, label } = await board([file("Plan.md", { id: "a" })]);
    expect(label("a")).toBe("Missing note: Plan");
    store.createPage("Plan", "");
    await wait();
    expect(label("a")).toBe("Plan");
  });

  it("opens a link card from the keyboard: Tab to it, then Enter", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => opened.mockRestore());
    const { container, label } = await board([{ id: "l", type: "link", url: "https://example.com/a", x: 0, y: 0, width: 400, height: 200 }]);
    expect(label("l")).toBe("Link: https://example.com/a");
    const surface = container.querySelector<HTMLElement>(".canvas-surface")!;
    const key = (k: string) => surface.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    key("Tab");
    key("Enter");
    expect(opened).toHaveBeenCalledWith("https://example.com/a", "_blank", "noopener,noreferrer");
  });
});

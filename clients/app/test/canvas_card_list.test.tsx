// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import type { Nav } from "../src/screens/shell";
import CardList from "../src/canvas/card_list";
import { parseCanvas, serializeCanvas, type Canvas, type CanvasNode } from "../src/canvas/model";
import { fakeServer, memoryStorage } from "./fake_server.js";

const node = (id: string, x: number, y: number, extra: Partial<CanvasNode>): CanvasNode =>
  ({ id, type: "text", text: "", x, y, width: 100, height: 100, ...extra }) as CanvasNode;

const canvas: Canvas = {
  nodes: [
    node("note", 300, 0, { type: "file", file: "Plans.md" }),
    node("first", 0, 10, { text: "# Paint\n\nBuy paint" }),
    node("bad", 0, 400, { type: "link", url: "javascript:alert(1)" }),
    node("group", -20, 180, { type: "group", label: "Later", width: 400, height: 300 }),
    node("site", 0, 220, { type: "link", url: "https://example.com" }),
    node("task", 0, 300, { text: "[Buy milk](aquamarine:aquamarine/task-t1)" }),
    node("gone", 0, 600, { type: "file", file: "Old/Gone.md" })
  ],
  edges: [{ id: "e1", fromNode: "first", toNode: "note" }]
};

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mount(readOnly = false) {
  const server = fakeServer({ pages: [{ id: "p1", title: "Plans", body: "", tags: [], links: [] }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const nav = { go: vi.fn(), page: vi.fn() } as unknown as Nav;
  const [body, setBody] = createSignal(serializeCanvas(canvas));
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <CardList store={store} nav={nav} body={body()} onBody={setBody} readOnly={readOnly} />, host);
  onTestFinished(() => { dispose(); host.remove(); store.stop(); });
  await wait();
  return { host, body, nav };
}

const row = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-node="${id}"]`)!;

describe("canvas card list", () => {
  it("lists the cards in reading order, with a group as a heading before its cards", async () => {
    const { host } = await mount();
    const rows = [...host.querySelectorAll<HTMLElement>(".canvas-list-item")];
    expect(rows.map((r) => r.dataset.node)).toEqual(["first", "note", "group", "site", "task", "bad", "gone"]);
    expect(host.querySelector("h3")?.textContent).toBe("Later");
  });

  it("draws each card as the surface does: Markdown rendered, a task with its checkbox", async () => {
    const { host } = await mount();
    expect(row(host, "first").querySelector(".card-prose h1")?.textContent).toBe("Paint");
    expect(row(host, "first").textContent).not.toContain("#");
    expect(row(host, "task").querySelector(".card-check")?.getAttribute("aria-label")).toBe("Mark ‘Buy milk’ done");
    expect(row(host, "task").textContent).not.toContain("aquamarine:");
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("edits a text card on a tap with the surface's editor, saving without moving cards or dropping connections", async () => {
    // jsdom has no layout; the editor measures the caret after a paste.
    const range = Range.prototype as unknown as { getClientRects?: () => DOMRect[]; getBoundingClientRect?: () => DOMRect };
    range.getClientRects = () => [];
    range.getBoundingClientRect = () => new DOMRect();
    onTestFinished(() => { delete range.getClientRects; delete range.getBoundingClientRect; });
    const { host, body } = await mount();
    row(host, "task").querySelector<HTMLElement>(".card-check")!.click();
    expect(row(host, "task").querySelector(".card-editor")).toBeNull();

    row(host, "first").querySelector<HTMLElement>(".card-prose")!.click();
    const view = await vi.waitFor(() => row(host, "first").querySelector<HTMLElement>(".ProseMirror") ?? Promise.reject(new Error("no editor yet")), { timeout: 3000 });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: (type: string) => (type === "text/plain" ? "Today " : ""), types: ["text/plain"], files: [] } });
    view.dispatchEvent(paste);
    row(host, "first").querySelector(".card-editor")!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    await wait();

    const saved = parseCanvas(body())!;
    const text = (saved.nodes.find((n) => n.id === "first") as { text: string }).text;
    expect(text).not.toBe("# Paint\n\nBuy paint");
    expect(text).toContain("Today");
    expect(saved.nodes.map((n) => [n.id, n.x, n.y])).toEqual(canvas.nodes.map((n) => [n.id, n.x, n.y]));
    expect(saved.edges).toEqual(canvas.edges);
    expect(row(host, "first").querySelector(".card-editor")).toBeNull();
  });

  it("opens a note card's note on a tap, and links only web addresses", async () => {
    const { host, nav } = await mount();
    row(host, "note").click();
    expect(nav.page).toHaveBeenCalledWith("p1");
    expect(row(host, "site").querySelector("a")?.getAttribute("href")).toBe("https://example.com");
    expect(row(host, "bad").querySelector("a")).toBeNull();
    expect(row(host, "bad").textContent).toBe("javascript:alert(1)");
  });

  it("names each card as the surface does, a missing note as missing, and reaches editing and ticking by keyboard", async () => {
    const { host } = await mount();
    const names = Object.fromEntries([...host.querySelectorAll<HTMLElement>(".canvas-list-item[role=group]")].map((r) => [r.dataset.node, r.getAttribute("aria-label")]));
    expect(names).toEqual({ first: "Paint", note: "Plans", site: "Link: https://example.com", task: "Buy milk", bad: "Link: javascript:alert(1)", gone: "Missing note: Gone" });
    expect(row(host, "group").querySelector("h3")?.textContent).toBe("Later");
    expect(row(host, "gone").tabIndex).toBe(-1);

    expect(row(host, "task").querySelector("button.card-check")).not.toBeNull();
    row(host, "first").focus();
    row(host, "first").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(row(host, "first").querySelector(".card-editor")).not.toBeNull());
  });

  it("starts no editor while read only", async () => {
    const { host } = await mount(true);
    row(host, "first").click();
    await wait();
    expect(row(host, "first").querySelector(".card-editor")).toBeNull();
    expect(row(host, "first").textContent).toContain("Buy paint");
  });
});

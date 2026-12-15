import { describe, expect, it, onTestFinished } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import CardList from "../src/canvas/card_list";
import { parseCanvas, serializeCanvas, type Canvas, type CanvasNode } from "../src/canvas/model";

const node = (id: string, x: number, y: number, extra: Partial<CanvasNode>): CanvasNode =>
  ({ id, type: "text", text: "", x, y, width: 100, height: 100, ...extra }) as CanvasNode;

const canvas: Canvas = {
  nodes: [
    node("note", 300, 0, { type: "file", file: "Plans.md", x_aquamarine_page: "p1" }),
    node("first", 0, 10, { text: "Buy paint" }),
    node("bad", 0, 400, { type: "link", url: "javascript:alert(1)" }),
    node("group", -20, 180, { type: "group", label: "Later", width: 400, height: 300 }),
    node("site", 0, 220, { type: "link", url: "https://example.com" })
  ],
  edges: [{ id: "e1", fromNode: "first", toNode: "note" }]
};

function mount(readOnly = false) {
  const [body, setBody] = createSignal(serializeCanvas(canvas));
  const opened: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(() => <CardList body={body()} onBody={setBody} readOnly={readOnly} onOpen={(n) => opened.push(n.id)} />, host);
  onTestFinished(() => { dispose(); host.remove(); });
  return { host, body, opened };
}

describe("canvas card list", () => {
  it("lists the cards in reading order, with a group as a heading before its cards", () => {
    const { host } = mount();
    const rows = [...host.querySelectorAll<HTMLElement>(".canvas-list-item")];
    expect(rows.map((r) => r.dataset.node)).toEqual(["first", "note", "group", "site", "bad"]);
    expect(host.querySelector("h3")?.textContent).toBe("Later");
  });

  it("saves typing in a text card without moving cards or dropping connections, keeping the same field", () => {
    const { host, body } = mount();
    const field = host.querySelector<HTMLTextAreaElement>('[data-node="first"] textarea')!;
    field.value = "Buy blue paint";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const saved = parseCanvas(body())!;
    expect(saved.nodes.find((n) => n.id === "first")).toMatchObject({ text: "Buy blue paint", x: 0, y: 10 });
    expect(saved.nodes.map((n) => [n.id, n.x, n.y])).toEqual(canvas.nodes.map((n) => [n.id, n.x, n.y]));
    expect(saved.edges).toEqual(canvas.edges);
    expect(host.querySelector('[data-node="first"] textarea')).toBe(field);
  });

  it("opens a note card through onOpen, and links only web addresses", () => {
    const { host, opened } = mount();
    host.querySelector<HTMLButtonElement>('[data-node="note"] button')!.click();
    expect(opened).toEqual(["note"]);
    expect(host.querySelector('[data-node="site"] a')?.getAttribute("href")).toBe("https://example.com");
    expect(host.querySelector('[data-node="bad"] a')).toBeNull();
    expect(host.querySelector('[data-node="bad"]')?.textContent).toBe("javascript:alert(1)");
  });

  it("shows text cards without a field while read only", () => {
    const { host } = mount(true);
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector('[data-node="first"]')?.textContent).toBe("Buy paint");
  });
});

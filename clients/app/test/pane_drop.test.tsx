// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { EditorView } from "@codemirror/view";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";

const PAGES = [
  { id: "c1", title: "Board", kind: "canvas", body: JSON.stringify({ nodes: [{ id: "n1", type: "text", text: "Idea", x: -925, y: 0, width: 200, height: 80 }], edges: [] }), updated_at: "2026-11-01T00:00:00Z" },
  { id: "p1", title: "Plan", body: "Draft", updated_at: "2026-11-01T00:00:00Z" }
];

afterEach(() => {
  cleanup();
  localStorage.clear();
  location.hash = "";
});

const find = <T extends Element>(root: ParentNode, selector: string) =>
  vi.waitFor(() => root.querySelector<T>(selector) ?? Promise.reject(new Error(`no ${selector}`)), { timeout: 10000 });

// Drags the sidebar row of `pageId` onto the right edge of the main view,
// which opens it in a pane of its own. jsdom has no layout, so the main
// view's body is given a size and the moves are sent to the elements the
// pointer would be over.
async function dropOnRightEdge(root: HTMLElement, pageId: string) {
  const row = await find<HTMLElement>(root, `.tree-row[data-page-id="${pageId}"]`);
  const body = root.querySelector<HTMLElement>(".main-leaf .leaf-body")!;
  body.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} });
  const pointer = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  row.dispatchEvent(pointer("pointerdown", 10, 10));
  window.dispatchEvent(pointer("pointermove", 30, 30));
  body.dispatchEvent(pointer("pointermove", 950, 400));
  window.dispatchEvent(pointer("pointerup", 950, 400));
  return find<HTMLElement>(root, "section.leaf[data-kind=note] .leaf-body");
}

async function app() {
  const server = fakeServer({ pages: PAGES });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  const { container } = render(() => <App store={store} />);
  await store.refresh();
  return { server, store, container };
}

describe("a note dropped from the sidebar into a pane", () => {
  it("opens a canvas as its board, not as its JSON", async () => {
    const { store, container } = await app();
    const pane = await dropOnRightEdge(container, "c1");
    await find(pane, ".canvas-surface");
    expect(pane.textContent).not.toContain('"nodes"');
    store.stop();
  }, 20000);

  it("opens a note in the editor, and what is typed there saves", async () => {
    const { server, store, container } = await app();
    const pane = await dropOnRightEdge(container, "p1");
    (await find<HTMLButtonElement>(pane, ".mode button[aria-label=Source]")).click();
    const view = EditorView.findFromDOM(await find(pane, ".source-host .cm-editor"))!;
    view.dispatch({ changes: { from: view.state.doc.length, insert: " and more" } });
    await vi.waitFor(() => expect(server.state.pages.find((p: { id: string }) => p.id === "p1").body).toBe("Draft and more"), { timeout: 5000 });
    store.stop();
  }, 20000);
});

describe("a task dragged out of the list in a pane", () => {
  it("opens no pane when it is put back inside the list, and one beside it at the pane's edge", async () => {
    location.hash = "#/tasks/list";
    const { server, store, container } = await app();
    const row = await find<HTMLElement>(container, '.vcard[data-id="t1"]');
    const body = container.querySelector<HTMLElement>(".main-leaf .leaf-body")!;
    body.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800, x: 0, y: 0, toJSON() {} });
    const pointer = (type: string, x: number, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    const dragTo = (x: number) => {
      row.dispatchEvent(pointer("pointerdown", 10, 10));
      window.dispatchEvent(pointer("pointermove", 30, 30));
      body.dispatchEvent(pointer("pointermove", x, 400));
      window.dispatchEvent(pointer("pointerup", x, 400));
    };
    dragTo(800);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelectorAll(".leaf-body")).toHaveLength(1);
    expect(server.state.tasks[0]).toMatchObject({ status: "inbox", position: 1 });
    dragTo(990);
    await find(container, "section.leaf[data-kind=task] .widget-body");
    store.stop();
  }, 20000);
});

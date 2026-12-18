import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { suggestSource } from "../src/screens/note_suggestions";
import { RichEditor } from "../src/screens/rich_editor";
import { SourceEditor } from "../src/screens/source_editor";
import { clearUndo, undoLast } from "../src/notify";
import { wasmReady } from "../src/wasm";
import type { Nav } from "../src/screens/shell";

// Smart paste in both real editors: the paste lands as typed, and a picked
// offer changes the note as an edit of the editor's own.
const nav = new Proxy({}, { get: () => vi.fn() }) as unknown as Nav;

beforeAll(async () => {
  await wasmReady;
  // jsdom lays nothing out; ProseMirror measures the caret to scroll to it.
  const none = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  for (const proto of [Range.prototype, Element.prototype, Text.prototype] as unknown as { getClientRects?: () => DOMRectList; getBoundingClientRect?: () => DOMRect }[]) {
    proto.getClientRects ??= none;
    proto.getBoundingClientRect ??= () => new DOMRect();
  }
});
afterEach(() => {
  clearUndo();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

async function mount(kind: "rich" | "source", start: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T09:00:00Z") });
  const server = fakeServer({ today: "2026-12-19", pages: [{ id: "p1", title: "Trip", body: start, updated_at: "2026-12-19T09:00:00Z" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = document.createElement("div");
  document.body.append(host);
  const [body, setBody] = createSignal(start);
  const paste = { store, pageId: () => "p1" };
  const dispose = createRoot((done) => {
    const suggest = suggestSource(store, nav, { pageId: () => "p1", self: () => ["Trip"], open: () => {} });
    render(() => (kind === "rich"
      ? <RichEditor body={body()} onBody={setBody} exists={() => false} onOpen={() => {}} suggest={suggest} paste={paste} />
      : <SourceEditor body={body()} onBody={setBody} suggest={suggest} paste={paste} />), host);
    return done;
  });
  const content = host.querySelector<HTMLElement>(kind === "rich" ? ".ProseMirror" : ".cm-content")!;
  return { server, store, body, content, done: () => { dispose(); store.stop(); } };
}

// A paste as the browser sends it, with the clipboard's plain text.
function paste(target: HTMLElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: (t: string) => (t === "text/plain" ? text : ""), files: [], types: ["text/plain"], items: [] } });
  target.dispatchEvent(event);
}

const pick = async (name: string) => {
  const chip = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".paste-offers [role=radio]")].find((c) => c.textContent === name);
    if (!found) throw new Error(`no chip ${name}`);
    return found;
  });
  fireEvent.pointerDown(chip);
  fireEvent.click(chip);
};

const LINKED = /- \[ \] \[book flights\]\(aquamarine:aquamarine\/task-[^)]+\)\n- \[ \] \[pack charger\]\(aquamarine:aquamarine\/task-[^)]+\)/;

describe.each(["rich", "source"] as const)("smart paste in the %s editor", (kind) => {
  it("lands as typed, then links each line to its task as one edit Undo takes back", async () => {
    const t = await mount(kind, "");
    t.content.focus();
    paste(t.content, "- book flights\n- pack charger");
    await vi.waitFor(() => expect(t.body()).toContain("pack charger"));
    expect(t.body()).not.toContain("aquamarine:");
    await pick("2 tasks");
    await vi.waitFor(() => expect(t.body()).toMatch(LINKED));
    await t.store.flush();
    expect(t.server.state.tasks.filter((x: { page_id?: string }) => x.page_id === "p1").map((x: { title: string }) => x.title)).toEqual(["book flights", "pack charger"]);

    await undoLast();
    await vi.waitFor(() => expect(t.body()).not.toContain("aquamarine:"));
    expect(t.body()).toContain("book flights");
    t.done();
  });

  it("links the lines as one step of the editor's own undo", async () => {
    const t = await mount(kind, "");
    t.content.focus();
    paste(t.content, "- book flights\n- pack charger");
    await pick("2 tasks");
    await vi.waitFor(() => expect(t.body()).toMatch(LINKED));
    fireEvent.keyDown(t.content, { key: "z", code: "KeyZ", ctrlKey: true });
    await vi.waitFor(() => expect(t.body()).not.toContain("aquamarine:"));
    expect(t.body()).toContain("pack charger");
    t.done();
  });

  it("offers nothing for a paste inside code", async () => {
    const t = await mount(kind, "```\n\n```");
    t.content.focus();
    if (kind === "source") {
      const { EditorView } = await import("@codemirror/view");
      EditorView.findFromDOM(t.content)!.dispatch({ selection: { anchor: 4 } });
    } else {
      const code = t.content.querySelector("pre code, pre")!;
      const range = document.createRange();
      range.setStart(code, 0);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      fireEvent(document, new Event("selectionchange"));
    }
    paste(t.content, "- milk\n- eggs");
    await vi.waitFor(() => expect(t.body()).toContain("eggs"));
    await new Promise((r) => setTimeout(r, 100));
    expect(document.querySelector(".paste-offers")).toBeNull();
    t.done();
  });
});

// @vitest-environment jsdom
// The changes button and the list of changes on a note too narrow for marks
// in its margin (G10).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import NoteMarks from "../src/screens/note_marks";
import { Store } from "../src/store";
import type { Mark, MarksPage } from "../src/editor/marks";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { createState, createView } from "../src/editor/rich";
import { fromMarkdown } from "../src/editor/markdown_doc";

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const mark = (id: string, summary: string, before: string, extra: Partial<Mark> = {}): Mark => ({
  id, run_id: "r1", kind: "change", status: "applied", tool: "notes_update", summary, arguments: {}, before,
  depends_on: [], at: "2026-12-19T02:14:00Z", seen: false, writer: { kind: "workflow", name: "Link gardener" }, ...extra
});

function setup(page: MarksPage, body: string) {
  const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body, tags: [], links: [] }] });
  const sent: { method: string; path: string; body: unknown }[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (path.startsWith("/records/") || path === "/ai/actions/batch") {
      const sentBody = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ method: init.method || "GET", path, body: sentBody });
      if (path === "/ai/actions/batch") return Response.json({ results: (sentBody.ids as string[]).map((id) => ({ id, status: 200 })) });
      return new Response(null, { status: 204 });
    }
    return server.fetch(String(url), init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  const root = document.createElement("div");
  root.innerHTML = `<div class="prose">${body.split("\n\n").map((t) => `<p>${t}</p>`).join("")}</div>`;
  const slot = document.createElement("span");
  document.body.append(root, slot);
  const changed = vi.fn();
  render(() => <NoteMarks store={store} pageId="p1" page={page} body={body} root={root} slot={slot} onSeen={() => {}} onChanged={changed} />);
  return { sent, slot, changed };
}

afterEach(() => { cleanup(); document.body.innerHTML = ""; });

describe("changes on a narrow note", () => {
  const body = "Book the room at Pebblebed\n\nBudget is 400";
  const marks = [
    mark("a", "Linked Pebblebed", "Book the room\n\nBudget is 400"),
    mark("b", "Added the budget line", "Book the room at Pebblebed", { depends_on: [] })
  ];

  it("says how many changes are unseen, and opens a list of them that counts them as seen", async () => {
    const { sent, slot } = setup({ seen_at: null, unseen: 2, marks }, body);
    const button = slot.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("2 unseen changes");
    fireEvent.click(button);
    const dialog = await vi.waitFor(() => { const d = document.querySelector("[role=dialog]"); expect(d).not.toBeNull(); return d!; });
    expect([...dialog.querySelectorAll(".marks-row")].map((r) => r.textContent)).toEqual([
      expect.stringContaining("Link gardener Linked Pebblebed"),
      expect.stringContaining("Link gardener Added the budget line")
    ]);
    expect(sent).toContainEqual(expect.objectContaining({ method: "POST", path: "/records/page/p1/seen" }));
  });

  it("names a line change without the note or line it sits in, so a row says each once", async () => {
    const lines = [
      mark("a", "Link a line of “Trip” to “Pebblebed”", "Book the room at Pebblebed\n\nBudget is 400", { tool: "notes_replace_line" }),
      mark("b", "Edit “Trip”: “Budget is 400”", "Book the room at Pebblebed\n\nBudget is 300", { tool: "notes_replace_line" }),
      mark("c", "Add to “Trip”: “Ask about the deposit”", body, { kind: "suggestion", status: "proposed", tool: "notes_insert_after",
        arguments: { id: "p1", line: "Budget is 400", text: "Ask about the deposit" }, writer: { kind: "agent", name: "Question queue" } }),
      // An append is worded like an insert but is no line edit.
      mark("d", "Add to “Trip”: “Ask about the deposit”", "Book the room at Pebblebed", { tool: "notes_append" })
    ];
    const { slot } = setup({ seen_at: null, unseen: 4, marks: lines }, body);
    fireEvent.click(slot.querySelector("button")!);
    const dialog = await vi.waitFor(() => { const d = document.querySelector("[role=dialog]"); expect(d).not.toBeNull(); return d!; });
    const rows = [...dialog.querySelectorAll(".marks-row")].map((r) => [r.querySelector(".marks-row-text > span")!.textContent,r.querySelector(".marks-row-where")!.textContent]);
    expect(rows.map(([what]) => what).sort()).toEqual([
      "Link gardener Added to “Trip”: “Ask about the deposit”",
      "Link gardener Edited a line",
      "Link gardener Linked a line to “Pebblebed”",
      "Question queue Add a line"
    ]);
    expect(rows).toContainEqual(["Question queue Add a line", "Ask about the deposit"]);
  });

  it("names a daily note's day as the rest of the app shows it", async () => {
    const { slot } = setup({ seen_at: null, unseen: 1, marks: [mark("a", "Edit “2026-12-18”: − 1 line", "Book the room\n\nBudget is 400")] }, body);
    fireEvent.click(slot.querySelector("button")!);
    await vi.waitFor(() => expect(document.querySelector("[role=dialog] .marks-row-text > span")?.textContent).toMatch(/^Link gardener Edited “18 Dec[^”]*”: − 1 line$/));
  });

  it("undoes every change, newest first, from the list", async () => {
    const { sent, slot, changed } = setup({ seen_at: null, unseen: 2, marks }, body);
    fireEvent.click(slot.querySelector("button")!);
    const undo = await vi.waitFor(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Undo all"); expect(b).toBeDefined(); return b!; });
    fireEvent.click(undo);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent.find((s) => s.path === "/ai/actions/batch")!.body).toMatchObject({ ids: ["b", "a"], decision: "undo" });
  });

  it("decides a notes agent's line suggestion from its row, in its own words", async () => {
    const line = (id: string, args: Record<string, unknown>, summary: string) =>
      mark(id, summary, body, { kind: "suggestion", status: "proposed", tool: "notes_replace_line", arguments: { id: "p1", line: "Budget is 400", ...args }, writer: { kind: "agent", name: "Notes" } });
    const cases = [
      { args: { text: "[[Budget]] is 400", link: "Budget", reason: "Close to “Budget”" }, accept: "Link", decision: "accept", notice: "Linked" },
      { args: { text: "Budget is 450", reason: "Newer: Budget agreed (12 Dec)" }, accept: "Update line", decision: "skip", notice: "Ignored" }
    ] as const;
    for (const c of cases) {
      const { sent, slot } = setup({ seen_at: null, unseen: 1, marks: [line("s", c.args, "Update “Budget is 400”")] }, body);
      fireEvent.click(slot.querySelector("button")!);
      const row = await vi.waitFor(() => { const r = document.querySelector(".marks-list li"); expect(r).not.toBeNull(); return r!; });
      expect(row.textContent).toContain(c.args.reason);
      const buttons = [...row.querySelectorAll(".marks-row-actions button")].map((b) => b.textContent);
      expect(buttons).toEqual([c.accept, "Ignore"]);
      fireEvent.click([...row.querySelectorAll<HTMLButtonElement>(".marks-row-actions button")].find((b) => b.textContent === (c.decision === "accept" ? c.accept : "Ignore"))!);
      await vi.waitFor(() => expect(sent.find((s) => s.path === "/ai/actions/batch")?.body).toMatchObject({ ids: ["s"], decision: c.decision }));
      await vi.waitFor(() => expect(document.body.textContent).toContain(c.notice));
      cleanup();
      document.body.innerHTML = "";
    }
  });

  it("keeps the button while a seen suggestion waits, since the note has no margin for its ring", async () => {
    const suggestion = mark("s", "Suggested a budget line", body, { kind: "suggestion", status: "proposed", seen: true });
    const { slot } = setup({ seen_at: "2026-12-19T03:00:00Z", unseen: 0, marks: [suggestion] }, body);
    const button = slot.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Changes");
    fireEvent.click(button);
    await vi.waitFor(() => expect(document.querySelector(".marks-row-actions")?.textContent).toBe("AddDismiss"));
  });});

// A note with room for marks in its margin, shown in the rich editor or the
// reading view.
describe("marks in the margin", () => {
  const body = "Book the room at Pebblebed\n\nBudget is 400";
  const marks = [mark("a", "Link Pebblebed", "Book the room\n\nBudget is 400")];

  function wide(root: HTMLElement) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
      if (this === root) return box(0, 0, 1000, 800);
      if (this.matches(".ProseMirror, .prose")) return box(100, 0, 500, 800);
      const index = [...(this.parentElement?.children ?? [])].indexOf(this);
      return box(100, index * 30, 500, 24);
    });
  }

  afterEach(() => vi.restoreAllMocks());

  it("names each mark by its writer and change, and the rich editor's block is described by it", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const options = { placeholder: "", renderRaw: (s: string) => s, onChange() {}, onSelection() {}, onLinkKey() {}, onOpen() {} };
    const view = createView(root, createState(fromMarkdown(body).doc, options), options);
    wide(root);
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body, tags: [], links: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    render(() => <NoteMarks store={store} pageId="p1" page={{ seen_at: null, unseen: 1, marks }} body={body} root={root} slot={undefined} onSeen={() => {}} onChanged={() => {}} />);
    const dot = await vi.waitFor(() => { const d = document.querySelector<HTMLButtonElement>(".mark-dot"); expect(d).not.toBeNull(); return d!; });
    expect(dot.getAttribute("aria-label")).toBe("Link gardener: Linked Pebblebed");
    const [first, second] = view.dom.children;
    await vi.waitFor(() => expect(first.getAttribute("aria-describedby")).toBe(dot.id));
    expect(dot.id).not.toBe("");
    expect(second.hasAttribute("aria-describedby")).toBe(false);
    view.destroy();
  });

  it("describes the reading view's block by its mark, and stops once the marks go", async () => {
    const root = document.createElement("div");
    root.innerHTML = `<div class="prose">${body.split("\n\n").map((t) => `<p>${t}</p>`).join("")}</div>`;
    document.body.append(root);
    wide(root);
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body, tags: [], links: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const shown = render(() => <NoteMarks store={store} pageId="p1" page={{ seen_at: null, unseen: 1, marks }} body={body} root={root} slot={undefined} onSeen={() => {}} onChanged={() => {}} />);
    const block = root.querySelector("p")!;
    const dot = await vi.waitFor(() => { const d = document.querySelector<HTMLButtonElement>(".mark-dot"); expect(d).not.toBeNull(); return d!; });
    await vi.waitFor(() => expect(block.getAttribute("aria-describedby")).toBe(dot.id));
    shown.unmount();
    expect(block.hasAttribute("aria-describedby")).toBe(false);
  });
});

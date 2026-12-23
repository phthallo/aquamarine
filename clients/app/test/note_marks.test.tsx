// @vitest-environment jsdom
// The changes button and the list of changes on a note too narrow for marks
// in its margin (G10).
import { describe, it, expect, afterEach, vi } from "vitest";
import { createSignal } from "solid-js";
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

function setup(page: MarksPage, body: string, refused: string[] = []) {
  const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body, tags: [], links: [] }] });
  const sent: { method: string; path: string; body: unknown }[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (path.startsWith("/records/") || path === "/ai/actions/batch") {
      const sentBody = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ method: init.method || "GET", path, body: sentBody });
      if (path === "/ai/actions/batch") return Response.json({ results: (sentBody.ids as string[]).map((id) => (refused.includes(id) ? { id, status: 409, error: "The note changed since." } : { id, status: 200 })) });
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
  const [now, setPage] = createSignal(page);
  render(() => <NoteMarks store={store} pageId="p1" page={now()} texts loadTexts={async () => {}} body={body} root={root} slot={slot} onSeen={() => setPage((p) => ({ ...p, unseen: 0 }))} onChanged={changed} />);
  return { sent, slot, changed, setPage };
}

afterEach(() => { cleanup(); document.body.innerHTML = ""; });

describe("changes on a narrow note", () => {
  const body = "Book the room at Pebblebed\n\nBudget is 400";
  const marks = [
    mark("a", "Linked Pebblebed", "Book the room\n\nBudget is 400"),
    mark("b", "Added the budget line", "Book the room at Pebblebed", { depends_on: [] })
  ];

  it("says how many changes are unseen, and opens a list of them that counts them as seen", async () => {
    const newest = "2026-12-19T03:00:00Z";
    const { sent, slot } = setup({ seen_at: null, unseen: 2, marks: [marks[0], { ...marks[1], at: newest }] }, body);
    const button = slot.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("2 unseen changes");
    fireEvent.click(button);
    const dialog = await vi.waitFor(() => { const d = document.querySelector("[role=dialog]"); expect(d).not.toBeNull(); return d!; });
    expect([...dialog.querySelectorAll(".marks-row")].map((r) => r.textContent)).toEqual([
      expect.stringContaining("Link gardener Linked Pebblebed"),
      expect.stringContaining("Link gardener Added the budget line")
    ]);
    expect(sent).toContainEqual(expect.objectContaining({ method: "POST", path: "/records/page/p1/seen", body: { at: newest } }));
  });

  it("moves the focus to the list from the keyboard, and to the note's text once the last change is undone", async () => {
    const { slot, changed } = setup({ seen_at: null, unseen: 1, marks: [marks[0]] }, body);
    fireEvent.click(slot.querySelector("button")!, { detail: 0 });
    await vi.waitFor(() => expect(document.activeElement?.classList.contains("marks-sheet")).toBe(true));
    const undo = document.querySelector<HTMLButtonElement>("button[aria-label='Undo: Linked Pebblebed']")!;
    undo.focus();
    fireEvent.click(undo);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(document.activeElement).toBe(document.querySelector(".prose"));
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

  it("undoes the new changes, newest first, from the list, and leaves the older ones", async () => {
    const older = mark("old", "Added a greeting", "", { at: "2026-12-18T02:14:00Z", seen: true });
    const { sent, slot, changed } = setup({ seen_at: "2026-12-18T03:00:00Z", unseen: 2, marks: [older, ...marks] }, body);
    fireEvent.click(slot.querySelector("button")!);
    const undo = await vi.waitFor(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Undo 2 new"); expect(b).toBeDefined(); return b!; });
    fireEvent.click(undo);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent.find((s) => s.path === "/ai/actions/batch")!.body).toMatchObject({ ids: ["b", "a"], decision: "undo" });
  });

  it("lists a change that touched several paragraphs once", async () => {
    const { slot } = setup({ seen_at: null, unseen: 1, marks: [mark("a", "Reworded the plan", "Book a room\n\nBudget is 300")] }, body);
    fireEvent.click(slot.querySelector("button")!);
    await vi.waitFor(() => expect(document.querySelector(".marks-row")).not.toBeNull());
    expect([...document.querySelectorAll(".marks-row-where")].map((w) => w.textContent)).toEqual(["Book the room at Pebblebed"]);
    expect(document.querySelectorAll("button[aria-label^='Undo:']")).toHaveLength(1);
  });

  it("counts a suggestion the member accepts here as seen, not as a new change", async () => {
    const suggestion = mark("s", "Add a line", body, { kind: "suggestion", status: "proposed", seen: true });
    const { sent, slot, changed, setPage } = setup({ seen_at: "2026-12-19T03:00:00Z", unseen: 0, marks: [suggestion] }, body);
    fireEvent.click(slot.querySelector("button")!);
    const add = await vi.waitFor(() => { const b = document.querySelector<HTMLButtonElement>(".marks-row-actions button"); expect(b).not.toBeNull(); return b!; });
    fireEvent.click(add);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    // As the server lists it afterwards, beside a change that landed since.
    const now = "2026-12-20T02:14:00Z";
    const applied = mark("s", "Add a line", body, { at: now });
    sent.length = 0;
    setPage({ seen_at: "2026-12-19T03:00:00Z", unseen: 1, marks: [applied] });
    expect(sent).toEqual([expect.objectContaining({ path: "/records/page/p1/seen", body: { at: now } })]);
    setPage({ seen_at: "2026-12-19T03:00:00Z", unseen: 3, marks: [applied, ...marks] });
    expect(slot.querySelector("button")!.getAttribute("aria-label")).toBe("2 unseen changes");
    expect([...document.querySelectorAll("button")].map((b) => b.textContent)).toContain("Undo 2 new");
  });

  it("undoes one change from its row", async () => {
    const { sent, slot, changed } = setup({ seen_at: null, unseen: 2, marks }, body);
    fireEvent.click(slot.querySelector("button")!);
    const undo = await vi.waitFor(() => { const b = document.querySelector("button[aria-label='Undo: Linked Pebblebed']"); expect(b).not.toBeNull(); return b!; });
    fireEvent.click(undo);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent.find((s) => s.path === "/ai/actions/batch")!.body).toMatchObject({ ids: ["a"], decision: "undo" });
  });

  it("undoes more changes than the server takes at once in several requests, and says how many it could not", async () => {
    const many = Array.from({ length: 101 }, (_, i) => mark(`m${i}`, "Added a line", body));
    const { sent, slot, changed } = setup({ seen_at: null, unseen: 101, marks: many }, body, ["m0"]);
    fireEvent.click(slot.querySelector("button")!);
    const undo = await vi.waitFor(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "Undo 101 new"); expect(b).toBeDefined(); return b!; });
    fireEvent.click(undo);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(sent.filter((s) => s.path === "/ai/actions/batch").map((s) => (s.body as { ids: string[] }).ids.length)).toEqual([100, 1]);
    await vi.waitFor(() => expect(document.body.textContent).toContain("100 of 101 changes undone. The note changed since."));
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
  });

  it("keeps the button, with no dot or count, once every change is seen", async () => {
    const { slot } = setup({ seen_at: "2026-12-19T03:00:00Z", unseen: 0, marks: marks.map((m) => ({ ...m, seen: true })) }, body);
    const button = slot.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-label")).toBe("Changes");
    expect(button.querySelector(".changes-dot")).toBeNull();
    fireEvent.click(button);
    await vi.waitFor(() => expect(document.querySelectorAll(".marks-row")).toHaveLength(2));
    expect([...document.querySelectorAll("button")].filter((b) => /^Undo \d/.test(b.textContent ?? ""))).toEqual([]);
  });
});

// A note with room for marks in its margin, shown in the rich editor or the
// reading view.
describe("marks in the margin", () => {
  const body = "Book the room at Pebblebed\n\nBudget is 400";
  const marks = [mark("a", "Link Pebblebed", "Book the room\n\nBudget is 400", { after: body })];

  // `later`: the changes' texts are fetched on the first press, as in the app.
  function show(root: HTMLElement, shown: Mark[], later = false) {
    const [texts, setTexts] = createSignal(!later);
    // jsdom has no scrolling.
    Element.prototype.scrollIntoView ??= () => {};
    wide(root);
    const slot = document.createElement("span");
    document.body.append(slot);
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body, tags: [], links: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const { unmount } = render(() => <NoteMarks store={store} pageId="p1" page={{ seen_at: null, unseen: shown.length, marks: shown }} texts={texts()} loadTexts={async () => { await Promise.resolve(); setTexts(true); }} body={body} root={root} slot={slot} onSeen={() => {}} onChanged={() => {}} />);
    return { slot, press: () => fireEvent.click(slot.querySelector("button")!), unmount };
  }
  const reading = () => {
    const root = document.createElement("div");
    root.innerHTML = `<div class="prose">${body.split("\n\n").map((t) => `<p>${t}</p>`).join("")}</div>`;
    document.body.append(root);
    return root;
  };
  const dots = () => [...document.querySelectorAll<HTMLButtonElement>(".mark-dot")];
  const measured = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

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
    const { press } = show(root, marks);
    await measured();
    press();
    const dot = await vi.waitFor(() => { const d = document.querySelector<HTMLButtonElement>(".mark-dot"); expect(d).not.toBeNull(); return d!; });
    expect(dot.getAttribute("aria-label")).toBe("Link gardener: Linked Pebblebed");
    const [first, second] = view.dom.children;
    await vi.waitFor(() => expect(first.getAttribute("aria-describedby")).toBe(dot.id));
    expect(dot.id).not.toBe("");
    expect(second.hasAttribute("aria-describedby")).toBe(false);
    view.destroy();
  });

  it("shows a change's mark only while the changes button is pressed, and a waiting suggestion's always", async () => {
    const suggestion = mark("s", "Suggested a line", body, { kind: "suggestion", status: "proposed", arguments: { line: "Budget is 400" } });
    const { press } = show(reading(), [...marks, suggestion]);
    const kinds = () => dots().map((d) => d.dataset.kind);
    await vi.waitFor(() => expect(kinds()).toEqual(["suggestion"]));
    press();
    expect(kinds()).toEqual(["change", "suggestion"]);
    expect(document.querySelector(".mark-pop")?.textContent).toContain("1 of 2");
    press();
    expect(kinds()).toEqual(["suggestion"]);
    expect(document.querySelector(".mark-pop")).toBeNull();
  });

  it("opens the first press at the change's own paragraph, also when a suggestion further down was placed before", async () => {
    const suggestion = mark("s", "Suggested a line", body, { kind: "suggestion", status: "proposed", arguments: { line: "Budget is 400" } });
    const root = reading();
    const { press } = show(root, [...marks, suggestion], true);
    await vi.waitFor(() => expect(dots()).toHaveLength(1));
    const scrolled: (string | null)[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { scrolled.push(this.textContent); });
    press();
    await vi.waitFor(() => expect(document.querySelector(".mark-pop")?.textContent).toContain("1 of 2"));
    expect(scrolled).toEqual(["Book the room at Pebblebed"]);
  });

  it("tints and underlines nothing until the button is pressed, also under the pointer", async () => {
    const highlights = new Map<string, unknown>();
    vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
    vi.stubGlobal("Highlight", class { ranges: Range[]; constructor(...ranges: Range[]) { this.ranges = ranges; } });
    const root = reading();
    const { press } = show(root, marks);
    await measured();
    const over = new MouseEvent("pointerover", { bubbles: true });
    Object.defineProperty(over, "pointerType", { value: "mouse" });
    root.querySelector("p")!.dispatchEvent(over);
    expect(document.querySelector(".mark-tint")).toBeNull();
    expect([...highlights.keys()]).toEqual([]);
    press();
    expect(document.querySelector(".mark-tint")).not.toBeNull();
    expect([...highlights.keys()]).toEqual(["mark-added-workflow"]);
    vi.unstubAllGlobals();
  });

  it("shows and hides the marks with Alt+C, from the note, the popover or a mark", async () => {
    const root = reading();
    root.tabIndex = -1;
    const { slot } = show(root, marks);
    slot.className = "marks-slot";
    // A second open note, so the keys belong to the one with the focus.
    document.body.append(Object.assign(document.createElement("span"), { className: "marks-slot" }));
    await measured();
    const altC = () => fireEvent.keyDown(document.activeElement!, { code: "KeyC", key: "c", altKey: true });
    root.focus();
    altC();
    const popover = document.querySelector(".mark-pop");
    expect(popover).not.toBeNull();
    expect(document.activeElement).toBe(popover);
    altC();
    expect(dots()).toEqual([]);
    expect(document.activeElement).toBe(root);
    altC();
    dots()[0].focus();
    altC();
    expect(dots()).toEqual([]);
    expect(document.activeElement).toBe(root);
  });

  it("describes the reading view's block by its mark, and stops once the marks go", async () => {
    const root = reading();
    const shown = show(root, marks);
    await measured();
    shown.press();
    const block = root.querySelector("p")!;
    const dot = await vi.waitFor(() => { const d = document.querySelector<HTMLButtonElement>(".mark-dot"); expect(d).not.toBeNull(); return d!; });
    await vi.waitFor(() => expect(block.getAttribute("aria-describedby")).toBe(dot.id));
    shown.unmount();
    expect(block.hasAttribute("aria-describedby")).toBe(false);
  });
});

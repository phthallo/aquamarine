// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import type { SearchResults } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { finishTask } from "../src/notify";
import { screen } from "./screen_media";
import { preload } from "./preload";
import { eventEditor } from "../src/screens/calendar";
import { PaletteSearch, type PaletteNav } from "../src/screens/palette";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "screens/settings", "screens/task_editor"));

// jsdom has no PointerEvent; without it the events lose their button and position.
globalThis.PointerEvent ??= class extends MouseEvent {} as unknown as typeof PointerEvent;

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// The search field, in the header or a phone's top bar, and its results while they are open.
const palette = () => document.querySelector<HTMLElement>(".head-search .head-results");
const field = () => document.querySelector<HTMLInputElement>(".head-search input");
const openField = () => waitFor(() => (palette() && field()) || Promise.reject(new Error("search closed")), { timeout: SLOW });

function setPlatform(value: string) {
  Object.defineProperty(navigator, "platform", { value, configurable: true });
}

async function boot(options: Record<string, unknown> = {}) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
  const view = render(() => <App store={store} />);
  await store.refresh();
  await wait();
  return { server, store, ...view };
}

async function run(query: string) {
  fireEvent.keyDown(document, { key: "k", altKey: true });
  const input = await openField();
  fireEvent.input(input, { target: { value: query } });
  fireEvent.keyDown(input, { key: "Enter" });
  await wait();
}

// CI runners under load need well over waitFor's 1 s default for lazy screens.
const SLOW = 5000;

// The palette's groups: each heading, and each row's label with the text
// on its right (the kind, or a shortcut).
function groups() {
  return [...palette()!.querySelectorAll('[role="group"]')].map((g) => ({
    title: document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent,
    rows: [...g.querySelectorAll('[role="option"]')].map((o) => [
      o.querySelector(".label")?.textContent ?? "",
      o.querySelector(".kind, kbd")?.textContent ?? ""
    ])
  }));
}

// Closes the task or event sheet that a row opened.
async function closeSheet() {
  const dialog = await waitFor(() => document.querySelector<HTMLElement>("[role=dialog]") ?? Promise.reject(new Error("no sheet")), { timeout: SLOW });
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull(), { timeout: SLOW });
}

async function openPage(id: string) {
  location.hash = `#/page/${id}`;
  await wait(50);
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
  setPlatform("");
  vi.unstubAllGlobals();
});

describe("command palette", () => {
  it("opens from inside the page editor on a Mac, where Cmd+Shift+K inserts a link", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hello", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await openPage("p1");
    // The editor is lazy-loaded.
    await waitFor(() => expect(document.querySelector(".rich-host .ProseMirror")).not.toBeNull(), { timeout: 5000 });
    const editor = document.querySelector<HTMLElement>(".rich-host .ProseMirror")!;
    // jsdom does no layout; the Link form is placed at the selection.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    setPlatform("MacIntel");

    fireEvent.keyDown(editor, { key: "K", metaKey: true, shiftKey: true });
    await wait();
    expect(document.querySelector(".link-form")).not.toBeNull();
    expect(palette()).toBeNull();

    editor.focus();
    fireEvent.keyDown(editor, { key: "k", metaKey: true });
    await wait();
    expect(palette()).not.toBeNull();
    expect(document.activeElement).toBe(field());

    fireEvent.keyDown(field()!, { key: "Escape" });
    expect(document.activeElement).toBe(editor);
  });

  it("offers the notes, tasks and events opened lately with their kind and day, then the likely actions, while nothing is typed", async () => {
    localStorage.clear();
    const { store } = await boot({
      preferences: { timezone: "UTC" },
      pages: [
        { id: "p1", title: "Home", icon: null, updated_at: "2026-11-01T10:00:00Z" },
        { id: "p2", title: "Garden", icon: null, updated_at: "2026-11-01T10:00:00Z" }
      ],
      tasks: [
        { id: "t1", title: "Pay rent", status: "inbox", due_on: "2026-11-03", position: 1, tags: [] },
        { id: "t2", title: "Book train", status: "planned", scheduled_at: "2026-11-06T09:00:00Z", position: 2, tags: [] }
      ],
      events: [{ id: "e1", title: "Call with Priya", starts_at: "2026-11-03T12:00:00Z", ends_at: "2026-11-03T13:00:00Z", source: "aquamarine" }]
    });
    await openPage("p2");
    await run("Book train");
    await closeSheet();
    await run("Pay rent");
    await closeSheet();
    // Every screen opens an event through its editor.
    void eventEditor(store, { event: store.cachedEvents().find((e) => e.id === "e1")! });
    await waitFor(() => expect(document.querySelector(".event-editor")).not.toBeNull(), { timeout: SLOW });
    await closeSheet();
    await openPage("p1");

    fireEvent.keyDown(document, { key: "k", altKey: true });
    const [recent, actions] = await waitFor(() => {
      const shown = groups();
      expect(shown.map((g) => g.title)).toEqual(["Recent", "Actions"]);
      return shown;
    }, { timeout: SLOW });
    expect(recent!.rows).toEqual([
      ["Home", "Note"],
      ["Call with Priya", "Event · 12:00"],
      ["Pay rent", "Task · Today"],
      ["Book train", "Task · Fri 6"],
      ["Garden", "Note"]
    ]);
    // New note, New task, the note's own first action and Settings, with no kind beside them.
    expect(actions!.rows.map(([label]) => label)).toEqual(["New note", "New task", expect.any(String), "Settings"]);
    expect(actions!.rows.every(([, right]) => !/^(Go|Do|This page)$/.test(right!))).toBe(true);
  }, SLOW * 3);

  it.each([
    ["set", ["Settlement plan", "Set up printer"]],
    ["SET ", ["Settlement plan", "Set up printer"]],
    ["settle", ["Settlement plan"]]
  ])("lists matching records above at most two actions for %s, then the full search", async (query, records) => {
    await boot({
      pages: [{ id: "p1", title: "Settlement plan", body: "", icon: null, updated_at: "2026-11-01T10:00:00Z" }],
      tasks: [{ id: "t1", title: "Set up printer", status: "inbox", position: 1, tags: [] }]
    });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: query } });
    await wait(400);
    const [results, actions] = groups();
    expect(groups().map((g) => g.title)).toEqual(["Results", "Actions"]);
    expect(results!.rows.map(([label]) => label)).toEqual(records);
    expect(actions!.rows.length).toBeLessThanOrEqual(3);
    expect(actions!.rows.at(-1)![0]).toBe(`Search everything for “${query.trim()}”`);
    // Enter opens the first record.
    expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toContain(records[0]);
  });

  it("shows the line that matched under a note, task or saved page whose name doesn't have the words", async () => {
    const { store } = await boot({ pages: [{ id: "folder", title: "Saved", parent_id: null, position: 1, tags: [], body: "" }] });
    vi.spyOn(store, "search").mockResolvedValue({
      query: "FLATS",
      pages: [
        { id: "p1", title: "2026-11-01", snippet: "We agreed on moving flats in January" },
        { id: "p2", title: "Flats to see", snippet: "Two flats near the park" },
        { id: "p3", title: "2026-11-02", snippet: "🏡🏡🏡🏡🏡🏡🏡🏡flats" },
        { id: "p4", title: "How to rent", parent_id: "folder", snippet: "The law on renting flats in winter" }
      ],
      tasks: [{ id: "t1", title: "Call the agent", status: "inbox", snippet: "Ask about both flats" }],
      projects: [], routines: [], events: [], records: []
    } as unknown as SearchResults);
    fireEvent.keyDown(document, { key: "k", altKey: true });
    fireEvent.input(await openField(), { target: { value: "FLATS" } });
    const rows = () => [...palette()!.querySelectorAll("[data-ref]")].map((row) => [row.getAttribute("data-ref"), row.querySelector(".snippet")?.textContent, row.querySelector(".snippet b")?.textContent]);
    await waitFor(() => expect(rows().sort()).toEqual([
      ["page:p1", "We agreed on moving flats in January", "flats"],
      ["page:p2", undefined, undefined],
      ["page:p3", "🏡🏡🏡🏡🏡🏡🏡🏡flats", "flats"],
      ["page:p4", "The law on renting flats in winter", "flats"],
      ["task:t1", "Ask about both flats", "flats"]
    ]), { timeout: SLOW });
  });

  it("keeps the highlighted action when the server's results arrive above it", async () => {
    await boot({ tasks: [{ id: "t1", title: "Switch to dark mode", status: "done", position: 1, tags: [] }] });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent;
    fireEvent.input(input, { target: { value: "dark mode" } });
    await wait();
    const before = active();
    expect(before).toContain("Dark theme");
    await waitFor(() => expect(groups().map((g) => g.title)).toEqual(["Results", "Actions"]), { timeout: SLOW });
    expect(active()).toBe(before);
  });

  it("shows each of two notes with the same name once, with its folder, and one row for the finished copies of a repeating task", async () => {
    const page = (id: string, title: string, rest = {}) => ({ id, title, kind: "note", updated_at: "2026-11-01T10:00:00Z", tags: [], ...rest });
    const notes = [page("p1", "Standup notes", { parent_id: "f1" }), page("p2", "Standup notes", { parent_id: "f2" }), page("p3", "Standup rota", { parent_id: "f1" })];
    const { store } = await boot({ pages: [page("f1", "Band", { kind: "folder" }), page("f2", "Course", { kind: "folder" }), ...notes] });
    const done = (id: string) => ({ id, title: "Standup prep", status: "done", tags: [] });
    vi.spyOn(store, "search").mockResolvedValue({
      query: "standup", pages: notes, tasks: [done("t1"), done("t2")], projects: [], routines: [], events: [], records: []
    } as unknown as SearchResults);
    fireEvent.keyDown(document, { key: "k", altKey: true });
    fireEvent.input(await openField(), { target: { value: "standup" } });
    await waitFor(() => expect(groups().find((g) => g.title === "Results")?.rows.sort()).toEqual([
      ["Standup notes", "Note · Band"],
      ["Standup notes", "Note · Course"],
      ["Standup prep", "Done"],
      ["Standup rota", "Note"]
    ]), { timeout: SLOW });
  });

  it("tells a saved page from a note with the same name while the server can't be reached", async () => {
    const page = (id: string, title: string, rest = {}) => ({ id, title, kind: "page", updated_at: "2026-11-01T10:00:00Z", tags: [], ...rest });
    const { server } = await boot({ pages: [
      page("f1", "Band", { kind: "folder" }), page("f2", "Saved", { kind: "folder" }),
      page("p1", "How tides work", { parent_id: "f1" }), page("p2", "How tides work", { parent_id: "f2" })
    ] });
    server.state.down = true;
    fireEvent.keyDown(document, { key: "k", altKey: true });
    fireEvent.input(await openField(), { target: { value: "tides" } });
    await waitFor(() => expect(groups().find((g) => g.title === "Results")?.rows.sort()).toEqual([
      ["How tides work", "Note · Band"],
      ["How tides work", "Saved"]
    ]), { timeout: SLOW });
  });

  it.each([
    ["scattered letters of a command match", "flats", false, "Workflows and agents"],
    ["no row but “Ask AI about …” has the words", "printer sticker", true, "Ask AI about"]
  ])("moves the highlight to the first result when %s before the server answers", async (_, query, aiEnabled, first) => {
    const { store } = await boot({ aiEnabled });
    vi.spyOn(store, "search").mockResolvedValue({
      query, pages: [{ id: "p1", title: "2026-11-01", snippet: `We agreed on the ${query} in January` }],
      tasks: [], projects: [], routines: [], events: [], records: []
    } as unknown as SearchResults);
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
    fireEvent.input(input, { target: { value: query } });
    await wait();
    expect(active()?.textContent).toContain(first);
    await waitFor(() => expect(groups().map((g) => g.title)).toEqual(["Results", "Actions"]), { timeout: SLOW });
    expect(active()?.getAttribute("data-ref")).toBe("page:p1");
  });

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  // Types words that no local row has and presses Enter, which sends the
  // search. The answer is held back until `answer` is called, and time stands
  // still outside `pass`.
  async function enterBeforeAnswer(options: Record<string, unknown> = {}) {
    const { store } = await boot({ pages: [{ id: "p1", title: "Shopping", icon: null, updated_at: "2026-11-01T10:00:00Z" }], ...options });
    let resolve!: (found: SearchResults) => void;
    let fail!: (error: Error) => void;
    const search = vi.spyOn(store, "search").mockReturnValue(new Promise((done, failed) => { resolve = done; fail = failed; }));
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.input(input, { target: { value: "printer sticker" } });
    const before = location.hash;
    expect(search).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(search).toHaveBeenCalledOnce();
    await pass(20);
    expect(palette()).not.toBeNull();
    expect(location.hash).toBe(before);
    const answer = async (ids: string[]) => {
      resolve({ query: "printer sticker", pages: ids.map((id) => ({ id, title: "Shopping", snippet: "printer sticker" })), tasks: [], projects: [], routines: [], events: [], records: [] } as unknown as SearchResults);
      await pass(50);
    };
    return { store, input, before, answer, fail: () => fail(new Error("offline")) };
  }
  const highlighted = (input: HTMLInputElement) => document.getElementById(input.getAttribute("aria-activedescendant")!)!;

  it.each([
    ["the first result", ["p1"], "#/page/p1"],
    ["the full search when nothing is found", [], "#/search/printer%20sticker"],
    ["the full search when the server fails", null, "#/search/printer%20sticker"]
  ])("waits for the server when Enter is pressed before it answers, then opens %s", async (_, ids, hash) => {
    const { answer, fail } = await enterBeforeAnswer();
    if (ids) await answer(ids);
    else fail();
    await pass(50);
    expect(location.hash).toBe(hash);
    expect(palette()).toBeNull();
  });

  it.each([
    ["", () => {}],
    [" and “Ask AI about …” has come above it since", (store: Store) => store.setAiEnabled(true)]
  ])("runs the row Enter was pressed on when the server hasn't answered a second later%s", async (_, change) => {
    const { store, input, before } = await enterBeforeAnswer();
    change(store);
    // The pointer resting on the highlighted row doesn't end the wait.
    fireEvent.mouseMove(highlighted(input));
    await pass(900);
    expect(location.hash).toBe(before);
    await pass(100);
    expect(location.hash).toBe("#/search/printer%20sticker");
    expect(palette()).toBeNull();
  });

  it.each([
    ["Escape", (input: HTMLInputElement) => fireEvent.keyDown(input, { key: "Escape" }), false],
    ["typing", (input: HTMLInputElement) => fireEvent.input(input, { target: { value: "printer stickers" } }), true],
    ["moving the highlight", (input: HTMLInputElement) => fireEvent.keyDown(input, { key: "ArrowDown" }), true],
    ["an arrow key at the end of the list", (input: HTMLInputElement) => fireEvent.keyDown(input, { key: "ArrowUp" }), true]
  ])("opens nothing when %s follows an Enter that the server has yet to answer", async (_, act, open) => {
    const { input, before, answer } = await enterBeforeAnswer({ aiEnabled: true });
    act(input);
    await pass(1500);
    await answer(["p1"]);
    expect(location.hash).toBe(before);
    // Running a row closes the results.
    expect(palette() !== null).toBe(open);
  });

  it("runs the highlighted row at once on a second Enter before the server answers, and not while the key is held", async () => {
    const { input, before } = await enterBeforeAnswer();
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    await pass(20);
    expect(location.hash).toBe(before);
    fireEvent.keyDown(input, { key: "Enter" });
    await pass(20);
    expect(location.hash).toBe("#/search/printer%20sticker");
  });

  // The launcher hides a moment after Escape, with its field still in place.
  it.each([
    ["Escape after Enter", [{ key: "Enter" }, { key: "Escape" }]],
    ["an Enter that ends an IME composition", [{ key: "Enter", isComposing: true }]]
  ])("opens nothing from the launcher's field on %s", async (_, keys) => {
    const { store } = await boot();
    vi.spyOn(store, "search").mockReturnValue(new Promise(() => {}));
    const go = vi.fn();
    const { container } = render(() => <PaletteSearch store={store} nav={{ go } as unknown as PaletteNav} commands={() => []} onClose={() => {}} />);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const input = container.querySelector("input")!;
    fireEvent.input(input, { target: { value: "printer sticker" } });
    for (const key of keys) fireEvent.keyDown(input, key);
    await pass(1500);
    expect(go).not.toHaveBeenCalled();
  });

  describe("a press while the server's results arrive", () => {
    // Headings and rows are 40 px tall, one under the other. A press lands on
    // whatever is at its height at the time, `scroll` px further down the list.
    let scroll = 0;
    const lines = () => [...document.querySelectorAll<HTMLElement>("#palette-list :is(.palette-head, [role=option])")];
    const at = (y: number) => lines()[Math.floor((y + scroll) / 40)]!;
    const labels = () => lines().map((l) => l.querySelector(".label")?.textContent ?? l.textContent);
    const point = (clientY: number) => ({ clientX: 10, clientY, button: 0, detail: 1 });
    const down = (y: number) => fireEvent.pointerDown(at(y), point(y));
    const up = (y: number) => fireEvent.pointerUp(at(y), point(y));
    const press = (y: number) => { down(y); up(y); fireEvent.click(at(y), point(y)); };
    const ACTIONS = ["Actions", "Printer setup", "Search everything for “printer”"];
    const ALL = ["Results", "Printer sticker", "Printer paper", ...ACTIONS];

    // The search is sent, and `answer` brings its results.
    async function typed() {
      const { store } = await boot();
      let resolve!: (found: SearchResults) => void;
      vi.spyOn(store, "search").mockReturnValue(new Promise((done) => { resolve = done; }));
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        return new DOMRect(0, lines().indexOf(this as HTMLElement) * 40 - scroll, 300, 40);
      });
      const action = vi.fn();
      const page = vi.fn();
      const go = vi.fn();
      const { container } = render(() => <PaletteSearch store={store} nav={{ page, go } as unknown as PaletteNav} commands={() => [{ label: "Printer setup", kind: "Do", glyph: "P", run: action }]} onClose={() => {}} />);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      const input = container.querySelector("input")!;
      fireEvent.input(input, { target: { value: "printer" } });
      await pass(300);
      expect(labels()).toEqual(ACTIONS);
      const answer = async () => {
        resolve({ query: "printer", pages: [{ id: "p1", title: "Printer sticker" }, { id: "p2", title: "Printer paper" }], tasks: [], projects: [], routines: [], events: [], records: [] } as unknown as SearchResults);
        await pass(0);
      };
      return { store, action, page, go, input, answer };
    }
    afterEach(() => {
      scroll = 0;
      vi.restoreAllMocks();
    });

    it.each([
      ["a mouse resting on it", () => fireEvent.mouseMove(at(60), point(60))],
      ["a finger, which nothing announced", () => {}]
    ])("runs the action that a result has just replaced under %s, and the result half a second later", async (_, before) => {
      const { action, page, answer } = await typed();
      before();
      await answer();
      expect(labels()).toEqual(ALL);
      await pass(300);
      press(60);
      expect(action).toHaveBeenCalledOnce();
      expect(page).not.toHaveBeenCalled();
      await pass(300);
      press(60);
      expect(action).toHaveBeenCalledOnce();
      expect(page).toHaveBeenCalledExactlyOnceWith("p1");
    });

    it("runs nothing when a press just after the results slides to another row or lands where no row was", async () => {
      const { action, page, answer } = await typed();
      await answer();
      down(60);
      up(100);
      // The browser clicks what holds both rows.
      fireEvent.click(document.getElementById("palette-list")!, point(100));
      press(180);
      expect(action).not.toHaveBeenCalled();
      expect(page).not.toHaveBeenCalled();
    });

    it("keeps the rows in place from pointerdown to the click, then adds the results", async () => {
      const { action, answer } = await typed();
      down(60);
      const row = at(60);
      await answer();
      await pass(1000);
      expect(at(60)).toBe(row);
      up(60);
      fireEvent.click(row, point(60));
      expect(action).toHaveBeenCalledOnce();
      await pass(0);
      expect(labels()).toEqual(ALL);
    });

    it("runs the action pressed when a finger's click comes after the results", async () => {
      const { action, page, answer } = await typed();
      down(60);
      await answer();
      up(60);
      await pass(50);
      expect(labels()).toEqual(ALL);
      fireEvent.click(at(60), point(60));
      expect(action).toHaveBeenCalledOnce();
      expect(page).not.toHaveBeenCalled();
    });

    it("keeps the results that wait for the press when an older search fails during it", async () => {
      const { store, input, answer } = await typed();
      let fail!: (e: Error) => void;
      vi.mocked(store.search).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      fireEvent.input(input, { target: { value: "printe" } });
      await pass(300);
      fireEvent.input(input, { target: { value: "printer" } });
      await pass(300);
      down(60);
      await answer();
      fail(new Error("offline"));
      await pass(0);
      up(60);
      await pass(0);
      expect(labels()).toEqual(ALL);
    });

    it("adds the results when a scroll takes over the press", async () => {
      const { answer } = await typed();
      down(60);
      await answer();
      expect(labels()).toEqual(ACTIONS);
      fireEvent.pointerCancel(at(60));
      await pass(0);
      expect(labels()).toEqual(ALL);
    });

    it("adds the results when the end of the press is never reported, and still waits for the next press", async () => {
      const { answer } = await typed();
      down(60);
      await pass(1500);
      down(60);
      await answer();
      await pass(1500);
      expect(labels()).toEqual(ACTIONS);
      await pass(1000);
      expect(labels()).toEqual(ALL);
    });

    it("adds the results at once during a press of the right button", async () => {
      const { answer } = await typed();
      fireEvent.pointerDown(at(60), { ...point(60), button: 2 });
      await answer();
      expect(labels()).toEqual(ALL);
    });

    it.each([
      ["the list", () => document.getElementById("palette-list")!],
      ["what holds the list, as on a phone", () => document.getElementById("palette-list")!.parentElement!]
    ])("runs the row under the pointer once the person scrolls %s", async (_, scroller) => {
      const { action, page, answer } = await typed();
      await answer();
      scroll = 40;
      fireEvent.scroll(scroller());
      press(60);
      expect(action).not.toHaveBeenCalled();
      expect(page).toHaveBeenCalledExactlyOnceWith("p2");
    });

    it("runs the action that a result has just replaced when the results scrolled the list themselves", async () => {
      const { action, page, input, answer } = await typed();
      fireEvent.keyDown(input, { key: "ArrowDown" });
      // The highlighted row is kept in view when the results move it.
      Element.prototype.scrollIntoView = () => { scroll = 40; };
      try {
        await answer();
      } finally {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
      }
      expect(scroll).toBe(40);
      fireEvent.scroll(document.getElementById("palette-list")!);
      press(60);
      expect(action).toHaveBeenCalledOnce();
      expect(page).not.toHaveBeenCalled();
    });

    it("runs the row that a click without a pointer is on, also just after a press", async () => {
      const { action, page, answer } = await typed();
      await answer();
      down(60);
      up(60);
      fireEvent.click(at(100), { detail: 0 });
      expect(action).not.toHaveBeenCalled();
      expect(page).toHaveBeenCalledExactlyOnceWith("p2");
    });

    it("runs the row under the pointer once the person types again", async () => {
      const { action, go, input, answer } = await typed();
      await answer();
      fireEvent.input(input, { target: { value: "x" } });
      press(60);
      expect(action).not.toHaveBeenCalled();
      expect(go).toHaveBeenCalledExactlyOnceWith("search/x");
    });
  });

  it("puts focus in the header's field on Ctrl+J while the AI is off, and Escape closes the results", async () => {
    await boot();
    expect(palette()).toBeNull();
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    const input = await openField();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(palette()).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens from the Ask field and keeps the words typed there", async () => {
    await boot({ aiEnabled: true });
    const ask = await waitFor(() => document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea") ?? Promise.reject(new Error("no Ask field")), { timeout: SLOW });
    ask.focus();
    fireEvent.input(ask, { target: { value: "move the" } });
    fireEvent.keyDown(ask, { key: "k", altKey: true });
    const input = await openField();
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(palette()).toBeNull();
    expect(ask.value).toBe("move the");
    expect(document.activeElement).toBe(ask);
  });
  it("gives focus on Escape to a task's new row when the list was drawn again while search was open", async () => {
    const { store } = await boot({ tasks: [{ id: "t1", title: "Buy milk", status: "open", tags: ["home"], updated_at: "2026-11-01T10:00:00Z" }] });
    location.hash = "#/tag/home";
    const title = () => document.querySelector<HTMLElement>("main [data-task-id=t1] .open-task");
    const old = await waitFor(() => title() ?? Promise.reject(new Error("no row")), { timeout: SLOW });
    old.focus();
    expect(document.activeElement).toBe(old);
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    await store.updateTask("t1", { title: "Buy oat milk" });
    await waitFor(() => expect(title()?.textContent).toBe("Buy oat milk"), { timeout: SLOW });
    expect(old.isConnected).toBe(false);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(title());
  });

  it("restores a selection on Escape only when search was opened from it", async () => {
    await boot();
    const note = document.body.appendChild(document.createElement("div"));
    try {
      note.contentEditable = "true";
      note.tabIndex = 0;
      note.textContent = "a line of the note";
      const text = note.firstChild!, selection = getSelection()!;
      const selected = () => [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
      note.focus();
      selection.setBaseAndExtent(text, 6, text, 2);
      fireEvent.keyDown(document, { key: "k", altKey: true });
      const input = await openField();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(document.activeElement).toBe(note);
      expect(selected()).toEqual([text, 6, text, 2]);

      input.focus();
      await openField();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(document.activeElement).toBe(note);
      // Focus alone puts the caret at the start of the note.
      expect(selected()).toEqual([note, 0, note, 0]);
    } finally {
      note.remove();
    }
  });

  it("lists every matching action when no record matches", async () => {
    await boot();
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: "settings" } });
    await wait(400);
    expect(groups().map((g) => g.title)).toEqual(["Actions"]);
    expect(groups()[0]!.rows.filter(([label]) => label!.startsWith("Settings")).length).toBeGreaterThan(2);
  });

  it("lists the app's actions that match, best match first and in the app's order within a rank", async () => {
    await boot();
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: "new" } });
    await wait(400);
    expect(groups()).toEqual([{ title: "Actions", rows: [
      ["New task", ""], ["New note", ""], ["New canvas", ""], ["New note from template", ""], ["New project", ""],
      ["New folder", ""], ["New section", ""], ["New tab", ""], ["New workspace", ""], ["New view", ""],
      ["Split right", ""], ["Search everything for “new”", ""]
    ] }]);
  });

  it("shows the member's keys for each action, and lists only the shortcuts that are on", async () => {
    await boot({ preferences: { shortcuts: { capture: "Alt+U", calendar: "" } } });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    fireEvent.input(await openField(), { target: { value: "capture" } });
    expect(groups().flatMap((g) => g.rows)).toContainEqual(["Capture", "Alt+U"]);
    fireEvent.keyDown(field()!, { key: "Escape" });
    await run("keyboard shortcuts");
    const rows = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>("[role=dialog] .shortcut-list li")];
      return found.length ? found : Promise.reject(new Error("no shortcuts"));
    }, { timeout: SLOW });
    const list = Object.fromEntries(rows.map((r) => [r.firstElementChild!.textContent, r.querySelector("kbd")!.textContent]));
    expect(list).toMatchObject({ Capture: "Alt+U", Today: "Alt+1", "Next item": "J", Bold: "Ctrl+B" });
    // Turned off, kept by the browser, and off with the AI.
    for (const label of ["Calendar", "New tab", "Ask AI"]) expect(list).not.toHaveProperty(label);
  });

  it("moves with the arrow keys from the recent rows into the actions and runs the one picked", async () => {
    localStorage.clear();
    await boot({ pages: [{ id: "p1", title: "Home", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await openPage("p1");
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent;
    await waitFor(() => expect(active()).toBe("HomeNote"), { timeout: SLOW });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(active()).toBe("New note");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(active()).toBe("HomeNote");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(location.hash).toMatch(/^#\/page\/(?!p1$)/), { timeout: SLOW });
    expect(palette()).toBeNull();
  }, SLOW * 2);

  it.each([
    ["dec"],
    ["Dec"],
    [" dec "],
    ["decem"],
    ["DECEMBER"]
  ])("ranks December's notes and tasks above letters-in-order matches on commands: %s", async (query) => {
    await boot({
      pages: [
        { id: "p1", title: "2026-12-14", body: "", icon: null, updated_at: "2026-12-14T10:00:00Z" },
        { id: "p2", title: "Release plan", body: "Ship before 19 Dec.", icon: null, updated_at: "2026-12-01T10:00:00Z" }
      ],
      tasks: [{ id: "t1", title: "Merge widgets branch", status: "inbox", due_on: "2026-12-16", position: 1, tags: [] }]
    });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: query } });
    // The server's search answers after the palette's debounce.
    await wait(400);
    const labels = [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    const at = (label: string) => labels.findIndex((l) => l.startsWith(label));
    const loose = labels.findIndex((l) => /^Settings: /.test(l));
    const wanted = ["14 Dec", "Merge widgets branch", ...(query.trim().length <= 3 ? ["Release plan"] : [])];
    for (const label of wanted) {
      expect(at(label), `${label} in ${labels.join(" | ")}`).toBeGreaterThanOrEqual(0);
      if (loose >= 0) expect(at(label), `${label} before ${labels[loose]}`).toBeLessThan(loose);
    }
  });

  it.each([["export"], ["Import"], ["backup"]])("opens Settings › Data for %s", async (query) => {
    await boot();
    await run(query);
    await waitFor(() => expect(location.hash).toBe("#/settings/data"), { timeout: SLOW });
  });

  it.each([
    ["tag:release", ["Release plan", "Ship list"]],
    ["tag:Release ship", ["Ship list"]]
  ])("finds notes and tasks by a typed %s", async (query, wanted) => {
    await boot({
      pages: [
        { id: "p1", title: "Release plan", body: "Goals", tags: ["release"], icon: null },
        { id: "p2", title: "Release notes draft", body: "", tags: [], icon: null }
      ],
      tasks: [{ id: "t1", title: "Ship list", status: "inbox", position: 1, tags: ["release"] }]
    });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: query } });
    await wait(400);
    const labels = [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    for (const label of wanted) expect(labels.some((l) => l.startsWith(label)), `${label} in ${labels.join(" | ")}`).toBe(true);
    expect(labels.some((l) => l.startsWith("Release notes draft"))).toBe(false);
  });

  it("asks before archiving a published page and archives once confirmed", async () => {
    const { store } = await boot({
      pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z", publication: { path: "/p/home", live: true, stale: false, published_at: "2026-11-02T10:00:00Z" } }]
    });
    await openPage("p1");
    await run("archive page");
    const dialog = document.querySelector<HTMLElement>(".confirm")!;
    expect(dialog.textContent).toContain("Archive “Home” and unpublish it?");
    expect(store.pages.get("p1")!.archived_at).toBeFalsy();
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Archive and unpublish")!);
    await wait(50);
    expect(store.pages.get("p1")!.archived_at).toBeTruthy();
    expect(location.hash).toBe("#/pages");
  });

  it("closes a tab, reopens the closed one, and splits the open note into a pane on the right", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await openPage("p1");
    const tabs = () => [...document.querySelectorAll(".tab-list [role=tab]")].map((t) => t.textContent?.trim());
    await run("new tab");
    await run("close tab");
    await run("close tab");
    expect(tabs()).toEqual(["Today"]);

    await run("reopen closed tab");
    expect(tabs()).toEqual(["Today", "Home"]);
    await waitFor(() => expect(location.hash).toBe("#/page/p1"));
    await run("reopen closed tab");
    expect(tabs()).toEqual(["Today", "Home", "Today"]);
    await run("reopen closed tab");
    expect(document.getElementById("note")!.textContent).toContain("No closed tab to reopen");

    await run("close tab");
    await waitFor(() => expect(location.hash).toBe("#/page/p1"));
    await run("split right");
    await waitFor(() => expect(document.querySelector(".workspace .leaf:not(.main-leaf)")?.textContent).toContain("Home"));
    expect(tabs()).toEqual(["Today"]);
  });

  it("keeps the tab rows on a phone but leaves out Split right, since a phone shows one pane", async () => {
    screen(390, 844, "coarse");
    await boot();
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    const labels = async (query: string) => {
      fireEvent.input(input, { target: { value: query } });
      await wait(50);
      return [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    };
    const tabs = await labels("tab");
    for (const label of ["New tab", "Close tab", "Reopen closed tab"]) expect(tabs.some((l) => l.startsWith(label)), `${label} in ${tabs.join(" | ")}`).toBe(true);
    expect((await labels("split")).some((l) => l.startsWith("Split right"))).toBe(false);
  });

  it("undoes and redoes the last change", async () => {
    const { store } = await boot({ tasks: [{ id: "t1", title: "Water the plants", status: "inbox", position: 1, tags: [] }] });
    await finishTask(store, "t1");
    expect(store.tasks.get("t1")!.status).toBe("done");
    await run("undo");
    await waitFor(() => expect(store.tasks.get("t1")!.status).not.toBe("done"));
    await run("redo");
    await waitFor(() => expect(store.tasks.get("t1")!.status).toBe("done"));
  });

  it("puts focus in a note's body when the note is opened from it", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hello", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await run("Home");
    await waitFor(() => expect(document.activeElement?.closest(".rich-host .ProseMirror")).not.toBeNull(), { timeout: SLOW });
  }, SLOW * 2);

  it("starts focus on the task under way until the end time set for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 23, 54));
    try {
      const { server, store } = await boot({ tasks: [{ id: "t1", title: "Late call", status: "planned", scheduled_at: new Date(2026, 10, 3, 23, 30).toISOString(), scheduled_end: new Date(2026, 10, 4, 0, 30).toISOString(), tags: [] }] });
      await run("start focus session");
      await vi.waitFor(() => expect(store.runningFocus).not.toBeNull());
      await store.flush();
      expect(server.state.focusSessions[0]).toMatchObject({ task_id: "t1", planned_minutes: 36 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks the task row that had focus as won't do, and Undo reopens it", async () => {
    const { server, store } = await boot({ tasks: [{ id: "t1", title: "Fix the gate", status: "inbox", position: 1, tags: [] }] });
    location.hash = "#/tasks/list";
    const check = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-ref="task:t1"] .check-btn') ?? Promise.reject(new Error("no row")), { timeout: SLOW });
    check.focus();
    await run("mark as won't do");
    await waitFor(() => expect(store.tasks.get("t1")?.status).toBe("wont_do"));
    await store.flush();
    expect(server.state.tasks[0]).toMatchObject({ status: "wont_do", completed_at: null });
    const undo = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!;
    undo.click();
    await waitFor(() => expect(store.tasks.get("t1")?.status).toBe("inbox"));
  });

  it("offers no won't do when no task row had focus", async () => {
    await boot({ tasks: [{ id: "t1", title: "Fix the gate", status: "inbox", position: 1, tags: [] }] });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await openField();
    fireEvent.input(input, { target: { value: "won't do" } });
    await wait(50);
    expect(groups().flatMap((g) => g.rows.map(([label]) => label))).not.toContain("Mark as won't do");
  });
});

describe("today's tray on another page", () => {
  it("opens today's capture while Today shows yesterday, and gives focus back on close", async () => {
    await boot();
    location.hash = "#/today";
    await waitFor(() => expect(document.querySelector('[aria-label="Previous day"]')).not.toBeNull(), { timeout: SLOW });
    fireEvent.click(document.querySelector<HTMLElement>('[aria-label="Previous day"]')!);
    await wait();
    expect(document.querySelector(".content .today-tray h2")?.textContent).toContain("Yesterday's note");
    const button = document.querySelector<HTMLElement>('footer.status [aria-label="Settings"]')!;
    button.focus();
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    const tray = document.querySelector<HTMLElement>(".app > .today-tray");
    expect(tray?.querySelector("h2")?.textContent).toContain("Today's note");
    expect(document.activeElement).toBe(tray!.querySelector("textarea"));

    fireEvent.keyDown(tray!.querySelector("textarea")!, { key: "Escape" });
    await wait();
    expect(document.querySelector(".app > .today-tray")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("opens with this device's date before the day has loaded", async () => {
    const server = fakeServer();
    server.state.down = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    location.hash = "#/tasks";
    // The shell mounts once /me has answered or failed.
    await waitFor(() => expect(document.querySelector(".app .side")).not.toBeNull(), { timeout: SLOW });
    expect(store.today).toBeFalsy();
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    expect(document.querySelector(".app > .today-tray h2")?.textContent).toContain("Today's note");
  });
});

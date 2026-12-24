// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages";
import type { Nav, Screen } from "../src/screens/shell";

// The editors measure text, which jsdom can't do.
beforeAll(() => {
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
});

const RICH = ".rich-host .ProseMirror";
const SOURCE = ".source-host .cm-content";
const MODES = [["Edit", RICH], ["Source", SOURCE]] as const;

let screen: Screen;
afterEach(() => { screen.dispose!(); screen.el.remove(); localStorage.clear(); });

const el = <T extends HTMLElement>(selector: string) => vi.waitFor(() => screen.el.querySelector<T>(selector) ?? Promise.reject(new Error(`no ${selector}`)), { timeout: 10000 });
const title = () => screen.el.querySelector<HTMLTextAreaElement>(".title-input")!;
const text = (selector: string) => screen.el.querySelector(selector)!.textContent;

async function open(page: { title: string; body: string } | null) {
  const server = fakeServer({ tasks: [], pages: page ? [{ id: "p1", updated_at: "2026-11-01T10:00:00Z", ...page }] : [] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  screen = pageScreen(store, { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav, page && "p1");
  document.body.append(screen.el);
  await el(RICH);
  return store;
}
async function show(mode: string, selector: string) {
  screen.el.querySelector<HTMLButtonElement>(`.mode button[aria-label=${mode}]`)!.click();
  await el(selector);
}
// The caret goes after `words`.
async function caretAfter(selector: string, words: string) {
  const editor = await el(selector);
  const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  while (walk.nextNode() && !walk.currentNode.nodeValue!.includes(words));
  editor.focus();
  getSelection()!.collapse(walk.currentNode, walk.currentNode.nodeValue!.indexOf(words) + words.length);
  document.dispatchEvent(new Event("selectionchange"));
}
function insert(selector: string, words: string) {
  const data = { files: [], items: [], types: ["text/plain"], getData: (type: string) => (/^text/.test(type) && type !== "text/html" ? words : "") };
  screen.el.querySelector(selector)!.dispatchEvent(Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: data }));
}
function press(selector: string, key: string, more: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  screen.el.querySelector(selector)!.dispatchEvent(event);
  return event;
}

describe("the title and the text", () => {
  it("keeps the focus of a new note in its title when the shell asks for the screen's focus", async () => {
    await open(null);
    expect(screen.focus!()).toBe(true);
    expect(document.activeElement).toBe(title());
  });

  it.each(MODES)("goes from the first line to the end of the title on Up in %s mode, and stays in the text on a later line", async (mode, selector) => {
    await open({ title: "Trip", body: "First\n\nSecond\n" });
    await show(mode, selector);
    await caretAfter(selector, "Second");
    press(selector, "ArrowUp");
    expect(document.activeElement).not.toBe(title());
    await caretAfter(selector, "Fir");
    press(selector, "ArrowUp");
    expect(document.activeElement).toBe(title());
    expect(title().selectionStart).toBe("Trip".length);
  });

  it.each(MODES)("goes from the title to the start of the text on Down in %s mode, wherever the caret was in the text", async (mode, selector) => {
    await open({ title: "Trip", body: "First\n\nSecond\n" });
    await show(mode, selector);
    await caretAfter(selector, "Second");
    title().focus();
    press(".title-input", "ArrowDown", { shiftKey: true });
    expect(document.activeElement).toBe(title());
    press(".title-input", "ArrowDown");
    expect(document.activeElement).toBe(screen.el.querySelector(selector));
    insert(selector, "Very ");
    expect(text(selector)).toMatch(/^Very First/);
  });
});

it("opens the insert menu with only the rows that match on Tab after '/tab'", async () => {
  await open({ title: "Trip", body: "Pack\n" });
  await caretAfter(RICH, "Pack");
  insert(RICH, " /tab");
  expect(press(RICH, "Tab").defaultPrevented).toBe(true);
  await vi.waitFor(() => expect([...document.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual(["Table"]));
  press(RICH, "Tab");
  expect(text(`${RICH} > p`)).toBe("Pack ");
  expect(screen.el.querySelector(`${RICH} table`)).not.toBeNull();
});

describe("writing mode", () => {
  it.each([
    ["Escape", (): void => { screen.shortcut!(new KeyboardEvent("keydown", { key: "Escape" })); }],
    ["Leave writing mode", (): void => screen.el.querySelector<HTMLButtonElement>(".writing-exit")!.click()]
  ])("ends with the focus in the text on %s from its button", async (_name, leave) => {
    await open({ title: "Trip", body: "Pack\n" });
    screen.el.querySelector<HTMLButtonElement>(".writing-toggle")!.click();
    (await el(".writing-exit")).focus();
    leave();
    expect(screen.el.querySelector(".writing-exit")).toBeNull();
    expect(document.activeElement).toBe(screen.el.querySelector(RICH));
  });

  it("leaves Escape and its own shortcut to the app when no list in the note takes them", async () => {
    await open({ title: "Trip", body: "Pack\n" });
    await caretAfter(RICH, "Pack");
    expect(press(RICH, "Escape").defaultPrevented).toBe(false);
    expect(press(RICH, "Enter", { code: "Enter", ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(text(RICH)).toBe("Pack");
  });

  it.each(MODES)("takes Escape once in %s mode to turn down the answer offered after a sum", async (mode, selector) => {
    await open({ title: "Trip", body: "5 km in mi =\n" });
    await show(mode, selector);
    await caretAfter(selector, "mi =");
    await el(`${selector} .line-value-ghost`);
    expect(press(selector, "Escape").defaultPrevented).toBe(true);
    expect(screen.el.querySelector(".line-value-ghost")).toBeNull();
    expect(press(selector, "Escape").defaultPrevented).toBe(false);
  });
});

describe("a switch to read mode and back", () => {
  it.each(MODES)("keeps the undo list and the caret of %s mode", async (mode, selector) => {
    await open({ title: "Trip", body: "Pack bags\n\nLast\n" });
    await show(mode, selector);
    await caretAfter(selector, "Pack");
    insert(selector, " two");
    await show("Read", ".title-input");
    expect(screen.el.querySelector(selector)).toBeNull();
    await show(mode, selector);
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.el.querySelector(selector)));
    insert(selector, " big");
    expect(text(selector)).toContain("Pack two big bags");
    press(selector, "z", { ctrlKey: true });
    press(selector, "z", { ctrlKey: true });
    expect(text(selector)).toContain("Pack bags");
  });

  it.each(MODES)("shows a line added elsewhere meanwhile in %s mode, which undo leaves", async (mode, selector) => {
    const store = await open({ title: "Trip", body: "Pack bags\n" });
    await show(mode, selector);
    await caretAfter(selector, "Pack");
    insert(selector, " two");
    await show("Read", ".title-input");
    await vi.waitFor(() => expect(store.pages.get("p1")!.body).toBe("Pack two bags\n"));
    await store.flush();
    await store.updatePage("p1", { body: "Pack two bags\n\nLast\n" });
    await show(mode, selector);
    press(selector, "z", { ctrlKey: true });
    expect(text(selector)).toContain("Last");
  });

  it.each(MODES.flatMap((m) => [[...m, 0], [...m, 31]] as const))("keeps the link of a task added in %s mode (%s) when undo is pressed after it, %i seconds later", async (mode, selector, seconds) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    const store = await open({ title: "Trip", body: "call the landlord on friday\n" });
    await show(mode, selector);
    (await el<HTMLButtonElement>(".sg-dots .mark-dot")).click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Add task")!.click();
    const linked = () => expect(store.pages.get("p1")!.body).toContain("](aquamarine:aquamarine/task-");
    await vi.waitFor(linked);
    await vi.advanceTimersByTimeAsync(seconds * 1000);
    await show("Read", ".title-input");
    await show(mode, selector);
    for (let i = 0; i < 3; i++) press(selector, "z", { ctrlKey: true });
    // Longer than the note waits before it saves.
    await new Promise((r) => setTimeout(r, 1000));
    linked();
    expect(store.tasks.size).toBe(1);
  });
});

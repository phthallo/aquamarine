// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { watchFocus } from "../src/focus_return";
import { EditorView } from "@codemirror/view";
import { clearNote, undoLast } from "../src/notify";
import { pageScreen } from "../src/screens/pages";
import { replacedText } from "../src/screens/note_find";
import type { Nav, Screen } from "../src/screens/shell";

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
});
afterEach(() => clearNote());

const field = (label: string) => document.querySelector<HTMLInputElement>(`.note-find input[aria-label="${label}"]`);
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".note-find button, #note button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === text)!;
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const count = () => document.querySelector(".find-count")?.textContent;

async function open(page: Record<string, unknown>, mode?: "Read" | "Edit" | "Source") {
  const server = fakeServer({ pages: [{ id: "p1", title: "Fair", updated_at: "2026-11-01T10:00:00Z", ...page }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const screen = pageScreen(store, { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav, "p1");
  document.body.append(screen.el);
  onTestFinished(() => { screen.dispose?.();screen.el.remove(); });
  if (mode) {
    (await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(`.mode button[aria-label=${mode}]`) ?? Promise.reject(new Error("no mode buttons")))).click();
    await vi.waitFor(() => expect(screen.el.querySelector({ Read: ".prose:not(.rich)", Edit: ".ProseMirror", Source: ".cm-content" }[mode])).not.toBeNull(), { timeout: 10000 });
  }
  return { screen, store };
}
const ctrlF = (screen: Screen) => screen.shortcut!(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true }));

describe("Find in a note", () => {
  it("opens with Ctrl+F, replaces all with a notice that names it, and undoes from the notice", async () => {
    const { screen } = await open({ body: "Hall, Hall and [[Hall hire]]" }, "Edit");
    expect(ctrlF(screen)).toBe(true);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(field("Find")));
    type(field("Find")!, "Hall");
    await vi.waitFor(() => expect(count()).toBe("1 of 3"));
    type(field("Replace with")!, "Dock");
    button("Replace all").click();
    const text = () => screen.el.querySelector(".ProseMirror")!.textContent;
    expect(text()).toMatch(/^Dock, Dock and Hall hire/);
    expect(document.getElementById("note")!.textContent).toContain("Replaced 2 “Hall” with “Dock”. 1 link was left.");
    button("Undo").click();
    await vi.waitFor(() => expect(text()).toMatch(/^Hall, Hall and Hall hire/));
    // The browser's own find, for a second press in the card.
    expect(ctrlF(screen)).toBe(false);
    press(field("Find")!, "Escape");
    expect(field("Find")).toBeNull();
    expect(document.activeElement).toBe(screen.el.querySelector(".ProseMirror"));
  });

  it.each(["Edit", "Source"] as const)("makes no task from a to-do that Replace all changed, and undoes it whole in %s", async (mode) => {
    const { screen } = await open({ body: "- [ ] Pay the Hall deposit" }, mode);
    onTestFinished(watchFocus());
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    type(field("Find")!, "Hall");
    type(field("Replace with")!, "Dock");
    await vi.waitFor(() => expect(count()).toBe("1 of 1"));
    button("Replace all").focus();
    button("Replace all").click();
    // The button is off with no match left, and Escape still has to close the card.
    await vi.waitFor(() => expect(document.activeElement).toBe(field("Find")));
    // Auto would have made the task and its link by now.
    await new Promise((done) => setTimeout(done, 500));
    const editor = () => screen.el.querySelector(mode === "Edit" ? ".ProseMirror" : ".cm-content")!;
    expect(editor().textContent).toContain("Pay the Dock deposit");
    expect(editor().innerHTML).not.toContain("aquamarine");
    button("Undo").click();
    await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Undone: Replaced 1 “Hall” with “Dock”"));
    expect(editor().textContent).toContain("Pay the Hall deposit");
  });

  it("only finds in read mode", async () => {
    const { screen } = await open({ body: "Hall and Hall" }, "Read");
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    expect(field("Replace with")).toBeNull();
    type(field("Find")!, "hall");
    press(field("Find")!, "Enter");
    expect(count()).toBe("2 of 2");
    type(field("Find")!, "Dock");
    await vi.waitFor(() => expect(count()).toBe("No matches"));
    expect(button("Next").disabled).toBe(true);
  });

  it("goes past a link with Enter in Replace, and only shows a match of words just typed", async () => {
    const { screen } = await open({ body: "[[Hall hire]] and Hall" }, "Edit");
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    type(field("Find")!, "Hall");
    const by = field("Replace with")!;
    type(by, "Dock");
    press(by, "Enter");
    expect(count()).toBe("1 of 2");
    press(by, "Enter");
    expect(count()).toBe("2 of 2");
    press(by, "Enter");
    const text = () => screen.el.querySelector(".ProseMirror")!.textContent;
    expect(text()).toMatch(/^Hall hire and Dock/);
    type(field("Find")!, "and");
    press(by, "Enter");
    expect(text()).toMatch(/^Hall hire and Dock/);
    expect(count()).toBe("1 of 1");
  });

  it("only closes the keyboard with Enter in Replace on touch", async () => {
    const real = window.matchMedia;
    onTestFinished(() => { window.matchMedia = real; });
    window.matchMedia = ((q: string) => ({ matches: q === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const { screen } = await open({ body: "Hall" }, "Edit");
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    type(field("Find")!, "Hall");
    await vi.waitFor(() => expect(count()).toBe("1 of 1"));
    const by = field("Replace with")!;
    type(by, "Dock");
    by.focus();
    press(by, "Enter");
    expect(document.activeElement).not.toBe(by);
    expect(screen.el.querySelector(".ProseMirror")!.textContent).toContain("Hall");
  });

  it("leaves text rewritten after Replace all to the app's own undo", async () => {
    const { screen } = await open({ body: "cat and cat" }, "Source");
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    type(field("Find")!, "cat");
    type(field("Replace with")!, "x");
    await vi.waitFor(() => expect(count()).toBe("1 of 2"));
    button("Replace all").click();
    const view = EditorView.findFromDOM(screen.el.querySelector<HTMLElement>(".cm-editor")!)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "a" }, userEvent: "input.type" });
    view.dispatch({ changes: { from: 1, insert: " box here" }, userEvent: "input.type" });
    await undoLast();
    expect(view.state.doc.toString()).toBe("a box here");
    expect(document.getElementById("note")!.textContent).toContain("edited after the change");
  });

  it("leaves the note's spacing alone when the card covers the match", async () => {
    const { screen } = await open({ body: "two lamps" }, "Edit");
    const parts = [screen.el, ...screen.el.querySelectorAll(".note-head, .note-head > *, .note-head ~ *")];
    const spacing = () => parts.map((el) => el.getAttribute("style") ?? "");
    const before = spacing();
    // jsdom has no layout: the text fills a 550px pane, and the card is over it.
    document.documentElement.scrollTop = 0;
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(550);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.matches(".find-card") ? new DOMRect(150, 36, 380, 90) : new DOMRect(10, 40, 520, 20);
    });
    onTestFinished(() => { vi.restoreAllMocks(); });
    ctrlF(screen);
    await vi.waitFor(() => expect(field("Find")).not.toBeNull());
    expect(spacing()).toEqual(before);
    type(field("Find")!, "lamps");
    await vi.waitFor(() => expect(count()).toBe("1 of 1"));
    button("Next").click();
    expect(spacing()).toEqual(before);
    press(field("Find")!, "Escape");
    expect(spacing()).toEqual(before);
  });

  it.each([
    ["a locked note", { locked: true, body: null }],
    ["a canvas", { kind: "canvas", body: "{\"nodes\":[],\"edges\":[]}" }]
  ])("leaves Ctrl+F to the browser in %s", async (_, page) => {
    const { screen } = await open(page);
    expect(ctrlF(screen)).toBe(false);
  });
});

describe("the notice after Replace all", () => {
  it.each([
    ["Hall", "Dock", { replaced: 5, links: 0, others: 0 }, "Replaced 5 “Hall” with “Dock”"],
    ["Hall", "", { replaced: 5, links: 2, others: 0 }, "Removed 5 “Hall”. 2 links were left."],
    ["Hall", "Dock", { replaced: 1, links: 1, others: 1 }, "Replaced 1 “Hall” with “Dock”. 2 were left."],
    ["Hall", "Dock", { replaced: 0, links: 1, others: 0 }, "Nothing was replaced. 1 link was left."],
    ["a".repeat(40), "b", { replaced: 1, links: 0, others: 0 }, `Replaced 1 “${"a".repeat(29)}…” with “b”`]
  ])("for %s and “%s”", (find, by, done, said) => {
    expect(replacedText(find, by, done)).toBe(said);
  });
});

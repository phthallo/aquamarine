import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { fitTables } from "../src/table_fit";
import { createState, createView } from "../src/editor/rich";
import { fromMarkdown } from "../src/editor/markdown_doc";
import { render } from "../src/markdown_render";
import { repoRoot } from "./css_rules";
import { screen } from "./screen_media";

// jsdom lays nothing out: the page is `page` wide, and a table that isn't
// stacked needs 100 px for each of its columns.
let page = 0;
const observers = new Set<() => void>();
const queries = new Set<() => void>();
const turn = (width: number, height: number, note = width) => {
  page = note;
  screen(width, height, "coarse");
  const media = window.matchMedia;
  vi.stubGlobal("matchMedia", (query: string) => ({ ...media(query), addEventListener: (_: string, run: () => void) => queries.add(run), removeEventListener: (_: string, run: () => void) => queries.delete(run) }));
  queries.forEach((run) => run());
  observers.forEach((run) => run());
};
const columns = (el: Element) => {
  const table = el.matches("table") ? el as HTMLTableElement : el.querySelector("table");
  return !table || table.dataset.stacked !== undefined ? 0 : Math.max(...[...table.rows].map((row) => row.cells.length));
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private run: () => void) {}
    observe() { observers.add(this.run); this.run(); }
    disconnect() { observers.delete(this.run); }
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => page);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) { return Math.max(page, columns(this) * 100); });
  turn(390, 844);
});
afterEach(() => { observers.clear(); queries.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const five = "| Supplier | Contact | | Total | Notes |\n| --- | --- | --- | --: | --- |\n| Harbour Print | Sam Lee | x | | Badges |\n";
const cells = (root: Element) => [...root.querySelectorAll<HTMLElement>("td")].map((c) => [c.dataset.label, c.hasAttribute("data-empty")]);
const named = [["Supplier", false], ["Contact", false], ["", false], ["Total", true], ["Notes", false]];

describe("tables on a phone", () => {
  it("stacks a rendered table that doesn't fit, with each column's name on its cells, and decides again when the phone turns or the text changes", async () => {
    const el = document.createElement("div");
    el.innerHTML = render(five);
    const dispose = createRoot((dispose) => { fitTables(el); return dispose; });
    const stacked = () => [...el.querySelectorAll("table")].map((t) => t.dataset.stacked);
    expect(stacked()).toEqual(["named"]);
    expect(cells(el)).toEqual(named);
    turn(844, 390);
    expect(stacked()).toEqual([undefined]);
    turn(390, 844);
    expect(stacked()).toEqual(["named"]);
    el.innerHTML = render("| a | b |\n| - | - |\n| 1 | 2 |\n\n<table><tr><td colspan=\"4\">wide</td></tr><tr><td>1</td><td>2</td><td>3</td><td>4</td></tr></table>\n\n| | | | |\n| - | - | - | - |\n| 1 | 2 | 3 | 4 |\n");
    await vi.waitFor(() => expect(stacked()).toEqual([undefined, "plain", "plain"]));
    // A larger window that leaves the note as wide as it was.
    turn(1200, 800, 390);
    expect(stacked()).toEqual([undefined, undefined, undefined]);
    dispose();
    expect(queries.size).toBe(0);
  });

  it.each([
    ["with names", "| a | b | c | d |", ["none", "block", "none"]],
    ["with no text", "| | | | |", ["none", "block", "none"]],
    ["over spanning cells", "<tr><th>a</th><th colspan=\"3\">b</th></tr>", ["block", "block", "none"]]
  ])("shows no empty row in read mode, under a header row %s", (_, head, shown) => {
    const style = document.createElement("style");
    style.textContent = readFileSync(join(repoRoot, "clients/app/src/styles/table_fit.css"), "utf8");
    const el = document.createElement("div");
    el.className = "prose";
    el.innerHTML = head.startsWith("|") ? render(`${head}\n| - | - | - | - |\n| 1 | 2 | 3 | 4 |\n| | | | |\n`)
      : `<table>${head}<tr><td>1</td><td>2</td><td>3</td><td>4</td></tr><tr><td></td><td></td><td></td><td></td></tr></table>`;
    const doc = document.createElement("div");
    doc.className = "doc";
    doc.append(el);
    document.body.append(style, doc);
    const dispose = createRoot((dispose) => { fitTables(el); return dispose; });
    expect([...el.querySelectorAll("tr")].map((row) => getComputedStyle(row).display)).toEqual(shown);
    dispose();
    style.remove();
    doc.remove();
  });

  it("keeps a table's layout in the editor until the caret leaves it, with its names kept current, and changes nothing in the note", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const doc = fromMarkdown(`${five}\nAfter\n`).doc;
    const options = { placeholder: "", renderRaw: render, onChange() {}, onSelection() {}, onLinkKey() {}, onOpen() {} };
    const view: EditorView = createView(host, createState(doc, options), options);
    const stacked = () => host.querySelector("table")!.dataset.stacked;
    const caretAfter = (text: string) => {
      let at = 0;
      view.state.doc.descendants((node, pos) => { if (node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + text.length; });
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
    };
    expect(stacked()).toBe("named");
    expect(cells(host)).toEqual(named);
    expect(view.state.doc.eq(doc)).toBe(true);

    caretAfter("Contact");
    view.dispatch(view.state.tr.insertText("s"));
    expect(cells(host)[1]).toEqual(["Contacts", false]);
    host.querySelector<HTMLElement>(".table-add-row")!.click();
    expect(cells(host).slice(5)).toEqual(["Supplier", "Contacts", "", "Total", "Notes"].map((name) => [name, true]));

    // The table would fit now, but it is still being written in.
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(() => page);
    view.dispatch(view.state.tr.insertText("!"));
    expect(stacked()).toBe("named");
    caretAfter("After");
    expect(stacked()).toBeUndefined();
    view.destroy();
  });
});

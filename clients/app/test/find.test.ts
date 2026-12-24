// @vitest-environment jsdom
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { redo as richRedo, undo as richUndo } from "prosemirror-history";
import type { Mark } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import { redo as sourceRedo, undo as sourceUndo } from "@codemirror/commands";
import { fromMarkdown, schema, toMarkdown } from "../src/editor/markdown_doc";
import { createState, createView, replaceState } from "../src/editor/rich";
import { createSource, syncSource } from "../src/editor/source";
import { richFinder } from "../src/editor/find_rich";
import { sourceFinder } from "../src/editor/find_source";
import { readFinder } from "../src/editor/find_read";
import type { Finder, FindStatus } from "../src/editor/find";
import { EditedSince } from "../src/notify";
import { wasmReady } from "../src/wasm";

beforeAll(async () => {
  await wasmReady;
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
});

interface Editing {
  finder: Finder;
  status: FindStatus;
  text: () => string;
  undo: () => void;
  redo: () => void;
  // Types `insert` right before the first `at`.
  typeBefore: (at: string, insert: string) => void;
  // Selects the whole text and types `text` over it, one letter at a time.
  rewrite: (text: string) => void;
  // Loads the text as another device saved it.
  replaceDoc: (next: string) => void;
}

function rich(markdown: string): Editing & { format: (text: string, mark: Mark) => void } {
  const { finder, plugin } = richFinder((node) => String(node.attrs.label));
  const parsed = fromMarkdown(markdown);
  const options = { placeholder: "", plugins: [plugin] };
  const view = createView(document.body.appendChild(document.createElement("div")), createState(parsed.doc, options), {
    ...options, renderRaw: (s) => s, onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {}
  });
  onTestFinished(() => view.destroy());
  const placeOf = (text: string) => {
    let pos = -1;
    view.state.doc.descendants((node, p) => { if (pos < 0 && node.isText && node.text!.includes(text)) pos = p + node.text!.indexOf(text); });
    return pos;
  };
  const editing: ReturnType<typeof rich> = {
    finder,
    status: { count: 0, now: 0, fixed: false },
    text: () => toMarkdown(view.state.doc, parsed).trimEnd(),
    undo: () => void richUndo(view.state, view.dispatch),
    redo: () => void richRedo(view.state, view.dispatch),
    typeBefore: (at, insert) => view.dispatch(view.state.tr.insertText(insert, placeOf(at))),
    format(text, mark) {
      const from = placeOf(text);
      view.dispatch(view.state.tr.addMark(from, from + text.length, mark));
    },
    rewrite(text) {
      view.dispatch(view.state.tr.setSelection(TextSelection.between(view.state.doc.resolve(0), view.state.doc.resolve(view.state.doc.content.size))));
      for (const letter of text) view.dispatch(view.state.tr.insertText(letter));
    },
    replaceDoc: (next) => view.updateState(replaceState(view.state, fromMarkdown(next).doc, options))
  };
  finder.watch((status) => { editing.status = status; });
  return editing;
}

function source(markdown: string): Editing {
  const { finder, extension } = sourceFinder();
  const view = createSource(document.body.appendChild(document.createElement("div")), markdown, { placeholder: "", onChange: () => {}, extensions: [extension] });
  onTestFinished(() => view.destroy());
  let status: FindStatus = { count: 0, now: 0, fixed: false };
  finder.watch((next) => { status = next; });
  return {
    finder,
    get status() { return status; },
    text: () => view.state.doc.toString(),
    undo: () => void sourceUndo(view),
    redo: () => void sourceRedo(view),
    typeBefore: (at, insert) => view.dispatch({ changes: { from: view.state.doc.toString().indexOf(at), insert }, userEvent: "input.type" }),
    rewrite(text) {
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
      for (const letter of text) view.dispatch(view.state.replaceSelection(letter), { userEvent: "input.type" });
    },
    replaceDoc: (next) => syncSource(view, next)
  };
}

describe("replace all in the rich editor", () => {
  it.each([
    ["words split across bold, which take the first letter's marks", "At Wharf **Hall** today", "Wharf Hall", "Dock", "At Dock today", 1, 0, 0],
    ["code blocks", "Hall\n\n```\nHall = 1\n```", "Hall", "Dock", "Dock\n\n```\nDock = 1\n```", 2, 0, 0],
    ["a link's words but not its address", "[Hall](https://hall.test/Hall)", "Hall", "Dock", "[Dock](https://hall.test/Hall)", 1, 0, 0],
    ["no [[names]]", "Hall and [[Hall hire]]", "Hall", "Dock", "Dock and [[Hall hire]]", 1, 1, 0],
    ["no words that are part link", "Big [Hall](https://a.test)", "big hall", "Dock", "Big [Hall](https://a.test)", 0, 1, 0],
    ["no link's whole words with nothing", "Hall [Hall](https://a.test)", "Hall", "", "[Hall](https://a.test)", 1, 1, 0],
    ["a callout's title, taking $& as written", "> [!note] Hall and Hall\n> Hall", "Hall", "$&", "> [!note] $& and $&\n> $&", 3, 0, 0],
    ["signs as written", "a.b axb (a.b)", "a.b", "c", "c axb (c)", 2, 0, 0],
    ["no web address, except in code", "Hall https://hall.test/x www.hall.test `https://hall.test`", "Hall", "Dock", "Dock https://hall.test/x www.hall.test `https://Dock.test`", 2, 2, 0],
    ["no [[name]] or address in a callout's title", "> [!note] Hall [[Hall hire]] [the hall](https://hall.test/a) www.hall.test\n> x", "Hall", "Dock", "> [!note] Dock [[Hall hire]] [the Dock](https://hall.test/a) www.hall.test\n> x", 2, 3, 0]
  ])("changes %s, and undoes it from the notice", (_, before, find, by, after, replaced, links, others) => {
    const { finder, text } = rich(before);
    const whole = text();
    finder.search({ text: find, matchCase: false });
    const done = finder.replaceAll!(by)!;
    expect(done).toMatchObject({ replaced, links, others });
    expect(text().trim()).toBe(after);
    if (replaced) expect(done.undo()).toBe(0);
    expect(text()).toBe(whole);
  });

  it("counts each place in a callout's title edited since", () => {
    const e = rich("> [!note] Hall and Hall\n> Hall");
    e.finder.search({ text: "Hall", matchCase: false });
    const done = e.finder.replaceAll!("Dock")!;
    e.finder.search({ text: "and", matchCase: false });
    e.finder.replace!("or");
    expect(done.undo()).toBe(2);
    expect(e.text()).toBe("> [!note] Dock or Dock\n> Hall");
  });

  it("finds a [[name]] by the words shown, and Replace leaves it", () => {
    const e = rich("See [[Roadmap|the plan]] and the plan");
    e.finder.search({ text: "the plan", matchCase: false });
    expect(e.status).toEqual({ count: 2, now: 1, fixed: true });
    e.finder.replace!("it");
    expect(e.status).toEqual({ count: 2, now: 2, fixed: false });
    expect(e.text()).toBe("See [[Roadmap|the plan]] and the plan");
    e.finder.search({ text: "Roadmap", matchCase: false });
    expect(e.status.count).toBe(0);
  });

  it("leaves a place made bold since, and reports it", () => {
    const e = rich("Hall one, Hall two");
    e.finder.search({ text: "Hall", matchCase: false });
    const done = e.finder.replaceAll!("Dock")!;
    e.format("Dock two", schema.marks.strong.create());
    expect(done.undo()).toBe(1);
    expect(e.text()).toBe("Hall one, **Dock two**");
  });

  it("can't undo from the notice once the text was loaded again, and searches the new text", async () => {
    const e = rich("Hall Hall");
    e.finder.search({ text: "Hall", matchCase: false });
    const done = e.finder.replaceAll!("Dock")!;
    e.replaceDoc("Hall from a sync, Hall, Hall");
    await done.gone;
    expect(() => done.undo()).toThrow(EditedSince);
    expect(e.status.count).toBe(3);
  });
});

describe.each([["rich editor", rich], ["Markdown editor", source]] as const)("find in the %s", (_, open: (markdown: string) => Editing) => {
  it("stays at the same match when another device changes the text above and below it", () => {
    const e = open("cat one\n\ncat two\n\ncat three");
    e.finder.search({ text: "cat", matchCase: false });
    e.finder.step(1);
    e.replaceDoc("A cat from another device\n\ncat one\n\ncat two\n\ncat three\n\nA last cat");
    e.finder.replace!("dog");
    expect(e.text()).toBe("A cat from another device\n\ncat one\n\ndog two\n\ncat three\n\nA last cat");
  });

  it("goes round the matches in both directions, and matches case when asked", () => {
    const e = open("Hall hall HALL");
    e.finder.search({ text: "hall", matchCase: false });
    expect(e.status).toMatchObject({ count: 3, now: 1 });
    e.finder.step(-1);
    expect(e.status.now).toBe(3);
    e.finder.step(1);
    expect(e.status.now).toBe(1);
    e.finder.search({ text: "hall", matchCase: true });
    expect(e.status).toMatchObject({ count: 1, now: 1 });
  });

  it("replaces one at a time, never the words it put in", () => {
    const e = open("a b a");
    e.finder.search({ text: "a", matchCase: false });
    e.finder.replace!("aa");
    expect(e.text()).toBe("aa b a");
    expect(e.status).toMatchObject({ count: 3, now: 3 });
    e.finder.replace!("aa");
    expect(e.text()).toBe("aa b aa");
  });

  const replaced = (by = "Dock") => {
    const e = open("Hall one, Hall two, Hall three");
    e.finder.search({ text: "Hall", matchCase: false });
    return { e, run: e.finder.replaceAll!(by)! };
  };

  it("undoes Replace all in one step of the editor's undo, after which the notice's Undo is refused", () => {
    const { e, run } = replaced();
    expect(e.text()).toBe("Dock one, Dock two, Dock three");
    e.undo();
    expect(e.text()).toBe("Hall one, Hall two, Hall three");
    expect(() => run.undo()).toThrow(EditedSince);
    e.redo();
    expect(run.undo()).toBe(0);
    expect(e.text()).toBe("Hall one, Hall two, Hall three");
  });

  it("undoes from the notice what the editor's undo can put back, and redoes", () => {
    const { e, run } = replaced();
    expect(run.undo()).toBe(0);
    expect(e.text()).toBe("Hall one, Hall two, Hall three");
    expect(run.redo()).toBe(0);
    expect(e.text()).toBe("Dock one, Dock two, Dock three");
    e.undo();
    expect(e.text()).toBe("Hall one, Hall two, Hall three");
  });

  it.each([["hello yellow", "l", ""], ["a  b   c", " ", ""], ["aab", "a", "x"]])("puts back matches of “%s” that touch once, whichever Undo comes first", (before, find, by) => {
    const e = open(before);
    e.finder.search({ text: find, matchCase: false });
    const run = e.finder.replaceAll!(by)!;
    const after = e.text();
    expect(run.replaced).toBe(before.split(find).length - 1);
    e.undo();
    expect(e.text()).toBe(before);
    expect(() => run.undo()).toThrow(EditedSince);
    expect(e.text()).toBe(before);
    e.redo();
    expect(e.text()).toBe(after);
    expect(run.undo()).toBe(0);
    expect(e.text()).toBe(before);
    expect(run.redo()).toBe(0);
    expect(e.text()).toBe(after);
  });

  it("keeps later typing when the notice undoes, and leaves a place changed since", () => {
    const { e, run } = replaced();
    e.typeBefore("Dock two", "old ");
    e.typeBefore("ck three", "x");
    expect(run.undo()).toBe(1);
    expect(e.text()).toBe("Hall one, old Hall two, Doxck three");
  });

  it("puts removed words back once, whatever was typed in their place", () => {
    const { e, run } = replaced("");
    expect(e.text().trim()).toBe("one,  two,  three");
    e.typeBefore(" two", "new");
    expect(run.undo()).toBe(0);
    expect(e.text().replace(/(new)?Hall(new)? two/, "Hall two")).toBe("Hall one, Hall two, Hall three");
    expect(e.text()).toContain("new");
  });

  it.each([
    ["cat and cat", "x", "a box here"],
    ["cat", "x", "box"],
    ["cat one cat two cat", "", "hello"]
  ])("leaves a text written over “%s” after “%s” went in", (before, by, after) => {
    const e = open(before);
    e.finder.search({ text: "cat", matchCase: false });
    const run = e.finder.replaceAll!(by)!;
    e.rewrite(after);
    expect(() => run.undo()).toThrow(EditedSince);
    expect(e.text()).toBe(after);
  });

  it("finds words with a non-breaking space between them, and no part of a joined character", () => {
    const e = open("Wharf\u00A0Hall, Wharf Hall");
    e.finder.search({ text: "Wharf Hall", matchCase: false });
    expect(e.status.count).toBe(2);
    const joined = open("👍 👍🏽 👩‍💻 💻 e e\u0301 ❤️ ❤️‍🔥 1 1️⃣ हिन्दी ที่");
    for (const [text, count] of [["👍", 1], ["👩", 0], ["💻", 1], ["e", 1], ["❤", 1], ["1", 1], ["हिन्द", 1], ["ท", 1]] as const) {
      joined.finder.search({ text, matchCase: false });
      expect([text, joined.status.count]).toEqual([text, count]);
    }
    joined.finder.search({ text: "❤", matchCase: false });
    joined.finder.replace!("love");
    expect(joined.text()).toContain("e\u0301 love ❤️‍🔥");
  });

  it("replaces the match it shows after typing above it, and none when typing broke that match", async () => {
    const e = open("Hall one, Hall two");
    e.finder.search({ text: "Hall", matchCase: false });
    e.typeBefore("Hall one", "The ");
    e.finder.replace!("Dock");
    expect(e.text()).toBe("The Dock one, Hall two");
    e.typeBefore("ll two", "x");
    e.typeBefore("two", "Hall ");
    e.finder.replace!("Dock");
    expect(e.text()).toBe("The Dock one, Haxll Hall two");
    expect(e.status).toMatchObject({ count: 1, now: 1 });
    e.typeBefore("The", "Hall ");
    await vi.waitFor(() => expect(e.status.count).toBe(2));
  });
});

describe("a text loaded in the Markdown editor", () => {
  it("adds no blank lines for Windows line breaks", () => {
    const e = source("one\ntwo\nthree\nfour");
    e.replaceDoc("one\r\ntwo\r\nthree\r\n4");
    expect(e.text()).toBe("one\ntwo\nthree\n4");
  });

  it("is reported as loaded, and typing after it isn't", async () => {
    const e = source("Hall one\nHall two");
    const reports: [number, boolean | undefined][] = [];
    e.finder.watch(({ count }, loaded) => { reports.push([count, loaded]); });
    e.finder.search({ text: "Hall", matchCase: false });
    e.replaceDoc("one\nHall two");
    await vi.waitFor(() => expect(reports).toEqual([[2, false], [1, true]]));
    e.typeBefore("one", "Hall ");
    await vi.waitFor(() => expect(reports.at(-1)).toEqual([2, false]));
  });
});

describe("find in the reader", () => {
  it("matches across inline marks, not across blocks or in hidden text, and opens a fold around a match", () => {
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => root.remove());
    root.innerHTML = "<p>The <b>Wharf</b>\nHall</p><ul><li>Wharf</li><li>Hall</li></ul><p>Wharf<br>Hall <span class=\"sr-only\">Wharf Hall</span></p><details><summary>More</summary><p>Wharf Hall</p></details>";
    const finder = readFinder(root, () => 0);
    let status: FindStatus | undefined;
    finder.watch((next) => { status = next; });
    finder.search({ text: "wharf hall", matchCase: false });
    expect(status).toEqual({ count: 2, now: 1, fixed: false });
    finder.step(1);
    finder.rect();
    expect(root.querySelector("details")!.open).toBe(true);
    finder.stop!();
  });
});

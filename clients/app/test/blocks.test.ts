import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Node, ResolvedPos, Slice } from "prosemirror-model";
import { NodeSelection, TextSelection, type Selection } from "prosemirror-state";
import * as pmView from "prosemirror-view";
import type { EditorView } from "prosemirror-view";
import { undo } from "prosemirror-history";
import { forceParsing } from "@codemirror/language";
import { fromMarkdown, toMarkdown, schema } from "../src/editor/markdown_doc";
import { command, createState, createView, type Format } from "../src/editor/rich";
import { moveBlock, setColumnWidths, type Drop } from "../src/editor/blocks";
import { render } from "../src/markdown_render";
import { createSource } from "../src/editor/source";

const n = schema.nodes;

// Notes that must come back as written when nothing is edited.
const UNCHANGED: [string, string][] = [
  ["two columns", "%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%\n"],
  ["widths", "%% col-start %%\n%% col-break:40 %%\nleft\n%% col-break:60 %%\nright\n%% col-end %%\n"],
  ["other style tokens", "%% col-start:b:1,bg:blue %%\n%% col-break:w:30,pad:2 %%\na\n%% col-break:nonsense %%\nb\n%% col-end %%\n"],
  ["widths out of range", "%% col-start %%\n%% col-break:0 %%\na\n%% col-break:150 %%\nb\n%% col-break:12.5 %%\nc\n%% col-end %%\n"],
  ["upper case and loose spacing", "%%COL-START%%\n%%  Col-Break : 40  %%  \nleft\n%%col-break%%\t\nright\n%%   col-end   %%\n"],
  ["blank lines around markers", "before\n\n%% col-start %%\n\n%% col-break %%\n\nleft\n\n\n%% col-break %%\n\nright\n\n%% col-end %%\n\nafter\n"],
  ["text touching the markers", "before\n%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%\nafter\n"],
  ["text before the first break", "%% col-start %%\nstray line\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%\n"],
  ["one column", "%% col-start %%\n%% col-break %%\nalone\n%% col-end %%\n"],
  ["empty columns", "%% col-start %%\n%% col-break %%\n%% col-break %%\n\n%% col-break %%\nlast\n%% col-end %%\n"],
  ["no columns between start and end", "%% col-start %%\ntext\n%% col-end %%\n"],
  ["start never closed", "%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n"],
  ["end without a start", "text\n%% col-end %%\nmore\n"],
  ["break outside a layout", "a\n\n%% col-break:40 %%\n\nb\n"],
  ["indented markers are text", "  %% col-start %%\n  %% col-break %%\nleft\n  %% col-end %%\n"],
  ["markers in fenced code", "```\n%% col-start %%\n%% col-break %%\n```\n\n%% col-end %%\n"],
  ["fenced code in a column", "%% col-start %%\n%% col-break %%\n```md\n%% col-break %%\n%% col-end %%\n```\n%% col-break %%\nright\n%% col-end %%\n"],
  ["layout in a layout", "%% col-start %%\n%% col-break %%\n%% col-start %%\n%% col-break %%\ninner a\n%% col-break %%\ninner b\n%% col-end %%\n%% col-break %%\nouter b\n%% col-end %%\n"],
  ["two layouts", "%% col-start %%\n%% col-break %%\na\n%% col-end %%\n%% col-start %%\n%% col-break %%\nb\n%% col-end %%\n"],
  ["no newline at the end", "%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%"],
  ["blocks of every kind in a column", "%% col-start %%\n%% col-break:30 %%\n# Heading\ntext under it\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n%% col-break %%\n1) first\n2) second\n\n---\n\n<div>html</div>\n%% col-end %%\n"],
  ["link definition in a column", "%% col-start %%\n%% col-break %%\nsee [docs][d]\n\n[d]: https://example.test/d\n%% col-break %%\nright\n%% col-end %%\n"],
  ["callout in a column", "%% col-start %%\n%% col-break:40 %%\n> [!tip] Title\n> body\n%% col-break:60 %%\n> [!warning]\n> careful\n\nafter\n%% col-end %%\n"],
  ["callout", "> [!note] Title\n> body\n"],
  ["callout without a title", "> [!note]\n> body\n"],
  ["callout without a body", "> [!note] Only a title\n"],
  ["bare callout", "> [!note]\n"],
  ["folded callouts", "> [!faq]- Closed\n> a\n\n> [!faq]+ Open\n> b\n"],
  ["unknown and upper-case types", "> [!WARNING] Loud\n> a\n\n> [!recipe] Mine\n> b\n"],
  ["title with formatting", "> [!info] A **bold** title with [[Link|a link]] and `code`\n> body\n"],
  ["loose spacing", ">[!note]   Title   \n>body\n>  indented\n"],
  ["tabs after the type", "> [!note]\tTitle\n> body\n"],
  ["lazy continuation", "> [!note] Title\nlazy line\n"],
  ["blank quote lines", "> [!note] Title\n>\n> first\n>\n> second\n>\n"],
  ["blocks in a callout", "> [!example] Blocks\n> - one\n> - two\n>\n> ```js\n> const a = 1;\n> ```\n>\n> | a | b |\n> |---|---|\n"],
  ["callout in a callout", "> [!note] Outer\n> text\n>\n> > [!tip] Inner\n> > deep\n"],
  ["callout in a list", "- item\n\n  > [!note] In a list\n  > body\n"],
  ["indented callout", "   > [!note] Three spaces\n   > body\n"],
  ["empty type", "> [!] nothing\n> body\n"],
  ["type with a digit", "> [!note2] nope\n> body\n"],
  ["type never closed", "> [!note title\n> body\n"],
  ["text before the type", "> see [!note] here\n"],
  ["type on the second line", "> first\n> [!note] second\n"],
  ["callouts touching", "> [!note] One\n> a\n\n> [!tip] Two\n> b\ntext\n"],
  ["callout in a quote", "> > [!note] Title\n> > body\n>\n> quote\n"],
  ["quote with only a link definition", "> [a]: https://example.test\n"],
  ["quote ending in a link definition", "> text [a]\n>\n> [a]: https://example.test\n"],
  ["callout with a blank quote line", "> [!note]\n>\n"],
  ["quote with nothing in it", ">\n"],
  ["quote with a lazy line", "> a\nlazy\n>\n> b\n"],
  ["column with only a link definition", "%% col-start %%\n%% col-break %%\nsee [d]\n%% col-break %%\n[d]: https://example.test/d\n%% col-end %%\n"],
  ["only blank lines", "\n\n\n"],
  ["only spaces", "   "],
  ["only a link definition", "[a]: https://example.test/a\n"],
  ["only a footnote definition", "[^1]: note\n"],
  ["everything together","---\ntitle: T\n---\n# Page\n\n%% col-start %%\n%% col-break:25 %%\n> [!danger]- Stop\n> now\n%% col-break:75 %%\n- [ ] task\n- [x] done\n%% col-end %%\n\n> [!quote]\n> said\n\nend"]
];

describe("an unedited note", () => {
  it.each(UNCHANGED)("is written back byte for byte: %s", (_name, source) => {
    const parsed = fromMarkdown(source);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
  });
});

const INTRO = "intro paragraph\nwith a second line";
const HEADING = "## Heading";
const LIST = "- one\n- two\n  - nested\n- three";
const CALLOUT = "> [!tip]- Title with **bold**\n> body *text*\n>\n> second";
const TABLE = "| a | b |\n|---|---|\n| 1 | 2 |";
const LEFT = "left one\n\nleft two";
const RIGHT = "> [!warning]\n> careful\n\nright two";
const layout = (left: string, right: string) => `%% col-start:b:1 %%\n%% col-break:40,pad:2 %%\n${left}\n%% col-break:60 %%\n${right}\n%% col-end %%`;
const LAYOUT = layout(LEFT, RIGHT);
// A layout as the editor writes one: a blank line on each side of every marker.
const written = (...parts: string[]) => parts.join("\n\n");
const rewritten = (left: string, right: string) => written("%% col-start:b:1 %%", "%% col-break:40,pad:2 %%", left, "%% col-break:60 %%", right, "%% col-end %%");
const LAST = "last paragraph";
const page = (...blocks: string[]) => `${blocks.join("\n\n")}\n`;
const PAGE = page(INTRO, HEADING, LIST, CALLOUT, TABLE, LAYOUT, LAST);

// The position of the first node of this type whose text starts with `text`.
function at(doc: Node, type: string, text = "") {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === type && (node.type === n.raw ? node.attrs.source : node.textContent).startsWith(text)) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`no ${type} "${text}"`);
  return found;
}
const after = (doc: Node, type: string, text = "") => { const pos = at(doc, type, text); return pos + doc.nodeAt(pos)!.nodeSize; };

type Place = (doc: Node) => number;
type Where = { at: Place } | { beside: Place; side: "left" | "right" };

// Moves the block `from` finds in `source` and returns the note's Markdown.
function drag(source: string, from: Place, where: Where) {
  const parsed = fromMarkdown(source);
  const state = createState(parsed.doc, { placeholder: "" });
  const drop: Drop = "at" in where ? { at: where.at(state.doc) } : { beside: where.beside(state.doc), side: where.side };
  const tr = moveBlock(state, from(state.doc), drop);
  if (!tr) throw new Error("the move was refused");
  return toMarkdown(state.apply(tr).doc, parsed);
}

const para = (text: string): Place => (doc) => at(doc, "paragraph", text);
const item = (text: string): Place => (doc) => at(doc, "list_item", text);
const start: Place = () => 0;
const end: Place = (doc) => doc.content.size;

describe("dragging a block of the page", () => {
  it.each<[string, Place, Place, string]>([
    ["the last block to the top", para("last"), start, page(LAST, INTRO, HEADING, LIST, CALLOUT, TABLE, LAYOUT)],
    ["the first block to the end", para("intro"), end, page(HEADING, LIST, CALLOUT, TABLE, LAYOUT, LAST, INTRO)],
    ["a heading down", (d) => at(d, "heading"), (d) => after(d, "table"), page(INTRO, LIST, CALLOUT, TABLE, HEADING, LAYOUT, LAST)],
    ["a list up", (d) => at(d, "bullet_list"), start, page(LIST, INTRO, HEADING, CALLOUT, TABLE, LAYOUT, LAST)],
    ["a callout up", (d) => at(d, "callout", "body"), para("intro"), page(CALLOUT, INTRO, HEADING, LIST, TABLE, LAYOUT, LAST)],
    ["a table to the end", (d) => at(d, "table"), end, page(INTRO, HEADING, LIST, CALLOUT, LAYOUT, LAST, TABLE)],
    ["a layout to the top", (d) => at(d, "columns"), start, page(LAYOUT, INTRO, HEADING, LIST, CALLOUT, TABLE, LAST)],
    ["a layout to the end", (d) => at(d, "columns"), end, page(INTRO, HEADING, LIST, CALLOUT, TABLE, LAST, LAYOUT)]
  ])("moves %s and changes nothing else", (_name, from, to, expected) => {
    expect(drag(PAGE, from, { at: to })).toBe(expected);
  });

  it("moves the link definition written under a block with it", () => {
    const linked = "see [the docs][d]\n\n[d]: https://example.test/d";
    expect(drag(page("first", linked, "last"), para("see"), { at: start })).toBe(page(linked, "first", "last"));
  });

  it("keeps blocks that were written without a blank line between them apart", () => {
    expect(drag("# Title\nbody\n- item\n", para("body"), { at: start })).toBe("body\n\n# Title\n- item\n");
  });

  it("puts a note without a final newline back in order", () => {
    expect(drag("one\n\ntwo", para("two"), { at: start })).toBe("two\n\none");
  });

  it("is undone to the note as it was", () => {
    const parsed = fromMarkdown(PAGE);
    let state = createState(parsed.doc, { placeholder: "" });
    state = state.apply(moveBlock(state, at(state.doc, "columns"), { at: 0 })!);
    expect(toMarkdown(state.doc, parsed)).not.toBe(PAGE);
    undo(state, (tr) => { state = state.apply(tr); });
    expect(toMarkdown(state.doc, parsed)).toBe(PAGE);
  });

  it.each<[string, Place, Drop]>([
    ["onto itself", para("intro"), { at: 0 }],
    ["into itself", (d) => at(d, "columns"), { at: -1 }],
    ["past the end", para("intro"), { at: 100000 }]
  ])("refuses a move %s", (_name, from, drop) => {
    const state = createState(fromMarkdown(PAGE).doc, { placeholder: "" });
    const target = "at" in drop && drop.at < 0 ? { at: at(state.doc, "paragraph", "left one") } : drop;
    expect(moveBlock(state, from(state.doc), target)).toBeNull();
  });
});

describe("dragging into, out of and between columns", () => {
  it("moves a block of the page into a column", () => {
    expect(drag(PAGE, para("intro"), { at: para("left two") }))
      .toBe(page(HEADING, LIST, CALLOUT, TABLE, rewritten(`left one\n\n${INTRO}\n\nleft two`, RIGHT), LAST));
  });

  it("moves a block out of a column", () => {
    expect(drag(PAGE, para("left two"), { at: end }))
      .toBe(page(INTRO, HEADING, LIST, CALLOUT, TABLE, rewritten("left one", RIGHT), LAST, "left two"));
  });

  it("moves a block from one column to another", () => {
    expect(drag(PAGE, para("right two"), { at: para("left one") }))
      .toBe(page(INTRO, HEADING, LIST, CALLOUT, TABLE, rewritten(`right two\n\n${LEFT}`, "> [!warning]\n> careful"), LAST));
  });

  it("moves a callout out of a column", () => {
    expect(drag(PAGE, (d) => at(d, "callout", "careful"), { at: start }))
      .toBe(page("> [!warning]\n> careful", INTRO, HEADING, LIST, CALLOUT, TABLE, rewritten(LEFT, "right two"), LAST));
  });

  it("moves a callout into a column", () => {
    expect(drag(PAGE, (d) => at(d, "callout", "body"), { at: (d) => after(d, "paragraph", "right two") }))
      .toBe(page(INTRO, HEADING, LIST, TABLE, rewritten(LEFT, `${RIGHT}\n\n${CALLOUT}`), LAST));
  });

  it("makes a layout of two blocks when one is dropped beside the other", () => {
    expect(drag(page(INTRO, HEADING, LAST), para("last"), { beside: para("intro"), side: "right" }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", INTRO, "%% col-break %%", LAST, "%% col-end %%"), HEADING));
  });

  it("adds a column beside a column", () => {
    const out = drag(PAGE, para("intro"), { beside: (d) => at(d, "column", "left one"), side: "right" });
    expect(out).toBe(page(HEADING, LIST, CALLOUT, TABLE,
      written("%% col-start:b:1 %%", "%% col-break:40,pad:2 %%", LEFT, "%% col-break %%", INTRO, "%% col-break:60 %%", RIGHT, "%% col-end %%"), LAST));
  });

  it("moves the first block of a column written with blank lines without them", () => {
    const loose = written("%% col-start %%", "%% col-break %%", "left", "%% col-break %%", "right", "%% col-end %%");
    expect(drag(page("top", loose, "end"), para("left"), { at: para("end") }))
      .toBe(page("top", "right", "left", "end"));
    expect(drag(page("top", loose, "end"), para("right"), { at: start }))
      .toBe(page("right", "top", "left", "end"));
  });

  it("removes a column when its only block leaves, and the layout when one column is left", () => {
    const two = `%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%`;
    expect(drag(page("top", two, "end"), para("right"), { at: start })).toBe(page("right", "top", "left", "end"));
  });
});

describe("dragging one list item", () => {
  const NOTE = page("before", "- one\n- two\n  - nested\n- three", "1. first\n2. second\n3. third", "after");

  it.each<[string, Place, Place, string]>([
    ["up in its list", item("three"), item("one"), page("before", "- three\n- one\n- two\n  - nested", "1. first\n2. second\n3. third", "after")],
    ["down in its list, with the items under it", item("two"), (d) => after(d, "list_item", "three"), page("before", "- one\n- three\n- two\n  - nested", "1. first\n2. second\n3. third", "after")],
    ["out of its list", item("one"), end, page("before", "- two\n  - nested\n- three", "1. first\n2. second\n3. third", "after", "- one")],
    ["into another list, numbered as that list is", item("three"), item("second"), page("before", "- one\n- two\n  - nested", "1. first\n2. three\n3. second\n4. third", "after")],
    ["out of a numbered list", item("second"), start, page("1. second", "before", "- one\n- two\n  - nested\n- three", "1. first\n2. third", "after")]
  ])("moves an item %s", (_name, from, to, expected) => {
    expect(drag(NOTE, from, { at: to })).toBe(expected);
  });

  it("keeps each item's own text, marker and task box", () => {
    const list = "* [ ] open **task**\n* [x] done\n* plain   spaced";
    expect(drag(page(list), item("plain"), { at: item("open") })).toBe(page("* plain   spaced\n* [ ] open **task**\n* [x] done"));
  });

  it("keeps an item's text as written when it joins a list with another bullet or delimiter", () => {
    expect(drag("* a\n* b\n\ntext\n\n- [ ] task __c__\n  second   line\n- d\n", item("task"), { at: item("b") }))
      .toBe("* a\n* [ ] task __c__\n  second   line\n* b\n\ntext\n\n- d\n");
    expect(drag("1. a\n2. b\n\ntext\n\n1) c\n2) d __e__\n", item("d"), { at: item("b") })).toBe("1. a\n2. d __e__\n3. b\n\ntext\n\n1) c\n");
  });

  it("keeps an item's text as written when it moves between a bulleted and a numbered list", () => {
    expect(drag("* one __x__\n  more   text\n* two\n\n1. a\n2. b\n", item("one"), { at: item("b") })).toBe("* two\n\n1. a\n2. one __x__\n   more   text\n3. b\n");
    expect(drag("- a\n- b\n\n1. one __x__\n   more   text\n2. two\n", item("one"), { at: item("b") })).toBe("- a\n- one __x__\n  more   text\n- b\n\n1. two\n");
  });

  it.each<[string, string, Place, Place, string]>([
    ["into a list inside an item", "* one\n* __two__\n    * deep\n    * deeper\n\nend\n", item("one"), item("deeper"), "* __two__\n    * deep\n    * one\n    * deeper\n\nend\n"],
    ["out of a list inside an item", "* one\n* __two__\n    * deep\n    * deeper\n\nend\n", item("deeper"), item("one"), "* deeper\n* one\n* __two__\n    * deep\n\nend\n"],
    ["out of a list inside an item as that list's only item", "- a __x__\n  - only\n- b\n", item("only"), item("b"), "- a __x__\n- only\n- b\n"],
    ["within a list three items deep", "- a\n  - b __x__\n    - c\n    - d\n", item("d"), item("c"), "- a\n  - b __x__\n    - d\n    - c\n"],
    ["within a list that has text of its item after it", "1. top __x__\n\n   - in\n   - two\n\n   after   text\n2. next\n", item("two"), item("in"), "1. top __x__\n\n   - two\n   - in\n\n   after   text\n2. next\n"],
    ["within a list inside an item of a callout", "> [!note]\n> + a __x__\n>     + b\n>     + c\n", item("c"), item("b"), "> [!note]\n> + a __x__\n>     + c\n>     + b\n"]
  ])("leaves the item around it as written when an item moves %s", (_name, source, from, to, expected) => {
    expect(drag(source, from, { at: to })).toBe(expected);
  });

  it("takes the list with its only item", () => {
    expect(drag(page("a", "- only", "b"), item("only"), { at: start })).toBe(page("- only", "a", "b"));
  });
});

describe("dragging a block inside a callout or quote", () => {
  it("moves a paragraph within a callout", () => {
    expect(drag(page("> [!note] Title\n> first\n>\n> second"), para("second"), { at: para("first") }))
      .toBe(page("> [!note] Title\n> second\n>\n> first"));
  });

  it("moves a paragraph out of a callout, which keeps its title", () => {
    expect(drag(page("> [!note] Title\n> only", "end"), para("only"), { at: end })).toBe(page("> [!note] Title", "end", "only"));
  });

  it("moves a paragraph into a quote", () => {
    expect(drag(page("> quoted", "outside"), para("outside"), { at: para("quoted") })).toBe(page("> outside\n>\n> quoted"));
  });

  // Text the editor would write differently if it wrote the block again.
  const ODD = "__bold__ and _it_\n2) not a list";

  it("keeps a block's text as written when it moves into a callout or a quote", () => {
    expect(drag(`> [!note] T\n> inside\n\n${ODD}\n`, para("bold"), { at: (doc) => after(doc, "paragraph", "inside") }))
      .toBe("> [!note] T\n> inside\n>\n> __bold__ and _it_\n> 2) not a list\n");
    expect(drag(`> inside\n\n${ODD}\n`, para("bold"), { at: para("inside") }))
      .toBe("> __bold__ and _it_\n> 2) not a list\n>\n> inside\n");
  });

  it("keeps a block's text as written when it moves out of a callout or a quote", () => {
    expect(drag("> [!note] T\n> __bold__ and _it_\n> 2) not a list\n>\n> stays\n\nend\n", para("bold"), { at: end }))
      .toBe(`> [!note] T\n> stays\n\nend\n\n${ODD}\n`);
    expect(drag(">__bold__ and _it_\n>2) not a list\n>\n>stays\n\nend\n", para("bold"), { at: end }))
      .toBe(`>stays\n\nend\n\n${ODD}\n`);
  });

  it("leaves the other blocks of a callout as written when one of them moves", () => {
    const source = ">[!note]   Loose title\n>   * a\n>   * b\n>\n>__kept__\n>\n>moved\n\nend\n";
    expect(drag(source, para("moved"), { at: end })).toBe(">[!note]   Loose title\n>   * a\n>   * b\n>\n>__kept__\n\nend\n\nmoved\n");
    expect(drag(source, para("moved"), { at: (doc) => at(doc, "bullet_list") })).toBe(">[!note]   Loose title\n>moved\n>\n>   * a\n>   * b\n>\n>__kept__\n\nend\n");
  });

  it("leaves a block with a line that has no quote mark as written when another block moves", () => {
    expect(drag("> a\nlazy\n>\n> moved\n\nend\n", para("moved"), { at: end })).toBe("> a\nlazy\n\nend\n\nmoved\n");
    expect(drag("> [!note] T\n> a\nlazy\n>\n> moved\n\nend\n", para("moved"), { at: end })).toBe("> [!note] T\n> a\nlazy\n\nend\n\nmoved\n");
  });

  it("moves the link definition written under a block of a quote with it", () => {
    expect(drag("> text [a]\n>\n> moved\n>\n> [a]: https://example.test\n\nend\n", para("moved"), { at: end }))
      .toBe("> text [a]\n\nend\n\nmoved\n\n[a]: https://example.test\n");
  });

  it("moves a block between a callout and the quote inside it", () => {
    expect(drag("> [!note] T\n> outer __a__\n>\n> > inner __b__\n", para("outer"), { at: (doc) => after(doc, "paragraph", "inner") }))
      .toBe("> [!note] T\n> > inner __b__\n> >\n> > outer __a__\n");
  });

  it("moves one item of a list in a callout and keeps the other items as written", () => {
    expect(drag("> [!note] T\n> * __a__\n> * __b__\n> * __c__\n", item("c"), { at: item("a") })).toBe("> [!note] T\n> * __c__\n> * __a__\n> * __b__\n");
  });
});

describe("dragging an item of a numbered list", () => {
  it("writes the item with the list's own delimiter when it joins a list that uses the other one", () => {
    expect(drag("1. a\n2. b\n\ntext\n\n1) c\n2) d\n", item("d"), { at: item("b") })).toBe("1. a\n2. d\n3. b\n\ntext\n\n1) c\n");
  });

  it("keeps the item apart from a list next to it that uses the other delimiter", () => {
    expect(drag("1. a\n2. b\n\ntext\n\n1) c\n2) d\n", item("d"), { at: start })).toBe("1) d\n\n1. a\n2. b\n\ntext\n\n1) c\n");
  });

  it("writes a list it rewrites with the delimiter the list has", () => {
    const parsed = fromMarkdown("1) a\n2) b\n");
    const state = createState(parsed.doc, { placeholder: "" });
    const typed = state.apply(state.tr.insertText("!", at(state.doc, "paragraph", "b") + 2));
    expect(toMarkdown(typed.doc, parsed)).toBe("1) a\n2) b!\n");
  });
});

describe("callouts", () => {
  it("is a node with its type, fold and title", () => {
    const { doc } = fromMarkdown("> [!Tip]- Read **this**\n> body\n");
    expect(doc.firstChild!.type).toBe(n.callout);
    expect(doc.firstChild!.attrs).toEqual({ kind: "Tip", fold: "-", title: "Read **this**" });
    expect(doc.firstChild!.textContent).toBe("body");
  });

  it("changes only its first line when the type changes", () => {
    const parsed = fromMarkdown(PAGE);
    const state = createState(parsed.doc, { placeholder: "" });
    const pos = at(state.doc, "callout", "body");
    const next = state.apply(state.tr.setNodeMarkup(pos, undefined, { ...state.doc.nodeAt(pos)!.attrs, kind: "danger" }));
    expect(toMarkdown(next.doc, parsed)).toBe(PAGE.replace("> [!tip]- Title", "> [!danger]- Title"));
  });
});

describe("column widths", () => {
  it("writes new widths on the break lines and keeps their other tokens", () => {
    const parsed = fromMarkdown(PAGE);
    const state = createState(parsed.doc, { placeholder: "" });
    const next = state.apply(setColumnWidths(state, at(state.doc, "columns"), [55, 45])!);
    expect(toMarkdown(next.doc, parsed)).toBe(page(INTRO, HEADING, LIST, CALLOUT, TABLE,
      written("%% col-start:b:1 %%", "%% col-break:55,pad:2 %%", LEFT, "%% col-break:45 %%", RIGHT, "%% col-end %%"), LAST));
  });
});

describe("a layout the editor rewrites", () => {
  // A marker line next to a text line joins the paragraph or quote beside it.
  const touching = (markdown: string) => markdown.split("\n").filter((line, i, lines) =>
    /^%%\s*col-(start|break|end)\b/i.test(line) && [lines[i - 1], lines[i + 1]].some((next) => next?.trim()));

  const resized = (source: string, widths: number[], which = 0) => {
    const parsed = fromMarkdown(source);
    const state = createState(parsed.doc, { placeholder: "" });
    const layouts: number[] = [];
    state.doc.descendants((node, pos) => { if (node.type === n.columns) layouts.push(pos); });
    return toMarkdown(state.apply(setColumnWidths(state, layouts[which], widths)!).doc, parsed);
  };

  it.each<[string, string, number, number[], number[]]>([
    ["text before the first column, a callout at a column's end, an empty column and one with only a link definition",
      "before\n%% col-start %%\nhead text\n%% col-break %%\n> [!tip] T\n> body\n%% col-break %%\n%% col-break %%\nsee [d]\n%% col-break %%\n[d]: https://example.test/d\n%% col-end %%\nafter\n",
      0, [10, 20, 30, 40], [40, 30, 20, 10]],
    ["a layout in a column",
      "%% col-start %%\n%% col-break %%\nquote:\n> said\n%% col-break %%\n%% col-start %%\n%% col-break %%\ninner a\n%% col-break %%\n- inner b\n%% col-end %%\n%% col-end %%\n",
      1, [30, 70], [60, 40]]
  ])("sets every marker apart from the text around it: %s", (_name, source, which, widths, others) => {
    const once = resized(source, widths, which);
    expect(touching(once)).toEqual([]);
    // Reading and rewriting what it wrote adds no more blank lines.
    expect(resized(resized(once, others, which), widths, which)).toBe(once);
  });
});

describe("quote and callout over a layout", () => {
  const SOURCE = "before\n\n%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%\n\nafter\n";
  it.each<[Format, string, (doc: Node) => Selection]>([
    ["quote", "a selection across it", (doc) => TextSelection.create(doc, 1, doc.content.size - 1)],
    ["callout", "a selection across it", (doc) => TextSelection.create(doc, 1, doc.content.size - 1)],
    ["quote", "the layout selected", (doc) => NodeSelection.create(doc, at(doc, "columns"))],
    ["callout", "the layout selected", (doc) => NodeSelection.create(doc, at(doc, "columns"))]
  ])("leaves it a layout after a reload: %s over %s", (format, _name, select) => {
    const parsed = fromMarkdown(SOURCE);
    let state = createState(parsed.doc, { placeholder: "" });
    state = state.apply(state.tr.setSelection(select(state.doc)));
    command(format)(state, (tr) => { state = state.apply(tr); });
    const layouts: string[] = [];
    fromMarkdown(toMarkdown(state.doc, parsed)).doc.descendants((node) => { if (node.type === n.columns) layouts.push(node.textContent); });
    expect(layouts).toEqual(["leftright"]);
  });
});

describe("copy and paste", () => {
  const parseFromClipboard = (pmView as unknown as { __parseFromClipboard:(v: EditorView, text: string, html: string, plain: boolean, $at: ResolvedPos) => Slice }).__parseFromClipboard;

  // Runs `use` on an editor of the note `source`.
  function withEditor<T>(source: string, use: (editor: EditorView) => T): T {
    const host = document.createElement("div");
    document.body.append(host);
    const options = { placeholder: "", renderRaw: (s: string) => s, onChange() {}, onSelection() {}, onLinkKey() {}, onOpen() {} };
    const editor = createView(host, createState(fromMarkdown(source).doc, options), options);
    try { return use(editor); } finally { editor.destroy(); host.remove(); }
  }

  // The Markdown of clipboard HTML pasted into an empty note.
  const paste = (html: string) => withEditor("", (editor) => {
    const slice = parseFromClipboard(editor, "", html, false, editor.state.doc.resolve(0));
    return toMarkdown(schema.topNodeType.create(null, slice.content), fromMarkdown(""));
  });

  it("keeps a callout's type, fold and title and a layout's marker lines", () => {
    const source = "> [!WARNING]- Careful **now**\n> body\n\n%% col-start:b:1 %%\n%% col-break:40,pad:2 %%\nleft\n%% col-break:60 %%\n[d]: https://example.test/d\n%% col-end %%\n";
    const copied = withEditor(source, (editor) => editor.serializeForClipboard(editor.state.doc.slice(0, editor.state.doc.content.size)).dom.innerHTML);
    expect(paste(copied)).toBe(`> [!WARNING]- Careful **now**\n> body\n\n${written("%% col-start:b:1 %%", "%% col-break:40,pad:2 %%", "left", "%% col-break:60 %%", "[d]: https://example.test/d", "%% col-end %%")}\n`);
  });

  it("takes only marker lines and link definitions from pasted layout attributes", () => {
    const html = `<div class="note-columns" data-head="%% col-start %%&#10;%% col-end %%" data-tail="text">`
      + `<div class="note-column" data-marker="%% col-break:40&#10;%% col-end %%"><p>a</p></div>`
      + `<div class="note-column" data-marker="# heading" data-refs="[d]: https://example.test/d&#10;&#96;&#96;&#96;"></div>`
      + `<div class="note-column" data-refs="[d]: https://example.test/d&#10;%% col-end %%"></div></div>`;
    expect(paste(html)).toBe(`${written("%% col-start %%", "%% col-break %%", "a", "%% col-break %%", "%% col-break %%", "%% col-end %%")}\n`);
  });
});

describe("the preview", () => {
  const columns = (html: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    return holder;
  };

  it("draws a layout as columns with their widths and the blocks inside", () => {
    const dom = columns(render(PAGE));
    const cols = [...dom.querySelectorAll(":scope > .note-columns > .note-column")];
    expect(cols.map((c) => c.getAttribute("data-width"))).toEqual(["40", "60"]);
    expect([...cols[0].children].map((c) => c.textContent)).toEqual(["left one", "left two"]);
    expect(cols[1].querySelector(".callout")!.getAttribute("data-callout")).toBe("warning");
    expect(dom.textContent).not.toContain("col-");
    expect(dom.lastElementChild!.textContent).toBe("last paragraph");
  });

  it.each<[string, string, string[]]>([
    ["equal columns", "%% col-start %%\n%% col-break %%\na\n%% col-break %%\nb\n%% col-break %%\nc\n%% col-end %%", ["33", "33", "33"]],
    ["one width given", "%% col-start %%\n%% col-break:70 %%\na\n%% col-break %%\nb\n%% col-end %%", ["70", "30"]],
    ["widths that are not steps of five", "%% col-start %%\n%% col-break:37 %%\na\n%% col-break:63 %%\nb\n%% col-end %%", ["37", "63"]],
    ["a width under ten", "%% col-start %%\n%% col-break:7.4 %%\na\n%% col-break:92.6 %%\nb\n%% col-end %%", ["07", "93"]],
    ["widths over 100", "%% col-start %%\n%% col-break:100 %%\na\n%% col-break:100 %%\nb\n%% col-end %%", ["50", "50"]]
  ])("sizes %s", (_name, source, widths) => {
    expect([...columns(render(source)).querySelectorAll(".note-column")].map((c) => c.getAttribute("data-width"))).toEqual(widths);
  });

  it("draws a layout inside a column", () => {
    const dom = columns(render("%% col-start %%\n%% col-break %%\n%% col-start %%\n%% col-break %%\ninner\n%% col-end %%\n%% col-break %%\nouter\n%% col-end %%"));
    expect(dom.querySelector(".note-columns > .note-column > .note-columns > .note-column")!.textContent!.trim()).toBe("inner");
  });

  it("leaves markers in code as text and an unclosed layout as its blocks", () => {
    expect(columns(render("```\n%% col-start %%\n%% col-break %%\n%% col-end %%\n```")).querySelector(".note-columns")).toBeNull();
    const open = columns(render("%% col-start %%\n%% col-break %%\nleft"));
    expect(open.querySelector(".note-columns")).toBeNull();
    expect(open.textContent).toContain("left");
  });

  it("keeps marker lines in fenced code when it draws the note without its layouts", () => {
    // A layout in an HTML comment cannot be drawn, so none of the note's are.
    const dom = columns(render("<!--\n%% col-start %%\n%% col-break %%\nleft\n%% col-end %%\n-->\n\n%% col-break %%\n\n```\n%% col-break %%\n```"));
    expect(dom.querySelector(".note-columns")).toBeNull();
    expect([...dom.querySelectorAll("p")].map((p) => p.textContent)).toEqual([]);
    expect(dom.querySelector("code")!.textContent).toBe("%% col-break %%\n");
  });

  it("does not let a note write the layout's elements itself", () => {
    const mark = String.fromCharCode(0xe000);
    const dom = columns(render(`${mark}columns${mark}\n\ntext`));
    expect(dom.querySelector(".note-columns")).toBeNull();
  });
});

describe("moves keep text that has no block of its own", () => {
  it("takes a paragraph out of its callout when it is dropped beside that callout", () => {
    expect(drag("> [!note] T\n> first\n>\n> second\n\nlast\n", para("first"), { beside: (doc) => at(doc, "callout"), side: "right" }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", "> [!note] T\n> second", "%% col-break %%", "first", "%% col-end %%"), "last"));
  });

  it("keeps the layout and its text before the first column when its only block leaves", () => {
    expect(drag("%% col-start %%\nhead text\n%% col-break %%\nonly\n%% col-end %%\n\nlast\n", para("only"), { at: end }))
      .toBe(page(written("%% col-start %%", "head text", "%% col-break %%", "%% col-end %%"), "last", "only"));
  });

  it("keeps a layout written with one column when one of its blocks leaves", () => {
    expect(drag("%% col-start %%\n%% col-break %%\nfirst\n\nsecond\n%% col-end %%\n\nlast\n", para("second"), { at: end }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", "first", "%% col-end %%"), "last", "second"));
  });

  it("refuses a drop that would leave the note as it is", () => {
    const state = createState(fromMarkdown("- a\n- b\n\npara\n").doc, { placeholder: "" });
    expect(moveBlock(state, at(state.doc, "list_item", "b"), { at: after(state.doc, "bullet_list") })).toBeNull();
  });

  it("keeps a link definition's title line in a column without blocks", () => {
    const source = "%% col-start %%\n%% col-break %%\nsee [d]\n%% col-break %%\n[d]: https://example.test/d\n  \"title\"\n%% col-end %%\n";
    const parsed = fromMarkdown(source);
    const state = createState(parsed.doc, { placeholder: "" });
    const resized = state.apply(setColumnWidths(state, at(state.doc, "columns"), [30, 70])!);
    expect(toMarkdown(resized.doc, parsed))
      .toBe(page(written("%% col-start %%", "%% col-break:30 %%", "see [d]", "%% col-break:70 %%", "[d]: https://example.test/d\n  \"title\"", "%% col-end %%")));
  });

  it("keeps an item's bullet when it is dropped next to a list with another bullet", () => {
    expect(drag("- a\n\n* b\n* c\n", item("c"), { at: start })).toBe("* c\n\n- a\n\n* b\n");
  });

  it("takes an item out of its list when it is dropped beside that list", () => {
    expect(drag("- a\n- b\n\nlast\n", item("a"), { beside: (doc) => at(doc, "bullet_list"), side: "right" }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", "- b", "%% col-break %%", "- a", "%% col-end %%"), "last"));
  });

  it("takes a paragraph out of its quote when it is dropped beside that quote", () => {
    expect(drag("> first\n>\n> second\n\nlast\n", para("first"), { beside: (doc) => at(doc, "blockquote"), side: "left" }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", "first", "%% col-break %%", "> second", "%% col-end %%"), "last"));
  });

  const DEFINED = "%% col-start %%\n%% col-break %%\nsee [d]\n%% col-break %%\n[d]: https://example.test/d\n%% col-end %%\n";

  it("keeps the link definitions of a column without blocks when the layout is resized or a block joins it", () => {
    const parsed = fromMarkdown(DEFINED);
    const state = createState(parsed.doc, { placeholder: "" });
    const resized = state.apply(setColumnWidths(state, at(state.doc, "columns"), [30, 70])!);
    const definition = "[d]: https://example.test/d";
    expect(toMarkdown(resized.doc, parsed)).toBe(page(written("%% col-start %%", "%% col-break:30 %%", "see [d]", "%% col-break:70 %%", definition, "%% col-end %%")));
    expect(drag(`${DEFINED}\nlast\n`, para("last"), { at: (doc) => after(doc, "paragraph", "see") }))
      .toBe(page(written("%% col-start %%", "%% col-break %%", "see [d]", "last", "%% col-break %%", definition, "%% col-end %%")));
  });

  it("keeps the layout when its last other column leaves and it has text before the first column", () => {
    const headed = "%% col-start %%\nhead text\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%";
    expect(drag(`${headed}\n\nlast\n`, para("right"), { at: end }))
      .toBe(page(written("%% col-start %%", "head text", "%% col-break %%", "left", "%% col-end %%"), "last", "right"));
  });

  it("puts an item dropped next to a list of its kind into that list", () => {
    expect(drag("- a\n- b\n- c\n\npara\n", item("b"), { at: start })).toBe("- b\n- a\n- c\n\npara\n");
    expect(drag("- a\n- b\n\npara\n\n- c\n", item("c"), { at: (doc) => at(doc, "paragraph", "para") })).toBe("- a\n- b\n- c\n\npara\n");
    expect(drag("1. a\n2. b\n\n- c\n- d\n", item("d"), { at: start })).toBe("- d\n\n1. a\n2. b\n\n- c\n");
  });

  it("keeps a note's link definitions when the note had no block and gets one", () => {
    const parsed = fromMarkdown("\n[a]: https://example.test/a\n");
    const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("see")])]);
    expect(toMarkdown(doc, parsed)).toBe("see\n\n[a]: https://example.test/a\n");
  });

  it("opens a callout written inside a quote as a callout", () => {
    const quote = fromMarkdown("> > [!note] Title\n> > body\n>\n> quote\n").doc.firstChild!;
    expect(quote.type.name).toBe("blockquote");
    expect(quote.firstChild!.type.name).toBe("callout");
    expect(quote.firstChild!.attrs.title).toBe("Title");
  });
});

// jsdom has no PointerEvent; without it the events lose their button and position.
globalThis.PointerEvent ??= class extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; this.pointerType = init.pointerType ?? "mouse"; }
} as unknown as typeof PointerEvent;

// jsdom lays nothing out, so the editor gets this layout: the blocks of the
// page are stacked 100px tall and 600px wide, the columns of a layout share
// its width, and the blocks in a column share its height.
// How far the page the editor is on has been scrolled.
let scrolled = 0;
// Whether the tile is so narrow that columns stand one below the other.
let narrow = false;
function rectOf(el: Element): DOMRect {
  if (el.classList.contains("ProseMirror")) return new DOMRect(0, -scrolled, 600, 100 * el.children.length);
  const parent = el.parentElement;
  if (!parent || !parent.closest(".ProseMirror")) return new DOMRect(0, 0, 600, 1000);
  const box = rectOf(parent);
  const index = [...parent.children].indexOf(el);
  const count = parent.children.length;
  return parent.classList.contains("note-columns") && !narrow
    ? new DOMRect(box.left + (box.width / count) * index, box.top, box.width / count, box.height)
    : new DOMRect(box.left, box.top + (box.height / count) * index, box.width, box.height / count);
}

describe("the handles on screen", () => {
  let restore: () => void;
  beforeEach(() => {
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return rectOf(this); });
    restore = () => spy.mockRestore();
  });
  afterEach(() => restore());

  function open(source: string) {
    const parsed = fromMarkdown(source);
    const host = document.createElement("div");
    document.body.append(host);
    const options = { placeholder: "", renderRaw: (s: string) => s, onChange() {}, onSelection() {}, onLinkKey() {}, onOpen() {} };
    const view = createView(host, createState(parsed.doc, options), options);
    const fire = (on: EventTarget, type: string, x: number, y: number, pointerType = "mouse") => {
      const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      on.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y, pointerType }));
    };
    return {
      view, host, fire,
      markdown: () => toMarkdown(view.state.doc, parsed),
      // Presses the handle of the block under `from` and lets go at `to`.
      drag(from: [number, number], to: [number, number], handle = ".block-handle:not(.outer)") {
        fire(view.dom, "mousemove", ...from);
        fire(host.querySelector(handle)!, "pointerdown", ...from);
        fire(view.dom, "pointermove", ...to);
        fire(view.dom, "pointerup", ...to);
      },
      close() { view.destroy(); host.remove(); }
    };
  }

  const COLUMNS = "%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nright\n%% col-end %%";

  it("moves the block whose handle is dragged to where it is dropped", () => {
    const note = open("first\n\nsecond\n\nthird\n");
    note.drag([300, 50], [300, 290]);
    expect(note.markdown()).toBe("second\n\nthird\n\nfirst\n");
    note.close();
  });

  it("shows a handle only for the block under the pointer", () => {
    const note = open("first\n\nsecond\n");
    const handle = note.host.querySelector<HTMLElement>(".block-handle:not(.outer)")!;
    expect(handle.hidden).toBe(true);
    note.fire(note.view.dom, "mousemove", 300, 150);
    expect(handle.hidden).toBe(false);
    expect(handle.style.top).toBe("100px");
    note.close();
  });

  it("shows the handle of a block a finger presses, and moves the block by it", () => {
    const note = open("first\n\nsecond\n\nthird\n");
    const handle = note.host.querySelector<HTMLElement>(".block-handle:not(.outer)")!;
    note.fire(note.view.dom, "pointerdown", 300, 150);
    expect(handle.hidden).toBe(true);
    note.fire(note.view.dom, "pointerdown", 300, 150, "touch");
    expect(handle.hidden).toBe(false);
    expect(handle.style.top).toBe("100px");
    note.fire(handle, "pointerdown", 10, 150, "touch");
    note.fire(note.view.dom, "pointermove", 300, 10, "touch");
    // A touch reports to the element it started on only while that is shown.
    expect(handle.hidden).toBe(false);
    note.fire(note.view.dom, "pointerup", 300, 10, "touch");
    expect(note.markdown()).toBe("second\n\nfirst\n\nthird\n");
    note.close();
  });

  it("scrolls the page while a block is held near its bottom edge and drops the block where it then is", () => {
    const names = Array.from({ length: 12 }, (_, i) => `b${i + 1}`);
    const note = open(page(...names));
    // A page 1000px tall that shows the first ten of the twelve blocks.
    const scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    Object.defineProperties(scroller, {
      scrollHeight: { value: 1200 },
      clientHeight: { value: 1000 },
      scrollTop: { get: () => scrolled, set: (to: number) => { scrolled = Math.max(0, Math.min(200, to)); } }
    });
    note.host.replaceWith(scroller);
    scroller.append(note.host);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => {});

    note.fire(note.view.dom, "pointerdown", 300, 50, "touch");
    note.fire(note.host.querySelector(".block-handle:not(.outer)")!, "pointerdown", 10, 50, "touch");
    note.fire(note.view.dom, "pointermove", 300, 970, "touch");
    for (let i = 0; i < 40 && frames.length; i++) frames.shift()!(0);
    expect(scrolled).toBe(200);
    note.fire(note.view.dom, "pointerup", 300, 970, "touch");
    // The pointer ends on the lower half of the last block.
    expect(note.markdown()).toBe(page(...names.slice(1), "b1"));

    vi.unstubAllGlobals();
    scrolled = 0;
    scroller.remove();
    note.view.destroy();
  });

  it("finds the column by height where a narrow tile shows the columns one below the other", () => {
    narrow = true;
    const note = open(`${COLUMNS}\n\nbelow\n`);
    note.fire(note.view.dom, "mousemove", 300, 75);
    expect(note.host.querySelector<HTMLElement>(".block-handle:not(.outer)")!.style.top).toBe("50px");
    note.drag([300, 150], [300, 90]);
    expect(note.markdown()).toBe(page(written("%% col-start %%", "%% col-break %%", "left", "%% col-break %%", "right", "below", "%% col-end %%")));
    note.close();
    narrow = false;
  });

  it("keeps both handles on the page of a narrow tile", () => {
    const note = open(`${COLUMNS}\n`);
    const page = document.createElement("div");
    page.className = "doc";
    note.host.replaceWith(page);
    page.append(note.host);
    note.fire(note.view.dom, "mousemove", 100, 50);
    const [inner, outer] = [".block-handle:not(.outer)", ".block-handle.outer"].map((s) => note.host.querySelector<HTMLElement>(s)!);
    expect([inner.style.left, inner.style.top]).toEqual(["2px", "0px"]);
    expect([outer.style.left, outer.style.top]).toEqual(["2px", "-24px"]);
    page.remove();
    note.view.destroy();
  });

  it("leaves the note alone when the handle is pressed without a drag or the drag is cancelled", () => {
    const source = "first\n\nsecond\n\nthird\n";
    const note = open(source);
    note.drag([300, 50], [302, 52]);
    expect(note.markdown()).toBe(source);
    note.fire(note.view.dom, "mousemove", 300, 50);
    note.fire(note.host.querySelector(".block-handle")!, "pointerdown", 300, 50);
    note.fire(note.view.dom, "pointermove", 300, 290);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    note.fire(note.view.dom, "pointerup", 300, 290);
    expect(note.markdown()).toBe(source);
    note.close();
  });

  it("drops a block of the page into the column under the pointer", () => {
    const note = open(`${COLUMNS}\n\nmoved\n`);
    note.drag([300, 150], [450, 90]);
    expect(note.markdown()).toBe(page(written("%% col-start %%", "%% col-break %%", "left", "%% col-break %%", "right", "moved", "%% col-end %%")));
    note.close();
  });

  it("takes a block out of a column and moves the whole layout by its outer handle", () => {
    const three = "%% col-start %%\n%% col-break %%\nleft\n%% col-break %%\nmiddle\n%% col-break %%\nright\n%% col-end %%";
    const out = open(`${three}\n\nbelow\n`);
    out.drag([500, 50], [300, 190]);
    expect(out.markdown()).toBe(page(written("%% col-start %%", "%% col-break %%", "left", "%% col-break %%", "middle", "%% col-end %%"), "below", "right"));
    out.close();
    const whole = open(`${COLUMNS}\n\nbelow\n`);
    whole.drag([450, 50], [300, 190], ".block-handle.outer");
    expect(whole.markdown()).toBe(`below\n\n${COLUMNS}\n`);
    whole.close();
  });

  it("makes a column beside a block dropped at its edge", () => {
    const note = open("first\n\nsecond\n");
    note.drag([300, 150], [590, 50]);
    expect(note.markdown()).toBe(page(written("%% col-start %%", "%% col-break %%", "first", "%% col-break %%", "second", "%% col-end %%")));
    note.close();
  });

  it("resizes two columns by the boundary between them", () => {
    const note = open(`${COLUMNS}\n`);
    note.fire(note.view.dom, "mousemove", 300, 50);
    note.fire(note.host.querySelector(".column-grip")!, "pointerdown", 300, 50);
    note.fire(window, "pointermove", 180, 50);
    note.fire(window, "pointerup", 180, 50);
    expect(note.markdown()).toBe(page(written("%% col-start %%", "%% col-break:30 %%", "left", "%% col-break:70 %%", "right", "%% col-end %%")));
    note.close();
  });

  it("changes only the title line when a callout's type or title is set", () => {
    const note = open("> [!note]- Old **title**\n> body *kept*\n>\n> - item\n\nafter\n");
    const kind = note.host.querySelector<HTMLSelectElement>(".callout-kind")!;
    kind.value = "warning";
    kind.dispatchEvent(new Event("change"));
    expect(note.markdown()).toBe("> [!warning]- Old **title**\n> body *kept*\n>\n> - item\n\nafter\n");
    const title = note.host.querySelector<HTMLInputElement>(".callout-name")!;
    title.value = "New";
    title.dispatchEvent(new Event("input"));
    expect(note.markdown()).toBe("> [!warning]- New\n> body *kept*\n>\n> - item\n\nafter\n");
    note.close();
  });
});

describe("the source view", () => {
  function open(text: string) {
    const host = document.createElement("div");
    document.body.append(host);
    const view = createSource(host, text, { placeholder: "", onChange() {} });
    const lines = () => [...host.querySelectorAll(".cm-line")];
    return {
      view,
      // Callout titles come from the parsed text, and on a slow machine the
      // editor opens with only part of it parsed.
      parse: () => expect(forceParsing(view, text.length, 10000)).toBe(true),
      // The numbers of the lines shown as layout markers, counted from 0.
      markers: () => lines().flatMap((line, i) => (line.classList.contains("cm-column-marker") ? [i] : [])),
      // The lines shown as callout titles, each with its callout type.
      callouts: () => lines().flatMap((line, i) => (line.classList.contains("cm-callout-line") ? [[i, line.getAttribute("data-callout")]] : [])),
      close() { view.destroy(); host.remove(); }
    };
  }

  it("marks the lines the other views read as layout markers and callout titles", () => {
    const note = open(["%% col-start %%", "%% col-break:40 %%", "> [!Tip]- Title", "> body", "%% col-break %%", "```", "%% col-break %%", "> [!note]", "```", "%% col-end %%", "%% col-break %%", "> [!] none", "", ">[!danger]"].join("\n"));
    note.parse();
    expect(note.markers()).toEqual([0, 1, 4, 9]);
    expect(note.callouts()).toEqual([[2, "tip"], [13, "danger"]]);
    note.close();
  });

  it("marks a callout title only on the first line of its quote", () => {
    const note = open("> first\n> [!note] not a title\nlazy line\n> [!tip] nor this\n\n> > [!bug] nested\n");
    note.parse();
    expect(note.callouts()).toEqual([[5, "bug"]]);
    note.close();
  });

  it("marks a callout title that is parsed only after the note has opened", async () => {
    // Each look at the clock is a second later, so the first parse stops early.
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
    const note = open("first\n\nsecond\n\n> [!tip] Title\n");
    clock.mockRestore();
    expect(note.callouts()).toEqual([]);
    await vi.waitFor(() => expect(note.callouts()).toEqual([[4, "tip"]]), { timeout: 5000 });
    note.close();
  });

  it("keeps the marks on the right lines while the note is edited", () => {
    const note = open("intro\n%% col-start %%\n%% col-break %%\nleft\n%% col-end %%\n");
    const type = (at: number, insert: string) => note.view.dispatch({ changes: { from: at, insert } });
    type(0, "new line\nand another\n");
    expect(note.markers()).toEqual([3, 4, 6]);
    // A fence opened above the layout turns its markers into code.
    type(0, "```\n");
    expect(note.markers()).toEqual([]);
    note.view.dispatch({ changes: { from: 0, to: 4 } });
    expect(note.markers()).toEqual([3, 4, 6]);
    // Joining two lines can make a marker of them.
    const end = note.view.state.doc.length;
    type(end, "%% col-start %%\n%% col-break %\n% \nx\n%% col-end %%\n");
    expect(note.markers()).toEqual([3, 4, 6]);
    const split = note.view.state.doc.toString().indexOf("%\n% ");
    note.view.dispatch({ changes: { from: split + 1, to: split + 2 } });
    expect(note.markers()).toEqual([3, 4, 6, 7, 8, 10]);
    note.close();
  });
});

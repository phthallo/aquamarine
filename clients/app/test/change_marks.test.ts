// Which blocks of a note an agent's changes marked, and which words each
// change added (G9 change marks).
import { describe, it, expect } from "vitest";
import { addedRuns, findBlock, MARGIN, MARK_BESIDE, MARK_X, markBlocks, markPlace, plain, ROWS_AT, shownBlocks, suggestionLane, type Mark } from "../src/editor/marks";
import { fromMarkdown } from "../src/editor/markdown_doc";

const mark = (id: string, before: string | null, extra: Partial<Mark> = {}): Mark => ({
  id, run_id: null, kind: "change", status: "applied", tool: "notes_update", summary: `Change ${id}`,
  arguments: {}, before, depends_on: [], at: "2026-12-19T02:14:00Z", seen: false,
  writer: { kind: "workflow", name: "Link gardener" }, ...extra
});

const element = (text: string): HTMLElement =>Object.assign(document.createElement("div"), { textContent: text });

describe("change marks", () => {
  it.each([
    ["a heading", "## Budget plan", "Budget plan"],
    ["a task line", "- [x] Book the [[Pebblebed]] room", "Book the Pebblebed room"],
    ["an aliased link and emphasis", "See [[Hackathon budget|the budget]] and **costs**", "See the budget and costs"],
    ["a quote over two lines", "> Ship it\n> on Friday", "Ship it on Friday"]
  ])("reads %s as a reader sees it", (_, block, expected) => {
    expect(plain(block)).toBe(expected);
  });

  it.each([
    ["two runs", "Meet Sam at noon", "Meet Sam and Kai at noon on Friday", ["and Kai", "on Friday"]],
    ["a word whose comma moved", "Sam suggested the library, but it closes", "Sam suggested the library and the Pebblebed space, but it closes", ["and the Pebblebed space,"]]
  ])("finds each run of added words, not the words that stayed: %s", (_, before, after, expected) => {
    expect(addedRuns(before, after)).toEqual(expected);
  });

  it("marks only the blocks a change touched, with the words it added", () => {
    const before = "# Trip\n\nBook the room\n\nPack the bags";
    const body = "# Trip\n\nBook the room at Pebblebed\n\nPack the bags";
    const blocks = markBlocks(body, [mark("a", before, { after: body })]);
    expect(blocks).toEqual([{ index: 1, text: "Book the room at Pebblebed", added: ["at Pebblebed"], marks: [expect.objectContaining({ id: "a" })] }]);
  });

  // The element is looked up among the blocks of the rich editor's document.
  it.each([
    ["the second of two equal paragraphs is edited", "Call Sam\n\nPack\n\nCall Sam", "Call Sam\n\nPack\n\nCall Sam and Kai", null, 2, ["and Kai"]],
    ["another paragraph is edited to read like the first", "Call Sam\n\nPack\n\nCall Kai", "Call Sam\n\nPack\n\nCall Sam", null, 2, ["Sam"]],
    ["a copy of a paragraph is added below", "Call Sam\n\nPack", "Call Sam\n\nPack\n\nCall Sam", null, 2, ["Call Sam"]],
    ["a copy is added above", "Pack\n\nCall Sam", "Call Sam\n\nPack\n\nCall Sam", null, 0, ["Call Sam"]],
    ["the member then edits the changed copy", "Call Sam\n\nPack\n\nCall Sam", "Call Sam\n\nPack\n\nCall Sam today", "Call Sam\n\nPack\n\nCall Sam tomorrow", 2, []],
    ["the member then writes the same paragraph above", "Pack", "Pack\n\nCall Sam", "Call Sam\n\nPack\n\nCall Sam", 2, ["Call Sam"]],
    ["the member then adds a word to every copy", "Call Sam about lunch\n\nPack\n\nCall Sam about lunch", "Call Sam about lunch\n\nPack\n\nCall Sam about lunch please", "Call Sam about lunch today\n\nPack\n\nCall Sam about lunch tomorrow", 2, []],
    ["the copy is a list with blank lines between its items", "- Milk\n\n- Eggs\n\nPack", "- Milk\n\n- Eggs\n\nPack\n\n- Milk\n\n- Eggs", null, 2, ["Milk Eggs"]]
  ])("marks the copy that changed when %s", (_, before, after, now, at, added) => {
    const body = now ?? after;
    const [block, ...others] = markBlocks(body, [mark("a", before, { after })]);
    expect(others).toEqual([]);
    expect(block.added).toEqual(added);
    const elements = fromMarkdown(body).doc.children.map((node) => element(node.textContent));
    expect(elements.indexOf(findBlock(elements, shownBlocks(body), block.index) as HTMLElement)).toBe(at);
  });

  it.each([
    ["only some copies of a paragraph are drawn", ["Call Sam"], "Call Sam\n\nPack\n\nCall Sam"],
    ["a line of a longer paragraph reads the same", ["Call Sam", "about lunch", "", "Pack", "", "Call Sam"], "Call Sam\nabout lunch\n\nPack\n\nCall Sam"]
  ])("finds no element in the source view while %s", (_, lines, body) => {
    expect(findBlock(lines.map(element), shownBlocks(body), 2)).toBeNull();
  });

  it.each([
    ["1. Book\n\n2. Pack\n\n   Bring a coat\n\nLeave"],
    ["- Run\n\n  ```\n  make\n\n  test\n  ```\n\n- Check"],
    ["- Milk\n\n* Eggs"],
    ["- Milk\n\n  - Oat\n\n- Eggs\n\n\n\nPack"]
  ])("cuts lists into the blocks the rich editor has: %j", (body) => {
    const bare = (text: string) => text.replace(/\s+/g, "");
    expect(shownBlocks(body).map(bare)).toEqual(fromMarkdown(body).doc.children.map((node) => bare(node.textContent)));
  });

  it("puts a block's words down to the change that added them when two changes edited it", () => {
    const v0 = "Notes\n\nCall Sam";
    const v1 = "Notes\n\nCall Sam about the venue";
    const body = "Notes\n\nCall Sam about the venue\n\nBudget is 400";
    const blocks = markBlocks(body, [mark("a", v0, { after: v1 }), mark("b", v1, { after: body })]);
    expect(blocks.map((b) => [b.text, b.marks.map((m) => m.id), b.added])).toEqual([
      ["Call Sam about the venue", ["a"], ["about the venue"]],
      ["Budget is 400", ["b"], ["Budget is 400"]]
    ]);
  });

  it.each([
    ["edits the block again and writes another", "Tea and cake\n\nCall Sam and Kai at noon today\n\nMy own line", "Call Sam and Kai at noon today", ["and Kai at noon"]],
    ["deletes the block", "Tea and cake\n\nMy own line", "Tea and cake", []],
    ["empties the note", "", "", []]
  ])("marks a change's own words where they now are once the member %s", (_, body, text, added) => {
    const blocks = markBlocks(body, [mark("a", "Tea and cake\n\nCall Sam", { after: "Tea and cake\n\nCall Sam and Kai at noon" })]);
    expect(blocks.map((b) => [b.text, b.added])).toEqual([[text, added]]);
  });

  // The server has no `after` for a change followed more than 5 s later by
  // another, or by the member's typing.
  it("finds the block of a change whose text after it is unknown, and names no added words", () => {
    const v0 = "Intro\n\nCall Sam\n\nPack", v1 = "Intro\n\nCall Sam about the venue\n\nPack";
    const body = "Intro\n\nCall Sam about the venue\n\nPack two tents";
    const placed = (marks: Mark[]) => markBlocks(body, marks).map((b) => [b.text, b.marks.map((m) => m.id), b.added]);
    expect(placed([mark("a", v0, { after: null }), mark("b", v1, { after: body })])).toEqual([
      ["Call Sam about the venue", ["a"], []],
      ["Pack two tents", ["b"], ["two tents"]]
    ]);
    expect(placed([mark("b", v1, { after: null })])).toEqual([["Pack two tents", ["b"], []]]);
  });

  it("places a suggestion on the line it names, and a sealed note's change on the first block", () => {
    const body = "Groceries\n\nMilk 2\n\nEggs 12";
    const blocks = markBlocks(body, [
      mark("s", null, { kind: "suggestion", status: "proposed", arguments: { line: "Milk 2" } }),
      mark("c", null)
    ]);
    expect(blocks.map((b) => [b.text, b.marks.map((m) => m.id)])).toEqual([["Groceries", ["c"]], ["Milk 2", ["s"]]]);
  });

  it.each([
    ["alone", 100, [], 200, { x: MARK_X, y: 100 }],
    ["to the right of the nearest dot, a button's width away", 100, [89, 104], 200, { x: MARK_X + 24, y: 104 }],
    ["alone when the dots are on other lines", 100, [78, 122], 200, { x: MARK_X, y: 100 }],
    ["inside the least margin", 100, [100], MARGIN, { x: MARGIN - 12, y: 100 }]
  ])("puts a mark %s", (_, y, dots, free, at) => {
    expect(markPlace(y, dots, free)).toEqual(at);
  });

  // The geometry drive.mjs's `marginfit` step measures in a real browser.
  it("keeps suggestion dots and rows off the change marks' lane at every margin that has marks", () => {
    // A mark is a 7px dot centred MARK_X past the text (marks.css).
    const dot = { from: MARK_X - 3.5, to: MARK_X + 3.5 };
    expect(suggestionLane(ROWS_AT).left).toBeGreaterThan(MARK_BESIDE + 3.5);
    for (let free = MARGIN; free <= 400; free++) {
      const lane = suggestionLane(free);
      expect(lane.left + lane.width <= dot.from || lane.left >= dot.to, `${lane.mode} at ${lane.left}px with ${free}px of margin`).toBe(true);
      expect(lane.left + lane.width).toBeLessThanOrEqual(free);
    }
  });
});

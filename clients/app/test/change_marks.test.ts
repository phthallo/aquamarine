// Which blocks of a note an agent's changes marked, and which words each
// change added (G9 change marks).
import { describe, it, expect } from "vitest";
import { addedRuns, MARGIN, MARK_X, markBlocks, plain, suggestionLane, type Mark } from "../src/editor/marks";

const mark = (id: string, before: string | null, extra: Partial<Mark> = {}): Mark => ({
  id, run_id: null, kind: "change", status: "applied", tool: "notes_update", summary: `Change ${id}`,
  arguments: {}, before, depends_on: [], at: "2026-12-19T02:14:00Z", seen: false,
  writer: { kind: "workflow", name: "Link gardener" }, ...extra
});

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
    const blocks = markBlocks(body, [mark("a", before)]);
    expect(blocks).toEqual([{ text: "Book the room at Pebblebed", added: ["at Pebblebed"], marks: [expect.objectContaining({ id: "a" })] }]);
  });

  it("puts a block's words down to the change that added them when two changes edited it", () => {
    const v0 = "Notes\n\nCall Sam";
    const v1 = "Notes\n\nCall Sam about the venue";
    const body = "Notes\n\nCall Sam about the venue\n\nBudget is 400";
    const blocks = markBlocks(body, [mark("a", v0), mark("b", v1)]);
    expect(blocks.map((b) => [b.text, b.marks.map((m) => m.id), b.added])).toEqual([
      ["Call Sam about the venue", ["a"], ["about the venue"]],
      ["Budget is 400", ["b"], ["Budget is 400"]]
    ]);
  });

  it("keeps a mark on its block after the member edits the block again", () => {
    const blocks = markBlocks("Intro\n\nCall Sam about the venue today", [mark("a", "Intro\n\nCall Sam")]);
    expect(blocks.map((b) => b.text)).toEqual(["Call Sam about the venue today"]);
  });

  it("places a suggestion on the line it names, and a sealed note's change on the first block", () => {
    const body = "Groceries\n\nMilk 2\n\nEggs 12";
    const blocks = markBlocks(body, [
      mark("s", null, { kind: "suggestion", status: "proposed", arguments: { line: "Milk 2" } }),
      mark("c", null)
    ]);
    expect(blocks.map((b) => [b.text, b.marks.map((m) => m.id)])).toEqual([["Groceries", ["c"]], ["Milk 2", ["s"]]]);
  });

  // The geometry drive.mjs's `marginfit` step measures in a real browser.
  it("keeps suggestion dots and rows off the change marks' lane at every margin that has marks", () => {
    // A mark is a 7px dot centred MARK_X past the text (marks.css).
    const dot = { from: MARK_X - 3.5, to: MARK_X + 3.5 };
    for (let free = MARGIN; free <= 400; free++) {
      const lane = suggestionLane(free);
      expect(lane.left + lane.width <= dot.from || lane.left >= dot.to, `${lane.mode} at ${lane.left}px with ${free}px of margin`).toBe(true);
      expect(lane.left + lane.width).toBeLessThanOrEqual(free);
    }
  });
});

import { describe, it, expect } from "vitest";
import { findSuggestions, planText, sourceBlocks, SuggestionTracker, Vocabulary, HOLD, MAX_VISIBLE, type Known } from "../src/suggestions";

const TUESDAY = "2026-11-03";
const KNOWN: Known = {
  notes: [{ id: "n1", title: "Ada Lovelace", aliases: ["countess"] }, { id: "n2", title: "Ada", aliases: [] }, { id: "n3", title: "Roadmap", aliases: [] }],
  people: [{ extensionId: "people", recordId: "r1", name: "Grace Hopper", prefix: "@" }],
  tags: ["groceries"]
};
const vocab = new Vocabulary(KNOWN, ["Roadmap"]);
const found = (text: string) => findSuggestions(text, vocab, TUESDAY).map((s) => [s.text, s.kind]);

describe("finding suggestions", () => {
  it("matches the longest known name, aliases, people, tags and dates, never the note's own name", () => {
    expect(found("Ada Lovelace met the Countess and Grace Hopper about groceries on Friday 3pm. Roadmap next.")).toEqual([
      ["Ada Lovelace", "note"], ["Countess", "note"], ["Grace Hopper", "person"], ["groceries", "tag"], ["on Friday 3pm", "date"]
    ]);
  });

  it("leaves out code, links, wikilinks still being typed, addresses and written tags", () => {
    expect(found("`Ada` [[Ada Lovelace]] [Ada](https://x.test/Ada) https://ada.test/Grace%20Hopper ada@x.test #groceries [[Grace Hop")).toEqual([]);
  });

  it("reads Markdown source by line without its frontmatter or fenced code", () => {
    const blocks = sourceBlocks("---\ntitle: Ada\n---\n- [ ] call Ada\n```\nAda\n```\nend");
    expect(blocks.map((b) => [b.text, b.task])).toEqual([["- [ ] call Ada", true], ["end", false]]);
    expect(blocks[0].from).toBe(19);
  });
});

// Types `text` one character at a time with the caret at its end, focused.
function typeOut(tracker: SuggestionTracker, text: string) {
  let result = tracker.update({ blocks: [{ from: 0, text: "" }], caret: 0, changed: false });
  for (let i = 1; i <= text.length; i++) result = tracker.update({ blocks: [{ from: 0, text: text.slice(0, i) }], caret: i, changed: true });
  return result;
}
const tracked = () => new SuggestionTracker(() => vocab, { today: () => TUESDAY });
const texts = (r: { visible: { text: string }[] }) => r.visible.map((s) => s.text);

describe("when an underline shows", () => {
  it("never while the caret touches the word or a longer name may follow", () => {
    expect(texts(typeOut(tracked(), "Ada"))).toEqual([]);
    // "Ada " could still become "Ada Lovelace".
    expect(texts(typeOut(tracked(), "Ada  "))).toEqual([]);
  });

  it(`after ${HOLD} edits past a word boundary, without a pause`, () => {
    expect(texts(typeOut(tracked(), "Grace Hopper i"))).toEqual([]);
    expect(texts(typeOut(tracked(), "Grace Hopper is"))).toEqual(["Grace Hopper"]);
  });

  it("at once when the sentence ends, the caret is before it or leaves the line, and stays while it matches", () => {
    expect(texts(typeOut(tracked(), "Grace Hopper."))).toEqual(["Grace Hopper"]);
    expect(texts(tracked().update({ blocks: [{ from: 0, text: "Met Grace Hopper" }], caret: 0, changed: false }))).toEqual(["Grace Hopper"]);
    const tracker = tracked();
    expect(texts(typeOut(tracker, "Grace Hopper"))).toEqual([]);
    const blocks = [{ from: 0, text: "Grace Hopper" }, { from: 13, text: "" }];
    expect(texts(tracker.update({ blocks, caret: 13, changed: true }))).toEqual(["Grace Hopper"]);
    expect(texts(tracker.update({ blocks, caret: 12, changed: false }))).toEqual(["Grace Hopper"]);
    expect(texts(tracker.update({ blocks: [{ from: 0, text: "Grace Hoppe" }], caret: 11, changed: true }))).toEqual([]);
  });

  it(`shows at most ${MAX_VISIBLE}, nearest the caret, one per record`, () => {
    const lines = ["Ada Lovelace", "Grace Hopper", "Countess", "groceries", "Friday 3pm", "Monday 9am", "Ada Lovelace again", "Sunday 1pm", ""];
    let at = 0;
    const blocks = lines.map((text) => { const b = { from: at, text }; at += text.length + 1; return b; });
    const result = tracked().update({ blocks, caret: at - 1, changed: false });
    expect(texts(result)).toEqual(["groceries", "Friday 3pm", "Monday 9am", "Ada Lovelace", "Sunday 1pm"]);
  });

  it("hides a lower-case single word that names a note, and \"today\" alone", () => {
    expect(texts(tracked().update({ blocks: [{ from: 0, text: "the ada of today" }], caret: null, changed: false }))).toEqual([]);
  });
});

describe("the plan label", () => {
  const plan = (text: string, task = false) => {
    const r = tracked().update({ blocks: [{ from: 0, text, task }], caret: text.length, changed: false });
    return r.plan && planText(r.plan);
  };

  it("names what would be done on the caret's line, with blanks for what is not known", () => {
    expect(plan("Grace Hopper on Friday 3pm. ")).toBe("link Grace Hopper · event Fri 15:00");
    expect(plan("Dinner tomorrow. ")).toBe("event tomorrow ___");
    expect(plan("Call at 9:30. ")).toBe("event ___ 09:30");
    expect(plan("- [ ] buy milk", true)).toBe("task · due ___");
    expect(plan("- [ ] buy milk Friday. ", true)).toBe("task · due Fri");
    expect(plan("nothing here")).toBeNull();
  });
});

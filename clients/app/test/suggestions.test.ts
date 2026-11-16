import { describe, it, expect } from "vitest";
import { contextText, findSuggestions, noteDay, noteStructure, planText, sourceBlocks, SuggestionTracker, Vocabulary, HOLD, MAX_VISIBLE, type Known } from "../src/suggestions";

const TUESDAY = "2026-11-03";
const KNOWN: Known = {
  notes: [{ id: "n1", title: "Ada Lovelace", aliases: ["countess"] }, { id: "n2", title: "Ada", aliases: [] }, { id: "n3", title: "Roadmap", aliases: [] }],
  records: [{ extensionId: "people", recordId: "r1", name: "Grace Hopper", prefix: "@", collection: "People", person: true }],
  tags: ["groceries"]
};
const vocab = new Vocabulary(KNOWN, ["Roadmap"]);
const found = (text: string) => findSuggestions(text, vocab, TUESDAY).map((s) => [s.text, s.kind]);

describe("finding suggestions", () => {
  it("matches the longest known name, aliases, people, tags and dates, never the note's own name", () => {
    expect(found("Ada Lovelace met the Countess and Grace Hopper about groceries on Friday 3pm. Roadmap next.")).toEqual([
      ["Ada Lovelace", "note"], ["Countess", "note"], ["Grace Hopper", "record"], ["groceries", "tag"], ["on Friday 3pm", "date"]
    ]);
  });

  it("underlines a person written in lower case and a name typed after a prefix, but not everyday words", () => {
    const known: Known = {
      notes: [{ id: "n1", title: "Ideas", aliases: [] }],
      records: [
        { extensionId: "people", recordId: "p1", name: "Greg", prefix: "@", collection: "People", person: true },
        { extensionId: "people", recordId: "p2", name: "Will", prefix: "@", collection: "People", person: true },
        { extensionId: "recipes", recordId: "c1", name: "Wings", prefix: "%", collection: "Recipes", person: false }
      ],
      tags: []
    };
    const tracker = new SuggestionTracker(() => new Vocabulary(known), { today: () => TUESDAY });
    const shown = (text: string) => tracker.update({ blocks: [{ from: 0, text }], caret: null, changed: false }).visible.map((s) => [s.text, s.refs.map((r) => r.kind === "record" ? r.recordId : r.kind)]);
    expect(shown("greg will cook wings from ideas, then %wings with @will and @wings")).toEqual([["greg", ["p1"]], ["%wings", ["c1"]], ["@will", ["p2"]]]);
  });

  it("leaves out code, links, wikilinks still being typed, addresses and written tags", () => {
    expect(found("`Ada` [[Ada Lovelace]] [Ada](https://x.test/Ada) https://ada.test/Grace%20Hopper ada@x.test #groceries [[Grace Hop")).toEqual([]);
  });

  it("reads Markdown source by line without its frontmatter or fenced code", () => {
    const blocks = sourceBlocks("---\ntitle: Ada\n---\n- [ ] call Ada\n```\nAda\n```\nend");
    expect(blocks.map((b) => [b.text, b.task])).toEqual([["- [ ] call Ada", true], ["end", false]]);
    expect(blocks[0].from).toBe(19);
  });

  it("reads TODO lines as tasks, and checked or struck-out lines as done", () => {
    const lines = ["TODO: call the bank", "- todo call the bank", "todos are piling up", "- [x] call the bank", "~~call the bank~~", "call the ~~bank~~ office"];
    expect(sourceBlocks(lines.join("\n")).map((b) => [b.task, !!b.done])).toEqual([
      [true, false], [true, false], [false, false], [false, true], [false, true], [false, false]
    ]);
  });

  it("underlines nothing on a done line", () => {
    const shown = (text: string) => tracked().update({ blocks: sourceBlocks(text), caret: null, changed: false }).visible.map((s) => s.text);
    expect(shown("- [ ] call Ada friday")).toEqual(["Ada", "friday"]);
    expect(shown("- [x] call Ada friday\n~~call Ada friday~~")).toEqual([]);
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

describe("the lines above a paragraph", () => {
  const source = "# Flat\nnext week i need to:\n- call the landlord friday\n  - ask about the boiler\n- pay rent\n\nfriday lunch with Ada";
  const blocks = sourceBlocks(source);
  const lines = (i: number) => contextText(blocks, noteStructure(blocks)[i]);
  const days = (anchor?: string, text = source) => {
    const tracker = new SuggestionTracker(() => vocab, { today: () => TUESDAY, ...(anchor ? { anchor: () => anchor } : {}) });
    return tracker.update({ blocks: sourceBlocks(text), caret: null, changed: false }).visible
      .flatMap((s) => s.refs.map((r) => (r.kind === "date" ? [s.text, r.date] : null)).filter(Boolean));
  };

  it("are its headings, the line ending in \":\" its list follows, and its parent bullets, until a blank line", () => {
    expect(blocks.map((_, i) => lines(i))).toEqual([
      "",
      "Flat",
      "Flat\nnext week i need to:",
      "Flat\nnext week i need to:\ncall the landlord friday",
      "Flat\nnext week i need to:",
      "",
      "Flat"
    ]);
    expect(noteStructure(blocks).map((p) => p.leadIn)).toEqual([false, true, false, false, false, false, false]);
  });

  it("keep the nearest lines when they are too long together", () => {
    const long = sourceBlocks(`# ${"a".repeat(200)}\n${"b".repeat(150)}:\n- c`);
    expect(contextText(long, noteStructure(long)[2])).toBe(`${"b".repeat(150)}:`);
  });

  it("put a weekday under \"next week\" in next week, and leave the lead-in line without a date of its own", () => {
    // Tuesday 3 Nov: friday is the 6th, under "next week" the 13th.
    expect(days()).toEqual([["friday", "2026-11-13"], ["friday", "2026-11-06"]]);
  });

  it("read relative dates from the note's own day", () => {
    expect(days("2026-11-10", "dinner tomorrow")).toEqual([["tomorrow", "2026-11-11"]]);
    expect(days(undefined, "dinner tomorrow")).toEqual([["tomorrow", "2026-11-04"]]);
  });

  it.each([
    ["2026-11-10", null, "2026-11-10"],
    ["Trip notes", "2026-12-01", "2026-12-01"],
    ["Trip notes", "2026-12-01T09:00", "2026-12-01"],
    ["2026-02-30", null, null],
    ["Trip notes", "soon", null]
  ])("a note titled %s with date %s is about %s", (title, date, day) => {
    expect(noteDay(title, date)).toBe(day);
  });
});

describe("the plan label", () => {
  const plan = (text: string, task = false) => {
    const r = tracked().update({ blocks: [{ from: 0, text, task }], caret: text.length, changed: false });
    return r.plan && planText(r.plan);
  };

  it("names what would be done on the caret's line, and what is not known as a field to add", () => {
    expect(plan("Grace Hopper on Friday 3pm. ")).toBe("link Grace Hopper · event · Fri · 15:00");
    expect(plan("Dinner tomorrow. ")).toBe("event · tomorrow · add time");
    expect(plan("Lunch at 9:30. ")).toBe("event · add day · 09:30");
    expect(plan("- [ ] buy milk", true)).toBe("task · add due date");
    expect(plan("- [ ] buy milk Friday. ", true)).toBe("task · due Fri");
    expect(plan("nothing here")).toBeNull();
  });

  it("calls a day a task's due date when the sentence reads as a to-do, and an event otherwise", () => {
    const last = (lines: string[], list = false) => {
      let at = 0;
      const blocks = lines.map((text, i) => { const b = { from: at, text, ...(list && i > 0 ? { level: 0 } : {}) }; at += text.length + 1; return b; });
      const r = tracked().update({ blocks, caret: at - 1, changed: false });
      return r.plan && planText(r.plan);
    };
    expect(plan("call the landlord on friday. ")).toBe("task · due Fri");
    expect(plan("I need to renew the lease on friday. ")).toBe("task · due Fri");
    expect(plan("Called the landlord on friday. ")).toBe("event · Fri · add time");
    expect(plan("Can we call the landlord on friday? ")).toBe("event · Fri · add time");
    expect(plan("The landlord comes on friday. ")).toBe("event · Fri · add time");
    expect(last(["before the move i need to:", "landlord on friday. "], true)).toBe("event · Fri · add time");
    expect(last(["before the move i need to:", "pay the landlord on friday. "], true)).toBe("task · due Fri");
  });
});

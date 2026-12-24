import { describe, it, expect, vi } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { contextText, findSuggestions, noteDay, noteStructure, sourceBlocks, SuggestionTracker, taskAt, TASK_AT, Vocabulary, HOLD, type Block, type Known } from "../src/suggestions";
import { sentenceTitle } from "../src/suggest_card";
import { richBlocks, richSuggestions } from "../src/editor/suggest_rich";
import type { SuggestHooks } from "../src/editor/suggest";
import { fromMarkdown, schema, toMarkdown } from "../src/editor/markdown_doc";

const TUESDAY = "2026-11-03";
const KNOWN: Known = {
  notes: [{ id: "n1", title: "Ada Lovelace", aliases: ["countess"] }, { id: "n2", title: "Ada", aliases: [] }, { id: "n3", title: "Roadmap", aliases: [] }],
  records: [{ extensionId: "people", recordId: "r1", name: "Grace Hopper", prefix: "@", collection: "People", person: true }],
  tags: ["groceries"]
};
const vocab = new Vocabulary(KNOWN, ["Roadmap"]);
const found = (text: string) => findSuggestions(text, vocab, TUESDAY).map((s) => [s.text, s.kind]);

describe("finding suggestions", () => {
  // `words` go in at `index`, in place of `removed` blocks. A "#" makes them
  // a captured line.
  it.each([
    ["typed below a captured line that ends the note", "**10:26** shopping\n # milk\n", 3, 0, "dentist", "10:26"],
    ["below a captured line, when the line is typed again", "**10:26** shopping\n # milk\neggs\n", 3, 1, "dentist", "10:26"],
    ["below a captured line, when the line above that is typed again", "**10:26** shopping\n # milk\ndentist\n", 1, 1, "food", undefined],
    ["below two captured lines, when the second is typed again", "**10:26** shopping\n # milk\n # eggs\ndentist\n", 3, 1, "# bread", "10:26"],
    ["below a captured line, when another is pasted between them", "**10:26** shopping\n # milk\ndentist\n", 3, 0, "# bread", undefined]
  ])("gives a line of the Journal the entry that it has once saved: %s", (_, entry, index, removed, words, want) => {
    const parsed = fromMarkdown(`## Journal\n\n${entry}`);
    const { doc } = parsed;
    const typed = words.startsWith("# ") ? schema.nodes.heading.create({ indent: " " }, schema.text(words.slice(2))) : schema.nodes.paragraph.create(null, schema.text(words));
    const edited = schema.topNodeType.create(null, [...doc.children.slice(0, index), typed, ...doc.children.slice(index + removed)]);
    const entryOf = (blocks: Block[]) => blocks.find((b) => b.text === "dentist")!.entry;
    expect(entryOf(sourceBlocks(toMarkdown(edited, parsed)))).toBe(want);
    expect(entryOf(richBlocks(edited))).toBe(want);
  });

  it("matches the longest known name, aliases, people, tags and dates, never the note's own name", () => {
    expect(found("Ada Lovelace met the Countess and Grace Hopper about groceries on Friday 3pm. Roadmap next.")).toEqual([
      ["Ada Lovelace", "note"], ["Countess", "note"], ["Grace Hopper", "record"], ["groceries", "tag"], ["on Friday 3pm", "date"]
    ]);
  });

  it("matches no name across a line break", () => {
    expect(found("met Ada\nLovelace, then @Grace\nHopper")).toEqual([["Ada", "note"], ["@Grace", "record"]]);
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

  // What shows for a line written on `today`, by kind.
  const shownOn = (text: string, known: Known, today: string) => new SuggestionTracker(() => new Vocabulary(known), { today: () => today })
    .update({ blocks: sourceBlocks(text), caret: null, changed: false }).visible.map((s) => [s.text, s.kind]);
  const none: Known = { notes: [], records: [], tags: [] };

  it.each([
    "Nothing built for Android since 21 December", "nothing built for android sinse 21 dec", "no android build snce dec 21", "nothing since friday", "open since 9am",
    "updated 23 December, 19:30", "Last updated: 23 December", "udpated 23 dec 19:30", "last backup 21 december", "Deployed at 19:30",
    "on 21 December we moved the server", "We moved the server on 21 December", "the server was moved 21 dec", "21 December: moved the server", "21 dec server restarted",
    "as of 21 December three widgets are left", "invoice sent 21 dec", "the party on friday was great", "since friday the build is slow", "the landlord called on friday", "friday we met the landlord",
    "the call failed friday", "Last Updated: 23 December", "we were late, friday", "the boiler was cold on friday", "friday: the boiler was fixed",
    "dinner with sam the other night 7pm", "saw teh othr day the shop opens 9am", "gym last nite 7pm", "gym lst night 7pm", "gym lastnight 7pm", "gym yesteday 7pm", "gym yday 7pm",
    "we didn't go on friday", "I was at the dentist friday", "Friday was cancelled", "we met greg, sam and priya on friday", "we had lunch and drinks friday", "the call failed - friday", "friday - moved the server",
    "the boiler was cold and we met the landlord friday", "it was cold so we went home friday", "friday the boiler, heating and lights were fixed",
    "still annoyed about the dinner last friday", "It was awful, and I'm still annoyed about the dinner last Friday", "dentist lst friday"
  ])("offers no task or event for a day that has been: %s", (line) => {
    // Written after the day and before it, so the words decide.
    expect([shownOn(line, none, "2026-12-23"), shownOn(line, none, "2026-12-14")]).toEqual([[], []]);
  });

  it.each([
    "dentist 21 December at 9", "dentist on 21 dec 9am", "dentst 21 decmber at 9", "rent due 21 December", "pay rent 21 dec", "flight booked for 21 December", "21 december 2027 team lunch",
    "moved dentist to friday", "meeting moved to friday 3pm", "parcel expected friday", "shop closed friday", "friday dinner with greg", "landlord comes on friday", "holiday from 24 december",
    "report needed by friday", "get the essay finished friday", "5k run friday", "booked dentist fri 3pm", "on friday we launch", "call the bank about the failed payment friday", "email greg the updated deck friday",
    "Lunch with Ahmed on Friday", "lunch with ahmed on friday", "Ahmed friday lunch", "ahmed friday lunch", "call Jared friday", "call jared friday", "friday call with Jared", "meet zared friday", "Lunch, Waheed and Zared friday",
    "Friday: get the boiler fixed", "friday get the boiler fixed", "have the boiler fixed friday", "friday: have the boiler fixed",
    "Email Priya what was agreed, friday", "email priya what was decided friday", "friday: email priya what was decided", "it was cold, call the plumber friday",
    "late night gym friday", "gym every other night from friday", "watch \"Yesterday\" friday", "email greg about the other night friday", "print the photos from last night friday",
    "The dentist was full and can see me friday at 3pm", "The heating wasn't working and the plumber is coming friday", "The boiler was broken - plumber coming friday", "Was sick today, doctor friday at 9am", "We were late, so dinner is now friday",
    "missed the call because the plumber is coming friday", "met sam and need to call the bank friday", "dentist friday because I was ill last week", "was ill, dentist and doctor friday",
    "team lunch on the last friday of the month"
  ])("still offers a plan: %s", (line) => {
    expect([shownOn(line, none, "2026-12-23"), shownOn(line, none, "2026-12-14")].map((s) => s.map(([, kind]) => kind))).toEqual([["date"], ["date"]]);
  });

  it("offers a day that has just passed for next year only when the line reads as a plan", () => {
    expect(["2026-12-14", "2026-12-23"].map((today) => shownOn("Invoice from 21 December", none, today))).toEqual([[["21 December", "date"]], []]);
  });

  it.each([
    ["six more Home screen widgets", []], ["Home is where I work", []], ["the Home button", []], ["go Home early", []], ["see Home", ["Home"]], ["the Home note", ["Home"]], ["in \"Home\"", ["Home"]],
    ["Roadmap is late", []], ["see Roadmap for more", ["Roadmap"]], ["- Roadmap", ["Roadmap"]],
    ["Will call the bank", []], ["Mark the date", []], ["ask Will about it", ["Will"]], ["Mark called about rent", ["Mark"]], ["Will and I met", ["Will"]], ["greg is late", ["greg"]]
  ])("offers a name that is also a word only with a sign that the record is meant: %s", (line, names) => {
    const known: Known = {
      notes: ["Home", "Roadmap"].map((title) => ({ id: title, title, aliases: [] })),
      records: ["Mark", "Will", "Greg"].map((name) => ({ extensionId: "people", recordId: name, name, prefix: "@", collection: "People", person: true })),
      tags: []
    };
    expect(shownOn(line, known, "2026-12-23").map(([text]) => text)).toEqual(names);
  });

  it.each([
    ["Dentist 12th May at 9", ["12th May at 9"]], ["dentist on 12 may 9am", ["12 may 9am"]], ["May 12 2027 dentist", ["May 12 2027"]],
    ["Lunch with May on friday", ["May", "on friday"]], ["Friday Club at the pub", ["Friday Club"]],["call @may friday", ["@may", "friday"]]
  ])("reads a day before a name in it, and a longer name before a day: %s", (line, want) => {
    const known: Known = {
      notes: [{ id: "n1", title: "Friday Club", aliases: [] }],
      records: [{ extensionId: "people", recordId: "p1", name: "May", prefix: "@", collection: "People", person: true }],
      tags: []
    };
    expect(shownOn(line, known, "2026-11-03").map(([text]) => text)).toEqual(want);
  });

  it("leaves out code, links, wikilinks still being typed, addresses and written tags", () => {
    expect(found("`Ada` [[Ada Lovelace]] [Ada](https://x.test/Ada) https://ada.test/Grace%20Hopper ada@x.test #groceries [[Grace Hop")).toEqual([]);
  });

  // (line, the date underlined) in the source and the rich editor.
  it.each([
    ["Moved on 21 November [[2026-11-21]].", null],
    ["Moved on November 21 [[2026-11-21]].", null],
    ["Moved on [[2026-11-21|21 November]].", null],
    ["Moved on 21 November.", "21 November"],
    ["Moved on 20 November [[2026-11-21]].", "20 November"]
  ])("underlines a day in words only when no daily-note link names it: %s", (line, date) => {
    const dates = (blocks: { text: string }[]) => blocks.flatMap((b) => findSuggestions(b.text, vocab, TUESDAY)).filter((s) => s.kind === "date").map((s) => s.text);
    const want = date ? [date] : [];
    expect(dates(sourceBlocks(line))).toEqual(want);
    expect(dates(richBlocks(fromMarkdown(line).doc))).toEqual(want);
  });

  it.each([
    ["a picture", "## Journal\n\n**10:26** ![[photo.png]]", []],
    ["a picture, in a shared workspace", "## Journal\n\n**10:26 · Ada** ![[photo.png]]", []],
    ["a file or a recording", "## Journal\n\n**10:26:07** [[clip.m4a]]", []],
    ["words under a picture", "## Journal\n\n**10:26** ![[photo.png]]\ndentist friday 3pm", ["friday 3pm"]],
    ["words", "## Journal\n\n**10:26** dentist friday 3pm", ["friday 3pm"]],
    ["words after another heading", "## Journal\n\n### Morning\n\n**10:26** dentist friday 3pm", ["friday 3pm"]],
    ["nothing left after it", "## Journal\n\n**10:26**", []],
    ["a typed time in the Journal", "## Journal\n\n3pm dentist", ["3pm"]],
    ["a bold time in another section", "## Journal\n\n## Plan\n\n**14:00** lunch", ["14:00"]],
    // Capture puts a space before a line of an entry that starts with "#".
    ["an entry below a captured line that starts with #", "## Journal\n\n**10:26** shopping\n # milk\n\n**10:31** dentist friday 3pm", ["friday 3pm"]],
    ["a bold time below a heading after an entry", "## Journal\n\n**10:26** shopping\n\n# Plan\n\n**14:00** lunch", ["14:00"]],
    ["a bold time below a Journal heading with a space before it", " ## Journal\n\n**14:00** lunch", ["14:00"]]
  ])("never offers the time that Capture wrote before a journal entry: %s", (_, note, want) => {
    const { doc } = fromMarkdown(note);
    const at = (blocks: Block[]) => blocks.flatMap((b) => findSuggestions(b.text, vocab, TUESDAY).filter((s) => s.kind === "date").map((s) => [b.from + s.from, b.from + s.to] as const));
    expect(at(sourceBlocks(note)).map(([from, to]) => note.slice(from, to))).toEqual(want);
    expect(at(richBlocks(doc)).map(([from, to]) => doc.textBetween(from, to))).toEqual(want);
  });

  it.each([
    ["- 3pm sydney in london", []],
    ["9:30am new york to los angeles", []],
    ["3pm call with london", [["3pm", "date"]]],
    ["3pm sydney in narnia", [["3pm", "date"]]]
  ])("underlines no time on a line that converts it between places: %s", (line, want) => {
    expect(sourceBlocks(line).flatMap((b) => findSuggestions(b.text, vocab, TUESDAY)).map((s) => [s.text, s.kind])).toEqual(want);
  });

  it("reads Markdown source by line without its frontmatter or fenced code", () => {
    const blocks = sourceBlocks("---\ntitle: Ada\n---\n- [ ] call Ada\n```\nAda\n```\nend");
    expect(blocks.map((b) => [b.text, b.task])).toEqual([["- [ ] call Ada", true], ["end", false]]);
    expect(blocks[0].from).toBe(19);
  });

  it("reads TODO lines as tasks, and checked or struck-out lines as done", () => {
    const lines = ["TODO: call the bank", "- todo call the bank", "todos are piling up", "- [x] call the bank", "~~call the bank~~", "call the ~~bank~~ office"];
    expect(sourceBlocks(lines.join("\n")).map((b) => [b.task, !!b.done])).toEqual([
      [true, false], [true, false], [false, false], [false, true], [false, true], [true, false]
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

  it(`after ${HOLD} characters past a word boundary when one frame stands for several typed edits`, () => {
    const burst = (text: string, edits: number) => {
      const tracker = tracked();
      tracker.update({ blocks: [{ from: 0, text: "Grace Hopper" }], caret: 12, changed: true });
      return tracker.update({ blocks: [{ from: 0, text }], caret: text.length, changed: true, edits });
    };
    expect(texts(burst("Grace Hopper i", 2))).toEqual([]);
    expect(texts(burst("Grace Hopper is", 3))).toEqual(["Grace Hopper"]);
    // Typed and deleted again: only the characters past the match count.
    expect(texts(burst("Grace Hopper i", 9))).toEqual([]);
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

  it("the same ones wherever the caret is, in the order of the text", () => {
    const lines = ["Ada Lovelace", "Grace Hopper", "Countess", "groceries", "Friday 3pm", "Monday 9am", "Ada Lovelace again", "Sunday 1pm", ""];
    let at = 0;
    const blocks = lines.map((text) => { const b = { from: at, text }; at += text.length + 1; return b; });
    for (const caret of [null, at - 1]) {
      expect(texts(tracked().update({ blocks, caret, changed: false })))
        .toEqual(["Ada Lovelace", "Grace Hopper", "Countess", "groceries", "Friday 3pm", "Monday 9am", "Ada Lovelace", "Sunday 1pm"]);
    }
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

// Lines as people write them, read on Tuesday 3 Nov 2026: what the device
// offers for each. `kind` is what a day on the line becomes, or "task" for
// a to-do with no day; `names` are the entries underlined. `miss` marks a
// line the device still gets wrong, and why.
interface Messy { line: string; kind: "task" | "event" | null; date?: string | null; time?: string | null; names?: string[]; title?: string; miss?: string }
const MESSY: Messy[] = [
  // Days written with typos or shorthand.
  { line: "call landlord fridy", kind: "task", date: "2026-11-06", title: "call landlord" },
  { line: "dentist firday", kind: "event", date: "2026-11-06" },
  { line: "pay rent tomorow", kind: "task", date: "2026-11-04", title: "pay rent" },
  { line: "lunch w/ alice tmrw", kind: "event", date: "2026-11-04", names: ["Alice"] },
  { line: "drinks 2moro", kind: "event", date: "2026-11-04" },
  { line: "standup wensday", kind: "event", date: "2026-11-04" },
  { line: "dentist wed.", kind: "event", date: "2026-11-04" },
  { line: "ship it nxt week", kind: "task", date: "2026-11-09" },
  { line: "review thurs", kind: "task", date: "2026-11-05" },
  { line: "thrusday team sync", kind: "event", date: "2026-11-05" },
  { line: "gym on saterday", kind: "event", date: "2026-11-07" },
  { line: "brunch sundy", kind: "event", date: "2026-11-08" },
  { line: "mondy standup 9am", kind: "event", date: "2026-11-09", time: "09:00" },
  { line: "tuesdy budget review", kind: "event", date: "2026-11-10" },
  { line: "wednsday 3pm dentist", kind: "event", date: "2026-11-04", time: "15:00" },
  { line: "Pay Rent Fri", kind: "task", date: "2026-11-06" },
  { line: "pay rent,fri", kind: "task", date: "2026-11-06" },
  { line: "CALL BOB FRIDAY", kind: "task", date: "2026-11-06", names: ["Bob"] },
  { line: "MEETING WITH ALICE FRIDAY 3PM", kind: "event", date: "2026-11-06", time: "15:00", names: ["Alice"] },
  { line: "rent due fri", kind: "task", date: "2026-11-06" },
  { line: "have to renew passport by the 20th", kind: "task", date: "2026-11-20" },
  // Times.
  { line: "call bob 3pm", kind: "event", time: "15:00", names: ["Bob"] },
  { line: "dinner fri 3 pm", kind: "event", date: "2026-11-06", time: "15:00" },
  { line: "sync friday 15:00", kind: "event", date: "2026-11-06", time: "15:00" },
  { line: "coffee w greg fri 3ish", kind: "event", date: "2026-11-06", time: "15:00", names: ["Greg"] },
  { line: "drinks friday at 3", kind: "event", date: "2026-11-06", time: "15:00" },
  { line: "meet at 3 tmrw", kind: "event", date: "2026-11-04", time: "15:00" },
  { line: "standup 9:30a tmrw", kind: "event", date: "2026-11-04", time: "09:30" },
  { line: "meet w alice fri 3pm", kind: "event", date: "2026-11-06", time: "15:00", names: ["Alice"] },
  { line: "rank them at 3 levels", kind: null },
  { line: "split the class at 3 tables", kind: null },
  // Other word orders and ways of saying it.
  { line: "gotta ring the landlord friday", kind: "task", date: "2026-11-06", title: "ring the landlord" },
  { line: "landlord - call him fri", kind: "task", date: "2026-11-06" },
  { line: "friday: landlord call", kind: "task", date: "2026-11-06", miss: "\"call\" as a noun after its object is not read as an errand" },
  { line: "need 2 pay rent", kind: "task" },
  { line: "dont forget rent", kind: "task" },
  { line: "remember to email bob re invoice", kind: "task", names: ["Bob"] },
  { line: "need to call Alice abt the lease b4 fri", kind: "task", date: "2026-11-06", names: ["Alice"], title: "call Alice abt the lease" },
  { line: "must call the bank tmrw", kind: "task", date: "2026-11-04" },
  { line: "fix login bug asap", kind: "task" },
  { line: "book dentist!!", kind: "task" },
  { line: "TODO call bank fri", kind: "task", date: "2026-11-06" },
  { line: "todo: book flights", kind: "task" },
  { line: "tbd: venue for the party", kind: "task" },
  { line: "Alice's bday sat", kind: "event", date: "2026-11-07", names: ["Alice"], miss: "a bare \"sat\" at the end of a line may be the verb" },
  { line: "booked dentist fri 3pm", kind: "event", date: "2026-11-06", time: "15:00" },
  // Shorthand words.
  { line: "mtg w/ bob re budget tmrw 10am", kind: "event", date: "2026-11-04", time: "10:00", names: ["Bob"] },
  { line: "call greg abt invoice b4 eod", kind: "task", date: "2026-11-03", names: ["Greg"] },
  { line: "pls review PR asap", kind: "task" },
  { line: "pls send deck to greg eod", kind: "task", date: "2026-11-03", names: ["Greg"] },
  { line: "f/u w alice next wk", kind: "task", date: "2026-11-09", names: ["Alice"] },
  { line: "email bob re: lease eow", kind: "task", date: "2026-11-06", names: ["Bob"] },
  { line: "finish report eow", kind: "task", date: "2026-11-06" },
  // Names with typos, and words one letter from a name.
  { line: "lunch with alcie fri", kind: "event", date: "2026-11-06", names: ["Alice"] },
  { line: "call Alic tmrw", kind: "task", date: "2026-11-04", names: ["Alice"] },
  { line: "ask briann about the deck", kind: "task", names: ["Brian"] },
  { line: "cook hot wigns on sat", kind: "event", date: "2026-11-07", names: ["Hot wings"] },
  { line: "met Alcie for coffee", kind: null, names: ["Alice"] },
  { line: "my brain hurts", kind: null },
  { line: "Brain dump for the week", kind: null },
  { line: "a slice of cake", kind: null },
  { line: "grey clouds all morning", kind: null },
  { line: "bobs your uncle", kind: null },
  // Not plans: done, past, questions, maybes, and words that look like days.
  { line: "called the landlord fri", kind: null },
  { line: "met greg on friday", kind: null, names: ["Greg"] },
  { line: "already paid rent", kind: null },
  { line: "should i call the landlord fri?", kind: null },
  { line: "maybe someday learn piano", kind: null },
  { line: "if it rains friday we stay in", kind: null },
  { line: "~~call landlord fri~~", kind: null },
  { line: "- [x] pay rent friday", kind: null },
  { line: "you must be joking", kind: null },
  { line: "should have called mum", kind: null },
  { line: "i have to say the talk was great", kind: null },
  { line: "great game friday!", kind: "event", date: "2026-11-06" },
  { line: "money is tight this month", kind: null },
  { line: "the wedding was lovely", kind: null },
  { line: "may i ask a question", kind: null },
  { line: "march on regardless", kind: null },
  { line: "sat on the couch all day", kind: null },
  { line: "the sun was out", kind: null },
  { line: "ice cream sundae", kind: null },
  { line: "fridays are quiet", kind: null },
  { line: "mondays are the worst", kind: null },
  { line: "we wed in june", kind: null },
  { line: "thus it ends", kind: null },
  { line: "pay my dues", kind: "task" },
  { line: "new beds arrive", kind: null }
];

describe("messy notes", () => {
  const known: Known = {
    notes: [],
    records: [
      ...["Alice", "Bob", "Brian", "Greg"].map((name, i) => ({ extensionId: "people", recordId: `p${i}`, name, prefix: "@", collection: "People", person: true })),
      { extensionId: "recipes", recordId: "c1", name: "Hot wings", prefix: "%", collection: "Recipes", person: false }
    ],
    tags: []
  };
  // What the card is made from: a day on a task line is a due date,
  // anywhere else an event's day (note_suggestions.tsx localKind).
  const read = (line: string) => {
    const blocks = sourceBlocks(line);
    const visible = new SuggestionTracker(() => new Vocabulary(known), { today: () => TUESDAY }).update({ blocks, caret: null, changed: false }).visible;
    const day = visible.find((s) => s.kind === "date");
    const ref = day?.refs[0];
    const task = !!blocks[0]?.task;
    return {
      kind: day ? (task ? "task" : "event") : task ? "task" : null,
      date: ref?.kind === "date" ? ref.date : null,
      time: ref?.kind === "date" ? ref.time : null,
      names: visible.flatMap((s) => s.refs.flatMap((r) => (r.kind === "record" ? [r.name] : []))),
      title: day ? sentenceTitle(line, day.from, day.to) : ""
    };
  };
  for (const row of MESSY) {
    (row.miss ? it.fails : it)(`${row.line}${row.miss ? ` (still missed: ${row.miss})` : ""}`, () => {
      const got = read(row.line);
      expect({ kind: got.kind, date: got.date, time: got.time, names: got.names, ...(row.title != null ? { title: got.title } : {}) })
        .toEqual({ kind: row.kind, date: row.date ?? null, time: row.time ?? null, names: row.names ?? [], ...(row.title != null ? { title: row.title } : {}) });
    });
  }
});

describe("a day on a line", () => {
  // What the day on the last line would make: "task" or "event", or null
  // when it isn't offered.
  const makes = (lines: string[], list = false) => {
    let at = 0;
    const blocks = lines.map((text, i) => { const b = { from: at, text, ...(list && i > 0 ? { level: 0 } : {}) }; at += text.length + 1; return b; });
    const block = blocks.at(-1)!;
    const day = tracked().update({ blocks, caret: at - 1, changed: false }).visible.find((s) => s.kind === "date" && s.from >= block.from);
    if (!day) return null;
    return taskAt(blocks, noteStructure(blocks).at(-1), block, day.from, day.to, false) >= TASK_AT ? "task" : "event";
  };

  it("is a task's due date when the sentence reads as a to-do, and an event otherwise", () => {
    expect(makes(["call the landlord on friday. "])).toBe("task");
    expect(makes(["I need to renew the lease on friday. "])).toBe("task");
    expect(makes(["The landlord comes on friday. "])).toBe("event");
    expect(makes(["Dentist on friday. "])).toBe("event");
    // A plan on a day without words of an errand is a task, less sure.
    expect(makes(["before the move i need to:", "landlord on friday. "], true)).toBe("task");
    // Something done or asked about is not a plan.
    expect(makes(["Called the landlord on friday. "])).toBeNull();
    expect(makes(["Can we call the landlord on friday? "])).toBeNull();
    expect(makes(["before the move i need to:", "pay the landlord on friday. "], true)).toBe("task");
  });
});

describe("suggestions while typing in the rich editor", () => {
  it("run at most twice for a burst of 10 typed keys, on the text after the last one", () => {
    vi.useFakeTimers();
    try {
      const tracker = tracked();
      const update = vi.spyOn(tracker, "update");
      const hooks: SuggestHooks = { tracker, on: () => true, focused: () => true, composing: () => false, onResult: () => {}, onPick: () => {} };
      const doc = fromMarkdown("Met").doc;
      const view = new EditorView(document.createElement("div"), { state: EditorState.create({ doc, plugins: [richSuggestions(hooks)], selection: TextSelection.atEnd(doc) }) });
      update.mockClear();
      for (const key of " with Grac") {
        view.dispatch(view.state.tr.insertText(key));
        vi.advanceTimersByTime(40);
      }
      vi.advanceTimersByTime(600);
      expect(update.mock.calls.length).toBeLessThanOrEqual(2);
      expect(update.mock.calls.at(-1)![0]).toMatchObject({ changed: true, blocks: [{ text: "Met with Grac" }] });
      view.destroy();
    } finally {
      vi.useRealTimers();
    }
  });
});

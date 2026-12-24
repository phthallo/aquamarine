// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { noteTarget, type Found, type TextLookups } from "../src/point_text";
import { findWords, pointTargets, type Pointed } from "../src/point_context";

// Ctrl+J over a note's words (point_text.ts): what each kind of words is
// taken for, read with the app's own date parser.

const TODAY = "2026-12-20";
const PEOPLE: Found[] = [
  { ref: "record:people/people/p-theo", label: "Theo Lindqvist", kind: "People" },
  { ref: "record:people/people/p-mira", label: "Mira Okafor", kind: "People" }
];
const PAGES = [
  { id: "n-brief", title: "Driftwood Hack brief" },
  { id: "n-drift", title: "Driftwood" },
  { id: "n-self", title: "Call with Theo" },
  { id: "n-a", title: "Hi" }
];

function lookups(people = PEOPLE, order: TextLookups["order"] = null): TextLookups {
  return {
    today: TODAY,
    order,
    pages: () => PAGES,
    page: "n-self",
    record: async (extension, id) => (extension === "people" ? { ref: `record:people/people/${id}`, label: people.find((p) => p.ref.endsWith(`/${id}`))?.label ?? "", kind: "People" } : null),
    people: async (word) => people.filter((p) => p.label.toLowerCase().includes(word.toLowerCase()))
  };
}

function note(html: string) {
  document.body.innerHTML = `<main class="content"><div class="rich prose" contenteditable="true">${html}</div></main>`;
  return document.querySelector(".prose")!;
}

// The spot `word` starts at plus `into` characters, in the first text node
// holding it.
function spotAt(word: string, into = 0) {
  const walk = document.createTreeWalker(document.querySelector(".prose")!, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const i = n.nodeValue!.indexOf(word);
    if (i >= 0) return { node: n, offset: i + into };
  }
  throw new Error(`no ${word}`);
}

const at = (word: string, into = 0, look = lookups(), sentence = true) => noteTarget({ spot: spotAt(word, into), sentence }, "page/n-self", look);
const words = (p: Pointed | null) => (p?.words ? findWords(p.words)?.range.toString() : null);
const summary = (p: Pointed | null) => p && { kind: p.kind, label: p.label, words: words(p), context: p.context };

afterEach(() => { document.body.innerHTML = ""; });

describe("Ctrl+J over a note's words", () => {
  it.each([
    ["Wed 16 Dec, 15:00", "16", "2026-12-16", "15:00"],
    ["wed 16 december at 3pm", "dec", "2026-12-16", "15:00"],
    ["15 dec", "dec", "2026-12-15", null],
    ["Dec 15", "Dec", "2026-12-15", null],
    ["tomorrow", "tom", "2026-12-21", null],
    ["next friday", "fri", "2026-12-25", null],
    ["2027-01-04", "01", "2027-01-04", null]
  ])("reads %s as the day it names, the nearest one when no year is written", async (phrase, inside, date, time) => {
    note(`<p>call ${phrase} about the posters</p>`);
    const p = await at(phrase, phrase.indexOf(inside));
    expect(p?.kind).toBe("Day");
    expect(words(p)).toBe(phrase);
    expect(p?.context.days).toEqual([date]);
    expect(p?.context.selection).toBe(`The day ${date} (${new Date(`${date}T12:00:00`).toLocaleDateString("en", { weekday: "long" })})${time ? ` at ${time}` : ""}`);
    expect(p?.noteText).toBe(true);
  });

  it("reads 4/5 in the order the member writes dates", async () => {
    note("<p>due 4/5 at noon</p>");
    expect((await at("4/5", 0, lookups(PEOPLE, "dmy")))?.context.days).toEqual(["2027-05-04"]);
    expect((await at("4/5", 0, lookups(PEOPLE, "mdy")))?.context.days).toEqual(["2027-04-05"]);
  });

  it("reads a person chip, a note link, a core record link and linked date words as what they link to", async () => {
    note(`<p><strong>Wed 16 Dec, 15:00</strong> · video call with <a class="ref" data-ref="people/p-theo" data-label="@Theo Lindqvist" contenteditable="false">@Theo Lindqvist</a> from Harbour Print Co. Back to <span class="wikilink" data-wiki="Driftwood Hack brief">Driftwood Hack brief</span>. <a class="ref" data-ref="aquamarine/task-t9">Order posters</a> on <span class="wikilink date-words" data-day="2026-12-18">Friday</span></p>`);
    const chip = (selector: string) => noteTarget({ el: document.querySelector(selector), sentence: true }, "page/n-self", lookups());
    expect(summary(await chip("a.ref"))).toEqual({ kind: "People", label: "Theo Lindqvist", words: "@Theo Lindqvist", context: { screen: "page", page_id: "n-self", records: ["people/people/p-theo"], labels: { "people/people/p-theo": "Theo Lindqvist" } } });
    expect(summary(await chip(".wikilink"))).toEqual({ kind: "Note", label: "Driftwood Hack brief", words: "Driftwood Hack brief", context: { screen: "page", page_id: "n-self", page_ids: ["n-brief"] } });
    expect(summary(await chip("[data-ref^=aquamarine]"))).toMatchObject({ kind: "Task", label: "Order posters", context: { task_ids: ["t9"] } });
    expect(summary(await chip(".date-words"))).toMatchObject({ kind: "Day", words: "Friday", context: { days: ["2026-12-18"] } });
  });

  it("reads a tag", async () => {
    note("<p>Back to it. #meeting #driftwood/print</p>");
    expect(summary(await at("#meeting", 3))).toMatchObject({ kind: "Tag", label: "#meeting", words: "#meeting", context: { selection: "The tag #meeting" } });
    expect(summary(await at("#driftwood", 12))).toMatchObject({ label: "#driftwood/print" });
  });

  it.each([
    ["Mira can check the driftwood hack brief before then.", "hack", "driftwood hack brief", "n-brief"],
    ["Mira can check the Driftwood notes.", "Drift", "Driftwood", "n-drift"],
    ["see DRIFTWOOD HACK BRIEF", "HACK", "DRIFTWOOD HACK BRIEF", "n-brief"]
  ])("reads a note's title written out, the longest one that fits: %s", async (line, inside, shown, id) => {
    note(`<p>${line}</p>`);
    const p = await at(inside);
    expect(summary(p)).toMatchObject({ kind: "Note", words: shown, context: { page_ids: [id] } });
  });

  it("leaves out the note's own title, a short title and a title inside a longer word", async () => {
    note("<p>Call with Theo. Hi there. Driftwoods and Driftwoodhack.</p>");
    expect((await at("with"))?.kind).not.toBe("Note");
    expect((await at("Hi"))?.kind).toBeUndefined();
    expect((await at("Driftwoods"))?.kind).toBeUndefined();
    expect((await at("Driftwoodhack", 3))?.kind).toBeUndefined();
  });

  it.each([
    ["Theo wants the posters by Friday.", "Theo", "Theo", "Theo Lindqvist"],
    ["Ask Theo Lindqvist about it.", "Lindqvist", "Theo Lindqvist", "Theo Lindqvist"],
    ["Theo's posters are late.", "Theo", "Theo", "Theo Lindqvist"]
  ])("reads a person's name written out: %s", async (line, word, shown, label) => {
    note(`<p>${line}</p>`);
    expect(summary(await at(word, 1))).toMatchObject({ kind: "People", label, words: shown, context: { records: ["people/people/p-theo"], labels: { "people/people/p-theo": label } } });
  });

  it("sends both records when two go by the name, and takes a lower-case word for no one", async () => {
    note("<p>Theo wants posters; theo will see.</p>");
    const two = lookups([...PEOPLE, { ref: "record:people/people/p-theo2", label: "Theo Park", kind: "People" }]);
    expect(summary(await at("Theo", 0, two))).toMatchObject({ label: "Theo (2 matches)", context: { records: ["people/people/p-theo", "people/people/p-theo2"] } });
    expect((await at("theo", 1, two, false))).toBeNull();
  });

  it("falls back to the sentence, or to nothing when asked for words only", async () => {
    note("<p>Back to it. The print run is two hundred copies on recycled stock. Then lunch</p>");
    const p = await at("hundred", 2);
    expect(summary(p)).toEqual({ kind: undefined, label: "The print run is two hundred copies on recycled…", words: "The print run is two hundred copies on recycled stock.", context: { screen: "page", page_id: "n-self", selection: "The print run is two hundred copies on recycled stock." } });
    expect(p?.noteText).toBe(true);
    expect(await at("hundred", 2, lookups(), false)).toBeNull();
    expect(words(await at("lunch"))).toBe("Then lunch");
  });

  it("counts a caret just after the words as in them, and a pointer there as past them", async () => {
    note("<p>call 15 dec now</p>");
    const after = spotAt("15 dec", 6);
    expect((await noteTarget({ spot: after, caret: true, sentence: false }, "page/n-self", lookups()))?.kind).toBe("Day");
    expect(await noteTarget({ spot: after, sentence: false }, "page/n-self", lookups())).toBeNull();
  });

  it("finds the words again once the editor draws the block anew", async () => {
    const root = note("<p>one</p><p>call <span class=\"suggest\">15 dec</span> now</p>");
    const p = (await at("15 dec"))!;
    root.innerHTML = "<p>one</p><p>call 15 dec now</p>";
    const found = findWords(p.words!)!;
    expect(found.block).toBe(root.querySelectorAll("p")[1]);
    expect(found.range.toString()).toBe("15 dec");
  });

  it("is nothing outside a note's text", async () => {
    document.body.innerHTML = "<main class=\"content\"><p>15 dec</p></main>";
    const node = document.querySelector("p")!.firstChild!;
    expect(await noteTarget({ spot: { node, offset: 1 }, sentence: true }, "today", lookups())).toBeNull();
  });
});

describe("what Ctrl+J takes, pointer and caret", () => {
  const word = (label: string): Pointed => ({ context: { screen: "page" }, label, route: "page" });

  it("takes a note's words under the pointer before the focused record, and the focused record before the caret", async () => {
    document.body.innerHTML = `<main class="content"><button data-ref="task:t1" id="row">Row</button><div class="prose" contenteditable="true" id="ed"><p id="p">words</p></div><p id="away">x</p></main>`;
    const el = (id: string) => document.getElementById(id)!;
    const asked: string[] = [];
    const text = (at: Element, from: "pointer" | "caret", sentence: boolean) => {
      asked.push(`${at.id}:${from}:${sentence}`);
      return at.closest(".prose") ? Promise.resolve(word(from)) : null;
    };
    // Not typing: the pointer's words, with the sentence to fall back on.
    expect(await pointTargets({ picked: [], under: el("p"), focused: el("row"), route: "page", text })).toEqual([word("pointer")]);
    // Over no note, the focused record, at once.
    expect((pointTargets({ picked: [], under: el("away"), focused: el("row"), route: "page", text }) as Pointed[])[0]!.context).toMatchObject({ task_ids: ["t1"] });
    // Typing in the note: the pointer counts over its words only, without the sentence.
    asked.length = 0;
    expect(await pointTargets({ picked: [], under: el("p"), focused: el("ed"), route: "page", text })).toEqual([word("pointer")]);
    expect(asked).toEqual(["p:pointer:false"]);
    // Typing with the pointer elsewhere: the caret.
    asked.length = 0;
    expect(await pointTargets({ picked: [], under: el("row"), focused: el("ed"), route: "page", text })).toEqual([word("caret")]);
    expect(asked).toEqual(["ed:caret:false"]);
  });
});

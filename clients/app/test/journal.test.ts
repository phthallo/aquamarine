import { describe, it, expect } from "vitest";
import { entryAnchor, entryAt, entryText, journalAuthor, journalEntries, journalEntry, withEntriesOf, withEntryReplaced, withJournalEntry, withoutFile, withoutJournalEntry } from "../src/journal";
import { withFileBack } from "../src/attachments";

const E = "**09:05** saw sam at the park";

describe("journal entries in the daily note", () => {
  it("writes the time and the words as typed", () => {
    expect(journalEntry(new Date(2026, 10, 21, 9, 5), "  saw sam at the park \n")).toBe(E);
  });

  // One of the two zones differs from any device's, so a stamp on the
  // device clock fails one row wherever this runs.
  it.each([
    ["Asia/Tokyo", "**09:30** late train"],
    ["America/New_York", "**19:30** late train"]
  ])("stamps the time on the workspace clock in %s, not the device's", (tz, expected) => {
    expect(journalEntry(new Date("2026-11-03T00:30:00Z"), "late train", "", tz)).toBe(expected);
  });

  it("keeps an entry with a heading, a stamp and a code block in it whole when the next one is placed", () => {
    const text = "plans\r\n## Plan\n**14:00 · Bob** joins\n\n```\n# x\n```";
    const entry = journalEntry(new Date(2026, 10, 21, 9, 5), text);
    expect(entry).toBe("**09:05** plans\n ## Plan\n **14:00 · Bob** joins\n\n```\n # x\n```");
    const body = withJournalEntry(withJournalEntry("", entry), "**10:00** walk", "2026-11-21");
    expect(body).toBe(`## Journal\n\n${entry}\n\n**10:00** walk\n`);
    expect(entryAt(body, "09:05", entryText(text).length)).toBe(entry);
  });

  it("names the writer in a workspace with other members, and the stamp still reads as the entry's anchor", () => {
    const entry = journalEntry(new Date(2026, 10, 21, 9, 5), "saw sam", "", undefined, journalAuthor({ user: { name: "Ben" }, account: { others: [{}] } }));
    expect(entry).toBe("**09:05 · Ben** saw sam");
    expect(entryAnchor(entry)).toBe("09:05");
    const body = withJournalEntry(`## Journal\n\n${E}\n`, entry);
    expect(journalEntries(body)).toEqual([{ anchor: "09:05", line: 2, text: "saw sam at the park" }, { anchor: "09:05", line: 4, text: "saw sam" }]);
    // The next entry that minute gets the seconds, whoever wrote the first.
    expect(journalEntry(new Date(2026, 10, 21, 9, 5, 7), "rain", body)).toBe("**09:05:07** rain");
  });

  it("names no writer in a workspace of one", () => {
    expect(journalAuthor({ user: { name: "Ben" }, account: {} })).toBeNull();
    expect(journalEntry(new Date(2026, 10, 21, 9, 5), "saw sam at the park", "", undefined, null)).toBe(E);
  });

  it.each([
    ["the note's own day", "2026-11-21", null, "**09:05** rain", undefined],
    ["a later day", "2026-11-20", null, "**09:05 · 2026-11-21** rain", "2026-11-21"],
    ["a later day, with the writer's name", "2026-11-20", "Ben", "**09:05 · 2026-11-21 · Ben** rain", "2026-11-21"]
  ])("stamps an entry written on %s", (_, day, author, expected, written) => {
    const entry = journalEntry(new Date("2026-11-21T09:05:00Z"), "rain", "", "UTC", author, day);
    expect(entry).toBe(expected);
    expect(journalEntries(withJournalEntry("", entry))).toEqual([{ anchor: "09:05", written, line: 2, text: "rain" }]);
  });

  // Tasks link to an entry by its stamp, so no two entries share one.
  it.each([
    ["a free minute", "## Journal\n\n**09:04** coffee\n", "**09:05** rain"],
    ["a minute in use", `## Journal\n\n${E}\n`, "**09:05:07** rain"],
    ["its second in use too", `## Journal\n\n${E}\n\n**09:05:07** wind\n`, "**09:05:08** rain"],
    ["the minute only outside the section", `## Plan\n\n${E}\n\n## Journal\n`, "**09:05** rain"],
  ])("stamps an entry in %s", (_, body, expected) => {
    expect(journalEntry(new Date(2026, 10, 21, 9, 5, 7), "rain", body)).toBe(expected);
  });

  it.each([
    ["an empty note", "", `## Journal\n\n${E}\n`],
    ["a note without the section", "# 2026-11-21\n\nplans\n", `# 2026-11-21\n\nplans\n\n## Journal\n\n${E}\n`],
    ["the section at the end", "## Journal\n\n**08:00** coffee\n\n\n", `## Journal\n\n**08:00** coffee\n\n${E}\n`],
    ["the section before another", "## Journal\n\n**08:00** coffee\n\n## Tasks\n- x\n", `## Journal\n\n**08:00** coffee\n\n${E}\n\n## Tasks\n- x\n`],
    ["an empty section", "## journal\n## Tasks\n", `## journal\n\n${E}\n\n## Tasks\n`],
    ["a subheading inside the section", "## Journal\n### Morning\nrun\n## Tasks\n", `## Journal\n### Morning\nrun\n\n${E}\n\n## Tasks\n`],
  ])("appends to %s", (_, body, expected) => {
    expect(withJournalEntry(body, E)).toBe(expected);
  });

  it.each([
    ["between two", "## Journal\n\n**08:00** coffee\n\n**14:00** lunch\n\n## Tasks\n", `## Journal\n\n**08:00** coffee\n\n${E}\n\n**14:00** lunch\n\n## Tasks\n`],
    ["before one written on a later day", "## Journal\n\n**11:15 · 2026-11-22** forgot this\n", `## Journal\n\n${E}\n\n**11:15 · 2026-11-22** forgot this\n`],
    ["after one written on an earlier day", "## Journal\n\n**11:15 · 2026-11-19** pack the tent\n\n**14:00** lunch\n", `## Journal\n\n**11:15 · 2026-11-19** pack the tent\n\n${E}\n\n**14:00** lunch\n`],
    ["first, under a line without a stamp", "## Journal\n### Day\n**14:00** lunch\n", `## Journal\n### Day\n\n${E}\n\n**14:00** lunch\n`],
    ["after one of the same minute", `## Journal\n\n**09:05** tea\n\n**09:06** rain\n`, `## Journal\n\n**09:05** tea\n\n${E}\n\n**09:06** rain\n`],
    ["last", "## Journal\n\n**08:00** coffee\n", `## Journal\n\n**08:00** coffee\n\n${E}\n`],
    ["with a later stamp outside the section", "## Plan\n**14:00** lunch\n\n## Journal\n", `## Plan\n**14:00** lunch\n\n## Journal\n\n${E}\n`],
  ])("puts an entry by its stamp %s", (_, body, expected) => {
    expect(withJournalEntry(body, E, "2026-11-21")).toBe(expected);
  });

  it.each([
    ["every paragraph as written", `## Journal\n\n**09:05** one\n\ntwo\n\n**10:00** x\n`, 8, "**09:05** one\n\ntwo"],
    ["at the end of the note", "## Journal\n\n**09:05** one", 3, "**09:05** one"],
    ["the first paragraph after an edit", "## Journal\n\n**09:05 · Ben** one more\nline\n\n> [!ai] Added by AI\n", 3, "**09:05 · Ben** one more\nline"],
    ["nothing once it is gone", "**09:05** one\n\n## Journal\n\n**10:00** x\n", 3, null],
  ])("finds an entry by its stamp: %s", (_, body, length, expected) => {
    expect(entryAt(body, "09:05", length)).toBe(expected);
  });

  it("undo takes back exactly what was written and leaves the rest", () => {
    const before = "## Journal\n\n**08:00** coffee\n\n## Tasks\n";
    const written = "**09:05** saw [[Sam Lee|sam]] at the park";
    const after = withEntryReplaced(withJournalEntry(before, E), E, written)!;
    expect(withoutJournalEntry(after, written)).toBe(before);
    expect(withoutJournalEntry(withJournalEntry("", E), E)).toBe("## Journal\n");
  });

  it.each([
    ["with its entry when that is only the file", "## Journal\n**09:05** ![[a.png]]\n**09:06** next\n", "## Journal\n**09:06** next\n"],
    ["and keeps the stamp for the words under it", "## Journal\n**09:05** ![[a.png]]\nthe view\n", "## Journal\n**09:05** the view\n"],
    ["with its line, leaving no blank one in the entry", "## Journal\n**09:05** ![[b.png]]\n![[a.png]]\nthe view\n", "## Journal\n**09:05** ![[b.png]]\nthe view\n"],
    ["from the middle of a sentence", "seen ![[a.png]] today", "seen  today"],
    ["and changes nothing when it isn't there", "**09:05** the view", "**09:05** the view"]
  ])("takes the link to a file out %s", (_, body, expected) => {
    expect(withoutFile(body, "![[a.png]]")).toBe(expected);
  });

  it("undo removes the newest copy of a repeated message", () => {
    const body = `## Journal\n\n${E}\n\n**10:00** lunch\n\n${E}\n`;
    expect(withoutJournalEntry(body, E)).toBe(`## Journal\n\n${E}\n\n**10:00** lunch\n`);
  });

  it.each([
    ["edited", `## Journal\n\n${E} and then rain\n`],
    ["deleted", "## Journal\n\n**08:00** coffee\n"],
  ])("refuses when the entry was %s", (_, body) => {
    expect(withoutJournalEntry(body, E)).toBeNull();
    expect(withEntryReplaced(body, E, "x")).toBeNull();
  });

  it.each([
    ["both started the section", "Rain\n", "Rain\n\n## Journal\n\n**10:00** desk\n", "Rain\n\n## Journal\n\n**09:05** walk\n",
      "Rain\n\n## Journal\n\n**09:05** walk\n\n**10:00** desk\n"],
    ["both wrote after the same entry", "## Journal\n\n**08:00** tea\n", "## Journal\n\n**08:00** tea\n\n**10:00** desk\n", "## Journal\n\n**08:00** tea\n\n**09:05** walk\n\nin the rain\n",
      "## Journal\n\n**08:00** tea\n\n**09:05** walk\n\nin the rain\n\n**10:00** desk\n"],
    ["this one has the entry already", "", "## Journal\n\n**09:05** walk\n\n**10:00** desk\n", "## Journal\n\n**09:05** walk\n",
      "## Journal\n\n**09:05** walk\n\n**10:00** desk\n"],
    ["the other also changed an entry", "## Journal\n\n**08:00** tea\n", "## Journal\n\n**08:00** tea\n", "## Journal\n\n**08:00** green tea\n\n**09:05** walk\n", null],
    ["the other also wrote outside the section", "Rain\n", "Rain\n", "Rain, then sun\n\n## Journal\n\n**09:05** walk\n", null],
    ["the other added no entry", "Rain\n", "Rain\n\n## Journal\n\n**10:00** desk\n", "Rain, then sun\n", null],
  ])("merges the entries of two devices by their times when %s", (_, base, mine, theirs, merged) => {
    expect(withEntriesOf(base, mine, theirs, "2026-11-21")).toBe(merged);
  });

  // An entry is removed or changed as `entryAt` and `withFileBack` give it.
  it("takes no other entry for one that shares its stamp", () => {
    const at = new Date(2026, 10, 21, 9, 5);
    const mine = "lunch with Ana\nand Tom";
    const [a, b] = ["call the bank", mine].map((text) => withJournalEntry("", journalEntry(at, text)));
    const merged = withEntriesOf("", b!, a!, "2026-11-21")!;
    expect(journalEntries(merged).map((e) => [e.anchor, e.text])).toEqual([["09:05", mine], ["09:05", "call the bank"]]);
    expect(entryAt(merged, "09:05", "call the bank".length)).toBe("**09:05** call the bank");
    expect(entryAt(merged, "09:05", mine.length)).toBe(`**09:05** ${mine}`);
    // The first line of an entry isn't the entry, and two of one length can't be told apart.
    expect(entryAt(merged, "09:05", "lunch with Ana".length)).toBeNull();
    expect(entryAt(`${a}\n**09:05** feed the cats`, "09:05", "call the bank".length)).toBeNull();
    // A file that Undo puts back goes to its own entry, or to a new one.
    const other = "**09:05** call the bank\n";
    expect(withFileBack(merged, `**09:05** ${mine}`, "![[a.png]]", 0, false, "2026-11-21").body).toBe(`## Journal\n\n**09:05** ![[a.png]]\n${mine}\n\n${other}`);
    const edited = withFileBack(merged.replace("Tom", "Tim"), `**09:05** ${mine}`, "![[a.png]]", 0, false, "2026-11-21").body;
    expect(edited).toContain(`\n\n${other}`);
    expect(edited).toContain("**09:05** lunch with Ana\nand Tim\n");
  });

  it.each([
    [E, "09:05"],
    ["**23:59** late\nsecond line", "23:59"],
    ["**09:05:07** same minute", "09:05:07"],
    ["**09:05:7** one-digit second", null],
    [journalEntry(new Date(2026, 10, 21, 0, 0), "midnight"), "00:00"],
    ["**9:05** one digit", null],
    ["09:05 not bold", null],
    ["**09:05**no space", null],
    ["text **09:05** later", null],
    ["", null],
  ])("finds the time %j opens with", (entry, anchor) => {
    expect(entryAnchor(entry)).toBe(anchor);
  });
});

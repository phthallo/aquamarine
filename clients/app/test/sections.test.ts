import { describe, it, expect } from "vitest";
import { applyEdits, headings, type SectionEdit } from "../src/extensions/sections";

const edit = (heading: string, mode: SectionEdit["mode"], text: string): SectionEdit => ({ heading, mode, text });

describe("Personal page section edits", () => {
  it.each<[string, string, SectionEdit[], string]>([
    ["append adds to the end of the named section only", "## Sleep\nLate nights.\n\n## Work\nThesis.", [edit("Sleep", "append", "Naps now.")], "## Sleep\n\nLate nights.\n\nNaps now.\n\n## Work\nThesis.\n"],
    ["replace swaps the text and keeps the heading", "## Sleep\nLate nights.\n\n## Work\nThesis.", [edit("work", "replace", "Done.")], "## Sleep\nLate nights.\n\n## Work\n\nDone.\n"],
    ["a heading the page lacks becomes a section at the end", "## Sleep\nLate.", [edit("Running", "append", "5k.")], "## Sleep\nLate.\n\n## Running\n\n5k.\n"],
    ["an empty heading is the text before the first heading", "Intro.\n\n## Sleep\nLate.", [edit("", "replace", "New intro.")], "New intro.\n\n## Sleep\nLate.\n"],
    ["a new page is built from its edits", "", [edit("", "append", "About you."), edit("Now", "append", "Running.")], "About you.\n\n## Now\n\nRunning.\n"],
    ["## inside fenced code and ### are text", "## Code\n```\n## not\n```\n### Sub\nx", [edit("Code", "append", "y")], "## Code\n\n```\n## not\n```\n### Sub\nx\n\ny\n"],
    ["a heading given with ## and other spacing still matches", "## Sleep  Notes\nLate.", [edit("## sleep notes", "append", "Early.")], "## Sleep  Notes\n\nLate.\n\nEarly.\n"],
    ["a blank edit changes nothing", "## Sleep\nLate.", [edit("Sleep", "replace", "  ")], "## Sleep\nLate.\n"]
  ])("%s", (_, body, edits, want) => {
    expect(applyEdits(body, edits)).toBe(want);
  });

  it("lists level-two headings outside code", () => {
    expect(headings("Intro\n## A\n```\n## B\n```\n### C\n## D ##")).toEqual(["A", "D"]);
  });
});

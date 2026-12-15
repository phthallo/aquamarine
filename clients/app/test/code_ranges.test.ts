import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { codeRanges, noteWikilinks } from "../src/markdown";

// Every string in the test files with backticks, fences, indents or line
// breaks, with the code ranges marked gives it. A marked upgrade that reads
// one of them differently fails here.
const corpus = JSON.parse(readFileSync(resolve(__dirname, "fixtures/code-ranges.json"), "utf8")) as [string, [number, number][]][];

describe("codeRanges", () => {
  it("reads the corpus as it did", () => {
    const changed = corpus.filter(([text, ranges]) => JSON.stringify(codeRanges(text)) !== JSON.stringify(ranges));
    expect(changed.map(([text]) => text)).toEqual([]);
  });

  it.each([
    ["a span in a quote over two lines", "> a `multi\n> line` span", [[4, 18]]],
    ["a fence in a list item", "- item\n  ```\n  [[Plan]]\n  ```\n", [[9, 29]]],
    ["a span with an escaped pipe in a table cell", "| a | `b\\|c` |\n|---|---|\n", [[6, 12]]],
    ["an indented block, from after its indent", "    [[Plan]]\n", [[4, 12]]]
  ])("finds %s", (_name, text, ranges) => {
    expect(codeRanges(text)).toEqual(ranges);
  });

  // Mixes where marked and CommonMark's reference reading part ways. These
  // follow marked, which renders the note; the source editor highlights
  // with lezer, so a link there may look like one and not count as one.
  it.each([
    ["a tab after a list marker starts code", "- \t`a`> [[x]]`a`", [[3, 16]], []],
    ["a span after an escaped fence is code", "%% c %%```\n1. `a``a`**s**[[x]]\\```b`c``**s**x\n    y\n", [[14, 20], [32, 39]], ["x"]],
    ["an indented line after a table and a paragraph is code", "- [[x]]\n\n| `p\\|q` | r |\n|---|---|\n`openx\n    y\n", [[11, 17], [45, 46]], ["x"]],
    ["a tab after a quote marker starts code", "> \t- <b>~~~\nx\n    y\n\n[[x]]", [[3, 11]], ["x"]]
  ])("%s", (_name, text, ranges, links) => {
    expect(codeRanges(text)).toEqual(ranges);
    expect(noteWikilinks(text).map((l) => l.title)).toEqual(links);
  });
});

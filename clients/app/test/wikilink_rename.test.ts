import { describe, it, expect } from "vitest";
import { renameLinks } from "../src/wikilink_rename";

// Partly ported from aquamarine-core's tests/markdown.rs
// (rename_rewrites_links_by_title).
describe("renameLinks", () => {
  it("rewrites links by title, keeping heading, alias and embed, outside code and comments", () => {
    const source = "[[Old]] [[old#Part|alias]] ![[ OLD ]] [[Older]] `[[Old]]` %%[[Old]]%%";
    expect(renameLinks(source, "old", "New name"))
      .toBe("[[New name]] [[New name#Part|alias]] ![[ New name ]] [[Older]] `[[Old]]` %%[[Old]]%%");
    expect(renameLinks("[[Other]]", "Old", "New")).toBeNull();
  });

  it("leaves code spans, fenced and indented blocks, and comments alone", () => {
    expect(renameLinks("[[Plan]] and `[[Plan]]`\n\n```\n[[Plan]]\n```\n", "Plan", " Roadmap "))
      .toBe("[[Roadmap]] and `[[Plan]]`\n\n```\n[[Plan]]\n```\n");
    expect(renameLinks("> ```\n> [[Plan]]\n> ```\n\n    [[Plan]]\n\n<!-- [[Plan]] -->\n%% open [[Plan]]", "Plan", "Roadmap")).toBeNull();
  });

  it("rewrites links in frontmatter, where %% opens no comment", () => {
    expect(renameLinks("---\nup: \"[[Plan]]\" %%\n---\n[[Plan]]", "Plan", "Roadmap"))
      .toBe("---\nup: \"[[Roadmap]]\" %%\n---\n[[Roadmap]]");
  });

  it("does not take a link that runs into code, but takes one holding code", () => {
    expect(renameLinks("[[Plan|`a]]` [[Plan|`b`]]", "Plan", "Roadmap")).toBe("[[Plan|`a]]` [[Roadmap|`b`]]");
  });

  it("leaves wikilinks alone when the title cannot be written in one", () => {
    for (const bad of ["", "  ", "a]b", "a|b", "a#b"]) expect(renameLinks("[[Old]]", "Old", bad), bad).toBeNull();
    expect(renameLinks("[[Old]] [x](Old.md)", "Old", "a|b")).toBe("[[Old]] [x](a%7Cb.md)");
  });

  it("points Markdown links at the new file, keeping their words and folders", () => {
    // [source, old title, new title, rewritten]
    const cases: [string, string, string, string | null][] = [
      ["[the trip](Trip.md)", "Trip", "Japan 2026", "[the trip](Japan%202026.md)"],
      ["[Trip plan](Projects/Japan/Trip%20plan.md#Day%201)", "trip plan", "Itinerary", "[Trip plan](Projects/Japan/Itinerary.md#Day%201)"],
      ["![embed](<Trip plan.md> \"t\")", "Trip plan", "Plan B", "![embed](<Plan%20B.md> \"t\")"],
      ["| [a\\|b](Trip.md) | x |", "Trip", "Holiday", "| [a\\|b](Holiday.md) | x |"],
      ["[q](Q4-%20plan.md)", "Q4: plan", "Q1: plan", "[q](Q1-%20plan.md)"],
      ["[r](Report%20(2).md)", "Report (2)", "Report (3)", "[r](Report%20%283%29.md)"],
      ["`[a](Trip.md)` %%[b](Trip.md)%%", "Trip", "Holiday", null],
      ["[a](Trips.md) [b](https://x.org/Trip.md)", "Trip", "Holiday", null],
      ["[[Trip]] and [a](Trip.md)", "Trip", "Holiday", "[[Holiday]] and [a](Holiday.md)"]
    ];
    for (const [source, old, next, out] of cases) expect(renameLinks(source, old, next), source).toBe(out);
  });
});

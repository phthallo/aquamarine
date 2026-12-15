import { describe, it, expect } from "vitest";
import { renameCanvasLinks, renameLinks } from "../src/wikilink_rename";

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
    expect(renameLinks("[[Old]] [x](Old.md)", "Old", "a|b")).toBe("[[Old]] [x](a-b.md)");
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

describe("renameCanvasLinks", () => {
  const at = { x: 0, y: 0, width: 10, height: 10 };
  const canvas = (...nodes: object[]) => JSON.stringify({ nodes: nodes.map((n, i) => ({ id: `n${i}`, ...at, ...n })), edges: [] });

  it("points note cards at the renamed note's file in the same folder, and rewrites links in text cards", () => {
    const body = canvas(
      { type: "file", file: "Projects/Q4- plan.md", subpath: "#Goals" },
      { type: "file", file: "Q4- plan.png" },
      { type: "text", text: "See [[Q4: plan|the plan]] and [[Other]]" },
      { type: "link", url: "https://x.org/Q4-%20plan.md" }
    );
    const out = JSON.parse(renameCanvasLinks(body, "Q4: plan", "Q1: plan")!);
    expect(out.nodes.map((n: { file?: string; text?: string; url?: string; subpath?: string }) => n.file ?? n.text ?? n.url)).toEqual([
      "Projects/Q1- plan.md", "Q4- plan.png", "See [[Q1: plan|the plan]] and [[Other]]", "https://x.org/Q4-%20plan.md"
    ]);
    expect(out.nodes[0].subpath).toBe("#Goals");
  });

  it("goes by the note id a card carries before its path, and keeps the id", () => {
    const body = canvas(
      { type: "file", file: "Old place/Notes.md", x_aquamarine_page: "p9" },
      { type: "file", file: "Trip.md", x_aquamarine_page: "p2" },
      { type: "file", file: "Trip.md" }
    );
    const out = JSON.parse(renameCanvasLinks(body, "Trip", "Holiday", "p9")!);
    expect(out.nodes.map((n: { file: string; x_aquamarine_page?: string }) => [n.file, n.x_aquamarine_page])).toEqual([
      ["Old place/Holiday.md", "p9"], ["Trip.md", "p2"], ["Holiday.md", undefined]
    ]);
  });

  it("leaves a canvas that does not link the note, or is not a canvas, alone", () => {
    expect(renameCanvasLinks(canvas({ type: "text", text: "[[Other]]" }), "Trip", "Holiday")).toBeNull();
    expect(renameCanvasLinks("[[Trip]]", "Trip", "Holiday")).toBeNull();
  });
});

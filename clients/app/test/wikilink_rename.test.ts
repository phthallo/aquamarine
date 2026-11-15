import { describe, it, expect } from "vitest";
import { renameLinks } from "../src/wikilink_rename";

// Ported from aquamarine-core's tests (markdown.rs rename_rewrites_links_by_title,
// links.rs renaming_a_note_rewrites_links_to_it_outside_code).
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

  it("refuses a title that cannot be linked", () => {
    for (const bad of ["", "  ", "a]b", "a|b", "a#b"]) expect(() => renameLinks("[[Old]]", "Old", bad), bad).toThrow(RangeError);
  });
});

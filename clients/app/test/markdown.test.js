// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, properties, outline, withoutFrontmatter, linkTargets, wordCount } from "../src/markdown.js";

describe("markdown", () => {
  it("renders wikilinks with their target title, marking missing pages", () => {
    const html = render("See [[Other Page|that one]] and [[Gone]].", { exists: (t) => t === "Other Page" });
    expect(html).toContain('class="wikilink" data-wiki="Other Page">that one</a>');
    expect(html).toContain('class="wikilink missing" data-wiki="Gone">Gone</a>');
  });

  it("renders callouts, highlights and task lists", () => {
    const html = render("> [!warning] Mind the gap\n> Stay back\n\n==hot== text\n\n- [x] done\n- [ ] todo");
    expect(html).toContain('<div class="callout" data-callout="warning"><p class="callout-title">Mind the gap</p>');
    expect(html).toContain("Stay back");
    expect(html).toContain("<mark>hot</mark>");
    expect(html).toContain('<li class="todo"><input type="checkbox" disabled="" checked=""> done</li>');
    expect(html).toContain('<li class="todo"><input type="checkbox" disabled=""> todo</li>');
  });

  it("strips frontmatter and reads properties", () => {
    const src = "---\ntags: [a, b]\nstatus: draft\n---\n# Title\n";
    expect(properties(src)).toEqual({ tags: "a, b", status: "draft" });
    expect(withoutFrontmatter(src)).toBe("# Title\n");
    expect(render(src)).not.toContain("draft");
  });

  it("removes script content", () => {
    expect(render("<script>alert(1)</script><a href=\"javascript:alert(1)\">x</a>")).not.toMatch(/script|javascript:/);
  });

  it("counts words and link targets without the frontmatter", () => {
    const source = "---\ntags: [a, b]\n---\nSee [[Trip to Lisbon#Day 1|the trip]] and ![[Packing list]].";
    expect(wordCount(source)).toBe(6);
    expect([...linkTargets(source)]).toEqual(["trip to lisbon", "packing list"]);
  });

  it("lists headings outside code fences", () => {
    expect(outline("# A\n```\n# not\n```\n## B\n### C")).toEqual([
      { level: 1, text: "A" }, { level: 2, text: "B" }, { level: 3, text: "C" }
    ]);
  });
});

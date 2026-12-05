// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, properties, setProperties, outline, withoutFrontmatter, linkTargets, wordCount } from "../src/markdown";
import parity from "../../../crates/aquamarine-core/tests/markdown/parity_corpus.json";

describe("setProperties", () => {
  it("adds a frontmatter block to a bare body and removes it when every value is empty", () => {
    const set = setProperties("# Hi\n", { tags: ["a", "b"], category: "Work", date: "2026-11-20" });
    expect(set).toBe("---\ntags: [a, b]\ncategory: Work\ndate: 2026-11-20\n---\n# Hi\n");
    expect(properties(set)).toEqual({ tags: "a, b", category: "Work", date: "2026-11-20" });
    expect(setProperties(set, { tags: [], category: "", date: "" })).toBe("# Hi\n");
  });

  it("reads and replaces a block list, keeping other block lists whole", () => {
    const body = "---\ntags:\n  - travel\n  - food\naliases:\n  - Lisbon\nstatus: planned\n---\ntext";
    expect(properties(body)).toEqual({ tags: "travel, food", aliases: "Lisbon", status: "planned" });
    expect(setProperties(body, { tags: ["x"] })).toBe("---\naliases:\n  - Lisbon\nstatus: planned\ntags: [x]\n---\ntext");
  });

  it("keeps keys it was not given", () => {
    const body = "---\nstatus: planned\ntags: [x]\n---\ntext";
    expect(setProperties(body, { tags: ["y"] })).toBe("---\nstatus: planned\ntags: [y]\n---\ntext");
  });
});

describe("markdown", () => {
  it("renders wikilinks with their target title, marking missing pages", () => {
    const html = render("See [[Other Page|that one]] and [[Gone]].", { exists: (t) => t === "Other Page" });
    expect(html).toContain('class="wikilink" data-wiki="Other Page">that one</a>');
    expect(html).toContain('class="wikilink missing" data-wiki="Gone">Gone</a>');
  });

  it("labels a link written as its own address with the file or page name", () => {
    const pdf = "https://www.handbook.unsw.edu.au/files/Computer%20Science%20-%20T1%202026%20Start.pdf";
    const html = render(`[%20Computer%20Science%20-%20T1%202026%20Start.pdf](${pdf}), ${pdf.replace("files", "x")} and [the handbook](https://unsw.edu.au/h)`);
    expect(html).toContain(`title="${pdf}">Computer Science - T1 2026 Start (PDF)</a>`);
    expect(html).toContain(">Computer Science - T1 2026 Start (PDF)</a> and");
    expect(html).toContain('<a href="https://unsw.edu.au/h">the handbook</a>');
    expect(render("<https://unsw.edu.au/study/handbook>")).toContain(">unsw.edu.au/handbook</a>");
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

  it("removes script, style and form content", () => {
    const html = render("<script>alert(1)</script><a href=\"javascript:alert(1)\">x</a><style>body{display:none}</style><form action=\"https://evil.test\"><input name=p></form>");
    expect(html).not.toMatch(/script|javascript:|<style|<form|evil/);
  });

  it("links remote images in notes, drops them from model output and keeps them on published pages", () => {
    const src = "![chart](https://tracker.test/p.png?d=secret) ![local](data:image/png;base64,AA==)";
    const note = render(src);
    expect(note).not.toContain("<img src=\"https://");
    expect(note).toContain("<a href=\"https://tracker.test/p.png?d=secret\" class=\"remote-image\">Image: chart</a>");
    expect(note).toContain("data:image/png");
    expect(render(src, { remoteImages: "drop" })).not.toContain("tracker.test");
    expect(render(src, { remoteImages: "keep" })).toContain("<img src=\"https://tracker.test/");
  });

  it("removes HTML that loads from another server or restyles the page", () => {
    for (const html of [
      '<img src="data:image/png;base64,AA==" srcset="https://tracker.test/a.png 2x">',
      '<video poster="https://tracker.test/a.png"></video>',
      '<audio src="https://tracker.test/a.mp3"></audio>',
      '<picture><source srcset="https://tracker.test/a.png"><img src="data:image/png;base64,AA=="></picture>',
      '<input type="image" src="https://tracker.test/a.png">',
      '<table background="https://tracker.test/a.png"><tr><td>x</td></tr></table>',
      '<p style="background:url(https://tracker.test/a.png);position:fixed;inset:0">x</p>',
      '<img src="/\\tracker.test/a.png">',
      '<svg><image href="https://tracker.test/a.png"/></svg>'
    ]) {
      const out = render(html, { remoteImages: "drop" });
      expect(out, html).not.toContain("tracker.test");
      expect(out, html).not.toContain("style=");
    }
    expect(render("- [x] done")).toContain('<input type="checkbox" disabled="" checked="">');
  });

  it("counts words and link targets without the frontmatter", () => {
    const source = "---\ntags: [a, b]\n---\nSee [[Trip to Lisbon#Day 1|the trip]] and ![[Packing list]].";
    expect(wordCount(source)).toBe(4);
    // Embedded files and images are not words; a link counts by its label.
    for (const [text, words] of [
      ["![[Pasted image 20261205143629.png]]", 0],
      ["Trip ![[Pasted image 20261205143629.png]] photo", 2],
      ["Before ![[photo.png|300]], after.", 2],
      ["![a sunny beach](https://example.com/beach.png) Lisbon", 1],
      ["![](pics/a b.png)", 0],
      ["[[Trip to Lisbon]] [[Trip|the trip]]", 5],
      ["[a web link](https://example.com)", 3]
    ]) expect(wordCount(text), text).toBe(words);
    expect([...linkTargets(source)]).toEqual(["trip to lisbon", "packing list"]);
    expect([...linkTargets("`[[In code]]` %%[[Hidden]]%% [[Shown]]")]).toEqual(["shown"]);
  });

  // Shared with aquamarine-core's tests/markdown.rs, which renders the same
  // cases for published pages.
  it("renders the parity fixture as the published renderer does", () => {
    const normalize = (html) => html.split(/\s+/).filter(Boolean).join(" ").replaceAll(" />", ">").replaceAll("> ", ">").replaceAll(" <", "<").replaceAll('=""', "");
    for (const c of parity) {
      const html = normalize(render(c.source));
      for (const part of c.has) expect(html, c.name).toContain(normalize(part));
      for (const part of c.lacks) expect(html, c.name).not.toContain(normalize(part));
    }
  });

  it("lists headings outside code fences", () => {
    expect(outline("# A\n```\n# not\n```\n## B\n### C")).toEqual([
      { level: 1, text: "A" }, { level: 2, text: "B" }, { level: 3, text: "C" }
    ]);
  });
});

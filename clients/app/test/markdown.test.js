// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { properties, setProperties, outline, withoutFrontmatter, linkTargets, wordCount, plainText } from "../src/markdown";
import { render } from "../src/markdown_render";
import { wasmReady } from "../src/wasm";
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

describe("plainText", () => {
  it.each([
    ["### A *quiet* heading", "A quiet heading"],
    ["- [x] **Call** the `plumber`", "Call the plumber"],
    ["> 1. See [[Plan#Budget|the plan]] and [[Tiles]]", "See the plan and Tiles"],
    ["[Check prod deploy](aquamarine:aquamarine/task-t1)", "Check prod deploy"],
    ["![[photo.png]] ![map](map.png) ~~old~~ ==new==", "old new"],
    ["snake_case_name and 2 * 3 * 4", "snake_case_name and 2 * 3 * 4"],
    ["\\*not emphasis\\*", "*not emphasis*"],
    ["Reply if x \\< 5 or Q\\&amp;A", "Reply if x < 5 or Q&amp;A"],
    ["Run \\`npm test\\` in `C:\\` or `__tests__`", "Run `npm test` in C:\\ or __tests__"],
    ["**[Fix \\_\\_init\\_\\_.py](aquamarine:aquamarine/task-t1)** _\\_now_", "Fix __init__.py _now"],
    ["<div align=\"center\">", ""],
    ["</div>", ""]
  ])("reads %j as %j", (line, want) => {
    expect(plainText(line)).toBe(want);
  });
});

describe("markdown", () => {
  it("colours fenced code with the classes published pages use, and leaves an unknown language plain", async () => {
    await wasmReady;
    expect(render("```rust\nfn main() {} // [[x]]\n```\n\n```\nfn\n```")).toBe(
      '<pre><code class="language-rust"><span class="tok-keyword">fn</span> main() {} <span class="tok-comment">// [[x]]</span>\n</code></pre>\n<pre><code>fn\n</code></pre>\n'
    );
  });

  it("renders wikilinks with their target title, marking missing pages", () => {
    const html = render("See [[Other Page|that one]] and [[Gone]].", { exists: (t) => t === "Other Page" });
    expect(html).toContain('class="wikilink" data-wiki="Other Page">that one</a>');
    expect(html).toContain('class="wikilink missing" data-wiki="Gone">Gone</a>');
  });

  describe("links to notes", () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 14, 12)); });
    afterEach(() => vi.useRealTimers());

    it.each([
      ["bare, as a date", "Moved in [[2026-11-21]] at last.", 'Moved in <a href="#" class="wikilink" data-wiki="2026-11-21">21 Nov</a> at last.'],
      ["bare, from another year", "Moved in [[2025-11-21]].", 'Moved in <a href="#" class="wikilink" data-wiki="2025-11-21">21 Nov 2025</a>.'],
      ["at the end of a sentence", "Still full of boxes [[2026-12-08]].", 'Still full of boxes <a href="#" class="wikilink" data-wiki="2026-12-08">8 Dec</a>.'],
      ["aliased", "On [[2026-11-21|the day we moved]].", 'On <a href="#" class="wikilink" data-wiki="2026-11-21">the day we moved</a>.'],
      ["after the same day in words", "A hostel on 21 November [[2026-11-21]] and", 'A hostel on <a href="#" class="wikilink" data-wiki="2026-11-21">21 November</a> and'],
      ["after the same day, month first, with its year", "On Nov 21st, 2026 [[2026-11-21]].", 'On <a href="#" class="wikilink" data-wiki="2026-11-21">Nov 21st, 2026</a>.'],
      ["after a different day in words", "From 20 November [[2026-11-21]] on.", 'From 20 November <a href="#" class="wikilink" data-wiki="2026-11-21">21 Nov</a> on.'],
      ["after the same day of another year", "On 21 November 2025 [[2026-11-21]].", 'On 21 November 2025 <a href="#" class="wikilink" data-wiki="2026-11-21">21 Nov</a>.'],
      ["inside code", "Type `21 November [[2026-11-21]]` to link.", "Type <code>21 November [[2026-11-21]]</code> to link."],
      ["aliased in a table cell", "| Day |\n|---|\n| [[2026-11-21\\|21 November]] |", '<td><a href="#" class="wikilink" data-wiki="2026-11-21">21 November</a></td>'],
      ["bare in a table cell", "| Day |\n|---|\n| [[2026-11-21]] |", '<td><a href="#" class="wikilink" data-wiki="2026-11-21">21 Nov</a></td>'],
      ["as a Markdown link to the note's file", "See [the list](../Lists/Packing%20list.md).", 'See <a href="#" class="wikilink" data-wiki="Packing list">the list</a>.'],
      ["as a Markdown link in a table cell", "| Day |\n|---|\n| [21 November](Daily%20notes/2026-11-21.md) |", '<td><a href="#" class="wikilink" data-wiki="2026-11-21">21 November</a></td>'],
      ["as a Markdown link whose words are the day", "Moved in [2026-11-21](2026-11-21.md).", 'Moved in <a href="#" class="wikilink" data-wiki="2026-11-21">21 Nov</a>.'],
      ["as a Markdown link to a second file of the name", "See [r](Report%20(2).md).", 'See <a href="#" class="wikilink" data-wiki="Report (2)">r</a>.'],
      ["as a Markdown link to a canvas's file", "See [the board](Plans/My%20Board.Canvas#x).", 'See <a href="#" class="wikilink" data-wiki="My Board.canvas">the board</a>.']
    ])("shows a link typed %s", (_, source, html) => {
      expect(render(source, { exists: () => true })).toContain(html);
    });

    it.each([
      ["in a sentence", "Due 2026-11-21, then 2025-01-02.", "Due 21 Nov, then 2 Jan 2025."],
      ["in a code span", "Type `2026-11-21`.", "<code>2026-11-21</code>"],
      ["as part of a time", "At 2026-11-21T10:00 sharp.", "At 2026-11-21T10:00 sharp."],
      ["in a file name", "Open 2026-11-21.md now.", "Open 2026-11-21.md now."],
      ["not a real day", "On 2026-02-30.", "On 2026-02-30."],
      ["in a link address", "[notes](https://x.org/2026-11-21)", 'href="https://x.org/2026-11-21"']
    ])("shows an ISO day in AI prose %s through the date format", (_, source, html) => {
      expect(render(source, { dates: true })).toContain(html);
    });

    it("leaves ISO days in notes as written", () => {
      expect(render("Due 2026-11-21.")).toContain("Due 2026-11-21.");
    });
  });

  it("counts Markdown links to notes' files as links", () => {
    // [source, link targets]
    const cases = [
      ["[a](Trip%20plan.md) [[Ideas]]", ["trip plan", "ideas"]],
      ["![e](Folder/Trip.md) [b](<Trip plan.md> \"t\")", ["trip", "trip plan"]],
      ["| [a\\|b](Trip.md) |", ["trip"]],
      ["[a](https://x.org/Trip.md) [b](photo.png) `[c](Code.md)` %%[d](Hidden.md)%%", []],
      ["[[A]](b.md)", ["a"]],
      ["[a](Plans/Board.canvas) [b](https://x.org/Map.canvas) [c](.canvas) [d](Board.canvasx)", ["board.canvas"]]
    ];
    for (const [source, names] of cases) expect([...linkTargets(source)], source).toEqual(names);
  });

  it("reads a note full of unclosed links once", () => {
    // Unclosed addresses, "[a](b" and "[a](<", are left out: the code-span
    // parser underneath is slow on them for wikilinks too.
    for (const opener of ["[a", "![a", "[a\\]"]) {
      const started = performance.now();
      expect([...linkTargets(opener.repeat(60_000))]).toEqual([]);
      expect(performance.now() - started, opener).toBeLessThan(3000);
    }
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

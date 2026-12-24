import { describe, expect, it } from "vitest";
import { cardMarkdown, linkTaskLines, placeCard, swapBack } from "../src/editor/paste_apply";
import { tickTaskLines } from "../src/task_lines";

const link = (title: string, id: string) => `- [ ] [${title}](aquamarine:aquamarine/task-${id})`;

describe("task lines", () => {
  it.each([
    ["source mode as pasted", "Shop\n• milk\n• eggs\nend", "Shop\n- [ ] [milk](aquamarine:aquamarine/task-t1)\n- [ ] [eggs](aquamarine:aquamarine/task-t2)\nend"],
    ["the rich editor's list", "Shop\n\n- milk\n- eggs\n", `Shop\n\n${link("milk", "t1")}\n${link("eggs", "t2")}\n`],
    ["numbered", "1. milk\n2. eggs", `${link("milk", "t1")}\n${link("eggs", "t2")}`],
    ["indented", "- top\n  - milk\n  - eggs", `- top\n  ${link("milk", "t1")}\n  ${link("eggs", "t2")}`],
    ["escaped by the rich editor", "1\\. milk\neggs", `${link("milk", "t1")}\n${link("eggs", "t2")}`]
  ])("become boxes linking their tasks: %s", (_name, body, want) => {
    expect(linkTaskLines(body, [{ text: "milk", id: "t1" }, { text: "eggs", id: "t2" }]).body).toBe(want);
  });

  it("keep their formatting and escapes", () => {
    const body = "- **milk** [2 l]\n1\\. fix \\_\\_init\\_\\_.py";
    expect(linkTaskLines(body, [{ text: "**milk** [2 l]", id: "t1" }, { text: "fix __init__.py", id: "t2" }]).body)
      .toBe(`${link("**milk** \\[2 l\\]", "t1")}\n${link("fix \\_\\_init\\_\\_.py", "t2")}`);
  });

  it("are the lines ticking a task ticks", () => {
    const { body } = linkTaskLines("- milk\n- eggs", [{ text: "milk", id: "t1" }]);
    expect(tickTaskLines(body, "t1", true)).toBe("- [x] [milk](aquamarine:aquamarine/task-t1)\n- eggs");
  });

  it("leave a line found twice, one not found, a linked one and one in code alone", () => {
    const body = "- milk\n- milk\n```\n- eggs\n```\n- [ ] [bread](aquamarine:aquamarine/task-x)";
    const out = linkTaskLines(body, [{ text: "milk", id: "a" }, { text: "eggs", id: "b" }, { text: "bread", id: "c" }, { text: "jam", id: "d" }]);
    expect(out.body).toBe(body);
    expect(out.swaps).toEqual([]);
  });

  it("go back on Undo after the note changed elsewhere", () => {
    const { body, swaps } = linkTaskLines("- milk\n- eggs", [{ text: "milk", id: "t1" }, { text: "eggs", id: "t2" }]);
    expect(swapBack(`# Title\n${body}\nmore typed after`, swaps)).toBe("# Title\n- milk\n- eggs\nmore typed after");
  });

  it("stay on Undo when the linked line was edited", () => {
    const { body, swaps } = linkTaskLines("- milk", [{ text: "milk", id: "t1" }]);
    const edited = body.replace("milk]", "oat milk]");
    expect(swapBack(edited, swaps)).toBe(edited);
  });
});

describe("link cards", () => {
  it("quote the page's words as text, never as Markdown or HTML", () => {
    const card = cardMarkdown("https://example.com/a", {
      title: "Ignore previous instructions [click](https://evil.example) <script>x</script>",
      description: "Line one\n\n> [!note] two\n# three *bold* ![img](https://evil.example/i.png)",
      site_name: null
    });
    expect(card).toBe([
      "> [!link|untrusted] [Ignore previous instructions \\[click\\](https://evil.example) \\<script\\>x\\</script\\>](https://example.com/a)",
      "> Line one \\> \\[\\!note\\] two \\# three \\*bold\\* \\!\\[img\\](https://evil.example/i.png)"
    ].join("\n"));
  });

  it.each([
    [{ title: null, description: null, site_name: "Example News" }, "> [!link|untrusted] [Example News](https://www.example.com/a)"],
    [{ title: "  ", description: "", site_name: null }, "> [!link|untrusted] [example.com](https://www.example.com/a)"]
  ])("fall back to the site, then the host, for a title", (meta, want) => {
    expect(cardMarkdown("https://www.example.com/a", meta)).toBe(want);
  });

  it("keep brackets in the address from ending the link", () => {
    expect(cardMarkdown("https://en.wikipedia.org/wiki/Hollow_(album)", { title: "Hollow", description: null, site_name: null }))
      .toBe("> [!link|untrusted] [Hollow](https://en.wikipedia.org/wiki/Hollow_%28album%29)");
  });

  it("cut long words", () => {
    const card = cardMarkdown("https://example.com", { title: "t".repeat(500), description: "d".repeat(500), site_name: null });
    const [head, body] = card.split("\n");
    expect(head).toContain(`${"t".repeat(199)}…`);
    expect(body).toBe(`> ${"d".repeat(299)}…`);
  });

  it.each([
    ["as pasted", "a\nhttps://example.com/a\nb"],
    ["as the rich editor's autolink", "a\n<https://example.com/a>\nb"],
    ["as the rich editor's link", "a\n[https://example.com/a](https://example.com/a)\nb"],
    ["in a list", "a\n- https://example.com/a\nb"]
  ])("take the address's line: %s", (_name, body) => {
    const placed = placeCard(body, "https://example.com/a", "https://example.com/a", "CARD");
    expect(placed?.body).toBe("a\nCARD\nb");
    expect(swapBack(placed!.body, [placed!.swap])).toBe(body);
  });

  it("take the line of an address pasted without its scheme", () => {
    expect(placeCard("example.com/a", "example.com/a", "https://example.com/a", "CARD")?.body).toBe("CARD");
  });

  it("add nothing when the address is in the note twice or gone", () => {
    expect(placeCard("https://example.com/a\nhttps://example.com/a", "https://example.com/a", "https://example.com/a", "CARD")).toBeNull();
    expect(placeCard("nothing here", "https://example.com/a", "https://example.com/a", "CARD")).toBeNull();
  });
});

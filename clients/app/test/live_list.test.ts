import { describe, expect, it } from "vitest";
import { DOMParser as PMDOMParser, DOMSerializer, type Node } from "prosemirror-model";
import { fromMarkdown, schema, toMarkdown } from "../src/editor/markdown_doc";
import { listBlocks, listText, listWords, plainWords, withHeading, withLines } from "../src/live_list";
import { cleanPastedHtml } from "../src/editor/paste";
import { sourceBlocks } from "../src/suggestions";
import cases from "../../../crates/aquamarine-core/src/markdown/live_list_cases.json";

const listsIn = (doc: Node) => {
  const found: Node[] = [];
  doc.descendants((node) => { if (node.type === schema.nodes.live_list) found.push(node); });
  return found;
};
const LIST = "> [!list]  Due *this* week\n> * Tasks\n> - Not done\n>\n> - Colour: green\nand more\n";

describe("a live list in a note", () => {
  it.each(cases)("$name: stays as written, and is left out of the published page", ({ source, left_out = [] }: { source: string; left_out?: string[] }) => {
    for (const text of [source, source.replace(/\r?\n/g, "\r\n")]) {
      const parsed = fromMarkdown(text);
      expect(toMarkdown(parsed.doc, parsed)).toBe(text);
      const lists = listsIn(parsed.doc).map((n) => String(n.attrs.source));
      expect(listBlocks(text.split("\n")).map((l) => l.text)).toEqual(lists);
      const open = [...left_out];
      for (const list of lists) {
        const at = open.indexOf(listText(list)!.heading);
        expect(at).toBeGreaterThanOrEqual(0);
        open.splice(at, 1);
      }
      // The text around it changes.
      const edited = schema.topNodeType.create(null, [schema.nodes.paragraph.create(null, schema.text("New")), ...parsed.doc.children]);
      for (const list of lists) expect(toMarkdown(edited, parsed)).toContain(list);
    }
  });

  it("is read on the page and in a column only", () => {
    expect(cases.filter((c) => listsIn(fromMarkdown(c.source).doc).length).map((c) => c.name)).toEqual([
      "alone", "between paragraphs", "at the end", "at the end with no line break", "right under a paragraph", "above a line that would make a heading",
      "two in a row", "in columns", "of notes", "of a collection", "with a line that no app reads",
      "with extra marks in its type", "right above other blocks", "with line breaks of Windows"
    ]);
  });

  it("keeps the lines it can't read through a change", () => {
    const parsed = fromMarkdown(`One\n\n${LIST}\n[ref]: https://example.test\n`);
    const [list] = listsIn(parsed.doc);
    expect(listText(list.attrs.source)!.lines.map((l) => l.words)).toEqual(["Not done", "Colour: green", null]);
    const changed = withLines(withHeading(list.attrs.source, "Now #1"), "Tasks", ["Done"], ["> - Colour: green", "and more"]);
    const doc = parsed.doc.type.create(null, parsed.doc.children.map((n) => (n === list ? n.type.create({ source: changed }) : n)));
    const text = toMarkdown(doc, parsed);
    expect(text).toBe("One\n\n> [!list] Now &#35;1\n> - Tasks\n> - Done\n> - Colour: green\nand more\n\n[ref]: https://example.test\n");
    expect(listText(listsIn(fromMarkdown(text).doc)[0].attrs.source)!.heading).toBe("Now #1");
  });

  it("writes words that read back the same", () => {
    for (const text of ["#garden", "a [[b]] %% c", "1 & 2 &amp; &#35;3", "*x* `y` ~z~ <b>", "C:\\dir\\", "[a](b)"]) {
      expect(plainWords(listWords(text))).toBe(text);
      expect(listWords(text)).not.toMatch(/#(?!35;|91;|37;)|\[\[|%%/);
    }
  });

  it("is copied whole, as a list for this editor and as Markdown for others", () => {
    const { doc } = fromMarkdown(`One\n\n${LIST}`);
    const [list] = listsIn(doc);
    expect(doc.textBetween(0, doc.content.size, "\n\n")).toContain(list.attrs.source);
    const div = document.createElement("div");
    div.append(DOMSerializer.fromSchema(schema).serializeFragment(doc.content));
    div.innerHTML = cleanPastedHtml(div.innerHTML);
    expect(listsIn(PMDOMParser.fromSchema(schema).parse(div))[0].attrs.source).toBe(list.attrs.source);
    for (const text of ["# Not a list", "<b>x</b>", `${LIST}\n# More`]) {
      div.innerHTML = '<div class="live-list"></div>';
      (div.firstChild as HTMLElement).dataset.source = text;
      expect(listsIn(PMDOMParser.fromSchema(schema).parse(div))).toEqual([]);
    }
  });

  it("offers no suggestion for its lines", () => {
    expect(sourceBlocks(`Call Sam\n\n${LIST}\nBuy milk`).map((b) => b.text).filter(Boolean)).toEqual(["Call Sam", "Buy milk"]);
  });
});

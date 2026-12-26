import { describe, it, expect, afterEach, onTestFinished, vi } from "vitest";
import { NodeSelection, TextSelection, type EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { undo } from "prosemirror-history";
import { fromMarkdown, noteLinkNode, toMarkdown, schema } from "../src/editor/markdown_doc";
import MarkdownIt from "markdown-it";
import { referenceMarkdown } from "../src/references";
import { setLinkStyle } from "../src/note_links";
import { createState, createView, command, insertBlock, replaceState, setLink, tableActions, type Format } from "../src/editor/rich";
import { slashHint, triggerHint } from "../src/editor/slash";
import { bareTrigger, triggerInsert } from "../src/editor/triggers";
import { codeHighlight } from "../src/editor/code_highlight_rich";
import { wasmReady } from "../src/wasm";
import { cellAt } from "../src/editor/tables";
import { PULSE_MS } from "../src/editor/pulse";
import { growSelection, shrinkSelection } from "../src/editor/scopes";
import { apply, toggleInline, setHeading, toggleBlock, insertLink } from "../src/editor/format";
import { DOMParser as PMDOMParser, DOMSerializer, type Node } from "prosemirror-model";
import { calloutType } from "../src/callout";
import { afterFrontmatter, settle, splitFrontmatter } from "../src/markdown";
import { embedWithWidth } from "../src/image_size";
import parity from "../../../crates/aquamarine-core/tests/markdown/parity_corpus.json";

const PAGE = [
  "# Plan",
  "first line",
  "second line with [[Roadmap|the roadmap]], ==highlight== and #tag",
  "",
  "> [!warning] Careful",
  "> body",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "+ plus bullet",
  "",
  "- [ ] open",
  "- [x] done",
  "",
  "1) one",
  "2) two",
  "",
  "See [the docs][docs] and _under_ ~~old~~ `code` <span>html</span>",
  "",
  "[docs]: https://example.test/docs",
  "",
  "```js",
  "const a = 1;",
  "```",
  ""
].join("\n");

// Positions of `text` inside the rich document, for selecting it.
function find(state: EditorState, text: string) {
  let at = -1;
  state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text);
  });
  if (at < 0) throw new Error(`no "${text}" in document`);
  return { from: at, to: at + text.length };
}

// Selects `text` in a page made from `source`, runs the format and returns
// the page's Markdown.
function format(source: string, text: string, f: Format) {
  const parsed = fromMarkdown(source);
  let state = createState(parsed.doc, { placeholder: "" });
  const { from, to } = find(state, text);
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
  command(f)(state, (tr) => { state = state.apply(tr); });
  return toMarkdown(state.doc, parsed);
}

describe("rich editor Markdown", () => {
  it("writes an untouched page back byte for byte", () => {
    const parsed = fromMarkdown(PAGE);
    expect(toMarkdown(parsed.doc, parsed)).toBe(PAGE);
  });

  it("rewrites only the edited block", () => {
    const out = format(PAGE, "first", "bold");
    expect(out).toBe(PAGE.replace("first line", "**first** line"));
  });

  it("keeps Obsidian syntax and line breaks in an edited paragraph", () => {
    const out = format(PAGE, "second", "italic");
    expect(out).toContain("*second* line with [[Roadmap|the roadmap]], ==highlight== and #tag\n");
    expect(out).toContain("first line\n*second*");
  });

  it("reads ==highlights== as formatting and writes them back", () => {
    const { doc } = fromMarkdown("a ==bright **bold**== b\n");
    expect(doc.firstChild!.child(1).marks.map((mk) => mk.type.name)).toEqual(["highlight"]);
    expect(format("a ==bright **bold**== b\n", "a ", "italic")).toBe("*a* ==bright **bold**== b\n");
  });

  it("puts back link definitions when the block before them is rewritten", () => {
    const out = format(PAGE, "See", "bold");
    expect(out).toContain("[docs]: https://example.test/docs");
    expect(out).toContain("**See** [the docs](https://example.test/docs)");
  });

  it("reads tables as rows of cells, with their header and alignment, and callouts as callouts", () => {
    const { doc } = fromMarkdown(PAGE);
    const table = doc.children.find((n) => n.type === schema.nodes.table)!;
    expect(table.children.map((row) => row.children.map((c) => c.textContent))).toEqual([["a", "b"], ["1", "2"]]);
    expect(table.firstChild!.firstChild!.attrs.header).toBe(true);
    expect(fromMarkdown("| a | b | c |\n|:-|:-:|-:|\n").doc.firstChild!.firstChild!.children.map((c) => c.attrs.align)).toEqual(["left", "center", "right"]);
    expect(doc.children.some((n) => n.type === schema.nodes.raw)).toBe(false);
    const callout = doc.children.find((n) => n.type === schema.nodes.callout)!;
    expect(callout.attrs).toEqual({ kind: "warning", fold: "", title: "Careful" });
    expect(callout.textContent).toBe("body");
  });

  it("keeps a heading and its paragraph together when the heading is rewritten", () => {
    expect(format("# Plan\nbody\n", "Plan", "italic")).toBe("# *Plan*\nbody\n");
  });

  // Capture's space keeps the line from ending the Journal section.
  it.each<[string, Format, string, string]>([
    ["keeps the space before a rewritten heading", "italic", "**10:26** shopping\n # milk\n", "**10:26** shopping\n\n # *milk*\n"],
    // There it would count as part of the item's own indent.
    ["leaves that space out in a list", "bullet", "**10:26** shopping\n # milk\n", "**10:26** shopping\n\n- # milk\n"],
    ["adds no space to an underlined heading that starts with #", "italic", " #milk\n---\n", "## #*milk*\n"]
  ])("%s", (_, f, source, expected) => {
    expect(format(source, "milk", f)).toBe(expected);
  });

  it("keeps the space before a heading that is cut and pasted", () => {
    const source = "shopping\n\n # milk\n\n## Plan\n";
    const view = createView(document.createElement("div"), createState(fromMarkdown(source).doc, { placeholder: "" }), {
      placeholder: "", renderRaw: (s) => s, onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {}
    });
    onTestFinished(() => view.destroy());
    const { dom } = view.serializeForClipboard(view.state.doc.slice(0, view.state.doc.content.size));
    expect(toMarkdown(PMDOMParser.fromSchema(schema).parse(dom), fromMarkdown(""))).toBe(source);
  });

  it("keeps a note link and a record link inside a heading", () => {
    const source = "## [[Health]] and [@Anna](aquamarine:people/r1) plan\n\nbody\n";
    const heading = fromMarkdown(source).doc.firstChild!;
    expect(heading.type).toBe(schema.nodes.heading);
    expect(heading.content.content.map((n) => n.type.name)).toEqual(["wikilink", "text", "reference", "text"]);
    expect(format(source, "plan", "bold")).toBe("## [[Health]] and [@Anna](aquamarine:people/r1) **plan**\n\nbody\n");
  });

  it("separates a rewritten paragraph from a list that followed it directly", () => {
    expect(format("intro\n- item\n", "intro", "bold")).toBe("**intro**\n\n- item\n");
  });

  it("turns a plain list into a task list and back", () => {
    expect(format("- a word here\n", "word", "task")).toBe("- [ ] a word here\n");
  });

  it("reads task items and writes them back after an edit", () => {
    expect(format("- [ ] open\n- [x] done\n", "open", "bold")).toBe("- [ ] **open**\n- [x] done\n");
  });

  it.each<[Format, string, string]>([
    ["bold", "word", "a **word** here\n"],
    ["italic", "word", "a *word* here\n"],
    ["strike", "word", "a ~~word~~ here\n"],
    ["code", "word", "a `word` here\n"],
    ["h1", "word", "# a word here\n"],
    ["h2", "word", "## a word here\n"],
    ["h3", "word", "### a word here\n"],
    ["bullet", "word", "- a word here\n"],
    ["ordered", "word", "1. a word here\n"],
    ["task", "word", "- [ ] a word here\n"],
    ["quote", "word", "> a word here\n"]
  ])("%s writes Markdown", (f, text, expected) => {
    expect(format("a word here\n", text, f)).toBe(expected);
  });

  it.each<[Format, string, string]>([
    ["bold", "a **word** here\n", "a word here\n"],
    ["h2", "## a word here\n", "a word here\n"],
    ["bullet", "- a word here\n", "a word here\n"],
    ["task", "- [ ] a word here\n", "a word here\n"],
    ["quote", "> a word here\n", "a word here\n"]
  ])("%s again turns it off", (f, source, expected) => {
    expect(format(source, "word", f)).toBe(expected);
  });

  it("links the selection", () => {
    const parsed = fromMarkdown("a word here\n");
    let state = createState(parsed.doc, { placeholder: "" });
    const { from, to } = find(state, "word");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)));
    setLink("https://example.test")(state, (tr) => { state = state.apply(tr); });
    expect(toMarkdown(state.doc, parsed)).toBe("a [word](https://example.test) here\n");
  });

  it("shows a link labelled with its own address by its file name until the cursor enters it", () => {
    const source = "see [https://x.edu/files/Study%20plan.pdf](https://x.edu/files/Study%20plan.pdf) now\n";
    const parsed = fromMarkdown(source);
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "" }) });
    expect(view.dom.querySelector("a .url-label")!.textContent).toBe("Study plan (PDF)");
    expect(view.dom.querySelector(".url-raw")!.textContent).toBe("https://x.edu/files/Study%20plan.pdf");
    const { from } = find(view.state, "files");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from)));
    expect(view.dom.querySelector(".url-label")).toBeNull();
    expect(toMarkdown(view.state.doc, parsed)).toBe(source);
    view.destroy();
  });

  it.each([
    // [case, link, label shown, missing]
    ["a daily note by its title", "[2026-11-30](2026-11-30.md)", "30 Nov", false],
    ["a daily note in a folder", "[2026-11-30](Daily/2026-11-30.md)", "30 Nov", false],
    ["a daily note with its own words", "[the move](2026-11-30.md)", null, false],
    ["a missing daily note", "[2026-12-01](2026-12-01.md)", "1 Dec", true],
    ["a missing note", "[someday](Someday%20maybe.md)", null, true],
    ["an existing note", "[kit](Lists/Packing%20list.md)", null, false],
    ["an existing canvas", "[board](Plans/Board.canvas)", null, false],
    ["a missing canvas", "[map](Map.canvas)", null, true],
    ["a web page", "[2026-11-30](https://x.test/2026-11-30.md)", null, false]
  ])("shows a Markdown link to %s as a wikilink would, until the cursor enters it", (_, link, label, missing) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const notes = new Set(["2026-11-30", "packing list", "board.canvas"]);
    const source = `See ${link} and [[Gone]] here\n`;
    const parsed = fromMarkdown(source);
    const exists = (t: string) => notes.has(t.toLowerCase());
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "", exists }) });
    const shown = view.dom.querySelector("a .url-label");
    expect(shown?.textContent ?? null).toBe(label);
    expect(view.dom.querySelectorAll(".note-link.missing").length > 0).toBe(missing);
    expect(view.dom.querySelector(".wikilink.missing")?.textContent).toBe("Gone");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "See").to + 2)));
    expect(view.dom.querySelector(".url-label")).toBeNull();
    expect(toMarkdown(view.state.doc, parsed)).toBe(source);
    view.destroy();
  });

  it.each(["10\\. Mai", "1\\) Fest", "\\+ 5 euros", "\\# 3 wins", "\\> 5 people", "\\>5 people", "\\* starred"])("keeps the line start %s as text in an edited list", (text) => {
    expect(format(`- ${text} tip\n`, "tip", "bold")).toBe(`- ${text} **tip**\n`);
  });

  it("does not escape callout or wikilink brackets in edited text", () => {
    const out = format("[!note] tip and [[Page]]\n", "tip", "bold");
    expect(out).toBe("[!note] **tip** and [[Page]]\n");
  });

  it.each([
    ["bare, as a date", "[[2026-11-30]]", "2026-11-30", "30 Nov"],
    ["bare, from another year", "[[2025-11-30]]", "2025-11-30", "30 Nov 2025"],
    ["with a heading", "[[2026-11-30#09:05]]", "2026-11-30", "30 Nov#09:05"],
    ["aliased", "[[2026-11-30|the move]]", "2026-11-30", "the move"],
    ["aliased with a table cell's escaped bar", "[[2026-11-30\\|the move]]", "2026-11-30", "the move"],
    ["to another note", "[[Packing#Bags]]", "Packing", "Packing#Bags"]
  ])("labels a link typed %s and writes it back as typed", (_, link, target, label) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 12));
    onTestFinished(() => { vi.useRealTimers(); });
    const source = `Moved on 30 November ${link} here and [Kit](Lists/Packing%20list.md)\n`;
    const parsed = fromMarkdown(source);
    let node: Node | null = null;
    parsed.doc.descendants((n) => { if (n.type === schema.nodes.wikilink) node = n; });
    expect(schema.nodes.wikilink.spec.toDOM!(node!)).toEqual(["span", { class: "wikilink", "data-wiki": target, "data-raw": link }, label]);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
    expect(format(source, "Moved", "bold")).toBe(`**Moved** on 30 November ${link} here and [Kit](Lists/Packing%20list.md)\n`);
  });

  it("keeps a table cell's aliased link escaped when the table is rewritten", () => {
    const source = "| Day | What |\n|---|---|\n| [[2026-11-21\\|21 November]] | moved |\n";
    const parsed = fromMarkdown(source);
    let node: Node | null = null;
    parsed.doc.descendants((n) => { if (n.type === schema.nodes.wikilink) node = n; });
    // The cell is read with its bar unescaped; writing the cell escapes it again.
    expect(schema.nodes.wikilink.spec.toDOM!(node!)).toEqual(["span", { class: "wikilink", "data-wiki": "2026-11-21", "data-raw": "[[2026-11-21|21 November]]" }, "21 November"]);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
    expect(format(source, "moved", "bold")).toContain("| [[2026-11-21\\|21 November]] | **moved** |");
  });

  it("keeps a copied link's alias", () => {
    const { doc } = fromMarkdown("See [[Packing|the list]]\n");
    const html = new XMLSerializer().serializeToString(DOMSerializer.fromSchema(schema).serializeFragment(doc.content, { document }));
    const pasted = PMDOMParser.fromSchema(schema).parse(new DOMParser().parseFromString(html, "text/html").body);
    expect(toMarkdown(pasted, fromMarkdown(""))).toBe("See [[Packing|the list]]\n");
  });

  it("keeps a record reference as one unit written back as it was", () => {
    const source = "met [@Anna \\[A\\]](aquamarine:people/r1) today\n";
    const { doc } = fromMarkdown(source);
    const ref = doc.firstChild!.child(1);
    expect(ref.type.name).toBe("reference");
    expect(ref.attrs).toMatchObject({ href: "aquamarine:people/r1", label: "@Anna [A]" });
    expect(format(source, "today", "bold")).toBe("met [@Anna \\[A\\]](aquamarine:people/r1) **today**\n");
  });

  it.each([
    "Fix __init__.py and snake_case",
    "Say *2 [x]* `now` ~~soon~~",
    "Open C:\\new\\[old]",
    "Mark ==this==",
    "Ask <b>Q&amp;A</b>"
  ])("reads a link to a record named “%s” as that name", (title) => {
    const [ref] = nodesOf(`see ${referenceMarkdown("", title, "people", "r1")}\n`, "reference");
    expect(ref.attrs.label).toBe(title);
    // Not Markdown-it alone: without the editor's own rule for references,
    // the link is an ordinary one, as in other apps.
    expect(new MarkdownIt().renderInline(referenceMarkdown("", title, "people", "r1"))).not.toMatch(/<(?:em|strong|s|code)>/);
    // Read finds highlights before it parses the Markdown.
    expect(settle(referenceMarkdown("", title, "people", "r1")).text).not.toContain("<mark>");
  });

  it("keeps the formatting in the words of a copied record link", () => {
    const source = "See [call **mum**](aquamarine:aquamarine/task-t1)\n";
    const { doc } = fromMarkdown(source);
    expect(nodesOf(source, "reference")[0].attrs.label).toBe("call mum");
    const html = new XMLSerializer().serializeToString(DOMSerializer.fromSchema(schema).serializeFragment(doc.content, { document }));
    const pasted = PMDOMParser.fromSchema(schema).parse(new DOMParser().parseFromString(html, "text/html").body);
    expect(toMarkdown(pasted, fromMarkdown(""))).toBe(source);
  });

  it.each([
    ["__init__.py", "\\_\\_init\\_\\_.py"],
    ["2*3 snake_case", "2\\*3 snake_case"],
    ["a__b and _c", "a__b and \\_c"]
  ])("writes “%s” typed as text so that it reads the same", (typed, saved) => {
    const parsed = fromMarkdown("x\n");
    const state = createState(parsed.doc, { placeholder: "" });
    const out = toMarkdown(state.apply(state.tr.insertText(typed, 1, 2)).doc, parsed);
    expect(out).toBe(`${saved}\n`);
    expect(fromMarkdown(out).doc.textContent).toBe(typed);
  });

  // The callout and footnote cases of the fixture aquamarine-core renders.
  const corpus = (name: string) => parity.find((c) => c.name === name)!;
  const types = (html: string[]) => html.flatMap((h) => [...h.matchAll(/data-callout="([^"]*)"/g)].map((m) => m[1]));
  const nodesOf = (source: string, name: string) => {
    const found: Node[] = [];
    fromMarkdown(source).doc.descendants((node) => { if (node.type.name === name) found.push(node); });
    return found;
  };

  it.each(["callouts of any type", "callout without body", "callout in code"])("reads %s as the published renderer does", (name) => {
    const { source, has } = corpus(name);
    expect(nodesOf(source, "callout").map((c) => calloutType(c.attrs.kind))).toEqual(types(has));
    const parsed = fromMarkdown(source);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
  });

  it.each<[string, number]>([
    ["> [!note]x\n> body\n", 0],
    [">  [!note] Two spaces\n> body\n", 0],
    ["> [!|meta] Empty type\n> body\n", 1]
  ])("makes a callout of %j only where the published renderer does", (source, count) => {
    expect(nodesOf(source, "callout")).toHaveLength(count);
  });

  it("keeps a callout's written type and metadata when its body is edited", () => {
    expect(format("> [!Two Words|wide]- Title\n> body text\n", "body", "bold")).toBe("> [!Two Words|wide]- Title\n> **body** text\n");
  });

  it("reads footnote references and definitions and writes an edited one back", () => {
    const { source } = corpus("footnotes");
    expect(nodesOf(source, "footnote_ref").map((r) => r.attrs.label)).toEqual(["1", "note", "1"]);
    expect(nodesOf(source, "footnote_def").map((d) => [d.attrs.label, d.textContent])).toEqual([["1", "First note."], ["note", "Second note."]]);
    // A rewritten block is set apart by a blank line, which a definition does not need.
    const spaced = source.replace("\n[^note]", "\n\n[^note]");
    expect(format(spaced, "Second", "bold")).toBe(spaced.replace("Second", "**Second**"));
    expect(format(source, "One", "italic")).toBe(source.replace("One", "*One*"));
  });

  it("leaves footnote syntax in code as code", () => {
    expect(nodesOf(corpus("footnote reference in code").source, "footnote_ref")).toHaveLength(1);
    expect(nodesOf("```\n[^1]: not a note\n```\n", "footnote_def")).toHaveLength(0);
  });

  // Each reference's number in the published HTML, by the label it was written with.
  const published = (html: string[]) => html.flatMap((h) => [...h.matchAll(/id="fnref-([^"-]+)" data-footnote-ref>(\d+)</g)].map((m): [string, string] => [m[1], m[2]]));

  it.each([
    ["footnotes numbered in document order", "See"],
    ["footnote without definition", "Nothing"],
    ["footnote definitions in a quote and a list", "item"],
    ["heading after a footnote definition", "Heading"]
  ])("numbers the references of %s as the published renderer does", (name, caret) => {
    const { source, has } = corpus(name);
    const { view } = viewAt(source, caret);
    const shown = [...view.dom.querySelectorAll<HTMLElement>("sup.footnote-ref")].map((s): [string, string] => [s.dataset.footnote!.toLowerCase(), s.textContent!]);
    expect(new Map(shown)).toEqual(new Map(published(has)));
    view.destroy();
  });

  it("shows a reference whose definition is deleted as the text it was written as", () => {
    const source = "a[^x]\n\n[^x]: Note.\n";
    const { view, parsed } = viewAt(source, "Note.");
    const def = find(view.state, "Note.").from - 2;
    view.dispatch(view.state.tr.delete(def, def + view.state.doc.nodeAt(def)!.nodeSize));
    expect(view.dom.querySelector("sup")).toBeNull();
    expect(view.dom.textContent).toBe("a[^x]");
    expect(toMarkdown(view.state.doc, parsed)).toBe("a[^x]\n");
    view.destroy();
  });

  it("keeps indented paragraphs after a blank line in the footnote, as the published renderer does", () => {
    const { source } = corpus("footnote continuation paragraphs");
    const defs = (markdown: string) => nodesOf(markdown, "footnote_def").map((d) => [d.attrs.label, d.children.map((c) => c.textContent)]);
    const expected = [
      ["a", ["Alpha.", "Second para.", "Third after two blanks.\nlazy line"]],
      ["c", ["Gamma"]],
      ["e", ["Empty first line."]]
    ];
    expect(defs(source)).toEqual(expected);
    expect(nodesOf(source, "code_block")).toHaveLength(0);
    const parsed = fromMarkdown(source);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
    const edited = format(source, "Second", "bold");
    expect(edited).toContain("\n\n    **Second** para.\n");
    expect(defs(edited)).toEqual(expected);
  });
});

// Types into the view as the keyboard would, so input rules run.
function type(view: EditorView, text: string) {
  for (const ch of text) {
    const { from, to } = view.state.selection;
    const handled = view.someProp("handleTextInput", (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)));
    if (!handled) view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

function viewAt(source: string, caret: string) {
  const parsed = fromMarkdown(source);
  const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "" }) });
  const { from, to } = find(view.state, caret);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
  return { view, parsed };
}

describe("a day in words before its daily-note link", () => {
  // What a reader of the editor sees, without what is hidden.
  const shown = (view: EditorView) => {
    const dom = view.dom.cloneNode(true) as HTMLElement;
    dom.querySelectorAll(".merged-away").forEach((el) => el.remove());
    return { text: dom.textContent, words: [...dom.querySelectorAll(".date-words")].map((el) => el.textContent) };
  };

  // (source, what shows, the words shown as the link)
  it.each([
    ["Moved on 21 November [[2026-11-21]].", "Moved on 21 November.", ["21 November"]],
    ["Moved on November 21, 2026 [[2026-11-21]].", "Moved on November 21, 2026.", ["November 21, 2026"]],
    ["Moved on 21 November [[2026-11-21]]", "Moved on 21 November", ["21 November"]]
  ])("shows %j once, as the reader does", (source, text, words) => {
    const { view, parsed } = viewAt(source, "Moved");
    expect(shown(view)).toEqual({ text, words });
    expect(toMarkdown(view.state.doc, parsed)).toBe(source);
  });

  it.each([
    ["a different day", "Moved on 20 November [[2026-11-21]]."],
    ["an aliased link", "Moved on 21 November [[2026-11-21|then]]."],
    ["words in code", "Moved on `21 November` [[2026-11-21]]."]
  ])("leaves %s as it is", (_, source) => {
    const { view } = viewAt(source, "Moved");
    expect(shown(view).words).toEqual([]);
    expect(view.dom.querySelector(".merged-away")).toBeNull();
  });

  it("opens the day's note on a Ctrl- or Cmd-click on the words, and not on a plain click", () => {
    const opened: unknown[] = [];
    const parsed = fromMarkdown("Moved on 21 November [[2026-11-21]].");
    const view = createView(document.createElement("div"), createState(parsed.doc, { placeholder: "" }), {
      placeholder: "", renderRaw: (s) => s, onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: (link) => opened.push(link)
    });
    // jsdom has no elementFromPoint, and ProseMirror's own mousedown calls it on the plain click.
    const doc = document as unknown as { elementFromPoint?: () => Element | null };
    doc.elementFromPoint = () => null;
    onTestFinished(() => { view.destroy(); delete doc.elementFromPoint; });
    const press = (keys: MouseEventInit) => view.dom.querySelector(".date-words")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...keys }));
    press({});
    expect(opened).toEqual([]);
    press({ ctrlKey: true });
    press({ metaKey: true });
    expect(opened).toEqual([{ wiki: "2026-11-21" }, { wiki: "2026-11-21" }]);
  });

  it("shows both while the caret is in the words, so it never steps over a hidden link", () => {
    const { view } = viewAt("Moved on 21 November [[2026-11-21]].", "Nov");
    expect(view.dom.querySelector(".date-words, .merged-away")).toBeNull();
  });
});

describe("rich editor feedback", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("flashes what an input rule or undo changed, not plain typing, and lets it fade", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { view } = viewAt("hello\n", "hello");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)));
    type(view, " plain");
    expect(view.dom.querySelector(".pulse")).toBeNull();
    type(view, " **bold**");
    expect(view.dom.querySelector(".pulse")?.textContent).toBe("bold");
    vi.advanceTimersByTime(PULSE_MS + 10);
    expect(view.dom.querySelector(".pulse")).toBeNull();
    undo(view.state, view.dispatch);
    expect(view.dom.querySelector(".pulse")).not.toBeNull();
    view.destroy();
  });

  it("leaves Markdown typed inside inline code as written", () => {
    const { view, parsed } = viewAt("`ab`\n", "a");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)));
    type(view, "**x**");
    expect(toMarkdown(view.state.doc, parsed)).toBe("`a**x**b`\n");
    view.destroy();
  });

  it("turns a typed footnote reference and definition into footnotes", () => {
    const { view, parsed } = viewAt("see\n\nend\n", "end");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from)));
    type(view, "[^1]: a note ");
    const { from } = find(view.state, "see");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from + 3)));
    type(view, " this[^1]");
    expect(view.dom.querySelectorAll("sup.footnote-ref")).toHaveLength(1);
    expect(view.dom.querySelector(".footnote-def .footnote-label")!.textContent).toBe("1");
    expect(toMarkdown(view.state.doc, parsed)).toBe("see this[^1]\n\n[^1]: a note end\n");
    view.destroy();
  });

  it("types a callout of any type", () => {
    const { view, parsed } = viewAt("> quote\n", "quote");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from)));
    type(view, "[!My Type] ");
    expect(view.dom.querySelector(".callout")!.getAttribute("data-callout")).toBe("my-type");
    expect(toMarkdown(view.state.doc, parsed)).toBe("> [!My Type]\n> quote\n");
    view.destroy();
  });

  describe("a draft answer", () => {
    const DRAFT = "Which tent?\n\n> [!draft|q-0123456789abcdef] Take the [two-person](https://a.example/t) tent\n> It packs smaller.\n>\n> Sources: https://a.example/x\n\nAfter\n";
    function draftView() {
      const parsed = fromMarkdown(DRAFT);
      const discarded: string[] = [];
      const view = createView(document.createElement("div"), createState(parsed.doc, { placeholder: "" }), {
        placeholder: "", renderRaw: (s) => s, onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {}, onDraftDiscard: (hash) => discarded.push(hash)
      });
      onTestFinished(() => view.destroy());
      const button = (label: string) => [...view.dom.querySelectorAll<HTMLButtonElement>(".callout-draft button")].find((b) => b.textContent === label)!;
      return { view, parsed, discarded, button, body: () => view.dom.querySelector<HTMLElement>(".callout-draft-body")! };
    }

    it("shows Draft, the answer's first line, Keep and Discard, with the rest folded until the title is clicked", () => {
      const { view, parsed, button, body } = draftView();
      const head = view.dom.querySelector(".callout-draft-head")!;
      expect([...head.querySelectorAll(".uc-draft-label, button")].map((el) => el.textContent)).toEqual(["Draft", "Take the two-person tent", "Keep", "Discard"]);
      expect(button("Keep").className).toContain("btn-primary");
      expect(body().hidden).toBe(true);
      const title = head.querySelector<HTMLButtonElement>(".uc-draft-open")!;
      title.click();
      expect(body().hidden).toBe(false);
      expect(title.getAttribute("aria-expanded")).toBe("true");
      expect(body().textContent).toContain("It packs smaller.");
      title.click();
      expect(body().hidden).toBe(true);
      expect(toMarkdown(view.state.doc, parsed)).toBe(DRAFT);
      // A caret moved into the folded body, as the arrow keys can, unfolds it.
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "It packs").from)));
      expect(body().hidden).toBe(false);
    });

    it("leaves the answer as plain text on Keep, which undo puts back", () => {
      const { view, parsed, discarded, button } = draftView();
      button("Keep").click();
      expect(toMarkdown(view.state.doc, parsed)).toBe("Which tent?\n\nTake the [two-person](https://a.example/t) tent\n\nIt packs smaller.\n\nSources: https://a.example/x\n\nAfter\n");
      expect(view.dom.querySelector(".callout")).toBeNull();
      expect(discarded).toEqual([]);
      undo(view.state, view.dispatch);
      expect(toMarkdown(view.state.doc, parsed)).toBe(DRAFT);
    });

    it("removes the answer on Discard and reports its question's hash, and undo puts it back", () => {
      const { view, parsed, discarded, button } = draftView();
      button("Discard").click();
      expect(toMarkdown(view.state.doc, parsed)).toBe("Which tent?\n\nAfter\n");
      expect(discarded).toEqual(["0123456789abcdef"]);
      undo(view.state, view.dispatch);
      expect(toMarkdown(view.state.doc, parsed)).toBe(DRAFT);
    });
  });

  const blocks = (doc: Node) => doc.children.map((b) => b.type.name);

  // Typed into an empty note, so the note's first and last lines are dividers.
  it.each(["---", "***", "___"])("turns %s on a line of its own into a divider that reads back as one", (marker) => {
    const parsed = fromMarkdown("");
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "" }) });
    type(view, `${marker}words`);
    view.dispatch(view.state.tr.split(view.state.selection.from));
    type(view, marker);
    expect(blocks(view.state.doc)).toEqual(["horizontal_rule", "paragraph", "horizontal_rule", "paragraph"]);
    expect(view.state.selection.$from.index(0)).toBe(3);
    const body = afterFrontmatter("", toMarkdown(view.state.doc, parsed));
    expect(splitFrontmatter(body)[0]).toBe("");
    expect(blocks(fromMarkdown(body).doc)).toEqual(["horizontal_rule", "paragraph", "horizontal_rule"]);
    view.destroy();
  });

  it("maps a typed divider back to its text on Backspace", () => {
    const { view } = viewAt("text\n\nafter\n", "text");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from + 4)));
    view.dispatch(view.state.tr.split(view.state.selection.from));
    type(view, "---");
    expect(blocks(view.state.doc)).toEqual(["paragraph", "horizontal_rule", "paragraph", "paragraph"]);
    view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: "Backspace" })));
    expect(view.state.doc.childCount).toBe(3);
    expect(view.state.doc.child(1).textContent).toBe("---");
    type(view, "x");
    expect(view.state.doc.child(1).textContent).toBe("---x");
    view.destroy();
  });

  it.each([["a list item", "- item\n\n  --\n"], ["a quote", "> --\n"], ["a code block", "```\n--\n```\n"], ["words", "a --\n"]])("leaves --- in %s as text", (_, source) => {
    const { view } = viewAt(source, "--");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)));
    type(view, "-");
    expect(view.state.doc.textContent).toContain("---");
    view.destroy();
  });
});

describe("deleting a whole block", () => {
  it("selects a table on the first Backspace and removes it on the second", () => {
    const { view, parsed } = viewAt("| a |\n|---|\n| 1 |\n\nafter\n", "after");
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.from)));
    const backspace = () => view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: "Backspace" })));
    backspace();
    expect(view.state.selection).toBeInstanceOf(NodeSelection);
    expect(toMarkdown(view.state.doc, parsed)).toContain("| a |");
    backspace();
    expect(toMarkdown(view.state.doc, parsed)).toBe("after\n");
    view.destroy();
  });
});

describe("tables", () => {
  const key = (view: EditorView, k: string, shiftKey = false) => view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: k, shiftKey })));
  const cells = (view: EditorView) => view.state.doc.firstChild!.children.map((row) => row.children.map((c) => c.textContent));

  it.each([
    ["plain", "| a | b |\n|---|---|\n| 1 | 2 |\n"],
    ["no outer pipes and uneven spacing", "Intro\n\nScene|Pages\n:--|--:\nArrival   at the harbour|4\nx\n\nAfter\n"],
    ["escaped pipes, code and links", "| a \\| b | `c\\|d` | [[Note]] |\n| - | :-: | - |\n| **bold** | [link](https://x.test) | |\n"],
    ["inside a list item", "- item\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |\n- next\n"]
  ])("writes back a table it did not change exactly as written: %s", (_name, source) => {
    const parsed = fromMarkdown(source);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
  });

  it("writes an edited table with its columns lined up, keeping alignment and escaping pipes", () => {
    const { view, parsed } = viewAt("Intro\n\n|Scene|Pages|\n|:--|--:|\n|Arrival|4|\n|x `a|b`|\n\nAfter\n".replace("x `a|b`", "x `a\\|b`"), "Arrival");
    view.dispatch(view.state.tr.insertText("Arrival | dawn"));
    expect(toMarkdown(view.state.doc, parsed)).toBe([
      "Intro",
      "",
      "| Scene           | Pages |",
      "| :-------------- | ----: |",
      "| Arrival \\| dawn | 4     |",
      "| x `a\\|b`        |       |",
      "",
      "After",
      ""
    ].join("\n"));
    view.destroy();
  });

  it("moves between cells with Tab and Shift-Tab, and Tab in the last cell adds a row", () => {
    const { view, parsed } = viewAt("| a | b |\n|---|---|\n| 1 | 2 |\n", "a");
    key(view, "Tab");
    type(view, "B");
    key(view, "Tab");
    type(view, "one");
    key(view, "Tab", true);
    key(view, "Tab", true);
    type(view, "A");
    key(view, "Tab");
    key(view, "Tab");
    key(view, "Tab");
    key(view, "Tab");
    type(view, "new");
    expect(cells(view)).toEqual([["aA", "bB"], ["1one", "2"], ["new", ""]]);
    expect(fromMarkdown(toMarkdown(view.state.doc, parsed)).doc.firstChild!.childCount).toBe(3);
    view.destroy();
  });

  it("goes to the cell below on Enter, adding a row from the last one", () => {
    const { view } = viewAt("| a | b |\n|---|---|\n| 1 | 2 |\n", "b");
    key(view, "Enter");
    type(view, "x");
    key(view, "Enter");
    type(view, "y");
    expect(cells(view)).toEqual([["a", "b"], ["1", "2x"], ["", "y"]]);
    view.destroy();
  });

  it.each([
    ["takes the row away", "| a | b |\n|---|---|\n| 1 | 2 |\n", 1, "| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\nafter\n"],
    ["keeps the only row under the header", "| a | b |\n|---|---|\n", 0, "| a   | b   |\n| --- | --- |\n|     |     |\n\nafter\n"]
  ])("leaves the table on Enter in an empty last row, and %s", (_name, source, down, written) => {
    const { view, parsed } = viewAt(source, "a");
    for (let i = 0; i < down; i++) key(view, "Enter");
    key(view, "Enter");
    key(view, "Enter");
    type(view, "after");
    expect(toMarkdown(view.state.doc, parsed)).toBe(written);
    view.destroy();
  });

  it("goes to the empty line that already follows the table, without adding another", () => {
    const { view } = viewAt("| a | b |\n|---|---|\n| 1 | 2 |\n", "1");
    for (let i = 0; i < 2; i++) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "1").to)));
      key(view, "Enter");
      key(view, "Enter");
      expect(view.state.doc.childCount).toBe(2);
      expect(view.state.selection.$from.parent).toBe(view.state.doc.lastChild);
    }
    view.destroy();
  });

  it.each([
    ["callout", "> [!note]\n> | a | b |\n> |---|---|\n> | 1 | 2 |\n"],
    ["quote", "> | a | b |\n> |---|---|\n> | 1 | 2 |\n"]
  ])("leaves Down to the browser from a table at the end of a %s with text after it, and adds a line when the note ends there", (_name, block) => {
    for (const [source, taken] of [[`${block}\nNext\n`, false], [block, true]] as const) {
      const { view } = viewAt(source, "2");
      view.endOfTextblock = () => true;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "2").to)));
      const before = view.state.doc;
      expect(!!key(view, "ArrowDown")).toBe(taken);
      expect(view.state.doc.eq(before)).toBe(!taken);
      view.destroy();
    }
  });

  it("goes below the table on Down from its last row, once nothing follows it", () => {
    const { view, parsed } = viewAt("| a | b |\n|---|---|\n| 1 | 2 |\n", "2");
    // jsdom has no layout, so every line is the last one of its block.
    view.endOfTextblock = () => true;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "a").to)));
    expect(!!key(view, "ArrowDown")).toBe(false);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "2").to)));
    key(view, "ArrowDown");
    type(view, "after");
    expect(toMarkdown(view.state.doc, parsed)).toBe("| a | b |\n|---|---|\n| 1 | 2 |\n\nafter\n");
    view.destroy();
  });

  it("deletes a row or a column, but never the header row on its own", () => {
    const { view } = viewAt("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n", "3");
    const actions = () => tableActions(cellAt(view.state)!);
    const run = (label: string) => actions().find((a) => a.label === label)!.run(view.state, view.dispatch);
    run("Delete row");
    expect(cells(view)).toEqual([["a", "b"], ["1", "2"]]);
    run("Delete column");
    expect(cells(view)).toEqual([["b"], ["2"]]);
    expect(run("Delete column")).toBe(false);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, "b").from)));
    expect(run("Delete row")).toBe(false);
    view.destroy();
  });
});

describe("the insert menu", () => {
  // A page made from `source` with the caret after `after`, and the slash
  // hint's Tab sending its slash to `opened`.
  function slashView(source: string, after: string, shown = true) {
    const parsed = fromMarkdown(source);
    const opened: number[] = [];
    const plugin = slashHint({ shown: () => shown, matches: (query) => "table".startsWith(query), onOpen: (from) => opened.push(from) });
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "", plugins: [plugin] }) });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, after).to)));
    const key = (k: string) => view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: k })));
    const hint = () => view.dom.querySelector(".slash-hint")?.textContent ?? null;
    return { view, parsed, opened, key, hint };
  }

  it.each([
    ["at a line start", "Intro\n\n/\n", "/", true],
    ["after a space", "Meet at /\n", "at /", true],
    ["in a list item", "- buy /\n", "buy /", true],
    ["in a heading", "## /\n", "/", true],
    ["after a word, as in a path", "src/\n", "src/", false],
    ["in a code block", "```\n/\n```\n", "/", false],
    ["in inline code", "Run `a /` now\n", "a /", false],
    ["with the start of a row's name after it", "Meet /ta\n", "/ta", true],
    ["with other text after it", "See /etc\n", "/etc", false]
  ])("shows Tab to insert after a slash %s: %s", (_name, source, after, shown) => {
    const { view, hint, key, opened } = slashView(source, after);
    expect(hint()).toBe(shown ? "Tab to insert" : null);
    expect(!!key("Tab")).toBe(shown);
    expect(opened.length).toBe(shown ? 1 : 0);
    view.destroy();
  });

  it("opens the menu on Tab at the slash, and on Esc keeps the slash as text with no hint", () => {
    const opened = slashView("Meet /\n", "/");
    expect(opened.key("Tab")).toBe(true);
    expect(opened.opened).toEqual([find(opened.view.state, "/").from]);
    expect(opened.hint()).toBeNull();
    opened.view.destroy();

    const { view, parsed, key, hint } = slashView("Meet /\n", "/");
    expect(key("Escape")).toBe(true);
    expect(hint()).toBeNull();
    expect(key("Tab")).toBeFalsy();
    expect(toMarkdown(view.state.doc, parsed)).toBe("Meet /\n");
    // No row's name starts with "x", and the slash alone matches every row.
    const { from } = view.state.selection;
    view.dispatch(view.state.tr.insertText("x"));
    view.dispatch(view.state.tr.delete(from, from + 1));
    expect(hint()).toBeNull();
    // A slash typed again is a new one.
    view.dispatch(view.state.tr.delete(from - 1, from));
    view.dispatch(view.state.tr.insertText("/"));
    expect(hint()).toBe("Tab to insert");
    view.destroy();
  });

  it("shows no hint where there is no Tab key", () => {
    const { view, hint } = slashView("/\n", "/", false);
    expect(hint()).toBeNull();
    view.destroy();
  });

  it("colours a code block in a known language without changing its text", async () => {
    await wasmReady;
    const source = "```ts\nconst a = 1 // x\n```\n\n```\nconst b\n```\n";
    const parsed = fromMarkdown(source);
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "", plugins: [codeHighlight()] }) });
    expect([...view.dom.querySelectorAll("[class^='tok-']")].map((s) => [s.className, s.textContent])).toEqual([["tok-keyword", "const"], ["tok-number", "1"], ["tok-comment", "// x"]]);
    expect(toMarkdown(view.state.doc, parsed)).toBe(source);
    view.destroy();
  });

  it.each([
    ["@ at a line start", "@\n", "@", true],
    ["+ after a space", "for +\n", "for +", true],
    ["@ after a bracket", "(@\n", "(@", true],
    ["in an address", "mail a@\n", "a@", false],
    ["after a plus", "C++\n", "C++", false],
    ["after a slash", "x/@\n", "x/@", false],
    ["in a code block", "```\n@\n```\n", "@", false],
    ["in inline code", "Run `a @` now\n", "a @", false],
    ["in a link", "[see @](https://x.test)\n", "see @", false],
    ["with a name typed after it", "@an\n", "@an", false]
  ])("shows Tab to link after a record trigger %s: %s", (_name, source, after, shown) => {
    const parsed = fromMarkdown(source);
    const opened: number[] = [];
    const plugin = triggerHint({ chars: () => "@+", shown: () => true, onOpen: (from) => opened.push(from) });
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "", plugins: [plugin] }) });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, find(view.state, after).to)));
    expect(view.dom.querySelector(".slash-hint")?.textContent ?? null).toBe(shown ? "Tab to link" : null);
    expect(!!view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: "Tab" })))).toBe(shown);
    expect(opened).toEqual(shown ? [find(view.state, after).to - 1] : []);
    view.destroy();
  });

  it.each([
    ["after a word", "Ask", "@", "Ask @"],
    ["after a space", "Ask ", "+", "Ask +"],
    ["after a bracket", "(", "@", "(@"],
    ["at the start of a line", "", "@", "@"],
    ["in code, where the editor reads no text", null, "+", "+"]
  ] as const)("inserts a trigger picked from a menu %s so it counts: %s", (_name, before, trigger, line) => {
    const text = triggerInsert(before, trigger);
    expect((before ?? "") + text).toBe(line);
    if (before !== null) expect(bareTrigger(before + text, trigger)).toBe(true);
  });

  it.each([
    ["table", "Intro\n\nx\n", "|     |     |     |\n| --- | --- | --- |\n|     |     |     |\n|     |     |     |\n"],
    ["divider", "Intro\n\nx\n", "---\n"],
    ["code", "Intro\n\nx\n", "```\n\n```\n"]
  ] as const)("puts a %s in place of an empty line, and after a line with text", (kind, source, block) => {
    const empty = viewAt(source, "x");
    empty.view.dispatch(empty.view.state.tr.insertText(""));
    expect(insertBlock(kind)(empty.view.state, empty.view.dispatch)).toBe(true);
    expect(toMarkdown(empty.view.state.doc, empty.parsed)).toBe(`Intro\n\n${block}`);
    empty.view.destroy();

    const after = viewAt(source, "x");
    after.view.dispatch(after.view.state.tr.setSelection(TextSelection.create(after.view.state.doc, after.view.state.selection.to)));
    insertBlock(kind)(after.view.state, after.view.dispatch);
    expect(toMarkdown(after.view.state.doc, after.parsed)).toBe(`Intro\n\nx\n\n${block}`);
    after.view.destroy();
  });

  it("puts the caret in the new table's first cell, so typing fills it", () => {
    const { view, parsed } = viewAt("x\n", "x");
    view.dispatch(view.state.tr.insertText(""));
    insertBlock("table")(view.state, view.dispatch);
    type(view, "Day");
    expect(toMarkdown(view.state.doc, parsed).split("\n")[0]).toBe("| Day |     |     |");
    view.destroy();
  });
});

describe("a selected image", () => {
  it("starts a new line after it on Enter instead of replacing it", () => {
    const { view, parsed } = viewAt("Trip ![[photo.png]]\n", "Trip");
    let at = -1;
    view.state.doc.descendants((node, pos) => { if (node.type === schema.nodes.wikilink) at = pos; });
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, at)));
    view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key: "Enter" })));
    type(view, "Next");
    expect(toMarkdown(view.state.doc, parsed)).toBe("Trip ![[photo.png]]\n\nNext\n");
    view.destroy();
  });
});

describe("structural selection", () => {
  it("grows from the word to the line, the list and the page, and shrinks back", () => {
    const { view } = viewAt("- one two\n- three\n", "w");
    const selected = () => view.state.doc.textBetween(view.state.selection.from, view.state.selection.to, "\n");
    const grown: string[] = [];
    while (growSelection(view.state, view.dispatch)) grown.push(selected());
    expect(grown).toEqual(["two", "one two", "one two\nthree"]);
    shrinkSelection(view.state, view.dispatch);
    expect(selected()).toBe("one two");
    shrinkSelection(view.state, view.dispatch);
    expect(selected()).toBe("two");
    view.destroy();
  });
});

describe("a text replaced from outside the rich editor", () => {
  // `|` is the caret, or the two ends of the selection.
  it.each([
    ["a paragraph added after it", "Lunch| with Carl", "Lunch with Carl\n\nNews: rain", "Lunch| with Carl"],
    ["a sentence added before it", "Bring cash.\n\nLunch with Carl|", "Bring cash.\n\nMeet early. Lunch with Carl", "Meet early. Lunch with Carl|"],
    ["words added on both sides", "Lunch with| Carl", "Late lunch. Lunch with| Carl and Bo", "Late lunch. Lunch with| Carl and Bo"],
    ["a paragraph added above, at the start of its own", "|Lunch with Carl", "News: rain\n\nLunch with Carl", "|Lunch with Carl"],
    ["the selection's own words kept", "Lunch |with| Carl", "Late lunch with Bo", "Late lunch |with| Bo"],
    ["the word it is in replaced", "Meet for lu|nch with Carl", "Meet early for dinner with Carl", "Meet early for |dinner with Carl"],
    ["its paragraph removed", "Bring cash.\n\nLunch|\n\nNews: rain", "Bring cash.\n\nNews: rain", "|News: rain"]
  ])("keeps the caret in place: %s", (_, before, after, want) => {
    const options = { placeholder: "" };
    const start = createState(fromMarkdown(before.replaceAll("|", "")).doc, options);
    const marks: number[] = [];
    fromMarkdown(before).doc.descendants((node, pos) => {
      if (node.isText) for (const m of node.text!.matchAll(/\|/g)) marks.push(pos + m.index - marks.length);
    });
    const caret = start.apply(start.tr.setSelection(TextSelection.create(start.doc, marks[0], marks.at(-1))));

    const { $from, $to } = replaceState(caret, fromMarkdown(after.replaceAll("|", "")).doc, options).selection;
    const text = $from.parent.textContent;
    const between = $from.pos === $to.pos ? "" : `${text.slice($from.parentOffset, $to.parentOffset)}|`;
    expect(`${text.slice(0, $from.parentOffset)}|${between}${text.slice($to.parentOffset)}`).toBe(want);
  });
});

describe("source formatting", () => {
  const run = (text: string, sel: string, f: (t: string, a: number, b: number) => ReturnType<typeof insertLink>) => {
    const from = text.indexOf(sel);
    const edit = f(text, from, from + sel.length);
    return { text: apply(text, edit), selected: apply(text, edit).slice(edit.selection.from, edit.selection.to) };
  };

  it.each([
    ["bold", "a word b", "word", "a **word** b"],
    ["italic", "a word b", "word", "a *word* b"],
    ["strike", "a word b", "word", "a ~~word~~ b"],
    ["code", "a word b", "word", "a `word` b"],
    ["bold", "a **word** b", "word", "a word b"],
    ["bold", "a **word** b", "**word**", "a word b"],
    ["italic", "a **word** b", "word", "a ***word*** b"],
    ["italic", "a ***word*** b", "word", "a **word** b"],
    ["bold", "a ***word*** b", "word", "a *word* b"],
    ["bold", "a word \nnext b", "word \nnext", "a **word** \n**next** b"]
  ] as const)("%s on %j selecting %j", (kind, text, sel, expected) => {
    const out = run(text, sel, (t, a, b) => toggleInline(t, a, b, kind));
    expect(out.text).toBe(expected);
  });

  it("keeps the wrapped text selected", () => {
    expect(run("a word b", "word", (t, a, b) => toggleInline(t, a, b, "bold")).selected).toBe("word");
  });

  it.each([
    ["one\ntwo", 1, "# one\n# two"],
    ["## one\n## two", 2, "one\ntwo"],
    ["### one\ntwo", 1, "# one\n# two"]
  ] as const)("heading %j to level %i", (text, level, expected) => {
    expect(run(text, text, (t, a, b) => setHeading(t, a, b, level)).text).toBe(expected);
  });

  it.each([
    ["bullet", "one\ntwo", "- one\n- two"],
    ["ordered", "one\n\ntwo", "1. one\n\n2. two"],
    ["task", "- one\n- two", "- [ ] one\n- [ ] two"],
    ["bullet", "- [ ] one", "- one"],
    ["bullet", "- one\n- two", "one\ntwo"],
    ["quote", "one\ntwo", "> one\n> two"],
    ["quote", "> one\n> two", "one\ntwo"]
  ] as const)("%s on %j", (kind, text, expected) => {
    expect(run(text, text, (t, a, b) => toggleBlock(t, a, b, kind)).text).toBe(expected);
  });

  it("links the selection with the url selected", () => {
    expect(run("see docs", "docs", insertLink)).toEqual({ text: "see [docs](url)", selected: "url" });
    expect(run("see https://x.test", "https://x.test", insertLink).text).toBe("see [](https://x.test)");
  });
});

describe("a link to a note inserted in the rich editor", () => {
  afterEach(() => setLinkStyle("wikilink", () => []));

  // Puts the link to `title` with `words` in place of "X" in `source`.
  function insert(source: string, title: string, words?: string) {
    const parsed = fromMarkdown(source);
    let state = createState(parsed.doc, { placeholder: "" });
    const { from, to } = find(state, "X");
    state = state.apply(state.tr.replaceWith(from, to, noteLinkNode(title, words)));
    return toMarkdown(state.doc, parsed);
  }

  it("is a wikilink by default and a Markdown link to the note's file where the workspace writes those", () => {
    // [source, title, words, as a wikilink, as a Markdown link]
    const cases: [string, string, string | undefined, string, string][] = [
      ["See X.\n", "Trip plan", undefined, "See [[Trip plan]].\n", "See [Trip plan](Projects/Trip%20plan.md).\n"],
      ["See X.\n", "Trip plan", "the plan", "See [[Trip plan|the plan]].\n", "See [the plan](Projects/Trip%20plan.md).\n"],
      ["See X.\n", "Report (2)", undefined, "See [[Report (2)]].\n", "See [Report (2)](Report%20%282%29.md).\n"],
      ["| a |\n| --- |\n| X |\n", "Trip plan", undefined, "| a |\n| --- |\n| [[Trip plan]] |\n", "| a |\n| --- |\n| [Trip plan](Projects/Trip%20plan.md) |\n"]
    ];
    const folders = (t: string) => (t === "Trip plan" ? ["Projects"] : []);
    // An edited table is written back with its columns padded.
    const unpadded = (s: string) => s.replace(/ {2,}/g, " ").replace(/-{3,}/g, "---");
    for (const [source, title, words, wiki, markdown] of cases) {
      setLinkStyle("wikilink", folders);
      expect(unpadded(insert(source, title, words)), title).toBe(wiki);
      setLinkStyle("markdown", folders);
      expect(unpadded(insert(source, title, words)), title).toBe(markdown);
    }
  });
});

describe("typing Markdown in the rich editor", () => {
  // Types `keys` at the end of `source` as the keyboard would: "\n" is
  // Enter, "\t" Tab, anything else goes through the input rules.
  function typed(keys: string, source = "") {
    const parsed = fromMarkdown(source);
    const view = new EditorView(document.createElement("div"), { state: createState(parsed.doc, { placeholder: "" }) });
    view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)));
    const press = (key: string) => view.someProp("handleKeyDown", (f) => f(view, new KeyboardEvent("keydown", { key })));
    for (const ch of keys) {
      if (ch === "\n") press("Enter");
      else if (ch === "\t") press("Tab");
      else type(view, ch);
    }
    const out = { markdown: toMarkdown(view.state.doc, parsed), doc: view.state.doc };
    view.destroy();
    return out;
  }

  it.each([
    ["task after task", "- [ ] a\n- [ ] b", "- [ ] a\n- [ ] b\n"],
    ["bullet after bullet", "- a\n- b", "- a\n- b\n"],
    ["star after star", "* a\n* b", "* a\n* b\n"],
    ["number after number", "1. a\n2. b", "1. a\n2. b\n"],
    ["task after bullet", "- a\n- [ ] b", "- a\n- [ ] b\n"],
    ["bullet after task", "- [ ] a\n- b", "- [ ] a\n- b\n"],
    ["Tab to nest", "- a\n\t- b", "- a\n  - b\n"]
  ])("takes a marker typed on a continued list item as that item's: %s", (_name, keys, markdown) => {
    expect(typed(keys).markdown).toBe(markdown);
  });

  it.each([
    ["tasks", "- [ ] a\n- [ ] b\n\nafter", "- [ ] a\n- [ ] b\n\nafter\n"],
    ["a nested list, one level", "- a\n\t- b\n\nc", "- a\n  - b\n- c\n"]
  ])("ends a list on Enter in an empty item after typed markers: %s", (_name, keys, markdown) => {
    expect(typed(keys).markdown).toBe(markdown);
  });

  it("keeps a list loose when its source had blank lines between items", () => {
    expect(typed("\nc", "- a\n\n- b\n").markdown).toBe("- a\n\n- b\n\n- c\n");
  });

  it.each([
    ["a note", "See [[Daily notes]] now", "[[Daily notes]]"],
    ["a label", "See [[Plan|the plan]] now", "[[Plan|the plan]]"],
    ["a heading", "See [[Plan#Goals]] now", "[[Plan#Goals]]"],
    ["an embed", "![[photo.png]] now", "![[photo.png]]"]
  ])("makes a typed [[link]] a link: %s", (_name, keys, raw) => {
    const { markdown, doc } = typed(keys);
    const links: string[] = [];
    doc.descendants((node) => { if (node.type === schema.nodes.wikilink) links.push(node.attrs.raw); });
    expect(links).toEqual([raw]);
    expect(markdown).toBe(`${keys}\n`);
  });

  it.each([
    ["mid-sentence", "See [the docs](https://example.com/docs) now", "the docs", "https://example.com/docs"],
    ["at the start of a line", "[Plan](plan.md) first", "Plan", "plan.md"],
    ["with spaces in the label", "a [release notes v2](https://x.io/a?b=1#c)", "release notes v2", "https://x.io/a?b=1#c"]
  ])("makes a typed [label](url) a link: %s", (_name, keys, text, href) => {
    const { markdown, doc } = typed(keys);
    const links: [string, string][] = [];
    doc.descendants((node) => { const link = node.marks.find((mk) => mk.type === schema.marks.link); if (link) links.push([node.text!, link.attrs.href]); });
    expect(links).toEqual([[text, href]]);
    expect(markdown).toBe(`${keys}\n`);
  });

  it.each([
    ["an image", "![cat](cat.png) x"],
    ["inside inline code", "`[a](b)` x"]
  ])("makes no link of a typed [label](url) in %s", (_name, keys) => {
    let linked = false;
    typed(keys).doc.descendants((node) => { if (node.marks.some((mk) => mk.type === schema.marks.link)) linked = true; });
    expect(linked).toBe(false);
  });

  it.each([
    ["mid-line", "See ![cat](cat.png) here", "cat.png", "cat"],
    ["with no alt text", "![](https://x.io/a.png) here", "https://x.io/a.png", ""]
  ])("makes a typed ![alt](src) an image: %s", (_name, keys, src, alt) => {
    const { markdown, doc } = typed(keys);
    const images: [string, string][] = [];
    doc.descendants((node) => { if (node.type === schema.nodes.image) images.push([node.attrs.src, node.attrs.alt || ""]); });
    expect(images).toEqual([[src, alt]]);
    expect(markdown).toBe(`${keys}\n`);
  });

  it.each([
    ["inside inline code", "`![a](b)` x"]
  ])("makes no image of a typed ![alt](src) %s", (_name, keys) => {
    const { markdown, doc } = typed(keys);
    let image = false;
    doc.descendants((node) => { if (node.type === schema.nodes.image) image = true; });
    expect(image).toBe(false);
    expect(markdown).toBe(`${keys}\n`);
  });

  it.each([
    ["with a language", "```js\nconst x = 1;", "```js\nconst x = 1;\n```\n"],
    ["without one", "```\nplain", "```\nplain\n```\n"],
    ["after a paragraph", "intro\n```sh\nls", "intro\n\n```sh\nls\n```\n"]
  ])("starts a code block when Enter follows a typed ``` line: %s", (_name, keys, markdown) => {
    expect(typed(keys).markdown).toBe(markdown);
  });

  it.each([
    ["header, separator, one row", "| Item | Cost |\n| --- | --- |\n| VPS | 12 |\nnext", [["Item", "Cost"], ["VPS", "12"]], ["", ""], "next"],
    ["two rows", "| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\nnext", [["a", "b"], ["1", "2"], ["3", "4"]], ["", ""], "next"],
    ["aligned columns", "| a | b |\n| :-- | --: |\n| 1 | 2 |\nnext", [["a", "b"], ["1", "2"]], ["left", "right"], "next"],
    ["after a paragraph", "Costs:\n| a |\n| --- |\n| 1 |\nnext", [["a"], ["1"]], [""], "next"],
    ["a header only, then text", "| a | b |\n| --- | --- |\nafter", [["a", "b"]], ["", ""], "after"]
  ])("makes typed table rows a table: %s", (_name, keys, rows, align, after) => {
    const { doc, markdown } = typed(keys);
    const tables = [...Array(doc.childCount).keys()].map((i) => doc.child(i)).filter((node) => node.type === schema.nodes.table);
    expect(tables).toHaveLength(1);
    expect(tables[0].children.map((row) => row.children.map((cell) => cell.textContent))).toEqual(rows);
    expect(tables[0].children.map((row) => row.child(0).attrs.header)).toEqual(rows.map((_, i) => i === 0));
    expect(tables[0].children.at(-1)!.children.map((cell) => cell.attrs.align)).toEqual(align);
    expect(doc.lastChild!.textContent).toBe(after);
    // What is saved reads back as the same table.
    expect(fromMarkdown(markdown).doc.toJSON()).toEqual(doc.toJSON());
  });

  it.each([
    ["a separator with fewer cells than the header", "| a | b |\n| --- |\nx"],
    ["a pipe row with no table above it", "| just text |\nx"]
  ])("leaves typed lines as text for %s", (_name, keys) => {
    let table = false;
    typed(keys).doc.descendants((node) => { if (node.type === schema.nodes.table) table = true; });
    expect(table).toBe(false);
  });

  it("writes the release checklist as typed", () => {
    const keys = "Before shipping v0.2 on Friday 19 Dec:\n- [ ] merge the onboarding lazy chunk\n- [ ] check the bundle stays under 650 kB\n- [ ] ask Sam to try sign in on his phone\n\nSee [[Daily notes]] and the deploy check.";
    expect(typed(keys).markdown).toBe("Before shipping v0.2 on Friday 19 Dec:\n\n- [ ] merge the onboarding lazy chunk\n- [ ] check the bundle stays under 650 kB\n- [ ] ask Sam to try sign in on his phone\n\nSee [[Daily notes]] and the deploy check.\n");
  });
});

describe("pasting into the rich editor", () => {
  // Pastes the clipboard at "|" in `source` and returns the note's Markdown.
  function pasted(source: string, clipboard: Record<string, string>, shown?: (view: EditorView) => void, keys?: KeyboardEventInit) {
    const at = source.indexOf("|");
    const parsed = fromMarkdown(source.replace("|", ""));
    const view = createView(document.createElement("div"), createState(parsed.doc, { placeholder: "" }), {
      placeholder: "", renderRaw: (s) => s, onChange: () => {}, onSelection: () => {}, onLinkKey: () => {}, onOpen: () => {}
    });
    onTestFinished(() => view.destroy());
    let pos = 0;
    view.state.doc.descendants((node, p) => { if (!pos && node.isText) { const i = parsed.source.indexOf(node.text!); if (i >= 0 && at >= i && at <= i + node.text!.length) pos = p + at - i; } });
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos || 1)));
    if (keys) view.dom.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...keys }));
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [], types: Object.keys(clipboard), getData: (t: string) => clipboard[t] ?? "" } });
    view.dom.dispatchEvent(event);
    shown?.(view);
    return toMarkdown(view.state.doc, parsed);
  }

  it("shows the first row of a pasted table without one as its header row, as it is saved", () => {
    const html = "<table><tr><td>Tent</td><td>120</td></tr><tr><td>Stove</td><td>45</td></tr></table>";
    const markdown = pasted("", { "text/html": html, "text/plain": "Tent" }, (view) => {
      expect([...view.dom.querySelectorAll("tr")].map((row) => [...row.children].map((cell) => cell.tagName))).toEqual([["TH", "TH"], ["TD", "TD"]]);
    });
    expect(fromMarkdown(markdown).doc.firstChild!.firstChild!.firstChild!.attrs.header).toBe(true);
  });

  const gdocsTable = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b"><ul><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span>First point</span></p></li></ul><br><div dir="ltr"><table><tbody><tr><td><p dir="ltr"><span style="font-weight:700;">Who</span></p></td><td><p dir="ltr"><span style="font-weight:700;">What</span></p></td></tr><tr><td><p dir="ltr"><span>Sam</span></p></td><td><p dir="ltr"><span>Lease</span></p><p dir="ltr"><span>renewal</span></p></td></tr></tbody></table></div></b>`;
  const wordList = (items: [string, number, string][]) => `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body><!--StartFragment--><p class=MsoNormal>Before<o:p></o:p></p>${items.map(([marker, level, text]) => `<p class=MsoListParagraph style='margin-left:${level * 36}pt;text-indent:-18.0pt;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='font-family:Symbol'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp; </span></span><![endif]>${text}<o:p></o:p></p>`).join("")}<p class=MsoNormal>After<o:p></o:p></p><!--EndFragment--></body></html>`;

  // (what was copied, the clipboard, the note's Markdown after the paste)
  it.each([
    ["a web page's nested list", { "text/html": "<ul><li>Clothes<ul><li>Socks</li><li>Jacket</li></ul></li><li>Food</li></ul><ol start=\"3\"><li>Book</li><li>Pack</li></ol>", "text/plain": "Clothes" }, "- Clothes\n  - Socks\n  - Jacket\n- Food\n\n3. Book\n4. Pack\n"],
    ["a web page's list with two paragraphs in an item", { "text/html": "<ul><li><p>One</p><p>more</p></li><li><p>Two</p></li></ul>", "text/plain": "One" }, "- One\n\n  more\n\n- Two\n"],
    ["a Google Docs list and table", { "text/html": gdocsTable, "text/plain": "First point" }, "- First point\n\n| **Who** | **What**      |\n| ------- | ------------- |\n| Sam     | Lease renewal |\n"],
    ["a web table without a header row", { "text/html": "<table><tr><td>Tent</td><td style=\"text-align:right\">120</td></tr><tr><td>Stove</td><td>45</td></tr></table>", "text/plain": "Tent" }, "| Tent  | 120 |\n| ----- | --: |\n| Stove | 45  |\n"],
    ["a Word bullet list", { "text/html": wordList([["·", 1, "First bullet"], ["o", 2, "Nested bullet"], ["·", 1, "Second bullet"]]), "text/plain": "Before" }, "Before\n\n- First bullet\n  - Nested bullet\n- Second bullet\n\nAfter\n"],
    ["a Word numbered list", { "text/html": wordList([["1.", 1, "One"], ["2.", 1, "Two"]]), "text/plain": "Before" }, "Before\n\n1. One\n2. Two\n\nAfter\n"],
    ["plain Markdown", { "text/plain": "## Shopping\n\n- [ ] milk\n- eggs\n  - free range\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nSome **bold** and a [link](https://example.com).\n" }, "## Shopping\n\n- [ ] milk\n- eggs\n  - free range\n\n| A   | B   |\n| --- | --- |\n| 1   | 2   |\n\nSome **bold** and a [link](https://example.com).\n"],
    ["Markdown from a code editor, with HTML that only colours it", { "text/html": "<div style=\"color: #d4d4d4;font-family: monospace\"><div><span style=\"color: #569cd6;\"># Title</span></div><div><span>- one</span></div></div>", "text/plain": "# Title\n- one" }, "# Title\n\n- one\n"]
  ])("keeps %s as Markdown", (_name, clipboard, markdown) => {
    expect(pasted("", clipboard)).toBe(markdown);
  });

  it.each([
    ["Markdown from a code editor", { "text/html": "<div style=\"color: #d4d4d4\"><div><span># Title</span></div><div><span>- one</span></div></div>", "text/plain": "# Title\n- one" }],
    ["Markdown alone", { "text/plain": "# Title\n- one" }]
  ])("pastes %s as plain text on Shift+Ctrl+V", (_name, clipboard) => {
    expect(pasted("", clipboard, undefined, { key: "V", ctrlKey: true, shiftKey: true })).toBe("\\# Title\n\n\\- one\n");
  });

  // (what was copied, the note with | at the caret, the clipboard text, the note after)
  it.each([
    ["inline Markdown into a sentence", "Say | here", "**bold** word", "Say **bold** word here"],
    ["text that is not Markdown into a sentence", "Say | here", "2 * 3 is six", "Say 2 \\* 3 is six here"],
    ["Markdown into a code block", "```\nlet x = |;\n```", "**not bold**", "```\nlet x = **not bold**;\n```"]
  ])("pastes %s", (_name, source, text, markdown) => {
    expect(pasted(source, { "text/plain": text })).toBe(markdown);
  });
});

describe("task markers", () => {
  // Each list item as its box ("☐", "☑", or "•" for none) and its first line.
  const items = (doc: Node) => {
    const out: string[] = [];
    doc.descendants((node) => {
      if (node.type === schema.nodes.list_item) out.push(`${node.attrs.checked == null ? "•" : node.attrs.checked ? "☑" : "☐"} ${node.firstChild!.textContent}`);
    });
    return out;
  };

  it.each([
    ["top level", "- [ ] x", ["☐ x"]],
    ["indented with spaces", "- [ ] a\n  - [ ] x", ["☐ a", "☐ x"]],
    ["indented with a tab", "- [ ] a\n\t- [ ] x", ["☐ a", "☐ x"]],
    ["two levels deep", "- [ ] a\n  - [ ] b\n    - [x] x", ["☐ a", "☐ b", "☑ x"]],
    ["star and plus markers", "* [ ] a\n+ [x] x", ["☐ a", "☑ x"]],
    ["nested under a bullet", "- a\n  - [ ] x", ["• a", "☐ x"]],
    ["marker written twice", "- [ ] - [ ] x", ["☐ x"]],
    ["box written twice", "- [ ] [ ] x", ["☐ x"]],
    ["ticked, marker written twice", "- [x] * [ ] x", ["☑ x"]],
    ["nested, marker written twice with a tab", "- [ ] a\n\t- [ ] -\t[ ] x", ["☐ a", "☐ x"]]
  ])("reads a task item: %s", (_name, source, expected) => {
    expect(items(fromMarkdown(source).doc)).toEqual(expected);
  });

  it("leaves a marker later in a task's text as text", () => {
    expect(items(fromMarkdown("- [ ] see - [ ] below").doc)).toEqual(["☐ see - [ ] below"]);
  });

  it("saves a task stored with its marker twice with it once, leaving the rest as written", () => {
    const source = "Release checklist\n\n* [ ] - [ ] check the bundle\n  * [ ] - [ ] ask Sam\n\n```\n- [ ] - [ ] kept in code\n```\n";
    const parsed = fromMarkdown(source);
    expect(toMarkdown(parsed.doc, parsed)).toBe("Release checklist\n\n* [ ] check the bundle\n  * [ ] ask Sam\n\n```\n- [ ] - [ ] kept in code\n```\n");
  });
});

describe("image size and alignment", () => {
  // Each block's alignment and each image's size as the editor reads them.
  function shape(doc: Node) {
    const out: string[] = [];
    doc.descendants((node) => {
      if (node.attrs.align) out.push(`${node.type.name} ${node.attrs.align}`);
      if (node.type === schema.nodes.image) out.push(`image ${node.attrs.alt ?? ""} ${node.attrs.width ?? "-"}x${node.attrs.height ?? "-"}`);
    });
    return out;
  }

  it.each<[string, string, string[]]>([
    ["a plain image", "![cat](cat.png)\n", ["image cat -x-"]],
    ["an image with a width", "![cat|300](cat.png)\n", ["image cat 300x-"]],
    ["an image with a width and height", "![a cat|300x200](cat.png \"Tom\")\n", ["image a cat 300x200"]],
    ["a sized image without alt text", "![|300](cat.png)\n", ["image  300x-"]],
    ["an image in a list", "- ![cat|300](cat.png)\n- two\n", ["image cat 300x-"]],
    ["an image in a table", "| pic |\n| --- |\n| ![cat\\|300](cat.png) |\n", ["image cat 300x-"]],
    ["an Obsidian embed", "![[photo.png|300]]\n", []],
    ["a centred heading", "<div align=\"center\">\n\n# Title\n\n</div>\n\nbody\n", ["heading center"]],
    ["a right-aligned embed", "<div align=\"right\">\n\n![[photo.png|300]]\n\n</div>\n", ["paragraph right"]],
    ["a justified paragraph", "<div align=\"justify\">\n\nlong **text**\n\n</div>\n", ["paragraph justify"]],
    ["two blocks in one wrapper", "<div align=\"center\">\n\n## A\n\nb\n\n</div>\n", ["heading center", "paragraph center"]],
    ["a wrapper in a column", "%% col-start %%\n\n%% col-break %%\n\n<div align=\"center\">\n\nleft\n\n</div>\n\n%% col-break %%\n\nright\n\n%% col-end %%\n", ["paragraph center"]],
    // Not wrappers: the lines read as they always have.
    ["a wrapper without blank lines", "<div align=\"center\">\ntext\n</div>\n", []],
    ["a wrapper around a list", "<div align=\"center\">\n\n- item\n\n</div>\n", []],
    ["a wrapper with text right after it", "<div align=\"center\">\n\ntext\n\n</div>\nmore\n", []],
    ["an unknown alignment", "<div align=\"middle\">\n\ntext\n\n</div>\n", []],
    ["a wrapper in a quote", "> <div align=\"center\">\n>\n> text\n>\n> </div>\n", []],
    ["a wrapper in code", "```\n<div align=\"center\">\n\ntext\n\n</div>\n```\n", []],
    ["a bare number as alt text", "![300](cat.png)\n", ["image 300 -x-"]]
  ])("reads %s and writes it back unchanged", (_name, source, expected) => {
    const parsed = fromMarkdown(source);
    expect(shape(parsed.doc)).toEqual(expected);
    expect(toMarkdown(parsed.doc, parsed)).toBe(source);
  });

  it.each<[string, string, string, Format, string]>([
    ["centres a paragraph", "intro\n\nnext\n", "intro", "center", "<div align=\"center\">\n\nintro\n\n</div>\n\nnext\n"],
    ["keeps a blank line after a centred heading", "# Plan\nbody\n", "Plan", "center", "<div align=\"center\">\n\n# Plan\n\n</div>\n\nbody\n"],
    ["aligns left by taking the wrapper away", "<div align=\"center\">\n\nintro\n\n</div>\n", "intro", "left", "intro\n"],
    ["keeps the wrapper of an edited block", "<div align=\"right\">\n\nintro\n\n</div>\n", "intro", "bold", "<div align=\"right\">\n\n**intro**\n\n</div>\n"],
    ["keeps the alignment when a paragraph becomes a heading", "<div align=\"center\">\n\nintro\n\n</div>\n", "intro", "h2", "<div align=\"center\">\n\n## intro\n\n</div>\n"],
    ["leaves a list item as it is", "- item\n", "item", "center", "- item\n"]
  ])("%s", (_name, source, text, f, expected) => {
    const out = format(source, text, f);
    expect(out).toBe(expected);
    const again = fromMarkdown(out);
    expect(toMarkdown(again.doc, again)).toBe(out);
  });

  it("undoes an alignment in one step", () => {
    const { view, parsed } = viewAt("one\n\ntwo\n", "one");
    command("center")(view.state, view.dispatch);
    expect(toMarkdown(view.state.doc, parsed)).toBe("<div align=\"center\">\n\none\n\n</div>\n\ntwo\n");
    undo(view.state, view.dispatch);
    expect(toMarkdown(view.state.doc, parsed)).toBe("one\n\ntwo\n");
    view.destroy();
  });

  it("takes Ctrl+Shift+R in the editor even where nothing can be aligned, so the page does not reload", () => {
    const { view } = viewAt("```\ncode\n```\n", "code");
    const key = new KeyboardEvent("keydown", { key: "R", code: "KeyR", keyCode: 82, ctrlKey: true, shiftKey: true });
    expect(view.someProp("handleKeyDown", (f) => f(view, key))).toBe(true);
    view.destroy();
  });

  it.each<[string, string, number | null, string]>([
    ["sizes an image", "![cat](cat.png)\n", 240, "![cat|240](cat.png)\n"],
    ["replaces a width and height with the new width", "![cat|300x200](cat.png)\n", 240, "![cat|240](cat.png)\n"],
    ["goes back to the image's own size", "![cat|300](cat.png)\n", null, "![cat](cat.png)\n"],
    ["escapes the bar in a table", "| pic |\n| --- |\n| ![cat](cat.png) |\n", 240, "| pic                  |\n| -------------------- |\n| ![cat\\|240](cat.png) |\n"]
  ])("%s", (_name, source, width, expected) => {
    const parsed = fromMarkdown(source);
    let state = createState(parsed.doc, { placeholder: "" });
    let at = -1;
    state.doc.descendants((node, pos) => { if (node.type === schema.nodes.image) at = pos; });
    const image = state.doc.nodeAt(at)!;
    state = state.apply(state.tr.setNodeMarkup(at, undefined, { ...image.attrs, width, height: null }));
    expect(toMarkdown(state.doc, parsed)).toBe(expected);
  });

  it.each<[string, number | null, string]>([
    ["![[photo.png]]", 240, "![[photo.png|240]]"],
    ["![[photo.png|300]]", 240, "![[photo.png|240]]"],
    ["![[photo.png|a dog|300x200]]", 240, "![[photo.png|a dog|240]]"],
    ["![[photo.png|a dog]]", 240, "![[photo.png|a dog|240]]"],
    ["![[photo.png\\|300]]", 240, "![[photo.png\\|240]]"],
    ["![[photo.png|300]]", null, "![[photo.png]]"]
  ])("sizes the embed %s", (raw, width, expected) => {
    expect(embedWithWidth(raw, width)).toBe(expected);
  });
});

import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
import { Fragment, Schema, type Node, type NodeSpec } from "prosemirror-model";
import { MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer, schema as base, type MarkdownSerializerState } from "prosemirror-markdown";
import { parseAnyRef, referenceMarkdown } from "../references";
import { linkText, noteLinkParts } from "../note_links";
import { BREAK, END, FENCE, START, marker, regions, skipFence, type Marker } from "../columns";
import { calloutHeader, calloutType, isCalloutKind } from "../callout";
import { imageSize, sizeText } from "../image_size";
import { listText } from "../live_list";
import { DRAWING, drawingBlock, isDrawing } from "../drawing/block";

// Markdown to and from the rich editor's document. A page body is cut into
// its blocks and each block remembers the text it came from; a block the
// user has not touched is written back as that exact text, wherever it has
// been moved to, so editing or dragging only rewrites what changed. The
// blocks are the top-level ones, the blocks of each column of a layout and
// the blocks of a quote or callout that is itself such a block. Syntax the
// editor has no node for (tables, HTML) becomes a `raw` block that shows
// rendered and is edited in source mode.

const cellAlign = (value: string | null | undefined) => (value && /^(left|center|right)$/.test(value) ? value : "");
const isMarker = (line: string | undefined, kind: Marker["kind"]): line is string => !!line && !line.includes("\n") && marker(line)?.kind === kind;
const isPlainLine = (line: string) => !marker(line) && !FENCE.test(line);
// Pasted HTML can carry any label; only one a footnote can have is kept.
const footnoteLabel = (label: string | undefined) => (label && /^[^\]\s]+$/.test(label) ? { label } : false);

// A list copied from this editor says whether it is tight; one from a web
// page or a document is, unless an item holds more than one paragraph.
const pastedTight = (dom: HTMLElement) => {
  const said = dom.getAttribute("data-tight");
  if (said != null) return said !== "false";
  return ![...dom.children].some((li) => li.querySelectorAll(":scope > p").length > 1);
};

// Pasted HTML can carry any text as a live list's; it must be one list.
function pastedList(source: string): { source: string } | false {
  const list = fromMarkdown(source).doc.firstChild;
  return list?.type.name === "live_list" && list.attrs.source === source && { source };
}

// A paragraph or heading on the page or in a column may be aligned. Its
// Markdown is wrapped in `<div align="…">` with blank lines inside, so the
// text stays Markdown: GitHub aligns it, Obsidian shows it unaligned.
export type Align = "" | "left" | "center" | "right" | "justify";
const ALIGN_OPEN = /^<div align="(left|center|right|justify)">[ \t]*$/;
const ALIGN_CLOSE = /^<\/div>[ \t]*$/;
const alignAttrs = (align: string) => (align ? { "data-align": align, style: `text-align: ${align}` } : {});

const nodes = base.spec.nodes
  .update("paragraph", {
    ...base.spec.nodes.get("paragraph")!,
    attrs: { align: { default: "" } },
    toDOM: (node) => ["p", alignAttrs(node.attrs.align), 0]
  } as NodeSpec)
  // Links may sit in a heading; a Markdown heading is one line, so no break.
  // `indent` is the spaces before its `#`: Capture writes one, so that the
  // line doesn't end the Journal section (see entryText).
  .update("heading", {
    ...base.spec.nodes.get("heading")!,
    content: "(text | image | wikilink | reference | footnote_ref)*",
    attrs: { level: { default: 1 }, align: { default: "" }, indent: { default: "" } },
    parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({ tag: `h${level}`, getAttrs: (dom) => ({ level, indent: /^ {1,3}$/.exec((dom as HTMLElement).getAttribute("data-indent") ?? "")?.[0] ?? "" }) })),
    toDOM: (node) => [`h${node.attrs.level}`, { ...alignAttrs(node.attrs.align), ...(node.attrs.indent ? { "data-indent": node.attrs.indent } : {}) }, 0]
  } as NodeSpec)
  // `width` and `height` are Obsidian's size after the alt text.
  .update("image", {
    ...base.spec.nodes.get("image")!,
    attrs: { src: {}, alt: { default: null }, title: { default: null }, width: { default: null }, height: { default: null } },
    toDOM: (node) => ["img", { src: node.attrs.src, alt: node.attrs.alt, title: node.attrs.title, width: node.attrs.width, height: node.attrs.height }]
  } as NodeSpec)
  .update("bullet_list", {
    ...base.spec.nodes.get("bullet_list")!,
    attrs: { tight: { default: false }, bullet: { default: "-" } },
    parseDOM: [{ tag: "ul", getAttrs: (dom) => ({ tight: pastedTight(dom as HTMLElement) }) }],
    toDOM: (node) => ["ul", { "data-tight": String(node.attrs.tight) }, 0]
  } as NodeSpec)
  // `delim` is the `.` or `)` after the numbers.
  .update("ordered_list", {
    ...base.spec.nodes.get("ordered_list")!,
    attrs: { ...base.spec.nodes.get("ordered_list")!.attrs, delim: { default: "." } },
    parseDOM: [{ tag: "ol", getAttrs: (dom) => {
      const el = dom as HTMLElement;
      return { order: el.hasAttribute("start") ? Number(el.getAttribute("start")) || 1 : 1, tight: pastedTight(el) };
    } }],
    toDOM: (node) => ["ol", { start: node.attrs.order === 1 ? null : node.attrs.order, "data-tight": String(node.attrs.tight) }, 0]
  } as NodeSpec)
  .update("list_item", {
    ...base.spec.nodes.get("list_item")!,
    attrs: { checked: { default: null } },
    toDOM: (node) => node.attrs.checked == null ? ["li", 0] : ["li", { class: "todo", "data-checked": String(node.attrs.checked) }, 0]
  } as NodeSpec)
  .addToEnd("wikilink", {
    inline: true, group: "inline", atom: true, selectable: true,
    attrs: { raw: {} },
    toDOM: (node) => ["span", { class: "wikilink", "data-wiki": wikiTarget(node.attrs.raw), "data-raw": node.attrs.raw, ...(String(node.attrs.raw).startsWith("!") ? { "data-embed": "" } : {}) }, wikiLabel(node.attrs.raw)],
    // A copied link keeps its alias.
    parseDOM: [{ tag: "span[data-wiki]", getAttrs: (dom) => {
      const { raw, wiki } = (dom as HTMLElement).dataset;
      return { raw: raw && /^!?\[\[[^\]\n]+\]\]$/.test(raw) ? raw : `[[${wiki}]]` };
    } }]
  })
  // A reference to an extension's record, kept as the Markdown it came from;
  // the editor shows the record's current name in its place.
  .addToEnd("reference", {
    inline: true, group: "inline", atom: true, selectable: true,
    attrs: { raw: {}, href: {}, label: {} },
    toDOM: (node) => ["a", { class: "ref", "data-ref": node.attrs.href.replace(/^aquamarine:/, ""), "data-label": node.attrs.label, "data-raw": node.attrs.raw }, node.attrs.label],
    parseDOM: [{
      tag: "a[data-ref]",
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        const href = `aquamarine:${el.dataset.ref}`;
        // Pasted HTML can carry any data-ref; only a real address may be
        // written back into the Markdown.
        const ref = parseAnyRef(href);
        if (!ref) return false;
        const label = (el.dataset.label || el.textContent || "").replace(/[\n\r]+/g, " ");
        // A copied link keeps the formatting of its words.
        const raw = el.dataset.raw ?? "";
        const m = REFERENCE.exec(raw);
        return { raw: m?.[0] === raw && m[2] === href ? raw : referenceMarkdown("", label, ref.extensionId, ref.recordId), href, label };
      }
    }]
  })
  // `[^label]`. The editor shows it by its number (see footnotes.ts).
  .addToEnd("footnote_ref", {
    inline: true, group: "inline", atom: true, selectable: true,
    attrs: { label: {} },
    toDOM: (node) => ["sup", { class: "footnote-ref", "data-footnote": node.attrs.label }, node.attrs.label],
    parseDOM: [{ tag: "sup[data-footnote]", getAttrs: (dom) => footnoteLabel((dom as HTMLElement).dataset.footnote) }]
  })
  // `[^label]: text`, with the blocks indented under it.
  .addToEnd("footnote_def", {
    group: "block", content: "block+", defining: true,
    attrs: { label: {} },
    toDOM: (node) => ["div", { class: "footnote-def", "data-footnote": node.attrs.label },
      ["span", { class: "footnote-label", contenteditable: "false" }, node.attrs.label], ["div", { class: "footnote-body" }, 0]],
    parseDOM: [{ tag: "div.footnote-def", contentElement: ".footnote-body", getAttrs: (dom) => footnoteLabel((dom as HTMLElement).dataset.footnote) }]
  })
  .addToEnd("raw", {
    group: "block", atom: true, selectable: true, defining: true,
    attrs: { source: {} },
    toDOM: () => ["div", { class: "raw-block" }]
  })
  // A live list (../live_list.ts), as its Markdown. It stands on the page or
  // in a column; one in a quote, callout or list item is a callout.
  .addToEnd("live_list", {
    group: "layout", atom: true, selectable: true, defining: true,
    attrs: { source: {} },
    leafText: (node) => node.attrs.source,
    toDOM: (node) => {
      const list = listText(node.attrs.source);
      return ["div", { class: "live-list", "data-source": node.attrs.source }, ["p", list?.heading ?? ""], ["ul", ...(list ? [list.source, ...list.lines.map((l) => l.words ?? l.raw)] : []).map((words) => ["li", words])]];
    },
    parseDOM: [{ tag: "div.live-list[data-source]", getAttrs: (dom) => pastedList((dom as HTMLElement).dataset.source!) }]
  })
  // A drawing (drawing/note_text.ts), by the text between its fences, which
  // stays as it is when it can't be read.
  .addToEnd("drawing", {
    group: "block", atom: true, selectable: true, defining: true,
    attrs: { source: {} },
    leafText: (node: Node) => drawingBlock(node.attrs.source),
    toDOM: (node) => ["pre", { "data-params": DRAWING }, ["code", node.attrs.source]],
    parseDOM: [{ tag: `pre[data-params="${DRAWING}"]`, priority: 60, getAttrs: (dom) => {
      const source = (dom as HTMLElement).textContent ?? "";
      return isDrawing(DRAWING, source) && { source };
    } }]
  })
  // A GFM table. The first row is the header row; `align` is a column's
  // alignment, read from its header cell.
  .addToEnd("table", {
    group: "block", content: "table_row+", isolating: true,
    toDOM: () => ["table", ["tbody", 0]],
    parseDOM: [{ tag: "table" }]
  })
  .addToEnd("table_row", {
    content: "table_cell+",
    toDOM: () => ["tr", 0],
    parseDOM: [{ tag: "tr" }]
  })
  .addToEnd("table_cell", {
    content: "inline*", isolating: true,
    attrs: { header: { default: false }, align: { default: "" } },
    toDOM: (node) => [node.attrs.header ? "th" : "td", node.attrs.align ? { style: `text-align: ${node.attrs.align}` } : {}, 0],
    parseDOM: ["th", "td"].map((tag) => ({ tag, getAttrs: (dom: HTMLElement) => ({ header: tag === "th", align: cellAlign(dom.style.textAlign) }) }))
  })
  // `> [!kind] title`. The kind is kept as written, `|metadata` included,
  // and the title as its Markdown source.
  .addToEnd("callout", {
    group: "block", content: "block+", defining: true,
    attrs: { kind: { default: "note" }, fold: { default: "" }, title: { default: "" } },
    toDOM: (node) => ["div", {
      class: "callout", "data-callout": calloutType(String(node.attrs.kind)),
      "data-kind": node.attrs.kind, "data-fold": node.attrs.fold, "data-title": node.attrs.title
    }, 0],
    parseDOM: [{
      tag: "div.callout",
      getAttrs: (dom) => {
        const { kind, callout, fold, title } = (dom as HTMLElement).dataset;
        return {
          kind: [kind, callout].find((k) => isCalloutKind(k || "")) ?? "note",
          fold: fold === "+" || fold === "-" ? fold : "",
          title: (title ?? "").replace(/[\n\r]+/g, " ").trim()
        };
      }
    }]
  })
  // A column layout (see columns.ts). `head` is the `col-start` line with
  // any lines before the first column, `tail` the `col-end` line and
  // `marker` a column's `col-break` line, all as written. A layout stands
  // only on the page or in a column: the lines of a quote, callout or list
  // item hold no layout.
  .addToEnd("columns", {
    group: "layout", content: "column+", isolating: true, defining: true,
    attrs: { head: { default: START }, tail: { default: END } },
    toDOM: (node) => ["div", { class: "note-columns", "data-head": node.attrs.head, "data-tail": node.attrs.tail }, 0],
    parseDOM: [{
      tag: "div.note-columns",
      getAttrs: (dom) => {
        const { head, tail } = (dom as HTMLElement).dataset;
        const [first, ...rest] = (head ?? "").split("\n");
        // Pasted HTML can carry any text here; it must not end the layout
        // or open code that would swallow the markers after it.
        const headOk = isMarker(first, "start") && rest.every(isPlainLine);
        return { head: headOk ? head : START, tail: isMarker(tail, "end") ? tail : END };
      }
    }]
  })
  .addToEnd("column", {
    content: "(block | layout)+", isolating: true,
    // `refs` holds the link definitions of a column that has no block.
    attrs: { marker: { default: BREAK }, refs: { default: "" } },
    toDOM: (node) => ["div", { class: "note-column", "data-marker": node.attrs.marker, ...(node.attrs.refs ? { "data-refs": node.attrs.refs } : {}) }, 0],
    parseDOM: [{
      tag: "div.note-column",
      getAttrs: (dom) => {
        const { marker: line, refs } = (dom as HTMLElement).dataset;
        const lines = (refs ?? "").split("\n");
        const refsOk = REF.test(lines[0]) && lines.every(isPlainLine);
        return { marker: isMarker(line, "break") ? line : BREAK, refs: refsOk ? refs : "" };
      }
    }]
  })
  .update("doc", { ...base.spec.nodes.get("doc")!, content: "(block | layout)+" });

const marks = base.spec.marks
  .addToEnd("strike", {
    toDOM: () => ["del", 0],
    parseDOM: [{ tag: "del" }, { tag: "s" }, { style: "text-decoration=line-through" }]
  })
  .addToEnd("highlight", { toDOM: () => ["mark", 0], parseDOM: [{ tag: "mark" }] });

export const schema = new Schema({ nodes, marks });

// A link to the note titled `title` as the rich editor holds it: a
// wikilink node, or text with a link mark where the workspace writes
// Markdown links.
export function noteLinkNode(title: string, text?: string) {
  const { markdown, link } = noteLinkParts(title, text);
  return link ? schema.text(link.text, [schema.marks.link.create({ href: link.href })]) : schema.nodes.wikilink.create({ raw: markdown });
}

export function wikiTarget(raw: string) {
  const inner = raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  const bar = inner.indexOf("|");
  // In a table cell the alias's bar is escaped: `[[Title\|alias]]`.
  const title = bar > 0 && inner[bar - 1] === "\\" ? inner.slice(0, bar - 1) : inner.split("|")[0];
  return title.split("#")[0].trim();
}

export function wikiLabel(raw: string) {
  const inner = raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  const bar = inner.indexOf("|");
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : "";
  if (alias) return alias;
  const heading = (bar >= 0 ? inner.slice(0, bar) : inner).split("#").slice(1).join("#").trim();
  return heading ? `${linkText(wikiTarget(raw))}#${heading}` : linkText(wikiTarget(raw));
}

function wikilinks(md: MarkdownIt) {
  md.inline.ruler.before("link", "wikilink", (state: StateInline, silent: boolean) => {
    const m = state.src.slice(state.pos).match(/^!?\[\[[^\]\n]+\]\]/);
    if (!m) return false;
    if (!silent) state.push("wikilink", "", 0).content = m[0];
    state.pos += m[0].length;
    return true;
  });
}

const REFERENCE = /^\[((?:\\.|[^[\]\\\n])+)\]\((aquamarine:[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64})\)/;

function references(md: MarkdownIt) {
  md.inline.ruler.before("link", "reference", (state: StateInline, silent: boolean) => {
    const m = state.src.slice(state.pos, state.posMax).match(REFERENCE);
    if (!m) return false;
    if (!silent) {
      const tok = state.push("reference", "", 0);
      tok.content = m[0];
      // The editor shows the words without their formatting.
      const label = state.md.parseInline(m[1], {}).flatMap((t) => t.children ?? []).map((t) => t.content).join("");
      tok.meta = { href: m[2], label: label || m[1] };
    }
    state.pos += m[0].length;
    return true;
  });
}

// Obsidian's `==highlight==`, with Markdown allowed inside.
function highlights(md: MarkdownIt) {
  md.inline.ruler.before("emphasis", "highlight", (state: StateInline, silent: boolean) => {
    const m = state.src.slice(state.pos, state.posMax).match(/^==([^=\n]+)==/);
    if (!m) return false;
    if (!silent) {
      const max = state.posMax;
      state.push("mark_open", "mark", 1);
      state.pos += 2;
      state.posMax = state.pos + m[1].length;
      state.md.inline.tokenize(state);
      state.posMax = max;
      state.push("mark_close", "mark", -1);
    }
    state.pos += silent ? m[0].length : 2;
    return true;
  });
}

// Footnotes as aquamarine-core reads them: `[^label]` refers to a note and
// `[^label]: text` at the start of a line defines one. The note holds the
// blocks after the colon and those indented four columns under it, blank
// lines between included, as a list item holds its blocks.
const FOOTNOTE_REF = /^\[\^([^\]\s]+)\]/;
const FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:/;

function footnotes(md: MarkdownIt) {
  md.block.ruler.before("reference", "footnote_def", (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const start = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const m = FOOTNOTE_DEF.exec(state.src.slice(start, max));
    if (!m) return false;
    if (silent) return true;
    const open = state.push("footnote_def_open", "", 1);
    open.meta = { label: m[1] };
    // The first line is read from after the colon, at the note's indent.
    const saved = { bMark: state.bMarks[startLine], tShift: state.tShift[startLine], sCount: state.sCount[startLine], parentType: state.parentType };
    const after = start + m[0].length;
    const initial = state.sCount[startLine] + m[0].length;
    let pos = after;
    let offset = initial;
    for (; pos < max; pos++) {
      const ch = state.src[pos];
      if (ch === "\t") offset += 4 - (offset % 4);
      else if (ch === " ") offset++;
      else break;
    }
    state.bMarks[startLine] = after;
    state.tShift[startLine] = pos - after;
    state.sCount[startLine] = offset - initial;
    state.blkIndent += 4;
    if (state.sCount[startLine] < state.blkIndent) state.sCount[startLine] += state.blkIndent;
    state.parentType = "footnote" as StateBlock["parentType"];
    state.md.block.tokenize(state, startLine, endLine);
    state.blkIndent -= 4;
    state.bMarks[startLine] = saved.bMark;
    state.tShift[startLine] = saved.tShift;
    state.sCount[startLine] = saved.sCount;
    state.parentType = saved.parentType;
    if (state.line <= startLine) state.line = startLine + 1;
    let end = state.line;
    while (end > startLine + 1 && state.isEmpty(end - 1)) end--;
    open.map = [startLine, end];
    state.push("footnote_def_close", "", -1);
    return true;
  }, { alt: ["paragraph", "reference"] });
  md.inline.ruler.before("link", "footnote_ref", (state: StateInline, silent: boolean) => {
    const m = FOOTNOTE_REF.exec(state.src.slice(state.pos, state.posMax));
    if (!m) return false;
    if (!silent) state.push("footnote_ref", "", 0).meta = { label: m[1] };
    state.pos += m[0].length;
    return true;
  });
}

function drawings(md: MarkdownIt) {
  md.core.ruler.after("block", "drawing", (state) => {
    for (const tok of state.tokens) if (tok.type === "fence" && isDrawing(tok.info, tok.content)) tok.type = "drawing";
  });
}

const tokenizer = MarkdownIt("commonmark", { html: false }).enable(["strikethrough", "table"]).use(wikilinks).use(references).use(highlights).use(footnotes).use(drawings);

const parser = new MarkdownParser(schema, tokenizer, {
  ...defaultMarkdownParser.tokens,
  bullet_list: { block: "bullet_list", getAttrs: (tok: Token, tokens: Token[], i: number) => ({ tight: tight(tokens, i), bullet: tok.markup || "-" }) },
  ordered_list: { block: "ordered_list", getAttrs: (tok: Token, tokens: Token[], i: number) => ({ order: Number(tok.attrGet("start")) || 1, tight: tight(tokens, i), delim: tok.markup || "." }) },
  s: { mark: "strike" },
  mark: { mark: "highlight" },
  image: { node: "image", getAttrs: (tok: Token) => {
    const alt = (tok.children ?? []).map((c) => c.content).join("");
    const size = imageSize(alt, false);
    return { src: tok.attrGet("src"), title: tok.attrGet("title") || null, alt: (size ? size.alt : alt) || null, width: size?.width ?? null, height: size?.height ?? null };
  } },
  wikilink: { node: "wikilink", noCloseToken: true, getAttrs: (tok: Token) => ({ raw: tok.content }) },
  reference: { node: "reference", noCloseToken: true, getAttrs: (tok: Token) => ({ raw: tok.content, ...tok.meta }) },
  footnote_ref: { node: "footnote_ref", noCloseToken: true, getAttrs: (tok: Token) => ({ label: tok.meta.label }) },
  footnote_def: { block: "footnote_def", getAttrs: (tok: Token) => ({ label: tok.meta.label }) },
  drawing: { node: "drawing", getAttrs: (tok: Token) => ({ source: tok.content.replace(/\n$/, "") }) },
  table: { block: "table" },
  thead: { ignore: true },
  tbody: { ignore: true },
  tr: { block: "table_row" },
  th: { block: "table_cell", getAttrs: (tok: Token) => ({ header: true, align: cellAlign(tok.attrGet("style")?.replace(/^text-align:\s*/, "")) }) },
  td: { block: "table_cell", getAttrs: (tok: Token) => ({ align: cellAlign(tok.attrGet("style")?.replace(/^text-align:\s*/, "")) }) }
});
// Line breaks inside a paragraph stay line breaks, so an edited paragraph
// keeps its lines. The parser has no option for this; its default handler
// turns them into spaces.
(parser as unknown as { tokenHandlers: Record<string, (state: { addText(t: string): void }) => void> }).tokenHandlers.softbreak = (state) => state.addText("\n");

function tight(tokens: Token[], i: number) {
  while (++i < tokens.length) if (tokens[i].type !== "list_item_open") return tokens[i].hidden;
  return false;
}

// Writes text that is already Markdown, one line at a time, so each line
// gets the prefix of the quote or list it is in.
function writeLines(state: MarkdownSerializerState, text: string) {
  // The serializer's types leave out the text written so far and the prefix.
  const s = state as MarkdownSerializerState & { out: string; delim: string };
  text.replace(/\n+$/, "").split("\n").forEach((line, i) => {
    if (i) s.out += "\n";
    if (line) s.write(line);
    else if (i) s.out += s.delim.trimEnd();
  });
}

// Whether a block in `parent` keeps its alignment when written: only the
// page's and the columns' blocks are read from `<div align>`.
export const alignsIn = (parent: Node) => parent.type === schema.topNodeType || parent.type === schema.nodes.column;

function writeAligned(state: MarkdownSerializerState, node: Node, parent: Node) {
  const { align } = node.attrs;
  if (!align || !alignsIn(parent)) return false;
  const plain = node.type.create({ ...node.attrs, align: "" }, node.content, node.marks);
  const text = serializer.serialize(schema.topNodeType.create(null, plain), { tightLists: false }).replace(/\n+$/, "");
  writeLines(state, `<div align="${align}">\n\n${text}\n\n</div>`);
  state.closeBlock(node);
  return true;
}

const trimBlankLines = (text: string) => text.replace(/^([ \t]*\n)+/, "").replace(/(\n[ \t]*)+$/, "");

const isEmptyParagraph = (node: Node) => node.type === schema.nodes.paragraph && !node.content.size;

export const isList = (node: Node) => node.type === schema.nodes.bullet_list || node.type === schema.nodes.ordered_list;
const listKind = (list: Node) => (list.type === schema.nodes.ordered_list ? `ordered ${list.attrs.delim}` : `bullet ${list.attrs.bullet || "-"}`);

// The Markdown of the blocks in a quote or callout, each line after its
// `>`. A block written from its remembered text keeps the `>` it had.
function quoteLines(node: Node): string {
  const level = joinBlocks(node.children);
  const text = level.out.replace(/\n+$/, "");
  if (!text) return "";
  const lines = text.split("\n");
  const prefix: string[] = lines.map((line) => (line ? "> " : ">"));
  for (const { at, group } of level.spans) {
    const first = level.out.slice(0, at).split("\n").length - 1;
    group.prefixes?.forEach((p, i) => { if (first + i < lines.length) prefix[first + i] = p; });
  }
  return lines.map((line, i) => prefix[i] + line).join("\n");
}

// A callout's first line: the one it was written with while that still
// says its type, fold and title.
function titleLine(node: Node): string {
  const { kind, fold, title } = node.attrs;
  for (const child of node.children) {
    const written = writing?.groups.get(child)?.parent?.title;
    const h = written ? calloutLine(written) : null;
    if (h && h.kind === kind && h.fold === fold && h.title.trim() === title) return written!;
  }
  return `> [!${kind}]${fold}${title ? ` ${title}` : ""}`;
}

// An item's text with another bullet or number, its other lines indented to
// match, or null when a line of it is not indented as far as its first.
function withMarker(text: string, mark: string): string | null {
  const lines = text.split("\n");
  const m = lines[0].match(/^( {0,3})(?:\d+[.)]|[-*+])( {1,4}(?=\S)|$)/);
  if (!m) return null;
  const width = m[0].length + (m[2] ? 0 : 1);
  const head = `${m[1]}${mark}${m[2] || ""}`;
  const rest = lines.slice(1);
  if (rest.some((line) => line.trim() && !line.startsWith(" ".repeat(width)))) return null;
  const indent = " ".repeat(head.length + (m[2] ? 0 : 1));
  return [head + lines[0].slice(m[0].length), ...rest.map((line) => (line.trim() ? indent + line.slice(width) : line))].join("\n");
}

// The Markdown of a list's items, each from its remembered text when it has
// one that fits this list, or null when no item has.
function itemTexts(list: Node): string | null {
  if (!writing) return null;
  const { items, usedItems } = writing;
  const kind = listKind(list);
  const ordered = list.type === schema.nodes.ordered_list;
  const marker = ordered ? /^( {0,3}\d+)[.)]/ : /^( {0,3})[-*+]/;
  const sign = kind.slice(kind.indexOf(" ") + 1);
  // An item's text as an item of this list, or null when it cannot be one.
  const fitted = (m: ItemMemory, text: string, i: number) => {
    if (m.kind === kind) return text;
    // Another bullet or delimiter is one character too, so no indent changes.
    if (m.kind.split(" ")[0] === kind.split(" ")[0]) return marker.test(text) ? text.replace(marker, `$1${sign}`) : null;
    return withMarker(text, ordered ? `${list.attrs.order + i}${sign}` : sign);
  };
  const texts: string[] = [];
  const memory = list.children.map((item, i) => {
    const m = items.get(item);
    let text = m && !usedItems.has(m) ? fitted(m, m.text, i) : null;
    if (text != null) {
      texts[i] = text;
      return m!;
    }
    const held = item.firstChild ? items.get(item.firstChild) : undefined;
    if (!held || usedItems.has(held)) return null;
    usedItems.add(held);
    const around = aroundLists(item, held);
    text = around == null ? null : fitted(held, around, i);
    if (text == null) {
      usedItems.delete(held);
      return null;
    }
    texts[i] = text;
    return held;
  });
  if (!memory.some(Boolean)) return null;
  // Numbers are put back in order only in a list that was written in order.
  const renumber = ordered && memory.every((m) => !m || !m.kind.startsWith("ordered") || m.sequential);
  let out = "";
  list.forEach((item, _, i) => {
    const m = memory[i];
    if (m) usedItems.add(m);
    const number = ordered ? list.attrs.order + i : 0;
    let text = m ? texts[i] : serializer.serialize(schema.topNodeType.create(null, list.type.create(ordered ? { ...list.attrs, order: number } : list.attrs, item)), { tightLists: false });
    // A number of another length would change the indent the item's other lines need.
    if (renumber) text = text.replace(/^( {0,3})(\d+)(?=[.)])/, (all, indent: string, written: string) => (String(number).length === written.length ? indent + number : all));
    const next = memory[i + 1];
    const sep = m && next && next.owner === m.owner && next.index === m.index + 1 ? m.sep : list.attrs.tight ? "\n" : "\n\n";
    out += text + (i + 1 < list.childCount ? sep : "");
  });
  return out;
}

// A list in an item of a tight list follows the item's text without a blank
// line, as the serializer's own list writer has it.
function afterItemText(state: MarkdownSerializerState) {
  const s = state as unknown as { inTightList: boolean; flushClose(size: number): void };
  if (s.inTightList) s.flushClose(1);
}

const serializer = new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  bullet_list(state, node) {
    const text = itemTexts(node);
    if (text == null) return state.renderList(node, "  ", () => `${node.attrs.bullet || "-"} `);
    afterItemText(state);
    writeLines(state, text);
    state.closeBlock(node);
  },
  ordered_list(state, node) {
    const text = itemTexts(node);
    if (text == null) {
      const start = node.attrs.order || 1;
      const width = String(start + node.childCount - 1).length;
      return state.renderList(node, " ".repeat(width + 2), (i) => `${String(start + i).padStart(width)}${node.attrs.delim} `);
    }
    afterItemText(state);
    writeLines(state, text);
    state.closeBlock(node);
  },
  blockquote(state, node, parent, index) {
    const text = quoteLines(node);
    if (!text) return defaultMarkdownSerializer.nodes.blockquote(state, node, parent, index);
    writeLines(state, text);
    state.closeBlock(node);
  },
  list_item(state, node) {
    if (node.attrs.checked != null) state.write(node.attrs.checked ? "[x] " : "[ ] ");
    state.renderContent(node);
  },
  text(state, node) {
    const text = escape(node.text!, (state as unknown as { atBlockStart: boolean }).atBlockStart);
    state.text(inCell ? text.replace(/\|/g, "\\|").replace(/\n/g, " ") : text, false);
  },
  hard_break(state, node, parent, index) {
    if (inCell) state.write(" ");
    else defaultMarkdownSerializer.nodes.hard_break(state, node, parent, index);
  },
  paragraph(state, node, parent, index) {
    if (!writeAligned(state, node, parent)) defaultMarkdownSerializer.nodes.paragraph(state, node, parent, index);
  },
  heading(state, node, parent, index) {
    if (writeAligned(state, node, parent)) return;
    if (parent.type !== schema.nodes.list_item) state.write(node.attrs.indent);
    defaultMarkdownSerializer.nodes.heading(state, node, parent, index);
  },
  image(state, node, parent, index) {
    const { alt, width, height } = node.attrs;
    const sized = width ? node.type.create({ ...node.attrs, alt: `${alt || ""}|${sizeText(width, height)}` }) : node;
    defaultMarkdownSerializer.nodes.image(state, sized, parent, index);
  },
  wikilink(state, node) {
    state.write(node.attrs.raw);
  },
  footnote_ref(state, node) {
    state.write(`[^${node.attrs.label}]`);
  },
  footnote_def(state, node) {
    state.wrapBlock("    ", `[^${node.attrs.label}]: `, node, () => state.renderContent(node));
  },
  reference(state, node) {
    state.write(node.attrs.raw);
  },
  raw(state, node) {
    writeLines(state, node.attrs.source);
    state.closeBlock(node);
  },
  live_list(state, node) {
    writeLines(state, node.attrs.source);
    state.closeBlock(node);
  },
  drawing(state, node) {
    writeLines(state, drawingBlock(node.attrs.source));
    state.closeBlock(node);
  },
  table(state, node) {
    writeLines(state, tableText(node));
    state.closeBlock(node);
  },
  table_row() {},
  table_cell() {},
  callout(state, node) {
    const body = quoteLines(node);
    writeLines(state, `${titleLine(node)}${body ? `\n${body}` : ""}`);
    state.closeBlock(node);
  },
  columns(state, node) {
    // A marker line right after a paragraph or quote line would be read as
    // part of it, so every marker gets a blank line on each side.
    const [start, ...head] = node.attrs.head.split("\n");
    const parts = [start, head.join("\n")];
    node.forEach((column) => {
      parts.push(column.attrs.marker, [joinBlocks(column.children).out, column.attrs.refs].map(trimBlankLines).filter(Boolean).join("\n\n"));
    });
    parts.push(node.attrs.tail);
    writeLines(state, parts.map(trimBlankLines).filter(Boolean).join("\n\n"));
    state.closeBlock(node);
  },
  column() {}
}, {
  ...defaultMarkdownSerializer.marks,
  strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  highlight: { open: "==", close: "==", mixable: true, expelEnclosingWhitespace: true }
});

// A table cell's Markdown is one line, and a `|` in it would end the cell.
let inCell = false;

function cellText(cell: Node): string {
  inCell = true;
  try {
    // Code is written without escapes, so its pipes are escaped here.
    return serializer.serialize(schema.topNodeType.create(null, schema.nodes.paragraph.create(null, cell.content))).trim().replace(/(?<!\\)\|/g, "\\|");
  } finally {
    inCell = false;
  }
}

// A table written fresh, its columns padded to line up in source mode.
function tableText(table: Node): string {
  const rows = table.children.map((row) => row.children.map(cellText));
  const width = Math.max(...rows.map((r) => r.length));
  const aligns = Array.from({ length: width }, (_, i) => (table.firstChild!.maybeChild(i)?.attrs.align as string) || "");
  const sizes = aligns.map((_, i) => Math.max(3, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => `| ${sizes.map((size, i) => (cells[i] ?? "").padEnd(size)).join(" | ")} |`;
  const rule = sizes.map((size, i) => {
    const a = aligns[i];
    const dashes = "-".repeat(size - (a === "center" ? 2 : a ? 1 : 0));
    return a === "center" ? `:${dashes}:` : a === "left" ? `:${dashes}` : a === "right" ? `${dashes}:` : dashes;
  });
  return [line(rows[0]), `| ${rule.join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
}

// Escapes only what would otherwise change meaning, so `[!note]`, `#tags`,
// `==highlights==` and HTML written as text survive an edit.
function escape(text: string, atStart: boolean) {
  return text.split("\n").map((line, i) => {
    let out = line
      .replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\")
      .replace(/[*`]/g, "\\$&")
      .replace(/~(?=~)|(?<=~)~/g, "\\~")
      .replace(/_+/g, (m, at: number, all: string) => (/\w/.test(all[at - 1] ?? "") && /\w/.test(all[at + m.length] ?? "") ? m : "\\_".repeat(m.length)))
      .replace(/\[(?=[^\]]*\]\s*[([:])/g, "\\[");
    if (i > 0 || atStart) {
      out = out
        .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
        .replace(/^(\s*)(>|[-+](?=\s|$))/, "$1\\$2")
        .replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2");
    }
    return out;
  }).join("\n");
}

// The text one block came from. `owner` is the list of the blocks that
// were beside it, in their original order, and `index` its place there;
// `parent` is the column layout, quote or callout it was in. For a block of
// a quote or callout, `source` is its lines without their `>` and
// `prefixes` what stood before each line: nothing for a line that
// continues a paragraph without a `>`.
// `title` is the first line of a callout.
interface Group { nodes: Node[]; source: string; refs: string[]; index: number; owner: Group[]; parent: Group | null; prefixes?: string[]; title?: string }

// The text one item of a list came from, for a list that is a block of the
// page or of a column. `sep` is what stood between it and the next item.
// An item that holds lists is also kept under its first block, with its
// blocks and where its lists are in `text` (`child`, the lines `from` to
// `to` and their indent), so that it keeps its other lines when an item of
// one of those lists moves.
interface ItemMemory {
  text: string; sep: string; owner: object; index: number; kind: string; sequential: boolean;
  children?: readonly Node[]; lists?: { child: number; from: number; to: number; indent: string }[];
}

export interface Parsed { doc: Node; groups: WeakMap<Node, Group>; items: WeakMap<Node, ItemMemory>; order: Group[]; all: Group[]; source: string }

type References = Record<string, { href: string; title: string }>;

// One block of a level: a top-level token of `tokens`, or a column layout.
interface Item {
  start: number;
  end: number;
  // `base` is the line of the level that the tokens' line numbers count from.
  token?: { tokens: Token[]; at: number; base: number };
  layout?: { head: string; tail: string; columns: { marker: string; level: Level }[] };
  // The paragraphs and headings between `<div align>` and `</div>`.
  aligned?: { align: Align; level: Level };
}
interface Level { lines: string[]; items: Item[] }

const REF = /^ {0,3}\[(?!\^)[^\]]+\]:\s*\S/;
const calloutLine = (line: string) => {
  const quote = /^ {0,3}> ?/.exec(line);
  return quote ? calloutHeader(line.slice(quote[0].length)) : null;
};

// Reads the blocks of `source` and of the columns in it. Every link
// definition lands in `env`, so a block can use one written anywhere. The
// lines of a quote hold no layout: a marker starts its line in the note.
function scan(source: string, env: { references?: References }, layouts = true): Level {
  const lines = source.split("\n");
  const items: Item[] = [];
  let at = 0;
  const plain = (to: number) => {
    if (to <= at) return;
    const tokens = tokenizer.parse(lines.slice(at, to).join("\n"), env);
    const from = at;
    tokens.forEach((tok, i) => {
      if (tok.level === 0 && tok.map && tok.nesting >= 0) items.push({ start: from + tok.map[0], end: from + tok.map[1], token: { tokens, at: i, base: from } });
    });
  };
  // Lines `at` to `to` as blocks, each `<div align>` wrapper in them as one.
  const plainOrAligned = (to: number) => {
    for (let i = at; i < to; i = skipFence(lines, i) + 1) {
      const wrapper = layouts ? alignedAt(lines, i, to, env) : null;
      if (!wrapper) continue;
      plain(i);
      items.push({ start: i, end: wrapper.end, aligned: { align: wrapper.align, level: wrapper.level } });
      at = wrapper.end;
      i = wrapper.end - 1;
    }
    plain(to);
  };
  for (const region of layouts ? regions(lines) : []) {
    plainOrAligned(region.start);
    const columns = region.breaks.map((line, k) => {
      const body = lines.slice(line + 1, region.breaks[k + 1] ?? region.end);
      // The blank lines after a marker stay with the marker, not with the
      // column's first block, which may be moved out of the column.
      while (body.length && !body[0].trim()) body.shift();
      return { marker: lines[line], level: scan(body.length ? `${body.join("\n")}\n` : "", env) };
    });
    items.push({ start: region.start, end: region.end + 1, layout: { head: lines.slice(region.start, region.breaks[0]).join("\n"), tail: lines[region.end], columns } });
    at = region.end + 1;
  }
  plainOrAligned(lines.length);
  return { lines, items };
}

// A `<div align>` line at `start`, a blank line, paragraphs and headings, a
// blank line and `</div>` before `to`, then a blank line or the end. `end`
// is the line after `</div>`.
function alignedAt(lines: string[], start: number, to: number, env: { references?: References }) {
  const open = ALIGN_OPEN.exec(lines[start]);
  if (!open || lines[start + 1]?.trim() !== "") return null;
  let close = -1;
  for (let i = start + 2; i < to; i = skipFence(lines, i) + 1) {
    if (ALIGN_CLOSE.test(lines[i])) { close = i; break; }
  }
  if (close < start + 3 || lines[close - 1].trim() || (close + 1 < lines.length && lines[close + 1].trim())) return null;
  const body = lines.slice(start + 2, close - 1).join("\n");
  const tokens = tokenizer.parse(body, { ...env });
  const blocks = tokens.filter((t) => t.level === 0 && t.nesting >= 0);
  if (!blocks.length || !blocks.every((t) => t.type === "paragraph_open" || t.type === "heading_open")) return null;
  return { align: open[1] as Align, end: close + 1, level: scan(`${body}\n`, env, false) };
}

// The block that each block was read right below, without a blank line, and
// whether the text that a block was read from ended without one.
const readBelow = new WeakMap<Node, Node>();
const endsTight = new WeakMap<Node, boolean>();

// Whether joinBlocks writes the block at `index` right below the one before
// it, without a blank line. Only a TIGHT block may touch a rewritten one.
export function touches(doc: Node, index: number): boolean {
  const above = doc.child(index - 1);
  const old = readBelow.get(doc.child(index));
  if (!TIGHT.has(above)) return old === above;
  const read = endsTight.get(above);
  if (read != null) return read;
  // A rewritten block takes the spacing of the block it replaced, and has
  // none to take when it was put in between.
  let prev = index - 2;
  while (prev >= 0 && !endsTight.has(doc.child(prev))) prev--;
  return !!old && (prev < 0 || doc.child(prev) !== old);
}

function build(level: Level, parsed: Parsed, references: References, parent: Group | null, prefixes: string[] = []): Group[] {
  const { lines, items } = level;
  const order: Group[] = [];
  items.forEach((item, k) => {
    const start = k === 0 ? 0 : item.start;
    const end = k + 1 < items.length ? items[k + 1].start : lines.length;
    const source = lines.slice(start, end).join("\n") + (end < lines.length ? "\n" : "");
    const group: Group = { nodes: [], source, refs: [], index: order.length, owner: order, parent };
    if (prefixes.length) group.prefixes = prefixes.slice(start, end);
    if (item.layout) {
      const columns = item.layout.columns.map((column) => {
        const inner = build(column.level, parsed, references, group).flatMap((g) => g.nodes);
        const refs = inner.length ? "" : column.level.lines.filter((l) => l.trim()).join("\n");
        return schema.nodes.column.create({ marker: column.marker, refs }, inner.length ? inner : [schema.nodes.paragraph.create()]);
      });
      group.nodes = [schema.nodes.columns.create({ head: item.layout.head, tail: item.layout.tail }, columns)];
    } else {
      // Link definitions sit outside any block; they are kept with the
      // block before them and put back if that block is rewritten.
      group.refs = lines.slice(start, end).filter((l, j) => (start + j < item.start || start + j >= item.end) && REF.test(l));
      const repairs = markerRepairs;
      const aligned = item.aligned;
      group.nodes = aligned
        ? build(aligned.level, parsed, references, group).flatMap((g) => g.nodes).map((node) => node.type.create({ ...node.attrs, align: aligned.align }, node.content, node.marks))
        : listNodes(item, lines, prefixes) ?? quoteNodes(item, lines, parsed, references, group) ?? blockNodes(item.token!, lines[item.start], source, references);
      // A repaired block is written afresh on the next save.
      if (markerRepairs !== repairs) {
        parsed.all.push(group);
        order.push(group);
        return;
      }
      if (group.nodes.length === 1 && isList(group.nodes[0])) rememberItems(parsed, item.token!, lines, item.end, group.nodes[0]);
    }
    const above = order.at(-1)?.nodes.at(-1);
    if (above && lines[item.start - 1].trim()) readBelow.set(group.nodes[0], above);
    endsTight.set(group.nodes.at(-1)!, /\S[^\n]*\n$/.test(source));
    parsed.groups.set(group.nodes[0], group);
    parsed.all.push(group);
    order.push(group);
  });
  return order;
}

// `indent` is what the lines of a list inside an item start with; an item's
// text is kept without it.
function rememberItems(parsed: Parsed, { tokens, at, base }: NonNullable<Item["token"]>, lines: string[], end: number, list: Node, indent = "") {
  const level = tokens[at].level;
  const opens: number[] = [];
  for (let i = at + 1; i < tokens.length && tokens[i].level > level; i++) {
    if (tokens[i].type === "list_item_open" && tokens[i].level === level + 1) opens.push(i);
  }
  if (opens.length !== list.childCount) return;
  const starts = opens.map((i) => base + tokens[i].map![0]);
  const texts = starts.map((start, k) => lines.slice(start, starts[k + 1] ?? end).map((line) => line.slice(indent.length)).join("\n"));
  const sequential = texts.every((text, k) => Number(text.match(/^ {0,3}(\d+)[.)]/)?.[1]) === list.attrs.order + k);
  const owner = {};
  const kind = listKind(list);
  list.forEach((item, _, index) => {
    const text = texts[index].replace(/(\n[ \t]*)+$/, "");
    const blank = index + 1 < texts.length && texts[index].length > text.length;
    const memory: ItemMemory = { text, sep: blank ? `${texts[index].slice(text.length)}\n` : "\n", owner, index, kind, sequential };
    parsed.items.set(item, memory);
    const blocks: number[] = [];
    for (let i = opens[index] + 1; i < tokens.length && tokens[i].level > level + 1; i++) {
      if (tokens[i].level === level + 2 && tokens[i].nesting >= 0 && tokens[i].map) blocks.push(i);
    }
    if (blocks.length !== item.childCount || !item.childCount || isList(item.firstChild!)) return;
    const lists: NonNullable<ItemMemory["lists"]> = [];
    const inner: (() => void)[] = [];
    for (const [child, i] of blocks.entries()) {
      const nested = item.child(child);
      if (isList(nested) !== /^(bullet|ordered)_list_open$/.test(tokens[i].type)) return;
      if (!isList(nested)) continue;
      const from = base + tokens[i].map![0];
      let to = base + tokens[i].map![1];
      while (to > from && !lines[to - 1].trim()) to--;
      const own = lines[from].match(/^[ \t]*/)![0];
      // A line written with less indent than its list cannot be put back under another one.
      if (!own.startsWith(indent) || lines.slice(from, to).some((line) => line.trim() && !line.startsWith(own))) return;
      lists.push({ child, from: from - starts[index], to: to - starts[index], indent: own.slice(indent.length) });
      inner.push(() => rememberItems(parsed, { tokens, at: i, base }, lines, to, nested, own));
    }
    if (!lists.length) return;
    memory.children = item.children;
    memory.lists = lists;
    parsed.items.set(item.firstChild!, memory);
    inner.forEach((remember) => remember());
  });
}

// The text of an item whose own blocks are as they were read and whose
// lists are not: its lines as written around the lists as they are now.
function aroundLists(item: Node, m: ItemMemory): string | null {
  const { children, lists } = m;
  if (!children || !lists) return null;
  const lines = m.text.split("\n");
  const out: string[] = [];
  let line = 0;
  let at = 0;
  for (const [k, child] of children.entries()) {
    const list = lists.find((l) => l.child === k);
    const now = at < item.childCount ? item.child(at) : null;
    if (!list) {
      if (now !== child) return null;
      at++;
      continue;
    }
    out.push(...lines.slice(line, list.from));
    line = list.to;
    // A list whose last item left is gone.
    if (!now || !isList(now)) continue;
    at++;
    const text = serializer.serialize(schema.topNodeType.create(null, now), { tightLists: false }).replace(/\n+$/, "");
    out.push(...text.split("\n").map((l) => (l ? list.indent + l : l)));
  }
  if (at !== item.childCount) return null;
  out.push(...lines.slice(line));
  return out.join("\n").replace(/(\n[ \t]*)+$/, "");
}

// A live list, which stands in no quote.
function listNodes(item: Item, lines: string[], prefixes: string[]): Node[] | null {
  const { tokens, at } = item.token!;
  if (prefixes.length || tokens[at].type !== "blockquote_open") return null;
  const source = lines.slice(item.start, item.end).join("\n");
  return listText(source) && [schema.nodes.live_list.create({ source })];
}

// A quote or callout whose blocks each remember their text, or null when
// `item` is not one or its lines without their `>` read as other blocks
// than the quote holds.
function quoteNodes(item: Item, lines: string[], parsed: Parsed, references: References, group: Group): Node[] | null {
  const { tokens, at, base } = item.token!;
  if (tokens[at].type !== "blockquote_open") return null;
  const inline = tokens.slice(at + 1).find((t) => t.type === "inline");
  const titled = !!inline && inline.level === 2 && !!calloutHeader(inline.content);
  const title = titled ? calloutLine(lines[item.start]) : null;
  if (titled && !title) return null;
  const from = item.start + (title ? 1 : 0);
  const body = lines.slice(from, item.end);
  const prefixes = body.map((line) => line.match(/^ {0,3}> ?/)?.[0] ?? "");
  const inner = scan(body.length ? `${body.map((line, i) => line.slice(prefixes[i].length)).join("\n")}\n` : "", { references: { ...references } }, false);

  const held: [string, number, number][] = [];
  for (let i = at + 1; i < tokens.length && tokens[i].level > 0; i++) {
    const tok = tokens[i];
    if (tok.level === 1 && tok.nesting >= 0 && tok.map) held.push([tok.type, base + tok.map[0] - from, base + tok.map[1] - from]);
  }
  // The title is the first line of the callout's first paragraph.
  if (title && held.length) {
    if (held[0][2] <= 0) held.shift();
    else held[0][1] = 0;
  }
  const read = inner.items.map((it) => [it.token!.tokens[it.token!.at].type, it.start, it.end]);
  if (JSON.stringify(read) !== JSON.stringify(held)) return null;

  const blocks = build(inner, parsed, references, group, prefixes).flatMap((g) => g.nodes);
  if (title) {
    group.title = lines[item.start];
    return [schema.nodes.callout.create({ kind: title.kind, fold: title.fold, title: title.title.trim() }, blocks.length ? blocks : [schema.nodes.paragraph.create()])];
  }
  return blocks.length ? [schema.nodes.blockquote.create(null, blocks)] : null;
}

function blockNodes({ tokens, at }: NonNullable<Item["token"]>, firstLine: string, source: string, references: References): Node[] {
  const raw = [schema.nodes.raw.create({ source })];
  const tok = tokens[at];
  // HTML blocks have no rich node.
  if (tok.type === "html_block") return raw;
  let header: Node["attrs"] | null = null;
  if (tok.type === "blockquote_open") {
    // Level 2 is a paragraph of this quote, not of a quote inside it.
    const inline = tokens.slice(at + 1).find((t) => t.type === "inline");
    if (inline && inline.level === 2 && calloutHeader(inline.content)) {
      const h = calloutLine(firstLine);
      if (!h) return raw;
      header = { ...h, title: h.title.trim() };
    }
  }
  const made: Node[] = [];
  // A table or other unsupported token nested in a list makes the parser
  // throw; that block is kept raw instead.
  try { parser.parse(source, { references: { ...references } }).forEach((n) => made.push(callouts(tasks(n), header))); } catch { return raw; }
  if (!made.length || (header && (made.length > 1 || made[0].type !== schema.nodes.callout))) return raw;
  const indent = tok.type === "heading_open" ? /^( +)#{1,6}(?:\s|$)/.exec(firstLine)?.[1] : null;
  return indent ? made.map((n) => n.type.create({ ...n.attrs, indent }, n.content, n.marks)) : made;
}

export function fromMarkdown(source: string): Parsed {
  const env: { references?: References } = {};
  const level = scan(source, env);
  const parsed: Parsed = { doc: schema.topNodeType.create(null, [schema.nodes.paragraph.create()]), groups: new WeakMap(), items: new WeakMap(), order: [], all: [], source };
  parsed.order = build(level, parsed, env.references ?? {}, null);
  const children = parsed.order.flatMap((g) => g.nodes);
  if (children.length) parsed.doc = schema.topNodeType.create(null, children);
  return parsed;
}

// Has `parsed` remember the text of its blocks under the blocks of a document
// that read the same, each given as [the document's, the one in `parsed`].
export function keepNodes(parsed: Parsed, same: [Node, Node][]) {
  const kept = new Map<Node, Node>();
  const pair = (node: Node, read: Node) => {
    if (node === read) return;
    kept.set(read, node);
    read.forEach((child, _, i) => { if (!child.isText) pair(node.child(i), child); });
  };
  for (const [node, read] of same) pair(node, read);
  const now = (node: Node) => kept.get(node) ?? node;
  for (const group of parsed.all) {
    group.nodes = group.nodes.map(now);
    parsed.groups.set(group.nodes[0], group);
  }
  for (const [read, node] of kept) {
    const item = parsed.items.get(read);
    if (item) {
      if (item.children) item.children = item.children.map(now);
      parsed.items.set(node, item);
    }
    const above = readBelow.get(read), tight = endsTight.get(read);
    if (above) readBelow.set(node, now(above));
    if (tight != null) endsTight.set(node, tight);
  }
}

// Blocks a following paragraph may touch without a blank line between.
// An aligned heading ends in `</div>`, which would take a line after it into
// its HTML block.
const TIGHT_TYPES = new Set(["heading", "horizontal_rule", "code_block", "drawing"]);
const TIGHT = { has: (node: Node) => TIGHT_TYPES.has(node.type.name) && !node.attrs.align };

// What closes the code that `source` ends in, when its fence was never closed.
export function openFence(source: string): string {
  const last = tokenizer.parse(source, {}).filter((tok) => tok.level === 0 && tok.nesting >= 0).at(-1);
  if (!last?.map || (last.type !== "fence" && last.type !== "drawing")) return "";
  const [open, ...rest] = source.split("\n").slice(...last.map);
  const mark = FENCE.exec(open)![1];
  return rest.some((line) => { const m = FENCE.exec(line); return m && m[1].startsWith(mark) && !line.slice(m[0].length).trim(); }) ? "" : mark;
}

// The page being written, for the serializer of a column layout, which
// writes its own blocks from their remembered text.
let writing: { groups: WeakMap<Node, Group>; emitted: Set<Group>; items: WeakMap<Node, ItemMemory>; usedItems: Set<ItemMemory> } | null = null;

// The groups that stood between `a` and `b`; null is the level's edge.
function between(a: Group | null, b: Group | null): Group[] {
  if (a && b) return a.owner === b.owner ? a.owner.slice(a.index + 1, b.index) : [];
  if (b) return b.owner.slice(0, b.index);
  return a ? a.owner.slice(a.index + 1) : [];
}

// The Markdown of the blocks of one level. `prev` is the last block written
// from its remembered text and `fresh` says the level ends in rewritten ones.
function joinBlocks(children: readonly Node[]) {
  let out = "";
  let fresh: Node[] = [];
  let prev: Group | null = null;
  // Whether the block written last is `prev`, not a rewritten one.
  let direct = false;
  let last: Node | null = null;
  // Where in `out` each block written from its remembered text starts.
  const spans: { at: number; group: Group }[] = [];
  const separate = () => {
    const tightBefore = out.endsWith("\n") && !out.endsWith("\n\n") && last && TIGHT.has(last);
    if (out && !tightBefore && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
  };
  // Rewritten blocks keep the spacing the blocks they replace had, where
  // that spacing still parses the same.
  const flush = (next: Group | null) => {
    if (!fresh.length) return false;
    separate();
    out += serializer.serialize(schema.topNodeType.create(null, fresh), { tightLists: false });
    const replaced = between(prev, next);
    const trail = replaced.length ? replaced[replaced.length - 1].source.match(/\n*$/)![0] : "\n\n";
    last = fresh[fresh.length - 1];
    out += trail === "\n" && TIGHT.has(last) ? "\n" : "\n\n";
    fresh = [];
    direct = false;
    return true;
  };
  for (let i = 0; i < children.length;) {
    const child = children[i];
    const group = writing?.groups.get(child);
    if (group && !writing!.emitted.has(group) && group.nodes.every((n, k) => children[i + k] === n)) {
      const follows: boolean = prev ? direct && prev.owner === group.owner && group.index === prev.index + 1 : !out;
      // A block that has moved is set apart from the one now before it.
      if (!flush(group) && !follows) separate();
      spans.push({ at: out.length, group });
      out += group.source;
      // Code that ran to the end of the note would take in what follows it now.
      const open = i + group.nodes.length < children.length && group.index === group.owner.length - 1 ? openFence(group.source) : "";
      if (open) out += `${out.endsWith("\n") ? "" : "\n"}${open}\n${endsTight.get(group.nodes.at(-1)!) ? "" : "\n"}`;
      writing!.emitted.add(group);
      prev = group;
      direct = true;
      last = group.nodes[group.nodes.length - 1];
      i += group.nodes.length;
    } else {
      // An empty paragraph left by deleting everything writes nothing.
      if (!(children.length === 1 && isEmptyParagraph(child))) fresh.push(child);
      i += 1;
    }
  }
  const endsFresh = flush(null);
  return { out, fresh: endsFresh, prev: prev as Group | null, spans };
}

export function toMarkdown(doc: Node, parsed: Parsed): string {
  writing = { groups: parsed.groups, emitted: new Set(), items: parsed.items, usedItems: new Set() };
  try {
    const { emitted } = writing;
    // A note without a block is blank lines and link definitions.
    if (!parsed.order.length) {
      const typed = joinBlocks(doc.children).out;
      return typed ? `${typed.replace(/\n+$/, "")}\n${parsed.source.trim() ? `\n${parsed.source.replace(/^\n+/, "")}` : ""}` : parsed.source;
    }
    const level = joinBlocks(doc.children);
    let out = level.out;
    if (level.fresh) out = out.replace(/\n+$/, parsed.source.endsWith("\n") || !parsed.source ? "\n" : "");
    // A block that was not the last one ends the page the way the page ended.
    else if (level.prev && level.prev !== parsed.order[parsed.order.length - 1]) out = out.replace(/\n*$/, parsed.source.match(/\n*$/)![0]);
    const written = (g: Group): boolean => emitted.has(g) || (!!g.parent && written(g.parent));
    const lost = new Set(parsed.all.filter((g) => !written(g)).flatMap((g) => g.refs));
    if (lost.size) out = `${out.replace(/\n*$/, "")}${out.trim() ? "\n\n" : ""}${[...lost].join("\n")}\n`;
    return out;
  } finally {
    writing = null;
  }
}

// Counts tasks parsed with their marker written twice, so the source of a
// block that had one is not written back.
let markerRepairs = 0;

// A task whose text starts with another marker, `- [ ] - [ ] x` as some
// notes were saved, is the one task "x".
const SECOND_MARKER = /^(?:(?:[-*+][ \t]+)?\[[ xX]\][ \t]+)+/;

// `[ ]` and `[x]` at the start of a list item make it a task.
function tasks(node: Node): Node {
  if (node.isLeaf) return node;
  const children: Node[] = [];
  node.forEach((c) => children.push(tasks(c)));
  if (node.type === schema.nodes.list_item) {
    const first = children[0];
    const text = first?.type === schema.nodes.paragraph ? first.firstChild : null;
    const m = text?.isText ? text.text!.match(/^\[([ xX])\](?: |$)/) : null;
    if (m) {
      const second = text!.text!.slice(m[0].length).match(SECOND_MARKER);
      if (second) markerRepairs++;
      const rest = first.content.cut(m[0].length + (second?.[0].length ?? 0));
      children[0] = first.type.create(first.attrs, rest, first.marks);
      return node.type.create({ ...node.attrs, checked: m[1] !== " " }, children, node.marks);
    }
  }
  return node.copy(Fragment.from(children));
}

// Quotes that open with `[!kind]` become callouts. `header` is the first
// line of `node` as written, when `node` is a block of its own; a callout
// further in takes its title from the parsed text, and stays a quote when
// that title is more than plain text.
function callouts(node: Node, header: Node["attrs"] | null = null): Node {
  if (node.isLeaf) return node;
  const children: Node[] = [];
  node.forEach((c) => children.push(callouts(c)));
  const made = node.copy(Fragment.from(children));
  return (node.type === schema.nodes.blockquote && toCallout(made, header)) || made;
}

function toCallout(quote: Node, header: Node["attrs"] | null): Node | null {
  const first = quote.firstChild;
  if (!first || first.type !== schema.nodes.paragraph) return null;
  const text = first.textBetween(0, first.content.size, undefined, "￼");
  const h = calloutHeader(text);
  if (!h) return null;
  const line = text.indexOf("\n");
  let attrs = header;
  if (!attrs) {
    let plain = true;
    first.content.cut(0, line < 0 ? first.content.size : line).forEach((c) => { if (!c.isText || c.marks.length) plain = false; });
    if (!plain) return null;
    attrs = { kind: h.kind, fold: h.fold, title: escape(h.title.trim(), false) };
  }
  const body: Node[] = [];
  if (line >= 0 && line + 1 < first.content.size) body.push(first.copy(first.content.cut(line + 1)));
  quote.forEach((c, _, i) => { if (i) body.push(c); });
  return schema.nodes.callout.create(attrs, body.length ? body : [schema.nodes.paragraph.create()]);
}

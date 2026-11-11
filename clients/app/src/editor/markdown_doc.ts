import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";
import { Fragment, Schema, type Node, type NodeSpec } from "prosemirror-model";
import { MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer, schema as base } from "prosemirror-markdown";
import { parseReference } from "../references";

// Markdown to and from the rich editor's document. A page body is cut into
// its top-level blocks and each block remembers the text it came from; a
// block the user has not touched is written back as that exact text, so
// opening and editing a page only rewrites the blocks that changed. Syntax
// the editor has no node for (tables, HTML, callouts) becomes a `raw` block
// that shows rendered and is edited in source mode.

const nodes = base.spec.nodes
  .update("bullet_list", { ...base.spec.nodes.get("bullet_list")!, attrs: { tight: { default: false }, bullet: { default: "-" } } })
  .update("list_item", {
    ...base.spec.nodes.get("list_item")!,
    attrs: { checked: { default: null } },
    toDOM: (node) => node.attrs.checked == null ? ["li", 0] : ["li", { class: "todo", "data-checked": String(node.attrs.checked) }, 0]
  } as NodeSpec)
  .addToEnd("wikilink", {
    inline: true, group: "inline", atom: true, selectable: true,
    attrs: { raw: {} },
    toDOM: (node) => ["span", { class: "wikilink", "data-wiki": wikiTarget(node.attrs.raw) }, wikiLabel(node.attrs.raw)],
    parseDOM: [{ tag: "span[data-wiki]", getAttrs: (dom) => ({ raw: `[[${(dom as HTMLElement).dataset.wiki}]]` }) }]
  })
  // A reference to an extension's record, kept as the Markdown it came from;
  // the editor shows the record's current name in its place.
  .addToEnd("reference", {
    inline: true, group: "inline", atom: true, selectable: true,
    attrs: { raw: {}, href: {}, label: {} },
    toDOM: (node) => ["a", { class: "ref", "data-ref": node.attrs.href.replace(/^aquamarine:/, ""), "data-label": node.attrs.label }, node.attrs.label],
    parseDOM: [{
      tag: "a[data-ref]",
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        const href = `aquamarine:${el.dataset.ref}`;
        // Pasted HTML can carry any data-ref; only a real address may be
        // written back into the Markdown.
        if (!parseReference(href)) return false;
        const label = (el.dataset.label || el.textContent || "").replace(/[\n\r]+/g, " ");
        return { raw: `[${label.replace(/[[\]\\]/g, "\\$&")}](${href})`, href, label };
      }
    }]
  })
  .addToEnd("raw", {
    group: "block", atom: true, selectable: true, defining: true,
    attrs: { source: {} },
    toDOM: () => ["div", { class: "raw-block" }]
  });

const marks = base.spec.marks
  .addToEnd("strike", {
    toDOM: () => ["del", 0],
    parseDOM: [{ tag: "del" }, { tag: "s" }, { style: "text-decoration=line-through" }]
  })
  .addToEnd("highlight", { toDOM: () => ["mark", 0], parseDOM: [{ tag: "mark" }] });

export const schema = new Schema({ nodes, marks });

export function wikiTarget(raw: string) {
  return raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
}

export function wikiLabel(raw: string) {
  const inner = raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
  const bar = inner.indexOf("|");
  return (bar >= 0 ? inner.slice(bar + 1) : inner).trim() || wikiTarget(raw);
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

const REFERENCE = /^\[((?:\\[[\]\\]|[^[\]\\\n])+)\]\((aquamarine:[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64})\)/;

function references(md: MarkdownIt) {
  md.inline.ruler.before("link", "reference", (state: StateInline, silent: boolean) => {
    const m = state.src.slice(state.pos, state.posMax).match(REFERENCE);
    if (!m) return false;
    if (!silent) {
      const tok = state.push("reference", "", 0);
      tok.content = m[0];
      tok.meta = { href: m[2], label: m[1].replace(/\\([[\]\\])/g, "$1") };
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

const tokenizer = MarkdownIt("commonmark", { html: false }).enable(["strikethrough", "table"]).use(wikilinks).use(references).use(highlights);

const parser = new MarkdownParser(schema, tokenizer, {
  ...defaultMarkdownParser.tokens,
  bullet_list: { block: "bullet_list", getAttrs: (tok: Token, tokens: Token[], i: number) => ({ tight: tight(tokens, i), bullet: tok.markup || "-" }) },
  s: { mark: "strike" },
  mark: { mark: "highlight" },
  wikilink: { node: "wikilink", noCloseToken: true, getAttrs: (tok: Token) => ({ raw: tok.content }) },
  reference: { node: "reference", noCloseToken: true, getAttrs: (tok: Token) => ({ raw: tok.content, ...tok.meta }) }
});
// Line breaks inside a paragraph stay line breaks, so an edited paragraph
// keeps its lines. The parser has no option for this; its default handler
// turns them into spaces.
(parser as unknown as { tokenHandlers: Record<string, (state: { addText(t: string): void }) => void> }).tokenHandlers.softbreak = (state) => state.addText("\n");

function tight(tokens: Token[], i: number) {
  while (++i < tokens.length) if (tokens[i].type !== "list_item_open") return tokens[i].hidden;
  return false;
}

const serializer = new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  bullet_list(state, node) {
    state.renderList(node, "  ", () => `${node.attrs.bullet || "-"} `);
  },
  list_item(state, node) {
    if (node.attrs.checked != null) state.write(node.attrs.checked ? "[x] " : "[ ] ");
    state.renderContent(node);
  },
  text(state, node) {
    state.text(escape(node.text!, (state as unknown as { atBlockStart: boolean }).atBlockStart), false);
  },
  wikilink(state, node) {
    state.write(node.attrs.raw);
  },
  reference(state, node) {
    state.write(node.attrs.raw);
  },
  raw(state, node) {
    state.write(node.attrs.source.replace(/\n+$/, ""));
    state.closeBlock(node);
  }
}, {
  ...defaultMarkdownSerializer.marks,
  strike: { open: "~~", close: "~~", mixable: true, expelEnclosingWhitespace: true },
  highlight: { open: "==", close: "==", mixable: true, expelEnclosingWhitespace: true }
});

// Escapes only what would otherwise change meaning, so `[!note]`, `#tags`,
// `==highlights==` and HTML written as text survive an edit.
function escape(text: string, atStart: boolean) {
  return text.split("\n").map((line, i) => {
    let out = line
      .replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\")
      .replace(/[*`]/g, "\\$&")
      .replace(/~(?=~)|(?<=~)~/g, "\\~")
      .replace(/_/g, (m, at: number) => (at > 0 && at + 1 < line.length && /\w/.test(line[at - 1]) && /\w/.test(line[at + 1]) ? m : "\\_"))
      .replace(/\[(?=[^\]]*\]\s*[([:])/g, "\\[");
    if (i > 0 || atStart) {
      out = out
        .replace(/^(\s*)(#{1,6})(?=\s|$)/, "$1\\$2")
        .replace(/^(\s*)([-+>])(?=\s|$)/, "$1\\$2")
        .replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2");
    }
    return out;
  }).join("\n");
}

interface Group { nodes: Node[]; source: string; refs: string[]; index: number }

export interface Parsed { doc: Node; groups: WeakMap<Node, Group>; order: Group[]; source: string }

const REF = /^ {0,3}\[[^\]]+\]:\s*\S/;

export function fromMarkdown(source: string): Parsed {
  const env: { references?: Record<string, { href: string; title: string }> } = {};
  const tokens = tokenizer.parse(source, env);
  const blocks = tokens.filter((t) => t.level === 0 && t.map && t.nesting >= 0);
  const lines = source.split("\n");
  const groups = new WeakMap<Node, Group>();
  const order: Group[] = [];
  const children: Node[] = [];
  blocks.forEach((tok, k) => {
    const start = k === 0 ? 0 : tok.map![0];
    const end = k + 1 < blocks.length ? blocks[k + 1].map![0] : lines.length;
    const chunk = lines.slice(start, end).join("\n") + (end < lines.length ? "\n" : "");
    // Link definitions sit outside any block; they are kept with the block
    // before them and put back if that block is rewritten.
    const refs = lines.slice(start, end).filter((l, j) => (start + j < tok.map![0] || start + j >= tok.map![1]) && REF.test(l));
    let made: Node[] = [];
    if (!isRaw(tokens, tokens.indexOf(tok))) {
      // A table or other unsupported token nested in a list makes the
      // parser throw; that block is kept raw instead.
      try { parser.parse(chunk, { references: { ...env.references } }).forEach((n) => made.push(tasks(n))); } catch { made = []; }
    }
    if (!made.length) made = [schema.nodes.raw.create({ source: chunk })];
    const group = { nodes: made, source: chunk, refs, index: order.length };
    groups.set(made[0], group);
    order.push(group);
    children.push(...made);
  });
  const doc = schema.topNodeType.create(null, children.length ? children : [schema.nodes.paragraph.create()]);
  return { doc, groups, order, source };
}

// Blocks a following paragraph may touch without a blank line between.
const TIGHT = new Set(["heading", "horizontal_rule", "code_block"]);

export function toMarkdown(doc: Node, parsed: Parsed): string {
  let out = "";
  let fresh: Node[] = [];
  let prev = -1;
  let last: Node | null = null;
  const emitted = new Set<Group>();
  // Rewritten blocks keep the spacing the blocks they replace had, where
  // that spacing still parses the same.
  const flush = (next: number) => {
    if (!fresh.length) return;
    const tightBefore = out.endsWith("\n") && !out.endsWith("\n\n") && last && TIGHT.has(last.type.name);
    if (out && !tightBefore && !out.endsWith("\n\n")) out += out.endsWith("\n") ? "\n" : "\n\n";
    out += serializer.serialize(schema.topNodeType.create(null, fresh), { tightLists: false });
    const replaced = parsed.order.slice(prev + 1, next < 0 ? parsed.order.length : next);
    const trail = replaced.length ? replaced[replaced.length - 1].source.match(/\n*$/)![0] : "\n\n";
    last = fresh[fresh.length - 1];
    out += trail === "\n" && TIGHT.has(last.type.name) ? "\n" : "\n\n";
    fresh = [];
  };
  for (let i = 0; i < doc.childCount;) {
    const child = doc.child(i);
    const group = parsed.groups.get(child);
    if (group && !emitted.has(group) && group.nodes.every((n, k) => i + k < doc.childCount && doc.child(i + k) === n)) {
      flush(group.index);
      out += group.source;
      emitted.add(group);
      prev = group.index;
      last = group.nodes[group.nodes.length - 1];
      i += group.nodes.length;
    } else {
      // An empty paragraph left by deleting everything writes nothing.
      if (!(doc.childCount === 1 && child.type === schema.nodes.paragraph && !child.content.size)) fresh.push(child);
      i += 1;
    }
  }
  if (fresh.length) {
    flush(-1);
    out = out.replace(/\n+$/, parsed.source.endsWith("\n") || !parsed.source ? "\n" : "");
  }
  const lost = new Set(parsed.order.filter((g) => !emitted.has(g)).flatMap((g) => g.refs));
  if (lost.size) out = `${out.replace(/\n*$/, "")}${out.trim() ? "\n\n" : ""}${[...lost].join("\n")}\n`;
  return out;
}

// Tables, HTML blocks and callouts have no rich node.
function isRaw(tokens: Token[], i: number) {
  const tok = tokens[i];
  if (tok.type === "table_open" || tok.type === "html_block") return true;
  if (tok.type === "blockquote_open") {
    const inline = tokens.slice(i + 1).find((t) => t.type === "inline");
    return !!inline && /^\[![a-z]+\]/i.test(inline.content);
  }
  return false;
}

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
      const rest = first.content.cut(m[0].length);
      children[0] = first.type.create(first.attrs, rest, first.marks);
      return node.type.create({ ...node.attrs, checked: m[1] !== " " }, children, node.marks);
    }
  }
  return node.copy(Fragment.from(children));
}

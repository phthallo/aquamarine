import type { Node } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet, type NodeView, type NodeViewConstructor } from "prosemirror-view";
import { schema } from "./markdown_doc";

// Footnotes numbered as read mode and published pages number them: a label
// takes the next number the first time a reference to it appears, in
// document order, references in a definition counting after the text's, in
// the order of the definitions' numbers. Labels match without case. A
// reference to a label with no definition shows as the text it was written
// as, and a definition nothing refers to shows its label.

const key = (label: string) => label.toLowerCase();
// Tables and callout titles keep their Markdown as text; their references
// count too. HTML blocks and code spans hold none.
const WRITTEN_REF = /\[\^([^\]\s]+)\]/g;
const writtenRefs = (markdown: string) =>
  /^ {0,3}</.test(markdown) ? [] : [...markdown.replace(/(`+)[\s\S]*?\1/g, "").matchAll(WRITTEN_REF)].map((m) => m[1]);

function numbers(doc: Node): Map<string, number> {
  const defs = new Map<string, Node>();
  doc.descendants((node) => { if (node.type === schema.nodes.footnote_def && !defs.has(key(node.attrs.label))) defs.set(key(node.attrs.label), node); });
  const found = new Map<string, number>();
  const use = (label: string) => {
    const k = key(label);
    if (defs.has(k) && !found.has(k)) found.set(k, found.size + 1);
  };
  if (!defs.size) return found;
  const read = (from: Node) => from.descendants((node) => {
    if (node.type === schema.nodes.footnote_def) return false;
    if (node.type === schema.nodes.footnote_ref) use(node.attrs.label);
    else if (node.type === schema.nodes.raw) writtenRefs(node.attrs.source).forEach(use);
    else if (node.type === schema.nodes.callout) writtenRefs(node.attrs.title).forEach(use);
    return true;
  });
  read(doc);
  // Goes on over the labels it adds.
  for (const label of found.keys()) read(defs.get(label)!);
  return found;
}

function decorate(doc: Node) {
  const n = numbers(doc);
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type === schema.nodes.footnote_ref || node.type === schema.nodes.footnote_def) {
      found.push(Decoration.node(pos, pos + node.nodeSize, {}, { footnote: n.get(key(node.attrs.label)) ?? null }));
    }
  });
  return DecorationSet.create(doc, found);
}

const numberOf = (decorations: readonly Decoration[]): number | null =>
  (decorations.find((d) => d.spec.footnote !== undefined)?.spec.footnote as number | null | undefined) ?? null;

// A reference with a definition is its number raised; one without is plain text.
class RefView implements NodeView {
  dom: HTMLElement;
  number: number | null;
  constructor(node: Node, decorations: readonly Decoration[]) {
    this.number = numberOf(decorations);
    const label = String(node.attrs.label);
    this.dom = document.createElement(this.number == null ? "span" : "sup");
    this.dom.className = this.number == null ? "footnote-missing" : "footnote-ref";
    this.dom.dataset.footnote = label;
    this.dom.textContent = this.number == null ? `[^${label}]` : String(this.number);
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (node.type !== schema.nodes.footnote_ref || node.attrs.label !== this.dom.dataset.footnote) return false;
    const number = numberOf(decorations);
    if ((number == null) !== (this.number == null)) return false;
    this.number = number;
    this.dom.textContent = number == null ? `[^${node.attrs.label}]` : String(number);
    return true;
  }
  ignoreMutation() { return true; }
}

class DefView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLDivElement;
  label: HTMLSpanElement;
  constructor(node: Node, decorations: readonly Decoration[]) {
    this.dom = document.createElement("div");
    this.dom.className = "footnote-def";
    this.label = document.createElement("span");
    this.label.className = "footnote-label";
    this.label.contentEditable = "false";
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "footnote-body";
    this.dom.append(this.label, this.contentDOM);
    this.render(node, decorations);
  }
  render(node: Node, decorations: readonly Decoration[]) {
    const number = numberOf(decorations);
    this.dom.dataset.footnote = node.attrs.label;
    this.label.textContent = number == null ? node.attrs.label : String(number);
    this.label.classList.toggle("footnote-unused", number == null);
  }
  update(node: Node, decorations: readonly Decoration[]) {
    if (node.type !== schema.nodes.footnote_def) return false;
    this.render(node, decorations);
    return true;
  }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) {
    return this.label.contains(mutation.target);
  }
}

// The same for every state: with others, a new state draws the whole note
// again, which stops a video that plays in it.
const nodeViews: Record<string, NodeViewConstructor> = {
  footnote_ref: (node, _view, _getPos, decorations) => new RefView(node, decorations),
  footnote_def: (node, _view, _getPos, decorations) => new DefView(node, decorations)
};

export function footnotes() {
  return new Plugin<DecorationSet>({
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (tr, set) => (tr.docChanged ? decorate(tr.doc) : set)
    },
    props: {
      decorations(state) { return this.getState(state); },
      nodeViews
    }
  });
}

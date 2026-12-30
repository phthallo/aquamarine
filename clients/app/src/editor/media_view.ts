import type { NodeView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import type { AttachmentLookup } from "../markdown";
import { mediaCard } from "../media_card";
import { markUpload, type EmbedSource } from "./image_view";
import { wikiLabel, wikiTarget } from "./markdown_doc";

// `![[clip.mp4]]` in the rich editor: the link as text, and in its place the
// card that plays the file once the workspace has it.
export class EmbedMediaView implements NodeView {
  dom: HTMLSpanElement;
  private readonly target: string;
  private readonly unwatch: () => void;
  constructor(private node: Node, private lookup: AttachmentLookup, private source: EmbedSource) {
    const raw = String(node.attrs.raw);
    this.target = wikiTarget(raw);
    this.dom = document.createElement("span");
    this.dom.className = "wikilink";
    this.dom.contentEditable = "false";
    this.dom.dataset.wiki = this.target;
    this.dom.dataset.embed = "";
    this.dom.textContent = wikiLabel(raw);
    this.draw();
    this.unwatch = source.watch?.(() => this.draw()) ?? (() => {});
  }
  // The card, or the player that took its place.
  private get shown() { return this.dom.querySelector(".media-card, .media-place"); }
  private draw() {
    if (this.shown) return;
    markUpload(this.dom, this.source.uploadState?.(this.target));
    const card = mediaCard(this.lookup(this.target));
    if (card) this.dom.replaceChildren(card);
  }
  update(node: Node) {
    const raw = String(node.attrs.raw);
    if (node.type !== this.node.type || !raw.startsWith("!") || wikiTarget(raw) !== this.target) return false;
    this.node = node;
    if (!this.shown) this.dom.firstChild!.textContent = wikiLabel(raw);
    return true;
  }
  // A press plays the file and its controls work on their own; the editor sees no event in them.
  stopEvent(event: Event) { return !!this.shown?.contains(event.target as globalThis.Node) && !event.type.startsWith("drag"); }
  ignoreMutation() { return true; }
  destroy() { this.unwatch(); }
}

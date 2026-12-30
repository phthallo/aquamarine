import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { TextAlignCenter, TextAlignEnd, TextAlignStart } from "lucide-solid";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { alignsIn, schema, wikiLabel, wikiTarget, type Align } from "./markdown_doc";
import { embedWithWidth, imageSize } from "../image_size";
import { IconButton } from "../ui/icon-button";
import type { Action } from "../actions/action";

// Images in the rich editor. A selected image shows a handle on each side
// to resize it, keeping its shape, and a menu to align the line it is on
// and to go back to its own size. A drag changes only the page until the
// pointer is let go, so one undo puts the old size back.

const MIN_WIDTH = 48;
const ALIGN_BUTTONS = [
  { align: "" as Align, label: "Align left", icon: TextAlignStart },
  { align: "center" as Align, label: "Align centre", icon: TextAlignCenter },
  { align: "right" as Align, label: "Align right", icon: TextAlignEnd }
];

// The width and alt text `![[photo.png|a dog|300]]` asks for.
function embedSize(raw: string) {
  const label = wikiLabel(raw).replace(/\\\|/g, "|");
  const size = imageSize(label, true);
  const alt = size ? size.alt : label;
  return { width: size?.width ?? null, alt: alt === wikiTarget(raw) ? "" : alt };
}

const frames = new WeakMap<Element, FramedImage>();
// The actions of the image `el` is in, or null outside an image.
export const imageActions = (el: Element) => {
  const frame = el.closest(".image-frame");
  return frame ? frames.get(frame)?.actions() ?? null : null;
};

abstract class FramedImage implements NodeView {
  dom: HTMLSpanElement;
  protected img: HTMLImageElement | null = null;
  private handles: HTMLSpanElement[];
  private menu: HTMLSpanElement | null = null;
  private dispose: (() => void) | null = null;
  private readonly alignment = createSignal<Align | null>(null);
  private readonly sized = createSignal(false);

  constructor(protected node: Node, protected view: EditorView, protected getPos: () => number | undefined) {
    this.dom = document.createElement("span");
    frames.set(this.dom, this);
    this.handles = ([-1, 1] as const).map((side) => {
      const handle = document.createElement("span");
      handle.className = "image-handle";
      handle.dataset.side = side < 0 ? "left" : "right";
      handle.setAttribute("aria-hidden", "true");
      handle.addEventListener("pointerdown", (e) => this.drag(e, side));
      return handle;
    });
  }

  protected abstract width(node: Node): number | null;
  protected abstract withWidth(node: Node, width: number | null): Node["attrs"];

  // Puts the loaded image in the frame, with its handles.
  protected show(img: HTMLImageElement) {
    this.img = img;
    this.dom.classList.add("image-frame");
    this.dom.replaceChildren(img, ...this.handles);
    if (this.menu) this.dom.append(this.menu);
  }

  // The alignment of the line the image is on; null where it cannot have one.
  private lineAlign(): Align | null {
    const pos = this.getPos();
    if (pos == null) return null;
    const $pos = this.view.state.doc.resolve(pos);
    const line = $pos.parent;
    if (!(line.type === schema.nodes.paragraph || line.type === schema.nodes.heading) || !alignsIn($pos.node($pos.depth - 1))) return null;
    return line.attrs.align === "left" ? "" : line.attrs.align;
  }

  protected refresh() {
    this.alignment[1](this.lineAlign());
    this.sized[1](this.width(this.node) != null);
  }

  // The image menu's buttons, for a right-click on the image.
  actions(): Action[] {
    const align = this.lineAlign();
    const out: Action[] = align == null ? [] : ALIGN_BUTTONS.map((b) => ({ label: b.label, glyph: b.icon, disabled: align === b.align, run: () => this.setAlign(b.align) }));
    if (this.width(this.node) != null) out.push({ label: "Original size", run: () => this.dispatchAttrs(this.withWidth(this.node, null)) });
    return out;
  }

  private dispatchAttrs(attrs: Node["attrs"]) {
    const pos = this.getPos();
    if (pos == null) return;
    const tr = this.view.state.tr.setNodeMarkup(pos, undefined, attrs);
    this.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
  }

  private setAlign(align: Align) {
    const pos = this.getPos();
    if (pos == null) return;
    const $pos = this.view.state.doc.resolve(pos);
    const tr = this.view.state.tr.setNodeMarkup($pos.before(), undefined, { ...$pos.parent.attrs, align });
    this.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
    this.refresh();
  }

  private drag(e: PointerEvent, side: -1 | 1) {
    const img = this.img;
    if (!img || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const start = img.getBoundingClientRect().width;
    const room = this.dom.parentElement?.clientWidth || Infinity;
    // A centred image grows on both sides, so the handle keeps up with the pointer.
    const pace = this.lineAlign() === "center" ? 2 : 1;
    const x = e.clientX;
    let width = start;
    this.dom.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      width = Math.round(Math.max(MIN_WIDTH, Math.min(room, start + side * (ev.clientX - x) * pace)));
      img.style.width = `${width}px`;
    };
    const end = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      this.dom.classList.remove("resizing");
      img.style.width = "";
      if (ev.type === "pointerup" && Math.round(start) !== width) this.dispatchAttrs(this.withWidth(this.node, width));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  selectNode() {
    this.dom.classList.add("ProseMirror-selectednode");
    this.refresh();
    if (this.menu) return;
    this.menu = document.createElement("span");
    this.menu.className = "image-menu";
    this.menu.setAttribute("role", "toolbar");
    this.menu.setAttribute("aria-label", "Image");
    this.menu.addEventListener("mousedown", (e) => e.preventDefault());
    const [align] = this.alignment;
    const [sized] = this.sized;
    this.dispose = render(() => (
      <>
        <Show when={align() != null}>
          <For each={ALIGN_BUTTONS}>{(b) => (
            <IconButton label={b.label} size="sm" pressed={align() === b.align} onClick={() => this.setAlign(b.align)}>
              <b.icon size={16} />
            </IconButton>
          )}</For>
          <span class="sep" />
        </Show>
        <button type="button" class="btn-quiet" disabled={!sized()} onClick={() => this.dispatchAttrs(this.withWidth(this.node, null))}>Original size</button>
      </>
    ), this.menu);
    if (this.img) this.dom.append(this.menu);
  }

  deselectNode() {
    this.dom.classList.remove("ProseMirror-selectednode");
    this.dispose?.();
    this.dispose = null;
    this.menu?.remove();
    this.menu = null;
  }

  // The handles and the menu work on their own; the editor sees no event in them.
  stopEvent(event: Event) {
    const target = event.target as globalThis.Node;
    return this.handles.some((h) => h.contains(target)) || !!this.menu?.contains(target);
  }

  ignoreMutation() { return true; }

  destroy() { this.deselectNode(); }
}

// `![alt|300](src)`.
export class ImageView extends FramedImage {
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    super(node, view, getPos);
    const img = document.createElement("img");
    img.src = node.attrs.src;
    this.paint(img, node);
    this.show(img);
  }
  private paint(img: HTMLImageElement, node: Node) {
    img.alt = node.attrs.alt ?? "";
    if (node.attrs.title) img.title = node.attrs.title; else img.removeAttribute("title");
    if (node.attrs.width) img.width = node.attrs.width; else img.removeAttribute("width");
  }
  protected width(node: Node) { return node.attrs.width ?? null; }
  protected withWidth(node: Node, width: number | null) { return { ...node.attrs, width, height: null }; }
  update(node: Node) {
    if (node.type !== this.node.type || node.attrs.src !== this.node.attrs.src) return false;
    this.node = node;
    this.paint(this.img!, node);
    this.refresh();
    return true;
  }
}

export interface EmbedSource {
  // Where the file's bytes are, or null when there is no such file.
  imageUrl: (name: string) => Promise<string | null>;
  // Calls `fn` when the files change, so an embed that found none asks
  // again; returns the unwatch.
  watch?: ((fn: () => void) => () => void) | undefined;
  // The file's upload from this device, while it goes up or after it failed.
  uploadState?: ((name: string) => { error: string | null } | null) | undefined;
}

// "Uploading" beside the link while the file goes up, and the reason once the
// server refused it.
export function markUpload(dom: HTMLElement, state: { error: string | null } | null | undefined) {
  const status = state ? (state.error == null ? "Uploading" : `Not uploaded: ${state.error}`) : null;
  if (state) dom.dataset.upload = state.error == null ? "sending" : "failed";
  else delete dom.dataset.upload;
  let note = dom.querySelector<HTMLElement>(".embed-status");
  if (!status) { note?.remove(); return; }
  if (!note) {
    note = document.createElement("span");
    note.className = "embed-status";
    dom.append(note);
  }
  note.textContent = status;
}

// `![[photo.png|300]]`: the link as text, and in its place the image once it
// loads.
export class EmbedImageView extends FramedImage {
  private unwatch: () => void;
  private asking = false;
  // The files changed while it asked; ask again once it has the answer.
  private again = false;
  private gone = false;
  private readonly target: string;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined, private source: EmbedSource) {
    super(node, view, getPos);
    const raw = String(node.attrs.raw);
    this.target = wikiTarget(raw);
    this.dom.className = "wikilink";
    this.dom.dataset.wiki = this.target;
    this.dom.dataset.embed = "";
    this.dom.textContent = wikiLabel(raw);
    this.load();
    this.unwatch = source.watch?.(() => this.load()) ?? (() => {});
  }
  private load() {
    if (this.gone || this.img) return;
    markUpload(this.dom, this.source.uploadState?.(this.target));
    if (this.asking) { this.again = true; return; }
    this.asking = true;
    void this.source.imageUrl(this.target).then((url) => {
      this.asking = false;
      if (!url) {
        if (this.again) { this.again = false; this.load(); }
        return;
      }
      if (this.gone || this.img) return;
      const img = document.createElement("img");
      img.src = url;
      img.setAttribute("decoding", "async");
      img.className = "attachment-image";
      this.paint(img, this.node);
      this.show(img);
    });
  }
  private paint(img: HTMLImageElement, node: Node) {
    const { width, alt } = embedSize(String(node.attrs.raw));
    img.alt = alt;
    if (width) img.width = width; else img.removeAttribute("width");
  }
  protected width(node: Node) { return embedSize(String(node.attrs.raw)).width; }
  protected withWidth(node: Node, width: number | null) { return { ...node.attrs, raw: embedWithWidth(String(node.attrs.raw), width) }; }
  update(node: Node) {
    if (node.type !== this.node.type || !String(node.attrs.raw).startsWith("!") || wikiTarget(String(node.attrs.raw)) !== this.target) return false;
    this.node = node;
    if (this.img) this.paint(this.img, node);
    else this.dom.firstChild!.textContent = wikiLabel(String(node.attrs.raw));
    this.refresh();
    return true;
  }
  destroy() {
    super.destroy();
    this.gone = true;
    this.unwatch();
  }
}

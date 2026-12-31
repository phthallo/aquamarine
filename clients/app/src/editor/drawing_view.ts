import type { Node } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorView, NodeView } from "prosemirror-view";
import { showDrawing } from "../drawing/show";
import type { Store } from "../store";

const CONTROLS = "button, input, [tabindex]";

// A drawing in the rich editor. Its controls work on their own: the editor
// hears nothing of what is done in them, and the note doesn't change.
export class DrawingView implements NodeView {
  dom: HTMLElement;
  private readonly stop: () => void;
  constructor(private node: Node, view: EditorView, getPos: () => number | undefined, store: Store | undefined) {
    this.dom = document.createElement("div");
    this.dom.className = "note-drawing";
    this.dom.contentEditable = "false";
    this.stop = showDrawing(this.dom, node.attrs.source, store);
    // Out of the controls, back to the block.
    this.dom.addEventListener("keydown", (e) => {
      const pos = getPos();
      if (e.key !== "Escape" || pos == null) return;
      e.preventDefault();
      e.stopPropagation();
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
      view.focus();
    });
  }
  update(node: Node) {
    if (node.type !== this.node.type || node.attrs.source !== this.node.attrs.source) return false;
    this.node = node;
    return true;
  }
  stopEvent(event: Event) {
    const control = (event.target as Element).closest?.(CONTROLS);
    return !!control && this.dom.contains(control) && !event.type.startsWith("drag");
  }
  ignoreMutation() { return true; }
  destroy() { this.stop(); }
}

// Tab with a drawing selected goes to its first control.
export function intoDrawing(view: EditorView) {
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== "drawing") return false;
  const first = (view.nodeDOM(selection.from) as HTMLElement | null)?.querySelector<HTMLElement>(`:is(${CONTROLS}):not(:disabled, [tabindex="-1"])`);
  first?.focus();
  return !!first;
}

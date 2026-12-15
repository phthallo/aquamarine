// A canvas as a list, for a phone: its cards in reading order, drawn as the
// surface draws them, with groups as headings. A tap on a text card edits
// it with the surface's editor, and the change saves through the same body
// as the surface; positions, sizes and connections stay as they are.

import { createMemo, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import { EmptyState } from "../ui/empty-state";
import { useStore } from "../solid";
import { CanvasCard, cardSlot, tapEdits, type CardNav } from "./cards";
import { baseName, cardPage, isAttachmentPath, soleRecord } from "./cards/resolve";
import { parseCanvas, serializeCanvas, type CanvasNode } from "./model";
import { cardTitle } from "./surface";
import { readingOrder } from "./viewport";
import "../styles/canvas.css";

export interface CardListProps {
  store: Store;
  nav: CardNav;
  body: string;
  onBody: (body: string) => void;
  readOnly?: boolean | undefined;
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

export default function CardList(props: CardListProps) {
  const canvas = createMemo(() => parseCanvas(props.body));
  const byId = createMemo(() => new Map((canvas()?.nodes ?? []).map((n) => [n.id, n])));
  // Ids, not nodes, so a row keeps its card while the card changes.
  const order = createMemo(() => {
    const nodes = canvas()?.nodes ?? [];
    return readingOrder(nodes).map((i) => nodes[i].id);
  }, [], { equals: sameIds });
  const [editing, setEditing] = createSignal<string | null>(null);

  function change(next: CanvasNode) {
    const c = parseCanvas(props.body);
    if (!c || props.readOnly) return;
    props.onBody(serializeCanvas({ ...c, nodes: c.nodes.map((n) => (n.id === next.id ? next : n)) }));
  }

  return (
    <div class="canvas-list">
      <For each={order()} fallback={<EmptyState size="line" title="No cards yet." />}>
        {(id) => (
          <Show when={byId().get(id)}>
            {(n) => (
              <Show when={n().type !== "group"} fallback={
                <div class="canvas-list-item group" data-node={id}><h3 class="canvas-list-group">{cardTitle(n())}</h3></div>
              }>
                <Row store={props.store} nav={props.nav} node={n} editing={() => editing() === id} readOnly={!!props.readOnly}
                  edit={() => setEditing(id)} stopEditing={() => { if (editing() === id) setEditing(null); }} change={change} />
              </Show>
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

function Row(props: {
  store: Store; nav: CardNav; node: () => CanvasNode; editing: () => boolean; readOnly: boolean;
  edit: () => void; stopEditing: () => void; change: (next: CanvasNode) => void;
}) {
  const slot = cardSlot({ node: props.node, editing: props.editing, change: props.change, stopEditing: props.stopEditing });
  const n = props.node;
  const store = useStore(props.store);
  // A note card opens its note or canvas; a text card starts editing.
  // Links, checkboxes and record chips inside a card keep their own taps.
  const page = () => { const node = n(); return node.type === "file" ? (store(), cardPage(props.store.pages, node)) : null; };
  const edits = () => !props.readOnly && n().type === "text" && !props.editing();
  const act = (target: EventTarget | null) => {
    const p = page();
    if (p && !(target instanceof Element && target.closest("a, [data-canvas-live]"))) props.nav.page(p.id);
    else if (edits() && tapEdits(n(), target)) props.edit();
  };
  // Named as the surface names a card, a record card by its record's name.
  // A note or file that is gone says so, since the name replaces the card's
  // own "cannot be found" title.
  const name = () => {
    const node = n();
    const gone = node.type === "file" && !page() && !(isAttachmentPath(node.file) && store().attachments.lookup(baseName(node.file)));
    if (gone) return `${cardTitle(node)}, cannot be found`;
    return (node.type === "text" && soleRecord(node.text)?.label) || cardTitle(node);
  };
  return (
    <div class="canvas-list-item" data-node={n().id} data-color={n().color}
      role="group" aria-roledescription="card" aria-label={name()}
      aria-description={edits() ? "Enter to edit" : page() ? "Enter to open" : undefined}
      tabIndex={page() || edits() ? 0 : undefined}
      onClick={(e) => act(e.target)}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); act(e.target); } }}>
      <CanvasCard store={props.store} nav={props.nav} slot={slot} />
    </div>
  );
}

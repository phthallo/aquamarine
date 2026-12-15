// A canvas as a list, for a phone: its cards in reading order, groups as
// headings. Text cards are edited in place and save through the same body as
// the surface; positions, sizes and connections stay as they are.

import { createMemo, For, Match, Show, Switch } from "solid-js";
import { parseCanvas, serializeCanvas, type CanvasNode, type LinkNode, type TextNode } from "./model";
import { cardTitle } from "./surface";
import { readingOrder } from "./viewport";
import "../styles/canvas.css";

export interface CardListProps {
  body: string;
  onBody: (body: string) => void;
  readOnly?: boolean | undefined;
  // A tap on a file card.
  onOpen?: ((node: CanvasNode) => void) | undefined;
}

// A canvas file may come from anywhere: only web addresses become links.
const WEB = /^https?:\/\//i;
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

export default function CardList(props: CardListProps) {
  const canvas = createMemo(() => parseCanvas(props.body));
  const byId = createMemo(() => new Map((canvas()?.nodes ?? []).map((n) => [n.id, n])));
  // Ids, not nodes, so a row keeps its textarea while its text changes.
  const order = createMemo(() => {
    const nodes = canvas()?.nodes ?? [];
    return readingOrder(nodes).map((i) => nodes[i].id);
  }, [], { equals: sameIds });

  function setText(id: string, text: string) {
    const c = parseCanvas(props.body);
    if (!c || props.readOnly) return;
    props.onBody(serializeCanvas({ ...c, nodes: c.nodes.map((n) => (n.id === id && n.type === "text" ? { ...n, text } : n)) }));
  }

  return (
    <div class="canvas-list">
      <For each={order()} fallback={<p class="canvas-list-empty">No cards yet.</p>}>
        {(id) => (
          <Show when={byId().get(id)}>
            {(n) => <Row node={n()} readOnly={!!props.readOnly} onText={(text) => setText(id, text)} onOpen={props.onOpen} />}
          </Show>
        )}
      </For>
    </div>
  );
}

function Row(props: { node: CanvasNode; readOnly: boolean; onText: (text: string) => void; onOpen: CardListProps["onOpen"] }) {
  const n = () => props.node;
  const text = () => (n() as TextNode).text;
  return (
    <div class="canvas-list-item" classList={{ group: n().type === "group" }} data-node={n().id} data-color={n().color}>
      <Switch fallback={<div class="canvas-card-title">{cardTitle(n())}</div>}>
        <Match when={n().type === "text" && props.readOnly}><div class="canvas-card-text">{text()}</div></Match>
        <Match when={n().type === "text"}>
          <textarea class="canvas-list-text" aria-label="Card text" dir="auto" value={text()} onInput={(e) => props.onText(e.currentTarget.value)} />
        </Match>
        <Match when={n().type === "file"}>
          <button type="button" class="canvas-list-open" disabled={!props.onOpen} onClick={() => props.onOpen?.(n())}>{cardTitle(n())}</button>
        </Match>
        <Match when={n().type === "link"}>
          <Show when={WEB.test((n() as LinkNode).url)} fallback={<div class="canvas-card-link">{(n() as LinkNode).url}</div>}>
            <a class="canvas-list-open" href={(n() as LinkNode).url} target="_blank" rel="noopener noreferrer">{(n() as LinkNode).url}</a>
          </Show>
        </Match>
        <Match when={n().type === "group"}><h3 class="canvas-list-group">{cardTitle(n())}</h3></Match>
      </Switch>
    </div>
  );
}

import { Show } from "solid-js";
import canvasCss from "../styles/canvas.css?inline";
import cardsCss from "../styles/canvas_cards.css?inline";
import Surface, { textTitle, type CardSlot } from "../canvas/surface";
import type { CanvasNode } from "../canvas/model";
import { render } from "../markdown_render";
import { HOME_CSS, type Mount } from "./frame";

// A canvas used as a mood board, drawn read-only by the app's own canvas
// surface.
const BOARD = {
  nodes: [
    { id: "g", type: "group", label: "Harbour picture book", x: 0, y: 0, width: 900, height: 540 },
    { id: "brief", type: "text", text: "## Brief\nA lighthouse keeper's last winter. Muted blues, one warm light per spread.", x: 40, y: 60, width: 300, height: 150 },
    { id: "s1", type: "text", text: "Fog over the water, no horizon line", x: 400, y: 60, width: 200, height: 150, color: "5", x_aquamarine_shape: "sticky" },
    { id: "s2", type: "text", text: "Lamp light is the only orange", x: 650, y: 60, width: 200, height: 150, color: "2", x_aquamarine_shape: "sticky" },
    { id: "ref", type: "link", url: "https://en.wikipedia.org/wiki/Lighthouse_keeper", x: 40, y: 260, width: 300, height: 90 },
    { id: "pal", type: "text", text: "**Palette**\n\nNavy, slate, sea glass, one orange", x: 400, y: 260, width: 200, height: 120, color: "4" },
    { id: "sketch", type: "text", text: "Spread 3: the keeper on the stairs, window on the left", x: 650, y: 260, width: 200, height: 150, color: "6", x_aquamarine_shape: "sticky" },
    { id: "next", type: "text", text: "- [ ] Colour test for spread 3\n- [ ] Send roughs to the editor", x: 40, y: 400, width: 300, height: 100 }
  ],
  edges: [
    { id: "e1", fromNode: "brief", fromSide: "right", toNode: "s1", toSide: "left" },
    { id: "e2", fromNode: "s2", fromSide: "bottom", toNode: "sketch", toSide: "top" },
    { id: "e3", fromNode: "pal", fromSide: "right", toNode: "sketch", toSide: "left", label: "use" }
  ]
};

// The bodies canvas/cards draws for these kinds of card, without the store
// it needs for notes and records.
function Card(node: CanvasNode, slot: CardSlot) {
  if (node.type === "group") return <div class="canvas-group-label">{node.label || "Group"}</div>;
  return (
    <Show when={slot.level === "full"} fallback={<div class="card-heading"><span class="card-heading-text">{node.type === "text" ? textTitle(node.text) : ""}</span></div>}>
      {node.type === "link"
        ? <div class="card-link"><a class="card-title" href={node.url}>{new URL(node.url).host}</a><div class="card-url">{node.url}</div></div>
        : node.type === "text" ? <div class="prose card-prose" innerHTML={render(node.text)} /> : null}
    </Show>
  );
}

export function mountCanvas(slot: HTMLElement, mount: Mount) {
  mount(slot, () => (
    <div class="app-preview is-bare canvas-copy" aria-hidden="true" inert>
      <Surface body={JSON.stringify(BOARD)} onBody={() => {}} readOnly card={Card} />
    </div>
  ), `${canvasCss}\n${cardsCss}\n${HOME_CSS}`);
}

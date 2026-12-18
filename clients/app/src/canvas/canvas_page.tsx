// A canvas page as pages.tsx loads it: the surface with the app's cards, drops
// and opening, in one lazy chunk with them.

import { createSignal, onCleanup, Show } from "solid-js";
import { AddPicker } from "./add_picker";
import { freeSpot, nodeId } from "./edit";
import { isImagePath } from "./cards/resolve";
import type { Store } from "../store";
import { useStore } from "../solid";
import { CanvasCard, cardLabel, type CardNav } from "./cards";
import { acceptDrops } from "./cards/drop";
import { cardPage } from "./cards/resolve";
import { baseName, parseCanvas, type CanvasNode } from "./model";
import Surface, { cardTitle, type SurfaceApi, type SurfaceProps } from "./surface";
import { pointSource } from "../point_context";
import { canvasPointed } from "./point";
import { canvasOpened } from "./hub";
import { answerCard } from "./ai";
import { hostFor } from "../extensions/host";

export default function CanvasPage(props: Omit<SurfaceProps, "card" | "onReady" | "onOpen"> & { store: Store; nav: CardNav; pageId: string | null; title: string }) {
  const store = useStore(props.store);
  // A file card opens its note or canvas; a link card its address.
  const open = (node: CanvasNode) => {
    if (node.type === "file") {
      const page = cardPage(props.store.pages, node);
      if (page) props.nav.page(page.id);
      else if (props.store.attachments.find(baseName(node.file))) void import("../screens/file_view").then((m) => m.openFile(props.store, baseName(node.file), props.nav));
    } else if (node.type === "link") window.open(node.url, "_blank", "noopener,noreferrer");
  };
  let surface: SurfaceApi | undefined;
  // Where the Add search puts its card, in canvas units, while it is open.
  const [adding, setAdding] = createSignal<{ x: number; y: number } | null>(null);
  // Pasted or dropped files go up as attachments, each a file card; an image
  // shows as itself.
  const files = (list: File[], at: { x: number; y: number }) => {
    list.forEach((file, i) => {
      const spot = { x: at.x + i * 24, y: at.y + i * 24 };
      // The card is the link, so there is no Markdown to put in.
      const { name } = props.store.attachments.add(file, { insert: () => {}, replace: () => {} }, props.pageId);
      const image = isImagePath(name);
      const size = image ? { width: 320, height: 240 } : { width: 260, height: 60 };
      surface?.add([{ id: nodeId(), type: "file", file: name, x: Math.round(spot.x - size.width / 2), y: Math.round(spot.y - size.height / 2), ...size }]);
    });
  };
  return (
    <>
    <Surface
      body={props.body}
      onBody={props.onBody}
      readOnly={props.readOnly}
      ink={props.ink}
      viewKey={props.pageId}
      imageUrl={(file) => (store(), props.store.attachments.lookup(baseName(file))?.url ?? null)}
      onAddRecord={setAdding}
      onFiles={files}
      onOpen={open}
      cardLabel={(node) => (store(), cardLabel(props.store, node) ?? cardTitle(node))}
      card={(_node, slot) => <CanvasCard store={props.store} nav={props.nav} slot={slot} />}
      onReady={(api) => {
        surface = api;
        onCleanup(acceptDrops(props.store, api, props.pageId, () => !!props.readOnly));
        onCleanup(pointAndPlace(api));
      }}
    />
    <Show when={adding()}>{(at) => (
      <AddPicker store={props.store} canvasId={props.pageId} at={at()} onClose={() => setAdding(null)}
        onPick={(node) => {
          Object.assign(node, freeSpot(node, parseCanvas(props.body)?.nodes ?? []));
          surface?.add([node]);
          surface?.root.focus({ preventScroll: true });
        }} />
    )}</Show>
    </>
  );

  // Ctrl+J over the canvas (canvas/point.ts), and "Place on canvas" from an
  // AI answer.
  function pointAndPlace(api: SurfaceApi) {
    let pointer: { x: number; y: number } | null = null;
    const move = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY }; };
    const leave = () => { pointer = null; };
    api.root.addEventListener("pointermove", move, { passive: true });
    api.root.addEventListener("pointerleave", leave);
    const middle = () => {
      const r = api.root.getBoundingClientRect();
      return api.toCanvas(r.left + r.width / 2, r.top + r.height / 2);
    };
    const unpoint = pointSource(api.root, (el) => canvasPointed(el, {
      root: api.root,
      canvas: parseCanvas(props.body) ?? { nodes: [], edges: [] },
      selected: api.selected(),
      route: api.root.closest<HTMLElement>("[data-route]")?.dataset.route || (props.pageId ? `page/${props.pageId}` : "pages"),
      pageId: props.pageId,
      title: props.title,
      spotAt: () => (pointer ? api.toCanvas(pointer.x, pointer.y) : middle()),
      pageIdFor: (file) => cardPage(props.store.pages, { id: "", type: "file", file, x: 0, y: 0, width: 0, height: 0 })?.id ?? null,
      collectionOf: (extensionId, label) => hostFor(props.store)?.referenceFor(extensionId, label)?.collection ?? null
    }));
    const closed = props.pageId ? canvasOpened(props.pageId, {
      place(text, spot) {
        if (props.readOnly) return false;
        const own = spot && spot.page === props.pageId;
        const card = answerCard(text, own ? spot : middle());
        // In the middle of the view, beside the cards there rather than over them.
        if (!own) Object.assign(card, freeSpot(card, parseCanvas(props.body)?.nodes ?? []));
        api.add([card]);
        return true;
      }
    }) : () => {};
    return () => {
      api.root.removeEventListener("pointermove", move);
      api.root.removeEventListener("pointerleave", leave);
      unpoint();
      closed();
    };
  }
}

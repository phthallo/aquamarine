// A canvas page as pages.tsx loads it: the surface with the app's cards, drops
// and opening, in one lazy chunk with them.

import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { AddPicker, LinkField } from "./add_picker";
import { freeSpot, nearSpot, nodeId } from "./edit";
import { LINK_FIELD, linkSize } from "./link_info";
import { linkReader, willRead, type LinkReader } from "./links";
import { isImagePath } from "./cards/resolve";
import type { Store } from "../store";
import { useStore } from "../solid";
import { CanvasCard, cardLabel, type CardNav } from "./cards";
import { acceptDrops } from "./cards/drop";
import { cardPage } from "./cards/resolve";
import { baseName, parseCanvas, type CanvasNode } from "./model";
import Surface, { cardTitle, type AddKind, type AddSpot, type SurfaceApi, type SurfaceProps } from "./surface";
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
  // The kind the open search adds, and where its card goes. `card`: the link
  // card whose address is being edited.
  const [adding, setAdding] = createSignal<{ kind: AddKind; spot: AddSpot; card?: CanvasNode } | null>(null);
  const focus = () => surface?.root.focus({ preventScroll: true });
  let links: LinkReader | undefined;
  const place = (node: CanvasNode) => {
    Object.assign(node, nearSpot(node, parseCanvas(props.body)?.nodes ?? []));
    surface?.add([node]);
  };
  function addLink(url: string, at: { x: number; y: number }) {
    const size = linkSize(willRead(props.store, url));
    const node: CanvasNode = { id: nodeId(), type: "link", url, x: Math.round(at.x - size.width / 2), y: Math.round(at.y - size.height / 2), ...size };
    place(node);
    links?.read(node.id);
  }
  function editLink(id: string, url: string) {
    const node = surface?.node(id);
    if (node?.type !== "link") return;
    if (node.url !== url) {
      const { [LINK_FIELD]: _, ...rest } = node;
      surface?.change({ ...rest, url } as CanvasNode);
    }
    links?.read(id, true);
  }
  // A card that comes back with a redo, or whose canvas opens again, is read.
  createEffect(on(() => [props.body, props.readOnly], () => links?.look(), { defer: true }));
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
      onAdd={(kind, spot) => setAdding({ kind, spot })}
      hasPeople={() => !!hostFor(store())?.collections().some((c) => c.extensionId === "people" && c.collection === "people")}
      adding={adding()?.card ? null : adding()?.spot}
      onLink={addLink}
      onEditLink={(card, client) => setAdding({ kind: "link", card, spot: { at: { x: card.x, y: card.y }, client, above: false } })}
      onFiles={files}
      onOpen={open}
      cardLabel={(node) => (store(), cardLabel(props.store, node) ?? cardTitle(node))}
      card={(_node, slot) => <CanvasCard store={props.store} nav={props.nav} slot={slot} />}
      onReady={(api) => {
        surface = api;
        const reader = links = linkReader(props.store, api, props.pageId, () => !!props.readOnly);
        reader.look();
        onCleanup(() => reader.stop());
        onCleanup(acceptDrops(props.store, api, props.pageId, () => !!props.readOnly));
        onCleanup(pointAndPlace(api));
      }}
    />
    <Show when={adding()} keyed>{(a) => a.kind === "link" ? (
      <LinkField spot={a.spot} url={a.card?.type === "link" ? a.card.url : undefined}
        onClose={() => { setAdding(null); focus(); }}
        onBack={a.card ? undefined : () => { setAdding(null); surface?.openKinds(a.spot); }}
        onPick={(url) => { if (a.card) editLink(a.card.id, url); else addLink(url, a.spot.at); focus(); }} />
    ) : (
      <AddPicker store={props.store} kind={a.kind} canvasId={props.pageId} spot={a.spot}
        onClose={() => { setAdding(null); focus(); }}
        onBack={() => { setAdding(null); surface?.openKinds(a.spot); }}
        onPick={(node) => {
          place(node);
          focus();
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
        const card = answerCard(text, spot && spot.page === props.pageId ? spot : middle());
        // Beside the cards there rather than over them.
        Object.assign(card, freeSpot(card, parseCanvas(props.body)?.nodes ?? []));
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

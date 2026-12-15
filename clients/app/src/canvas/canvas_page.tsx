// A canvas page as pages.tsx loads it: the surface with the app's cards, drops
// and opening, in one lazy chunk with them.

import { onCleanup } from "solid-js";
import type { Store } from "../store";
import { CanvasCard, type CardNav } from "./cards";
import { acceptDrops } from "./cards/drop";
import { cardPage } from "./cards/resolve";
import type { CanvasNode } from "./model";
import Surface, { type SurfaceProps } from "./surface";

export default function CanvasPage(props: Omit<SurfaceProps, "card" | "onReady" | "onOpen"> & { store: Store; nav: CardNav; pageId: string | null }) {
  // A file card opens its note or canvas; a link card its address.
  const open = (node: CanvasNode) => {
    if (node.type === "file") {
      const page = cardPage(props.store.pages, node);
      if (page) props.nav.page(page.id);
    } else if (node.type === "link") window.open(node.url, "_blank", "noopener,noreferrer");
  };
  return (
    <Surface
      body={props.body}
      onBody={props.onBody}
      readOnly={props.readOnly}
      ink={props.ink}
      onOpen={open}
      card={(_node, slot) => <CanvasCard store={props.store} nav={props.nav} slot={slot} />}
      onReady={(api) => onCleanup(acceptDrops(props.store, api, props.pageId, () => !!props.readOnly))}
    />
  );
}

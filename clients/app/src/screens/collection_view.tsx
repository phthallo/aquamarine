// A saved view of one collection, under the collection's own heading and tabs
// (`collections/<extension>/<collection>/<view>`).
import { createMemo, createResource, createSignal, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { hostFor } from "../extensions/hosts";
import { viewRoute } from "../ext_routes";
import { humanize } from "../views/generic/sources";
import { OpenView, type RowSlot } from "../views/generic/view_tabs";
import { CollectionActions, collectionPanel, CollectionTabs, listedView, listTabs } from "./collection_tabs";

const TABS = "collection";

export function collectionViewScreen(store: Store, nav: Nav, path: string): Screen {
  const [, extensionId = "", collection = "", first = ""] = path.split("/");
  const [id, setId] = createSignal(first);
  const screen = mountScreen(() => {
    const live = useStore(store);
    const listed = () => (live(), listedView(store, extensionId, collection));
    const [slot, setSlot] = createSignal<RowSlot>();
    // An extension that is off still names its list in its manifest.
    const label = () => listed()?.listing.name ?? (live(), hostFor(store)?.installed.get(extensionId)?.manifest.collections?.[collection]?.listing?.name) ?? humanize(collection);
    // The list of an extension that is off is at its main view, which says so.
    const own = () => viewRoute(extensionId, listed()?.id ?? extensionId);
    // The list's own tabs are in the HTML of the list, which isn't on this page.
    const running = createMemo(() => (live(), listed() ? hostFor(store)?.viewCopy(extensionId, listed()!.id) ?? null : null));
    const version = createMemo(() => live().extensionRecordsVersion);
    const [html] = createResource(() => running() && ([running(), version()] as const), () => hostFor(store)!.renderView(extensionId, listed()!.id, "").catch(() => ""), {
      initialValue: (listed() && hostFor(store)?.keptRender(extensionId, listed()!.id, "")) ?? ""
    });
    const tabs = createMemo(() => listTabs(html.latest, ""));
    return (
      <>
        <CollectionTabs store={store} nav={nav} id={TABS} extensionId={extensionId} collection={collection} label={label()} route={own()} tabs={tabs()} value={id()} controls={setSlot}>
          <Show when={listed()}>{(view) => (
            <CollectionActions store={store} nav={nav} view={view()} onNew={(to) => nav.go(viewRoute(extensionId, view().id, to))} />
          )}</Show>
        </CollectionTabs>
        <div {...collectionPanel(TABS, id())}><OpenView store={store} nav={nav} id={id()} slot={slot()} /></div>
      </>
    );
  }, "page wide");
  return {
    ...screen,
    show(route) {
      const [head, ext, coll, next] = route.split("/");
      if (head !== "collections" || ext !== extensionId || coll !== collection || !next) return false;
      setId(next);
      return true;
    }
  };
}

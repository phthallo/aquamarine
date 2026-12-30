import { parseExtRoute, viewRoute } from "./ext_routes";
import { keptViews } from "./extensions/kept_views";
import { hostFor } from "./extensions/hosts";
import type { Store } from "./store";

// Addresses of a saved view open in the screen of what it shows:
// tasks/view/<id>, tag/<tag>/view/<id> and
// collections/<extension>/<collection>/<id>.
export function openViewIn(route: string): string | null {
  const [head, a, b, c] = route.split("/");
  if (head === "tasks" && a === "view") return b || null;
  if (head === "tag" && b === "view") return c || null;
  return head === "collections" ? c || null : null;
}

const viewsOf = (store: Store) => hostFor(store)?.views() ?? keptViews(store);

// The views with a link of their own.
export const ownViews = (store: Store) => viewsOf(store).filter((v) => !v.within);

function listed(store: Store, route: string) {
  const [head, extension, collection] = route.split("/");
  if (head !== "collections" || !collection) return undefined;
  return viewsOf(store).find((v) => v.extensionId === extension && v.listing?.collection === collection);
}

export const collectionName = (store: Store, route: string) => listed(store, route)?.listing?.name;

// The route of the collection a saved view of it is open in, or of the
// extension that a part's view is within, else `route`.
export function collectionPlace(store: Store, route: string) {
  if (route.startsWith("ext/")) {
    const { extensionId, viewId } = parseExtRoute(route);
    const within = viewsOf(store).find((v) => v.extensionId === extensionId && v.id === viewId)?.within;
    return within ? `ext/${within}` : route;
  }
  const view = listed(store, route);
  return view ? viewRoute(view.extensionId, view.id) : route;
}

// Addresses of extension tabs. An extension's main view, the one whose id is
// the extension's (else its only view), is at ext/<extension>, and a path in
// it at ext/<extension>/<path>; any other view is at
// ext/<extension>/<view>/<path>. The old ext/<extension>/<main view>/<path>
// still opens the main view, and currentRoute moves it to the short form.
//
// Telling a view from a path needs the extension's view ids. The shell names
// them once it knows them (from the running host, else the tabs kept from
// the last run); until then the main view is the one named after the
// extension and any other second part is a path in it.

export interface ExtRoute { extensionId: string; viewId: string; path: string }

let viewsOf: (extensionId: string) => string[] = () => [];
export function extensionViewsFrom(lookUp: (extensionId: string) => string[]) { viewsOf = lookUp; }

// null when the extension has several views and none is named after it:
// then every view keeps its id in the address.
export function mainView(extensionId: string, views = viewsOf(extensionId)): string | null {
  if (!views.length || views.includes(extensionId)) return extensionId;
  return views.length === 1 ? views[0]! : null;
}

export function parseExtRoute(route: string): ExtRoute {
  const [, extensionId = "", second = "", ...rest] = route.split("/");
  const views = viewsOf(extensionId);
  const main = mainView(extensionId, views);
  if (main === null || second === main || (second && views.includes(second))) return { extensionId, viewId: second, path: rest.join("/") };
  return { extensionId, viewId: main, path: [second, ...rest].filter(Boolean).join("/") };
}

export function viewRoute(extensionId: string, viewId: string, path = "") {
  const tail = path ? `/${path}` : "";
  const main = mainView(extensionId);
  const first = path.split("/")[0]!;
  // A path whose first part names a view would read as that view.
  const short = viewId === main && first !== main && !viewsOf(extensionId).includes(first);
  return short ? `ext/${extensionId}${tail}` : `ext/${extensionId}/${viewId}${tail}`;
}

export const canonicalExtRoute = (route: string) => {
  const { extensionId, viewId, path } = parseExtRoute(route);
  return viewRoute(extensionId, viewId, path);
};

// Whether two extension routes show the same view, whatever their paths.
export function sameExtView(a: string, b: string) {
  const x = parseExtRoute(a);
  const y = parseExtRoute(b);
  return x.extensionId === y.extensionId && x.viewId === y.viewId;
}

// Addresses of the app's own screens, and the links that lead to them.
import type { Store } from "./store";
import type { Nav } from "./screens/shell";
import { nextTask } from "./next_task";

// A screen's full address. The path is needed: the served page has
// <base href="/client/">, which would send a bare "#/route" to another page.
export const screenUrl = (route: string) => `${location.pathname}${location.search}#/${route}`;

const linkAt = (e: MouseEvent) => (e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href^="#"]') : null);

// The screen a link opens, or null for one with no address of its own: a
// footnote, a file, a record, or a note that isn't there.
function routeOf(store: Store, link: HTMLAnchorElement) {
  const href = link.getAttribute("href")!;
  if (href.startsWith("#/")) return href.slice(2);
  const note = link.dataset.wiki != null && store.linkTarget(link.dataset.wiki);
  return note ? `page/${note.id}` : null;
}

// Gives the link its full address while the browser opens or copies it. The
// handlers and styles that look for "#/…" find it again afterwards.
function lendAddress(link: HTMLAnchorElement, route: string) {
  const short = link.getAttribute("href")!;
  link.setAttribute("href", screenUrl(route));
  nextTask(() => link.setAttribute("href", short));
}

// Takes the in-app links no other handler took, wherever they are shown.
// Listens on the window, so add it after the handlers that go first.
export function takeAppLinks(store: Store, nav: Nav) {
  function take(e: MouseEvent) {
    const link = linkAt(e);
    if (!link || e.defaultPrevented) return;
    // The note editor opens its links itself, on the press.
    if (!link.dataset.media && link.closest("[contenteditable=true]")) {
      if (e.type !== "contextmenu") e.preventDefault();
      return;
    }
    const route = routeOf(store, link);
    if (e.type === "contextmenu" || e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey) {
      if (route != null) return lendAddress(link, route);
      if (e.type === "contextmenu") return;
    }
    e.preventDefault();
    if (route != null) nav.go(route);
    else void import("./screens/text_links").then((m) => m.followTextLink(store, nav, link));
  }
  const aux = (e: MouseEvent) => { if (e.button === 1) take(e); };
  window.addEventListener("click", take);
  window.addEventListener("auxclick", aux);
  window.addEventListener("contextmenu", take);
  return () => {
    window.removeEventListener("click", take);
    window.removeEventListener("auxclick", aux);
    window.removeEventListener("contextmenu", take);
  };
}

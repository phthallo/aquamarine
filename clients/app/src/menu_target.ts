// What a right-click, or a finger's hold and lift (ui/press.ts), opens the
// record menu (screens/record_menu.tsx) on.
import type { MenuEntry } from "./actions/action";

export type MenuTarget =
  // Something that gave its own actions (`ownMenu`, `offerMenu`).
  // `beside` opens the menu next to the element rather than at the pointer.
  | { kind: "own"; entries: () => MenuEntry[]; beside?: boolean | undefined; el: HTMLElement }
  // A tab of the main view's strip, by its place in the strip.
  | { kind: "tab"; index: number; el: HTMLElement }
  // A widget's tab in a pane (`paneTabMenu`): the route the widget shows, if
  // it has one, and how to close it.
  | { kind: "pane-tab"; route: string | null; close: () => void; el: HTMLElement }
  // A [[link]] in a note, by the name it links with: the note's menu once
  // the name finds one, else `missing`.
  | { kind: "wiki"; name: string; missing: () => MenuEntry[]; el: HTMLElement }
  | { kind: "task" | "page" | "event" | "project" | "routine"; id: string; el: HTMLElement }
  | { kind: "day"; date: string; el: HTMLElement }
  | { kind: "route"; path: string; el: HTMLElement }
  // An extension's own record, as "<extension>/<collection>/<id>".
  | { kind: "record"; extensionId: string; ref: string; el: HTMLElement }
  // A note's link to a record, as "<extension>/<record>".
  | { kind: "link"; extensionId: string; recordId: string; el: HTMLElement };

// Where the browser's own menu (paste, spelling, copy link address) is the useful one.
const NATIVE = "input, textarea, select, [contenteditable]:not([contenteditable=false]), .cm-editor";
const CANDIDATES = "[data-ref], [data-routine], [data-project], a[href], [data-date], .tab-list [role=tab]";
const REF = /^(task|page|event|project|day|record):(.+)$/;
const LINK = /^([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;

function fromRef(el: HTMLElement): MenuTarget | null {
  const value = el.dataset.ref || "";
  const link = LINK.exec(value);
  if (link) return { kind: "link", extensionId: link[1], recordId: link[2], el };
  const ref = REF.exec(value);
  if (!ref) return null;
  const [, kind, id] = ref;
  if (kind === "day") return { kind, date: id, el };
  if (kind === "record") {
    const at = id.indexOf("/");
    return at > 0 ? { kind, extensionId: id.slice(0, at), ref: id, el } : null;
  }
  return { kind: kind as "task" | "page" | "event" | "project", id, el };
}

// `beside`: the size of the element the menu opens next to, from (x, y).
export interface MenuAt { target: MenuTarget; x: number; y: number; beside?: { width: number; height: number }; within: Element | null }

// The point a menu opens at: the pointer, or below the element when the
// menu key opened it and the event has no position.
export function menuAt(e: MouseEvent, target: MenuTarget): MenuAt {
  const within = target.el.closest("[role=dialog]");
  const rect = target.el.getBoundingClientRect();
  if (target.kind === "own" && target.beside) return { target, x: rect.left, y: rect.top, beside: { width: rect.width, height: rect.height }, within };
  if (e.clientX || e.clientY) return { target, x: e.clientX, y: e.clientY, within };
  return { target, x: rect.left, y: rect.bottom, within };
}

// Rows and objects whose actions live in their component rather than in
// the record menu: the same list their ⋯ button or buttons offer.
const own = new WeakMap<Element, { entries: () => MenuEntry[]; beside?: boolean | undefined }>();
export function ownMenu(el: Element, entries: () => MenuEntry[], options?: { beside: boolean }) {
  own.set(el, { entries, beside: options?.beside });
}

const paneTabs = new WeakMap<Element, () => { route: string | null; close: () => void }>();
export function paneTabMenu(el: Element, tab: () => { route: string | null; close: () => void }) {
  paneTabs.set(el, tab);
}

// Actions for one right-click, given by a handler that runs before the
// shell's (the note editor's link or image under the pointer). The
// handler leaves the event alone and the shell opens the menu.
const offered = new WeakMap<Event, MenuTarget>();
export function offerMenu(e: Event, target: MenuTarget) {
  offered.set(e, target);
}
export const offeredMenu = (e: Event) => offered.get(e) ?? null;

const TAB = ".tab-list > * > [role=tab]";

// The nearest thing under `target` that has actions of its own, or null
// to leave the right-click to the browser.
export function menuTarget(target: Element | null): MenuTarget | null {
  if (!target) return null;
  const native = target.closest(NATIVE);
  for (let el = target as HTMLElement | null; el && el !== native; el = el.parentElement) {
    const mine = own.get(el);
    if (mine?.entries().length) return { kind: "own", ...mine, el };
    const tab = paneTabs.get(el);
    if (tab) return { kind: "pane-tab", ...tab(), el };
    if (native || !el.matches(CANDIDATES)) continue;
    const found = candidate(el);
    if (found !== undefined) return found;
  }
  return null;
}

// What `el`, one of CANDIDATES, stands for: undefined when it stands for
// nothing and the search goes on to its parent, null when the browser's
// menu is the right one.
export function candidate(el: HTMLElement): MenuTarget | null | undefined {
  const ref = fromRef(el);
  if (ref) return ref;
  if (el.dataset.routine) return { kind: "routine", id: el.dataset.routine, el };
  if (el.dataset.project) return { kind: "project", id: el.dataset.project, el };
  if (el.matches("a[href]")) {
    const href = el.getAttribute("href")!;
    if (!href.startsWith("#/")) return null;
    const page = /^#\/page\/([\w-]+)$/.exec(href);
    return page ? { kind: "page", id: page[1], el } : { kind: "route", path: href.slice(2), el };
  }
  if (el.dataset.date) return { kind: "day", date: el.dataset.date, el };
  if (el.matches(TAB)) return { kind: "tab", index: [...el.closest(".tab-list")!.querySelectorAll(TAB)].indexOf(el), el };
  return undefined;
}

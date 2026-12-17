// What a right-click, or a finger's hold and lift (ui/press.ts), opens the
// record menu (screens/record_menu.tsx) on.

export type MenuTarget =
  | { kind: "task" | "page" | "event" | "project" | "routine"; id: string; el: HTMLElement }
  | { kind: "day"; date: string; el: HTMLElement }
  | { kind: "route"; path: string; el: HTMLElement }
  // An extension's own record, as "<extension>/<collection>/<id>".
  | { kind: "record"; extensionId: string; ref: string; el: HTMLElement }
  // A note's link to a record, as "<extension>/<record>".
  | { kind: "link"; extensionId: string; recordId: string; el: HTMLElement };

// Where the browser's own menu (paste, spelling, copy link address) is the useful one.
const NATIVE = "input, textarea, select, [contenteditable]:not([contenteditable=false]), .cm-editor";
const CANDIDATES = "[data-ref], [data-routine], [data-project], a[href], [data-date]";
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

export interface MenuAt { target: MenuTarget; x: number; y: number; within: Element | null }

// The point a menu opens at: the pointer, or below the element when the
// menu key opened it and the event has no position.
export function menuAt(e: MouseEvent, target: MenuTarget): MenuAt {
  const within = target.el.closest("[role=dialog]");
  if (e.clientX || e.clientY) return { target, x: e.clientX, y: e.clientY, within };
  const rect = target.el.getBoundingClientRect();
  return { target, x: rect.left, y: rect.bottom, within };
}

// The nearest thing under `target` that has actions of its own, or null
// to leave the right-click to the browser.
export function menuTarget(target: Element | null): MenuTarget | null {
  if (!target || target.closest(NATIVE)) return null;
  for (let el = target.closest<HTMLElement>(CANDIDATES); el; el = el.parentElement?.closest<HTMLElement>(CANDIDATES) ?? null) {
    const ref = fromRef(el);
    if (ref) return ref;
    if (el.dataset.routine) return { kind: "routine", id: el.dataset.routine, el };
    if (el.dataset.project) return { kind: "project", id: el.dataset.project, el };
    if (el.matches("a[href]")) {
      const href = el.getAttribute("href")!;
      if (!href.startsWith("#/")) return null;
      return { kind: "route", path: href.slice(2), el };
    }
    if (el.dataset.date) return { kind: "day", date: el.dataset.date, el };
  }
  return null;
}

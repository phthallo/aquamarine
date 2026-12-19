import { createMemo } from "solid-js";
import type { Store } from "../store";
import { noteTitle } from "../format";
import type { CalendarEvent, Task } from "../types";
import { useStore } from "../solid";
import type { Nav } from "./shell";
import { attrIs } from "../point_context";
import { rowMove } from "../dnd";
import { parseRule } from "../recurrence";
import { wasmLoaded } from "../wasm";
import { frameRecordMenus } from "../extensions/menu";
import { recordActions } from "../actions/record";
import { ActionMenuItems } from "../actions/menu";
import { listAt } from "../views/selection";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";

import type { MenuAt } from "../menu_target";

// An event opens through its own block's click. The calendar may have drawn
// the block anew while the menu was open, so it is found again by its ref.
function openEvent(el: HTMLElement) {
  const block = el.isConnected ? el : document.querySelector<HTMLElement>(attrIs("data-ref", el.dataset.ref!));
  block?.click();
}

function findTask(store: Store, id: string): Task | undefined {
  return store.tasks.get(id) ?? [...store.subtasks.values()].flat().find((t) => t.id === id);
}

// The occurrence of event `id` a block stands for. Every occurrence of a
// repeating event has the event's id, so one is told apart by its start.
function findEvent(store: Store, id: string, starts: string | undefined): CalendarEvent | undefined {
  const days = [...[...store.calendars.values()].flatMap((c) => c.days), ...(store.today ? [{ events: store.today.events }] : [])];
  for (const day of days) for (const e of day.events) if (e.id === id && (!starts || e.starts_at === starts)) return e;
  return undefined;
}

// The menu a right-click opens on a task, note, event, project, routine,
// day, extension record or link anywhere in the app. Rows with a menu of
// their own keep it.
export function RecordMenu(props: { store: Store; nav: Nav; at: MenuAt; onClose: () => void; onTag: (name: string) => void }) {
  const store = useStore(props.store);
  const t = props.at.target;
  const id = "id" in t ? t.id : "";
  const task = () => (t.kind === "task" ? findTask(store(), id) : undefined);
  const page = () => (t.kind === "page" ? store().pages.get(id) : undefined);
  // The note list leaves bodies out, and Watch page reads a web clip's from its body.
  const listed = t.kind === "page" ? props.store.pages.get(id) : undefined;
  if (listed && listed.body == null && !listed.locked && (listed.kind ?? "page") === "page") props.store.loadPage(id).catch(() => {});
  const routine = () => (t.kind === "routine" ? store().routines.get(id) : undefined);
  // A repeating event's block must say which occurrence it is before Delete can ask which to delete.
  const event = () => {
    if (t.kind !== "event") return undefined;
    const starts = t.el.dataset.starts;
    const found = findEvent(store(), id, starts);
    return found && (starts || !found.recurrence || (wasmLoaded() && !parseRule(found.recurrence))) ? found : undefined;
  };
  const list = listAt(t.el);
  const context = {
    store: props.store,
    nav: props.nav,
    target: t,
    // Ctrl+J asks about the same things: whatever carries a `data-ref` the AI reads.
    asked: t.el.dataset.ref && t.kind !== "link" ? t.el.dataset.ref : null,
    tag: t.el.dataset.tagMenu,
    // An extension record's own Open and ⋯ items, from its view's frame.
    frameMenu: t.kind === "record" ? frameRecordMenus.get(t.el) : undefined,
    up: t.kind === "task" ? rowMove(t.el, -1) : null,
    down: t.kind === "task" ? rowMove(t.el, 1) : null,
    openEvent: () => openEvent(t.el),
    onTag: props.onTag,
    select: list && !list.selection.has(list.ref) ? () => list.selection.toggle(list.ref) : null
  };
  // A right-click on one of several selected rows acts on all of them.
  const bulk = () => (list && list.selection.count() > 1 && list.selection.has(list.ref) ? list.selection.menu() : null);
  const entries = createMemo(() => bulk()?.() ?? recordActions(context, { task: task(), page: page(), event: event(), routine: routine(), aiEnabled: store().aiEnabled }));

  // On top of the menu where it is a sheet (phones).
  const title = () => (bulk() ? `${list!.selection.count()} selected` : undefined) ?? (task()?.title ?? (page() && noteTitle(page())) ?? event()?.title ?? routine()?.name
    ?? (t.kind === "project" ? store().project(id)?.name : undefined) ?? (t.el.dataset.refLabel || t.el.textContent?.trim()));

  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) props.onClose(); }} placement="bottom-start" gutter={0}>
      <DropdownMenuTrigger as="span" aria-hidden="true" tabIndex={-1} style={{ position: "fixed", left: `${props.at.x}px`, top: `${props.at.y}px`, width: "0", height: "0", "pointer-events": "none" }} />
      <DropdownMenuContent mount={props.at.within ?? undefined} class="min-w-48" sheet={title()}>
        <ActionMenuItems entries={entries} slots />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

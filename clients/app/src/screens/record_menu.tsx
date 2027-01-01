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
import { recordActions, type RecordMenuContext } from "../actions/record";
import { ActionMenuItems } from "../actions/menu";
import { listAt } from "../views/selection";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";

import type { MenuAt, MenuTarget } from "../menu_target";
import { loadForWatch } from "../web_watches";
import { nextTask } from "../next_task";
import { draggedTask } from "../task_drop";
import type { DayPick } from "./day_picker";

const FOCUSABLE = "a[href], button:not(:disabled), [tabindex]:not([tabindex='-1'])";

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
export function RecordMenu(props: { store: Store; nav: Nav; at: MenuAt; tabs?: RecordMenuContext["tabs"]; onClose: () => void; onTag: (name: string) => void; onDay: (pick: DayPick) => void }) {
  const store = useStore(props.store);
  // A [[link]] to a note acts as the note.
  const at = props.at.target;
  const linked = at.kind === "wiki" ? props.store.linkResolver()(at.name) : null;
  const t: MenuTarget = linked ? { kind: "page", id: linked.id, el: at.el } : at;
  const id = "id" in t ? t.id : "";
  // The time a block or row stands for, when the task has several.
  const time = t.el.dataset.time ?? t.el.querySelector<HTMLElement>("[data-time]")?.dataset.time;
  const taskIn = (s: Store) => (time && draggedTask(s, { type: "task", task_id: id, time_id: time })) || findTask(s, id);
  const task = () => (t.kind === "task" ? taskIn(store()) : undefined);
  // A note's tab acts on the note too.
  const tabRoute = t.kind === "tab" ? props.tabs?.route(t.index) : t.kind === "pane-tab" ? t.route : undefined;
  const pageId = t.kind === "page" ? id : /^page\/([\w-]+)$/.exec(tabRoute ?? "")?.[1];
  const page = () => (pageId ? store().pages.get(pageId) : undefined);
  if (pageId) loadForWatch(props.store, props.store.pages.get(pageId));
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
    pickDay: () => props.onDay({ at: props.at, task: () => taskIn(props.store), returnFocus }),
    onTag: props.onTag,
    select: list && !list.selection.has(list.ref) ? () => list.selection.toggle(list.ref) : null,
    tabs: props.tabs
  };
  // A right-click on one of several selected rows acts on all of them.
  const bulk = () => (list && list.selection.count() > 1 && list.selection.has(list.ref) ? list.selection.menu() : null);
  const entries = createMemo(() => bulk()?.() ?? recordActions(context, { task: task(), page: page(), event: event(), routine: routine(), aiEnabled: store().aiEnabled }));

  // The menu's trigger is a stand-in at the pointer, so focus goes back to
  // the row itself, or to what had it before, unless a picked item moved
  // it on (a rename field, a dialog).
  const from = document.activeElement as HTMLElement | null;
  const returnFocus = (e: Event) => {
    e.preventDefault();
    nextTask(() => {
      const at = document.activeElement;
      if (at && at !== document.body && !at.closest("[role=menu]")) return;
      const back = t.el.isConnected && t.el.matches(FOCUSABLE) ? t.el : from?.isConnected && from !== document.body ? from : null;
      back?.focus({ preventScroll: true });
    });
  };

  // On top of the menu where it is a sheet (phones).
  const title = () => (bulk() ? `${list!.selection.count()} selected` : undefined) ?? (task()?.title ?? (page() && noteTitle(page())) ?? event()?.title ?? routine()?.name
    ?? (t.kind === "project" ? store().project(id)?.name : undefined) ?? (t.el.dataset.refLabel || t.el.textContent?.trim()));

  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) props.onClose(); }} placement="bottom-start" gutter={0}>
      <DropdownMenuTrigger as="span" aria-hidden="true" tabIndex={-1} style={{ position: "fixed", left: `${props.at.x}px`, top: `${props.at.y}px`, width: "0px", height: "0px", "pointer-events": "none" }} />
      <DropdownMenuContent mount={props.at.within ?? undefined} class="min-w-48" sheet={title()} onCloseAutoFocus={returnFocus}>
        <ActionMenuItems entries={entries} slots />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

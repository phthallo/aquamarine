import { RECORD_TYPES } from "../record_types";
import { ArrowDown, ArrowUp, CalendarDays, Check, CheckSquare, Copy, FileText, History, ListChecks, MessageSquare, Palette, PanelTop, Play, Plus, RotateCcw, Star, Sunrise, Timer, Trash2, Workflow, X } from "lucide-solid";
import type { Store } from "../store";
import { isNoteOrCanvas } from "../page_kind";
import type { CalendarEvent, Task } from "../types";
import { attempt, deleteNote, finishTask, skipTask, updateWithUndo } from "../notify";
import { addDays } from "../calendar";
import { fmtDay } from "../format";
import { todayOf } from "../needs_keys";
import { moveToDay, taskDay } from "../views/task_day";
import { isClosed } from "../task_status";
import type { Nav } from "../screens/shell";
import { archivePage, duplicatePage } from "../screens/page_actions";
import { deletable, deleteEvent } from "../screens/event_series";
import { openRecord } from "../screens/open_reference";
import type { MenuTarget } from "../menu_target";
import { EXTENSION_ICONS } from "../extensions/icons";
import type { FrameMenuItem } from "../extensions/frame_host";
import { watchItem } from "../web_watches";
import { inDemo } from "../extensions/hosts";
import { extensionOf } from "../extensions/menu";
import { extensionSettings } from "./extension";
import { mergeable, mergeEntry } from "../merge_menu";
import { SEPARATOR, type Action, type MenuEntry } from "./action";

// What the record menu reads about its target, looked up again each time
// the store changes.
export interface RecordFacts {
  // With the time of the block or row it opened on, when it has several.
  task?: Task | undefined;
  page?: ReturnType<Store["pages"]["get"]>;
  event?: CalendarEvent | undefined;
  routine?: ReturnType<Store["routines"]["get"]>;
  aiEnabled: boolean;
}

// What the record menu fixed when it opened.
export interface RecordMenuContext {
  store: Store;
  nav: Nav;
  target: MenuTarget;
  // The `data-ref` Ctrl+J would ask about, or null.
  asked: string | null;
  tag: string | undefined;
  frameMenu: { items: FrameMenuItem[]; pick(index: number): void } | undefined;
  // A row of a list in manual order moves by one place, as a drag would.
  up: (() => void) | null;
  down: (() => void) | null;
  openEvent: () => void;
  // Asks for a day in place of the menu.
  pickDay: () => void;
  onTag: (name: string) => void;
  // Starts selecting with this row, in a list that can select several.
  select?: (() => void) | null;
  // The main view's tabs, for a tab's menu.
  tabs?: { route(index: number): string | undefined; close(index: number): void } | undefined;
}

// Gives an open task another day, with Undo. Its time keeps the clock. A due
// date before the new day moves there too, as with Tomorrow on Today's Overdue
// card, and the note says so.
export function giveDay(store: Store, task: Task, day: string) {
  const patch = moveToDay(task, day, store.timezone);
  if (task.due_on && task.due_on < day) patch.due_on = day;
  return updateWithUndo(store, task, patch, `${patch.due_on ? "Due" : "Moved to"} ${fmtDay(day, todayOf(store))}`);
}

function frameAction(menu: NonNullable<RecordMenuContext["frameMenu"]>, item: FrameMenuItem): Action {
  const glyph = Object.hasOwn(EXTENSION_ICONS, item.icon) ? EXTENSION_ICONS[item.icon] : undefined;
  return { label: item.label, glyph, danger: item.danger, run: () => menu.pick(menu.items.indexOf(item)) };
}

// A tab's menu: Close tab, then the note's own actions for a note's tab,
// or Extension settings for an extension's.
function tabActions(c: RecordMenuContext, f: RecordFacts, route: string | null | undefined, close: () => void): MenuEntry[] {
  if (route === undefined) return [];
  const out: MenuEntry[] = [{ label: "Close tab", glyph: X, keys: "Delete", run: close }];
  if (route === null) return out;
  const page = /^page\/([\w-]+)$/.exec(route)?.[1];
  const ext = extensionOf(route);
  if (page && f.page) {
    const own = recordActions({ ...c, target: { kind: "page", id: page, el: c.target.el }, asked: null, select: null }, f).filter((e) => typeof e !== "object" || !/^Open/.test(e.label));
    out.push(SEPARATOR, ...own);
  } else if (ext) out.push(SEPARATOR, extensionSettings(ext, c.nav.go));
  return out;
}

// The record menu's rows for the target, top to bottom.
export function recordActions(c: RecordMenuContext, f: RecordFacts): MenuEntry[] {
  const { store, nav, target: t } = c;
  if (t.kind === "own") return t.entries();
  if (t.kind === "wiki") return t.missing();
  if (t.kind === "tab") return tabActions(c, f, c.tabs?.route(t.index), () => c.tabs!.close(t.index));
  if (t.kind === "pane-tab") return tabActions(c, f, t.route, t.close);
  const id = "id" in t ? t.id : "";
  const out: MenuEntry[] = [];
  const add = (...entries: MenuEntry[]) => out.push(...entries);

  const select = c.select;
  const selectAction: Action[] = select ? [{ label: "Select", glyph: CheckSquare, run: select }] : [];
  if (t.kind === "task") {
    add({ label: "Open", glyph: FileText, run: () => nav.task(id) }, ...selectAction);
    const task = f.task;
    if (task) {
      const done = isClosed(task);
      if (done) add({ label: "Reopen", glyph: RotateCcw, run: () => attempt(() => store.reopenTask(id)) });
      else {
        const tomorrow = addDays(todayOf(store), 1);
        add({ label: "Mark done", glyph: Check, run: () => void finishTask(store, id) },
          ...(taskDay(task, store.timezone) === tomorrow ? [] : [{ label: "Tomorrow", glyph: Sunrise, run: () => void giveDay(store, task, tomorrow) }]),
          { label: "Pick a day", glyph: CalendarDays, run: c.pickDay },
          { label: "Won't do", glyph: X, run: () => void skipTask(store, id) },
          { label: "Start focus", glyph: Timer, run: () => attempt(async () => { await store.startFocus(id); nav.go("focus"); }) });
      }
      if (c.up || c.down) {
        add({ label: "Move up", glyph: ArrowUp, disabled: !c.up, run: () => c.up?.() },
          { label: "Move down", glyph: ArrowDown, disabled: !c.down, run: () => c.down?.() });
      }
      add(SEPARATOR, { label: "Delete", glyph: Trash2, danger: true, run: () => deleteNote(`Deleted ${task.title || "task"}`, store.holdDelete("task", id)) });
    }
  } else if (t.kind === "page") {
    add({ label: "Open", glyph: FileText, run: () => nav.page(id) },
      { label: "Open in new tab", glyph: PanelTop, run: () => nav.openTab(`page/${id}`) }, ...selectAction);
    const page = f.page;
    if (page) {
      if (isNoteOrCanvas(page)) {
        add({ label: page.favorite ? "Unstar" : "Star", glyph: Star, run: () => attempt(() => store.favoritePage(id)) },
          { label: page.template ? "New note from template" : "Duplicate", glyph: Copy, run: () => duplicatePage(store, page, nav.page) });
        const watch = watchItem(store, page);
        if (watch) add(watch);
      }
      add(SEPARATOR, { label: isNoteOrCanvas(page) ? "Archive" : "Delete", glyph: Trash2, danger: true, run: () => archivePage(store, page) });
    }
  } else if (t.kind === "event") {
    add({ label: "Open", glyph: FileText, run: c.openEvent });
    const event = f.event;
    if (event && deletable(store, event)) add(SEPARATOR, { label: "Delete", glyph: Trash2, danger: true, run: () => void deleteEvent(store, event) });
  } else if (t.kind === "project") {
    const listOf = { filter: { project_id: id } };
    add({ label: "Open tasks", glyph: ListChecks, run: () => nav.open("tasks/list", listOf) },
      { label: "Open in new tab", glyph: PanelTop, run: () => nav.openTab("tasks/list", listOf) },
      ...mergeEntry(store, null, id, (into) => nav.go(`project/${into}`)));
  } else if (t.kind === "routine") {
    add({ label: "Open", glyph: FileText, run: () => nav.routine(id) });
    const routine = f.routine;
    if (routine) {
      add({ label: "Start", glyph: Play, run: () => nav.routine(id, true) },
        SEPARATOR,
        { label: "Delete", glyph: Trash2, danger: true, run: () => deleteNote(`Deleted ${routine.name || "routine"}. Its run history goes with it.`, store.holdDelete("routine", id)) });
    }
  } else if (t.kind === "route") {
    add({ label: "Open", glyph: FileText, run: () => nav.go(t.path) },
      { label: "Open in new tab", glyph: PanelTop, run: () => nav.openTab(t.path) }, ...selectAction);
  } else if (t.kind === "day") {
    add({ label: "New task due this day", glyph: Plus, run: () => nav.newTask({ due_on: t.date }) });
  } else if (t.kind === "link") {
    add({ label: "Open", glyph: FileText, run: () => openRecord(store, nav, t.extensionId, t.recordId, t.el.textContent || "") });
  } else if (t.kind === "record" && c.frameMenu) {
    const menu = c.frameMenu;
    add(...menu.items.filter((i) => !i.danger).map((i) => frameAction(menu, i)));
    const [ext, collection, record] = t.ref.split("/");
    if (ext === collection && mergeable(ext)) add(...mergeEntry(store, ext, record!, (into) => openRecord(store, nav, ext, into)));
    if (menu.items.some((i) => i.danger)) add(SEPARATOR, ...menu.items.filter((i) => i.danger).map((i) => frameAction(menu, i)));
  }

  // Who changed the record and when, in Activity: last of the record's own
  // rows, above Delete. A note's History is its versions, which link here.
  // "Automate…" opens a new workflow that starts when the record changes.
  const own: Action[] = [];
  if (id && t.kind in RECORD_TYPES && t.kind !== "page") own.push({ label: "History", glyph: History, run: () => nav.open(`activity/${t.kind}/${id}`) });
  if (((t.kind === "task" && f.task) || (t.kind === "page" && f.page)) && !inDemo(store)) own.push({ label: "Automate…", glyph: Workflow, run: () => nav.open(`workflows?automate=${t.kind === "task" ? "task" : "note"}:${id}`) });
  if (own.length) {
    const danger = out.findIndex((e, i) => e === SEPARATOR && typeof out[i + 1] === "object" && (out[i + 1] as Action).danger);
    if (danger >= 0) out.splice(danger, 0, ...own);
    else add(...own);
  }
  const asked = c.asked;
  if (asked && f.aiEnabled) {
    add(SEPARATOR, { label: "Ask AI about this", glyph: MessageSquare, run: () => store.ai.askAbout(asked, t.el.dataset.refLabel || "", t.el.dataset.refKind) });
  }
  const tag = c.tag;
  if (tag) add(SEPARATOR, { label: `Colour of #${tag}`, glyph: Palette, run: () => c.onTag(tag) });
  if (t.kind === "record") {
    if (c.frameMenu?.items.length || (asked && f.aiEnabled)) add(SEPARATOR);
    add(extensionSettings(t.extensionId, nav.go));
  }
  return out;
}

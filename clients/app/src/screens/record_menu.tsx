import { For, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ArrowDown, ArrowUp, Check, Copy, FileText, ListChecks, MessageCircle, Palette, PanelTop, Play, Plus, Puzzle, RotateCcw, Star, Timer, Trash2 } from "lucide-solid";
import type { Store } from "../store";
import { isNoteOrCanvas } from "../page_kind";
import { noteTitle } from "../format";
import type { CalendarEvent, Task } from "../types";
import { useStore } from "../solid";
import { attempt, deleteNote } from "../notify";
import type { Nav } from "./shell";
import { archivePage, duplicatePage } from "./page_actions";
import { deletable, deleteEvent } from "./event_series";
import { openRecord } from "./open_reference";
import { attrIs } from "../point_context";
import { rowMove } from "../dnd";
import { parseRule } from "../recurrence";
import { wasmLoaded } from "../wasm";
import { extensionSettingsRoute, frameRecordMenus } from "../extensions/menu";
import { EXTENSION_ICONS } from "../extensions/icons";
import type { FrameMenuItem } from "../extensions/frame_host";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";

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

// One item an extension's frame gave, drawn like the app's own items: its
// icon, or an empty slot of the same width.
function FrameItem(props: { item: FrameMenuItem; pick: () => void }) {
  const icon = Object.hasOwn(EXTENSION_ICONS, props.item.icon) ? EXTENSION_ICONS[props.item.icon] : null;
  return (
    <DropdownMenuItem danger={props.item.danger} onSelect={props.pick}>
      <Show when={icon} fallback={<span class="menu-icon-slot" aria-hidden="true" />}>{(Icon) => <Dynamic component={Icon()} size={14} />}</Show>
      {props.item.label}
    </DropdownMenuItem>
  );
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
  const routine = () => (t.kind === "routine" ? store().routines.get(id) : undefined);
  // A repeating event's block must say which occurrence it is before Delete can ask which to delete.
  const event = () => {
    if (t.kind !== "event") return undefined;
    const starts = t.el.dataset.starts;
    const found = findEvent(store(), id, starts);
    return found && (starts || !found.recurrence || (wasmLoaded() && !parseRule(found.recurrence))) ? found : undefined;
  };
  const tag = t.el.dataset.tagMenu;
  const listOf = { filter: { project_id: id } };
  // Ctrl+J asks about the same things: whatever carries a `data-ref` the AI reads.
  const asked = t.el.dataset.ref && t.kind !== "link" ? t.el.dataset.ref : null;
  // An extension record's own Open and ⋯ items, from its view's frame.
  const frameMenu = t.kind === "record" ? frameRecordMenus.get(t.el) : undefined;
  // A row of a list in manual order moves by one place, as a drag would.
  const up = t.kind === "task" ? rowMove(t.el, -1) : null;
  const down = t.kind === "task" ? rowMove(t.el, 1) : null;

  // On top of the menu where it is a sheet (phones).
  const title = () => (task()?.title ?? (page() && noteTitle(page())) ?? event()?.title ?? routine()?.name
    ?? (t.kind === "project" ? store().project(id)?.name : undefined) ?? (t.el.dataset.refLabel || t.el.textContent?.trim()));

  function toggleDone() {
    const done = task()?.status === "done";
    attempt(() => (done ? props.store.reopenTask(id) : props.store.completeTask(id)));
  }
  function focus() {
    attempt(async () => { await props.store.startFocus(id); props.nav.go("focus"); });
  }
  function removeTask() {
    deleteNote(`Deleted ${task()?.title || "task"}`, props.store.holdDelete("task", id));
  }
  function removeRoutine() {
    deleteNote(`Deleted ${routine()?.name || "routine"}. Its run history goes with it.`, props.store.holdDelete("routine", id));
  }
  function ask(ref: string) {
    props.store.ai.askAbout(ref, t.el.dataset.refLabel || "", t.el.dataset.refKind);
  }

  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) props.onClose(); }} placement="bottom-start" gutter={0}>
      <DropdownMenuTrigger as="span" aria-hidden="true" tabIndex={-1} style={{ position: "fixed", left: `${props.at.x}px`, top: `${props.at.y}px`, width: "0", height: "0", "pointer-events": "none" }} />
      <DropdownMenuContent mount={props.at.within ?? undefined} class="min-w-48" sheet={title()}>
        <Switch>
          <Match when={t.kind === "task"}>
            <DropdownMenuItem onSelect={() => props.nav.task(id)}><FileText size={14} />Open</DropdownMenuItem>
            <Show when={task()}>{(it) => <>
              <DropdownMenuItem onSelect={toggleDone}>
                <Show when={it().status === "done"} fallback={<><Check size={14} />Mark done</>}><RotateCcw size={14} />Reopen</Show>
              </DropdownMenuItem>
              <Show when={it().status !== "done"}>
                <DropdownMenuItem onSelect={focus}><Timer size={14} />Start focus</DropdownMenuItem>
              </Show>
              <Show when={up || down}>
                <DropdownMenuItem disabled={!up} onSelect={() => up?.()}><ArrowUp size={14} />Move up</DropdownMenuItem>
                <DropdownMenuItem disabled={!down} onSelect={() => down?.()}><ArrowDown size={14} />Move down</DropdownMenuItem>
              </Show>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={removeTask}><Trash2 size={14} />Delete</DropdownMenuItem>
            </>}</Show>
          </Match>
          <Match when={t.kind === "page"}>
            <DropdownMenuItem onSelect={() => props.nav.page(id)}><FileText size={14} />Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab(`page/${id}`)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
            <Show when={page()}>{(p) => <>
              <Show when={isNoteOrCanvas(p())}>
                <DropdownMenuItem onSelect={() => attempt(() => props.store.favoritePage(id))}>
                  <Star size={14} />{p().favorite ? "Remove from favorites" : "Add to favorites"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => duplicatePage(props.store, p(), props.nav.page)}><Copy size={14} />{p().template ? "New note from template" : "Duplicate"}</DropdownMenuItem>
              </Show>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={() => archivePage(props.store, p())}><Trash2 size={14} />{isNoteOrCanvas(p()) ? "Archive" : "Delete"}</DropdownMenuItem>
            </>}</Show>
          </Match>
          <Match when={t.kind === "event"}>
            <DropdownMenuItem onSelect={() => openEvent(t.el)}><FileText size={14} />Open</DropdownMenuItem>
            <Show when={event()}>{(e) => (
              <Show when={deletable(store(), e())}>
                <DropdownMenuSeparator />
                <DropdownMenuItem danger onSelect={() => void deleteEvent(props.store, e())}><Trash2 size={14} />Delete</DropdownMenuItem>
              </Show>
            )}</Show>
          </Match>
          <Match when={t.kind === "project"}>
            <DropdownMenuItem onSelect={() => props.nav.open("tasks/list", listOf)}><ListChecks size={14} />Open tasks</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab("tasks/list", listOf)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
          </Match>
          <Match when={t.kind === "routine"}>
            <DropdownMenuItem onSelect={() => props.nav.routine(id)}><FileText size={14} />Open</DropdownMenuItem>
            <Show when={routine()}>
              <DropdownMenuItem onSelect={() => props.nav.routine(id, true)}><Play size={14} />Start</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={removeRoutine}><Trash2 size={14} />Delete</DropdownMenuItem>
            </Show>
          </Match>
          <Match when={t.kind === "route" && t}>{(r) => <>
            <DropdownMenuItem onSelect={() => props.nav.go(r().path)}><FileText size={14} />Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab(r().path)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
          </>}</Match>
          <Match when={t.kind === "day" && t}>{(d) => (
            <DropdownMenuItem onSelect={() => props.nav.newTask({ due_on: d().date })}><Plus size={14} />New task due this day</DropdownMenuItem>
          )}</Match>
          <Match when={t.kind === "link" && t}>{(l) => (
            <DropdownMenuItem onSelect={() => openRecord(props.store, props.nav, l().extensionId, l().recordId, l().el.textContent || "")}><FileText size={14} />Open</DropdownMenuItem>
          )}</Match>
          <Match when={t.kind === "record" && frameMenu}>{(menu) => <>
            <For each={menu().items.filter((i) => !i.danger)}>{(item) => <FrameItem item={item} pick={() => menu().pick(menu().items.indexOf(item))} />}</For>
            <Show when={menu().items.some((i) => i.danger)}>
              <DropdownMenuSeparator />
              <For each={menu().items.filter((i) => i.danger)}>{(item) => <FrameItem item={item} pick={() => menu().pick(menu().items.indexOf(item))} />}</For>
            </Show>
          </>}</Match>
        </Switch>
        <Show when={asked && store().aiEnabled && asked}>{(ref) => <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => ask(ref())}><MessageCircle size={14} />Ask AI about this</DropdownMenuItem>
        </>}</Show>
        <Show when={tag}>{(name) => <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => props.onTag(name())}><Palette size={14} />Colour of #{name()}</DropdownMenuItem>
        </>}</Show>
        <Show when={t.kind === "record" && t}>{(r) => <>
          <Show when={frameMenu?.items.length || (asked && store().aiEnabled)}><DropdownMenuSeparator /></Show>
          <DropdownMenuItem onSelect={() => props.nav.go(extensionSettingsRoute(r().extensionId))}><Puzzle size={14} />Extension settings</DropdownMenuItem>
        </>}</Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

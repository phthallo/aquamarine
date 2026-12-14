import { Match, Show, Switch } from "solid-js";
import { Check, Copy, FileText, ListChecks, Palette, PanelTop, Plus, RotateCcw, Star, Timer, Trash2 } from "lucide-solid";
import type { Store } from "../store";
import { isNote } from "../store";
import { useStore } from "../solid";
import { attempt, deleteNote } from "../notify";
import type { Nav } from "./shell";
import { archivePage, duplicatePage } from "./page_actions";
import { attrIs } from "../point_context";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";

export type MenuTarget =
  | { kind: "task" | "page" | "event" | "project"; id: string; el: HTMLElement }
  | { kind: "route"; path: string; el: HTMLElement }
  | { kind: "day"; date: string; el: HTMLElement };

// Where the browser's own menu (paste, spelling, copy link address) is the useful one.
const NATIVE = "input, textarea, select, [contenteditable]:not([contenteditable=false]), .cm-editor";
const CANDIDATES = "[data-ref], [data-project], a[href], [data-date]";

// The nearest thing under `target` that has actions of its own, or null
// to leave the right-click to the browser.
export function menuTarget(target: Element | null): MenuTarget | null {
  if (!target || target.closest(NATIVE)) return null;
  for (let el = target.closest<HTMLElement>(CANDIDATES); el; el = el.parentElement?.closest<HTMLElement>(CANDIDATES) ?? null) {
    // Extension record pills carry `<extension>/<record>` and open on their own.
    const ref = /^(task|page|event):(.+)$/.exec(el.dataset.ref || "");
    if (ref) return { kind: ref[1] as "task" | "page" | "event", id: ref[2], el };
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

// An event opens through its own block's click. The calendar may have drawn
// the block anew while the menu was open, so it is found again by its ref.
function openEvent(el: HTMLElement) {
  const block = el.isConnected ? el : document.querySelector<HTMLElement>(attrIs("data-ref", el.dataset.ref!));
  block?.click();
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

// The menu a right-click opens on a task, note, event, project, day or
// link anywhere in the app. Rows with a menu of their own keep it.
export function RecordMenu(props: { store: Store; nav: Nav; at: MenuAt; onClose: () => void; onTag: (name: string) => void }) {
  const store = useStore(props.store);
  const t = props.at.target;
  const task = () => (t.kind === "task" ? store().tasks.get(t.id) : undefined);
  const page = () => (t.kind === "page" ? store().pages.get(t.id) : undefined);
  const tag = t.el.dataset.tagMenu;
  const id = "id" in t ? t.id : "";
  const listOf = { filter: { project_id: id } };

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

  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) props.onClose(); }} placement="bottom-start" gutter={0}>
      <DropdownMenuTrigger as="span" aria-hidden="true" tabIndex={-1} style={{ position: "fixed", left: `${props.at.x}px`, top: `${props.at.y}px`, width: "0", height: "0", "pointer-events": "none" }} />
      <DropdownMenuContent mount={props.at.within ?? undefined} class="min-w-48">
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
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={removeTask}><Trash2 size={14} />Delete</DropdownMenuItem>
            </>}</Show>
          </Match>
          <Match when={t.kind === "page"}>
            <DropdownMenuItem onSelect={() => props.nav.page(id)}><FileText size={14} />Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab(`page/${id}`)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
            <Show when={page()}>{(p) => <>
              <Show when={isNote(p())}>
                <DropdownMenuItem onSelect={() => attempt(() => props.store.favoritePage(id))}>
                  <Star size={14} />{p().favorite ? "Remove from favorites" : "Add to favorites"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => duplicatePage(props.store, p(), props.nav.page)}><Copy size={14} />{p().template ? "New note from template" : "Duplicate"}</DropdownMenuItem>
              </Show>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={() => archivePage(props.store, p())}><Trash2 size={14} />{isNote(p()) ? "Archive" : "Delete"}</DropdownMenuItem>
            </>}</Show>
          </Match>
          <Match when={t.kind === "event"}>
            <DropdownMenuItem onSelect={() => openEvent(t.el)}><FileText size={14} />Open</DropdownMenuItem>
          </Match>
          <Match when={t.kind === "project"}>
            <DropdownMenuItem onSelect={() => props.nav.open("tasks/list", listOf)}><ListChecks size={14} />Open tasks</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab("tasks/list", listOf)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
          </Match>
          <Match when={t.kind === "route" && t}>{(r) => <>
            <DropdownMenuItem onSelect={() => props.nav.go(r().path)}><FileText size={14} />Open</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.nav.openTab(r().path)}><PanelTop size={14} />Open in new tab</DropdownMenuItem>
          </>}</Match>
          <Match when={t.kind === "day" && t}>{(d) => (
            <DropdownMenuItem onSelect={() => props.nav.newTask({ due_on: d().date })}><Plus size={14} />New task due this day</DropdownMenuItem>
          )}</Match>
        </Switch>
        <Show when={tag}>{(name) => <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => props.onTag(name())}><Palette size={14} />Colour of #{name()}</DropdownMenuItem>
        </>}</Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

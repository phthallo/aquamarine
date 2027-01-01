// The search that puts a note, canvas, task, event, project, routine or an
// extension's record (a person, a recipe) on a canvas as a card, held to one
// kind or over every kind (surface.tsx openKinds). The palette's list and
// keys, in a popover where the card goes, or the palette's dialog on a phone.

import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { CalendarDays, FileText, Folder, LayoutDashboard, Plus, Repeat, Shapes, User } from "lucide-solid";
import { BackButton } from "~/ui/back-button";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { NARROW, useMedia } from "~/ui/responsive";
import { SearchField } from "~/ui/search-field";
import type { Store } from "../store";
import { useStore } from "../solid";
import { editedAt, fmtRelative, noteTitle } from "../format";
import { isNoteOrCanvas } from "../page_kind";
import { todayOf } from "../needs";
import { projectTasks } from "../project_tasks";
import { recentRecords } from "../recent";
import { eventDetail, Glyph, taskDetail, taskGlyph, type Icon } from "../screens/palette";
import { byDue } from "../screens/task_row";
import type { CalendarEvent, Page, Project, SearchResults, Task } from "../types";
import { allRecords } from "../views/generic/sources";
import { dayOf } from "../zone";
import type { CanvasNode } from "./model";
import { addressIn, hostOf } from "./link_info";
import type { AddKind, AddSpot } from "./surface";
import { extensionCard, pageCard, projectCard, recordCard } from "./cards/resolve";

type At = { x: number; y: number };
// `of`: the kind it is found under; none for a routine or another
// extension's record. `hint`: what tells it from others of its kind.
interface Found { key: string; label: string; kind: string; of?: AddKind; hint?: () => string; glyph: string | Icon; card: (at: At) => CanvasNode }

const DEBOUNCE = 200;
const SHOWN = 30;
const PLACEHOLDER: Record<Exclude<AddKind, "link">, string> = {
  note: "Search notes", task: "Search tasks", project: "Search projects", person: "Search people", event: "Search events", all: "Search notes, tasks, people and more"
};

const pageRow = (store: Store, p: Page): Found => ({
  key: `page:${p.id}`, label: noteTitle(p), kind: p.kind === "canvas" ? "Canvas" : "Note", of: "note", hint: () => fmtRelative(editedAt(p), "short"),
  glyph: p.icon || (p.kind === "canvas" ? LayoutDashboard : FileText), card: (at) => pageCard(p, store.pages, at)
});
const taskRow = (store: Store, t: Task): Found => ({ key: `task:${t.id}`, label: t.title, kind: "Task", of: "task", hint: () => taskDetail(store, t), glyph: taskGlyph(t), card: (at) => recordCard("task", t.id, t.title, at) });
const eventRow = (store: Store, e: CalendarEvent): Found => ({ key: `event:${e.id}`, label: e.title, kind: "Event", of: "event", hint: () => eventDetail(store, e), glyph: CalendarDays, card: (at) => recordCard("event", e.id, e.title, at) });
const projectRow = (store: Store, p: Project): Found => ({
  key: `project:${p.id}`, label: p.name, kind: "Project", of: "project", glyph: Folder, card: (at) => projectCard(store, p.id, p.name, at),
  hint: () => { const n = projectTasks(store, p.id).open.length; return n ? `${n} open` : ""; }
});

function rows(store: Store, r: SearchResults): Found[] {
  return [
    ...r.pages.filter((p) => !p.archived_at && isNoteOrCanvas(p)).map((p) => pageRow(store, p)),
    ...r.tasks.map((t) => taskRow(store, t)),
    ...r.events.map((e) => eventRow(store, e)),
    ...r.projects.map((p) => projectRow(store, p)),
    ...r.routines.map((x): Found => ({ key: `routine:${x.id}`, label: x.name, kind: "Routine", glyph: x.icon || Repeat, card: (at) => recordCard("routine", x.id, x.name, at) })),
    ...r.records.map((x): Found => ({ key: `${x.extension_id}:${x.id}`, label: x.title, kind: x.collection ? x.collection[0].toUpperCase() + x.collection.slice(1).replace(/s$/, "") : "Record", glyph: Shapes, card: (at) => extensionCard(x.extension_id, x.id, x.title, at) }))
  ];
}

// What a kind lists before anything is typed.
function first(store: Store, kind: AddKind, canvasId: string | null): Found[] {
  switch (kind) {
    case "note": return (store.openableList as Page[]).map((p) => pageRow(store, p));
    case "task": return [...store.openTasks as Task[]].sort(byDue).map((t) => taskRow(store, t));
    case "project": return (store.projectList as Project[]).map((p) => projectRow(store, p));
    case "event": {
      const today = todayOf(store);
      return store.cachedEvents().filter((e) => !e.locked && dayOf(new Date(e.ends_at ?? e.starts_at), store.timezone) >= today)
        .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at)).map((e) => eventRow(store, e));
    }
    case "all": {
      const recent = recentRecords(store).filter((row) => row.kind !== "page" || row.page.id !== canvasId);
      return recent.length ? recent.map((row) => (row.kind === "page" ? pageRow(store, row.page) : taskRow(store, row.task))) : [...first(store, "note", canvasId), ...first(store, "task", canvasId)];
    }
    default: return [];
  }
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function AddPicker(props: { store: Store; kind: Exclude<AddKind, "link">; canvasId: string | null; spot: AddSpot; onPick: (node: CanvasNode) => void; onBack: () => void; onClose: () => void }) {
  const store = useStore(props.store);
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  const [remote, setRemote] = createSignal<Found[]>([]);
  // People are an extension's records, read here as they can be encrypted.
  // Null until read. Not a resource, which would suspend the canvas.
  const [people, setPeople] = createSignal<Found[] | null>(null);
  if (props.kind === "person") void allRecords(props.store, "people", "people").catch(() => []).then((records) => setPeople(records.flatMap(({ id, data }): Found[] => {
    const name = text(data?.name);
    return name && !data?.archived ? [{ key: `people:${id}`, label: name, kind: "Person", hint: () => text(data?.job) || text(data?.company), glyph: User, card: (at) => extensionCard("people", id, name, at) }] : [];
  }).sort((a, b) => a.label.localeCompare(b.label))));
  const found = createMemo((): Found[] => {
    store();
    const q = query().trim();
    if (props.kind === "person") return (people() ?? []).filter((p) => p.label.toLowerCase().includes(q.toLowerCase()));
    if (!q) return first(props.store, props.kind, props.canvasId);
    return [...rows(props.store, props.store.localSearch(q)), ...remote()].filter((f) => props.kind === "all" || f.of === props.kind);
  });
  const items = createMemo(() => {
    const seen = new Set<string>(props.canvasId ? [`page:${props.canvasId}`] : []);
    return found().filter((f) => !seen.has(f.key) && seen.add(f.key)).slice(0, SHOWN);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  createEffect(on(query, (q) => {
    clearTimeout(timer);
    const mine = ++generation;
    setRemote([]);
    if (q.trim().length < 2 || props.kind === "person" || props.kind === "project") return;
    // The server also finds extension records and what this device has not synced.
    timer = setTimeout(() => {
      void props.store.search(q).catch(() => null).then((found) => {
        if (found && mine === generation) setRemote(rows(props.store, found));
      });
    }, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });

  function pick(i: number) {
    const item = items().at(i);
    if (!item) return;
    const card = item.card(props.spot.at);
    props.onClose();
    props.onPick(card);
  }
  function move(to: number) {
    setIndex(to);
    document.getElementById(`canvas-add-${to}`)?.scrollIntoView?.({ block: "nearest" });
  }
  return (
    <AddFrame spot={props.spot} label={PLACEHOLDER[props.kind]} onClose={props.onClose}>
      <div class="canvas-add-head">
        <BackButton title="Back to kinds" onClick={props.onBack} />
        <SearchField
          placeholder={PLACEHOLDER[props.kind]}
          label={PLACEHOLDER[props.kind]}
          role="combobox"
          aria-expanded="true"
          aria-controls="canvas-add-list"
          aria-autocomplete="list"
          aria-activedescendant={items().length ? `canvas-add-${index()}` : undefined}
          value={query()}
          onValue={(words) => { setQuery(words); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); move(Math.max(0, Math.min(items().length - 1, index() + 1))); }
            else if (e.key === "ArrowUp") { e.preventDefault(); move(Math.max(0, index() - 1)); }
            else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); pick(index()); }
            else if (e.key === "Backspace" && !query() && !e.repeat) { e.preventDefault(); props.onBack(); }
          }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
      </div>
      <ul id="canvas-add-list" role="listbox" aria-label="Results">
        <For each={items()} fallback={<Show when={props.kind !== "person" || people()}><li class="none" role="presentation"><Show when={query().trim()} fallback={<EmptyState size="line" title="Nothing matches" />}><NothingMatches words={query()} /></Show></li></Show>}>{(item, i) => (
          <li id={`canvas-add-${i()}`} role="option" aria-selected={i() === index()} onClick={() => pick(i())} onMouseMove={() => setIndex(i())}>
            <Glyph of={item.glyph} /><span class="label">{item.label}</span>
            <span class="kind">{props.kind === "all" ? item.kind : item.hint?.()}</span>
          </li>
        )}</For>
      </ul>
    </AddFrame>
  );
}

// The address of a new link card, or with `url` of one being edited.
export function LinkField(props: { spot: AddSpot; url?: string | undefined; onPick: (url: string) => void; onBack?: (() => void) | undefined; onClose: () => void }) {
  const [typed, setTyped] = createSignal(props.url ?? "");
  const address = createMemo(() => addressIn(typed()));
  const pick = () => {
    const url = address();
    if (!url) return;
    props.onClose();
    props.onPick(url);
  };
  return (
    <AddFrame spot={props.spot} label="Paste an address" onClose={props.onClose}>
      <div class="canvas-add-head">
        <Show when={props.onBack}>{(back) => <BackButton title="Back to kinds" onClick={() => back()()} />}</Show>
        <input
          type="url"
          inputmode="url"
          enterkeyhint="done"
          autocomplete="off"
          spellcheck={false}
          placeholder="Paste an address"
          aria-label="Paste an address"
          aria-describedby="canvas-add-problem"
          value={typed()}
          onInput={(e) => setTyped(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); pick(); }
            else if (e.key === "Backspace" && !typed() && !e.repeat && props.onBack) { e.preventDefault(); props.onBack(); }
          }}
          ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
        />
      </div>
      <Show when={typed().trim()}>
        <Show when={address()} fallback={<p class="canvas-add-problem" id="canvas-add-problem">Not a web address</p>}>
          {(url) => <Button variant="ghost" class="canvas-add-link" onClick={pick}><Show when={props.url === undefined} fallback="Save"><Plus size={16} /><span>Add {hostOf(url())}</span></Show></Button>}
        </Show>
      </Show>
    </AddFrame>
  );
}

// A popover where the card goes, or on a phone the palette's dialog.
export function AddFrame(props: { spot: AddSpot; label: string; onClose: () => void; children: JSX.Element }) {
  const narrow = useMedia(NARROW);
  const change = (open: boolean) => { if (!open) props.onClose(); };
  return (
    <Show when={narrow()} fallback={
      <Popover open onOpenChange={change} placement={props.spot.above ? "top-start" : "bottom-start"} getAnchorRect={() => ({ ...props.spot.client, width: 0, height: 0 })}>
        <PopoverTrigger as="span" class="canvas-menu-anchor" aria-hidden="true" tabindex="-1" />
        <PopoverContent class="canvas-add palette" aria-label={props.label} onOpenAutoFocus={(e: Event) => e.preventDefault()} onCloseAutoFocus={(e: Event) => e.preventDefault()}>{props.children}</PopoverContent>
      </Popover>
    }>
      <Dialog open onOpenChange={change}>
        <DialogContent variant="launcher" class="canvas-add palette">
          <DialogTitle class="sr-only">{props.label}</DialogTitle>
          {props.children}
        </DialogContent>
      </Dialog>
    </Show>
  );
}

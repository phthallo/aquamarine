// The search that puts a note, canvas, task, event, project, routine or an
// extension's record (a person, a recipe) on a canvas as a card: from the
// toolbar's Add, the canvas menu, or [[ typed on the canvas. The palette's
// look and keys; a full-screen sheet on a phone, as every kit dialog is.

import { createEffect, createMemo, createSignal, For, on, onCleanup } from "solid-js";
import { CalendarDays, Circle, CircleCheck, FileText, Folder, LayoutDashboard, Repeat, Shapes } from "lucide-solid";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import type { Store } from "../store";
import { useStore } from "../solid";
import { noteTitle } from "../format";
import { recentRecords } from "../recent";
import { Glyph, type Icon } from "../screens/palette";
import type { SearchResults } from "../types";
import type { CanvasNode } from "./model";
import { extensionCard, pageCard, recordCard } from "./cards/resolve";

interface Found { key: string; label: string; kind: string; glyph: string | Icon; card: (at: { x: number; y: number }) => CanvasNode }

const DEBOUNCE = 200;
const SHOWN = 30;

function rows(store: Store, r: SearchResults, canvasId: string | null): Found[] {
  return [
    ...r.pages.filter((p) => p.id !== canvasId && !p.archived_at && (!p.kind || p.kind === "page" || p.kind === "canvas")).map((p): Found => ({
      key: `page:${p.id}`, label: noteTitle(p), kind: p.kind === "canvas" ? "Canvas" : "Note", glyph: p.icon || (p.kind === "canvas" ? LayoutDashboard : FileText), card: (at) => pageCard(p, store.pages, at)
    })),
    ...r.tasks.map((t): Found => ({ key: `task:${t.id}`, label: t.title, kind: "Task", glyph: t.status === "done" ? CircleCheck : Circle, card: (at) => recordCard("task", t.id, t.title, at) })),
    ...r.events.map((e): Found => ({ key: `event:${e.id}`, label: e.title, kind: "Event", glyph: CalendarDays, card: (at) => recordCard("event", e.id, e.title, at) })),
    ...r.projects.map((p): Found => ({ key: `project:${p.id}`, label: p.name, kind: "Project", glyph: Folder, card: (at) => recordCard("project", p.id, p.name, at) })),
    ...r.routines.map((x): Found => ({ key: `routine:${x.id}`, label: x.name, kind: "Routine", glyph: x.icon || Repeat, card: (at) => recordCard("routine", x.id, x.name, at) })),
    ...r.records.map((x): Found => ({ key: `${x.extension_id}:${x.id}`, label: x.title, kind: x.collection ? x.collection[0].toUpperCase() + x.collection.slice(1).replace(/s$/, "") : "Record", glyph: Shapes, card: (at) => extensionCard(x.extension_id, x.id, x.title, at) }))
  ];
}

export function AddPicker(props: { store: Store; canvasId: string | null; onPick: (node: CanvasNode) => void; onClose: () => void; at: { x: number; y: number } }) {
  const store = useStore(props.store);
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  const [remote, setRemote] = createSignal<Found[]>([]);
  const recent = createMemo((): Found[] => {
    store();
    return recentRecords(props.store).flatMap((row): Found[] => row.kind === "page"
      ? row.page.id === props.canvasId ? [] : [{ key: `page:${row.page.id}`, label: noteTitle(row.page), kind: row.page.kind === "canvas" ? "Canvas" : "Note", glyph: row.page.icon || FileText, card: (at) => pageCard(row.page, props.store.pages, at) }]
      : [{ key: `task:${row.task.id}`, label: row.task.title, kind: "Task", glyph: row.task.status === "done" ? CircleCheck : Circle, card: (at) => recordCard("task", row.task.id, row.task.title, at) }]);
  });
  const local = createMemo(() => (store(), query().trim() ? rows(props.store, props.store.localSearch(query()), props.canvasId) : []));
  const items = createMemo(() => {
    if (!query().trim()) return recent();
    const seen = new Set<string>();
    return [...local(), ...remote()].filter((f) => !seen.has(f.key) && seen.add(f.key)).slice(0, SHOWN);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  createEffect(on(query, (q) => {
    clearTimeout(timer);
    const mine = ++generation;
    setRemote([]);
    if (q.trim().length < 2) return;
    // The server also finds extension records and what this device has not synced.
    timer = setTimeout(() => {
      void props.store.search(q).catch(() => null).then((found) => {
        if (found && mine === generation) setRemote(rows(props.store, found, props.canvasId));
      });
    }, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });

  function pick(i: number) {
    const item = items().at(i);
    if (!item) return;
    const card = item.card(props.at);
    props.onClose();
    props.onPick(card);
  }
  function move(to: number) {
    setIndex(to);
    document.getElementById(`canvas-add-${to}`)?.scrollIntoView?.({ block: "nearest" });
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent variant="launcher" class="palette">
        <DialogTitle class="sr-only">Add to canvas</DialogTitle>
        <input
          type="search"
          enterkeyhint="search"
          placeholder="Search notes, tasks, people and more"
          aria-label="Search notes, tasks, people and more"
          role="combobox"
          aria-expanded="true"
          aria-controls="canvas-add-list"
          aria-autocomplete="list"
          aria-activedescendant={items().length ? `canvas-add-${index()}` : undefined}
          value={query()}
          onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); move(Math.min(items().length - 1, index() + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); move(Math.max(0, index() - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); pick(index()); }
          }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <ul id="canvas-add-list" role="listbox" aria-label="Results">
          <For each={items()} fallback={<li class="none" role="presentation">{query().trim() ? "Nothing matches" : "Type to search"}</li>}>{(item, i) => (
            <li id={`canvas-add-${i()}`} role="option" aria-selected={i() === index()} onClick={() => pick(i())} onMouseMove={() => setIndex(i())}>
              <Glyph of={item.glyph} />{item.label}
              <span class="kind">{item.kind}</span>
            </li>
          )}</For>
        </ul>
      </DialogContent>
    </Dialog>
  );
}

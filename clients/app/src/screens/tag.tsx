import { createMemo, createResource, createSignal, createUniqueId, For, onCleanup, Show, type Accessor } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { CalendarEvent, TagUse } from "../types";
import { attempt, deleteNote } from "../notify";
import { CalendarDays, FileText, Tag } from "lucide-solid";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { RecordRow } from "~/ui/record-row";
import { LoadState } from "./load_state";
import { ColorSwatches } from "~/ui/color-swatches";
import { TAG_COLORS, confirmTagDelete } from "./settings/tags";
import { TaskRow } from "./task_row";
import { eventEditor } from "./calendar";
import { draggable } from "../dnd";
import { editedAt, fmtFullDate, fmtRelative, noteTitle, parseTime } from "../format";
import { hostFor } from "../extensions/host";
import { iconElement } from "../extensions/icons";
import { openRecord } from "./open_reference";
import { tagRoute } from "./routes";
import { isClosed } from "../task_status";
import type { SavedView } from "../views/generic/types";
import { retagViews, savedViews, viewTag } from "../views/generic/saved";
import { OpenView, openFromTab, viewPanel, ViewTabs, type Pick, type RowSlot } from "../views/generic/view_tabs";
import "../styles/later/pane_widgets.css";

// Everything carrying one tag. Tasks and pages come from the store; events
// are not synced, so they come from the server.
export function TagSummary(props: { store: Store; nav: Nav; name: string; onRename: (name: string) => void }) {
  const store = useStore(props.store);
  const tasks = createMemo(() => [...store().tasks.values()].filter((t) => (t.tags || []).includes(props.name))
    .sort((a, b) => Number(isClosed(a)) - Number(isClosed(b))));
  const pages = createMemo(() => store().pageList.filter((p) => (p.tags || []).includes(props.name)));
  const [events, { refetch }] = createResource(() => props.name, (name) => props.store.api.taggedEvents(name).catch(() => [] as CalendarEvent[]));
  // Records are read as their extension, so a sealed collection is searched on this device.
  const [records] = createResource(() => [props.name, store().extensionRecordsVersion] as const,
    ([name]) => hostFor(props.store)?.tagged(name) ?? []);
  const recordCount = () => (records() ?? []).reduce((n, g) => n + g.records.length, 0);
  const total = () => tasks().length + pages().length + (events()?.length || 0) + recordCount();

  // A tag only exists on the server once something carries it, so a fresh name has no swatches yet.
  // Its colours come again whenever any tag changed, here or on another device.
  const colors = createMemo(() => store().me?.tag_colors);
  let renaming = false;
  let closed = false;
  onCleanup(() => { closed = true; });
  // The name it was last found by, which a rename here changes later.
  let asked = "";
  const [tag, { refetch: refetchTag }] = createResource(() => [props.name, colors()] as const, async ([name], { value: before }): Promise<TagUse | undefined> => {
    const known = name === asked ? (before as TagUse | undefined) : undefined;
    asked = name;
    try {
      const all = await props.store.api.tagUses();
      const now = all.find((t) => t.id === known?.id) ?? all.find((t) => t.name === name);
      if (now && now.name !== name) void follow(name, now);
      return now;
    } catch (e) {
      if (known) return known;
      throw e;
    }
  });
  // Renamed in another pane or on another device. The pane that renamed it may
  // still be fetching what carries the new name. Where that fetch failed, the
  // tag is read again once one works.
  async function follow(from: string, seen: TagUse) {
    await props.store.idle();
    if (!closed && !renaming && !props.store.tagsBehind && props.name === from) props.onRename(seen.name);
  }
  // Reading an errored resource throws.
  const found = () => (tag.error ? undefined : tag());
  // A memo, so that reading the tag again doesn't replace what is being typed.
  const savedName = createMemo(() => found()?.name ?? "");
  const unreachable = () => store().offline || (tag.error instanceof ApiError && tag.error.unreachable);
  const recolor = (t: TagUse, color: string) => attempt(async () => {
    const next = await props.store.api.updateTag(t.id, { color });
    props.store.setTagColor(next.name, next.color);
  });
  // Tasks and pages carry the new name after a sync, so the store refreshes
  // before the page takes the new name.
  async function rename(t: TagUse, input: HTMLInputElement) {
    const name = input.value.trim();
    if (!name || name === t.name) {
      input.value = t.name;
      return;
    }
    renaming = true;
    const ok = await attempt(async () => {
      const next = await props.store.renameTag(t, name);
      props.store.setTagColor(t.name, null);
      props.store.setTagColor(next.name, next.color);
      await retagViews(props.store, t.name, next.name);
      await props.store.refresh();
      props.onRename(next.name);
    });
    renaming = false;
    if (!ok) input.value = t.name;
  }
  // The delete is sent once its Undo window ends (Store.holdTagDelete).
  async function remove(t: TagUse) {
    if (!(await confirmTagDelete(t))) return;
    deleteNote(`Deleted #${t.name}`, props.store.holdTagDelete(t));
    props.nav.go("today");
  }

  const openEvent = (event: CalendarEvent) => eventEditor(props.store, { event }).then((changed) => { if (changed) refetch(); });

  return (
    <>
      <Show when={found()} fallback={
        <Show when={!tag.loading}>
          <Show when={unreachable()} fallback={
            <Show when={tag.error} fallback={<p class="hint">Save something with this tag to rename or colour it.</p>}>
              <LoadState error={(tag.error as Error).message} retry={refetchTag} />
            </Show>
          }>
            <p class="hint">Renaming and colouring a tag need the server.</p>
          </Show>
        </Show>
      }>{(t) => (
        <div class="row tag-edit">
          <input type="text" maxlength={40} aria-label="Name" value={savedName()} onChange={(e) => rename(t(), e.currentTarget)} />
          <ColorSwatches colors={TAG_COLORS} value={store().tagColors[props.name] || "gray"} label={`Colour of #${props.name}`} onChange={(c) => recolor(t(), c)} />
          <Button size="sm" variant="danger-quiet" class="ml-auto" onClick={() => remove(t())}>Delete tag</Button>
        </div>
      )}</Show>
      <Show when={total() === 0 && !events.loading && !records.loading}><EmptyState size="line" title={`Nothing is tagged #${props.name}`} /></Show>
      <Show when={tasks().length}>
        <section class="section">
          <h2>Tasks <span class="count">{tasks().length}</span></h2>
          <For each={tasks()}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
        </section>
      </Show>
      <Show when={pages().length}>
        <section class="section">
          <h2>Notes <span class="count">{pages().length}</span></h2>
          <For each={pages()}>{(p) => (
            <RecordRow href={`#/page/${p.id}`} icon={FileText} glyph={p.icon || undefined} title={noteTitle(p)} when={fmtRelative(editedAt(p))} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))} />
          )}</For>
        </section>
      </Show>
      <Show when={events()?.length}>
        <section class="section">
          <h2>Events <span class="count">{events()!.length}</span></h2>
          <For each={events()}>{(e) => (
            <RecordRow
              onClick={() => openEvent(e)}
              icon={CalendarDays}
              title={e.title}
              when={`${fmtFullDate(parseTime(e.starts_at)!)}${e.all_day ? "" : ` ${store().clock(e.starts_at)}`}`}
            />
          )}</For>
        </section>
      </Show>
      <For each={records() ?? []}>{(group) => (
        <section class="section">
          <h2>{group.entry.extensionName} <span class="count">{group.records.length}</span></h2>
          <For each={group.records}>{(r) => (
            <RecordRow
              onClick={() => openRecord(props.store, props.nav, group.entry.extensionId, r.id, group.entry.prefix)}
              glyph={iconElement(group.entry.icon, 16) ?? group.entry.prefix}
              title={r.title}
            />
          )}</For>
        </section>
      )}</For>
    </>
  );
}

// The tag's page as the first tab, then the saved views narrowed to the tag.
// In a pane (`main` false) a view opens in the pane.
function TagPage(props: { store: Store; nav: Nav; name: string; main: boolean; saved: Accessor<string | null>; setSaved: (id: string | null) => void; onRename: (name: string) => void }) {
  const store = useStore(props.store);
  const views = createMemo(() => (store(), savedViews(props.store).filter((v) => viewTag(v) === props.name)));
  const [slot, setSlot] = createSignal<RowSlot>();
  const tabsId = props.main ? "tag" : `tag-${createUniqueId()}`;
  const value = () => props.saved() ?? ALL;
  const routeOf = (id: string) => (id === ALL ? tagRoute(props.name) : `${tagRoute(props.name)}/view/${id}`);
  const pick = (id: string, how: Pick) => {
    if (props.main) openFromTab(props.nav, routeOf(id), how);
    else props.setSaved(id === ALL ? null : id);
  };
  // Renamed on another device: the open view has the new name.
  const follow = (view: SavedView) => {
    const name = viewTag(view);
    if (!name) return false;
    if (props.main) openFromTab(props.nav, `${tagRoute(name)}/view/${view.id}`, { replace: true, now: true });
    else props.onRename(name);
    return true;
  };
  return (
    <>
      <header>
        <h1 class="repeats-bar"><span data-tag-menu={props.name}>#{props.name}</span></h1>
      </header>
      <ViewTabs store={props.store} nav={props.nav} id={tabsId} label={`#${props.name}`} own={[{ id: ALL, label: "All", icon: Tag }]} views={views()} value={value()} onPick={pick} onLeft={follow}
        onNewTab={(id) => props.nav.openTab(routeOf(id))} preset={() => ({})} tag={props.name} controls={setSlot} />
      <div {...viewPanel(tabsId, value())}>
        <Show when={props.saved()} fallback={<TagSummary store={props.store} nav={props.nav} name={props.name} onRename={props.onRename} />}>
          {(id) => <OpenView store={props.store} nav={props.nav} id={id()} slot={slot()} tag={props.name} />}
        </Show>
      </div>
    </>
  );
}

const ALL = "all";

// `onRename` tells a pane, which has no address, the tag's new name.
export function tagScreen(store: Store, nav: Nav, tag: string, { main = false, saved, onRename }: { main?: boolean; saved?: string | undefined; onRename?: ((name: string) => void) | undefined } = {}): Screen {
  const [name, setName] = createSignal(tag);
  const [open, setOpen] = createSignal(saved ?? null);
  let closed = false;
  const renamed = (next: string) => {
    setName(next);
    onRename?.(next);
    // Another screen may be open by the time the server has answered.
    if (main && !closed) nav.replace(open() ? `${tagRoute(next)}/view/${open()}` : tagRoute(next));
  };
  const screen = mountScreen(() => <TagPage store={store} nav={nav} name={name()} main={main} saved={open} setSaved={setOpen} onRename={renamed} />);
  return {
    ...screen,
    dispose() { closed = true; screen.dispose(); },
    show(route) {
      const [head, tag, view, id] = route.split("/");
      if (head !== "tag" || decodeURIComponent(tag ?? "") !== name()) return false;
      setOpen(view === "view" && id ? id : null);
      return true;
    }
  };
}

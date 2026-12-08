import { createMemo, createResource, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { CalendarEvent, TagUse } from "../types";
import { attempt, deleteNote, undoWindow } from "../notify";
import { CalendarDays, FileText } from "lucide-solid";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { RecordRow } from "~/ui/record-row";
import { LoadState } from "./load_state";
import { ColorSwatches } from "~/ui/color-swatches";
import { TAG_COLORS, confirmTagDelete } from "./settings/tags";
import { TaskRow } from "./tasks";
import { eventEditor } from "./calendar";
import { draggable } from "../dnd";
import { fmtFullDate, fmtRelative, parseTime } from "../format";
import { tagChipClass } from "../views/task_views";
import { hostFor } from "../extensions/host";
import { iconElement } from "../extensions/icons";
import { openRecord } from "./open_reference";

// The route of a tag's summary screen. Tag names may contain "/".
export function tagRoute(name: string) {
  return `tag/${encodeURIComponent(name)}`;
}

// Everything carrying one tag. Tasks and pages come from the store; events
// are not synced, so they come from the server.
export function TagSummary(props: { store: Store; nav: Nav; name: string }) {
  const store = useStore(props.store);
  const tasks = createMemo(() => [...store().tasks.values()].filter((t) => (t.tags || []).includes(props.name))
    .sort((a, b) => Number(a.status === "done") - Number(b.status === "done")));
  const pages = createMemo(() => store().pageList.filter((p) => (p.tags || []).includes(props.name)));
  const [events, { refetch }] = createResource(() => props.store.api.taggedEvents(props.name).catch(() => [] as CalendarEvent[]));
  // Records are read as their extension, so a sealed collection is searched on this device.
  const [records] = createResource(() => [props.name, store().extensionRecordsVersion] as const,
    ([name]) => hostFor(props.store)?.tagged(name) ?? []);
  const recordCount = () => (records() ?? []).reduce((n, g) => n + g.records.length, 0);
  const total = () => tasks().length + pages().length + (events()?.length || 0) + recordCount();

  // A tag only exists on the server once something carries it, so a fresh name has no swatches yet.
  const [tag, { refetch: refetchTag }] = createResource(() => props.store.api.tagUses().then((all) => all.find((t) => t.name === props.name)));
  // Reading an errored resource throws.
  const found = () => (tag.error ? undefined : tag());
  const unreachable = () => store().offline || (tag.error instanceof ApiError && tag.error.unreachable);
  const recolor = (t: TagUse, color: string) => attempt(async () => {
    const next = await props.store.api.updateTag(t.id, { color });
    props.store.setTagColor(next.name, next.color);
  });
  // Tasks and pages carry the new name after a sync, so the store refreshes
  // before the screen moves to the renamed tag.
  async function rename(t: TagUse, input: HTMLInputElement) {
    const name = input.value.trim();
    if (!name || name === t.name) {
      input.value = t.name;
      return;
    }
    const ok = await attempt(async () => {
      const next = await props.store.api.updateTag(t.id, { name });
      props.store.setTagColor(t.name, null);
      props.store.setTagColor(next.name, next.color);
      await props.store.refresh();
      props.nav.replace(tagRoute(next.name));
    });
    if (!ok) input.value = t.name;
  }
  // The server cannot bring a deleted tag back (it also takes the "#" out of
  // titles and bodies), so the delete is sent only once its Undo window ends.
  // Closing the app before then leaves the tag in place.
  async function remove(t: TagUse) {
    if (!(await confirmTagDelete(t))) return;
    const store = props.store;
    const generation = store.generation;
    let undone = false;
    const settled = undoWindow();
    deleteNote(`Deleted #${t.name}`, { undo: () => { undone = true; }, settled });
    props.nav.go("today");
    await settled;
    if (undone || store.stale(generation)) return;
    await attempt(async () => {
      await store.api.deleteTag(t.id);
      store.setTagColor(t.name, null);
      await store.refresh();
    });
  }

  const openEvent = (event: CalendarEvent) => eventEditor(props.store, { event }).then((changed) => { if (changed) refetch(); });

  return (
    <>
      <header>
        {/* The chip's ::before adds the "#". */}
        <h1><span class={tagChipClass(store().tagColors[props.name])} data-tag-menu={props.name}>{props.name}</span></h1>
        <Show when={found()}>{(t) => (
          <div class="actions">
            <ColorSwatches colors={TAG_COLORS} value={store().tagColors[props.name] || "gray"} label={`Colour of #${props.name}`} onChange={(c) => recolor(t(), c)} />
          </div>
        )}</Show>
      </header>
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
          <input type="text" maxlength={40} aria-label="Name" value={t().name} onChange={(e) => rename(t(), e.currentTarget)} />
          <Button size="sm" variant="danger-quiet" onClick={() => remove(t())}>Delete tag</Button>
        </div>
      )}</Show>
      <Show when={total() === 0 && !events.loading && !records.loading}><div class="empty">Nothing is tagged #{props.name}</div></Show>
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
            <RecordRow href={`#/page/${p.id}`} icon={FileText} glyph={p.icon || undefined} title={p.title} when={fmtRelative(p.updated_at)} {...draggable({ type: "page", page_id: p.id }, p.title)} />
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

export function tagScreen(store: Store, nav: Nav, name: string): Screen {
  return mountScreen(() => <TagSummary store={store} nav={nav} name={name} />);
}

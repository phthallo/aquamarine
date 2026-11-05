import { createMemo, createResource, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { CalendarEvent, TagUse } from "../types";
import { attempt } from "../notify";
import { ColorSwatches } from "./shared_fields";
import { TAG_COLORS } from "./settings/tags";
import { TaskRow } from "./tasks";
import { eventEditor } from "./calendar";
import { draggable } from "../dnd";
import { fmtFullDate, fmtRelative, fmtTime, parseTime } from "../format";
import { tagChipClass } from "../views/task_views";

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
  const total = () => tasks().length + pages().length + (events()?.length || 0);

  // A tag only exists on the server once something carries it, so a fresh name has no swatches yet.
  const [tag] = createResource(() => props.store.api.tagUses().then((all) => all.find((t) => t.name === props.name)).catch(() => undefined));
  const recolor = (t: TagUse, color: string) => attempt(async () => {
    const next = await props.store.api.updateTag(t.id, { color });
    props.store.setTagColor(next.name, next.color);
  });

  const openEvent = (event: CalendarEvent) => eventEditor(props.store, { event }).then((changed) => { if (changed) refetch(); });

  return (
    <>
      <header>
        <h1><span class={tagChipClass(store().tagColors[props.name])} data-tag-menu={props.name}>#{props.name}</span></h1>
        <Show when={tag()}>{(t) => (
          <div class="actions">
            <ColorSwatches colors={TAG_COLORS} value={store().tagColors[props.name] || "gray"} label={`Colour of #${props.name}`} onChange={(c) => recolor(t(), c)} />
          </div>
        )}</Show>
      </header>
      <Show when={total() === 0 && !events.loading}><div class="empty">Nothing is tagged #{props.name}</div></Show>
      <Show when={tasks().length}>
        <section class="section">
          <h2>Tasks <span class="count">{tasks().length}</span></h2>
          <For each={tasks()}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
        </section>
      </Show>
      <Show when={pages().length}>
        <section class="section">
          <h2>Pages <span class="count">{pages().length}</span></h2>
          <For each={pages()}>{(p) => (
            <a class="page-row" href={`#/page/${p.id}`} {...draggable({ type: "page", page_id: p.id }, p.title)}>
              <span class="icon">{p.icon || "▭"}</span>
              <span class="title">{p.title}</span>
              <span class="when">{fmtRelative(p.updated_at)}</span>
            </a>
          )}</For>
        </section>
      </Show>
      <Show when={events()?.length}>
        <section class="section">
          <h2>Events <span class="count">{events()!.length}</span></h2>
          <For each={events()}>{(e) => (
            <button type="button" class="page-row" onClick={() => openEvent(e)}>
              <span class="icon">◷</span>
              <span class="title">{e.title}</span>
              <span class="when">{fmtFullDate(parseTime(e.starts_at)!)}{e.all_day ? "" : ` ${fmtTime(e.starts_at, store().timeFormat)}`}</span>
            </button>
          )}</For>
        </section>
      </Show>
    </>
  );
}

export function tagScreen(store: Store, nav: Nav, name: string): Screen {
  return mountScreen(() => <TagSummary store={store} nav={nav} name={name} />);
}

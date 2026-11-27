import { createMemo, createResource, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { CalendarEvent, TagUse } from "../types";
import { attempt } from "../notify";
import { Button } from "~/ui/button";
import { ColorSwatches } from "./shared_fields";
import { TAG_COLORS, confirmTagDelete } from "./settings/tags";
import { TaskRow } from "./tasks";
import { eventEditor } from "./calendar";
import { draggable } from "../dnd";
import { fmtFullDate, fmtRelative, fmtTime, parseTime } from "../format";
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
  const [tag] = createResource(() => props.store.api.tagUses().then((all) => all.find((t) => t.name === props.name)).catch(() => undefined));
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
  async function remove(t: TagUse) {
    if (!(await confirmTagDelete(t))) return;
    await attempt(async () => {
      await props.store.api.deleteTag(t.id);
      props.store.setTagColor(t.name, null);
      await props.store.refresh();
      props.nav.go("today");
    });
  }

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
      <Show when={tag()} fallback={<Show when={!tag.loading}><p class="hint">{store().offline ? "Renaming and colouring a tag need the server." : "Save something with this tag to rename or colour it."}</p></Show>}>{(t) => (
        <div class="row tag-edit">
          <input type="text" maxlength={40} aria-label="Name" value={t().name} onChange={(e) => rename(t(), e.currentTarget)} />
          <span class="hint">{t().uses} {t().uses === 1 ? "use" : "uses"}</span>
          <Button size="sm" variant="destructive" onClick={() => remove(t())}>Delete tag</Button>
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
      <For each={records() ?? []}>{(group) => (
        <section class="section">
          <h2>{group.entry.extensionName} <span class="count">{group.records.length}</span></h2>
          <For each={group.records}>{(r) => (
            <button type="button" class="page-row" onClick={() => openRecord(props.store, props.nav, group.entry.extensionId, r.id, group.entry.prefix)}>
              <span class="icon">{iconElement(group.entry.icon, 14) ?? group.entry.prefix}</span>
              <span class="title">{r.title}</span>
            </button>
          )}</For>
        </section>
      )}</For>
    </>
  );
}

export function tagScreen(store: Store, nav: Nav, name: string): Screen {
  return mountScreen(() => <TagSummary store={store} nav={nav} name={name} />);
}

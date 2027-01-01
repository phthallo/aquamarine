import { createMemo, createResource, createSignal, Show } from "solid-js";
import { ApiError } from "../../api";
import { hostFor } from "../../extensions/hosts";
import { dayLabel, fmtTime, isoDate, noteTitle } from "../../format";
import { errorText } from "../../notify";
import { isNote } from "../../page_kind";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { isClosed } from "../../task_status";
import type { CalendarEvent, Page, Task, ToolProperty } from "../../types";
import { allRecords } from "../../views/generic/sources";
import { dayOf } from "../../zone";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { SearchList, type SearchOption } from "~/ui/search-list";

const CORE = ["note", "task", "event", "project", "routine"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FILLED = /\{\{\s*step\s+\d+\s*\}\}/;
// The events listed are those of the month before today and of the next year,
// read a month at a time: the server answers 31 days at most.
const DAYS = 31;
const MONTHS = Array.from({ length: 13 }, (_, i) => i - 1);

// The notes an argument takes (`x-pages` in step_records.rs).
const PAGES: Record<string, (p: Page) => boolean> = {
  note: isNote, canvas: (p) => p.kind === "canvas", parent: (p) => p.kind !== "canvas", any: () => true, archived: () => true
};

// The kind of record an argument names, as `x-ref` names it, or undefined
// where that isn't one kind.
export function recordKind(prop: ToolProperty) {
  const kind = prop["x-ref"] ?? (prop["x-input"] === "note" ? "note" : undefined);
  return kind && (CORE.includes(kind) || kind.includes("/")) ? kind : undefined;
}

// `more` tells it from another with the same name and hint. Only then is it
// asked for, as a date for each of thousands of notes takes seconds.
type Item = SearchOption & { more?: () => string | undefined };

const option = ({ more: _, ...o }: Item): SearchOption => o;
function told(items: Item[]): SearchOption[] {
  const key = (o: Item) => `${o.label}\n${o.hint ?? ""}`;
  const seen = new Map<string, number>();
  for (const o of items) seen.set(key(o), (seen.get(key(o)) ?? 0) + 1);
  return items.map((o) => (seen.get(key(o))! > 1 && o.more ? { ...option(o), hint: [o.hint, o.more()].filter(Boolean).join(", ") } : option(o)));
}

// An argument that names a record: a list of those records by name. `step`:
// the step it is in, from 1, whose earlier steps' answers it can take.
export function RecordField(props: {
  store: Store; id: string; kind: string; prop: ToolProperty; label: string; required: boolean; value: string; step: number;
  error: string | undefined; describedBy: string | undefined; onChange: (value: string) => void;
}) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const at = (iso: string | null | undefined) => (iso ? `${dayLabel(dayOf(new Date(iso), store().timezone))} ${fmtTime(iso, store().timeFormat, store().timezone)}` : undefined);

  const [extension = "", collection = ""] = props.kind.split("/");
  const entry = () => (store(), hostFor(props.store))?.collections().find((c) => c.extensionId === extension && c.collection === collection);
  const nameOf = (data: Record<string, unknown> | undefined) => {
    const key = entry()?.title;
    const name = (key && data?.[key]) || data?.name || data?.title;
    return typeof name === "string" && name.trim() ? name : "Untitled";
  };
  const ofPage = (p: Page): Item => ({
    value: p.id, label: noteTitle(p), text: `${noteTitle(p)} ${p.title ?? ""}`, more: () => at(p.updated_at),
    ...(p.parent_id && store().pages.get(p.parent_id) && { hint: noteTitle(store().pages.get(p.parent_id)) })
  });
  const ofTask = (t: Task): Item => {
    const hint = isClosed(t) ? "Done" : t.project_id && store().projects.get(t.project_id)?.name;
    return { value: t.id, label: t.title, more: () => (t.due_on ? dayLabel(t.due_on) : at(t.created_at)), ...(hint && { hint }) };
  };
  const ofEvent = (e: CalendarEvent): Item => ({ value: e.id, label: e.title, hint: dayLabel(dayOf(new Date(e.starts_at), store().timezone)), more: () => fmtTime(e.starts_at, store().timeFormat, store().timezone) });

  // Read when the list opens; the rest is on this device.
  const [read] = createResource(open, async (): Promise<{ items: Item[]; failed?: string }> => {
    try {
      if (props.kind === "event") {
        const day = (by: number) => { const d = new Date(); d.setDate(d.getDate() + by); return isoDate(d); };
        const read = await Promise.all(MONTHS.map((m) => props.store.api.calendar(day(m * DAYS), day((m + 1) * DAYS - 1))));
        const [past = [], ...next] = read.map((c) => c.days);
        const events = [...next.flat(), ...past.reverse()].flatMap((d) => d.events);
        // A repeating event once, at its next day.
        const ids = new Set<string>();
        return { items: events.filter((e) => !e.locked && !ids.has(e.id) && ids.add(e.id)).map(ofEvent) };
      }
      if (!collection) return { items: [] };
      const rows = await allRecords(props.store, extension, collection);
      return { items: rows.map((r) => ({ value: r.id, label: nameOf(r.data), more: () => at(r.created_at) })) };
    } catch (e) {
      return { items: props.kind === "event" ? props.store.cachedEvents().map(ofEvent) : [], failed: errorText(e) };
    }
  });
  const items = (): Item[] => {
    const s = store();
    switch (props.kind) {
      case "note": {
        const which = props.prop["x-pages"] ?? "note";
        const pages = which === "archived" ? s.archivedPages : [...s.pages.values()].filter((p) => !p.archived_at).sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
        return pages.filter((p) => !p.locked && PAGES[which]?.(p)).map(ofPage);
      }
      case "task": return ([...s.tasks.values()] as Task[]).sort((a, b) => Number(isClosed(a)) - Number(isClosed(b))).map(ofTask);
      case "project": return s.projectList.map((p) => ({ value: p.id, label: p.name, more: () => at(p.updated_at) }));
      case "routine": return s.routineList.map((r) => ({ value: r.id, label: r.name }));
      default: return read.latest?.items ?? [];
    }
  };
  const answerOf = (step: number) => ({ value: `{{step ${step}}}`, label: `Step ${step}'s answer` });
  // The chosen one first, as the list shows only so many.
  const options = createMemo((): SearchOption[] => {
    if (!open()) return [];
    const all = told(items()).map((o) => ({ ...o, value: store().serverId(o.value) }));
    return [
      ...(props.required ? [] : [{ value: "", label: "None" }]),
      ...all.filter((o) => o.value === id()), ...all.filter((o) => o.value !== id()),
      ...Array.from({ length: Math.max(0, props.step - 2) }, (_, i) => answerOf(i + 1))
    ];
  });

  // The record's id, without the kind that a full reference has before it.
  const id = () => props.value.trim().replace(/^[^/]*\/(?:(?:note|task|event|project|routine)-)?/, "");
  const filled = () => FILLED.test(props.value);
  const here = createMemo(() => {
    const s = store(), of = id();
    if (!of) return undefined;
    const page = props.kind === "note" && s.pages.get(of);
    return page ? noteTitle(page) : props.kind === "task" ? s.knownTask(of)?.title : props.kind === "project" ? s.projects.get(of)?.name
      : props.kind === "routine" ? s.routines.get(of)?.name : props.kind === "event" ? s.eventNow(of)?.title : undefined;
  });
  // The name of a record this device doesn't hold, null for one that is gone.
  const [away] = createResource(() => (!here() && !filled() && UUID.test(id()) && (!collection || entry()) ? id() : false), async (of): Promise<string | null | undefined> => {
    try {
      if (props.kind === "task") return (await props.store.api.task(of)).title;
      if (props.kind === "event") return (await props.store.api.event(of)).title;
      if (!collection) return null;
      const record = await hostFor(props.store)!.record(extension, collection, of);
      return record && nameOf(record.data);
    } catch (e) {
      return e instanceof ApiError && e.status === 404 ? null : undefined;
    }
  });
  const gone = () => !!id() && !here() && !filled() && (!UUID.test(id()) || (!away.loading && away() === null));
  const error = () => props.error ?? (gone() ? "Not found" : undefined);
  const shown = () => {
    if (!id()) return props.required ? "Choose" : "None";
    const step = /^\{\{\s*step\s+(\d+)\s*\}\}$/.exec(props.value.trim())?.[1];
    return step ? answerOf(Number(step)).label : here() ?? (away.loading ? "Loading" : away() ?? props.value);
  };
  const described = () => [error() && `${props.id}-error`, props.describedBy].filter(Boolean).join(" ") || undefined;
  return (
    // The records of an extension that isn't on can't be listed here.
    <Show when={!collection || entry()} fallback={
      <input type="text" id={props.id} aria-describedby={props.describedBy} required={props.required} placeholder={props.required ? undefined : "Optional"} value={props.value} onInput={(e) => props.onChange(e.currentTarget.value)} />
    }>
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-start" overlap>
        <PopoverTrigger as="button" type="button" id={props.id} class="tz-trigger" aria-label={`${props.label}: ${shown()}`} aria-invalid={error() ? "true" : undefined} aria-describedby={described()}>
          <span class="name">{shown()}</span>
        </PopoverTrigger>
        {/* What is typed in the search is not an edit of the form. */}
        <PopoverContent class="tz-picker" trapFocus aria-label={props.label} onInput={(e: Event) => e.stopPropagation()} onChange={(e: Event) => e.stopPropagation()}>
          <SearchList open={open()} label={props.label} placeholder="Search" empty={read.loading ? "Loading" : read.latest?.failed ?? "Nothing matches"} options={options()} value={filled() ? props.value : id()} limit={100}
            last={props.step > 1 ? answerOf(props.step - 1) : undefined} onChoose={(value) => { setOpen(false); props.onChange(value); }} />
        </PopoverContent>
      </Popover>
      <Show when={error()}><p class="form-error" role="alert" id={`${props.id}-error`}>{error()}</p></Show>
    </Show>
  );
}

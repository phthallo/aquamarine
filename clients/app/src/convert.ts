import type { Store } from "./store";
import type { CalendarEvent, Page, Task } from "./types";
import { occurrenceDate, parseRule, seriesEnd, seriesStart, shiftDay, withRule } from "./recurrence";
import { ruleToTaskRepeat, taskRepeatToRule } from "./repeat";
import { wasmLoaded, wasmReady } from "./wasm";
import { dayOf, instant, validTimezone, wallClock } from "./zone";
import { derivedFields, setProperties, withoutFrontmatter } from "./markdown";
import { referenceMarkdown, referencesIn } from "./references";
import { noteLinkMarkdown } from "./note_links";
import { ApiError } from "./api";
import { ORIGINAL_GONE } from "./store/shared";
import { attempt, deleteMade, EditedSince, eventEditedSince, madeTask, notice, Refused, sameValue, undoNote } from "./notify";
import { checkboxLine } from "./quick_parse";
import { isClosed } from "./task_status";

// Turning a task, event or note into one of the other two kinds, or copying
// it as one. The new record is made through the same create calls as by
// hand, on this device, because the server can't read sealed notes and
// events (docs/behaviour/records/convert.md).

export type RecordKind = "task" | "event" | "note";

// What is converted, as this device has it. `occurrence` on an event means
// that one occurrence of a repeating event rather than all of them;
// `changed` are the events that replace single occurrences of it, which the
// server deletes with it.
export type Original =
  | { kind: "task"; task: Task; subtasks: Task[] }
  | { kind: "event"; event: CalendarEvent; occurrence?: boolean; changed?: CalendarEvent[] }
  | { kind: "note"; page: Page; body: string };

export type Made =
  | { kind: "task"; attrs: Partial<Task> }
  | { kind: "event"; attrs: Partial<CalendarEvent> }
  | { kind: "note"; title: string; body: string };

export interface Converted {
  made: Made;
  // What didn't carry over, for the toast.
  dropped: string[];
  // What changes the text itself, asked before anything is written.
  warn: string[];
}

export interface ConvertContext {
  now: Date;
  // The workspace's zone: new events are on its clock.
  zone: string;
  // A record ref's name, when this device knows it.
  label?: (ref: string) => string | undefined;
  pageTitle?: (id: string) => string | undefined;
}

// The server's limits (routes/tasks.rs, routes/calendar.rs).
const TITLE_LIMIT = 300;
const REF_LIMIT = 20;
// Task notes and event descriptions have no limit of their own; this keeps
// the request under the server's 2 MB JSON body limit at 4 bytes a character.
export const TEXT_LIMIT = 500_000;

type Notes = Omit<Converted, "made">;

export function convert(from: Original, to: RecordKind, ctx: ConvertContext): Converted {
  const out: Notes = { dropped: [], warn: [] };
  if (from.kind === "event" && to === "event") return { made: { kind: "event", attrs: editableCopy(from, ctx, out) }, ...out };
  if (from.kind === "task" && from.task.other_times?.length) out.dropped.push(to === "event" ? "Only the next time was kept" : "The times weren't kept");
  const fields = read(from, to, ctx, out);
  const made: Made = to === "task" ? { kind: "task", attrs: toTask(fields, out) }
    : to === "event" ? { kind: "event", attrs: toEvent(fields, ctx, out) }
      : { kind: "note", ...toNote(fields, ctx, out) };
  return { made, ...out };
}

// The parts every kind shares.
interface Fields {
  from: RecordKind;
  title: string;
  text: string;
  tags: string[];
  refs: string[];
  location: string | null;
  category: string | null;
  // A start with its length in minutes, or else a day.
  start: Date | null;
  minutes: number | null;
  day: string | null;
  repeat: { task: string | null; rule: string | null; fromCompletion: boolean } | null;
  meetingUrl: string | null;
  // Minutes before the start, as an event keeps it.
  reminder?: string | null;
  // A task's linked note.
  pageId: string | null;
}

function read(from: Original, to: RecordKind, ctx: ConvertContext, out: Notes): Fields {
  if (from.kind === "task") {
    const t = from.task;
    const checklist = from.subtasks.map((s) => checkboxLine(s.title, isClosed(s))).join("\n");
    const start = t.scheduled_at ? new Date(t.scheduled_at) : null;
    // An all-day event sends none.
    if (t.reminder_minutes != null && (!t.scheduled_at || to === "note")) out.dropped.push("The reminder wasn't kept");
    if (t.blocked_by?.length) out.dropped.push("What it was blocked by wasn't kept");
    if (t.snoozed_until && Date.parse(t.snoozed_until) > Date.now()) out.dropped.push("The snooze wasn't kept");
    return {
      from: "task", title: t.title, text: joined([t.notes, checklist]), tags: t.tags || [], refs: t.record_refs || [],
      location: t.location || null, category: t.category || null,
      start, minutes: t.duration_minutes ?? null, day: t.due_on || (start ? dayOf(start, ctx.zone) : null),
      repeat: t.recurrence ? { task: t.recurrence, rule: taskRepeatToRule(t.recurrence), fromCompletion: !!t.repeat_from_completion } : null,
      meetingUrl: null, reminder: t.scheduled_at && t.reminder_minutes != null ? String(t.reminder_minutes) : null, pageId: t.page_id || null
    };
  }
  if (from.kind === "event") {
    const e = from.event;
    const all = !from.occurrence;
    const start = new Date(all ? seriesStart(e) : e.starts_at);
    const end = new Date(all ? seriesEnd(e) : e.ends_at);
    const zone = validTimezone(e.timezone) || ctx.zone;
    const day = dayOf(start, zone);
    const rule = all && parseRule(e.recurrence) ? e.recurrence! : null;
    if (e.all_day && dayOf(new Date(end.getTime() - 1), zone) > day) out.dropped.push("Only the first day was kept");
    return {
      from: "event", title: e.title, text: e.description || "", tags: e.tags || [], refs: e.record_refs || [],
      location: e.location || null, category: null,
      start: e.all_day ? null : start, minutes: Math.round((end.getTime() - start.getTime()) / 60000), day,
      repeat: rule ? { task: ruleToTaskRepeat(rule, day), rule, fromCompletion: false } : null,
      meetingUrl: e.meeting_url || null, reminder: e.reminder ?? null, pageId: null
    };
  }
  const derived = derivedFields(from.body);
  const date = derived.date && /^\d{4}-\d{2}-\d{2}$/.test(derived.date) ? derived.date : null;
  if (derived.date && !date) out.dropped.push(`The date “${derived.date}” wasn't read`);
  return {
    from: "note", title: from.page.title, text: withoutFrontmatter(from.body).trim(), tags: derived.tags, refs: referencesIn(from.body),
    location: null, category: derived.category,
    start: null, minutes: null, day: date, repeat: null, meetingUrl: null, pageId: null
  };
}

function toTask(f: Fields, out: Notes): Partial<Task> {
  const attrs: Partial<Task> = {
    title: title(f.title, out), notes: text(joined([f.text, f.meetingUrl]), out),
    tags: f.tags, record_refs: refs(f.refs, out), location: f.location, category: f.category
  };
  if (f.start) {
    attrs.scheduled_at = f.start.toISOString();
    if (f.reminder && f.reminder !== "off") attrs.reminder_minutes = Number(f.reminder);
    if (f.minutes != null && f.minutes >= 1 && f.minutes <= 1440) attrs.duration_minutes = f.minutes;
    else if (f.minutes) out.dropped.push("The length wasn't kept: tasks last at most a day");
  } else if (f.day) attrs.due_on = f.day;
  if (f.repeat?.task) attrs.recurrence = f.repeat.task;
  else if (f.repeat) out.dropped.push("Repeat wasn't carried over");
  return attrs;
}

function toEvent(f: Fields, ctx: ConvertContext, out: Notes): Partial<CalendarEvent> {
  const zone = ctx.zone;
  const attrs: Partial<CalendarEvent> = {
    title: title(f.title, out), description: text(f.text, out) || null, tags: f.tags,
    record_refs: refs(f.pageId ? [...new Set([...f.refs, `aquamarine/note-${f.pageId}`])] : f.refs, out),
    location: f.location, meeting_url: f.meetingUrl, timezone: zone,
    ...(f.reminder && { reminder: f.reminder })
  };
  if (f.start) {
    const minutes = f.minutes && f.minutes > 0 ? f.minutes : 60;
    Object.assign(attrs, { all_day: false, starts_at: f.start.toISOString(), ends_at: new Date(f.start.getTime() + minutes * 60000).toISOString() });
  } else if (f.day || f.from === "note") {
    const day = f.day || dayOf(ctx.now, zone);
    Object.assign(attrs, { all_day: true, starts_at: instant(day, 0, 0, zone).toISOString(), ends_at: instant(shiftDay(day, 1), 0, 0, zone).toISOString() });
  } else {
    // No date: the next full hour today.
    const now = wallClock(ctx.now, zone);
    const start = instant(dayOf(ctx.now, zone), now.hour + 1, 0, zone);
    const minutes = f.minutes && f.minutes > 0 ? f.minutes : 60;
    Object.assign(attrs, { all_day: false, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + minutes * 60000).toISOString() });
  }
  if (!f.repeat) return attrs;
  if (f.repeat.fromCompletion) out.dropped.push("Repeat now counts from the date");
  return withRule(attrs, parseRule(f.repeat.rule));
}

function toNote(f: Fields, ctx: ConvertContext, out: Notes): { title: string; body: string } {
  if (f.repeat) out.dropped.push("Repeat wasn't carried over");
  const links = f.refs.map((ref) => {
    const at = ref.indexOf("/");
    return `- ${referenceMarkdown("", ctx.label?.(ref) || ref, ref.slice(0, at), ref.slice(at + 1))}`;
  }).join("\n");
  const page = f.pageId ? ctx.pageTitle?.(f.pageId) : undefined;
  const body = joined([f.text, f.meetingUrl, links, page ? noteLinkMarkdown(page) : null]);
  return {
    title: f.title.trim() || "Untitled",
    body: setProperties(body ? `${body}\n` : "", { tags: f.tags, date: f.day, location: f.location, category: f.category })
  };
}

function title(raw: string | null | undefined, out: Notes) {
  const t = raw?.trim() || "Untitled";
  if (t.length <= TITLE_LIMIT) return t;
  out.dropped.push(`Title cut to ${TITLE_LIMIT} characters`);
  return t.slice(0, TITLE_LIMIT);
}

function text(t: string, out: Notes) {
  if (t.length <= TEXT_LIMIT) return t;
  out.warn.push(`The text is cut to its first ${TEXT_LIMIT.toLocaleString("en")} characters.`);
  return t.slice(0, TEXT_LIMIT);
}

function refs(list: string[], out: Notes) {
  if (list.length <= REF_LIMIT) return list;
  out.dropped.push(`Only the first ${REF_LIMIT} links were kept`);
  return list.slice(0, REF_LIMIT);
}

const joined = (parts: (string | null | undefined)[]) => parts.map((p) => p?.trim()).filter(Boolean).join("\n\n");

// An event this device can't change (a connected calendar's, a feed's, an
// extension's or a task's) as one made here: the same times, text and
// repeat, without the source, extension, task or feed it belonged to.
function editableCopy(from: Extract<Original, { kind: "event" }>, ctx: ConvertContext, out: Notes): Partial<CalendarEvent> {
  const e = from.event;
  const all = !from.occurrence;
  const rule = all ? parseRule(e.recurrence) : null;
  if (all && e.recurrence && !rule) out.dropped.push("Repeat wasn't carried over");
  return {
    title: title(e.title, out),
    starts_at: new Date(all ? seriesStart(e) : e.starts_at).toISOString(),
    ends_at: new Date(all ? seriesEnd(e) : e.ends_at).toISOString(),
    all_day: !!e.all_day,
    timezone: validTimezone(e.timezone) || ctx.zone,
    location: e.location || null,
    meeting_url: e.meeting_url || null,
    description: text(e.description || "", out) || null,
    tags: e.tags || [],
    ...(e.reminder && { reminder: e.reminder }),
    record_refs: refs(e.record_refs || [], out),
    recurrence: rule ? e.recurrence! : null,
    ...(rule && e.excluded_dates?.length ? { excluded_dates: e.excluded_dates } : {})
  };
}

// The fields an event is made again with, as Undo of a delete does.
export function eventCopy(e: CalendarEvent): Partial<CalendarEvent> {
  const { title, timezone, all_day, location, meeting_url, description, record_refs, tags, recurrence, excluded_dates, series_id, original_date, done_start, reminder } = e;
  return {
    title, starts_at: seriesStart(e), ends_at: seriesEnd(e),
    ...(timezone !== undefined && { timezone }), ...(all_day !== undefined && { all_day }), ...(location !== undefined && { location }),
    ...(meeting_url !== undefined && { meeting_url }), ...(description !== undefined && { description }), ...(record_refs !== undefined && { record_refs }),
    ...(tags !== undefined && { tags }), ...(recurrence !== undefined && { recurrence }), ...(excluded_dates !== undefined && { excluded_dates }),
    ...(series_id !== undefined && { series_id }), ...(original_date !== undefined && { original_date }), ...(done_start && { done_start }), ...(reminder != null && { reminder })
  };
}

// Whether an event can be removed and made again from this device: not a
// connected calendar's, an extension's or a task's, and readable here.
export function convertible(store: Store, e: CalendarEvent) {
  return !e.locked && !e.extension_id && !e.task_id && !store.plainEvent(e);
}

export type ConvertMode = "convert" | "copy";

export const TASKS_PLAIN = "Tasks aren't end-to-end encrypted.";

// Makes the new record from `from` and, for a convert, removes the original
// once the new one is made: a task's delete is held until the toast goes, an
// event is deleted and made again on Undo, a note is archived. One Undo
// removes the new record and brings back the original. The new record opens
// in place. Resolves false when nothing was written.
export async function convertRecord(store: Store, from: Original, to: RecordKind, mode: ConvertMode): Promise<boolean> {
  const [{ confirm }, { choose }] = await Promise.all([import("./screens/confirm"), import("./screens/choose")]);
  if (!wasmLoaded()) await wasmReady;
  let original = from;
  if (from.kind === "event" && mode === "convert" && parseRule(from.event.recurrence)) {
    const scope = await choose(`Convert “${from.event.title || "event"}” to ${to === "task" ? "a task" : "a note"}`, [["one", "This event"], ["all", "All events"]] as const, { action: "Convert" });
    if (!scope) return false;
    original = { ...from, occurrence: scope === "one" };
  }
  const zone = validTimezone(store.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { made, dropped, warn } = convert(original, to, {
    now: new Date(), zone,
    label: (ref) => labelOf(store, ref),
    pageTitle: (id) => store.pages.get(id)?.title || undefined
  });

  const asks = [...warn];
  // Unknown counts as encrypted: the warning is cheaper than plain text sent unasked.
  if (to === "task" && from.kind !== "task" && (await store.api.sealing?.encrypts(from.kind === "note" ? "pages" : "calendar_events").catch(() => true))) {
    asks.unshift(TASKS_PLAIN);
  }
  if (from.kind === "note" && mode === "convert") {
    const n = store.backlinksOf(from.page).length;
    if (n) asks.push(`${n} ${n === 1 ? "note links" : "notes link"} to it and will lose the link.`);
  }
  let takedown = false;
  if (from.kind === "note" && mode === "convert" && from.page.publication?.live) {
    const { confirmArchive } = await import("./screens/takedown");
    const ok = await confirmArchive(store, from.page);
    if (!ok) return false;
    takedown = ok.confirmTakedown;
  }
  const verb = mode === "convert" ? "Convert" : "Copy";
  if (asks.length && !(await confirm(`${mode === "convert" ? "Convert to" : "Copy as"} ${to}?`, { body: asks.join(" "), action: `${verb} anyway` }))) return false;
  if (to !== "task") {
    const problem = await store.writeBlocked(to === "note" ? "pages" : "calendar_events");
    if (problem) { notice({ kind: "failed", text: problem }); return false; }
  }

  const { id, edited, undo: unmake } = await create(store, made, idsOf(from));
  let removed: Removed = { undo: () => [], redo: () => {} };
  if (mode === "convert") {
    try {
      // A held task delete starts its Undo window, which the toast must
      // take in the same turn, so it is held after the last await.
      if (original.kind !== "task") removed = await remove(store, original, takedown);
      else {
        const held = store.holdDelete("task", original.task.id);
        removed = { ...removed, undo: () => { held.undo(); return []; }, until: held.settled };
      }
    } catch (e) {
      await attempt(unmake);
      notice({ kind: "failed", text: (e as Error)?.message || "That didn't work. Try again." });
      return false;
    }
  }
  const text = [`${mode === "convert" ? "Converted to" : "Copied as"} ${to}`, ...dropped].join(". ");
  // The original first: a reload in between then leaves both records, never
  // neither. When the server refuses to delete the new task, the original
  // goes again. After any other failure the delete may still be queued, so
  // both stay. The new record's sheet or page goes with it.
  const opened = new AbortController();
  undoNote(text, async () => {
    if (edited()) throw new EditedSince("undo");
    const { generation } = store;
    const back = await removed.undo();
    try {
      if (made.kind === "task") await unmake(back, removed.after);
    } catch (e) {
      if ((e instanceof Refused || e instanceof ApiError) && !store.stale(generation)) await removed.redo();
      throw e;
    }
    opened.abort();
    if (made.kind === "note" && [`#/page/${id}`, `#/page/${store.serverId(id)}`].includes(window.location.hash)) window.location.hash = "#/pages";
    if (made.kind !== "task") {
      await unmake();
      await removed.after?.(id);
    }
  }, undefined, removed.until, ORIGINAL_GONE);
  await open(store, made, id, opened.signal);
  return true;
}

// `undo` answers the ids of the records it wrote. `after` runs once the
// delete of the new record waits to be sent, and hears its id.
interface Removed { undo: () => string[] | Promise<string[]>; redo: () => unknown; after?: (made: string) => unknown; until?: Promise<unknown> }

// The tasks and events whose text the new record takes over.
function idsOf(from: Original): string[] {
  if (from.kind === "note") return [];
  return from.kind === "event" ? [from.event.id] : [from.task.id, ...from.subtasks.map((s) => s.id)];
}

async function create(store: Store, made: Made, madeFrom: string[]): Promise<{ id: string; edited: () => boolean; undo: (unless?: string[], after?: (made: string) => unknown) => unknown }> {
  if (made.kind === "task") {
    const { id } = await store.createTask(made.attrs, madeFrom);
    const task = madeTask(store, id);
    return { id, edited: task.edited, undo: (unless, after) => deleteMade(store, [task], undefined, unless, () => after?.(store.serverId(id))) };
  }
  if (made.kind === "event") {
    const id = store.createEvent(made.attrs, undefined, madeFrom);
    return { id, edited: eventEditedSince(store, id), undo: () => store.deleteEvent(store.serverId(id)) };
  }
  const page = store.createPage(made.title, made.body);
  const edited = () => {
    const now = store.pages.get(store.serverId(page.id));
    // The body isn't on this device until the note is opened.
    return !!now && (!sameValue(store, "title", made.title, now.title) || (now.body != null && !sameValue(store, "body", made.body, now.body)));
  };
  return { id: page.id, edited, undo: () => store.discardPage(store.serverId(page.id)) };
}

// Removes an event or note the way its own Delete or Archive does.
async function remove(store: Store, from: Exclude<Original, { kind: "task" }>, takedown: boolean): Promise<Removed> {
  if (from.kind === "note") {
    const id = () => store.serverId(from.page.id);
    const redo = () => store.archivePage(id(), { confirmTakedown: takedown });
    await redo();
    // Its public page waits until the server has deleted the new record: it
    // must not go online for an Undo that is then refused. One that was
    // offline when the note was converted never does.
    return {
      undo: async () => { await store.restorePage(id(), { publish: false }); return [id()]; },
      redo,
      ...(takedown && { after: (made: string) => store.restorePage(id(), { publish: true, unless: [made, id()] }) })
    };
  }
  const event = from.event;
  if (from.occurrence) {
    const day = occurrenceDate(event, store.timezone);
    const id = () => store.serverId(event.id);
    const redo = () => store.skipDay(id(), day, true);
    redo();
    return { undo: () => { store.skipDay(id(), day, false); return [id()]; }, redo };
  }
  // Undo makes it again under a new id, as the event sheet's Delete does.
  store.deleteEvent(event.id);
  const changed = (from.changed ?? []).filter((e) => !e.locked && !!e.title);
  let made: string[] = [];
  return {
    undo: () => (made = remakeSeries(store, event, changed)),
    redo: () => { for (const id of [...made].reverse()) store.deleteEvent(store.serverId(id)); }
  };
}

// Makes a deleted event again, and with a repeating one the events that
// replaced single occurrences of it. Answers their ids.
export function remakeSeries(store: Store, event: CalendarEvent, changed: CalendarEvent[]) {
  const id = store.createEvent(eventCopy(event), undefined, [event.id]);
  return [id, ...changed.map((one) => store.createEvent({ ...eventCopy(one), series_id: id }, undefined, [one.id]))];
}

async function open(store: Store, made: Made, id: string, signal: AbortSignal) {
  if (made.kind === "note") {
    window.location.hash = `#/page/${id}`;
  } else if (made.kind === "task") {
    const { taskEditor } = await import("./screens/task_editor");
    if (!signal.aborted) void taskEditor(store, { id, signal });
  } else {
    const { eventEditor } = await import("./screens/calendar");
    if (!signal.aborted) void eventEditor(store, { event: { source: "aquamarine", ...made.attrs, id } as CalendarEvent, signal });
  }
}

const CORE_REF = /^aquamarine\/(note|task|event)-(.+)$/;

function labelOf(store: Store, ref: string): string | undefined {
  const m = CORE_REF.exec(ref);
  if (!m) return undefined;
  if (m[1] === "note") return store.pages.get(m[2])?.title || undefined;
  if (m[1] === "task") return store.tasks.get(m[2])?.title || undefined;
  return store.cachedEvents().find((e) => e.id === m[2])?.title || undefined;
}

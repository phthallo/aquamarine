import type { Store } from "../store";
import type { AiSuggestion } from "../types";
import { keysFor } from "../collection_keys";
import { holdWords, noteWords, storeWords } from "../note_words";
import { hostFor, type ReferenceEntry } from "../extensions/host";
import { coreRef } from "../link_search";
import { restoredFields } from "../task_restore";
import { isClosed } from "../task_status";
import { instant, toInput } from "../zone";
import { workspaceZone } from "../format";

// The records an accepted note suggestion made, read back and changed in
// the suggestion's own field names: title, due_on, scheduled_at, starts_at,
// ends_at, name. Dates and times are local, "YYYY-MM-DD" or
// "YYYY-MM-DDTHH:MM", as the server sends them.

export type MadeKind = "task" | "event" | "note" | "person";
export interface Made { type: MadeKind; id: string; extensionId?: string }
export type Fields = Record<string, string>;

const PEOPLE = "people";

export function peopleClaim(store: Store): ReferenceEntry | null {
  return hostFor(store)?.references().find((c) => c.extensionId === PEOPLE) ?? null;
}

// A time as "YYYY-MM-DDTHH:MM" on the workspace's clock, or blank.
export const localStamp = (iso: string | null | undefined) => (iso ? toInput(new Date(iso), workspaceZone()) : "");

// A "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM" value on the workspace's clock; a day alone
// is at `dayStart` ("HH:MM").
export function fromStamp(value: string, dayStart = "09:00") {
  const [day, time = dayStart] = value.split("T");
  const [hh, mm] = time.split(":").map(Number);
  return instant(day, hh || 0, mm || 0, workspaceZone());
}

// When an event with a day and no time starts: with the workday, or when its
// hour would be in the hours without AI, at their end.
export function eventStart(store: Store) {
  const work = store.pref("work_start"), from = store.pref("ai_off_start"), until = store.pref("ai_off_end");
  if (!from || !until || from === until) return work;
  const [start, off, on] = [work, from, until].map((at) => { const [h, m] = at.split(":").map(Number); return h * 60 + m; });
  const length = (on - off + 1440) % 1440;
  const inside = (start - off + 1440) % 1440 < length || (off - start + 1440) % 1440 < 60;
  return inside ? until : work;
}

// What `made` holds now, or null when this device does not have it.
export function currentFields(store: Store, made: Made): Fields | null {
  const id = store.serverId(made.id);
  if (made.type === "task") {
    const t = store.tasks.get(id);
    return t ? { title: t.title, due_on: t.due_on ?? "", scheduled_at: localStamp(t.scheduled_at) } : null;
  }
  if (made.type === "event") {
    const e = store.cachedEvents().find((x) => x.id === id);
    return e && !e.locked ? { title: e.title, starts_at: localStamp(e.starts_at), ends_at: localStamp(e.ends_at) } : null;
  }
  return null;
}

// The fields of `next` worth changing: those that differ from what was
// written, on a record whose field still holds what was written. A field
// the person changed by hand is left alone.
export function updateProposal(written: Fields, current: Fields, next: Fields): Fields | null {
  const patch: Fields = {};
  for (const [field, value] of Object.entries(next)) {
    if (!(field in written) || !value || current[field] !== written[field] || value === written[field]) continue;
    patch[field] = value;
  }
  return Object.keys(patch).length ? patch : null;
}

export async function updateMade(store: Store, made: Made, patch: Fields) {
  const id = store.serverId(made.id);
  if (made.type === "task") {
    await store.updateTask(id, {
      ...(patch.title ? { title: patch.title } : {}),
      ...(patch.due_on ? { due_on: patch.due_on } : {}),
      ...(patch.scheduled_at ? { scheduled_at: fromStamp(patch.scheduled_at).toISOString() } : {})
    });
  } else if (made.type === "event") {
    const e = store.cachedEvents().find((x) => x.id === id);
    if (!e) return;
    const attrs: { title?: string; starts_at?: string; ends_at?: string } = patch.title ? { title: patch.title } : {};
    if (patch.starts_at) {
      const start = fromStamp(patch.starts_at, eventStart(store));
      const length = new Date(e.ends_at).getTime() - new Date(e.starts_at).getTime();
      attrs.starts_at = start.toISOString();
      attrs.ends_at = new Date(start.getTime() + Math.max(length, 0)).toISOString();
    }
    store.updateEvent(id, attrs);
  }
}

// Links the extension records `refs` ("people/<id>") from an existing task
// or event, and returns those it did not link already, for undo.
export function addRefs(store: Store, record: RecordId, refs: string[]): string[] {
  const found = linkedFrom(store, record);
  if (!found) return [];
  const had = found.record_refs ?? [];
  const added = [...new Set(refs)].filter((r) => !had.includes(r));
  if (added.length) setRefs(store, record, [...had, ...added]);
  return added;
}

// Takes back links that addRefs made.
export function removeRefs(store: Store, record: RecordId, refs: string[]) {
  const had = linkedFrom(store, record)?.record_refs ?? [];
  if (had.some((r) => refs.includes(r))) setRefs(store, record, had.filter((r) => !refs.includes(r)));
}

type RecordId = { kind: "task" | "event"; id: string };

function linkedFrom(store: Store, record: RecordId): { record_refs?: string[] } | undefined {
  return record.kind === "task" ? store.tasks.get(record.id) : store.cachedEvents().find((e) => e.id === record.id);
}

function setRefs(store: Store, record: RecordId, record_refs: string[]) {
  if (record.kind === "task") void store.updateTask(record.id, { record_refs });
  else store.updateEvent(record.id, { record_refs });
}

// Makes the record without asking, for Add and Auto, linked to the note
// and to `refs`. Null when a field it needs is missing.
export async function makeRecord(store: Store, kind: AiSuggestion["kind"], f: Fields, pageId: string | null, refs: string[] = []): Promise<Made | null> {
  if (kind === "task" && f.title) {
    const task = await store.createTask({ title: f.title, page_id: pageId, due_on: f.due_on || null, scheduled_at: f.scheduled_at ? fromStamp(f.scheduled_at).toISOString() : null, ...(refs.length ? { record_refs: refs } : {}) });
    return { type: "task", id: task.id };
  }
  if (kind === "event" && f.title && f.starts_at) {
    const start = fromStamp(f.starts_at, eventStart(store));
    const end = f.ends_at ? fromStamp(f.ends_at, eventStart(store)) : new Date(start.getTime() + 3600000);
    const id = store.createEvent({ title: f.title, starts_at: start.toISOString(), ends_at: (end > start ? end : new Date(start.getTime() + 3600000)).toISOString(), record_refs: [...(pageId ? [coreRef("note", pageId)] : []), ...refs] });
    return { type: "event", id };
  }
  if (kind === "note" && f.title) return { type: "note", id: store.createPage(f.title, "").id };
  return null;
}

// Takes back a record made by Auto. A task that has subtasks stays, which the
// store says. Returns what makes a task or event again, as it was.
export async function removeMade(store: Store, made: Made): Promise<(() => Promise<Made>) | undefined> {
  const id = store.serverId(made.id);
  if (made.type === "task") {
    const task = store.tasks.get(id);
    let kept = false;
    const gone = await store.deleteTaskAlone(id, () => { kept = true; });
    return async () => (task && gone && !kept ? { type: "task", id: (await store.remakeTask(task)).id } : made);
  }
  if (made.type === "event") {
    const event = store.eventNow(id);
    store.deleteEvent(id);
    return async () => (event ? { type: "event", id: (await import("../convert")).remakeSeries(store, event, [])[0] } : made);
  }
  if (made.type === "note") await store.archivePage(id);
  else {
    const claim = peopleClaim(store);
    if (claim) await hostFor(store)!.deleteReference(claim, made.id);
  }
}

// Removes a task Auto made, as removeMade does, only while it is as Auto
// made it: on this device, open, without notes or subtasks, in no project,
// and with the title and dates of `written`. Returns what makes it again;
// null when the task was left alone.
export async function takeBack(store: Store, made: Made, written: Fields | null): Promise<(() => Promise<Made>) | null> {
  if (made.type !== "task" || !written) return null;
  const task = store.tasks.get(store.serverId(made.id));
  const now = currentFields(store, made);
  const untouched = !!task && !!now && !isClosed(task) && !task.completed_at && !task.notes?.trim() && !task.project_id && !task.parent_id
    &&!task.subtasks_total && !store.subtasks.get(task.id)?.length
    && Object.keys(now).every((k) => now[k] === (written[k] ?? ""));
  if (!untouched) return null;
  let kept = false;
  if (!(await store.deleteTaskAlone(task.id, () => { kept = true; }))) return null;
  return async () => (kept ? made : { type: "task", id: (await store.createTask({ ...restoredFields(task!), status: task!.status }, [task!.id])).id });
}

// A task or event made from a suggestion, kept so a later edit of its
// words can offer to update it. `written` is what the record held when it
// was made; `day` the day the words named, which a person may have changed
// on the card.
export interface Accepted { quote: string; made: Made; written: Fields; day?: string }

const ACCEPTED_KEY = "aquamarine.suggest-accepted";
type ByNote = Record<string, Accepted[]>;

export function loadAccepted(store: Store, pageId: string, account = store.accountId ?? ""): Accepted[] {
  const { stored, memory } = noteWords(ACCEPTED_KEY, account);
  const list = ({ ...stored, ...memory } as ByNote)[pageId];
  return Array.isArray(list) ? list : [];
}

const ACCEPTED_PER_NOTE = 50;

export function saveAccepted(store: Store, pageId: string, sealed: boolean, list: Accepted[], account = store.accountId ?? "") {
  const { stored, memory } = noteWords(ACCEPTED_KEY, account);
  const kept = { [pageId]: list.slice(-ACCEPTED_PER_NOTE) };
  // The caller's `sealed` may be from before the encryption.
  if (sealed || !keysFor(store).notesPlainIn(account)) return holdWords(ACCEPTED_KEY, account, { ...memory, ...kept });
  const all: ByNote = { ...stored, ...memory, ...kept };
  if (!list.length) delete all[pageId];
  holdWords(ACCEPTED_KEY, account, null);
  storeWords(ACCEPTED_KEY, account, all);
}

// Whether two quotes are the same sentence edited: at least half the
// words of the longer one are in both.
export function sameSentence(a: string, b: string) {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / Math.max(x.size, y.size) >= 0.5;
}

import type { Store } from "../store";
import type { CalendarEvent } from "../types";
import { attempt, undoNote } from "../notify";
import { eventCopy } from "../convert";
import { occurrenceDate, parseRule, seriesDelete } from "../recurrence";
import { wasmLoaded, wasmReady } from "../wasm";
import { choose, confirm } from "./confirm";

// Which occurrences of a repeating event a change applies to.
export const ONE = ["one", "This event"] as const;
export const FOLLOWING = ["following", "This and following events"] as const;
export const ALL = ["all", "All events"] as const;

// The events that replace single occurrences of the repeating event `id`:
// the server's list, without waiting long when it is slow to answer, and
// each event as this device has opened it when it has.
export async function changedOccurrences(store: Store, id: string): Promise<CalendarEvent[]> {
  const known = store.cachedEvents().filter((e) => e.series_id === id);
  const listed = await Promise.race([
    store.api.changedOccurrences(id).catch(() => null),
    new Promise<null>((done) => setTimeout(() => done(null), 1500))
  ]);
  return (listed ?? known).map((e) => known.find((k) => k.id === e.id) ?? e);
}

function staleAfter(store: Store) {
  const generation = store.generation;
  return () => store.generation !== generation;
}

// An event read from Google whose changes here go back to Google. A
// repeating event is never sent.
export function sentToGoogle(event: CalendarEvent) {
  return event.source === "google" && event.google_sync != null && event.google_sync !== "repeating";
}

// Any other event from a connected calendar is deleted there, not here.
export function deletable(store: Store, event: CalendarEvent) {
  return !store.plainEvent(event) || sentToGoogle(event);
}

// Deletes `event`, asking which occurrences when it repeats. Undo makes the
// event again, under a new id. A locked or extension event cannot be made
// again from this device, and one from Google would come back without its
// guests, so those ask first instead. `moved` says the account changed since
// the event was read. Resolves true once something was deleted.
export async function deleteEvent(store: Store, event: CalendarEvent, moved = staleAfter(store)): Promise<boolean> {
  const fromGoogle = sentToGoogle(event);
  const remakeable = !event.locked && !event.extension_id && !fromGoogle;
  const question = `Delete “${event.title}”${fromGoogle && event.google_sync !== "not_sent" ? " here and in Google Calendar" : ""}?`;
  let changed: CalendarEvent[] = [];
  // An event whose text this device does not have cannot be made again.
  const readable = (e: CalendarEvent) => !e.locked && !!e.title;
  if (!wasmLoaded()) await wasmReady;
  if (parseRule(event.recurrence)) {
    // Deleting every event also deletes the ones changed on their own
    // (the server does it), unless they are kept as plain events first.
    changed = await changedOccurrences(store, event.id);
    const n = changed.length;
    const all: (readonly ["all" | "keep", string])[] = n
      ? [["all", `All events, including ${n} changed ${n === 1 ? "one" : "ones"}`], ["keep", `All events, but keep ${n} changed ${n === 1 ? "one" : "ones"}`]]
      : [ALL];
    const picked = await choose(`Delete “${event.title || "event"}”`, [ONE, FOLLOWING, ...all], { action: "Delete", danger: true });
    if (!picked || moved()) return false;
    const scope = picked === "keep" ? "all" : picked;
    if (picked === "keep") {
      for (const one of changed) store.updateEvent(one.id, { series_id: null, original_date: null });
      changed = [];
    }
    const writes = seriesDelete(event, scope);
    if (writes.update) {
      // The following events include the changed ones from this day on.
      const later = scope === "following" ? changed.filter((e) => (e.original_date || "") >= occurrenceDate(event)) : [];
      // Undo puts back what the write replaced.
      const before = "recurrence" in writes.update ? { ...(event.recurrence !== undefined && { recurrence: event.recurrence }) } : { excluded_dates: event.excluded_dates || [] };
      store.updateEvent(event.id, writes.update);
      for (const one of later) store.deleteEvent(one.id);
      undoNote(scope === "one" ? "Deleted this event" : "Deleted this and following events", () => {
        store.updateEvent(event.id, before);
        for (const one of later.filter(readable)) store.createEvent(eventCopy(one));
      });
      return true;
    }
  } else if (!remakeable && !(await confirm(question, { action: "Delete", danger: true }))) return false;
  if (moved()) return false;
  if (!(await attempt(() => store.deleteEvent(event.id)))) return false;
  if (remakeable) {
    undoNote(`Deleted ${event.title || "event"}`, () => {
      const id = store.createEvent(eventCopy(event));
      for (const one of changed.filter(readable)) store.createEvent({ ...eventCopy(one), series_id: id });
    });
  }
  return true;
}

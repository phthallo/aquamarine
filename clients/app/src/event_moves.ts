// New times for an event, or for one day of a repeating one, with their undo.
import type { Store } from "./store";
import type { CalendarEvent } from "./types";
import { EditedSince, eventEditedSince, Refused, sameValue, type Step } from "./notify";
import type { SeriesWrites } from "./recurrence";

// An event read from Google whose changes here go back to Google. A
// repeating event is never sent.
export function sentToGoogle(event: CalendarEvent) {
  return event.source === "google" && event.google_sync != null && event.google_sync !== "repeating";
}

// Events from a connected calendar stay where that calendar put them,
// unless changes here are sent to it. An extension's event follows its
// record.
export const movableEvent = (event: CalendarEvent) => (event.source == null || event.source === "aquamarine" || sentToGoogle(event)) && !event.extension_id;

// Answers the id of the event the writes made, if any.
// `as`: the id for that event.
export function applySeries(store: Store, id: string, writes: SeriesWrites, as?: string) {
  if (writes.skip) store.skipDay(id, writes.skip, true);
  if (writes.update) store.updateEvent(id, writes.update);
  if (writes.remove) store.deleteEvent(id);
  return writes.create ? store.createEvent(writes.create, as, [id]) : undefined;
}

// Writes an event's new times. The undo puts back the times it had, and that of
// one occurrence of a repeating event puts it back in the series. None for an
// event whose times this device doesn't hold.
export function retimed(store: Store, id: string, writes: SeriesWrites): Step | undefined {
  const event = () => store.serverId(id);
  const { skip, create } = writes;
  if (skip && create) {
    let made = "";
    let edited = () => false;
    const redo = () => { made = applySeries(store, event(), writes)!; edited = eventEditedSince(store, made); };
    redo();
    return {
      undo: () => {
        if (edited()) throw new EditedSince("undo");
        store.deleteEvent(store.serverId(made));
        store.skipDay(event(), skip, false);
      },
      redo
    };
  }
  const after = writes.update!;
  const keys = Object.keys(after) as (keyof CalendarEvent)[];
  const known = store.eventNow(event());
  store.updateEvent(event(), after);
  if (!known) return undefined;
  const before: Partial<CalendarEvent> = Object.fromEntries(keys.map((k) => [k, known[k] ?? (k === "excluded_dates" ? [] : null)]));
  const turn = (verb: "undo" | "redo", from: Partial<CalendarEvent>, to: Partial<CalendarEvent>) => () => {
    const now = store.eventNow(event());
    if (!now) throw new Refused("This event was deleted.");
    if (keys.some((k) => !sameValue(store, k, from[k], now[k]))) throw new EditedSince(verb);
    store.updateEvent(event(), to);
  };
  return { undo: turn("undo", after, before), redo: turn("redo", before, after) };
}

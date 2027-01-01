import { ApiError } from "../api";
import type { Calendar, CalendarDay, CalendarEvent, Task } from "../types";
import { workspaceToday } from "../format";
import { wasmLoaded, wasmReady } from "../wasm";
import { addDays } from "../calendar";
import { EVENT_FIELDS } from "../sealing";
import { writtenEvent } from "../recurrence";
import { CALENDAR_DAYS, CALENDARS_KEPT, isLocal, localId, placeEvent, withSkip } from "./shared";
import { StoreHolds } from "./holds";
import { isClosed } from "../task_status";
import { timesOf } from "../task_times";
import { dayOf } from "../zone";

export abstract class StoreCalendar extends StoreHolds {
  // Calendar ---------------------------------------------------------------

  // The calendar for a date range, with the event writes still waiting laid
  // over it. With the server unreachable it is built from the tasks on this
  // device and the events last fetched.
  async calendar(from: string, to: string, zone?: string): Promise<Calendar> {
    const generation = this._generation;
    const key = zone ? `${from}:${to}:${zone}` : `${from}:${to}`;
    // The event writes waiting are laid over the answer.
    await this.loadOutbox();
    try {
      // A write being sent lands before the range is read back.
      if (this._flushing) await this._flushing;
      // A request sent before a write or a sync may miss it, so those start another.
      const asked = `${generation}|${this.writesSent}|${this.syncedAt?.getTime()}|${key}`;
      let request = this.calendarRequests.get(asked);
      if (!request) {
        request = this.readCalendar(from, to, zone).then((calendar) => {
          // A year of days, which an export reads, is not kept.
          if (this.stale(generation) || addDays(from, 2 * CALENDAR_DAYS) <= to) return calendar;
          this.calendars.delete(key);
          this.calendars.set(key, calendar);
          for (const old of this.calendars.keys()) {
            if (this.calendars.size <= CALENDARS_KEPT) break;
            this.calendars.delete(old);
          }
          this.snapshot();
          return calendar;
        });
        const sent = request;
        this.calendarRequests.set(asked, sent);
        void sent.catch(() => {}).finally(() => this.calendarRequests.delete(asked));
      }
      const calendar = await request;
      if (this.stale(generation)) return calendar;
      return this.withPendingEvents(calendar);
    } catch (e) {
      if (!(e instanceof ApiError) || !e.unreachable || this.stale(generation)) throw e;
      const wasOffline = this.offline;
      this.fail(e);
      if (!wasOffline) this.changed();
      return this.withPendingEvents(this.localCalendar(from, to));
    }
  }

  private async readCalendar(from: string, to: string, zone?: string): Promise<Calendar> {
    const parts: Promise<Calendar>[] = [];
    let start = from;
    do {
      const end = addDays(start, CALENDAR_DAYS - 1);
      parts.push(this.api.calendar(start, end < to ? end : to, zone));
      start = addDays(end, 1);
    } while (start <= to);
    const read = await Promise.all(parts);
    return read.length === 1 ? read[0] : { ...read[0], to, days: read.flatMap((c) => c.days) };
  }

  // The last answer for exactly this range that this device kept, or null.
  // A screen shows it while `calendar` asks the server again.
  keptCalendar(from: string, to: string, zone?: string): Calendar | null {
    const kept = this.calendars.get(zone ? `${from}:${to}:${zone}` : `${from}:${to}`);
    return kept ? this.withPendingEvents(kept) : null;
  }

  // `id`: a uuid the caller already handed out, which the server then keeps.
  // `madeFrom` as for createTask.
  createEvent(attrs: Partial<CalendarEvent>, id = localId(), madeFrom: string[] = []) {
    this.placeOnToday(id, { source: "aquamarine", ...attrs, id } as CalendarEvent);
    this.enqueue({ kind: "event.create", id, uid: isLocal(id) ? crypto.randomUUID() : id, attrs, ...this.sources(id, madeFrom) });
    return id;
  }

  // `known`: the event as the caller read it. One opened from a link or a tag
  // may not be among the days this device holds.
  updateEvent(id: string, attrs: Partial<CalendarEvent>, known = this.findEvent(id, [])) {
    if (known) this.placeOnToday(id, { ...writtenEvent(known, attrs), id });
    const external = known != null && this.plainEvent(known);
    // An encrypted event's text is sealed as a whole, so a change to one
    // field sends them all. A connected calendar's event is never sealed.
    if (known && !external && EVENT_FIELDS.some((f) => f in attrs)) {
      attrs = { ...Object.fromEntries(EVENT_FIELDS.map((f) => [f, known[f] ?? (f === "record_refs" ? [] : "")])), ...attrs };
    }
    this.enqueue({ kind: "event.update", id, attrs, ...(external ? { external } : {}) });
  }

  // Skips one day of a repeating event, or without `on` no longer does. The
  // days that other devices skipped stay.
  skipDay(id: string, day: string, on: boolean) {
    const known = this.eventNow(id);
    const attrs = { excluded_dates: withSkip(known?.excluded_dates, { day, on }) };
    if (known) this.placeOnToday(id, { ...writtenEvent(known, attrs), id });
    this.enqueue({ kind: "event.update", id, attrs, skip: { day, on } });
  }

  // A connected calendar's event, whose text stays plain. One whose text
  // arrived sealed since this device last opened the workspace is not, so a
  // server that relabels it cannot have its next edit sent in plain.
  plainEvent(event: CalendarEvent) {
    return event.source != null && event.source !== "aquamarine" && !this._sealedEvents.has(event.id);
  }

  deleteEvent(id: string) {
    this.placeOnToday(id, null);
    this.enqueueDelete({ kind: "event.delete", id });
  }

  // Events of the days this device last fetched, each once.
  cachedEvents(): CalendarEvent[] {
    const all = [...[...this.calendars.values()].flatMap((c) => c.days), ...(this.today ? [{ events: this.today.events }] : [])];
    const byId = new Map<string, CalendarEvent>();
    for (const day of all) for (const e of day.events) if (!byId.has(e.id)) byId.set(e.id, e);
    return [...byId.values()];
  }

  // An event with its unsent writes and the times of its whole series;
  // undefined when this device doesn't hold it.
  eventNow(id: string): CalendarEvent | undefined {
    const found = this.findEvent(id, []) ?? this.answeredEvents.get(id);
    let event = found && writtenEvent(found, {});
    for (const entry of this.outbox) {
      if (entry.kind === "event.create" && entry.id === id) event = { ...entry.attrs, id } as CalendarEvent;
      else if (entry.kind === "event.update" && entry.id === id && event) event = writtenEvent(event, entry.attrs);
    }
    return event;
  }

  protected findEvent(id: string, days: CalendarDay[]): CalendarEvent | undefined {
    const all = [days, ...[...this.calendars.values()].reverse().map((c) => c.days), this.today ? [{ events: this.today.events }] : []];
    for (const list of all) for (const day of list) {
      const event = day.events.find((e) => e.id === id);
      if (event) return event;
    }
    return undefined;
  }

  // The zone the server reads an event without its own in: UTC until the
  // workspace has one.
  private get homeZone() { return this.timezone ?? "UTC"; }

  protected placeOnToday(id: string, event: CalendarEvent | null) {
    if (!this.today) return;
    if (event?.recurrence && !wasmLoaded()) {
      this.unplaced.set(id, event);
      void wasmReady.then(() => {
        if (this.unplaced.get(id) !== event) return;
        this.placeOnToday(id, event);
        this.changed();
      });
      return;
    }
    this.unplaced.delete(id);
    const day = { date: this.today.date, events: this.today.events.filter((e) => e.id !== id) };
    if (event) placeEvent([day], event, this.homeZone);
    this.today = { ...this.today, events: day.events };
  }

  // The server's version of an event, or null once deleted, replaces the
  // one in the fetched ranges kept on this device.
  protected settleEvent(ids: string[], event: CalendarEvent | null) {
    for (const calendar of this.calendars.values()) {
      for (const day of calendar.days) day.events = day.events.filter((e) => !ids.includes(e.id));
      if (event) placeEvent(calendar.days, event, this.homeZone);
    }
    for (const id of ids) {
      this.placeOnToday(id, null);
      this.answeredEvents.delete(id);
    }
    if (!event) return;
    this.placeOnToday(event.id, event);
    this.answeredEvents.set(event.id, event);
  }

  withPendingEvents(calendar: Calendar): Calendar {
    const entries = this.outbox.filter((e) => e.kind.startsWith("event."));
    if (!entries.length && !this.holds.size) return calendar;
    // Tasks whose delete is held back leave the days too.
    const shown = (t: Task) => !this.heldBack(t.id);
    const days = calendar.days.map((d) => ({ ...d, events: [...d.events], scheduled: d.scheduled.filter(shown), due: d.due.filter(shown) }));
    for (const entry of entries) {
      if (!("id" in entry)) continue;
      const known = entry.kind === "event.create" ? undefined : this.findEvent(entry.id, days);
      for (const day of days) day.events = day.events.filter((e) => e.id !== entry.id);
      if (entry.kind === "event.create") placeEvent(days, { source: "aquamarine", ...entry.attrs, id: entry.id } as CalendarEvent, this.homeZone);
      else if (entry.kind === "event.update" && known) placeEvent(days, { ...writtenEvent(known, entry.attrs), id: entry.id }, this.homeZone);
    }
    return { ...calendar, days };
  }

  protected localCalendar(from: string, to: string): Calendar {
    const cached = [...this.calendars.values()].reverse();
    const roots = [...this.tasks.values()].filter((t) => t.parent_id == null);
    const time = (t: Task) => new Date(t.scheduled_at!).getTime();
    const timed = roots.flatMap((t) => timesOf(t)).filter((t) => t.scheduled_at).map((t) => ({ t, day: dayOf(new Date(t.scheduled_at!), this.timezone) }));
    const days: CalendarDay[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const events = this.today?.date === date
        ? this.today.events
        : cached.flatMap((c) => c.days).find((d) => d.date === date)?.events || [];
      const scheduled = timed.filter((x) => x.day === date).map((x) => x.t).sort((a, b) => time(a) - time(b));
      days.push({
        date,
        events,
        scheduled,
        due: roots.filter((t) => !isClosed(t) && t.due_on === date && !scheduled.some((s) => s.id === t.id))
      });
    }
    return { from, to, today: this.today?.date || workspaceToday(), hours: cached[0]?.hours || [], days };
  }
}

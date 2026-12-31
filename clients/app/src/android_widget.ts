// The Android home-screen widgets' days (MainActivity.kt `Host.setWidgetDays`,
// WidgetDays.kt). The app sends the widgets a few lines for each day it read
// from /today and the calendar, so they need no session token of their own.
// Event titles and places go only where events are not end-to-end encrypted,
// or for a connected calendar's plain events; an encrypted event is sent as
// its times alone, so no decrypted text is kept outside the app. Task titles
// are plain on the server too. Signing out or switching workspace clears them.
import type { Store } from "./store"
import type { Calendar, CalendarEvent, Task, Today } from "./types"
import { addDays, weekStart } from "./calendar"
import { fmtDayMonth, fmtWeekday, localDay } from "./format"
import { dayOf } from "./zone"
import { isClosed } from "./task_status"
import { CORE, keysFor } from "./collection_keys"
import { dayRoute, eventRoute, taskRoute } from "./android_entry"

// The whole current week, and at least the two weeks after today.
export const WIDGET_DAYS = 21
// Rows kept for one day. Its first nine events stay when tasks fill those.
export const WIDGET_ROWS = 9
const TEXT_MAX = 120
// Some changes from connected calendars come without a record in the feed.
const ASK_AGAIN = 30 * 60_000
const DAY_MS = 86_400_000
const COLOURS = ["gray", "blue", "teal", "green", "amber", "rose", "violet"]

export interface WidgetRow {
  // "09:00", or "All day", "Overdue", "Due".
  at: string
  // The end time of an event shorter than a day.
  end?: string
  // A timed row's start and a timed event's end, in milliseconds.
  starts?: number
  ends?: number
  text: string
  kind: "event" | "task"
  // What a tap opens: android_entry.ts.
  open: string
  colour?: string
  place?: string
}

export interface WidgetDay {
  day: string
  // How many rows and events the day has, kept here or not.
  count: number
  events: number
  rows: WidgetRow[]
}

export interface WidgetDays {
  // The zone the days are in: the workspace's, as the server groups them.
  zone: string
  week: "sunday" | "monday"
  // By ISO date. A day with nothing on it is here too; one that is missing
  // was not read.
  days: Record<string, WidgetDay>
}

interface Read {
  zone: string
  sunday: boolean
  user?: string | undefined
  tagColors: Record<string, string>
  // Whether more than this event's times may be kept outside the app.
  titled(event: CalendarEvent): boolean
  clock(at: string): string
}

const cut = (text: string) => {
  const letters = [...text]
  return letters.length > TEXT_MAX ? `${letters.slice(0, TEXT_MAX - 1).join("")}…` : text
}

function eventRow(e: CalendarEvent, date: string, read: Read): WidgetRow {
  const titled = read.titled(e)
  const starts = Date.parse(e.starts_at)
  const ends = Math.max(starts, Date.parse(e.ends_at) || 0)
  const colour = titled ? e.feed?.colour ?? e.tags?.map((t) => read.tagColors[t]).find(Boolean) : undefined
  const place = titled ? e.location?.trim() : undefined
  return {
    at: e.all_day ? "All day" : read.clock(e.starts_at),
    ...(!e.all_day && { starts, ends }),
    ...(!e.all_day && ends > starts && ends - starts < DAY_MS && { end: read.clock(e.ends_at) }),
    text: cut((titled && e.title) || "Event"),
    kind: "event",
    open: titled ? eventRoute(e.id, date) : dayRoute(date),
    ...(colour && COLOURS.includes(colour) && { colour }),
    ...(place && { place: cut(place) })
  }
}

function widgetDay(date: string, lists: Pick<Today, "events" | "scheduled" | "due" | "overdue">, read: Read): WidgetDay {
  const seen = new Set<string>()
  const once = (t: Task) => !isClosed(t) && !seen.has(t.id) && !!seen.add(t.id)
  const taskRow = (t: Task, at: string): WidgetRow => ({ at, text: cut(t.title), kind: "task", open: taskRoute(t.id, date) })
  const timed = [
    ...lists.events.filter((e) => !e.all_day).map((e) => eventRow(e, date, read)),
    // A task with two times on the day is here twice.
    ...lists.scheduled.filter((t) => t.scheduled_at && !isClosed(t) && seen.add(t.id)).map((t) => ({ ...taskRow(t, read.clock(t.scheduled_at!)), starts: Date.parse(t.scheduled_at!) }))
  ].sort((a, b) => a.starts! - b.starts!)
  const all = [
    ...lists.events.filter((e) => e.all_day).map((e) => eventRow(e, date, read)),
    ...timed,
    ...lists.overdue.filter(once).map((t) => taskRow(t, "Overdue")),
    ...lists.due.filter(once).map((t) => taskRow(t, "Due"))
  ]
  let events = 0
  const rows = all.filter((row, i) => {
    if (row.kind === "event") events++
    return i < WIDGET_ROWS || (row.kind === "event" && events <= WIDGET_ROWS)
  })
  const on = localDay(date)
  return { day: `${fmtWeekday(on)} ${fmtDayMonth(on)}`, count: all.length, events, rows }
}

// `today` is that day's own answer. The calendar has every member's tasks,
// snoozed ones too, and no overdue list, so for the other days this applies
// what /today does (views.rs `day`). `calendar` null leaves today alone.
export function widgetDays(today: Today, calendar: Calendar | null, read: Read): WidgetDays {
  const days: WidgetDays["days"] = {}
  const on = (at: string) => dayOf(new Date(at), read.zone)
  const unfinished = new Map(today.overdue.map((t) => [t.id, t]))
  for (const { date, events, scheduled, due } of calendar?.days ?? [today]) {
    const shown = (t: Task) => (!t.assignee_id || t.assignee_id === read.user) && !(t.snoozed_until && on(t.snoozed_until) > date)
    const late = (t: Task) => !!t.due_on && t.due_on < date && !(t.scheduled_at && on(t.scheduled_at) >= date) && shown(t)
    days[date] = widgetDay(date, date === today.date ? today : {
      events,
      scheduled: scheduled.filter(shown),
      due: due.filter((t) => !t.scheduled_at && shown(t)),
      overdue: date < today.date ? [] : [...unfinished.values()].filter(late).sort((a, b) => a.due_on!.localeCompare(b.due_on!))
    }, read)
    if (date >= today.date) for (const t of [...scheduled, ...due]) unfinished.set(t.id, t)
  }
  return { zone: read.zone, week: read.sunday ? "sunday" : "monday", days }
}

async function eventsSealed(store: Store) {
  const sealing = store.api.sealing
  if (sealing) return sealing.encrypts("calendar_events").catch(() => true)
  const keys = keysFor(store)
  try { await keys.ready() } catch { return true }
  return keys.encrypted(CORE, "calendar_events")
}

// Sends the widgets their days when something they show changed, and clears
// them when the person signs out or opens another workspace.
export function watchWidgetDays(store: Store) {
  const host = window.aquamarineAndroid
  if (!host?.setWidgetDays) return
  const session = () => (store.signedIn ? store.generation : null)
  // Unset when the app starts signed out, so that the first check clears.
  let current: number | null | undefined = session() ?? undefined
  let sent = ""
  let built: unknown[] = []
  let builtAt = 0
  let asked = ""
  let askedAt = 0
  let building = false

  // The kept answer, unless the server may have a newer one.
  const calendarFor = async (from: string, to: string, zone: string) => {
    const key = `${store.generation}|${store.calendarVersion}|${from}|${zone}`
    const kept = store.keptCalendar(from, to)
    if (store.offline || (kept && key === asked && Date.now() - askedAt < ASK_AGAIN)) return kept
    asked = key
    askedAt = Date.now()
    try {
      const calendar = await store.calendar(from, to)
      // Unreachable, it answers with the little this device can work out.
      if (!store.offline) return calendar
    } catch { /* The kept answer, below. */ }
    asked = ""
    return store.keptCalendar(from, to)
  }

  const send = async (today: Today) => {
    const generation = store.generation
    const zone = store.timezone ?? "UTC"
    const sunday = store.pref("week_start") === "sunday"
    const from = weekStart(today.date, sunday)
    const calendar = await calendarFor(from, addDays(from, WIDGET_DAYS - 1), zone)
    if (session() !== generation) return
    const sealed = await eventsSealed(store)
    if (session() !== generation) return
    const json = JSON.stringify(widgetDays(today, calendar, {
      zone, sunday, user: store.me?.user?.id, tagColors: store.tagColors,
      titled: (e) => !sealed || store.plainEvent(e),
      clock: (at) => store.clock(at)
    }))
    if (json === sent) return
    sent = json
    host.setWidgetDays!(json)
  }

  const check = () => {
    if (session() !== current) {
      current = session()
      host.clearWidgetDays?.()
      sent = asked = ""
      built = []
    }
    if (!store.signedIn || !store.today || building) return
    // `me` is replaced when a preference or a tag changes.
    const from = [current, store.today, store.calendarVersion, store.me, store.offline]
    if (from.every((v, i) => v === built[i]) && Date.now() - builtAt < ASK_AGAIN) return
    built = from
    builtAt = Date.now()
    building = true
    void send(store.today).catch(() => {}).finally(() => {
      building = false
      check()
    })
  }
  store.subscribe(check)
  check()
}

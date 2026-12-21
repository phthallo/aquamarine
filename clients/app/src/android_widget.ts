// The Android home-screen widget's day (MainActivity.kt `Host.setTodayWidget`,
// TodayWidget.kt). The app sends the widget a few lines of the day it read
// from /today, so the widget needs no session token of its own. Event
// titles go only where events are not end-to-end encrypted, or for a
// connected calendar's plain events; an encrypted event is sent as its time
// alone, so no decrypted text is kept outside the app. Task titles are
// plain on the server too. Signing out or switching workspace clears it.
import type { Store } from "./store"
import type { CalendarEvent, Task, Today } from "./types"
import { fmtDayMonth, fmtWeekday } from "./format"
import { isClosed } from "./task_status"
import { CORE, keysFor } from "./collection_keys"

export const WIDGET_ROWS = 5

export interface WidgetToday {
  day: string
  rows: { at: string; text: string }[]
  more: number
}

interface Read {
  // Whether this event's title may be kept outside the app.
  titled(event: CalendarEvent): boolean
  clock(at: string): string
}

export function widgetToday(today: Today, read: Read): WidgetToday {
  const [y, m, d] = today.date.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  const open = (t: Task) => !isClosed(t)
  const seen = new Set<string>()
  const once = (t: Task) => !seen.has(t.id) && !!seen.add(t.id)
  const timed: { at: string; when: string; text: string }[] = [
    ...today.events.filter((e) => !e.all_day).map((e) => ({ at: e.starts_at, when: read.clock(e.starts_at), text: read.titled(e) ? e.title : "Event" })),
    ...today.scheduled.filter((t) => open(t) && t.scheduled_at && once(t)).map((t) => ({ at: t.scheduled_at!, when: read.clock(t.scheduled_at!), text: t.title }))
  ].sort((a, b) => a.at.localeCompare(b.at))
  const rows = [
    ...today.events.filter((e) => e.all_day).map((e) => ({ at: "All day", text: read.titled(e) ? e.title : "Event" })),
    ...timed.map(({ when, text }) => ({ at: when, text })),
    ...today.overdue.filter((t) => open(t) && once(t)).map((t) => ({ at: "Overdue", text: t.title })),
    ...today.due.filter((t) => open(t) && once(t)).map((t) => ({ at: "Due", text: t.title }))
  ]
  return { day: `${fmtWeekday(date)} ${fmtDayMonth(date)}`, rows: rows.slice(0, WIDGET_ROWS), more: Math.max(0, rows.length - WIDGET_ROWS) }
}

async function eventsSealed(store: Store) {
  const sealing = store.api.sealing
  if (sealing) return sealing.encrypts("calendar_events").catch(() => true)
  const keys = keysFor(store)
  try { await keys.ready() } catch { return true }
  return keys.encrypted(CORE, "calendar_events")
}

// Sends the widget each new day the store reads, and clears it when the
// person signs out or opens another workspace.
export function watchTodayWidget(store: Store) {
  const host = window.aquamarineAndroid
  if (!host?.setTodayWidget) return
  let account = store.accountId
  let sent = ""
  let latest: Today | null = null
  const push = async (today: Today) => {
    const sealed = await eventsSealed(store)
    if (store.today !== today) return
    const json = JSON.stringify(widgetToday(today, { titled: (e) => !sealed || store.plainEvent(e), clock: (at) => store.clock(at) }))
    if (json === sent) return
    sent = json
    host.setTodayWidget!(json)
  }
  store.subscribe(() => {
    if (!store.signedIn || store.accountId !== account) {
      account = store.accountId
      // The day still held belongs to the workspace just left.
      latest = store.today
      if (sent) host.clearTodayWidget?.()
      sent = ""
    }
    if (store.signedIn && store.today && store.today !== latest) {
      latest = store.today
      void push(store.today)
    }
  })
}

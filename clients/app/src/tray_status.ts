import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { inTauri, inTauriMobile } from "./platform";
import { isClosed } from "./task_status";
import { timesOf } from "./task_times";
import { dayOf, instant } from "./zone";

const MINUTE = 60_000;
// Further off than this the time is shown, not how long until it.
const SOON = 60;

// The minutes until `at`, or null when it is far enough off to give the time.
export function minutesUntil(at: number, now: number): number | null {
  const minutes = Math.ceil((at - now) / MINUTE);
  return minutes <= SOON ? minutes : null;
}

interface Timed { title: string; at: number; iso: string }

function soonest<T extends Timed>(items: T[], now: number, endOfDay: number): T[] {
  const later = items.filter((i) => i.title && i.at > now && i.at < endOfDay);
  const first = Math.min(...later.map((i) => i.at));
  return later.filter((i) => i.at === first);
}
const timed = (title: string | null | undefined, iso: string | null | undefined): Timed => ({ title: title?.trim() || "", at: Date.parse(iso || ""), iso: iso || "" });
// An event whose text this device can't open is left out.
const timedEvents = (events: CalendarEvent[]) => events.filter((e) => !e.all_day && !e.locked).map((event) => ({ ...timed(event.title, event.starts_at), event }));

// The events that start next, later today: several when they start together.
export const nextEvents = (now: number, events: CalendarEvent[], endOfDay: number) => soonest(timedEvents(events), now, endOfDay);

// The tray's status line (its tooltip, and the first line of its menu):
// the next event or task with a time that starts
// later today, such as "Standup in 25m" or "Review at 15:00". Empty when
// nothing is left.
export function trayStatus(now: number, events: CalendarEvent[], tasks: Iterable<Task>, clock: (iso: string) => string, endOfDay: number): string {
  const open = [...tasks].filter((t) => !t.parent_id).flatMap((t) => timesOf(t)).filter((t) => !isClosed(t)).map((t) => timed(t.title, t.scheduled_at));
  const [next] = soonest<Timed>([...timedEvents(events), ...open], now, endOfDay);
  if (!next) return "";
  const minutes = minutesUntil(next.at, now);
  return minutes === null ? `${next.title} at ${clock(next.iso)}` : `${next.title} in ${minutes}m`;
}

// Keeps the desktop tray's status line on the next timed item, refreshed every
// minute and when the store changes. Answers a function that stops it.
export function watchTrayStatus(store: Store): () => void {
  if (!inTauri() || inTauriMobile()) return () => {};
  let last: string | null = null;
  const update = () => {
    const today = store.today;
    const end = instant(dayOf(new Date(), store.timezone), 24, 0, store.timezone);
    const text = today ? trayStatus(Date.now(), today.events || [], store.tasks.values(), (iso) => store.clock(iso), end.getTime()) : "";
    if (text === last) return;
    last = text;
    void import("@tauri-apps/api/core").then(({ invoke }) => invoke("tray_status", { text })).catch(() => {});
  };
  const timer = setInterval(update, MINUTE);
  const unsubscribe = store.subscribe(update);
  update();
  return () => { clearInterval(timer); unsubscribe(); };
}

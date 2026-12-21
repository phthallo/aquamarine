import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { inTauri, inTauriMobile } from "./platform";
import { isClosed } from "./task_status";

const MINUTE = 60_000;
// Further off than this the tooltip says the time, not how long until it.
const SOON = 60;

// The tray's status line (its tooltip, and the first line of its menu):
// the next event or task with a time that starts
// later today, such as "Standup in 25m" or "Review at 15:00". Empty when
// nothing is left. An event whose text this device can't open is left out.
export function trayStatus(now: number, events: CalendarEvent[], tasks: Iterable<Task>, clock: (iso: string) => string, endOfDay: number): string {
  let next: { title: string; at: number; iso: string } | null = null;
  const consider = (title: string | null | undefined, iso: string | null | undefined) => {
    const at = Date.parse(iso || "");
    if (!title?.trim() || !(at > now) || at >= endOfDay || (next && next.at <= at)) return;
    next = { title: title.trim(), at, iso: iso! };
  };
  for (const e of events) if (!e.all_day && !e.locked) consider(e.title, e.starts_at);
  for (const t of tasks) if (!isClosed(t) && !t.parent_id) consider(t.title, t.scheduled_at);
  if (!next) return "";
  const { title, at, iso } = next as { title: string; at: number; iso: string };
  const minutes = Math.ceil((at - now) / MINUTE);
  return minutes <= SOON ? `${title} in ${minutes}m` : `${title} at ${clock(iso)}`;
}

// Keeps the desktop tray's status line on the next timed item, refreshed every
// minute and when the store changes. Answers a function that stops it.
export function watchTrayStatus(store: Store): () => void {
  if (!inTauri() || inTauriMobile()) return () => {};
  let last: string | null = null;
  const update = () => {
    const today = store.today;
    const end = new Date();
    end.setHours(24, 0, 0, 0);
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

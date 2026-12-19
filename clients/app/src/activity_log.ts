// The activity log on the desktop app: which app had the active window, as
// the Rust side samples it (src-tauri/src/activity.rs). It stays on this
// computer: nothing here sends it to the server, an extension or a model.
// Load this module with import(), and only where desktopKeys() is true.
import type { Store } from "./store";
import { desktopKeys } from "./platform";

export type ActivityMode = "off" | "apps" | "titles";
export type ActivitySpan = { start: number; end: number; app: string; title?: string };
export type ActivityStatus = { mode: ActivityMode; mine: boolean; supported: boolean; empty: boolean };
export type AppTime = { app: string; minutes: number; titles: { title: string; minutes: number }[] };

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

const owner = (store: Store) => store.me?.user?.id ?? "";

// Changed when the mode is set or the log is cleared, so open views read again.
export const ACTIVITY_CHANGED = "aquamarine-activity-changed";
const changed = () => window.dispatchEvent(new Event(ACTIVITY_CHANGED));

export function activityStatus(store: Store) {
  return call<ActivityStatus>("activity_status", { owner: owner(store) });
}

export async function setActivityMode(store: Store, mode: ActivityMode) {
  await call("activity_set", { owner: owner(store), mode });
  changed();
}

export async function clearActivity(store: Store) {
  await call("activity_clear", { owner: owner(store) });
  changed();
}

// The spans that overlap [from, to), cut to it.
export async function activitySpans(store: Store, from: number, to: number): Promise<ActivitySpan[]> {
  const spans = await call<ActivitySpan[]>("activity_spans", { owner: owner(store), from, to });
  return clipSpans(spans, from, to);
}

export function clipSpans(spans: ActivitySpan[], from: number, to: number) {
  return spans
    .map((s) => ({ ...s, start: Math.max(s.start, from), end: Math.min(s.end, to) }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start);
}

// Minutes per app, most first; with titles kept, the top three per app.
// Apps under a minute are left out.
export function byApp(spans: ActivitySpan[]): AppTime[] {
  const apps = new Map<string, { ms: number; titles: Map<string, number> }>();
  for (const s of spans) {
    const name = appLabel(s.app);
    const entry = apps.get(name) ?? { ms: 0, titles: new Map() };
    entry.ms += s.end - s.start;
    if (s.title) entry.titles.set(s.title, (entry.titles.get(s.title) ?? 0) + s.end - s.start);
    apps.set(name, entry);
  }
  return [...apps]
    .map(([app, e]) => ({
      app,
      minutes: Math.round(e.ms / 60000),
      titles: [...e.titles].map(([title, ms]) => ({ title, minutes: Math.round(ms / 60000) })).filter((t) => t.minutes > 0).sort((a, b) => b.minutes - a.minutes).slice(0, 3)
    }))
    .filter((a) => a.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes);
}

export const totalMinutes = (spans: ActivitySpan[]) => Math.round(spans.reduce((n, s) => n + s.end - s.start, 0) / 60000);

// "org.mozilla.firefox" → "Firefox", "code" → "Code".
export function appLabel(raw: string) {
  const last = raw.split(".").filter(Boolean).pop() || raw;
  return last.charAt(0).toUpperCase() + last.slice(1);
}

// Active minutes in each hour of the day (0 to 23, in the workspace's zone)
// between `from` and `to`, summed over the days. For "Best hours" (G26):
// it gives times only, never app names or window titles, so it is safe to
// hand to an agent run. An empty list when nothing was recorded: on the web,
// with the log off or empty, or when it can't be read.
export async function activeMinutesByHour(store: Store, from: number, to: number): Promise<number[]> {
  if (!desktopKeys()) return [];
  const spans = await activitySpans(store, from, to).catch(() => []);
  return spans.length ? minutesByHour(spans, store.pref("timezone") || undefined) : [];
}

export function minutesByHour(spans: ActivitySpan[], tz?: string): number[] {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric" });
  const hours = Array<number>(24).fill(0);
  for (const s of spans) {
    let at = s.start;
    while (at < s.end) {
      const parts = Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, Number(p.value)]));
      const intoHour = ((parts.minute ?? 0) * 60 + (parts.second ?? 0)) * 1000 + (at % 1000);
      const next = Math.min(s.end, at - intoHour + 3_600_000);
      hours[(parts.hour ?? 0) % 24] += (next - at) / 60000;
      at = next;
    }
  }
  return hours.map((m) => Math.round(m));
}

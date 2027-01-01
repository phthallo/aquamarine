import { createMemo } from "solid-js";
import { CalendarClock, RotateCcw } from "lucide-solid";
import type { Store } from "../store";
import type { CalendarEvent, Me, Page, Task, Today } from "../types";
import type { Nav } from "../screens/shell";
import { isoDate } from "../format";
import { instant } from "../zone";
import { prefOf, preferencesOf } from "../preferences";
import { TimelineScreen } from "../screens/today_timeline";
import type { BestHours } from "../best_hours";

// A sample work day, and the Today timeline drawn from it with no store
// (the home page's app window). ui/app_preview.tsx draws the whole app
// around the same day.

export interface PreviewDay {
  workspace: string;
  // Note titles for the sidebar tree.
  notes: string[];
  // Tasks with no time, which fill the free time. `at` (minutes after the
  // work start) gives one a time instead.
  tasks: { title: string; minutes: number; at?: number }[];
  // At a clock time, "12:00", whatever the work hours.
  events?: { title: string; at: string; minutes: number }[];
  // Tasks already finished today.
  done?: string[];
  routines?: { name: string; icon: string; seconds: number }[];
  // Entries in today's note, at a clock time, "08:42".
  journal?: { at: string; text: string }[];
  work_start: string;
  work_end: string;
  time_format?: string;
  // The Best hours band, "HH:MM" clock times.
  best_hours?: BestHours;
}

// A day in a workspace that has been in use for a while, for the screens
// before there is one.
export const SAMPLE_DAY: PreviewDay = {
  workspace: "Personal",
  notes: ["Home", "Reading list", "Trip to Montreal"],
  tasks: [
    { title: "Book train to Montreal", minutes: 45, at: 80 },
    { title: "Write 500 words", minutes: 60, at: 240 },
    { title: "Pay electricity bill", minutes: 15 },
    { title: "Edit the garden post", minutes: 30 }
  ],
  events: [{ title: "Call with Priya", at: "12:00", minutes: 30 }, { title: "Climbing", at: "18:30", minutes: 90 }],
  done: ["Reply to Sam"],
  journal: [
    { at: "08:42", text: "Slept badly, coffee first" },
    { at: "09:15", text: "Priya moved our call to 12" },
    { at: "10:05", text: "Ask Sam about the Montreal dates" }
  ],
  work_start: "09:00",
  work_end: "17:00",
  best_hours: { start: "10:00", end: "12:00" }
};

// The preview is a work day whatever today is.
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export const NOOP_NAV: Nav = {
  go() {}, replace() {}, task() {}, newTask() {}, routine() {}, page() {}, newPage() {}, daily() {}, capture() {}, openTab() {}, open() {}
};

export const timelineActions = () => [
  { label: "Autoplan", icon: CalendarClock, collapse: "medium" as const, run: () => {} },
  { label: "Replan", icon: RotateCcw, collapse: "full" as const, run: () => {} }
];

const minutesOf = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// The store's records for one set of answers. `now` is the preview's time.
export function previewRecords(day: PreviewDay, date: string, timezone: string) {
  const at = (minutes: number) => instant(date, Math.floor(minutes / 60), minutes % 60, timezone).getTime();
  const start = minutesOf(day.work_start);
  const end = Math.max(minutesOf(day.work_end), start + 120);
  const now = start + 90;
  const iso = (minutes: number) => new Date(at(minutes)).toISOString();
  const tasks: Task[] = (day.done || []).map((title, i) => (
    { id: `preview-done-${i}`, title, status: "done", tags: [], completed_at: iso(start + 20 + i * 10), duration_minutes: 15 }
  ));
  day.tasks.forEach((t, i) => tasks.push({
    id: `preview-${i}`, title: t.title, status: "planned", tags: [], due_on: date, duration_minutes: t.minutes,
    ...(t.at != null ? { scheduled_at: iso(Math.min(start + t.at, end - t.minutes)) } : {})
  }));
  const events: CalendarEvent[] = (day.events || []).map((e, i) => (
    { id: `preview-event-${i}`, title: e.title, starts_at: iso(minutesOf(e.at)), ends_at: iso(minutesOf(e.at) + e.minutes) }
  ));
  const pages: Page[] = day.notes.map((title, i) => ({ id: `preview-page-${i}`, title, kind: "page", parent_id: null, tags: [], links: [], position: i, updated_at: iso(start) }));
  const account = {
    id: "preview", name: day.workspace, onboarded: true, role: "owner" as const,
    preferences: { work_start: day.work_start, work_end: day.work_end, work_days: DAYS, timezone, time_format: day.time_format || "24h" }
  };
  const me: Me = { user: { id: "preview", name: "" }, account, accounts: [account], cursor: 0 };
  const routines = (day.routines || []).map((r, i) => ({ id: `preview-routine-${i}`, name: r.name, icon: r.icon, predicted_seconds: r.seconds }));
  const today: Today = { date, scheduled: [], due: [], overdue: [], events, routines, inbox_count: 0, next_task: null };
  const daily: Page | null = day.journal?.length
    ? { id: "preview-daily", title: date, kind: "page", parent_id: null, tags: [], links: [], position: pages.length, updated_at: iso(start),
      body: `## Journal\n${day.journal.map((e) => `**${e.at}** ${e.text}`).join("\n")}\n` }
    : null;
  return { me, today, tasks, pages, daily, now: at(now) };
}

// What the Today timeline reads while it is drawn, and no more, so the home
// page draws it without the store, its sync code and the wasm. The timeline
// is inert here, so nothing it does on a click is needed.
// test/today_preview.test.tsx fails when the timeline reads anything else.
export class PreviewStore extends EventTarget {
  accountId = "preview";
  me: Me | null = null;
  // Nobody is signed in here, so no consent is read or saved.
  personId() { return null; }
  today: Today | null = null;
  tasks = new Map<string, Task>();
  subtasks = new Map<string, Task[]>();
  pages = new Map<string, Page>();
  focusSessions = new Map<string, never>();
  // No answer card opens here, so none is kept for a reload.
  ai = { proposals: [], toServices: [], threads: [], cardWaiting: false, cardIn: () => {} };
  // The sample day's entries hold no files.
  attachments = { loaded: false, uploading: () => undefined, find: () => undefined };
  // Needs you reads these; the preview never switches workspace.
  generation = 0;
  stale(_generation: number) { return false; }
  snoozed = {};
  aiEnabled = false;
  captureChat = { messages: [], restored: [], replies: [], replyOpen: null, found: [], toFile: [], consent: null, restore: async () => {}, restoreToFile: async () => {}, restoreEntries: async () => {}, sweep: async () => {} };
  get preferences() { return preferencesOf(this.me?.account?.preferences); }
  pref(key: string) { return prefOf(this.preferences, key); }
  get timeFormat() { return this.pref("time_format"); }
  read(_key: string) { return null; }
  keptKey(_name: string) { return null; }
  draftError(_id: string) { return null; }
  writeBlockedNow() { return null; }
  eventNotSent(_id: string) { return null; }
  daily: Page | null = null;
  dailyNoteOf(date: string) { return date === this.today?.date ? this.daily : null; }
  async loadPage(_id: string) { return this.daily; }
  // A workspace of one: every task is the visitor's.
  mine(_task: Task) { return true; }
  serverId(id: string) { return id; }
  // Resurfacing's strip on the Now task names the first two notes.
  api = {
    send: async (_method: string, path: string, options: { query?: { ref?: string } } = {}) => (
      path === "/related" && options.query?.ref?.startsWith("task:")
        ? { notes: [...this.pages.values()].slice(0, 2).map((p) => ({ id: p.id, title: p.title })) }
        : { notes: [] }
    )
  };

  // The workspace is on the device's zone, so Today shows no zone notice.
  fill(day: PreviewDay, date: string) {
    const { me, today, tasks, pages, daily, now } = previewRecords(day, date, deviceZone());
    this.me = me;
    this.today = today;
    this.daily = daily;
    this.tasks = new Map(tasks.map((t) => [t.id, t]));
    this.pages = new Map(pages.map((p) => [p.id, p]));
    this.dispatchEvent(new Event("change"));
    return now;
  }
}

// The Today page alone, unscaled and inert, for a frame that draws its own
// sidebar.
export function TodayPreview(props: { day: PreviewDay; class?: string }) {
  const store = new PreviewStore();
  const date = isoDate(new Date());
  // The deep copy reads every answer, so the memo reruns when any changes.
  const now = createMemo(() => store.fill(JSON.parse(JSON.stringify(props.day)) as PreviewDay, date));
  return (
    <div class={`app-preview is-bare ${props.class ?? ""}`} aria-hidden="true" inert>
      <div class="workspace"><div class="leaf main-leaf"><div class="leaf-body"><div class="main"><div class="page">
        <TimelineScreen store={store as unknown as Store} nav={NOOP_NAV} at={now()} best={props.day.best_hours} actions={timelineActions} />
      </div></div></div></div></div>
    </div>
  );
}

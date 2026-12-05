import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { Bell, CalendarClock, ChevronDown, LayoutGrid, ListOrdered, MessageCircle, NotebookPen, Plus, RefreshCw, Rows3, Search, FolderPlus, X } from "lucide-solid";
import { Store } from "../store";
import type { CalendarEvent, Page, Task } from "../types";
import { isoDate } from "../format";
import { instant } from "../zone";
import { NAV, type Nav } from "../screens/shell";
import { NARROW } from "../screens/workspace";
import { SidebarNav } from "../screens/sidebar";
import { PageTree } from "../screens/page_tree";
import { TimelineScreen } from "../screens/today_timeline";
import { IconButton } from "./icon-button";
import { Segmented } from "./segmented";
import { Logo } from "./logo";

// The app as it looks for a workspace set up with these answers: the real
// sidebar, page tree and Today timeline, drawn from an in-memory store with
// sample tasks and events, at a fixed time an hour and a half into the
// work hours. It is scaled to its box and inert, so nothing in it can be
// clicked or focused, and it never talks to a server.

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
  work_start: string;
  work_end: string;
  time_format?: string;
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
  work_start: "09:00",
  work_end: "17:00"
};

// The preview is a work day whatever today is.
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const NOOP_NAV: Nav = {
  go() {}, replace() {}, task() {}, newTask() {}, routine() {}, page() {}, newPage() {}, daily() {}, capture() {}, openTab() {}, open() {}
};

// The size the app is drawn at before scaling: a laptop window, or a phone
// on a narrow screen, where the app's narrow layout takes over.
const WIDE = { width: 1180, height: 720 };
const PHONE = { width: 390, height: 760 };

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  };
}

const minutesOf = (hm: string) => {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

// The store's records for one set of answers. `at` is the preview's time.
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
  return { tasks, events, pages, now: at(now) };
}

function previewStore(day: PreviewDay) {
  const store = new Store(memoryStorage());
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const date = isoDate(new Date());
  const fill = (next: PreviewDay) => {
    const { tasks, events, pages, now } = previewRecords(next, date, timezone);
    const account = {
      id: "preview", name: next.workspace, onboarded: true, role: "owner" as const,
      preferences: { work_start: next.work_start, work_end: next.work_end, work_days: DAYS, timezone, time_format: next.time_format || "24h" }
    };
    store.me = { user: { id: "preview", name: "" }, account, accounts: [account], cursor: 0 };
    const routines = (next.routines || []).map((r, i) => ({ id: `preview-routine-${i}`, name: r.name, icon: r.icon, predicted_seconds: r.seconds }));
    store.today = { date, scheduled: [], due: [], overdue: [], events, routines, inbox_count: 0, next_task: null };
    store.tasks = new Map(tasks.map((t) => [t.id, t]));
    store.pages = new Map(pages.map((p) => [p.id, p]));
    store.syncedAt = new Date();
    store.changed();
    return now;
  };
  return { store, fill };
}

const timelineActions = () => [
  { label: "Autoplan", icon: CalendarClock, collapse: "medium" as const, run: () => {} }
];
const timelineView = () => (
  <Segmented class="icon-segment" label="Layout" value="timeline" onChange={() => {}}
    options={[["timeline", <ListOrdered size={14} aria-hidden="true" />, "Timeline"], ["cards", <LayoutGrid size={14} aria-hidden="true" />, "Cards"]]} />
);

// `highlight` rings the part of the app the current answer changes. `bare`
// draws only the Today page, unscaled, for a frame that has its own sidebar
// (the home page's app window).
export function AppPreview(props: { day: PreviewDay; highlight?: "workspace" | "notes"; class?: string; bare?: boolean }) {
  const { store, fill } = previewStore(props.day);
  const [now, setNow] = createSignal(fill(props.day));
  // Reading the answers inside the effect makes it rerun when any changes.
  createEffect(() => setNow(fill(JSON.parse(JSON.stringify(props.day)) as PreviewDay)));

  if (props.bare) {
    return (
      <div class={`app-preview is-bare ${props.class ?? ""}`} aria-hidden="true" inert>
        <div class="workspace"><div class="leaf main-leaf"><div class="leaf-body"><div class="main"><div class="page">
          <TimelineScreen store={store} nav={NOOP_NAV} at={now()} actions={timelineActions} view={timelineView()} />
        </div></div></div></div></div>
      </div>
    );
  }

  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  onCleanup(() => narrowQuery?.removeEventListener("change", onNarrow));
  const size = () => (narrow() ? PHONE : WIDE);

  let box!: HTMLDivElement;
  const [scale, setScale] = createSignal(1);
  onMount(() => {
    const measure = () => setScale(Math.min(1, box.clientWidth / size().width));
    measure();
    if (typeof ResizeObserver !== "function") return;
    // The new scale changes the box's height, so it waits for the next frame
    // rather than resizing the box inside its own observer.
    let frame = 0;
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); });
    onCleanup(() => cancelAnimationFrame(frame));
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => { size(); if (box) setScale(Math.min(1, box.clientWidth / size().width)); });

  const items = NAV.map(([route, label, icon]) => ({ route, label, icon }));
  return (
    <div ref={box} class={`app-preview ${props.class ?? ""}`} style={{ height: `${size().height * scale()}px` }} aria-hidden="true" inert>
      <div class="app app-preview-frame" style={{ width: `${size().width}px`, height: `${size().height}px`, transform: `scale(${scale()})`, "--sidebar": "250px" }}>
        <header class="mobile-bar">
          <IconButton size="touch" label="Open sidebar"><Rows3 size={18} /></IconButton>
          <span class="workspace" classList={{ hl: props.highlight === "workspace" }}><Logo size={18} /><span class="name">{props.day.workspace}</span></span>
          <IconButton size="touch" label="Search and commands"><Search size={18} /></IconButton>
        </header>
        <aside class="side">
          <div class="head">
            <span class="workspace" classList={{ hl: props.highlight === "workspace" }}><Logo size={18} /><span class="name">{props.day.workspace || "Workspace"}</span><ChevronDown size={12} class="caret" aria-hidden="true" /></span>
            <IconButton label="Search and commands"><Search size={16} /></IconButton>
            <IconButton label="Notifications"><Bell size={16} /></IconButton>
            <IconButton label="Capture"><MessageCircle size={16} /></IconButton>
          </div>
          <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} />
          <div class="tree-head" classList={{ hl: props.highlight === "notes" }}>
            Notes
            <IconButton label="Daily note"><NotebookPen size={13} /></IconButton>
            <IconButton label="New section"><Rows3 size={13} /></IconButton>
            <IconButton label="New folder"><FolderPlus size={13} /></IconButton>
            <IconButton label="New note"><Plus size={14} /></IconButton>
          </div>
          <div class="tree"><PageTree store={store} nav={NOOP_NAV} /></div>
        </aside>
        <main class="content">
          <div class="workspace">
            <div class="leaf main-leaf">
              <div class="tabs">
                <div class="tab-list"><div class="tab-item"><span class="tab" aria-selected="true"><span class="label">Today</span></span><span class="close"><X size={14} /></span></div></div>
                <IconButton label="New tab"><Plus size={14} /></IconButton>
              </div>
              <div class="leaf-body">
                <div class="main">
                  <div class="page">
                    <TimelineScreen store={store} nav={NOOP_NAV} at={now()} actions={timelineActions} view={timelineView()} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </main>
        <footer class="status"><span class="sync"><RefreshCw size={12} />Synced just now</span><span class="spacer" /></footer>
      </div>
    </div>
  );
}

// The member's AI work in progress, from `GET /working`: running assistant
// and workflow runs, and sessions waiting for their next run. Today's
// Working now rows, the widget and the badges on records read one shared
// copy, fetched while any of them shows. Loaded with the first of them.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { RanOn } from "./types";
import { ApiError } from "./api";
import { setWorkingOn } from "./views/task_meta";
export interface WorkItem {
  kind: "run" | "workflow" | "session" | "waiting";
  // A run's id; a waiting session's workflow id.
  id: string;
  writer: { kind: "ai" | "workflow" | "agent"; name: string | null };
  title: string;
  // When it started, or when a waiting session's next run is due.
  at: string;
  target: { kind: "task" | "note"; id: string } | null;
  ran_on: RanOn | null;
  // The agent that handed the task on (G36), with the shared plan note.
  handed_by?: { name: string; plan_id: string | null };
  run_number?: number;
  next_at?: string;
  // The summaries of the changes the run has made, oldest first.
  steps: string[];
  step_count: number;
}

interface Page { count: number; items: WorkItem[]; next: string | null }

// Polled this often while something runs, and this often while nothing does.
const BUSY_MS = 4000;
const IDLE_MS = 30_000;

const [state, setState] = createSignal<{ generation: number; count: number; items: WorkItem[]; next: string | null }>({ generation: -1, count: 0, items: [], next: null });
const [stopping, setStopping] = createSignal<ReadonlySet<string>>(new Set());

export function working(store: Store) {
  const s = state();
  return store.stale(s.generation) ? { count: 0, items: [] as WorkItem[], next: null } : s;
}

export const isStopping = (id: string) => stopping().has(id);

// The writer's name as a row shows it.
export function writerName(item: WorkItem) {
  return item.writer.name || "AI";
}

function publish(items: WorkItem[]) {
  const on = new Map<string, string>();
  for (const item of items) if (item.target && item.kind !== "waiting" && !on.has(item.target.id)) on.set(item.target.id, writerName(item));
  setWorkingOn(on);
}

export async function refreshWorking(store: Store) {
  const generation = store.generation;
  try {
    const page = await store.api.get<Page>("/working", { limit: "50" });
    if (store.stale(generation)) return;
    setState({ generation, count: page.count, items: page.items, next: page.next });
    publish(page.items);
  } catch {
    // Offline or a scoped session: the last rows stay.
  }
}

// The next page, for the full list.
export async function moreWorking(store: Store) {
  const s = state();
  if (!s.next || store.stale(s.generation)) return;
  const page = await store.api.get<Page>("/working", { limit: "50", after: s.next });
  if (store.stale(s.generation)) return;
  setState({ ...s, count: page.count, items: [...s.items, ...page.items], next: page.next });
}

// Stops a run, or a session waiting for its next run, and drops its row
// once the server has it.
export async function stopWork(store: Store, item: WorkItem) {
  setStopping((all) => new Set([...all, item.id]));
  try {
    // 404: it ended or was stopped elsewhere first, so the row goes all the same.
    await store.api.post(`/working/${item.id}/stop`).catch((e: unknown) => {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    });
    // A run this device drives stops its own loop at once.
    if (item.kind !== "waiting") void import("./device_loop").then((m) => m.stopDeviceRun(item.id));
    setState((s) => ({ ...s, count: Math.max(0, s.count - 1), items: s.items.filter((i) => i.id !== item.id) }));
    publish(state().items);
  } finally {
    setStopping((all) => new Set([...all].filter((id) => id !== item.id)));
  }
}

// Keeps the rows fresh while a caller shows them. Returns the stop.
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let watched: Store | null = null;
async function tick() {
  clearTimeout(timer);
  timer = undefined;
  if (!watched) return;
  await refreshWorking(watched);
  if (watched && !timer && document.visibilityState === "visible") timer = setTimeout(tick, state().items.length ? BUSY_MS : IDLE_MS);
}
function onVisible() {
  if (document.visibilityState === "visible") void tick();
}
export function watchWorking(store: Store): () => void {
  watchers++;
  watched = store;
  if (watchers === 1) {
    document.addEventListener("visibilitychange", onVisible);
    void tick();
  }
  return () => {
    if (--watchers > 0) return;
    document.removeEventListener("visibilitychange", onVisible);
    clearTimeout(timer);
    timer = undefined;
    watched = null;
  };
}

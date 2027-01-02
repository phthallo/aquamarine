// The member's AI work in progress, from `GET /working`: running assistant
// and workflow runs, and sessions waiting for their next run, with the last
// few runs that ended. The Working now widget and the badges on records read
// one shared copy, fetched while the widget or Today shows. Loaded with the
// first of them.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { AiAction, BrowserTask, RanOn } from "./types";
import { ApiError } from "./api";
import { refreshNeeds } from "./needs";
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
  // What a run is doing now, such as "Reading 3 notes".
  step?: string | null;
  // Only on a task in the member's own browser.
  browser?: BrowserTask | null;
}

// The newest ended run of a conversation or a session, with what all of its
// runs left; or the newest of a workflow's `runs` that left nothing, or that
// failed with the same error and left nothing.
export interface FinishedItem {
  id: string;
  // The conversation or the session, the same when it runs again. Missing
  // from an older server's answer.
  group_id?: string;
  writer: WorkItem["writer"];
  title: string;
  status: "done" | "failed" | "stopped";
  at: string;
  target: WorkItem["target"];
  workflow_id: string | null;
  // This, `asks` and `failed` are missing from an older server's answer.
  runs?: number;
  // It ended with a question that is in Needs you.
  asks?: boolean;
  // It failed, and the server runs it again within 5 minutes.
  retrying?: boolean;
  // The changes that could not be made.
  failed?: number;
  // The changes it made, those not decided yet, and how many of these are in
  // Needs you.
  made: number;
  proposed: number;
  waiting: number;
  // The cards these are on, by the id in their key. Missing from an older
  // server's answer.
  cards?: string[];
  // Those of `made` that a device has yet to save, and the changes undone and
  // dismissed. Missing from an older server's answer.
  saving?: number;
  undone?: number;
  dismissed?: number;
  // The notifications it sent the member, which `made` leaves out.
  sent: number;
  // The first not decided yet, else the first that failed, else the first made.
  change: Pick<AiAction, "tool" | "remote" | "summary"> | null;
  // The first line of a failed run's error.
  summary: string;
}

// Only the first page has `finished`, and not from an older server.
interface Page { count: number; items: WorkItem[]; next: string | null; finished?: FinishedItem[] }

// While no stream tells of changes: asked this often while something runs,
// and this often while nothing does.
const BUSY_MS = 4000;
const IDLE_MS = 30_000;
// Changes told of within this time are read with one request.
const GROUP_MS = 300;

interface State {
  store: Store | null;
  generation: number;
  // `failed`: no answer yet, and the last request for one failed.
  status: "waiting" | "failed" | "loaded";
  count: number;
  items: WorkItem[];
  next: string | null;
  finished: FinishedItem[];
}
const NONE: State = { store: null, generation: -1, status: "waiting", count: 0, items: [], next: null, finished: [] };
const [state, setState] = createSignal(NONE);
const [stopping, setStopping] = createSignal<ReadonlySet<string>>(new Set());

export function working(store: Store) {
  const s = state();
  return s.store !== store || store.stale(s.generation) ? NONE : s;
}

export const isStopping = (id: string) => stopping().has(id);

// The writer's name as a row shows it.
export function writerName(item: Pick<WorkItem, "writer">) {
  return item.writer.name || "AI";
}

// How many approvals the browser tasks wait for, which Needs you counts.
let asks = 0;

function publish(items: WorkItem[]) {
  const now = items.reduce((n, item) => n + (item.browser?.waiting.length ?? 0), 0);
  if (now !== asks && watched) void refreshNeeds(watched);
  asks = now;
  const on = new Map<string, string>();
  for (const item of items) if (item.target && item.kind !== "waiting" && !on.has(item.target.id)) on.set(item.target.id, writerName(item));
  setWorkingOn(on);
}

// Answers whether the rows are now the server's. Offline or for a scoped
// session, the last ones stay.
async function refreshWorking(store: Store) {
  const generation = store.generation;
  try {
    const page = await store.api.get<Page>("/working", { limit: "50" });
    if (store.stale(generation)) return false;
    setState({ store, generation, status: "loaded", count: page.count, items: page.items, next: page.next, finished: page.finished ?? [] });
    publish(page.items);
    return true;
  } catch {
    if (!store.stale(generation) && working(store).status !== "loaded") setState({ ...NONE, store, generation, status: "failed" });
    return false;
  }
}

// The next page, for the full list.
export async function moreWorking(store: Store) {
  const s = state();
  if (!s.next || store.stale(s.generation)) return;
  const page = await store.api.get<Page>("/working", { limit: "50", after: s.next });
  // The rows were asked again meanwhile, so this page may not follow them.
  if (state() !== s || store.stale(s.generation)) return;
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

// Keeps the rows fresh while a caller shows them: asked again when the live
// stream tells of a change, and on a timer while no stream does.
let watchers = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let grouped: ReturnType<typeof setTimeout> | undefined;
let watched: Store | null = null;
let asking = false;
let askAgain = false;

const visible = () => document.visibilityState === "visible";

// Reads the list again after it didn't load.
export const retryWorking = () => tick();

// One request at a time. A change told of during one may be missing from its
// answer, so another follows it.
async function tick() {
  clearTimeout(timer);
  askAgain = true;
  if (asking) return;
  asking = true;
  let ok = true;
  while (askAgain && watched) {
    askAgain = false;
    ok = await refreshWorking(watched);
  }
  asking = false;
  arm(ok);
}

function arm(ok = true) {
  clearTimeout(timer);
  if (!watched || !visible() || (ok && watched.live.tellsWorking)) return;
  timer = setTimeout(() => void tick(), state().items.length ? BUSY_MS : IDLE_MS);
}

function changed() {
  if (grouped || !visible()) return;
  grouped = setTimeout(() => {
    grouped = undefined;
    void tick();
  }, GROUP_MS);
}

// The stream sends no `working` for a browser task's steps, only its run.
function runChanged(id: string | null) {
  if (state().items.some((item) => item.browser && item.id === id)) changed();
}

function onVisible() {
  if (visible()) void tick();
}

// Returns the stop.
export function watchWorking(store: Store): () => void {
  watchers++;
  watched = store;
  store.workWatch = { changed, down: arm };
  store.runWatch.add(runChanged);
  if (watchers === 1) {
    document.addEventListener("visibilitychange", onVisible);
    void tick();
  }
  return () => {
    if (--watchers > 0) return;
    document.removeEventListener("visibilitychange", onVisible);
    clearTimeout(timer);
    clearTimeout(grouped);
    grouped = undefined;
    if (watched) {
      watched.workWatch = null;
      watched.runWatch.delete(runChanged);
    }
    watched = null;
  };
}

// "Done" notices from work that ends in the background, such as a workflow
// run started with Run now. While the member is in a focus session or a
// meeting they wait, and come out as one notice once neither is on, as the
// server holds notifications (docs/behaviour/shell/notifications.md).
import type { Store } from "./store";
import type { Workflow } from "./types";
import { notice } from "./notify";

interface Done { text: string; receipt: string }

const held = new WeakMap<Store, Done[]>();
const watched = new WeakSet<Store>();
// How often a held notice checks whether focus or the meeting ended, on
// top of every store change.
const CHECK_MS = 30_000;
// How often, and for how long, a started run is checked for its end.
const POLL_MS = 3000;
const POLL_FOR_MS = 10 * 60_000;

// In a focus session that hasn't run past its planned end, or in a timed
// event of today that isn't a task's block: what the server calls in focus
// or in a meeting.
export function busy(store: Store, now = Date.now()): boolean {
  const focus = store.runningFocus;
  if (focus && Date.parse(focus.started_at) + focus.planned_minutes * 60_000 > now) return true;
  return (store.today?.events ?? []).some((e) => !e.all_day && !e.task_id && Date.parse(e.starts_at) <= now && now < Date.parse(e.ends_at));
}

function release(store: Store) {
  const list = held.get(store);
  if (!list?.length || busy(store)) return;
  held.delete(store);
  if (list.length === 1) notice({ text: list[0].text, receipt: list[0].receipt });
  else notice({ text: `${list.length} runs finished`, action: { label: "Activity", run: () => { location.hash = "#/activity"; } } });
}

export function doneLater(store: Store, done: Done) {
  if (!busy(store)) return void notice(done);
  held.set(store, [...(held.get(store) ?? []), done]);
  if (watched.has(store)) return;
  watched.add(store);
  store.subscribe(() => release(store));
  setInterval(() => release(store), CHECK_MS);
}

// Waits for run `runId` of `w` to end, then says it finished; a failure
// shows at once, since it needs the member.
export async function noticeWhenDone(store: Store, w: Workflow, runId: string) {
  const until = Date.now() + POLL_FOR_MS;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const run = (await store.api.workflowRuns(w.id).catch(() => [])).find((r) => r.id === runId);
    if (!run || run.status === "running") continue;
    if (run.status === "done") doneLater(store, { text: `${w.name} finished`, receipt: `a:${runId}` });
    else if (run.status === "failed") notice({ kind: "failed", text: `${w.name} failed`, action: { label: "View", run: () => { location.hash = `#/workflows?workflow=${w.id}&run=${runId}`; } } });
    return;
  }
}

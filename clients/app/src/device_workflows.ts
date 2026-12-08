// Workflows that run on the member's devices. The server only marks one
// due; an open app with the workspace's keys claims it, decrypts the notes
// changed since its last successful run and starts the run with them. What
// the run writes to encrypted notes waits for a device to seal it, as any
// agent write does (`applyWaiting` in ai_session.ts).
import { ApiError } from "./api";
import type { Store } from "./store";
import type { DeviceNote, Workflow } from "./types";
import { notesSealed } from "./suggest_setting";

const CHECK_EVERY_MS = 15 * 60_000;
const RUN_POLL_MS = 5000;
const RUN_WAIT_MS = 10 * 60_000;
// The server takes at most this many notes in one run, each body cut to
// NOTE_CHARS and all of them together at most NOTES_CHARS.
const MAX_NOTES = 40;
const NOTE_CHARS = 20_000;
const NOTES_CHARS = 300_000;
// A workflow's first run reads the notes changed this long ago.
const FIRST_RUN_DAYS = 30;

// Cut by code point, as the server counts.
const cut = (text: string, max: number) => Array.from(text).slice(0, max).join("");
const length = (text: string) => Array.from(text).length;

export interface NotesBatch { notes: DeviceNote[]; since: string | null; through: string | null; more: boolean }

// The notes changed after `since`, oldest first, within the server's
// limits. `through` is the newest change sent, where the next run starts;
// `more` says some were left for it.
export async function notesSince(store: Store, since: string | null, now = Date.now()): Promise<NotesBatch> {
  const floor = since ? Date.parse(since) : now - FIRST_RUN_DAYS * 86_400_000;
  const changed = [...store.pages.values()]
    .filter((p) => (p.kind ?? "page") === "page" && !p.template && !p.archived_at && p.updated_at && Date.parse(p.updated_at) > floor)
    .sort((a, b) => Date.parse(a.updated_at!) - Date.parse(b.updated_at!));
  const notes: DeviceNote[] = [];
  let total = 0;
  let through: string | null = null;
  let taken = 0;
  for (const page of changed) {
    if (notes.length === MAX_NOTES) break;
    // A note deleted since the last sync is skipped.
    const loaded = await store.loadPage(page.id).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    const title = (loaded?.title ?? "").trim();
    const body = typeof loaded?.body === "string" ? cut(loaded.body.trim(), NOTE_CHARS) : "";
    const size = length(title) + length(body);
    if (body && total + size > NOTES_CHARS) break;
    taken++;
    through = page.updated_at!;
    if (!body) continue;
    total += size;
    notes.push({ id: page.id, title, body, updated_at: page.updated_at ?? null });
  }
  return { notes, since, through, more: taken < changed.length };
}

// Whether this device can run a device workflow: AI on, synced, and the
// notes key held where notes are end-to-end encrypted.
async function ready(store: Store) {
  if (!store.signedIn || !store.hasWorkspace || !store.aiEnabled || !store.syncedAt) return false;
  return !(await notesSealed(store)) || store.holdsNotesKey;
}

// Starts a device workflow's run with this device's notes. With the
// workflow claimed, the run is its due start.
export async function runOnDevice(store: Store, id: string, since: string | null) {
  const batch = await notesSince(store, since);
  const { run_id } = await store.api.runWorkflow(id, batch);
  return run_id;
}

// Whether a run starts on one of the member's devices: a live key copy on the server runs it there.
export const onDevice = (w: Workflow) => w.runs_on === "device" && !(w.key && !w.key.expired);

// "Run now". A device workflow's run gets the notes this device decrypted
// since its last successful run, and does not move where the next due run
// starts reading.
export async function startWorkflowRun(store: Store, w: Workflow) {
  if (!onDevice(w)) return (await store.api.runWorkflow(w.id)).run_id;
  return runOnDevice(store, w.id, w.last_run?.status === "done" ? w.last_run.at : null);
}

// Waits for the run to end, then seals what it wrote to encrypted notes.
async function settle(store: Store, workflowId: string, runId: string, wait: (ms: number) => Promise<void>) {
  const until = Date.now() + RUN_WAIT_MS;
  while (Date.now() < until) {
    await wait(RUN_POLL_MS);
    // A failed poll is read as still running.
    const runs = await store.api.workflowRuns(workflowId).catch(() => null);
    if (runs && runs.find((r) => r.id === runId)?.status !== "running") break;
  }
  await store.ai.applyWaiting();
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
let checking = false;

// Claims and runs each due device workflow, one at a time. A claim another
// device won first is skipped.
export async function runDueWorkflows(store: Store, wait = sleep) {
  if (checking || !(await ready(store))) return;
  checking = true;
  const generation = store.generation;
  try {
    for (const due of await store.api.dueWorkflows()) {
      if (store.stale(generation)) return;
      let since: string | null;
      try {
        ({ since } = await store.api.claimWorkflow(due.id));
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) continue;
        throw e;
      }
      const run = await runOnDevice(store, due.id, since);
      await settle(store, due.id, run, wait);
    }
  } catch {
    // The claim lapses and the next check, here or on another device, tries again.
  } finally {
    checking = false;
  }
}

// On a workspace's first sync and every 15 minutes while the app is open.
export function watchDeviceWorkflows(store: Store) {
  let checked: string | null = null;
  store.subscribe(() => {
    if (!store.syncedAt || checked === store.accountId) return;
    checked = store.accountId;
    void runDueWorkflows(store);
  });
  setInterval(() => void runDueWorkflows(store), CHECK_EVERY_MS);
}

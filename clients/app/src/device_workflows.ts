// Workflows that run on the member's devices. The server only marks one
// due; an open app with the workspace's keys claims it, decrypts the notes
// changed since its last successful run and starts the run with them. What
// the run writes to encrypted notes waits for a device to seal it, as any
// agent write does (`applyWaiting` in ai_session.ts). A workflow with a key
// copy is offered to devices first; the server runs it with the copy when
// none claims it (see `routes/workflows.rs` on the server).
import { ApiError } from "./api";
import { hostFor } from "./extensions/hosts";
import type { Store } from "./store";
import type { DeviceContext, DeviceContextReach, DeviceNote, Workflow } from "./types";
import { notesSealed } from "./suggest_setting";
import { inTauri } from "./platform";
import { askForCopies } from "./workflow_fallback";

// The desktop app also runs in the tray with no window open, so it checks
// often enough to claim a run before the server's 10 minutes pass.
const DESKTOP_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 15 * 60_000;
const RUN_POLL_MS = 5000;
const RUN_WAIT_MS = 10 * 60_000;
// The server takes at most this many notes in one run, each body cut to
// NOTE_CHARS and all of them together at most NOTES_CHARS.
const MAX_NOTES = 40;
const NOTE_CHARS = 20_000;
const NOTES_CHARS = 300_000;
// What an extension workflow's run is sent besides the changed notes, apart
// from their limits: at most CONTEXT_NOTES notes, each cut to NOTE_CHARS,
// and CONTEXT_CHARS in all with the people's names and `close`.
const CONTEXT_NOTES = 40;
const CONTEXT_CHARS = 100_000;
const TITLE_CHARS = 400;
const MAX_PEOPLE = 500;
const NAME_CHARS = 200;
// A workflow's first run reads the notes changed this long ago, and at
// least the MAX_NOTES changed most recently, so that older notes feed it too.
const FIRST_RUN_DAYS = 30;

// Cut by code point, as the server counts.
const cut = (text: string, max: number) => Array.from(text).slice(0, max).join("");
const length = (text: string) => Array.from(text).length;

export interface NotesBatch { notes: DeviceNote[]; since: string | null; through: string | null; more: boolean }

// The notes changed after `since`, oldest first, within the server's
// limits. `through` is the newest change sent, where the next run starts;
// `more` says some were left for it.
export async function notesSince(store: Store, since: string | null, now = Date.now()): Promise<NotesBatch> {
  const notesByAge = [...store.pages.values()]
    .filter((p) => (p.kind ?? "page") === "page" && !p.template && !p.archived_at && p.updated_at && !Number.isNaN(Date.parse(p.updated_at)))
    .sort((a, b) => Date.parse(a.updated_at!) - Date.parse(b.updated_at!));
  let floor: number;
  if (since) {
    floor = Date.parse(since);
  } else {
    const recent = notesByAge[notesByAge.length - MAX_NOTES];
    floor = recent ? Math.min(now - FIRST_RUN_DAYS * 86_400_000, Date.parse(recent.updated_at!) - 1) : -Infinity;
  }
  const changed = notesByAge.filter((p) => Date.parse(p.updated_at!) > floor);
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

// The text an extension workflow's run cannot read on the server, decrypted
// here: the notes tagged with the extension's id, newest first, and People's
// people, those close to the member first. Each is sent only as far as the
// server's `reach` says the run's tools go, and only while it is end-to-end
// encrypted. One that does not fit is left out, so the run cannot change it.
export async function deviceContext(store: Store, reach: DeviceContextReach | null | undefined): Promise<DeviceContext | undefined> {
  if (!reach) return undefined;
  const context: DeviceContext = {};
  let total = 0;
  if (reach.notes && (await notesSealed(store))) {
    const tag = reach.extension.toLowerCase();
    const tagged = [...store.pages.values()]
      .filter((p) => (p.kind ?? "page") === "page" && !p.template && !p.archived_at && (p.tags ?? []).some((t) => t.toLowerCase() === tag))
      .sort((a, b) => Date.parse(b.updated_at ?? "") - Date.parse(a.updated_at ?? ""));
    const notes: NonNullable<DeviceContext["notes"]> = [];
    for (const page of tagged) {
      if (notes.length === CONTEXT_NOTES) break;
      const loaded = await store.loadPage(page.id).catch(() => null);
      // Without the time it was saved, a change made from it could not be checked when accepted.
      const updatedAt = loaded?.updated_at;
      if (typeof loaded?.body !== "string" || !updatedAt) continue;
      const title = cut((loaded.title ?? "").trim(), TITLE_CHARS);
      const whole = loaded.body.trim();
      const body = cut(whole, NOTE_CHARS);
      const size = length(title) + length(body);
      if (total + size > CONTEXT_CHARS) continue;
      total += size;
      notes.push({ id: page.id, title, body, cut: body.length < whole.length, updated_at: updatedAt });
    }
    if (notes.length) context.notes = notes;
  }
  if (reach.people) {
    const people = await hostFor(store)?.sealedPeople().catch(() => null);
    if (people) {
      const sent: NonNullable<DeviceContext["people"]> = [];
      for (const person of [...people].sort((a, b) => Number(!!b.close) - Number(!!a.close))) {
        const name = cut(person.name, NAME_CHARS);
        const size = length(name) + length(JSON.stringify(person.close));
        if (sent.length === MAX_PEOPLE || total + size > CONTEXT_CHARS) break;
        total += size;
        sent.push({ ...person, name });
      }
      context.people = sent;
    }
  }
  return context.notes || context.people ? context : undefined;
}

// Whether this device can run a device workflow: AI on, synced, and the
// notes key held where notes are end-to-end encrypted.
async function ready(store: Store) {
  if (!store.signedIn || !store.hasWorkspace || !store.aiEnabled || !store.syncedAt) return false;
  return !(await notesSealed(store)) || store.holdsNotesKey;
}

// Starts a device workflow's run with this device's notes, and for an
// extension's workflow the context its tools reach. With the workflow
// claimed, the run is its due start.
export async function runOnDevice(store: Store, id: string, since: string | null, reach?: DeviceContextReach | null) {
  const batch = await notesSince(store, since);
  const context = await deviceContext(store, reach);
  const { run_id } = await store.api.runWorkflow(id, context ? { ...batch, context } : batch);
  return run_id;
}

// Whether a run starts on one of the member's devices.
export const onDevice = (w: Workflow) => w.runs_on === "device";

// "Run now". A device workflow's run gets the notes this device decrypted
// since its last successful run, and does not move where the next due run
// starts reading.
// A device that can't decrypt the notes leaves a workflow with a live key
// copy to the server.
export async function startWorkflowRun(store: Store, w: Workflow) {
  const keyed = !!w.key && !w.key.expired;
  if (!onDevice(w) || (keyed && (await notesSealed(store)) && !store.holdsNotesKey)) return (await store.api.runWorkflow(w.id)).run_id;
  return runOnDevice(store, w.id, w.last_run?.status === "done" ? w.last_run.at : null, w.device_context);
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
      let claim: Awaited<ReturnType<typeof store.api.claimWorkflow>>;
      try {
        claim = await store.api.claimWorkflow(due.id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) continue;
        throw e;
      }
      const run = await runOnDevice(store, due.id, claim.since, claim.device_context);
      await settle(store, due.id, run, wait);
    }
  } catch {
    // The claim lapses and the next check, here or on another device, tries again.
  } finally {
    checking = false;
  }
}

// On a workspace's first sync, then every minute on the desktop and every
// 15 minutes in a browser. The capabilities go once per session and
// workspace, and again when whether this device can take a run changes.
export function watchDeviceWorkflows(store: Store) {
  let checked: string | null = null;
  let seen: string | null = null;
  let sent: string | null = null;
  // Tells the server whether this session can take a device run. An older
  // server has no such route.
  async function report() {
    const session = `${store.token}|${store.accountId}`;
    const runs = await ready(store);
    if (sent === `${session}|${runs}`) return;
    sent = `${session}|${runs}`;
    const desktop = inTauri();
    await store.api.reportCapabilities({ runs_workflows: runs, background: desktop, platform: desktop ? "desktop" : "browser" }).catch(() => {});
  }
  store.subscribe(() => {
    if (!store.syncedAt) return;
    // Cheap to read on every change; `ready` itself may load the keys.
    const state = `${store.token}|${store.accountId}|${store.aiEnabled}|${store.holdsNotesKey}`;
    if (seen !== state) {
      seen = state;
      void report();
    }
    if (checked === store.accountId) return;
    checked = store.accountId;
    void runDueWorkflows(store);
    if (inTauri()) void askForCopies(store);
  });
  setInterval(() => void runDueWorkflows(store), inTauri() ? DESKTOP_CHECK_MS : CHECK_EVERY_MS);
}

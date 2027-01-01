// The notes agents' rule passes where notes are end-to-end encrypted: the
// server starts each at its time and leaves it for a device that can read the
// notes (routes/ai/device_passes.rs). The rules are the server's own, built
// as WebAssembly. What they find is sealed and sent once, for the first
// device that has it, and then waits or is saved as anywhere else.
import { ApiError } from "./api";
import { keysFor } from "./collection_keys";
import type { Sealing } from "./sealing";
import { isLocal, type Store } from "./store";
import type { AiAction, DueWorkflow, Page } from "./types";
import { isNote } from "./page_kind";
import { derivedFields } from "./markdown";
import { titleDay } from "./format";
import { dayOf } from "./zone";
import { nextTask } from "./next_task";
import { wasRefused } from "./sealed_corrections";
import { runsCall, runsJson } from "./wasm_runs";

export type Pass = NonNullable<DueWorkflow["pass"]>;
interface Proposal { tool: string; args: Record<string, unknown>; summary: string; may_save: boolean }

// The runs whose notes this device has looked at, so that one that found
// nothing, which the server is not told of, is not looked at again.
const KEY = "aquamarine.passes-had";
const KEPT = 50;
const READ_AT_ONCE = 200;
// The server's limits on one change, on their number and, with room for the
// rest of each, on the request (sealed_changes.rs, device_passes.rs).
const CHANGE_CHARS = 128 * 1024;
const CHANGES = 2_000;
const CHANGES_CHARS = 6 * 1024 * 1024;
export function hadPasses(): string[] {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
function had(run: string) {
  try { localStorage.setItem(KEY, JSON.stringify([...hadPasses(), run].slice(-KEPT))); } catch { /* storage unavailable */ }
}

// A time as chrono reads one without a zone, in UTC.
const instant = (at: string | number | undefined) => new Date(at ?? 0).toISOString().slice(0, 23);

function folderPaths(pages: Map<string, Page>): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  for (const folder of pages.values()) {
    if (isNote(folder) || folder.archived_at || folder.kind === "canvas") continue;
    const path: string[] = [];
    for (let p: Page | undefined = folder; p && path.length < 32; p = p.parent_id ? pages.get(p.parent_id) : undefined) path.unshift(p.title);
    paths[folder.id] = path;
  }
  return paths;
}

// The records of People, with what is encrypted opened here. None where the
// member can't read People, or it is encrypted and this device has no key for it.
async function people(store: Store) {
  const keys = keysFor(store);
  try {
    const rows = await keys.openAll(await keys.readAll(store.api, "people", "people"));
    return rows.map(({ id, data }) => ({ id, data }));
  } catch (e) {
    // Read again at the next check.
    if (e instanceof ApiError && e.status !== 404 && e.status !== 403) throw e;
    return [];
  }
}

// What the pass proposes over the notes of this device.
async function findings(store: Store, due: DueWorkflow, pass: Pass): Promise<Proposal[]> {
  const zone = store.timezone;
  const notes = [];
  const templates: string[] = [];
  let read = 0;
  for (const page of [...store.pages.values()]) {
    // Lets the page draw between.
    if (++read % READ_AT_ONCE === 0) await new Promise<void>((done) => nextTask(done));
    if (!isNote(page) || page.archived_at || page.draft || page.locked || typeof page.body !== "string") continue;
    if (page.template) { templates.push(page.body); continue; }
    if (isLocal(page.id)) continue;
    const { links, aliases, date } = derivedFields(page.body);
    const title = page.title.trim();
    const day = date && titleDay(date) ? date : titleDay(title) ? title : null;
    notes.push({
      id: page.id, title: page.title, body: page.body, aliases, link_titles: links, folder: page.parent_id ?? null,
      note_date: day, written_on: day ?? pass.written?.[page.id] ?? null,
      updated_on: dayOf(new Date(page.updated_at ?? 0), zone), updated_at: instant(page.updated_at)
    });
  }
  const links = pass.tool === "notes_garden_links";
  const projects = links ? store.projectList.map((p) => ({ id: p.id, name: p.name, other_names: p.other_names ?? [], note: p.page_id ?? null, at: p.updated_at ?? "" })) : [];
  projects.sort((a, b) => b.at.localeCompare(a.at));
  const known = links ? await people(store) : [];
  const now = new Date();
  const opened = {
    now: instant(now.getTime()), today: dayOf(now, zone), since: instant(due.since ?? undefined), notes, templates,
    unsorted: pass.unsorted ?? [], busy: pass.busy ?? [], markdown: store.preferences.link_style === "markdown", paths: folderPaths(store.pages),
    people: known, projects,
    earlier: pass.earlier.map(({ tool, arguments: args, waiting, at }) => ({ tool, arguments: args, waiting, at: instant(at) }))
  };
  return JSON.parse(await runsCall("note_pass", pass.tool, runsJson(opened)));
}

async function sealed(sealing: Sealing, { tool, args, summary, may_save }: Proposal) {
  const { id, parent_id, template: _template, ...text } = args;
  const key = crypto.randomUUID();
  const { ciphertext, key_version } = await sealing.wrapped(key, { arguments: text, summary });
  return {
    tool, may_save, page_id: (id as string | undefined) ?? null, parent_id: (parent_id as string | undefined) ?? null,
    sealed: { id: key, ciphertext, key_version }
  };
}

// Runs the pass, and sends what it found.
export async function runPass(store: Store, due: DueWorkflow, pass: Pass) {
  // A change made before that this device can't open: it could be proposed
  // twice. Tried again once the key is here.
  if (pass.earlier.some((e) => e.locked)) return;
  const { api, generation } = store;
  if (!(await store.everyNoteOpen()) || store.stale(generation)) return;
  const found = [];
  for (const one of await findings(store, due, pass)) {
    // The server can't read what the member refused of such a change.
    if (!(await wasRefused(store, { tool: one.tool, arguments: one.args, summary: one.summary }, ""))) found.push(one);
  }
  if (store.stale(generation)) return;
  if (!found.length) { had(pass.run_id); return; }
  const changes = [];
  let size = 0;
  for (const one of found) {
    const change = await sealed(api.sealing!, one);
    const chars = change.sealed.ciphertext.length;
    // Such as one in a line that holds a whole file.
    if (chars > CHANGE_CHARS) continue;
    if (changes.length === CHANGES || (size += chars) > CHANGES_CHARS) break;
    changes.push(change);
  }
  if (!changes.length) { had(pass.run_id); return; }
  let taken: { actions: AiAction[]; save: string[] };
  try {
    taken = await api.post(`/ai/runs/${pass.run_id}/sealed_changes`, { earlier: pass.earlier.length, changes });
  } catch (e) {
    // Another device was first, or the server would refuse the same again.
    if (e instanceof ApiError && (e.data?.code === "taken" || e.status === 413 || e.status === 422)) had(pass.run_id);
    throw e;
  }
  had(pass.run_id);
  if (store.stale(generation)) return;
  const save = new Set(taken.save);
  for (const action of taken.actions) {
    if (!save.has(action.id)) continue;
    // One that can't be saved now, such as while its note is open here,
    // waits for `applyWaiting`.
    await store.ai.accept(action, [], true).catch(() => {});
    if (store.stale(generation)) return;
  }
  await store.ai.loadProposals(true);
}

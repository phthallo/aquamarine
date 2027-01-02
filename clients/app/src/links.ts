// Links between records, each written "<extension>/<record id>". The app's
// own notes, tasks, events, projects and routines use the extension id
// "aquamarine", which no extension may take: "aquamarine/note-<id>",
// "aquamarine/task-<id>", "aquamarine/event-<id>", "aquamarine/project-<id>",
// "aquamarine/routine-<id>".
import { kept } from "./kept";
import type { Store } from "./store";
import { noteTitle } from "./format";
import { hostFor } from "./extensions/hosts";
import { parseCoreRef, type CoreKind } from "./references";
import { ApiError } from "./api";
import { dateOrder, datePhrases } from "./date_phrases";
import { wasmReady } from "./wasm";

export { parseAnyRef, parseCoreRef, type AnyRef, type CoreKind } from "./references";

export const CORE_ICONS: Record<CoreKind, string> = { note: "file", task: "circle-dashed", event: "calendar", project: "folder", routine: "refresh" };

// The icon of a task is its tick as its row shows it, while this device has
// the task; of any other record, its kind's.
export function coreIcon(store: Store, kind: CoreKind, id: string): string {
  const status = kind === "task" ? store.tasks.get(kept(id))?.status : undefined;
  return !status ? CORE_ICONS[kind] : status === "done" ? "circle-check" : status === "wont_do" ? "circle-x" : "circle";
}

// A record that links to another. `kind` "record" is an extension's. `through`
// is what both hold, for one that is connected only so.
export interface Backlink { ref: string; label: string; kind: CoreKind | "workflow" | "record"; through?: string | undefined }

// The current title of a note, task, event, project or routine, or null when
// it is gone or its text is encrypted under a key this device lacks.
export async function coreLabel(store: Store, kind: CoreKind, id: string): Promise<string | null> {
  if (kind === "note") {
    const page = store.pages.get(id);
    return page && !page.archived_at ? noteTitle(page) : null;
  }
  if (kind === "task") {
    const task = store.tasks.get(id) ?? await fetched(`task-${id}`, () => store.api.task(id));
    return task?.title || null;
  }
  if (kind === "project") {
    const project = store.projects.get(id) ?? await fetched(`project-${id}`, () => store.api.project(id));
    return project?.name || null;
  }
  if (kind === "routine") {
    const routine = store.routines.get(id) ?? await fetched(`routine-${id}`, () => store.api.routine(id));
    return routine?.name || null;
  }
  const event = store.cachedEvents().find((e) => e.id === id) ?? await fetched(`event-${id}`, () => store.api.event(id));
  return event?.title || null;
}

// Records the server answered 404 for. A note that still links a deleted
// one would otherwise ask for it again on every render.
const gone = new Set<string>();

async function fetched<T>(key: string, load: () => Promise<T>): Promise<T | null> {
  if (gone.has(key)) return null;
  try {
    return await load();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) gone.add(key);
    return null;
  }
}

// What a reference pill shows: the record's current name, after the icon
// of its claim when it has one, else after its prefix. A link to a task or
// event that holds a day or time keeps its own words, as the title rarely has
// the day. Null when the record cannot be read.
export async function referencePill(store: Store, extensionId: string, recordId: string, saved: string): Promise<Pill | null> {
  recordId = kept(recordId);
  const core = parseCoreRef(`${extensionId}/${recordId}`);
  const label = core
    ? await coreLabel(store, core.kind, core.id).catch(() => null)
    : await hostFor(store)?.currentReferenceLabel(extensionId, recordId, saved).catch(() => null);
  if (label == null) return null;
  const own = (core?.kind === "task" || core?.kind === "event") && await holdsDay(store, saved);
  return savedPill(store, extensionId, recordId, own ? saved : label);
}

async function holdsDay(store: Store, text: string) {
  if (!text) return false;
  await wasmReady.catch(() => {});
  return datePhrases(text, undefined, dateOrder(store.pref("date_format"))).length > 0;
}

// A pill from a label alone, such as the one saved in the note, to show
// before the record's current name is read.
export function savedPill(store: Store, extensionId: string, recordId: string, label: string): Pill {
  const core = parseCoreRef(`${extensionId}/${recordId}`);
  if (core) return { text: label, icon: coreIcon(store, core.kind, core.id) };
  const claim = hostFor(store)?.referenceFor(extensionId, label);
  return claim?.icon && label.startsWith(claim.prefix) ? { text: label.slice(claim.prefix.length), icon: claim.icon } : { text: label, icon: null };
}

export interface Pill { text: string; icon: string | null }

// What links to a record. `more` counts those left off a long list.
export interface Linked { links: Backlink[]; more: number }

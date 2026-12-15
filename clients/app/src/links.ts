// Links between records, each written "<extension>/<record id>". The app's
// own notes, tasks, events, projects and routines use the extension id
// "aquamarine", which no extension may take: "aquamarine/note-<id>",
// "aquamarine/task-<id>", "aquamarine/event-<id>", "aquamarine/project-<id>",
// "aquamarine/routine-<id>".
import type { Store } from "./store";
import type { Page } from "./types";
import { noteTitle } from "./format";
import { hostFor, type ReferenceEntry, type ReferenceMatch } from "./extensions/host";
import { parseReference, referencesIn } from "./references";
import { keysFor } from "./collection_keys";
import { linkIndexFor } from "./link_index";
import { ApiError } from "./api";

export const CORE = "aquamarine";
export type CoreKind = "note" | "task" | "event" | "project" | "routine";
const CORE_REF = /^aquamarine\/(note|task|event|project|routine)-([\w-]{1,57})$/;
const CORE_ICONS: Record<CoreKind, string> = { note: "file", task: "check-square", event: "calendar", project: "folder", routine: "refresh" };
const SUGGESTIONS = 8;

export function coreRef(kind: CoreKind, id: string) {
  return `${CORE}/${kind}-${id}`;
}

export function parseCoreRef(ref: string): { kind: CoreKind; id: string } | null {
  const m = CORE_REF.exec(ref);
  return m ? { kind: m[1] as CoreKind, id: m[2] } : null;
}

// The record an `aquamarine:` href names; `core` is set when it is the
// app's own note, task, event, project or routine.
export interface AnyRef { extensionId: string; recordId: string; core: { kind: CoreKind; id: string } | null }

export function parseAnyRef(href: string): AnyRef | null {
  const ref = parseReference(href);
  return ref && { ...ref, core: parseCoreRef(`${ref.extensionId}/${ref.recordId}`) };
}

// A record that links to another. `kind` "record" is an extension's.
// Projects and routines hold no links, so they never link to a record.
export interface Backlink { ref: string; label: string; kind: Exclude<CoreKind, "project" | "routine"> | "record" }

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

// The app's own claims, so "note:", "task:" and "event:" in a note pick a
// note, task or event. They have no prefix character.
export const CORE_CLAIMS: ReferenceEntry[] = ([["note", "Notes"], ["task", "Tasks"], ["event", "Calendar"]] as const)
  .map(([kind, name]) => ({ prefix: "", keyword: kind, icon: CORE_ICONS[kind], collection: kind, title: "title", subtitle: null, view: "", extensionId: CORE, extensionName: name }));

// Notes, tasks or events whose title matches `query`, for the note picker,
// with ids written as "<kind>-<id>". `pageId` is the note being edited,
// which is not offered.
export function coreMatches(store: Store, kind: CoreKind, query: string, pageId: string | null = null): ReferenceMatch[] {
  return coreOfKind(store, kind, query)
    .filter((s) => kind !== "note" || s.id !== pageId)
    .slice(0, SUGGESTIONS).map((s) => ({ id: `${kind}-${s.id}`, title: s.label, subtitle: null }));
}

// The name a note saves for a record of `claim`. A link's label is stored
// with the note, so when the record's collection is encrypted and notes are
// not, the note keeps the kind of record instead of its name. The pill still
// shows the current name.
export async function savedName(store: Store, claim: ReferenceEntry): Promise<string | null> {
  const collection = claim.extensionId === CORE ? (claim.keyword === "event" ? "calendar_events" : null) : claim.collection;
  if (!collection) return null;
  const keys = keysFor(store);
  const kind = claim.extensionId === CORE ? "Event" : claim.extensionName;
  try { await keys.ready(); } catch { return kind; }
  return keys.encrypted(claim.extensionId, collection) && !keys.encrypted(CORE, "pages") ? kind : null;
}

// What a reference pill shows: the record's current name, after the icon
// of its claim when it has one, else after its prefix. Null when the record
// cannot be read.
export async function referencePill(store: Store, extensionId: string, recordId: string, saved: string): Promise<Pill | null> {
  const core = parseCoreRef(`${extensionId}/${recordId}`);
  const label = core
    ? await coreLabel(store, core.kind, core.id).catch(() => null)
    : await hostFor(store)?.currentReferenceLabel(extensionId, recordId, saved).catch(() => null);
  return label == null ? null : savedPill(store, extensionId, recordId, label);
}

// A pill from a label alone, such as the one saved in the note, to show
// before the record's current name is read.
export function savedPill(store: Store, extensionId: string, recordId: string, label: string): Pill {
  const core = parseCoreRef(`${extensionId}/${recordId}`);
  if (core) return { text: label, icon: CORE_ICONS[core.kind] };
  const claim = hostFor(store)?.referenceFor(extensionId, label);
  return claim?.icon && label.startsWith(claim.prefix) ? { text: label.slice(claim.prefix.length), icon: claim.icon } : { text: label, icon: null };
}

// The pill of any linked record, as "<extension>/<record id>".
export function linkPill(store: Store, ref: string): Promise<Pill | null> {
  const slash = ref.indexOf("/");
  return slash < 0 ? Promise.resolve(null) : referencePill(store, ref.slice(0, slash), ref.slice(slash + 1), "");
}

export interface Pill { text: string; icon: string | null }

// Notes, tasks, events, projects and routines on this device whose title
// matches `text`, to link. Events are only those of the days last shown.
export function coreSuggestions(store: Store, text: string, exclude: string[]) {
  return (["note", "task", "event", "project", "routine"] as const)
    .flatMap((kind) => coreOfKind(store, kind, text).map((s) => ({ value: coreRef(kind, s.id), label: s.label, icon: CORE_ICONS[kind] })))
    .filter((s) => !exclude.includes(s.value)).slice(0, SUGGESTIONS);
}

function coreOfKind(store: Store, kind: CoreKind, text: string): { id: string; label: string }[] {
  const needle = text.trim().toLowerCase();
  const hit = (title: string | null | undefined): title is string => !!title && (!needle || title.toLowerCase().includes(needle));
  if (kind === "note") return store.pageList.filter((p) => (p.kind ?? "page") === "page" && !p.archived_at && (hit(p.title) || hit(noteTitle(p)))).map((p) => ({ id: p.id, label: noteTitle(p) }));
  if (kind === "task") return [...store.tasks.values()].filter((t) => t.status !== "done" && hit(t.title)).map((t) => ({ id: t.id, label: t.title }));
  if (kind === "project") return store.projectList.filter((p) => hit(p.name)).map((p) => ({ id: p.id, label: p.name }));
  if (kind === "routine") return store.routineList.filter((r) => hit(r.name)).map((r) => ({ id: r.id, label: r.name }));
  return store.cachedEvents().filter((e) => hit(e.title)).map((e) => ({ id: e.id, label: e.title }));
}

// Notes that link `ref`: the server finds them in the bodies it can read,
// this device in the encrypted bodies it decrypted.
export async function notesLinking(store: Store, ref: string): Promise<Page[]> {
  const found = await store.api.pagesReferring(ref);
  const seen = new Set(found.map((p) => p.id));
  const local = store.pageList.filter((p) => !seen.has(p.id) && !p.archived_at && typeof p.body === "string" && referencesIn(p.body).includes(ref));
  return [...local, ...found].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
}

// Encrypted events that link `ref`, from this device's index of them.
async function sealedEventsLinking(store: Store, ref: string): Promise<Backlink[]> {
  const keys = keysFor(store);
  try { await keys.ready(); } catch { return []; }
  if (!keys.encrypted(CORE, "calendar_events")) return [];
  const found = await linkIndexFor(store).linking({
    key: "aquamarine/calendar_events",
    api: store.api,
    path: `/extensions/${CORE}/encryption/calendar_events/records`,
    extensionId: CORE,
    collection: "calendar_events",
    keys,
    entry: (id, data) => {
      const refs = data.record_refs;
      const title = typeof data.title === "string" ? data.title : "";
      return title ? { refs: typeof refs === "string" ? refs.split(",").filter(Boolean) : [], target: coreRef("event", id), label: title } : null;
    }
  }, ref);
  return found.map((e) => ({ ref: e.target, label: e.label, kind: "event" as const }));
}

// Everything that links `ref`: notes, tasks, events and the records of
// extensions that declare `links`. Null when none of them could be read.
// `onPart` gets the list found so far each time one kind of record answers,
// so a list can show before the slow parts finish.
export async function linkedFrom(store: Store, ref: string, onPart?: (links: Backlink[]) => void): Promise<Backlink[] | null> {
  const host = hostFor(store);
  const parts: Promise<Backlink[]>[] = [
    notesLinking(store, ref).then((notes) => notes.map((p) => ({ ref: coreRef("note", p.id), label: noteTitle(p), kind: "note" as const }))),
    store.api.tasksLinking(ref).then((tasks) => tasks.map((t) => ({ ref: coreRef("task", t.id), label: t.title, kind: "task" as const }))),
    store.api.eventsLinking(ref).then((events) => events.filter((e) => e.title).map((e) => ({ ref: coreRef("event", e.id), label: e.title, kind: "event" as const }))),
    sealedEventsLinking(store, ref),
    host ? host.recordsLinking(ref) : Promise.resolve([])
  ];
  const found: (Backlink[] | null | undefined)[] = parts.map(() => undefined);
  const list = () => {
    const seen = new Set<string>();
    return found.flatMap((f) => f || []).filter((l) => l.ref !== ref && !seen.has(`${l.ref} ${l.label}`) && seen.add(`${l.ref} ${l.label}`));
  };
  await Promise.all(parts.map((part, i) => part.then((links) => links, () => null).then((links) => {
    found[i] = links;
    if (links?.length) onPart?.(list());
  })));
  return found.every((f) => f === null) ? null : list();
}

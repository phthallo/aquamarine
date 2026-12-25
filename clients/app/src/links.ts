// Links between records, each written "<extension>/<record id>". The app's
// own notes, tasks, events, projects and routines use the extension id
// "aquamarine", which no extension may take: "aquamarine/note-<id>",
// "aquamarine/task-<id>", "aquamarine/event-<id>", "aquamarine/project-<id>",
// "aquamarine/routine-<id>".
import type { Store } from "./store";
import type { Page } from "./types";
import { noteTitle } from "./format";
import { hostFor } from "./extensions/hosts";
import type { ReferenceEntry, ReferenceMatch } from "./extensions/host";
import { parseCoreRef, referencesIn, type CoreKind } from "./references";
import { keysFor } from "./collection_keys";
import { linkIndexFor } from "./link_index";
import { ApiError, type Connections } from "./api";
import { isClosed } from "./task_status";
import { dateOrder, datePhrases } from "./date_phrases";
import { wasmReady } from "./wasm";

export { parseAnyRef, parseCoreRef, type AnyRef, type CoreKind } from "./references";

export const CORE = "aquamarine";
const SUGGESTIONS = 8;

interface Titled { id: string; label: string }

interface KindRow {
  icon: string;
  // What a record is called beside its title.
  word: string;
  // The current title, or null when the record is gone.
  title(store: Store, id: string): string | null | undefined | Promise<string | null | undefined>;
  // The records on this device that a link may be made to, by title.
  matching(store: Store, hit: (title: string | null | undefined) => boolean): Titled[];
}

// The app's own kinds of record, in the order suggestions list them.
const KINDS: Record<CoreKind, KindRow> = {
  note: {
    icon: "file",
    word: "Note",
    title: (store, id) => {
      const page = store.pages.get(id);
      return page && !page.archived_at ? noteTitle(page) : null;
    },
    matching: (store, hit) => store.pageList.filter((p) => (p.kind ?? "page") === "page" && !p.archived_at && (hit(p.title) || hit(noteTitle(p)))).map((p) => ({ id: p.id, label: noteTitle(p) }))
  },
  task: {
    icon: "check-square",
    word: "Task",
    title: async (store, id) => (store.tasks.get(id) ?? await fetched(`task-${id}`, () => store.api.task(id)))?.title,
    matching: (store, hit) => [...store.tasks.values()].filter((t) => !isClosed(t) && hit(t.title)).map((t) => ({ id: t.id, label: t.title }))
  },
  event: {
    icon: "calendar",
    word: "Event",
    title: async (store, id) => (store.cachedEvents().find((e) => e.id === id) ?? await fetched(`event-${id}`, () => store.api.event(id)))?.title,
    // Only those of the days last shown.
    matching: (store, hit) => store.cachedEvents().filter((e) => hit(e.title)).map((e) => ({ id: e.id, label: e.title }))
  },
  project: {
    icon: "folder",
    word: "Project",
    title: async (store, id) => (store.projects.get(id) ?? await fetched(`project-${id}`, () => store.api.project(id)))?.name,
    matching: (store, hit) => store.projectList.filter((p) => hit(p.name)).map((p) => ({ id: p.id, label: p.name }))
  },
  routine: {
    icon: "refresh",
    word: "Routine",
    title: async (store, id) => (store.routines.get(id) ?? await fetched(`routine-${id}`, () => store.api.routine(id)))?.name,
    matching: (store, hit) => store.routineList.filter((r) => hit(r.name)).map((r) => ({ id: r.id, label: r.name }))
  }
};

export function coreRef(kind: CoreKind, id: string) {
  return `${CORE}/${kind}-${id}`;
}

// A record that links to another. `kind` "record" is an extension's.
export interface Backlink { ref: string; label: string; kind: CoreKind | "record" }

// What each kind is called beside its title; an extension's record needs no name.
export const linkWord = (kind: Backlink["kind"]) => (kind === "record" ? "" : KINDS[kind].word);

// The current title of a note, task, event, project or routine, or null when
// it is gone or its text is encrypted under a key this device lacks.
export async function coreLabel(store: Store, kind: CoreKind, id: string): Promise<string | null> {
  return (await KINDS[kind].title(store, id)) || null;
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
  .map(([kind, name]) => ({ prefix: "", keyword: kind, icon: KINDS[kind].icon, collection: kind, title: "title", subtitle: null, view: "", extensionId: CORE, extensionName: name }));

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
// of its claim when it has one, else after its prefix. A link to a task or
// event that holds a day or time keeps its own words, as the title rarely has
// the day. Null when the record cannot be read.
export async function referencePill(store: Store, extensionId: string, recordId: string, saved: string): Promise<Pill | null> {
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
  if (core) return { text: label, icon: KINDS[core.kind].icon };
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
// matches `text`, to link.
export function coreSuggestions(store: Store, text: string, exclude: string[]) {
  return (Object.keys(KINDS) as CoreKind[])
    .flatMap((kind) => coreOfKind(store, kind, text).map((s) => ({ value: coreRef(kind, s.id), label: s.label, icon: KINDS[kind].icon })))
    .filter((s) => !exclude.includes(s.value)).slice(0, SUGGESTIONS);
}

function coreOfKind(store: Store, kind: CoreKind, text: string): Titled[] {
  const needle = text.trim().toLowerCase();
  return KINDS[kind].matching(store, (title) => !!title && (!needle || title.toLowerCase().includes(needle)));
}

// Notes that link `ref`: the server finds them in the bodies it can read,
// this device in the encrypted bodies it decrypted.
export async function notesLinking(store: Store, ref: string): Promise<Page[]> {
  const found = await store.api.pagesReferring(ref);
  const seen = new Set(found.map((p) => p.id));
  return [...notesHere(store, ref).filter((p) => !seen.has(p.id)), ...found].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
}

// Notes that link `ref` in the bodies this device holds.
function notesHere(store: Store, ref: string): Page[] {
  return store.pageList.filter((p) => !p.archived_at && typeof p.body === "string" && referencesIn(p.body).includes(ref));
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

// What links to a record. `more` counts those left off a long list.
export interface Linked { links: Backlink[]; more: number }

const asking = new WeakMap<Store, Map<string, Promise<Linked>>>();

// What the server finds in the text it can read. Two screens that ask about
// the same record at once share one request.
function serverLinking(store: Store, ref: string): Promise<Linked> {
  let asked = asking.get(store);
  if (!asked) asking.set(store, (asked = new Map()));
  // Another workspace gets its own answer.
  const key = `${store.accountId} ${ref}`;
  const running = asked.get(key);
  if (running) return running;
  const answer = store.api.linking(ref).then(
    (found) => fromServer(store, found),
    // A record this device made that the server doesn't have yet.
    (e) => { if (e instanceof ApiError && e.status === 404) return { links: [], more: 0 }; throw e; }
  ).finally(() => asked.delete(key));
  asked.set(key, answer);
  return answer;
}

function fromServer(store: Store, found: Connections): Linked {
  const host = hostFor(store);
  const links = found.connections.flatMap((row): Backlink[] => {
    const slash = row.kind.indexOf("/");
    if (slash < 0) {
      const kind = row.kind as CoreKind;
      const page = kind === "note" ? store.pages.get(row.id) : undefined;
      return [{ ref: coreRef(kind, row.id), label: page ? noteTitle(page) : row.title ?? "", kind }];
    }
    const extension = row.kind.slice(0, slash);
    // A record without a view can't be opened.
    if (!host?.referenceFor(extension, "")) return [];
    return [{ ref: row.of ?? `${extension}/${row.id}`, label: row.title ?? "", kind: "record" }];
  });
  const more = Object.entries(found.more ?? {}).filter(([kind]) => !kind.includes("/") || host?.referenceFor(kind.slice(0, kind.indexOf("/")), ""));
  return { links, more: more.reduce((sum, [, count]) => sum + count, 0) };
}

// Everything that links `ref`: what the server finds, and on this device the
// encrypted notes, events and records it can't read. Null when the server
// gave no answer and this device knows of none. `onPart` gets the list found
// so far each time one of them answers.
export async function linkedFrom(store: Store, ref: string, onPart?: (links: Backlink[]) => void): Promise<Linked | null> {
  const host = hostFor(store);
  const here = notesHere(store, ref).map((p) => ({ ref: coreRef("note", p.id), label: noteTitle(p), kind: "note" as const }));
  let more = 0;
  const parts: Promise<Backlink[] | null>[] = [
    Promise.resolve(here),
    serverLinking(store, ref).then((found) => { more = found.more; return found.links; }, () => null),
    sealedEventsLinking(store, ref).catch(() => []),
    host ? host.sealedRecordsLinking(ref).catch(() => []) : Promise.resolve([])
  ];
  const found: (Backlink[] | null)[] = parts.map(() => []);
  const list = () => {
    const seen = new Set<string>();
    // Two hangouts of one person open the same page, so their titles tell them apart.
    const key = (l: Backlink) => (l.kind === "record" ? `${l.ref} ${l.label}` : l.ref);
    return found.flatMap((f) => f || []).filter((l) => l.ref !== ref && !seen.has(key(l)) && seen.add(key(l)));
  };
  await Promise.all(parts.map((part, i) => part.then((links) => {
    found[i] = links;
    if (links?.length) onPart?.(list());
  })));
  const links = list();
  return found[1] === null && !links.length ? null : { links, more };
}

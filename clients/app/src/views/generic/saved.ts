import type { Store } from "../../store";
import { attempt, notice, silentUndo, undoNote } from "../../notify";
import { VIEW_KINDS, type SavedView, type ViewKind, type ViewSource } from "./types";

// Saved views live in the member's `saved_views` preference, by id. Each
// change writes the whole map, as the sidebar's preference does, and puts
// its opposite on the undo list.

const MAX_VIEWS = 100;

function savedViewMap(store: Store): Record<string, unknown> {
  const map = store.preferences.saved_views;
  return map && typeof map === "object" && !Array.isArray(map) ? (map as Record<string, unknown>) : {};
}

function isSource(value: unknown): value is ViewSource {
  const s = value as Record<string, unknown> | null;
  if (!s || typeof s !== "object") return false;
  if (s.kind === "tasks" || s.kind === "notes" || s.kind === "events") return true;
  return s.kind === "records" && typeof s.extension === "string" && typeof s.collection === "string";
}

function read(id: string, value: unknown): SavedView | null {
  const v = value as Partial<SavedView> | null;
  if (!v || typeof v !== "object" || !isSource(v.source)) return null;
  const kind: ViewKind = VIEW_KINDS.includes(v.kind as ViewKind) ? (v.kind as ViewKind) : "table";
  return { ...v, id, name: typeof v.name === "string" && v.name.trim() ? v.name : "Saved view", source: v.source, kind, created_at: v.created_at || "" } as SavedView;
}

// Every saved view, oldest first.
export function savedViews(store: Store): SavedView[] {
  return Object.entries(savedViewMap(store))
    .map(([id, value]) => read(id, value))
    .filter((v): v is SavedView => v != null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.name.localeCompare(b.name));
}

export function savedView(store: Store, id: string): SavedView | null {
  const map = savedViewMap(store);
  return Object.hasOwn(map, id) ? read(id, map[id]) : null;
}

function write(store: Store, change: (map: Record<string, unknown>) => void) {
  const map = { ...savedViewMap(store) };
  change(map);
  return store.updatePreferences({ saved_views: map });
}

function stored(view: SavedView) {
  const { id: _id, ...rest } = view;
  return rest;
}

// The view as the map holds it, with what `read` replaces, such as a kind
// from a newer app.
const held = (map: Record<string, unknown>, id: string) => map[id] as Partial<SavedView>;

// The tag a view is narrowed to, "" for none.
export const viewTag = (view: Pick<SavedView, "source" | "tag" | "filter">) => (view.source.kind === "events" ? view.tag : view.filter?.tag) || "";
export const tagPatch = (source: ViewSource, tag: string): ViewPatch => (source.kind === "events" ? { tag } : { filter: { ...(source.kind === "tasks" && { status: "open" }), tag } });

// Views follow a tag that was renamed.
export async function retagViews(store: Store, from: string, to: string) {
  const views = savedViews(store).filter((v) => viewTag(v) === from);
  if (!views.length) return;
  await write(store, (map) => {
    for (const v of views) map[v.id] = { ...held(map, v.id), ...(v.source.kind === "events" ? { tag: to } : { filter: { ...v.filter, tag: to } }) };
  });
}

function newId() {
  return `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// Whether another view fits, and a notice when none does.
export function roomForView(store: Store) {
  if (savedViews(store).length < MAX_VIEWS) return true;
  notice({ kind: "failed", text: `You have ${MAX_VIEWS} saved views. Delete one to add another.` });
  return false;
}

// Saves a new view and answers it, with Undo.
export function createView(store: Store, given: ViewPatch & Pick<SavedView, "name" | "source" | "kind">): SavedView | null {
  if (!roomForView(store)) return null;
  const view = defined({ ...given, id: newId(), created_at: new Date().toISOString() });
  const put = () => write(store, (map) => { map[view.id] = stored(view); });
  const take = () => write(store, (map) => { delete map[view.id]; });
  void attempt(put);
  undoNote(`Saved view ${view.name}`, take, put);
  return view;
}

export const NAME_MAX = 80;

export function duplicateView(store: Store, view: SavedView) {
  const { id: _id, created_at: _at, ...settings } = view;
  return createView(store, { ...settings, name: `${[...view.name].slice(0, NAME_MAX - 5).join("")} copy` });
}

// Saves several views in one write with no notice, for a change set whose
// own Undo takes them back with removeViews. Answers their ids.
export async function addViews(store: Store, views: Omit<SavedView, "id" | "created_at">[]): Promise<string[]> {
  const at = new Date().toISOString();
  const made = views.map((v) => ({ ...v, id: newId(), created_at: at }));
  await write(store, (map) => { for (const view of made) map[view.id] = stored(view); });
  return made.map((v) => v.id);
}

export async function removeViews(store: Store, ids: string[]) {
  if (ids.length) await write(store, (map) => { for (const id of ids) delete map[id]; });
}

// A change to a view's settings; a key set to undefined is cleared.
export type ViewPatch = { [K in Exclude<keyof SavedView, "id" | "created_at">]?: SavedView[K] | undefined };

// Changes a view's settings. Display changes (kind, grouping, columns)
// pass no `text`: they show no notice, and Ctrl+Z still undoes them, also
// while this view's Display menu is open. Undo writes back only what the
// patch changed, so a later rename stays.
export function updateView(store: Store, id: string, patch: ViewPatch, text?: string) {
  const before = savedView(store, id);
  if (!before) return;
  const was = held(savedViewMap(store), id);
  const old = Object.fromEntries(Object.keys(patch).map((k) => [k, was[k as keyof ViewPatch]])) as ViewPatch;
  const set = (p: ViewPatch) => async () => {
    if (savedView(store, id)) await write(store, (map) => { map[id] = defined({ ...held(map, id), ...p }); });
  };
  void attempt(set(patch));
  if (text) undoNote(text, set(old), set(patch));
  else silentUndo(`Changed ${before.name}`, set(old), set(patch), { within: () => document.querySelector(`.gview-display[data-view="${CSS.escape(id)}"]`) ?? document.body });
}

// A view without the keys a patch cleared.
function defined<T extends object>(view: T) {
  return Object.fromEntries(Object.entries(view).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}

// Deletes a view and stops its calendar feed; Undo puts both back.
export async function deleteView(store: Store, id: string, hasFeed: boolean) {
  const view = savedView(store, id);
  if (!view) return;
  const kept = held(savedViewMap(store), id);
  const take = async () => {
    await write(store, (map) => { delete map[id]; });
    if (hasFeed) await stopFeed(store, id).catch(() => {});
  };
  const put = async () => {
    await write(store, (map) => { map[id] = kept; });
    if (hasFeed) await resumeFeed(store, id);
  };
  await attempt(take);
  undoNote(`Deleted view ${view.name}`, put, take);
}

// The calendar feeds of the member's views.
export interface ViewFeed { view_id: string; created_at: string; fetched_at: string | null; url?: string }

export function viewFeeds(store: Store) {
  return store.api.get<ViewFeed[]>("/view_feeds");
}

// Makes a feed and answers it with its link, shown this once.
export function startFeed(store: Store, viewId: string) {
  return store.api.post<ViewFeed>("/view_feeds", { view_id: viewId });
}

export function stopFeed(store: Store, viewId: string) {
  return store.api.delete(`/view_feeds/${encodeURIComponent(viewId)}`);
}

export function resumeFeed(store: Store, viewId: string) {
  return store.api.post<ViewFeed>(`/view_feeds/${encodeURIComponent(viewId)}/resume`, {});
}

// Whether a view's source can be a calendar feed: tasks and events only.
export const feedable = (view: SavedView) => view.source.kind === "tasks" || view.source.kind === "events";

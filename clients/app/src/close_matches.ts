// What comes close to a search that finds nothing: other forms and near
// spellings of its words, and records with only some of them. The server looks
// by the assistant's rules (views/close.rs), and this device, by the same ones,
// where the server can't be reached or can't read a record. A chunk of its own,
// loaded by the first search that finds nothing.
import { ApiError } from "./api";
import { canvasTexts, parseCanvas } from "./canvas/model";
import { dateOrder } from "./date_phrases";
import { isNote } from "./page_kind";
import { typedFilters, type SearchFilters } from "./search_filters";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { Page, SearchResults } from "./types";
import { snippetOf } from "./ui/snippet";
import { runsCall } from "./wasm_runs";

// How long after the answer without matches typing has paused, in ms.
const PAUSE = 500;
// A single word shorter than this is most often the start of a longer one.
const WORD = 4;
// The most of each section, as the server answers.
const LIMIT = 20;

const isEmpty = (r: SearchResults) => !(r.pages.length || r.tasks.length || r.projects.length || r.routines.length || r.events.length || r.records.length);

// Null when nothing comes close, or once `current` says that the search was
// changed. `offline`: the server didn't answer the search.
export async function closeMatches(store: Store, typed: string, chosen: SearchFilters, current: () => boolean, offline = false): Promise<SearchResults | null> {
  const { query, filters } = typedFilters(typed, chosen);
  const q = query.trim();
  if (!/\s/.test(q) && [...q].length < WORD) return null;
  await new Promise((done) => setTimeout(done, PAUSE));
  if (!current()) return null;
  const server = offline ? null : await store.api.search(q, filters, true).catch((e) => {
    if (e instanceof ApiError && e.unreachable) return null;
    throw e;
  });
  if (!current()) return null;
  // The header search doesn't look in the text on this device.
  if (!server && !isEmpty(store.localSearch(q, filters))) return null;
  const device = await onDevice(store, q, filters, !server);
  const found: SearchResults = { ...device, ...server, close: true };
  if (server) {
    // The server can't read a sealed note's text, so this device's come first.
    const first = <T extends { id: string }>(mine: T[], theirs: T[] = []) => [...mine, ...theirs.filter((t) => !mine.some((m) => m.id === t.id))].slice(0, LIMIT);
    found.pages = first(device.pages, server.pages);
    found.events = first(device.events, server.events);
    found.records = server.records ?? [];
  }
  return isEmpty(found) ? null : found;
}

function textOf(page: Page) {
  if (isNote(page)) return page.body;
  const canvas = page.body ? parseCanvas(page.body) : null;
  return canvas && canvasTexts(canvas).join("\n");
}

// The close matches among this device's records: `all`, or only those that the
// server can't read.
async function onDevice(store: Store, query: string, filters: SearchFilters, all: boolean): Promise<SearchResults> {
  const rows = store.localSearch("", filters, true);
  const none: SearchResults = { query, pages: [], tasks: [], projects: [], routines: [], events: [], records: [] };
  if (!all) Object.assign(rows, none, { pages: (await notesSealed(store)) ? rows.pages : [], events: rows.events.filter((e) => store.sealedEvent(e)) });
  if (isEmpty(rows)) return none;
  const texts = [
    rows.pages.map((p) => [p.title, textOf(p)]),
    rows.tasks.map((t) => [t.title, t.notes]),
    rows.projects.map((p) => [p.name, p.other_names?.join("\n")]),
    rows.routines.map((r) => [r.name]),
    rows.events.map((e) => [e.title, e.location])
  ];
  const flat = texts.flat();
  const column = (at: number) => flat.map((fields) => fields[at] ?? "");
  const order = dateOrder(store.me?.account?.preferences?.date_format as string | undefined) ?? "";
  const daily = Uint8Array.from(flat, (_, n) => Number(n < rows.pages.length && isNote(rows.pages[n]!)));
  const found: { n: number; words: string }[][] = JSON.parse(await runsCall("close_matches", query, order, LIMIT, Uint32Array.from(texts, (t) => t.length), column(0), column(1), daily));
  let before = 0;
  const [pages, tasks, projects, routines, events] = texts.map((section, i) => {
    const start = before;
    before += section.length;
    return (found[i] ?? []).map(({ n, words }) => ({ at: n - start, snippet: words ? snippetOf({ body: flat[n]![1] }, words) : "" }));
  });
  return {
    ...none,
    pages: pages!.map(({ at, snippet }) => ({ ...rows.pages[at]!, snippet })),
    tasks: tasks!.map(({ at, snippet }) => ({ ...rows.tasks[at]!, snippet })),
    projects: projects!.map(({ at }) => rows.projects[at]!),
    routines: routines!.map(({ at }) => rows.routines[at]!),
    events: events!.map(({ at }) => rows.events[at]!)
  };
}

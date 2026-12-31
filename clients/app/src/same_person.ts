// Whether two records are one person, organisation, place or project: the
// pairs that Needs you asks about, and what a merge of two would be. The
// matches are worked out here, for plain and encrypted records alike. Loaded
// after the first lists have come.
import { ApiError } from "./api";
import { keysFor } from "./collection_keys";
import type { ExtensionHost } from "./extensions/host";
import { hostFor, inDemo } from "./extensions/hosts";
import { fieldWord } from "./field_labels";
import { cutLabel, localDay, MONTHS_LONG } from "./format";
import { kept } from "./kept";
import { notesLinking } from "./link_search";
import { apart, loadMerges, movesInTodoist, projectAdded, type Merge } from "./merges";
import { mergeRecords, OLD_NAME, RECORD, undoRecords, type Data, type Side } from "./merging";
import { setSame, type SamePair } from "./needs";
import { nextTask } from "./next_task";
import { notice } from "./notify";
import { otherNamesOf } from "./other_names";
import { projectTasks } from "./project_tasks";
import { wordsOf } from "./record_words";
import type { Store } from "./store";
import type { Project } from "./types";
import { allRecords } from "./views/generic/sources";
import { runsJson, wasmRuns } from "./wasm_runs";
import { dayOf } from "./zone";

export type { Data } from "./merging";
// One of the two.
export interface Half extends Side {
  // Its name, with what tells it from the other where both have that name.
  label: string;
  // The same without the name: "Added in March".
  about: string[];
  tags: string[];
  // Of a project.
  open: number;
  done: number;
  todoist: boolean;
}
export interface Asked extends SamePair {
  // The extension and collection of the two; null for projects.
  of: "people" | "entities" | null;
  // Why they may be the same: "Both have ana@example.com".
  reason: string;
  // The one that says more, or the project with more tasks, is first.
  halves: [Half, Half];
  // The fields, first those that the collection declares.
  order: string[];
  // The names of the records that a field can link, by id.
  names: Map<string, string>;
}
type Row = Side & { added?: string | undefined; tags: string[] };

// A look reads every person, so an edit of any record doesn't start one at once.
const PAUSE = 30_000;
const NETWORKS: Record<string, string> = { github: "GitHub", x: "X", bluesky: "Bluesky", linkedin: "LinkedIn", tiktok: "TikTok" };

// The most of a name in a row or a line, which has room for two of them.
const NAME = 40;

const nameOf = (data: Data) => (typeof data.name === "string" && data.name.trim() ? data.name.trim() : "Untitled");
interface List { seen: string; at: number; timer?: ReturnType<typeof setTimeout> | undefined; looking: boolean; again?: boolean }
const lists = new WeakMap<Store, List>();

// Looks for pairs once the app is idle, and again after records changed.
// `now`: after a merge or an answer, which the next pair waits for.
export function look(store: Store, now = false) {
  if (inDemo(store)) return;
  let mine = lists.get(store);
  if (!mine) {
    lists.set(store, (mine = { seen: "", at: 0, looking: false }));
    store.addEventListener("change", () => look(store));
  }
  const list = mine;
  if (now) {
    list.seen = "";
    clearTimeout(list.timer);
  } else if (list.timer || list.seen === stamp(store)) return;
  const wait = now ? 0 : Math.max(2000, list.at + PAUSE - Date.now());
  list.timer = setTimeout(() => {
    const run = () => void find(store, list).catch((e) => { if (!(e instanceof ApiError)) console.warn("Records that may be the same could not be looked for", e); });
    if (!now && typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 10_000 });
    else run();
  }, wait);
}

function stamp(store: Store) {
  const running = hostFor(store)?.running;
  let projects = "";
  for (const p of store.projects.values()) if ((p.updated_at ?? "") > projects) projects = p.updated_at!;
  const keys = keysFor(store);
  const of = (["people", "entities"] as const).map((ext) => running?.has(ext) && (!keys.encrypted(ext, ext) || keys.holds(ext, ext)));
  return [store.generation, store.extensionRecordsVersion, store.projects.size, projects, ...of, store.offline].join();
}

async function find(store: Store, list: List) {
  list.timer = undefined;
  if (store.offline || !store.hasWorkspace) return;
  if (list.looking) return void (list.again = true);
  list.looking = true;
  list.at = Date.now();
  list.seen = stamp(store);
  const { generation } = store;
  try {
    const all = await read(store);
    if (!all) return;
    const pairs = (["people", "entities", null] as const).flatMap((of) => matches(store, all, of, all.rows(of)).map((pair) => {
      const two = [pair.into, pair.from].map((id) => all.rows(of).find((r) => r.id === id)!) as [Row, Row];
      if (tasksOf(store, of, two[1]) > tasksOf(store, of, two[0])) two.reverse();
      return ask(store, all, of, two, pair);
    }));
    setSame({ generation, pairs });
    store.changed();
  } finally {
    list.looking = false;
    if (list.again) {
      list.again = false;
      look(store, true);
    }
  }
}

export type Of = Asked["of"];
interface Match { from: string; into: string; why: string; network: string; name: string }
// Every record that can be merged, as of now.
interface All {
  rows: (of: Of) => Row[];
  // False on a device without the key of people or of organisations and places,
  // which then can't say what matches.
  opened: boolean;
  names: Map<string, string>;
  same: (records: string, elsewhere: string, apart: string) => string;
}

// Null once another workspace is open.
async function read(store: Store): Promise<All | null> {
  const { generation } = store;
  await loadMerges(store);
  const [{ same_pairs }, ...found] = await Promise.all([wasmRuns(), records(store, "people"), records(store, "entities")]);
  if (store.stale(generation)) return null;
  const [people, entities] = found.map((rows) => rows ?? []) as [Row[], Row[]];
  const projects = store.projectList.map((p): Row => ({ id: p.id, updated_at: p.updated_at ?? "", data: detailsOf(p), added: projectAdded(store, p.id), tags: [] }));
  const names = new Map([...people, ...entities].map((r) => [r.id, nameOf(r.data)]));
  for (const p of store.pages.values()) names.set(p.id, p.title);
  return { rows: (of) => (of === "people" ? people : of ? entities : projects), opened: !found.includes(null), names, same: same_pairs };
}

// The pairs among `rows` that may be the same. `rest`: records whose addresses
// tell none of them apart.
function matches(store: Store, all: All, of: Of, rows: Row[], rest: Row[] = []): Match[] {
  // An organisation's address may be on two people, so both are needed.
  if (of && !all.opened) return [];
  const said = (apart(store) ?? []).filter((p) => p.record_type === (of ? RECORD : "Project")).map((p) => p.ids.map(kept));
  const elsewhere = [...(of === "people" ? all.rows("entities") : []), ...rest].map((r) => r.data);
  return JSON.parse(all.same(runsJson(rows.map((r) => [r.id, r.data])), runsJson(elsewhere), JSON.stringify(said)));
}

const tasksOf = (store: Store, of: Of, { id }: Row) => (of ? 0 : Object.values(projectTasks(store, id)).flat().length);

// The question about `two`, of which the first is the one to keep unless the
// member chooses the other. `match`: why they may be the same.
function ask(store: Store, all: All, of: Of, two: [Row, Row], match?: Match): Asked {
  const { names } = all;
  const full = two.map((row) => {
    const { open, done } = of ? { open: [], done: [] } : projectTasks(store, row.id);
    return { ...row, open: open.length, done: done.length, todoist: !of && movesInTodoist(store, row.id) };
  });
  const declared = of ? Object.keys(hostFor(store)!.collections().find((c) => c.extensionId === of && c.collection === of)?.schema.properties ?? {}) : ["name", "color", "other_names", "keyword", "page_id"];
  // Organisations and places can hold others too.
  const order = [...new Set([...declared, ...two.flatMap(({ data }) => Object.keys(data))])];
  const reason = match ? whyOf(match, two) : "";
  const told = tellApart(store, two, order, names, reason);
  const halves = full.map((half, i) => ({ ...half, ...told.halves[i]! })) as [Half, Half];
  return {
    key: `same:${halves[0].id}:${halves[1].id}`, title: `Same ${kindOf(of, halves[0])}? ${told.title}`, why: told.why, reason, mark: of === "people" ? "people" : of ? "place" : "project",
    of, halves, names, order
  };
}

const kindOf = (of: Of, { data }: Side) => (of === "people" ? "person" : of ? String(data.kind) : "project");

// What "Merge with…" on one record offers.
export interface Choices {
  name: string;
  // "person", "organisation", "place" or "project".
  kind: string;
  // Those that match by the rules first, each with why, then the others by name.
  others: { id: string; name: string; hint: string; text: string }[];
  // The question about the record and one of the others. `first`: the one to
  // show first, as before.
  ask: (id: string, first?: string) => Asked;
}

// Reads the records again. A string says why the record can't be merged.
export async function choices(store: Store, of: Of, id: string): Promise<Choices | string> {
  const all = await read(store);
  const me = all?.rows(of).find((r) => r.id === id);
  if (me?.data.archived || (!of && store.projects.get(id)?.archived_at)) return "An archived record can't be merged. Restore it first.";
  if (!all || !me) return "It was deleted or merged meanwhile.";
  const rows = all.rows(of).filter((r) => !r.data.archived && r.data.kind === me.data.kind);
  // The pairs join all that match with no more of them than that takes, so
  // each one that is joined is looked at beside this record alone.
  const joined = new Set([id]);
  for (let size = 0, pairs = matches(store, all, of, all.rows(of)); size < joined.size;) {
    size = joined.size;
    for (const { from, into } of pairs) if (joined.has(from) || joined.has(into)) joined.add(from).add(into);
  }
  const match = new Map(rows.flatMap((row) => {
    const pair = row !== me && joined.has(row.id) && matches(store, all, of, [me, row], all.rows(of).filter((r) => r !== me && r !== row))[0];
    return pair ? [[row.id, pair]] : [];
  }));
  const named = new Map<string, number>();
  for (const { data } of rows) named.set(nameKey(nameOf(data)), (named.get(nameKey(nameOf(data))) ?? 0) + 1);
  const others = rows.filter((row) => row !== me).map((row) => {
    const name = nameOf(row.data), pair = match.get(row.id), added = when(store, row.added);
    // Two of one name are told apart by when they were made and a detail.
    const detail = () => Object.entries(row.data).map(([field, value]) => (["name", "kind", "photo", "color"].includes(field) ? "" : cutLabel(wordsOf(field, value, all.names), NAME))).find(Boolean);
    const told = named.get(nameKey(name))! > 1 ? [added && `Added ${added}`, detail()].filter(Boolean).join(", ") : "";
    return { id: row.id, name, hint: told || (pair ? whyOf(pair, [me, row]) : ""), text: [name, ...otherNamesOf(row.data)].join(" ") };
  });
  return {
    name: nameOf(me.data),
    kind: kindOf(of, me),
    others: others.sort((a, b) => Number(match.has(b.id)) - Number(match.has(a.id)) || a.name.localeCompare(b.name)),
    ask: (other, first) => {
      const pair = match.get(other), row = rows.find((r) => r.id === other)!;
      const more = (r: Row) => tasksOf(store, of, r) || Object.values(r.data).reduce<number>((n, value) => n + (Array.isArray(value) ? value.length : Number(filled(value))), 0);
      return ask(store, all, of, (first ? first === id : pair ? pair.into === id : more(me) >= more(row)) ? [me, row] : [row, me], pair);
    }
  };
}

const nameKey = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const sameName = (a: string, b: string) => nameKey(a) === nameKey(b);

function whyOf({ why, network, name }: { why: string; network: string; name: string }, two: Row[]) {
  if (why === "email") return `Both have ${name}`;
  if (why !== "name") return `Both have ${name.split("/").pop()} on ${NETWORKS[network] ?? network.charAt(0).toUpperCase() + network.slice(1)}`;
  const [one, other] = two.map(({ data }) => [nameOf(data), ...otherNamesOf(data)]) as [string[], string[]];
  return `Both are called ${one.find((own) => own.includes(" ") && other.some((theirs) => sameName(own, theirs))) ?? one[0]}`;
}

// When a record was made, as "today", "last week" or "in March".
function when(store: Store, added: string | undefined) {
  if (!added) return "";
  const [day, today] = [new Date(added), new Date()].map((at) => dayOf(at, store.timezone)) as [string, string];
  const days = Math.round((Date.parse(today) - Date.parse(day)) / 864e5);
  if (days < 7) return days < 1 ? "today" : days < 2 ? "yesterday" : "this week";
  if (days < 14) return "last week";
  return `in ${MONTHS_LONG[localDay(day).getMonth()]}${day.slice(0, 4) === today.slice(0, 4) ? "" : ` ${day.slice(0, 4)}`}`;
}

// What tells the two apart. Two of one name differ by when they were made, else
// by the first field that does. `title` and `why` are for the row in Needs you,
// which has room for two short names.
function tellApart(store: Store, two: Row[], order: string[], names: Map<string, string>, why: string) {
  const name = two.map(({ data }) => nameOf(data)) as [string, string];
  const made = two.map(({ added }) => when(store, added));
  const about = made.map((at) => (at ? [`Added ${at}`] : []));
  let differ = made.map((at) => at && `added ${at}`);
  if (made[0] === made[1] || !made[0] || !made[1]) {
    const said = (field: string) => two.map(({ data }) => (field === "photo" ? "" : wordsOf(field, data[field], names)));
    const field = order.find((of) => of !== "name" && said(of)[0] !== said(of)[1]);
    differ = field ? said(field).map((value) => cutLabel(value, NAME) || `without ${fieldWord(field)}`) : [];
    // Nothing differs, or only after what is shown.
    if (differ[0] === differ[1]) differ = (two[0]!.added ?? "") > (two[1]!.added ?? "") ? ["newer", "older"] : ["older", "newer"];
  }
  const alike = (most: number) => sameName(cutLabel(name[0], most), cutLabel(name[1], most));
  if (sameName(...name) && !differ[0]!.startsWith("added ")) about.forEach((said, i) => said.push(differ[i]!));
  const short = name[0].length + name[1].length > NAME ? NAME / 2 : NAME;
  return {
    halves: name.map((full, i) => ({ about: about[i]!, label: cutLabel(full, NAME) + (alike(NAME) ? ` (${differ[i]!})` : "") })),
    title: alike(short) ? cutLabel(name[0], NAME) : `${cutLabel(name[0], short)} and ${cutLabel(name[1], short)}`,
    why: alike(short) ? `One ${differ[0]!}, one ${differ[1]!}` : why
  };
}

// How many notes link each of the two.
export const noteCounts = ({ of, halves }: Asked, store: Store) => Promise.all(halves.map(({ id }) => (of ? notesLinking(store, `${of}/${id}`).then((notes) => notes.length, () => 0) : 0)));

const detailsOf = (p: Project): Data => ({ name: p.name, color: p.color ?? null, keyword: p.keyword ?? null, page_id: p.page_id ?? null, other_names: p.other_names ?? [] });

// Every record of the extension's collection, opened. Null on a device that
// has no key for them, which then suggests nothing.
async function records(store: Store, ext: "people" | "entities"): Promise<Row[] | null> {
  const host = hostFor(store) as ExtensionHost | null;
  if (!host?.running.has(ext)) return [];
  const keys = keysFor(store);
  await keys.ready();
  if (keys.encrypted(ext, ext) && !keys.holds(ext, ext)) return null;
  const rows = await host.openedRecords(ext, ext) ?? await allRecords(store, ext, ext);
  return rows.map((r) => ({ id: r.id, data: r.data ?? {}, updated_at: r.updated_at, added: r.created_at, tags: r.tags ?? [] }));
}

// The two as one record: the half `keep`, with the values of `take` from the
// other.
export function preview(rules: Awaited<ReturnType<typeof wasmRuns>>, { halves }: Asked, keep: number, take: string[]): Data {
  const [into, from] = [halves[keep]!, halves[1 - keep]!];
  const { changed } = JSON.parse(rules.merge_records(runsJson(from.data), runsJson(into.data), into.id, JSON.stringify([...take, OLD_NAME]), "{}"));
  return { ...into.data, ...changed };
}

const filled = (value: unknown) => value != null && value !== "" && !(typeof value === "string" && !value.trim()) && !(typeof value === "object" && !Object.keys(value).length);

// The fields that hold one value, where the two have another one each.
export function differing({ halves: [one, two], order }: Asked): string[] {
  return order.filter((field) => {
    const [own, theirs] = [one.data[field], two.data[field]];
    return filled(theirs) && filled(own) && !Array.isArray(theirs) && !Array.isArray(own) && JSON.stringify(theirs) !== JSON.stringify(own);
  });
}

// The merges, the kept record and the next pair, before anything is shown.
// `again`: the two that are asked about again.
async function moved(store: Store, ids: string[], again?: Asked) {
  await loadMerges(store).catch(() => {});
  // A pair with either of them has to be looked at again.
  setSame((all) => ({ ...all, pairs: [...(again ? [again] : []), ...(all.pairs as Asked[]).filter((p) => !p.halves.some((half) => ids.includes(half.id)))] }));
  void store.sync();
  look(store, true);
}

const idsOf = (asked: Asked) => asked.halves.map((half) => half.id);
const typeOf = (of: Of) => (of ? RECORD : "Project");

// Merges the two as they were shown, into the half `keep` with the values of
// `picked` from the other.
export async function merge(store: Store, asked: Asked, keep: number, picked: string[]): Promise<Merge> {
  try {
    const made = await mergeRecords(store, asked.of, asked.halves[1 - keep]!, asked.halves[keep]!, [...picked, OLD_NAME]);
    await moved(store, idsOf(asked));
    return made;
  } catch (e) {
    if (!(e instanceof ApiError && (e.status === 409 || e.status === 404))) throw e;
    look(store, true);
    throw new Error(`One of the two ${e.status === 404 ? "was deleted" : "changed"} meanwhile. Look at them again.`);
  }
}

// Takes the merge back. What was edited since stays, and is named. Answers
// whether anything did.
export async function undoMerge(store: Store, asked: Asked, id: string) {
  // Two that the member put together are asked about by no card.
  return takeBack(store, asked.of, idsOf(asked), id, asked.reason ? asked : undefined);
}

export async function takeBack(store: Store, of: Of, ids: string[], id: string, again?: Asked) {
  const left = await undoRecords(store, of, id);
  // The server then counts them as not the same, which nobody said.
  await sayApart(store, of, ids, false).catch(() => {});
  await moved(store, ids, again);
  // After Ctrl+Z's own notice, which says only that it is undone.
  if (left.length) nextTask(() => notice({ kind: "warning", text: `Undone. What was edited since stays: ${left.map(fieldWord).join(", ")}.` }));
  return !!left.length;
}

const sayApart = (store: Store, of: Of, ids: string[], distinct: boolean) => store.api.put("/merges/pairs", { record_type: typeOf(of), ids, distinct });

// Whether the two are not the same, for everyone in the workspace.
export async function setApart(store: Store, asked: Asked, distinct: boolean) {
  await sayApart(store, asked.of, idsOf(asked), distinct);
  await moved(store, idsOf(asked), distinct ? undefined : asked);
}

// What a merge left only on the hidden record `from`, each value in words. The
// kept record as it is now lacks it or has another.
export interface Left { field: string; lines: string[] }
export interface Hidden { id: string; name: string; left: Left[] }

// The records that merges hide, and what each has that the record it was
// merged into, or the last of the chain, hasn't.
export async function hiddenRecords(store: Store, of: Of, merges: { from_id: string; into_id: string }[]): Promise<Map<string, Hidden>> {
  const all = await read(store);
  const rules = await wasmRuns();
  const found = await Promise.all(merges.map(async ({ from_id, into_id }): Promise<Hidden> => {
    const from = await hiddenData(store, of, from_id), last = kept(into_id);
    const into = all?.rows(of).find((r) => r.id === last)?.data;
    if (!into) return { id: from_id, name: nameOf(from), left: [] };
    const { changed } = JSON.parse(rules.merge_records(runsJson(from), runsJson(into), last, "[]", "{}")) as { changed: Data };
    const left = Object.keys(from).flatMap((field): Left[] => {
      const own = into[field], theirs = from[field];
      // The rules add what a list lacks after what it has.
      const lacks = Array.isArray(theirs) ? (field in changed ? (changed[field] as unknown[]).slice(Array.isArray(own) ? own.length : 0) : [])
        : filled(theirs) && JSON.stringify(theirs) !== JSON.stringify(own) ? [theirs] : [];
      const lines = lacks.map((value) => wordsOf(field, value, all!.names)).filter(Boolean);
      return lines.length ? [{ field, lines }] : [];
    });
    return { id: from_id, name: nameOf(from), left };
  }));
  return new Map(found.map((one) => [one.id, one]));
}

async function hiddenData(store: Store, of: Of, id: string): Promise<Data> {
  return of ? (await (hostFor(store) as ExtensionHost).storedRecord(of, of, id)).data ?? {} : detailsOf(await store.api.project(id));
}

export const hiddenName = async (store: Store, of: Of, id: string) => nameOf(await hiddenData(store, of, id));

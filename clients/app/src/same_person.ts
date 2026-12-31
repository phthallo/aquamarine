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
    await loadMerges(store);
    const [{ same_pairs }, ...read] = await Promise.all([wasmRuns(), records(store, "people"), records(store, "entities")]);
    if (store.stale(generation)) return;
    // An organisation's address may be on two people, so both are needed.
    const [people, entities] = read[0] && read[1] ? read as [Row[], Row[]] : [[], []];
    const host = hostFor(store);
    const projects = store.projectList.map((p): Row => ({ id: p.id, updated_at: p.updated_at ?? "", data: detailsOf(p), added: projectAdded(store, p.id), tags: [] }));
    const said = (type: string) => JSON.stringify((apart(store) ?? []).filter((p) => p.record_type === type).map((p) => p.ids.map(kept)));
    const elsewhere = runsJson(entities.map((e) => e.data));
    const names = new Map([...people, ...entities].map((r) => [r.id, nameOf(r.data)]));
    for (const p of store.pages.values()) names.set(p.id, p.title);
    const pairs = ([["people", people, elsewhere], ["entities", entities, "[]"], [null, projects, "[]"]] as const).flatMap(([of, rows, others]): Asked[] => {
      const byId = new Map(rows.map((r) => [r.id, r]));
      const found = JSON.parse(same_pairs(runsJson(rows.map((r) => [r.id, r.data])), others, said(of ? RECORD : "Project"))) as { from: string; into: string; why: string; network: string; name: string }[];
      return found.map((pair) => {
        const two = [pair.into, pair.from].map((id) => {
          const row = byId.get(id)!, { open, done } = of ? { open: [], done: [] } : projectTasks(store, id);
          return { ...row, open: open.length, done: done.length, todoist: !of && movesInTodoist(store, id) };
        });
        if (two[1]!.open + two[1]!.done > two[0]!.open + two[0]!.done) two.reverse();
        const declared = of ? Object.keys(host!.collections().find((c) => c.extensionId === of && c.collection === of)?.schema.properties ?? {}) : ["name", "color", "other_names", "keyword", "page_id"];
        // Organisations and places can hold others too.
        const order = [...new Set([...declared, ...two.flatMap(({ data }) => Object.keys(data))])];
        const reason = whyOf(pair, two);
        const told = tellApart(store, two, order, names, reason);
        const halves = two.map((half, i) => ({ ...half, ...told.halves[i]! })) as [Half, Half];
        const kind = of === "people" ? "person" : of ? String(halves[0].data.kind) : "project";
        return {
          key: `same:${halves[0].id}:${halves[1].id}`, title: `Same ${kind}? ${told.title}`, why: told.why, reason, mark: of === "people" ? "people" : of ? "place" : "project",
          of, halves, names, order
        };
      });
    });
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
// `back`: the two are asked about again.
async function moved(store: Store, asked: Asked, back = false) {
  await loadMerges(store).catch(() => {});
  const ids = asked.halves.map((half) => half.id);
  // A pair with either of them has to be looked at again.
  setSame((all) => ({ ...all, pairs: [...(back ? [asked] : []), ...(all.pairs as Asked[]).filter((p) => !p.halves.some((half) => ids.includes(half.id)))] }));
  void store.sync();
  look(store, true);
}

const typeOf = (asked: Asked) => (asked.of ? RECORD : "Project");

// Merges the two as they were shown, into the half `keep` with the values of
// `picked` from the other.
export async function merge(store: Store, asked: Asked, keep: number, picked: string[]): Promise<Merge> {
  try {
    const made = await mergeRecords(store, asked.of, asked.halves[1 - keep]!, asked.halves[keep]!, [...picked, OLD_NAME]);
    await moved(store, asked);
    return made;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 409)) throw e;
    look(store, true);
    throw new Error("One of the two changed meanwhile. Look at them again.");
  }
}

// Takes the merge back. What was edited since stays, and is named.
export async function undoMerge(store: Store, asked: Asked, id: string) {
  const left = await undoRecords(store, asked.of, id);
  // The server then counts them as not the same, which nobody said.
  await sayApart(store, asked, false).catch(() => {});
  await moved(store, asked, true);
  // After Ctrl+Z's own notice, which says only that it is undone.
  if (left.length) nextTask(() => notice({ kind: "warning", text: `Undone. What was edited since stays: ${left.map(fieldWord).join(", ")}.` }));
}

const sayApart = (store: Store, asked: Asked, distinct: boolean) => store.api.put("/merges/pairs", { record_type: typeOf(asked), ids: asked.halves.map((half) => half.id), distinct });

// Whether the two are not the same, for everyone in the workspace.
export async function setApart(store: Store, asked: Asked, distinct: boolean) {
  await sayApart(store, asked, distinct);
  await moved(store, asked, !distinct);
}

// Whether two records are one person, organisation, place or project: the
// pairs that Needs you asks about, and what a merge of two would be. The
// matches are worked out here, for plain and encrypted records alike. Loaded
// after the first lists have come.
import { ApiError } from "./api";
import { keysFor } from "./collection_keys";
import type { ExtensionHost } from "./extensions/host";
import { hostFor, inDemo } from "./extensions/hosts";
import { fieldWord } from "./field_labels";
import { kept } from "./kept";
import { apart, loadMerges, movesInTodoist } from "./merges";
import { mergeRecords, OLD_NAME, RECORD, undoRecords, type Data, type Side } from "./merging";
import { setSame, type SamePair } from "./needs";
import { nextTask } from "./next_task";
import { notice } from "./notify";
import { projectTasks } from "./project_tasks";
import type { Store } from "./store";
import type { Project } from "./types";
import { allRecords } from "./views/generic/sources";
import { runsJson, wasmRuns } from "./wasm_runs";

export type { Data } from "./merging";
export interface Asked extends SamePair {
  // The extension and collection of the two; null for projects.
  of: "people" | "entities" | null;
  from: Side;
  into: Side;
  // The collection's fields as it declares them.
  order: string[];
  // The names of the records that a field can link, by id.
  names: Map<string, string>;
  // How many tasks move with a project, and whether they do in Todoist too.
  tasks: number;
  todoist: boolean;
}

// A look reads every person, so an edit of any record doesn't start one at once.
const PAUSE = 30_000;
const NETWORKS: Record<string, string> = { github: "GitHub", x: "X", bluesky: "Bluesky", linkedin: "LinkedIn", tiktok: "TikTok" };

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
    const [people, entities] = read[0] && read[1] ? read as [Side[], Side[]] : [[], []];
    const host = hostFor(store);
    const projects = store.projectList.map((p): Side => ({ id: p.id, updated_at: p.updated_at ?? "", data: detailsOf(p) }));
    const said = (type: string) => JSON.stringify((apart(store) ?? []).filter((p) => p.record_type === type).map((p) => p.ids.map(kept)));
    const elsewhere = runsJson(entities.map((e) => e.data));
    const names = new Map([...people, ...entities].map((r) => [r.id, nameOf(r.data)]));
    for (const p of store.pages.values()) names.set(p.id, p.title);
    const pairs = ([["people", people, elsewhere], ["entities", entities, "[]"], [null, projects, "[]"]] as const).flatMap(([of, rows, others]): Asked[] => {
      const byId = new Map(rows.map((r) => [r.id, r]));
      const found = JSON.parse(same_pairs(runsJson(rows.map((r) => [r.id, r.data])), others, said(of ? RECORD : "Project"))) as { from: string; into: string; why: string; network: string; name: string }[];
      return found.map((pair) => {
        let [from, into] = [byId.get(pair.from)!, byId.get(pair.into)!];
        const count = (side: Side) => { const { open, done } = projectTasks(store, side.id); return open.length + done.length; };
        // The project that more tasks are in stays.
        if (!of && count(from) > count(into)) [from, into] = [into, from];
        const kind = of === "people" ? "person" : of ? String(into.data.kind) : "project";
        return {
          key: `same:${from.id}:${into.id}`, title: `Same ${kind}? ${nameOf(into.data)}`, why: whyOf(pair), mark: of === "people" ? "people" : of ? "place" : "project",
          of, from, into, names, order: of ? Object.keys(host!.collections().find((c) => c.extensionId === of && c.collection === of)?.schema.properties ?? {}) : ["name", "other_names", "keyword", "page_id"], tasks: of ? 0 : count(from), todoist: !of && movesInTodoist(store, from.id)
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

const whyOf = ({ why, network, name }: { why: string; network: string; name: string }) => (why === "name" ? "Same name"
  : why === "email" ? `Same email address: ${name}`
  : `Same ${NETWORKS[network] ?? network.charAt(0).toUpperCase() + network.slice(1)} account: ${name}`);

const detailsOf = (p: Project): Data => ({ name: p.name, keyword: p.keyword ?? null, page_id: p.page_id ?? null, other_names: p.other_names ?? [] });

// Every record of the extension's collection, opened. Null on a device that
// has no key for them, which then suggests nothing.
async function records(store: Store, ext: "people" | "entities"): Promise<Side[] | null> {
  const host = hostFor(store) as ExtensionHost | null;
  if (!host?.running.has(ext)) return [];
  const keys = keysFor(store);
  await keys.ready();
  if (keys.encrypted(ext, ext) && !keys.holds(ext, ext)) return null;
  const rows = await host.sealedRecords(ext, ext) ?? await allRecords(store, ext, ext);
  return rows.map((r) => ({ id: r.id, data: r.data ?? {}, updated_at: r.updated_at }));
}

// The two as one record, with the values of `take` from the one that goes.
export function preview(rules: Awaited<ReturnType<typeof wasmRuns>>, asked: Asked, take: string[]): Data {
  const { from, into } = asked;
  const { changed } = JSON.parse(rules.merge_records(runsJson(from.data), runsJson(into.data), into.id, JSON.stringify([...take, OLD_NAME]), "{}"));
  return { ...into.data, ...changed };
}

const filled = (value: unknown) => value != null && value !== "" && !(typeof value === "string" && !value.trim()) && !(typeof value === "object" && !Object.keys(value).length);

// The fields that hold one value, where the two have another one each.
export function differing({ from, into }: Asked): string[] {
  return Object.keys(into.data).filter((field) => {
    const [theirs, own] = [from.data[field], into.data[field]];
    return filled(theirs) && filled(own) && !Array.isArray(theirs) && !Array.isArray(own) && JSON.stringify(theirs) !== JSON.stringify(own);
  });
}

// The merges, the kept record and the next pair, before anything is shown.
async function moved(store: Store, { from, into }: Asked) {
  await loadMerges(store).catch(() => {});
  const ids = [from.id, into.id];
  // A pair with either of them has to be looked at again.
  setSame((all) => ({ ...all, pairs: (all.pairs as Asked[]).filter((p) => !ids.includes(p.from.id) && !ids.includes(p.into.id)) }));
  void store.sync();
  look(store, true);
}

const typeOf = (asked: Asked) => (asked.of ? RECORD : "Project");

// Merges the two as they were shown, and answers the merge's id.
export async function merge(store: Store, asked: Asked, picked: string[]): Promise<string> {
  try {
    const id = await mergeRecords(store, asked.of, asked.from, asked.into, [...picked, OLD_NAME]);
    await moved(store, asked);
    return id;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 409)) throw e;
    look(store, true);
    throw new Error("One of the two changed meanwhile. Look at them again.");
  }
}

// Takes the merge back. What was edited since stays, and is named.
export async function undoMerge(store: Store, asked: Asked, id: string) {
  const left = await undoRecords(store, asked.of, id);
  await moved(store, asked);
  // After Ctrl+Z's own notice, which says only that it is undone.
  if (left.length) nextTask(() => notice({ kind: "warning", text: `Undone. What was edited since stays: ${left.map(fieldWord).join(", ")}.` }));
}

// Whether the two are the same, for everyone in the workspace.
export async function setApart(store: Store, asked: Asked, distinct: boolean) {
  await store.api.put("/merges/pairs", { record_type: typeOf(asked), ids: [asked.from.id, asked.into.id], distinct });
  await moved(store, asked);
}

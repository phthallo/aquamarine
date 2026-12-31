import type { Store } from "./store";
import type { ViewField, ViewSource } from "./views/generic/types";
import { sameSource } from "./views/generic/types";
import { sourceChoices } from "./views/generic/sources";
import { filterChips, pickParts, readChip, taskParts, type FilterPart } from "./views/generic/filter_parts";
import { listWords, plainWords, type ListLine, type ListText } from "./live_list";
import { noteTitle } from "./format";
import { referenceMarkdown, unescaped } from "./references";
import { isLocal } from "./store/shared";

// A live list's lines as the filter of a saved view, and back.

type Values = Record<string, string>;

// A line that this version can't use, as its words. `gone` names the record
// it was about, when that is not in the workspace.
export interface UnreadLine { raw: string; words: string; gone?: string }
export interface ReadLines { filter: Values; unread: UnreadLine[] }

const COLLECTION = /\]\(#\/collections\/([^\s()/]+)\/([^\s()/]+)\)$/;
const RECORD = /^(Project|Folder): (?:\[(.*)\]\(aquamarine:aquamarine\/(?:project|note)-([\w-]+)\)|(.*))$/;

export function sourceOf(words: string): ViewSource {
  const [, extension, collection] = COLLECTION.exec(words) ?? [];
  return extension ? { kind: "records", extension: decodeURIComponent(extension), collection: decodeURIComponent(collection) } : { kind: words === "Notes" ? "notes" : "tasks" };
}

export function sourceWords(store: Store, source: ViewSource) {
  if (source.kind !== "records") return source.kind === "notes" ? "Notes" : "Tasks";
  const name = sourceChoices(store).find((c) => sameSource(c.source, source))?.name ?? source.collection;
  return `[${name.replace(/[\\[\]]/g, "\\$&")}](#/collections/${encodeURIComponent(source.extension)}/${encodeURIComponent(source.collection)})`;
}

// The parts a list's filter can have: those of the source, with the project
// that `lines` name when it is archived.
export function listParts(store: Store, source: ViewSource, fields: ViewField[], tags: string[], lines: readonly ListLine[] = []): FilterPart[] {
  if (source.kind !== "tasks") return pickParts(fields, tags);
  const named = lines.flatMap((l) => store.projects.get(store.serverId(RECORD.exec(l.words ?? "")?.[3] ?? "")) ?? []).filter((p) => p.archived_at);
  return taskParts({ projects: [...store.projectList, ...named], tags });
}

const recordOf = (store: Store, key: string, id: string) => (key === "project_id" ? store.projects.get(id) : store.pages.get(id));

function readLine(store: Store, parts: readonly FilterPart[], words: string): Values | { gone: string } | null {
  const named = RECORD.exec(words);
  const key = named?.[1] === "Project" ? "project_id" : "folder";
  const part = named && parts.find((p) => p.key === key && p.label === named[1]);
  if (part) {
    const id = named[3] ? store.serverId(named[3]) : "";
    if (part.choices.some(([value]) => value && value === id)) return { [key]: id };
    // From another workspace, or made before the project had an id.
    const name = named[3] ? unescaped(named[2]) : plainWords(named[4] ?? "");
    const same = part.choices.filter(([value, label]) => value && label === name);
    return same.length === 1 ? { [key]: same[0][0] } : id && !same.length ? { gone: name } : null;
  }
  const plain = plainWords(words);
  const found = readChip(parts, plain);
  if (found) return found;
  // By key, which is how a choice is written whose words are not its own.
  const [, field, value] = /^([^:]+): (.+)$/.exec(plain) ?? [];
  return parts.some((p) => p.key === field && p.choices.some(([v]) => v && v === value)) ? { [field]: value } : null;
}

export function readLines(store: Store, parts: readonly FilterPart[], list: ListText): ReadLines {
  // Without a line about it, the status is any.
  const filter: Values = {};
  const unread: UnreadLine[] = [];
  for (const { raw, words } of list.lines) {
    const got = words == null ? null : readLine(store, parts, words);
    const values = got && !("gone" in got) ? got as Values : null;
    // A part has one value.
    if (values && Object.entries(values).every(([key, value]) => (filter[key] ?? value) === value)) Object.assign(filter, values);
    else unread.push({ raw, words: words == null ? raw.replace(/^ {0,3}>? ?/, "").trim() : unescaped(words.replace(/\[(.*)\]\([^()]*\)$/, "$1")), ...(got && "gone" in got && { gone: got.gone }) });
  }
  if (parts.some((p) => p.key === "status")) filter.status ??= "all";
  return { filter, unread };
}

// The bullets that say `filter`.
export function filterLines(store: Store, parts: readonly FilterPart[], filter: Values): string[] {
  const chips = filterChips(parts, filter);
  const lines = chips.map(({ key, words }) => {
    if (key === "project_id" || key === "folder") {
      const record = recordOf(store, key, filter[key]);
      const name = key === "project_id" ? (record as { name?: string } | undefined)?.name ?? "" : noteTitle(record as { title?: string } | undefined);
      if (record && !isLocal(filter[key])) return `${key === "folder" ? "Folder" : "Project"}: ${referenceMarkdown("", name, "aquamarine", `${key === "folder" ? "note" : "project"}-${filter[key]}`)}`;
    }
    const line = listWords(words);
    const back = readLine(store, parts, line);
    return back && !("gone" in back) && Object.entries(back).every(([k, v]) => (filter[k] ?? "") === v) ? line : `${key}: ${listWords(filter[key] ?? "")}`;
  });
  return filter.status === "all" ? ["Any status", ...lines] : lines;
}

// The heading a list has until the member types another: its filter's words.
export function headingOf(parts: readonly FilterPart[], filter: Values, source: string) {
  const words = filterChips(parts, filter).filter((c) => c.key !== "status" || filter.status !== "open")
    .map((c) => (["project_id", "tag", "folder", "text"].includes(c.key) ? { rank: 0, words: c.words.slice(c.words.indexOf(": ") + 2) } : { rank: 1, words: c.words }))
    .sort((a, b) => a.rank - b.rank)
    .map((c, i) => (i && c.rank ? c.words.charAt(0).toLowerCase() + c.words.slice(1) : c.words));
  return words.join(", ") || source.slice(source.indexOf(": ") + 1).trim();
}

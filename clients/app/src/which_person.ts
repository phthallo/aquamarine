// The names in a day's entries that fit several people in People, and the
// member's choice for each. The server finds them and keeps the choice with the
// entry's run; this device reads who the people are and writes the link.
import { ApiError } from "./api";
import { hostFor } from "./extensions/hosts";
import { fmtDayMonth, localDay } from "./format";
import { entryAt, journalEntries } from "./journal";
import { linkEntry } from "./journal_links";
import { kept } from "./kept";
import { otherNamesOf } from "./other_names";
import { referenceHref, referenceOver } from "./references";
import type { Store } from "./store";
import { savedAutonomy } from "./suggest_setting";
import { allRecords } from "./views/generic/sources";
import { dayOf } from "./zone";

// `actions`: the changes of a choice, also of one that was taken back.
interface Name { word: string; key: string; people: string[]; chosen: string | null; made: boolean; actions: string[]; waits: boolean }
interface EntryNames { run: string; anchor: string; names: Name[] }
export interface Person { id: string; name: string; detail: string }
// A name as it shows now. `chosen`: who it is, and what came of it.
export interface Which extends Name {
  run: string; page: string; anchor: string;
  title: string;
  likely: Person[]; more: boolean;
  answer: { name: string; state: string } | null;
}

interface Known { id: string; name: string; also: string[]; facts: string[]; added: string }

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
// The name as written, or with capitals where it has none.
const asName = (word: string) => (word === word.toLowerCase() ? word.split(/\s+/).map(capital).join(" ") : word);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// People opens its records only while it runs on this device.
const runs = (store: Store) => !!hostFor(store)?.running.has("people");

async function everybody(store: Store): Promise<Map<string, Known>> {
  const records = await allRecords(store, "people", "people");
  return new Map(records.flatMap(({ id, data, created_at }) => {
    const name = text(data?.name);
    if (!name || data?.archived) return [];
    const contacts = Array.isArray(data?.contacts) ? data.contacts as { type?: unknown; value?: unknown }[] : [];
    const facts = [data?.company, (data?.close as { kind?: unknown } | undefined)?.kind, data?.job, data?.nickname, ...contacts.map((c) => (c.type === "address" ? "" : c.value))];
    return [[id, { id, name, also: otherNamesOf(data), facts: facts.map(text).filter(Boolean), added: created_at ?? "" }]];
  }));
}

// Each with the shortest of its first two facts that none of the others has.
// Two of one name without such a fact are told apart by when they were added.
function toldApart(store: Store, people: Known[]): Person[] {
  return people.map((p) => {
    const others = people.filter((o) => o !== p);
    const own = p.facts.filter((fact) => !others.some((o) => o.facts.some((f) => same(f, fact))));
    const detail = own.slice(0, 2).sort((a, b) => a.length - b.length)[0];
    const twin = !detail && !!p.added && others.some((o) => same(o.name, p.name));
    return { id: p.id, name: p.name, detail: detail ? capital(detail) : twin ? `Added ${fmtDayMonth(localDay(dayOf(new Date(p.added), store.timezone)))}` : "" };
  });
}

// Links the first place where the word stands alone, not one in somebody's
// whole name, such as the second "Sam" of "Sam and Sam Whitlock".
function linked(entry: string, word: string, id: string, people: Map<string, Known>) {
  const whole = [...people.values()].flatMap((p) => [p.name, ...p.also]).filter((name) => name.length > word.length && entry.toLowerCase().includes(name.toLowerCase()));
  const links = [{ words: word, name: id, write: (typed: string) => referenceOver(typed, "people", id) }, ...whole.map((words) => ({ words, name: "", write: (typed: string) => typed }))];
  const found = linkEntry(entry, links);
  if (found.names.includes(id) || !TOGETHER.test(word)) return found;
  // In such a script no space parts a name from what follows it.
  const blank = (text: string) => " ".repeat(text.length);
  const free = whole.reduce((left, name) => left.replaceAll(name, blank), entry.replace(/\[\[[^\]\n]*\]\]/g, blank).replace(LINK, blank));
  const at = free.indexOf(word);
  return at < 0 ? found : { entry: entry.slice(0, at) + referenceOver(word, "people", id) + entry.slice(at + word.length), names: [id] };
}

// Thai, Lao, Burmese, Khmer, kana, Chinese characters and Hangul, as in first_names.rs.
const TOGETHER = /^[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]/;
const LINK = /\[((?:\\.|[^\]\\\n])+)\]\((aquamarine:people\/[\w-]+)\)/g;
const bare = (label: string) => label.replace(/\\([!-/:-@[-`{-~])/g, "$1");

// Who of the workspace is known, as of the last read of a page's names.
const known = new WeakMap<Store, Map<string, Known>>();
const SHOWN = 5;

function shown(store: Store, page: string, { run, anchor, names }: EntryNames, entry: string, people: Map<string, Known>): Which[] {
  const links = savedAutonomy(store).link !== "off";
  return names.flatMap((n): Which[] => {
    const all = [...new Set(n.people.map(kept))].flatMap((id) => people.get(id) ?? []);
    const base = { ...n, run, page, anchor, title: `Which ${asName(n.word)}?`, more: all.length > SHOWN, answer: null };
    if (!n.chosen) {
      // Edited out, or linked by hand.
      if ((!links && !n.waits) || !linked(entry, n.word, "?", people).names.includes("?")) return [];
      return [{ ...base, likely: toldApart(store, all.slice(0, SHOWN)) }];
    }
    const id = kept(n.chosen), who = people.get(id), there = entry.includes(referenceHref("people", id)) || entry.includes(referenceHref("people", n.chosen));
    if (!n.made && !n.waits && !there) return [];
    return [{ ...base, likely: [], answer: { name: who?.name ?? asName(n.word), state: !who ? "Deleted" : n.made ? "Person added" : there ? "Linked" : "Updated" } }];
  });
}

// The entry after `nth` others with the stamp `anchor`, as in today_tray.tsx.
const placeOf = (anchor: string, nth: number) => `${anchor} ${nth}`;

// Keeps `tell` up to date with the names in the entries of the note `page`, by
// `placeOf`, until the answered function is called.
export function watch(store: Store, page: string, tell: (names: ReadonlyMap<string, Which[]>) => void): () => void {
  const { generation } = store;
  let found: EntryNames[] = [], version = -1, body: string | null | undefined, drawn = "", opened = false, over = false;
  const placed = new Set<string>(), asked = new Set<string>();
  const draw = () => {
    const people = known.get(store);
    if (over || store.stale(generation) || !people || answering) return;
    body = store.pages.get(page)?.body;
    const entries = journalEntries(body ?? "");
    const all = new Map(found.flatMap((of) => {
      // Two devices can write entries with one stamp: the one with the name counts.
      const stamped = entries.filter((e) => e.anchor === of.anchor).map((e) => e.text);
      const nth = Math.max(0, stamped.findIndex((text) => of.names.some((n) => text.toLowerCase().includes(n.word.toLowerCase()))));
      const list = stamped.length ? shown(store, page, of, stamped[nth]!, people) : [];
      return list.length ? [[placeOf(of.anchor, nth), list] as const] : [];
    }));
    // The store changes often, and the buttons keep their focus.
    const now = JSON.stringify([...all]);
    if (now !== drawn) { drawn = now; tell(all); }
  };
  let reading: Promise<void> | null = null, again = false;
  const read = () => {
    again = true;
    return reading ??= readNow().finally(() => { reading = null; });
  };
  const readNow = async () => {
    try {
      do {
        again = false;
        const now = await store.api.get<EntryNames[]>("/ai/which_person", { page_id: page });
        if (over || store.stale(generation)) return;
        found = now;
        version = store.extensionRecordsVersion;
        opened = runs(store);
        if (!opened) known.delete(store);
        else if (found.length) known.set(store, await everybody(store));
        draw();
        await place();
      } while (again);
    } catch (e) {
      if (!(e instanceof ApiError)) console.warn("The names in the entries could not be read", e);
    }
  };
  // An entry that the server read before this app wrote it.
  const place = async () => {
    for (const m of store.captureChat.messages) {
      const anchor = m.written && m.pageId && store.serverId(m.pageId) === page && /^\*\*([\d:]+)/.exec(m.written)?.[1];
      if (!anchor || !m.run?.unclear_names || m.run.status === "running" || placed.has(m.run.id) || found.some((of) => of.run === m.run!.id)) continue;
      placed.add(m.run.id);
      await store.api.post(`/ai/runs/${m.run.id}/which_person`, { page_id: page, anchor });
      again = true;
    }
  };
  const changed = () => {
    const mine = store.captureChat.messages.find((m) => m.run?.unclear_names && m.run.status !== "running" && !asked.has(m.run.id));
    if (mine) asked.add(mine.run!.id);
    if (mine || (found.length && (version !== store.extensionRecordsVersion || opened !== runs(store)))) void read();
    else if (found.length && body !== store.pages.get(page)?.body) draw();
  };
  const told = () => void read();
  store.addEventListener("change", changed);
  store.sheetWatch.add(told);
  const all = readers.get(store) ?? new Set();
  readers.set(store, all.add(read));
  void read();
  return () => {
    over = true;
    store.removeEventListener("change", changed);
    store.sheetWatch.delete(told);
    all.delete(read);
  };
}
// While an answer changes the server and then the note, what shows stays.
let answering = 0;
const readers = new WeakMap<Store, Set<() => Promise<void>>>();

// `person`: an id, "new" for somebody who isn't in People yet, or null to take
// the answer back. The entry's link follows what the server answers.
export async function answer(store: Store, which: Which, person: string | null) {
  const { generation } = store;
  const again = () => Promise.all([...readers.get(store) ?? []].map((read) => read()));
  answering++;
  try {
    const now = await store.api.post<EntryNames>(`/ai/runs/${which.run}/which_person`, { key: which.key, person });
    if (store.stale(generation)) return;
    const id = now.names.find((n) => n.key === which.key)?.chosen;
    const people = known.get(store) ?? new Map<string, Known>();
    if (id && savedAutonomy(store).link !== "off") await store.captureChat.reword(which.page, which.anchor, (entry) => linked(entry, which.word, id, people).entry);
    if (!id && which.chosen) {
      const hrefs = [which.chosen, kept(which.chosen)].map((old) => referenceHref("people", old));
      await store.captureChat.reword(which.page, which.anchor, (entry) => {
        const own = [...entry.matchAll(LINK)].filter((m) => hrefs.includes(m[2]!));
        const at = own.find((m) => same(bare(m[1]!), which.word)) ?? own[0];
        return at ? entry.slice(0, at.index) + bare(at[1]!) + entry.slice(at.index + at[0].length) : entry;
      });
    }
    if (which.waits || which.made || person === "new") await store.refresh();
  } finally {
    answering--;
    // Also after a refusal: another device may have answered.
    if (!store.stale(generation)) await again();
  }
}

// Everybody in People, for the search.
export async function choices(store: Store): Promise<Person[]> {
  const all = [...(await everybody(store)).values()].sort((a, b) => a.name.localeCompare(b.name));
  return all.map((p) => ({ id: p.id, name: p.name, detail: p.facts[0] ?? "" }));
}

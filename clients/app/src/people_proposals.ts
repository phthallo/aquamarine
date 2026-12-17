// The people named in a short answer, such as Personal's "Who are the
// people you see or talk to most?": found by the person's model or by the
// plain parser here, matched to People's records on the device, and written
// to People when the person keeps them. Loaded only with the tray's list.

export type Span = [number, number];
export type FoundPerson = { name: string; span: Span; relation: string; confidence: number };
// "Ana is Sam's partner" is from Ana, to Sam, kind partner.
export type FoundLink = { from: number; to: number; kind: string };
export type Skipped = { text: string; span: Span; reason: "group" | "place" };
export type Found = { people: FoundPerson[]; relations: FoundLink[]; skipped: Skipped[] };

export const MAX_PEOPLE = 20;
const MAX_KIND = 40;
// Below this a name starts on the "Not added" line.
const SURE = 0.5;

// Parser ---------------------------------------------------------------------

const RELATIONS: Record<string, string> = {
  mum: "mother", mom: "mother", mam: "mother", mother: "mother", dad: "father", father: "father",
  sis: "sister", sister: "sister", sisters: "sister", bro: "brother", brother: "brother", brothers: "brother",
  sibling: "sibling", siblings: "sibling", parent: "parent", parents: "parent",
  bf: "boyfriend", boyfriend: "boyfriend", gf: "girlfriend", girlfriend: "girlfriend",
  wife: "wife", husband: "husband", partner: "partner", partners: "partner", spouse: "spouse",
  son: "son", sons: "son", daughter: "daughter", daughters: "daughter",
  kid: "child", kids: "child", child: "child", children: "child",
  nan: "grandmother", nana: "grandmother", gran: "grandmother", granny: "grandmother", grandma: "grandmother", grandmother: "grandmother",
  grandad: "grandfather", granddad: "grandfather", grandpa: "grandfather", grandfather: "grandfather",
  aunt: "aunt", auntie: "aunt", uncle: "uncle", cousin: "cousin", cousins: "cousin", niece: "niece", nephew: "nephew",
  friend: "friend", friends: "friend", mate: "friend", bestie: "best friend",
  coworker: "coworker", coworkers: "coworker", colleague: "coworker", colleagues: "coworker", workmate: "coworker",
  flatmate: "flatmate", roommate: "roommate", housemate: "housemate",
  neighbour: "neighbour", neighbor: "neighbor", boss: "boss", manager: "manager"
};
// Family words that name someone on their own: "mum n dad".
const FAMILY_NAMES = new Set(["mum", "mom", "mam", "dad", "nan", "nana", "gran", "granny", "grandma", "grandad", "granddad", "grandpa"]);
const PLURAL = new Set(["kids", "children", "parents", "sisters", "brothers", "siblings", "sons", "daughters", "friends", "cousins", "partners"]);
const SHORTHAND: Record<string, string> = { frm: "from", w: "with" };
// Words after which the rest of a piece is a place or a description.
const CUT = new Set(["from", "frm", "in", "at", "near", "who", "whom"]);
const STOP = new Set(("a an the my our your i me myself we us you mostly just really also obvs probably maybe usually " +
  "who whom with work works working home most some lots of or but nobody noone no one anyone everyone people very " +
  "on in from near frm to for is are be too only like im most every day days week weeks weekend weekends sunday sundays " +
  "saturday saturdays").split(" "));
const GROUP_END = /^(?:the|my|our)\s+(?:\S+\s+){0,3}(?:crew|lot|gang|team|group|club|squad|folks|lads|guys|girls|kids|family)$/;
const GROUP_START = /^(?:everyone|everybody|people|folks|friends)\b/;

// `spaced`: only spaces since the word before, so a name can run on.
type Word = { text: string; lower: string; start: number; end: number; possessive: boolean; spaced: boolean };

function wordsIn(text: string, from: number, to: number): Word[] {
  const out: Word[] = [];
  const re = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’.-]*/gu;
  const piece = text.slice(from, to);
  let before = from;
  for (const m of piece.matchAll(re)) {
    let raw = m[0].replace(/[.'’-]+$/, "");
    const possessive = /['’]s$/i.test(raw);
    if (possessive) raw = raw.slice(0, -2);
    const start = from + m.index;
    const lower = raw.toLowerCase();
    out.push({ text: raw, lower: SHORTHAND[lower] ?? lower, start, end: start + raw.length, possessive, spaced: /^\s+$/.test(text.slice(before, start)) });
    before = start + m[0].length;
  }
  return out;
}

const capital = (w: Word) => /^\p{Lu}/u.test(w.text);

// Levenshtein distance of at most one.
function nearly(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// What a word means as a relation, with one typo allowed against words of
// five letters or more ("sistr"), so names such as Kate are not "mate".
function relationWord(lower: string, typos = true): string | null {
  if (Object.hasOwn(RELATIONS, lower)) return RELATIONS[lower];
  if (!typos || lower.length < 4) return null;
  const near = Object.keys(RELATIONS).find((k) => k.length >= 5 && nearly(lower, k));
  return near ? RELATIONS[near] : null;
}

// "kids", "flatmates": a relation word that names more than one person.
const plural = (lower: string) => PLURAL.has(lower) || (lower.endsWith("s") && Object.hasOwn(RELATIONS, lower.slice(0, -1)));

// A relation as typed in brackets: a known word, else the text itself,
// kept as typed when it is short and in capitals ("GP").
function relationText(text: string) {
  const t = text.trim().replace(/\s+/g, " ");
  if (!t) return "";
  const known = !t.includes(" ") && relationWord(t.toLowerCase());
  if (known) return known;
  if (/^\p{Lu}{2,4}$/u.test(t)) return t;
  return t.toLowerCase().slice(0, MAX_KIND);
}

// A capitalised word is a name unless it is exactly a relation word.
function namePart(w: Word) {
  return !STOP.has(w.lower) && !w.possessive && (FAMILY_NAMES.has(w.lower) || !relationWord(w.lower, !capital(w)));
}

// The words naming the one person in `ws`: a run of up to three capitalised
// words, else a family word, else (when the answer has no capitals) the
// first word that is not a stop or relation word.
function nameIn(ws: Word[], lowerAnswer: boolean): Word[] | null {
  const cut = ws.findIndex((w, i) => i > 0 && CUT.has(w.lower));
  const head = cut < 0 ? ws : ws.slice(0, cut);
  const at = head.findIndex((w) => capital(w) && namePart(w));
  if (at >= 0) {
    const run = [head[at]];
    for (let i = at + 1; i < head.length && run.length < 3 && head[i].spaced && capital(head[i]) && namePart(head[i]); i++) run.push(head[i]);
    return run;
  }
  const family = head.find((w) => FAMILY_NAMES.has(w.lower));
  if (family) return [family];
  if (!lowerAnswer) return null;
  const plain = head.find(namePart);
  return plain ? [plain] : null;
}

function nameText(text: string, run: Word[]) {
  const name = text.slice(run[0].start, run[run.length - 1].end);
  return name === name.toLowerCase() ? name.replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : name;
}

// What the person named by `name` is to the writer, from brackets, a family
// word in the name, a relation word, or "from work" and the like. `skip`
// are words already used, the name's included.
function relationIn(text: string, ws: Word[], name: Word[], skip: Set<Word>, from: number, to: number) {
  const bracket = /\(([^)]{1,40})\)/.exec(text.slice(from, to));
  if (bracket) return relationText(bracket[1]);
  for (const w of name) if (FAMILY_NAMES.has(w.lower)) return RELATIONS[w.lower];
  for (const w of ws) {
    if (skip.has(w) || w.possessive) continue;
    const r = relationWord(w.lower);
    if (r && !STOP.has(w.lower)) return r;
  }
  const said = ws.filter((w) => !skip.has(w)).map((w) => w.lower).join(" ");
  return /\b(?:from|at) work\b|\bwork(?:s|ing)? with\b|\bwork together\b/.test(said) ? "coworker" : "";
}

type Piece = { from: number; to: number; newPart: boolean; and: boolean };

function piecesOf(text: string): Piece[] {
  const out: Piece[] = [];
  const sep = /(;|\n|\s+[—–-]\s+)|(,|\s+(?:and|&|n|\+)\s+)/giu;
  let at = 0;
  let newPart = true;
  let and = false;
  for (const m of text.matchAll(sep)) {
    out.push({ from: at, to: m.index, newPart, and });
    newPart = !!m[1];
    and = !m[1] && m[2].trim() !== ",";
    at = m.index + m[0].length;
  }
  out.push({ from: at, to: text.length, newPart, and });
  return out.filter((p) => text.slice(p.from, p.to).trim());
}

// The plain parser, used when the AI is off or fails. See the rules in
// docs/audit/2026-12-17-people-from-answers-plan.md.
export function parseAnswer(text: string): Found {
  const people: FoundPerson[] = [];
  const relations: FoundLink[] = [];
  const skipped: Skipped[] = [];
  const lowerAnswer = text === text.toLowerCase();
  const add = (name: string, span: Span, relation: string) => {
    const at = people.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    if (at >= 0) {
      if (!people[at].relation) people[at].relation = relation;
      return at;
    }
    people.push({ name, span, relation, confidence: 1 });
    return people.length - 1;
  };
  const link = (from: number, to: number, kind: string | null) => {
    if (kind && from !== to && !relations.some((r) => (r.from === from && r.to === to) || (r.from === to && r.to === from))) relations.push({ from, to, kind });
  };
  let last: number | null = null;
  let carry: { to: number; kind: string } | null = null;
  // The people named one after another with "and", and what a plural word
  // before the first of them made them all ("my flatmates Priya and Tom").
  let group: number[] = [];
  let shared = "";
  for (const piece of piecesOf(text)) {
    if (piece.newPart) { last = null; group = []; }
    if (!piece.and) { carry = null; shared = ""; }
    const raw = text.slice(piece.from, piece.to).replace(/^\s*[-*•]\s+/, "");
    const lower = raw.trim().toLowerCase();
    if (/\(\s*(?:me|myself)\s*\)/.test(lower)) continue;
    const ws = wordsIn(text, piece.from, piece.to);
    if (!ws.length) continue;
    if (GROUP_END.test(lower) || GROUP_START.test(lower)) {
      const start = ws[0].start;
      const end = ws[ws.length - 1].end;
      skipped.push({ text: text.slice(start, end), span: [start, end], reason: "group" });
      continue;
    }
    const person = (run: Word[], used: Set<Word> = new Set()) => {
      for (const w of run) used.add(w);
      return add(nameText(text, run), [run[0].start, run[run.length - 1].end], relationIn(text, ws, run, used, piece.from, piece.to));
    };
    // "Ana is Sam's partner"
    const is = ws.findIndex((w, i) => i > 0 && w.lower === "is" && ws[i + 1]?.possessive && relationWord(ws[i + 2]?.lower ?? ""));
    if (is > 0) {
      const a = nameIn(ws.slice(0, is), lowerAnswer);
      const b = ws[is + 1];
      if (a) {
        const from = add(nameText(text, a), [a[0].start, a[a.length - 1].end], "");
        const to = add(nameText(text, [b]), [b.start, b.end], "");
        link(from, to, relationWord(ws[is + 2].lower));
        last = from;
        group = [from];
        continue;
      }
    }
    // "Sam's kids Leo", "Jen's dad Bill"
    const own = ws.findIndex((w, i) => w.possessive && relationWord(ws[i + 1]?.lower ?? ""));
    if (own >= 0) {
      const kindWord = ws[own + 1];
      const a = nameIn(ws.slice(own + 2), lowerAnswer);
      if (a) {
        const b = ws[own];
        const to = add(nameText(text, [b]), [b.start, b.end], "");
        const from = person(a, new Set([b, kindWord]));
        const kind = relationWord(kindWord.lower);
        link(from, to, kind);
        carry = plural(kindWord.lower) && kind ? { to, kind } : null;
        last = from;
        group = [from];
        continue;
      }
    }
    // "her partner Ben", "his sister Inés"
    if (last !== null && ["her", "his", "their"].includes(ws[0].lower) && relationWord(ws[1]?.lower ?? "")) {
      const a = nameIn(ws.slice(2), lowerAnswer);
      if (a) {
        const from = person(a, new Set([ws[0], ws[1]]));
        link(from, last, relationWord(ws[1].lower));
        last = from;
        group = [from];
        continue;
      }
    }
    // "Dad are partners", after "Mum and"
    const are = ws.findIndex((w, i) => i > 0 && w.lower === "are" && relationWord(ws[i + 1]?.lower ?? ""));
    if (are > 0 && last !== null && piece.and) {
      const a = nameIn(ws.slice(0, are), lowerAnswer);
      if (a) {
        const from = person(a, new Set([ws[are], ws[are + 1]]));
        link(from, last, relationWord(ws[are + 1].lower));
        last = from;
        group = [...group, from];
        continue;
      }
    }
    const run = nameIn(ws, lowerAnswer);
    if (!run) {
      // "Sam, my sister": the piece describes the person before it, or
      // everyone in "Priya and Tom, my flatmates".
      const relation = relationIn(text, ws, [], new Set(), piece.from, piece.to);
      const who = ws.some((w) => plural(w.lower)) && group.length > 1 ? group : last === null ? [] : [last];
      for (const p of who) if (!people[p].relation) people[p].relation = relation;
      continue;
    }
    const at = person(run);
    if (carry) link(at, carry.to, carry.kind);
    if (piece.and && shared && !people[at].relation) people[at].relation = shared;
    else if (!piece.and && ws.some((w) => w.start < run[0].start && plural(w.lower))) shared = people[at].relation;
    group = piece.and ? [...group, at] : [at];
    last = at;
  }
  return { people, relations, skipped };
}

// Matching -------------------------------------------------------------------

export type Entry = { person_id: string; kind: string };
export type PersonRecord = { id: string; name: string; nickname: string; kind: string; relationships: Entry[] };

// One proposed person. `candidate` is the People record the name may be;
// `linked` says the row is that record rather than a new person.
export type Row = { name: string; typed: string; span: Span; relation: string; candidate: PersonRecord | null; linked: boolean; dropped: boolean };
export type Link = { from: number; to: number; kind: string; dropped: boolean };
export type Proposal = { rows: Row[]; links: Link[]; skipped: string[] };

const NICKNAMES: Record<string, string> = {
  bill: "william", will: "william", bob: "robert", rob: "robert", liz: "elizabeth", beth: "elizabeth",
  kate: "katherine", katie: "katherine", jim: "james", mike: "michael", tom: "thomas", dave: "david",
  chris: "christopher", alex: "alexander", nick: "nicholas", steve: "stephen", jen: "jennifer", sue: "susan"
};

const lowerOf = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const firstOf = (s: string) => lowerOf(s).split(" ")[0];

// "Sam" or "Sammy" for "Samantha".
function shortFor(name: string, full: string) {
  if (name === full) return false;
  if (NICKNAMES[name] === full) return true;
  const stem = name.replace(/(?:ie|ey|y)$/, "").replace(/(.)\1$/, "$1");
  return stem.length >= 3 && full.startsWith(stem);
}

// The People record a name is, by full name or nickname, then by a first
// name only one person has; otherwise a likely record to offer.
function matchOne(name: string, records: PersonRecord[]): { candidate: PersonRecord | null; linked: boolean } {
  const n = lowerOf(name);
  const exact = records.filter((r) => lowerOf(r.name) === n || (r.nickname && lowerOf(r.nickname) === n));
  if (exact.length) return { candidate: exact[0], linked: exact.length === 1 };
  if (n.includes(" ")) return { candidate: null, linked: false };
  const sameFirst = records.filter((r) => firstOf(r.name) === n);
  if (sameFirst.length) return { candidate: sameFirst[0], linked: sameFirst.length === 1 };
  return { candidate: records.find((r) => shortFor(n, firstOf(r.name))) ?? null, linked: false };
}

export type ProposeOptions = { self?: string; places?: string[] };

// The list shown for `found`: the signed-in person dropped, unsure names
// and names of places in the memory note put on the "Not added" line.
export function propose(found: Found, text: string, records: PersonRecord[], options: ProposeOptions = {}): Proposal {
  const self = options.self ? lowerOf(options.self) : "";
  const places = new Set((options.places ?? []).flatMap((p) => [...p.matchAll(/\p{Lu}[\p{L}\p{M}'’-]*/gu)].map((m) => m[0].toLowerCase())));
  const kept: number[] = [];
  const rows: Row[] = [];
  found.people.forEach((p, i) => {
    const n = lowerOf(p.name);
    if (rows.length >= MAX_PEOPLE || (self && (n === self || n === firstOf(self)))) return;
    const place = places.has(n);
    kept[i] = rows.length;
    rows.push({ name: p.name, typed: text.slice(p.span[0], p.span[1]), span: p.span, relation: p.relation, ...matchOne(p.name, records), dropped: place || p.confidence < SURE });
  });
  const links = found.relations.flatMap((r) => {
    const from = kept[r.from];
    const to = kept[r.to];
    return from === undefined || to === undefined ? [] : [{ from, to, kind: r.kind.toLowerCase().slice(0, MAX_KIND), dropped: false }];
  });
  // A place is left out: the answer is about people.
  return { rows, links, skipped: found.skipped.filter((s) => s.reason === "group").map((s) => s.text) };
}

// A row that needs no write: the record it is already says what they are.
export const inPeople = (row: Row) => row.linked && !!row.candidate?.kind;
export const willCreate = (row: Row) => !row.dropped && !row.linked;
export const willUpdate = (row: Row) => !row.dropped && row.linked && !row.candidate?.kind && !!row.relation.trim();
export const linkShown = (p: Proposal, l: Link) => !p.rows[l.from].dropped && !p.rows[l.to].dropped;

// Writing --------------------------------------------------------------------

// People's own table of kinds and their inverse (community/people/main.js).
const INVERSE: Record<string, string> = {
  partner: "partner", spouse: "spouse", parent: "child", child: "parent", sibling: "sibling", friend: "friend",
  coworker: "coworker", roommate: "roommate", neighbor: "neighbor", ex: "ex",
  mother: "child", father: "child", son: "parent", daughter: "parent", sister: "sibling", brother: "sibling",
  husband: "spouse", wife: "spouse", boyfriend: "partner", girlfriend: "partner"
};

type Data = Record<string, unknown>;
export interface PeopleApi {
  get(id: string): Promise<{ id: string; data: Data }>;
  create(data: Data): Promise<{ id: string; data: Data }>;
  update(id: string, data: Data): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

export type Applied = {
  created: { id: string; row: Row }[];
  updated: { id: string; kind: string; row: Row }[];
  // Rows matched to a record that already had what they are.
  kept: { id: string; row: Row }[];
  entries: { id: string; entry: Entry }[];
};

const entriesOf = (data: Data): Entry[] => Array.isArray(data.relationships) ? data.relationships as Entry[] : [];
const closeKind = (data: Data) => {
  const kind = (data.close as { kind?: unknown } | null | undefined)?.kind;
  return typeof kind === "string" ? kind.trim() : "";
};

// Writes the rows and links kept, one at a time. A failed write stops the
// rest; what was written is in `applied` either way, for Undo.
export async function apply(p: Proposal, api: PeopleApi): Promise<{ applied: Applied; error: Error | null }> {
  const applied: Applied = { created: [], updated: [], kept: [], entries: [] };
  const ids: (string | null)[] = p.rows.map(() => null);
  try {
    for (const [i, row] of p.rows.entries()) {
      if (row.dropped) continue;
      const kind = row.relation.trim().slice(0, 60);
      if (!row.linked || !row.candidate) {
        const made = await api.create(kind ? { name: row.name.trim(), close: { kind } } : { name: row.name.trim() });
        ids[i] = made.id;
        applied.created.push({ id: made.id, row });
        continue;
      }
      ids[i] = row.candidate.id;
      if (!kind) { applied.kept.push({ id: row.candidate.id, row }); continue; }
      // Read again: what they are may have been set since the list was made.
      const now = await api.get(row.candidate.id);
      if (closeKind(now.data)) { applied.kept.push({ id: row.candidate.id, row }); continue; }
      await api.update(row.candidate.id, { close: { kind } });
      applied.updated.push({ id: row.candidate.id, kind, row });
    }
    // "A is B's kind" goes on B; its inverse, when People has one, on A.
    const adds = new Map<string, Entry[]>();
    const want = (on: string, entry: Entry) => adds.set(on, [...(adds.get(on) ?? []), entry]);
    for (const l of p.links) {
      const a = ids[l.from];
      const b = ids[l.to];
      if (l.dropped || !a || !b || a === b) continue;
      want(b, { person_id: a, kind: l.kind });
      if (INVERSE[l.kind]) want(a, { person_id: b, kind: INVERSE[l.kind] });
    }
    const pairs = [...adds.entries()];
    const current = new Map<string, Entry[]>();
    for (const [id] of pairs) current.set(id, entriesOf((await api.get(id)).data));
    const known = (x: string, y: string) => (current.get(x) ?? []).some((e) => e.person_id === y) || (current.get(y) ?? []).some((e) => e.person_id === x);
    for (const [id, entries] of pairs) {
      const fresh = entries.filter((e) => !known(id, e.person_id));
      if (!fresh.length) continue;
      await api.update(id, { relationships: [...(current.get(id) ?? []), ...fresh] });
      for (const entry of fresh) applied.entries.push({ id, entry });
    }
    return { applied, error: null };
  } catch (e) {
    return { applied, error: e instanceof Error ? e : new Error(String(e)) };
  }
}

// Takes back what `apply` wrote: its relationship entries, then what it set
// a matched person to be (when still the same), then the people it made.
export async function undo(applied: Applied, api: PeopleApi) {
  const made = new Set(applied.created.map((c) => c.id));
  const byRecord = new Map<string, Entry[]>();
  for (const { id, entry } of applied.entries) if (!made.has(id)) byRecord.set(id, [...(byRecord.get(id) ?? []), entry]);
  for (const [id, entries] of byRecord) {
    const now = entriesOf((await api.get(id)).data);
    const left = now.filter((e) => !entries.some((x) => x.person_id === e.person_id && x.kind === e.kind));
    if (left.length !== now.length) await api.update(id, { relationships: left });
  }
  for (const u of applied.updated) {
    if (closeKind((await api.get(u.id)).data) === u.kind) await api.update(u.id, { close: null });
  }
  for (const c of applied.created) await api.remove(c.id);
}

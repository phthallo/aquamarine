import { addDays } from "./calendar";
import { datePhrases, type DatePhrase, type DateOrder } from "./date_phrases";
import { convertsTime } from "./line_values/zones";
import { listBlocks } from "./live_list";
import { wasmLoaded } from "./wasm";
import { isoDate, workspaceToday } from "./format";
import { typoDistance, typoName } from "./fuzzy";
import { entryAnchor, stampLength } from "./journal";
import { dateWordSpans } from "./note_dates";
import { ERRAND, INTENT, isDeadline, NOT_INTENT, OCCASION, opensPlan, PLAN_WORD } from "./plan_words";
import { clauseBounds, MASK, sentenceBounds, TABLE_ROW, type Span } from "./suggest_card";

export { MASK };

// Suggestions while writing: names of notes, people and tags, and day and
// time phrases, found in the text of a note as it is typed. Everything here
// runs on the device from records it already has.

export type SuggestionRef =
  | { kind: "note"; id: string; title: string }
  // An entry in an extension's collection, such as a person or a recipe.
  // `prefix` and `saved` are the claim's prefix and the name a reference
  // link saves, as the reference picker writes them; `collection` is the
  // name the menu shows ("People"); `person` that the entry is someone in
  // People.
  | { kind: "record"; extensionId: string; recordId: string; name: string; prefix: string; saved?: string | undefined; collection: string; person: boolean }
  | { kind: "tag"; name: string }
  | { kind: "date"; date: string | null; time: string | null; end?: string; weekdayDiffers?: boolean };

export type SuggestionKind = SuggestionRef["kind"];

// One match: offsets into the text it was found in, the records it may
// stand for (several when a name is shared), and how sure the match is,
// from 0 to 1.
export interface Suggestion {
  from: number;
  to: number;
  text: string;
  kind: SuggestionKind;
  refs: SuggestionRef[];
  confidence: number;
  // A collection entry matched with a typo ("alcie" for Alice): offered,
  // never linked or added to a record on its own.
  fuzzy?: boolean;
}

export interface Known {
  notes: { id: string; title: string; aliases: string[] }[];
  records: { extensionId: string; recordId: string; name: string; prefix: string; saved?: string | undefined; aliases?: string[]; collection: string; person: boolean }[];
  tags: string[];
}

// Names that are also everyday words; written in lower case they are
// taken as the word, not the record.
const EVERYDAY = new Set(["will", "may", "june", "april", "august", "mark", "rose", "bill", "pat", "sue", "grace", "hope", "joy", "faith", "art", "rob", "jack", "ray", "dawn", "sky", "summer", "amber", "ruby", "max", "guy", "frank", "gene", "don", "nick", "carol", "sage", "iris", "lily", "olive", "penny", "ivy", "rich", "chase", "drew", "lane", "page", "rock", "stone", "wood", "king", "young", "white", "black", "brown", "green", "bell", "hunter", "baker", "cook", "miller", "taylor", "carter", "mason", "parker", "harper"]);
// Everyday words that are often a note's or an entry's whole name. A
// capital does not make one a name ("six more Home screen widgets").
const COMMON = new Set(["home", "work", "school", "house", "garden", "kitchen", "office", "family", "friends", "people", "health", "fitness", "food", "meals", "recipes", "travel", "trips", "holiday", "holidays", "money", "budget", "finance", "finances", "shopping", "ideas", "idea", "notes", "note", "tasks", "task", "todo", "lists", "list", "projects", "project", "plans", "plan", "planning", "goals", "goal", "habits", "journal", "diary", "daily", "weekly", "monthly", "today", "week", "calendar", "events", "meetings", "meeting", "inbox", "archive", "settings", "search", "help", "start", "index", "overview", "summary", "review", "research", "reading", "writing", "books", "book", "music", "movies", "films", "games", "sport", "sports", "study", "maths", "science", "history", "english", "design", "code", "bugs", "bug", "features", "testing", "tests", "test", "release", "android", "desktop", "mobile", "phone", "web", "server", "app", "team", "client", "clients", "marketing", "sales", "support", "personal", "private", "general", "random", "misc", "other", "questions", "resources", "links", "templates", "template", "draft", "drafts", "life", "car", "pets", "dog", "cat", "garage", "christmas", "birthday", "birthdays", "wedding", "party", "gifts"]);

// Matches below this are kept but not shown.
export const SHOW_AT = 0.6;
// A match shows once it has held across this many edits after a word
// boundary, or at once when its line or sentence is finished.
export const HOLD = 3;
// Shorter names are left out: they match inside ordinary sentences.
const MIN_NAME = 3;

const WORD = /[\p{L}\p{N}]+/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;

// `part` is one word of a person's name, which may name someone else.
interface Entry { name: string; refs: SuggestionRef[]; part?: boolean }
const TITLES = new Set(["dr", "mr", "mrs", "ms", "mx", "prof"]);

// Known names by their first word, longest first.
export class Vocabulary {
  private byFirst = new Map<string, Entry[]>();
  // Collection entries by first letter and word count, for names written
  // with a typo.
  private byLetter = new Map<string, Entry[]>();

  constructor(known: Known, self: string[] = []) {
    const skip = new Set(self.map((s) => s.trim().toLowerCase()));
    const add = (name: string, ref: SuggestionRef, part = false) => {
      const lower = name.trim().replace(/\s+/g, " ").toLowerCase();
      if (lower.length < MIN_NAME || skip.has(lower)) return;
      const first = lower.match(WORD)?.[0];
      if (!first || !lower.startsWith(first)) return;
      const list = this.byFirst.get(first) ?? [];
      const entry = list.find((e) => e.name === lower);
      if (entry) {
        if (!entry.refs.some((r) => refKey(r) === refKey(ref))) entry.refs.push(ref);
        entry.part &&= part;
      } else {
        list.push({ name: lower, refs: [ref], part });
      }
      this.byFirst.set(first, list);
    };
    for (const n of known.notes) {
      const ref: SuggestionRef = { kind: "note", id: n.id, title: n.title };
      add(n.title, ref);
      for (const alias of n.aliases) add(alias, ref);
    }
    for (const r of known.records) {
      const ref: SuggestionRef = { kind: "record", extensionId: r.extensionId, recordId: r.recordId, name: r.name, prefix: r.prefix, saved: r.saved, collection: r.collection, person: r.person };
      add(r.name, ref);
      for (const alias of r.aliases ?? []) add(alias, ref);
      // Someone in People is mostly written by their first name, or by
      // their surname after a title ("Dr. Patel").
      const names = r.person ? r.name.match(WORD) ?? [] : [];
      if (names.length > 1) add(TITLES.has(names[0].toLowerCase()) ? names.at(-1)! : names[0], ref, true);
    }
    for (const t of known.tags) add(t, { kind: "tag", name: t });
    for (const list of this.byFirst.values()) {
      list.sort((a, b) => b.name.length - a.name.length);
      for (const entry of list) {
        const words = entry.name.split(" ").length;
        if (entry.refs[0].kind !== "record" || entry.name.length < 4 || EVERYDAY.has(entry.name)) continue;
        const key = `${entry.name[0]}${words}`;
        this.byLetter.set(key, [...(this.byLetter.get(key) ?? []), entry]);
      }
    }
  }

  candidates(firstWord: string) { return this.byFirst.get(firstWord) ?? []; }

  // Whether a word starts a known name exactly; such a word is never read
  // as another name with a typo.
  knows(word: string) { return this.byFirst.has(word); }

  // Collection entries that `typed` (`words` words) is with one typo.
  near(typed: string, words: number) {
    const lower = typed.replace(/\s+/g, " ").toLowerCase();
    return (this.byLetter.get(`${lower[0]}${words}`) ?? []).filter((e) => typoName(lower, e.name));
  }

  // Whether a known name is longer than `typed` and starts with it, so the
  // person may still be typing it.
  extends(typed: string) {
    const lower = typed.replace(/\s+/g, " ").toLowerCase();
    const first = lower.match(WORD)?.[0];
    return !!first && lower.startsWith(first) && this.candidates(first).some((e) => e.name.length > lower.length && e.name.startsWith(lower));
  }
}

export function refKey(ref: SuggestionRef) {
  switch (ref.kind) {
    case "note": return `note:${ref.id}`;
    case "record": return `record:${ref.extensionId}/${ref.recordId}`;
    case "tag": return `tag:${ref.name.toLowerCase()}`;
    case "date": return "date";
  }
}

// Text a suggestion is never made in, masked: links and addresses, wikilinks
// (a [[ not yet closed runs to the end), tags and reference prefixes already
// written, and Markdown code and links in source text.
const NEVER = [
  /`+[^`]*`+/g,
  /!?\[\[[^\]\n]*(?:\]\]|$)/g,
  /!?\[[^\]\n]*\]\([^)\n]*\)/g,
  /<[a-z][a-z0-9+.-]*:[^>\s]*>/gi,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>]*/gi,
  /\bwww\.[^\s<>]*/gi,
  /\b(?:mailto|aquamarine):[^\s<>)]*/gi,
  /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g,
  /(?<![\p{L}\p{N}&])#[\p{L}\p{N}_/-]+/gu,
  /(?<=^|[\s(])[@%&^~$!][^\s]*/gu
];

// With `prefixed`, words after a reference prefix are left for the
// mentions pass.
export function maskText(text: string, prefixed = false) {
  // "on 21 November [[2026-11-21]]": the words are the link's, and already
  // name their day.
  let out = text;
  for (const s of dateWordSpans(text)) out = out.slice(0, s.from) + MASK.repeat(s.to - s.from) + out.slice(s.to);
  for (const pattern of prefixed ? NEVER.slice(0, -1) : NEVER) out = out.replace(pattern, (m) => MASK.repeat(m.length));
  return out;
}

// A claim's prefix typed before a name and left as text: "@greg".
const MENTION = /(?<=^|[\s(])([@%&^~$!])(?=[\p{L}\p{N}])/gu;

function mentions(text: string, vocab: Vocabulary): Suggestion[] {
  const open = maskText(text, true);
  const out: Suggestion[] = [];
  for (const m of open.matchAll(MENTION)) {
    const after = m.index + 1;
    const word = open.slice(after).match(/^[\p{L}\p{N}]+/u)?.[0];
    if (!word) continue;
    for (const entry of vocab.candidates(word.toLowerCase())) {
      const refs = entry.refs.filter((r) => r.kind === "record" && r.prefix === m[1]);
      const end = after + entry.name.length;
      if (!refs.length || open.slice(after, end).replace(/[^\S\n]+/g, " ").toLowerCase() !== entry.name || (end < open.length && WORD_CHAR.test(open[end]))) continue;
      out.push({ from: m.index, to: end, text: text.slice(m.index, end), kind: "record", refs, confidence: 0.9 });
      break;
    }
  }
  return out;
}

// Words after which a lower-case word is likely a person: "with alcie",
// "w/ alcie", "ask briann".
const PERSON_LEAD = new Set(["with", "w", "call", "ring", "phone", "ask", "tell", "email", "text", "meet", "see", "ping", "message", "msg", "and", "for", "from", "to", "cc", "thank", "thanks", "invite", "remind"]);
const NEXT_WORDS = /^[\p{L}\p{N}]+(?:[\t ]+[\p{L}\p{N}]+){0,2}/u;

// A collection entry the words at `start` name with one typo. A single
// word that starts a known name, or is an everyday word, is never one. One word is a
// person's name only when capitalised mid-sentence or after a word like
// "with"; another entry's only when capitalised mid-sentence. Names of
// several words need no more.
function typoMatch(text: string, start: number, vocab: Vocabulary): { to: number; refs: SuggestionRef[] } | null {
  const words = text.slice(start).match(NEXT_WORDS)?.[0].split(/([\t ]+)/) ?? [];
  const first = words[0]?.toLowerCase();
  if (!first) return null;
  const word = vocab.knows(first) || EVERYDAY.has(first);
  const before = text.slice(0, start);
  const lead = before.match(/([\p{L}\p{N}]+)[\t /]*$/u)?.[1].toLowerCase();
  const capital = words[0][0] !== words[0][0].toLowerCase() && !startsSentence(before);
  for (let n = Math.ceil(words.length / 2); n >= 1; n--) {
    const typed = words.slice(0, n * 2 - 1).join("");
    const entries = vocab.near(typed, n).filter((e) => {
      if (n > 1) return true;
      if (word) return false;
      const person = e.refs.some((r) => r.kind === "record" && r.person);
      return capital || (person && !!lead && PERSON_LEAD.has(lead));
    });
    if (entries.length) return { to: start + typed.length, refs: entries.flatMap((e) => e.refs) };
  }
  return null;
}

const startsSentence = (before: string) => !plainLine(before) || /[.!?:;]\s*$/.test(before);

// Whether the words around a single-word name at [start, end) say that the
// name is meant and not the word: quotes, "see Home", "the Home note", the
// name alone on its line, or for a person what they do ("Mark called").
function namedByContext(text: string, start: number, end: number, person: boolean) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (/["“‘']$/.test(before) && /^["”’']/.test(after)) return true;
  if (person) return /^(?:['’]s\b|\s+(?:and|is|has|said|says|\p{L}{3,}ed)\b)/u.test(after) || PAST.has(after.match(/^\s+(\p{L}+)/u)?.[1].toLowerCase() ?? "");
  return /\b(?:see|see\s+also|cf\.?|link(?:ed)?\s+to|(?:added|moved)\s+to)\s+(?:the\s+|my\s+|our\s+)?$/i.test(before) && !/^\s+\p{L}/u.test(after)
    || /^\s+(?:note|page|doc|entry)\b/i.test(after);
}

// How sure a single-word name is. A capital counts only inside a sentence,
// where it is not there for the grammar.
function wordConfidence(text: string, start: number, end: number, person: boolean) {
  const seen = text.slice(start, end);
  const name = seen.toLowerCase();
  const capital = seen[0] !== name[0];
  const inside = capital && !startsSentence(text.slice(0, start));
  if (person && !EVERYDAY.has(name)) return capital ? 0.9 : SHOW_AT;
  if (inside && (person || !COMMON.has(name))) return 0.9;
  if (capital && namedByContext(text, start, end, person)) return 0.9;
  return capital && !COMMON.has(name) && !EVERYDAY.has(name) && plainLine(text).toLowerCase() === name ? 0.9 : 0.5;
}

function dateConfidence(p: DatePhrase) {
  if (p.date && p.time) return 0.9;
  // "today" alone is mostly a word in a sentence, not a plan.
  if (p.day === "today") return 0.4;
  return 0.7;
}

// The matches in one line or block of text, in order. `text` may already
// hold MASK characters where the editor knows not to look.
export function findSuggestions(text: string, vocab: Vocabulary, today = workspaceToday(), context: ContextDay | null = null, order: DateOrder = null): Suggestion[] {
  const masked = maskText(text);
  let found: Suggestion[] = mentions(text, vocab);
  WORD.lastIndex = 0;
  for (let w = WORD.exec(masked); w; w = WORD.exec(masked)) {
    const start = w.index;
    if (found.some((f) => start >= f.from && start < f.to)) continue;
    for (const entry of vocab.candidates(w[0].toLowerCase())) {
      const end = start + entry.name.length;
      const seen = masked.slice(start, end);
      // A name has no line break: accepting it would take the break out.
      if (seen.replace(/[^\S\n]+/g, " ").toLowerCase() !== entry.name || (end < masked.length && WORD_CHAR.test(masked[end]))) continue;
      const kind = entry.refs[0].kind;
      // A lower-case single word that names a note ("ideas") is usually
      // just the word; one that names a person ("greg") is usually them.
      const person = entry.refs.some((r) => r.kind === "record" && r.person);
      const named = person && !EVERYDAY.has(entry.name);
      const capital = seen[0] !== seen[0].toLowerCase();
      const sure = kind === "tag" ? 0.6 : entry.part ? (!named ? 0.5 : capital ? 0.75 : SHOW_AT) : /\s/.test(entry.name) ? 0.9 : wordConfidence(masked, start, end, person);
      found.push({ from: start, to: end, text: text.slice(start, end), kind, refs: entry.refs, confidence: sure });
      WORD.lastIndex = end;
      break;
    }
    if (found.at(-1)?.from === start) continue;
    const near = typoMatch(masked, start, vocab);
    if (near) {
      found.push({ from: start, to: near.to, text: text.slice(start, near.to), kind: "record", refs: near.refs, confidence: SHOW_AT, fuzzy: true });
      WORD.lastIndex = near.to;
    }
  }
  // "3pm sydney in london" is worked out in the note, not a plan to make.
  const phrases = convertsTime(plainLine(text), today) ? [] : daysNamed(masked, today, order);
  for (const p of phrases) {
    // A match that will not show leaves the day free, and "12 May" is a day
    // whoever May is. A longer name ("Friday club") and "@may" keep theirs.
    const day = p.date && /\d/.test(text.slice(p.from, p.to));
    const beats = (f: Suggestion) => f.confidence < SHOW_AT || (day && f.from >= p.from && f.to <= p.to && WORD_CHAR.test(text[f.from]));
    if (found.some((f) => p.from < f.to && p.to > f.from && !beats(f))) continue;
    found = found.filter((f) => p.from >= f.to || p.to <= f.from);
    const [start, end] = sentenceBounds(text, p.from, p.to);
    // "called the landlord fri", "should i call fri?": not a plan to make.
    const plan = !asked(lowered(text.slice(start, end + 1), vocab)) && !dayGone(text, p, vocab, today);
    const sure = plan ? dateConfidence(p) : Math.min(dateConfidence(p), SHOW_AT - 0.1);
    found.push({ from: p.from, to: p.to, text: text.slice(p.from, p.to), kind: "date", refs: [{ kind: "date", date: dayInContext(p, context), time: p.time, ...(p.end ? { end: p.end } : {}), ...(p.weekday_differs ? { weekdayDiffers: true } : {}) }], confidence: sure });
  }
  return found.sort((a, b) => a.from - b.from);
}

// Every day or time phrase read in `blocks`, suggested or not, in editor
// positions. Spell checkers flag some of them ("december", "tmrw", "fridy").
export function dateSpans(blocks: Block[]): { from: number; to: number }[] {
  return blocks.flatMap((b) => spansIn(b.text).map((p) => ({ from: b.from + p.from, to: b.from + p.to })));
}

// Read again for every line of the note on each key, of which only the
// line being typed in has changed.
const spanCache = new Map<string, { from: number; to: number }[]>();
function spansIn(text: string) {
  let spans = spanCache.get(text);
  if (!spans) {
    if (spanCache.size >= 5000) spanCache.clear();
    spans = datePhrases(maskText(text)).map((p) => ({ from: p.from, to: p.to }));
    if (wasmLoaded()) spanCache.set(text, spans);
  }
  return spans;
}

// A line or text block of the note: `from` is where its text starts in the
// editor, `box` that it is an open checkbox item, `task` that it is one or
// reads as a to-do. `level` is set on list items, larger when nested
// deeper; `heading` is a heading's level. `done`
// is a checked item or a struck-out line, which gets no suggestions;
// `ticked` is a checked checkbox item.
// `row` is a table's row in the source editor; in the rich one each cell is a
// block. `head` is a table's heading row, or a cell of it.
// `linked` holds the words and targets of links the rich editor masks in
// `text`, at their offsets and with the length they take there.
// `words` is `text` with the inline code that the rich editor masks in it, at
// the same offsets: what titles are made of.
// `entry` is the time in the stamp of the journal entry it is part of.
export interface Block { from: number; text: string; words?: string; task?: boolean; box?: boolean; level?: number; heading?: number; done?: boolean; ticked?: boolean; row?: boolean; head?: boolean; entry?: string; stamped?: boolean; linked?: { at: number; size: number; text: string; href: string }[] }

// The lines a block sits under, outermost first: its headings, the line
// ending in ":" that its list or lines follow, and the bullets it is nested
// in. `leadIn` is a line ending in ":" with lines under it.
export interface Place { chain: number[]; leadIn: boolean }

// At most this much of the lines above a paragraph goes with it to the AI.
export const MAX_CONTEXT = 300;
const LEAD_IN = /:\s*$/;
const LINE_MARKERS = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|>\s*)/;

// The text of `block` with its inline code, as the editor gives it back.
export const typedText = (block: Block) => block.words ?? block.text;

// The line of `text` that holds the character at `at`.
export function lineAt(text: string, at: number) {
  const end = text.indexOf("\n", at);
  return text.slice(at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0, end < 0 ? text.length : end);
}

export function plainLine(text: string) {
  return text.replace(LINE_MARKERS, "").replaceAll(MASK, "").trim();
}

// Whether a record may be made from `block` without asking: a table's heading
// names its column, and one word is as likely a name ("Book") as a task.
// Writing without spaces between words counts by its characters.
const WORDS = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}]|[\p{L}\p{N}][\p{L}\p{N}'’.:-]*/gu;
export const saysEnough = (block: Block) => !block.head && (plainLine(typedText(block)).match(WORDS)?.length ?? 0) > 1;

export function noteStructure(blocks: Block[]): Place[] {
  const places: Place[] = blocks.map(() => ({ chain: [], leadIn: false }));
  let headings: { level: number; i: number }[] = [];
  let items: { level: number; i: number }[] = [];
  let lead: number | null = null;
  // The last line with text was the lead-in or a plain line under it.
  let underLead = false;
  let blank = false;
  blocks.forEach((b, i) => {
    if (!plainLine(b.text)) { blank = true; return; }
    if (b.heading != null) {
      headings = headings.filter((h) => h.level < b.heading!);
      places[i].chain = headings.map((h) => h.i);
      headings.push({ level: b.heading, i });
      lead = null;
      items = [];
      underLead = false;
    } else if (b.level != null) {
      items = items.filter((x) => x.level < b.level!);
      places[i].chain = [...headings.map((h) => h.i), ...(lead != null ? [lead] : []), ...items.map((x) => x.i)];
      items.push({ level: b.level, i });
      underLead = false;
    } else {
      items = [];
      if (lead != null && !(underLead && !blank)) lead = null;
      places[i].chain = [...headings.map((h) => h.i), ...(lead != null ? [lead] : [])];
      underLead = lead != null;
      if (LEAD_IN.test(b.text) && plainLine(b.text).length <= MAX_CONTEXT) { lead = i; underLead = true; }
    }
    blank = false;
  });
  for (const place of places) {
    for (const j of place.chain) if (blocks[j].heading == null && blocks[j].level == null) places[j].leadIn = true;
  }
  return places;
}

// The lines a block sits under as one text, the nearest kept first when
// they are too long together.
export function contextText(blocks: Block[], place: Place) {
  const lines: string[] = [];
  let length = 0;
  for (const j of [...place.chain].reverse()) {
    const line = plainLine(typedText(blocks[j]));
    if (!lines.length) { lines.unshift(line.slice(0, MAX_CONTEXT)); length = lines[0].length; continue; }
    if (length + line.length + 1 > MAX_CONTEXT) break;
    lines.unshift(line);
    length += line.length + 1;
  }
  return lines.join("\n");
}

// The day the lines a block sits under name, nearest first; `week` when it
// is "next week", whose weekdays the lines under it then fall in.
export interface ContextDay { date: string; week: boolean; text: string }

export function contextDay(blocks: Block[], place: Place, anchor: string): ContextDay | null {
  for (const j of [...place.chain].reverse()) {
    const day = dayIn(blocks[j].text, anchor);
    if (day) return day;
  }
  return null;
}

// Asked for the same headings by every line under them, on each key.
const dayCache = new Map<string, ContextDay | null>();
function dayIn(text: string, anchor: string) {
  const key = `${anchor}\n${text}`;
  if (dayCache.has(key)) return dayCache.get(key)!;
  if (dayCache.size >= 5000) dayCache.clear();
  const phrase = datePhrases(maskText(text), anchor).find((p) => p.date);
  const day = phrase ? { date: phrase.date!, week: phrase.day === "week", text: text.slice(phrase.from, phrase.to) } : null;
  if (wasmLoaded()) dayCache.set(key, day);
  return day;
}

// The day a note is about: its title when that is a date, as a daily
// note's is, else the date in its frontmatter.
export function noteDay(title: string, date: string | null) {
  for (const value of [title.trim(), date?.trim().slice(0, 10) ?? ""]) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) && isoDate(new Date(`${value}T12:00`)) === value) return value;
  }
  return null;
}

// A weekday under "next week" is that day of next week; any other day is
// read on its own.
export function dayInContext(phrase: Pick<DatePhrase, "date" | "day">, context: ContextDay | null) {
  if (!phrase.date || !context?.week || phrase.day !== "weekday") return phrase.date;
  const [y, m, d] = phrase.date.split("-").map(Number);
  return addDays(context.date, (new Date(y, m - 1, d).getDay() + 6) % 7);
}

// The days and times in `text`, with "tuesday next week" as the one day it
// names.
export function daysNamed(text: string, today: string, order: DateOrder): DatePhrase[] {
  const out: DatePhrase[] = [];
  for (const p of datePhrases(text, today, order)) {
    const last = out.at(-1);
    const pair = last && /^\s*$/.test(text.slice(last.to, p.from)) ? [last, p] : [];
    const weekday = pair.find((x) => x.day === "weekday");
    const week = pair.find((x) => x.day === "week");
    if (weekday && week) out[out.length - 1] = { from: last!.from, to: p.to, day: "relative", date: dayInContext(weekday, { date: week.date!, week: true, text: "" }), time: weekday.time ?? week.time, end: weekday.end ?? week.end ?? null };
    else out.push(p);
  }
  return out;
}

// At or above this, a day or time is taken as a task's due date rather
// than an event.
export const TASK_AT = 0.5;

// "the landlord comes", "every team demos"; not "every week dishes".
const ABOUT_A_THING = /^(?:the|a|an|our|his|her|their|my|(?:every|each)(?!\s+(?:other|day|week|weekday|weekend|month|year|morning|afternoon|evening|night|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b))\s+\p{L}+\s+\p{L}+s\b/u;

// How likely the day at [from, to) in `block`, at `place`, is a task's due
// day rather than an event's, by the sentence it is in. A to-do is a task,
// more so in a list or under a lead-in. A question, something done, or a
// sentence about something ("the landlord comes on friday") is an event,
// as is one with a clock time or an occasion. Other plans on a day ("meet
// greg friday", "landlord on friday") are less sure tasks. A plan named
// after a to-do ("need to pay rent friday and gym 6pm") is read on its own,
// parted from it by `days`, the others in the block.
export function taskAt(blocks: Block[], place: Place | undefined, block: Block, from: number, to: number, time: boolean, days: Span[] = []) {
  const listed = block.level != null || !!place?.chain.some((j) => blocks[j].heading == null && blocks[j].level == null);
  const [a, b] = [from - block.from, to - block.from];
  const bounds = sentenceBounds(block.text, a, b);
  const whole = !block.text.slice(0, bounds[0]).trim() && !block.text.slice(bounds[1]).trim();
  const clause = clauseBounds(block.text, a, b, days);
  const before = block.text.slice(bounds[0], clause[0]);
  // "need to cancel gym friday and yoga saturday" cancels both.
  const own = !!before.trim() && !PLAN_WORD.test(before) && !isDeadline(block.text.slice(clause[0], a), block.text.slice(a, b)) && opensPlan(block.text.slice(clause[0], a), block.text.slice(b, clause[1]));
  const sentence = block.text.slice(...(own ? clause : bounds));
  if ((whole && block.task && (!own || block.box)) || isTodo(sentence)) return listed ? 0.85 : 0.75;
  const plain = plainLine(sentence).toLowerCase().replace(/['’]/g, "");
  if (unsure(plain) || /^(?:who|what|when|where|why|how|did|do|does|is|are|can|could|will|would|shall)\b/.test(plain) || ABOUT_A_THING.test(plain)) return 0.1;
  return time || OCCASION.test(sentence) ? 0.3 : 0.6;
}

// Whether a line reads as something to do: "TODO call the bank", a word of
// intent ("need to", "gotta", "dont forget", "pls", "asap", "due"), or a
// clause starting with a verb of an errand and no time ("call landlord
// fri", "landlord - call him fri"; with a time it is an appointment).
// Never a question, a maybe, or something already done.
export function isTodo(text: string) {
  if (/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:TODO|todo)\b:?\s/.test(text)) return true;
  const line = plainLine(text).toLowerCase().replace(/['’]/g, "");
  if (!line || unsure(line)) return false;
  if (INTENT.test(line) && !NOT_INTENT.test(line)) return true;
  if (onlyPeople(text)) return false;
  return line.split(/\s+-\s+|:\s+|;\s*/).some((clause) => ERRAND.has(clause.match(/^[a-z/]+/)?.[0] ?? "")) && !datePhrases(text).some((p) => p.time);
}

const NAME = String.raw`(?!(?:${[...ERRAND].join("|")}|then|maybe)\b)\p{L}[\p{L}'’.-]*(?:\s+(?:van|von|de[rnl]?|la|di|da|bin|al))*(?:\s+(?!(?:about|re|for|to|on|at|in|before|after|if|when|now|soon|later|again|first)\b)\p{L}[\p{L}'’.-]*)?`;
const WHO = new RegExp(String.raw`^(?:(?:phone|video|zoom|team|group|quick)\s+)?(?:call|meeting|mtg|sync|chat|catch[\s-]?up|stand-?up|1:1|zoom|lunch|dinner|coffee|drinks)\s+(?:with\s+|w\/\s*|w\s+)${NAME}(?:(?:\s*[,&+]\s*(?:and\s+)?|\s+and\s+)${NAME})+[\s.]*$`, "iu");

// Whether a line only says who was there: "call w nora, piet h, ines b". A
// line with a checkbox or a day is a plan.
export const onlyPeople = (text: string) => !/^\s*(?:(?:[-*+]|\d+[.)])\s*)?\[[ xX]?\]\s/.test(text) && WHO.test(plainLine(text)) && !datePhrases(text).length;

const PAST = new Set(["met", "went", "had", "did", "sent", "paid", "spoke", "told", "saw", "took", "gave", "made", "bought", "rang", "wrote", "left", "came", "ate", "drank", "was", "were", "already", "finally"]);
// Past forms that state a plan: "booked dentist fri".
const PLANNED = new Set(["booked", "scheduled", "rescheduled", "arranged", "planned", "confirmed", "moved", "invited", "reserved", "agreed"]);
const SUBJECT = new Set(["i", "we", "he", "she", "they", "you", "just"]);

// A question, a maybe or an "if", or something already done: words in it
// are not a plan. `sentence` is lower case.
export const unsure = (sentence: string) => asked(sentence) || been(sentence);

const asked = (sentence: string) => /\?\s*["')\]]?$/.test(sentence.trim())
  || /^(?:if|maybe|perhaps|someday|one\s+day|what\s+if|wonder|would\s+be\s+nice|might)\b/.test(sentence.trim());

function been(sentence: string) {
  const s = sentence.trim();
  if (/\b(?:ago|last\s+(?:week|wk|month|year|time))\b/.test(s) || namesPastDay(s)) return true;
  const words = s.match(/[a-z]+/g) ?? [];
  const verb = words.find((w) => !SUBJECT.has(w));
  if (!verb || PLANNED.has(verb)) return false;
  return PAST.has(verb) || endsInEd(verb);
}

// Days already gone, read as aquamarine-core's dates/past.rs reads them:
// "last night", "yesterday" and "the other day" with their typos.
const LAST = /^(?:last|lst|lat|lsat|lats|lastt|laast)$/;
const nearWord = (word: string | undefined, target: string, typos = 1) => !!word && !word.endsWith("s") && word[0] === target[0] && typoDistance(word, target, typos) <= typos;
const isNight = (word: string | undefined) => /^(?:nite|nght|nigth|eve)$/.test(word ?? "") || nearWord(word, "night") || nearWord(word, "evening");
const isPart = (word: string | undefined) => word === "arvo" || isNight(word) || nearWord(word, "morning") || nearWord(word, "afternoon");
// "the photos from last night" is about something else than the day.
const DESCRIBES = new Set(["from", "about", "of", "for", "re", "regarding", "on", "before", "after", "since", "until", "till", "like", "than", "as", "the", "our", "my"]);

function namesPastDay(sentence: string) {
  const words = sentence.replace(/"[^"]*"|“[^”]*”/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((word, i) => {
    const gone = (LAST.test(word) && isNight(words[i + 1])) || (word.startsWith("last") && isNight(word.slice(4)))
      || /^(?:yday|ystd|yest)$/.test(word) || nearWord(word, "yesterday", 2)
      || (/^(?:the|teh)$/.test(word) && nearWord(words[i + 1], "other") && (words[i + 2] === "day" || isPart(words[i + 2])));
    return gone && !DESCRIBES.has(words[i - 1]);
  });
}

// First names that end like a past verb.
const ED_NAMES = new Set(["ahmed", "ahamed", "mohammed", "mohamed", "muhammed", "mohd", "hamed", "waheed", "waleed", "khaled", "majed", "rashed", "zayed", "sayed", "jared", "jarred", "jered", "fred", "alfred", "wilfred", "manfred", "winifred", "mildred", "ethelred", "aldred", "eldred", "ged", "obed"]);
// Ends in "-ed" as a past verb does: "sent" and the like are in PAST.
const endsInEd = (word: string) => word.length >= 5 && word.endsWith("ed") && !word.endsWith("eed") && !ED_NAMES.has(word);
// Words a person comes after; after an article "the call" is a thing.
const NAME_AFTER = /(?<!\b(?:the|an?|my|our|his|her|their|this|that|last)\s+)\b(?:with|w\/?|call|ring|phone|see|meet|email|text|ask|tell|ping|message|msg|invite|remind|thank|thanks|cc)\s+$/i;

// `part` of a sentence with "them" for each name that ends like a past
// verb, so a person is not read as something done: people in `vocab`,
// capitals inside the sentence, and words after "with", "call" or "meet".
function withoutNames(part: string, vocab: Vocabulary) {
  return part.replace(/\p{L}{2,}ed(?![\p{L}\p{N}])/giu, (word, at: number) => {
    const before = part.slice(0, at);
    if (/[\p{L}\p{N}]$/u.test(before)) return word;
    const capital = word[0] !== word[0].toLowerCase() && word !== word.toUpperCase() && !startsSentence(before) && !/\blast\s+$/i.test(before);
    const known = vocab.candidates(word.toLowerCase()).some((e) => e.refs.some((r) => r.kind === "record" && r.person));
    return capital || known || NAME_AFTER.test(before) ? "them" : word;
  });
}

// Past forms whose day is often still to come: "expected friday",
// "postponed friday", "closed friday".
const AHEAD = new Set(["expected", "needed", "required", "wanted", "delayed", "postponed", "extended", "closed", "hundred"]);
// Past forms read only right beside a day, where "built 21 december" is a
// report; elsewhere in a sentence they are too often something else.
const DONE = new Set(["built", "shipped", "ran", "began", "started", "held", "won", "lost", "got", "kept", "done", "seen", "written", "taken", "broke", "broken", "moved"]);
const pastWord = (word: string | undefined) => !!word && !AHEAD.has(word) && (word === "moved" || !PLANNED.has(word))
  && (PAST.has(word) || DONE.has(word) || endsInEd(word));
// "get the boiler fixed" is still to do.
const TO_DO = /\b(?:get|needs?|wants?|must|gotta|have\s+(?:the|an?|my|our|his|her|their))\b/;
// An errand is a plan whatever it is about: "email priya what was agreed".
const errandOnly = (words: string) => (ERRAND.has(words.match(/^[a-z/]+/)?.[0] ?? "") || INTENT.test(words)
  ? words.replace(/[\s,]+(?:what|whatever|which|who|how|why|where|when|everything|that|whether)\s.*$/, "") : words);

// Where one clause of a sentence ends and the next begins; at a WEAK joint
// ("greg, sam and priya", "because of the party") that is not certain.
const JOINT = /\s+[-–—]\s+|\s*;\s*|,?\s+(?:so|but|and|then|because|cos|cuz)\s+|,\s+/gi;
const WEAK = /^,\s+$|and|then|because|cos|cuz/i;
const ENDS = /[-–—;]|so|but|because|cos|cuz/i;
// Verbs of a clause about now or later: "is coming", "can see me".
const LIVE = /\b(?:is|are|am|its|hes|shes|theyre|im|can|will|ill|gonna|going\s+to|com(?:es|ing)|arriv(?:es|ing)|start(?:s|ing)|open(?:s|ing)|leaving|return(?:s|ing))\b/;
const OCCASION_FIRST = new RegExp(`^(?:(?:the|an?|my|our)\\s+)?${OCCASION.source}`, "i");

// [first, last) of the clause holding the day at [from, to) in the sentence
// [start, end) of `text`: "the plumber is coming friday" after "the heating
// wasn't working and". After a weak joint the words must read as a clause of
// their own.
function ownClause(text: string, start: number, end: number, from: number, to: number): [number, number] {
  const plain = (a: number, b: number) => text.slice(a, b).toLowerCase().replace(/['’]/g, "").trim();
  const named = (a: number, b: number) => /\p{L}{2,}/u.test(plain(a, b).replace(/\b(?:on|at|in|by|for|from)$/, ""));
  const begins = (m: RegExpMatchArray) => {
    const at = start + m.index! + m[0].length;
    const words = plain(at, end);
    const live = LIVE.test(words) || INTENT.test(words) || ERRAND.has(words.match(/^[a-z/]+/)?.[0] ?? "");
    if (!WEAK.test(m[0])) return live || named(at, from);
    return named(at, from) && (live || (m[0].startsWith(",") && OCCASION_FIRST.test(words)));
  };
  const before = [...text.slice(start, from).matchAll(JOINT)].reverse().find(begins);
  const first = before ? start + before.index! + before[0].length : start;
  const after = [...text.slice(to, end).matchAll(JOINT)].find((m) => ENDS.test(m[0]) && (named(first, from) || named(to, to + m.index!)));
  return [first, after ? to + after.index! : end];
}

// Whether the words before and after a day say that it has been: "nothing
// built since <day>", "last updated: <day>", "we moved the server on
// <day>", "the party on <day> was great", "on <day> we moved the server".
// Both are lower case, without apostrophes.
function aboutPast(before: string, after: string) {
  if (/\b(?:since|sinse|sicne|snce|sence|as\s+(?:of|at)|dated|dating\s+from)(?:\s+(?:on|at|about|around|the))?$/.test(before)) return true;
  // "the dinner last tuesday", but not "the last friday of the month".
  if (/(?<!\bthe\s+)\b(?:last|lst|lats|lastt|laast)\s*$/.test(before)) return true;
  const lead = errandOnly(before.replace(/(?:^|[\s,:([-]+)(?:on|at|in|by|from)?$/, "").trim());
  if (!lead) {
    const rest = errandOnly(after.replace(/^[\s,:–—-]+/, ""));
    const words = rest.match(/[a-z]+/g) ?? [];
    return unsure(rest) || /^(?:(?:i|we|he|she|they|you)\s+)?(?:just\s+)?moved\b(?!.*\bto\b)/.test(rest) || (words.length > 1 && !TO_DO.test(rest) && pastWord(words.at(-1)));
  }
  const next = after.match(/^\s*([a-z]+)/)?.[1];
  if (next && PAST.has(next) && next !== "left") return true;
  // "moved to friday", "booked for friday", "due by friday", "get it done friday".
  if (/\b(?:to|for|by|until|till|til)(?:\s+the)?$/.test(before) || TO_DO.test(lead)) return false;
  if (/\blast\s+(?:build|run|deploy|update|commit|release|backup|change|edit|login|sync|version)$/.test(lead)) return true;
  if (pastWord(lead.match(/([a-z]+)[\s,:([-]*$/)?.[1])) return true;
  const words = lead.match(/[a-z]+/g) ?? [];
  if (words.some((w) => PLANNED.has(w) && w !== "moved")) return false;
  // Only in the day's own clause: "it was cold, call the plumber <day>".
  const clause = lead.split(/[,;:]\s+|\s+(?:so|but|then)\s+/).at(-1)!;
  return /\b(?:was|were|wasnt|werent|didnt)\b/.test(clause) || words.find((w) => !SUBJECT.has(w)) === "moved";
}

// A day and month without a year that passed less than two months ago is
// read as next year's; a sentence without a sign of a plan more likely
// means the one that passed.
function justPassed(p: DatePhrase, words: string, today: string) {
  if (p.day !== "month_day" || !p.date || /\d{4}/.test(words)) return false;
  const [y, m, d] = p.date.split("-").map(Number);
  const before = isoDate(new Date(y - 1, m - 1, d));
  return before < today && before >= addDays(today, -60);
}

const lowered = (part: string, vocab: Vocabulary) => withoutNames(plainLine(part), vocab).toLowerCase().replace(/['’]/g, "");

// Whether the words around the day or time `p` say that it has been: "pay
// sam back for dinner last friday".
export function dayGone(text: string, p: DatePhrase, vocab: Vocabulary, today: string) {
  const [start, end] = sentenceBounds(text, p.from, p.to);
  const [first, last] = ownClause(text, start, end, p.from, p.to);
  return been(lowered(text.slice(first, last), vocab)) || aboutPast(lowered(text.slice(first, p.from), vocab), lowered(text.slice(p.to, last), vocab))
    || (justPassed(p, text.slice(p.from, p.to), today) && !planned(text.slice(start, end)));
}

const planned = (sentence: string) => isTodo(sentence) || OCCASION.test(sentence) || /\b(?:next\s+year|will|going\s+to|gonna)\b/i.test(sentence)
  || (sentence.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => PLANNED.has(w) && w !== "moved") || datePhrases(sentence).some((p) => p.time);

const TABLE_DASHES = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

// Whether the lines under a heading are in the Journal section, given whether
// those above it are (`before`).
export const inJournal = (before: boolean, level: number, title: string) => (level > 2 ? before : level === 2 && /^journal$/i.test(title.trim()));

// Reads a note's lines in order. For each: the length of the stamp that
// Capture wrote before a journal entry's words, and the time in the stamp of
// the entry that the line is part of.
export function journalReader() {
  let journal = false;
  let entry: string | null = null;
  return (line: string) => {
    // Capture puts a space before an entry's line that would read as a heading
    // (see entryText). Such a line ends neither the Journal nor the entry.
    const captured = /^ {1,3}#{1,2}\s/.test(line);
    const heading = captured ? null : line.match(/^ {0,3}(#{1,6})\s/);
    if (heading) journal = inJournal(journal, heading[1].length, line.slice(heading[0].length));
    // The space also matches a stamp with nothing after it.
    const stamped = `${line} `;
    const stamp = journal ? Math.min(stampLength(stamped), line.length) : 0;
    if (stamp) entry = entryAnchor(stamped);
    else if (heading || !line.trim() || line.startsWith(">")) entry = null;
    return { stamp, entry };
  };
}

// The blocks of Markdown source text, one per line, without the frontmatter
// and fenced code, which are never matched. A journal entry's block starts
// after the time that Capture wrote.
export function sourceBlocks(doc: string): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  let fence: string | null = null;
  let front = doc.startsWith("---\n") || doc.startsWith("---\r\n");
  const lines = doc.split("\n");
  // In a table below its line of dashes, whose rows may have no outer pipes.
  let table = false;
  const read = journalReader();
  // The lines of a live list are its filter, not the member's text.
  const lists = /^>.*\[!/m.test(doc) ? listBlocks(lines) : [];
  lines.forEach((line, i) => {
    const from = at;
    at += line.length + 1;
    if (lists.some((l) => i >= l.from && i < l.to)) return;
    if (front) {
      if (i > 0 && /^(---|\.\.\.)\s*$/.test(line)) front = false;
      return;
    }
    const open = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.slice(open[0].length).trim()) fence = null;
      return;
    }
    if (open) { fence = open[1]; return; }
    table = line.includes("|") && (table || TABLE_DASHES.test(line));
    const above = line.includes("|") && TABLE_DASHES.test(lines[i + 1] ?? "");
    const head = above && !table;
    const row = table || TABLE_ROW.test(line) || above;
    const task = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[ \]\s)/);
    const item = line.match(/^([\t ]*)(?:[-*+]|\d+[.)])\s/);
    const heading = line.match(/^ {0,3}(#{1,6})\s/);
    const { stamp, entry } = read(line);
    const text = line.slice(stamp);
    const done = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[xX]\]\s|~~.+~~\s*$)/.test(text);
    const ticked = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]\s/.test(line);
    blocks.push({ from: from + stamp, text, task: !done && (!!task || isTodo(text)), ...(task ? { box: true } : {}), ...(item ? { level: item[1].replaceAll("\t", "    ").length } : heading && !entry ? { heading: heading[1].length } : {}), ...(done ? { done: true } : {}), ...(ticked ? { ticked: true } : {}), ...(row ? { row } : {}), ...(head ? { head } : {}), ...(entry ? { entry } : {}), ...(stamp ? { stamped: true } : {}) });
  });
  return blocks;
}

export interface Shown extends Suggestion { key: string }

export const BLANK = "___";

export interface Frame {
  blocks: Block[];
  // Where the caret is, or null when the editor does not have focus.
  caret: number | null;
  // The text changed since the last frame; selection moves do not count.
  changed: boolean;
  // How many edits the frame stands for, when the editor ran one frame for
  // several (1 when unset).
  edits?: number;
  // The change was the editor's undo or redo.
  history?: boolean;
  // Where the change pasted text, in the editor's positions.
  pasted?: { from: number; to: number }[];
}

// Words marked from outside the tracker: the AI's proposals ("ai"), accepted
// proposals whose words changed since ("outdated") and mistakes ("check"),
// the only ones underlined.
export interface Extra { from: number; to: number; key: string; style: "ai" | "outdated" | "check" }

export interface Result {
  // The matches that show, in the order of the text.
  visible: Shown[];
  // A match at the caret is still being typed.
  pending?: boolean;
  extra?: Extra[];
}

// Text after a day that may still become its time: " at 3", " 10:3", " 3p".
const TIME_COMING = /^[\t ]*(?:,[\t ]*)?(?:at?[\t ]*)?(?:\d{1,2}(?::\d{0,2})?[\t ]?[ap]?)?$/i;
const SENTENCE_END = /[.!?;:](?:\s|$)/;

// Decides which matches show. A match shows once it has held for HOLD edits
// with a word boundary after it, or at once when its line or sentence is
// finished; never while the caret touches it or while a longer name or a
// time may still follow. Once shown it stays while the text still matches.
export class SuggestionTracker {
  private tracked = new Map<string, { seen: number; shown: boolean }>();
  // findSuggestions results of the last frame by their inputs, so a frame
  // scans only the blocks that changed. Valid for `foundWith`, and while
  // the WebAssembly has not loaded only until it has.
  private found = new Map<string, Suggestion[]>();
  private foundWith: Vocabulary | null = null;
  private foundLoaded = false;

  // `anchor` is the day relative dates are read from: the note's own date
  // when it has one. `dateOrder` reads numeric dates like 11/20.
  constructor(private vocab: () => Vocabulary, private clock: { today?: () => string; anchor?: () => string | null; dateOrder?: () => DateOrder } = {}) {}

  reset() { this.tracked.clear(); }

  update(frame: Frame): Result {
    const today = this.clock.today?.() ?? workspaceToday();
    const anchor = this.clock.anchor?.() ?? today;
    const order = this.clock.dateOrder?.() ?? null;
    const vocab = this.vocab();
    if (vocab !== this.foundWith || wasmLoaded() !== this.foundLoaded) { this.found.clear(); this.foundWith = vocab; this.foundLoaded = wasmLoaded(); }
    const found = new Map<string, Suggestion[]>();
    const days = new Map<string, ContextDay | null>();
    const suggestionsIn = (block: Block, place: Place) => {
      let context: ContextDay | null = null;
      if (place.chain.length) {
        const chain = place.chain.join(",");
        if (!days.has(chain)) days.set(chain, contextDay(frame.blocks, place, anchor));
        context = days.get(chain)!;
      }
      const key = `${anchor}|${order}|${context ? `${context.date}|${context.week}` : ""}|${block.text}`;
      let list = found.get(key) ?? this.found.get(key);
      if (!list) list = findSuggestions(block.text, vocab, anchor, context, order);
      found.set(key, list);
      return list;
    };
    const { caret } = frame;
    const caretBlock = caret == null ? null : frame.blocks.find((b) => caret >= b.from && caret <= b.from + b.text.length) ?? null;
    const next = new Map<string, { seen: number; shown: boolean }>();
    const occurrences = new Map<string, number>();
    const shown: Shown[] = [];
    const places = noteStructure(frame.blocks);
    let pending = false;
    for (const [i, block] of frame.blocks.entries()) {
      const here = block === caretBlock;
      const offset = here ? caret! - block.from : -1;
      const place = places[i];
      if (block.done) continue;
      for (const s of suggestionsIn(block, place)) {
        // A line with a list under it names the day for the list; it is
        // not a plan of its own.
        if (place.leadIn && s.kind === "date") continue;
        const base = `${s.kind}|${refKey(s.refs[0])}|${s.text.toLowerCase()}`;
        const n = occurrences.get(base) ?? 0;
        occurrences.set(base, n + 1);
        const key = `${base}|${n}`;
        const t = { ...(this.tracked.get(key) ?? { seen: 0, shown: false }) };
        if (!t.shown) {
          const touching = here && offset >= s.from && offset <= s.to;
          const after = here && offset > s.to ? block.text.slice(s.to, offset) : "";
          const held = here && offset > s.to && (s.kind === "date" ? TIME_COMING.test(after) : vocab.extends(block.text.slice(s.from, offset)));
          const finished = !here || offset < s.from || SENTENCE_END.test(after);
          if (touching || held) { t.seen = 0; pending = true; }
          else if (finished) t.shown = true;
          // Edits made together count once per character typed after the match.
          else if (frame.changed && (t.seen += Math.min(frame.edits ?? 1, Math.max(1, after.length))) >= HOLD) t.shown = true;
        }
        next.set(key, t);
        if (t.shown) shown.push({ ...s, from: block.from + s.from, to: block.from + s.to, key });
      }
    }
    this.tracked = next;
    this.found = found;

    return { visible: shown.filter((s) => s.confidence >= SHOW_AT).sort((a, b) => a.from - b.from), pending };
  }
}

export function timeLabel(hhmm: string, format: string) {
  if (format !== "12h") return hhmm;
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
}

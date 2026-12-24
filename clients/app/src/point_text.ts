import type { AiContext } from "./types";
import { collectContext, parseRef } from "./ai_refs";
import { BLOCKS, KIND_NAMES, LABEL_LIMIT, NOTE_TEXT, blockText, cut, dayLabel, refContext, squash, wordsAt, type Pointed } from "./point_context";
import { datePhrases, type DateOrder, type DatePhrase } from "./date_phrases";
import { parseCoreRef } from "./references";

// What Ctrl+J points at inside a note's text: a link or person chip, a
// date or time, a tag, a note's title or a person's name written out, and
// else the sentence. Read on the device from the words under the pointer
// or the caret; nothing is sent to find them.

// Parts of a note's text that name a record themselves.
const CHIPS = "a.ref[data-ref], [data-wiki], .date-words[data-day]";
// A title shorter than this is too common a word to count as the note's.
const MIN_TITLE = 3;
const MIN_NAME = 2;

export interface Found { ref: string; label: string; kind: string }

export interface TextLookups {
  // YYYY-MM-DD in the member's zone, and how they write numeric dates.
  today: string;
  order: DateOrder;
  pages(): { id: string; title: string }[];
  // The note being read, which its own text does not point at.
  page?: string | undefined;
  // The record a chip in a note links to, as a `data-ref` with the record's
  // own name, empty when it can't be read. Null when no running extension
  // claims it. `label` is the chip's text.
  record(extension: string, id: string, label: string): Promise<Found | null>;
  // Records that notes can refer to (people, recipes…) whose name holds `word`.
  people(word: string): Promise<Found[]>;
}

// A place in a text node: the character under the pointer, or the caret.
export interface Spot { node: Node; offset: number }

type DocWithCaret = Document & {
  caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?(x: number, y: number): Range | null;
};

// The character under the point, from the browser's own hit test. The
// caret APIs snap to the nearest place even from a margin or past a line's
// end, so the point must lie on the character found.
export function caretAt(doc: Document, x: number, y: number): Spot | null {
  const d = doc as DocWithCaret;
  let node: Node | null = null;
  let offset = 0;
  if (d.caretPositionFromPoint) {
    const p = d.caretPositionFromPoint(x, y);
    if (p) ({ offsetNode: node, offset } = p);
  } else if (d.caretRangeFromPoint) {
    const r = d.caretRangeFromPoint(x, y);
    if (r) ({ startContainer: node, startOffset: offset } = r);
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null;
  const length = node.nodeValue?.length ?? 0;
  for (const i of [offset, offset - 1]) {
    if (i < 0 || i >= length) continue;
    const range = doc.createRange();
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    for (const box of range.getClientRects()) {
      if (x >= box.left - 1 && x <= box.right + 1 && y >= box.top - 1 && y <= box.bottom + 1) return { node, offset: i };
    }
  }
  return null;
}

// The caret in note text, as a spot: a caret between two elements, such as
// beside a chip, stands on the chip.
export function caretSpot(caret: Spot | null): { spot: Spot | null; el: Element | null } | null {
  if (!caret) return null;
  const { node, offset } = caret;
  if (node.nodeType === Node.TEXT_NODE) return { spot: caret, el: node.parentElement };
  const kids = node.childNodes;
  const near = [kids[offset - 1], kids[offset]].find((k) => k instanceof Element && k.closest(CHIPS));
  return { spot: null, el: (near as Element | undefined) ?? (node instanceof Element ? node : null) };
}

const WORD = /[\p{L}\p{N}_'’-]/u;
const isWordChar = (c: string | undefined) => !!c && WORD.test(c);

// Each place `needle` is written in `hay` as whole words, any case.
function wholeWords(hay: string, needle: string): number[] {
  const out: number[] = [];
  const lower = hay.toLowerCase(), want = needle.toLowerCase();
  for (let i = lower.indexOf(want); i >= 0; i = lower.indexOf(want, i + 1)) {
    if (!isWordChar(hay[i - 1]) && !isWordChar(hay[i + want.length])) out.push(i);
  }
  return out;
}

// The block the words are in, within the note's text.
interface Place { root: Element; block: Element; text: string }

function pointed(place: Place, from: number, to: number, route: string, kind: string | undefined, label: string, context: AiContext, noteText = false): Pointed {
  return {
    context,
    label: cut(label, LABEL_LIMIT) || kind || "",
    ...(kind ? { kind } : {}),
    el: place.block,
    route,
    words: wordsAt(place.root, place.block, from, place.text.slice(from, to)),
    ...(noteText ? { noteText } : {})
  };
}

// `name` goes to the AI with a record's id, so it is never the note's own text.
function refTarget(place: Place, from: number, to: number, ref: string, label: string, kind: string, route: string, name = label): Pointed | null {
  const parsed = parseRef(ref);
  if (!parsed) return null;
  const context = collectContext(route, false);
  refContext(context, parsed, name);
  return pointed(place, from, to, route, kind, label, context);
}

function dayTarget(place: Place, from: number, to: number, date: string, time: string | null, route: string): Pointed {
  const context = collectContext(route, false);
  refContext(context, parseRef(`day:${date}`)!);
  if (time) context.selection = `${context.selection} at ${time}`;
  return pointed(place, from, to, route, KIND_NAMES.day, time ? `${dayLabel(date)}, ${time}` : dayLabel(date), context, true);
}

// A day written without a year is the one nearest today, so a note's
// "15 dec" from last week is last week's; a weekday written with it
// decides when it names one of the two.
function nearestYear(p: DatePhrase, written: string, today: string): string {
  const date = p.date!;
  if (p.day !== "month_day" || /\b\d{4}\b/.test(written)) return date;
  const year = Number(date.slice(0, 4));
  const options = [year - 1, year, year + 1].map((y) => `${y}${date.slice(4)}`).filter((d) => !Number.isNaN(new Date(`${d}T12:00:00`).getTime()));
  const weekday = /^(mon|tue|wed|thu|fri|sat|sun)/i.exec(written.trim())?.[1]?.toLowerCase();
  const named = weekday ? options.filter((d) => new Date(`${d}T12:00:00`).toLocaleDateString("en", { weekday: "short" }).toLowerCase() === weekday) : [];
  const from = new Date(`${today}T12:00:00`).getTime();
  const apart = (d: string) => Math.abs(new Date(`${d}T12:00:00`).getTime() - from);
  return (named.length ? named : options).sort((a, b) => apart(a) - apart(b))[0] ?? date;
}

// A chip: a link to a note, task, event or project, a person or another
// extension's record, a [[wikilink]], or date words linked to a daily note.
async function chipTarget(chip: Element, place: Place, from: number, route: string, look: TextLookups): Promise<Pointed | null> {
  const text = squash(chip.textContent);
  const to = from + (chip.textContent?.length ?? 0);
  const day = chip.getAttribute("data-day");
  if (day) return dayTarget(place, from, to, day, null, route);
  const wiki = chip.getAttribute("data-wiki");
  if (wiki != null) {
    const title = wiki.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(title)) return dayTarget(place, from, to, title, null, route);
    const page = look.pages().find((p) => p.title.trim().toLowerCase() === title.toLowerCase());
    return page ? refTarget(place, from, to, `page:${page.id}`, page.title, KIND_NAMES.page!, route) : null;
  }
  const bare = chip.getAttribute("data-ref") || "";
  const core = parseCoreRef(bare);
  if (core) {
    const kind = core.kind === "note" ? "page" : core.kind;
    return KIND_NAMES[kind] ? refTarget(place, from, to, `${kind}:${core.id}`, text, KIND_NAMES[kind]!, route) : null;
  }
  const slash = bare.indexOf("/");
  if (slash < 1) return null;
  const found = await look.record(bare.slice(0, slash), bare.slice(slash + 1), chip.getAttribute("data-label") || text);
  return found ? refTarget(place, from, to, found.ref, found.label || text, found.kind, route, found.label) : null;
}

// The sentence around `at` in `text`: from after the last full stop,
// question or exclamation mark before it to the next one.
function sentenceAt(text: string, at: number) {
  let from = 0;
  for (const m of text.slice(0, at).matchAll(/[.!?…](?=\s)/g)) from = m.index + 1;
  const after = /[.!?…](?=\s|$)/.exec(text.slice(at));
  const to = after ? at + after.index + 1 : text.length;
  while (from < to && /\s/.test(text[from]!)) from++;
  return { from, to };
}

// What the words at `spot` (or the chip `el`) in a note's text stand for.
// `caret` counts a spot just after a phrase as in it, as a caret there is.
// `sentence` falls back to the sentence when nothing more is recognised.
export async function noteTarget(at: { spot?: Spot | null; el?: Element | null; caret?: boolean; sentence: boolean }, route: string, look: TextLookups): Promise<Pointed | null> {
  const el = at.el ?? at.spot?.node.parentElement ?? null;
  const root = el?.closest(NOTE_TEXT);
  if (!el || !root || el.closest("[data-ai-ui]")) return null;
  const inner = el.closest(BLOCKS);
  const block = inner && root.contains(inner) ? inner : root;
  const { text, nodes } = blockText(block);
  const place: Place = { root, block, text };
  const startOf = (node: Node) => nodes.find((n) => n.node === node || node.contains(n.node))?.start;

  const chip = el.closest(CHIPS);
  if (chip && root.contains(chip)) {
    const from = startOf(chip);
    return from == null ? null : chipTarget(chip, place, from, route, look);
  }
  const spot = at.spot;
  if (!spot || spot.node.nodeType !== Node.TEXT_NODE) return null;
  const start = startOf(spot.node);
  if (start == null) return null;
  const off = start + spot.offset;
  const covers = (from: number, to: number) => from <= off && (off < to || (!!at.caret && off === to));

  for (const p of datePhrases(text, look.today, look.order)) {
    if (p.date && covers(p.from, p.to)) return dayTarget(place, p.from, p.to, nearestYear(p, text.slice(p.from, p.to), look.today), p.time, route);
  }

  for (const m of text.matchAll(/(^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu)) {
    const from = m.index + m[1]!.length, to = from + 1 + m[2]!.length;
    if (!covers(from, to)) continue;
    const context = collectContext(route, false);
    context.selection = `The tag #${m[2]}`;
    return pointed(place, from, to, route, "Tag", `#${m[2]}`, context, true);
  }

  let title: { id: string; title: string; from: number } | null = null;
  for (const page of look.pages()) {
    const t = page.title.trim();
    if (t.length < MIN_TITLE || page.id === look.page || (title && t.length <= title.title.length)) continue;
    const from = wholeWords(text, t).find((i) => covers(i, i + t.length));
    if (from != null) title = { id: page.id, title: t, from };
  }
  if (title) return refTarget(place, title.from, title.from + title.title.length, `page:${title.id}`, title.title, KIND_NAMES.page!, route);

  const person = await personAt(text, off, covers, look);
  if (person) {
    const [first, ...more] = person.found;
    if (!more.length) return refTarget(place, person.from, person.to, first!.ref, first!.label, first!.kind, route);
    // Two records go by the name: both go, and the card says so.
    const context = collectContext(route, false);
    for (const f of person.found) {
      const parsed = parseRef(f.ref);
      if (!parsed) continue;
      (context[parsed.key] ||= []).push(parsed.id);
      if (parsed.kind === "record") context.labels = { ...context.labels, [parsed.id]: f.label };
    }
    return pointed(place, person.from, person.to, route, first!.kind, `${person.word} (${person.found.length} matches)`, context);
  }

  if (!at.sentence) return null;
  const s = sentenceAt(text, off);
  const said = squash(text.slice(s.from, s.to));
  if (!said) return null;
  const context = collectContext(route, false);
  context.selection = said;
  return pointed(place, s.from, s.to, route, undefined, said, context, true);
}

// A name written in the text at `off` that a record goes by: its whole
// name, else the first word of it. A name starts with a capital, so
// everyday words are not taken for one.
async function personAt(text: string, off: number, covers: (from: number, to: number) => boolean, look: TextLookups) {
  let from = off, to = off;
  while (from > 0 && /[\p{L}'’-]/u.test(text[from - 1]!)) from--;
  while (to < text.length && /[\p{L}'’-]/u.test(text[to]!)) to++;
  const word = text.slice(from, to).replace(/['’]s$/u, "");
  if (word.length < MIN_NAME || !/\p{Lu}/u.test(word[0]!)) return null;
  const found = await look.people(word).catch((): Found[] => []);
  const whole = found.flatMap((f) => {
    const name = f.label.trim();
    const at = wholeWords(text, name).find((i) => covers(i, i + name.length));
    return at == null ? [] : [{ f, at, name }];
  }).sort((a, b) => b.name.length - a.name.length)[0];
  if (whole) return { word: whole.name, from: whole.at, to: whole.at + whole.name.length, found: [whole.f] };
  const first = found.filter((f) => f.label.trim().split(/\s+/)[0]!.toLowerCase() === word.toLowerCase());
  return first.length ? { word, from, to: from + word.length, found: first } : null;
}

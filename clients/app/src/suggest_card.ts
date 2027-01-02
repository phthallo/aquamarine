import { ERRAND, INTENT, isDeadline, NOT_INTENT, opensPlan, PLAN_WORD } from "./plan_words";
import { onlyDays } from "./subject_words";
import type { AiCandidate } from "./types";

// The title of a task or event made from a day or time phrase, and the
// existing records the words may be about. Pure, so the card and the
// request share them.

// Stands in for text that is never matched: code, links, addresses and
// non-text nodes. One character for one, so offsets keep their place.
export const MASK = "￼";

const TITLE_MAX = 60;
const SENTENCE_BREAK = /[.!?]["')\]]?(?=\s|$)|\n/g;
// A clause joined by one of these is where the thing itself starts:
// "go ahead, so they moved the call" is about moving the call.
const CLAUSE_BREAK = /(?:[;]\s*|,\s+(?=(?:so|but|then|because|and then|which|after|before)\b))/gi;
// Fillers and words of intent before the thing itself: "so i gotta ring
// the landlord" is "Ring the landlord".
const LEADING_FILLER = /^(?:(?:so|and|then|but|also|ok|okay|well|because|i|we|gotta|got\s+to|(?:need|have|has)\s+(?:to|2)|must|pls|plz|please|don'?t\s+forget(?:\s+to)?|remember\s+to|todo:?)\b[\s,:]*)+/i;
const DANGLING = /\s+(?:for|on|at|by|due|from|until|till|in|to|before|b4)$/i;
const DANGLING_ONLY = /(?:^|\s)(?:for|on|at|by|due|from|until|till|in|to|before|b4)\s*$/i;
// Words that join a day to others, with none of their own to say: the "to" of
// "from friday to monday".
const JOINING_ONLY = /^(?:(?:for|on|at|by|due|from|until|till|in|to|before|b4|after|between|through|and|or|then|plus|also|but|so|&)(?:[\s,;&/–—-]+|$))+$/i;
const MARKERS = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s+)?|-?\[[ xX]?\]\s+|#{1,6}\s+|>\s*)/;

// A model may copy the checkbox of a line into the title it gives. A title
// that is only a checkbox stays.
export const withoutBox = (title: string) => title.replace(/^\s*(?:[-*+]\s*)?\[[ xX]?\]\s+(?=\S)/, "");

// Inline code in Markdown: its backticks, and what is between them.
const CODE = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
// A letter that nobody types stands for each character of inline code while
// words are parted, so that code counts as a word and no full stop, mark or
// day in it is read.
export const CODE_CHAR = "\uA78F";

// `text` with its inline code hidden, at the same offsets. In the rich editor
// `text` has U+FFFC for code, and `words` is the same text with the code in it.
// A pipe stays, as it parts table cells even in code.
export const hideCode = (text: string, words?: string) =>
  words == null
    ? text.replace(CODE, (code) => code.replace(/(?!\\\|)[^|]/g, CODE_CHAR))
    : text.replace(/\uFFFC/g, (mask, at: number) => (words[at] === mask ? mask : CODE_CHAR));

// A row of a Markdown table with its outer pipes.
export const TABLE_ROW = /^\s*\|.*\|\s*$/;

// Where the pipes that part table cells are in `text`: not one escaped or in
// a wikilink.
export const cellPipes = (text: string) => [...text.matchAll(/\\.|\[\[[^\]\n]*\]\]|\|/g)].filter((m) => m[0] === "|");

// [start, end) of the sentence of `text` holding [from, to), which ends with
// its cell in a table row.
export function sentenceBounds(text: string, from: number, to: number): [number, number] {
  let start = 0;
  let end = text.length;
  const breaks = [...hideCode(text).matchAll(SENTENCE_BREAK), ...(TABLE_ROW.test(text) ? cellPipes(text) : [])].sort((a, b) => a.index! - b.index!);
  for (const m of breaks) {
    const at = m.index!;
    if (at + m[0].length <= from) start = at + m[0].length;
    else if (at >= to) { end = at; break; }
  }
  return [start, end];
}

// The place of a day or time phrase in its text, or of a link to a task or
// event (`made`), which takes no more words.
export interface Span { from: number; to: number; made?: boolean }

const COMMA = /\s*[,;]\s*(?:(?:and|then|plus|also)\s+)?|\s+[-–—]\s+/i;
const AND = /\s+(?:and|then|plus|also|&)\s+/i;
const AND_FIRST = /^\s*(?:[,;]\s*)?(?:(?:and|then|plus|also|&)\s+)?/i;
const AND_LAST = /[\s,;]*(?:\s(?:and|then|plus|also|&))?\s*$/i;
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text.replace(MARKERS, "").replace(DANGLING_ONLY, ""));

// The other days in the sentence of the phrase at [from, to), in order.
function daysBeside(text: string, from: number, to: number, days: Span[]) {
  const [start, end] = sentenceBounds(text, from, to);
  return days.filter((d) => d.from >= start && d.to <= end && (d.to <= from || d.from >= to)).sort((a, b) => a.from - b.from);
}

// [start, end) of the words that go with the phrase at [from, to): its
// sentence, or its part of it when the sentence names other `days`. The
// words between two days part at a comma, else at an "and". Without either
// they go with the next day, unless each day stands before its words.
export function clauseBounds(text: string, from: number, to: number, days: Span[]): [number, number] {
  text = hideCode(text);
  const [start, end] = sentenceBounds(text, from, to);
  const here = [...daysBeside(text, from, to, days), ...repeatsBeside(text, start, end, { from, to }, days)].sort((a, b) => a.from - b.from);
  const open = [...here.filter((d) => !d.made), { from, to }].sort((a, b) => a.from - b.from);
  const dayFirst = !hasWords(text.slice(start, open[0].from)) && hasWords(text.slice(open.at(-1)!.to, end));
  const part = (day: Span, b: Span): [number, number] => {
    const a = day.made ? day : { ...day, to: day.to + tailAfter(text.slice(day.to, b.from)) };
    const words = text.slice(a.to, b.from);
    const first = a.to + words.match(AND_FIRST)![0].length;
    const last = a.to + words.search(AND_LAST);
    if (a.made) return [a.to, Math.min(first, b.from)];
    if (b.made) return [last, b.from];
    const m = words.match(COMMA) ?? (dayFirst ? null : words.match(AND));
    if (m) return [a.to + m.index!, a.to + m.index! + m[0].length];
    return dayFirst ? [last, b.from] : [a.to, a.to];
  };
  const self = { from, to };
  const before = here.filter((d) => d.to <= from).at(-1);
  const after = here.find((d) => d.from >= to);
  return [before ? part(before, self)[1] : start + planAfter(text.slice(start, from), text.slice(from, to)), after ? part(self, after)[0] : end];
}

const CLOCK = /\d:\d\d|\d\s*[ap](?:\.?m)?\b|(?:\bat|@)\s*\d|\b(?:noon|midday|midnight)\b/i;
const WITH = /\s(?:with|w|at)\s|\sw\/|@/i;

// Where in `words`, those before `day`, a plan of its own starts after a
// to-do without one: "lunch w ada" in "must email sam, lunch w ada sat". 0
// when they are one clause, as in "cancel gym, yoga and dinner on friday" and
// "buy milk, coffee by friday".
function planAfter(words: string, day: string) {
  const comma = [...words.matchAll(/,\s+(?:(?:and|then|plus|also)\s+)?/gi)].at(-1);
  if (!comma) return 0;
  const at = comma.index! + comma[0].length;
  if (isDeadline(words, day) || !(CLOCK.test(day) || WITH.test(words.slice(at)))) return 0;
  const todo = words.slice(0, comma.index).replace(MARKERS, "").toLowerCase().replace(/['’]/g, "").trim();
  const asked = (INTENT.test(todo) && !NOT_INTENT.test(todo)) || ERRAND.has(todo.match(/^[a-z/]+/)?.[0] ?? "");
  return asked && !PLAN_WORD.test(todo) && opensPlan(words.slice(at)) && !/\s(?:and|or|&)\s/i.test(words.slice(at)) ? at : 0;
}

// [start, end) of the words a title from the phrase at [from, to) is made
// of, phrase included: what a link to that record replaces. "tomorrow" in
// "tomorrow evening dinner at 7pm" takes the words of the time as well.
// `words` is as in hideCode, here and below.
export function titleBounds(text: string, from: number, to: number, days: Span[] = [], words?: string): [number, number] {
  const lent = titleFrom(text, from, to, days, words)?.day;
  text = hideCode(text, words);
  let [start, end] = clauseBounds(text, from, to, days);
  if (lent && lent.from !== from) {
    const between = lent.from < from ? text.slice(lent.to, from) : text.slice(to, lent.from);
    const [a, b] = clauseBounds(text, lent.from, lent.to, days);
    if (!COMMA.test(between) && !AND.test(between)) [start, end] = [Math.min(start, a), Math.max(end, b)];
  }
  const sentence = start;
  for (const m of text.slice(sentence, from).matchAll(CLAUSE_BREAK)) start = sentence + m.index! + m[0].length;
  const head = text.slice(start, from);
  const marker = head.match(MARKERS)?.[0].length ?? 0;
  const filler = head.slice(marker).match(/^\s*/)![0].length;
  start = Math.min(from, start + marker + filler + (head.slice(marker + filler).match(LEADING_FILLER)?.[0].length ?? 0));
  while (end > to && /[\s,;:.!?-]/.test(text[end - 1])) end--;
  return [start, end];
}

// Whether `words` are only a list marker and fillers, or none at all.
export const onlyLeadIn = (words: string) => !words.replace(MARKERS, "").trimStart().replace(LEADING_FILLER, "").trim();

const UNIT = "(?:day|weekday|weekend|week|fortnight|month|year|morning|afternoon|evening|night|(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?)s?";
// "every", also mistyped, with how often: "every other", "evry 2nd", "every 2".
const EVERY = String.raw`(?:every|each|evry|evrey|evey|eveyr|everry)(?:\s+(?:other|second|third|fourth|two|three|four|few|couple\s+of|\d{1,2}(?:st|nd|rd|th)?))?`;
const OFTEN = "(?:daily|weekly|fortnightly|monthly|yearly)";
const EVERY_DAY = new RegExp(String.raw`(?<![\p{L}\p{N}])${EVERY}\s+(?:${UNIT}(?:\s*(?:,|and|&)\s*|\s+))*$`, "iu");
const EVERY_LAST = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${EVERY}\s+${UNIT}|(?<!\b(?:the|a|my|our|your|his|her|their)\s+)${OFTEN})\s*,?\s*(?:(?:from|starting|beginning|until|till)(?:\s+(?:on|from))?\s*)?$`, "iu");
const EVERY_NEXT = new RegExp(String.raw`^\s*,?\s*(?:${EVERY}\s+${UNIT}(?![\p{L}\p{N}'’])|${OFTEN}\s*(?:$|[.,;:!?)]))`, "iu");
const REPEATS = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${EVERY}\s+${UNIT}(?![\p{L}\p{N}'’])|${OFTEN}(?=\s*(?:$|[.,;:!?)])))`, "giu");

// The repeats in [start, end) that a comma or "and" and words of their own
// part from the phrase at `day`: "stretch every day" beside "call mum on
// friday".
function repeatsBeside(text: string, start: number, end: number, day: Span, days: Span[]): Span[] {
  const out: Span[] = [];
  for (const m of text.slice(start, end).matchAll(REPEATS)) {
    const at = { from: start + m.index!, to: start + m.index! + m[0].length };
    if ([day, ...days].some((d) => at.from < d.to && at.to > d.from)) continue;
    const between = at.to <= day.from ? text.slice(at.to, day.from) : text.slice(day.to, at.from);
    if ((COMMA.test(between) || AND.test(between)) && hasWords(between.replace(AND_FIRST, ""))) out.push(at);
  }
  return out;
}

// The words before a day that belong to it: "due by the end of friday",
// "every friday". A phrase that holds its own preposition ("on friday") takes
// no other, so "check in on friday" keeps its "in". "on" and "in" are part of
// the words before a day that they can't tie in: "log on tomorrow", "check in
// 25 dec", "hand in next week".
const TIE = "for|at|by|from|until|till|to|before|b4|after";
const dayLead = (ties: string) => new RegExp(String.raw`(?:^|\s)(?:due\s+)?(?:(?:${ties})(?:\s+(?:the|this|next|last))?|(?:(?:${ties})\s+)?(?:(?:the\s+)?(?:start|beginning|middle|end)\s+of(?:\s+(?:the|this|next))?|${EVERY}|around|this|next|last|the)|due)$`, "i");
const DAY_LEAD = dayLead(`${TIE}|on`);
const NEAR_LEAD = dayLead(`${TIE}|in\\s+the`);
const MONTH_LEAD = dayLead(`${TIE}|on|in`);
const DUE = /(?:^|\s)due$/i;
const HAS_TIE = new RegExp(`^(?:due|in|on|${TIE})\\b`, "i");
// "today", "tomorrow", "next week", "this month".
const NEAR = /^(?:to|tmr|tmw|2mo|(?:next|this)\s+(?:week(?!end)|month|year))/i;
const MONTH = /^(?:(?:early|mid|late|next|this)[\s-]+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?!\s+\d{1,2}(?!\d))/i;
const DAY_TAIL = /^\s+(?:morning|afternoon|arvo|evening|night|lunchtime|first\s+thing)\b(?!['’])/i;
// "fri eve", but not "fri Eve", a name, nor "fri eve's".
const EVE_TAIL = /^\s+eve(?![\p{L}\p{N}'’])/u;
const tailAfter = (after: string) => (after.match(DAY_TAIL) ?? after.match(EVE_TAIL))?.[0].length ?? 0;
// Verbs whose "on" is not the day's when they stand alone: "carry on friday".
const VERB_ON = /^\s*(?:carry|log|hang)\s*$/i;

// The words that tie the day or time phrase `day` to those before it.
const leadBefore = (day: string) => (HAS_TIE.test(day) ? DUE : NEAR.test(day) ? NEAR_LEAD : MONTH.test(day) ? MONTH_LEAD : DAY_LEAD);

// [from, to) of all the words in [start, end) that belong to the day or time
// phrase `day`: those that tie it in and "morning" after it. The title and
// the link of a record both leave out exactly these.
function dayWords(text: string, start: number, end: number, day: Span): [number, number] {
  let { from, to } = day;
  const phrase = text.slice(from, to);
  const head = text.slice(start, from);
  const on = phrase.match(/^on\s+/i);
  if (on && VERB_ON.test(head.replace(MARKERS, "").replace(LEADING_FILLER, ""))) from += on[0].length;
  else {
    // A mark, quote or bracket may open between the two: "by **friday**".
    const near = head.replace(/(?:\s|(?<=^|\s)(?:[*_~=]+|["'“‘(]))+$/, "");
    const lead = near.match(leadBefore(phrase));
    if (lead) from = start + lead.index!;
  }
  return [from, to + tailAfter(text.slice(to, end))];
}

// Whether the day or time phrase at [from, to) of `text` repeats: "every
// friday", "every day at 7am", "on friday, weekly".
export function isRepeat(text: string, from: number, to: number) {
  const before = text.slice(0, from);
  return (!HAS_TIE.test(text.slice(from, to)) && EVERY_DAY.test(before)) || EVERY_LAST.test(before) || EVERY_NEXT.test(text.slice(to));
}

const BREAK = /\s*[,;]\s*|\s+(?:and|then|plus|also|but|so|&)\s+/i;
const PLACED = /^\s*(?:with|w|at|@|in|near|after)(?!\p{L})/iu;

// Whether a clause starts a plan or a to-do of its own.
function startsPlan(clause: string) {
  const words = clause.replace(MARKERS, "").toLowerCase().replace(/['’]/g, "").trim();
  return opensPlan(words) || ERRAND.has(words.match(/^[a-z/]+/)?.[0] ?? "") || (INTENT.test(words) && !NOT_INTENT.test(words));
}

// Whether the day or time phrase `day`, outside the `quote` a task or event
// was read from, still belongs to it: the "7pm" of "dinner friday with Theo,
// 7pm". Not when another plan's words, or its link, stand between the two,
// nor when its own clause says something else: "buy milk, mum is coming friday".
export function dayIsFor(text: string, quote: Span, day: Span, days: Span[]) {
  const [start, end] = sentenceBounds(text, day.from, day.to);
  if (quote.to <= start || quote.from >= end || isRepeat(text, day.from, day.to)) return false;
  const dayFirst = day.to <= quote.from;
  const [from, to] = dayFirst ? [day.to, quote.from] : [quote.to, day.from];
  if (days.some((d) => d.made && d.from < to && d.to > from)) return false;
  const free = (words: string) => !hasWords(words) || PLACED.test(words);
  const [a, b] = clauseBounds(text, day.from, day.to, days);
  if ((b <= quote.from || a >= quote.to) && !free(`${text.slice(a, day.from)} ${text.slice(day.to, b)}`)) return false;
  const parts = text.slice(from, to).split(BREAK);
  if (!dayFirst) {
    if (parts.length === 1) return true;
    const first = day.from - parts.at(-1)!.length;
    const last = day.to + text.slice(day.to, end).split(BREAK)[0].length;
    const others = days.filter((d) => d.from >= first && d.to <= last && (d.to <= day.from || d.from >= day.to));
    let [words, at] = ["", first];
    for (const d of [...others, day].sort((x, y) => x.from - y.from)) {
      const [f, t] = dayWords(text, at, last, d);
      words += `${text.slice(at, f)} `;
      at = t;
    }
    return free(words + text.slice(at, last)) && !parts.slice(1).some(startsPlan);
  }
  return parts.length === 1 || (!hasWords(text.slice(start, day.from)) && parts.slice(0, -1).every(free));
}

// A time as written, and the same one half a day away when neither the words
// nor a 24-hour clock tell morning from evening: "at 8".
export function timesOf(text: string, p: Span & { time: string | null; end?: string | null }): { time: string; end: string | null }[] {
  if (!p.time) return [];
  const other = (t: string) => `${String((Number(t.slice(0, 2)) + 12) % 24).padStart(2, "0")}${t.slice(2)}`;
  const phrase = text.slice(p.from, p.to);
  const written = { time: p.time, end: p.end ?? null };
  const words = phrase + (text.slice(p.to).match(/^\s+(?:in\s+the\s+)?morning\b/i)?.[0] ?? "");
  if (/\d\s*[ap](?:\.?m)?\b|\b(?:noon|midday|midnight|morning)\b|(?<!\d)(?:0\d|1[3-9]|2[0-3]):\d\d|(?:\bat|@)\s*(?:1[3-9]|2[0-3])(?!\d)/i.test(words)) return [written];
  return [written, { time: other(p.time), end: written.end && other(written.end) }];
}

const IN_EVENING = "(?:dinner|supper|drinks|concert|gig)";
const EVENING = new RegExp(String.raw`\b(?:${IN_EVENING}|tonight|evening|night)\b`, "i");
// Getting something for an evening isn't the evening: "book concert tickets",
// "collect the suit for the gig", "buy drinks". A table is booked for its time.
const GETS = new RegExp(String.raw`\b(?:buy|book|order|collect|pick\s+up|fetch|grab|get|print|reserve)\s+(?:[^;]*?\b${IN_EVENING}\s+(?:tickets?|tix|seats?|pass(?:es)?|food|ingredients|snacks|clothes|dress|outfit|suit|shoes|stuff|things|presents?|gifts?)\b|(?<!\bget\s+)(?!(?:an?\s+|the\s+|our\s+)?(?:table|restaurant|room|place|somewhere)\b)[^;]+?\sfor\s+(?:\p{L}+\s+){0,2}${IN_EVENING}\b|(?<=\b(?:buy|collect|pick\s+up)\s+)(?:\p{L}+\s+)?drinks\b)`, "iu");

// The time to fill in for `p`, whose clause is `words`: "dinner at 8" is in
// the evening.
export function likelyTime(text: string, p: Span & { time: string | null; end?: string | null }, words: string) {
  const [written, other] = timesOf(text, p);
  const evening = () => EVENING.test(words.replace(GETS, ""));
  return other && written.time < "12:00" && evening() ? other : written;
}

const EDGE_LAST = /(?:[\s,;:.!?([–—-]|(?<=^|\s)(?:[*_~=]+|["'“‘]))$/;
const EDGE_FIRST = /^(?:[\s,;:.!?)\]–—-]|(?:[*_~=]+|["'”’])(?=\s|$))/;
const WORDS = /[\p{L}\p{N}\uFFFC]/u;
const LINKED = /\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\s]*\)|\uFFFC/g;

const AND_BEFORE = /(?:^|\s)(?:and|then)$/i;

// [from, to) of `text` without the punctuation and joining words at the ends
// that stand beside a day or a link: its start when `first`, its end unless
// `last`.
function trimmed(text: string, from: number, to: number, first: boolean, last: boolean): [number, number] {
  const cut = (pattern: RegExp) => text.slice(from, to).match(pattern)?.[0].length ?? 0;
  for (let n = 1; first && n; ) from += n = cut(EDGE_FIRST) || cut(LEADING_FILLER);
  if (last) to -= cut(/[\s,;:.!?]+$/);
  else for (let n = 1; n; ) to -= n = cut(EDGE_LAST) || cut(AND_BEFORE);
  return [from, Math.max(from, to)];
}

const STYLES = [/\*\*\*/g, /(?<!\*)\*\*(?!\*)/g,/(?<!\*)(?:(?<=\S)\*|\*(?=\S))(?!\*)/g, /~~/g, /==/g, /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu];

// A mark at the edge of a word whose other half is missing, as in "**call mum".
const LONE = /(?<![^\s*~=])(?:\*{2,3}|~~|==)(?=[^\s*~=])|(?<=[^\s*~=])(?:\*{2,3}|~~|==)(?![^\s*~=])/g;

// The marks of each style in `text`, in order. "***" is bold and italic at
// once, and each may end on its own.
function marksOf(text: string) {
  const [both, bold, italic, ...rest] = STYLES.map((style) => [...text.matchAll(style)]);
  return [[...both, ...bold], [...both, ...italic], ...rest].map((list) => list.sort((a, b) => a.index! - b.index!));
}

// The text at [from, to) without its Markdown marks.
function unmarked(text: string, from: number, to: number) {
  const paired = marksOf(text).filter((list) => list.length % 2 === 0).flat();
  const marks = [...new Map([...text.matchAll(LONE), ...paired].map((m) => [m.index!, m])).values()];
  let out = "";
  let at = from;
  for (const m of marks.filter((m) => m.index! >= from && m.index! + m[0].length <= to).sort((a, b) => a.index! - b.index!)) {
    out += text.slice(at, m.index!);
    at = m.index! + m[0].length;
  }
  return out + text.slice(at, to);
}

// [from, to) with both or neither of each pair of Markdown marks, as a link
// keeps one apart from the other: "**call mum" before "on friday**" loses its
// mark, and "call **mum" takes in the rest of the bold words. Inline code is
// taken whole.
function paired(text: string, [from, to]: [number, number]): [number, number] {
  for (const list of marksOf(text)) {
    const marks = list.map((m) => ({ from: m.index!, to: m.index! + m[0].length }));
    const within = marks.filter((m) => m.from >= from && m.to <= to);
    if (within.length % 2 === 0) continue;
    const before = marks.filter((m) => m.from < from);
    // The mark without its other half: the first when that opens before the
    // words, else the last.
    const odd = before.length % 2 ? within[0] : within.at(-1)!;
    if (!WORDS.test(text.slice(from, odd.from))) from = odd.to;
    else if (!WORDS.test(text.slice(odd.to, to))) to = odd.from;
    else if (before.length % 2) from = before.at(-1)!.from;
    else to = marks.find((m) => m.from >= to)?.to ?? odd.from;
  }
  while (text[from] === CODE_CHAR && text[from - 1] === CODE_CHAR) from--;
  while (text[to - 1] === CODE_CHAR && text[to] === CODE_CHAR) to++;
  return [from, to];
}

// [start, end) of the words of `text` that a link to its task or event
// replaces. A day of `days` at either end of the words stays as text, so it
// can still be read. One in the middle is linked with them, and the editor
// then draws the link's own words. The other `links` stay, and of the parts
// between them the longest one with a day is linked. Words that are only a day
// are linked whole. The editor draws the record's `title` in a link without a
// day, so the link takes in the words that the title would repeat beside it:
// all of them when the title is `dated`. `words` is `text` with its inline code
// in it, for a `text` that has it hidden already.
export function linkBounds(text: string, days: Span[], links: Span[] = [], title: { text: string; dated: boolean } = { text: "", dated: false }, words = text): [number, number] {
  if (title.dated && days.length) return linkBounds(text, [], links);
  text = hideCode(text);
  const named = [...days.map((d) => ({ ...d, day: true })), ...links.map((l) => ({ ...l, day: false }))].sort((a, b) => a.from - b.from);
  if (!named.length) return [0, text.length];
  const stays = named.map((n, i) => {
    if (!n.day) return n;
    const [from, to] = dayWords(text, named[i - 1]?.to ?? 0, named[i + 1]?.from ?? text.length, n);
    return { from, to, day: true };
  });
  const parts: { from: number; to: number; day: boolean }[] = [];
  let joins = false;
  for (let i = 0; i <= stays.length; i++) {
    const [before, after] = [stays[i - 1], stays[i]];
    if (before && !before.day) joins = false;
    const [from, to] = trimmed(text, before?.to ?? 0, after?.from ?? text.length, !!before, !after);
    if (!WORDS.test(text.slice(from, to)) || JOINING_ONLY.test(text.slice(from, to))) continue;
    parts.push({ from: joins ? parts.pop()!.from : from, to, day: !!before?.day || !!after?.day });
    joins = true;
  }
  let best: { at: [number, number]; day: boolean; size: number } | null = null;
  for (const { from, to, day } of parts) {
    const at = paired(text, [from, to]);
    const part = text.slice(...at);
    if (!WORDS.test(part)) continue;
    // An address in Markdown is not something the person reads.
    const size = part.replace(LINKED, "").trim().length;
    if (!best || (day === best.day ? size > best.size : day)) best = { at, day, size };
  }
  if (best) {
    const [from, to] = best.at;
    const first = Math.max(0, ...links.filter((l) => l.to <= from).map((l) => l.to));
    const [less, more] = repeated(title.text, words.slice(first, from), words.slice(to, links.find((l) => l.from >= to)?.from));
    return less || more ? paired(text, [from - less, to + more]) : best.at;
  }
  return links.length ? [days[0]?.from ?? 0, days[0]?.to ?? 0] : [0, text.length];
}

// How much of the end of `before` are the first words of `title`, and how
// much of the start of `after` its last ones.
function repeated(title: string, before: string, after: string): [number, number] {
  const wordsOf = (s: string) => [...s.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)];
  const said = wordsOf(title).map((m) => m[0]);
  const last = wordsOf(before);
  const next = wordsOf(after);
  const most = (list: RegExpMatchArray[], same: (n: number) => boolean) => {
    for (let n = Math.min(said.length, list.length); n > 0; n--) if (same(n)) return n;
    return 0;
  };
  const b = most(last, (n) => last.slice(-n).every((m, i) => m[0] === said[i]));
  const a = most(next, (n) => said.slice(-n).every((w, i) => w === next[i][0]));
  return [b ? before.length - last.at(-b)!.index! : 0, a ? next[a - 1].index! + next[a - 1][0].length : 0];
}

// The link to a task or event that the day at [from, to) stands beside,
// with nothing but day words between them: the day is that record's. `apart`
// when a comma or "and" parts them and the day has words of its own, which
// may be about something else.
export function linkBeside(text: string, from: number, to: number, days: Span[], words?: string): { link: Span; apart: boolean } | null {
  const own = clauseTitle(text, from, to, days, words);
  text = hideCode(text, words);
  const [start, end] = sentenceBounds(text, from, to);
  for (const link of days) {
    if (!link.made || link.to <= start || link.from >= end) continue;
    const linkFirst = link.to <= from;
    if (!linkFirst && to > link.from) continue;
    const [first, last] = dayWords(text, linkFirst ? link.to : start, linkFirst ? end : link.from, { from, to });
    const between = linkFirst ? text.slice(link.to, first) : text.slice(last, link.from);
    const [x, y] = trimmed(between, 0, between.length, true, false);
    if (/[\p{L}\p{N}]/u.test(between.slice(x, y).replace(LINKED, ""))) continue;
    return { link, apart: (COMMA.test(between) || AND.test(between)) && !!own };
  }
  return null;
}

// The sentence around the phrase at [from, to) without the phrase, the
// word that tied it in ("for", "on", "at"), list markers and leading
// fillers, cut to about 60 characters at a word. "" when nothing worth a
// title is left, so the card shows a blank rather than a guess. With other
// `days` in the sentence, only the words that go with this one; a day with
// none of its own takes those of the nearest ("dentist Tue and Fri").
export function sentenceTitle(text: string, from: number, to: number, days: Span[] = [], words?: string) {
  return titleFrom(text, from, to, days, words)?.title ?? "";
}

// sentenceTitle and the day whose words it is made of.
function titleFrom(text: string, from: number, to: number, days: Span[], words?: string): { title: string; day: Span } | null {
  const others = daysBeside(text, from, to, days).filter((d) => !d.made).sort((a, b) => Math.abs(a.from - from) - Math.abs(b.from - from));
  for (const day of [{ from, to }, ...others]) {
    const title = clauseTitle(text, day.from, day.to, days, words);
    if (title) return { title, day };
  }
  return null;
}

function clauseTitle(text: string, from: number, to: number, days: Span[], words?: string) {
  // Its code without the backticks.
  const shown = words ?? text.replace(CODE, (_, ticks: string, code: string) => ticks.replace(/`/g, "￼") + code + ticks.replace(/`/g, "￼"));
  text = hideCode(text, words);
  const [start, end] = clauseBounds(text, from, to, days);
  const [first, last] = from < to ? dayWords(text, start, end, { from, to }) : [from, to];
  let cut = start;
  for (const m of text.slice(start, first).matchAll(CLAUSE_BREAK)) cut = start + m.index! + m[0].length;
  const code = [[cut, first], [last, end]].flatMap(([a, b]) => shown.slice(a, b).split("").filter((_, i) => text[a + i] === CODE_CHAR));
  // U+FFFC stands in for a link node, which has no words to keep.
  let title = `${unmarked(text, cut, first).replace(MARKERS, "")} ${unmarked(text, last, end)}`
    .replaceAll("￼", "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEADING_FILLER, "")
    .replace(/^[\s,;:.-]+|[\s,;:.!?-]+$/g, "")
    .replaceAll(CODE_CHAR, () => code.shift()!)
    .replaceAll("￼", "")
    .replace(/\s+/g, " ")
    .trim();
  if (title.length > TITLE_MAX) {
    const space = title.lastIndexOf(" ", TITLE_MAX);
    title = title.slice(0, space > TITLE_MAX / 3 ? space : TITLE_MAX).replace(DANGLING, "").replace(/[\s,;:-]+$/, "");
  }
  // The writer's words, as typed: no capital is added.
  return /[\p{L}\p{N}]{2,}/u.test(title) && !JOINING_ONLY.test(title) && !onlyDays(title) ? title : "";
}

const STOP = new Set(["the", "and", "for", "with", "about", "this", "that", "from", "into", "our", "their", "they", "them", "was", "were", "are", "has", "have", "had", "will", "would", "can", "could", "just", "then", "than", "but", "not", "you", "your", "her", "his", "its", "all", "out", "get", "got", "let", "lets", "did", "does", "done", "again", "some", "more", "week", "last", "next", "today", "tomorrow", "yesterday"]);

// The words of a title worth comparing.
function titleWords(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)));
}

// Those of a record, which every suggestion of a frame is held against.
const recordWords = new WeakMap<AiCandidate, Set<string>>();
function wordsOfRecord(record: AiCandidate) {
  let words = recordWords.get(record);
  if (!words) recordWords.set(record, words = titleWords(record.title));
  return words;
}

const shared = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
};

const DAY_MS = 86_400_000;
const dayNumber = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
export const candidateDay = (c: AiCandidate) => (c.start ?? c.due ?? "").slice(0, 10);

export const CANDIDATE_WINDOW = 14;
export const MAX_CANDIDATES = 20;
// The longest title the server takes. A task's or event's own may be longer.
const CANDIDATE_TITLE_CHARS = 200;

// Records the paragraphs may be about: those within two weeks of a day
// they name, and those sharing title words with them, the closest first.
// With `allIfFew`, all of them when the server takes that many.
export function pickCandidates(records: AiCandidate[], days: string[], text: string, allIfFew = false): AiCandidate[] {
  const all = allIfFew && records.length <= MAX_CANDIDATES;
  const words = titleWords(text);
  const wanted = days.map(dayNumber);
  return records
    .map((c) => {
      const day = candidateDay(c);
      const gap = day && wanted.length ? Math.min(...wanted.map((w) => Math.abs(dayNumber(day) - w))) : Infinity;
      return { c, gap, both: shared(titleWords(c.title), words) };
    })
    .filter((x) => all || x.gap <= CANDIDATE_WINDOW || x.both > 0)
    .sort((a, b) => b.both - a.both || a.gap - b.gap)
    .slice(0, MAX_CANDIDATES)
    .map(({ c }) => ({ ...c, title: [...c.title].slice(0, CANDIDATE_TITLE_CHARS).join("") }));
}

// The device's guess at a record the sentence is about, for when the
// server does not say: on the same day and sharing two title words (or a
// one-word title), or with every word of a title of two or more. `may` has the
// last word on a title; it is asked only about those that would be chosen, as
// it costs the most.
export function localSameAs(records: AiCandidate[], day: string | null, sentence: string, may: (title: string) => boolean = () => true): { record: AiCandidate; p: number } | null {
  const words = titleWords(sentence);
  let best: { record: AiCandidate; p: number } | null = null;
  for (const record of records) {
    const own = wordsOfRecord(record);
    const both = shared(own, words);
    if (!both) continue;
    let p = 0;
    if (day && candidateDay(record) === day) p = both >= 2 || both === own.size ? 0.7 : 0;
    else if (own.size >= 2 && both === own.size) p = 0.5;
    if (p && (!best || p > best.p) && may(record.title)) best = { record, p };
  }
  return best;
}

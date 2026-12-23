import type { AiCandidate } from "./types";

// The title of a task or event made from a day or time phrase, and the
// existing records the words may be about. Pure, so the card and the
// request share them.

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
const MARKERS = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+|>\s*)/;

// [start, end) of the sentence of `text` holding [from, to).
export function sentenceBounds(text: string, from: number, to: number): [number, number] {
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(SENTENCE_BREAK)) {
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
function clauseBounds(text: string, from: number, to: number, days: Span[]): [number, number] {
  const [start, end] = sentenceBounds(text, from, to);
  const here = daysBeside(text, from, to, days);
  const open = [...here.filter((d) => !d.made), { from, to }].sort((a, b) => a.from - b.from);
  const dayFirst = !hasWords(text.slice(start, open[0].from)) && hasWords(text.slice(open.at(-1)!.to, end));
  const part = (a: Span, b: Span): [number, number] => {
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
  return [before ? part(before, self)[1] : start, after ? part(self, after)[0] : end];
}

// [start, end) of the words a title from the phrase at [from, to) is made
// of, phrase included: what a link to that record replaces.
export function titleBounds(text: string, from: number, to: number, days: Span[] = []): [number, number] {
  let [start, end] = clauseBounds(text, from, to, days);
  const sentence = start;
  for (const m of text.slice(sentence, from).matchAll(CLAUSE_BREAK)) start = sentence + m.index! + m[0].length;
  const head = text.slice(start, from);
  const marker = head.match(MARKERS)?.[0].length ?? 0;
  const filler = head.slice(marker).match(/^\s*/)![0].length;
  start = Math.min(from, start + marker + filler + (head.slice(marker + filler).match(LEADING_FILLER)?.[0].length ?? 0));
  while (end > to && /[\s,;:.!?-]/.test(text[end - 1])) end--;
  return [start, end];
}

// The sentence around the phrase at [from, to) without the phrase, the
// word that tied it in ("for", "on", "at"), list markers and leading
// fillers, cut to about 60 characters at a word. "" when nothing worth a
// title is left, so the card shows a blank rather than a guess. With other
// `days` in the sentence, only the words that go with this one; a day with
// none of its own takes those of the nearest ("dentist Tue and Fri").
export function sentenceTitle(text: string, from: number, to: number, days: Span[] = []) {
  const own = clauseTitle(text, from, to, days);
  if (own) return own;
  const others = daysBeside(text, from, to, days).filter((d) => !d.made);
  for (const d of others.sort((a, b) => Math.abs(a.from - from) - Math.abs(b.from - from))) {
    const title = clauseTitle(text, d.from, d.to, days);
    if (title) return title;
  }
  return "";
}

function clauseTitle(text: string, from: number, to: number, days: Span[]) {
  const [start, end] = clauseBounds(text, from, to, days);
  let before = text.slice(start, from);
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_BREAK)) cut = m.index! + m[0].length;
  before = before.slice(cut).replace(MARKERS, "").replace(/\s+$/, "").replace(DANGLING, "");
  // U+FFFC stands in for a link node, which has no words to keep.
  let title = `${before} ${text.slice(to, end)}`
    .replaceAll("￼", "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEADING_FILLER, "")
    .replace(/^[\s,;:.-]+|[\s,;:.!?-]+$/g, "");
  if (title.length > TITLE_MAX) {
    const space = title.lastIndexOf(" ", TITLE_MAX);
    title = title.slice(0, space > TITLE_MAX / 3 ? space : TITLE_MAX).replace(DANGLING, "").replace(/[\s,;:-]+$/, "");
  }
  // The writer's words, as typed: no capital is added.
  return /[\p{L}\p{N}]{2,}/u.test(title) ? title : "";
}


const STOP = new Set(["the", "and", "for", "with", "about", "this", "that", "from", "into", "our", "their", "they", "them", "was", "were", "are", "has", "have", "had", "will", "would", "can", "could", "just", "then", "than", "but", "not", "you", "your", "her", "his", "its", "all", "out", "get", "got", "let", "lets", "did", "does", "done", "again", "some", "more", "week", "last", "next", "today", "tomorrow", "yesterday"]);

// The words of a title worth comparing.
export function titleWords(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)));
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

// Records the paragraphs may be about: those within two weeks of a day
// they name, and those sharing title words with them, the closest first.
export function pickCandidates(records: AiCandidate[], days: string[], text: string): AiCandidate[] {
  const words = titleWords(text);
  const wanted = days.map(dayNumber);
  return records
    .map((c) => {
      const day = candidateDay(c);
      const gap = day && wanted.length ? Math.min(...wanted.map((w) => Math.abs(dayNumber(day) - w))) : Infinity;
      return { c, gap, both: shared(titleWords(c.title), words) };
    })
    .filter((x) => x.gap <= CANDIDATE_WINDOW || x.both > 0)
    .sort((a, b) => b.both - a.both || a.gap - b.gap)
    .slice(0, MAX_CANDIDATES)
    .map((x) => x.c);
}

// The device's guess at a record the sentence is about, for when the
// server does not say: on the same day and sharing two title words (or a
// one-word title), or with every word of a title of two or more.
export function localSameAs(records: AiCandidate[], day: string | null, sentence: string): { record: AiCandidate; p: number } | null {
  const words = titleWords(sentence);
  let best: { record: AiCandidate; p: number } | null = null;
  for (const record of records) {
    const own = titleWords(record.title);
    const both = shared(own, words);
    if (!both) continue;
    let p = 0;
    if (day && candidateDay(record) === day) p = both >= 2 || both === own.size ? 0.7 : 0;
    else if (own.size >= 2 && both === own.size) p = 0.5;
    if (p && (!best || p > best.p)) best = { record, p };
  }
  return best;
}

import type { AiCandidate } from "./types";

// The title of a task or event made from a day or time phrase, and the
// existing records the words may be about. Pure, so the card and the
// request share them.

const TITLE_MAX = 60;
const SENTENCE_BREAK = /[.!?]["')\]]?(?=\s|$)|\n/g;
// A clause joined by one of these is where the thing itself starts:
// "go ahead, so they moved the call" is about moving the call.
const CLAUSE_BREAK = /(?:[;]\s*|,\s+(?=(?:so|but|then|because|and then|which|after|before)\b))/gi;
const LEADING_FILLER = /^(?:so|and|then|but|also|ok|okay|well|because)\b[\s,]*/i;
const DANGLING = /\s+(?:for|on|at|by|due|from|until|till|in|to)$/i;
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

// [start, end) of the words a title from the phrase at [from, to) is made
// of, phrase included: what a link to that record replaces.
export function titleBounds(text: string, from: number, to: number): [number, number] {
  let [start, end] = sentenceBounds(text, from, to);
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
// title is left, so the card shows a blank rather than a guess.
export function sentenceTitle(text: string, from: number, to: number) {
  const [start, end] = sentenceBounds(text, from, to);
  let before = text.slice(start, from);
  let cut = 0;
  for (const m of before.matchAll(CLAUSE_BREAK)) cut = m.index! + m[0].length;
  before = before.slice(cut).replace(MARKERS, "").replace(/\s+$/, "").replace(DANGLING, "");
  let title = `${before} ${text.slice(to, end)}`
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEADING_FILLER, "")
    .replace(/^[\s,;:.-]+|[\s,;:.!?-]+$/g, "");
  if (title.length > TITLE_MAX) {
    const space = title.lastIndexOf(" ", TITLE_MAX);
    title = title.slice(0, space > TITLE_MAX / 3 ? space : TITLE_MAX);
  }
  title = title.replace(DANGLING, "").replace(/[\s,;:-]+$/, "");
  if (!/[\p{L}\p{N}]{2,}/u.test(title)) return "";
  return title[0].toUpperCase() + title.slice(1);
}

const TASK_LEAD = /^(?:(?:i|we)\s+)?(?:(?:need|have|got)\s+to|must|should|remember\s+to|don'?t\s+forget\s+to|todo:?)\s+/i;
const QUESTION = /^(?:who|what|when|where|why|how|did|do|does|is|are|was|were|can|could|will|would|shall)\b/i;
const VERBS = new Set(("call ring phone text email mail message reply answer ask tell remind invite thank pay buy order get pick grab collect return send post ship book " +
  "reserve schedule cancel renew sign submit file print scan fill write draft finish start prep prepare review read check fix clean tidy wash water feed walk pack " +
  "bring take drop move sort plan update follow chase confirm visit test make cook bake install").split(" "));

// How likely the sentence holding a day or time at [from, to) is a to-do:
// an open checkbox, or an instruction ("call the landlord on friday"), more
// so in a list or under a line ending in ":" (`leadIn`). Questions and
// past tense ("called the landlord") stay low.
export function taskLikelihood(text: string, from: number, to: number, { checkbox = false, list = false, leadIn = false } = {}) {
  if (checkbox) return 0.85;
  const [start, end] = sentenceBounds(text, from, to);
  const sentence = text.slice(start, end).replace(MARKERS, "").trim().replace(LEADING_FILLER, "");
  if (/\?\s*$/.test(sentence) || QUESTION.test(sentence)) return 0.1;
  const lead = sentence.match(TASK_LEAD);
  const first = (lead ? sentence.slice(lead[0].length) : sentence).match(/^\p{L}+/u)?.[0].toLowerCase() ?? "";
  const imperative = !!lead || VERBS.has(first);
  if (!imperative && /ed$/.test(first)) return 0.1;
  if (imperative) return list || leadIn ? 0.85 : 0.75;
  return list || leadIn ? 0.45 : 0.3;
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

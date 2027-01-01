import { For, Show } from "solid-js";
import { queryWords } from "../store/shared";
import { otherForms } from "../word_forms";

// Quote and list marks, then a heading's or a checkbox. A # with no space
// after it is a tag.
const MARKS = /^\s*[>*-]*(?:#+(?=\s|$)|\s*\[[ xX]\](?=\s|$))?/;
const LINK = /!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;

// Characters a line keeps before and after the match, as views.rs has them.
const BEFORE = 20, AFTER = 80;
// Characters before the match that a list 240px wide has room for.
const NARROW = 12;

const ALIASED = /\[\[[^[\]|]*\|/g;
const ITEM = /^(?:(?:[*+-]|\d+[.)])\s+)*/;
const SEPARATOR = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;

const unquoted = (line = "") => {
  const marks = line.match(/^[\s>]*/)![0];
  return { depth: marks.split(">").length, text: line.slice(marks.length).trimEnd() };
};
const cells = (row: string) => row.replaceAll("\\|", "").replace(/^\||\|$/g, "").split("|").length;

// The lines without quote, list and heading marks, as views.rs `unmarked`
// makes them: a table's row has a space for each edge of a cell, and its
// separator row is left out.
function unmarked(lines: string[]) {
  const out: string[] = [];
  let code = "", table = 0;
  for (let at = 0; at < lines.length; at++) {
    const words = lines[at]!.replace(MARKS, "");
    const { depth, text } = unquoted(lines[at]);
    if (code) {
      if (text.length >= code.length && !text.replaceAll(code[0]!, "")) code = "";
      out.push(words);
      continue;
    }
    const item = text.replace(ITEM, "");
    code = item.match(/^(?:`{3,}(?!.*`)|~{3,})/)?.[0] ?? "";
    const row = !code && text && !/^#{1,6}(?:\s|$)/.test(item);
    if (!row || table !== depth || item !== text) table = 0;
    if (row && !table && item.includes("|")) {
      const next = unquoted(lines[at + 1]);
      if (next.depth === depth && next.text.includes("|") && SEPARATOR.test(next.text) && cells(next.text) === cells(item)) {
        table = depth;
        at++;
      }
    }
    out.push(table ? item.replace(ALIASED, "").replace(/(\\)?\|/g, (_, escaped) => (escaped ? "|" : " ")) : words);
  }
  return out;
}

// Markdown as one line of its words, as views.rs `plain` makes it.
const plain = (body: string) =>
  unmarked(body.replace(/^---\n[\s\S]*?\n---/, "").split("\n")).join(" ")
    .split(/\s+/).filter(Boolean).join(" ").replace(ALIASED, "").replace(LINK, "$1").replace(/\*\*|__|`|\[\[|\]\]/g, "");

// One lowercase character for each character, as views.rs folds them: a whole
// string's toLowerCase() can be longer than the string, and writes Σ
// differently at the end of a word.
const fold = (text: string | string[]) => [...text].map((c) => Array.from(c.toLowerCase())[0] ?? c);

// Text to look for and its other forms, which count only as whole words, as
// views.rs `Sought`.
type Sought = { text: string[]; forms: string[][] };

const LETTER = /[\p{L}\p{N}]/u;
const startsAt = (text: string[], at: number, words: string[]) => words.every((c, j) => text[at + j] === c);
// The length of what starts at `at`, or 0.
function lengthAt(text: string[], at: number, { text: typed, forms }: Sought) {
  if (startsAt(text, at, typed)) return typed.length;
  return forms.find((f) => startsAt(text, at, f) && !LETTER.test(text[at - 1] ?? "") && !LETTER.test(text[at + f.length] ?? ""))?.length ?? 0;
}
const has = (text: string[], word: Sought) => text.some((_, i) => lengthAt(text, i, word) > 0);
const phraseOf = (query: string): Sought => ({ text: fold(query), forms: [] });
function wordsOf(query: string): Sought[] {
  const lower = fold(query).join(""), forms = otherForms(lower);
  return [...new Set(queryWords(lower))].map((word) => ({ text: [...word], forms: (forms.get(word)?.forms ?? []).map((f) => [...f]) }));
}

// Whether `text` holds every word of the query, or another form of it.
export function holds(text: string, query: string) {
  const chars = fold(text);
  return wordsOf(query).every((w) => has(chars, w));
}

// A word of one or two Latin letters, which is inside many others.
const SHORT = /^\p{Script=Latin}{1,2}$/u;
// What a short word is inside another word after. Chinese, Japanese and Thai
// put no space before a Latin word.
const LATIN = /[\p{Script=Latin}\p{N}]/u;

// A place in a text that holds a word: where it starts and ends, which word,
// and whether it is a short one inside another word.
type Place = { at: number; end: number; word: Sought; inside: boolean };

// Each place `text` holds the query, or else one of its separate words, as
// views.rs `places`.
function places(text: string[], query: string): Place[] {
  const phrase = phraseOf(query);
  if (!phrase.text.length) return [];
  // The longest first, for a word that starts another.
  const sought = has(text, phrase) ? [phrase] : wordsOf(query).sort((a, b) => b.text.length - a.text.length);
  const short = new Set(sought.filter((w) => SHORT.test(w.text.join(""))));
  const out: Place[] = [];
  for (let i = 0; i < text.length;) {
    const word = sought.find((w) => lengthAt(text, i, w) > 0);
    const end = i + (word ? lengthAt(text, i, word) : 1);
    if (word) out.push({ at: i, end, word, inside: short.has(word) && LATIN.test(text[i - 1] ?? "") });
    i = end;
  }
  return out;
}

// The place in `found` where the stretch with the most different words
// starts, the shortest of equals, as views.rs `most_words`. A short word
// inside another counts only when no word starts with it.
function densest(found: Place[]) {
  const starts = new Set(found.filter((p) => !p.inside).map((p) => p.word));
  const counted = found.filter((p) => !p.inside || !starts.has(p.word));
  const all = new Set(counted.map((p) => p.word)).size;
  let best = counted[0], most = 0, shortest = 0;
  for (const [i, place] of counted.entries()) {
    const seen = new Set<Sought>();
    let to = place.end;
    for (let j = i; seen.size < all && j < counted.length && counted[j]!.at < place.at + AFTER; j++) {
      const { word, end } = counted[j]!;
      if (!seen.has(word)) to = end;
      seen.add(word);
    }
    const length = to - place.at;
    if (seen.size > most || (seen.size === most && length < shortest)) [best, most, shortest] = [place, seen.size, length];
  }
  return best;
}

// The first whole word from `reach` on, before `at`.
function wordFrom(chars: string[], reach: number, at: number) {
  const space = chars.indexOf(" ", reach);
  return reach === 0 || chars[reach - 1] === " " || space < 0 || space >= at ? reach : space + 1;
}

// The first whole word that a narrow list has room for before `at`. Chinese
// and Japanese characters and emoji are twice as wide, so each counts as two.
function wordInView(chars: string[], at: number) {
  let reach = at, room = NARROW;
  while (reach > 0 && (room -= chars[reach - 1]! >= "\u2E80" ? 2 : 1) >= 0) reach--;
  return wordFrom(chars, reach, at);
}

// The line of `text` that matched, chosen and cut as views.rs `snippet` does:
// around the first place it holds the query, or else around the place with
// the most of its separate words, when `title` and the text have them all
// and `title` alone doesn't.
function lineOf(title: string | undefined, text: string, query: string) {
  const chars = [...plain(text)], lower = fold(chars);
  const best = densest(places(lower, query));
  if (!best) return "";
  if (title != null && !has(lower, phraseOf(query)) && (holds(title, query) || !holds(`${title} ${chars.join("")}`, query))) return "";
  const { at, end: matched } = best;
  const before = Math.max(BEFORE, BEFORE + AFTER - (chars.length - matched));
  const start = wordFrom(chars, Math.max(0, at - before), at);
  const end = Math.min(chars.length, matched + AFTER);
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

// A record's line around the match: the server's, or from the text on this
// device (sealed notes are searched here).
export const snippetOf = (row: { title?: string; snippet?: string | undefined; body?: string | null | undefined }, query: string) =>
  row.snippet || lineOf(row.title, row.body ?? "", query);

// Text whose first letter is written right to left.
const RTL = /^\P{L}*[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}]/u;

// The line with what matched in bold, a short word only where a word starts
// with it. In a narrow row the CSS leaves out the start of `.lead`, so the
// match stays in view. It can't for text written right to left, so that is
// always cut near the match.
export function Snippet(props: { text: string; query: string }) {
  const line = () => {
    const chars = [...props.text], lower = fold(chars);
    const found = places(lower, props.query).filter((p) => !p.inside);
    const rtl = RTL.test(props.text);
    const best = densest(found);
    let cut = best ? wordInView(chars, best.at) : 0;
    // A space at the end of `.lead` would show at its left.
    if (!rtl && chars[cut - 1] === " ") cut--;
    // Text, then what matched, by turns.
    const parts = (from: number, to: number) => {
      const out: string[] = [];
      for (const { at, end } of found) {
        const start = Math.max(at, from), stop = Math.min(end, to);
        if (start >= stop) continue;
        out.push(chars.slice(from, start).join(""), chars.slice(start, stop).join(""));
        from = stop;
      }
      return [...out, chars.slice(from, to).join("")];
    };
    const rest = parts(cut, chars.length);
    if (rtl && cut) rest[0] = `…${rest[0]}`;
    return { lead: rtl || !cut ? null : parts(0, cut), rest };
  };
  const bold = (parts: string[]) => <For each={parts}>{(part, i) => (i() % 2 ? <b>{part}</b> : part)}</For>;
  return (
    <span class="snippet">
      <Show when={line().lead} fallback={bold(line().rest)}>
        {(lead) => <><span class="lead"><bdi dir="ltr">{bold(lead())}</bdi></span><span class="found">{bold(line().rest)}</span></>}
      </Show>
    </span>
  );
}

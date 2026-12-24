import { For, Show } from "solid-js";
import { queryWords } from "../store/shared";

// Quote and list marks, then a heading's or a checkbox. A # with no space
// after it is a tag.
const MARKS = /^\s*[>*-]*(?:#+(?=\s|$)|\s*\[[ xX]\](?=\s|$))?/;
const LINK = /!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;

// Characters a line keeps before and after the match, as views.rs has them.
const BEFORE = 20, AFTER = 80;
// Characters before the match that a list 240px wide has room for.
const NARROW = 12;

// Markdown as one line of its words, as views.rs `plain` makes it.
const plain = (body: string) =>
  body.replace(/^---\n[\s\S]*?\n---/, "").split("\n").map((line) => line.replace(MARKS, "")).join(" ")
    .split(/\s+/).filter(Boolean).join(" ").replace(/\[\[[^[\]|]*\|/g, "").replace(LINK, "$1").replace(/\*\*|__|`|\[\[|\]\]/g, "");

// One lowercase character for each character, as views.rs folds them: a whole
// string's toLowerCase() can be longer than the string, and writes Σ
// differently at the end of a word.
const fold = (text: string | string[]) => [...text].map((c) => Array.from(c.toLowerCase())[0] ?? c);

const startsAt = (text: string[], at: number, words: string[]) => words.every((c, j) => text[at + j] === c);
const has = (text: string[], words: string[]) => text.some((_, i) => startsAt(text, i, words));
const wordsOf = (query: string) => [...new Set(queryWords(fold(query).join("")))].map((word) => [...word]);

// Whether `text` holds every word of the query.
export function holds(text: string, query: string) {
  const chars = fold(text);
  return wordsOf(query).every((w) => has(chars, w));
}

// Each place `text` holds the query, or else one of its separate words, with
// where it ends.
function places(text: string[], query: string): [at: number, end: number][] {
  const phrase = fold(query);
  if (!phrase.length) return [];
  // The longest first, for a word that starts another.
  const sought = has(text, phrase) ? [phrase] : wordsOf(query).sort((a, b) => b.length - a.length);
  const out: [number, number][] = [];
  for (let i = 0; i < text.length;) {
    const word = sought.find((w) => startsAt(text, i, w));
    if (word) out.push([i, i + word.length]);
    i += word?.length ?? 1;
  }
  return out;
}

// The place in `found` where the stretch with the most different words
// starts, the shortest of equals, as views.rs `most_words`.
function densest(text: string[], found: [at: number, end: number][]) {
  let best = found[0], most = 0, shortest = 0;
  for (const [i, place] of found.entries()) {
    const seen = new Set<string>();
    let to = place[1];
    for (let j = i; j < found.length && found[j]![0] < place[0] + AFTER; j++) {
      const word = text.slice(...found[j]!).join("");
      if (!seen.has(word)) to = found[j]![1];
      seen.add(word);
    }
    const length = to - place[0];
    if (seen.size > most || (seen.size === most && length < shortest)) [best, most, shortest] = [place, seen.size, length];
  }
  return best;
}

// A word of one or two Latin letters, which is inside many others.
const SHORT = /^\p{Script=Latin}{1,2}$/u;
const LETTER = /[\p{L}\p{N}]/u;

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
  const best = densest(lower, places(lower, query));
  if (!best) return "";
  if (title != null && !has(lower, fold(query)) && (holds(title, query) || !holds(`${title} ${chars.join("")}`, query))) return "";
  const [at, matched] = best;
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
    const found = places(lower, props.query).filter(([at, end]) => !LETTER.test(chars[at - 1] ?? "") || !SHORT.test(lower.slice(at, end).join("")));
    const rtl = RTL.test(props.text);
    const best = densest(lower, found);
    let cut = best ? wordInView(chars, best[0]) : 0;
    // A space at the end of `.lead` would show at its left.
    if (!rtl && chars[cut - 1] === " ") cut--;
    // Text, then what matched, by turns.
    const parts = (from: number, to: number) => {
      const out: string[] = [];
      for (const [at, end] of found) {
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

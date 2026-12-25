// The words of a suggestion, and which of them only say when. Apart from
// suggest_subject.ts: the count of what waits (needs.ts) loads this at startup.
import { typoDistance } from "./fuzzy";

// Words that say nothing about which plan a sentence is.
const FILLER = new Set("a an the to and or for with at on in of by from about re my our i i'm im we me us it is be need needs must should have has got gotta please pls plz also then will just maybe really still don't dont forget remember some that this todo".split(" "));
const DAY_WORD = /^(?:mon|tues?|wed|thurs?|thu|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|january|february|march|april|may|june|july|august|september|october|november|december|today|tonight|tonite|tomorrow|tomoz|tmrw?|tmw|yesterday|next|weeks?|weekend|weekday|fortnight|months?|years?|days?|daily|weekly|monthly|morning|noon|midday|lunchtime|afternoon|arvo|evening|night|midnight|am|pm|hours?|hrs?|mins?|minutes?)$/;
const LONG_DAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "tomorrow", "tonight", "january", "february", "september", "october", "november", "december"];

// Names that are also a filler word or a month, and the words that a name
// follows.
const NAME_TOO = new Set(["will", "jan", "april", "may", "june", "august"]);
export const BEFORE_NAME = new Set("call ring phone text txt email message msg tell ask see meet visit invite with".split(" "));

// `capital`: written with one, and not only because it starts a sentence.
// `gap`: what stands between the word before and this one.
export interface Word { word: string; time: boolean; filler: boolean; capital: boolean; gap: string }

// The layer asks about every suggestion against every dismissal on each
// keystroke, so a text is read once.
export function once<T>(read: (text: string) => T): (text: string) => T {
  const kept = new Map<string, T>();
  return (text) => {
    let out = kept.get(text);
    if (out === undefined) {
      out = read(text);
      if (kept.size >= 2000) kept.clear();
      kept.set(text, out);
    }
    return out;
  };
}

// The same word, or one typo apart when both have at least five letters:
// "Tom" and "Tim" are two people.
export const near = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 5 && a[0] === b[0] && !/\d/.test(a + b) && typoDistance(a, b, 1) <= 1);

const timeWord = (w: string) => /\d/.test(w) || DAY_WORD.test(w) || LONG_DAY_WORDS.some((d) => near(w, d));

export const words = once((text): Word[] => {
  const clean = text.normalize("NFKC").replaceAll("’", "'");
  const found = [...clean.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}':]*/gu)];
  return found.map((m, i) => {
    const word = m[0].toLowerCase();
    const before = found[i - 1]?.[0].toLowerCase() ?? "";
    const after = found[i + 1]?.[0] ?? "";
    // "call Will", "see may friday", but not "see 5 May" or "in May".
    const name = NAME_TOO.has(word) && !/^\d/.test(after) && (BEFORE_NAME.has(before) || (word === "will" && /^W/.test(m[0]) && /[\p{L}\p{N},]\s+$/u.test(clean.slice(0, m.index))));
    const capital = /^\p{Lu}/u.test(m[0]) && /[\p{L}\p{N},]\s+\S?$/u.test(clean.slice(0, m.index));
    const last = found[i - 1];
    return { word, time: !name && timeWord(word), filler: !name && FILLER.has(word), capital, gap: clean.slice(last ? last.index + last[0].length : 0, m.index) };
  });
});

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
// Numbers that are part of a day, a time or a length of time.
export const TIME_NUMBER = new RegExp(`\\d{4}-\\d\\d-\\d\\d(?:t[\\d:]+)?|\\b\\d{1,2}[:.]\\d\\d\\b|\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b|\\b\\d+\\s*(?:am|pm|st|nd|rd|th|h|hours?|hrs?|mins?|minutes?|days?|weeks?|months?|years?)\\b|\\b\\d{1,2}\\s+(?:of\\s+)?${MONTH}|\\b${MONTH}\\s+\\d{1,2}\\b|\\b(?:at|by|until|till|before|from)\\s+\\d{1,2}\\b|\\b(?:19|20)\\d\\d\\b`, "g");

// Whether `text` is only a day or a time, "Sun 17 Jan 2027". A code such as
// "Q3" is a name.
export function onlyDays(text: string): boolean {
  const lower = text.toLowerCase();
  const rest = lower.replace(TIME_NUMBER, " ");
  const left = words(rest).filter((w) => !w.filler);
  return (left.length > 0 || rest !== lower) && left.every((w) => w.time && !/\p{L}.*\d|\d.*\p{L}/u.test(w.word));
}

// Whether `text` has a word of its own that `other` lacks.
export const addsWords = (text: string, other: string) => {
  const said = new Set(words(other).map((w) => w.word));
  return words(text).some((w) => !w.filler && !said.has(w.word));
};

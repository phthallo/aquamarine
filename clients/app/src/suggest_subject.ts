// What a dismissed suggestion was about, and whether another one is about
// the same thing, so a dismissal outlives edits to its sentence.
import { typoDistance } from "./fuzzy";
import { linkWords } from "./journal_links";
import { RELATIONS, shortFor } from "./people_words";
import { ERRAND } from "./plan_words";
import type { Store } from "./store";
// Not from ./suggestions: this module is loaded at startup, and that one isn't.
import { MASK, sentenceBounds } from "./suggest_card";
import { dismissedPeople, noteDecisions, removeDecisions, UNDONE_LINE } from "./suggest_decisions";
import type { SuggestionDecision, SuggestionSubject } from "./types";

// A suggestion as the note shows it: its dismissal key, its kind, the words
// it covers and what it proposes.
export interface Proposed { key: string; kind: string; text: string; about: SuggestionSubject }

const NAMES = new Set(["person", "link", "note"]);
const PLANS = new Set(["task", "event"]);

// Words that say nothing about which plan a sentence is.
const FILLER = new Set("a an the to and or for with at on in of by from about re my our i i'm im we me us it is be need needs must should have has got gotta please pls plz also then will just maybe really still don't dont forget remember some that this todo".split(" "));
const DAY_WORD = /^(?:mon|tues?|wed|thurs?|thu|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|january|february|march|april|may|june|july|august|september|october|november|december|today|tonight|tonite|tomorrow|tomoz|tmrw?|tmw|yesterday|next|weeks?|weekend|weekday|fortnight|months?|years?|days?|daily|weekly|monthly|morning|noon|midday|lunchtime|afternoon|arvo|evening|night|midnight|am|pm|hours?|hrs?|mins?|minutes?)$/;
const LONG_DAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "tomorrow", "tonight", "january", "february", "september", "october", "november", "december"];

// Names that are also a filler word or a month, and the words that a name
// follows.
const NAME_TOO = new Set(["will", "jan", "april", "may", "june", "august"]);
const BEFORE_NAME = new Set("call ring phone text txt email message msg tell ask see meet visit invite with".split(" "));
// Verbs that need the words after them to say which plan it is.
const ACTIONS = new Set([...ERRAND, ...BEFORE_NAME, "get", "do", "make", "go", "talk", "start"]);

// `capital`: written with one, and not only because it starts a sentence.
// `gap`: what stands between the word before and this one.
interface Word { word: string; time: boolean; filler: boolean; capital: boolean; gap: string }

// The layer asks about every suggestion against every dismissal on each
// keystroke, so a text is read once.
function once<T>(read: (text: string) => T): (text: string) => T {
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
const near = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 5 && a[0] === b[0] && !/\d/.test(a + b) && typoDistance(a, b, 1) <= 1);

const timeWord = (w: string) => /\d/.test(w) || DAY_WORD.test(w) || LONG_DAY_WORDS.some((d) => near(w, d));

const words = once((text): Word[] => {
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

const plain = once((text): string[] => {
  const all = words(text).filter((w) => !w.time);
  const kept = all.filter((w) => !w.filler);
  return [...new Set((kept.length ? kept : all).map((w) => w.word))];
});

// The words of a sentence as a note's editors give it: a link is Markdown, or
// hidden behind MASK with a "'s" left after it.
const ownWords = once((text) => words(linkWords(text).replace(new RegExp(`${MASK}['’]\\p{L}+`, "gu"), " ")).filter((w) => !w.time && !w.filler).map((w) => w.word));

const has = (list: string[], w: string) => list.some((l) => near(w, l));

// Whether two texts say the same thing: one word in five of the shorter may
// be missing from the longer, but not the word each starts with, which is
// the action. Added, removed, reordered and misspelt words change nothing.
function alike(a: string, b: string): boolean {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length);
  if (!short.length) return false;
  // One word stands for a longer text that starts with it, unless it is only
  // an action: "dentist" for "dentist about the crown", not "call" for
  // "call the bank".
  if (short.length === 1) return near(short[0], long[0]) && (long.length === 1 || !ACTIONS.has(short[0]));
  return short.filter((w) => has(long, w)).length / short.length >= 0.8 && (has(long, short[0]) || has(short, long[0]));
}

const nameWords = (name: string) => words(name.normalize("NFD").replace(/\p{M}/gu, "")).map((w) => w.word);

// Within a note a first name also stands for the full one, and a longer
// name may be a typo apart; across notes only the whole name counts.
function sameName(a: string, b: string, inNote: boolean): boolean {
  const [short, long] = [nameWords(a), nameWords(b)].sort((x, y) => x.length - y.length);
  if (!short.length) return false;
  if (!inNote) return short.join(" ") === long.join(" ");
  return short.every((w) => has(long, w));
}
const sharedName = (a: string[] | undefined, b: string[] | undefined, inNote: boolean) => (a ?? []).some((x) => (b ?? []).some((y) => sameName(x, y, inNote)));

// Verbs that a person's name follows. "send" and "give" need more to go by:
// "send tim the lease", "send the lease to tim".
const CONTACT = new Set([...BEFORE_NAME, "remind", "ping", "contact", "chase"]);
const WRITES = new Set(["text", "txt", "email", "message", "msg"]);
const HANDS_OVER =new Set(["send", "give"]);
const DETERMINER = new Set("the a an my our your his her their this that these those some".split(" "));
// Words in a name's place that may stand for anyone, or name nobody.
const NOT_A_NAME = new Set("him her them you everyone everybody someone anyone people team folks guys family landlord dentist doctor vet plumber electrician agent lawyer accountant teacher gp hr reception client customer school office work reception support insurance bank council if whether how what when where why who which back up off out over around again asap now tho though".split(" "));
// Relatives a person has few of, so two of them are two people.
const KIN = new Set(["mother", "father", "sister", "brother", "grandmother", "grandfather", "aunt", "uncle"]);
const HONORIFIC = /^(?:dr|mr|mrs|ms|mx|miss|prof|professor)$/;
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
// Numbers that are part of a day, a time or a length of time.
const TIME_NUMBER = new RegExp(`\\d{4}-\\d\\d-\\d\\d(?:t[\\d:]+)?|\\b\\d{1,2}[:.]\\d\\d\\b|\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b|\\b\\d+\\s*(?:am|pm|st|nd|rd|th|h|hours?|hrs?|mins?|minutes?|days?|weeks?|months?|years?)\\b|\\b\\d{1,2}\\s+(?:of\\s+)?${MONTH}|\\b${MONTH}\\s+\\d{1,2}\\b|\\b(?:at|by|until|till|before|from)\\s+\\d{1,2}\\b|\\b(?:19|20)\\d\\d\\b`, "g");

// `kin` is set for "mum" and the like, which may be anyone's name.
interface Person { first: string; last: string; titled: boolean; kin: string }

// The person named at `i`, and where the words after the name start.
function personAt(all: Word[], i: number): [Person, number] | null {
  const titled = HONORIFIC.test(all[i]?.word ?? "");
  if (titled) i++;
  const naming = (w: Word | undefined) => !!w && !w.time && !w.filler && !NOT_A_NAME.has(w.word) && !ACTIONS.has(w.word);
  const w = all[i];
  if (!naming(w)) return null;
  const next = all[i + 1];
  const runsOn = naming(next) && !next.gap.trim();
  if (Object.hasOwn(RELATIONS, w.word)) {
    const kin = RELATIONS[w.word];
    if (runsOn && (next.capital || kin === "aunt" || kin === "uncle")) return personAt(all, i + 1);
    return KIN.has(kin) ? [{ first: "", last: "", titled, kin }, i + 1] : null;
  }
  const last = runsOn && (next.capital || titled) ? next.word : "";
  return [{ first: w.word, last, titled, kin: "" }, i + (last ? 2 : 1)];
}

function peopleIn(all: Word[]): Person[] {
  const out: Person[] = [];
  all.forEach((w, i) => {
    let named: [Person, number] | null = null;
    if (HANDS_OVER.has(w.word)) {
      named = personAt(all, i + 1);
      if (named && !DETERMINER.has(all[named[1]]?.word)) named = null;
      const to = all.findIndex((x, j) => j > i && (x.word === "to" || ACTIONS.has(x.word)));
      if (!named && all[to]?.word === "to") named = personAt(all, to + 1);
    } else if (CONTACT.has(w.word) || (w.word === "to" && /^(?:talk|speak)$/.test(all[i - 1]?.word ?? ""))) {
      named = personAt(all, i + 1);
      // "email invoice to sam" is not about someone called Invoice.
      if (named && WRITES.has(w.word) && all[named[1]]?.word === "to" && !all[i + 1].capital) named = null;
    }
    // "sam, tim and dana"
    while (named) {
      out.push(named[0]);
      let at: number = named[1];
      if (all[at]?.word === "and") at++;
      else if (!/[,&+/]/.test(all[at]?.gap ?? "")) break;
      named = personAt(all, at);
    }
  });
  return out;
}

const namedIn = once((text) => {
  const bare = text.normalize("NFD").replace(/\p{M}/gu, "");
  const people = peopleIn(words(bare).map((w) => ({ ...w, word: w.word.replace(/'s?$/, "") })));
  const numbers = [...bare.toLowerCase().replace(TIME_NUMBER, " ").matchAll(/(?<![\p{L}\d.])\d+(?:\.\d+)*(?![\p{L}\d])/gu)].map((m) => m[0]);
  return { people, numbers };
});

// Dana is not short for Dan.
const shortened = (a: string, b: string) => shortFor(a, b) && !(b.startsWith(a) && b.length - a.length < 2);
// "jhon" for "john".
const swapped = (a: string, b: string) => a.length === b.length && a.length >= 3 && [...a].some((c, i) => i > 0 && a.slice(0, i - 1) + c + a[i - 1] + a.slice(i + 1) === b);
const sameWord = (a: string, b: string) => !!a && !!b && (near(a, b) || swapped(a, b) || shortened(a, b) || shortened(b, a));

function maybeSame(p: Person, q: Person): boolean {
  if (p.kin || q.kin) return !p.kin || !q.kin || p.kin === q.kin;
  const [first, last] = [sameWord(p.first, q.first), sameWord(p.last, q.last)];
  if (p.last && q.last && !p.titled && !q.titled) return first && last;
  return first || last || sameWord(p.first, q.last) || sameWord(p.last, q.first);
}

// Whether two texts are about different people or numbers, such as "call tim
// about the lease" and "call sam about the lease". A name or number that
// only one of them has does not count, nor does a role or a pronoun beside a
// name: "the dentist" may be Dr Patel.
export function namesDiffer(a: string, b: string): boolean {
  const [x, y] = [namedIn(a), namedIn(b)];
  if (x.people.length && y.people.length && !x.people.some((p) => y.people.some((q) => maybeSame(p, q)))) return true;
  return x.numbers.some((n) => !y.numbers.includes(n)) && y.numbers.some((n) => !x.numbers.includes(n));
}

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

type Data = NonNullable<SuggestionDecision["data"]>;

const timeWords = (text: string) => words(text).filter((w) => w.time).map((w) => w.word);
// Whether `text` names a day or time that `before` does not.
const addsTime = (text: string, before: string) => timeWords(text).some((w) => !has(timeWords(before), w));

// Whether the sentence names a day or time it did not have, and the plan is
// now for another one. A day taken away is no change, nor is a relative day
// read on a later date.
function newTime(old: SuggestionSubject | undefined, oldText: string, p: Proposed): boolean {
  const { day, time } = p.about;
  if (old && !(day && day !== old.day) && !(time && time !== old.time)) return false;
  if (!day && !time) return false;
  // An older dismissal's sentence lacks its inline code, which can hold a
  // number ("v2"); its title or its words have it.
  return addsTime((old && p.about.said) ?? p.text, [old?.said, old?.title, oldText].filter(Boolean).join("\n"));
}

const sentences = once((text) => text.split(/(?<=[.!?]["')\]]?)\s+|\n/));
// How many words one text has and the other does not.
const apart = (a: string, b: string) => plain(a).filter((w) => !has(plain(b), w)).length + plain(b).filter((w) => !has(plain(a), w)).length;

// Whether another sentence of the note is the dismissed one, as it was or
// since edited, so that `now` is a plan of its own: the one closer in words
// to what was dismissed.
function standsElsewhere(said: string, now: string, others: string[]): boolean {
  const far = apart(said, now);
  return far > 0 && others.some((text) => sentences(text).some((s) => alike(s, said) && !addsTime(s, said) && apart(said, s) < far));
}

// Whether `now` has only words of the undone `line`, and is not a line of its
// own beside it. A link hides words, so a sentence with one can't be told apart.
function inUndoneLine(line: string, now: string, others: () => string[]): boolean {
  const own = ownWords(now);
  const all = words(line).map((w) => w.word);
  if (!own.length || !own.every((w) => has(all, w))) return false;
  if (now.includes(MASK) || linkWords(now) !== now) return true;
  const far = apart(line, now);
  return !others().some((text) => sentences(text).some((s) => own.every((w) => has(ownWords(s), w)) && apart(line, s) < far));
}

function covers(row: SuggestionDecision, data: Data, p: Proposed, others: () => string[]): boolean {
  const old = data.about;
  if (NAMES.has(row.kind) && NAMES.has(p.kind)) {
    if (data.key === p.key) return true;
    if (old?.record && p.about.record) return old.record === p.about.record;
    const names = old?.names ?? [data.text];
    // Only a person is known by part of their name: a note "Trip" is not
    // the note "Trip budget".
    return sharedName(names, p.about.names, row.kind === "person" || p.kind === "person");
  }
  if (!PLANS.has(row.kind) || !PLANS.has(p.kind)) return data.key === p.key;
  if (newTime(old, data.text, p)) return false;
  // Every plan in an undone line: "gym friday, lunch saturday" is two.
  if (data.key.startsWith(UNDONE_LINE) && inUndoneLine(data.text, p.about.said ?? "", others)) return true;
  // The device's match covers only the day, which two plans can share.
  const bare = (text: string) => words(text).every((w) => w.time || w.filler);
  const dayOnly = bare(p.text);
  if (data.key === p.key && !(dayOnly && old?.title)) return true;
  const best = (text: string, title: string | undefined) => (bare(text) && title ? title : text);
  const same = (!!old?.title && !!p.about.title && alike(old.title, p.about.title)) || alike(best(data.text, old?.title), best(p.text, p.about.title));
  return same && !standsElsewhere(old?.said ?? data.text, p.about.said ?? p.text, others());
}

// Whether `p` was dismissed in this note or, for a person not in People, in
// any note. `others`: the note's text without the suggestion's own sentence.
export function isDismissed(note: SuggestionDecision[], people: SuggestionDecision[], p: Proposed, others: () => string[]): boolean {
  if (note.some((d) => d.decision === "dismissed" && d.data && covers(d, d.data, p, others))) return true;
  return p.kind === "person" && !p.about.record && people.some((d) => sharedName(d.data?.about?.names, p.about.names, false));
}

// The dismissals that also hide what `row` dismissed.
function hiding(note: SuggestionDecision[], people: SuggestionDecision[], row: SuggestionDecision): SuggestionDecision[] {
  if (!row.data) return [];
  const p: Proposed = { key: row.data.key, kind: row.kind, text: row.data.text, about: row.data.about ?? { names: [row.data.text] } };
  return [...note.filter((d) => isDismissed([d], [], p, () => [])), ...people.filter((d) => isDismissed([], [d], p, () => []))];
}

// Takes a dismissal back, with every other one that would still hide the
// same suggestion in the note; it shows again. Here and not in
// suggest_decisions.ts, which loads at startup and needs no matching.
export function forgetDecision(store: Store, pageId: string, row: SuggestionDecision) {
  removeDecisions(store, pageId, [row, ...hiding(noteDecisions(store, pageId)(), dismissedPeople(store)(), row)]);
}

// The subject of a task or event with these fields, read from [from, to)
// of `text`.
export function planSubject(fields: Record<string, string>, text: string, from: number, to: number): SuggestionSubject {
  const [day = "", time = ""] = (fields.starts_at || fields.scheduled_at || fields.due_on || "").split("T");
  return { title: fields.title ?? "", day: day || null, time: time.slice(0, 5) || null, said: text.slice(...sentenceBounds(text, from, to)).trim().slice(0, 500) };
}

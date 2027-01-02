// The sentences of an answer that only repeat the rows of its changes, which
// the answer leaves out. A sentence goes only when each of its words is one of
// the change that it names; any other word, number, day or time keeps it.
import { kindsOf, PAST } from "./ai_session";
import { eventTimes, serverDay, workspaceTime } from "./event_times";
import { waitingWords } from "./screens/entry_rows";
import type { Store } from "./store";
import type { AiAction } from "./types";
import { dayOf, toInput } from "./zone";

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const PLAIN = new Set("a an the and to at on in by for from of with until till due it its this these them i i've i'd have your you my as new also called named titled ok okay done sure".split(" "));
const PROPOSES = ["proposed", "propose", "proposing", "suggested", "suggest"];
// How a sentence that only tells of the changes begins.
const TELLS = /^(?:(?:ok|okay|done|sure)[,:]? )?(?:i've|i have|i)(?: also)? /;
const MORE: Record<string, string[]> = {
  Add: ["create", "created", "creating", "put", "set", "scheduled", "schedule", "scheduling", "planned", "planning"],
  Change: ["move", "moved", "moving", "reschedule", "rescheduled", "rescheduling", "update", "updated", "updating"],
  Schedule: ["change", "changed", "changing", "move", "moved", "moving", "reschedule", "rescheduled", "rescheduling", "set", "update", "updated", "updating"],
  Plan: ["schedule", "scheduled", "scheduling", "move", "moved", "moving"], Delete: ["remove", "removed", "removing"]
};

const month = MONTHS.map((m) => `${m}|${m.slice(0, 3)}`).join("|");
const DATE = new RegExp(`\\b(?:(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${month})|(${month}) (\\d{1,2})(?:st|nd|rd|th)?)\\b(?:,? (\\d{4}))?`, "g");
const TIME = /\b(\d{1,2})(?::(\d{2}))? ?(am|pm)\b|\b(\d{1,2}):(\d{2})\b/g;
const monthOf = (name: string) => MONTHS.findIndex((m) => m.startsWith(name.slice(0, 3))) + 1;
const dated = (m: number, d: number) => `date${m}x${d}`;
const timed = (minutes: number) => `time${minutes}`;

// The words of a text, with a day and a time as one word each, however they
// are written.
function wordsOf(text: string): string[] {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/\*\*|`/g, "")
    .replace(DATE, (_all, d1, m1, m2, d2, year) => ` ${dated(monthOf(m1 ?? m2), Number(d1 ?? d2))} ${year ?? ""} `)
    .replace(TIME, (_all, h, m, half, h24, m24) => ` ${timed(half ? (Number(h) % 12 + (half === "pm" ? 12 : 0)) * 60 + Number(m ?? 0) : Number(h24) * 60 + Number(m24))} `)
    .match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) ?? [];
}

function knownOf(store: Store, action: AiAction): Set<string> {
  const { name, state, note } = waitingWords(store, { ...action, status: "proposed" });
  const [kind] = kindsOf([action]), verb = kind?.verb ?? "", noun = kind?.noun.split(" ").at(-1) ?? "";
  const known = new Set([...PLAIN, ...PROPOSES, ...[name, state ?? "", note ?? ""].flatMap(wordsOf), ...(MORE[verb] ?? []), noun, `${noun}s`]);
  for (const word of [verb.toLowerCase(), PAST[verb] ?? "", `${verb.toLowerCase().replace(/e$/, "")}ing`]) known.add(word);
  const day = (ymd: string | null) => {
    if (!ymd) return;
    const [y, m, d] = ymd.split("-").map(Number) as [number, number, number], week = DAYS[new Date(y, m - 1, d).getDay()]!;
    const today = dayOf(new Date(), store.timezone), away = Math.round((Date.parse(ymd) - Date.parse(today)) / 864e5);
    for (const word of [week, week.slice(0, 3), dated(m, d), String(y), away === 0 ? "today" : away === 1 ? "tomorrow" : ""]) known.add(word);
  };
  const at = (time: Date | null, days = true) => {
    if (!time) return;
    if (days) day(dayOf(time, store.timezone));
    const [h, m] = toInput(time, store.timezone).slice(11, 16).split(":").map(Number) as [number, number];
    known.add(timed(h * 60 + m));
  };
  const args = action.arguments ?? {};
  day(serverDay(args.due_on));
  at(workspaceTime(store, args.scheduled_at));
  if (action.tool.startsWith("events_")) { const { start, end } = eventTimes(store, action); at(start); at(end); }
  // No word that turns a sentence round, also where a name has it.
  for (const word of known) if (/^(not?|never|only|already|except|without|instead|but|cannot|unless)$|n't$/.test(word)) known.delete(word);
  return known;
}

// A sentence that only says that the changes wait, such as "Both tasks are
// ready for you to accept". It would stay and be wrong once they are decided.
const WAITS = /^(?:(?:the|these|those|your|both|all|one|two|three|four|five|six|seven|eight|nine|ten|\d+|new|proposed|suggested|of) )*(?:changes?|tasks?|events?|notes?|suggestions?|edits?) (?:are|is) (?:(?:ready|waiting|below) )+(?:for (?:you|your (?:review|approval|ok|yes)) )?(?:to (?:accept|add|apply|approve|confirm|review|check|dismiss|or|and| )+)?$/;

const waits = (text: string) => WAITS.test(`${wordsOf(text).join(" ")} `);

// Each part between two "and"s is about one change, so that a day of one is
// not read as that of another.
const named = (text: string, known: Set<string>[]) => /^[\p{L}\p{N}\s.,;:!'’‘"“”()*`–—-]*$/u.test(text)
  && text.split(/,|;|\band\b/i).every((part) => known.some((of) => wordsOf(part).every((word) => of.has(word))));

function repeats(sentence: string, known: Set<string>[]): boolean {
  if (waits(sentence)) return true;
  // "Two tasks are ready for you to accept: wash the trays, and order labels."
  const colon = sentence.search(/:(?:\s|$)/);
  if (colon > 0 && waits(sentence.slice(0, colon))) return named(sentence.slice(colon + 1), known);
  const words = wordsOf(sentence);
  return TELLS.test(`${words.join(" ")} `) && named(sentence, known)
    && known.some((of) => words.some((word) => PROPOSES.includes(word) || of.has(word) && !PLAIN.has(word)));
}

// `running`: the last sentence may not have ended, and its last word not either.
export function withoutRepeats(store: Store, text: string, actions: AiAction[], running: boolean): string {
  const told = actions.filter((a) => !a.remote && a.status !== "failed");
  if (!told.length) return text;
  const known = told.map((a) => knownOf(store, a));
  return text.split(/\n{2,}/).map((block) => {
    // A list, a table or a heading is the answer's own.
    if (/\n|^\s*(?:[-*+#>|]|\d+[.)])\s/.test(block)) return block;
    // Not after an initial or a short title such as "Dr.".
    const sentences = block.split(/(?<=[.!?])(?<!\b\p{Lu}\p{L}{0,2}\.)\s+/u);
    return sentences.filter((sentence, i) => !repeats(running && i === sentences.length - 1 && !/[.!?]$/.test(sentence) ? sentence.replace(/\S*$/, "") : sentence, known)).join(" ");
  }).filter((block) => block.trim()).join("\n\n");
}

import { fieldsWithoutLinks } from "./markdown";
import { ERRAND } from "./plan_words";
import { datePhrases } from "./date_phrases";
import { journalReader, lineAt } from "./suggestions";

// Whether the tasks and events a note's lines describe are the writer's own.
// Study notes about a book, a story, test cases, recipes and the like
// describe what others do or what anyone could do: there tasks and events
// are not suggested, unless a line is in the writer's own voice ("i need
// to…", "- finish essay draft by fri") or under a to-do heading or lead-in.

export interface Kind {
  // What the menu says the note looks like: "Looks like {label}".
  label: string;
  // Words in the title, category or tags that name the kind.
  title: RegExp;
  // Lines that read as the kind; each adds evidence.
  body?: RegExp;
  // The score of the note's lines. At QUIET_BELOW or more tasks and events
  // are still suggested, never applied without asking.
  score?: number;
  // "I" and "we" are someone else: a narrator, a speaker, a sender.
  others?: boolean;
  // Imperative lines are steps anyone follows, not the writer's errands.
  steps?: boolean;
  // A line with a day still to come is the writer's own plan ("Mon 7am:
  // legs" in a workout plan, a lecture's exam date).
  dated?: boolean;
}

// What a note can look like. One entry adds a kind.
export const KINDS = {
  study: {
    label: "study notes",
    title: /\b(?:study|studying|notes on|reading notes|book|novel|literature|lit|english|essay|revision|revise|chapter|analysis|shakespeare|textbook)\b/i,
    body: /\b(?:chapter|ch\.?\s*\d+|act\s+(?:[ivx]+|\d+)|scene|theme|themes|motif|symbol\w*|quote|the author|narrator|protagonist|antagonist|character|characters|foreshadow\w*|irony|metaphor|imagery|stanza|thesis|soliloquy)\b/i
  },
  lecture: {
    label: "lecture or class notes",
    title: /\b(?:lecture|lec|class|course|seminar|tutorial|module|syllabus|bio|biology|chem|chemistry|physics|maths?|calc|calculus|econ|economics|psych|psychology)\b/i,
    body: /\b(?:professor|prof|lecturer|slides?|definition|def:|formula|theorem|equation|diagram|key terms?|textbook|syllabus|e\.g\.)/i,
    dated: true
  },
  fiction: {
    label: "a story or script",
    title: /\b(?:story|short story|fiction|manuscript|screenplay|script|worldbuilding|character sheet|plot|outline|fanfic)\b/i,
    body: /(?:["“][^"”]{3,}["”]\s*,?\s*(?:she|he|they|[A-Z][a-z]+)\s+(?:said|says|asked|asks|whispered|shouted|replied|cried)\b|^\s*(?:INT|EXT)\.|\b(?:she|he|they)\s+(?:must|has to|have to|needs to|need to)\s+\w+)/,
    others: true
  },
  game: {
    label: "notes from a game session",
    title: /(?:\b(?:dnd|campaign|session\s*\d*|one-?shot|tabletop|ttrpg|pathfinder|quest log|game notes)\b|\bd&d\b)/i,
    body: /\b(?:the party|npcs?|dm|gm|quests?|dungeon|level\s*\d+|lvl|hp|xp|initiative|loot|tavern|spells?|d20|nat 20|rolled)\b/i,
    others: true,
    dated: true
  },
  research: {
    label: "notes on a paper or article",
    title: /\b(?:paper|papers|article|literature review|lit review|research|journal club|abstract|summary of)\b/i,
    body: /(?:\bthe (?:paper|authors|study)\b|\bet al\b|\bfindings\b|\bresults show\b|\bwe propose\b|\bmethodology\b|\bparticipants\b|\bp\s*[<=]\s*0?\.\d|\(\w+,? \d{4}\)|\bdoi\b|\barxiv\b|\bhypothes[ie]s\b)/i,
    others: true
  },
  howto: {
    label: "a how-to guide",
    title: /\b(?:how to|how-to|guide|setup|set up|install|installation|instructions|manual|walkthrough|steps to|runbook|readme)\b/i,
    body: /(?:^\s*step\s*\d+|\b(?:click|tap|go to|navigate to|settings|select|install|press|enter your|download|log in to)\b)/i,
    steps: true
  },
  history: {
    label: "history or a timeline",
    title: /\b(?:history|timeline|biography|life of|historical|ww1|ww2|wwi|wwii|revolution|empire|dynasty)\b/i,
    body: /(?:\bin\s+1\d{3}\b|\b1\d{3}\b|\bwas born\b|\bdied\b|\breigned\b|\bfounded\b|\bcentury\b|\btreaty\b|\b\d+\s*(?:bc|bce|ad|ce)\b)/i
  },
  lyrics: {
    label: "lyrics or a poem",
    title: /\b(?:lyrics|song|poem|poems|verse|haiku|sonnet)\b/i,
    body: /^\s*\[?(?:verse|chorus|bridge|pre-chorus|outro|intro|refrain)\b/i,
    others: true
  },
  transcript: {
    label: "a transcript",
    title: /\b(?:transcript|interview with|podcast|q&a)\b/i,
    body: /(?:^\s*(?:q|a|interviewer|interviewee|host|guest|speaker\s*\d+)\s*:|\[\d{1,2}:\d{2}(?::\d{2})?\])/i,
    others: true
  },
  template: {
    label: "a template or reusable checklist",
    title: /\b(?:template|checklist|boilerplate)\b/i,
    steps: true
  },
  email: {
    label: "a pasted email or message",
    title: /(?:^(?:re|fwd?|fw)\s*:|\b(?:email|e-mail|newsletter|message from)\b)/i,
    body: /(?:^\s*(?:from|to|cc|subject|sent):\s|^\s*(?:hi|hey|hello|dear)\s+\w+[,!]|^\s*(?:best|regards|kind regards|cheers|thanks|sincerely)\s*,?\s*$|\bunsubscribe\b)/i,
    score: 0.6,
    others: true
  },
  quotes: {
    label: "a collection of quotes",
    title: /\b(?:quotes|quotations|sayings)\b/i,
    body: /^\s*(?:>\s*)?["“].{8,}["”]\s*(?:—|–|--|-)\s*\p{Lu}/u,
    others: true
  },
  workout: {
    label: "a workout plan",
    title: /\b(?:workout|training plan|training|programme|program|routine|gym plan|lifting|running plan|couch to 5k|c25k|marathon plan)\b/i,
    body: /\b(?:\d+\s*x\s*\d+|sets?|reps?|squats?|deadlifts?|bench|rdl|lunges?|push-?ups?|warm-?up|cool-?down|tempo|intervals|rest\s+\d+)\b/i,
    steps: true,
    dated: true
  },
  technical: {
    label: "notes on code or test cases",
    title: /\b(?:tests?|test cases?|spec|specs|api|code|coding|programming|dev|bug|bugs|algorithm|algorithms|leetcode|unit tests?|qa|examples?|snippets?|regex|sql|cs|parser)\b/i,
    body: /(?:^\W*given\b|^\W*(?:and\s+)?then\b|\b(?:expected|expect|expects|input|output|returns?|asserts?)\s*[:=]|\btest\s*case|\be\.g\.|\bexample\b|`[^`]+`|\b[a-z]+_[a-z0-9_]+\b|\w\(\)|->|=>|\b(?:function|variable|endpoint|null|undefined)\b)/i
  },
  recipe: {
    label: "a recipe",
    title: /\b(?:recipes?|cooking|baking|cook|bake|dinner ideas|meal prep)\b/i,
    body: /\b(?:\d+\s*(?:g|kg|ml|l|tbsp|tsp|cups?|oz|lb|grams?)\b|tbsp|tsp|preheat|oven|simmer|stir|whisk|knead|chop|dice|saute|sauté|bake|boil|season|serves|ingredients|method|until golden|to taste)\b/i,
    steps: true
  }
} satisfies Record<string, Kind>;

export type NoteKind = keyof typeof KINDS;
const RULES: Record<NoteKind, Kind> = KINDS;
const KIND_NAMES = Object.keys(KINDS) as NoteKind[];
const kindOf = (k: NoteKind | null): Kind | null => (k ? RULES[k] : null);

export interface NoteContext {
  kind: NoteKind | null;
  // How likely a task or event in the note is the writer's, from 0 to 1.
  score: number;
  // Lines whose score differs from the note's, by lineKey.
  lines: Map<string, number>;
}

const QUIET = 0.2;
// A line a person asked to see suggestions in anyway, or a dated line in a
// plan of another kind: shown, never applied without asking.
export const OVERRIDDEN = 0.9;
// Evidence a note or section needs to count as one of the kinds.
const ENOUGH = 3;

// Lines that keep the writer's own plans in any note.
const FIRST_PERSON = /\b(?:i|im|i'm|ill|i'll|ive|i've|my|me|we|our|us|lets|let's)\b/i;
const TODO_LINE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[ \]\s|TODO\b|todo\b)/;
const OWN_INTENT = /^(?:need(?:s)?\s+(?:to|2)|gotta|have\s+(?:to|2)|dont\s+forget|don't\s+forget|remember\s+to|pls|please|must)\b/i;
// A heading or lead-in that is a list of the writer's to-dos: the words
// alone, not "Test cases for reminder parser".
const TODO_HEADING = /^(?:my\s+)?(?:to ?dos?|tasks?|next steps|action items|actions|ais|reminders?|for me|errands|admin|me|this week|today|tomorrow|next week)\s*:?$/i;
// Sections of meeting notes that record, not plan.
const RECORD_HEADING = /^(?:agenda|decisions?|decided|notes|discussion|background|context|summary|recap|done|completed|finished|ideas|questions|open questions|parking lot|fyi)\s*:?$/i;
// Meetings are about the owner's work even where others act.
const MEETING = /\b(?:meeting|mtg|1:1|one on one|standup|stand-up|agenda|attendees|retro)\b/i;
// Lines that are not plans in any note: questions, musings, cancellations.
const NOT_A_PLAN = /(?:\?\s*$|^(?:why|how come|what if|wonder(?:ing)?|maybe|someday|not sure|cant believe|can't believe)\b|\b(?:is off|cancell?ed|called off|postponed|no longer|fell through|flaked)\b|^@\w+|\b(?:can|could|would) (?:u|you)\b)/i;
// Someone else away: "Gary out thu + fri", "she's going on leave dec 14".
const AWAY = /^\W*(?:he|she|they|He|She|They|[A-Z][a-z]+)(?:'s|’s| is| are| will be)?\s+(?:going\s+)?(?:out|away|ooo|OOO|off|on leave|on holiday|on vacation)\b/;
// Capitalised words that start a sentence without naming anyone.
const STARTERS = new Set(["the", "a", "an", "this", "that", "these", "those", "it", "its", "there", "here", "if", "when", "then", "and", "but", "so", "or", "on", "in", "at", "by", "for", "to", "from", "with", "after", "before", "next", "every", "each", "all", "some", "no", "not", "what", "why", "how", "who", "where", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "today", "tomorrow", "tonight", "given", "expected", "input", "output"]);
const PRONOUNS = new Set(["he", "she", "they", "his", "her", "their"]);
const NARRATIVE_VERB = /^(?:must|will|would|can|could|should|is|was|were|has|had|does|did|says|said|tells|told|decides|decided|wants|wanted|goes|went|throws|threw|meets|met|realises|realizes|realised|realized|asks|asked|kills|killed|dies|died|loves|loved|returns|returned|leaves|left|finds|found|becomes|became|gives|gave|takes|took|tries|tried|sees|saw|marries|married|discovers|discovered|reveals|revealed|refuses|refused|believes|thinks|feels|knows|invites|hosts|lives|lies|lied)$/;

// A line as both the source text and the rich editor show it: without list,
// task, heading and quote markers, emphasis or the backslash of a line break,
// in lower case.
export function lineKey(text: string) {
  return text
    .replace(/\\$/, "")
    .replace(/^\s*(?:>\s*)*/, "")
    .replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+)/, "")
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// The score for the line at `at` in the text of a block, which in the rich
// editor can have several lines.
export function contextAt(context: NoteContext, text: string, at = 0) {
  return context.lines.get(lineKey(lineAt(text, at))) ?? context.score;
}

interface Line { text: string; quote: boolean; heading: boolean }
type Evidence = Record<NoteKind, number> & { own: number };

function evidence(lines: Line[], people: Set<string>): Evidence {
  const found = { own: 0 } as Evidence;
  for (const k of KIND_NAMES) found[k] = 0;
  for (const line of lines) {
    const plain = lineKey(line.text);
    if (!plain) continue;
    if (line.quote) found.study += 1;
    if (/["“][^"”]{3,}["”]\s*,?\s*(?:said|says|asks|asked|replies|replied|cries|cried)\b/i.test(line.text)) found.study += 1;
    for (const k of KIND_NAMES) if (RULES[k].body?.test(line.text)) found[k] += 1;
    // camelCase names, but not "iPhone".
    if (!KINDS.technical.body.test(line.text) && /\b[a-z]{2,}[A-Z][a-z]+/.test(line.text)) found.technical += 1;
    if (narrative(line.text, people)) { found.study += 0.5; found.fiction += 0.5; }
    if (MEETING.test(plain) || TODO_LINE.test(line.text) || FIRST_PERSON.test(plain)) found.own += 1;
  }
  return found;
}

// "Nick must decide…", "Gatsby throws a party…": someone outside People does
// something.
function narrative(text: string, people: Set<string>) {
  const words = text.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?/, "").match(/[\p{L}'’]+/gu) ?? [];
  const [subject, verb] = words;
  if (!subject || !verb) return false;
  const lower = subject.toLowerCase();
  if (PRONOUNS.has(lower)) return NARRATIVE_VERB.test(verb.toLowerCase());
  if (!/^\p{Lu}\p{Ll}+$/u.test(subject) || STARTERS.has(lower) || ERRAND.has(lower) || people.has(lower)) return false;
  return NARRATIVE_VERB.test(verb.toLowerCase());
}

function strongest(found: Evidence, at: number): NoteKind | null {
  let best: NoteKind | null = null;
  for (const k of KIND_NAMES) if (found[k] >= at && (!best || found[k] > found[best])) best = k;
  return best;
}

// Whether a line is in the writer's own voice: a to-do, first person, or an
// errand or intent, unless the kind says otherwise.
function ownLine(text: string, kind: Kind | null) {
  // A character's words in quotation marks are not the writer's.
  const plain = lineKey(text).replace(/["“][^"”]*["”]/g, " ").trim();
  if (TODO_LINE.test(text)) return true;
  if (kind?.others) return false;
  if (FIRST_PERSON.test(plain)) return true;
  if (kind?.steps || (kind && /^\s*\d+[.)]\s/.test(text))) return false;
  const first = plain.match(/^[a-z/]+/)?.[0] ?? "";
  return ERRAND.has(first) || OWN_INTENT.test(plain);
}

// A day still to come, written as a date or weekday.
function upcoming(text: string, today: string) {
  return datePhrases(text, today).some((p) => !!p.date && p.date >= today);
}

export function noteContext(input: { title: string; body: string; people?: string[]; today?: string }): NoteContext {
  const fields = fieldsWithoutLinks(input.body);
  const people = new Set((input.people ?? []).flatMap((n) => n.toLowerCase().split(/\s+/)));
  const lines: Line[] = [];
  const sections: { heading: string | null; lines: Line[] }[] = [{ heading: null, lines: [] }];
  let fences = 0;
  let fence: string | null = null;
  let front = /^---\r?\n/.test(input.body);
  const read = journalReader();
  input.body.split("\n").forEach((text, i) => {
    if (front) {
      if (i > 0 && /^(?:---|\.\.\.)\s*$/.test(text)) front = false;
      return;
    }
    const open = text.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) fence = null;
      return;
    }
    if (open) { fence = open[1]; fences++; return; }
    // Without a journal entry's stamp, as in the editor's blocks.
    const { stamp, entry } = read(text);
    const heading = !entry && /^ {0,3}#{1,6}\s/.test(text);
    const line = { text: text.slice(stamp), quote: /^\s*>/.test(text), heading };
    if (heading) sections.push({ heading: lineKey(text), lines: [] });
    sections.at(-1)!.lines.push(line);
    lines.push(line);
  });

  const named = [input.title, fields.category ?? "", ...fields.tags].join(" · ");
  const titled = KIND_NAMES.filter((k) => KINDS[k].title.test(named));
  const found = evidence(lines, people);
  for (const k of titled) found[k] += ENOUGH;
  found.technical += Math.min(fences, 2) * 2;
  // Meeting notes and lists of the writer's own plans outweigh a few words.
  const kind = found.own >= 3 && !titled.length ? null : strongest(found, ENOUGH);
  const score = kind ? RULES[kind].score ?? QUIET : 1;
  const today = input.today;

  const scores = new Map<string, number>();
  const set = (text: string, value: number) => {
    const key = lineKey(text);
    if (!key) return;
    // A line written twice keeps the higher score.
    scores.set(key, Math.max(scores.get(key) ?? 0, value));
  };
  for (const section of sections) {
    const own = section.heading != null && TODO_HEADING.test(section.heading);
    const record = section.heading != null && RECORD_HEADING.test(section.heading);
    const local = own ? null : kind ?? strongest(evidence(section.lines, people), ENOUGH);
    // A record section's imperatives are what was decided, not errands.
    const rule = record ? { label: "", title: /$^/, steps: true } : kindOf(local);
    const base = own ? 1 : record ? QUIET : rule ? rule.score ?? QUIET : score;
    // Lines under a to-do lead-in, until a blank line or heading.
    let lead = false;
    for (const line of section.lines) {
      const plain = lineKey(line.text);
      if (!plain || line.heading) { lead = false; set(line.text, base); continue; }
      let value = base;
      const away = AWAY.test(line.text.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?/, "")) && !ERRAND.has(plain.split(" ")[0]);
      if (line.quote || away || NOT_A_PLAN.test(plain)) value = 0;
      else if (lead || ownLine(line.text, rule)) value = 1;
      // Where "I" is someone else, their plans are not suggested at all;
      // what they ask of the writer is.
      else if (rule?.others && FIRST_PERSON.test(plain) && !/^(?:please|pls)\b/.test(plain)) value = Math.min(value, QUIET);
      else if (rule?.dated && today && !narrative(line.text, people) && upcoming(line.text, today)) value = Math.max(value, OVERRIDDEN);
      set(line.text, value);
      if (/:\s*$/.test(plain) && (TODO_HEADING.test(plain) || FIRST_PERSON.test(plain) || OWN_INTENT.test(plain))) lead = true;
    }
  }
  for (const [key, value] of scores) if (value === score) scores.delete(key);
  return { kind, score, lines: scores };
}

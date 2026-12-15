// What onboarding suggests from the answers: the hours to start the workday
// with and the first projects. The server keeps the answers and makes the
// sample content.

import type { Onboarding, OnboardingAnswers } from "./types";

// The steps the server records as reached (`STEPS` in
// crates/aquamarine-server/src/routes/onboarding.rs).
export type SetupStep = "workday" | "model" | "about" | "look" | "first";

export interface SetupState extends Omit<Onboarding, "step"> {
  step: SetupStep;
  member: MemberSetup;
}

// `step` saves that step's answers; `at` records the step now shown.
export interface SetupUpdate {
  preferences?: Record<string, unknown>;
  projects?: string[];
  starter?: boolean;
  skip?: boolean;
  tasks?: DraftTask[];
  at?: SetupStep;
  answers?: OnboardingAnswers;
  // A key left out keeps the saved value; `facts` replaces the whole list.
  member?: Partial<Omit<MemberSetup, "answers" | "follow_ups" | "done">> & {
    answers?: Partial<MemberAnswers>;
    follow_ups?: Partial<Record<Question, FollowUp | null>>;
  };
}

export const QUESTIONS = [
  { id: "working_on", text: "What are you working on right now?" },
  { id: "days", text: "What does a usual day hold?" },
  { id: "dropping", text: "What do you keep losing track of?" },
  { id: "people", text: "Who do you deal with most?" }
] as const;

export type Question = (typeof QUESTIONS)[number]["id"];
export type MemberAnswers = Record<Question, string | null>;

export interface FollowUp {
  question: string;
  answer: string | null;
}

export interface Fact {
  question: Question;
  text: string;
  kind: "note" | "project" | "weekly" | "person";
  value?: { name?: string; ends?: string; label?: string; days?: string[]; start?: string; end?: string; role?: string };
}

export interface MemberSetup {
  at: number;
  answers: MemberAnswers;
  follow_ups: Partial<Record<Question, FollowUp>>;
  facts: Fact[];
  // Left out until the model drafts first tasks.
  drafts?: DraftTask[];
  added?: number[];
  // Left out while the projects follow the answers.
  projects?: string[];
  done: boolean;
}

export interface DraftTask {
  title: string;
  minutes: number;
  project: string | null;
}

export const ANSWER_MAX = 2000;
export const FACTS_MAX = 40;

// A model asked about one answer still sees the others, so it may restate
// a project or fact already noted under another question, or say one
// thing twice in a reply. Facts count as the same when they are of the
// same kind and: projects and people have the same name; weekly things
// have the same label and days; notes share most of their words and all
// of their numbers, weekdays, months and capitalised names.

const STOPWORDS = new Set("a an and are as at be by for from has have he her his i in is it its me my of on or our she so that the their them they this to was we were will with you your".split(" "));
const KEY_WORDS = new Set(("monday tuesday wednesday thursday friday saturday sunday january february march april may june july " +
  "august september october november december").split(" "));
const SAME_WORDS = 0.75;

export function normalise(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const stem = (word: string) => {
  const root = word.replace(/(ing|ed|es|s|e)$/, "");
  return root.length >= 3 ? root : word;
};

// The words that carry a note's meaning, and those of them that must match:
// numbers, weekdays, months and names capitalised mid-sentence.
function words(text: string) {
  const raw = text.normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const all = new Set<string>();
  const keys = new Set<string>();
  raw.forEach((word, i) => {
    const lower = word.toLowerCase();
    if (STOPWORDS.has(lower)) return;
    all.add(stem(lower));
    const day = lower.replace(/s$/, "");
    if (/^\p{N}+$/u.test(word) || KEY_WORDS.has(day) || (i > 0 && /^\p{Lu}/u.test(word))) keys.add(KEY_WORDS.has(day) ? day : lower);
  });
  return { all, keys };
}

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((w) => b.has(w));

function sameNote(a: string, b: string): boolean {
  if (normalise(a) === normalise(b)) return true;
  const x = words(a), y = words(b);
  if (!x.all.size || !y.all.size || !sameSet(x.keys, y.keys)) return false;
  const shared = [...x.all].filter((w) => y.all.has(w)).length;
  return shared / (x.all.size + y.all.size - shared) >= SAME_WORDS;
}

function sameFact(a: Fact, b: Fact): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "project":
    case "person":
      return !!a.value?.name && !!b.value?.name && normalise(a.value.name) === normalise(b.value.name);
    case "weekly":
      return normalise(a.value?.label || a.text) === normalise(b.value?.label || b.text) && sameSet(new Set(a.value?.days ?? []), new Set(b.value?.days ?? []));
    default:
      return sameNote(a.text, b.text);
  }
}

// The facts with each repeat dropped; a repeat's fields fill the ones the
// first lacks, so an end month or role said only the second time is kept.
export function uniqueFacts(facts: Fact[]): Fact[] {
  const out: Fact[] = [];
  for (const fact of facts) {
    const i = out.findIndex((f) => sameFact(f, fact));
    if (i < 0) out.push(fact);
    else if (fact.value) {
      const value: Record<string, unknown> = { ...out[i].value };
      for (const [k, v] of Object.entries(fact.value)) {
        const empty = !value[k] || (Array.isArray(value[k]) && !(value[k] as unknown[]).length);
        if (empty && v) value[k] = v;
      }
      out[i] = { ...out[i], value };
    }
  }
  return out;
}

// A reply's facts for `question` take the place of those it had before.
export function mergeFacts(facts: Fact[], question: Question, fresh: Fact[]): Fact[] {
  return uniqueFacts([...facts.filter((f) => f.question !== question), ...fresh]).slice(0, FACTS_MAX);
}

// Without a model: each line of the first answer is a project. A one-line
// answer is a sentence, split at commas, semicolons and " and "; lines
// written separately may hold commas of their own ("Thesis, due May").
export function answerProjects(text: string | null): string[] {
  const lines = (text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const parts = lines.length === 1 ? lines[0].split(/\s*[,;]\s*(?:and\s+)?|\s+and\s+/i) : lines;
  const names = parts.map((p) => p.trim().replace(/\.+$/, "")).filter(Boolean).map((p) => p[0].toUpperCase() + p.slice(1));
  return [...new Set(names)];
}

// Without a model: the comma-separated names in the last answer are people.
export function answerNames(text: string | null): string[] {
  return [...new Set((text || "").split(",").map((n) => n.trim()).filter(Boolean))];
}

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday"];
const EVERY_DAY = [...WEEKDAYS, "saturday", "sunday"];

export const USES = [
  { id: "work", label: "Work", projects: ["Work"] },
  { id: "study", label: "Study", projects: ["Study"] },
  { id: "personal", label: "Personal life", projects: ["Home", "Health"] },
  { id: "writing", label: "Writing and notes", projects: ["Writing"] }
] as const;

export type Use = (typeof USES)[number]["id"];

export const HOURS = [
  { id: "weekdays", label: "Weekdays", work_start: "09:00", work_end: "17:00", work_days: WEEKDAYS },
  { id: "early", label: "Early weekdays", work_start: "07:00", work_end: "15:00", work_days: WEEKDAYS },
  { id: "evenings", label: "Evenings", work_start: "18:00", work_end: "22:00", work_days: EVERY_DAY },
  { id: "every_day", label: "Every day", work_start: "09:00", work_end: "17:00", work_days: EVERY_DAY }
] as const;

export type Hours = (typeof HOURS)[number]["id"];

export function suggestedProjects(uses: Use[]): string[] {
  return [...new Set(USES.filter((u) => uses.includes(u.id)).flatMap((u) => u.projects))].slice(0, 5);
}

export function hoursPreset(id: Hours | null) {
  return HOURS.find((h) => h.id === id) || null;
}

// "09:00" in the workspace's clock.
export function clock(time: unknown, format: unknown): string {
  const [h, m] = String(time || "").split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  const mm = String(m).padStart(2, "0");
  return format === "12h" ? `${h % 12 || 12}:${mm} ${h < 12 ? "am" : "pm"}` : `${String(h).padStart(2, "0")}:${mm}`;
}

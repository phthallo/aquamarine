// What onboarding suggests from the first step's answers: the hours to start
// the workday with, the first projects and the sample content the preview
// shows. The server keeps the answers and makes the sample content.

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
  done: boolean;
}

export interface DraftTask {
  title: string;
  minutes: number;
  project: string | null;
}

export const ANSWER_MAX = 2000;
export const FACTS_MAX = 40;

// Without a model: each line of the first answer is a project.
export function answerLines(text: string | null): string[] {
  return [...new Set((text || "").split("\n").map((l) => l.trim()).filter(Boolean))];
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

// The pages, tasks and routine the server makes for these uses
// (`starter_content` in crates/aquamarine-server/src/routes/onboarding.rs):
// "Start here" always, and with no use chosen the full set.
export function starterContent(uses: Use[]): {
  notes: string[];
  tasks: { title: string; minutes: number }[];
  routines: { name: string; icon: string; seconds: number }[];
} {
  const any = !uses.length;
  const has = (id: Use) => uses.includes(id);
  const notes = ["Start here"];
  if (any || has("work")) notes.push("Weekly review");
  if (has("writing")) notes.push("Drafts");
  const tasks: { title: string; minutes: number }[] = [];
  if (any || has("work")) tasks.push({ title: "Plan tomorrow", minutes: 10 });
  if (any) tasks.push({ title: "Try a focus session", minutes: 25 });
  if (has("study")) tasks.push({ title: "Plan a study session", minutes: 25 });
  // Water, shower, breakfast and planning the day.
  const routines = any || has("personal") ? [{ name: "Morning", icon: "☀️", seconds: 1860 }] : [];
  return { notes, tasks, routines };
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

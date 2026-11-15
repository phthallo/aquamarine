// What onboarding suggests from the first step's answers: the hours to start
// the workday step with, the first projects, the Today cards and the sample
// content. The server keeps the answers and makes the sample content.

import { defaultDashboard, TODAY_CARDS, type Dashboard } from "./today_dashboard";

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday"];
const EVERY_DAY = [...WEEKDAYS, "saturday", "sunday"];

export const USES = [
  { id: "work", label: "Work", projects: ["Work"], cards: ["schedule", "overdue", "week"] },
  { id: "study", label: "Study", projects: ["Study"], cards: ["due", "overdue", "week"] },
  { id: "personal", label: "Personal life", projects: ["Home", "Health"], cards: ["routines"] },
  { id: "writing", label: "Writing and notes", projects: ["Writing"], cards: ["recent"] }
] as const;

export type Use = (typeof USES)[number]["id"];

export const HOURS = [
  { id: "weekdays", label: "Weekdays", work_start: "09:00", work_end: "17:00", work_days: WEEKDAYS },
  { id: "early", label: "Early weekdays", work_start: "07:00", work_end: "15:00", work_days: WEEKDAYS },
  { id: "evenings", label: "Evenings", work_start: "18:00", work_end: "22:00", work_days: EVERY_DAY },
  { id: "every_day", label: "Every day", work_start: "09:00", work_end: "17:00", work_days: EVERY_DAY }
] as const;

export type Hours = (typeof HOURS)[number]["id"];

// The cards onboarding offers, in the order they go on Today.
export const CARD_CHOICES: { kind: string; name: string; wide?: boolean }[] = [
  { kind: "summary", name: "Task summary", wide: true },
  { kind: "next", name: "Next up", wide: true },
  ...TODAY_CARDS.filter((c) => !["summary", "next", "week"].includes(c.kind)).map((c) => ({ kind: c.kind as string, name: c.name as string })),
  { kind: "recent", name: "Recent pages" },
  { kind: "projects", name: "Projects" },
  { kind: "week", name: "This week", wide: true }
];

const BASE_CARDS = ["summary", "next", "schedule", "due"];

export function suggestedProjects(uses: Use[]): string[] {
  return [...new Set(USES.filter((u) => uses.includes(u.id)).flatMap((u) => u.projects))].slice(0, 5);
}

// With no answer, Today keeps its usual cards. The Projects card comes with
// projects to show.
export function suggestedCards(uses: Use[], withProjects = false): string[] {
  const kinds = uses.length
    ? [...BASE_CARDS, ...USES.filter((u) => uses.includes(u.id)).flatMap((u) => u.cards)]
    : defaultDashboard().cards.map((c) => c.kind);
  const wanted = new Set(withProjects ? [...kinds, "projects"] : kinds);
  return CARD_CHOICES.filter((c) => wanted.has(c.kind)).map((c) => c.kind);
}

// The sample content the server makes for these uses (`starter_for` in
// crates/aquamarine-server/src/routes/onboarding.rs), as a phrase: "Start
// here" always, and with no use chosen the full set.
export function starterContent(uses: Use[]): string {
  const any = !uses.length;
  const has = (id: Use) => uses.includes(id);
  const pages = 1 + Number(any || has("work")) + Number(has("writing"));
  const tasks = Number(any || has("work")) + Number(any) + Number(has("study"));
  const parts = [pages === 1 ? "a sample page" : `${pages} sample pages`];
  if (tasks) parts.push(tasks === 1 ? "a task" : `${tasks} tasks`);
  if (any || has("personal")) parts.push("a morning routine");
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// The dashboard for the chosen cards, or null when it is the default one, so
// the workspace keeps following the default.
export function dashboardFor(kinds: string[]): Dashboard | null {
  const cards = CARD_CHOICES.filter((c) => kinds.includes(c.kind)).map((c) => ({ kind: c.kind, wide: !!c.wide }));
  const plain = defaultDashboard().cards.map((c) => ({ kind: c.kind, wide: !!c.wide }));
  return JSON.stringify(cards) === JSON.stringify(plain) ? null : { cards };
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

const SHORT_DAYS: Record<string, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };

export function daysText(days: unknown): string {
  const list = Array.isArray(days) ? EVERY_DAY.filter((d) => days.includes(d)) : [];
  if (list.length === 7) return "Every day";
  if (list.join() === WEEKDAYS.join()) return "Mon–Fri";
  return list.length ? list.map((d) => SHORT_DAYS[d]).join(", ") : "No days";
}

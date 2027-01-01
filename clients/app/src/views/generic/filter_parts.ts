import type { ViewField } from "./types";

// The parts of a filter: what the bars of Lists and saved views offer, and
// the words of each choice as a chip. A chip's words are also how a filter is
// written down, so each choice has words of its own.

// A choice's value, its name in a bar, and its words as a chip when they
// aren't that name.
export type FilterChoice = readonly [value: string, name: string, chip?: string];
export interface FilterPart {
  key: string;
  label: string;
  // The first is the one that keeps every item, except in "status".
  choices: readonly FilterChoice[];
  // The value that has no chip, where it isn't "" or, for "status", "all".
  off?: string;
  // A field of a record, which has nothing of a task's part with the same key.
  plain?: boolean;
  // The chip of a value it doesn't offer, where the value is an id.
  gone?: string;
}
type Values = Record<string, string>;

const STATUSES: FilterChoice[] = [["open", "Not done"], ["all", "All", "Any status"], ["inbox", "Unscheduled"], ["planned", "Planned"], ["done", "Done"]];
const PRIORITIES: FilterChoice[] = [["", "Any priority"], ["1", "Low and up"], ["2", "Medium and up"], ["3", "High"]];
const MADE_BY: FilterChoice[] = [["", "Made by anyone"], ["agents", "Made by agents"]];
const WHEN: FilterChoice[] = [["", "Any day"], ["overdue", "Overdue"], ["today", "Today"], ["tomorrow", "Tomorrow"], ["this_week", "This week"], ["next_week", "Next week"], ["this_month", "This month"], ["next_month", "Next month"]];
const BY: FilterChoice[] = [["", "Planned or due"], ["due", "Due date"]];

const tagPart = (tags: string[]): FilterPart => ({ key: "tag", label: "Tag", choices: [["", "Any tag"], ...tags.map((t): FilterChoice => [t, `#${t}`, `Tag: ${t}`])] });

// The parts of a task filter with choices; its text and its dates are fields.
export const taskParts = (of: { projects?: { id: string; name: string }[] | undefined; tags?: string[] | undefined }) => [
  { key: "status", label: "Status", choices: STATUSES },
  tagPart(of.tags ?? []),
  { key: "project_id", label: "Project", choices: [["", "Any project"], ...(of.projects ?? []).map((p): FilterChoice => [p.id, p.name, `Project: ${p.name}`])] },
  { key: "priority", label: "Priority", choices: PRIORITIES },
  { key: "made_by", label: "Made by", choices: MADE_BY },
  { key: "when", label: "Day", choices: WHEN },
  { key: "by", label: "Which day", choices: BY }
] satisfies FilterPart[];

export const TASK_CHOICES = Object.fromEntries(taskParts({}).map((p) => [p.key, p.choices.map(([value]) => value)])) as Record<string, string[]>;

// The parts of a filter of notes, events or records: the tag, and each field
// with choices of its own.
export const pickParts = (fields: ViewField[], tags: string[]): FilterPart[] => [
  tagPart(tags),
  ...fields.filter((f) => f.type === "boolean" || ((f.type === "choice" || f.type === "choices") && f.options?.length)).map((f): FilterPart => ({
    key: f.id,
    label: f.label,
    choices: [["", `Any ${f.label.toLowerCase()}`], ...(f.type === "boolean"
      ? [["true", `${f.label}: yes`], ["false", `${f.label}: no`]] as FilterChoice[]
      : f.options!.map((o): FilterChoice => [o.value, o.label, `${f.label}: ${o.label}`]))]
  }))
];

// The words of a task filter's days, "" for none: "Due this week", "Due by
// 2027-01-09". Without "Due" they are the task's day.
const DAY = /^(Due )?(?:(\d{4}-\d\d-\d\d) to (\d{4}-\d\d-\d\d)|by (\d{4}-\d\d-\d\d)|from (\d{4}-\d\d-\d\d))$/i;
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export function dayWords({ when, from, to, by }: Values) {
  const due = by === "due";
  if (when === "overdue") return due ? "Overdue by due date" : "Overdue";
  const days = when ? WHEN.find(([value]) => value === when)?.[1].toLowerCase() ?? when : from && to ? `${from} to ${to}` : to ? `by ${to}` : from ? `from ${from}` : "";
  return days && upper(due ? `due ${days}` : days);
}
function readDays(words: string): Values | null {
  for (const by of ["", "due"]) for (const [when] of WHEN) if (when && dayWords({ when, by }) === words) return { when, from: "", to: "", by };
  const [, due, first, last, to, from] = DAY.exec(words) ?? [];
  return first || to || from ? { when: "", from: first ?? from ?? "", to: last ?? to ?? "", by: due ? "due" : "" } : null;
}

// One chip for each part of `filter` that narrows it. `without`: the values
// that take the chip away. `known` is false for a value the part doesn't
// offer, such as a deleted project.
export interface FilterChip { key: string; words: string; known: boolean; without: Values }
export function filterChips(parts: readonly FilterPart[], filter: Values): FilterChip[] {
  const chips = parts.flatMap((part): FilterChip[] => {
    const value = filter[part.key];
    const key = part.plain ? "" : part.key;
    const off = part.off ?? (key === "status" ? "all" : "");
    if (key === "by" || (key !== "when" && (!value || value === off))) return [];
    if (key === "when") {
      const words = dayWords(filter);
      return words ? [{ key: "when", words, known: !value || part.choices.some(([v]) => v === value), without: { when: "", from: "", to: "", by: "" } }] : [];
    }
    const choice = part.choices.find(([v]) => v === value);
    return [{ key: part.key, words: choice ? choice[2] ?? choice[1] : part.gone ?? `${part.label}: ${value}`, known: !!choice, without: { [part.key]: off } }];
  });
  return filter.text ? [...chips, { key: "text", words: `Contains: ${filter.text}`, known: true, without: { text: "" } }] : chips;
}

// The values a chip's words stand for; null when no choice has them, or two
// do, such as two projects of one name.
export function readChip(parts: readonly FilterPart[], words: string): Values | null {
  const found: Values[] = [];
  for (const part of parts) {
    if (part.key === "by") continue;
    if (part.key === "when") {
      const days = readDays(words);
      if (days) found.push(days);
      const text = /^Contains: (.+)$/.exec(words)?.[1];
      if (text) found.push({ text });
    } else for (const [value, name, chip] of part.choices) if (value && (chip ?? name) === words) found.push({ [part.key]: value });
  }
  return found.length === 1 ? found[0] : null;
}

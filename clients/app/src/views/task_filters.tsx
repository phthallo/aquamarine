import { batch, createSignal, For, Show } from "solid-js";
import type { Task, Project } from "../types";
import type { Store } from "../store";
import { taskDay } from "./task_day";
import { isSnoozed } from "./task_meta";
import { isClosed } from "../task_status";
import { addDays, weekStart } from "../calendar";
import { isoDate } from "../format";
import { dayOf } from "../zone";
import { Button } from "~/ui/button";

// A filter is a plain object, so the global one can be saved as a
// workspace preference and a local one can live in the pane or tab it was
// set on.

export interface TaskFilter {
  status: string;
  tag: string;
  project_id: string;
  // Days that move with the calendar, one of WHEN; blank for from and to.
  when: string;
  from: string;
  to: string;
  // "due": the days are of the due date; blank for the task's day.
  by: string;
  priority: string;
  text: string;
  // "agents": only tasks an agent's token made.
  made_by: string;
}

export const EMPTY_FILTER: Readonly<TaskFilter> = Object.freeze({ status: "open", tag: "", project_id: "", when: "", from: "", to: "", by: "", priority: "", text: "", made_by: "" });

const KEYS = Object.keys(EMPTY_FILTER) as (keyof TaskFilter)[];
const DAY_KEYS: (keyof TaskFilter)[] = ["when", "from", "to", "by"];
const STATUSES: [string, string][] = [["open", "Open"], ["all", "All"], ["inbox", "Unscheduled"], ["planned", "Planned"], ["done", "Done"]];
const PRIORITIES: [string, string][] = [["", "Any priority"], ["1", "Low and up"], ["2", "Medium and up"], ["3", "High"]];
const MADE_BY: [string, string][] = [["", "Made by anyone"], ["agents", "Made by agents"]];
const WHEN: [string, string][] = [["", "Any day"], ["overdue", "Overdue"], ["today", "Today"], ["tomorrow", "Tomorrow"], ["this_week", "This week"], ["next_week", "Next week"], ["this_month", "This month"], ["next_month", "Next month"]];
const BY: [string, string][] = [["", "Planned or due"], ["due", "Due date"]];

export function normalizeFilter(filter: unknown): TaskFilter {
  const out: TaskFilter = { ...EMPTY_FILTER };
  const given = (filter && typeof filter === "object" ? filter : {}) as Record<string, unknown>;
  for (const key of KEYS) if (given[key] != null) out[key] = String(given[key]);
  if (!STATUSES.some(([id]) => id === out.status)) out.status = "open";
  if (!WHEN.some(([id]) => id === out.when)) out.when = "";
  if (out.when) out.from = out.to = "";
  if (out.by !== "due") out.by = "";
  return out;
}

// `next`, an edit of `filter` as read here, with what this version can't read
// of `filter`, so a value a newer app saved is there again in that app. An
// unread day goes once the days are changed here.
export function withUnread(filter: unknown, next: TaskFilter): TaskFilter {
  const given = (filter && typeof filter === "object" ? filter : {}) as Record<string, unknown>;
  const read = normalizeFilter(filter);
  const days = DAY_KEYS.some((key) => next[key] !== read[key]);
  const unread = Object.entries(given).filter(([name, value]) => {
    if (!Object.hasOwn(read, name)) return !Object.hasOwn(next, name);
    const key = name as keyof TaskFilter;
    if (value == null || String(value) === read[key] || next[key] !== read[key]) return false;
    return !DAY_KEYS.includes(key) || !(days || read.when);
  });
  return { ...next, ...Object.fromEntries(unread) };
}

// The text typed in the bar of the main Lists tab, kept for this visit to the
// workspace and never saved. A store's `generation` changes with the
// workspace and at sign-out.
const TYPED = new WeakMap<Store, { generation: number; text: string }>();
export function typedText(store: Store) {
  const typed = TYPED.get(store);
  return typed?.generation === store.generation ? typed.text : "";
}
export function keepTypedText(store: Store, text: string) {
  TYPED.set(store, { generation: store.generation, text });
}

// The days count as one part.
export function filterCount(filter: unknown) {
  const f = normalizeFilter(filter);
  return KEYS.filter((key) => !DAY_KEYS.includes(key) && f[key] !== EMPTY_FILTER[key]).length + (f.when || f.from || f.to ? 1 : 0);
}

export function filterActive(filter: unknown) {
  return filterCount(filter) > 0;
}

// When a filter is read: `now` in ms, the workspace's zone and the member's
// week start.
export interface FilterClock { now?: number; tz?: string | undefined; weekStart?: string }
export const filterClock = (store: Store, now = Date.now()): FilterClock => ({ now, tz: store.timezone, weekStart: store.pref("week_start") });

// The first and last day of `when` on the day `today`, as core views.rs.
function dayRange(when: string, today: string, startsOn?: string): [from: string, to: string] {
  const [y, m] = today.split("-").map(Number);
  const month = (ahead: number): [string, string] => [isoDate(new Date(y, m - 1 + ahead, 1)), isoDate(new Date(y, m + ahead, 0))];
  const week = (ahead: number): [string, string] => { const first = addDays(weekStart(today, startsOn === "sunday"), ahead); return [first, addDays(first, 6)]; };
  switch (when) {
    case "overdue": return ["", addDays(today, -1)];
    case "today": return [today, today];
    case "tomorrow": return [addDays(today, 1), addDays(today, 1)];
    case "this_week": return week(0);
    case "next_week": return week(7);
    case "this_month": return month(0);
    default: return month(1);
  }
}

export function filterTasks(tasks: Task[], filter: unknown, { now = Date.now(), tz, weekStart }: FilterClock = {}) {
  const f = normalizeFilter(filter);
  const [from, to] = f.when ? dayRange(f.when, dayOf(new Date(now), tz), weekStart) : [f.from, f.to];
  const text = f.text.trim().toLowerCase();
  const priority = Number(f.priority) || 0;
  return tasks.filter((t) => {
    // As core views.rs: won't-do tasks show with the done ones.
    if (f.status === "open" ? isClosed(t) : f.status === "done" ? !isClosed(t) : f.status !== "all" && t.status !== f.status) return false;
    // A snoozed task shows only under All until it wakes.
    if (f.status !== "all" && !isClosed(t) && isSnoozed(t, now)) return false;
    if (f.when === "overdue" && isClosed(t)) return false;
    if (f.tag && !(t.tags || []).includes(f.tag)) return false;
    if (f.project_id && t.project_id !== f.project_id) return false;
    if (priority && (t.priority || 0) < priority) return false;
    if (f.made_by === "agents" && !t.created_by) return false;
    if (from || to) {
      const day = f.by === "due" ? t.due_on : taskDay(t, tz);
      if (!day || (from && day < from) || (to && day > to)) return false;
    }
    if (text && !haystack(t).includes(text)) return false;
    return true;
  });
}

// Whose tasks lists show, a member preference kept per workspace apart from
// the filter, so Clear leaves it. Only a shared workspace has a choice, and
// there it starts at the member's own tasks and the unassigned ones.
export type TaskOwner = "mine" | "everyone";
export function taskOwner(store: Store): TaskOwner {
  return store.shared && store.pref("task_owner") !== "everyone" ? "mine" : "everyone";
}
// `owner`: a pane's own choice in place of the member preference.
export function ownedTasks<T extends Task>(store: Store, tasks: T[], owner?: TaskOwner): T[] {
  return store.shared && (owner ?? taskOwner(store)) === "mine" ? tasks.filter((t) => store.mine(t)) : tasks;
}

function haystack(t: Task) {
  return [t.title, t.notes, t.location, t.category, ...(t.tags || [])].filter(Boolean).join("\n").toLowerCase();
}

export function tagNames(tasks: Task[]) {
  const names = new Set<string>();
  for (const t of tasks) for (const name of t.tags || []) names.add(name);
  return [...names].sort();
}

// The bar of controls. `onChange` gets the whole filter after every edit,
// `field` the search field.
export function FilterBar(props: { filter: unknown; projects?: Project[]; tags?: string[]; onChange: (filter: TaskFilter) => void; lockedTag?: string | undefined; field?: (el: HTMLInputElement) => void }) {
  const f = () => normalizeFilter(props.filter);
  const change = (key: keyof TaskFilter) => (e: Event) => props.onChange({ ...f(), [key]: (e.currentTarget as HTMLInputElement | HTMLSelectElement).value });
  const select = (key: keyof TaskFilter, options: () => [string, string][], label: string) => (
    <select aria-label={label} value={f()[key]} onChange={change(key)}>
      <For each={options()}>{([value, name]) => <option value={value} selected={f()[key] === value}>{name}</option>}</For>
    </select>
  );
  // "Dates" chosen with both fields empty, which the filter doesn't hold.
  const [noDates, setNoDates] = createSignal(false);
  const day = () => f().when || (noDates() || f().from || f().to ? "dates" : "");
  const setDays = (patch: Partial<TaskFilter>, dates: boolean) => batch(() => {
    const next = { ...f(), ...patch };
    setNoDates(dates && !next.from && !next.to);
    if (DAY_KEYS.some((key) => next[key] !== f()[key])) props.onChange(next);
  });
  const pickDay = (id: string) => setDays({ when: id === "dates" ? "" : id, from: "", to: "", by: id && f().by }, id === "dates");
  // On a tag's page the tag is the page's, not a choice.
  const bare = () => ({ ...EMPTY_FILTER, tag: props.lockedTag ?? "" });
  const active = () => filterCount({ ...f(), ...(props.lockedTag != null && { tag: "" }) }) > 0;
  return (
    <div class={active() ? "vfilter active" : "vfilter"}>
      <input ref={(el) => props.field?.(el)} type="search" enterkeyhint="search" placeholder="Search" aria-label="Search tasks" value={f().text} onInput={change("text")} />
      {select("status", () => STATUSES, "Status")}
      {props.lockedTag == null && select("tag", () => [["", "Any tag"], ...(props.tags || []).map((t): [string, string] => [t, `#${t}`])], "Tag")}
      {select("project_id", () => [["", "Any project"], ...(props.projects || []).map((p): [string, string] => [p.id, p.name])], "Project")}
      {select("priority", () => PRIORITIES, "Priority")}
      {select("made_by", () => MADE_BY, "Made by")}
      <select aria-label="Day" value={day()} onChange={(e) => pickDay(e.currentTarget.value)}>
        <For each={[...WHEN, ["dates", "Dates"]]}>{([value, name]) => <option value={value} selected={day() === value}>{name}</option>}</For>
      </select>
      <Show when={day() === "dates"}>
        <input type="date" aria-label="From" value={f().from} onChange={(e) => setDays({ from: e.currentTarget.value }, true)} />
        <input type="date" aria-label="To" value={f().to} onChange={(e) => setDays({ to: e.currentTarget.value }, true)} />
      </Show>
      <Show when={day()}>{select("by", () => BY, "Which day")}</Show>
      <Show when={active()}>
        <Button size="sm" variant="ghost" onClick={() => { setNoDates(false); props.onChange(bare()); }}>Clear</Button>
      </Show>
    </div>
  );
}

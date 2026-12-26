import { For, Show } from "solid-js";
import type { Task, Project } from "../types";
import type { Store } from "../store";
import { taskDay } from "./task_day";
import { isClosed } from "../task_status";
import { Button } from "~/ui/button";

// A filter is a plain object, so the global one can be saved as a
// workspace preference and a local one can live in the pane or tab it was
// set on.

export interface TaskFilter {
  status: string;
  tag: string;
  project_id: string;
  from: string;
  to: string;
  priority: string;
  text: string;
  // "agents": only tasks an agent's token made.
  made_by: string;
}

export const EMPTY_FILTER: Readonly<TaskFilter> = Object.freeze({ status: "open", tag: "", project_id: "", from: "", to: "", priority: "", text: "", made_by: "" });

const KEYS = Object.keys(EMPTY_FILTER) as (keyof TaskFilter)[];
const STATUSES: [string, string][] = [["open", "Open"], ["all", "All"], ["inbox", "Unscheduled"], ["planned", "Planned"], ["done", "Done"]];
const PRIORITIES: [string, string][] = [["", "Any priority"], ["1", "Low and up"], ["2", "Medium and up"], ["3", "High"]];
const MADE_BY: [string, string][] = [["", "Made by anyone"], ["agents", "Made by agents"]];

export function normalizeFilter(filter: unknown): TaskFilter {
  const out: TaskFilter = { ...EMPTY_FILTER };
  const given = (filter && typeof filter === "object" ? filter : {}) as Record<string, unknown>;
  for (const key of KEYS) if (given[key] != null) out[key] = String(given[key]);
  if (!STATUSES.some(([id]) => id === out.status)) out.status = "open";
  return out;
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

export function filterCount(filter: unknown) {
  const f = normalizeFilter(filter);
  return KEYS.filter((key) => f[key] !== EMPTY_FILTER[key]).length;
}

export function filterActive(filter: unknown) {
  return filterCount(filter) > 0;
}

export function filterTasks(tasks: Task[], filter: unknown, tz?: string) {
  const f = normalizeFilter(filter);
  const text = f.text.trim().toLowerCase();
  const priority = Number(f.priority) || 0;
  return tasks.filter((t) => {
    // As core views.rs: won't-do tasks show with the done ones.
    if (f.status === "open" ? isClosed(t) : f.status === "done" ? !isClosed(t) : f.status !== "all" && t.status !== f.status) return false;
    if (f.tag && !(t.tags || []).includes(f.tag)) return false;
    if (f.project_id && t.project_id !== f.project_id) return false;
    if (priority && (t.priority || 0) < priority) return false;
    if (f.made_by === "agents" && !t.created_by) return false;
    if (f.from || f.to) {
      const day = taskDay(t, tz);
      if (!day || (f.from && day < f.from) || (f.to && day > f.to)) return false;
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
      <input type="date" aria-label="From" value={f().from} onChange={change("from")} />
      <input type="date" aria-label="To" value={f().to} onChange={change("to")} />
      <Show when={active()}>
        <Button size="sm" variant="ghost" onClick={() => props.onChange(bare())}>Clear</Button>
      </Show>
    </div>
  );
}

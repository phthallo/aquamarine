import { For, Show, children, createMemo, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { fmtBefore, fmtDate, fmtTime, noteTitle } from "../format";
import { askForAlerts } from "../push_state";
import type { Page, Task } from "../types";
import { tagChipClass } from "../views/task_day";
import { Button } from "~/ui/button";
import { ChipCombobox } from "~/ui/chip-combobox";
import { DateButton, DateInput } from "./when_field";
import "../styles/later/task_editor.css";

// A labelled control. The id ties the label to the input. With an icon the
// label shows the icon and keeps its text for screen readers.
export function Field(props: { id: string; label: string; children: JSX.Element; after?: JSX.Element; class?: string; icon?: JSX.Element }) {
  const icon = children(() => props.icon);
  return (
    <div class={props.class ? `field ${props.class}` : "field"}>
      <Show when={icon()} fallback={<label for={props.id}>{props.label}</label>}>
        <label for={props.id} title={props.label}>{icon()}<span class="sr-only">{props.label}</span></label>
      </Show>
      {props.children}
      {props.after}
    </div>
  );
}

// The fields notes and tasks share: tags, category and a date. Tags and
// categories already used in the workspace are offered as suggestions.
interface SharedFieldProps {
  prefix: string;
  value: string;
  onInput: (value: string) => void;
  placeholder?: string;
  // Compact form: an icon in place of the label, and inputs as wide as
  // their text.
  icon?: JSX.Element;
}

// Asks whether an icon was passed without building it: a JSX prop is a
// getter that makes a new element on every read.
const compact = (props: SharedFieldProps) => "icon" in props;

// One line of an editor sheet: an icon, then the controls it is about. The
// controls' own labels stay for screen readers; the sheet hides them.
export function EditorRow(props: { icon: JSX.Element; children: JSX.Element }) {
  return (
    <div class="erow">
      <span class="ic" aria-hidden="true">{props.icon}</span>
      <div class="line">{props.children}</div>
    </div>
  );
}

// Tags are chips in front of the input; the value stays the comma-separated
// list the forms and the frontmatter use.
export function TagsField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-tags`;
  return (
    <Field id={id()} label="Tags" icon={props.icon}>
      <ChipCombobox id={id()} placeholder={props.placeholder} fit={compact(props)} multiple hash chip={(tag) => ({ label: tag, class: tagChipClass(store().tagColors[tag]) })} options={knownTags(store())} value={splitTags(props.value)} onChange={(tags) => props.onInput(tags.join(", "))} />
    </Field>
  );
}

export function CategoryField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-category`;
  return (
    <Field id={id()} label="Category" icon={props.icon}>
      <ChipCombobox id={id()} placeholder={props.placeholder} fit={compact(props)} options={knownCategories(store())} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
    </Field>
  );
}

// Places already used on tasks, plus any the caller has seen elsewhere (the
// calendar passes the locations of the events it loaded).
export function LocationField(props: SharedFieldProps & { store: Store; seen?: string[] | undefined }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-location`;
  return (
    <Field id={id()} label="Location">
      <ChipCombobox id={id()} placeholder={props.placeholder} options={knownLocations(store(), props.seen)} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
    </Field>
  );
}

// With `shown`, the field shows that text (or the placeholder) and the date
// input sits over it, visible only while focused, so a formatted date reads
// at rest and the native picker edits it.
export function DateField(props: SharedFieldProps & { label?: string; shown?: string }) {
  const id = () => `${props.prefix}-date`;
  const input = (overlay: boolean) => (
    <DateInput
      id={id()}
      value={props.value}
      onPick={props.onInput}
      onClear={() => props.onInput("")}
      onClick={overlay ? (e) => { try { e.currentTarget.showPicker?.(); } catch { /* not allowed here; typing still works */ } } : undefined}
    />
  );
  return (
    <Field id={id()} label={props.label || "Date"} icon={props.icon}>
      <Show when={props.shown !== undefined} fallback={input(false)}>
        <span class="date-shown">
          <span classList={{ placeholder: !props.shown }} aria-hidden="true">{props.shown || props.placeholder}</span>
          {input(true)}
        </span>
      </Show>
    </Field>
  );
}

// The day a task wakes, YYYY-MM-DD; empty when it isn't snoozed.
export function SnoozeField(props: { id: string; value: string; onChange: (day: string) => void }) {
  return (
    <Field id={props.id} label="Snoozed until" class="shown">
      <DateButton id={props.id} label="Snoozed until" empty="Not snoozed" value={props.value} onPick={props.onChange} onClear={() => props.onChange("")} />
    </Field>
  );
}

// How many open tasks the Blocked by search offers at once.
const BLOCKER_CHOICES = 8;

// The tasks to finish first, as chips of their titles. Open tasks are
// offered by title as the person types, leaving out `self` and its subtasks.
export function BlockedByField(props: { store: Store; id: string; self?: string | undefined; value: string[]; onChange: (ids: string[]) => void; onOpen?: (id: string) => void }) {
  const store = useStore(props.store);
  const chip = (id: string) => {
    const task = store().tasks.get(id);
    return { label: !task ? "Deleted task" : task.status === "done" ? `${task.title} (done)` : task.status === "wont_do" ? `${task.title} (won't do)` : task.title };
  };
  const search = async (query: string) => {
    const words = query.trim().toLowerCase();
    return (store().openTasks as Task[])
      .filter((t) => t.id !== props.self && t.parent_id !== props.self && !props.value.includes(t.id) && t.title.toLowerCase().includes(words))
      .slice(0, BLOCKER_CHOICES)
      .map((t) => ({ value: t.id, label: t.title }));
  };
  return (
    <Field id={props.id} label="Blocked by" class="shown">
      <ChipCombobox id={props.id} placeholder="Find a task" search={search} chip={chip} value={props.value} onChange={props.onChange} {...(props.onOpen && { onOpen: props.onOpen })} />
    </Field>
  );
}

export function splitTags(text: string): string[] {
  return [...new Set(text.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
}

// A page link chosen with New. The note is made only when the record saves,
// so a cancelled editor leaves no empty note behind.
export const NEW_PAGE = "new";

// The page id to save for a PageLinkField value, making the note for New.
export function linkedPage(store: Store, value: string, title: string): string | null {
  if (value !== NEW_PAGE) return value || null;
  return store.createPage(title.trim() || "Untitled", "").id;
}

// The notes to choose a linked note from, by title: the workspace's, and the
// linked one where that is archived.
export function linkablePages(store: Store, value: string): Page[] {
  const list = [...(store.pageList as Page[])];
  const linked = value ? store.pages.get(value) : undefined;
  if (linked && !list.includes(linked)) list.push(linked);
  return list.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
}

// Picks the note a project links to. With nothing
// linked, New picks a note titled after the record; once linked, Open goes to it.
export function PageLinkField(props: { store: Store; id: string; value: string; newTitle: () => string; onChange: (id: string) => void; onOpen?: (id: string) => void }) {
  const store = useStore(props.store);
  const pages = createMemo(() => linkablePages(store(), props.value));
  return (
    <div class="page-link">
      <select id={props.id} value={props.value} onInput={(e) => props.onChange(e.currentTarget.value)}>
        <option value="">No note</option>
        <Show when={props.value === NEW_PAGE}>
          <option value={NEW_PAGE} selected>New: {props.newTitle().trim() || "Untitled"}</option>
        </Show>
        <For each={pages()}>{(p) => <option value={p.id} selected={p.id === props.value}>{noteTitle(p)}</option>}</For>
      </select>
      <Show when={props.value} fallback={<Button type="button" size="sm" variant="outline" onClick={() => props.onChange(NEW_PAGE)}>New</Button>}>
        <Show when={props.onOpen}>{(open) => <Button type="button" size="sm" variant="outline" onClick={() => open()(props.value)}>Open</Button>}</Show>
      </Show>
    </div>
  );
}

export function knownTags(store: Store): string[] {
  const names = new Set<string>();
  for (const t of store.tasks.values()) for (const name of t.tags || []) names.add(name);
  for (const p of store.pages.values()) for (const name of p.tags || []) names.add(name);
  return [...names].filter((name) => !store.heldTags.has(name)).sort();
}

export function knownLocations(store: Store, seen: string[] = []): string[] {
  const names = new Set(seen.filter(Boolean));
  for (const t of store.tasks.values()) if (t.location) names.add(t.location);
  return [...names].sort();
}

export function knownCategories(store: Store): string[] {
  const names = new Set<string>();
  for (const t of store.tasks.values()) if (t.category) names.add(t.category);
  for (const p of store.pages.values()) if (p.category) names.add(p.category);
  return [...names].sort();
}

// Minutes before the time of a task or an event; 1440 and up read as days.
const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880];

// A reminder option: when it comes, counted back from `at` (the event's
// start, a task's time, or work start on its due date, as wall-clock
// "YYYY-MM-DDTHH:MM"),
// with how far before it is. Without `at` only the distance shows.
export function reminderLabel(minutes: number, at: string, timeFormat?: string) {
  const base = at ? new Date(at) : null;
  if (!base || Number.isNaN(base.getTime())) return fmtBefore(minutes);
  const when = new Date(base.getTime() - minutes * 60000);
  const moment = `At ${fmtTime(when.toISOString(), timeFormat)} on ${fmtDate(when)}`;
  return minutes === 0 ? moment : `${moment}, ${fmtBefore(minutes)}`;
}

// When a task or an event reminds: minutes before `at` as text, or "" for no
// reminder.
export function ReminderField(props: { store: Store; prefix: string; value: string; onInput: (value: string) => void; at: string }) {
  return (
    <Field id={`${props.prefix}-reminder`} label="Reminder">
      <select id={`${props.prefix}-reminder`} value={props.value} onInput={(e) => {
        props.onInput(e.currentTarget.value);
        if (e.currentTarget.value) void askForAlerts(props.store);
      }}>
        <option value="">No reminder</option>
        <For each={[...new Set([...REMINDERS, ...(props.value ? [Number(props.value)] : [])])].sort((a, b) => a - b)}>
          {(m) => <option value={String(m)}>{reminderLabel(m, props.at, props.store.timeFormat)}</option>}
        </For>
      </select>
    </Field>
  );
}

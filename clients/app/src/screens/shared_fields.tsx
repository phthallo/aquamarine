import { For, Show, children, createMemo, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Page } from "../types";
import { tagChipClass } from "../views/task_views";
import { Button } from "~/ui/button";
import { ChipCombobox } from "~/ui/chip-combobox";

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
export function LocationField(props: SharedFieldProps & { store: Store; seen?: string[] }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-location`;
  return (
    <Field id={id()} label="Location">
      <ChipCombobox id={id()} placeholder={props.placeholder} options={knownLocations(store(), props.seen)} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
    </Field>
  );
}

// A row of colour dots that behaves as a radio group: arrow keys move the
// choice and the focus together.
export function ColorSwatches(props: { colors: readonly string[]; value: string; onChange: (color: string) => void; label?: string; labelledBy?: string }) {
  const name = (c: string) => c[0].toUpperCase() + c.slice(1);
  const current = () => Math.max(0, props.colors.indexOf(props.value));
  // The buttons fire no change event of their own, and an editor's unsaved
  // changes check listens for one.
  const pick = (color: string, from: EventTarget | null) => {
    props.onChange(color);
    from?.dispatchEvent(new Event("change", { bubbles: true }));
  };
  function keydown(e: KeyboardEvent) {
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (current() + by + props.colors.length) % props.colors.length;
    pick(props.colors[next], e.currentTarget);
    ((e.currentTarget as HTMLElement).parentElement!.children[next] as HTMLElement).focus();
  }
  return (
    <div class="color-pick" role="radiogroup" aria-label={props.label} aria-labelledby={props.labelledBy}>
      <For each={props.colors}>{(c, i) => (
        <button
          type="button"
          role="radio"
          class={`c-${c}`}
          aria-checked={props.value === c}
          aria-label={name(c)}
          title={name(c)}
          tabIndex={i() === current() ? 0 : -1}
          onClick={(e) => pick(c, e.currentTarget)}
          onKeyDown={keydown}
        />
      )}</For>
    </div>
  );
}

// With `shown`, the field shows that text (or the placeholder) and the date
// input sits over it, visible only while focused, so a formatted date reads
// at rest and the native picker edits it.
export function DateField(props: SharedFieldProps & { label?: string; shown?: string }) {
  const id = () => `${props.prefix}-date`;
  const input = (overlay: boolean) => (
    <input
      type="date"
      id={id()}
      value={props.value}
      onInput={(e) => props.onInput(e.currentTarget.value)}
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

export { ChipCombobox as Picker };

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

// Picks the note a task, project or routine step links to. With nothing
// linked, New picks a note titled after the record; once linked, Open goes to it.
export function PageLinkField(props: { store: Store; id: string; value: string; newTitle: () => string; onChange: (id: string) => void; onOpen?: (id: string) => void }) {
  const store = useStore(props.store);
  const pages = createMemo(() => {
    const list = [...(store().pageList as Page[])];
    const linked = props.value ? store().pages.get(props.value) : undefined;
    if (linked && !list.includes(linked)) list.push(linked);
    return list.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  });
  return (
    <div class="page-link">
      <select id={props.id} value={props.value} onInput={(e) => props.onChange(e.currentTarget.value)}>
        <option value="">No page</option>
        <Show when={props.value === NEW_PAGE}>
          <option value={NEW_PAGE} selected>New: {props.newTitle().trim() || "Untitled"}</option>
        </Show>
        <For each={pages()}>{(p) => <option value={p.id} selected={p.id === props.value}>{p.title || "Untitled"}</option>}</For>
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
  return [...names].sort();
}

export function knownLocations(store: Store, seen: string[] = []): string[] {
  const names = new Set(seen.filter(Boolean));
  for (const t of store.tasks.values()) if (t.location) names.add(t.location);
  return [...names].sort();
}

export function knownCategories(store: Store): string[] {
  const names = new Set<string>();
  for (const t of store.tasks.values()) if (t.category) names.add(t.category);
  for (const p of store.pages.values()) if (typeof p.category === "string" && p.category) names.add(p.category);
  return [...names].sort();
}

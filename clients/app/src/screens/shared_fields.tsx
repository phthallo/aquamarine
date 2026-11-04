import { For, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";

// A labelled control. The id ties the label to the input.
export function Field(props: { id: string; label: string; children: JSX.Element; after?: JSX.Element }) {
  return (
    <div class="field">
      <label for={props.id}>{props.label}</label>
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
}

export function TagsField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-tags`;
  const list = () => `${props.prefix}-tag-list`;
  return (
    <Field id={id()} label="Tags">
      <input type="text" id={id()} value={props.value} list={list()} autocomplete="off" onInput={(e) => props.onInput(e.currentTarget.value)} />
      <datalist id={list()}><For each={knownTags(store())}>{(name) => <option value={name} />}</For></datalist>
    </Field>
  );
}

export function CategoryField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-category`;
  const list = () => `${props.prefix}-category-list`;
  return (
    <Field id={id()} label="Category">
      <input type="text" id={id()} value={props.value} list={list()} autocomplete="off" onInput={(e) => props.onInput(e.currentTarget.value)} />
      <datalist id={list()}><For each={knownCategories(store())}>{(name) => <option value={name} />}</For></datalist>
    </Field>
  );
}

export function DateField(props: SharedFieldProps & { label?: string }) {
  const id = () => `${props.prefix}-date`;
  return (
    <Field id={id()} label={props.label || "Date"}>
      <input type="date" id={id()} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} />
    </Field>
  );
}

export function splitTags(text: string): string[] {
  return [...new Set(text.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean))];
}

export function knownTags(store: Store): string[] {
  const names = new Set<string>();
  for (const t of store.tasks.values()) for (const name of t.tags || []) names.add(name);
  for (const p of store.pages.values()) for (const name of p.tags || []) names.add(name);
  return [...names].sort();
}

export function knownCategories(store: Store): string[] {
  const names = new Set<string>();
  for (const t of store.tasks.values()) if (t.category) names.add(t.category);
  for (const p of store.pages.values()) if (typeof p.category === "string" && p.category) names.add(p.category);
  return [...names].sort();
}

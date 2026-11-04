import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { X } from "lucide-solid";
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

// Tags are chips in front of the input; the value stays the comma-separated
// list the forms and the frontmatter use.
export function TagsField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-tags`;
  return (
    <Field id={id()} label="Tags">
      <Picker id={id()} multiple chip="tag" options={knownTags(store())} value={splitTags(props.value)} onChange={(tags) => props.onInput(tags.join(", "))} />
    </Field>
  );
}

export function CategoryField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-category`;
  return (
    <Field id={id()} label="Category">
      <Picker id={id()} options={knownCategories(store())} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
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

// A text input that lists the known values under it as the person types,
// with the typed text offered as a new value when it matches none. With
// `multiple` the chosen values become chips in front of the input and a
// comma or Enter commits what was typed; without it the input holds the one
// value and typing edits it directly.
function Picker(props: { id: string; options: string[]; value: string[]; multiple?: boolean; chip?: string; onChange: (values: string[]) => void }) {
  // What is typed in multiple mode; in single mode the value itself is the text.
  const [text, setText] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  let input!: HTMLInputElement;

  const clean = (s: string) => s.trim().replace(/^#/, "");
  const chosen = () => (props.multiple ? props.value : []);
  const shown = () => (props.multiple ? text() : props.value[0] || "");
  const typed = () => clean(shown());
  const matches = createMemo(() => {
    const q = typed().toLowerCase();
    return props.options.filter((o) => !chosen().includes(o) && (!q || o.toLowerCase().includes(q)));
  });
  const fresh = () => typed() !== "" && !props.options.some((o) => o.toLowerCase() === typed().toLowerCase()) && !chosen().includes(typed());
  const items = createMemo(() => [...matches().map((value) => ({ value, add: false })), ...(fresh() ? [{ value: typed(), add: true }] : [])]);

  function commit(values: string[]) {
    props.onChange(values);
    setActive(0);
  }
  function pick(value: string) {
    const v = clean(value);
    if (!v) return;
    if (props.multiple) {
      commit([...chosen().filter((c) => c !== v), v]);
      setText("");
    } else {
      commit([v]);
      setOpen(false);
    }
  }
  function remove(value: string) {
    commit(chosen().filter((c) => c !== value));
  }
  function onInput(value: string) {
    setOpen(true);
    setActive(0);
    if (!props.multiple) {
      commit(clean(value) ? [clean(value)] : []);
      return;
    }
    // A comma commits what came before it, so a pasted list becomes chips.
    const parts = value.split(",");
    const rest = parts.pop()!;
    if (parts.length) {
      const next = [...chosen()];
      for (const p of parts) { const v = clean(p); if (v && !next.includes(v)) next.push(v); }
      commit(next);
    }
    setText(rest);
  }
  function keydown(e: KeyboardEvent) {
    const list = items();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(a + 1, list.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      // With nothing typed and nothing listed, Enter still submits the form.
      const item = open() ? list[active()] : undefined;
      if (!item && !typed()) return;
      e.preventDefault();
      pick(item ? item.value : typed());
    } else if (e.key === "Escape") {
      if (!open()) return;
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Backspace" && props.multiple && !text() && chosen().length) {
      remove(chosen()[chosen().length - 1]);
    }
  }
  return (
    <div class="pick" id={`${props.id}-field`}>
      <div class="box" onClick={() => input.focus()}>
        <For each={chosen()}>{(value) => (
          <span class="chip" classList={{ [props.chip || ""]: !!props.chip }}>
            <span>{value}</span>
            <button type="button" aria-label={`Remove ${value}`} onClick={(e) => { e.stopPropagation(); remove(value); input.focus(); }}><X /></button>
          </span>
        )}</For>
        <input
          type="text"
          id={props.id}
          ref={input}
          value={shown()}
          autocomplete="off"
          role="combobox"
          aria-expanded={open() && items().length > 0}
          aria-controls={`${props.id}-list`}
          aria-autocomplete="list"
          onInput={(e) => onInput(e.currentTarget.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={keydown}
        />
      </div>
      <Show when={open() && items().length > 0}>
        <ul id={`${props.id}-list`} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          <For each={items()}>{(item, i) => (
            <li role="option" aria-selected={i() === active()} classList={{ add: item.add }} onMouseEnter={() => setActive(i())} onClick={() => pick(item.value)}>
              <Show when={item.add} fallback={<span>{item.value}</span>}>Add “{item.value}”</Show>
            </li>
          )}</For>
        </ul>
      </Show>
    </div>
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

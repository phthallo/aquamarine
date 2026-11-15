import { For, Show, createMemo, createSignal, type JSX } from "solid-js";
import { X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Page } from "../types";
import { tagChipClass } from "../views/task_views";
import { floatList } from "./float_list";

// A labelled control. The id ties the label to the input.
export function Field(props: { id: string; label: string; children: JSX.Element; after?: JSX.Element; class?: string }) {
  return (
    <div class={props.class ? `field ${props.class}` : "field"}>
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
  placeholder?: string;
}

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
    <Field id={id()} label="Tags">
      <Picker id={id()} placeholder={props.placeholder} multiple hash chipClass={(tag) => tagChipClass(store().tagColors[tag])} options={knownTags(store())} value={splitTags(props.value)} onChange={(tags) => props.onInput(tags.join(", "))} />
    </Field>
  );
}

export function CategoryField(props: SharedFieldProps & { store: Store }) {
  const store = useStore(props.store);
  const id = () => `${props.prefix}-category`;
  return (
    <Field id={id()} label="Category">
      <Picker id={id()} placeholder={props.placeholder} options={knownCategories(store())} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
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
      <Picker id={id()} placeholder={props.placeholder} options={knownLocations(store(), props.seen)} value={props.value ? [props.value] : []} onChange={(values) => props.onInput(values[0] || "")} />
    </Field>
  );
}

// A row of colour dots that behaves as a radio group: arrow keys move the
// choice and the focus together.
export function ColorSwatches(props: { colors: readonly string[]; value: string; onChange: (color: string) => void; label?: string; labelledBy?: string }) {
  const name = (c: string) => c[0].toUpperCase() + c.slice(1);
  const current = () => Math.max(0, props.colors.indexOf(props.value));
  function keydown(e: KeyboardEvent) {
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (current() + by + props.colors.length) % props.colors.length;
    props.onChange(props.colors[next]);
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
          onClick={() => props.onChange(c)}
          onKeyDown={keydown}
        />
      )}</For>
    </div>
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
// value and typing edits it directly. `hash` drops a leading # from what is
// typed, for values that are tags.
export function Picker(props: { id: string; placeholder?: string; options: string[]; value: string[]; multiple?: boolean; hash?: boolean; chipClass?: (value: string) => string; onChange: (values: string[]) => void }) {
  // What is typed in multiple mode; in single mode the value itself is the text.
  const [text, setText] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  let input!: HTMLInputElement;

  const clean = (s: string) => (props.hash ? s.trim().replace(/^#/, "") : s.trim());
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
      // The dialog's own Escape listener sits on document, so stopPropagation
      // alone does not reach it; it skips events already default-prevented.
      e.preventDefault();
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
          <span class={props.chipClass?.(value) || "chip"} data-tag-menu={props.hash ? value : undefined}>
            <span>{value}</span>
            <button type="button" aria-label={`Remove ${value}`} onClick={(e) => { e.stopPropagation(); remove(value); input.focus(); }}><X /></button>
          </span>
        )}</For>
        <input
          type="text"
          id={props.id}
          ref={input}
          value={shown()}
          placeholder={chosen().length ? undefined : props.placeholder}
          autocomplete="off"
          role="combobox"
          aria-expanded={open() && items().length > 0}
          aria-controls={`${props.id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open() && items().length > 0 ? `${props.id}-opt-${active()}` : undefined}
          onInput={(e) => onInput(e.currentTarget.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={keydown}
        />
      </div>
      <Show when={open() && items().length > 0}>
        <ul id={`${props.id}-list`} ref={floatList} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          <For each={items()}>{(item, i) => (
            <li id={`${props.id}-opt-${i()}`} role="option" aria-selected={i() === active()} classList={{ add: item.add }} onMouseEnter={() => setActive(i())} onClick={() => pick(item.value)}>
              <Show when={item.add} fallback={<span class={props.chipClass?.(item.value)}>{item.value}</span>}>Add “{item.value}”</Show>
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
      <Show when={props.value} fallback={<button type="button" class="btn small" onClick={() => props.onChange(NEW_PAGE)}>New</button>}>
        <Show when={props.onOpen}>{(open) => <button type="button" class="btn small" onClick={() => open()(props.value)}>Open</button>}</Show>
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

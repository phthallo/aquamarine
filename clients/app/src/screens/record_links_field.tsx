// Links from a task or event to other records: notes, tasks, events and the
// records of extensions such as People or Recipes. Chips open the record,
// and a box searches all of them.
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import { X } from "lucide-solid";
import type { Store } from "../store";
import { recordSuggestions, type Suggestion } from "../extensions/enhance";
import { EXTENSION_ICONS } from "../extensions/icons";
import { linkPill, linkedFrom, type Backlink, type Pill } from "../links";
import { floatList } from "./float_list";

const REF = /^([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;

// `self` is the record's own ref, which it cannot link.
export function RecordLinksField(props: { store: Store; id: string; self?: string; value: string[]; onChange: (refs: string[]) => void; onOpen: (ref: string) => void }) {
  const [text, setText] = createSignal("");
  const [options, setOptions] = createSignal<Suggestion[]>([]);
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(0);
  const [pills, setPills] = createSignal(new Map<string, Pill | null>());
  let input!: HTMLInputElement;

  createEffect(() => {
    for (const ref of props.value) {
      if (pills().has(ref)) continue;
      linkPill(props.store, ref).catch(() => null).then((pill) => setPills((old) => new Map(old).set(ref, pill)));
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  onCleanup(() => clearTimeout(timer));
  function search(query: string) {
    clearTimeout(timer);
    const n = ++asked;
    timer = setTimeout(() => {
      recordSuggestions(props.store, query, props.self ? [...props.value, props.self] : props.value).then((found) => {
        if (n !== asked) return;
        setOptions(found);
        setActive(0);
      });
    }, 150);
  }
  function pick(s: Suggestion) {
    setPills((old) => new Map(old).set(s.value, { text: s.label, icon: s.icon ?? null }));
    linkPill(props.store, s.value).catch(() => null).then((pill) => { if (pill) setPills((old) => new Map(old).set(s.value, pill)); });
    props.onChange([...props.value.filter((r) => r !== s.value), s.value]);
    setText("");
    search("");
  }
  function keydown(e: KeyboardEvent) {
    const list = options();
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, list.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && open() && list[active()]) { e.preventDefault(); pick(list[active()]); }
    else if (e.key === "Escape" && open()) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === "Backspace" && !text() && props.value.length) props.onChange(props.value.slice(0, -1));
  }
  const label = (ref: string) => pills().get(ref)?.text ?? (pills().has(ref) ? "Unavailable" : "…");
  const iconNamed = (name: string | null | undefined) => (name && Object.hasOwn(EXTENSION_ICONS, name) ? EXTENSION_ICONS[name] : null);
  const icon = (ref: string) => iconNamed(pills().get(ref)?.icon);

  return (
    <div class="pick record-links" id={`${props.id}-field`}>
      <div class="box" onClick={() => input.focus()}>
        <For each={props.value}>{(ref) => (
          <span class="chip" classList={{ unavailable: pills().has(ref) && !pills().get(ref) }}>
            <button type="button" class="chip-open" onClick={(e) => { e.stopPropagation(); props.onOpen(ref); }}>
              <Show when={icon(ref)}>{(Icon) => <span class="ref-icon"><Dynamic component={Icon()} size={12} aria-hidden="true" /></span>}</Show>
              {label(ref)}
            </button>
            <button type="button" aria-label={`Remove ${label(ref)}`} onClick={(e) => { e.stopPropagation(); props.onChange(props.value.filter((r) => r !== ref)); input.focus(); }}><X /></button>
          </span>
        )}</For>
        <input
          type="text"
          id={props.id}
          ref={input}
          value={text()}
          placeholder={props.value.length ? undefined : "Link a record"}
          autocomplete="off"
          role="combobox"
          aria-expanded={open() && options().length > 0}
          aria-controls={`${props.id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open() && options().length > 0 ? `${props.id}-opt-${active()}` : undefined}
          onInput={(e) => { setText(e.currentTarget.value); setOpen(true); search(e.currentTarget.value); }}
          onFocus={() => { setOpen(true); search(text()); }}
          onBlur={() => setOpen(false)}
          onKeyDown={keydown}
        />
      </div>
      <Show when={open() && options().length > 0}>
        <ul id={`${props.id}-list`} ref={floatList} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          <For each={options()}>{(s, i) => (
            <li id={`${props.id}-opt-${i()}`} role="option" aria-selected={i() === active()} onMouseEnter={() => setActive(i())} onClick={() => pick(s)}>
              <Show when={iconNamed(s.icon)}>{(Icon) => <span class="ref-icon"><Dynamic component={Icon()} size={12} aria-hidden="true" /></span>}</Show>
              {s.label}
            </li>
          )}</For>
        </ul>
      </Show>
    </div>
  );
}

const KIND_NAMES = { note: "Note", task: "Task", event: "Event", record: "" } as const;

// What links to `self`, read when the record opens. What answers first shows
// first; nothing shows when nothing links here.
export function LinkedFrom(props: { store: Store; self: string; onOpen: (ref: string) => void }) {
  const [links, setLinks] = createSignal<Backlink[]>([]);
  const [looking, setLooking] = createSignal(true);
  createEffect(on(() => props.self, (ref) => {
    let live = true;
    onCleanup(() => { live = false; });
    setLinks([]);
    setLooking(true);
    linkedFrom(props.store, ref, (part) => { if (live) setLinks(part); }).catch(() => null).then((all) => {
      if (!live) return;
      setLinks(all || []);
      setLooking(false);
    });
  }));
  return (
    <Show when={links().length}>
      <div class="linked-from" aria-busy={looking()}>
        Linked from
        <ul>
          <For each={links()}>{(link) => (
            <li>
              <button type="button" class="link" onClick={() => props.onOpen(link.ref)}>{link.label}</button>
              <Show when={KIND_NAMES[link.kind]}><span class="kind">{KIND_NAMES[link.kind]}</span></Show>
            </li>
          )}</For>
          <Show when={looking()}><li class="kind">Looking for more…</li></Show>
        </ul>
      </div>
    </Show>
  );
}

// Opens a linked record from a sheet, which has no Nav: the shell follows the hash.
export const hashNav = { go: (route: string) => { window.location.hash = `#/${route}`; } };

export function refParts(ref: string): [string, string] | null {
  const m = REF.exec(ref);
  return m ? [m[1], m[2]] : null;
}

// Links from a task or event to other records: notes, tasks, events and the
// records of extensions such as People or Recipes. Chips open the record,
// and a box searches all of them.
import { For, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { Plus } from "lucide-solid";
import type { Store } from "../store";
import { openRecord } from "./open_reference";
import { NEW_PAGE } from "./shared_fields";
import { recordSuggestions } from "../extensions/enhance";
import { EXTENSION_ICONS } from "../extensions/icons";
import { coreIcon, parseCoreRef, type Backlink, type Pill } from "../links";
import { useStore } from "../solid";
import { linkPill, linkedFrom, shortList } from "../link_search";
import { LinkKind } from "./link_kind";
import { ChipCombobox, type ChipOption, type ChipView } from "~/ui/chip-combobox";

const REF = /^([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;

// `self` is the record's own ref, which it cannot link. `newNote` is the title
// of the note that NEW_PAGE stands for, where the record can get one.
export function RecordLinksField(props: { store: Store; id: string; self?: string | undefined; newNote?: (() => string) | undefined; value: string[]; onChange: (refs: string[]) => void; onOpen: (ref: string) => void }) {
  const store = useStore(props.store);
  // A ref maps to null once it is known to be unavailable.
  const [chips, setChips] = createSignal(new Map<string, ChipView | null>());
  const iconNamed = (name: string | null | undefined) => (name && Object.hasOwn(EXTENSION_ICONS, name) ? EXTENSION_ICONS[name] : null);
  const fromPill = (pill: Pill): ChipView => ({ label: pill.text, icon: iconNamed(pill.icon) });
  const load = (ref: string) => linkPill(props.store, ref).catch(() => null);

  createEffect(() => {
    for (const ref of props.value) {
      if (ref === NEW_PAGE || chips().has(ref)) continue;
      load(ref).then((pill) => setChips((old) => new Map(old).set(ref, pill && fromPill(pill))));
    }
  });

  const search = (query: string) =>
    recordSuggestions(props.store, query, props.self ? [...props.value, props.self] : props.value)
      .then((found) => {
        const options = found.map((s): ChipOption => ({ value: s.value, label: s.label, icon: iconNamed(s.icon) }));
        const fresh: ChipOption[] = props.newNote && !props.value.includes(NEW_PAGE) ? [{ value: NEW_PAGE, label: "New note", icon: Plus }] : [];
        // After what was searched for, so Enter takes a match first.
        return query.trim() ? [...options, ...fresh] : [...fresh, ...options];
      });
  function picked(option: ChipOption) {
    if (option.value === NEW_PAGE) return;
    setChips((old) => new Map(old).set(option.value, { label: option.label, icon: option.icon }));
    load(option.value).then((pill) => { if (pill) setChips((old) => new Map(old).set(option.value, fromPill(pill))); });
  }
  const chip = (ref: string): ChipView => {
    if (ref === NEW_PAGE) return { label: `New: ${props.newNote?.().trim() || "Untitled"}`, icon: Plus };
    const known = chips().get(ref);
    const core = known && parseCoreRef(ref);
    if (known) return core ? { ...known, icon: iconNamed(coreIcon(store(), core.kind, core.id)) } : known;
    return chips().has(ref) ? { label: "Unavailable", class: "chip unavailable" } : { label: "Loading" };
  };

  return (
    <ChipCombobox id={props.id} placeholder="Link a record" value={props.value} onChange={props.onChange} search={search} onPick={picked} chip={chip} onOpen={props.onOpen} />
  );
}

// What links to `self`, read when the record opens. What answers first shows
// first; nothing shows when nothing links here.
export function LinkedFrom(props: { store: Store; self: string; onOpen: (ref: string) => void }) {
  const [links, setLinks] = createSignal<Backlink[]>([]);
  const [more, setMore] = createSignal(0);
  const [looking, setLooking] = createSignal(true);
  createEffect(on(() => props.self, (ref) => {
    let live = true;
    onCleanup(() => { live = false; });
    setLinks([]);
    setMore(0);
    setLooking(true);
    linkedFrom(props.store, ref, (part) => { if (live) setLinks(shortList({ links: part, more: 0 }).links); }).catch(() => null).then((all) => {
      if (!live) return;
      const list = shortList(all ?? { links: [], more: 0 });
      setLinks(list.links);
      setMore(list.more);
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
              <button type="button" class="link" data-tone="quiet" onClick={() => props.onOpen(link.ref)}>{link.label}</button>
              <LinkKind link={link} />
            </li>
          )}</For>
          <Show when={more()}><li class="kind">{more()} more</li></Show>
          <Show when={looking()}><li class="kind">Loading</li></Show>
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

// Opens a record linked in an open editor, once `save` has saved it.
export async function saveThenOpen(store: Store, ref: string, save: () => Promise<boolean>) {
  const parts = refParts(ref);
  if (parts && await save()) openRecord(store, hashNav, parts[0], parts[1]);
}

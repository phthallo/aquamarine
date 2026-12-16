import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { CaretMenu, stepIndex } from "./caret_menu";
import type { ReferenceEntry, ReferenceMatch } from "../extensions/host";
import { typedReference } from "../references";
import { iconElement } from "../extensions/icons";
import { typedWikilink } from "../editor/note_titles";
import { noteTitle } from "../format";
import type { Pill } from "../links";
import { COARSE, useMedia } from "../ui/responsive";
import { rectAnchor } from "../ui/anchored";
import type { ReferenceElement } from "@floating-ui/dom";

// What `[[` opens: the notes, to insert a [[wikilink]] to one.
export const WIKILINK_CLAIM: ReferenceEntry = {
  prefix: "[[", keyword: null, icon: "file", collection: "pages", title: "title", subtitle: null, view: "", extensionId: "aquamarine", extensionName: "Notes"
};

// What a note editor needs to offer references: the extensions' claims and
// a search over one claim's records.
export interface ReferenceSource {
  claims(): ReferenceEntry[];
  find(claim: ReferenceEntry, query: string): Promise<ReferenceMatch[]>;
  // Notes whose title matches, for `[[`.
  notes?(query: string): ReferenceMatch[];
  // The record's current name and icon, or null when it cannot be read.
  label(extensionId: string, recordId: string, saved: string): Promise<Pill | null>;
  // The pill to show from the saved label until `label` answers.
  saved(extensionId: string, recordId: string, saved: string): Pill;
}

// Where the typed prefix is: `from` is its position in the editor, `before`
// the text from the start of the line or block to the cursor.
// `context` is the editor's element, which the list follows as it scrolls.
export interface Typed { before: string; from: (length: number) => number; to: number; coords: (pos: number) => { left: number; top: number; bottom: number } | null; context: Element }

// `prefix` is what opened the list: a claim's prefix or "<keyword>:".
interface Open { prefix: string; query: string; from: number; to: number; anchor: ReferenceElement }

const SEARCH_DELAY = 120;

// The list that opens on a claimed prefix. The editor reports the cursor
// with `update`, hands it keys with `key`, and inserts what is chosen.
export function referencePicker(source: () => ReferenceSource | null, insert: (from: number, to: number, claim: ReferenceEntry, match: ReferenceMatch) => void) {
  const [open, setOpen] = createSignal<Open | null>(null);
  const coarse = useMedia(COARSE);
  // The extension chosen when several claim the prefix.
  const [chosen, setChosen] = createSignal<ReferenceEntry | null>(null);
  const [results, setResults] = createSignal<ReferenceMatch[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  // Escape closes the list until the person types somewhere else.
  let dismissedAt: number | null = null;
  // The person moved through the rows with the arrow keys.
  let moved = false;

  const claims = () => {
    const o = open();
    if (o?.prefix === WIKILINK_CLAIM.prefix) return [WIKILINK_CLAIM];
    return o ? source()?.claims().filter((c) => c.prefix === o.prefix || (c.keyword && `${c.keyword}:` === o.prefix)) || [] : [];
  };
  const claim = () => (claims().length === 1 ? claims()[0] : chosen());
  const choosingClaim = () => !claim() && claims().length > 1;
  const rows = () => (choosingClaim() ? claims().length : results().length);

  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on([claim, () => open()?.query], ([c, query]) => {
    clearTimeout(timer);
    const current = ++request;
    if (!c || query == null) { setResults([]); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      const found = c === WIKILINK_CLAIM ? source()?.notes?.(query) ?? [] : await source()?.find(c, query).catch(() => []) ?? [];
      if (current !== request) return;
      setResults(found);
      setIndex(0);
      setSearching(false);
    }, SEARCH_DELAY);
  }));
  onCleanup(() => clearTimeout(timer));

  function close() {
    setOpen(null);
    setChosen(null);
    setResults([]);
  }

  function update(typed: Typed | null) {
    const all = source()?.claims() || [];
    const prefixes = [...new Set(all.map((c) => c.prefix))];
    const keywords = [...new Set(all.flatMap((c) => (c.keyword ? [c.keyword] : [])))];
    const wiki = typed && source()?.notes ? typedWikilink(typed.before) : null;
    const found = wiki ? { trigger: WIKILINK_CLAIM.prefix, ...wiki } : typed ? typedReference(typed.before, prefixes, keywords) : null;
    const from = found ? typed!.from(found.length) : null;
    if (!found || from == null || from === dismissedAt) {
      if (from !== dismissedAt) dismissedAt = null;
      if (open()) close();
      return;
    }
    if (!typed!.coords(from)) return close();
    const same = open()?.from === from;
    if (!same || open()?.prefix !== found.trigger) { setChosen(null); setIndex(0); moved = false; }
    const { coords, context } = typed!;
    const anchor = same ? open()!.anchor : rectAnchor(() => { try { return coords(from); } catch { return null; } }, context);
    setOpen({ prefix: found.trigger, query: found.query, from, to: typed!.to, anchor });
  }

  function pick(i: number) {
    const o = open();
    if (!o) return;
    if (choosingClaim()) { setChosen(claims()[i] ?? null); setIndex(0); return; }
    const c = claim();
    const match = results()[i];
    if (!c || !match) return;
    close();
    insert(o.from, o.to, c, match);
  }

  function key(e: KeyboardEvent) {
    const o = open();
    if (!o) return false;
    const n = rows();
    // "Note:" also starts ordinary sentences, so a bare keyword keeps Enter
    // and Tab for the text until a name is begun or a row is chosen with the arrows.
    const bare = o.prefix.endsWith(":") && !o.query && !moved;
    if (e.key === "Escape") {
      dismissedAt = o.from;
      close();
    } else if (stepIndex(e.key, index(), n) != null) {
      moved = true;
      setIndex(stepIndex(e.key, index(), n)!);
    } else if ((e.key === "Enter" || e.key === "Tab") && n && !bare) {
      pick(index());
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  const view = (
    <Show when={open()}>
      {(o) => {
        const at = () => (coarse() ? null : o().anchor);
        return (
          <Portal>
            <Show when={choosingClaim()} fallback={
              <CaretMenu
                label={`${claim()?.extensionName ?? ""} records`}
                items={results()}
                index={index()}
                onHover={setIndex}
                onPick={pick}
                anchor={at()}
                row={(r) => (
                  <>
                    <span class="ref-title">{claim()?.icon ? iconElement(claim()!.icon) : claim()?.prefix}{claim() === WIKILINK_CLAIM ? noteTitle(r) : r.title}</span>
                    <Show when={r.subtitle}><span class="ref-sub">{r.subtitle}</span></Show>
                  </>
                )}
                empty={<div class="ref-empty">{searching() ? "Searching" : o().query ? `No ${claim()?.extensionName ?? ""} match` : "Type a name"}</div>}
              />
            }>
              <CaretMenu
                label="Refer to"
                items={claims()}
                index={index()}
                onHover={setIndex}
                onPick={pick}
                anchor={at()}
                head={<div class="ref-head">Several kinds of record use {o().prefix}. Which one?</div>}
                row={(c) => <span class="ref-title">{c.extensionName}</span>}
              />
            </Show>
          </Portal>
        );
      }}
    </Show>
  );

  return { update, key, close, view };
}

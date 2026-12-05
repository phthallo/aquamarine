import { createEffect, createSignal, on, onCleanup, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { ReferenceEntry, ReferenceMatch } from "../extensions/host";
import { typedReference } from "../references";
import { iconElement } from "../extensions/icons";
import { typedWikilink } from "../editor/note_titles";
import type { Pill } from "../links";
import { COARSE, useMedia } from "../ui/responsive";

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
export interface Typed { before: string; from: (length: number) => number; to: number; coords: (pos: number) => { left: number; bottom: number } | null }

// `prefix` is what opened the list: a claim's prefix or "<keyword>:".
interface Open { prefix: string; query: string; from: number; to: number; top: number; left: number }

const SEARCH_DELAY = 120;

// The list that opens on a claimed prefix. The editor reports the cursor
// with `update`, hands it keys with `key`, and inserts what is chosen.
export function referencePicker(source: () => ReferenceSource | null, insert: (from: number, to: number, claim: ReferenceEntry, match: ReferenceMatch) => void) {
  const [open, setOpen] = createSignal<Open | null>(null);
  // Below the caret it would sit under the docked toolbar and the keyboard,
  // so touch screens dock it above the toolbar instead.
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
    const at = typed!.coords(from);
    if (!at) return close();
    if (open()?.from !== from || open()?.prefix !== found.trigger) { setChosen(null); setIndex(0); moved = false; }
    setOpen({ prefix: found.trigger, query: found.query, from, to: typed!.to, top: at.bottom + 4, left: Math.max(8, Math.min(window.innerWidth - 288, at.left)) });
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
    } else if (e.key === "ArrowDown" && n) {
      moved = true;
      setIndex((index() + 1) % n);
    } else if (e.key === "ArrowUp" && n) {
      moved = true;
      setIndex((index() - 1 + n) % n);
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
      {(o) => (
        <Portal>
          <div class="ref-picker" classList={{ docked: coarse() }} role="listbox" aria-label={choosingClaim() ? "Refer to" : `${claim()?.extensionName ?? ""} records`} style={coarse() ? undefined : { top: `${o().top}px`, left: `${o().left}px` }} onMouseDown={(e) => e.preventDefault()}>
            <Show when={choosingClaim()} fallback={
              <>
                <For each={results()}>{(r, i) => (
                  <div role="option" class="ref-option" aria-selected={i() === index()} onMouseEnter={() => setIndex(i())} onClick={() => pick(i())}>
                    <span class="ref-title">{claim()?.icon ? iconElement(claim()!.icon) : claim()?.prefix}{r.title}</span>
                    <Show when={r.subtitle}><span class="ref-sub">{r.subtitle}</span></Show>
                  </div>
                )}</For>
                <Show when={!results().length}>
                  <div class="ref-empty">{searching() ? "Searching" : o().query ? `No ${claim()?.extensionName ?? ""} match` : "Type a name"}</div>
                </Show>
              </>
            }>
              <div class="ref-head">Several kinds of record use {o().prefix}. Which one?</div>
              <For each={claims()}>{(c, i) => (
                <div role="option" class="ref-option" aria-selected={i() === index()} onMouseEnter={() => setIndex(i())} onClick={() => pick(i())}>
                  <span class="ref-title">{c.extensionName}</span>
                </div>
              )}</For>
            </Show>
          </div>
        </Portal>
      )}
    </Show>
  );

  return { update, key, close, view };
}

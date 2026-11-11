import { createEffect, createSignal, on, onCleanup, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { ReferenceEntry, ReferenceMatch } from "../extensions/host";
import { typedReference } from "../references";

// What a note editor needs to offer references: the extensions' claims and
// a search over one claim's records.
export interface ReferenceSource {
  claims(): ReferenceEntry[];
  find(claim: ReferenceEntry, query: string): Promise<ReferenceMatch[]>;
  // The record's current name, or null when it cannot be read.
  label(extensionId: string, recordId: string, saved: string): Promise<string | null>;
}

// Where the typed prefix is: `from` is its position in the editor, `before`
// the text from the start of the line or block to the cursor.
export interface Typed { before: string; from: (length: number) => number; to: number; coords: (pos: number) => { left: number; bottom: number } | null }

interface Open { prefix: string; query: string; from: number; to: number; top: number; left: number }

const SEARCH_DELAY = 120;

// The list that opens on a claimed prefix. The editor reports the cursor
// with `update`, hands it keys with `key`, and inserts what is chosen.
export function referencePicker(source: () => ReferenceSource | null, insert: (from: number, to: number, claim: ReferenceEntry, match: ReferenceMatch) => void) {
  const [open, setOpen] = createSignal<Open | null>(null);
  // The extension chosen when several claim the prefix.
  const [chosen, setChosen] = createSignal<ReferenceEntry | null>(null);
  const [results, setResults] = createSignal<ReferenceMatch[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  // Escape closes the list until the person types somewhere else.
  let dismissedAt: number | null = null;

  const claims = () => {
    const o = open();
    return o ? source()?.claims().filter((c) => c.prefix === o.prefix) || [] : [];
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
      const found = await source()?.find(c, query).catch(() => []) ?? [];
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
    const prefixes = [...new Set(source()?.claims().map((c) => c.prefix) || [])];
    const found = typed ? typedReference(typed.before, prefixes) : null;
    const from = found ? typed!.from(found.length) : null;
    if (!found || from == null || from === dismissedAt) {
      if (from !== dismissedAt) dismissedAt = null;
      if (open()) close();
      return;
    }
    const at = typed!.coords(from);
    if (!at) return close();
    if (open()?.from !== from || open()?.prefix !== found.prefix) { setChosen(null); setIndex(0); }
    setOpen({ prefix: found.prefix, query: found.query, from, to: typed!.to, top: at.bottom + 4, left: Math.max(8, Math.min(window.innerWidth - 288, at.left)) });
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
    if (e.key === "Escape") {
      dismissedAt = o.from;
      close();
    } else if (e.key === "ArrowDown" && n) {
      setIndex((index() + 1) % n);
    } else if (e.key === "ArrowUp" && n) {
      setIndex((index() - 1 + n) % n);
    } else if ((e.key === "Enter" || e.key === "Tab") && n) {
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
          <div class="ref-picker" role="listbox" aria-label={choosingClaim() ? "Refer to" : `${claim()?.extensionName ?? ""} records`} style={{ top: `${o().top}px`, left: `${o().left}px` }} onMouseDown={(e) => e.preventDefault()}>
            <Show when={choosingClaim()} fallback={
              <>
                <For each={results()}>{(r, i) => (
                  <div role="option" class="ref-option" aria-selected={i() === index()} onMouseEnter={() => setIndex(i())} onClick={() => pick(i())}>
                    <span class="ref-title">{o().prefix}{r.title}</span>
                    <Show when={r.subtitle}><span class="ref-sub">{r.subtitle}</span></Show>
                  </div>
                )}</For>
                <Show when={!results().length}>
                  <div class="ref-empty">{searching() ? "Searching" : o().query ? `No ${claim()?.extensionName ?? ""} match` : "Type a name"}</div>
                </Show>
              </>
            }>
              <div class="ref-head">Several extensions use {o().prefix}. Which one?</div>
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

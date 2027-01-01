import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { ArrowRightLeft, Check } from "lucide-solid";
import type { Store } from "../store";
import { ownMenu } from "../menu_target";
import { NothingMatches } from "~/ui/empty-state";
import { SearchField } from "~/ui/search-field";
import type { Account } from "../types";

// Up to this many, the menu is a plain list; past it, a filter and groups.
const SMALL_LIST = 6;
const RECENT = 3;
// Other workspaces past this many wait behind a "Show all" row, so the menu
// opens without a scrollbar.
const OTHERS_SHOWN = 5;
const MORE = "more" as const;
type Item = Account | typeof MORE;

const fold = (s: string) => s.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
const byName = (a: Account, b: Account) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

interface Group { label: string | null; rows: Item[] }

// The current workspace first, then those opened most recently on this device.
function recentAccounts(accounts: Account[], current: string | null, recent: string[]): Account[] {
  const ids = [...new Set([current, ...recent])];
  return ids.flatMap((id) => accounts.find((a) => a.id === id) ?? []).slice(0, RECENT);
}

// The switcher's workspaces: a plain list when there are few, otherwise a
// filter over Recent and Other workspaces. `children` stays pinned under the
// scrolling list. Phones leave the filter unfocused, so the keyboard stays
// down until it is tapped.
export function WorkspaceList(props: { store: Store; current: string | null; focus: boolean; onPick: (a: Account) => void; children?: JSX.Element }) {
  const accounts = () => props.store.accounts;
  const small = () => accounts().length <= SMALL_LIST;
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(0);
  const [showAll, setShowAll] = createSignal(false);
  const recent = createMemo(() => recentAccounts(accounts(), props.current, props.store.recentWorkspaces()));
  const others = createMemo(() => accounts().filter((a) => !recent().includes(a)).sort(byName));
  const groups = createMemo<Group[]>(() => {
    const words = fold(query()).split(/\s+/).filter(Boolean);
    if (words.length) {
      const match = (a: Account) => words.every((w) => fold(a.name).includes(w));
      return [{ label: null, rows: [...recent(), ...others()].filter(match) }];
    }
    const capped = !showAll() && others().length > OTHERS_SHOWN;
    return [
      { label: "Recent", rows: recent() },
      { label: "Other workspaces", rows: capped ? [...others().slice(0, OTHERS_SHOWN), MORE] : others() },
    ].filter((g) => g.rows.length);
  });
  const flat = () => groups().flatMap((g) => g.rows);
  // Revealed rows start at the "Show all" row's index, so the active row lands
  // on the first of them.
  const pick = (item: Item) => item === MORE ? setShowAll(true) : props.onPick(item);
  // Right-clicking another workspace offers the switch its click makes.
  const menu = (a: Account) => (el: HTMLElement) => ownMenu(el, () => a.id === props.current ? [] : [{ label: "Open", glyph: ArrowRightLeft, run: () => props.onPick(a) }]);
  let list: HTMLDivElement | undefined;
  const id = `ws-${Math.random().toString(36).slice(2, 8)}`;

  function move(by: number) {
    const n = flat().length;
    if (!n) return;
    const next = Math.min(n - 1, Math.max(0, active() + by));
    setActive(next);
    list?.querySelector(`#${id}-${next}`)?.scrollIntoView?.({ block: "nearest" });
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const item = flat()[active()];
      if (item) pick(item);
    } else if (e.key === "Escape" && query()) {
      // The first Escape clears the search; the next one closes the menu.
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
      setActive(0);
    }
  }

  const row = (a: Account) => (
    <>
      <span class="name" title={props.store.vault?.available ? props.store.vault.pathFor(a.id) || undefined : undefined}>
        <span class="label">{a.name}</span>
        <Show when={a.onboarded === false}><span class="hint">Not set up</span></Show>
        <Show when={props.store.vault?.available && !props.store.vault.pathFor(a.id)}><span class="hint">No folder yet</span></Show>
      </span>
      <Show when={a.id === props.current}><Check size={12} aria-label="Current workspace" /></Show>
    </>
  );

  return (
    <div class="workspace-switcher">
      <Show when={!small()} fallback={
        <div class="workspace-list">
          <For each={[...accounts()].sort((a, b) => Number(b.id === props.current) - Number(a.id === props.current))}>{(a) => (
            <button type="button" ref={menu(a)} aria-current={a.id === props.current ? "true" : undefined} onClick={() => props.onPick(a)}>{row(a)}</button>
          )}</For>
        </div>
      }>
        <SearchField
          class="workspace-filter"
          role="combobox"
          label="Filter workspaces"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={flat().length ? `${id}-${active()}` : undefined}
          placeholder="Find a workspace"
          autocomplete="off"
          value={query()}
          onValue={(words) => { setQuery(words); setActive(0); if (list) list.scrollTop = 0; }}
          on:keydown={keydown}
          ref={(el) => { if (props.focus) queueMicrotask(() => el.focus()); }}
        />
        <div class="workspace-list" id={`${id}-list`} role="listbox" aria-label="Workspaces" ref={list}>
          <For each={groups()}>{(g) => (
            <div role="group" aria-label={g.label ?? "Matches"}>
              <Show when={g.label}><div class="workspace-group group-label" aria-hidden="true">{g.label}</div></Show>
              <For each={g.rows}>{(item) => {
                const at = () => flat().indexOf(item);
                return (
                  <div ref={item === MORE ? undefined : menu(item)} id={`${id}-${at()}`} role="option" aria-selected={at() === active()} class={item === MORE ? "workspace-more" : undefined}
                    aria-current={item !== MORE && item.id === props.current ? "true" : undefined}
                    onPointerMove={() => setActive(at())} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(item)}>
                    {item === MORE ? `Show all ${others().length}` : row(item)}
                  </div>
                );
              }}</For>
            </div>
          )}</For>
        </div>
        <Show when={!flat().length}><div class="workspace-none"><NothingMatches words={query()} /></div></Show>
      </Show>
      {props.children}
    </div>
  );
}

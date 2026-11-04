import { createSignal, createEffect, on, onCleanup, For, Show } from "solid-js";
import { mountScreen } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { SearchResults } from "../types";
import { TaskRow } from "./tasks";
import { fmtRelative } from "../format";

const DEBOUNCE = 250;

// The server's search over pages, tasks, projects and routines; local
// records only cover what the store has synced.
export function Search(props: { store: Store; nav: Nav }) {
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<SearchResults | null>(null);
  const [error, setError] = createSignal("");
  const [searching, setSearching] = createSignal(false);

  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(query, (q) => {
    clearTimeout(timer);
    const mine = ++generation;
    if (!q.trim()) { setResults(null); setError(""); setSearching(false); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      try {
        const next = await props.store.api.search(q.trim());
        if (mine === generation) { setResults(next); setError(""); }
      } catch (e) {
        if (mine === generation) setError((e as Error).message);
      } finally {
        if (mine === generation) setSearching(false);
      }
    }, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });

  const total = () => { const r = results(); return r ? r.pages.length + r.tasks.length + r.projects.length + r.routines.length : 0; };

  return (
    <>
      <header>
        <h1>Search</h1>
      </header>
      <input
        type="search"
        class="search-box"
        placeholder="Search pages, tasks, projects and routines"
        aria-label="Search"
        autocomplete="off"
        value={query()}
        onInput={(e) => setQuery(e.currentTarget.value)}
        ref={(el) => queueMicrotask(() => el.focus())}
      />
      <Show when={error()}><div class="empty">{error()}</div></Show>
      <Show when={results()}>{(r) => (
        <>
          <Show when={total() === 0 && !searching()}><div class="empty">Nothing matches “{r().query}”</div></Show>
          <Show when={r().pages.length}>
            <section class="section">
              <h2>Pages <span class="count">{r().pages.length}</span></h2>
              <For each={r().pages}>{(p) => (
                <a class="page-row" href={`#/page/${p.id}`}>
                  <span class="icon">{p.icon || "▭"}</span>
                  <span class="title">{p.title}</span>
                  <span class="when">{fmtRelative(p.updated_at)}</span>
                </a>
              )}</For>
            </section>
          </Show>
          <Show when={r().tasks.length}>
            <section class="section">
              <h2>Tasks <span class="count">{r().tasks.length}</span></h2>
              <For each={r().tasks}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
            </section>
          </Show>
          <Show when={r().projects.length}>
            <section class="section">
              <h2>Projects</h2>
              <For each={r().projects}>{(p) => (
                <button type="button" class="page-row" onClick={() => props.nav.openTab("tasks/list", { filter: { project_id: p.id } })}>
                  <span class="icon"><span class="dot" style={p.color ? { background: p.color } : undefined} /></span>
                  <span class="title">{p.name}</span>
                </button>
              )}</For>
            </section>
          </Show>
          <Show when={r().routines.length}>
            <section class="section">
              <h2>Routines</h2>
              <For each={r().routines}>{(routine) => (
                <a class="page-row" href={`#/routines/${routine.id}`}>
                  <span class="icon">{routine.icon || "◷"}</span>
                  <span class="title">{routine.name}</span>
                </a>
              )}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={!results() && !error() && !searching()}>
        <div class="empty">Type to search the whole workspace.</div>
      </Show>
    </>
  );
}

export function searchScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Search store={store} nav={nav} />);
}

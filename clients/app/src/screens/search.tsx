import { createSignal, createEffect, on, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Answer, SearchResults } from "../types";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { TaskRow } from "./tasks";
import { fmtRelative } from "../format";
import { render } from "../markdown";

const DEBOUNCE = 250;

// The server's search over pages, tasks, projects and routines; local
// records only cover what the store has synced. Submitting the box asks
// the notes instead, when the workspace has a model key.
export function Search(props: { store: Store; nav: Nav; compact?: boolean }) {
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<SearchResults | null>(null);
  const [error, setError] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [notSetUp, setNotSetUp] = createSignal(false);
  const [localOnly, setLocalOnly] = createSignal(false);
  const store = useStore(props.store);

  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(query, (q) => {
    clearTimeout(timer);
    const mine = ++generation;
    setAnswer(null);
    if (!q.trim()) { setResults(null); setError(""); setSearching(false); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      try {
        const next = await props.store.api.search(q.trim());
        if (mine === generation) { setResults(next); setError(""); setLocalOnly(false); }
      } catch (e) {
        if (mine !== generation) return;
        // The records on this device answer while the server is unreachable.
        if (e instanceof ApiError && e.unreachable) { setResults(props.store.localSearch(q)); setError(""); setLocalOnly(true); }
        else setError((e as Error).message);
      } finally {
        if (mine === generation) setSearching(false);
      }
    }, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });

  async function ask() {
    const q = query().trim();
    if (!q || asking()) return;
    setAsking(true);
    setError("");
    try {
      setAnswer(await props.store.api.ask(q));
    } catch (e) {
      setAnswer(null);
      if (e instanceof ApiError && e.status === 403) setNotSetUp(true);
      else setError((e as Error).message);
    } finally {
      setAsking(false);
    }
  }

  const total = () => { const r = results(); return r ? r.pages.length + r.tasks.length + r.projects.length + r.routines.length : 0; };

  return (
    <>
      <Show when={!props.compact}>
        <header>
          <h1>Search</h1>
        </header>
      </Show>
      <form class="ask-form" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input
          type="search"
          class="search-box"
          placeholder="Search, or ask a question"
          aria-label="Search"
          autocomplete="off"
          maxlength="1000"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <Show when={!notSetUp()}>
          <Button type="submit" variant="outline" disabled={asking() || !query().trim() || store().offline} title={store().offline ? "Asking needs the server" : undefined}>{asking() ? "Asking" : "Ask"}</Button>
        </Show>
      </form>
      <Show when={localOnly() && results()}><p class="empty">Offline: matching what is on this device.</p></Show>
      <Show when={notSetUp()}>
        <p class="empty">Ask is not set up for this workspace. Add a model key under Settings, Ask.</p>
      </Show>
      <Show when={error()}><div class="empty">{error()}</div></Show>
      <Show when={answer()}>{(a) => (
        <>
          <article class="prose ask-answer" innerHTML={render(a().answer)} />
          <Show when={a().sources.length}>
            <section class="section">
              <h2>From</h2>
              <For each={a().sources}>{(p) => (
                <a class="page-row" href={`#/page/${p.id}`}>
                  <span class="icon">{p.icon || "▭"}</span>
                  <span class="title">{p.title}</span>
                </a>
              )}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={results() && !answer()}>{(_) => {
        const r = () => results()!;
        return (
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
        );
      }}</Show>
      <Show when={!results() && !error() && !searching() && !notSetUp()}>
        <div class="empty">Type to search the workspace. Press Enter to ask your notes.</div>
      </Show>
    </>
  );
}

export function searchScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Search store={store} nav={nav} />);
}

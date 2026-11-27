import { createSignal, createEffect, on, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Answer, SearchResults } from "../types";
import { ApiError } from "../api";
import { Button } from "~/ui/button";
import { TaskRow } from "./tasks";
import { draggable } from "../dnd";
import { fmtRelative } from "../format";
import { render } from "../markdown";

const DEBOUNCE = 250;

// The server's search over pages, tasks, projects and routines; local
// records only cover what the store has synced. Enter opens the first
// result; with no result it asks the notes, as the Ask button always does,
// when the workspace has a model key.
export function Search(props: { store: Store; nav: Nav; initial?: string }) {
  const [query, setQuery] = createSignal(props.initial || "");
  const [results, setResults] = createSignal<SearchResults | null>(null);
  const [error, setError] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [notSetUp, setNotSetUp] = createSignal(false);
  const store = useStore(props.store);

  // Enter pressed while the results for the typed text are still on their
  // way: it is acted on when they arrive.
  let entered = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(query, (q) => {
    clearTimeout(timer);
    const mine = ++generation;
    entered = false;
    setAnswer(null);
    if (!q.trim()) { setResults(null); setError(""); setSearching(false); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      try {
        const next = await props.store.search(q.trim());
        if (mine === generation) { setResults(next); setError(""); }
      } catch (e) {
        if (mine !== generation) return;
        // The records on this device answer while the server is unreachable.
        if (e instanceof ApiError && e.unreachable) { setResults(props.store.localSearch(q)); setError(""); }
        else { setResults(null); setError((e as Error).message); entered = false; }
      } finally {
        if (mine === generation) {
          setSearching(false);
          if (entered) { entered = false; enter(); }
        }
      }
    }, DEBOUNCE);
  }));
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

  function enter() {
    if (!query().trim()) return;
    if (searching()) { entered = true; return; }
    const r = results();
    if (!r || total() === 0) { if (!store().offline) ask(); return; }
    if (r.pages[0]) props.nav.page(r.pages[0].id);
    else if (r.tasks[0]) props.nav.task(r.tasks[0].id);
    else if (r.projects[0]) props.nav.open("tasks/list", { filter: { project_id: r.projects[0].id } });
    else props.nav.go(`routines/${r.routines[0].id}`);
  }

  return (
    <>
      <header>
        <h1>Search</h1>
      </header>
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
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); enter(); } }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <Show when={!notSetUp()}>
          <Button type="submit" variant="outline" disabled={asking() || !query().trim() || store().offline} title={store().offline ? "Asking needs the server" : undefined}>{asking() ? "Asking" : "Ask"}</Button>
        </Show>
      </form>
      <Show when={notSetUp()}>
        <p class="empty">Answers in search need a key. Add one under <a href="#/settings/search-answers">Settings, Search answers</a>.</p>
      </Show>
      <Show when={error()}><div class="empty">{error()}</div></Show>
      <Show when={answer()}>{(a) => (
        <>
          <article class="prose ask-answer" innerHTML={render(a().answer, { remoteImages: "drop" })} />
          <Show when={a().sources.length}>
            <section class="section">
              <h2>Sources</h2>
              <For each={a().sources}>{(p) => (
                <a class="page-row" href={`#/page/${p.id}`} {...draggable({ type: "page", page_id: p.id }, p.title)}>
                  <span class="icon">{p.icon || "▭"}</span>
                  <span class="title">{p.title}</span>
                </a>
              )}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={results()}>{(_) => {
        const r = () => results()!;
        return (
          <>
            <Show when={total() === 0 && !searching()}><div class="empty">Nothing matches “{r().query}”</div></Show>
            <Show when={r().pages.length}>
              <section class="section">
                <h2>Pages <span class="count">{r().pages.length}</span></h2>
                <For each={r().pages}>{(p) => (
                  <a class="page-row" href={`#/page/${p.id}`} {...draggable({ type: "page", page_id: p.id }, p.title)}>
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
                <h2>Projects <span class="count">{r().projects.length}</span></h2>
                <For each={r().projects}>{(p) => (
                  <button type="button" class="page-row" onClick={() => props.nav.open("tasks/list", { filter: { project_id: p.id } })} {...draggable({ type: "project", project_id: p.id }, p.name)}>
                    <span class="icon"><span class="dot" style={p.color ? { background: p.color } : undefined} /></span>
                    <span class="title">{p.name}</span>
                  </button>
                )}</For>
              </section>
            </Show>
            <Show when={r().routines.length}>
              <section class="section">
                <h2>Routines <span class="count">{r().routines.length}</span></h2>
                <For each={r().routines}>{(routine) => (
                  <a class="page-row" href={`#/routines/${routine.id}`} {...draggable({ type: "routine", routine_id: routine.id }, routine.name)}>
                    <span class="icon">{routine.icon || "◷"}</span>
                    <span class="title">{routine.name}</span>
                  </a>
                )}</For>
              </section>
            </Show>
          </>
        );
      }}</Show>
    </>
  );
}

export function searchScreen(store: Store, nav: Nav, initial?: string): Screen {
  return mountScreen(() => <Search store={store} nav={nav} initial={initial} />);
}

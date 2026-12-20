import { createSignal, createEffect, createResource, on, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Answer, SearchRecord, SearchResults } from "../types";
import { ApiError } from "../api";
import { errorText } from "../notify";
import { CalendarDays, Circle, CircleCheck, FileText, History, Plus, Repeat, Shapes } from "lucide-solid";
import { Button, buttonVariants } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { FAMILIES, UPDATED, anyFilter, familyWords, filterWords, flipped, updatedWords, type FilterKey, type SearchFilters } from "../search_filters";
import { RecordRow } from "~/ui/record-row";
import { EmptyState } from "~/ui/empty-state";
import { TaskRow } from "./tasks";
import { createListSelection, SelectionSlot } from "../views/selection";
import { LoadState } from "./load_state";
import { draggable } from "../dnd";
import { editedAt, fmtDate, fmtRelative, noteTitle } from "../format";
import { render } from "../markdown_render";
import { noteSearched, recentRecords, searchedRecently } from "../recent";
import { openEvent, openFoundRecord } from "./open_reference";

const DEBOUNCE = 250;

// The Filter choices offered as one tap each while nothing is searched.
const PRESETS: [SearchFilters, FilterKey][] = [
  [{ kind: "pages" }, "kind"],
  [{ status: "open" }, "status"],
  [{ updated: "week" }, "updated"],
  [{ archived: true }, "archived"]
];

const collectionWords = (collection: string) => {
  const words = collection.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// The page's line around the match: the server's, or from the body on this
// device (sealed notes are searched here). Cut as views.rs `snippet` does.
function snippetOf(page: SearchResults["pages"][number], query: string) {
  if (page.snippet || !page.body || !query) return page.snippet ?? "";
  const text = page.body.split(/\s+/).filter(Boolean).join(" ");
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return "";
  const reach = Math.max(0, at - 20);
  const space = text.indexOf(" ", reach);
  const start = reach === 0 || text[reach - 1] === " " || space < 0 || space >= at ? reach : space + 1;
  const end = Math.min(text.length, at + query.length + 80);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

// The line with each place the query occurs in bold.
function Snippet(props: { text: string; query: string }) {
  const parts = () => props.text.split(new RegExp(`(${props.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "i"));
  return <span class="snippet"><For each={parts()}>{(part, i) => (i() % 2 ? <b>{part}</b> : part)}</For></span>;
}

// The chip menu's words for switching a filter to `f`, its opposite.
function oppositeWords(f: SearchFilters, key: FilterKey) {
  if (key === "tag") return `${f.tag!.not ? "Exclude" : "Include"} #${f.tag!.name}`;
  return `Show ${filterWords(f, key).toLowerCase()}`;
}

// The server's search over pages, tasks, projects, routines, events and
// extension records; local records only cover what the store has synced.
// Enter opens the first result. Ask shows only when the workspace has answers on and a key saved.
export function Search(props: { store: Store; nav: Nav; initial?: string | undefined }) {
  const [query, setQuery] = createSignal(props.initial || "");
  const [results, setResults] = createSignal<SearchResults | null>(null);
  const [error, setError] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [filters, setFilters] = createSignal<SearchFilters>({});
  const store = useStore(props.store);
  // Notes and tasks found can be selected several at a time.
  const selection = createListSelection();
  // Fetched again when the server is back after being offline.
  const [askSettings, { refetch: refetchAsk }] = createResource(() => !store().offline || null, () => props.store.api.askSettings().catch(() => null));
  const canAsk = () => !!askSettings()?.ai_enabled && !!askSettings()?.answering;
  // With Use AI on and no model of their own, the member is told where to add one.
  const needsModel = () => !!askSettings()?.ai_enabled && !askSettings()?.answering;
  const tags = () => {
    const names = new Set<string>();
    for (const t of store().tasks.values()) for (const name of t.tags || []) names.add(name);
    for (const p of store().pageList) for (const name of p.tags || []) names.add(name);
    return [...names].filter((name) => !store().heldTags.has(name)).sort((a, b) => a.localeCompare(b));
  };
  const set = (patch: SearchFilters) => setFilters((f) => ({ ...f, ...patch }));
  const drop = (key: FilterKey) => setFilters((f) => { const next = { ...f }; delete next[key]; return next; });
  const active = () => (["kind", "tag", "updated", "status", "archived"] as FilterKey[]).filter((k) => filters()[k] != null);

  // Enter pressed while the results for the typed text are still on their
  // way: it is acted on when they arrive.
  let entered = false;
  let generation = 0;
  // Runs again whichever of search and ask failed last.
  let retry = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on([query, filters], ([q, f]) => {
    clearTimeout(timer);
    const mine = ++generation;
    entered = false;
    setAnswer(null);
    if (!q.trim() && !anyFilter(f)) { setResults(null); setError(""); setSearching(false); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      try {
        const next = await props.store.search(q.trim(), f);
        if (mine === generation) { setResults(next); setError(""); }
      } catch (e) {
        if (mine !== generation) return;
        // The records on this device answer while the server is unreachable.
        if (e instanceof ApiError && e.unreachable) { setResults(props.store.localSearch(q, f)); setError(""); }
        else { setResults(null); retry = () => setFilters((x) => ({ ...x })); setError(errorText(e)); entered = false; }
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
      // Use AI was turned off, or the model removed, since the page opened.
      if (e instanceof ApiError && e.status === 403) refetchAsk();
      else { retry = ask; setError(errorText(e)); }
    } finally {
      setAsking(false);
    }
  }

  const total = () => {
    const r = results();
    return r ? r.pages.length + r.tasks.length + r.projects.length + r.routines.length + r.events.length + r.records.length : 0;
  };
  // The records found, a section per collection, in the order found.
  const recordGroups = () => {
    const groups = new Map<string, SearchRecord[]>();
    for (const rec of results()?.records || []) {
      const key = `${rec.extension_id}/${rec.collection}`;
      groups.set(key, [...(groups.get(key) || []), rec]);
    }
    return [...groups.values()];
  };
  const openFound = (rec: SearchRecord) => openFoundRecord(props.store, props.nav, rec);
  // Nothing typed and no filter: what was opened and searched lately.
  const idle = () => !query().trim() && !anyFilter(filters());
  const recent = () => { store(); return idle() ? recentRecords(props.store) : []; };
  const searches = () => (idle() ? searchedRecently(props.store) : []);

  function enter() {
    if (!query().trim()) return;
    if (searching()) { entered = true; return; }
    const r = results();
    if (!r || total() === 0) return;
    noteSearched(props.store, query());
    if (r.pages[0]) props.nav.page(r.pages[0].id);
    else if (r.tasks[0]) props.nav.task(r.tasks[0].id);
    else if (r.projects[0]) props.nav.open("tasks/list", { filter: { project_id: r.projects[0].id } });
    else if (r.routines[0]) props.nav.go(`routines/${r.routines[0].id}`);
    else if (r.events[0]) openEvent(props.store, props.nav, r.events[0]);
    else openFound(r.records[0]!);
  }

  return (
    <>
      <header class="repeats-bar">
        <h1>Search</h1>
      </header>
      <form class="ask-form" onSubmit={(e) => { e.preventDefault(); if (canAsk()) ask(); }}>
        <input
          type="search"
          class="search-box"
          enterkeyhint="search"
          placeholder="Search"
          aria-label="Search"
          autocomplete="off"
          maxlength="1000"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); enter(); } }}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <Show when={canAsk()}>
          <Button type="submit" variant="outline" disabled={asking() || !query().trim() || store().offline} title={store().offline ? "Needs a connection" : undefined}>{asking() ? "Asking" : "Ask"}</Button>
        </Show>
      </form>
      <div class="search-filters" role="group" aria-label="Filters">
        <Show when={idle()}>
          <For each={PRESETS}>{([preset, key]) => <Chip size="md" onClick={() => setFilters(preset)}>{filterWords(preset, key)}</Chip>}</For>
        </Show>
        <For each={active()}>{(key) => (
          <Chip size="md" removable removeLabel={`Remove ${filterWords(filters(), key)}`} onRemove={() => drop(key)}>
            <Show when={flipped(filters(), key)} fallback={filterWords(filters(), key)}>{(opposite) => (
              <DropdownMenu>
                <DropdownMenuTrigger as="button" type="button" class="search-chip-words">{filterWords(filters(), key)}</DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem onSelect={() => setFilters(opposite())}>{oppositeWords(opposite(), key)}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}</Show>
          </Chip>
        )}</For>
        <DropdownMenu>
          <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })}><Plus size={14} />Filter</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub gutter={4}>
              <DropdownMenuSubTrigger>Type</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <For each={FAMILIES}>{(kind) => <DropdownMenuItem onSelect={() => set({ kind })}>{familyWords(kind)}</DropdownMenuItem>}</For>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <Show when={tags().length}>
              <DropdownMenuSub gutter={4}>
                <DropdownMenuSubTrigger>Tag</DropdownMenuSubTrigger>
                <DropdownMenuSubContent class="max-h-[50vh] overflow-y-auto">
                  <For each={tags()}>{(name) => <DropdownMenuItem onSelect={() => set({ tag: { name, not: false } })}>#{name}</DropdownMenuItem>}</For>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </Show>
            <DropdownMenuSub gutter={4}>
              <DropdownMenuSubTrigger>Changed</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <For each={UPDATED}>{(updated) => <DropdownMenuItem onSelect={() => set({ updated })}>{updatedWords(updated)}</DropdownMenuItem>}</For>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub gutter={4}>
              <DropdownMenuSubTrigger>Task status</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onSelect={() => set({ status: "open" })}>Open tasks</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => set({ status: "done" })}>Done tasks</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem onSelect={() => set({ archived: true })}>Archived</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Show when={needsModel() && query().trim()}>
        <p class="hint">Set up a model to get answers. <a href="#/settings/models-and-tools/models">Settings, Models</a></p>
      </Show>
      <Show when={error()}><LoadState error={error()} retry={() => retry()} /></Show>
      <Show when={answer()}>{(a) => (
        <>
          <article class="prose ask-answer" innerHTML={render(a().answer, { remoteImages: "drop", dates: true })} />
          <Show when={a().sources.length}>
            <section class="section">
              <h2>Sources</h2>
              <For each={a().sources}>{(p) => (
                <RecordRow href={`#/page/${p.id}`} icon={FileText} glyph={p.icon || undefined} title={noteTitle(p)} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))} />
              )}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={recent().length}>
        <section class="section">
          <h2>Recent</h2>
          <For each={recent()}>{(row) => (row.kind === "page"
            ? <RecordRow href={`#/page/${row.page.id}`} icon={FileText} glyph={row.page.icon || undefined} title={noteTitle(row.page)} when={fmtRelative(editedAt(row.page), "short")} {...draggable({ type: "page", page_id: row.page.id }, noteTitle(row.page))} />
            : <RecordRow onClick={() => props.nav.task(row.task.id)} icon={row.task.status === "done" ? CircleCheck : Circle} title={row.task.title} />
          )}</For>
        </section>
      </Show>
      <Show when={searches().length}>
        <section class="section">
          <h2>Searches</h2>
          <For each={searches()}>{(q) => <RecordRow onClick={() => setQuery(q)} icon={History} title={q} />}</For>
        </section>
      </Show>
      <Show when={results()}>{(_) => {
        const r = () => results()!;
        return (
          // A result opened from here makes its query one of the recent searches.
          <div class="search-results" ref={selection.attach} onClick={() => noteSearched(props.store, r().query)}>
            <Show when={total() === 0 && !searching()}><EmptyState title={r().query ? `Nothing matches “${r().query}”` : "Nothing matches these filters"} /></Show>
            <Show when={r().pages.length}>
              <section class="section">
                <h2>Notes <span class="count">{r().pages.length}</span></h2>
                <For each={r().pages}>{(p) => (
                  <RecordRow href={`#/page/${p.id}`} icon={FileText} glyph={p.icon || undefined} when={fmtRelative(editedAt(p), "short")} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))}
                    title={<Show when={snippetOf(p, r().query)} fallback={noteTitle(p)}>{(line) => <><span class="name">{noteTitle(p)}</span><Snippet text={line()} query={r().query} /></>}</Show>} />
                )}</For>
              </section>
            </Show>
            <Show when={r().tasks.length}>
              <section class="section">
                <h2>Tasks <span class="count">{r().tasks.length}</span></h2>
                <For each={r().tasks}>{(t) => (
                  <>
                    {/* The task's record menu, with its Select, for a right-click or a finger's hold. */}
                    <div style={{ display: "contents" }} data-ref={`task:${t.id}`}><TaskRow store={props.store} task={t} showDue showParent /></div>
                    <Show when={t.snippet}>{(line) => <p class="task-snippet"><Snippet text={line()} query={r().query} /></p>}</Show>
                  </>
                )}</For>
              </section>
            </Show>
            <Show when={r().projects.length}>
              <section class="section">
                <h2>Projects <span class="count">{r().projects.length}</span></h2>
                <For each={r().projects}>{(p) => (
                  <RecordRow
                    onClick={() => props.nav.open("tasks/list", { filter: { project_id: p.id } })}
                    glyph={<span class={p.color ? `dot c-${p.color}` : "dot"} />}
                    title={p.name}
                    {...draggable({ type: "project", project_id: p.id }, p.name)}
                  />
                )}</For>
              </section>
            </Show>
            <Show when={r().routines.length}>
              <section class="section">
                <h2>Routines <span class="count">{r().routines.length}</span></h2>
                <For each={r().routines}>{(routine) => (
                  <RecordRow href={`#/routines/${routine.id}`} icon={Repeat} glyph={routine.icon || undefined} title={routine.name} {...draggable({ type: "routine", routine_id: routine.id }, routine.name)} />
                )}</For>
              </section>
            </Show>
            <Show when={r().events.length}>
              <section class="section">
                <h2>Events <span class="count">{r().events.length}</span></h2>
                <For each={r().events}>{(e) => (
                  <RecordRow onClick={() => openEvent(props.store, props.nav, e)} icon={CalendarDays} title={e.title} when={fmtDate(new Date(e.starts_at))} />
                )}</For>
              </section>
            </Show>
            <For each={recordGroups()}>{(group) => (
              <section class="section">
                <h2>{collectionWords(group[0]!.collection)} <span class="count">{group.length}</span></h2>
                <For each={group}>{(rec) => <RecordRow onClick={() => openFound(rec)} icon={Shapes} title={rec.title} when={fmtRelative(rec.updated_at)} />}</For>
              </section>
            )}</For>
          </div>
        );
      }}</Show>
      <SelectionSlot list={selection} store={props.store} />
    </>
  );
}

export function searchScreen(store: Store, nav: Nav, initial?: string): Screen {
  return mountScreen(() => <Search store={store} nav={nav} initial={initial} />);
}

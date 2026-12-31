import { createSignal, createEffect, createResource, on, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Answer, SearchRecord, SearchResults } from "../types";
import { ApiError } from "../api";
import { errorText, undoNote } from "../notify";
import { BookOpen, CalendarDays, Circle, FilePlus, FileText, History, MessageCircleQuestion, MessageSquare, Plus, Repeat, Shapes, User, X } from "lucide-solid";
import { taskGlyph } from "./palette";
import { Button, buttonVariants } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { FAMILIES, UPDATED, anyFilter, familyWords, filterWords, flipped, updatedWords, type FilterKey, type SearchFilters } from "../search_filters";
import { IconButton } from "~/ui/icon-button";
import { RecordRow } from "~/ui/record-row";
import { NothingMatches } from "~/ui/empty-state";
import { Snippet, snippetOf } from "~/ui/snippet";
import { TaskRow } from "./task_row";
import { createListSelection, SelectionSlot } from "../views/selection";
import { LoadState } from "./load_state";
import { draggable } from "../dnd";
import { editedAt, fmtDate, fmtRelative, noteTitle } from "../format";
import { render } from "../markdown_render";
import { recentRecords } from "../recent";
import { dropUnanswered, noteSearched, noteUnanswered, searchedRecently, unansweredQuestions } from "../searches";
import { linkedPeople, type LinkedPerson } from "../linked_people";
import { viewRoute } from "./routes";
import { openEvent, openFoundRecord, openMessage, openSource } from "./open_reference";
import { oneForSaved } from "../saved_search";

const DEBOUNCE = 250;
// The longest title the server takes.
const TITLE_MAX = 200;

// The Filter choices offered as one tap each while nothing is searched.
const PRESETS: [SearchFilters, FilterKey][] = [
  [{ kind: "pages" }, "kind"],
  [{ status: "open" }, "status"],
  [{ updated: "week" }, "updated"],
  [{ archived: true }, "archived"]
];

// When the newest counted reply to each question was asked. Kept past the
// screen: a reply can come after it closed and the question was asked again.
// Dropped with the workspace or session, whose late replies count for nothing.
const counted = new WeakMap<Store, Map<string, number>>();
let asks = 0;

function count(store: Store, key: string, ask: number) {
  const replies = counted.get(store) ?? new Map<string, number>();
  if (!replies.size) {
    counted.set(store, replies);
    const generation = store.generation;
    const forget = () => {
      if (!store.stale(generation)) return;
      replies.clear();
      store.removeEventListener("change", forget);
    };
    store.addEventListener("change", forget);
  }
  replies.set(key, ask);
}

const collectionWords = (collection: string) => {
  const words = collection.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

// The chip menu's words for switching a filter to `f`, its opposite.
function oppositeWords(f: SearchFilters, key: FilterKey) {
  if (key === "tag") return `${f.tag!.not ? "Exclude" : "Include"} #${f.tag!.name}`;
  return `Show ${filterWords(f, key).toLowerCase()}`;
}

// The server's search over pages, tasks, projects, routines, events,
// extension records and messages in channels; local records only cover what the store has synced.
// Enter opens the first result, or asks when there is none. Ask shows only when the workspace has answers on and a key saved.
export function Search(props: { store: Store; nav: Nav; initial?: string | undefined }) {
  const [query, setQuery] = createSignal(props.initial || "");
  const [results, setResults] = createSignal<SearchResults | null>(null);
  const [error, setError] = createSignal("");
  const [searching, setSearching] = createSignal(false);
  const [answer, setAnswer] = createSignal<Answer | null>(null);
  const [people, setPeople] = createSignal<LinkedPerson[]>([]);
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
  // way: it is acted on when they arrive. "held" when only a held key's repeats came.
  let entered: "" | "held" | "pressed" = "";
  // A second or held Enter on a question lands in the box, and must not open
  // a note over its answer.
  let askedAgain = false;
  // The question that failed last, which Enter asks again.
  let failed = "";
  // The results shown came from this device because the server didn't answer.
  let onDevice = false;
  let generation = 0;
  // Runs again whichever of search and ask failed last.
  let retry = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on([query, filters], ([q, f]) => {
    clearTimeout(timer);
    const mine = ++generation;
    entered = "";
    askedAgain = false;
    failed = "";
    onDevice = false;
    setAnswer(null);
    if (!q.trim() && !anyFilter(f)) { setResults(null); setError(""); setSearching(false); return; }
    setSearching(true);
    timer = setTimeout(async () => {
      try {
        const next = await oneForSaved(props.store, await props.store.search(q.trim(), f));
        if (mine === generation) { setResults(next); setError(""); }
      } catch (e) {
        if (mine !== generation) return;
        // The records on this device answer while the server is unreachable.
        if (e instanceof ApiError && e.unreachable) {
          await import("../saved_offline").then((m) => m.openTexts(props.store)).catch(() => {});
          const next = await oneForSaved(props.store, props.store.localSearch(q, f));
          if (mine === generation) { onDevice = true; setResults(next); setError(""); }
        } else { setResults(null); retry = () => setFilters((x) => ({ ...x })); setError(errorText(e)); entered = ""; }
      } finally {
        if (mine === generation) {
          setSearching(false);
          if (entered) { const held = entered === "held"; entered = ""; enter(held); }
        }
      }
    }, DEBOUNCE);
  }));
  onCleanup(() => { clearTimeout(timer); generation++; });

  // The newest question's answer is the one shown. An older one still counts
  // for the unanswered questions.
  let asked = 0;
  let box!: HTMLInputElement;
  async function ask(q: string) {
    if (!q) return;
    const mine = (asked = ++asks);
    const key = q.toLowerCase();
    const generation = props.store.generation;
    const moved = () => props.store.stale(generation);
    setAsking(true);
    failed = "";
    setError("");
    let reply: Answer;
    try {
      reply = await props.store.api.ask(q).catch((e) => {
        // Nothing matched.
        if (e instanceof ApiError && (e.data as Partial<Answer> | null)?.unanswered) return { answer: e.message, sources: [], unanswered: true };
        throw e;
      });
      if (moved()) return;
      if (mine < (counted.get(props.store)?.get(key) ?? 0)) return;
      count(props.store, key, mine);
      if (reply.unanswered) noteUnanswered(props.store, q);
      else dropUnanswered(props.store, q);
      if (mine !== asked) return;
      setPeople([]);
      setAnswer(reply);
    } catch (e) {
      if (moved() || mine !== asked) return;
      setAnswer(null);
      // Use AI was turned off, or the model removed, since the page opened.
      if (e instanceof ApiError && e.status === 403) refetchAsk();
      else { failed = q; retry = () => ask(q); setError(errorText(e)); }
      return;
    } finally {
      if (mine === asked) setAsking(false);
    }
    if (!reply.unanswered) return;
    const found = await linkedPeople(props.store, q, reply.sources.filter((p) => p.type === "note").map((p) => p.id)).catch(() => []);
    if (!moved() && answer() === reply) setPeople(found);
  }

  // A press with the keyboard has no click count. Only then: on touch, focus
  // in the box would open the keyboard.
  const focusBox = (e: MouseEvent) => { if (e.detail === 0) box.focus(); };
  function askAgain(q: string, e: MouseEvent) {
    setQuery(q);
    askedAgain = true;
    focusBox(e);
    ask(q);
  }
  function removeQuestion(q: string, e: MouseEvent) {
    const counts = () => counted.get(props.store)?.get(q.toLowerCase());
    const remove = () => ({ putBack: dropUnanswered(props.store, q), at: counts() });
    let removed = remove();
    if (!questions().length) focusBox(e);
    // A reply since then has listed the question again or answered it.
    undoNote("Removed the question", () => { if (counts() === removed.at) removed.putBack(); }, () => { removed = remove(); });
  }
  // A question too long for a title is kept whole in the note.
  function noteFrom(q: string) {
    const title = [...q].slice(0, TITLE_MAX).join("");
    props.nav.page(props.store.createPage(title, title === q ? "" : `${q}\n`).id);
  }

  const total = () => {
    const r = results();
    return r ? r.pages.length + r.tasks.length + r.projects.length + r.routines.length + r.events.length + r.records.length + (r.messages?.length ?? 0) : 0;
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
  const questions = () => (idle() ? unansweredQuestions(props.store) : []);

  function enter(held = false) {
    const typed = query().trim();
    if (!typed) return;
    if (failed === typed) {
      // A held Enter would spend the member's model key on each repeat.
      if (held) return;
      askedAgain = true;
      ask(typed);
      return;
    }
    if (askedAgain) return;
    if (searching()) { entered = held ? entered || "held" : "pressed"; return; }
    const r = results();
    if (!r) return;
    if (total() === 0) {
      // Also the repeats of an Enter pressed elsewhere, such as in the palette.
      if (!held && !onDevice && canAsk() && !store().offline && !asking() && !answer()) ask(typed);
      return;
    }
    noteSearched(props.store, query());
    if (r.pages[0]) props.nav.page(r.pages[0].id);
    else if (r.tasks[0]) props.nav.task(r.tasks[0].id);
    else if (r.projects[0]) props.nav.open("tasks/list", { filter: { project_id: r.projects[0].id } });
    else if (r.routines[0]) props.nav.go(`routines/${r.routines[0].id}`);
    else if (r.events[0]) openEvent(props.store, props.nav, r.events[0]);
    else if (r.records[0]) openFound(r.records[0]);
    else openMessage(props.nav, r.messages![0]!);
  }

  return (
    <>
      <header class="repeats-bar">
        <h1>Search</h1>
      </header>
      <form class="ask-form" onSubmit={(e) => { e.preventDefault(); if (canAsk() && !asking()) ask(query().trim()); }}>
        <input
          type="search"
          class="search-box"
          enterkeyhint="search"
          placeholder="Search"
          aria-label="Search"
          autocomplete="off"
          maxlength="1000"
          dir="auto"
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); enter(e.repeat); } }}
          ref={(el) => { box = el; queueMicrotask(() => el.focus()); }}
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
          <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })}><Plus size={16} />Filter</DropdownMenuTrigger>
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
          <article class="prose ask-answer" dir="auto" innerHTML={render(a().answer, { remoteImages: "drop", dates: true, cited: a().sources })} />
          <Show when={a().sources.length}>
            <section class="section">
              <h2>{a().unanswered ? "Closest matches" : "Sources"}</h2>
              <For each={a().sources}>{(p) => (p.type === "note"
                ? <RecordRow href={`#/page/${p.id}`} icon={FileText} glyph={p.icon || undefined} title={noteTitle(p)} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))} />
                : <RecordRow onClick={() => openSource(props.store, props.nav, p)} icon={p.type === "event" ? CalendarDays : Circle} title={p.title} />
              )}</For>
            </section>
          </Show>
          <Show when={people().length}>
            <section class="section">
              <h2>Linked people</h2>
              <For each={people()}>{(p) => <RecordRow href={`#/${viewRoute("people", "people", p.id)}`} icon={User} title={<span class="name" dir="auto">{p.name}</span>} />}</For>
            </section>
          </Show>
        </>
      )}</Show>
      <Show when={recent().length}>
        <section class="section">
          <h2>Recent</h2>
          <For each={recent()}>{(row) => (row.kind === "page"
            ? <RecordRow href={`#/page/${row.page.id}`} icon={FileText} glyph={row.page.icon || undefined} title={noteTitle(row.page)} when={fmtRelative(editedAt(row.page), "short")} {...draggable({ type: "page", page_id: row.page.id }, noteTitle(row.page))} />
            : <RecordRow onClick={() => props.nav.task(row.task.id)} icon={taskGlyph(row.task)} title={row.task.title} />
          )}</For>
        </section>
      </Show>
      <Show when={searches().length}>
        <section class="section">
          <h2>Searches</h2>
          <For each={searches()}>{(q) => <RecordRow onClick={() => setQuery(q)} icon={History} title={q} />}</For>
        </section>
      </Show>
      <Show when={questions().length}>
        <section class="section">
          <h2>Unanswered</h2>
          <For each={questions()}>{(q, i) => {
            const title = () => <span class="name" dir="auto">{q}</span>;
            return (
              // By its place, so that focus goes to the next row once this one is removed (focus_return.ts).
              <div class="question-row" data-focus-key={`unanswered:${i()}`}>
                <Show when={canAsk() && !store().offline} fallback={<RecordRow icon={MessageCircleQuestion} title={title()} />}>
                  <RecordRow onClick={(e) => askAgain(q, e)} icon={MessageCircleQuestion} title={title()} />
                </Show>
                <IconButton label={`Start a note: ${q}`} title="Start a note" onClick={() => noteFrom(q)}><FilePlus size={16} /></IconButton>
                <IconButton class="question-remove" label={`Remove: ${q}`} title="Remove" onClick={(e) => removeQuestion(q, e)}><X size={16} /></IconButton>
              </div>
            );
          }}</For>
        </section>
      </Show>
      <Show when={results()}>{(_) => {
        const r = () => results()!;
        return (
          // A result opened from here makes its query one of the recent searches.
          <div class="search-results" ref={selection.attach} onClick={() => noteSearched(props.store, r().query)}>
            <Show when={total() === 0 && !searching() && !answer()}><NothingMatches words={r().query} filters={anyFilter(filters())} /></Show>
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
                <h2>{group[0]!.extension_id === "saved" ? "Saved" : collectionWords(group[0]!.collection)} <span class="count">{group.length}</span></h2>
                <For each={group}>{(rec) => (
                  <RecordRow onClick={() => openFound(rec)} icon={rec.extension_id === "saved" ? BookOpen : Shapes} when={fmtRelative(rec.updated_at)}
                    title={<Show when={rec.note && snippetOf(rec.note, r().query)} fallback={rec.title}>{(line) => <><span class="name">{rec.title}</span><Snippet text={line()} query={r().query} /></>}</Show>} />
                )}</For>
              </section>
            )}</For>
            <Show when={r().messages?.length}>
              <section class="section">
                <h2>Messages <span class="count">{r().messages!.length}</span></h2>
                <For each={r().messages}>{(m) => (
                  <RecordRow onClick={() => openMessage(props.nav, m)} icon={MessageSquare} when={fmtDate(new Date(m.at))}
                    title={<><span class="name">{m.author.name} in {m.channel_name}</span><Snippet text={m.snippet} query={r().query} /></>} />
                )}</For>
              </section>
            </Show>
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

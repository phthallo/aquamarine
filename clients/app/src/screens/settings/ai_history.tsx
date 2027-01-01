import { createEffect, createSignal, For, Show } from "solid-js";
import { Maximize2 } from "lucide-solid";
import type { Store } from "../../store";
import type { AiAction, AiConversation, AiRun } from "../../types";
import { attempt, notice, noticePartly } from "../../notify";
import { useStore } from "../../solid";
import { fmtDate, fmtTime, isoDate, workspaceDate, workspaceToday } from "../../format";
import { confirm } from "../confirm";
import { AiRunView } from "../ai_bar";
import type { Nav } from "../shell";
import { LoadState, MoreMenu, PAGE_SIZE, useLoad, usePaging } from "./row";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { Facts } from "~/ui/facts";
import { undoOne } from "~/ui/proposal-row";
import { SearchField } from "~/ui/search-field";
import { addDays } from "../../calendar";

// Past this many conversations, a search box filters them by what was asked.
const SEARCH_FROM = 10;

// The user's past AI conversations, newest first; one opens to show every
// message and what became of its changes. `run`: the run to open on.
export function AiHistory(props: { store: Store; run?: string | undefined; nav?: Nav | undefined }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  const { value: loaded, setValue: setList, error, load } = useLoad(() => api().aiConversations());
  const list = () => loaded() ?? [];
  const [query, setQuery] = createSignal("");
  const found = () => {
    const words = query().trim().toLowerCase();
    return words ? list().filter((c) => c.prompt.toLowerCase().includes(words)) : list();
  };
  const paging = usePaging(found);
  const [open, setOpen] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<AiRun[]>([]);

  // The messages with those just before them, which a long conversation leaves out at first.
  const withEarlier = async ([first, ...rest]: AiRun[]) => {
    const { earlier: _, ...run } = first!;
    return [...await api().aiConversation(run.conversation_id, run.id), run, ...rest];
  };

  let root!: HTMLDivElement;
  const landOn = (run: string) => attempt(async () => {
    let thread = await api().aiConversation(run);
    const id = thread[0]!.conversation_id;
    // The list holds the latest conversations only.
    if (!list().some((c) => c.id === id)) {
      const { actions: _, ...first } = thread.find((r) => r.id === id) ?? await api().aiRunStatus(id);
      setList([...list(), { ...first, runs: thread.length + (thread[0]!.earlier ?? 0) }]);
    }
    while (thread[0]!.earlier && !thread.some((r) => r.id === run)) thread = await withEarlier(thread);
    setRuns(thread);
    paging.setPage(Math.floor(list().findIndex((c) => c.id === id) / PAGE_SIZE));
    setOpen(id);
    requestAnimationFrame(() => {
      const shown = root.querySelectorAll<HTMLElement>(".ai-history-thread > .ai-run")[thread.findIndex((r) => r.id === run)];
      shown?.scrollIntoView?.({ block: "start" });
      shown?.querySelector<HTMLElement>(".run-failure summary")?.focus({ preventScroll: true });
    });
  });
  let landed = false;
  createEffect(() => {
    if (landed || !props.run || !loaded()) return;
    landed = true;
    void landOn(props.run);
  });

  async function toggle(c: AiConversation) {
    if (open() === c.id) return setOpen(null);
    if (await attempt(async () => setRuns(await api().aiConversation(c.id)))) setOpen(c.id);
  }
  async function openInChat(c: AiConversation) {
    await attempt(async () => {
      const thread = await props.store.ai.fromHistory(c.conversation_id);
      if (thread === null) {
        setList(list().filter((x) => x.id !== c.id));
        notice({ text: "The conversation was deleted." });
      } else if (thread) props.nav?.aiThread?.(thread);
    });
  }
  async function remove(c: AiConversation) {
    if (!(await confirm("Delete this conversation?", { body: "Changes you accepted stay.", action: "Delete", danger: true }))) return;
    if (!(await attempt(() => api().deleteAiConversation(c.id)))) return;
    setList(list().filter((x) => x.id !== c.id));
    props.store.ai.forget(c.conversation_id);
  }
  // The server answers the action as it now stands; the records it changed
  // arrive with the next sync.
  async function undo(action: AiAction) {
    const done = await attempt(async () => {
      await undoOne(props.store, action.id);
      const now = props.store.ai.latest(action);
      noticePartly([now]);
      setRuns(runs().map((r) => ({ ...r, actions: r.actions.map((a) => (a.id === now.id ? now : a)) })));
      // The open row's counts move with it.
      const counts = (c: AiConversation) => ({ ...c.outcomes, [action.status]: (c.outcomes?.[action.status] ?? 1) - 1, [now.status]: (c.outcomes?.[now.status] ?? 0) + 1 });
      setList(list().map((c) => (c.id === open() ? { ...c, outcomes: counts(c) } : c)));
    });
    if (done) void props.store.sync();
  }
  // A row's day shows once, as a heading above the first row of that day.
  const day = (at: string) => {
    const date = workspaceDate(at), day = isoDate(date), today = workspaceToday();
    return day === today ? "Today" : day === addDays(today, -1) ? "Yesterday" : fmtDate(date);
  };
  const facts = (c: AiConversation) => {
    const counts = c.outcomes ?? {};
    const made = counts.applied ?? 0;
    return [
      counts.proposed && `${counts.proposed} to review`,
      made > 0 && `${made} ${made === 1 ? "change" : "changes"} made`,
      counts.failed && `${counts.failed} ${counts.failed === 1 ? "change" : "changes"} failed`,
      counts.undone && `${counts.undone} undone`,
      counts.rejected && `${counts.rejected} dismissed`,
      counts.kept && `${counts.kept} kept`,
      counts.sent && `${counts.sent} ${counts.sent === 1 ? "notification" : "notifications"} sent`
    ];
  };

  return (
    <div class="group ai-history" ref={root}>
      <Show when={!loaded()}><LoadState error={error()} retry={load} /></Show>
      <Show when={list().length} fallback={<Show when={loaded()}><EmptyState size="line" title="No conversations yet" /></Show>}>
        <Show when={list().length > SEARCH_FROM}>
          <SearchField class="history-search" label="Search conversations" placeholder="Search conversations" value={query()} onValue={(words) => { setQuery(words); paging.setPage(0); }} />
        </Show>
        <Show when={!found().length}><NothingMatches words={query()} /></Show>
        <For each={paging.shown()}>{(c, i) => (
          <>
            <Show when={i() === 0 || day(paging.shown()[i() - 1].created_at) !== day(c.created_at)}>
              <h3>{day(c.created_at)}</h3>
            </Show>
            <div class="history-row">
              <button type="button" class="history-open" aria-expanded={open() === c.id} onClick={() => toggle(c)}>
                <span class="history-prompt">{c.prompt}</span>
                <span class="hint history-time">{fmtTime(c.created_at, props.store.timeFormat)}</span>
                <Show when={facts(c).some(Boolean)}><span class="hint" data-asks={c.outcomes?.proposed ? "" : undefined}><Facts of={facts(c)} /></span></Show>
                <Show when={c.failed}><span class="history-failed">Failed</span></Show>
              </button>
              <MoreMenu label="Conversation actions" actions={[store().aiEnabled && !!props.nav?.aiThread && !c.background && { label: "Open in AI chat", glyph: Maximize2, run: () => void openInChat(c) }, { label: "Delete", run: () => remove(c) }]} />
            </div>
            <Show when={open() === c.id}>
              <div class="ai-history-thread"><Show when={runs()[0]?.earlier}>{(n) => <button type="button" class="ai-earlier" onClick={() => void attempt(async () => setRuns(await withEarlier(runs())))}>{n()} earlier</button>}</Show><For each={runs()}>{(run) => <AiRunView run={run} store={props.store} onUndo={undo} />}</For></div>
            </Show>
          </>
        )}</For>
        {paging.pager("Conversations")}
      </Show>
      <p class="hint">Workflow runs are in <a href="#/workflows?tab=runs">Workflows and agents</a>.</p>
    </div>
  );
}

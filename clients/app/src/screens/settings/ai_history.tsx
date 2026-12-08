import { createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiAction, AiConversation, AiRun } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtDate, fmtTime } from "../../format";
import { confirm } from "../confirm";
import { AiRunView } from "../ai_bar";
import { LoadState, MoreMenu, Row, useLoad, usePaging } from "./row";

// The user's past AI conversations, newest first; one opens to show every
// message and what became of its changes.
export function AiHistory(props: { store: Store }) {
  const api = () => props.store.api;
  const { value: loaded, setValue: setList, error, load } = useLoad(() => api().aiConversations());
  const list = () => loaded() ?? [];
  const paging = usePaging(list);
  const [open, setOpen] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<AiRun[]>([]);

  async function toggle(c: AiConversation) {
    if (open() === c.id) return setOpen(null);
    if (await attempt(async () => setRuns(await api().aiConversation(c.id)))) setOpen(c.id);
  }
  async function remove(c: AiConversation) {
    if (!(await confirm("Delete this conversation?", { body: "Changes you accepted stay.", action: "Delete", danger: true }))) return;
    if (await attempt(() => api().deleteAiConversation(c.id))) setList(list().filter((x) => x.id !== c.id));
  }
  // The server answers the action as it now stands; the records it changed
  // arrive with the next sync.
  async function undo(action: AiAction) {
    const done = await attempt(async () => {
      const now = await api().undoAiAction(action.id);
      setRuns(runs().map((r) => ({ ...r, actions: r.actions.map((a) => (a.id === now.id ? now : a)) })));
    });
    if (done) void props.store.sync();
  }
  const when = (at: string) => `${fmtDate(new Date(at))} ${fmtTime(at, props.store.timeFormat)}`;

  return (
    <div class="group ai-history">
      <h2>History</h2>
      <Show when={!loaded()}><LoadState error={error()} retry={load} /></Show>
      <Show when={list().length} fallback={<Show when={loaded()}><p class="muted">No conversations yet</p></Show>}>
        <For each={paging.shown()}>{(c) => (
          <>
            <Row label={c.prompt} hint={`${when(c.created_at)}${c.runs > 1 ? ` · ${c.runs} messages` : ""}`}>
              <div class="row">
                <Button size="sm" variant="outline" aria-expanded={open() === c.id} onClick={() => toggle(c)}>{open() === c.id ? "Hide" : "Show"}</Button>
                <MoreMenu label="Conversation actions" actions={[{ label: "Delete", run: () => remove(c) }]} />
              </div>
            </Row>
            <Show when={open() === c.id}>
              <div class="ai-history-thread"><For each={runs()}>{(run) => <AiRunView run={run} onUndo={undo} />}</For></div>
            </Show>
          </>
        )}</For>
        {paging.pager("Conversations")}
      </Show>
    </div>
  );
}

import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { ChevronDown } from "lucide-solid";
import { ApiError } from "../../api";
import { noteTitle } from "../../format";
import { attempt, errorText, notice } from "../../notify";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { AgentInstructionsPanel } from "../../types";
import { Button } from "~/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { SearchList } from "~/ui/search-list";
import { LoadState, Row } from "./row";

const NAME = "Agent instructions";
const STATES: Record<AgentInstructionsPanel["state"], string> = {
  none: "", encrypted: "Encrypted notes are not sent", archived: "Archived", empty: "Empty", not_approved: "Not approved", changed: "Changed", approved: "Approved"
};

// The note whose text goes to the member's outside agents. The text shown is
// the server's own block, whole and as plain text, and Approve names it by its
// digest: what is on the screen here is what gets approved. So only the member's
// own press or choice puts another text there, never an answer to a refresh.
export function AgentInstructions(props: { store: Store }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  const [panel, setPanel] = createSignal<AgentInstructionsPanel | null>(null);
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let shownAt = 0;
  let outdated = false;
  let closed = false;
  onCleanup(() => { closed = true; });
  const show = (next: AgentInstructionsPanel) => {
    if (next.digest !== panel()?.digest) shownAt = performance.now();
    outdated = false;
    setPanel(next);
  };
  // With the old digest kept, the next press is answered 409 with the new text.
  // An emptied or archived note is kept too: it could come back with another text.
  const keep = (next: AgentInstructionsPanel) => {
    const old = panel();
    if (!old?.digest || !next.note || next.digest === old.digest) return show(next);
    if (old.state === "approved") setPanel({ ...old, state: "changed" });
    if (!outdated && !closed) notice({ kind: "warning", text: "The text changed. Check it again." });
    outdated = true;
  };
  // One request at a time, so an older answer never replaces a newer one.
  let last: Promise<unknown> = Promise.resolve();
  const ask = (request: () => Promise<AgentInstructionsPanel>, take = keep) => {
    const answer = last.then(request).then(take);
    last = answer.catch(() => {});
    return answer;
  };
  const load = () => {
    setError(null);
    ask(() => api().agentInstructions()).catch((e) => { if (!panel()) setError(errorText(e)); });
  };
  onMount(load);
  const version = createMemo(() => {
    const note = panel()?.note, page = note && store().pages.get(note);
    return page ? `${note} ${page.updated_at} ${page.archived_at}` : note;
  });
  createEffect(on(version, load, { defer: true }));

  const choose = (note: string) => { setOpen(false); void attempt(() => ask(() => api().chooseAgentInstructions(note ? props.store.serverId(note) : null), show)); };
  const approve = () => {
    // The second click of a double click, on a text that has only just appeared.
    if (performance.now() - shownAt < 500) return;
    // Read at the press: an answer that is on its way may bring another text.
    const shown = panel()!.digest!;
    return attempt(() => ask(() => api().approveAgentInstructions(shown)).catch((e) => {
      if (!(e instanceof ApiError && e.status === 409 && e.data?.state)) throw e;
      show(e.data);
      notice({ kind: "warning", text: e.message });
    }));
  };

  const state = () => {
    const p = panel();
    return p ? `${STATES[p.state]}${p.cut ? ", cut to 4,000 characters" : ""}` : "";
  };
  const notes = createMemo(() => [
    { value: "", label: "None" },
    ...store().pageList.map((p) => ({ value: store().serverId(p.id), label: noteTitle(p) })).sort((a, b) => a.label.localeCompare(b.label))
  ]);
  const chosen = () => (panel()?.note ? noteTitle(panel()) : "Choose note");
  return (
    <Show when={panel()} fallback={error() ? <LoadState error={error()} retry={load} /> : <Row label={NAME} />}>
      {(p) => (
        <div class="agent-instructions">
          <Row label={NAME} detail={<span role="status">{state()}</span>}>
            <Show when={p().state !== "encrypted"}>
              <Popover open={open()} onOpenChange={setOpen} placement="bottom-end">
                <PopoverTrigger as={Button} size="sm" variant="outline" aria-label={`${NAME}: ${chosen()}`}>
                  <span class="name">{chosen()}</span>
                  <ChevronDown size={12} aria-hidden="true" />
                </PopoverTrigger>
                <PopoverContent class="tz-picker" trapFocus>
                  <SearchList open={open()} label="Notes" placeholder="Search notes" empty="No matching notes" options={notes()} value={p().note ?? ""} limit={100} onChoose={choose} />
                </PopoverContent>
              </Popover>
            </Show>
          </Row>
          <Show when={p().text}>
            <pre role="group" aria-label="What agents get">{p().text}</pre>
            <Button disabled={p().state === "approved"} title={p().state === "approved" ? STATES.approved : undefined} onClick={approve}>Approve</Button>
          </Show>
        </div>
      )}
    </Show>
  );
}

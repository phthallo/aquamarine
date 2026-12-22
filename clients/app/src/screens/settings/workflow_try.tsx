// A workflow's try, above its runs (plan W7): "Try on last week" replays the
// changes of the last 7 days its change starts would have run for, and "Try
// on a record" runs it as if that record had just changed. The server saves
// nothing a try makes; its changes come back as `tried` and show here as the
// try's change set, with no Accept.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiRun, Workflow } from "../../types";
import { Button } from "~/ui/button";
import { errorText } from "../../notify";
import { noteTitle } from "../../format";
import { AiRunView } from "../ai_bar";

const POLL_MS = 1000;
const RECENT = 12;

type Pick = { record: "Task" | "Page"; id: string; label: string; at: string };

// `blocked`: why nothing can be tried now, such as edits that aren't saved.
export function WorkflowTry(props: { store: Store; workflow: Workflow; blocked?: string | undefined }) {
  const api = () => props.store.api;
  const [run, setRun] = createSignal<AiRun | null>(null);
  const [error, setError] = createSignal("");
  const [picked, setPicked] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  onCleanup(() => { gone = true; clearTimeout(timer); });

  const changeStarts = () => props.workflow.starts.filter((s) => s.kind === "change");
  // The records a change start watches, or tasks and notes when none does.
  const kinds = () => {
    const watched = new Set(changeStarts().map((s) => s.on_record));
    return watched.has("Task") || watched.has("Page") ? watched : new Set(["Task", "Page"]);
  };
  const recent = (): Pick[] => {
    const out: Pick[] = [];
    if (kinds().has("Task")) for (const t of props.store.tasks.values()) out.push({ record: "Task", id: t.id, label: t.title, at: t.updated_at ?? "" });
    if (kinds().has("Page")) for (const p of props.store.pages.values()) if (!p.archived_at) out.push({ record: "Page", id: p.id, label: noteTitle(p), at: p.updated_at ?? "" });
    return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT);
  };

  async function poll() {
    let shown: AiRun | null = null;
    try { shown = await api().lastTry(props.workflow.id); } catch { return; }
    if (gone) return;
    setRun(shown);
    if (shown?.status === "running") timer = setTimeout(() => void poll(), POLL_MS);
  }
  onMount(() => void poll());

  async function start(on: Parameters<Store["api"]["tryWorkflow"]>[1]) {
    setError("");
    clearTimeout(timer);
    try {
      await api().tryWorkflow(props.workflow.id, on);
    } catch (e) {
      setError(errorText(e));
      return;
    }
    await poll();
  }
  const tryRecord = () => {
    const pick = recent().find((p) => `${p.record}:${p.id}` === picked());
    if (pick) void start({ on: "record", record: pick.record, id: props.store.serverId(pick.id) });
  };
  const running = () => run()?.status === "running";

  return (
    <section class="workflow-try" aria-label="Try">
      <div class="workflow-try-row">
        <Show when={changeStarts().length}>
          <Button size="sm" variant="outline" disabled={running() || !!props.blocked} title={props.blocked} onClick={() => void start({ on: "last_week" })}>Try on last week</Button>
        </Show>
        <select aria-label="Record to try on" value={picked()} onChange={(e) => setPicked(e.currentTarget.value)}>
          <option value="">Pick a record</option>
          <For each={recent()}>{(p) => <option value={`${p.record}:${p.id}`}>{p.label || "Untitled"}</option>}</For>
        </select>
        <Button size="sm" variant="outline" disabled={running() || !picked() || !!props.blocked} title={props.blocked} onClick={tryRecord}>Try on this record</Button>
      </div>
      <p class="hint" role="status">{error() || (running() ? "Trying…" : run() ? "Nothing from a try is saved." : "")}</p>
      <Show when={run() && !running() ? run() : null}>{(r) => <AiRunView run={r()} store={props.store} bare />}</Show>
    </section>
  );
}

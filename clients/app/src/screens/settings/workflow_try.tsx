// A workflow's try, above its runs (plan W7): "Try on last week" replays the
// changes of the last 7 days its change starts would have run for, and "Try
// on a record" runs it as if that record had just changed. The server saves
// nothing a try makes; its changes come back as `tried` and show here as the
// try's change set, with no Accept.
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiRun, Task, Workflow } from "../../types";
import { Button } from "~/ui/button";
import { errorText } from "../../notify";
import { fmtDay, noteTitle } from "../../format";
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
    if (kinds().has("Task")) for (const t of props.store.tasks.values()) out.push({ record: "Task", id: t.id, label: t.title || "Untitled", at: t.updated_at ?? "" });
    if (kinds().has("Page")) for (const p of props.store.pages.values()) if (!p.archived_at) out.push({ record: "Page", id: p.id, label: noteTitle(p), at: p.updated_at ?? "" });
    const shown = out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT);
    const used = new Set<string>();
    return shown.map((p) => {
      const same = shown.filter((q) => q !== p && q.label === p.label);
      const full = same.length ? p.label + apart(p, same) : p.label;
      let label = full;
      for (let n = 2; used.has(label); n++) label = `${full} (${n})`;
      used.add(label);
      return { ...p, label };
    });
  };
  // What tells a record from the others with its title: "note" beside a task;
  // for a task its due day, then its project among those due that day, then
  // whether it is closed among those left.
  const apart = (p: Pick, same: Pick[]) => {
    if (p.record === "Page") return same.some((q) => q.record === "Task") ? ", note" : "";
    const task = props.store.tasks.get(p.id)!;
    let left = same.flatMap((q) => (q.record === "Task" ? [props.store.tasks.get(q.id)!] : []));
    // Whether `of` differs in one of `left`, which then keeps only those like `task`.
    const differs = (of: (t: Task) => string | null | undefined) => {
      const all = left.length;
      left = left.filter((t) => (of(t) ?? null) === (of(task) ?? null));
      return left.length < all;
    };
    const day = differs((t) => t.due_on) && task.due_on ? `, due ${fmtDay(task.due_on, props.store.today?.date)}` : "";
    const project = differs((t) => t.project_id) && task.project_id ? props.store.projects.get(task.project_id) : undefined;
    const closed = !differs((t) => t.status) ? "" : task.status === "done" ? ", done" : task.status === "wont_do" ? ", won't do" : "";
    return `${closed}${day}${project ? `, in ${project.name}` : ""}`;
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
          <For each={recent()}>{(p) => <option value={`${p.record}:${p.id}`}>{p.label}</option>}</For>
        </select>
        <Button size="sm" variant="outline" disabled={running() || !picked() || !!props.blocked} title={props.blocked} onClick={tryRecord}>Try on this record</Button>
      </div>
      <p class="hint" role="status">{error() || (running() ? "Trying…" : run() ? "Nothing from a try is saved." : "")}</p>
      <Show when={run() && !running() ? run() : null}>{(r) => <AiRunView run={r()} store={props.store} bare />}</Show>
    </section>
  );
}

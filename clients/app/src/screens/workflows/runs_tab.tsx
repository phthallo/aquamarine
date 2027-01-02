// Every run of the member's workflows, newest first, each with the one
// thing to do about it: Stop, Open its card in Needs you, Review, Try again,
// Undo or Edit workflow.
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiRun, Workflow } from "../../types";
import { useStore } from "../../solid";
import { proseDates } from "../../note_dates";
import { attempt, notice, partly } from "../../notify";
import { asSentence, causeOf, mayRetry, needsEdit, runState } from "../../run_result";
import { startWorkflowRun } from "../../device_workflows";
import { noticeWhenDone } from "../../background_notices";
import { openNeeds, openSet, runSets } from "../../needs";
import { cardTitle } from "../../needs_rows";
import { Button } from "~/ui/button";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { MoreButton } from "~/ui/more-list";
import { LoadState } from "../load_state";
import { choiceField, FilterRow } from "~/ui/filter-row";
import { capital, SearchBox, shortWhen, Table } from "./shared";

// The server sends 30 at a time.
const PAGE = 30;
// How often it is read again while a run is in progress, and while one waits
// for its retry or an answer.
const POLL_MS = 3000;
const WAIT_POLL_MS = 30_000;

const RESULTS = [["review", "To review"], ["running", "Running"], ["done", "Done"], ["failed", "Failed"], ["cancelled", "Stopped"]] as const;
const DATES = [["1", "Last 24 hours"], ["7", "Last 7 days"], ["30", "Last 30 days"]] as const;

// `onOpen`: opens a workflow at `run`, or else at its form.
export function RunsTab(props: { store: Store; workflows: Workflow[]; onOpen: (workflow: string, run?: string) => void; onChanged: () => void }) {
  const store = useStore(props.store);
  const [typed, setTyped] = createSignal("");
  const [q, setQ] = createSignal("");
  const [workflow, setWorkflow] = createSignal("");
  const [result, setResult] = createSignal("");
  const [days, setDays] = createSignal("");
  const [runs, setRuns] = createSignal<AiRun[]>([]);
  const [older, setOlder] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);
  let asked = 0;

  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(typed, (text) => { clearTimeout(timer); timer = setTimeout(() => setQ(text.trim()), 250); }, { defer: true }));
  onCleanup(() => clearTimeout(timer));

  const filter = () => ({ workflow: workflow(), result: result(), q: q(), ...(days() && { days: Number(days()) }) });
  const load = async (before?: string) => {
    const ask = ++asked;
    setLoading(true);
    setError(null);
    try {
      const page = await props.store.api.allWorkflowRuns({ ...filter(), ...(before && { before }) });
      if (ask !== asked) return;
      setRuns((had) => (before ? [...had, ...page] : page));
      setOlder(page.length === PAGE);
    } catch (e) {
      if (ask === asked) setError((e as Error).message || "Runs didn't load.");
    } finally {
      if (ask === asked) setLoading(false);
    }
  };
  // The newest page again, keeping the older ones shown. A failure waits for the next read.
  const refresh = async () => {
    const ask = asked;
    const page = await props.store.api.allWorkflowRuns(filter()).catch(() => null);
    if (!page || ask !== asked) return;
    const seen = new Set(page.map((r) => r.id));
    const oldest = page.at(-1)?.created_at ?? "";
    setRuns((had) => [...page, ...(page.length < PAGE ? [] : had.filter((r) => !seen.has(r.id) && r.created_at < oldest))]);
  };
  createEffect(on([q, workflow, result, days], () => void load()));
  const every = createMemo(() => {
    // `refresh` reads no older ones.
    const newest = runs().slice(0, PAGE);
    if (newest.some((r) => r.status === "running")) return POLL_MS;
    return newest.some((r) => r.retrying || r.asks) ? WAIT_POLL_MS : null;
  });
  createEffect(() => {
    const ms = every();
    if (!ms) return;
    const read = () => { if (document.visibilityState === "visible") void refresh(); };
    const poll = setInterval(read, ms);
    document.addEventListener("visibilitychange", read);
    onCleanup(() => { clearInterval(poll); document.removeEventListener("visibilitychange", read); });
  });
  // A run that started or ended changes its workflow's row in the other tab.
  const states = createMemo(() => runs().map((r) => `${r.id} ${r.status}`).join());
  createEffect(on(states, (now) => { if (now) props.onChanged(); }));

  const filtered = () => !!(q() || workflow() || result() || days());
  const undoable = (r: AiRun) => r.actions.map((a) => store().ai.latest(a)).filter((a) => a.status === "applied" && a.undoable && !a.remote);
  // The result, with the cause of a run that failed. What else came of that run
  // is apart, so that a long error doesn't cut it off.
  const parts = (r: AiRun): [string, string?] => {
    const { text, result, also } = runState(store(), r);
    if (r.status !== "failed" || !r.error) return [text];
    const cause = causeOf(r.error);
    return also ? [`${result}: ${asSentence(cause)}`, capital(also)] : [`${result}: ${cause}`];
  };
  const summary = (r: AiRun) => parts(r).join(" ");
  const sets = (r: AiRun) => runSets(store(), r);
  // The card in Needs you, or the first line of the reply of a run that changed nothing.
  const said = (r: AiRun) => (r.status !== "failed" && sets(r).length ? sets(r).map((set) => cardTitle(store(), set)).join(", ") : runState(store(), r).text === "No changes" && r.reply ? proseDates(r.reply.replace(/[#*_`>]/g, "").trim().split("\n")[0]!) : "");

  async function act(r: AiRun, run: () => Promise<unknown>) {
    setBusy(r.id);
    try { await attempt(run); } finally { setBusy(null); }
    await refresh();
    props.onChanged();
  }
  const undo = (r: AiRun) => act(r, async () => {
    const actions = undoable(r);
    const here = props.store.ai.fromHere();
    const [failed] = await props.store.ai.bulk(`run:${r.id}`, actions, "undo");
    if (!failed && !here()) return;
    const undone = actions.filter((a) => props.store.ai.latest(a).status === "undone").length;
    if (undone < actions.length) throw new Error(failed?.error ?? "That didn't work.");
    if (!partly(actions.map((a) => props.store.ai.latest(a))).kept) notice({ text: undone === 1 ? "Undone" : `${undone} changes undone` });
  });
  const retry = (r: AiRun, w: Workflow) => act(r, async () => {
    const id = await startWorkflowRun(props.store, w, r.id);
    notice({ text: `Started ${w.name}` });
    void noticeWhenDone(props.store, w, id);
  });

  const openRun = (r: AiRun) => { if (r.workflow) props.onOpen(r.workflow.id, r.id); };
  const openCard = (r: AiRun) => openSet(props.store, () => runSets(props.store, r), openNeeds, () => { void refresh(); openRun(r); });

  const action = (r: AiRun) => {
    const w = props.workflows.find((x) => x.id === r.workflow?.id);
    if (r.status === "running") return { label: "Stop", run: () => act(r, () => props.store.api.cancelAiRun(r.id)) };
    if (sets(r).length) return { label: "Open", run: () => openCard(r) };
    if (w && r.actions.some((a) => { const now = store().ai.latest(a); return now.status === "proposed" && !now.auto_apply; })) return { label: "Review", run: () => props.onOpen(w.id, r.id) };
    if (w && mayRetry(r, r.actions.map((a) => store().ai.latest(a)))) return { label: "Try again", run: () => retry(r, w) };
    if (undoable(r).length) return { label: "Undo", run: () => undo(r) };
    return w && r.status === "failed" && needsEdit(r) ? { label: "Edit workflow", run: () => props.onOpen(w.id) } : null;
  };

  return (
    <>
      <FilterRow search={<SearchBox label="Search runs" value={typed()} onInput={setTyped} />} onClear={() => batch(() => { setWorkflow(""); setResult(""); setDays(""); })} fields={[
        choiceField({ key: "workflow", label: "Workflow", any: "Any workflow", options: props.workflows.filter((w) => !w.proposed_by).map((w) => [w.id, w.name] as const), value: workflow(), pick: setWorkflow }),
        choiceField({ key: "result", label: "Result", any: "Any result", options: RESULTS, value: result(), pick: setResult }),
        choiceField({ key: "date", label: "Date", any: "Any date", options: DATES, value: days(), pick: setDays })
      ]} />
      <Show when={!error()} fallback={<LoadState error={error()} retry={() => void load()} />}>
        <Show when={runs().length} fallback={
          <Show when={!loading()} fallback={<LoadState retry={() => void load()} />}><Show when={filtered()} fallback={<EmptyState size="line" title="No runs yet" />}><NothingMatches words={q()} filters={!!(workflow() || result() || days())} /></Show></Show>
        }>
          <Table label="Runs">
            <thead><tr>
              <th scope="col">Workflow</th><th scope="col" class="workflows-result">Result</th><th scope="col" class="num">Started</th><th scope="col" class="workflows-act"><span class="sr-only">Action</span></th>
            </tr></thead>
            <tbody>
              <For each={runs()}>{(r) => {
                // Every press on a row opens the card that has its changes, or
                // the workflow at a run that has none, failed or asks.
                const open = () => (sets(r).length && r.status !== "failed" && !r.asks ? void openCard(r) : openRun(r));
                const failed = () => runState(store(), r).tone === "error";
                const outcome = (oneLine?: boolean) => (
                  <Show when={failed()} fallback={<>{summary(r)}<Show when={said(r)}>{(text) => <>. <span class="workflows-said">{text()}</span></>}</Show></>}>
                    <Button variant="link" data-tone="danger" class="workflows-failed" aria-label={`${summary(r)}, ${r.workflow?.name ?? "Workflow"}`} onClick={open}>
                      <Show when={oneLine} fallback={summary(r)}><span>{parts(r)[0]}</span><Show when={parts(r)[1]}>{(also) => <span> {also()}</span>}</Show></Show>
                    </Button>
                  </Show>
                );
                return (
                  <tr onClick={(e) => { if (!(e.target as Element).closest("button, a")) open(); }}>
                    <td class="workflows-name">
                      <button type="button" class="gview-open" onClick={open}>{r.workflow?.name ?? "Workflow"}</button>
                      <span class="hint workflows-under">{outcome()}</span>
                    </td>
                    <td class="workflows-result" title={said(r) || summary(r)}><span>{outcome(true)}</span></td>
                    <td class="num">{shortWhen(r.created_at, store().timeFormat, store().timezone)}</td>
                    <td class="workflows-act"><Show when={action(r)}>{(a) => (
                      <Button size="sm" variant="ghost" disabled={busy() === r.id} aria-label={`${a().label} ${r.workflow?.name ?? ""}`} onClick={() => void a().run()}>{a().label}</Button>
                    )}</Show></td>
                  </tr>
                );
              }}</For>
            </tbody>
          </Table>
          <Show when={older()}>
            <MoreButton label="Older runs" shown={runs().length} disabled={loading()} onMore={() => { if (!loading()) void load(runs().at(-1)!.id); }} />
          </Show>
        </Show>
      </Show>
    </>
  );
}

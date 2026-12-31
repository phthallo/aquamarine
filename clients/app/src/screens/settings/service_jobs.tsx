// What a connected service does: asked right after the first sign-in, and
// from then on a switch for each job. The first runs' results are decided
// here too; left alone, they wait in Needs you like any other change.
import { batch, createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, untrack, type JSX } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { AiAction, AiRun } from "../../types";
import { attempt } from "../../notify";
import { doneText, isSentNotification } from "../../ai_session";
import { changeLine } from "../../needs_titles";
import { timePassed } from "../../event_times";
import { RunFailure } from "../run_failure";
import { Button } from "~/ui/button";
import { ChangeSet } from "~/ui/change-set";
import { SourceLine } from "~/ui/source-line";
import { listed } from "./workflow_blocks";
import { NEEDS_AI, SwitchRow } from "./row";
import "../../styles/needs_you.css";
import "../../styles/service_jobs.css";

export interface PageJob {
  key: string;
  title: string;
  example: string;
  on: boolean;
  // Needs AI and a model.
  model: boolean;
  // Under its switch: what turning it on allows, or what it lacks.
  hint?: string | null;
}

export interface JobRuns { runs: string[]; error?: string | null }

// One service's jobs. The page draws the same for a member's own connection
// (service_connection.ts) and the workspace's.
export interface JobSource {
  name: string;
  jobs: PageJob[];
  // The member hasn't chosen yet.
  offers: boolean;
  // What turning these jobs on allows, as a sentence or two.
  allows: (jobs: PageJob[]) => string;
  // Shown while the first runs go, and over what they found.
  reading: string;
  found: string;
  nothing: string;
  turnOn: (keys: string[]) => Promise<JobRuns>;
  turnOff: (keys: string[]) => Promise<unknown>;
  // Not now.
  leave: () => Promise<unknown>;
  // Takes back a first "Turn on", so that the page asks again.
  takeBack: (keys: string[]) => Promise<unknown>;
}

const POLL_MS = 1500;
const MISSES = 20;
const changesOf = (run: AiRun) => run.actions.filter((a) => a.status === "proposed" && !isSentNotification(a));

type Phase = "page" | "reading" | "found";

// Where the first runs of a service stand. Kept while the app is open: the
// page is drawn anew when the window gets narrow, and the member can look at
// another one meanwhile.
function createState() {
  const [phase, setPhase] = createSignal<Phase>("page");
  const [actions, setActions] = createSignal<AiAction[]>([]);
  // What the last first run ended with, over the switches.
  const [said, setSaid] = createSignal<string | null>(null);
  const [undo, setUndo] = createSignal<AiAction[]>([]);
  const [failed, setFailed] = createSignal<AiRun | null>(null);
  // `started`: the jobs of these runs. `offered`: from the offer.
  return { phase, setPhase, actions, setActions, said, setSaid, undo, setUndo, failed, setFailed, started: [] as string[], offered: false, timer: undefined as ReturnType<typeof setTimeout> | undefined, shown: undefined as { load: () => Promise<unknown>; focus: (what: string) => void } | undefined };
}
const states = new Map<string, ReturnType<typeof createState>>();
function stateOf(key: string) {
  if (!states.has(key)) states.set(key, createState());
  return states.get(key)!;
}

export function ServiceJobs(props: { store: Store; source: JobSource; load: () => Promise<unknown>; busy: (busy: boolean) => void }) {
  const store = useStore(props.store);
  const key = untrack(() => `${props.store.keptKey("service-jobs")} ${props.source.name}`);
  const state = stateOf(key);
  // The runs stay in the workspace they were started in.
  const { api } = untrack(() => props.store);
  const { phase, setPhase, actions, setActions, said, setSaid, undo, setUndo, failed, setFailed } = state;
  // The jobs unticked in the offer.
  const [left, setLeft] = createSignal<ReadonlySet<string>>(new Set());
  const [working, setWorking] = createSignal(false);
  const [ready, setReady] = createSignal<boolean | null>(null);
  let root: HTMLDivElement | undefined;
  // The pressed control goes with its part of the page.
  const shown = { load: () => props.load(), focus: (what: string) => queueMicrotask(() => root?.querySelector<HTMLElement>(what)?.focus()) };
  state.shown = shown;
  onCleanup(() => {
    if (state.shown === shown) state.shown = undefined;
    // What was said stays with the visit it was said on.
    if (phase() === "page") batch(() => { setSaid(null); setUndo([]); setFailed(null); });
  });

  const offers = () => props.source.offers && phase() === "page";
  createEffect(() => props.busy(phase() !== "page"));
  // Whether a model is set up. An answer that doesn't come leaves the button
  // to the server.
  api.aiSettings().then((s) => setReady(s.ready), () => {});

  const ticked = () => props.source.jobs.filter((j) => !left().has(j.key));
  const problem = (jobs: PageJob[]) => {
    if (!jobs.some((j) => j.model)) return null;
    if (!store().aiEnabled) return NEEDS_AI;
    return ready() === false ? "No model is set up." : null;
  };
  const tick = (key: string, on: boolean) => {
    const next = new Set(left());
    on ? next.delete(key) : next.add(key);
    setLeft(next);
  };
  const focus = (what: string) => state.shown?.focus(what);
  const act = async (work: () => Promise<unknown>) => {
    if (working()) return false;
    setWorking(true);
    try { return await attempt(work); } finally { setWorking(false); }
  };

  async function turnOn(keys: string[]) {
    const first = props.source.offers;
    let ran: JobRuns = { runs: [] };
    if (!(await act(async () => { ran = await props.source.turnOn(keys); }))) return void props.load();
    state.offered = first;
    state.started = keys;
    batch(() => {
      setSaid(ran.error || null);
      setUndo([]);
      setFailed(null);
      if (ran.runs.length) setPhase("reading");
    });
    if (ran.runs.length) {
      focus("button");
      void poll(ran.runs, ran.error);
    } else if (first) focus("input");
    await props.load();
  }

  // `missed`: how often in a row a run couldn't be read. After a while the
  // switches come back, and what the runs find waits in Needs you.
  async function poll(ids: string[], refused?: string | null, missed = 0): Promise<void> {
    const runs = await Promise.all(ids.map((id) => api.aiRunStatus(id).catch(() => null)));
    if (phase() !== "reading") return;
    const lost = runs.some((r) => !r);
    if (lost && missed >= MISSES) return void setPhase("page");
    if (lost || runs.some((r) => r!.status === "running")) {
      state.timer = setTimeout(() => void poll(ids, refused, lost ? missed + 1 : 0), POLL_MS);
      return;
    }
    const all = runs as AiRun[];
    const found = all.flatMap(changesOf);
    const broken = all.find((r) => r.status === "failed") ?? null;
    // Stopped, such as by disconnecting elsewhere: what is there isn't known.
    const stopped = all.some((r) => r.status === "cancelled");
    // A run that couldn't read ends well too, and its reply says why.
    const nothing = all.every((r) => /^nothing (found|new)\b/i.test(r.reply ?? "")) ? props.source.nothing : "No suggestions";
    batch(() => {
      setActions(found);
      setFailed(broken);
      setSaid(refused || (found.length || broken || stopped ? null : nothing));
      setPhase(found.length ? "found" : "page");
    });
    focus(found.length ? ".accept" : ".service-jobs-said, .run-failure :is(a, button)");
    await state.shown?.load();
  }

  async function stop() {
    clearTimeout(state.timer);
    if (!(await act(() => (state.offered ? props.source.takeBack(state.started) : props.source.turnOff(state.started))))) return;
    setPhase("page");
    await props.load();
    focus("input");
  }

  const here = createMemo(() => (store(), actions().map((a) => props.store.ai.latest(a))));
  const bulk = async (which: AiAction[], verb: "apply" | "reject" | "undo") => {
    setWorking(true);
    try { await props.store.ai.bulk(key, which, verb); } finally { setWorking(false); }
    settle();
  };
  // Once everything is decided, here or elsewhere, the switches come, with
  // what was added.
  const settle = () => {
    const list = here();
    if (phase() !== "found" || list.some((a) => a.status === "proposed") || working()) return;
    const added = list.filter((a) => a.status === "applied");
    batch(() => {
      setSaid(added.length ? capital(doneText(added)) : "Dismissed what was found");
      setUndo(added.filter((a) => a.undoable));
      setPhase("page");
    });
    focus(".service-jobs-said");
  };
  createEffect(on(here, settle));
  const failure = () => props.store.ai.bulks.get(key)?.failed[0]?.error;

  const line = () => (
    <>
      <Show when={failed()}>{(run) => <RunFailure run={run()} store={props.store} />}</Show>
      <Show when={said()}>{(text) => (
        <p class="service-jobs-said" role="status" tabindex="-1">
          <span>{text()}</span>
          <Show when={undo().length}>
            <Button size="sm" variant="link" disabled={working()} onClick={async () => {
              const which = undo();
              setUndo([]);
              await bulk(which, "undo");
              setSaid(failure() ?? "Undone");
              focus(".service-jobs-said");
            }}>Undo</Button>
          </Show>
        </p>
      )}</Show>
    </>
  );
  const model = (): JSX.Element => (
    <Show when={problem(ticked())}>{(why) => (
      <p class="hint">{why()} <a href={store().aiEnabled ? "#/settings/models-and-tools/models" : "#/settings/behaviour"}>{store().aiEnabled ? "Models" : "Behaviour"}</a></p>
    )}</Show>
  );

  return (
    <div class="service-jobs" ref={root}>
      <Show when={phase() === "reading"}>
        <div class="group"><div class="row" role="status">
          <span>{props.source.reading}</span>
          <Button size="sm" variant="outline" disabled={working()} onClick={stop}>Stop</Button>
        </div></div>
      </Show>
      <Show when={phase() === "found"}>
        <div class="group needs-set">
          <ChangeSet label={props.source.found} actions={here()} busy={working()} layout="foot" ticks="quiet" primary
            decide={(which, verb) => void bulk(which, verb)} passed={(a, at) => timePassed(store(), a, at)}
            status={<Show when={failure()}>{(why) => <p class="wait-reason" role="alert">{why()}</p>}</Show>}
            item={(a, box) => (
              <li class="needs-change" data-status={a.status}>{box}
                <span class="needs-change-text">{changeLine(props.store, a)}<SourceLine store={props.store} source={a.source} open /></span>
              </li>
            )} />
          {line()}
        </div>
      </Show>
      <Show when={offers()}>
        <div class="group">
          {line()}
          <div role="group" aria-label={`What ${props.source.name} does`}>
            {/* Index: a tick outlives the reload on return. */}
            <Index each={props.source.jobs}>{(job) => (
              <label class="service-job">
                <input type="checkbox" checked={!left().has(job().key)} disabled={working()} onChange={(e) => tick(job().key, e.currentTarget.checked)} />
                <span><span class="label">{job().title}</span><span class="hint">{job().example}</span></span>
              </label>
            )}</Index>
          </div>
          <p class="service-jobs-allows" aria-live="polite">{props.source.allows(ticked())}</p>
          {model()}
          <div class="form-actions">
            <Button size="sm" disabled={working() || !ticked().length || !!problem(ticked())} onClick={() => void turnOn(ticked().map((j) => j.key))}>Turn on</Button>
            <Button size="sm" variant="ghost" disabled={working()} onClick={async () => { if (await act(props.source.leave)) { await props.load(); focus("input"); } }}>Not now</Button>
          </div>
        </div>
      </Show>
      <Show when={phase() === "page" && !props.source.offers}>
        <div class="group">
          {line()}
          <For each={props.source.jobs.map((j) => j.key)}>{(key) => {
            const job = () => props.source.jobs.find((j) => j.key === key)!;
            const why = () => (job().on ? null : problem([job()]));
            return <SwitchRow label={job().title} hint={why() ?? job().hint} checked={job().on} disabled={!!why()} onChange={(to) => void (to ? turnOn([key]) : act(() => props.source.turnOff([key])).then(props.load))} />;
          }}</For>
        </div>
      </Show>
    </div>
  );
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
const lower = (label: string) => label[0].toLowerCase() + label.slice(1);
// `read`: a job was on before, so something may have been read.
export const allowsReads = (labels: string[], read: boolean) => [
  !read && "Nothing has been read yet.",
  labels.length && `Turning this on lets Aquamarine ${listed(labels.map(lower))}.`
].filter(Boolean).join(" ");

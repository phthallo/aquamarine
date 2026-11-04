import { createSignal, createMemo, onCleanup, onMount, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Routine } from "../types";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Field } from "./shared_fields";
import { attempt } from "../dom.js";
import { fmtClock, fmtSecondsShort, fmtTime } from "../format.js";
import { confirm } from "./confirm";

interface StepRun {
  id: string;
  name: string;
  icon?: string | null;
  outcome?: string | null;
  started_at?: string | null;
  predicted_seconds?: number;
  elapsed_seconds?: number;
}

interface Run {
  id: string;
  status: string;
  current_step_run_id: string | null;
  target_finish_at?: string | null;
  steps: StepRun[];
}

export function Routines(props: { store: Store; nav: Pick<Nav, "routine"> }) {
  const store = useStore(props.store);
  const list = () => (store().routineList as Routine[]).filter((r) => !r.archived_at);
  const meta = (r: Routine) => [
    `${((r.steps as unknown[]) || []).length} steps`,
    r.predicted_seconds ? fmtSecondsShort(r.predicted_seconds as number) : "",
    r.finish_by ? `by ${r.finish_by}` : ""
  ].filter(Boolean).join(" · ");
  return (
    <>
      <header><h1>Routines</h1></header>
      <For each={list()} fallback={<div class="empty">No routines yet. Add one in the web settings.</div>}>{(r) => (
        <div class="routine-row">
          <span class="icon">{r.icon || "◷"}</span>
          <div class="body">
            <div class="name">{r.name}</div>
            <div class="meta">{meta(r)}</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => props.nav.routine(r.id)}>Start</Button>
        </div>
      )}</For>
    </>
  );
}

export function routinesScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Routines store={store} nav={nav} />);
}

// A routine run: one step at a time with a countdown against the step's
// predicted time, and the whole run against the finish-by time.
export function RoutineRun(props: { store: Store; nav: Pick<Nav, "go">; id: string }) {
  const store = useStore(props.store);
  const routine = () => store().routines.get(props.id) as Routine | undefined;
  const [run, setRun] = createSignal<Run | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  let tick: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  onCleanup(() => { disposed = true; clearInterval(tick); });

  // Resumes the run in progress, or asks for a finish-by time and starts one.
  onMount(async () => {
    const r = routine();
    if (!r) return;
    let running: Run | null = null;
    await attempt(async () => {
      const { running_run_id: runId } = (await props.store.api.routine(props.id)) as { running_run_id?: string | null };
      if (runId) running = (await props.store.api.run(props.id, runId)) as Run;
    });
    if (disposed) return;
    if (running) {
      setRun(running);
    } else {
      const finishBy = await askFinishBy(r, store().timeFormat);
      if (disposed) return;
      if (finishBy === null) return props.nav.go("routines");
      const ok = await attempt(async () => { setRun((await props.store.api.startRun(props.id, finishBy)) as Run); });
      if (disposed) return;
      if (!ok) return props.nav.go("routines");
    }
    tick = setInterval(() => setNow(Date.now()), 1000);
  });

  async function act(call: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    await attempt(async () => { setRun((await call()) as Run); });
    setBusy(false);
  }

  async function stop() {
    if (!(await confirm("Stop this routine?", { action: "Stop", danger: true }))) return;
    await act(() => props.store.api.abandonRun(props.id, run()!.id));
  }

  const timing = createMemo(() => {
    const r = run();
    if (!r) return null;
    const current = r.steps.find((s) => s.id === r.current_step_run_id);
    const at = now();
    const started = current?.started_at ? new Date(current.started_at).getTime() : at;
    const elapsed = Math.max(0, Math.round((at - started) / 1000));
    const predicted = current?.predicted_seconds || 0;
    const left = predicted - elapsed;
    const over = predicted > 0 && left < 0;
    const fill = predicted > 0 ? Math.min(100, (elapsed / predicted) * 100) : 0;
    const target = r.target_finish_at ? new Date(r.target_finish_at) : null;
    const remaining = r.steps.filter((s) => !s.outcome && s.id !== r.current_step_run_id).reduce((sum, s) => sum + (s.predicted_seconds || 0), 0);
    const eta = new Date(at + (Math.max(0, left) + remaining) * 1000);
    const behind = !!target && eta > target;
    const paceText = target
      ? (behind
        ? `Finishing ${fmtClock(Math.round((eta.getTime() - target.getTime()) / 1000))} late, after ${fmtTime(target.toISOString(), store().timeFormat)}`
        : `On track for ${fmtTime(target.toISOString(), store().timeFormat)}`)
      : `About ${fmtSecondsShort(Math.max(0, left) + remaining)} left`;
    return { current, over, fill, behind, paceText, clockText: predicted > 0 ? fmtClock(left) : fmtClock(elapsed) };
  });

  const total = () => run()!.steps.reduce((sum, s) => sum + (s.elapsed_seconds || 0), 0);

  return (
    <Show when={routine()} fallback={<div class="empty">This routine is gone.</div>}>
      {(r) => (
        <div class="focus">
          <Show when={run()} fallback={<><div class="step-icon">{r().icon || "◷"}</div><div class="step-name">{r().name}</div></>}>
            {(current) => (
              <Show
                when={current().status === "running"}
                fallback={
                  <>
                    <div class="step-icon">{current().status === "finished" ? "✓" : "–"}</div>
                    <div class="finished">{current().status === "finished" ? "Done" : "Stopped"}</div>
                    <div class="pace">{fmtClock(total())} in total</div>
                    <div class="controls"><Button onClick={() => props.nav.go("routines")}>Back to routines</Button></div>
                  </>
                }
              >
                <div class="step-icon">{timing()!.current?.icon || r().icon || "◷"}</div>
                <div class="step-name">{timing()!.current?.name || r().name}</div>
                <div class={timing()!.over ? "clock over" : "clock"}>{timing()!.clockText}</div>
                <div class={timing()!.behind ? "pace behind" : "pace"}>{timing()!.paceText}</div>
                <div class="bar-track"><div class={timing()!.over ? "bar-fill over" : "bar-fill"} style={{ width: `${timing()!.fill}%` }} /></div>
                <div class="controls">
                  <Button size="lg" onClick={() => act(() => props.store.api.advanceRun(props.id, current().id, "done"))} disabled={busy()}>Done</Button>
                  <Button variant="outline" onClick={() => act(() => props.store.api.advanceRun(props.id, current().id, "skipped"))} disabled={busy()}>Skip</Button>
                  <Button variant="outline" onClick={() => act(() => props.store.api.deferRun(props.id, current().id))} disabled={busy()} title="Move this step to the end">Later</Button>
                  <Button variant="ghost" onClick={stop} disabled={busy()}>Stop</Button>
                </div>
                <div class="steps">
                  <For each={current().steps}>{(s) => (
                    <div class={s.id === current().current_step_run_id ? "step current" : s.outcome ? "step done" : "step"}>
                      <span>{s.icon || "·"}</span>
                      <span class="n">{s.name}</span>
                      <span class="dur">{s.outcome ? fmtClock(s.elapsed_seconds || 0) : fmtSecondsShort(s.predicted_seconds || 0)}</span>
                    </div>
                  )}</For>
                </div>
              </Show>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}

export function routineRunScreen(store: Store, nav: Nav, id: string): Screen {
  return mountScreen(() => <RoutineRun store={store} nav={nav} id={id} />);
}

// Asks when the routine should be finished. Resolves with an ISO time,
// undefined for no target, or null when dismissed.
export function askFinishBy(routine: Routine, timeFormat: string): Promise<string | undefined | null> {
  return new Promise((resolve) => {
    const now = new Date();
    const dispose = render(() => {
      const [value, setValue] = createSignal((routine.finish_by as string) || "");
      const close = (result: string | undefined | null) => {
        queueMicrotask(dispose);
        resolve(result);
      };
      const go = () => {
        if (!value()) return close(undefined);
        const [hh, mm] = value().split(":").map(Number);
        const at = new Date(now);
        at.setHours(hh, mm, 0, 0);
        if (at < now) at.setDate(at.getDate() + 1);
        close(at.toISOString());
      };
      return (
        <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
          <DialogContent class="finish-by" closeButton={false}>
            <DialogTitle>{routine.name}</DialogTitle>
            <DialogDescription>
              {((routine.steps as unknown[]) || []).length} steps, about {fmtSecondsShort((routine.predicted_seconds as number) || 0)}. Now {fmtTime(now.toISOString(), timeFormat)}.
            </DialogDescription>
            <form class="stack" onSubmit={(e) => { e.preventDefault(); go(); }}>
              <Field id="finish-by" label="Finish by">
                <input type="time" id="finish-by" value={value()} onInput={(e) => setValue(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
              </Field>
              <div class="form-actions">
                <Button type="submit">Start</Button>
                <Button type="button" variant="outline" onClick={() => close(null)}>Cancel</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

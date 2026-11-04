import { createSignal, createMemo, onCleanup, onMount, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Routine, RoutineAttrs, RoutineStep, RoutineStepAttrs } from "../types";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Field } from "./shared_fields";
import { attempt } from "../notify";
import { draggable } from "../dnd";
import { fmtClock, fmtSecondsShort, fmtTime } from "../format";
import { confirm } from "./confirm";
import { PROJECT_COLORS } from "./projects";

// The server's Routine::DAYS.
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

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

// Active routines, with the archived ones below. A click on a row opens the
// editor; Start begins a run.
export function Routines(props: { store: Store; nav: Pick<Nav, "routine"> }) {
  const store = useStore(props.store);
  const meta = (r: Routine) => [
    `${(r.steps || []).length} steps`,
    r.predicted_seconds ? fmtSecondsShort(r.predicted_seconds) : "",
    r.finish_by ? `by ${r.finish_by}` : ""
  ].filter(Boolean).join(" · ");
  return (
    <>
      <header>
        <h1>Routines</h1>
        <div class="actions"><Button size="sm" variant="outline" onClick={() => routineEditor(props.store)}>New routine</Button></div>
      </header>
      <For each={store().routineList} fallback={<div class="empty">No routines yet</div>}>{(r) => (
        <div
          class={`routine-row c-${r.color || "blue"}`}
          tabIndex={0}
          {...draggable({ type: "routine", routine_id: r.id }, r.name)}
          onClick={() => routineEditor(props.store, r.id)}
          onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) routineEditor(props.store, r.id); }}
        >
          <span class="icon">{r.icon || "◷"}</span>
          <div class="body">
            <div class="name">{r.name}</div>
            <div class="meta">{meta(r)}</div>
          </div>
          <Button size="sm" variant="outline" disabled={!(r.steps || []).length} onClick={(e: MouseEvent) => { e.stopPropagation(); props.nav.routine(r.id); }}>Start</Button>
        </div>
      )}</For>
      <Show when={store().archivedRoutines.length}>
        <section class="section">
          <h2>Archived <span class="count">{store().archivedRoutines.length}</span></h2>
          <For each={store().archivedRoutines}>{(r) => (
            <div class="routine-row archived">
              <span class="icon">{r.icon || "◷"}</span>
              <div class="body"><div class="name">{r.name}</div></div>
              <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restoreRoutine(r.id))}>Restore</Button>
            </div>
          )}</For>
        </section>
      </Show>
    </>
  );
}

export function routinesScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Routines store={store} nav={nav} />, "page routines");
}

// Makes a routine, or edits the one with `id`: name, icon, colour, finish-by
// time, days, cues and the steps. Resolves once the dialog closes.
export function routineEditor(store: Store, id: string | null = null): Promise<void> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = () => {
        queueMicrotask(dispose);
        resolve();
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
          <DialogContent class="routine-editor max-w-2xl">
            <Show when={!id || store.routines.has(id)} fallback={<p class="muted">This routine was deleted.</p>}>
              <RoutineEditor store={store} routine={id ? store.routines.get(id) : undefined} onClose={close} />
            </Show>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

// A step as the form holds it; `key` keeps the row stable while it moves.
interface StepDraft {
  key: number;
  id?: string;
  name: string;
  icon: string;
  minutes: string;
  optional: boolean;
}

let stepKey = 0;
const draftStep = (s?: RoutineStep): StepDraft => ({
  key: stepKey++, id: s?.id, name: s?.name || "", icon: s?.icon || "", minutes: s ? String(s.estimated_seconds / 60) : "5", optional: s?.optional || false
});

function RoutineEditor(props: { store: Store; routine?: Routine; onClose: () => void }) {
  const r = props.routine;
  const [name, setName] = createSignal(r?.name || "");
  const [icon, setIcon] = createSignal(r?.icon || "");
  const [color, setColor] = createSignal(r?.color || "blue");
  const [finishBy, setFinishBy] = createSignal(r?.finish_by || "");
  const [days, setDays] = createSignal<string[]>(r?.days || DAYS.slice(0, 5));
  const [halfwayCue, setHalfwayCue] = createSignal(r?.halfway_cue ?? true);
  const [sound, setSound] = createSignal(r?.sound ?? true);
  const [steps, setSteps] = createSignal<StepDraft[]>(r ? (r.steps || []).map(draftStep) : [draftStep(), draftStep(), draftStep()]);
  const removed: string[] = [];

  const toggleDay = (day: string) => setDays((list) => (list.includes(day) ? list.filter((d) => d !== day) : DAYS.filter((d) => d === day || list.includes(d))));
  const patchStep = (key: number, patch: Partial<StepDraft>) => setSteps((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const moveStep = (index: number, by: number) => setSteps((list) => {
    const next = [...list];
    const [step] = next.splice(index, 1);
    next.splice(index + by, 0, step);
    return next;
  });
  function removeStep(step: StepDraft) {
    if (step.id) removed.push(step.id);
    setSteps((list) => list.filter((s) => s !== step));
  }

  // Blank step rows are dropped, as the web form does.
  function attrs(): RoutineAttrs {
    const kept = steps().filter((s) => s.name.trim());
    const steps_attributes: RoutineStepAttrs[] = kept.map((s, position) => ({
      id: s.id, name: s.name.trim(), icon: s.icon.trim() || null, estimated_seconds: Math.round((Number(s.minutes) || 5) * 60), optional: s.optional, position
    }));
    for (const id of removed) steps_attributes.push({ id, _destroy: true });
    return { name: name().trim(), icon: icon().trim() || null, color: color(), finish_by: finishBy() || null, days: days(), halfway_cue: halfwayCue(), sound: sound(), steps_attributes };
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!name().trim()) return;
    const ok = await attempt(() => (r ? props.store.updateRoutine(r.id, attrs()) : props.store.createRoutine(attrs())));
    if (ok) props.onClose();
  }

  async function archive() {
    await attempt(() => props.store.archiveRoutine(r!.id));
    props.onClose();
  }

  async function remove() {
    if (!(await confirm(`Delete ${r!.name}?`, { body: "Its run history goes with it.", action: "Delete", danger: true }))) return;
    await attempt(() => props.store.deleteRoutine(r!.id));
    props.onClose();
  }

  return (
    <>
      <DialogTitle>{r ? "Edit routine" : "New routine"}</DialogTitle>
      <form class="stack tight" onSubmit={save}>
        <div class="row">
          <Field id="routine-icon" label="Icon">
            <input type="text" id="routine-icon" maxlength={8} placeholder="☀" value={icon()} onInput={(e) => setIcon(e.currentTarget.value)} />
          </Field>
          <Field id="routine-name" label="Name">
            <input type="text" id="routine-name" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
          </Field>
        </div>
        <div class="form-grid">
          <Field id="routine-finish_by" label="Finish by" after={<span class="hint">Optional. Paces a run that starts late.</span>}>
            <input type="time" id="routine-finish_by" value={finishBy()} onInput={(e) => setFinishBy(e.currentTarget.value)} />
          </Field>
          <Field id="routine-color" label="Colour">
            <select id="routine-color" value={color()} onInput={(e) => setColor(e.currentTarget.value)}>
              <For each={PROJECT_COLORS}>{(c) => <option value={c}>{c[0].toUpperCase() + c.slice(1)}</option>}</For>
            </select>
          </Field>
        </div>
        <div class="field">
          <span class="label">Days</span>
          <div class="choices">
            <For each={DAYS}>{(day) => (
              <label><input type="checkbox" checked={days().includes(day)} onChange={() => toggleDay(day)} />{day[0].toUpperCase() + day.slice(1, 3)}</label>
            )}</For>
          </div>
        </div>
        <div class="row">
          <label class="check"><input type="checkbox" checked={halfwayCue()} onChange={(e) => setHalfwayCue(e.currentTarget.checked)} />Halfway cue</label>
          <label class="check"><input type="checkbox" checked={sound()} onChange={(e) => setSound(e.currentTarget.checked)} />Sound</label>
        </div>

        <h2>Steps</h2>
        <div class="steps">
          <For each={steps()}>{(s, i) => (
            <div class="step">
              <input type="text" maxlength={8} placeholder="·" aria-label="Step icon" value={s.icon} onInput={(e) => patchStep(s.key, { icon: e.currentTarget.value })} />
              <input type="text" maxlength={120} placeholder="Step" aria-label="Step name" value={s.name} onInput={(e) => patchStep(s.key, { name: e.currentTarget.value })} />
              <input type="number" min="0.5" max="480" step="0.5" aria-label="Minutes" value={s.minutes} onInput={(e) => patchStep(s.key, { minutes: e.currentTarget.value })} />
              <label class="check"><input type="checkbox" checked={s.optional} onChange={(e) => patchStep(s.key, { optional: e.currentTarget.checked })} />Optional</label>
              <button type="button" class="btn-quiet small" aria-label="Move up" disabled={i() === 0} onClick={() => moveStep(i(), -1)}>↑</button>
              <button type="button" class="btn-quiet small" aria-label="Move down" disabled={i() === steps().length - 1} onClick={() => moveStep(i(), 1)}>↓</button>
              <button type="button" class="btn-quiet small" aria-label="Remove step" onClick={() => removeStep(s)}>×</button>
            </div>
          )}</For>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSteps((list) => [...list, draftStep()])}>Add step</Button>
        </div>

        <div class="form-actions">
          <Button type="submit" disabled={!name().trim()}>Save</Button>
          <Show when={r}>
            <Button type="button" variant="outline" onClick={archive}>Archive</Button>
            <Button type="button" variant="ghost" onClick={remove}>Delete</Button>
          </Show>
          <Button type="button" variant="ghost" onClick={props.onClose}>Cancel</Button>
        </div>
      </form>
    </>
  );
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
    <Show when={routine()} fallback={<div class="empty">This routine was deleted.</div>}>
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
      const [value, setValue] = createSignal(routine.finish_by || "");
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
              {(routine.steps || []).length} steps, about {fmtSecondsShort(routine.predicted_seconds || 0)}. Now {fmtTime(now.toISOString(), timeFormat)}.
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

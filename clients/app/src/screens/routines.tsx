import { createSignal, createMemo, createEffect, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Routine, RoutineAttrs, RoutineStep, RoutineStepAttrs } from "../types";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Progress } from "~/ui/progress";
import { Check, ChevronDown, ChevronUp, FileText, Minus, Plus, Repeat, X } from "lucide-solid";
import { EmptyState } from "~/ui/empty-state";
import { LoadState } from "./load_state";
import { IconButton } from "~/ui/icon-button";
import { OverflowMenu } from "~/ui/overflow-menu";
import { Field, NEW_PAGE, PageLinkField, linkedPage } from "./shared_fields";
import { ColorSwatches } from "~/ui/color-swatches";
import { attempt, deleteNote } from "../notify";
import { draggable } from "../dnd";
import { fmtClock, fmtDoneAround, fmtSecondsShort, fmtTime, noteTitle } from "../format";
import { confirm, unsavedGuard } from "./confirm";
import { PROJECT_COLORS } from "./projects";

// A routine's own emoji, or the Repeat icon at the surrounding text size.
export function RoutineIcon(props: { icon?: string | null | undefined }) {
  return <>{props.icon || <Repeat size="1em" aria-hidden="true" />}</>;
}

// The server's Routine::DAYS.
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

interface StepRun {
  id: string;
  step_id?: string | null;
  name: string;
  icon?: string | null;
  optional?: boolean;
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
  const meta = (r: Routine) => {
    const steps = (r.steps || []).length;
    if (!steps) return "Add a step to start";
    return [`${steps} ${steps === 1 ? "step" : "steps"}`, r.predicted_seconds ? fmtSecondsShort(r.predicted_seconds) : ""].filter(Boolean).join(" · ");
  };
  return (
    <>
      <header>
        <h1>Routines</h1>
        {/* The empty state has its own New routine button. */}
        <Show when={store().routineList.length}>
          <OverflowMenu actions={[{ label: "New routine", icon: Plus, primary: true, run: () => routineEditor(props.store) }]} />
        </Show>
      </header>
      <For each={store().routineList} fallback={
        <EmptyState title="No routines yet" action={<Button size="sm" variant="outline" onClick={() => routineEditor(props.store)}>New routine</Button>} />
      }>{(r) => (
        <div
          class={`routine-row c-${r.color || "blue"}`}
          role="button"
          tabIndex={0}
          {...draggable({ type: "routine", routine_id: r.id }, r.name)}
          onClick={() => routineEditor(props.store, r.id)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            routineEditor(props.store, r.id);
          }}
        >
          <span class="icon"><RoutineIcon icon={r.icon} /></span>
          <div class="body">
            <div class="name">{r.name}</div>
            <div class="meta">{meta(r)}</div>
          </div>
          <Button size="sm" variant="outline" disabled={!(r.steps || []).length} onClick={(e: MouseEvent) => { e.stopPropagation(); props.nav.routine(r.id, true); }}>Start</Button>
        </div>
      )}</For>
      <Show when={store().archivedRoutines.length}>
        <section class="section">
          <h2>Archived <span class="count">{store().archivedRoutines.length}</span></h2>
          <For each={store().archivedRoutines}>{(r) => (
            <div class="routine-row archived">
              <span class="icon"><RoutineIcon icon={r.icon} /></span>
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
  return mountScreen(() => <Routines store={store} nav={nav} />, "page wide routines");
}

// Makes a routine, or edits the one with `id`: name, icon, colour, days, cues
// and the steps. Resolves once the dialog closes.
export function routineEditor(store: Store, id: string | null = null): Promise<void> {
  return openDialog((close) => {
    const guard = unsavedGuard(close);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="routine-editor max-w-2xl" sheetAction="Save" onInput={guard.touched} onChange={guard.touched}>
          <Show when={!id || store.routines.has(id)} fallback={<p class="muted">This routine was deleted.</p>}>
            <RoutineEditor store={store} routine={id ? store.routines.get(id) : undefined} onClose={close} />
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

// A step as the form holds it; `key` keeps the row stable while it moves.
interface StepDraft {
  key: number;
  id?: string | undefined;
  name: string;
  icon: string;
  minutes: string;
  optional: boolean;
  pageId: string;
}

let stepKey = 0;
const draftStep = (s?: RoutineStep): StepDraft => ({
  key: stepKey++, id: s?.id, name: s?.name || "", icon: s?.icon || "", minutes: s ? String(s.estimated_seconds / 60) : "5", optional: s?.optional || false, pageId: s?.page_id || ""
});

function RoutineEditor(props: { store: Store; routine?: Routine | undefined; onClose: () => void }) {
  const r = props.routine;
  const [name, setName] = createSignal(r?.name || "");
  const [icon, setIcon] = createSignal(r?.icon || "");
  const [color, setColor] = createSignal(r?.color || "blue");
  const [days, setDays] = createSignal<string[]>(r?.days || DAYS.slice(0, 5));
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
      ...(s.id !== undefined && { id: s.id }), name: s.name.trim(), icon: s.icon.trim() || null, estimated_seconds: Math.round((Number(s.minutes) || 5) * 60), optional: s.optional, position, page_id: s.pageId || null
    }));
    for (const id of removed) steps_attributes.push({ id, _destroy: true });
    return { name: name().trim(), icon: icon().trim() || null, color: color(), days: days(), steps_attributes };
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!name().trim()) return;
    setSteps((list) => list.map((s) => (s.pageId === NEW_PAGE && s.name.trim() ? { ...s, pageId: linkedPage(props.store, NEW_PAGE, s.name) || "" } : s)));
    const ok = await attempt(() => (r ? props.store.updateRoutine(r.id, attrs()) : props.store.createRoutine(attrs())));
    if (ok) props.onClose();
  }

  async function archive() {
    if (await attempt(() => props.store.archiveRoutine(r!.id))) props.onClose();
  }

  function remove() {
    props.onClose();
    deleteNote(`Deleted ${r!.name}. Its run history goes with it.`, props.store.holdDelete("routine", r!.id));
  }

  return (
    <>
      <DialogTitle>{r ? "Routine" : "New routine"}</DialogTitle>
      <form class="stack tight" onSubmit={save}>
        <div class="row">
          <Field id="routine-icon" label="Icon">
            <input type="text" id="routine-icon" maxlength={8} placeholder="☀" value={icon()} onInput={(e) => setIcon(e.currentTarget.value)} />
          </Field>
          <Field id="routine-name" label="Name">
            <input type="text" id="routine-name" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => queueMicrotask(() => el.focus())} />
          </Field>
        </div>
        <div class="field">
          <span class="label" id="routine-color">Colour</span>
          <ColorSwatches colors={PROJECT_COLORS} value={color()} labelledBy="routine-color" onChange={setColor} />
        </div>
        <div class="field">
          <span class="label">Days</span>
          <div class="choices">
            <For each={DAYS}>{(day) => (
              <label><input type="checkbox" checked={days().includes(day)} onChange={() => toggleDay(day)} />{day[0].toUpperCase() + day.slice(1, 3)}</label>
            )}</For>
          </div>
        </div>

        <h2>Steps</h2>
        <div class="steps">
          <For each={steps()}>{(s, i) => (
            <div class="step">
              <input type="text" maxlength={8} placeholder="·" aria-label="Step icon" value={s.icon} onInput={(e) => patchStep(s.key, { icon: e.currentTarget.value })} />
              <input type="text" maxlength={120} placeholder="Step" aria-label="Step name" value={s.name} onInput={(e) => patchStep(s.key, { name: e.currentTarget.value })} />
              <input type="number" min="0.5" max="480" step="0.5" aria-label="Minutes" value={s.minutes} onInput={(e) => patchStep(s.key, { minutes: e.currentTarget.value })} />
              <label class="check"><input type="checkbox" checked={s.optional} onChange={(e) => patchStep(s.key, { optional: e.currentTarget.checked })} />Optional</label>
              <IconButton label="Move up" disabled={i() === 0} onClick={() => moveStep(i(), -1)}><ChevronUp size={16} /></IconButton>
              <IconButton label="Move down" disabled={i() === steps().length - 1} onClick={() => moveStep(i(), 1)}><ChevronDown size={16} /></IconButton>
              <IconButton label="Remove step" onClick={() => removeStep(s)}><X size={16} /></IconButton>
              <PageLinkField store={props.store} id={`step-page-${s.key}`} value={s.pageId} newTitle={() => s.name} onChange={(pageId) => patchStep(s.key, { pageId })} />
            </div>
          )}</For>
          <Button type="button" size="sm" variant="ghost" onClick={() => setSteps((list) => [...list, draftStep()])}>Add step</Button>
        </div>

        <div class="form-actions">
          <Show when={r}>
            <Button type="button" variant="danger-quiet" onClick={remove}>Delete</Button>
            <Button type="button" variant="outline" onClick={archive}>Archive</Button>
          </Show>
          <Button type="submit" class="end" disabled={!name().trim()}>Save</Button>
        </div>
      </form>
    </>
  );
}

// A routine run: one step at a time with a countdown against the step's
// predicted time, and an estimated finish from the steps still to do.
export function RoutineRun(props: { store: Store; nav: Pick<Nav, "go" | "page" | "replace">; id: string; start?: boolean }) {
  const store = useStore(props.store);
  const routine = () => store().routines.get(props.id) as Routine | undefined;
  const [run, setRun] = createSignal<Run | null>(null);
  // Whether the server has said if a run is in progress.
  const [checked, setChecked] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  // Before a run, the estimated finish moves with the clock.
  let tick: ReturnType<typeof setInterval> | undefined = setInterval(() => setNow(Date.now()), 30_000);
  let disposed = false;
  onCleanup(() => { disposed = true; clearInterval(tick); });

  // A tab restored at launch opens before the first sync, so a missing
  // routine is deleted only once the server says so, or once it goes away
  // while shown.
  const [missing, setGone] = createSignal(false);
  let shown = !!routine();
  const removed = createMemo((was: boolean) => {
    const now = !!routine();
    const out = was || (shown && !now);
    shown = now;
    return out;
  }, false);
  const gone = () => missing() || removed();
  const [loadError, setLoadError] = createSignal<string | null>(null);
  async function load() {
    setLoadError(null);
    try {
      if (!(await props.store.loadRoutine(props.id)) && !disposed) setGone(true);
    } catch (e) {
      if (!disposed) setLoadError((e as Error)?.message || "This routine could not be loaded.");
    }
  }
  if (!routine()) void load();

  function show(next: Run) {
    setRun(next);
    clearInterval(tick);
    tick = setInterval(() => setNow(Date.now()), 1000);
  }

  async function start() {
    if (busy()) return;
    setBusy(true);
    await attempt(async () => {
      const made = (await props.store.api.startRun(props.id)) as Run;
      if (!disposed) show(made);
    });
    setBusy(false);
  }

  // Resumes the run in progress. A new run starts only from a Start button:
  // this screen's, or one that opened it with `start`.
  async function resume() {
    let running: Run | null = null;
    await attempt(async () => {
      const { running_run_id: runId } = (await props.store.api.routine(props.id)) as { running_run_id?: string | null };
      if (runId) running = (await props.store.api.run(props.id, runId)) as Run;
    });
    if (disposed) return;
    // A reload or a saved tab must not start the routine again.
    if (props.start) props.nav.replace(`routines/${props.id}`);
    if (running) show(running);
    else if (props.start) await start();
    setChecked(true);
  }
  // Waits for the routine: a tab restored at launch can open before the
  // first sync has brought it.
  let asked = false;
  createEffect(() => {
    if (asked || !routine()) return;
    asked = true;
    void resume();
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
    // As the server's predicted finish: optional steps not yet started are
    // the first to drop when time is short.
    const remaining = r.steps.filter((s) => !s.outcome && !s.optional && s.id !== r.current_step_run_id).reduce((sum, s) => sum + (s.predicted_seconds || 0), 0);
    const leftTotal = Math.max(0, left) + remaining;
    const eta = new Date(at + leftTotal * 1000).toISOString();
    const paceText = `Done around ${fmtTime(eta, store().timeFormat, store().pref("timezone") || undefined)} · ${fmtSecondsShort(leftTotal)} left`;
    return { current, over, fill, paceText, clockText: predicted > 0 ? fmtClock(left) : fmtClock(elapsed) };
  });

  const total = () => run()!.steps.reduce((sum, s) => sum + (s.elapsed_seconds || 0), 0);
  const stepPage = (r: Routine, s?: StepRun) => {
    const pageId = s?.step_id ? r.steps?.find((x) => x.id === s.step_id)?.page_id : null;
    return pageId ? store().pages.get(pageId) : undefined;
  };

  return (
    <Show when={routine()} fallback={
      <Show when={gone()} fallback={<LoadState error={loadError()} retry={() => void load()} />}>
        <EmptyState title="This routine was deleted." action={<Button size="sm" onClick={() => props.nav.go("routines")}>Back to routines</Button>} />
      </Show>
    }>
      {(r) => (
        <div class="focus run">
          <Show when={run()} fallback={
            <>
              <div class="step-icon"><RoutineIcon icon={r().icon} /></div>
              <div class="step-name">{r().name}</div>
              <Show when={checked()}>
                <Show when={r().predicted_seconds}><div class="pace">About {fmtSecondsShort(r().predicted_seconds!)} · {fmtDoneAround(r().predicted_seconds!, now(), store().timeFormat, store().timezone)}</div></Show>
                <div class="controls">
                  <Button size="lg" onClick={start} disabled={busy() || !(r().steps || []).length}>Start</Button>
                </div>
                <div class="steps">
                  <For each={r().steps || []} fallback={<div class="muted">This routine has no steps yet.</div>}>{(s) => (
                    <div class="step">
                      <span>{s.icon || "·"}</span>
                      <span class="n">{s.name}</span>
                      <span class="dur">{fmtSecondsShort(s.predicted_seconds || s.estimated_seconds || 0)}</span>
                    </div>
                  )}</For>
                </div>
              </Show>
            </>
          }>
            {(current) => (
              <Show
                when={current().status === "running"}
                fallback={
                  <>
                    <div class="step-icon">{current().status === "finished" ? <Check size="1em" aria-hidden="true" /> : <Minus size="1em" aria-hidden="true" />}</div>
                    <div class="finished">{current().status === "finished" ? "Done" : "Stopped"}</div>
                    <div class="pace">{fmtClock(total())} in total</div>
                    <div class="controls"><Button onClick={() => props.nav.go("routines")}>Back to routines</Button></div>
                  </>
                }
              >
                <div class="step-icon"><RoutineIcon icon={timing()!.current?.icon || r().icon} /></div>
                <div class="step-name">{timing()!.current?.name || r().name}</div>
                <Show when={stepPage(r(), timing()!.current)}>{(page) => (
                  <Button variant="ghost" size="sm" onClick={() => props.nav.page(page().id)}><FileText size={14} />{noteTitle(page())}</Button>
                )}</Show>
                <div class={timing()!.over ? "clock over" : "clock"}>{timing()!.clockText}</div>
                <div class="pace">{timing()!.paceText}</div>
                <Progress label="Step time used" value={Math.round(timing()!.fill)} max={100} over={timing()!.over} />
                <div class="controls">
                  <Button size="lg" onClick={() => act(() => props.store.api.advanceRun(props.id, current().id, "done"))} disabled={busy()}>Done</Button>
                  <Button size="lg" variant="outline" onClick={() => act(() => props.store.api.advanceRun(props.id, current().id, "skipped"))} disabled={busy()}>Skip</Button>
                  <Button size="lg" variant="outline" onClick={() => act(() => props.store.api.deferRun(props.id, current().id))} disabled={busy()} title="Move this step to the end">Later</Button>
                  <Button size="lg" variant="ghost" onClick={stop} disabled={busy()}>Stop</Button>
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

export function routineRunScreen(store: Store, nav: Nav, id: string, start = false): Screen {
  return mountScreen(() => <RoutineRun store={store} nav={nav} id={id} start={start} />);
}

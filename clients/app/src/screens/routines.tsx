import { createSignal, createMemo, createEffect, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Routine, RoutineAttrs, RoutineStep, RoutineStepAttrs } from "../types";
import { Dialog, DialogContent, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { Popover, PopoverContent } from "~/ui/popover";
import { Progress } from "~/ui/progress";
import { Archive, Check, ChevronDown, ChevronUp, Ellipsis, FileText, Minus, Plus, Smile, Trash2, X } from "lucide-solid";
import { EmptyState } from "~/ui/empty-state";
import { LoadState } from "./load_state";
import { OverflowMenu } from "~/ui/overflow-menu";
import { focusAfterRemove } from "~/ui/repeat_rows";
import { SearchList } from "~/ui/search-list";
import { Field, NEW_PAGE, linkablePages, linkedPage } from "./shared_fields";
import { RecordForm } from "./record_form";
import { ColorSwatches } from "~/ui/color-swatches";
import { attempt, deleteNote } from "../notify";
import { draggable } from "../dnd";
import { fmtClock, fmtDoneAround, fmtSecondsShort, fmtTime, noteTitle } from "../format";
import { confirm, unsavedGuard } from "./confirm";
import { PROJECT_COLORS } from "../project_colors";
import { RoutineIcon } from "./routine_icon";
import { Facts } from "~/ui/facts";
import "../styles/later/routine_editor.css";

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
    return <Facts of={[`${steps} ${steps === 1 ? "step" : "steps"}`, r.predicted_seconds && fmtSecondsShort(r.predicted_seconds)]} />;
  };
  return (
    <>
      <header>
        <h1 class="repeats-bar">Routines</h1>
        <div class="actions"><OverflowMenu actions={[{ label: "New routine", icon: Plus, primary: true, run: () => routineEditor(props.store) }]} /></div>
      </header>
      <For each={store().routineList} fallback={<EmptyState size="line" title="No routines yet" />}>{(r) => (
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
    const there = () => !id || store.routines.has(id);
    const guard = unsavedGuard(close);
    const focusName = (e: Event) => {
      const dialog = e.currentTarget as HTMLElement;
      e.preventDefault();
      (dialog.querySelector<HTMLElement>("#routine-name") ?? dialog).focus({ preventScroll: true });
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="task-editor routine-editor sheet overflow-visible" sheet closeButton={!there()} sheetAction="Save" onOpenAutoFocus={focusName} onInput={guard.touched} onChange={guard.touched}>
          <Show when={there()} fallback={<EmptyState size="line" title="This routine was deleted." />}>
            <RoutineEditor store={store} routine={id ? store.routines.get(id) : undefined} touched={guard.touched} onClose={close} />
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

// Counts from 1, so that a key is never falsy.
let stepKey = 0;
const draftStep = (s?: RoutineStep): StepDraft => ({
  key: ++stepKey, id: s?.id, name: s?.name || "", icon: s?.icon || "", minutes: s ? String(s.estimated_seconds / 60) : "5", optional: s?.optional || false, pageId: s?.page_id || ""
});

const dayName = (day: string) => day[0].toUpperCase() + day.slice(1);

// `touched` tells the guard of a change that fires no event of its own.
function RoutineEditor(props: { store: Store; routine?: Routine | undefined; touched: () => void; onClose: () => void }) {
  const store = useStore(props.store);
  const r = props.routine;
  const [name, setName] = createSignal(r?.name || "");
  const [icon, setIcon] = createSignal(r?.icon || "");
  const [color, setColor] = createSignal(r?.color || "blue");
  const [days, setDays] = createSignal<string[]>(r?.days || DAYS.slice(0, 5));
  const [steps, setSteps] = createSignal<StepDraft[]>(r ? (r.steps || []).map(draftStep) : [draftStep(), draftStep(), draftStep()]);
  // A row stays the same one while its step is typed in or moves.
  const keys = createMemo(() => steps().map((s) => s.key), [], { equals: (a, b) => a.join() === b.join() });
  // The step whose note is being chosen.
  const [linking, setLinking] = createSignal<number | null>(null);
  const removed: string[] = [];
  let list!: HTMLDivElement;
  let add!: HTMLButtonElement;

  const menuOf = (key: number | null) => list.querySelector<HTMLElement>(`[data-step="${key}"] > button`);
  const stepAt = (key: number | null) => steps().find((s) => s.key === key);
  const toggleDay = (day: string) => {
    setDays((old) => (old.includes(day) ? old.filter((d) => d !== day) : DAYS.filter((d) => d === day || old.includes(d))));
    props.touched();
  };
  const patchStep = (key: number, patch: Partial<StepDraft>) => setSteps((old) => old.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  function moveStep(key: number, by: number) {
    setSteps((old) => {
      const next = [...old];
      const at = next.findIndex((s) => s.key === key);
      const [step] = next.splice(at, 1);
      next.splice(at + by, 0, step);
      return next;
    });
    props.touched();
    menuOf(key)?.scrollIntoView?.({ block: "nearest" });
  }
  function removeStep(key: number) {
    const at = keys().indexOf(key);
    const id = stepAt(key)?.id;
    if (id) removed.push(id);
    setSteps((old) => old.filter((s) => s.key !== key));
    props.touched();
    const left = [...list.querySelectorAll<HTMLElement>("[data-step] > button")];
    focusAfterRemove(left, Math.min(at, left.length - 1), add);
  }
  function addStep() {
    setSteps((old) => [...old, draftStep()]);
    list.querySelector<HTMLElement>(".rt-step:last-child > .rt-name")!.focus();
  }
  function link(pageId: string) {
    patchStep(linking()!, { pageId });
    props.touched();
    setLinking(null);
  }

  // Blank step rows are dropped, as the web form does.
  function attrs(): RoutineAttrs {
    const kept = steps().filter((s) => s.name.trim());
    // The server refuses a link to a deleted note, so a link that wasn't changed isn't sent.
    const linkOf = (id?: string) => (id && r?.steps?.find((s) => s.id === id)?.page_id) || "";
    const steps_attributes: RoutineStepAttrs[] = kept.map((s, position) => ({
      ...(s.id !== undefined && { id: s.id }), name: s.name.trim(), icon: s.icon.trim() || null, estimated_seconds: Math.round((Number(s.minutes) || 5) * 60), optional: s.optional, position,
      ...(s.pageId !== linkOf(s.id) && { page_id: s.pageId || null })
    }));
    for (const id of removed) steps_attributes.push({ id, _destroy: true });
    return { name: name().trim(), icon: icon().trim() || null, color: color(), days: days(), steps_attributes };
  }

  async function save() {
    // RecordForm turns the browser's own check of the minutes off.
    if (!name().trim() || !list.closest("form")!.reportValidity()) return;
    setSteps((old) => old.map((s) => (s.pageId === NEW_PAGE && s.name.trim() ? { ...s, pageId: linkedPage(props.store, NEW_PAGE, s.name) || "" } : s)));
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
      <RecordForm
        title={r ? "Routine" : "New routine"}
        status=""
        disabled={!name().trim()}
        onSave={save}
        head={
          <div class="te-title">
            <IconField label="Icon" value={icon()} onInput={setIcon} />
            <Field id="routine-name" label="Name" class="title">
              <input type="text" id="routine-name" placeholder="Add name" maxlength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
            </Field>
          </div>
        }
        rows={<>
          <div class="field">
            <span class="label" id="routine-days">Days</span>
            <div class="rt-days" role="group" aria-labelledby="routine-days">
              <For each={DAYS}>{(day) => (
                <Chip size="md" pressed={days().includes(day)} title={dayName(day)} aria-label={dayName(day)} onClick={() => toggleDay(day)}>{dayName(day).slice(0, 2)}<span>{day[2]}</span></Chip>
              )}</For>
            </div>
          </div>
          <div class="field">
            <span class="label" id="routine-color">Colour</span>
            <ColorSwatches colors={PROJECT_COLORS} value={color()} labelledBy="routine-color" onChange={setColor} />
          </div>
        </>}
        text={<>
          <h2 id="routine-steps">Steps</h2>
          <div class="rt-steps" role="group" aria-labelledby="routine-steps" ref={list}>
            <For each={keys()}>{(key, i) => {
              const step = createMemo<StepDraft>((before) => stepAt(key) ?? before!);
              return (
                <StepRow
                  store={props.store} step={step()} n={i() + 1} last={i() === keys().length - 1}
                  onPatch={(patch) => patchStep(key, patch)}
                  onOptional={(optional) => { patchStep(key, { optional }); props.touched(); }}
                  onNote={() => setLinking(key)}
                  onMove={(by) => moveStep(key, by)}
                  onRemove={() => removeStep(key)}
                />
              );
            }}</For>
          </div>
          <Button type="button" size="sm" variant="ghost" class="self-start" ref={add} onClick={addStep}><Plus aria-hidden="true" />Step</Button>
        </>}
        menu={r && (() => <>
          <DropdownMenuItem onSelect={archive}><Archive /> Archive</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger onSelect={remove}><Trash2 /> Delete</DropdownMenuItem>
        </>)}
      />
      <Show when={linking()} keyed>{(key) => {
        const value = () => stepAt(key)?.pageId ?? "";
        const title = () => stepAt(key)?.name.trim();
        // The linked note first, as the list shows only so many.
        const notes = createMemo(() => {
          const options = linkablePages(store(), value()).map((p) => ({ value: p.id, label: noteTitle(p) }));
          const linked = options.filter((o) => o.value === value());
          return [...(value() ? [{ value: "", label: "No note" }] : []), ...linked, ...options.filter((o) => o.value !== value())];
        });
        return (
          // Over its button where a phone's keyboard leaves no room beside it.
          <Popover open overlap onOpenChange={(open) => { if (!open) setLinking(null); }} anchorRef={() => menuOf(key) ?? undefined} placement="bottom-end">
            {/* What is typed in the search is not an edit of the routine. */}
            <PopoverContent class="tz-picker" trapFocus aria-label="Note" onInput={(e: Event) => e.stopPropagation()} onChange={(e: Event) => e.stopPropagation()}
              onCloseAutoFocus={(e: Event) => { e.preventDefault(); menuOf(key)?.focus(); }}>
              <SearchList open label="Notes" placeholder="Search" empty="Nothing matches" options={notes()} value={value()} limit={100}
                last={title() ? { value: NEW_PAGE, label: `New: ${title()}` } : undefined} onChoose={link} />
            </PopoverContent>
          </Popover>
        );
      }}</Show>
    </>
  );
}

// A short text field for an emoji, with a quiet face while it is empty.
function IconField(props: { label: string; value: string; onInput: (value: string) => void }) {
  return (
    <span class="rt-icon">
      <input type="text" maxlength={8} aria-label={props.label} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} />
      <Show when={!props.value}><Smile size={16} aria-hidden="true" /></Show>
    </span>
  );
}

// A pointer on Move up as that goes off would leave it, and take the focus along.
const STILL = "data-[disabled]:pointer-events-auto";

function StepRow(props: {
  store: Store; step: StepDraft; n: number; last: boolean;
  onPatch: (patch: Partial<StepDraft>) => void; onOptional: (optional: boolean) => void; onNote: () => void; onMove: (by: 1 | -1) => void; onRemove: () => void;
}) {
  const store = useStore(props.store);
  let up!: HTMLElement;
  let down!: HTMLElement;
  let more!: HTMLElement;
  // Where the button was when the step first moved. The menu stays there, so
  // that the next press of a still pointer is on the same item.
  let held: DOMRect | undefined;
  const move = (by: 1 | -1) => {
    held ??= more.getBoundingClientRect();
    props.onMove(by);
    // An item that is off can't be pressed again.
    if (by < 0 ? props.n === 1 : props.last) (by < 0 ? down : up).focus();
  };
  const note = () => {
    const id = props.step.pageId;
    if (!id) return "";
    if (id === NEW_PAGE) return `New: ${props.step.name.trim() || "Untitled"}`;
    const page = store().pages.get(id);
    return page ? noteTitle(page) : "Unavailable";
  };
  return (
    <div class="rt-step" data-step={props.step.key}>
      <IconField label={`Icon of step ${props.n}`} value={props.step.icon} onInput={(icon) => props.onPatch({ icon })} />
      <input type="text" class="rt-name" maxlength={120} placeholder="Step" aria-label={`Step ${props.n}`} value={props.step.name} onInput={(e) => props.onPatch({ name: e.currentTarget.value })} />
      <label class="rt-min">
        <input type="number" inputMode="decimal" min="0.5" max="480" step="0.5" aria-label={`Minutes for step ${props.n}`} value={props.step.minutes} onInput={(e) => props.onPatch({ minutes: e.currentTarget.value })} />
        <span aria-hidden="true">min</span>
      </label>
      <DropdownMenu placement="bottom-end" onOpenChange={(open) => { if (open) held = undefined; }} getAnchorRect={(anchor) => held ?? anchor?.getBoundingClientRect()}>
        <DropdownMenuTrigger ref={more} as={Button} size="icon" variant="ghost" aria-label={`More for step ${props.n}`} title="More actions"><Ellipsis /></DropdownMenuTrigger>
        <DropdownMenuContent class="[&_svg]:size-4">
          <DropdownMenuCheckboxItem closeOnSelect checked={props.step.optional} onChange={props.onOptional}>Optional</DropdownMenuCheckboxItem>
          <DropdownMenuItem onSelect={props.onNote}><FileText /> Note</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem ref={up} class={STILL} closeOnSelect={false} disabled={props.n === 1} onSelect={() => move(-1)}><ChevronUp /> Move up</DropdownMenuItem>
          <DropdownMenuItem ref={down} class={STILL} closeOnSelect={false} disabled={props.last} onSelect={() => move(1)}><ChevronDown /> Move down</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger onSelect={props.onRemove}><X /> Remove</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Show when={props.step.optional || note()}>
        <div class="rt-meta">
          <Show when={props.step.optional}><span>Optional</span></Show>
          <Show when={note()}><span class="name" title={note()} dir="auto"><FileText size={12} aria-hidden="true" /> {note()}</span></Show>
        </div>
      </Show>
    </div>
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
    const pace = [`Done around ${fmtTime(eta, store().timeFormat, store().pref("timezone") || undefined)}`, `${fmtSecondsShort(leftTotal)} left`];
    return { current, over, fill, pace, clockText: predicted > 0 ? fmtClock(left) : fmtClock(elapsed) };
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
                <Show when={r().predicted_seconds}><div class="pace"><Facts of={[`About ${fmtSecondsShort(r().predicted_seconds!)}`, fmtDoneAround(r().predicted_seconds!, now(), store().timeFormat, store().timezone)]} /></div></Show>
                <div class="controls">
                  <Button size="lg" onClick={start} disabled={busy() || !(r().steps || []).length}>Start</Button>
                </div>
                <div class="steps">
                  <For each={r().steps || []} fallback={<EmptyState size="line" title="No steps yet" />}>{(s) => (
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
                  <Button variant="ghost" size="sm" onClick={() => props.nav.page(page().id)}><FileText size={16} />{noteTitle(page())}</Button>
                )}</Show>
                <div class={timing()!.over ? "clock over" : "clock"}>{timing()!.clockText}</div>
                <div class="pace"><Facts of={timing()!.pace} /></div>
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

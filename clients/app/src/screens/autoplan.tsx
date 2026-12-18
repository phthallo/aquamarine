import { createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import type { Autoplan, AutoplanPlacement, AutoplanUnplaced } from "../types";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { fmtDay, fmtMinutes, fmtTime } from "../format";
import { dayOf } from "../zone";
import { attempt, note } from "../notify";

const REASONS: Record<AutoplanUnplaced["reason"], string> = {
  too_long: "longer than work hours",
  no_room: "no free gap that long",
  hours_over: "work hours are over",
  no_work_days: "none of these days is a work day",
  due_date: "no room before its due date"
};

const nextDay = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export const addLabel = (n: number) => (n ? `Add ${n} ${n === 1 ? "block" : "blocks"}` : "Add blocks");
export const PAST = "These days are over. Nothing to plan.";

export function placementEnd(p: AutoplanPlacement) {
  return new Date(new Date(p.scheduled_at).getTime() + p.duration_minutes * 60000).toISOString();
}

// Asks the server what Autoplan would place in the days from `from` to
// `to`, of only `taskIds` when given. Resolves null, after a note, when it
// failed or there is nothing to show.
export async function previewPlan(store: Store, from?: string, to?: string, taskIds?: string[]): Promise<Autoplan | null> {
  let plan: Autoplan;
  try {
    plan = await store.autoplanPreview(from, to, taskIds);
  } catch (e) {
    note((e as Error)?.message || "Couldn't plan the day. Try again.", "error");
    return null;
  }
  if (!plan.past && !plan.placements.length && !plan.unplaced.length) {
    note("Nothing left to plan.");
    return null;
  }
  const late = plan.unplaced.filter((u) => u.reason === "due_date").length;
  if (late) note(late === 1 ? "1 task didn't fit before its due date" : `${late} tasks didn't fit before their due date`, "warning");
  return plan;
}

// Saves the kept placements from a preview of `from`..`to` at their
// previewed times. Resolves true when the request went through.
export function applyPlan(store: Store, from: string, to: string, kept: AutoplanPlacement[]) {
  return attempt(async () => {
    const { planned, moved } = await store.autoplan(from, to, kept);
    const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
    // Only tasks without a time are planned, so undoing takes the time away again.
    const placed = kept.filter((p) => store.tasks.get(p.id)?.scheduled_at);
    const undo = planned ? { label: "Undo", run: () => { void attempt(async () => { for (const p of placed) await store.unscheduleTask(p.id); }); } } : undefined;
    if (planned < kept.length) note(`Planned ${planned} of ${tasks(kept.length)}. The free time changed since the preview.`, "warning", undo);
    else if (moved) note(`Planned ${tasks(planned)}. ${moved} moved because the previewed time was taken.`, "warning", undo);
    else note(planned ? `Planned ${tasks(planned)}` : "Nothing left to plan.", "", undo);
  });
}

// The tasks a plan could not place, each with why.
export function UnplacedList(props: { unplaced: AutoplanUnplaced[]; id?: string }) {
  return (
    <ul id={props.id}>
      <For each={props.unplaced}>{(u) => (
        <li><span class="n">{u.title || "Untitled"}</span> <span class="why">{fmtMinutes(u.duration_minutes)}, {REASONS[u.reason] || u.reason}</span></li>
      )}</For>
    </ul>
  );
}

export function LeftForLater(props: { unplaced: AutoplanUnplaced[] }) {
  const SHORT = 3;
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.unplaced : props.unplaced.slice(0, SHORT));
  return (
    <Show when={props.unplaced.length}>
      <section class="left-for-later" aria-label="Left for later">
        <h3>Left for later</h3>
        <UnplacedList unplaced={shown()} />
        <Show when={props.unplaced.length > SHORT}>
          <button type="button" class="link" aria-expanded={all()} onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `${props.unplaced.length - SHORT} more`}
          </button>
        </Show>
      </section>
    </Show>
  );
}

// "Reset my day": the overdue tasks planned again as one set of changes
// (views/reset_day.tsx, loaded when asked for).
export async function resetMyDay(store: Store) {
  const { resetDaySheet } = await import("../views/reset_day");
  await resetDaySheet(store);
}

// Autoplan from a screen without a calendar grid: previews the plan for
// `from`..`to` (today when unset) as a list where each block can be
// dropped, then saves the ones kept. With `taskIds`, only those tasks.
export async function autoplanSheet(store: Store, from?: string, to?: string, taskIds?: string[]) {
  const plan = await previewPlan(store, from, to, taskIds);
  if (!plan) return;
  await openDialog((close) => {
    const [dropped, setDropped] = createSignal<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = createSignal(false);
    const kept = () => plan.placements.filter((p) => !dropped().has(p.id));
    const toggle = (id: string) => {
      const next = new Set(dropped());
      if (!next.delete(id)) next.add(id);
      setDropped(next);
    };
    // Nothing fits only because the work hours of the range are over.
    const over = !plan.placements.length && plan.unplaced.length > 0 && plan.unplaced.every((u) => u.reason === "hours_over");
    const planNext = () => { close(); void autoplanSheet(store, nextDay(plan.to), nextDay(plan.to), taskIds); };
    const add = async () => {
      setBusy(true);
      const ok = await applyPlan(store, plan.from, plan.to, kept());
      setBusy(false);
      if (ok) close();
    };
    const tz = store.pref("timezone") || undefined;
    const time = (p: AutoplanPlacement) => `${fmtTime(p.scheduled_at, store.timeFormat, tz)} – ${fmtTime(placementEnd(p), store.timeFormat, tz)}`;
    // Planning a task early keeps its due date; say so when that is another day.
    const due = (p: AutoplanPlacement) => {
      const on = store.tasks.get(p.id)?.due_on;
      return on && on !== dayOf(new Date(p.scheduled_at), tz) ? `due ${fmtDay(on, store.today?.date)}` : null;
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="autoplan-sheet">
          <DialogTitle>Autoplan</DialogTitle>
          <Show when={plan.placements.length} fallback={<p class="muted">{plan.past ? PAST : over ? "Today's work hours are over." : "No task fits the free time."}</p>}>
            <ul class="plan-list">
              <For each={plan.placements}>{(p) => (
                <li>
                  <label classList={{ dropped: dropped().has(p.id) }}>
                    <input type="checkbox" checked={!dropped().has(p.id)} onChange={() => toggle(p.id)} />
                    <span class="t">{time(p)}</span>
                    <span class="n">{p.title || "Untitled"}</span>
                    <Show when={due(p)}>{(d) => <span class="due">{d()}</span>}</Show>
                  </label>
                </li>
              )}</For>
            </ul>
          </Show>
          <Show when={!over}><LeftForLater unplaced={plan.unplaced} /></Show>
          <div class="form-actions">
            <Show when={plan.placements.length || plan.past}>
              <Button disabled={busy() || !kept().length} onClick={add}>{addLabel(kept().length)}</Button>
            </Show>
            <Show when={over}><Button onClick={planNext}>Plan tomorrow</Button></Show>
            <Button variant="outline" onClick={() => close()}>{plan.placements.length || plan.past ? "Cancel" : "Close"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  });
}

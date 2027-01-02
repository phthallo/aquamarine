import { createSignal, createUniqueId, For, Show, type JSX } from "solid-js";
import { ChevronRight } from "lucide-solid";
import type { Store } from "../store";
import type { AiAction, Autoplan, AutoplanPlacement, AutoplanUnplaced } from "../types";
import type { Verb } from "../ai_session";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { fmtDay, fmtDayMonth, fmtMinutes, fmtTimeSpan, workspaceToday } from "../format";
import { dayOf } from "../zone";
import { attempt, EditedSince, editedSince, exceptText, notice, runAll } from "../notify";
import "../styles/later/views_screen.css";

const REASONS: Record<AutoplanUnplaced["reason"], string> = {
  too_long: "longer than work hours",
  no_room: "no free gap that long",
  hours_over: "work hours are over",
  no_work_days: "none of these days is a work day",
  due_date: "no room before its due date",
  overdue: "overdue, so it can only go on today",
  blocks: "no room before a task it blocks",
  blocked: "waits for a task that didn't fit",
  ai_hours: "in your hours without AI scheduling"
};

// The reason as a sentence when every unplaced task has it, for one task
// and for several.
const SHARED: Record<AutoplanUnplaced["reason"], [string, string]> = {
  too_long: ["This task is longer than the work hours.", "Each task is longer than the work hours."],
  no_room: ["No free gap is long enough.", "No free gap is long enough."],
  hours_over: ["Today's work hours are over.", "Today's work hours are over."],
  no_work_days: ["None of these days is a work day.", "None of these days is a work day."],
  due_date: ["No room before its due date.", "No room before their due dates."],
  overdue: ["It is overdue, so it can only go on today.", "They are overdue, so they can only go on today."],
  blocks: ["No room before the task it blocks.", "No room before the tasks they block."],
  blocked: ["It waits for a task that didn't fit.", "Each waits for a task that didn't fit."],
  ai_hours: ["The work hours are in your hours without AI scheduling.", "The work hours are in your hours without AI scheduling."]
};

// The sentence for the reason every unplaced task shares, or null when
// they have different reasons or there are none.
export function sharedReason(unplaced: AutoplanUnplaced[]) {
  const reason = unplaced[0]?.reason;
  const said = reason && unplaced.every((u) => u.reason === reason) ? SHARED[reason] : undefined;
  return said ? said[unplaced.length === 1 ? 0 : 1] : null;
}

const nextDay = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// "Plan tomorrow", or "Plan Monday" when the days between are off, for the
// button that plans the next work day after `date`.
function planNextLabel(store: Store, date: string) {
  const days = store.preferences.work_days;
  let next = nextDay(date);
  for (let i = 0; i < 6 && Array.isArray(days) && days.length && !days.includes(DAY_NAMES[new Date(`${next}T12:00:00Z`).getUTCDay()]!); i++) next = nextDay(next);
  return next === nextDay(date) ? "Plan tomorrow" : `Plan ${weekday(next)}`;
}

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });

// Why a plan asked for `asked` covers a later day: "Sunday isn't a work
// day, so this plans Monday 21 Dec."
function movedLine(asked: string, planned: string) {
  if (planned <= asked) return null;
  const last = new Date(`${planned}T12:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 1);
  const lastOff = last.toISOString().slice(0, 10);
  const [y, m, d] = planned.split("-").map(Number);
  const day = `${weekday(planned)} ${fmtDayMonth(new Date(y, m - 1, d))}`;
  return lastOff === asked
    ? `${weekday(asked)} isn't a work day, so this plans ${day}.`
    : `${weekday(asked)} to ${weekday(lastOff)} aren't work days, so this plans ${day}.`;
}

export const addLabel = (n: number) => (n ? `Add ${n} ${n === 1 ? "block" : "blocks"}` : "Add blocks");
export const PAST = "These days are over. Nothing to plan.";

export function placementEnd(p: AutoplanPlacement) {
  return new Date(new Date(p.scheduled_at).getTime() + p.duration_minutes * 60000).toISOString();
}
// Asks the server what Autoplan would place in the days from `from` to
// `to`, of only `taskIds` when given. With `nextWorkDay`, days off are
// planned as the next work day. Resolves null, after a note, when it
// failed or there is nothing to show. `warnLate: false` leaves out the note
// about tasks with no room before their due date, for a caller that lists them.
export async function previewPlan(store: Store, from?: string, to?: string, taskIds?: string[], { nextWorkDay = false, warnLate = true, realistic = false } = {}): Promise<Autoplan | null> {
  let plan: Autoplan;
  try {
    plan = await store.autoplanPreview(from, to, taskIds, { nextWorkDay, realistic });
  } catch (e) {
    notice({ kind: "failed", text: (e as Error)?.message || "Couldn't plan the day. Try again." });
    return null;
  }
  if (!plan.past && !plan.placements.length && !plan.unplaced.length) {
    notice({ text: "Nothing left to plan." });
    return null;
  }
  const late = plan.unplaced.filter((u) => u.reason === "due_date");
  // No day is before the due date of a task that is past it: the server puts
  // it on today only.
  for (const u of late) if ((store.tasks.get(u.id)?.due_on ?? "9") < workspaceToday()) u.reason = "overdue";
  const n = late.length, overdue = late.some((u) => u.reason === "overdue");
  if (n && warnLate) notice({ kind: "warning", text: `${n} ${n === 1 ? "task" : "tasks"} didn't fit${overdue ? "" : ` before ${n === 1 ? "its" : "their"} due date`}` });
  return plan;
}

// Saves the kept placements from a preview of `from`..`to` at their
// previewed times; with `replan`, of tasks whose time has passed too. The
// server checks every time again in one transaction. Resolves true when
// the request went through. Undo puts back each task's old time and length.
export function applyPlan(store: Store, from: string, to: string, kept: AutoplanPlacement[], { replan = false, realistic = false } = {}) {
  const before = new Map(kept.map((p) => {
    const t = store.tasks.get(p.id);
    return [p.id, { scheduled_at: t?.scheduled_at ?? null, duration_minutes: t?.duration_minutes ?? null }];
  }));
  return attempt(async () => {
    const { planned, moved } = await store.autoplan(from, to, kept, { replan, realistic });
    const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
    const placed = kept.filter((p) => store.tasks.get(p.id)?.scheduled_at !== before.get(p.id)!.scheduled_at);
    // A task that had no time is unscheduled again. Otherwise a length is
    // sent back only when Autoplan changed it, so Undo never sets the
    // task's estimate (task `estimated_minutes`).
    const restores = placed.map(({ id }) => {
      const old = before.get(id)!;
      const { scheduled_at = null, duration_minutes = null } = store.tasks.get(id) ?? {};
      const lengthToo = old.scheduled_at && duration_minutes !== old.duration_minutes;
      const edited = editedSince(store, id, lengthToo ? { scheduled_at, duration_minutes } : { scheduled_at });
      return () => {
        if (edited()) throw new EditedSince("undo");
        if (!old.scheduled_at) return store.unscheduleTask(id);
        return store.updateTask(id, lengthToo ? old : { scheduled_at: old.scheduled_at });
      };
    });
    const undoAll = async () => {
      const kept = restores.length - (await runAll(restores, (restore) => restore())).length;
      if (kept) notice({ text: exceptText("Undone", kept) });
    };
    const undo = planned ? { label: "Undo", run: () => { void attempt(undoAll); } } : undefined;
    if (planned < kept.length) notice({ kind: "warning", text: `Planned ${planned} of ${tasks(kept.length)}. The free time changed since the preview.`, action: undo });
    else if (moved) notice({ kind: "warning", text: `Planned ${tasks(planned)}. ${moved} moved because the previewed time was taken.`, action: undo });
    else notice({ text: planned ? `Planned ${tasks(planned)}` : "Nothing left to plan.", action: undo });
  });
}

// The tasks a plan could not place. Unless they all share one reason, which
// is then said once above them, the first row of each run of tasks with the
// same reason says it.
export function UnplacedList(props: { unplaced: AutoplanUnplaced[]; id?: string; shared?: boolean; actions?: RowActions | undefined }) {
  const says = (i: number) => !props.shared && props.unplaced[i - 1]?.reason !== props.unplaced[i]!.reason;
  return (
    <ul id={props.id}>
      <For each={props.unplaced}>{(u, i) => (
        <li>
          <span class="n">{u.title || "Untitled"}</span> <span class="why">{fmtMinutes(u.duration_minutes)}{says(i()) ? `, ${REASONS[u.reason] || u.reason}` : ""}</span>
          <Show when={props.actions}>{(row) => <span class="lfl-actions">{row()(u)}</span>}</Show>
        </li>
      )}</For>
    </ul>
  );
}

// Buttons at the end of each row of `LeftForLater`.
type RowActions = (u: AutoplanUnplaced) => JSX.Element;

// The tasks left for later behind a toggle, closed when there are more than
// SHORT. `said`: the shared reason is already the sheet's headline.
export function LeftForLater(props: { unplaced: AutoplanUnplaced[]; said?: boolean; actions?: RowActions }) {
  const SHORT = 3;
  const list = createUniqueId();
  const [open, setOpen] = createSignal(props.unplaced.length <= SHORT);
  const shared = () => sharedReason(props.unplaced);
  const n = () => props.unplaced.length;
  return (
    <Show when={n()}>
      <section class="left-for-later" aria-label="Left for later">
        <button type="button" class="lfl-toggle" aria-expanded={open()} aria-controls={list} onClick={() => setOpen(!open())}>
          <ChevronRight size={12} aria-hidden="true" class="chev" />{n()} {n() === 1 ? "task" : "tasks"} left for later
        </button>
        <Show when={!props.said && shared()}>{(why) => <p class="why">{why()}</p>}</Show>
        <Show when={open()}><UnplacedList id={list} unplaced={props.unplaced} shared={!!shared()} actions={props.actions} /></Show>
      </section>
    </Show>
  );
}

// "Replan": the slipped tasks planned again over seven days as one set of
// changes (views/reset_day.tsx, loaded when asked for).
export async function resetMyDay(store: Store) {
  const { resetDaySheet } = await import("../views/reset_day");
  await resetDaySheet(store);
}

// A placement as a row of a change set, in the shape the AI's changes have.
export function placementRow(p: AutoplanPlacement, summary: string): AiAction {
  return {
    id: p.id, tool: "tasks_schedule", summary, arguments: { scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes },
    status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: new Date().toISOString()
  };
}

// Autoplan from a screen without a calendar grid: previews the plan for
// `from`..`to` (today when unset) as one change set, so all, the ticked
// blocks or none are added, and the note's Undo takes them all back. With
// `taskIds`, only those tasks. Days off are planned as the next work day.
export async function autoplanSheet(store: Store, from?: string, to?: string, taskIds?: string[]) {
  const asked = from ?? store.today?.date;
  // Loaded when first asked for, to keep them out of the startup bundle.
  const [{ ChangeSet }, lengths] = await Promise.all([import("~/ui/change-set"), import("./autoplan_lengths"), import("../styles/reset_day.css")]);
  const realistic = lengths.realisticChoice(store);
  const first = await previewPlan(store, from, to, taskIds, { nextWorkDay: true, warnLate: false, realistic: realistic.on() });
  if (!first) return;
  const moved = asked ? movedLine(asked, first.from) : null;
  await openDialog((close) => {
    const [busy, setBusy] = createSignal(false);
    const [current, setCurrent] = createSignal(first);
    // Flipping the switch asks for the preview again with the other lengths.
    const flip = async (on: boolean) => {
      realistic.set(on);
      setBusy(true);
      const next = await previewPlan(store, current().from, current().to, taskIds, { warnLate: false, realistic: on });
      setBusy(false);
      if (next) setCurrent(next);
    };
    const tz = store.pref("timezone") || undefined;
    const time = (p: AutoplanPlacement) => fmtTimeSpan(p.scheduled_at, placementEnd(p), store.timeFormat, tz);
    // Planning a task early keeps its due date; say so when that is another day.
    const due = (p: AutoplanPlacement) => {
      const on = store.tasks.get(p.id)?.due_on;
      const late = on && on !== dayOf(new Date(p.scheduled_at), tz) ? `due ${fmtDay(on, store.today?.date)}` : null;
      return [lengths.givenLine(store, p), late].filter(Boolean).join(", ") || null;
    };
    // The plan's part of the sheet, drawn again for each preview.
    const body = (plan: Autoplan) => {
      const shared = sharedReason(plan.unplaced);
      // Nothing fits only because the work hours of the range are over.
      const over = !plan.placements.length && plan.unplaced.length > 0 && plan.unplaced.every((u) => u.reason === "hours_over");
      const planNext = () => { close(); void autoplanSheet(store, nextDay(plan.to), nextDay(plan.to), taskIds); };
      const byId = new Map(plan.placements.map((p) => [p.id, p]));
      const rows = plan.placements.map((p) => placementRow(p, `Plan “${p.title || "Untitled"}” at ${time(p)}`));
      const decide = async (picked: AiAction[], verb: Verb) => {
        if (verb !== "apply") { close(); return; }
        setBusy(true);
        const ok = await applyPlan(store, plan.from, plan.to, picked.map((a) => byId.get(a.id)!), { realistic: realistic.on() });
        setBusy(false);
        if (ok) close();
      };
      const item = (action: AiAction, tick: JSX.Element | null) => {
        const p = byId.get(action.id)!;
        return (
          <li>
            <label class="plan-row">
              {tick}
              <span class="t">{time(p)}</span>
              <span class="n-due">
                <span class="n">{p.title || "Untitled"}</span>
                <Show when={due(p)}>{(d) => <span class="due">{d()}</span>}</Show>
              </span>
            </label>
          </li>
        );
      };
      const n = plan.placements.length;
      return (
        <>
          <Show when={n} fallback={<p class="muted">{plan.past ? PAST : over ? "Today's work hours are over." : shared ?? "No task fits the free time."}</p>}>
            <ChangeSet label={`Plan ${n} ${n === 1 ? "task" : "tasks"}`} actions={rows} item={item} decide={decide} busy={busy()} inDialog />
          </Show>
          <Show when={n}><LeftForLater unplaced={plan.unplaced} /></Show>
          <Show when={!n}>
            {/* Nothing placed: planning the next work day is the one filled button. */}
            <div class="form-actions">
              <Button variant="outline" onClick={() => close()}>{plan.past ? "Cancel" : "Close"}</Button>
              <Show when={plan.past} fallback={<Button onClick={planNext}>{planNextLabel(store, plan.to)}</Button>}><Button disabled>{addLabel(0)}</Button></Show>
            </div>
            <Show when={!over}><LeftForLater unplaced={plan.unplaced} said /></Show>
          </Show>
        </>
      );
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="autoplan-sheet">
          <DialogTitle>Autoplan</DialogTitle>
          <Show when={moved}><p class="muted">{moved}</p></Show>
          <lengths.RealisticSwitch checked={realistic.on()} changes={current().realistic ?? 0} busy={busy()} onChange={(on) => void flip(on)} />
          <Show when={current()} keyed>{body}</Show>
        </DialogContent>
      </Dialog>
    );
  });
}

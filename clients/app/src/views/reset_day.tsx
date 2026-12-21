import { createSignal, type JSX } from "solid-js";
import type { Store } from "../store";
import type { AiAction, AutoplanPlacement, AutoplanUnplaced } from "../types";
import type { Verb } from "../ai_session";
import { ChangeSet } from "~/ui/change-set";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { fmtDay, fmtTime, fmtWeekday } from "../format";
import { attempt, notice, undoNote } from "../notify";
import { dayOf, validTimezone } from "../zone";
import { addDays } from "./task_views";
import { slippedTasks } from "./slipped";
import { LeftForLater, applyPlan, placementEnd } from "../screens/autoplan";
import { taskSheet } from "../screens/tasks";
import "../styles/reset_day.css";

// "Replan": every slipped task gets a new time in the next seven days from
// Autoplan (the server's planner, core `schedule`). Its due date never
// changes; a task already past due may land on any of the seven days, a
// task due later no later than its due day. The times come as one set:
// accept all, the ticked ones or none, and undo them together. Tasks that
// fit nowhere are left as they are, under "left for later".

// Today and the six days after it.
const DAYS = 7;

// A placement as a row of the set, in the shape the AI's changes have.
function row(p: AutoplanPlacement, summary: string): AiAction {
  return {
    id: p.id, tool: "tasks_schedule", summary, arguments: { scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes },
    status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: new Date().toISOString()
  };
}

const plural = (n: number, noun: string) => `${n} ${n === 1 ? noun : `${noun}s`}`;

export async function resetDaySheet(store: Store) {
  const tz = validTimezone(store.pref("timezone"));
  const now = Date.now();
  const today = store.today?.date ?? dayOf(new Date(now), tz);
  const last = addDays(today, DAYS - 1);
  const overdue = slippedTasks(store, now);
  if (!overdue.length) { notice({ text: "Nothing is overdue." }); return; }
  let placements: AutoplanPlacement[];
  let unplaced: AutoplanUnplaced[];
  try {
    ({ placements, unplaced } = await store.autoplanPreview(today, last, overdue.map((t) => t.id), { replan: true }));
  } catch (e) {
    notice({ kind: "failed", text: (e as Error)?.message || "Couldn't plan the day. Try again." });
    return;
  }
  placements = [...placements].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
  const day = (p: AutoplanPlacement) => fmtWeekday(new Date(`${dayOf(new Date(p.scheduled_at), tz)}T12:00`));
  const time = (p: AutoplanPlacement) => `${day(p)} ${fmtTime(p.scheduled_at, store.timeFormat, tz)} – ${fmtTime(placementEnd(p), store.timeFormat, tz)}`;
  const due = (p: AutoplanPlacement) => {
    const on = store.tasks.get(p.id)?.due_on;
    return on ? `due ${fmtDay(on, today)}` : null;
  };

  await openDialog((close) => {
    const [busy, setBusy] = createSignal(false);
    const [left, setLeft] = createSignal(unplaced);
    const byId = new Map(placements.map((p) => [p.id, p]));
    const rows = placements.map((p) => row(p, `Plan “${p.title || "Untitled"}” at ${time(p)}`));
    const decide = async (picked: AiAction[], verb: Verb) => {
      if (verb !== "apply") { close(); return; }
      setBusy(true);
      const ok = await applyPlan(store, today, last, picked.map((a) => byId.get(a.id)!), { replan: true });
      setBusy(false);
      if (ok) close();
    };
    const someday = async (u: AutoplanUnplaced) => {
      if (!await attempt(() => store.pauseTask(u.id))) return;
      setLeft((list) => list.filter((x) => x.id !== u.id));
      undoNote("Moved to Someday", () => store.resumeTask(u.id), () => store.pauseTask(u.id));
    };
    const open = (u: AutoplanUnplaced) => { close(); taskSheet(store, u.id); };
    const actions = (u: AutoplanUnplaced): JSX.Element => (
      <>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => open(u)}>Open</Button>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => void someday(u)}>Someday</Button>
      </>
    );
    const item = (action: AiAction, tick: JSX.Element | null) => {
      const p = byId.get(action.id)!;
      return (
        <li>
          <label class="plan-row">
            {tick}
            <span class="t">{time(p)}</span>
            <span class="n-due">
              <span class="n">{p.title || "Untitled"}</span>
              <span class="due">{due(p)}</span>
            </span>
          </label>
        </li>
      );
    };
    const n = placements.length;
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="autoplan-sheet reset-day">
          <DialogTitle>Replan</DialogTitle>
          {n
            ? <ChangeSet label={`Move ${plural(n, "overdue task")}`} actions={rows} item={item} decide={decide} busy={busy()} inDialog />
            : <p class="muted">No task fits the free time.</p>}
          <LeftForLater unplaced={left()} actions={actions} />
        </DialogContent>
      </Dialog>
    );
  });
}
